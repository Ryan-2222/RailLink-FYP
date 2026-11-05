"""Provider selection and OpenAI-shaped tool_calls parsing.

These tests never call HKBU or OpenAI. httpx.post is replaced, and any URL
on those hosts is refused.
"""

import json
from pathlib import Path

import httpx
import pytest
from pydantic_settings import SettingsConfigDict

from app.chat.provider import (
    CHAT_COMPLETION_TIMEOUT_SECONDS,
    ChatEndpoint,
    FakeProvider,
    LLMNotConfigured,
    OpenAIProvider,
    ProviderError,
    _api_message,
    get_provider,
    schema_for_model,
)
from app.config import Settings, settings

pytestmark = pytest.mark.unit

_LIVE_HOSTS = ("https://genai.hkbu.edu.hk", "https://api.openai.com")
_TOOLS = [{"type": "function", "function": {"name": "search_trains", "parameters": {"type": "object"}}}]
_PROVIDER_ENV = (
    "LLM_PROVIDER",
    "OPENAI_BASE_URL",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "HKBU_BASE_URL",
    "HKBU_API_KEY",
    "HKBU_MODEL",
)


class IsolatedSettings(Settings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore")


class _Response:
    def __init__(self, payload, status_code=200):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


def _clear_provider_env(monkeypatch):
    for name in _PROVIDER_ENV:
        monkeypatch.delenv(name, raising=False)


def _use(monkeypatch, provider, *, key, base_url, model, other_key="other-vendor-key"):
    monkeypatch.setattr(settings, "llm_provider", provider)
    if provider == "hkbu":
        monkeypatch.setattr(settings, "hkbu_api_key", key)
        monkeypatch.setattr(settings, "hkbu_base_url", base_url)
        monkeypatch.setattr(settings, "hkbu_model", model)
        monkeypatch.setattr(settings, "openai_api_key", other_key)
        monkeypatch.setattr(settings, "openai_base_url", "https://api.openai.com/v1")
        monkeypatch.setattr(settings, "openai_model", "gpt-4o-mini")
    else:
        monkeypatch.setattr(settings, "openai_api_key", key)
        monkeypatch.setattr(settings, "openai_base_url", base_url)
        monkeypatch.setattr(settings, "openai_model", model)
        monkeypatch.setattr(settings, "hkbu_api_key", other_key)
        monkeypatch.setattr(settings, "hkbu_base_url", "https://genai.hkbu.edu.hk/api/v1")
        monkeypatch.setattr(settings, "hkbu_model", "gemini-3.8-flash")


def _stub(monkeypatch, payload, *, status_code=200, error=None):
    seen: list[dict] = []

    def fake_post(url, headers=None, timeout=None, **kwargs):
        if url.startswith(_LIVE_HOSTS):
            raise AssertionError(f"this test must not call a live model API: {url}")
        seen.append({"url": url, "headers": headers or {}, "json": kwargs.get("json"), "timeout": timeout})
        if error is not None:
            raise error
        return _Response(payload, status_code)

    monkeypatch.setattr("app.chat.provider.httpx.post", fake_post)
    return seen


def test_settings_default_to_fake_and_the_documented_real_models(monkeypatch):
    _clear_provider_env(monkeypatch)
    fresh = IsolatedSettings()
    assert fresh.llm_provider == "fake"
    assert fresh.openai_base_url == "https://api.openai.com/v1"
    assert fresh.openai_api_key == ""
    assert fresh.openai_model == "gpt-5-mini"
    assert fresh.hkbu_base_url == "https://genai.hkbu.edu.hk/api/v1"
    assert fresh.hkbu_api_key == ""
    assert fresh.hkbu_model == "gemini-3.8-flash"
    assert Settings.model_fields["hkbu_model"].default == "gemini-3.8-flash"
    assert Settings.model_fields["openai_model"].default == "gpt-5-mini"


def test_env_selects_hkbu_without_replacing_openai(monkeypatch):
    _clear_provider_env(monkeypatch)
    monkeypatch.setenv("LLM_PROVIDER", "hkbu")
    monkeypatch.setenv("HKBU_API_KEY", "from-env")
    monkeypatch.setenv("HKBU_MODEL", "deepSeek-V4-Pro-hkbu")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-env")
    fresh = IsolatedSettings()
    assert fresh.llm_provider == "hkbu"
    assert fresh.hkbu_api_key == "from-env"
    assert fresh.hkbu_model == "deepSeek-V4-Pro-hkbu"
    assert fresh.hkbu_base_url == "https://genai.hkbu.edu.hk/api/v1"
    assert fresh.openai_api_key == "sk-from-env"
    assert fresh.openai_base_url == "https://api.openai.com/v1"
    assert fresh.openai_model == "gpt-5-mini"


def test_env_selects_openai_without_replacing_hkbu(monkeypatch):
    _clear_provider_env(monkeypatch)
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-env")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-4o-mini")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://api.openai.com/v1")
    monkeypatch.setenv("HKBU_API_KEY", "hkbu-from-env")
    monkeypatch.setenv("HKBU_MODEL", "gemini-3.8-flash")
    fresh = IsolatedSettings()
    assert fresh.llm_provider == "openai"
    assert fresh.openai_api_key == "sk-from-env"
    assert fresh.openai_model == "gpt-4o-mini"
    assert fresh.hkbu_api_key == "hkbu-from-env"
    assert fresh.hkbu_model == "gemini-3.8-flash"


