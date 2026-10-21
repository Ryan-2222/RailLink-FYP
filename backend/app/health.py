"""Readiness for one API replica.

`/health` only says this process is alive. `/health/ready` says whether it
can take a booking. MySQL is always checked. Redis is checked when
`REDIS_URL` is set. The booking worker is checked when
`WORKER_HEARTBEAT_KEY` is set as well: the worker writes the current unix
time to that key, and a timestamp older than
`WORKER_HEARTBEAT_MAX_AGE_SECONDS` means the worker has stopped.
"""

import time

from app.config import settings
from app.db import engine

# A worker and this API may disagree by a few seconds. That is still fresh.
HEARTBEAT_SKEW_SECONDS = 5


def check_mysql() -> dict:
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1")
    except Exception as exc:
        detail = getattr(exc, "orig", None)
        return {"ok": False, "error": f"MySQL is not reachable: {_one_line(detail or exc)}"}
    return {"ok": True, "error": None}


def connect_redis():
    import redis

    return redis.Redis.from_url(
        settings.redis_url.strip(),
        socket_connect_timeout=1,
        socket_timeout=1,
        decode_responses=True,
    )


def open_redis() -> tuple[dict, object | None]:
    """Ping Redis when it is configured. The client is None if nothing is open."""
    if not settings.redis_url.strip():
        return {"ok": True, "error": None}, None

    client = None
    try:
        client = connect_redis()
        client.ping()
    except Exception as exc:
        if client is not None:
            client.close()
        return {"ok": False, "error": f"Redis is not reachable: {_one_line(exc)}"}, None
    return {"ok": True, "error": None}, client


def check_worker(client, redis_ok: bool) -> dict:
    key = settings.worker_heartbeat_key.strip()
    if not key:
        return {"ok": True, "error": None}
    if not settings.redis_url.strip():
        return {
            "ok": False,
            "error": "WORKER_HEARTBEAT_KEY is set but REDIS_URL is empty, so the heartbeat cannot be read",
        }
    if not redis_ok or client is None:
        return {
            "ok": False,
            "error": "Booking worker heartbeat could not be read because Redis is down",
        }

    try:
        raw = client.get(key)
    except Exception as exc:
        return {"ok": False, "error": f"Booking worker heartbeat could not be read: {_one_line(exc)}"}

    if isinstance(raw, bytes):
        raw = raw.decode()
    if raw is None or str(raw).strip() == "":
        return {"ok": False, "error": f"Booking worker heartbeat is missing (key {key})"}

    try:
        seen = int(str(raw).strip())
    except ValueError:
        return {"ok": False, "error": f"Booking worker heartbeat is not a unix time (key {key})"}

    age = int(time.time()) - seen
    limit = settings.worker_heartbeat_max_age_seconds
    if age > limit:
        return {"ok": False, "error": f"Booking worker heartbeat is stale ({age}s old, limit {limit}s)"}
    if age < -HEARTBEAT_SKEW_SECONDS:
        return {"ok": False, "error": f"Booking worker heartbeat is {abs(age)}s ahead of this server"}
    return {"ok": True, "error": None}


def readiness() -> dict:
    mysql = check_mysql()
    redis_status, client = open_redis()
    try:
        worker = check_worker(client, redis_status["ok"])
    finally:
        if client is not None:
            client.close()
    return {
        "ok": mysql["ok"] and redis_status["ok"] and worker["ok"],
        "mysql": mysql,
        "redis": redis_status,
        "worker": worker,
    }


def _one_line(exc: object) -> str:
    text = " ".join(str(exc).split())
    if len(text) > 200:
        text = text[:200] + "..."
    return text or exc.__class__.__name__
