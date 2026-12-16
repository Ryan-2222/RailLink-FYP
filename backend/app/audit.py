"""Append-only booking notes, written in the same transaction as the ticket change."""

from sqlalchemy.orm import Session

from app.models import BookingEvent

HELD = "held"
PAID = "paid"
DUPLICATE_REFUNDED = "duplicate_refunded"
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
