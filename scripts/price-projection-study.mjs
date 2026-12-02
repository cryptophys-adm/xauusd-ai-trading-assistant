#!/usr/bin/env node
// Phase 0 Offline Calibration Study for `cryptophys.price-projection.v1`.
// Evaluates strict no-lookahead walk-forward quantile coverage [P10,P90]/[P25,P75],
// Pinball Loss / CRPS skill vs. random walk, and 10-bin first-passage touch ECE.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  HORIZON_GRIDS,
  buildPriceProjection,
  buildProbabilisticFan,
  firstPassageTouchProb,
  normalizeTimeframe
} from "../src/price-projection.mjs";

const QUANTILES = Object.freeze([
  { key: "p10", q: 0.10 },
  { key: "p25", q: 0.25 },
  { key: "p50", q: 0.50 },
  { key: "p75", q: 0.75 },
  { key: "p90", q: 0.90 }
]);

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const r6 = (x) => (isNum(x) ? Math.round(x * 1000000) / 1000000 : null);

/** Deterministic PRNG + Box-Muller synthetic OHLC series for smoke testing & unit verification. */
export function generateSyntheticBars({
  count = 320,
  startPrice = 3500,
  sigma = 0.0015,
  drift = 0,
  seed = 42,
  intervalS = 900
} = {}) {
  let state = (seed >>> 0) || 1;
  const nextU = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return Math.max(1e-9, state / 4294967296);
  };
  const nextZ = () => Math.sqrt(-2 * Math.log(nextU())) * Math.cos(2 * Math.PI * nextU());

  const bars = [];
  let price = startPrice;
  const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const muT = drift - (sigma * sigma) / 2;

  for (let i = 0; i < count; i++) {
    const open = price;
    // Split each bar into 4 micro-steps so intra-bar high/low realistically reflect GBM path extremes
    let hi = open, lo = open, cur = open;
    const subSigma = sigma / 2;
    const subMuT = muT / 4;
    for (let s = 0; s < 4; s++) {
      cur = cur * Math.exp(subMuT + subSigma * nextZ());
      if (cur > hi) hi = cur;
      if (cur < lo) lo = cur;
    }
    price = cur;
    const openMs = baseMs + i * intervalS * 1000;
    const closeMs = openMs + intervalS * 1000;
    bars.push({
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(closeMs).toISOString(),
      open: Number(open.toFixed(2)),
      high: Number(hi.toFixed(2)),
      low: Number(lo.toFixed(2)),
      close: Number(cur.toFixed(2)),
      volume: 100
    });
  }
  return bars;
}

function pinballLoss(y, qHat, q) {
  const err = y - qHat;
  return err >= 0 ? q * err : (q - 1) * err;
}

function rollingRwSigma(bars, t, rwWindow) {
  const start = Math.max(1, t - rwWindow + 1);
  const rets = [];
  for (let i = start; i <= t; i++) {
    const c1 = bars[i]?.close ?? bars[i]?.c;
    const c0 = bars[i - 1]?.close ?? bars[i - 1]?.c;
    if (isNum(c1) && isNum(c0) && c1 > 0 && c0 > 0) rets.push(Math.log(c1 / c0));
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance);
}

function computeEce(samples, bins = 10) {
  if (!samples.length) return null;
  const buckets = Array.from({ length: bins }, () => ({ n: 0, pSum: 0, ySum: 0 }));
  for (const s of samples) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(s.p * bins)));
    buckets[idx].n += 1;
    buckets[idx].pSum += s.p;
    buckets[idx].ySum += s.hit ? 1 : 0;
  }
  let ece = 0;
  for (const b of buckets) {
    if (b.n === 0) continue;
    ece += (b.n / samples.length) * Math.abs(b.ySum / b.n - b.pSum / b.n);
  }
  return r4(ece);
}

/**
 * Walk-forward offline calibration evaluation (zero lookahead: step t only sees bars[0..t]).
 */
