# RailLink

HKBU final-year project: a railway ticket booking system. A passenger searches a train, holds seats on one segment of the run, pays with Stripe in test mode, and shows a signed ticket at the gate. Staff check that ticket in from the admin gate.

| Part | Technology |
|------|------------|
| API | FastAPI (Python 3.12), Uvicorn |
| Database | MySQL 8.4 |
| Cache and queue | Redis 7 |
| Web | React, TypeScript, Vite. Node 22.12 or newer for a host dev server |
| Phone | Expo SDK 58, React Native. Compose does not start it |

- Search and booking take 1 to 9 passengers. The website and the phone use a +/− stepper. Zero can appear in the stepper and is not sent.
- `LLM_PROVIDER` defaults to `hkbu`. `openai` is the other choice. `fake` and any other name are rejected, and chat does not fall back to a keyword script.
- The assistant replies in English only. Hold, checkout, and cancel cards are English, and confirmation is a short `yes` or the button. Station aliases such as `西九龍` still select Hong Kong West Kowloon.
- Hold and paid mail use `SMTP_*`. An empty `SMTP_HOST` skips sending and leaves the booking as it is.
- The waiting room and the async booking queue stay off unless `WAITING_ROOM_ENABLED` or `ASYNC_BOOKING_ENABLED` is set. There is no admin switch. When the room is off, `POST /waiting-room/join` returns 400.

Seat inventory is protected by a database row lock and a transaction. Checkout uses Stripe's sandbox (`sk_test_` keys only). Card-free test checkout is opt-in.

A fresh installation from the source ZIP needs Docker and a copy of the example environment file. It does not need a machine-specific path. The setup steps for the source submission are in [docs/system-setup-guide.md](docs/system-setup-guide.md). The user's manual, systems manual, technical manual, short summary, and test cases are in the same `docs/` folder.

```bash
cp .env.example .env
docker compose up --build
```

On Windows PowerShell, copy the file with `Copy-Item .env.example .env`.

| | |
|---|---|
| Web | http://localhost:5173 (nginx port 80 inside the frontend container) |
| API | http://localhost:8000 |
| Swagger | http://localhost:8000/docs |
| MySQL | localhost:3306, database `railway` |
| Redis | localhost:6379 |
| Health | `curl http://localhost:8000/health` — the process is up |
| Ready | `curl -i http://localhost:8000/health/ready` — this replica can take a booking |

The UI calls `/api` on port 5173. The frontend container forwards that to the API. `CORS_ORIGINS` and `PUBLIC_APP_URL` both stay `http://localhost:5173`, so a direct call to port 8000 and Stripe's return URL use the same origin as the page.

Stop the stack with `docker compose down`. Add `-v` to delete the `mysql_data` and `redis_data` volumes as well. `docker-compose.replicas.yml` is a second file for two API processes behind nginx. `docker-compose.loadtest.yml` is a separate stack and is not started by `docker compose up`.


`/health/ready` is what a load balancer should use. It runs `SELECT 1` against MySQL. With `REDIS_URL` set, it pings Redis. With `WORKER_HEARTBEAT_KEY` set as well, it reads that key and treats the booking worker as up when the value is a unix time within `WORKER_HEARTBEAT_MAX_AGE_SECONDS` (default 30). The JSON names `mysql`, `redis`, and `worker`, each with `ok` and `error`. The HTTP status is 503 when any of them failed. The booking worker writes the heartbeat when that key is set.


## Configuration

Compose reads `.env`. Inside the API container it replaces `DATABASE_URL` with `mysql+pymysql://railway:railway@db:3306/railway`, because `db` is the database service and `127.0.0.1` is only for tools on the host. Holds stay at 10 minutes (`HOLD_MINUTES`). MySQL runs in UTC. The timetable uses Hong Kong time (UTC+8). Holds, new checkouts and refunds close at the chosen boarding stop’s departure. If a payment first reaches the server after boarding closes, the server refunds the charge.

