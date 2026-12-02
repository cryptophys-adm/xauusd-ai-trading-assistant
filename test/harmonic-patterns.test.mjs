import test from "node:test";
import assert from "node:assert/strict";
import { HARMONIC_SCHEMA, detectHarmonicPatterns, harmonicReading, computePrz, HARMONIC_PROFILES } from "../src/harmonic-patterns.mjs";
import { verifyNoLookahead } from "../src/quant-dataset.mjs";

const H1_MS = 3_600_000;
const bar = (idx, o, h, l, c) => ({
  open_time: new Date(Date.parse("2026-11-10T00:00:00Z") + idx * H1_MS).toISOString(),
  open: o, high: h, low: l, close: c
});

/** Builds an exact linear price path connecting anchor `(idx, close)` milestones with explicit wicks. */
function pathFromAnchors(anchors) {
  const out = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const [i0, p0] = anchors[s];
    const [i1, p1] = anchors[s + 1];
    const steps = i1 - i0;
    for (let k = 0; k < steps; k += 1) {
      const idx = i0 + k;
      const cur = p0 + ((p1 - p0) * k) / steps;
      const nxt = p0 + ((p1 - p0) * (k + 1)) / steps;
      const o = cur;
      const c = nxt;
      const hi = Math.max(o, c) + (idx === i0 ? 0.0 : 0.2);
      const lo = Math.min(o, c) - (idx === i0 ? 0.0 : 0.2);
      out.push(bar(idx, o, hi, lo, c));
    }
  }
  const [lastIdx, lastP] = anchors.at(-1);
  out.push(bar(lastIdx, lastP - 0.1, lastP + 0.1, lastP - 0.1, lastP));
  return out;
}

test("Harmonic: returns insufficient_data when series shorter than minBars", () => {
  const res = detectHarmonicPatterns([bar(0, 2600, 2605, 2595, 2602)], { minBars: 40 });
  assert.equal(res.schema, HARMONIC_SCHEMA);
  assert.equal(res.status, "insufficient_data");
  assert.deepEqual(res.patterns, []);
});

test("Harmonic: Bullish Gartley progresses PRZ_PROJECTED -> D_IN_PRZ -> REVERSAL_CONFIRMED (never premature) & price-free summary", () => {
  // Exact Bullish Gartley geometry:
  // X=2600 @ idx 6, A=2700 @ idx 14 (+100), B=2638.2 @ idx 21 (AB/XA = 0.618), C=2680 @ idx 28 (BC/AB = 0.676), PRZ around D ≈ 2621.4 (AD/XA = 0.786)
  // C is confirmed with k=2 at idx 30; keep post-C pullback above PRZ until idx 34, touch PRZ at idx 35, confirm reversal at idx 36.
  const baseAnchors = [
    [0, 2640], [6, 2600], [14, 2700], [21, 2638.2], [28, 2680], [32, 2655]
  ];
  const xabc = pathFromAnchors(baseAnchors);
  // Ensure clean pivot extremes at exact indices for k=2 zigzag
  xabc[6] = bar(6, 2602, 2603, 2600, 2601);
  xabc[14] = bar(14, 2697, 2700, 2696, 2699);
  xabc[21] = bar(21, 2640, 2641, 2638.2, 2639);
  xabc[28] = bar(28, 2678, 2680, 2677, 2679);

  // Add gentle bars 33..41 still heading toward PRZ (~2621.4), ending before touch
  const approach = [
    ...xabc,
    ...Array.from({ length: 8 }, (_, k) => bar(33 + k, 2652 - k * 2, 2653 - k * 2, 2650 - k * 2, 2651 - k * 2))
  ];
  const rProj = detectHarmonicPatterns(approach, { timeframe: "H1", atr: 8, scales: [2] });
  const gProj = rProj.patterns.find((p) => p.pattern === "gartley" && p.direction === 1);
  assert.ok(gProj, "Gartley projected before PRZ touch");
  assert.equal(gProj.state, "PRZ_PROJECTED");
  assert.ok(gProj.confirmed_c_index <= approach.length - 1);

  // Touch PRZ cleanly at idx 41 without reversal close -> MUST be D_IN_PRZ, NEVER REVERSAL_CONFIRMED
  const inPrz = [
    ...approach,
    bar(41, 2632, 2633, 2621.0, 2622.0)
  ];
  const gTouch = detectHarmonicPatterns(inPrz, { timeframe: "H1", atr: 8, scales: [2] }).patterns.find((p) => p.pattern === "gartley");
  assert.equal(gTouch.state, "D_IN_PRZ");

  // Next closed candle reclaims strongly upward above prz_mid -> REVERSAL_CONFIRMED
  const confirmed = [
    ...inPrz,
    bar(42, 2622.0, 2638.0, 2620.5, 2636.0)
  ];
  const rConf = detectHarmonicPatterns(confirmed, { timeframe: "H1", atr: 8, scales: [2] });
  const gConf = rConf.patterns.find((p) => p.pattern === "gartley");
  assert.equal(gConf.state, "REVERSAL_CONFIRMED");
  assert.ok(gConf.geometry_score > 0.7);
  assert.ok(gConf.reversal_confirmation_score > 0.7);

  // Verify price-free reading omits raw prices & points
  const pub = harmonicReading(rConf);
  const pubJson = JSON.stringify(pub);
  assert.doesNotMatch(pubJson, /"prz_low"|"prz_high"|"prz_mid"|"x_idx"|"X"|"D"/);

  // Verify zero lookahead along progression
  const nla = verifyNoLookahead(
    confirmed,
    (series) => series.map((_, i) => {
      if (i < 39) return "insufficient_data";
      const det = detectHarmonicPatterns(series.slice(0, i + 1), { timeframe: "H1", atr: 8, scales: [2] });
      return det.patterns.find((p) => p.pattern === "gartley")?.state ?? "none";
    }),
    { warmup: 39 }
  );
  assert.equal(nla.passed, true);
});

