"""How the assistant decides which tool to call.

HKBU GenAI Public REST v1 and OpenAI both speak the chat-completions API.
OpenAIProvider posts to {base}/chat/completions with a bearer key and reads
choices[0].message. The platform returns tool_calls and does not run them.
This server runs the tools and sends the results back.

LLM_PROVIDER=hkbu uses HKBU_BASE_URL, HKBU_API_KEY, and HKBU_MODEL.
LLM_PROVIDER=openai uses OPENAI_BASE_URL, OPENAI_API_KEY, and OPENAI_MODEL.
There is no offline keyword assistant. A missing key, a blank provider, or a
model that cannot be reached fails the turn instead of booking on its own.
"""

import json
from dataclasses import dataclass, field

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


def _pay_question(chinese: bool, checkout: dict) -> str:
    lines = "\n".join(checkout.get("summary") or [])
    if chinese:
        return f"座位已鎖定。回覆「好」就會前往結帳付款。付款在結帳頁完成。\n{lines}"
    return (
        "The seats are held. Reply yes to review and pay. "
        "Payment stays on the checkout page.\n" + lines
    )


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
        raise LLMNotConfigured("LLM_PROVIDER must be hkbu or openai.")
    if not api_key:
        raise LLMNotConfigured(f"Set {key_var}.")
    if not base_url:
        raise LLMNotConfigured(f"Set {base_var} to the chat API root (the path should include /v1).")
    if not model:
        raise LLMNotConfigured(f"Set {model_var} to an exact deployment id from GET /models.")
    return ChatEndpoint(provider=provider, base_url=base_url, api_key=api_key, model=model)


def get_provider() -> OpenAIProvider:
    name = settings.llm_provider.strip().lower()
    if name not in {"hkbu", "openai"}:
        raise LLMNotConfigured("LLM_PROVIDER must be hkbu or openai.")
    return OpenAIProvider(_endpoint_for(name))
