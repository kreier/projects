# ADR-0001: Static Zero-Build GitHub Pages Architecture

- **Status:** accepted
- **Date:** 2026-12-22
- **Deciders:** kreier
- **Projects:** projects-portal, status-api, portfolio-design-tokens
- **Supersedes:** none

## Context and Problem Statement

The repository already deploys to GitHub Pages via `.github/workflows/pages.yml`, calling the reusable workflow `kreier/status-api/.github/workflows/legacy-pages-with-status.yml@main` with `source_path: '.'` and `use_jekyll: true`. We need a rich public statistics dashboard and interactive project management console without breaking that reusable deployment pipeline or introducing fragile build tooling.

## Decision Drivers

- Keep full compatibility with the existing reusable `pages.yml` workflow.
- Ensure fast cold loads and zero third-party CDN runtime failures.
- Make source files directly inspectable, editable, and committable by both humans and autonomous agents.
- Support hosting at both `/projects/` (GitHub Pages project site) and `/` (local dev server).

## Considered Options

1. **Zero-build static SPA** using HTML5, CSS custom properties, native ES modules (`js/*.js`), inline SVG charts, and JSON data files (`data/*.json`) served directly from the repository root.
2. **Bundled React/Vite/Next.js app** requiring a Node build step and replacing `pages.yml` with a custom artifact workflow.
3. **Jekyll Liquid templates** rendering static HTML pages at build time without a client-side mutation UI.

## Decision Outcome

Chosen option: **Zero-build static SPA**, because it runs seamlessly under the existing `legacy-pages-with-status.yml` workflow, uses strictly relative asset paths (`./js/`, `./data/`), has zero npm supply-chain surface, and allows immediate browser-side previews of edits prior to committing JSON/Markdown files back to Git.

### Positive Consequences

- Zero build time in GitHub Actions and no `node_modules` dependency drift.
- Native SVG visualizations work offline and under strict CSP rules.
- Python standard-library scripts (`scripts/*.py`) power CI validation, metrics generation, ADR indexing, and agentic audits with zero pip installs.
- `_config.yml` cleanly excludes internal folders (`scripts/`, `schemas/`, `broker/`, `AGENTS.md`) from the published site while serving `data/`, `js/`, and `docs/`.

### Negative Consequences

- No TypeScript compiler check by default; mitigated with strict schema validation (`scripts/validate_data.py`), JSDoc typing comments, and Node syntax checks.
- Client-side rendering depends on JavaScript; mitigated with semantic HTML structure and crisp loading/error states.

## Links

- `.github/workflows/pages.yml`
- `_config.yml`
- ADR-0003: Git as Database and Optimistic Concurrency
