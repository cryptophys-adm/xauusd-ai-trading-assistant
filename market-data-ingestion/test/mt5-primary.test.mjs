// TV-exit #2 (the owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"): MT5 as the primary feed
// (src/mt5-fallback.mjs feedPrimary, MT5_PRIMARY_KEYS). No network: an in-memory KV and a stub gateway.
import test from "node:test";
import assert from "node:assert/strict";
import { applyMt5Fallback, applyMacroFallback, recordPrimaryShadow, tallyPrimaryShadow, PRIMARY_SHADOW_KEY, feedPrimary, weeklyFromDaily, dxySekAnchor, syntheticDxy, MT5_PRIMARY_KEYS } from "../src/mt5-fallback.mjs";
import { SERIES, SERIES_INTERNALS, readSeries, refreshSeries, buildBundle, feedOfRecord } from "../src/tradingview-source.mjs";

class MemoryKV {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key) ?? null; }
  async put(key, value) { this.map.set(key, value); }
  async delete(key) { this.map.delete(key); }
}
const bar = (time, seconds, o, h, l, c, v = 10) => ({ time, open_time: new Date(time * 1000).toISOString(), close_time: new Date((time + seconds) * 1000).toISOString(), open: o, high: h, low: l, close: c, volume: v });
const spec = (key) => SERIES.find((s) => s.key === key);
const put = (kv, key, record) => kv.put(SERIES_INTERNALS.SERIES_KEY_PREFIX + key, JSON.stringify({ series: key, ...record }));
const gateway = (calls) => ({ async ohlcv(requests) {
  calls.push(...requests);
  return { status: 200, body: { results: requests.map((r) => ({ ok: true, request: r, bars: { t: [], o: [], h: [], l: [], c: [], v: [] } })) } };
} });

test("P1. the switch: tradingview by default, mt5 only when set so; the series MT5 stands in for", () => {
  assert.equal(feedPrimary({}), "tradingview");
  assert.equal(feedPrimary({ FEED_PRIMARY: "MT5 " }), "mt5");
  assert.equal(feedPrimary({ FEED_PRIMARY: "shadow" }), "shadow");
  assert.equal(feedPrimary({ FEED_PRIMARY: "oanda" }), "tradingview", "an unknown value is the default");
  assert.deepEqual(SERIES.filter((s) => !MT5_PRIMARY_KEYS.has(s.key)).map((s) => s.key), ["CRYPTOCAP:USDT|4h", "TVC:US10Y|4h"], "only USDT and US10Y stay on TradingView");
});

test("P2. under mt5 the refresh never asks TradingView for a series MT5 stands in for; by default it does", async () => {
  const now = Date.parse("2027-01-13T12:00:30Z");
  const callsMt5 = [];
  await refreshSeries({ MARKET_DATA_CACHE: new MemoryKV(), TV_GATEWAY: gateway(callsMt5), TV_DAILY_CALL_BUDGET: "800", TV_MAX_CALLS_PER_RUN: "12", FEED_PRIMARY: "mt5" }, { now });
  assert.deepEqual([...new Set(callsMt5.map((r) => r.symbol))].sort(), ["CRYPTOCAP:USDT", "TVC:US10Y"]);
  const callsTv = [];
  await refreshSeries({ MARKET_DATA_CACHE: new MemoryKV(), TV_GATEWAY: gateway(callsTv), TV_DAILY_CALL_BUDGET: "800", TV_MAX_CALLS_PER_RUN: "12" }, { now });
  assert.ok(callsTv.some((r) => r.symbol === "OANDA:XAUUSD"), "the default asks TradingView for gold as before");
});

