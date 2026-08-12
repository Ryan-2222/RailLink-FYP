from datetime import datetime, timedelta, timezone

from app.config import settings
from app.models import Schedule, ScheduleStop, Ticket, seat_plan
from app.schemas import ScheduleOut, ScheduleStopOut, TicketOut
from app.ticketsign import ticket_code


def stop_out(stop: ScheduleStop) -> ScheduleStopOut:
    return ScheduleStopOut(
        id=stop.id,
        seq=stop.seq,
        station_id=stop.station_id,
        station_code=stop.station.code,
        station_name=stop.station.name,
        arrive_at=stop.arrive_at,
        depart_at=stop.depart_at,
        fare_from_origin=stop.fare_from_origin,
    )


def schedule_path(schedule: Schedule) -> str:
    return " - ".join(stop.station.name for stop in schedule.stops)


def schedule_out(schedule: Schedule) -> ScheduleOut:
    origin = schedule.origin_stop
    destination = schedule.destination_stop
    return ScheduleOut(
        id=schedule.id,
        train_id=schedule.train_id,
        train_code=schedule.train.code,
        service_date=schedule.service_date,
        origin=origin.station.name if origin else "",
        destination=destination.station.name if destination else "",
        depart_at=schedule.depart_at,
        arrive_at=schedule.arrive_at,
        stops=[stop_out(stop) for stop in schedule.stops],
    )


def seat_class_of(schedule: Schedule, seat_no: str) -> str:
    for label, seat_class in seat_plan(schedule.train.capacity, schedule.train.business_rows):
        if label == seat_no:
            return seat_class
    return "standard"


def ticket_out(ticket: Ticket) -> TicketOut:
    schedule = ticket.schedule
    return TicketOut(
        id=ticket.id,
        schedule_id=ticket.schedule_id,
        train_code=schedule.train.code,
        service_date=schedule.service_date,
        seat_no=ticket.seat_no,
        seat_class=seat_class_of(schedule, ticket.seat_no),
        passenger_name=ticket.passenger_name,
        origin=ticket.board_stop.station.name,
        destination=ticket.alight_stop.station.name,
        depart_at=ticket.board_stop.depart_at,
        arrive_at=ticket.alight_stop.arrive_at,
        fare=ticket.fare,
        status=ticket.status,
        booking_ref=ticket.booking_ref,
        ticket_code=ticket_code(ticket),
    )


def hold_expires_at(tickets: list[Ticket]) -> datetime | None:
    """When the server will release an unpaid booking, or None once it is settled."""
    if any(ticket.status != "reserved" for ticket in tickets):
        return None
    created = min(ticket.created_at for ticket in tickets)
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return created + timedelta(minutes=settings.hold_minutes)
