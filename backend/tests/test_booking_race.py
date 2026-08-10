import threading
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
