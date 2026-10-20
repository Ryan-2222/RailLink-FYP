# Railway ticket booking backend

FastAPI + MySQL. Segment-aware seat inventory is protected by a database row lock and transaction. Stripe is not connected yet; the current payment endpoint is a mock.

## Run

```bash
cd /Users/ryan_2222/Program/FYP
cp -n .env.example .env
docker compose up -d
# First start: MySQL runs database/01_schema.sql then 02_seed.sql
# Already had a volume? Recreate empty DB with:
#   docker compose down -v && docker compose up -d

cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Optional if you skipped Docker init: python -m app.seed
uvicorn app.main:app --reload
```

API: http://localhost:8000  
Swagger: http://localhost:8000/docs  
Health: `curl http://localhost:8000/health`

## Demo accounts

- `admin@example.com` / `admin123`
- `user@example.com` / `user12345`

Search by station name or code. Seeded runs and their stops:

| Train | Path |
|-------|------|
| `G6531` | Hong Kong West Kowloon → Futian → Shenzhen North → Humen → Guangzhou South |
| `G6532` | Guangzhou South → Humen → Shenzhen North → Futian → Hong Kong West Kowloon |
| `G6581` | Hong Kong West Kowloon → Shenzhen North |
| `G6551` | Hong Kong West Kowloon → Humen (no stops in between) |

Any earlier stop to any later stop on the same run is bookable, so
`FTN` → `Humen` finds G6531 and charges the fare for that segment only.
Use today's date (seed covers 7 days).

In Swagger: login → Authorize → `Bearer <access_token>`.

## Try the booking path

1. `POST /auth/login` as the user.
2. `GET /stations` — note the `id` of the two stations you want.
3. `GET /schedules/search?origin=Futian&destination=Humen&date=YYYY-MM-DD`
4. `GET /schedules/{id}/seats`
5. `POST /bookings` with `schedule_id`, `board_station_id`, `alight_station_id`,
   `seat_nos`, `passenger_names`
6. `POST /bookings/{booking_ref}/checkout` — Stripe sandbox page. The return trip calls `POST /bookings/{booking_ref}/confirm`. `pay-mock` remains for tests only.
7. `POST /bookings/{booking_ref}/cancel` — only while still `reserved`

Admin: login as admin, then `/admin/stations|trains|schedules|tickets`. A normal user gets 403.

## Layout

| File | Role |
|------|------|
| `app/main.py` | App, CORS, `/health`, create tables on boot |
| `app/models.py` | Tables. A run has `schedule_stops`; a ticket stores its boarding and alighting stop |
| `app/serializers.py` | Shared response builders |
| `app/inventory.py` | Which seats are free on a segment |
| `app/routers/auth.py` | Register / login / JWT |
| `app/routers/stations.py` | Station list for search forms |
| `app/routers/schedules.py` | Segment search + schedule detail + seat map |
| `app/routers/bookings.py` | Naive insert (check then insert, **no lock**) |
| `app/routers/admin.py` | Stations / trains / schedules CRUD + ticket list |
| `backup/seed.py` | Demo stations, trains and stopping patterns |

Fares are stored as `fare_from_origin` on each stop, so a segment fare is one
subtraction. Seats are sold per segment: the same seat can be booked again on a
part of the run nobody is riding, and overlapping journeys get a 409. Pass
`board_station_id` and `alight_station_id` to the seat map to see availability
for one journey instead of the whole run.

Booking locks the run's `schedules` row (`SELECT ... FOR UPDATE`), rechecks the
overlap, and inserts in one transaction, so two people asking for the same seat
on overlapping journeys at the same moment get one 201 and one 409. Connections
use READ COMMITTED; under MySQL's default REPEATABLE READ the waiting request
would recheck against an old snapshot and sell the seat twice.

An unpaid (`reserved`) ticket older than `HOLD_MINUTES` (default 10) is
cancelled by a background pass every 30 seconds and before inventory or booking
requests. Paid and checked-in (`used`) tickets continue to occupy their seat.

## Support for the web client

- `GET /time` returns the database clock to the millisecond, which the hold timer syncs to.
- A booking reports `hold_expires_at`, the server time when an unpaid hold ends.
- `POST /bookings` honours an `Idempotency-Key` header, so a retry after a dropped connection books once. Payment is Stripe Checkout in test mode (`sk_test_` only).
- Idempotency claims and their responses commit with the booking/payment in one transaction, so a process crash cannot leave a completed booking with a permanently pending key.
- A train has `business_rows`. Those front rows are business class (2+1) and each seat reports its `seat_class`. Second class is 2+3 when that uses every seat, 2+2 otherwise.
- A ticket includes its train code, date, departure and arrival, so the client does not look the schedule up again.
- `/me/passengers`, `/me/favourites`, `/me/search-history` and `/me/preferences` store the signed-in user's saved data.
- Admins can check in a paid ticket with `POST /admin/tickets/{ticket_id}/check-in`. Repeating check-in returns the already-used ticket.

## Tests

Needs the Docker MySQL running. Tests create their own stations, train, run and
user, and delete them afterwards.

```bash
cd backend
.venv/bin/python -m pytest
```
