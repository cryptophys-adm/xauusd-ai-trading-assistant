import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  TREND_SIGNALS_VERSION,
  TREND_SIGNALS_MIN_BARS,
  trendSignalsMode,
  linearRegressionR2,
  wilderRsiSeries,
  computeTrendSignals,
  trendSignalsReading,
  evaluateTrendConfirmationCandidate,
} from "../src/trend-signals.mjs";
import {
  generateSyntheticBars,
  runTrendSignalsStudy,
} from "../scripts/trend-signals-study.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";

function makeLinearTrendBars(count, start = 2500, step = 1.5, t0 = Date.UTC(2026, 9, 1)) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const open = start + i * step;
    const close = open + step;
    bars.push({
      open_time: t0 + i * 15 * 60_000,
      close_time: t0 + (i + 1) * 15 * 60_000,
      open,
      high: Math.max(open, close) + 1.0,
      low: Math.min(open, close) - 1.0,
      close,
    });
  }
  return bars;
}

test("TS1-1: trendSignalsMode defaults to off and accepts off/record/on case-insensitively", () => {
  assert.equal(trendSignalsMode({}), "off");
  assert.equal(trendSignalsMode({ TREND_SIGNALS_MODE: "record" }), "record");
  assert.equal(trendSignalsMode({ TREND_SIGNALS_MODE: "ON" }), "on");
  assert.equal(trendSignalsMode({ TREND_SIGNALS_MODE: "invalid" }), "off");
});

test("TS1-2: computeTrendSignals returns insufficient_bars when fewer than 220 closed bars", () => {
  const res = computeTrendSignals(makeLinearTrendBars(TREND_SIGNALS_MIN_BARS - 1));
  assert.equal(res.schema, TREND_SIGNALS_VERSION);
  assert.equal(res.available, false);
  assert.equal(res.reason, "insufficient_bars");
});

test("TS1-3: closed-bar filter prevents lookahead (future bar mutations never change output at nowMs)", () => {
  const bars = generateSyntheticBars(300, 7);
  const cutoffIdx = 260;
  const nowMs = bars[cutoffIdx].close_time;

  const base = computeTrendSignals(bars, { nowMs, timeframe: "15m" });
  assert.equal(base.available, true);
  assert.equal(base.bar_count, cutoffIdx + 1);

  const mutated = bars.map((b, i) =>
    i > cutoffIdx
      ? { ...b, open: b.open * 3, high: b.high * 3, low: b.low * 0.2, close: b.close * 2.5 }
      : b,
  );
  const after = computeTrendSignals(mutated, { nowMs, timeframe: "15m" });
  assert.deepEqual(after, base);
});

test("TS1-4: 1.9x ATR(7) flip triangles, 50-bar basis grading (2 vs 3 + upgrade) and native +/-1 grading", () => {
  // Steady downtrend followed by a sharp bullish reversal bar below basis50, then crossing above basis50
  const bars = makeLinearTrendBars(250, 3000, -1.2);
  const lastClose = bars.at(-1).close;
  const tLast = bars.at(-1).close_time;

  // Bar 250: sharp rally triggers bullish flip while still below basis50 (grade_base = 2)
  const bFlip = {
    open_time: tLast,
    close_time: tLast + 15 * 60_000,
    open: lastClose,
    high: lastClose + 16,
    low: lastClose - 1,
    close: lastClose + 15,
  };
  const atFlip = computeTrendSignals([...bars, bFlip]);
  assert.equal(atFlip.available, true);
  assert.equal(atFlip.signal_dir, 1);
  assert.equal(atFlip.flipped_on_bar, true);
  assert.equal(atFlip.bars_since_flip, 0);
  assert.equal(atFlip.grade_base, 2);
  assert.equal(atFlip.signal_grade, 2);

  // Native Cryptophys grading +1 (confirmed) and -1 (opposing key zone < 0.75 ATR)
  const plusOne = computeTrendSignals([...bars, bFlip], { ctx: { gmi_absorption_dir: 1 } });
  assert.equal(plusOne.signal_grade, 3);
  const minusOne = computeTrendSignals([...bars, bFlip], { ctx: { opposing_key_zone_atr: 0.4 } });
  assert.equal(minusOne.signal_grade, 1);

  // Bar 251: close pushes clearly above basis50 without flipping -> signal_upgrade (2 -> 3)
  const bUpgrade = {
    open_time: bFlip.close_time,
    close_time: bFlip.close_time + 15 * 60_000,
    open: bFlip.close,
    high: atFlip.basis50 + 30,
    low: bFlip.close - 1,
    close: atFlip.basis50 + 25,
  };
  const atUpgrade = computeTrendSignals([...bars, bFlip, bUpgrade]);
  assert.equal(atUpgrade.signal_dir, 1);
  assert.equal(atUpgrade.flipped_on_bar, false);
  assert.equal(atUpgrade.grade_base, 3);
  assert.equal(atUpgrade.signal_upgrade, true);
});

