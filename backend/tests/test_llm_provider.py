"""Provider selection and OpenAI-shaped tool_calls parsing.

These tests never call HKBU or OpenAI. httpx.post is replaced, and any URL
on those hosts is refused.
"""

import json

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
    get_provider,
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
    assert fresh.openai_model == "gpt-4o-mini"
    assert fresh.hkbu_base_url == "https://genai.hkbu.edu.hk/api/v1"
    assert fresh.hkbu_api_key == ""
    assert fresh.hkbu_model == "gemini-3.8-flash"
    assert Settings.model_fields["hkbu_model"].default == "gemini-3.8-flash"
    assert Settings.model_fields["openai_model"].default == "gpt-4o-mini"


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
    assert fresh.openai_model == "gpt-4o-mini"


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
