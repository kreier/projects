# ADR-0003: Git as Database and Optimistic Concurrency

- **Status:** accepted
- **Date:** 2026-12-22
- **Deciders:** kreier
- **Projects:** projects-portal
- **Supersedes:** none

## Context and Problem Statement

Rather than operating an external database, this repository stores project records, activity updates, ADRs, computed metrics, and agent triage queues as versioned files in Git. Edits can come from the GitHub Pages UI, local editors, scheduled GitHub Actions, or autonomous agents. Concurrent updates must not silently overwrite each other.

## Decision Drivers

- Full audit trail with Git commit history, blame, and pull requests.
- No database hosting costs or backup infrastructure.
- Safe handling of concurrent changes between browser edits and CI workflows.
- Support both fast direct commits (owner workflow) and reviewable PR workflows (agentic/collaborative workflow).

## Considered Options

1. **GitHub REST Contents API with SHA optimistic concurrency + optional Branch/PR mode** over structured JSON files (`data/*.json`) and MADR Markdown files (`docs/adr/*.md`).
2. **External hosted database (Supabase / Firebase / SQLite-on-server)** with Git only holding exports.
3. **GitHub Issues as the sole project store** without structured repository files.

## Decision Outcome

Chosen option: **GitHub REST Contents API with SHA optimistic concurrency + optional Branch/PR mode**, treating `data/projects.json`, `data/updates.json`, and `docs/adr/*.md` as canonical sources of truth, with `data/metrics.json` and `data/adrs.json` kept in sync by both the browser client and CI scripts.

### Positive Consequences

- Every mutation carries the previously fetched blob `sha`; if `main` moved, GitHub returns HTTP 409 Conflict instead of clobbering changes.
- Users can choose **Commit to `main`** for fast updates or **Create Branch & Open PR** for reviewable batches.
- Repository uses SHA-256 Git object format, and the GitHub REST Contents API abstracts object hashing cleanly without requiring local git CLI execution in the browser.
- Changes trigger `.github/workflows/validate-data.yml` and `.github/workflows/pages.yml` automatically.

### Negative Consequences

- Multi-file edits via Contents API issue one commit per file unless using the Git Data API (trees/commits/refs) or PR branches; mitigated by grouping updates cleanly onto a single branch when PR mode is selected and keeping file counts small per save.
- Base64 encoding in browsers must handle UTF-8 cleanly; mitigated with `TextEncoder`/`TextDecoder` helpers in `js/github.js`.

## Links

- `js/github.js`
- `schemas/projects.schema.json`
- `.github/workflows/validate-data.yml`
