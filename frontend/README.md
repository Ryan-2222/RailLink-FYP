# RailLink web client

React 19 + TypeScript + Vite + Tailwind CSS v4. Phone-first, installable (PWA),
and usable offline for paid tickets. Talks to the FastAPI backend through the
Vite proxy at `/api`.

The previous client is kept in `../frontend-legacy` for reference.

## Run

```bash
# database and API (see ../README.md)
docker compose up -d
cd backend && .venv/bin/uvicorn app.main:app --reload

# this app
cd frontend
npm install
npm run dev            # http://localhost:5173
```

Demo login: `user@example.com` / `user12345`, admin `admin@example.com` / `admin123`.

The seed only covers seven days from when the database was created. To add
runs for the current week without touching existing data, re-run the
idempotent seed:

```bash
docker exec -i fyp-mysql mysql -urailway -prailway railway < database/02_seed.sql
```

The service worker (offline app shell) only runs in a production build:

```bash
npm run build && npm run preview   # http://localhost:4173
```

To try it on a phone on the same Wi-Fi: `npm run dev -- --host`, then open the
printed LAN address.

## Where each requirement lives

| Requirement | Code |
|---|---|
| FSM and one-way data flow (double tap safe) | `src/lib/fsm.ts`, `src/features/booking/machines.ts` |
| Hold timer synced to the server clock | `src/lib/serverClock.ts`, `src/lib/holds.ts`, `src/features/booking/HoldTimer.tsx`, `HoldWatcher.tsx` |
| SVG seat map (viewBox, 2+2 / 2+3 / 2+1, business gold) | `src/features/booking/SeatMap.tsx`, `seatLayout.ts` |
| TanStack Query cache persisted to IndexedDB | `src/lib/queryClient.ts`, `src/lib/queries.ts` |
| Optimistic favourites / station swap with rollback | `useOptimistic` in `src/lib/queries.ts` |
| Offline QR tickets in IndexedDB | `src/lib/wallet.ts`, `src/features/tickets/` |
| Offline app shell | `VitePWA` in `vite.config.ts` |
| WCAG 2.1 AA | semantic HTML, native `<dialog>`, focus management in `AppShell.tsx`, tokens in `src/styles.css` |

Developer-only pages (dev server only): `/dev/seat-map` previews all seat
layouts, and Account → Developer can make saves fail to show the rollback.

## Gate

An admin signs in on a phone and opens Admin → Gate. The camera reads the
passenger’s QR code. That code is signed by the server; the app cannot make
one. A paid ticket is marked used on the first scan. The same code scanned
again is already checked in, and the seat stays taken.
