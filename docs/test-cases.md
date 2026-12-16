# Test cases

These cases match the tests in the project. Black-box cases use the API or the website as a user would. White-box cases check a rule inside the booking code.

With Docker running, run the API suite from `backend/` in its virtual environment. The runner creates and removes its own MySQL and Redis containers.

```bash
python ../scripts/test-stack.py python -m pytest
```

From `frontend/`, run the browser tests and the optional queue scenario separately. Playwright starts isolated servers and simulates Stripe and chat locally.

```bash
npm run e2e
WAITING_ROOM_ENABLED=true ASYNC_BOOKING_ENABLED=true npm run e2e -- flash-sale.spec.ts
```

From `mobile/`, run the unit tests and the Expo browser suite. The browser suite uses a local mock API. For the shared booking and session rules, run `npm test` from `shared/`.

```bash
npm run test:unit
npm run test:e2e
```

A zero exit status indicates that the selected tests passed. Keep the command output if a result sheet is required.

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

## Booking regression coverage

The browser tests exercise booking, payment and admission logic with a simulated camera and local Stripe and chat services. They do not test connectivity to HKBU GenAI.

| Case | Expected result | Regression tests |
|---|---|---|
| 1 | Switching holds in chat updates both the displayed fare and the reference sent for payment | [Checkout](../frontend/e2e/checkout-return.spec.ts) |
| 2 | Each extra payment intent receives one refund. The original remains refundable after repeated notifications | [Booking regressions](../backend/tests/test_booking_regressions.py) |
| 3 | A failed release waits before retrying and preserves a payment that settles during the wait | [Checkout](../frontend/e2e/checkout-return.spec.ts) |
| 4 | Fare edits, reordering and stop replacement succeed. A failed replacement restores the original stops | [Booking regressions](../backend/tests/test_booking_regressions.py) |
| 5 | A rejected code can be retried. A different code is accepted without restarting the camera | [Web gate](../frontend/e2e/gate-recovery.spec.ts), [mobile gate](../mobile/e2e/booking.spec.ts) |
| 6 | A train rename is blocked after issue and the original QR remains valid | [Booking regressions](../backend/tests/test_booking_regressions.py) |
| 7 | Sales close at the selected boarding stop. A late charge is refunded. A departed feeder blocks both legs | [Booking regressions](../backend/tests/test_booking_regressions.py), [transfers](../backend/tests/test_transfers.py) |
| 8 | Timetable, boarding and refund checks agree across UTC midnight | [Clock](../shared/test/requests.test.ts), [refunds](../backend/tests/test_booking_flow.py) |
| 9 | Reference recovery finds the matching Stripe session on a later page using the installed SDK | [Paid holds](../backend/tests/test_paid_hold.py) |
| 10 | Only an explicit demo offer enables card-free payment. A pending Stripe checkout blocks it | [Stripe](../backend/tests/test_stripe_sandbox.py), [checkout](../frontend/e2e/checkout-return.spec.ts) |
| 11 | The assistant reports the first origin, final destination, and trains in travel order | [Transfers](../backend/tests/test_transfers.py) |
| 12 | The eleventh message still sends the newest 20 entries | [Shared requests](../shared/test/requests.test.ts), [web chat](../frontend/e2e/checkout-return.spec.ts) |
| 13 | A decline cannot promise cancellation after a confirmation has started | [Chat](../backend/tests/test_chat.py) |
| 14–15 | Chat checks admission and updates availability. Replays preserve the next pass on direct and queued bookings | [Redis and waiting room](../backend/tests/test_redis_queue.py) |
| 16 | Mobile search invalidation covers all passenger counts and routes | [Mobile query keys](../mobile/test/queryKeys.test.ts) |
| 17 | Integration tests reject preview connection details and use disposable data | [Service guards](../backend/tests/test_services_config.py), [runner](../scripts/test-stack.py) |
| 18 | Closing station selection leaves focus in the passenger field during typing | [Mobile booking](../mobile/e2e/booking.spec.ts) |
| 19 | Queued booking reaches checkout before the passenger and seat assertions | [Flash sale](../frontend/e2e/flash-sale.spec.ts) |
| 20 | Git ignores local environment backups and retains public examples for source archives | [Git checks](../backend/tests/test_services_config.py) |

## Ticket access and timetable checks

| Scenario | Expected result | Tests |
|---|---|---|
| Expired login, logout or account change | The QR code disappears and the old ticket link cannot reveal another passenger’s details | [Mobile](../mobile/e2e/booking.spec.ts), [web](../frontend/e2e/checkout-return.spec.ts), [cross-tab logout](../frontend/e2e/transfer.spec.ts) |
| Upgrade or loss of connection | Old ticket copies are purged. Opening a pass requires an authenticated server response, including after reconnecting | [Mobile](../mobile/e2e/booking.spec.ts), [web](../frontend/e2e/checkout-return.spec.ts), [API](../backend/tests/test_booking_flow.py) |
| After the last departure or around midnight | Mobile tests book tomorrow’s service and analytics defaults to the Hong Kong service date | [Mobile](../mobile/e2e/booking.spec.ts), [analytics](../backend/tests/test_analytics.py) |
| Train code or capacity edit | The next search returns the updated train and seat count | [Search cache](../backend/tests/test_redis_queue.py) |
