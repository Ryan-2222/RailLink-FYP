"""One-change journeys: the planner, the search API, and holding both trains."""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest

from app.journeys import Call, Service, plan_journeys

DAY = date(2026, 10, 21)


def _at(hour: int, minute: int = 0) -> datetime:
    return datetime(DAY.year, DAY.month, DAY.day, hour, minute)


def _call(station_id: int, seq: int, arrive: datetime | None, depart: datetime | None, fare: str) -> Call:
    names = {1: "Alpha", 2: "Bravo", 3: "Charlie", 4: "Delta"}
    return Call(station_id, names[station_id], seq, arrive, depart, Decimal(fare))


def _train(schedule_id: int, code: str, calls: list[Call]) -> Service:
    return Service(schedule_id, code, DAY, 4, code, tuple(calls))


def test_clearing_the_search_cache_ignores_a_missing_schedule_id():
    from app.search_cache import invalidate_schedules

    invalidate_schedules([None])  # type: ignore[list-item]


@pytest.mark.unit
class TestPlanner:
    def test_a_direct_train_is_returned(self):
        direct = _train(
            1,
            "D1",
            [
                _call(1, 0, None, _at(8, 0), "0"),
                _call(3, 1, _at(9, 0), None, "100"),
            ],
        )

        found = plan_journeys([direct], 1, 3)

        assert len(found) == 1
        assert found[0].changes == 0
        assert found[0].rides[0].fare == Decimal("100")

    def test_fifteen_minutes_is_enough_and_fourteen_is_not(self):
        feeder = _train(
            1,
            "F",
            [
                _call(1, 0, None, _at(8, 0), "0"),
                _call(2, 1, _at(8, 30), None, "40"),
            ],
        )
        enough = _train(
            2,
            "OK",
            [
                _call(2, 0, None, _at(8, 45), "0"),
                _call(3, 1, _at(9, 15), None, "40"),
            ],
        )
        tight = _train(
            3,
            "NO",
            [
                _call(2, 0, None, _at(8, 44), "0"),
                _call(3, 1, _at(9, 10), None, "40"),
            ],
        )

        found = plan_journeys([feeder, enough, tight], 1, 3)
        pairs = [(j.rides[0].service.train_code, j.rides[1].service.train_code) for j in found if j.changes == 1]

        assert pairs == [("F", "OK")]
        assert found[0].wait == timedelta(minutes=15)
        assert found[0].interchange == "Bravo"

    def test_a_wait_over_three_hours_is_left_out(self):
        feeder = _train(
            1,
            "F",
            [
                _call(1, 0, None, _at(8, 0), "0"),
                _call(2, 1, _at(8, 20), None, "40"),
            ],
        )
        late = _train(
            2,
            "L",
            [
                _call(2, 0, None, _at(11, 21), "0"),
                _call(3, 1, _at(12, 0), None, "40"),
            ],
        )
        on_the_hour = _train(
            3,
            "Y",
            [
                _call(2, 0, None, _at(11, 20), "0"),
                _call(3, 1, _at(12, 0), None, "40"),
            ],
        )

        found = plan_journeys([feeder, late, on_the_hour], 1, 3)

        assert [journey.rides[1].service.train_code for journey in found] == ["Y"]

    def test_the_same_train_is_not_a_change_onto_itself(self):
        train = _train(
            1,
            "D",
            [
                _call(1, 0, None, _at(8, 0), "0"),
                _call(2, 1, _at(8, 30), _at(8, 32), "40"),
                _call(3, 2, _at(9, 0), None, "80"),
            ],
        )

        found = plan_journeys([train], 1, 3)

        assert [j.changes for j in found] == [0]

    def test_two_changes_are_not_offered(self):
        first = _train(1, "A", [_call(1, 0, None, _at(8, 0), "0"), _call(2, 1, _at(8, 20), None, "10")])
        second = _train(2, "B", [_call(2, 0, None, _at(8, 40), "0"), _call(3, 1, _at(9, 0), None, "10")])
        third = _train(3, "C", [_call(3, 0, None, _at(9, 20), "0"), _call(4, 1, _at(9, 40), None, "10")])

        assert plan_journeys([first, second, third], 1, 4) == []
        assert len(plan_journeys([first, second, third], 1, 3)) == 1

    def test_the_shorter_wait_wins_when_two_stations_connect(self):
        first = _train(
            1,
            "F",
            [
                _call(1, 0, None, _at(8, 0), "0"),
                _call(2, 1, _at(8, 20), _at(8, 22), "10"),
                _call(3, 2, _at(8, 40), None, "20"),
            ],
        )
        second = _train(
            2,
            "S",
            [
                _call(2, 0, None, _at(9, 0), "0"),
                _call(3, 1, _at(8, 50), _at(8, 55), "10"),
                _call(4, 2, _at(9, 30), None, "30"),
            ],
        )

        found = plan_journeys([first, second], 1, 4)

        assert len(found) == 1
        # Bravo would be a 40 minute wait. Charlie is 15 minutes, so that wins.
        assert found[0].interchange == "Charlie"
        assert found[0].wait == timedelta(minutes=15)

    def test_earlier_arrival_is_listed_first(self):
        early_change = _train(1, "F", [_call(1, 0, None, _at(7, 0), "0"), _call(2, 1, _at(7, 20), None, "10")])
        onward = _train(2, "O", [_call(2, 0, None, _at(7, 40), "0"), _call(3, 1, _at(8, 10), None, "10")])
        later_direct = _train(3, "D", [_call(1, 0, None, _at(8, 0), "0"), _call(3, 1, _at(9, 0), None, "20")])

        found = plan_journeys([later_direct, early_change, onward], 1, 3)

        assert [j.changes for j in found] == [1, 0]
        assert found[0].arrive_at == _at(8, 10)


