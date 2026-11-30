# RailLink

Railway ticket booking. Docker starts MySQL, Redis, the API, and the website. The phone is separate.

```bash
cp .env.example .env
docker compose up --build
```

On Windows PowerShell, copy the file with `Copy-Item .env.example .env`.

Put `HKBU_API_KEY` and `STRIPE_SECRET_KEY` in `.env` before the first start if you want the chat and checkout. `STRIPE_SECRET_KEY` must start with `sk_test_`.

| | |
|---|---|
| Web | http://localhost:5173 |
| API | http://localhost:8000 |
| Swagger | http://localhost:8000/docs |

Demo login: `user@example.com` / `user12345`. Admin: `admin@example.com` / `admin123`.

Stop with `docker compose down`. Add `-v` to delete the database and Redis volumes as well.

The phone is not started by Compose. See [mobile/README.md](mobile/README.md).
