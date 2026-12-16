"""A succeeded Checkout is stored and settled even when the browser never calls confirm."""

from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace

from sqlalchemy import func, select

from app.config import settings
from app.db import SessionLocal
from app.hold_expiry import expire_holds_once
from app.models import Booking, Ticket
from app.paid_hold import refund_dropped_checkouts
from app.payments import CheckoutPayment, retrieve_payment


def test_a_succeeded_payment_intent_counts_as_paid(monkeypatch):
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_paid_hold")

    class Intent:
        id = "pi_succeeded"
        status = "succeeded"
        amount_received = 700

    class Session:
        metadata = {"booking_ref": "RL-04E298", "user_id": "9"}
        payment_intent = Intent()
        amount_total = None
        currency = "hkd"
        payment_status = "unpaid"
        status = "complete"

    import stripe

    monkeypatch.setattr(stripe.checkout.Session, "retrieve", lambda *_args, **_kwargs: Session())
    payment = retrieve_payment("cs_test_intent")

    assert payment.payment_status == "paid"
    assert payment.payment_intent == "pi_succeeded"
    assert payment.amount_total == 700
    assert payment.booking_ref == "RL-04E298"
    assert payment.user_id == 9
    assert payment.session_status == "complete"


def test_checkout_returns_the_session_id_with_the_url(run, monkeypatch):
    ref, body, _booked = _checkout(run, monkeypatch)

    assert set(body) == {"url", "session_id"}
    assert body["session_id"] == "cs_test_1"
    assert body["url"] == "https://checkout.stripe.test/cs_test_1"
    assert _session_ids(ref) == ["cs_test_1"]


def test_checkout_sends_stripe_a_hosted_raillink_return_url(run, monkeypatch):
    """raillink:/// is sent as raillink://checkout/{ref}, the form Stripe accepts."""
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_paid_hold")
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    booked = run.client.post("/bookings", json=_body(run, "01A"), headers=run.headers)
    assert booked.status_code == 201, booked.text
    ref = booked.json()["booking_ref"]
    seen: dict = {}

    def fake_create(**kwargs):
        seen.update(kwargs)
        return SimpleNamespace(id="cs_test_deep", url="https://checkout.stripe.test/cs_test_deep")

    import stripe

    monkeypatch.setattr(stripe.checkout.Session, "create", fake_create)
    response = run.client.post(
        f"/bookings/{ref}/checkout",
        params={"return_base": "raillink:///"},
        headers=run.headers,
    )

    assert response.status_code == 200, response.text
    assert seen["success_url"] == f"raillink://checkout/{ref}?session_id={{CHECKOUT_SESSION_ID}}"
    assert seen["cancel_url"] == f"raillink://checkout/{ref}"
    assert response.json()["session_id"] == "cs_test_deep"


def test_stripe_invalid_return_url_is_a_client_error(run, monkeypatch):
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_paid_hold")
    booked = run.client.post("/bookings", json=_body(run, "01B"), headers=run.headers)
    assert booked.status_code == 201, booked.text
    ref = booked.json()["booking_ref"]

    def fake_create(**_kwargs):
        import stripe

        raise stripe.error.InvalidRequestError("Not a valid URL", "success_url")

    import stripe

    monkeypatch.setattr(stripe.checkout.Session, "create", fake_create)
    response = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)

    assert response.status_code == 400, response.text
    assert response.json()["detail"] == "Stripe rejected the return URL."
    assert _booking(run, ref)["status"] == "reserved"
    assert _row(ref).checkout_session_ids is None


def test_a_second_checkout_fulfills_a_session_that_is_already_paid(run, monkeypatch):
    ref, body, booked = _checkout(run, monkeypatch)
    _pay_session(monkeypatch, run, booked, body["session_id"])
    refunds = _capture_refunds(monkeypatch)

    again = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)

    assert again.status_code == 400, again.text
    assert "already paid" in again.json()["detail"].lower()
    assert refunds == []
    assert _booking(run, ref)["status"] == "paid"
    assert _session_ids(ref) == ["cs_test_1"]