test("Harmonic: Bearish Bat geometry, 3-projection PRZ, and INVALIDATED on X breach", () => {
  // Bearish Bat: X=2700 @ 6, A=2600 @ 14, B=2645 @ 21 (AB/XA = 0.45), C=2615 @ 28 (BC/AB = 0.667), PRZ near 2688.6
  const prz = computePrz(2700, 2600, 2645, 2615, -1, HARMONIC_PROFILES.bat, 8);
  assert.ok(prz.prz_high <= 2700 && prz.prz_low < prz.prz_high);
  assert.ok(Math.abs(prz.projections.d_xa - 2688.6) < 0.1);

  const anchors = [[0, 2650], [6, 2700], [14, 2600], [21, 2645], [28, 2615], [32, 2650]];
  const bars = pathFromAnchors(anchors);
  bars[6] = bar(6, 2698, 2700, 2697, 2699);
  bars[14] = bar(14, 2603, 2604, 2600, 2602);
  bars[21] = bar(21, 2643, 2645, 2642, 2644);
  bars[28] = bar(28, 2617, 2618, 2615, 2616);

  const proj = [
    ...bars,
    ...Array.from({ length: 8 }, (_, k) => bar(33 + k, 2648 + k * 0.5, 2650 + k * 0.5, 2647 + k * 0.5, 2649 + k * 0.5))
  ];
  const batProj = detectHarmonicPatterns(proj, { timeframe: "H1", atr: 8, scales: [2] }).patterns.find((p) => p.pattern === "bat" && p.direction === -1);
  assert.ok(batProj, "Bearish Bat detected");
  assert.equal(batProj.state, "PRZ_PROJECTED");

  // Closed bar breaks above X (2700) + 0.1*8 = 2700.8 -> INVALIDATED
  const inv = [...proj, bar(41, 2695, 2705, 2694, 2704)];
  const batInv = detectHarmonicPatterns(inv, { timeframe: "H1", atr: 8, scales: [2] }).patterns.find((p) => p.pattern === "bat" && p.direction === -1);
  assert.equal(batInv.state, "INVALIDATED");
});

