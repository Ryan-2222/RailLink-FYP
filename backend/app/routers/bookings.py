import json
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session, joinedload

from app.audit import CANCELLED, DUPLICATE_REFUNDED, HELD, PAID, record_booking_event, seats_phrase
from app.booking_queue import enqueue, load_job
from app.clock import db_now, departure_utc
from app.config import settings
from app.db import get_db
from app.deps import get_current_user
from app.idempotency import KEY_HEADER, has_record, run_once
from app.inventory import expire_reserved, overlaps_segment, taken_seats
from app.journeys import wait_ok
from app.models import (
    ACTIVE_TICKET_STATUSES,
    Booking,
    DuplicateRefund,
    Schedule,
    ScheduleStop,
    Ticket,
    User,
    seat_labels,
    segment_fare,
)
from app.notify import deliver_booking_email
from app.paid_hold import (
    StripeUnreadable,
    lookup_checkout,
    remember_session,
    search_sessions,
    session_ids_of,
    settle_paid_checkout,
)
from app.payments import (
    CheckoutPayment,
    StripeSearchFailed,
    amount_cents,
    create_checkout,
    refund_payment,
    retrieve_payment,
)
from app.redis_client import RedisDown
from app.refunds import to_cents
from app.schemas import BookingIn, BookingJobOut, BookingOut, CheckoutOut, ConfirmIn, QueueBookingOut
from app.search_cache import invalidate_schedules
from app.serializers import hold_expires_at, ticket_out
from app.waiting_room import release, require_admission

log = logging.getLogger(__name__)

router = APIRouter(prefix="/bookings", tags=["bookings"])


def _ticket_options():
    return (
        joinedload(Ticket.schedule).joinedload(Schedule.train),
        joinedload(Ticket.board_stop).joinedload(ScheduleStop.station),
        joinedload(Ticket.alight_stop).joinedload(ScheduleStop.station),
    )


def _booking_ref() -> str:
    return "RL-" + secrets.token_hex(3).upper()


def _as_utc_naive(moment: datetime) -> datetime:
    """MySQL DATETIME has no zone. This database clock is UTC."""
    if moment.tzinfo is None:
        return moment
    return moment.astimezone(timezone.utc).replace(tzinfo=None)


def _departure(tickets: list[Ticket]) -> datetime | None:
    moments: list[datetime] = []
    for ticket in tickets:
        depart = ticket.board_stop.depart_at
        if depart is None:
            return None
        moments.append(departure_utc(depart))
    return min(moments) if moments else None


def _preview(
    tickets: list[Ticket],
    booking: Booking | None,
    now: datetime,
) -> tuple[Decimal | None, int | None, str | None]:
    """The full fare a cancellation would refund, or a reason it cannot."""
    if any(ticket.status == "used" for ticket in tickets):
        return None, None, "Used tickets cannot be refunded"
    if not tickets or any(ticket.status != "paid" for ticket in tickets):
        return None, None, None
    if booking is None or not booking.payment_intent_id:
        return None, None, "This booking has no Stripe payment to refund"
    depart = _departure(tickets)
    if depart is None:
        return None, None, "This booking has no departure time"
    if depart <= now:
        return None, None, "This train has already departed"
    total = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
    return total, None, None


def _seat_words(seats: list[str]) -> str:
    """01A / 01A and 01B / 01A, 01B and 01C."""
    if len(seats) == 1:
        return seats[0]
    if len(seats) == 2:
        return f"{seats[0]} and {seats[1]}"
    return ", ".join(seats[:-1]) + " and " + seats[-1]


def seat_taken_error(seats: list[str], sold_out: bool) -> HTTPException:
    """409 with code seat_taken, so the website can tell this from other failures."""
    if sold_out:
        message = "This part of the journey is sold out. Please choose another train."
    elif len(seats) == 1:
        message = f"Seat {seats[0]} was just taken. Please choose another seat."
    else:
        message = f"Seats {_seat_words(seats)} were just taken. Please choose other seats."
    return HTTPException(
        status.HTTP_409_CONFLICT,
        detail={"code": "seat_taken", "message": message, "seats": seats},
    )


def _group(
    tickets: list[Ticket],
    booking: Booking | None,
    preview: tuple[Decimal | None, int | None, str | None] = (None, None, None),
) -> BookingOut:
    statuses = {t.status for t in tickets}
    status_value = tickets[0].status if len(statuses) == 1 else "mixed"
    amount, percent, reason = preview
    return BookingOut(
        booking_ref=tickets[0].booking_ref,
        status=status_value,
        total_fare=sum((Decimal(t.fare) for t in tickets), Decimal("0.00")),
        tickets=[ticket_out(t) for t in tickets],
        hold_expires_at=hold_expires_at(tickets),
        contact_email=None if booking is None else booking.contact_email,
        contact_phone=None if booking is None else booking.contact_phone,
        refund_amount=None if booking is None else booking.refund_amount,
        refund_id=None if booking is None else booking.refund_id,
        refund_available=amount,
        refund_percent=percent,
        refund_unavailable_reason=reason,
    )