def test_expiry_fulfills_a_succeeded_payment_instead_of_cancelling(run, monkeypatch):
    ref, _checkout_body, booked = _checkout(run, monkeypatch)
    _pay_session(monkeypatch, run, booked, "cs_test_1")
    _age(ref)
    refunds = _capture_refunds(monkeypatch)

    expired = expire_holds_once()

    assert expired == 0
    assert refunds == []
    saved = _row(ref)
    assert saved.payment_intent_id == "pi_test_succeeded"
    assert saved.refund_id is None
    assert _booking(run, ref)["status"] == "paid"
    rebooked = run.client.post("/bookings", json=_body(run, "01A"), headers=run.headers)
    assert rebooked.status_code == 409, rebooked.text


def test_expiry_still_cancels_an_unpaid_checkout(run, monkeypatch):
    ref, _checkout_body, booked = _checkout(run, monkeypatch)
    _install_retrieve(monkeypatch, run, booked, paid_ids=set())
    _age(ref)
    refunds = _capture_refunds(monkeypatch)

    expire_holds_once()

    assert refunds == []
    assert _booking(run, ref)["status"] == "cancelled"
    assert _row(ref).refund_id is None


def test_expiry_leaves_the_hold_when_stripe_cannot_be_read(run, monkeypatch):
    ref, _checkout_body, _booked = _checkout(run, monkeypatch)
    _age(ref)

    def unreadable(*_args, **_kwargs):
        raise RuntimeError("stripe down")

    monkeypatch.setattr("app.paid_hold.retrieve_payment", unreadable)
    refunds = _capture_refunds(monkeypatch)

    expire_holds_once()

    assert refunds == []
    assert _booking(run, ref)["status"] == "reserved"


def test_an_older_paid_session_is_kept_when_a_later_one_is_unpaid(run, monkeypatch):
    ref, _first, booked = _checkout(run, monkeypatch)
    state = {"paid": False}
    _install_retrieve(monkeypatch, run, booked, paid_ids={"cs_test_1"}, enabled=state)
    second = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert second.status_code == 200, second.text
    assert _session_ids(ref) == ["cs_test_1", "cs_test_2"]
    assert second.json()["session_id"] == "cs_test_2"
    state["paid"] = True
    _age(ref)
    refunds = _capture_refunds(monkeypatch)

    expire_holds_once()

    assert refunds == []
    assert _booking(run, ref)["status"] == "paid"
    assert _row(ref).payment_intent_id == "pi_test_succeeded"


def test_cancel_refunds_a_succeeded_payment_instead_of_dropping_it(run, monkeypatch):
    ref, _checkout_body, booked = _checkout(run, monkeypatch)
    _pay_session(monkeypatch, run, booked, "cs_test_1")
    refunds = _capture_refunds(monkeypatch)

    cancelled = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)

    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"
    assert refunds == [{"intent": "pi_test_succeeded", "amount_cents": None}]
    saved = _row(ref)
    assert saved.payment_intent_id == "pi_test_succeeded"
    assert saved.refund_id == "re_test_hold"
    assert saved.refund_amount == Decimal(booked["total_fare"])
    rebooked = run.client.post("/bookings", json=_body(run, "01A"), headers=run.headers)
    assert rebooked.status_code == 201, rebooked.text


def test_cancel_leaves_the_hold_when_stripe_cannot_be_read(run, monkeypatch):
    ref, _checkout_body, _booked = _checkout(run, monkeypatch)

    def unreadable(*_args, **_kwargs):
        raise RuntimeError("stripe down")

    monkeypatch.setattr("app.paid_hold.retrieve_payment", unreadable)

    refused = run.client.post(f"/bookings/{ref}/cancel", headers=run.headers)

    assert refused.status_code == 503, refused.text
    assert _booking(run, ref)["status"] == "reserved"


