// TV6a: the fixtures of System status, the Calendar and the Priority Queue after TV-exit #3..#6
// (test/fixtures/nexus-tv6a/*.json) are this seed's answers from the real code on main:
//   status.json         GET /api/status as src/index.ts builds it: the S5 ai_worker (test/fixtures/nexus-s5) and the news
//                       Worker's real GET /health (fundamental-news-ingestion/src/index.mjs) under NEWS_SOURCE "rss", after
//                       one scheduled run of the feeds (a stub fetcher: seven feeds answer, fxstreet HTTP 503, GDELT 429)
//                       and the day's TradingView calls of the pull adapter (news and the calendar make none);
//   calendar.json       GET /api/calendar (src/econ-calendar.mjs readCalendar) under CALENDAR_SOURCE "mt5": the ForexFactory
//                       week in KV, Core PCE's value from the MQL5 calendar (applyMt5Actuals), ISM, JOLTs and Personal
//                       Income without a value (the MQL5 calendar does not carry them until TV-exit #9);
//   local-lane.json     GET /api/local-lane (market-data-ingestion/src/diagnostics.mjs readDiagnostics): gold's 1m bars, the
//                       10-year yield and the USDT series, whose newest bars are CoinMarketCap's (src "cmc", volume null)
//                       after TradingView's history (TV-exit #3, market-data-ingestion/src/cmc-usdt-series.mjs cmcCandles);
//   health-alerts.json  GET /api/health/alerts (src/health-alerts.mjs runHealthAlerts, then readHealthAlerts): the real
//                       usdt_series_stale, calendar_value_missing for the releases above (JOLTs and, since TX-fix1, Personal Income; ISM is a known gap since #9) and war_room_stale; a
//                       market_data_fallback of an hour earlier is resolved.
// test/nexus-tv6a-texts.test.mjs checks each file against this seed, byte for byte. Regenerate:
//   node test/support/nexus-tv6a-seed.mjs --write
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { d1, kv } from "../fixtures/mode-shadow.mjs";

export const NOW = Date.parse("2026-12-01T19:00:00Z"); // a Tuesday, gold trading
const MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const here = dirname(fileURLToPath(import.meta.url));
export const DIR = join(here, "../fixtures/nexus-tv6a");
export const FILES = { "status.json": "status", "calendar.json": "calendar", "local-lane.json": "lane", "health-alerts.json": "alerts" };

/** Runs `fn` with the clock at `ms` (Date.now and an argument-less new Date()). */
async function at(ms, fn) {
  const Real = globalThis.Date;
  class Fixed extends Real { constructor(...a) { super(...(a.length ? a : [ms])); } static now() { return ms; } }
  globalThis.Date = Fixed;
  try { return await fn(); } finally { globalThis.Date = Real; }
}

