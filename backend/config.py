from __future__ import annotations

import os


class Settings:
    cors_origins: list[str] = [
        x.strip()
        for x in os.environ.get("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
        if x.strip()
    ]
    openai_base_url: str = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
    openai_api_key: str = os.environ.get("OPENAI_API_KEY", "")
    openai_model: str = os.environ.get("OPENAI_MODEL", "")


settings = Settings()
