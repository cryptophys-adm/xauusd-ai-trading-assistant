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
