import secrets

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.deps import get_current_user
from app.models import ACTIVE_TICKET_STATUSES, Schedule, Ticket, User, seat_labels
from app.schemas import BookingIn, BookingOut, TicketOut

router = APIRouter(prefix="/bookings", tags=["bookings"])


def _booking_ref() -> str:
    return "RL-" + secrets.token_hex(3).upper()


def _group(tickets: list[Ticket]) -> BookingOut:
    statuses = {t.status for t in tickets}
    status_value = tickets[0].status if len(statuses) == 1 else "mixed"
    return BookingOut(
        booking_ref=tickets[0].booking_ref,
        status=status_value,
        tickets=[TicketOut.model_validate(t) for t in tickets],
    )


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
    schedule = (
        db.query(Schedule)
        .options(joinedload(Schedule.train))
        .filter(Schedule.id == body.schedule_id)
        .first()
    )
    if schedule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")

    wanted = [s.strip().upper() for s in body.seat_nos]
    if len(set(wanted)) != len(wanted):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Duplicate seats in request")
    valid = set(seat_labels(schedule.train.capacity))
    unknown = [s for s in wanted if s not in valid]
    if unknown:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown seats: {unknown}")

    # Phase 1: naive check-then-insert (no row lock). Phase 2 will add a unique
    # constraint + transaction so two users cannot take the same seat.
    taken = {
        row[0]
        for row in db.query(Ticket.seat_no)
        .filter(
            Ticket.schedule_id == schedule.id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            Ticket.seat_no.in_(wanted),
        )
        .all()
    }
    if taken:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Seats already taken: {sorted(taken)}")

    ref = _booking_ref()
    tickets: list[Ticket] = []
    for seat_no, name in zip(wanted, body.passenger_names, strict=True):
        ticket = Ticket(
            user_id=user.id,
            schedule_id=schedule.id,
            seat_no=seat_no,
            passenger_name=name.strip() or "Passenger",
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