def _with_preview(db: Session, tickets: list[Ticket], booking: Booking | None) -> BookingOut:
    now = _as_utc_naive(db_now(db))
    return _group(tickets, booking, _preview(tickets, booking, now))


def _load_booking(db: Session, booking_ref: str, user: User, *, lock: bool) -> Booking | None:
    query = db.query(Booking).filter(Booking.booking_ref == booking_ref, Booking.user_id == user.id)
    if lock:
        query = query.with_for_update()
    return query.one_or_none()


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


def _ref_from(response: Response) -> str | None:
    try:
        payload = json.loads(response.body)
    except (TypeError, ValueError):
        return None
    ref = payload.get("booking_ref") if isinstance(payload, dict) else None
    return ref if isinstance(ref, str) else None


def _send_hold_email(response: Response) -> None:
    # The booking is already committed. A mail failure must not undo it.
    if response.status_code != 201:
        return
    ref = _ref_from(response)
    if ref:
        deliver_booking_email(ref, "reserved")


def _open_for_booking(
    db: Session,
    user: User,
    admission_token: str | None,
    idempotency_key: str | None = None,
) -> None:
    # expire_reserved commits, so it must run before the idempotency claim,
    # which needs to be the transaction that the work then continues.
    expire_reserved(db)
    if has_record(db, user, idempotency_key):
        return
    require_admission(user.id, admission_token)


def _schedule_ids(body: BookingIn) -> list[int]:
    """Every train in the hold. A transfer stores them on the legs."""
    if body.legs:
        return [leg.schedule_id for leg in body.legs]
    if body.schedule_id is None:
        return []
    return [body.schedule_id]


def _remember_sale(response: Response, schedule_ids: list[int], user_id: int) -> Response:
    if response.status_code == 201 and response.headers.get("Idempotent-Replayed") != "true":
        invalidate_schedules(schedule_ids)
        release(user_id)
    return response


@router.post("", response_model=BookingOut, status_code=status.HTTP_201_CREATED)
def create_booking(
    body: BookingIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
    admission_token: str | None = Header(default=None, alias="X-Admission-Token"),
) -> Response:
    response = reserve_booking(body, db, user, idempotency_key, admission_token)
    _send_hold_email(response)
    return response


def reserve_booking(
    body: BookingIn, db: Session, user: User, idempotency_key: str | None, admission_token: str | None,
) -> Response:
    """Both chat and direct reservations consume admission only on a new sale."""
    user_id = user.id  # Reading the expired ORM object after commit would check out a new connection.
    _open_for_booking(db, user, admission_token, idempotency_key)
    response = run_once(
        db,
        user,
        idempotency_key,
        "POST",
        "/bookings",
        body.model_dump(mode="json", exclude_none=True),
        lambda: (status.HTTP_201_CREATED, _create(body, db, user).model_dump(mode="json")),
    )
    return _remember_sale(response, _schedule_ids(body), user_id)


@router.post("/queue", response_model=QueueBookingOut)
def queue_booking(
    body: BookingIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
    admission_token: str | None = Header(default=None, alias="X-Admission-Token"),
):
    """Park a flash-sale booking on the Redis queue. MySQL books it in the worker.

    If Redis is down, this books in MySQL immediately and says so with mode=sync.
    """
    if not settings.async_booking_enabled:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Queued booking is turned off")
    if idempotency_key is not None and (not idempotency_key.strip() or len(idempotency_key) > 64):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"{KEY_HEADER} must be 1 to 64 characters",
        )
    user_id = user.id
    _open_for_booking(db, user, admission_token, idempotency_key)
    payload = body.model_dump(mode="json", exclude_none=True)
    try:
        fields = enqueue(user_id, payload, idempotency_key)
    except RedisDown:
        response = run_once(
            db,
            user,
            idempotency_key,
            "POST",
            "/bookings",
            payload,
            lambda: (status.HTTP_201_CREATED, _create(body, db, user).model_dump(mode="json")),
        )
        _send_hold_email(response)
        _remember_sale(response, _schedule_ids(body), user_id)
        raw = response.body
        if not isinstance(raw, (bytes, str)):
            raw = bytes(raw)
        parsed = json.loads(raw)
        if response.status_code != 201:
            return JSONResponse(parsed, status_code=response.status_code)
        return JSONResponse(
            {
                "mode": "sync",
                "job_id": None,
                "status": "confirmed",
                "booking": parsed,
                "detail": None,
            },
            status_code=status.HTTP_201_CREATED,
        )
    return JSONResponse(
        {
            "mode": "queued",
            "job_id": fields["job_id"],
            "status": "queued",
            "booking": None,
            "detail": None,
        },
        status_code=status.HTTP_202_ACCEPTED,
    )


