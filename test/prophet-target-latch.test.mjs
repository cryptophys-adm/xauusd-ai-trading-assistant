// Prophet R38's bias target lifecycle (Pine The-Prophet-v7.02-R38 826-834, 994, 999, 1040-1061), ported to
// local-engines/prophet-r38/src/core.mjs (owner 2026-12-16 via the orchestrator, "OK, fix both", item 10 (D)).
// Synthetic bars only: a seeded random walk with volume, no market data.
import test from "node:test";
import assert from "node:assert/strict";
import { calculateProphetR38Core, newBiasTarget, resetBiasTarget, beyondLastHit, stepBiasTarget } from "../local-engines/prophet-r38/src/core.mjs";

function series(seed, n, stepMin) {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let p = 100, drift = 0;
  const out = [], t0 = Date.parse("2026-01-05T00:00:00Z");
  for (let i = 0; i < n; i++) {
    if (i % 120 === 0) drift = (rnd() - 0.5) * 0.08;
    const o = p, c = p + drift + (rnd() - 0.5) * 0.6;
    const h = Math.max(o, c) + rnd() * 0.3, l = Math.min(o, c) - rnd() * 0.3;
    out.push({ open_time: new Date(t0 + i * stepMin * 60000).toISOString(), close_time: new Date(t0 + (i + 1) * stepMin * 60000).toISOString(), open: o, high: h, low: l, close: c, volume: Math.round(100 + rnd() * 100 + (rnd() < 0.05 ? 400 : 0)), confirmed: true });
    p = c;
  }
  return out;
}
const agg = (bars, k) => {
  const out = [];
  for (let i = 0; i + k <= bars.length; i += k) {
    const g = bars.slice(i, i + k);
    out.push({ open_time: g[0].open_time, close_time: g.at(-1).close_time, open: g[0].open, high: Math.max(...g.map((b) => b.high)), low: Math.min(...g.map((b) => b.low)), close: g.at(-1).close, volume: g.reduce((a, b) => a + b.volume, 0), confirmed: true });
  }
  return out;
};
const run = (bars) => calculateProphetR38Core(bars, {
  timeframe_minutes: 15, gmi_closed_only: true, mintick: 0.01,
  higher_timeframes: { M15: bars, H1: agg(bars, 4), H4: agg(bars, 16), D1: agg(bars, 96), W1: agg(bars, 480) }
}).outputs;
const dirOf = (o) => (o.sensors.cycle_intensity === 3 ? 1 : o.sensors.cycle_intensity === -3 ? -1 : 0);

const BARS = series(7, 3000, 15);
const OUT = run(BARS);

test("TL-1 the latch's invariants hold on every bar (Pine 826-834, 1040-1061)", () => {
  let latched = 0, held = 0, hits = 0, afterHit = 0;
  for (let i = 1; i < OUT.length; i++) {
    const o = OUT[i].order_blocks, p = OUT[i - 1].order_blocks, dir = dirOf(OUT[i]), prevDir = dirOf(OUT[i - 1]);
    for (const k of ["bias_tp", "bias_tp_last_hit", "bias_tp_just_hit"]) assert.ok(k in o, `${i}: ${k} emitted`);
    if (o.bias_tp !== null) latched++;
    // A bias change resets everything: no last hit, no hit on its first bar.
    if (dir !== prevDir) assert.deepEqual([o.bias_tp_last_hit, o.bias_tp_just_hit], [null, false], `${i}: reset on a bias change`);
    if (dir === 0) assert.equal(o.bias_tp, null, `${i}: no bias, no target`);
    if (o.bias_tp_just_hit) {
      hits++;
      // The hit clears the latch for this bar, records the level, and the bar reached it in the bias direction.
      assert.equal(o.bias_tp, null, `${i}: not re-latched on the hit bar`);
      assert.equal(o.bias_tp_last_hit, p.bias_tp, `${i}: the level hit is the previous bar's latch`);
      assert.equal(dir, prevDir);
      assert.ok(dir === 1 ? BARS[i].high >= o.bias_tp_last_hit : BARS[i].low <= o.bias_tp_last_hit, `${i}: price reached it`);
    }
    if (o.bias_tp_last_hit !== null) {
      afterHit++;
      // Pine 994/999: after a hit, a target at or beyond the hit level is excluded in the same bias.
      if (dir === 1 && o.best_bullish_ob_target) assert.ok(o.best_bullish_ob_target.price > o.bias_tp_last_hit, `${i}: bull target beyond the hit`);
      if (dir === -1 && o.best_bearish_ob_target) assert.ok(o.best_bearish_ob_target.price < o.bias_tp_last_hit, `${i}: bear target beyond the hit`);
    }
    // A latched target changes only to null, or (its OB died) to this bar's own raw target.
    if (p.bias_tp !== null && o.bias_tp !== null && o.bias_tp !== p.bias_tp && dir === prevDir) {
      const raw = dir === 1 ? o.best_bullish_ob_target?.price : o.best_bearish_ob_target?.price;
      assert.equal(o.bias_tp, raw, `${i}: a new latch is the bar's raw target`);
    }
    // Sticky: the latch held while the raw target moved (the reason for the latch).
    const raw = dir === 1 ? o.best_bullish_ob_target?.price : dir === -1 ? o.best_bearish_ob_target?.price : undefined;
    if (o.bias_tp !== null && raw !== undefined && raw !== o.bias_tp) held++;
  }
  assert.ok(latched > 100, `latched on ${latched} bars`);
  assert.ok(held > 0, `held against a moving raw target on ${held} bars`);
  assert.ok(hits >= 1 && afterHit > hits, `hits ${hits}, bars after a hit ${afterHit}: the series reaches the hit path`);
});

