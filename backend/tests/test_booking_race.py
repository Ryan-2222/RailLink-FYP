import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import func, select

from app.config import settings
from app.db import SessionLocal
from app.models import Ticket


def _body(run, board: str, alight: str, seat: str) -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station[board],
        "alight_station_id": run.station[alight],
        "seat_nos": [seat],
        "passenger_names": ["Race Tester"],
    }


def _book_at_once(run, bodies: list[dict]) -> list[int]:
    barrier = threading.Barrier(len(bodies))

    def book(body: dict) -> int:
        barrier.wait()
        return run.client.post("/bookings", json=body, headers=run.headers).status_code

    with ThreadPoolExecutor(max_workers=len(bodies)) as pool:
        return list(pool.map(book, bodies))


def _active_tickets(run, seat: str) -> int:
    db = SessionLocal()
    try:
        return (
            db.query(Ticket)
            .filter(
                Ticket.schedule_id == run.schedule_id,
                Ticket.seat_no == seat,
                Ticket.status.in_(("reserved", "paid")),
            )
            .count()
        )
    finally:
        db.close()


def _insert_ticket(run, seat: str, board: str, alight: str, status: str, age_minutes: int) -> int:
    db = SessionLocal()
    try:
        db_now = db.scalar(select(func.now()))
        ticket = Ticket(
            user_id=run.user_id,
            schedule_id=run.schedule_id,
            board_stop_id=run.stop[board],
            alight_stop_id=run.stop[alight],
            seat_no=seat,
            passenger_name="Old Hold",
            fare=Decimal("100"),
            status=status,
            booking_ref=f"RL-OLD{seat}{status[0].upper()}",
            created_at=db_now - timedelta(minutes=age_minutes),
        )
        db.add(ticket)
        db.commit()
        return ticket.id
    finally:
        db.close()


def _status(ticket_id: int) -> str:
    db = SessionLocal()
    try:
        return db.get(Ticket, ticket_id).status
    finally:
        db.close()


def test_overlapping_requests_for_one_seat_have_one_winner(run):
    codes = _book_at_once(run, [_body(run, "A", "C", "01A") for _ in range(8)])

    assert sorted(codes) == [201] + [409] * 7, codes
    assert _active_tickets(run, "01A") == 1


def test_non_overlapping_requests_for_one_seat_both_win(run):
    codes = _book_at_once(run, [_body(run, "A", "B", "01A"), _body(run, "B", "C", "01A")])

    assert codes == [201, 201], codes
    assert _active_tickets(run, "01A") == 2


def test_expired_hold_frees_the_segment_but_paid_ticket_stays(run):
    old_hold = _insert_ticket(run, "01A", "A", "C", "reserved", settings.hold_minutes + 1)
    old_paid = _insert_ticket(run, "01B", "A", "C", "paid", settings.hold_minutes + 1)

    rebook = run.client.post("/bookings", json=_body(run, "A", "B", "01A"), headers=run.headers)
    blocked = run.client.post("/bookings", json=_body(run, "A", "B", "01B"), headers=run.headers)

    assert rebook.status_code == 201, rebook.text
    assert blocked.status_code == 409, blocked.text
    assert _status(old_hold) == "cancelled"
    assert _status(old_paid) == "paid"


def _conflict(response) -> dict:
    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert isinstance(detail, dict), response.text
    assert detail["code"] == "seat_taken"
    assert isinstance(detail["message"], str) and detail["message"]
    assert "409" not in detail["message"]
    assert "Internal Server Error" not in detail["message"]
    return detail


def test_a_second_booking_names_the_seat_that_was_taken(run):
    first = run.client.post("/bookings", json=_body(run, "A", "C", "01A"), headers=run.headers)
    second = run.client.post("/bookings", json=_body(run, "A", "C", "01A"), headers=run.headers)

    assert first.status_code == 201, first.text
    detail = _conflict(second)
    assert detail["seats"] == ["01A"]
    assert detail["message"] == "Seat 01A was just taken. Please choose another seat."
    assert _active_tickets(run, "01A") == 1

    seats = run.client.get(
        f"/schedules/{run.schedule_id}/seats",
        params={"board_station_id": run.station["A"], "alight_station_id": run.station["C"]},
        headers=run.headers,
    )
    assert seats.status_code == 200, seats.text
    assert {s["seat_no"]: s["taken"] for s in seats.json()["seats"]}["01A"] is True


