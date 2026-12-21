/**
 * Main application controller for Projects Control Plane.
 */

import {
  computeMetrics,
  escapeHtml,
  relativeDate,
  slugify,
  daysBetween,
  parseDate,
  STALE_DAYS,
} from "./metrics.js";
import {
  renderBarChart,
  renderHealthGauge,
  renderSparkBars,
  renderStatusDonut,
} from "./charts.js";
import {
  buildAdrMarkdown,
  createAdrRecord,
  nextAdrId,
  renderMarkdownSafe,
  updateAdrStatusInMarkdown,
} from "./adrs.js";
import {
  clearEncryptedVault,
  clearSession,
  hasEncryptedVault,
  loadSession,
  loginWithBroker,
  savePatToVault,
  saveSession,
  unlockPatFromVault,
  verifyRepoSecretPasscode,
} from "./auth.js";
import {
  commitFilesDirect,
  createPullRequestWithFiles,
  dispatchWorkflow,
  fetchFileContent,
  fetchPublicRepoStats,
  verifyPatAndRepo,
} from "./github.js";
import {
  generatePortfolioDigest,
  interpretAgentPrompt,
  runDeterministicAudit,
} from "./agent.js";
import {
  appendUpdate,
  buildDiffSummary,
  canEdit,
  clearSandbox,
  createStore,
  discardChanges,
  getLiveMetrics,
  getStagedFiles,
  isLiveSession,
  loadSandbox,
  markDirty,
  recomputeAdrCounts,
  snapshotBaseline,
} from "./store.js";

const store = createStore();
const THEME_KEY = "projects.portal.theme";
const APP_VERSION = "0.1.0";
store.version = APP_VERSION;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------- Toasts & Modals ---------- */
function toast(message, kind = "info") {
  const stack = $("#toastStack");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

let activeModalCleanup = null;

function openModal({ title, bodyHtml, footerHtml = "", wide = false, onMount }) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHtml;
  $("#modalFooter").innerHTML = footerHtml;
  $("#modalDialog").classList.toggle("wide", wide);
  $("#modalBackdrop").classList.remove("hidden");
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
  if (onMount) {
    const res = onMount($("#modalBody"), $("#modalFooter"));
    if (typeof res === "function") activeModalCleanup = res;
  }
}

function closeModal() {
  $("#modalBackdrop").classList.add("hidden");
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
}

/* ---------- Theme ---------- */
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const prefersLight = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  const theme = saved || (prefersLight ? "light" : "dark");
  document.documentElement.setAttribute("data-theme", theme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(THEME_KEY, next);
}

/* ---------- Data Loading ---------- */
async function fetchJson(relPath) {
  const bust = `t=${Date.now()}`;
  const res = await fetch(`${relPath}?${bust}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch ${relPath} (HTTP ${res.status})`);
  return res.json();
}

