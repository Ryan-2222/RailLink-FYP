"""Where Stripe Checkout may send the passenger back.

The web app keeps using PUBLIC_APP_URL. The phone passes return_base so the
same endpoint can open raillink:// or the Expo dev client instead. Anything
else is rejected: this value becomes the Stripe success URL.

Stripe requires a host. These are the success and cancel URLs Checkout
receives (`{CHECKOUT_SESSION_ID}` is Stripe's placeholder, sent literally):

- https or http base: `{base}/checkout/{ref}` and the success URL adds
  `?session_id={CHECKOUT_SESSION_ID}`
- `exp://{host}/--`: `exp://{host}/--/checkout/{ref}` with that same query
- `raillink://` and `raillink:///` (empty host): both become
  `raillink://checkout/{ref}` and
  `raillink://checkout/{ref}?session_id={CHECKOUT_SESSION_ID}`

`raillink:///checkout/{ref}` has no host, and Stripe rejects it with
"Not a valid URL". `raillink://checkout/{ref}` puts `checkout` in the host,
which Checkout already accepts for `return_base=raillink://`. The phone's
`parseCheckoutReturn` matches `checkout/{ref}` and `session_id` in that form.
"""

import ipaddress
from urllib.parse import urlparse

from fastapi import HTTPException, status

from app.config import settings

_APP_SCHEMES = {"raillink", "exp"}


def _clean(raw: str) -> str:
    """Drop a trailing slash without eating an empty-host scheme prefix.

    `raillink://` is already safe. `raillink:///` is the same prefix with an
    empty host: str.rstrip("/") would remove every slash and leave `raillink:`.
    """
    marker = "://"
    index = raw.find(marker)
    if index == -1:
        return raw.rstrip("/")
    prefix = raw[: index + len(marker)]
    rest = raw[index + len(marker) :]
    if rest == "":
        return raw
    if rest.strip("/") == "":
        return prefix + "/"
    return prefix + rest.rstrip("/")


def _join(base: str, tail: str) -> str:
    """Join a return base and a path into a URL that has a host.

    `raillink://` and `raillink:///` are empty-host prefixes. Appending the
    path with a third slash yields `raillink:///checkout/{ref}`, which Stripe
    rejects. The first path segment is the host instead:
    `raillink://checkout/{ref}`. Bases that already have a host, including
    `exp://192.168.1.20:8081/--` and https, keep a slash before the path.
    """
    scheme, sep, rest = base.partition("://")
    if sep and rest.strip("/") == "":
        return f"{scheme}://{tail}"
    return f"{base.rstrip('/')}/{tail}"


def checkout_urls(base: str, booking_ref: str) -> tuple[str, str]:
    path = f"checkout/{booking_ref}"
    # Stripe requires the placeholder braces exactly like this.
    success = _join(base, path) + "?session_id={CHECKOUT_SESSION_ID}"
    cancel = _join(base, path)
    return success, cancel


def _host_allowed(hostname: str, scheme: str) -> bool:
    host = hostname.lower().rstrip(".")
    public = urlparse(settings.public_app_url)
    public_host = (public.hostname or "").lower()
    if host == public_host:
        if public.scheme == "https" and scheme == "http":
            return False
        return True
    if host in {"localhost", "127.0.0.1", "::1"}:
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return bool(address.is_private or address.is_loopback or address.is_link_local)


def resolve_return_base(requested: str | None) -> str:
    if requested is None or requested.strip() == "":
        return _clean(settings.public_app_url)
    raw = requested.strip()
    if len(raw) > 300 or any(char in raw for char in " \t\r\n\\{}<>"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "return_base is not allowed")
    parsed = urlparse(raw)
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "return_base must not include a query or login")
    if ".." in parsed.path:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "return_base is not allowed")
    scheme = (parsed.scheme or "").lower()
    if scheme in _APP_SCHEMES:
        return _clean(raw)
    if scheme in {"http", "https"}:
        if not parsed.hostname or not _host_allowed(parsed.hostname, scheme):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "return_base host is not allowed")
        return _clean(raw)
    raise HTTPException(status.HTTP_400_BAD_REQUEST, "return_base scheme is not allowed")