// ---------------------------------------------------------------- the news Worker's /health under NEWS_SOURCE "rss"
const rssBody = (items) => `<?xml version="1.0"?><rss><channel>${items.map(([t, u, p]) => `<item><title>${t}</title><link>${u}</link><pubDate>${new Date(p).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;
/** The scheduled run at :04 (56 minutes before NOW); the feeds' publication times are before it. */
const RUN = NOW - 56 * MIN;
const FEEDS = {
  "investinglive.com": [["Gold holds near record as the dollar slips", "https://investinglive.com/a/1", RUN - 20 * MIN], ["Oil steadies after OPEC+ talk", "https://investinglive.com/a/2", RUN - 35 * MIN]],
  "news_11.rss": [["Gold prices edge higher on Fed rate cut bets", "https://www.investing.com/news/commodities-news/gold-1", RUN - 15 * MIN]],
  "news_1.rss": [["Dollar index falls after soft ISM data", "https://www.investing.com/news/forex-news/dxy-1", RUN - 40 * MIN]],
  "press_all.xml": [["Federal Reserve Board announces approval of application", "https://www.federalreserve.gov/newsevents/pressreleases/a.htm", RUN - 5 * HOUR]],
  "speeches.xml": [["Governor speech on the economic outlook", "https://www.federalreserve.gov/newsevents/speech/b.htm", RUN - 26 * HOUR]],
  "press.html": [["ECB publishes the euro area bank lending survey", "https://www.ecb.europa.eu/press/pr/c.html", RUN - 3 * HOUR]],
  "gold/feed": [["Gold miners rally as bullion climbs", "https://www.mining.com/gold-miners-rally/", RUN - 25 * MIN]]
};
async function feeds(url) {
  const u = String(url);
  if (u.includes("fxstreet")) return new Response("unavailable", { status: 503 });
  if (u.includes("gdeltproject")) return new Response("rate limited", { status: 429 });
  const hit = Object.entries(FEEDS).find(([k]) => u.includes(k));
  return new Response(rssBody(hit ? hit[1] : []), { status: 200, headers: { "content-type": "application/rss+xml" } });
}
class MemoryCache { constructor() { this.m = new Map(); } async match(r) { const x = this.m.get(r.url); return x ? x.clone() : undefined; } async put(r, res) { this.m.set(r.url, res.clone()); } }

export async function seedStatus() {
  const { default: worker } = await import("../../fundamental-news-ingestion/src/index.mjs");
  const { recordUsage } = await import("../../fundamental-news-ingestion/src/provider-usage.mjs");
  const store = kv();
  store.delete = async (k) => { store.m.delete(k); };
  const env = {
    INGEST_SECRET: "ingest-secret", OAUTH_STORE: store, NEWS_SOURCE: "rss",
    TV_MCP_CLIENT_ID: "client-id", TV_MCP_REDIRECT_URI: "https://news.example.com/oauth/callback",
    TV_MCP_METADATA_URL: "https://mcp.example.com/.well-known/oauth-authorization-server", TV_MCP_ENDPOINT: "https://mcp.example.com/mcp",
    TV_MCP_SYMBOLS: "OANDA:XAUUSD,TVC:USOIL,TVC:DXY"
  };
  await store.put("tv_mcp:oauth_token", JSON.stringify({ access_token: "seed", refresh_token: "seed", expires_at: String(Math.floor(NOW / 1000) + 3600) }));
  // The pull adapter's TradingView calls today (the chart bars and the 10-year yield) and yesterday's, when news still called it.
  for (let h = 0; h <= 18; h++) await recordUsage(env, { caller: "pull_adapter", calls: 9 + (h % 3), failed: 0, quota_exceeded: false }, Date.parse(`2026-12-01T${String(h).padStart(2, "0")}:10:00Z`));
  for (let h = 0; h < 24; h++) await recordUsage(env, { caller: "pull_adapter", calls: 10, failed: 0, quota_exceeded: false }, Date.parse(`2026-11-30T${String(h).padStart(2, "0")}:10:00Z`));
  await recordUsage(env, { caller: "news_cron", calls: 12, failed: 0, quota_exceeded: false }, Date.parse("2026-11-30T09:04:00Z"));
  const realFetch = globalThis.fetch, realCaches = globalThis.caches;
  globalThis.fetch = feeds;
  globalThis.caches = { default: new MemoryCache() };
  try {
    const log = console.log; console.log = () => {};
    try { await at(RUN, () => worker.scheduled({}, env, { waitUntil() {} })); } finally { console.log = log; }
    const health = await at(NOW, async () => (await worker.fetch(new Request("https://news.example.com/health"), env, { waitUntil() {} })).json());
    const s5 = JSON.parse(readFileSync(join(here, "../fixtures/nexus-s5/status-post-s5.json"), "utf8"));
    return { ai_worker: s5.ai_worker, ingestion_worker: health, timestamp: iso(NOW) };
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
}

// ---------------------------------------------------------------- GET /api/calendar under CALENDAR_SOURCE "mt5"
export const WEEK = [
  { title: "Personal Income m/m", country: "USD", currency: "USD", impact: "High", time: "2026-12-01T13:30:00.000Z", forecast: "0.3%", previous: "0.4%" },
  { title: "Core PCE Price Index m/m", country: "USD", currency: "USD", impact: "High", time: "2026-12-01T13:30:00.000Z", forecast: "0.2%", previous: "0.2%" },
  { title: "ISM Manufacturing PMI", country: "USD", currency: "USD", impact: "High", time: "2026-12-01T15:00:00.000Z", forecast: "48.6", previous: "48.7" },
  { title: "JOLTS Job Openings", country: "USD", currency: "USD", impact: "High", time: "2026-12-01T15:00:00.000Z", forecast: "7.20M", previous: "7.23M" },
  { title: "Building Permits", country: "USD", currency: "USD", impact: "Medium", time: "2026-12-01T13:30:00.000Z", forecast: "1.42M", previous: "1.41M" },
  { title: "German Prelim CPI m/m", country: "EUR", currency: "EUR", impact: "High", time: "2026-12-01T13:00:00.000Z", forecast: "-0.2%", previous: "0.3%" },
  { title: "ADP Non-Farm Employment Change", country: "USD", currency: "USD", impact: "High", time: "2026-12-02T13:15:00.000Z", forecast: "45K", previous: "42K" },
  { title: "ISM Services PMI", country: "USD", currency: "USD", impact: "High", time: "2026-12-02T15:00:00.000Z", forecast: "52.0", previous: "52.4" }
];
/** The MQL5 calendar's day (the executor terminal's EA): Core PCE only; ISM, JOLTs and Personal Income are not in it. */
export const MT5_DAY = [{ title: "Core PCE Price Index m/m", time: "2026-12-01T13:30:00.000Z", currency: "USD", actual: 0.3, forecast: 0.2, previous: 0.2, unit: "%" }];

async function calendarEnv() {
  const { CALENDAR_KEY } = await import("../../src/econ-calendar.mjs");
  const { applyMt5Actuals, resetEconSchemaCacheForTests } = await import("../../src/econ-releases.mjs");
  resetEconSchemaCacheForTests();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), CALENDAR_SOURCE: "mt5" };
  await env.SIGNAL_CACHE.put(CALENDAR_KEY, JSON.stringify({ version: "seed", source: "https://nfs.faireconomy.media/ff_calendar_thisweek.json", fetched_at: iso(NOW - 40 * MIN), events: WEEK }));
  const log = console.log; console.log = () => {};
  try { await applyMt5Actuals(env.DB, MT5_DAY, { now: NOW - 5 * HOUR, schedule: WEEK }); } finally { console.log = log; }
  return env;
}