test("Harmonic (#723 review): separated D projections never make their gap a PRZ", () => {
  // the Bearish Bat above: AD/XA band 2683.6-2693.6, BC projection 2678.5, ABCD 2660 (both beyond the tolerance of 5)
  const prz = computePrz(2700, 2600, 2645, 2615, -1, HARMONIC_PROFILES.bat, 8);
  assert.deepEqual([prz.prz_low, prz.prz_high], [2683.6, 2693.6]);
  assert.equal(prz.confluent_projections, 0);
  assert.equal(prz.disjoint_projections, true);
  assert.ok(!(2670 >= prz.prz_low && 2670 <= prz.prz_high), "a candle in the old 2660-2683.6 gap is not in the PRZ");
  // a projection within the tolerance widens the band and counts as confluence
  const tight = computePrz(2700, 2600, 2645, 2612, -1, HARMONIC_PROFILES.bat, 8);
  assert.ok(tight.confluent_projections >= 1, JSON.stringify(tight));
  assert.ok(tight.prz_low <= Math.min(2683.6, tight.projections.d_bc) + 1e-9);
});

test("Harmonic Phase 2: Butterfly & Crab project PRZ beyond X (d_beyond_x=true)", () => {
  assert.deepEqual(Object.keys(HARMONIC_PROFILES).sort(), [
    "bat", "butterfly", "crab", "cypher", "deep_crab", "gartley", "shark"
  ]);
  // Bullish Butterfly: X=2600, A=2700, B=2621.4 (0.786), C=2675 (BC/AB=0.682) -> AD_XA 1.272 => PRZ near 2572.8 (< X)
  const bPrz = computePrz(2600, 2700, 2621.4, 2675, 1, HARMONIC_PROFILES.butterfly, 8);
  assert.ok(bPrz.prz_high < 2600, "Butterfly PRZ extends below X without clamping");
  assert.ok(Math.abs(bPrz.projections.d_xa - 2572.8) < 0.2);

  // Bullish Butterfly full bar path + D_IN_PRZ beyond X + REVERSAL_CONFIRMED + zero lookahead
  const bars = pathFromAnchors([[0, 2640], [6, 2600], [14, 2700], [21, 2621.4], [28, 2675], [34, 2605]]);
  bars[6] = bar(6, 2602, 2603, 2600, 2601);
  bars[14] = bar(14, 2697, 2700, 2696, 2699);
  bars[21] = bar(21, 2623, 2624, 2621.4, 2622);
  bars[28] = bar(28, 2673, 2675, 2672, 2674);
  const full = [
    ...bars,
    ...Array.from({ length: 6 }, (_, k) => bar(35 + k, 2604 - k * 3, 2605 - k * 3, 2602 - k * 3, 2603 - k * 3)),
    bar(41, 2588, 2589, 2570.0, 2572.5),
    bar(42, 2572.5, 2592.0, 2571.0, 2590.0)
  ];
  const det = detectHarmonicPatterns(full, { timeframe: "H1", atr: 8, scales: [2], profiles: ["butterfly", "crab", "deep_crab"] });
  const bFly = det.patterns.find((p) => p.pattern === "butterfly" && p.direction === 1);
  assert.ok(bFly, "Butterfly detected");
  assert.equal(bFly.state, "REVERSAL_CONFIRMED");
  const nla = verifyNoLookahead(
    full,
    (s) => s.map((_, i) => i < 39 ? "insufficient_data" : (detectHarmonicPatterns(s.slice(0, i + 1), { timeframe: "H1", atr: 8, scales: [2], profiles: ["butterfly"] }).patterns[0]?.state ?? "none")),
    { warmup: 39 }
  );
  assert.equal(nla.passed, true);

  // Crab: X=2600, A=2700, B=2650 (0.50), C=2680 (0.60) -> AD 1.618 => 2538.2
  const crabPrz = computePrz(2600, 2700, 2650, 2680, 1, HARMONIC_PROFILES.crab, 8);
  assert.ok(crabPrz.prz_high < 2600 && Math.abs(crabPrz.projections.d_xa - 2538.2) < 0.2);
});

