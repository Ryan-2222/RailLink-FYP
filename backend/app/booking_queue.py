"""Queue of booking requests for a flash sale.

The API appends one message per request. Workers share a consumer group, so
each message is given to one worker. Redis can still deliver it again after a
crash. The message carries the caller's Idempotency-Key, and the worker books
through the same MySQL path as a normal request, so the second delivery finds
the ticket that already exists.
"""

import json
import secrets

import redis

from app.redis_client import call

STREAM = "raillink:bookings"
GROUP = "booking-workers"
JOB_TTL_SECONDS = 30 * 60


def job_key(job_id: str) -> str:
    return f"raillink:job:{job_id}"


def ensure_group(client: redis.Redis) -> None:
    try:
        # Start at 0 so a message written just before the group exists is not skipped.
        client.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except redis.ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def enqueue(user_id: int, body: dict, idempotency_key: str | None) -> dict:
    job_id = secrets.token_hex(16)
    key = idempotency_key.strip() if idempotency_key and idempotency_key.strip() else f"job-{job_id}"
    fields = {
        "job_id": job_id,
        "user_id": str(user_id),
        "idempotency_key": key,
        "body": json.dumps(body, sort_keys=True, separators=(",", ":"), default=str),
    }

    def op(client: redis.Redis) -> dict:
        ensure_group(client)
        pipe = client.pipeline()
        pipe.hset(
            job_key(job_id),
            mapping={
                "status": "queued",
                "user_id": str(user_id),
                "detail": "",
                "http_status": "",
                "booking": "",
            },
        )
        pipe.expire(job_key(job_id), JOB_TTL_SECONDS)
        pipe.xadd(STREAM, fields)
        pipe.execute()
        return fields

    return call(op)


def save_job(job_id: str, **fields: str) -> None:
    def op(client: redis.Redis) -> None:
        client.hset(job_key(job_id), mapping={key: str(value) for key, value in fields.items()})
        client.expire(job_key(job_id), JOB_TTL_SECONDS)

    call(op)


def load_job(job_id: str) -> dict | None:
    def op(client: redis.Redis):
        data = client.hgetall(job_key(job_id))
        return data or None

    return call(op)


def _pairs(messages) -> list[tuple[str, dict]]:
    return [(message_id, fields) for message_id, fields in messages or []]


def read_new(consumer: str, block_ms: int = 1000, count: int = 10) -> list[tuple[str, dict]]:
    def op(client: redis.Redis):
        ensure_group(client)
        try:
            raw = client.xreadgroup(GROUP, consumer, {STREAM: ">"}, count=count, block=block_ms)
        except redis.ResponseError as exc:
            if "NOGROUP" not in str(exc):
                raise
            ensure_group(client)
            return []
        if not raw:
            return []
        return _pairs(raw[0][1])

    return call(op)


def claim_idle(consumer: str, min_idle_ms: int, count: int = 10) -> list[tuple[str, dict]]:
    """Take messages another worker read and then stopped answering."""

    def op(client: redis.Redis):
        ensure_group(client)
        try:
            raw = client.xautoclaim(STREAM, GROUP, consumer, min_idle_ms, "0-0", count=count)
        except redis.ResponseError as exc:
            if "NOGROUP" not in str(exc):
                raise
            return []
        if not raw or len(raw) < 2:
            return []
        return _pairs(raw[1])

    return call(op)


def ack(message_id: str) -> None:
    def op(client: redis.Redis) -> None:
        client.xack(STREAM, GROUP, message_id)

    call(op)
