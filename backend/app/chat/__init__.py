"""Booking chat. The model may look things up and prepare a hold, a cancellation, or checkout.

It cannot hold a seat, cancel a hold, or open Stripe by itself. Those run only
after the signed-in passenger confirms. Holds and cancellations go through the
same booking code as the rest of the API. The assistant has no admin permission
and cannot change the account email.
"""
