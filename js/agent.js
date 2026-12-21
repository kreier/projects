/**
 * In-app Agentic Copilot & Deterministic Portfolio Auditor.
 * Aligned with scripts/agent_audit.py and ADR-0004 (human-in-the-loop proposals).
 */

import { daysBetween, parseDate, slugify, STALE_DAYS } from "./metrics.js";

function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function runDeterministicAudit({ projects, adrs, existingProposals = [] }) {
  const now = new Date();
  const nowIso = now.toISOString();
  const knownAdrIds = new Set((adrs || []).map((a) => a.id));
  const prevById = new Map(existingProposals.map((p) => [p.id, p]));
  const findings = [];

  for (const p of projects || []) {
    if (["completed", "archived"].includes(p.status)) continue;

    const updated = parseDate(p.updatedAt);
    if (updated) {
      const age = daysBetween(updated, now);
      if (age > STALE_DAYS) {
        findings.push({
          id: `prop-stale-${simpleHash(p.id)}`,
          projectId: p.id,
          type: "status-update",
          severity: p.status === "active" ? "warning" : "info",
          title: `Refresh stale project: ${p.name}`,
          rationale: `Last updated ${age} days ago (threshold: ${STALE_DAYS}d). Post a progress update or pause it.`,
          suggestedAction: {
            kind: "update-project",
            projectId: p.id,
            patch: { status: age > 60 ? "paused" : p.status },
            note: `Reviewed by in-app agent after ${age} days without updates.`,
          },
        });
      }
    }

    const overdue = (p.milestones || []).filter((ms) => {
      if (ms.done) return false;
      const d = parseDate(ms.dueDate);
      return d && d < now;
    });
    if (overdue.length > 0) {
      findings.push({
        id: `prop-overdue-${simpleHash(p.id)}`,
        projectId: p.id,
        type: "milestone-risk",
        severity: ["P0", "P1"].includes(p.priority) ? "critical" : "warning",
        title: `${overdue.length} overdue milestone(s) on ${p.name}`,
        rationale: `Overdue: ${overdue.slice(0, 2).map((m) => m.title).join(", ")}. Re-baseline target dates or flag as at-risk.`,
        suggestedAction: {
          kind: "update-project",
          projectId: p.id,
          patch: { health: "at-risk" },
          note: `Flagged ${overdue.length} overdue milestone(s) via agent audit.`,
        },
      });
    }

    if (p.health === "blocked" && p.status !== "paused") {
      findings.push({
        id: `prop-blocked-${simpleHash(p.id)}`,
        projectId: p.id,
        type: "health-alert",
        severity: "critical",
        title: `Unblock or pause ${p.name}`,
        rationale: "Project is marked blocked while still active/planning.",
        suggestedAction: {
          kind: "update-project",
          projectId: p.id,
          patch: { status: "paused" },
          note: "Paused pending blocker resolution.",
        },
      });
    }

    const linked = (p.adrIds || []).filter((id) => knownAdrIds.has(id));
    if (["P0", "P1"].includes(p.priority) && linked.length === 0) {
      findings.push({
        id: `prop-adr-${simpleHash(p.id)}`,
        projectId: p.id,
        type: "adr-needed",
        severity: "info",
        title: `Draft ADR for ${p.name}`,
        rationale: `${p.priority} project has no linked Architecture Decision Record.`,
        suggestedAction: {
          kind: "draft-adr",
          projectId: p.id,
          title: `Architecture Baseline for ${p.name}`,
        },
      });
    }
  }

  const seen = new Set();
  const merged = findings.map((f) => {
    seen.add(f.id);
    const prev = prevById.get(f.id);
    if (prev) {
      return { ...prev, ...f, status: prev.status, createdAt: prev.createdAt, resolvedAt: prev.resolvedAt };
    }
    return { ...f, status: "pending", createdAt: nowIso, resolvedAt: null };
  });

  for (const [id, old] of prevById.entries()) {
    if (!seen.has(id) && old.status !== "pending") merged.push(old);
  }

  const rank = { critical: 0, warning: 1, info: 2 };
  merged.sort((a, b) => {
    const sa = a.status === "pending" ? 0 : 1;
    const sb = b.status === "pending" ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3);
  });

  const run = {
    id: `run-ui-${Date.now()}`,
    agent: "browser-copilot-v1",
    trigger: "in-app-audit",
    startedAt: nowIso,
    status: "completed",
    summary: `Audited ${projects.length} projects and ${adrs.length} ADRs. Active findings: ${findings.length}.`,
    findingsCount: findings.length,
  };

  return { run, proposals: merged, findingsCount: findings.length };
}