@router.get("/jobs/{job_id}", response_model=BookingJobOut)
def booking_job(
    job_id: str,
    user: User = Depends(get_current_user),
) -> BookingJobOut:
    try:
        job = load_job(job_id)
    except RedisDown:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "The booking queue is unavailable")
    if job is None or str(job.get("user_id")) != str(user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking job not found")
    raw_booking = job.get("booking") or ""
    http_status = job.get("http_status") or ""
    return BookingJobOut(
        job_id=job_id,
        status=job.get("status") or "queued",
        booking=json.loads(raw_booking) if raw_booking else None,
        detail=job.get("detail") or None,
        http_status=int(http_status) if http_status else None,
    )


@dataclass
class _Leg:
    schedule: Schedule
    board: ScheduleStop
    alight: ScheduleStop
    fare: Decimal
    seats: list[str]


def _leg_specs(body: BookingIn) -> list[tuple[int, int, int, list[str]]]:
    if body.legs:
        return [
            (
                leg.schedule_id,
                leg.board_station_id,
                leg.alight_station_id,
                [seat.strip().upper() for seat in leg.seat_nos],
            )
            for leg in body.legs
        ]
    if body.schedule_id is None or body.board_station_id is None or body.alight_station_id is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Choose a train")
    return [
        (
            body.schedule_id,
            body.board_station_id,
            body.alight_station_id,
            [seat.strip().upper() for seat in body.seat_nos],
        )
    ]


def _prepare_leg(db: Session, spec: tuple[int, int, int, list[str]], names: list[str]) -> _Leg:
    schedule_id, board_id, alight_id, seats = spec
    if len(seats) != len(names):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "seat_nos and passenger_names must be the same length",
        )
    if len(set(seats)) != len(seats):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Duplicate seats in request")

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

    stops = {stop.station_id: stop for stop in schedule.stops}
    board = stops.get(board_id)
    alight = stops.get(alight_id)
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
    valid = set(seat_labels(schedule.train.capacity, schedule.train.business_rows))
    unknown = [seat for seat in seats if seat not in valid]
    if unknown:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown seats: {unknown}")
    return _Leg(schedule, board, alight, segment_fare(board, alight), seats)


def _check_connection(first: _Leg, second: _Leg) -> None:
    if first.schedule.id == second.schedule.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Change to a different train")
    if first.schedule.service_date != second.schedule.service_date:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Both trains must run on the same day")
    if first.alight.station_id != second.board.station_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "The second train must leave from the station where the first one arrives",
        )
    if not wait_ok(first.alight.arrive_at, second.board.depart_at):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Allow between 15 minutes and 3 hours to change trains",
        )


def _lock_schedules(db: Session, schedule_ids: list[int]) -> None:
    # Lower schedule id first. Two bookings that share a train then queue,
    # instead of each holding the other's train and waiting forever.
    for schedule_id in sorted(set(schedule_ids)):
        if db.query(Schedule.id).filter(Schedule.id == schedule_id).with_for_update().first() is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Schedule not found")


def _boarding_closed(departure: datetime | None, db: Session) -> bool:
    return departure is None or departure <= _as_utc_naive(db_now(db))


def _require_boarding(departure: datetime | None, db: Session) -> None:
    if _boarding_closed(departure, db):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Boarding has closed for this train")


def _reject_if_taken(db: Session, leg: _Leg, mention_train: bool) -> None:
    # FOR UPDATE, in id order. A plain read can still see the seat free after another hold committed.
    taken = {
        row[0]
        for row in db.query(Ticket.seat_no)
        .filter(
            Ticket.schedule_id == leg.schedule.id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            Ticket.seat_no.in_(leg.seats),
            overlaps_segment(leg.board.seq, leg.alight.seq),
        )
        .order_by(Ticket.id)
        .with_for_update()
        .all()
    }
    if not taken:
        return
    occupied = taken_seats(db, leg.schedule.id, leg.board.seq, leg.alight.seq)
    valid = set(seat_labels(leg.schedule.train.capacity, leg.schedule.train.business_rows))
    error = seat_taken_error(sorted(taken), sold_out=valid <= occupied)
    if mention_train and isinstance(error.detail, dict):
        detail = dict(error.detail)
        detail["message"] = f"{detail['message']} ({leg.schedule.train.code})"
        raise HTTPException(status.HTTP_409_CONFLICT, detail=detail)
    raise error


