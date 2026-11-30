import test from "node:test";
import assert from "node:assert/strict";
import { SHADOW_STUDY_SCHEMA, runPatternShadowStudy } from "../scripts/quant-pattern-shadow-study.mjs";

const M15_MS = 15 * 60_000;
const H1_MS = 3_600_000;

const barMs = (startMs, idx, stepMs, o, h, l, c) => ({
  time: Math.floor((startMs + idx * stepMs) / 1000),
  open_time: new Date(startMs + idx * stepMs).toISOString(),
  close_time: new Date(startMs + (idx + 1) * stepMs).toISOString(),
  open: o, high: h, low: l, close: c, volume: 100
});

test("Shadow Study E2E: causal AMD study yields next-bar trades, stress ladder, and valid ledger_anchor.v1", async () => {
  const startMs = Date.parse("2026-11-16T08:00:00Z");
  const base = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return barMs(startMs, i, M15_MS, 2649.5, 2652.3, 2648.8, 2650.5);
    if (i === 37) return barMs(startMs, i, M15_MS, 2650.5, 2651.2, 2647.7, 2649.5);
    return i % 2 === 0
      ? barMs(startMs, i, M15_MS, 2649.5, 2652.0, 2648.5, 2650.5)
      : barMs(startMs, i, M15_MS, 2650.5, 2651.5, 2648.0, 2649.5);
  });
  const bars = [
    ...base,
    barMs(startMs, 40, M15_MS, 2649.0, 2649.2, 2645.5, 2648.8), // down sweep + reclaim
    barMs(startMs, 41, M15_MS, 2649.0, 2653.0, 2649.0, 2652.8), // MSS + displacement
    barMs(startMs, 42, M15_MS, 2652.8, 2654.0, 2650.5, 2653.6), // FVG -> DISTRIBUTION signal
    barMs(startMs, 43, M15_MS, 2653.6, 2666.0, 2653.0, 2665.0)  // next-bar open 2653.6 hits 2R TP
  ];

  const study = await runPatternShadowStudy({
    bars,
    detector: "amd",
    timeframe: "M15",
    atr: 4.0,
    asOfMs: startMs + 50 * M15_MS,
    gitCommit: "test-commit",
    day: "2026-11-16"
  });

  assert.equal(study.schema, SHADOW_STUDY_SCHEMA);
  assert.equal(study.detector, "amd");
  assert.ok(study.readings_count >= 4);
  assert.equal(study.experiment.trade_count, 1);
  assert.ok(study.experiment.summary.net_r > 0);
  assert.equal(study.experiment.stress_ladder.length, 3);
  assert.equal(study.ledger_verification.valid, true);
  assert.equal(study.ledger_anchor.body.schema, "ledger_anchor.v1");
  assert.equal(study.ledger_anchor.body.ledger, "shadow_amd");
});

test("Shadow Study E2E: causal Harmonic Gartley study simulates post-reversal trade and anchors digest", async () => {
  const startMs = Date.parse("2026-11-10T00:00:00Z");
  const anchors = [[0, 2640], [6, 2600], [14, 2700], [21, 2638.2], [28, 2680], [32, 2655]];
  const bars = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const [i0, p0] = anchors[s];
    const [i1, p1] = anchors[s + 1];
    const steps = i1 - i0;
    for (let k = 0; k < steps; k += 1) {
      const idx = i0 + k;
      const o = p0 + ((p1 - p0) * k) / steps;
      const c = p0 + ((p1 - p0) * (k + 1)) / steps;
      bars.push(barMs(startMs, idx, H1_MS, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c));
    }
  }
  bars.push(barMs(startMs, 32, H1_MS, 2654.9, 2655.1, 2654.8, 2655.0));
  bars[6] = barMs(startMs, 6, H1_MS, 2602, 2603, 2600, 2601);
  bars[14] = barMs(startMs, 14, H1_MS, 2697, 2700, 2696, 2699);
  bars[21] = barMs(startMs, 21, H1_MS, 2640, 2641, 2638.2, 2639);
  bars[28] = barMs(startMs, 28, H1_MS, 2678, 2680, 2677, 2679);
  for (let k = 0; k < 8; k += 1) {
    bars.push(barMs(startMs, 33 + k, H1_MS, 2652 - k * 2, 2653 - k * 2, 2650 - k * 2, 2651 - k * 2));
  }
  bars.push(barMs(startMs, 41, H1_MS, 2632, 2633, 2621.0, 2622.0)); // touch PRZ
  bars.push(barMs(startMs, 42, H1_MS, 2622.0, 2638.0, 2620.5, 2636.0)); // REVERSAL_CONFIRMED
  bars.push(barMs(startMs, 43, H1_MS, 2636.0, 2685.0, 2635.0, 2682.0)); // next-bar follow-through reaches target C=2680

  const study = await runPatternShadowStudy({
    bars,
    detector: "harmonic",
    timeframe: "H1",
    atr: 8.0,
    asOfMs: startMs + 50 * H1_MS,
    gitCommit: "test-commit",
    day: "2026-11-12"
  });

  assert.equal(study.schema, SHADOW_STUDY_SCHEMA);
  assert.equal(study.detector, "harmonic");
  assert.equal(study.experiment.trade_count, 1);
  assert.ok(study.experiment.summary.net_r > 0);
  assert.equal(study.ledger_verification.valid, true);
  assert.equal(study.ledger_anchor.body.schema, "ledger_anchor.v1");
  assert.equal(study.ledger_anchor.body.ledger, "shadow_harmonic");
});