@pytest.mark.parametrize("raw", ["fake", "FAKE", "", "  "])
def test_blank_or_fake_provider_stays_offline(monkeypatch, raw):
    monkeypatch.setattr(settings, "llm_provider", raw)
    monkeypatch.setattr(settings, "hkbu_api_key", "present")
    monkeypatch.setattr(settings, "openai_api_key", "present")

    def explode(*_args, **_kwargs):
        raise AssertionError("fake provider must not call HTTP")

    monkeypatch.setattr("app.chat.provider.httpx.post", explode)
    provider = get_provider()
    assert isinstance(provider, FakeProvider)
    hello = provider.complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert hello.tool_calls == []
    assert "Tell me the stations" in (hello.content or "")


def test_fake_provider_still_plans_a_search():
    provider = FakeProvider()
    turn = provider.complete(
        [
            {"role": "system", "content": "The passenger is writing in English."},
            {
                "role": "user",
                "content": "Book the first train from XiJiuLong to Futian on 2026-11-16 for my saved passenger",
            },
        ],
        _TOOLS,
    )
    assert len(turn.tool_calls) == 1
    assert turn.tool_calls[0].name == "search_trains"
    assert turn.tool_calls[0].arguments == {
        "origin": "XiJiuLong",
        "destination": "Futian",
        "date": "2026-11-16",
    }


def test_unknown_provider_is_rejected(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "azure")
    with pytest.raises(LLMNotConfigured, match="fake, openai, or hkbu"):
        get_provider()


@pytest.mark.parametrize(
    ("provider", "own_attr", "other_attr", "env_name"),
    [
        ("openai", "openai_api_key", "hkbu_api_key", "OPENAI_API_KEY"),
        ("hkbu", "hkbu_api_key", "openai_api_key", "HKBU_API_KEY"),
    ],
)
def test_a_real_provider_requires_its_own_key(monkeypatch, provider, own_attr, other_attr, env_name):
    monkeypatch.setattr(settings, "llm_provider", provider)
    monkeypatch.setattr(settings, own_attr, "  ")
    monkeypatch.setattr(settings, other_attr, "the-other-key")
    with pytest.raises(LLMNotConfigured, match=env_name):
        get_provider()


@pytest.mark.parametrize(
    ("provider", "model_attr", "env_name"),
    [
        ("openai", "openai_model", "OPENAI_MODEL"),
        ("hkbu", "hkbu_model", "HKBU_MODEL"),
    ],
)
def test_a_real_provider_requires_an_exact_model_id(monkeypatch, provider, model_attr, env_name):
    monkeypatch.setattr(settings, "llm_provider", provider.upper())
    monkeypatch.setattr(settings, "openai_api_key", "sk-test")
    monkeypatch.setattr(settings, "hkbu_api_key", "hkbu-test")
    monkeypatch.setattr(settings, "openai_base_url", "https://api.openai.com/v1")
    monkeypatch.setattr(settings, "hkbu_base_url", "https://genai.hkbu.edu.hk/api/v1")
    monkeypatch.setattr(settings, model_attr, "   ")
    with pytest.raises(LLMNotConfigured, match=env_name):
        get_provider()