def _create(body: BookingIn, db: Session, user: User) -> BookingOut:
    names = [name.strip() or "Passenger" for name in body.passenger_names]
    specs = _leg_specs(body)
    _lock_schedules(db, [spec[0] for spec in specs])
    legs = [_prepare_leg(db, spec, names) for spec in specs]
    if len(legs) == 2:
        _check_connection(legs[0], legs[1])

    # Check overlap after the locks. Nothing is inserted until every leg is free.
    for leg in legs:
        _require_boarding(departure_utc(leg.board.depart_at) if leg.board.depart_at else None, db)
        _reject_if_taken(db, leg, mention_train=len(legs) > 1)

    ref = _booking_ref()
    booking = Booking(
        booking_ref=ref,
        user_id=user.id,
        contact_email=body.contact_email,
        contact_phone=body.contact_phone,
    )
    db.add(booking)
    tickets: list[Ticket] = []
    for leg in legs:
        for seat_no, name in zip(leg.seats, names, strict=True):
            ticket = Ticket(
                user_id=user.id,
                schedule_id=leg.schedule.id,
                board_stop_id=leg.board.id,
                alight_stop_id=leg.alight.id,
                seat_no=seat_no,
                passenger_name=name,
                fare=leg.fare,
                status="reserved",
                booking_ref=ref,
            )
            db.add(ticket)
            tickets.append(ticket)
    db.flush()
    record_booking_event(
        db,
        booking_ref=ref,
        event=HELD,
        detail=f"Held {seats_phrase([ticket.seat_no for ticket in tickets])}",
        actor_user_id=user.id,
    )
    for ticket in tickets:
        db.refresh(ticket)
    return _group(tickets, booking)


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
    rows = db.query(Booking).filter(Booking.user_id == user.id).all()
    by_ref = {row.booking_ref: row for row in rows}
    now = _as_utc_naive(db_now(db))
    return [
        _group(group, by_ref.get(ref), _preview(group, by_ref.get(ref), now))
        for ref, group in grouped.items()
    ]


def _mock_enabled() -> bool:
    return settings.mock_payment_enabled and not settings.stripe_secret_key.strip()


@router.post("/{booking_ref}/pay-mock", response_model=BookingOut)
def pay_mock(
    booking_ref: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    idempotency_key: str | None = Header(default=None, alias=KEY_HEADER),
) -> Response:
    if not _mock_enabled():
        raise HTTPException(403, "Demo payment is disabled")
    expire_reserved(db)
    # A demo payment has no Stripe confirmation or paid email.
    return run_once(
        db,
        user,
        idempotency_key,
        "POST",
        f"/bookings/{booking_ref}/pay-mock",
        {"booking_ref": booking_ref},
        lambda: (status.HTTP_200_OK, _pay(booking_ref, db, user, mock=True).model_dump(mode="json")),
    )


def fulfill_checkout(db: Session, payment: CheckoutPayment) -> BookingOut:
    """Mark the booking paid from a Stripe session, or refund if the seats are already gone."""
    if payment.payment_status != "paid":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Payment is not complete")
    user = db.get(User, payment.user_id)
    if user is None or not payment.booking_ref:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is not for a known booking")
    # Do not let the unpaid-hold sweep cancel the booking this charge belongs to.
    expire_reserved(db, keep_refs=frozenset({payment.booking_ref}))
    tickets = _owned_group(db, payment.booking_ref, user)
    # Tickets first, then the booking row. Cancel locks in the same order.
    booking = _load_booking(db, payment.booking_ref, user, lock=True)
    if booking and booking.payment_intent_id and payment.payment_intent:
        if booking.payment_intent_id != payment.payment_intent:
            _release_unusable_charge(
                db, tickets, booking, payment, "The duplicate test charge for this booking was refunded.",
                duplicate=True,
            )
        if all(ticket.status == "cancelled" for ticket in tickets) and booking.refund_id:
            raise HTTPException(409, "This booking was cancelled and the test charge was refunded.")
    if payment.currency != "hkd" or amount_cents(tickets) != payment.amount_total:
        _release_unusable_charge(
            db,
            tickets,
            booking,
            payment,
            "The payment does not match this booking, so the test charge was refunded.",
        )
    if any(ticket.status == "cancelled" for ticket in tickets):
        _release_unusable_charge(
            db,
            tickets,
            booking,
            payment,
            "The hold ended before payment finished, so the test charge was refunded.",
        )
    if any(t.status == "reserved" for t in tickets) and _boarding_closed(_departure(tickets), db):
        _release_unusable_charge(
            db, tickets, booking, payment, "Boarding closed before payment completed. The test charge was refunded.",
        )
    if booking is not None and payment.payment_intent and not booking.payment_intent_id:
        booking.payment_intent_id = payment.payment_intent
    if booking is not None and payment.session_id:
        remember_session(booking, payment.session_id)
    result = _pay(payment.booking_ref, db, user)
    db.commit()
    if result.status == "paid":
        deliver_booking_email(payment.booking_ref, "paid")
    return result


