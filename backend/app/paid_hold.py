"""Keep a succeeded Stripe charge attached to its booking.

Checkout can finish after the browser misses the return URL, and the webhook
secret may be unset. A reserved ticket is therefore not proof that nobody was
charged. These helpers read the Checkout Sessions saved when checkout started,
or search Stripe by booking reference, and either mark the booking paid or
refund the charge.
"""

import logging
from contextvars import ContextVar
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import SessionLocal
from app.models import ACTIVE_TICKET_STATUSES, Booking, Ticket
from app.payments import CheckoutPayment, retrieve_payment, search_checkout_session_ids

logger = logging.getLogger(__name__)

_settling: ContextVar[frozenset[str]] = ContextVar("raillink_settling_paid", default=frozenset())
_in_dropped_refund: ContextVar[bool] = ContextVar("raillink_dropped_refund", default=False)


class StripeUnreadable(Exception):
    """Stripe did not answer. The hold must stay until it does."""


@dataclass(frozen=True)
class CheckoutLookup:
    paid: CheckoutPayment | None
    open_session: bool


def settling_refs() -> frozenset[str]:
    return _settling.get()


def session_ids_of(booking: Booking | None) -> list[str]:
    if booking is None or not booking.checkout_session_ids:
        return []
    return [part for part in booking.checkout_session_ids.split() if part]


def remember_session(booking: Booking, session_id: str) -> None:
    """Remember a Checkout Session id. Repeats are ignored. The newest is last."""
    if not session_id or any(character.isspace() for character in session_id):
        return
    ids = session_ids_of(booking)
    if session_id in ids:
        return
    ids.append(session_id)
    # Checkout is retried a handful of times. Keep a bounded list so one
    # booking cannot grow the column without limit.
    if len(ids) > 20:
        ids = ids[-20:]
    booking.checkout_session_ids = " ".join(ids)


def sessions_by_ref(db: Session, refs: set[str]) -> dict[str, list[str]]:
    """Checkout session ids for the bookings in refs that have started checkout."""
    if not refs:
        return {}
    rows = (
        db.query(Booking.booking_ref, Booking.checkout_session_ids)
        .filter(Booking.booking_ref.in_(refs))
        .all()
    )
    found: dict[str, list[str]] = {}
    for booking_ref, raw in rows:
        ids = [part for part in (raw or "").split() if part]
        if ids:
            found[booking_ref] = ids
    return found


def lookup_checkout(booking_ref: str, session_ids: list[str]) -> CheckoutLookup:
    """The succeeded payment for this booking, if Stripe has one.

    `open_session` means an unpaid session is still open, so the passenger may
    still pay. Raises StripeUnreadable when none of the sessions could be read,
    so a network failure is not treated as an unpaid hold.
    """
    if not session_ids:
        return CheckoutLookup(paid=None, open_session=False)
    open_session = False
    unreadable = False
    for session_id in session_ids:
        try:
            payment = retrieve_payment(session_id)
        except HTTPException:
            unreadable = True
            continue
        except Exception as error:
            logger.warning(
                "Could not read Checkout session for %s (%s)",
                booking_ref,
                type(error).__name__,
            )
            unreadable = True
            continue
        if payment.booking_ref != booking_ref:
            continue
        if payment.payment_status == "paid":
            return CheckoutLookup(paid=payment, open_session=False)
        if payment.session_status == "open":
            open_session = True
    if unreadable:
        raise StripeUnreadable(booking_ref)
    return CheckoutLookup(paid=None, open_session=open_session)


def search_sessions(booking_ref: str) -> list[str]:
    return search_checkout_session_ids(booking_ref)


def settle_paid_checkout(payment: CheckoutPayment) -> str:
    """Mark the booking paid, or refund when the seats are already gone.

    Returns "paid" or "refunded". A 409 from fulfillment means the charge was
    refunded. Other HTTP errors propagate so the caller can leave the hold.
    """
    current = _settling.get()
    if payment.booking_ref in current:
        return "paid"
    token = _settling.set(current | {payment.booking_ref})
    try:
        # Imported here so the booking router can import this module at load.
        from app.routers.bookings import fulfill_checkout

        db = SessionLocal()
        try:
            result = fulfill_checkout(db, payment)
        except HTTPException as error:
            if error.status_code == 409:
                return "refunded"
            raise
        finally:
            db.close()
        if result.status == "paid":
            return "paid"
        return "refunded"
    finally:
        _settling.reset(token)


def refund_dropped_checkouts() -> int:
    """Refund a succeeded charge whose seats are already gone.

    Hold expiry releases an unpaid Checkout session that the passenger can
    still pay. The webhook is optional, so the sweeper asks Stripe. Bookings
    that are still reserved, paid, or used are handled elsewhere. A session
    that has expired unpaid is forgotten so it is not polled forever.
    """
    if not settings.stripe_secret_key.strip().startswith("sk_test_"):
        return 0
    if _in_dropped_refund.get():
        return 0
    token = _in_dropped_refund.set(True)
    try:
        return _refund_dropped_checkouts()
    finally:
        _in_dropped_refund.reset(token)


def _refund_dropped_checkouts() -> int:
    active = (
        select(Ticket.id)
        .where(
            Ticket.booking_ref == Booking.booking_ref,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
        )
        .exists()
    )
    db = SessionLocal()
    try:
        rows = (
            db.query(Booking)
            .filter(
                Booking.checkout_session_ids.isnot(None),
                Booking.refund_id.is_(None),
                ~active,
            )
            .all()
        )
        work = [(row.booking_ref, session_ids_of(row), row.user_id) for row in rows]
        db.rollback()
    finally:
        db.close()

    healed = 0
    for booking_ref, ids, user_id in work:
        if booking_ref in _settling.get():
            continue
        if not ids:
            _forget_sessions(booking_ref, ids)
            continue
        try:
            found = lookup_checkout(booking_ref, ids)
        except StripeUnreadable:
            continue
        if found.paid is not None:
            if found.paid.user_id and found.paid.user_id != user_id:
                logger.warning("Checkout for %s belongs to a different passenger", booking_ref)
                continue
            if not found.paid.user_id:
                continue
            try:
                settle_paid_checkout(found.paid)
                healed += 1
            except HTTPException:
                logger.warning("Could not refund the succeeded charge for %s", booking_ref)
            continue
        if not found.open_session:
            _forget_sessions(booking_ref, ids)
    return healed


def _forget_sessions(booking_ref: str, ids: list[str]) -> None:
    """Stop polling a Checkout that can no longer be paid."""
    db = SessionLocal()
    try:
        booking = (
            db.query(Booking)
            .filter(Booking.booking_ref == booking_ref)
            .with_for_update()
            .one_or_none()
        )
        if booking is None or booking.refund_id or session_ids_of(booking) != ids:
            db.rollback()
            return
        still_active = (
            db.query(Ticket.id)
            .filter(
                Ticket.booking_ref == booking_ref,
                Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            )
            .first()
        )
        if still_active is not None:
            db.rollback()
            return
        booking.checkout_session_ids = None
        db.commit()
    except Exception as error:
        db.rollback()
        logger.warning("Could not forget Checkout sessions for %s (%s)", booking_ref, type(error).__name__)
    finally:
        db.close()
