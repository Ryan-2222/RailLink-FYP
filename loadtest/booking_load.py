#!/usr/bin/env python3
"""HTTP load test: N concurrent bookings against multi-worker Gunicorn.

The pytest race tests fire a handful of threads inside one process (or, in
test_replica_race.py, at two uvicorn processes). This script books through a
running API so the seat lock is taken in separate worker processes, against
MySQL and Redis.

It refuses the dev ports (8000, 3306, 5173, 6379). Point it at the stack in
docker-compose.loadtest.yml. See loadtest/README.md.

Stdout is one JSON report. Progress goes to stderr. Exit status is 0 when
every scenario passes, including oversell = 0.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE_FILE = ROOT / "docker-compose.loadtest.yml"
PROJECT = "raillink-loadtest"
DEV_PORTS = {8000, 3306, 5173, 6379}
ACTIVE = {"reserved", "paid", "used"}
# Three stops, seq 0-1-2. A full ticket is (0, 2). A split pair is (0, 1) and (1, 2).
FULL = ((0, 2),)
SPLIT = ((0, 1), (1, 2))
OK_SEAT = {FULL, SPLIT}

DEFAULT_BASE = "http://127.0.0.1:18080"
PASSWORD = "loadtest1"


@dataclass(frozen=True)
class Ticket:
    seat: str
    board: int
    alight: int
    status: str
    booking_ref: str


@dataclass
class Attempt:
    status: int | None
    elapsed: float
    error: str | None
    booking_ref: str | None
    detail: str | None
    instance: str | None
    token: str


def percentile(samples: list[float], pct: float) -> float | None:
    """Nearest-rank percentile. Index is ceil(pct/100 * n) - 1."""
    if not samples:
        return None
    ordered = sorted(samples)
    rank = math.ceil(pct / 100 * len(ordered)) - 1
    rank = min(max(rank, 0), len(ordered) - 1)
    return ordered[rank]


def ranges_of(tickets: list[Ticket], seat: str) -> tuple[tuple[int, int], ...]:
    return tuple(sorted((t.board, t.alight) for t in tickets if t.seat == seat and t.status in ACTIVE))


def oversell_pairs(tickets: list[Ticket]) -> int:
    """Active tickets on one seat whose board..alight ranges overlap."""
    by_seat: dict[str, list[Ticket]] = {}
    for ticket in tickets:
        if ticket.status in ACTIVE:
            by_seat.setdefault(ticket.seat, []).append(ticket)
    pairs = 0
    for group in by_seat.values():
        for index, left in enumerate(group):
            for right in group[index + 1 :]:
                if left.board < right.alight and right.board < left.alight:
                    pairs += 1
    return pairs


def hop_counts(tickets: list[Ticket], hops: int = 2) -> list[int]:
    """Active tickets riding each hop between consecutive stops."""
    active = [ticket for ticket in tickets if ticket.status in ACTIVE]
    counts = []
    for hop in range(hops):
        counts.append(sum(1 for ticket in active if ticket.board <= hop and ticket.alight >= hop + 1))
    return counts


def seat_outcomes(tickets: list[Ticket], seats: list[str]) -> dict[str, int]:
    counts = {"full_journey": 0, "split_segments": 0, "empty": 0, "other": 0}
    for seat in seats:
        pattern = ranges_of(tickets, seat)
        if pattern == FULL:
            counts["full_journey"] += 1
        elif pattern == SPLIT:
            counts["split_segments"] += 1
        elif pattern == ():
            counts["empty"] += 1
        else:
            counts["other"] += 1
    return counts


def pattern_ok(tickets: list[Ticket], seats: list[str], fought_seat: str | None) -> bool:
    active_seats = {ticket.seat for ticket in tickets if ticket.status in ACTIVE}
    if any(seat not in seats for seat in active_seats):
        return False
    if fought_seat is None:
        return all(ranges_of(tickets, seat) in OK_SEAT for seat in seats)
    if ranges_of(tickets, fought_seat) not in OK_SEAT:
        return False
    return all(ranges_of(tickets, seat) == () for seat in seats if seat != fought_seat)


def self_check() -> None:
    full = Ticket("01A", 0, 2, "reserved", "RL-1")
    left = Ticket("01A", 0, 1, "paid", "RL-2")
    right = Ticket("01A", 1, 2, "reserved", "RL-3")
    other = Ticket("01B", 0, 2, "reserved", "RL-4")
    assert oversell_pairs([full, left]) == 1
    assert oversell_pairs([left, right]) == 0
    assert oversell_pairs([full, right]) == 1
    assert oversell_pairs([Ticket("01A", 0, 2, "cancelled", "RL-5"), full]) == 0
    assert hop_counts([full, other]) == [2, 2]
    assert hop_counts([left, right]) == [1, 1]
    assert pattern_ok([full], ["01A", "01B"], "01A")
    assert pattern_ok([left, right], ["01A"], "01A")
    assert not pattern_ok([full, left], ["01A"], "01A")
    assert pattern_ok([full, other], ["01A", "01B"], None)
    assert not pattern_ok([full, full], ["01A", "01B"], None)
    assert percentile([10, 20, 30, 40], 50) == 20
    assert percentile([1, 2, 3, 4, 5], 95) == 5
    assert percentile([], 50) is None


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def ensure_docker_host() -> None:
    if os.environ.get("DOCKER_HOST") or Path("/var/run/docker.sock").exists():
        return
    # This VM publishes the daemon on TCP and has no socket. A desktop Docker
    # install has the socket and does not come through here.
    os.environ["DOCKER_HOST"] = "tcp://127.0.0.1:2375"
    log(f"DOCKER_HOST was unset and there is no docker socket; using {os.environ['DOCKER_HOST']}")


def compose_cmd(args: list[str]) -> list[str]:
    if any(arg in {"-v", "--volumes"} for arg in args):
        raise SystemExit("Refusing to delete Docker volumes. This stack is not the dev database.")
    return [
        "docker",
        "compose",
        "--project-directory",
        str(ROOT),
        "-f",
        str(COMPOSE_FILE),
        "-p",
        PROJECT,
        *args,
    ]


def compose(args: list[str], *, workers: int | None = None, timeout: int = 300, check: bool = True) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    if workers is not None:
        env["WEB_CONCURRENCY"] = str(workers)
    env.setdefault("COMPOSE_ANSI", "never")
    return subprocess.run(
        compose_cmd(args),
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=check,
    )


def start_stack(workers: int, *, build: bool) -> None:
    if build:
        args = ["up", "-d", "--build", "--wait", "--wait-timeout", "300", "--force-recreate"]
        timeout = 900
    else:
        args = ["up", "-d", "--no-deps", "--force-recreate", "--wait", "--wait-timeout", "180", "api"]
        timeout = 240
    log(f"starting {PROJECT} with WEB_CONCURRENCY={workers}")
    result = compose(args, workers=workers, timeout=timeout, check=False)
    if result.returncode != 0:
        sys.stderr.write(result.stdout)
        sys.stderr.write(result.stderr)
        raise SystemExit(f"docker compose failed ({result.returncode})")


def stop_stack() -> None:
    log(f"stopping {PROJECT} (volumes are kept)")
    result = compose(["down", "--remove-orphans"], timeout=180, check=False)
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        raise SystemExit(f"docker compose down failed ({result.returncode})")


def probe_workers() -> dict:
    script = r"""
