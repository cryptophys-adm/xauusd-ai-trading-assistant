// Which price feed a candle was built on (the MT5 fallback, docs/RFC_MT5_FALLBACK.md). The pull adapter
// marks the OANDA:XAUUSD 1m series with `fallback.since_sec` while it holds the broker's bars (its KV
// namespace is this Worker's SIGNAL_CACHE); a candle that closes after that time was built on them.
const M1_KEY = "market-data:v2:series:OANDA:XAUUSD|1m";
const TF_MS = Object.freeze({ "5": 300_000, "15": 900_000, "60": 3_600_000, "240": 14_400_000, "1D": 86_400_000 });

/** Pure: the close (ms) of a candle key "OANDA:XAUUSD:<tf>:<open ms>", or null. */
export function keyCloseOf(candleKey) {
  const parts = String(candleKey ?? "").split(":");
  const open = Number(parts.at(-1)), tf = TF_MS[parts.at(-2)];
  return Number.isFinite(open) && tf ? open + tf : null;
}

/** The fallback's start (ms) while the 1m series holds broker bars, else null. Never throws. */
export async function fallbackSinceMs(env) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null");
    const since = Number(r?.fallback?.since_sec);
    return Number.isFinite(since) ? since * 1000 : null;
  } catch { return null; }
}

/** The running fallback's corpus source ("mt5:<server>:<symbol>", MX1) while the 1m series holds broker bars, else null. */
export async function fallbackSourceOf(env) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null");
    return Number.isFinite(Number(r?.fallback?.since_sec)) && typeof r?.fallback?.source === "string" && r.fallback.source ? r.fallback.source : null;
  } catch { return null; }
}

/**
 * The running fallback's last broker bar (ms, its open) and its source while the 1m series holds broker bars, else null
 * (2026-11-27: the stale-data alert named only the TradingView pause while the broker's bars had stopped too).
 */
export async function fallbackLastBar(env) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null");
    if (!Number.isFinite(Number(r?.fallback?.since_sec))) return null;
    const t = Number(r?.candles?.at(-1)?.time);
    return { last_ms: Number.isFinite(t) ? t * 1000 : null, source: typeof r.fallback.source === "string" ? r.fallback.source : null };
  } catch { return null; }
}

/**
 * EP1 (2026-12-02): the latest 1m close of the feed's series and that bar's open (ms), or null. Never throws.
 * The decision engine reads it once, after the council, to say where price stood when the plan was handed out.
 */
export async function latestM1Close(env) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null");
    const c = Array.isArray(r?.candles) ? r.candles.at(-1) : null;
    const close = Number(c?.close), t = Number(c?.time);
    return Number.isFinite(close) && close > 0 && Number.isFinite(t) ? { close, bar_open_ms: t * 1000 } : null;
  } catch { return null; }
}

/**
 * The feed labels (TV-exit #2): "tradingview"; "mt5_fallback" (the broker's bars while TradingView is down); "mt5" (MT5 is
 * the primary feed, FEED_PRIMARY "mt5" in the pull adapter, and the feed bridge's bars serve); "mt5_executor" (MT5 is the
 * primary feed but the feed bridge is stale, so the executor's own broker serves, another venue: the degraded case).
 */
export const FEED_LABELS = Object.freeze(["tradingview", "mt5_fallback", "mt5", "mt5_executor"]);
/** Pure: a known feed label, else "tradingview". */
export function feedLabel(x) {
  return FEED_LABELS.includes(x) ? x : "tradingview";
}

/** The feed a candle closing at `closeMs` was built on: see FEED_LABELS. Never throws. */
export async function feedAt(env, closeMs) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null");
    const since = Number(r?.fallback?.since_sec) * 1000;
    if (!Number.isFinite(since) || !Number.isFinite(closeMs) || closeMs <= since) return "tradingview";
    if (r.fallback.primary === "mt5") return r.fallback.feed === true ? "mt5" : "mt5_executor";
    return "mt5_fallback";
  } catch { return "tradingview"; }
}

