"""An old demo seed still offers trains for today, and bookings stay put.

The volume is seeded once. These tests start from a past week and ask for the day after it.
"""

from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pymysql
import pytest
from pymysql.constants import CLIENT
from sqlalchemy import create_engine, text
from sqlalchemy.engine.url import make_url

from app.config import settings
from app.db import SessionLocal
from app.demo_window import DEMO_WINDOW_DAYS, database_today, ensure_demo_schedules, refresh_demo_window
from app.models import Booking, Schedule, ScheduleStop, Ticket, Train, User
from backup.seed import PATTERNS

ROOT = Path(__file__).resolve().parents[2]
OLD_WEEK = date(2024, 1, 1)


def test_api_images_copy_the_backup_package():
    """The API process imports backup.seed at startup. The image must contain it."""
    expected = {
        ROOT / "backend" / "Dockerfile": "COPY backup ./backup",
        ROOT / "deploy" / "replicas" / "Dockerfile": "COPY backend/backup ./backup",
        ROOT / "loadtest" / "Dockerfile": "COPY backend/backup ./backup",
    }
    for path, line in expected.items():
        assert line in path.read_text(encoding="utf-8"), path


def test_python_and_sql_seeds_list_the_same_demo_trains():
    sql = (ROOT / "database" / "02_seed.sql").read_text(encoding="utf-8")
    for code in PATTERNS:
        assert f"'{code}'" in sql


def test_a_date_after_an_old_seed_is_filled_and_the_booking_stays(run):
    db = SessionLocal()
    day_after = OLD_WEEK + timedelta(days=DEMO_WINDOW_DAYS)
    try:
        _delete_booking(db, "OLDWIN01")
        ensure_demo_schedules(db, today=OLD_WEEK)
        db.commit()
        train = db.query(Train).filter(Train.code == "G6531").one()
        user_count = db.query(User).count()
        schedule = (
            db.query(Schedule)
            .filter(Schedule.train_id == train.id, Schedule.service_date == OLD_WEEK)
            .one()
        )
        origin = next(stop for stop in schedule.stops if stop.seq == 0)
        # An edited time must survive the refresh. The row is not rebuilt.
        origin.depart_at = datetime(2024, 1, 1, 11, 11)
        db.flush()
        ticket = Ticket(
            user_id=run.user_id,
            schedule_id=schedule.id,
            board_stop_id=schedule.stops[0].id,
            alight_stop_id=schedule.stops[1].id,
            seat_no="01A",
            passenger_name="Old Booking",
            fare=Decimal("68.00"),
            status="paid",
            booking_ref="OLDWIN01",
        )
        booking = Booking(booking_ref="OLDWIN01", user_id=run.user_id, contact_email="old@example.com")
        db.add(ticket)
        db.add(booking)
        db.commit()
        schedule_id = schedule.id
        ticket_id = ticket.id
        booking_id = booking.id

        beyond = day_after + timedelta(days=DEMO_WINDOW_DAYS)
        had_beyond = _run(db, "G6531", beyond) is not None
        missing = _missing_demo_days(db, day_after)
        added = ensure_demo_schedules(db, today=day_after)
        db.commit()
        assert added == len(missing)
        assert added > 0
        for offset in range(DEMO_WINDOW_DAYS):
            assert _run(db, "G6531", day_after + timedelta(days=offset)) is not None
        assert had_beyond or _run(db, "G6531", beyond) is None

        kept = db.get(Schedule, schedule_id)
        assert kept is not None
        assert kept.service_date == OLD_WEEK
        kept_origin = next(stop for stop in kept.stops if stop.seq == 0)
        assert kept_origin.depart_at == datetime(2024, 1, 1, 11, 11)
        kept_ticket = db.get(Ticket, ticket_id)
        assert kept_ticket is not None
        assert kept_ticket.schedule_id == schedule_id
        assert kept_ticket.status == "paid"
        assert kept_ticket.passenger_name == "Old Booking"
        assert db.get(Booking, booking_id) is not None
        assert db.get(User, run.user_id) is not None
        assert db.query(User).count() == user_count
        assert ensure_demo_schedules(db, today=day_after) == 0
        db.commit()
    finally:
        _delete_booking(db, "OLDWIN01")
        _delete_unbooked_demo_span(db, OLD_WEEK, day_after + timedelta(days=DEMO_WINDOW_DAYS))
        db.close()


