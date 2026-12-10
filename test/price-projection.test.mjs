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
  evaluateProjectionCalibration,
  crpsLogNormal,
  purgedKFold,
  runCli,
  SIGMA_SCALES
} from "../scripts/price-projection-study.mjs";
import { filterClosedBars, PRIORITY_WEIGHTS, HORIZON_GRIDS, extractPlaneCandidates, resolveRegimeBias, amdBiasOf, AMD_LIVE_STATES, PATTERN_TARGET_STATUSES, HARMONIC_DEAD_STATES } from "../src/price-projection.mjs";
import { HARMONIC_DEAD_STATES as PRODUCER_DEAD_STATES } from "../src/harmonic-patterns.mjs";
import { amdBullishDistribution, amdAccumulation, harmonicGartley, doubleTop, risingPlane } from "./support/projection-producers.mjs";
import { priceKeysIn } from "../scripts/quant-replay-cli.mjs";

const nowOf = (bars) => Date.parse(bars.at(-1).close_time);

test("priceProjectionMode defaults to off and accepts record/on case-insensitively", () => {
  assert.equal(priceProjectionMode(undefined), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "" }), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "invalid" }), "off");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: " Record " }), "record");
  assert.equal(priceProjectionMode({ PRICE_PROJECTION_MODE: "ON" }), "on");
});