export async function seedCalendar() {
  const { readCalendar } = await import("../../src/econ-calendar.mjs");
  return readCalendar(await calendarEnv(), { now: NOW });
}

// ---------------------------------------------------------------- GET /api/local-lane
export async function seedLane() {
  const { SERIES, writeSeries, LAST_REFRESH_KEY, SERIES_INTERNALS } = await import("../../market-data-ingestion/src/tradingview-source.mjs");
  const { readDiagnostics } = await import("../../market-data-ingestion/src/diagnostics.mjs");
  const { cmcCandles } = await import("../../market-data-ingestion/src/cmc-usdt-series.mjs");
  const cache = kv();
  const spec = (key) => SERIES.find((x) => x.key === key);
  const bars = (lastOpen, step, n, extra = {}) => Array.from({ length: n }, (_, i) => { const o = lastOpen - (n - 1 - i) * step; return { time: o / 1000, open_time: iso(o), close_time: iso(o + step), open: 1, high: 1, low: 1, close: 1, volume: 10, ...extra }; });
  await writeSeries(cache, spec("OANDA:XAUUSD|1m"), { series: "OANDA:XAUUSD|1m", candle_count: 3, candles: bars(NOW - 2 * MIN, MIN, 3) });
  await writeSeries(cache, spec("TVC:US10Y|4h"), { series: "TVC:US10Y|4h", candle_count: 2, candles: bars(Date.parse("2026-12-01T12:00:00Z"), 4 * HOUR, 2) });
  // TradingView's history, then the bars the hourly CoinMarketCap samples complete (the real cmcCandles).
  const samples = Array.from({ length: 9 }, (_, i) => ({ h: Date.parse("2026-12-01T08:00:00Z") + i * HOUR, mcap: 184_000_000_000 + i * 1e8, src: i === 5 ? "coingecko" : "cmc" }));
  const cmc = cmcCandles(samples, { after: Date.parse("2026-12-01T04:00:00Z") / 1000, nowSec: NOW / 1000 });
  const tv = bars(Date.parse("2026-12-01T04:00:00Z"), 4 * HOUR, 2);
  await writeSeries(cache, spec("CRYPTOCAP:USDT|4h"), { series: "CRYPTOCAP:USDT|4h", candle_count: tv.length + cmc.length, volume_available: false, source: "cmc", candles: [...tv, ...cmc] });
  await cache.put(SERIES_INTERNALS.BUDGET_KEY_PREFIX + "2026-12-01", "189");
  await cache.put(LAST_REFRESH_KEY, JSON.stringify({ status: "ok", checked_at: iso(NOW - MIN) }));
  const r = await readDiagnostics({ MARKET_DATA_CACHE: cache, TV_DAILY_CALL_BUDGET: "480" }, { now: NOW });
  return r.body;
}