def test_only_the_clashing_seat_is_named(run):
    held = run.client.post("/bookings", json=_body(run, "A", "C", "01A"), headers=run.headers)
    assert held.status_code == 201, held.text

    both = _body(run, "A", "C", "01A")
    both["seat_nos"] = ["01A", "01B"]
    both["passenger_names"] = ["Race Tester", "Friend"]
    refused = run.client.post("/bookings", json=both, headers=run.headers)

    detail = _conflict(refused)
    assert detail["seats"] == ["01A"]
    assert detail["message"] == "Seat 01A was just taken. Please choose another seat."
    assert "sold out" not in detail["message"].lower()
    assert _active_tickets(run, "01B") == 0


def test_two_taken_seats_are_named_together(run):
    both = _body(run, "A", "C", "01A")
    both["seat_nos"] = ["01A", "01B"]
    both["passenger_names"] = ["Ada", "Ben"]
    held = run.client.post("/bookings", json=both, headers=run.headers)
    assert held.status_code == 201, held.text

    again = run.client.post("/bookings", json=both, headers=run.headers)

    detail = _conflict(again)
    assert detail["seats"] == ["01A", "01B"]
    assert detail["message"] == "Seats 01A and 01B were just taken. Please choose other seats."


def test_racers_who_lose_are_told_the_seat_was_taken(run):
    bodies = [_body(run, "A", "C", "01A") for _ in range(4)]
    barrier = threading.Barrier(len(bodies))

    def book(body: dict) -> tuple[int, dict]:
        barrier.wait()
        response = run.client.post("/bookings", json=body, headers=run.headers)
        return response.status_code, response.json()

    with ThreadPoolExecutor(max_workers=len(bodies)) as pool:
        results = list(pool.map(book, bodies))

    codes = sorted(code for code, _ in results)
    assert codes == [201, 409, 409, 409], results
    for code, payload in results:
        if code != 409:
            continue
        detail = payload["detail"]
        assert detail["code"] == "seat_taken"
        assert detail["seats"] == ["01A"]
        assert detail["message"] == "Seat 01A was just taken. Please choose another seat."
    assert _active_tickets(run, "01A") == 1


def test_a_full_train_says_the_journey_is_sold_out(run):
    everyone = _body(run, "A", "C", "01A")
    everyone["seat_nos"] = ["01A", "01B", "01C", "01D"]
    everyone["passenger_names"] = ["A", "B", "C", "D"]
    filled = run.client.post("/bookings", json=everyone, headers=run.headers)
    assert filled.status_code == 201, filled.text

    late = run.client.post("/bookings", json=_body(run, "A", "C", "01C"), headers=run.headers)

    detail = _conflict(late)
    assert detail["seats"] == ["01C"]
    assert detail["message"] == "This part of the journey is sold out. Please choose another train."


def test_repeating_a_taken_seat_returns_the_same_explanation(run):
    held = run.client.post("/bookings", json=_body(run, "A", "C", "01A"), headers=run.headers)
    assert held.status_code == 201, held.text

    key = {"Idempotency-Key": str(uuid.uuid4())}
    headers = {**run.headers, **key}
    body = _body(run, "A", "C", "01A")
    first = run.client.post("/bookings", json=body, headers=headers)
    second = run.client.post("/bookings", json=body, headers=headers)

    assert _conflict(first)["message"] == "Seat 01A was just taken. Please choose another seat."
    assert second.status_code == 409, second.text
    assert second.headers["idempotent-replayed"] == "true"
    assert second.json() == first.json()


def test_hold_inside_the_limit_still_blocks(run):
    _insert_ticket(run, "01A", "A", "C", "reserved", settings.hold_minutes - 1)

    response = run.client.post("/bookings", json=_body(run, "A", "B", "01A"), headers=run.headers)

    assert response.status_code == 409, response.text


def test_seat_map_and_pay_see_an_expired_hold(run):
    old_hold = _insert_ticket(run, "01A", "A", "C", "reserved", settings.hold_minutes + 1)

    seats = run.client.get(
        f"/schedules/{run.schedule_id}/seats",
        params={"board_station_id": run.station["A"], "alight_station_id": run.station["C"]},
        headers=run.headers,
    )
    pay = run.client.post("/bookings/RL-OLD01AR/pay-mock", headers=run.headers)

    assert seats.status_code == 200, seats.text
    assert {s["seat_no"]: s["taken"] for s in seats.json()["seats"]}["01A"] is False
    assert pay.status_code == 400, pay.text
    assert _status(old_hold) == "cancelled"
