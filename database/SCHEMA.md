# Database changes

Recreated on 22 Sep 2026 with `docker compose down -v && docker compose up -d`.
The old volume is gone. Current database: `railway` on `localhost:3306`.

## Demo runs stay on the current week

The seed SQL inserts **one run per demo train for today and the next 6 days**
when the MySQL volume is first created. Those dates used to stay frozen, so a
search after that week found nothing. The API now inserts any missing demo
runs for the same window when it starts, and again about once an hour. It uses
the database clock converted to Hong Kong time (UTC+8). Existing runs are not rewritten, and users,
bookings, and older dates stay. Re-applying `database/02_seed.sql` does the
same insert. Further dates are still added with `POST /admin/schedules`.

`schedules` has a unique key on `(train_id, service_date)`, so a train code
can run **once on a given date**. A return journey needs its own train code
(G6531 goes north, G6532 comes back).

The demo set is the trains in `02_seed.sql` (the through trains and the
connecting pairs). Each has a run on each day of the window. Older days remain
when the window moves forward, so the row count grows.

## What changed

| Before | Now |
|--------|-----|
| `routes` with a text `origin` and `destination` | Removed. There is no route table. |
| `schedules.route_id`, `depart_at`, `arrive_at`, `price` | `schedules` is only `train_id` + `service_date` |
| Station names typed into routes | `stations` (`code`, `name`) |
| One price for the whole route | `schedule_stops.fare_from_origin`, cumulative from the first stop |
| Ticket had `schedule_id` + `seat_no` only | Ticket also has `board_stop_id`, `alight_stop_id`, `fare` |

A fare between two stops is one subtraction. Futian is 68 and Humen is 207 on
G6531, so Futian → Humen is 139. The first stop is always 0. Station names in the app stay compact pinyin (`Futian`, `ShenZhenbei`, `GuangZhouNan`), except Hong Kong West Kowloon, whose code is still `HKW`.

## Tables

```
users
stations
trains
schedules          train_id + service_date, unique together
schedule_stops     seq, arrive_at, depart_at, fare_from_origin
tickets            board_stop_id, alight_stop_id, seat_no, fare, status
bookings           contact email and phone, Stripe payment, refund, email claims
duplicate_refunds  one extra refund per Stripe payment intent, linked to bookings.id
booking_events     held, paid, cancelled, hold_expired, checked_in, duplicate_refunded
idempotency_records
saved_passengers
favourites
search_history
user_preferences
```

## How the tables connect

This is the link between the main tables. It is the same idea as an ERD, written as a list. There is no separate diagram file.

- One `users` row can have many `bookings`.
- One `bookings` row can have many `tickets`. The refund amount and the Stripe ids sit on the booking, not on each seat.
- One `trains` row can have many `schedules`. One schedule is that train on one date.
- One `schedules` row has many `schedule_stops`, in `seq` order, starting at 0.
- A `tickets` row points at one schedule and at two stops on it: where the passenger boards and where they get off.
- `booking_events` only gains rows. A row is not edited later.
- `saved_passengers`, `favourites`, `search_history`, and `user_preferences` each belong to one user.

Search only returns a journey when the boarding stop has a smaller `seq` than the alighting stop, so the reverse direction does not match the same train.

Tickets use `reserved`, `paid`, `cancelled`, and `used` statuses. A `used`
ticket remains in the inventory calculation so check-in does not free its seat
while the train is still running. `trains.business_rows` describes the front
business-class rows. The user's saved passengers, favourite journeys, recent
searches, and station preferences are stored in the tables above.

## Seeded path for one day

G6531, 22 Sep 2026:

| seq | station | arrive | depart | fare from origin |
|-----|---------|--------|--------|------------------|
| 0 | Hong Kong West Kowloon | | 08:15 | 0 |
| 1 | Futian | 08:29 | 08:31 | 68 |
| 2 | ShenZhenbei | 08:38 | 08:40 | 75 |
| 3 | Humen | 08:58 | 09:00 | 207 |
| 4 | GuangZhouNan | 09:22 | | 247 |

G6532 is the same stations in reverse, departing GuangZhouNan at 10:05.
G6581 is only Hong Kong West Kowloon 09:00 → ShenZhenbei 09:18, fare 75.
G6551 is only Hong Kong West Kowloon 12:30 → Humen 13:10, fare 207, with no rows in between.
The evening return that used to share the G6581 code was removed, because one
train code cannot have two runs on the same date.

## Seat availability is per segment

A seat is occupied only between the stop where a passenger boards and the stop
where they alight. On G6531 (0 HKW, 1 FTN, 2 SZN, 3 HMN, 4 GZS) seat `01A` can
be sold twice: Hong Kong West Kowloon → ShenZhenbei and ShenZhenbei → GuangZhouNan.
Futian → Humen overlaps both and is refused.

Two journeys clash when
`existing.board_seq < wanted.alight_seq AND wanted.board_seq < existing.alight_seq`.
The check is in `backend/app/inventory.py`, not in a unique constraint, because
it compares ranges instead of equal values.

## Simultaneous bookings and unpaid holds

A booking locks its `schedules` row with `SELECT ... FOR UPDATE`, rechecks the
overlap with `SELECT ... FOR UPDATE` on the ticket rows, and inserts in one
transaction. Another booking on the same run waits for the first to commit.
The locking recheck reads the ticket the first booking just wrote, including
when the connection is still on REPEATABLE READ. The pool uses READ COMMITTED
so the other statements in that transaction also see committed rows.

A `reserved` ticket older than `HOLD_MINUTES` (10 by default), measured with
MySQL's own clock, is set to `cancelled`, which frees only its segment, unless
Stripe already has a succeeded Checkout Session for that booking. That charge
is marked paid while the seats are still reserved, or refunded if they were
already released. The API runs this pass every 30 seconds and before
inventory-related requests. Paid and used tickets are not touched. The same
pass inserts one `hold_expired` row per booking into `booking_events` when it
actually releases a hold. That table is append-only. `actor_user_id` is empty when the sweeper did it.
`bookings.checkout_session_ids` lists the Checkout Sessions started for the
booking. Apply `database/03_user_data.sql` to an existing database to add the
per-user tables and `business_rows` column, `database/04_booking_events.sql`
to add the audit log, and `database/05_checkout_sessions.sql` to add
`checkout_session_ids` on a database created before that column. The API also
adds the column on startup.

Timetable times are Hong Kong wall times. Hold deadlines are UTC. The server
compares the first boarding time with its UTC clock for sales and refunds.
A late charge is refunded when the seats are gone or boarding has closed.

The API creates `duplicate_refunds` on startup. The equivalent SQL is
`database/06_duplicate_refunds.sql`. Each extra charge records its own
payment intent, refund ID and `duplicate_refunded` event. The refund fields
on `bookings` belong to the original charge.
