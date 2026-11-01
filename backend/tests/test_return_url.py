"""The phone may choose where Stripe sends the passenger back. The web app does not."""

from urllib.parse import urlparse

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
    success, cancel = checkout_urls(resolve_return_base("raillink://"), "RL-ABC123")
    assert success == "raillink://checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "raillink://checkout/RL-ABC123"
    base = resolve_return_base("exp://192.168.1.20:8081/--")
    success, cancel = checkout_urls(base, "RL-ABC123")
    assert success == "exp://192.168.1.20:8081/--/checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "exp://192.168.1.20:8081/--/checkout/RL-ABC123"


def test_https_web_return_base_keeps_its_host(monkeypatch):
    monkeypatch.setattr(settings, "public_app_url", "https://tickets.example.com/")
    success, cancel = checkout_urls(resolve_return_base(None), "RL-ABC123")
    assert success == "https://tickets.example.com/checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "https://tickets.example.com/checkout/RL-ABC123"
    explicit = resolve_return_base("https://tickets.example.com/app/")
    assert explicit == "https://tickets.example.com/app"
    success, cancel = checkout_urls(explicit, "RL-ABC123")
    assert success == "https://tickets.example.com/app/checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "https://tickets.example.com/app/checkout/RL-ABC123"


def test_empty_host_prefix_uses_the_checkout_host_stripe_accepts():
    """return_base=raillink:/// must not be sent as raillink:///checkout/{ref}.

    That URL has an empty host, and Stripe rejects it as "Not a valid URL".
    The contract, same as return_base=raillink://, is:
    success raillink://checkout/{ref}?session_id={CHECKOUT_SESSION_ID}
    cancel raillink://checkout/{ref}
    """
    base = resolve_return_base("raillink:///")
    assert base == "raillink:///"
    success, cancel = checkout_urls(base, "RL-ABC123")
    assert success == "raillink://checkout/RL-ABC123?session_id={CHECKOUT_SESSION_ID}"
    assert cancel == "raillink://checkout/RL-ABC123"
    parsed = urlparse(cancel)
    assert parsed.scheme == "raillink"
    assert parsed.netloc == "checkout"
    assert parsed.path == "/RL-ABC123"
    # A trailing slash after a real path still comes off. The scheme does not.
    assert resolve_return_base("exp://192.168.1.20:8081/--/") == "exp://192.168.1.20:8081/--"


def test_lan_address_is_allowed_and_a_public_site_is_not():
    assert resolve_return_base("http://10.0.2.2:8081/") == "http://10.0.2.2:8081"
    assert resolve_return_base("http://192.168.1.20:8081") == "http://192.168.1.20:8081"
    with pytest.raises(HTTPException):
        resolve_return_base("https://evil.example/phish")
    with pytest.raises(HTTPException):
        resolve_return_base("javascript:alert(1)")
