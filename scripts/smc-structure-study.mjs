#!/usr/bin/env node
// SMC1 held-out study for `cryptophys.smc-structure.v1` (#780). Offline only: it reads a bars file, never KV/D1/network.
//
// Hypothesis H-SMC1: a structure break (BOS / CHoCH / CHoCH+) of one tier, entered at the next bar's open in the break's
// direction, with a stop `stopAtr` ATR away and a target `targetR` times the risk, has a positive held-out expectancy
// after cost. Exit at the stop, the target or after `maxHold` bars; a bar that touches both is a stop (conservative).
//
// Output: a `cryptophys.quant-experiment.v1` artifact for `scripts/quant_validator.py --experiment`:
// - `trades`: the base configuration's trades (net_r, open_ms, close_ms, split, regime, session, mode); no prices.
// - Purged walk-forward: the bars are cut into `folds` chronological folds; split f (f = 1..folds-1) trains on the trades
//   that closed at least `embargo` before fold f opens (anchored) and tests on the trades that open inside fold f. A trade
//   that straddles the last fold's start (or its embargo) is purged from the series, never labelled in- or out-of-sample.
// - `n_trials`: the size of the configuration grid; `split_scores`: the IS / OOS expectancy matrix per split x config (PBO).
// - `parameter_sensitivity`: the base expectancy and the expectancies with stopAtr and targetR moved +/-20%.
//
// Synthetic input (--synthetic, or no --bars) is plumbing only: the validator is not run on it and the verdict is always
// `synthetic_input`, never a promotion. A real-input PASS is `promote_candidate`: SMC_STRUCTURE_MODE stays off and the
// Decision Engine / Omega read nothing from it until the owner decides.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
// The profile is pinned by name: SMC_V1 (main's defaults, the same frozen object), never the view's Toolkit profile
// (test/smc-structure-toolkit.test.mjs TK-7 scans every scripts/*study*.mjs for an explicit profile).
import { SMC_V1, atrAt, smcBars, structureEvents } from "../src/smc-structure.mjs";

export const SMC_STUDY_VERSION = "cryptophys.smc-structure-study.v1";
export const SMC_STUDY_HYPOTHESIS = "H-SMC1";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (finite(x) ? Math.round(x * 1e4) / 1e4 : null);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

export const STUDY_DEFAULTS = Object.freeze({
  folds: 5,
  maxHold: 48,
  costAtr: 0.05,
  embargoBars: 48,
  // The newest 5000 bars at most (structureEvents was O(n^2) per tier when this cap was set; it is one pass now).
  maxBars: 5000,
  base: Object.freeze({ tier: "internal", kinds: "all", targetR: 2, stopAtr: 1 })
});

/** The configuration grid (its size is `n_trials`): tier x event kinds x target, at the base stop. */
export function studyGrid(base = STUDY_DEFAULTS.base) {
  const out = [];
  for (const tier of ["internal", "swing"]) for (const kinds of ["all", "choch"]) for (const targetR of [1.5, 2, 3]) {
    out.push({ tier, kinds, targetR, stopAtr: base.stopAtr });
  }
  return out;
}

const cfgKey = (c) => `${c.tier}|${c.kinds}|${c.targetR}|${c.stopAtr}`;

function sessionOf(ms) {
  const h = new Date(ms).getUTCHours();
  return h < 7 ? "asia" : h < 13 ? "london" : h < 21 ? "new_york" : "late";
}

/** Pure: the structure events of both tiers over bars `b`, computed once (each event uses bars 0..break_idx only). */
export function studyEvents(b, opts = SMC_V1) {
  return {
    internal: structureEvents(b, { k: opts.internalK, tier: "internal" }).events,
    swing: structureEvents(b, { k: opts.swingK, tier: "swing" }).events
  };
}

/**
 * Pure: the trades of one configuration. Entry at bar break_idx + 1's open (never the break bar itself), so nothing after
 * the decision bar is read for the decision; the exit walks forward bar by bar. Returns trades without prices.
 */
