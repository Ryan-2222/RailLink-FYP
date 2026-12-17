"""Insert missing demo runs for today and the next six days. Stored runs and bookings stay."""

from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from time import sleep

from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.clock import database_today
from app.db import SessionLocal, engine, mysql_errno, mysql_lock
from app.models import Schedule, ScheduleStop, Station, Train

logger = logging.getLogger(__name__)

# Today plus the next six days. Same length as database/02_seed.sql.
DEMO_WINDOW_DAYS = 7
# A process that stays up past midnight picks up the new day on this cadence.
REFRESH_INTERVAL_SECONDS = 60 * 60
LOCK_NAME = "raillink_demo_window"
LOCK_TIMEOUT_SECONDS = 30


def ensure_demo_schedules(db: Session, today: date | None = None) -> int:
    """Insert missing demo runs for `today` and the six days after it.

    Returns how many schedule rows were added. The caller commits.
    """
    from backup.seed import PATTERNS, STATIONS

    if today is None:
        today = database_today(db)
    window = [today + timedelta(days=offset) for offset in range(DEMO_WINDOW_DAYS)]

    stations = {
        row.code: row
        for row in db.query(Station).filter(Station.code.in_([code for code, _name in STATIONS])).all()
    }
    for code, name in STATIONS:
        if code in stations:
            continue
        station = Station(code=code, name=name)
        db.add(station)
        db.flush()
        stations[code] = station

    trains = {row.code: row for row in db.query(Train).filter(Train.code.in_(list(PATTERNS))).all()}
    for code, (capacity, _pattern) in PATTERNS.items():
        if code in trains:
            continue
        train = Train(code=code, capacity=capacity)
        db.add(train)
        db.flush()
        trains[code] = train

    train_ids = [train.id for train in trains.values()]
    existing = {
        (row.train_id, row.service_date)
        for row in db.query(Schedule.train_id, Schedule.service_date)
        .filter(Schedule.train_id.in_(train_ids), Schedule.service_date.in_(window))
        .all()
    }

    added = 0
    for code, (_capacity, pattern) in PATTERNS.items():
        train = trains[code]
        for day in window:
            if (train.id, day) in existing:
                continue
            schedule = Schedule(train_id=train.id, service_date=day)
            schedule.stops = [
                ScheduleStop(
                    station_id=stations[station_code].id,
                    seq=seq,
                    arrive_at=_at(day, arrive_min),
                    depart_at=_at(day, depart_min),
                    fare_from_origin=Decimal(fare),
                )
                for seq, (station_code, arrive_min, depart_min, fare) in enumerate(pattern)
            ]
            db.add(schedule)
            added += 1
    return added


def refresh_demo_window() -> int:
    """Fill a week under one connection-scoped lock, retrying only transient races."""
    attempt = 1
    while True:
        try:
            with engine.connect() as guard, mysql_lock(guard, LOCK_NAME, LOCK_TIMEOUT_SECONDS) as holding:
                if not holding:
                    raise RuntimeError("Timed out waiting for the demo timetable lock")
                with SessionLocal(bind=guard) as db:
                    added = ensure_demo_schedules(db)
                    db.commit()
            if added:
                logger.info("Added %s demo run(s) for the current week", added)
            return added
        except (IntegrityError, OperationalError) as exc:
            # Duplicate key, lock wait timeout, or deadlock. Release the connection
            # before backing off and acquire the lock anew for each retry.
            if attempt == 4 or mysql_errno(exc) not in (1062, 1205, 1213):
                raise
            sleep(0.05 * attempt)
            attempt += 1


async def demo_window_loop() -> None:
    """Keep a long-running process from serving a week that has slid into the past."""
    while True:
        await asyncio.sleep(REFRESH_INTERVAL_SECONDS)
        try:
            await asyncio.to_thread(refresh_demo_window)
        except Exception:
            logger.exception("Could not refresh the demo timetable")


def _at(service_date: date, minutes: int | None) -> datetime | None:
    if minutes is None:
        return None
    return datetime.combine(service_date, time.min) + timedelta(minutes=minutes)


def main() -> None:
    from app.db import Base, engine

    Base.metadata.create_all(bind=engine)
    added = refresh_demo_window()
    print(f"Demo timetable covers today and the next 6 days ({added} new runs).")


if __name__ == "__main__":
    main()
