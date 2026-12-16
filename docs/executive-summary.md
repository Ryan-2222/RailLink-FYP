# Executive summary

RailLink is a railway ticket booking system for an HKBU final-year project.

A passenger searches a train, holds one or more seats on part of the trip, pays with Stripe in test mode, and opens a signed QR ticket online at the gate while signed in. Staff scan that code and mark the ticket used. The same code cannot be used twice.

The seat is not locked for the whole train. It is locked only between the station where the passenger boards and the station where they get off. The booking API locks the train row and checks the seat again before it saves the ticket, so two people do not get the same overlapping seat.

A hold lasts about 10 minutes. Cancelling a paid booking before departure returns the full fare in Stripe test mode. The website, the API, MySQL, and Redis start with Docker. The phone app uses the same API and is started on its own.

The booking chat can help a signed-in passenger search and prepare a hold, but it does not change a booking until the passenger confirms in English.
