"""Stripe Checkout in test mode.

The passenger is sent to Stripe's hosted page. Card numbers never reach this
server. A live secret key is refused: the supervisor asked for the sandbox
only. The booking becomes paid only after Stripe says the session is paid,
and only if the hold is still reserved. If the hold expired while the
passenger was on Stripe's page, the test charge is refunded.
"""

import time
from dataclasses import dataclass
from decimal import Decimal

from fastapi import HTTPException, status

from app.config import settings
from app.models import Ticket, User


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


def create_checkout(tickets: list[Ticket], user: User, idempotency_key: str | None) -> str:
    if settings.e2e_stripe_stub:
        # The browser test has no Stripe key. Send the passenger back to the
        # same checkout page; confirm treats the e2e_ session as a paid test.
        ref = tickets[0].booking_ref
        app = settings.public_app_url.rstrip("/")
        return f"{app}/checkout/{ref}?session_id=e2e_{ref}"

    import stripe

    stripe.api_key = require_test_key()
    ref = tickets[0].booking_ref
    first = tickets[0]
    cents = amount_cents(tickets)
    journey = f"{first.board_stop.station.name} to {first.alight_stop.station.name}"
    app = settings.public_app_url.rstrip("/")
    # Stripe requires the placeholder braces exactly like this.
    success = f"{app}/checkout/{ref}?session_id={{CHECKOUT_SESSION_ID}}"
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
        cancel_url=f"{app}/checkout/{ref}",
        # The shortest lifetime Stripe allows. The seat hold is shorter; confirm refunds if it lapsed.
        expires_at=int(time.time()) + 30 * 60,
        idempotency_key=idempotency_key or None,
    )
    if not session.url:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Stripe did not return a checkout page")
    return session.url


def retrieve_payment(session_id: str) -> CheckoutPayment:
    if settings.e2e_stripe_stub and session_id.startswith("e2e_"):
        return _e2e_paid_session(session_id.removeprefix("e2e_"))

    import stripe

    stripe.api_key = require_test_key()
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


def _e2e_paid_session(booking_ref: str) -> CheckoutPayment:
    from app.db import SessionLocal

    db = SessionLocal()
    try:
        tickets = db.query(Ticket).filter(Ticket.booking_ref == booking_ref).all()
    finally:
        db.close()
    if not tickets:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This payment is not for a known booking")
    return CheckoutPayment(
        booking_ref=booking_ref,
        user_id=tickets[0].user_id,
        amount_total=amount_cents(tickets),
        currency="hkd",
        payment_status="paid",
        payment_intent=None,
    )


def refund_payment(payment_intent: str) -> None:
    import stripe

    stripe.api_key = require_test_key()
    try:
        stripe.Refund.create(payment_intent=payment_intent)
    except stripe.error.InvalidRequestError as error:
        if "refund" not in str(error).lower():
            raise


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
