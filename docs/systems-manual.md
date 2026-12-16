# Systems manual

## What this system is for

RailLink is a small railway booking system for an HKBU final-year project. A passenger searches a train, holds seats, pays in Stripe test mode, and shows a signed ticket at the gate. Staff check that ticket in.

The main problem is that the same seat can be sold on different parts of one train, but not on overlapping parts. Two people must not get the same seat for the same part of the trip.

## What a user can do

- Search by station name or code, date, and party size (1 to 9).
- Book one train, or one change of train.
- Hold seats for about 10 minutes, then pay or let the hold end.
- Get the full fare back if a paid, unused booking is cancelled before departure.
- View paid ticket QR codes while signed in and online. Each opening checks the current account’s bookings with the server.
- Ask the English booking assistant to prepare a hold, checkout, or cancel. The passenger still has to confirm.
- An admin can manage the timetable and scan tickets at the gate.

## How a normal booking moves

1. The passenger searches.
2. The system lists trains that run in the right direction on that date.
3. The passenger picks seats. The API locks that train and checks the seat again before it inserts the tickets.
4. The tickets stay `reserved` until payment or until the hold time ends.
5. Stripe test checkout marks them `paid` and sends the paid email if mail is set up.
6. The gate scan marks a paid ticket `used`.

If two people take the same overlapping seat at the same time, one booking succeeds and the other gets 409.

## Parts

| Part | Role |
|---|---|
| Website | What the passenger and admin use in the browser |
| API | Search, booking, payment, chat, and the gate |
| MySQL | Users, trains, tickets, payments |
| Redis | Search cache. The waiting room and the flash-sale queue stay off unless they are turned on in `.env` |
| Phone | Same booking API. It is not started by `docker compose up` |

The website container serves the pages and forwards `/api` to the API. The passenger's browser talks to port 5173 only.

## What is not on in a normal start

- The waiting room. Joining it returns 400 while it is off.
- The async booking queue. A booking is saved in the same request.
- The two-API replica file and the load-test file. They are not part of `docker compose up`.
