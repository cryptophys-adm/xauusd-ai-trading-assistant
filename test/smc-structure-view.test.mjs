// xauusd#780 PR-SMC2: GET /api/smc-structure (src/smc-structure-view.mjs). Read-only; no network, no real KV.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PED_DISPLAY_HALF, SMC_STRUCTURE_VIEW_SCHEMA, SMC_CHARTS, pedDisplayBands, rangeStartIdx, readSmcStructureView, smcChart } from "../src/smc-structure-view.mjs";
import { SMC_DEFAULTS, SMC_TOOLKIT, knownPivots, smcBars, obVolume, premiumDiscount, SMC_VIEW_BARS } from "../src/smc-structure.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 2, 4, 0, 0), BASE = 2600;

/** A seeded random walk of closed bars of `intervalS`, the last one closing at `endMs`. */
function walk(n, intervalS, endMs, seed = 7) {
  let s = seed, p = 0;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const close = endMs - (n - 1 - i) * intervalS * 1000;
    const o = p; p += (rnd() - 0.5) * 4;
    const h = Math.max(o, p) + rnd() * 1.5, l = Math.min(o, p) - rnd() * 1.5;
    out.push({ open_time: new Date(close - intervalS * 1000).toISOString(), close_time: new Date(close).toISOString(), open: BASE + o, high: BASE + h, low: BASE + l, close: BASE + p, volume: 50 + i, src: "mt5" });
  }
  return out;
}

function kvWith(series) {
  const calls = [];
  return {
    calls,
    async get(key) { calls.push(key); const c = series[key]; return c ? JSON.stringify({ candles: c }) : null; },
    async put() { throw new Error("the view must not write"); },
    async delete() { throw new Error("the view must not write"); }
  };
}

test("SV-1. off (the default) answers the schema with no KV read", async () => {
  for (const mode of [undefined, "off", "bogus"]) {
    const kv = kvWith({});
    const v = await readSmcStructureView({ SMC_STRUCTURE_MODE: mode, SIGNAL_CACHE: kv }, { now: NOW });
    assert.deepEqual(kv.calls, []);
    assert.equal(v.schema, SMC_STRUCTURE_VIEW_SCHEMA);
    assert.equal(v.mode, "off");
    assert.deepEqual(v.charts, {});
    assert.deepEqual(v.scale, { prices: "feed" });
  }
});

