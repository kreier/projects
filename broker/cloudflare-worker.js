/**
 * Optional Serverless Auth Broker Template (Cloudflare Worker)
 *
 * Use this ONLY if you want pure username/passcode login from GitHub Pages
 * without entering a GitHub PAT in the browser.
 *
 * Required Worker Secrets (NEVER commit these values):
 *   - ADMIN_USERNAME        e.g. "kreier"
 *   - ADMIN_PASSWORD_HASH   PBKDF2 or SHA-256 hex digest of your passcode
 *   - SESSION_SECRET        Random 32+ byte HMAC key
 *   - GITHUB_TOKEN          Fine-grained PAT scoped to kreier/projects
 *                           (Contents: RW, Pull requests: RW, Actions: RW)
 *   - ALLOWED_ORIGIN        e.g. "https://kreier.github.io"
 *   - TARGET_REPO           e.g. "kreier/projects"
 *
 * Endpoints:
 *   POST /auth/login        { username, passcode } -> { token, expiresAt, user }
 *   POST /github/proxy      Authorization: Bearer <session>  { path, method, body }
 */

const enc = new TextEncoder();

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function signSession(payload, secret) {
  const data = btoa(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return `${data}.${sigB64}`;
}

async function verifySession(token, secret) {
  const [data, sigB64] = (token || "").split(".");
  if (!data || !sigB64) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const sigBytes = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
  const valid = await crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(data));
  if (!valid) return null;
  const payload = JSON.parse(atob(data));
  if (Date.now() > payload.exp) return null;
  return payload;
}

export default {
  async fetch(request, env) {
    const origin = env.ALLOWED_ORIGIN || "*";
    const corsHeaders = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    if (url.pathname === "/auth/login" && request.method === "POST") {
      const { username, passcode } = await request.json();
      const userOk = timingSafeEqual(String(username || ""), String(env.ADMIN_USERNAME || ""));
      const hash = await sha256Hex(String(passcode || ""));
      const passOk = timingSafeEqual(hash, String(env.ADMIN_PASSWORD_HASH || "").toLowerCase());
      if (!userOk || !passOk) {
        return Response.json({ error: "Invalid credentials" }, { status: 401, headers: corsHeaders });
      }
      const exp = Date.now() + 1000 * 60 * 60 * 8; // 8 hours
      const token = await signSession({ user: username, exp }, env.SESSION_SECRET);
      return Response.json(
        { token, expiresAt: new Date(exp).toISOString(), user: username },
        { headers: corsHeaders }
      );
    }

    if (url.pathname === "/github/proxy" && request.method === "POST") {
      const auth = request.headers.get("Authorization") || "";
      const session = await verifySession(auth.replace(/^Bearer\s+/i, ""), env.SESSION_SECRET);
      if (!session) {
        return Response.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders });
      }
      const { path, method = "GET", body } = await request.json();
      const repo = env.TARGET_REPO || "kreier/projects";
      // Restrict strictly to the configured target repository
      if (!String(path || "").startsWith(`/repos/${repo}/`)) {
        return Response.json({ error: "Forbidden path" }, { status: 403, headers: corsHeaders });
      }
      const ghRes = await fetch(`https://api.github.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "projects-auth-broker/1.0",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await ghRes.text();
      return new Response(text, {
        status: ghRes.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return Response.json({ error: "Not found" }, { status: 404, headers: corsHeaders });
  },
};