test("buildPriceProjection returns insufficient_bars when fewer than 60 bars", () => {
  const shortBars = generateSyntheticBars({ count: 59 });
  const res = buildPriceProjection({ bars: shortBars, timeframe: "15m", nowMs: nowOf(shortBars), intervalS: 900 });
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
    timeframe: "15m",
    nowMs: closedCutoffMs,
    intervalS: 900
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
    nowMs: nowOf(bars),
    intervalS: 900,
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

test("study: per-timeframe walk-forward on closed bars; synthetic is labelled and never promote_ready", () => {
  const bars = generateSyntheticBars({ count: 360, sigma: 0.0016, drift: 0, seed: 7 });
  const { report, experiment } = evaluateProjectionCalibration(bars, { timeframe: "15m", step: 2, warmup: 80, synthetic: true });
  assert.equal(report.available, true);
  assert.equal(report.timeframe, "15m");
  assert.equal(report.by_horizon.length, 7, "coverage per horizon of this timeframe");
  // Mizan's adjSigma is over-dispersed on Gaussian series: the fan over-covers and the gate holds.
  assert.ok(report.coverage_80 > 0.85, `coverage_80=${report.coverage_80}`);
  assert.equal(report.gates.coverage_80_ok, false);
  assert.equal(report.verdict, "synthetic_input");
  assert.equal(report.gates.promote_ready, false);
  assert.ok(report.waypoint_touch_samples > 0, "ECE is computed on displayed waypoints");
  assert.equal(report.folds.k, 5);
  assert.ok(report.folds.rows.every((f) => f.purged_train > 0));
  assert.equal(experiment.meta.synthetic, true);
  assert.equal(experiment.n_trials, SIGMA_SCALES.length);
  assert.deepEqual(priceKeysIn(experiment), [], "the experiment is price-free (CRPS skill in ATR units)");
  assert.deepEqual(priceKeysIn(report), [], "the report is price-free");
});

test("item 6: the CLI refuses without input; --synthetic is never promote_ready", () => {
  const logs = [];
  assert.equal(runCli([], { log: (x) => logs.push(x) }).status, 1);
  assert.match(logs[0], /refused/);
  const out = runCli(["--synthetic", "--step", "4", "--json"], { log: () => {} });
  assert.equal(out.status, 0);
  assert.equal(out.result.synthetic, true);
  assert.equal(out.result.promote_ready, false);
  assert.equal(out.result.timeframes[0].validator.verdict, "synthetic_input");
});

test("item 6: purged K-fold drops label-overlapping origins before a fold and embargoes after it", () => {
  const origins = Array.from({ length: 50 }, (_, i) => i);
  const splits = purgedKFold(origins, { k: 5, labelBars: 3, embargoBars: 2 });
  assert.equal(splits.length, 5);
  const mid = splits[2]; // test 20..29
  assert.deepEqual([mid.test[0], mid.test.at(-1)], [20, 29]);
  assert.ok(mid.train.every((t) => t + 3 < 20 || t > 29 + 3 + 2));
  assert.ok(!mid.train.includes(17) && mid.train.includes(16), "purge: 17's label reaches 20");
  assert.ok(!mid.train.includes(34) && mid.train.includes(35), "embargo after the fold");
});

test("item 6: CRPS of the log-normal forecast matches numeric integration", () => {
  const m = Math.log(3500), sd = 0.01, y = 3520;
  // CRPS = ∫ (F(x) − 1{x ≥ y})² dx over price
  let num = 0;
  const lo = 3200, hi = 3800, dx = 0.05;
  for (let x = lo; x < hi; x += dx) {
    const F = (() => { const z = (Math.log(x + dx / 2) - m) / sd; return 0.5 * (1 + Math.sign(z) * Math.sqrt(1 - Math.exp(-2 * z * z / Math.PI))); })();
    num += (F - (x + dx / 2 >= y ? 1 : 0)) ** 2 * dx;
  }
  const closed = crpsLogNormal(y, m, sd);
  assert.ok(Math.abs(closed - num) / num < 0.02, `closed ${closed} vs numeric ${num}`);
});

test("item 1: touch probabilities on the fixed horizon grid, not at an h chosen from the distance", () => {
  const close = 3580, mu = 0, sigma = 0.0022, horizons = HORIZON_GRIDS["15m"];
  const fan = buildProbabilisticFan({ close, mu, sigma, horizons });
  const near = Math.round(close * Math.exp(0.5 * sigma * Math.sqrt(24)) * 100) / 100;
  const far = Math.round(close * Math.exp(1.2 * sigma * Math.sqrt(24)) * 100) / 100;
  const withTarget = (price) => buildConditionalScenarios({ close, atr: 8, mu, sigma, fan, regimeBias: "bullish",
    candidates: [{ price, source_id: "key_zone:t", kind: "key_zone", label: "T" }] }).base_case.waypoints.find((w) => w.role === "target");
  const a = withTarget(near), b = withTarget(far);
  assert.equal(a.touch_horizon, 24);
  assert.equal(b.touch_horizon, 24);
  assert.equal(a.touch_prob, firstPassageTouchProb({ close, target: near, mu, sigma, horizon: 24 }));
  assert.ok(a.touch_prob > 0.5 && b.touch_prob < 0.3, `near ${a.touch_prob}, far ${b.touch_prob}: distance now separates them`);
  assert.deepEqual(a.touch_by_h.map((x) => x.h), horizons);
  for (let i = 1; i < a.touch_by_h.length; i++) assert.ok(a.touch_by_h[i].p >= a.touch_by_h[i - 1].p, "touch by h never falls with h");
});

test("item 2: the pullback is never the invalidation level", () => {
  const close = 3580, mu = 0, sigma = 0.0022;
  const fan = buildProbabilisticFan({ close, mu, sigma, horizons: HORIZON_GRIDS["15m"] });
  const run = (candidates) => buildConditionalScenarios({ close, atr: 8, mu, sigma, fan, regimeBias: "bearish", candidates });
  // One counter-side level (a band, both a pullback and an invalidation kind): it is the invalidation, not also the pullback.
  const one = run([{ price: 3588, source_id: "band:kww_plus_1618", kind: "band", label: "KWW +1.618σ" }]);
  assert.equal(one.base_case.waypoints.some((w) => w.role === "pullback"), false);
  assert.equal(one.invalidation_case.waypoints[1].source_id, "band:kww_plus_1618");
  // A level within 0.25 ATR of the barrier is the barrier, not a pullback; a nearer one is.
  const two = run([
    { price: 3588, source_id: "band:kww_plus_1618", kind: "band", label: "KWW +1.618σ" },
    { price: 3587.5, source_id: "liquidity:open_bear_fvg_1", kind: "fvg", label: "FVG at the barrier" },
    { price: 3584, source_id: "smc:ob:1", kind: "order_block", label: "Supply OB" }
  ]);
  const pb = two.base_case.waypoints.find((w) => w.role === "pullback");
  assert.equal(pb.source_id, "smc:ob:1");
  assert.ok(pb.price < two.invalidation_case.waypoints[1].price);
  assert.equal(PRIORITY_WEIGHTS.order_block, 68);
});

test("item 5: the closed-bar filter refuses by default", () => {
  const bars = generateSyntheticBars({ count: 70 });
  assert.deepEqual(filterClosedBars(bars), [], "no nowMs: nothing passes");
  const now = Date.parse(bars[60].close_time);
  assert.equal(filterClosedBars(bars, now).length, 61);
  const undated = [{ close: 1 }, { open_time: bars[0].open_time, close: 1 }];
  assert.deepEqual(filterClosedBars(undated, now), [], "no close_time, and an open_time without an interval: dropped");
  assert.equal(filterClosedBars(undated, now, 900).length, 1);
  const res = buildPriceProjection({ bars, timeframe: "15m" });
  assert.equal(res.available, false);
  assert.equal(res.reason, "now_required");
});

test("item 3: extractPlaneCandidates emits key_zone and PDH/PDL with spec priority weights", () => {
  const plane = { session: { baselines: { day_open: 3550, pdh: 3595, pdl: 3520 } }, key_zones: [{ side: "supply", low: 3600, high: 3606 }] };
  const byId = Object.fromEntries(extractPlaneCandidates(plane).map((c) => [c.source_id, c]));
  assert.equal(byId["session:pdh"].price, 3595);
  assert.equal(byId["session:pdl"].price, 3520);
  assert.equal(byId["key_zone:supply_1"].price, 3603);
  assert.equal(byId["key_zone:supply_1"].priority, PRIORITY_WEIGHTS.key_zone);
});

// F4 (#932): the AMD draw, the chart-pattern target and the harmonic PRZ, read from their real producers' output (each
// producer called on its own tests' fixture bars: test/support/projection-producers.mjs), never a hand-made object.
test("F4-1 AMD: analyzeAmd's distribution.draw_target and manipulation.extreme_price, only in a live state; its direction is the bias", () => {
  const { amd } = amdBullishDistribution();
  assert.equal(amd.state, "DISTRIBUTION");
  const byId = Object.fromEntries(extractPlaneCandidates(null, { amd }).map((c) => [c.source_id, c]));
  assert.equal(byId["amd:draw"].price, amd.distribution.draw_target);
  assert.equal(byId["amd:draw"].priority, PRIORITY_WEIGHTS.amd_draw);
  assert.equal(byId["amd:invalidation"].price, amd.manipulation.extreme_price);
  assert.equal(amdBiasOf(amd), "bullish");
  const acc = amdAccumulation();
  assert.equal(acc.state, "ACCUMULATION");
  assert.deepEqual(extractPlaneCandidates(null, { amd: acc }), [], "no live box: no level");
  assert.equal(amdBiasOf(acc), null);
  assert.ok(AMD_LIVE_STATES.includes(amd.state));
});

test("F4-2 chart patterns: detectPatterns' target of a confirmed breakout; a forming pattern (no target) gives none", () => {
  const broken = doubleTop({ broken: true });
  const p = broken.find((x) => x.id === "double_top_adam_adam");
  assert.deepEqual([p.status, p.target], ["confirmed", 75.1]);
  const byId = Object.fromEntries(extractPlaneCandidates(null, { chartPatterns: broken }).map((c) => [c.source_id, c]));
  assert.equal(byId["chart_pattern:double_top_adam_adam_far"].price, 75.1);
  assert.equal(byId["chart_pattern:double_top_adam_adam_far"].priority, PRIORITY_WEIGHTS.chart_pattern_far);
  const forming = doubleTop({ broken: false });
  assert.equal(forming.find((x) => x.id === "double_top_adam_adam").status, "forming");
  assert.equal(extractPlaneCandidates(null, { chartPatterns: forming }).some((c) => c.source_id === "chart_pattern:double_top_adam_adam_far"), false);
  assert.deepEqual([...PATTERN_TARGET_STATUSES], ["confirmed", "busted"]);
});

test("F4-3 harmonics: detectHarmonicPatterns' prz.prz_mid of a live pattern (its result or its patterns); INVALIDATED gives none", () => {
  const projected = harmonicGartley();
  const g = projected.patterns.find((x) => x.pattern === "gartley");
  assert.equal(g.state, "PRZ_PROJECTED");
  for (const input of [projected, projected.patterns]) {
    const byId = Object.fromEntries(extractPlaneCandidates(null, { harmonics: input }).map((c) => [c.source_id, c]));
    assert.equal(byId["harmonic:gartley_prz"].price, g.prz.prz_mid);
    assert.equal(byId["harmonic:gartley_prz"].priority, PRIORITY_WEIGHTS.harmonic_prz);
  }
  const confirmed = harmonicGartley({ confirmed: true });
  assert.equal(confirmed.patterns.find((x) => x.pattern === "gartley").state, "REVERSAL_CONFIRMED");
  assert.ok(extractPlaneCandidates(null, { harmonics: confirmed }).some((c) => c.source_id === "harmonic:gartley_prz"));
  const dead = harmonicGartley({ invalidated: true });
  assert.equal(dead.patterns.find((x) => x.pattern === "gartley").state, "INVALIDATED");
  const ids = extractPlaneCandidates(null, { harmonics: dead }).map((c) => c.source_id);
  assert.ok(!ids.includes("harmonic:gartley_prz"), "a dead pattern gives no PRZ");
  assert.ok(ids.includes("harmonic:crab_prz"), "a live one beside it still does");
  assert.deepEqual([...HARMONIC_DEAD_STATES], [...PRODUCER_DEAD_STATES], "the copy equals the producer's dead states");
});

test("F4-4 no plane fallback: the chart plane (buildChartPlane) carries no amd, chart_patterns or harmonics", () => {
  const { plane } = risingPlane();
  for (const k of ["amd", "chart_patterns", "harmonics"]) assert.equal(k in plane, false, k);
  const ids = extractPlaneCandidates({ ...plane, amd: amdBullishDistribution().amd, harmonics: harmonicGartley().patterns, chart_patterns: doubleTop() }).map((c) => c.source_id);
  assert.ok(!ids.some((id) => id.startsWith("amd:") || id.startsWith("harmonic:") || id.startsWith("chart_pattern:")), "only the arguments are read");
});

test("item 4: resolveRegimeBias uses TVA slope, KWW/EMA-114 alignment, and AMD3 bias with mu/zscore fallback", () => {
  // Structural majority wins even when mu/zscore are flat
  assert.equal(resolveRegimeBias({ mu: 0, zscore: 0, close: 3600, kwwMa: 3580, ema114: 3570, tvaSlope: 0.4, amdBias: "bullish" }), "bullish");
  assert.equal(resolveRegimeBias({ mu: 0, zscore: 0, close: 3540, kwwMa: 3580, ema114: 3590, tvaSlope: -0.3, amdBias: "SELL" }), "bearish");
  // Split 1-1 structural vote falls back to mu/zscore
  assert.equal(resolveRegimeBias({ mu: 0.001, zscore: 0.5, tvaSlope: 0.2, amdBias: "bearish" }), "bullish");
  assert.equal(resolveRegimeBias({ mu: 0, zscore: 0, tvaSlope: 0.2, amdBias: "bearish" }), "neutral");
  // Explicit override always wins
  assert.equal(resolveRegimeBias({ regimeBias: "bearish", mu: 0.001, zscore: 1, tvaSlope: 0.5, amdBias: "bullish" }), "bearish");
  // End-to-end through buildPriceProjection (F4): the real chart plane's TVA `slope_per_bar` and the real analyzeAmd result.
  const bars = generateSyntheticBars({ count: 140, intervalS: 900, drift: 0 });
  const { plane } = risingPlane();
  assert.ok(plane.bands.tva.slope_per_bar > 0, "buildChartPlane's TVA slope");
  const { amd } = amdBullishDistribution();
  const proj = buildPriceProjection({ bars, timeframe: "15m", nowMs: nowOf(bars), intervalS: 900, plane, amd });
  assert.equal(proj.available, true);
  assert.equal(proj.anchor.regime_bias, "bullish");
  // Without the TVA slope and the AMD bias the same bars read flat: the two sources carried the bias above.
  const flat = buildPriceProjection({ bars, timeframe: "15m", nowMs: nowOf(bars), intervalS: 900 });
  assert.notEqual(flat.anchor.regime_bias, "bullish", `without the sources: ${flat.anchor.regime_bias}`);
});
