"""The features the web client relies on: server time, the hold deadline,
idempotent retries, seat classes, and the signed-in user's saved data."""

import uuid

from app.models import seat_plan


def test_server_time_has_milliseconds(run):
    text = run.client.get("/time").json()["server_time"]

    assert text.endswith("+00:00") or text.endswith("Z")
    fraction = text.split(".", 1)[1]
    assert fraction[:3].isdigit()


def test_booking_reports_when_the_hold_ends(run):
    booking = run.client.post("/bookings", json=_body(run), headers=run.headers).json()

    assert booking["hold_expires_at"] is not None
    assert booking["hold_expires_at"].endswith("+00:00") or booking["hold_expires_at"].endswith("Z")
    listed = next(
        row for row in run.client.get("/bookings", headers=run.headers).json() if row["booking_ref"] == booking["booking_ref"]
    )
    assert listed["status"] == "reserved"
    assert listed["hold_expires_at"] == booking["hold_expires_at"]

    paid = run.client.post(f"/bookings/{booking['booking_ref']}/pay-mock", headers=run.headers).json()
    assert paid["hold_expires_at"] is None
    listed_paid = next(
        row for row in run.client.get("/bookings", headers=run.headers).json() if row["booking_ref"] == booking["booking_ref"]
    )
    assert listed_paid["status"] == "paid"
    assert listed_paid["hold_expires_at"] is None


def test_admin_ticket_list_has_complete_ticket_details(run):
    booking = run.client.post("/bookings", json=_body(run), headers=run.headers).json()
    admin = _admin_user(run)

    response = admin["client"].get("/admin/tickets", headers=admin["headers"])

    assert response.status_code == 200, response.text
    ticket = next(row for row in response.json() if row["booking_ref"] == booking["booking_ref"])
    assert ticket["train_code"].startswith("T")
    assert ticket["service_date"]
    assert ticket["depart_at"].endswith("08:00:00")
    assert ticket["arrive_at"].endswith("09:00:00")


def test_admin_can_check_in_paid_ticket_once(run):
    booking = run.client.post("/bookings", json=_body(run), headers=run.headers).json()
    run.client.post(f"/bookings/{booking['booking_ref']}/pay-mock", headers=run.headers)
    admin = _admin_user(run)
    ticket_id = booking["tickets"][0]["id"]

    first = admin["client"].post(f"/admin/tickets/{ticket_id}/check-in", headers=admin["headers"])
    second = admin["client"].post(f"/admin/tickets/{ticket_id}/check-in", headers=admin["headers"])

    assert first.status_code == 200, first.text
    assert first.json()["status"] == "used"
    assert second.status_code == 200, second.text
    assert second.json()["status"] == "used"


def test_ticket_carries_the_train_and_the_times(run):
    ticket = run.client.post("/bookings", json=_body(run), headers=run.headers).json()["tickets"][0]

    assert ticket["train_code"].startswith("T")
    assert ticket["depart_at"].endswith("08:00:00")
    assert ticket["arrive_at"].endswith("09:00:00")
    assert ticket["seat_class"] == "standard"


def test_the_same_idempotency_key_books_once(run):
    key = {"Idempotency-Key": str(uuid.uuid4())}
    first = run.client.post("/bookings", json=_body(run), headers={**run.headers, **key})
    second = run.client.post("/bookings", json=_body(run), headers={**run.headers, **key})

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers["idempotent-replayed"] == "true"
    assert first.json()["booking_ref"] == second.json()["booking_ref"]
    assert len(run.client.get("/bookings", headers=run.headers).json()) == 1


def test_reusing_a_key_for_a_different_request_is_rejected(run):
    key = {"Idempotency-Key": str(uuid.uuid4())}
    run.client.post("/bookings", json=_body(run, seat="01A"), headers={**run.headers, **key})

    other = run.client.post("/bookings", json=_body(run, seat="01B"), headers={**run.headers, **key})

    assert other.status_code == 422, other.text


