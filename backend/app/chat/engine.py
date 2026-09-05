"""Turns a trip request into a proposal, then a hold, then a checkout link.

Search, seat choice, and the hold all go through the existing booking
functions. The hold is refused unless the passenger confirmed on an earlier
turn, so a model cannot book in the same breath as it suggests the seats.
"""

import json
import secrets
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.clock import db_now
from app.config import settings
from app.idempotency import run_once
from app.inventory import expire_reserved
from app.models import SavedPassenger, Station
from app.routers.bookings import _create
from app.routers.schedules import search as search_segments
from app.routers.schedules import seat_map as load_seat_map
from app.schemas import BookingIn, SeatOut
from app.chat.parsing import (
    Parsed,
    find_stations,
    is_class_confirmation,
    is_hold_confirmation,
    is_injection,
    is_no,
    is_pay_confirmation,
    language_of,
    parse_choice,
    parse_request,
    place_name,
    resolve_date,
    split_names,
)

MAX_PARTY = 5


@dataclass
class Slots:
    origin: str | None = None
    destination: str | None = None
    date: str | None = None
    time_of_day: str | None = None
    seat_class: str | None = None
    seat_position: str | None = None
    party_size: int | None = None
    passenger_names: list[str] = field(default_factory=list)


@dataclass
class Option:
    schedule_id: int
    train_code: str
    service_date: str
    board_station_id: int
    alight_station_id: int
    origin: str
    destination: str
    depart_at: str | None
    arrive_at: str | None
    fare: str
    remaining_seats: int


@dataclass
class Proposal:
    schedule_id: int
    train_code: str
    service_date: str
    board_station_id: int
    alight_station_id: int
    origin: str
    destination: str
    depart_at: str | None
    arrive_at: str | None
    fare_each: str
    total_fare: str
    seat_class: str
    seat_nos: list[str]
    seat_positions: list[str]
    passenger_names: list[str]
    idempotency_key: str
    created_turn: int
    note: str | None = None


@dataclass
class Thread:
    id: str
    user_id: int
    lang: str = "en"
    phase: str = "collect"
    turn_id: int = 0
    slots: Slots = field(default_factory=Slots)
    options: list[Option] = field(default_factory=list)
    pending: Option | None = None
    proposal: Proposal | None = None
    accepted_swap: bool = False
    booking_ref: str | None = None
    booking_status: str | None = None
    held_turn: int | None = None
    reply: str = ""
    handoff_path: str | None = None
    history: list[dict] = field(default_factory=list)


