# ADR-0004: Agentic Workflow and Human-in-the-Loop Automation

- **Status:** accepted
- **Date:** 2026-12-22
- **Deciders:** kreier
- **Projects:** projects-portal, agent-workflows
- **Supersedes:** none

## Context and Problem Statement

Portfolio hygiene degrades quickly when stale projects, overdue milestones, missing ADRs, and inconsistent summaries are left to manual checks. At the same time, autonomous agents must not silently rewrite project statuses, close milestones, or push unreviewed changes to `main`.

## Decision Drivers

- Automate repetitive triage, risk detection, metrics refresh, and ADR drafting.
- Work out of the box with zero mandatory LLM API costs or external keys.
- Allow optional LLM enhancement via repository secrets (`GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`) or browser BYOK.
- Enforce human-in-the-loop approval with clear diffs before persisting agent mutations.

## Considered Options

1. **Dual-layer deterministic + optional LLM agentic architecture** with an in-app Agent Copilot (generating reviewable JSON patch proposals and MADR drafts) and a CI Triage Agent (`.github/workflows/agent-triage.yml` running `scripts/agent_audit.py`).
2. **Fully autonomous agent committing directly to `main` on a cron schedule.** Rejected due to risk of hallucinated or unwanted state transitions.
3. **Manual-only UI with no automation.** Rejected because it misses the core goal of proactive portfolio management.

## Decision Outcome

Chosen option: **Dual-layer deterministic + optional LLM agentic architecture**. The deterministic auditor checks freshness (>30 days stale), overdue milestones, blocked/at-risk health mismatches, missing ADRs on P0/P1 projects, and metadata gaps. In the browser, the Agent Console parses natural-language commands into **staged proposal cards** containing rationale and diffs. Users approve, stage, commit, open as PR, or dismiss each proposal explicitly.

### Positive Consequences

- Zero-cost, reproducible portfolio audits run in CI and offline in the browser.
- Every automated change is explainable, reversible, and gated by human approval.
- `AGENTS.md` gives external coding agents clear contracts for schemas, ADRs, and commit conventions.
- Triggering `.github/workflows/agent-triage.yml` directly from the UI via `workflow_dispatch` closes the loop between GitHub Pages and GitHub Actions.

### Negative Consequences

- Deterministic NLP command parsing handles structured intents rather than arbitrary open-ended reasoning; mitigated with guided prompt chips and optional BYOK LLM endpoint configuration.

## Links

- `AGENTS.md`
- `js/agent.js`
- `scripts/agent_audit.py`
- `.github/workflows/agent-triage.yml`
- `data/agent-queue.json`
