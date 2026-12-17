"""Release elapsed holds. One replica sweeps, on a MySQL lock a commit does not drop."""

import asyncio
import logging
import socket

from app.config import settings
from app.db import SessionLocal, engine, mysql_lock
from app.inventory import expire_reserved
from app.paid_hold import refund_dropped_checkouts

logger = logging.getLogger(__name__)
EXPIRY_INTERVAL_SECONDS = 30
LOCK_NAME = "raillink_hold_expiry"


def _instance() -> str:
    return settings.instance_name or socket.gethostname()


def expire_holds_once() -> int | None:
    """Sweep once. None means another replica holds the lock."""
    # Timeout zero keeps the other replicas free to serve requests.
    with engine.connect() as guard, mysql_lock(guard, LOCK_NAME, 0) as holding:
        if not holding:
            return None
        if settings.stripe_secret_key.strip().startswith("sk_test_") and guard.dialect.name == "mysql":
            # Settlement can open its own session. Return the pool slot while
            # retaining the named lock on this connection until the sweep ends.
            guard.detach()
        with SessionLocal(bind=guard) as db:
            # A payment may own a row. The request path waits for it, the sweep skips it.
            expired = expire_reserved(db, skip_locked=True)
        # A hold released while Checkout was still open can be paid afterwards.
        # The webhook is optional, so the sweep refunds that charge itself.
        try:
            refund_dropped_checkouts()
        except Exception:
            logger.exception("Could not refund a Stripe charge for a released hold")
        return expired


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
