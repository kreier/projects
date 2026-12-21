#!/usr/bin/env python3
"""Synchronize docs/adr/*.md into data/adrs.json."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ADR_DIR = ROOT / "docs" / "adr"
OUT_PATH = ROOT / "data" / "adrs.json"

TITLE_RE = re.compile(r"^#\s+ADR-(\d{4}):\s*(.+?)\s*$", re.MULTILINE)
META_RE = re.compile(r"^-\s*\*\*([^*:]+):\*\*\s*(.+?)\s*$", re.MULTILINE)


def parse_adr(path: Path) -> dict | None:
    if path.name == "template.md" or not re.match(r"^\d{4}-.*\.md$", path.name):
        return None
    content = path.read_text(encoding="utf-8")
    title_match = TITLE_RE.search(content)
    if title_match:
        adr_id, title = title_match.group(1), title_match.group(2).strip()
    else:
        adr_id = path.name[:4]
        title = path.stem[5:].replace("-", " ").title()

    meta: dict[str, str] = {}
    for key, value in META_RE.findall(content):
        meta[key.strip().lower()] = value.strip()

    status = meta.get("status", "proposed").lower()
    if status not in {"proposed", "accepted", "deprecated", "superseded", "rejected"}:
        status = "proposed"

    projects_raw = meta.get("projects", "")
    projects = [
        p.strip()
        for p in projects_raw.split(",")
        if p.strip() and p.strip().lower() not in {"none", "n/a", "-"}
    ]

    supersedes_raw = meta.get("supersedes", "")
    supersedes = None if supersedes_raw.lower() in {"", "none", "n/a", "-"} else supersedes_raw

    return {
        "id": adr_id,
        "slug": path.stem,
        "path": f"docs/adr/{path.name}",
        "title": title,
        "status": status,
        "date": meta.get("date", ""),
        "deciders": meta.get("deciders", "kreier"),
        "projects": projects,
        "supersedes": supersedes,
        "content": content.strip() + "\n",
    }


def main() -> None:
    adrs = []
    for path in sorted(ADR_DIR.glob("*.md")):
        parsed = parse_adr(path)
        if parsed is not None:
            adrs.append(parsed)

    adrs.sort(key=lambda item: item["id"], reverse=True)
    counts = {
        "total": len(adrs),
        "accepted": sum(1 for a in adrs if a["status"] == "accepted"),
        "proposed": sum(1 for a in adrs if a["status"] == "proposed"),
        "deprecated": sum(1 for a in adrs if a["status"] == "deprecated"),
        "superseded": sum(1 for a in adrs if a["status"] == "superseded"),
        "rejected": sum(1 for a in adrs if a["status"] == "rejected"),
    }

    payload = {
        "version": 1,
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "counts": counts,
        "adrs": adrs,
    }
    OUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"Synced {len(adrs)} ADRs to {OUT_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