test("Harmonic Phase 2: Cypher & Shark support C beyond A (c_beyond_a=true) with CD/XC PRZ", () => {
  // Bullish Cypher: X=2600 @ 6, A=2700 @ 14, B=2650 @ 21 (AB/XA=0.50), C=2727.2 @ 28 (XC/XA=1.272), CD/XC=0.786 => D ~ 2627.2
  const bars = pathFromAnchors([[0, 2640], [6, 2600], [14, 2700], [21, 2650], [28, 2727.2], [33, 2680]]);
  bars[6] = bar(6, 2602, 2603, 2600, 2601);
  bars[14] = bar(14, 2697, 2700, 2696, 2699);
  bars[21] = bar(21, 2652, 2653, 2650, 2651);
  bars[28] = bar(28, 2724, 2727.2, 2723, 2726);
  const full = [
    ...bars,
    ...Array.from({ length: 7 }, (_, k) => bar(34 + k, 2678 - k * 3, 2679 - k * 3, 2676 - k * 3, 2677 - k * 3)),
    bar(41, 2642, 2643, 2626.0, 2628.0),
    bar(42, 2628.0, 2648.0, 2627.0, 2646.0)
  ];
  const det = detectHarmonicPatterns(full, { timeframe: "H1", atr: 8, scales: [2], profiles: ["cypher", "shark"] });
  const cypher = det.patterns.find((p) => p.pattern === "cypher" && p.direction === 1);
  assert.ok(cypher, "Bullish Cypher detected when C > A");
  assert.ok(cypher.ratios.xc_xa >= 1.2 && cypher.ratios.xc_xa <= 1.35);
  assert.equal(cypher.state, "REVERSAL_CONFIRMED");
  const pubJson = JSON.stringify(harmonicReading(det));
  assert.doesNotMatch(pubJson, /"prz_low"|"prz_high"|"prz_mid"|"X"|"D"/);

  // Shark: AB/XA=0.50, XC/XA=1.272, CD/XC=0.886 -> D ~ 2614.5
  const sPrz = computePrz(2600, 2700, 2650, 2727.2, 1, HARMONIC_PROFILES.shark, 8);
  assert.ok(Math.abs(sPrz.projections.d_xa - 2614.5) < 0.2);
});