def test_reconcile_by_ref_pays_without_a_webhook_secret(run, monkeypatch):
    ref, body, booked = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    _pay_session(monkeypatch, run, booked, body["session_id"])

    webhook = run.client.post(
        "/stripe/webhook",
        content=b"{}",
        headers={"stripe-signature": "t=1,v1=deadbeef"},
    )
    assert webhook.status_code == 503, webhook.text

    reconciled = run.client.post(f"/bookings/{ref}/reconcile", headers=run.headers)
    assert reconciled.status_code == 200, reconciled.text
    assert reconciled.json()["status"] == "paid"
    assert reconciled.json()["tickets"][0]["ticket_code"].startswith("RAILLINK:2:")

    def stripe_should_not_be_asked(*_args, **_kwargs):
        raise AssertionError("an already paid booking should not be read from Stripe again")

    monkeypatch.setattr("app.paid_hold.retrieve_payment", stripe_should_not_be_asked)
    monkeypatch.setattr("app.routers.bookings.retrieve_payment", stripe_should_not_be_asked)
    again = run.client.post(f"/bookings/{ref}/confirm", json={}, headers=run.headers)
    assert again.status_code == 200, again.text
    assert again.json()["status"] == "paid"


def test_confirm_accepts_the_session_id_when_the_return_url_was_lost(run, monkeypatch):
    ref, body, booked = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    _clear_sessions(ref)
    _pay_session(monkeypatch, run, booked, body["session_id"])

    confirmed = run.client.post(
        f"/bookings/{ref}/confirm",
        json={"session_id": body["session_id"]},
        headers=run.headers,
    )

    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "paid"
    assert body["session_id"] in _session_ids(ref)


def test_empty_reconcile_of_an_open_unpaid_session_is_not_a_stripe_outage(run, monkeypatch):
    """An open unpaid session that retrieve already read is not a Stripe outage."""
    ref, body, booked = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    _install_retrieve(monkeypatch, run, booked, paid_ids=set())
    before = _unchanged_view(ref)

    webhook = run.client.post(
        "/stripe/webhook",
        content=b"{}",
        headers={"stripe-signature": "t=1,v1=deadbeef"},
    )
    assert webhook.status_code == 503, webhook.text

    empty = run.client.post(f"/bookings/{ref}/reconcile", headers=run.headers)
    assert empty.status_code == 409, empty.text
    assert empty.json()["detail"] == "Stripe has no succeeded payment for this booking yet"
    assert _unchanged_view(ref) == before

    omitted = run.client.post(f"/bookings/{ref}/confirm", json={}, headers=run.headers)
    assert omitted.status_code == 409, omitted.text
    assert omitted.json()["detail"] == "Stripe has no succeeded payment for this booking yet"
    assert _unchanged_view(ref) == before

    no_body = run.client.post(f"/bookings/{ref}/confirm", headers=run.headers)
    assert no_body.status_code == 409, no_body.text
    assert no_body.json()["detail"] == "Stripe has no succeeded payment for this booking yet"
    assert _unchanged_view(ref) == before

    blank = run.client.post(f"/bookings/{ref}/reconcile", json={}, headers=run.headers)
    assert blank.status_code == 409, blank.text
    assert _unchanged_view(ref) == before
    assert _booking(run, ref)["status"] == "reserved"
    assert body["session_id"] in _session_ids(ref)


def test_reconcile_is_503_only_when_stripe_cannot_be_checked(run, monkeypatch):
    ref, _body_json, _booked = _checkout(run, monkeypatch)
    before = _unchanged_view(ref)

    def unreadable(*_args, **_kwargs):
        raise RuntimeError("stripe down")

    import stripe

    monkeypatch.setattr(stripe.checkout.Session, "list", unreadable)
    monkeypatch.setattr("app.paid_hold.retrieve_payment", unreadable)
    refused = run.client.post(f"/bookings/{ref}/reconcile", headers=run.headers)
    assert refused.status_code == 503, refused.text
    assert refused.json()["detail"] == "Stripe could not be checked, so the booking was left unchanged."
    assert _unchanged_view(ref) == before
    assert _booking(run, ref)["status"] == "reserved"

    _clear_sessions(ref)
    lost = run.client.post(f"/bookings/{ref}/confirm", json={}, headers=run.headers)
    assert lost.status_code == 503, lost.text
    assert lost.json()["detail"] == "Stripe could not be checked, so the booking was left unchanged."
    assert _booking(run, ref)["status"] == "reserved"
    assert _row(ref).checkout_session_ids is None
    assert _row(ref).refund_id is None


