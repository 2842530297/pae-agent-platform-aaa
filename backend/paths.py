"""运行时落盘目录。门户和本机都写到 /opt/atomgit。"""
from __future__ import annotations

import os
from pathlib import Path

def data_dir() -> Path:
    raw = (os.environ.get("PAE_DATA_DIR") or "/opt/atomgit").strip()
    return Path(raw)
