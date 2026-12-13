#!/usr/bin/env node
// Projection Phase 0, re-run from D1 (#900 RFC4 Phase 0, projection part; #898 / #777). Offline and read-only.
//
// Why: the KV series the first Phase 0 read have rolled (F5, #932), so its figures are unreproduced. This script reads
// the archived 1m bars instead, from a saved D1 SELECT export, and pins the window so anyone can re-run it.
//
// Input: `--d1-json <file>`, the output of a read-only SELECT of 1m bars (columns minute_ms, o, h, l, c), e.g.
//   npx wrangler d1 execute xauusd-signals --remote --json \
//     --command "SELECT minute_ms, o, h, l, c FROM ledger_bars_1m WHERE minute_ms < <end_ms> ORDER BY minute_ms" > ledger.json
// Accepted shapes: wrangler's `[{ results: [...] }]`, `{ results: [...] }`, or a plain row array. `--cross-d1-json <file>`
// (optional) takes a second source (e.g. one broker_bars_1m source) for a price-free cross-check only.
//
// Window: `--end <iso>` is required (the run is pinned). Minutes at or after it are dropped; 1m bars are aggregated to
// 15m and 1H buckets (UTC-aligned), and only complete buckets (15 / 60 distinct minutes) are kept. 4H and 1D are
// reported as insufficient when the bars cannot cover warmup + the grid's last horizon; they are never run short.
//
// Study, per timeframe (scripts/price-projection-study.mjs's rules, synthetic false, step 1, warmup 80, purged 5-fold with
// embargo = the grid's last horizon):
//   - as built (sigma_scale 1.0): coverage 80 / 50, CRPS against the random walk, waypoint ECE, folds in band;
//   - the sweep, sigma_scale 0.50..1.00 in 0.05 steps: the same metrics per scale over all origins (descriptive only:
//     choosing on these would tune on the test data);
//   - nested out of sample: in each fold the scale is chosen on the purged train origins only, then scored on that
//     fold's test origins; the pooled test origins give the OOS metrics and the gate verdict. The primary selector
//     (declared before any real run) is the lowest in-sample CRPS; the secondary is in-sample coverage 80 nearest 0.80.
// Scaling sigma rescales the fan and every waypoint's touch probability; the waypoints' levels are held at their
// as-built prices (the module places them from the unscaled fan), which the report states.
//
// Output: summary statistics only (counts, rates, CRPS in ATR units, ECE, window times, the input's sha256), never a
// price. Usage:
//   node scripts/studies/projection-phase0-d1.mjs --d1-json <file> --end <iso> [--cross-d1-json <file>] [--out <file>]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HORIZON_GRIDS, buildPriceProjection, buildProbabilisticFan, estimateDistribution, firstPassageTouchProb } from "../../src/price-projection.mjs";
import { INTERVAL_S, PROJECTION_GATES, atr14At, candidatesAt, computeEce, crpsLogNormal, evaluateProjectionCalibration, purgedKFold } from "../price-projection-study.mjs";

export const D1_STUDY = "cryptophys.projection-phase0-d1.v1";
/** sigma_scale 0.50..1.00 in 0.05 steps; 1.0 is the module as built. */
export const SWEEP_SCALES = Object.freeze(Array.from({ length: 11 }, (_, i) => Math.round((0.5 + i * 0.05) * 100) / 100));
export const D1_TIMEFRAMES = Object.freeze(["15m", "1H", "4H", "1D"]);
export const WARMUP = 80;
export const FOLDS = 5;
export const SELECTORS = Object.freeze({ primary: "is_crps_min", secondary: "is_cov80_nearest_0.80" });

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const r6 = (x) => (isNum(x) ? Math.round(x * 1000000) / 1000000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const iso = (ms) => (isNum(ms) ? new Date(ms).toISOString() : null);

/** Pure: the 1m rows of a D1 SELECT export (wrangler `[{ results }]`, `{ results }`, or a row array). */
export function parseD1Rows(value) {
  const rows = Array.isArray(value)
    ? (value.length && Array.isArray(value[0]?.results) ? value.flatMap((x) => x.results ?? []) : value)
    : Array.isArray(value?.results) ? value.results : [];
  return rows
    .map((r) => ({ minute_ms: Number(r.minute_ms), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c) }))
    .filter((r) => [r.minute_ms, r.o, r.h, r.l, r.c].every(isNum) && r.c > 0 && r.h >= r.l);
}

