// xauusd#780 PR-SMC1: the deterministic SMC structure module (src/smc-structure.mjs). Pure, no network, no KV/D1.
import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeSmc, smcBars, structureEvents, equalPools, premiumDiscount, orderBlocks, fairValueGaps, wickSweep, obVolume,
  smcReading, smcToProjectionCandidates, smcStructureMode, knownPivots, SMC_DEFAULTS, SMC_VIEW_BARS, SMC_STRUCTURE_VERSION
} from "../src/smc-structure.mjs";
import { zigzag } from "../src/chart-patterns.mjs";

const T0 = Date.parse("2026-11-30T00:00:00Z"), M15 = 15 * 60_000, BASE = 2600;
const candle = (i, o, h, l, c, extra = {}) => ({ time: (T0 + i * M15) / 1000, close_time: new Date(T0 + (i + 1) * M15).toISOString(), open: BASE + o, high: BASE + h, low: BASE + l, close: BASE + c, volume: 100 + i, src: "mt5", ...extra });
/** A price path through `points` (offsets from BASE), `steps` bars per leg, each bar a body with 0.05 wicks. */
function path(points, steps = 4) {
  const closes = [points[0]];
  for (let i = 1; i < points.length; i += 1) for (let s = 1; s <= steps; s += 1) closes.push(points[i - 1] + ((points[i] - points[i - 1]) * s) / steps);
  return closes.map((c, i) => { const o = i ? closes[i - 1] : c; return candle(i, o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c); });
}
/** A seeded random walk (deterministic). */
function walk(n, seed = 7) {
  let s = seed, p = 0;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: n }, (_, i) => { const o = p; p += (rnd() - 0.5) * 4; const h = Math.max(o, p) + rnd() * 1.5, l = Math.min(o, p) - rnd() * 1.5; return candle(i, o, h, l, p); });
}
const kinds = (events) => events.map((e) => `${e.kind}${e.direction > 0 ? "+1" : "-1"}`);

test("SMC-1. the switch defaults off; the internal tier is chart-patterns' zigzag (k = 2) over the known bars", () => {
  assert.deepEqual([undefined, "", "bogus", "RECORD", "on", " off "].map((v) => smcStructureMode({ SMC_STRUCTURE_MODE: v })), ["off", "off", "off", "record", "on", "off"]);
  assert.equal(SMC_VIEW_BARS, 160);
  assert.deepEqual([SMC_DEFAULTS.internalK, SMC_DEFAULTS.swingK, SMC_DEFAULTS.eqTolAtr, SMC_DEFAULTS.pedBand, SMC_DEFAULTS.sweepWickRatio], [2, 5, 0.12, 0.05, 0.35]);
  const b = smcBars(walk(80), { maxBars: Infinity });
  // The pivots known at bar t are the zigzag of bars 0..t, confirmed by k bars, never the provisional extreme.
  const t = 60;
  assert.deepEqual(knownPivots(b, t, 2), zigzag(b.slice(0, t + 1), 2).filter((p) => !p.prov && p.i + 2 <= t));
  assert.ok(knownPivots(b, t, 2).every((p) => p.i + 2 <= t));
});

