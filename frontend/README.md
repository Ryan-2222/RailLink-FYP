# RailLink web client

React 19 + TypeScript + Vite + Tailwind CSS v4. Desktop-first and responsive
down to a phone browser and installable (PWA). Tickets require sign-in and a live connection. The client calls `/api` on its own origin.
The Vite dev server proxies that to the API. The Docker image does the same
with nginx.

## Run

The repository root starts the database, the API, and this UI together:

```bash
cp .env.example .env
docker compose up --build
```

The site is http://localhost:5173. See [../README.md](../README.md).

For hot reload, leave the Compose frontend stopped so port 5173 is free:

```bash
docker compose up -d db api
cd frontend
npm install
npm run dev            # http://localhost:5173
```

Demo login: `user@example.com` / `user12345`, admin `admin@example.com` / `admin123`.

Search and booking take 1 to 9 passengers. The party control is a +/− stepper. Zero can appear in the stepper and is not sent with the search. The booking assistant replies in English only, and it asks before it holds seats, opens checkout, or cancels a hold. A paid booking cancelled before departure is refunded in full. How to use the site is in [../docs/users-manual.md](../docs/users-manual.md).

The waiting room is shown only when the API has `WAITING_ROOM_ENABLED` set. There is no admin button for that flag. When it is off, joining the room returns 400.

With Docker running and the [backend virtual environment](../README.md#tests) installed, run `npx playwright install chromium` once and then `npm run e2e`. The runner creates dedicated MySQL and Redis containers. Playwright starts its own API, Vite server and local Stripe and model stubs.

Demo runs stay on today and the next 6 days. The API adds any missing ones
when it starts, and does not delete bookings. If a search for today is empty
because the volume was created earlier, restart the API or re-apply the seed:

```bash
docker compose restart api
# or, from the repository root
docker exec -i fyp-mysql mysql -urailway -prailway railway < database/02_seed.sql
```

The service worker (offline app shell) only runs in a production build:

```bash
npm run build && npm run preview   # http://localhost:4173
```

To try it on a phone on the same Wi-Fi: `npm run dev -- --host`, then open the
printed LAN address.

## Layout

The same routes and the same markup serve every width. Only the arrangement changes.

| Width | Arrangement |
| --- | --- |
| Under 768px | One column, bottom tab bar, assistant as a sheet under the header |
| 768px and up | Top navigation, assistant as a panel over the right edge |
| 1024px and up | Two panes: results with a filter rail, booking with a price column, tickets as list and pass, admin with a sidebar |
| 1280px and up | Three panes on results and booking. The results list uses timetable columns once its pane is wide enough; otherwise each journey keeps its train and change on the card. The assistant docks beside the page instead of covering it |

Shared pieces are in `src/components/ui.tsx` (`Panel`, `SHELL_WIDTH`) and the
`data-table` class in `src/styles.css`, which turns table rows into labelled
blocks on a phone.

## Where each requirement lives

| Requirement | Code |
|---|---|
| FSM and one-way data flow (double tap safe) | `src/lib/fsm.ts`, `../shared/src/booking.ts` |
| Hold timer synced to the server clock | `src/lib/serverClock.ts`, `src/lib/holds.ts`, `src/features/booking/HoldTimer.tsx`, `src/features/booking/HoldWatcher.tsx` |
| SVG seat map (viewBox, 2+2 / 2+3 / 2+1, business gold) | `src/features/booking/SeatMap.tsx`, `src/features/booking/seatLayout.ts` |
| Selected queries persisted to IndexedDB, excluding tickets | `src/lib/queryClient.ts`, `src/lib/queries.ts` |
| Optimistic favourites / station swap with rollback | `useOptimistic` in `src/lib/queries.ts` |
| Online QR tickets | `src/features/tickets/TicketsPages.tsx`, `../shared/src/tickets.ts` |
| Offline app shell | `VitePWA` in `vite.config.ts` |
| Keyboard and screen reader support | semantic HTML, native `<dialog>`, focus management in `AppShell.tsx`, tokens in `src/styles.css` |

Developer-only pages (dev server only): `/dev/seat-map` previews all seat
layouts, and Account → Developer can make saves fail to show the rollback.

## Gate

An admin signs in on a phone and opens Admin → Gate. The camera reads the
passenger’s QR code. That code is signed by the server; the app cannot make
one. A paid ticket is marked used on the first scan. The same code scanned
again is already checked in, and the seat stays taken.
