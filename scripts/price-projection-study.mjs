#!/usr/bin/env node
// Offline calibration study for `cryptophys.price-projection.v1` (the orchestrator's review of #777, item 6).
// Per timeframe, from closed bars only (each origin t sees bars[0..t]; `nowMs` is bar t's close):
//   - coverage of [P10,P90] and [P25,P75] per horizon and pooled per timeframe (never pooled across timeframes);
//   - CRPS of the log-normal forecast (closed form), against a random walk with the plain ATR as its scale (mu = 0);
//   - ECE of the displayed waypoints' touch probabilities (P(touch within the grid's last horizon)) against the touches
//     that happened, on levels the module would draw: SMC_V1 liquidity pools, FVGs and order blocks from the same bars;
//   - a chronological purged K-fold with embargo over the origins (labels span the grid's last horizon): fold coverage,
//     and IS/OOS CRPS scores over a sigma-scale grid for PBO;
//   - a `cryptophys.quant-experiment.v1` per timeframe (per-origin CRPS skill in ATR units, price-free) for
//     scripts/quant_validator.py (DSR, PBO, bootstrap).
// Synthetic input is labelled and never promote_ready; with neither --input nor --synthetic the CLI refuses to run.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HORIZON_GRIDS, buildPriceProjection, normalizeTimeframe, normCdf } from "../src/price-projection.mjs";
import { analyzeSmc, smcToProjectionCandidates, SMC_V1 } from "../src/smc-structure.mjs";
import { gateExperiment } from "./smc-structure-study.mjs";

export const PROJECTION_STUDY = "cryptophys.price-projection-study.v2";
/** The sigma-scale trials (1.0 is the module as built): the PBO grid and the recalibration the study can recommend. */
export const SIGMA_SCALES = Object.freeze([0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2]);
/** The spec's record -> on gates (#777 §3 Layer 3), per timeframe. */
export const PROJECTION_GATES = Object.freeze({ cov80: [0.75, 0.85], cov50: [0.45, 0.55], ece_max: 0.05, min_ece_samples: 100, crps_skill_min: 0, folds_in_band_min: 4 });
export const INTERVAL_S = Object.freeze({ "15m": 900, "1H": 3600, "4H": 14400, "1D": 86400 });

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const r6 = (x) => (isNum(x) ? Math.round(x * 1000000) / 1000000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const closeOf = (b) => b?.close ?? b?.c;
const highOf = (b) => b?.high ?? b?.h ?? closeOf(b);
const lowOf = (b) => b?.low ?? b?.l ?? closeOf(b);

/** Deterministic PRNG + Box-Muller synthetic OHLC series (plumbing and unit checks only). */
export function generateSyntheticBars({ count = 320, startPrice = 3500, sigma = 0.0015, drift = 0, seed = 42, intervalS = 900 } = {}) {
  let state = (seed >>> 0) || 1;
  const nextU = () => { state = (1664525 * state + 1013904223) >>> 0; return Math.max(1e-9, state / 4294967296); };
  const nextZ = () => Math.sqrt(-2 * Math.log(nextU())) * Math.cos(2 * Math.PI * nextU());
  const bars = [];
  let price = startPrice;
  const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const muT = drift - (sigma * sigma) / 2;
  for (let i = 0; i < count; i++) {
    const open = price;
    let hi = open, lo = open, cur = open;
    for (let s = 0; s < 4; s++) {
      cur = cur * Math.exp(muT / 4 + (sigma / 2) * nextZ());
      if (cur > hi) hi = cur;
      if (cur < lo) lo = cur;
    }
    price = cur;
    const openMs = baseMs + i * intervalS * 1000;
    bars.push({ open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + intervalS * 1000).toISOString(), open: Number(open.toFixed(2)), high: Number(hi.toFixed(2)), low: Number(lo.toFixed(2)), close: Number(cur.toFixed(2)), volume: 100 });
  }
  return bars;
}

