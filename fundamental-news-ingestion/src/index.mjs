import { countingFetch, readUsage, recordUsage, usageTally, chartReserve, readToday, PROVIDER_DAILY_LIMIT, admitCalls, budgetConfig, budgetHeadroom } from "./provider-usage.mjs";
import { runNewsShadow, readNewsShadow, readShadowDays, shadowReport, newsSource, shadowStore, readRssPull, carryOverShadow, RSS_PROVIDER, RSS_CONSUMED_KEY } from "./news-sources.mjs";
import { runOhlcvRequests, runEconomicCalendar } from "./tv-gateway.mjs";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const PROVIDER = "TradingView MCP";
const WORKER_NAME = "xauusd-fundamental-news-ingestion";
const TOKEN_KEY = "tv_mcp:oauth_token";
const LAST_SCHEDULED_PULL_KEY = "tv_mcp:last_scheduled_pull";
const QUOTA_COOLDOWN_KEY = "tv_mcp:quota_cooldown_until";
const SEEN_ARTICLES_KEY = "tv_mcp:seen_articles_v1";
const SEEN_ARTICLES_TTL_MS = 24 * 60 * 60 * 1000;
const STATE_PREFIX = "tv_mcp:oauth_state:";
// PKCE fallback cookie: KV is eventually consistent across locations, so the
// state written by /oauth/start may not be readable yet where /oauth/callback
// lands. The browser carries the same state + verifier back in an HttpOnly cookie.
const OAUTH_COOKIE = "tv_mcp_oauth";
const OAUTH_STATE_TTL_SECONDS = 15 * 60;
const DEFAULT_SYMBOLS = ["OANDA:XAUUSD", "TVC:USOIL", "TVC:DXY"];
const METADATA_CACHE_TTL_MS = 60 * 60 * 1000;

let metadataCache = { value: null, expiresAt: 0 };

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

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function parseCsv(value, fallback = []) {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomBase64Url(length = 32) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function sha256Base64Url(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return base64UrlEncode(new Uint8Array(digest));
}

function getBaseUrl(env) {
  const base = asString(env.TV_MCP_BASE_URL || "https://mcp.tradingview.com").trim();
  return base.replace(/\/+$/, "");
}

function getMetadataCandidates(env) {
  const base = getBaseUrl(env);
  const configured = asString(env.TV_MCP_METADATA_URL).trim();
  const candidates = [
    configured,
    `${base}/.well-known/oauth-authorization-server`,
    `${base}/.well-known/openid-configuration`
  ].filter(Boolean);
  return [...new Set(candidates)];
}

function hasOAuthConfig(env) {
  return Boolean(env.OAUTH_STORE && asString(env.TV_MCP_CLIENT_ID) && asString(env.TV_MCP_REDIRECT_URI));
}

async function readKVJson(env, key) {
  if (!env.OAUTH_STORE) return null;
  const raw = await env.OAUTH_STORE.get(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return asObject(parsed);
  } catch {
    return null;
  }
}

async function writeKVJson(env, key, value, expirationTtl) {
  if (!env.OAUTH_STORE) return;
  await env.OAUTH_STORE.put(key, JSON.stringify(value), expirationTtl ? { expirationTtl } : undefined);
}

async function deleteKVKey(env, key) {
  if (!env.OAUTH_STORE) return;
  await env.OAUTH_STORE.delete(key);
}

/** The last news pull, shared across data centres (KV), for SHARED_PULL_SECONDS. */
const SHARED_PULL_PREFIX = "tv_mcp:news:last:";
const SHARED_PULL_SECONDS = 900;
async function readSharedPull(env, key, maxAgeSeconds) {
  if (!env.OAUTH_STORE) return null;
  try {
    const value = JSON.parse((await env.OAUTH_STORE.get(key)) || "null");
    const at = Date.parse(asString(value?.fetched_at));
    return value && Number.isFinite(at) && Date.now() - at <= maxAgeSeconds * 1000 ? value : null;
  } catch {
    return null;
  }
}
async function writeSharedPull(env, key, value, maxAgeSeconds) {
  if (!env.OAUTH_STORE) return;
  try { await env.OAUTH_STORE.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, maxAgeSeconds) }); } catch { /* the edge cache still holds it */ }
}