def _release_unusable_charge(
    db: Session,
    tickets: list[Ticket],
    booking: Booking | None,
    payment: CheckoutPayment,
    message: str,
    *,
    duplicate: bool = False,
) -> None:
    """Refund a charge that will not become a ticket, and always raise."""
    if not payment.payment_intent:
        db.rollback()
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The charge could not be refunded, so the booking was left unchanged.",
        )
    if duplicate and db.get(DuplicateRefund, payment.payment_intent) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, message)
    try:
        refund_id = refund_payment(
            payment.payment_intent,
            idempotency_key=f"refund-hold-{payment.payment_intent}",
        )
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        log.exception("Refund failed for %s", payment.booking_ref)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The refund could not be issued. The booking was left unchanged.",
        ) from None
    if not refund_id:
        db.rollback()
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The refund could not be issued. The booking was left unchanged.",
        )
    if duplicate and booking is not None:
        db.add(DuplicateRefund(
            booking_id=booking.id, payment_intent_id=payment.payment_intent, refund_id=refund_id,
        ))
        record_booking_event(
            db, booking_ref=payment.booking_ref, event=DUPLICATE_REFUNDED,
            detail="Refunded an extra checkout charge", actor_user_id=None,
        )
        db.commit()
        raise HTTPException(status.HTTP_409_CONFLICT, message)
    recorded = False
    if booking is not None and payment.payment_intent and not booking.payment_intent_id:
        booking.payment_intent_id = payment.payment_intent
    if booking is not None and not booking.refund_id:
        booking.refund_id = refund_id
        if payment.amount_total > 0:
            booking.refund_amount = (Decimal(payment.amount_total) / Decimal(100)).quantize(Decimal("0.01"))
        else:
            booking.refund_amount = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
        recorded = True
    released = [ticket.seat_no for ticket in tickets if ticket.status == "reserved"]
    for ticket in tickets:
        if ticket.status == "reserved":
            ticket.status = "cancelled"
    if released:
        recorded = True
    if recorded:
        if released:
            detail = f"Refunded {seats_phrase(released)}"
        else:
            detail = "Refunded the Stripe charge after the hold was released"
        record_booking_event(
            db,
            booking_ref=payment.booking_ref,
            event=CANCELLED,
            detail=detail,
            actor_user_id=None if booking is None else booking.user_id,
        )
    schedule_ids = [ticket.schedule_id for ticket in tickets]
    db.commit()
    if released:
        invalidate_schedules(schedule_ids)
    raise HTTPException(status.HTTP_409_CONFLICT, message)


def _reload_owned(db: Session, booking_ref: str, user_id: int) -> list[Ticket]:
    tickets = (
        db.query(Ticket)
        .options(*_ticket_options())
        .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user_id)
        .order_by(Ticket.id)
        .all()
    )
    if not tickets:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")
    return tickets


def _stripe_unavailable() -> HTTPException:
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "Stripe could not be checked, so the booking was left unchanged.",
    )