test("SMC-2. BOS in the trend's direction, CHoCH against it, CHoCH+ after a failed continuation (both directions)", () => {
  // Up: BOS over 10, then a lower high (13 < 15) and a close under the last higher low (8): CHoCH+ down.
  assert.deepEqual(kinds(structureEvents(smcBars(path([0, 10, 5, 15, 8, 13, 4]), { maxBars: Infinity }), { k: 2, tier: "internal" }).events), ["BOS+1", "CHoCH+-1"]);
  // Up with higher highs (15, 18, 20), then a close under the last higher low (12): a plain CHoCH down.
  assert.deepEqual(kinds(structureEvents(smcBars(path([0, 10, 5, 15, 8, 18, 12, 20, 3]), { maxBars: Infinity }), { k: 2, tier: "internal" }).events), ["BOS+1", "BOS+1", "BOS+1", "CHoCH-1"]);
  // Down: BOS under 10, a higher low (7 > 5), then a close over the last lower high (12): CHoCH+ up.
  const down = structureEvents(smcBars(path([20, 10, 15, 5, 12, 7, 18]), { maxBars: Infinity }), { k: 2, tier: "internal" });
  assert.deepEqual(kinds(down.events), ["BOS-1", "CHoCH++1"]);
  assert.equal(down.trend, "up");
  // Each event carries its pivot and break, the break always after the pivot, on a close beyond the pivot's price.
  const b = smcBars(path([0, 10, 5, 15, 8, 13, 4]), { maxBars: Infinity });
  for (const e of structureEvents(b, { k: 2, tier: "internal" }).events) {
    assert.ok(e.break_idx > e.pivot_idx);
    assert.ok(e.direction > 0 ? b[e.break_idx].c > e.price : b[e.break_idx].c < e.price);
    assert.deepEqual(Object.keys(e), ["tier", "kind", "direction", "price", "pivot_idx", "pivot_time", "break_idx", "break_time"]);
  }
});

test("SMC-3. deterministic, and no lookahead: an event found on bars 0..m is the same on the whole series, and a later bar never changes it", () => {
  const all = walk(160);
  const full = analyzeSmc(all, { timeframe: "15" });
  assert.equal(full.schema, SMC_STRUCTURE_VERSION);
  assert.deepEqual(analyzeSmc(all, { timeframe: "15" }), full, "the same bars, the same answer");
  assert.ok(full.structure.length >= 6, `a random walk breaks structure (${full.structure.length})`);
  for (const m of [60, 90, 120, 150]) {
    const prefix = analyzeSmc(all.slice(0, m), { timeframe: "15" });
    const strip = (es) => es.map(({ pivot_time, break_time, ...e }) => e);
    assert.deepEqual(strip(prefix.structure), strip(full.structure.filter((e) => e.break_idx < m)), `bars 0..${m - 1}`);
  }
  // A future bar (an extreme spike) never changes an earlier event.
  const spiked = [...all.slice(0, 120), candle(120, 0, 500, -500, 0)];
  assert.deepEqual(analyzeSmc(spiked).structure.filter((e) => e.break_idx < 120), analyzeSmc(all.slice(0, 120)).structure);
  // Closed bars only: a bar closing after `now` is not read.
  const now = Date.parse(all[99].close_time);
  assert.equal(analyzeSmc(all, { now }).bars, 100);
});

test("SMC-4. EQH/EQL: two pivots within 0.12 ATR, 3+ bars apart; intact, swept (a wick and a close back, with its sweep) or broken", () => {
  // Two highs at 10 and 10.04 (ATR about 2.5 on this path): an EQH pool, intact while nothing reaches it.
  const base = path([0, 10, 4, 10.04, 3], 5);
  const pools = equalPools(smcBars(base, { maxBars: Infinity }));
  const eqh = pools.find((p) => p.kind === "EQH");
  assert.ok(eqh, JSON.stringify(pools));
  assert.equal(eqh.status, "intact");
  assert.equal(eqh.touches, 2);
  assert.ok(eqh.last_idx - eqh.first_idx >= 3);
  assert.ok(Math.abs(eqh.price_high - eqh.price_low) <= 0.12 * 3);
  assert.match(eqh.source_id, /^eqh:\d+$/);
  // A bar that wicks over the pool's high and closes back under it, with a long upper wick: swept, the sweep recorded.
  const n = base.length;
  const swept = [...base, candle(n, 3, 3.5, 2.5, 3.2), candle(n + 1, 3.2, 10.6, 3.0, 4.0)];
  const sp = equalPools(smcBars(swept, { maxBars: Infinity })).find((p) => p.kind === "EQH");
  assert.equal(sp.status, "swept");
  assert.equal(sp.sweep.direction, -1);
  // A close over it: broken.
  const broken = [...base, candle(n, 3, 3.5, 2.5, 3.2), candle(n + 1, 3.2, 11.2, 3.0, 11)];
  assert.equal(equalPools(smcBars(broken, { maxBars: Infinity })).find((p) => p.kind === "EQH").status, "broken");
  // Pivots too far apart in price (more than 0.12 ATR): no pool.
  assert.equal(equalPools(smcBars(path([0, 10, 4, 12, 3], 5), { maxBars: Infinity })).filter((p) => p.kind === "EQH").length, 0);
});

