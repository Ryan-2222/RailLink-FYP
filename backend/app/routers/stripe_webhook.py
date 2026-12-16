from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from app.db import SessionLocal
from app.payments import payment_from_event, read_webhook
from app.routers.bookings import fulfill_checkout

router = APIRouter(tags=["stripe"])


def _handle_payment(payment) -> None:
    db = SessionLocal()
    try:
        fulfill_checkout(db, payment)
    except HTTPException as error:
        # The hold expired and the test charge was refunded. Stripe should not retry that.
        if error.status_code != 409:
            raise
    finally:
        db.close()


@router.post("/stripe/webhook")
async def stripe_webhook(request: Request) -> dict:
    event = read_webhook(await request.body(), request.headers.get("stripe-signature"))
    payment = payment_from_event(event)
    if payment is None:
        return {"ok": True}
    await run_in_threadpool(_handle_payment, payment)
    return {"ok": True}