async function readQuotaCooldown(env) {
  if (!env.OAUTH_STORE) return null;
  try {
    const raw = await env.OAUTH_STORE.get(QUOTA_COOLDOWN_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    const until = asString(value?.until);
    const untilMs = Date.parse(until);
    if (!Number.isFinite(untilMs)) return null;
    if (untilMs <= Date.now()) {
      // Treat expired records as inactive. Do not delete here: a concurrent
      // invocation may have replaced the key with a newer cooldown.
      return null;
    }
    return { until, reason: asString(value?.reason) || "provider_quota_exceeded" };
  } catch {
    return null;
  }
}

async function writeQuotaCooldown(env, until, reason = "provider_quota_exceeded") {
  if (!env.OAUTH_STORE) return;
  const cooldownUntil = asString(until) || new Date(Date.now() + 60 * 60 * 1000).toISOString();
  // Never shorten an active cooldown: a short rate-limit pause must not
  // overwrite a longer quota suspension recorded by another invocation.
  const current = await readQuotaCooldown(env);
  if (current && Date.parse(current.until) >= Date.parse(cooldownUntil)) return;
  await env.OAUTH_STORE.put(
    QUOTA_COOLDOWN_KEY,
    JSON.stringify({
      until: cooldownUntil,
      reason,
      recorded_at: new Date().toISOString()
    }),
    { expirationTtl: 60 * 60 * 24 }
  );
}

const RATE_LIMIT_COOLDOWN_MIN_MS = 30 * 1000;
const RATE_LIMIT_COOLDOWN_DEFAULT_MS = 60 * 1000;
const RATE_LIMIT_COOLDOWN_MAX_MS = 15 * 60 * 1000;

/**
 * Shared cooldown end for a generic HTTP 429 (rate limit without the
 * TOOL_QUOTA_EXCEEDED message): honour Retry-After, clamped to 30 s..15 min.
 */
function rateLimitCooldownUntil(retryAfterMs, now = Date.now()) {
  const requested = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : RATE_LIMIT_COOLDOWN_DEFAULT_MS;
  const bounded = Math.min(Math.max(requested, RATE_LIMIT_COOLDOWN_MIN_MS), RATE_LIMIT_COOLDOWN_MAX_MS);
  return new Date(now + bounded).toISOString();
}

async function fetchOAuthMetadata(env) {
  const now = Date.now();
  if (metadataCache.value && metadataCache.expiresAt > now) {
    return metadataCache.value;
  }

  const errors = [];
  const userAgent = asString(env.NEWS_INGEST_USER_AGENT || "XAUUSD-Fundamental-News-Ingestion/2.0");
  for (const endpoint of getMetadataCandidates(env)) {
    try {
      const response = await fetch(endpoint, {
        headers: {
          accept: "application/json",
          "user-agent": userAgent
        },
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        errors.push(`metadata ${endpoint} -> HTTP ${response.status}`);
        continue;
      }
      const body = await response.json();
      const metadata = asObject(body);
      if (!metadata) {
        errors.push(`metadata ${endpoint} -> invalid JSON object`);
        continue;
      }
      const authorizationEndpoint = asString(metadata.authorization_endpoint);
      const tokenEndpoint = asString(metadata.token_endpoint);
      if (!authorizationEndpoint || !tokenEndpoint) {
        errors.push(`metadata ${endpoint} -> missing authorization_endpoint/token_endpoint`);
        continue;
      }

      const base = getBaseUrl(env);
      const normalized = {
        ...metadata,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        mcp_endpoint: asString(env.TV_MCP_ENDPOINT || metadata.mcp_endpoint || `${base}/mcp`).trim(),
        token_endpoint_auth_methods_supported: asArray(metadata.token_endpoint_auth_methods_supported) || []
      };
      metadataCache = { value: normalized, expiresAt: now + METADATA_CACHE_TTL_MS };
      return normalized;
    } catch (error) {
      errors.push(`metadata ${endpoint} -> ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }

  throw Object.assign(new Error("Unable to load TradingView MCP OAuth metadata"), {
    code: "metadata_unavailable",
    detail: errors
  });
}

function resolveTokenAuthMethod(env, metadata) {
  const configured = asString(env.TV_MCP_TOKEN_AUTH_METHOD).trim();
  if (configured) return configured;

  const supportedRaw = asArray(metadata.token_endpoint_auth_methods_supported) || [];
  const supported = supportedRaw.filter((item) => typeof item === "string");
  const hasSecret = Boolean(asString(env.TV_MCP_CLIENT_SECRET));

  if (hasSecret && supported.includes("client_secret_basic")) return "client_secret_basic";
  if (hasSecret && supported.includes("client_secret_post")) return "client_secret_post";
  if (supported.includes("none")) return "none";

  return hasSecret ? "client_secret_basic" : "none";
}

async function requestToken(env, metadata, params) {
  const tokenEndpoint = asString(metadata.token_endpoint);
  const clientId = asString(env.TV_MCP_CLIENT_ID).trim();
  const clientSecret = asString(env.TV_MCP_CLIENT_SECRET);
  const tokenAuthMethod = resolveTokenAuthMethod(env, metadata);

  if (!clientId) {
    throw Object.assign(new Error("TV_MCP_CLIENT_ID is not configured"), { code: "oauth_not_configured" });
  }

  const body = new URLSearchParams(params);
  if (!body.get("client_id")) {
    body.set("client_id", clientId);
  }

  const headers = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
    "user-agent": asString(env.NEWS_INGEST_USER_AGENT || "XAUUSD-Fundamental-News-Ingestion/2.0")
  };

  if (tokenAuthMethod === "client_secret_basic") {
    if (!clientSecret) {
      throw Object.assign(new Error("TV_MCP_CLIENT_SECRET is required for client_secret_basic"), {
        code: "oauth_not_configured"
      });
    }
    headers.authorization = "Basic " + btoa(`${clientId}:${clientSecret}`);
    body.delete("client_secret");
  } else if (tokenAuthMethod === "client_secret_post") {
    if (!clientSecret) {
      throw Object.assign(new Error("TV_MCP_CLIENT_SECRET is required for client_secret_post"), {
        code: "oauth_not_configured"
      });
    }
    body.set("client_secret", clientSecret);
  } else {
    body.delete("client_secret");
  }

  const response = await fetch(tokenEndpoint, {
    method: "POST",
    headers,
    body: body.toString(),
    signal: AbortSignal.timeout(15000)
  });

  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }

  if (!response.ok) {
    throw Object.assign(new Error(`Token exchange failed with HTTP ${response.status}`), {
      code: "token_exchange_failed",
      status: response.status,
      detail: asObject(payload) || text.slice(0, 500)
    });
  }

  const data = asObject(payload);
  if (!data || !asString(data.access_token)) {
    throw Object.assign(new Error("Token endpoint returned invalid token payload"), {
      code: "token_exchange_failed",
      detail: asObject(payload) || text.slice(0, 500)
    });
  }

  return data;
}

function normalizeTokenPayload(payload, previousRefreshToken = "") {
  const expiresIn = Number.parseInt(String(payload.expires_in || ""), 10);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? nowSeconds() + expiresIn : null;

  return {
    access_token: asString(payload.access_token),
    token_type: asString(payload.token_type) || "Bearer",
    refresh_token: asString(payload.refresh_token) || previousRefreshToken || "",
    scope: asString(payload.scope),
    expires_at: expiresAt,
    updated_at: new Date().toISOString()
  };
}

async function exchangeAuthorizationCode(env, metadata, code, codeVerifier, redirectUri) {
  const tokenPayload = await requestToken(env, metadata, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: asString(env.TV_MCP_CLIENT_ID),
    code_verifier: codeVerifier
  });
  return normalizeTokenPayload(tokenPayload);
}

async function refreshAccessToken(env, metadata, tokenRecord) {
  const refreshToken = asString(tokenRecord.refresh_token);
  if (!refreshToken) {
    throw Object.assign(new Error("Stored OAuth token is missing refresh_token"), {
      code: "token_missing_refresh"
    });
  }
  const tokenPayload = await requestToken(env, metadata, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: asString(env.TV_MCP_CLIENT_ID)
  });
  return normalizeTokenPayload(tokenPayload, refreshToken);
}

async function getStoredToken(env) {
  return readKVJson(env, TOKEN_KEY);
}

async function storeToken(env, tokenRecord) {
  await writeKVJson(env, TOKEN_KEY, tokenRecord);
}

async function getValidAccessToken(env, metadata) {
  const stored = await getStoredToken(env);
  if (!stored) {
    throw Object.assign(new Error("OAuth token has not been authorized yet"), { code: "token_missing" });
  }

  const accessToken = asString(stored.access_token);
  const expiresAt = Number.parseInt(String(stored.expires_at || ""), 10);
  const now = nowSeconds();

  if (accessToken && Number.isFinite(expiresAt) && expiresAt - now > 60) {
    return accessToken;
  }

  const refreshed = await refreshAccessToken(env, metadata, stored);
  await storeToken(env, refreshed);
  return asString(refreshed.access_token);
}

function normalizeArticle(item) {
  const source = asString(item.source || item.provider || item.author || item.site || item.domain);
  const published = item.published || item.published_at || item.datetime || item.time || item.timestamp || null;
  const symbols = asArray(item.symbols || item.tickers) || [];

  return {
    id: asString(item.id || item.uuid),
    title: asString(item.title || item.headline || item.name),
    summary: asString(item.summary || item.shortDescription || item.description || item.snippet),
    url: asString(item.url || item.link || item.storyPath),
    source,
    language: asString(item.language || item.lang),
    published_at: published,
    symbols: symbols.filter((value) => typeof value === "string")
  };
}

function pushCandidateArrays(target, value) {
  if (Array.isArray(value)) {
    target.push(value);
    return;
  }
  const objectValue = asObject(value);
  if (!objectValue) return;

  for (const key of ["articles", "headlines", "data", "results", "items", "news"]) {
    const candidate = objectValue[key];
    if (Array.isArray(candidate)) target.push(candidate);
    else if (candidate && typeof candidate === "object") pushCandidateArrays(target, candidate);
  }

  if (Array.isArray(objectValue.content)) {
    for (const item of objectValue.content) {
      if (Array.isArray(item)) {
        target.push(item);
        continue;
      }
      const contentItem = asObject(item);
      if (!contentItem) continue;
      if (Array.isArray(contentItem.articles)) target.push(contentItem.articles);
      const text = asString(contentItem.text);
      if (!text) continue;
      try {
        const parsed = JSON.parse(text);
        pushCandidateArrays(target, parsed);
      } catch {
        // Ignore non-JSON content entries.
      }
    }
  }
}

// The diagnostic text stored in the last-pull summary (served on /health) and logged. Before 2026-11-27 its
// patterns were written with doubled escapes (a backslash before s), so a Bearer token or access_token=... was never removed;
// it now shares the O5 refusal sanitizer's rules (sanitizeText below).
function redactDiagnosticText(value) {
  return sanitizeText(value, 240);
}

function safeUpstreamDiagnostic(error) {
  const detail = asObject(error?.detail);
  const rpcError = asObject(detail?.error);
  const result = asObject(detail?.result);
  const resultError = asObject(result?.error);
  const selected = rpcError || resultError;
  const content = Array.isArray(result?.content) ? result.content : [];
  const contentText = content.map((item) => asString(asObject(item)?.text)).find(Boolean) || "";
  return {
    code: asString(error?.code) || null,
    upstream_error_code: selected && (typeof selected.code === "string" || typeof selected.code === "number") ? selected.code : null,
    upstream_error_message: redactDiagnosticText(selected?.message || detail?.message || contentText) || null,
    response_shape: detail ? Object.keys(detail).slice(0, 12) : typeof error?.detail === "string" ? "non_json_body" : null
  };
}

function summarizeMcpPayload(payload) {
  const root = asObject(payload) || {};
  const result = asObject(root.result) || {};
  const content = asArray(result.content) || [];
  return {
    top_level_keys: Object.keys(root).slice(0, 12),
    result_keys: Object.keys(result).slice(0, 12),
    has_rpc_error: Boolean(root.error),
    result_is_error: result.isError === true,
    content_types: content.slice(0, 5).map((item) => {
      const entry = asObject(item) || {};
      const text = asString(entry.text);
      let text_is_json = false;
      if (text) {
        try {
          JSON.parse(text);
          text_is_json = true;
        } catch {
          text_is_json = false;
        }
      }
      return {
        type: asString(entry.type) || null,
        text_length: text.length,
        text_is_json
      };
    })
  };
}

function extractMcpErrorText(payload) {
  const root = asObject(payload) || {};
  const result = asObject(root.result) || {};
  const rootError = asObject(root.error);
  const resultError = asObject(result.error);
  const content = asArray(result.content) || [];
  const contentText = content
    .map((item) => asString(asObject(item)?.text))
    .filter(Boolean)
    .join(" ");
  return [
    asString(rootError?.code),
    asString(rootError?.message),
    asString(resultError?.code),
    asString(resultError?.message),
    contentText
  ].filter(Boolean).join(" ");
}

function parseArticlesFromMcpPayload(payload) {
  const candidates = [];
  pushCandidateArrays(candidates, payload);
  const root = asObject(payload);
  if (root && root.result) pushCandidateArrays(candidates, root.result);
  if (root && root.params) pushCandidateArrays(candidates, root.params);

  const merged = [];
  for (const list of candidates) {
    for (const item of list) {
      const objectItem = asObject(item);
      if (!objectItem) continue;
      merged.push(normalizeArticle(objectItem));
    }
  }
  return dedupeArticles(merged);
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
    // Missing/invalid timestamps cannot be proven to belong to the last hour.
    return publishedAt !== null && publishedAt >= cutoff && publishedAt <= now;
  });
}

// `store`/`key`: where the emitted fingerprints live. TradingView news: OAUTH_STORE's SEEN_ARTICLES_KEY; RSS news
// (TV-exit #4): the shadow's own store and key (news:shadow:rss:consumed), not the TradingView path's.
async function filterPreviouslySeenArticles(env, articles, now = Date.now(), { store = env.OAUTH_STORE, key = SEEN_ARTICLES_KEY } = {}) {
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
    const key = articleDedupeKey(article);
    if (!key) continue;
    const fingerprint = await sha256Base64Url(key);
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
    // Keep ingestion available if dedupe state cannot be persisted; per-payload
    // deduplication and the one-hour publication-time filter still apply.
    console.error("news_dedupe_state_write_failed");
  }
  return fresh;
}

function unavailableResponse(status, reason, detail = {}) {
  return json(
    {
      worker: WORKER_NAME,
      provider: PROVIDER,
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

function retryAfterMilliseconds(response, attempt) {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number.parseInt(retryAfter, 10);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  }
  const base = Math.min(300 * 2 ** (attempt - 1), 3000);
  return base + Math.floor(Math.random() * 100);
}

/**
 * QB1 (orchestrator 2026-11-26, O5): the provider's reset time from its refusal. 2026-11-26 the quota ran out at
 * 00:50Z and the refusal matched no known form, so every hourly probe was refused again and pushed the cooldown on by
 * an hour ("expected back" was never the provider's time). Forms read, first match wins: "suspended until HH:MM UTC"
 * (the 2026-11-11 form; also "until HH:MM[:SS] GMT|Z"), an ISO timestamp, "in N seconds|minutes|hours", then the
 * Retry-After header. A time more than 48 hours ahead is not trusted. None: one hour (today's hourly probe).
 * Returns { until, form } with form null when nothing was read.
 */
const QUOTA_COOLDOWN_DEFAULT_MS = 60 * 60 * 1000;
const QUOTA_COOLDOWN_MAX_MS = 48 * 60 * 60 * 1000;
export function quotaCooldown(message, { now = Date.now(), retryAfterMs = null } = {}) {
  const text = asString(message);
  const ok = (ms) => Number.isFinite(ms) && ms > now && ms - now <= QUOTA_COOLDOWN_MAX_MS;
  const clock = text.match(/until\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:UTC|GMT|Z)\b/i);
  if (clock) {
    const [h, m, sec] = [Number(clock[1]), Number(clock[2]), Number(clock[3] || 0)];
    if (h <= 23 && m <= 59 && sec <= 59) {
      const d = new Date(now);
      let until = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, sec, 0);
      if (until <= now) until += 24 * 60 * 60 * 1000;
      if (ok(until)) return { until: new Date(until).toISOString(), form: "until_clock" };
    }
  }
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/);
  if (iso && ok(Date.parse(iso[1]))) return { until: new Date(Date.parse(iso[1])).toISOString(), form: "iso" };
  const rel = text.match(/\bin\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i);
  if (rel) {
    const unit = rel[2].toLowerCase();
    const ms = Number(rel[1]) * (unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1000);
    if (ok(now + ms)) return { until: new Date(now + ms).toISOString(), form: "relative" };
  }
  if (Number.isFinite(Number(retryAfterMs)) && ok(now + Number(retryAfterMs))) return { until: new Date(now + Number(retryAfterMs)).toISOString(), form: "retry_after" };
  return { until: new Date(now + QUOTA_COOLDOWN_DEFAULT_MS).toISOString(), form: null };
}

/** Pure: a refusal's text with no secret in it: bearer tokens, long token-like runs, emails and URLs out; 300 chars. */
// Credential-like key=value pairs (OAuth and API keys); their values are removed, the key kept for reading.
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

export function parseQuotaCooldownUntil(message, now = Date.now(), retryAfterMs = null) {
  const r = quotaCooldown(message, { now, retryAfterMs });
  console.log("tv_quota_refusal", JSON.stringify({ form: r.form, until: r.until, retry_after_ms: Number.isFinite(Number(retryAfterMs)) ? Number(retryAfterMs) : null, text: sanitizeRefusalText(message) }));
  return r.until;
}

async function invokeMcpGetNews(env, metadata, accessToken, symbols, doFetch = (...args) => fetch(...args)) {
  const endpoint = asString(metadata.mcp_endpoint || env.TV_MCP_ENDPOINT || `${getBaseUrl(env)}/mcp`);
  const limit = parsePositiveInt(env.TV_MCP_MAX_ARTICLES, 20);
  const toolName = asString(env.TV_MCP_NEWS_TOOL_NAME || "mcp-tv-get-news");
  const mergedArticles = [];

  for (const symbol of symbols) {
    const requestBody = {
      jsonrpc: "2.0",
      id: randomBase64Url(12),
      method: "tools/call",
      params: {
        name: toolName,
        arguments: { symbol, limit }
      }
    };

    const response = await doFetch(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${accessToken}`,
        "user-agent": asString(env.NEWS_INGEST_USER_AGENT || "XAUUSD-Fundamental-News-Ingestion/2.0")
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(15000)
    });

    const text = await response.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const retryAfter = response.headers.get("retry-after");
      const retryAfterMs = Number.isFinite(Number.parseInt(String(retryAfter || ""), 10))
        ? Number.parseInt(String(retryAfter), 10) * 1000
        : null;
      const upstreamMessage = payload ? extractMcpErrorText(payload) : text;
      const quotaExceeded = /TOOL_QUOTA_EXCEEDED|tool call quota exceeded|access to MCP is suspended/i.test(upstreamMessage);
      const rateLimited = !quotaExceeded && response.status === 429;
      throw Object.assign(new Error(
        quotaExceeded
          ? "TradingView MCP tool quota exceeded"
          : rateLimited
            ? `TradingView MCP rate limited (HTTP 429) for symbol ${symbol}`
            : `TradingView MCP returned HTTP ${response.status} for symbol ${symbol}`
      ), {
        code: quotaExceeded ? "mcp_quota_exceeded" : rateLimited ? "mcp_rate_limited" : "mcp_upstream_error",
        status: quotaExceeded ? 429 : response.status,
        quota_cooldown_until: quotaExceeded
          ? parseQuotaCooldownUntil(upstreamMessage, Date.now(), retryAfterMs)
          : rateLimited ? rateLimitCooldownUntil(retryAfterMs) : null,
        retry_after_ms: retryAfterMs,
        detail: asObject(payload) || text.slice(0, 500)
      });
    }

    if (!payload) {
      throw Object.assign(new Error("TradingView MCP returned non-JSON response"), {
        code: "mcp_invalid_response",
        detail: text.slice(0, 500)
      });
    }

    const resultObject = asObject(payload.result);
    if (payload.error || resultObject?.isError === true) {
      const upstreamMessage = extractMcpErrorText(payload);
      const quotaExceeded = /TOOL_QUOTA_EXCEEDED|tool call quota exceeded|access to MCP is suspended/i.test(upstreamMessage);
      throw Object.assign(new Error(
        quotaExceeded
          ? "TradingView MCP tool quota exceeded"
          : `TradingView MCP get_news tool reported an error for symbol ${symbol}`
      ), {
        code: quotaExceeded ? "mcp_quota_exceeded" : "mcp_tool_error",
        status: quotaExceeded ? 429 : 502,
        quota_cooldown_until: quotaExceeded ? parseQuotaCooldownUntil(upstreamMessage) : null,
        detail: payload
      });
    }

    const symbolArticles = parseArticlesFromMcpPayload(payload).map((article) => ({
      ...article,
      symbols: [...new Set([symbol, ...(asArray(article.symbols) || [])])]
    }));
    mergedArticles.push(...symbolArticles);
  }

  const articles = dedupeArticles(mergedArticles);
  return {
    jsonrpc: "2.0",
    id: "combined-news-result",
    result: {
      content: [{ type: "text", text: JSON.stringify({ articles }) }]
    }
  };
}

async function invokeMcpGetNewsWithRetry(env, metadata, accessToken, symbols, tally = null) {
  // Each provider request is counted per caller (src/provider-usage.mjs).
  const doFetch = tally ? countingFetch(tally) : (...args) => fetch(...args);
  const maxAttempts = parsePositiveInt(env.TV_MCP_MAX_RETRIES, 3);
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      const cooldown = await readQuotaCooldown(env);
      if (cooldown) {
        throw Object.assign(new Error("TradingView MCP quota cooldown active"), {
          code: "mcp_quota_cooldown_active",
          status: 503,
          quota_cooldown_until: cooldown.until
        });
      }
    }
    try {
      const payload = await invokeMcpGetNews(env, metadata, accessToken, symbols, doFetch);
      return { payload, attempt };
    } catch (error) {
      lastError = error;
      if (error?.code === "mcp_quota_exceeded" || error?.code === "mcp_rate_limited") {
        if (tally && error.code === "mcp_quota_exceeded") tally.quota_exceeded = true;
        // Quota suspension or generic HTTP 429: open the shared cooldown and do
        // not retry, so no invocation keeps spending provider quota.
        try {
          await writeQuotaCooldown(
            env,
            error.quota_cooldown_until,
            error.code === "mcp_rate_limited" ? "provider_rate_limited" : "provider_quota_exceeded"
          );
        } catch {
          console.error("provider_quota_cooldown_store_failed");
        }
        break;
      }
      const status = Number.parseInt(String(error?.status || ""), 10);
      const retryable = !Number.isFinite(status) || (status >= 500 && status <= 599);
      if (!retryable || attempt === maxAttempts) break;

      const retryDelay = Number.isFinite(Number(error?.retry_after_ms))
        ? Number(error.retry_after_ms)
        : retryAfterMilliseconds({ headers: { get: () => null } }, attempt);
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }
  }

  throw lastError || new Error("TradingView MCP request failed");
}

