from __future__ import annotations

import os


def _csv_env(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


class Settings:
    cors_origins: list[str] = _csv_env(
        "CORS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000",
    )
    openai_base_url: str = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
    openai_api_key: str = os.environ.get("OPENAI_API_KEY", "")
    openai_model: str = os.environ.get("OPENAI_MODEL", "")
    # Empty = any public HTTPS (after SSRF checks). Comma hosts; support *.example.com
    web_fetch_allow_hosts: list[str] = _csv_env("WEB_FETCH_ALLOW_HOSTS", "")
    web_fetch_max_bytes: int = int(os.environ.get("WEB_FETCH_MAX_BYTES", str(512 * 1024)))
    web_fetch_timeout: float = float(os.environ.get("WEB_FETCH_TIMEOUT", "15"))


settings = Settings()