// ---------------------------------------------------------------- the owner's switch (2026-11-11)
// Owner 2026-11-11: a switch for the MT5 fallback in the War Room ("owner akan mengaktifkan untuk
// fallback"). Stored in the KV namespace this Worker shares with the pull adapter (SIGNAL_CACHE = its
// MARKET_DATA_CACHE), read by the pull adapter before each fallback step. Unset means the pull adapter's
// own FEED_FALLBACK_MODE ("auto" in production). Changed only by a person through Omega (Access, a
// reason), audited in D1 feed_fallback_events and reported to Telegram.
export const FEED_FALLBACK_KEY = "market-data:v2:feed-fallback-mode";
export const FEED_FALLBACK_MODES = Object.freeze(["auto", "off"]);
const FEED_EVENTS_SCHEMA = `CREATE TABLE IF NOT EXISTS feed_fallback_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, mode TEXT NOT NULL, previous_mode TEXT, reason TEXT NOT NULL, actor TEXT NOT NULL)`;
const clip = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n) : "");

async function readSwitch(env) {
  try {
    const r = JSON.parse((await env?.SIGNAL_CACHE?.get?.(FEED_FALLBACK_KEY)) || "null");
    return r && FEED_FALLBACK_MODES.includes(r.mode) ? r : null;
  } catch { return null; }
}

/** The switch, whether a fallback runs now, the broker corpus' freshness and the last changes. Never throws. */
export async function readFeedFallback(env, { now = Date.now() } = {}) {
  const sw = await readSwitch(env);
  const since = await fallbackSinceMs(env);
  let corpus = null, events = [];
  try {
    const src = await env?.DB?.prepare?.("SELECT source, last_minute_ms FROM corpus_sources WHERE last_minute_ms IS NOT NULL AND source LIKE 'mt5:%' ORDER BY updated_ms DESC LIMIT 1").first();
    if (src) corpus = { source: src.source, last_bar_close: new Date(Number(src.last_minute_ms) + 60_000).toISOString(), age_s: Math.max(0, Math.round((now - Number(src.last_minute_ms) - 60_000) / 1000)) };
  } catch { corpus = null; }
  try {
    await env.DB.prepare(FEED_EVENTS_SCHEMA).run();
    events = (await env.DB.prepare("SELECT at, mode, previous_mode, reason, actor FROM feed_fallback_events ORDER BY id DESC LIMIT 10").all())?.results || [];
  } catch { events = []; }
  return {
    mode: sw?.mode ?? "auto", mode_source: sw ? "owner" : "default",
    set_at: sw?.at ?? null, set_by: sw?.actor ?? null, reason: sw?.reason ?? null,
    active: since !== null, active_since: since !== null ? new Date(since).toISOString() : null,
    // Why the fallback runs and when TradingView is expected back (2026-11-17), only while it runs.
    cause: since !== null ? await readFallbackCause(env, { now }) : null,
    corpus, events
  };
}

/** The owner's change of the switch: a mode, a reason, a person. Audited; returns the new state. */
export async function setFeedFallback(env, { mode, reason = "", actor = "" } = {}, { now = Date.now() } = {}) {
  if (!FEED_FALLBACK_MODES.includes(mode)) return { ok: false, error: `mode must be one of ${FEED_FALLBACK_MODES.join(", ")}` };
  const who = clip(actor, 200), why = clip(reason, 200);
  if (!who) return { ok: false, error: "actor is required" };
  if (!why) return { ok: false, error: "a reason is required" };
  if (!env?.SIGNAL_CACHE?.put) return { ok: false, error: "kv_unavailable" };
  const previous = (await readSwitch(env))?.mode ?? "auto";
  const record = { mode, reason: why, actor: who, at: new Date(now).toISOString() };
  await env.SIGNAL_CACHE.put(FEED_FALLBACK_KEY, JSON.stringify(record));
  try {
    await env.DB.prepare(FEED_EVENTS_SCHEMA).run();
    await env.DB.prepare("INSERT INTO feed_fallback_events (at, mode, previous_mode, reason, actor) VALUES (?, ?, ?, ?, ?)").bind(record.at, mode, previous, why, who).run();
  } catch (error) {
    console.error("feed_fallback_audit_failed", error instanceof Error ? error.message : String(error));
  }
  return { ok: true, mode, previous_mode: previous, changed: previous !== mode, at: record.at };
}

// ---------------------------------------------------------------- why the fallback runs (2026-11-17)
// Owner 2026-11-17 ("setuju perbaikan alert dan kuota", relayed): the fallback alert said "TradingView is down"
// when the account's TradingView quota had run out (2026-11-16 23:45 UTC, back at 00:00). The cause comes from
// the gateway (its quota cooldown and reason, OAuth) and the pull adapter's last refresh; "down" is kept for a
// real outage or error. Each cause says when TradingView is expected back when that is known.
const LAST_REFRESH_KEY = "market-data:v2:last-refresh";
const nextUtcMidnight = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };
const OUTAGE_STATUSES = new Set(["gateway_unavailable", "gateway_request_failed", "gateway_error", "gateway_not_configured", "partial", "mcp_timeout", "mcp_error"]);

