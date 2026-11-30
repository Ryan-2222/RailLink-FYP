from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

_is_sqlite = settings.database_url.startswith("sqlite")
# Under MySQL's default REPEATABLE READ, a booking that waited for the
# schedule lock would recheck seats against a snapshot taken before the
# other booking committed, and sell the seat twice. The seat recheck is
# SELECT ... FOR UPDATE, which reads the committed row anyway. READ COMMITTED
# keeps the other reads in that transaction on a fresh snapshot.
_mysql_only = {} if _is_sqlite else {
    "isolation_level": "READ COMMITTED",
    "pool_size": settings.db_pool_size,
    "max_overflow": settings.db_max_overflow,
}
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_recycle=3600,
    # connect_timeout keeps a replica from sitting forever when MySQL is unreachable.
    connect_args={"check_same_thread": False} if _is_sqlite else {"connect_timeout": 5},
    **_mysql_only,
)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def ensure_runtime_schema() -> None:
    """Create missing tables, then add columns create_all will not add later.

    Checkout sessions are stored on bookings. An existing database already has
    that table, and create_all does not ALTER it.
    """
    from sqlalchemy import inspect, text
    from sqlalchemy.exc import OperationalError

    Base.metadata.create_all(bind=engine)
    try:
        columns = {column["name"] for column in inspect(engine).get_columns("bookings")}
    except Exception:
        return
    if "checkout_session_ids" in columns:
        return
    try:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE bookings ADD COLUMN checkout_session_ids TEXT NULL"))
    except OperationalError as error:
        message = str(getattr(error, "orig", error)).lower()
        if "duplicate" in message or "exists" in message:
            return
        raise


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
