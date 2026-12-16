# Technical manual

This note is the design behind the running system. The start steps are in `docs/system-setup-guide.md`. The table list is in `database/SCHEMA.md`.

## Programs

- API: Python 3.12, FastAPI, MySQL 8.4, Redis 7
- Website: React and Vite. The Docker image uses nginx to serve the built site and to pass `/api` to the API
- Phone: Expo SDK 58

`docker compose up --build` starts MySQL, Redis, the API, and the website.

## Main data

A train has many runs. A run is one train on one date. Each run has stops in order (`seq` starts at 0). The fare of a segment is the fare at the alight stop minus the fare at the board stop.

A booking belongs to one user and can have more than one ticket. Each ticket stores the seat, the board stop, the alight stop, and the fare. Status is `reserved`, `paid`, `cancelled`, or `used`.

Saved passengers, favourite trips, search history, and home stations are stored per user.

## Seat rule

A seat is taken only from its board stop to its alight stop. Two tickets clash when those ranges overlap. The same seat can be sold again after the first passenger gets off.

When a booking is created, the API locks the schedule row, then locks the overlapping ticket rows, then inserts. The database session uses `READ COMMITTED`, so a second request does not keep an old snapshot of free seats. Two bookings of the same overlapping seat end as one success and one 409.

An unpaid hold ends after `HOLD_MINUTES` (10 by default). A paid or used ticket is not cleared by that sweep.

## Payment and refund

Checkout uses Stripe test mode. A live key (`sk_live_`) is rejected. Card numbers are typed on Stripe's page, not in this system.

A paid, unused booking can be cancelled before departure. The refund is the whole fare. There is no 50%, 75%, or other partial rate. A used ticket is not refunded.

For a card-free local demo set `MOCK_PAYMENT_ENABLED=true` with an empty `STRIPE_SECRET_KEY`. Only an eligible hold without an existing payment or Checkout Session receives `mock_checkout_available`. The website can then offer `pay-mock`. The demo path sends no paid email.

## Chat

`POST /chat` runs only for the signed-in passenger. The model can search and prepare a card. The hold, the cancel, and the checkout run in the normal booking code after a short `yes` or the confirm button. The assistant replies in English. It cannot pay, refund, or open admin routes.

## Ticket code

A paid ticket has a signed code. The gate checks the signature before it looks the ticket up. A changed code is rejected. A real code works once.

## Mail

Hold mail and paid mail use SMTP. If `SMTP_HOST` is empty, no mail is sent and the booking still stands.
