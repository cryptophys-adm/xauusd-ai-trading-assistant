// AL_INTEGRATION zone_ladder (owner 2026-12-11; src/al-zone-ladder.mjs): the record-only zone ladder counterfactual in
// the Algo Labs paper measurement. Prices below are synthetic fixtures (no market data).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  AL_ZONE_LADDER_EXITS,
  AL_ZONE_LADDER_RULES,
  AL_ZONE_LADDER_VERSION,
  beyondRungs,
  exhaustionDir,
  exhaustionLadderContext,
  exhaustionVpOf,
  ladderRungs,
  meanCi,
  nextOpposingZoneEdge,
  orbHeldBreakouts,
  readZoneLadderSummary,
  resetAlZoneLadderSchemaForTests,
  runZoneLadder,
  simulateLadderVariant,
  summarizeZoneLadder,
  wilsonCi,
  zoneLadderResult,
} from "../src/al-zone-ladder.mjs";
import { algoLabsPaperStep, resetAlgoPaperSchemaForTests } from "../src/algo-labs-paper.mjs";
import { ALGO_LABS_RULES } from "../src/algo-labs-engine.mjs";
import { engineCodeSource, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";

const M5 = 300_000;
const T0 = Date.parse("2026-12-08T10:00:00Z");
/** Closed 5m bars after the signal bar at T0: each [high, low, close]. */
const bars5 = (rows) => rows.map(([h, l, c], i) => ({ close_ms: T0 + (i + 1) * M5, open: c, high: h, low: l, close: c }));
/** A BUY spec in clean numbers: plan entry 100, R unit 2, ATR 2, no cost. */
const spec = (over = {}) => ({ dir: 1, rungs: [100], stop: 98, tp1: 103, tp2: 106, z: null, plan_entry: 100, risk: 2, atr: 2, ttl: 4, max_hold: 36, cost_atr: 0, signal_ms: T0, signal_close: 101, orb: [], ...over });

test("ZL-1 rungs: N = 3 and 5 are equal steps from the near edge to the far edge; beyond sits 1.0 to 2.0 widths past the far edge", () => {
  assert.deepEqual(ladderRungs(100, 96, 3), [100, 98, 96]);
  assert.deepEqual(ladderRungs(100, 96, 5), [100, 99, 98, 97, 96]);
  assert.deepEqual(ladderRungs(96, 100, 3), [96, 98, 100], "a SELL zone: near edge low, far edge high");
  assert.deepEqual(ladderRungs(100, 96, 1), [100]);
  for (const n of [3, 5]) {
    const r = ladderRungs(2644, 2640, n);
    const steps = r.slice(1).map((p, i) => p - r[i]);
    for (const s of steps) assert.ok(Math.abs(s - steps[0]) < 1e-9, `N=${n}: equal steps`);
  }
  assert.deepEqual(beyondRungs(96, 4, 1), [92, 90, 88], "BUY: below the far edge");
  assert.deepEqual(beyondRungs(104, 4, -1), [108, 110, 112], "SELL: above the far edge");
  assert.deepEqual(beyondRungs(96, 0, 1), [], "no width, no beyond rungs");
  assert.deepEqual([...AL_ZONE_LADDER_RULES.beyond_widths], [1, 1.5, 2]);
  assert.equal(AL_ZONE_LADDER_RULES.sl_pad_atr, ALGO_LABS_RULES.sl_pad_atr, "the plan's 0.15 ATR pad");
  // The next opposing Algo Labs zone: a supply zone above a BUY at its near edge (low); a demand zone below a SELL (high).
  const zones = [{ side: "supply", low: 106, high: 108 }, { side: "supply_breaker", low: 104, high: 105 }, { side: "demand", low: 90, high: 92 }, { side: "supply", low: 95, high: 96 }];
  assert.equal(nextOpposingZoneEdge(zones, 1, 100), 104);
  assert.equal(nextOpposingZoneEdge(zones, -1, 100), 92);
  assert.equal(nextOpposingZoneEdge([], 1, 100), null);
});

test("ZL-2 fills after the signal bar only, within the TTL; per rung TP1; the ladder's total is the sum over N and avg the mean of the fills", () => {
  const bars = bars5([
    [101, 99.5, 100.5], // rung 100 fills
    [100.5, 98.8, 99.5], // rung 99 fills
    [103.5, 99, 103], // TP1 for both
    [104, 102, 103],
    [106.5, 103, 106], // TP2
    [99, 96, 97], // a later bar through rung 98: past the TTL, no fill
  ]);
  const v = simulateLadderVariant(spec({ rungs: [100, 99, 98], stop: 97 }), bars);
  assert.deepEqual(v.rungs.map((x) => [x.e, x.f]), [[0, 1], [-0.5, 1], [-1, 0]]);
  assert.equal(v.fills, 2);
  assert.deepEqual([v.rungs[0].r.tp1, v.rungs[1].r.tp1], [1.5, 2]);
  assert.equal(v.total.tp1, 1.17, "(1.5 + 2 + 0) / 3");
  assert.equal(v.avg.tp1, 1.75);
  assert.equal(v.sl_r, -1.5, "one stop for every rung, in the plan's R from its entry");
  // Basket: avg fill 99.5 + TP1's distance (3) = 102.5, not taken on bar 2 (a rung filled there), hit on bar 3.
  assert.deepEqual([v.rungs[0].r.basket, v.rungs[1].r.basket, v.total.basket], [1.25, 1.75, 1]);
  // z_be without an opposing zone: Z is TP1; the runner rides to TP2 on bar 5.
  assert.deepEqual([v.rungs[0].r.z_be, v.rungs[1].r.z_be], [1.8, 2.3], "0.8 x TP1 + 0.2 x TP2");
  // The signal bar itself never fills: a rung touched only on the signal bar (not in `bars`) stays unfilled.
  const none = simulateLadderVariant(spec({ rungs: [100] }), bars5([[103, 100.5, 102], [103, 101, 102], [103, 101, 102], [103, 101, 102]]));
  assert.equal(none.fills, 0);
  assert.equal(none.total.tp1, 0);
  assert.equal(none.avg.tp1, null);
  // A MARKET single fills at the signal close; costs are taken per fill (estimated_cost_atr x ATR / R).
  const mkt = simulateLadderVariant(spec({ fill_at_signal: true, cost_atr: 0.08 }), bars5([[103.2, 100.5, 103]]));
  assert.equal(mkt.rungs[0].r.tp1, 1.42, "1.5R - 0.08 x 2 / 2");
});

test("ZL-3 pessimistic intrabar order: a bar touching the stop and a target is a stop; the fill bar checks only the stop", () => {
  const both = simulateLadderVariant(spec(), bars5([[100.5, 99.9, 100], [103.5, 97.5, 100]]));
  for (const ex of AL_ZONE_LADDER_EXITS) assert.equal(both.rungs[0].r[ex], -1, ex);
  // Fill bar SL: the fill bar itself traded through the stop.
  const fbs = simulateLadderVariant(spec(), bars5([[101, 97.5, 98.5]]));
  assert.deepEqual([fbs.fill_bar_sl, fbs.rungs[0].fbs, fbs.rungs[0].r.tp1], [1, 1, -1]);
  // The fill bar's own TP touch is not taken (as the paper trade): TP1 comes on the next bar.
  const tpFill = simulateLadderVariant(spec(), bars5([[103.5, 99.9, 103], [103.2, 102, 103]]));
  assert.deepEqual([tpFill.fill_bar_sl, tpFill.rungs[0].r.tp1], [0, 1.5]);
  // The same price path: the single near-edge rung is stopped in its fill bar while a ladder's deeper rungs are not.
  const path = bars5([[100.5, 97.8, 98.6], [99, 98.2, 98.6], [103.5, 98.4, 103]]);
  const single = simulateLadderVariant(spec({ stop: 98 }), path);
  const ladder = simulateLadderVariant(spec({ rungs: [100, 99, 98.5], stop: 97.5 }), path);
  assert.equal(single.fill_bar_sl, 1);
  assert.deepEqual([ladder.fills, ladder.fill_bar_sl], [3, 0]);
  assert.ok(ladder.total.tp1 > 0);
});

test("ZL-4 zone to zone: 80% at the opposing zone, a 20% runner on BE or on the Algo Labs trail", () => {
  const rows = [
    [100.5, 99.9, 100], // fill
    [102.2, 100.5, 102], // Z (102) hit: 80% out at +1R, runner stop to 100 (BE)
    [104, 102, 103.8], // trail: ATR ratchet 104 - 1.5 x 2 = 101
    [105, 103.5, 104.8], // trail: 105 - 3 = 102
    [104.9, 101.5, 102], // the trail's 102 is hit; BE's 100 is not
    [101, 99.5, 100], // BE hit
  ];
  const v = simulateLadderVariant(spec({ z: 102, tp2: 110 }), bars5(rows));
  assert.equal(v.rungs[0].r.z_be, 0.8, "0.8 x 1R + 0.2 x 0R");
  assert.equal(v.rungs[0].r.z_trail, 1, "0.8 x 1R + 0.2 x 1R");
  // The stop before Z: the whole rung at the stop.
  const sl = simulateLadderVariant(spec({ z: 102 }), bars5([[100.5, 99.9, 100], [101, 97.9, 98]]));
  assert.deepEqual([sl.rungs[0].r.z_be, sl.rungs[0].r.z_trail], [-1, -1]);
  // Z at or beyond TP2: the runner has no TP2, it rides on its stop or the time stop.
  const far = simulateLadderVariant(spec({ z: 102, tp2: 101.5, max_hold: 3 }), bars5([[100.5, 99.9, 100], [102.5, 100.5, 102], [103, 101, 102.5], [104, 102, 103]]));
  assert.equal(far.rungs[0].r.z_be, 0.8 * 1 + 0.2 * 1.5, "out at bar 3's close (time stop)");
});

test("ZL-5 the time stop and an undecided rung (bars ran out: marked at the last close, decided false)", () => {
  const t = simulateLadderVariant(spec({ max_hold: 3 }), bars5([[100.5, 99.9, 100], [101, 99.5, 100.5], [101, 99.5, 100.6], [101, 99.5, 101]]));
  assert.equal(t.rungs[0].r.tp1, 0.5);
  assert.equal(t.decided, true);
  const open = simulateLadderVariant(spec(), bars5([[100.5, 99.9, 100], [101.5, 99.5, 101]]));
  assert.equal(open.decided, false);
  assert.equal(open.rungs[0].r.tp1, 0.5);
  // Fewer bars than the TTL without a fill: undecided too.
  assert.equal(simulateLadderVariant(spec({ rungs: [95] }), bars5([[101, 99, 100]])).decided, false);
});

// London's opening range on 2026-12-08 (winter: 03:00 New York = 08:00 UTC = 08:00 London): 08:00-08:45 UTC.
const L0 = Date.parse("2026-12-08T08:00:00Z");
const bars15 = (rows) => rows.map(([h, l, c], i) => ({ open_time: new Date(L0 + i * 900_000).toISOString(), close_time: new Date(L0 + (i + 1) * 900_000).toISOString(), high: h, low: l, close: c }));
const RANGE = [[101, 99, 100], [101.5, 99.5, 101], [101, 99.2, 100.5]]; // high 101.5, low 99, mid 100.25

test("ZL-6 ORB exit: the first 15m close >= 0.1 x 1H ATR beyond the edge, held when the next 15m bar does not close back through the mid", () => {
  const held = orbHeldBreakouts(bars15([...RANGE, [101.6, 100.8, 101.3], [102.2, 101, 102], [102.3, 101.5, 101.8]]), { dir: 1, atrH1: 2 });
  assert.equal(held.length, 1);
  assert.deepEqual(held[0], { breakout_ms: L0 + 5 * 900_000, close_ms: L0 + 6 * 900_000, price: 101.8 });
  assert.deepEqual(orbHeldBreakouts(bars15([...RANGE, [101.6, 100.8, 101.3], [102.2, 101, 102], [102.3, 100, 100.1]]), { dir: 1, atrH1: 2 }), [], "closed back through the mid: not held");
  assert.deepEqual(orbHeldBreakouts(bars15([...RANGE, [101.6, 100.8, 101.3], [102.2, 101, 102], [102.3, 101.5, 101.8]]), { dir: -1, atrH1: 2 }), [], "a SELL needs a breakout down");
  assert.deepEqual(orbHeldBreakouts(bars15([...RANGE, [102.2, 101, 102]]), { dir: 1, atrH1: 2 }), [], "no next bar yet: nothing read before it closed");
  assert.deepEqual(orbHeldBreakouts(bars15([...RANGE, [102.2, 101, 102], [102.3, 101.5, 101.8]]), { dir: 1, atrH1: null }), [], "no 1H ATR");
  // Per rung: only a breakout after the rung's fill counts; the exit is at the confirming bar's close.
  const s = spec({ orb: [{ breakout_ms: T0 + 2 * M5, close_ms: T0 + 3 * M5, price: 102 }] });
  const v = simulateLadderVariant({ ...s, rungs: [100, 99] }, bars5([[100.5, 99.9, 100], [101, 98.9, 100.5], [101, 99.5, 100.6], [102.2, 100.5, 102]]));
  assert.equal(v.rungs[0].r.orb, 1, "rung 100 (filled on bar 1): out at the breakout's held close");
  assert.equal(v.decided, false, "rung 99 filled on bar 2, the breakout's own bar: no breakout after it yet");
});

test("ZL-7 the beyond variant and the zone variants' stop from zoneLadderResult (R in the plan's units, price-free)", () => {
  // BUY zone 2640-2644 (width 4 = 1 ATR), plan LIMIT at 2644, stop at the far edge - 0.15 ATR = 2639.4.
  const atr = 4;
  const close = 2646;
  const off = (p) => (p - close) / atr;
  const ctx = { src: "zone", dir: 1, atr, order_type: "LIMIT", entry: off(2644), stop: off(2639.4), tp1: off(2648.92), tp2: off(2653.2), near: off(2644), far: off(2640), z: off(2650) };
  const bars = bars5([
    [2646.5, 2643.5, 2644.5],
    [2645, 2635.9, 2637], // through the zone into the beyond rungs (2636): the zone ladders' stop (2639.4) is hit
    [2650.5, 2636.5, 2650.2],
    ...Array.from({ length: 40 }, () => [2652.5, 2651.5, 2652]),
  ]);
  const res = zoneLadderResult(ctx, { signalClose: close, signalMs: T0, bars });
  assert.equal(res.v, AL_ZONE_LADDER_VERSION);
  assert.equal(res.decided, true);
  assert.equal(res.zone_to_zone, true);
  assert.equal(res.width_atr, 1);
  assert.equal(res.risk_atr, 1.15);
  const b = res.variants.beyond;
  assert.deepEqual(b.rungs.map((x) => x.e), [-1.74, -2.17, -2.61], "2636, 2634, 2632 in the plan's R from 2644");
  assert.equal(b.sl_r, -2.74, "the deepest rung (2632) - 0.15 ATR = 2631.4");
  assert.deepEqual(b.rungs.map((x) => x.f), [1, 0, 0]);
  assert.equal(res.variants.n3.sl_r, -1, "the far edge + 0.15 ATR, the plan's own stop here");
  assert.equal(res.variants.n3.rungs[0].r.tp1, -1.07, "the zone ladder is stopped (with cost)");
  assert.ok(b.rungs[0].r.z_be > 2, "the beyond rung rides to the opposing zone");
  // Price-free: every number in the result is R, ATR or a count.
  assert.doesNotMatch(JSON.stringify(res), PRICE_LIKE);
});

test("ZL-8 the exhaustion trigger: P/E/D >= 90 sells, <= 10 buys; no zone; vp unavailable when not read", () => {
  assert.deepEqual([exhaustionDir(92), exhaustionDir(90), exhaustionDir(10), exhaustionDir(8), exhaustionDir(50), exhaustionDir(null)], [-1, -1, 1, 1, 0, 0]);
  assert.equal(exhaustionLadderContext({ pdPct: 55, frame5m: {}, signalClose: 2650, atr: 4 }), null);
  const c = exhaustionLadderContext({ pdPct: 95, frame5m: { ob_volume_zones: [{ side: "demand", low: 2640, high: 2642 }] }, signalClose: 2650, atr: 4 });
  assert.deepEqual([c.src, c.dir, c.vp, c.entry, c.near, c.far, c.stop], ["exhaustion", -1, { state: "unavailable", why: "vp_not_read" }, 0, 0, 1, 1.15]);
  assert.equal(c.z, -2, "the demand zone's near edge below");
  // Rungs at the close and 0.5 / 1.0 ATR above it (a SELL); R unit = the first rung's risk (1.15 ATR).
  const bars = bars5([[2650.5, 2649.5, 2650], [2652.2, 2650, 2652], [2654.2, 2651, 2653.5], [2653, 2645, 2646], [2643, 2638, 2639], ...Array.from({ length: 40 }, () => [2639.5, 2638.5, 2639])]);
  const res = zoneLadderResult(c, { signalClose: 2650, signalMs: T0, bars });
  assert.deepEqual([res.src, res.side, res.vp, res.pd_pct], ["exhaustion", "SELL", { state: "unavailable", why: "vp_not_read" }, 95]);
  assert.deepEqual(Object.keys(res.variants), ["single", "n3"]);
  assert.deepEqual(res.variants.n3.rungs.map((x) => x.e), [0, -0.43, -0.87]);
  assert.equal(res.variants.n3.fills, 3);
  assert.equal(res.variants.single.sl_r, -1);
  assert.doesNotMatch(JSON.stringify(res), PRICE_LIKE);
});

test("ZL-9 the summary: n, mean R, win %, a 95% CI of the mean; Wilson for rates", () => {
  const w = wilsonCi(7, 21);
  assert.deepEqual([w.k, w.n, w.rate], [7, 21, 0.33]);
  // Wilson by hand: p = 1/3, z = 1.96; centre (p + z²/2n) / (1 + z²/n), half z √(p(1-p)/n + z²/4n²) / (1 + z²/n).
  const z = 1.959964, n = 21, p = 7 / 21, den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den, half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  assert.deepEqual(w.ci95, [Math.round((mid - half) * 100) / 100, Math.round((mid + half) * 100) / 100]);
  assert.deepEqual(w.ci95, [0.17, 0.55]);
  assert.deepEqual(wilsonCi(0, 0), { k: 0, n: 0, rate: null, ci95: null });
  assert.deepEqual(wilsonCi(3, 3).ci95[1], 1);
  const m = meanCi([1, -1, 2, 0]);
  assert.deepEqual(m, { n: 4, mean_r: 0.5, win_pct: 50, ci95: [-0.77, 1.77] }, "sd √(5/3), half 1.96 x sd / 2");
  assert.deepEqual(meanCi([0.4]), { n: 1, mean_r: 0.4, win_pct: 100, ci95: null }, "no CI under two values");
  assert.deepEqual(meanCi([]), { n: 0, mean_r: null, win_pct: null, ci95: null });
  // Rows: n counts the signals where the variant filled; fill rate and fill-bar SL are Wilson shares.
  const mk = (n3Total, fills, fbs, paper) => ({
    paper_r: paper,
    result_json: JSON.stringify({ v: AL_ZONE_LADDER_VERSION, src: "zone", zone_to_zone: fills > 1, variants: {
      single: { fills: 1, fill_bar_sl: fbs ? 1 : 0, total: { tp1: fbs ? -1 : 1 }, avg: { tp1: fbs ? -1 : 1 } },
      n3: { fills, fill_bar_sl: 0, total: { tp1: n3Total }, avg: { tp1: n3Total } },
    } }),
  });
  const s = summarizeZoneLadder([mk(0.5, 2, true, -1), mk(-0.2, 1, false, 1), mk(0, 0, true, -1), { result_json: "not json" }]);
  assert.equal(s.zone.signals, 3);
  assert.deepEqual(s.zone.paper, meanCi([-1, 1, -1]));
  assert.deepEqual([s.zone.variants.n3.signals, s.zone.variants.n3.fill_rate.k, s.zone.variants.n3.exits.tp1.n, s.zone.variants.n3.exits.tp1.mean_r], [3, 2, 2, 0.15]);
  assert.deepEqual([s.zone.variants.single.fill_bar_sl.k, s.zone.variants.single.fill_bar_sl.n], [2, 3]);
  assert.equal(s.zone.zone_to_zone.k, 1);
  assert.equal(s.exhaustion.signals, 0);
  assert.deepEqual(Object.keys(s.exhaustion.by_vp), ["tail", "not_tail", "unavailable"]);
});

// ------------------------------------------------------------------------------------------------ record vs off

function memDb() {
  resetAlgoPaperSchemaForTests();
  resetAlZoneLadderSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  return { raw, DB: { prepare: (sql) => stmt(sql) } };
}
const OPEN_GATES = Object.freeze({ kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null });
const FRAME5 = Object.freeze({
  available: true,
  price: 2646,
  atr: 4,
  ob_volume_zones: [
    { kind: "order_block", side: "demand", low: 2640, high: 2644, volume_pattern: "support_confluence", pattern_dir: 1, veto_dir: 0, retest_touches: 0, retest_bars_ago: null, rel_vol_ratio: null, sd_confirmed: false },
    { kind: "order_block", side: "supply", low: 2650, high: 2652, volume_pattern: "neutral", pattern_dir: 0, veto_dir: 0, retest_touches: 0, retest_bars_ago: null, rel_vol_ratio: null, sd_confirmed: false },
  ],
});
const BUY = Object.freeze({
  action: "BUY",
  candidate_pattern: "support_confluence",
  risk_multiplier: 1,
  mtf: {},
  ea_guard: { spread_to_sl_ratio: 0.04 },
  plan: { order_type: "LIMIT", ttl_bars_5m: 4, entry: 2644, stop: 2639.4, tp1: 2648.92, tp2: 2653.2, risk_pct: 0.5, max_hold_bars_5m: 36, session: "London" },
});
const WAIT = Object.freeze({ action: "WAIT", ea_guard: { spread_to_sl_ratio: 0.04 } });
const PATH = [
  { close_ms: T0, open: 2647, high: 2648, low: 2645.5, close: 2646 }, // the signal bar
  ...bars5([
    [2646.5, 2643.5, 2644.5], // the single limit and rung 1 fill
    [2645, 2641.8, 2642.5], // deeper rungs fill
    [2649.5, 2642.4, 2649.2], // the paper trade's TP1 (it closes)
    [2650.5, 2648.5, 2650.2], // the opposing zone
    [2653.5, 2650, 2653], // TP2
    ...Array.from({ length: 40 }, () => [2652.5, 2651.5, 2652]),
  ]),
];

/** The cron's order: the paper step, then the ladder, bar by bar. */
async function runPath(env) {
  const { raw, DB } = memDb();
  const e = { ...env, DB };
  const steps = [];
  const ladders = [];
  for (let i = 0; i < PATH.length; i++) {
    const closed5m = PATH.slice(0, i + 1);
    const now = closed5m.at(-1).close_ms + 1000;
    const evalRes = i === 0 ? BUY : WAIT;
    const step = await algoLabsPaperStep(e, { now, evalBundle: { closed5m, evalRes, atr5m: 4, trend5m: null }, omegaGates: OPEN_GATES });
    steps.push(step);
    ladders.push(await runZoneLadder(e, { now, step, ctx: { evalRes, frame5m: FRAME5, frame15m: { available: true, dealing_range: { pd_pct: 50 } }, closed5m, closed15m: [], atrH1: null } }));
  }
  return { raw, e, steps, ladders, paper: raw.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY id").all() };
}

test("ZL-10 off writes nothing; record writes the arm; the paper trade's own row and result are identical in every mode", async () => {
  const off = await runPath({ ALGO_LABS_MODE: "paper" });
  const offExplicit = await runPath({ ALGO_LABS_MODE: "paper", AL_INTEGRATION: "pm_shadow=record,zone_ladder=off" });
  const rec = await runPath({ ALGO_LABS_MODE: "paper", AL_INTEGRATION: "pm_shadow=record,zone_ladder=record" });
  const on = await runPath({ ALGO_LABS_MODE: "paper", AL_INTEGRATION: "zone_ladder=on" });
  assert.equal(off.paper.length, 1);
  assert.equal(off.paper[0].status, "CLOSED", "the paper trade itself closed");
  for (const other of [offExplicit, rec, on]) {
    assert.deepEqual(other.paper, off.paper, "the paper trade's row, byte for byte");
    assert.deepEqual(other.steps, off.steps, "the paper step's results");
  }
  // Off: nothing computed, nothing written (no table either).
  for (const o of [off, offExplicit]) {
    assert.ok(o.ladders.every((l) => l.status === "off"));
    assert.equal(o.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'al_zone_ladder'").get().n, 0);
  }
  // Record (and on, which records like record): one row, resolved once the paper trade closed and the ladder decided.
  for (const r of [rec, on]) {
    const rows = r.raw.prepare("SELECT * FROM al_zone_ladder").all();
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.deepEqual([row.source, row.side, row.status, row.ctx_json, row.signal_ms, row.trade_key], ["zone", "BUY", "done", null, T0, off.paper[0].trade_key]);
    assert.equal(row.paper_r, off.paper[0].realised_r, "the paper trade's own R beside the arm");
    const res = JSON.parse(row.result_json);
    assert.equal(res.decided, true);
    assert.equal(res.zone_to_zone, true);
    assert.equal(res.variants.single.rungs[0].r.tp1, 1, "the single near-edge limit at TP1: +1.0R net, as the plan");
    assert.deepEqual(res.variants.n3.rungs.map((x) => x.f), [1, 1, 0]);
    assert.deepEqual(res.variants.n5.rungs.map((x) => x.f), [1, 1, 1, 0, 0]);
    assert.equal(res.variants.beyond.fills, 0);
    assert.doesNotMatch(row.result_json, PRICE_LIKE, "R, ATR and counts only");
    // Pending while the paper trade was open: no early write.
    // Recorded at the signal bar; nothing resolved while the paper trade was open (it closed on bar 3) or the ladder's
    // rungs were still open (the ORB exit has no breakout here, so the last rungs ride to their 36-bar time stop).
    assert.equal(r.ladders[0].recorded, 1);
    assert.equal(r.paper[0].closed_at, new Date(T0 + 3 * M5).toISOString());
    const at = r.ladders.findIndex((l) => l.resolved === 1);
    assert.equal(at, 2 + 36, "rung fills on bars 1 and 2: decided at bar 2 + 36");
    assert.equal(r.ladders.filter((l) => l.resolved).length, 1);
  }
  // The summary for GET /api/algo-labs (paper.zone_ladder): R, shares and counts only.
  const sum = await readZoneLadderSummary(rec.e, { now: PATH.at(-1).close_ms });
  assert.equal(sum.mode, "record");
  assert.equal(sum.zone.signals, 1);
  assert.equal(sum.zone.variants.single.exits.tp1.mean_r, 1);
  // win_pct is a percentage (0..100); the rest must read as no price.
  assert.doesNotMatch(JSON.stringify(sum, (k, v) => (k === "win_pct" ? undefined : v)), PRICE_LIKE);
  const offSum = await readZoneLadderSummary(off.e, { now: PATH.at(-1).close_ms });
  assert.deepEqual([offSum.mode, offSum.zone.signals, offSum.pending], ["off", 0, 0]);
});

test("ZL-11 the exhaustion trigger records once per 15m close and side, stamped vp unavailable when not read", async () => {
  const { raw, DB } = memDb();
  const env = { AL_INTEGRATION: "zone_ladder=record", DB };
  const frame15m = { available: true, last_close_ms: T0, dealing_range: { pd_pct: 96 } };
  for (const i of [0, 1, 2]) {
    const closed5m = PATH.slice(0, i + 1);
    await runZoneLadder(env, { now: closed5m.at(-1).close_ms, step: { opened: null }, ctx: { evalRes: WAIT, frame5m: FRAME5, frame15m, closed5m, closed15m: [], atrH1: null } });
  }
  const rows = raw.prepare("SELECT source, side, status FROM al_zone_ladder").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ source: "exhaustion", side: "SELL", status: "pending" }], "one pending per side");
  const ctx = JSON.parse(raw.prepare("SELECT ctx_json FROM al_zone_ladder").get().ctx_json);
  assert.deepEqual(ctx.vp, { state: "unavailable", why: "vp_not_read" });
});