test("SV-2. the route: in INTEL_VIEW_PATHS, answered before the strategy memo read, behind INTEL_VIEWS", () => {
  const src = read("src/index.ts");
  assert.match(src, /INTEL_VIEW_PATHS[^\n]*"\/api\/smc-structure"/);
  const gate = src.indexOf('if (!intelViewsOn(env)) return dashboardJson({ status: "not_found", reason: "intel_views_off" }, 404);');
  const route = src.indexOf('if (url.pathname === "/api/smc-structure")');
  const memo = src.indexOf("const strategy = await readStrategyMemo(env);", gate);
  assert.ok(gate > 0 && route > gate && memo > route, "INTEL_VIEWS gate, then the SMC route, then the memo read");
  const view = read("src/smc-structure-view.mjs");
  assert.doesNotMatch(view, /\.put\(|\.delete\(|\bprepare\(|\bDB\b|CREATE TABLE|ALTER TABLE/, "no write, no D1, no DDL");
});

test("SV-3. on: five charts (5m added 2026-12-02) of at most 160 drawn closed bars (all of them analysed); times on the drawn bars; feed scale; price-free reading", async () => {
  const series = {};
  for (const c of SMC_CHARTS) {
    const bars = walk(220, c.interval_s, NOW - c.interval_s * 1000, c.interval_s % 97);
    bars.push({ ...walk(1, c.interval_s, NOW + c.interval_s * 1000)[0] }); // still forming at NOW: refused
    series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`] = bars;
  }
  const kv = kvWith(series);
  const v = await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: kv }, { now: NOW });
  assert.equal(v.mode, "record");
  assert.equal(v.bars_per_chart, SMC_VIEW_BARS);
  assert.deepEqual(Object.keys(v.charts), ["5", "15", "60", "240", "D"]);
  assert.equal(kv.calls.length, 5);
  for (const c of SMC_CHARTS) {
    const ch = v.charts[c.tf];
    assert.equal(ch.bars, 160);
    assert.equal(ch.analysed_bars, 220, "the Toolkit analyses every closed bar up to 500");
    assert.equal(ch.ohlcv.length, 160);
    const times = new Set(ch.ohlcv.map((x) => x.time));
    assert.equal(ch.ohlcv.at(-1).time, (NOW - c.interval_s * 1000) / 1000 - c.interval_s, "the last closed bar, by its open time");
    for (const e of ch.structure) assert.ok(times.has(e.break_time) && times.has(e.pivot_time));
    for (const o of [...ch.order_blocks, ...ch.fvgs]) assert.ok(o.top > o.bottom);
    for (const s of ch.sweeps) assert.ok(times.has(s.time));
    for (const t of [...ch.eq_pools.map((p) => p.first_time), ...ch.order_blocks.map((o) => o.origin_time), ...ch.breakers.map((o) => o.breaker_time), ...ch.fvgs.map((f) => f.born_time), ch.range?.start_time ?? ch.ohlcv[0].time]) assert.ok(times.has(t), "every drawn start is a drawn bar");
    assert.ok(ch.structure.length > 0, `${c.label}: some structure`);
    const keys = [];
    JSON.stringify(ch.reading, (k, val) => { if (k) keys.push(k); return val; });
    for (const k of keys) assert.doesNotMatch(k, /price|top|bottom|level/, `reading key ${k}`);
  }
  const all = JSON.stringify(v);
  assert.doesNotMatch(all, /"(account|login|server|ticket|broker|balance|equity)"/, "no broker or account field");
});

test("SV-4. cost: one request over five charts of 500 analysed bars (Toolkit), measured", async () => {
  const series = {};
  for (const c of SMC_CHARTS) series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`] = walk(600, c.interval_s, NOW - c.interval_s * 1000, 3);
  const env = { SMC_STRUCTURE_MODE: "on", SIGNAL_CACHE: kvWith(series) };
  await readSmcStructureView(env, { now: NOW }); // warm the JIT
  const t0 = process.cpuUsage();
  await readSmcStructureView(env, { now: NOW });
  const u = process.cpuUsage(t0), ms = (u.user + u.system) / 1000;
  console.log(`# smc-structure view: ${ms.toFixed(1)} ms CPU for ${SMC_CHARTS.length} charts x ${SMC_TOOLKIT.analyzeBars} analysed bars (Toolkit; ${SMC_VIEW_BARS} drawn)`);
  assert.ok(ms < 1500, `${ms} ms`);
});

test("SV-5. closed bars only: with a finite now an undated bar is refused; offline (now = Infinity) it is kept", () => {
  const dated = walk(5, 900, NOW);
  const undated = { open: BASE, high: BASE + 1, low: BASE - 1, close: BASE, volume: 1, src: "mt5" };
  const future = walk(1, 900, NOW + 900_000)[0];
  assert.equal(smcBars([...dated, undated, future], { now: NOW }).length, 5);
  assert.equal(smcBars([...dated, undated], { now: Infinity }).length, 6);
  // One pass: volume and source stay with their own bar when an invalid bar sits between.
  const bad = { ...dated[2], high: BASE - 5, low: BASE + 5, volume: 999, src: "tradingview" };
  const b = smcBars([dated[0], dated[1], bad, dated[3], dated[4]], { now: NOW });
  assert.deepEqual(b.map((x) => x.v), [dated[0].volume, dated[1].volume, dated[3].volume, dated[4].volume]);
  assert.ok(b.every((x) => x.src === "mt5"));
  // The view draws the bars it analyses: an undated or forming bar never reaches ohlcv.
  const ch = smcChart([...walk(40, 900, NOW), undated, future], SMC_CHARTS.find((c) => c.tf === "15"), { now: NOW });
  assert.equal(ch.ohlcv.length, 40);
});

test("SV-6. volume sources: the feed's MT5 tick volume (mt5, mt5-feed) counts; the executor's (mt5-exec) and TradingView's do not", () => {
  const bar = (src, v = 10) => ({ o: 1, h: 2, l: 0.5, c: 1.5, t: 1, v, src });
  assert.deepEqual(obVolume([bar("mt5"), bar("mt5-feed")], 0, 1), { volume: 20, reason: null });
  assert.equal(obVolume([bar("mt5"), bar("mt5-exec")], 0, 1).reason, "mixed_source");
  assert.equal(obVolume([bar("tradingview"), bar("mt5")], 0, 1).reason, "mixed_source");
  assert.equal(obVolume([bar("mt5"), bar("mt5", 0)], 0, 1).reason, "no_volume");
});

test("SV-7. chart times are the stored open_time; close time - interval only when it is missing", () => {
  const D = 86_400;
  const bars = walk(30, D, NOW - D * 1000, 9);
  // A short daily bar (opens 2 hours after the previous close): its open is not close - 1 day.
  const short = bars.at(-1);
  short.open_time = new Date(Date.parse(short.close_time) - 22 * 3_600_000).toISOString();
  const noOpen = { ...bars.at(-2) }; delete noOpen.open_time;
  bars[bars.length - 2] = noOpen;
  const ch = smcChart(bars, SMC_CHARTS.find((c) => c.tf === "D"), { now: NOW });
  assert.equal(ch.ohlcv.at(-1).time, Date.parse(short.open_time) / 1000, "the stored open time");
  assert.equal(ch.ohlcv.at(-1).close_time, Date.parse(short.close_time) / 1000, "its own close, not open + 1 day");
  assert.equal(ch.ohlcv.at(-1).close_time - ch.ohlcv.at(-1).time, 22 * 3_600);
  assert.equal(ch.ohlcv.at(-2).time, Date.parse(noOpen.close_time) / 1000 - D, "fallback: close - interval");
});

test("SV-8. 5m (owner 2026-12-02): the feed's 5m series, first in tab order; closed bars only, a bar still open or added after now changes nothing", async () => {
  assert.deepEqual(SMC_CHARTS.map((c) => [c.tf, c.label, c.interval, c.interval_s]), [["5", "5m", "5m", 300], ["15", "15m", "15m", 900], ["60", "1H", "1h", 3_600], ["240", "4H", "4h", 14_400], ["D", "daily", "1D", 86_400]]);
  const m5 = SMC_CHARTS[0];
  const closed = walk(220, 300, NOW - 300_000, 5);
  const later = [1, 2, 3].map((i) => ({ ...walk(1, 300, NOW + i * 300_000, 9)[0], high: BASE + 900, low: BASE - 900 }));
  const readM5 = async (bars) => {
    const kv = kvWith({ "market-data:v2:series:OANDA:XAUUSD|5m": bars });
    const v = await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: kv }, { now: NOW });
    assert.ok(kv.calls.includes("market-data:v2:series:OANDA:XAUUSD|5m"));
    return v.charts["5"];
  };
  const base = await readM5(closed);
  assert.equal(base.bars, 160);
  assert.equal(base.label, "5m");
  assert.equal(base.ohlcv.at(-1).time, (NOW - 300_000) / 1000 - 300);
  assert.deepEqual(await readM5([...closed, ...later]), base, "bars closing after now are never read");
  assert.deepEqual(smcChart(closed, m5, { now: NOW }), base);
});

test("SV-9. P/E/D display bands (owner 2026-12-02): from premiumDiscount's own high, mid and low (the Toolkit's trailing leg over the analysed bars), each 10% of the range wide, from the range's first bar", async () => {
  assert.equal(PED_DISPLAY_HALF, 0.05);
  const series = {};
  for (const c of SMC_CHARTS) series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`] = walk(520, c.interval_s, NOW - c.interval_s * 1000, 11);
  const v = await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: kvWith(series) }, { now: NOW });
  const r2 = (x) => Math.round(x * 100) / 100;
  for (const c of SMC_CHARTS) {
    const b = smcBars(series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`], { now: NOW, maxBars: SMC_TOOLKIT.analyzeBars });
    assert.equal(b.length, 500);
    const pd = premiumDiscount(b, SMC_TOOLKIT);
    const r = v.charts[c.tf].range;
    assert.ok(pd && r, c.label);
    const w = 0.05 * (pd.swing_high - pd.swing_low);
    const want = { premium_band: [pd.swing_high - w, pd.swing_high + w], eq_band: [pd.mid - w, pd.mid + w], discount_band: [pd.swing_low - w, pd.swing_low + w] };
    assert.deepEqual(pedDisplayBands(pd), want, `${c.label}: from premiumDiscount's high, mid and low`);
    for (const k of ["premium_band", "eq_band", "discount_band"]) {
      assert.deepEqual(r[k], want[k].map(r2), `${c.label} ${k}`);
      assert.ok(Math.abs((want[k][1] - want[k][0]) - 0.1 * pd.range) < 1e-9, `${c.label} ${k}: exactly 10% of the range wide`);
    }
    // premiumDiscount's own zones and location are served as they are (the fact reads its location).
    assert.deepEqual([r.location, r.pct_in_range, r.equilibrium, r.premium, r.discount], [pd.location, pd.pct_in_range, pd.equilibrium.map(r2), pd.premium.map(r2), pd.discount.map(r2)]);
    // The bands start on the leg's first bar (the older of the bars that set its high and low), re-based to the drawn
    // bars (b[340..499]); a leg older than them starts at the chart's left edge, marked from_edge.
    assert.equal(pd.start_idx, Math.min(pd.high_idx, pd.low_idx));
    const off = b.length - SMC_VIEW_BARS;
    assert.equal(r.start_time, v.charts[c.tf].ohlcv[Math.max(0, pd.start_idx - off)].time, c.label);
    assert.equal(r.from_edge === true, pd.start_idx < off, c.label);
  }
  // V1's range start (rangeStartIdx, main's): the older of the last known swing high and low, as premiumDiscount finds them.
  const b1 = smcBars(series["market-data:v2:series:OANDA:XAUUSD|15m"], { now: NOW, maxBars: SMC_VIEW_BARS });
  const piv = knownPivots(b1, b1.length - 1, SMC_DEFAULTS.swingK);
  assert.equal(rangeStartIdx(b1), Math.min(piv.filter((p) => p.t === "H").at(-1).i, piv.filter((p) => p.t === "L").at(-1).i));
  assert.equal(pedDisplayBands(null), null);
  assert.equal(pedDisplayBands({ swing_high: 1, swing_low: 1, mid: 1 }), null);
  assert.equal(rangeStartIdx([]), null);
});

test("SV-10. premiumDiscount() is main's: its output on the seed's five charts is byte-equal to main 16d7e8d's (premium-discount-main.json)", async () => {
  const { smcSeriesV1, NOW: SEED_NOW } = await import("./support/nexus-smc-seed.mjs");
  const main = JSON.parse(read("test/fixtures/nexus-smc/premium-discount-main.json"));
  const series = smcSeriesV1();
  assert.deepEqual(Object.keys(main), Object.keys(series));
  for (const [k, candles] of Object.entries(series)) {
    const pd = premiumDiscount(smcBars(candles, { now: SEED_NOW, maxBars: SMC_VIEW_BARS }));
    assert.equal(JSON.stringify(pd), JSON.stringify(main[k]), k);
    assert.ok(!("start_idx" in pd) && !("eq_band" in pd), "no field added to premiumDiscount");
  }
});
