import test from "node:test";
import assert from "node:assert/strict";
import { EXPERIMENT_SCHEMA, runQuantExperiment } from "../scripts/quant-replay-cli.mjs";

const M15_MS = 15 * 60_000;

test("Q3: runQuantExperiment builds immutable dataset manifest and monotonic stress ladder", async () => {
  const startMs = Date.parse("2026-11-16T08:00:00Z");
  const bars = Array.from({ length: 12 }, (_, i) => {
    const tMs = startMs + i * M15_MS;
    const o = 2650 + i * 0.5;
    return {
      open_time: new Date(tMs).toISOString(),
      close_time: new Date(tMs + M15_MS).toISOString(),
      open: o,
      high: o + 2,
      low: o - 1,
      close: o + 1,
      volume: 100
    };
  });
  const trades = [
    { side: "BUY", entry: 2651, exit: 2657, stop: 2647, lots: 0.1, open_ms: startMs + M15_MS, close_ms: startMs + 3 * M15_MS, regime: "normal-trending", session: "london" },
    { side: "SELL", entry: 2658, exit: 2660, stop: 2662, lots: 0.1, open_ms: startMs + 4 * M15_MS, close_ms: startMs + 6 * M15_MS, regime: "normal-ranging", session: "new_york" }
  ];

  const r1 = await runQuantExperiment({ bars, trades, strategyId: "test_strat", gitCommit: "abc123", asOfMs: startMs + 20 * M15_MS });
  const r2 = await runQuantExperiment({ bars, trades, strategyId: "test_strat", gitCommit: "abc123", asOfMs: startMs + 20 * M15_MS });

  assert.equal(r1.schema, EXPERIMENT_SCHEMA);
  assert.equal(r1.experiment_id, r2.experiment_id);
  assert.equal(r1.dataset.dataset_sha256, r2.dataset.dataset_sha256);
  assert.equal(r1.trade_count, 2);
  assert.equal(r1.stress_ladder.length, 3);
  assert.ok(r1.stress_ladder[0].summary.net_r > r1.stress_ladder[1].summary.net_r);
  assert.ok(r1.stress_ladder[1].summary.net_r > r1.stress_ladder[2].summary.net_r);

  // the #721 review (P2): different trades, or custom costs under the same model id, give a different experiment_id
  const asOfMs = startMs + 20 * M15_MS;
  const otherTrades = [{ ...trades[0], exit: 2655 }, trades[1]];
  const r3 = await runQuantExperiment({ bars, trades: otherTrades, strategyId: "test_strat", gitCommit: "abc123", asOfMs });
  assert.equal(r3.trade_count, r1.trade_count);
  assert.notEqual(r3.experiment_id, r1.experiment_id, "same count, different trades");
  const { DEFAULT_REALISTIC_COST_MODEL } = await import("../src/quant-cost-model.mjs");
  const r4 = await runQuantExperiment({ bars, trades, strategyId: "test_strat", gitCommit: "abc123", asOfMs, costModel: { ...DEFAULT_REALISTIC_COST_MODEL, commission_per_lot: 99 } });
  assert.notEqual(r4.experiment_id, r1.experiment_id, "same model id, different cost settings");
});
