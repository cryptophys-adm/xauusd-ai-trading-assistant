// TV-exit #3: the USDT market cap 4h series from CoinMarketCap's hourly samples (src/cmc-usdt-series.mjs). No network.
import test from "node:test";
import assert from "node:assert/strict";
import { applyCmcUsdt, cmcCandles, usdtSource, barSource, USDT_SERIES_KEY } from "../src/cmc-usdt-series.mjs";
import { SERIES, SERIES_INTERNALS, readSeries, refreshSeries } from "../src/tradingview-source.mjs";
import { CMC_SHADOW_KEY } from "../../src/cmc-usdt-shadow.mjs";

class MemoryKV {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key) ?? null; }
  async put(key, value) { this.map.set(key, value); }
}
const HOUR = 3600;
const T = Date.parse("2027-01-13T00:00:00Z") / 1000; // a 4h boundary
const sample = (h, mcap) => ({ h: h * 1000, at: h * 1000, mcap });
const spec = SERIES.find((s) => s.key === USDT_SERIES_KEY);

test("U1. the switch and the pure bars: TradingView by default; complete 4h bars only, after the series' last", () => {
  assert.equal(usdtSource({}), "tradingview");
  assert.equal(usdtSource({ USDT_SOURCE: "CMC" }), "cmc");
  const samples = Array.from({ length: 9 }, (_, i) => sample(T + i * HOUR, 1e11 + i * 1e8));
  const bars = cmcCandles(samples, { after: T - 4 * HOUR, nowSec: T + 9 * HOUR });
  assert.deepEqual(bars.map((b) => [b.time, b.open, b.close, b.src, b.volume]), [[T, 1e11, 1e11 + 4e8, "cmc", null], [T + 4 * HOUR, 1e11 + 4e8, 1e11 + 8e8, "cmc", null]]);
  assert.equal(cmcCandles(samples, { after: T, nowSec: T + 9 * HOUR }).length, 1, "only after the last bar");
});

test("U2. under cmc the bars are appended after the TradingView history; TradingView is never asked for USDT", async () => {
  const kv = new MemoryKV();
  const tvBars = Array.from({ length: 3 }, (_, i) => ({ time: T - (3 - i) * 4 * HOUR, open_time: "", close_time: "", open: 1, high: 1, low: 1, close: 0.99e11, volume: 5 }));
  await kv.put(SERIES_INTERNALS.SERIES_KEY_PREFIX + USDT_SERIES_KEY, JSON.stringify({ series: USDT_SERIES_KEY, candles: tvBars }));
  await kv.put(CMC_SHADOW_KEY, JSON.stringify({ samples: Array.from({ length: 5 }, (_, i) => sample(T + i * HOUR, 1e11)) }));
  const now = (T + 4 * HOUR + 8 * 60 + 5) * 1000; // minute 8 of the quarter, after the 4h close
  assert.equal((await applyCmcUsdt({ MARKET_DATA_CACHE: kv }, { now })).status, "off");
  assert.equal((await applyCmcUsdt({ MARKET_DATA_CACHE: kv, USDT_SOURCE: "cmc" }, { now: now - 60_000 })).status, "not_due");
  const r = await applyCmcUsdt({ MARKET_DATA_CACHE: kv, USDT_SOURCE: "cmc" }, { now });
  assert.deepEqual([r.status, r.bars], ["appended", 1]);
  const s = await readSeries(kv, spec);
  assert.equal(s.candles.length, 4, "the TradingView history stays");
  assert.deepEqual([s.candles.at(-1).time, s.candles.at(-1).src, s.candles.at(-1).close, s.source], [T, "cmc", 1e11, "cmc"]);
  assert.equal((await applyCmcUsdt({ MARKET_DATA_CACHE: kv, USDT_SOURCE: "cmc" }, { now: now + 15 * 60_000 })).status, "up_to_date");
  const calls = [];
  const gateway = { async ohlcv(requests) { calls.push(...requests); return { status: 200, body: { results: requests.map((q) => ({ ok: true, request: q, bars: { t: [], o: [], h: [], l: [], c: [], v: [] } })) } }; } };
  await refreshSeries({ MARKET_DATA_CACHE: new MemoryKV(), TV_GATEWAY: gateway, TV_DAILY_CALL_BUDGET: "800", TV_MAX_CALLS_PER_RUN: "12", USDT_SOURCE: "cmc" }, { now: Date.parse("2027-01-13T12:00:30Z") });
  assert.ok(!calls.some((q) => q.symbol === "CRYPTOCAP:USDT"), "no USDT pull under cmc");
  assert.ok(calls.some((q) => q.symbol === "OANDA:XAUUSD"), "the rest as before");
});

test("TX-fix1: a bar's src follows its samples: cmc, coingecko when all are CoinGecko's, mixed when some are", () => {
  const cg = (h, mcap) => ({ ...sample(h, mcap), src: "coingecko" });
  const nowSec = T + 13 * HOUR;
  const samples = [
    ...Array.from({ length: 4 }, (_, i) => sample(T + i * HOUR, 1e11)),            // hours 0-3 CoinMarketCap
    ...Array.from({ length: 5 }, (_, i) => cg(T + (4 + i) * HOUR, 1e11)),           // hours 4-8 CoinGecko: bar 2 all CoinGecko
    sample(T + 9 * HOUR, 1e11), cg(T + 10 * HOUR, 1e11), sample(T + 11 * HOUR, 1e11), sample(T + 12 * HOUR, 1e11)  // bar 3 mixed
  ];
  const bars = cmcCandles(samples, { after: -Infinity, nowSec });
  assert.deepEqual(bars.map((b) => [b.time, b.src]), [[T, "mixed"], [T + 4 * HOUR, "coingecko"], [T + 8 * HOUR, "mixed"]]);
  assert.equal(barSource([sample(T, 1), sample(T + 4 * HOUR, 1)], T), "cmc");
  assert.equal(barSource([], T), "cmc", "no samples: the sampler's default");
});
