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
    jwt_secret: str = "dev-secret-change-me"
    jwt_expire_minutes: int = 60 * 24
    cors_origins: str = "http://localhost:5173"
    hold_minutes: int = Field(default=10, gt=0, le=1440)
    # 32-byte Ed25519 seed, base64. Empty means the key is derived from jwt_secret.
    ticket_signing_key: str = ""
    # Stripe sandbox only. A live secret key is rejected.
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    public_app_url: str = "http://localhost:5173"
    # Mailpit in development: SMTP 1025, web UI 8025. Empty host skips sending.
    smtp_host: str = ""
    smtp_port: int = 1025
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from: str = "RailLink <noreply@raillink.local>"
    smtp_starttls: bool = False
    smtp_use_ssl: bool = False
    # Hours before departure, then the percent refunded. First match wins.
    refund_tiers: str = "48:100,24:80,2:50,0:20"

    @field_validator("refund_tiers")
    @classmethod
    def refund_tiers_are_readable(cls, value: str) -> str:
        parse_refund_tiers(value)
        return value


settings = Settings()
