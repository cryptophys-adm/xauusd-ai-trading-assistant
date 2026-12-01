import test from "node:test";
import assert from "node:assert/strict";
import { AMD_SCHEMA, AMD_DEFAULTS, analyzeAmd, amdReading, evaluateBox } from "../src/amd-analyzer.mjs";
import { verifyNoLookahead } from "../src/quant-dataset.mjs";

const M15_MS = 15 * 60_000;
const bar = (idx, o, h, l, c) => ({
  open_time: new Date(Date.parse("2026-11-16T00:00:00Z") + idx * M15_MS).toISOString(),
  open: o, high: h, low: l, close: c
});

function buildAccumulationBars(count = 40, base = 2650) {
  // Tight ~4-point oscillation around 2650 (with clear distinct internal swings at index 36 high & 37 low)
  return Array.from({ length: count }, (_, i) => {
    if (i === 36) return bar(i, base - 0.5, base + 2.3, base - 1.2, base + 0.5);
    if (i === 37) return bar(i, base + 0.5, base + 1.2, base - 2.3, base - 0.5);
    const up = i % 2 === 0;
    return up ? bar(i, base - 0.5, base + 2.0, base - 1.5, base + 0.5) : bar(i, base + 0.5, base + 1.5, base - 2.0, base - 0.5);
  });
}

test("AMD: returns INSUFFICIENT_DATA below minBars and ACCUMULATION inside tight box", () => {
  assert.equal(analyzeAmd(buildAccumulationBars(20)).state, "INSUFFICIENT_DATA");
  const acc = analyzeAmd(buildAccumulationBars(40), { atr15: 4.0, atr1h: 8.0 });
  assert.equal(acc.schema, AMD_SCHEMA);
  assert.equal(acc.state, "ACCUMULATION");
  assert.equal(acc.direction, 0);
  assert.ok(acc.accumulation.range_width_atr >= 0.3 && acc.accumulation.range_width_atr <= 1.8);
});

test("AMD: detects Bullish Distribution (Accumulation -> Down Sweep + Reclaim -> Opposing MSS + Displacement + FVG)", () => {
  const base = buildAccumulationBars(40, 2650);
  // Prior internal swing high inside box at idx 36 (high 2652.0); boxes high=2652.0, low=2648.0
  // idx 40: downward sweep below 2648.0 -> low=2645.5 (depth = 2.5 / 4 = 0.625 ATR), wick reclaim closes 2648.8
  // idx 41: displacement impulse up -> open 2649.0, low 2649.0, close 2652.8 (> 2652.0 swing high), high 2653.0
  // idx 42: bullish follow-through forming 3-candle FVG with idx 40 (high[40]=2649.2 < low[42]=2650.5)
  const bars = [
    ...base,
    bar(40, 2649.0, 2649.2, 2645.5, 2648.8),
    bar(41, 2649.0, 2653.0, 2649.0, 2652.8),
    bar(42, 2652.8, 2654.0, 2650.5, 2653.6)
  ];
  const res = analyzeAmd(bars, { atr15: 4.0, atr1h: 8.0, htfBias: "BULLISH", corroboration: { gmi_absorption: true } });
  assert.equal(res.state, "DISTRIBUTION");
  assert.equal(res.direction, 1);
  assert.equal(res.manipulation.reclaimed, true);
  assert.equal(res.distribution.mss_confirmed, true);
  assert.ok(res.distribution.fvg_box);
  assert.ok(res.score >= 0.8);

  const summary = amdReading(res);
  assert.equal(summary.direction_label, "BULLISH");
  const jsonText = JSON.stringify(summary);
  assert.doesNotMatch(jsonText, /"draw_target"|"extreme_price"|"acc_high"|"acc_low"|"fvg_box"/);
});

