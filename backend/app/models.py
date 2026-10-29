from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

ACTIVE_TICKET_STATUSES = ("reserved", "paid", "used")
TICKET_STATUSES = ("reserved", "paid", "cancelled", "used")


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_admin: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    tickets: Mapped[list["Ticket"]] = relationship(back_populates="user")


class Station(Base):
    __tablename__ = "stations"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(16), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)

    stops: Mapped[list["ScheduleStop"]] = relationship(back_populates="station")


class Train(Base):
    __tablename__ = "trains"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    capacity: Mapped[int] = mapped_column()
    # Seats 1..business_rows are business class (2+1). The rest are standard
    # (2+3 when there are 5 seats in a row, otherwise 2+2).
    business_rows: Mapped[int] = mapped_column(Integer, default=0)

    schedules: Mapped[list["Schedule"]] = relationship(back_populates="train")


class Schedule(Base):
    """One run of one train on one day. Its path lives in schedule_stops."""

    __tablename__ = "schedules"

    id: Mapped[int] = mapped_column(primary_key=True)
    train_id: Mapped[int] = mapped_column(ForeignKey("trains.id"), index=True)
    service_date: Mapped[date] = mapped_column(Date, index=True)

    train: Mapped[Train] = relationship(back_populates="schedules")
    stops: Mapped[list["ScheduleStop"]] = relationship(
        back_populates="schedule",
        order_by="ScheduleStop.seq",
        cascade="all, delete-orphan",
    )
    tickets: Mapped[list["Ticket"]] = relationship(back_populates="schedule")

    __table_args__ = (
        UniqueConstraint("train_id", "service_date", name="uq_schedule_train_day"),
    )

    @property
    def origin_stop(self) -> "ScheduleStop | None":
        return self.stops[0] if self.stops else None

    @property
    def destination_stop(self) -> "ScheduleStop | None":
        return self.stops[-1] if self.stops else None

    @property
    def depart_at(self) -> datetime | None:
        stop = self.origin_stop
        return stop.depart_at if stop else None

    @property
    def arrive_at(self) -> datetime | None:
        stop = self.destination_stop
        return stop.arrive_at if stop else None


