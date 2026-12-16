"""Run one test command with fresh, loopback-only MySQL and Redis containers."""

import os
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path

SEED = Path(__file__).resolve().parents[1] / "database"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def start(stack, port, *args):
    cid = docker("run", "--rm", "-d", "-p", f"127.0.0.1::{port}", *args)
    stack.callback(subprocess.run, ["docker", "stop", cid], stdout=subprocess.DEVNULL)
    address = docker("port", cid, str(port))
    return cid, address


def main(command):
    if not command:
        sys.exit("Pass a test command, for example .venv/bin/python -m pytest")
    with ExitStack() as stack:
        mysql, sql = start(
            stack, 3306, "-v", f"{SEED}:/docker-entrypoint-initdb.d:ro",
            "-e", "MYSQL_DATABASE=railway", "-e", "MYSQL_USER=railway_tests",
            "-e", "MYSQL_PASSWORD=railway", "-e", "MYSQL_RANDOM_ROOT_PASSWORD=yes",
            "-e", "TZ=UTC", "mysql:8.4",
        )
        _, redis = start(stack, 6379, "redis:7")
        for _ in range(120):
            # The init server has only a socket. Wait for TCP and the last seed file.
            ready = subprocess.run(
                ["docker", "exec", mysql, "mysql", "-h127.0.0.1", "-urailway_tests",
                 "-prailway", "railway", "-e", "SELECT 1 FROM duplicate_refunds LIMIT 1"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            sys.exit("MySQL test seed did not finish. Check database/*.sql.")
        env = dict(os.environ, TEST_DATABASE_URL=f"mysql+pymysql://railway_tests:railway@{sql}/railway",
                   TEST_REDIS_URL=f"redis://{redis}/0", PYTEST_REQUIRE_MYSQL="1")
        return subprocess.call(command, env=env)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
