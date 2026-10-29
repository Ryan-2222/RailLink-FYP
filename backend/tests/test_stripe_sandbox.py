"""Stripe sandbox rules that do not call Stripe.

A live key is refused. Without a test key, checkout does not pretend to pay.
A paid Checkout session marks the booking paid. If the hold has already been
cancelled, the charge is refunded and the ticket stays cancelled.

A test that calls Stripe's API must use @pytest.mark.stripe_live. Those tests
are skipped unless STRIPE_SECRET_KEY starts with sk_test_.
"""

from decimal import Decimal

import pytest
from fastapi import HTTPException

from app.config import settings
from app.db import SessionLocal
from app.payments import CheckoutPayment
from app.routers.bookings import fulfill_checkout


def test_checkout_refuses_a_missing_or_live_key(run, monkeypatch):
    booked = run.client.post(
        "/bookings",
        json={
            "schedule_id": run.schedule_id,
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": ["01A"],
            "passenger_names": ["Sandbox"],
        },
        headers=run.headers,
    )
    assert booked.status_code == 201, booked.text
    ref = booked.json()["booking_ref"]

    monkeypatch.setattr(settings, "stripe_secret_key", "")
    missing = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert missing.status_code == 503, missing.text

    monkeypatch.setattr(settings, "stripe_secret_key", "sk_live_not_allowed")
    live = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert live.status_code == 503, live.text
    assert "sandbox" in live.json()["detail"].lower()


def test_a_paid_session_marks_the_booking_paid(run):
    booked = run.client.post(
        "/bookings",
        json={
            "schedule_id": run.schedule_id,
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["B"],
            "seat_nos": ["01B"],
            "passenger_names": ["Sandbox"],
        },
        headers=run.headers,
    ).json()
    cents = int((Decimal(booked["total_fare"]) * 100).quantize(Decimal("1")))
    payment = CheckoutPayment(
        booking_ref=booked["booking_ref"],
        user_id=run.user_id,
        amount_total=cents,
        currency="hkd",
        payment_status="paid",
        payment_intent="pi_test_paid",
    )
    db = SessionLocal()
    try:
        result = fulfill_checkout(db, payment)
    finally:
        db.close()

    assert result.status == "paid"
    assert result.tickets[0].ticket_code.startswith("RAILLINK:2:")


def test_a_lapsed_hold_refunds_instead_of_paying(run, monkeypatch):
    booked = run.client.post(
        "/bookings",
        json={
            "schedule_id": run.schedule_id,
            "board_station_id": run.station["A"],
            "alight_station_id": run.station["C"],
            "seat_nos": ["01C"],
            "passenger_names": ["Sandbox"],
        },
        headers=run.headers,
    ).json()
    cancelled = run.client.post(f"/bookings/{booked['booking_ref']}/cancel", headers=run.headers)
    assert cancelled.status_code == 200, cancelled.text

    refunds: list[str] = []
    def fake_refund(intent, **_kwargs):
        refunds.append(intent)
        return "re_test_late"

    monkeypatch.setattr("app.routers.bookings.refund_payment", fake_refund)
    payment = CheckoutPayment(
        booking_ref=booked["booking_ref"],
        user_id=run.user_id,
        amount_total=int((Decimal(booked["total_fare"]) * 100).quantize(Decimal("1"))),
        currency="hkd",
        payment_status="paid",
        payment_intent="pi_test_late",
    )
    db = SessionLocal()
    try:
        with pytest.raises(HTTPException) as caught:
            fulfill_checkout(db, payment)
    finally:
        db.close()

    assert caught.value.status_code == 409
    assert refunds == ["pi_test_late"]


def test_webhook_without_a_secret_is_refused(run, monkeypatch):
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    response = run.client.post(
        "/stripe/webhook",
        content=b"{}",
        headers={"stripe-signature": "t=1,v1=deadbeef"},
    )
    assert response.status_code == 503, response.text
