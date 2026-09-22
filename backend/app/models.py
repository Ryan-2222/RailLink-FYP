from datetime import datetime
from decimal import Decimal

from sqlalchemy import DateTime, ForeignKey, Numeric, String, UniqueConstraint, func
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


class Train(Base):
    __tablename__ = "trains"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    capacity: Mapped[int] = mapped_column()

    schedules: Mapped[list["Schedule"]] = relationship(back_populates="train")


class Route(Base):
    __tablename__ = "routes"

    id: Mapped[int] = mapped_column(primary_key=True)
    origin: Mapped[str] = mapped_column(String(64), index=True)
    destination: Mapped[str] = mapped_column(String(64), index=True)

    schedules: Mapped[list["Schedule"]] = relationship(back_populates="route")

    __table_args__ = (UniqueConstraint("origin", "destination", name="uq_route_od"),)


class Schedule(Base):
    __tablename__ = "schedules"

    id: Mapped[int] = mapped_column(primary_key=True)
    train_id: Mapped[int] = mapped_column(ForeignKey("trains.id"), index=True)
    route_id: Mapped[int] = mapped_column(ForeignKey("routes.id"), index=True)
    depart_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    arrive_at: Mapped[datetime] = mapped_column(DateTime)
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2))

    train: Mapped[Train] = relationship(back_populates="schedules")
    route: Mapped[Route] = relationship(back_populates="schedules")
    tickets: Mapped[list["Ticket"]] = relationship(back_populates="schedule")


class Ticket(Base):
    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    schedule_id: Mapped[int] = mapped_column(ForeignKey("schedules.id"), index=True)
    seat_no: Mapped[str] = mapped_column(String(8))
    passenger_name: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(16), default="reserved", index=True)
    booking_ref: Mapped[str] = mapped_column(String(32), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user: Mapped[User] = relationship(back_populates="tickets")
    schedule: Mapped[Schedule] = relationship(back_populates="tickets")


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