| Variable | Value |
|----------|--------|
| `STRIPE_SECRET_KEY` | Secret key from the Stripe Dashboard (Developers → API keys). It must start with `sk_test_`. An `sk_live_` key is rejected. Leave it empty and checkout returns 503 instead of pretending to take payment. |
| `MOCK_PAYMENT_ENABLED` | Defaults to `false`. For a local card-free demo, set to `true` and leave `STRIPE_SECRET_KEY` empty. The website offers test checkout only for a hold without a previous Stripe session. |
| `STRIPE_WEBHOOK_SECRET` | The `whsec_...` signing secret printed by `stripe listen --forward-to localhost:8000/stripe/webhook`. The API refuses `POST /stripe/webhook` when this is empty. |
| `PUBLIC_APP_URL` | Where the passenger's browser loads the site. With Compose that is `http://localhost:5173`. Stripe's success and cancel URLs are built from it. Keep it the same as `CORS_ORIGINS`. |
| `TICKET_SIGNING_KEY` | Optional. A 32-byte Ed25519 seed, base64. Empty derives the boarding-pass key from `JWT_SECRET`, which is enough to develop and to run the tests. Set it when you want the key to stay put even if `JWT_SECRET` changes. Changing the key invalidates codes already saved on phones. |
| `SMTP_HOST` / `SMTP_PORT` | Where hold and paid emails are sent. Leave `SMTP_HOST` empty and the booking still completes without a message. This project's preview uses Gmail (`smtp.gmail.com`, port 587, `SMTP_STARTTLS=true`). `SMTP_USERNAME`, `SMTP_PASSWORD`, and `SMTP_FROM` stay in the gitignored `.env`. The example From address is `RailLink <raillink.cs@gmail.com>`. Compose does not replace those SMTP settings. |
| `REDIS_URL` | Search cache, waiting room, and the flash-sale queue. Host tools use `127.0.0.1`. Compose sets `redis://redis:6379/0`. |
| `LLM_PROVIDER` | `hkbu` (default) or `openai`. Anything else is rejected. Chat does not book without a model. |
| `HKBU_BASE_URL` | HKBU GenAI root, used only when `LLM_PROVIDER=hkbu`. Default `https://genai.hkbu.edu.hk/api/v1`. |
| `HKBU_API_KEY` | Bearer key for HKBU. Required when `LLM_PROVIDER=hkbu`. Do not commit it, and do not put it in the web or mobile app. |
| `HKBU_MODEL` | Exact deployment id from `GET /api/v1/models`. Default `gemini-3.8-flash`. |
| `OPENAI_BASE_URL` | Used only when `LLM_PROVIDER=openai`. Default `https://api.openai.com/v1`. |
| `OPENAI_API_KEY` | OpenAI key. Required when `LLM_PROVIDER=openai`. |
| `OPENAI_MODEL` | Exact model id for OpenAI. Default `gpt-5-mini`. |

Every key in `.env.example` is explained in [docs/system-setup-guide.md](docs/system-setup-guide.md). The three you usually type yourself are `HKBU_API_KEY`, `STRIPE_SECRET_KEY` (`sk_test_` only), and `SMTP_PASSWORD` if you want email.

After editing `.env`, recreate the API container: `docker compose up -d --force-recreate api`. `HOLD_MINUTES` is also baked into the web build, so a change there needs `docker compose up -d --build`.

## Booking chat

`POST /chat` is the signed-in passenger's assistant. It replies in English only, on the website and on the phone. What it may and may not do is in [docs/booking-chat-assistant.md](docs/booking-chat-assistant.md). The system prompt is `SYSTEM` in `backend/app/chat/service.py`, and the tools are `TOOL_SPECS` in `backend/app/chat/tools.py`. It can search trains, look at seats, and prepare a hold or the checkout page. A hold, checkout, or cancellation still starts only after a short `yes` or the confirm button. A Chinese word such as `好` does not confirm. The model may only call tools this API already implements. It does not change fares or who is allowed to book. A chat hold sends the same reservation email as `POST /bookings`. Payment and the paid email stay on the checkout page.

