// SM1 (owner 2026-12-04 via the orchestrator: "smc/ict market structure sebagai primary lalu key level versi lama sebagai
// validasi", "Area to watch premium/discount", no SMC/ICT naming in the post): src/structure-map.mjs, the dealing ranges of
// src/market-structure.mjs and the public analysis' structure_map.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { structureMap, validatorsOf, structureType, pdOf, nameRank, whereOf, extremeOf, STRUCTURE_MAP_RULES, STRUCTURE_MAP_VERSION } from "../src/structure-map.mjs";
import { dealingRanges, structureRead, latestStructureEvent, marketStructure } from "../src/market-structure.mjs";
import { publicAnalysis, analysisLeaks, publicEvent } from "../src/public-analysis.mjs";
import { buildStrategy, readStrategyWithCharts } from "../src/strategy-engine.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const M15 = 900_000, T0 = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
/** A long swing (a 120-bar sine) on closed 15m bars, oldest first: enough bars for the Toolkit's 50-bar swing leg. */
function longBars(n = 400) {
  const out = [];
  let p = 100;
  for (let i = 0; i < n; i += 1) {
    const o = p, c = 100 + 10 * Math.sin((i * Math.PI) / 60) + i * 0.01;
    out.push({ open_time: iso(T0 + i * M15), close_time: iso(T0 + (i + 1) * M15), open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c });
    p = c;
  }
  return out;
}
const reading = {
  zones: [
    { members: [
      { price: 3601, label: "1H swing high", kind: "swing", weight: 1.5 },
      { price: 3602, label: "daily Camarilla H4", kind: "camarilla", weight: 2.5 },
      { price: 3603, label: "1H bearish order block top", kind: "order block", weight: 1.5 },
      { price: 3600.5, label: "15m open bearish FVG target", kind: "fvg", weight: 1 },
      { price: 3604, label: "round 3600", kind: "round", weight: 1 },
      { price: 3605, label: "1H swing high", kind: "swing", weight: 1.5 }
    ] },
    { members: [{ price: 3550, label: "4H pivot S1", kind: "pivot", weight: 2 }, { price: 3700, label: "weekly Camarilla H5", kind: "camarilla", weight: 3 }] }
  ]
};
const ZA = { low: 3600, high: 3606, tf: "1H", side: "supply", basis: "ob", strength: "medium", ds: { freshness: "fresh", strength: "medium" }, role: "resistance" };

test("SM1-1 the owner's names, no SMC/ICT words; a zone's premium/discount against its chart's equilibrium", () => {
  assert.deepEqual(structureType("ob", "demand"), { type: "Order Block", name: "Demand Order Block" });
  assert.deepEqual(structureType("breaker", "supply"), { type: "Breaker", name: "Supply Breaker" });
  assert.deepEqual(structureType("fvg", "demand"), { type: "Fair Value Gap", name: "Demand Fair Value Gap" });
  assert.deepEqual(structureType("sd_confirmed", "supply"), { type: "Supply/Demand", name: "Supply Zone" });
  assert.equal(structureType("ob", null), null);
  assert.equal(structureType("whatever", "demand"), null);
  const r = { mid: 100 };
  assert.equal(pdOf({ low: 101, high: 102 }, r), "premium");
  assert.equal(pdOf({ low: 98, high: 99 }, r), "discount");
  assert.equal(pdOf({ low: 99, high: 101 }, r), "equilibrium", "a zone across the equilibrium");
  assert.equal(pdOf({ low: 100, high: 101 }, r), "equilibrium", "touching it");
  assert.equal(pdOf({ low: 101, high: 102 }, null), null, "no range: unknown");
  assert.deepEqual(["weekly Camarilla L5", "previous day high", "4H pivot", "1H swing high", "15m PA", "round number"].map(nameRank), [5, 4, 3, 2, 1, 0]);
});

