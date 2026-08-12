"""Server time with millisecond precision.

The HTTP Date header is only accurate to a second, and uvicorn refreshes it
once a second, so the client cannot sync a hold timer from it. This module
answers GET /time with the database clock, which is the same clock that
stamps ticket.created_at and decides when a hold expires.
"""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db

router = APIRouter(tags=["time"])


def db_now(db: Session) -> datetime:
    """MySQL NOW(), tagged UTC.

    Docker's MySQL runs with the system zone set to UTC, and DATETIME values
    have no zone of their own. The tag is what tells the browser this is an
    instant, not Hong Kong wall time. Without it a UTC+8 browser reads
    08:23 as 08:23 local and the hold looks eight hours overdue.
    """
    moment = db.scalar(select(func.now(6)))
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment


@router.get("/time")
def server_time(db: Session = Depends(get_db)) -> dict:
    moment = db_now(db)
    return {"server_time": moment.isoformat(timespec="milliseconds")}
