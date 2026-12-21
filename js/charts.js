/**
 * Pure zero-dependency inline SVG chart builders.
 */

import { escapeHtml } from "./metrics.js";

const STATUS_COLORS = {
  active: "#34d399",
  planning: "#60a5fa",
  paused: "#fbbf24",
  completed: "#a78bfa",
  archived: "#64748b",
};

const BAR_PALETTE = ["#3b82f6", "#8b5cf6", "#34d399", "#fbbf24", "#f472b6", "#38bdf8", "#fb923c"];

export function renderHealthGauge(score) {
  const clamped = Math.max(0, Math.min(100, Number(score || 0)));
  const r = 42;
  const circumference = 2 * Math.PI * r;
  const offset = circumference - (clamped / 100) * circumference;
  const color = clamped >= 80 ? "#34d399" : clamped >= 55 ? "#fbbf24" : "#f87171";
  const label = clamped >= 80 ? "Healthy" : clamped >= 55 ? "Needs Attention" : "At Risk";

  return `
    <div class="health-gauge">
      <svg width="104" height="104" viewBox="0 0 104 104" role="img" aria-label="Portfolio health score ${clamped} out of 100">
        <circle cx="52" cy="52" r="${r}" fill="none" stroke="var(--slate-soft)" stroke-width="10"></circle>
        <circle cx="52" cy="52" r="${r}" fill="none" stroke="${color}" stroke-width="10"
          stroke-linecap="round"
          stroke-dasharray="${circumference.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          transform="rotate(-90 52 52)"></circle>
        <text x="52" y="50" text-anchor="middle" fill="var(--text)" font-size="22" font-weight="700">${clamped}</text>
        <text x="52" y="66" text-anchor="middle" fill="var(--text-faint)" font-size="10">/ 100</text>
      </svg>
      <div class="health-gauge-meta">
        <h3 style="color:${color}">${label}</h3>
        <p>Weighted by active health states, overdue milestones, stale projects (&gt;30d), and milestone completion rate.</p>
      </div>
    </div>
  `;
}

export function renderStatusDonut(byStatus) {
  const entries = Object.entries(byStatus).filter(([, count]) => count > 0);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) {
    return `<div class="empty-state">No projects to chart yet.</div>`;
  }

  const r = 46;
  const cx = 64;
  const cy = 64;
  const c = 2 * Math.PI * r;
  let cumulative = 0;

  const slices = entries
    .map(([status, count]) => {
      const frac = count / total;
      const dash = frac * c;
      const offset = -cumulative * c;
      cumulative += frac;
      const color = STATUS_COLORS[status] || "#94a3b8";
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="18"
        stroke-dasharray="${dash.toFixed(2)} ${c.toFixed(2)}"
        stroke-dashoffset="${offset.toFixed(2)}"
        transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(status)}: ${count}</title></circle>`;
    })
    .join("");

  const legend = Object.entries(byStatus)
    .map(([status, count]) => {
      const pct = total ? Math.round((count / total) * 100) : 0;
      return `
        <div class="legend-row">
          <span class="legend-label">
            <span class="legend-swatch" style="background:${STATUS_COLORS[status] || "#94a3b8"}"></span>
            ${escapeHtml(status)}
          </span>
          <span class="mono"><strong>${count}</strong> <span class="faint">(${pct}%)</span></span>
        </div>
      `;
    })
    .join("");

  return `
    <div class="chart-donut-wrap">
      <svg width="128" height="128" viewBox="0 0 128 128" role="img" aria-label="Projects by status">
        ${slices}
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" fill="var(--text)" font-size="22" font-weight="700">${total}</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="var(--text-faint)" font-size="10">projects</text>
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>
  `;
}

export function renderBarChart(record, colors) {
  const entries = Object.entries(record || {});
  if (!entries.length) {
    return `<div class="empty-state">No data available.</div>`;
  }
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return `
    <div class="bar-chart">
      ${entries
        .map(([label, val], i) => {
          const width = Math.round((val / max) * 100);
          const color = (colors && colors[label]) || BAR_PALETTE[i % BAR_PALETTE.length];
          return `
            <div class="bar-row">
              <span class="bar-label" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
              <div class="bar-track">
                <div class="bar-fill" style="width:${width}%;background:${color}"></div>
              </div>
              <span class="bar-val">${val}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

export function renderSparkBars(buckets) {
  const list = buckets || [];
  const max = Math.max(1, ...list.map((b) => b.count));
  return `
    <div class="spark-bars" role="img" aria-label="Monthly update activity">
      ${list
        .map((b) => {
          const h = b.count === 0 ? 4 : Math.max(14, Math.round((b.count / max) * 82));
          return `
            <div class="spark-col" title="${escapeHtml(b.label)}: ${b.count} update(s)">
              <span class="faint mono" style="font-size:10px">${b.count}</span>
              <div class="spark-bar" style="height:${h}px"></div>
              <span class="spark-label">${escapeHtml(b.label)}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}
