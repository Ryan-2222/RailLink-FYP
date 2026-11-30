# System setup guide

This file is the steps to start RailLink on one computer.

## What you need

- Docker, with Docker Compose
- A copy of this project
- For the chat: an HKBU GenAI key in `.env`
- For payment: a Stripe test key that starts with `sk_test_`

The phone app is not started by Docker. The phone steps are at the end.

## Start the website and the API

In the project folder:

```bash
cp .env.example .env
docker compose up --build
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
docker compose up --build
```

Open `.env` and set `HKBU_API_KEY` and `STRIPE_SECRET_KEY` if you want chat and checkout. Do not commit `.env`.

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
