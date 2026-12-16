"""Chat for the signed-in passenger. The model never acts as anyone else:
every tool uses the same user the bearer token resolved."""

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.chat.service import handle_chat, handle_confirm, handle_decline
from app.db import get_db
from app.deps import get_current_user
from app.models import User
from app.schemas import ChatActionIn, ChatIn, ChatOut

router = APIRouter(prefix="/chat", tags=["chat"])


@router.post("", response_model=ChatOut)
def post_chat(
    body: ChatIn,
    admission_token: str | None = Header(default=None, alias="X-Admission-Token"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ChatOut:
    return handle_chat(db, user, body.messages, admission_token)


@router.post("/confirm", response_model=ChatOut)
def post_confirm(
    body: ChatActionIn,
    admission_token: str | None = Header(default=None, alias="X-Admission-Token"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ChatOut:
    return handle_confirm(db, user, body.action_id, admission_token)


@router.post("/decline", response_model=ChatOut)
def post_decline(
    body: ChatActionIn,
    user: User = Depends(get_current_user),
) -> ChatOut:
    return handle_decline(user, body.action_id)