def test_hkbu_and_openai_share_one_client_and_keep_separate_endpoints(monkeypatch):
    _use(
        monkeypatch,
        "hkbu",
        key="  hkbu-test-key\n",
        base_url=" https://genai.hkbu.edu.hk/api/v1/ ",
        model=" gemini-3.8-flash ",
    )
    hkbu = get_provider()
    _use(
        monkeypatch,
        "OpenAI",
        key="sk-openai",
        base_url="https://api.openai.com/v1",
        model="gpt-4o-mini",
    )
    openai = get_provider()
    assert type(hkbu) is OpenAIProvider
    assert type(openai) is OpenAIProvider
    assert hkbu.endpoint == ChatEndpoint(
        provider="hkbu",
        base_url="https://genai.hkbu.edu.hk/api/v1/",
        model="gemini-3.8-flash",
        api_key="hkbu-test-key",
    )
    assert openai.endpoint.provider == "openai"
    assert openai.endpoint.api_key == "sk-openai"
    assert openai.endpoint.model == "gpt-4o-mini"
    assert "hkbu-test-key" not in repr(hkbu.endpoint)


@pytest.mark.parametrize(
    ("provider", "base_url", "model"),
    [
        ("hkbu", "http://hkbu.test/api/v1/", "deepSeek-V4-Pro-hkbu"),
        ("openai", "http://openai.test/v1", "gpt-4o-mini"),
    ],
)
def test_tool_calls_are_parsed_and_not_executed(monkeypatch, provider, base_url, model):
    _use(monkeypatch, provider, key=f"{provider}-key", base_url=base_url, model=model, other_key="other-key")
    arguments = json.dumps({"origin": "XiJiuLong", "destination": "Futian", "date": "2026-11-16"})
    seen = _stub(
        monkeypatch,
        {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": "call_search",
                                "type": "function",
                                "function": {"name": "search_trains", "arguments": arguments},
                            },
                            {
                                "id": "call_people",
                                "type": "function",
                                "function": {"name": "list_saved_passengers", "arguments": "{}"},
                            },
                        ],
                    }
                }
            ]
        },
    )
    turn = get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert len(seen) == 1
    posted = seen[0]
    assert posted["url"] == base_url.strip().rstrip("/") + "/chat/completions"
    assert posted["headers"]["Authorization"] == f"Bearer {provider}-key"
    assert posted["headers"]["Content-Type"] == "application/json"
    assert "other-key" not in posted["headers"]["Authorization"]
    assert posted["timeout"] == CHAT_COMPLETION_TIMEOUT_SECONDS == 45
    assert posted["json"]["model"] == model
    assert posted["json"]["stream"] is False
    assert posted["json"]["temperature"] == 0
    assert posted["json"]["tools"] == _TOOLS
    assert turn.content is None
    assert [(call.id, call.name, call.arguments) for call in turn.tool_calls] == [
        ("call_search", "search_trains", {"origin": "XiJiuLong", "destination": "Futian", "date": "2026-11-16"}),
        ("call_people", "list_saved_passengers", {}),
    ]
    assert "trains" not in turn.tool_calls[0].arguments


