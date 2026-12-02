#!/usr/bin/env node
// AMD structure replay study (owner 2026-12-02: "tanpa menunggu shadow, lakukan compute replay backtest AMD structure dari
// data history"). Offline and read-only: it reads saved query results (bars and engine decisions), never KV, D1 or the
// network, and changes nothing live. The question: should the Decision Engine weigh the AMD structure reading (its state
// and direction, as on the Nexus AMD panel) rather than wait for the amd_distribution setup agent, which comes late?
//
// Inputs (saved read-only query results; prices stay on the machine and never reach the report):
//   --series <file>     { series: { "15m": { bars }, "1h": { bars }, "4h": { bars } } }, bars [open_ms, o, h, l, c, close_ms]
//                       (KV market-data:v2:series:OANDA:XAUUSD|15m, |1h, |4h: GET only)
//   --decisions <file>  { decisions: [...], amd_setups: [...] } from
//                       SELECT bar_close, stance, json_extract(decision_json,'$.trade.side'|'.action'|'.entry'|'.stop'|'.tp'|
//                       '.tp1'|'.strategy'), json_extract(decision_json,'$.strategy.direction'), json_extract(decision_json,
//                       '$.amd.state'|'.direction'|'.score') FROM engine_decisions ORDER BY bar_close;
//                       SELECT agent, side, opened_at FROM plan_setups WHERE agent LIKE 'amd_distribution%'
//   --smoke             deterministic synthetic bars and decisions (plumbing only; verdicts are always synthetic_input)
//
// Method:
// 1. Bars: the closed 15m series (validateQuantBars) and closed 1H bars for the 1H ATR; 4H for the HTF bias.
// 2. Point-in-time: analyzeAmd at every 15m close on the last 120 bars at or before it (replayAmdStructure), the HTF bias
//    rebuilt from closed 1H/4H bars (htfBiasLookup); lens B and GMI corroboration cannot be rebuilt and are none.
//    verifyNoLookahead checks the readings on prefixes.
// 3. Rules, each against the real engine decisions (their own entry, stop and chosen target), simulated with the Signal
//    Ledger's simulateSignal (limit fill within 8 h, stop first on an ambiguous bar, 72 h time exit; no SL+), at most one
//    open signal per side as the ledger keeps:
//    A  conflict guard: a decision against a fresh structure (DISTRIBUTION, MSS confirmed, score >= s, MSS at most f bars
//       old) becomes WAIT. Grid s in {0.6, 0.7, 0.8} x f in {8, 16, 24}, chosen on in-sample net R, frozen for OOS.
//    B  early entry on the bar the structure first reads DISTRIBUTION with a confirmed MSS: the AMD direction, a limit at
//       the displacement FVG's middle (else the next open), the stop beyond the manipulation extreme (0.1 x 1H ATR pad,
//       risk at least 0.25 x 1H ATR, as the amd_distribution agent), the target at the AMD draw (variant "draw", skipped
//       when the draw is not beyond the entry) or the draw floored at 1.5R ("floor15"); the limit expires after N bars,
//       N in {4, 8, 16}.
//    A+B combined.
//    AMD x SMC premium/discount (the orchestrator's scope addition, 2026-12-02): premiumDiscount (src/smc-structure.mjs)
//    point-in-time on the 15m swing range (k = 5) and the 1H swing range (160 closed bars each, pedLookup):
//    C  B's entry only where the entry's location agrees (buy in discount / sell in premium, "zone"; or below / above
//       the middle, "mid"), at B's frozen config; reported against B.
//    A2 A plus a block on a buy in premium while AMD (MANIPULATION or DISTRIBUTION) is bearish, or a sell in discount
//       while it is bullish; reported against A. L: the block on location alone.
//    The 5% equilibrium band's cases on their own, and an HTF split (the rebuilt bias agrees / is neutral / opposes).
// 4. Costs: DEFAULT_REALISTIC_COST_MODEL and the 1x / 1.5x / 2x stress ladder (runQuantExperiment).
// 5. Validation: a chronological 60/40 cut of the decision window; an anchored purged walk-forward (5 folds, 1-day
//    embargo; smc-structure-study's foldBounds / walkForwardSplit) for PBO; quant_validator.py --experiment (DSR, PBO,
//    bootstrap) on real input only.
// The report holds counts, R statistics, times and verdicts only (assertPriceFree).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateQuantBars, verifyNoLookahead } from "../../../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, stressCostModels } from "../../../src/quant-cost-model.mjs";
import { AMD_DEFAULTS } from "../../../src/amd-analyzer.mjs";
import { AGENT_RULES } from "../../../src/strategy-agents.mjs";
import { simulateSignal, FILL_WINDOW_MS } from "../../../src/signal-ledger.mjs";
import { runQuantExperiment, summarizeTradeR, priceFreeTrades, assertPriceFree } from "../../quant-replay-cli.mjs";
import { foldBounds, walkForwardSplit, gateExperiment } from "../../smc-structure-study.mjs";
import { replayAmdStructure, htfBiasLookup, generateSeededAmdSmokeBars } from "./amd-replay.mjs";
import { smcBars, premiumDiscount, structureEvents, knownPivots, SMC_TOOLKIT } from "../../../src/smc-structure.mjs";

/**
 * The SMC profile this study was measured on (SMC_V1), pinned by value: the P/E/D cells (C, A2, L, D2, the buckets) and
 * D1 were read with these, so a later change of the live defaults (the frontend's SMC_TOOLKIT profile: internalK 5, a
 * 50-bar trailing swing) cannot move them. A re-test under another profile is its own pre-registered study.
 */
export const STUDY_SMC = Object.freeze({
  internalK: 2, swingK: 5, atrPeriod: 14,
  eqTolAtr: 0.12, eqMinGap: 3,
  pedBand: 0.05,
  obWickAtr: 1.5, obMaxActive: 4, obMaxBreakers: 3,
  fvgMinAtr: 0.15, fvgMaxPerSide: 8,
  sweepWickRatio: 0.35, maxSweeps: 12
});
export const STUDY_SMC_BARS = 160;

/**
 * The SMC profiles the study can run under (scripts/studies/amd/smc-toolkit-retest-prereg.md): "v1" (default, the
 * measured one, by value) and "toolkit" (the pre-registered re-test: P/E/D from SMC_TOOLKIT's 50-bar trailing leg over
 * the newest 500 bars, and D1's internal tier with k 5; the swing tier's 5m k stays 5).
 */
export const STUDY_PROFILES = Object.freeze({
  v1: Object.freeze({ name: "v1", ped: STUDY_SMC, pedBars: STUDY_SMC_BARS, tiers: Object.freeze({ internal: STUDY_SMC.internalK, swing: STUDY_SMC.swingK }) }),
  toolkit: Object.freeze({ name: "toolkit", ped: SMC_TOOLKIT, pedBars: SMC_TOOLKIT.analyzeBars, tiers: Object.freeze({ internal: 5, swing: STUDY_SMC.swingK }) }),
  // H-TK1 alone: the Toolkit's P/E/D with V1's 5m tiers, so D2 changes only its location reading (as pre-registered).
  toolkit_ped: Object.freeze({ name: "toolkit_ped", ped: SMC_TOOLKIT, pedBars: SMC_TOOLKIT.analyzeBars, tiers: Object.freeze({ internal: STUDY_SMC.internalK, swing: STUDY_SMC.swingK }) })
});

export const AMD_STRUCTURE_STUDY = "cryptophys.amd-structure-replay.v1";
const M15_MS = 900_000;
const DAY_MS = 86_400_000;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (finite(x) ? Math.round(x * 1e4) / 1e4 : null);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const iso = (ms) => new Date(ms).toISOString();
const sideDir = (s) => (s === "BUY" ? 1 : s === "SELL" ? -1 : 0);

export const STUDY_RULES = Object.freeze({
  isRatio: 0.6,
  folds: 5,
  embargoMs: DAY_MS,
  aGrid: Object.freeze({ score: Object.freeze([0.6, 0.7, 0.8]), fresh: Object.freeze([8, 16, 24]) }),
  aDefault: Object.freeze({ score: 0.7, fresh: 16 }),
  bGrid: Object.freeze({ expiry: Object.freeze([4, 8, 16]), target: Object.freeze(["draw", "floor15"]) }),
  bDefault: Object.freeze({ expiry: 8, target: "draw" }),
  minOosTrades: 30,
  lots: 0.1
});

const aKey = (c) => `s${c.score}/f${c.fresh}`;
const bKey = (c) => `n${c.expiry}/${c.target}`;
const aConfigs = () => STUDY_RULES.aGrid.score.flatMap((score) => STUDY_RULES.aGrid.fresh.map((fresh) => ({ score, fresh })));
const bConfigs = () => STUDY_RULES.bGrid.expiry.flatMap((expiry) => STUDY_RULES.bGrid.target.map((target) => ({ expiry, target })));

// ---- AMD x SMC premium / equilibrium / discount (the orchestrator's scope addition, 2026-12-02; the owner: "prioritas
// juga pengerjaan SMC karena terbukti zona discount premium dikombinasikan dengan AMD structur menjadi reason
// decision/strategy/position yang paling valid dan kuat") ----

/**
 * Pure: the SMC premium/discount range at a 15m close, point-in-time, on two ranges: the 15m swing range (k = 5) and the
 * 1H swing range, each `premiumDiscount` (src/smc-structure.mjs) over the newest `maxBars` bars closed at or before the
 * close (the Nexus view's 160). premiumDiscount reads confirmed pivots only (knownPivots), so nothing after the close
 * enters. Returns closeMs -> { m15, h1 } (each the range object or null; kept in memory, never reported).
 */
