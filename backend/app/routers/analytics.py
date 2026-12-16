from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.analytics import build_analytics
from app.clock import database_today
from app.db import get_db
from app.deps import require_admin
from app.models import User
from app.schemas import AnalyticsOut

router = APIRouter(prefix="/admin", tags=["admin"])

# A year of one row per day is enough for the chart and cheap to aggregate.
MAX_DAYS = 366


@router.get("/analytics", response_model=AnalyticsOut)
def get_analytics(
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> AnalyticsOut:
    """Sales between two service dates. Raises 400 when the window is reversed or longer than MAX_DAYS."""
    start, end = _window(db, from_date, to_date)
    if start > end:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "from_date must be on or before to_date")
    if (end - start).days + 1 > MAX_DAYS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Date range cannot be longer than {MAX_DAYS} days",
        )
    return build_analytics(db, start, end)


def _window(db: Session, from_date: date | None, to_date: date | None) -> tuple[date, date]:
    if from_date is not None and to_date is not None:
        return from_date, to_date
    if from_date is None and to_date is None:
        start = database_today(db)
        return start, start + timedelta(days=6)
    if from_date is None:
        end = to_date or database_today(db)
        return end - timedelta(days=6), end
    return from_date, from_date + timedelta(days=6)