async function handleOAuthStart(request, env) {
  if (!hasOAuthConfig(env)) {
    return unavailableResponse(503, "OAuth configuration is incomplete", {
      oauth_configured: false
    });
  }

  let metadata;
  try {
    metadata = await fetchOAuthMetadata(env);
  } catch (error) {
    return unavailableResponse(503, "OAuth metadata unavailable", {
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error"
    });
  }

  const state = randomBase64Url(24);
  const codeVerifier = randomBase64Url(48);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const redirectUri = asString(env.TV_MCP_REDIRECT_URI).trim();
  const scope = asString(env.TV_MCP_SCOPE || "").trim();
  const resource = asString(env.TV_MCP_RESOURCE || "").trim();

  await writeKVJson(
    env,
    STATE_PREFIX + state,
    {
      created_at: new Date().toISOString(),
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      scope,
      resource
    },
    OAUTH_STATE_TTL_SECONDS
  );

  const authUrl = new URL(metadata.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", asString(env.TV_MCP_CLIENT_ID).trim());
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  if (scope) authUrl.searchParams.set("scope", scope);
  if (resource) authUrl.searchParams.set("resource", resource);

  const url = new URL(request.url);
  if (url.searchParams.get("format") === "json") {
    return json({ authorization_url: authUrl.toString(), state });
  }
  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl.toString(),
      "set-cookie": `${OAUTH_COOKIE}=${state}.${codeVerifier}; Max-Age=${OAUTH_STATE_TTL_SECONDS}; Path=/oauth; HttpOnly; Secure; SameSite=Lax`,
      "cache-control": "no-store"
    }
  });
}

