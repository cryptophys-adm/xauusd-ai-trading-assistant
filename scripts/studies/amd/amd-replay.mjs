// AMD Calibration Study — Offline Replay, IS/OOS Grid Search & Cost-Stressed Validation (`xauusd#707` PR 2).
// Strictly offline & read-only: reuses quant-dataset, quant-cost-model, quant-replay-cli, and amd-analyzer.
// Never mutates AMD_DEFAULTS in src/; emits candidate calibrated parameters for Owner review on real data.
//
// Usage:
//   Real extracted data:  node scripts/studies/amd/amd-replay.mjs --data <dir> [--is-ratio 0.60] [--out <report.json>]
//   Deterministic smoke:  node scripts/studies/amd/amd-replay.mjs --smoke [--out <report.json>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateQuantBars, verifyNoLookahead } from "../../../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, utcSessionOf } from "../../../src/quant-cost-model.mjs";
import { analyzeAmd, AMD_DEFAULTS } from "../../../src/amd-analyzer.mjs";
import { runQuantExperiment, summarizeTradeR } from "../../quant-replay-cli.mjs";

export const AMD_CALIBRATION_SCHEMA = "cryptophys.amd-calibration.v1";

const M15_MS = 15 * 60_000;
const H1_MS = 3_600_000;
const M15_SEC = 900;
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const iso = (ms) => new Date(ms).toISOString();

/** Pure: builds deterministic seeded M15 smoke bars with Asia accumulation, London sweep, and NY distribution cycles. */
export function generateSeededAmdSmokeBars(cycles = 12, startIso = "2026-10-05T00:00:00Z") {
  const bars = [];
  let cursorMs = Date.parse(startIso);
  let anchor = 2650.0;

  const pushBar = (o, h, l, c) => {
    while (new Date(cursorMs).getUTCDay() === 0 || new Date(cursorMs).getUTCDay() === 6) cursorMs += M15_MS;
    bars.push({
      time: Math.floor(cursorMs / 1000),
      open_time: iso(cursorMs),
      close_time: iso(cursorMs + M15_MS),
      open: r4(o),
      high: r4(h),
      low: r4(l),
      close: r4(c)
    });
    cursorMs += M15_MS;
  };

  for (let c = 0; c < cycles; c += 1) {
    const dir = c % 2 === 0 ? 1 : -1;
    // 1. Tight Accumulation box (~24 M15 bars = 6h) with internal swing at bar 20 & 21
    for (let i = 0; i < 24; i += 1) {
      if (i === 20) pushBar(anchor - 0.4, anchor + 2.2, anchor - 1.1, anchor + 0.4);
      else if (i === 21) pushBar(anchor + 0.4, anchor + 1.1, anchor - 2.2, anchor - 0.4);
      else {
        const up = i % 2 === 0;
        pushBar(
          anchor + (up ? -0.4 : 0.4),
          anchor + (up ? 2.0 : 1.5),
          anchor - (up ? 1.5 : 2.0),
          anchor + (up ? 0.4 : -0.4)
        );
      }
    }
    // 2. Judas Manipulation sweep + wick reclaim + Distribution MSS/FVG + Follow-through (26 bars)
    if (dir > 0) {
      pushBar(anchor - 0.5, anchor - 0.1, anchor - 4.6, anchor - 0.8); // down sweep + reclaim
      pushBar(anchor - 0.8, anchor + 3.8, anchor - 0.8, anchor + 3.4); // bullish displacement + MSS
      pushBar(anchor + 3.4, anchor + 5.2, anchor + 1.2, anchor + 4.8); // bullish FVG + follow-through
      for (let k = 0; k < 23; k += 1) {
        const step = k < 10 ? 0.25 : -0.05;
        const next = anchor + 4.8 + (k + 1) * step;
        pushBar(anchor + 4.8 + k * step, next + 1.2, next - 1.0, next);
      }
      anchor = bars.at(-1).close;
    } else {
      pushBar(anchor + 0.5, anchor + 4.6, anchor + 0.1, anchor + 0.8); // up sweep + reclaim
      pushBar(anchor + 0.8, anchor + 0.8, anchor - 3.8, anchor - 3.4); // bearish displacement + MSS
      pushBar(anchor - 3.4, anchor - 1.2, anchor - 5.2, anchor - 4.8); // bearish FVG + follow-through
      for (let k = 0; k < 23; k += 1) {
        const step = k < 10 ? -0.25 : 0.05;
        const next = anchor - 4.8 + (k + 1) * step;
        pushBar(anchor - 4.8 + k * step, next + 1.0, next - 1.2, next);
      }
      anchor = bars.at(-1).close;
    }
  }
  return bars;
}

