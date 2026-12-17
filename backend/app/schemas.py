import re
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

# Search and a hold both stop here. Zero passengers is not a booking.
MAX_PARTY = 9

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE = re.compile(r"^[0-9+().\-\s]+$")


def _optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    return text or None


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class RegisterIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=6)

    @field_validator("email")
    @classmethod
    def valid_registration_email(cls, value: str) -> str:
        email = value.strip().lower()
        if len(email) > 255 or not _EMAIL.fullmatch(email):
            raise ValueError("Enter an email address like name@example.com")
        return email


class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str


class UserOut(BaseModel):
    id: int
    email: str
    is_admin: bool

    model_config = {"from_attributes": True}


class StationIn(BaseModel):
    code: str = Field(min_length=1, max_length=16)
    name: str = Field(min_length=1, max_length=64)


class StationOut(BaseModel):
    id: int
    code: str
    name: str

    model_config = {"from_attributes": True}


class TrainIn(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    capacity: int = Field(gt=0, le=200)
    business_rows: int = Field(ge=0, default=0)

    @model_validator(mode="after")
    def business_rows_fit_capacity(self):
        if self.business_rows * 3 > self.capacity:
            raise ValueError("business_rows cannot exceed the train capacity")
        return self


class TrainOut(BaseModel):
    id: int
    code: str
    capacity: int
    business_rows: int

    model_config = {"from_attributes": True}


class ScheduleStopIn(BaseModel):
    station_id: int
    arrive_at: datetime | None = None
    depart_at: datetime | None = None
    fare_from_origin: Decimal = Field(ge=0, default=Decimal("0.00"))


class ScheduleStopOut(BaseModel):
    id: int
    seq: int
    station_id: int
    station_code: str
    station_name: str
    arrive_at: datetime | None
    depart_at: datetime | None
    fare_from_origin: Decimal


class ScheduleIn(BaseModel):
    train_id: int
    service_date: date
    stops: list[ScheduleStopIn] = Field(min_length=2)


class ScheduleOut(BaseModel):
    id: int
    train_id: int
    train_code: str
    service_date: date
    origin: str
    destination: str
    depart_at: datetime | None
    arrive_at: datetime | None
    stops: list[ScheduleStopOut]


class JourneyLegOut(BaseModel):
    """One train inside a direct journey or a one-change journey."""

    schedule_id: int
    train_code: str
    service_date: date
    board_station_id: int
    alight_station_id: int
    origin: str
    destination: str
    depart_at: datetime | None
    arrive_at: datetime | None
    fare: Decimal
    path: str
    remaining_seats: int


class JourneyOut(BaseModel):
    """A direct ride, or two rides that meet at one station."""

    changes: int
    service_date: date
    origin: str
    destination: str
    depart_at: datetime | None
    arrive_at: datetime | None
    duration_minutes: int
    fare: Decimal
    interchange: str | None = None
    wait_minutes: int | None = None
    legs: list[JourneyLegOut]


class SegmentOut(BaseModel):
    """One bookable origin-to-destination leg of a run."""

    schedule_id: int
    train_code: str
    service_date: date
    board_station_id: int
    alight_station_id: int
    origin: str
    destination: str
    depart_at: datetime | None
    arrive_at: datetime | None
    fare: Decimal
    path: str
    remaining_seats: int | None = None


class SeatOut(BaseModel):
    seat_no: str
    taken: bool
    seat_class: str = "standard"


class SeatMapOut(BaseModel):
    schedule_id: int
    train_code: str
    capacity: int
    seats: list[SeatOut]


class BookingLegIn(BaseModel):
    """One train in a booking. A transfer sends two of these."""

    schedule_id: int
    board_station_id: int
    alight_station_id: int
    seat_nos: list[str] = Field(min_length=1, max_length=MAX_PARTY)


class BookingIn(BaseModel):
    # A direct booking uses the flat fields. A transfer uses `legs` instead.
    schedule_id: int | None = None
    board_station_id: int | None = None
    alight_station_id: int | None = None
    seat_nos: list[str] = Field(default_factory=list, max_length=MAX_PARTY)
    passenger_names: list[str] = Field(min_length=1, max_length=MAX_PARTY)
    contact_email: str | None = Field(default=None, max_length=255)
    contact_phone: str | None = Field(default=None, max_length=32)
    legs: list[BookingLegIn] | None = None

    @model_validator(mode="after")
    def clean_contact(self):
        self.contact_email = _optional_text(self.contact_email)
        self.contact_phone = _optional_text(self.contact_phone)
        if self.contact_email and _EMAIL.fullmatch(self.contact_email) is None:
            raise ValueError("contact_email is not a valid email address")
        if self.contact_phone:
            digits = re.sub(r"\D", "", self.contact_phone)
            if _PHONE.fullmatch(self.contact_phone) is None or len(digits) < 6:
                raise ValueError("contact_phone is not a valid phone number")
        return self

    @model_validator(mode="after")
    def has_a_journey(self):
        if self.legs is not None:
            if not 1 <= len(self.legs) <= 2:
                raise ValueError("A journey can change trains at most once")
            return self
        if (
            self.schedule_id is None
            or self.board_station_id is None
            or self.alight_station_id is None
            or not self.seat_nos
        ):
            raise ValueError("Choose a train and at least one seat")
        return self


class TicketOut(BaseModel):
    id: int
    schedule_id: int
    train_code: str
    service_date: date
    seat_no: str
    seat_class: str
    passenger_name: str
    origin: str
    destination: str
    depart_at: datetime | None
    arrive_at: datetime | None
    fare: Decimal
    status: str
    booking_ref: str
    # Signed boarding code. Present only once the ticket is paid or checked in.
    ticket_code: str | None = None


class CheckoutOut(BaseModel):
    """Hosted Checkout page. url and session_id are both set."""

    url: str
    session_id: str = Field(min_length=1, max_length=255)


class ConfirmIn(BaseModel):
    """Checkout Session to attach. Omit session_id to reconcile by booking reference."""

    session_id: str | None = Field(default=None, max_length=255)

    @field_validator("session_id")
    @classmethod
    def session_id_is_present(cls, value: str | None) -> str | None:
        if value is None:
            return None
        text = value.strip()
        if not text:
            raise ValueError("session_id is empty")
        return text


class BookingOut(BaseModel):
    booking_ref: str
    status: str
    total_fare: Decimal
    tickets: list[TicketOut]
    # When an unpaid booking stops holding its seats, in server time.
    hold_expires_at: datetime | None = None
    contact_email: str | None = None
    contact_phone: str | None = None
    # Set once a refund has been issued.
    refund_amount: Decimal | None = None
    refund_id: str | None = None
    # What cancelling would refund right now. Null when this booking is not refundable.
    # The amount is the whole fare. refund_percent stays null; there is no partial refund.
    refund_available: Decimal | None = None
    refund_percent: int | None = None
    refund_unavailable_reason: str | None = None


class AdminTicketOut(TicketOut):
    user_id: int
    user_email: str
    created_at: datetime


class ScanIn(BaseModel):
    """The text stored in the passenger's QR code."""

    code: str = Field(min_length=1, max_length=200)


class BookingEventOut(BaseModel):
    """One append-only row from booking_events. `actor_email` is filled in for the admin list."""

    id: int
    booking_ref: str
    event: str
    detail: str
    actor_user_id: int | None = None
    actor_email: str | None = None
    created_at: datetime


class ScanOut(BaseModel):
    """`admitted` is the first successful scan. `already_used` means a staff
    phone already checked this ticket in, so the same code must not pass again."""

    result: str
    ticket: AdminTicketOut


class SavedPassengerIn(BaseModel):
    model_config = {"str_strip_whitespace": True}

    name: str = Field(min_length=1, max_length=128)


class SavedPassengerOut(BaseModel):
    id: int
    name: str

    model_config = {"from_attributes": True}


class FavouriteIn(BaseModel):
    model_config = {"str_strip_whitespace": True}

    train_code: str = Field(min_length=1, max_length=32)
    # A station code or its full name. The server stores the code.
    origin: str = Field(min_length=1, max_length=64)
    destination: str = Field(min_length=1, max_length=64)


class FavouriteOut(BaseModel):
    id: int
    train_code: str
    origin: str
    destination: str

    model_config = {"from_attributes": True}


class SearchHistoryIn(BaseModel):
    origin: str = Field(min_length=1, max_length=64)
    destination: str = Field(min_length=1, max_length=64)
    date: date


class SearchHistoryOut(BaseModel):
    origin: str
    destination: str
    date: date
    at: datetime


class PreferenceIn(BaseModel):
    origin: str = Field(min_length=1, max_length=64)
    destination: str = Field(min_length=1, max_length=64)


class PreferenceOut(PreferenceIn):
    pass


class QueueBookingOut(BaseModel):
    """A flash-sale booking. `sync` means Redis was down and MySQL booked it now."""

    mode: str
    job_id: str | None = None
    status: str
    booking: BookingOut | None = None
    detail: str | None = None


class BookingJobOut(BaseModel):
    job_id: str
    status: str
    booking: BookingOut | None = None
    detail: str | None = None
    http_status: int | None = None


class TrafficOut(BaseModel):
    search_cache: bool
    async_booking: bool
    waiting_room: bool
    waiting_room_max_active: int
    waiting_room_fail_open: bool
    redis_ok: bool


class WaitingRoomOut(BaseModel):
    admitted: bool
    position: int | None = None
    ahead: int | None = None
    token: str | None = None
    expires_at: datetime | None = None
    # True when Redis is down and the room is set to let people through.
    bypass: bool = False


class ChatMessageIn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatIn(BaseModel):
    messages: list[ChatMessageIn] = Field(min_length=1, max_length=20)


class ChatCardOut(BaseModel):
    action_id: str
    kind: Literal["hold", "checkout", "cancel"]
    title: str
    lines: list[str]
    confirm_label: str
    cancel_label: str


class ChatHoldOut(BaseModel):
    """Enough for the web app to show the same hold banner as a manual booking."""

    booking_ref: str
    hold_expires_at: datetime | None
    schedule_id: int
    train_code: str
    service_date: date
    board_station_id: int
    alight_station_id: int
    origin: str
    destination: str
    depart_at: datetime | None = None
    arrive_at: datetime | None = None


class ChatOut(BaseModel):
    reply: str
    card: ChatCardOut | None = None
    checkout_url: str | None = None
    booking_ref: str | None = None
    hold: ChatHoldOut | None = None


class ChatActionIn(BaseModel):
    action_id: str = Field(min_length=1, max_length=32)


class AnalyticsSegment(BaseModel):
    """One hop between consecutive stops, and how many seats were sold on it."""

    origin_code: str
    origin: str
    destination_code: str
    destination: str
    seats_sold: int
    load_factor: Decimal


class AnalyticsRun(BaseModel):
    schedule_id: int
    train_code: str
    service_date: date
    origin_code: str
    origin: str
    destination_code: str
    destination: str
    capacity: int
    # Sum of seats sold on each hop. A ticket that rides two hops counts twice.
    seats_sold: int
    # Busiest hop divided by the seats on the train.
    load_factor: Decimal
    fullest_segment: AnalyticsSegment
    segments: list[AnalyticsSegment]


class AnalyticsDay(BaseModel):
    service_date: date
    revenue: Decimal
    seats_sold: int


class AnalyticsStationPair(BaseModel):
    origin_code: str
    origin: str
    destination_code: str
    destination: str
    tickets: int
    revenue: Decimal


class AnalyticsStatusCount(BaseModel):
    status: str
    count: int


class AnalyticsSummary(BaseModel):
    revenue: Decimal
    seats_sold: int
    run_count: int
    load_factor: Decimal
    tickets_by_status: list[AnalyticsStatusCount]


class AnalyticsOut(BaseModel):
    from_date: date
    to_date: date
    summary: AnalyticsSummary
    revenue_by_day: list[AnalyticsDay]
    revenue_by_station_pair: list[AnalyticsStationPair]
    runs: list[AnalyticsRun]