function readOAuthCookie(request, state) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== OAUTH_COOKIE) continue;
    const value = rest.join("=");
    const dot = value.indexOf(".");
    if (dot <= 0) return null;
    const cookieState = value.slice(0, dot);
    const codeVerifier = value.slice(dot + 1);
    // Only accept the cookie for the exact state TradingView echoed back.
    if (cookieState !== state || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)) return null;
    return { code_verifier: codeVerifier };
  }
  return null;
}

const CLEAR_OAUTH_COOKIE = { "set-cookie": `${OAUTH_COOKIE}=; Max-Age=0; Path=/oauth; HttpOnly; Secure; SameSite=Lax` };

async function handleOAuthCallback(request, env) {
  if (!hasOAuthConfig(env)) {
    return unavailableResponse(503, "OAuth configuration is incomplete", {
      oauth_configured: false
    });
  }

  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    return json({
      worker: WORKER_NAME,
      provider: PROVIDER,
      oauth_authorized: false,
      error: errorParam,
      error_description: url.searchParams.get("error_description") || ""
    }, 400);
  }

  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state) {
    return json({ error: "Missing OAuth code or state" }, 400);
  }

  const configuredRedirectUri = asString(env.TV_MCP_REDIRECT_URI).trim();
  const kvRecord = await readKVJson(env, STATE_PREFIX + state);
  await deleteKVKey(env, STATE_PREFIX + state);
  const cookieRecord = kvRecord ? null : readOAuthCookie(request, state);
  const stateRecord = kvRecord || (cookieRecord ? { ...cookieRecord, redirect_uri: configuredRedirectUri } : null);
  if (!stateRecord) {
    return json({
      error: "Invalid or expired OAuth state",
      hint: "Open /oauth/start again and finish the TradingView login within 15 minutes in the same browser, without reloading the callback page."
    }, 400, CLEAR_OAUTH_COOKIE);
  }

  const codeVerifier = asString(stateRecord.code_verifier);
  const expectedRedirect = asString(stateRecord.redirect_uri);
  const configuredRedirect = asString(env.TV_MCP_REDIRECT_URI).trim();
  if (!codeVerifier) {
    return json({ error: "Invalid PKCE verifier for OAuth state" }, 400);
  }
  if (!expectedRedirect || expectedRedirect !== configuredRedirect) {
    return json({ error: "Configured redirect URI does not match OAuth state redirect URI" }, 400);
  }

  let metadata;
  try {
    metadata = await fetchOAuthMetadata(env);
  } catch (error) {
    return unavailableResponse(503, "OAuth metadata unavailable", {
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error"
    });
  }

  try {
    const tokenRecord = await exchangeAuthorizationCode(env, metadata, code, codeVerifier, configuredRedirect);
    await storeToken(env, tokenRecord);
    return json({
      worker: WORKER_NAME,
      provider: PROVIDER,
      oauth_authorized: true,
      token_type: tokenRecord.token_type,
      expires_at: tokenRecord.expires_at,
      scope: tokenRecord.scope
    }, 200, CLEAR_OAUTH_COOKIE);
  } catch (error) {
    const status = Number.parseInt(String(error?.status || ""), 10);
    const safeStatus = Number.isFinite(status) && status >= 400 && status < 600 ? status : 502;
    return json({
      worker: WORKER_NAME,
      provider: PROVIDER,
      oauth_authorized: false,
      error: "OAuth token exchange failed",
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error",
      upstream_status: Number.isFinite(status) ? status : null
    }, safeStatus);
  }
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
  if (!env.OAUTH_STORE) return null;
  try {
    const raw = await env.OAUTH_STORE.get(LAST_SCHEDULED_PULL_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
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

/**
 * The gateway's state for the AI Worker's health check (2026-11-11 13:05 UTC: the provider quota ran out,
 * every OHLCV and news pull paused until 00:00 UTC, and no alert said why). Read-only: booleans,
 * times and reasons, never a token.
 */
/** The day's calls in short: total, failed, per caller, and when the quota ran out. */
function summarizeUsage(day) {
  if (!day) return null;
  return {
    date: day.date, total: day.total, failed: day.failed,
    by_caller: Object.fromEntries(Object.entries(day.by_caller || {}).map(([caller, v]) => [caller, v.calls])),
    quota_exceeded_at: day.quota_exceeded_at, quota_exceeded_by: day.quota_exceeded_by
  };
}

export async function gatewayStatus(env) {
  const token = await getStoredToken(env);
  const tokenExpiresAt = Number.parseInt(String(token?.expires_at || ""), 10);
  const hasUsableAccessToken = Boolean(asString(token?.access_token)) && (!Number.isFinite(tokenExpiresAt) || tokenExpiresAt > nowSeconds());
  const cooldown = await readQuotaCooldown(env);
  const last = await readLastScheduledPull(env);
  const usage = await readUsage(env);
  return {
    oauth_authorized: hasUsableAccessToken || Boolean(asString(token?.refresh_token)),
    cooldown_until: cooldown?.until || null,
    cooldown_reason: cooldown?.reason || null,
    last_news_pull: last ? { status: last.status ?? null, checked_at: last.checked_at ?? null, failure_reason: last.failure_reason ?? null } : null,
    // The provider calls this gateway made today, per caller (src/provider-usage.mjs): counts only.
    calls_today: summarizeUsage(usage?.today),
    // The account budget's expected headroom today (src/provider-usage.mjs budgetHeadroom, 2026-11-17).
    budget: usage?.today ? budgetHeadroom(usage.today, { config: budgetConfig(env) }) : null
  };
}

/**
 * /health is read every 30 seconds by Nexus (through /api/status) and by the Drift Detector: each call read
 * 19 KV keys (resource audit 2026-11-14). The body is kept per isolate for HEALTH_CACHE_MS
 * (TV_HEALTH_CACHE_SECONDS, "0" for none), so an isolate reads KV for it at most once a minute.
 */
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
  const symbols = parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS);
  // Every KV read at once: the Drift Detector gives /health 5 seconds, and sequential reads on a cold
  // isolate took longer once (2026-11-13 02:00 UTC).
  const [token, providerCooldown, lastScheduledPull, providerCalls, newsShadow] = await Promise.all([
    getStoredToken(env), readQuotaCooldown(env), readLastScheduledPull(env), readUsage(env), readNewsShadow(env)
  ]);
  const tokenExpiresAt = Number.parseInt(String(token?.expires_at || ""), 10);
  const hasUsableAccessToken = Boolean(asString(token?.access_token)) && (!Number.isFinite(tokenExpiresAt) || tokenExpiresAt > nowSeconds());
  const hasRefreshToken = Boolean(asString(token?.refresh_token));

  return {
    worker: WORKER_NAME,
    status: "ok",
    // The Worker name is historical: it is the single TradingView MCP gateway
    // (one OAuth grant, one account-wide quota cooldown) for news and OHLCV.
    role: "tradingview-mcp-gateway",
    services: {
      news: { transport: "http+cron", endpoints: ["POST /pull"], cron: "4 * * * *" },
      ohlcv: { transport: "rpc", entrypoint: "TvGateway", consumers: ["xauusd-tradingview-pull-adapter"] }
    },
    // TV-exit #4: the news comes from the publishers' feeds (rss) or TradingView MCP; the gateway's other
    // services (OHLCV, calendar) still use the TradingView grant until TV-exit #7.
    provider: newsSource(env) === "rss" ? RSS_PROVIDER : PROVIDER,
    news_source: newsSource(env),
    news_store: env.NEWS_SHADOW ? "news_shadow" : "oauth_store",
    symbols,
    ingest_auth_configured: Boolean(asString(env.INGEST_SECRET)),
    oauth_configured: hasOAuthConfig(env),
    oauth_authorized: hasUsableAccessToken || hasRefreshToken,
    oauth_redirect_uri_configured: Boolean(asString(env.TV_MCP_REDIRECT_URI).trim()),
    oauth_client_id_configured: Boolean(asString(env.TV_MCP_CLIENT_ID).trim()),
    oauth_store_configured: Boolean(env.OAUTH_STORE),
    ohlcv_gateway: "rpc:TvGateway",
    provider_cooldown_until: providerCooldown?.until || null,
    provider_cooldown_reason: providerCooldown?.reason || null,
    // Public route: status, counts, codes and timestamps only (RD, orchestrator 2026-11-27). The upstream
    // diagnostic's free text stays in the stored summary (sanitized) and the ingest log, never here.
    last_scheduled_ingest: publicLastPull(lastScheduledPull),
    // TradingView MCP calls this gateway made, per caller and UTC hour, today and yesterday
    // (2026-11-11: the account's quota ran out at 13:05 UTC and nothing said who had spent it).
    provider_calls: providerCalls,
    // The account's daily limit and the chart's reserve right now (src/provider-usage.mjs chartReserve):
    // whether a news pull would be held back for the gold chart (owner 2026-11-14, shown in Nexus Status).
    provider_daily_limit: parsePositiveInt(env.TV_PROVIDER_DAILY_LIMIT, PROVIDER_DAILY_LIMIT),
    // News without TradingView, in shadow (src/news-sources.mjs): the last run per source and today's totals.
    news_shadow: newsShadow,
    chart_reserve: providerCalls?.today ? { ...chartReserve(providerCalls.today, { wanted: symbols.length, limit: budgetConfig(env).cap }), enabled: asString(env.TV_NEWS_RESERVE).trim().toLowerCase() !== "off" } : null,
    // The account budget (2026-11-17): one cap for every caller, chart first, then the calendar, news last.
    account_budget: providerCalls?.today ? { ...budgetHeadroom(providerCalls.today, { config: budgetConfig(env) }), enabled: asString(env.TV_ACCOUNT_BUDGET).trim().toLowerCase() !== "off" } : null
  };
}