test("P3. under mt5 the broker's minutes feed 1m on every run, even while TradingView answers", async () => {
  const kv = new MemoryKV();
  const T0 = Date.parse("2027-01-13T12:00:00Z") / 1000;
  const m1 = [];
  for (let t = T0 - 3600; t < T0; t += 60) m1.push(bar(t, 60, 4040, 4041, 4039, 4040.5));
  await put(kv, "OANDA:XAUUSD|1m", { fetched_at: new Date(T0 * 1000).toISOString(), candles: m1 });
  const rows = Array.from({ length: 5 }, (_, i) => ({ t: (T0 + i * 60) * 1000, o: 4040, h: 4041, l: 4039, c: 4040.2, v: 3 }));
  const ai = { async corpusBars(req) { return { source: "mt5:feedbroker-demo:XAUUSD", feed: true, bars: rows.filter((r) => r.t > req.since_ms) }; } };
  const now = (T0 + 5 * 60 + 5) * 1000;
  const env = { MARKET_DATA_CACHE: kv, AI_WORKER: ai, FEED_FALLBACK_MODE: "auto" };
  assert.equal((await applyMt5Fallback(env, "ok", { now })).status, "inactive", "by default a fresh TradingView series keeps the fallback off");
  const r = await applyMt5Fallback({ ...env, FEED_PRIMARY: "mt5" }, "ok", { now });
  assert.deepEqual([r.status, r.primary], ["active", "mt5"]);
  const after = await readSeries(kv, spec("OANDA:XAUUSD|1m"));
  assert.equal(after.candles.at(-1).time, T0 + 4 * 60);
  assert.equal(after.candles.at(-1).src, "mt5");
  assert.deepEqual([after.fallback.primary, after.fallback.feed], ["mt5", true], "the mark says MT5 is primary and the feed bridge serves");
  assert.equal((await buildBundle({ MARKET_DATA_CACHE: kv }, now)).feed, "mt5");
  assert.equal(feedOfRecord({ fallback: { since_sec: 1, primary: "mt5", feed: false } }), "mt5_executor", "the executor's broker serving");
  assert.equal(feedOfRecord({ fallback: { since_sec: 1 } }), "mt5_fallback");
  assert.equal(feedOfRecord({}), "tradingview");
  // The owner's fallback switch still wins.
  assert.equal((await applyMt5Fallback({ ...env, FEED_FALLBACK_MODE: "off", FEED_PRIMARY: "mt5" }, "ok", { now })).status, "off");
});

test("P4. the weekly bar from the daily bars: on the series' own grid, once the week has ended and its Friday is in", () => {
  const W = Date.parse("2027-01-10T22:00:00Z") / 1000; // OANDA's week opens Sunday 22:00 UTC
  const days = (n, start = W) => Array.from({ length: n }, (_, i) => bar(start + i * 86_400, 86_400, 4000 + i, 4010 + i, 3990 + i, 4005 + i, 100));
  const end = W + 604_800;
  const full = days(5);
  const built = weeklyFromDaily(full, { after: W - 604_800, anchor: W - 604_800, nowSec: end + 60 });
  assert.equal(built.length, 1);
  assert.deepEqual([built[0].time, built[0].open, built[0].high, built[0].low, built[0].close, built[0].volume, built[0].src], [W, 4000, 4014, 3990, 4009, 500, "mt5"]);
  assert.equal(weeklyFromDaily(full, { after: W - 604_800, anchor: W - 604_800, nowSec: end - 60 }).length, 0, "not before the week ends");
  assert.equal(weeklyFromDaily(days(3), { after: W - 604_800, anchor: W - 604_800, nowSec: end + 60 }).length, 0, "Friday's daily bar missing: the week waits");
  assert.equal(weeklyFromDaily(full, { after: W, anchor: W, nowSec: end + 60 }).length, 0, "a week already in the series is not built again");
});

