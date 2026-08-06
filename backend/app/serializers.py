from app.models import Schedule, ScheduleStop, Ticket
from app.schemas import ScheduleOut, ScheduleStopOut, TicketOut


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


def ticket_out(ticket: Ticket) -> TicketOut:
    return TicketOut(
        id=ticket.id,
        schedule_id=ticket.schedule_id,
        seat_no=ticket.seat_no,
        passenger_name=ticket.passenger_name,
        origin=ticket.board_stop.station.name,
        destination=ticket.alight_stop.station.name,
        fare=ticket.fare,
        status=ticket.status,
        booking_ref=ticket.booking_ref,
    )
