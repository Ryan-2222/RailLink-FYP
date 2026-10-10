import secrets
from datetime import timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.db import get_db
from app.deps import get_current_user
from app.inventory import expire_reserved, overlaps_segment
from app.models import (
    ACTIVE_TICKET_STATUSES,
    Schedule,
    ScheduleStop,
    Ticket,
    User,
    seat_labels,
    segment_fare,
)
from app.schemas import BookingIn, BookingOut
from app.serializers import ticket_out

router = APIRouter(prefix="/bookings", tags=["bookings"])


def _booking_ref() -> str:
    return "RL-" + secrets.token_hex(3).upper()


def _group(tickets: list[Ticket]) -> BookingOut:
    statuses = {t.status for t in tickets}
    status_value = tickets[0].status if len(statuses) == 1 else "mixed"
    return BookingOut(
        booking_ref=tickets[0].booking_ref,
        status=status_value,
        total_fare=sum((Decimal(t.fare) for t in tickets), Decimal("0.00")),
        tickets=[ticket_out(t) for t in tickets],
        hold_expires_at=_hold_expires(tickets),
    )


def _hold_expires(tickets: list[Ticket]):
    if any(ticket.status != "reserved" for ticket in tickets):
        return None
    created = min(ticket.created_at for ticket in tickets)
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return created + timedelta(minutes=settings.hold_minutes)


def _owned_group(db: Session, booking_ref: str, user: User) -> list[Ticket]:
    tickets = (
        db.query(Ticket)
        .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user.id)
        .order_by(Ticket.id)
        .all()
    )
    if not tickets:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")
    return tickets


@router.post("", response_model=BookingOut, status_code=status.HTTP_201_CREATED)
def create_booking(
    body: BookingIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    if len(body.seat_nos) != len(body.passenger_names):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "seat_nos and passenger_names must be the same length",
        )
    expire_reserved(db)
    schedule = (
        db.query(Schedule)
        .options(
            joinedload(Schedule.train),
            joinedload(Schedule.stops).joinedload(ScheduleStop.station),
        )
        .filter(Schedule.id == body.schedule_id)
        .first()
    )
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")

    stops = {stop.station_id: stop for stop in schedule.stops}
    board = stops.get(body.board_station_id)
    alight = stops.get(body.alight_station_id)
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
    fare = segment_fare(board, alight)

    wanted = [s.strip().upper() for s in body.seat_nos]
    if len(set(wanted)) != len(wanted):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Duplicate seats in request")
    valid = set(seat_labels(schedule.train.capacity))
    unknown = [s for s in wanted if s not in valid]
    if unknown:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown seats: {unknown}")

    # Phase 1: naive check-then-insert (no row lock). Phase 2 will add a
    # transaction so two users cannot take the same seat at the same moment.
    taken = {
        row[0]
        for row in db.query(Ticket.seat_no)
        .filter(
            Ticket.schedule_id == schedule.id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            Ticket.seat_no.in_(wanted),
            overlaps_segment(board.seq, alight.seq),
        )
        .all()
    }
    if taken:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Seats already taken on this part of the journey: {sorted(taken)}",
        )

    ref = _booking_ref()
    tickets: list[Ticket] = []
    for seat_no, name in zip(wanted, body.passenger_names, strict=True):
        ticket = Ticket(
            user_id=user.id,
            schedule_id=schedule.id,
            board_stop_id=board.id,
            alight_stop_id=alight.id,
            seat_no=seat_no,
            passenger_name=name.strip() or "Passenger",
            fare=fare,
            status="reserved",
            booking_ref=ref,
        )
        db.add(ticket)
        tickets.append(ticket)
    db.commit()
    for ticket in tickets:
        db.refresh(ticket)
    return _group(tickets)


@router.get("", response_model=list[BookingOut])
def list_bookings(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[BookingOut]:
    expire_reserved(db)
    tickets = (
        db.query(Ticket)
        .filter(Ticket.user_id == user.id)
        .order_by(Ticket.id.desc())
        .all()
    )
    grouped: dict[str, list[Ticket]] = {}
    for ticket in tickets:
        grouped.setdefault(ticket.booking_ref, []).append(ticket)
    return [_group(group) for group in grouped.values()]


@router.post("/{booking_ref}/pay-mock", response_model=BookingOut)
def pay_mock(
    booking_ref: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    expire_reserved(db)
    tickets = _owned_group(db, booking_ref, user)
    if any(t.status == "cancelled" for t in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Cannot pay a cancelled booking")
    if all(t.status == "paid" for t in tickets):
        return _group(tickets)
    for ticket in tickets:
        if ticket.status == "reserved":
            ticket.status = "paid"
    db.commit()
    for ticket in tickets:
        db.refresh(ticket)
    return _group(tickets)


@router.post("/{booking_ref}/cancel", response_model=BookingOut)
def cancel(
    booking_ref: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    tickets = _owned_group(db, booking_ref, user)
    if any(t.status == "paid" for t in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Paid bookings cannot be cancelled in Phase 1")
    if all(t.status == "cancelled" for t in tickets):
        return _group(tickets)
    for ticket in tickets:
        if ticket.status == "reserved":
            ticket.status = "cancelled"
    db.commit()
    for ticket in tickets:
        db.refresh(ticket)
    return _group(tickets)
