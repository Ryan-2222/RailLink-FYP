"""One prepared action per passenger, stored in this process only."""

import secrets
import threading
import time
from dataclasses import dataclass, field

TTL_SECONDS = 10 * 60


@dataclass
class PendingAction:
    action_id: str
    user_id: int
    kind: str
    payload: dict
    idempotency_key: str
    lines: list[str]
    locale: str
    created_at: float = field(default_factory=time.time)
    cancelled: bool = False
    done: bool = False
    running: bool = False
    result: dict | None = None


class PendingStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._by_id: dict[str, PendingAction] = {}
        self._open: dict[int, str] = {}

    def stage(
        self,
        user_id: int,
        kind: str,
        payload: dict,
        lines: list[str],
        locale: str,
    ) -> PendingAction:
        with self._lock:
            self._drop_expired()
            previous_id = self._open.get(user_id)
            if previous_id is not None:
                previous = self._by_id.get(previous_id)
                if previous is not None and not previous.done and not previous.running:
                    previous.cancelled = True
            action = PendingAction(
                action_id=secrets.token_urlsafe(8),
                user_id=user_id,
                kind=kind,
                payload=payload,
                idempotency_key=secrets.token_hex(16),
                lines=lines,
                locale=locale,
            )
            self._by_id[action.action_id] = action
            self._open[user_id] = action.action_id
            return action

    def open_for(self, user_id: int) -> PendingAction | None:
        with self._lock:
            self._drop_expired()
            action_id = self._open.get(user_id)
            if action_id is None:
                return None
            action = self._by_id.get(action_id)
            if action is None or action.cancelled or action.done:
                return None
            return action

    def get(self, user_id: int, action_id: str) -> PendingAction | None:
        """The passenger's own action, including one that already ran."""
        with self._lock:
            self._drop_expired()
            action = self._by_id.get(action_id)
            if action is None or action.user_id != user_id:
                return None
            return action

    def cancel(self, user_id: int, action_id: str) -> bool:
        with self._lock:
            action = self._by_id.get(action_id)
            if action is None or action.user_id != user_id or action.done or action.running or action.cancelled:
                return False
            action.cancelled = True
            if self._open.get(user_id) == action_id:
                del self._open[user_id]
            return True

    def try_start(self, action: PendingAction) -> str:
        """Let one confirm run. A second caller does not start the work again."""
        with self._lock:
            if action.cancelled:
                return "cancelled"
            if action.done:
                return "done"
            if action.running:
                return "running"
            action.running = True
            return "started"

    def abort_start(self, action: PendingAction) -> None:
        with self._lock:
            if not action.done:
                action.running = False

    def mark_done(self, action: PendingAction, result: dict) -> None:
        with self._lock:
            action.done = True
            action.running = False
            action.result = result
            if self._open.get(action.user_id) == action.action_id:
                del self._open[action.user_id]

    def clear(self) -> None:
        with self._lock:
            self._by_id.clear()
            self._open.clear()

    def _drop_expired(self) -> None:
        now = time.time()
        open_cutoff = now - TTL_SECONDS
        done_cutoff = now - (TTL_SECONDS * 2)
        stale = [
            key
            for key, action in self._by_id.items()
            if (not action.done and not action.running and action.created_at < open_cutoff)
            or (action.done and action.created_at < done_cutoff)
        ]
        for key in stale:
            action = self._by_id.pop(key)
            if self._open.get(action.user_id) == key:
                del self._open[action.user_id]


pending_store = PendingStore()