export function evaluateProjectionCalibration(
  bars,
  { timeframe = "15m", step = 1, warmup = 80, rwWindow = 20, barrierSigmas = [1.0, 1.5], eceBins = 10 } = {}
) {
  const tf = normalizeTimeframe(timeframe);
  const horizons = HORIZON_GRIDS[tf] ?? HORIZON_GRIDS["15m"];
  const maxH = horizons[horizons.length - 1];
  const list = Array.isArray(bars) ? bars : [];
  if (list.length <= warmup + maxH) {
    return { available: false, reason: "insufficient_bars_for_walk_forward", timeframe: tf, total_bars: list.length };
  }

  const perHorizon = new Map(horizons.map((h) => [h, {
    n: 0,
    in80: 0,
    in50: 0,
    pinballModel: Object.fromEntries(QUANTILES.map((q) => [q.key, 0])),
    pinballRw: Object.fromEntries(QUANTILES.map((q) => [q.key, 0]))
  }]));
  const touchSamples = [];
  let stepsEvaluated = 0;

  for (let t = warmup; t < list.length - maxH; t += Math.max(1, step)) {
    const history = list.slice(0, t + 1);
    const proj = buildPriceProjection({ bars: history, timeframe: tf, mode: "record" });
    if (!proj.available || !proj.anchor) continue;

    const rwSig = rollingRwSigma(list, t, rwWindow);
    if (!isNum(rwSig) || rwSig <= 0) continue;
    const rwFan = buildProbabilisticFan({ close: proj.anchor.close, mu: 0, sigma: rwSig, horizons });
    const rwByH = new Map(rwFan.map((row) => [row.h, row]));

    stepsEvaluated += 1;

    for (const row of proj.fan) {
      const targetBar = list[t + row.h];
      const y = targetBar?.close ?? targetBar?.c;
      const rwRow = rwByH.get(row.h);
      if (!isNum(y) || !rwRow) continue;

      const stat = perHorizon.get(row.h);
      stat.n += 1;
      if (y >= row.p10 && y <= row.p90) stat.in80 += 1;
      if (y >= row.p25 && y <= row.p75) stat.in50 += 1;
      for (const q of QUANTILES) {
        stat.pinballModel[q.key] += pinballLoss(y, row[q.key], q.q);
        stat.pinballRw[q.key] += pinballLoss(y, rwRow[q.key], q.q);
      }
    }

    // Touch probability calibration on symmetric +-k * sigma * sqrt(H) barriers at median & max horizons
    const close = proj.anchor.close;
    const sigma = proj.anchor.sigma_per_bar;
    const mu = proj.anchor.mu_per_bar;
    const checkHorizons = [...new Set([horizons[Math.floor(horizons.length / 2)], maxH])];

    for (const H of checkHorizons) {
      let winHi = -Infinity, winLo = Infinity;
      for (let i = t + 1; i <= t + H; i++) {
        const hi = list[i]?.high ?? list[i]?.h ?? list[i]?.close ?? list[i]?.c;
        const lo = list[i]?.low ?? list[i]?.l ?? list[i]?.close ?? list[i]?.c;
        if (isNum(hi) && hi > winHi) winHi = hi;
        if (isNum(lo) && lo < winLo) winLo = lo;
      }
      if (!Number.isFinite(winHi) || !Number.isFinite(winLo)) continue;

      for (const k of barrierSigmas) {
        const upBarrier = close * Math.exp(k * sigma * Math.sqrt(H));
        const dnBarrier = close * Math.exp(-k * sigma * Math.sqrt(H));
        const pUp = firstPassageTouchProb({ close, target: upBarrier, mu, sigma, horizon: H });
        const pDn = firstPassageTouchProb({ close, target: dnBarrier, mu, sigma, horizon: H });
        if (isNum(pUp)) touchSamples.push({ p: pUp, hit: winHi >= upBarrier });
        if (isNum(pDn)) touchSamples.push({ p: pDn, hit: winLo <= dnBarrier });
      }
    }
  }

  let totalObs = 0, totalIn80 = 0, totalIn50 = 0;
  let totalPinballModel = 0, totalPinballRw = 0;
  const byHorizon = [];

  for (const h of horizons) {
    const s = perHorizon.get(h);
    if (!s || s.n === 0) continue;
    totalObs += s.n;
    totalIn80 += s.in80;
    totalIn50 += s.in50;
    const crpsModel = QUANTILES.reduce((acc, q) => acc + s.pinballModel[q.key], 0) / (QUANTILES.length * s.n);
    const crpsRw = QUANTILES.reduce((acc, q) => acc + s.pinballRw[q.key], 0) / (QUANTILES.length * s.n);
    totalPinballModel += QUANTILES.reduce((acc, q) => acc + s.pinballModel[q.key], 0);
    totalPinballRw += QUANTILES.reduce((acc, q) => acc + s.pinballRw[q.key], 0);
    byHorizon.push({
      h,
      n: s.n,
      coverage_80: r4(s.in80 / s.n),
      coverage_50: r4(s.in50 / s.n),
      crps_proxy_model: r6(crpsModel),
      crps_proxy_rw: r6(crpsRw),
      pinball_loss_by_quantile: Object.fromEntries(QUANTILES.map((q) => [q.key, r6(s.pinballModel[q.key] / s.n)]))
    });
  }

  const coverage80 = totalObs > 0 ? r4(totalIn80 / totalObs) : null;
  const coverage50 = totalObs > 0 ? r4(totalIn50 / totalObs) : null;
  const crpsModel = totalObs > 0 ? totalPinballModel / (QUANTILES.length * totalObs) : null;
  const crpsRw = totalObs > 0 ? totalPinballRw / (QUANTILES.length * totalObs) : null;
  const crpsSkill = isNum(crpsModel) && isNum(crpsRw) && crpsRw > 0 ? r4(1 - crpsModel / crpsRw) : null;
  const touchEce = computeEce(touchSamples, eceBins);

  const coverage80Ok = isNum(coverage80) && coverage80 >= 0.75 && coverage80 <= 0.85;
  const coverage50Ok = isNum(coverage50) && coverage50 >= 0.45 && coverage50 <= 0.55;
  const crpsSkillPositive = isNum(crpsSkill) && crpsSkill >= 0;
  const touchEceOk = isNum(touchEce) && touchEce <= 0.05;

  return {
    available: stepsEvaluated > 0,
    timeframe: tf,
    steps_evaluated: stepsEvaluated,
    horizon_observations: totalObs,
    touch_observations: touchSamples.length,
    coverage_80: coverage80,
    coverage_50: coverage50,
    crps_proxy_model: r6(crpsModel),
    crps_proxy_rw: r6(crpsRw),
    crps_skill_score: crpsSkill,
    touch_ece: touchEce,
    gates: {
      coverage_80_ok: coverage80Ok,
      coverage_50_ok: coverage50Ok,
      crps_skill_positive: crpsSkillPositive,
      touch_ece_ok: touchEceOk,
      promote_ready: coverage80Ok && coverage50Ok && crpsSkillPositive && touchEceOk
    },
    by_horizon: byHorizon
  };
}

function parseBarsFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) return JSON.parse(raw);
  if (raw.startsWith("{")) {
    const obj = JSON.parse(raw);
    if (Array.isArray(obj)) return obj;
    if (Array.isArray(obj.candles)) return obj.candles;
    if (Array.isArray(obj.bars)) return obj.bars;
  }
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function runCli(argv) {
  const args = new Map();
  let synthetic = false, asJson = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--synthetic") synthetic = true;
    else if (a === "--json") asJson = true;
    else if (a.startsWith("--") && i + 1 < argv.length) { args.set(a, argv[i + 1]); i += 1; }
  }
  const tf = args.get("--tf") ?? "15m";
  const step = Number(args.get("--step") ?? 1);
  const input = args.get("--input");
  const bars = synthetic || !input ? generateSyntheticBars({ count: 320 }) : parseBarsFile(path.resolve(input));
  const report = evaluateProjectionCalibration(bars, { timeframe: tf, step: Number.isFinite(step) ? step : 1 });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[price-projection-study] tf=${report.timeframe} steps=${report.steps_evaluated} cov80=${report.coverage_80} cov50=${report.coverage_50} crps_skill=${report.crps_skill_score} touch_ece=${report.touch_ece} promote_ready=${report.gates?.promote_ready}`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runCli(process.argv.slice(2));
}
