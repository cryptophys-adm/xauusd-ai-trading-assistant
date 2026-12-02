import test from "node:test";
import assert from "node:assert/strict";
import {
  PRICE_PROJECTION_SCHEMA,
  priceProjectionMode,
  firstPassageTouchProb,
  buildProbabilisticFan,
  buildConditionalScenarios,
  buildPriceProjection,
  priceProjectionReading
} from "../src/price-projection.mjs";
import {
  generateSyntheticBars,
  evaluateProjectionCalibration
} from "../scripts/price-projection-study.mjs";

test("priceProjectionMode defaults to off and accepts record/on case-insensitively", () => {
  assert.equal(priceProjectionMode(undefined), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "" }), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "invalid" }), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: " Record " }), "record");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "ON" }), "on");
});

test("buildPriceProjection returns insufficient_bars when fewer than 60 bars", () => {
  const shortBars = generateSyntheticBars({ count: 59 });
  const res = buildPriceProjection({ bars: shortBars, timeframe: "15m" });
  assert.equal(res.schema, PRICE_PROJECTION_SCHEMA);
  assert.equal(res.available, false);
  assert.equal(res.reason, "insufficient_bars");
  assert.equal(res.anchor, null);
  assert.deepEqual(res.fan, []);
});

test("closed-bar filter excludes forming bar past nowMs and prevents lookahead", () => {
  const bars = generateSyntheticBars({ count: 90, intervalS: 900 });
  const closedCutoffMs = Date.parse(bars[88].close_time);
  // Corrupt bar 89 (still forming at closedCutoffMs) with an extreme price spike
  bars[89].close = 9999;
  bars[89].high = 9999;

  const projFiltered = buildPriceProjection({
    bars,
    timeframe: "15m",
    nowMs: closedCutoffMs,
    intervalS: 900
  });
  const projExact89 = buildPriceProjection({
    bars: bars.slice(0, 89),
    timeframe: "15m"
  });

  assert.equal(projFiltered.available, true);
  assert.equal(projFiltered.anchor.close, projExact89.anchor.close);
  assert.deepEqual(projFiltered.fan, projExact89.fan);
});

test("Layer 1 fan matches log-normal formula, preserves quantile monotonicity, and widens with h", () => {
  const close = 3500;
  const mu = -0.0002;
  const sigma = 0.002;
  const horizons = [1, 4, 12, 24];
  const fan = buildProbabilisticFan({ close, mu, sigma, horizons });

  assert.equal(fan.length, 4);
  for (let i = 0; i < fan.length; i++) {
    const row = fan[i];
    assert.ok(row.p10 < row.p25 && row.p25 < row.p50 && row.p50 < row.p75 && row.p75 < row.p90);
    if (i > 0) {
      assert.ok((row.p90 - row.p10) > (fan[i - 1].p90 - fan[i - 1].p10));
    }
  }
  const muT = mu - (sigma * sigma) / 2;
  const expectedP50At12 = Math.round(close * Math.exp(muT * 12) * 100) / 100;
  assert.equal(fan[2].p50, expectedP50At12);
});

test("Layer 2 drops ungrounded candidates without source_id and prioritizes deterministic waypoints", () => {
  const close = 3580;
  const atr = 8;
  const mu = -0.00025;
  const sigma = 0.0022;
  const fan = buildProbabilisticFan({ close, mu, sigma, horizons: [1, 2, 4, 8, 12, 16, 24] });

  const candidates = [
    // Unsourced candidate MUST be dropped
    { price: 3560, kind: "key_zone", label: "Hallucinated level" },
    { price: 3562, source_id: "", kind: "key_zone", label: "Empty source id" },
    // Counter-bias pullback candidate (above close for bearish bias)
    { price: 3586, source_id: "liquidity:open_bear_fvg_1", kind: "fvg", label: "Open bearish FVG" },
    // Lower-priority base target vs higher-priority key_zone inside fan
    { price: 3566, source_id: "session:val", kind: "session", label: "Session VAL" },
    { price: 3563, source_id: "key_zone:demand_1", kind: "key_zone", label: "Qualified Demand Zone" },
    // Invalidation barrier and counter alt target
    { price: 3591, source_id: "band:kww_plus_1618", kind: "band", label: "KWW +1.618σ" },
    { price: 3605, source_id: "session:daily_open", kind: "session", label: "Daily Open" }
  ];

  const scenarios = buildConditionalScenarios({
    close,
    atr,
    mu,
    sigma,
    zscore: -0.6,
    fan,
    regimeBias: "bearish",
    candidates
  });

  assert.equal(scenarios.bias, "bearish");
  assert.equal(scenarios.base_case.waypoints.length, 3);
  assert.equal(scenarios.base_case.waypoints[1].role, "pullback");
  assert.equal(scenarios.base_case.waypoints[1].source_id, "liquidity:open_bear_fvg_1");
  assert.equal(scenarios.base_case.waypoints[2].role, "target");
  assert.equal(scenarios.base_case.waypoints[2].source_id, "key_zone:demand_1");

  assert.match(scenarios.invalidation_case.trigger_condition, /Close above KWW \+1\.618σ/);
  assert.equal(scenarios.invalidation_case.waypoints[1].role, "invalidation");
  assert.equal(scenarios.invalidation_case.waypoints[1].source_id, "band:kww_plus_1618");
  assert.equal(scenarios.invalidation_case.waypoints[2].role, "alt_target");
  assert.equal(scenarios.invalidation_case.waypoints[2].source_id, "session:daily_open");
});

