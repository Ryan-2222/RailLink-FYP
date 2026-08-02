from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.deps import require_admin
from app.models import Route, Schedule, Ticket, Train, User
from app.schemas import (
    AdminTicketOut,
    RouteIn,
    RouteOut,
    ScheduleIn,
    ScheduleOut,
    TrainIn,
    TrainOut,
)

router = APIRouter(prefix="/admin", tags=["admin"])


def _schedule_out(schedule: Schedule) -> ScheduleOut:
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
    )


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
    train = Train(code=body.code.strip().upper(), capacity=body.capacity)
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
    train.code = code
    train.capacity = body.capacity
    db.commit()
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


@router.get("/routes", response_model=list[RouteOut])
def list_routes(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[Route]:
    return db.query(Route).order_by(Route.origin, Route.destination).all()


@router.post("/routes", response_model=RouteOut, status_code=status.HTTP_201_CREATED)
def create_route(
    body: RouteIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Route:
    origin, destination = body.origin.strip(), body.destination.strip()
    if origin.lower() == destination.lower():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Origin and destination must differ")
    existing = (
        db.query(Route)
        .filter(Route.origin == origin, Route.destination == destination)
        .first()
    )
    if existing:
        raise HTTPException(status.HTTP_409_CONFLICT, "Route already exists")
    route = Route(origin=origin, destination=destination)
    db.add(route)
    db.commit()
    db.refresh(route)
    return route


@router.put("/routes/{route_id}", response_model=RouteOut)
def update_route(
    route_id: int,
    body: RouteIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> Route:
    route = db.get(Route, route_id)
    if route is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Route not found")
    origin, destination = body.origin.strip(), body.destination.strip()
    if origin.lower() == destination.lower():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Origin and destination must differ")
    clash = (
        db.query(Route)
        .filter(
            Route.origin == origin,
            Route.destination == destination,
            Route.id != route_id,
        )
        .first()
    )
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "Route already exists")
    route.origin = origin
    route.destination = destination
    db.commit()
    db.refresh(route)
    return route


@router.delete("/routes/{route_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_route(
    route_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> None:
    route = db.get(Route, route_id)
    if route is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Route not found")
    if db.query(Schedule).filter(Schedule.route_id == route_id).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Route still has schedules")
    db.delete(route)
    db.commit()


@router.get("/schedules", response_model=list[ScheduleOut])
def list_schedules(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[ScheduleOut]:
    rows = (
        db.query(Schedule)
        .options(joinedload(Schedule.train), joinedload(Schedule.route))
        .order_by(Schedule.depart_at)
        .all()
    )
    return [_schedule_out(s) for s in rows]


@router.post("/schedules", response_model=ScheduleOut, status_code=status.HTTP_201_CREATED)
def create_schedule(
    body: ScheduleIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> ScheduleOut:
    if db.get(Train, body.train_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    if db.get(Route, body.route_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Route not found")
    if body.arrive_at <= body.depart_at:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "arrive_at must be after depart_at")
    schedule = Schedule(
        train_id=body.train_id,
        route_id=body.route_id,
        depart_at=body.depart_at.replace(tzinfo=None) if body.depart_at.tzinfo else body.depart_at,
        arrive_at=body.arrive_at.replace(tzinfo=None) if body.arrive_at.tzinfo else body.arrive_at,
        price=body.price,
    )
    db.add(schedule)
    db.commit()
    db.refresh(schedule)
    schedule = (
        db.query(Schedule)
        .options(joinedload(Schedule.train), joinedload(Schedule.route))
        .filter(Schedule.id == schedule.id)
        .one()
    )
    return _schedule_out(schedule)


@router.put("/schedules/{schedule_id}", response_model=ScheduleOut)
def update_schedule(
    schedule_id: int,
    body: ScheduleIn,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> ScheduleOut:
    schedule = db.get(Schedule, schedule_id)
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    if db.get(Train, body.train_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Train not found")
    if db.get(Route, body.route_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Route not found")
    if body.arrive_at <= body.depart_at:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "arrive_at must be after depart_at")
    schedule.train_id = body.train_id
    schedule.route_id = body.route_id
    schedule.depart_at = body.depart_at.replace(tzinfo=None) if body.depart_at.tzinfo else body.depart_at
    schedule.arrive_at = body.arrive_at.replace(tzinfo=None) if body.arrive_at.tzinfo else body.arrive_at
    schedule.price = body.price
    db.commit()
    schedule = (
        db.query(Schedule)
        .options(joinedload(Schedule.train), joinedload(Schedule.route))
        .filter(Schedule.id == schedule_id)
        .one()
    )
    return _schedule_out(schedule)


@router.delete("/schedules/{schedule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_schedule(
    schedule_id: int,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> None:
    schedule = db.get(Schedule, schedule_id)
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")
    if db.query(Ticket).filter(Ticket.schedule_id == schedule_id).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "Schedule still has tickets")
    db.delete(schedule)
    db.commit()


@router.get("/tickets", response_model=list[AdminTicketOut])
def list_tickets(
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> list[AdminTicketOut]:
    rows = (
        db.query(Ticket)
        .options(joinedload(Ticket.user))
        .order_by(Ticket.id.desc())
        .all()
    )
    return [
        AdminTicketOut(
            id=t.id,
            schedule_id=t.schedule_id,
            seat_no=t.seat_no,
            passenger_name=t.passenger_name,
            status=t.status,
            booking_ref=t.booking_ref,
            user_id=t.user_id,
            user_email=t.user.email,
            created_at=t.created_at,
        )
        for t in rows
    ]
