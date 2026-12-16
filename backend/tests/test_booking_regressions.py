"""Payment identity, boarding cutoffs and changes to issued tickets."""

from datetime import datetime, timezone
from decimal import Decimal

import pytest
from fastapi import HTTPException

from app.clock import departure_utc
from app.db import SessionLocal
from app.models import BookingEvent, DuplicateRefund
from test_booking_flow import _admin, _body, _book, _capture_refunds, _find, _fulfill, _shift_departure


@pytest.mark.parametrize("first,second", [("pi_a", "pi_b"), ("pi_b", "pi_a")])
def test_extra_charge_and_original_are_refunded_independently(run, monkeypatch, first, second):
    refunds = _capture_refunds(monkeypatch)
    hold = _book(run, "01A")
    ref = hold["booking_ref"]
    _fulfill(run, hold, first)
    for _ in range(2):
        with pytest.raises(HTTPException) as error:
            _fulfill(run, hold, second)
        assert error.value.status_code == 409
    paid = _find(run, ref)
    assert paid["status"] == "paid"
    assert paid["refund_id"] is None
    with SessionLocal() as db:
        assert db.get(DuplicateRefund, second).refund_id == "re_test_1"
        events = db.query(BookingEvent.event).filter_by(booking_ref=ref).order_by(BookingEvent.id)
        assert [event for event, in events] == ["held", "paid", "duplicate_refunded"]
    assert [call["intent"] for call in refunds] == [second]
    assert run.client.post(f"/bookings/{ref}/cancel", headers=run.headers).status_code == 200
    for intent in [second, first]:
        with pytest.raises(HTTPException):
            _fulfill(run, hold, intent)
    assert [call["intent"] for call in refunds] == [second, first]
    assert refunds[0]["idempotency_key"] != refunds[1]["idempotency_key"]


def test_boarding_depends_on_the_selected_stop_and_late_payment_is_refunded(run, monkeypatch):
    calls = _capture_refunds(monkeypatch)
    hold = _book(run, "01A")
    ref = hold["booking_ref"]
    original = _shift_departure(run.stop["A"], minutes=-1)
    try:
        refused = run.client.post("/bookings", json=_body(run, "01B"), headers=run.headers)
        assert refused.status_code == 400 and "Boarding" in refused.text
        _book(run, "01B", board="B")
        for action in ["checkout", "pay-mock"]:
            response = run.client.post(f"/bookings/{ref}/{action}", headers=run.headers)
            assert response.status_code == 400 and "Boarding" in response.text
        with pytest.raises(HTTPException) as error:
            _fulfill(run, hold, "pi_late")
        assert error.value.status_code == 409
        assert [call["intent"] for call in calls] == ["pi_late"]
        assert _find(run, ref)["status"] == "cancelled"
    finally:
        _shift_departure(run.stop["A"], at=original)


@pytest.mark.unit
def test_hong_kong_timetable_crosses_utc_midnight():
    assert departure_utc(datetime(2026, 1, 1, 7, 30)) == datetime(2025, 12, 31, 23, 30)
    assert departure_utc(datetime(2026, 1, 1, 7, tzinfo=timezone.utc)) == datetime(2026, 1, 1, 7)


def test_issued_qr_survives_attempted_train_rename(run):
    admin = _admin(run)
    hold = _book(run, "01C")
    code = _fulfill(run, hold, "pi_rename").tickets[0].ticket_code
    result = admin.put(f"/admin/trains/{run.train_id}", json={
        "code": "NEW123", "capacity": 4, "business_rows": 0,
    })
    assert result.status_code == 409
    scan = admin.post("/admin/tickets/scan", json={"code": code})
    assert scan.status_code == 200, scan.text


def test_replace_stops_atomically_then_protect_a_sold_run(run):
    admin = _admin(run)
    path = f"/schedules/{run.schedule_id}"
    body = admin.get(path).json()
    original_stations = [stop["station_id"] for stop in body["stops"]]
    a, b, c = body["stops"]
    b["fare_from_origin"] = "55"

    def save():
        return admin.put("/admin" + path, json=body)

    try:
        updated = save()
        assert updated.status_code == 200, updated.text
        assert Decimal(updated.json()["stops"][1]["fare_from_origin"]) == 55
        body["stops"] = [a, c]
        assert len(save().json()["stops"]) == 2
        body["stops"] = [a, b, c]
        a["station_id"], b["station_id"] = b["station_id"], a["station_id"]
        reordered = save().json()
        assert [s["station_id"] for s in reordered["stops"]] == [run.station[k] for k in "BAC"]
        b["fare_from_origin"] = "999"
        assert save().status_code == 400
        assert admin.get(path).json() == reordered
    finally:
        body["stops"] = [a, b, c]
        for stop, station in zip(body["stops"], original_stations):
            stop["station_id"] = station
        b["fare_from_origin"] = "50"
        assert save().status_code == 200
        run.stop.update({s["station_code"][0]: s["id"] for s in admin.get(path).json()["stops"]})
    _book(run, "01D")
    assert save().status_code == 409


def test_failed_schedule_replacement_restores_the_previous_stops(run, monkeypatch):
    admin = _admin(run)
    path = f"/schedules/{run.schedule_id}"
    original = admin.get(path).json()

    def fail_after_flush(schedule, stops):
        assert not schedule.stops
        raise HTTPException(400, "Invalid replacement stops")

    monkeypatch.setattr("app.routers.admin._apply_stops", fail_after_flush)
    result = admin.put("/admin" + path, json=original)
    assert result.status_code == 400 and "Invalid replacement" in result.text
    assert admin.get(path).json() == original


def test_departed_hold_never_opens_a_stripe_session(run, monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_departed")
    hold = _book(run, "01A")
    original = _shift_departure(run.stop["A"], minutes=-1)
    try:
        response = run.client.post(f"/bookings/{hold['booking_ref']}/checkout", headers=run.headers)
        assert response.status_code == 400 and "Boarding" in response.text
    finally:
        _shift_departure(run.stop["A"], at=original)