test("Layer 3 firstPassageTouchProb is bounded [0,1], monotonic in distance, and NaN-free under extremes", () => {
  assert.equal(firstPassageTouchProb({ close: 3500, target: 3500, mu: 0, sigma: 0.002, horizon: 10 }), 1);

  const pNear = firstPassageTouchProb({ close: 3500, target: 3510, mu: 0.0001, sigma: 0.002, horizon: 12 });
  const pMid = firstPassageTouchProb({ close: 3500, target: 3525, mu: 0.0001, sigma: 0.002, horizon: 12 });
  const pFar = firstPassageTouchProb({ close: 3500, target: 3560, mu: 0.0001, sigma: 0.002, horizon: 12 });
  assert.ok(pNear > pMid && pMid > pFar);
  assert.ok(pFar >= 0 && pNear <= 1);

  // Extreme drift + horizon that would trigger exp(Infinity) * 0 = NaN without stabilization
  const pExtremeUp = firstPassageTouchProb({ close: 3500, target: 3600, mu: 0.05, sigma: 0.002, horizon: 50 });
  const pExtremeDn = firstPassageTouchProb({ close: 3500, target: 3400, mu: 0.05, sigma: 0.002, horizon: 50 });
  assert.equal(Number.isFinite(pExtremeUp), true);
  assert.equal(Number.isFinite(pExtremeDn), true);
  assert.ok(pExtremeUp >= 0 && pExtremeUp <= 1);
  assert.ok(pExtremeDn >= 0 && pExtremeDn <= 1);
});

test("priceProjectionReading strips all raw price levels (ROOM_RULES price-free contract)", () => {
  const bars = generateSyntheticBars({ count: 100 });
  const close = bars[bars.length - 1].close;
  const proj = buildPriceProjection({
    bars,
    timeframe: "15m",
    candidates: [
      { price: Math.round((close * 0.996) * 100) / 100, source_id: "key_zone:test", kind: "key_zone", label: "Test Zone" },
      { price: Math.round((close * 1.004) * 100) / 100, source_id: "band:test_inv", kind: "band", label: "Test Inv" }
    ],
    regimeBias: "bearish"
  });
  const reading = priceProjectionReading(proj);
  const serialized = JSON.stringify(reading);

  assert.equal(reading.available, true);
  assert.equal(serialized.includes(String(proj.anchor.close)), false);
  assert.equal(serialized.includes(String(proj.fan[0].p10)), false);
  assert.ok(reading.fan_spread_atr.length > 0);
  assert.ok(typeof reading.fan_spread_atr[0].outer_atr === "number");
});

test("Phase 0 evaluateProjectionCalibration runs no-lookahead walk-forward and gates Mizan adjSigma over-dispersion", () => {
  const bars = generateSyntheticBars({ count: 360, sigma: 0.0016, drift: 0, seed: 7 });
  const report = evaluateProjectionCalibration(bars, { timeframe: "15m", step: 2, warmup: 80 });

  assert.equal(report.available, true);
  assert.equal(report.timeframe, "15m");
  assert.ok(report.steps_evaluated >= 100);
  assert.equal(report.by_horizon.length, 7);
  // Mizan returnDistribution multiplies sd by (1 + entropy) (~1.75x on Gaussian series),
  // so uncalibrated adjSigma over-covers >0.85 and Phase 0 gate MUST block promote_ready.
  assert.ok(report.coverage_80 > 0.85 && report.coverage_80 <= 1.0, `unexpected coverage_80=${report.coverage_80}`);
  assert.ok(report.coverage_50 >= 0.45 && report.coverage_50 <= 1.0, `unexpected coverage_50=${report.coverage_50}`);
  assert.equal(Number.isFinite(report.crps_skill_score), true);
  assert.ok(report.touch_ece >= 0 && report.touch_ece <= 1, `unexpected touch_ece=${report.touch_ece}`);
  assert.equal(report.gates.coverage_80_ok, false);
  assert.equal(report.gates.promote_ready, false);

  // Sanity check: when sigma equals true return stdev, buildProbabilisticFan recovers ~80% coverage.
  let in80 = 0, total = 0;
  for (let t = 80; t < bars.length - 12; t += 2) {
    const fan = buildProbabilisticFan({ close: bars[t].close, mu: 0, sigma: 0.0016, horizons: [4, 12] });
    for (const row of fan) {
      const y = bars[t + row.h].close;
      total += 1;
      if (y >= row.p10 && y <= row.p90) in80 += 1;
    }
  }
  const rawCov80 = in80 / total;
  assert.ok(rawCov80 >= 0.72 && rawCov80 <= 0.88, `unexpected rawCov80=${rawCov80}`);
});
