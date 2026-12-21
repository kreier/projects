/**
 * Client-side portfolio metrics calculator.
 * Kept aligned with scripts/compute_metrics.py (see ADR-0005).
 */

export const STALE_DAYS = 30;
export const DUE_SOON_DAYS = 14;

export function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function daysBetween(a, b) {
  return Math.floor((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function slugify(str) {
  return String(str ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function relativeDate(iso) {
  const d = parseDate(iso);
  if (!d) return "—";
  const diffDays = daysBetween(d, new Date());
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "1d ago";
  if (diffDays > 1 && diffDays < 30) return `${diffDays}d ago`;
  if (diffDays >= 30 && diffDays < 365) return `${Math.floor(diffDays / 30)}mo ago`;
  if (diffDays < 0) {
    const ahead = Math.abs(diffDays);
    return ahead === 1 ? "in 1d" : `in ${ahead}d`;
  }
  return d.toISOString().slice(0, 10);
}

export function computeMetrics({ projects = [], updates = [], adrs = [], agentQueue = { runs: [], proposals: [] } }) {
  const now = new Date();
  const byStatus = { planning: 0, active: 0, paused: 0, completed: 0, archived: 0 };
  const byHealth = { "on-track": 0, "at-risk": 0, blocked: 0 };
  const byPriority = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const byCategory = {};
  const tagCounts = {};

  let totalMilestones = 0;
  let doneMilestones = 0;
  let overdueMilestones = 0;
  let dueSoonMilestones = 0;
  let staleProjects = 0;
  let totalStars = 0;
  let totalOpenIssues = 0;
  let totalWeeklyHours = 0;
  let publicCount = 0;
  let internalCount = 0;
  let progressSum = 0;
  let activeProgressSum = 0;
  let activeProgressCount = 0;

  for (const p of projects) {
    const status = p.status || "planning";
    const health = p.health || "on-track";
    const priority = p.priority || "P2";
    byStatus[status] = (byStatus[status] || 0) + 1;
    byHealth[health] = (byHealth[health] || 0) + 1;
    byPriority[priority] = (byPriority[priority] || 0) + 1;
    const cat = p.category || "General";
    byCategory[cat] = (byCategory[cat] || 0) + 1;

    if ((p.visibility || "public") === "public") publicCount += 1;
    else internalCount += 1;

    const prog = Number(p.progress || 0);
    progressSum += prog;
    if (["active", "planning", "paused"].includes(status)) {
      activeProgressSum += prog;
      activeProgressCount += 1;
    }

    for (const t of p.tags || []) {
      const key = String(t).toLowerCase();
      tagCounts[key] = (tagCounts[key] || 0) + 1;
    }

    const m = p.metrics || {};
    totalStars += Number(m.stars || 0);
    totalOpenIssues += Number(m.openIssues || 0);
    totalWeeklyHours += Number(m.weeklyHours || 0);

    const updated = parseDate(p.updatedAt);
    if (["active", "paused", "planning"].includes(status) && updated && daysBetween(updated, now) > STALE_DAYS) {
      staleProjects += 1;
    }

    for (const ms of p.milestones || []) {
      totalMilestones += 1;
      if (ms.done) {
        doneMilestones += 1;
      } else {
        const due = parseDate(ms.dueDate);
        if (due && !["completed", "archived"].includes(status)) {
          const delta = daysBetween(now, due);
          if (delta < 0) overdueMilestones += 1;
          else if (delta <= DUE_SOON_DAYS) dueSoonMilestones += 1;
        }
      }
    }
  }

  const total = projects.length;
  const averagePct = total ? Math.round(progressSum / total) : 0;
  const activeAveragePct = activeProgressCount ? Math.round(activeProgressSum / activeProgressCount) : 0;
  const completionRatePct = total ? Math.round((byStatus.completed / total) * 100) : 0;
  const milestoneRatePct = totalMilestones ? Math.round((doneMilestones / totalMilestones) * 100) : 0;

  let healthScore = 100;
  if (total > 0) {
    healthScore = 100;
    healthScore -= byHealth["at-risk"] * 8;
    healthScore -= byHealth.blocked * 15;
    healthScore -= overdueMilestones * 5;
    healthScore -= staleProjects * 4;
    healthScore += Math.round((milestoneRatePct - 50) * 0.2);
    healthScore = Math.max(0, Math.min(100, healthScore));
  }

  const adrByStatus = { accepted: 0, proposed: 0, deprecated: 0, superseded: 0, rejected: 0 };
  for (const a of adrs) {
    const s = a.status || "proposed";
    adrByStatus[s] = (adrByStatus[s] || 0) + 1;
  }

  const updatesLast30Days = updates.filter((u) => {
    const d = parseDate(u.timestamp);
    return d && daysBetween(d, now) <= 30;
  }).length;

  // Build 6-month activity buckets
  const buckets = [];
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    const label = dt.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    buckets.push({ key, label, count: 0 });
  }
  for (const u of updates) {
    const d = parseDate(u.timestamp);
    if (!d) continue;
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const b = buckets.find((x) => x.key === key);
    if (b) b.count += 1;
  }

  const proposals = agentQueue?.proposals || [];
  const pendingProposals = proposals.filter((p) => p.status === "pending").length;
  const criticalProposals = proposals.filter((p) => p.status === "pending" && p.severity === "critical").length;

  const sortedCategories = Object.fromEntries(
    Object.entries(byCategory).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  );
  const topTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([tag, count]) => ({ tag, count }));

  return {
    version: 1,
    generatedAt: now.toISOString(),
    totals: {
      projects: total,
      public: publicCount,
      internal: internalCount,
      active: byStatus.active,
      planning: byStatus.planning,
      paused: byStatus.paused,
      completed: byStatus.completed,
      archived: byStatus.archived,
    },
    progress: {
      averagePct,
      activeAveragePct,
      completionRatePct,
      healthScore,
    },
    milestones: {
      total: totalMilestones,
      done: doneMilestones,
      remaining: totalMilestones - doneMilestones,
      completionRatePct: milestoneRatePct,
      overdue: overdueMilestones,
      dueSoon: dueSoonMilestones,
    },
    operations: {
      staleProjects,
      totalStars,
      totalOpenIssues,
      weeklyHours: Math.round(totalWeeklyHours * 10) / 10,
      updatesTotal: updates.length,
      updatesLast30Days,
    },
    adrs: {
      total: adrs.length,
      byStatus: adrByStatus,
    },
    agent: {
      totalRuns: (agentQueue?.runs || []).length,
      pendingProposals,
      criticalProposals,
    },
    breakdowns: {
      byStatus,
      byHealth,
      byPriority,
      byCategory: sortedCategories,
      topTags,
      activityBuckets: buckets,
    },
  };
}