/** The rss run older than this is not the hour's news (a missed cron): the pull answers with no articles. */
const RSS_PULL_MAX_AGE_MS = 2 * 60 * 60 * 1000;
async function handleRssPull(env, options = {}) {
  const symbols = parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS);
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

async function handlePull(request, env, ctx, options = {}) {
  if (!asString(env.INGEST_SECRET)) {
    return unavailableResponse(503, "INGEST_SECRET is not configured");
  }

  if (getBearer(request) !== env.INGEST_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }

  // TV-exit #4 (2026-11-28): with NEWS_SOURCE "rss" the hour's news is what the last scheduled run first saw in
  // the publishers' feeds and GDELT (src/news-sources.mjs rssArticles). No TradingView call, no OAuth, no quota.
  if (newsSource(env) === "rss") return handleRssPull(env, options);

  if (!hasOAuthConfig(env)) {
    return unavailableResponse(503, "TradingView MCP OAuth is not configured", {
      oauth_configured: false
    });
  }

  const symbols = parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS);
  const cacheKey = new Request(new URL(`/_internal/tv-mcp-cache?symbols=${encodeURIComponent(symbols.join(","))}`, request.url), {
    method: "GET"
  });
  const cache = caches.default;
  // The shared copy of the last pull (owner 2026-11-14, the TradingView quota): the edge cache is per data
  // centre, so the AI Worker's pull a minute after the scheduled one missed it and called the provider
  // again every hour (60 calls on 2026-11-13, the same headlines). KV is read in every data centre.
  const sharedKey = `${SHARED_PULL_PREFIX}${symbols.join(",")}`;
  if (!options.forceRefresh) {
    let cached = await cache.match(cacheKey);
    let fromShared = false;
    if (!cached) {
      const shared = await readSharedPull(env, sharedKey, parsePositiveInt(env.TV_MCP_SHARED_CACHE_SECONDS, SHARED_PULL_SECONDS));
      if (shared) { cached = new Response(JSON.stringify(shared)); fromShared = true; }
    }
    if (cached) {
      const payload = await cached.json();
      const recentCachedArticles = filterRecentArticles(asArray(payload.articles) || []);
      const cachedArticles = options.skipSeenTracking === true
        ? recentCachedArticles
        : await filterPreviouslySeenArticles(env, recentCachedArticles);
      if (cachedArticles.length > 0) {
        return json({ ...payload, articles: cachedArticles, count: cachedArticles.length, cache: "hit" });
      }
      if (recentCachedArticles.length > 0) {
        // The cache is fresh but all items have already been emitted. Return an
        // empty cache hit instead of making another provider request.
        return json({ ...payload, articles: [], count: 0, available: true, cache: "hit", duplicate_count: recentCachedArticles.length });
      }
      // The shared copy is the provider's answer of minutes ago: when it held no headline of the last hour,
      // asking again now finds none either (production 2026-11-14 04:04/04:06 UTC, a Saturday).
      if (fromShared) {
        return json({ ...payload, articles: [], count: 0, available: true, cache: "hit", shared: true });
      }
      // A cache containing only stale/undated headlines is not valid for the
      // one-hour news window. Continue to upstream unless the quota cooldown blocks it.
    }
  }

  // Cached headlines are safe to serve during provider cooldown. Enforce the
  // circuit breaker only before OAuth discovery or an upstream MCP request.
  const cooldown = await readQuotaCooldown(env);
  if (cooldown) {
    return unavailableResponse(503, "TradingView MCP quota cooldown active", {
      failure_code: "provider_quota_exceeded",
      retry_at: cooldown.until
    });
  }

  // The chart comes first (src/provider-usage.mjs chartReserve): a news pull that would leave the gold
  // chart without calls before UTC midnight waits. TV_NEWS_RESERVE "off" leaves the check out.
  // Since 2026-11-17 the account budget (admitCalls): news last, within its daily cap, and only while the
  // chart's need to midnight and the calendar's remaining calls still fit under the account cap.
  if (asString(env.TV_NEWS_RESERVE).trim().toLowerCase() !== "off") {
    const verdict = admitCalls(await readToday(env), { caller: asString(options.caller) || "news_http", wanted: symbols.length, config: budgetConfig(env) });
    if (!verdict.allowed) {
      return unavailableResponse(503, verdict.reason === "news_daily_cap" ? "Today's TradingView calls for news are used up" : "TradingView calls are reserved for the gold chart today", {
        failure_code: verdict.reason === "news_daily_cap" ? "news_daily_cap" : "reserved_for_chart",
        reserve: verdict.reserve ?? verdict,
        retry_at: verdict.retry_at
      });
    }
  }

  let metadata;
  try {
    metadata = await fetchOAuthMetadata(env);
  } catch (error) {
    return unavailableResponse(503, "TradingView MCP OAuth metadata unavailable", {
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error"
    });
  }

  let accessToken;
  try {
    accessToken = await getValidAccessToken(env, metadata);
  } catch (error) {
    return unavailableResponse(503, "TradingView MCP OAuth token unavailable", {
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error"
    });
  }

  try {
    // Who spent the provider quota (2026-11-11): the scheduled pull, the AI Worker's RPC or POST /pull.
    const tally = usageTally(asString(options.caller) || "news_http");
    let pulled;
    try { pulled = await invokeMcpGetNewsWithRetry(env, metadata, accessToken, symbols, tally); }
    finally { await recordUsage(env, tally); }
    const { payload, attempt } = pulled;
    const recentArticles = filterRecentArticles(parseArticlesFromMcpPayload(payload));
    // Scheduled pulls warm the shared cache; only a consumer pull may mark
    // articles as emitted, otherwise the AI Worker could miss fresh news.
    const articles = options.skipSeenTracking === true
      ? recentArticles
      : await filterPreviouslySeenArticles(env, recentArticles);
    const result = {
      worker: WORKER_NAME,
      provider: PROVIDER,
      fetched_at: new Date().toISOString(),
      symbols,
      count: articles.length,
      available: true,
      fetch_attempts: attempt,
      articles,
      ...(articles.length === 0 ? { payload_diagnostics: summarizeMcpPayload(payload) } : {})
    };

    const cacheTtl = parsePositiveInt(env.TV_MCP_CACHE_TTL_SECONDS, 120);
    const cacheResponse = new Response(JSON.stringify(result), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": `public, max-age=${cacheTtl}`
      }
    });
    ctx.waitUntil(cache.put(cacheKey, cacheResponse));
    // The shared copy: every article of the pull (a consumer filters its seen ones when it reads it).
    ctx.waitUntil(writeSharedPull(env, sharedKey, { ...result, articles: recentArticles, count: recentArticles.length }, parsePositiveInt(env.TV_MCP_SHARED_CACHE_SECONDS, SHARED_PULL_SECONDS)));

    return json({ ...result, cache: "miss" });
  } catch (error) {
    const status = Number.parseInt(String(error?.status || ""), 10);
    if (status === 401 || status === 403) {
      return unavailableResponse(503, "TradingView MCP OAuth authorization failed", {
        upstream_status: status,
        detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error"
      });
    }
    const safeStatus = Number.isFinite(status) ? 502 : 502;
    return unavailableResponse(safeStatus, "TradingView MCP get_news failed", {
      upstream_status: Number.isFinite(status) ? status : null,
      detail: error instanceof Error ? sanitizeText(error.message, 300) : "Unknown error",
      upstream_diagnostic: safeUpstreamDiagnostic(error)
    });
  }
}

