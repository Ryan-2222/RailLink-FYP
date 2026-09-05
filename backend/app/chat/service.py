"""One chat turn: rate limit, then tools, then a reply the server itself wrote.

The language model may choose tools. It does not get to decide that a booking
exists. The reply and the proposal both come from the booking engine, which
only holds seats for the user on the access token.
"""

import json
import threading
import time
import uuid
from collections import deque

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.chat.engine import Assistant, Thread
from app.chat.parsing import is_injection, language_of, sanitize_for_model
from app.chat.provider import SYSTEM_PROMPT, TOOL_SPECS, Completion, ProviderError, build_provider
from app.config import settings
from app.models import User

_lock = threading.Lock()
_threads: dict[str, Thread] = {}
_hits: dict[int, deque[float]] = {}


def reset_for_tests() -> None:
    with _lock:
        _threads.clear()
        _hits.clear()


def post_message(db: Session, user: User, message: str, conversation_id: str | None) -> dict:
    text = message.strip()
    if not text:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Please type a message")
    _rate_limit(user.id)
    thread = _load(user.id, conversation_id)
    thread.turn_id += 1
    thread.handoff_path = None
    thread.reply = ""
    if language_of(text) == "zh":
        thread.lang = "zh"
    assistant = Assistant(db, user, thread)

    provider_name = "fallback"
    acted = False
    if not is_injection(text):
        provider = build_provider()
        if provider is not None:
            try:
                acted = _run_tools(provider, assistant, text)
            except ProviderError:
                acted = False
            if acted:
                provider_name = "llm"
    if not acted:
        assistant.fallback(text)
        provider_name = "fallback"

    reply = thread.reply or assistant.say(
        "I could not complete that. Please say the trip again.",
        "我未能完成。請再說一次行程。",
    )
    if not is_injection(text):
        thread.history.append({"role": "user", "content": sanitize_for_model(text)})
        thread.history.append({"role": "assistant", "content": reply})
        thread.history = thread.history[-12:]

    return {
        "conversation_id": thread.id,
        "reply": reply,
        "provider": provider_name,
        "awaiting": _awaiting(thread.phase),
        "options": [_option_out(option, index) for index, option in enumerate(thread.options, start=1)],
        "proposal": _proposal_out(thread.proposal),
        "booking_ref": thread.booking_ref,
        "booking_status": thread.booking_status,
        "checkout_path": thread.handoff_path,
    }


def _run_tools(provider, assistant: Assistant, user_message: str) -> bool:
    messages: list[dict] = [
        {"role": "system", "content": SYSTEM_PROMPT + "\n\n" + assistant.state_for_model()},
        *assistant.thread.history[-8:],
        {"role": "user", "content": sanitize_for_model(user_message)},
    ]
    acted = False
    for _ in range(4):
        try:
            completion: Completion = provider.complete(messages, TOOL_SPECS)
        except ProviderError:
            if acted:
                return True
            raise
        if not completion.tool_calls:
            return acted
        messages.append(
            {
                "role": "assistant",
                "content": completion.content,
                "tool_calls": [
                    {
                        "id": call.id,
                        "type": "function",
                        "function": {"name": call.name, "arguments": json.dumps(call.arguments)},
                    }
                    for call in completion.tool_calls
                ],
            }
        )
        for call in completion.tool_calls:
            result = assistant.dispatch(call.name, call.arguments, user_message)
            acted = True
            messages.append({"role": "tool", "tool_call_id": call.id, "content": json.dumps(result)})
        if assistant.thread.phase in {"confirm_hold", "confirm_pay", "done"}:
            break
    return acted


def _awaiting(phase: str) -> str | None:
    return {
        "collect": "details",
        "choose": "choice",
        "passengers": "passengers",
        "class": "class",
        "confirm_hold": "hold",
        "confirm_pay": "pay",
    }.get(phase)


def _option_out(option, index: int) -> dict:
    return {
        "index": index,
        "train_code": option.train_code,
        "service_date": option.service_date,
        "depart_at": option.depart_at,
        "arrive_at": option.arrive_at,
        "origin": option.origin,
        "destination": option.destination,
        "fare": option.fare,
        "remaining_seats": option.remaining_seats,
    }


def _proposal_out(proposal) -> dict | None:
    if proposal is None:
        return None
    return {
        "train_code": proposal.train_code,
        "service_date": proposal.service_date,
        "origin": proposal.origin,
        "destination": proposal.destination,
        "depart_at": proposal.depart_at,
        "arrive_at": proposal.arrive_at,
        "seat_nos": proposal.seat_nos,
        "seat_positions": proposal.seat_positions,
        "passenger_names": proposal.passenger_names,
        "seat_class": proposal.seat_class,
        "total_fare": proposal.total_fare,
        "note": proposal.note,
    }


def _load(user_id: int, conversation_id: str | None) -> Thread:
    with _lock:
        if conversation_id:
            thread = _threads.get(conversation_id)
            if thread is None or thread.user_id != user_id:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
            return thread
        thread = Thread(id=uuid.uuid4().hex, user_id=user_id)
        _threads[thread.id] = thread
        owned = [item for item in _threads.values() if item.user_id == user_id]
        if len(owned) > 30:
            for old in owned[:-30]:
                _threads.pop(old.id, None)
        return thread


def _rate_limit(user_id: int) -> None:
    limit = settings.chat_rate_limit
    window = settings.chat_rate_window_seconds
    now = time.monotonic()
    with _lock:
        hits = _hits.setdefault(user_id, deque())
        while hits and now - hits[0] > window:
            hits.popleft()
        if len(hits) >= limit:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "Too many chat messages. Please wait a moment and try again.",
            )
        hits.append(now)
