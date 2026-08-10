import secrets
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.config import settings
from app.db import SessionLocal, engine
from app.main import app
from app.models import Schedule, ScheduleStop, Station, Ticket, Train, User
from app.security import hash_password


def pytest_collection_modifyitems(config, items):
    if not settings.database_url.startswith("mysql"):
        reason = "booking lock tests need MySQL; SQLite ignores SELECT ... FOR UPDATE"
    else:
        try:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return
        except OperationalError:
            reason = "MySQL is not reachable. Start it with: docker compose up -d"
    for item in items:
        item.add_marker(pytest.mark.skip(reason=reason))


@dataclass
class Run:
    client: TestClient
    headers: dict[str, str]
    schedule_id: int
    user_id: int
    station: dict[str, int]
    stop: dict[str, int]


@pytest.fixture(scope="module")
def run():
    suffix = secrets.token_hex(3).upper()
    service_date = date.today() + timedelta(days=60)
    db = SessionLocal()
    stations = [
        Station(code=f"A{suffix}", name=f"Test A {suffix}"),
        Station(code=f"B{suffix}", name=f"Test B {suffix}"),
        Station(code=f"C{suffix}", name=f"Test C {suffix}"),
    ]
    db.add_all(stations)
    train = Train(code=f"T{suffix}", capacity=4)
    db.add(train)
    db.flush()
    schedule = Schedule(train_id=train.id, service_date=service_date)
    at = lambda h, m: datetime.combine(service_date, time(h, m))
    schedule.stops = [
        ScheduleStop(station_id=stations[0].id, seq=0, depart_at=at(8, 0), fare_from_origin=Decimal("0")),
        ScheduleStop(station_id=stations[1].id, seq=1, arrive_at=at(8, 30), depart_at=at(8, 32), fare_from_origin=Decimal("50")),
        ScheduleStop(station_id=stations[2].id, seq=2, arrive_at=at(9, 0), fare_from_origin=Decimal("100")),
    ]
    db.add(schedule)
    email = f"race-{suffix.lower()}@example.com"
    user = User(email=email, password_hash=hash_password("racepass1"), is_admin=False)
    db.add(user)
    db.commit()

    ids = dict(
        schedule_id=schedule.id,
        user_id=user.id,
        station={s.code[0]: s.id for s in stations},
        stop={stop.station.code[0]: stop.id for stop in schedule.stops},
        train_id=train.id,
        station_ids=[s.id for s in stations],
    )
    db.close()

    with TestClient(app) as client:
        login = client.post("/auth/login", json={"email": email, "password": "racepass1"})
        assert login.status_code == 200, login.text
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        yield Run(
            client=client,
            headers=headers,
            schedule_id=ids["schedule_id"],
            user_id=ids["user_id"],
            station=ids["station"],
            stop=ids["stop"],
        )

    db = SessionLocal()
    db.query(Ticket).filter(Ticket.schedule_id == ids["schedule_id"]).delete()
    db.query(ScheduleStop).filter(ScheduleStop.schedule_id == ids["schedule_id"]).delete()
    db.query(Schedule).filter(Schedule.id == ids["schedule_id"]).delete()
    db.query(Train).filter(Train.id == ids["train_id"]).delete()
    db.query(Station).filter(Station.id.in_(ids["station_ids"])).delete()
    db.query(User).filter(User.id == ids["user_id"]).delete()
    db.commit()
    db.close()


@pytest.fixture(autouse=True)
def clear_tickets(run):
    yield
    db = SessionLocal()
    db.query(Ticket).filter(Ticket.schedule_id == run.schedule_id).delete()
    db.commit()
    db.close()
