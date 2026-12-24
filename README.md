# projects

![GitHub License](https://img.shields.io/github/license/kreier/projects)
![GitHub Release](https://img.shields.io/github/v/release/kreier/projects)

Public portfolio statistics dashboard and GitHub-Pages-hosted project management console backed by Git commits, Architecture Decision Records (ADRs), and agentic triage.

## Highlights

- **Public Statistics Overview** — Portfolio KPIs, health score (0–100), status/category/priority charts, milestone tracking, stale project alerts, tag cloud, and activity velocity.
- **GitHub-Pages Management Backend** — Create, edit, filter, sort, drag-and-drop Kanban, and commit project updates, activity logs, and ADRs directly to this repository (`main` or Branch + Pull Request).
- **Secret-Backed Login Model** — Organized with GitHub repository secrets via `.github/workflows/sync-auth-config.yml` (salted PBKDF2-SHA256 verifier) + Fine-Grained GitHub PAT (with optional AES-256-GCM encrypted browser vault) + optional Cloudflare Worker auth broker (`broker/cloudflare-worker.js`). Plaintext secrets are **never** published.
- **Agentic Copilot & CI Triage** — Built-in Agent Console that audits risks, drafts status digests, generates ADRs, and creates reviewable JSON diff proposals (human-in-the-loop approval). Paired with scheduled `.github/workflows/agent-triage.yml`.
- **Architecture Decision Records (ADRs)** — Full MADR registry in `docs/adr/` indexed into `data/adrs.json`, browsable and editable directly in the web app.
- **Zero-Build Deployment** — Pure HTML/CSS/ES modules and inline SVG charts, fully compatible with the existing `.github/workflows/pages.yml` (`kreier/status-api/.github/workflows/legacy-pages-with-status.yml@main`).

## Quick Start (Local)

```sh
python3 -m http.server 8080
```

Open `http://localhost:8080` and click **Sign In** → **Sandbox Mode** to test edits, Kanban transitions, ADR drafting, and agentic proposals locally with zero credentials.

## Setting Up Repository Secrets for Login

Because GitHub Pages is static and publicly readable, plaintext secrets must never be shipped to client JS (see [ADR-0002](docs/adr/0002-repository-secrets-and-authentication-model.md)). Configure these **Repository Secrets** in *Settings → Secrets and variables → Actions*:

| Secret | Required | Purpose |
| --- | --- | --- |
| `ADMIN_USERNAME` | Optional | GitHub handle allowed to unlock admin editing (defaults to repo owner). |
| `ADMIN_PASSCODE` | Optional | Passcode hashed with PBKDF2-SHA256 (210,000 iterations) by CI into `data/auth-config.json`. |
| `ADMIN_PASSWORD_HASH` | Optional | Pre-hashed alternative (`salt_b64:hex` or SHA-256 hex) if you prefer not to store a passcode secret. |
| `AUTH_PROXY_URL` | Optional | Deployed URL of `broker/cloudflare-worker.js` for pure passcode login without pasting a PAT. |

After adding secrets, run **Actions → Sync Auth Config from Secrets** (or trigger it directly from the UI's Settings drawer).

### Direct GitHub Commits (Zero Backend)

1. Create a **Fine-Grained Personal Access Token** scoped only to `kreier/projects`.
2. Grant minimal permissions: **Contents: Read & write**, **Pull requests: Read & write**, **Actions: Read & write**.
3. Sign in from the portal header. Your token stays in `sessionStorage` (cleared when closing the tab), or optionally encrypted with AES-256-GCM in `localStorage`.

## Architecture Decision Records

| ID | Title | Status |
| --- | --- | --- |
| [ADR-0001](docs/adr/0001-static-zero-build-github-pages-architecture.md) | Static Zero-Build GitHub Pages Architecture | accepted |
| [ADR-0002](docs/adr/0002-repository-secrets-and-authentication-model.md) | Repository Secrets and Authentication Model | accepted |
| [ADR-0003](docs/adr/0003-git-as-database-and-optimistic-concurrency.md) | Git as Database and Optimistic Concurrency | accepted |
| [ADR-0004](docs/adr/0004-agentic-workflow-and-human-in-the-loop-automation.md) | Agentic Workflow and Human-in-the-Loop Automation | accepted |
| [ADR-0005](docs/adr/0005-metrics-computation-and-public-dashboard.md) | Metrics Computation and Public Dashboard | accepted |

## Automation Commands

```sh
python3 scripts/sync_adrs.py       # Rebuild data/adrs.json from docs/adr/*.md
python3 scripts/agent_audit.py     # Refresh data/agent-queue.json proposals
python3 scripts/compute_metrics.py # Rebuild data/metrics.json
python3 scripts/validate_data.py   # Validate schemas, ADRs, refs & secrets
```

See [AGENTS.md](AGENTS.md) for autonomous and coding agent guidelines.