def test_reconcile_still_accepts_a_paid_session_search_finds(run, monkeypatch):
    ref, body, booked = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    found = "cs_test_found"
    _install_retrieve(monkeypatch, run, booked, paid_ids={found})

    def search(booking_ref: str, created: int) -> list[str]:
        assert booking_ref == ref
        return [body["session_id"], found]

    monkeypatch.setattr("app.paid_hold.search_checkout_session_ids", search)

    reconciled = run.client.post(f"/bookings/{ref}/reconcile", json={}, headers=run.headers)

    assert reconciled.status_code == 200, reconciled.text
    assert reconciled.json()["status"] == "paid"
    assert _session_ids(ref) == [body["session_id"], found]


def test_reconcile_finds_a_paid_session_on_stripe_by_booking_ref(run, monkeypatch):
    ref, _checkout_body, booked = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    _clear_sessions(ref)
    found = "cs_test_found"

    def search(booking_ref: str, created: int) -> list[str]:
        assert booking_ref == ref
        return [found]

    monkeypatch.setattr("app.paid_hold.search_checkout_session_ids", search)
    _pay_session(monkeypatch, run, booked, found)

    reconciled = run.client.post(f"/bookings/{ref}/reconcile", json={}, headers=run.headers)

    assert reconciled.status_code == 200, reconciled.text
    assert reconciled.json()["status"] == "paid"
    assert _session_ids(ref) == [found]


def test_a_dropped_hold_is_refunded_when_stripe_later_shows_the_charge(run, monkeypatch):
    ref, _checkout_body, booked = _checkout(run, monkeypatch)
    _mark_cancelled(ref)
    _pay_session(monkeypatch, run, booked, "cs_test_1")
    refunds = _capture_refunds(monkeypatch)

    healed = refund_dropped_checkouts()

    assert healed == 1
    assert refunds == [{"intent": "pi_test_succeeded", "amount_cents": None}]
    saved = _row(ref)
    assert saved.refund_id == "re_test_hold"
    assert saved.payment_intent_id == "pi_test_succeeded"
    assert _ticket_status(ref) == "cancelled"
    # The sweep is the same heal. The charge is already recorded, so it stays put.
    expire_holds_once()
    assert _row(ref).refund_id == "re_test_hold"
    assert _ticket_status(ref) == "cancelled"


def _checkout(run, monkeypatch, seat: str = "01A"):
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_paid_hold")
    monkeypatch.setattr(settings, "stripe_webhook_secret", "")
    booked = run.client.post("/bookings", json=_body(run, seat), headers=run.headers)
    assert booked.status_code == 201, booked.text
    payload = booked.json()
    ref = payload["booking_ref"]

    def fake_create(**_kwargs):
        fake_create.n += 1
        session_id = f"cs_test_{fake_create.n}"
        return SimpleNamespace(id=session_id, url=f"https://checkout.stripe.test/{session_id}")

    fake_create.n = 0
    import stripe

    monkeypatch.setattr(stripe.checkout.Session, "create", fake_create)
    response = run.client.post(f"/bookings/{ref}/checkout", headers=run.headers)
    assert response.status_code == 200, response.text
    return ref, response.json(), payload


def _body(run, seat: str) -> dict:
    return {
        "schedule_id": run.schedule_id,
        "board_station_id": run.station["A"],
        "alight_station_id": run.station["C"],
        "seat_nos": [seat],
        "passenger_names": ["Paid Hold"],
    }


def _payment(run, booked: dict, session_id: str, *, paid: bool) -> CheckoutPayment:
    cents = int((Decimal(booked["total_fare"]) * 100).quantize(Decimal("1")))
    return CheckoutPayment(
        booking_ref=booked["booking_ref"],
        user_id=run.user_id,
        amount_total=cents if paid else 0,
        currency="hkd",
        payment_status="paid" if paid else "unpaid",
        payment_intent="pi_test_succeeded" if paid else None,
        session_id=session_id,
        session_status="complete" if paid else "open",
    )


def _install_retrieve(monkeypatch, run, booked: dict, paid_ids: set[str], enabled: dict | None = None):
    def fake(session_id: str, **_kwargs):
        paid = session_id in paid_ids and (enabled is None or enabled.get("paid", True))
        return _payment(run, booked, session_id, paid=paid)

    monkeypatch.setattr("app.paid_hold.retrieve_payment", fake)
    monkeypatch.setattr("app.routers.bookings.retrieve_payment", fake)
    monkeypatch.setattr("app.payments.retrieve_payment", fake)


