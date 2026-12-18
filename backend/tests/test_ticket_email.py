"""Hold emails list the seats. Paid emails embed a gate QR of ticket_code."""

import io
import re
import ssl
from datetime import datetime
from decimal import Decimal

import pytest
import zxingcpp
from PIL import Image

from app.config import Settings, settings
from app.mailer import MailNotConfigured, build_message, send_email
from app.ticketmail import TicketCopy, content_id, render_email
from app.ticketsign import open_ticket_code
from test_booking_flow import _book, _find, _fulfill

_IMG_SRC = re.compile(r'<img\b[^>]*\ssrc="([^"]+)"', re.IGNORECASE)


def decode_qr(png: bytes) -> str:
    image = Image.open(io.BytesIO(png))
    assert min(image.size) >= 200
    found = zxingcpp.read_barcodes(image)
    assert len(found) == 1
    return found[0].text


def image_parts(message) -> list[tuple[str, bytes]]:
    found = []
    for part in message.walk():
        if part.get_content_type() != "image/png":
            continue
        header = part["Content-ID"]
        assert header is not None
        cid = str(header).strip().removeprefix("<").removesuffix(">")
        assert part.get_content_disposition() == "inline"
        assert part.get("Content-Transfer-Encoding") == "base64"
        payload = part.get_content()
        assert payload.startswith(b"\x89PNG\r\n\x1a\n")
        found.append((cid, payload))
    return found


def smtp_message(monkeypatch, to, subject, body, *, html=None, images=None):
    """Run the real sender against a stand-in SMTP server and return the message."""
    captured = {}

    class FakeSMTP:
        def __init__(self, host, port, timeout=None):
            captured["target"] = (host, port)

        def starttls(self):
            raise AssertionError("STARTTLS was not requested")

        def login(self, username, password):
            raise AssertionError("SMTP login was not requested")

        def send_message(self, message):
            captured["message"] = message

        def quit(self):
            captured["quit"] = True

    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_port", 587)
    monkeypatch.setattr(settings, "smtp_username", "")
    monkeypatch.setattr(settings, "smtp_password", "")
    monkeypatch.setattr(settings, "smtp_starttls", False)
    monkeypatch.setattr(settings, "smtp_use_ssl", False)
    monkeypatch.setattr("app.mailer.smtplib.SMTP", FakeSMTP)
    monkeypatch.setattr("app.mailer.smtplib.SMTP_SSL", FakeSMTP)
    send_email(to, subject, body, html=html, inline_images=images)
    assert captured["quit"] is True
    assert captured["target"] == ("smtp.example.com", 587)
    return captured["message"]


@pytest.mark.unit
def test_unset_smtp_does_not_open_a_connection(monkeypatch):
    assert Settings.model_fields["smtp_host"].default == ""
    assert Settings.model_fields["smtp_port"].default == 587
    assert Settings.model_fields["smtp_starttls"].default is False
    monkeypatch.setattr(settings, "smtp_host", "  ")

    def opened(*args, **kwargs):
        raise AssertionError("SMTP connection was opened")

    monkeypatch.setattr("app.mailer.smtplib.SMTP", opened)
    monkeypatch.setattr("app.mailer.smtplib.SMTP_SSL", opened)
    with pytest.raises(MailNotConfigured, match="SMTP_HOST is empty"):
        send_email("ada@example.com", "Held", "body")