test("SM1-2 validators: the old key levels on the zone, names only, deduplicated, the higher timeframe first, at most 4", () => {
  const liquidity = [{ low: 3605.5, high: 3605.8, kind: "EQH", tf: "1H" }, { low: 3606.2, high: 3606.2, kind: "PDH", tf: "1D" }, { low: 3650, high: 3650, kind: "PWH", tf: "1W" }];
  const v = validatorsOf(ZA, { reading, liquidity, tol: 0.5 });
  // The order block and FVG of the old reading are the structure itself: never validators. The 4H pivot and the weekly
  // Camarilla are off the zone; the PWH too. Daily first (Camarilla, then the previous day high), then 1H, the heavier first
  // (a liquidity pool weighs 2, the 1H swing 1.5).
  assert.deepEqual(v, ["daily Camarilla H4", "previous day high", "1H EQH", "1H swing high"]);
  assert.equal(v.length, STRUCTURE_MAP_RULES.max_validators);
  for (const n of v) assert.doesNotMatch(n, /\d{3,}|order block|FVG|smc|ict/i);
  // The tolerance: the PDH 0.2 beyond the band only with a tolerance of 0.2 or more.
  assert.ok(!validatorsOf(ZA, { liquidity, tol: 0 }).includes("previous day high"));
  assert.ok(validatorsOf(ZA, { liquidity, tol: 0.2 }).includes("previous day high"));
  // A round number is "round number", never its price.
  assert.ok(validatorsOf(ZA, { reading, tol: 0, max: 10 }).includes("round number"));
  assert.deepEqual(validatorsOf({ ...ZA, low: 4000, high: 4001 }, { reading, liquidity, tol: 0.5 }), []);
  assert.deepEqual(validatorsOf(ZA, { reading: { zones: [{ members: [{ price: 3601, label: "1H SMC OB", kind: "smc ob", weight: 9 }] }] } }), [], "no SMC/ICT naming");
});

test("SM1-3 where: inside, passed (crossed or left within the last 20 closed bars), else above or below; the high/low a level stands for", () => {
  const z = { low: 100, high: 102 };
  const b = (closes) => closes.map((close) => ({ close }));
  assert.deepEqual(whereOf(z, 101, b([90, 91])), { where: "inside" });
  assert.deepEqual(whereOf(z, 110, b([95, 99, 101, 105, 108])), { where: "passed", passed: { dir: "up", bars_ago: 2 } }, "the last close not above the zone, 2 bars ago");
  assert.deepEqual(whereOf(z, 95, b([108, 103, 99, 97])), { where: "passed", passed: { dir: "down", bars_ago: 2 } });
  assert.deepEqual(whereOf(z, 110, b([105, 106])), { where: "below" }, "price above it all along: the zone is ahead below");
  assert.deepEqual(whereOf(z, 95, b([90, 91])), { where: "above" });
  assert.deepEqual(whereOf(z, 110, b([101, ...Array(20).fill(108)])), { where: "below" }, "crossed more than 20 bars ago: ahead again");
  assert.deepEqual(whereOf(z, 110, b([101, ...Array(19).fill(108)])), { where: "passed", passed: { dir: "up", bars_ago: 19 } });
  assert.deepEqual(whereOf(z, 110, b([108, 101])), { where: "passed", passed: { dir: "up", bars_ago: 0 } }, "the last closed bar: 0");
  assert.equal(whereOf(z, null, []), null);
  assert.equal(STRUCTURE_MAP_RULES.passed_bars, 20);
  assert.equal(extremeOf({ kind: "EQH" }), "high");
  assert.equal(extremeOf({ kind: "previous", label: "previous day low" }), "low");
  assert.equal(extremeOf({ kind: "swing", label: "1H swing high" }), "high");
  assert.equal(extremeOf({ kind: "camarilla", label: "daily Camarilla H4" }), null);
});

test("SM1-4 publicAnalysis: structure_map only when given, leak-free; without it the analysis is byte-identical", () => {
  const kl = { price: 3580, atr_h1: 20, candidates: [], patterns: [] };
  const now = Date.parse("2026-12-04T10:00:00Z");
  const before = publicAnalysis(kl, { now });
  assert.equal(JSON.stringify(publicAnalysis(kl, { now, structureMap: null })), JSON.stringify(before));
  assert.equal(JSON.stringify(publicAnalysis(kl, { now, structureMap: { zones: "x" } })), JSON.stringify(before));
  const m = { version: STRUCTURE_MAP_VERSION, zones: [], zones_by_chart: { D1: [], H4: [], H1: [], "15m": [] }, range: {}, levels_to_watch: [] };
  const out = publicAnalysis(kl, { now, structureMap: m });
  assert.deepEqual(out.structure_map, m);
  assert.deepEqual(Object.keys(out).slice(0, -1), Object.keys(before));
  assert.deepEqual(analysisLeaks(out), []);
  assert.equal(structureMap({ set: null, reading, price: 3580 }), null, "no set (KEY_LEVEL_SET all): no map");
  assert.equal(structureMap({ set: { zones: [] }, reading, price: null }), null, "no price: no map");
});

