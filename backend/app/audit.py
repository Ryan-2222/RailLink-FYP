"""Notes kept when a booking changes state.

A row is inserted in the same database transaction as the ticket update.
If that transaction rolls back, the note rolls back too. Nothing in the
API updates or deletes these rows. A retried request that is answered from
an idempotency key does not reach this function a second time.
"""

from sqlalchemy.orm import Session

from app.models import BookingEvent

HELD = "held"
PAID = "paid"
CANCELLED = "cancelled"
HOLD_EXPIRED = "hold_expired"
CHECKED_IN = "checked_in"


def seats_phrase(seat_nos: list[str]) -> str:
    """'seat 01A' or 'seats 01A, 01C', in label order."""
    labels = ", ".join(sorted(seat_nos))
    if len(seat_nos) == 1:
        return f"seat {labels}"
    return f"seats {labels}"


def record_booking_event(
    db: Session,
    *,
    booking_ref: str,
    event: str,
    detail: str,
    actor_user_id: int | None,
) -> None:
    text = detail if len(detail) <= 255 else detail[:252] + "..."
    db.add(
        BookingEvent(
            booking_ref=booking_ref,
            event=event,
            detail=text,
            actor_user_id=actor_user_id,
        )
    )
