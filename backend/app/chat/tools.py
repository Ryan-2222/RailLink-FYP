"""Tools the assistant may call. Each one checks its arguments, then either
reads through the existing schedule and account code or stores a confirmation
card. prepare_hold does not insert a ticket. prepare_cancel does not cancel
one. Those run later, through the same booking paths as the website, and only
after the passenger confirms. Nothing here talks to Stripe, writes the account
email, or uses an admin route.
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
from app.routers.bookings import _cancel_unpaid, _create, _owned_group, list_bookings
from app.routers.me import list_passengers
from app.routers.schedules import _load_schedule, seat_map, segments_between
from app.schemas import MAX_PARTY, BookingIn, ChatCardOut
from app.station_names import station_code_for

# The name we show is the one stored on the station row
# (Hong Kong West Kowloon, Futian, …). Aliases such as XiJiuLong,
# 西九龍, and Hong Kong West Kowloon Station select the code; they are
# not a second display name.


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
    seat_nos: list[str] = Field(min_length=1, max_length=MAX_PARTY)
    passenger_names: list[str] = Field(min_length=1, max_length=MAX_PARTY)


class CheckoutArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    booking_ref: str = Field(min_length=1, max_length=32)


class CancelArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    booking_ref: str = Field(min_length=1, max_length=32)


class BookingListArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


_BOOKING_REF = re.compile(r"RL-[0-9A-F]+")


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
    code = station_code_for(raw)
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


def list_my_bookings(db: Session, user: User) -> dict:
    """This account's bookings only. No other passenger, and no ticket code."""
    rows = list_bookings(db, user)
    return {"bookings": [_booking_summary(row) for row in rows]}


def _booking_summary(row) -> dict:
    tickets = row.tickets
    first = tickets[0]
    trains: list[str] = []
    for ticket in tickets:
        if ticket.train_code not in trains:
            trains.append(ticket.train_code)
    return {
        "booking_ref": row.booking_ref,
        "status": row.status,
        "train_code": " · ".join(trains),
        "service_date": first.service_date.isoformat(),
        "origin": first.origin,
        "destination": first.destination,
        "seats": [ticket.seat_no for ticket in tickets],
        "passengers": [ticket.passenger_name for ticket in tickets],
        "hold_expires_at": row.hold_expires_at.isoformat(timespec="minutes") if row.hold_expires_at else None,
        "total_fare": f"{row.total_fare:.2f}",
    }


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
            f"HK${total:.2f} · 在結帳頁付款，聊天不處理付款",
        ]
    else:
        lines = [
            f"Booking {first.booking_ref}",
            route,
            names,
            f"HK${total:.2f} · pay on the checkout page, not in this chat",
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
        "message": "Do not open the checkout page until the passenger confirms.",
    }


def _cancel_block_reason(tickets) -> str | None:
    statuses = {ticket.status for ticket in tickets}
    if statuses & {"paid", "used"}:
        return "Paid bookings cannot be cancelled in this chat. Refunds stay on the website."
    if "reserved" not in statuses:
        return "That hold has already ended."
    return None


def _cancel_lines(tickets, locale: str) -> list[str]:
    first = tickets[0]
    total = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
    route = f"{first.board_stop.station.name} → {first.alight_stop.station.name}"
    when = (
        f"{first.schedule.train.code} · {first.schedule.service_date.isoformat()}"
        f" · {_clock(first.board_stop.depart_at)}–{_clock(first.alight_stop.arrive_at)}"
    )
    if locale == "zh":
        who = [f"{ticket.passenger_name} · 座位 {ticket.seat_no}" for ticket in tickets]
        head = f"訂單 {first.booking_ref}"
        note = "未付款預留 · 確認後才會取消"
    else:
        who = [f"{ticket.passenger_name} · seat {ticket.seat_no}" for ticket in tickets]
        head = f"Booking {first.booking_ref}"
        note = "Unpaid hold · not cancelled until you confirm"
    return [head, when, route, *who, f"HK${total:.2f} · {note}"]


def prepare_cancel(db: Session, user: User, args: CancelArgs, locale: str) -> dict:
    """Store a card for this passenger's unpaid hold. Do not cancel it yet."""
    expire_reserved(db)
    try:
        tickets = _owned_group(db, args.booking_ref.strip(), user)
    except HTTPException as error:
        db.rollback()
        return {"error": _detail(error)}
    reason = _cancel_block_reason(tickets)
    if reason is not None:
        db.rollback()
        return {"error": reason}
    lines = _cancel_lines(tickets, locale)
    ref = tickets[0].booking_ref
    # The row lock was only for the check. The passenger has not confirmed yet.
    db.rollback()
    action = pending_store.stage(user.id, "cancel", {"booking_ref": ref}, lines, locale)
    return {
        "status": "awaiting_confirmation",
        "action_id": action.action_id,
        "booking_ref": ref,
        "summary": lines,
        "message": "The hold is not cancelled yet. Ask the passenger to confirm.",
    }


def perform_hold(db: Session, user: User, action: PendingAction) -> dict:
    """Hold the seats on the confirmed card. The chat service sends the reservation email afterwards."""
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


