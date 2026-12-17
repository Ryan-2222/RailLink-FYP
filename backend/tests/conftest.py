import os
import secrets
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from service_urls import is_test_service

# Override local .env before any app module creates its connection pool.
for service, key, fallback in (
    ("mysql", "DATABASE_URL", "sqlite://"),
    ("redis", "REDIS_URL", "redis://127.0.0.1:1/0"),
):
    value = os.environ.get("TEST_" + key)
    if value and not is_test_service(value, service):
        raise pytest.UsageError(f"Unsafe TEST_{key}. Use scripts/test-stack.py.")
    os.environ[key] = value or fallback
os.environ.update(
    SMTP_HOST="", STRIPE_SECRET_KEY="", STRIPE_WEBHOOK_SECRET="", STRIPE_API_BASE="http://127.0.0.1:18997",
    OPENAI_API_KEY="", HKBU_API_KEY="", JWT_SECRET="only-for-disposable-test-instances",
    TICKET_SIGNING_KEY="", MOCK_PAYMENT_ENABLED="true", HOLD_MINUTES="10",
    WAITING_ROOM_ENABLED="false", ASYNC_BOOKING_ENABLED="false",
)

from app.config import settings
from app.db import SessionLocal, engine, ensure_runtime_schema
from app.main import app
from app.models import Booking, BookingEvent, Schedule, ScheduleStop, Station, Ticket, Train, User
from app.security import hash_password


def pytest_configure(config):
    config.addinivalue_line("markers", "unit: planner checks that do not need MySQL")


def pytest_collection_modifyitems(config, items):
    if not settings.database_url.startswith("mysql"):
        _skip_or_stop(items, "booking lock tests need MySQL; SQLite ignores SELECT ... FOR UPDATE")
        return
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except OperationalError:
        _skip_or_stop(items, "Test MySQL is unavailable. Use scripts/test-stack.py.")
        return
    _skip_live_stripe_tests(items)


def _skip_or_stop(items, reason: str) -> None:
    # A missing database skips the suite. PYTEST_REQUIRE_MYSQL=1 fails the run instead.
    if os.environ.get("PYTEST_REQUIRE_MYSQL") == "1":
        pytest.exit(reason, returncode=1)
    for item in items:
        # Health checks mock MySQL and Redis. Planner tests are pure Python.
        if "run" not in item.fixturenames or item.get_closest_marker("unit"):
            continue
        item.add_marker(pytest.mark.skip(reason=reason))


def _skip_live_stripe_tests(items) -> None:
    """Sandbox tests in this suite do not call Stripe. A test that does must
    be marked stripe_live so CI can run without a secret."""
    key = settings.stripe_secret_key.strip()
    if key.startswith("sk_test_"):
        return
    reason = "STRIPE_SECRET_KEY is not an sk_test_ key, so live Stripe calls are skipped"
    for item in items:
        if item.get_closest_marker("stripe_live") is not None:
            item.add_marker(pytest.mark.skip(reason=reason))


@dataclass
class Run:
    client: TestClient
    headers: dict[str, str]
    schedule_id: int
    user_id: int
    train_id: int
    station: dict[str, int]
    station_code: dict[str, str]
    station_name: dict[str, str]
    stop: dict[str, int]
    extra_user_ids: list[int]
    extra_train_ids: list[int]
    extra_schedule_ids: list[int]


def _delete_booking_events(db, schedule_ids: list[int], user_ids: list[int]) -> None:
    """Remove audit rows for the fixture before the tickets and users go.

    The log points at a user, so the user row cannot be deleted first.
    """
    refs = [
        row[0]
        for row in db.query(Ticket.booking_ref).filter(Ticket.schedule_id.in_(schedule_ids)).distinct().all()
    ]
    if refs:
        db.query(BookingEvent).filter(BookingEvent.booking_ref.in_(refs)).delete(synchronize_session=False)
    if user_ids:
        db.query(BookingEvent).filter(BookingEvent.actor_user_id.in_(user_ids)).delete(synchronize_session=False)


