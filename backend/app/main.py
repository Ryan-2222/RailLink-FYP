import asyncio
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import OperationalError

from app.config import settings
from app.db import Base, engine
from app import models  # noqa: F401  — register tables with Base.metadata
from app.clock import router as clock_router
from app.hold_expiry import hold_expiry_loop
from app.routers import admin, auth, bookings, me, schedules, stations, stripe_webhook


def _wait_for_db() -> None:
    for attempt in range(30):
        try:
            with engine.connect() as conn:
                conn.exec_driver_sql("SELECT 1")
            return
        except OperationalError:
            time.sleep(1)
    raise RuntimeError("MySQL is not reachable. Start it with: docker compose up -d")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _wait_for_db()
    Base.metadata.create_all(bind=engine)
    expiry_task = asyncio.create_task(hold_expiry_loop())
    try:
        yield
    finally:
        expiry_task.cancel()
        try:
            await expiry_task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="RailLink API",
    description=(
        "Segment-aware railway ticket booking. Seat inventory uses a row lock "
        "and a transaction. Checkout uses Stripe in test mode. Admins check tickets in at the gate."
    ),
    lifespan=lifespan,
)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins or ["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(clock_router)
app.include_router(auth.router)
app.include_router(me.router)
app.include_router(stations.router)
app.include_router(schedules.router)
app.include_router(bookings.router)
app.include_router(stripe_webhook.router)
app.include_router(admin.router)


@app.get("/health")
def health() -> dict:
    return {"ok": True}