test("Harmonic (issue 710 validation): D's bar, the confirmation bar, CD/BC and the invalidation rule are returned", async () => {
  const { harmonicInvalidation, INVALIDATION_ATR, BC_AB_IDEAL } = await import("../src/harmonic-patterns.mjs");
  // the Bullish Gartley above: D (the PRZ touch, low 2621.0) at 41, an inside bar at 42, the reversal confirmed at 43
  const xabc = pathFromAnchors([[0, 2640], [6, 2600], [14, 2700], [21, 2638.2], [28, 2680], [32, 2655]]);
  xabc[6] = bar(6, 2602, 2603, 2600, 2601);
  xabc[14] = bar(14, 2697, 2700, 2696, 2699);
  xabc[21] = bar(21, 2640, 2641, 2638.2, 2639);
  xabc[28] = bar(28, 2678, 2680, 2677, 2679);
  const approach = [...xabc, ...Array.from({ length: 8 }, (_, k) => bar(33 + k, 2652 - k * 2, 2653 - k * 2, 2650 - k * 2, 2651 - k * 2))];
  const series = [...approach, bar(41, 2632, 2633, 2621.0, 2622.0), bar(42, 2622.5, 2626, 2621.6, 2623.0), bar(43, 2623.0, 2638.0, 2622.5, 2636.0)];
  const det = detectHarmonicPatterns(series, { timeframe: "H1", atr: 8, scales: [2] });
  assert.equal(det.atr, 8, "the ATR the rules used");
  const g = det.patterns.find((p) => p.pattern === "gartley" && p.direction === 1);
  assert.equal(g.state, "REVERSAL_CONFIRMED");
  assert.deepEqual([g.points.d_idx, g.confirmation_index, g.points.D], [41, 43, 2621.0]);
  assert.equal(g.ratios.cd_bc, Math.round((Math.abs(g.points.C - g.points.D) / Math.abs(g.points.C - g.points.B)) * 10000) / 10000);
  assert.deepEqual(g.invalidation, { basis: "x", atr_buffer: 0.1, level: Math.round((g.points.X - 0.1 * 8) * 10000) / 10000 });
  const rule = harmonicInvalidation(HARMONIC_PROFILES.gartley, 1, g.points.X, g.prz, 8);
  assert.deepEqual(g.invalidation, { ...rule, level: Math.round(rule.level * 10000) / 10000 });
  assert.deepEqual(INVALIDATION_ATR, { x: 0.1, outer_prz: 0.25 });
  assert.equal(BC_AB_IDEAL, 0.618);
  // before D: no D bar, no confirmation, no CD/BC
  const proj = detectHarmonicPatterns(approach, { timeframe: "H1", atr: 8, scales: [2] }).patterns.find((p) => p.pattern === "gartley");
  assert.equal(proj.state, "PRZ_PROJECTED");
  assert.deepEqual([proj.points.d_idx, proj.confirmation_index, proj.ratios.cd_bc], [null, null, null]);
  // D in the PRZ, not confirmed: D's bar, no confirmation bar; D moves to a new extreme's bar once C is confirmed
  const inPrz = detectHarmonicPatterns([...approach, bar(41, 2632, 2633, 2621.0, 2622.0), bar(42, 2621.5, 2622, 2619.5, 2620.0)], { timeframe: "H1", atr: 8, scales: [2] }).patterns.find((p) => p.pattern === "gartley");
  assert.equal(inPrz.state, "D_IN_PRZ");
  assert.deepEqual([inPrz.points.d_idx, inPrz.points.D, inPrz.confirmation_index], [42, 2619.5, null]);
  // the D-beyond-X rule: the outer PRZ edge ± 0.25 ATR (bullish: prz_low − 0.25 ATR; bearish: prz_high + 0.25 ATR)
  const prz = { prz_low: 2570, prz_high: 2580 };
  assert.deepEqual(harmonicInvalidation(HARMONIC_PROFILES.butterfly, 1, 2600, prz, 8), { basis: "outer_prz", atr_buffer: 0.25, level: 2568 });
  assert.deepEqual(harmonicInvalidation(HARMONIC_PROFILES.shark, -1, 2600, prz, 8), { basis: "outer_prz", atr_buffer: 0.25, level: 2582 });
  assert.deepEqual(harmonicInvalidation(HARMONIC_PROFILES.bat, -1, 2700, prz, 8), { basis: "x", atr_buffer: 0.1, level: 2700.8 });
  // the Butterfly above invalidates on exactly that level: a close 0.01 inside holds, 0.01 beyond invalidates
  const flyBars = pathFromAnchors([[0, 2640], [6, 2600], [14, 2700], [21, 2621.4], [28, 2675], [34, 2605]]);
  flyBars[6] = bar(6, 2602, 2603, 2600, 2601);
  flyBars[14] = bar(14, 2697, 2700, 2696, 2699);
  flyBars[21] = bar(21, 2623, 2624, 2621.4, 2622);
  flyBars[28] = bar(28, 2673, 2675, 2672, 2674);
  const flyBase = [...flyBars, ...Array.from({ length: 6 }, (_, k) => bar(35 + k, 2604 - k * 3, 2605 - k * 3, 2602 - k * 3, 2603 - k * 3))];
  const fly = detectHarmonicPatterns(flyBase, { timeframe: "H1", atr: 8, scales: [2], profiles: ["butterfly"] }).patterns.find((p) => p.direction === 1);
  const lvl = fly.prz.prz_low - 0.25 * 8;
  assert.equal(fly.invalidation.level, Math.round(lvl * 10000) / 10000);
  const at = (close) => detectHarmonicPatterns([...flyBase, bar(41, close + 1, close + 2, close - 1, close)], { timeframe: "H1", atr: 8, scales: [2], profiles: ["butterfly"] }).patterns.find((p) => p.direction === 1).state;
  assert.notEqual(at(lvl + 0.01), "INVALIDATED");
  assert.equal(at(lvl - 0.01), "INVALIDATED");
});
