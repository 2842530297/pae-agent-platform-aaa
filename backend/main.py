from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.config import ensure_dirs, settings
from backend.db import init_db
from backend.routers import agents, card, cluster, compare, dump, files, ibmc, jobs, profiling_chat, uploads
from backend.services.cache import clear_extract_cache, purge_expired_jobs
from backend.services.io_utils import purge_stale_uploads

app = FastAPI(title="昇启AI agent平台", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(agents.router, prefix="/api/v1")
app.include_router(cluster.router, prefix="/api/v1")
app.include_router(card.router, prefix="/api/v1")
app.include_router(compare.router, prefix="/api/v1")
app.include_router(dump.router, prefix="/api/v1")
app.include_router(ibmc.router, prefix="/api/v1")
app.include_router(jobs.router, prefix="/api/v1")
app.include_router(files.router, prefix="/api/v1")
app.include_router(uploads.router, prefix="/api/v1")
app.include_router(profiling_chat.router, prefix="/api/v1")


@app.on_event("startup")
def on_startup():
    ensure_dirs()
    init_db()
    purge_stale_uploads()
    clear_extract_cache()
    purge_expired_jobs()


@app.get("/api/v1/health")
def health():
    return {"ok": True, "service": "pae-backend"}
