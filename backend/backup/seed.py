from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.db import Base, SessionLocal, engine
from app.models import Route, Schedule, Train, User
from app.security import hash_password


def _user(db: Session, email: str, password: str, is_admin: bool) -> None:
    if db.query(User).filter(User.email == email).first():
        return
    db.add(User(email=email, password_hash=hash_password(password), is_admin=is_admin))


def _train(db: Session, code: str, capacity: int) -> Train:
    train = db.query(Train).filter(Train.code == code).first()
    if train:
        return train
    train = Train(code=code, capacity=capacity)
    db.add(train)
    db.flush()
    return train


def _route(db: Session, origin: str, destination: str) -> Route:
    route = (
        db.query(Route)
        .filter(Route.origin == origin, Route.destination == destination)
        .first()
    )
    if route:
        return route
    route = Route(origin=origin, destination=destination)
    db.add(route)
    db.flush()
    return route


def _schedule(
    db: Session,
    train: Train,
    route: Route,
    depart: datetime,
    arrive: datetime,
    price: str,
) -> None:
    exists = (
        db.query(Schedule)
        .filter(
            Schedule.train_id == train.id,
            Schedule.route_id == route.id,
            Schedule.depart_at == depart,
        )
        .first()
    )
    if exists:
        return
    db.add(
        Schedule(
            train_id=train.id,
            route_id=route.id,
            depart_at=depart,
            arrive_at=arrive,
            price=price,
        )
    )


def run() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _user(db, "admin@example.com", "admin123", True)
        _user(db, "user@example.com", "user12345", False)

        g6531 = _train(db, "G6531", 16)
        g6532 = _train(db, "G6532", 16)
        g6581 = _train(db, "G6581", 20)

        hk_gz = _route(db, "Hong Kong West Kowloon", "Guangzhou South")
        gz_hk = _route(db, "Guangzhou South", "Hong Kong West Kowloon")
        hk_sz = _route(db, "Hong Kong West Kowloon", "Shenzhen North")
        sz_hk = _route(db, "Shenzhen North", "Hong Kong West Kowloon")

        today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
        for day in range(7):
            d = today + timedelta(days=day)
            _schedule(db, g6531, hk_gz, d.replace(hour=8, minute=15), d.replace(hour=9, minute=10), "342.00")
            _schedule(db, g6532, gz_hk, d.replace(hour=10, minute=5), d.replace(hour=11, minute=0), "342.00")
            _schedule(db, g6581, hk_sz, d.replace(hour=9, minute=0), d.replace(hour=9, minute=18), "80.00")
            _schedule(db, g6581, sz_hk, d.replace(hour=18, minute=30), d.replace(hour=18, minute=48), "80.00")

        db.commit()
        print("Seed OK. Logins:")
        print("  admin@example.com / admin123")
        print("  user@example.com / user12345")
    finally:
        db.close()


if __name__ == "__main__":
    run()
