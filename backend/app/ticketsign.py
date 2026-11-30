"""Ed25519 signature on a boarding code.

The server holds the private key. A ticket code is the fields joined together,
then a signature over those exact bytes. The gate checks the signature before
it trusts any field, so a code assembled by the app, or a real code with one
character changed, is rejected. Copying a genuine code still works until that
ticket is marked used.

The key is TICKET_SIGNING_KEY (32 raw bytes, base64) when set. Otherwise it is
derived from JWT_SECRET, so a development machine signs and verifies with one
stable key without extra setup. Changing the secret invalidates codes already
on phones.
"""

import base64

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import HTTPException, status

from app.config import settings
from app.models import Ticket

VERSION = "2"
PREFIX = "RAILLINK"

_key: Ed25519PrivateKey | None = None


def _private_key() -> Ed25519PrivateKey:
    global _key
    if _key is not None:
        return _key
    raw = settings.ticket_signing_key.strip()
    if raw:
        seed = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        if len(seed) != 32:
            raise RuntimeError("TICKET_SIGNING_KEY must decode to 32 bytes")
    else:
        seed = HKDF(
            algorithm=SHA256(),
            length=32,
            salt=b"raillink-ticket-v2",
            info=b"ed25519-seed",
        ).derive(settings.jwt_secret.encode())
    _key = Ed25519PrivateKey.from_private_bytes(seed)
    return _key


def _body(ticket: Ticket) -> str:
    schedule = ticket.schedule
    return ":".join(
        (
            PREFIX,
            VERSION,
            ticket.booking_ref,
            str(ticket.id),
            schedule.train.code,
            schedule.service_date.isoformat(),
            ticket.seat_no,
        )
    )


def ticket_code(ticket: Ticket) -> str | None:
    """Signed boarding code for a paid or used ticket. Unpaid tickets get none."""
    if ticket.status not in ("paid", "used"):
        return None
    body = _body(ticket)
    signature = _private_key().sign(body.encode())
    encoded = base64.urlsafe_b64encode(signature).decode().rstrip("=")
    return f"{body}:{encoded}"


def open_ticket_code(code: str) -> tuple[str, int, str, str, str]:
    """Verify the signature, then return booking ref, id, train, date, seat."""
    parts = code.strip().split(":")
    if len(parts) != 8 or parts[0] != PREFIX or parts[1] != VERSION:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This is not a RailLink ticket code")
    body = ":".join(parts[:7])
    encoded = parts[7]
    try:
        signature = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
        _private_key().public_key().verify(signature, body.encode())
        ticket_id = int(parts[3])
    except (InvalidSignature, ValueError):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "This ticket code was not issued by RailLink",
        ) from None
    return parts[2], ticket_id, parts[4], parts[5], parts[6]
