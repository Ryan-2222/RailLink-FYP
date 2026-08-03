from datetime import date as date_type

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, aliased, joinedload

from app.db import get_db
from app.deps import get_current_user
from app.models import (
    ACTIVE_TICKET_STATUSES,
    Schedule,
    ScheduleStop,
    Station,
    Ticket,
    User,
    seat_labels,
    segment_fare,
)
from app.schemas import ScheduleOut, SeatMapOut, SeatOut, SegmentOut
from app.serializers import schedule_out, schedule_path

router = APIRouter(prefix="/schedules", tags=["schedules"])


def _active_seat_count(db: Session, schedule_id: int) -> int:
    return (
        db.query(func.count(Ticket.id))
        .filter(
            Ticket.schedule_id == schedule_id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
        )
        .scalar()
        or 0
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


def _load_schedule(db: Session, schedule_id: int) -> Schedule:
    schedule = (
        db.query(Schedule)
        .options(
            joinedload(Schedule.train),
            joinedload(Schedule.stops).joinedload(ScheduleStop.station),
        )
        .filter(Schedule.id == schedule_id)
        .first()
    )
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    return schedule


@router.get("/search", response_model=list[SegmentOut])
def search(
    origin: str = Query(min_length=1),
    destination: str = Query(min_length=1),
    date: date_type = Query(),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> list[SegmentOut]:
    """Find runs that call at `origin` before `destination` on that date.

    A run counts as a match when the boarding stop comes earlier in the path
    than the alighting stop, so mid-route stations are bookable too.
    """
    board_stop = aliased(ScheduleStop)
    alight_stop = aliased(ScheduleStop)
    board_station = aliased(Station)
    alight_station = aliased(Station)

    origin_text = origin.strip()
    destination_text = destination.strip()

    rows = (
        db.query(Schedule, board_stop, alight_stop)
        .join(board_stop, board_stop.schedule_id == Schedule.id)
        .join(alight_stop, alight_stop.schedule_id == Schedule.id)
        .join(board_station, board_station.id == board_stop.station_id)
        .join(alight_station, alight_station.id == alight_stop.station_id)
        .options(
            joinedload(Schedule.train),
            joinedload(Schedule.stops).joinedload(ScheduleStop.station),
        )
        .filter(
            Schedule.service_date == date,
            board_stop.seq < alight_stop.seq,
            or_(board_station.name == origin_text, board_station.code == origin_text),
            or_(
                alight_station.name == destination_text,
                alight_station.code == destination_text,
            ),
        )
        .order_by(board_stop.depart_at)
        .all()
    )

    out: list[SegmentOut] = []
    for schedule, board, alight in rows:
        remaining = max(schedule.train.capacity - _active_seat_count(db, schedule.id), 0)
        out.append(
            SegmentOut(
                schedule_id=schedule.id,
                train_code=schedule.train.code,
                service_date=schedule.service_date,
                board_station_id=board.station_id,
                alight_station_id=alight.station_id,
                origin=board.station.name,
                destination=alight.station.name,
                depart_at=board.depart_at,
                arrive_at=alight.arrive_at,
                fare=segment_fare(board, alight),
                path=schedule_path(schedule),
                remaining_seats=remaining,
            )
        )
    return out


@router.get("/{schedule_id}", response_model=ScheduleOut)
def schedule_detail(
    schedule_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> ScheduleOut:
    return schedule_out(_load_schedule(db, schedule_id))


@router.get("/{schedule_id}/seats", response_model=SeatMapOut)
def seat_map(
    schedule_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> SeatMapOut:
    schedule = _load_schedule(db, schedule_id)
    # A seat is taken for the whole run. Per-segment availability (a seat free
    # on a leg nobody occupies) is the segment-inventory extension.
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