/**
 * Pure: CRPS of a log-normal forecast LN(m, s) at y (Baran & Lerch 2015, closed form), in price units:
 * y(2Φ(z) − 1) − 2·e^{m + s²/2}·[Φ(z − s) + Φ(s/√2) − 1], z = (ln y − m)/s.
 */
export function crpsLogNormal(y, m, s) {
  if (!isNum(y) || y <= 0 || !isNum(m) || !isNum(s) || s <= 0) return null;
  const z = (Math.log(y) - m) / s;
  return y * (2 * normCdf(z) - 1) - 2 * Math.exp(m + (s * s) / 2) * (normCdf(z - s) + normCdf(s / Math.SQRT2) - 1);
}

/** Pure: the plain ATR(14) at bar t (the random-walk baseline's scale). */
export function atr14At(bars, t) {
  let sum = 0, n = 0;
  for (let i = Math.max(1, t - 13); i <= t; i++) {
    const h = highOf(bars[i]), l = lowOf(bars[i]), pc = closeOf(bars[i - 1]);
    if (!isNum(h) || !isNum(l) || !isNum(pc)) continue;
    sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); n += 1;
  }
  return n ? sum / n : null;
}

/** Pure: ECE over { p, hit } samples, 10 equal-width bins (scripts/quant_validator.py classifier_metrics' rule). */
export function computeEce(samples, bins = 10) {
  if (!samples.length) return null;
  const b = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
  for (const s of samples) { const i = Math.min(bins - 1, Math.max(0, Math.floor(s.p * bins))); b[i].n += 1; b[i].p += s.p; b[i].y += s.hit ? 1 : 0; }
  return r4(b.reduce((acc, x) => acc + (x.n ? (x.n / samples.length) * Math.abs(x.y / x.n - x.p / x.n) : 0), 0));
}

/**
 * Pure: chronological purged K-fold over origin indices (scripts/quant_validator.py purged_kfold_splits' rule, in
 * bars): each test fold's train set drops the origins whose label window (t, t + labelBars] reaches the fold (purge)
 * and the `embargoBars` origins after it (embargo).
 */
export function purgedKFold(origins, { k = 5, labelBars = 1, embargoBars = 0 } = {}) {
  const n = origins.length;
  if (k < 2 || n < k) return [];
  const sizes = Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
  const out = [];
  let cur = 0;
  for (const sz of sizes) {
    const test = origins.slice(cur, cur + sz), t0 = test[0], t1 = test.at(-1);
    const train = origins.filter((t, i) => (i < cur && t + labelBars < t0) || (i >= cur + sz && t > t1 + labelBars + embargoBars));
    out.push({ train, test });
    cur += sz;
  }
  return out;
}

/** Pure: PBO (scripts/quant_validator.py pbo_from_splits): the share of splits whose IS-best config is below the OOS median. */
export function pboOf(isRows, oosRows) {
  if (!isRows.length || isRows.length !== oosRows.length) return null;
  let over = 0;
  for (let s = 0; s < isRows.length; s++) {
    const best = isRows[s].indexOf(Math.max(...isRows[s]));
    const sorted = [...oosRows[s]].sort((a, b) => a - b), m = sorted.length;
    const median = m % 2 ? sorted[(m - 1) / 2] : (sorted[m / 2 - 1] + sorted[m / 2]) / 2;
    if (oosRows[s][best] < median) over += 1;
  }
  return r4(over / isRows.length);
}

/** The waypoint candidates the module would draw from these closed bars alone: SMC_V1 pools, FVGs and order blocks. */
export function candidatesAt(history, nowMs) {
  try { return smcToProjectionCandidates(analyzeSmc(history, { now: nowMs, maxBars: 160, opts: SMC_V1 })); } catch { return []; }
}

/**
 * Per-timeframe walk-forward evaluation. `synthetic` labels the run; a synthetic run is never promote_ready.
 * Returns the report (price-free) and the quant experiment for the validator.
 */