/** Shared-grant OHLCV runner used by the TvGateway RPC entrypoint (src/worker.mjs). */
/**
 * Internal pull for RPC callers (the AI Worker's NEWS_INGESTION binding).
 * Runs the same handler as POST /pull with this Worker's own INGEST_SECRET, so
 * the caller needs no shared secret. Returns the JSON body of /pull.
 */
export async function runNewsPull(env, ctx, { forceRefresh = false } = {}) {
  const request = new Request("https://news.cryptophys.work/pull", {
    method: "POST",
    headers: { authorization: `Bearer ${asString(env.INGEST_SECRET)}` }
  });
  const response = await handlePull(request, env, ctx, { forceRefresh: forceRefresh === true, caller: "news_ai_worker" });
  const body = await response.json().catch(() => ({}));
  return { ...body, rpc_http_status: response.status };
}

/**
 * The account budget (src/provider-usage.mjs admitCalls, 2026-11-17): a job is admitted against today's calls
 * of every caller before it calls the provider. A refused chart job answers like the provider's quota (until
 * the next UTC midnight) so the pull adapter stops asking and the MT5 fallback takes over; others wait.
 * TV_ACCOUNT_BUDGET "off" leaves the check out. Never throws: no count, no refusal.
 */
async function admission(env, caller, wanted) {
  if (asString(env.TV_ACCOUNT_BUDGET).trim().toLowerCase() === "off") return null;
  try {
    const verdict = admitCalls(await readToday(env), { caller, wanted, config: budgetConfig(env) });
    return verdict.allowed ? null : verdict;
  } catch { return null; }
}