export function simulateConfig(b, events, cfg, { maxHold = STUDY_DEFAULTS.maxHold, costAtr = STUDY_DEFAULTS.costAtr, atrPeriod = SMC_V1.atrPeriod } = {}) {
  const list = events[cfg.tier] ?? [];
  const swingTrendAt = trendIndex(events.swing);
  const trades = [];
  let busyUntil = -1;
  for (const e of list) {
    if (cfg.kinds === "choch" && !e.kind.startsWith("CHoCH")) continue;
    const entryIdx = e.break_idx + 1;
    if (entryIdx >= b.length || entryIdx <= busyUntil) continue;
    const atr = atrAt(b, e.break_idx, atrPeriod);
    if (!finite(atr) || !(atr > 0)) continue;
    const dir = e.direction, entry = b[entryIdx].o, risk = cfg.stopAtr * atr;
    const stop = entry - dir * risk, target = entry + dir * cfg.targetR * risk;
    let exitIdx = null, grossR = null;
    for (let j = entryIdx; j < b.length && j < entryIdx + maxHold; j += 1) {
      const bar = b[j];
      const hitStop = dir === 1 ? bar.l <= stop : bar.h >= stop;
      const hitTarget = dir === 1 ? bar.h >= target : bar.l <= target;
      if (hitStop) { exitIdx = j; grossR = -1; break; }
      if (hitTarget) { exitIdx = j; grossR = cfg.targetR; break; }
    }
    if (exitIdx == null) {
      const j = entryIdx + maxHold - 1;
      if (j >= b.length) continue; // still open at the end of the data: not a trade
      exitIdx = j; grossR = (dir * (b[j].c - entry)) / risk;
    }
    busyUntil = exitIdx;
    const openMs = b[e.break_idx].t; // the entry bar opens when the break bar closes (t is a close time)
    trades.push({
      net_r: r4(grossR - (costAtr * atr) / risk),
      open_ms: openMs,
      close_ms: b[exitIdx].t,
      entry_idx: entryIdx,
      break_idx: e.break_idx,
      exit_idx: exitIdx,
      regime: swingTrendAt(e.break_idx),
      session: sessionOf(openMs),
      mode: "intraday",
      event: e.kind,
      direction: dir === 1 ? "long" : "short"
    });
  }
  return trades;
}

function trendIndex(swingEvents) {
  const sorted = [...(swingEvents ?? [])].sort((x, y) => x.break_idx - y.break_idx);
  return (idx) => {
    let d = null;
    for (const e of sorted) { if (e.break_idx >= idx) break; d = e.direction; }
    return d === 1 ? "swing_up" : d === -1 ? "swing_down" : "swing_none";
  };
}

/** Pure: the fold start times (ms) of `folds` equal chronological slices of the bars, plus the end. */
export function foldBounds(b, folds) {
  const n = b.length, starts = [];
  for (let f = 0; f < folds; f += 1) starts.push(b[Math.floor((f * n) / folds)].t);
  return { starts, end: b[n - 1].t + 1 };
}

/** Pure: the purged walk-forward split f: IS = closed at least `embargoMs` before fold f; OOS = opened inside fold f. */
export function walkForwardSplit(trades, bounds, f, embargoMs) {
  const start = bounds.starts[f], end = f + 1 < bounds.starts.length ? bounds.starts[f + 1] : bounds.end;
  return {
    is: trades.filter((t) => t.close_ms <= start - embargoMs),
    oos: trades.filter((t) => t.open_ms >= start && t.open_ms < end)
  };
}

/** Pure: the experiment artifact for bars `b`. */
export function buildExperiment(input_bars, { input = "bars", timeframe = null, opts = SMC_V1, study = STUDY_DEFAULTS } = {}) {
  const truncatedFrom = Array.isArray(input_bars) && input_bars.length > study.maxBars ? input_bars.length : null;
  const b = truncatedFrom ? input_bars.slice(-study.maxBars) : input_bars;
  if (!Array.isArray(b) || b.length < study.folds * 20) throw new Error(`need at least ${study.folds * 20} bars`);
  const events = studyEvents(b, opts);
  const grid = studyGrid(study.base);
  const sim = (cfg) => simulateConfig(b, events, cfg, { maxHold: study.maxHold, costAtr: study.costAtr, atrPeriod: opts.atrPeriod });
  const byCfg = new Map(grid.map((c) => [cfgKey(c), sim(c)]));
  const bounds = foldBounds(b, study.folds);
  const stepMs = Math.max(1, (b.at(-1).t - b[0].t) / Math.max(1, b.length - 1));
  const embargoMs = study.embargoBars * stepMs;

  const isRows = [], oosRows = [];
  for (let f = 1; f < study.folds; f += 1) {
    const isRow = [], oosRow = [];
    for (const c of grid) {
      const s = walkForwardSplit(byCfg.get(cfgKey(c)), bounds, f, embargoMs);
      isRow.push(r4(mean(s.is.map((t) => t.net_r))));
      oosRow.push(r4(mean(s.oos.map((t) => t.net_r))));
    }
    isRows.push(isRow); oosRows.push(oosRow);
  }

  const baseTrades = byCfg.get(cfgKey(study.base)) ?? sim(study.base);
  const lastStart = bounds.starts[study.folds - 1];
  let purged = 0;
  const trades = [];
  for (const t of baseTrades) {
    let split = null;
    if (t.open_ms >= lastStart) split = "oos";
    else if (t.close_ms <= lastStart - embargoMs) split = "is";
    if (!split) { purged += 1; continue; }
    trades.push({ net_r: t.net_r, open_ms: t.open_ms, close_ms: t.close_ms, split, regime: t.regime, session: t.session, mode: t.mode });
  }

  const baseExp = mean(baseTrades.map((t) => t.net_r));
  const perturbed = [];
  for (const [k, m] of [["stopAtr", 0.8], ["stopAtr", 1.2], ["targetR", 0.8], ["targetR", 1.2]]) {
    perturbed.push(r4(mean(sim({ ...study.base, [k]: study.base[k] * m }).map((t) => t.net_r))));
  }

  return {
    schema: "cryptophys.quant-experiment.v1",
    meta: {
      study: SMC_STUDY_VERSION, hypothesis: SMC_STUDY_HYPOTHESIS, input, synthetic: input === "synthetic", timeframe,
      bars: b.length, truncated_from: truncatedFrom, folds: study.folds, embargo_bars: study.embargoBars, max_hold_bars: study.maxHold, cost_atr: study.costAtr,
      base: study.base, grid: grid.map(cfgKey), purged_trades: purged,
      walk_forward: "anchored; IS closed >= embargo before the test fold; OOS opened inside it"
    },
    n_trials: grid.length,
    trades,
    split_scores: { is_scores_per_split: isRows, oos_scores_per_split: oosRows },
    parameter_sensitivity: { base_expectancy: r4(baseExp), perturbed_expectancies: perturbed }
  };
}

