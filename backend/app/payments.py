"""Stripe Checkout in test mode.

The passenger is sent to Stripe's hosted page. Card numbers never reach this
server. A live secret key is refused: the supervisor asked for the sandbox
only. The booking becomes paid only after Stripe says the session is paid,
and only if the hold is still reserved. If the hold expired while the
passenger was on Stripe's page, the test charge is refunded.
"""

import time
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from fastapi import HTTPException, status

from app.config import settings
from app.models import Ticket, User
from app.return_url import checkout_urls, resolve_return_base


@dataclass
class CheckoutPayment:
    booking_ref: str
    user_id: int
    amount_total: int
    currency: str
    payment_status: str
    payment_intent: str | None


def require_test_key() -> str:
    key = settings.stripe_secret_key.strip()
    if key.startswith("sk_live_"):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "A live Stripe key is set. This project accepts the sandbox only (sk_test_).",
        )
    if not key.startswith("sk_test_"):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Stripe sandbox is not configured. Set STRIPE_SECRET_KEY to an sk_test_ key.",
        )
    return key


def amount_cents(tickets: list[Ticket]) -> int:
    total = sum((Decimal(ticket.fare) for ticket in tickets), Decimal("0.00"))
    return int((total * 100).quantize(Decimal("1")))


def journey_text(tickets: list[Ticket]) -> str:
    """One line for the receipt: the whole trip, including a change of train."""
    ordered = sorted(tickets, key=lambda ticket: (ticket.board_stop.depart_at or datetime.min, ticket.id))
    legs: list[Ticket] = []
    for ticket in ordered:
        if not legs or legs[-1].schedule_id != ticket.schedule_id or legs[-1].board_stop_id != ticket.board_stop_id:
            legs.append(ticket)
    start = legs[0].board_stop.station.name
    end = legs[-1].alight_stop.station.name
    if len(legs) == 1:
        return f"{start} to {end}"
    return f"{start} to {end}, change at {legs[0].alight_stop.station.name}"


def _configure_stripe():
    import stripe

    stripe.api_key = require_test_key()
    base = settings.stripe_api_base.strip()
    if base:
        stripe.api_base = base.rstrip("/")
    return stripe


def create_checkout(
    tickets: list[Ticket],
    user: User,
    idempotency_key: str | None,
    return_base: str | None = None,
) -> str:
    # Checked before the Stripe key so a bad phone return link is a 400,
    # and the web client (which omits return_base) is unchanged.
    origin = resolve_return_base(return_base)
    stripe = _configure_stripe()
    ref = tickets[0].booking_ref
    cents = amount_cents(tickets)
    journey = journey_text(tickets)
    success, cancel = checkout_urls(origin, ref)
    session = stripe.checkout.Session.create(
        mode="payment",
        customer_email=user.email,
        client_reference_id=ref,
        line_items=[
            {
                "quantity": 1,
                "price_data": {
                    "currency": "hkd",
                    "unit_amount": cents,
                    "product_data": {
                        "name": f"RailLink {ref}",
                        "description": journey,
                    },
                },
            }
        ],
        metadata={"booking_ref": ref, "user_id": str(user.id)},
        success_url=success,
        cancel_url=cancel,
        # The shortest lifetime Stripe allows. The seat hold is shorter; confirm refunds if it lapsed.
        expires_at=int(time.time()) + 30 * 60,
        idempotency_key=idempotency_key or None,
    )
    if not session.url:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Stripe did not return a checkout page")
    return session.url


def retrieve_payment(session_id: str) -> CheckoutPayment:
    stripe = _configure_stripe()
    session = stripe.checkout.Session.retrieve(session_id)
    meta = session.metadata or {}
    intent = session.payment_intent
    intent_id = intent if isinstance(intent, str) else getattr(intent, "id", None)
    try:
        user_id = int(meta.get("user_id") or 0)
    except ValueError:
        user_id = 0
    return CheckoutPayment(
        booking_ref=str(meta.get("booking_ref") or ""),
        user_id=user_id,
        amount_total=int(session.amount_total or 0),
        currency=str(session.currency or "").lower(),
        payment_status=str(session.payment_status or ""),
        payment_intent=intent_id,
    )


def refund_payment(
    payment_intent: str,
    *,
    amount_cents: int | None = None,
    idempotency_key: str | None = None,
) -> str | None:
    """Refund a test-mode charge. Omit the amount to refund whatever is left.

    The same helper covers a hold that expired on Stripe's page (full refund)
    and a passenger cancelling before departure (a smaller amount). An
    idempotency key makes a retry return the refund Stripe already created.
    Returns the refund id, or None when Stripe says the charge was already
    refunded and no id could be read back.
    """
    stripe = _configure_stripe()
    params: dict = {"payment_intent": payment_intent}
    if amount_cents is not None:
        params["amount"] = amount_cents
    if idempotency_key is not None:
        params["idempotency_key"] = idempotency_key
    try:
        refund = stripe.Refund.create(**params)
    except stripe.error.InvalidRequestError as error:
        if "refund" not in str(error).lower():
            raise
        try:
            existing = stripe.Refund.list(payment_intent=payment_intent, limit=1)
            rows = list(getattr(existing, "data", None) or [])
            if rows:
                return rows[0].id
        except Exception:
            return None
        return None
    return getattr(refund, "id", None)


def read_webhook(payload: bytes, signature: str | None):
    import stripe

    secret = settings.stripe_webhook_secret.strip()
    if not secret:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Stripe webhook secret is not configured",
        )
    if not signature:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Missing Stripe signature")
    try:
        return stripe.Webhook.construct_event(payload, signature, secret)
    except Exception:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid Stripe signature") from None


def payment_from_event(event) -> CheckoutPayment | None:
    if event["type"] != "checkout.session.completed":
        return None
    session = event["data"]["object"]
    meta = session.get("metadata") or {}
    intent = session.get("payment_intent")
    try:
        user_id = int(meta.get("user_id") or 0)
    except ValueError:
        user_id = 0
    return CheckoutPayment(
        booking_ref=str(meta.get("booking_ref") or ""),
        user_id=user_id,
        amount_total=int(session.get("amount_total") or 0),
        currency=str(session.get("currency") or "").lower(),
        payment_status=str(session.get("payment_status") or ""),
        payment_intent=intent if isinstance(intent, str) else None,
    )
