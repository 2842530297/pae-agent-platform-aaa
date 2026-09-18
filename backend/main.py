from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.chat import router as chat_router
from backend.config import settings
from backend.feedback import router as feedback_router
from backend.stats import router as stats_router
from backend.web_fetch import router as web_fetch_router

app = FastAPI(title="AI可视化负载分析平台", version="0.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(chat_router, prefix="/api/v1")
app.include_router(stats_router, prefix="/api/v1")
app.include_router(feedback_router, prefix="/api/v1")
app.include_router(web_fetch_router, prefix="/api/v1")


@app.get("/api/v1/health")
def health():
    return {"ok": True, "service": "pae-backend"}
