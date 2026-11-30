"""Journeys with at most one change of train.

Stations are nodes. A train that calls at two stops, in order, is a directed
edge. Search returns the direct edges, plus paths of two edges that meet at
one station with time to change.
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal

# Long enough to walk between platforms, short enough that the wait is useful.
MIN_CONNECTION = timedelta(minutes=15)
MAX_CONNECTION = timedelta(hours=3)


@dataclass(frozen=True)
class Call:
    station_id: int
    station_name: str
    seq: int
    arrive_at: datetime | None
    depart_at: datetime | None
    fare_from_origin: Decimal


@dataclass(frozen=True)
class Service:
    schedule_id: int
    train_code: str
    service_date: date
    capacity: int
    path: str
    calls: tuple[Call, ...]


@dataclass(frozen=True)
class Ride:
    """One train between two of its stops."""

    service: Service
    board: Call
    alight: Call

    @property
    def fare(self) -> Decimal:
        return Decimal(self.alight.fare_from_origin) - Decimal(self.board.fare_from_origin)


@dataclass(frozen=True)
class PlannedJourney:
    rides: tuple[Ride, ...]

    @property
    def changes(self) -> int:
        return len(self.rides) - 1

    @property
    def depart_at(self) -> datetime | None:
        return self.rides[0].board.depart_at

    @property
    def arrive_at(self) -> datetime | None:
        return self.rides[-1].alight.arrive_at

    @property
    def interchange(self) -> str | None:
        if len(self.rides) < 2:
            return None
        return self.rides[0].alight.station_name

    @property
    def wait(self) -> timedelta | None:
        if len(self.rides) < 2:
            return None
        arrive = self.rides[0].alight.arrive_at
        depart = self.rides[1].board.depart_at
        if arrive is None or depart is None:
            return None
        return depart - arrive


def wait_ok(arrive: datetime | None, depart: datetime | None) -> bool:
    """True when the next train leaves after the passenger can reach it."""
    if arrive is None or depart is None:
        return False
    gap = depart - arrive
    return MIN_CONNECTION <= gap <= MAX_CONNECTION


def visible_for_party(remainings: list[int | None], passengers: int) -> bool:
    """Keep a sold-out itinerary. Drop one that still has too few seats.

    Journey search and the schedules list both use this. A party size used to
    hide a run with nothing left, so the results page never received the
    journeys it already knows how to mark Sold out. A run that still has some
    seats, but fewer than the party, is left out.
    """
    counts: list[int] = []
    for remaining in remainings:
        if remaining is None:
            return False
        counts.append(remaining)
    if not counts:
        return False
    fewest = min(counts)
    return fewest == 0 or fewest >= passengers


def plan_journeys(
    services: list[Service],
    origin_id: int,
    destination_id: int,
) -> list[PlannedJourney]:
    if origin_id == destination_id:
        return []
    found = [
        *_directs(services, origin_id, destination_id),
        *_transfers(services, origin_id, destination_id),
    ]
    return sorted(found, key=_rank)


def _at(service: Service, station_id: int) -> Call | None:
    for call in service.calls:
        if call.station_id == station_id:
            return call
    return None


def _directs(services: list[Service], origin_id: int, destination_id: int) -> list[PlannedJourney]:
    found: list[PlannedJourney] = []
    for service in services:
        board = _at(service, origin_id)
        alight = _at(service, destination_id)
        if board is None or alight is None or board.seq >= alight.seq:
            continue
        found.append(PlannedJourney((Ride(service, board, alight),)))
    return found


def _transfers(services: list[Service], origin_id: int, destination_id: int) -> list[PlannedJourney]:
    """One change. The same pair of trains is kept once, at the best station."""
    best: dict[tuple[int, int], PlannedJourney] = {}
    for first in services:
        origin = _at(first, origin_id)
        if origin is None:
            continue
        # Getting off a train that is going to the destination is not a change.
        carried = _at(first, destination_id)
        if carried is not None and carried.seq > origin.seq:
            continue
        for second in services:
            if second.schedule_id == first.schedule_id:
                continue
            destination = _at(second, destination_id)
            if destination is None:
                continue
            for change in first.calls:
                if change.seq <= origin.seq:
                    continue
                onward = _at(second, change.station_id)
                if onward is None or onward.seq >= destination.seq:
                    continue
                if not wait_ok(change.arrive_at, onward.depart_at):
                    continue
                journey = PlannedJourney(
                    (
                        Ride(first, origin, change),
                        Ride(second, onward, destination),
                    )
                )
                key = (first.schedule_id, second.schedule_id)
                current = best.get(key)
                if current is None or _better_change(journey, current):
                    best[key] = journey
    return list(best.values())


def _better_change(candidate: PlannedJourney, current: PlannedJourney) -> bool:
    """Prefer the shorter wait. If the waits match, change at the earlier stop."""
    candidate_wait = candidate.wait or timedelta.max
    current_wait = current.wait or timedelta.max
    if candidate_wait != current_wait:
        return candidate_wait < current_wait
    return candidate.rides[0].alight.seq < current.rides[0].alight.seq


def _rank(journey: PlannedJourney) -> tuple:
    """Earlier arrival first, then the shorter trip, then fewer changes."""
    arrive = journey.arrive_at or datetime.max
    depart = journey.depart_at
    if depart is not None and journey.arrive_at is not None:
        duration = (journey.arrive_at - depart).total_seconds()
    else:
        duration = float("inf")
    return (arrive, duration, journey.changes)
