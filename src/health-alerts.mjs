// Health alerts (gap 2, owner decision 2026-11-06): the system watches itself.
//
// Every parity sweep (15 minutes) the detectors below look for operational problems that so far
// were found only by a manual check (the revoked-parity alert is retired since S5): a local input bar that differs
// from TradingView's final bar, a missing local H1 record, a timeframe room that did not
// conclude, model calls lost to the Workers AI rate limit, a stale News Daily or a stale War
// Room. Each problem is an alert row (D1 `health_alerts`): it opens once, stays open while the
// problem holds, and resolves when it is gone. A `report_once` alert (the execution report refused by Aether) is reported
// once per key: it may reopen while its problem holds again, without a second report or a resolution report.
//
// Opening an alert sends one `warning` report to the Cryptophys Platform kernel from
// `xauusd-risk-manager` (operational risk); resolving a lasting alert sends one `info` report.
// At most HEALTH_REPORTS_PER_HOUR reports an hour (the kernel allows 4 per agent); the rest wait
// for the next sweep. `critical` is never used here: it opens a GitHub issue on the platform.
// Nexus shows the open alerts as its Priority Queue (GET /api/health/alerts). Read-only towards
// the trading chain: an alert never changes a decision, a room or a parity status.
import { webhookIngestMode } from "./webhook-retirement.mjs";
import { lensHealthIssues } from "./lens-steps.mjs";
import { publishToPlatform, platformEnabled } from "./platform-reports.mjs";
import { engineLabel } from "./engine-names.mjs";
import { rejectionSummary, REJECTION_TEXT } from "./webhook-rejections.mjs";
import { aetherSyncStatus, syncAlerts } from "./aether-sync.mjs";
import { executionReportIssue } from "./aether-push.mjs";
import { auditNotifyIssue } from "./change-notify.mjs";
import { goldCheckOf, goldSymbolText } from "./gold-symbol.mjs";
import { goldPausedMsBetween } from "./market-hours.mjs";
import { readFallbackCause, fallbackSourceLabel, fallbackLastBar } from "./feed.mjs";
import { gatedEvents, cachedCalendar, calendarBackoff, calendarCoversWeek, gateCalendar } from "./econ-calendar.mjs";
import { readMt5CalendarStatus } from "./corpus-oracle.mjs";
import { knownGap, officialFor } from "./official-releases.mjs";
import { titlesAgree } from "./econ-releases.mjs";
import { US10Y_DAILY_KEY, US10Y_TOLERANCE_PP, us10yFresh } from "./us10y-daily.mjs";
import { FEED_FRESH_MS } from "./corpus-oracle.mjs";
import { prophetSelfcheckIssues } from "./prophet-selfcheck.mjs";

export const HEALTH_AGENT_ID = "xauusd-risk-manager";
export const HEALTH_REPORTS_PER_HOUR = 3;
const HOUR = 3600_000;

export const HEALTH_SCHEMA_SQL =
  "CREATE TABLE IF NOT EXISTS health_alerts (alert_key TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT, one_shot INTEGER NOT NULL DEFAULT 0, opened_at TEXT NOT NULL, resolved_at TEXT, reported_open_at TEXT, reported_resolved_at TEXT, report_outcome TEXT, updated_at TEXT NOT NULL)";

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.prepare(HEALTH_SCHEMA_SQL).run();
  schemaReady = true;
}
export function resetHealthSchemaCacheForTests() { schemaReady = false; }

const iso = (ms) => new Date(ms).toISOString();
const hhmm = (ms) => iso(ms).slice(11, 16) + " UTC";
/** "23:00 UTC" within the last 12 hours, "2026-11-06 22:00 UTC" before that. */
const whenUtc = (ms, now) => (now - ms < 12 * HOUR ? hhmm(ms) : iso(ms).slice(0, 16).replace("T", " ") + " UTC");
/** The open of the first bar after the last pause longer than 2 hours (a weekend or a holiday), or -Infinity. */
function sessionStartMs(bars) {
  for (let i = bars.length - 1; i > 0; i--) {
    const open = Date.parse(bars[i].open_time ?? ""), prevClose = Date.parse(bars[i - 1].close_time ?? "");
    if (Number.isFinite(open) && Number.isFinite(prevClose) && open - prevClose > 2 * HOUR) return open;
  }
  return -Infinity;
}
/** The open time of a candle key ("OANDA:XAUUSD:15:<open ms>") as "2026-11-09 01:15 UTC". */
function barOf(candleKey) {
  const ms = Number(String(candleKey).split(":").at(-1));
  return Number.isFinite(ms) && ms > 0 ? `bar opened ${iso(ms).slice(0, 16).replace("T", " ")} UTC` : String(candleKey);
}
/** The timeframe room names of SSOT ("the 1H War Room"). */
const ROOM_NAMES = Object.freeze({ H1: "1H", H4: "4H", D1: "D1" });

async function rows(db, sql, ...params) {
  try { return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return []; }
}
async function seriesCandles(env, key) {
  try { const r = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:" + key)) || "null"); return Array.isArray(r?.candles) ? r.candles : []; } catch { return []; }
}

/**
 * A TradingView alert that went silent while the others on its chart keep arriving (production
 * 2026-11-13: the Prophet R38 1H alert stopped on 2026-11-10 07:00 UTC while GMI and R37 on 1H kept
 * sending, and no alert said so; the 1H parity record stood still for three days). Pure: per chart, a
 * source seen in the last 7 days whose newest alert is more than 3 bars older than the newest of any
 * source on that chart, while that chart's alerts still arrive (the newest within 2 bars and 10 minutes).
 */
const WEBHOOK_TF_MS = Object.freeze({ "5": 5 * 60_000, "15": 15 * 60_000, "60": HOUR, "240": 4 * HOUR });
const SOURCE_NAMES = Object.freeze({ prophet_r38: "Prophet R38", prophet_r38_hud: "Prophet R38 HUD", prophet_r37_ssot: "Prophet R37", gmi_v12_70: "GMI v12.70", gmi_v12_70_hud: "GMI v12.70 HUD", gmi_v12_70_adopt_hud: "GMI v12.70 Adoption HUD", prophet_r38_adopt_hud: "Prophet R38 Adoption HUD", probe_mizan_hud: "Cryptophys Mizan Probe" });
const TF_NAMES = Object.freeze({ "5": "5m", "15": "15m", "60": "1H", "240": "4H" });
const utcMs = (s) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(s)) ? String(s) : String(s).replace(" ", "T") + "Z");
export function silentWebhookSources(lastSeen, now = Date.now()) {
  const out = [];
  for (const [tf, barMs] of Object.entries(WEBHOOK_TF_MS)) {
    const list = lastSeen.filter((r) => String(r.tf) === tf).map((r) => ({ source: r.source, ms: utcMs(r.last) })).filter((r) => Number.isFinite(r.ms));
    if (list.length < 2) continue;
    const newest = Math.max(...list.map((r) => r.ms));
    if (now - newest > 2 * barMs + 10 * 60_000) continue;
    for (const r of list) if (newest - r.ms > 3 * barMs) out.push({ source: r.source, tf, last_ms: r.ms, others_ms: newest });
  }
  return out;
}

/** XAUUSD trades from Sunday 22:00 to Friday 22:00 UTC, with a daily break around 21:00-23:00 UTC. */
function feedExpected(ms) {
  const d = new Date(ms), day = d.getUTCDay(), h = d.getUTCHours();
  if (day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 23)) return false;
  return h !== 21 && h !== 22;
}
export const MARKET_DATA_STALE_MS = 30 * 60_000;