def test_refresh_fills_today_after_the_live_window_was_removed(run):
    db = SessionLocal()
    try:
        today = database_today(db)
        removed = _delete_unbooked_demo_day(db, today)
        assert removed > 0
        empty = run.client.get(
            "/journeys/search",
            params={"origin": "Futian", "destination": "Humen", "date": today.isoformat()},
        )
        assert empty.status_code == 200, empty.text
        assert empty.json() == []

        added = refresh_demo_window()
        assert added >= removed
        found = run.client.get(
            "/journeys/search",
            params={"origin": "Futian", "destination": "Humen", "date": today.isoformat()},
        )
        assert found.status_code == 200, found.text
        codes = {leg["train_code"] for offer in found.json() for leg in offer["legs"]}
        assert "G6531" in codes
        db.expire_all()
        assert _run(db, "G6531", today) is not None
        assert _run(db, "G6531", today + timedelta(days=DEMO_WINDOW_DAYS - 1)) is not None
        assert _run(db, "G6531", today + timedelta(days=DEMO_WINDOW_DAYS)) is None
    finally:
        refresh_demo_window()
        db.close()


def test_refresh_demo_window_retries_mysql_deadlock(run, monkeypatch):
    """A transient MySQL 1213 deadlock during startup refresh retries cleanly."""
    import app.demo_window as demo_window
    from sqlalchemy.exc import OperationalError

    calls = 0
    real_ensure = demo_window.ensure_demo_schedules

    def flaky_ensure(db, today=None):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OperationalError(
                "INSERT INTO stations ...",
                {},
                pymysql.err.OperationalError(1213, "Deadlock found when trying to get lock; try restarting transaction"),
            )
        return real_ensure(db, today=today)

    monkeypatch.setattr(demo_window, "ensure_demo_schedules", flaky_ensure)
    added = demo_window.refresh_demo_window()
    assert calls == 2
    assert added >= 0


def test_demo_window_never_seeds_without_the_lock(run, monkeypatch):
    import app.demo_window as demo

    monkeypatch.setattr(demo, "LOCK_TIMEOUT_SECONDS", 0)
    monkeypatch.setattr(demo, "ensure_demo_schedules", lambda db: pytest.fail("unlocked seed"))
    name = {"name": demo.LOCK_NAME}
    with demo.engine.connect() as peer:
        assert peer.scalar(text("SELECT GET_LOCK(:name, 0)"), name) == 1
        try:
            with pytest.raises(RuntimeError, match="lock"):
                demo.refresh_demo_window()
            assert peer.scalar(text("SELECT IS_USED_LOCK(:name) = CONNECTION_ID()"), name) == 1
        finally:
            assert peer.scalar(text("SELECT RELEASE_LOCK(:name)"), name) == 1


def test_refresh_releases_single_connection_and_does_not_retry_invalid_data(run, monkeypatch):
    import app.demo_window as demo
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import sessionmaker

    small = create_engine(settings.database_url, pool_size=1, max_overflow=0, pool_timeout=0.4)
    monkeypatch.setattr(demo, "engine", small)
    monkeypatch.setattr(demo, "SessionLocal", sessionmaker(bind=small, autoflush=False))
    calls = 0

    def bad_seed(db):
        nonlocal calls
        calls += 1
        assert db.scalar(text("SELECT IS_USED_LOCK(:name) = CONNECTION_ID()"), {"name": demo.LOCK_NAME}) == 1
        raise IntegrityError("INSERT", {}, pymysql.err.IntegrityError(1452, "invalid foreign key"))

    try:
        assert demo.refresh_demo_window() >= 0
        monkeypatch.setattr(demo, "ensure_demo_schedules", bad_seed)
        with pytest.raises(IntegrityError):
            demo.refresh_demo_window()
        assert calls == 1
        assert small.pool.checkedout() == 0
        with small.connect() as conn:
            assert conn.scalar(text("SELECT IS_FREE_LOCK(:name)"), {"name": demo.LOCK_NAME}) == 1
    finally:
        small.dispose()


def test_refresh_demo_window_handles_concurrent_fill(run):
    """Concurrent workers filling missing demo days serialise cleanly without deadlocking."""
    import concurrent.futures
    import threading

    db = SessionLocal()
    try:
        today = database_today(db)
        removed = _delete_unbooked_demo_day(db, today)
        assert removed > 0
        barrier = threading.Barrier(4)

        def _worker(_):
            barrier.wait(timeout=10)
            return refresh_demo_window()

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(_worker, range(4)))

        assert sum(results) >= removed
        db.expire_all()
        assert _run(db, "G6531", today) is not None
    finally:
        refresh_demo_window()
        db.close()


