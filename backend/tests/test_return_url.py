"""The phone may choose where Stripe sends the passenger back. The web app does not."""

import pytest
from fastapi import HTTPException

from app.config import settings
from app.return_url import checkout_urls, resolve_return_base


def test_default_return_matches_the_web_client(monkeypatch):
    monkeypatch.setattr(settings, "public_app_url", "http://localhost:5173/")
    success, cancel = checkout_urls(resolve_return_base(None), "RL-ABC123")
    assert success == "http://localhost:5173/checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "http://localhost:5173/checkout/RL-ABC123"


def test_phone_scheme_and_expo_go():
    success, _cancel = checkout_urls(resolve_return_base("raillink://"), "RL-ABC123")
    assert success == "raillink://checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    base = resolve_return_base("exp://192.168.1.20:8081/--")
    assert checkout_urls(base, "RL-ABC123")[0].startswith("exp://192.168.1.20:8081/--/checkout/RL-ABC123?")


def test_standalone_android_keeps_the_empty_host_prefix():
    """Linking.createURL('checkout') is raillink:///checkout. Stripe must stay under that prefix."""
    base = resolve_return_base("raillink:///")
    assert base == "raillink:///"
    success, cancel = checkout_urls(base, "RL-ABC123")
    redirect = "raillink:///checkout"
    assert success == "raillink:///checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "raillink:///checkout/RL-ABC123"
    assert success.startswith(redirect)
    assert cancel.startswith(redirect)


def test_lan_address_is_allowed_and_a_public_site_is_not():
    assert resolve_return_base("http://10.0.2.2:8081/") == "http://10.0.2.2:8081"
    assert resolve_return_base("http://192.168.1.20:8081") == "http://192.168.1.20:8081"
    with pytest.raises(HTTPException):
        resolve_return_base("https://evil.example/phish")
    with pytest.raises(HTTPException):
        resolve_return_base("javascript:alert(1)")
