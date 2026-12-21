/**
 * Architecture Decision Record (ADR) helpers and safe Markdown renderer.
 */

import { escapeHtml, slugify } from "./metrics.js";

export function nextAdrId(adrs) {
  let max = 0;
  for (const a of adrs || []) {
    const n = parseInt(a.id, 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return String(max + 1).padStart(4, "0");
}

export function buildAdrMarkdown({
  id,
  title,
  status = "proposed",
  date,
  deciders = "kreier",
  projects = [],
  supersedes = "none",
  context = "",
  drivers = "",
  options = "",
  outcome = "",
  positives = "",
  negatives = "",
  links = "",
}) {
  const cleanDate = date || new Date().toISOString().slice(0, 10);
  const projectList = Array.isArray(projects) ? projects.filter(Boolean).join(", ") || "none" : projects || "none";
  const formatBullets = (txt, fallback) => {
    const lines = String(txt || "")
      .split("\n")
      .map((l) => l.replace(/^[-*\d.]+\s*/, "").trim())
      .filter(Boolean);
    if (!lines.length) return `- ${fallback}`;
    return lines.map((l) => `- ${l}`).join("\n");
  };

  return `# ADR-${id}: ${title.trim()}

- **Status:** ${status}
- **Date:** ${cleanDate}
- **Deciders:** ${deciders}
- **Projects:** ${projectList}
- **Supersedes:** ${supersedes || "none"}

## Context and Problem Statement

${context.trim() || "Describe the architectural problem, constraints, and forces driving this decision."}

## Decision Drivers

${formatBullets(drivers, "Maintainability, security, and operational simplicity")}

## Considered Options

${formatBullets(options, "Chosen approach\nAlternative approach\nStatus quo")}

## Decision Outcome

${outcome.trim() || "Document the selected option and why it best satisfies the decision drivers."}

### Positive Consequences

${formatBullets(positives, "Clearer architecture and long-term consistency")}

### Negative Consequences

${formatBullets(negatives, "Document trade-offs and mitigations")}

## Links

${formatBullets(links, "data/projects.json")}
`;
}

export function createAdrRecord(input, existingAdrs) {
  const id = input.id || nextAdrId(existingAdrs);
  const slug = `${id}-${slugify(input.title) || "decision"}`;
  const path = `docs/adr/${slug}.md`;
  const content = input.content || buildAdrMarkdown({ ...input, id });
  const projects = Array.isArray(input.projects)
    ? input.projects
    : String(input.projects || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  return {
    id,
    slug,
    path,
    title: input.title.trim(),
    status: input.status || "proposed",
    date: input.date || new Date().toISOString().slice(0, 10),
    deciders: input.deciders || "kreier",
    projects,
    supersedes: input.supersedes && input.supersedes !== "none" ? input.supersedes : null,
    content,
  };
}

export function updateAdrStatusInMarkdown(markdown, newStatus) {
  if (/^-\s*\*\*Status:\*\*\s*.+$/im.test(markdown)) {
    return markdown.replace(/^-\s*\*\*Status:\*\*\s*.+$/im, `- **Status:** ${newStatus}`);
  }
  return markdown;
}

/**
 * Lightweight, XSS-safe Markdown renderer (escapes HTML before formatting).
 */
export function renderMarkdownSafe(md) {
  const escaped = escapeHtml(md || "");
  const codeBlocks = [];

  let text = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
    codeBlocks.push(`<pre><code>${code}</code></pre>`);
    return token;
  });

  const formatInline = (line) =>
    line
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\.\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

  const lines = text.split("\n");
  const html = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith("@@CODEBLOCK_")) {
      closeList();
      html.push(line);
      continue;
    }
    if (/^###\s+/.test(line)) {
      closeList();
      html.push(`<h3>${formatInline(line.replace(/^###\s+/, ""))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      closeList();
      html.push(`<h2>${formatInline(line.replace(/^##\s+/, ""))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      closeList();
      html.push(`<h1>${formatInline(line.replace(/^#\s+/, ""))}</h1>`);
    } else if (/^&gt;\s+/.test(line)) {
      closeList();
      html.push(`<blockquote>${formatInline(line.replace(/^&gt;\s+/, ""))}</blockquote>`);
    } else if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${formatInline(line.replace(/^([-*]|\d+\.)\s+/, ""))}</li>`);
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      html.push(`<p>${formatInline(line)}</p>`);
    }
  }
  closeList();

  return html.join("\n").replace(/@@CODEBLOCK_(\d+)@@/g, (_m, i) => codeBlocks[Number(i)] || "");
}