test("SM1-5 dealing ranges: the Toolkit's swing leg of closed bars, the same pass as the event; MS2's structure unchanged", () => {
  const b = longBars();
  const r = dealingRanges({ m15Bars: b });
  assert.deepEqual(Object.keys(r), ["d1", "h4", "h1", "m15"]);
  assert.equal(r.d1, null, "no bars: no range");
  assert.deepEqual(Object.keys(r.m15), ["high", "low", "mid", "location", "last_bos"]);
  assert.ok(r.m15.high > r.m15.mid && r.m15.mid > r.m15.low && Math.abs(r.m15.mid - (r.m15.high + r.m15.low) / 2) < 1e-9);
  assert.ok(["premium", "equilibrium", "discount"].includes(r.m15.location));
  assert.deepEqual(structureRead(b).event, latestStructureEvent(b));
  assert.equal(dealingRanges({ m15Bars: b.slice(0, 60) }).m15, null, "60 bars: too few for the 50-bar swing leg");
  // Closed bars only.
  assert.deepEqual(dealingRanges({ m15Bars: b, now: Date.parse(b.at(-1).close_time) - 1 }).m15, dealingRanges({ m15Bars: b.slice(0, -1) }).m15);
  // MS2's structure carries no range (its shape as before).
  const st = marketStructure({ d1Bars: b, h4Bars: b, h1Bars: b, m15Bars: b, events: true });
  for (const v of Object.values(st)) assert.ok(!("range" in (v ?? {})));
});

test("SM1-6 the real capture: every chart's zones (where, pd, validators), the range, levels to watch; the strategy unchanged", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const bars = { d1: slim.d1Bars, h4: slim.h4Bars, h1: slim.h1Bars, m15: slim.m15Bars };
  const R = STRUCTURE_MAP_RULES;
  for (const mode of ["record", "smc_ict", "smc_ict_confluence", "all"]) {
    const sink = {};
    const withSink = buildStrategy({ ...slim, sink, modes: { keyLevelSet: mode } });
    const plain = buildStrategy({ ...slim, modes: { keyLevelSet: mode } });
    assert.equal(JSON.stringify(withSink), JSON.stringify(plain), `${mode}: the strategy as before`);
    assert.ok(Array.isArray(sink.allReading?.zones), mode);
    if (mode === "all") { assert.equal(sink.set, null); continue; }
    const price = plain.price;
    const m = structureMap({ set: sink.set, reading: sink.allReading, bars, ranges: dealingRanges({ d1Bars: bars.d1, h4Bars: bars.h4, h1Bars: bars.h1, m15Bars: bars.m15, now: slim.now }), price, atrH1: plain.atr_h1, now: slim.now });
    assert.equal(m.version, STRUCTURE_MAP_VERSION);
    assert.deepEqual(Object.keys(m), ["version", "zones", "zones_by_chart", "range", "levels_to_watch"]);
    assert.deepEqual(Object.keys(m.zones_by_chart), ["D1", "H4", "H1", "15m"]);
    const wheres = new Set();
    for (const [chart, list] of Object.entries(m.zones_by_chart)) {
      for (const w of ["above", "below"]) assert.ok(list.filter((z) => z.where === w).length <= R.ahead_per_side, `${chart} ${w}`);
      assert.ok(list.filter((z) => z.where === "passed").length <= R.passed_per_chart, chart);
      const d = list.map((z) => (price < z.low ? z.low - price : price > z.high ? price - z.high : 0));
      assert.deepEqual(d, [...d].sort((x, y) => x - y), `${chart}: nearest first`);
      for (const z of list) {
        wheres.add(z.where);
        assert.equal(z.chart, chart);
        assert.ok(["Order Block", "Breaker", "Fair Value Gap", "Supply/Demand"].includes(z.type) && z.name.startsWith(`${chart} `));
        assert.ok(z.validators.length <= R.max_validators);
        if (z.where === "passed") assert.ok(["up", "down"].includes(z.passed.dir) && z.passed.bars_ago >= 0 && z.passed.bars_ago < R.passed_bars);
        else assert.ok(!("passed" in z));
        if (z.where === "above") assert.ok(z.low > price);
        if (z.where === "below") assert.ok(z.high < price);
      }
    }
    assert.ok(wheres.has("above") && wheres.has("passed"), "the capture has zones ahead and passed");
    assert.equal(m.zones.length, Object.values(m.zones_by_chart).flat().length);
    assert.ok(m.zones.some((z) => z.validators.length === 0), "zones without validators stay listed");
    assert.ok(m.zones.some((z) => z.validators.length > 0));
    for (const r of Object.values(m.range)) assert.deepEqual(Object.keys(r), ["pd_of_price", "high", "low", "eq", "high_kind", "low_kind"]);
    // Levels to watch: the owner's families, untaken, inside no listed zone, the nearest 3 a side.
    assert.ok(m.levels_to_watch.length > 0);
    for (const side of ["above", "below"]) assert.ok(m.levels_to_watch.filter((l) => l.side === side).length <= R.levels_per_side);
    for (const l of m.levels_to_watch) {
      assert.deepEqual(Object.keys(l), ["name", "price", "side"]);
      assert.equal(l.side, l.price > price ? "above" : "below");
      if (/\bhighs?\b|EQH/.test(l.name)) assert.equal(l.side, "above", l.name);
      if (/\blows?\b|EQL/.test(l.name)) assert.equal(l.side, "below", l.name);
      assert.ok(!m.zones.some((z) => l.price >= z.low - 0.1 * plain.atr_h1 && l.price <= z.high + 0.1 * plain.atr_h1), l.name);
      assert.doesNotMatch(l.name, /trendline|KWW|cone|Supertrend|\d{3,}/, l.name);
    }
    assert.doesNotMatch(JSON.stringify(m), /smc|ict/i);
    assert.deepEqual(analysisLeaks(publicAnalysis(plain.key_levels, { structureMap: m, now: slim.now })), []);
  }
});

