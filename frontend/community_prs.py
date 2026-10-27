"""按模型或特性从社区日报快照里取出最近的 PR。

特性正则读 community-daily/features.js，和特性介绍页用同一份目录。
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

_FRONT = Path(__file__).resolve().parent
_FEATURES_JS = _FRONT / "community-daily" / "features.js"
_FEATURE_CALL = re.compile(
    r'feature\(\s*"([^"]+)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"(?:\\.|[^"\\])*"\s*,\s*.+?\s*,\s*/((?:\\.|[^/])*)/([a-z]*)',
)


class FeatureCatalogError(RuntimeError):
    pass


class Feature:
    def __init__(self, feature_id: str, title: str, english: str, pattern: re.Pattern[str]) -> None:
        self.id = feature_id
        self.title = title
        self.english = english
        self.pattern = pattern

    def public(self) -> dict[str, str]:
        return {"id": self.id, "title": self.title, "english": self.english}


def load_features(path: Path | None = None) -> list[Feature]:
    src = (path or _FEATURES_JS).read_text(encoding="utf-8")
    calls = len(re.findall(r'feature\(\s*"', src))
    found = _FEATURE_CALL.findall(src)
    if calls == 0 or len(found) != calls:
        raise FeatureCatalogError(f"parsed {len(found)} of {calls} feature() calls")
    out: list[Feature] = []
    seen: set[str] = set()
    for feature_id, title, english, pattern, flags in found:
        if feature_id in seen:
            raise FeatureCatalogError(f"duplicate feature id {feature_id}")
        seen.add(feature_id)
        py_flags = re.IGNORECASE if "i" in flags else 0
        body = pattern.replace(r"\/", "/")
        try:
            compiled = re.compile(body, py_flags)
        except re.error as exc:
            raise FeatureCatalogError(f"{feature_id}: {exc}") from exc
        out.append(Feature(feature_id, title, english, compiled))
    return out


def _day_shift(day: str, delta: int) -> str:
    year, month, date = (int(part) for part in day.split("-"))
    return (datetime(year, month, date) + timedelta(days=delta)).date().isoformat()


def _today(state: dict) -> str:
    today = state.get("today") if isinstance(state.get("today"), dict) else {}
    day = today.get("day") if isinstance(today, dict) else ""
    if isinstance(day, str) and len(day) >= 10:
        return day[:10]
    stamp = state.get("generatedAt")
    if isinstance(stamp, str) and len(stamp) >= 10:
        return stamp[:10]
    return ""


def _merged(item: dict) -> bool:
    return bool(item.get("mergedAt") or item.get("progressAction") == "merged")


_CATEGORY_NAME = {
    "bugfix": "修复",
    "feature": "功能",
    "performance": "性能",
    "other": "其他",
}
_CATEGORY_ALIAS = {
    "bugfix": "bugfix",
    "bug": "bugfix",
    "修复": "bugfix",
    "feature": "feature",
    "功能": "feature",
    "performance": "performance",
    "perf": "performance",
    "性能": "performance",
    "other": "other",
    "其他": "other",
}


def _labels(item: dict) -> list[str]:
    raw = item.get("labels")
    if not isinstance(raw, list):
        return []
    return [str(label) for label in raw if isinstance(label, str) and label.strip()]


def pr_category(title: str, title_zh: str, labels: list[str]) -> str:
    """与社区日报模型页同一顺序：文档和提问归入其他，性能先于功能。"""
    text = f"{title} {title_zh} {' '.join(labels)}"
    if re.search(r"【文档】|\[doc\]|documentation", text, re.IGNORECASE):
        return "other"
    if re.search(r"【缺陷】|\[bug|bugfix|\bbug\b", text, re.IGNORECASE):
        return "bugfix"
    if re.search(r"提问|咨询|\bquestion\b", text, re.IGNORECASE):
        return "other"
    if re.search(r"性能|perf|optim|吞吐", text, re.IGNORECASE):
        return "performance"
    if re.search(r"功能|feat|feature|enhancement|\brfc\b", text, re.IGNORECASE):
        return "feature"
    return "other"


def _collect(state: dict) -> list[dict[str, Any]]:
    history = state.get("history") if isinstance(state.get("history"), dict) else {}
    groups = history.get("groups") if isinstance(history.get("groups"), list) else []
    rows: dict[int, dict[str, Any]] = {}
    for group in groups:
        if not isinstance(group, dict):
            continue
        gid = str(group.get("id") or "")
        gname = str(group.get("name") or "")
        family = str(group.get("family") or "")
        days = group.get("days") if isinstance(group.get("days"), list) else []
        for bucket in days:
            if not isinstance(bucket, dict):
                continue
            day = str(bucket.get("day") or "")
            items = bucket.get("items") if isinstance(bucket.get("items"), list) else []
            for item in items:
                if not isinstance(item, dict) or item.get("kind") != "pr":
                    continue
                try:
                    number = int(item.get("number"))
                except (TypeError, ValueError):
                    continue
                row = rows.get(number)
                if row is None:
                    row = {
                        "number": number,
                        "title": str(item.get("title") or ""),
                        "titleZh": str(item.get("titleZh") or ""),
                        "url": str(item.get("url") or ""),
                        "day": day,
                        "merged": _merged(item),
                        "labels": _labels(item),
                        "models": [],
                        "families": [],
                        "_groups": set(),
                    }
                    rows[number] = row
                elif day and (not row["day"] or day > row["day"]):
                    row["day"] = day
                    row["merged"] = row["merged"] or _merged(item)
                else:
                    row["merged"] = row["merged"] or _merged(item)
                row["_groups"].add(gid)
                if gid != "platform" and gname and gname not in row["models"]:
                    row["models"].append(gname)
                if gid != "platform" and family and family != "平台与通用" and family not in row["families"]:
                    row["families"].append(family)
    return list(rows.values())


def _groups(state: dict) -> list[dict]:
    history = state.get("history") if isinstance(state.get("history"), dict) else {}
    groups = history.get("groups") if isinstance(history.get("groups"), list) else []
    return [g for g in groups if isinstance(g, dict) and str(g.get("id") or "") != "platform"]


def _norm_name(text: str) -> str:
    return "".join(ch for ch in text.casefold() if ch.isalnum())


def _group_keys(group: dict) -> list[str]:
    keys = []
    for raw in (group.get("id"), group.get("name")):
        key = _norm_name(str(raw or ""))
        if key and key not in keys:
            keys.append(key)
    return keys


def _match_model(groups: list[dict], query: str) -> tuple[dict | None, list[dict]]:
    q = _norm_name(query)
    if not q:
        return None, []
    exact = [g for g in groups if q in _group_keys(g)]
    if len(exact) == 1:
        return exact[0], []
    if len(exact) > 1:
        return None, exact
    longer = []
    for group in groups:
        best = max((len(key) for key in _group_keys(group) if q.startswith(key)), default=0)
        if best:
            longer.append((best, group))
    if longer:
        top = max(score for score, _group in longer)
        chosen = [group for score, group in longer if score == top]
        if len(chosen) == 1:
            return chosen[0], []
        return None, chosen
    broader = [
        group for group in groups
        if any(key.startswith(q) for key in _group_keys(group))
    ]
    if len(broader) == 1:
        return broader[0], []
    return None, broader


def _match_feature(features: list[Feature], query: str) -> tuple[Feature | None, list[Feature]]:
    q = query.casefold().strip()
    exact = [f for f in features if q in (f.id.casefold(), f.title.casefold(), f.english.casefold())]
    chosen = exact or [
        f for f in features
        if q in f.id.casefold() or q in f.title.casefold() or q in f.english.casefold()
    ]
    if len(chosen) == 1:
        return chosen[0], []
    return None, chosen


def _public_group(group: dict) -> dict[str, str]:
    return {
        "id": str(group.get("id") or ""),
        "name": str(group.get("name") or ""),
        "family": str(group.get("family") or ""),
    }


def _hit_features(row: dict, catalog: list[Feature]) -> list[dict[str, str]]:
    text = f"{row['title']} {row['titleZh']}"
    return [
        {"id": feat.id, "title": feat.title}
        for feat in catalog
        if feat.pattern.search(text)
    ]


def _public_pr(row: dict, catalog: list[Feature]) -> dict[str, Any]:
    category = pr_category(row["title"], row["titleZh"], row.get("labels") or [])
    return {
        "number": row["number"],
        "title": row["title"],
        "titleZh": row["titleZh"],
        "url": row["url"],
        "day": row["day"],
        "merged": bool(row["merged"]),
        "category": category,
        "categoryName": _CATEGORY_NAME[category],
        "features": _hit_features(row, catalog),
        "models": list(row["models"]),
        "families": list(row["families"]),
    }


def query_prs(
    state: dict,
    *,
    model: str = "",
    feature: str = "",
    category: str = "",
    days: int = 30,
    limit: int = 10,
    features: list[Feature] | None = None,
) -> tuple[int, dict]:
    model_q = model.strip()
    feature_q = feature.strip()
    category_q = category.strip()
    if not model_q and not feature_q and not category_q:
        return 400, {"error": "model or feature is required"}
    days_n = days if 1 <= days <= 30 else (30 if days > 30 else 1)
    limit_n = limit if 1 <= limit <= 20 else (20 if limit > 20 else 1)
    catalog = features if features is not None else load_features()
    today = _today(state)
    start = _day_shift(today, -(days_n - 1)) if today else ""
    rows = _collect(state)
    if start and today:
        rows = [row for row in rows if row["day"] and start <= row["day"] <= today]
    matched_model = None
    matched_feature = None
    note = ""
    # 功能 / 性能 / 修复 / 其他是模型页上的词条，不是特性目录。
    if feature_q and not category_q and feature_q.casefold() in _CATEGORY_ALIAS:
        category_q = feature_q
        feature_q = ""
    matched_category = _CATEGORY_ALIAS.get(category_q.casefold(), "") if category_q else ""
    if category_q and not matched_category:
        note = "没有这个分类。模型页上的词条是修复、功能、性能、其他。"
    candidates: list[dict] = []
    ambiguous = False
    if model_q:
        group, many = _match_model(_groups(state), model_q)
        if many:
            ambiguous = True
            candidates = [_public_group(g) for g in many]
        elif group is None:
            rows = []
        else:
            matched_model = _public_group(group)
            gid = matched_model["id"]
            rows = [row for row in rows if gid in row["_groups"]]
    if feature_q and not ambiguous:
        feat, many = _match_feature(catalog, feature_q)
        if feat is None and many:
            ambiguous = True
            candidates = [item.public() for item in many]
            rows = []
        elif feat is None:
            note = "没有这个特性。功能、性能、修复是模型页上的分类，请用 category。"
            if matched_model is None:
                rows = []
        else:
            matched_feature = feat.public()
            rows = [
                row for row in rows
                if feat.pattern.search(f"{row['title']} {row['titleZh']}")
            ]
    scoped_rows = list(rows)
    if matched_category and not ambiguous:
        rows = [
            row for row in rows
            if pr_category(row["title"], row["titleZh"], row.get("labels") or []) == matched_category
        ]
    rows.sort(key=lambda row: (row["day"], row["number"]), reverse=True)
    if ambiguous:
        rows = []
    body = {
        "generatedAt": state.get("generatedAt"),
        "window": {"start": start, "end": today, "days": days_n},
        "matched": {
            "model": matched_model,
            "feature": matched_feature,
            "category": matched_category or None,
        },
        "ambiguous": ambiguous,
        "candidates": candidates,
        "items": [_public_pr(row, catalog) for row in rows[:limit_n]],
    }
    # 性能栏只认标题里的性能词。同期命中特性目录的 PR 另附，分类仍按页面词条。
    if matched_category == "performance" and matched_feature is None and not ambiguous:
        related = [
            row for row in scoped_rows
            if pr_category(row["title"], row["titleZh"], row.get("labels") or []) != "performance"
            and _hit_features(row, catalog)
        ]
        related.sort(key=lambda row: (row["day"], row["number"]), reverse=True)
        body["relatedFeatures"] = [_public_pr(row, catalog) for row in related[:limit_n]]
    if note:
        body["note"] = note
    return 200, body


def loads_state(body: bytes) -> dict:
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError("snapshot is not an object")
    return data