import json
import pathlib

procs = {}
for entry in pathlib.Path("/proc").iterdir():
    if not entry.name.isdigit():
        continue
    pid = int(entry.name)
    try:
        cmd = (entry / "cmdline").read_bytes().replace(b"\x00", b" ").decode(errors="replace").strip()
        status = (entry / "status").read_text(errors="replace")
    except OSError:
        continue
    ppid = None
    for line in status.splitlines():
        if line.startswith("PPid:"):
            ppid = int(line.split()[1])
            break
    procs[pid] = {"ppid": ppid, "cmd": cmd}

gunicorn = {
    pid: info
    for pid, info in procs.items()
    if "gunicorn" in info["cmd"] and "app.main:app" in info["cmd"]
}
parents = {info["ppid"] for info in gunicorn.values()}
masters = sorted(pid for pid in gunicorn if pid in parents)
workers = sorted(pid for pid, info in gunicorn.items() if info["ppid"] in set(masters))
command = gunicorn[masters[0]]["cmd"] if masters else ""
print(json.dumps({"worker_pids": workers, "master_pids": masters, "command": command}))
"""
    env = os.environ.copy()
    env.setdefault("COMPOSE_ANSI", "never")
    result = subprocess.run(
        compose_cmd(["exec", "-T", "api", "python", "-"]),
        cwd=ROOT,
        env=env,
        input=script,
        text=True,
        capture_output=True,
        timeout=30,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "could not inspect gunicorn processes")
    line = result.stdout.strip().splitlines()[-1]
    return json.loads(line)


def mysql_rows(sql: str) -> list[list[str]]:
    env = os.environ.copy()
    env.setdefault("COMPOSE_ANSI", "never")
    result = subprocess.run(
        compose_cmd(
            [
                "exec",
                "-T",
                "-e",
                "MYSQL_PWD=railway",
                "db",
                "mysql",
                "-urailway",
                "railway",
                "-N",
                "-B",
                "-e",
                sql,
            ]
        ),
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        timeout=30,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "mysql query failed")
    rows = []
    for line in result.stdout.splitlines():
        if line.strip():
            rows.append(line.split("\t"))
    return rows


def promote_admin(email: str) -> None:
    if not email.endswith("@example.com") or any(ch in email for ch in " '\";"):
        raise SystemExit(f"unexpected admin email: {email}")
    mysql_rows(f"UPDATE users SET is_admin = 1 WHERE email = '{email}'")


class Client:
    def __init__(self, base_url: str) -> None:
        self.base = base_url.rstrip("/")

    def request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        body: dict | None = None,
        timeout: float = 60,
    ) -> tuple[int, object, float, str | None]:
        data = None if body is None else json.dumps(body).encode()
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        started = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                raw = response.read()
                elapsed = time.perf_counter() - started
                payload = json.loads(raw) if raw else None
                return response.status, payload, elapsed, response.headers.get("X-RailLink-Instance")
        except urllib.error.HTTPError as error:
            elapsed = time.perf_counter() - started
            raw = error.read()
            try:
                payload = json.loads(raw) if raw else None
            except json.JSONDecodeError:
                payload = raw.decode(errors="replace")[:400]
            return error.code, payload, elapsed, error.headers.get("X-RailLink-Instance")

    def wait_ready(self, workers: int, timeout: float = 180) -> dict:
        deadline = time.time() + timeout
        last = "not up"
        while time.time() < deadline:
            try:
                code, health, _, _ = self.request("GET", "/health", timeout=3)
                ready_code, ready, _, _ = self.request("GET", "/health/ready", timeout=3)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                last = str(error)
                time.sleep(1)
                continue
            if (
                code == 200
                and isinstance(health, dict)
                and health.get("instance") == "loadtest"
                and ready_code == 200
                and isinstance(ready, dict)
                and ready.get("ok") is True
            ):
                try:
                    probe = probe_workers()
                except (RuntimeError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
                    last = str(error)
                    time.sleep(1)
                    continue
                if len(probe["worker_pids"]) == workers:
                    return {"health": health, "ready": ready, "probe": probe}
                last = f"gunicorn workers={len(probe['worker_pids'])} want {workers}"
            else:
                last = f"health={code} {health} ready={ready_code} {ready}"
            time.sleep(1)
        raise SystemExit(f"API did not become ready: {last}")

    def login(self, email: str, password: str) -> str:
        code, body, _, _ = self.request("POST", "/auth/login", body={"email": email, "password": password}, timeout=30)
        if code != 200 or not isinstance(body, dict) or "access_token" not in body:
            raise SystemExit(f"login failed for {email}: {code} {body}")
        return str(body["access_token"])

    def register(self, email: str, password: str) -> None:
        code, body, _, _ = self.request(
            "POST",
            "/auth/register",
            body={"email": email, "password": password},
            timeout=30,
        )
        if code not in (201, 409):
            raise SystemExit(f"register failed for {email}: {code} {body}")


def shorten(payload: object) -> str:
    text = payload if isinstance(payload, str) else json.dumps(payload, default=str)
    text = " ".join(text.split())
    return text[:300]


def book_one(client: Client, token: str, body: dict, barrier: threading.Barrier) -> Attempt:
    try:
        barrier.wait(60)
    except threading.BrokenBarrierError:
        return Attempt(None, 0.0, "barrier", None, None, None, token)
    started = time.perf_counter()
    try:
        status, payload, elapsed, instance = client.request("POST", "/bookings", token=token, body=body, timeout=90)
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as error:
        return Attempt(None, time.perf_counter() - started, str(error), None, None, None, token)
    ref = None
    detail = None
    if isinstance(payload, dict):
        if status == 201 and isinstance(payload.get("booking_ref"), str):
            ref = payload["booking_ref"]
        else:
            detail = shorten(payload.get("detail", payload))
    elif status != 201:
        detail = shorten(payload)
    return Attempt(status, elapsed, None, ref, detail, instance, token)


def burst(client: Client, jobs: list[tuple[str, dict]]) -> tuple[list[Attempt], float]:
    barrier = threading.Barrier(len(jobs))
    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        attempts = list(pool.map(lambda job: book_one(client, job[0], job[1], barrier), jobs))
    return attempts, time.perf_counter() - started


def latency_block(attempts: list[Attempt]) -> dict:
    def block(group: list[Attempt]) -> dict:
        samples = [item.elapsed * 1000 for item in group if item.status is not None]
        return {
            "n": len(samples),
            "p50": None if not samples else round(percentile(samples, 50) or 0, 1),
            "p95": None if not samples else round(percentile(samples, 95) or 0, 1),
        }

    return {
        "all_ms": block(attempts),
        "http_201_ms": block([item for item in attempts if item.status == 201]),
        "http_409_ms": block([item for item in attempts if item.status == 409]),
    }


def sql_tickets(schedule_id: int) -> list[Ticket]:
    rows = mysql_rows(
        "SELECT t.seat_no, t.status, b.seq, a.seq, t.booking_ref "
        "FROM tickets t "
        "JOIN schedule_stops b ON b.id = t.board_stop_id "
        "JOIN schedule_stops a ON a.id = t.alight_stop_id "
        f"WHERE t.schedule_id = {int(schedule_id)} "
        "ORDER BY t.id"
    )
    tickets = []
    for seat, status, board, alight, ref in rows:
        tickets.append(Ticket(seat, int(board), int(alight), status, ref))
    return tickets


def api_tickets(client: Client, admin_token: str, schedule_id: int, name_to_seq: dict[str, int]) -> list[Ticket]:
    code, body, _, _ = client.request("GET", "/admin/tickets", token=admin_token, timeout=60)
    if code != 200 or not isinstance(body, list):
        raise SystemExit(f"GET /admin/tickets failed: {code} {shorten(body)}")
    tickets = []
    for row in body:
        if not isinstance(row, dict) or row.get("schedule_id") != schedule_id:
            continue
        tickets.append(
            Ticket(
                str(row["seat_no"]),
                name_to_seq[str(row["origin"])],
                name_to_seq[str(row["destination"])],
                str(row["status"]),
                str(row["booking_ref"]),
            )
        )
    return tickets


def same_inventory(left: list[Ticket], right: list[Ticket]) -> bool:
    def key(ticket: Ticket) -> tuple:
        return (ticket.booking_ref, ticket.seat, ticket.board, ticket.alight, ticket.status)

    return sorted(map(key, left)) == sorted(map(key, right))


def pay_some(client: Client, attempts: list[Attempt], count: int) -> dict:
    winners = [item for item in attempts if item.status == 201 and item.booking_ref]
    if len(winners) > 1:
        count = min(count, len(winners) - 1)
    else:
        count = min(count, len(winners))
    paid = 0
    errors = []
    for item in winners[:count]:
        code, body, _, _ = client.request(
            "POST",
            f"/bookings/{item.booking_ref}/pay-mock",
            token=item.token,
            timeout=30,
        )
        if code == 200 and isinstance(body, dict) and body.get("status") == "paid":
            paid += 1
        else:
            errors.append({"booking_ref": item.booking_ref, "status": code, "detail": shorten(body)})
    return {"attempted": count, "paid": paid, "errors": errors[:3]}


def status_counts(attempts: list[Attempt]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in attempts:
        key = "transport_error" if item.status is None else str(item.status)
        counts[key] = counts.get(key, 0) + 1
    return counts


def evaluate(
    *,
    name: str,
    attempts: list[Attempt],
    duration_s: float,
    tickets: list[Ticket],
    api_view: list[Ticket],
    seats: list[str],
    fought_seat: str | None,
    capacity: int,
    pay: dict,
) -> dict:
    counts = status_counts(attempts)
    accepted = counts.get("201", 0)
    active = [ticket for ticket in tickets if ticket.status in ACTIVE]
    hops = hop_counts(tickets)
    outcomes = seat_outcomes(tickets, seats)
    by_status = Counter(ticket.status for ticket in tickets)
    samples = []
    for item in attempts:
        if item.status not in (201, 409) or item.error:
            samples.append({"status": item.status, "error": item.error, "detail": item.detail})
        if len(samples) == 3:
            break
    only_expected = all(item.status in (201, 409) and item.error is None for item in attempts)
    patterns = pattern_ok(tickets, seats, fought_seat)
    within = all(count <= capacity for count in hops)
    if fought_seat is None:
        filled = hops == [capacity, capacity]
    else:
        filled = hops == [1, 1]
    paid_ok = pay["errors"] == [] and pay["paid"] == pay["attempted"] and pay["paid"] >= 1
    if fought_seat is None:
        paid_ok = paid_ok and by_status.get("reserved", 0) >= 1 and by_status.get("paid", 0) >= 1
    checks = {
        "http_201_and_409_only": only_expected and accepted >= 1,
        "accepted_equals_active_tickets": accepted == len(active),
        "oversell_pairs_zero": oversell_pairs(tickets) == 0,
        "segment_within_capacity": within,
        "segment_result": filled and patterns,
        "admin_matches_sql": same_inventory(tickets, api_view),
        "pay_mock": paid_ok,
    }
    return {
        "scenario": name,
        "requests": len(attempts),
        "concurrency": len(attempts),
        "duration_s": round(duration_s, 3),
        "http": counts,
        "http_5xx": sum(count for code, count in counts.items() if code.isdigit() and code.startswith("5")),
        "latency": latency_block(attempts),
        "instances": sorted({item.instance for item in attempts if item.instance}),
        "capacity": capacity,
        "fought_seat": fought_seat,
        "active_tickets": len(active),
        "tickets_by_status": dict(by_status),
        "oversell_pairs": oversell_pairs(tickets),
        "segment_active_tickets": hops,
        "seat_outcomes": outcomes,
        "pay_mock": pay,
        "sample_failures": samples,
        "checks": checks,
        "oversell": 0 if checks["oversell_pairs_zero"] else oversell_pairs(tickets),
        "pass": all(checks.values()),
    }


def segment(code: str, stations: dict[str, int]) -> tuple[int, int]:
    board, alight = code
    return stations[board], stations[alight]


def make_jobs(tokens: list[str], schedule_id: int, stations: dict[str, int], specs: list[tuple[str, str]]) -> list[tuple[str, dict]]:
    if len(tokens) < len(specs):
        raise SystemExit(f"need {len(specs)} users, have {len(tokens)}")
    jobs = []
    for token, (seat, leg) in zip(tokens, specs):
        board, alight = segment(leg, stations)
        jobs.append(
            (
                token,
                {
                    "schedule_id": schedule_id,
                    "board_station_id": board,
                    "alight_station_id": alight,
                    "seat_nos": [seat],
                    "passenger_names": ["Load Tester"],
                },
            )
        )
    return jobs


def scenario_a_specs(requests: int, seat: str) -> list[tuple[str, str]]:
    full = requests // 2
    left = requests // 4
    specs = [(seat, "AC")] * full
    specs += [(seat, "AB")] * left
    specs += [(seat, "BC")] * (requests - len(specs))
    return specs


def scenario_b_specs(seats: list[str]) -> list[tuple[str, str]]:
    specs = []
    for seat in seats:
        for leg in ("AC", "AB", "BC"):
            specs.append((seat, leg))
    return specs


def create_run(client: Client, admin: str, suffix: str, label: str, capacity: int, when: date) -> dict:
    stations = {}
    names = {}
    for code, place in (("A", "Alpha"), ("B", "Beta"), ("C", "Gamma")):
        body = {"code": f"Z{suffix}{label}{code}", "name": f"Load {suffix} {label} {place}"}
        status, created, _, _ = client.request("POST", "/admin/stations", token=admin, body=body)
        if status != 201 or not isinstance(created, dict):
            raise SystemExit(f"create station failed: {status} {created}")
        stations[code] = int(created["id"])
        names[str(created["name"])] = {"A": 0, "B": 1, "C": 2}[code]
    status, train, _, _ = client.request(
        "POST",
        "/admin/trains",
        token=admin,
        body={"code": f"Z{suffix}{label}", "capacity": capacity, "business_rows": 0},
    )
    if status != 201 or not isinstance(train, dict):
        raise SystemExit(f"create train failed: {status} {train}")
    day = when.isoformat()
    status, schedule, _, _ = client.request(
        "POST",
        "/admin/schedules",
        token=admin,
        body={
            "train_id": train["id"],
            "service_date": day,
            "stops": [
                {"station_id": stations["A"], "depart_at": f"{day}T08:00:00", "fare_from_origin": "0.00"},
                {
                    "station_id": stations["B"],
                    "arrive_at": f"{day}T08:30:00",
                    "depart_at": f"{day}T08:32:00",
                    "fare_from_origin": "50.00",
                },
                {"station_id": stations["C"], "arrive_at": f"{day}T09:00:00", "fare_from_origin": "100.00"},
            ],
        },
    )
    if status != 201 or not isinstance(schedule, dict):
        raise SystemExit(f"create schedule failed: {status} {schedule}")
    seqs = [stop["seq"] for stop in schedule["stops"]]
    if seqs != [0, 1, 2]:
        raise SystemExit(f"expected stop seq 0,1,2, got {seqs}")
    return {
        "schedule_id": int(schedule["id"]),
        "train_code": train["code"],
        "capacity": int(train["capacity"]),
        "stations": stations,
        "name_to_seq": names,
        "service_date": day,
    }


def load_accounts(client: Client, count: int) -> tuple[str, list[str]]:
    suffix = secrets.token_hex(3)
    admin_email = f"lt-{suffix}-admin@example.com"
    log(f"registering admin and {count} passengers")
    client.register(admin_email, PASSWORD)
    promote_admin(admin_email)
    admin = client.login(admin_email, PASSWORD)
    emails = [f"lt-{suffix}-{index}@example.com" for index in range(count)]

    def signup(email: str) -> str:
        client.register(email, PASSWORD)
        return client.login(email, PASSWORD)

    with ThreadPoolExecutor(max_workers=8) as pool:
        tokens = list(pool.map(signup, emails))
    return admin, tokens


def run_scenario(
    client: Client,
    admin: str,
    tokens: list[str],
    *,
    name: str,
    suffix: str,
    label: str,
    capacity: int,
    when: date,
    spec_builder,
    fought_seat: str | None,
    pay_count: int,
) -> dict:
    seeded = create_run(client, admin, suffix, label, capacity, when)
    code, seat_map, _, _ = client.request(
        "GET",
        f"/schedules/{seeded['schedule_id']}/seats"
        f"?board_station_id={seeded['stations']['A']}&alight_station_id={seeded['stations']['C']}",
        token=tokens[0],
    )
    if code != 200 or not isinstance(seat_map, dict):
        raise SystemExit(f"seat map failed: {code} {shorten(seat_map)}")
    seats = [str(seat["seat_no"]) for seat in seat_map["seats"]]
    if len(seats) != capacity or seat_map.get("capacity") != capacity:
        raise SystemExit(f"seat map does not match capacity {capacity}: {seats}")
    if fought_seat is not None and seats[0] != fought_seat:
        raise SystemExit(f"expected fought seat {fought_seat}, seat map starts with {seats[0]}")
    specs = spec_builder(seats)
    log(f"{name}: {len(specs)} concurrent bookings on {seeded['train_code']} schedule {seeded['schedule_id']}")
    jobs = make_jobs(tokens, seeded["schedule_id"], seeded["stations"], specs)
    attempts, duration = burst(client, jobs)
    pay = pay_some(client, attempts, pay_count)
    sql_view = sql_tickets(seeded["schedule_id"])
    http_view = api_tickets(client, admin, seeded["schedule_id"], seeded["name_to_seq"])
    report = evaluate(
        name=name,
        attempts=attempts,
        duration_s=duration,
        tickets=sql_view,
        api_view=http_view,
        seats=seats,
        fought_seat=fought_seat,
        capacity=capacity,
        pay=pay,
    )
    report["train_code"] = seeded["train_code"]
    report["schedule_id"] = seeded["schedule_id"]
    report["service_date"] = seeded["service_date"]
    http = report["http"]
    latency = report["latency"]["all_ms"]
    log(
        f"workers scenario={name} requests={report['requests']} "
        f"201={http.get('201', 0)} 409={http.get('409', 0)} 5xx={report['http_5xx']} "
        f"p50_ms={latency['p50']} p95_ms={latency['p95']} duration_s={report['duration_s']} "
        f"oversell_pairs={report['oversell_pairs']} segment={report['segment_active_tickets']} "
        f"pass={str(report['pass']).lower()}"
    )
    return report


def assert_base_url(base_url: str) -> None:
    from urllib.parse import urlparse

    port = urlparse(base_url).port
    if port in DEV_PORTS:
        raise SystemExit(
            f"Refusing {base_url}. Those ports belong to the dev Compose stack. "
            "The load test publishes the API on 18080."
        )


def parse_workers(value: str) -> list[int]:
    workers = []
    for part in value.split(","):
        part = part.strip()
        if not part.isdigit() or int(part) < 1:
            raise SystemExit(f"Invalid worker count: {value}")
        workers.append(int(part))
    if not workers:
        raise SystemExit("Pass at least one worker count")
    return workers


def build_report(base_url: str, runs: list[dict]) -> dict:
    scenarios = [scenario for run in runs for scenario in run["scenarios"]]
    oversell_pairs = sum(scenario["oversell_pairs"] for scenario in scenarios)
    return {
        "tool": "loadtest/booking_load.py",
        "base_url": base_url,
        "project": PROJECT,
        "server": "gunicorn",
        "worker_class": "uvicorn.workers.UvicornWorker",
        "runs": runs,
        "worker_comparison": [
            {
                "workers": run["workers_requested"],
                "workers_observed": run["workers_observed"],
                "scenarios": [
                    {
                        "scenario": scenario["scenario"],
                        "requests": scenario["requests"],
                        "http": scenario["http"],
                        "http_5xx": scenario["http_5xx"],
                        "p50_ms": scenario["latency"]["all_ms"]["p50"],
                        "p95_ms": scenario["latency"]["all_ms"]["p95"],
                        "duration_s": scenario["duration_s"],
                        "oversell_pairs": scenario["oversell_pairs"],
                        "segment_active_tickets": scenario["segment_active_tickets"],
                        "pass": scenario["pass"],
                    }
                    for scenario in run["scenarios"]
                ],
                "pass": run["pass"],
            }
            for run in runs
        ],
        "oversell": oversell_pairs,
        "pass": bool(runs) and oversell_pairs == 0 and all(run["pass"] for run in runs),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="RailLink concurrent booking load test")
    parser.add_argument("--base-url", default=DEFAULT_BASE)
    parser.add_argument("--workers", default="2,4", help="Comma-separated Gunicorn worker counts")
    parser.add_argument("--requests-a", type=int, default=48, help="Concurrent bookings fighting one seat")
    parser.add_argument("--capacity-b", type=int, default=16, help="Seats on the train scenario B fills")
    parser.add_argument("--up", action="store_true", help="Start or recreate the load-test Compose stack")
    parser.add_argument("--down", action="store_true", help="Stop that stack afterwards. Does not delete volumes.")
    parser.add_argument("--self-check", action="store_true", help="Check the oversell rules and exit")
    parser.add_argument("--out", type=Path, help="Also write the JSON report to this path")
    args = parser.parse_args()

    self_check()
    if args.self_check:
        log("self-check ok")
        return 0
    if args.requests_a < 8 or args.requests_a % 4 != 0:
        raise SystemExit("--requests-a must be a multiple of 4 and at least 8")
    if args.capacity_b < 2 or args.capacity_b > 200:
        raise SystemExit("--capacity-b must be between 2 and 200")
    assert_base_url(args.base_url)
    workers = parse_workers(args.workers)
    if not args.up:
        raise SystemExit("Pass --up so this script starts the throwaway load-test stack, not another API.")

    ensure_docker_host()
    client = Client(args.base_url)
    runs = []
    report = None
    try:
        admin = None
        tokens: list[str] | None = None
        need = max(args.requests_a, args.capacity_b * 3)
        for index, count in enumerate(workers):
            start_stack(count, build=index == 0)
            ready = client.wait_ready(count)
            if tokens is None or admin is None:
                admin, tokens = load_accounts(client, need)
            assert tokens is not None and admin is not None
            suffix = secrets.token_hex(3)
            day = date.today() + timedelta(days=120)
            scenario_a = run_scenario(
                client,
                admin,
                tokens,
                name="A_same_seat",
                suffix=suffix,
                label="A",
                capacity=8,
                when=day,
                spec_builder=lambda seats, requests=args.requests_a: scenario_a_specs(requests, seats[0]),
                fought_seat="01A",
                pay_count=1,
            )
            scenario_b = run_scenario(
                client,
                admin,
                tokens,
                name="B_fill_train",
                suffix=suffix,
                label="B",
                capacity=args.capacity_b,
                when=day + timedelta(days=1),
                spec_builder=scenario_b_specs,
                fought_seat=None,
                pay_count=4,
            )
            observed = len(ready["probe"]["worker_pids"])
            passed = scenario_a["pass"] and scenario_b["pass"] and observed == count
            runs.append(
                {
                    "workers_requested": count,
                    "workers_observed": observed,
                    "worker_pids": ready["probe"]["worker_pids"],
                    "command": ready["probe"]["command"],
                    "instance": ready["health"].get("instance"),
                    "mysql": ready["ready"].get("mysql"),
                    "redis": ready["ready"].get("redis"),
                    "scenarios": [scenario_a, scenario_b],
                    "pass": passed,
                }
            )
            log(
                f"workers={count} observed={observed} "
                f"oversell_pairs={scenario_a['oversell_pairs'] + scenario_b['oversell_pairs']} "
                f"pass={str(passed).lower()}"
            )
        report = build_report(args.base_url, runs)
        text = json.dumps(report, indent=2)
        sys.stdout.write(text + "\n")
        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(text + "\n")
            log(f"wrote {args.out}")
        return 0 if report["pass"] else 1
    finally:
        if args.down:
            try:
                stop_stack()
            except SystemExit as error:
                log(str(error))
                if report is None:
                    raise


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
