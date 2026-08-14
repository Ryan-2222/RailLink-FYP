from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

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


settings = Settings()
