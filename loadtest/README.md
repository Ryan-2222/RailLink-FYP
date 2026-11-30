# Booking load test

This is the concurrent-booking check for the FYP report. It sends many `POST /bookings` calls at once to a running API and then reads the tickets back. Oversell is 0 when no two active tickets (`reserved`, `paid`, or `used`) share a seat on overlapping segments.

The pytest files `backend/tests/test_booking_race.py` and `backend/tests/test_replica_race.py` are still the fast lock tests. They are not this load test. The race file runs in one process. The replica file starts two uvicorn processes from pytest. This script hits Gunicorn worker processes over HTTP, with MySQL and Redis behind them.

## What the dev server is

`backend/Dockerfile` starts one process:

```text
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

`docker compose up` uses that command. Day-to-day development is unchanged.

The load test does not attach to that stack. It uses `docker-compose.loadtest.yml`, project name `raillink-loadtest`, and the image in `loadtest/Dockerfile`. That file is not the everyday Compose file. The script refuses the development ports 8000, 3306, 5173, and 6379. There is no Mailpit service. That image copies `loadtest/serve.sh` and starts:

```text
gunicorn app.main:app --worker-class uvicorn.workers.UvicornWorker --workers $WEB_CONCURRENCY --bind 0.0.0.0:8000
```

Each worker is its own process, with its own database pool. `WEB_CONCURRENCY` is 2, then 4, unless you pass something else. Redis is up so the search-cache invalidation on a successful hold runs. The waiting room and the async booking queue stay off, so `POST /bookings` is the synchronous seat lock. `SMTP_HOST` is empty, so a hold does not open an SMTP connection. The mail function still runs and then skips sending. `LLM_PROVIDER` is `hkbu` and no model key is set, so this test does not call the booking assistant. `POST /chat` returns 503 until `HKBU_API_KEY` is provided.

| | Dev stack | This load test |
|---|---|---|
| Compose file | `docker-compose.yml` | `docker-compose.loadtest.yml` |
| Project | directory name, containers `fyp-*` | `raillink-loadtest` |
| API | http://localhost:8000 | http://127.0.0.1:18080 |
| MySQL | localhost:3306 | localhost:13306 |
| Redis | localhost:6379 | localhost:16379 |
| Process | one uvicorn | Gunicorn, N uvicorn workers |

Do not combine the two compose files. Do not run `docker compose down -v` in the dev project to reset this test. That deletes the dev database volume. To stop only the load-test containers and keep their volume:

```bash
docker compose -f docker-compose.loadtest.yml -p raillink-loadtest down
```

The script's `--down` flag runs that command. It never passes `-v`. The script also refuses a base URL on port 8000, 3306, 6379, or 5173.

## Run

From the repository root, with Docker running:

```bash
python3 loadtest/booking_load.py --self-check
python3 loadtest/booking_load.py --up --workers 2,4
```

`--up` builds the API image the first time, starts MySQL, Redis, and the API, runs both scenarios at 2 workers, recreates only the API with 4 workers, and runs both scenarios again. Add `--down` to stop the load-test project afterwards. Add `--out report.json` to copy the JSON into a file. That file is local output. Do not commit it.

Useful knobs:

| Flag | Default | Meaning |
|---|---|---|
| `--workers` | `2,4` | Gunicorn worker counts, in order |
| `--requests-a` | `48` | Concurrent bookings in scenario A. Multiple of 4, at least 8 |
| `--capacity-b` | `16` | Seats on the train in scenario B. Requests are `capacity × 3` |
| `--base-url` | `http://127.0.0.1:18080` | API. Dev ports are rejected |

The client is the Python standard library. It does not need the backend virtualenv. The API image installs `gunicorn` from `backend/requirements.txt`.

Scenario A and B each get a new train, created through the admin API, with `business_rows` 0 and three stops (A, B, C). Seat labels come from `GET /schedules/{id}/seats`. For these capacities the map is 2+2, so the first seat is `01A`. Passengers are registered through `POST /auth/register`. One admin user is promoted in the load-test database so the script can create the timetable and read `GET /admin/tickets`.

A few winning holds are then marked paid with `POST /bookings/{ref}/pay-mock`, which is the seat-test payment and does not call Stripe. The inventory check runs after that, so the rows include both `reserved` and `paid`.

## Scenarios

**A. One seat, overlapping segments.** 48 requests, one per passenger, released together on a barrier. Half ask for `01A` from A to C. A quarter ask for A to B. A quarter ask for B to C. A correct lock ends in one of two states: a single A–C ticket, or an A–B ticket and a B–C ticket on that seat and nothing else. Those two partial trips do not overlap, so both may exist. Two tickets that do overlap are an oversell.

**B. Fill the train.** Capacity 16. For every seat, three passengers request it at once: A–C, A–B, and B–C. That is 48 requests. Afterwards every seat is either one full ticket or the two non-overlapping partials. Each hop (A–B and B–C) then has exactly 16 active tickets, which is the capacity, and not more.

Active means `reserved`, `paid`, or `used`. The pass/fail count is not the seat-map `taken` flag. That flag is only free or taken, so a double sale would still look taken. The script reads the ticket rows from MySQL and checks them against `GET /admin/tickets`.

## How to read the output

Progress is on stderr. Stdout is one JSON object.

`pass` is true only when every check is true: HTTP statuses are 201 or 409, there is at least one 201, the number of 201s equals the number of active tickets, `oversell_pairs` is 0, no hop exceeds capacity, the seat patterns above hold, the admin list matches SQL, pay-mock succeeded, and the number of Gunicorn worker processes matches the requested count.

`oversell` at the top is the total number of overlapping active pairs across every scenario. The report value is 0 when the run passed that rule.

Per scenario:

| Field | Meaning |
|---|---|
| `http` | Response counts. Expect keys `201` and `409` only |
| `http_5xx` | Server errors. A pass has 0 |
| `latency.all_ms.p50` / `p95` | Nearest-rank latency in milliseconds for every completed HTTP response. Index `ceil(p/100 × n) - 1` |
| `latency.http_201_ms` / `http_409_ms` | The same split by status. 409s waited on the seat lock |
| `duration_s` | Wall time from the start of the burst to the last response |
| `segment_active_tickets` | Active tickets on hop A–B, then hop B–C |
| `seat_outcomes` | How many seats ended as a full journey, a split pair, empty, or something else |
| `tickets_by_status` | `reserved` and `paid` after pay-mock |
| `checks` | Each boolean that `pass` requires |
| `workers_observed` | Gunicorn worker processes inside the API container, not counting the master |

`worker_comparison` repeats the headline numbers for 2 workers and for 4 workers so they can be copied into the report.

Exit status is 0 when `pass` is true, and 1 otherwise.
