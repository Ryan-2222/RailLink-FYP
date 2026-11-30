"""Rows written when a booking is held or cancelled.

The log is append-only. A second cancel, or a retried hold with the same
idempotency key, must not add another row.
"""

import secrets
import uuid
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.db import SessionLocal
from app.inventory import expire_reserved
from app.main import app
from app.models import BookingEvent, Ticket, User
from app.security import hash_password


def test_holding_a_seat_writes_one_event(run):
    booking = _book(run)

    events = _events(run, booking["booking_ref"])

    assert [row["event"] for row in events] == ["held"]
    assert events[0]["detail"] == "Held seat 01A"
    assert events[0]["actor_user_id"] == run.user_id
    assert events[0]["actor_email"].endswith("@example.com")


def test_cancelling_a_hold_writes_one_event_and_a_repeat_does_not(run):
    booking = _book(run)
    ref = booking["booking_ref"]

    first = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)
    second = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    events = _events(run, ref)
    assert [row["event"] for row in events] == ["held", "cancelled"]
    assert events[1]["detail"] == "Passenger cancelled seat 01A"
    assert events[1]["actor_user_id"] == run.user_id


def test_one_hold_of_two_seats_is_one_row(run):
    body = _body(run)
    body["seat_nos"] = ["01C", "01A"]
    body["passenger_names"] = ["Ada", "Bo"]
    response = run.client.post("/bookings", json=body, headers=run.headers)

    assert response.status_code == 201, response.text
    events = _events(run, response.json()["booking_ref"])
    assert len(events) == 1
    assert events[0]["detail"] == "Held seats 01A, 01C"


def test_a_rejected_booking_writes_nothing(run):
    _book(run, "01A")
    rejected = run.client.post("/bookings", json=_body(run, "01A"), headers=run.headers)

    assert rejected.status_code == 409, rejected.text
    db = SessionLocal()
    try:
        count = db.query(BookingEvent).filter(BookingEvent.actor_user_id == run.user_id).count()
    finally:
        db.close()
    assert count == 1


def test_the_same_idempotency_key_records_the_hold_once(run):
    key = {"Idempotency-Key": str(uuid.uuid4())}
    headers = {**run.headers, **key}
    first = run.client.post("/bookings", json=_body(run), headers=headers)
    second = run.client.post("/bookings", json=_body(run), headers=headers)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers["idempotent-replayed"] == "true"
    events = _events(run, first.json()["booking_ref"])
    assert [row["event"] for row in events] == ["held"]


def test_paying_twice_records_paid_once(run):
    booking = _book(run)
    ref = booking["booking_ref"]

    first = run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)
    second = run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    events = _events(run, ref)
    assert [row["event"] for row in events] == ["held", "paid"]
    assert events[1]["detail"] == "Paid seat 01A"


def test_checking_in_records_one_event(run):
    booking = _book(run)
    ref = booking["booking_ref"]
    paid = run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)
    assert paid.status_code == 200, paid.text
    admin = _admin(run)
    ticket_id = booking["tickets"][0]["id"]

    first = admin["client"].post(f"/admin/tickets/{ticket_id}/check-in", headers=admin["headers"])
    second = admin["client"].post(f"/admin/tickets/{ticket_id}/check-in", headers=admin["headers"])

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    events = _events(run, ref, admin)
    assert [row["event"] for row in events] == ["held", "paid", "checked_in"]
    assert events[2]["detail"] == "Checked in seat 01A"
    assert events[2]["actor_user_id"] != run.user_id


def test_a_gate_scan_records_checked_in_once(run):
    booking = _book(run)
    ref = booking["booking_ref"]
    run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)
    listed = run.client.get("/bookings", headers=run.headers).json()
    ticket = next(row for row in listed if row["booking_ref"] == ref)["tickets"][0]
    admin = _admin(run)

    first = admin["client"].post("/admin/tickets/scan", json={"code": ticket["ticket_code"]}, headers=admin["headers"])
    second = admin["client"].post("/admin/tickets/scan", json={"code": ticket["ticket_code"]}, headers=admin["headers"])

    assert first.status_code == 200, first.text
    assert first.json()["result"] == "admitted"
    assert second.json()["result"] == "already_used"
    events = _events(run, ref, admin)
    assert [row["event"] for row in events] == ["held", "paid", "checked_in"]


def test_an_expired_hold_is_logged_once(run):
    booking = _book(run)
    ref = booking["booking_ref"]
    db = SessionLocal()
    try:
        now = db.scalar(select(func.now()))
        db.query(Ticket).filter(Ticket.booking_ref == ref).update(
            {Ticket.created_at: now - timedelta(minutes=30)},
            synchronize_session=False,
        )
        db.commit()
        expire_reserved(db)
        expire_reserved(db)
    finally:
        db.close()

    events = _events(run, ref)
    assert [row["event"] for row in events] == ["held", "hold_expired"]
    assert events[1]["actor_user_id"] is None
    assert events[1]["actor_email"] is None
    assert events[1]["detail"] == "Hold expired for seat 01A"
    listed = run.client.get("/bookings", headers=run.headers).json()
    match = next(row for row in listed if row["booking_ref"] == ref)
    assert match["status"] == "cancelled"


def test_a_passenger_cannot_list_the_audit_log(run):
    response = run.client.get("/admin/booking-events", headers=run.headers)

    assert response.status_code == 403, response.text


def test_admin_can_filter_events_by_reference_and_date(run):
    first = _book(run, "01A")
    second = _book(run, "01B")
    admin = _admin(run)
    day = _events(run, first["booking_ref"], admin)[0]["created_at"][:10]

    by_ref = admin["client"].get(
        "/admin/booking-events",
        params={"booking_ref": first["booking_ref"]},
        headers=admin["headers"],
    )
    by_day = admin["client"].get(
        "/admin/booking-events",
        params={"booking_ref": first["booking_ref"], "date": day},
        headers=admin["headers"],
    )
    other_day = admin["client"].get(
        "/admin/booking-events",
        params={"booking_ref": first["booking_ref"], "date": "1999-01-01"},
        headers=admin["headers"],
    )
    other_ref = admin["client"].get(
        "/admin/booking-events",
        params={"booking_ref": second["booking_ref"]},
        headers=admin["headers"],
    )

    assert by_ref.status_code == 200, by_ref.text
    assert [row["booking_ref"] for row in by_ref.json()] == [first["booking_ref"]]
    assert [row["event"] for row in by_day.json()] == ["held"]
    assert other_day.json() == []
    assert [row["booking_ref"] for row in other_ref.json()] == [second["booking_ref"]]
    assert second["booking_ref"] not in {row["booking_ref"] for row in by_ref.json()}


def _body(run, seat: str = "01A") -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["C"],
        "seat_nos": [seat],
        "passenger_names": ["Tester"],
    }


def _book(run, seat: str = "01A") -> dict:
    response = run.client.post("/bookings", json=_body(run, seat), headers=run.headers)
    assert response.status_code == 201, response.text
    return response.json()


def _admin(run) -> dict:
    email = f"audit-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("adminpass1"), is_admin=True)
    db.add(user)
    db.commit()
    run.extra_user_ids.append(user.id)
    db.close()

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "adminpass1"}).json()["access_token"]
    return {"client": client, "headers": {"Authorization": f"Bearer {token}"}}


def _events(run, booking_ref: str, admin: dict | None = None) -> list[dict]:
    admin = admin or _admin(run)
    response = admin["client"].get(
        "/admin/booking-events",
        params={"booking_ref": booking_ref},
        headers=admin["headers"],
    )
    assert response.status_code == 200, response.text
    return response.json()
