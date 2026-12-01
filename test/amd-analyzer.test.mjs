import test from "node:test";
import assert from "node:assert/strict";
import { AMD_SCHEMA, analyzeAmd, amdReading, amdBiasFromStrategyDirection } from "../src/amd-analyzer.mjs";
import { verifyNoLookahead } from "../src/quant-dataset.mjs";

const M15_MS = 15 * 60_000;

test("AMD HTF bias maps Strategy Engine LONG/SHORT/NONE values correctly", () => {
  assert.equal(amdBiasFromStrategyDirection("LONG"), "BULLISH");
  assert.equal(amdBiasFromStrategyDirection("SHORT"), "BEARISH");
  assert.equal(amdBiasFromStrategyDirection("NONE"), "NEUTRAL");
  assert.equal(amdBiasFromStrategyDirection(1), "BULLISH");
  assert.equal(amdBiasFromStrategyDirection(-1), "BEARISH");
  assert.equal(amdBiasFromStrategyDirection(0), "NEUTRAL");
  assert.equal(amdBiasFromStrategyDirection(undefined), "NEUTRAL");
});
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
