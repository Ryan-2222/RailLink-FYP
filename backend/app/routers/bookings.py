import secrets
from decimal import Decimal

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy.orm import Session, joinedload

from app.db import get_db
from app.deps import get_current_user
from app.idempotency import KEY_HEADER, run_once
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
from app.payments import CheckoutPayment, amount_cents, create_checkout, refund_payment, retrieve_payment
from app.schemas import BookingIn, BookingOut, CheckoutOut, ConfirmIn
from app.serializers import hold_expires_at, ticket_out

router = APIRouter(prefix="/bookings", tags=["bookings"])


def _ticket_options():
    return (
        joinedload(Ticket.schedule).joinedload(Schedule.train),
        joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
        joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
    )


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
        hold_expires_at=hold_expires_at(tickets),
    )


def _owned_group(db: Session, booking_ref: str, user: User) -> list[Ticket]:
    tickets = (
        db.query(Ticket)
        .options(*_ticket_options())
        .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user.id)
        .order_by(Ticket.id)
        .with_for_update()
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
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
) -> Response:
    # expire_reserved commits, so it must run before the idempotency claim,
    # which needs to be the transaction that the work then continues.
    expire_reserved(db)
    return run_once(
        db,
        user,
        idempotency_key,
        "POST",
        "/bookings",
        body.model_dump(),
        lambda: (status.HTTP_201_CREATED, _create(body, db, user).model_dump(mode="json")),
    )


def _create(body: BookingIn, db: Session, user: User) -> BookingOut:
    if len(body.seat_nos) != len(body.passenger_names):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "seat_nos and passenger_names must be the same length",
        )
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
    valid = set(seat_labels(schedule.train.capacity, schedule.train.business_rows))
    unknown = [s for s in wanted if s not in valid]
    if unknown:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown seats: {unknown}")

    # Bookings on one run take turns from here until commit. The overlap
    # check must run after this lock, or two requests can both see a seat free.
    db.query(Schedule.id).filter(Schedule.id == schedule.id).with_for_update().one()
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
    db.flush()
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
        .options(*_ticket_options())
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
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
) -> Response:
    expire_reserved(db)
    return run_once(
        db,
        user,
        idempotency_key,
        "POST",
        f"/bookings/{booking_ref}/pay-mock",
        {"booking_ref": booking_ref},
        lambda: (status.HTTP_200_OK, _pay(booking_ref, db, user).model_dump(mode="json")),
    )


def fulfill_checkout(db: Session, payment: CheckoutPayment) -> BookingOut:
    """Mark the booking paid from a Stripe session, or refund if the hold is gone."""
    if payment.payment_status != "paid":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Payment is not complete")
    if payment.currency != "hkd":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is not in HKD")
    user = db.get(User, payment.user_id)
    if user is None or not payment.booking_ref:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is not for a known booking")
    expire_reserved(db)
    tickets = _owned_group(db, payment.booking_ref, user)
    if amount_cents(tickets) != payment.amount_total:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The amount paid does not match this booking")
    if any(ticket.status == "cancelled" for ticket in tickets):
        if payment.payment_intent:
            refund_payment(payment.payment_intent)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The hold ended before payment finished, so the test charge was refunded.",
        )
    result = _pay(payment.booking_ref, db, user)
    db.commit()
    return result


@router.post("/{booking_ref}/checkout", response_model=CheckoutOut)
def checkout(
    booking_ref: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
) -> CheckoutOut:
    expire_reserved(db)
    tickets = _owned_group(db, booking_ref, user)
    if any(ticket.status == "cancelled" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Cannot pay a cancelled booking")
    if all(ticket.status == "paid" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This booking is already paid")
    if any(ticket.status != "reserved" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This booking cannot be paid")
    url = create_checkout(tickets, user, idempotency_key)
    db.rollback()
    return CheckoutOut(url=url)


@router.post("/{booking_ref}/confirm", response_model=BookingOut)
def confirm(
    booking_ref: str,
    body: ConfirmIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    payment = retrieve_payment(body.session_id)
    if payment.booking_ref != booking_ref or payment.user_id != user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is for a different booking")
    return fulfill_checkout(db, payment)


def _pay(booking_ref: str, db: Session, user: User) -> BookingOut:
    tickets = _owned_group(db, booking_ref, user)
    if any(t.status == "cancelled" for t in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Cannot pay a cancelled booking")
    if all(t.status == "paid" for t in tickets):
        return _group(tickets)
    for ticket in tickets:
        if ticket.status == "reserved":
            ticket.status = "paid"
    db.flush()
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
