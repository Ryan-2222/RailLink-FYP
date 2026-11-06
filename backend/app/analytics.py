"""Admin sales figures for a range of service dates.

Seats are counted per hop, the ride from one stop to the next. A paid or
checked-in ticket occupies every hop between where the passenger boards and
where they get off, so the same seat can be sold again on a later hop. That
overlap is the same rule as inventory.py. Holds and cancellations are not sales.

The booking pool uses READ COMMITTED. This report runs several statements, so
one connection is switched to REPEATABLE READ for those reads and put back
afterwards. InnoDB then serves every statement from one snapshot, and the next
booking still sees committed rows. The connection stays checked out until the
level is restored, including when a query fails. Committing a session after
SET SESSION would return that connection to the pool still on REPEATABLE READ.
"""

from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models import TICKET_STATUSES
from app.schemas import (
    AnalyticsDay,
    AnalyticsOut,
    AnalyticsRun,
    AnalyticsSegment,
    AnalyticsStationPair,
    AnalyticsStatusCount,
    AnalyticsSummary,
)

# Lead() walks the stops in order, so each row is one hop. The last stop has
# no next station and is dropped. A ticket covers the hop when it boards
# before the hop ends and alights after the hop starts.
_SEGMENTS_SQL = """
WITH hops AS (
    SELECT
        ss.schedule_id,
        ss.seq AS from_seq,
        LEAD(ss.seq) OVER (PARTITION BY ss.schedule_id ORDER BY ss.seq) AS to_seq,
        ss.station_id AS from_station_id,
        LEAD(ss.station_id) OVER (PARTITION BY ss.schedule_id ORDER BY ss.seq) AS to_station_id
    FROM schedule_stops ss
    JOIN schedules s ON s.id = ss.schedule_id
    WHERE s.service_date BETWEEN :from_date AND :to_date
)
SELECT
    sch.id AS schedule_id,
    tr.code AS train_code,
    tr.capacity AS capacity,
    sch.service_date AS service_date,
    origin_station.code AS origin_code,
    origin_station.name AS origin_name,
    dest_station.code AS destination_code,
    dest_station.name AS destination_name,
    COUNT(
        CASE
            WHEN board.seq < h.to_seq AND alight.seq > h.from_seq THEN t.id
        END
    ) AS seats_sold
FROM hops h
JOIN schedules sch ON sch.id = h.schedule_id
JOIN trains tr ON tr.id = sch.train_id
JOIN stations origin_station ON origin_station.id = h.from_station_id
JOIN stations dest_station ON dest_station.id = h.to_station_id
LEFT JOIN tickets t
    ON t.schedule_id = h.schedule_id
   AND t.status IN ('paid', 'used')
LEFT JOIN schedule_stops board ON board.id = t.board_stop_id
LEFT JOIN schedule_stops alight ON alight.id = t.alight_stop_id
WHERE h.to_seq IS NOT NULL
GROUP BY
    sch.id,
    tr.code,
    tr.capacity,
    sch.service_date,
    h.from_seq,
    origin_station.code,
    origin_station.name,
    dest_station.code,
    dest_station.name
ORDER BY sch.service_date, tr.code, sch.id, h.from_seq
"""

# One row per calendar day, including days when nothing ran, so a chart does
# not skip a quiet Tuesday. Revenue is the fare stored on the ticket.
_DAYS_SQL = """
WITH RECURSIVE days AS (
    SELECT CAST(:from_date AS DATE) AS service_date
    UNION ALL
    SELECT service_date + INTERVAL 1 DAY
    FROM days
    WHERE service_date < CAST(:to_date AS DATE)
)
SELECT
    d.service_date AS service_date,
    COALESCE(SUM(CASE WHEN t.status IN ('paid', 'used') THEN t.fare ELSE 0 END), 0) AS revenue
FROM days d
LEFT JOIN schedules s ON s.service_date = d.service_date
LEFT JOIN tickets t ON t.schedule_id = s.id
GROUP BY d.service_date
ORDER BY d.service_date
"""

_PAIRS_SQL = """
SELECT
    origin_station.code AS origin_code,
    origin_station.name AS origin_name,
    dest_station.code AS destination_code,
    dest_station.name AS destination_name,
    COUNT(*) AS tickets,
    COALESCE(SUM(t.fare), 0) AS revenue
FROM tickets t
JOIN schedules s ON s.id = t.schedule_id
JOIN schedule_stops board ON board.id = t.board_stop_id
JOIN schedule_stops alight ON alight.id = t.alight_stop_id
JOIN stations origin_station ON origin_station.id = board.station_id
JOIN stations dest_station ON dest_station.id = alight.station_id
WHERE s.service_date BETWEEN :from_date AND :to_date
  AND t.status IN ('paid', 'used')
GROUP BY
    origin_station.id,
    origin_station.code,
    origin_station.name,
    dest_station.id,
    dest_station.code,
    dest_station.name
ORDER BY revenue DESC, tickets DESC, origin_station.code, dest_station.code
"""

_STATUS_SQL = """
SELECT t.status AS status, COUNT(*) AS ticket_count
FROM tickets t
JOIN schedules s ON s.id = t.schedule_id
WHERE s.service_date BETWEEN :from_date AND :to_date
GROUP BY t.status
"""


def utc_today(db: Session) -> date:
    """The database clock's calendar day, which the app treats as UTC."""
    value = db.execute(text("SELECT UTC_DATE()")).scalar()
    return _as_date(value)


