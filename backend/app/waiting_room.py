"""A waiting room in front of booking.

Only `waiting_room_max_active` people may hold a pass at once. Everyone else
keeps their place in a line ordered by arrival. One Redis script moves the
line, so two polls at the same moment cannot hand out more passes than the
cap, and a later arrival cannot step in front of someone who has been waiting.

The pass is a signed token. It names the user and it expires with the place.
MySQL still decides whether the seat can be sold.
"""

import time
from datetime import datetime, timezone

from fastapi import HTTPException, status
from jose import JWTError, jwt

from app.config import settings
from app.redis_client import RedisDown, call

QUEUE = "waiting:queue"
ACTIVE = "waiting:active"
SEQUENCE = "waiting:seq"

# Admitted is 1, still waiting is 0, not in the room is -1.
_ADMIT = """
local queue = KEYS[1]
local active = KEYS[2]
local user = ARGV[1]
local now = tonumber(ARGV[2])
local max_active = tonumber(ARGV[3])
local admit_seconds = tonumber(ARGV[4])

redis.call('ZREMRANGEBYSCORE', active, '-inf', now)

local active_count = redis.call('ZCARD', active)
local free = max_active - active_count
local handed = 0
while handed < free do
  local head = redis.call('ZRANGE', queue, 0, 0)
  if head[1] == nil then
    break
  end
  redis.call('ZREM', queue, head[1])
  redis.call('ZADD', active, now + admit_seconds, head[1])
  handed = handed + 1
end

local exp = redis.call('ZSCORE', active, user)
if exp then
  return {1, 0, tonumber(exp)}
end

local rank = redis.call('ZRANK', queue, user)
if not rank then
  return {-1, -1, 0}
end
return {0, rank + 1, 0}
"""


def open_pass() -> dict:
    """Used when Redis is down and the room is configured to fail open."""
    return {
        "admitted": True,
        "position": None,
        "ahead": 0,
        "token": None,
        "expires_at": None,
        "bypass": True,
    }


def enter_queue(user_id: int) -> None:
    """Take the next place. Joining again does not move the person back."""

    def op(client):
        place = client.incr(SEQUENCE)
        client.zadd(QUEUE, {str(user_id): place}, nx=True)

    call(op)


def _view(client, user_id: int) -> dict:
    now = int(time.time())
    state, position, exp = client.eval(
        _ADMIT,
        2,
        QUEUE,
        ACTIVE,
        str(user_id),
        str(now),
        str(settings.waiting_room_max_active),
        str(settings.waiting_room_admit_seconds),
    )
    state = int(state)
    if state == 1:
        expires = datetime.fromtimestamp(int(exp), timezone.utc)
        token = jwt.encode(
            {"sub": str(user_id), "purpose": "admit", "exp": expires},
            settings.jwt_secret,
            algorithm="HS256",
        )
        return {
            "admitted": True,
            "position": None,
            "ahead": 0,
            "token": token,
            "expires_at": expires,
            "bypass": False,
        }
    if state == 0:
        place = int(position)
        return {
            "admitted": False,
            "position": place,
            "ahead": max(place - 1, 0),
            "token": None,
            "expires_at": None,
            "bypass": False,
        }
    return {
        "admitted": False,
        "position": None,
        "ahead": None,
        "token": None,
        "expires_at": None,
        "bypass": False,
    }


def poll(user_id: int) -> dict:
    return call(lambda client: _view(client, user_id))


def join(user_id: int) -> dict:
    enter_queue(user_id)
    return poll(user_id)


def release(user_id: int) -> None:
    """Give the place back once the booking has been accepted."""
    try:
        call(lambda client: client.zrem(ACTIVE, str(user_id)))
    except RedisDown:
        return


def _token_user(token: str) -> int | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    except JWTError:
        return None
    if payload.get("purpose") != "admit":
        return None
    try:
        return int(payload.get("sub"))
    except (TypeError, ValueError):
        return None


def require_admission(user_id: int, token: str | None) -> None:
    """Refuse booking when the waiting room is on and this user has no live pass."""
    if not settings.waiting_room_enabled:
        return
    try:
        allowed = _holds_pass(user_id, token)
    except RedisDown:
        if settings.waiting_room_fail_open:
            return
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The waiting room is unavailable. Try again shortly.",
        )
    if not allowed:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Join the waiting room and wait to be admitted before booking",
        )


def _holds_pass(user_id: int, token: str | None) -> bool:
    """True when this token is a live pass. Touches Redis even if the token is missing,
    so a dead Redis is reported instead of looking like a refused pass."""

    def op(client) -> bool:
        client.ping()
        if not token or _token_user(token) != user_id:
            return False
        now = int(time.time())
        client.zremrangebyscore(ACTIVE, "-inf", now)
        score = client.zscore(ACTIVE, str(user_id))
        return score is not None and float(score) > now

    return bool(call(op))
