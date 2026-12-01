// VAL1: the fixtures of the War Room's data source card and the Status page's 10-year yield rows (test/fixtures/nexus-val1/
// *.json) are this seed's answers from the real code on main. No network: an in-memory KV shared by the pull adapter and the
// AI Worker (as in production: the pull adapter's MARKET_DATA_CACHE is the AI Worker's SIGNAL_CACHE) and a stub corpus.
//   feed-<case>.json   { fallback, engine }: `fallback` is GET /omega/api/feed-fallback (src/feed.mjs readFeedFallback, plus
//                      Omega's can_control for the owner), `engine` the part of the latest decision the card reads (its
//                      `feed`: src/feed.mjs feedLabel of the bundle's feed, market-data-ingestion/src/tradingview-source.mjs
//                      buildBundle) after one real applyMt5Fallback (market-data-ingestion/src/mt5-fallback.mjs) of:
//       feed-tradingview.json    FEED_PRIMARY tradingview, the TradingView quota used up: the broker's bars stand in
//                                ("mt5_fallback", the cause and its back_at: #706's card, unchanged);
//       feed-mt5.json            FEED_PRIMARY mt5, the feed bridge serving ("mt5"): the mark has since_sec all the same,
//                                and the last refresh still carries the old TradingView quota cooldown (a back_at);
//       feed-mt5-executor.json   FEED_PRIMARY mt5, the feed bridge stale, the executor's broker serving ("mt5_executor").
//   correlations-<mode>.json   GET /api/correlations (src/correlations.mjs readCorrelations, wrapped as src/index.ts sends it)
//                      after the pull adapter's real applyUs10y (market-data-ingestion/src/us10y-series.mjs) under
//                      US10Y_SOURCE "fred" (the daily row, `timeframe` "1D") and then "tradingview" (the record marked: the
//                      4h row of TVC:US10Y).
// test/nexus-val1-fixes.test.mjs checks each file against this seed, byte for byte. Regenerate:
//   node test/support/nexus-val1-seed.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { d1, kv } from "../fixtures/mode-shadow.mjs";

export const NOW = Date.parse("2026-12-01T19:00:00Z"); // a Tuesday, gold trading
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const here = dirname(fileURLToPath(import.meta.url));
export const DIR = join(here, "../fixtures/nexus-val1");
export const FILES = {
  "feed-tradingview.json": "feedTradingview", "feed-mt5.json": "feedMt5", "feed-mt5-executor.json": "feedMt5Executor",
  "correlations-fred.json": "corrFred", "correlations-tradingview.json": "corrTradingview"
};

/** Runs `fn` with the clock at `ms` (Date.now and an argument-less new Date()). */
async function at(ms, fn) {
  const Real = globalThis.Date;
  class Fixed extends Real { constructor(...a) { super(...(a.length ? a : [ms])); } static now() { return ms; } }
  globalThis.Date = Fixed;
  try { return await fn(); } finally { globalThis.Date = Real; }
}

// ---------------------------------------------------------------- the data source card
/** One case: the pull adapter's run (`primary`, the corpus' `feed`, the pull status), then the AI Worker's reads. */
async function feedCase({ primary = null, feed = true, pullStatus, lastRefresh }) {
  const { applyMt5Fallback } = await import("../../market-data-ingestion/src/mt5-fallback.mjs");
  const { SERIES_INTERNALS, buildBundle } = await import("../../market-data-ingestion/src/tradingview-source.mjs");
  const { readFeedFallback, feedLabel } = await import("../../src/feed.mjs");
  const cache = kv();
  const db = d1();
  const T0 = Math.floor((NOW - 2 * HOUR) / MIN) * 60; // TradingView's last minute: two hours before NOW
  const m1 = Array.from({ length: 30 }, (_, i) => { const t = T0 - (29 - i) * 60; return { time: t, open_time: iso(t * 1000), close_time: iso((t + 60) * 1000), open: 4040, high: 4041, low: 4039, close: 4040.5, volume: 10 }; });
  await cache.put(SERIES_INTERNALS.SERIES_KEY_PREFIX + "OANDA:XAUUSD|1m", JSON.stringify({ series: "OANDA:XAUUSD|1m", fetched_at: iso(T0 * 1000), candles: m1 }));
  const source = feed ? "mt5:feedbroker-demo:XAUUSD" : "mt5:execbroker-live:XAUUSD.M";
  const rows = Array.from({ length: 118 }, (_, i) => ({ t: (T0 + (i + 1) * 60) * 1000, o: 4040, h: 4041, l: 4039, c: 4040.2, v: 3 }));
  const env = { MARKET_DATA_CACHE: cache, FEED_FALLBACK_MODE: "auto", ...(primary ? { FEED_PRIMARY: primary } : {}),
    AI_WORKER: { async corpusBars(req) { return { source, feed, bars: rows.filter((r) => r.t > req.since_ms) }; } } };
  const run = await applyMt5Fallback(env, pullStatus, { now: NOW });
  if (run.status !== "active") throw new Error(`applyMt5Fallback: ${JSON.stringify(run)}`);
  await cache.put(SERIES_INTERNALS.LAST_REFRESH_KEY, JSON.stringify(lastRefresh));
  // The broker corpus' freshness (D1 corpus_sources, as the feed sync keeps it).
  await db.prepare("CREATE TABLE corpus_sources (source TEXT PRIMARY KEY, server TEXT NOT NULL, symbol TEXT NOT NULL, connection_version INTEGER NOT NULL, last_minute_ms INTEGER, stored INTEGER NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0, last_error TEXT, updated_ms INTEGER NOT NULL)").run();
  await db.prepare("INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, updated_ms) VALUES (?, ?, ?, 1, ?, ?)").bind(source, source.split(":")[1], source.split(":")[2], rows.at(-1).t, NOW - MIN).run();
  const fallback = await readFeedFallback({ SIGNAL_CACHE: cache, DB: db }, { now: NOW });
  const bundle = await buildBundle({ MARKET_DATA_CACHE: cache }, NOW);
  return { fallback: { ...fallback, can_control: true }, engine: { feed: feedLabel(bundle.feed) } };
}