/**
 * Pure: 1m rows -> complete UTC-aligned buckets of `intervalS` closed by `endMs`. Duplicate minutes keep the first row
 * (and are counted, with how many disagree). Returns the bars (study shape) and the provenance counts.
 */
export function aggregateBars(rows, { intervalS, endMs }) {
  const step = intervalS * 1000, need = intervalS / 60;
  const byMinute = new Map();
  let duplicates = 0, conflicts = 0, afterEnd = 0;
  for (const r of rows) {
    if (r.minute_ms + 60000 > endMs) { afterEnd += 1; continue; }
    const prev = byMinute.get(r.minute_ms);
    if (prev) { duplicates += 1; if (prev.o !== r.o || prev.h !== r.h || prev.l !== r.l || prev.c !== r.c) conflicts += 1; continue; }
    byMinute.set(r.minute_ms, r);
  }
  const minutes = [...byMinute.values()].sort((a, b) => a.minute_ms - b.minute_ms);
  const buckets = new Map();
  for (const m of minutes) {
    const k = Math.floor(m.minute_ms / step) * step;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(m);
  }
  const bars = [];
  let partial = 0;
  for (const [k, ms] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    if (ms.length < need || k + step > endMs) { partial += 1; continue; }
    bars.push({
      open_time: iso(k), close_time: iso(k + step),
      open: ms[0].o, high: Math.max(...ms.map((x) => x.h)), low: Math.min(...ms.map((x) => x.l)), close: ms.at(-1).c
    });
  }
  return {
    bars,
    provenance: {
      minutes_used: minutes.length, minutes_after_end: afterEnd, duplicate_minutes: duplicates, conflicting_duplicates: conflicts,
      first_minute: iso(minutes[0]?.minute_ms), last_minute: iso(minutes.at(-1)?.minute_ms),
      buckets_complete: bars.length, buckets_partial_dropped: partial,
      first_bar_open: bars[0]?.open_time ?? null, last_bar_close: bars.at(-1)?.close_time ?? null
    }
  };
}

/**
 * Pure: per origin, the as-built projection and its per-scale scores. CRPS uses the harness's anchor (mu, sigma as the
 * module reports them); the fan and the touch probabilities use the module's own unrounded estimate, so scale 1.0 is
 * the module exactly. `consistency` counts scale-1.0 values that differ from the module's (expected 0).
 */
export function sweepOrigins(bars, { timeframe, scales = SWEEP_SCALES, warmup = WARMUP } = {}) {
  const horizons = HORIZON_GRIDS[timeframe], maxH = horizons.at(-1), intervalS = INTERVAL_S[timeframe];
  const list = Array.isArray(bars) ? bars : [];
  const origins = [];
  const consistency = { fan_mismatch: 0, touch_mismatch: 0 };
  for (let t = warmup; t < list.length - maxH; t++) {
    const nowMs = Date.parse(String(list[t]?.close_time ?? ""));
    if (!Number.isFinite(nowMs)) continue;
    const history = list.slice(0, t + 1);
    const proj = buildPriceProjection({ bars: history, timeframe, nowMs, intervalS, candidates: candidatesAt(history, nowMs), mode: "record" });
    if (!proj.available) continue;
    const dist = estimateDistribution(history);
    const close = list[t].close, atr = atr14At(list, t);
    if (!dist || !isNum(close) || !isNum(atr) || atr <= 0) continue;
    const { mu_per_bar: muA, sigma_per_bar: sigA } = proj.anchor;
    const sRw = atr / close;
    let hi = -Infinity, lo = Infinity;
    for (let i = t + 1; i <= t + maxH; i++) { hi = Math.max(hi, list[i].high); lo = Math.min(lo, list[i].low); }
    const wps = [proj.scenarios.base_case, proj.scenarios.invalidation_case]
      .flatMap((sc) => sc.waypoints)
      .filter((w) => w.role !== "anchor" && isNum(w.touch_prob) && w.touch_horizon === maxH)
      .map((w) => ({ price: w.price, p0: w.touch_prob, hit: w.price > close ? hi >= w.price : lo <= w.price }));
    const ys = horizons.map((h) => ({ h, y: list[t + h]?.close })).filter((x) => isNum(x.y) && x.y > 0);
    if (!ys.length) continue;
    let crpsRw = 0;
    for (const { h, y } of ys) crpsRw += crpsLogNormal(y, Math.log(close) - (sRw * sRw * h) / 2, sRw * Math.sqrt(h)) / atr;
    const per = scales.map((sc) => {
      const fan = buildProbabilisticFan({ close: dist.close, mu: dist.mu, sigma: sc * dist.sigma, horizons });
      let crps = 0, in80 = 0, in50 = 0;
      for (const { h, y } of ys) {
        const s = sc * sigA, muT = muA - (s * s) / 2;
        crps += crpsLogNormal(y, Math.log(close) + muT * h, s * Math.sqrt(h)) / atr;
        const f = fan.find((x) => x.h === h);
        if (y >= f.p10 && y <= f.p90) in80 += 1;
        if (y >= f.p25 && y <= f.p75) in50 += 1;
      }
      const touches = wps.map((w) => ({ p: firstPassageTouchProb({ close: dist.close, target: w.price, mu: dist.mu, sigma: sc * dist.sigma, horizon: maxH }), hit: w.hit }));
      if (sc === 1) {
        for (const { h } of ys) {
          const a = fan.find((x) => x.h === h), b = proj.fan.find((x) => x.h === h);
          if (a.p10 !== b.p10 || a.p90 !== b.p90 || a.p25 !== b.p25 || a.p75 !== b.p75) consistency.fan_mismatch += 1;
        }
        touches.forEach((x, i) => { if (x.p !== wps[i].p0) consistency.touch_mismatch += 1; });
      }
      return { crps: crps / ys.length, in80, in50, touches };
    });
    origins.push({ t, n: ys.length, crps_rw: crpsRw / ys.length, per });
  }
  return { origins, maxH, consistency };
}