test("SM1-6b the range: the dealing range's extremes and equilibrium, two decimals; zones' pd against it", () => {
  const b = longBars();
  const ranges = dealingRanges({ m15Bars: b });
  const m = structureMap({ set: { zones: [], liquidity_targets: [] }, reading, bars: { m15: b }, ranges, price: b.at(-1).close, atrH1: 1 });
  const r = ranges.m15;
  const kinds = r.last_bos === "up" ? ["weak", "strong"] : r.last_bos === "down" ? ["strong", "weak"] : [null, null];
  assert.deepEqual(m.range["15m"], { pd_of_price: r.location, high: Math.round(r.high * 100) / 100, low: Math.round(r.low * 100) / 100, eq: Math.round(r.mid * 100) / 100, high_kind: kinds[0], low_kind: kinds[1] });
  assert.deepEqual(m.range.D1, { pd_of_price: null, high: null, low: null, eq: null, high_kind: null, low_kind: null });
  for (const z of m.zones_by_chart["15m"]) assert.equal(z.pd, pdOf(z, r));
});

test("SM1-7 wiring: readStrategyWithCharts returns structure_map (null without a set), analysis() passes it; display only", async () => {
  const kv = { get: async () => null, put: async () => {}, list: async () => ({ keys: [] }) };
  const both = await readStrategyWithCharts({ SIGNAL_CACHE: kv }, { now: Date.parse("2026-11-25T10:05:00Z") });
  assert.ok("structure_map" in both);
  assert.match(read("src/index.ts"), /structureMap: \(read as any\)\?\.structure_map \?\? null \}\) as unknown as JsonObject;/);
  // No decision, plan, guardrail or Omega code reads it.
  for (const f of ["decision-engine.mjs", "omega-engine.mjs", "ea-signal.mjs", "position-manager.mjs", "key-level-set.mjs", "key-level-confluence.mjs"]) assert.doesNotMatch(read(`src/${f}`), /structure-map|structureMap|dealingRanges/, f);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["c4460dcd", "88a589e8"]);
});

test("SM2-1 the range's strong and weak extremes follow the last BOS; the event's pivot_time is the broken pivot's bar", () => {
  const b = longBars();
  const r = dealingRanges({ m15Bars: b }).m15;
  // The sine's last swing break is up (BOS up, MS2's event): the low that caused it is strong, the high weak.
  assert.equal(r.last_bos, "up");
  const m = structureMap({ set: { zones: [], liquidity_targets: [] }, bars: { m15: b }, ranges: { m15: r }, price: b.at(-1).close, atrH1: 1 });
  assert.equal(m.range["15m"].high_kind, "weak");
  assert.equal(m.range["15m"].low_kind, "strong");
  const down = structureMap({ set: { zones: [] }, ranges: { m15: { ...r, last_bos: "down" } }, price: 100 }).range["15m"];
  assert.deepEqual([down.high_kind, down.low_kind], ["strong", "weak"]);
  const none = structureMap({ set: { zones: [] }, ranges: { m15: { ...r, last_bos: null } }, price: 100 }).range["15m"];
  assert.deepEqual([none.high_kind, none.low_kind], [null, null]);
  // pivot_time: an ISO close time of a bar at or before the break, inside the series.
  const e = structureRead(b).event;
  assert.match(e.pivot_time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(b.some((x) => x.close_time === e.pivot_time));
  const breakAt = Date.parse(b.at(-1 - e.bars_ago).close_time);
  assert.ok(Date.parse(e.pivot_time) < breakAt, "the pivot comes before the break");
  // publicEvent keeps it (ISO), drops anything else.
  assert.equal(publicEvent({ ...e }).pivot_time, e.pivot_time);
  assert.equal("pivot_time" in publicEvent({ ...e, pivot_time: "soon" }), false);
  assert.deepEqual(analysisLeaks(publicAnalysis({ price: 100 }, { structure: { m15: { label: null, trend: null, event: e } }, structureMap: m })), []);
});