// ---------------------------------------------------------------- GET /api/health/alerts
export async function seedAlerts() {
  const h = await import("../../src/health-alerts.mjs");
  h.resetHealthSchemaCacheForTests();
  const cal = await calendarEnv();
  const m5 = Array.from({ length: 6 }, (_, i) => { const o = NOW - 10 * MIN - (5 - i) * 5 * MIN; return { open_time: iso(o), close_time: iso(o + 5 * MIN), close: 4000 }; });
  const usdtLast = Date.parse("2026-12-01T04:00:00Z") / 1000; // closes 08:00 UTC, 11 hours before NOW
  const mark = (primary) => JSON.stringify({ candles: [], fallback: { since_sec: (NOW - 2 * HOUR) / 1000, source: "mt5:anybroker-demo:XAUUSD.M", ...(primary ? { primary } : {}) } });
  const env = {
    DB: d1(), WEBHOOK_BUFFER: kv(), TF_THREADS_ENABLED: "false", NEWS_DAILY_ENABLED: "false", WAR_ROOM_ENABLED: "true",
    SIGNAL_CACHE: kv()
  };
  await env.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|5m", JSON.stringify({ candles: m5 }));
  await env.SIGNAL_CACHE.put("market-data:v2:series:CRYPTOCAP:USDT|4h", JSON.stringify({ source: "cmc", candles: [{ time: usdtLast - 4 * 3600, close: 1, volume: null, src: "cmc" }, { time: usdtLast, close: 1, volume: null, src: "cmc" }] }));
  const warRoom = async (now) => (await h.detectHealthIssues({ ...env, SIGNAL_CACHE: { get: async (k) => (k === "market-data:v2:series:OANDA:XAUUSD|5m" ? env.SIGNAL_CACHE.get(k) : null) } }, now)).filter((i) => i.kind === "war_room_stale");
  const calendar = (now) => h.calendarValueIssues(cal, WEEK, now);
  // An hour earlier: the broker's bars stood in (FEED_PRIMARY shadow), resolved since.
  await env.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|1m", mark(null));
  await h.runHealthAlerts(env, { now: NOW - HOUR, detect: async (e, now) => [await h.marketDataFallbackIssue(e, now)].filter(Boolean) });
  await env.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|1m", mark("mt5"));
  await h.runHealthAlerts(env, { now: NOW, detect: async (e, now) => [
    ...(await warRoom(now)), await h.usdtSeriesIssue(e, now), ...(await calendar(now)), await h.marketDataFallbackIssue(e, now)
  ].filter(Boolean) });
  return h.readHealthAlerts(env.DB, { now: NOW });
}

export async function seedAll() {
  return { status: await seedStatus(), calendar: await seedCalendar(), lane: await seedLane(), alerts: await seedAlerts() };
}

if (process.argv.includes("--write")) {
  const all = await seedAll();
  for (const [file, key] of Object.entries(FILES)) writeFileSync(join(DIR, file), JSON.stringify(all[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).join(", ")} to ${DIR}`);
}
