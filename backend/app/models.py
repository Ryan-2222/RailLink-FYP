from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Date, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

ACTIVE_TICKET_STATUSES = ("reserved", "paid")
TICKET_STATUSES = ("reserved", "paid", "cancelled")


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


def segment_fare(board: ScheduleStop, alight: ScheduleStop) -> Decimal:
    return Decimal(alight.fare_from_origin) - Decimal(board.fare_from_origin)


def seat_labels(capacity: int) -> list[str]:
    # Sample Label: 01A, 01B, 01C, 01D
    letters = "ABCD"
    seats: list[str] = []
    row = 1
    while len(seats) < capacity:
        for letter in letters:
            if len(seats) >= capacity:
                break
            seats.append(f"{row:02d}{letter}")
        row += 1
    return seats
