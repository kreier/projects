/**
 * Central state, dirty-file staging, and sandbox persistence.
 */

import { computeMetrics } from "./metrics.js";

const SANDBOX_KEY = "projects.portal.sandbox.v1";

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function createStore() {
  return {
    tab: "overview",
    viewMode: "grid", // grid | table | kanban
    selectedAdrId: null,
    filters: {
      search: "",
      status: "all",
      health: "all",
      priority: "all",
      category: "all",
      tag: "",
      sort: "priority",
      adrStatus: "all",
      adrProject: "all",
    },
    repo: { owner: "kreier", name: "projects", branch: "main" },
    authConfig: null,
    session: null, // null | { mode: 'sandbox'|'pat'|'broker', user, token?, proxyUrl?, expiresAt? }
    baseline: null, // original snapshot loaded from repo
    data: {
      projectsDoc: { version: 1, updatedAt: "", projects: [] },
      updatesDoc: { version: 1, updates: [] },
      adrsDoc: { version: 1, updatedAt: "", counts: {}, adrs: [] },
      agentQueue: { version: 1, lastRunAt: "", runs: [], proposals: [] },
    },
    pendingAdrFiles: {}, // path -> markdown string
    dirtyKeys: new Set(), // 'projects' | 'updates' | 'adrs' | 'agent'
    chat: [
      {
        role: "agent",
        text: "Welcome to the **Agent Console**. I can audit portfolio risks, draft weekly digests, propose pausing stale projects, scaffold new project plans, or draft ADRs for human approval.",
      },
    ],
  };
}

export function canEdit(store) {
  return Boolean(store.session);
}

export function isLiveSession(store) {
  return store.session && (store.session.mode === "pat" || store.session.mode === "broker");
}

export function getLiveMetrics(store) {
  return computeMetrics({
    projects: store.data.projectsDoc.projects,
    updates: store.data.updatesDoc.updates,
    adrs: store.data.adrsDoc.adrs,
    agentQueue: store.data.agentQueue,
  });
}

export function snapshotBaseline(store) {
  store.baseline = clone({
    projectsDoc: store.data.projectsDoc,
    updatesDoc: store.data.updatesDoc,
    adrsDoc: store.data.adrsDoc,
    agentQueue: store.data.agentQueue,
  });
  store.dirtyKeys.clear();
  store.pendingAdrFiles = {};
}

export function markDirty(store, key) {
  store.dirtyKeys.add(key);
  const nowIso = new Date().toISOString();
  if (key === "projects") store.data.projectsDoc.updatedAt = nowIso;
  if (key === "adrs") store.data.adrsDoc.updatedAt = nowIso;
  if (key === "agent") store.data.agentQueue.lastRunAt = nowIso;
  if (store.session?.mode === "sandbox") {
    persistSandbox(store);
  }
}

export function appendUpdate(store, { projectId, type = "progress", summary }) {
  const entry = {
    id: `upd-${Date.now()}`,
    projectId: projectId || "portfolio",
    timestamp: new Date().toISOString(),
    author: store.session?.user || "kreier",
    type,
    summary,
  };
  store.data.updatesDoc.updates.unshift(entry);
  markDirty(store, "updates");
}

export function recomputeAdrCounts(store) {
  const counts = { total: 0, accepted: 0, proposed: 0, deprecated: 0, superseded: 0, rejected: 0 };
  for (const a of store.data.adrsDoc.adrs) {
    counts.total += 1;
    counts[a.status] = (counts[a.status] || 0) + 1;
  }
  store.data.adrsDoc.counts = counts;
}