`LLM_PROVIDER` defaults to `hkbu`. `openai` is the other choice. A blank value, `fake`, or any other name is rejected. If the chosen key, base URL, or model is missing, `POST /chat` returns 503. If the model cannot be reached, it returns 502. Chat does not fall back to keyword matching.

| `LLM_PROVIDER` | What the API calls |
|---|---|
| `hkbu` | `HKBU_BASE_URL` with `HKBU_API_KEY` and `HKBU_MODEL`. |
| `openai` | `OPENAI_BASE_URL` with `OPENAI_API_KEY` and `OPENAI_MODEL`. |

HKBU GenAI Public REST v1 and OpenAI use one client. It posts to `{base}/chat/completions` with `Authorization: Bearer`, `Content-Type: application/json`, and `stream` set to false. There is no streaming. The call waits up to 45 seconds. The reply is `choices[0].message`. Text comes from `content`. A tool request comes back as `tool_calls[0].function.name` and `function.arguments` (a JSON string). The platform does not run the tool. This API runs it and sends the result on the next call, same as the existing booking loop.

`gpt-5`, `gpt-5-mini`, and `gpt-5-nano` reject `temperature` at every value, so those model ids are sent without that field. The default OpenAI id is `gpt-5-mini`. HKBU's default `gemini-3.8-flash` still receives `temperature` 0. If a deployment returns HTTP 400 because of `temperature`, the client retries that call once without the field. The error body is not shown to the passenger. Tool parameters in the same request omit JSON Schema keywords Gemini rejects. An integer `exclusiveMinimum` is sent as `minimum`. The Python models still check the original bounds.

`HKBU_MODEL` and `OPENAI_MODEL` have to be an exact deployment id. For HKBU, copy it from `GET /api/v1/models` on the base URL. That call needs the bearer key. `GET /api/v1/health` does not. The id is case-sensitive. The default `gemini-3.8-flash` is a chat deployment that accepts tool calls. Other chat ids on that API are `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gemini-3.1-pro-preview`, `gpt-6-astra`, `grok-4.7`, `kimi-k3`, `glm-5.2`, `qwen3.8-max`, `qwen3.7-plus`, `deepseek-v4.1-flash`, and `deepSeek-V4-Pro-hkbu`. `text-embedding-3-large` and `text-embedding-3-small` are embeddings, not chat.

Set the provider’s base URL to the API root ending in `/v1`. The client adds `/chat/completions`. In the ordinary Compose stack, the API reads the provider credentials from `.env`. The website never needs them. The optional replica configuration supplies its own environment to `api-a` and `api-b`. To demonstrate live chat there, configure the same provider and key on both API services.

The web tests run an isolated API against a local model stub. Their chat checks work without a live provider key.

The website and the Compose nginx proxy allow 120 seconds for one `POST /chat` or `POST /chat/confirm`. Each model call is capped at 45 seconds. The API stops the tool loop after 100 seconds and answers with what it has, so a slow chain does not sit until the page gives up. A booking usually searches, then looks up the saved passenger and the seats, then prepares the hold card. If that budget runs out, the passenger can send the request again.

To use HKBU, set `LLM_PROVIDER=hkbu`, `HKBU_API_KEY`, and leave the default base URL and model unless `GET /models` shows a different id. To use OpenAI GPT-5 mini, set `LLM_PROVIDER=openai` and `OPENAI_API_KEY`, and leave `OPENAI_MODEL=gpt-5-mini` unless the live model list shows a different exact id. The assistant code is in the API image, and the 120 second page limit is in the web image. Build both, which also loads `.env` into the API container:

```bash
docker compose up -d --build api frontend
```

The web image still does not receive the key. A later edit that only changes `.env` needs `docker compose up -d --force-recreate api`.

## Database init

