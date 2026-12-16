from datetime import date as date_type, datetime, time, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session, joinedload

from app.audit import CHECKED_IN, record_booking_event, seats_phrase
from app.db import get_db
from app.deps import require_admin
from app.models import BookingEvent, Schedule, ScheduleStop, Station, Ticket, Train, User
from app.schemas import (
    AdminTicketOut,
    BookingEventOut,
    ScanIn,
    ScanOut,
    ScheduleIn,
    ScheduleOut,
    ScheduleStopIn,
    StationIn,
    StationOut,
    TrainIn,
    TrainOut,
)
from app.search_cache import invalidate_schedules
from app.serializers import schedule_out, ticket_out
from app.ticketsign import open_ticket_code

router = APIRouter(prefix="/admin", tags=["admin"])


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


def _validate_stops(db: Session, stops: list[ScheduleStopIn]) -> None:
    station_ids = [stop.station_id for stop in stops]
    if len(set(station_ids)) != len(station_ids):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "A station cannot appear twice in one run")
    found = {row[0] for row in db.query(Station.id).filter(Station.id.in_(station_ids)).all()}
    missing = [sid for sid in station_ids if sid not in found]
    if missing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown station ids: {missing}")

    if stops[0].depart_at is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "First stop needs depart_at")
    if stops[-1].arrive_at is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Last stop needs arrive_at")
    if Decimal(stops[0].fare_from_origin) != Decimal("0.00"):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "fare_from_origin of the first stop must be 0",
        )

    previous_time = stops[0].depart_at
    previous_fare = Decimal(stops[0].fare_from_origin)
    for stop in stops[1:]:
        for moment in (stop.arrive_at, stop.depart_at):
            if moment is None:
                continue
            if moment < previous_time:
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    "Stop times must not go backwards along the path",
                )
            previous_time = moment
        fare = Decimal(stop.fare_from_origin)
        if fare < previous_fare:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "fare_from_origin must not decrease along the path",
            )
        previous_fare = fare


def _apply_stops(schedule: Schedule, stops: list[ScheduleStopIn]) -> None:
    schedule.stops = [
        ScheduleStop(
            station_id=stop.station_id,
            seq=index,
            arrive_at=stop.arrive_at,
            depart_at=stop.depart_at,
            fare_from_origin=stop.fare_from_origin,
        )
        for index, stop in enumerate(stops)
    ]