@pytest.mark.unit
@pytest.mark.parametrize("implicit_tls", [False, True], ids=["starttls", "implicit-tls"])
def test_smtp_verifies_the_server_before_login(monkeypatch, implicit_tls):
    captured = {}

    def check_tls(context):
        assert isinstance(context, ssl.SSLContext)
        assert context.check_hostname is True
        assert context.verify_mode == ssl.CERT_REQUIRED

    class FakeSMTP:
        def __init__(self, host, port, timeout=None, *, context=None):
            captured["target"] = (host, port)
            captured["order"] = []
            if implicit_tls:
                check_tls(context)
                captured["order"].append("ssl")
            else:
                assert context is None

        def starttls(self, *, context=None):
            assert not implicit_tls
            check_tls(context)
            captured["order"].append("starttls")

        def login(self, username, password):
            captured["order"].append(("login", username, password))

        def send_message(self, message):
            captured["order"].append("send")
            captured["message"] = message

        def quit(self):
            captured["order"].append("quit")

    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    port = 465 if implicit_tls else 587
    monkeypatch.setattr(settings, "smtp_port", port)
    monkeypatch.setattr(settings, "smtp_username", "raillink.cs@gmail.com")
    monkeypatch.setattr(settings, "smtp_password", "placeholder-not-a-password")
    monkeypatch.setattr(settings, "smtp_from", "RailLink <raillink.cs@gmail.com>")
    monkeypatch.setattr(settings, "smtp_starttls", not implicit_tls)
    monkeypatch.setattr(settings, "smtp_use_ssl", implicit_tls)

    def wrong_mode(*args, **kwargs):
        pytest.fail("Wrong SMTP transport selected")

    monkeypatch.setattr("app.mailer.smtplib.SMTP", wrong_mode if implicit_tls else FakeSMTP)
    monkeypatch.setattr("app.mailer.smtplib.SMTP_SSL", FakeSMTP if implicit_tls else wrong_mode)

    send_email("ada@example.com", "subject", "body")

    assert captured["target"] == ("smtp.example.com", port)
    assert captured["order"] == [
        "ssl" if implicit_tls else "starttls",
        ("login", "raillink.cs@gmail.com", "placeholder-not-a-password"),
        "send",
        "quit",
    ]
    assert captured["message"]["From"] == "RailLink <raillink.cs@gmail.com>"


