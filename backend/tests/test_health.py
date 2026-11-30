"""Readiness names the dependency that failed.

MySQL and Redis are mocked here, so these tests run without Docker.
"""

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.config import settings
from app.health import readiness
from app.main import app, health, health_ready

NOW = 1_761_000_000


class FakeRedis:
    def __init__(self, value=None, down=""):
        self.value = value
        self.down = down
        self.closed = False

    def ping(self):
        if self.down:
            raise ConnectionError(self.down)
        return True

    def get(self, _key):
        if self.down:
            raise ConnectionError(self.down)
        return self.value

    def close(self):
        self.closed = True


class Connection:
    def __init__(self, error=None):
        self.error = error

    def __enter__(self):
        if self.error is not None:
            raise self.error
        return self

    def __exit__(self, *_args):
        return False

    def exec_driver_sql(self, sql):
        assert sql == "SELECT 1"


def _mysql_up(monkeypatch):
    monkeypatch.setattr("app.health.engine.connect", lambda: Connection())


def _mysql_down(monkeypatch):
    error = OperationalError(
        "SELECT 1",
        {},
        Exception("Can't connect to MySQL server on '127.0.0.1'"),
    )
    monkeypatch.setattr("app.health.engine.connect", lambda: Connection(error))


def _no_redis(monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "")
    monkeypatch.setattr(settings, "worker_heartbeat_key", "")


def _redis(monkeypatch, client, key="booking:worker:heartbeat"):
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:6379/0")
    monkeypatch.setattr(settings, "worker_heartbeat_key", key)
    monkeypatch.setattr(settings, "worker_heartbeat_max_age_seconds", 30)
    monkeypatch.setattr("app.health.connect_redis", lambda: client)
    monkeypatch.setattr("app.health.time.time", lambda: NOW)


def test_health_says_this_process_is_up():
    # /health names the process so a load balancer can be checked. The old
    # exact {"ok": True} comparison was left behind when that field was added.
    body = health()
    assert body["ok"] is True
    assert set(body) == {"ok", "instance"}
    assert isinstance(body["instance"], str) and body["instance"]


def test_health_routes_are_registered():
    paths = {getattr(route, "path", None) for route in app.routes}
    assert "/health" in paths
    assert "/health/ready" in paths


def test_ready_is_ok_when_mysql_is_up_and_redis_is_off(monkeypatch):
    _mysql_up(monkeypatch)
    _no_redis(monkeypatch)

    body = readiness()

    assert body == {
        "ok": True,
        "mysql": {"ok": True, "error": None},
        "redis": {"ok": True, "error": None},
        "worker": {"ok": True, "error": None},
    }


def test_ready_names_mysql_when_the_database_is_down(monkeypatch):
    _mysql_down(monkeypatch)
    _no_redis(monkeypatch)
    mini = FastAPI()
    mini.add_api_route("/health/ready", health_ready, methods=["GET"])

    response = TestClient(mini).get("/health/ready")

    assert response.status_code == 503
    body = response.json()
    assert body["ok"] is False
    assert body["mysql"]["ok"] is False
    assert body["mysql"]["error"] == "MySQL is not reachable: Can't connect to MySQL server on '127.0.0.1'"
    assert body["redis"] == {"ok": True, "error": None}
    assert body["worker"] == {"ok": True, "error": None}


def test_ready_names_redis_when_the_worker_is_not_configured(monkeypatch):
    _mysql_up(monkeypatch)
    client = FakeRedis(down="Error 111 connecting to 127.0.0.1:6379. Connection refused.")
    _redis(monkeypatch, client, key="")

    body = readiness()

    assert body["ok"] is False
    assert body["mysql"] == {"ok": True, "error": None}
    assert body["redis"]["ok"] is False
    assert "Redis is not reachable" in body["redis"]["error"]
    assert "Connection refused" in body["redis"]["error"]
    assert body["worker"] == {"ok": True, "error": None}
    assert client.closed


def test_ready_names_redis_and_the_worker_when_redis_is_down(monkeypatch):
    _mysql_up(monkeypatch)
    client = FakeRedis(down="Error 111 connecting to 127.0.0.1:6379. Connection refused.")
    _redis(monkeypatch, client)

    body = readiness()

    assert body["ok"] is False
    assert body["redis"]["ok"] is False
    assert "Connection refused" in body["redis"]["error"]
    assert body["worker"] == {
        "ok": False,
        "error": "Booking worker heartbeat could not be read because Redis is down",
    }


def test_ready_names_a_missing_worker_heartbeat(monkeypatch):
    _mysql_up(monkeypatch)
    _redis(monkeypatch, FakeRedis(value=None))

    body = readiness()

    assert body["ok"] is False
    assert body["redis"] == {"ok": True, "error": None}
    assert body["worker"]["error"] == "Booking worker heartbeat is missing (key booking:worker:heartbeat)"


def test_ready_names_a_stale_worker_heartbeat(monkeypatch):
    _mysql_up(monkeypatch)
    _redis(monkeypatch, FakeRedis(value=str(NOW - 45)))

    body = readiness()

    assert body["worker"]["error"] == "Booking worker heartbeat is stale (45s old, limit 30s)"
    assert body["mysql"]["ok"] is True
    assert body["redis"]["ok"] is True
    assert body["ok"] is False


def test_ready_accepts_a_fresh_worker_heartbeat(monkeypatch):
    _mysql_up(monkeypatch)
    client = FakeRedis(value=str(NOW - 5).encode())
    _redis(monkeypatch, client)

    body = readiness()

    assert body["ok"] is True
    assert body["worker"] == {"ok": True, "error": None}
    assert client.closed


def test_ready_accepts_a_heartbeat_at_the_age_limit(monkeypatch):
    _mysql_up(monkeypatch)
    _redis(monkeypatch, FakeRedis(value=f"  {NOW - 30}  "))

    assert readiness()["worker"] == {"ok": True, "error": None}


def test_ready_names_a_heartbeat_that_is_not_a_timestamp(monkeypatch):
    _mysql_up(monkeypatch)
    _redis(monkeypatch, FakeRedis(value="alive"))

    body = readiness()

    assert body["worker"]["error"] == "Booking worker heartbeat is not a unix time (key booking:worker:heartbeat)"


def test_ready_names_a_heartbeat_ahead_of_this_server(monkeypatch):
    _mysql_up(monkeypatch)
    _redis(monkeypatch, FakeRedis(value=str(NOW + 12)))

    body = readiness()

    assert body["worker"]["error"] == "Booking worker heartbeat is 12s ahead of this server"


def test_ready_names_a_worker_key_without_redis(monkeypatch):
    _mysql_up(monkeypatch)
    monkeypatch.setattr(settings, "redis_url", "  ")
    monkeypatch.setattr(settings, "worker_heartbeat_key", "booking:worker:heartbeat")

    body = readiness()

    assert body["ok"] is False
    assert body["redis"] == {"ok": True, "error": None}
    assert body["worker"]["error"] == (
        "WORKER_HEARTBEAT_KEY is set but REDIS_URL is empty, so the heartbeat cannot be read"
    )


def test_a_closed_redis_port_is_reported(monkeypatch):
    _mysql_up(monkeypatch)
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:1/0")
    monkeypatch.setattr(settings, "worker_heartbeat_key", "booking:worker:heartbeat")

    body = readiness()

    assert body["redis"]["ok"] is False
    assert body["redis"]["error"].startswith("Redis is not reachable:")
    assert body["worker"]["ok"] is False
    assert "Redis is down" in body["worker"]["error"]
