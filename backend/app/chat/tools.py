"""Tools the assistant may call. Each one checks its arguments, then either
reads through the existing schedule and account code or stores a confirmation
card. Nothing in this file inserts a ticket or talks to Stripe.
"""

import json
import re
from datetime import date, datetime
from decimal import Decimal

from fastapi import HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.orm import Session

from app.chat.pending import PendingAction, pending_store
from app.config import settings
from app.idempotency import run_once
from app.inventory import expire_reserved
from app.models import Station, User, segment_fare
from app.routers.bookings import _create, _owned_group, checkout
from app.routers.me import list_passengers
from app.routers.schedules import _load_schedule, seat_map, segments_between
from app.schemas import BookingIn, ChatCardOut

# What a passenger might type, mapped to the station code. The name we show
# is always the one stored on the station row (XiJiuLong, Futian, …).
_CODES = {
    "hkw": "HKW",
    "xijiulong": "HKW",
    "xianggangxijiulong": "HKW",
    "west kowloon": "HKW",
    "hong kong west kowloon": "HKW",
    "西九龍": "HKW",
    "西九龙": "HKW",
    "香港西九龍": "HKW",
    "香港西九龙": "HKW",
    "西九": "HKW",
    "ftn": "FTN",
    "futian": "FTN",
    "福田": "FTN",
    "szn": "SZN",
    "shenzhenbei": "SZN",
    "shenzhen north": "SZN",
    "深圳北": "SZN",
    "hmn": "HMN",
    "humen": "HMN",
    "虎門": "HMN",
    "虎门": "HMN",
    "gzs": "GZS",
    "guangzhounan": "GZS",
    "guangzhou south": "GZS",
    "廣州南": "GZS",
    "广州南": "GZS",
}


class SearchArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    origin: str = Field(min_length=1, max_length=64)
    destination: str = Field(min_length=1, max_length=64)
    date: str = Field(min_length=10, max_length=10)


class SeatArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schedule_id: int = Field(gt=0)
    board_station_id: int = Field(gt=0)
    alight_station_id: int = Field(gt=0)


class PassengerArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HoldArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schedule_id: int = Field(gt=0)
    board_station_id: int = Field(gt=0)
    alight_station_id: int = Field(gt=0)
    seat_nos: list[str] = Field(min_length=1, max_length=5)
    passenger_names: list[str] = Field(min_length=1, max_length=5)


class CheckoutArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    booking_ref: str = Field(min_length=1, max_length=32)


def _detail(error: HTTPException) -> str:
    if isinstance(error.detail, str):
        return error.detail
    return str(error.detail)


def _clock(value: datetime | None) -> str:
    return value.strftime("%H:%M") if value else "--:--"


def _seat_label(raw: str) -> str:
    text = raw.strip().upper().replace(" ", "")
    match = re.fullmatch(r"(\d{1,2})([A-Z])", text)
    if match:
        return f"{int(match.group(1)):02d}{match.group(2)}"
    return text


def resolve_station(db: Session, text: str) -> Station | None:
    raw = " ".join(text.strip().split())
    code = _CODES.get(raw.casefold()) or _CODES.get(raw)
    stations = db.query(Station).order_by(Station.name).all()
    if code:
        for station in stations:
            if station.code == code:
                return station
    needle = raw.casefold()
    exact = [s for s in stations if s.code.casefold() == needle or s.name.casefold() == needle]
    if len(exact) == 1:
        return exact[0]
    partial = [s for s in stations if needle and (needle in s.name.casefold() or needle in s.code.casefold())]
    if len(partial) == 1:
        return partial[0]
    return None


def _station_names(db: Session) -> list[str]:
    return [station.name for station in db.query(Station).order_by(Station.name).all()]


def search_trains(db: Session, args: SearchArgs) -> dict:
    try:
        travel_on = date.fromisoformat(args.date)
    except ValueError:
        return {"error": "The date must look like 2026-10-21"}
    origin = resolve_station(db, args.origin)
    destination = resolve_station(db, args.destination)
    if origin is None or destination is None:
        return {"error": "Unknown station. Use one of the listed names.", "stations": _station_names(db)}
    if origin.id == destination.id:
        return {"error": "Origin and destination are the same station"}
    rows = segments_between(db, origin.name, destination.name, travel_on)
    trains = []
    for row in rows:
        trains.append(
            {
                "schedule_id": row.schedule_id,
                "train_code": row.train_code,
                "date": row.service_date.isoformat(),
                "board_station_id": row.board_station_id,
                "alight_station_id": row.alight_station_id,
                "origin": row.origin,
                "destination": row.destination,
                "depart_at": row.depart_at.isoformat(timespec="minutes") if row.depart_at else None,
                "arrive_at": row.arrive_at.isoformat(timespec="minutes") if row.arrive_at else None,
                "fare": f"{row.fare:.2f}",
                "remaining_seats": row.remaining_seats,
            }
        )
    return {
        "origin": origin.name,
        "destination": destination.name,
        "date": travel_on.isoformat(),
        "trains": trains,
    }