def _stamp(day: date, hm: tuple[int, int] | None) -> datetime | None:
    if hm is None:
        return None
    return datetime.combine(day, time(*hm))


def _add_run(run, code: str, stops: list[tuple]) -> int:
    """stops: (station letter, arrive HH:MM or None, depart HH:MM or None, fare)."""
    from app.db import SessionLocal
    from app.models import Schedule, ScheduleStop, Train

    db = SessionLocal()
    try:
        service_date = db.get(Schedule, run.schedule_id).service_date
        train = Train(code=code, capacity=4)
        db.add(train)
        db.flush()
        schedule = Schedule(train_id=train.id, service_date=service_date)
        schedule.stops = [
            ScheduleStop(
                station_id=run.station[station],
                seq=seq,
                arrive_at=_stamp(service_date, arrive),
                depart_at=_stamp(service_date, depart),
                fare_from_origin=Decimal(fare),
            )
            for seq, (station, arrive, depart, fare) in enumerate(stops)
        ]
        db.add(schedule)
        db.commit()
        run.extra_train_ids.append(train.id)
        run.extra_schedule_ids.append(schedule.id)
        return schedule.id
    finally:
        db.close()


def _service_date(run) -> date:
    from app.db import SessionLocal
    from app.models import Schedule

    db = SessionLocal()
    try:
        return db.get(Schedule, run.schedule_id).service_date
    finally:
        db.close()


@pytest.fixture(scope="module")
def link(run):
    """A feeder into B, an onward train 15 minutes later, and a train that is too tight."""
    suffix = run.station_code["A"][1:]
    feeder = _add_run(
        run,
        f"F{suffix}",
        [("A", None, (10, 0), "0"), ("B", (10, 20), None, "40")],
    )
    onward = _add_run(
        run,
        f"O{suffix}",
        [("B", None, (10, 35), "0"), ("C", (11, 5), None, "40")],
    )
    tight = _add_run(
        run,
        f"N{suffix}",
        [("B", None, (10, 30), "0"), ("C", (11, 0), None, "40")],
    )
    later = _add_run(
        run,
        f"P{suffix}",
        [("B", None, (11, 0), "0"), ("C", (11, 30), None, "45")],
    )
    return {
        "day": _service_date(run),
        "feeder": feeder,
        "onward": onward,
        "tight": tight,
        "later": later,
    }


def _transfer(run, first: int, second: int, seat: str = "01A") -> dict:
    return {
        "passenger_names": ["Transfer Tester"],
        "legs": [
            {
                "schedule_id": first,
                "board_station_id": run.station["A"],
                "alight_station_id": run.station["B"],
                "seat_nos": [seat],
            },
            {
                "schedule_id": second,
                "board_station_id": run.station["B"],
                "alight_station_id": run.station["C"],
                "seat_nos": [seat],
            },
        ],
    }


