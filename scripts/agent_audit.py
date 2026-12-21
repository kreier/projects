#!/usr/bin/env python3
"""Deterministic agentic portfolio auditor -> data/agent-queue.json."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
QUEUE_PATH = DATA / "agent-queue.json"
STALE_DAYS = 30


def parse_date(value: str | None) -> datetime | None:
    if not value:
        return None
    raw = value.strip()
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def stable_id(prefix: str, key: str) -> str:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:8]
    return f"{prefix}-{digest}"


def main() -> None:
    now = datetime.now(timezone.utc)
    now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    trigger = os.environ.get("AGENT_TRIGGER", "manual-script")

    projects_doc = json.loads((DATA / "projects.json").read_text(encoding="utf-8"))
    adrs_doc = json.loads((DATA / "adrs.json").read_text(encoding="utf-8"))
    queue_doc = json.loads(QUEUE_PATH.read_text(encoding="utf-8"))

    existing_by_id = {p["id"]: p for p in queue_doc.get("proposals", [])}
    projects = projects_doc.get("projects", [])
    known_adr_ids = {a["id"] for a in adrs_doc.get("adrs", [])}

    findings: list[dict] = []

    for p in projects:
        pid = p["id"]
        name = p["name"]
        status = p.get("status", "planning")
        health = p.get("health", "on-track")
        priority = p.get("priority", "P2")

        if status in {"completed", "archived"}:
            continue

        # 1. Stale project check
        updated_dt = parse_date(p.get("updatedAt"))
        if updated_dt is not None:
            age_days = (now - updated_dt).days
            if age_days > STALE_DAYS:
                findings.append(
                    {
                        "id": stable_id("prop-stale", pid),
                        "projectId": pid,
                        "type": "status-update",
                        "severity": "warning" if status == "active" else "info",
                        "title": f"Refresh stale project: {name}",
                        "rationale": f"Last updated {age_days} days ago (threshold: {STALE_DAYS} days). Consider posting a progress update or pausing.",
                        "suggestedAction": {
                            "kind": "update-project",
                            "projectId": pid,
                            "patch": {"status": "paused" if age_days > 60 else status},
                            "note": f"Reviewed by agent audit after {age_days} days without updates.",
                        },
                    }
                )

        # 2. Overdue milestone check
        overdue = []
        for ms in p.get("milestones", []):
            if ms.get("done"):
                continue
            due_dt = parse_date(ms.get("dueDate"))
            if due_dt is not None and due_dt < now:
                overdue.append(ms)
        if overdue:
            titles = ", ".join(m["title"] for m in overdue[:2])
            findings.append(
                {
                    "id": stable_id("prop-overdue", pid),
                    "projectId": pid,
                    "type": "milestone-risk",
                    "severity": "critical" if priority in {"P0", "P1"} else "warning",
                    "title": f"{len(overdue)} overdue milestone(s) on {name}",
                    "rationale": f"Pending past due date: {titles}. Re-baseline target dates or mark health as at-risk.",
                    "suggestedAction": {
                        "kind": "update-project",
                        "projectId": pid,
                        "patch": {"health": "at-risk"},
                        "note": f"Flagged {len(overdue)} overdue milestone(s).",
                    },
                }
            )

        # 3. Blocked project alert
        if health == "blocked" and status != "paused":
            findings.append(
                {
                    "id": stable_id("prop-blocked", pid),
                    "projectId": pid,
                    "type": "health-alert",
                    "severity": "critical",
                    "title": f"Unblock or pause {name}",
                    "rationale": "Project is marked blocked while still active/planning. Escalate the blocker or move status to paused.",
                    "suggestedAction": {
                        "kind": "update-project",
                        "projectId": pid,
                        "patch": {"status": "paused"},
                        "note": "Paused pending blocker resolution.",
                    },
                }
            )

        # 4. High-priority project without ADR
        linked_adrs = [a for a in p.get("adrIds", []) if a in known_adr_ids]
        if priority in {"P0", "P1"} and not linked_adrs:
            findings.append(
                {
                    "id": stable_id("prop-adr", pid),
                    "projectId": pid,
                    "type": "adr-needed",
                    "severity": "info",
                    "title": f"Draft architecture decision record for {name}",
                    "rationale": f"{priority} project has no linked ADR in docs/adr/. Capturing key constraints protects long-term maintainability.",
                    "suggestedAction": {
                        "kind": "draft-adr",
                        "projectId": pid,
                        "title": f"Architecture Baseline for {name}",
                    },
                }
            )

        # 5. Missing repository link
        if p.get("visibility") == "public" and not p.get("repo"):
            findings.append(
                {
                    "id": stable_id("prop-repo", pid),
                    "projectId": pid,
                    "type": "metadata-gap",
                    "severity": "info",
                    "title": f"Link source repository for {name}",
                    "rationale": "Public project has no GitHub repository slug set, so live stars/issue sync cannot run for it.",
                    "suggestedAction": {
                        "kind": "edit-project",
                        "projectId": pid,
                    },
                }
            )

    # Merge idempotently while preserving dismissed/approved decisions
    merged: list[dict] = []
    seen_ids: set[str] = set()
    for f in findings:
        fid = f["id"]
        seen_ids.add(fid)
        prev = existing_by_id.get(fid)
        if prev:
            prev["title"] = f["title"]
            prev["rationale"] = f["rationale"]
            prev["severity"] = f["severity"]
            prev["suggestedAction"] = f["suggestedAction"]
            merged.append(prev)
        else:
            f["status"] = "pending"
            f["createdAt"] = now_iso
            f["resolvedAt"] = None
            merged.append(f)

    # Preserve previously resolved proposals for audit history
    for old_id, old in existing_by_id.items():
        if old_id not in seen_ids and old.get("status") != "pending":
            merged.append(old)

    severity_rank = {"critical": 0, "warning": 1, "info": 2}
    merged.sort(key=lambda x: (0 if x.get("status") == "pending" else 1, severity_rank.get(x.get("severity", "info"), 3), x["id"]))

    runs = queue_doc.get("runs", [])
    run_entry = {
        "id": f"run-{now.strftime('%Y%m%d%H%M%S')}",
        "agent": "deterministic-auditor-v1",
        "trigger": trigger,
        "startedAt": now_iso,
        "status": "completed",
        "summary": f"Audited {len(projects)} projects and {len(known_adr_ids)} ADRs. Active findings: {len(findings)}.",
        "findingsCount": len(findings),
    }
    runs = [run_entry] + runs[:19]

    out = {
        "version": 1,
        "lastRunAt": now_iso,
        "runs": runs,
        "proposals": merged,
    }
    QUEUE_PATH.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(f"Agent audit complete: {len(findings)} active finding(s) written to {QUEUE_PATH.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
