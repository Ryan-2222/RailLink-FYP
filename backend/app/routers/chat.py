"""Chat for a signed-in passenger.

The body is just the latest message. Tools run as that passenger: there is
no way to pass another user id, and a hold still needs a separate yes.
"""

import re

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.chat.service import post_message
from app.db import get_db
from app.deps import get_current_user
from app.models import User

router = APIRouter(prefix="/chat", tags=["chat"])


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    conversation_id: str | None = Field(default=None, max_length=64)


class ChatOptionOut(BaseModel):
    index: int
    train_code: str
    service_date: str
    depart_at: str | None
    arrive_at: str | None
    origin: str
    destination: str
    fare: str
    remaining_seats: int


class ChatProposalOut(BaseModel):
    train_code: str
    service_date: str
    origin: str
    destination: str
    depart_at: str | None
    arrive_at: str | None
    seat_nos: list[str]
    seat_positions: list[str]
    passenger_names: list[str]
    seat_class: str
    total_fare: str
    note: str | None = None


class ChatOut(BaseModel):
    conversation_id: str
    reply: str
    provider: str
    awaiting: str | None
    options: list[ChatOptionOut]
    proposal: ChatProposalOut | None
    booking_ref: str | None
    booking_status: str | None
    checkout_path: str | None


@router.post("", response_model=ChatOut)
def send_message(
    body: ChatIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict:
    if body.conversation_id is not None and not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", body.conversation_id):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Conversation not found")
    return post_message(db, user, body.message, body.conversation_id)