/** The market-data alert, or null: the latest XAUUSD 5m bar is older than MARKET_DATA_STALE_MS while the market trades. */
export async function marketDataIssue(env, now = Date.now()) {
  if (!feedExpected(now) || !feedExpected(now - MARKET_DATA_STALE_MS)) return null;
  const last = (await seriesCandles(env, "OANDA:XAUUSD|5m")).at(-1);
  const lastMs = Date.parse(last?.close_time ?? "");
  // No 5m series at all is no market-data lane (a preview, a test): nothing to watch.
  if (!Number.isFinite(lastMs) || now - lastMs <= MARKET_DATA_STALE_MS) return null;
  // TV-exit #7: TradingView gateway is retired; report broker feed staleness directly.
  let mt5Primary = false;
  try { mt5Primary = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:OANDA:XAUUSD|1m")) || "null")?.fallback?.primary === "mt5"; } catch { mt5Primary = false; }
  let broker = "";
  try {
    const fb = await fallbackLastBar(env);
    if (fb && Number.isFinite(fb.last_ms) && now - fb.last_ms > MARKET_DATA_STALE_MS) {
      const label = fallbackSourceLabel(fb.source);
      broker = mt5Primary
        ? ` The broker feed (MT5, the primary) has no new bars: the last${label ? ` ${label}` : ""} bar opened ${whenUtc(fb.last_ms, now)}; check the feed bridge and its terminal.`
        : ` The MT5 fallback has no new broker bars either: the last${label ? ` ${label}` : ""} bar opened ${whenUtc(fb.last_ms, now)}.`;
    }
  } catch { broker = ""; }
  return {
    key: "market_data_stale", kind: "market_data_stale",
    subject: `Market data stopped: the last XAUUSD 5m bar closed ${whenUtc(lastMs, now)}. Rooms, news and parity wait; the Decision Engine holds WAIT while its rooms are stale.${broker}`,
    detail: { last_m5_close: iso(lastMs), gateway: null }
  };
}

/**
 * The MT5 fallback is on (docs/RFC_MT5_FALLBACK.md): the pull adapter feeds the XAUUSD 1m series from the
 * broker's bars and marks it `fallback`. Says so while it lasts (decisions trade on the broker's price), with
 * the real cause (owner 2026-11-17: the TradingView quota, not an outage, on 2026-11-16 23:45), the broker
 * source and when TradingView is expected back (src/feed.mjs fallbackCause).
 */
export async function marketDataFallbackIssue(env, now = Date.now()) {
  let rec = null;
  try { rec = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:OANDA:XAUUSD|1m")) || "null"); } catch { rec = null; }
  const since = Number(rec?.fallback?.since_sec);
  if (!Number.isFinite(since)) return null;
  // TV-exit #6: with MT5 as the primary feed (FEED_PRIMARY "mt5", the mark's `primary`) the broker's bars are the normal
  // path, not a fallback: no alert (a stopped feed is market_data_stale's).
  if (rec.fallback.primary === "mt5") return null;
  const source = typeof rec.fallback.source === "string" ? rec.fallback.source : null;
  const cause = await readFallbackCause(env, { now });
  const label = fallbackSourceLabel(source);
  const back = cause.back_at ? `; TradingView expected back at ${hhmm(Date.parse(cause.back_at))}` : "";
  return {
    key: "market_data_fallback", kind: "market_data_fallback",
    subject: `Market data from the broker's MT5 bars${label ? ` (${label})` : ""} since ${iso(since * 1000).slice(0, 16).replace("T", " ")} UTC: ${cause.text}${back}. Rooms and decisions run on the broker's price (silver, oil and the dollar index too when the broker sends them); the 10-year yield waits.`,
    detail: { since: iso(since * 1000), source, cause: cause.code, back_at: cause.back_at }
  };
}

/**
 * TV-exit #2 (the orchestrator, 2026-11-28): the dollar index built from the feed bridge's five pairs carries a USDSEK
 * factor anchored on the last native (TradingView) 4H bar (market-data-ingestion src/mt5-fallback.mjs dxySekAnchor).
 * Without a USDSEK source (TV-exit #8) the factor freezes; once it has stood more than DXY_ANCHOR_STALE_DAYS trading
 * days while the index is built from it, this says so, so it never drifts silently.
 */
export const DXY_ANCHOR_STALE_DAYS = 5;
export async function dxyAnchorIssue(env, now = Date.now()) {
  let rec = null;
  try { rec = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:TVC:DXY|4h")) || "null"); } catch { rec = null; }
  const a = rec?.sek_anchor;
  const last = Array.isArray(rec?.candles) ? rec.candles.at(-1) : null;
  if (!a || !Number.isFinite(Number(a.native_time)) || last?.src !== "mt5") return null;
  const fromMs = (Number(a.native_time) + 4 * 3600) * 1000;
  if (!(now > fromMs)) return null;
  const tradingDays = (now - fromMs - goldPausedMsBetween(fromMs, now)) / 86_400_000;
  if (tradingDays <= DXY_ANCHOR_STALE_DAYS) return null;
  return {
    key: "dxy_anchor_stale", kind: "dxy_anchor_stale",
    subject: `The dollar index is built from five currency pairs with its Swedish krona factor frozen for ${Math.floor(tradingDays)} trading days (since ${iso(fromMs).slice(0, 16).replace("T", " ")} UTC): no USDSEK source yet, so its level may drift from the real index.`,
    detail: { anchored_on: iso(fromMs), method: a.method ?? null, trading_days: Math.round(tradingDays * 10) / 10 }
  };
}

/**
 * FB1 (2026-12-01, the orchestrator after the current-state check: the feed terminal was disconnected from ~00:31Z for
 * ~14 h and nothing said so). With MT5 as the primary feed the 1m series' mark says which broker serves it: the feed
 * bridge (`feed` true) or, when the feed bridge is stale, the executor's own broker (`feed` false, another venue). Neither
 * market_data_stale (the executor keeps gold fresh) nor market_data_fallback (off under MT5 primary) fires then.
 *   - feed_bridge_disconnected (fault): the mark reads the executor (feed false) and the feed bridge's newest gold bar
 *     (corpus_sources of a corpus_feeds source) closed more than FEED_BRIDGE_STALE_MS ago, while gold trades.
 *   - macro_feed_stale (fault): an mt5macro base (the feed bridge's EURUSD, GBPUSD, USDCAD, USDCHF, USDJPY, USOIL,
 *     XAGUSD, the dollar index's and the macro rooms' inputs) has no bar while gold trades: two or more bases past
 *     FEED_BRIDGE_STALE_MS, or one alone past MACRO_SINGLE_STALE_MS, in gold's trading time (FB2). A base counts while
 *     the reader has a source with bars for it, whatever its age, or one of its sources was seen in the last 7 days.
 * Subjects and details carry times, counts and symbol names only: never a server, a login or an account.
 */
export const FEED_BRIDGE_STALE_MS = 30 * 60_000;
/** FB3: without a stored feed bar, refusals of the last day are read. */
export const FEED_REFUSAL_LOOKBACK_MS = 24 * HOUR;
/**
 * FB3: the feed's newest ingest refusal after `afterMs` (its code only, src/feed-bridge.mjs omega_feed_refusals), the
 * gold lane before the macro lane when both are as new; null when there is none or the table is missing.
 */
async function lastFeedRefusal(db, bridgeId, afterMs) {
  try {
    const r = await db.prepare("SELECT lane, code, first_ms, last_ms, count FROM omega_feed_refusals WHERE bridge_id = ? AND last_ms > ? ORDER BY last_ms DESC, CASE lane WHEN 'gold' THEN 0 ELSE 1 END LIMIT 1").bind(bridgeId, afterMs).first();
    return r && typeof r.code === "string" ? { lane: String(r.lane), code: r.code, first_ms: Number(r.first_ms), last_ms: Number(r.last_ms), count: Number(r.count) } : null;
  } catch { return null; }
}
/**
 * Pure (FB3): what to check, in words, from the refusal code and the terminal's own report. Never a server name: a
 * mismatch says the names differ, not what they are.
 */
export function feedDisconnectHint({ refusal = null, connected = null, terminalError = false } = {}) {
  const parts = [];
  if (refusal?.code === "broker_mismatch" || refusal?.code === "feed_broker_mismatch") parts.push("The feed's bars are refused: the server its terminal reports differs from the stored login's server. Check the server name exactly as MT5 shows it (letter case and spaces count).");
  else if (refusal?.code) parts.push(`The feed's bars are refused (${refusal.code}).`);
  if (connected === false && !terminalError) parts.push("The terminal reports no broker connection and no error: it never attempted a login. Check the server name.");
  return parts.join(" ") || null;
}
/** FB2 (b): a single stale macro base alone opens macro_feed_stale only past this much of gold's trading time. */
export const MACRO_SINGLE_STALE_MS = 3 * HOUR;
const MACRO_SEEN_MS = 7 * 24 * HOUR;
export async function feedBridgeIssues(env, now = Date.now()) {
  if (!feedExpected(now) || !feedExpected(now - FEED_BRIDGE_STALE_MS)) return [];
  const db = env?.DB;
  if (!db?.prepare) return [];
  const out = [];
  let mark = null;
  try { mark = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:OANDA:XAUUSD|1m")) || "null")?.fallback ?? null; } catch { mark = null; }
  if (mark?.primary === "mt5" && mark.feed !== true) {
    let last = null, connected = null, bridgeId = null, terminalError = false;
    try {
      const r = await db.prepare("SELECT MAX(cs.last_minute_ms) AS last FROM corpus_sources cs JOIN corpus_feeds f ON f.source = cs.source WHERE cs.source NOT LIKE 'mt5macro:%'").first();
      last = Number(r?.last) > 0 ? Number(r.last) : null;
    } catch { last = null; }
    try {
      const b = await db.prepare("SELECT bridge_id, json_extract(state, '$.connected') AS connected, (json_extract(state, '$.terminal_error') IS NOT NULL) AS terminal_error FROM omega_feed_bridges WHERE role = 'feed' ORDER BY synced_ms DESC LIMIT 1").first();
      connected = b?.connected == null ? null : Number(b.connected) === 1;
      bridgeId = typeof b?.bridge_id === "string" ? b.bridge_id : null;
      terminalError = Number(b?.terminal_error) === 1;
    } catch { connected = null; }
    const closeMs = last === null ? null : last + 60_000;
    if (closeMs === null || now - closeMs > FEED_BRIDGE_STALE_MS) {
      const since = closeMs === null ? "no feed bar is stored" : `its last gold bar closed ${whenUtc(closeMs, now)}`;
      const refusal = bridgeId ? await lastFeedRefusal(db, bridgeId, closeMs ?? now - FEED_REFUSAL_LOOKBACK_MS) : null;
      const hint = feedDisconnectHint({ refusal, connected, terminalError });
      out.push({
        key: "feed_bridge_disconnected", kind: "feed_bridge_disconnected",
        subject: `Feed bridge disconnected: ${since}${connected === false ? " and its terminal reports no broker connection" : ""}. The executor's broker serves the gold 1m series (another venue) and the macro series (dollar index, silver, oil) stand still; reconnect the feed terminal on the bridge host.`,
        detail: { last_feed_bar_close: closeMs === null ? null : iso(closeMs), terminal_connected: connected, serving: "mt5_executor",
          last_refusal: refusal ? { lane: refusal.lane, code: refusal.code, since: iso(refusal.first_ms), last: iso(refusal.last_ms), count: refusal.count } : null,
          ...(hint ? { hint } : {}) }
      });
    }
  }
  try {
    // #741 review: a base can have several sources (one per server); judge the one readMacroBars (src/corpus-oracle.mjs)
    // would read: the freshest feed source within FEED_FRESH_MS, else the most recently updated source that has bars,
    // whatever its age (FB2 a: a bridge down for over 7 days still alerts, as the reader still reads that source). The
    // 7-day window only decides whether a base whose sources have no bar at all still counts (reported missing).
    const rows = ((await db.prepare("SELECT cs.source, cs.last_minute_ms, cs.updated_ms, (f.source IS NOT NULL) AS is_feed FROM corpus_sources cs LEFT JOIN corpus_feeds f ON f.source = cs.source WHERE cs.source LIKE 'mt5macro:%'").all())?.results) || [];
    const byBase = new Map();
    for (const r of rows) {
      const base = String(r.source).split(":").at(-1), last = Number(r.last_minute_ms) > 0 ? Number(r.last_minute_ms) : null;
      (byBase.get(base) || byBase.set(base, []).get(base)).push({ last, updated: Number(r.updated_ms) || 0, feed: Number(r.is_feed) === 1 });
    }
    const bases = [];
    for (const [base, list] of byBase) {
      const fresh = list.filter((x) => x.feed && x.last !== null && x.last >= now - FEED_FRESH_MS).sort((a, b) => b.last - a.last || b.updated - a.updated);
      // The reader's fallback skips a source with no bars (last_minute_ms NULL); a base with none left is reported missing.
      const pick = fresh[0] ?? list.filter((x) => x.last !== null).sort((a, b) => b.updated - a.updated)[0];
      if (!pick && !list.some((x) => x.updated >= now - MACRO_SEEN_MS)) continue;
      const close = pick ? pick.last + 60_000 : null;
      // FB2 b: the age in gold's trading time (its daily break and the weekend left out), as dxyAnchorIssue counts days.
      bases.push({ base, close, age: close === null ? Infinity : Math.max(0, now - close - goldPausedMsBetween(close, now)) });
    }
    // FB2 b: one symbol's own session (oil's longer daily break at some brokers) is not the feed: two or more bases stale
    // past FEED_BRIDGE_STALE_MS, or a single one past MACRO_SINGLE_STALE_MS, open the alert.
    const late = bases.filter((b) => b.age > FEED_BRIDGE_STALE_MS);
    const stale = (late.length >= 2 ? late : late.filter((b) => b.age > MACRO_SINGLE_STALE_MS)).sort((a, b) => a.base.localeCompare(b.base));
    if (stale.length) {
      const newest = Math.max(...stale.map((b) => b.close ?? 0));
      out.push({
        key: "macro_feed_stale", kind: "macro_feed_stale",
        subject: `Macro feed stale: ${stale.length} of ${bases.length} MT5 macro symbols (${stale.map((b) => b.base).join(", ")}) have no bar for over ${(stale.length >= 2 ? FEED_BRIDGE_STALE_MS : MACRO_SINGLE_STALE_MS) / 60_000} minutes of gold's trading time${newest > 0 ? ` (the newest closed ${whenUtc(newest, now)})` : ""}. The dollar index, silver and oil series and the macro rooms read old values; check the feed bridge and its terminal.`,
        detail: { stale: stale.map((b) => ({ base: b.base, last_close: b.close === null ? null : iso(b.close) })), bases: bases.length }
      });
    }
  } catch (error) {
    // FB2 c: a failed query is said in the logs (a missing corpus table too), never thrown into the sweep.
    console.error("feed_bridge_macro_query_failed", error instanceof Error ? error.message : String(error));
  }
  return out;
}

/**
 * FB2 (f), 2026-12-01 (the orchestrator's split): the ForexFactory weekly export behind the event-risk gate, the Calendar
 * Agent, the macro room and the official release checks (src/econ-calendar.mjs, the one path that fetches it; every reader
 * uses the KV copy). Its fetch is refused often (HTTP 429), so a copy hours old is normal.
 *   - calendar_stale (fault): from the Sunday 22:00 UTC reopen window to Friday's close, the copy holds no event of the
 *     current week (the rollover failed), or no copy is left while fetches fail: the gate and the rooms read last week.
 *   - calendar_refresh_failing (late): while gold trades, the week is covered but the last success is more than
 *     CALENDAR_REFRESH_FAILING_MS of gold's trading time old (its daily break and the weekend left out).
 * Subjects name ForexFactory and the last success only; the failures and the last error code stay in the detail. Never a URL.
 */
export const CALENDAR_REFRESH_FAILING_MS = 24 * HOUR;
const CALENDAR_WEEK_FROM_HOUR = 22;
export async function calendarIssues(env, now = Date.now()) {
  if (!env?.SIGNAL_CACHE?.get) return [];
  const d = new Date(now);
  const reopening = d.getUTCDay() === 0 && d.getUTCHours() >= CALENDAR_WEEK_FROM_HOUR;
  if (!feedExpected(now) && !reopening) return [];
  const cal = await cachedCalendar(env);
  const b = await calendarBackoff(env);
  // No copy at all and no failed fetch on record: the calendar never ran here (a fresh namespace), nothing to say yet.
  if (!cal && !b) return [];
  const fetched = Date.parse(cal?.fetched_at || "");
  const last = Number.isFinite(fetched) ? whenUtc(fetched, now) : null;
  const detail = { last_success: Number.isFinite(fetched) ? iso(fetched) : null, failures: Number(b?.failures) > 0 ? Number(b.failures) : 0, last_error: typeof b?.last_error === "string" ? b.last_error.replace(/[^\w.-]/g, "").slice(0, 24) : null, next_try: typeof b?.until === "string" ? b.until : null };
  if (!calendarCoversWeek(cal, now)) {
    // The MQL5 fallback (owner 2026-12-02): the gate reads the broker's calendar meanwhile, when it has events.
    let gate = null;
    try { gate = await gateCalendar(env, { now }); } catch { gate = null; }
    const gateSource = gate?.source ?? null;
    const mt5 = gateSource === "mt5";
    // MQL5 reaches two days past its last payload, never the whole week: the alert stays open and says how far it covers.
    const coveredUntil = mt5 && Number.isFinite(Number(gate?.mt5?.covered_until_ms)) ? Number(gate.mt5.covered_until_ms) : null;
    const readers = mt5 ? `The event-risk gate and the council read the broker's MQL5 calendar meanwhile (importance 3 as High), which covers only through ${coveredUntil !== null ? iso(coveredUntil).slice(0, 16).replace("T", " ") + " UTC" : "two days ahead"}; beyond that no source covers this week. The Calendar Agent's other readers, the macro room and the official release checks` : "The event-risk gate, the Calendar Agent, the macro room and the official release checks";
    return [{
      key: "calendar_stale", kind: "calendar_stale",
      subject: cal
        ? `Economic calendar stale: the ForexFactory weekly export holds no event of this week (last fetched ${last ?? "at an unknown time"}). ${readers} read last week's events.`
        : `Economic calendar missing: no copy of the ForexFactory weekly export is stored. ${readers} see no event.`,
      detail: { ...detail, covers_week: false, gate_source: gateSource, mt5_covered_until: coveredUntil !== null ? iso(coveredUntil) : null }
    }];
  }
  const tradingAge = Number.isFinite(fetched) ? Math.max(0, now - fetched - goldPausedMsBetween(fetched, now)) : Infinity;
  if (feedExpected(now) && tradingAge > CALENDAR_REFRESH_FAILING_MS) {
    return [{
      key: "calendar_refresh_failing", kind: "calendar_refresh_failing",
      subject: `Economic calendar refresh failing: the ForexFactory weekly export was last fetched ${last ?? "at an unknown time"}. This week's events are in; a changed rating, time or forecast since then is not.`,
      detail: { ...detail, covers_week: true }
    }];
  }
  return [];
}

/**
 * mt5_calendar_stale (late; the orchestrator 2026-12-02, after the MQL5 calendar stopped arriving at 2026-12-01 15:03Z
 * unseen): while gold trades, the broker terminal's MQL5 calendar (the released values since TV-exit #5, and the event
 * gate's fallback) has not been taken for more than MT5_CALENDAR_STALE_MS (30 minutes) of gold's trading time, read off
 * the ingest status row only (D1 mt5_calendar_status). The subject says whether the bridge still sends it and it is
 * refused (the refusal code), or nothing arrives. Codes and times only. Quiet before the first payload since the row exists.
 */
export const MT5_CALENDAR_STALE_MS = 30 * 60_000;
export async function mt5CalendarIssue(env, now = Date.now()) {
  if (!feedExpected(now) || !env?.DB) return null;
  const st = await readMt5CalendarStatus(env);
  if (!st) return null;
  const msOf = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const lastOk = msOf(st.last_ok_ms);
  const lastPayload = msOf(st.last_payload_ms);
  const since = lastOk ?? lastPayload;
  if (since === null) return null;
  const age = Math.max(0, now - since - goldPausedMsBetween(since, now));
  if (lastOk !== null && age <= MT5_CALENDAR_STALE_MS) return null;
  if (lastOk === null && !(st.last_error && age > MT5_CALENDAR_STALE_MS)) return null;
  const refused = st.last_error && lastPayload !== null && (lastOk === null || lastPayload > lastOk);
  const code = refused ? String(st.last_error).replace(/[^a-z_]/g, "").slice(0, 32) : null;
  return {
    key: "mt5_calendar_stale", kind: "mt5_calendar_stale",
    subject: `MQL5 calendar stale: the broker terminal's economic calendar was last taken ${lastOk !== null ? whenUtc(lastOk, now) : "never"}${refused ? `; the bridge still sends it and it is refused (${code})` : "; nothing has arrived from the bridge since"}. The released values from MQL5 and the event gate's calendar fallback wait for it.`,
    detail: { last_ok: lastOk !== null ? iso(lastOk) : null, last_payload: lastPayload !== null ? iso(lastPayload) : null, refusal: code, events: st.last_events ?? null }
  };
}

/**
 * TV-exit #6 (2026-11-28): the USDT market cap's 4h series is built from CoinMarketCap since TV-exit #3 (the pull adapter
 * appends the bars the hourly samples complete). Its last bar's close more than USDT_STALE_MS behind while gold trades (the
 * pull adapter idles on a closed market) means the sampler or the append stopped: said, with the last bar's source.
 */
export const USDT_STALE_MS = 9 * HOUR;
export async function usdtSeriesIssue(env, now = Date.now()) {
  if (!feedExpected(now) || !feedExpected(now - USDT_STALE_MS)) return null;
  let rec = null;
  try { rec = JSON.parse((await env.SIGNAL_CACHE?.get?.("market-data:v2:series:CRYPTOCAP:USDT|4h")) || "null"); } catch { rec = null; }
  const last = Array.isArray(rec?.candles) ? rec.candles.at(-1) : null;
  const closeMs = Number(last?.time) > 0 ? (Number(last.time) + 4 * 3600) * 1000 : NaN;
  if (!Number.isFinite(closeMs) || now - closeMs <= USDT_STALE_MS) return null;
  const src = last?.src === "cmc" ? "CoinMarketCap" : last?.src === "coingecko" ? "CoinGecko" : last?.src === "mixed" ? "CoinMarketCap and CoinGecko" : "TradingView";
  return {
    key: "usdt_series_stale", kind: "usdt_series_stale",
    subject: `The USDT market cap's 4h series stopped: its last bar (${src}) closed ${whenUtc(closeMs, now)}. The macro kinematics, News Daily's context and the drivers card read an old value; check the CoinMarketCap sampler and the pull adapter's append.`,
    detail: { last_close: iso(closeMs), source: last?.src ?? null }
  };
}

/**
 * TV-exit #13 (2026-11-28): the daily 10-year yield (`US10Y|1D`, FRED DGS10 with the Treasury's par curve, written by the
 * pull adapter under US10Y_SOURCE "fred"). Two alerts, only while the record says mode "fred":
 *   - `us10y_series_stale`: gold trades and the newest print fails the daily freshness rule (us10yFresh), so the macro
 *     drivers leave the 10-year out; resolves with the next print.
 *   - `us10y_source_mismatch`: a date on which FRED and the Treasury differ by more than US10Y_TOLERANCE_PP (FRED's value
 *     is kept); one per date, the difference only (no levels).
 */
export async function us10yIssues(env, now = Date.now()) {
  let rec = null;
  try { rec = JSON.parse((await env.SIGNAL_CACHE?.get?.(`market-data:v2:series:${US10Y_DAILY_KEY}`)) || "null"); } catch { rec = null; }
  if (rec?.mode !== "fred") return [];
  const out = [];
  const last = Array.isArray(rec.candles) ? rec.candles.at(-1) : null;
  if (feedExpected(now) && !us10yFresh(last?.date, now)) {
    const src = last?.src === "treasury" ? "the Treasury" : last?.src === "fred" ? "FRED" : "no source";
    out.push({
      key: "us10y_series_stale", kind: "us10y_series_stale",
      subject: `The US 10-year yield has no current print: the last is ${last?.date ?? "missing"} (${src}). The macro drivers leave the 10-year out and the macro room reads an old level; check the AI Worker's FRED and Treasury pulls (us10y_daily) and the pull adapter's us10y_series step.`,
      detail: { last_date: last?.date ?? null, source: last?.src ?? null }
    });
  }
  const from = new Date(now - 7 * 86_400_000).toISOString().slice(0, 10);
  for (const m of Array.isArray(rec.mismatches) ? rec.mismatches : []) {
    if (!(String(m?.date ?? "") >= from) || !Number.isFinite(m?.fred) || !Number.isFinite(m?.treasury)) continue;
    const diff = Math.round(Math.abs(m.fred - m.treasury) * 1000) / 1000;
    out.push({
      key: `us10y_source_mismatch:${m.date}`, kind: "us10y_source_mismatch", one_shot: true,
      subject: `FRED and the Treasury disagree on the 10-year yield of ${m.date} by ${diff} percentage points (more than ${US10Y_TOLERANCE_PP}); FRED's print is kept.`,
      detail: { date: m.date, difference_pp: diff }
    });
  }
  return out;
}

/**
 * TV-exit #6 (2026-11-28): a High USD release (ForexFactory) more than CALENDAR_VALUE_GRACE_MS ago, within the last day,
 * with no released value stored at its minute (econ_releases, any title). Since TV-exit #5 the values come from the
 * executor terminal's MQL5 calendar only, so this says when one did not arrive (a bridge or broker outage, or an event the
 * MQL5 calendar does not carry: ISM, JOLTs and Personal Income until TV-exit #9). One alert per event.
 */
export const CALENDAR_VALUE_GRACE_MS = 3 * HOUR;
/**
 * Pure (TX-fix1, found by the frontend session): does one of the stored rows at the event's minute carry the event's OWN
 * value? Before, any value at that minute counted, so Personal Income at 13:30 never alerted once Core PCE (same minute)
 * had its value. The event's series: the same name (titlesAgree, which keeps core and headline apart), or the stored
 * title of its official series (officialFor: "Non-Farm Employment Change" is "Non Farm Payrolls"; GDP any edition).
 */
export function ownReleasePresent(e, rows = []) {
  const off = officialFor(e?.title);
  return (rows || []).some((r) => r?.actual != null && (titlesAgree(e?.title, r.title)
    || (off?.title && off.title === r.title)
    || (off?.key === "gdp" && /^GDP Growth Rate QoQ/i.test(String(r.title ?? "")))));
}
export async function calendarValueIssues(env, events = [], now = Date.now()) {
  const db = env?.DB;
  if (!db) return [];
  // TV-exit #9: an event no free official source carries (ISM, the Conference Board, NAR) is a known gap, not an alert.
  const due = (events || []).filter((e) => e?.currency === "USD" && e?.impact === "High" && !knownGap(e.title) && Number.isFinite(Date.parse(e.time)) && now - Date.parse(e.time) > CALENDAR_VALUE_GRACE_MS && now - Date.parse(e.time) <= 24 * HOUR);
  const out = [];
  for (const e of due) {
    const t = Date.parse(e.time);
    let rows = [];
    try { rows = (await db.prepare("SELECT title, actual FROM econ_releases WHERE time >= ? AND time <= ? AND actual IS NOT NULL").bind(iso(t - 60_000), iso(t + 60_000)).all()).results || []; } catch { return []; }
    if (ownReleasePresent(e, rows)) continue;
    const title = String(e.title ?? "").replace(/[^\w %/().&-]/g, "").slice(0, 80);
    out.push({
      key: `calendar_value_missing:${iso(t).slice(0, 16)}:${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, kind: "calendar_value_missing", one_shot: true,
      subject: `No released value for ${title} (USD, high impact, ${iso(t).slice(0, 16).replace("T", " ")} UTC) after ${Math.round((now - t) / 3_600_000)} hours: neither the MQL5 calendar nor the official sources (BLS, FRED) gave it; the Calendar Agent and the CALENDAR witness read no surprise for it.`,
      detail: { title, time: iso(t) }
    });
  }
  return out;
}

/**
 * TV-exit #9 (2026-11-28): an official first print (BLS, FRED) that disagreed with the stored value (the MQL5 calendar's)
 * in the last day, beyond the series' tolerance; the official value replaced it (econ_official_checks). One per release.
 */
export async function calendarMismatchIssues(env, now = Date.now()) {
  let rows = [];
  try { rows = (await env.DB.prepare("SELECT release_time, series_key, title FROM econ_official_checks WHERE agrees = 0 AND release_time >= ?").bind(iso(now - 24 * HOUR)).all()).results || []; } catch { return []; }
  return rows.map((r) => ({
    key: `calendar_value_mismatch:${String(r.release_time).slice(0, 16)}:${String(r.series_key).replace(/[^a-z0-9_]/gi, "")}`, kind: "calendar_value_mismatch", one_shot: true,
    subject: `The MQL5 calendar's value for ${String(r.title).replace(/[^\w %/().&-]/g, "").slice(0, 80)} (${String(r.release_time).slice(0, 16).replace("T", " ")} UTC) disagreed with the official first print; the official value is stored and the surprise recomputed.`,
    detail: { title: r.title, time: r.release_time, series: r.series_key }
  }));
}

/** SL-D2: how far back an sl_missing event still counts (a position can stay open for days). */
export const SL_MISSING_LOOKBACK_MS = 7 * 24 * HOUR;
/** SL-D2: a bridge snapshot this fresh that still shows the ticket open without a stop keeps its alert open. */
const SL_SNAPSHOT_FRESH_MS = 5 * 60_000;
const SL_CLEARING_ACTIONS = ["owner_modify_position", "intent_reconciled", "position_closed"];

/**
 * SL-D2 (#756, owner 2026-12-02 "setuju SL-D1 dan SL-D2 sesuai rekomendasimu"): `sl_missing` (fault), one alert per
 * ticket. The bridge logs an `sl_missing` event (src/omega-broker.mjs) when an Omega or delegated position's stop goes
 * from a level to none and no Omega intent explains it. Every ticket with such an event in the last 7 days is
 * considered, not only the newest event. A ticket's alert clears only by
 *   - a later event for the same ticket: the owner's modify that sets a stop, a reconciled intent, or the close; or
 *   - a later bridge snapshot that shows that ticket with a stop above 0, or, connected with its position list, no
 *     longer lists the ticket (the position is gone though no position_closed row came).
 * A fresh snapshot (5 minutes) newer than the clearing event that still shows the ticket open without a stop keeps it
 * open (an owner modify the EA has not applied yet, or refused). Alert only: nothing is closed or modified here.
 * Names the ticket and side, never a price or an account.
 */
export async function slMissingIssues(env, now = Date.now()) {
  const db = env?.DB;
  if (!db) return [];
  const evs = await rows(db, "SELECT ms, detail FROM omega_events WHERE action = 'sl_missing' AND ms >= ? ORDER BY ms DESC LIMIT 200", now - SL_MISSING_LOOKBACK_MS);
  const ticketOf = (d) => { const t = Number(d?.ticket); return Number.isInteger(t) && t > 0 ? t : null; };
  const parseD = (t) => { try { return JSON.parse(t || "null"); } catch { return null; } };
  const byTicket = new Map();
  for (const e of evs) {
    const d = parseD(e.detail), t = ticketOf(d);
    if (t === null) continue;
    const ms = Number(e.ms);
    const cur = byTicket.get(t);
    if (!cur) byTicket.set(t, { ticket: t, side: typeof d?.side === "string" ? d.side.toUpperCase().slice(0, 4) : null, last_ms: ms, first_ms: ms, count: 1 });
    else { cur.count += 1; cur.first_ms = Math.min(cur.first_ms, ms); cur.last_ms = Math.max(cur.last_ms, ms); }
  }
  if (!byTicket.size) return [];
  const since = Math.min(...[...byTicket.values()].map((x) => x.last_ms));
  // The newest clearing event per ticket, after its newest sl_missing. Read for the alerted tickets only (in chunks
  // under D1's 100 bound parameters), so many other intents can never push an older clearing event out of a limit.
  const cleared = new Map();
  const tickets = [...byTicket.keys()];
  const clearing = [];
  for (let i = 0; i < tickets.length; i += 80) {
    const chunk = tickets.slice(i, i + 80);
    clearing.push(...await rows(db, `SELECT ms, action, detail FROM omega_events WHERE action IN (${SL_CLEARING_ACTIONS.map(() => "?").join(", ")}) AND ms > ? AND json_extract(detail, '$.ticket') IN (${chunk.map(() => "?").join(", ")})`, ...SL_CLEARING_ACTIONS, since, ...chunk));
  }
  clearing.sort((a, b) => Number(b.ms) - Number(a.ms));
  for (const c of clearing) {
    const d = parseD(c.detail), t = ticketOf(d), x = t === null ? null : byTicket.get(t);
    if (!x || !(Number(c.ms) > x.last_ms)) continue;
    if (c.action === "owner_modify_position" && !(Number(d?.to?.sl) > 0)) continue; // a target-only edit sets no stop
    if (!cleared.has(t)) cleared.set(t, { ms: Number(c.ms), by: c.action });
  }
  let snap = null;
  try { snap = parseD((await db.prepare("SELECT state FROM omega_bridge WHERE id = 1").first())?.state); } catch { snap = null; }
  const snapMs = Number(snap?.received_ms) || 0;
  const snapPos = new Map((Array.isArray(snap?.positions) ? snap.positions : []).map((p) => [Number(p?.ticket), p]));
  // A connected snapshot that carries its position list: a ticket missing from it is closed (a close whose
  // position_closed row never came). A disconnected snapshot, or one without a position list, never clears.
  const listsPositions = snap?.connected === true && Array.isArray(snap?.positions);
  const out = [];
  for (const x of byTicket.values()) {
    const p = snapPos.get(x.ticket);
    if (!p && listsPositions && snapMs > x.last_ms) continue; // the position is gone
    const snapSl = p ? Number(p.sl) : NaN;
    if (p && snapMs > x.last_ms && snapSl > 0) continue; // a later snapshot shows the stop back
    const c = cleared.get(x.ticket);
    const heldOpen = Boolean(p) && !(snapSl > 0) && now - snapMs <= SL_SNAPSHOT_FRESH_MS && snapMs > (c?.ms ?? x.last_ms);
    if (c && !heldOpen) continue;
    const mins = Math.max(0, Math.round((now - x.last_ms) / 60_000));
    out.push({
      key: `sl_missing:${x.ticket}`, kind: "sl_missing",
      subject: `Omega position #${x.ticket}${x.side ? ` (${x.side})` : ""} has no stop loss: it was removed outside Omega ${mins} minutes ago${c ? `; the ${c.by.replace(/_/g, " ")} did not put it back on the terminal yet` : ""}. Set a stop on the Trade tab or close it; Omega does not close it for you.`,
      detail: { ticket: x.ticket, side: x.side, observed_at: iso(x.last_ms), first_observed_at: iso(x.first_ms), count: x.count, snapshot_at: snapMs ? iso(snapMs) : null, snapshot_open_without_stop: Boolean(p) && !(snapSl > 0) && snapMs > x.last_ms, cleared_by: c?.by ?? null }
    });
  }
  return out.sort((a, b) => a.detail.ticket - b.detail.ticket);
}

/**
 * The Omega terminal trades a symbol that is not verified USD gold (src/gold-symbol.mjs): the EA refused every
 * symbol on the server, or reports one off the list, not priced in USD or with an odd contract size (or an EA
 * older than 1.14 that reports neither). Omega opens nothing until it holds; the alert names the symbol and why.
 * Only while the terminal state is fresh (5 minutes) and the owner's connection is stored.
 */
export async function omegaSymbolIssue(env, now = Date.now()) {
  let row = null, conn = null;
  try { row = await env.DB.prepare("SELECT state FROM omega_bridge WHERE id = 1").first(); } catch { return null; }
  try { conn = await env.DB.prepare("SELECT status FROM omega_connection WHERE id = 1").first(); } catch { conn = null; }
  if (conn?.status !== "stored") return null;
  let st = null;
  try { st = JSON.parse(row?.state || "null"); } catch { st = null; }
  const fresh = Boolean(st) && Number(st.received_ms) > 0 && now - Number(st.received_ms) <= 5 * 60_000;
  const check = fresh ? goldCheckOf(st) : null;
  if (check?.ok) return null;
  if (!fresh) {
    // No EA state: the bridge may have tried every chart symbol (exhausted) or stopped on a login failure.
    let ev = null;
    try { ev = await env.DB.prepare("SELECT ms, detail FROM omega_events WHERE action = 'bridge_symbol' ORDER BY id DESC LIMIT 1").first(); } catch { ev = null; }
    let d = null;
    try { d = JSON.parse(ev?.detail || "null"); } catch { d = null; }
    const syncedAfter = Number(st?.received_ms) > Number(ev?.ms);
    if (!d || !["exhausted", "stopped"].includes(d.status) || syncedAfter) return null;
    return {
      key: `omega_symbol:bridge_${d.status}`, kind: "omega_symbol",
      subject: d.status === "exhausted"
        ? `Omega: no gold chart symbol works on ${d.server ?? "the server"} (tried ${(d.tried || []).join(", ") || "every listed name"}); the EA does not run and nothing trades. Apply the connection again once the server's USD gold name is known.`
        : `Omega: the terminal could not log in to ${d.server ?? "the server"}; the gold symbol search stopped. Enter the connection again on the Omega page.`,
      detail: { server: d.server ?? null, status: d.status, tried: d.tried ?? [], error: d.error ?? null }
    };
  }
  return {
    key: `omega_symbol:${check.problem}`, kind: "omega_symbol",
    subject: `Omega trade symbol on ${typeof st.server === "string" ? st.server : "the terminal"}: ${goldSymbolText(check, st.symbol)}`,
    detail: { server: st.server ?? null, symbol: st.symbol?.name ?? null, chart: st.symbol?.chart ?? null, problem: check.problem, currency_profit: st.symbol?.currency_profit ?? null, contract_size: st.symbol?.contract_size ?? null, resolution: st.bridge_symbol?.status ?? null }
  };
}

/** The problems that hold now: [{ key, kind, subject, detail, one_shot? }]. Never throws. */
export async function detectHealthIssues(env, now = Date.now()) {
  const db = env.DB;
  const out = [];

  // 1. Retired in parity removal S5: parity_revoked alert.
  // 2. Retired in TV-exit #7: input_mismatch alert (TradingView input bar comparisons retired).

  // 3. The latest closed H1 bar is cached but has no local record (pipeline stalled).
  const h1 = (await seriesCandles(env, "OANDA:XAUUSD|1h")).filter((c) => Date.parse(c.close_time) <= now - 25 * 60_000).at(-1);
  if (h1 && now - Date.parse(h1.close_time) < 3 * HOUR) {
    const key = "OANDA:XAUUSD:60:" + Date.parse(h1.open_time);
    let observed = null;
    try { observed = await env.WEBHOOK_BUFFER?.get?.("localcalc-observed:" + key + ":prophet"); } catch { observed = "unknown"; }
    if (!observed) out.push({ key: `h1_local_missing:${key}`, kind: "h1_local_missing", subject: `No local 1H record for the bar closed ${hhmm(Date.parse(h1.close_time))}: the H1 chain waits for the backup path`, detail: { candle_key: key } });
  }

  // 4. Timeframe rooms that did not conclude 45 minutes after their bar closed.
  if (String(env.TF_THREADS_ENABLED || "").toLowerCase() === "true") {
    for (const [chart, series] of [["H1", "1h"], ["H4", "4h"], ["D1", "1D"]]) {
      const bar = (await seriesCandles(env, "OANDA:XAUUSD|" + series)).filter((c) => Date.parse(c.close_time) <= now - 45 * 60_000).at(-1);
      if (!bar || now - Date.parse(bar.close_time) > 6 * HOUR) continue;
      const done = await rows(db, "SELECT 1 FROM agent_thread_messages WHERE thread_id = ? AND run_id = ? AND step = 'conclusion' AND status = 'ok' LIMIT 1", `tf:${chart}`, bar.open_time);
      if (!done.length) out.push({ key: `room_unconcluded:${chart}:${bar.open_time}`, kind: "room_unconcluded", subject: `The ${ROOM_NAMES[chart]} War Room has no conclusion for the bar closed ${hhmm(Date.parse(bar.close_time))}`, detail: { chart, bar_open: bar.open_time } });
    }
  }

  // 5. Model calls lost to the Workers AI per-minute limit in the last hour.
  const limited = await rows(db, "SELECT COUNT(*) AS n FROM agent_thread_messages WHERE ts >= ? AND status = 'agent_failed' AND body_json LIKE '%rate limit%'", iso(now - HOUR));
  const n = Number(limited[0]?.n) || 0;
  if (n >= 10) out.push({ key: "model_rate_limited", kind: "model_rate_limited", subject: `${n} agent calls lost to the Workers AI rate limit in the last hour`, detail: { failed_calls: n } });

  // 6. News Daily stale while hourly news analyses keep arriving.
  if (String(env.NEWS_DAILY_ENABLED || "").toLowerCase() === "true") {
    const [lastDaily] = await rows(db, "SELECT run_id AS r FROM agent_thread_messages WHERE thread_id >= 'newsdaily:' AND thread_id < 'newsdaily;' AND step = 'brief' ORDER BY thread_id DESC, run_id DESC LIMIT 1");
    const [lastNews] = await rows(db, "SELECT MAX(analyzed_at) AS a FROM news_analyses");
    const dailyMs = Date.parse(lastDaily?.r ?? ""), newsMs = Date.parse(lastNews?.a ?? "");
    if (Number.isFinite(newsMs) && now - newsMs < 3 * HOUR && (!Number.isFinite(dailyMs) || now - dailyMs > 3 * HOUR)) {
      out.push({ key: "news_daily_stale", kind: "news_daily_stale", subject: `News Daily has not run since ${Number.isFinite(dailyMs) ? hhmm(dailyMs) : "it was enabled"} while hourly news keeps arriving`, detail: { last_run: lastDaily?.r ?? null, last_news: lastNews?.a ?? null } });
    }
  }

  // 7. The Live War Room 15m stopped while 5m bars keep closing.
  if (String(env.WAR_ROOM_ENABLED || "").toLowerCase() === "true") {
    const m5Bars = await seriesCandles(env, "OANDA:XAUUSD|5m");
    const m5 = m5Bars.at(-1);
    const [room] = await rows(db, "SELECT run_id AS r FROM agent_thread_messages WHERE thread_id >= 'warroom:' AND thread_id < 'warroom;' ORDER BY thread_id DESC, run_id DESC LIMIT 1");
    const roomMs = Date.parse(room?.r ?? "");
    // After a market gap the room cannot have met before the first bars of the new session: the
    // 45 minutes count from the session's first 5m bar (production 2026-11-08 23:12, twelve minutes
    // after the reopen, read "has not met since 22:00 UTC", which was Friday).
    const since = Math.max(Number.isFinite(roomMs) ? roomMs : -Infinity, sessionStartMs(m5Bars));
    if (m5 && now - Date.parse(m5.close_time) < 20 * 60_000 && (!Number.isFinite(since) || now - since > 45 * 60_000)) {
      out.push({ key: "war_room_stale", kind: "war_room_stale", subject: `The Live War Room 15m has not met since ${Number.isFinite(roomMs) ? whenUtc(roomMs, now) : "it was enabled"} while 5m bars keep closing`, detail: { last_room: room?.r ?? null, last_m5_close: m5.close_time } });
    }
  }

  // 8. TradingView alerts rejected by POST /webhook (401) in the last hour: the reason, never the secret.
  //    S3 (2026-11-27): only while the webhooks are ingested (WEBHOOK_INGEST "on"); retired, POST /webhook answers 410.
  const ingesting = webhookIngestMode(env) === "on";
  const rej = ingesting ? await rejectionSummary(db, now - HOUR) : { count: 0 };
  if (rej.count > 0) {
    const top = [rej.top_reason];
    const lengths = top[0] === "secret_missing" ? "" : `; secret length received ${rej.received_lengths.join("/")}, the Worker's ${rej.expected_len}`;
    out.push({
      key: "webhook_rejected", kind: "webhook_rejected",
      subject: `TradingView webhook rejected (401): ${rej.count} alert${rej.count === 1 ? "" : "s"} since ${hhmm(Date.parse(rej.first_at))} (${rej.sources.join(", ") || "unknown source"}): ${REJECTION_TEXT[top[0]] || top[0]}${lengths}`,
      detail: rej
    });
  }

  // 11. A TradingView alert that went silent while the others on its chart keep arriving (S3: only while ingested;
  //     retired, every alert stops at once and the owner deletes them).
  const seen = !ingesting ? [] : await rows(db, "SELECT source, CASE WHEN candle_key LIKE '%:5:%' THEN '5' WHEN candle_key LIKE '%:15:%' THEN '15' WHEN candle_key LIKE '%:60:%' THEN '60' WHEN candle_key LIKE '%:240:%' THEN '240' ELSE NULL END AS tf, MAX(received_at) AS last FROM webhook_sources WHERE received_at >= ? GROUP BY source, tf", iso(now - 7 * 24 * HOUR).replace("T", " ").slice(0, 19));
  for (const s of silentWebhookSources(seen.filter((r) => r.tf), now)) {
    out.push({ key: `webhook_silent:${s.source}:${s.tf}`, kind: "webhook_silent", subject: `TradingView alert silent: ${SOURCE_NAMES[s.source] ?? s.source} ${TF_NAMES[s.tf]} has sent nothing since ${whenUtc(s.last_ms, now)} while the other ${TF_NAMES[s.tf]} alerts arrive; check or recreate it in TradingView (its parity record stands still)`, detail: { source: s.source, timeframe: s.tf, last: iso(s.last_ms), others_last: iso(s.others_ms) } });
  }

  // 10. The market data stopped while XAUUSD trades (production 2026-11-11 13:05 UTC: the TradingView quota ran
  //     out until 00:00 UTC; prices, rooms, news and parity stood still and no alert said why, because the
  //     war-room check above waits for 5m bars that keep closing). The gateway says why when it can.
  try {
    const issue = await marketDataIssue(env, now);
    if (issue) out.push(issue);
    const fallback = await marketDataFallbackIssue(env, now);
    if (fallback) out.push(fallback);
  } catch { /* never fatal */ }
  // 10a. FB1: the feed bridge disconnected (the executor serves) or its macro symbols stale, while gold trades.
  try { out.push(...await feedBridgeIssues(env, now)); } catch { /* never fatal */ }
  // 10b. TV-exit #2: the five-pair dollar index's USDSEK factor frozen too long (dxyAnchorIssue).
  try {
    const issue = await dxyAnchorIssue(env, now);
    if (issue) out.push(issue);
  } catch { /* never fatal */ }
  // 10c. TV-exit #6: the USDT market cap series (CoinMarketCap) stopped; a high-impact USD release without its value.
  try {
    const issue = await usdtSeriesIssue(env, now);
    if (issue) out.push(issue);
  } catch { /* never fatal */ }
  // 10d. TV-exit #13: the daily 10-year yield stale, or FRED and the Treasury disagreeing.
  try { out.push(...await us10yIssues(env, now)); } catch { /* never fatal */ }
  // 10e. FB2 (f): the ForexFactory calendar's copy last week's (fault), or its refresh failing for over 12 hours (late).
  try { out.push(...await calendarIssues(env, now)); } catch { /* never fatal */ }
  // The MQL5 calendar stopped arriving (the released values and the gate's fallback read it).
  try { const issue = await mt5CalendarIssue(env, now); if (issue) out.push(issue); } catch { /* never fatal */ }
  try {
    out.push(...await calendarValueIssues(env, await gatedEvents(env, { now, fallback: false }), now));
    out.push(...await calendarMismatchIssues(env, now));
  } catch { /* never fatal */ }

  // 11. The terminal's trade symbol is not verified USD gold (owner 2026-11-17, PR #405): no new entries, said.
  try {
    const issue = await omegaSymbolIssue(env, now);
    if (issue) out.push(issue);
  } catch { /* never fatal */ }

  // 12. Aether refused the execution report twice in a row or more, or once with nothing accepted for over 24 hours
  //     (2026-11-18 to 11-20: every push refused, silently).
  //     The validator's codes only, never a price, an account or an email (src/aether-push.mjs executionReportAlert).
  const execution = await executionReportIssue(env, now);
  if (execution) out.push(execution);
  // Fail closed on limit results (src/omega-broker.mjs recordLimitFault): open while omega_settings.limit_fault is set.
  try {
    const row = await db.prepare("SELECT limit_fault FROM omega_settings WHERE id = 1").first();
    const f = row?.limit_fault ? JSON.parse(row.limit_fault) : null;
    if (f && Number(f.at_ms) > 0) {
      const mins = Math.max(0, Math.round((now - Number(f.at_ms)) / 60_000));
      const noAnswer = f.why === "the EA never answered";
      out.push({ key: `limit_fail_closed:${f.at_ms}`, kind: "limit_fail_closed", subject: `Omega is fail-closed for ${mins} minutes: a ${String(f.kind ?? "limit").replace(/[^a-z_]/g, "")} intent, ${noAnswer ? "the EA never answered; no new entry until the EA answers again or the owner saves the Omega settings" : "the EA answered without a ticket; market entries only until the owner saves the Omega settings"}`, detail: { kind: f.kind ?? null, why: f.why ?? null, minutes: mins, ea_silent: f.ea_silent ?? null } });
    }
  } catch { /* the column may not exist yet: no alert */ }
  // SL-D2 (#734/#756): an Omega position whose stop loss the broker side removed, one fault alert per ticket.
  try { out.push(...await slMissingIssues(env, now)); } catch { /* never fatal */ }
  // The change audit on Telegram (src/change-notify.mjs): lines Telegram refused three sweeps in a row.
  try { const audit = await auditNotifyIssue(env); if (audit) out.push(audit); } catch { /* never fatal */ }

  // 13. The Positioning & Liquidity analyst (docs/RFC_POSITIONING_LIQUIDITY.md §10): cot_stale, liquidity_archive_stale,
  //     lens_at_floor (info, reported once).
  try { out.push(...(await lensHealthIssues(env, now))); } catch { /* never fatal */ }
  // 14. The Prophet r38 self-check (src/prophet-selfcheck.mjs, 2026-12-03): not compared for 24 trading hours, or a bar
  //     whose stored record and recomputation differ (both late: a record, never a stop).
  try { out.push(...(await prophetSelfcheckIssues(env, now))); } catch { /* never fatal */ }

  // 9. End-to-end sync with Aether (hardening 2026-11-09): each warning check of AetherReader.sync()
  //    and of this side (KB hash match, this Worker's card push). Production only (binding absent elsewhere).
  try { out.push(...syncAlerts(await aetherSyncStatus(env, { now }))); } catch { /* never fatal */ }
  return out;
}

function report(alert, state) {
  const opening = state === "open";
  return {
    kind: "xauusd_digest",
    severity: opening ? "warning" : "info",
    subject: (opening ? "" : "Resolved: ") + alert.subject.slice(0, opening ? 200 : 190),
    ai_status: "deterministic",
    body: { observation: "XAUUSD system health check (advisory platform, no trading action)", alert_key: alert.alert_key ?? alert.key, alert_kind: alert.kind, state, detail: alert.detail ?? null, source: "xauusd-ai-trading-assistant" }
  };
}

/**
 * Opens new alerts, resolves those that no longer hold, and reports state changes to the
 * platform within the hourly report budget. Returns a summary; never throws for a platform-side
 * problem.
 */
export async function runHealthAlerts(env, { now = Date.now(), detect = detectHealthIssues } = {}) {
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  await ensureSchema(db);
  const nowIso = iso(now);
  const active = await detect(env, now);
  const activeKeys = new Set(active.map((a) => a.key));
  const open = await rows(db, "SELECT * FROM health_alerts WHERE status = 'open'");
  const openKeys = new Set(open.map((r) => r.alert_key));
  let opened = 0, resolved = 0;
  const openedAlerts = [], resolvedAlerts = [];

  for (const a of active) {
    if (openKeys.has(a.key)) {
      await db.prepare("UPDATE health_alerts SET subject = ?, detail = ?, updated_at = ? WHERE alert_key = ?").bind(a.subject, JSON.stringify(a.detail ?? null), nowIso, a.key).run();
      continue;
    }
    // A one-shot alert (one candle) opens once; it never reopens after it resolved.
    const prior = await rows(db, "SELECT status FROM health_alerts WHERE alert_key = ?", a.key);
    if (prior.length && a.one_shot) continue;
    // A report-once alert reopens while its problem holds again but keeps its first report (no second one).
    if (prior.length && a.report_once) {
      await db.prepare("UPDATE health_alerts SET status = 'open', subject = ?, detail = ?, resolved_at = NULL, updated_at = ? WHERE alert_key = ?").bind(a.subject, JSON.stringify(a.detail ?? null), nowIso, a.key).run();
      opened += 1;
      openedAlerts.push({ key: a.key, kind: a.kind, subject: a.subject });
      continue;
    }
    await db.prepare(
      "INSERT INTO health_alerts (alert_key, kind, status, subject, detail, one_shot, opened_at, updated_at) VALUES (?, ?, 'open', ?, ?, ?, ?, ?) " +
      "ON CONFLICT(alert_key) DO UPDATE SET status = 'open', subject = excluded.subject, detail = excluded.detail, opened_at = excluded.opened_at, resolved_at = NULL, reported_open_at = NULL, reported_resolved_at = NULL, report_outcome = NULL, updated_at = excluded.updated_at"
    ).bind(a.key, a.kind, a.subject, JSON.stringify(a.detail ?? null), a.one_shot || a.report_once ? 1 : 0, nowIso, nowIso).run();
    opened += 1;
    openedAlerts.push({ key: a.key, kind: a.kind, subject: a.subject });
  }
  for (const r of open) {
    if (activeKeys.has(r.alert_key)) continue;
    await db.prepare("UPDATE health_alerts SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE alert_key = ?").bind(nowIso, nowIso, r.alert_key).run();
    resolved += 1;
    resolvedAlerts.push({ key: r.alert_key, kind: r.kind, subject: r.subject });
  }

  // Reports: openings first (oldest first), then resolutions of lasting alerts.
  const sentLastHour = await rows(db, "SELECT COUNT(*) AS n FROM health_alerts WHERE reported_open_at >= ? OR reported_resolved_at >= ?", iso(now - HOUR), iso(now - HOUR));
  let budget = HEALTH_REPORTS_PER_HOUR - (Number(sentLastHour[0]?.n) || 0);
  const published = [];
  if (platformEnabled(env)) {
    const pendingOpen = await rows(db, "SELECT * FROM health_alerts WHERE status = 'open' AND reported_open_at IS NULL ORDER BY opened_at");
    const pendingResolved = await rows(db, "SELECT * FROM health_alerts WHERE status = 'resolved' AND reported_open_at IS NOT NULL AND reported_resolved_at IS NULL AND one_shot = 0 ORDER BY resolved_at");
    for (const [r, state] of [...pendingOpen.map((r) => [r, "open"]), ...pendingResolved.map((r) => [r, "resolved"])]) {
      if (budget <= 0) break;
      const alert = { ...r, detail: (() => { try { return JSON.parse(r.detail); } catch { return null; } })() };
      const res = await publishToPlatform(env, HEALTH_AGENT_ID, report(alert, state));
      if (res.outcome === "failed") break; // transport error or timeout: the next sweep tries again
      // A denial or rejection is final (no retry loop): the alert is marked as reported.
      const col = state === "open" ? "reported_open_at" : "reported_resolved_at";
      await db.prepare(`UPDATE health_alerts SET ${col} = ?, report_outcome = ?, updated_at = ? WHERE alert_key = ?`).bind(nowIso, res.outcome + (res.reason ? ": " + res.reason : ""), nowIso, r.alert_key).run();
      published.push({ alert_key: r.alert_key, state, outcome: res.outcome });
      budget -= 1;
    }
  }
  return { status: "ok", active: active.length, opened, resolved, published, opened_alerts: openedAlerts, resolved_alerts: resolvedAlerts };
}

/** Open alerts and those resolved in the last 24 hours, for the Nexus Priority Queue. */
/**
 * TX-fix1 (the frontend session asked, via the orchestrator): each alert's severity, for the Nexus Priority Queue to read
 * instead of keeping its own list. "fault": something is broken and blocks a path until it is fixed or the owner acts (the
 * Live War Room stopped; Omega fail-closed on a limit fault, no new entry; the terminal's trade symbol not verified gold,
 * no new entry; market data stopped while gold trades, so decisions run on stale bars: the orchestrator 2026-11-28; FB1
 * 2026-12-01: the feed bridge disconnected or its macro symbols stale; FB2 2026-12-01: the calendar's copy last week's; SL-D2
 * 2026-12-02: an Omega position without its stop loss). "late": every other kind, data or a step behind (stale or missing inputs, a fallback, a mismatch kept as
 * a record); repetition never raises it.
 */
export const FAULT_ALERT_KINDS = Object.freeze(new Set(["war_room_stale", "limit_fail_closed", "omega_symbol", "market_data_stale", "feed_bridge_disconnected", "macro_feed_stale", "calendar_stale", "sl_missing"]));
export function alertSeverity(kind) {
  return FAULT_ALERT_KINDS.has(String(kind ?? "")) ? "fault" : "late";
}

export async function readHealthAlerts(db, { now = Date.now() } = {}) {
  await ensureSchema(db);
  const parse = (r) => ({ alert_key: r.alert_key, kind: r.kind, severity: alertSeverity(r.kind), status: r.status, subject: r.subject, opened_at: r.opened_at, resolved_at: r.resolved_at, reported: r.reported_open_at ? (r.report_outcome || "reported") : null });
  const open = (await rows(db, "SELECT * FROM health_alerts WHERE status = 'open' ORDER BY opened_at DESC")).map(parse);
  const resolved = (await rows(db, "SELECT * FROM health_alerts WHERE status = 'resolved' AND resolved_at >= ? ORDER BY resolved_at DESC LIMIT 20", iso(now - 24 * HOUR))).map(parse);
  return { open, resolved_24h: resolved };
}
