// SM1 (owner 2026-12-04 via the orchestrator: "smc/ict market structure sebagai primary lalu key level versi lama sebagai
// validasi", "Area to watch premium/discount", no SMC/ICT naming in the post): src/structure-map.mjs, the dealing ranges of
// src/market-structure.mjs and the public analysis' structure_map.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { structureMap, validatorsOf, structureType, pdOf, nameRank, STRUCTURE_MAP_RULES, STRUCTURE_MAP_VERSION } from "../src/structure-map.mjs";
import { dealingRanges, structureRead, latestStructureEvent, marketStructure } from "../src/market-structure.mjs";
import { publicAnalysis, analysisLeaks } from "../src/public-analysis.mjs";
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

test("SM1-3 structureMap: the structure zone's own band, validated (none: not listed), per chart, premium/discount, ranges price-free", () => {
  const set = { zones: [
    ZA,
    { low: 3540, high: 3545, tf: "4H", side: "demand", basis: "breaker", ds: { freshness: "tested", strength: "strong" }, role: "support" },
    { low: 3548, high: 3552, tf: "15m", side: "demand", basis: "fvg", ds: { freshness: "worn", strength: "weak" }, role: "support" },
    { low: 3700, high: 3702, tf: "1D", side: "supply", basis: "sd_confirmed", ds: { freshness: "fresh", strength: "strong" }, role: "resistance" }
  ], liquidity_targets: [] };
  const ranges = { d1: { high: 3800, low: 3400, mid: 3600, location: "discount" }, h4: { high: 3620, low: 3500, mid: 3560, location: "equilibrium" }, h1: { high: 3610, low: 3560, mid: 3585, location: "premium" }, m15: null };
  const m = structureMap({ set, reading, ranges, atrH1: 20 });
  assert.equal(m.version, STRUCTURE_MAP_VERSION);
  assert.deepEqual(Object.keys(m), ["version", "zones", "zones_by_chart", "range"]);
  // The 4H breaker meets nothing of the old reading (the 4H pivot at 3550 is 5 off, beyond 0.1 x 20): not listed.
  assert.deepEqual(m.zones.map((z) => z.name), ["D1 Supply Zone", "H1 Supply Order Block", "15m Demand Fair Value Gap"]);
  const h1 = m.zones[1];
  assert.deepEqual(h1, { chart: "H1", type: "Order Block", name: "H1 Supply Order Block", side: "supply", low: 3600, high: 3606, strength: "medium", freshness: "fresh", pd: "premium",
    validators: ["daily Camarilla H4", "1H swing high", "round number"] });
  assert.equal(m.zones[0].pd, "premium");
  assert.deepEqual(m.zones[0].validators, ["weekly Camarilla H5"]);
  assert.equal(m.zones[2].pd, null, "no 15m range: unknown");
  assert.deepEqual(m.zones[2].validators, ["4H pivot S1"]);
  assert.deepEqual(Object.keys(m.zones_by_chart), ["D1", "H4", "H1", "15m"]);
  assert.deepEqual(m.zones_by_chart.H4, []);
  assert.deepEqual(m.zones_by_chart.H1, [h1]);
  assert.deepEqual(m.range, { D1: { pd_of_price: "discount" }, H4: { pd_of_price: "equilibrium" }, H1: { pd_of_price: "premium" }, "15m": { pd_of_price: null } });
  assert.doesNotMatch(JSON.stringify(m), /smc|ict|3800|3400|3620|3560|3585/i, "no SMC/ICT naming, no range price");
  assert.equal(structureMap({ set: null, reading, ranges }), null, "no set (KEY_LEVEL_SET all): no map");
  assert.deepEqual(structureMap({ set: { zones: [] } }).zones, []);
});