export function generatePortfolioDigest({ projects, metrics, updates, adrs }) {
  const date = new Date().toISOString().slice(0, 10);
  const atRisk = projects.filter((p) => p.health === "at-risk" || p.health === "blocked");
  const recent = (updates || []).slice(0, 5);
  const acceptedAdrs = (adrs || []).filter((a) => a.status === "accepted").length;

  return `# Portfolio Digest — ${date}

## Summary Metrics
- **Managed projects:** ${metrics.totals.projects} (${metrics.totals.active} active, ${metrics.totals.planning} planning, ${metrics.totals.paused} paused, ${metrics.totals.completed} completed)
- **Portfolio health score:** ${metrics.progress.healthScore}/100
- **Average progress:** ${metrics.progress.averagePct}% (active avg: ${metrics.progress.activeAveragePct}%)
- **Milestones:** ${metrics.milestones.done}/${metrics.milestones.total} completed (${metrics.milestones.completionRatePct}%), ${metrics.milestones.overdue} overdue
- **Stale projects (>30d):** ${metrics.operations.staleProjects}
- **ADRs:** ${metrics.adrs.total} total (${acceptedAdrs} accepted)
- **Weekly effort estimate:** ${metrics.operations.weeklyHours}h

## Needs Attention
${atRisk.length ? atRisk.map((p) => `- **${p.name}** (${p.priority}, ${p.health}): ${p.summary}`).join("\n") : "- No projects currently flagged at-risk or blocked."}

## Recent Updates
${recent.length ? recent.map((u) => `- \`${(u.timestamp || "").slice(0, 10)}\` **${u.projectId}**: ${u.summary}`).join("\n") : "- No recent updates logged."}`;
}

/**
 * Deterministic natural-language command interpreter returning assistant text + optional action proposal.
 */
export function interpretAgentPrompt(prompt, context) {
  const text = String(prompt || "").trim();
  const lower = text.toLowerCase();
  const { projects, metrics, updates, adrs } = context;

  if (!text) {
    return { reply: "Try asking me to audit portfolio health, draft a weekly digest, propose pausing stale projects, create a new project, or draft an ADR." };
  }

  // 1. Digest / summary / report
  if (/digest|summary|report|standup|status overview/.test(lower)) {
    const digest = generatePortfolioDigest({ projects, metrics, updates, adrs });
    return {
      reply: digest,
      copyable: digest,
    };
  }

  // 2. ADR drafting
  if (/\badr\b|decision record|architecture decision/.test(lower)) {
    const cleaned = text
      .replace(/^(draft|create|write|propose)\s+(an?\s+)?(new\s+)?(adr|architecture decision record)\s*(for|about|on)?\s*/i, "")
      .trim();
    const title = cleaned.length > 3 ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : "New Portfolio Architecture Decision";
    const matchedProj = projects.find((p) => lower.includes(p.id) || lower.includes(p.name.toLowerCase().split(" ")[0]));
    return {
      reply: `Prepared an ADR draft titled **"${title}"**${matchedProj ? ` linked to **${matchedProj.name}**` : ""}. Click **Open ADR Composer** below to review, customize consequences, and stage or commit it.`,
      action: {
        kind: "open-adr-composer",
        draft: {
          title,
          status: "proposed",
          projects: matchedProj ? [matchedProj.id] : [],
          context: `Requested via Agent Console: "${text}". Capture the architectural context, constraints, and trade-offs.`,
          drivers: "Maintainability\nSecurity and secret hygiene\nZero-build GitHub Pages compatibility",
          options: `${title} (proposed)\nAlternative lightweight approach\nDefer decision`,
        },
      },
    };
  }

  // 3. Create project command
  if (/^(create|add|start|plan)\s+(a\s+)?(new\s+)?project\b/i.test(text)) {
    const nameRaw = text
      .replace(/^(create|add|start|plan)\s+(a\s+)?(new\s+)?project\s*(called|named|for|:)?\s*/i, "")
      .trim();
    const name = nameRaw || "New Managed Project";
    const id = slugify(name) || `project-${Date.now()}`;
    return {
      reply: `Drafted a structured project plan for **${name}** (\`${id}\`) with 3 starter milestones. Review and approve to stage it in \`data/projects.json\`.`,
      action: {
        kind: "stage-project",
        project: {
          id,
          name,
          summary: `Project initialized via Agent Console: ${name}. Update scope, repository slug, and milestones.`,
          status: "planning",
          health: "on-track",
          priority: "P2",
          category: "Platform",
          progress: 0,
          visibility: "public",
          owner: context.owner || "kreier",
          repo: null,
          url: null,
          tags: ["new", "agent-draft"],
          createdAt: new Date().toISOString().slice(0, 10),
          updatedAt: new Date().toISOString().slice(0, 10),
          targetDate: null,
          adrIds: [],
          milestones: [
            { id: "m1", title: "Define scope & success metrics", dueDate: null, done: false },
            { id: "m2", title: "Draft initial ADR", dueDate: null, done: false },
            { id: "m3", title: "Ship MVP release", dueDate: null, done: false },
          ],
          metrics: { stars: 0, openIssues: 0, weeklyHours: 2, budgetUsedPct: 0 },
        },
      },
    };
  }

  // 4. Stale / pause recommendations
  if (/stale|pause|inactive|old/.test(lower)) {
    const stale = projects.filter((p) => {
      if (!["active", "planning"].includes(p.status)) return false;
      const d = parseDate(p.updatedAt);
      return d && daysBetween(d, new Date()) > STALE_DAYS;
    });
    if (!stale.length) {
      return { reply: "Good news — no active or planning projects are currently stale (>30 days without an update)." };
    }
    return {
      reply: `Found **${stale.length}** stale project(s): ${stale.map((p) => `**${p.name}** (${daysBetween(parseDate(p.updatedAt), new Date())}d ago)`).join(", ")}. Run an audit to generate reviewable proposal cards.`,
      action: { kind: "run-audit" },
    };
  }

  // 5. Audit / health / risk check
  if (/audit|health|risk|overdue|blocked|check/.test(lower)) {
    const res = runDeterministicAudit({ projects, adrs, existingProposals: context.proposals || [] });
    return {
      reply: `Audit completed! Health score is **${metrics.progress.healthScore}/100**. Found **${res.findingsCount}** active finding(s) across ${projects.length} projects. Review them in the Proposal Queue on the right.`,
      action: { kind: "apply-audit", audit: res },
    };
  }

  return {
    reply: `I analyzed your portfolio (**${metrics.totals.projects}** projects, health **${metrics.progress.healthScore}/100**, **${metrics.milestones.overdue}** overdue milestone(s), **${metrics.adrs.total}** ADRs). Try commands like:\n- \`audit portfolio health\`\n- \`draft weekly digest\`\n- \`create project Solar Telemetry Node\`\n- \`draft ADR for automated release notes\`\n- \`find stale projects\``,
  };
}
