"""The one-seat race from test_booking_race.py, across two API processes.

A thread barrier fires the bookings together. Requests alternate between the
two processes, the way a load balancer would. One booking wins the seat.
"""

import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest

from app.db import SessionLocal
from app.models import Ticket

BACKEND = Path(__file__).resolve().parents[1]


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_until_up(port: int, name: str, log_path: str) -> None:
    deadline = time.time() + 40
    last = ""
    while time.time() < deadline:
        try:
            response = httpx.get(f"http://127.0.0.1:{port}/health", timeout=1)
        except httpx.HTTPError as error:
            last = str(error)
            time.sleep(0.2)
            continue
        if response.status_code == 200 and response.json().get("instance") == name:
            return
        last = response.text
        time.sleep(0.2)
    log = Path(log_path).read_text(errors="replace")[-4000:]
    pytest.fail(f"{name} did not start on {port}: {last}\n{log}")


@pytest.fixture(scope="module")
def api_workers(run):
    ports = [_free_port(), _free_port()]
    names = ["worker-a", "worker-b"]
    logs = []
    procs = []
    try:
        for port, name in zip(ports, names, strict=True):
            handle = tempfile.NamedTemporaryFile(prefix=f"raillink-{name}-", suffix=".log", delete=False)
            logs.append(handle)
            env = os.environ.copy()
            env["INSTANCE_NAME"] = name
            env["PYTHONUNBUFFERED"] = "1"
            procs.append(
                subprocess.Popen(
                    [
                        sys.executable,
                        "-m",
                        "uvicorn",
                        "app.main:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(port),
                        "--log-level",
                        "warning",
                    ],
                    cwd=BACKEND,
                    env=env,
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                )
            )
        for port, name, handle in zip(ports, names, logs, strict=True):
            _wait_until_up(port, name, handle.name)
        yield list(zip(ports, names, strict=True))
    finally:
        for proc in procs:
            proc.terminate()
        for proc in procs:
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        for handle in logs:
            handle.close()


def _book(ports: list[int], run, bodies: list[dict]) -> list[tuple[int, str]]:
    barrier = threading.Barrier(len(bodies))

    def once(item: tuple[int, dict]) -> tuple[int, str]:
        index, body = item
        barrier.wait()
        port = ports[index % len(ports)]
        response = httpx.post(
            f"http://127.0.0.1:{port}/bookings",
            json=body,
            headers=run.headers,
            timeout=30,
        )
        return response.status_code, response.headers.get("x-raillink-instance", "")

    with ThreadPoolExecutor(max_workers=len(bodies)) as pool:
        return list(pool.map(once, list(enumerate(bodies))))


def _body(run, board: str, alight: str, seat: str) -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station[board],
        "alight_station_id": run.station[alight],
        "seat_nos": [seat],
        "passenger_names": ["Race Tester"],
    }


def _active(run, seat: str) -> int:
    db = SessionLocal()
    try:
        return (
            db.query(Ticket)
            .filter(
                Ticket.schedule_id == run.schedule_id,
                Ticket.seat_no == seat,
                Ticket.status.in_(("reserved", "paid")),
            )
            .count()
        )
    finally:
        db.close()


def test_overlapping_requests_for_one_seat_have_one_winner_across_two_workers(run, api_workers):
    ports = [port for port, _name in api_workers]
    results = _book(ports, run, [_body(run, "A", "C", "01A") for _ in range(8)])
    codes = sorted(code for code, _name in results)

    assert codes == [201] + [409] * 7, results
    assert _active(run, "01A") == 1
    assert {name for _code, name in results} == {"worker-a", "worker-b"}


def test_non_overlapping_requests_for_one_seat_both_win_across_two_workers(run, api_workers):
    ports = [port for port, _name in api_workers]
    results = _book(ports, run, [_body(run, "A", "B", "01A"), _body(run, "B", "C", "01A")])
    codes = [code for code, _name in results]

    assert codes == [201, 201], results
    assert _active(run, "01A") == 2
    assert {name for _code, name in results} == {"worker-a", "worker-b"}