/** Pure: the gate metrics over `rows` (origins), scoring each at the scale index `pick(row)`. */
export function metricsOf(rows, pick) {
  if (!rows.length) return null;
  let n = 0, in80 = 0, in50 = 0;
  const touches = [], crps = [], crpsRw = [];
  for (const r of rows) {
    const p = r.per[pick(r)];
    n += r.n; in80 += p.in80; in50 += p.in50; touches.push(...p.touches.filter((x) => isNum(x.p)));
    crps.push(p.crps); crpsRw.push(r.crps_rw);
  }
  const m = mean(crps), rw = mean(crpsRw);
  return {
    origins: rows.length, horizon_observations: n,
    coverage_80: r4(in80 / n), coverage_50: r4(in50 / n),
    crps_model_atr: r6(m), crps_rw_atr: r6(rw), crps_skill_score: rw > 0 ? r4(1 - m / rw) : null,
    waypoint_ece: computeEce(touches), waypoint_touch_samples: touches.length
  };
}

/** Pure: the four metric gates plus fold stability (PROJECTION_GATES), and whether all pass. */
export function gatesOf(m, foldsInBand) {
  const G = PROJECTION_GATES;
  const g = {
    coverage_80_ok: isNum(m?.coverage_80) && m.coverage_80 >= G.cov80[0] && m.coverage_80 <= G.cov80[1],
    coverage_50_ok: isNum(m?.coverage_50) && m.coverage_50 >= G.cov50[0] && m.coverage_50 <= G.cov50[1],
    crps_skill_positive: isNum(m?.crps_skill_score) && m.crps_skill_score > G.crps_skill_min,
    waypoint_ece_ok: (m?.waypoint_touch_samples ?? 0) >= G.min_ece_samples && isNum(m?.waypoint_ece) && m.waypoint_ece <= G.ece_max,
    folds_ok: foldsInBand >= G.folds_in_band_min
  };
  return { ...g, all_pass: Object.values(g).every(Boolean) };
}

const inBand80 = (c) => isNum(c) && c >= PROJECTION_GATES.cov80[0] && c <= PROJECTION_GATES.cov80[1];

/** Pure: the in-sample choice of scale index for `train` rows under `selector`. */
export function chooseScale(train, selector, scales = SWEEP_SCALES) {
  const ms = scales.map((_, i) => metricsOf(train, () => i));
  if (selector === SELECTORS.secondary) {
    return ms.reduce((b, m, i) => {
      const d = Math.abs(m.coverage_80 - 0.8), db = Math.abs(ms[b].coverage_80 - 0.8);
      return d < db - 1e-12 || (Math.abs(d - db) <= 1e-12 && m.crps_model_atr < ms[b].crps_model_atr) ? i : b;
    }, 0);
  }
  return ms.reduce((b, m, i) => (m.crps_model_atr < ms[b].crps_model_atr ? i : b), 0);
}

