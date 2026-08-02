from datetime import datetime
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


class TrainIn(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    capacity: int = Field(gt=0, le=200)


class TrainOut(BaseModel):
    id: int
    code: str
    capacity: int

    model_config = {"from_attributes": True}


class RouteIn(BaseModel):
    origin: str = Field(min_length=1, max_length=64)
    destination: str = Field(min_length=1, max_length=64)


class RouteOut(BaseModel):
    id: int
    origin: str
    destination: str

    model_config = {"from_attributes": True}


class ScheduleIn(BaseModel):
    train_id: int
    route_id: int
    depart_at: datetime
    arrive_at: datetime
    price: Decimal = Field(gt=0)


class ScheduleOut(BaseModel):
    id: int
    train_id: int
    route_id: int
    train_code: str
    origin: str
    destination: str
    depart_at: datetime
    arrive_at: datetime
    price: Decimal
    remaining_seats: int | None = None

    model_config = {"from_attributes": True}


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
    seat_nos: list[str] = Field(min_length=1)
    passenger_names: list[str] = Field(min_length=1)


class TicketOut(BaseModel):
    id: int
    schedule_id: int
    seat_no: str
    passenger_name: str
    status: str
    booking_ref: str

    model_config = {"from_attributes": True}


class BookingOut(BaseModel):
    booking_ref: str
    status: str
    tickets: list[TicketOut]


class AdminTicketOut(TicketOut):
    user_id: int
    user_email: str
    created_at: datetime

