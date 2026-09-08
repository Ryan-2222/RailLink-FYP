"""Booking chat. The model may look things up and prepare a hold or a payment.

It cannot hold a seat or open Stripe by itself. Those run only after the
signed-in passenger confirms, and they go through the same booking code as
the rest of the API.
"""