def test_a_failed_request_is_replayed_too(run):
    # 01B does not exist once the front row is business class (A, C, F).
    key = {"Idempotency-Key": str(uuid.uuid4())}
    body = _body(run, seat="01B")
    _set_business_rows(run, 1)
    try:
        first = run.client.post("/bookings", json=body, headers={**run.headers, **key})
        second = run.client.post("/bookings", json=body, headers={**run.headers, **key})
    finally:
        _set_business_rows(run, 0)

    assert first.status_code == 400, first.text
    assert second.status_code == 400, second.text
    assert second.headers["idempotent-replayed"] == "true"


def test_the_layout_uses_every_seat(run):
    # 16 is not divisible by 5, so it stays 2+2 and keeps all 16 seats.
    assert [label for label, _ in seat_plan(16, 0)] == [
        "01A", "01B", "01C", "01D", "02A", "02B", "02C", "02D",
        "03A", "03B", "03C", "03D", "04A", "04B", "04C", "04D",
    ]
    # 20 divides by 5, so it becomes 2+3.
    assert [label for label, _ in seat_plan(20, 0)][:6] == ["01A", "01B", "01C", "01D", "01F", "02A"]
    assert len(seat_plan(20, 0)) == 20

    # Two business rows take six seats. The ten left divide by 5, so 2+3.
    plan = seat_plan(16, 2)
    assert plan[:6] == [
        ("01A", "business"), ("01C", "business"), ("01F", "business"),
        ("02A", "business"), ("02C", "business"), ("02F", "business"),
    ]
    assert [label for label, _ in plan[6:]] == [
        "03A", "03B", "03C", "03D", "03F", "04A", "04B", "04C", "04D", "04F",
    ]
    assert len(plan) == 16


def test_a_party_of_nine_can_be_searched_and_held(run):
    from app.models import seat_labels

    created = _create_train(run, capacity=9, business_rows=0, code=f"P{run.train_id}")
    schedule = run.client.get(f"/schedules/{created['schedule_id']}", headers=run.headers).json()
    day = schedule["service_date"]
    seats = seat_labels(9)
    assert len(seats) == 9
    origin = run.station_name["A"]
    destination = run.station_name["C"]

    def listed(path: str, passengers: int):
        response = run.client.get(
            path,
            params={"origin": origin, "destination": destination, "date": day, "passengers": passengers},
        )
        assert response.status_code == 200, response.text
        return response.json()

    def includes(rows: list, schedule_id: int) -> bool:
        for row in rows:
            if row.get("schedule_id") == schedule_id:
                return True
            for leg in row.get("legs") or []:
                if leg.get("schedule_id") == schedule_id:
                    return True
        return False

    for path in ("/schedules/search", "/journeys/search"):
        assert includes(listed(path, 9), created["schedule_id"])
        for count in (0, 10):
            refused = run.client.get(
                path,
                params={"origin": origin, "destination": destination, "date": day, "passengers": count},
            )
            assert refused.status_code == 422, refused.text

    one = run.client.post(
        "/bookings",
        json={
            "schedule_id": created["schedule_id"],
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": [seats[0]],
            "passenger_names": ["Passenger 1"],
        },
        headers=run.headers,
    )
    assert one.status_code == 201, one.text
    assert not includes(listed("/schedules/search", 9), created["schedule_id"])
    assert includes(listed("/journeys/search", 8), created["schedule_id"])

    cancelled = run.client.post(f"/bookings/{one.json()['booking_ref']}/cancel", headers=run.headers)
    assert cancelled.status_code == 200, cancelled.text

    party = run.client.post(
        "/bookings",
        json={
            "schedule_id": created["schedule_id"],
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": seats,
            "passenger_names": [f"Passenger {index + 1}" for index in range(9)],
        },
        headers=run.headers,
    )
    assert party.status_code == 201, party.text
    assert len(party.json()["tickets"]) == 9
    assert includes(listed("/journeys/search", 9), created["schedule_id"])

    empty = run.client.post(
        "/bookings",
        json={
            "schedule_id": created["schedule_id"],
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": [seats[0]],
            "passenger_names": [],
        },
        headers=run.headers,
    )
    assert empty.status_code == 422, empty.text