test("P5. under mt5 the run also appends the weekly bar the broker-built daily bars complete", async () => {
  const kv = new MemoryKV();
  const W = Date.parse("2027-01-10T22:00:00Z") / 1000;
  const T0 = W + 604_800 + 3600; // Sunday 23:00 UTC, the new week trading
  const m1 = [];
  for (let t = T0 - 3600; t < T0; t += 60) m1.push(bar(t, 60, 4040, 4041, 4039, 4040.5));
  await put(kv, "OANDA:XAUUSD|1m", { fetched_at: new Date(T0 * 1000).toISOString(), candles: m1 });
  await put(kv, "OANDA:XAUUSD|1W", { fetched_at: new Date(W * 1000).toISOString(), candles: [bar(W - 604_800, 604_800, 3900, 4000, 3890, 3995)] });
  await put(kv, "OANDA:XAUUSD|1D", { fetched_at: new Date(W * 1000).toISOString(), candles: Array.from({ length: 5 }, (_, i) => bar(W + i * 86_400, 86_400, 4000, 4020, 3980, 4010, 50)) });
  const rows = [{ t: T0 * 1000, o: 4040, h: 4041, l: 4039, c: 4040.2, v: 3 }];
  const ai = { async corpusBars(req) { return { source: "mt5:feedbroker-demo:XAUUSD", feed: true, bars: rows.filter((r) => r.t > req.since_ms) }; } };
  const r = await applyMt5Fallback({ MARKET_DATA_CACHE: kv, AI_WORKER: ai, FEED_FALLBACK_MODE: "auto", FEED_PRIMARY: "mt5" }, "ok", { now: (T0 + 65) * 1000 });
  assert.equal(r.status, "active");
  assert.ok(r.rebuilt.some((x) => x.series === "OANDA:XAUUSD|1W" && x.bars === 1), JSON.stringify(r.rebuilt));
  const weekly = await readSeries(kv, spec("OANDA:XAUUSD|1W"));
  assert.deepEqual([weekly.candles.at(-1).time, weekly.candles.at(-1).src, weekly.candles.at(-1).volume], [W, "mt5", 250]);
  assert.ok(Number.isFinite(weekly.fallback.since_sec));
});

test("P6. the dollar index from the feed's five pairs: USDSEK anchored on the last native 4H bar, overlap first, else the seam", async () => {
  const sec = (iso) => Date.parse(iso) / 1000;
  const px = { EURUSD: 1.1, USDJPY: 150, GBPUSD: 1.3, USDCAD: 1.35, USDCHF: 0.9 };
  const minutes = (base, fromIso, n) => Array.from({ length: n }, (_, i) => ({ t: (sec(fromIso) + i * 60) * 1000, o: px[base], h: px[base], l: px[base], c: px[base], v: 1 }));
  const five = (fromIso, n) => Object.fromEntries(Object.keys(px).map((b) => [b, minutes(b, fromIso, n)]));
  const native = { candles: [bar(sec("2027-01-15T02:00:00Z"), 14400, 99, 99.5, 98.8, 99.2)] };
  const idx5 = syntheticDxy(five("2027-01-15T05:00:00Z", 1), { sekFactor: 1 })[0].c;
  const overlap = dxySekAnchor(native, five("2027-01-15T05:00:00Z", 120));
  assert.equal(overlap.method, "overlap");
  assert.ok(Math.abs(overlap.k - 99.2 / idx5) < 1e-9);
  assert.ok(overlap.k > 1 && overlap.k < 1.2, `k stands in for USDSEK^0.042: ${overlap.k}`);
  assert.equal(dxySekAnchor(native, five("2027-01-15T06:30:00Z", 60)).method, "seam", "no minute at the native close: the first one after it");
  assert.deepEqual(dxySekAnchor(native, five("2027-01-15T06:30:00Z", 60), { previous: overlap }), overlap, "a kept anchor stands until a newer native bar");
  assert.equal(dxySekAnchor({ candles: [] }, five("2027-01-15T05:00:00Z", 60)), null);
  // The rebuild: the 06:00-10:00 bucket from the five pairs alone, at the native level.
  const kv = new MemoryKV();
  await put(kv, "TVC:DXY|4h", native);
  const corpus = five("2027-01-15T05:00:00Z", 300);
  const ai = { async corpusBars(req) { return { source: req.base ? `mt5macro:feedbroker-demo:${req.base}` : "mt5:feedbroker-demo:XAUUSD", feed: true, bars: (corpus[req.base] || []).filter((r) => r.t > req.since_ms) }; } };
  await applyMacroFallback({ MARKET_DATA_CACHE: kv, AI_WORKER: ai }, { now: Date.parse("2027-01-15T10:01:05Z") });
  const dxy = await readSeries(kv, spec("TVC:DXY|4h"));
  const built = dxy.candles.filter((c) => c.src === "mt5");
  assert.deepEqual(built.map((c) => [c.open_time, c.close]), [["2027-01-15T06:00:00.000Z", 99.2]], "the constant pairs give the native close back");
  assert.equal(dxy.fallback.source, "mt5macro:feedbroker-demo:DXY(5 pairs, USDSEK anchored)");
  assert.equal(dxy.sek_anchor.method, "overlap");
});