def _active(schedule_id: int, seat: str, statuses: tuple[str, ...] = ("reserved", "paid")) -> int:
    from app.db import SessionLocal
    from app.models import Ticket

    db = SessionLocal()
    try:
        return (
            db.query(Ticket)
            .filter(Ticket.schedule_id == schedule_id, Ticket.seat_no == seat, Ticket.status.in_(statuses))
            .count()
        )
    finally:
        db.close()


def test_search_lists_a_direct_train_and_a_change(run, link):
    response = run.client.get(
        "/journeys/search",
        params={
            "origin": run.station_code["A"],
            "destination": run.station_code["C"],
            "date": link["day"].isoformat(),
        },
    )

    assert response.status_code == 200, response.text
    found = response.json()
    directs = [row for row in found if row["changes"] == 0]
    changes = [row for row in found if row["changes"] == 1]
    assert any(row["legs"][0]["schedule_id"] == run.schedule_id for row in directs)

    good = next(
        row
        for row in changes
        if row["legs"][0]["schedule_id"] == link["feeder"] and row["legs"][1]["schedule_id"] == link["onward"]
    )
    assert good["interchange"] == run.station_name["B"]
    assert good["wait_minutes"] == 15
    assert Decimal(good["fare"]) == Decimal("80.00")
    assert good["legs"][0]["remaining_seats"] == 4

    used = {leg["schedule_id"] for row in changes for leg in row["legs"]}
    assert link["tight"] not in used
    # The direct train reaches C at 09:00, before either change.
    assert found[0]["changes"] == 0


def test_a_transfer_is_one_order_with_two_tickets(run, link):
    booked = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=run.headers)

    assert booked.status_code == 201, booked.text
    body = booked.json()
    assert len(body["tickets"]) == 2
    assert {ticket["schedule_id"] for ticket in body["tickets"]} == {link["feeder"], link["onward"]}
    assert len({ticket["booking_ref"] for ticket in body["tickets"]}) == 1
    assert Decimal(body["total_fare"]) == Decimal("80.00")
    assert body["hold_expires_at"]
    assert body["booking_ref"]

    # The checkout page loads the order from the passenger's booking list.
    orders = run.client.get("/bookings", headers=run.headers)
    assert orders.status_code == 200, orders.text
    assert any(row["booking_ref"] == body["booking_ref"] for row in orders.json())

    paid = run.client.post(f"/bookings/{body['booking_ref']}/pay-mock", headers=run.headers)
    assert paid.status_code == 200, paid.text
    assert {ticket["status"] for ticket in paid.json()["tickets"]} == {"paid"}
    assert paid.json()["hold_expires_at"] is None


def test_a_failed_second_leg_does_not_keep_the_first(run, link):
    taken = run.client.post(
        "/bookings",
        json={
            "schedule_id": link["onward"],
            "board_station_id": run.station["B"],
            "alight_station_id": run.station["C"],
            "seat_nos": ["01A"],
            "passenger_names": ["Already there"],
        },
        headers=run.headers,
    )
    assert taken.status_code == 201, taken.text

    refused = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=run.headers)

    assert refused.status_code == 409, refused.text
    assert _active(link["feeder"], "01A") == 0
    assert _active(link["onward"], "01A") == 1


def test_cancelling_a_transfer_releases_both_trains(run, link):
    booked = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=run.headers)
    assert booked.status_code == 201, booked.text
    ref = booked.json()["booking_ref"]

    cancelled = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)
    again = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=run.headers)

    assert cancelled.status_code == 200, cancelled.text
    assert {ticket["status"] for ticket in cancelled.json()["tickets"]} == {"cancelled"}
    assert again.status_code == 201, again.text