def test_the_seat_map_marks_business_rows(run):
    train = _create_train(run, capacity=16, business_rows=2)

    seats = run.client.get(
        f"/schedules/{train['schedule_id']}/seats",
        params={"board_station_id": run.station["A"], "alight_station_id": run.station["C"]},
        headers=run.headers,
    ).json()["seats"]

    assert [(s["seat_no"], s["seat_class"]) for s in seats[:4]] == [
        ("01A", "business"), ("01C", "business"), ("01F", "business"), ("02A", "business"),
    ]
    assert seats[-1]["seat_class"] == "standard"


def test_saved_passengers_ignore_a_repeated_name(run):
    first = run.client.post("/me/passengers", json={"name": " Chan "}, headers=run.headers)
    second = run.client.post("/me/passengers", json={"name": "chan"}, headers=run.headers)

    assert first.status_code == 201, first.text
    assert second.json()["id"] == first.json()["id"]
    assert len(run.client.get("/me/passengers", headers=run.headers).json()) == 1


def test_a_user_cannot_delete_someone_elses_passenger(run):
    other = _other_user(run)
    passenger = other["client"].post("/me/passengers", json={"name": "Private"}, headers=other["headers"]).json()

    response = run.client.delete(f"/me/passengers/{passenger['id']}", headers=run.headers)

    assert response.status_code == 404, response.text


def test_favourites_store_the_station_code(run):
    saved = run.client.put(
        "/me/favourites",
        json={"train_code": "g6531", "origin": run.station_name["A"], "destination": run.station_name["C"]},
        headers=run.headers,
    )

    assert saved.status_code == 200, saved.text
    assert saved.json()["origin"] == run.station_code["A"]
    assert saved.json()["train_code"] == "G6531"

    listed = run.client.get("/me/favourites", headers=run.headers).json()
    assert len(listed) == 1

    run.client.request(
        "DELETE",
        "/me/favourites",
        json={"train_code": "G6531", "origin": run.station_code["A"], "destination": run.station_code["C"]},
        headers=run.headers,
    )
    assert run.client.get("/me/favourites", headers=run.headers).json() == []


def test_staff_scan_admits_a_paid_ticket_once_and_keeps_the_seat(run):
    paid = _pay(run, "01A")
    ticket = paid["tickets"][0]
    code = ticket["ticket_code"]
    assert code.startswith("RAILLINK:2:")
    staff = _staff(run)

    first = staff.post("/admin/tickets/scan", json={"code": code})
    second = staff.post("/admin/tickets/scan", json={"code": code})
    # A 64-byte signature's last base64 character has unused bits, so changing
    # only that character can still verify. Flip one in the middle instead.
    sig_at = code.rfind(":") + 8
    forged_code = code[:sig_at] + ("A" if code[sig_at] != "A" else "B") + code[sig_at + 1 :]
    forged = staff.post("/admin/tickets/scan", json={"code": forged_code})
    passenger = run.client.post("/admin/tickets/scan", json={"code": code}, headers=run.headers)
    taken = run.client.post("/bookings", json=_body(run, seat="01A"), headers=run.headers)

    assert first.status_code == 200, first.text
    assert first.json()["result"] == "admitted"
    assert first.json()["ticket"]["status"] == "used"
    assert second.json()["result"] == "already_used"
    assert forged.status_code == 400, forged.text
    assert passenger.status_code == 403, passenger.text
    assert taken.status_code == 409, taken.text


