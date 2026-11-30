from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.refunds import parse_refund_tiers

ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(ROOT / ".env", Path(__file__).resolve().parents[1] / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "mysql+pymysql://railway:railway@127.0.0.1:3306/railway"
    # Each API process has its own pool. Two replicas means two pools, and
    # MySQL's max_connections has to cover both, plus a shell and the tests.
    db_pool_size: int = 5
    db_max_overflow: int = 10
    jwt_secret: str = "dev-secret-change-me"
    jwt_expire_minutes: int = 60 * 24
    cors_origins: str = "http://localhost:5173"
    hold_minutes: int = Field(default=10, gt=0, le=1440)
    # 32-byte Ed25519 seed, base64. Empty means the key is derived from jwt_secret.
    ticket_signing_key: str = ""
    # Stripe sandbox only. A live secret key is rejected.
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    # Empty talks to Stripe's own API. Tests can point this at a local stub.
    stripe_api_base: str = ""
    public_app_url: str = "http://localhost:5173"
    # Empty SMTP_HOST skips sending. 587 is the submission port.
    # STARTTLS stays off until SMTP_STARTTLS is set.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from: str = "RailLink <noreply@raillink.local>"
    smtp_starttls: bool = False
    smtp_use_ssl: bool = False
    # Hours before departure, then the percent refunded. First match wins.
    refund_tiers: str = "48:100,24:80,2:50,0:20"
    # Empty uses the machine's hostname. Set this when several replicas sit
    # behind one address, so /health shows which process answered.
    instance_name: str = ""
    redis_url: str = "redis://127.0.0.1:6379/0"
    # Short answers for train search. Turn off to always read MySQL.
    search_cache_enabled: bool = True
    search_cache_ttl_seconds: int = Field(default=15, gt=0, le=300)
    # Flash-sale path. Off means POST /bookings still books in the request.
    async_booking_enabled: bool = False
    # Cap on people choosing seats at the same time. Off means no queue.
    waiting_room_enabled: bool = False
    waiting_room_max_active: int = Field(default=50, gt=0, le=100000)
    waiting_room_admit_seconds: int = Field(default=180, gt=0, le=3600)
    # Redis down: True lets people book anyway (the room fails open).
    # False answers 503, so a flash sale cannot skip the cap while Redis is blind.
    waiting_room_fail_open: bool = True
    # A worker that dies mid-job is given this long before another claims it.
    booking_claim_idle_ms: int = Field(default=15000, gt=0, le=600000)
    # Empty skips the booking-worker check. The worker stores a unix time here.
    worker_heartbeat_key: str = ""
    worker_heartbeat_max_age_seconds: int = Field(default=30, gt=0, le=86400)
    # "hkbu" calls HKBU GenAI at HKBU_BASE_URL. "openai" calls OPENAI_BASE_URL,
    # which defaults to api.openai.com and can point at another compatible server.
    # Each provider has its own key and deployment id. The browser never sees them.
    # A blank, fake, or unknown value is rejected. Chat does not book without a model.
    llm_provider: str = "hkbu"
    openai_base_url: str = "https://api.openai.com/v1"
    openai_api_key: str = ""
    # Exact OpenAI chat id. gpt-5, gpt-5-mini, and gpt-5-nano reject temperature,
    # so the client omits that field for those ids. The value is sent as written.
    openai_model: str = "gpt-5-mini"
    hkbu_base_url: str = "https://genai.hkbu.edu.hk/api/v1"
    hkbu_api_key: str = ""
    # Exact id from GET /api/v1/models. gemini-3.8-flash accepts tool calls.
    hkbu_model: str = "gemini-3.8-flash"

    @field_validator("refund_tiers")
    @classmethod
    def refund_tiers_are_readable(cls, value: str) -> str:
        parse_refund_tiers(value)
        return value


settings = Settings()
