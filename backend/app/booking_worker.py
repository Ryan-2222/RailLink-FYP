"""Confirm queued bookings in MySQL.

Run one or more copies beside the API:

    python -m app.booking_worker

The copies share a Redis consumer group. A booking is acknowledged only
after MySQL commits. If the worker dies before that, another copy claims
the message and runs it again. The Idempotency-Key stops the second run
from selling a second ticket.
"""

import json
import logging
import os
import socket
import time

from fastapi import HTTPException
from pydantic import ValidationError

from app.booking_queue import ack, claim_idle, read_new, save_job
from app.config import settings
from app.db import SessionLocal
from app.idempotency import run_once
from app.inventory import expire_reserved
from app.models import User
from app.notify import deliver_booking_email
from app.redis_client import RedisDown, call
from app.routers.bookings import _create, _schedule_ids
from app.schemas import BookingIn
from app.search_cache import invalidate_schedules
from app.waiting_room import release

logger = logging.getLogger(__name__)


def _text(detail) -> str:
    if detail is None:
        return ""
    if isinstance(detail, str):
        return detail
    return json.dumps(detail, default=str)


def _reject(job_id: str, status_code: int, detail) -> None:
    save_job(
        job_id,
        status="rejected",
        detail=_text(detail),
        http_status=str(status_code),
        booking="",
    )


def apply_message(fields: dict) -> str:
    """Book this message in MySQL. Raises when the worker should try again."""
    job_id = fields["job_id"]
    user_id = int(fields["user_id"])
    try:
        body = json.loads(fields["body"])
    except json.JSONDecodeError:
        _reject(job_id, 422, "The booking request was not valid")
        return "rejected"
    save_job(job_id, status="processing", user_id=str(user_id))

    db = SessionLocal()
    try:
        expire_reserved(db)
        user = db.get(User, user_id)
        if user is None:
            _reject(job_id, 404, "User not found")
            return "rejected"
        try:
            booking = BookingIn.model_validate(body)
        except ValidationError:
            _reject(job_id, 422, "The booking request was not valid")
            return "rejected"

        def work():
            created = _create(booking, db, user)
            return 201, created.model_dump(mode="json")

        try:
            response = run_once(
                db,
                user,
                fields["idempotency_key"],
                "POST",
                "/bookings",
                body,
                work,
            )
        except HTTPException as error:
            _reject(job_id, error.status_code, error.detail)
            return "rejected"

        raw = response.body
        if not isinstance(raw, (bytes, str)):
            raw = bytes(raw)
        parsed = json.loads(raw)
        if response.status_code != 201:
            detail = parsed.get("detail") if isinstance(parsed, dict) else "Booking was not accepted"
            _reject(job_id, response.status_code, detail)
            return "rejected"

        save_job(
            job_id,
            status="confirmed",
            detail="",
            http_status="201",
            booking=json.dumps(parsed),
        )
        invalidate_schedules(_schedule_ids(booking))
        release(user_id)
        ref = parsed.get("booking_ref") if isinstance(parsed, dict) else None
        if isinstance(ref, str):
            deliver_booking_email(ref, "reserved")
        return "confirmed"
    except (HTTPException, RedisDown):
        raise
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def process_batch(consumer: str, block_ms: int = 2000) -> int:
    """Confirm every message this worker can see right now."""
    pending = claim_idle(consumer, settings.booking_claim_idle_ms)
    incoming = read_new(consumer, block_ms=1 if pending else block_ms)
    done = 0
    for message_id, fields in pending + incoming:
        try:
            apply_message(fields)
        except Exception:
            logger.exception("booking job %s will be retried", fields.get("job_id"))
            continue
        try:
            ack(message_id)
        except RedisDown:
            logger.warning("booked job %s but could not acknowledge it yet", fields.get("job_id"))
        done += 1
    return done


def beat() -> None:
    """Store the current unix time so /health/ready can see this worker."""
    key = settings.worker_heartbeat_key.strip()
    if not key:
        return
    try:
        call(lambda client: client.set(key, str(int(time.time()))))
    except RedisDown:
        logger.warning("could not write the booking worker heartbeat")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    consumer = f"{socket.gethostname()}-{os.getpid()}"
    logger.info("booking worker %s listening", consumer)
    while True:
        beat()
        try:
            process_batch(consumer)
        except RedisDown:
            logger.warning("redis is down, the worker will try again")
            time.sleep(2)
        except Exception:
            logger.exception("booking worker loop")
            time.sleep(1)


if __name__ == "__main__":
    main()
