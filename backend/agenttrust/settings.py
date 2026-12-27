from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    mongodb_uri: SecretStr
    mongodb_db: str = Field(default="agenttrust", min_length=1)
    mongodb_server_selection_timeout_ms: int = Field(default=5_000, gt=0)
    teacher_demo_token: SecretStr | None = None
    demo_admin_token: SecretStr | None = None
    auditor_private_key: SecretStr | None = None
    auditor_public_key: str | None = None
    auditor_key_id: str | None = Field(default=None, min_length=16, max_length=16)
    agent_mode: Literal["mock", "groq"] = "mock"
    groq_api_key: SecretStr | None = None
    groq_model: str = "openai/gpt-oss-20b"
    groq_timeout_seconds: float = Field(default=30, gt=0, le=120)
    groq_max_retries: int = Field(default=2, ge=0, le=3)
