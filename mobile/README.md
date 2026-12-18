# RailLink mobile

Expo SDK 58, React Native, and TypeScript, for the same booking API as `frontend/`. Admin editing stays on the web. An admin can check tickets at the gate from the phone.

## Run it against your API

Compose starts MySQL, Redis, and the API. It does not start this app. Leave the API container on port 8000. A second `uvicorn` on that port will not bind.

```bash
docker compose up -d
```

To run the API on the host instead, stop the API container first and follow [../README.md](../README.md). Then:

```bash
cd mobile
npm install
cp .env.example .env
# Put your computer's LAN address in .env, for example:
# EXPO_PUBLIC_API_BASE=http://192.168.1.20:8000
npx expo start
```

Open the project in Expo Go, or press `a` for an Android emulator. Sign out before changing the API address under Account. Switching servers clears local holds, checkout attempts, admission and cached results. It leaves orders on the original server intact. Omit `/api`, which is only the web dev proxy.

| Where the app runs | API address |
| --- | --- |
| iOS simulator or Expo web on this computer | `http://127.0.0.1:8000` |
| Android emulator | `http://10.0.2.2:8000` |
| A real phone | `http://<your computer's LAN IP>:8000` |

### Android debug build with a local Metro server

When Metro is bound to localhost and port 8081 is already in use, run these commands from `mobile/` with the emulator connected.

```bash
adb reverse tcp:8082 tcp:8082
EXPO_PUBLIC_API_BASE=http://10.0.2.2:8000 npx expo start --localhost --port 8082
```

In the React Native developer menu, choose **Change Bundle Location**, enter `127.0.0.1:8082`, and apply the change. Reopen RailLink. Repeat the `adb reverse` command after restarting the emulator. The API still uses `http://10.0.2.2:8000`.

### Connecting to the API

The phone build allows plain `http://` so a student project can talk to a laptop. Android gets that from the `expo-build-properties` plugin when you make a new native build; Expo Go already allows it. Put the computer's LAN address in `EXPO_PUBLIC_API_BASE` before you start Expo. Do not add `/api`. Use HTTPS once the API is deployed.

Demo accounts (same as the API seed): `user@example.com` / `user12345`, admin `admin@example.com` / `admin123`.

Stripe Checkout is the sandbox. Card `4242 4242 4242 4242`, any future date, any CVC. The API must have `STRIPE_SECRET_KEY=sk_test_...`. The phone sends `return_base` so Stripe can open the app again. A standalone build comes back to `raillink:///checkout/<ref>`. Expo Go comes back to its `exp://` address. The website does not send that parameter and still returns to `PUBLIC_APP_URL`.

## Tests

Shared booking rules (seat layout, hold clock, the state machine, the API client):

```bash
cd shared
npm install
npm test
```

End-to-end tests drive the Expo web build with Playwright. They use `e2e/mock-server.mjs`, a small stand-in for the API, so they do not need MySQL or Stripe.

```bash
cd mobile
npx playwright install chromium
npm run test:e2e
```

`npm run typecheck` checks the app without starting it.

## What is on the phone

Search, results, a passenger stepper for a party of 1 to 9, the seat map (business 2+1, second class 2+2 or 2+3), a hold countdown synced with `GET /time`, Stripe, orders, online tickets, and cancel. Zero on the stepper is not sent. A paid cancel before departure returns the full fare. A signed-in passenger can open the booking assistant. It replies in English only and asks before it holds seats, opens checkout, or cancels a hold. Opening a paid ticket requires a live session and a fresh response from the server. The app displays the signed `ticket_code` as a QR code and removes the old offline wallet on startup. The Gate tab is only on an admin account: the camera reads that code and `POST /admin/tickets/scan` checks it in. Phone steps for a passenger are also in [../docs/users-manual.md](../docs/users-manual.md).