test("TL-2 an unconfirmed bar never hits (Pine barstate.isconfirmed); its closed twin does", () => {
  const h = OUT.findIndex((o) => o.order_blocks.bias_tp_just_hit);
  assert.ok(h > 0);
  const live = BARS.slice(0, h + 1).map((b, i) => (i === h ? { ...b, confirmed: false } : b));
  const o = run(live)[h].order_blocks;
  assert.equal(o.bias_tp_just_hit, false);
  assert.equal(o.bias_tp, OUT[h - 1].order_blocks.bias_tp, "the latch stays until the bar closes");
  assert.equal(run(BARS.slice(0, h + 1))[h].order_blocks.bias_tp_just_hit, true);
});

// The lifecycle on crafted inputs (a bull bias aiming at a bearish OB above, a bear bias at a bullish OB below).
const BEAR_OB = { dir: -1, bottom: 110, top: 112 };
const BULL_OB = { dir: 1, bottom: 88, top: 90 };
const bar = (high, low, confirmed = true) => ({ high, low, confirmed });

test("TL-3 a latched target is sticky: a new raw target does not replace it while its OB lives (Pine 1058)", () => {
  const tp = resetBiasTarget(newBiasTarget(), 1);
  assert.equal(stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(105, 104) }), false);
  assert.equal(tp.latched, 110);
  stepBiasTarget(tp, { zones: [BEAR_OB, { dir: -1, bottom: 106, top: 107 }], raw: 106, conflict: false, bar: bar(105, 104) });
  assert.equal(tp.latched, 110, "held; the raw target moved to 106");
});

test("TL-4 the latch dies with its OB and takes the bar's raw target at once (Pine 1040-1051, 1058)", () => {
  const tp = resetBiasTarget(newBiasTarget(), 1);
  stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(105, 104) });
  stepBiasTarget(tp, { zones: [{ dir: -1, bottom: 106, top: 107 }], raw: 106, conflict: false, bar: bar(105, 104) });
  assert.equal(tp.latched, 106);
  // A bullish OB at the level does not keep a bull bias's latch alive: only an opposing OB does.
  stepBiasTarget(tp, { zones: [{ dir: 1, bottom: 105, top: 108 }], raw: null, conflict: false, bar: bar(105, 104) });
  assert.equal(tp.latched, null);
});

test("TL-5 a hit: confirmed bars only, recorded as the last hit, not re-latched on that bar; then targets beyond it only (Pine 994, 999, 1053-1060)", () => {
  const tp = resetBiasTarget(newBiasTarget(), 1);
  stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(105, 104) });
  assert.equal(stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(110.5, 108, false) }), false, "an unconfirmed bar never hits");
  assert.equal(tp.latched, 110);
  assert.equal(stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(110.5, 108) }), true);
  assert.deepEqual([tp.latched, tp.lastHit, tp.reached], [null, 110, true], "not re-latched on the hit bar");
  assert.equal(beyondLastHit(1, 110, tp.lastHit), false, "the level hit is excluded");
  assert.equal(beyondLastHit(1, 109, tp.lastHit), false, "below it too");
  assert.equal(beyondLastHit(1, 115, tp.lastHit), true);
  assert.equal(beyondLastHit(-1, 100, 101), true);
  assert.equal(beyondLastHit(-1, 101, 101), false);
  assert.equal(beyondLastHit(1, 1, null), true, "no hit yet: every target");
  stepBiasTarget(tp, { zones: [{ dir: -1, bottom: 115, top: 116 }], raw: 115, conflict: false, bar: bar(111, 109) });
  assert.deepEqual([tp.latched, tp.lastHit, tp.reached], [115, 110, false], "the next target, beyond the hit");
});

test("TL-6 a bear bias mirrors it; a context conflict latches nothing but keeps an existing latch (Pine 1052, 1058)", () => {
  const tp = resetBiasTarget(newBiasTarget(), -1);
  stepBiasTarget(tp, { zones: [BULL_OB], raw: 90, conflict: true, bar: bar(96, 95) });
  assert.equal(tp.latched, null, "no latch under a conflict");
  stepBiasTarget(tp, { zones: [BULL_OB], raw: 90, conflict: false, bar: bar(96, 95) });
  assert.equal(tp.latched, 90);
  stepBiasTarget(tp, { zones: [BULL_OB], raw: 90, conflict: true, bar: bar(96, 95) });
  assert.equal(tp.latched, 90, "a conflict does not clear the latch");
  assert.equal(stepBiasTarget(tp, { zones: [BULL_OB], raw: 90, conflict: true, bar: bar(93, 89.5) }), true, "and it can still be hit");
  assert.equal(tp.lastHit, 90);
});

test("TL-7 a bias change resets the latch, the last hit and the reached flag (Pine 830-834); the same bias keeps them", () => {
  const tp = resetBiasTarget(newBiasTarget(), 1);
  stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(105, 104) });
  stepBiasTarget(tp, { zones: [BEAR_OB], raw: 110, conflict: false, bar: bar(111, 104) });
  assert.equal(tp.lastHit, 110);
  resetBiasTarget(tp, 1);
  assert.equal(tp.lastHit, 110, "same bias: kept");
  resetBiasTarget(tp, 0);
  assert.deepEqual({ ...tp }, { latched: null, lastHit: null, reached: false, dir: 0 });
});
