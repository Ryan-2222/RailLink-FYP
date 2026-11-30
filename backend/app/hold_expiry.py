"""Periodically release reservations whose payment window has elapsed.

Every API process starts this loop. The pass takes a named lock in MySQL, so
when several replicas are up only one of them sweeps. The others see the lock
and skip. The lock is tied to one database connection, and a session commit
does not release it, so the lock is held on its own connection and let go
before that connection goes back in the pool.

Search, the seat map, and booking still call expire_reserved on their own.
They do not take this lock. A request can free a seat while a sweep is in
progress on another replica. A succeeded Stripe charge is fulfilled, or
refunded if the seats are already gone. Paid and used tickets are not cancelled.
"""

import asyncio
import logging
import socket

from sqlalchemy import text

from app.config import settings
from app.db import SessionLocal, engine
from app.inventory import expire_reserved
from app.paid_hold import refund_dropped_checkouts

logger = logging.getLogger(__name__)
EXPIRY_INTERVAL_SECONDS = 30
LOCK_NAME = "raillink_hold_expiry"


def _instance() -> str:
    return settings.instance_name or socket.gethostname()


def expire_holds_once() -> int | None:
    """Sweep once. None means another replica holds the lock."""
    guard = engine.connect()
    holding = False
    try:
        # Timeout 0: don't queue behind the replica that is already sweeping.
        # This loop tries again in 30 seconds. If that replica dies, MySQL
        # drops the lock when its connection drops.
        got = guard.execute(text("SELECT GET_LOCK(:name, 0)"), {"name": LOCK_NAME}).scalar()
        guard.commit()
        holding = got is not None and int(got) == 1
        if not holding:
            return None
        db = SessionLocal()
        try:
            # Skip rows a payment is updating. The request path waits instead,
            # so a booking still sees the seat freed before it checks.
            expired = expire_reserved(db, skip_locked=True)
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()
        # A hold released while Checkout was still open can be paid afterwards.
        # The webhook is optional, so the sweep refunds that charge itself.
        try:
            refund_dropped_checkouts()
        except Exception:
            logger.exception("Could not refund a Stripe charge for a released hold")
        return expired
    finally:
        if holding:
            try:
                guard.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": LOCK_NAME})
                guard.commit()
            except Exception:
                logger.exception("Could not release the hold-expiry lock")
                guard.invalidate()
        guard.close()


async def hold_expiry_loop() -> None:
    """Keep unpaid holds bounded even when no passenger requests inventory."""
    while True:
        try:
            expired = await asyncio.to_thread(expire_holds_once)
            if expired is None:
                logger.debug("Hold expiry left to another replica")
            elif expired:
                logger.info("Expired %s unpaid ticket hold(s) on %s", expired, _instance())
        except Exception:
            logger.exception("Could not expire unpaid ticket holds")
        await asyncio.sleep(EXPIRY_INTERVAL_SECONDS)
