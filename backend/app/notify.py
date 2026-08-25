"""One reservation email and one paid email per booking.

The paid message is sent only after Stripe has confirmed the payment, from
`fulfill_checkout` (the browser return and the webhook). The seat hold length
comes from HOLD_MINUTES.

Sending happens after the booking transaction has committed. If the mail
server fails, the claim is cleared so a later retry can try again, and the
tickets are left untouched.
"""

import logging
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import joinedload

from app.config import settings
from app.db import SessionLocal
from app.mailer import MailNotConfigured, send_email
from app.models import Booking, Schedule, ScheduleStop, Ticket, User
from app.serializers import hold_expires_at

log = logging.getLogger(__name__)


def deliver_booking_email(booking_ref: str, kind: str) -> None:
    try:
        _deliver(booking_ref, kind)
    except Exception:
        log.exception("Could not send the %s email for %s", kind, booking_ref)


def _deliver(booking_ref: str, kind: str) -> None:
    message = _compose(booking_ref, kind)
    if message is None:
        return
    to, subject, body = message
    if not _claim(booking_ref, kind):
        return
    try:
        send_email(to, subject, body)
    except MailNotConfigured:
        _release(booking_ref, kind)
        log.info("SMTP is not configured; skipped the %s email for %s", kind, booking_ref)
    except Exception:
        _release(booking_ref, kind)
        raise


def _compose(booking_ref: str, kind: str) -> tuple[str, str, str] | None:
    db = SessionLocal()
    try:
        booking = db.query(Booking).filter(Booking.booking_ref == booking_ref).one_or_none()
        if booking is None:
            return None
        tickets = (
            db.query(Ticket)
            .options(
                joinedload(Ticket.schedule).joinedload(Schedule.train),
                joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
                joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
            )
            .filter(Ticket.booking_ref == booking_ref)
            .order_by(Ticket.id)
            .all()
        )
        if not tickets:
            return None
        expected = "reserved" if kind == "reserved" else "paid"
        if any(ticket.status != expected for ticket in tickets):
            return None
        user = db.get(User, booking.user_id)
        if user is None:
            return None
        to = (booking.contact_email or user.email).strip()
        if not to:
            return None
        return to, *_body(booking, tickets, kind)
    finally:
        db.close()


def _body(booking: Booking, tickets: list[Ticket], kind: str) -> tuple[str, str]:
    first = tickets[0]
    origin = first.board_stop.station.name
    destination = first.alight_stop.station.name
    depart = first.board_stop.depart_at
    depart_text = depart.strftime("%H:%M") if depart else "unknown"
    seats = "\n".join(f"- {ticket.seat_no} {ticket.passenger_name}" for ticket in tickets)
    total = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
    ref = booking.booking_ref
    shared = (
        f"Booking reference: {ref}\n\n"
        f"Journey: {origin} to {destination}\n"
        f"Train: {first.schedule.train.code}\n"
        f"Date: {first.schedule.service_date.isoformat()}\n"
        f"Departs: {depart_text}\n\n"
        f"Seats:\n{seats}\n\n"
    )
    if kind == "reserved":
        subject = f"RailLink {ref}: seats held"
        until = _format_utc(hold_expires_at(tickets))
        body = (
            shared
            + f"Total: HK${total:.2f}\n\n"
            + f"Your seats are held for {settings.hold_minutes} minutes, until {until}.\n"
            + "Pay before then, or the seats will be released and you will not be charged.\n"
        )
        return subject, body
    subject = f"RailLink {ref}: payment received"
    body = (
        shared
        + f"Total paid: HK${total:.2f}\n\n"
        + "Your payment was received. Show the ticket from My orders when you travel.\n"
    )
    return subject, body


def _format_utc(moment: datetime | None) -> str:
    if moment is None:
        return "unknown"
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    else:
        moment = moment.astimezone(timezone.utc)
    return moment.strftime("%Y-%m-%d %H:%M UTC")


def _claim(booking_ref: str, kind: str) -> bool:
    """Stamp the email column if it is still empty. One of two callers wins."""
    column = "reserved_email_sent_at" if kind == "reserved" else "paid_email_sent_at"
    expected = "reserved" if kind == "reserved" else "paid"
    db = SessionLocal()
    try:
        booking = (
            db.query(Booking)
            .filter(Booking.booking_ref == booking_ref)
            .with_for_update()
            .one_or_none()
        )
        if booking is None or getattr(booking, column) is not None:
            db.rollback()
            return False
        statuses = [
            row[0]
            for row in db.query(Ticket.status).filter(Ticket.booking_ref == booking_ref).all()
        ]
        if not statuses or any(item != expected for item in statuses):
            db.rollback()
            return False
        setattr(booking, column, db.scalar(select(func.now())))
        db.commit()
        return True
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def _release(booking_ref: str, kind: str) -> None:
    column = Booking.reserved_email_sent_at if kind == "reserved" else Booking.paid_email_sent_at
    db = SessionLocal()
    try:
        db.query(Booking).filter(Booking.booking_ref == booking_ref).update(
            {column: None},
            synchronize_session=False,
        )
        db.commit()
    except Exception:
        db.rollback()
        log.exception("Could not clear the %s email claim for %s", kind, booking_ref)
    finally:
        db.close()
