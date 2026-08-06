from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, Field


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


class TrainOut(BaseModel):
    id: int
    code: str
    capacity: int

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
    seat_no: str
    passenger_name: str
    origin: str
    destination: str
    fare: Decimal
    status: str
    booking_ref: str


class BookingOut(BaseModel):
    booking_ref: str
    status: str
    total_fare: Decimal
    tickets: list[TicketOut]


class AdminTicketOut(TicketOut):
    user_id: int
    user_email: str
    created_at: datetime