/** Runs one gateway job with its provider calls counted for `caller` (src/provider-usage.mjs). */
async function counted(env, caller, run, wanted = 1) {
  const refused = await admission(env, caller, wanted);
  if (refused) {
    console.log("tv_budget_refused", JSON.stringify({ caller, reason: refused.reason, total: refused.total, cap: refused.cap, wanted: refused.wanted }));
    return refused.class === "chart"
      ? { status: 429, body: { error: "account_budget_exhausted", quota_cooldown_until: refused.retry_at, budget: refused, results: [] } }
      : { status: 503, body: { error: refused.reason, retry_at: refused.retry_at, budget: refused } };
  }
  const tally = usageTally(caller);
  try {
    const result = await run(gatewayDeps(tally));
    if (result?.body?.error === "mcp_quota_exceeded") tally.quota_exceeded = true;
    return result;
  } finally {
    await recordUsage(env, tally);
  }
}

export function runTvEconomicCalendar(env, request, caller = "calendar") {
  return counted(env, caller, (deps) => runEconomicCalendar(env, request, deps));
}

function gatewayDeps(tally = null) {
  return {
    fetch: tally ? countingFetch(tally) : (...args) => fetch(...args),
    requestId: () => randomBase64Url(12),
    fetchOAuthMetadata,
    getValidAccessToken,
    readQuotaCooldown,
    writeQuotaCooldown,
    parseQuotaCooldownUntil,
    rateLimitCooldownUntil,
    extractMcpErrorText
  };
}

export function runTvOhlcv(env, requests, caller = "pull_adapter") {
  return counted(env, caller, (deps) => runOhlcvRequests(env, requests, deps), Array.isArray(requests) ? requests.length : 1);
}

