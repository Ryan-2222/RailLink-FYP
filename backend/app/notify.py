"""One reservation email and one paid email per booking.

The paid message is sent only after Stripe has confirmed the payment, from
`fulfill_checkout` (the browser return and the webhook). It is HTML, with a
plain-text copy, and each seat's gate QR is that ticket's signed boarding
code. The hold message lists the same ticket fields and does not include a
boarding code. The seat hold length comes from HOLD_MINUTES.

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
from app.ticketmail import EmailContent, TicketCopy, render_email
from app.ticketsign import ticket_code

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
    to, content = message
    if not _claim(booking_ref, kind):
        return
    try:
        send_email(
            to,
            content.subject,
            content.plain,
            html=content.html,
            inline_images=content.inline_images,
        )
    except MailNotConfigured:
        _release(booking_ref, kind)
        log.info("SMTP is not configured; skipped the %s email for %s", kind, booking_ref)
    except Exception:
        _release(booking_ref, kind)
        raise


def _compose(booking_ref: str, kind: str) -> tuple[str, EmailContent] | None:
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
        return to, _content(booking, tickets, kind)
    finally:
        db.close()


def _content(booking: Booking, tickets: list[Ticket], kind: str) -> EmailContent:
    if kind == "reserved":
        copies = [_ticket_copy(ticket, boarding_code=None) for ticket in tickets]
        return render_email(
            booking.booking_ref,
            copies,
            "reserved",
            hold_minutes=settings.hold_minutes,
            hold_until=_format_utc(hold_expires_at(tickets)),
        )
    copies = []
    for ticket in tickets:
        # Paid and used tickets are the only ones with a code. This email is
        # sent for a booking whose tickets are all paid.
        code = ticket_code(ticket)
        if not code:
            raise RuntimeError(f"paid ticket {ticket.id} has no boarding code")
        copies.append(_ticket_copy(ticket, boarding_code=code))
    return render_email(booking.booking_ref, copies, "paid")


def _ticket_copy(ticket: Ticket, *, boarding_code: str | None) -> TicketCopy:
    depart = ticket.board_stop.depart_at
    return TicketCopy(
        ticket_id=ticket.id,
        passenger_name=ticket.passenger_name,
        seat_no=ticket.seat_no,
        train_code=ticket.schedule.train.code,
        service_date=ticket.schedule.service_date.isoformat(),
        origin=ticket.board_stop.station.name,
        destination=ticket.alight_stop.station.name,
        departs=depart.strftime("%H:%M") if depart else "unknown",
        fare=Decimal(ticket.fare),
        boarding_code=boarding_code,
    )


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
