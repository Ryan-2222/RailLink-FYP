# Test cases

These cases match the tests in the project. Black-box cases use the API or the website as a user would. White-box cases check a rule inside the booking code.

Run the API tests from `backend/` after `docker compose up` has started MySQL:

```bash
python -m pytest
```

The browser tests need the website on http://localhost:5173. From `frontend/`:

```bash
npm run e2e
```

The result of a case is pass when that test exits 0. This file does not paste a machine log. Run the command above and keep the output with the submission if a result sheet is required.

## Black-box

| Case | What to do | Expected result | Where |
|---|---|---|---|
| Search | Search Futian to Humen for today | Trains for that segment are returned. A sold-out train can still be listed | `backend/tests/test_booking_flow.py`, `frontend/e2e/booking-flow.spec.ts` |
| Party size | Ask for 2 passengers on a train with 1 seat left | That train is left out. A train with 0 seats can still show as sold out | `frontend/e2e/booking-flow.spec.ts` |
| Hold | Book a free seat while signed in | Status is reserved. The same request with the same idempotency key does not book twice | `backend/tests/test_booking_flow.py` |
| Cancel unpaid | Cancel a hold | Seats can be booked again. A second cancel does not fail just because the hold is already gone | `backend/tests/test_cancel_hold.py` |
| Pay | Complete Stripe test checkout, or the test payment helper | Ticket becomes paid. The paid email is sent only when SMTP is set | `backend/tests/test_booking_flow.py`, `backend/tests/test_stripe_sandbox.py` |
| Refund | Cancel a paid, unused booking before departure | The whole fare is refunded. A used ticket is refused | `backend/tests/test_booking_flow.py` |
| Gate | Scan a real ticket code, then scan it again | First scan is used. Second scan is already used | `backend/tests/test_api_features.py` |
| Chat | Ask for a booking in English, then reply `yes` | A card is shown first. `好` does not confirm. The assistant does not take a card number | `backend/tests/test_chat.py` |
| Other user | Open another passenger's booking | The API does not return that booking | `backend/tests/test_chat.py`, `backend/tests/test_cancel_hold.py` |

## White-box

| Case | What the code must do | Expected result | Where |
|---|---|---|---|
| Same seat | Two bookings request one overlapping seat together | One 201 and the rest 409 | `backend/tests/test_booking_race.py` |
| Old snapshot | The race is repeated on REPEATABLE READ | The `FOR UPDATE` recheck still allows only one winner | `backend/tests/test_booking_race.py` |
| Two processes | The same race goes through two API processes | Still one winner | `backend/tests/test_replica_race.py` |
| Hold sweep | A paid ticket is older than the hold time | The sweep does not cancel it | `backend/tests/test_hold_expiry_replicas.py` |
| Late Stripe charge | The hold already ended, then Stripe says paid | The charge is refunded and the ticket stays cancelled | `backend/tests/test_paid_hold.py` |
| Segment | Cancel only the first half of a seat that is also booked later on the same train | The later ticket stays paid | `backend/tests/test_booking_flow.py` |
| Chat refund | The model asks to refund a paid booking | No refund tool runs | `backend/tests/test_chat.py` |
