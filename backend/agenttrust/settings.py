import hmac
from typing import Literal

from pydantic import Field, SecretStr, model_validator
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
    expose_demo_credentials: bool = False
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    auditor_private_key: SecretStr | None = None
    auditor_public_key: str | None = None
    auditor_key_id: str | None = Field(default=None, min_length=16, max_length=16)
    agent_mode: Literal["mock", "groq"] = "mock"
    groq_api_key: SecretStr | None = None
    groq_model: str = "openai/gpt-oss-20b"
    groq_timeout_seconds: float = Field(default=30, gt=0, le=120)
    groq_max_retries: int = Field(default=2, ge=0, le=3)

    @model_validator(mode="after")
    def validate_distinct_demo_tokens(self) -> "Settings":
        if (
            self.teacher_demo_token is not None
            and self.demo_admin_token is not None
            and self.teacher_demo_token.get_secret_value()
            and hmac.compare_digest(
                self.teacher_demo_token.get_secret_value(),
                self.demo_admin_token.get_secret_value(),
            )
        ):
            raise ValueError("TEACHER_DEMO_TOKEN and DEMO_ADMIN_TOKEN must be distinct.")
        return self