def test_an_unsigned_code_is_refused_and_an_unpaid_ticket_has_none(run):
    reserved = run.client.post("/bookings", json=_body(run, seat="01C"), headers=run.headers).json()
    ticket = reserved["tickets"][0]
    assert ticket["ticket_code"] is None
    unsigned = "RAILLINK:2:{booking_ref}:{id}:{train_code}:{service_date}:{seat_no}:not-a-signature".format(**ticket)

    response = _staff(run).post("/admin/tickets/scan", json={"code": unsigned})

    assert response.status_code == 400, response.text
    assert ticket["status"] == "reserved"


def test_unknown_station_is_rejected(run):
    response = run.client.put(
        "/me/preferences",
        json={"origin": "NOWHERE", "destination": run.station_code["C"]},
        headers=run.headers,
    )

    assert response.status_code == 400, response.text


def test_concurrent_first_preference_and_saved_item_writes_succeed_without_500(run):
    """Two simultaneous first saves on a new account must never raise a duplicate-key 500."""
    import concurrent.futures
    import secrets
    import threading

    from fastapi.testclient import TestClient
    from app.db import SessionLocal
    from app.main import app
    from app.models import Favourite, SavedPassenger, UserPreference

    def _new_account(client: TestClient) -> tuple[int, dict[str, str]]:
        email = f"prefs-{secrets.token_hex(4)}@example.com"
        reg = client.post("/auth/register", json={"email": email, "password": "racepass1"})
        assert reg.status_code == 201, reg.text
        uid = reg.json()["id"]
        run.extra_user_ids.append(uid)
        login = client.post("/auth/login", json={"email": email, "password": "racepass1"})
        assert login.status_code == 200, login.text
        return uid, {"Authorization": f"Bearer {login.json()['access_token']}"}

    same_body = {"origin": run.station_code["A"], "destination": run.station_code["C"]}
    alt_body = {"origin": run.station_code["B"], "destination": run.station_code["A"]}

    with TestClient(app, raise_server_exceptions=False) as client, concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        # 1. Identical concurrent first preference writes on a brand-new account.
        uid_same, headers_same = _new_account(client)
        barrier = threading.Barrier(2)

        def _put_same(_):
            barrier.wait(timeout=10)
            return client.put("/me/preferences", json=same_body, headers=headers_same)

        replies = list(pool.map(_put_same, [0, 1]))
        assert [r.status_code for r in replies] == [200, 200], [r.text for r in replies]

        # 2. Different-value concurrent first preference writes stay atomic (never mixed pair).
        uid_diff, headers_diff = _new_account(client)
        barrier2 = threading.Barrier(2)

        def _put_diff(body):
            barrier2.wait(timeout=10)
            return client.put("/me/preferences", json=body, headers=headers_diff)

        replies2 = list(pool.map(_put_diff, [same_body, alt_body]))
        assert [r.status_code for r in replies2] == [200, 200], [r.text for r in replies2]
        assert [r.json() for r in replies2] == [same_body, alt_body]
        stored = client.get("/me/preferences", headers=headers_diff).json()
        assert (stored["origin"], stored["destination"]) in {
            (same_body["origin"], same_body["destination"]),
            (alt_body["origin"], alt_body["destination"]),
        }

        # 3. Concurrent duplicate saved passenger and favourite writes do not 500.
        barrier3 = threading.Barrier(2)

        def _add_pax(_):
            barrier3.wait(timeout=10)
            return client.post("/me/passengers", json={"name": "Race Companion"}, headers=headers_same)

        pax_replies = list(pool.map(_add_pax, [0, 1]))
        assert [r.status_code for r in pax_replies] == [201, 201], [r.text for r in pax_replies]

        assert pax_replies[0].json() == pax_replies[1].json()
        fav_body = {"train_code": f"T{run.station_code['A'][1:]}", "origin": run.station_code["A"], "destination": run.station_code["C"]}
        barrier4 = threading.Barrier(2)

        def _put_fav(_):
            barrier4.wait(timeout=10)
            return client.put("/me/favourites", json=fav_body, headers=headers_same)

        fav_replies = list(pool.map(_put_fav, [0, 1]))
        assert [r.status_code for r in fav_replies] == [200, 200], [r.text for r in fav_replies]
        assert fav_replies[0].json() == fav_replies[1].json()

    db = SessionLocal()
    try:
        assert db.query(UserPreference).filter(UserPreference.user_id == uid_same).count() == 1
        assert db.query(UserPreference).filter(UserPreference.user_id == uid_diff).count() == 1
        assert db.query(SavedPassenger).filter(SavedPassenger.user_id == uid_same).count() == 1
        assert db.query(Favourite).filter(Favourite.user_id == uid_same).count() == 1
    finally:
        db.close()