/** Deterministic synthetic OHLC bars (LCG + Box-Muller), for plumbing only. */
export function syntheticBars({ count = 1200, start = 2000, sigma = 0.002, seed = 7, stepMs = 900_000 } = {}) {
  let s = seed >>> 0 || 1;
  const u = () => { s = (1664525 * s + 1013904223) >>> 0; return Math.max(1e-9, s / 4294967296); };
  const z = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const t0 = Date.UTC(2026, 0, 5, 0, 0, 0), out = [];
  let p = start;
  for (let i = 0; i < count; i += 1) {
    const o = p; let h = o, l = o, c = o;
    for (let k = 0; k < 4; k += 1) { c *= Math.exp((sigma / 2) * z()); h = Math.max(h, c); l = Math.min(l, c); }
    p = c;
    out.push({ open: o, high: h, low: l, close: c, close_time: new Date(t0 + (i + 1) * stepMs).toISOString() });
  }
  return out;
}

/**
 * Runs scripts/quant_validator.py on a real-input experiment. Synthetic input is refused before any process starts.
 * Returns { verdict, validator } where verdict is `promote_candidate` (validator PASS), `hold` or `validator_unavailable`.
 */
export function gateExperiment(exp, { python = "python3", maxPbo = 0.5 } = {}) {
  if (exp?.meta?.synthetic !== false || exp?.meta?.input === "synthetic") {
    return { verdict: "synthetic_input", validator: null, reason: "synthetic input is never gated" };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smc-study-"));
  const file = path.join(dir, "experiment.json");
  fs.writeFileSync(file, JSON.stringify(exp));
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "quant_validator.py");
  const run = spawnSync(python, [script, "--experiment", file, "--proposer", "smc-structure-study", "--max-pbo", String(maxPbo), "--require-bootstrap-positive"], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  if (run.status !== 0) return { verdict: "validator_unavailable", validator: null, reason: (run.stderr || run.error?.message || "").trim().slice(0, 300) };
  const v = JSON.parse(run.stdout);
  return { verdict: v.verdict === "PASS" ? "promote_candidate" : "hold", validator: v };
}

function readBars(file) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const list = Array.isArray(raw) ? raw : raw.bars ?? raw.candles ?? [];
  return list;
}

function runCli(argv) {
  const args = new Map();
  let synthetic = false, validate = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--synthetic") synthetic = true;
    else if (a === "--validate") validate = true;
    else if (a.startsWith("--") && i + 1 < argv.length) { args.set(a, argv[i + 1]); i += 1; }
  }
  const barsFile = args.get("--bars");
  const input = synthetic || !barsFile ? "synthetic" : "bars";
  const candles = input === "synthetic" ? syntheticBars() : readBars(path.resolve(barsFile));
  const b = smcBars(candles, { maxBars: Infinity });
  const exp = buildExperiment(b, { input, timeframe: args.get("--timeframe") ?? null, opts: SMC_V1 });
  const out = args.get("--out");
  if (out) fs.writeFileSync(path.resolve(out), JSON.stringify(exp, null, 2));
  const gate = input === "synthetic"
    ? { verdict: "synthetic_input", validator: null, reason: "synthetic input is never gated" }
    : validate ? gateExperiment(exp) : { verdict: "not_validated", validator: null, reason: "run with --validate" };
  const summary = {
    study: SMC_STUDY_VERSION, hypothesis: SMC_STUDY_HYPOTHESIS, input, bars: b.length, trades: exp.trades.length,
    oos_trades: exp.trades.filter((t) => t.split === "oos").length, purged: exp.meta.purged_trades, n_trials: exp.n_trials,
    verdict: gate.verdict, reason: gate.reason ?? null,
    validator: gate.validator ? { verdict: gate.validator.verdict, reasons: gate.validator.reasons } : null
  };
  process.stdout.write(`${JSON.stringify(out ? summary : { ...summary, experiment: exp }, null, 2)}\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runCli(process.argv.slice(2));
}
