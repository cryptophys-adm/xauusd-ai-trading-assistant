import test from "node:test";
import assert from "node:assert/strict";
import { readChartCandles } from "../src/chart-reader.mjs";
import { SERIES_INTERNALS } from "../src/tradingview-source.mjs";

function kvWith(entries) {
  const store = new Map(Object.entries(entries));
  return { get: async (k) => store.get(k) ?? null };
}
const bar = (t, c) => ({ time: t, open: c - 1, high: c + 2, low: c - 2, close: c, volume: 10, open_time: "x", close_time: "y" });

test("readChartCandles returns the last N closed H1 bars in chart shape", async () => {
  const candles = Array.from({ length: 50 }, (_, i) => bar(1793700000 + i * 3600, 3900 + i));
  const env = { MARKET_DATA_CACHE: kvWith({ [SERIES_INTERNALS.SERIES_KEY_PREFIX + "OANDA:XAUUSD|1h"]: JSON.stringify({ candles, fetched_at: "2026-11-03T14:00:00Z" }) }) };
  const r = await readChartCandles(env, { timeframe: "h1", limit: 20 });
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 20);
  assert.equal(r.body.timeframe, "H1");
  assert.deepEqual(Object.keys(r.body.candles[0]).sort(), ["close", "high", "low", "open", "src", "time", "volume"]);
  assert.equal(r.body.candles.at(-1).time, candles.at(-1).time);
  assert.equal(r.body.latest_close_time, new Date((candles.at(-1).time + 3600) * 1000).toISOString());
});

test("readChartCandles rejects unknown timeframes and reports empty caches", async () => {
  const env = { MARKET_DATA_CACHE: kvWith({}) };
  assert.equal((await readChartCandles(env, { timeframe: "M1" })).status, 400);
  const empty = await readChartCandles(env, { timeframe: "M5" });
  assert.equal(empty.status, 503);
  assert.equal(empty.body.error, "no_data_yet");
});

test("VAL1 (#739 review) each candle keeps its source, and the basis says when the window mixes retained TradingView bars with the broker's", async () => {
  const key = SERIES_INTERNALS.SERIES_KEY_PREFIX + "OANDA:XAUUSD|1h";
  const read = async (candles) => (await readChartCandles({ MARKET_DATA_CACHE: kvWith({ [key]: JSON.stringify({ candles }) }) }, { timeframe: "H1", limit: 20 })).body;
  const tv = Array.from({ length: 12 }, (_, i) => bar(1793700000 + i * 3600, 3900 + i));
  const broker = Array.from({ length: 8 }, (_, i) => ({ ...bar(1793700000 + (12 + i) * 3600, 3920 + i), src: i === 3 ? "mt5-feed" : "mt5" }));
  const mixed = await read([...tv, ...broker]);
  assert.deepEqual(mixed.sources, { mt5: 8, tradingview: 12 });
  assert.match(mixed.basis, /^Mixed: 12 TradingView closed bars retained from before the TV exit and 8 MT5 broker closed bars/);
  assert.deepEqual([mixed.candles[0].src, mixed.candles.at(-1).src, mixed.candles[15].src], ["tradingview", "mt5", "mt5"], "a filled minute (mt5-feed) is the broker's");
  const all = await read(broker);
  assert.deepEqual([all.basis, all.sources], ["MT5 broker closed bars (forming bar excluded)", { mt5: 8, tradingview: 0 }]);
  const old = await read(tv);
  assert.equal(old.basis, "TradingView closed bars retained from before the TV exit (forming bar excluded)");
});
