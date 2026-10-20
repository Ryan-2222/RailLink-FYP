"""A small Redis client that fails softly.

Search, the booking queue, and the waiting room all go through `call`.
If Redis is down, `call` raises RedisDown and the caller decides what to
do. MySQL booking does not depend on this module.
"""

import time

import redis

from app.config import settings

# After a failed command, skip Redis briefly so a dead server does not add
# a timeout to every search.
_COOLDOWN_SECONDS = 2

_pool: redis.ConnectionPool | None = None
_pool_url: str | None = None
_down_until = 0.0
_down_url: str | None = None


class RedisDown(Exception):
    """Redis could not answer. Callers fall back or return an error."""


def reset() -> None:
    """Drop the pool. Tests use this when they point at another Redis."""
    global _pool, _pool_url, _down_until, _down_url
    if _pool is not None:
        _pool.disconnect()
    _pool = None
    _pool_url = None
    _down_until = 0.0
    _down_url = None


def _client() -> redis.Redis:
    global _pool, _pool_url
    url = settings.redis_url
    if _pool is None or _pool_url != url:
        if _pool is not None:
            _pool.disconnect()
        _pool = redis.ConnectionPool.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=0.3,
            # Longer than the worker's blocking read, or that read looks like an outage.
            socket_timeout=10,
        )
        _pool_url = url
    return redis.Redis(connection_pool=_pool)


def call(op):
    """Run `op(client)`. Raises RedisDown when Redis cannot be used."""
    global _down_until, _down_url
    url = settings.redis_url
    if time.monotonic() < _down_until and _down_url == url:
        raise RedisDown("redis is not reachable")
    try:
        return op(_client())
    except redis.RedisError as exc:
        _down_until = time.monotonic() + _COOLDOWN_SECONDS
        _down_url = url
        raise RedisDown("redis is not reachable") from exc


def healthy() -> bool:
    try:
        return call(lambda client: bool(client.ping()))
    except RedisDown:
        return False