test("SMC-5. premium / equilibrium / discount: the middle 5% of the trailing swing range, 5% extremes", () => {
  const b = smcBars(path([0, 20, 2, 18, 4, 12, 9, 11, 10], 6), { maxBars: Infinity });
  const r = premiumDiscount(b);
  assert.ok(r && r.range > 0);
  assert.equal(r.mid, (r.swing_high + r.swing_low) / 2);
  assert.deepEqual(r.equilibrium, [r.mid - 0.025 * r.range, r.mid + 0.025 * r.range]);
  assert.deepEqual(r.premium_extreme, [r.swing_high - 0.05 * r.range, r.swing_high]);
  assert.deepEqual(r.discount_extreme, [r.swing_low, r.swing_low + 0.05 * r.range]);
  const pct = (b.at(-1).c - r.swing_low) / r.range;
  assert.equal(r.pct_in_range, Math.round(pct * 1e4) / 1e4);
  assert.equal(r.location, pct > 0.525 ? "premium" : pct < 0.475 ? "discount" : "equilibrium");
  // Too few bars for the swing tier: none.
  assert.equal(premiumDiscount(smcBars(path([0, 5, 2], 2), { maxBars: Infinity })), null);
});

test("SMC-6. order blocks: the last opposite candle before the break, mitigation, the breaker flip, dropped when closed back; retention 4 + 3", () => {
  // Bars: a down candle (the origin) at 3, then an impulse up breaking the pivot high at 1.
  const bars = [candle(0, 5, 5.5, 4.5, 5), candle(1, 5, 8, 4.8, 7.5), candle(2, 7.5, 7.6, 6, 6.2), candle(3, 6.2, 6.4, 5.6, 5.8), candle(4, 5.8, 8.6, 5.7, 8.5), candle(5, 8.5, 9, 8.2, 8.8)];
  const ev = [{ tier: "internal", kind: "BOS", direction: 1, price: BASE + 8, pivot_idx: 1, break_idx: 4 }];
  let ob = orderBlocks(smcBars(bars, { maxBars: Infinity }), ev).active[0];
  assert.deepEqual([ob.side, ob.state, ob.origin_idx, ob.bottom, ob.top], ["demand", "active", 3, BASE + 5.6, BASE + 6.4]);
  assert.equal(ob.mitigation_pct, 0);
  // Price dips half into the box: mitigation 0.5.
  ob = orderBlocks(smcBars([...bars, candle(6, 8.8, 8.9, 6.0, 7)], { maxBars: Infinity }), ev).active[0];
  assert.equal(ob.mitigation_pct, 0.5);
  // A close under the box: a supply breaker.
  const brk = orderBlocks(smcBars([...bars, candle(6, 8.8, 8.9, 5.0, 5.2)], { maxBars: Infinity }), ev);
  assert.deepEqual([brk.active.length, brk.breakers[0].side, brk.breakers[0].kind, brk.breakers[0].breaker_idx], [0, "supply_breaker", "breaker", 6]);
  // The breaker closed back over the box's top: dropped.
  assert.equal(orderBlocks(smcBars([...bars, candle(6, 8.8, 8.9, 5.0, 5.2), candle(7, 5.2, 7, 5.1, 6.9)], { maxBars: Infinity }), ev).breakers.length, 0);
  // Retention: 6 untouched demand OBs keep the newest 4; 5 supply breakers keep the newest 3.
  const many = [], evs = [];
  for (let k = 0; k < 6; k += 1) {
    const i = many.length, base = 10 + 10 * k;
    many.push(candle(i, base + 1, base + 1.2, base - 0.2, base), candle(i + 1, base, base + 3, base - 0.1, base + 2.8));
    evs.push({ tier: "internal", kind: "BOS", direction: 1, price: BASE + base + 1.5, pivot_idx: i, break_idx: i + 1 });
  }
  many.push(candle(many.length, 70, 71, 69.5, 70.5));
  const kept = orderBlocks(smcBars(many, { maxBars: Infinity }), evs);
  assert.deepEqual(kept.active.map((x) => x.origin_idx), [10, 8, 6, 4]);
});