export function evaluateProjectionCalibration(bars, { timeframe = "15m", step = 1, warmup = 80, folds = 5, embargoBars = null, waypoints = true, synthetic = false } = {}) {
  const tf = normalizeTimeframe(timeframe);
  const horizons = HORIZON_GRIDS[tf];
  const maxH = horizons.at(-1);
  const intervalS = INTERVAL_S[tf];
  const list = Array.isArray(bars) ? bars : [];
  const base = { schema: PROJECTION_STUDY, timeframe: tf, synthetic: Boolean(synthetic), total_bars: list.length };
  if (list.length <= warmup + maxH) return { report: { ...base, available: false, reason: "insufficient_bars_for_walk_forward" }, experiment: null };

  const rows = [];      // one per origin: per-scale CRPS (ATR units), coverage flags at s = 1, the RW CRPS
  const touchSamples = [];
  for (let t = warmup; t < list.length - maxH; t += Math.max(1, step)) {
    const nowMs = Date.parse(String(list[t]?.close_time ?? ""));
    if (!Number.isFinite(nowMs)) continue;
    const history = list.slice(0, t + 1);
    const cands = waypoints ? candidatesAt(history, nowMs) : [];
    const proj = buildPriceProjection({ bars: history, timeframe: tf, nowMs, intervalS, candidates: cands, mode: "record" });
    if (!proj.available) continue;
    const close = closeOf(list[t]);
    const atr = atr14At(list, t);
    if (!isNum(close) || !isNum(atr) || atr <= 0) continue;
    const { mu_per_bar: mu, sigma_per_bar: sigma } = proj.anchor;
    const sRw = atr / close;
    const row = { t, close_ms: nowMs, crps: SIGMA_SCALES.map(() => 0), crps_rw: 0, n: 0, by_h: [] };
    for (const h of horizons) {
      const y = closeOf(list[t + h]);
      if (!isNum(y) || y <= 0) continue;
      const fanRow = proj.fan.find((f) => f.h === h);
      SIGMA_SCALES.forEach((sc, i) => {
        const s = sc * sigma, muT = mu - (s * s) / 2;
        row.crps[i] += crpsLogNormal(y, Math.log(close) + muT * h, s * Math.sqrt(h)) / atr;
      });
      row.crps_rw += crpsLogNormal(y, Math.log(close) - (sRw * sRw * h) / 2, sRw * Math.sqrt(h)) / atr;
      row.n += 1;
      row.by_h.push({ h, in80: y >= fanRow.p10 && y <= fanRow.p90, in50: y >= fanRow.p25 && y <= fanRow.p75 });
    }
    if (!row.n) continue;
    row.crps = row.crps.map((x) => x / row.n);
    row.crps_rw /= row.n;
    rows.push(row);
    // ECE on the displayed waypoints: P(touch within the grid's last horizon) against the bars that followed.
    let hi = -Infinity, lo = Infinity;
    for (let i = t + 1; i <= t + maxH; i++) { hi = Math.max(hi, highOf(list[i])); lo = Math.min(lo, lowOf(list[i])); }
    for (const sc of [proj.scenarios.base_case, proj.scenarios.invalidation_case]) {
      for (const w of sc.waypoints) {
        if (w.role === "anchor" || !isNum(w.touch_prob) || w.touch_horizon !== maxH) continue;
        touchSamples.push({ p: w.touch_prob, hit: w.price > close ? hi >= w.price : lo <= w.price, role: w.role });
      }
    }
  }
  if (!rows.length) return { report: { ...base, available: false, reason: "no_evaluable_origins" }, experiment: null };

  const s1 = SIGMA_SCALES.indexOf(1);
  const byHorizon = horizons.map((h) => {
    const hs = rows.flatMap((r) => r.by_h.filter((x) => x.h === h));
    return { h, n: hs.length, coverage_80: r4(hs.filter((x) => x.in80).length / hs.length), coverage_50: r4(hs.filter((x) => x.in50).length / hs.length) };
  });
  const flat = rows.flatMap((r) => r.by_h);
  const cov80 = r4(flat.filter((x) => x.in80).length / flat.length), cov50 = r4(flat.filter((x) => x.in50).length / flat.length);
  const crpsModel = mean(rows.map((r) => r.crps[s1])), crpsRw = mean(rows.map((r) => r.crps_rw));
  const crpsSkill = crpsRw > 0 ? r4(1 - crpsModel / crpsRw) : null;
  const ece = computeEce(touchSamples);

  // Purged K-fold with embargo over the origins (labels span maxH bars).
  const embargo = isNum(embargoBars) ? embargoBars : maxH;
  const idx = new Map(rows.map((r, i) => [r.t, i]));
  const splits = purgedKFold(rows.map((r) => r.t), { k: folds, labelBars: maxH, embargoBars: embargo });
  const score = (ts, i) => -mean(ts.map((t) => rows[idx.get(t)].crps[i]));
  const isRows = [], oosRows = [], foldRows = [];
  for (const sp of splits) {
    if (!sp.train.length || !sp.test.length) continue;
    isRows.push(SIGMA_SCALES.map((_, i) => score(sp.train, i)));
    oosRows.push(SIGMA_SCALES.map((_, i) => score(sp.test, i)));
    const tf80 = sp.test.flatMap((t) => rows[idx.get(t)].by_h);
    const fc80 = r4(tf80.filter((x) => x.in80).length / tf80.length);
    foldRows.push({ origins: sp.test.length, purged_train: sp.train.length, coverage_80: fc80, chosen_scale: SIGMA_SCALES[isRows.at(-1).indexOf(Math.max(...isRows.at(-1)))] });
  }
  const pbo = pboOf(isRows, oosRows);
  const foldsInBand = foldRows.filter((f) => f.coverage_80 >= PROJECTION_GATES.cov80[0] && f.coverage_80 <= PROJECTION_GATES.cov80[1]).length;
  const bestScale = SIGMA_SCALES[SIGMA_SCALES.map((_, i) => mean(rows.map((r) => r.crps[i]))).reduce((b, v, i, a) => (v < a[b] ? i : b), 0)];

  const G = PROJECTION_GATES;
  const gates = {
    coverage_80_ok: cov80 >= G.cov80[0] && cov80 <= G.cov80[1],
    coverage_50_ok: cov50 >= G.cov50[0] && cov50 <= G.cov50[1],
    crps_skill_positive: isNum(crpsSkill) && crpsSkill > G.crps_skill_min,
    waypoint_ece_ok: touchSamples.length >= G.min_ece_samples && isNum(ece) && ece <= G.ece_max,
    folds_ok: foldsInBand >= G.folds_in_band_min
  };
  const allPass = Object.values(gates).every(Boolean);
  const verdict = synthetic ? "synthetic_input" : allPass ? "gates_pass" : "hold";
  const report = {
    ...base,
    available: true,
    interval_s: intervalS,
    origins: rows.length,
    horizon_observations: flat.length,
    coverage_80: cov80,
    coverage_50: cov50,
    crps_model_atr: r6(crpsModel),
    crps_rw_atr: r6(crpsRw),
    crps_skill_score: crpsSkill,
    crps_baseline: "log-normal random walk, mu = 0, sigma = ATR(14) / close per bar",
    waypoint_ece: ece,
    waypoint_touch_samples: touchSamples.length,
    waypoint_touch_by_role: Object.fromEntries(["pullback", "target", "invalidation", "alt_target"].map((role) => {
      const xs = touchSamples.filter((s) => s.role === role);
      return [role, { n: xs.length, mean_p: r4(mean(xs.map((s) => s.p))), hit_rate: xs.length ? r4(xs.filter((s) => s.hit).length / xs.length) : null }];
    })),
    folds: { k: folds, label_bars: maxH, embargo_bars: embargo, rows: foldRows, in_band: foldsInBand, pbo_sigma_scale: pbo },
    sigma_scale: { grid: SIGMA_SCALES, as_built: 1, crps_best: bestScale },
    by_horizon: byHorizon,
    gates: { ...gates, promote_ready: !synthetic && allPass },
    verdict
  };
  const experiment = {
    schema: "cryptophys.quant-experiment.v1",
    strategy_id: `price-projection-${tf}`,
    meta: { synthetic: Boolean(synthetic), input: synthetic ? "synthetic" : "bars", unit: "CRPS skill per origin, ATR units (random walk minus model)" },
    n_trials: SIGMA_SCALES.length,
    split_scores: { is_scores_per_split: isRows, oos_scores_per_split: oosRows },
    trades: rows.map((r) => ({ net_r: r6(r.crps_rw - r.crps[s1]), open_ms: r.close_ms, close_ms: r.close_ms + maxH * intervalS * 1000, regime: "unknown", session: "unknown", mode: tf })),
    stress_ladder: []
  };
  return { report, experiment };
}

function parseBarsFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) return JSON.parse(raw);
  if (raw.startsWith("{")) { const o = JSON.parse(raw); return Array.isArray(o.candles) ? o.candles : Array.isArray(o.bars) ? o.bars : []; }
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * The CLI: `--input <tf>=<file>` (repeatable; or `--input <file> --tf <tf>`), or `--synthetic`. promote_ready only when
 * every timeframe given passes every gate and quant_validator.py passes its experiment. Neither input: refused.
 */
export function runCli(argv, { log = console.log, python = "python3" } = {}) {
  const inputs = [];
  let synthetic = false, asJson = false, tfArg = "15m", step = 1, validate = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--synthetic") synthetic = true;
    else if (a === "--json") asJson = true;
    else if (a === "--no-validate") validate = false;
    else if (a === "--input") inputs.push(argv[++i]);
    else if (a === "--tf") tfArg = argv[++i];
    else if (a === "--step") step = Number(argv[++i]);
    else if (a === "--python") python = argv[++i];
  }
  if (!inputs.length && !synthetic) {
    log("[price-projection-study] refused: give --input <tf>=<bars file> (one per timeframe) or --synthetic (plumbing only, never promote_ready)");
    return { status: 1, result: null };
  }
  const runs = synthetic && !inputs.length
    ? [{ tf: normalizeTimeframe(tfArg), bars: generateSyntheticBars({ count: 320 }), synthetic: true }]
    : inputs.map((x) => { const [tf, file] = x.includes("=") ? x.split("=") : [tfArg, x]; return { tf: normalizeTimeframe(tf), bars: parseBarsFile(path.resolve(file)), synthetic: false }; });
  const timeframes = runs.map((r) => {
    const { report, experiment } = evaluateProjectionCalibration(r.bars, { timeframe: r.tf, step: Number.isFinite(step) && step > 0 ? step : 1, synthetic: r.synthetic });
    const validator = experiment && validate ? gateExperiment(experiment, { python }) : { verdict: r.synthetic ? "synthetic_input" : "not_validated", validator: null };
    return { report, validator: { verdict: validator.verdict, deflated_sharpe: validator.validator?.metrics?.deflated_sharpe ?? validator.validator?.deflated_sharpe ?? null, pbo: validator.validator?.metrics?.pbo ?? validator.validator?.pbo ?? null, reason: validator.reason ?? null } };
  });
  const anySynthetic = runs.some((r) => r.synthetic);
  const promote = !anySynthetic && timeframes.every((x) => x.report.gates?.promote_ready && x.validator.verdict === "promote_candidate");
  const result = { schema: PROJECTION_STUDY, synthetic: anySynthetic, timeframes, promote_ready: promote };
  if (asJson) log(JSON.stringify(result, null, 2));
  else for (const x of timeframes) log(`[price-projection-study] tf=${x.report.timeframe} synthetic=${x.report.synthetic} origins=${x.report.origins} cov80=${x.report.coverage_80} cov50=${x.report.coverage_50} crps_skill=${x.report.crps_skill_score} waypoint_ece=${x.report.waypoint_ece} folds_in_band=${x.report.folds?.in_band} verdict=${x.report.verdict} validator=${x.validator.verdict}`);
  if (!asJson) log(`[price-projection-study] promote_ready=${promote}${anySynthetic ? " (synthetic input: never promote_ready)" : ""}`);
  return { status: 0, result };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = runCli(process.argv.slice(2)).status;
}