test("SM1-4 publicAnalysis: structure_map only when given, leak-free; without it the analysis is byte-identical", () => {
  const kl = { price: 3580, atr_h1: 20, candidates: [], patterns: [] };
  const now = Date.parse("2026-12-04T10:00:00Z");
  const before = publicAnalysis(kl, { now });
  assert.equal(JSON.stringify(publicAnalysis(kl, { now, structureMap: null })), JSON.stringify(before));
  assert.equal(JSON.stringify(publicAnalysis(kl, { now, structureMap: { zones: "x" } })), JSON.stringify(before));
  const m = structureMap({ set: { zones: [ZA], liquidity_targets: [] }, reading, ranges: { h1: { mid: 3585, location: "premium" } }, atrH1: 20 });
  const out = publicAnalysis(kl, { now, structureMap: m });
  assert.deepEqual(out.structure_map, m);
  assert.deepEqual(Object.keys(out).slice(0, -1), Object.keys(before));
  assert.deepEqual(analysisLeaks(out), []);
});

test("SM1-5 dealing ranges: the Toolkit's swing leg of closed bars, the same pass as the event; MS2's structure unchanged", () => {
  const b = longBars();
  const r = dealingRanges({ m15Bars: b });
  assert.deepEqual(Object.keys(r), ["d1", "h4", "h1", "m15"]);
  assert.equal(r.d1, null, "no bars: no range");
  assert.deepEqual(Object.keys(r.m15), ["high", "low", "mid", "location"]);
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

test("SM1-6 the real capture: the sink sees the full reading and the set under record, smc_ict and smc_ict_confluence; the strategy unchanged", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  for (const mode of ["record", "smc_ict", "smc_ict_confluence", "all"]) {
    const sink = {};
    const withSink = buildStrategy({ ...slim, sink, modes: { keyLevelSet: mode } });
    const plain = buildStrategy({ ...slim, modes: { keyLevelSet: mode } });
    assert.equal(JSON.stringify(withSink), JSON.stringify(plain), `${mode}: the strategy as before`);
    assert.ok(Array.isArray(sink.allReading?.zones), mode);
    if (mode === "all") { assert.equal(sink.set, null); continue; }
    assert.ok(Array.isArray(sink.set?.zones));
    const m = structureMap({ set: sink.set, reading: sink.allReading, ranges: dealingRanges({ d1Bars: slim.d1Bars, h4Bars: slim.h4Bars, h1Bars: slim.h1Bars, m15Bars: slim.m15Bars, now: slim.now }), atrH1: plain.atr_h1 });
    assert.ok(m.zones.length > 0, `${mode}: the capture's zones are validated`);
    // The zone's own band (the set's), never the confluence's intersection.
    for (const z of m.zones) assert.ok(sink.set.zones.some((s) => Math.round(s.low * 100) / 100 === z.low && Math.round(s.high * 100) / 100 === z.high));
    for (const z of m.zones) assert.ok(z.validators.length >= 1 && z.validators.length <= 4);
    assert.doesNotMatch(JSON.stringify(m), /smc|ict/i);
    assert.deepEqual(analysisLeaks(publicAnalysis(plain.key_levels, { structureMap: m, now: slim.now })), []);
  }
});

test("SM1-7 wiring: readStrategyWithCharts returns structure_map (null without a set), analysis() passes it; display only", async () => {
  const kv = { get: async () => null, put: async () => {}, list: async () => ({ keys: [] }) };
  const both = await readStrategyWithCharts({ SIGNAL_CACHE: kv }, { now: Date.parse("2026-11-25T10:05:00Z") });
  assert.ok("structure_map" in both);
  assert.match(read("src/index.ts"), /structureMap: \(read as any\)\?\.structure_map \?\? null \}\) as unknown as JsonObject;/);
  // No decision, plan, guardrail or Omega code reads it.
  for (const f of ["decision-engine.mjs", "omega-engine.mjs", "ea-signal.mjs", "position-manager.mjs", "key-level-set.mjs", "key-level-confluence.mjs"]) assert.doesNotMatch(read(`src/${f}`), /structure-map|structureMap|dealingRanges/, f);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["21cd5981", "88a589e8"]);
});