def test_an_expired_transfer_releases_both_trains(run, link):
    from sqlalchemy import func, select

    from app.config import settings
    from app.db import SessionLocal
    from app.models import ScheduleStop, Ticket

    db = SessionLocal()
    try:
        now = db.scalar(select(func.now()))
        created = now - timedelta(minutes=settings.hold_minutes + 1)
        for schedule_id, board, alight in (
            (link["feeder"], "A", "B"),
            (link["onward"], "B", "C"),
        ):
            board_stop = (
                db.query(ScheduleStop)
                .filter(ScheduleStop.schedule_id == schedule_id, ScheduleStop.station_id == run.station[board])
                .one()
            )
            alight_stop = (
                db.query(ScheduleStop)
                .filter(ScheduleStop.schedule_id == schedule_id, ScheduleStop.station_id == run.station[alight])
                .one()
            )
            db.add(
                Ticket(
                    user_id=run.user_id,
                    schedule_id=schedule_id,
                    board_stop_id=board_stop.id,
                    alight_stop_id=alight_stop.id,
                    seat_no="01B",
                    passenger_name="Old Transfer",
                    fare=Decimal("40"),
                    status="reserved",
                    booking_ref="RL-OLDTX",
                    created_at=created,
                )
            )
        db.commit()
    finally:
        db.close()

    run.client.get(
        "/journeys/search",
        params={"origin": run.station_code["A"], "destination": run.station_code["C"], "date": link["day"].isoformat()},
    )
    rebook = run.client.post(
        "/bookings",
        json=_transfer(run, link["feeder"], link["onward"], seat="01B"),
        headers=run.headers,
    )

    assert rebook.status_code == 201, rebook.text
    assert _active(link["feeder"], "01B", ("cancelled",)) == 1
    assert _active(link["onward"], "01B", ("cancelled",)) == 1


def test_a_short_connection_cannot_be_booked(run, link):
    response = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["tight"]), headers=run.headers)

    assert response.status_code == 400, response.text
    assert _active(link["feeder"], "01A") == 0
    assert _active(link["tight"], "01A") == 0


def test_the_same_idempotency_key_books_a_transfer_once(run, link):
    key = {"Idempotency-Key": str(uuid.uuid4())}
    headers = {**run.headers, **key}
    first = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=headers)
    second = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=headers)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers["idempotent-replayed"] == "true"
    assert first.json()["booking_ref"] == second.json()["booking_ref"]
    assert _active(link["feeder"], "01A") == 1
    assert _active(link["onward"], "01A") == 1


def test_concurrent_transfers_on_a_shared_leg_have_one_winner(run, link):
    """Eight passengers want one feeder seat. One booking keeps both legs."""
    bodies = [_transfer(run, link["feeder"], link["onward"]) for _ in range(4)]
    bodies += [_transfer(run, link["feeder"], link["later"]) for _ in range(4)]
    barrier = threading.Barrier(len(bodies))

    def book(body: dict) -> int:
        barrier.wait()
        return run.client.post("/bookings", json=body, headers=run.headers).status_code

    with ThreadPoolExecutor(max_workers=len(bodies)) as pool:
        codes = list(pool.map(book, bodies))

    assert sorted(codes) == [201] + [409] * 7, codes
    assert _active(link["feeder"], "01A") == 1
    assert _active(link["onward"], "01A") + _active(link["later"], "01A") == 1
    assert _active(link["feeder"], "01A", ("cancelled",)) == 0
    assert _active(link["onward"], "01A", ("cancelled",)) == 0
    assert _active(link["later"], "01A", ("cancelled",)) == 0


def test_assistant_lists_transfer_in_travel_order(run, link):
    from app.chat.tools import list_my_bookings
    from app.db import SessionLocal
    from app.models import User

    result = run.client.post("/bookings", json=_transfer(run, link["feeder"], link["onward"]), headers=run.headers)
    assert result.status_code == 201, result.text
    with SessionLocal() as db:
        summary, = list_my_bookings(db, db.get(User, run.user_id))["bookings"]
    assert (summary["origin"], summary["destination"]) == (run.station_name["A"], run.station_name["C"])
    suffix = run.station_code["A"][1:]
    assert summary["train_code"] == f"F{suffix} · O{suffix}"
    assert summary["passengers"] == ["Transfer Tester"]


def test_expired_feeder_blocks_the_whole_transfer(run, link):
    from app.db import SessionLocal
    from app.models import ScheduleStop
    from test_booking_flow import _shift_departure

    with SessionLocal() as db:
        stop = db.query(ScheduleStop).filter_by(schedule_id=link["feeder"], seq=0).one().id
    original = _shift_departure(stop, minutes=-1)
    try:
        body = _transfer(run, link["feeder"], link["onward"])
        result = run.client.post("/bookings", json=body, headers=run.headers)
        assert result.status_code == 400 and "Boarding" in result.text
        assert _active(link["feeder"], "01A") == 0
        assert _active(link["onward"], "01A") == 0
    finally:
        _shift_departure(stop, at=original)