export const seedFeedTradingview = () => feedCase({ pullStatus: "mcp_quota_exceeded", lastRefresh: { status: "mcp_quota_exceeded", checked_at: iso(NOW - MIN) } });
const OLD_COOLDOWN = { status: "mcp_quota_cooldown_active", checked_at: iso(NOW - MIN), quota_cooldown_until: iso(NOW + 5 * HOUR) };
export const seedFeedMt5 = () => feedCase({ primary: "mt5", feed: true, pullStatus: "up_to_date", lastRefresh: OLD_COOLDOWN });
export const seedFeedMt5Executor = () => feedCase({ primary: "mt5", feed: false, pullStatus: "up_to_date", lastRefresh: OLD_COOLDOWN });

// ---------------------------------------------------------------- the 10-year yield's mode
async function corrCase(mode) {
  const { applyUs10y } = await import("../../market-data-ingestion/src/us10y-series.mjs");
  const { readCorrelations } = await import("../../src/correlations.mjs");
  const { US10Y_SAMPLES_KEY } = await import("../../src/us10y-daily.mjs");
  const cache = kv();
  const key = (k) => "market-data:v2:series:" + k;
  // Gold's and the yield's 4h bars and gold's daily bars, oldest first, closed by NOW.
  const h4 = (n, last, close) => Array.from({ length: n }, (_, i) => { const o = last - (n - 1 - i) * 4 * HOUR; return { time: o / 1000, open_time: iso(o), close_time: iso(o + 4 * HOUR), close: close(i) }; });
  const goldLast = Date.parse("2026-12-01T12:00:00Z");
  await cache.put(key("OANDA:XAUUSD|4h"), JSON.stringify({ candles: h4(40, goldLast, (i) => 4000 + 3 * Math.sin(i / 2) + i) }));
  await cache.put(key("TVC:US10Y|4h"), JSON.stringify({ candles: h4(40, Date.parse("2026-11-25T16:00:00Z"), (i) => 4.1 + 0.01 * Math.cos(i / 3)) }));
  const days = Array.from({ length: 30 }, (_, i) => Date.parse("2026-11-01T00:00:00Z") + i * DAY).filter((t) => ![0, 6].includes(new Date(t).getUTCDay()));
  await cache.put(key("OANDA:XAUUSD|1D"), JSON.stringify({ candles: days.map((t, i) => ({ time: t / 1000, open_time: iso(t), close_time: iso(t + DAY), close: 3990 + i * 2 })) }));
  const observations = days.map((t, i) => ({ date: iso(t).slice(0, 10), value: Math.round((4.05 + 0.01 * Math.sin(i)) * 100) / 100, src: i % 7 === 3 ? "treasury" : "fred" }));
  await cache.put(US10Y_SAMPLES_KEY, JSON.stringify({ observations, mismatches: [] }));
  const due = NOW - 4 * MIN; // 18:56 UTC, the pull adapter's :11 of every 15 minutes
  const fred = await applyUs10y({ MARKET_DATA_CACHE: cache, US10Y_SOURCE: "fred" }, { now: due });
  if (fred.status !== "written") throw new Error(`applyUs10y fred: ${JSON.stringify(fred)}`);
  if (mode === "tradingview") {
    const tv = await applyUs10y({ MARKET_DATA_CACHE: cache, US10Y_SOURCE: "tradingview" }, { now: due + 15 * MIN });
    if (tv.status !== "marked_tradingview") throw new Error(`applyUs10y tradingview: ${JSON.stringify(tv)}`);
  }
  return { status: "ok", ...(await at(NOW, () => readCorrelations({ SIGNAL_CACHE: cache }, { now: NOW }))) };
}
export const seedCorrFred = () => corrCase("fred");
export const seedCorrTradingview = () => corrCase("tradingview");

export async function seedAll() {
  return {
    feedTradingview: await seedFeedTradingview(), feedMt5: await seedFeedMt5(), feedMt5Executor: await seedFeedMt5Executor(),
    corrFred: await seedCorrFred(), corrTradingview: await seedCorrTradingview()
  };
}

if (process.argv.includes("--write")) {
  const all = JSON.parse(JSON.stringify(await seedAll()));
  mkdirSync(DIR, { recursive: true });
  for (const [file, k] of Object.entries(FILES)) writeFileSync(join(DIR, file), JSON.stringify(all[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).join(", ")} to ${DIR}`);
}