/** Pure: the sweep report for one timeframe from its bars. */
export function evaluateSweep(bars, { timeframe, scales = SWEEP_SCALES, warmup = WARMUP, folds = FOLDS } = {}) {
  const horizons = HORIZON_GRIDS[timeframe], maxH = horizons.at(-1);
  if (!Array.isArray(bars) || bars.length <= warmup + maxH) {
    return { timeframe, available: false, reason: "insufficient", bars: Array.isArray(bars) ? bars.length : 0, bars_needed: warmup + maxH + 1 };
  }
  const { origins, consistency } = sweepOrigins(bars, { timeframe, scales, warmup });
  if (!origins.length) return { timeframe, available: false, reason: "no_evaluable_origins", bars: bars.length };
  const idx = new Map(origins.map((r, i) => [r.t, i]));
  const splits = purgedKFold(origins.map((r) => r.t), { k: folds, labelBars: maxH, embargoBars: maxH })
    .filter((s) => s.train.length && s.test.length)
    .map((s) => ({ train: s.train.map((t) => origins[idx.get(t)]), test: s.test.map((t) => origins[idx.get(t)]) }));
  const i1 = scales.indexOf(1);

  const sweep = scales.map((sc, i) => {
    const m = metricsOf(origins, () => i);
    const foldCov = splits.map((s) => metricsOf(s.test, () => i).coverage_80);
    const inBand = foldCov.filter(inBand80).length;
    return { sigma_scale: sc, ...m, fold_coverage_80: foldCov, folds_in_band: inBand, gates: gatesOf(m, inBand) };
  });

  const nested = Object.fromEntries(Object.entries(SELECTORS).map(([role, selector]) => {
    const foldRows = splits.map((s) => {
      const k = chooseScale(s.train, selector, scales);
      const m = metricsOf(s.test, () => k);
      return { chosen_scale: scales[k], train_origins: s.train.length, test_origins: s.test.length, coverage_80: m.coverage_80, coverage_50: m.coverage_50, crps_skill_score: m.crps_skill_score };
    });
    const chosenOf = new Map();
    splits.forEach((s, f) => s.test.forEach((r) => chosenOf.set(r.t, scales.indexOf(foldRows[f].chosen_scale))));
    const oosRows = splits.flatMap((s) => s.test);
    const m = metricsOf(oosRows, (r) => chosenOf.get(r.t));
    const inBand = foldRows.filter((f) => inBand80(f.coverage_80)).length;
    return [role, { selector, folds: foldRows, oos: { ...m, folds_in_band: inBand }, gates: gatesOf(m, inBand) }];
  }));

  const asBuilt = sweep[i1];
  const anyScalePasses = sweep.filter((s) => s.gates.all_pass).map((s) => s.sigma_scale);
  return {
    timeframe, available: true, bars: bars.length, origins: origins.length,
    folds: { k: folds, label_bars: maxH, embargo_bars: maxH, used: splits.length },
    consistency,
    as_built: asBuilt,
    sweep,
    nested_oos: nested,
    scales_passing_all_gates_descriptive: anyScalePasses,
    verdict: nested.primary.gates.all_pass ? "gates_pass_oos" : "hold"
  };
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** Pure apart from the study calls: the price-free summary from parsed rows. */
export function runD1Phase0(rows, { endIso, crossRows = null, inputSha = null, crossSha = null, timeframes = D1_TIMEFRAMES } = {}) {
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(endMs)) throw new Error("--end <iso> is required (the run is pinned)");
  const out = {
    schema: D1_STUDY, end: iso(endMs), synthetic: false,
    input: { rows: rows.length, sha256: inputSha },
    gates: PROJECTION_GATES, sweep_scales: SWEEP_SCALES, selectors: SELECTORS, warmup: WARMUP,
    waypoint_levels: "held at the as-built prices; only the touch probabilities are rescaled",
    timeframes: {}
  };
  for (const tf of timeframes) {
    const { bars, provenance } = aggregateBars(rows, { intervalS: INTERVAL_S[tf], endMs });
    const sweep = evaluateSweep(bars, { timeframe: tf });
    const harness = sweep.available ? evaluateProjectionCalibration(bars, { timeframe: tf, step: 1, synthetic: false }).report : null;
    out.timeframes[tf] = {
      window: provenance,
      ...sweep,
      harness_as_built: harness && {
        coverage_80: harness.coverage_80, coverage_50: harness.coverage_50, crps_skill_score: harness.crps_skill_score,
        waypoint_ece: harness.waypoint_ece, waypoint_touch_samples: harness.waypoint_touch_samples,
        folds_in_band: harness.folds?.in_band, pbo_sigma_scale: harness.folds?.pbo_sigma_scale, verdict: harness.verdict
      }
    };
  }
  if (crossRows) out.cross_check = crossCheck(rows, crossRows, { endMs, inputSha: crossSha });
  return out;
}

