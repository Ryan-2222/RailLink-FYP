from sqlalchemy.orm import Session

from app.db import Base, SessionLocal, engine
from app.models import Station, User
from app.security import hash_password

STATIONS = [
    ("HKW", "Hong Kong West Kowloon"),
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
    # Early feeder plus a train that leaves ShenZhenbei 22 minutes later.
    "G8101": (
        16,
        [
            ("HKW", None, 450, "0.00"),
            ("FTN", 464, 466, "68.00"),
            ("SZN", 473, None, "75.00"),
        ],
    ),
    "G8103": (
        16,
        [
            ("SZN", None, 495, "0.00"),
            ("HMN", 515, 517, "132.00"),
            ("GZS", 540, None, "172.00"),
        ],
    ),
    # Same idea in the evening, so a search later in the day still has a change.
    "G8111": (
        16,
        [
            ("HKW", None, 1085, "0.00"),
            ("FTN", 1099, 1101, "68.00"),
            ("SZN", 1108, None, "75.00"),
        ],
    ),
    "G8113": (
        16,
        [
            ("SZN", None, 1130, "0.00"),
            ("HMN", 1150, 1152, "132.00"),
            ("GZS", 1175, None, "172.00"),
        ],
    ),
    "G8202": (
        16,
        [
            ("GZS", None, 690, "0.00"),
            ("SZN", 735, None, "172.00"),
        ],
    ),
    "G8204": (
        16,
        [
            ("SZN", None, 755, "0.00"),
            ("FTN", 762, 764, "7.00"),
            ("HKW", 778, None, "75.00"),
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


def run() -> None:
    """Create demo users and any missing runs for today and the next 6 days.

    Existing schedules are left alone, including ones that already have
    bookings. Station names are set to the names in STATIONS.
    """
    from app.demo_window import ensure_demo_schedules

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _user(db, "admin@example.com", "admin123", True)
        _user(db, "user@example.com", "user12345", False)
        for code, name in STATIONS:
            _station(db, code, name)
        added = ensure_demo_schedules(db)
        db.commit()
        print(f"Seed OK. {added} new runs. Logins:")
        print("  admin@example.com / admin123")
        print("  user@example.com / user12345")
    finally:
        db.close()


if __name__ == "__main__":
    run()
