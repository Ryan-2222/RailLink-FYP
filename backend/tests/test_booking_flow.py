"""Hold emails, contact details, full-fare refunds, and party-size search."""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

from sqlalchemy import func, select

from app.clock import TIMETABLE_ZONE
from app.config import settings
from app.db import SessionLocal
from app.models import Booking, ScheduleStop
from app.payments import CheckoutPayment
from app.refunds import to_cents
from app.routers.bookings import fulfill_checkout


def test_a_refund_amount_is_sent_to_stripe_in_cents():
    assert to_cents(Decimal("100.00")) == 10000
    assert to_cents(Decimal("10.01")) == 1001


def test_bookings_require_authentication_and_cannot_be_cached(run):
    assert run.client.get("/bookings").status_code == 401
    rejected = run.client.get("/bookings", headers={"Authorization": "Bearer expired"})
    assert rejected.status_code == 401
    assert rejected.headers["cache-control"] == "no-store"
    response = run.client.get("/bookings", headers=run.headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"


def test_fresh_and_replayed_holds_release_their_connection_before_email(run, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.models import User
    from app.routers import bookings
    from app.schemas import BookingIn

    small = create_engine(settings.database_url, pool_size=1, max_overflow=0, pool_timeout=0.4,
                          isolation_level="READ COMMITTED")
    make_session = sessionmaker(bind=small, autoflush=False)
    at_delivery = []
    key = str(uuid.uuid4())
    monkeypatch.setattr(bookings, "deliver_booking_email", lambda ref, kind: at_delivery.append(small.pool.checkedout()))
    try:
        for replay in (False, True):
            with make_session() as db:
                response = bookings.create_booking(BookingIn(**_body(run)), db, db.get(User, run.user_id), key, None)
                assert response.status_code == 201
                assert (response.headers.get("Idempotent-Replayed") == "true") == replay
        assert at_delivery == [0, 0]
    finally:
        small.dispose()


def test_database_requests_wait_without_starving_handlers(run, monkeypatch):
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app import db
    from app.main import app

    small = create_engine(settings.database_url, pool_size=2, max_overflow=0, pool_timeout=1,
                          isolation_level="READ COMMITTED")
    monkeypatch.setattr(settings, "db_pool_size", 2)
    monkeypatch.setattr(settings, "db_max_overflow", 0)
    monkeypatch.setattr(settings, "smtp_host", "")
    monkeypatch.setattr(db, "SessionLocal", sessionmaker(bind=small, autoflush=False))
    barrier = threading.Barrier(48)

    def attempt(index):
        barrier.wait(timeout=10)
        headers = {**run.headers, "Idempotency-Key": f"limited-{index}"}
        return client.post("/bookings", json=_body(run), headers=headers).status_code

    try:
        with TestClient(app, raise_server_exceptions=False) as client, ThreadPoolExecutor(max_workers=48) as pool:
            replies = list(pool.map(attempt, range(48)))
        assert sorted(replies) == [201] + [409] * 47
        assert small.pool.checkedout() == 0
    finally:
        small.dispose()


def test_database_wait_has_a_limit_and_releases_capacity_after_failure(monkeypatch):
    import asyncio
    from contextlib import asynccontextmanager

    import pytest
    from fastapi import HTTPException, Request

    from app import db

    monkeypatch.setattr(db, "REQUEST_WAIT_SECONDS", 0.05)

    async def exercise():
        slots = asyncio.BoundedSemaphore(1)
        request = Request({"type": "http", "state": {"db_slots": slots}})
        enter = asynccontextmanager(db._database_slot)
        with pytest.raises(ValueError):
            async with enter(request):
                with pytest.raises(HTTPException) as error:
                    async with enter(request):
                        pytest.fail("admitted beyond the limit")
                assert error.value.status_code == 503
                assert error.value.headers["Retry-After"] == "1"
                raise ValueError("handler failed")
        async with enter(request):
            assert slots.locked()
        assert not slots.locked()

    asyncio.run(exercise())


def test_disabled_mail_does_not_open_a_database_session(run, monkeypatch):
    from app import notify

    calls = []
    monkeypatch.setattr(settings, "smtp_host", "  ")
    monkeypatch.setattr(notify, "_compose", lambda ref, kind: calls.append(kind))
    booked = _book(run, "01B")
    assert booked["status"] == "reserved"
    assert calls == []
    assert _booking_row(booked["booking_ref"]).reserved_email_sent_at is None


def test_reservation_email_is_sent_once_and_names_the_hold(run, mailbox, monkeypatch):
    monkeypatch.setattr(settings, "hold_minutes", 17)
    key = str(uuid.uuid4())
    headers = {**run.headers, "Idempotency-Key": key}
    first = run.client.post("/bookings", json=_body(run), headers=headers)
    second = run.client.post("/bookings", json=_body(run), headers=headers)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert len(mailbox.messages) == 1
    message = mailbox.messages[0]
    me = run.client.get("/auth/me", headers=run.headers).json()
    booked = first.json()
    assert message["to"] == me["email"]
    assert booked["booking_ref"] in message["subject"]
    assert "seats held" in message["subject"]
    assert "01A" in message["body"]
    assert run.station_name["A"] in message["body"]
    assert "17 minutes" in message["body"]
    expires = datetime.fromisoformat(booked["hold_expires_at"])
    assert expires.strftime("%Y-%m-%d %H:%M UTC") in message["body"]
    assert len(run.client.get("/bookings", headers=run.headers).json()) == 1


def test_a_mail_failure_keeps_the_booking_and_a_retry_sends_once(run, mailbox):
    key = str(uuid.uuid4())
    headers = {**run.headers, "Idempotency-Key": key}
    mailbox.fail = True
    failed = run.client.post("/bookings", json=_body(run, seat="01B"), headers=headers)
    assert failed.status_code == 201, failed.text
    assert mailbox.messages == []
    ref = failed.json()["booking_ref"]
    assert _booking_row(ref).reserved_email_sent_at is None
    assert run.client.get("/bookings", headers=run.headers).json()[0]["status"] == "reserved"

    mailbox.fail = False
    again = run.client.post("/bookings", json=_body(run, seat="01B"), headers=headers)
    assert again.status_code == 201, again.text
    assert again.json()["booking_ref"] == ref
    assert len(mailbox.messages) == 1
    assert _booking_row(ref).reserved_email_sent_at is not None


def test_paid_email_waits_for_stripe_and_is_sent_once(run, mailbox):
    reserved = _book(run, "01C")
    run.client.post(f"/bookings/{reserved['booking_ref']}/pay-mock", headers=run.headers)
    assert not any("payment received" in message["subject"] for message in mailbox.messages)

    booked = _book(run, "01D")
    mailbox.messages.clear()
    _fulfill(run, booked, "pi_paid_once")
    _fulfill(run, booked, "pi_paid_once")

    paid = [message for message in mailbox.messages if "payment received" in message["subject"]]
    assert len(paid) == 1
    assert booked["booking_ref"] in paid[0]["subject"]
    assert "01D" in paid[0]["body"]
    assert "held for" not in paid[0]["body"]
    assert _booking_row(booked["booking_ref"]).paid_email_sent_at is not None


def test_a_failed_paid_email_leaves_the_ticket_paid(run, mailbox):
    booked = _book(run, "01A")
    mailbox.messages.clear()
    mailbox.fail = True
    result = _fulfill(run, booked, "pi_mail_down")
    assert result.status == "paid"
    assert mailbox.messages == []
    assert _booking_row(booked["booking_ref"]).paid_email_sent_at is None

    mailbox.fail = False
    _fulfill(run, booked, "pi_mail_down")
    paid = [message for message in mailbox.messages if "payment received" in message["subject"]]
    assert len(paid) == 1


def test_contact_details_are_stored_and_used_as_the_email_address(run, mailbox):
    booked = _book(
        run,
        "01A",
        contact_email="trip@example.com",
        contact_phone="+852 9123 4567",
    )

    assert booked["contact_email"] == "trip@example.com"
    assert booked["contact_phone"] == "+852 9123 4567"
    assert mailbox.messages[0]["to"] == "trip@example.com"
    listed = run.client.get("/bookings", headers=run.headers).json()
    assert listed[0]["contact_email"] == "trip@example.com"
    assert listed[0]["contact_phone"] == "+852 9123 4567"


def test_blank_contact_is_omitted_and_a_bad_email_is_refused(run, mailbox):
    blank = _book(run, "01B", contact_email="  ", contact_phone="")
    assert blank["contact_email"] is None
    assert blank["contact_phone"] is None

    refused = run.client.post(
        "/bookings",
        json=_body(run, seat="01C", contact_email="not-an-email", contact_phone="abc"),
        headers=run.headers,
    )
    assert refused.status_code == 422, refused.text
    refs = {row["booking_ref"] for row in run.client.get("/bookings", headers=run.headers).json()}
    assert blank["booking_ref"] in refs
    assert len(refs) == 1


def test_orders_show_the_refund_before_cancel_and_a_second_cancel_does_not_pay_again(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01A")
    _fulfill(run, booked, "pi_refund_me")

    preview = _find(run, booked["booking_ref"])
    assert Decimal(preview["refund_available"]) == Decimal(preview["total_fare"])
    assert preview["refund_percent"] is None

    first = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    second = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)

    assert first.status_code == 200, first.text
    assert first.json()["status"] == "cancelled"
    assert Decimal(first.json()["refund_amount"]) == Decimal("100.00")
    assert first.json()["refund_id"] == "re_test_1"
    assert second.status_code == 200, second.text
    assert second.json()["refund_id"] == "re_test_1"
    assert calls == [
        {"intent": "pi_refund_me", "amount_cents": 10000, "idempotency_key": f"refund-{booked['booking_ref']}"}
    ]
    again = run.client.post("/bookings", json=_body(run, seat="01A"), headers=run.headers)
    assert again.status_code == 201, again.text


def test_a_refund_stays_the_full_fare_near_departure(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01B")
    _fulfill(run, booked, "pi_full")
    original = _shift_departure(run.stop["A"], minutes=30)
    try:
        preview = _find(run, booked["booking_ref"])
        cancelled = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    finally:
        _shift_departure(run.stop["A"], at=original)

    assert preview["refund_percent"] is None
    assert Decimal(preview["refund_available"]) == Decimal(preview["total_fare"])
    assert cancelled.status_code == 200, cancelled.text
    assert Decimal(cancelled.json()["refund_amount"]) == Decimal(booked["total_fare"])
    assert calls[0]["amount_cents"] == int((Decimal(booked["total_fare"]) * 100).quantize(Decimal("1")))


def test_a_refund_frees_only_that_segment(run, monkeypatch):
    _capture_refunds(monkeypatch)
    earlier = _book(run, "01A", board="A", alight="B")
    later = _book(run, "01A", board="B", alight="C")
    _fulfill(run, earlier, "pi_early")
    _fulfill(run, later, "pi_later")

    cancelled = run.client.post(f"/bookings/{earlier['booking_ref']}/cancel", headers=run.headers)
    assert cancelled.status_code == 200, cancelled.text

    kept = _find(run, later["booking_ref"])
    assert kept["status"] == "paid"
    rebook = run.client.post("/bookings", json=_body(run, seat="01A", board="A", alight="B"), headers=run.headers)
    blocked = run.client.post("/bookings", json=_body(run, seat="01A", board="B", alight="C"), headers=run.headers)
    assert rebook.status_code == 201, rebook.text
    assert blocked.status_code == 409, blocked.text


def test_two_cancels_at_once_refund_once(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01C")
    _fulfill(run, booked, "pi_race")
    barrier = threading.Barrier(2)

    def cancel() -> int:
        barrier.wait()
        return run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = list(pool.map(lambda _: cancel(), range(2)))

    assert sorted(codes) == [200, 200]
    assert len(calls) == 1
    assert _find(run, booked["booking_ref"])["status"] == "cancelled"


def test_a_used_ticket_is_not_refunded_or_changed(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, ["01A", "01B"])
    _fulfill(run, booked, "pi_used")
    admin = _admin(run)
    used_id = booked["tickets"][0]["id"]
    checked = admin.post(f"/admin/tickets/{used_id}/check-in")
    assert checked.status_code == 200, checked.text

    refused = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)

    assert refused.status_code == 400, refused.text
    assert "used" in refused.json()["detail"].lower()
    assert calls == []
    rows = {ticket["id"]: ticket["status"] for ticket in _find(run, booked["booking_ref"])["tickets"]}
    assert rows[used_id] == "used"
    assert rows[booked["tickets"][1]["id"]] == "paid"


def test_a_departed_train_cannot_be_refunded(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01D")
    _fulfill(run, booked, "pi_gone")
    original = _shift_departure(run.stop["A"], minutes=-5)
    try:
        preview = _find(run, booked["booking_ref"])
        refused = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    finally:
        _shift_departure(run.stop["A"], at=original)

    assert "departed" in preview["refund_unavailable_reason"].lower()
    assert refused.status_code == 400, refused.text
    assert calls == []
    assert _find(run, booked["booking_ref"])["status"] == "paid"


def test_a_stale_hold_release_does_not_refund_a_paid_ticket(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01A")
    _fulfill(run, booked, "pi_already_paid")

    refused = run.client.post(
        f"/bookings/{booked['booking_ref']}/cancel",
        params={"unpaid_only": "true"},
        headers=run.headers,
    )
    kept = _find(run, booked["booking_ref"])

    assert refused.status_code == 409, refused.text
    assert "paid" in refused.json()["detail"].lower()
    assert calls == []
    assert kept["status"] == "paid"
    assert kept["refund_id"] is None

    refunded = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    assert refunded.status_code == 200, refunded.text
    assert refunded.json()["status"] == "cancelled"
    assert calls[0]["intent"] == "pi_already_paid"


def test_unpaid_only_still_releases_a_reserved_hold(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    booked = _book(run, "01B")
    released = run.client.post(
        f"/bookings/{booked['booking_ref']}/cancel",
        params={"unpaid_only": "true"},
        headers=run.headers,
    )
    assert released.status_code == 200, released.text
    assert released.json()["status"] == "cancelled"
    assert calls == []


def test_pay_mock_and_a_reserved_hold_do_not_call_stripe(run, monkeypatch):
    def explode(*_args, **_kwargs):
        raise AssertionError("stripe refund should not run")

    monkeypatch.setattr("app.routers.bookings.refund_payment", explode)
    booked = _book(run, "01A")
    released = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    assert released.status_code == 200, released.text
    assert released.json()["status"] == "cancelled"

    paid = _book(run, "01B")
    run.client.post(f"/bookings/{paid['booking_ref']}/pay-mock", headers=run.headers)
    refused = run.client.post(f"/bookings/{paid['booking_ref']}/cancel", headers=run.headers)
    assert refused.status_code == 400, refused.text
    assert "stripe" in refused.json()["detail"].lower()
    assert _find(run, paid["booking_ref"])["status"] == "paid"


def test_search_hides_a_segment_without_enough_seats(run):
    schedule = run.client.get(f"/schedules/{run.schedule_id}", headers=run.headers).json()
    date = schedule["service_date"]

    for seat in ("01A", "01B", "01C"):
        taken = _book(run, seat, board="A", alight="B")
        assert taken["tickets"][0]["seat_no"] == seat

    # One seat is left, which is not enough for two passengers.
    short = _search(run, "A", "B", date, passengers=2)
    assert short == []
    one = _search(run, "A", "B", date, passengers=1)
    assert one[0]["remaining_seats"] == 1

    _book(run, "01D", board="A", alight="B")
    # Nothing left, so the run stays and the website can say Sold out.
    full = _search(run, "A", "B", date, passengers=1)
    assert full[0]["remaining_seats"] == 0
    omitted = _search(run, "A", "B", date, passengers=None)
    assert omitted[0]["remaining_seats"] == 0

    onward = _search(run, "B", "C", date, passengers=4)
    assert onward[0]["remaining_seats"] == 4
    overlapping = _search(run, "A", "C", date, passengers=1)
    assert overlapping[0]["remaining_seats"] == 0

    accepted = run.client.get(
        "/schedules/search",
        params={"origin": run.station_name["A"], "destination": run.station_name["C"], "date": date, "passengers": 9},
    )
    assert accepted.status_code == 200, accepted.text
    for count in (0, 10):
        refused = run.client.get(
            "/schedules/search",
            params={"origin": run.station_name["A"], "destination": run.station_name["C"], "date": date, "passengers": count},
        )
        assert refused.status_code == 422, refused.text


def _book(run, seat, board="A", alight="C", **extra) -> dict:
    response = run.client.post("/bookings", json=_body(run, seat, board, alight, **extra), headers=run.headers)
    assert response.status_code == 201, response.text
    return response.json()


def _body(run, seat="01A", board="A", alight="C", **extra) -> dict:
    seats = [seat] if isinstance(seat, str) else list(seat)
    body = {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station[board],
        "alight_station_id": run.station[alight],
        "seat_nos": seats,
        "passenger_names": [f"Passenger {index + 1}" for index in range(len(seats))],
    }
    body.update(extra)
    return body


def _fulfill(run, booked: dict, intent: str):
    cents = int((Decimal(booked["total_fare"]) * 100).quantize(Decimal("1")))
    payment = CheckoutPayment(
        booking_ref=booked["booking_ref"],
        user_id=run.user_id,
        amount_total=cents,
        currency="hkd",
        payment_status="paid",
        payment_intent=intent,
    )
    db = SessionLocal()
    try:
        return fulfill_checkout(db, payment)
    finally:
        db.close()


def _capture_refunds(monkeypatch):
    calls = []

    def fake(intent, *, amount_cents=None, idempotency_key=None):
        calls.append({"intent": intent, "amount_cents": amount_cents, "idempotency_key": idempotency_key})
        return "re_test_1"

    monkeypatch.setattr("app.routers.bookings.refund_payment", fake)
    return calls


def _find(run, ref: str) -> dict:
    rows = run.client.get("/bookings", headers=run.headers).json()
    return next(row for row in rows if row["booking_ref"] == ref)


def _booking_row(ref: str):
    db = SessionLocal()
    try:
        row = db.query(Booking).filter(Booking.booking_ref == ref).one()
        return SimpleNamespace(
            reserved_email_sent_at=row.reserved_email_sent_at,
            paid_email_sent_at=row.paid_email_sent_at,
        )
    finally:
        db.close()


def _search(run, board: str, alight: str, date: str, passengers: int | None):
    params = {
        "origin": run.station_name[board],
        "destination": run.station_name[alight],
        "date": date,
    }
    if passengers is not None:
        params["passengers"] = passengers
    response = run.client.get("/schedules/search", params=params)
    assert response.status_code == 200, response.text
    return [row for row in response.json() if row["schedule_id"] == run.schedule_id]


def _shift_departure(stop_id: int, minutes: int = 0, at: datetime | None = None) -> datetime:
    db = SessionLocal()
    try:
        stop = db.get(ScheduleStop, stop_id)
        previous = stop.depart_at
        if at is None:
            now = db.scalar(select(func.now()))
            stop.depart_at = now + TIMETABLE_ZONE.utcoffset(None) + timedelta(minutes=minutes)
        else:
            stop.depart_at = at
        db.commit()
        return previous
    finally:
        db.close()


def _admin(run):
    import secrets

    from fastapi.testclient import TestClient

    from app.main import app
    from app.models import User
    from app.security import hash_password

    email = f"refund-admin-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("adminpass1"), is_admin=True)
    db.add(user)
    db.commit()
    run.extra_user_ids.append(user.id)
    db.close()
    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "adminpass1"}).json()["access_token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client
