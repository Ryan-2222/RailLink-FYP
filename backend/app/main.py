import asyncio
import socket
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import OperationalError

from app.config import settings
from app.db import engine, ensure_runtime_schema, request_slots
from app import models  # noqa: F401  — register tables with Base.metadata
from app.clock import router as clock_router
from app.demo_window import demo_window_loop, refresh_demo_window
from app.health import readiness
from app.hold_expiry import hold_expiry_loop
from app.routers import admin, analytics, auth, bookings, chat, journeys, me, schedules, stations, stripe_webhook, traffic, waiting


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
    ensure_runtime_schema()
    # An old volume's seed dates stay where they were. Fill today and the
    # next six days before the first search, without deleting bookings.
    refresh_demo_window()
    expiry_task = asyncio.create_task(hold_expiry_loop())
    window_task = asyncio.create_task(demo_window_loop())
    try:
        yield {"db_slots": request_slots()}
    finally:
        expiry_task.cancel()
        window_task.cancel()
        for task in (expiry_task, window_task):
            try:
                await task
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
app.include_router(traffic.router)
app.include_router(waiting.router)
app.include_router(auth.router)
app.include_router(me.router)
app.include_router(stations.router)
app.include_router(schedules.router)
app.include_router(journeys.router)
app.include_router(bookings.router)
app.include_router(chat.router)
app.include_router(stripe_webhook.router)
app.include_router(admin.router)
app.include_router(analytics.router)


def _instance_name() -> str:
    return settings.instance_name or socket.gethostname()


@app.middleware("http")
async def add_instance_header(request, call_next):
    """Name the process that answered, so a load balancer is visible in curl."""
    response = await call_next(request)
    response.headers["X-RailLink-Instance"] = _instance_name()
    if "authorization" in request.headers or request.url.path.startswith("/auth/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/health")
def health() -> dict:
    return {"ok": True, "instance": _instance_name()}


@app.get("/health/ready")
def health_ready(response: Response) -> dict:
    """200 when this replica can take a booking, otherwise 503 naming the failed check."""
    body = readiness()
    response.status_code = 200 if body["ok"] else 503
    return body
