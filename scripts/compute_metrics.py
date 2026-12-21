#!/usr/bin/env python3
"""Compute deterministic portfolio statistics into data/metrics.json.

Must stay aligned with js/metrics.js (see ADR-0005).
"""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

STALE_DAYS = 30
DUE_SOON_DAYS = 14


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


def main() -> None:
    projects_doc = json.loads((DATA / "projects.json").read_text(encoding="utf-8"))
    updates_doc = json.loads((DATA / "updates.json").read_text(encoding="utf-8"))
    adrs_doc = json.loads((DATA / "adrs.json").read_text(encoding="utf-8"))
    queue_doc = json.loads((DATA / "agent-queue.json").read_text(encoding="utf-8"))

    now = datetime.now(timezone.utc)
    projects = projects_doc.get("projects", [])
    updates = updates_doc.get("updates", [])
    adrs = adrs_doc.get("adrs", [])
    proposals = queue_doc.get("proposals", [])

    by_status = Counter({s: 0 for s in ["planning", "active", "paused", "completed", "archived"]})
    by_health = Counter({h: 0 for h in ["on-track", "at-risk", "blocked"]})
    by_priority = Counter({p: 0 for p in ["P0", "P1", "P2", "P3"]})
    by_category: Counter[str] = Counter()
    tags_counter: Counter[str] = Counter()

    total_milestones = 0
    done_milestones = 0
    overdue_milestones = 0
    due_soon_milestones = 0
    stale_projects = 0
    total_stars = 0
    total_open_issues = 0
    total_weekly_hours = 0.0
    public_count = 0
    internal_count = 0
    progress_sum = 0
    active_progress_sum = 0
    active_progress_count = 0

    for p in projects:
        status = p.get("status", "planning")
        health = p.get("health", "on-track")
        priority = p.get("priority", "P2")
        by_status[status] += 1
        by_health[health] += 1
        by_priority[priority] += 1
        by_category[p.get("category", "General")] += 1

        if p.get("visibility", "public") == "public":
            public_count += 1
        else:
            internal_count += 1

        prog = int(p.get("progress", 0))
        progress_sum += prog
        if status in {"active", "planning", "paused"}:
            active_progress_sum += prog
            active_progress_count += 1

        for tag in p.get("tags", []):
            tags_counter[str(tag).lower()] += 1

        metrics = p.get("metrics") or {}
        total_stars += int(metrics.get("stars", 0))
        total_open_issues += int(metrics.get("openIssues", 0))
        total_weekly_hours += float(metrics.get("weeklyHours", 0))

        updated_dt = parse_date(p.get("updatedAt"))
        if status in {"active", "paused", "planning"} and updated_dt is not None:
            if (now - updated_dt).days > STALE_DAYS:
                stale_projects += 1

        for ms in p.get("milestones", []):
            total_milestones += 1
            if ms.get("done"):
                done_milestones += 1
            else:
                due_dt = parse_date(ms.get("dueDate"))
                if due_dt is not None and status not in {"completed", "archived"}:
                    delta_days = (due_dt - now).days
                    if delta_days < 0:
                        overdue_milestones += 1
                    elif delta_days <= DUE_SOON_DAYS:
                        due_soon_milestones += 1

    total = len(projects)
    avg_progress = round(progress_sum / total) if total else 0
    active_avg_progress = (
        round(active_progress_sum / active_progress_count) if active_progress_count else 0
    )
    completion_rate = round((by_status["completed"] / total) * 100) if total else 0
    milestone_rate = round((done_milestones / total_milestones) * 100) if total_milestones else 0

    # Composite health score (0-100) aligned with js/metrics.js
    if total == 0:
        health_score = 100
    else:
        raw_score = 100
        raw_score -= by_health["at-risk"] * 8
        raw_score -= by_health["blocked"] * 15
        raw_score -= overdue_milestones * 5
        raw_score -= stale_projects * 4
        raw_score += round((milestone_rate - 50) * 0.2)
        health_score = max(0, min(100, raw_score))

    adr_by_status = Counter({s: 0 for s in ["accepted", "proposed", "deprecated", "superseded", "rejected"]})
    for adr in adrs:
        adr_by_status[adr.get("status", "proposed")] += 1

    updates_last_30 = 0
    for u in updates:
        u_dt = parse_date(u.get("timestamp"))
        if u_dt is not None and (now - u_dt).days <= 30:
            updates_last_30 += 1

    pending_proposals = sum(1 for prop in proposals if prop.get("status") == "pending")
    critical_proposals = sum(
        1 for prop in proposals if prop.get("status") == "pending" and prop.get("severity") == "critical"
    )

    out = {
        "version": 1,
        "generatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totals": {
            "projects": total,
            "public": public_count,
            "internal": internal_count,
            "active": by_status["active"],
            "planning": by_status["planning"],
            "paused": by_status["paused"],
            "completed": by_status["completed"],
            "archived": by_status["archived"],
        },
        "progress": {
            "averagePct": avg_progress,
            "activeAveragePct": active_avg_progress,
            "completionRatePct": completion_rate,
            "healthScore": health_score,
        },
        "milestones": {
            "total": total_milestones,
            "done": done_milestones,
            "remaining": total_milestones - done_milestones,
            "completionRatePct": milestone_rate,
            "overdue": overdue_milestones,
            "dueSoon": due_soon_milestones,
        },
        "operations": {
            "staleProjects": stale_projects,
            "totalStars": total_stars,
            "totalOpenIssues": total_open_issues,
            "weeklyHours": round(total_weekly_hours, 1),
            "updatesTotal": len(updates),
            "updatesLast30Days": updates_last_30,
        },
        "adrs": {
            "total": len(adrs),
            "byStatus": dict(adr_by_status),
        },
        "agent": {
            "totalRuns": len(queue_doc.get("runs", [])),
            "pendingProposals": pending_proposals,
            "criticalProposals": critical_proposals,
        },
        "breakdowns": {
            "byStatus": dict(by_status),
            "byHealth": dict(by_health),
            "byPriority": dict(by_priority),
            "byCategory": dict(sorted(by_category.items(), key=lambda kv: (-kv[1], kv[0]))),
            "topTags": [
                {"tag": k, "count": v}
                for k, v in tags_counter.most_common(12)
            ],
        },
    }

    out_path = DATA / "metrics.json"
    out_path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(f"Computed metrics for {total} projects (health score: {health_score}) -> {out_path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