@router.post("/{booking_ref}/checkout", response_model=CheckoutOut)
def checkout(
    booking_ref: str,
    return_base: str | None = None,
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
    user_id = user.id
    booking = _load_booking(db, booking_ref, user, lock=True)
    existing_ids = session_ids_of(booking)
    if _mock_enabled() and not existing_ids and booking is not None and not booking.payment_intent_id:
        _require_boarding(_departure(tickets), db)
        raise HTTPException(503, {
            "code": "mock_checkout_available",
            "message": "This demo server accepts test checkout without a card.",
        })
    # Stripe is slow. Do not hold the seat locks while it runs.
    db.rollback()

    if existing_ids:
        try:
            found = lookup_checkout(booking_ref, existing_ids)
        except StripeUnreadable:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "Stripe could not be checked, so a new checkout was not started.",
            ) from None
        if found.paid is not None:
            outcome = settle_paid_checkout(found.paid)
            if outcome == "paid":
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "This booking is already paid")
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "The hold ended before payment finished, so the test charge was refunded.",
            )

    tickets = _reload_owned(db, booking_ref, user_id)
    if any(ticket.status == "cancelled" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Cannot pay a cancelled booking")
    if all(ticket.status == "paid" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This booking is already paid")
    if any(ticket.status != "reserved" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This booking cannot be paid")
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "User not found")
    _require_boarding(_departure(tickets), db)
    started = create_checkout(tickets, user, idempotency_key, return_base)
    booking = _load_booking(db, booking_ref, user, lock=True)
    if booking is None:
        db.rollback()
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")
    remember_session(booking, started.session_id)
    db.commit()
    return CheckoutOut(url=started.url, session_id=started.session_id)


@router.post("/{booking_ref}/confirm", response_model=BookingOut)
def confirm(
    booking_ref: str,
    body: ConfirmIn | None = Body(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    """Attach a paid Checkout Session. The webhook secret is not read."""
    session_id = None if body is None else body.session_id
    if session_id:
        return _confirm_known_session(db, user, booking_ref, session_id)
    return _reconcile_booking(db, user, booking_ref)


@router.post("/{booking_ref}/reconcile", response_model=BookingOut)
def reconcile(
    booking_ref: str,
    body: ConfirmIn | None = Body(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    """Attach the paid Checkout Session for this booking. The body may be empty."""
    session_id = None if body is None else body.session_id
    if session_id:
        return _confirm_known_session(db, user, booking_ref, session_id)
    return _reconcile_booking(db, user, booking_ref)


def _confirm_known_session(db: Session, user: User, booking_ref: str, session_id: str) -> BookingOut:
    try:
        payment = retrieve_payment(session_id)
    except HTTPException:
        raise
    except Exception:
        raise _stripe_unavailable() from None
    if payment.booking_ref != booking_ref or payment.user_id != user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is for a different booking")
    booking = _load_booking(db, booking_ref, user, lock=True)
    if booking is None:
        db.rollback()
    else:
        remember_session(booking, session_id)
        db.commit()
    return fulfill_checkout(db, payment)


def _reconcile_booking(db: Session, user: User, booking_ref: str) -> BookingOut:
    tickets = _reload_owned(db, booking_ref, user.id)
    booking = _load_booking(db, booking_ref, user, lock=False)
    if all(ticket.status == "paid" for ticket in tickets):
        return _with_preview(db, tickets, booking)
    ids = session_ids_of(booking)
    created_at = booking.created_at if booking else min(t.created_at for t in tickets)
    created = int(created_at.replace(tzinfo=timezone.utc).timestamp())
    db.rollback()

    payment: CheckoutPayment | None = None
    stored_checked = False
    if ids:
        try:
            payment = lookup_checkout(booking_ref, ids).paid
            stored_checked = True
        except StripeUnreadable:
            raise _stripe_unavailable() from None
    if payment is None:
        try:
            extra = [session_id for session_id in search_sessions(booking_ref, created) if session_id not in ids]
        except StripeSearchFailed:
            if not stored_checked:
                raise _stripe_unavailable() from None
            # Retrieve already succeeded and none is paid. A failed search is not a Stripe outage.
            extra = []
        if extra:
            try:
                payment = lookup_checkout(booking_ref, extra).paid
            except StripeUnreadable:
                raise _stripe_unavailable() from None
            ids = [*ids, *extra]
    if payment is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Stripe has no succeeded payment for this booking yet",
        )
    if payment.user_id != user.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is for a different booking")
    booking = _load_booking(db, booking_ref, user, lock=True)
    if booking is not None:
        for session_id in ids:
            remember_session(booking, session_id)
        if payment.session_id:
            remember_session(booking, payment.session_id)
        db.commit()
    return fulfill_checkout(db, payment)


def _pay(booking_ref: str, db: Session, user: User, *, mock: bool = False) -> BookingOut:
    tickets = _owned_group(db, booking_ref, user)
    if any(t.status == "cancelled" for t in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Cannot pay a cancelled booking")
    pending = [ticket for ticket in tickets if ticket.status == "reserved"]
    if pending:
        if mock:
            booking = _load_booking(db, booking_ref, user, lock=True)
            if booking is None or session_ids_of(booking) or booking.payment_intent_id:
                raise HTTPException(409, "Check the existing Stripe payment before continuing")
            _require_boarding(_departure(tickets), db)
        for ticket in pending:
            ticket.status = "paid"
        record_booking_event(
            db,
            booking_ref=booking_ref,
            event=PAID,
            detail=f"Paid {seats_phrase([ticket.seat_no for ticket in pending])}",
            actor_user_id=user.id,
        )
        db.flush()
        for ticket in tickets:
            db.refresh(ticket)
    booking = _load_booking(db, booking_ref, user, lock=False)
    return _with_preview(db, tickets, booking)


def _release_paid(tickets: list[Ticket]) -> None:
    """Cancel the paid seats on this booking. A used ticket stays used."""
    for ticket in tickets:
        if ticket.status == "paid":
            ticket.status = "cancelled"


@router.post("/{booking_ref}/cancel", response_model=BookingOut)
def cancel(
    booking_ref: str,
    unpaid_only: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> BookingOut:
    """Release an unpaid hold. A paid booking before departure is refunded in full, unless unpaid_only is set."""
    # Same first step as booking and payment, so an expired hold is cancelled
    # before we decide there is nothing left to release.
    expire_reserved(db)
    if unpaid_only:
        # A phone hold timer uses this. It must not refund, and the message
        # is not the chat assistant's. A succeeded Checkout Session is marked
        # paid instead of being refunded.
        return _cancel_unpaid(
            booking_ref,
            db,
            user,
            allow_refund=False,
            paid_status=status.HTTP_409_CONFLICT,
            paid_detail="This booking is already paid",
            refund_captured=False,
        )
    return _cancel_unpaid(booking_ref, db, user)


def _cancel_unpaid(
    booking_ref: str,
    db: Session,
    user: User,
    *,
    allow_refund: bool = True,
    paid_status: int = status.HTTP_400_BAD_REQUEST,
    paid_detail: str = "Paid bookings cannot be cancelled in this chat. Refunds stay on the website.",
    refund_captured: bool = True,
) -> BookingOut:
    statuses = [
        row[0]
        for row in db.query(Ticket.status)
        .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user.id)
        .all()
    ]
    if not statuses:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")
    booking = _load_booking(db, booking_ref, user, lock=False)
    session_ids = session_ids_of(booking)
    reserved_hold = "reserved" in statuses and not any(item in ("paid", "used") for item in statuses)
    dropped_unrefunded = (
        booking is not None
        and not booking.refund_id
        and bool(session_ids)
        and all(item == "cancelled" for item in statuses)
    )
    # Ask Stripe before releasing a hold that started checkout. If Stripe cannot be read, the seats stay.
    if session_ids and (reserved_hold or dropped_unrefunded):
        db.rollback()
        try:
            found = lookup_checkout(booking_ref, session_ids)
        except StripeUnreadable:
            if not reserved_hold:
                found = None
            else:
                raise HTTPException(
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                    "Stripe could not be checked, so this hold was left in place.",
                ) from None
        if found is not None and found.paid is not None:
            if found.paid.user_id != user.id:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is for a different booking")
            if not refund_captured:
                # A phone hold timer must not refund a charge that already
                # succeeded. Mark the booking paid, or report that the seats
                # were already gone and the charge was refunded.
                outcome = settle_paid_checkout(found.paid)
                if outcome == "paid":
                    raise HTTPException(paid_status, paid_detail)
                raise HTTPException(
                    paid_status,
                    "The hold ended before payment finished, so the test charge was refunded.",
                )
            return _refund_captured(db, booking_ref, user, found.paid)

    schedule_ids = sorted(
        {
            row[0]
            for row in db.query(Ticket.schedule_id)
            .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user.id)
            .all()
        }
    )
    if not schedule_ids:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")

    # Lock the run first, then its tickets. Creating a booking locks in that
    # same order, so a passenger waiting on these seats blocks here and, once
    # this commit lands, sees them as free instead of still held.
    (
        db.query(Schedule.id)
        .filter(Schedule.id.in_(schedule_ids))
        .order_by(Schedule.id)
        .with_for_update()
        .all()
    )
    tickets = _owned_group(db, booking_ref, user)
    booking = _load_booking(db, booking_ref, user, lock=True)
    if any(ticket.status == "used" for ticket in tickets):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Used tickets cannot be refunded")
    if all(ticket.status == "cancelled" for ticket in tickets):
        # Already cancelled, including by the expiry pass above. Build the reply
        # first, then drop the locks so another passenger is not kept waiting.
        reply = _with_preview(db, tickets, booking)
        db.rollback()
        return reply
    schedule_ids = [ticket.schedule_id for ticket in tickets]
    if any(ticket.status == "paid" for ticket in tickets):
        # The website refunds here. Chat passes allow_refund=False so a paid
        # booking cannot be refunded from the assistant. A phone hold timer
        # does the same, with its own status and message.
        if not allow_refund:
            db.rollback()
            raise HTTPException(paid_status, paid_detail)
        result = _refund_paid(db, tickets, booking)
        invalidate_schedules(schedule_ids)
        return result
    pending = [ticket for ticket in tickets if ticket.status == "reserved"]
    for ticket in pending:
        ticket.status = "cancelled"
    if pending:
        record_booking_event(
            db,
            booking_ref=booking_ref,
            event=CANCELLED,
            detail=f"Passenger cancelled {seats_phrase([ticket.seat_no for ticket in pending])}",
            actor_user_id=user.id,
        )
    db.commit()
    if pending:
        invalidate_schedules(schedule_ids)
    for ticket in tickets:
        db.refresh(ticket)
    return _with_preview(db, tickets, booking)


def _refund_captured(db: Session, booking_ref: str, user: User, payment: CheckoutPayment) -> BookingOut:
    """Return a charge captured while these tickets were still only reserved."""
    schedule_ids = sorted(
        {
            row[0]
            for row in db.query(Ticket.schedule_id)
            .filter(Ticket.booking_ref == booking_ref, Ticket.user_id == user.id)
            .all()
        }
    )
    if not schedule_ids:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Booking not found")
    (
        db.query(Schedule.id)
        .filter(Schedule.id.in_(schedule_ids))
        .order_by(Schedule.id)
        .with_for_update()
        .all()
    )
    tickets = _owned_group(db, booking_ref, user)
    booking = _load_booking(db, booking_ref, user, lock=True)
    if any(ticket.status == "used" for ticket in tickets):
        db.rollback()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Used tickets cannot be refunded")
    if any(ticket.status == "paid" for ticket in tickets):
        result = _refund_paid(db, tickets, booking)
        invalidate_schedules([ticket.schedule_id for ticket in tickets])
        return result
    if booking is None or not payment.payment_intent:
        db.rollback()
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The charge could not be refunded, so the booking was left unchanged.",
        )
    released: list[str] = []
    if not booking.refund_id:
        try:
            refund_id = refund_payment(
                payment.payment_intent,
                idempotency_key=f"refund-hold-{payment.payment_intent}",
            )
        except HTTPException:
            db.rollback()
            raise
        except Exception:
            db.rollback()
            log.exception("Refund failed for %s", booking.booking_ref)
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY,
                "The refund could not be issued. The booking was left unchanged.",
            ) from None
        if not refund_id:
            db.rollback()
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY,
                "The refund could not be issued. The booking was left unchanged.",
            )
        if not booking.payment_intent_id:
            booking.payment_intent_id = payment.payment_intent
        booking.refund_id = refund_id
        booking.refund_amount = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
        released = [ticket.seat_no for ticket in tickets if ticket.status == "reserved"]
        for ticket in tickets:
            if ticket.status == "reserved":
                ticket.status = "cancelled"
        record_booking_event(
            db,
            booking_ref=booking_ref,
            event=CANCELLED,
            detail=(
                f"Refunded {seats_phrase(released)}"
                if released
                else "Refunded the Stripe charge after the hold was released"
            ),
            actor_user_id=user.id,
        )
        db.commit()
        if released:
            invalidate_schedules([ticket.schedule_id for ticket in tickets])
    else:
        pending = [ticket for ticket in tickets if ticket.status == "reserved"]
        for ticket in pending:
            ticket.status = "cancelled"
        if pending:
            record_booking_event(
                db,
                booking_ref=booking_ref,
                event=CANCELLED,
                detail=f"Passenger cancelled {seats_phrase([ticket.seat_no for ticket in pending])}",
                actor_user_id=user.id,
            )
            db.commit()
            invalidate_schedules([ticket.schedule_id for ticket in tickets])
        else:
            db.rollback()
    for ticket in tickets:
        db.refresh(ticket)
    db.refresh(booking)
    return _with_preview(db, tickets, booking)


def _refund_paid(db: Session, tickets: list[Ticket], booking: Booking | None) -> BookingOut:
    now = _as_utc_naive(db_now(db))
    amount, _percent, reason = _preview(tickets, booking, now)
    if amount is None or booking is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, reason or "This booking cannot be refunded")
    # Only a cancelled ticket proves the original was refunded. Older paid
    # bookings can have a refund id from a duplicate checkout.
    try:
        refund_id = refund_payment(
            booking.payment_intent_id or "",
            amount_cents=to_cents(amount),
            idempotency_key=f"refund-{booking.booking_ref}",
        )
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        log.exception("Refund failed for %s", booking.booking_ref)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The refund could not be issued. The booking is still paid.",
        ) from None
    if not refund_id:
        db.rollback()
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            "The refund could not be issued. The booking is still paid.",
        )
    booking.refund_id = refund_id
    booking.refund_amount = amount
    released = [ticket.seat_no for ticket in tickets if ticket.status == "paid"]
    _release_paid(tickets)
    if released:
        record_booking_event(
            db,
            booking_ref=booking.booking_ref,
            event=CANCELLED,
            detail=f"Refunded {seats_phrase(released)}",
            actor_user_id=booking.user_id,
        )
    db.commit()
    for ticket in tickets:
        db.refresh(ticket)
    db.refresh(booking)
    return _with_preview(db, tickets, booking)
