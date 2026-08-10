"""Periodically release reservations whose payment window has elapsed."""

import asyncio
import logging

from app.db import SessionLocal
from app.inventory import expire_reserved

logger = logging.getLogger(__name__)
EXPIRY_INTERVAL_SECONDS = 30


def expire_holds_once() -> int:
    """Run one expiry pass using a short-lived database session."""
    db = SessionLocal()
    try:
        return expire_reserved(db)
    finally:
        db.close()


async def hold_expiry_loop() -> None:
    """Keep unpaid holds bounded even when no passenger requests inventory."""
    while True:
        try:
            expired = await asyncio.to_thread(expire_holds_once)
            if expired:
                logger.info("Expired %s unpaid ticket hold(s)", expired)
        except Exception:
            logger.exception("Could not expire unpaid ticket holds")
        await asyncio.sleep(EXPIRY_INTERVAL_SECONDS)