def build_analytics(db: Session, from_date: date, to_date: date) -> AnalyticsOut:
    # A Session commit releases its connection. The four reads share one
    # connection taken from the same pool, then that connection is closed.
    connection = db.get_bind().connect()
    try:
        _set_isolation(connection, "REPEATABLE READ")
        try:
            params = {"from_date": from_date, "to_date": to_date}
            segments = connection.execute(text(_SEGMENTS_SQL), params).mappings().all()
            days = connection.execute(text(_DAYS_SQL), params).mappings().all()
            pairs = connection.execute(text(_PAIRS_SQL), params).mappings().all()
            statuses = connection.execute(text(_STATUS_SQL), params).mappings().all()
            return _assemble(segments, days, pairs, statuses, from_date, to_date)
        finally:
            _set_isolation(connection, "READ COMMITTED")
    finally:
        connection.close()


def _set_isolation(connection, level: str) -> None:
    """Set the session isolation level on a connection that stays checked out.

    MySQL only applies the new level to the next transaction, and SQLAlchemy
    will not change it while a transaction is already open. Roll back the
    snapshot (the report does not write), then let the dialect issue
    SET SESSION. Closing the connection resets the level again, so a failure
    while restoring still returns READ COMMITTED to the pool.
    """
    if connection.dialect.name != "mysql":
        return
    if connection.in_transaction():
        connection.rollback()
    connection.execution_options(isolation_level=level)


def _assemble(segment_rows, day_rows, pair_rows, status_rows, from_date: date, to_date: date) -> AnalyticsOut:
    runs = _runs(segment_rows)
    sold_by_day: dict[date, int] = {}
    for run in runs:
        sold_by_day[run.service_date] = sold_by_day.get(run.service_date, 0) + run.seats_sold

    days = [
        AnalyticsDay(
            service_date=_as_date(row["service_date"]),
            revenue=_money(row["revenue"]),
            seats_sold=sold_by_day.get(_as_date(row["service_date"]), 0),
        )
        for row in day_rows
    ]
    pairs = [
        AnalyticsStationPair(
            origin_code=row["origin_code"],
            origin=row["origin_name"],
            destination_code=row["destination_code"],
            destination=row["destination_name"],
            tickets=int(row["tickets"]),
            revenue=_money(row["revenue"]),
        )
        for row in pair_rows
    ]

    counts = {status: 0 for status in TICKET_STATUSES}
    extra: list[AnalyticsStatusCount] = []
    for row in status_rows:
        status = row["status"]
        count = int(row["ticket_count"])
        if status in counts:
            counts[status] = count
        else:
            extra.append(AnalyticsStatusCount(status=status, count=count))
    by_status = [AnalyticsStatusCount(status=status, count=counts[status]) for status in TICKET_STATUSES]
    by_status.extend(extra)

    seats_sold = sum(run.seats_sold for run in runs)
    capacity = sum(run.capacity for run in runs)
    peak_seats = sum(run.fullest_segment.seats_sold for run in runs)
    revenue = sum((day.revenue for day in days), Decimal("0.00"))

    return AnalyticsOut(
        from_date=from_date,
        to_date=to_date,
        summary=AnalyticsSummary(
            revenue=_money(revenue),
            seats_sold=seats_sold,
            run_count=len(runs),
            load_factor=_factor(peak_seats, capacity),
            tickets_by_status=by_status,
        ),
        revenue_by_day=days,
        revenue_by_station_pair=pairs,
        runs=runs,
    )


def _runs(rows) -> list[AnalyticsRun]:
    grouped: list[list] = []
    for row in rows:
        if not grouped or grouped[-1][0]["schedule_id"] != row["schedule_id"]:
            grouped.append([row])
        else:
            grouped[-1].append(row)

    runs: list[AnalyticsRun] = []
    for group in grouped:
        first = group[0]
        capacity = int(first["capacity"])
        segments = [
            AnalyticsSegment(
                origin_code=row["origin_code"],
                origin=row["origin_name"],
                destination_code=row["destination_code"],
                destination=row["destination_name"],
                seats_sold=int(row["seats_sold"] or 0),
                load_factor=_factor(int(row["seats_sold"] or 0), capacity),
            )
            for row in group
        ]
        # Rows arrive in stop order, and max() keeps the first tie, so the
        # earliest hop wins when two hops are equally full.
        fullest = max(segments, key=lambda segment: segment.seats_sold)
        last = segments[-1]
        runs.append(
            AnalyticsRun(
                schedule_id=int(first["schedule_id"]),
                train_code=first["train_code"],
                service_date=_as_date(first["service_date"]),
                origin_code=segments[0].origin_code,
                origin=segments[0].origin,
                destination_code=last.destination_code,
                destination=last.destination,
                capacity=capacity,
                seats_sold=sum(segment.seats_sold for segment in segments),
                load_factor=fullest.load_factor,
                fullest_segment=fullest,
                segments=segments,
            )
        )
    return runs


def _factor(seats: int, capacity: int) -> Decimal:
    if capacity <= 0:
        return Decimal("0.0000")
    return (Decimal(seats) / Decimal(capacity)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)


def _money(value) -> Decimal:
    return Decimal(value or 0).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _as_date(value) -> date:
    if isinstance(value, datetime):
        return value.date()
    return value