def test_a_text_reply_is_read_from_choices(monkeypatch):
    _use(monkeypatch, "hkbu", key="hkbu-key", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    _stub(
        monkeypatch,
        {"choices": [{"message": {"role": "assistant", "content": "PONG", "tool_calls": None}}]},
    )
    turn = get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert turn.content == "PONG"
    assert turn.tool_calls == []


@pytest.mark.parametrize("arguments", ["not-json", "[1, 2]", None, ""])
def test_tool_arguments_that_are_not_an_object_become_empty(monkeypatch, arguments):
    _use(monkeypatch, "openai", key="sk-test", base_url="http://openai.test/v1", model="gpt-4o-mini")
    function = {"name": "search_trains"}
    if arguments is not None:
        function["arguments"] = arguments
    _stub(
        monkeypatch,
        {
            "choices": [
                {
                    "message": {
                        "content": None,
                        "tool_calls": [{"type": "function", "function": function}],
                    }
                }
            ]
        },
    )
    turn = get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert turn.tool_calls[0].id == "call"
    assert turn.tool_calls[0].name == "search_trains"
    assert turn.tool_calls[0].arguments == {}


def test_a_follow_up_resends_tool_results_in_openai_shape(monkeypatch):
    _use(monkeypatch, "hkbu", key="hkbu-key", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    seen = _stub(
        monkeypatch,
        {"choices": [{"message": {"role": "assistant", "content": "I found these trains."}}]},
    )
    messages = [
        {"role": "user", "content": "hello"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call_search",
                    "type": "function",
                    "function": {"name": "search_trains", "arguments": "{}"},
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call_search", "content": '{"trains": []}'},
    ]
    turn = get_provider().complete(messages, _TOOLS)
    assert turn.content == "I found these trains."
    sent = seen[0]["json"]["messages"]
    assert sent[1]["tool_calls"][0]["function"]["name"] == "search_trains"
    assert "content" not in sent[1]
    assert sent[2] == {"role": "tool", "tool_call_id": "call_search", "content": '{"trains": []}'}


def test_an_http_error_does_not_include_the_response_body(monkeypatch):
    _use(monkeypatch, "hkbu", key="hkbu-secret", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    _stub(monkeypatch, {"error": "hkbu-secret leaked in the body"}, status_code=401)
    with pytest.raises(ProviderError, match="401") as caught:
        get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert "hkbu-secret" not in str(caught.value)


def test_an_unreachable_model_is_a_provider_error(monkeypatch):
    _use(monkeypatch, "openai", key="sk-test", base_url="http://openai.test/v1", model="gpt-4o-mini")
    _stub(monkeypatch, {}, error=httpx.ConnectError("down"))
    with pytest.raises(ProviderError, match="could not be reached"):
        get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)


def test_an_unreadable_body_is_a_provider_error(monkeypatch):
    _use(monkeypatch, "hkbu", key="hkbu-key", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    _stub(monkeypatch, ValueError("secret-in-body"))
    with pytest.raises(ProviderError, match="cannot read") as caught:
        get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert "secret-in-body" not in str(caught.value)


def test_a_blank_base_url_is_refused(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "hkbu")
    monkeypatch.setattr(settings, "hkbu_api_key", "hkbu-key")
    monkeypatch.setattr(settings, "hkbu_base_url", "  ")
    monkeypatch.setattr(settings, "hkbu_model", "gemini-3.8-flash")
    with pytest.raises(LLMNotConfigured, match="HKBU_BASE_URL"):
        get_provider()


def test_gpt5_mini_omits_temperature_and_keeps_the_exact_model_id(monkeypatch):
    _use(monkeypatch, "openai", key="openai-test-key", base_url="http://openai.test/v1", model="gpt-5-mini")
    seen = _stub(
        monkeypatch,
        {"choices": [{"message": {"role": "assistant", "content": "PONG"}}]},
    )
    turn = get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    posted = seen[0]["json"]
    assert turn.content == "PONG"
    assert posted["model"] == "gpt-5-mini"
    assert "temperature" not in posted
    assert posted["stream"] is False
    assert seen[0]["headers"]["Authorization"] == "Bearer openai-test-key"
    assert seen[0]["timeout"] == CHAT_COMPLETION_TIMEOUT_SECONDS


def test_the_caller_can_shorten_one_completion(monkeypatch):
    _use(monkeypatch, "openai", key="openai-test-key", base_url="http://openai.test/v1", model="gpt-5-mini")
    seen = _stub(
        monkeypatch,
        {"choices": [{"message": {"role": "assistant", "content": "PONG"}}]},
    )
    provider = get_provider()
    provider.timeout_seconds = 12
    provider.complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert seen[0]["timeout"] == 12
    assert "temperature" not in seen[0]["json"]


def test_a_temperature_rejection_is_retried_once_without_the_field(monkeypatch):
    _use(monkeypatch, "openai", key="openai-test-key", base_url="http://openai.test/v1", model="gpt-4o-mini")
    seen: list[dict] = []

    def fake_post(url, headers=None, timeout=None, **kwargs):
        if url.startswith(_LIVE_HOSTS):
            raise AssertionError(f"this test must not call a live model API: {url}")
        body = kwargs["json"]
        seen.append(body)
        if len(seen) == 1:
            denied = _Response(
                {
                    "error": {
                        "message": "Unsupported value: 'temperature' does not support 0 with this model.",
                    }
                },
                status_code=400,
            )
            denied.text = (
                "Unsupported value: 'temperature' does not support 0 with this model. "
                "Only the default (1) value is supported."
            )
            return denied
        return _Response({"choices": [{"message": {"role": "assistant", "content": "PONG"}}]})

    monkeypatch.setattr("app.chat.provider.httpx.post", fake_post)
    turn = get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert turn.content == "PONG"
    assert len(seen) == 2
    assert seen[0]["temperature"] == 0
    assert seen[0]["model"] == "gpt-4o-mini"
    assert "temperature" not in seen[1]
    assert seen[1]["model"] == "gpt-4o-mini"
    assert seen[1]["stream"] is False


def test_an_unrelated_400_is_not_retried_and_hides_the_body(monkeypatch):
    _use(monkeypatch, "hkbu", key="hkbu-key", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    seen: list[dict] = []

    def fake_post(url, headers=None, timeout=None, **kwargs):
        if url.startswith(_LIVE_HOSTS):
            raise AssertionError(url)
        seen.append(kwargs["json"])
        denied = _Response({"error": {"message": "hkbu-key invalid model"}}, status_code=400)
        denied.text = "hkbu-key invalid model"
        return denied

    monkeypatch.setattr("app.chat.provider.httpx.post", fake_post)
    with pytest.raises(ProviderError, match="400") as caught:
        get_provider().complete([{"role": "user", "content": "hello"}], _TOOLS)
    assert len(seen) == 1
    assert seen[0]["temperature"] == 0
    assert "hkbu-key" not in str(caught.value)
    assert "invalid model" not in str(caught.value)


def test_the_prompt_tools_and_page_limit_match_the_design():
    from app.chat.service import (
        CHAT_PAGE_LIMIT_SECONDS,
        CHAT_TURN_BUDGET_SECONDS,
        MIN_MODEL_SECONDS,
        SYSTEM,
        model_timeout,
        passenger_reply,
        redact_pan,
    )
    from app.chat.tools import TOOL_SPECS, run_tool

    prompt = SYSTEM.lower()
    assert "hong kong west kowloon," in prompt
    assert "hong kong west kowloon station" in prompt
    assert "xijiulong" in prompt
    assert "西九龍" in SYSTEM
    assert "confirm" in prompt
    assert "checkout" in prompt
    assert "another person's" in prompt
    assert "fare" in prompt
    assert "email" in prompt
    assert "not about raillink" in prompt
    names = {tool["function"]["name"] for tool in TOOL_SPECS}
    assert names == {
        "search_trains",
        "list_seats",
        "list_saved_passengers",
        "list_my_bookings",
        "prepare_hold",
        "prepare_checkout",
        "prepare_cancel",
    }
    assert "no admin permission" in prompt
    assert "account email" in prompt
    assert "prepare_cancel" in prompt
    assert "list_my_bookings" in prompt
    search = next(tool for tool in TOOL_SPECS if tool["function"]["name"] == "search_trains")
    assert "XiJiuLong" in search["function"]["description"]
    assert "西九龍" in search["function"]["description"]
    refused = run_tool(None, None, "capture_card", {"number": "4242424242424242"}, "en")
    assert "not available" in refused["error"].lower()
    assert "4242" not in refused["error"]
    assert run_tool(None, None, "refund_booking", {}, "en")["error"]
    assert CHAT_PAGE_LIMIT_SECONDS == 120
    assert CHAT_TURN_BUDGET_SECONDS == 100
    assert CHAT_TURN_BUDGET_SECONDS < CHAT_PAGE_LIMIT_SECONDS
    assert model_timeout(CHAT_TURN_BUDGET_SECONDS) == CHAT_COMPLETION_TIMEOUT_SECONDS == 45
    assert model_timeout(20) == 20
    assert model_timeout(MIN_MODEL_SECONDS) == MIN_MODEL_SECONDS
    assert model_timeout(MIN_MODEL_SECONDS - 0.1) is None
    boundary = passenger_reply("Please enter your card number and CVV to pay.", "en")
    assert "card number" not in boundary.lower()
    assert "cvv" not in boundary.lower()
    assert "checkout" in boundary.lower()
    assert passenger_reply("請提供信用卡號和安全碼", "zh").startswith("我不能在聊天裡收款")
    assert redact_pan("my card is 4242 4242 4242 4242 thanks") == "my card is [redacted] thanks"
    assert redact_pan("travel on 2026-10-21") == "travel on 2026-10-21"
    root = Path(__file__).resolve().parents[2]
    doc = (root / "docs/booking-chat-assistant.md").read_text().lower()
    for phrase in ("prepare_cancel", "list_my_bookings", "account email", "no admin permission", "unpaid hold"):
        assert phrase in doc
    endpoints = (root / "frontend/src/lib/api/endpoints.ts").read_text()
    web_nginx = (root / "frontend/nginx.conf").read_text()
    replica_nginx = (root / "deploy/replicas/nginx.conf").read_text()
    assert endpoints.count("timeoutMs: 120_000") == 2
    assert "proxy_read_timeout 120s;" in web_nginx
    assert "proxy_read_timeout 120s;" in replica_nginx


def test_chat_completion_tools_drop_keywords_hkbu_gemini_rejects(monkeypatch):
    """The posted tool schema is the one HKBU rejected when it still had exclusiveMinimum."""
    from pydantic import ValidationError

    from app.chat.tools import TOOL_SPECS, HoldArgs, SeatArgs

    cleaned = schema_for_model(
        {
            "title": "Example",
            "type": "object",
            "additionalProperties": False,
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "properties": {
                "schedule_id": {
                    "type": "integer",
                    "exclusiveMinimum": 0,
                    "title": "Schedule Id",
                },
                "cap": {"type": "integer", "exclusiveMaximum": 5, "const": 4},
                "note": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 32,
                    "pattern": ".*",
                    "anyOf": [{"type": "string"}],
                },
                "seats": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 5,
                    "items": {"type": "string"},
                },
            },
            "required": ["schedule_id"],
        }
    )
    encoded = json.dumps(cleaned)
    for banned in (
        "exclusiveMinimum",
        "exclusiveMaximum",
        "additionalProperties",
        "title",
        "$schema",
        "pattern",
        "anyOf",
        "const",
    ):
        assert banned not in encoded
    assert cleaned["properties"]["schedule_id"] == {"type": "integer", "minimum": 1}
    assert cleaned["properties"]["cap"] == {"type": "integer", "maximum": 4}
    assert cleaned["properties"]["note"] == {"type": "string", "minLength": 1, "maxLength": 32}
    assert cleaned["properties"]["seats"]["items"] == {"type": "string"}
    assert schema_for_model(
        {"type": "integer", "minimum": 0, "exclusiveMinimum": True}
    ) == {"type": "integer", "minimum": 1}

    with pytest.raises(ValidationError):
        SeatArgs.model_validate({"schedule_id": 0, "board_station_id": 1, "alight_station_id": 1})
    with pytest.raises(ValidationError):
        HoldArgs.model_validate(
            {
                "schedule_id": 1,
                "board_station_id": 1,
                "alight_station_id": 2,
                "seat_nos": ["01A"],
                "passenger_names": ["Ada Lovelace"],
                "fare": "0.01",
            }
        )

    for provider_name, model in (("hkbu", "gemini-3.8-flash"), ("openai", "gpt-5-mini")):
        _use(
            monkeypatch,
            provider_name,
            key=f"{provider_name}-test-key",
            base_url=f"http://{provider_name}.test/v1",
            model=model,
        )
        seen = _stub(
            monkeypatch,
            {"choices": [{"message": {"role": "assistant", "content": "ok"}}]},
        )
        turn = get_provider().complete([{"role": "user", "content": "hello"}], TOOL_SPECS)
        assert turn.content == "ok"
        posted = json.dumps(seen[0]["json"]["tools"])
        assert "exclusiveMinimum" not in posted
        assert "exclusiveMaximum" not in posted
        assert "additionalProperties" not in posted
        seats = seen[0]["json"]["tools"][1]["function"]
        hold = seen[0]["json"]["tools"][3]["function"]
        assert seats["name"] == "list_seats"
        assert hold["name"] == "prepare_hold"
        for parameters in (seats["parameters"], hold["parameters"]):
            for name in ("schedule_id", "board_station_id", "alight_station_id"):
                assert parameters["properties"][name] == {"type": "integer", "minimum": 1}
        assert seen[0]["json"]["stream"] is False
        if provider_name == "openai":
            assert "temperature" not in seen[0]["json"]
            assert seen[0]["json"]["model"] == "gpt-5-mini"
        else:
            assert seen[0]["json"]["temperature"] == 0
            assert seen[0]["json"]["model"] == "gemini-3.8-flash"


def test_a_real_tool_call_keeps_the_thought_signature_the_model_returned(monkeypatch):
    from app.chat.service import _assistant_message

    signature = "sig-from-the-model"
    extra = {"google": {"thought_signature": signature}}
    _use(monkeypatch, "hkbu", key="hkbu-test-key", base_url="http://hkbu.test/api/v1", model="gemini-3.8-flash")
    _stub(
        monkeypatch,
        {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "thought_signature": signature,
                        "tool_calls": [
                            {
                                "id": "call_search",
                                "type": "function",
                                "function": {
                                    "name": "search_trains",
                                    "arguments": '{"origin":"Hong Kong West Kowloon","destination":"Futian","date":"2026-11-17"}',
                                },
                                "thought_signature": signature,
                                "extra_content": extra,
                            }
                        ],
                    }
                }
            ]
        },
    )
    turn = get_provider().complete([{"role": "user", "content": "tomorrow to Futian"}], _TOOLS)
    assert turn.extra["thought_signature"] == signature
    assert turn.tool_calls[0].name == "search_trains"
    assert turn.tool_calls[0].extra["thought_signature"] == signature
    assert turn.tool_calls[0].extra["extra_content"] == extra
    sent = _api_message(_assistant_message(turn))
    assert sent["thought_signature"] == signature
    assert sent["tool_calls"][0]["thought_signature"] == signature
    assert sent["tool_calls"][0]["extra_content"] == extra
    assert sent["tool_calls"][0]["function"]["name"] == "search_trains"
    assert "hold_seats" not in json.dumps(sent)


