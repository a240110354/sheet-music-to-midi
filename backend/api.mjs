// The site's API, served by worker.mjs for every /api path. Shapes follow
// .shipsite/plan/backend-contract.md and the platform's fixed paths:
// - Anonymous quota for the free converter: 5 pages per UTC month per
//   visitor, enforced in D1, idempotent on conversion_id.
// - The contact form (POST /api/_site/contact) and the events kit
//   (POST /api/_site/events), stored in D1.
// - Sign-in (Google) and payments are wired to turn on when the owner adds
//   the keys (free-first launch). Until then sign-in answers
//   sign_in_ready:false and checkout refuses.
// Every answer is JSON except browser navigations, which redirect to a page.

const FREE_PAGES_PER_MONTH = 5;
const VISITOR_COOKIE = "smtm_vid";
const SESSION_COOKIE = "smtm_session";
const SESSION_DAYS = 30;

// The pricing contract's tiers, as /api/pay/plan reports them. Kept in step
// with content/pricing.json and the pricing page.
const PLANS = {
  free: { tierId: "free", name: "Free", price_usd: 0, billing: "month", pages_per_month: 5, library: false, batch: false, priority_support: false, trial_days: 0 },
  pro: { tierId: "pro", name: "Pro", price_usd: 6, billing: "month", pages_per_month: 100, library: true, batch: true, priority_support: false, trial_days: 10 },
  "pro-annual": { tierId: "pro-annual", name: "Pro (annual)", price_usd: 60, billing: "year", per_month_usd: 5, pages_per_month: 100, library: true, batch: true, priority_support: false, trial_days: 10 },
  studio: { tierId: "studio", name: "Studio", price_usd: 15, billing: "month", pages_per_month: 400, library: true, batch: true, priority_support: true, trial_days: 10 },
  "studio-annual": { tierId: "studio-annual", name: "Studio (annual)", price_usd: 150, billing: "year", per_month_usd: 12.5, pages_per_month: 400, library: true, batch: true, priority_support: true, trial_days: 10 },
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function wantsHtml(request) {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function periodFor(now) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function periodEndFor(now) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

function cookieValue(request, name) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function visitorCookie(value) {
  return `${VISITOR_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
}

const randomId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// --- sign-in state -------------------------------------------------------

function googleReady(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

async function sessionUser(env, request) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || !env.DB) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .first();
  if (!row || row.expires_at <= new Date().toISOString()) return null;
  const user = await env.DB.prepare("SELECT plan FROM shipsite_users WHERE sub = ?").bind(row.user_sub).first();
  return { sub: row.user_sub, email: row.user_email, plan: user?.plan ?? "free" };
}

// --- quota ---------------------------------------------------------------

async function quotaRead(env, visitorId, now) {
  const period = periodFor(now);
  if (!env.DB) return { used: 0, limit: FREE_PAGES_PER_MONTH, period, period_end: periodEndFor(now) };
  const row = await env.DB.prepare("SELECT used FROM anonymous_quota WHERE id = ? AND period_start = ?")
    .bind(visitorId, period)
    .first();
  return { used: row?.used ?? 0, limit: FREE_PAGES_PER_MONTH, period, period_end: periodEndFor(now) };
}

async function handleQuotaGet(request, env) {
  const now = new Date();
  const visitorId = cookieValue(request, VISITOR_COOKIE) ?? randomId("v");
  return json(await quotaRead(env, visitorId, now), 200, { "set-cookie": visitorCookie(visitorId) });
}

async function handleQuotaConsume(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_pages" }, 400);
  }
  const pages = body?.pages;
  const conversionId = typeof body?.conversion_id === "string" ? body.conversion_id : "";
  if (!Number.isInteger(pages) || pages < 1 || pages > 20) return json({ error: "invalid_pages" }, 400);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversionId)) {
    return json({ error: "invalid_conversion_id" }, 400);
  }
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  const now = new Date();
  const visitorId = cookieValue(request, VISITOR_COOKIE) ?? randomId("v");
  const period = periodFor(now);
  const periodEnd = periodEndFor(now);
  // Idempotency: a conversion already recorded returns the current quota.
  const existing = await env.DB.prepare("SELECT conversion_id FROM anonymous_conversions WHERE conversion_id = ?")
    .bind(conversionId)
    .first();
  if (existing) {
    return json(await quotaRead(env, visitorId, now), 200, { "set-cookie": visitorCookie(visitorId) });
  }
  const row = await env.DB.prepare("SELECT used FROM anonymous_quota WHERE id = ? AND period_start = ?")
    .bind(visitorId, period)
    .first();
  const used = row?.used ?? 0;
  if (used + pages > FREE_PAGES_PER_MONTH) {
    return json({ error: "rate_limited", used, limit: FREE_PAGES_PER_MONTH, period, period_end: periodEnd }, 429, {
      "set-cookie": visitorCookie(visitorId),
    });
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO anonymous_conversions (conversion_id, visitor_id, pages, created_at) VALUES (?, ?, ?, ?)")
      .bind(conversionId, visitorId, pages, now.toISOString()),
    env.DB.prepare(
      "INSERT INTO anonymous_quota (id, period_start, used, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id, period_start) DO UPDATE SET used = used + excluded.used, updated_at = excluded.updated_at",
    ).bind(visitorId, period, pages, now.toISOString()),
  ]);
  return json({ used: used + pages, limit: FREE_PAGES_PER_MONTH, period, period_end: periodEnd }, 200, {
    "set-cookie": visitorCookie(visitorId),
  });
}

// --- library (paid, sign-in required) -------------------------------------

async function handleLibrary(request, env, itemId) {
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  const user = await sessionUser(env, request);
  if (!user) return json({ error: "sign_in_required", sign_in_ready: googleReady(env) }, 401);
  if (request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, title, pages, created_at FROM library_items WHERE user_sub = ? ORDER BY created_at DESC LIMIT 200",
    )
      .bind(user.sub)
      .all();
    return json({ items: results ?? [] });
  }
  if (request.method === "POST") {
    if (user.plan === "free") return json({ error: "plan_required" }, 403);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_body" }, 400);
    }
    const title = typeof body?.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : "Untitled score";
    const pages = Number.isInteger(body?.pages) && body.pages >= 1 && body.pages <= 200 ? body.pages : 1;
    const newId = randomId("lib");
    await env.DB.prepare("INSERT INTO library_items (id, user_sub, title, pages, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(newId, user.sub, title, pages, JSON.stringify(body?.payload ?? {}).slice(0, 200000), new Date().toISOString());
    return json({ item: { id: newId, title, pages } }, 201);
  }
  if (request.method === "DELETE" && itemId) {
    await env.DB.prepare("DELETE FROM library_items WHERE id = ? AND user_sub = ?").bind(itemId, user.sub);
    return new Response(null, { status: 204 });
  }
  return json({ error: "method_not_allowed" }, 405);
}

// --- contact + events ------------------------------------------------------

// Per-isolate, per-visitor rate limit: five messages an hour is generous for
// a real question and stops a scripted flood.
const contactHits = new Map();

function contactRateLimited(ip, now) {
  const hits = (contactHits.get(ip) ?? []).filter((at) => now - at < 3600_000);
  if (hits.length >= 5) {
    contactHits.set(ip, hits);
    return true;
  }
  hits.push(now);
  contactHits.set(ip, hits);
  if (contactHits.size > 5000) for (const [key, value] of contactHits) if (!value.length) contactHits.delete(key);
  return false;
}

async function handleContact(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "invalid_email" }, 400);
  if (message.length < 1 || message.length > 10000) return json({ error: "empty_message" }, 400);
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (contactRateLimited(ip, Date.now())) return json({ error: "rate_limited" }, 429);
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  // Keep what the form sent (name, email, message, and any other field), each
  // capped, so the owner reads the visitor's own words back.
  const fields = {};
  for (const [key, value] of Object.entries(body ?? {})) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      fields[key.slice(0, 40)] = String(value).slice(0, 4000);
    }
  }
  const id = randomId("msg");
  await env.DB.prepare("INSERT INTO shipsite_contact_messages (id, path, payload, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, "/contact/", JSON.stringify(fields), new Date().toISOString()).run();
  return json({ ok: true, id });
}

async function handleEvents(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 204 });
  }
  const rows = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : typeof body?.name === "string" ? [body] : [];
  // purchase, refund, checkout_started and checkout_completed are revenue
  // events: only the Worker's own code writes them, so a browser post that
  // carries one is refused outright and stores nothing.
  const RESERVED = new Set(["purchase", "refund", "checkout_started", "checkout_completed"]);
  if (rows.some((event) => RESERVED.has(String(event?.name ?? "")))) return json({ error: "reserved_event" }, 400);
  if (env.DB && rows.length) {
    const now = new Date().toISOString();
    const batch = rows.slice(0, 50).map((event) =>
      env.DB.prepare("INSERT INTO shipsite_events (id, name, props, path, sid, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(
        randomId("evt"),
        String(event?.name ?? "unknown").slice(0, 100),
        JSON.stringify(event?.props ?? {}).slice(0, 4000),
        typeof event?.path === "string" ? event.path.slice(0, 300) : null,
        typeof event?.sid === "string" ? event.sid.slice(0, 100) : typeof body?.sid === "string" ? body.sid.slice(0, 100) : null,
        now,
      ),
    );
    try {
      await env.DB.batch(batch);
    } catch {
      // Events must never break a page.
    }
  }
  return new Response(null, { status: 204 });
}

// --- sign-in ----------------------------------------------------------------

async function handleAuthConfig(env) {
  return json({ sign_in_ready: googleReady(env) });
}

async function handleAuthMe(request, env) {
  const user = await sessionUser(env, request);
  if (!user) return json({ signedIn: false, sign_in_ready: googleReady(env) }, 401);
  return json({ signedIn: true, email: user.email, plan: user.plan });
}

async function handleLogout(request) {
  const headers = new Headers();
  headers.append("set-cookie", `${SESSION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure`);
  if (wantsHtml(request)) {
    headers.set("location", "/");
    return new Response(null, { status: 303, headers });
  }
  return json({ ok: true }, 200, Object.fromEntries(headers));
}

function googleRedirectUri(requestUrl) {
  return new URL("/api/auth/google/callback", requestUrl).toString();
}

async function handleGoogleStart(request, env) {
  if (!googleReady(env)) {
    if (wantsHtml(request)) return new Response(null, { status: 303, headers: { location: "/" } });
    return json({ error: "google_auth_not_configured", sign_in_ready: false }, 503);
  }
  const returnTo = new URL(request.url).searchParams.get("returnTo") ?? "/";
  const state = crypto.randomUUID();
  const proof = crypto.randomUUID();
  const target = new URL(request.url);
  const localPath = /^\/(?![\/\\])/.test(returnTo) && !/[\x00-\x1f]/.test(returnTo) ? returnTo : "/";
  await env.DB.prepare("DELETE FROM oauth_attempts WHERE expires_at <= ?").bind(Date.now()).run();
  await env.DB.prepare("INSERT INTO oauth_attempts (state, proof_hash, return_to, expires_at) VALUES (?, ?, ?, ?)")
    .bind(state, await sha256Hex(proof), new URL(localPath, target).href, Date.now() + 600000).run();
  const redirect = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  redirect.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  redirect.searchParams.set("redirect_uri", googleRedirectUri(request.url));
  redirect.searchParams.set("response_type", "code");
  redirect.searchParams.set("scope", "openid email profile");
  redirect.searchParams.set("state", state);
  const headers = new Headers({ location: redirect.toString() });
  headers.append("set-cookie", `smtm_oauth_${state}=${proof}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure`);
  return new Response(null, { status: 302, headers });
}

async function handleGoogleCallback(request, env) {
  if (!googleReady(env)) return new Response(null, { status: 303, headers: { location: "/" } });
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  const proof = /^[a-f0-9-]{36}$/.test(state) && cookieValue(request, `smtm_oauth_${state}`);
  const attempt = code && proof && await env.DB.prepare(
    "DELETE FROM oauth_attempts WHERE state = ? AND proof_hash = ? AND expires_at > ? RETURNING return_to"
  ).bind(state, await sha256Hex(proof), Date.now()).first();
  if (!attempt) {
    return new Response(null, { status: 303, headers: { location: "/" } });
  }
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: googleRedirectUri(request.url),
      grant_type: "authorization_code",
    }),
  });
  if (!tokenResponse.ok) return new Response(null, { status: 303, headers: { location: "/" } });
  const tokens = await tokenResponse.json();
  let claims = {};
  try {
    claims = JSON.parse(atob(String(tokens.id_token ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    claims = {};
  }
  const sub = claims.sub ?? null;
  if (!sub || !env.DB) return new Response(null, { status: 303, headers: { location: "/" } });
  const email = typeof claims.email === "string" ? claims.email : "";
  const now = new Date();
  await env.DB.prepare("INSERT INTO shipsite_users (sub, email, plan, created_at) VALUES (?, ?, 'free', ?) ON CONFLICT(sub) DO UPDATE SET email = excluded.email")
    .bind(sub, email, now.toISOString())
    .run();
  const token = `${randomId("sess")}${randomId("k")}`;
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare("INSERT INTO shipsite_sessions (id, token_hash, user_sub, user_email, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(randomId("s"), tokenHash, sub, email, new Date(now.getTime() + SESSION_DAYS * 86400_000).toISOString())
    .run();
  const headers = new Headers({ location: attempt.return_to });
  headers.append("set-cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; SameSite=Lax; Secure`);
  headers.append("set-cookie", `smtm_oauth_${state}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`);
  return new Response(null, { status: 303, headers });
}

// --- payments (wired; refuses while the platform is not connected) ----------

async function handlePayStatus(request, env) {
  const liveKey = env.PAYMENT_SECRET_KEY ?? env.STRIPE_SECRET_KEY ?? "";
  const testKey = env.PAYMENT_TEST_SECRET_KEY ?? "";
  const key = liveKey || testKey;
  const status = { keysBound: Boolean(key), project: env.SHIPSITE_PROJECT_ID ?? null, products: {} };
  if (key) status.mode = /^(sk|rk)_live_/.test(key) ? "live" : "test";
  return json(status);
}

async function handlePayPlan(request, env) {
  const now = new Date();
  const visitorId = cookieValue(request, VISITOR_COOKIE);
  const used = visitorId ? await quotaRead(env, visitorId, now) : null;
  return json({
    paid: false,
    plan: null,
    limits: { pages_per_month: FREE_PAGES_PER_MONTH, library: false, batch: false },
    used: used ? { pages: used.used, limit: used.limit, period: used.period, period_end: used.period_end } : null,
    plans: PLANS,
  });
}

async function handlePayCheckout(request) {
  if (wantsHtml(request)) return new Response(null, { status: 303, headers: { location: "/pricing/" } });
  return json({ error: "payments_not_configured" }, 503);
}

// --- router ------------------------------------------------------------------

export async function handleApiRequest(request, env) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  try {
    if (path === "/api/quota" && request.method === "GET") return await handleQuotaGet(request, env);
    if (path === "/api/quota/consume" && request.method === "POST") return await handleQuotaConsume(request, env);
    if (path === "/api/library" && (request.method === "GET" || request.method === "POST")) return await handleLibrary(request, env, null);
    if (path.startsWith("/api/library/") && request.method === "DELETE") return await handleLibrary(request, env, decodeURIComponent(path.slice("/api/library/".length)));
    if (path === "/api/_site/contact" && request.method === "POST") return await handleContact(request, env);
    if (path === "/api/_site/events" && request.method === "POST") return await handleEvents(request, env);
    if (path === "/api/auth/config") return await handleAuthConfig(env);
    if (path === "/api/auth/me") return await handleAuthMe(request, env);
    if (path === "/api/auth/logout" && request.method === "POST") return await handleLogout(request);
    if (path === "/api/auth/google/start") return await handleGoogleStart(request, env);
    if (path === "/api/auth/google/callback") return await handleGoogleCallback(request, env);
    if (path === "/api/pay/status") return await handlePayStatus(request, env);
    if (path === "/api/pay/plan") return await handlePayPlan(request, env);
    if (path === "/api/pay/checkout") return await handlePayCheckout(request);
    if (path === "/api/pay/return") return new Response(null, { status: 303, headers: { location: "/" } });
    if (path === "/api/pay/portal") {
      return wantsHtml(request)
        ? new Response(null, { status: 303, headers: { location: "/pricing/" } })
        : json({ error: "payments_not_configured" }, 503);
    }
    if (path === "/api/pay/webhook" && request.method === "POST") return json({ error: "webhook_not_configured" }, 400);
    return json({ error: "not_found" }, 404);
  } catch (error) {
    console.warn(`api-error:${path}: ${error?.message ?? error}`);
    return json({ error: "internal_error" }, 500);
  }
}
