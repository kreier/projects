/**
 * GitHub REST API client supporting direct Fine-Grained PAT or Auth Broker Proxy.
 * Handles UTF-8 base64 encoding, SHA optimistic concurrency, PRs, and workflow dispatch.
 */

const API_BASE = "https://api.github.com";

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUtf8(b64) {
  const clean = String(b64 || "").replace(/\s/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function ghRequest(session, path, options = {}) {
  const method = options.method || "GET";
  const body = options.body;

  if (session?.mode === "broker" && session.proxyUrl) {
    const res = await fetch(`${session.proxyUrl}/github/proxy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ path, method, body }),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      throw new Error(json?.message || json?.error || `GitHub proxy error (HTTP ${res.status})`);
    }
    return json;
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (session?.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return null;
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }

  if (!res.ok) {
    if (res.status === 409) {
      throw new Error(`Conflict on ${path}: repository changed since last load. Click Refresh and retry.`);
    }
    throw new Error(json?.message || `GitHub API error (HTTP ${res.status})`);
  }
  return json;
}

export async function verifyPatAndRepo(token, owner, repo) {
  const session = { mode: "pat", token };
  const user = await ghRequest(session, "/user");
  const repoInfo = await ghRequest(session, `/repos/${owner}/${repo}`);
  return { user, repoInfo, canPush: Boolean(repoInfo?.permissions?.push) };
}

export async function fetchFileContent(session, owner, repo, path, branch = "main") {
  const data = await ghRequest(session, `/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
  return {
    sha: data.sha,
    path: data.path,
    text: base64ToUtf8(data.content),
  };
}

export async function fetchOptionalFileSha(session, owner, repo, path, branch = "main") {
  try {
    const data = await ghRequest(session, `/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`);
    return data.sha;
  } catch (err) {
    if (String(err.message || "").includes("404") || String(err.message || "").includes("Not Found")) {
      return null;
    }
    throw err;
  }
}

export async function commitFilesDirect(session, { owner, repo, branch = "main", message, files }) {
  const results = [];
  for (const file of files) {
    const sha = await fetchOptionalFileSha(session, owner, repo, file.path, branch);
    const body = {
      message: files.length === 1 ? message : `${message} [${file.path}]`,
      content: utf8ToBase64(file.content),
      branch,
    };
    if (sha) body.sha = sha;
    const res = await ghRequest(session, `/repos/${owner}/${repo}/contents/${file.path}`, {
      method: "PUT",
      body,
    });
    results.push({ path: file.path, commitSha: res?.commit?.sha, url: res?.commit?.html_url });
  }
  return results;
}

export async function createPullRequestWithFiles(session, { owner, repo, baseBranch = "main", title, body, files }) {
  const refData = await ghRequest(session, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
  const baseSha = refData.object.sha;
  const branchName = `portal/update-${Date.now()}`;

  await ghRequest(session, `/repos/${owner}/${repo}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: baseSha },
  });

  await commitFilesDirect(session, {
    owner,
    repo,
    branch: branchName,
    message: title,
    files,
  });

  const pr = await ghRequest(session, `/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    body: {
      title,
      head: branchName,
      base: baseBranch,
      body: body || "Automated update submitted from the GitHub Pages Projects Control Plane.",
    },
  });

  return { branchName, prNumber: pr.number, prUrl: pr.html_url };
}

export async function dispatchWorkflow(session, { owner, repo, workflow, ref = "main", inputs = {} }) {
  await ghRequest(session, `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
    method: "POST",
    body: { ref, inputs },
  });
  return { ok: true, workflow, ref };
}

export async function fetchPublicRepoStats(repoSlug) {
  if (!repoSlug || !repoSlug.includes("/")) return null;
  const res = await fetch(`${API_BASE}/repos/${repoSlug}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return {
    stars: data.stargazers_count ?? 0,
    openIssues: data.open_issues_count ?? 0,
    pushedAt: data.pushed_at || null,
    url: data.html_url || null,
  };
}