/** Pure: a price-free comparison of two 1m sources on their shared complete 15m buckets (log returns only). */
export function crossCheck(rows, crossRows, { endMs, inputSha = null }) {
  const a = aggregateBars(rows, { intervalS: 900, endMs }).bars, b = aggregateBars(crossRows, { intervalS: 900, endMs }).bars;
  const bMap = new Map(b.map((x) => [x.open_time, x]));
  const pairs = [];
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1], q = a[i];
    if (Date.parse(q.open_time) - Date.parse(p.open_time) !== 900000) continue;
    const bp = bMap.get(p.open_time), bq = bMap.get(q.open_time);
    if (bp && bq) pairs.push([Math.log(q.close / p.close), Math.log(bq.close / bp.close)]);
  }
  let corr = null;
  if (pairs.length > 2) {
    const mx = mean(pairs.map((x) => x[0])), my = mean(pairs.map((x) => x[1]));
    let sxy = 0, sxx = 0, syy = 0;
    for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
    corr = sxx > 0 && syy > 0 ? r4(sxy / Math.sqrt(sxx * syy)) : null;
  }
  const crossSweep = evaluateSweep(b, { timeframe: "15m" });
  return {
    input: { rows: crossRows.length, sha256: inputSha },
    buckets_15m: { primary: a.length, cross: b.length, shared_consecutive_pairs: pairs.length },
    log_return_correlation_15m: corr,
    as_built_15m: crossSweep.available ? { coverage_80: crossSweep.as_built.coverage_80, coverage_50: crossSweep.as_built.coverage_50, crps_skill_score: crossSweep.as_built.crps_skill_score, waypoint_ece: crossSweep.as_built.waypoint_ece } : { available: false, reason: crossSweep.reason }
  };
}

export function runCli(argv, { log = console.log } = {}) {
  let file = null, cross = null, endIso = null, outFile = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--d1-json") file = argv[++i];
    else if (a === "--cross-d1-json") cross = argv[++i];
    else if (a === "--end") endIso = argv[++i];
    else if (a === "--out") outFile = argv[++i];
  }
  if (!file || !endIso || !Number.isFinite(Date.parse(endIso))) {
    log("[projection-phase0-d1] refused: give --d1-json <1m bars export> and --end <iso> (the run is pinned)");
    return { status: 1 };
  }
  const raw = fs.readFileSync(file);
  const crossRaw = cross ? fs.readFileSync(cross) : null;
  const summary = runD1Phase0(parseD1Rows(JSON.parse(raw.toString("utf8"))), {
    endIso: new Date(endIso).toISOString(),
    inputSha: sha256(raw),
    crossRows: crossRaw ? parseD1Rows(JSON.parse(crossRaw.toString("utf8"))) : null,
    crossSha: crossRaw ? sha256(crossRaw) : null
  });
  for (const [tf, r] of Object.entries(summary.timeframes)) {
    if (!r.available) { log(`[projection-phase0-d1] ${tf}: ${r.reason} (${r.bars} bars, ${r.bars_needed ?? "?"} needed)`); continue; }
    const p = r.nested_oos.primary;
    log(`[projection-phase0-d1] ${tf}: ${r.bars} bars, ${r.origins} origins; as built cov80=${r.as_built.coverage_80} cov50=${r.as_built.coverage_50} skill=${r.as_built.crps_skill_score} ece=${r.as_built.waypoint_ece}; OOS (${p.selector}) cov80=${p.oos.coverage_80} cov50=${p.oos.coverage_50} skill=${p.oos.crps_skill_score} ece=${p.oos.waypoint_ece} folds_in_band=${p.oos.folds_in_band}: ${r.verdict}`);
  }
  if (outFile) { fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(summary, null, 2) + "\n"); log(`[projection-phase0-d1] wrote ${outFile}`); }
  return { status: 0, summary };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { process.exitCode = runCli(process.argv.slice(2)).status; } catch (e) { console.error(`[projection-phase0-d1] ${e.message}`); process.exitCode = 1; }
}