class ScheduleStop(Base):
    """A station this run calls at. `seq` orders the path: 0, 1, 2, ...

    `fare_from_origin` is the cumulative fare from the first stop, so the fare
    for any segment is a subtraction (see `segment_fare`).
    """

    __tablename__ = "schedule_stops"

    id: Mapped[int] = mapped_column(primary_key=True)
    schedule_id: Mapped[int] = mapped_column(ForeignKey("schedules.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    arrive_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    depart_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    fare_from_origin: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("0.00"))

    schedule: Mapped[Schedule] = relationship(back_populates="stops")
    station: Mapped[Station] = relationship(back_populates="stops")

    __table_args__ = (
        UniqueConstraint("schedule_id", "seq", name="uq_stop_schedule_seq"),
        UniqueConstraint("schedule_id", "station_id", name="uq_stop_schedule_station"),
    )


class Ticket(Base):
    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    schedule_id: Mapped[int] = mapped_column(ForeignKey("schedules.id"), index=True)
    board_stop_id: Mapped[int] = mapped_column(ForeignKey("schedule_stops.id"), index=True)
    alight_stop_id: Mapped[int] = mapped_column(ForeignKey("schedule_stops.id"), index=True)
    seat_no: Mapped[str] = mapped_column(String(8))
    passenger_name: Mapped[str] = mapped_column(String(128))
    fare: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    status: Mapped[str] = mapped_column(String(16), default="reserved", index=True)
    booking_ref: Mapped[str] = mapped_column(String(32), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user: Mapped[User] = relationship(back_populates="tickets")
    schedule: Mapped[Schedule] = relationship(back_populates="tickets")
    board_stop: Mapped[ScheduleStop] = relationship(foreign_keys=[board_stop_id])
    alight_stop: Mapped[ScheduleStop] = relationship(foreign_keys=[alight_stop_id])


class Booking(Base):
    """One checkout, shared by every ticket with the same booking_ref.

    Contact details, the Stripe payment, and the refund live here rather than
    copied onto each seat. checkout_session_ids lists every Checkout Session
    started for this booking, so a succeeded charge can be fulfilled or refunded
    when the browser never returned and the webhook secret is unset. The email
    timestamps are the once-only claims.
    """

    __tablename__ = "bookings"

    id: Mapped[int] = mapped_column(primary_key=True)
    booking_ref: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    contact_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    contact_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    payment_intent_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    checkout_session_ids: Mapped[str | None] = mapped_column(Text, nullable=True)
    refund_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    refund_amount: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    reserved_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    paid_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user: Mapped[User] = relationship()


class BookingEvent(Base):
    """One thing that happened to a booking. The API inserts rows and does not update them.

    `event` is held, paid, cancelled, hold_expired, or checked_in.
    `actor_user_id` is the passenger or the staff member. It is null when the
    hold sweeper releases the seats, because nobody clicked anything.
    `detail` is a short sentence, for example "Held seat 01A".
    """

    __tablename__ = "booking_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    booking_ref: Mapped[str] = mapped_column(String(32), index=True)
    event: Mapped[str] = mapped_column(String(32))
    actor_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    detail: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), index=True)

    actor: Mapped[User | None] = relationship(foreign_keys=[actor_user_id])


def segment_fare(board: ScheduleStop, alight: ScheduleStop) -> Decimal:
    return Decimal(alight.fare_from_origin) - Decimal(board.fare_from_origin)


STANDARD_LETTERS = "ABCD"
BUSINESS_LETTERS = "ACF"
SECOND_CLASS_LETTERS = "ABCDF"
SEAT_CLASSES = ("standard", "business")


def _second_class_letters(remaining: int) -> str:
    """2+3 when it uses every seat, otherwise 2+2.

    A width that leaves seats over would make the train shorter than its
    capacity, so the search would advertise seats that cannot be booked.
    """
    if remaining % len(SECOND_CLASS_LETTERS) == 0:
        return SECOND_CLASS_LETTERS
    return STANDARD_LETTERS


def seat_plan(capacity: int, business_rows: int = 0) -> list[tuple[str, str]]:
    """(seat label, class) for a train, front rows first.

    Business rows use the 2+1 layout (A window, C aisle, F window). The
    remaining seats are second class: 2+3 where that fills them exactly, and
    2+2 otherwise, which is what every train used before seat classes existed.
    """
    seats: list[tuple[str, str]] = []
    row = 1
    for _ in range(business_rows):
        if len(seats) + len(BUSINESS_LETTERS) > capacity:
            break
        seats.extend((f"{row:02d}{letter}", "business") for letter in BUSINESS_LETTERS)
        row += 1

    letters = _second_class_letters(capacity - len(seats))
    while len(seats) < capacity:
        for letter in letters:
            if len(seats) >= capacity:
                break
            seats.append((f"{row:02d}{letter}", "standard"))
        row += 1
    return seats


def seat_labels(capacity: int, business_rows: int = 0) -> list[str]:
    return [label for label, _ in seat_plan(capacity, business_rows)]


class IdempotencyRecord(Base):
    """The answer already given for one Idempotency-Key, so a retry after a
    dropped connection gets the same booking instead of a second one."""

    __tablename__ = "idempotency_records"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    key: Mapped[str] = mapped_column(String(64))
    method: Mapped[str] = mapped_column(String(8))
    path: Mapped[str] = mapped_column(String(255))
    request_hash: Mapped[str] = mapped_column(String(64))
    status_code: Mapped[int] = mapped_column(Integer)
    response_body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    __table_args__ = (UniqueConstraint("user_id", "key", name="uq_idempotency_user_key"),)


class SavedPassenger(Base):
    __tablename__ = "saved_passengers"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_saved_passenger"),)


class Favourite(Base):
    """A train the user wants on the home screen. It is a route, not one run,
    so it stays useful on later dates."""

    __tablename__ = "favourites"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    train_code: Mapped[str] = mapped_column(String(32))
    origin: Mapped[str] = mapped_column(String(16))
    destination: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("user_id", "train_code", "origin", "destination", name="uq_favourite"),
    )


class SearchHistory(Base):
    __tablename__ = "search_history"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    origin: Mapped[str] = mapped_column(String(16))
    destination: Mapped[str] = mapped_column(String(16))
    travel_date: Mapped[date] = mapped_column(Date)
    searched_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class UserPreference(Base):
    """The stations last chosen on the home screen, one row per user."""

    __tablename__ = "user_preferences"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    origin: Mapped[str] = mapped_column(String(16))
    destination: Mapped[str] = mapped_column(String(16))
