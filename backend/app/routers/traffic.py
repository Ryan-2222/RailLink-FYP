from fastapi import APIRouter

from app.config import settings
from app.redis_client import healthy
from app.schemas import TrafficOut

router = APIRouter(tags=["traffic"])


@router.get("/traffic", response_model=TrafficOut)
def traffic() -> TrafficOut:
    """Which high-traffic features are switched on, and whether Redis answered."""
    return TrafficOut(
        search_cache=settings.search_cache_enabled,
        async_booking=settings.async_booking_enabled,
        waiting_room=settings.waiting_room_enabled,
        waiting_room_max_active=settings.waiting_room_max_active,
        waiting_room_fail_open=settings.waiting_room_fail_open,
        redis_ok=healthy(),
    )
