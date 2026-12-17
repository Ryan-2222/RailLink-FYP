"""One Idempotency-Key returns the stored answer. A different body with that key is 422."""

import hashlib
import json
from collections.abc import Callable

from fastapi import HTTPException, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import IdempotencyRecord, User

KEY_HEADER = "Idempotency-Key"
MAX_KEY_LENGTH = 64


def _hash(body: dict) -> str:
    encoded = json.dumps(body, sort_keys=True, default=str, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()


def has_record(db: Session, user: User, key: str | None) -> bool:
    """True when this Idempotency-Key already has a finished record for this user."""
    if key is None or not key.strip() or len(key) > MAX_KEY_LENGTH:
        return False
    return (
        db.query(IdempotencyRecord.id)
        .filter(IdempotencyRecord.user_id == user.id, IdempotencyRecord.key == key)
        .first()
        is not None
    )


def run_once(
    db: Session,
    user: User,
    key: str | None,
    method: str,
    path: str,
    body: dict,
    work: Callable[[], tuple[int, dict]],
) -> Response:
    if key is None:
        code, payload = work()
        db.commit()
        return JSONResponse(payload, status_code=code)
    if not key.strip() or len(key) > MAX_KEY_LENGTH:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{KEY_HEADER} must be 1 to {MAX_KEY_LENGTH} characters")

    # A key identifies the whole operation, not just its JSON body. The same
    # payload sent to a different endpoint must not replay the wrong response.
    request_hash = _hash({"method": method, "path": path, "body": body})
    existing = (
        db.query(IdempotencyRecord)
        .filter(IdempotencyRecord.user_id == user.id, IdempotencyRecord.key == key)
        .first()
    )
    if existing is not None:
        return _replay(db, existing, request_hash)

    # Claim and perform the operation in the same transaction. A concurrent
    # retry blocks on this unique key until the first request commits, then
    # reads its completed response. A process crash rolls back both together.
    claim = IdempotencyRecord(
        user_id=user.id,
        key=key,
        method=method,
        path=path,
        request_hash=request_hash,
        status_code=0,
        response_body="",
    )
    db.add(claim)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        winner = (
            db.query(IdempotencyRecord)
            .filter(IdempotencyRecord.user_id == user.id, IdempotencyRecord.key == key)
            .one()
        )
        return _replay(db, winner, request_hash)

    try:
        # Keep validation and business writes inside a savepoint. A rejected
        # request can still save its error response without retaining partial
        # work, while the outer transaction keeps the key and response atomic.
        with db.begin_nested():
            code, payload = work()
    except HTTPException as error:
        claim.status_code = error.status_code
        claim.response_body = json.dumps({"detail": error.detail}, default=str)
        db.commit()
        raise

    claim.status_code = code
    claim.response_body = json.dumps(payload, default=str)
    db.commit()
    return JSONResponse(payload, status_code=code)


def _replay(db: Session, record: IdempotencyRecord, request_hash: str) -> Response:
    if record.request_hash != request_hash:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "This Idempotency-Key was already used for a different request",
        )
    response = Response(
        content=record.response_body,
        status_code=record.status_code,
        media_type="application/json",
        headers={"Idempotent-Replayed": "true"},
    )
    # This branch only read the winner. Release that transaction before any
    # notification opens an independent session, just as a new sale does.
    db.rollback()
    return response
