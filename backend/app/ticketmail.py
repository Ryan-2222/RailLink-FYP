"""Ticket text for the hold email and the payment email.

The payment message is HTML. Each paid seat gets an inline QR whose payload
is that ticket's signed boarding code, the same string the app already shows.
A hold lists the same fields and never includes a boarding code: the code
does not exist until the ticket is paid, and the gate would have nothing
valid to read.
"""

import io
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from html import escape
from textwrap import dedent

import segno


def boarding_qr_png(payload: str) -> bytes:
    """PNG of a standard QR code that contains `payload` and nothing else.

    Error correction M matches the ticket screen. The quiet zone is the four
    modules from the QR spec, so the code can still be scanned if a mail
    client trims the edge of the image.
    """
    if payload == "":
        raise ValueError("QR payload is empty")
    buffer = io.BytesIO()
    segno.make_qr(payload, error="m").save(buffer, kind="png", scale=8, border=4)
    png = buffer.getvalue()
    if not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise RuntimeError("QR encoder did not write a PNG")
    return png


def content_id(ticket_id: int) -> str:
    """CID for one seat. The HTML image uses `cid:` plus this value."""
    return f"ticket-{int(ticket_id)}@raillink"


@dataclass(frozen=True)
class TicketCopy:
    ticket_id: int
    passenger_name: str
    seat_no: str
    train_code: str
    service_date: str
    origin: str
    destination: str
    departs: str
    fare: Decimal
    boarding_code: str | None = None


@dataclass(frozen=True)
class EmailContent:
    subject: str
    plain: str
    html: str
    inline_images: tuple[tuple[str, bytes], ...]


def render_email(
    booking_ref: str,
    tickets: Sequence[TicketCopy],
    kind: str,
    *,
    hold_minutes: int | None = None,
    hold_until: str | None = None,
) -> EmailContent:
    """Plain text, HTML, and any inline QR images for one booking email."""
    if kind not in ("reserved", "paid"):
        raise ValueError(f"unknown booking email kind: {kind}")
    if not tickets:
        raise ValueError("a booking email needs at least one ticket")
    paid = kind == "paid"
    shown = tuple(_show(ticket) for ticket in tickets)
    if len({ticket.ticket_id for ticket in shown}) != len(shown):
        raise ValueError("each ticket in one email needs its own id")
    if paid and any(not ticket.boarding_code for ticket in shown):
        raise ValueError("a paid ticket email needs a boarding code for every seat")
    if kind == "reserved":
        if hold_minutes is None:
            raise ValueError("a hold email needs the hold length")
        # Drop any code the caller attached. A hold must not carry one.
        shown = tuple(_without_code(ticket) for ticket in shown)

    images = tuple(_image(ticket) for ticket in shown if ticket.boarding_code)
    subject = (
        f"RailLink {booking_ref}: payment received"
        if paid
        else f"RailLink {booking_ref}: seats held"
    )
    closing = _closing(kind, hold_minutes=hold_minutes, hold_until=hold_until)
    plain = _plain(booking_ref, shown, paid=paid, closing=closing)
    html = _html(booking_ref, shown, paid=paid, closing=closing, heading=_heading(paid))
    return EmailContent(subject=subject, plain=plain, html=html, inline_images=images)


def _show(ticket: TicketCopy) -> TicketCopy:
    return TicketCopy(
        ticket_id=int(ticket.ticket_id),
        passenger_name=_single_line(ticket.passenger_name),
        seat_no=_single_line(ticket.seat_no),
        train_code=_single_line(ticket.train_code),
        service_date=_single_line(ticket.service_date),
        origin=_single_line(ticket.origin),
        destination=_single_line(ticket.destination),
        departs=_single_line(ticket.departs),
        fare=Decimal(ticket.fare),
        boarding_code=ticket.boarding_code,
    )


def _without_code(ticket: TicketCopy) -> TicketCopy:
    return TicketCopy(
        ticket_id=ticket.ticket_id,
        passenger_name=ticket.passenger_name,
        seat_no=ticket.seat_no,
        train_code=ticket.train_code,
        service_date=ticket.service_date,
        origin=ticket.origin,
        destination=ticket.destination,
        departs=ticket.departs,
        fare=ticket.fare,
        boarding_code=None,
    )


def _image(ticket: TicketCopy) -> tuple[str, bytes]:
    code = ticket.boarding_code or ""
    return content_id(ticket.ticket_id), boarding_qr_png(code)


def _single_line(value: str) -> str:
    return value.replace("\r\n", " ").replace("\n", " ").replace("\r", " ").strip()


def _money(fare: Decimal) -> str:
    return f"HK${Decimal(fare):.2f}"


def _heading(paid: bool) -> str:
    return "Payment received" if paid else "Seats held"


def _closing(kind: str, *, hold_minutes: int | None, hold_until: str | None) -> str:
    if kind == "reserved":
        until = hold_until or "unknown"
        return (
            f"Your seats are held for {hold_minutes} minutes, until {until}.\n"
            "Pay before then, or the seats will be released and you will not be charged.\n"
            "This hold does not include a boarding code."
        )
    return (
        "Your payment was received. Show the QR code for each seat at the gate.\n"
        "Each boarding code is the same code the gate reads from that seat's QR image."
    )


def _plain(booking_ref: str, tickets: Sequence[TicketCopy], *, paid: bool, closing: str) -> str:
    blocks = [f"Booking reference: {booking_ref}", ""]
    blocks.append("\n\n".join(_plain_ticket(ticket, paid=paid) for ticket in tickets))
    total = sum((ticket.fare for ticket in tickets), Decimal("0.00"))
    label = "Total paid" if paid else "Total"
    blocks.extend(["", f"{label}: {_money(total)}", "", closing])
    return "\n".join(blocks) + "\n"


