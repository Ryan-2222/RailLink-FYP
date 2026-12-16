"""Search cache, queued booking and the waiting room on disposable Redis."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import pytest
from jose import jwt

from app import redis_client, waiting_room
from app.booking_queue import ack, claim_idle, enqueue, load_job, read_new
from app.booking_worker import apply_message, process_batch
from app.config import settings
from app.db import SessionLocal
from app.models import Ticket
from app.redis_client import RedisDown


def _clear_queue_keys(client):
    for pattern in ("waiting:*", "raillink:*", "search:*"):
        keys = list(client.scan_iter(match=pattern))
        if keys:
            client.delete(*keys)


@pytest.fixture
def redis_up(monkeypatch):
    url = os.getenv("TEST_REDIS_URL")
    if not url:
        pytest.skip("Use scripts/test-stack.py for Redis tests")
    monkeypatch.setattr(settings, "redis_url", url.removesuffix("/0") + "/15")
    redis_client.reset()
    try:
        redis_client.call(lambda client: client.ping())
    except RedisDown:
        pytest.fail("The configured test Redis instance is not running")
    redis_client.call(_clear_queue_keys)
    yield
    try:
        redis_client.call(_clear_queue_keys)
    except RedisDown:
        pass
    redis_client.reset()


def _body(run, seat="01A", name="Ada Lovelace"):
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["C"],
        "seat_nos": [seat],
        "passenger_names": [name],
    }


def _count(schedule_id: int) -> int:
    db = SessionLocal()
    try:
        return (
            db.query(Ticket)
            .filter(Ticket.schedule_id == schedule_id, Ticket.status.in_(("reserved", "paid", "used")))
            .count()
        )
    finally:
        db.close()


def _search(run):
    day = (date.today() + timedelta(days=60)).isoformat()
    return run.client.get(
        "/schedules/search",
        params={
            "origin": run.station_name["A"],
            "destination": run.station_name["C"],
            "date": day,
        },
    )


def test_train_edits_refresh_cached_search(run, redis_up):
    from test_booking_flow import _admin

    admin = _admin(run)
    path = f"/admin/trains/{run.train_id}"
    original = _search(run).json()[0]
    assert _search(run).headers["x-search-cache"] == "hit"
    code = "X" + original["train_code"][1:]
    updated = admin.put(path, json={"code": code, "capacity": 8, "business_rows": 0})
    assert updated.status_code == 200, updated.text
    try:
        fresh = _search(run)
        assert fresh.headers["x-search-cache"] == "miss"
        assert fresh.json()[0]["train_code"] == code
        assert fresh.json()[0]["remaining_seats"] == 8
    finally:
        restored = admin.put(path, json={"code": original["train_code"], "capacity": 4, "business_rows": 0})
        assert restored.status_code == 200, restored.text


def test_search_cache_drops_when_a_seat_is_taken(run, redis_up):
    first = _search(run)
    assert first.status_code == 200, first.text
    assert first.headers["x-search-cache"] == "miss"
    before = first.json()[0]["remaining_seats"]

    second = _search(run)
    assert second.headers["x-search-cache"] == "hit"
    assert second.json() == first.json()

    booked = run.client.post(
        "/bookings",
        headers={**run.headers, "Idempotency-Key": "cache-seat"},
        json=_body(run),
    )
    assert booked.status_code == 201, booked.text

    third = _search(run)
    assert third.headers["x-search-cache"] == "miss"
    assert third.json()[0]["remaining_seats"] == before - 1


def test_worker_idempotency_one_ticket_for_one_key(run, redis_up):
    body = _body(run, "01A")
    first = enqueue(run.user_id, body, "same-key")
    second = enqueue(run.user_id, body, "same-key")

    assert apply_message(first) == "confirmed"
    assert apply_message(second) == "confirmed"
    assert _count(run.schedule_id) == 1

    ref_one = json.loads(load_job(first["job_id"])["booking"])["booking_ref"]
    ref_two = json.loads(load_job(second["job_id"])["booking"])["booking_ref"]
    assert ref_one == ref_two


def test_redelivered_message_books_once(run, redis_up):
    fields = enqueue(run.user_id, _body(run, "01B"), "redeliver-1")
    delivered = read_new("worker-a", block_ms=500)
    assert len(delivered) == 1
    # worker-a read the message and stopped before booking it.
    claimed = claim_idle("worker-b", min_idle_ms=0)
    assert [message_id for message_id, _ in claimed] == [delivered[0][0]]

    assert apply_message(claimed[0][1]) == "confirmed"
    assert apply_message(claimed[0][1]) == "confirmed"
    ack(claimed[0][0])
    assert _count(run.schedule_id) == 1

    # Nothing is left for a later pass.
    assert process_batch("worker-c", block_ms=200) == 0


def test_process_batch_confirms_and_acks(run, redis_up):
    fields = enqueue(run.user_id, _body(run, "01C"), "batch-1")
    assert process_batch("worker-batch", block_ms=500) == 1
    job = load_job(fields["job_id"])
    assert job["status"] == "confirmed"
    assert _count(run.schedule_id) == 1
    assert process_batch("worker-batch", block_ms=200) == 0
    assert _count(run.schedule_id) == 1


def test_concurrent_admission_keeps_the_cap_and_the_order(redis_up, monkeypatch):
    monkeypatch.setattr(settings, "waiting_room_max_active", 2)
    monkeypatch.setattr(settings, "waiting_room_admit_seconds", 120)
    user_ids = list(range(9100, 9108))
    for user_id in user_ids:
        waiting_room.enter_queue(user_id)

    def hammer(user_id: int):
        last = None
        for _ in range(8):
            last = waiting_room.poll(user_id)
        return last

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(hammer, user_ids))

    admitted = [user_id for user_id, result in zip(user_ids, results, strict=True) if result["admitted"]]
    assert admitted == user_ids[:2]
    assert [result["position"] for result in results if not result["admitted"]] == [1, 2, 3, 4, 5, 6]
    active = redis_client.call(lambda client: client.zcard(waiting_room.ACTIVE))
    assert active == 2

    token = results[0]["token"]
    payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    assert payload["purpose"] == "admit"
    assert int(payload["sub"]) == user_ids[0]

    # One place opens. A later person must not be let in ahead of the queue.
    waiting_room.release(user_ids[0])
    skipped = waiting_room.poll(user_ids[4])
    assert skipped["admitted"] is False
    head = waiting_room.poll(user_ids[2])
    assert head["admitted"] is True
    still_waiting = waiting_room.poll(user_ids[3])
    assert still_waiting["admitted"] is False
    assert still_waiting["position"] == 1


def test_admission_token_is_required_until_the_booking_is_made(run, redis_up, monkeypatch):
    monkeypatch.setattr(settings, "waiting_room_enabled", True)
    monkeypatch.setattr(settings, "waiting_room_max_active", 5)
    missing = run.client.post("/bookings", headers=run.headers, json=_body(run, "01A"))
    assert missing.status_code == 403

    joined = run.client.post("/waiting-room/join", headers=run.headers)
    assert joined.status_code == 200, joined.text
    token = joined.json()["token"]
    assert token
    assert joined.json()["admitted"] is True

    bad = run.client.post(
        "/bookings",
        headers={**run.headers, "X-Admission-Token": token + "x", "Idempotency-Key": "bad-token"},
        json=_body(run, "01A"),
    )
    assert bad.status_code == 403

    ok = run.client.post(
        "/bookings",
        headers={**run.headers, "X-Admission-Token": token, "Idempotency-Key": "good-token"},
        json=_body(run, "01A"),
    )
    assert ok.status_code == 201, ok.text

    used_up = run.client.post(
        "/bookings",
        headers={**run.headers, "X-Admission-Token": token, "Idempotency-Key": "after-booking"},
        json=_body(run, "01B"),
    )
    assert used_up.status_code == 403
    assert _count(run.schedule_id) == 1


def test_sync_path_still_books_when_the_queue_flag_is_on(run, redis_up, monkeypatch):
    monkeypatch.setattr(settings, "async_booking_enabled", True)
    refused = run.client.post(
        "/bookings/queue",
        headers={**run.headers, "Idempotency-Key": "queue-off"},
        json=_body(run),
    )
    # The flag is on, so the queue accepts it. This test then checks the sync route.
    assert refused.status_code == 202, refused.text

    direct = run.client.post(
        "/bookings",
        headers={**run.headers, "Idempotency-Key": "still-sync"},
        json=_body(run, "01D"),
    )
    assert direct.status_code == 201, direct.text
    assert direct.json()["tickets"][0]["seat_no"] == "01D"


def test_queue_endpoint_is_off_by_default(run, redis_up):
    response = run.client.post(
        "/bookings/queue",
        headers={**run.headers, "Idempotency-Key": "flag-off"},
        json=_body(run),
    )
    assert response.status_code == 400


def test_redis_outage_falls_back_to_mysql(run, monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:6399/0")
    monkeypatch.setattr(settings, "async_booking_enabled", True)
    monkeypatch.setattr(settings, "search_cache_enabled", True)
    monkeypatch.setattr(settings, "waiting_room_enabled", True)
    monkeypatch.setattr(settings, "waiting_room_fail_open", False)
    redis_client.reset()

    search = _search(run)
    assert search.status_code == 200, search.text
    assert search.headers["x-search-cache"] == "bypass"

    closed = run.client.post(
        "/bookings",
        headers={**run.headers, "Idempotency-Key": "room-closed"},
        json=_body(run, "01A"),
    )
    assert closed.status_code == 503
    assert _count(run.schedule_id) == 0

    queued = run.client.post(
        "/bookings/queue",
        headers={**run.headers, "Idempotency-Key": "queue-down"},
        json=_body(run, "01A"),
    )
    # The room is fail-closed, so the queue is not allowed to skip it either.
    assert queued.status_code == 503

    monkeypatch.setattr(settings, "waiting_room_fail_open", True)
    redis_client.reset()
    opened = run.client.post(
        "/bookings/queue",
        headers={**run.headers, "Idempotency-Key": "queue-open"},
        json=_body(run, "01A"),
    )
    assert opened.status_code == 201, opened.text
    body = opened.json()
    assert body["mode"] == "sync"
    assert body["booking"]["tickets"][0]["seat_no"] == "01A"
    assert _count(run.schedule_id) == 1


def test_queue_flag_off_does_not_use_redis_for_a_normal_booking(run):
    """The default path does not need Redis to sell a seat."""
    response = run.client.post(
        "/bookings",
        headers={**run.headers, "Idempotency-Key": "no-redis-needed"},
        json=_body(run, "01A"),
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize("queued", [False, True])
def test_an_old_replay_does_not_release_a_fresh_admission(run, redis_up, monkeypatch, queued):
    monkeypatch.setattr(settings, "waiting_room_enabled", True)
    monkeypatch.setattr(settings, "async_booking_enabled", queued)

    def join():
        return run.client.post("/waiting-room/join", headers=run.headers).json()["token"]

    original = {**run.headers, "Idempotency-Key": "old", "X-Admission-Token": join()}
    path = "/bookings/queue" if queued else "/bookings"
    for attempt in range(2):
        result = run.client.post(path, headers=original, json=_body(run))
        if queued:
            assert result.status_code == 202
            assert process_batch("replay-test", block_ms=1) == 1
            assert load_job(result.json()["job_id"])["status"] == "confirmed"
        else:
            assert result.status_code == 201
            assert (result.headers.get("Idempotent-Replayed") == "true") == bool(attempt)
        if not attempt:
            fresh = join()
    assert _count(run.schedule_id) == 1
    result = run.client.post("/bookings", json=_body(run, "01B"), headers={
        **run.headers, "Idempotency-Key": "fresh", "X-Admission-Token": fresh,
    })
    assert result.status_code == 201, result.text


@pytest.mark.parametrize("typed", [False, True])
def test_chat_hold_requires_admission_and_updates_inventory(run, redis_up, monkeypatch, typed):
    from app.chat.pending import pending_store

    monkeypatch.setattr(settings, "waiting_room_enabled", True)
    before = _search(run).json()[0]["remaining_seats"]
    assert _search(run).headers["x-search-cache"] == "hit"
    action = pending_store.stage(run.user_id, "hold", _body(run), [], "en")
    path = "/chat" if typed else "/chat/confirm"
    data = {"messages": [{"role": "user", "content": "yes"}]} if typed else {"action_id": action.action_id}
    refused = run.client.post(path, json=data, headers=run.headers)
    assert refused.status_code == 403, refused.text
    assert _count(run.schedule_id) == 0
    token = run.client.post("/waiting-room/join", headers=run.headers).json()["token"]
    headers = {**run.headers, "X-Admission-Token": token}
    held = run.client.post(path, json=data, headers=headers)
    assert held.status_code == 200, held.text
    assert held.json()["booking_ref"]
    after = _search(run)
    assert after.headers["x-search-cache"] == "miss"
    assert after.json()[0]["remaining_seats"] == before - 1
    assert run.client.post("/bookings", json=_body(run, "01B"), headers=headers).status_code == 403
