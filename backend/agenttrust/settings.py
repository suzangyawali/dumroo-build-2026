from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    mongodb_uri: SecretStr
    mongodb_db: str = Field(default="agenttrust", min_length=1)
    mongodb_server_selection_timeout_ms: int = Field(default=5_000, gt=0)
