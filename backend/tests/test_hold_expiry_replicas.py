"""The background sweep and the request path can expire holds on different replicas."""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import create_engine, func, select, text
from sqlalchemy.pool import NullPool

from app.config import settings
from app.db import SessionLocal
from app.hold_expiry import LOCK_NAME, expire_holds_once
from app.inventory import expire_reserved
from app.models import Ticket


def _insert(run, seat: str, status: str, age_minutes: int) -> int:
    db = SessionLocal()
    try:
        db_now = db.scalar(select(func.now()))
        ticket = Ticket(
            user_id=run.user_id,
            schedule_id=run.schedule_id,
            board_stop_id=run.stop["A"],
            alight_stop_id=run.stop["C"],
            seat_no=seat,
            passenger_name="Hold",
            fare=Decimal("100"),
            status=status,
            booking_ref=f"RL-{seat}{status[:1].upper()}{age_minutes}",
            created_at=db_now - timedelta(minutes=age_minutes),
        )
        db.add(ticket)
        db.commit()
        return ticket.id
    finally:
        db.close()


def _status(ticket_id: int) -> str:
    db = SessionLocal()
    try:
        return db.get(Ticket, ticket_id).status
    finally:
        db.close()


def _lock_is_free() -> bool:
    """A fresh connection, not one from the app pool, so a leaked lock shows up."""
    probe = create_engine(settings.database_url, poolclass=NullPool).connect()
    try:
        for _ in range(30):
            got = probe.execute(text("SELECT GET_LOCK(:name, 0)"), {"name": LOCK_NAME}).scalar()
            probe.commit()
            if int(got or 0) == 1:
                probe.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": LOCK_NAME})
                probe.commit()
                return True
            threading.Event().wait(0.1)
        return False
    finally:
        probe.close()


def test_sweep_does_not_touch_paid_or_used_tickets(run):
    paid = _insert(run, "01A", "paid", settings.hold_minutes + 5)
    used = _insert(run, "01B", "used", settings.hold_minutes + 5)
    reserved = _insert(run, "01C", "reserved", settings.hold_minutes + 5)

    barrier = threading.Barrier(2)

    def background():
        barrier.wait()
        return expire_holds_once()

    def lazy():
        barrier.wait()
        db = SessionLocal()
        try:
            return expire_reserved(db)
        finally:
            db.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda fn: fn(), (background, lazy)))

    assert _status(paid) == "paid"
    assert _status(used) == "used"
    assert _status(reserved) == "cancelled"


def test_fresh_hold_survives_the_sweep(run):
    fresh = _insert(run, "01A", "reserved", settings.hold_minutes - 1)

    expire_holds_once()

    assert _status(fresh) == "reserved"


def test_lazy_expiry_runs_while_another_replica_holds_the_sweep_lock(run):
    reserved = _insert(run, "01A", "reserved", settings.hold_minutes + 5)
    outsider = create_engine(settings.database_url, poolclass=NullPool).connect()
    try:
        got = outsider.execute(text("SELECT GET_LOCK(:name, 5)"), {"name": LOCK_NAME}).scalar()
        outsider.commit()
        assert int(got) == 1, "could not take the sweep lock"
        assert expire_holds_once() is None
        assert _status(reserved) == "reserved"

        db = SessionLocal()
        try:
            expire_reserved(db)
        finally:
            db.close()
        assert _status(reserved) == "cancelled"
    finally:
        outsider.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": LOCK_NAME})
        outsider.commit()
        outsider.close()


def test_sweep_can_expire_a_hold_with_one_pool_slot(run, monkeypatch):
    from sqlalchemy.orm import sessionmaker

    import app.hold_expiry as sweep

    ticket_id = _insert(run, "01D", "reserved", settings.hold_minutes + 1)
    small = create_engine(settings.database_url, pool_size=1, max_overflow=0, pool_timeout=0.4)
    monkeypatch.setattr(sweep, "engine", small)
    monkeypatch.setattr(sweep, "SessionLocal", sessionmaker(bind=small, autoflush=False))
    try:
        assert sweep.expire_holds_once() >= 1
        assert small.pool.checkedout() == 0
        assert _lock_is_free()
        assert _status(ticket_id) == "cancelled"
    finally:
        small.dispose()


def test_sweeper_releases_the_lock(run):
    _insert(run, "01A", "reserved", settings.hold_minutes + 5)

    expired = expire_holds_once()

    assert expired is not None
    assert _lock_is_free()


def test_sweeper_releases_the_lock_when_the_pass_fails(run, monkeypatch):
    def boom(db, *, skip_locked=False):
        raise RuntimeError("db blip")

    monkeypatch.setattr("app.hold_expiry.expire_reserved", boom)

    try:
        expire_holds_once()
    except RuntimeError as error:
        assert str(error) == "db blip"
    else:
        raise AssertionError("the sweep should have failed")

    assert _lock_is_free()


def test_sweep_skips_a_row_a_payment_is_holding(run):
    ticket_id = _insert(run, "01D", "reserved", settings.hold_minutes + 5)
    holder = SessionLocal()
    try:
        holder.execute(text("SELECT id FROM tickets WHERE id = :id FOR UPDATE"), {"id": ticket_id})
        holder.execute(text("UPDATE tickets SET status = 'paid' WHERE id = :id"), {"id": ticket_id})

        db = SessionLocal()
        try:
            expire_reserved(db, skip_locked=True)
        finally:
            db.close()
        # The payment has not committed. Other sessions still see reserved,
        # and the sweeper must not be the one that changes it.
        assert _status(ticket_id) == "reserved"
        holder.commit()
    finally:
        holder.close()

    assert _status(ticket_id) == "paid"
    db = SessionLocal()
    try:
        expire_reserved(db)
    finally:
        db.close()
    assert _status(ticket_id) == "paid"