/**
 * Pure: { code, text, back_at } for the gateway's status `gw` (NEWS_INGESTION.gatewayStatus) and the pull
 * adapter's last refresh `pull` ({ status, quota_cooldown_until }). code is quota | rate_limited | paused |
 * chart_budget | oauth | outage | answering | unknown, or (MT5 primary) mt5_primary | mt5_executor; back_at an ISO time
 * or null.
 */
export function fallbackCause({ gw = null, pull = null, now = Date.now(), primary = null, feed = null } = {}) {
  // VAL1 (TV-exit #7, #714 review): with MT5 as the primary feed (the mark's `primary` "mt5") TradingView is never asked,
  // so its states say nothing; the cause is the feed bridge's: serving (mt5_primary) or stale, with the executor's own
  // broker serving instead (mt5_executor).
  if (primary === "mt5") {
    return feed === true
      ? { code: "mt5_primary", text: "MT5 is the primary feed; the feed bridge's bars serve", back_at: null }
      : { code: "mt5_executor", text: "the feed bridge is stale; the executor's broker serves the bars", back_at: null };
  }
  const until = Date.parse(gw?.cooldown_until ?? pull?.quota_cooldown_until ?? "");
  const iso = (ms) => new Date(ms).toISOString();
  if (Number.isFinite(until) && until > now) {
    const reason = gw?.cooldown_reason ?? null;
    if (reason === "provider_rate_limited") return { code: "rate_limited", text: "TradingView rate-limited the gateway", back_at: iso(until) };
    if (reason && reason !== "provider_quota_exceeded") return { code: "paused", text: `the TradingView gateway is paused (${String(reason).replace(/_/g, " ")})`, back_at: iso(until) };
    return { code: "quota", text: "the TradingView quota is used up", back_at: iso(until) };
  }
  if (pull?.status === "account_budget_exhausted") return { code: "chart_budget", text: "the day's TradingView budget is used up (the account cap, the chart first)", back_at: iso(nextUtcMidnight(now)) };
  if (pull?.status === "daily_budget_exhausted") return { code: "chart_budget", text: "the chart's daily TradingView budget is used up", back_at: iso(nextUtcMidnight(now)) };
  if (pull?.status === "mcp_quota_exceeded" || pull?.status === "mcp_quota_cooldown_active") return { code: "quota", text: "the TradingView quota is used up", back_at: iso(nextUtcMidnight(now)) };
  if (gw && gw.oauth_authorized === false) return { code: "oauth", text: "the TradingView gateway is not authorized (OAuth); the owner signs in again", back_at: null };
  if (pull && OUTAGE_STATUSES.has(pull.status)) return { code: "outage", text: "TradingView is down or not answering", back_at: null };
  if (pull?.status === "ok" || pull?.status === "up_to_date") return { code: "answering", text: "TradingView answers again; its bars are replacing the broker's", back_at: null };
  return { code: "unknown", text: "TradingView sends no new bars", back_at: null };
}

/**
 * The fallback's cause from the 1m series' mark (MT5 primary, VAL1) and the pull adapter's last refresh
 * (`NEWS_INGESTION.gatewayStatus` retired in TV-exit #7). Never throws.
 */
export async function readFallbackCause(env, { now = Date.now() } = {}) {
  let pull = null, mark = null;
  try { pull = JSON.parse((await env?.SIGNAL_CACHE?.get?.(LAST_REFRESH_KEY)) || "null"); } catch { pull = null; }
  try { mark = JSON.parse((await env?.SIGNAL_CACHE?.get?.(M1_KEY)) || "null")?.fallback ?? null; } catch { mark = null; }
  return fallbackCause({ gw: null, pull, now, primary: mark?.primary ?? null, feed: mark?.feed ?? null });
}

/** Pure: "fxpro-mt5 demo GOLD" from a corpus source "mt5:fxpro-mt5 demo:GOLD"; null when unknown. */
export function fallbackSourceLabel(source) {
  const m = /^mt5:(.+):([^:]+)$/.exec(String(source ?? ""));
  return m ? `${m[1]} ${m[2]}` : null;
}
