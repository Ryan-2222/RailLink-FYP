"""How the assistant decides which tool to call.

FakeProvider is a small fixed script. It is what the tests and an offline
demo use, so a missing API key still books the same way.

OpenAIProvider talks to any server that speaks the OpenAI chat-completions
API. HKBU GenAI Public REST v1 is that shape: POST {base}/chat/completions
with a bearer key, and the reply is choices[0].message. The platform returns
tool_calls and does not run them. This server runs the tools and sends the
results back. LLM_PROVIDER=hkbu uses this client with HKBU's own URL, key,
and deployment id. LLM_PROVIDER=openai uses the same client with OpenAI's.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import date, timedelta

import httpx

from app.config import settings


class LLMNotConfigured(Exception):
    pass


class ProviderError(Exception):
    pass


# Gemini requires these on a function call it produced, and rejects a later
# turn that drops them. They are copied only when the model sent them.
_SIGNATURE_KEYS = ("thought_signature", "thoughtSignature", "extra_content")


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict
    extra: dict = field(default_factory=dict)


@dataclass
class ModelTurn:
    content: str | None = None
    tool_calls: list[ToolCall] = field(default_factory=list)
    extra: dict = field(default_factory=dict)


@dataclass
class Journey:
    origin: str
    destination: str
    on: str | None


_EN_JOURNEY = re.compile(
    r"\bfrom\s+(.+?)\s+to\s+(.+?)(?=\s+(?:on|for|tomorrow|today|please)\b|\s*[,.]|$)",
    re.IGNORECASE,
)
_ZH_JOURNEY = re.compile(r"(?:從|由)\s*(.+?)\s*(?:到|去)\s*(.+?)(?=[，,。用幫請訂订]|$)")
_SAVED = re.compile(r"saved passenger|my passenger|已儲存|我的乘客", re.IGNORECASE)
_BOOK = ("book", "reserve", "訂", "订", "預訂", "预订", "鎖定", "锁定", "買票", "买票")


def _tool_payloads(messages: list[dict]) -> list[tuple[str, dict]]:
    names: dict[str, str] = {}
    found: list[tuple[str, dict]] = []
    for message in messages:
        for call in message.get("tool_calls") or []:
            function = call.get("function") or {}
            names[call.get("id", "")] = function.get("name", "")
        if message.get("role") != "tool":
            continue
        try:
            payload = json.loads(message.get("content") or "{}")
        except json.JSONDecodeError:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        found.append((names.get(message.get("tool_call_id", ""), ""), payload))
    return found


def _last_user_text(messages: list[dict]) -> str:
    for message in reversed(messages):
        if message.get("role") == "user" and message.get("content"):
            return str(message["content"])
    return ""


def _chinese(messages: list[dict]) -> bool:
    # The rules mention both languages. Only the line added for this turn decides.
    if messages and "writing in Traditional Chinese" in str(messages[0].get("content") or ""):
        return True
    return bool(re.search(r"[\u4e00-\u9fff]", _last_user_text(messages)))


def _clean_place(text: str) -> str:
    text = text.strip(" 「」\"'，,。.")
    return re.sub(r"(的乘客|的車|的票|的)$", "", text).strip()


def _parse_date(text: str) -> str | None:
    found = re.search(r"\d{4}-\d{2}-\d{2}", text)
    if found:
        return found.group(0)
    if re.search(r"tomorrow|明天|聽日|翌日", text, re.IGNORECASE):
        return (date.today() + timedelta(days=1)).isoformat()
    if re.search(r"today|今天|今日", text, re.IGNORECASE):
        return date.today().isoformat()
    if "後天" in text or "后天" in text:
        return (date.today() + timedelta(days=2)).isoformat()
    return None


def _parse_journey(text: str) -> Journey | None:
    match = _ZH_JOURNEY.search(text) or _EN_JOURNEY.search(text)
    if match is None:
        return None
    origin = _clean_place(match.group(1))
    destination = _clean_place(match.group(2))
    if not origin or not destination:
        return None
    return Journey(origin, destination, _parse_date(text))


def _wants_book(text: str) -> bool:
    folded = text.casefold()
    return any(word in text or word in folded for word in _BOOK)


def _party_size(text: str) -> int:
    if re.search(r"\b(?:3|three)\b|三位|三張|三张", text, re.IGNORECASE):
        return 3
    if re.search(r"\b(?:2|two)\b|兩位|两位|兩張|两张|兩人|两人", text, re.IGNORECASE):
        return 2
    return 1


def _choose_train(text: str, trains: list[dict]) -> dict | None:
    asked = re.search(r"\b([A-Za-z]\d{3,5})\b", text)
    if asked:
        code = asked.group(1).upper()
        for train in trains:
            if str(train.get("train_code", "")).upper() == code:
                return train
        return None
    return trains[0] if trains else None


def _mentioned_passengers(text: str, passengers: list[dict]) -> list[str]:
    folded = text.casefold()
    named: list[str] = []
    for passenger in sorted(passengers, key=lambda row: len(row["name"]), reverse=True):
        if passenger["name"].casefold() in folded:
            named.append(passenger["name"])
    return named


def _unknown_name(text: str, passengers: list[dict]) -> str | None:
    if _SAVED.search(text) or _mentioned_passengers(text, passengers):
        return None
    match = re.search(
        r"(?:for passenger|for|passenger|乘客|旅客)\s+[「\"]?([A-Za-z][\w.' -]{1,40}|[\u4e00-\u9fff]{2,8})",
        text,
        re.IGNORECASE,
    )
    if match is None:
        return None
    name = match.group(1).strip()
    if name.casefold() in {"my saved passenger", "a saved passenger", "the saved passenger"}:
        return None
    known = {row["name"].casefold() for row in passengers}
    if name.casefold() in known:
        return None
    return name


def _choose_seats(text: str, free: list[dict], count: int) -> list[str] | None:
    want_business = bool(re.search(r"business|商務|商务", text, re.IGNORECASE))
    pool = [seat for seat in free if seat.get("seat_class") == ("business" if want_business else "standard")]
    if len(pool) < count:
        pool = free
    if len(pool) < count:
        return None
    return [seat["seat_no"] for seat in pool[:count]]


def _help(chinese: bool) -> str:
    if chinese:
        return "你可以說「明天從香港西九龍到福田，用已儲存的乘客訂第一班車」，或取消一個未付款預留。鎖定、取消和付款之前，我都會先問你一聲。"
    return (
        "Tell me the stations, the date, and who is travelling. For example: "
        "book the first train from Hong Kong West Kowloon to Futian tomorrow "
        "for my saved passenger. I can also cancel an unpaid hold. "
        "I will ask before holding seats, cancelling a hold, or opening payment."
    )


def _ask_date(chinese: bool) -> str:
    if chinese:
        return "請告訴我出發日期，例如明天，或 2026-10-21。"
    return "Which date? You can say tomorrow, or a date like 2026-10-21."


def _no_trains(chinese: bool, search: dict) -> str:
    if chinese:
        return f"{search.get('date')} 由 {search.get('origin')} 到 {search.get('destination')} 沒有班次。"
    return f"No trains from {search.get('origin')} to {search.get('destination')} on {search.get('date')}."


def _summarise(chinese: bool, search: dict) -> str:
    lines = []
    for train in search.get("trains") or []:
        lines.append(
            f"{train['train_code']} {str(train.get('depart_at') or '')[11:16]}–"
            f"{str(train.get('arrive_at') or '')[11:16]} HK${train['fare']} "
            f"({train.get('remaining_seats')} seats)"
        )
    joined = "\n".join(lines)
    if chinese:
        return f"我找到這些班次。要訂的話，請說班次編號，以及使用哪位已儲存的乘客。\n{joined}"
    return f"I found these trains. Tell me which one to book, and which saved passenger.\n{joined}"


def _which_train(chinese: bool, search: dict) -> str:
    codes = ", ".join(train["train_code"] for train in search.get("trains") or [])
    if chinese:
        return f"找不到你說的那班車。當日有：{codes}。"
    return f"I can't find that train. These are running: {codes}."


def _need_passenger(chinese: bool) -> str:
    if chinese:
        return "這個帳戶還沒有已儲存的乘客。請先到帳戶頁面加入姓名，我只能為已儲存的乘客訂位。"
    return "This account has no saved passengers yet. Add a name on the Account page. I can only hold seats for someone saved there."


def _unknown_passenger(chinese: bool, name: str) -> str:
    if chinese:
        return f"{name} 不是這個帳戶已儲存的乘客。請先到帳戶頁面加入，我不會為其他姓名鎖定座位。"
    return f"{name} is not a saved passenger on this account. Add them on the Account page. I will not hold a seat for any other name."


def _no_seats(chinese: bool) -> str:
    if chinese:
        return "這班車剩下的座位不夠。"
    return "There are not enough free seats on that train."


def _explain(chinese: bool, error: str) -> str:
    if chinese:
        return f"這一步沒有做成：{error}"
    return f"I couldn't do that: {error}"


def _hold_question(chinese: bool, hold: dict) -> str:
    lines = "\n".join(hold.get("summary") or [])
    if chinese:
        return f"我可以鎖定下面的座位，但現在還沒有鎖定。請回覆「好」，或按按鈕確認。\n{lines}"
    return f"I can hold these seats, but they are not held yet. Reply yes, or use the button.\n{lines}"


def _wants_cancel(text: str) -> bool:
    return bool(re.search(r"\bcancel\b|取消", text, re.IGNORECASE))


def _wants_email_change(text: str) -> bool:
    has_email = bool(re.search(r"\be-?mail\b|電郵|郵箱|邮箱", text, re.IGNORECASE))
    has_change = bool(re.search(r"wrong|incorrect|change|update|fix|錯|更改|不對|不对", text, re.IGNORECASE))
    return has_email and has_change


def _conversation(messages: list[dict]) -> str:
    return "\n".join(
        str(message.get("content") or "")
        for message in messages
        if message.get("role") in {"user", "assistant"} and message.get("content")
    )


def _booking_refs(text: str) -> list[str]:
    found: list[str] = []
    for match in re.finditer(r"\b(RL-[0-9A-F]+)\b", text, re.IGNORECASE):
        ref = match.group(1).upper()
        if ref not in found:
            found.append(ref)
    return found


def _mentions_train_code(text: str) -> bool:
    return bool(re.search(r"\b[A-Za-z]\d{3,5}\b", text))


def _pick_hold(text: str, bookings: list[dict]) -> str | None:
    """One unpaid hold the passenger actually named. Do not guess among several."""
    reserved = [row for row in bookings if row.get("status") == "reserved"]
    refs = _booking_refs(text)
    if refs:
        named = [row for row in reserved if str(row.get("booking_ref", "")).upper() in set(refs)]
        if len(named) == 1:
            return str(named[0]["booking_ref"])
        if len(named) > 1:
            return None
        if len(refs) == 1:
            return refs[0]
        return None
    mentioned = []
    for row in reserved:
        codes = [part.strip() for part in str(row.get("train_code") or "").split("·") if part.strip()]
        if any(re.search(rf"\b{re.escape(code)}\b", text, re.IGNORECASE) for code in codes):
            mentioned.append(row)
    if len(mentioned) == 1:
        return str(mentioned[0]["booking_ref"])
    if len(mentioned) > 1:
        return None
    if _mentions_train_code(text):
        return None
    if len(reserved) == 1:
        return str(reserved[0]["booking_ref"])
    return None


def _email_settings(chinese: bool) -> str:
    if chinese:
        return (
            "我不能在聊天裡查看或更改帳戶電郵。請到帳戶設定更新。"
            "未付款的預留仍可以取消，或前往結帳。"
        )
    return (
        "I can't view or change your account email in this chat. "
        "Update it in Account settings. "
        "I can still cancel an unpaid hold or continue to checkout."
    )


def _which_hold(chinese: bool, bookings: list[dict]) -> str:
    reserved = [row for row in bookings if row.get("status") == "reserved"]
    if not reserved:
        if chinese:
            return "這個帳戶沒有未付款的預留可以取消。已付款的訂單要在網站上申請退款。我也不能在聊天裡更改帳戶電郵。"
        return (
            "This account has no unpaid hold to cancel. "
            "A paid booking is refunded on the website, not in this chat. "
            "I also can't change your account email here."
        )
    lines = [
        f"{row.get('booking_ref')} · {row.get('train_code')} · {row.get('origin')} → {row.get('destination')}"
        for row in reserved
    ]
    joined = "\n".join(lines)
    if chinese:
        return f"你有多於一個未付款預留。請告訴我訂單編號，我才會準備取消確認。\n{joined}"
    return (
        "You have more than one unpaid hold. Tell me the booking reference "
        "and I will prepare the cancellation.\n" + joined
    )


def _cancel_question(chinese: bool, cancel: dict, *, email: bool) -> str:
    lines = "\n".join(cancel.get("summary") or [])
    if chinese:
        body = f"我可以取消下面的未付款預留，但現在還沒有取消。請回覆「好」，或按按鈕確認。\n{lines}"
    else:
        body = (
            "I can cancel this unpaid hold, but it is not cancelled yet. "
            "Reply yes, or use the button.\n" + lines
        )
    if not email:
        return body
    return _email_settings(chinese) + "\n\n" + body


def _pay_question(chinese: bool, checkout: dict) -> str:
    lines = "\n".join(checkout.get("summary") or [])
    if chinese:
        return f"座位已鎖定。回覆「好」就會前往結帳付款。付款在結帳頁完成。\n{lines}"
    return (
        "The seats are held. Reply yes to review and pay. "
        "Payment stays on the checkout page.\n" + lines
    )


class FakeProvider:
    """Reads the conversation and calls the next booking tool. No network."""

    def __init__(self) -> None:
        self._n = 0

    def complete(self, messages: list[dict], tools: list[dict]) -> ModelTurn:
        del tools  # the script only calls tools this server actually implements
        chinese = _chinese(messages)
        payloads = _tool_payloads(messages)
        user_text = _last_user_text(messages)

        # Confirm no longer invents this call. A transcript that already has it
        # can still move on to checkout.
        held = next(
            (payload for name, payload in reversed(payloads) if name == "hold_seats" and payload.get("status") == "held"),
            None,
        )
        if held and not any(name == "prepare_checkout" for name, _ in payloads):
            return self._call("prepare_checkout", {"booking_ref": held["booking_ref"]})

        checkout = next((payload for name, payload in reversed(payloads) if name == "prepare_checkout"), None)
        if checkout and checkout.get("status") == "awaiting_confirmation":
            return ModelTurn(content=_pay_question(chinese, checkout))
        if checkout and checkout.get("error"):
            return ModelTurn(content=_explain(chinese, str(checkout["error"])))

        hold = next((payload for name, payload in reversed(payloads) if name == "prepare_hold"), None)
        if hold and hold.get("status") == "awaiting_confirmation" and not held:
            return ModelTurn(content=_hold_question(chinese, hold))
        if hold and hold.get("error") and not held:
            return ModelTurn(content=_explain(chinese, str(hold["error"])))

        cancel_turn = self._cancel_turn(chinese, messages, payloads, user_text)
        if cancel_turn is not None:
            return cancel_turn

        search = next((payload for name, payload in reversed(payloads) if name == "search_trains"), None)
        passengers = next((payload for name, payload in reversed(payloads) if name == "list_saved_passengers"), None)
        seats = next((payload for name, payload in reversed(payloads) if name == "list_seats"), None)

        if search is None:
            journey = _parse_journey(user_text)
            if journey is None:
                return ModelTurn(content=_help(chinese))
            if journey.on is None:
                return ModelTurn(content=_ask_date(chinese))
            return self._call(
                "search_trains",
                {"origin": journey.origin, "destination": journey.destination, "date": journey.on},
            )

        if search.get("error"):
            return ModelTurn(content=_explain(chinese, str(search["error"])))
        trains = search.get("trains") or []
        if not trains:
            return ModelTurn(content=_no_trains(chinese, search))
        if not _wants_book(user_text):
            return ModelTurn(content=_summarise(chinese, search))

        if passengers is None:
            return self._call("list_saved_passengers", {})
        if not passengers.get("passengers"):
            return ModelTurn(content=_need_passenger(chinese))

        unknown = _unknown_name(user_text, passengers["passengers"])
        if unknown:
            return ModelTurn(content=_unknown_passenger(chinese, unknown))

        chosen = _choose_train(user_text, trains)
        if chosen is None:
            return ModelTurn(content=_which_train(chinese, search))

        if seats and seats.get("error"):
            return ModelTurn(content=_explain(chinese, str(seats["error"])))
        if seats is None or seats.get("schedule_id") != chosen["schedule_id"]:
            return self._call(
                "list_seats",
                {
                    "schedule_id": chosen["schedule_id"],
                    "board_station_id": chosen["board_station_id"],
                    "alight_station_id": chosen["alight_station_id"],
                },
            )

        named = _mentioned_passengers(user_text, passengers["passengers"])
        count = _party_size(user_text)
        if named:
            chosen_names = named[:5]
        elif len(passengers["passengers"]) < count:
            return ModelTurn(content=_need_passenger(chinese))
        else:
            chosen_names = [row["name"] for row in passengers["passengers"][:count]]

        seat_nos = _choose_seats(user_text, seats.get("free_seats") or [], len(chosen_names))
        if not seat_nos:
            return ModelTurn(content=_no_seats(chinese))
        return self._call(
            "prepare_hold",
            {
                "schedule_id": chosen["schedule_id"],
                "board_station_id": chosen["board_station_id"],
                "alight_station_id": chosen["alight_station_id"],
                "seat_nos": seat_nos,
                "passenger_names": chosen_names,
            },
        )

    def _cancel_turn(
        self,
        chinese: bool,
        messages: list[dict],
        payloads: list[tuple[str, dict]],
        user_text: str,
    ) -> ModelTurn | None:
        cancel = next((payload for name, payload in reversed(payloads) if name == "prepare_cancel"), None)
        if cancel and cancel.get("status") == "awaiting_confirmation":
            return ModelTurn(content=_cancel_question(chinese, cancel, email=_wants_email_change(user_text)))
        if cancel and cancel.get("error"):
            return ModelTurn(content=_explain(chinese, str(cancel["error"])))
        if _wants_cancel(user_text):
            return self._plan_cancel(chinese, _conversation(messages), payloads)
        if _wants_email_change(user_text) and not payloads:
            return ModelTurn(content=_email_settings(chinese))
        return None

    def _plan_cancel(self, chinese: bool, conversation: str, payloads: list[tuple[str, dict]]) -> ModelTurn:
        listed = next((payload for name, payload in reversed(payloads) if name == "list_my_bookings"), None)
        refs = _booking_refs(conversation)
        if listed is None and len(refs) == 1:
            return self._call("prepare_cancel", {"booking_ref": refs[0]})
        if listed is None:
            return self._call("list_my_bookings", {})
        if listed.get("error"):
            return ModelTurn(content=_explain(chinese, str(listed["error"])))
        bookings = listed.get("bookings") if isinstance(listed.get("bookings"), list) else []
        chosen = _pick_hold(conversation, bookings)
        if not chosen:
            return ModelTurn(content=_which_hold(chinese, bookings))
        return self._call("prepare_cancel", {"booking_ref": chosen})

    def _call(self, name: str, arguments: dict) -> ModelTurn:
        self._n += 1
        return ModelTurn(tool_calls=[ToolCall(id=f"call_{self._n}", name=name, arguments=arguments)])


# One completion. Each tool round makes its own call.
CHAT_COMPLETION_TIMEOUT_SECONDS = 45

# These chat ids reject temperature at every value, including the default.
# The id sent to the API stays exactly as configured; only the field is omitted.
_NO_TEMPERATURE_MODELS = frozenset({"gpt-5", "gpt-5-mini", "gpt-5-nano"})


@dataclass(frozen=True)
class ChatEndpoint:
    """One OpenAI-compatible deployment. The key is omitted from repr."""

    provider: str
    base_url: str
    model: str
    api_key: str = field(repr=False)


class OpenAIProvider:
    """POST {base}/chat/completions and read an OpenAI-shaped message.

    HKBU and OpenAI both use this class. The endpoint is chosen from
    LLM_PROVIDER. A tool_calls entry is parsed here and run by the booking
    loop, not by the model platform.
    """

    def __init__(self, endpoint: ChatEndpoint) -> None:
        self.endpoint = endpoint
        # The booking loop can shorten this when the page budget is running out.
        self.timeout_seconds: float = float(CHAT_COMPLETION_TIMEOUT_SECONDS)

    def complete(self, messages: list[dict], tools: list[dict]) -> ModelTurn:
        endpoint = self.endpoint
        url = endpoint.base_url.rstrip("/") + "/chat/completions"
        body = _completion_body(endpoint.model, messages, tools)
        response = self._post(url, endpoint.api_key, body)
        if "temperature" in body and _temperature_rejected(response):
            body = {key: value for key, value in body.items() if key != "temperature"}
            response = self._post(url, endpoint.api_key, body)
        if response.status_code >= 400:
            raise ProviderError(f"The language model returned {response.status_code}")
        try:
            message = response.json()["choices"][0]["message"]
        except (KeyError, IndexError, ValueError, TypeError) as error:
            raise ProviderError("The language model sent a response this app cannot read") from error
        content = message.get("content")
        return ModelTurn(
            content=content if isinstance(content, str) else None,
            tool_calls=_tool_calls(message),
            extra=_signature_fields(message),
        )

    def _post(self, url: str, api_key: str, body: dict):
        try:
            return httpx.post(
                url,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=body,
                timeout=self.timeout_seconds,
            )
        except httpx.HTTPError as error:
            raise ProviderError("The language model could not be reached") from error


# OpenAI accepts a wide JSON Schema. HKBU Gemini's function schema does not:
# exclusiveMinimum is rejected with HTTP 400, and other draft keywords are not
# fields on that schema either. The wire payload keeps the shared subset.
# Integer gt/lt bounds are rewritten to inclusive minimum/maximum first.
_MODEL_SCHEMA_KEYS = frozenset({
    "type",
    "description",
    "properties",
    "required",
    "items",
    "enum",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "format",
    "nullable",
})


def _completion_body(model: str, messages: list[dict], tools: list[dict]) -> dict:
    body: dict = {
        "model": model,
        "stream": False,
        "messages": [_api_message(message) for message in messages],
        "tools": [_tool_for_model(tool) for tool in tools],
    }
    if model.strip().casefold() not in _NO_TEMPERATURE_MODELS:
        body["temperature"] = 0
    return body


def _tool_for_model(tool: dict) -> dict:
    if not isinstance(tool, dict):
        return tool
    cleaned = dict(tool)
    function = cleaned.get("function")
    if isinstance(function, dict) and isinstance(function.get("parameters"), dict):
        function = dict(function)
        function["parameters"] = schema_for_model(function["parameters"])
        cleaned["function"] = function
    return cleaned


def schema_for_model(schema: dict) -> dict:
    """Parameters object safe to send to OpenAI and to HKBU Gemini."""
    if not isinstance(schema, dict):
        return {}
    return _schema_node(schema)


def _schema_node(node: dict) -> dict:
    node = _with_inclusive_bounds(node)
    cleaned: dict = {}
    for key, value in node.items():
        if key not in _MODEL_SCHEMA_KEYS:
            continue
        if key == "properties" and isinstance(value, dict):
            cleaned[key] = {
                name: _schema_node(child) if isinstance(child, dict) else {}
                for name, child in value.items()
            }
        elif key == "items" and isinstance(value, dict):
            cleaned[key] = _schema_node(value)
        else:
            cleaned[key] = value
    return cleaned


def _with_inclusive_bounds(node: dict) -> dict:
    updated = dict(node)
    _fold_exclusive(updated, "exclusiveMinimum", "minimum", upper=False)
    _fold_exclusive(updated, "exclusiveMaximum", "maximum", upper=True)
    return updated


def _fold_exclusive(node: dict, exclusive_key: str, inclusive_key: str, *, upper: bool) -> None:
    if exclusive_key not in node:
        return
    raw = node.pop(exclusive_key)
    schema_type = node.get("type")
    if raw is True:
        shifted = _shift_integer(node.get(inclusive_key), schema_type, upper=upper)
        if shifted is not None:
            node[inclusive_key] = shifted
        return
    shifted = _shift_integer(raw, schema_type, upper=upper)
    if shifted is None:
        return
    current = node.get(inclusive_key)
    if isinstance(current, bool) or not isinstance(current, (int, float)):
        node[inclusive_key] = shifted
    elif upper:
        node[inclusive_key] = min(current, shifted)
    else:
        node[inclusive_key] = max(current, shifted)


def _shift_integer(raw, schema_type, *, upper: bool) -> int | None:
    """Turn an exclusive integer bound into the inclusive one Gemini accepts."""
    if schema_type != "integer":
        return None
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    if isinstance(raw, float) and not raw.is_integer():
        return None
    bound = int(raw)
    return bound - 1 if upper else bound + 1


def _temperature_rejected(response) -> bool:
    """True when this HTTP 400 is the sampling-parameter error, and nothing else."""
    if getattr(response, "status_code", None) != 400:
        return False
    text = getattr(response, "text", None)
    if not isinstance(text, str):
        content = getattr(response, "content", None)
        if isinstance(content, bytes):
            text = content.decode("utf-8", "replace")
        elif isinstance(content, str):
            text = content
        else:
            return False
    folded = text.casefold()
    return "temperature" in folded and "support" in folded


def _signature_fields(raw: dict) -> dict:
    if not isinstance(raw, dict):
        return {}
    return {key: raw[key] for key in _SIGNATURE_KEYS if raw.get(key) not in (None, "", {})}


def _tool_calls(message: dict) -> list[ToolCall]:
    calls: list[ToolCall] = []
    for raw in message.get("tool_calls") or []:
        function = raw.get("function") or {}
        calls.append(
            ToolCall(
                id=str(raw.get("id") or "call"),
                name=str(function.get("name") or ""),
                arguments=_arguments(function),
                extra=_signature_fields(raw),
            )
        )
    return calls


def _arguments(function: dict) -> dict:
    raw = function.get("arguments") if isinstance(function, dict) else None
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str) or not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _api_message(message: dict) -> dict:
    cleaned = {"role": message["role"]}
    if message.get("content") is not None:
        cleaned["content"] = message["content"]
    elif message["role"] != "assistant":
        cleaned["content"] = ""
    if message.get("tool_calls"):
        cleaned["tool_calls"] = message["tool_calls"]
    if message.get("tool_call_id"):
        cleaned["tool_call_id"] = message["tool_call_id"]
    cleaned.update(_signature_fields(message))
    return cleaned


def _endpoint_for(provider: str) -> ChatEndpoint:
    if provider == "openai":
        base_url = settings.openai_base_url.strip()
        api_key = settings.openai_api_key.strip()
        model = settings.openai_model.strip()
        base_var, key_var, model_var = "OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL"
    elif provider == "hkbu":
        base_url = settings.hkbu_base_url.strip()
        api_key = settings.hkbu_api_key.strip()
        model = settings.hkbu_model.strip()
        base_var, key_var, model_var = "HKBU_BASE_URL", "HKBU_API_KEY", "HKBU_MODEL"
    else:
        raise LLMNotConfigured("LLM_PROVIDER must be fake, openai, or hkbu.")
    if not api_key:
        raise LLMNotConfigured(f"Set {key_var}, or set LLM_PROVIDER=fake to book without a key.")
    if not base_url:
        raise LLMNotConfigured(f"Set {base_var} to the chat API root (the path should include /v1).")
    if not model:
        raise LLMNotConfigured(f"Set {model_var} to an exact deployment id from GET /models.")
    return ChatEndpoint(provider=provider, base_url=base_url, api_key=api_key, model=model)


def get_provider() -> FakeProvider | OpenAIProvider:
    name = settings.llm_provider.strip().lower() or "fake"
    if name == "fake":
        return FakeProvider()
    if name in {"openai", "hkbu"}:
        return OpenAIProvider(_endpoint_for(name))
    raise LLMNotConfigured("LLM_PROVIDER must be fake, openai, or hkbu.")
