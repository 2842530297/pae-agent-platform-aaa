from __future__ import annotations

import sys
from pathlib import Path

from backend.config import PROJECT_ROOT

SKILLS_ROOT = PROJECT_ROOT / "skills"
_LEGACY_CLUSTER = PROJECT_ROOT / "cluster-analysis"


def skill_dir(name: str) -> Path:
    return SKILLS_ROOT / name


def skill_scripts_dir(name: str) -> Path:
    scripts = skill_dir(name) / "scripts"
    if scripts.is_dir():
        return scripts
    refs = skill_dir(name) / "references"
    if refs.is_dir():
        return refs
    legacy = _LEGACY_CLUSTER / "scripts"
    if name == "cluster-analysis" and legacy.is_dir():
        return legacy
    return scripts


def skill_templates_dir(name: str) -> Path:
    templates = skill_dir(name) / "templates"
    if templates.is_dir():
        return templates
    refs = skill_dir(name) / "references"
    if refs.is_dir():
        return refs
    legacy = _LEGACY_CLUSTER / "templates"
    if name == "cluster-analysis" and legacy.is_dir():
        return legacy
    return templates


def ensure_skill_on_path(name: str, *extra_subdirs: str) -> None:
    dirs = [skill_scripts_dir(name)]
    for sub in extra_subdirs:
        dirs.append(skill_dir(name) / sub)
    for path in dirs:
        raw = str(path)
        if path.is_dir() and raw not in sys.path:
            sys.path.insert(0, raw)


def scripts_dir() -> Path:
    return skill_scripts_dir("cluster-analysis")


def templates_dir() -> Path:
    return skill_templates_dir("cluster-analysis")


def ensure_scripts_on_path() -> None:
    ensure_skill_on_path("cluster-analysis")