def list_seats(db: Session, user: User, args: SeatArgs) -> dict:
    try:
        seatmap = seat_map(args.schedule_id, args.board_station_id, args.alight_station_id, db, user)
    except HTTPException as error:
        return {"error": _detail(error)}
    free = [
        {"seat_no": seat.seat_no, "seat_class": seat.seat_class}
        for seat in seatmap.seats
        if not seat.taken
    ]
    return {
        "schedule_id": seatmap.schedule_id,
        "train_code": seatmap.train_code,
        "free_seats": free,
        "taken_count": sum(1 for seat in seatmap.seats if seat.taken),
    }


def saved_passengers(db: Session, user: User) -> dict:
    rows = list_passengers(db, user)
    return {"passengers": [{"id": row.id, "name": row.name} for row in rows]}


def _hold_lines(schedule, board, alight, pairs: list[tuple[str, str]], total: Decimal, locale: str) -> list[str]:
    when = (
        f"{schedule.train.code} · {schedule.service_date.isoformat()}"
        f" · {_clock(board.depart_at)}–{_clock(alight.arrive_at)}"
    )
    route = f"{board.station.name} → {alight.station.name}"
    if locale == "zh":
        who = [f"{name} · 座位 {seat}" for seat, name in pairs]
        note = f"尚未鎖定 · 確認後保留約 {settings.hold_minutes} 分鐘"
    else:
        who = [f"{name} · seat {seat}" for seat, name in pairs]
        note = f"Not held yet · about {settings.hold_minutes} minutes after you confirm"
    return [when, route, *who, f"HK${total:.2f} · {note}"]


def prepare_hold(db: Session, user: User, args: HoldArgs, locale: str) -> dict:
    if len(args.seat_nos) != len(args.passenger_names):
        return {"error": "Each seat needs one passenger name"}
    saved = {row.name.casefold(): row.name for row in list_passengers(db, user)}
    names: list[str] = []
    for raw in args.passenger_names:
        found = saved.get(raw.strip().casefold())
        if found is None:
            return {
                "error": f"{raw.strip()} is not a saved passenger on this account.",
                "saved_passengers": list(saved.values()),
            }
        names.append(found)

    seats = list_seats(
        db,
        user,
        SeatArgs(
            schedule_id=args.schedule_id,
            board_station_id=args.board_station_id,
            alight_station_id=args.alight_station_id,
        ),
    )
    if seats.get("error"):
        return seats
    free = {seat["seat_no"] for seat in seats["free_seats"]}
    wanted = [_seat_label(seat) for seat in args.seat_nos]
    if len(set(wanted)) != len(wanted):
        return {"error": "The same seat was chosen twice"}
    missing = [seat for seat in wanted if seat not in free]
    if missing:
        return {"error": f"These seats are not free: {missing}", "free_seats": seats["free_seats"]}

    try:
        schedule = _load_schedule(db, args.schedule_id)
    except HTTPException as error:
        return {"error": _detail(error)}
    stops = {stop.station_id: stop for stop in schedule.stops}
    board = stops.get(args.board_station_id)
    alight = stops.get(args.alight_station_id)
    if board is None or alight is None or board.seq >= alight.seq:
        return {"error": "That train does not run between those stations"}

    fare = segment_fare(board, alight)
    total = fare * len(wanted)
    lines = _hold_lines(schedule, board, alight, list(zip(wanted, names, strict=True)), total, locale)
    payload = {
        "schedule_id": args.schedule_id,
        "board_station_id": args.board_station_id,
        "alight_station_id": args.alight_station_id,
        "seat_nos": wanted,
        "passenger_names": names,
    }
    # Checked again, under the schedule lock, when the passenger confirms.
    BookingIn.model_validate(payload)
    action = pending_store.stage(user.id, "hold", payload, lines, locale)
    return {
        "status": "awaiting_confirmation",
        "action_id": action.action_id,
        "summary": lines,
        "message": "Seats are not held yet. Ask the passenger to confirm this hold.",
    }


def _checkout_lines(tickets, locale: str) -> tuple[str, list[str]]:
    first = tickets[0]
    total = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
    names = ", ".join(ticket.passenger_name for ticket in tickets)
    route = f"{first.board_stop.station.name} → {first.alight_stop.station.name}"
    if locale == "zh":
        lines = [
            f"訂單 {first.booking_ref}",
            route,
            names,
            f"HK${total:.2f} · 在 Stripe 付款，聊天不會收集卡號",
        ]
    else:
        lines = [
            f"Booking {first.booking_ref}",
            route,
            names,
            f"HK${total:.2f} · pay on Stripe, not in this chat",
        ]
    return first.booking_ref, lines


