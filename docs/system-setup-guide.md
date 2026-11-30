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

Open `.env`. Most lines can stay as they are. Fill these:

| Name | What to put |
|---|---|
| `HKBU_API_KEY` | Your HKBU GenAI key. Chat returns 503 if this is empty. |
| `STRIPE_SECRET_KEY` | A Stripe test secret key. It must start with `sk_test_`. Checkout returns 503 if this is empty. A live key (`sk_live_`) is rejected. |
| `SMTP_PASSWORD` | The Gmail app password, if you want hold and paid email. Leave it empty and the booking still works, but no email is sent. |

Leave `LLM_PROVIDER=hkbu` unless you want OpenAI. For OpenAI, set `LLM_PROVIDER=openai` and fill `OPENAI_API_KEY`.

`DATABASE_URL` in this file uses `127.0.0.1` for tests on the host. Docker Compose replaces it inside the API container, so do not change it to `db` yourself.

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
