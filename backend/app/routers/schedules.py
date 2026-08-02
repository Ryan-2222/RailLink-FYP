from datetime import date, datetime, time

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.deps import get_current_user
from app.models import ACTIVE_TICKET_STATUSES, Route, Schedule, Ticket, Train, User, seat_labels
from app.schemas import ScheduleOut, SeatMapOut, SeatOut

router = APIRouter(prefix="/schedules", tags=["schedules"])


def _schedule_out(schedule: Schedule, remaining: int | None = None) -> ScheduleOut:
    return ScheduleOut(
        id=schedule.id,
        train_id=schedule.train_id,
        route_id=schedule.route_id,
        train_code=schedule.train.code,
        origin=schedule.route.origin,
        destination=schedule.route.destination,
        depart_at=schedule.depart_at,
        arrive_at=schedule.arrive_at,
        price=schedule.price,
        remaining_seats=remaining,
    )


def _taken_seats(db: Session, schedule_id: int) -> set[str]:
    rows = (
        db.query(Ticket.seat_no)
        .filter(
            Ticket.schedule_id == schedule_id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
        )
        .all()
    )
    return {row[0] for row in rows}


@router.get("/search", response_model=list[ScheduleOut])
def search(
    origin: str = Query(min_length=1),
    destination: str = Query(min_length=1),
    date: date = Query(),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> list[ScheduleOut]:
    start = datetime.combine(date, time.min)
    end = datetime.combine(date, time.max)
    rows = (
        db.query(Schedule)
        .join(Schedule.route)
        .join(Schedule.train)
        .options(joinedload(Schedule.route), joinedload(Schedule.train))
        .filter(
            Route.origin == origin.strip(),
            Route.destination == destination.strip(),
            Schedule.depart_at >= start,
            Schedule.depart_at <= end,
        )
        .order_by(Schedule.depart_at)
        .all()
    )
    out: list[ScheduleOut] = []
    for schedule in rows:
        taken = _taken_seats(db, schedule.id)
        remaining = max(schedule.train.capacity - len(taken), 0)
        out.append(_schedule_out(schedule, remaining))
    return out


@router.get("/{schedule_id}/seats", response_model=SeatMapOut)
def seat_map(
    schedule_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> SeatMapOut:
    schedule = (
        db.query(Schedule)
        .options(joinedload(Schedule.train))
        .filter(Schedule.id == schedule_id)
        .first()
    )
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    taken = _taken_seats(db, schedule.id)
    seats = [
        SeatOut(seat_no=label, taken=label in taken)
        for label in seat_labels(schedule.train.capacity)
    ]
    return SeatMapOut(
        schedule_id=schedule.id,
        train_code=schedule.train.code,
        capacity=schedule.train.capacity,
        seats=seats,
    )
