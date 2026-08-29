from __future__ import annotations

import sys
from pathlib import Path

from backend.config import PROJECT_ROOT

_SCRIPTS = PROJECT_ROOT / "cluster-analysis" / "scripts"
_TEMPLATES = PROJECT_ROOT / "cluster-analysis" / "templates"


def scripts_dir() -> Path:
    return _SCRIPTS


def templates_dir() -> Path:
    return _TEMPLATES


def ensure_scripts_on_path() -> None:
    path = str(_SCRIPTS)
    if path not in sys.path:
        sys.path.insert(0, path)
