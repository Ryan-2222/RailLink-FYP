"""GET /time from the database clock. The HTTP Date header is only accurate to one second."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db

router = APIRouter(tags=["time"])


def db_now(db: Session) -> datetime:
    """MySQL NOW() tagged UTC, so a UTC+8 browser does not treat it as local time."""
    moment = db.scalar(select(func.now(6)))
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment


@router.get("/time")
def server_time(db: Session = Depends(get_db)) -> dict:
    moment = db_now(db)
    return {"server_time": moment.isoformat(timespec="milliseconds")}
