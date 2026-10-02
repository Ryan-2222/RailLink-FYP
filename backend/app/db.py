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


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
