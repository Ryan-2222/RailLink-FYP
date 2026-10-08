"""Passenger search keeps a journey that has no seats left.

The results page says Sold out when remaining_seats is 0. That card never
appears if search drops those journeys for a party of one.
"""

from app.journeys import visible_for_party


def test_a_sold_out_itinerary_stays_and_a_short_one_does_not():
    assert visible_for_party([0], 1) is True
    assert visible_for_party([0], 5) is True
    assert visible_for_party([4, 0], 1) is True
    assert visible_for_party([1], 1) is True
    assert visible_for_party([1], 2) is False
    assert visible_for_party([4, 2], 3) is False
    assert visible_for_party([4, 2], 2) is True
    assert visible_for_party([None], 1) is False
    assert visible_for_party([], 1) is False


def test_passenger_search_keeps_a_sold_out_journey(run):
    schedule = run.client.get(f"/schedules/{run.schedule_id}", headers=run.headers).json()
    day = schedule["service_date"]
    filled = run.client.post(
        "/bookings",
        json={
            "schedule_id": run.schedule_id,
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": ["01A", "01B", "01C", "01D"],
            "passenger_names": ["A", "B", "C", "D"],
        },
        headers=run.headers,
    )
    assert filled.status_code == 201, filled.text

    for party in (1, 2):
        found = _journeys(run, day, party)
        direct = _direct(found, run.schedule_id)
        assert direct is not None
        assert direct["legs"][0]["remaining_seats"] == 0

        listed = run.client.get(
            "/schedules/search",
            params={
                "origin": run.station_name["A"],
                "destination": run.station_name["C"],
                "date": day,
                "passengers": party,
            },
        )
        assert listed.status_code == 200, listed.text
        segment = next(row for row in listed.json() if row["schedule_id"] == run.schedule_id)
        assert segment["remaining_seats"] == 0


def test_passenger_search_drops_a_journey_with_too_few_seats_left(run):
    schedule = run.client.get(f"/schedules/{run.schedule_id}", headers=run.headers).json()
    day = schedule["service_date"]
    held = run.client.post(
        "/bookings",
        json={
            "schedule_id": run.schedule_id,
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": ["01A", "01B", "01C"],
            "passenger_names": ["A", "B", "C"],
        },
        headers=run.headers,
    )
    assert held.status_code == 201, held.text

    hidden = _journeys(run, day, 2)
    assert _direct(hidden, run.schedule_id) is None

    shown = _journeys(run, day, 1)
    direct = _direct(shown, run.schedule_id)
    assert direct is not None
    assert direct["legs"][0]["remaining_seats"] == 1


def _journeys(run, day: str, passengers: int) -> list[dict]:
    response = run.client.get(
        "/journeys/search",
        params={
            "origin": run.station_code["A"],
            "destination": run.station_code["C"],
            "date": day,
            "passengers": passengers,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def _direct(rows: list[dict], schedule_id: int) -> dict | None:
    return next(
        (row for row in rows if row["changes"] == 0 and row["legs"][0]["schedule_id"] == schedule_id),
        None,
    )