function nyHourOf(ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit" }).formatToParts(new Date(ms));
  return Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
}

export function sessionOf(ms) {
  const h = nyHourOf(ms);
  if (h >= 19 || h < 3) return "ASIA";
  if (h >= 3 && h < 8) return "LONDON";
  if (h >= 8 && h < 12) return "NY_AM";
  if (h >= 12 && h < 16) return "NY_PM";
  return "OFF";
}

function computeAtr14(bars) {
  if (!Array.isArray(bars) || bars.length < 15) return null;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i += 1) {
    const prevC = bars[i - 1].close;
    sum += Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prevC), Math.abs(bars[i].low - prevC));
  }
  return sum > 0 ? sum / 14 : null;
}

function aggregateToH1(m15Bars) {
  const groups = new Map();
  for (const b of m15Bars) {
    const ms = b.time * 1000;
    const hourMs = ms - (ms % H1_MS);
    if (!groups.has(hourMs)) groups.set(hourMs, []);
    groups.get(hourMs).push(b);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([ms, bs]) => ({
    time: Math.floor(ms / 1000),
    open_time: iso(ms),
    close_time: iso(ms + H1_MS),
    open: bs[0].open,
    high: Math.max(...bs.map((b) => b.high)),
    low: Math.min(...bs.map((b) => b.low)),
    close: bs.at(-1).close
  }));
}

function replayAmdSeries(bars, h1Bars, params, { windowBars = 120, warmupBars = 40 } = {}) {
  const results = [];
  for (let i = warmupBars - 1; i < bars.length; i += 1) {
    const slice = bars.slice(Math.max(0, i + 1 - windowBars), i + 1);
    const closeMs = Date.parse(bars[i].close_time);
    const h1Slice = h1Bars.filter((b) => Date.parse(b.close_time) <= closeMs).slice(-60);
    const atr1h = computeAtr14(h1Slice);
    const atr15 = computeAtr14(slice);
    const res = analyzeAmd(slice, { atr15, atr1h, htfBias: "NEUTRAL", corroboration: {}, params });
    results.push({
      bar_idx: i,
      close_ms: closeMs,
      close_time: bars[i].close_time,
      session: sessionOf(closeMs),
      state: res.state,
      direction: res.direction,
      score: res.score,
      extreme_price: res.manipulation?.extreme_price ?? null,
      draw_target: res.distribution?.draw_target ?? null,
      reclaimed: res.manipulation?.reclaimed ?? false,
      mss_confirmed: res.distribution?.mss_confirmed ?? false,
      fvg_box: res.distribution?.fvg_box ?? null,
      // The reported box's identity (its first and last bar's open time), so a cycle is counted once per box.
      box: res.accumulation && Number.isInteger(res.accumulation.start_idx) && Number.isInteger(res.accumulation.end_idx)
        ? `${slice[res.accumulation.start_idx]?.open_time ?? "?"}|${slice[res.accumulation.end_idx]?.open_time ?? "?"}`
        : null
    });
  }
  return results;
}

// ---- Point-in-time structure replay (the AMD structure study, scripts/studies/amd/amd-structure-replay.mjs) ----------

const emaSeries = (values, n) => {
  const k = 2 / (n + 1), out = [];
  let e = null;
  for (let i = 0; i < values.length; i += 1) {
    e = e == null ? values[i] : values[i] * k + e * (1 - k);
    out.push(i + 1 >= n ? e : null);
  }
  return out;
};

