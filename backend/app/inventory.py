"""Seat availability rules.

A seat is only occupied between the stop where a passenger boards and the stop
where they alight, not for the whole run. Two journeys on the same run clash
only when those ranges overlap:

    existing.board_seq < wanted.alight_seq AND wanted.board_seq < existing.alight_seq

On a run stopping at 0 Hong Kong West Kowloon, 1 Futian, 2 ShenZhenbei,
3 Humen, 4 GuangZhouNan, seat 01A can be sold twice: Hong Kong West Kowloon
to ShenZhenbei (0-2) and ShenZhenbei to GuangZhouNan (2-4). Futian to
Humen (1-3) overlaps both and is refused.
"""

import logging
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.audit import HOLD_EXPIRED, record_booking_event, seats_phrase
from app.config import settings
from app.models import ACTIVE_TICKET_STATUSES, ScheduleStop, Ticket
from app.paid_hold import StripeUnreadable, lookup_checkout, sessions_by_ref, settle_paid_checkout, settling_refs
from app.search_cache import invalidate_schedules

logger = logging.getLogger(__name__)


def overlaps_segment(board_seq: int, alight_seq: int):
    """Filter for tickets whose journey shares track with board_seq..alight_seq."""
    existing_board = aliased(ScheduleStop)
    existing_alight = aliased(ScheduleStop)
    return (
        select(1)
        .where(
            existing_board.id == Ticket.board_stop_id,
            existing_alight.id == Ticket.alight_stop_id,
            existing_board.seq < alight_seq,
            existing_alight.seq > board_seq,
        )
        .exists()
    )


def expire_reserved(
    db: Session,
    *,
    skip_locked: bool = False,
    keep_refs: frozenset[str] | None = None,
) -> int:
    """Cancel unpaid tickets older than the hold limit, freeing their segments.

    The status filter is what keeps a paid or used ticket. A reserved ticket
    whose Checkout Session has already succeeded is not cancelled either: that
    charge is fulfilled, or refunded when the seats are already gone. Rows are
    locked in id order so two replicas running this together, one of them the
    background sweeper, don't deadlock. The sweeper passes skip_locked so it
    leaves a row a payment is already holding; a booking request waits, then
    sees whatever that payment committed. keep_refs is the booking a payment
    is settling right now, so this pass does not cancel it out from under that
    payment. Schedules that lose a hold are dropped from the search cache.
    """
    # created_at is set by MySQL, whose clock can be in a different time zone.
    cutoff = db.scalar(select(func.now())) - timedelta(minutes=settings.hold_minutes)
    due = [
        row[0]
        for row in db.query(Ticket.schedule_id)
        .filter(Ticket.status == "reserved", Ticket.created_at < cutoff)
        .distinct()
        .all()
    ]
    expired = (
        db.query(Ticket)
        .filter(Ticket.status == "reserved", Ticket.created_at < cutoff)
        .order_by(Ticket.id)
        .with_for_update(skip_locked=skip_locked)
        .all()
    )
    if not expired:
        db.commit()
        return 0

    keep = set(keep_refs or ()) | set(settling_refs())
    actionable = [ticket for ticket in expired if ticket.booking_ref not in keep]
    if not actionable:
        db.commit()
        return 0

    watched = sessions_by_ref(db, {ticket.booking_ref for ticket in actionable})
    if not watched:
        count = _mark_expired(db, actionable)
        db.commit()
        invalidate_schedules(due)
        return count

    # Stripe is not called while these row locks are held.
    plain = [ticket for ticket in actionable if ticket.booking_ref not in watched]
    cancelled = 0
    if plain:
        cancelled += _mark_expired(db, plain)
        db.commit()
        invalidate_schedules(sorted({ticket.schedule_id for ticket in plain}))
    else:
        db.rollback()

    for booking_ref, session_ids in watched.items():
        cancelled += _settle_or_cancel(db, booking_ref, session_ids, cutoff, skip_locked)
    return cancelled


def _mark_expired(db: Session, expired: list[Ticket]) -> int:
    if not expired:
        return 0
    seats_by_ref: dict[str, list[str]] = {}
    for ticket in expired:
        ticket.status = "cancelled"
        seats_by_ref.setdefault(ticket.booking_ref, []).append(ticket.seat_no)
    for booking_ref, seat_nos in seats_by_ref.items():
        record_booking_event(
            db,
            booking_ref=booking_ref,
            event=HOLD_EXPIRED,
            detail=f"Hold expired for {seats_phrase(seat_nos)}",
            actor_user_id=None,
        )
    return len(expired)


def _settle_or_cancel(db: Session, booking_ref: str, session_ids: list[str], cutoff, skip_locked: bool) -> int:
    """Fulfill a succeeded charge, or cancel the hold and refund if it landed late."""
    try:
        found = lookup_checkout(booking_ref, session_ids)
    except StripeUnreadable:
        logger.warning("Left hold %s reserved; Stripe could not be checked", booking_ref)
        return 0
    if found.paid is not None:
        if not found.paid.user_id:
            logger.warning("Left hold %s reserved; the Checkout session has no passenger", booking_ref)
            return 0
        _settle_quietly(booking_ref, found.paid)
        return 0
    cancelled = _cancel_ref(db, booking_ref, cutoff, skip_locked)
    try:
        again = lookup_checkout(booking_ref, session_ids)
    except StripeUnreadable:
        logger.warning("Released hold %s; Stripe could not be rechecked", booking_ref)
        return cancelled
    if again.paid is not None and again.paid.user_id:
        _settle_quietly(booking_ref, again.paid)
    return cancelled


def _settle_quietly(booking_ref: str, payment) -> None:
    try:
        outcome = settle_paid_checkout(payment)
    except Exception:
        logger.warning("Could not settle the succeeded charge for %s", booking_ref)
        return
    logger.info("Settled Stripe checkout for %s (%s)", booking_ref, outcome)


def _cancel_ref(db: Session, booking_ref: str, cutoff, skip_locked: bool) -> int:
    rows = (
        db.query(Ticket)
        .filter(
            Ticket.status == "reserved",
            Ticket.booking_ref == booking_ref,
            Ticket.created_at < cutoff,
        )
        .order_by(Ticket.id)
        .with_for_update(skip_locked=skip_locked)
        .all()
    )
    if not rows:
        db.rollback()
        return 0
    count = _mark_expired(db, rows)
    schedules = sorted({ticket.schedule_id for ticket in rows})
    db.commit()
    invalidate_schedules(schedules)
    return count


def taken_seats(
    db: Session,
    schedule_id: int,
    board_seq: int | None = None,
    alight_seq: int | None = None,
) -> set[str]:
    """Seats unavailable on that segment, or on the whole run if none is given."""
    query = db.query(Ticket.seat_no).filter(
        Ticket.schedule_id == schedule_id,
        Ticket.status.in_(ACTIVE_TICKET_STATUSES),
    )
    if board_seq is not None and alight_seq is not None:
        query = query.filter(overlaps_segment(board_seq, alight_seq))
    return {row[0] for row in query.all()}


def seats_sold_on_segment(db: Session, schedule_id: int, board_seq: int, alight_seq: int) -> int:
    return (
        db.query(func.count(Ticket.id))
        .filter(
            Ticket.schedule_id == schedule_id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            overlaps_segment(board_seq, alight_seq),
        )
        .scalar()
        or 0
    )
