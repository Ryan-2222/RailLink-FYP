# Backend

FastAPI + MySQL 8.4 + Redis 7. From the repository root, [../README.md](../README.md) is the setup guide. `docker compose up --build` starts MySQL, Redis, this API, and the website. Swagger is http://localhost:8000/docs. Mailpit is not in that stack. An empty `SMTP_HOST` skips mail and leaves the booking as it is.

To run uvicorn on the host against the Compose database:

```bash
docker compose up -d db
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

## What the API adds for the web client

| Need | Endpoint |
|---|---|
| This process is up | `GET /health` → `{ "ok": true }` |
| This replica can reach MySQL, and Redis or the booking worker when those are configured | `GET /health/ready` → `{ "ok", "mysql", "redis", "worker" }`, HTTP 503 when one failed |
| A clock accurate to the millisecond, for the hold timer | `GET /time` → `{ "server_time": "2026-10-20T14:05:01.234" }` |
| When an unpaid booking releases its seats | `hold_expires_at` on every booking, in server time, `null` once paid or cancelled |
| The same request sent twice books once | `Idempotency-Key` header on `POST /bookings` and checkout. The retry gets the first answer back, with `Idempotent-Replayed: true` |
| Business class seats | `business_rows` on a train. The first rows are 2+1 (A, C, F) and each seat says `seat_class` |
| Train and times on a ticket | `train_code`, `service_date`, `depart_at`, `arrive_at` on every ticket |
| Saved passengers, favourites, search history, home stations | `/me/passengers`, `/me/favourites`, `/me/search-history`, `/me/preferences` |
| Admin ticket check-in | `POST /admin/tickets/{ticket_id}/check-in` changes a paid ticket to `used`; retries are safe |
| Admin audit trail | `GET /admin/booking-events?booking_ref=&date=` lists held, paid, cancelled, hold-expired and checked-in rows |

Seat layout uses every seat. Second class is 2+3 when the number of seats divides by 5, and 2+2 otherwise, so a train never advertises a seat that cannot be booked.

Unpaid reservations expire after `HOLD_MINUTES` (10 by default). The API runs an expiry pass every 30 seconds and also checks before booking, search, seat-map, order-list, and payment requests. The pass uses MySQL's clock, so the web timer and seat release use the same time source. Each booking it releases gets one `hold_expired` row in `booking_events`.

Payment uses Stripe Checkout in test mode. Set `STRIPE_SECRET_KEY` to an `sk_test_` key. `POST /bookings/{ref}/checkout` returns `{ "url", "session_id" }`. Existing clients keep using `url`. `session_id` is how a client confirms after it has lost the success URL. The browser returns to `/checkout/{ref}?session_id=...`, and `POST /bookings/{ref}/confirm` with `{ "session_id" }` marks the booking paid. Omit `session_id`, or `POST /bookings/{ref}/reconcile` with an empty body, to attach the paid Checkout Session stored for that booking (or found on Stripe by booking reference). Neither path needs `STRIPE_WEBHOOK_SECRET`. `POST /stripe/webhook` does the same when the secret is set and Stripe delivers `checkout.session.completed`. A live key is rejected. Hold expiry will not cancel a reserved booking whose Checkout Session has already succeeded: the seats are paid, or the charge is refunded if the seats were already released. A later sweep refunds a charge that succeeds after the hold was released. `POST /bookings/{ref}/pay-mock` remains for the automated seat tests only. The website does not call it, and it does not send the paid email.

A new booking can carry `contact_email` and `contact_phone`. One email is sent when the seats are held (`HOLD_MINUTES`, reference, passenger, seat, train, date, origin, destination, departure, fare, and expiry) and one when Stripe confirms payment. The paid message is HTML with a plain-text copy. Each paid seat has an inline QR, attached by content id, of that ticket's `ticket_code`. The hold message has the same ticket fields and no boarding code. A mail failure does not roll the booking back. Leave `SMTP_HOST` empty to skip sending. This project's preview points it at Gmail (`smtp.gmail.com`, port 587) from the gitignored `.env`.

`POST /bookings/{ref}/cancel` refunds a paid, unused booking before departure. `unpaid_only=true` releases an unpaid hold and leaves a paid ticket in place, so a phone timer cannot refund it. `REFUND_TIERS` is `hours:percent` pairs, for example `48:100,24:80,2:50,0:20`. The refund uses the same Stripe helper as an expired hold, stores `refund_amount` and `refund_id`, and cancels only that booking's paid tickets, so only their segment is freed. A used ticket is left as `used`. `GET /schedules/search` takes an optional `passengers` count from 1 to 9 and drops a run that still has seats but fewer than that on the segment. A sold-out run stays in the list. A booking's `seat_nos` and `passenger_names` use the same limit. `WAITING_ROOM_ENABLED` and `ASYNC_BOOKING_ENABLED` default to off. There is no admin control for the waiting room. When it is off, `POST /waiting-room/join` returns 400.

A paid ticket carries `ticket_code`, an Ed25519 signature over its booking reference, id, train, date and seat. The private key is `TICKET_SIGNING_KEY`, or a key derived from `JWT_SECRET` when that is empty. `POST /admin/tickets/scan` checks the signature before it looks the ticket up. A made-up or edited code is rejected. A genuine code marks the ticket `used` once; a second scan returns `already_used`, and the seat stays taken.

## Booking chat

`POST /chat` answers as the signed-in user. `LLM_PROVIDER` chooses the assistant:

| Value | Behaviour |
|---|---|
| `hkbu` | Default. HKBU GenAI at `HKBU_BASE_URL` (default `https://genai.hkbu.edu.hk/api/v1`), with `HKBU_API_KEY` and `HKBU_MODEL`. |
| `openai` | `OPENAI_BASE_URL` (default `https://api.openai.com/v1`), with `OPENAI_API_KEY` and `OPENAI_MODEL` (default `gpt-5-mini`). |

`hkbu` and `openai` share the OpenAI chat-completions client. Each keeps its own base URL, key, and model, so changing `LLM_PROVIDER` does not reuse the other vendor's key. A missing key, base URL, or model returns 503. A model that cannot be reached returns 502. There is no keyword fallback. Replies, card labels, and the confirmation word are English only. `yes` or the confirm button confirms a hold, checkout, or cancellation. `HKBU_MODEL` must be an exact deployment id from `GET /models` on that base URL (the default `gemini-3.8-flash` accepts tool calls). `gpt-5-mini` is sent without `temperature`, which that model rejects. The platform returns `tool_calls` and does not run them; this process runs the existing booking tools and sends the result back. A confirmed hold uses the same reservation email as `POST /bookings`. An unpaid hold is cancelled the same way as on the website, and only after the passenger confirms a cancel card. The assistant cannot change the account email or act as an admin. The key stays in the API environment. See [the assistant design](../docs/booking-chat-assistant.md) and the root [README](../README.md).

## Tests

```bash
cd backend
python -m pytest
```

The tests need MySQL (Compose publishes it on `127.0.0.1:3306`). They create their own train, run and users, and delete them afterwards. They do not call Stripe. Mark a test that does with `stripe_live`; it is skipped unless `STRIPE_SECRET_KEY` starts with `sk_test_`. Chat tests stub `httpx.post`, so they do not call HKBU or OpenAI and do not need a key. `tests/test_health.py` mocks MySQL and Redis, so those checks run without Docker. `tests/test_llm_provider.py` checks provider selection without MySQL.