/**
 * Pure: the HTF bias rebuilt from closed 1H and 4H bars only, as a stand-in for the live strategy direction (which comes
 * from the D1/4H/1H rooms and cannot be replayed). The 4H trend is the sign of EMA20 - EMA50 on the 4H closes; the 1H
 * lean is the sign of the 1H close against its EMA20. The bias is the trend unless the 1H leans against it, mirroring
 * buildStrategy's "the trend is X and the 1-hour room does not lean against it". Each EMA value depends only on bars at
 * or before it, so the series is point-in-time. Returns a lookup closeMs -> "BULLISH" | "BEARISH" | "NEUTRAL".
 */
export function htfBiasLookup(h1Bars = [], h4Bars = []) {
  const prep = (bars, n) => {
    const closeMs = bars.map((b) => Date.parse(b.close_time));
    return { closeMs, bars, ema: emaSeries(bars.map((b) => b.close), n) };
  };
  const h4Fast = prep(h4Bars, 20), h4Slow = emaSeries(h4Bars.map((b) => b.close), 50);
  const h1 = prep(h1Bars, 20);
  const lastAtOrBefore = (closeMs, t) => {
    let lo = 0, hi = closeMs.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (closeMs[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  };
  return (t) => {
    const i4 = lastAtOrBefore(h4Fast.closeMs, t), i1 = lastAtOrBefore(h1.closeMs, t);
    if (i4 < 0 || i1 < 0 || !isNum(h4Fast.ema[i4]) || !isNum(h4Slow[i4]) || !isNum(h1.ema[i1])) return "NEUTRAL";
    const trend = Math.sign(h4Fast.ema[i4] - h4Slow[i4]);
    const lean = Math.sign(h1.bars[i1].close - h1.ema[i1]);
    const dir = trend !== 0 && lean !== -trend ? trend : 0;
    return dir > 0 ? "BULLISH" : dir < 0 ? "BEARISH" : "NEUTRAL";
  };
}

/** The 14-period ATR the strategy engine reads (src/strategy-engine.mjs `atr`: the mean of the last 14 true ranges). */
function atrLast14(bars) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const tr = [];
  for (let i = Math.max(1, bars.length - 14); i < bars.length; i += 1) {
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close)));
  }
  return tr.length ? tr.reduce((s, v) => s + v, 0) / tr.length : null;
}

/**
 * Pure: the AMD structure reading at every closed 15m bar, point-in-time, the way the Decision Engine reads it
 * (`analyzeAmd(m15Bars.slice(-120), { atr1h: strategy.atr_h1, htfBias, corroboration })`, src/decision-engine.mjs):
 * the last `windowBars` 15m bars at or before the close, the 1H ATR from 1H bars closed at or before it, and the HTF
 * bias from `biasAt(closeMs)` (htfBiasLookup). Lens B and GMI corroboration cannot be rebuilt from bars and are passed
 * as none (`corroboration: {}`), so the htf_corroboration pillar holds the bias part only (at most 0.12 of its 0.20).
 * Each reading keeps the box identity, the MSS and displacement ages in bars, and the plan geometry a rule needs; the
 * geometry stays in memory and is never written to a report.
 */