@pytest.fixture(scope="module")
def run():
    # A fresh MySQL has no tables until the API boots. This fixture inserts
    # before that, so create the tables here too.
    ensure_runtime_schema()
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
        run = Run(
            client=client,
            headers=headers,
            schedule_id=ids["schedule_id"],
            user_id=ids["user_id"],
            train_id=ids["train_id"],
            station=ids["station"],
            station_code={s.code[0]: s.code for s in stations},
            station_name={s.code[0]: s.name for s in stations},
            stop=ids["stop"],
            extra_user_ids=[],
            extra_train_ids=[],
            extra_schedule_ids=[],
        )
        yield run
        ids["extra_user_ids"] = run.extra_user_ids
        ids["extra_train_ids"] = run.extra_train_ids
        ids["extra_schedule_ids"] = run.extra_schedule_ids

    db = SessionLocal()
    schedule_ids = [ids["schedule_id"], *ids["extra_schedule_ids"]]
    user_ids = [ids["user_id"], *ids["extra_user_ids"]]
    _delete_booking_events(db, schedule_ids, user_ids)
    db.query(Ticket).filter(Ticket.schedule_id.in_(schedule_ids)).delete()
    db.query(Booking).filter(Booking.user_id.in_([ids["user_id"], *ids["extra_user_ids"]])).delete()
    db.query(ScheduleStop).filter(ScheduleStop.schedule_id.in_(schedule_ids)).delete()
    db.query(Schedule).filter(Schedule.id.in_(schedule_ids)).delete()
    db.query(Train).filter(Train.id.in_([ids["train_id"], *ids["extra_train_ids"]])).delete()
    db.query(Station).filter(Station.id.in_(ids["station_ids"])).delete()
    db.query(User).filter(User.id.in_([ids["user_id"], *ids["extra_user_ids"]])).delete()
    db.commit()
    db.close()


class Mailbox:
    """Stands in for SMTP. Tests read `messages` and can set `fail`."""

    def __init__(self) -> None:
        self.messages: list[dict] = []
        self.fail = False

    def send(
        self,
        to: str,
        subject: str,
        body: str,
        *,
        html: str | None = None,
        inline_images=None,
    ) -> None:
        if self.fail:
            raise OSError("mailbox is down")
        self.messages.append(
            {
                "to": to,
                "subject": subject,
                "body": body,
                "html": html,
                "inline_images": tuple(inline_images or ()),
            }
        )


@pytest.fixture(autouse=True)
def mailbox(monkeypatch):
    box = Mailbox()
    monkeypatch.setattr(settings, "smtp_host", "mail.invalid")
    monkeypatch.setattr("app.notify.send_email", box.send)
    yield box


@pytest.fixture(autouse=True)
def clear_tickets(request):
    if "run" not in request.fixturenames:
        yield
        return
    run = request.getfixturevalue("run")
    yield
    from app.models import Booking, Favourite, IdempotencyRecord, SavedPassenger, SearchHistory, UserPreference

    db = SessionLocal()
    user_ids = [run.user_id, *run.extra_user_ids]
    schedule_ids = [run.schedule_id, *run.extra_schedule_ids]
    _delete_booking_events(db, schedule_ids, user_ids)
    db.query(Ticket).filter(Ticket.schedule_id.in_(schedule_ids)).delete()
    db.query(Booking).filter(Booking.user_id.in_(user_ids)).delete()
    db.query(IdempotencyRecord).filter(IdempotencyRecord.user_id.in_(user_ids)).delete()
    db.query(SavedPassenger).filter(SavedPassenger.user_id.in_(user_ids)).delete()
    db.query(Favourite).filter(Favourite.user_id.in_(user_ids)).delete()
    db.query(SearchHistory).filter(SearchHistory.user_id.in_(user_ids)).delete()
    db.query(UserPreference).filter(UserPreference.user_id.in_(user_ids)).delete()
    db.commit()
    db.close()
