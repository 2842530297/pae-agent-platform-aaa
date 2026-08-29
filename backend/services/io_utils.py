from __future__ import annotations

import hashlib
import os
import shutil
import tarfile
import time
import zipfile
from pathlib import Path
from uuid import uuid4

from backend.agents.base import AgentError
from backend.config import settings


def resolve_existing_path(raw: str) -> Path:
    if not raw or not str(raw).strip():
        raise AgentError("请先上传数据包并完成识别。")
    path = Path(str(raw).strip()).expanduser()
    if not path.exists():
        raise AgentError(f"路径不存在：{path}")
    resolved = path.resolve()
    _assert_allowed(resolved)
    return resolved


def assert_session_owns_path(raw: str, session_id: str) -> None:
    """Uploads live under upload_dir/<session>/; other sessions must not read them."""
    if not raw or not str(raw).strip():
        return
    try:
        resolved = Path(str(raw).strip()).expanduser().resolve()
    except OSError:
        return
    root = settings.upload_dir.resolve()
    try:
        rel = resolved.relative_to(root)
    except ValueError:
        return
    owner = rel.parts[0] if rel.parts else ""
    if not session_id or owner != session_id:
        raise AgentError("无权访问该数据", status_code=404)


def _assert_allowed(resolved: Path) -> None:
    roots = settings.allowed_data_roots
    if not roots:
        return
    extra = [settings.upload_dir.resolve(), settings.output_dir.resolve()]
    for root in list(roots) + extra:
        try:
            resolved.relative_to(root)
            return
        except ValueError:
            continue
    raise AgentError(f"路径不在允许的数据根目录内：{resolved}")


def fingerprint_files(root: Path, candidates: list[str]) -> str:
    h = hashlib.sha256()
    h.update(str(root).encode("utf-8", errors="replace"))
    matched = 0
    for rel in candidates:
        p = root / rel if not os.path.isabs(rel) else Path(rel)
        if not p.exists() and rel.startswith("/"):
            continue
        if p.exists() and p.is_file():
            st = p.stat()
            h.update(rel.encode())
            h.update(str(st.st_mtime_ns).encode())
            h.update(str(st.st_size).encode())
            matched += 1
    if matched == 0:
        for dirpath, _, filenames in os.walk(root):
            for name in sorted(filenames)[:40]:
                p = Path(dirpath) / name
                try:
                    st = p.stat()
                except OSError:
                    continue
                h.update(str(p.relative_to(root)).encode())
                h.update(str(st.st_mtime_ns).encode())
                h.update(str(st.st_size).encode())
            break
    return h.hexdigest()[:32]


def list_dir_names(path: Path, limit: int = 30) -> list[str]:
    if not path.is_dir():
        return [path.name]
    names = []
    try:
        for item in sorted(path.iterdir(), key=lambda p: p.name.lower())[:limit]:
            suffix = "/" if item.is_dir() else ""
            names.append(item.name + suffix)
    except OSError:
        return []
    return names


def _assert_inside(dest: Path, candidate: Path) -> None:
    dest_r = dest.resolve()
    cand_r = candidate.resolve()
    try:
        cand_r.relative_to(dest_r)
    except ValueError as exc:
        raise AgentError("压缩包内路径不合法。") from exc


def _pick_unpacked_root(dest: Path) -> Path:
    entries = [p for p in dest.iterdir() if p.name not in {".", ".."}]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return dest


def extract_archive(src: Path, dest: Path) -> Path:
    dest.mkdir(parents=True, exist_ok=True)
    if zipfile.is_zipfile(src):
        with zipfile.ZipFile(src, "r") as zf:
            total = 0
            for info in zf.infolist():
                total += max(info.file_size, 0)
                if total > settings.max_unpacked_bytes:
                    raise AgentError("解压后体积超过上限，请只打包分析需要的子目录。")
                target = dest / info.filename
                _assert_inside(dest, target)
            zf.extractall(dest)
        return _pick_unpacked_root(dest)
    if tarfile.is_tarfile(src):
        with tarfile.open(src, "r:*") as tf:
            total = 0
            for member in tf.getmembers():
                total += max(member.size, 0)
                if total > settings.max_unpacked_bytes:
                    raise AgentError("解压后体积超过上限，请只打包分析需要的子目录。")
                target = dest / member.name
                _assert_inside(dest, target)
            try:
                tf.extractall(dest, filter="data")
            except TypeError:
                tf.extractall(dest)
        return _pick_unpacked_root(dest)
    raise AgentError("仅支持 zip 或 tar.gz 数据包。")


def save_upload_zip(upload_path: str, dest_parent: Path | None = None) -> Path:
    src = Path(upload_path)
    if not src.exists():
        raise AgentError("上传的压缩包不存在。")
    dest = (dest_parent or settings.upload_dir) / uuid4().hex
    return extract_archive(src, dest)


def staging_root_of(path: str | Path) -> Path | None:
    root = settings.upload_dir.resolve()
    try:
        resolved = Path(path).resolve()
        rel = resolved.relative_to(root)
    except (OSError, ValueError):
        return None
    if not rel.parts:
        return None
    if len(rel.parts) >= 2:
        return root / rel.parts[0] / rel.parts[1]
    return root / rel.parts[0]


def remove_session_uploads(session_id: str) -> None:
    if not session_id:
        return
    folder = settings.upload_dir / session_id
    if folder.exists() and folder.resolve().is_relative_to(settings.upload_dir.resolve()):
        shutil.rmtree(folder, ignore_errors=True)


def remove_staging_tree(path: str | Path) -> None:
    top = staging_root_of(path)
    if top and top.exists():
        shutil.rmtree(top, ignore_errors=True)


def cleanup_input_paths(inputs: dict) -> None:
    for key in ("data_path", "path_a", "path_b"):
        raw = inputs.get(key)
        if raw:
            remove_staging_tree(raw)


def purge_stale_uploads(ttl_seconds: int | None = None) -> int:
    ttl = settings.staging_ttl_seconds if ttl_seconds is None else ttl_seconds
    upload_dir = settings.upload_dir
    if not upload_dir.exists():
        return 0
    cutoff = time.time() - ttl
    removed = 0
    for session_dir in list(upload_dir.iterdir()):
        try:
            if session_dir.is_dir():
                for child in list(session_dir.iterdir()):
                    try:
                        mtime = child.stat().st_mtime
                    except OSError:
                        continue
                    if mtime > cutoff:
                        continue
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                    else:
                        child.unlink(missing_ok=True)
                    removed += 1
                if session_dir.exists() and not any(session_dir.iterdir()):
                    session_dir.rmdir()
            elif session_dir.stat().st_mtime <= cutoff:
                session_dir.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


def copy_if_needed(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if src.is_file():
        shutil.copy2(src, dest)
