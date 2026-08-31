from datetime import date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.db import Base, SessionLocal, engine
from app.models import Schedule, ScheduleStop, Station, Train, User
from app.security import hash_password

STATIONS = [
    ("HKW", "XiJiuLong"),
    ("FTN", "Futian"),
    ("SZN", "ShenZhenbei"),
    ("HMN", "Humen"),
    ("GZS", "GuangZhouNan"),
]

# (station_code, arrive_min, depart_min, fare_from_origin) — minutes after midnight.
PATTERNS: dict[str, tuple[int, list[tuple[str, int | None, int | None, str]]]] = {
    "G6531": (
        16,
        [
            ("HKW", None, 495, "0.00"),
            ("FTN", 509, 511, "68.00"),
            ("SZN", 518, 520, "75.00"),
            ("HMN", 538, 540, "207.00"),
            ("GZS", 562, None, "247.00"),
        ],
    ),
    "G6532": (
        16,
        [
            ("GZS", None, 605, "0.00"),
            ("HMN", 624, 626, "40.00"),
            ("SZN", 645, 647, "172.00"),
            ("FTN", 654, 656, "179.00"),
            ("HKW", 670, None, "247.00"),
        ],
    ),
    "G6581": (
        20,
        [
            ("HKW", None, 540, "0.00"),
            ("SZN", 558, None, "75.00"),
        ],
    ),
    "G6551": (
        16,
        [
            ("HKW", None, 750, "0.00"),
            ("HMN", 790, None, "207.00"),
        ],
    ),
}


def _user(db: Session, email: str, password: str, is_admin: bool) -> None:
    if db.query(User).filter(User.email == email).first():
        return
    db.add(User(email=email, password_hash=hash_password(password), is_admin=is_admin))


def _station(db: Session, code: str, name: str) -> Station:
    station = db.query(Station).filter(Station.code == code).first()
    if station:
        station.name = name
        return station
    station = Station(code=code, name=name)
    db.add(station)
    db.flush()
    return station


def _train(db: Session, code: str, capacity: int) -> Train:
    train = db.query(Train).filter(Train.code == code).first()
    if train:
        return train
    train = Train(code=code, capacity=capacity)
    db.add(train)
    db.flush()
    return train


def _at(service_date: date, minutes: int | None) -> datetime | None:
    if minutes is None:
        return None
    return datetime.combine(service_date, time.min) + timedelta(minutes=minutes)


def _schedule(
    db: Session,
    train: Train,
    service_date: date,
    stations: dict[str, Station],
    pattern: list[tuple[str, int | None, int | None, str]],
) -> None:
    exists = (
        db.query(Schedule)
        .filter(Schedule.train_id == train.id, Schedule.service_date == service_date)
        .first()
    )
    if exists:
        return
    schedule = Schedule(train_id=train.id, service_date=service_date)
    schedule.stops = [
        ScheduleStop(
            station_id=stations[code].id,
            seq=seq,
            arrive_at=_at(service_date, arrive_min),
            depart_at=_at(service_date, depart_min),
            fare_from_origin=Decimal(fare),
        )
        for seq, (code, arrive_min, depart_min, fare) in enumerate(pattern)
    ]
    db.add(schedule)


def run() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _user(db, "admin@example.com", "admin123", True)
        _user(db, "user@example.com", "user12345", False)

        stations = {code: _station(db, code, name) for code, name in STATIONS}

        today = date.today()
        for train_code, (capacity, pattern) in PATTERNS.items():
            train = _train(db, train_code, capacity)
            for day in range(7):
                _schedule(db, train, today + timedelta(days=day), stations, pattern)

        db.commit()
        print("Seed OK. Logins:")
        print("  admin@example.com / admin123")
        print("  user@example.com / user12345")
    finally:
        db.close()


if __name__ == "__main__":
    run()