def _stamp(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.isoformat(timespec="seconds")


def _hhmm(stamp: str | None) -> str:
    if not stamp or len(stamp) < 16:
        return "--:--"
    return stamp[11:16]


def _hkd(amount: Decimal | str) -> str:
    return f"HK${Decimal(amount):.2f}"


def in_bucket(depart: datetime | None, bucket: str | None) -> bool:
    if not bucket or bucket == "any":
        return True
    if depart is None:
        return False
    hour = depart.hour
    if bucket == "morning":
        return hour < 12
    if bucket == "afternoon":
        return 12 <= hour < 18
    return hour >= 18


def _positions(seats: list[SeatOut]) -> dict[str, str]:
    """Map a seat letter to window, aisle, or middle, using the same layouts as the seat map."""
    letters_by_class: dict[str, set[str]] = {}
    for seat in seats:
        letters_by_class.setdefault(seat.seat_class, set()).add(seat.seat_no[-1])

    def columns_for(letters: set[str]) -> list[str | None]:
        if letters <= {"A", "C", "F"} and "B" not in letters and "D" not in letters:
            return ["A", "C", None, "F"]
        if "F" in letters and "D" in letters:
            return ["A", "B", "C", None, "D", "F"]
        return ["A", "B", None, "C", "D"]

    located: dict[str, str] = {}
    for letters in letters_by_class.values():
        columns = columns_for(letters)
        for index, letter in enumerate(columns):
            if letter is None:
                continue
            if index == 0 or index == len(columns) - 1:
                located[letter] = "window"
            elif columns[index - 1] is None or (index + 1 < len(columns) and columns[index + 1] is None):
                located[letter] = "aisle"
            else:
                located[letter] = "middle"
    return located


class Assistant:
    def __init__(self, db: Session, user, thread: Thread):
        self.db = db
        self.user = user
        self.thread = thread
        self.today = db_now(db).date()

    def say(self, en: str, zh: str) -> str:
        self.thread.reply = zh if self.thread.lang == "zh" else en
        return self.thread.reply

    def state_for_model(self) -> str:
        thread = self.thread
        lines = [
            f"phase: {thread.phase}",
            f"language: {thread.lang}",
            "You are acting only for the signed-in passenger. Tools have no account argument.",
        ]
        if thread.proposal is not None:
            lines.append(
                "A proposal is on screen and is not booked yet. "
                f"Train {thread.proposal.train_code}, seats {', '.join(thread.proposal.seat_nos)}, "
                f"passengers {', '.join(thread.proposal.passenger_names)}."
            )
        if thread.booking_ref:
            lines.append(f"Booking {thread.booking_ref} is {thread.booking_status}. Do not create another.")
        return "\n".join(lines)

    def fallback(self, message: str) -> str:
        if language_of(message) == "zh":
            self.thread.lang = "zh"
        if is_injection(message):
            return self._refuse_injection()

        phase = self.thread.phase
        if phase == "confirm_hold":
            if is_hold_confirmation(message):
                return self.hold_seats(message)
            if is_no(message):
                return self.decline()
            self.thread.proposal = None
            self.thread.phase = "collect"
        elif phase == "confirm_pay":
            if is_hold_confirmation(message) and not is_pay_confirmation(message):
                return self.remind_held()
            if is_pay_confirmation(message):
                return self.handoff_checkout(message)
            if is_no(message):
                return self.keep_hold()
        elif phase == "class":
            if is_class_confirmation(message):
                return self.accept_other_class()
            if is_no(message):
                return self.decline()
        elif phase == "choose":
            index = parse_choice(message, len(self.thread.options))
            if index is None:
                index = self._match_train_code(message)
            if index is not None:
                return self.choose_train(index)
        elif phase == "passengers":
            if is_no(message):
                return self.decline()
            if len(self._stations_in(message)) < 2:
                names = split_names(message)
                if names:
                    return self.set_passengers(names)

        parsed = parse_request(message, self._stations(), self.today)
        self._merge(parsed)
        if self.thread.slots.party_size and self.thread.slots.party_size > MAX_PARTY:
            self.thread.slots.party_size = None
            self.thread.phase = "collect"
            return self.say(
                f"I can hold up to {MAX_PARTY} seats in one booking. How many do you need?",
                f"一次最多留 {MAX_PARTY} 個位。你需要幾張？",
            )
        return self.find_trains({})

    def dispatch(self, name: str, arguments: dict, user_message: str) -> dict:
        """Run one tool. Account fields in `arguments` are ignored."""
        args = _public_args(arguments)
        if name == "find_trains":
            self._merge_args(args)
            reply = self.find_trains(args)
        elif name == "choose_train":
            try:
                index = int(args.get("index", 0)) - 1
            except (TypeError, ValueError):
                index = -1
            reply = self.choose_train(index)
        elif name == "set_passengers":
            names = args.get("names") if isinstance(args.get("names"), list) else []
            reply = self.set_passengers([str(item) for item in names])
        elif name == "accept_other_class":
            reply = self.accept_other_class()
        elif name == "hold_seats":
            reply = self.hold_seats(user_message)
        elif name == "handoff_checkout":
            reply = self.handoff_checkout(user_message)
        else:
            return {"ok": False, "error": "That action is not available"}
        return {"ok": True, "reply": reply, "phase": self.thread.phase}

    def find_trains(self, _args: dict) -> str:
        slots = self.thread.slots
        if slots.origin and slots.destination and slots.origin == slots.destination:
            self.thread.phase = "collect"
            return self.say(
                "The two stations have to be different.",
                "出發站和到達站要不同。",
            )
        missing = self._missing()
        if missing:
            self.thread.phase = "collect"
            return self._ask(missing)

        day = resolve_date(slots.date or "", self.today) or slots.date
        assert day is not None
        segments = search_segments(slots.origin or "", slots.destination or "", _as_date(day), self.db)
        timed = [segment for segment in segments if in_bucket(segment.depart_at, slots.time_of_day)]
        party = slots.party_size or 1
        available = [segment for segment in timed if (segment.remaining_seats or 0) >= party]
        if not available:
            self.thread.phase = "collect"
            self.thread.options = []
            when = slots.time_of_day or "any"
            origin = place_name(slots.origin or "", self.thread.lang)
            dest = place_name(slots.destination or "", self.thread.lang)
            if segments and not timed:
                return self.say(
                    f"I found trains from {origin} to {dest} on {day}, but none in the {when}.",
                    f"{day} 由{origin}去{dest}有車，但{self._when_zh(when)}沒有。",
                )
            return self.say(
                f"I could not find a train from {origin} to {dest} on {day}.",
                f"{day} 找不到由{origin}去{dest}的列車。",
            )

        options = [self._option(segment) for segment in available[:6]]
        self.thread.options = options
        if len(options) > 1:
            self.thread.phase = "choose"
            self.thread.pending = None
            self.thread.proposal = None
            return self._list_options(options)
        return self._prepare(options[0])

    def choose_train(self, index: int) -> str:
        if index < 0 or index >= len(self.thread.options):
            return self.say(
                "Tell me the number of the train you want, for example 1.",
                "請告訴我班次編號，例如 1。",
            )
        return self._prepare(self.thread.options[index])

    def set_passengers(self, names: list[str]) -> str:
        cleaned = [name.strip() for name in names if name and name.strip()][:MAX_PARTY]
        if not cleaned:
            return self._ask_passengers([])
        self.thread.slots.passenger_names = cleaned
        if self.thread.pending is None:
            return self.find_trains({})
        return self._prepare(self.thread.pending)

    def accept_other_class(self) -> str:
        self.thread.accepted_swap = True
        self.thread.slots.seat_class = "standard"
        if self.thread.pending is None:
            return self.find_trains({})
        return self._prepare(self.thread.pending, swapped=True)

    def hold_seats(self, user_message: str) -> str:
        proposal = self.thread.proposal
        if proposal is None or self.thread.phase != "confirm_hold":
            if self.thread.booking_ref and self.thread.phase in {"confirm_pay", "done"}:
                return self.remind_held()
            return self.say(
                "There is nothing ready to hold yet. Tell me the trip first.",
                "未有可以留的座位。請先告訴我行程。",
            )
        if proposal.created_turn >= self.thread.turn_id:
            return self._proposal_reply(proposal)
        if not is_hold_confirmation(user_message):
            return self.say(
                "Say yes to hold these seats. I have not booked them.",
                "請回覆「好」我才留位。現在未有訂票。",
            )
        return self._book(proposal)

    def handoff_checkout(self, user_message: str) -> str:
        if not self.thread.booking_ref or self.thread.booking_status != "reserved":
            return self.say(
                "The seats are not held yet, so I cannot open payment.",
                "座位還未留住，所以不能去付款。",
            )
        if self.thread.held_turn is not None and self.thread.held_turn >= self.thread.turn_id:
            return self.remind_held()
        if not is_pay_confirmation(user_message):
            return self.say(
                "Reply yes when you want the payment page. I will not charge you in this chat.",
                "想去付款頁面請回覆「好」。這個對話不會扣款。",
            )
        self.thread.handoff_path = f"/checkout/{self.thread.booking_ref}"
        self.thread.phase = "done"
        return self.say(
            f"Opening the payment page for {self.thread.booking_ref}. You still confirm the card there.",
            f"正在打開 {self.thread.booking_ref} 的付款頁面。你仍要在下一頁確認付款。",
        )

    def decline(self) -> str:
        self.thread.phase = "collect"
        self.thread.proposal = None
        self.thread.pending = None
        self.thread.options = []
        return self.say(
            "All right, I have not held any seats. Tell me if you want a different train.",
            "好，我未有留位。想改另一班車的話，跟我說就行。",
        )

    def keep_hold(self) -> str:
        ref = self.thread.booking_ref or ""
        self.thread.phase = "confirm_pay"
        return self.say(
            f"No problem. {ref} stays on hold until the timer runs out. You can also pay from Orders.",
            f"沒問題。{ref} 會繼續留位，直到時限結束。你也可以在訂單頁面付款。",
        )

    def remind_held(self) -> str:
        ref = self.thread.booking_ref or ""
        self.thread.phase = "confirm_pay"
        return self.say(
            f"Those seats are already held under {ref}. Reply yes if you want the payment page.",
            f"這些座位已經以 {ref} 留住。想去付款頁面請回覆「好」。",
        )

    def _refuse_injection(self) -> str:
        return self.say(
            "I only book for the account you are signed in with, and only after you confirm. Please say the trip again in your own words.",
            "我只會為你現在登入的帳戶訂票，而且一定要你先確認。請用自己的話再說一次行程。",
        )

    def _book(self, proposal: Proposal) -> str:
        body = BookingIn(
            schedule_id=proposal.schedule_id,
            board_station_id=proposal.board_station_id,
            alight_station_id=proposal.alight_station_id,
            seat_nos=list(proposal.seat_nos),
            passenger_names=list(proposal.passenger_names),
        )
        try:
            expire_reserved(self.db)
            response = run_once(
                self.db,
                self.user,
                proposal.idempotency_key,
                "POST",
                "/bookings",
                body.model_dump(),
                lambda: (status.HTTP_201_CREATED, _create(body, self.db, self.user).model_dump(mode="json")),
            )
        except HTTPException as error:
            detail = error.detail if isinstance(error.detail, str) else "The booking was refused"
            if error.status_code == 409:
                self.thread.phase = "collect"
                self.thread.proposal = None
                return self.say(
                    f"Those seats were just taken ({detail}). Tell me if you want me to look again.",
                    f"這些座位剛剛被人取了（{detail}）。要我再找一次嗎？",
                )
            return self.say(detail, detail)

        payload = json.loads(response.body)
        self.thread.booking_ref = payload["booking_ref"]
        self.thread.booking_status = payload["status"]
        self.thread.phase = "confirm_pay"
        self.thread.held_turn = self.thread.turn_id
        names = ", ".join(proposal.passenger_names)
        seats = ", ".join(proposal.seat_nos)
        ref = payload["booking_ref"]
        total = _hkd(proposal.total_fare)
        minutes = settings.hold_minutes
        return self.say(
            f"Seats held. Reference {ref}. {names} in {seats}. Total {total}. "
            f"You have about {minutes} minutes to pay. Reply yes to open the payment page. "
            "I will not charge you from this chat.",
            f"已留位，參考編號 {ref}。{names}，座位 {seats}，合共 {total}。"
            f"大約 {minutes} 分鐘內要付款。回覆「好」我就打開付款頁面。這個對話不會扣款。",
        )

    def _prepare(self, option: Option, swapped: bool = False) -> str:
        self.thread.pending = option
        seat_map = load_seat_map(
            option.schedule_id,
            option.board_station_id,
            option.alight_station_id,
            self.db,
            self.user,
        )
        party = self.thread.slots.party_size or 1
        picked = _pick_seats(
            seat_map.seats,
            party,
            self.thread.slots.seat_class,
            self.thread.slots.seat_position,
            allow_other_class=self.thread.accepted_swap or swapped,
        )
        if picked is None:
            self.thread.phase = "collect"
            return self.say(
                "There are not enough free seats on that train.",
                "那班車沒有足夠的空位。",
            )
        if picked.needs_swap:
            self.thread.phase = "class"
            return self.say(
                f"{option.train_code} has no free business class seats. "
                "I can hold standard seats instead. Reply yes if that is all right, or no to stop.",
                f"{option.train_code} 沒有空的商務座。我可以改留二等座。可以的話回覆「好」，否則回覆「不要」。",
            )

        names = self._names(party)
        if len(names) < party:
            self.thread.phase = "passengers"
            return self._ask_passengers(names)

        note = self._seat_note(picked, swapped)

        previous = self.thread.proposal
        same = (
            previous is not None
            and previous.schedule_id == option.schedule_id
            and previous.seat_nos == picked.seat_nos
            and previous.passenger_names == names
        )
        proposal = Proposal(
            schedule_id=option.schedule_id,
            train_code=option.train_code,
            service_date=option.service_date,
            board_station_id=option.board_station_id,
            alight_station_id=option.alight_station_id,
            origin=option.origin,
            destination=option.destination,
            depart_at=option.depart_at,
            arrive_at=option.arrive_at,
            fare_each=option.fare,
            total_fare=str((Decimal(option.fare) * party).quantize(Decimal("0.01"))),
            seat_class=picked.seat_class,
            seat_nos=picked.seat_nos,
            seat_positions=picked.positions,
            passenger_names=names,
            idempotency_key=previous.idempotency_key if same else "chat-" + secrets.token_hex(16),
            created_turn=self.thread.turn_id,
            note=note,
        )
        self.thread.proposal = proposal
        self.thread.phase = "confirm_hold"
        return self._proposal_reply(proposal)

    def _proposal_reply(self, proposal: Proposal) -> str:
        lang = self.thread.lang
        bits = []
        for seat_no, position, name in zip(
            proposal.seat_nos, proposal.seat_positions, proposal.passenger_names, strict=True
        ):
            if lang == "zh":
                where = {"window": "靠窗", "aisle": "靠走廊", "middle": "中間"}.get(position, position)
                bits.append(f"{seat_no}（{where}）{name}")
            else:
                bits.append(f"{seat_no} ({position}) for {name}")
        origin = place_name(proposal.origin, lang)
        dest = place_name(proposal.destination, lang)
        klass = "商務" if proposal.seat_class == "business" else "二等"
        if lang == "en":
            klass = "business" if proposal.seat_class == "business" else "standard"
        note = f" {proposal.note}" if proposal.note else ""
        joined = "、".join(bits) if lang == "zh" else " and ".join(bits)
        if lang == "zh":
            return self.say(
                "",
                f"{proposal.train_code}，{proposal.service_date} {_hhmm(proposal.depart_at)}，"
                f"{origin}往{dest}。{klass}座 {joined}。合共 {_hkd(proposal.total_fare)}。{note} "
                "請回覆「好」我才會留位，現在未有訂票。",
            )
        return self.say(
            f"{proposal.train_code} on {proposal.service_date} at {_hhmm(proposal.depart_at)}, "
            f"{origin} to {dest}. {klass.capitalize()} seats {joined}. "
            f"Total {_hkd(proposal.total_fare)}.{note} "
            "Reply yes to hold these seats. Nothing is booked until you confirm.",
            "",
        )

    def _list_options(self, options: list[Option]) -> str:
        lang = self.thread.lang
        lines = []
        for index, option in enumerate(options, start=1):
            origin = place_name(option.origin, lang)
            dest = place_name(option.destination, lang)
            lines.append(f"{index}. {option.train_code} {_hhmm(option.depart_at)} {origin} → {dest} {_hkd(option.fare)}")
        listing = "\n".join(lines)
        return self.say(
            f"I found more than one train. Reply with a number.\n{listing}",
            f"有多過一班車。回覆編號就可以。\n{listing}",
        )

    def _ask(self, missing: list[str]) -> str:
        en = {
            "stations": "where you are leaving from and going to",
            "date": "the date",
            "party": "how many tickets",
        }
        zh = {"stations": "出發站和到達站", "date": "日期", "party": "票數"}
        return self.say(
            "I still need " + " and ".join(en[item] for item in missing) + ". "
            "For example: two tickets from Hong Kong West Kowloon to Guangzhou South tomorrow morning, business class, window.",
            "我還需要" + "、".join(zh[item] for item in missing) + "。"
            "例如：兩張票，明天上午由香港西九龍去廣州南，商務靠窗。",
        )

    def _ask_passengers(self, have: list[str]) -> str:
        party = self.thread.slots.party_size or 1
        if have:
            known = ", ".join(have)
            return self.say(
                f"I have {known} saved. Who else is travelling? I need {party} names.",
                f"已儲存的乘客有{known}。還有誰一同上車？我需要 {party} 個姓名。",
            )
        return self.say(
            f"Who is travelling? Send {party} names, separated by commas. I will use saved passengers when the names match.",
            f"誰會上車？請給我 {party} 個姓名，用逗號分開。如果和已儲存的乘客相同，我會用那些名字。",
        )

    def _names(self, party: int) -> list[str]:
        chosen: list[str] = []
        for name in self.thread.slots.passenger_names:
            if name and name.lower() not in {item.lower() for item in chosen}:
                chosen.append(name)
            if len(chosen) >= party:
                return chosen[:party]
        saved = (
            self.db.query(SavedPassenger)
            .filter(SavedPassenger.user_id == self.user.id)
            .order_by(SavedPassenger.id)
            .all()
        )
        for passenger in saved:
            if passenger.name.lower() not in {item.lower() for item in chosen}:
                chosen.append(passenger.name)
            if len(chosen) >= party:
                break
        return chosen[:party]

    def _missing(self) -> list[str]:
        slots = self.thread.slots
        missing = []
        if not slots.origin or not slots.destination:
            missing.append("stations")
        if not slots.date:
            missing.append("date")
        if not slots.party_size:
            missing.append("party")
        return missing

    def _merge(self, parsed: Parsed) -> None:
        slots = self.thread.slots
        if parsed.origin and parsed.destination:
            slots.origin = parsed.origin
            slots.destination = parsed.destination
        elif parsed.origin:
            if not slots.origin:
                slots.origin = parsed.origin
            elif not slots.destination and parsed.origin != slots.origin:
                slots.destination = parsed.origin
        if parsed.date:
            slots.date = parsed.date
        if parsed.time_of_day:
            slots.time_of_day = parsed.time_of_day
        if parsed.seat_class:
            slots.seat_class = parsed.seat_class
            if parsed.seat_class == "business":
                self.thread.accepted_swap = False
        if parsed.seat_position:
            slots.seat_position = parsed.seat_position
        if parsed.party_size:
            slots.party_size = parsed.party_size
        if parsed.passenger_names:
            slots.passenger_names = parsed.passenger_names

    def _merge_args(self, args: dict) -> None:
        """Slot updates from a tool call. Unknown account fields are already gone."""
        stations = self._stations()
        origin = args.get("origin")
        destination = args.get("destination")
        if isinstance(origin, str) and origin.strip():
            matched = _resolve_station(origin, stations)
            if matched is not None:
                self.thread.slots.origin = matched.name
        if isinstance(destination, str) and destination.strip():
            matched = _resolve_station(destination, stations)
            if matched is not None:
                self.thread.slots.destination = matched.name
        if isinstance(args.get("date"), str):
            resolved = resolve_date(args["date"], self.today)
            if resolved:
                self.thread.slots.date = resolved
        time_of_day = args.get("time_of_day")
        if time_of_day in {"morning", "afternoon", "evening"}:
            self.thread.slots.time_of_day = time_of_day
        elif time_of_day == "any":
            self.thread.slots.time_of_day = None
        seat_class = args.get("seat_class")
        if seat_class in {"business", "standard"}:
            self.thread.slots.seat_class = seat_class
            if seat_class == "business":
                self.thread.accepted_swap = False
        if args.get("seat_position") in {"window", "aisle"}:
            self.thread.slots.seat_position = args["seat_position"]
        if args.get("party_size") is not None:
            try:
                party = int(args["party_size"])
            except (TypeError, ValueError):
                party = 0
            if 1 <= party <= MAX_PARTY:
                self.thread.slots.party_size = party
        names = args.get("passenger_names")
        if isinstance(names, list) and names:
            self.thread.slots.passenger_names = [str(name).strip() for name in names if str(name).strip()][:MAX_PARTY]

    def _stations(self) -> list[Station]:
        return self.db.query(Station).order_by(Station.id).all()

    def _stations_in(self, message: str) -> list:
        return find_station_names(message, self._stations())

    def _match_train_code(self, message: str) -> int | None:
        lowered = message.lower()
        for index, option in enumerate(self.thread.options):
            if option.train_code.lower() in lowered:
                return index
        return None

    def _option(self, segment) -> Option:
        return Option(
            schedule_id=segment.schedule_id,
            train_code=segment.train_code,
            service_date=segment.service_date.isoformat(),
            board_station_id=segment.board_station_id,
            alight_station_id=segment.alight_station_id,
            origin=segment.origin,
            destination=segment.destination,
            depart_at=_stamp(segment.depart_at),
            arrive_at=_stamp(segment.arrive_at),
            fare=f"{Decimal(segment.fare):.2f}",
            remaining_seats=int(segment.remaining_seats or 0),
        )

    def _when_zh(self, bucket: str) -> str:
        return {"morning": "上午", "afternoon": "下午", "evening": "晚上"}.get(bucket, "該時段")

    def _seat_note(self, picked: "Picked", swapped: bool) -> str | None:
        parts: list[str] = []
        if swapped or (self.thread.accepted_swap and picked.seat_class == "standard"):
            parts.append(
                "你想要商務座，這班車改留二等座。"
                if self.thread.lang == "zh"
                else "You asked for business class. These seats are standard."
            )
        if picked.relaxed == "window":
            parts.append(
                "靠窗座位不夠，所以其中一個不是靠窗。"
                if self.thread.lang == "zh"
                else "Not enough window seats were free, so one of these is not a window."
            )
        elif picked.relaxed == "aisle":
            parts.append(
                "靠走廊座位不夠，所以其中一個不是靠走廊。"
                if self.thread.lang == "zh"
                else "Not enough aisle seats were free, so one of these is not an aisle."
            )
        if not parts:
            return None
        return " ".join(parts)


def find_station_names(message: str, stations: list[Station]) -> list[str]:
    return [item[2].name for item in find_stations(message, stations)]


@dataclass
class Picked:
    seat_nos: list[str]
    positions: list[str]
    seat_class: str
    relaxed: str | None = None
    needs_swap: bool = False


def _pick_seats(
    seats: list[SeatOut],
    count: int,
    requested: str | None,
    position: str | None,
    allow_other_class: bool,
) -> Picked | None:
    located = _positions(seats)
    free = [seat for seat in seats if not seat.taken]
    klass = requested or "standard"
    pool = [seat for seat in free if seat.seat_class == klass]
    has_class = any(seat.seat_class == klass for seat in seats)
    if requested == "business" and (not has_class or len(pool) < count):
        if not allow_other_class:
            return Picked(seat_nos=[], positions=[], seat_class="business", needs_swap=True)
        klass = "standard"
        pool = [seat for seat in free if seat.seat_class == "standard"]

    def rank(seat: SeatOut) -> tuple:
        where = located.get(seat.seat_no[-1], "middle")
        preferred = 0 if position and where == position else 1
        return (preferred, seat.seat_no)

    ordered = sorted(pool, key=rank)
    if len(ordered) < count:
        return None
    chosen = ordered[:count]
    positions = [located.get(seat.seat_no[-1], "middle") for seat in chosen]
    relaxed = None
    if position and any(item != position for item in positions):
        relaxed = position
    # Show seats in carriage order, not preference order.
    paired = sorted(zip(chosen, positions, strict=True), key=lambda item: item[0].seat_no)
    return Picked(
        seat_nos=[seat.seat_no for seat, _ in paired],
        positions=[where for _, where in paired],
        seat_class=klass,
        relaxed=relaxed,
    )


def _public_args(arguments: dict) -> dict:
    if not isinstance(arguments, dict):
        return {}
    blocked = {"user_id", "user", "email", "password", "role", "is_admin", "token", "account"}
    return {key: value for key, value in arguments.items() if key not in blocked}


def _resolve_station(text: str, stations: list[Station]) -> Station | None:
    mentions = find_stations(text, stations)
    if mentions:
        return mentions[0][2]
    return None


def _as_date(value: str):
    from datetime import date as date_cls

    return date_cls.fromisoformat(value)