@router.get("/stations", response_model=list[StationOut])
def list_stations(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[Station]:
    return db.query(Station).order_by(Station.name).all()


@router.post("/stations", response_model=StationOut, status_code=status.HTTP_201_CREATED)
def create_station(
    body: StationIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Station:
    code, name = body.code.strip().upper(), body.name.strip()
    clash = db.query(Station).filter((Station.code == code) | (Station.name == name)).first()
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "Station code or name already exists")
    station = Station(code=code, name=name)
    db.add(station)
    db.commit()
    db.refresh(station)
    return station


@router.put("/stations/{station_id}", response_model=StationOut)
def update_station(
    station_id: int,
    body: StationIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Station:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Station not found")
    code, name = body.code.strip().upper(), body.name.strip()
    clash = (
        db.query(Station)
        .filter(Station.id != station_id)
        .filter((Station.code == code) | (Station.name == name))
        .first()
    )
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "Station code or name already exists")
    station.code = code
    station.name = name
    db.commit()
    db.refresh(station)
    return station


@router.delete("/stations/{station_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_station(
    station_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> None:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Station not found")
    if db.query(ScheduleStop).filter(ScheduleStop.station_id == station_id).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Station is still used by a schedule")
    db.delete(station)
    db.commit()


@router.get("/trains", response_model=list[TrainOut])
def list_trains(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[Train]:
    return db.query(Train).order_by(Train.code).all()


@router.post("/trains", response_model=TrainOut, status_code=status.HTTP_201_CREATED)
def create_train(
    body: TrainIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Train:
    if db.query(Train).filter(Train.code == body.code.strip().upper()).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Train code already exists")
    train = Train(code=body.code.strip().upper(), capacity=body.capacity, business_rows=body.business_rows)
    db.add(train)
    db.commit()
    db.refresh(train)
    return train


@router.put("/trains/{train_id}", response_model=TrainOut)
def update_train(
    train_id: int,
    body: TrainIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Train:
    train = db.get(Train, train_id)
    if train is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    code = body.code.strip().upper()
    clash = db.query(Train).filter(Train.code == code, Train.id != train_id).first()
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "Train code already exists")
    # Serialize layout and code changes with holds on every affected run.
    schedule_ids = [
        sid for sid, in db.query(Schedule.id)
        .filter(Schedule.train_id == train_id)
        .order_by(Schedule.id)
        .with_for_update()
        .all()
    ]
    layout_changed = train.capacity != body.capacity or train.business_rows != body.business_rows
    has_tickets = (
        db.query(Ticket.id)
        .join(Schedule, Ticket.schedule_id == Schedule.id)
        .filter(Schedule.train_id == train_id)
        .first()
        is not None
    )
    if has_tickets and train.code != code:
        raise HTTPException(status.HTTP_409_CONFLICT, "Train code cannot change after tickets have been issued")
    if layout_changed and has_tickets:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Seat layout cannot change after tickets have been sold on this train",
        )
    train.code = code
    train.capacity = body.capacity
    train.business_rows = body.business_rows
    db.commit()
    invalidate_schedules(schedule_ids)
    db.refresh(train)
    return train


@router.delete("/trains/{train_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_train(
    train_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> None:
    train = db.get(Train, train_id)
    if train is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    if db.query(Schedule).filter(Schedule.train_id == train_id).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Train still has schedules")
    db.delete(train)
    db.commit()


@router.get("/schedules", response_model=list[ScheduleOut])
def list_schedules(
    service_date: date_type | None = Query(default=None),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[ScheduleOut]:
    query = db.query(Schedule).options(
        joinedload(Schedule.train),
        joinedload(Schedule.stops).joinedload(ScheduleStop.station),
    )
    if service_date is not None:
        query = query.filter(Schedule.service_date == service_date)
    rows = query.order_by(Schedule.service_date, Schedule.id).all()
    return [schedule_out(s) for s in rows]


@router.post("/schedules", response_model=ScheduleOut, status_code=status.HTTP_201_CREATED)
def create_schedule(
    body: ScheduleIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> ScheduleOut:
    if db.get(Train, body.train_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    clash = (
        db.query(Schedule)
        .filter(Schedule.train_id == body.train_id, Schedule.service_date == body.service_date)
        .first()
    )
    if clash:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "That train already runs on that date",
        )
    _validate_stops(db, body.stops)

    schedule = Schedule(train_id=body.train_id, service_date=body.service_date)
    _apply_stops(schedule, body.stops)
    db.add(schedule)
    db.commit()
    return schedule_out(_load_schedule(db, schedule.id))


@router.put("/schedules/{schedule_id}", response_model=ScheduleOut)
def update_schedule(
    schedule_id: int,
    body: ScheduleIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> ScheduleOut:
    schedule = db.get(Schedule, schedule_id, with_for_update=True)
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    if db.get(Train, body.train_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    if db.query(Ticket).filter(Ticket.schedule_id == schedule_id).first():
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Schedule already has tickets, so its stops cannot be changed",
        )
    clash = (
        db.query(Schedule)
        .filter(
            Schedule.train_id == body.train_id,
            Schedule.service_date == body.service_date,
            Schedule.id != schedule_id,
        )
        .first()
    )
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "That train already runs on that date")
    _validate_stops(db, body.stops)

    # Release the old (schedule, sequence) and (schedule, station) keys
    # before inserting replacements, still inside the same transaction.
    schedule.stops.clear()
    db.flush()
    schedule.train_id = body.train_id
    schedule.service_date = body.service_date
    _apply_stops(schedule, body.stops)
    db.commit()
    invalidate_schedules([schedule_id])
    return schedule_out(_load_schedule(db, schedule_id))


@router.delete("/schedules/{schedule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_schedule(
    schedule_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> None:
    schedule = db.get(Schedule, schedule_id, with_for_update=True)
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    if db.query(Ticket).filter(Ticket.schedule_id == schedule_id).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Schedule still has tickets")
    db.delete(schedule)
    db.commit()
    invalidate_schedules([schedule_id])


@router.get("/tickets", response_model=list[AdminTicketOut])
def list_tickets(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[AdminTicketOut]:
    rows = (
        db.query(Ticket)
        .options(
            joinedload(Ticket.user),
            joinedload(Ticket.schedule).joinedload(Schedule.train),
            joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
            joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
        )
        .order_by(Ticket.id.desc())
        .all()
    )
    return [
        AdminTicketOut(
            **ticket_out(t).model_dump(),
            user_id=t.user_id,
            user_email=t.user.email,
            created_at=t.created_at,
        )
        for t in rows
    ]


@router.get("/booking-events", response_model=list[BookingEventOut])
def list_booking_events(
    booking_ref: str | None = Query(default=None),
    on: date_type | None = Query(default=None, alias="date"),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[BookingEventOut]:
    """Oldest first. With no filter, only the latest 100 rows are returned."""
    query = db.query(BookingEvent).options(joinedload(BookingEvent.actor))
    ref = booking_ref.strip() if booking_ref else ""
    if ref:
        query = query.filter(BookingEvent.booking_ref == ref)
    if on is not None:
        start = datetime.combine(on, time.min)
        query = query.filter(
            BookingEvent.created_at >= start,
            BookingEvent.created_at < start + timedelta(days=1),
        )
    if ref or on is not None:
        rows = query.order_by(BookingEvent.id.asc()).all()
    else:
        rows = query.order_by(BookingEvent.id.desc()).limit(100).all()
        rows.reverse()
    return [_event_out(row) for row in rows]


def _event_out(row: BookingEvent) -> BookingEventOut:
    return BookingEventOut(
        id=row.id,
        booking_ref=row.booking_ref,
        event=row.event,
        detail=row.detail,
        actor_user_id=row.actor_user_id,
        actor_email=row.actor.email if row.actor is not None else None,
        created_at=row.created_at,
    )


@router.post("/tickets/{ticket_id}/check-in", response_model=AdminTicketOut)
def check_in_ticket(
    ticket_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> AdminTicketOut:
    ticket = (
        db.query(Ticket)
        .options(
            joinedload(Ticket.user),
            joinedload(Ticket.schedule).joinedload(Schedule.train),
            joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
            joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
        )
        .filter(Ticket.id == ticket_id)
        .with_for_update()
        .first()
    )
    if ticket is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ticket not found")
    if ticket.status == "used":
        return AdminTicketOut(
            **ticket_out(ticket).model_dump(),
            user_id=ticket.user_id,
            user_email=ticket.user.email,
            created_at=ticket.created_at,
        )
    if ticket.status != "paid":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only paid tickets can be checked in")

    ticket.status = "used"
    record_booking_event(
        db,
        booking_ref=ticket.booking_ref,
        event=CHECKED_IN,
        detail=f"Checked in {seats_phrase([ticket.seat_no])}",
        actor_user_id=admin.id,
    )
    db.commit()
    db.refresh(ticket)
    return _admin_ticket(ticket)


def _admin_ticket(ticket: Ticket) -> AdminTicketOut:
    return AdminTicketOut(
        **ticket_out(ticket).model_dump(),
        user_id=ticket.user_id,
        user_email=ticket.user.email,
        created_at=ticket.created_at,
    )


@router.post("/tickets/scan", response_model=ScanOut)
def scan_ticket(
    body: ScanIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> ScanOut:
    """Check the signature before looking the ticket up, then mark a genuine code used once."""
    booking_ref, ticket_id, train_code, service_date, seat_no = open_ticket_code(body.code)
    ticket = (
        db.query(Ticket)
        .options(
            joinedload(Ticket.user),
            joinedload(Ticket.schedule).joinedload(Schedule.train),
            joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
            joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
        )
        .filter(Ticket.id == ticket_id)
        .with_for_update()
        .first()
    )
    if ticket is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No ticket matches this code")

    same = (
        ticket.booking_ref == booking_ref
        and ticket.schedule.train.code == train_code
        and ticket.schedule.service_date.isoformat() == service_date
        and ticket.seat_no == seat_no
    )
    if not same:
        raise HTTPException(status.HTTP_409_CONFLICT, "This code does not match the ticket on record")
    if ticket.status == "used":
        return ScanOut(result="already_used", ticket=_admin_ticket(ticket))
    if ticket.status != "paid":
        raise HTTPException(status.HTTP_409_CONFLICT, "This ticket has not been paid")

    ticket.status = "used"
    record_booking_event(
        db,
        booking_ref=ticket.booking_ref,
        event=CHECKED_IN,
        detail=f"Checked in {seats_phrase([ticket.seat_no])}",
        actor_user_id=admin.id,
    )
    db.commit()
    db.refresh(ticket)
    return ScanOut(result="admitted", ticket=_admin_ticket(ticket))