test("P7. shadow: TradingView's minutes against the corpus's, counted per day; nothing published; each minute once", async () => {
  const kv = new MemoryKV();
  const T0 = Date.parse("2027-01-13T12:00:00Z") / 1000;
  const m1 = [];
  for (let t = T0 - 1800; t < T0; t += 60) m1.push(bar(t, 60, 4040, 4041, 4039, 4040.5));
  await put(kv, "OANDA:XAUUSD|1m", { fetched_at: new Date(T0 * 1000).toISOString(), candles: m1 });
  const before = await kv.get(SERIES_INTERNALS.SERIES_KEY_PREFIX + "OANDA:XAUUSD|1m");
  // The corpus: every minute but two, the feed 0.05 above TradingView, one minute 1.2 above.
  const rows = m1.filter((_, i) => i !== 3 && i !== 4).map((c, i) => ({ t: c.time * 1000, o: 4040, h: 4042, l: 4039, c: c.close + (i === 10 ? 1.2 : 0.05), v: 1 }));
  const ai = { calls: 0, async corpusBars(req) { this.calls += 1; return { source: "mt5:feedbroker-demo:XAUUSD", feed: true, bars: rows.filter((r) => r.t > req.since_ms) }; } };
  const env = { MARKET_DATA_CACHE: kv, AI_WORKER: ai, FEED_PRIMARY: "shadow" };
  const due = (T0 + 3 * 60 + 10) * 1000; // minute 3 of the quarter
  assert.equal((await recordPrimaryShadow({ ...env, FEED_PRIMARY: "tradingview" }, { now: due })).status, "off");
  assert.equal((await recordPrimaryShadow(env, { now: due - 60_000 })).status, "not_due");
  const r = await recordPrimaryShadow(env, { now: due });
  assert.deepEqual([r.status, r.compared, r.holes], ["recorded", 28, 2]);
  const day = JSON.parse(await kv.get(PRIMARY_SHADOW_KEY)).days["2027-01-13"];
  assert.deepEqual([day.compared, day.holes, day.over_0_15, day.over_1, day.feed], [28, 2, 1, 1, true]);
  assert.ok(Math.abs(day.max_abs - 1.2) < 1e-9);
  assert.equal(await kv.get(SERIES_INTERNALS.SERIES_KEY_PREFIX + "OANDA:XAUUSD|1m"), before, "the series is untouched");
  assert.equal((await recordPrimaryShadow(env, { now: due + 15 * 60_000 })).status, "no_tradingview_minutes", "the same minutes are not counted twice");
  const t = tallyPrimaryShadow(null, [{ diff: 0.1 }, { diff: -0.3 }], 1);
  assert.deepEqual([t.compared, t.holes, t.over_0_15, Math.round(t.sum * 100) / 100], [2, 1, 1, -0.2]);
});
