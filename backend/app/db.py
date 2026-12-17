import asyncio
import logging
from collections.abc import AsyncIterator, Generator, Iterator
from contextlib import contextmanager

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError, TimeoutError as PoolTimeout
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

_is_sqlite = settings.database_url.startswith("sqlite")
# READ COMMITTED. Under REPEATABLE READ a waiter on the schedule lock can sell a seat already held.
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


def mysql_errno(error: DBAPIError) -> int | None:
    args = getattr(error.orig, "args", ())
    return args[0] if args and isinstance(args[0], int) else None


@contextmanager
def mysql_lock(connection: Connection, name: str, timeout: int) -> Iterator[bool]:
    """Keep a named lock across commits on this connection. False means contention."""
    if connection.dialect.name != "mysql":
        yield True
        return

    params = {"name": name}
    acquired = connection.scalar(text("SELECT GET_LOCK(:name, :timeout)"), {**params, "timeout": timeout})
    if acquired is None:
        raise RuntimeError(f"MySQL could not acquire lock {name}")
    try:
        # Finish the implicit transaction so a Session bound to this connection
        # controls its own commits. The named lock belongs to the connection.
        connection.commit()
        yield acquired == 1
    finally:
        if acquired == 1 and not connection.invalidated:
            try:
                if connection.scalar(text("SELECT RELEASE_LOCK(:name)"), params) != 1:
                    raise RuntimeError(f"MySQL could not release lock {name}")
                connection.commit()
            except Exception:
                # A pooled connection must never retain a named lock for its next borrower.
                logging.getLogger(__name__).exception("Failed to release MySQL lock %s", name)
                connection.invalidate()


def ensure_runtime_schema() -> None:
    """Create missing tables, then add columns create_all will not alter on an existing database."""
    from sqlalchemy import inspect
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


REQUEST_WAIT_SECONDS = 5.0


def request_slots() -> asyncio.BoundedSemaphore | None:
    """One independent admission limit per API event loop, sized to its own SQL pool."""
    if _is_sqlite or settings.db_pool_size <= 0 or settings.db_max_overflow < 0:
        return None  # SQLAlchemy has no finite QueuePool ceiling in these modes.
    return asyncio.BoundedSemaphore(settings.db_pool_size + settings.db_max_overflow)


def _busy() -> HTTPException:
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "The booking service is busy. Check your orders before trying again.",
        headers={"Retry-After": "1"},
    )


async def _database_slot(request: Request) -> AsyncIterator[None]:
    # A synchronous dependency can hold a connection while waiting for another
    # thread to run the handler. Queue excess work before it consumes a thread.
    slots = getattr(request.state, "db_slots", None)
    if slots is None:
        yield
        return
    try:
        await asyncio.wait_for(slots.acquire(), timeout=REQUEST_WAIT_SECONDS)
    except TimeoutError:
        raise _busy() from None
    try:
        yield
    finally:
        slots.release()


def get_db(_slot: None = Depends(_database_slot)) -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    except PoolTimeout as exc:
        # Maintenance and payment reconciliation can also borrow connections.
        raise _busy() from exc
    finally:
        db.close()