test("SMC-7. volume share (MT5 tick volume only): over the active OBs of the same side; null with a reason on volume 0 or a mixed source", () => {
  const two = (vol, src) => {
    const bars = [];
    for (let k = 0; k < 2; k += 1) {
      const i = bars.length, base = 10 + 10 * k;
      bars.push(candle(i, base + 1, base + 1.2, base - 0.2, base, { volume: vol[k][0], src: src[k] }), candle(i + 1, base, base + 3, base - 0.1, base + 2.8, { volume: vol[k][1], src: src[k] }));
    }
    bars.push(candle(bars.length, 30, 31, 29.5, 30.5));
    const evs = [0, 2].map((i) => ({ tier: "internal", kind: "BOS", direction: 1, price: 0, pivot_idx: i, break_idx: i + 1 }));
    return orderBlocks(smcBars(bars, { maxBars: Infinity }), evs).active.sort((a, b) => a.origin_idx - b.origin_idx);
  };
  const ok = two([[100, 200], [300, 600]], ["mt5", "mt5"]);
  assert.deepEqual(ok.map((x) => [x.activity_volume, x.volume_share, x.volume_reason]), [[300, 0.25, null], [900, 0.75, null]]);
  const zero = two([[100, 0], [300, 600]], ["mt5", "mt5"]);
  assert.deepEqual(zero.map((x) => [x.volume_share, x.volume_reason]), [[null, "no_volume"], [null, "no_volume"]], "a 0 volume never makes a share");
  const mixed = two([[100, 200], [300, 600]], ["tradingview", "mt5"]);
  assert.deepEqual(mixed.map((x) => [x.volume_share, x.volume_reason]), [[null, "mixed_source"], [null, "mixed_source"]], "TradingView volume never mixes with MT5 tick volume");
  assert.deepEqual(obVolume(smcBars([candle(0, 1, 2, 0.5, 1.5, { volume: null })], { maxBars: Infinity }), 0, 0), { volume: null, reason: "no_volume" });
});

test("SMC-8. FVG: a 3-bar gap of at least 0.15 ATR, wick-trimmed by later bars, filled when its edges meet", () => {
  const pre = Array.from({ length: 15 }, (_, i) => candle(i, 0, 1, -1, 0.2));
  const gap = [...pre, candle(15, 0, 1, -0.5, 0.8), candle(16, 0.8, 4, 0.7, 3.8), candle(17, 3.8, 5, 3, 4.8)];
  let f = fairValueGaps(smcBars(gap, { maxBars: Infinity })).open.find((x) => x.direction === 1);
  assert.deepEqual([f.bottom, f.top, f.born_idx, f.filled], [BASE + 1, BASE + 3, 17, false]);
  // A later wick into the gap trims its top.
  f = fairValueGaps(smcBars([...gap, candle(18, 4.8, 5, 2.2, 4.5)], { maxBars: Infinity })).open.find((x) => x.direction === 1);
  assert.deepEqual([f.bottom, f.top, f.orig_top], [BASE + 1, BASE + 2.2, BASE + 3]);
  // Traded through: filled, no longer open.
  const filled = fairValueGaps(smcBars([...gap, candle(18, 4.8, 5, 2.2, 4.5), candle(19, 4.5, 4.6, 0.5, 1)], { maxBars: Infinity }));
  assert.equal(filled.open.filter((x) => x.direction === 1 && x.born_idx === 17).length, 0);
  assert.equal(filled.filled_count >= 1, true);
});