def perform_cancel(db: Session, user: User, action: PendingAction) -> dict:
    """Cancel the confirmed card through the website's unpaid-cancel path.

    The card stores one booking reference. Refunds stay on the website, so a
    paid booking is refused inside _cancel_unpaid before it can refund.
    """
    ref = str(action.payload.get("booking_ref") or "").strip()
    if _BOOKING_REF.fullmatch(ref) is None:
        raise HTTPException(400, "That booking cannot be cancelled from the chat.")
    # Same first step as POST /bookings/{ref}/cancel.
    expire_reserved(db)
    booking = _cancel_unpaid(ref, db, user, allow_refund=False)
    if booking.status != "cancelled":
        raise HTTPException(400, "That booking cannot be cancelled from the chat.")
    return {"booking_ref": booking.booking_ref, "status": booking.status}


def perform_checkout(db: Session, user: User, action: PendingAction) -> str:
    """Open the in-app checkout page for this hold. Pay on that page starts Stripe."""
    # The card was prepared for this passenger. Stripe starts from the page,
    # so confirming here must not create a hosted Checkout session.
    del db, user
    ref = str(action.payload["booking_ref"]).strip()
    if not re.fullmatch(r"RL-[0-9A-F]+", ref):
        raise HTTPException(400, "This booking cannot be paid from the chat.")
    return f"/checkout/{ref}"


def card_for(action: PendingAction) -> ChatCardOut:
    if action.kind == "hold":
        if action.locale == "zh":
            title, confirm, cancel = "要鎖定這些座位嗎？", "鎖定座位", "先不要"
        else:
            title, confirm, cancel = "Hold these seats?", "Hold these seats", "Not now"
        kind = "hold"
    elif action.kind == "cancel":
        if action.locale == "zh":
            title, confirm, cancel = "要取消這個預留嗎？", "取消預留", "保留座位"
        else:
            title, confirm, cancel = "Cancel this hold?", "Cancel this hold", "Keep the hold"
        kind = "cancel"
    elif action.locale == "zh":
        title, confirm, cancel = "前往結帳？", "查看並付款", "稍後再付"
        kind = "checkout"
    else:
        title, confirm, cancel = "Continue to checkout?", "Review and pay", "Not now"
        kind = "checkout"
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
            "description": "Find trains between two stations on a date. Pass the passenger's wording through. XiJiuLong, 西九龍, and Hong Kong West Kowloon Station select Hong Kong West Kowloon. The result uses the stored display names. Do not invent a train or a fare.",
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
            "description": "Prepare a seat hold for saved passengers on this account. Does not hold anything until the passenger confirms. Do not send a fare; the server prices the segment.",
            "parameters": HoldArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prepare_checkout",
            "description": "Prepare the in-app checkout page for an unpaid hold. Does not open it until the passenger confirms. Never ask for a card number.",
            "parameters": CheckoutArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_my_bookings",
            "description": "List bookings and unpaid holds on the signed-in account only. Use this to find a hold the passenger describes. It does not list other people or every ticket in the system.",
            "parameters": BookingListArgs.model_json_schema(),
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prepare_cancel",
            "description": "Prepare a confirmation card that cancels one unpaid hold on this account. Does not cancel anything until the passenger confirms. Refuses paid bookings, other people's bookings, and unknown references. Do not send a fare.",
            "parameters": CancelArgs.model_json_schema(),
        },
    },
]


_REFUSED_TOOLS = frozenset({
    "hold_seats",
    "pay_booking",
    "refund_booking",
    "capture_card",
    "send_email",
    "cancel_booking",
    "create_checkout",
    "update_email",
    "change_email",
    "set_email",
    "update_account",
    "update_profile",
    "update_user",
    "list_all_tickets",
    "list_all_bookings",
    "list_users",
    "check_in",
    "scan_ticket",
    "open_gate",
    "update_config",
    "set_config",
    "set_fare",
})
_REFUSED_PREFIXES = ("admin_", "staff_")


def _blocked_tool(name: str) -> bool:
    folded = name.strip().casefold()
    return folded in _REFUSED_TOOLS or folded.startswith(_REFUSED_PREFIXES)


def run_tool(db: Session, user: User, name: str, arguments: dict, locale: str) -> dict:
    if _blocked_tool(name):
        return {
            "error": (
                "That action is not available in this chat. "
                "The assistant can prepare a confirmation for this passenger's own hold, checkout, or unpaid cancellation. "
                "It cannot change the account, take payment, refund a paid booking, send email, or use admin tools."
            )
        }
    try:
        if name == "search_trains":
            return search_trains(db, SearchArgs.model_validate(arguments))
        if name == "list_seats":
            return list_seats(db, user, SeatArgs.model_validate(arguments))
        if name == "list_saved_passengers":
            PassengerArgs.model_validate(arguments)
            return saved_passengers(db, user)
        if name == "list_my_bookings":
            BookingListArgs.model_validate(arguments)
            return list_my_bookings(db, user)
        if name == "prepare_hold":
            return prepare_hold(db, user, HoldArgs.model_validate(arguments), locale)
        if name == "prepare_checkout":
            return prepare_checkout(db, user, CheckoutArgs.model_validate(arguments), locale)
        if name == "prepare_cancel":
            return prepare_cancel(db, user, CancelArgs.model_validate(arguments), locale)
    except ValidationError:
        return {"error": "Those arguments are not valid. Check the types and try again."}
    except HTTPException as error:
        db.rollback()
        return {"error": _detail(error)}
    return {"error": f"Unknown tool {name}"}
