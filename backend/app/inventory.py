"""Seat availability rules.

A seat is only occupied between the stop where a passenger boards and the stop
where they alight, not for the whole run. Two journeys on the same run clash
only when those ranges overlap:

    existing.board_seq < wanted.alight_seq AND wanted.board_seq < existing.alight_seq

On a run stopping at 0 Hong Kong, 1 Futian, 2 Shenzhen North, 3 Humen,
4 Guangzhou South, seat 01A can be sold twice: Hong Kong to Shenzhen North
(0-2) and Shenzhen North to Guangzhou South (2-4). Futian to Humen (1-3)
overlaps both and is refused.
"""

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.models import ACTIVE_TICKET_STATUSES, ScheduleStop, Ticket


def overlaps_segment(board_seq: int, alight_seq: int):
    """Filter for tickets whose journey shares track with board_seq..alight_seq."""
    existing_board = aliased(ScheduleStop)
    existing_alight = aliased(ScheduleStop)
    return (
        select(1)
        .where(
            existing_board.id == Ticket.board_stop_id,
            existing_alight.id == Ticket.alight_stop_id,
            existing_board.seq < alight_seq,
            existing_alight.seq > board_seq,
        )
        .exists()
    )


def taken_seats(
    db: Session,
    schedule_id: int,
    board_seq: int | None = None,
    alight_seq: int | None = None,
) -> set[str]:
    """Seats unavailable on that segment, or on the whole run if none is given."""
    query = db.query(Ticket.seat_no).filter(
        Ticket.schedule_id == schedule_id,
        Ticket.status.in_(ACTIVE_TICKET_STATUSES),
    )
    if board_seq is not None and alight_seq is not None:
        query = query.filter(overlaps_segment(board_seq, alight_seq))
    return {row[0] for row in query.all()}


def seats_sold_on_segment(db: Session, schedule_id: int, board_seq: int, alight_seq: int) -> int:
    return (
        db.query(func.count(Ticket.id))
        .filter(
            Ticket.schedule_id == schedule_id,
            Ticket.status.in_(ACTIVE_TICKET_STATUSES),
            overlaps_segment(board_seq, alight_seq),
        )
        .scalar()
        or 0
    )