test("ZL-12 record only: no order path, ENGINE hashes unchanged, no new binding, the cron hosts it after the paper step", () => {
  const src = readFileSync(new URL("../src/al-zone-ladder.mjs", import.meta.url), "utf8");
  const code = src.replace(/^\s*\/\/.*$/gm, "");
  for (const re of [/omega_intents/, /ea_signal|ea-signal/, /omega-engine|omega-broker/, /INSERT[^"]*algo_labs_paper_trades|UPDATE\s+algo_labs_paper_trades/, /env\.[A-Z_]+/]) {
    assert.doesNotMatch(code, re, String(re));
  }
  assert.equal(crypto.createHash("sha256").update(engineCodeSource()).digest("hex"), ENGINE_CODE_HASH);
  assert.ok(ENGINE_CODE_HASH.startsWith("e240305d"));
  assert.ok(ENGINE_BEHAVIOUR_HASH.startsWith("88a589e8"));
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  const cron = view.slice(view.indexOf("export async function runAlgoLabsPaperCron"), view.indexOf("export async function runAlgoLabsTickCheck"));
  assert.ok(cron.indexOf("algoLabsPaperStep(") < cron.indexOf("runZoneLadder("), "after the paper step");
  assert.match(cron, /\.\.\.step,/, "the step's own result is passed through unchanged");
  assert.match(view, /zone_ladder: await readZoneLadderSummary\(env, \{ now \}\)/, "GET /api/algo-labs paper.zone_ladder");
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(w, /"ZONE_LADDER[A-Z_]*":/, "no new text binding: the surface rides AL_INTEGRATION");
  const idx = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(idx, /await pruneAlZoneLadder\(env\);/, "the retention line");
});

test("ZL-13 the exhaustion trigger's volume-profile half: the side's low-volume tail, price-free, stamped not gating", async () => {
  const prof = { poc: 2640, vah: 2646, val: 2634, anchor: "release" };
  // SELL (dir -1): the close above VAH is the tail; inside the value area or below VAL is not.
  assert.deepEqual(exhaustionVpOf(-1, 2650, prof, 8), { state: "tail", poc: 1.25, vah: 0.5, val: 2, anchor: "release" });
  assert.equal(exhaustionVpOf(-1, 2645, prof, 8).state, "not_tail");
  assert.equal(exhaustionVpOf(-1, 2630, prof, 8).state, "not_tail", "below VAL is a BUY's tail, not a SELL's");
  // BUY (dir +1): the close below VAL is the tail.
  assert.equal(exhaustionVpOf(1, 2630, prof, 8).state, "tail");
  assert.equal(exhaustionVpOf(1, 2650, prof, 8).state, "not_tail");
  // No reading: unavailable with why.
  assert.deepEqual(exhaustionVpOf(-1, 2650, null, 8), { state: "unavailable", why: "vp_not_read" });
  assert.deepEqual(exhaustionVpOf(-1, 2650, { why: "vp_few_1m_bars" }, 8), { state: "unavailable", why: "vp_few_1m_bars" });
  assert.deepEqual(exhaustionVpOf(-1, 2650, prof, null), { state: "unavailable", why: "vp_no_unit" });
  assert.deepEqual(exhaustionVpOf(0, 2650, prof, 8), { state: "unavailable", why: "no_side" });
  assert.doesNotMatch(JSON.stringify(exhaustionVpOf(-1, 2650, prof, 8)), PRICE_LIKE);
  // The context carries the reading; the same P/E/D opens a row whatever the VP says (the stamp never gates).
  const base = { pdPct: 95, frame5m: {}, signalClose: 2650, atr: 4 };
  const tail = exhaustionLadderContext({ ...base, vp: { profile: prof, unit: 8 } });
  const inside = exhaustionLadderContext({ ...base, vp: { profile: { ...prof, vah: 2655 }, unit: 8 } });
  assert.equal(tail.vp.state, "tail");
  assert.equal(inside.vp.state, "not_tail");
  const strip = (c) => { const { vp, ...rest } = c; return rest; };
  assert.deepEqual(strip(tail), strip(inside), "geometry identical: the VP is a stamp only");
  // runZoneLadder passes it through to the stored row.
  const { raw, DB } = memDb();
  const env = { AL_INTEGRATION: "zone_ladder=record", DB };
  const frame15m = { available: true, last_close_ms: T0, dealing_range: { pd_pct: 96 } };
  await runZoneLadder(env, { now: PATH[0].close_ms, step: { opened: null }, ctx: { evalRes: WAIT, frame5m: FRAME5, frame15m, closed5m: PATH.slice(0, 1), closed15m: [], atrH1: null }, vp: { profile: { poc: PATH[0].close - 10, vah: PATH[0].close - 1, val: PATH[0].close - 20, anchor: "session_open" }, unit: 8 } });
  const row = raw.prepare("SELECT ctx_json FROM al_zone_ladder").get();
  const stored = JSON.parse(row.ctx_json);
  assert.equal(stored.vp.state, "tail");
  assert.equal(stored.vp.anchor, "session_open");
  assert.doesNotMatch(row.ctx_json, PRICE_LIKE);
});

test("ZL-14 the summary splits the exhaustion arm by the VP state; older string rows count as unavailable", () => {
  const mk = (vp, tp1) => ({ result_json: JSON.stringify({ v: AL_ZONE_LADDER_VERSION, src: "exhaustion", zone_to_zone: false, vp, variants: {
    single: { fills: 1, fill_bar_sl: 0, total: { tp1 }, avg: { tp1 } },
    n3: { fills: 1, fill_bar_sl: 0, total: { tp1 }, avg: { tp1 } },
  } }) });
  const s = summarizeZoneLadder([mk({ state: "tail" }, 1), mk({ state: "tail" }, -1), mk({ state: "not_tail" }, 1), mk("unavailable", -1), mk({ state: "unavailable", why: "vp_not_read" }, -1)]);
  assert.equal(s.exhaustion.signals, 5);
  assert.deepEqual([s.exhaustion.by_vp.tail.signals, s.exhaustion.by_vp.not_tail.signals, s.exhaustion.by_vp.unavailable.signals], [2, 1, 2]);
  assert.equal(s.exhaustion.by_vp.tail.variants.single.exits.tp1.mean_r, 0);
  assert.equal(s.exhaustion.by_vp.not_tail.variants.single.exits.tp1.mean_r, 1);
  assert.equal(s.applied, false);
});

test("ZL-15 the 5m run reads the 1m series for the VP stamp only when zone_ladder is on and P/E/D is in the band", () => {
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  const cron = view.slice(view.indexOf("export async function runAlgoLabsPaperCron"), view.indexOf("export async function runAlgoLabsTickCheck"));
  assert.match(cron, /const exhVp = zoneLadderMode\(env\) !== "off" && exhaustionDir\(/, "gated on the surface and the band");
  assert.match(cron, /if \(filterOn \|\| setup \|\| exhVp\) \{/, "the same two KV reads, one more reason");
  assert.match(cron, /runZoneLadder\(env, \{ now, step, ctx, vp: ladderVp \}\)/);
  // The paper step's entry context still depends on `setup` alone (its row is unchanged by the ladder's read).
  assert.match(cron, /entryContext: setup \? algoEntryContextFrom\(/);
  assert.ok(cron.indexOf("algoLabsPaperStep(") < cron.indexOf("const ec = algoEntryContextFrom("), "the VP stamp is read after the paper step");
});