def test_fake_provider_cancels_the_named_hold_and_does_not_change_email():
    provider = FakeProvider()
    first = provider.complete(
        [
            {"role": "system", "content": "The passenger is writing in English."},
            {"role": "user", "content": "I have a pending G6531 seat hold but my email is wrong."},
        ],
        [],
    )
    assert first.tool_calls == []
    reply = (first.content or "").lower()
    assert "account" in reply
    assert "email" in reply
    assert "cancel" in reply
    assert "update_email" not in reply

    asked = provider.complete(
        [
            {"role": "system", "content": "The passenger is writing in English."},
            {"role": "user", "content": "I have a pending G6531 seat hold but my email is wrong."},
            {"role": "assistant", "content": first.content},
            {"role": "user", "content": "can you help me to cancel it?"},
        ],
        [],
    )
    assert asked.tool_calls[0].name == "list_my_bookings"
    listed = {
        "bookings": [
            {
                "booking_ref": "RL-AAA111",
                "status": "reserved",
                "train_code": "G6531",
                "origin": "Hong Kong West Kowloon",
                "destination": "Futian",
            },
            {
                "booking_ref": "RL-BBB222",
                "status": "reserved",
                "train_code": "G1001",
                "origin": "Futian",
                "destination": "Humen",
            },
            {
                "booking_ref": "RL-CCC333",
                "status": "paid",
                "train_code": "G6531",
                "origin": "Hong Kong West Kowloon",
                "destination": "Futian",
            },
        ]
    }
    chosen = provider.complete(
        [
            {"role": "system", "content": "The passenger is writing in English."},
            {"role": "user", "content": "I have a pending G6531 seat hold but my email is wrong."},
            {"role": "assistant", "content": first.content},
            {"role": "user", "content": "can you help me to cancel it?"},
            {
                "role": "assistant",
                "tool_calls": [{"id": "call_1", "function": {"name": "list_my_bookings", "arguments": "{}"}}],
            },
            {"role": "tool", "tool_call_id": "call_1", "content": json.dumps(listed)},
        ],
        [],
    )
    assert chosen.tool_calls[0].name == "prepare_cancel"
    assert chosen.tool_calls[0].arguments == {"booking_ref": "RL-AAA111"}

    ambiguous = dict(listed)
    ambiguous["bookings"] = [
        *listed["bookings"],
        {
            "booking_ref": "RL-DDD444",
            "status": "reserved",
            "train_code": "G6531",
            "origin": "Hong Kong West Kowloon",
            "destination": "Futian",
        },
    ]
    unsure = provider.complete(
        [
            {"role": "user", "content": "can you help me to cancel the G6531 hold?"},
            {
                "role": "assistant",
                "tool_calls": [{"id": "call_1", "function": {"name": "list_my_bookings", "arguments": "{}"}}],
            },
            {"role": "tool", "tool_call_id": "call_1", "content": json.dumps(ambiguous)},
        ],
        [],
    )
    assert unsure.tool_calls == []
    assert "RL-AAA111" in (unsure.content or "")
    assert "RL-DDD444" in (unsure.content or "")

    direct = provider.complete(
        [{"role": "user", "content": "Cancel unpaid hold RL-ABC123"}],
        [],
    )
    assert direct.tool_calls[0].name == "prepare_cancel"
    assert direct.tool_calls[0].arguments == {"booking_ref": "RL-ABC123"}
