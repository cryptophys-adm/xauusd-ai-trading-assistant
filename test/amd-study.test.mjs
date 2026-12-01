import test from "node:test";
import assert from "node:assert/strict";
import { AMD_CALIBRATION_SCHEMA, evaluateAmdStudy, generateSeededAmdSmokeBars } from "../scripts/studies/amd/amd-replay.mjs";

test("AMD Study (PR 2): deterministic smoke study preserves chronological IS/OOS, no-lookahead, cost stress, and benchmark comparison", async () => {
  const bars = generateSeededAmdSmokeBars(4, "2026-10-05T00:00:00Z");
  const asOfMs = Date.parse(bars.at(-1).close_time) + 120_000;

  const report = await evaluateAmdStudy({
    bars,
    isRatio: 0.60,
    paramsGrid: { sweepMinAtr: [0.15, 0.25], displacementBodyAtr: [0.65, 0.70] },
    asOfMs,
    dataSource: "synthetic_smoke"
  });

  assert.equal(report.schema, AMD_CALIBRATION_SCHEMA);
  assert.equal(report.data_source, "synthetic_smoke");
  assert.equal(report.no_lookahead.passed, true);
  assert.ok(report.data.is_bars > 0 && report.data.oos_bars > 0);
  assert.equal(report.data.is_bars + report.data.oos_bars, report.data.m15_bars);

  assert.ok(report.out_of_sample.classifier.complete_amd_cycles >= 1);
  assert.ok(report.out_of_sample.summary.count >= 1);
  assert.equal(report.out_of_sample.stress_ladder.length, 3);
  assert.ok("sweep_reversal_oos_benchmark" in report);
  assert.ok(Number.isFinite(report.out_of_sample.summary.net_r));
});

test("AMD Study VAL1 (F): the IS objective reads expectancy_r, so every grid step has a finite best objective", async () => {
  const bars = generateSeededAmdSmokeBars(4, "2026-10-05T00:00:00Z");
  const asOfMs = Date.parse(bars.at(-1).close_time) + 120_000;
  const report = await evaluateAmdStudy({ bars, isRatio: 0.60, paramsGrid: { sweepMinAtr: [0.15, 0.25], displacementBodyAtr: [0.65, 0.70] }, asOfMs, dataSource: "synthetic_smoke" });
  assert.equal(report.parameter_calibration.length, 2);
  for (const p of report.parameter_calibration) assert.ok(Number.isFinite(p.best_objective), `${p.param}: finite objective`);
});

test("AMD Study (#731 follow-up): a complete cycle is counted per box, not only after an ACCUMULATION reading", async () => {
  const { classifierMetrics } = await import("../scripts/studies/amd/amd-replay.mjs");
  // analyzeAmd reports the most progressed box in view, so a fresh box rarely reads ACCUMULATION: the readings go
  // straight to MANIPULATION and DISTRIBUTION. Two boxes reach DISTRIBUTION (one twice), one is only swept.
  const r = (state, box, extra = {}) => ({ state, box, direction: 1, reclaimed: true, mss_confirmed: state === "DISTRIBUTION", session: "LONDON", ...extra });
  const m = classifierMetrics([
    r("MANIPULATION", "a"), r("DISTRIBUTION", "a"), r("DISTRIBUTION", "a"),
    r("MANIPULATION", "b"),
    r("MANIPULATION", "c"), r("DISTRIBUTION", "c"),
    r("DISTRIBUTION", "d", { mss_confirmed: false })
  ]);
  assert.equal(m.complete_amd_cycles, 2, "boxes a and c, each once");
  assert.equal(m.sequence_cycles, 0, "the old count, which needed an ACCUMULATION reading first");
  assert.equal(m.boxes_seen, 4);
});
