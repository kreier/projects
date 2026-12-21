# AGENTS.md — Operating Guide for Autonomous & Coding Agents

This repository hosts **kreier/projects**: a public project portfolio dashboard, GitHub Pages management backend, ADR registry, and agentic triage system.

## Source-of-Truth Files

| Path | Role | Who Writes It |
| --- | --- | --- |
| `data/projects.json` | Canonical project registry | Humans (UI/Git), approved agent proposals |
| `data/updates.json` | Chronological activity & status log | Humans (UI/Git), approved agent proposals |
| `docs/adr/NNNN-*.md` | Canonical Architecture Decision Records (MADR format) | Humans & agent drafts (reviewed before merge) |
| `data/adrs.json` | Generated index of `docs/adr/*.md` | `scripts/sync_adrs.py` (and UI on ADR commit) |
| `data/metrics.json` | Generated portfolio statistics snapshot | `scripts/compute_metrics.py` |
| `data/agent-queue.json` | Audit runs and pending human-in-the-loop proposals | `scripts/agent_audit.py` and UI queue actions |
| `data/auth-config.json` | Public non-secret auth verifier config | `.github/workflows/sync-auth-config.yml` |

## Hard Safety Rules

1. **Never commit secrets**: No tokens, PATs, passwords, API keys, or private keys in any file. Only public PBKDF2-SHA256 verifiers may appear in `data/auth-config.json`.
2. **Preserve Pages compatibility**: Do not break `.github/workflows/pages.yml` (it calls `kreier/status-api/.github/workflows/legacy-pages-with-status.yml@main` with `source_path: '.'` and `use_jekyll: true`). Keep the site zero-build with relative URLs (`./`).
3. **Human-in-the-loop mutations**: Automated agents should record recommendations in `data/agent-queue.json` or open a Pull Request rather than silently rewriting project statuses or deleting projects on `main`.
4. **Always keep derived files in sync**: After editing `data/projects.json`, `data/updates.json`, or `docs/adr/*.md`, run:
   ```sh
   python3 scripts/sync_adrs.py
   python3 scripts/compute_metrics.py
   python3 scripts/agent_audit.py
   python3 scripts/validate_data.py
   ```
5. **Respect ADR numbering**: New ADRs use the next zero-padded 4-digit integer (`0006-...md`) copied from `docs/adr/template.md`. Never renumber or delete accepted ADRs; mark them `superseded` and link the replacement.
6. **Commit conventions**: Use conventional commits such as `feat(project): ...`, `chore(metrics): ...`, `docs(adr): add ADR-0006 ...`, `chore(agent): ...`.
7. **Git object format note**: This repository uses `sha256` Git object format; avoid hardcoding 40-char SHA-1 regexes.
