# ADR-0002: Repository Secrets and Authentication Model

- **Status:** accepted
- **Date:** 2026-12-22
- **Deciders:** kreier
- **Projects:** projects-portal
- **Supersedes:** none

## Context and Problem Statement

The project management website must allow its owner to log in and commit project updates, status logs, and ADRs directly from GitHub Pages, with login organized around GitHub repository secrets. However, GitHub Pages serves static files publicly to any browser on the internet: **a raw repository secret or long-lived write token must never be compiled into static JavaScript, HTML, or JSON**, because any visitor can extract it via View Source or DevTools.

## Decision Drivers

- Never expose plaintext secrets, passwords, or GitHub write tokens in public artifacts.
- Support organizing admin identity and login policy via GitHub repository secrets.
- Enable real authenticated commits to `kreier/projects` directly from GitHub Pages.
- Support safe public browsing and an interactive local sandbox mode without credentials.

## Considered Options

1. **Layered secret-backed auth model** combining:
   - Build-time `sync-auth-config.yml` reading repository secrets (`ADMIN_USERNAME`, `ADMIN_PASSCODE` or `ADMIN_PASSWORD_HASH`, `AUTH_PROXY_URL`) and publishing only a salted PBKDF2-SHA256 verifier (210,000 iterations) in `data/auth-config.json`.
   - Runtime **Fine-Grained GitHub PAT** (scoped strictly to `kreier/projects` Contents/Pull Requests/Actions) held in `sessionStorage`, or optionally encrypted in `localStorage` using Web Crypto AES-256-GCM derived from the user's passphrase.
   - Optional **Serverless Auth Broker** (`broker/cloudflare-worker.js`) so deployments that want pure username/passcode login without pasting a PAT in the browser can keep the GitHub token exclusively inside Worker/repository secrets.
   - **Sandbox Mode** persisting edits to `localStorage` for risk-free previews and diff inspection.
2. **Embed a GitHub token encrypted in a public file** using a passphrase. Rejected because weak passphrases allow offline brute-force attacks against public ciphertext.
3. **Hardcode a password or token in client JS.** Rejected immediately as critically insecure.

## Decision Outcome

Chosen option: **Layered secret-backed auth model (Option 1)**, giving immediate zero-backend commits via Fine-Grained PAT, real repository-secret integration for the admin passcode verifier and identity allowlist, and a turnkey Cloudflare Worker broker template for fully secret-brokered commits.

### Positive Consequences

- Zero plaintext secrets ever enter Git history or GitHub Pages build outputs.
- Fine-Grained PAT logins are validated live against `GET /user` and `GET /repos/kreier/projects` (checking `permissions.push === true` and matching `adminUsername` when configured).
- Optional AES-256-GCM vault lets repeat users avoid re-pasting their PAT without storing it in plaintext.
- Security boundary is explicit and honest: the client-side PBKDF2 passcode gate controls UI unlock, while GitHub API authorization enforces write permissions server-side.

### Negative Consequences

- Without deploying the optional auth broker, users must supply a Fine-Grained PAT for live commits.
- Mitigated with clear in-app setup instructions, exact least-privilege token scopes, and one-click Sandbox Mode.

## Links

- `.github/workflows/sync-auth-config.yml`
- `broker/cloudflare-worker.js`
- `js/auth.js`
- `data/auth-config.json`
