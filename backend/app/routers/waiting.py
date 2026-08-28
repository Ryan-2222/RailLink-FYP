from fastapi import APIRouter, Depends, HTTPException, status

from app.config import settings
from app.deps import get_current_user
from app.models import User
from app.redis_client import RedisDown
from app.schemas import WaitingRoomOut
from app import waiting_room

router = APIRouter(prefix="/waiting-room", tags=["waiting-room"])


def _down() -> HTTPException:
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "The waiting room is unavailable. Try again shortly.",
    )


@router.post("/join", response_model=WaitingRoomOut)
def join_room(user: User = Depends(get_current_user)) -> WaitingRoomOut:
    if not settings.waiting_room_enabled:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The waiting room is turned off")
    try:
        return waiting_room.join(user.id)
    except RedisDown:
        if settings.waiting_room_fail_open:
            return waiting_room.open_pass()
        raise _down()


@router.get("", response_model=WaitingRoomOut)
def room_status(user: User = Depends(get_current_user)) -> WaitingRoomOut:
    if not settings.waiting_room_enabled:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The waiting room is turned off")
    try:
        return waiting_room.poll(user.id)
    except RedisDown:
        if settings.waiting_room_fail_open:
            return waiting_room.open_pass()
        raise _down()