def _plain_ticket(ticket: TicketCopy, *, paid: bool) -> str:
    lines = [
        f"Passenger: {ticket.passenger_name}",
        f"Seat: {ticket.seat_no}",
        f"Train: {ticket.train_code}",
        f"Date: {ticket.service_date}",
        f"Origin: {ticket.origin}",
        f"Destination: {ticket.destination}",
        f"Departs: {ticket.departs}",
        f"Fare: {_money(ticket.fare)}",
    ]
    if paid:
        lines.append(f"Boarding code: {ticket.boarding_code}")
    return "\n".join(lines)


def _html(
    booking_ref: str,
    tickets: Sequence[TicketCopy],
    *,
    paid: bool,
    closing: str,
    heading: str,
) -> str:
    cards = "".join(_html_ticket(ticket, booking_ref=booking_ref, paid=paid) for ticket in tickets)
    total = sum((ticket.fare for ticket in tickets), Decimal("0.00"))
    label = "Total paid" if paid else "Total"
    ref = _esc(booking_ref)
    body = dedent(
        f"""\
        <!DOCTYPE html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>{_esc(heading)}</title>
        </head>
        <body style="margin:0;padding:0;background-color:#f1f5f9;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1f5f9;">
        <tr>
        <td align="center" style="padding:24px 12px;">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background-color:#ffffff;border-radius:12px;">
        <tr>
        <td style="background-color:#115e59;color:#ffffff;padding:20px 24px;font-family:Arial,Helvetica,sans-serif;">
        <p style="margin:0;font-size:13px;letter-spacing:0.06em;">RailLink</p>
        <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;">{_esc(heading)}</h1>
        <p style="margin:8px 0 0;font-size:14px;">Booking {ref}</p>
        </td>
        </tr>
        <tr>
        <td style="padding:20px 24px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;font-size:15px;line-height:1.5;">
        <p style="margin:0 0 16px;">Booking reference <strong style="font-family:Consolas,Menlo,monospace;">{ref}</strong></p>
        {cards}
        <p style="margin:0 0 12px;font-size:16px;font-weight:bold;">{_esc(label)}: {_esc(_money(total))}</p>
        {_html_paragraphs(closing)}
        </td>
        </tr>
        </table>
        </td>
        </tr>
        </table>
        </body>
        </html>
        """
    )
    return body.strip() + "\n"


def _html_paragraphs(text: str) -> str:
    return "".join(
        f'<p style="margin:0 0 8px;">{_esc(line)}</p>' for line in text.split("\n") if line
    )


def _html_ticket(ticket: TicketCopy, *, booking_ref: str, paid: bool) -> str:
    passenger = _esc(ticket.passenger_name)
    seat = _esc(ticket.seat_no)
    train = _esc(ticket.train_code)
    service_date = _esc(ticket.service_date)
    origin = _esc(ticket.origin)
    destination = _esc(ticket.destination)
    departs = _esc(ticket.departs)
    fare = _esc(_money(ticket.fare))
    ref = _esc(booking_ref)
    qr = ""
    if paid and ticket.boarding_code:
        cid = content_id(ticket.ticket_id)
        alt = _esc(f"Gate QR code for {ticket.passenger_name}, seat {ticket.seat_no}")
        code = _esc(ticket.boarding_code)
        qr = (
            '<p style="margin:16px 0 0;text-align:center;">'
            f'<img src="cid:{cid}" width="280" height="280" alt="{alt}" '
            'style="display:block;margin:0 auto;border:0;background-color:#ffffff;">'
            "</p>"
            '<p style="margin:12px 0 0;font-size:12px;line-height:1.4;color:#334155;word-break:break-all;">'
            "Boarding code<br>"
            f'<span style="font-family:Consolas,Menlo,monospace;">{code}</span>'
            "</p>"
        )
    fields = _field_table(
        (
            ("Passenger", passenger),
            ("Seat", f'<span style="font-size:18px;">{seat}</span>'),
            ("Train", train),
            ("Date", service_date),
            ("Origin", origin),
            ("Destination", destination),
            ("Departs", departs),
            ("Fare", fare),
        )
    )
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        'style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:8px;">'
        '<tr><td style="padding:16px;">'
        f'<p style="margin:0;font-size:18px;font-weight:bold;">{origin} to {destination}</p>'
        f"{fields}"
        '<p style="margin:12px 0 0;font-size:13px;color:#64748b;">Booking '
        f'<span style="font-family:Consolas,Menlo,monospace;color:#0f172a;">{ref}</span></p>'
        f"{qr}"
        "</td></tr></table>"
    )


def _field_table(pairs: Sequence[tuple[str, str]]) -> str:
    rows: list[str] = []
    for index in range(0, len(pairs), 2):
        cells = "".join(_field_cell(label, value) for label, value in pairs[index : index + 2])
        rows.append(f"<tr>{cells}</tr>")
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        'style="margin-top:8px;">'
        + "".join(rows)
        + "</table>"
    )


def _field_cell(label: str, value: str) -> str:
    return (
        '<td style="padding:8px 12px 0 0;vertical-align:top;" width="50%">'
        f'<p style="margin:0;font-size:12px;color:#64748b;">{label}</p>'
        f'<p style="margin:2px 0 0;font-weight:bold;">{value}</p>'
        "</td>"
    )


def _esc(value: str) -> str:
    return escape(value, quote=True)
