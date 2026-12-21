#!/usr/bin/env python3
"""Validate repository JSON data files, ADRs, and cross-references."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ADR_DIR = ROOT / "docs" / "adr"

VALID_STATUS = {"planning", "active", "paused", "completed", "archived"}
VALID_HEALTH = {"on-track", "at-risk", "blocked"}
VALID_PRIORITY = {"P0", "P1", "P2", "P3"}
VALID_ADR_STATUS = {"proposed", "accepted", "deprecated", "superseded", "rejected"}
ID_RE = re.compile(r"^[a-z0-9-]+$")


def check(cond: bool, msg: str, errors: list[str]) -> None:
    if not cond:
        errors.append(msg)


def main() -> int:
    errors: list[str] = []

    required_files = [
        DATA / "projects.json",
        DATA / "updates.json",
        DATA / "adrs.json",
        DATA / "metrics.json",
        DATA / "agent-queue.json",
        DATA / "auth-config.json",
    ]
    for path in required_files:
        check(path.exists(), f"Missing required file: {path.relative_to(ROOT)}", errors)
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1

    projects_doc = json.loads((DATA / "projects.json").read_text(encoding="utf-8"))
    updates_doc = json.loads((DATA / "updates.json").read_text(encoding="utf-8"))
    adrs_doc = json.loads((DATA / "adrs.json").read_text(encoding="utf-8"))
    metrics_doc = json.loads((DATA / "metrics.json").read_text(encoding="utf-8"))
    auth_doc = json.loads((DATA / "auth-config.json").read_text(encoding="utf-8"))

    # Safety check: never allow raw secrets/PAT patterns inside data/
    secret_patterns = [
        re.compile(r"ghp_[A-Za-z0-9]{20,}"),
        re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
        re.compile(r"sk-[A-Za-z0-9]{20,}"),
        re.compile(r"AIza[0-9A-Za-z\-_]{20,}"),
    ]
    for path in DATA.glob("*.json"):
        raw = path.read_text(encoding="utf-8")
        for pat in secret_patterns:
            check(not pat.search(raw), f"Potential secret detected in {path.relative_to(ROOT)}", errors)

    # Validate projects
    projects = projects_doc.get("projects", [])
    check(isinstance(projects, list), "projects.json: 'projects' must be a list", errors)
    seen_pids: set[str] = set()
    for p in projects:
        pid = p.get("id", "")
        check(bool(ID_RE.match(pid)), f"Invalid project id: '{pid}'", errors)
        check(pid not in seen_pids, f"Duplicate project id: '{pid}'", errors)
        seen_pids.add(pid)
        check(p.get("status") in VALID_STATUS, f"Invalid status on {pid}: {p.get('status')}", errors)
        check(p.get("health") in VALID_HEALTH, f"Invalid health on {pid}: {p.get('health')}", errors)
        check(p.get("priority") in VALID_PRIORITY, f"Invalid priority on {pid}: {p.get('priority')}", errors)
        prog = p.get("progress")
        check(isinstance(prog, int) and 0 <= prog <= 100, f"Invalid progress on {pid}: {prog}", errors)

    # Validate ADRs
    adr_files = sorted(f for f in ADR_DIR.glob("*.md") if f.name != "template.md")
    seen_adr_ids: set[str] = set()
    for adr in adrs_doc.get("adrs", []):
        aid = adr.get("id", "")
        check(bool(re.match(r"^\d{4}$", aid)), f"Invalid ADR id: '{aid}'", errors)
        check(aid not in seen_adr_ids, f"Duplicate ADR id: '{aid}'", errors)
        seen_adr_ids.add(aid)
        check(adr.get("status") in VALID_ADR_STATUS, f"Invalid ADR status on {aid}: {adr.get('status')}", errors)
        check((ROOT / adr.get("path", "")).exists(), f"ADR file missing: {adr.get('path')}", errors)

    check(
        len(adr_files) == len(adrs_doc.get("adrs", [])),
        f"ADR index out of sync: {len(adr_files)} markdown files vs {len(adrs_doc.get('adrs', []))} indexed",
        errors,
    )

    # Validate updates reference valid projects (or portfolio)
    for u in updates_doc.get("updates", []):
        pid = u.get("projectId")
        check(
            pid in seen_pids or pid in {"portfolio", None},
            f"Update {u.get('id')} references unknown project '{pid}'",
            errors,
        )

    # Validate project ADR references
    for p in projects:
        for aid in p.get("adrIds", []):
            check(aid in seen_adr_ids, f"Project {p['id']} links missing ADR '{aid}'", errors)

    # Validate metrics count matches projects
    check(
        metrics_doc.get("totals", {}).get("projects") == len(projects),
        "metrics.json project count is stale; run scripts/compute_metrics.py",
        errors,
    )

    # Validate auth-config has no plaintext password field
    auth_keys = set(auth_doc.get("auth", {}).keys())
    forbidden = {"password", "passcode", "token", "secret", "pat", "apiKey"}
    check(not (auth_keys & forbidden), f"Forbidden plaintext key in auth-config.json: {auth_keys & forbidden}", errors)

    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1

    print(
        f"Validation OK: {len(projects)} projects, {len(seen_adr_ids)} ADRs, "
        f"{len(updates_doc.get('updates', []))} updates."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
