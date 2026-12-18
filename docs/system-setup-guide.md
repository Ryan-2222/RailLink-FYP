# System setup guide

This file is the steps to start RailLink on one computer.

## What you need

- Docker, with Docker Compose
- A copy of this project
- For the chat: an HKBU GenAI key in `.env`
- For payment: a Stripe test key that starts with `sk_test_`

The phone app is not started by Docker. The phone steps are at the end.

## Set up `.env`

`.env.example` is the template. `.env` is the real file for this computer. Git ignores `.env`, so a password or a key in it is not pushed.

In the project folder:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Open `.env`. The table below is every key. Leave a line as it is when the setup column says to keep the example.

| Key | How to set it |
|---|---|
| `DATABASE_URL` | Keep `127.0.0.1`. That address is for uvicorn on the host. Tests use disposable services. Docker Compose replaces it inside the API container. |
| `DB_POOL_SIZE` | Keep `5`. How many database connections one API process keeps open. |
| `DB_MAX_OVERFLOW` | Keep `10`. Extra database connections allowed when the pool is busy. |
| `JWT_SECRET` | Change this before you share the machine. It signs the login token. |
| `JWT_EXPIRE_MINUTES` | Keep `1440` (one day) unless you want logins to expire sooner. |
| `TICKET_SIGNING_KEY` | Leave empty. The ticket QR key is then derived from `JWT_SECRET`. Set a 32-byte base64 seed only if the key must stay the same when `JWT_SECRET` changes. |
| `INSTANCE_NAME` | Leave empty. `/health` then uses the machine name. Set it when more than one API process shares one address. |
| `CORS_ORIGINS` | Keep `http://localhost:5173`. The browser origin that may call the API. |
| `PUBLIC_APP_URL` | Keep `http://localhost:5173`, the same value as `CORS_ORIGINS`. Stripe sends the passenger back here. |
| `HOLD_MINUTES` | Keep `10`. How long an unpaid hold lasts. A change also needs a website rebuild. |
| `MOCK_PAYMENT_ENABLED` | Defaults to `false`. Enable only for local demonstrations with an empty Stripe key. |
| `STRIPE_SECRET_KEY` | Put a Stripe test secret key. It must start with `sk_test_`. Empty means checkout returns 503. `sk_live_` is rejected. |
| `STRIPE_WEBHOOK_SECRET` | Optional. The `whsec_...` value from `stripe listen --forward-to localhost:8000/stripe/webhook`. Empty means the webhook route is off. Checkout can still be confirmed from the return page. |
| `STRIPE_API_BASE` | Leave empty to call Stripe. Tests can point this at a local stub. |
| `SMTP_HOST` | Keep `smtp.gmail.com` to send mail. Leave it empty to skip mail. The booking still stands. |
| `SMTP_PORT` | Keep `587` for Gmail. |
| `SMTP_USERNAME` | The Gmail address that sends the mail. The example is `raillink.cs@gmail.com`. |
| `SMTP_PASSWORD` | The Gmail app password. Leave empty if you are not sending mail. |
| `SMTP_FROM` | The From line on the email. The example is `RailLink <raillink.cs@gmail.com>`. |
| `SMTP_STARTTLS` | Keep `true` with Gmail on port 587. Authentication requires STARTTLS or implicit TLS. The sender verifies the certificate chain and server name before login. |
| `SMTP_USE_SSL` | Keep `false` on port 587. Use `true` only for an SSL port such as 465, and then set `SMTP_STARTTLS` to `false`. |
| `REDIS_URL` | Keep `redis://127.0.0.1:6379/0` for tools on the host. Docker Compose replaces it with `redis://redis:6379/0`. |
| `SEARCH_CACHE_ENABLED` | Keep `true`. Set `false` to always read train search from MySQL. |
| `SEARCH_CACHE_TTL_SECONDS` | Keep `15`. How long a search answer stays in Redis. |
| `ASYNC_BOOKING_ENABLED` | Keep `false`. `true` puts a booking on the Redis queue instead of saving it in the request. |
| `WAITING_ROOM_ENABLED` | Keep `false`. `true` makes passengers join a queue before they book. |
| `WAITING_ROOM_MAX_ACTIVE` | Keep `50`. How many people may hold a pass at once when the room is on. |
| `WAITING_ROOM_ADMIT_SECONDS` | Keep `180`. How long one pass lasts. |
| `WAITING_ROOM_FAIL_OPEN` | Keep `true`. If Redis is down, passengers can still book. `false` returns 503 instead. |
| `BOOKING_CLAIM_IDLE_MS` | Keep `15000`. How long a dead worker may hold a queued booking before another worker takes it. |
| `WORKER_HEARTBEAT_KEY` | Leave empty. Set a Redis key name, such as `booking:worker:heartbeat`, only if `/health/ready` should check the booking worker. |
| `WORKER_HEARTBEAT_MAX_AGE_SECONDS` | Keep `30`. The worker is treated as down when the heartbeat is older than this. |
| `LLM_PROVIDER` | Keep `hkbu`. The other choice is `openai`. A blank value or any other name is rejected. |
| `HKBU_BASE_URL` | Keep `https://genai.hkbu.edu.hk/api/v1` unless HKBU gives you another root. Used only when `LLM_PROVIDER=hkbu`. |
| `HKBU_API_KEY` | Your HKBU GenAI key. Chat returns 503 if this is empty while the provider is `hkbu`. Do not put this key in the website or the phone. |
| `HKBU_MODEL` | Keep `gemini-3.8-flash`, or paste an exact chat model id from `GET /api/v1/models`. The id is case-sensitive. |
| `OPENAI_BASE_URL` | Keep `https://api.openai.com/v1`. Used only when `LLM_PROVIDER=openai`. |
| `OPENAI_API_KEY` | The OpenAI key. Required only when `LLM_PROVIDER=openai`. |
| `OPENAI_MODEL` | Keep `gpt-5-mini` unless you use another exact model id. `gpt-5`, `gpt-5-mini`, and `gpt-5-nano` are sent without temperature. |

After you edit `.env` on a stack that is already running:

```bash
docker compose up -d --force-recreate api
```

If you also change `HOLD_MINUTES`, rebuild the website too: `docker compose up -d --build`.

## Start the website and the API

```bash
docker compose up --build
```

When the build finishes:

| What | Address |
|---|---|
| Website | http://localhost:5173 |
| API | http://localhost:8000 |
| API docs | http://localhost:8000/docs |

Demo passenger: `user@example.com` / `user12345`

Demo admin: `admin@example.com` / `admin123`

## Stop

```bash
docker compose down
```

`docker compose down -v` also deletes the database and Redis data. The next start builds the demo data again.

## Phone

Start the API first (`docker compose up --build`), then follow `mobile/README.md`.

- Android emulator: `http://10.0.2.2:8000`
- iOS simulator on the same computer: `http://127.0.0.1:8000`
- A real phone: `http://<the computer LAN IP>:8000`

Do not add `/api` on the phone. That prefix is only for the website.

## Two files that are not the normal start

`docker compose up` does not use these files.

- `docker-compose.replicas.yml` starts two API processes.
- `docker-compose.loadtest.yml` is a separate test stack on other ports.

Use them only when you are testing more than one API process, or the load test in `loadtest/README.md`.