export const internals = {
  parseArticlesFromMcpPayload,
  dedupeArticles,
  filterRecentArticles,
  filterPreviouslySeenArticles,
  normalizeArticle,
  normalizeTokenPayload,
  resolveTokenAuthMethod,
  rateLimitCooldownUntil,
  writeQuotaCooldown,
  readQuotaCooldown,
  resetForTests() {
    metadataCache = { value: null, expiresAt: 0 };
  }
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // The news shadow's comparison report (measurement phase A, 2026-11-17): read-only, public headlines only.
    if (request.method === "GET" && url.pathname === "/shadow/report") {
      const days = await readShadowDays(env, url.searchParams.get("days") || 7);
      return new Response(JSON.stringify(shadowReport(days), null, 0), { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      // Version provenance (owner 2026-11-15, P5): injected by the deploy workflow.
      return json({ ...(await cachedHealth(env)), commit: String(env.DEPLOY_COMMIT ?? "").slice(0, 12) || null, deployed_at: env.DEPLOYED_AT ?? null });
    }

    if (request.method === "GET" && url.pathname === "/oauth/start") {
      return handleOAuthStart(request, env);
    }

    if (request.method === "GET" && url.pathname === "/oauth/callback") {
      return handleOAuthCallback(request, env);
    }

    if (request.method === "POST" && url.pathname === "/pull") {
      return handlePull(request, env, ctx);
    }

    return json(
      {
        error: "Not found",
        endpoints: ["GET /health", "GET /oauth/start", "GET /oauth/callback", "POST /pull"]
      },
      404
    );
  },

  async scheduled(_controller, env, ctx) {
    const checkedAt = new Date().toISOString();
    // The shadow's own namespace, once bound: its keys are copied out of OAUTH_STORE once (prefix news:shadow: only).
    if (env.NEWS_SHADOW) {
      const carried = await carryOverShadow(env);
      if (carried.status !== "done_before") console.log("news_shadow_carry_over", JSON.stringify({ status: carried.status, copied: carried.copied ?? 0, ...(carried.error ? { error: sanitizeText(carried.error, 80) } : {}) }));
    }
    // TV-exit #4 (2026-11-28): with NEWS_SOURCE "rss" this hour's news is the feeds' run, awaited here so the AI
    // Worker's pull at :06 finds it. TradingView is not asked (0 calls for news); the run has no TradingView side.
    if (newsSource(env) === "rss") {
      try {
        const r = await runNewsShadow(env, { tvArticles: [], tvStatus: "not_pulled" });
        const count = Number(r?.rss?.count) || 0;
        const status = r?.rss?.status === "ok" ? (count > 0 ? "ok" : "empty") : "error";
        const summary = { status, checked_at: checkedAt, fetched_at: r?.at ?? null, article_count: count, provider: RSS_PROVIDER, news_source: "rss", sources_ok: r?.rss?.sources_ok ?? null, first_run: r?.rss?.first_run ?? null, symbols: parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS), http_status: null, pull_attempts: 0, failure_reason: status === "error" ? (asString(r?.rss?.error) || asString(r?.status) || "error") : null };
        if (env.OAUTH_STORE) await env.OAUTH_STORE.put(LAST_SCHEDULED_PULL_KEY, JSON.stringify(summary), { expirationTtl: 60 * 60 * 24 * 7 });
        console.log("news_rss_run", JSON.stringify({ status, article_count: count, sources_ok: summary.sources_ok, shadow_recent: r?.shadow_recent ?? null }));
      } catch (error) {
        console.error("news_rss_run_failed", JSON.stringify({ error: error instanceof Error ? sanitizeText(error.message, 200) : "Unknown error" }));
      }
      return;
    }
    try {
      const request = new Request("https://news.cryptophys.work/pull", {
        method: "POST",
        headers: { authorization: `Bearer ${asString(env.INGEST_SECRET)}` }
      });
      // One scheduled invocation performs one pull only. Empty results are valid
      // and must not trigger a second quota-consuming provider request.
      const response = await handlePull(request, env, ctx, { skipSeenTracking: true, caller: "news_cron" });
      const payload = await response.json().catch(() => ({}));
      const pullAttempt = 1;
      const articles = Array.isArray(payload.articles) ? payload.articles : [];
      const articleCount = Number.isFinite(Number(payload.count)) ? Number(payload.count) : articles.length;
      const available = payload.available === true;
      const status = response.ok && available && articleCount > 0
        ? "ok"
        : response.ok && available
          ? "empty"
          : "error";
      const summary = {
        status,
        checked_at: checkedAt,
        fetched_at: asString(payload.fetched_at) || null,
        article_count: articleCount,
        symbols: Array.isArray(payload.symbols) ? payload.symbols.filter((item) => typeof item === "string").slice(0, 10) : parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS),
        cache: asString(payload.cache) || null,
        http_status: response.status,
        pull_attempts: pullAttempt,
        payload_diagnostics: payload.payload_diagnostics && typeof payload.payload_diagnostics === "object" ? payload.payload_diagnostics : null,
        failure_reason: asString(payload.reason) || null,
        failure_diagnostic: payload.upstream_diagnostic && typeof payload.upstream_diagnostic === "object" ? payload.upstream_diagnostic : null,
        upstream_status: Number.isFinite(Number(payload.upstream_status)) ? Number(payload.upstream_status) : null
      };
      if (env.OAUTH_STORE) {
        await env.OAUTH_STORE.put(LAST_SCHEDULED_PULL_KEY, JSON.stringify(summary), { expirationTtl: 60 * 60 * 24 * 7 });
      }
      // News without TradingView, in shadow (src/news-sources.mjs): compared with this pull's headlines.
      ctx.waitUntil(runNewsShadow(env, { tvArticles: articles, tvStatus: status === "error" ? (asString(payload.failure_code) || asString(payload.reason) || "error") : status }).then((r) => console.log("news_shadow", JSON.stringify({ status: r.status, shadow_recent: r.shadow_recent, tv_recent: r.tv_recent, overlap: r.overlap, lead_minutes: r.lead_minutes }))).catch(() => {}));
      const message = JSON.stringify(summary);
      if (status === "ok") console.log("scheduled_news_ingest_success", message);
      else if (status === "empty") console.warn("scheduled_news_ingest_empty", message);
      else console.error("scheduled_news_ingest_failed", message);
    } catch (error) {
      const summary = {
        status: "error",
        checked_at: checkedAt,
        fetched_at: null,
        article_count: 0,
        symbols: parseCsv(env.TV_MCP_SYMBOLS, DEFAULT_SYMBOLS),
        cache: null,
        http_status: 500
      };
      if (env.OAUTH_STORE) {
        try {
          await env.OAUTH_STORE.put(LAST_SCHEDULED_PULL_KEY, JSON.stringify(summary), { expirationTtl: 60 * 60 * 24 * 7 });
        } catch {
          // Keep the scheduled invocation from failing on a secondary status-write error.
        }
      }
      console.error("scheduled_news_ingest_failed", JSON.stringify({
        ...summary,
        error: error instanceof Error ? sanitizeText(error.message, 200) : "Unknown error"
      }));
    }
  }
};
