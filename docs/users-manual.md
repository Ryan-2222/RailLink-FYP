# User's manual

This is how a person uses RailLink after the system is running. The install steps are in `docs/system-setup-guide.md`.

## Sign in

Open http://localhost:5173.

A passenger can use `user@example.com` / `user12345`, or register a new account.

An admin can use `admin@example.com` / `admin123`.

## Search and book

1. Choose the from station, the to station, the date, and the number of passengers.
2. The number is 1 to 9. The stepper can show 0, but 0 is not sent.
3. Open a train and fill the passenger names. You can also type a contact email and phone.
4. Pick seats on the map and hold them.
5. The hold lasts about 10 minutes. The timer follows the server clock.
6. Pay on the checkout page. In Stripe test mode the card is `4242 4242 4242 4242`, any future date, and any CVC.

A seat is only taken for the part of the trip you ride. The same seat can be sold again on another part of the same train.

If the train has no seats left, it still shows in the list as sold out. If it has some seats but not enough for your party, it is left out.

## Orders, tickets, and cancel

My orders shows the hold and the paid booking.

- Cancel an unpaid hold to free the seats.
- Cancel a paid booking before the train leaves to get the full fare back. The refund is done in Stripe test mode. There is no partial refund.
- A used ticket cannot be refunded.
- Sign in and stay online to show a paid ticket’s QR code on the phone or website. If your session expires, sign in again and reopen Tickets.

## Booking chat

The chat button is for a signed-in passenger. The assistant replies in English only.

It can search trains and prepare a hold, a checkout, or a cancel. Nothing changes until you reply `yes` or press the confirm button. `好` does not confirm. Do not type a card number in the chat. Payment stays on the checkout page.

## Admin

Sign in as admin. The admin pages can edit stations, trains, and runs, and can list tickets.

The gate page uses the camera to read a ticket QR code. The first good scan marks the ticket used. The same code again is already checked in, and the seat stays taken.

## Phone

The phone can search, hold, pay, show tickets, and scan at the gate. Admin editing of stations and trains stays on the website. Start steps are in `mobile/README.md`.
