import sqlite3
import threading
from pathlib import Path

from backend.config import ensure_dirs, settings

_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS extract_cache (
    cache_key TEXT PRIMARY KEY,
    agent_type TEXT NOT NULL,
    source_path TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    format TEXT,
    json_relpath TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_hit_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    agent_type TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    input_json TEXT NOT NULL,
    summary_json TEXT,
    cache_hit INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    elapsed_ms INTEGER,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    relpath TEXT NOT NULL,
    FOREIGN KEY(job_id) REFERENCES jobs(id)
);

CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_job ON artifacts(job_id);
"""


def _migrate(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
    if "session_id" not in cols:
        conn.execute("ALTER TABLE jobs ADD COLUMN session_id TEXT NOT NULL DEFAULT ''")
    if "file_token" not in cols:
        conn.execute("ALTER TABLE jobs ADD COLUMN file_token TEXT NOT NULL DEFAULT ''")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_session ON jobs(session_id, created_at DESC)")


def get_conn() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        ensure_dirs()
        path: Path = settings.database_path
        conn = sqlite3.connect(str(path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(SCHEMA)
        _migrate(conn)
        conn.commit()
        _local.conn = conn
    return conn


def init_db() -> None:
    conn = get_conn()
    conn.executescript(SCHEMA)
    _migrate(conn)
    conn.commit()