test("AMD: detects Symmetric Bearish Distribution and INVALIDATED on runaway breakdown", () => {
  const base = buildAccumulationBars(40, 2650);
  const bearishBars = [
    ...base,
    bar(40, 2651.0, 2654.5, 2650.8, 2651.2), // sweep up to 2654.5, reclaim close 2651.2
    bar(41, 2651.0, 2651.1, 2647.0, 2647.2), // bearish displacement + MSS below 2648.0
    bar(42, 2647.2, 2649.2, 2646.0, 2646.5)  // bearish FVG gap [2649.2, 2650.8]
  ];
  const bearRes = analyzeAmd(bearishBars, { atr15: 4.0, atr1h: 8.0 });
  assert.equal(bearRes.state, "DISTRIBUTION");
  assert.equal(bearRes.direction, -1);

  const invalidatedBars = [
    ...base,
    bar(40, 2648.0, 2648.2, 2645.5, 2646.0),
    bar(41, 2646.0, 2646.2, 2636.0, 2636.5) // runaway breakdown (> sweepMaxAtr 2.5 ATR)
  ];
  const invRes = analyzeAmd(invalidatedBars, { atr15: 4.0, atr1h: 8.0 });
  assert.equal(invRes.state, "INVALIDATED");

  // Failed reclaim within reclaimMaxBars (6 bars without closing back inside)
  const noReclaimBars = [
    ...base,
    bar(40, 2648.0, 2648.2, 2645.5, 2646.0),
    ...Array.from({ length: 6 }, (_, k) => bar(41 + k, 2646.0, 2646.8, 2645.6, 2646.1))
  ];
  assert.equal(analyzeAmd(noReclaimBars, { atr15: 4.0, atr1h: 8.0 }).state, "INVALIDATED");
});

test("AMD: point-in-time evaluation passes strict verifyNoLookahead", () => {
  const bars = [
    ...buildAccumulationBars(40, 2650),
    bar(40, 2649.0, 2649.2, 2645.5, 2648.8),
    bar(41, 2649.0, 2653.0, 2649.0, 2652.8),
    bar(42, 2652.8, 2654.0, 2650.5, 2653.6)
  ];
  const check = verifyNoLookahead(
    bars,
    (series) => series.map((_, i) => analyzeAmd(series.slice(0, i + 1), { atr15: 4.0, atr1h: 8.0 }).state),
    { warmup: 39 }
  );
  assert.equal(check.passed, true);
  assert.equal(check.checked, 4);
});

test("AMD (#722 review): a box expires at its sweep deadline; the distribution FVG is searched only from the reclaim leg", () => {
  const box = { start_idx: 0, end_idx: 9, acc_high: 2652, acc_low: 2648, compression_er: 0.2, touches_top: 2, touches_bottom: 2, range_width_atr: 1 };
  const inside = (i) => bar(i, 2650, 2651, 2649, 2650.2);
  // no sweep within maxBoxWaitBars (20) after the box; a sweep and reclaim 26 bars later is not this box's
  const late = [...Array.from({ length: 35 }, (_, i) => inside(i)), bar(35, 2649, 2649.2, 2645.5, 2648.8)];
  const expired = evaluateBox(late, box, 4, "NEUTRAL", {}, { ...AMD_DEFAULTS });
  assert.equal(expired.state, "EXPIRED");
  assert.equal(expired.manipulation, null);
  // within the deadline the same sweep is the box's manipulation
  const early = [...Array.from({ length: 15 }, (_, i) => inside(i)), bar(15, 2649, 2649.2, 2645.5, 2648.8)];
  assert.equal(evaluateBox(early, box, 4, "NEUTRAL", {}, { ...AMD_DEFAULTS }).manipulation?.sweep_idx, 15);

  // a bullish gap formed while price is still below the box (bars 11-13), then the reclaim at 14
  const leg = [...Array.from({ length: 10 }, (_, i) => inside(i)),
    bar(10, 2649, 2649.5, 2640, 2641),
    bar(11, 2641, 2642, 2640.5, 2641.5),
    bar(12, 2641.5, 2647, 2641.5, 2646.8),
    bar(13, 2646.8, 2647.5, 2644, 2647.2),
    bar(14, 2647.2, 2650.5, 2647, 2650.2),
    bar(15, 2650.2, 2651, 2649.5, 2650.6)];
  const r = evaluateBox(leg, box, 4, "NEUTRAL", {}, { ...AMD_DEFAULTS });
  assert.equal(r.manipulation.reclaim_idx, 14);
  const fvg = r.distribution?.fvg_box ?? null;
  if (fvg) assert.ok(fvg.idx - 1 >= r.manipulation.reclaim_idx, `the FVG's displacement bar is the reclaim or later: ${JSON.stringify(fvg)}`);
  assert.notDeepEqual(fvg && { low: fvg.low, high: fvg.high }, { low: 2642, high: 2644 }, "never the gap formed outside the box");
});