def prepare_checkout(db: Session, user: User, args: CheckoutArgs, locale: str) -> dict:
    expire_reserved(db)
    try:
        tickets = _owned_group(db, args.booking_ref.strip(), user)
    except HTTPException as error:
        db.rollback()
        return {"error": _detail(error)}
    if any(ticket.status == "cancelled" for ticket in tickets):
        db.rollback()
        return {"error": "That hold has already ended."}
    if any(ticket.status != "reserved" for ticket in tickets):
        db.rollback()
        return {"error": "This booking cannot be paid from the chat."}
    ref, lines = _checkout_lines(tickets, locale)
    # The row lock was only for the check. The passenger has not confirmed yet.
    db.rollback()
    action = pending_store.stage(user.id, "checkout", {"booking_ref": ref}, lines, locale)
    return {
        "status": "awaiting_confirmation",
        "action_id": action.action_id,
        "booking_ref": ref,
        "summary": lines,
        "message": "Do not send the passenger to Stripe until they confirm.",
    }


def perform_hold(db: Session, user: User, action: PendingAction) -> dict:
    """Hold the seats that were shown on the card, with that card's idempotency key."""
    body = BookingIn.model_validate(action.payload)
    response: Response = run_once(
        db,
        user,
        action.idempotency_key,
        "POST",
        "/bookings",
        body.model_dump(),
        lambda: (201, _create(body, db, user).model_dump(mode="json")),
    )
    payload = json.loads(bytes(response.body or b"") or b"{}")
    if response.status_code >= 400:
        detail = payload.get("detail") if isinstance(payload, dict) else None
        raise HTTPException(response.status_code, detail or "The seats could not be held")
    return payload


def perform_checkout(db: Session, user: User, action: PendingAction) -> str:
    """Open Stripe Checkout for the held booking. The key was chosen when the card was built."""
    # return_base sits between the booking ref and the session. Passing the
    # session in that slot makes expire_reserved run on the user row.
    result = checkout(
        action.payload["booking_ref"],
        return_base=None,
        db=db,
        user=user,
        idempotency_key=action.idempotency_key,
    )
    return result.url


def card_for(action: PendingAction) -> ChatCardOut:
    if action.kind == "hold":
        if action.locale == "zh":
            title, confirm, cancel = "要鎖定這些座位嗎？", "鎖定座位", "先不要"
        else:
            title, confirm, cancel = "Hold these seats?", "Hold these seats", "Not now"
    elif action.locale == "zh":
        title, confirm, cancel = "前往 Stripe 付款？", "前往 Stripe 付款", "稍後再付"
    else:
        title, confirm, cancel = "Continue to Stripe to pay?", "Continue to Stripe", "Not now"
    kind = "hold" if action.kind == "hold" else "checkout"
    return ChatCardOut(
        action_id=action.action_id,
        kind=kind,
        title=title,
        lines=action.lines,
        confirm_label=confirm,
        cancel_label=cancel,
    )


TOOL_SPECS = [
    {
        "type": "function",
        "function": {
            "name": "search_trains",
            "description": "Find trains between two stations on a date. Use the station name from the database, 繁體, or a code such as HKW.",
            "parameters": SearchArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_seats",
            "description": "List seats that are free on one journey. Taken seats are omitted.",
            "parameters": SeatArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_saved_passengers",
            "description": "List passengers saved on the signed-in account. Holds must use these names.",
            "parameters": PassengerArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prepare_hold",
            "description": "Prepare a seat hold for saved passengers. Does not hold anything until the passenger confirms.",
            "parameters": HoldArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prepare_checkout",
            "description": "Prepare Stripe Checkout for an unpaid hold. Does not open Stripe until the passenger confirms. Never ask for a card number.",
            "parameters": CheckoutArgs.model_json_schema(),
        },
    },
]


def run_tool(db: Session, user: User, name: str, arguments: dict, locale: str) -> dict:
    try:
        if name == "search_trains":
            return search_trains(db, SearchArgs.model_validate(arguments))
        if name == "list_seats":
            return list_seats(db, user, SeatArgs.model_validate(arguments))
        if name == "list_saved_passengers":
            PassengerArgs.model_validate(arguments)
            return saved_passengers(db, user)
        if name == "prepare_hold":
            return prepare_hold(db, user, HoldArgs.model_validate(arguments), locale)
        if name == "prepare_checkout":
            return prepare_checkout(db, user, CheckoutArgs.model_validate(arguments), locale)
    except ValidationError:
        return {"error": "Those arguments are not valid. Check the types and try again."}
    except HTTPException as error:
        db.rollback()
        return {"error": _detail(error)}
    return {"error": f"Unknown tool {name}"}
