from datetime import date as date_type

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, aliased, joinedload

from app.db import get_db
from app.deps import get_current_user
from app.inventory import expire_reserved, seats_sold_on_segment, taken_seats
from app.journeys import visible_for_party
from app import search_cache
from app.models import (
    Schedule,
    ScheduleStop,
    Station,
    User,
    seat_plan,
    segment_fare,
)
from app.schemas import ScheduleOut, SeatMapOut, SeatOut, SegmentOut
from app.serializers import schedule_out, schedule_path

router = APIRouter(prefix="/schedules", tags=["schedules"])

# The booking form stops at five passengers, so search does too.
MAX_PARTY = 5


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


def _matching_runs(db: Session, origin_text: str, destination_text: str, day: date_type):
    board_stop = aliased(ScheduleStop)
    alight_stop = aliased(ScheduleStop)
    board_station = aliased(Station)
    alight_station = aliased(Station)
    return (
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
            Schedule.service_date == day,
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


def _listed_segments(
    db: Session,
    origin_text: str,
    destination_text: str,
    day: date_type,
    passengers: int | None,
) -> tuple[list[SegmentOut], dict[int, int] | None]:
    rows = _matching_runs(db, origin_text, destination_text, day)
    # Read the seat versions before counting, then refuse to cache the page
    # if a booking changes one of them while we count.
    versions = search_cache.read_versions([schedule.id for schedule, _, _ in rows])
    out: list[SegmentOut] = []
    for schedule, board, alight in rows:
        sold = seats_sold_on_segment(db, schedule.id, board.seq, alight.seq)
        remaining = max(schedule.train.capacity - sold, 0)
        # Hide a run that still has seats, but not enough for the party.
        # A sold-out run stays in the list. Omit the parameter and every run
        # stays, as before.
        if passengers is not None and not visible_for_party([remaining], passengers):
            continue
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
    return out, versions


def segments_between(
    db: Session,
    origin: str,
    destination: str,
    day: date_type,
    passengers: int | None = None,
) -> list[SegmentOut]:
    """Trains between two stations for a caller that already holds a session.

    Chat uses this. The HTTP handler below is a FastAPI route: its fourth
    parameter is the party size, and the session is injected with Depends.
    Calling that route as search(origin, destination, date, db) binds the
    session to passengers and then asks the Depends object for the clock.
    """
    expire_reserved(db)
    segments, _versions = _listed_segments(db, origin.strip(), destination.strip(), day, passengers)
    return segments


@router.get("/search", response_model=list[SegmentOut])
def search(
    origin: str = Query(min_length=1),
    destination: str = Query(min_length=1),
    date: date_type = Query(),
    passengers: int | None = Query(default=None, ge=1, le=MAX_PARTY),
    db: Session = Depends(get_db),
):
    expire_reserved(db)
    origin_text = origin.strip()
    destination_text = destination.strip()
    day = date.isoformat()
    # Party size changes which runs are shown, so it is part of the cache key.
    cache_origin = origin_text if passengers is None else f"{origin_text}\n{passengers}"
    state, cached = search_cache.read(cache_origin, destination_text, day)
    if state == "hit":
        return JSONResponse(cached, headers={"X-Search-Cache": "hit"})

    segments, versions = _listed_segments(db, origin_text, destination_text, date, passengers)
    payload = [segment.model_dump(mode="json") for segment in segments]
    header = search_cache.store(cache_origin, destination_text, day, payload, versions)
    return JSONResponse(payload, headers={"X-Search-Cache": header})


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
    board_station_id: int | None = Query(default=None),
    alight_station_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
    _: User = Depends(get_current_user),
) -> SeatMapOut:
    expire_reserved(db)
    schedule = _load_schedule(db, schedule_id)
    board_seq = alight_seq = None
    if board_station_id is not None or alight_station_id is not None:
        stops = {stop.station_id: stop for stop in schedule.stops}
        board = stops.get(board_station_id)
        alight = stops.get(alight_station_id)
        if board is None or alight is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "This train does not call at the requested station",
            )
        if board.seq >= alight.seq:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Boarding station must come before the alighting station",
            )
        board_seq, alight_seq = board.seq, alight.seq

    taken = taken_seats(db, schedule.id, board_seq, alight_seq)
    seats = [
        SeatOut(seat_no=label, taken=label in taken, seat_class=seat_class)
        for label, seat_class in seat_plan(schedule.train.capacity, schedule.train.business_rows)
    ]
    return SeatMapOut(
        schedule_id=schedule.id,
        train_code=schedule.train.code,
        capacity=schedule.train.capacity,
        seats=seats,
    )
