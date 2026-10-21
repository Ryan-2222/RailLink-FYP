"""Stand-in for Stripe Checkout, used by the browser test only.

The API still builds a real Checkout Session request. This process answers
that HTTP call so the test can run without a Stripe account.
"""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = 8099
_sessions: dict[str, bytes] = {}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        form = parse_qs(self.rfile.read(length).decode())
        ref = (form.get("client_reference_id") or ["RL-TEST"])[0]
        key = self.headers.get("Idempotency-Key") or ""
        if key and key in _sessions:
            body = _sessions[key]
        else:
            body = json.dumps(
                {
                    "id": "cs_test_e2e",
                    "object": "checkout.session",
                    "url": f"http://127.0.0.1:{PORT}/pay?ref={ref}",
                    "payment_status": "unpaid",
                    "client_reference_id": ref,
                }
            ).encode()
            if key:
                _sessions[key] = body
        self._send(200, "application/json", body)

    def do_GET(self):
        ref = parse_qs(urlparse(self.path).query).get("ref", ["unknown"])[0]
        html = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Stripe Checkout</title></head>
<body>
<h1>Stripe Checkout</h1>
<p>Sandbox payment for {ref}.</p>
<p>Card details belong on this page, not in the RailLink chat.</p>
</body>
</html>""".encode()
        self._send(200, "text/html; charset=utf-8", html)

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
