"""Stand-in for Stripe Checkout so the browser test can pay without a Stripe account."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from chat_stub import reply

PORT = 18997
_by_key: dict[str, bytes] = {}
_sessions: dict[str, dict] = {}


def _first(form: dict[str, list[str]], name: str, default: str = "") -> str:
    values = form.get(name)
    if not values:
        return default
    return values[0]


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        path = urlparse(self.path).path
        raw = self.rfile.read(length)
        if path == "/v1/chat/completions":
            message = reply(json.loads(raw)["messages"])
            self._send(200, "application/json", json.dumps({"choices": [{"message": message}]}).encode())
            return
        form = parse_qs(raw.decode())
        key = self.headers.get("Idempotency-Key") or ""
        if key and key in _by_key:
            self._send(200, "application/json", _by_key[key])
            return
        if "refund" in path:
            body = json.dumps({"id": "re_test_e2e", "object": "refund", "status": "succeeded"}).encode()
        else:
            body = self._session_created(form)
        if key:
            _by_key[key] = body
        self._send(200, "application/json", body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/v1/checkout/sessions":
            page = {"object": "list", "data": list(_sessions.values()), "has_more": False, "url": parsed.path}
            self._send(200, "application/json", json.dumps(page).encode())
            return
        if parsed.path.startswith("/v1/checkout/sessions/"):
            session_id = parsed.path.rstrip("/").split("/")[-1]
            record = _sessions.get(session_id)
            if record is None:
                self._send(404, "application/json", b'{"error":{"message":"No such checkout session"}}')
                return
            paid = {key: value for key, value in record.items() if key != "success_url"}
            paid["payment_status"] = "paid"
            self._send(200, "application/json", json.dumps(paid).encode())
            return
        session_id = parse_qs(parsed.query).get("session", [""])[0]
        record = _sessions.get(session_id, {})
        success = str(record.get("success_url") or "").replace("{CHECKOUT_SESSION_ID}", session_id)
        ref = str(record.get("client_reference_id") or "unknown")
        if success:
            html = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Stripe Checkout</title></head>
<body>
<h1>Stripe Checkout</h1>
<p>Sandbox payment for {ref}.</p>
<p>Card details belong on this page, not in the RailLink chat.</p>
<p><a href="{success}">Pay with test card</a></p>
</body>
</html>"""
        else:
            html = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Stripe Checkout</title></head>
<body>
<h1>Stripe Checkout</h1>
<p>Sandbox payment for {ref}.</p>
</body>
</html>"""
        self._send(200, "text/html; charset=utf-8", html.encode())

    def _session_created(self, form: dict[str, list[str]]) -> bytes:
        ref = _first(form, "client_reference_id", "RL-TEST")
        session_id = f"cs_test_{ref}"
        amount = _first(form, "line_items[0][price_data][unit_amount]", "0")
        record = {
            "id": session_id,
            "object": "checkout.session",
            "url": f"http://127.0.0.1:{PORT}/pay?session={session_id}",
            "payment_status": "unpaid",
            "client_reference_id": ref,
            "amount_total": int(amount or "0"),
            "currency": _first(form, "line_items[0][price_data][currency]", "hkd"),
            "payment_intent": f"pi_test_{ref}",
            "metadata": {
                "booking_ref": _first(form, "metadata[booking_ref]", ref),
                "user_id": _first(form, "metadata[user_id]", "0"),
            },
            "success_url": _first(form, "success_url"),
        }
        _sessions[session_id] = record
        shown = {key: value for key, value in record.items() if key != "success_url"}
        return json.dumps(shown).encode()

    def _send(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:
        print(fmt % args)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
