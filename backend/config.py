import os
from pathlib import Path

PROJECT_ROOT = Path(os.environ.get("PAE_ROOT", Path(__file__).resolve().parent.parent))


def _split_roots(raw: str) -> list[Path]:
    items = []
    for part in raw.split(os.pathsep):
        part = part.strip()
        if part:
            items.append(Path(part).resolve())
    return items


class Settings:
    database_path: Path = Path(os.environ.get("DATABASE_PATH", PROJECT_ROOT / "data" / "pae.db"))
    output_dir: Path = Path(os.environ.get("OUTPUT_DIR", PROJECT_ROOT / "outputs"))
    upload_dir: Path = Path(os.environ.get("UPLOAD_DIR", PROJECT_ROOT / "data" / "uploads"))
    max_upload_bytes: int = int(os.environ.get("MAX_UPLOAD_BYTES", str(2 * 1024 * 1024 * 1024)))
    max_unpacked_bytes: int = int(os.environ.get("MAX_UNPACKED_BYTES", str(8 * 1024 * 1024 * 1024)))
    staging_ttl_seconds: int = int(os.environ.get("STAGING_TTL_SECONDS", "7200"))
    job_ttl_seconds: int = int(os.environ.get("JOB_TTL_SECONDS", "7200"))
    allowed_data_roots: list[Path] = _split_roots(os.environ.get("ALLOWED_DATA_ROOTS", ""))
    cors_origins: list[str] = [
        x.strip()
        for x in os.environ.get("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
        if x.strip()
    ]
    public_api_url: str = os.environ.get("PUBLIC_API_URL", "http://localhost:8000").rstrip("/")
    openai_base_url: str = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
    openai_api_key: str = os.environ.get("OPENAI_API_KEY", "")
    openai_model: str = os.environ.get("OPENAI_MODEL", "")


settings = Settings()


def ensure_dirs() -> None:
    settings.database_path.parent.mkdir(parents=True, exist_ok=True)
    settings.output_dir.mkdir(parents=True, exist_ok=True)
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    (settings.output_dir / "cache").mkdir(parents=True, exist_ok=True)
    (settings.output_dir / "jobs").mkdir(parents=True, exist_ok=True)
