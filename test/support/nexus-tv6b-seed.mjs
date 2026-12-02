// TV6b (#758): the fixtures of the War Room chart caption and the Correlations table's daily 10-year row
// (test/fixtures/nexus-tv6b/*.json) are this seed's answers from the real code on main. No network: an in-memory KV.
//   ohlcv-<case>.json   GET /api/ohlcv?timeframe=H1&limit=12 (market-data-ingestion/src/chart-reader.mjs readChartCandles,
//                       its `sources` the count of each candle's src) over gold's 1H series of 12 closed bars:
//       ohlcv-mt5.json       every bar the broker feed's (src "mt5-feed"), as since TV-exit #2/#7;
//       ohlcv-mixed.json     8 older TradingView bars (no src, kept from before the exit), then 4 broker bars;
//       ohlcv-retained.json  only the older TradingView bars (no broker bar yet in the window).
//   correlations-stale.json   GET /api/correlations (src/correlations.mjs readCorrelations, wrapped as src/index.ts sends it)
//                       under US10Y_SOURCE "fred" (the pull adapter's real applyUs10y), its last print from the Treasury
//                       (FRED had not published it yet), read two days later, so the server's daily rule says `fresh`
//                       false. The fresh daily row is VAL1's (test/fixtures/nexus-val1/correlations-fred.json: the 11-30
//                       print read on 12-01 at 19:00 UTC, 22 hours after its close and still fresh).
// test/nexus-tv6b-retire.test.mjs checks each file against this seed, byte for byte. Regenerate:
//   node test/support/nexus-tv6b-seed.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kv } from "../fixtures/mode-shadow.mjs";

export const NOW = Date.parse("2026-12-01T19:00:00Z"); // a Tuesday, gold trading
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const here = dirname(fileURLToPath(import.meta.url));
export const DIR = join(here, "../fixtures/nexus-tv6b");
export const FILES = {
  "ohlcv-mt5.json": "ohlcvMt5", "ohlcv-mixed.json": "ohlcvMixed", "ohlcv-retained.json": "ohlcvRetained",
  "correlations-stale.json": "corrStale"
};

/** Runs `fn` with the clock at `ms` (Date.now and an argument-less new Date()). */
async function at(ms, fn) {
  const Real = globalThis.Date;
  class Fixed extends Real { constructor(...a) { super(...(a.length ? a : [ms])); } static now() { return ms; } }
  globalThis.Date = Fixed;
  try { return await fn(); } finally { globalThis.Date = Real; }
}

// ---------------------------------------------------------------- GET /api/ohlcv
/** Gold's 1H series of 12 closed bars, the last `broker` of them the feed bridge's. */
async function ohlcvCase(broker) {
  const { SERIES, writeSeries } = await import("../../market-data-ingestion/src/tradingview-source.mjs");
  const { readChartCandles } = await import("../../market-data-ingestion/src/chart-reader.mjs");
  const cache = kv();
  const spec = SERIES.find((s) => s.key === "OANDA:XAUUSD|1h");
  const last = Math.floor((NOW - HOUR) / HOUR) * HOUR; // the 18:00 bar, closed at 19:00
  const candles = Array.from({ length: 12 }, (_, i) => {
    const o = last - (11 - i) * HOUR, c = 4040 + i * 0.5;
    return { time: o / 1000, open_time: iso(o), close_time: iso(o + HOUR), open: c - 0.2, high: c + 0.6, low: c - 0.7, close: c, volume: 100 + i, ...(i >= 12 - broker ? { src: "mt5-feed" } : {}) };
  });
  await writeSeries(cache, spec, { series: spec.key, symbol: spec.symbol, interval: spec.interval, timeframe: spec.timeframe, fetched_at: iso(NOW - MIN), candle_count: candles.length, candles });
  const r = await readChartCandles({ MARKET_DATA_CACHE: cache }, { timeframe: "H1", limit: 12 });
  if (r.status !== 200) throw new Error(`readChartCandles: ${JSON.stringify(r)}`);
  return r.body;
}
export const seedOhlcvMt5 = () => ohlcvCase(12);
export const seedOhlcvMixed = () => ohlcvCase(4);
export const seedOhlcvRetained = () => ohlcvCase(0);

// ---------------------------------------------------------------- GET /api/correlations, a stale daily row
export async function seedCorrStale() {
  const { applyUs10y } = await import("../../market-data-ingestion/src/us10y-series.mjs");
  const { readCorrelations } = await import("../../src/correlations.mjs");
  const { US10Y_SAMPLES_KEY } = await import("../../src/us10y-daily.mjs");
  const cache = kv();
  const key = (k) => "market-data:v2:series:" + k;
  const h4 = (n, lastOpen, close) => Array.from({ length: n }, (_, i) => { const o = lastOpen - (n - 1 - i) * 4 * HOUR; return { time: o / 1000, open_time: iso(o), close_time: iso(o + 4 * HOUR), close: close(i) }; });
  await cache.put(key("OANDA:XAUUSD|4h"), JSON.stringify({ candles: h4(40, Date.parse("2026-12-01T12:00:00Z"), (i) => 4000 + 3 * Math.sin(i / 2) + i) }));
  const days = Array.from({ length: 30 }, (_, i) => Date.parse("2026-11-01T00:00:00Z") + i * DAY).filter((t) => ![0, 6].includes(new Date(t).getUTCDay()));
  await cache.put(key("OANDA:XAUUSD|1D"), JSON.stringify({ candles: days.map((t, i) => ({ time: t / 1000, open_time: iso(t), close_time: iso(t + DAY), close: 3990 + i * 2 })) }));
  // The last print (11-30) from the Treasury: FRED had not published it yet.
  const observations = days.map((t, i) => ({ date: iso(t).slice(0, 10), value: Math.round((4.05 + 0.01 * Math.sin(i)) * 100) / 100, src: i === days.length - 1 ? "treasury" : "fred" }));
  await cache.put(US10Y_SAMPLES_KEY, JSON.stringify({ observations, mismatches: [] }));
  const due = NOW - 4 * MIN; // 18:56 UTC, the pull adapter's :11 of every 15 minutes
  const fred = await applyUs10y({ MARKET_DATA_CACHE: cache, US10Y_SOURCE: "fred" }, { now: due });
  if (fred.status !== "written") throw new Error(`applyUs10y fred: ${JSON.stringify(fred)}`);
  const later = NOW + 2 * DAY; // Thursday 12-03 19:00 UTC: the 12-02 print is due, so the 11-30 one is stale
  return { status: "ok", ...(await at(later, () => readCorrelations({ SIGNAL_CACHE: cache }, { now: later }))) };
}

export async function seedAll() {
  return { ohlcvMt5: await seedOhlcvMt5(), ohlcvMixed: await seedOhlcvMixed(), ohlcvRetained: await seedOhlcvRetained(), corrStale: await seedCorrStale() };
}

if (process.argv.includes("--write")) {
  const all = JSON.parse(JSON.stringify(await seedAll()));
  mkdirSync(DIR, { recursive: true });
  for (const [file, k] of Object.entries(FILES)) writeFileSync(join(DIR, file), JSON.stringify(all[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).join(", ")} to ${DIR}`);
}
