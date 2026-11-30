"""Cancelling an unpaid hold puts the seats back on sale.

The passenger must be signed in, and the booking must be theirs. Paying
for it, or cancelling it a second time after it has already expired, does
not free a seat that somebody else has since taken, and does not error
just because the hold is already gone.
"""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from sqlalchemy import func, select

from app.config import settings
from app.db import SessionLocal
from app.models import Ticket


def test_cancel_frees_the_seat_for_someone_else(run):
    booked = _book(run, "01A")
    other = _other_user(run)

    cancelled = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    taken = _seat_taken(run, "01A")
    rebooked = other["client"].post("/bookings", json=_body(run, "01A"), headers=other["headers"])

    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["hold_expires_at"] is None
    assert taken is False
    assert rebooked.status_code == 201, rebooked.text
    assert _active_tickets(run, "01A") == 1


def test_cancelling_again_after_it_expired_is_ok(run):
    booked = _book(run, "01B")
    ref = booked["booking_ref"]
    _age_booking(ref, settings.hold_minutes + 5)

    first = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)
    second = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)
    rebooked = run.client.post("/bookings", json=_body(run, "01B"), headers=run.headers)

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert first.json()["status"] == "cancelled"
    assert second.json()["status"] == "cancelled"
    assert second.json()["booking_ref"] == ref
    assert rebooked.status_code == 201, rebooked.text


def test_a_paid_booking_cannot_be_cancelled(run):
    booked = _book(run, "01C")
    ref = booked["booking_ref"]
    paid = run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)
    cancelled = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)
    blocked = run.client.post("/bookings", json=_body(run, "01C"), headers=run.headers)

    assert paid.status_code == 200, paid.text
    assert cancelled.status_code == 400, cancelled.text
    assert blocked.status_code == 409, blocked.text
    assert _active_tickets(run, "01C") == 1


def test_cancel_needs_a_login_and_only_the_owner(run):
    booked = _book(run, "01D")
    ref = booked["booking_ref"]
    other = _other_user(run)

    anonymous = run.client.post(f"/bookings/{ref}/cancel")
    stranger = other["client"].post(f"/bookings/{ref}/cancel", headers=other["headers"])
    missing = run.client.post("/bookings/RL-NOSUCH/cancel", headers=run.headers)

    assert anonymous.status_code == 401, anonymous.text
    assert stranger.status_code == 404, stranger.text
    assert missing.status_code == 404, missing.text
    assert _seat_taken(run, "01D") is True


def test_cancel_and_a_new_booking_leave_one_holder(run):
    booked = _book(run, "01A")
    ref = booked["booking_ref"]
    other = _other_user(run)
    barrier = threading.Barrier(2)

    def cancel_hold() -> int:
        barrier.wait()
        return run.client.post(f"/bookings/{ref}/cancel", headers=run.headers).status_code

    def book_same_seat() -> int:
        barrier.wait()
        return other["client"].post("/bookings", json=_body(run, "01A"), headers=other["headers"]).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        cancel_code = pool.submit(cancel_hold)
        book_code = pool.submit(book_same_seat)
        cancel_status = cancel_code.result(timeout=30)
        book_status = book_code.result(timeout=30)

    assert cancel_status == 200, cancel_status
    if book_status != 201:
        assert book_status == 409, book_status
        retry = other["client"].post("/bookings", json=_body(run, "01A"), headers=other["headers"])
        assert retry.status_code == 201, retry.text

    mine = run.client.get("/bookings", headers=run.headers).json()
    original = next(item for item in mine if item["booking_ref"] == ref)
    assert original["status"] == "cancelled"
    assert _active_tickets(run, "01A") == 1


def _book(run, seat: str) -> dict:
    response = run.client.post("/bookings", json=_body(run, seat), headers=run.headers)
    assert response.status_code == 201, response.text
    return response.json()


def _body(run, seat: str) -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["C"],
        "seat_nos": [seat],
        "passenger_names": ["Tester"],
    }


def _seat_taken(run, seat: str) -> bool:
    response = run.client.get(
        f"/schedules/{run.schedule_id}/seats",
        params={"board_station_id": run.station["A"], "alight_station_id": run.station["C"]},
        headers=run.headers,
    )
    assert response.status_code == 200, response.text
    return next(row["taken"] for row in response.json()["seats"] if row["seat_no"] == seat)


def _active_tickets(run, seat: str) -> int:
    db = SessionLocal()
    try:
        return (
            db.query(Ticket)
            .filter(
                Ticket.schedule_id == run.schedule_id,
                Ticket.seat_no == seat,
                Ticket.status.in_(("reserved", "paid", "used")),
            )
            .count()
        )
    finally:
        db.close()


def _age_booking(booking_ref: str, minutes: int) -> None:
    db = SessionLocal()
    try:
        db_now = db.scalar(select(func.now()))
        db.query(Ticket).filter(Ticket.booking_ref == booking_ref).update(
            {Ticket.created_at: db_now - timedelta(minutes=minutes)},
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()


def _other_user(run) -> dict:
    import secrets

    from fastapi.testclient import TestClient

    from app.main import app
    from app.models import User
    from app.security import hash_password

    email = f"other-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("otherpass1"), is_admin=False)
    db.add(user)
    db.commit()
    run.extra_user_ids.append(user.id)
    db.close()

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "otherpass1"}).json()["access_token"]
    return {"client": client, "headers": {"Authorization": f"Bearer {token}"}}