export function getStagedFiles(store) {
  const files = [];
  if (store.dirtyKeys.has("projects")) {
    files.push({
      path: "data/projects.json",
      content: JSON.stringify(store.data.projectsDoc, null, 2) + "\n",
    });
  }
  if (store.dirtyKeys.has("updates")) {
    files.push({
      path: "data/updates.json",
      content: JSON.stringify(store.data.updatesDoc, null, 2) + "\n",
    });
  }
  if (store.dirtyKeys.has("adrs")) {
    recomputeAdrCounts(store);
    for (const [path, content] of Object.entries(store.pendingAdrFiles)) {
      files.push({ path, content });
    }
    files.push({
      path: "data/adrs.json",
      content: JSON.stringify(store.data.adrsDoc, null, 2) + "\n",
    });
  }
  if (store.dirtyKeys.has("agent")) {
    files.push({
      path: "data/agent-queue.json",
      content: JSON.stringify(store.data.agentQueue, null, 2) + "\n",
    });
  }
  if (store.dirtyKeys.size > 0) {
    const metrics = getLiveMetrics(store);
    // Keep exact shape compatible with scripts/compute_metrics.py
    const cleanMetrics = clone(metrics);
    delete cleanMetrics.breakdowns.activityBuckets;
    files.push({
      path: "data/metrics.json",
      content: JSON.stringify(cleanMetrics, null, 2) + "\n",
    });
  }
  return files;
}

export function buildDiffSummary(store) {
  if (!store.baseline) return "No baseline snapshot loaded.";
  const sections = [];

  if (store.dirtyKeys.has("projects")) {
    const oldMap = new Map(store.baseline.projectsDoc.projects.map((p) => [p.id, p]));
    const newMap = new Map(store.data.projectsDoc.projects.map((p) => [p.id, p]));
    const lines = [];
    for (const [id, p] of newMap.entries()) {
      if (!oldMap.has(id)) lines.push(`+ Added project: ${p.name} (${id})`);
      else if (JSON.stringify(oldMap.get(id)) !== JSON.stringify(p)) {
        const oldP = oldMap.get(id);
        const changed = Object.keys(p).filter((k) => JSON.stringify(oldP[k]) !== JSON.stringify(p[k]));
        lines.push(`~ Updated project: ${p.name} (${id}) [${changed.join(", ")}]`);
      }
    }
    for (const [id, p] of oldMap.entries()) {
      if (!newMap.has(id)) lines.push(`- Deleted project: ${p.name} (${id})`);
    }
    sections.push(`## data/projects.json\n${lines.join("\n") || "(timestamp only)"}`);
  }

  if (store.dirtyKeys.has("updates")) {
    const added = store.data.updatesDoc.updates.length - store.baseline.updatesDoc.updates.length;
    sections.push(`## data/updates.json\n+ ${Math.max(0, added)} new activity entry(s)`);
  }

  if (store.dirtyKeys.has("adrs")) {
    const paths = Object.keys(store.pendingAdrFiles);
    sections.push(`## data/adrs.json\n+ Modified/added ADR files:\n${paths.map((p) => `  - ${p}`).join("\n") || "  (index updated)"}`);
  }

  if (store.dirtyKeys.has("agent")) {
    const pending = store.data.agentQueue.proposals.filter((p) => p.status === "pending").length;
    sections.push(`## data/agent-queue.json\n~ Agent runs: ${store.data.agentQueue.runs.length}, pending proposals: ${pending}`);
  }

  if (store.dirtyKeys.size > 0) {
    sections.push(`## data/metrics.json\n~ Auto-recomputed metrics snapshot will be included.`);
  }

  return sections.join("\n\n") || "No pending changes.";
}

export function discardChanges(store) {
  if (!store.baseline) return;
  store.data = clone(store.baseline);
  store.dirtyKeys.clear();
  store.pendingAdrFiles = {};
  if (store.session?.mode === "sandbox") clearSandbox();
}

export function persistSandbox(store) {
  try {
    localStorage.setItem(
      SANDBOX_KEY,
      JSON.stringify({
        data: store.data,
        pendingAdrFiles: store.pendingAdrFiles,
        dirtyKeys: [...store.dirtyKeys],
        savedAt: new Date().toISOString(),
      })
    );
  } catch {
    // Ignore storage quota issues gracefully
  }
}

export function loadSandbox() {
  try {
    const raw = localStorage.getItem(SANDBOX_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearSandbox() {
  localStorage.removeItem(SANDBOX_KEY);
}
