// TV-exit #13: the daily `US10Y|1D` from the AI Worker's FRED and Treasury samples, and the frozen TradingView 4h series
// (src/us10y-series.mjs). No network.
import test from "node:test";
import assert from "node:assert/strict";
import { applyUs10y, us10yCandles, us10ySource, US10Y_DAILY_SPEC, US10Y_TV_KEY } from "../src/us10y-series.mjs";
import { SERIES_INTERNALS, readSeries, refreshSeries } from "../src/tradingview-source.mjs";
import { US10Y_SAMPLES_KEY } from "../../src/us10y-daily.mjs";

class MemoryKV {
  constructor() { this.map = new Map(); this.puts = 0; }
  async get(key) { return this.map.get(key) ?? null; }
  async put(key, value) { this.map.set(key, value); this.puts += 1; }
}
const samples = { observations: [{ date: "2026-11-24", value: 4.91, src: "fred" }, { date: "2026-11-25", value: 4.85, src: "fred" }, { date: "2026-11-27", value: 4.94, src: "treasury" }], mismatches: [] };
const due = Date.parse("2026-11-30T10:11:05Z"); // minute 11 of the quarter

test("US10-1. the switch and the pure candles: one per print, closed at the print's nominal close, src kept", () => {
  assert.equal(us10ySource({}), "tradingview");
  assert.equal(us10ySource({ US10Y_SOURCE: " FRED " }), "fred");
  const c = us10yCandles(samples.observations);
  assert.deepEqual(c.map((x) => [x.date, x.close, x.open, x.volume, x.src, x.close_time]), [
    ["2026-11-24", 4.91, 4.91, null, "fred", "2026-11-24T21:00:00.000Z"],
    ["2026-11-25", 4.85, 4.85, null, "fred", "2026-11-25T21:00:00.000Z"],
    ["2026-11-27", 4.94, 4.94, null, "treasury", "2026-11-27T21:00:00.000Z"]]);
  assert.deepEqual(us10yCandles([{ date: "bad", value: 1 }, { date: "2026-11-24", value: NaN }]), []);
});

test("US10-2. under fred the daily series is written (mode fred) and rewritten only on a change; tradingview marks it once", async () => {
  const kv = new MemoryKV();
  await kv.put(US10Y_SAMPLES_KEY, JSON.stringify(samples));
  const env = { MARKET_DATA_CACHE: kv, US10Y_SOURCE: "fred" };
  assert.equal((await applyUs10y(env, { now: due - 60_000 })).status, "not_due");
  const r = await applyUs10y(env, { now: due });
  assert.deepEqual([r.status, r.candles, r.added, r.last_date, r.last_src], ["written", 3, 3, "2026-11-27", "treasury"]);
  const s = await readSeries(kv, US10Y_DAILY_SPEC);
  assert.deepEqual([s.mode, s.series, s.candle_count, s.volume_available], ["fred", "US10Y|1D", 3, false]);
  const puts = kv.puts;
  assert.equal((await applyUs10y(env, { now: due + 15 * 60_000 })).status, "up_to_date");
  assert.equal(kv.puts, puts, "nothing written without a change");
  // FRED replaces the Treasury's print: rewritten.
  await kv.put(US10Y_SAMPLES_KEY, JSON.stringify({ ...samples, observations: [...samples.observations.slice(0, 2), { date: "2026-11-27", value: 4.94, src: "fred" }] }));
  assert.equal((await applyUs10y(env, { now: due + 30 * 60_000 })).status, "written");
  assert.equal((await readSeries(kv, US10Y_DAILY_SPEC)).candles.at(-1).src, "fred");
  // Back to tradingview: the record is marked once, so the readers return to the 4h series.
  const tv = { MARKET_DATA_CACHE: kv };
  assert.equal((await applyUs10y(tv, { now: due + 45 * 60_000 })).status, "marked_tradingview");
  assert.equal((await readSeries(kv, US10Y_DAILY_SPEC)).mode, "tradingview");
  assert.equal((await applyUs10y(tv, { now: due + 60 * 60_000 })).status, "off");
  assert.equal((await applyUs10y({ MARKET_DATA_CACHE: new MemoryKV(), US10Y_SOURCE: "fred" }, { now: due })).status, "no_samples");
});

test("US10-3. under fred TradingView is never asked for TVC:US10Y (the 4h history stays frozen); the rest as before", async () => {
  const calls = [];
  const gateway = { async ohlcv(requests) { calls.push(...requests); return { status: 200, body: { results: requests.map((q) => ({ ok: true, request: q, bars: { t: [], o: [], h: [], l: [], c: [], v: [] } })) } }; } };
  const kv = new MemoryKV();
  const frozen = JSON.stringify({ series: US10Y_TV_KEY, candles: [{ time: 1, close: 4.86 }] });
  await kv.put(SERIES_INTERNALS.SERIES_KEY_PREFIX + US10Y_TV_KEY, frozen);
  await refreshSeries({ MARKET_DATA_CACHE: kv, TV_GATEWAY: gateway, TV_DAILY_CALL_BUDGET: "800", TV_MAX_CALLS_PER_RUN: "12", US10Y_SOURCE: "fred" }, { now: Date.parse("2027-01-13T12:00:30Z") });
  assert.ok(!calls.some((q) => q.symbol === "TVC:US10Y"), "no US10Y pull under fred");
  assert.ok(calls.some((q) => q.symbol === "OANDA:XAUUSD"), "the rest as before");
  assert.equal(await kv.get(SERIES_INTERNALS.SERIES_KEY_PREFIX + US10Y_TV_KEY), frozen, "the 4h history is untouched");
});
