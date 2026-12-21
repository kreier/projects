# Changelog

All notable changes to this project will be documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-22

### Added
- Zero-build GitHub Pages project management website and public portfolio dashboard (`index.html`, `styles.css`, `js/*.js`).
- Public statistics overview with inline SVG charts (health gauge, status donut, category & priority bars, 6-month activity sparkbars) and dual Python/JS metrics engine (`scripts/compute_metrics.py`, `js/metrics.js`).
- Project manager with search, multi-facet filtering, sorting, Grid / Table / drag-and-drop Kanban views, milestone checklists, and live GitHub repo stats sync.
- GitHub REST Contents API integration for direct commits to `main`, Branch + Pull Request creation, SHA optimistic concurrency, and workflow dispatches.
- Repository-secret-backed authentication model (`sync-auth-config.yml` generating salted PBKDF2-SHA256 verifiers in `data/auth-config.json`), Fine-Grained PAT session with optional AES-256-GCM browser vault, optional Cloudflare Worker auth broker (`broker/cloudflare-worker.js`), and local Sandbox Mode.
- Architecture Decision Record (ADR) registry (`docs/adr/0001`–`0005` + `template.md`), automatic index sync (`scripts/sync_adrs.py`), XSS-safe Markdown renderer, and guided MADR composer.
- Agentic Copilot console, deterministic portfolio auditor (`scripts/agent_audit.py`), human-in-the-loop proposal queue, `AGENTS.md` operating guide, and weekly/dispatchable `.github/workflows/agent-triage.yml`.
- Data validation CI workflow (`.github/workflows/validate-data.yml`) and JSON Schemas (`schemas/`).
- Application version indicator (`VERSION`) displayed in the header, footer release link, and settings modal.