export function replayAmdStructure(m15, h1, { biasAt = () => "NEUTRAL", windowBars = 120, warmupBars = AMD_DEFAULTS.minBars, params = AMD_DEFAULTS, fromIdx = 0 } = {}) {
  const cfg = { ...AMD_DEFAULTS, ...params };
  const h1Close = h1.map((b) => Date.parse(b.close_time));
  const out = [];
  let h1Ptr = -1;
  for (let i = Math.max(warmupBars - 1, fromIdx); i < m15.length; i += 1) {
    const closeMs = Date.parse(m15[i].close_time);
    while (h1Ptr + 1 < h1.length && h1Close[h1Ptr + 1] <= closeMs) h1Ptr += 1;
    const slice = m15.slice(Math.max(0, i + 1 - windowBars), i + 1);
    const atr1h = h1Ptr >= 1 ? atrLast14(h1.slice(Math.max(0, h1Ptr - 20), h1Ptr + 1)) : null;
    const htfBias = biasAt(closeMs);
    const res = analyzeAmd(slice, { atr1h, htfBias, corroboration: {}, params: cfg });
    const base = i - (slice.length - 1);
    const absIdx = (k) => (Number.isInteger(k) ? base + k : null);
    const dir = res.direction || 0;
    let dispIdx = null;
    if (res.manipulation?.reclaimed && Number.isInteger(res.manipulation.reclaim_idx)) {
      const a15 = atrLast14(slice);
      for (let k = res.manipulation.reclaim_idx; k < slice.length && a15; k += 1) {
        const b = slice[k], body = Math.abs(b.close - b.open), span = Math.max(b.high - b.low, 1e-6);
        if (body / a15 >= cfg.displacementBodyAtr && body / span >= cfg.displacementEff && (dir > 0 ? b.close > b.open : b.close < b.open)) { dispIdx = absIdx(k); break; }
      }
    }
    const mssIdx = res.distribution?.mss_confirmed ? absIdx(res.distribution.mss_idx) : null;
    const acc = res.accumulation;
    out.push({
      bar_idx: i,
      close_ms: closeMs,
      state: res.state,
      direction: dir,
      score: res.score,
      htf_bias: htfBias,
      // The manipulation sweep was reclaimed (PR-RFC1's MANIPULATION_ACTIVE guard reads MANIPULATION && !reclaimed).
      reclaimed: Boolean(res.manipulation?.reclaimed),
      mss_confirmed: Boolean(res.distribution?.mss_confirmed),
      bars_since_mss: mssIdx != null ? i - mssIdx : null,
      bars_since_displacement: dispIdx != null ? i - dispIdx : null,
      identity: acc && mssIdx != null ? `${dir}|${m15[absIdx(acc.start_idx)]?.open_time}|${m15[absIdx(acc.end_idx)]?.open_time}|${m15[mssIdx]?.open_time}` : null,
      geometry: {
        extreme: res.manipulation?.extreme_price ?? null,
        draw: res.distribution?.draw_target ?? null,
        fvg: res.distribution?.fvg_box ? { low: res.distribution.fvg_box.low, high: res.distribution.fvg_box.high } : null,
        atr1h
      }
    });
  }
  return out;
}

export function classifierMetrics(results = []) {
  const total = results.length || 1;
  const byState = {};
  const bySession = { ASIA: 0, LONDON: 0, NY_AM: 0, NY_PM: 0, OFF: 0 };
  for (const r of results) {
    byState[r.state] = (byState[r.state] ?? 0) + 1;
    bySession[r.session] = (bySession[r.session] ?? 0) + 1;
  }
  const accCount = byState.ACCUMULATION ?? 0;
  const manipCount = (byState.MANIPULATION ?? 0) + (byState.DISTRIBUTION ?? 0);
  const invalidatedCount = byState.INVALIDATED ?? 0;
  const distCount = byState.DISTRIBUTION ?? 0;

  // A complete cycle is one accumulation box that reached a reclaimed sweep and a confirmed MSS (DISTRIBUTION),
  // counted once per box. Before, the counter needed an ACCUMULATION reading first, but analyzeAmd reports the most
  // progressed box in its window (DISTRIBUTION > MANIPULATION > INVALIDATED > ACCUMULATION), so a fresh box almost
  // never shows as ACCUMULATION while an older swept box is in view: 0 cycles on every real split.
  const cycleBoxes = new Set(results.filter((r) => r.state === "DISTRIBUTION" && r.reclaimed && r.mss_confirmed && r.box).map((r) => `${r.direction}|${r.box}`));
  const boxesSeen = new Set(results.filter((r) => r.box).map((r) => r.box)).size;
  let sequenceCycles = 0;
  let phase = "NONE";
  for (const r of results) {
    if (phase === "NONE" && r.state === "ACCUMULATION") phase = "ACC";
    else if (phase === "ACC" && (r.state === "MANIPULATION" || r.state === "DISTRIBUTION")) phase = "MANIP";
    else if (phase === "MANIP" && r.state === "DISTRIBUTION") {
      sequenceCycles += 1;
      phase = "DONE";
    } else if (["NONE", "EXPIRED", "INVALIDATED", "INSUFFICIENT_DATA", "ACCUMULATION"].includes(r.state) && r.state !== "ACCUMULATION") {
      phase = "NONE";
    } else if (phase === "DONE" && r.state === "ACCUMULATION") {
      phase = "ACC";
    }
  }

  return {
    bars_evaluated: results.length,
    state_distribution: byState,
    session_counts: bySession,
    accumulation_rate: r4(accCount / total),
    false_sweep_rate: r4(manipCount + invalidatedCount > 0 ? invalidatedCount / (manipCount + invalidatedCount) : 0),
    mss_reach_rate: r4(manipCount > 0 ? distCount / manipCount : 0),
    complete_amd_cycles: cycleBoxes.size,
    // The old count (ACCUMULATION, then MANIPULATION, then DISTRIBUTION as consecutive readings), kept to show the shift.
    sequence_cycles: sequenceCycles,
    boxes_seen: boxesSeen,
    distribution_count: distCount,
    invalidated_count: invalidatedCount,
    expired_count: byState.EXPIRED ?? 0
  };
}