@pytest.mark.unit
def test_smtp_credentials_require_tls(monkeypatch):
    monkeypatch.setattr(settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(settings, "smtp_username", "example")
    monkeypatch.setattr(settings, "smtp_password", "placeholder-not-a-password")
    monkeypatch.setattr(settings, "smtp_starttls", False)
    monkeypatch.setattr(settings, "smtp_use_ssl", False)
    monkeypatch.setattr("app.mailer.smtplib.SMTP", lambda *a, **kw: pytest.fail("Opened plaintext SMTP"))
    with pytest.raises(MailNotConfigured, match="TLS"):
        send_email("ada@example.com", "subject", "body")


def _ticket(**overrides) -> TicketCopy:
    fields = dict(
        ticket_id=7,
        passenger_name="Ada Lovelace",
        seat_no="01A",
        train_code="G6531",
        service_date="2026-10-22",
        origin="Hong Kong West Kowloon",
        destination="Futian",
        departs="08:15",
        fare=Decimal("75.00"),
        boarding_code=None,
    )
    fields.update(overrides)
    return TicketCopy(**fields)


def _codes() -> tuple[str, str]:
    first = "RAILLINK:2:RL-1:7:G6531:2026-10-22:01A:abc&<>{}"
    second = "RAILLINK:2:RL-1:8:G6581:2026-10-23:12F:other-code"
    return first, second


@pytest.mark.unit
def test_paid_email_is_html_and_the_qr_is_the_boarding_code(monkeypatch):
    first, second = _codes()
    ada = _ticket(boarding_code=first, passenger_name='Ann {vip} & <b>"Q"')
    grace = _ticket(
        ticket_id=8,
        passenger_name="Grace Hopper",
        seat_no="12F",
        train_code="G6581",
        service_date="2026-10-23",
        origin="Futian",
        destination="GuangZhouNan",
        departs="09:40",
        fare=Decimal("10.50"),
        boarding_code=second,
    )
    content = render_email("RL-1", [ada, grace], "paid")
    mime = smtp_message(
        monkeypatch,
        "ada@example.com",
        content.subject,
        content.plain,
        html=content.html,
        images=content.inline_images,
    )

    assert content.subject == "RailLink RL-1: payment received"
    assert mime.get_content_type() == "multipart/alternative"
    types = [part.get_content_type() for part in mime.walk()]
    assert "text/plain" in types
    assert "text/html" in types
    assert "multipart/related" in types
    assert "held for" not in content.plain
    assert "held for" not in content.html
    plain_mail = mime.get_body(preferencelist=("plain",)).get_content()
    html_mail = mime.get_body(preferencelist=("html",)).get_content()
    visible = (content.plain, plain_mail, content.html, html_mail)

    for ticket, code in ((ada, first), (grace, second)):
        for text in visible:
            assert ticket.seat_no in text
            assert ticket.train_code in text
            assert ticket.service_date in text
            assert ticket.origin in text
            assert ticket.destination in text
            assert ticket.departs in text
            assert f"HK${ticket.fare:.2f}" in text
            assert "RL-1" in text
        assert code in content.plain
        assert code in plain_mail

    assert ada.passenger_name in content.plain
    assert ada.passenger_name in plain_mail
    assert grace.passenger_name in content.html
    assert grace.passenger_name in html_mail
    escaped_name = 'Ann {vip} &amp; &lt;b&gt;&quot;Q&quot;'
    assert escaped_name in content.html
    assert escaped_name in html_mail
    assert f'alt="Gate QR code for {escaped_name}, seat 01A"' in html_mail
    assert "<b>" not in content.html
    assert "abc&amp;&lt;&gt;{}" in html_mail
    assert "abc&<>" not in content.html
    assert "abc&<>" not in html_mail
    assert "Total paid: HK$85.50" in content.plain
    assert "Total paid: HK$85.50" in content.html
    srcs = _IMG_SRC.findall(content.html)
    assert srcs == [f"cid:{content_id(ada.ticket_id)}", f"cid:{content_id(grace.ticket_id)}"]
    assert all(src.startswith("cid:") for src in srcs)
    assert "http://" not in content.html
    assert "https://" not in content.html

    images = image_parts(mime)
    assert [cid for cid, _ in images] == [content_id(7), content_id(8)]
    assert [png for _, png in images] == [png for _, png in content.inline_images]
    assert decode_qr(images[0][1]) == first
    assert decode_qr(images[1][1]) == second


@pytest.mark.unit
def test_hold_email_drops_a_boarding_code_and_has_no_qr():
    leaked = "RAILLINK:2:SHOULD-NOT-LEAK"
    content = render_email(
        "RL-9",
        [_ticket(boarding_code=leaked, passenger_name="Ada\nLovelace")],
        "reserved",
        hold_minutes=12,
        hold_until="2026-03-01 09:30 UTC",
    )
    mime = build_message("ada@example.com", content.subject, content.plain, html=content.html)

    assert content.subject == "RailLink RL-9: seats held"
    assert content.inline_images == ()
    assert image_parts(mime) == []
    assert "multipart/related" not in [part.get_content_type() for part in mime.walk()]
    assert "cid:" not in content.html
    assert "SHOULD-NOT-LEAK" not in content.plain
    assert "SHOULD-NOT-LEAK" not in content.html
    assert "RAILLINK:" not in content.plain
    assert "RAILLINK:" not in content.html
    assert "<img" not in content.html
    assert "Ada Lovelace" in content.plain
    assert "Ada Lovelace" in content.html
    assert "Your seats are held for 12 minutes, until 2026-03-01 09:30 UTC." in content.plain
    assert "2026-03-01 09:30 UTC" in content.html
    assert "This hold does not include a boarding code." in content.plain
    assert "HK$75.00" in content.plain
    assert "Total: HK$75.00" in content.html


@pytest.mark.unit
def test_a_paid_email_without_a_code_is_refused():
    with pytest.raises(ValueError):
        render_email("RL-1", [_ticket(boarding_code=None)], "paid")
    with pytest.raises(ValueError):
        render_email("RL-1", [_ticket(boarding_code="")], "paid")
    with pytest.raises(ValueError):
        render_email("RL-1", [], "reserved", hold_minutes=10, hold_until="2026-01-01 00:00 UTC")
    with pytest.raises(ValueError):
        render_email("RL-1", [_ticket(), _ticket()], "paid")


@pytest.mark.unit
def test_inline_images_must_be_pngs_the_html_shows():
    png = b"\x89PNG\r\n\x1a\nnot-really"
    with pytest.raises(ValueError):
        build_message("a@b.c", "subject", "body", inline_images=(("ticket-1@raillink", png),))
    html = '<html><img src="cid:ticket-1@raillink" alt="qr"></html>'
    with pytest.raises(ValueError):
        build_message("a@b.c", "subject", "body", html=html, inline_images=(("ticket-1@raillink", b"GIF89a"),))
    with pytest.raises(ValueError):
        build_message("a@b.c", "subject", "body", html="<html></html>", inline_images=(("missing@raillink", png),))


def test_hold_email_lists_the_ticket_and_has_no_boarding_qr(run, mailbox, monkeypatch):
    booked = _book(run, "01A")
    ticket = booked["tickets"][0]
    assert ticket["ticket_code"] is None
    assert len(mailbox.messages) == 1
    message = mailbox.messages[0]
    html = message["html"]
    depart = datetime.fromisoformat(ticket["depart_at"]).strftime("%H:%M")
    expires = datetime.fromisoformat(booked["hold_expires_at"]).strftime("%Y-%m-%d %H:%M UTC")

    assert "seats held" in message["subject"]
    assert booked["booking_ref"] in message["subject"]
    for text in (message["body"], html):
        assert ticket["passenger_name"] in text
        assert ticket["seat_no"] in text
        assert ticket["train_code"] in text
        assert ticket["service_date"] in text
        assert ticket["origin"] in text
        assert ticket["destination"] in text
        assert depart in text
        assert "HK$100.00" in text
        assert booked["booking_ref"] in text
        assert expires in text
    assert "Your seats are held for" in message["body"]
    assert message["inline_images"] == ()
    assert "cid:" not in html
    assert "<img" not in html
    assert "RAILLINK:" not in message["body"]
    assert "RAILLINK:" not in html

    mime = smtp_message(
        monkeypatch,
        message["to"],
        message["subject"],
        message["body"],
        html=html,
        images=message["inline_images"],
    )
    assert mime.get_content_type() == "multipart/alternative"
    assert image_parts(mime) == []
    assert "text/html" in [part.get_content_type() for part in mime.walk()]
    assert "text/plain" in [part.get_content_type() for part in mime.walk()]


def test_paid_email_embeds_a_qr_of_each_ticket_code(run, mailbox, monkeypatch):
    booked = _book(run, ["01A", "01B"])
    mailbox.messages.clear()
    _fulfill(run, booked, "pi_gate_qr")
    listed = _find(run, booked["booking_ref"])
    tickets = listed["tickets"]
    assert listed["status"] == "paid"
    assert len(tickets) == 2
    assert all(ticket["ticket_code"] for ticket in tickets)

    paid = [message for message in mailbox.messages if "payment received" in message["subject"]]
    assert len(paid) == 1
    message = paid[0]
    html = message["html"]
    assert message["subject"].startswith("RailLink ")
    assert booked["booking_ref"] in message["subject"]
    assert "held for" not in message["body"]
    assert "held for" not in html
    assert "<html" in html.lower()
    assert "Total paid: HK$200.00" in message["body"]

    for ticket in tickets:
        depart = datetime.fromisoformat(ticket["depart_at"]).strftime("%H:%M")
        for text in (message["body"], html):
            assert ticket["passenger_name"] in text
            assert ticket["seat_no"] in text
            assert ticket["train_code"] in text
            assert ticket["service_date"] in text
            assert ticket["origin"] in text
            assert ticket["destination"] in text
            assert depart in text
            assert "HK$100.00" in text
            assert ticket["booking_ref"] in text
            assert ticket["ticket_code"] in text

    srcs = _IMG_SRC.findall(html)
    assert len(srcs) == 2
    assert all(src.startswith("cid:") and "http" not in src for src in srcs)
    assert "http://" not in html
    assert "https://" not in html

    mime = smtp_message(
        monkeypatch,
        message["to"],
        message["subject"],
        message["body"],
        html=html,
        images=message["inline_images"],
    )
    assert mime.get_content_type() == "multipart/alternative"
    assert "multipart/related" in [part.get_content_type() for part in mime.walk()]
    images = image_parts(mime)
    assert len(images) == len(tickets)
    decoded = {}
    for cid, png in images:
        assert f'src="cid:{cid}"' in html
        code = decode_qr(png)
        booking_ref, ticket_id, train_code, service_date, seat_no = open_ticket_code(code)
        match = next(ticket for ticket in tickets if ticket["seat_no"] == seat_no)
        assert code == match["ticket_code"]
        assert booking_ref == match["booking_ref"]
        assert ticket_id == match["id"]
        assert train_code == match["train_code"]
        assert service_date == match["service_date"]
        decoded[seat_no] = code
    assert set(decoded) == {ticket["seat_no"] for ticket in tickets}
    assert len(set(decoded.values())) == 2
    plain = mime.get_body(preferencelist=("plain",)).get_content()
    assert all(ticket["ticket_code"] in plain for ticket in tickets)
