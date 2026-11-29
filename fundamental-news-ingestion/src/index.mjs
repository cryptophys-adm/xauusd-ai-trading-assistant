import {
  runNewsShadow,
  readNewsShadow,
  readShadowDays,
  shadowReport,
  shadowStore,
  readRssPull,
  carryOverShadow,
  RSS_PROVIDER,
  RSS_CONSUMED_KEY
} from "./news-sources.mjs";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const WORKER_NAME = "xauusd-fundamental-news-ingestion";
export const NEWS_LAST_PULL_KEY = "news:shadow:last_scheduled_pull";
const LEGACY_LAST_PULL_KEY = "tv_mcp:last_scheduled_pull";
const SEEN_ARTICLES_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SYMBOLS = ["OANDA:XAUUSD", "TVC:USOIL", "TVC:DXY"];
const RSS_PULL_MAX_AGE_MS = 2 * 60 * 60 * 1000;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}

function getBearer(request) {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

function asObject(value) {
  return value && typeof value === "object" ? value : null;
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

function asArray(value) {
  return Array.isArray(value) ? value : null;
}

function parseCsv(value, fallback = []) {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Base64Url(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return base64UrlEncode(new Uint8Array(digest));
}

function normalizeArticle(item) {
  const source = asString(item?.source || item?.provider || item?.author || item?.site || item?.domain);
  const published = item?.published || item?.published_at || item?.datetime || item?.time || item?.timestamp || null;
  const symbols = asArray(item?.symbols || item?.tickers) || [];

  return {
    id: asString(item?.id || item?.uuid),
    title: asString(item?.title || item?.headline || item?.name),
    summary: asString(item?.summary || item?.shortDescription || item?.description || item?.snippet),
    url: asString(item?.url || item?.link || item?.storyPath),
    source,
    language: asString(item?.language || item?.lang),
    published_at: published,
    symbols: symbols.filter((value) => typeof value === "string")
  };
}

function canonicalArticleUrl(value) {
  const raw = asString(value).trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    url.search = "";
    url.hostname = url.hostname.toLowerCase();
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    return url.toString().replace(/\/$/, "");
  } catch {
    return raw.split(/[?#]/, 1)[0].replace(/\/+$/, "").toLowerCase();
  }
}

function articleDedupeKey(article) {
  const url = canonicalArticleUrl(article.url);
  if (url) return "url:" + url;
  const id = asString(article.id).trim().toLowerCase();
  if (id) return "id:" + id;
  const title = asString(article.title).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (!title) return "";
  const source = asString(article.source).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return "title:" + title + "|source:" + source;
}

function dedupeArticles(articles) {
  const seen = new Map();
  const deduped = [];
  for (const article of articles) {
    const key = articleDedupeKey(article);
    if (!key) continue;
    const existingIndex = seen.get(key);
    if (existingIndex !== undefined) {
      const existing = deduped[existingIndex];
      existing.symbols = [...new Set([...(asArray(existing.symbols) || []), ...(asArray(article.symbols) || [])])];
      continue;
    }
    seen.set(key, deduped.length);
    deduped.push({ ...article, symbols: [...new Set(asArray(article.symbols) || [])] });
  }
  return deduped;
}

function parsePublishedAtMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function filterRecentArticles(articles, now = Date.now(), windowMs = 60 * 60 * 1000) {
  const cutoff = now - windowMs;
  return dedupeArticles(articles).filter((article) => {
    const publishedAt = parsePublishedAtMs(article.published_at);
    return publishedAt !== null && publishedAt >= cutoff && publishedAt <= now;
  });
}

async function filterPreviouslySeenArticles(env, articles, now = Date.now(), { store = shadowStore(env), key = RSS_CONSUMED_KEY } = {}) {
  const uniqueArticles = dedupeArticles(articles);
  if (!store || uniqueArticles.length === 0) return uniqueArticles;

  let storedRecords = [];
  try {
    const raw = await store.get(key);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed?.records)) storedRecords = parsed.records;
  } catch {
    storedRecords = [];
  }

  const cutoff = now - SEEN_ARTICLES_TTL_MS;
  const records = storedRecords.filter((record) =>
    typeof record?.fingerprint === "string" &&
    Number.isFinite(Date.parse(record.seen_at)) &&
    Date.parse(record.seen_at) >= cutoff
  );
  const seen = new Set(records.map((record) => record.fingerprint));
  const fresh = [];

  for (const article of uniqueArticles) {
    const dedupeKey = articleDedupeKey(article);
    if (!dedupeKey) continue;
    const fingerprint = await sha256Base64Url(dedupeKey);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    records.push({ fingerprint, seen_at: new Date(now).toISOString() });
    fresh.push(article);
  }

  try {
    await store.put(
      key,
      JSON.stringify({ records }),
      { expirationTtl: Math.ceil(SEEN_ARTICLES_TTL_MS / 1000) }
    );
  } catch {
    console.error("news_dedupe_state_write_failed");
  }
  return fresh;
}

function unavailableResponse(status, reason, detail = {}) {
  return json(
    {
      worker: WORKER_NAME,
      provider: RSS_PROVIDER,
      fetched_at: new Date().toISOString(),
      available: false,
      reason,
      articles: [],
      count: 0,
      ...detail
    },
    status
  );
}

const SECRET_PAIR = /\b(access_token|refresh_token|id_token|client_secret|code_verifier|api_key|apikey|password|authorization)\s*[:=]\s*["']?[^\s,"'&;]+/gi;

/**
 * Text that may carry a secret, made safe to log or store: bearer tokens, credential key=value pairs, URLs
 * (with their queries), emails and token-like runs of 32+ characters removed; whitespace collapsed; at most
 * `max` characters.
 */
export function sanitizeText(value, max = 300) {
  return asString(value)
    .replace(/bearer\s+\S+/gi, "Bearer <redacted>")
    .replace(SECRET_PAIR, "$1=<redacted>")
    .replace(/https?:\/\/[^\s"')]+/gi, "<url>")
    .replace(/[^\s@"']+@[^\s@"']+\.[a-z]{2,}/gi, "<email>")
    .replace(/[A-Za-z0-9_\-.~+/=]{32,}/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function sanitizeRefusalText(message) {
  return sanitizeText(message, 300);
}

/** The last-pull summary as /health serves it: the upstream diagnostic reduced to its codes. */
export function publicLastPull(last) {
  if (!last || typeof last !== "object") return null;
  const { failure_diagnostic: diag, ...rest } = last;
  const code = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(v)) ? v : null;
  return {
    ...rest,
    failure_code: diag ? code(diag.code) : null,
    upstream_error_code: diag ? code(diag.upstream_error_code) : null
  };
}

async function readLastScheduledPull(env) {
  const store = shadowStore(env);
  let raw = null;
  try {
    if (store) raw = await store.get(NEWS_LAST_PULL_KEY);
    if (!raw && env?.OAUTH_STORE) raw = await env.OAUTH_STORE.get(LEGACY_LAST_PULL_KEY);
    if (!raw) return null;
    const value = asObject(JSON.parse(raw));
    if (!value) return null;
    return {
      status: asString(value.status) || "unknown",
      checked_at: asString(value.checked_at) || null,
      fetched_at: asString(value.fetched_at) || null,
      article_count: Number.isFinite(Number(value.article_count)) ? Number(value.article_count) : 0,
      symbols: Array.isArray(value.symbols) ? value.symbols.filter((item) => typeof item === "string").slice(0, 10) : [],
      cache: asString(value.cache) || null,
      http_status: Number.isFinite(Number(value.http_status)) ? Number(value.http_status) : null,
      pull_attempts: Number.isFinite(Number(value.pull_attempts)) ? Number(value.pull_attempts) : 1,
      payload_diagnostics: value.payload_diagnostics && typeof value.payload_diagnostics === "object" ? value.payload_diagnostics : null,
      failure_reason: asString(value.failure_reason) || null,
      failure_diagnostic: value.failure_diagnostic && typeof value.failure_diagnostic === "object" ? value.failure_diagnostic : null,
      upstream_status: Number.isFinite(Number(value.upstream_status)) ? Number(value.upstream_status) : null
    };
  } catch {
    return null;
  }
}

const HEALTH_CACHE = new WeakMap();
function healthCacheMs(env) {
  const raw = asString(env?.TV_HEALTH_CACHE_SECONDS).trim();
  const s = raw === "" ? 60 : Number(raw);
  return Number.isFinite(s) && s > 0 ? s * 1000 : 0;
}
export async function cachedHealth(env, now = Date.now()) {
  const ttl = healthCacheMs(env);
  const hit = env && typeof env === "object" ? HEALTH_CACHE.get(env) : null;
  if (ttl && hit && now - hit.at < ttl) return hit.body;
  const body = await buildHealth(env);
  if (ttl && env && typeof env === "object") HEALTH_CACHE.set(env, { at: now, body });
  return body;
}

async function buildHealth(env) {
  const symbols = parseCsv(env?.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS);
  const [lastScheduledPull, newsShadow] = await Promise.all([
    readLastScheduledPull(env),
    readNewsShadow(env)
  ]);

  return {
    worker: WORKER_NAME,
    status: "ok",
    role: "news-ingestion",
    services: {
      news: { transport: "http+cron", endpoints: ["POST /pull"], cron: "4 * * * *" }
    },
    provider: RSS_PROVIDER,
    news_source: "rss",
    news_store: env?.NEWS_SHADOW ? "news_shadow" : "oauth_store",
    symbols,
    ingest_auth_configured: Boolean(asString(env?.INGEST_SECRET)),
    last_scheduled_ingest: publicLastPull(lastScheduledPull),
    news_shadow: newsShadow
  };
}

async function handleRssPull(env, options = {}) {
  const symbols = parseCsv(env?.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS);
  const last = await readRssPull(env);
  const atMs = Date.parse(asString(last?.at));
  const fresh = Number.isFinite(atMs) && Date.now() - atMs <= RSS_PULL_MAX_AGE_MS;
  const runArticles = fresh && Array.isArray(last?.articles) ? last.articles : [];
  const articles = options.skipSeenTracking === true
    ? runArticles
    : await filterPreviouslySeenArticles(env, runArticles, Date.now(), { store: shadowStore(env), key: RSS_CONSUMED_KEY });
  return json({
    worker: WORKER_NAME,
    provider: RSS_PROVIDER,
    news_source: "rss",
    fetched_at: new Date().toISOString(),
    run_at: last?.at ?? null,
    symbols,
    count: articles.length,
    available: true,
    articles,
    cache: "rss",
    ...(fresh ? {} : { reason: last ? "rss_run_stale" : "rss_run_missing" }),
    ...(articles.length === 0 && runArticles.length > 0 ? { duplicate_count: runArticles.length } : {})
  });
}

async function handlePull(request, env, _ctx, options = {}) {
  if (!asString(env?.INGEST_SECRET)) {
    return unavailableResponse(503, "INGEST_SECRET is not configured");
  }

  if (getBearer(request) !== env.INGEST_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }

  return handleRssPull(env, options);
}

/**
 * Internal pull for RPC callers (the AI Worker's NEWS_INGESTION binding).
 * Runs the same handler as POST /pull with this Worker's own INGEST_SECRET.
 */
export async function runNewsPull(env, ctx, { forceRefresh = false } = {}) {
  const request = new Request("https://news.cryptophys.work/pull", {
    method: "POST",
    headers: { authorization: `Bearer ${asString(env?.INGEST_SECRET)}` }
  });
  const response = await handlePull(request, env, ctx, { forceRefresh: forceRefresh === true, caller: "news_ai_worker" });
  const body = await response.json().catch(() => ({}));
  return { ...body, rpc_http_status: response.status };
}

export const internals = {
  dedupeArticles,
  filterRecentArticles,
  filterPreviouslySeenArticles,
  normalizeArticle,
  resetForTests() {}
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/shadow/report") {
      const days = await readShadowDays(env, url.searchParams.get("days") || 7);
      return new Response(JSON.stringify(shadowReport(days), null, 0), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ...(await cachedHealth(env)),
        commit: String(env?.DEPLOY_COMMIT ?? "").slice(0, 12) || null,
        deployed_at: env?.DEPLOYED_AT ?? null
      });
    }

    if (request.method === "GET" && (url.pathname === "/oauth/start" || url.pathname === "/oauth/callback")) {
      return json({ error: "retired", message: "TradingView MCP OAuth is retired (TV-exit #7)." }, 410);
    }

    if (request.method === "POST" && url.pathname === "/pull") {
      return handlePull(request, env, ctx);
    }

    return json(
      {
        error: "Not found",
        endpoints: ["GET /health", "GET /shadow/report", "POST /pull"]
      },
      404
    );
  },

  async scheduled(_controller, env, _ctx) {
    const checkedAt = new Date().toISOString();
    if (env?.NEWS_SHADOW && env?.OAUTH_STORE) {
      const carried = await carryOverShadow(env);
      if (carried.status !== "done_before") {
        console.log("news_shadow_carry_over", JSON.stringify({
          status: carried.status,
          copied: carried.copied ?? 0,
          ...(carried.error ? { error: sanitizeText(carried.error, 80) } : {})
        }));
      }
    }
    try {
      const r = await runNewsShadow({ ...env, NEWS_SOURCE: "rss" }, { tvArticles: [], tvStatus: "not_pulled" });
      const count = Number(r?.rss?.count) || 0;
      const status = r?.rss?.status === "ok" ? (count > 0 ? "ok" : "empty") : "error";
      const summary = {
        status,
        checked_at: checkedAt,
        fetched_at: r?.at ?? null,
        article_count: count,
        provider: RSS_PROVIDER,
        news_source: "rss",
        sources_ok: r?.rss?.sources_ok ?? null,
        first_run: r?.rss?.first_run ?? null,
        symbols: parseCsv(env?.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS),
        http_status: null,
        pull_attempts: 0,
        failure_reason: status === "error" ? (asString(r?.rss?.error) || asString(r?.status) || "error") : null
      };
      const store = shadowStore(env);
      if (store) {
        await store.put(NEWS_LAST_PULL_KEY, JSON.stringify(summary), { expirationTtl: 60 * 60 * 24 * 7 });
      }
      console.log("news_rss_run", JSON.stringify({
        status,
        article_count: count,
        sources_ok: summary.sources_ok,
        shadow_recent: r?.shadow_recent ?? null
      }));
    } catch (error) {
      console.error("news_rss_run_failed", JSON.stringify({
        error: error instanceof Error ? sanitizeText(error.message, 200) : "Unknown error"
      }));
    }
  }
};