function simulateCounterfactualTrades(bars, results, { minScore = 0.50, maxHoldBars = 24, lots = 0.1 } = {}) {
  const trades = [];
  let busyUntil = -1;
  for (const r of results) {
    if (r.bar_idx <= busyUntil || r.state !== "DISTRIBUTION" || r.score < minScore || r.direction === 0 || !isNum(r.extreme_price)) continue;
    const entryIdx = r.bar_idx + 1;
    if (entryIdx >= bars.length) continue;
    const dir = r.direction;
    const entry = bars[entryIdx].open;
    const stop = r.extreme_price - dir * 0.10;
    const risk = dir * (entry - stop);
    if (!(risk > 0)) continue;
    const target = isNum(r.draw_target) && dir * (r.draw_target - entry) >= 1.2 * risk ? r.draw_target : entry + dir * 2.0 * risk;

    let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars);
    let exitPrice = bars[exitIdx].close;
    for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + maxHoldBars); j += 1) {
      const hitStop = dir > 0 ? bars[j].low <= stop : bars[j].high >= stop;
      const hitTp = dir > 0 ? bars[j].high >= target : bars[j].low <= target;
      if (hitStop) { exitIdx = j; exitPrice = stop; break; }
      if (hitTp) { exitIdx = j; exitPrice = target; break; }
    }
    busyUntil = exitIdx;
    trades.push({
      side: dir > 0 ? "BUY" : "SELL",
      entry,
      exit: exitPrice,
      stop,
      lots,
      open_ms: bars[entryIdx].time * 1000,
      close_ms: Date.parse(bars[exitIdx].close_time),
      session: utcSessionOf(bars[entryIdx].time * 1000),
      regime: "unknown",
      mode: "intraday"
    });
  }
  return trades;
}

/** Baseline benchmark simulating legacy immediate 3-bar/12-bar wick sweep-reclaim without Accumulation/MSS gating. */
export function simulateSweepReversalBenchmark(bars, { warmupBars = 40, lookback = 12, sweepBars = 3, maxHoldBars = 24, lots = 0.1 } = {}) {
  const trades = [];
  let busyUntil = -1;
  for (let i = Math.max(warmupBars - 1, lookback); i < bars.length - 1; i += 1) {
    if (i <= busyUntil) continue;
    const window = bars.slice(i + 1 - lookback, i + 1);
    const recent = window.slice(-sweepBars);
    const last = bars[i];
    const atr = computeAtr14(bars.slice(Math.max(0, i - 14), i + 1)) ?? 3.5;

    let dir = 0;
    let stop = null;
    const minRecent = Math.min(...recent.map((b) => b.low));
    const maxRecent = Math.max(...recent.map((b) => b.high));
    const priorLow = Math.min(...window.slice(0, -sweepBars).map((b) => b.low));
    const priorHigh = Math.max(...window.slice(0, -sweepBars).map((b) => b.high));

    if (minRecent < priorLow - 0.05 * atr && last.close > priorLow) {
      dir = 1;
      stop = minRecent - 0.10 * atr;
    } else if (maxRecent > priorHigh + 0.05 * atr && last.close < priorHigh) {
      dir = -1;
      stop = maxRecent + 0.10 * atr;
    }
    if (!dir) continue;

    const entryIdx = i + 1;
    const entry = bars[entryIdx].open;
    const risk = dir * (entry - stop);
    if (!(risk > 0)) continue;
    const target = entry + dir * 2.0 * risk;

    let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars);
    let exitPrice = bars[exitIdx].close;
    for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + maxHoldBars); j += 1) {
      const hitStop = dir > 0 ? bars[j].low <= stop : bars[j].high >= stop;
      const hitTp = dir > 0 ? bars[j].high >= target : bars[j].low <= target;
      if (hitStop) { exitIdx = j; exitPrice = stop; break; }
      if (hitTp) { exitIdx = j; exitPrice = target; break; }
    }
    busyUntil = exitIdx;
    trades.push({
      side: dir > 0 ? "BUY" : "SELL",
      entry,
      exit: exitPrice,
      stop,
      lots,
      open_ms: bars[entryIdx].time * 1000,
      close_ms: Date.parse(bars[exitIdx].close_time),
      session: utcSessionOf(bars[entryIdx].time * 1000),
      regime: "unknown",
      mode: "intraday"
    });
  }
  return trades;
}

