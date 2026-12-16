"""GET /time from the database clock. The HTTP Date header is only accurate to one second."""

from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db

router = APIRouter(tags=["time"])


# Timetable columns contain Hong Kong wall times. The database clock and
# hold timestamps are UTC. The entire railway uses UTC+8 year round.
TIMETABLE_ZONE = timezone(timedelta(hours=8))


def departure_utc(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=TIMETABLE_ZONE)
    return moment.astimezone(timezone.utc).replace(tzinfo=None)


def db_now(db: Session) -> datetime:
    """MySQL NOW() tagged UTC, so a UTC+8 browser does not treat it as local time."""
    moment = db.scalar(select(func.now(6)))
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment


def database_today(db: Session) -> date:
    """The service date used by the timetable, seed and analytics."""
    return db_now(db).astimezone(TIMETABLE_ZONE).date()


@router.get("/time")
def server_time(db: Session = Depends(get_db)) -> dict:
    moment = db_now(db)
    return {"server_time": moment.isoformat(timespec="milliseconds")}
