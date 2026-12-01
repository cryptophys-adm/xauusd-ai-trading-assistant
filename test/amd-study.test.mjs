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