def _pay_session(monkeypatch, run, booked: dict, session_id: str):
    _install_retrieve(monkeypatch, run, booked, paid_ids={session_id})


def _capture_refunds(monkeypatch) -> list[dict]:
    calls: list[dict] = []

    def fake(intent, *, amount_cents=None, idempotency_key=None):
        calls.append({"intent": intent, "amount_cents": amount_cents})
        return "re_test_hold"

    monkeypatch.setattr("app.routers.bookings.refund_payment", fake)
    return calls


def _age(booking_ref: str) -> None:
    db = SessionLocal()
    try:
        now = db.scalar(select(func.now()))
        db.query(Ticket).filter(Ticket.booking_ref == booking_ref).update(
            {Ticket.created_at: now - timedelta(minutes=settings.hold_minutes + 5)},
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()


def _mark_cancelled(booking_ref: str) -> None:
    db = SessionLocal()
    try:
        db.query(Ticket).filter(Ticket.booking_ref == booking_ref).update(
            {Ticket.status: "cancelled"},
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()


def _clear_sessions(booking_ref: str) -> None:
    db = SessionLocal()
    try:
        db.query(Booking).filter(Booking.booking_ref == booking_ref).update(
            {Booking.checkout_session_ids: None},
            synchronize_session=False,
        )
        db.commit()
    finally:
        db.close()


def _session_ids(booking_ref: str) -> list[str]:
    return (_row(booking_ref).checkout_session_ids or "").split()


def _row(booking_ref: str):
    db = SessionLocal()
    try:
        row = db.query(Booking).filter(Booking.booking_ref == booking_ref).one()
        db.expunge(row)
        return row
    finally:
        db.close()


def _ticket_status(booking_ref: str) -> str:
    db = SessionLocal()
    try:
        return db.query(Ticket.status).filter(Ticket.booking_ref == booking_ref).scalar()
    finally:
        db.close()


def _booking(run, booking_ref: str) -> dict:
    rows = run.client.get("/bookings", headers=run.headers).json()
    return next(row for row in rows if row["booking_ref"] == booking_ref)


def _unchanged_view(booking_ref: str) -> dict:
    row = _row(booking_ref)
    return {
        "sessions": row.checkout_session_ids,
        "intent": row.payment_intent_id,
        "refund": row.refund_id,
        "refund_amount": row.refund_amount,
        "ticket": _ticket_status(booking_ref),
    }


def test_recover_by_metadata_through_real_sdk_pagination(run, monkeypatch):
    import json
    from urllib.parse import parse_qs, urlsplit

    import stripe

    ref, _, booked = _checkout(run, monkeypatch)
    _clear_sessions(ref)
    _pay_session(monkeypatch, run, booked, "cs_matching")
    pages = []

    def request(self, method, url, *args, **kwargs):
        parts = urlsplit(url)
        assert method.lower() == "get" and parts.path == "/v1/checkout/sessions"
        params = parse_qs(parts.query)
        assert int(params["created[gte]"][0]) < int(params["created[lte]"][0])
        pages.append(params.get("starting_after"))
        more = len(pages) == 1
        row = {"object": "checkout.session", "id": "cs_other" if more else "cs_matching",
               "metadata": {"booking_ref": "RL-OTHER" if more else ref}}
        return json.dumps({"object": "list", "data": [row], "has_more": more, "url": parts.path}), 200, {}

    # Stub only HTTP. The pinned SDK must expose and execute the actual list/paging methods.
    monkeypatch.setattr(stripe.RequestsClient, "request", request)
    response = run.client.post(f"/bookings/{ref}/reconcile", headers=run.headers)
    assert response.status_code == 200, response.text
    assert pages == [None, ["cs_other"]]
    assert _session_ids(ref) == ["cs_matching"]


def test_demo_payment_refuses_existing_stripe_session(run, monkeypatch):
    ref, _, _ = _checkout(run, monkeypatch)
    monkeypatch.setattr(settings, "stripe_secret_key", "")
    response = run.client.post(f"/bookings/{ref}/pay-mock", headers=run.headers)
    assert response.status_code == 409
    assert _ticket_status(ref) == "reserved"