export const DEFAULT_PARAM_GRID = Object.freeze({
  accMinBars: [6, 8, 10],
  accMaxBars: [24, 32],
  rangeWidthMinAtr: [0.25, 0.30, 0.40],
  rangeWidthMaxAtr: [1.50, 1.80, 2.20],
  maxCompressionEr: [0.30, 0.35, 0.40],
  sweepMinAtr: [0.10, 0.15, 0.25],
  reclaimMaxBars: [4, 6, 8],
  displacementBodyAtr: [0.55, 0.70, 0.85],
  fvgMinAtr: [0.10, 0.15, 0.20]
});

/** Pure chronological IS calibration + frozen OOS evaluation + realistic cost stress + sweep benchmark. */
export async function evaluateAmdStudy({
  bars = [],
  h1Bars = null,
  isRatio = 0.60,
  paramsGrid = DEFAULT_PARAM_GRID,
  costModel = DEFAULT_REALISTIC_COST_MODEL,
  stressMultipliers = [1, 1.5, 2],
  asOfMs = Date.now(),
  dataSource = "extracted_market_data",
  gitCommit = "unknown"
} = {}) {
  const validated = validateQuantBars(bars, { timeframe: "M15", asOfMs });
  const m15 = validated.bars;
  const h1 = Array.isArray(h1Bars) && h1Bars.length ? validateQuantBars(h1Bars, { timeframe: "H1", asOfMs }).bars : aggregateToH1(m15);
  const splitIdx = Math.floor(m15.length * isRatio);
  const isBars = m15.slice(0, splitIdx);
  const oosBars = m15.slice(splitIdx);

  // Calibrate strictly on In-Sample split using post-cost expectancy & cycle quality.
  const bestParams = { ...AMD_DEFAULTS };
  const paramLog = [];
  for (const [key, values] of Object.entries(paramsGrid)) {
    let bestObjective = -Infinity;
    let chosen = AMD_DEFAULTS[key];
    for (const val of values) {
      const candidate = { ...bestParams, [key]: val };
      const res = replayAmdSeries(isBars, h1, candidate);
      const cm = classifierMetrics(res);
      const trades = simulateCounterfactualTrades(isBars, res).map((t) => applyExecutionCosts(t, costModel));
      const tm = summarizeTradeR(trades);
      // VAL1 (F, #729 review P1): summarizeTradeR's field is `expectancy_r`; `tm.expectancy` was undefined, so every
      // objective was NaN, no value beat -Infinity and every "calibrated" parameter was its default. A non-finite
      // objective now stops the study instead of passing silently.
      const objective = (cm.complete_amd_cycles * cm.mss_reach_rate) + (tm.expectancy_r * tm.count * 0.2) - (cm.false_sweep_rate * 2);
      if (!Number.isFinite(objective)) throw new Error(`amd calibration: non-finite objective for ${key}=${val}`);
      if (objective > bestObjective) {
        bestObjective = objective;
        chosen = val;
      }
    }
    bestParams[key] = chosen;
    paramLog.push({ param: key, default: AMD_DEFAULTS[key], calibrated: chosen, changed: chosen !== AMD_DEFAULTS[key], best_objective: Math.round(bestObjective * 10000) / 10000 });
  }

  const evalSplit = async (splitBars, params, strategyId) => {
    const res = replayAmdSeries(splitBars, h1, params);
    const cm = classifierMetrics(res);
    const rawTrades = simulateCounterfactualTrades(splitBars, res);
    const exp = await runQuantExperiment({
      bars: splitBars,
      trades: rawTrades,
      symbol: "XAUUSD",
      timeframe: "M15",
      asOfMs,
      costModel,
      stressMultipliers,
      gitCommit,
      strategyId
    });
    return { classifier: cm, experiment: exp };
  };

  const inSample = await evalSplit(isBars, bestParams, "amd_calibrated_is");
  const outOfSample = await evalSplit(oosBars, bestParams, "amd_frozen_oos");
  const oosDefaults = await evalSplit(oosBars, AMD_DEFAULTS, "amd_defaults_oos");

  const sweepOosTrades = simulateSweepReversalBenchmark(oosBars);
  const sweepOosExp = await runQuantExperiment({
    bars: oosBars,
    trades: sweepOosTrades,
    symbol: "XAUUSD",
    timeframe: "M15",
    asOfMs,
    costModel,
    stressMultipliers,
    gitCommit,
    strategyId: "sweep_reversal_benchmark_oos"
  });

  const lookaheadCheck = verifyNoLookahead(
    m15.slice(0, Math.min(m15.length, 160)),
    (prefix) => prefix.map((_, i) => analyzeAmd(prefix.slice(Math.max(0, i + 1 - 120), i + 1), { params: bestParams }).state),
    { warmup: AMD_DEFAULTS.minBars - 1 }
  );

  return {
    schema: AMD_CALIBRATION_SCHEMA,
    created_at_utc: new Date(asOfMs).toISOString(),
    data_source: dataSource,
    cost_model_id: costModel.id,
    no_lookahead: lookaheadCheck,
    data: { m15_bars: m15.length, h1_bars: h1.length, is_bars: isBars.length, oos_bars: oosBars.length },
    parameter_calibration: paramLog,
    calibrated_params: bestParams,
    default_params: AMD_DEFAULTS,
    in_sample: { classifier: inSample.classifier, summary: inSample.experiment.summary, stress_ladder: inSample.experiment.stress_ladder },
    out_of_sample: { classifier: outOfSample.classifier, summary: outOfSample.experiment.summary, stress_ladder: outOfSample.experiment.stress_ladder },
    oos_defaults_baseline: { classifier: oosDefaults.classifier, summary: oosDefaults.experiment.summary },
    sweep_reversal_oos_benchmark: { summary: sweepOosExp.summary, trade_count: sweepOosExp.trade_count }
  };
}