def test_concurrent_registration_claims_one_normalised_address(run):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from fastapi.testclient import TestClient

    from app.main import app

    address = f"trial-{uuid.uuid4().hex}@example.com"
    barrier = threading.Barrier(3)

    with TestClient(app, raise_server_exceptions=False) as client, ThreadPoolExecutor(max_workers=3) as pool:
        def register(email):
            barrier.wait(timeout=10)
            return client.post("/auth/register", json={"email": email, "password": "register1"})

        replies = list(pool.map(register, [address, address.upper(), f" {address} "]))
    users = [r.json() for r in replies if r.status_code == 201]
    run.extra_user_ids.extend(user["id"] for user in users)
    assert sorted(r.status_code for r in replies) == [201, 409, 409]
    assert users[0]["email"] == address


def test_registration_rejects_invalid_addresses_and_truncated_passwords(run):
    address = f"limit-{uuid.uuid4().hex}@example.com"
    for email in ("   ", "foo", "a@ @example.com"):
        response = run.client.post("/auth/register", json={"email": email, "password": "register1"})
        assert response.status_code == 422

    exact = {"email": address, "password": "鐵" * 24}
    longer = {**exact, "password": exact["password"] + "x"}
    rejected = run.client.post("/auth/register", json=longer)
    assert rejected.status_code == 422
    assert longer["password"] not in rejected.text
    accepted = run.client.post("/auth/register", json=exact)
    assert accepted.status_code == 201
    run.extra_user_ids.append(accepted.json()["id"])
    assert run.client.post("/auth/login", json=exact).status_code == 200
    assert run.client.post("/auth/login", json=longer).status_code == 401


def test_saved_items_reject_whitespace_only_identifiers(run):
    passenger = run.client.post("/me/passengers", json={"name": "  "}, headers=run.headers)
    favourite = run.client.put(
        "/me/favourites",
        json={"train_code": "   ", "origin": run.station_code["A"], "destination": run.station_code["C"]},
        headers=run.headers,
    )
    assert passenger.status_code == favourite.status_code == 422
    assert run.client.get("/me/passengers", headers=run.headers).json() == []
    assert run.client.get("/me/favourites", headers=run.headers).json() == []