test("SMC-9. the one sweep rule: a wick over the level, a close back, the wick at least 0.35 of the bar's range", () => {
  const bar = (o, h, l, c) => ({ o, h, l, c });
  assert.deepEqual(wickSweep(bar(9, 11, 8.5, 9.2), 10, "high"), { direction: -1, wick_ratio: Math.round(((11 - 9.2) / 2.5) * 1e4) / 1e4 });
  assert.equal(wickSweep(bar(9, 10.3, 8, 9.8), 10, "high"), null, "a wick of 0.5 / 2.3 < 0.35");
  assert.equal(wickSweep(bar(9, 11, 8.5, 10.5), 10, "high"), null, "closed beyond: a break, not a sweep");
  assert.equal(wickSweep(bar(11, 11.5, 9, 10.8), 10, "low").direction, 1);
  assert.equal(wickSweep(bar(10, 10, 10, 10), 10, "low"), null, "no range");
});

test("SMC-10. the reading is price-free; the projection candidates are liquidity, fvg and order_block only", () => {
  const a = analyzeSmc(walk(160, 11), { timeframe: "60" });
  const r = smcReading(a);
  assert.deepEqual(Object.keys(r), ["schema", "timeframe", "swing_trend", "internal_trend", "last_structure_event", "range_location", "pct_in_range", "active_eqh_count", "active_eql_count", "nearest_ob_atr", "nearest_fvg_atr", "recent_sweeps"]);
  // Every price here is above 2500 (BASE 2600); nothing in the reading is a price.
  const nums = [];
  JSON.stringify(r, (k, v) => { if (typeof v === "number") nums.push([k, v]); return v; });
  assert.ok(nums.length > 0);
  for (const [k, v] of nums) assert.ok(Math.abs(v) < 1000, `${k}: ${v} looks like a price`);
  const keys = [];
  JSON.stringify(r, (k, v) => { if (k) keys.push(k); return v; });
  for (const k of keys) assert.doesNotMatch(k, /price|top|bottom|level/, `key ${k}`);
  const c = smcToProjectionCandidates(a);
  assert.ok(c.length > 0);
  for (const x of c) {
    assert.ok(["liquidity", "fvg", "order_block"].includes(x.kind), x.kind);
    assert.ok(Number.isFinite(x.price) && typeof x.source_id === "string" && typeof x.label === "string");
  }
  assert.equal(c.some((x) => x.kind === "key_zone"), false, "never Z5's key_zone");
  // An empty series: a reading with nulls and zero counts, no throw.
  const e = smcReading(analyzeSmc([]));
  assert.deepEqual([e.swing_trend, e.last_structure_event, e.active_eqh_count, e.nearest_ob_atr, e.recent_sweeps], [null, null, 0, null, []]);
  assert.deepEqual(smcToProjectionCandidates(analyzeSmc([])), []);
});

test("SMC-11. the view window: at most 160 closed bars, the newest", () => {
  const a = analyzeSmc(walk(300, 5));
  assert.equal(a.bars, 160);
  assert.equal(a.last_time, Date.parse(walk(300, 5).at(-1).close_time));
});

// The held-out study (scripts/smc-structure-study.mjs): the quant_validator experiment, purged walk-forward, no promotion on synthetic input.
const study = await import("../scripts/smc-structure-study.mjs");

test("SMC-12. the study emits a quant-experiment.v1 with n_trials = the grid, a split x config matrix, perturbations, and no prices", () => {
  const b = smcBars(study.syntheticBars(), { maxBars: Infinity });
  const exp = study.buildExperiment(b, { input: "synthetic" });
  assert.equal(exp.schema, "cryptophys.quant-experiment.v1");
  assert.equal(exp.n_trials, study.studyGrid().length);
  assert.equal(exp.n_trials, 12);
  const { is_scores_per_split: is, oos_scores_per_split: oos } = exp.split_scores;
  assert.equal(is.length, study.STUDY_DEFAULTS.folds - 1);
  assert.equal(oos.length, is.length);
  for (const row of [...is, ...oos]) { assert.equal(row.length, 12); assert.ok(row.every(Number.isFinite)); }
  assert.equal(exp.parameter_sensitivity.perturbed_expectancies.length, 4);
  assert.ok(exp.trades.length > 0 && exp.trades.some((t) => t.split === "oos") && exp.trades.some((t) => t.split === "is"));
  for (const t of exp.trades) {
    assert.deepEqual(Object.keys(t).sort(), ["close_ms", "mode", "net_r", "open_ms", "regime", "session", "split"]);
    assert.ok(Number.isFinite(t.net_r) && t.close_ms >= t.open_ms);
  }
  // Deterministic.
  assert.deepEqual(study.buildExperiment(b, { input: "synthetic" }), exp);
});

