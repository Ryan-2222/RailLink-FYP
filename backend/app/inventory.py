"""Seat availability rules.

A seat is only occupied between the stop where a passenger boards and the stop
where they alight, not for the whole run. Two journeys on the same run clash
only when those ranges overlap:

    existing.board_seq < wanted.alight_seq AND wanted.board_seq < existing.alight_seq

On a run stopping at 0 Hong Kong West Kowloon Station, 1 Futian, 2 ShenZhenbei,
3 Humen, 4 GuangZhouNan, seat 01A can be sold twice: Hong Kong West Kowloon
Station to ShenZhenbei (0-2) and ShenZhenbei to GuangZhouNan (2-4). Futian to
Humen (1-3) overlaps both and is refused.
"""

from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.audit import HOLD_EXPIRED, record_booking_event, seats_phrase
from app.config import settings
from app.models import ACTIVE_TICKET_STATUSES, ScheduleStop, Ticket
from app.search_cache import invalidate_schedules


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


def expire_reserved(db: Session, *, skip_locked: bool = False) -> int:
    """Cancel unpaid tickets older than the hold limit, freeing their segments.

    The status filter is what keeps a paid or used ticket. Rows are locked in
    id order so two replicas running this together, one of them the background
    sweeper, don't deadlock. The sweeper passes skip_locked so it leaves a row
    a payment is already holding; a booking request waits, then sees whatever
    that payment committed. A passenger cancel that commits while this pass is
    waiting has already moved the row off `reserved`, so it is not selected and
    is not logged a second time. Schedules that lose a hold are dropped from
    the search cache.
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
    db.commit()
    invalidate_schedules(due)
    return len(expired)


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
