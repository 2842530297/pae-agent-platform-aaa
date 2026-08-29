from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class RunRequest(BaseModel):
    mode: str = "single"
    inputs: dict[str, Any] = Field(default_factory=dict)
    force_refresh: bool = False


class DetectRequest(BaseModel):
    mode: str = "single"
    inputs: dict[str, Any] = Field(default_factory=dict)


class PathRequest(BaseModel):
    data_path: str | None = None
    path_a: str | None = None
    path_b: str | None = None
    force_refresh: bool = False