test("SMC-13. purged walk-forward: IS trades close an embargo before the test fold; entries come after the break bar", () => {
  const b = smcBars(study.syntheticBars({ count: 900, seed: 11 }), { maxBars: Infinity });
  const events = study.studyEvents(b);
  const trades = study.simulateConfig(b, events, study.STUDY_DEFAULTS.base);
  assert.ok(trades.length > 10);
  for (const t of trades) {
    assert.ok(t.entry_idx === t.break_idx + 1 && t.exit_idx >= t.entry_idx, "enter on the bar after the break");
    assert.equal(t.open_ms, b[t.break_idx].t);
  }
  for (let i = 1; i < trades.length; i += 1) assert.ok(trades[i].entry_idx > trades[i - 1].exit_idx, "one trade at a time");
  // An event's break is decided from bars 0..break_idx: the same events come out of the prefix.
  const e = events.internal.at(-5);
  const prefix = study.studyEvents(b.slice(0, e.break_idx + 1)).internal;
  assert.deepEqual(prefix.at(-1), e);
  const bounds = study.foldBounds(b, 5), emb = 48 * 900_000;
  for (let f = 1; f < 5; f += 1) {
    const s = study.walkForwardSplit(trades, bounds, f, emb);
    for (const t of s.is) assert.ok(t.close_ms <= bounds.starts[f] - emb);
    for (const t of s.oos) assert.ok(t.open_ms >= bounds.starts[f]);
  }
  const exp = study.buildExperiment(b, { input: "synthetic" });
  const last = bounds.starts[4];
  for (const t of exp.trades) assert.ok(t.split === "oos" ? t.open_ms >= last : t.close_ms <= last - emb, "straddling trades are purged");
  assert.equal(exp.trades.length + exp.meta.purged_trades, trades.length);
});

test("SMC-14. synthetic input is never gated and never promotes", async () => {
  const b = smcBars(study.syntheticBars(), { maxBars: Infinity });
  const exp = study.buildExperiment(b, { input: "synthetic" });
  assert.equal(exp.meta.synthetic, true);
  // Refused before any process starts (a python that does not exist would otherwise surface as validator_unavailable).
  assert.equal(study.gateExperiment(exp, { python: "/nonexistent/python" }).verdict, "synthetic_input");
  assert.equal(study.gateExperiment({ ...exp, meta: undefined }, { python: "/nonexistent/python" }).verdict, "synthetic_input", "no meta fails closed");
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, ["scripts/smc-structure-study.mjs", "--synthetic", "--validate", "--out", "/dev/null"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.verdict, "synthetic_input");
  assert.equal(out.validator, null);
  assert.doesNotMatch(run.stdout, /promote|PASS/);
});

test("SMC-15. the study's input is capped (structureEvents is O(n^2) per tier): the newest maxBars, the cut recorded", () => {
  const small = { ...study.STUDY_DEFAULTS, maxBars: 600 };
  const b = smcBars(study.syntheticBars({ count: 900, seed: 5 }), { maxBars: Infinity });
  const exp = study.buildExperiment(b, { input: "synthetic", study: small });
  assert.equal(exp.meta.bars, 600);
  assert.equal(exp.meta.truncated_from, 900);
  const tail = study.buildExperiment(b.slice(-600), { input: "synthetic", study: small });
  assert.deepEqual(exp.trades, tail.trades, "the same trades as the newest 600 bars");
  assert.deepEqual(exp.split_scores, tail.split_scores);
  assert.equal(tail.meta.truncated_from, null);
  assert.equal(study.STUDY_DEFAULTS.maxBars, 5000);
});
