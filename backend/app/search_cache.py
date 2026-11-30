"""Short-lived cache of train search results.

A cached page remembers the seat version of every schedule it included.
Booking, cancelling, or expiring a hold increments that schedule's version,
so the next search misses and reads MySQL. The TTL is only a backstop for
changes that do not touch a seat, such as a new timetable row.

The version is read before the seat count and checked again in one Redis
command when the page is stored. A booking that lands in between is not
written into the cache.
"""

import json

import redis

from app.config import settings
from app.redis_client import RedisDown, call

_STORE = """
local ttl = tonumber(ARGV[1])
local payload = ARGV[2]
local count = tonumber(ARGV[3])
for i = 1, count do
  local sid = ARGV[3 + i]
  local expected = ARGV[3 + count + i]
  local current = redis.call('GET', 'search:gen:' .. sid)
  if not current then
    current = '0'
  end
  if current ~= expected then
    return 0
  end
end
redis.call('SET', KEYS[1], payload, 'EX', ttl)
return 1
"""


def _key(origin: str, destination: str, day: str) -> str:
    return f"search:{origin.strip().lower()}:{destination.strip().lower()}:{day}"


def _gens(client: redis.Redis, schedule_ids: list[int]) -> dict[int, int]:
    if not schedule_ids:
        return {}
    found = client.mget([f"search:gen:{sid}" for sid in schedule_ids])
    return {sid: int(value or 0) for sid, value in zip(schedule_ids, found, strict=True)}


def read(origin: str, destination: str, day: str) -> tuple[str, list | None]:
    """Return ('hit', rows), ('miss', None), or ('bypass', None)."""
    if not settings.search_cache_enabled:
        return "bypass", None

    def op(client: redis.Redis):
        raw = client.get(_key(origin, destination, day))
        if not raw:
            return "miss", None
        parsed = json.loads(raw)
        stored = {int(sid): int(gen) for sid, gen in parsed.get("gens", {}).items()}
        if _gens(client, list(stored)) != stored:
            return "miss", None
        return "hit", parsed.get("rows", [])

    try:
        return call(op)
    except (RedisDown, ValueError, TypeError):
        return "bypass", None


def read_versions(schedule_ids: list[int]) -> dict[int, int] | None:
    """Versions to stamp on a page we are about to compute. None if Redis is down."""
    if not settings.search_cache_enabled:
        return None
    try:
        return call(lambda client: _gens(client, schedule_ids))
    except RedisDown:
        return None


def store(origin: str, destination: str, day: str, rows: list, versions: dict[int, int] | None) -> str:
    """Store the page if those versions are still current. Returns the cache header value."""
    if not settings.search_cache_enabled or versions is None:
        return "bypass"
    ids = list(versions)
    args = [str(settings.search_cache_ttl_seconds), json.dumps({"gens": {str(sid): versions[sid] for sid in ids}, "rows": rows}), str(len(ids))]
    args.extend(str(sid) for sid in ids)
    args.extend(str(versions[sid]) for sid in ids)

    def op(client: redis.Redis):
        return int(client.eval(_STORE, 1, _key(origin, destination, day), *args))

    try:
        call(op)
    except RedisDown:
        return "bypass"
    return "miss"


def invalidate_schedules(schedule_ids: list[int]) -> None:
    """Drop cached searches that include these schedules.

    A missing id is skipped. A transfer has no single schedule_id, and turning
    that None into int() used to raise after the booking had already committed.
    """
    if not settings.search_cache_enabled or not schedule_ids:
        return
    unique = sorted({int(sid) for sid in schedule_ids if sid is not None})
    if not unique:
        return

    def op(client: redis.Redis):
        pipe = client.pipeline()
        for sid in unique:
            pipe.incr(f"search:gen:{sid}")
        pipe.execute()

    try:
        call(op)
    except RedisDown:
        return