export function pedLookup(m15, h1, { maxBars = STUDY_SMC_BARS, opts = STUDY_SMC } = {}) {
  const b15 = smcBars(m15, { maxBars: Infinity }), b1 = smcBars(h1, { maxBars: Infinity });
  const idx = (b, t) => {
    let lo = 0, hi = b.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (b[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  };
  const at = (b, i) => (i < 0 ? null : premiumDiscount(b.slice(Math.max(0, i + 1 - maxBars), i + 1), opts));
  const cache = new Map();
  return (t) => {
    if (!cache.has(t)) cache.set(t, { m15: at(b15, idx(b15, t)), h1: at(b1, idx(b1, t)) });
    return cache.get(t);
  };
}

/** Pure: where `price` sits in a premiumDiscount range: { pct, location } with the same 5% equilibrium band. */
export function locate(pd, price, band = STUDY_SMC.pedBand) {
  if (!pd || !finite(price) || !(pd.range > 0)) return null;
  const pct = (price - pd.swing_low) / pd.range;
  return { pct, location: pct > 0.5 + band / 2 ? "premium" : pct < 0.5 - band / 2 ? "discount" : "equilibrium" };
}

/** Pure: the location agrees with a side: "zone" buys in discount / sells in premium; "mid" buys below / sells above the middle. */
export function locationAgrees(loc, dir, mode = "zone") {
  if (!loc || !dir) return false;
  if (mode === "mid") return dir > 0 ? loc.pct < 0.5 : loc.pct > 0.5;
  return dir > 0 ? loc.location === "discount" : loc.location === "premium";
}

/** Pure: the location fights a side: a buy in premium or a sell in discount. */
export const locationOpposes = (loc, dir) => Boolean(loc && dir && (dir > 0 ? loc.location === "premium" : loc.location === "discount"));

/** Pure: the AMD direction of an active cycle (MANIPULATION or DISTRIBUTION), else 0. */
export const amdActiveDir = (r) => (r && (r.state === "MANIPULATION" || r.state === "DISTRIBUTION") ? r.direction || 0 : 0);

/** Pure: the HTF bias against a side: "agree", "neutral" or "oppose". */
export function htfTag(bias, dir) {
  const b = bias === "BULLISH" ? 1 : bias === "BEARISH" ? -1 : 0;
  return !b ? "neutral" : b === dir ? "agree" : "oppose";
}

/** Pure: a reading is a fresh structure against `dir` under config `c` (rule A). */
export function freshAgainst(reading, dir, c) {
  return Boolean(reading && reading.state === "DISTRIBUTION" && reading.mss_confirmed && finite(reading.score) && reading.score >= c.score
    && finite(reading.bars_since_mss) && reading.bars_since_mss <= c.fresh && reading.direction === -dir && dir !== 0);
}

/** Pure: the engine's non-WAIT decisions as ledger signals (their own entry, stop and chosen target). */
export function decisionSignals(decisions = []) {
  const out = [];
  for (const d of decisions) {
    if (d.stance === "WAIT" || !["BUY", "SELL"].includes(d.side) || d.side !== d.stance) continue;
    const target = finite(d.tp) ? d.tp : d.tp1;
    if (![d.entry, d.stop, target].every(finite)) continue;
    const dir = sideDir(d.side);
    if (dir * (d.entry - d.stop) <= 0 || dir * (target - d.entry) <= 0) continue;
    out.push({ kind: "decision", side: d.side, entry: d.entry, stop: d.stop, tp1: target, opened_ms: Date.parse(d.bar_close), fillWindowMs: FILL_WINDOW_MS, agent: d.agent ?? null });
  }
  return out.sort((a, b) => a.opened_ms - b.opened_ms);
}

/** Pure: rule B's signals from the readings (one per box and MSS, on the first bar it reads DISTRIBUTION). */
export function earlyEntrySignals(readings, m15, c, rules = AGENT_RULES) {
  const seen = new Set(), out = [];
  for (const r of readings) {
    if (r.state !== "DISTRIBUTION" || !r.mss_confirmed || !r.identity || seen.has(r.identity)) continue;
    seen.add(r.identity);
    const dir = r.direction, g = r.geometry, next = m15[r.bar_idx + 1];
    if (!dir || !finite(g.extreme) || !finite(g.atr1h) || !next) continue;
    const entry = g.fvg ? (g.fvg.low + g.fvg.high) / 2 : next.open;
    let stop = g.extreme - dir * rules.pad_atr * g.atr1h;
    if (dir * (entry - stop) < rules.min_risk_atr * g.atr1h) stop = entry - dir * rules.min_risk_atr * g.atr1h;
    const risk = dir * (entry - stop);
    if (!(risk > 0)) continue;
    const drawR = finite(g.draw) ? (dir * (g.draw - entry)) / risk : null;
    let tp1;
    if (c.target === "draw") {
      if (!(drawR > 0)) continue;
      tp1 = g.draw;
    } else {
      tp1 = entry + dir * Math.max(drawR ?? 0, 1.5) * risk;
    }
    out.push({ kind: "early", side: dir > 0 ? "BUY" : "SELL", entry, stop, tp1, opened_ms: r.close_ms, fillWindowMs: c.expiry * M15_MS, score: r.score, identity: r.identity });
  }
  return out;
}

/**
 * Pure: each signal's ledger outcome on the closed 15m bars, and the portfolio (at most one open signal per side: a
 * signal while an earlier one on its side is pending or open is skipped). Returns { outcomes, trades, open }.
 */
export function evaluateSignals(signals, bars, nowMs, { dedupe = true } = {}) {
  const busy = { BUY: -Infinity, SELL: -Infinity };
  const outcomes = [], trades = [];
  let open = 0;
  for (const s of [...signals].sort((a, b) => a.opened_ms - b.opened_ms)) {
    let res = simulateSignal({ side: s.side, entry: s.entry, stop: s.stop, tp1: s.tp1, opened_at: iso(s.opened_ms) }, bars, { now: nowMs, fillWindowMs: s.fillWindowMs });
    // A rule's own entry (B, C, D3) expires after its stated window: simulateSignal still accepts a touch on the first
    // bar after the window (its expiry check breaks only on a bar that does not reach the entry; the Codex review of
    // #786), so a fill on a bar that opens at or after the window's end is unfilled here. The engine's decisions keep the
    // Signal Ledger's own rule, so the baseline matches the live ledger.
    if (s.kind !== "decision" && res.filled_at && Date.parse(res.filled_at) >= s.opened_ms + s.fillWindowMs) {
      res = { status: "cancelled", exit_reason: "unfilled", closed_at: iso(s.opened_ms + s.fillWindowMs) };
    }
    const doneMs = res.status === "closed" || res.status === "cancelled" ? Date.parse(res.closed_at) : Infinity;
    const outcome = { signal: s, res, taken: false };
    outcomes.push(outcome);
    if (dedupe && s.opened_ms < busy[s.side]) continue;
    outcome.taken = true;
    busy[s.side] = doneMs;
    if (res.status === "open" || res.status === "pending") { open += 1; continue; }
    if (res.status !== "closed") continue;
    trades.push({
      side: s.side, entry: s.entry, exit: res.exit_price, stop: s.stop, lots: STUDY_RULES.lots,
      open_ms: Date.parse(res.filled_at), close_ms: Date.parse(res.closed_at), signal_ms: s.opened_ms,
      regime: "unknown", mode: "intraday", kind: s.kind, sig: s
    });
  }
  return { outcomes, trades, open };
}

/** Experiment (costs + stress ladder) and price-free trades for one trade list. */
async function costed(trades, bars, asOfMs, strategyId) {
  const exp = await runQuantExperiment({ bars, trades, timeframe: "M15", asOfMs, strategyId, costModel: DEFAULT_REALISTIC_COST_MODEL, stressMultipliers: [1, 1.5, 2] });
  // runQuantExperiment keeps the order of `trades`; carry the signal time for splits.
  const evaluated = exp.trades.map((t, i) => ({ ...t, signal_ms: trades[i].signal_ms }));
  return { exp, evaluated, raw: trades };
}

const stats = (evaluated) => summarizeTradeR(evaluated);
const statsWithin = (evaluated, from, to) => stats(evaluated.filter((t) => t.signal_ms >= from && t.signal_ms < to));

/**
 * The promotion bar, pre-registered by the orchestrator on 2026-12-02 before C and A2 were run (the owner: if the
 * AMD x SMC result is convincing enough there is no need to wait for ~100 events). Verbatim in the report.
 */
export const PROMOTE_BAR = Object.freeze([
  "1. OOS net R > baseline OOS net R on the same window, and OOS expectancy > 0.",
  "2. It still holds at 1.5x cost: OOS net R > 0 and above the baseline at 1.5x.",
  "3. The walk-forward delta vs the baseline is positive in at least 3 of 5 folds.",
  "4. PBO <= 0.5 over the grid tried.",
  "5. At least 20 OOS events: trades for C (and B, A+B), blocked decisions for A2 (and A, L).",
  "6. The no-lookahead check passes on both the AMD and the SMC readings.",
  "Otherwise hold (the failed conditions named), or insufficient_n under 20 OOS events. DSR and the bootstrap CI are information, not gates.",
  "Correction (the orchestrator, 2026-12-02 06:4xZ, before any re-labelling): for additive rules (B, C), condition 1 becomes (baseline U rule, one-per-side) OOS net R > baseline OOS net R, and the rule's own OOS expectancy > 0. Conditions 2-6 apply to the combined portfolio, with the >= 20 OOS events counted on the rule's own trades. Guards (A, A2, L) keep the original wording."
]);
export const PROMOTE_MIN_OOS_EVENTS = 20;

/**
 * Pure: only the walk-forward splits where every configuration has an IS and an OOS score (a fold without observations
 * for some config cannot rank it), with `splits_total` and `splits_dropped`. With none left the matrices are empty, so
 * PBO is unavailable (condition 4 fails) and quant_validator.py receives no split scores.
 */
export function completeSplits(split) {
  const isRows = split?.is_scores_per_split ?? [], oosRows = split?.oos_scores_per_split ?? [];
  const keep = isRows.map((row, k) => row.every((v) => v != null) && (oosRows[k] ?? []).every((v) => v != null) && (oosRows[k] ?? []).length === row.length);
  return {
    is_scores_per_split: isRows.filter((_, k) => keep[k]),
    oos_scores_per_split: oosRows.filter((_, k) => keep[k]),
    splits_total: isRows.length,
    splits_dropped: keep.filter((x) => !x).length
  };
}

/** Pure: PBO from split scores (scripts/quant_validator.py pbo_from_splits): the share of splits whose IS-best config is below the OOS median; null without a complete split. */
export function pboOf(split) {
  const isRows = split?.is_scores_per_split ?? [], oosRows = split?.oos_scores_per_split ?? [];
  if (!isRows.length || isRows.length !== oosRows.length || (isRows[0]?.length ?? 0) < 2) return null;
  if ([...isRows, ...oosRows].some((row) => row.some((v) => v == null))) return null;
  let over = 0;
  for (let k = 0; k < isRows.length; k += 1) {
    const is = isRows[k], oos = oosRows[k];
    let best = 0;
    for (let i = 1; i < is.length; i += 1) if (is[i] > is[best]) best = i;
    const sorted = [...oos].sort((a, b) => a - b), n = sorted.length;
    const med = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    if (oos[best] < med) over += 1;
  }
  return r4(over / isRows.length);
}

/** Pure-ish (no I/O except the optional validator): the whole study. */
export async function runStructureStudy({ m15Raw, h1Raw, h4Raw, m5Raw = null, decisions = [], amdSetups = [], synthetic = false, dataSource = "saved_query_results", profile = "v1", python = "python3", runValidator = true }) {
  const P = STUDY_PROFILES[profile];
  if (!P) throw new Error(`unknown SMC profile: ${profile}`);
  const asOfMs = Math.max(...m15Raw.map((b) => Date.parse(b.close_time))) + 120_000;
  const v15 = validateQuantBars(m15Raw, { timeframe: "M15", asOfMs });
  const v1h = validateQuantBars(h1Raw, { timeframe: "H1", asOfMs });
  const v4h = validateQuantBars(h4Raw, { timeframe: "H4", asOfMs });
  const m15 = v15.bars, h1 = v1h.bars, h4 = v4h.bars;
  const nowMs = Date.parse(m15.at(-1).close_time);
  const biasAt = htfBiasLookup(h1, h4);
  const readings = replayAmdStructure(m15, h1, { biasAt });
  const byClose = new Map(readings.map((r) => [r.close_ms, r]));

  // No lookahead: the readings on prefixes equal the full run's (checkpoints every 25 bars from the warm-up).
  const series = (prefix) => {
    const rs = replayAmdStructure(prefix, h1.filter((b) => Date.parse(b.close_time) <= Date.parse(prefix.at(-1).close_time)), { biasAt, fromIdx: Math.max(0, prefix.length - 400) });
    const map = new Map(rs.map((r) => [r.bar_idx, `${r.state}|${r.direction}|${r.score}|${r.bars_since_mss}`]));
    return prefix.map((_, i) => map.get(i) ?? null);
  };
  const lookSample = m15.slice(Math.max(0, m15.length - 400));
  const checkpoints = [];
  for (let i = AMD_DEFAULTS.minBars + 120; i < lookSample.length; i += 25) checkpoints.push(i);
  const lookahead = verifyNoLookahead(lookSample, series, { warmup: AMD_DEFAULTS.minBars, checkpoints });

  const signals = decisionSignals(decisions);
  const nonWait = decisions.filter((d) => d.stance !== "WAIT").length;
  const winFrom = signals.length ? signals[0].opened_ms : Date.parse(m15[0].close_time);
  const winTo = nowMs + 1;
  const cutMs = winFrom + Math.floor((winTo - winFrom) * STUDY_RULES.isRatio);
  const inWin = (ms) => ms >= winFrom && ms < winTo;

  // Baseline: every decision, one open per side.
  const base = evaluateSignals(signals, m15, nowMs);
  const baseC = await costed(base.trades, m15, asOfMs, "baseline_engine_decisions");

  // Rule A on each config.
  const aRuns = new Map();
  for (const c of aConfigs()) {
    const blocked = signals.filter((s) => freshAgainst(byClose.get(s.opened_ms), sideDir(s.side), c));
    const kept = signals.filter((s) => !blocked.includes(s));
    const ev = evaluateSignals(kept, m15, nowMs);
    const cc = await costed(ev.trades, m15, asOfMs, `amd_rule_a_${aKey(c)}`);
    aRuns.set(aKey(c), { c, blocked, ev, cc });
  }
  const netWithin = (evaluated, from, to) => evaluated.filter((t) => t.signal_ms >= from && t.signal_ms < to).reduce((s, t) => s + t.net_r, 0);
  // In-sample metrics (config selection and the reported IS): trades whose signal is inside the window before the cut AND
  // that closed by the cut, so no post-cut price reaches a choice (the Codex review of #786; splitOf purges the same).
  const isTrades = (evaluated) => evaluated.filter((t) => t.signal_ms >= winFrom && t.signal_ms < cutMs && t.close_ms <= cutMs);
  const isNet = (evaluated) => isTrades(evaluated).reduce((s, t) => s + t.net_r, 0);
  const isStats = (evaluated) => stats(isTrades(evaluated));
  const baseIsNet = isNet(baseC.evaluated), baseOosNet = netWithin(baseC.evaluated, cutMs, winTo);
  const aTable = [...aRuns.values()].map(({ c, blocked, cc }) => ({
    config: aKey(c),
    blocked: blocked.length,
    blocked_is: blocked.filter((s) => s.opened_ms < cutMs).length,
    blocked_oos: blocked.filter((s) => s.opened_ms >= cutMs).length,
    is_delta_net_r: r4(isNet(cc.evaluated) - baseIsNet),
    oos_delta_net_r: r4(netWithin(cc.evaluated, cutMs, winTo) - baseOosNet)
  }));
  const aChosenRow = [...aTable].sort((x, y) => y.is_delta_net_r - x.is_delta_net_r || (x.config === aKey(STUDY_RULES.aDefault) ? -1 : y.config === aKey(STUDY_RULES.aDefault) ? 1 : 0))[0];
  const aChosen = [...aRuns.values()].find((r) => aKey(r.c) === aChosenRow.config);
  const aDefaultRun = aRuns.get(aKey(STUDY_RULES.aDefault));

  // What the blocked decisions returned, each on its own (independent of the portfolio), under the default and chosen A.
  const blockedReturns = async (blocked) => {
    const ev = evaluateSignals(blocked, m15, nowMs, { dedupe: false });
    const filled = ev.trades;
    const cc = await costed(filled, m15, asOfMs, "blocked");
    const status = {};
    for (const o of ev.outcomes) { const k = `${o.res.status === "cancelled" ? o.res.exit_reason : o.res.status}_n`; status[k] = (status[k] ?? 0) + 1; }
    return { decisions: blocked.length, outcome_counts: status, closed_trades: stats(cc.evaluated) };
  };

  // Rule B on each config.
  const bRuns = new Map();
  for (const c of bConfigs()) {
    // Only the signals inside the decision window, so B's (and C's) in-sample selection, splits and folds use the
    // declared 60/40 window (the Codex review of #786); `signals_total` counts every structure signal of the replay.
    const all = earlyEntrySignals(readings, m15, c);
    const sigs = all.filter((s) => inWin(s.opened_ms));
    const ev = evaluateSignals(sigs, m15, nowMs);
    const cc = await costed(ev.trades, m15, asOfMs, `amd_rule_b_${bKey(c)}`);
    bRuns.set(bKey(c), { c, sigs, ev, cc, total: all.length });
  }
  const bTable = [...bRuns.values()].map(({ c, sigs, cc, total }) => ({
    config: bKey(c),
    signals: total,
    signals_in_decision_window: sigs.length,
    is: isStats(cc.evaluated),
    oos: statsWithin(cc.evaluated, cutMs, winTo)
  }));
  const bChosenRow = [...bTable].sort((x, y) => (y.is.count ? y.is.expectancy_r : -9) - (x.is.count ? x.is.expectancy_r : -9) || (x.config === bKey(STUDY_RULES.bDefault) ? -1 : 1))[0];
  const bChosen = [...bRuns.values()].find((r) => bKey(r.c) === bChosenRow.config);

  // A+B: the decisions A keeps plus B's early entries, one open per side across both.
  // Each A config with B's chosen config, for the A+B walk-forward (PBO); the chosen A gives the reported A+B.
  const abRuns = new Map();
  for (const { c, blocked } of aRuns.values()) {
    const abSignals = [...signals.filter((s) => !blocked.includes(s)), ...bChosen.sigs.filter((s) => inWin(s.opened_ms))];
    const ev = evaluateSignals(abSignals, m15, nowMs);
    abRuns.set(aKey(c), { c, ev, cc: await costed(ev.trades, m15, asOfMs, `amd_rule_ab_${aKey(c)}`) });
  }
  const abC = abRuns.get(aKey(aChosen.c)).cc;

  // Purged walk-forward split scores (expectancy per split x config) for PBO.
  const winBars = m15.filter((b) => inWin(Date.parse(b.close_time))).map((b) => ({ t: Date.parse(b.close_time) }));
  const bounds = foldBounds(winBars, STUDY_RULES.folds);
  const bBounds = bounds;
  const splitScores = (runs, bnds) => {
    const isRows = [], oosRows = [];
    for (let f = 1; f < STUDY_RULES.folds; f += 1) {
      const isRow = [], oosRow = [];
      for (const run of runs) {
        const ts = run.cc.evaluated.map((t) => ({ ...t, open_ms: t.signal_ms }));
        const s = walkForwardSplit(ts, bnds, f, STUDY_RULES.embargoMs);
        // A config with no trades in a fold has no score there (null), never a fabricated 0 (the Codex review of #786).
        isRow.push(s.is.length ? r4(mean(s.is.map((t) => t.net_r))) : null);
        oosRow.push(s.oos.length ? r4(mean(s.oos.map((t) => t.net_r))) : null);
      }
      isRows.push(isRow); oosRows.push(oosRow);
    }
    return completeSplits({ is_scores_per_split: isRows, oos_scores_per_split: oosRows });
  };
  const splitOf = (t) => (t.signal_ms < winFrom ? null : t.signal_ms >= cutMs ? "oos" : t.close_ms <= cutMs ? "is" : null);
  const experiment = (id, cc, runs, bnds, nTrials, perturbed) => {
    const kept = cc.evaluated.filter((t) => splitOf(t));
    return {
      schema: "cryptophys.quant-experiment.v1",
      meta: { study: AMD_STRUCTURE_STUDY, rule: id, input: synthetic ? "synthetic" : "real", synthetic, folds: STUDY_RULES.folds, embargo_ms: STUDY_RULES.embargoMs, purged_trades: cc.evaluated.length - kept.length },
      n_trials: nTrials,
      trades: priceFreeTrades(kept, splitOf),
      stress_ladder: cc.exp.stress_ladder,
      split_scores: runs ? splitScores(runs, bnds) : undefined,
      parameter_sensitivity: { base_expectancy: r4(mean(cc.evaluated.map((t) => t.net_r))), perturbed_expectancies: perturbed.map(r4) }
    };
  };
  const neighbours = (keyOf, runsMap, c, axes) => {
    const out = [];
    for (const [axis, values] of axes) {
      const i = values.indexOf(c[axis]);
      for (const j of [i - 1, i + 1]) if (j >= 0 && j < values.length) {
        const r = runsMap.get(keyOf({ ...c, [axis]: values[j] }));
        if (r) out.push(mean(r.cc.evaluated.map((t) => t.net_r)));
      }
    }
    return out;
  };
  const aRunsList = [...aRuns.values()], bRunsList = [...bRuns.values()];
  const expA = experiment("A", aChosen.cc, aRunsList, bounds, aRunsList.length, neighbours(aKey, aRuns, aChosen.c, [["score", STUDY_RULES.aGrid.score], ["fresh", STUDY_RULES.aGrid.fresh]]));
  const expB = experiment("B", bChosen.cc, bRunsList, bBounds, bRunsList.length, neighbours(bKey, bRuns, bChosen.c, [["expiry", STUDY_RULES.bGrid.expiry], ["target", STUDY_RULES.bGrid.target]]));
  const expAB = experiment("A+B", abC, [...abRuns.values()], bounds, aRunsList.length * bRunsList.length, neighbours(aKey, abRuns, aChosen.c, [["score", STUDY_RULES.aGrid.score], ["fresh", STUDY_RULES.aGrid.fresh]]));
  const gate = (exp) => (runValidator ? gateExperiment(exp, { python }) : { verdict: synthetic ? "synthetic_input" : "not_run", validator: null });
  const gates = { A: gate(expA), B: gate(expB), AB: gate(expAB) };
  const slim = (g) => ({ verdict: g.verdict, reason: g.reason ?? null, validator_verdict: g.validator?.verdict ?? null, reasons: g.validator?.reasons ?? [], deflated_sharpe: g.validator?.deflated_sharpe ?? null, pbo: g.validator?.pbo ?? null, oos_trades: g.validator?.oos_trades ?? null, sample_adequacy: g.validator?.sample_adequacy ?? null });

  // Lead time: each amd_distribution setup (distinct opened_at and side) vs the first same-direction DISTRIBUTION reading
  // with a confirmed MSS in the 24 h before it (the structure B would have read).
  const setups = [...new Map(amdSetups.filter((s) => s.agent === "amd_distribution").map((s) => [`${s.side}|${s.opened_at}`, s])).values()];
  const leads = setups.map((s) => {
    const t = Date.parse(s.opened_at), dir = sideDir(s.side);
    // The most recent same-direction DISTRIBUTION reading at or before the setup, traced back to the start of its unbroken
    // run (the analyzer may re-pick the box inside one episode, so the run, not the box identity, marks the onset); the
    // manipulation onset is the start of the unbroken MANIPULATION/DISTRIBUTION run in that direction before it.
    const isDist = (r) => r.state === "DISTRIBUTION" && r.mss_confirmed && r.direction === dir;
    let onsetIdx = readings.findLastIndex((r) => r.close_ms <= t && r.close_ms >= t - DAY_MS && isDist(r));
    while (onsetIdx > 0 && isDist(readings[onsetIdx - 1])) onsetIdx -= 1;
    const first = onsetIdx >= 0 ? readings[onsetIdx] : null;
    let m = onsetIdx;
    while (m > 0 && ["MANIPULATION", "DISTRIBUTION"].includes(readings[m - 1].state) && readings[m - 1].direction === dir) m -= 1;
    const firstManip = onsetIdx >= 0 ? readings[m] : null;
    return {
      side: s.side, setup_opened_at: s.opened_at,
      structure_distribution_at: first ? iso(first.close_ms) : null,
      lead_bars_vs_distribution: first ? Math.round((t - first.close_ms) / M15_MS) : null,
      structure_manipulation_at: firstManip ? iso(firstManip.close_ms) : null,
      lead_bars_vs_manipulation: firstManip ? Math.round((t - firstManip.close_ms) / M15_MS) : null
    };
  });

  // Engine decisions against a DISTRIBUTION reading (any score), and the recorded AMD vs the replay.
  const against = signals.filter((s) => { const r = byClose.get(s.opened_ms); return r && r.state === "DISTRIBUTION" && r.direction === -sideDir(s.side); });
  const againstByDay = {};
  for (const s of against) { const k = iso(s.opened_ms).slice(0, 10); againstByDay[k] = (againstByDay[k] ?? 0) + 1; }
  const bAt = bChosen.sigs.map((s) => byClose.get(s.opened_ms)).filter(Boolean);
  const median = (xs) => { const v = xs.filter(finite).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
  const recorded = decisions.filter((d) => d.amd_state && byClose.has(Date.parse(d.bar_close)));
  const agree = recorded.filter((d) => byClose.get(Date.parse(d.bar_close)).state === d.amd_state).length;
  const agreeDir = recorded.filter((d) => byClose.get(Date.parse(d.bar_close)).direction === Number(d.amd_dir)).length;
  const sdirRows = decisions.filter((d) => byClose.has(Date.parse(d.bar_close)));
  const biasOf = (d) => (d.sdir === "LONG" ? "BULLISH" : d.sdir === "SHORT" ? "BEARISH" : "NEUTRAL");
  const biasAgree = sdirRows.filter((d) => byClose.get(Date.parse(d.bar_close)).htf_bias === biasOf(d)).length;

  const oosOf = (cc) => statsWithin(cc.evaluated, cutMs, winTo);
  // ---- AMD x SMC confluence: A2, location-only L, C, the equilibrium cases and the HTF split ----
  const pedAt = pedLookup(m15, h1, { maxBars: P.pedBars, opts: P.ped });
  // No lookahead on the SMC reading: the range at a close from a prefix of the bars equals the full run's.
  const pedCheckIdx = new Set(checkpoints);
  const pedSeries = (prefix) => {
    const last = Date.parse(prefix.at(-1).close_time);
    const at = pedLookup(prefix, h1.filter((b) => Date.parse(b.close_time) <= last), { maxBars: P.pedBars, opts: P.ped });
    return prefix.map((b, i) => (pedCheckIdx.has(i) || i === prefix.length - 1 ? JSON.stringify(at(Date.parse(b.close_time))) : null));
  };
  const smcLookahead = verifyNoLookahead(lookSample, pedSeries, { warmup: AMD_DEFAULTS.minBars, checkpoints });

  // The pre-registered bar (PROMOTE_BAR), on a rule's frozen config.
  const stress15 = stressCostModels(DEFAULT_REALISTIC_COST_MODEL, [1.5])[0];
  const oosNet15 = (cc) => cc.raw.filter((t) => t.signal_ms >= cutMs && t.signal_ms < winTo).reduce((a, t) => a + applyExecutionCosts(t, stress15).net_r, 0);
  const baseOos15 = oosNet15(baseC);
  const foldNet = (cc, f) => {
    const start = bounds.starts[f], end = f + 1 < bounds.starts.length ? bounds.starts[f + 1] : bounds.end;
    return netWithin(cc.evaluated, start, end);
  };
  // `own` (additive rules, the corrected bar): `cc` is baseline U rule (one per side), `own` the rule's own portfolio.
  const promoteBar = ({ cc, events, split, own = null, look5 = null }) => {
    const oos = oosOf(own ?? cc), oosNet = netWithin(cc.evaluated, cutMs, winTo), net15 = oosNet15(cc);
    const foldDeltas = bounds.starts.map((_, f) => r4(foldNet(cc, f) - foldNet(baseC, f)));
    const pbo = pboOf(split);
    const conditions = [
      { id: 1, pass: oosNet > baseOosNet && oos.expectancy_r > 0, value: `${own ? "baseline U rule " : ""}OOS net ${r4(oosNet)} vs baseline ${r4(baseOosNet)}, ${own ? "the rule's own " : ""}OOS exp ${oos.expectancy_r}` },
      { id: 2, pass: net15 > 0 && net15 > baseOos15, value: `OOS net at 1.5x ${r4(net15)} vs baseline ${r4(baseOos15)}` },
      { id: 3, pass: foldDeltas.filter((d) => d > 0).length >= 3, value: `fold deltas ${foldDeltas.join(", ")}` },
      { id: 4, pass: pbo != null && pbo <= 0.5, value: pbo == null ? (split ? `PBO n/a (no complete walk-forward split: ${split.splits_dropped ?? 0} of ${split.splits_total ?? 0} dropped for folds without trades)` : "PBO n/a (no grid)") : `PBO ${pbo} (${(split.splits_total ?? 0) - (split.splits_dropped ?? 0)} of ${split.splits_total ?? 0} splits)` },
      { id: 5, pass: events >= PROMOTE_MIN_OOS_EVENTS, value: `${events} OOS events` },
      { id: 6, pass: lookahead.passed && smcLookahead.passed && (look5 == null || look5.passed), value: `AMD ${lookahead.passed}, SMC ${smcLookahead.passed}${look5 ? `, 5m ${look5.passed}` : ""}` }
    ];
    const failed = conditions.filter((c) => !c.pass).map((c) => c.id);
    const verdict = synthetic ? "synthetic_input" : events < PROMOTE_MIN_OOS_EVENTS ? "insufficient_n" : failed.length ? "hold" : "promote_candidate";
    return { verdict, failed, conditions, ...(own ? { judged_on: "baseline U rule (additive, corrected bar)" } : {}) };
  };
  // The corrected bar for an additive rule: each grid run joined with the baseline's decisions, one open per side.
  const additiveBar = async (runs, chosenKey, keyOf, label, look5 = null) => {
    const joined = [];
    for (const run of runs) joined.push({ c: run.c, ...(await portfolio([...signals, ...run.sigs.filter((x) => inWin(x.opened_ms))], `${label}_joined_${keyOf(run.c)}`)) });
    const chosen = joined.find((r) => keyOf(r.c) === chosenKey), own = runs.find((r) => keyOf(r.c) === chosenKey);
    return promoteBar({ cc: chosen.cc, own: own.cc, events: oosOf(own.cc).count, split: splitScores(joined, bounds), look5 });
  };
  const RANGES = ["m15", "h1"];
  const locOf = (s, range) => locate(pedAt(s.opened_ms)[range], s.entry);
  const opposedByLocAmd = (s, range) => { const d = sideDir(s.side), r = byClose.get(s.opened_ms); return amdActiveDir(r) === -d && locationOpposes(locOf(s, range), d); };
  const portfolio = async (sigs, id) => { const ev = evaluateSignals(sigs, m15, nowMs); return { ev, cc: await costed(ev.trades, m15, asOfMs, id) }; };
  const cell = (cc) => ({ all: stats(cc.evaluated), is: isStats(cc.evaluated), oos: oosOf(cc) });
  const smcExps = {}, smcGates = {};
  const runGate = (k, e) => { smcExps[k] = e; smcGates[k] = gate(e); return slim(smcGates[k]); };
  const aChosenOos = netWithin(aChosen.cc.evaluated, cutMs, winTo);

  const a2 = {}, loc = {}, keptSets = {}, cSets = {};
  for (const range of RANGES) {
    const runs = new Map();
    for (const { c, blocked } of aRuns.values()) {
      const block = new Set([...blocked, ...signals.filter((s) => opposedByLocAmd(s, range))]);
      runs.set(aKey(c), { c, block, ...(await portfolio(signals.filter((s) => !block.has(s)), `amd_rule_a2_${range}_${aKey(c)}`)) });
    }
    // Chosen in-sample (the best IS net R delta; ties keep A's frozen config) and frozen.
    const a2Is = [...runs.values()].map((r) => ({ r, d: isNet(r.cc.evaluated) }));
    const chosen = a2Is.sort((x, y) => y.d - x.d || (aKey(x.r.c) === aKey(aChosen.c) ? -1 : aKey(y.r.c) === aKey(aChosen.c) ? 1 : 0))[0].r;
    const blockedOos = [...chosen.block].filter((s) => s.opened_ms >= cutMs).length;
    const oosDelta = netWithin(chosen.cc.evaluated, cutMs, winTo) - baseOosNet;
    const exp = experiment(`A2_${range}`, chosen.cc, [...runs.values()], bounds, runs.size * 2, neighbours(aKey, runs, chosen.c, [["score", STUDY_RULES.aGrid.score], ["fresh", STUDY_RULES.aGrid.fresh]]));
    const validation = runGate(`A2_${range}`, exp);
    keptSets[`a2_${range}`] = signals.filter((s) => !chosen.block.has(s));
    a2[range] = {
      config: aKey(chosen.c), blocked: chosen.block.size, blocked_oos: blockedOos,
      blocked_by_location_amd: signals.filter((s) => opposedByLocAmd(s, range)).length,
      ...cell(chosen.cc),
      is_delta_net_r: r4(isNet(chosen.cc.evaluated) - baseIsNet), oos_delta_net_r: r4(oosDelta),
      oos_increment_vs_a: r4(netWithin(chosen.cc.evaluated, cutMs, winTo) - aChosenOos),
      blocked_returns: await blockedReturns(signals.filter((s) => opposedByLocAmd(s, range))),
      validation, bar: promoteBar({ cc: chosen.cc, events: blockedOos, split: exp.split_scores })
    };
    a2[range].verdict = a2[range].bar.verdict;
    // Location only: block every buy in premium and sell in discount, whatever AMD reads.
    const lBlock = signals.filter((s) => locationOpposes(locOf(s, range), sideDir(s.side)));
    keptSets[`l_${range}`] = signals.filter((s) => !lBlock.includes(s));
    const l = await portfolio(keptSets[`l_${range}`], `location_only_${range}`);
    const lOosN = lBlock.filter((s) => s.opened_ms >= cutMs).length, lDelta = netWithin(l.cc.evaluated, cutMs, winTo) - baseOosNet;
    loc[range] = {
      blocked: lBlock.length, blocked_oos: lOosN, ...cell(l.cc),
      is_delta_net_r: r4(isNet(l.cc.evaluated) - baseIsNet), oos_delta_net_r: r4(lDelta),
      blocked_returns: await blockedReturns(lBlock),
      validation: runGate(`L_${range}`, experiment(`L_${range}`, l.cc, null, null, 2, [])),
      bar: promoteBar({ cc: l.cc, events: lOosN, split: null })
    };
    loc[range].verdict = loc[range].bar.verdict;
  }

  // C: B's entries (its frozen config, and every B config for the walk-forward) only where the location agrees.
  const cRules = {};
  const bChosenOos = oosOf(bChosen.cc);
  for (const range of RANGES) for (const mode of ["zone", "mid"]) {
    const key = `${range}_${mode}`, runs = new Map();
    for (const { c, sigs } of bRuns.values()) { const cs = sigs.filter((s) => locationAgrees(locOf(s, range), sideDir(s.side), mode)); runs.set(bKey(c), { c, sigs: cs, ...(await portfolio(cs, `amd_rule_c_${key}_${bKey(c)}`)) }); }
    // Chosen in-sample (the best IS expectancy; ties keep B's frozen config) and frozen.
    const isExp = (r) => { const st = isStats(r.cc.evaluated); return st.count ? st.expectancy_r : -9; };
    const chosen = [...runs.values()].sort((x, y) => isExp(y) - isExp(x) || (bKey(x.c) === bKey(bChosen.c) ? -1 : bKey(y.c) === bKey(bChosen.c) ? 1 : 0))[0];
    const oos = oosOf(chosen.cc);
    const cSigs = bRuns.get(bKey(chosen.c)).sigs.filter((s) => locationAgrees(locOf(s, range), sideDir(s.side), mode));
    cSets[`c_${key}`] = cSigs;
    const exp = experiment(`C_${key}`, chosen.cc, [...runs.values()], bBounds, runs.size * 4, neighbours(bKey, runs, chosen.c, [["expiry", STUDY_RULES.bGrid.expiry], ["target", STUDY_RULES.bGrid.target]]));
    cRules[key] = {
      config: bKey(chosen.c), signals: cSigs.length, ...cell(chosen.cc),
      oos_increment_vs_b_exp_r: r4(oos.expectancy_r - bChosenOos.expectancy_r),
      validation: runGate(`C_${key}`, exp),
      bar: await additiveBar([...runs.values()], bKey(chosen.c), bKey, `c_${key}`)
    };
    cRules[key].verdict = cRules[key].bar.verdict;
  }

  // Where B's entries and the engine's decisions sit, per range; and B's entries in the 5% equilibrium band on their own.
  const distribution = {}, equilibrium = {};
  for (const range of RANGES) {
    const count = (sigs) => {
      const o = { agrees_n: 0, equilibrium_n: 0, opposes_n: 0, no_range_n: 0 };
      for (const s of sigs) {
        const l = locOf(s, range), d = sideDir(s.side);
        if (!l) o.no_range_n += 1; else if (l.location === "equilibrium") o.equilibrium_n += 1; else if (locationAgrees(l, d)) o.agrees_n += 1; else o.opposes_n += 1;
      }
      return o;
    };
    distribution[range] = { b_signals: count(bChosen.sigs), decisions: count(signals), decisions_buy_premium_or_sell_discount_with_amd_against: signals.filter((s) => opposedByLocAmd(s, range)).length };
    const eqB = await portfolio(bChosen.sigs.filter((s) => locOf(s, range)?.location === "equilibrium"), `b_equilibrium_${range}`);
    const eqD = await portfolio(signals.filter((s) => locOf(s, range)?.location === "equilibrium"), `decisions_equilibrium_${range}`);
    equilibrium[range] = { b: cell(eqB.cc), decisions: cell(eqD.cc) };
  }

  // HTF split: each signal tagged by whether the rebuilt HTF bias agrees, is neutral or opposes it.
  const htfSplit = {};
  const tagOf = (s) => htfTag(byClose.get(s.opened_ms)?.htf_bias, sideDir(s.side));
  const htfSets = [
    ["baseline", signals], ["a", signals.filter((s) => !aChosen.blocked.includes(s))], ["b", bChosen.sigs],
    ["a_plus_b", [...signals.filter((s) => !aChosen.blocked.includes(s)), ...bChosen.sigs.filter((s) => inWin(s.opened_ms))]],
    ...Object.entries(keptSets), ...Object.entries(cSets)
  ];
  for (const [name, sigs] of htfSets) {
    htfSplit[name] = {};
    for (const tag of ["agree", "neutral", "oppose"]) {
      const sub = sigs.filter((s) => tagOf(s) === tag);
      htfSplit[name][tag] = { signals: sub.length, ...cell((await portfolio(sub, `htf_${name}_${tag}`)).cc) };
    }
  }
  // The panel's case today: AMD bullish while the HTF bias is bearish (and the mirror), at B's signals.
  const amdVsHtf = bChosen.sigs.filter((s) => tagOf(s) === "oppose").length;

  // The engine's own decisions by location (P / EQ / D of the plan's entry) x AMD direction (an active cycle), each
  // decision on its own (no one-per-side rule), as the owner's screenshots read them; and the same relative to the side.
  const buckets = {};
  const solo = evaluateSignals(signals, m15, nowMs, { dedupe: false });
  const soloC = await costed(solo.trades, m15, asOfMs, "decisions_solo");
  const soloRows = soloC.evaluated.map((t, i) => ({ t, s: solo.trades[i].sig }));
  for (const range of RANGES) {
    const raw = {}, rel = {};
    const add = (map, key, row) => { (map[key] ??= []).push(row); };
    for (const row of soloRows) {
      const l = locOf(row.s, range), d = sideDir(row.s.side), a = amdActiveDir(byClose.get(row.s.opened_ms));
      const locName = l ? l.location : "no_range", amdName = a > 0 ? "bullish" : a < 0 ? "bearish" : "none";
      add(raw, `${locName}|${amdName}`, row);
      const locRel = !l ? "no_range" : l.location === "equilibrium" ? "equilibrium" : locationAgrees(l, d) ? "location_with" : "location_against";
      add(rel, `${locRel}|${!a ? "amd_none" : a === d ? "amd_with" : "amd_against"}`, row);
    }
    const summarise = (map) => Object.fromEntries(Object.entries(map).sort().map(([k, rows]) => [k, {
      buy_n: rows.filter((r) => r.s.side === "BUY").length, sell_n: rows.filter((r) => r.s.side === "SELL").length,
      ...stats(rows.map((r) => r.t)), oos: stats(rows.filter((r) => r.t.signal_ms >= cutMs).map((r) => r.t))
    }]));
    buckets[range] = { by_location_and_amd: summarise(raw), relative_to_side: summarise(rel) };
  }

  // L's regime: the decisions L would block (each on its own), by the rebuilt HTF bias direction and by week (Monday, UTC).
  const lRegime = {};
  const weekOf = (ms) => { const d = new Date(ms); const day = (d.getUTCDay() + 6) % 7; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10); };
  for (const range of RANGES) {
    const rows = soloRows.filter((r) => locationOpposes(locOf(r.s, range), sideDir(r.s.side)));
    const group = (keyOf) => {
      const g = {};
      for (const r of rows) (g[keyOf(r)] ??= []).push(r);
      return Object.fromEntries(Object.entries(g).sort().map(([k, rs]) => [k, { buy_n: rs.filter((x) => x.s.side === "BUY").length, sell_n: rs.filter((x) => x.s.side === "SELL").length, ...stats(rs.map((x) => x.t)) }]));
    };
    lRegime[range] = {
      by_htf_bias: group((r) => byClose.get(r.s.opened_ms)?.htf_bias ?? "NONE"),
      by_htf_vs_side: group((r) => htfTag(byClose.get(r.s.opened_ms)?.htf_bias, sideDir(r.s.side))),
      by_week: group((r) => weekOf(r.s.opened_ms))
    };
  }

  const smc = {
    location_only_regime: lRegime,
    no_lookahead: { passed: smcLookahead.passed, checked: smcLookahead.checked, mismatches: smcLookahead.mismatches.length },
    decision_buckets: buckets, decision_buckets_note: "each decision on its own (no one-per-side rule); closed trades only",
    ranges: { m15: "15m swing range (k=5) over the newest 160 closed 15m bars", h1: "1H swing range (k=5) over the newest 160 closed 1H bars" },
    equilibrium_band: STUDY_SMC.pedBand,
    location_distribution: distribution,
    rule_a2: a2, location_only: loc, rule_c: cRules, equilibrium, htf_split: htfSplit,
    b_signals_against_htf: amdVsHtf
  };

  // ---- Rule D (5m structure confirmation) and rule E (AMD agrees with the side), the orchestrator's brief of 2026-12-02;
  // the owner: "market structure akan menjadi key level untuk decision/strategy/posisi maka perlu ditambahkan tf 5m
  // sebagai konfirmasi di semua keputusan" ----
  let confirm5m = null, eRule = null;
  const dExps = {};
  {
    // Rule E: keep a decision only when AMD agrees with its side. Grid (pre-registered with the rule): the AMD states
    // that count (an active cycle, or DISTRIBUTION only) x a minimum score (0 or 0.55); chosen in-sample, frozen.
    const eConfigs = ["active", "distribution"].flatMap((states) => [0, 0.55].map((minScore) => ({ states, minScore })));
    const eKey = (c) => `${c.states}/s${c.minScore}`;
    const agrees = (s, c) => {
      const r = byClose.get(s.opened_ms), d = sideDir(s.side);
      if (!r || r.direction !== d || !(r.score >= c.minScore)) return false;
      return c.states === "distribution" ? r.state === "DISTRIBUTION" : r.state === "MANIPULATION" || r.state === "DISTRIBUTION";
    };
    const eRuns = new Map();
    for (const c of eConfigs) {
      const block = signals.filter((s) => !agrees(s, c));
      eRuns.set(eKey(c), { c, block, ...(await portfolio(signals.filter((s) => agrees(s, c)), `rule_e_${eKey(c)}`)) });
    }
    const eChosen = [...eRuns.values()].sort((x, y) => netWithin(y.cc.evaluated, winFrom, cutMs) - netWithin(x.cc.evaluated, winFrom, cutMs))[0];
    const eBlockedOos = eChosen.block.filter((s) => s.opened_ms >= cutMs).length;
    const eSplit = splitScores([...eRuns.values()], bounds);
    dExps.E = experiment("E", eChosen.cc, [...eRuns.values()], bounds, eRuns.size, []);
    eRule = {
      grid: [...eRuns.values()].map((r) => ({ config: eKey(r.c), kept: signals.length - r.block.length, is_delta_net_r: r4(netWithin(r.cc.evaluated, winFrom, cutMs) - baseIsNet), oos_delta_net_r: r4(netWithin(r.cc.evaluated, cutMs, winTo) - baseOosNet) })),
      config: eKey(eChosen.c), blocked: eChosen.block.length, blocked_oos: eBlockedOos, ...cell(eChosen.cc),
      oos_delta_net_r: r4(netWithin(eChosen.cc.evaluated, cutMs, winTo) - baseOosNet),
      blocked_returns: await blockedReturns(eChosen.block),
      bar: promoteBar({ cc: eChosen.cc, events: eBlockedOos, split: eSplit })
    };
    eRule.verdict = eRule.bar.verdict;
    eRule.htf_split = {};
    for (const tag of ["agree", "neutral", "oppose"]) eRule.htf_split[tag] = cell((await portfolio(signals.filter((s) => agrees(s, eChosen.c) && htfTag(byClose.get(s.opened_ms)?.htf_bias, sideDir(s.side)) === tag), `e_htf_${tag}`)).cc);
  }
  if (Array.isArray(m5Raw) && m5Raw.length) {
    const M5 = 300_000;
    const v5 = validateQuantBars(m5Raw, { timeframe: "M5", asOfMs });
    const b5 = smcBars(v5.bars, { maxBars: Infinity });
    const TIERS = P.tiers;
    const ev5 = {};
    for (const [tier, k] of Object.entries(TIERS)) ev5[tier] = structureEvents(b5, { k, tier }).events;
    // No lookahead on 5m: the events a prefix of the bars produces equal the full run's events up to that bar.
    const key5 = (e) => `${e.tier}|${e.kind}|${e.direction}|${e.pivot_idx}|${e.break_idx}`;
    const look5Checks = [];
    for (let i = 400; i < b5.length; i += Math.max(1, Math.floor(b5.length / 8))) {
      const pre = Object.entries(TIERS).flatMap(([tier, k]) => structureEvents(b5.slice(0, i + 1), { k, tier }).events.map(key5)).sort();
      const full = Object.values(ev5).flat().filter((e) => e.break_idx <= i).map(key5).sort();
      look5Checks.push(JSON.stringify(pre) === JSON.stringify(full));
    }
    const look5 = { passed: look5Checks.every(Boolean), checked: look5Checks.length, mismatches: look5Checks.filter((x) => !x).length };

    // The first 5m event in the side's direction that closes within N 5m bars after the decision's bar close.
    const firstEvent = (s, tier, n, kinds = null) => ev5[tier].find((e) => e.direction === sideDir(s.side) && e.break_time > s.opened_ms && e.break_time <= s.opened_ms + n * M5 && (!kinds || kinds.includes(e.kind)));
    const last15At = (t) => { let lo = 0, hi = m15.length - 1, ans = null; while (lo <= hi) { const mid = (lo + hi) >> 1; const c = Date.parse(m15[mid].close_time); if (c <= t) { ans = c; lo = mid + 1; } else hi = mid - 1; } return ans; };
    const dConfigs = [3, 6, 12].flatMap((n) => Object.keys(TIERS).map((tier) => ({ n, tier })));
    const dKey = (c) => `n${c.n}/${c.tier}`;
    // D1 / D2: a guard. A confirmed decision is re-opened at the confirmation (its own entry, stop and target).
    const guardRuns = async (label, extra = () => true) => {
      const runs = new Map();
      for (const c of dConfigs) {
        const kept = [], block = [];
        for (const s of signals) {
          const e = firstEvent(s, c.tier, c.n);
          if (e && extra(s, e)) kept.push({ ...s, opened_ms: e.break_time, confirmed_from: s.opened_ms }); else block.push(s);
        }
        runs.set(dKey(c), { c, kept, block, ...(await portfolio(kept, `${label}_${dKey(c)}`)) });
      }
      const chosen = [...runs.values()].sort((x, y) => netWithin(y.cc.evaluated, winFrom, cutMs) - netWithin(x.cc.evaluated, winFrom, cutMs))[0];
      const blockedOos = chosen.block.filter((s) => s.opened_ms >= cutMs).length;
      dExps[label] = experiment(label, chosen.cc, [...runs.values()], bounds, runs.size, []);
      const out = {
        grid: [...runs.values()].map((r) => ({ config: dKey(r.c), kept: r.kept.length, blocked: r.block.length, is_delta_net_r: r4(netWithin(r.cc.evaluated, winFrom, cutMs) - baseIsNet), oos_delta_net_r: r4(netWithin(r.cc.evaluated, cutMs, winTo) - baseOosNet) })),
        config: dKey(chosen.c), kept: chosen.kept.length, blocked: chosen.block.length, blocked_oos: blockedOos, ...cell(chosen.cc),
        oos_delta_net_r: r4(netWithin(chosen.cc.evaluated, cutMs, winTo) - baseOosNet),
        blocked_returns: await blockedReturns(chosen.block),
        bar: promoteBar({ cc: chosen.cc, events: blockedOos, split: splitScores([...runs.values()], bounds), look5 })
      };
      out.verdict = out.bar.verdict;
      out.htf_split = {};
      for (const tag of ["agree", "neutral", "oppose"]) out.htf_split[tag] = cell((await portfolio(chosen.kept.filter((s) => htfTag(byClose.get(s.confirmed_from)?.htf_bias, sideDir(s.side)) === tag), `${label}_htf_${tag}`)).cc);
      out._chosen = chosen;
      return out;
    };
    const d1 = await guardRuns("D1");
    const d2 = {};
    for (const range of RANGES) {
      d2[range] = await guardRuns(`D2_${range}`, (s, e) => {
        const t15 = last15At(e.break_time), pd = t15 != null ? pedAt(t15)[range] : null, bar = b5[e.break_idx];
        return locationAgrees(locate(pd, bar.c), sideDir(s.side), "zone");
      });
    }
    // D3: additive. The decision's side, entered at the close of the first 5m CHoCH in its direction within N bars; the
    // stop beyond the 5m swing that produced it (the last confirmed opposite pivot before the break), with the same pad
    // and min-risk rules; the decision's target.
    const d3Runs = new Map();
    for (const c of dConfigs) {
      const sigs = [];
      for (const s of signals) {
        const e = firstEvent(s, c.tier, c.n, ["CHoCH", "CHoCH+"]);
        if (!e) continue;
        const d = sideDir(s.side), bar = b5[e.break_idx];
        const piv = knownPivots(b5, e.break_idx, TIERS[c.tier]).filter((p) => p.t === (d > 0 ? "L" : "H")).at(-1);
        const atr1h = byClose.get(s.opened_ms)?.geometry?.atr1h;
        if (!piv || !finite(atr1h)) continue;
        const entry = bar.c;
        let stop = piv.p - d * AGENT_RULES.pad_atr * atr1h;
        if (d * (entry - stop) < AGENT_RULES.min_risk_atr * atr1h) stop = entry - d * AGENT_RULES.min_risk_atr * atr1h;
        if (!(d * (entry - stop) > 0) || !(d * (s.tp1 - entry) > 0)) continue;
        sigs.push({ kind: "d3", side: s.side, entry, stop, tp1: s.tp1, opened_ms: e.break_time, fillWindowMs: FILL_WINDOW_MS, confirmed_from: s.opened_ms });
      }
      d3Runs.set(dKey(c), { c, sigs, ...(await portfolio(sigs, `D3_${dKey(c)}`)) });
    }
    const isExp = (r) => { const st = statsWithin(r.cc.evaluated, -Infinity, cutMs); return st.count ? st.expectancy_r : -9; };
    const d3Chosen = [...d3Runs.values()].sort((x, y) => isExp(y) - isExp(x))[0];
    dExps.D3 = experiment("D3", d3Chosen.cc, [...d3Runs.values()], bounds, d3Runs.size, []);
    const d3 = {
      grid: [...d3Runs.values()].map((r) => ({ config: dKey(r.c), signals: r.sigs.length, is: statsWithin(r.cc.evaluated, -Infinity, cutMs), oos: oosOf(r.cc) })),
      config: dKey(d3Chosen.c), signals: d3Chosen.sigs.length, ...cell(d3Chosen.cc),
      bar: await additiveBar([...d3Runs.values()], dKey(d3Chosen.c), dKey, "d3", look5)
    };
    d3.verdict = d3.bar.verdict;
    d3.htf_split = {};
    for (const tag of ["agree", "neutral", "oppose"]) d3.htf_split[tag] = cell((await portfolio(d3Chosen.sigs.filter((s) => htfTag(byClose.get(s.confirmed_from)?.htf_bias, sideDir(s.side)) === tag), `d3_htf_${tag}`)).cc);

    // Robustness of D1's chosen config (information beside the bar, not a gate):
    // - filter only: the same confirmed decisions kept at their original time, so selection and timing separate;
    // - a permutation null: random subsets of the decisions of the same size (seeded), their OOS net R vs D1's.
    {
      const ch = d1._chosen, keptFrom = new Set(ch.kept.map((s) => s.confirmed_from));
      const filterOnly = await portfolio(signals.filter((s) => keptFrom.has(s.opened_ms)), "d1_filter_only");
      let seed = 7;
      const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      const observed = netWithin(ch.cc.evaluated, cutMs, winTo), observedFilter = netWithin(filterOnly.cc.evaluated, cutMs, winTo);
      const nulls = [];
      const PERMS = synthetic ? 20 : 200;
      for (let k = 0; k < PERMS; k += 1) {
        const pick = [...signals].map((x) => [rnd(), x]).sort((u, v) => u[0] - v[0]).slice(0, ch.kept.length).map(([, x]) => x);
        const ev = evaluateSignals(pick, m15, nowMs);
        const cc = await costed(ev.trades, m15, asOfMs, "d1_null");
        nulls.push(netWithin(cc.evaluated, cutMs, winTo));
      }
      nulls.sort((u, v) => u - v);
      d1.robustness = {
        is_delta_net_r_chosen: d1.grid.find((g) => g.config === d1.config)?.is_delta_net_r ?? null,
        all_configs_is_negative: d1.grid.every((g) => g.is_delta_net_r < 0),
        filter_only: { ...cell(filterOnly.cc), oos_delta_net_r: r4(observedFilter - baseOosNet) },
        permutation: { permutations: PERMS, kept: ch.kept.length, observed_oos_net_r: r4(observed), null_median: r4(nulls[nulls.length >> 1]), null_p95: r4(nulls[Math.floor(nulls.length * 0.95)]), p_value: r4((nulls.filter((x) => x >= observed).length + 1) / (PERMS + 1)), p_value_filter_only: r4((nulls.filter((x) => x >= observedFilter).length + 1) / (PERMS + 1)) },
        oos_kept_trades: oosOf(ch.cc).count
      };
    }
    // The P/EQ/D x AMD buckets for D1's kept decisions (each on its own), relative to the side, on both ranges.
    const d1Kept = d1._chosen.kept;
    const solo5 = evaluateSignals(d1Kept, m15, nowMs, { dedupe: false });
    const solo5C = await costed(solo5.trades, m15, asOfMs, "d1_solo");
    const rows5 = solo5C.evaluated.map((t, i) => ({ t, s: solo5.trades[i].sig }));
    const dBuckets = {};
    for (const range of RANGES) {
      const g = {};
      for (const row of rows5) {
        const from = row.s.confirmed_from, l = locate(pedAt(from)[range], row.s.entry), d = sideDir(row.s.side), a = amdActiveDir(byClose.get(from));
        const locRel = !l ? "no_range" : l.location === "equilibrium" ? "equilibrium" : locationAgrees(l, d) ? "location_with" : "location_against";
        (g[`${locRel}|${!a ? "amd_none" : a === d ? "amd_with" : "amd_against"}`] ??= []).push(row);
      }
      dBuckets[range] = Object.fromEntries(Object.entries(g).sort().map(([k, rs]) => [k, { ...stats(rs.map((r) => r.t)), oos: stats(rs.filter((r) => r.t.signal_ms >= cutMs).map((r) => r.t)) }]));
    }
    delete d1._chosen; for (const v of Object.values(d2)) delete v._chosen;
    confirm5m = {
      data: { m5_bars: b5.length, from: v5.bars[0]?.open_time ?? null, to: v5.bars.at(-1)?.close_time ?? null, holes: v5.stats.holes_count, events: Object.fromEntries(Object.entries(ev5).map(([k, v]) => [k, v.length])) },
      no_lookahead: look5,
      note: "Structure events (BOS, CHoCH, CHoCH+) of src/smc-structure.mjs structureEvents over all closed 5m bars (a forward pass: an event at a bar uses bars up to it only). Fills are simulated on the 15m bars from the confirmation, as the baseline.",
      d1, d2, d3, buckets_d1_kept: dBuckets
    };
  }
  const withBar = (bar) => ({ bar, verdict: bar.verdict });
  const stateCounts = {};
  for (const r of readings) stateCounts[r.state] = (stateCounts[r.state] ?? 0) + 1;
  const baseOos = oosOf(baseC);
  const report = {
    schema: AMD_STRUCTURE_STUDY,
    ...(P.name !== "v1" ? { smc_profile: { name: P.name, ped_bars: P.pedBars, swing_lookback: P.ped.swingLookback ?? null, ped_band: P.ped.pedBand, tiers_5m: { ...P.tiers } } } : {}),
    created_at_utc: iso(asOfMs),
    data_source: dataSource,
    synthetic,
    live_change: "none",
    data: {
      m15: { bars: m15.length, from: m15[0].open_time, to: m15.at(-1).close_time, holes: v15.stats.holes_count, forming_excluded: v15.stats.forming_excluded },
      h1: { bars: h1.length, from: h1[0]?.open_time ?? null, to: h1.at(-1)?.close_time ?? null },
      h4: { bars: h4.length, from: h4[0]?.open_time ?? null, to: h4.at(-1)?.close_time ?? null },
      readings: readings.length,
      decisions: decisions.length, non_wait: nonWait, signals: signals.length,
      decision_window: { from: iso(winFrom), to: iso(nowMs), cut: iso(cutMs) }
    },
    inputs_not_rebuilt: { lens_b_sweep: null, gmi_absorption: null, note: "corroboration passed as none; htf_corroboration pillar is the bias part only (<= 0.12)" },
    htf_bias_proxy: { rule: "4H EMA20 vs EMA50 trend unless the 1H close leans against it (vs 1H EMA20)", agreement_with_recorded_strategy_direction: sdirRows.length ? r4(biasAgree / sdirRows.length) : null, n: sdirRows.length },
    no_lookahead: { passed: lookahead.passed, checked: lookahead.checked, mismatches: lookahead.mismatches.length },
    recorded_amd_agreement: { n: recorded.length, state: recorded.length ? r4(agree / recorded.length) : null, direction: recorded.length ? r4(agreeDir / recorded.length) : null },
    state_counts: stateCounts,
    decisions_against_distribution: { any_score: against.length, buy: against.filter((s) => s.side === "BUY").length, sell: against.filter((s) => s.side === "SELL").length, score_ge_0_6: against.filter((s) => byClose.get(s.opened_ms).score >= 0.6).length, by_day: againstByDay },
    cost_model: DEFAULT_REALISTIC_COST_MODEL.id,
    baseline: { trades: baseC.evaluated.length, open_or_pending: base.open, all: stats(baseC.evaluated), is: isStats(baseC.evaluated), oos: baseOos, stress_ladder: baseC.exp.stress_ladder.map((s) => ({ x: s.stress_multiplier, ...s.summary })) },
    rule_a: {
      grid: aTable,
      chosen_on_is: aChosenRow.config,
      chosen: { trades: aChosen.cc.evaluated.length, all: stats(aChosen.cc.evaluated), is: isStats(aChosen.cc.evaluated), oos: oosOf(aChosen.cc), stress_ladder: aChosen.cc.exp.stress_ladder.map((s) => ({ x: s.stress_multiplier, ...s.summary })) },
      blocked_default: await blockedReturns(aDefaultRun.blocked),
      blocked_chosen: await blockedReturns(aChosen.blocked),
      validation: slim(gates.A),
      ...withBar(promoteBar({ cc: aChosen.cc, events: aChosenRow.blocked_oos, split: expA.split_scores }))
    },
    rule_b: {
      grid: bTable,
      chosen_on_is: bChosenRow.config,
      chosen: { trades: bChosen.cc.evaluated.length, all: stats(bChosen.cc.evaluated), oos: oosOf(bChosen.cc), stress_ladder: bChosen.cc.exp.stress_ladder.map((s) => ({ x: s.stress_multiplier, ...s.summary })) },
      lead_time_vs_amd_distribution: leads,
      at_signal: { n: bAt.length, median_score: median(bAt.map((r) => r.score)), median_bars_since_mss: median(bAt.map((r) => r.bars_since_mss)), median_bars_since_displacement: median(bAt.map((r) => r.bars_since_displacement)) },
      validation: slim(gates.B),
      ...withBar(await additiveBar(bRunsList, bKey(bChosen.c), bKey, "b"))
    },
    smc,
    rule_e: eRule,
    confirm_5m: confirm5m,
    rule_ab: {
      trades: abC.evaluated.length,
      all: stats(abC.evaluated), is: isStats(abC.evaluated), oos: oosOf(abC),
      oos_delta_net_r_vs_baseline: r4(oosOf(abC).net_r - baseOos.net_r),
      stress_ladder: abC.exp.stress_ladder.map((s) => ({ x: s.stress_multiplier, ...s.summary })),
      validation: slim(gates.AB),
      ...withBar(promoteBar({ cc: abC, events: oosOf(abC).count, split: expAB.split_scores }))
    }
  };
  return { report: assertPriceFree(report), experiments: { A: expA, B: expB, AB: expAB, ...smcExps, ...dExps }, readings };
}

/** Deterministic synthetic input for plumbing (smoke): AMD cycles plus decisions that sometimes fight them. */
export function smokeInput() {
  const m15 = generateSeededAmdSmokeBars(14);
  const groups = (ms) => {
    const g = new Map();
    for (const b of m15) {
      const t = Date.parse(b.open_time), k = t - (t % ms);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(b);
    }
    return [...g.entries()].map(([k, bs]) => ({ open_time: iso(k), close_time: iso(k + ms), open: bs[0].open, high: Math.max(...bs.map((b) => b.high)), low: Math.min(...bs.map((b) => b.low)), close: bs.at(-1).close }));
  };
  const decisions = [];
  m15.forEach((b, i) => {
    if (i < 140 || i % 7) return;
    const side = i % 14 ? "SELL" : "BUY", dir = sideDir(side);
    decisions.push({ bar_close: b.close_time, stance: side, side, entry: b.close, stop: b.close - dir * 3, tp: b.close + dir * 4, agent: "smoke" });
  });
  // Three 5m bars per 15m bar (open -> one extreme -> the other -> close), for the 5m rules' plumbing.
  const m5Raw = m15.flatMap((b) => {
    const t = Date.parse(b.open_time), up = b.close >= b.open, a = up ? b.low : b.high, z = up ? b.high : b.low;
    const pts = [b.open, a, z, b.close];
    return [0, 1, 2].map((k) => ({ open_time: iso(t + k * 300_000), close_time: iso(t + (k + 1) * 300_000), open: pts[k], high: Math.max(pts[k], pts[k + 1]), low: Math.min(pts[k], pts[k + 1]), close: pts[k + 1] }));
  });
  return { m15Raw: m15, h1Raw: groups(3_600_000), h4Raw: groups(4 * 3_600_000), m5Raw, decisions, amdSetups: [] };
}

const fmtStats = (s) => `${s.count} | ${s.count ? (s.win_rate * 100).toFixed(0) + "%" : "-"} | ${s.expectancy_r} | ${s.profit_factor} | ${s.max_dd_r} | ${s.net_r}`;

/** The markdown report: counts, R statistics, times and verdicts only. */
export function renderMarkdown(rep) {
  const L = [];
  const d = rep.data;
  L.push(`# AMD structure replay (${rep.schema})`, "");
  L.push(`Generated ${rep.created_at_utc} from ${rep.data_source}${rep.synthetic ? " (SYNTHETIC: plumbing only)" : ""}. Read-only; no live change.`, "");
  if (rep.smc_profile) L.push(`SMC profile: **${rep.smc_profile.name}** (P/E/D: ${rep.smc_profile.swing_lookback ? `trailing ${rep.smc_profile.swing_lookback}-bar leg` : "swing pivots"} over the newest ${rep.smc_profile.ped_bars} bars, band ${rep.smc_profile.ped_band}; 5m tiers: internal k ${rep.smc_profile.tiers_5m.internal}, swing k ${rep.smc_profile.tiers_5m.swing}). Pre-registered in smc-toolkit-retest-prereg.md.`, "");
  L.push("## Data", "");
  L.push(`- 15m: ${d.m15.bars} closed bars, ${d.m15.from} to ${d.m15.to} (${d.m15.holes} holes outside the market's pauses).`);
  L.push(`- 1H: ${d.h1.bars} bars from ${d.h1.from} (1H ATR); 4H: ${d.h4.bars} bars from ${d.h4.from} (HTF bias).`);
  L.push(`- ${d.readings} point-in-time readings. No lookahead: ${rep.no_lookahead.passed ? "passed" : "FAILED"} (${rep.no_lookahead.checked} checkpoints, ${rep.no_lookahead.mismatches} mismatches).`);
  L.push(`- Engine decisions: ${d.decisions} (${d.non_wait} non-WAIT, ${d.signals} valid plans). Decision window ${d.decision_window.from} to ${d.decision_window.to}; IS/OOS cut ${d.decision_window.cut} (60/40 by time).`);
  L.push(`- Not rebuilt: lens B sweep and GMI absorption (null; the corroboration pillar holds the bias part only). HTF bias rebuilt from 1H/4H bars; it agrees with the recorded strategy direction on ${rep.htf_bias_proxy.agreement_with_recorded_strategy_direction} of ${rep.htf_bias_proxy.n} decision bars.`);
  if (rep.smc?.no_lookahead) L.push(`- No lookahead on the SMC premium/discount reading: ${rep.smc.no_lookahead.passed ? "passed" : "FAILED"} (${rep.smc.no_lookahead.checked} checkpoints, ${rep.smc.no_lookahead.mismatches} mismatches).`);
  L.push(`- Replay vs the AMD reading the engine recorded: state ${rep.recorded_amd_agreement.state}, direction ${rep.recorded_amd_agreement.direction} on ${rep.recorded_amd_agreement.n} bars. The engine has recorded it only since 2026-12-01, so this fidelity check covers 12-01 onward only.`);
  const ag = rep.decisions_against_distribution;
  L.push(`- Engine plans against a DISTRIBUTION reading (any score): ${ag.any_score} (${ag.sell} SELL, ${ag.buy} BUY; ${ag.score_ge_0_6} with score >= 0.6). By day: ${Object.entries(ag.by_day).map(([k, v]) => `${k} ${v}`).join(", ")}.`, "");
  L.push("## Results (net R after the realistic cost model)", "");
  L.push("| Set | n | win | exp R | PF | max DD R | net R |", "|---|---|---|---|---|---|---|");
  L.push(`| Baseline, all | ${fmtStats(rep.baseline.all)} |`, `| Baseline, OOS | ${fmtStats(rep.baseline.oos)} |`);
  L.push(`| A (${rep.rule_a.chosen_on_is}), all | ${fmtStats(rep.rule_a.chosen.all)} |`, `| A, OOS | ${fmtStats(rep.rule_a.chosen.oos)} |`);
  L.push(`| B (${rep.rule_b.chosen_on_is}), all | ${fmtStats(rep.rule_b.chosen.all)} |`, `| B, OOS | ${fmtStats(rep.rule_b.chosen.oos)} |`);
  L.push(`| A+B, all | ${fmtStats(rep.rule_ab.all)} |`, `| A+B, OOS | ${fmtStats(rep.rule_ab.oos)} |`, "");
  L.push("Cost stress (net R at 1x / 1.5x / 2x): " + [["baseline", rep.baseline], ["A", rep.rule_a.chosen], ["B", rep.rule_b.chosen], ["A+B", rep.rule_ab]].map(([k, v]) => `${k} ${v.stress_ladder.map((s) => s.net_r).join(" / ")}`).join("; ") + ".", "");
  L.push("## Rule A: conflict guard", "");
  L.push("| config | blocked | IS | OOS | IS delta net R | OOS delta net R |", "|---|---|---|---|---|---|");
  for (const g of rep.rule_a.grid) L.push(`| ${g.config} | ${g.blocked} | ${g.blocked_is} | ${g.blocked_oos} | ${g.is_delta_net_r} | ${g.oos_delta_net_r} |`);
  L.push("");
  const bd = rep.rule_a.blocked_default, bc = rep.rule_a.blocked_chosen;
  L.push(`Blocked by the default (s0.7/f16): ${bd.decisions} of ${d.non_wait} decisions; outcomes ${JSON.stringify(bd.outcome_counts)}; their closed trades on their own: n ${bd.closed_trades.count}, win ${bd.closed_trades.win_rate}, exp ${bd.closed_trades.expectancy_r} R, net ${bd.closed_trades.net_r} R.`);
  L.push(`Blocked by the chosen (${rep.rule_a.chosen_on_is}): ${bc.decisions}; closed n ${bc.closed_trades.count}, exp ${bc.closed_trades.expectancy_r} R, net ${bc.closed_trades.net_r} R.`, "");
  L.push("## Rule B: early entry", "");
  L.push("| config | signals | in decision window | IS n | IS exp R | OOS n | OOS exp R |", "|---|---|---|---|---|---|---|");
  for (const g of rep.rule_b.grid) L.push(`| ${g.config} | ${g.signals} | ${g.signals_in_decision_window} | ${g.is.count} | ${g.is.expectancy_r} | ${g.oos.count} | ${g.oos.expectancy_r} |`);
  const at = rep.rule_b.at_signal;
  L.push("", `At B's signal bars (n ${at.n}): median score ${at.median_score}, bars since MSS ${at.median_bars_since_mss}, bars since displacement ${at.median_bars_since_displacement}.`);
  L.push("", "Lead time vs the amd_distribution setups (15m bars by which the most recent same-direction structure read earlier):", "");
  L.push("| setup side | setup opened | structure DISTRIBUTION | lead | structure MANIPULATION | lead |", "|---|---|---|---|---|---|");
  for (const l of rep.rule_b.lead_time_vs_amd_distribution) L.push(`| ${l.side} | ${l.setup_opened_at} | ${l.structure_distribution_at ?? "-"} | ${l.lead_bars_vs_distribution ?? "-"} | ${l.structure_manipulation_at ?? "-"} | ${l.lead_bars_vs_manipulation ?? "-"} |`);
  const sm = rep.smc;
  if (sm) {
    const RN = { m15: "15m range", h1: "1H range" };
    const row = (name, c) => `| ${name} | ${fmtStats(c.all)} | ${c.oos.count} | ${c.oos.expectancy_r} | ${c.oos.net_r} |`;
    const head = ["| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |", "|---|---|---|---|---|---|---|---|---|---|"];
    L.push("", "## AMD x SMC premium / discount", "");
    L.push(`Ranges: ${Object.values(sm.ranges).join("; ")}; equilibrium band ${sm.equilibrium_band * 100}% around the middle. Locations are of each plan's entry.`, "");
    L.push("Where the entries sit (agrees = buy in discount / sell in premium):", "");
    L.push("| range | set | agrees | equilibrium | opposes | no range |", "|---|---|---|---|---|---|");
    for (const r of ["m15", "h1"]) for (const [k, v] of [["B entries", sm.location_distribution[r].b_signals], ["engine decisions", sm.location_distribution[r].decisions]]) L.push(`| ${RN[r]} | ${k} | ${v.agrees_n} | ${v.equilibrium_n} | ${v.opposes_n} | ${v.no_range_n} |`);
    L.push("", "### C: B's entry only where the location agrees (each cell's config chosen in-sample from B's grid, then frozen)", "", ...head);
    L.push(row(`B (${rep.rule_b.chosen_on_is}), reference`, { all: rep.rule_b.chosen.all, oos: rep.rule_b.chosen.oos }));
    for (const [k, c] of Object.entries(sm.rule_c)) L.push(row(`C ${k.replace("_", " ")} (${c.config}, ${c.signals} signals)`, c));
    L.push("", "OOS increment over B (expectancy R): " + Object.entries(sm.rule_c).map(([k, c]) => `${k} ${c.oos_increment_vs_b_exp_r}`).join(", ") + ".");
    L.push("", "### A2: A plus a block on a buy in premium with AMD bearish (sell in discount with AMD bullish); L: location only", "");
    L.push("| rule | blocked | blocked OOS | IS delta net R | OOS delta net R | OOS increment vs A | blocked, on their own: n / exp R / net R |", "|---|---|---|---|---|---|---|");
    for (const r of ["m15", "h1"]) {
      const x = sm.rule_a2[r], y = sm.location_only[r];
      L.push(`| A2 ${RN[r]} (${x.config}) | ${x.blocked} | ${x.blocked_oos} | ${x.is_delta_net_r} | ${x.oos_delta_net_r} | ${x.oos_increment_vs_a} | ${x.blocked_returns.closed_trades.count} / ${x.blocked_returns.closed_trades.expectancy_r} / ${x.blocked_returns.closed_trades.net_r} (location + AMD only) |`);
      L.push(`| L ${RN[r]} | ${y.blocked} | ${y.blocked_oos} | ${y.is_delta_net_r} | ${y.oos_delta_net_r} | - | ${y.blocked_returns.closed_trades.count} / ${y.blocked_returns.closed_trades.expectancy_r} / ${y.blocked_returns.closed_trades.net_r} |`);
    }
    L.push("", "The \"blocked, on their own\" figures score each blocked decision by itself, without the one-per-side rule, so they are per-decision sums, not a portfolio: compare them with each other, never with the baseline portfolio's net R (128 trades).");
    L.push("", "L's regime: the decisions L would block (each on its own), by the rebuilt HTF bias and by week.");
    for (const r of ["m15", "h1"]) {
      const g = sm.location_only_regime?.[r];
      if (!g) continue;
      L.push("", `${RN[r]}:`, "", "| split | key | BUY | SELL | n | win | exp R | PF | max DD R | net R |", "|---|---|---|---|---|---|---|---|---|---|");
      for (const [name, grp] of [["HTF bias", g.by_htf_bias], ["HTF vs side", g.by_htf_vs_side], ["week", g.by_week]]) for (const [k, v] of Object.entries(grp)) L.push(`| ${name} | ${k} | ${v.buy_n} | ${v.sell_n} | ${fmtStats(v)} |`);
    }
    L.push("", "### Equilibrium (the 5% band) on its own", "", ...head);
    for (const r of ["m15", "h1"]) { L.push(row(`B entries, ${RN[r]}`, sm.equilibrium[r].b)); L.push(row(`decisions, ${RN[r]}`, sm.equilibrium[r].decisions)); }
    L.push("", "### The engine's decisions by P / EQ / D x AMD direction", "", `Each decision on its own (no one-per-side rule), closed trades only; location of the plan's entry; AMD direction of an active cycle (MANIPULATION or DISTRIBUTION). Per-decision sums, not a portfolio: consecutive decisions often repeat one plan, so n overstates independent events and net R is not comparable with the baseline portfolio.`);
    for (const r of ["m15", "h1"]) {
      const bk = sm.decision_buckets[r];
      L.push("", `${RN[r]}:`, "", "| location / AMD | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |", "|---|---|---|---|---|---|---|---|---|---|---|");
      for (const [k, v] of Object.entries(bk.by_location_and_amd)) L.push(`| ${k.replace("|", " / ")} | ${v.buy_n} | ${v.sell_n} | ${fmtStats(v)} | ${v.oos.count} | ${v.oos.expectancy_r} |`);
      L.push("", "| relative to the side | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |", "|---|---|---|---|---|---|---|---|---|---|---|");
      for (const [k, v] of Object.entries(bk.relative_to_side)) L.push(`| ${k.replace("|", " / ")} | ${v.buy_n} | ${v.sell_n} | ${fmtStats(v)} | ${v.oos.count} | ${v.oos.expectancy_r} |`);
    }
    L.push("", "### HTF bias split (rebuilt bias vs the signal's side)", "", "| set | HTF | signals | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const [k, v] of Object.entries(sm.htf_split)) for (const [tag, c] of Object.entries(v)) L.push(`| ${k} | ${tag} | ${c.signals} | ${fmtStats(c.all)} | ${c.oos.count} | ${c.oos.expectancy_r} | ${c.oos.net_r} |`);
  }
  const statRow = (name, c) => `| ${name} | ${fmtStats(c.all)} | ${c.oos.count} | ${c.oos.expectancy_r} | ${c.oos.net_r} |`;
  const statHead = ["| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |", "|---|---|---|---|---|---|---|---|---|---|"];
  const htfRows = (name, h) => Object.entries(h ?? {}).map(([tag, c]) => statRow(`${name}, HTF ${tag}`, c));
  if (rep.rule_e) {
    const e = rep.rule_e;
    L.push("", "## Rule E: keep a decision only when AMD agrees with its side (location ignored; a guard)", "");
    L.push("Pre-registered grid: the AMD states that count (an active cycle, or DISTRIBUTION only) x a minimum score (0 or 0.55), chosen in-sample on net R, frozen.", "");
    L.push("| config | kept | IS delta net R | OOS delta net R |", "|---|---|---|---|");
    for (const g of e.grid) L.push(`| ${g.config} | ${g.kept} | ${g.is_delta_net_r} | ${g.oos_delta_net_r} |`);
    L.push("", ...statHead, statRow(`E (${e.config})`, e), ...htfRows("E", e.htf_split));
    L.push("", `E blocks ${e.blocked} decisions (${e.blocked_oos} OOS); on their own (per decision, not a portfolio) they returned n ${e.blocked_returns.closed_trades.count}, exp ${e.blocked_returns.closed_trades.expectancy_r} R, net ${e.blocked_returns.closed_trades.net_r} R.`);
  }
  const c5 = rep.confirm_5m;
  if (c5) {
    L.push("", "## Rule D: 5m structure confirmation", "");
    L.push(`5m: ${c5.data.m5_bars} closed bars, ${c5.data.from} to ${c5.data.to} (${c5.data.holes} holes); structure events ${Object.entries(c5.data.events).map(([k, v]) => `${k} ${v}`).join(", ")}. No lookahead on 5m: ${c5.no_lookahead.passed ? "passed" : "FAILED"} (${c5.no_lookahead.checked} prefix checks, ${c5.no_lookahead.mismatches} mismatches). ${c5.note}`, "");
    L.push("Grid (pre-registered): N in {3, 6, 12} 5m bars x the structure tier (internal k=2, swing k=5); chosen in-sample, frozen.", "");
    for (const [name, x] of [["D1: a decision is taken only if the 5m prints a BOS/CHoCH in its direction within N bars; re-opened at the confirmation", c5.d1], ["D2 (15m range): D1 plus the confirmation bar in discount for a buy / premium for a sell", c5.d2.m15], ["D2 (1H range)", c5.d2.h1]]) {
      L.push(`### ${name}`, "", "| config | kept | blocked | IS delta net R | OOS delta net R |", "|---|---|---|---|---|");
      for (const g of x.grid) L.push(`| ${g.config} | ${g.kept} | ${g.blocked} | ${g.is_delta_net_r} | ${g.oos_delta_net_r} |`);
      L.push("", ...statHead, statRow(`chosen (${x.config})`, x), ...htfRows("chosen", x.htf_split));
      L.push("", `Blocked: ${x.blocked} (${x.blocked_oos} OOS); on their own (per decision, not a portfolio): n ${x.blocked_returns.closed_trades.count}, exp ${x.blocked_returns.closed_trades.expectancy_r} R, net ${x.blocked_returns.closed_trades.net_r} R.`, "");
    }
    const rb = c5.d1.robustness;
    if (rb) {
      L.push("**D1 robustness (information beside the bar, not a gate):**", "");
      L.push(`- In-sample: every D1 config lowers net R (the chosen one by ${rb.is_delta_net_r_chosen} R); the config was chosen as the least negative. Out-of-sample the gain rests on ${rb.oos_kept_trades} kept trades.`);
      L.push(`- Filter only (the same confirmed decisions at their original time; NOT tradable, it uses the confirmation that comes after the entry, shown only to separate selection from timing): all ${fmtStats(rb.filter_only.all)}; IS n ${rb.filter_only.is.count} net ${rb.filter_only.is.net_r} R; OOS n ${rb.filter_only.oos.count} net ${rb.filter_only.oos.net_r} R (OOS delta ${rb.filter_only.oos_delta_net_r} R). The selection helps in both halves; the later start of the re-timed D1 is what turns its in-sample delta negative.`);
      L.push(`- Permutation null (${rb.permutation.permutations} seeded random subsets of ${rb.permutation.kept} decisions, one per side): OOS net R median ${rb.permutation.null_median}, 95th percentile ${rb.permutation.null_p95}; D1 ${rb.permutation.observed_oos_net_r} (p ${rb.permutation.p_value}); filter only p ${rb.permutation.p_value_filter_only}.`, "");
    }
    const d3 = c5.d3;
    L.push("### D3: the 5m CHoCH entry (additive; the corrected bar)", "", "| config | signals | IS n | IS exp R | OOS n | OOS exp R |", "|---|---|---|---|---|---|");
    for (const g of d3.grid) L.push(`| ${g.config} | ${g.signals} | ${g.is.count} | ${g.is.expectancy_r} | ${g.oos.count} | ${g.oos.expectancy_r} |`);
    L.push("", ...statHead, statRow(`D3 (${d3.config}), own trades`, d3), ...htfRows("D3", d3.htf_split));
    L.push("", "### D1's kept decisions by P / EQ / D x AMD, relative to the side (each on its own; per-decision sums, not a portfolio)");
    for (const r of ["m15", "h1"]) {
      L.push("", `${r === "m15" ? "15m range" : "1H range"}:`, "", "| location / AMD | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |", "|---|---|---|---|---|---|---|---|---|");
      for (const [k, v] of Object.entries(c5.buckets_d1_kept[r])) L.push(`| ${k.replace("|", " / ")} | ${fmtStats(v)} | ${v.oos.count} | ${v.oos.expectancy_r} |`);
    }
  }
  L.push("", "## Validation and verdicts", "", "The promotion bar, pre-registered by the orchestrator on 2026-12-02 before C and A2 were run (verbatim):", "");
  for (const line of PROMOTE_BAR) L.push(`> ${line}`);
  L.push("");
  const smcRules = rep.smc ? [
    ...Object.entries(rep.smc.rule_a2).map(([r, v]) => [`A2 ${r}`, v]), ...Object.entries(rep.smc.location_only).map(([r, v]) => [`L ${r}`, v]),
    ...Object.entries(rep.smc.rule_c).map(([k, v]) => [`C ${k.replace("_", " ")}`, v])
  ] : [];
  if (rep.rule_e) smcRules.push(["E", rep.rule_e]);
  if (rep.confirm_5m) smcRules.push(["D1", rep.confirm_5m.d1], ["D2 m15", rep.confirm_5m.d2.m15], ["D2 h1", rep.confirm_5m.d2.h1], ["D3", rep.confirm_5m.d3]);
  for (const [k, v] of [["A", rep.rule_a], ["B", rep.rule_b], ["A+B", rep.rule_ab], ...smcRules]) {
    const x = v.validation ?? {};
    const bar = v.bar;
    L.push(`- **${k}: ${v.verdict}**${(v.config ?? v.chosen_on_is) ? ` (${v.config ?? v.chosen_on_is})` : ""}.${bar ? ` Bar: ${bar.failed.length ? "failed " + bar.failed.join(", ") : "all six hold"}. ${bar.conditions.map((c) => `(${c.id}) ${c.pass ? "pass" : "FAIL"}: ${c.value}`).join("; ")}.` : ""}${v.validation ? ` Information: DSR ${x.deflated_sharpe ?? "-"}, validator PBO ${x.pbo ?? "-"}, ADR-0021 validator ${x.validator_verdict ?? x.verdict}.` : ""}`);
  }
  L.push("", "A `promote_candidate` changes nothing by itself: any live wiring is a separate PR behind a mode flag (off / record / on), with the ENGINE hash impact stated, merged only with no open Omega position and the owner's word.");
  return L.join("\n") + "\n";
}

function readDump(file) {
  const t = fs.readFileSync(file, "utf8");
  let j = JSON.parse(t.slice(t.indexOf("{")));
  if (typeof j === "string") j = JSON.parse(j);
  return j;
}
const barsOf = (rows) => rows.map(([o, op, h, l, c, cl]) => ({ open_time: iso(o), close_time: iso(cl), open: op, high: h, low: l, close: c }));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, dflt = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
  const smoke = process.argv.includes("--smoke");
  let input;
  if (smoke) input = { ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke" };
  else {
    const seriesFile = arg("--series"), decisionsFile = arg("--decisions");
    if (!seriesFile || !decisionsFile) {
      console.error("Usage: node scripts/studies/amd/amd-structure-replay.mjs --series <file> --decisions <file> [--out <report.json>] [--md <report.md>] [--experiments <dir>] [--profile v1|toolkit|toolkit_ped] | --smoke");
      process.exit(1);
    }
    const s = readDump(seriesFile), d = readDump(decisionsFile);
    // --until <ISO>: only bars and decisions that closed at or before it (e.g. the feed switch, to check the TV-sourced part alone).
    const until = arg("--until") ? Date.parse(arg("--until")) : Infinity;
    const cut = (bars) => barsOf(bars).filter((b) => Date.parse(b.close_time) <= until);
    input = {
      m15Raw: cut(s.series["15m"].bars), h1Raw: cut(s.series["1h"].bars), h4Raw: cut(s.series["4h"].bars),
      // --m5 <file>: { series: { "5m": { bars } } } (KV market-data:v2:series:OANDA:XAUUSD|5m, GET only), for rule D.
      m5Raw: arg("--m5") ? cut(readDump(arg("--m5")).series["5m"].bars) : null,
      decisions: d.decisions.filter((x) => Date.parse(x.bar_close) <= until), amdSetups: (d.amd_setups ?? []).filter((x) => Date.parse(x.opened_at) <= until),
      synthetic: false, dataSource: `KV 15m/1h/4h series + D1 engine_decisions (read-only)${Number.isFinite(until) ? `, until ${new Date(until).toISOString()}` : ""}`
    };
  }
  const { report, experiments } = await runStructureStudy({ ...input, profile: arg("--profile", "v1"), python: arg("--python", "python3") });
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), text, "utf8"); };
  if (arg("--out")) write(arg("--out"), JSON.stringify(report, null, 2) + "\n");
  if (arg("--md")) write(arg("--md"), renderMarkdown(report));
  if (arg("--experiments")) for (const [k, e] of Object.entries(experiments)) write(path.join(arg("--experiments"), `experiment-${k}.json`), JSON.stringify(assertPriceFree(e, `experiment ${k}`)) + "\n");
  if (!arg("--out") && !arg("--md")) process.stdout.write(renderMarkdown(report));
  console.error(`A ${report.rule_a.verdict}, B ${report.rule_b.verdict}, A+B ${report.rule_ab.verdict}, C m15 zone ${report.smc.rule_c.m15_zone.verdict}, A2 m15 ${report.smc.rule_a2.m15.verdict}, E ${report.rule_e?.verdict}, D1 ${report.confirm_5m?.d1.verdict ?? "-"}, D3 ${report.confirm_5m?.d3.verdict ?? "-"}; no_lookahead=${report.no_lookahead.passed}`);
}
