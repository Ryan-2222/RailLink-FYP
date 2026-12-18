"""Stripe sandbox rules with Stripe replaced. A live key is refused."""

import hmac
import json
import time
from decimal import Decimal

import pytest
from fastapi import HTTPException

from app.config import settings
from app.db import SessionLocal
from app.models import BookingEvent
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

    monkeypatch.setattr(settings, "mock_payment_enabled", False)
    assert run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers).status_code == 403
    monkeypatch.setattr(settings, "stripe_secret_key", "")
    missing = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert missing.status_code == 503, missing.text

    monkeypatch.setattr(settings, "mock_payment_enabled", True)
    offered = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert offered.json()["detail"]["code"] == "mock_checkout_available"
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_configured")
    assert run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers).status_code == 403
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


def _session(run):
    response = run.client.post("/bookings", headers=run.headers, json={
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["B"],
        "seat_nos": ["01A"],
        "passenger_names": ["Checkout test"],
    })
    assert response.status_code == 201
    hold = response.json()
    return {
        "id": "cs_test_delivery",
        "object": "checkout.session",
        "livemode": False,
        "payment_status": "paid",
        "payment_intent": "pi_test_delivery",
        "amount_total": int(Decimal(hold["total_fare"]) * 100),
        "currency": "hkd",
        "metadata": {"booking_ref": hold["booking_ref"], "user_id": str(run.user_id)},
    }


def _send_event(run, monkeypatch, session, kind="completed", *, tamper=False):
    secret = "whsec_fixture"
    monkeypatch.setattr(settings, "stripe_webhook_secret", secret)
    payload = json.dumps({
        "object": "event", "type": f"checkout.session.{kind}",
        "livemode": session["livemode"], "data": {"object": session},
    }).encode()
    timestamp = str(int(time.time()))
    signature = hmac.new(secret.encode(), timestamp.encode() + b"." + payload, "sha256").hexdigest()
    return run.client.post(
        "/stripe/webhook", content=payload + (b" " if tamper else b""),
        headers={"Stripe-Signature": f"t={timestamp},v1={signature}"},
    )


def _status(run, session):
    bookings = run.client.get("/bookings", headers=run.headers).json()
    return next(b["status"] for b in bookings if b["booking_ref"] == session["metadata"]["booking_ref"])


def test_signed_webhook_rejects_changed_bytes_and_replays_once(run, monkeypatch):
    session = _session(run)
    assert _send_event(run, monkeypatch, session, tamper=True).status_code == 400
    assert _status(run, session) == "reserved"
    for _ in range(2):
        assert _send_event(run, monkeypatch, session).status_code == 200
    assert _status(run, session) == "paid"
    with SessionLocal() as db:
        events = db.query(BookingEvent).filter_by(booking_ref=session["metadata"]["booking_ref"])
        assert events.filter_by(event="paid").count() == 1


def test_pending_checkout_waits_for_delayed_success(run, monkeypatch):
    session = _session(run)
    pending = dict(session, payment_status="unpaid")
    assert _send_event(run, monkeypatch, pending).status_code == 200
    assert _status(run, session) == "reserved"
    assert _send_event(run, monkeypatch, session, "async_payment_succeeded").status_code == 200
    assert _status(run, session) == "paid"


def test_delayed_success_can_arrive_without_completion(run, monkeypatch):
    session = _session(run)
    assert _send_event(run, monkeypatch, session, "async_payment_succeeded").status_code == 200
    assert _status(run, session) == "paid"


def test_sandbox_ignores_live_webhook(run, monkeypatch):
    session = dict(_session(run), livemode=True)
    assert _send_event(run, monkeypatch, session).status_code == 200
    assert _status(run, session) == "reserved"