test("TS1-5: 4 overlays, Adaptive Trail buffer_edge, overlay_alignment (0..4) and flip_dots", () => {
  const up = makeLinearTrendBars(260, 2400, 1.5);
  const res = computeTrendSignals(up, { timeframe: "15m" });
  assert.equal(res.available, true);
  assert.equal(res.signal_dir, 1);
  assert.equal(res.overlay_alignment, 4);
  assert.equal(res.overlays.adaptive_trail.direction, 1);
  assert.ok(res.overlays.adaptive_trail.buffer_edge > res.overlays.adaptive_trail.value);
  assert.equal(res.overlays.trend_stepper.direction, 1);
  assert.equal(res.overlays.trend_keel.direction, 1);
  assert.equal(res.overlays.trail_cloud.direction, 1);
});

test("TS1-6: R^2(72) trend strength, Reversion Ladder zones, and Wilder RSI(12) Exit Cross (+)", () => {
  const linear = Array.from({ length: 72 }, (_, i) => 2500 + i * 2);
  assert.ok(linearRegressionR2(linear, 72) > 0.9999);

  const choppy = Array.from({ length: 72 }, (_, i) => 2500 + (i % 2 === 0 ? 5 : -5));
  assert.ok(linearRegressionR2(choppy, 72) < 0.05);

  // Wilder RSI(12) drops out of overbought (>=70 -> <70) triggering climax_exit "long_exit"
  const upBars = makeLinearTrendBars(250, 2500, 2.0);
  const last = upBars.at(-1);
  const rsiBefore = wilderRsiSeries(upBars.map((b) => b.close), 12).at(-1);
  assert.ok(rsiBefore >= 70);

  const dropBar = {
    open_time: last.close_time,
    close_time: last.close_time + 15 * 60_000,
    open: last.close,
    high: last.close + 1,
    low: last.close - 18,
    close: last.close - 16,
  };
  const afterDrop = computeTrendSignals([...upBars, dropBar]);
  assert.equal(afterDrop.climax_exit, "long_exit");

  // Reversion ladder classifies upper extremes properly
  const extremeUp = computeTrendSignals(upBars);
  assert.ok(
    ["above_balance", "top_zone_1", "top_zone_2"].includes(extremeUp.reversion_ladder.zone),
  );
});

test("TS1-7: trendSignalsReading is strictly price-free and candidate check enforces #782 rules", () => {
  const up = makeLinearTrendBars(260, 2400, 1.5);
  const analysis = computeTrendSignals(up, { timeframe: "15m" });
  const reading = trendSignalsReading(analysis);

  assert.equal(reading.available, true);
  assert.equal(reading.schema, TREND_SIGNALS_VERSION);
  assert.deepEqual(priceKeysIn(reading), []);

  // Candidate check rejects stale flips (>3 bars old)
  const stale = evaluateTrendConfirmationCandidate(analysis);
  assert.equal(stale.eligible, false);
  assert.equal(stale.reason, "flip_too_old");

  // Candidate check accepts fresh strong trend with aligned trail & >=2 overlays
  const freshOk = evaluateTrendConfirmationCandidate({
    ...analysis,
    bars_since_flip: 1,
    signal_grade: 3,
    climax_exit: null,
  });
  assert.equal(freshOk.eligible, true);
  assert.equal(freshOk.direction, 1);

  // Opposing climax exit blocks candidate
  const blockedExit = evaluateTrendConfirmationCandidate({
    ...analysis,
    bars_since_flip: 1,
    signal_grade: 3,
    climax_exit: "long_exit",
  });
  assert.equal(blockedExit.eligible, false);
  assert.equal(blockedExit.reason, "opposing_climax_exit");
});

test("TS1-8: offline Phase 0 study is price-free, synthetic is never promote_ready, and module stays unwired", () => {
  const bars = generateSyntheticBars(300, 11);
  const summary = runTrendSignalsStudy(bars, {
    timeframe: "15m",
    synthetic: true,
    step: 4,
    grades: [2, 3],
    r2s: [0.45],
    aligns: [2],
  });

  assert.equal(summary.available, true);
  assert.equal(summary.synthetic, true);
  assert.equal(summary.promote_ready, false);
  assert.equal(summary.verdict, "hold");
  assert.deepEqual(priceKeysIn(summary), []);

  // Zero wiring into live paths in PR-TS1 (AG1 / NO_SHADOW_PLAN compliant)
  const liveFiles = [
    "src/decision-engine.mjs",
    "src/strategy-agents.mjs",
    "src/ea-signal.mjs",
    "src/omega-engine.mjs",
    "src/ledger-omega4.mjs",
  ];
  for (const rel of liveFiles) {
    const content = fs.readFileSync(path.resolve(rel), "utf8");
    assert.equal(content.includes("trend-signals"), false, `${rel} must not import trend-signals.mjs in PR-TS1`);
  }
});
