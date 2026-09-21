from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, Field, model_validator


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class RegisterIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=6)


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


class BookingIn(BaseModel):
    schedule_id: int
    board_station_id: int
    alight_station_id: int
    seat_nos: list[str] = Field(min_length=1)
    passenger_names: list[str] = Field(min_length=1)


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
    url: str


class ConfirmIn(BaseModel):
    session_id: str = Field(min_length=1, max_length=255)


class BookingOut(BaseModel):
    booking_ref: str
    status: str
    total_fare: Decimal
    tickets: list[TicketOut]
    # When an unpaid booking stops holding its seats, in server time.
    hold_expires_at: datetime | None = None


class AdminTicketOut(TicketOut):
    user_id: int
    user_email: str
    created_at: datetime


class ScanIn(BaseModel):
    """The text stored in the passenger's QR code."""

    code: str = Field(min_length=1, max_length=200)


class ScanOut(BaseModel):
    """`admitted` is the first successful scan. `already_used` means a staff
    phone already checked this ticket in, so the same code must not pass again."""

    result: str
    ticket: AdminTicketOut


class SavedPassengerIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)


class SavedPassengerOut(BaseModel):
    id: int
    name: str

    model_config = {"from_attributes": True}


class FavouriteIn(BaseModel):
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