async function loadAllData({ fromGitHubApi = false } = {}) {
  const banner = $("#loadingBanner");
  banner.className = "banner banner-info";
  banner.textContent = fromGitHubApi
    ? `Syncing live data from github.com/${store.repo.owner}/${store.repo.name}…`
    : "Loading portfolio data from repository…";
  banner.classList.remove("hidden");

  try {
    const [authConfig, versionText] = await Promise.all([
      fetchJson("./data/auth-config.json").catch(() => null),
      fetch(`./VERSION?t=${Date.now()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.text() : ""))
        .catch(() => ""),
    ]);
    const cleanVersion = versionText.trim().replace(/^v/i, "");
    if (cleanVersion && /^\d+\.\d+\.\d+([-.+][A-Za-z0-9.]+)?$/.test(cleanVersion)) {
      store.version = cleanVersion;
    }
    if (authConfig) {
      store.authConfig = authConfig;
      if (authConfig.repo?.owner) store.repo.owner = authConfig.repo.owner;
      if (authConfig.repo?.name) store.repo.name = authConfig.repo.name;
      if (authConfig.repo?.branch) store.repo.branch = authConfig.repo.branch;
    }

    let projectsDoc, updatesDoc, adrsDoc, agentQueue;
    if (fromGitHubApi && isLiveSession(store)) {
      const { owner, name, branch } = store.repo;
      const [p, u, a, q] = await Promise.all([
        fetchFileContent(store.session, owner, name, "data/projects.json", branch),
        fetchFileContent(store.session, owner, name, "data/updates.json", branch),
        fetchFileContent(store.session, owner, name, "data/adrs.json", branch),
        fetchFileContent(store.session, owner, name, "data/agent-queue.json", branch),
      ]);
      projectsDoc = JSON.parse(p.text);
      updatesDoc = JSON.parse(u.text);
      adrsDoc = JSON.parse(a.text);
      agentQueue = JSON.parse(q.text);
    } else {
      [projectsDoc, updatesDoc, adrsDoc, agentQueue] = await Promise.all([
        fetchJson("./data/projects.json"),
        fetchJson("./data/updates.json"),
        fetchJson("./data/adrs.json"),
        fetchJson("./data/agent-queue.json"),
      ]);
    }

    store.data.projectsDoc = projectsDoc;
    store.data.updatesDoc = updatesDoc;
    store.data.adrsDoc = adrsDoc;
    store.data.agentQueue = agentQueue;
    snapshotBaseline(store);

    if (!store.selectedAdrId && adrsDoc.adrs?.length) {
      store.selectedAdrId = adrsDoc.adrs[0].id;
    }

    // Restore sandbox edits if user is in sandbox mode
    if (store.session?.mode === "sandbox") {
      const sb = loadSandbox();
      if (sb?.data) {
        store.data = sb.data;
        store.pendingAdrFiles = sb.pendingAdrFiles || {};
        store.dirtyKeys = new Set(sb.dirtyKeys || []);
      }
    }

    banner.classList.add("hidden");
    renderAll();
  } catch (err) {
    banner.className = "banner banner-error";
    banner.textContent = `Could not load portfolio data: ${err.message}. Serve this folder via HTTP (e.g. python3 -m http.server 8080) or GitHub Pages.`;
  }
}

/* ---------- Header & Staging Bar ---------- */
function renderChrome() {
  const versionLabel = `v${store.version || APP_VERSION}`;
  const versionBadge = $("#appVersionBadge");
  if (versionBadge) versionBadge.textContent = versionLabel;
  const footerVersion = $("#footerVersionLink");
  if (footerVersion) {
    footerVersion.textContent = versionLabel;
    footerVersion.href = `https://github.com/${store.repo.owner}/${store.repo.name}/releases/tag/${versionLabel}`;
  }
  $("#repoBadge").textContent = `${store.repo.owner}/${store.repo.name}`;
  const metrics = getLiveMetrics(store);
  $("#navProjectsCount").textContent = String(metrics.totals.projects);
  $("#navAdrsCount").textContent = String(metrics.adrs.total);
  $("#navAgentCount").textContent = String(metrics.agent.pendingProposals);

  const pill = $("#sessionPill");
  const authBtn = $("#authBtn");
  if (!store.session) {
    pill.textContent = "Public Read-Only";
    pill.className = "session-pill";
    authBtn.textContent = "Sign In";
    authBtn.className = "btn btn-primary btn-sm";
  } else if (store.session.mode === "sandbox") {
    pill.textContent = "Sandbox Mode";
    pill.className = "session-pill sandbox";
    authBtn.textContent = "Account";
    authBtn.className = "btn btn-secondary btn-sm";
  } else if (store.session.mode === "broker") {
    pill.textContent = `Broker · ${store.session.user}`;
    pill.className = "session-pill broker";
    authBtn.textContent = "Sign Out";
    authBtn.className = "btn btn-ghost btn-sm";
  } else {
    pill.textContent = `Live · ${store.session.user}`;
    pill.className = "session-pill live";
    authBtn.textContent = "Sign Out";
    authBtn.className = "btn btn-ghost btn-sm";
  }

  $("#lastUpdatedLabel").textContent = `Updated ${relativeDate(store.data.projectsDoc.updatedAt)}`;

  const staged = getStagedFiles(store);
  const bar = $("#stagingBar");
  if (staged.length > 0 && canEdit(store)) {
    bar.classList.remove("hidden");
    $("#stagingCount").textContent = `${store.dirtyKeys.size} area(s) modified (${staged.length} files)`;
    $("#stagingFiles").textContent = staged.map((f) => f.path).join(" · ");
    const live = isLiveSession(store);
    $("#commitBtn").textContent = live ? `Commit to ${store.repo.branch}` : "Export / Commit (Sign In)";
    $("#openPrBtn").classList.toggle("hidden", !live);
  } else {
    bar.classList.add("hidden");
  }

  $$(".nav-tab").forEach((btn) => {
    const active = btn.dataset.tab === store.tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  $$(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${store.tab}`);
  });
}

/* ---------- Tab 1: Overview ---------- */
function renderOverview() {
  const m = getLiveMetrics(store);
  const projects = store.data.projectsDoc.projects;
  const now = new Date();
  const attention = projects
    .filter((p) => {
      if (["completed", "archived"].includes(p.status)) return false;
      const d = parseDate(p.updatedAt);
      const stale = d && daysBetween(d, now) > STALE_DAYS;
      const overdue = (p.milestones || []).some((ms) => !ms.done && parseDate(ms.dueDate) && parseDate(ms.dueDate) < now);
      return p.health !== "on-track" || stale || overdue;
    })
    .slice(0, 5);

  const recentUpdates = store.data.updatesDoc.updates.slice(0, 6);

  const healthClass = m.progress.healthScore >= 80 ? "good" : m.progress.healthScore >= 55 ? "warn" : "risk";

  $("#tab-overview").innerHTML = `
    <div class="page-header">
      <div>
        <h1>Portfolio Overview</h1>
        <p>Live public statistics across managed projects, milestones, architecture decisions, and agentic audits.</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-sm" id="exportReportBtn" type="button">Download Digest (.md)</button>
        <button class="btn btn-sm" id="exportJsonBtn" type="button">Export JSON</button>
        <button class="btn btn-primary btn-sm" id="ovNewProjectBtn" type="button">+ New Project</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card accent">
        <span class="kpi-label">Managed Projects</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.totals.projects}</span>
          <span class="badge badge-active">${m.totals.active} active</span>
        </div>
        <span class="kpi-meta">${m.totals.public} public · ${m.totals.internal} internal · ${m.totals.completed} done</span>
      </div>

      <div class="kpi-card ${healthClass}">
        <span class="kpi-label">Portfolio Health Score</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.progress.healthScore}</span>
          <span class="mono muted">/ 100</span>
        </div>
        <span class="kpi-meta">${m.breakdowns.byHealth["on-track"]} on-track · ${m.breakdowns.byHealth["at-risk"]} at-risk · ${m.breakdowns.byHealth.blocked} blocked</span>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">Average Progress</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.progress.averagePct}%</span>
          <span class="kpi-meta">active ${m.progress.activeAveragePct}%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${m.progress.averagePct}%"></div></div>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">Milestones Completed</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.milestones.done}<span class="faint" style="font-size:16px">/${m.milestones.total}</span></span>
          <span class="badge ${m.milestones.overdue ? "badge-critical" : "badge-accepted"}">${m.milestones.overdue} overdue</span>
        </div>
        <span class="kpi-meta">${m.milestones.completionRatePct}% rate · ${m.milestones.dueSoon} due within 14d</span>
      </div>

      <div class="kpi-card">
        <span class="kpi-label">ADRs Recorded</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.adrs.total}</span>
          <span class="badge badge-accepted">${m.adrs.byStatus.accepted} accepted</span>
        </div>
        <span class="kpi-meta">${m.adrs.byStatus.proposed} proposed · ${m.adrs.byStatus.superseded} superseded</span>
      </div>

      <div class="kpi-card ${m.agent.pendingProposals ? "warn" : "good"}">
        <span class="kpi-label">Agent Triage Queue</span>
        <div class="kpi-value-row">
          <span class="kpi-value">${m.agent.pendingProposals}</span>
          <span class="badge ${m.agent.criticalProposals ? "badge-critical" : "badge-info"}">${m.agent.criticalProposals} critical</span>
        </div>
        <span class="kpi-meta">${m.operations.staleProjects} stale (&gt;30d) · ${m.operations.weeklyHours}h/wk est.</span>
      </div>
    </div>

    <div class="overview-grid">
      <div class="card span-5">
        <div class="card-header">
          <h2 class="card-title">Status Breakdown</h2>
          <span class="card-subtitle">${m.progress.completionRatePct}% completed</span>
        </div>
        ${renderStatusDonut(m.breakdowns.byStatus)}
      </div>

      <div class="card span-7">
        <div class="card-header">
          <h2 class="card-title">Health Index</h2>
          <button class="btn btn-ghost btn-sm" data-goto-tab="agent" type="button">Run Agent Audit →</button>
        </div>
        ${renderHealthGauge(m.progress.healthScore)}
        <div style="margin-top:16px">
          <div class="card-subtitle" style="margin-bottom:8px">Update Velocity (Last 6 Months · ${m.operations.updatesLast30Days} in past 30d)</div>
          ${renderSparkBars(m.breakdowns.activityBuckets)}
        </div>
      </div>

      <div class="card span-6">
        <div class="card-header">
          <h2 class="card-title">Projects by Category</h2>
          <span class="card-subtitle">${Object.keys(m.breakdowns.byCategory).length} domains</span>
        </div>
        ${renderBarChart(m.breakdowns.byCategory)}
      </div>

      <div class="card span-6">
        <div class="card-header">
          <h2 class="card-title">Priority Distribution</h2>
          <span class="card-subtitle">${m.operations.totalOpenIssues} open issues tracked</span>
        </div>
        ${renderBarChart(m.breakdowns.byPriority, { P0: "#f87171", P1: "#fbbf24", P2: "#60a5fa", P3: "#64748b" })}
        <div style="margin-top:16px">
          <div class="card-subtitle" style="margin-bottom:8px">Top Tags</div>
          <div class="badge-row">
            ${m.breakdowns.topTags
              .map((t) => `<button class="tag" data-filter-tag="${escapeHtml(t.tag)}" type="button">#${escapeHtml(t.tag)} <span class="faint">${t.count}</span></button>`)
              .join("") || `<span class="faint">No tags yet.</span>`}
          </div>
        </div>
      </div>

      <div class="card span-6">
        <div class="card-header">
          <h2 class="card-title">Needs Attention</h2>
          <button class="btn btn-ghost btn-sm" data-goto-tab="projects" type="button">Manage all →</button>
        </div>
        ${
          attention.length
            ? `<div class="proposal-list">
                ${attention
                  .map((p) => {
                    const sev = p.health === "blocked" ? "critical" : "warning";
                    return `
                      <div class="proposal-card ${sev}">
                        <div class="project-card-top">
                          <h4>${escapeHtml(p.name)}</h4>
                          <div class="badge-row">
                            <span class="badge badge-${p.priority.toLowerCase()}">${escapeHtml(p.priority)}</span>
                            <span class="badge badge-${p.health}">${escapeHtml(p.health)}</span>
                          </div>
                        </div>
                        <p>Last updated ${relativeDate(p.updatedAt)} · ${p.progress}% complete · ${escapeHtml(p.status)}</p>
                        <div><button class="btn btn-sm" data-edit-project="${escapeHtml(p.id)}" type="button">Open Project</button></div>
                      </div>`;
                  })
                  .join("")}
              </div>`
            : `<div class="empty-state">All active projects are on track and recently updated.</div>`
        }
      </div>

      <div class="card span-6">
        <div class="card-header">
          <h2 class="card-title">Recent Activity</h2>
          <button class="btn btn-ghost btn-sm" data-goto-tab="activity" type="button">Full log →</button>
        </div>
        <div class="timeline">
          ${recentUpdates
            .map(
              (u) => `
                <div class="timeline-item">
                  <span class="timeline-dot"></span>
                  <div>
                    <div style="font-size:13px">${escapeHtml(u.summary)}</div>
                    <div class="timeline-meta">
                      <span class="mono">${escapeHtml(u.projectId)}</span>
                      <span>·</span>
                      <span>${escapeHtml(u.author)}</span>
                      <span>·</span>
                      <span>${relativeDate(u.timestamp)}</span>
                    </div>
                  </div>
                </div>`
            )
            .join("") || `<div class="empty-state">No activity logged yet.</div>`}
        </div>
      </div>
    </div>
  `;

  $("#exportReportBtn")?.addEventListener("click", () => {
    const md = generatePortfolioDigest({
      projects: store.data.projectsDoc.projects,
      metrics: m,
      updates: store.data.updatesDoc.updates,
      adrs: store.data.adrsDoc.adrs,
    });
    downloadFile(`portfolio-digest-${new Date().toISOString().slice(0, 10)}.md`, md, "text/markdown");
    toast("Downloaded portfolio digest Markdown.", "success");
  });

  $("#exportJsonBtn")?.addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      repo: store.repo,
      metrics: m,
      projects: store.data.projectsDoc,
      updates: store.data.updatesDoc,
      adrs: store.data.adrsDoc,
      agentQueue: store.data.agentQueue,
    };
    downloadFile("projects-portfolio-export.json", JSON.stringify(payload, null, 2), "application/json");
    toast("Exported full portfolio JSON.", "success");
  });

  $("#ovNewProjectBtn")?.addEventListener("click", () => {
    if (!requireEditSession()) return;
    openProjectModal(null);
  });
}

/* ---------- Tab 2: Projects ---------- */
function getFilteredProjects() {
  const f = store.filters;
  const q = f.search.trim().toLowerCase();
  const priorityOrder = { P0: 0, P1: 1, P2: 2, P3: 3 };

  let list = store.data.projectsDoc.projects.filter((p) => {
    if (f.status !== "all" && p.status !== f.status) return false;
    if (f.health !== "all" && p.health !== f.health) return false;
    if (f.priority !== "all" && p.priority !== f.priority) return false;
    if (f.category !== "all" && p.category !== f.category) return false;
    if (f.tag && !(p.tags || []).map((t) => t.toLowerCase()).includes(f.tag.toLowerCase())) return false;
    if (q) {
      const hay = `${p.id} ${p.name} ${p.summary} ${p.category} ${(p.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list = [...list].sort((a, b) => {
    if (f.sort === "priority") return (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9) || b.progress - a.progress;
    if (f.sort === "progress") return b.progress - a.progress;
    if (f.sort === "updated") return String(b.updatedAt).localeCompare(String(a.updatedAt));
    if (f.sort === "name") return a.name.localeCompare(b.name);
    return 0;
  });
  return list;
}

function renderProjects() {
  const all = store.data.projectsDoc.projects;
  const categories = [...new Set(all.map((p) => p.category || "General"))].sort();
  const filtered = getFilteredProjects();
  const f = store.filters;
  const editable = canEdit(store);

  const viewHtml =
    store.viewMode === "table"
      ? renderProjectsTable(filtered, editable)
      : store.viewMode === "kanban"
        ? renderProjectsKanban(filtered, editable)
        : renderProjectsGrid(filtered, editable);

  $("#tab-projects").innerHTML = `
    <div class="page-header">
      <div>
        <h1>Projects</h1>
        <p>Filter, inspect milestones, drag across Kanban columns, and commit updates straight to Git.</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-sm" id="syncRepoStatsBtn" type="button">Sync GitHub Repo Stats</button>
        <button class="btn btn-primary btn-sm" id="newProjectBtn" type="button">+ New Project</button>
      </div>
    </div>

    <div class="toolbar">
      <div class="toolbar-group">
        <input class="input search-input" id="projSearch" type="search" placeholder="Search projects, tags…" value="${escapeHtml(f.search)}" />
        <select class="select" id="projStatusFilter" style="width:auto">
          <option value="all">All statuses</option>
          ${["planning", "active", "paused", "completed", "archived"]
            .map((s) => `<option value="${s}" ${f.status === s ? "selected" : ""}>${s}</option>`)
            .join("")}
        </select>
        <select class="select" id="projHealthFilter" style="width:auto">
          <option value="all">All health</option>
          ${["on-track", "at-risk", "blocked"]
            .map((h) => `<option value="${h}" ${f.health === h ? "selected" : ""}>${h}</option>`)
            .join("")}
        </select>
        <select class="select" id="projCategoryFilter" style="width:auto">
          <option value="all">All categories</option>
          ${categories.map((c) => `<option value="${escapeHtml(c)}" ${f.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
        </select>
        <select class="select" id="projSort" style="width:auto">
          <option value="priority" ${f.sort === "priority" ? "selected" : ""}>Sort: Priority</option>
          <option value="updated" ${f.sort === "updated" ? "selected" : ""}>Sort: Recently updated</option>
          <option value="progress" ${f.sort === "progress" ? "selected" : ""}>Sort: Progress</option>
          <option value="name" ${f.sort === "name" ? "selected" : ""}>Sort: Name</option>
        </select>
        ${f.tag ? `<button class="tag" id="clearTagFilterBtn" type="button">#${escapeHtml(f.tag)} ✕</button>` : ""}
      </div>

      <div class="segmented" role="group" aria-label="View mode">
        ${["grid", "table", "kanban"]
          .map((mode) => `<button data-view-mode="${mode}" class="${store.viewMode === mode ? "active" : ""}" type="button">${mode.charAt(0).toUpperCase() + mode.slice(1)}</button>`)
          .join("")}
      </div>
    </div>

    ${filtered.length ? viewHtml : `<div class="card empty-state">No projects match your current filters.</div>`}
  `;

  $("#projSearch")?.addEventListener("input", (e) => {
    store.filters.search = e.target.value;
    renderProjects();
    const input = $("#projSearch");
    input?.focus();
    input?.setSelectionRange(e.target.value.length, e.target.value.length);
  });
  $("#projStatusFilter")?.addEventListener("change", (e) => { store.filters.status = e.target.value; renderProjects(); });
  $("#projHealthFilter")?.addEventListener("change", (e) => { store.filters.health = e.target.value; renderProjects(); });
  $("#projCategoryFilter")?.addEventListener("change", (e) => { store.filters.category = e.target.value; renderProjects(); });
  $("#projSort")?.addEventListener("change", (e) => { store.filters.sort = e.target.value; renderProjects(); });
  $("#clearTagFilterBtn")?.addEventListener("click", () => { store.filters.tag = ""; renderProjects(); });
  $("#newProjectBtn")?.addEventListener("click", () => {
    if (!requireEditSession()) return;
    openProjectModal(null);
  });
  $("#syncRepoStatsBtn")?.addEventListener("click", syncLinkedRepoStats);

  // Kanban drag-and-drop wiring
  if (store.viewMode === "kanban" && editable) {
    $$(".kanban-card").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", card.dataset.projectId);
      });
    });
    $$(".kanban-col").forEach((col) => {
      col.addEventListener("dragover", (e) => {
        e.preventDefault();
        col.classList.add("drag-over");
      });
      col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
      col.addEventListener("drop", (e) => {
        e.preventDefault();
        col.classList.remove("drag-over");
        const pid = e.dataTransfer.getData("text/plain");
        const newStatus = col.dataset.status;
        const proj = store.data.projectsDoc.projects.find((p) => p.id === pid);
        if (proj && proj.status !== newStatus) {
          proj.status = newStatus;
          if (newStatus === "completed") proj.progress = 100;
          proj.updatedAt = new Date().toISOString().slice(0, 10);
          markDirty(store, "projects");
          appendUpdate(store, {
            projectId: proj.id,
            type: "status",
            summary: `Moved ${proj.name} to ${newStatus}.`,
          });
          toast(`Moved "${proj.name}" to ${newStatus}.`, "success");
          renderAll();
        }
      });
    });
  }
}

function renderProjectsGrid(list, editable) {
  return `
    <div class="projects-grid">
      ${list
        .map((p) => {
          const doneMs = (p.milestones || []).filter((m) => m.done).length;
          const totalMs = (p.milestones || []).length;
          return `
            <article class="project-card">
              <div class="project-card-top">
                <div>
                  <h3>${escapeHtml(p.name)}</h3>
                  <span class="faint mono" style="font-size:11px">${escapeHtml(p.category)} · ${escapeHtml(p.id)}</span>
                </div>
                <span class="badge badge-${p.priority.toLowerCase()}">${escapeHtml(p.priority)}</span>
              </div>
              <p>${escapeHtml(p.summary)}</p>
              <div class="badge-row">
                <span class="badge badge-${p.status}"><span class="badge-dot"></span>${escapeHtml(p.status)}</span>
                <span class="badge badge-${p.health}">${escapeHtml(p.health)}</span>
                ${p.visibility === "internal" ? `<span class="badge badge-archived">internal</span>` : ""}
                ${(p.adrIds || []).length ? `<span class="badge badge-info">${p.adrIds.length} ADR${p.adrIds.length > 1 ? "s" : ""}</span>` : ""}
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px">
                  <span class="muted">Progress</span>
                  <span class="mono"><strong>${p.progress}%</strong> · ${doneMs}/${totalMs} milestones</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${p.progress}%"></div></div>
              </div>
              <div class="badge-row">
                ${(p.tags || [])
                  .slice(0, 4)
                  .map((t) => `<button class="tag" data-filter-tag="${escapeHtml(t)}" type="button">#${escapeHtml(t)}</button>`)
                  .join("")}
              </div>
              <div class="project-meta-row">
                <span>Updated ${relativeDate(p.updatedAt)}${p.repo ? ` · <a href="https://github.com/${escapeHtml(p.repo)}" target="_blank" rel="noopener">${escapeHtml(p.repo)}</a>` : ""}</span>
                <button class="btn btn-sm" data-edit-project="${escapeHtml(p.id)}" type="button">${editable ? "Edit" : "Details"}</button>
              </div>
            </article>`;
        })
        .join("")}
    </div>`;
}

function renderProjectsTable(list, editable) {
  return `
    <div class="card table-wrap" style="padding:0">
      <table class="data-table">
        <thead>
          <tr>
            <th>Project</th>
            <th>Status</th>
            <th>Health</th>
            <th>Priority</th>
            <th>Progress</th>
            <th>Milestones</th>
            <th>Updated</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map((p) => {
              const done = (p.milestones || []).filter((m) => m.done).length;
              return `
                <tr>
                  <td>
                    <strong>${escapeHtml(p.name)}</strong>
                    <div class="faint mono" style="font-size:11px">${escapeHtml(p.category)}${p.repo ? ` · ${escapeHtml(p.repo)}` : ""}</div>
                  </td>
                  <td><span class="badge badge-${p.status}">${escapeHtml(p.status)}</span></td>
                  <td><span class="badge badge-${p.health}">${escapeHtml(p.health)}</span></td>
                  <td><span class="badge badge-${p.priority.toLowerCase()}">${escapeHtml(p.priority)}</span></td>
                  <td style="min-width:130px">
                    <div style="display:flex;align-items:center;gap:8px">
                      <div class="progress-track" style="flex:1"><div class="progress-fill" style="width:${p.progress}%"></div></div>
                      <span class="mono" style="font-size:11.5px">${p.progress}%</span>
                    </div>
                  </td>
                  <td class="mono">${done}/${(p.milestones || []).length}</td>
                  <td class="faint">${relativeDate(p.updatedAt)}</td>
                  <td><button class="btn btn-sm" data-edit-project="${escapeHtml(p.id)}" type="button">${editable ? "Edit" : "View"}</button></td>
                </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderProjectsKanban(list, editable) {
  const cols = ["planning", "active", "paused", "completed"];
  return `
    ${!editable ? `<div class="banner banner-info">Sign in or enable Sandbox Mode to drag cards between status columns.</div>` : ""}
    <div class="kanban-board">
      ${cols
        .map((status) => {
          const items = list.filter((p) => p.status === status);
          return `
            <div class="kanban-col" data-status="${status}">
              <div class="kanban-col-head">
                <span>${status}</span>
                <span class="mono">${items.length}</span>
              </div>
              ${items
                .map(
                  (p) => `
                    <div class="kanban-card" draggable="${editable}" data-project-id="${escapeHtml(p.id)}">
                      <div style="display:flex;justify-content:space-between;gap:6px;align-items:flex-start">
                        <h4>${escapeHtml(p.name)}</h4>
                        <span class="badge badge-${p.priority.toLowerCase()}">${escapeHtml(p.priority)}</span>
                      </div>
                      <div class="badge-row">
                        <span class="badge badge-${p.health}">${escapeHtml(p.health)}</span>
                        <span class="faint mono" style="font-size:11px">${p.progress}%</span>
                      </div>
                      <div class="progress-track"><div class="progress-fill" style="width:${p.progress}%"></div></div>
                      <div style="display:flex;justify-content:space-between;align-items:center">
                        <span class="faint" style="font-size:11px">${relativeDate(p.updatedAt)}</span>
                        <button class="btn btn-ghost btn-sm" data-edit-project="${escapeHtml(p.id)}" type="button">Open</button>
                      </div>
                    </div>`
                )
                .join("") || `<div class="empty-state" style="padding:18px 8px">Drop here</div>`}
            </div>`;
        })
        .join("")}
    </div>`;
}

/* ---------- Tab 3: ADRs ---------- */
function renderAdrs() {
  const adrs = store.data.adrsDoc.adrs || [];
  const f = store.filters;
  const filtered = adrs.filter((a) => {
    if (f.adrStatus !== "all" && a.status !== f.adrStatus) return false;
    if (f.adrProject !== "all" && !(a.projects || []).includes(f.adrProject)) return false;
    return true;
  });

  const selected = filtered.find((a) => a.id === store.selectedAdrId) || filtered[0] || null;
  if (selected) store.selectedAdrId = selected.id;
  const editable = canEdit(store);

  $("#tab-adrs").innerHTML = `
    <div class="page-header">
      <div>
        <h1>Architecture Decision Records</h1>
        <p>Versioned MADR Markdown files in <code class="mono">docs/adr/</code> indexed automatically into <code class="mono">data/adrs.json</code>.</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-primary btn-sm" id="newAdrBtn" type="button">+ New ADR</button>
      </div>
    </div>

    <div class="toolbar">
      <div class="toolbar-group">
        <select class="select" id="adrStatusFilter" style="width:auto">
          <option value="all">All statuses (${adrs.length})</option>
          ${["accepted", "proposed", "deprecated", "superseded", "rejected"]
            .map((s) => `<option value="${s}" ${f.adrStatus === s ? "selected" : ""}>${s}</option>`)
            .join("")}
        </select>
        <select class="select" id="adrProjectFilter" style="width:auto">
          <option value="all">All projects</option>
          ${store.data.projectsDoc.projects
            .map((p) => `<option value="${escapeHtml(p.id)}" ${f.adrProject === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
            .join("")}
        </select>
      </div>
    </div>

    <div class="split-view">
      <div class="adr-list">
        ${filtered
          .map(
            (a) => `
              <button class="adr-item ${selected?.id === a.id ? "active" : ""}" data-select-adr="${escapeHtml(a.id)}" type="button">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%">
                  <span class="mono faint" style="font-size:11.5px">ADR-${escapeHtml(a.id)}</span>
                  <span class="badge badge-${a.status}">${escapeHtml(a.status)}</span>
                </div>
                <span class="adr-item-title">${escapeHtml(a.title)}</span>
                <span class="faint" style="font-size:11.5px">${escapeHtml(a.date || "")} · ${(a.projects || []).join(", ") || "portfolio"}</span>
              </button>`
          )
          .join("") || `<div class="card empty-state">No ADRs match filters.</div>`}
      </div>

      <div class="card">
        ${
          selected
            ? `
              <div class="card-header" style="flex-wrap:wrap">
                <div>
                  <span class="mono faint" style="font-size:11.5px">${escapeHtml(selected.path)}</span>
                  <div class="badge-row" style="margin-top:4px">
                    <span class="badge badge-${selected.status}">${escapeHtml(selected.status)}</span>
                    ${(selected.projects || []).map((pid) => `<span class="tag">${escapeHtml(pid)}</span>`).join("")}
                  </div>
                </div>
                <div class="header-actions">
                  ${
                    editable
                      ? `<select class="select" id="adrStatusSelect" style="width:auto;padding:5px 8px;font-size:12px">
                          ${["proposed", "accepted", "deprecated", "superseded", "rejected"]
                            .map((s) => `<option value="${s}" ${selected.status === s ? "selected" : ""}>Status: ${s}</option>`)
                            .join("")}
                        </select>`
                      : ""
                  }
                  <button class="btn btn-sm" id="downloadAdrBtn" type="button">Download .md</button>
                </div>
              </div>
              <div class="md-body">${renderMarkdownSafe(selected.content)}</div>
            `
            : `<div class="empty-state">Select an ADR to inspect or create a new decision record.</div>`
        }
      </div>
    </div>
  `;

  $("#adrStatusFilter")?.addEventListener("change", (e) => { store.filters.adrStatus = e.target.value; renderAdrs(); });
  $("#adrProjectFilter")?.addEventListener("change", (e) => { store.filters.adrProject = e.target.value; renderAdrs(); });
  $("#newAdrBtn")?.addEventListener("click", () => {
    if (!requireEditSession()) return;
    openAdrModal();
  });
  $("#downloadAdrBtn")?.addEventListener("click", () => {
    if (!selected) return;
    downloadFile(`${selected.slug}.md`, selected.content, "text/markdown");
  });
  $("#adrStatusSelect")?.addEventListener("change", (e) => {
    if (!selected || !requireEditSession()) return;
    const next = e.target.value;
    selected.status = next;
    selected.content = updateAdrStatusInMarkdown(selected.content, next);
    store.pendingAdrFiles[selected.path] = selected.content;
    recomputeAdrCounts(store);
    markDirty(store, "adrs");
    appendUpdate(store, {
      projectId: selected.projects?.[0] || "portfolio",
      type: "adr",
      summary: `Updated ADR-${selected.id} status to ${next}.`,
    });
    toast(`ADR-${selected.id} marked ${next}.`, "success");
    renderAll();
  });
}

/* ---------- Tab 4: Agent Console ---------- */
function renderAgent() {
  const queue = store.data.agentQueue;
  const proposals = queue.proposals || [];
  const pending = proposals.filter((p) => p.status === "pending");
  const resolved = proposals.filter((p) => p.status !== "pending");
  const runs = queue.runs || [];

  $("#tab-agent").innerHTML = `
    <div class="page-header">
      <div>
        <h1>Agent Console</h1>
        <p>Deterministic portfolio copilot + reviewable human-in-the-loop proposals backed by <code class="mono">agent-triage.yml</code>.</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-sm" id="runLocalAuditBtn" type="button">Run In-App Audit</button>
        <button class="btn btn-primary btn-sm" id="dispatchAgentCiBtn" type="button">Dispatch CI Agent Workflow</button>
      </div>
    </div>

    <div class="agent-layout">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Portfolio Copilot</h2>
          <span class="badge badge-info">Zero-key deterministic</span>
        </div>

        <div class="chip-row">
          <button class="chip" data-agent-prompt="audit portfolio health" type="button">Audit health</button>
          <button class="chip" data-agent-prompt="draft weekly digest" type="button">Weekly digest</button>
          <button class="chip" data-agent-prompt="find stale projects" type="button">Stale projects</button>
          <button class="chip" data-agent-prompt="create project Telemetry Collector" type="button">+ Plan new project</button>
          <button class="chip" data-agent-prompt="draft ADR for automated release checks" type="button">+ Draft ADR</button>
        </div>

        <div class="chat-log" id="agentChatLog">
          ${store.chat
            .map(
              (msg, idx) => `
                <div class="chat-msg ${msg.role}">
                  <div class="md-body">${renderMarkdownSafe(msg.text)}</div>
                  ${
                    msg.action?.kind === "open-adr-composer"
                      ? `<div style="margin-top:8px"><button class="btn btn-secondary btn-sm" data-agent-action="${idx}" type="button">Open ADR Composer</button></div>`
                      : msg.action?.kind === "stage-project"
                        ? `<div style="margin-top:8px"><button class="btn btn-primary btn-sm" data-agent-action="${idx}" type="button">Approve &amp; Stage Project</button></div>`
                        : ""
                  }
                  ${
                    msg.copyable
                      ? `<div style="margin-top:8px"><button class="btn btn-sm" data-copy-chat="${idx}" type="button">Copy Markdown</button></div>`
                      : ""
                  }
                </div>`
            )
            .join("")}
        </div>

        <form id="agentPromptForm" class="prompt-row">
          <input class="input" id="agentPromptInput" placeholder="Ask agent: audit health, draft weekly digest, create project X, draft ADR for Y…" />
          <button class="btn btn-primary" type="submit">Send</button>
        </form>
      </div>

      <div style="display:flex;flex-direction:column;gap:14px">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Proposal Queue (${pending.length} pending)</h2>
            <span class="faint" style="font-size:11.5px">Last audit: ${relativeDate(queue.lastRunAt)}</span>
          </div>
          <div class="proposal-list">
            ${
              pending
                .map(
                  (prop) => `
                    <div class="proposal-card ${escapeHtml(prop.severity)}">
                      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
                        <h4>${escapeHtml(prop.title)}</h4>
                        <span class="badge badge-${escapeHtml(prop.severity)}">${escapeHtml(prop.severity)}</span>
                      </div>
                      <p>${escapeHtml(prop.rationale)}</p>
                      <div class="header-actions">
                        <button class="btn btn-secondary btn-sm" data-approve-proposal="${escapeHtml(prop.id)}" type="button">Approve &amp; Stage</button>
                        <button class="btn btn-ghost btn-sm" data-dismiss-proposal="${escapeHtml(prop.id)}" type="button">Dismiss</button>
                      </div>
                    </div>`
                )
                .join("") || `<div class="empty-state" style="padding:18px">No pending agent proposals.</div>`
            }
          </div>
          ${
            resolved.length
              ? `<details style="margin-top:12px">
                  <summary class="muted" style="cursor:pointer;font-size:12px">Resolved proposals (${resolved.length})</summary>
                  <div class="proposal-list" style="margin-top:8px">
                    ${resolved
                      .slice(0, 6)
                      .map(
                        (r) => `<div class="proposal-card">
                          <div style="display:flex;justify-content:space-between;gap:8px">
                            <span style="font-size:12.5px">${escapeHtml(r.title)}</span>
                            <span class="badge badge-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
                          </div>
                        </div>`
                      )
                      .join("")}
                  </div>
                </details>`
              : ""
          }
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Recent Audit Runs</h2>
            <span class="mono faint" style="font-size:11.5px">${runs.length} logged</span>
          </div>
          <div class="timeline">
            ${runs
              .slice(0, 5)
              .map(
                (r) => `
                  <div class="timeline-item">
                    <span class="timeline-dot"></span>
                    <div>
                      <div style="font-size:12.5px">${escapeHtml(r.summary)}</div>
                      <div class="timeline-meta">
                        <span class="mono">${escapeHtml(r.agent)}</span>
                        <span>·</span>
                        <span>${escapeHtml(r.trigger)}</span>
                        <span>·</span>
                        <span>${relativeDate(r.startedAt)}</span>
                      </div>
                    </div>
                  </div>`
              )
              .join("") || `<div class="empty-state">No audit runs recorded yet.</div>`}
          </div>
        </div>
      </div>
    </div>
  `;

  const chatLog = $("#agentChatLog");
  if (chatLog) chatLog.scrollTop = chatLog.scrollHeight;

  $("#agentPromptForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#agentPromptInput");
    const prompt = input.value.trim();
    if (!prompt) return;
    input.value = "";
    handleAgentPrompt(prompt);
  });

  $("#runLocalAuditBtn")?.addEventListener("click", () => {
    const res = runDeterministicAudit({
      projects: store.data.projectsDoc.projects,
      adrs: store.data.adrsDoc.adrs,
      existingProposals: store.data.agentQueue.proposals,
    });
    store.data.agentQueue.proposals = res.proposals;
    store.data.agentQueue.runs.unshift(res.run);
    store.data.agentQueue.runs = store.data.agentQueue.runs.slice(0, 20);
    if (canEdit(store)) markDirty(store, "agent");
    toast(`Audit completed: ${res.findingsCount} active finding(s).`, "success");
    renderAll();
  });

  $("#dispatchAgentCiBtn")?.addEventListener("click", async () => {
    if (!isLiveSession(store)) {
      toast("Sign in with a GitHub PAT or Auth Broker to dispatch CI workflows.", "info");
      openAuthModal();
      return;
    }
    try {
      const wf = store.authConfig?.auth?.agentDispatchWorkflow || "agent-triage.yml";
      await dispatchWorkflow(store.session, {
        owner: store.repo.owner,
        repo: store.repo.name,
        workflow: wf,
        ref: store.repo.branch,
        inputs: { create_pr: "true" },
      });
      toast(`Dispatched ${wf} (PR mode enabled).`, "success");
    } catch (err) {
      toast(`Dispatch failed: ${err.message}`, "error");
    }
  });
}

function handleAgentPrompt(prompt) {
  store.chat.push({ role: "user", text: prompt });
  const metrics = getLiveMetrics(store);
  const res = interpretAgentPrompt(prompt, {
    projects: store.data.projectsDoc.projects,
    metrics,
    updates: store.data.updatesDoc.updates,
    adrs: store.data.adrsDoc.adrs,
    proposals: store.data.agentQueue.proposals,
    owner: store.repo.owner,
  });

  if (res.action?.kind === "apply-audit") {
    store.data.agentQueue.proposals = res.action.audit.proposals;
    store.data.agentQueue.runs.unshift(res.action.audit.run);
    if (canEdit(store)) markDirty(store, "agent");
  } else if (res.action?.kind === "run-audit") {
    const audit = runDeterministicAudit({
      projects: store.data.projectsDoc.projects,
      adrs: store.data.adrsDoc.adrs,
      existingProposals: store.data.agentQueue.proposals,
    });
    store.data.agentQueue.proposals = audit.proposals;
    store.data.agentQueue.runs.unshift(audit.run);
    if (canEdit(store)) markDirty(store, "agent");
  }

  store.chat.push({
    role: "agent",
    text: res.reply,
    action: res.action?.kind === "apply-audit" || res.action?.kind === "run-audit" ? null : res.action,
    copyable: res.copyable || null,
  });
  renderAll();
}

function approveProposal(id) {
  if (!requireEditSession()) return;
  const prop = store.data.agentQueue.proposals.find((p) => p.id === id);
  if (!prop) return;
  const action = prop.suggestedAction || {};

  if (action.kind === "draft-adr") {
    openAdrModal({
      title: action.title || `Decision for ${prop.projectId}`,
      projects: prop.projectId ? [prop.projectId] : [],
      context: prop.rationale,
    });
    prop.status = "approved";
    prop.resolvedAt = new Date().toISOString();
    markDirty(store, "agent");
    renderAll();
    return;
  }

  if (action.kind === "edit-project" && action.projectId) {
    const proj = store.data.projectsDoc.projects.find((p) => p.id === action.projectId);
    if (proj) openProjectModal(proj);
    return;
  }

  if (action.kind === "update-project" && action.projectId) {
    const proj = store.data.projectsDoc.projects.find((p) => p.id === action.projectId);
    if (proj) {
      Object.assign(proj, action.patch || {});
      proj.updatedAt = new Date().toISOString().slice(0, 10);
      markDirty(store, "projects");
      appendUpdate(store, {
        projectId: proj.id,
        type: "agent-approved",
        summary: action.note || `Approved agent proposal: ${prop.title}`,
      });
    }
  }

  prop.status = "approved";
  prop.resolvedAt = new Date().toISOString();
  markDirty(store, "agent");
  toast(`Approved & staged: ${prop.title}`, "success");
  renderAll();
}

function dismissProposal(id) {
  if (!requireEditSession()) return;
  const prop = store.data.agentQueue.proposals.find((p) => p.id === id);
  if (!prop) return;
  prop.status = "dismissed";
  prop.resolvedAt = new Date().toISOString();
  markDirty(store, "agent");
  toast("Dismissed proposal.", "info");
  renderAll();
}

/* ---------- Tab 5: Activity ---------- */
function renderActivity() {
  const updates = store.data.updatesDoc.updates || [];
  const projects = store.data.projectsDoc.projects || [];

  $("#tab-activity").innerHTML = `
    <div class="page-header">
      <div>
        <h1>Activity Log</h1>
        <p>Chronological record of project updates, milestone shifts, ADR changes, and approved agent actions.</p>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h2 class="card-title" style="margin-bottom:12px">Post Status Update</h2>
      <form id="newUpdateForm" class="form-grid">
        <div class="field">
          <label for="updProject">Project</label>
          <select class="select" id="updProject">
            <option value="portfolio">Portfolio (general)</option>
            ${projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="updType">Type</label>
          <select class="select" id="updType">
            <option value="progress">progress</option>
            <option value="milestone">milestone</option>
            <option value="planning">planning</option>
            <option value="status">status</option>
            <option value="blocker">blocker</option>
            <option value="adr">adr</option>
          </select>
        </div>
        <div class="field full">
          <label for="updSummary">Summary</label>
          <input class="input" id="updSummary" required placeholder="Shipped telemetry export endpoint and closed milestone m2…" />
        </div>
        <div class="full" style="display:flex;justify-content:flex-end">
          <button class="btn btn-primary btn-sm" type="submit">Stage Update Entry</button>
        </div>
      </form>
    </div>

    <div class="card">
      <div class="timeline">
        ${updates
          .map(
            (u) => `
              <div class="timeline-item">
                <span class="timeline-dot"></span>
                <div>
                  <div style="font-size:13.5px">${escapeHtml(u.summary)}</div>
                  <div class="timeline-meta">
                    <span class="badge badge-info">${escapeHtml(u.type || "progress")}</span>
                    <span class="mono">${escapeHtml(u.projectId)}</span>
                    <span>by ${escapeHtml(u.author)}</span>
                    <span>·</span>
                    <span>${escapeHtml((u.timestamp || "").replace("T", " ").slice(0, 16))} UTC</span>
                  </div>
                </div>
              </div>`
          )
          .join("") || `<div class="empty-state">No updates recorded yet.</div>`}
      </div>
    </div>
  `;

  $("#newUpdateForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!requireEditSession()) return;
    const projectId = $("#updProject").value;
    const type = $("#updType").value;
    const summary = $("#updSummary").value.trim();
    if (!summary) return;
    appendUpdate(store, { projectId, type, summary });
    const proj = store.data.projectsDoc.projects.find((p) => p.id === projectId);
    if (proj) {
      proj.updatedAt = new Date().toISOString().slice(0, 10);
      markDirty(store, "projects");
    }
    toast("Update staged.", "success");
    renderAll();
  });
}

/* ---------- Project Editor Modal ---------- */
function openProjectModal(existing) {
  const isNew = !existing;
  const editable = canEdit(store);
  const p = existing
    ? JSON.parse(JSON.stringify(existing))
    : {
        id: "",
        name: "",
        summary: "",
        status: "planning",
        health: "on-track",
        priority: "P2",
        category: "Platform",
        progress: 0,
        visibility: "public",
        owner: store.repo.owner,
        repo: "",
        url: "",
        tags: [],
        createdAt: new Date().toISOString().slice(0, 10),
        updatedAt: new Date().toISOString().slice(0, 10),
        targetDate: "",
        adrIds: [],
        milestones: [],
        metrics: { stars: 0, openIssues: 0, weeklyHours: 2, budgetUsedPct: 0 },
      };

  let milestones = [...(p.milestones || [])];

  const renderMilestones = (container) => {
    container.innerHTML = milestones
      .map(
        (m, idx) => `
          <div class="milestone-row ${m.done ? "done" : ""}">
            <input type="checkbox" data-ms-toggle="${idx}" ${m.done ? "checked" : ""} ${editable ? "" : "disabled"} />
            <span class="ms-title" style="flex:1">${escapeHtml(m.title)}</span>
            <span class="mono faint" style="font-size:11px">${escapeHtml(m.dueDate || "no date")}</span>
            ${editable ? `<button class="btn btn-ghost btn-sm" data-ms-del="${idx}" type="button">✕</button>` : ""}
          </div>`
      )
      .join("") || `<div class="faint" style="font-size:12px">No milestones added.</div>`;
  };

  openModal({
    title: isNew ? "Create New Project" : editable ? `Edit Project — ${p.name}` : p.name,
    wide: true,
    bodyHtml: `
      <div class="form-grid">
        <div class="field">
          <label for="pmName">Project Name</label>
          <input class="input" id="pmName" value="${escapeHtml(p.name)}" ${editable ? "" : "disabled"} placeholder="My Project" />
        </div>
        <div class="field">
          <label for="pmId">Slug ID</label>
          <input class="input mono" id="pmId" value="${escapeHtml(p.id)}" ${isNew && editable ? "" : "disabled"} placeholder="my-project" />
        </div>
        <div class="field full">
          <label for="pmSummary">Summary</label>
          <textarea class="textarea" id="pmSummary" ${editable ? "" : "disabled"} placeholder="Concise overview shown on the public dashboard">${escapeHtml(p.summary)}</textarea>
        </div>
        <div class="field">
          <label for="pmStatus">Status</label>
          <select class="select" id="pmStatus" ${editable ? "" : "disabled"}>
            ${["planning", "active", "paused", "completed", "archived"].map((s) => `<option value="${s}" ${p.status === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="pmHealth">Health</label>
          <select class="select" id="pmHealth" ${editable ? "" : "disabled"}>
            ${["on-track", "at-risk", "blocked"].map((h) => `<option value="${h}" ${p.health === h ? "selected" : ""}>${h}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="pmPriority">Priority</label>
          <select class="select" id="pmPriority" ${editable ? "" : "disabled"}>
            ${["P0", "P1", "P2", "P3"].map((pr) => `<option value="${pr}" ${p.priority === pr ? "selected" : ""}>${pr}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="pmCategory">Category</label>
          <input class="input" id="pmCategory" value="${escapeHtml(p.category)}" ${editable ? "" : "disabled"} />
        </div>
        <div class="field">
          <label for="pmProgress">Progress: <strong id="pmProgressVal">${p.progress}%</strong></label>
          <input type="range" id="pmProgress" min="0" max="100" value="${p.progress}" ${editable ? "" : "disabled"} />
        </div>
        <div class="field">
          <label for="pmVisibility">Visibility</label>
          <select class="select" id="pmVisibility" ${editable ? "" : "disabled"}>
            <option value="public" ${p.visibility === "public" ? "selected" : ""}>public</option>
            <option value="internal" ${p.visibility === "internal" ? "selected" : ""}>internal</option>
          </select>
        </div>
        <div class="field">
          <label for="pmRepo">GitHub Repository (optional)</label>
          <input class="input mono" id="pmRepo" value="${escapeHtml(p.repo || "")}" ${editable ? "" : "disabled"} placeholder="kreier/repo-name" />
        </div>
        <div class="field">
          <label for="pmUrl">Live URL (optional)</label>
          <input class="input" id="pmUrl" value="${escapeHtml(p.url || "")}" ${editable ? "" : "disabled"} placeholder="https://…" />
        </div>
        <div class="field">
          <label for="pmTags">Tags (comma separated)</label>
          <input class="input mono" id="pmTags" value="${escapeHtml((p.tags || []).join(", "))}" ${editable ? "" : "disabled"} />
        </div>
        <div class="field">
          <label for="pmTargetDate">Target Date</label>
          <input class="input" type="date" id="pmTargetDate" value="${escapeHtml(p.targetDate || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="field">
          <label for="pmHours">Est. Weekly Hours</label>
          <input class="input" type="number" step="0.5" min="0" id="pmHours" value="${p.metrics?.weeklyHours ?? 0}" ${editable ? "" : "disabled"} />
        </div>
        <div class="field">
          <label for="pmAdrs">Linked ADR IDs (comma separated)</label>
          <input class="input mono" id="pmAdrs" value="${escapeHtml((p.adrIds || []).join(", "))}" ${editable ? "" : "disabled"} placeholder="0001, 0002" />
        </div>
        <div class="field full">
          <label>Milestones</label>
          <div class="milestone-list" id="pmMilestones"></div>
          ${
            editable
              ? `<div style="display:flex;gap:8px;margin-top:8px">
                  <input class="input" id="pmNewMsTitle" placeholder="Add milestone…" style="flex:1" />
                  <input class="input" id="pmNewMsDate" type="date" style="width:160px" />
                  <button class="btn btn-sm" id="pmAddMsBtn" type="button">Add</button>
                </div>`
              : ""
          }
        </div>
      </div>
    `,
    footerHtml: editable
      ? `
        ${!isNew ? `<button class="btn btn-danger btn-sm" id="pmDeleteBtn" type="button" style="margin-right:auto">Delete Project</button>` : ""}
        <button class="btn btn-ghost btn-sm" id="pmCancelBtn" type="button">Cancel</button>
        <button class="btn btn-primary btn-sm" id="pmSaveBtn" type="button">${isNew ? "Stage Project" : "Stage Changes"}</button>
      `
      : `<button class="btn btn-sm" id="pmCancelBtn" type="button">Close</button>`,
    onMount(body, footer) {
      const msWrap = $("#pmMilestones", body);
      renderMilestones(msWrap);

      $("#pmProgress", body)?.addEventListener("input", (e) => {
        $("#pmProgressVal", body).textContent = `${e.target.value}%`;
      });
      if (isNew) {
        $("#pmName", body)?.addEventListener("input", (e) => {
          const idEl = $("#pmId", body);
          if (!idEl.dataset.touched) idEl.value = slugify(e.target.value);
        });
        $("#pmId", body)?.addEventListener("input", (e) => { e.target.dataset.touched = "1"; });
      }

      msWrap.addEventListener("click", (e) => {
        const del = e.target.closest("[data-ms-del]");
        if (del) {
          milestones.splice(Number(del.dataset.msDel), 1);
          renderMilestones(msWrap);
        }
      });
      msWrap.addEventListener("change", (e) => {
        const tog = e.target.closest("[data-ms-toggle]");
        if (tog) {
          milestones[Number(tog.dataset.msToggle)].done = tog.checked;
          renderMilestones(msWrap);
        }
      });
      $("#pmAddMsBtn", body)?.addEventListener("click", () => {
        const title = $("#pmNewMsTitle", body).value.trim();
        if (!title) return;
        milestones.push({
          id: `m-${Date.now().toString(36)}`,
          title,
          dueDate: $("#pmNewMsDate", body).value || null,
          done: false,
        });
        $("#pmNewMsTitle", body).value = "";
        $("#pmNewMsDate", body).value = "";
        renderMilestones(msWrap);
      });

      $("#pmCancelBtn", footer)?.addEventListener("click", closeModal);
      $("#pmDeleteBtn", footer)?.addEventListener("click", () => {
        store.data.projectsDoc.projects = store.data.projectsDoc.projects.filter((x) => x.id !== p.id);
        markDirty(store, "projects");
        appendUpdate(store, { projectId: "portfolio", type: "status", summary: `Removed project "${p.name}".` });
        closeModal();
        toast(`Deleted "${p.name}" (staged).`, "info");
        renderAll();
      });
      $("#pmSaveBtn", footer)?.addEventListener("click", () => {
        const name = $("#pmName", body).value.trim();
        const id = slugify($("#pmId", body).value.trim() || name);
        const summary = $("#pmSummary", body).value.trim();
        if (!name || !id || !summary) {
          toast("Name, ID, and summary are required.", "error");
          return;
        }
        if (isNew && store.data.projectsDoc.projects.some((x) => x.id === id)) {
          toast(`Project ID "${id}" already exists.`, "error");
          return;
        }
        const knownAdrs = new Set(store.data.adrsDoc.adrs.map((a) => a.id));
        const adrIds = $("#pmAdrs", body)
          .value.split(",")
          .map((s) => s.trim())
          .filter((s) => s && knownAdrs.has(s));

        const updated = {
          ...p,
          id,
          name,
          summary,
          status: $("#pmStatus", body).value,
          health: $("#pmHealth", body).value,
          priority: $("#pmPriority", body).value,
          category: $("#pmCategory", body).value.trim() || "General",
          progress: Number($("#pmProgress", body).value || 0),
          visibility: $("#pmVisibility", body).value,
          repo: $("#pmRepo", body).value.trim() || null,
          url: $("#pmUrl", body).value.trim() || null,
          tags: $("#pmTags", body).value.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean),
          targetDate: $("#pmTargetDate", body).value || null,
          updatedAt: new Date().toISOString().slice(0, 10),
          adrIds,
          milestones,
          metrics: {
            ...(p.metrics || {}),
            weeklyHours: Number($("#pmHours", body).value || 0),
          },
        };

        if (isNew) {
          store.data.projectsDoc.projects.unshift(updated);
          appendUpdate(store, { projectId: id, type: "planning", summary: `Created project "${name}".` });
        } else {
          const idx = store.data.projectsDoc.projects.findIndex((x) => x.id === p.id);
          if (idx >= 0) store.data.projectsDoc.projects[idx] = updated;
          appendUpdate(store, { projectId: id, type: "progress", summary: `Updated "${name}" (${updated.status}, ${updated.progress}%).` });
        }
        markDirty(store, "projects");
        closeModal();
        toast(`${isNew ? "Created" : "Updated"} "${name}" (staged).`, "success");
        renderAll();
      });
    },
  });
}

/* ---------- ADR Composer Modal ---------- */
function openAdrModal(draft = {}) {
  const nextId = nextAdrId(store.data.adrsDoc.adrs);
  openModal({
    title: `New Architecture Decision Record (ADR-${nextId})`,
    wide: true,
    bodyHtml: `
      <div class="form-grid">
        <div class="field full">
          <label for="adrTitle">Decision Title</label>
          <input class="input" id="adrTitle" value="${escapeHtml(draft.title || "")}" placeholder="Adopt Edge Caching for Metrics Endpoint" />
        </div>
        <div class="field">
          <label for="adrStatus">Status</label>
          <select class="select" id="adrStatus">
            <option value="proposed" ${(draft.status || "proposed") === "proposed" ? "selected" : ""}>proposed</option>
            <option value="accepted" ${draft.status === "accepted" ? "selected" : ""}>accepted</option>
          </select>
        </div>
        <div class="field">
          <label for="adrProjects">Linked Project IDs (comma separated)</label>
          <input class="input mono" id="adrProjects" value="${escapeHtml((draft.projects || []).join(", "))}" placeholder="projects-portal" />
        </div>
        <div class="field full">
          <label for="adrContext">Context &amp; Problem Statement</label>
          <textarea class="textarea" id="adrContext">${escapeHtml(draft.context || "")}</textarea>
        </div>
        <div class="field">
          <label for="adrDrivers">Decision Drivers (one per line)</label>
          <textarea class="textarea" id="adrDrivers">${escapeHtml(draft.drivers || "")}</textarea>
        </div>
        <div class="field">
          <label for="adrOptions">Considered Options (one per line)</label>
          <textarea class="textarea" id="adrOptions">${escapeHtml(draft.options || "")}</textarea>
        </div>
        <div class="field full">
          <label for="adrOutcome">Decision Outcome</label>
          <textarea class="textarea" id="adrOutcome" placeholder="Chosen option and rationale…">${escapeHtml(draft.outcome || "")}</textarea>
        </div>
        <div class="field">
          <label for="adrPos">Positive Consequences (one per line)</label>
          <textarea class="textarea" id="adrPos"></textarea>
        </div>
        <div class="field">
          <label for="adrNeg">Negative Consequences (one per line)</label>
          <textarea class="textarea" id="adrNeg"></textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-ghost btn-sm" id="adrCancelBtn" type="button">Cancel</button>
      <button class="btn btn-primary btn-sm" id="adrSaveBtn" type="button">Stage ADR-${nextId}</button>
    `,
    onMount(body, footer) {
      $("#adrCancelBtn", footer)?.addEventListener("click", closeModal);
      $("#adrSaveBtn", footer)?.addEventListener("click", () => {
        const title = $("#adrTitle", body).value.trim();
        if (!title) {
          toast("ADR title is required.", "error");
          return;
        }
        const projects = $("#adrProjects", body).value.split(",").map((s) => s.trim()).filter(Boolean);
        const content = buildAdrMarkdown({
          id: nextId,
          title,
          status: $("#adrStatus", body).value,
          deciders: store.session?.user || store.repo.owner,
          projects,
          context: $("#adrContext", body).value,
          drivers: $("#adrDrivers", body).value,
          options: $("#adrOptions", body).value,
          outcome: $("#adrOutcome", body).value,
          positives: $("#adrPos", body).value,
          negatives: $("#adrNeg", body).value,
        });
        const rec = createAdrRecord(
          { id: nextId, title, status: $("#adrStatus", body).value, projects, content },
          store.data.adrsDoc.adrs
        );
        store.data.adrsDoc.adrs.unshift(rec);
        store.pendingAdrFiles[rec.path] = rec.content;
        recomputeAdrCounts(store);
        markDirty(store, "adrs");
        store.selectedAdrId = rec.id;

        // Auto-link ADR onto referenced projects
        for (const pid of projects) {
          const proj = store.data.projectsDoc.projects.find((p) => p.id === pid);
          if (proj) {
            proj.adrIds = [...new Set([...(proj.adrIds || []), rec.id])];
            markDirty(store, "projects");
          }
        }
        appendUpdate(store, {
          projectId: projects[0] || "portfolio",
          type: "adr",
          summary: `Drafted ADR-${rec.id}: ${rec.title} (${rec.status}).`,
        });
        store.tab = "adrs";
        closeModal();
        toast(`Staged ${rec.path}`, "success");
        renderAll();
      });
    },
  });
}

/* ---------- Auth Modal (Repo Secrets + PAT + Broker + Sandbox) ---------- */
function requireEditSession() {
  if (canEdit(store)) return true;
  toast("Sign in or enable Sandbox Mode to edit projects.", "info");
  openAuthModal();
  return false;
}

function openAuthModal() {
  if (store.session && store.session.mode !== "sandbox") {
    clearSession();
    store.session = null;
    toast("Signed out. Session credentials cleared.", "info");
    renderAll();
    return;
  }

  const auth = store.authConfig?.auth || {};
  const gateConfigured = Boolean(auth.passcodeConfigured);
  const vaultAvailable = hasEncryptedVault();
  let mode = store.session?.mode === "sandbox" ? "pat" : auth.proxyUrl ? "broker" : "pat";

  const renderBody = () => `
    <div class="auth-tabs">
      <button class="btn btn-sm ${mode === "pat" ? "btn-secondary" : "btn-ghost"}" data-auth-mode="pat" type="button">GitHub PAT${gateConfigured ? " + Secret Gate" : ""}</button>
      <button class="btn btn-sm ${mode === "broker" ? "btn-secondary" : "btn-ghost"}" data-auth-mode="broker" type="button">Auth Broker (Secret Login)</button>
      <button class="btn btn-sm ${mode === "sandbox" ? "btn-secondary" : "btn-ghost"}" data-auth-mode="sandbox" type="button">Sandbox Mode</button>
    </div>

    ${
      mode === "pat"
        ? `
          <div class="banner banner-info" style="margin:0">
            <strong>Security note:</strong> ${
              gateConfigured
                ? `Repository secret gate is <strong>active</strong> (PBKDF2-SHA256). Passcode unlocks editing; your Fine-Grained PAT authorizes GitHub API commits.`
                : `No <code>ADMIN_PASSCODE</code> secret synced yet. You can still sign in directly with a Fine-Grained PAT scoped only to <code>${escapeHtml(store.repo.owner)}/${escapeHtml(store.repo.name)}</code>.`
            }
          </div>
          ${
            gateConfigured
              ? `<div class="field">
                  <label for="authPasscode">Admin Passcode (from repo secret)</label>
                  <input class="input" type="password" id="authPasscode" autocomplete="current-password" placeholder="Verified locally via PBKDF2-SHA256" />
                </div>`
              : ""
          }
          ${
            vaultAvailable
              ? `<div class="field">
                  <label for="authVaultUnlock">Unlock Saved Encrypted PAT (optional)</label>
                  <div style="display:flex;gap:8px">
                    <input class="input" type="password" id="authVaultUnlock" placeholder="Vault passphrase" />
                    <button class="btn btn-sm" id="unlockVaultBtn" type="button">Unlock</button>
                    <button class="btn btn-ghost btn-sm" id="clearVaultBtn" type="button">Forget</button>
                  </div>
                </div>`
              : ""
          }
          <div class="field">
            <label for="authPat">Fine-Grained GitHub PAT</label>
            <input class="input mono" type="password" id="authPat" autocomplete="off" placeholder="github_pat_…" />
            <span class="field-hint">Permissions: Contents (RW), Pull requests (RW), Actions (RW) on ${escapeHtml(store.repo.owner)}/${escapeHtml(store.repo.name)} only.</span>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-muted);cursor:pointer">
            <input type="checkbox" id="authRememberVault" />
            Encrypt and remember PAT in this browser (AES-256-GCM)
          </label>
          <div class="field hidden" id="vaultPassWrap">
            <label for="authVaultPass">Passphrase to encrypt local vault</label>
            <input class="input" type="password" id="authVaultPass" placeholder="Choose a strong passphrase" />
          </div>
        `
        : mode === "broker"
          ? `
            <p class="muted" style="margin:0">Sign in using only your admin username and passcode backed by an optional serverless auth broker (see <code>broker/cloudflare-worker.js</code>). The GitHub token never touches the browser.</p>
            <div class="field">
              <label for="brokerUrl">Broker URL</label>
              <input class="input mono" id="brokerUrl" value="${escapeHtml(auth.proxyUrl || "")}" placeholder="https://projects-broker.your-name.workers.dev" />
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="brokerUser">Username</label>
                <input class="input" id="brokerUser" value="${escapeHtml(auth.adminUsername || store.repo.owner)}" />
              </div>
              <div class="field">
                <label for="brokerPass">Passcode</label>
                <input class="input" type="password" id="brokerPass" />
              </div>
            </div>
          `
          : `
            <p class="muted" style="margin:0">Test every editing feature — create projects, drag Kanban cards, draft ADRs, approve agent proposals, and inspect exact commit diffs — stored locally in your browser with zero credentials.</p>
            ${
              store.session?.mode === "sandbox"
                ? `<div class="banner banner-warn" style="margin:0">Sandbox Mode is currently active. Exit to return to public read-only mode.</div>`
                : ""
            }
          `
    }
    <div id="authError" class="banner banner-error hidden" style="margin:0"></div>
  `;

  const mountModal = () => {
    openModal({
      title: "Sign In to Manage Projects",
      bodyHtml: renderBody(),
      footerHtml: `
        <button class="btn btn-ghost btn-sm" id="authCancelBtn" type="button">Cancel</button>
        ${
          mode === "sandbox" && store.session?.mode === "sandbox"
            ? `<button class="btn btn-danger btn-sm" id="authExitSandboxBtn" type="button">Exit Sandbox</button>`
            : `<button class="btn btn-primary btn-sm" id="authSubmitBtn" type="button">${mode === "sandbox" ? "Enable Sandbox Mode" : "Sign In"}</button>`
        }
      `,
      onMount(body, footer) {
        $$("[data-auth-mode]", body).forEach((b) => {
          b.addEventListener("click", () => {
            mode = b.dataset.authMode;
            mountModal();
          });
        });

        $("#authRememberVault", body)?.addEventListener("change", (e) => {
          $("#vaultPassWrap", body)?.classList.toggle("hidden", !e.target.checked);
        });

        $("#clearVaultBtn", body)?.addEventListener("click", () => {
          clearEncryptedVault();
          toast("Cleared local encrypted vault.", "info");
          mountModal();
        });

        $("#unlockVaultBtn", body)?.addEventListener("click", async () => {
          const errEl = $("#authError", body);
          try {
            const pat = await unlockPatFromVault($("#authVaultUnlock", body).value);
            $("#authPat", body).value = pat;
            errEl.classList.add("hidden");
            toast("PAT unlocked from encrypted browser vault.", "success");
          } catch (err) {
            errEl.textContent = err.message;
            errEl.classList.remove("hidden");
          }
        });

        $("#authCancelBtn", footer)?.addEventListener("click", closeModal);
        $("#authExitSandboxBtn", footer)?.addEventListener("click", () => {
          clearSession();
          clearSandbox();
          store.session = null;
          discardChanges(store);
          closeModal();
          toast("Exited Sandbox Mode.", "info");
          renderAll();
        });

        $("#authSubmitBtn", footer)?.addEventListener("click", async () => {
          const errEl = $("#authError", body);
          const btn = $("#authSubmitBtn", footer);
          errEl.classList.add("hidden");

          try {
            if (mode === "sandbox") {
              store.session = { mode: "sandbox", user: "sandbox" };
              saveSession(store.session);
              closeModal();
              toast("Sandbox Mode enabled. Edits stay local until exported or committed.", "success");
              renderAll();
              return;
            }

            btn.disabled = true;
            btn.textContent = "Verifying…";

            if (mode === "broker") {
              const session = await loginWithBroker({
                proxyUrl: $("#brokerUrl", body).value.trim(),
                username: $("#brokerUser", body).value.trim(),
                passcode: $("#brokerPass", body).value,
              });
              store.session = session;
              saveSession(session);
              closeModal();
              toast(`Signed in via Auth Broker as ${session.user}.`, "success");
              await loadAllData({ fromGitHubApi: true });
              return;
            }

            // PAT + optional repo secret passcode gate
            if (gateConfigured) {
              const ok = await verifyRepoSecretPasscode($("#authPasscode", body).value, store.authConfig);
              if (!ok) throw new Error("Invalid admin passcode (does not match repository secret verifier).");
            }
            const pat = $("#authPat", body).value.trim();
            if (!pat) throw new Error("Please enter a Fine-Grained GitHub PAT.");
            const { user, canPush } = await verifyPatAndRepo(pat, store.repo.owner, store.repo.name);
            if (!canPush) {
              throw new Error(`Authenticated as ${user.login}, but token lacks push access to ${store.repo.owner}/${store.repo.name}.`);
            }
            if (auth.adminUsername && user.login.toLowerCase() !== auth.adminUsername.toLowerCase()) {
              throw new Error(`Signed in as "${user.login}", which does not match ADMIN_USERNAME ("${auth.adminUsername}").`);
            }

            if ($("#authRememberVault", body)?.checked) {
              const pass = $("#authVaultPass", body).value;
              if (!pass || pass.length < 8) throw new Error("Vault passphrase must be at least 8 characters.");
              await savePatToVault(pat, pass, user.login);
            }

            store.session = { mode: "pat", user: user.login, token: pat };
            saveSession(store.session);
            closeModal();
            toast(`Signed in as ${user.login} (live commits enabled).`, "success");
            await loadAllData({ fromGitHubApi: true });
          } catch (err) {
            errEl.textContent = err.message;
            errEl.classList.remove("hidden");
            btn.disabled = false;
            btn.textContent = "Sign In";
          }
        });
      },
    });
  };

  mountModal();
}

/* ---------- Commit / PR / Diff Modals ---------- */
function openDiffModal() {
  openModal({
    title: "Staged Repository Changes",
    wide: true,
    bodyHtml: `<div class="diff-box">${escapeHtml(buildDiffSummary(store))}</div>`,
    footerHtml: `<button class="btn btn-sm" id="diffCloseBtn" type="button">Close</button>`,
    onMount(_b, f) { $("#diffCloseBtn", f)?.addEventListener("click", closeModal); },
  });
}

function openCommitModal(asPr = false) {
  if (!isLiveSession(store)) {
    openAuthModal();
    return;
  }
  const files = getStagedFiles(store);
  const defaultMsg = asPr
    ? `chore(portal): update ${files.length} portfolio file(s)`
    : `chore(portal): save ${files.length} portfolio update(s)`;

  openModal({
    title: asPr ? "Open Pull Request" : `Commit to ${store.repo.branch}`,
    bodyHtml: `
      <div class="field">
        <label for="commitMsg">${asPr ? "Pull Request Title" : "Commit Message"}</label>
        <input class="input mono" id="commitMsg" value="${escapeHtml(defaultMsg)}" />
      </div>
      <div class="field">
        <label>Files to ${asPr ? "include in PR" : "commit"} (${files.length})</label>
        <div class="diff-box">${escapeHtml(buildDiffSummary(store))}</div>
      </div>
      <div id="commitErr" class="banner banner-error hidden" style="margin:0"></div>
    `,
    footerHtml: `
      <button class="btn btn-ghost btn-sm" id="commitCancelBtn" type="button">Cancel</button>
      <button class="btn btn-primary btn-sm" id="commitConfirmBtn" type="button">${asPr ? "Create Branch & Open PR" : "Commit Now"}</button>
    `,
    onMount(body, footer) {
      $("#commitCancelBtn", footer)?.addEventListener("click", closeModal);
      $("#commitConfirmBtn", footer)?.addEventListener("click", async () => {
        const msg = $("#commitMsg", body).value.trim() || defaultMsg;
        const btn = $("#commitConfirmBtn", footer);
        const errEl = $("#commitErr", body);
        errEl.classList.add("hidden");
        btn.disabled = true;
        btn.textContent = asPr ? "Creating PR…" : "Committing…";
        try {
          if (asPr) {
            const res = await createPullRequestWithFiles(store.session, {
              owner: store.repo.owner,
              repo: store.repo.name,
              baseBranch: store.repo.branch,
              title: msg,
              body: `Submitted from GitHub Pages Projects Control Plane.\n\n${buildDiffSummary(store)}`,
              files,
            });
            closeModal();
            toast(`Opened PR #${res.prNumber}!`, "success");
            window.open(res.prUrl, "_blank", "noopener");
          } else {
            await commitFilesDirect(store.session, {
              owner: store.repo.owner,
              repo: store.repo.name,
              branch: store.repo.branch,
              message: msg,
              files,
            });
            snapshotBaseline(store);
            closeModal();
            toast(`Committed ${files.length} file(s) to ${store.repo.branch}. Pages rebuild will start shortly.`, "success");
            renderAll();
          }
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
          btn.disabled = false;
          btn.textContent = asPr ? "Create Branch & Open PR" : "Commit Now";
        }
      });
    },
  });
}

/* ---------- Settings & Workflows Modal ---------- */
function openSettingsModal() {
  const auth = store.authConfig?.auth || {};
  const live = isLiveSession(store);
  openModal({
    title: "Repository, Secrets & Workflows",
    wide: true,
    bodyHtml: `
      <div class="form-grid">
        <div class="card" style="padding:14px">
          <h3 class="card-title" style="margin-bottom:8px">Connected Repository</h3>
          <div style="font-size:12.5px;display:flex;flex-direction:column;gap:5px">
            <span><strong>Version:</strong> <a class="mono" href="https://github.com/${escapeHtml(store.repo.owner)}/${escapeHtml(store.repo.name)}/releases/tag/v${escapeHtml(store.version || APP_VERSION)}" target="_blank" rel="noopener">v${escapeHtml(store.version || APP_VERSION)}</a></span>
            <span><strong>Repo:</strong> <code class="mono">${escapeHtml(store.repo.owner)}/${escapeHtml(store.repo.name)}</code></span>
            <span><strong>Branch:</strong> <code class="mono">${escapeHtml(store.repo.branch)}</code></span>
            <span><strong>Auth Mode:</strong> <code class="mono">${escapeHtml(auth.mode || "pat-with-optional-secret-gate")}</code></span>
            <span><strong>Admin Allowlist:</strong> <code class="mono">${escapeHtml(auth.adminUsername || store.repo.owner)}</code></span>
            <span><strong>Repo Secret Gate:</strong> ${auth.passcodeConfigured ? `<span class="badge badge-accepted">configured</span>` : `<span class="badge badge-paused">not synced</span>`}</span>
          </div>
        </div>

        <div class="card" style="padding:14px">
          <h3 class="card-title" style="margin-bottom:8px">Trigger GitHub Actions</h3>
          <div style="display:flex;flex-direction:column;gap:8px">
            <button class="btn btn-sm" data-dispatch-wf="agent-triage.yml" type="button" ${live ? "" : "disabled"}>Run agent-triage.yml</button>
            <button class="btn btn-sm" data-dispatch-wf="sync-auth-config.yml" type="button" ${live ? "" : "disabled"}>Run sync-auth-config.yml</button>
            <button class="btn btn-sm" data-dispatch-wf="pages.yml" type="button" ${live ? "" : "disabled"}>Rebuild pages.yml</button>
            ${!live ? `<span class="faint" style="font-size:11.5px">Sign in with PAT or Auth Broker to dispatch workflows.</span>` : ""}
          </div>
        </div>
      </div>

      <div class="card" style="padding:14px">
        <h3 class="card-title" style="margin-bottom:8px">Repository Secrets Setup</h3>
        <p class="muted" style="margin:0 0 8px;font-size:12.5px">
          Add these under <em>GitHub → Settings → Secrets and variables → Actions</em>, then run <code>sync-auth-config.yml</code>:
        </p>
        <ul style="margin:0;padding-left:20px;font-size:12.5px;color:var(--text-muted)">
          <li><code>ADMIN_USERNAME</code> — GitHub username permitted to sign in.</li>
          <li><code>ADMIN_PASSCODE</code> — Secret passcode hashed with PBKDF2-SHA256 (never exposed in plaintext).</li>
          <li><code>ADMIN_PASSWORD_HASH</code> — Optional pre-hashed alternative (<code>salt_b64:hex</code> or SHA-256 hex).</li>
          <li><code>AUTH_PROXY_URL</code> — Optional Cloudflare Worker URL (<code>broker/cloudflare-worker.js</code>).</li>
        </ul>
      </div>
    `,
    footerHtml: `<button class="btn btn-sm" id="settingsCloseBtn" type="button">Close</button>`,
    onMount(body, footer) {
      $("#settingsCloseBtn", footer)?.addEventListener("click", closeModal);
      $$("[data-dispatch-wf]", body).forEach((btn) => {
        btn.addEventListener("click", async () => {
          const wf = btn.dataset.dispatchWf;
          try {
            await dispatchWorkflow(store.session, {
              owner: store.repo.owner,
              repo: store.repo.name,
              workflow: wf,
              ref: store.repo.branch,
            });
            toast(`Dispatched ${wf}.`, "success");
          } catch (err) {
            toast(`Failed to dispatch ${wf}: ${err.message}`, "error");
          }
        });
      });
    },
  });
}

/* ---------- Helper Actions ---------- */
async function syncLinkedRepoStats() {
  const withRepos = store.data.projectsDoc.projects.filter((p) => p.repo);
  if (!withRepos.length) {
    toast("No projects have a GitHub repository slug set.", "info");
    return;
  }
  let updated = 0;
  for (const p of withRepos) {
    const stats = await fetchPublicRepoStats(p.repo).catch(() => null);
    if (stats) {
      p.metrics = { ...(p.metrics || {}), stars: stats.stars, openIssues: stats.openIssues };
      if (!p.url && stats.url) p.url = stats.url;
      updated += 1;
    }
  }
  if (updated > 0 && canEdit(store)) {
    markDirty(store, "projects");
    toast(`Synced stats for ${updated} linked repo(s) (staged).`, "success");
  } else {
    toast(`Fetched live stats for ${updated} repo(s). Sign in to save.`, "info");
  }
  renderAll();
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}

/* ---------- Render All & Global Event Delegation ---------- */
function renderAll() {
  renderChrome();
  renderOverview();
  renderProjects();
  renderAdrs();
  renderAgent();
  renderActivity();
}

function wireEvents() {
  $("#brandHomeBtn")?.addEventListener("click", () => { store.tab = "overview"; renderChrome(); });
  $("#themeToggleBtn")?.addEventListener("click", toggleTheme);
  $("#authBtn")?.addEventListener("click", openAuthModal);
  $("#settingsBtn")?.addEventListener("click", openSettingsModal);
  $("#syncBtn")?.addEventListener("click", () => loadAllData({ fromGitHubApi: isLiveSession(store) }));
  $("#modalCloseBtn")?.addEventListener("click", closeModal);
  $("#modalBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#modalBackdrop").classList.contains("hidden")) closeModal();
  });

  $("#viewDiffBtn")?.addEventListener("click", openDiffModal);
  $("#discardBtn")?.addEventListener("click", () => {
    discardChanges(store);
    toast("Discarded pending changes.", "info");
    renderAll();
  });
  $("#commitBtn")?.addEventListener("click", () => openCommitModal(false));
  $("#openPrBtn")?.addEventListener("click", () => openCommitModal(true));

  $$(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.tab = btn.dataset.tab;
      renderChrome();
    });
  });

  // Delegated click handler for dynamic elements
  document.body.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-goto-tab]");
    if (tabBtn) {
      store.tab = tabBtn.dataset.gotoTab;
      renderChrome();
      return;
    }

    const viewBtn = e.target.closest("[data-view-mode]");
    if (viewBtn) {
      store.viewMode = viewBtn.dataset.viewMode;
      renderProjects();
      return;
    }

    const tagBtn = e.target.closest("[data-filter-tag]");
    if (tagBtn) {
      store.filters.tag = tagBtn.dataset.filterTag;
      store.tab = "projects";
      renderAll();
      return;
    }

    const editBtn = e.target.closest("[data-edit-project]");
    if (editBtn) {
      const proj = store.data.projectsDoc.projects.find((p) => p.id === editBtn.dataset.editProject);
      if (proj) openProjectModal(proj);
      return;
    }

    const adrBtn = e.target.closest("[data-select-adr]");
    if (adrBtn) {
      store.selectedAdrId = adrBtn.dataset.selectAdr;
      renderAdrs();
      return;
    }

    const promptBtn = e.target.closest("[data-agent-prompt]");
    if (promptBtn) {
      handleAgentPrompt(promptBtn.dataset.agentPrompt);
      return;
    }

    const approveBtn = e.target.closest("[data-approve-proposal]");
    if (approveBtn) {
      approveProposal(approveBtn.dataset.approveProposal);
      return;
    }

    const dismissBtn = e.target.closest("[data-dismiss-proposal]");
    if (dismissBtn) {
      dismissProposal(dismissBtn.dataset.dismissProposal);
      return;
    }

    const agentActBtn = e.target.closest("[data-agent-action]");
    if (agentActBtn) {
      const msg = store.chat[Number(agentActBtn.dataset.agentAction)];
      if (!msg?.action || !requireEditSession()) return;
      if (msg.action.kind === "open-adr-composer") {
        openAdrModal(msg.action.draft);
      } else if (msg.action.kind === "stage-project") {
        const proj = msg.action.project;
        if (store.data.projectsDoc.projects.some((p) => p.id === proj.id)) {
          proj.id = `${proj.id}-${Date.now().toString(36).slice(-4)}`;
        }
        store.data.projectsDoc.projects.unshift(proj);
        markDirty(store, "projects");
        appendUpdate(store, { projectId: proj.id, type: "planning", summary: `Staged agent-drafted project "${proj.name}".` });
        toast(`Staged "${proj.name}".`, "success");
        store.tab = "projects";
        renderAll();
      }
      return;
    }

    const copyBtn = e.target.closest("[data-copy-chat]");
    if (copyBtn) {
      const msg = store.chat[Number(copyBtn.dataset.copyChat)];
      if (msg?.copyable && navigator.clipboard) {
        navigator.clipboard.writeText(msg.copyable).then(() => toast("Copied digest Markdown.", "success"));
      }
    }
  });
}

/* ---------- Bootstrap ---------- */
initTheme();
store.session = loadSession();
wireEvents();
loadAllData();
