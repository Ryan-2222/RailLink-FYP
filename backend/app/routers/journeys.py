"""Search that returns direct trains and one-change itineraries."""

from datetime import date as date_type
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.inventory import expire_reserved, seats_sold_on_segment
from app.journeys import Call, Service, plan_journeys, visible_for_party
from app.models import Schedule, ScheduleStop, Station
from app.schemas import JourneyLegOut, JourneyOut
from app.serializers import schedule_path

router = APIRouter(prefix="/journeys", tags=["journeys"])


def _minutes(start: datetime | None, end: datetime | None) -> int:
    if start is None or end is None:
        return 0
    return int((end - start).total_seconds() // 60)


def _station(db: Session, text: str) -> Station | None:
    wanted = text.strip()
    return (
        db.query(Station)
        .filter(or_(Station.name == wanted, Station.code == wanted))
        .first()
    )


def _services(db: Session, day: date_type) -> list[Service]:
    rows = (
        db.query(Schedule)
        .options(
            joinedload(Schedule.train),
            joinedload(Schedule.stops).joinedload(ScheduleStop.station),
        )
        .filter(Schedule.service_date == day)
        .all()
    )
    # joinedload can repeat a schedule once per stop. Keep one of each.
    unique: dict[int, Schedule] = {}
    for schedule in rows:
        unique.setdefault(schedule.id, schedule)

    services: list[Service] = []
    for schedule in unique.values():
        calls = tuple(
            Call(
                station_id=stop.station_id,
                station_name=stop.station.name,
                seq=stop.seq,
                arrive_at=stop.arrive_at,
                depart_at=stop.depart_at,
                fare_from_origin=Decimal(stop.fare_from_origin),
            )
            for stop in sorted(schedule.stops, key=lambda stop: stop.seq)
        )
        services.append(
            Service(
                schedule_id=schedule.id,
                train_code=schedule.train.code,
                service_date=schedule.service_date,
                capacity=schedule.train.capacity,
                path=schedule_path(schedule),
                calls=calls,
            )
        )
    return services


@router.get("/search", response_model=list[JourneyOut])
def search_journeys(
    origin: str = Query(min_length=1),
    destination: str = Query(min_length=1),
    date: date_type = Query(),
    passengers: int | None = Query(default=None, ge=1, le=5),
    db: Session = Depends(get_db),
) -> list[JourneyOut]:
    expire_reserved(db)
    origin_station = _station(db, origin)
    destination_station = _station(db, destination)
    if origin_station is None or destination_station is None:
        return []

    planned = plan_journeys(_services(db, date), origin_station.id, destination_station.id)
    results: list[JourneyOut] = []
    for journey in planned:
        legs: list[JourneyLegOut] = []
        for ride in journey.rides:
            sold = seats_sold_on_segment(db, ride.service.schedule_id, ride.board.seq, ride.alight.seq)
            legs.append(
                JourneyLegOut(
                    schedule_id=ride.service.schedule_id,
                    train_code=ride.service.train_code,
                    service_date=ride.service.service_date,
                    board_station_id=ride.board.station_id,
                    alight_station_id=ride.alight.station_id,
                    origin=ride.board.station_name,
                    destination=ride.alight.station_name,
                    depart_at=ride.board.depart_at,
                    arrive_at=ride.alight.arrive_at,
                    fare=ride.fare,
                    path=ride.service.path,
                    remaining_seats=max(ride.service.capacity - sold, 0),
                )
            )
        wait = journey.wait
        results.append(
            JourneyOut(
                changes=journey.changes,
                service_date=legs[0].service_date,
                origin=legs[0].origin,
                destination=legs[-1].destination,
                depart_at=journey.depart_at,
                arrive_at=journey.arrive_at,
                duration_minutes=_minutes(journey.depart_at, journey.arrive_at),
                fare=sum((leg.fare for leg in legs), Decimal("0.00")),
                interchange=journey.interchange,
                wait_minutes=None if wait is None else int(wait.total_seconds() // 60),
                legs=legs,
            )
        )
    if passengers is None:
        return results
    # A fully sold-out journey stays, so the website can show Sold out.
    # A journey that still has seats, but fewer than the party, is left out.
    return [
        journey
        for journey in results
        if visible_for_party([leg.remaining_seats for leg in journey.legs], passengers)
    ]