export function loadRawBars(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (Array.isArray(raw.bars) && Array.isArray(raw.bars[0])) {
    return raw.bars.map(([o, op, h, l, c, cl]) => ({
      open_time: iso(o),
      close_time: iso(cl ?? o + M15_SEC * 1000),
      open: op, high: h, low: l, close: c
    }));
  }
  return raw.bars ?? raw;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, dflt = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
  const smoke = process.argv.includes("--smoke");
  const dataDir = arg("--data");
  if (!smoke && !dataDir) {
    console.error("Usage: node scripts/studies/amd/amd-replay.mjs --data <dir> [--is-ratio 0.60] [--out <report.json>] | --smoke");
    process.exit(1);
  }
  const m15Raw = smoke ? generateSeededAmdSmokeBars(12) : loadRawBars(path.join(path.resolve(dataDir), "bars_m15.json"));
  const h1Path = dataDir ? path.join(path.resolve(dataDir), "bars_h1.json") : null;
  const h1Raw = h1Path && fs.existsSync(h1Path) ? loadRawBars(h1Path) : null;
  const report = await evaluateAmdStudy({
    bars: m15Raw,
    h1Bars: h1Raw,
    isRatio: Number(arg("--is-ratio", "0.60")),
    asOfMs: Date.parse(m15Raw.at(-1).close_time) + 120_000,
    dataSource: smoke ? "synthetic_smoke" : "extracted_market_data"
  });
  const text = JSON.stringify(report, null, 2) + "\n";
  const out = arg("--out");
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), text, "utf8");
    console.log(`wrote ${out} (OOS net_r=${report.out_of_sample.summary.net_r}, no_lookahead=${report.no_lookahead.passed})`);
  } else {
    process.stdout.write(text);
  }
}
