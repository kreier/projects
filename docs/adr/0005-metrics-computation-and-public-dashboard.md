# ADR-0005: Metrics Computation and Public Dashboard

- **Status:** accepted
- **Date:** 2026-12-22
- **Deciders:** kreier
- **Projects:** projects-portal
- **Supersedes:** none

## Context and Problem Statement

The primary public-facing purpose of `kreier/projects` is to give visitors a crisp overview of how many projects are managed and key health/velocity metrics, while also letting maintainers inspect live impact immediately as they stage edits before committing.

## Decision Drivers

- Fast initial dashboard paint from a single pre-computed snapshot (`data/metrics.json`).
- Identical metric definitions across CI (Python) and live browser previews (JavaScript).
- Clear separation between public overview metrics and internal-only project metadata.
- Meaningful operational KPIs beyond raw project counts.

## Considered Options

1. **Dual-compute metrics contract:** `scripts/compute_metrics.py` writes `data/metrics.json` in CI, and `js/metrics.js` recomputes the exact same schema in-memory whenever local edits are staged or sandboxed.
2. **CI-only metrics:** UI cannot reflect pending/sandbox edits until committed and rebuilt.
3. **Browser-only metrics:** External consumers and README badges cannot read a static `data/metrics.json` API endpoint.

## Decision Outcome

Chosen option: **Dual-compute metrics contract**. Both implementations compute portfolio counts (total, by status, by health, by priority, by category), average and weighted progress, milestone completion rate, overdue & due-soon milestone counts, stale project count (>30 days without update), weekly effort hours, open issues, tag frequencies, ADR counts by status, agent queue summary, and a composite portfolio health score (0–100).

### Positive Consequences

- `data/metrics.json` doubles as a lightweight static public JSON API for other tools (e.g., `kreier/status-api`).
- Instant feedback in the KPI strip and charts when adjusting sliders, milestones, or statuses.
- CI (`scripts/validate_data.py`) verifies metric freshness and schema integrity on every push and PR.

### Negative Consequences

- Metric formulas must be maintained in both Python and JavaScript; mitigated by keeping the formula concise, documented here, and verified during CI checks.

## Links

- `scripts/compute_metrics.py`
- `js/metrics.js`
- `data/metrics.json`