def test_reapplying_seed_sql_keeps_a_booking_and_repairs_today(run):
    db = SessionLocal()
    try:
        ensure_demo_schedules(db, today=OLD_WEEK)
        db.commit()
        train = db.query(Train).filter(Train.code == "G6531").one()
        schedule = (
            db.query(Schedule)
            .filter(Schedule.train_id == train.id, Schedule.service_date == OLD_WEEK)
            .one()
        )
        db.add(
            Ticket(
                user_id=run.user_id,
                schedule_id=schedule.id,
                board_stop_id=schedule.stops[0].id,
                alight_stop_id=schedule.stops[1].id,
                seat_no="02A",
                passenger_name="Sql Booking",
                fare=Decimal("68.00"),
                status="paid",
                booking_ref="OLDSQL01",
            )
        )
        db.add(Booking(booking_ref="OLDSQL01", user_id=run.user_id))
        origin = next(stop for stop in schedule.stops if stop.seq == 0)
        origin.depart_at = datetime(2024, 1, 1, 12, 34)
        db.commit()
        schedule_id = schedule.id

        today = database_today(db)
        _apply_seed_sql()
        db.expire_all()
        kept = db.get(Schedule, schedule_id)
        assert kept is not None
        assert next(stop for stop in kept.stops if stop.seq == 0).depart_at == datetime(2024, 1, 1, 12, 34)
        assert db.query(Ticket).filter(Ticket.booking_ref == "OLDSQL01").one().status == "paid"
        assert db.query(Booking).filter(Booking.booking_ref == "OLDSQL01").count() == 1

        before = _demo_count(db, today)
        _apply_seed_sql()
        db.expire_all()
        assert _demo_count(db, today) == before
        assert db.query(Ticket).filter(Ticket.booking_ref == "OLDSQL01").count() == 1

        removed = _delete_unbooked_demo_day(db, today)
        assert removed > 0
        _apply_seed_sql()
        db.expire_all()
        assert _run(db, "G6531", today) is not None
        assert db.query(Ticket).filter(Ticket.booking_ref == "OLDSQL01").one().schedule_id == schedule_id
    finally:
        _delete_booking(db, "OLDSQL01")
        db.close()


def _run(db, code: str, day: date) -> Schedule | None:
    train = db.query(Train).filter(Train.code == code).one_or_none()
    if train is None:
        return None
    return (
        db.query(Schedule)
        .filter(Schedule.train_id == train.id, Schedule.service_date == day)
        .one_or_none()
    )


def _demo_count(db, day: date) -> int:
    return (
        db.query(Schedule)
        .join(Train, Train.id == Schedule.train_id)
        .filter(Train.code.in_(list(PATTERNS)), Schedule.service_date == day)
        .count()
    )


def _delete_unbooked_demo_day(db, day: date) -> int:
    rows = (
        db.query(Schedule)
        .join(Train, Train.id == Schedule.train_id)
        .filter(Train.code.in_(list(PATTERNS)), Schedule.service_date == day)
        .all()
    )
    removed = 0
    for schedule in rows:
        if db.query(Ticket).filter(Ticket.schedule_id == schedule.id).count():
            continue
        db.query(ScheduleStop).filter(ScheduleStop.schedule_id == schedule.id).delete(synchronize_session=False)
        db.query(Schedule).filter(Schedule.id == schedule.id).delete(synchronize_session=False)
        removed += 1
    db.commit()
    return removed


def _missing_demo_days(db, start: date) -> list[tuple[int, date]]:
    missing = []
    window = [start + timedelta(days=offset) for offset in range(DEMO_WINDOW_DAYS)]
    trains = {row.code: row.id for row in db.query(Train).filter(Train.code.in_(list(PATTERNS))).all()}
    for code in PATTERNS:
        train_id = trains.get(code)
        for day in window:
            if train_id is None or _run(db, code, day) is None:
                missing.append((train_id or 0, day))
    return missing


def _delete_unbooked_demo_span(db, start: date, end: date) -> None:
    day = start
    while day < end:
        _delete_unbooked_demo_day(db, day)
        day += timedelta(days=1)


def _delete_booking(db, ref: str) -> None:
    db.query(Ticket).filter(Ticket.booking_ref == ref).delete(synchronize_session=False)
    db.query(Booking).filter(Booking.booking_ref == ref).delete(synchronize_session=False)
    db.commit()


def _apply_seed_sql() -> None:
    url = make_url(settings.database_url)
    sql = (ROOT / "database" / "02_seed.sql").read_text(encoding="utf-8")
    conn = pymysql.connect(
        host=url.host or "127.0.0.1",
        port=int(url.port or 3306),
        user=url.username,
        password=url.password or "",
        database=url.database,
        charset="utf8mb4",
        client_flag=CLIENT.MULTI_STATEMENTS,
        autocommit=True,
    )
    try:
        with conn.cursor() as cursor:
            cursor.execute(sql)
            while cursor.nextset():
                pass
    finally:
        conn.close()