def test_concurrent_search_history_returns_one_current_entry_per_pair(run):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from app.db import SessionLocal
    from app.models import SearchHistory

    barrier = threading.Barrier(4)
    pair = {"origin": run.station_code["A"], "destination": run.station_code["C"]}

    def search(day):
        barrier.wait(timeout=10)
        return run.client.post("/me/search-history", json={**pair, "date": day}, headers=run.headers)

    days = [f"2027-01-0{i}" for i in range(1, 5)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        replies = list(pool.map(search, days))

    assert sorted(r.status_code for r in replies) == [200, 200, 200, 201]
    for reply, day in zip(replies, days):
        assert [item["date"] for item in reply.json()] == [day]
    with SessionLocal() as db:
        stored = db.query(SearchHistory).filter_by(user_id=run.user_id).one()
        assert stored.travel_date.isoformat() in days
    assert run.client.delete("/me/search-history", headers=run.headers).status_code == 204
    assert run.client.get("/me/search-history", headers=run.headers).json() == []


def test_search_history_keeps_one_row_per_station_pair(run):
    body = {"origin": run.station_code["A"], "destination": run.station_code["C"], "date": "2026-11-01"}
    run.client.post("/me/search-history", json=body, headers=run.headers)
    again = run.client.post(
        "/me/search-history",
        json={**body, "date": "2026-11-02"},
        headers=run.headers,
    )

    assert again.status_code == 200, again.text
    assert len(again.json()) == 1
    assert again.json()[0]["date"] == "2026-11-02"


def _pay(run, seat: str) -> dict:
    booked = run.client.post("/bookings", json=_body(run, seat=seat), headers=run.headers)
    assert booked.status_code == 201, booked.text
    paid = run.client.post(f"/bookings/{booked.json()['booking_ref']}/pay-mock", headers=run.headers)
    assert paid.status_code == 200, paid.text
    return paid.json()


def _staff(run):
    import secrets

    from fastapi.testclient import TestClient

    from app.db import SessionLocal
    from app.main import app
    from app.models import User
    from app.security import hash_password

    email = f"staff-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("staffpass1"), is_admin=True)
    db.add(user)
    db.commit()
    run.extra_user_ids.append(user.id)
    db.close()

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "staffpass1"}).json()["access_token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


def _body(run, seat: str = "01A") -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["C"],
        "seat_nos": [seat],
        "passenger_names": ["Tester"],
    }


def _create_train(run, capacity: int, business_rows: int, code: str | None = None) -> dict:
    """A second train on the shared test run, removed with the fixture."""
    from datetime import datetime, time
    from decimal import Decimal

    from app.db import SessionLocal
    from app.models import Schedule, ScheduleStop, Train

    db = SessionLocal()
    try:
        service_date = db.get(Schedule, run.schedule_id).service_date
        train = Train(code=code or f"X{run.train_id}", capacity=capacity, business_rows=business_rows)
        db.add(train)
        db.flush()
        at = lambda h, m: datetime.combine(service_date, time(h, m))
        schedule = Schedule(train_id=train.id, service_date=service_date)
        schedule.stops = [
            ScheduleStop(station_id=run.station["A"], seq=0, depart_at=at(10, 0), fare_from_origin=Decimal("0")),
            ScheduleStop(station_id=run.station["C"], seq=1, arrive_at=at(11, 0), fare_from_origin=Decimal("80")),
        ]
        db.add(schedule)
        db.commit()
        run.extra_train_ids.append(train.id)
        run.extra_schedule_ids.append(schedule.id)
        return {"schedule_id": schedule.id}
    finally:
        db.close()


def _set_business_rows(run, rows: int) -> None:
    from app.db import SessionLocal
    from app.models import Train

    db = SessionLocal()
    try:
        db.get(Train, run.train_id).business_rows = rows
        db.commit()
    finally:
        db.close()


def _other_user(run) -> dict:
    import secrets

    from fastapi.testclient import TestClient

    from app.db import SessionLocal
    from app.main import app
    from app.models import User
    from app.security import hash_password

    email = f"other-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("otherpass1"), is_admin=False)
    db.add(user)
    db.commit()
    user_id = user.id
    db.close()
    run.extra_user_ids.append(user_id)

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "otherpass1"}).json()["access_token"]
    return {"client": client, "headers": {"Authorization": f"Bearer {token}"}}


def _admin_user(run) -> dict:
    import secrets

    from fastapi.testclient import TestClient

    from app.db import SessionLocal
    from app.main import app
    from app.models import User
    from app.security import hash_password

    email = f"admin-{secrets.token_hex(3)}@example.com"
    db = SessionLocal()
    user = User(email=email, password_hash=hash_password("adminpass1"), is_admin=True)
    db.add(user)
    db.commit()
    user_id = user.id
    db.close()
    run.extra_user_ids.append(user_id)

    client = TestClient(app)
    token = client.post("/auth/login", json={"email": email, "password": "adminpass1"}).json()["access_token"]
    return {"client": client, "headers": {"Authorization": f"Bearer {token}"}}