On the first start, with an empty volume, MySQL runs the scripts in `database/` in order: `01_schema.sql`, `02_seed.sql`, `03_user_data.sql`. The API waits until that MySQL service is healthy before it starts.

The scripts do not run again while the volume exists. After you already have a volume and want an empty database:

```bash
docker compose down -v
docker compose up --build
```

Demo trains stay on today and the next 6 days. The first seed uses `CURDATE()`. After that, the API inserts any missing demo runs for that window when it starts, and again about once an hour, using the database clock. It does not delete users, bookings, or older runs, and it does not rewrite a run that is already there.

To fill that window on a database that is already running, without recreating the volume:

```bash
docker compose restart api
```

Or re-apply the same seed. It is safe to run more than once:

```bash
docker exec -i fyp-mysql mysql -urailway -prailway railway < database/02_seed.sql
```

From `backend/`, with `DATABASE_URL` pointing at that database:

```bash
python -m app.demo_window
```

## Stripe test mode

Set `STRIPE_SECRET_KEY` and, for webhooks, `STRIPE_WEBHOOK_SECRET`, as in the table above. Checkout sends the passenger to Stripe's hosted page. Use the test card `4242 4242 4242 4242`, any future expiry, and any CVC.

The browser returns to `PUBLIC_APP_URL`, which confirms the session. Stripe can also mark the booking paid by webhook. Install the [Stripe CLI](https://docs.stripe.com/stripe-cli), then on the host:

```bash
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded --forward-to localhost:8000/stripe/webhook
```

The CLI talks to the published API port. It does not go through the website. Put the printed `whsec_...` value in `STRIPE_WEBHOOK_SECRET` and recreate the API container.

The webhook accepts signed test events. A completed Checkout can still be awaiting payment. RailLink acknowledges that event and waits for a paid result before issuing tickets. Live-mode events are ignored. If using authenticated mail, enable STARTTLS or implicit TLS so the server certificate can be checked before login.

The webhook is optional. Checkout returns `url` and `session_id`. A client that misses the return URL sends that `session_id` to `POST /bookings/{ref}/confirm`, or calls `POST /bookings/{ref}/reconcile` with no body. Hold expiry asks Stripe before it releases a seat, and refunds a charge that succeeds after the seats are gone, so an empty webhook secret does not turn a paid Checkout into a dropped ticket.
## Demo accounts

| Email | Password | Role |
|-------|----------|------|
| `admin@example.com` | `admin123` | Admin, including the gate |
| `user@example.com` | `user12345` | Passenger |

Search by station name or code. Seeded runs:

| Train | Path |
|-------|------|
| `G6531` | Hong Kong West Kowloon → Futian → ShenZhenbei → Humen → GuangZhouNan |
| `G6532` | GuangZhouNan → Humen → ShenZhenbei → Futian → Hong Kong West Kowloon |
| `G6581` | Hong Kong West Kowloon → ShenZhenbei |
| `G6551` | Hong Kong West Kowloon → Humen (no stops in between) |

Hong Kong West Kowloon is station `HKW`. `XiJiuLong`, `西九龍`, `香港西九龍`, West Kowloon, and the older wording `Hong Kong West Kowloon Station` still find it.

Any earlier stop to any later stop on the same run is bookable, so `FTN` → `Humen` finds G6531 and charges the fare for that segment only. Use today's date. Demo runs cover today and the next 6 days, including on a volume created earlier.

In Swagger: login → Authorize → `Bearer <access_token>`.

## Try the booking path

1. `POST /auth/login` as the passenger.
2. `GET /stations` and note the two station ids.
3. `GET /schedules/search?origin=Futian&destination=Humen&date=YYYY-MM-DD&passengers=2`
   — `passengers` is optional and, when set, is 1 to 9. The website and the phone use a +/− stepper. The stepper can show 0, and that value is not sent. A run that still has seats but fewer than the party is left out. A sold-out run stays in the list.
4. `GET /schedules/{id}/seats`
5. `POST /bookings` with `schedule_id`, `board_station_id`, `alight_station_id`, `seat_nos`, and `passenger_names`. A booking holds 1 to 9 passengers. Optional `contact_email` and `contact_phone` are stored on the booking. A hold email goes out once when `SMTP_HOST` is set.
6. `POST /bookings/{booking_ref}/checkout` opens the Stripe sandbox page. The return trip calls `POST /bookings/{booking_ref}/confirm`. The paid email is sent from confirm and from the webhook, once.
7. `POST /bookings/{booking_ref}/cancel` releases an unpaid hold straight away. Calling it again after the hold has expired still succeeds. A paid, unused booking before departure is refunded in full through Stripe test mode. There is no partial refund. The orders page shows that amount before confirm.

An administrator manages stations, trains, runs, tickets and audit records through the website. The `/admin/runs` page calls `/admin/schedules` and the `/admin/audit` page calls `/admin/booking-events`. These API operations return 403 for an ordinary passenger. Check-in is `POST /admin/tickets/{ticket_id}/check-in`. `GET /admin/booking-events` lists the append-only log, filtered by `booking_ref` and `date`. A row is written in the same transaction when a booking is held, paid, cancelled, released by the hold sweeper, or checked in. The row is not updated afterwards. Repeating a request with the same Idempotency-Key does not write a second row.

## Tests

The automated unit, integration and browser tests were generated with AI. The project author also checked end-to-end journeys manually through the graphical interfaces. The [test guide](docs/test-cases.md) lists the scenarios, commands and expected results.

Start Docker and use the test runner below. It creates fresh MySQL 8.4 and Redis 7 containers on random loopback ports and removes them on exit. The preview can keep running.

```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python ../scripts/test-stack.py python -m pytest
```

When running from an extracted ZIP, one packaging test skips because the development metadata it checks is absent. The application tests still run. The flash-sale browser scenario runs separately with both queue flags enabled.

On Windows, activate with `.venv\Scripts\activate`.

Direct `python -m pytest` runs only the tests that can run without MySQL unless dedicated `TEST_DATABASE_URL` and `TEST_REDIS_URL` values are supplied. The runner sets both and requires MySQL, including for the seat races.

`backend/tests/test_booking_race.py` runs those races inside one process. `backend/tests/test_replica_race.py` starts two uvicorn processes. Neither starts Gunicorn. The HTTP load test in [loadtest/README.md](loadtest/README.md) books against a separate Compose project (`docker-compose.loadtest.yml`) with several Gunicorn workers, MySQL, and Redis, and checks that a seat is not sold twice. It listens on port 18080. It does not use the dev API on port 8000.

The Stripe tests in the suite do not call Stripe. The suite disables configured credentials. Chat tests stub the HTTP client. They do not call HKBU or OpenAI, and they do not need a key.

Frontend, from `frontend/`:

```bash
npm ci
npm run typecheck
npm run build
```

Node 22.12 or newer is required for Vite 8. `npm run dev` serves http://localhost:5173 and proxies `/api` to http://localhost:8000. Stop the Compose frontend first if port 5173 is already taken, or run only the database and API (`docker compose up -d db api`).

The browser suite uses the backend virtual environment above. It starts its own Vite server, API, and local Stripe and model stubs on ports 18995–18997. SMTP is disabled. Run the last command separately to exercise the optional waiting room and queue worker.

```bash
cd frontend
npx playwright install --with-deps chromium
npm run e2e
WAITING_ROOM_ENABLED=true ASYNC_BOOKING_ENABLED=true npm run e2e -- flash-sale.spec.ts
```

## Develop on the host

Compose can run MySQL alone, or MySQL and the API, while you use reload locally.

```bash
docker compose up -d db

cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

```bash
cd frontend
npm install
npm run dev
```

The service worker is registered in the production build (`npm run build && npm run preview`, port 4173). To open the dev server on a phone on the same Wi-Fi: `npm run dev -- --host`.

More detail: [backend/README.md](backend/README.md) and [frontend/README.md](frontend/README.md).

## How a booking stays correct

Fares are `fare_from_origin` on each stop, so a segment fare is one subtraction. The same seat can be sold again on a part of the run nobody is riding. Overlapping journeys get 409.

Booking locks the run's `schedules` row (`SELECT ... FOR UPDATE`), rechecks the overlap with `SELECT ... FOR UPDATE` on the ticket rows, and inserts in one transaction. Two or three people asking for the same seat on overlapping journeys at the same moment get one 201 and the rest 409. Connections use READ COMMITTED. The locking recheck also sees the winning ticket when a connection is still on MySQL's default REPEATABLE READ, whose snapshot would otherwise hide a hold committed while this request waited.

An unpaid (`reserved`) ticket older than `HOLD_MINUTES` (default 10) is cancelled by a background pass every 30 seconds, and again before inventory or booking requests. Paid and checked-in (`used`) tickets keep the seat.

- `GET /time` returns the database clock to the millisecond. The hold timer syncs to it.
- A booking reports `hold_expires_at` in that clock, or null once paid or cancelled.
- `POST /bookings` honours an `Idempotency-Key` header, so a retry after a dropped connection books once.
- Idempotency claims commit with the booking in one transaction.
- `business_rows` on a train marks the front rows as business class (2+1). Each seat reports `seat_class`. Second class is 2+3 when that uses every seat, and 2+2 otherwise.
- A ticket includes its train code, date, departure, and arrival.
- `/me/passengers`, `/me/favourites`, `/me/search-history`, and `/me/preferences` store the signed-in user's saved data.
- A paid ticket carries `ticket_code`, an Ed25519 signature. `POST /admin/tickets/scan` checks the signature before it looks the ticket up.

## Layout

| File | Role |
|------|------|
| `docker-compose.yml` | MySQL, Redis, API, and the web UI. The API waits until the database and Redis are healthy |
| `database/*.sql` | Schema, demo seed, booking-flow columns, and per-user tables. Run once on an empty volume |
| `backend/app/main.py` | App, CORS, `/health`, `/health/ready`, create tables on boot |
| `backend/app/health.py` | MySQL, Redis, and booking-worker checks for `/health/ready` |
| `backend/app/models.py` | Tables. A run has stops. A ticket stores the boarding and alighting stop. A booking stores contact details |
| `backend/app/inventory.py` | Which seats are free on a segment, and hold expiry |
| `backend/app/routers/bookings.py` | Lock the schedule row, recheck the overlap, insert in one transaction. Checkout calls Stripe. Cancel refunds a paid unused booking |
| `backend/app/payments.py` | Stripe Checkout in test mode, refund if the hold has already lapsed |
| `backend/app/mailer.py` | Hold and paid emails through SMTP. The paid email embeds each ticket's gate QR |
| `backend/app/refunds.py` | Turns a full-fare refund into the cents Stripe expects |
| `backend/app/routers/admin.py` | Stations, trains, schedules, ticket list, and check-in |
| `frontend/` | React client. Production image proxies `/api` to the API |
| `mobile/` | Expo client for search, seats, holds, Stripe, tickets, and the gate |
| `shared/` | Booking states, journey requests, queue and chat handling, and ticket rules used by both clients |

An overlapping seat request can produce the following HTTP 409 response.

```json
{"detail": {"code": "seat_taken", "message": "Seat 01A was just taken. Please choose another seat.", "seats": ["01A"]}}
```

`code` is always `seat_taken`. `message` is the sentence the website shows. If every seat on that part of the run is already held, the sentence says the journey is sold out. A transfer names the train in parentheses so the seat map for that leg reloads.

## Mobile app

`mobile/` is the Expo SDK 58 client: search with a party of 1 to 9, seats, holds, Stripe, tickets, and the gate. Compose does not start it. See `mobile/README.md` for how to point it at this API from a phone or emulator. The phone may pass `return_base` on checkout so Stripe opens the app again; the website leaves that out and still returns to `PUBLIC_APP_URL`.
