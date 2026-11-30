"""Known sales figures for the admin analytics report.

One train, capacity 4, stops A-B-C on 2099-03-01:

    paid   A→C  fare 100   occupies A-B and B-C
    paid   A→B  fare  50   occupies A-B
    used   B→C  fare  40   occupies B-C (same seat, sold again)
    reserved A→C fare 100  a hold, not a sale
    cancelled A→B fare 50  not a sale

Hops that day: A-B has 2 seats sold, B-C has 2. The through ticket is
counted on both, so the day has 4 seats sold and HK$190 revenue.
The next day a 10-seat train sells one A→C ticket for 25.50.
The day after that the same train runs empty.
A 999 ticket the day before the window must stay outside it.
"""

import secrets
from datetime import date, datetime, time
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.analytics import build_analytics
from app.db import SessionLocal, engine
from app.main import app
from app.models import Schedule, ScheduleStop, Ticket, Train, User
from app.security import hash_password


def test_analytics_matches_a_known_set_of_tickets(run):
    admin = _admin(run)
    world = _known_sales(run)

    response = admin["client"].get(
        "/admin/analytics",
        params={"from_date": "2099-03-01", "to_date": "2099-03-03"},
        headers=admin["headers"],
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["from_date"] == "2099-03-01"
    assert body["to_date"] == "2099-03-03"

    summary = body["summary"]
    assert summary["revenue"] == "215.50"
    assert summary["seats_sold"] == 5
    assert summary["run_count"] == 3
    assert summary["load_factor"] == "0.1250"
    assert {row["status"]: row["count"] for row in summary["tickets_by_status"]} == {
        "reserved": 1,
        "paid": 3,
        "used": 1,
        "cancelled": 1,
    }

    assert [(day["service_date"], day["revenue"], day["seats_sold"]) for day in body["revenue_by_day"]] == [
        ("2099-03-01", "190.00", 4),
        ("2099-03-02", "25.50", 1),
        ("2099-03-03", "0.00", 0),
    ]

    assert [
        (pair["origin_code"], pair["destination_code"], pair["tickets"], pair["revenue"])
        for pair in body["revenue_by_station_pair"]
    ] == [
        (world["code"]["A"], world["code"]["C"], 2, "125.50"),
        (world["code"]["A"], world["code"]["B"], 1, "50.00"),
        (world["code"]["B"], world["code"]["C"], 1, "40.00"),
    ]

    runs = body["runs"]
    assert [row["train_code"] for row in runs] == [world["small"], world["large"], world["large"]]
    busy, quiet, empty = runs

    assert busy["capacity"] == 4
    assert busy["seats_sold"] == 4
    assert busy["load_factor"] == "0.5000"
    assert busy["origin"] == world["name"]["A"]
    assert busy["destination"] == world["name"]["C"]
    hops = [
        (hop["origin_code"], hop["destination_code"], hop["seats_sold"], hop["load_factor"])
        for hop in busy["segments"]
    ]
    assert hops == [
        (world["code"]["A"], world["code"]["B"], 2, "0.5000"),
        (world["code"]["B"], world["code"]["C"], 2, "0.5000"),
    ]
    assert busy["fullest_segment"]["origin_code"] == world["code"]["A"]
    assert busy["fullest_segment"]["seats_sold"] == 2

    assert quiet["seats_sold"] == 1
    assert quiet["load_factor"] == "0.1000"
    assert quiet["segments"] == [
        {
            "origin_code": world["code"]["A"],
            "origin": world["name"]["A"],
            "destination_code": world["code"]["C"],
            "destination": world["name"]["C"],
            "seats_sold": 1,
            "load_factor": "0.1000",
        }
    ]

    assert empty["seats_sold"] == 0
    assert empty["load_factor"] == "0.0000"
    assert [hop["seats_sold"] for hop in empty["segments"]] == [0, 0]
    assert empty["fullest_segment"]["destination_code"] == world["code"]["B"]

    outside = admin["client"].get(
        "/admin/analytics",
        params={"from_date": "2099-02-28", "to_date": "2099-02-28"},
        headers=admin["headers"],
    )
    assert outside.status_code == 200, outside.text
    outside_body = outside.json()
    assert outside_body["summary"]["revenue"] == "999.00"
    assert outside_body["summary"]["seats_sold"] == 1
    assert outside_body["runs"][0]["load_factor"] == "0.2500"
    paid = next(row for row in outside_body["summary"]["tickets_by_status"] if row["status"] == "paid")
    assert paid["count"] == 1


def test_a_passenger_cannot_read_analytics(run):
    response = run.client.get(
        "/admin/analytics",
        params={"from_date": "2099-03-01", "to_date": "2099-03-03"},
        headers=run.headers,
    )
    assert response.status_code == 403, response.text


def test_analytics_requires_a_login(run):
    response = run.client.get("/admin/analytics")
    assert response.status_code == 401


def test_a_backwards_range_is_rejected(run):
    admin = _admin(run)
    response = admin["client"].get(
        "/admin/analytics",
        params={"from_date": "2099-03-03", "to_date": "2099-03-01"},
        headers=admin["headers"],
    )
    assert response.status_code == 400, response.text


def test_the_default_window_is_seven_days(run):
    admin = _admin(run)
    response = admin["client"].get("/admin/analytics", headers=admin["headers"])
    assert response.status_code == 200, response.text
    start = date.fromisoformat(response.json()["from_date"])
    end = date.fromisoformat(response.json()["to_date"])
    assert (end - start).days == 6


def test_analytics_restores_read_committed(run):
    _assert_pool_is_read_committed()
    admin = _admin(run)
    response = admin["client"].get(
        "/admin/analytics",
        params={"from_date": "2099-04-01", "to_date": "2099-04-01"},
        headers=admin["headers"],
    )
    assert response.status_code == 200, response.text
    _assert_pool_is_read_committed()


def test_a_failed_analytics_query_restores_read_committed(run, monkeypatch):
    _assert_pool_is_read_committed()
    monkeypatch.setattr("app.analytics._SEGMENTS_SQL", "SELECT missing_column FROM schedules")
    db = SessionLocal()
    try:
        with pytest.raises(Exception):
            build_analytics(db, date(2099, 5, 1), date(2099, 5, 1))
    finally:
        db.close()
    _assert_pool_is_read_committed()


def _assert_pool_is_read_committed() -> None:
    levels = []
    held = []
    try:
        for _ in range(engine.pool.size()):
            conn = engine.connect()
            held.append(conn)
            levels.append(conn.execute(text("SELECT @@transaction_isolation")).scalar())
    finally:
        for conn in held:
            conn.close()
    assert levels, "the pool should have connections to check"
    assert set(levels) == {"READ-COMMITTED"}


def _known_sales(run) -> dict:
    suffix = run.station_code["A"][1:]
    small = f"Y{suffix}"
    large = f"Z{suffix}"
    dates = [date(2099, 2, 28), date(2099, 3, 1), date(2099, 3, 2), date(2099, 3, 3)]
    _clear_service_dates(dates)

    small_id = _train(run, small, 4)
    large_id = _train(run, large, 10)
    early = _schedule(run, small_id, dates[0], ["A", "C"])
    busy = _schedule(run, small_id, dates[1], ["A", "B", "C"])
    quiet = _schedule(run, large_id, dates[2], ["A", "C"])
    _schedule(run, large_id, dates[3], ["A", "B", "C"])

    db = SessionLocal()
    try:
        _ticket(db, run, busy, "A", "C", "01A", "paid", "100.00", f"AN{suffix}1")
        _ticket(db, run, busy, "A", "B", "01B", "paid", "50.00", f"AN{suffix}2")
        _ticket(db, run, busy, "B", "C", "01B", "used", "40.00", f"AN{suffix}3")
        _ticket(db, run, busy, "A", "C", "01C", "reserved", "100.00", f"AN{suffix}4")
        _ticket(db, run, busy, "A", "B", "01D", "cancelled", "50.00", f"AN{suffix}5")
        _ticket(db, run, quiet, "A", "C", "01A", "paid", "25.50", f"AN{suffix}6")
        _ticket(db, run, early, "A", "C", "01A", "paid", "999.00", f"AN{suffix}7")
        db.commit()
    finally:
        db.close()

    return {"small": small, "large": large, "code": run.station_code, "name": run.station_name}


def _clear_service_dates(days: list[date]) -> None:
    db = SessionLocal()
    try:
        schedule_ids = [
            row[0]
            for row in db.query(Schedule.id).filter(Schedule.service_date.in_(days)).all()
        ]
        if schedule_ids:
            db.query(Ticket).filter(Ticket.schedule_id.in_(schedule_ids)).delete(synchronize_session=False)
            db.query(ScheduleStop).filter(ScheduleStop.schedule_id.in_(schedule_ids)).delete(synchronize_session=False)
            db.query(Schedule).filter(Schedule.id.in_(schedule_ids)).delete(synchronize_session=False)
            db.commit()
    finally:
        db.close()


def _train(run, code: str, capacity: int) -> int:
    db = SessionLocal()
    try:
        train = Train(code=code, capacity=capacity)
        db.add(train)
        db.commit()
        run.extra_train_ids.append(train.id)
        return train.id
    finally:
        db.close()


def _schedule(run, train_id: int, service_date: date, stop_keys: list[str]) -> dict[str, int]:
    db = SessionLocal()
    try:
        schedule = Schedule(train_id=train_id, service_date=service_date)
        stops = []
        for seq, key in enumerate(stop_keys):
            first, last = seq == 0, seq == len(stop_keys) - 1
            stops.append(
                ScheduleStop(
                    station_id=run.station[key],
                    seq=seq,
                    depart_at=None if last else datetime.combine(service_date, time(8, seq * 15)),
                    arrive_at=None if first else datetime.combine(service_date, time(8, seq * 15)),
                    fare_from_origin=Decimal(seq * 40),
                )
            )
        schedule.stops = stops
        db.add(schedule)
        db.flush()
        ids = {key: stop.id for key, stop in zip(stop_keys, stops)}
        schedule_id = schedule.id
        db.commit()
        run.extra_schedule_ids.append(schedule_id)
        return ids
    finally:
        db.close()


def _ticket(db, run, stops: dict[str, int], board: str, alight: str, seat: str, status: str, fare: str, ref: str) -> None:
    schedule_id = db.get(ScheduleStop, stops[board]).schedule_id
    db.add(
        Ticket(
            user_id=run.user_id,
            schedule_id=schedule_id,
            board_stop_id=stops[board],
            alight_stop_id=stops[alight],
            seat_no=seat,
            passenger_name="Ada",
            fare=Decimal(fare),
            status=status,
            booking_ref=ref,
        )
    )


def _admin(run) -> dict:
    email = f"analytics-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("adminpass1"), is_admin=True)
    db.add(user)
    db.commit()
    run.extra_user_ids.append(user.id)
    db.close()

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "adminpass1"}).json()["access_token"]
    return {"client": client, "headers": {"Authorization": f"Bearer {token}"}}
