#!/usr/bin/env node
// PR-RFC1 of xauusd#798: a read-only replay and pruning audit. Offline: it reads saved query results (KV bar series, D1
// engine_decisions and plan_setups), never KV, D1 or the network, and changes nothing live. The bar is pre-registered in
// scripts/studies/rfc1/PREREGISTRATION.md (committed before any analysis ran).
//
// Inputs (saved read-only query results; prices stay on the machine and never reach the report):
//   --series <file>     { series: { "5m": { bars }, "15m": { bars }, "1h": { bars }, "4h": { bars } } }, bars as the KV candles
//                       ({ open_time, close_time, open, high, low, close }): KV market-data:v2:series:OANDA:XAUUSD|<tf>, GET only.
//   --d1 <file>         { decisions, setups } from SELECT ... FROM engine_decisions (decision_json reduced to the fields read
//                       below) and SELECT ... FROM plan_setups (the control arm's result as `control`).
//   --overruled <file>  [{ k, by, wanted, failed, se, ar, cand }] from SELECT decision_key, json_extract(decision_json,
//                       '$.overruled'|'$.strategy_execution'|'$.armed'|'$.selection.candidates') FROM engine_decisions.
//   --smoke             deterministic synthetic input (plumbing only; every verdict is synthetic_input).
//
// Measures (each judged cell against the pre-registered bar; A is descriptive):
//   A  per strategy agent: n, win rate, mean net R, net R (IS / OOS) of its own plans (every decision bar, both sides) and of
//      its plan_setups record; the pairwise correlation of the side votes and of the daily outcomes; and each agent's
//      marginal effect on agentsConsensus (the consensus re-run without it, a differential replay of the quorum, the A6
//      lean veto and the strategy selection), in decisions changed and net R.
//   B  confidence calibration (reliability bins, ECE, Brier) and min_confidence floors 0.40 / 0.50 / 0.55 / 0.60 / 0.65.
//   C  a MANIPULATION_ACTIVE hard block (the AMD replay reads MANIPULATION, not reclaimed), a guard.
//   D  the SMC 5m confirmation (smcConfirm5m, SMC_V1 tiers): on every decision; on continuation agents only; and with the
//      reversal agents confirmed by a wick / EQH-EQL sweep or a CHoCH instead.
//   E  the RFC's horizon-matched quorum weights per mode against the recorded (static) weights, a differential replay.
//   F  order blocks (analyzeSmc, SMC_TOOLKIT, point-in-time) as the plan's entry/stop (F1), target (F2) or both (F3), by OB
//      timeframe and mode-matched; G a minimum net RRR of 2.0 at the chosen target; H modes by timeframe playground (the
//      mode's cadence and timeframe witnesses). F, G and H were pre-registered in the addendum before they ran.
// Costs: DEFAULT_REALISTIC_COST_MODEL (round trip = spread + commission + 2 x slippage, SL-D3) and the 1x / 1.5x / 2x
// ladder; the Signal Ledger's simulateSignal; a 60/40 chronological cut; a 5-fold purged walk-forward (1-day embargo).
// The report holds counts, R statistics, times and verdicts only (assertPriceFree).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateQuantBars, verifyNoLookahead } from "../../../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, stressCostModels } from "../../../src/quant-cost-model.mjs";
import { simulateSignal, FILL_WINDOW_MS } from "../../../src/signal-ledger.mjs";
import { AGENT_IDS, AGENT_RULES, agentsConsensus, DEFAULT_AGENT } from "../../../src/strategy-agents.mjs";
import { WITNESS_WEIGHTS, MODE_THRESHOLDS, quorumOf } from "../../../src/decision-engine.mjs";
import { smcConfirm5m, SMC_CONFIRM_RULE, SMC_CONFIRM_TIER_K } from "../../../src/smc-confirm.mjs";
import { smcBars, structureEvents, equalPools, sweepEvents, analyzeBars, SMC_TOOLKIT } from "../../../src/smc-structure.mjs";
import { AMD_DEFAULTS } from "../../../src/amd-analyzer.mjs";
import { runQuantExperiment, summarizeTradeR, priceFreeTrades, assertPriceFree } from "../../quant-replay-cli.mjs";
import { foldBounds, walkForwardSplit, gateExperiment } from "../../smc-structure-study.mjs";
import { evaluateSignals, completeSplits, pboOf, STUDY_SMC } from "../amd/amd-structure-replay.mjs";
import { replayAmdStructure, htfBiasLookup, generateSeededAmdSmokeBars } from "../amd/amd-replay.mjs";

export const RFC1_STUDY = "cryptophys.rfc1-replay.v1";
const M5_MS = 300_000, M15_MS = 900_000, DAY_MS = 86_400_000;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (finite(x) ? Math.round(x * 1e4) / 1e4 : null);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const iso = (ms) => new Date(ms).toISOString();
const sideDir = (s) => (s === "BUY" ? 1 : s === "SELL" ? -1 : 0);
const sideKey = (dir) => (dir > 0 ? "long" : "short");

export const RFC1_RULES = Object.freeze({
  isRatio: 0.6,
  folds: 5,
  embargoMs: DAY_MS,
  minOosEvents: 20,
  floors: Object.freeze([0.4, 0.5, 0.55, 0.6, 0.65]),
  smcGrid: Object.freeze({ n: Object.freeze([3, 6]), tier: Object.freeze(["internal", "swing"]) }),
  sweepLookbackMs: 3 * M15_MS,
  quorumNowLagMs: 90_000,
  setupJoin: Object.freeze({ gapMs: 30 * 60_000, atr: 0.05 }),
  lots: 0.1
});

/** The pre-registered bar (scripts/studies/rfc1/PREREGISTRATION.md, verbatim in substance). */
export const PROMOTE_BAR = Object.freeze([
  "1. Guards: OOS net R > the baseline's OOS net R. Additive rules: (baseline U rule, one open per side) OOS net R > the baseline's, and the rule's own OOS expectancy > 0.",
  "2. It still holds at 1.5x cost (OOS net R > 0 and above the baseline at 1.5x).",
  "3. A positive delta against the baseline in at least 3 of 5 purged walk-forward folds (1-day embargo).",
  "4. PBO <= 0.5 over the grid tried (a rule with no grid has no PBO: the condition fails).",
  "5. At least 20 OOS events (blocked decisions for a guard, the rule's own trades for an additive rule).",
  "6. The no-lookahead check passes.",
  "Otherwise hold (the failed conditions named), or insufficient_n under 20 OOS events. 60/40 chronological cut; DEFAULT_REALISTIC_COST_MODEL with the 1x/1.5x/2x ladder; DSR and the bootstrap CI are information, not gates."
]);

// ---------------------------------------------------------------- agent classes (D and the report)
/** Continuation agents (D: they need the 5m BOS/CHoCH confirmation). The pattern families by their PATTERN_FAMILIES style. */
export const CONTINUATION_AGENTS = Object.freeze(["zone_pullback", "breakout_retest", "orb_breakout", "trend_confirmation", "pattern_pole", "pattern_legs", "pattern_lines", "pattern_inside", "pattern_event"]);
/** Reversal / mean-reversion agents (exempt in D-cont; sweep or CHoCH in D-rev); the reversal pattern families with them. */
export const REVERSAL_AGENTS = Object.freeze(["sweep_reversal", "range_fade", "amd_distribution", "amd_distribution_15r", "harmonic_prz", "pattern_peaks", "pattern_bars", "pattern_curve", "pattern_gaps"]);
export const agentClass = (id) => (REVERSAL_AGENTS.includes(id) ? "reversal" : "continuation");

// ---------------------------------------------------------------- decisions
/** Pure: the saved decision extract as rows (a decision's own trade, its witnesses, guards, plans and overrule). */
export function decisionRows(decisions = [], overruled = []) {
  const ov = new Map((overruled ?? []).map((o) => [o.k, o]));
  return decisions.map((d) => {
    const t = d.trade ?? null, o = ov.get(d.decision_key) ?? null;
    return {
      key: d.decision_key, close_ms: Date.parse(d.bar_close), stance: d.stance, conf: d.confidence, source: d.source,
      mode: d.trading_mode ?? null, side: t?.side ?? null, entry: t?.entry, stop: t?.stop,
      tp: finite(t?.tp) ? t.tp : t?.tp1, target_rule: t?.target ?? "tp1",
      agent: t?.strategy ?? d.selection?.agent ?? DEFAULT_AGENT,
      plans: d.plans ?? {}, witnesses: d.witnesses ?? [], quorum: d.quorum ?? null, rules: d.rules ?? null,
      guards: { long: d.guard_long ?? null, short: d.guard_short ?? null }, amd: d.amd ?? null, atr_h1: d.atr_h1 ?? null,
      weights_source: d.ww_source ?? null, model: d.model ?? null,
      overruled: o ? { by: o.by, wanted: o.wanted, failed: o.failed } : null, strategy_execution: o?.se === 1, candidates: o?.cand ?? null
    };
  }).filter((r) => finite(r.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
}

/** Pure: a ledger signal from a side and a plan (null when the plan is disordered). */
export function signalOf({ side, entry, stop, tp, opened_ms, key = null, agent = null, conf = null, model = null, kind = "decision", fillWindowMs = FILL_WINDOW_MS }) {
  const dir = sideDir(side);
  if (!dir || ![entry, stop, tp, opened_ms].every(finite)) return null;
  if (dir * (entry - stop) <= 0 || dir * (tp - entry) <= 0) return null;
  return { kind, side, entry, stop, tp1: tp, opened_ms, fillWindowMs, key, agent, conf, model };
}

/** Pure: the engine's non-WAIT decisions with a valid plan, as ledger signals. */
export function baselineSignals(rows) {
  return rows.filter((r) => r.stance !== "WAIT" && r.side === r.stance)
    .map((r) => signalOf({ side: r.side, entry: r.entry, stop: r.stop, tp: r.tp, opened_ms: r.close_ms, key: r.key, agent: r.agent, conf: r.conf, model: r.model }))
    .filter(Boolean);
}

// ---------------------------------------------------------------- calibration (B)
export const CONF_BINS = Object.freeze([0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 1.0001]);
/** Pure: reliability bins, ECE and Brier of (confidence, win) pairs. Confidences below the first edge go to the first bin. */
export function calibration(pairs, edges = CONF_BINS) {
  const ok = pairs.filter((p) => finite(p.conf) && typeof p.win === "boolean");
  const bins = [];
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const lo = edges[i], hi = edges[i + 1];
    const xs = ok.filter((p) => (i === 0 ? p.conf < hi : p.conf >= lo && p.conf < hi));
    bins.push({ lo, hi: Math.min(hi, 1), n: xs.length, mean_conf: xs.length ? r4(mean(xs.map((p) => p.conf))) : null, win_rate: xs.length ? r4(xs.filter((p) => p.win).length / xs.length) : null });
  }
  const n = ok.length;
  const ece = n ? bins.reduce((s, b) => s + (b.n ? (b.n / n) * Math.abs(b.win_rate - b.mean_conf) : 0), 0) : null;
  const brier = n ? mean(ok.map((p) => (p.conf - (p.win ? 1 : 0)) ** 2)) : null;
  return { n, bins, ece: r4(ece), brier: r4(brier), mean_conf: r4(mean(ok.map((p) => p.conf))), win_rate: n ? r4(ok.filter((p) => p.win).length / n) : null };
}

// ---------------------------------------------------------------- quorum (A and E)
/** The RFC's horizon buckets: the low-TF core (M5/M15, auction, microstructure, strategy agents), H1, and H4 + D1 + macro. */
export const HORIZON_GROUPS = Object.freeze({
  core: Object.freeze(["M15", "STRATEGY", "STRATEGY_AGENTS", "KEY_LEVELS", "REGIME", "SESSION", "POSITIONING", "LIQUIDITY"]),
  h1: Object.freeze(["H1"]),
  htf: Object.freeze(["D1", "H4", "TREND_TF", "NEWS", "MACRO", "MACRO_DRIVERS", "CALENDAR"])
});
/** The RFC section 4 targets (scalp 65/20/15, intraday and range 60/25/15, swing 42.5 core with H1 / 57.5 HTF). */
export const HORIZON_TARGETS = Object.freeze({
  scalp: Object.freeze({ core: 0.65, h1: 0.2, htf: 0.15 }),
  intraday: Object.freeze({ core: 0.6, h1: 0.25, htf: 0.15 }),
  range: Object.freeze({ core: 0.6, h1: 0.25, htf: 0.15 }),
  swing: Object.freeze({ core: 0.425, h1: 0, htf: 0.575, h1_in_core: true })
});
const groupOf = (key, t) => (HORIZON_GROUPS.h1.includes(key) ? (t.h1_in_core ? "core" : "h1") : HORIZON_GROUPS.htf.includes(key) ? "htf" : "core");

/** Pure: the horizon-matched weight of each card key: each bucket scaled to its target, its members keeping their proportions. */
export function horizonWeights(cards, mode) {
  const t = HORIZON_TARGETS[mode] ?? HORIZON_TARGETS.intraday;
  const sums = { core: 0, h1: 0, htf: 0 };
  for (const c of cards) if (finite(c.weight)) sums[groupOf(c.key, t)] += c.weight;
  const out = {};
  for (const c of cards) {
    if (!finite(c.weight)) continue;
    const g = groupOf(c.key, t);
    out[c.key] = sums[g] > 0 ? (t[g] * c.weight) / sums[g] : 0;
  }
  return out;
}

/** Pure: the quorum of a decision's recorded witness cards, optionally with other weights and another STRATEGY_AGENTS lean. */
export function requorum(witnesses, nowMs, { weights = null, agentsLean } = {}) {
  const cards = (witnesses ?? []).map((w) => ({ ...w, weight: weights && finite(weights[w.key]) ? weights[w.key] : w.weight }));
  if (agentsLean !== undefined) {
    const c = cards.find((x) => x.key === "STRATEGY_AGENTS");
    if (c) { c.lean = agentsLean; c.available = finite(agentsLean); c.stale = false; }
  }
  return quorumOf(cards, { now: nowMs });
}

/** Pure: guardrail A3 (quorum) on a side, with the decision's own mode thresholds. */
export function quorumPasses(q, dir, rules) {
  if (!q || !dir) return false;
  const qm = finite(rules?.quorum_min) ? rules.quorum_min : 0.5, lean = finite(rules?.lean) ? rules.lean : 0.15;
  const share = dir > 0 ? q.long_share : q.short_share, opp = dir > 0 ? q.short_share : q.long_share;
  return share > qm || (dir * (q.score ?? 0) >= lean && share > opp);
}

const otherChecksPass = (guard) => Boolean(guard && (guard.checks ?? []).filter((c) => c.id !== "quorum").every((c) => c.pass));

// ---------------------------------------------------------------- consensus (A)
/** Pure: agent records point-in-time (the plan learner's live control-arm R, resolved at or before `t`). */
export function recordsAt(setups, t) {
  const by = {};
  for (const s of setups) {
    if (s.source !== "live" || !finite(s.resolved_ms) || s.resolved_ms > t || !finite(s.control_r)) continue;
    const a = (by[s.agent] ??= { n: 0, r: 0 });
    a.n += 1; a.r += s.control_r;
  }
  return Object.entries(by).map(([agent, a]) => ({ agent, setups: a.n, mean_r: a.r / a.n }));
}

/** Pure: agentsConsensus over a decision's recorded plans (both sides), optionally without one agent. */
export function consensusOf(plans, { exclude = null, records = null } = {}) {
  const wrap = (side) => Object.fromEntries(Object.entries(plans?.[side] ?? {}).filter(([id]) => id !== exclude).map(([id, p]) => [id, { status: p.status, plan: p }]));
  return agentsConsensus({ long: wrap("long"), short: wrap("short") }, { records });
}

// ---------------------------------------------------------------- own-plan setups (A)
/**
 * Pure: each agent's own setups from the decisions' recorded plans, both sides, every bar: a run of bars where the agent
 * plans the same side with the same stop and first target (within 0.05 x the 1H ATR, gaps of at most 30 minutes) is one
 * setup, opened at its first bar; its fill window runs while the plan is repeated (at least 15 minutes, at most 8 hours).
 */
export function ownPlanSetups(rows, { gapMs = RFC1_RULES.setupJoin.gapMs, tol = RFC1_RULES.setupJoin.atr } = {}) {
  const open = new Map(), out = [];
  const close = (k) => { const s = open.get(k); if (s) { out.push(s); open.delete(k); } };
  for (const r of rows) {
    for (const side of ["long", "short"]) {
      for (const [id, p] of Object.entries(r.plans?.[side] ?? {})) {
        if (![p.entry, p.stop, p.tp1].every(finite)) continue;
        const k = `${id}|${side}`, s = open.get(k), atr = finite(r.atr_h1) ? r.atr_h1 : null;
        const same = s && r.close_ms - s.last_ms <= gapMs && atr != null && Math.abs(s.stop - p.stop) <= tol * atr && Math.abs(s.tp1 - p.tp1) <= tol * atr;
        if (same) { s.last_ms = r.close_ms; s.bars += 1; continue; }
        close(k);
        open.set(k, { agent: id, side: side === "long" ? "BUY" : "SELL", status: p.status, entry: p.entry, stop: p.stop, tp1: p.tp1, opened_ms: r.close_ms, last_ms: r.close_ms, bars: 1, pattern: p.pattern ?? null });
      }
    }
    for (const [k, s] of [...open]) if (r.close_ms - s.last_ms > gapMs) close(k);
  }
  for (const k of [...open.keys()]) close(k);
  return out.sort((a, b) => a.opened_ms - b.opened_ms);
}
export const setupFillWindow = (s) => Math.min(FILL_WINDOW_MS, Math.max(M15_MS, s.last_ms + M15_MS - s.opened_ms));

/** Pure: Pearson's r of two equal-length series (null when either is constant or too short). */
export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = mean(xs.slice(0, n)), my = mean(ys.slice(0, n));
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i += 1) { const a = xs[i] - mx, b = ys[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
  return sxx > 0 && syy > 0 ? r4(sxy / Math.sqrt(sxx * syy)) : null;
}

// ---------------------------------------------------------------- SMC confirmations (D)
/**
 * Pure: the reversal confirmation on the 5m chart: a sweep in the side's direction (a wick sweep of a swing pivot or an
 * EQH/EQL pool, sweepEvents with the SMC_V1 profile) whose bar closes in (closeMs - lookback, closeMs + n bars], or a
 * CHoCH / CHoCH+ in the side's direction whose break bar closes in (closeMs, closeMs + n bars]. Bars closed by the
 * window's end only. Same statuses as smcConfirm5m; `at_ms` is when the decision may act (never before closeMs).
 */
export function reversalConfirm5m(candles5, { closeMs, side, n = SMC_CONFIRM_RULE.n, tier = SMC_CONFIRM_RULE.tier, lookbackMs = RFC1_RULES.sweepLookbackMs, now = Infinity } = {}) {
  const dir = sideDir(side);
  const base = { status: "unread", kind: null, at_ms: null };
  if (!dir || !finite(closeMs)) return base;
  const windowEnd = closeMs + n * M5_MS;
  const b = smcBars(candles5, { now: Math.min(now, windowEnd), maxBars: SMC_CONFIRM_RULE.maxBars });
  if (b.length < SMC_CONFIRM_RULE.minBars) return base;
  const opts = { ...STUDY_SMC, internalK: SMC_CONFIRM_TIER_K.internal, swingK: SMC_CONFIRM_TIER_K.swing };
  const k = SMC_CONFIRM_TIER_K[tier] ?? SMC_CONFIRM_TIER_K.internal;
  const choch = structureEvents(b, { k, tier }).events.find((e) => e.direction === dir && e.kind !== "BOS" && e.break_time > closeMs && e.break_time <= windowEnd);
  const sweep = sweepEvents(b, equalPools(b, opts), opts).find((s) => s.direction === dir && s.time > closeMs - lookbackMs && s.time <= windowEnd);
  const hits = [choch && { kind: choch.kind, t: choch.break_time }, sweep && { kind: `sweep_${sweep.target_kind}`, t: sweep.time }].filter(Boolean).sort((x, y) => x.t - y.t);
  if (hits.length) return { status: "confirmed", kind: hits[0].kind, at_ms: Math.max(closeMs, hits[0].t) };
  if (b.at(-1).t >= windowEnd) return { ...base, status: "missing" };
  return base;
}

/** Pure: the D1 confirmation (smcConfirm5m) of a decision under a grid config, read as of the window's end. */
export function bosConfirm5m(candles5, { closeMs, side, n, tier }) {
  const rule = { ...SMC_CONFIRM_RULE, n, tier };
  const c = smcConfirm5m(candles5, { closeMs, side, now: closeMs + n * rule.barMs, rule });
  return { status: c.status, kind: c.kind, at_ms: c.status === "confirmed" ? Math.max(closeMs, c.at_ms) : null };
}

// ---------------------------------------------------------------- the bar
/** Pure: the verdict from the six conditions (synthetic input is never judged). */
export function verdictOf({ conditions, events, synthetic = false, minEvents = RFC1_RULES.minOosEvents }) {
  const failed = conditions.filter((c) => !c.pass).map((c) => c.id);
  return { verdict: synthetic ? "synthetic_input" : events < minEvents ? "insufficient_n" : failed.length ? "hold" : "promote_candidate", failed };
}

// ---------------------------------------------------------------- the study
export async function runRfc1Study({ series, d1, overruled = [], synthetic = false, dataSource = "saved_query_results", python = "python3", runValidator = true }) {
  const lastClose = (bars) => Math.max(...bars.map((b) => Date.parse(b.close_time)));
  const asOfMs = lastClose(series["15m"].bars) + 120_000;
  const v15 = validateQuantBars(series["15m"].bars, { timeframe: "M15", asOfMs });
  const m15 = v15.bars;
  const h1 = validateQuantBars(series["1h"].bars, { timeframe: "H1", asOfMs }).bars;
  const h4 = validateQuantBars(series["4h"].bars, { timeframe: "H4", asOfMs }).bars;
  const c5 = series["5m"]?.bars ?? [];
  const nowMs = Date.parse(m15.at(-1).close_time);

  const rows = decisionRows(d1.decisions, overruled);
  const setupsRec = (d1.setups ?? []).map((s) => {
    let c = null; try { c = s.control ? JSON.parse(s.control) : null; } catch { c = null; }
    return { ...s, opened_ms: Date.parse(s.opened_at), last_ms: Date.parse(s.last_seen_at), resolved_ms: s.resolved_at ? Date.parse(s.resolved_at) : null, control_r: finite(c?.r) ? c.r : null, control_s: c?.s ?? null };
  });
  const signals = baselineSignals(rows);
  const rowByKey = new Map(rows.map((r) => [r.key, r]));
  const winFrom = signals.length ? signals[0].opened_ms : Date.parse(m15[0].close_time);
  const winTo = nowMs + 1;
  const cutMs = winFrom + Math.floor((winTo - winFrom) * RFC1_RULES.isRatio);
  const inWin = (ms) => ms >= winFrom && ms < winTo;
  const stress15 = stressCostModels(DEFAULT_REALISTIC_COST_MODEL, [1.5])[0];

  // ---- portfolio machinery (one open signal per side, as the ledger keeps)
  const costed = async (trades, id) => {
    const exp = await runQuantExperiment({ bars: m15, trades, timeframe: "M15", asOfMs, strategyId: id, costModel: DEFAULT_REALISTIC_COST_MODEL, stressMultipliers: [1, 1.5, 2] });
    return { exp, raw: trades, evaluated: exp.trades.map((t, i) => ({ ...t, signal_ms: trades[i].signal_ms, key: trades[i].sig?.key ?? null })) };
  };
  const portfolio = async (sigs, id, { dedupe = true } = {}) => { const ev = evaluateSignals(sigs, m15, nowMs, { dedupe }); return { ev, cc: await costed(ev.trades, id) }; };
  const stats = (ev) => summarizeTradeR(ev);
  const within = (ev, a, b) => ev.filter((t) => t.signal_ms >= a && t.signal_ms < b);
  const isTrades = (ev) => ev.filter((t) => t.signal_ms >= winFrom && t.signal_ms < cutMs && t.close_ms <= cutMs);
  const netOf = (ev) => ev.reduce((s, t) => s + t.net_r, 0);
  const cell = (cc) => ({ all: stats(cc.evaluated), is: stats(isTrades(cc.evaluated)), oos: stats(within(cc.evaluated, cutMs, winTo)) });
  const ladder = (cc) => cc.exp.stress_ladder.map((s) => ({ x: s.stress_multiplier, ...s.summary }));
  const oosNet15 = (cc) => cc.raw.filter((t) => t.signal_ms >= cutMs && t.signal_ms < winTo).reduce((a, t) => a + applyExecutionCosts(t, stress15).net_r, 0);

  const base = await portfolio(signals, "baseline_engine_decisions");
  const baseOosNet = netOf(within(base.cc.evaluated, cutMs, winTo)), baseIsNet = netOf(isTrades(base.cc.evaluated)), baseOos15 = oosNet15(base.cc);
  const winBars = m15.filter((b) => inWin(Date.parse(b.close_time))).map((b) => ({ t: Date.parse(b.close_time) }));
  const bounds = foldBounds(winBars, RFC1_RULES.folds);
  const foldNet = (cc, f) => { const a = bounds.starts[f], b = f + 1 < bounds.starts.length ? bounds.starts[f + 1] : bounds.end; return netOf(within(cc.evaluated, a, b)); };
  const splitScores = (runs) => {
    const isRows = [], oosRows = [];
    for (let f = 1; f < RFC1_RULES.folds; f += 1) {
      const isRow = [], oosRow = [];
      for (const run of runs) {
        const s = walkForwardSplit(run.cc.evaluated.map((t) => ({ ...t, open_ms: t.signal_ms })), bounds, f, RFC1_RULES.embargoMs);
        isRow.push(s.is.length ? r4(mean(s.is.map((t) => t.net_r))) : null);
        oosRow.push(s.oos.length ? r4(mean(s.oos.map((t) => t.net_r))) : null);
      }
      isRows.push(isRow); oosRows.push(oosRow);
    }
    return completeSplits({ is_scores_per_split: isRows, oos_scores_per_split: oosRows });
  };
  const splitOf = (t) => (t.signal_ms < winFrom ? null : t.signal_ms >= cutMs ? "oos" : t.close_ms <= cutMs ? "is" : null);
  const experiments = {}, gates = {};
  const gate = (id, cc, split, nTrials) => {
    const kept = cc.evaluated.filter((t) => splitOf(t));
    const exp = {
      schema: "cryptophys.quant-experiment.v1",
      meta: { study: RFC1_STUDY, rule: id, input: synthetic ? "synthetic" : "real", synthetic, folds: RFC1_RULES.folds, embargo_ms: RFC1_RULES.embargoMs, purged_trades: cc.evaluated.length - kept.length },
      n_trials: nTrials, trades: priceFreeTrades(kept, splitOf), stress_ladder: cc.exp.stress_ladder,
      ...(split ? { split_scores: split } : {}),
      parameter_sensitivity: { base_expectancy: r4(mean(cc.evaluated.map((t) => t.net_r))), perturbed_expectancies: [] }
    };
    experiments[id] = exp;
    const g = runValidator ? gateExperiment(exp, { python }) : { verdict: synthetic ? "synthetic_input" : "not_run", validator: null };
    gates[id] = g;
    return { validator_verdict: g.validator?.verdict ?? g.verdict, deflated_sharpe: g.validator?.deflated_sharpe ?? null, validator_pbo: g.validator?.pbo ?? null, reasons: g.validator?.reasons ?? [] };
  };
  /** The bar on a rule's portfolio `cc` (guards: events = blocked OOS decisions). */
  const promoteBar = ({ cc, events, split, lookahead }) => {
    const oos = stats(within(cc.evaluated, cutMs, winTo)), oosNet = netOf(within(cc.evaluated, cutMs, winTo)), net15 = oosNet15(cc);
    const foldDeltas = bounds.starts.map((_, f) => r4(foldNet(cc, f) - foldNet(base.cc, f)));
    const pbo = split ? pboOf(split) : null;
    const conditions = [
      { id: 1, pass: oosNet > baseOosNet, value: `OOS net ${r4(oosNet)} vs baseline ${r4(baseOosNet)} (OOS exp ${oos.expectancy_r})` },
      { id: 2, pass: net15 > 0 && net15 > baseOos15, value: `OOS net at 1.5x ${r4(net15)} vs baseline ${r4(baseOos15)}` },
      { id: 3, pass: foldDeltas.filter((d) => d > 0).length >= 3, value: `fold deltas ${foldDeltas.join(", ")}` },
      { id: 4, pass: pbo != null && pbo <= 0.5, value: pbo == null ? (split ? `PBO n/a (${split.splits_dropped} of ${split.splits_total} splits dropped)` : "PBO n/a (no grid)") : `PBO ${pbo} (${split.splits_total - split.splits_dropped} of ${split.splits_total} splits)` },
      { id: 5, pass: events >= RFC1_RULES.minOosEvents, value: `${events} OOS events` },
      { id: 6, pass: lookahead.passed, value: lookahead.note }
    ];
    return { ...verdictOf({ conditions, events, synthetic }), conditions };
  };
  /** One guard: the decisions it blocks (a Set of signals) and, optionally, replacements (signal -> new signal). */
  const guardCell = async (id, blocked, { replace = null, extra = [] } = {}) => {
    const kept = signals.filter((s) => !blocked.has(s)).map((s) => replace?.get(s) ?? s);
    const p = await portfolio([...kept, ...extra], id);
    return { p, blocked_n: blocked.size, blocked_oos: [...blocked].filter((s) => s.opened_ms >= cutMs).length };
  };
  const blockedReturns = async (blocked) => {
    const p = await portfolio([...blocked], "blocked", { dedupe: false });
    return { decisions: blocked.size ?? blocked.length, closed_trades: stats(p.cc.evaluated) };
  };
  const delta = (cc) => ({ is_delta_net_r: r4(netOf(isTrades(cc.evaluated)) - baseIsNet), oos_delta_net_r: r4(netOf(within(cc.evaluated, cutMs, winTo)) - baseOosNet) });

  // ---- B. confidence calibration and floors
  const solo = await portfolio(signals, "decisions_solo", { dedupe: false });
  const soloRows = solo.cc.evaluated.map((t, i) => ({ t, s: solo.ev.trades[i].sig }));
  const pairs = soloRows.map(({ t, s }) => ({ conf: s.conf, win: t.net_r > 0, oos: s.opened_ms >= cutMs, model: s.model }));
  // The council model of each decision (the record's `model`), labelled by first use, never named in the report.
  const modelLabels = new Map();
  for (const r of rows) if (r.model && r.stance !== "WAIT" && !modelLabels.has(r.model)) modelLabels.set(r.model, `council_model_${modelLabels.size + 1}`);
  const byModel = {};
  for (const [name, label] of modelLabels) {
    const sel = rows.filter((r) => r.model === name && r.stance !== "WAIT");
    const confs = sel.map((r) => r.conf).filter(finite);
    byModel[label] = { decisions_non_wait: sel.length, first: iso(sel[0].close_ms), last: iso(sel.at(-1).close_ms), mean_confidence: r4(mean(confs)), below_0_55: confs.filter((c) => c < 0.55).length, calibration: calibration(pairs.filter((p) => p.model === name)) };
  }
  const floorRuns = [];
  for (const f of RFC1_RULES.floors) {
    const blocked = new Set(signals.filter((s) => finite(s.conf) && s.conf < f));
    const g = await guardCell(`min_conf_${f}`, blocked);
    floorRuns.push({ f, ...g, cc: g.p.cc });
  }
  const floorSplit = splitScores(floorRuns);
  const noLookRecorded = { passed: true, note: "recorded at decision time (the council's confidence / the witness cards), no bar after the close is read" };
  const floors = [];
  for (const r of floorRuns) {
    const kept = signals.filter((s) => !(finite(s.conf) && s.conf < r.f));
    floors.push({
      min_confidence: r.f, decisions_kept: kept.length, decisions_kept_oos: kept.filter((s) => s.opened_ms >= cutMs).length,
      blocked: r.blocked_n, blocked_oos: r.blocked_oos, ...cell(r.cc), ...delta(r.cc), stress_ladder: ladder(r.cc),
      ...(r.f === 0.4 ? { note: "the live floor (decision.min_confidence = 0.40 on every recorded decision): the baseline" } : {
        blocked_returns: await blockedReturns(signals.filter((s) => finite(s.conf) && s.conf < r.f)),
        validation: gate(`B_min_conf_${r.f}`, r.cc, floorSplit, RFC1_RULES.floors.length),
        bar: promoteBar({ cc: r.cc, events: r.blocked_oos, split: floorSplit, lookahead: noLookRecorded })
      })
    });
  }
  const confDist = {};
  for (const s of signals) { const k = finite(s.conf) ? s.conf.toFixed(2) : "none"; confDist[k] = (confDist[k] ?? 0) + 1; }

  // ---- C. MANIPULATION_ACTIVE hard block
  const biasAt = htfBiasLookup(h1, h4);
  const readings = replayAmdStructure(m15, h1, { biasAt });
  const byClose = new Map(readings.map((r) => [r.close_ms, r]));
  const lookSample = m15.slice(Math.max(0, m15.length - 400));
  const checkpoints = [];
  for (let i = AMD_DEFAULTS.minBars + 120; i < lookSample.length; i += 25) checkpoints.push(i);
  const amdSeries = (prefix) => {
    const rs = replayAmdStructure(prefix, h1.filter((b) => Date.parse(b.close_time) <= Date.parse(prefix.at(-1).close_time)), { biasAt, fromIdx: Math.max(0, prefix.length - 400) });
    const map = new Map(rs.map((r) => [r.bar_idx, `${r.state}|${r.direction}|${r.reclaimed}`]));
    return prefix.map((_, i) => map.get(i) ?? null);
  };
  const amdLook = verifyNoLookahead(lookSample, amdSeries, { warmup: AMD_DEFAULTS.minBars, checkpoints });
  const manipActive = (r) => Boolean(r && r.state === "MANIPULATION" && !r.reclaimed);
  const cBlocked = new Set(signals.filter((s) => manipActive(byClose.get(s.opened_ms))));
  const cG = await guardCell("C_manipulation_active", cBlocked);
  const recordedAmd = rows.filter((r) => r.amd?.state && byClose.has(r.close_ms));
  const amdAgree = recordedAmd.filter((r) => byClose.get(r.close_ms).state === r.amd.state).length;
  const amdReclaimAgree = recordedAmd.filter((r) => r.amd.state === "MANIPULATION").filter((r) => byClose.get(r.close_ms).state === "MANIPULATION" && byClose.get(r.close_ms).reclaimed === Boolean(r.amd.reclaimed)).length;
  const cWithAgainst = (want) => [...cBlocked].filter((s) => (byClose.get(s.opened_ms).direction === sideDir(s.side)) === want);
  const ruleC = {
    rule: "block every decision while the AMD replay reads MANIPULATION with the sweep not reclaimed (either direction)",
    blocked: cG.blocked_n, blocked_oos: cG.blocked_oos, ...cell(cG.p.cc), ...delta(cG.p.cc), stress_ladder: ladder(cG.p.cc),
    blocked_returns: await blockedReturns(cBlocked),
    blocked_with_manipulation_direction: await blockedReturns(new Set(cWithAgainst(true))),
    blocked_against_manipulation_direction: await blockedReturns(new Set(cWithAgainst(false))),
    replay_fidelity: { recorded_bars: recordedAmd.length, state_agreement: recordedAmd.length ? r4(amdAgree / recordedAmd.length) : null, manipulation_reclaimed_agreement: amdReclaimAgree, manipulation_recorded: recordedAmd.filter((r) => r.amd.state === "MANIPULATION").length },
    no_lookahead: { passed: amdLook.passed, checked: amdLook.checked, mismatches: amdLook.mismatches.length },
    validation: gate("C_manipulation_active", cG.p.cc, null, 1),
    bar: promoteBar({ cc: cG.p.cc, events: cG.blocked_oos, split: null, lookahead: { passed: amdLook.passed, note: `AMD replay prefix check ${amdLook.passed ? "passed" : "FAILED"} (${amdLook.checked} checkpoints)` } })
  };

  // ---- D. SMC 5m confirmation
  const dConfigs = RFC1_RULES.smcGrid.n.flatMap((n) => RFC1_RULES.smcGrid.tier.map((tier) => ({ n, tier })));
  const dKey = (c) => `n${c.n}/${c.tier}`;
  const pinnedKey = dKey({ n: SMC_CONFIRM_RULE.n, tier: SMC_CONFIRM_RULE.tier });
  const confirmCache = new Map();
  const confirmOf = (s, c, kind) => {
    const k = `${kind}|${dKey(c)}|${s.opened_ms}|${s.side}`;
    if (!confirmCache.has(k)) confirmCache.set(k, kind === "rev" ? reversalConfirm5m(c5, { closeMs: s.opened_ms, side: s.side, n: c.n, tier: c.tier }) : bosConfirm5m(c5, { closeMs: s.opened_ms, side: s.side, n: c.n, tier: c.tier }));
    return confirmCache.get(k);
  };
  // A confirmed decision acts from the confirmation (never before its close); missing blocks; unread passes (no evidence).
  const variantRun = async (variant, c) => {
    const blocked = new Set(), replace = new Map(), status = {};
    for (const s of signals) {
      const cls = agentClass(s.agent);
      let need = variant === "all" ? "bos" : variant === "cont" ? (cls === "reversal" ? null : "bos") : (cls === "reversal" ? "rev" : "bos");
      if (!need) { status.exempt = (status.exempt ?? 0) + 1; continue; }
      const r = confirmOf(s, c, need);
      const sk = `${need}_${r.status}`;
      status[sk] = (status[sk] ?? 0) + 1;
      if (r.status === "missing") blocked.add(s);
      else if (r.status === "confirmed" && r.at_ms > s.opened_ms) replace.set(s, { ...s, opened_ms: r.at_ms, fillWindowMs: Math.max(M15_MS, s.fillWindowMs - (r.at_ms - s.opened_ms)) });
    }
    const g = await guardCell(`D_${variant}_${dKey(c)}`, blocked, { replace });
    return { c, status, delayed: replace.size, ...g, cc: g.p.cc };
  };
  // No lookahead: each confirmation read on the 5m bars cut at the window's end equals the full-series read.
  const dLook = (() => {
    let checked = 0, mismatches = 0;
    const sample = signals.filter((_, i) => i % 5 === 0);
    for (const s of sample) for (const c of dConfigs) {
      const end = s.opened_ms + c.n * M5_MS, cut = c5.filter((b) => Date.parse(b.close_time) <= end);
      const a = bosConfirm5m(c5, { closeMs: s.opened_ms, side: s.side, ...c }), b = bosConfirm5m(cut, { closeMs: s.opened_ms, side: s.side, ...c });
      const ra = reversalConfirm5m(c5, { closeMs: s.opened_ms, side: s.side, ...c }), rb = reversalConfirm5m(cut, { closeMs: s.opened_ms, side: s.side, ...c });
      checked += 2;
      if (JSON.stringify(a) !== JSON.stringify(b)) mismatches += 1;
      if (JSON.stringify(ra) !== JSON.stringify(rb)) mismatches += 1;
    }
    return { passed: mismatches === 0 && checked > 0, checked, mismatches };
  })();
  const ruleD = {};
  for (const variant of ["all", "cont", "rev"]) {
    const runs = [];
    for (const c of dConfigs) runs.push(await variantRun(variant, c));
    const split = splitScores(runs);
    const chosen = [...runs].sort((x, y) => netOf(isTrades(y.cc.evaluated)) - netOf(isTrades(x.cc.evaluated)) || (dKey(x.c) === pinnedKey ? -1 : dKey(y.c) === pinnedKey ? 1 : 0))[0];
    const pinned = runs.find((r) => dKey(r.c) === pinnedKey);
    const summary = (r) => ({ config: dKey(r.c), statuses: r.status, blocked: r.blocked_n, blocked_oos: r.blocked_oos, delayed_to_confirmation: r.delayed, ...cell(r.cc), ...delta(r.cc) });
    ruleD[variant] = {
      grid: runs.map((r) => ({ config: dKey(r.c), blocked: r.blocked_n, blocked_oos: r.blocked_oos, ...delta(r.cc) })),
      chosen_on_is: dKey(chosen.c),
      chosen: { ...summary(chosen), stress_ladder: ladder(chosen.cc), blocked_returns: await blockedReturns(new Set(signals.filter((s) => { const cls = agentClass(s.agent); const need = variant === "all" ? "bos" : variant === "cont" ? (cls === "reversal" ? null : "bos") : (cls === "reversal" ? "rev" : "bos"); return need && confirmOf(s, chosen.c, need).status === "missing"; }))) },
      pinned_smc_confirm_rule: summary(pinned),
      validation: gate(`D_${variant}`, chosen.cc, split, runs.length),
      bar: promoteBar({ cc: chosen.cc, events: chosen.blocked_oos, split, lookahead: { passed: dLook.passed, note: `5m prefix check ${dLook.passed ? "passed" : "FAILED"} (${dLook.checked} reads, ${dLook.mismatches} mismatches)` } })
    };
  }
  const decisionClasses = {};
  for (const s of signals) { const k = `${agentClass(s.agent)}:${s.agent}`; decisionClasses[k] = (decisionClasses[k] ?? 0) + 1; }

  // ---- E. horizon-matched quorum weights
  const nowOf = (r) => r.close_ms + RFC1_RULES.quorumNowLagMs;
  const sigOfRow = new Map(signals.map((s) => [s.key, s]));
  let qFid = 0, qFidN = 0, shareFid = 0;
  for (const r of rows) {
    const q = requorum(r.witnesses, nowOf(r));
    if (r.quorum && finite(r.quorum.long_share)) { qFidN += 1; if (Math.abs(q.long_share - r.quorum.long_share) <= 0.011 && Math.abs(q.short_share - r.quorum.short_share) <= 0.011) shareFid += 1; }
    for (const [dir, g] of [[1, r.guards.long], [-1, r.guards.short]]) {
      const rec = g?.checks?.find((c) => c.id === "quorum");
      if (rec && quorumPasses(q, dir, r.rules) === rec.pass) qFid += 1;
    }
  }
  const qChecks = rows.reduce((s, r) => s + [r.guards.long, r.guards.short].filter((g) => g?.checks?.some((c) => c.id === "quorum")).length, 0);
  const modeOf = (r) => (HORIZON_TARGETS[r.mode] ? r.mode : "intraday");
  const eSets = { mode_matched: (r) => modeOf(r), all_scalp: () => "scalp", all_intraday: () => "intraday", all_swing: () => "swing" };
  const eRuns = [];
  for (const [name, pick] of Object.entries(eSets)) {
    const blocked = new Set();
    const newlyAllowed = { n: 0, buy: 0, sell: 0, by_mode: {} };
    for (const r of rows) {
      const w = horizonWeights(r.witnesses, pick(r));
      const q0 = requorum(r.witnesses, nowOf(r)), q1 = requorum(r.witnesses, nowOf(r), { weights: w });
      const s = sigOfRow.get(r.key);
      if (s) { const d = sideDir(s.side); if (quorumPasses(q0, d, r.rules) && !quorumPasses(q1, d, r.rules)) blocked.add(s); continue; }
      if (r.stance !== "WAIT") continue;
      for (const [dir, g] of [[1, r.guards.long], [-1, r.guards.short]]) {
        if (!quorumPasses(q0, dir, r.rules) && quorumPasses(q1, dir, r.rules) && otherChecksPass(g)) {
          newlyAllowed.n += 1; newlyAllowed[dir > 0 ? "buy" : "sell"] += 1; newlyAllowed.by_mode[modeOf(r)] = (newlyAllowed.by_mode[modeOf(r)] ?? 0) + 1;
        }
      }
    }
    const g = await guardCell(`E_${name}`, blocked);
    eRuns.push({ name, blocked, newlyAllowed, ...g, cc: g.p.cc });
  }
  const eSplit = splitScores(eRuns);
  // How often the quorum is the binding check: WAIT rows with a side whose only recorded failed check is the quorum.
  const quorumOnly = rows.filter((r) => r.stance === "WAIT").reduce((n, r) => n + [r.guards.long, r.guards.short].filter((g) => g && !g.allowed && (g.checks ?? []).filter((c) => !c.pass).map((c) => c.id).join() === "quorum").length, 0);
  const waitSides = rows.filter((r) => r.stance === "WAIT").reduce((n, r) => n + [r.guards.long, r.guards.short].filter((g) => g && !g.allowed).length, 0);
  const ruleE = {
    groups: HORIZON_GROUPS, targets: HORIZON_TARGETS,
    static_weights: WITNESS_WEIGHTS,
    recorded_weights_sources: rows.reduce((o, r) => { const k = r.weights_source ?? "none"; o[k] = (o[k] ?? 0) + 1; return o; }, {}),
    replay_fidelity: { quorum_checks: qChecks, recomputed_pass_agrees: qFid, share_rows: qFidN, shares_within_0_01: shareFid },
    wait_blocked_sides: waitSides, wait_sides_blocked_by_quorum_alone: quorumOnly,
    sets: {}
  };
  for (const r of eRuns) {
    ruleE.sets[r.name] = {
      blocked: r.blocked_n, blocked_oos: r.blocked_oos, blocked_by_mode: [...r.blocked].reduce((o, s) => { const m = modeOf(rowByKey.get(s.key)); o[m] = (o[m] ?? 0) + 1; return o; }, {}),
      newly_allowed_wait_sides_not_replayable: r.newlyAllowed,
      ...cell(r.cc), ...delta(r.cc), stress_ladder: ladder(r.cc),
      blocked_returns: await blockedReturns(r.blocked),
      validation: gate(`E_${r.name}`, r.cc, eSplit, eRuns.length),
      bar: promoteBar({ cc: r.cc, events: r.blocked_oos, split: eSplit, lookahead: noLookRecorded })
    };
  }

  // ---- F. order blocks as primary key levels (SMC_TOOLKIT, point-in-time)
  const tfSeries = { "5m": series["5m"], "15m": series["15m"], "1h": series["1h"], "4h": series["4h"], "1D": series["1D"] };
  const tfBars = Object.fromEntries(Object.entries(tfSeries).filter(([, v]) => v?.bars?.length).map(([k, v]) => [k, smcBars(v.bars, { maxBars: Infinity })]));
  const obCache = new Map();
  const obsAt = (tf, t) => {
    const b = tfBars[tf];
    if (!b) return [];
    let lo = 0, hi = b.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (b[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx < 0) return [];
    const k = `${tf}|${idx}`;
    if (!obCache.has(k)) obCache.set(k, analyzeBars(b.slice(Math.max(0, idx + 1 - SMC_TOOLKIT.analyzeBars), idx + 1), { timeframe: tf, opts: SMC_TOOLKIT }).order_blocks.filter((o) => o.state === "active"));
    return obCache.get(k);
  };
  const closeAt = new Map(m15.map((b) => [Date.parse(b.close_time), b.close]));
  const TF_GRID = ["5m", "15m", "1h", "4h", "1D"];
  const playground = (mode) => (mode === "swing" ? ["4h", "1D"] : mode === "intraday" || mode === "range" ? ["1h", "4h"] : ["5m", "15m"]);
  const fTfs = (cfg, r) => (cfg === "mode_matched" ? playground(modeOf(r)) : [cfg]);
  /** The nearest same-side OB at or beyond the reference (entry side) and the next opposing OB beyond `from` (target side). */
  const nearestOb = (tfs, t, dir, ref, kind) => {
    let best = null;
    for (const tf of tfs) for (const o of obsAt(tf, t)) {
      if (kind === "entry") {
        if (dir > 0 && o.side === "demand" && o.top <= ref && (!best || o.top > best.top)) best = { ...o, tf };
        if (dir < 0 && o.side === "supply" && o.bottom >= ref && (!best || o.bottom < best.bottom)) best = { ...o, tf };
      } else {
        if (dir > 0 && o.side === "supply" && o.bottom > ref && (!best || o.bottom < best.bottom)) best = { ...o, tf };
        if (dir < 0 && o.side === "demand" && o.top < ref && (!best || o.top > best.top)) best = { ...o, tf };
      }
    }
    return best;
  };
  const shareTier = (x) => (!finite(x) ? "null" : x < 0.25 ? "lt_0_25" : x < 0.5 ? "0_25_to_0_5" : "ge_0_5");
  const fPlan = (s, variant, cfg) => {
    const r = rowByKey.get(s.key), dir = sideDir(s.side), ref = closeAt.get(s.opened_ms), atr = r?.atr_h1;
    if (!r || !finite(ref)) return null;
    let entry = s.entry, stop = s.stop, tp = s.tp1, ob = null;
    if (variant !== "F2") {
      ob = nearestOb(fTfs(cfg, r), s.opened_ms, dir, ref, "entry");
      if (!ob || !finite(atr)) return null;
      entry = dir > 0 ? ob.top : ob.bottom;
      stop = (dir > 0 ? ob.bottom : ob.top) - dir * AGENT_RULES.pad_atr * atr;
    }
    if (variant !== "F1") {
      const tgt = nearestOb(fTfs(cfg, r), s.opened_ms, dir, entry, "target");
      if (!tgt) return null;
      tp = dir > 0 ? tgt.bottom : tgt.top;
      ob ??= tgt;
    }
    const sig = signalOf({ side: s.side, entry, stop, tp, opened_ms: s.opened_ms, key: s.key, agent: s.agent, conf: s.conf, model: s.model });
    return sig ? { ...sig, ob_tf: ob.tf, ob_share: ob.volume_share ?? null, ob_volume_reason: ob.volume_reason ?? null } : null;
  };
  const ruleF = { profile: "SMC_TOOLKIT", grid: [...TF_GRID, "mode_matched"], playgrounds: { scalp: playground("scalp"), intraday: playground("intraday"), swing: playground("swing") }, variants: {} };
  for (const variant of ["F1", "F2", "F3"]) {
    const runs = [];
    for (const cfg of ruleF.grid) {
      const replace = new Map();
      for (const s of signals) { const p = fPlan(s, variant, cfg); if (p) replace.set(s, p); }
      const g = await guardCell(`${variant}_${cfg}`, new Set(), { replace });
      runs.push({ cfg, replace, cc: g.p.cc });
    }
    const split = splitScores(runs);
    const byCfg = {};
    for (const run of runs) {
      const changed = [...run.replace.keys()];
      const own = await portfolio([...run.replace.values()], `${variant}_${run.cfg}_own`, { dedupe: false });
      const orig = await portfolio(changed, `${variant}_${run.cfg}_orig`, { dedupe: false });
      const tiers = {};
      own.cc.evaluated.forEach((t, i) => { const k = shareTier(own.ev.trades[i].sig.ob_share); (tiers[k] ??= []).push(t); });
      byCfg[run.cfg] = {
        plans_changed: changed.length, plans_changed_oos: changed.filter((s) => s.opened_ms >= cutMs).length,
        ...cell(run.cc), ...delta(run.cc),
        changed_decisions_on_their_own: { ob_plan: stats(own.cc.evaluated), original_plan: stats(orig.cc.evaluated) },
        by_volume_share_tier: Object.fromEntries(Object.entries(tiers).sort().map(([k, ts]) => [k, stats(ts)]))
      };
    }
    const chosen = runs.find((x) => x.cfg === "mode_matched");
    ruleF.variants[variant] = {
      by_config: byCfg, stress_ladder: ladder(chosen.cc),
      validation: gate(`${variant}_mode_matched`, chosen.cc, split, runs.length),
      bar: promoteBar({ cc: chosen.cc, events: byCfg.mode_matched.plans_changed_oos, split, lookahead: { passed: true, note: "OBs read on bars closed at or before the decision's close (analyzeBars on a prefix)" } })
    };
  }
  // F no lookahead: the OBs at a decision equal those on the series cut at that close.
  const fLook = (() => {
    let checked = 0, mismatches = 0;
    for (const s of signals.filter((_, i) => i % 25 === 0)) for (const tf of TF_GRID) {
      const b = tfBars[tf]; if (!b) continue;
      const cut = b.filter((x) => x.t <= s.opened_ms);
      const a = analyzeBars(cut.slice(-SMC_TOOLKIT.analyzeBars), { timeframe: tf, opts: SMC_TOOLKIT }).order_blocks.filter((o) => o.state === "active");
      checked += 1;
      if (JSON.stringify(a) !== JSON.stringify(obsAt(tf, s.opened_ms))) mismatches += 1;
    }
    return { passed: checked > 0 && mismatches === 0, checked, mismatches };
  })();
  ruleF.no_lookahead = fLook;
  for (const v of Object.values(ruleF.variants)) { const c6 = v.bar.conditions.find((c) => c.id === 6); c6.pass = fLook.passed; c6.value = `OB prefix check ${fLook.passed ? "passed" : "FAILED"} (${fLook.checked} reads)`; Object.assign(v.bar, verdictOf({ conditions: v.bar.conditions, events: v.by_config.mode_matched.plans_changed_oos, synthetic })); }
  ruleF.buy_pct = "not verified: no buy_pct field in the OB code on main";

  // ---- G. a minimum net RRR of 2.0 at the chosen target
  const atTarget = (s, model = DEFAULT_REALISTIC_COST_MODEL) => applyExecutionCosts({ side: s.side, entry: s.entry, exit: s.tp1, stop: s.stop, lots: RFC1_RULES.lots, open_ms: s.opened_ms, close_ms: s.opened_ms + 3_600_000 }, model);
  const gBlocked = new Set(signals.filter((s) => !(atTarget(s).net_r > 2)));
  const gG = await guardCell("G_min_net_rrr_2", gBlocked);
  const perMode = {};
  for (const s of signals) {
    const m = modeOf(rowByKey.get(s.key)), c = atTarget(s);
    const x = (perMode[m] ??= { decisions: 0, kept: 0, gross_ge_2: 0, net_gt_2: 0 });
    x.decisions += 1; if (!gBlocked.has(s)) x.kept += 1;
    if (c.gross_r >= 2) x.gross_ge_2 += 1;
    if (c.net_r > 2) x.net_gt_2 += 1;
  }
  for (const [m, x] of Object.entries(perMode)) {
    const sel = signals.filter((s) => modeOf(rowByKey.get(s.key)) === m);
    const kept = await portfolio(sel.filter((s) => !gBlocked.has(s)), `G_${m}_kept`, { dedupe: false });
    const dropped = await portfolio(sel.filter((s) => gBlocked.has(s)), `G_${m}_dropped`, { dedupe: false });
    x.kept_on_their_own = stats(kept.cc.evaluated); x.dropped_on_their_own = stats(dropped.cc.evaluated);
    x.share_net_gt_2 = r4(x.net_gt_2 / x.decisions); x.share_gross_ge_2 = r4(x.gross_ge_2 / x.decisions);
  }
  const ruleG = {
    rule: "keep a decision only if the net R at its chosen target, after SL-D3 costs at 1x, is > 2.0",
    kept: signals.length - gBlocked.size, dropped: gBlocked.size, blocked_oos: gG.blocked_oos,
    ...cell(gG.p.cc), ...delta(gG.p.cc), stress_ladder: ladder(gG.p.cc), per_mode: perMode,
    blocked_returns: await blockedReturns(gBlocked),
    validation: gate("G_min_net_rrr_2", gG.p.cc, null, 1),
    bar: promoteBar({ cc: gG.p.cc, events: gG.blocked_oos, split: null, lookahead: noLookRecorded })
  };

  // ---- H. modes by timeframe playground
  const PLAY_TF_WITNESS = { scalp: ["M15"], intraday: ["H1", "H4"], swing: ["H4", "D1"] };
  const TF_WITNESS = ["D1", "H4", "H1", "M15"];
  const h4Close = new Set(h4.map((b) => Date.parse(b.close_time)));
  const onCadence = (mode, t) => (mode === "scalp" ? true : mode === "intraday" ? t % 3_600_000 === 0 : h4Close.has(t));
  const hRuns = [];
  for (const mode of ["scalp", "intraday", "swing"]) {
    const thr = MODE_THRESHOLDS[mode];
    const blocked = new Set(), why = { cadence: 0, quorum: 0, reward: 0 };
    for (const s of signals) {
      const r = rowByKey.get(s.key), d = sideDir(s.side);
      if (!onCadence(mode, s.opened_ms)) { blocked.add(s); why.cadence += 1; continue; }
      const w = Object.fromEntries(r.witnesses.map((c) => [c.key, TF_WITNESS.includes(c.key) && !PLAY_TF_WITNESS[mode].includes(c.key) ? 0 : c.weight]));
      if (!quorumPasses(requorum(r.witnesses, nowOf(r), { weights: w }), d, thr)) { blocked.add(s); why.quorum += 1; continue; }
      if (Math.abs(s.tp1 - s.entry) / Math.abs(s.entry - s.stop) < thr.min_rrr) { blocked.add(s); why.reward += 1; }
    }
    const g = await guardCell(`H_${mode}`, blocked);
    hRuns.push({ mode, blocked, why, ...g, cc: g.p.cc });
  }
  const hSplit = splitScores(hRuns);
  const ruleH = { playground_witnesses: PLAY_TF_WITNESS, thresholds: MODE_THRESHOLDS, modes: {} };
  for (const r of hRuns) {
    ruleH.modes[r.mode] = {
      decisions_kept: signals.length - r.blocked.size, blocked: r.blocked_n, blocked_oos: r.blocked_oos, blocked_by: r.why,
      ...cell(r.cc), ...delta(r.cc), stress_ladder: ladder(r.cc), blocked_returns: await blockedReturns(r.blocked),
      validation: gate(`H_${r.mode}`, r.cc, hSplit, hRuns.length),
      bar: promoteBar({ cc: r.cc, events: r.blocked_oos, split: hSplit, lookahead: noLookRecorded })
    };
  }

  // ---- A. strategy agents
  const simulateSetup = (s, fillWindowMs) => {
    const res = simulateSignal({ side: s.side, entry: s.entry, stop: s.stop, tp1: s.tp1, opened_at: iso(s.opened_ms) }, m15, { now: nowMs, fillWindowMs });
    if (res.status !== "closed") return { status: res.status === "cancelled" ? res.exit_reason ?? "cancelled" : res.status };
    const t = { side: s.side, entry: s.entry, exit: res.exit_price, stop: s.stop, lots: RFC1_RULES.lots, open_ms: Date.parse(res.filled_at), close_ms: Date.parse(res.closed_at) };
    return { status: "closed", net_r: applyExecutionCosts(t, DEFAULT_REALISTIC_COST_MODEL).net_r, net_r_15: applyExecutionCosts(t, stress15).net_r, signal_ms: s.opened_ms, close_ms: t.close_ms };
  };
  const agentStats = (list) => {
    const closed = list.filter((x) => x.sim.status === "closed");
    const rs = (xs) => xs.map((x) => ({ net_r: x.sim.net_r }));
    const isC = closed.filter((x) => x.sim.signal_ms < cutMs && x.sim.close_ms <= cutMs), oosC = closed.filter((x) => x.sim.signal_ms >= cutMs);
    const st = (xs) => { const s = stats(rs(xs)); return { n: s.count, win_rate: s.win_rate, mean_net_r: s.expectancy_r, net_r: s.net_r }; };
    const statuses = {};
    for (const x of list) statuses[`${x.sim.status}_n`] = (statuses[`${x.sim.status}_n`] ?? 0) + 1;
    return { setups: list.length, outcomes: statuses, all: st(closed), is: st(isC), oos: st(oosC), net_r_1_5x: r4(closed.reduce((a, x) => a + x.sim.net_r_15, 0)) };
  };
  const own = ownPlanSetups(rows).map((s) => ({ ...s, sim: simulateSetup(s, setupFillWindow(s)) }));
  const recLive = setupsRec.filter((s) => s.source === "live" && [s.entry, s.stop, s.tp1].every(finite)).map((s) => ({ ...s, sim: simulateSetup(s, Math.min(FILL_WINDOW_MS, Math.max(M15_MS, s.last_ms + M15_MS - s.opened_ms))) }));
  const agentsTable = {};
  for (const id of AGENT_IDS) {
    const mine = own.filter((s) => s.agent === id), rec = recLive.filter((s) => s.agent === id);
    const ctrl = rec.filter((s) => finite(s.control_r));
    const statusSeen = {};
    for (const r of rows) for (const side of ["long", "short"]) { const p = r.plans?.[side]?.[id]; if (p) statusSeen[p.status] = (statusSeen[p.status] ?? 0) + 1; }
    agentsTable[id] = {
      class: agentClass(id), plan_bars_by_status: statusSeen,
      own_plans: agentStats(mine),
      plan_setups_live: { ...agentStats(rec), recorded_control_mean_r_gross: ctrl.length ? r4(mean(ctrl.map((s) => s.control_r))) : null, recorded_control_n: ctrl.length },
      selected_by_council: signals.filter((s) => s.agent === id).length
    };
  }
  // Votes: +1 a long plan, -1 a short plan, 0 none or both, on every decision bar.
  const voteIds = AGENT_IDS.filter((id) => rows.filter((r) => r.plans?.long?.[id] || r.plans?.short?.[id]).length >= 10);
  const voteOf = (r, id) => { const l = Boolean(r.plans?.long?.[id]), s = Boolean(r.plans?.short?.[id]); return l && !s ? 1 : s && !l ? -1 : 0; };
  const votes = Object.fromEntries(voteIds.map((id) => [id, rows.map((r) => voteOf(r, id))]));
  const voteCorr = {}, outcomeCorr = {};
  const days = [];
  for (let t = Math.floor(winFrom / DAY_MS) * DAY_MS; t < winTo; t += DAY_MS) days.push(t);
  const daily = Object.fromEntries(voteIds.map((id) => [id, days.map((d) => own.filter((s) => s.agent === id && s.sim.status === "closed" && s.opened_ms >= d && s.opened_ms < d + DAY_MS).reduce((a, s) => a + s.sim.net_r, 0))]));
  for (const a of voteIds) for (const b of voteIds) if (a < b) {
    voteCorr[`${a}~${b}`] = pearson(votes[a], votes[b]);
    // Only agents active on at least 5 days each: a series of mostly zeros correlates spuriously.
    const active = (id) => daily[id].filter((x) => x !== 0).length >= 5;
    if (active(a) && active(b)) outcomeCorr[`${a}~${b}`] = pearson(daily[a], daily[b]);
  }
  // Leave-one-out: the consensus without each agent, a differential replay against the consensus with it.
  let leanFid = 0, leanN = 0;
  const recCache = new Map();
  const recAt = (t) => { if (!recCache.has(t)) recCache.set(t, recordsAt(setupsRec, t)); return recCache.get(t); };
  for (const r of rows) {
    const card = r.witnesses.find((w) => w.key === "STRATEGY_AGENTS");
    if (!card || !card.available || !finite(card.lean)) continue;
    leanN += 1;
    const c = consensusOf(r.plans, { records: recAt(r.close_ms) });
    if (finite(c.lean) && Math.abs(c.lean - card.lean) <= 0.011) leanFid += 1;
  }
  const loo = {};
  for (const id of AGENT_IDS) {
    const blocked = new Set(), replace = new Map(), extra = [];
    const count = { rows_with_plan: 0, blocked_quorum: 0, blocked_lean_veto: 0, blocked_no_agent: 0, switched_agent: 0, unblocked_lean_veto: 0, wait_sides_newly_pass_quorum_not_replayable: 0 };
    for (const r of rows) {
      if (!r.plans?.long?.[id] && !r.plans?.short?.[id]) continue;
      count.rows_with_plan += 1;
      const recs = recAt(r.close_ms);
      const c0 = consensusOf(r.plans, { records: recs }), c1 = consensusOf(r.plans, { exclude: id, records: recs });
      const q0 = requorum(r.witnesses, nowOf(r), { agentsLean: c0.lean }), q1 = requorum(r.witnesses, nowOf(r), { agentsLean: c1.lean });
      const lean = finite(r.rules?.lean) ? r.rules.lean : 0.15;
      const veto = (L, d) => r.strategy_execution && finite(L) && d * L <= -lean;
      const s = sigOfRow.get(r.key);
      const speakersOn = (cons, d) => [...(d > 0 ? cons.long : cons.short)].sort((a, b) => b.voice - a.voice || (a.id === DEFAULT_AGENT ? -1 : b.id === DEFAULT_AGENT ? 1 : 0));
      const planSignal = (d, agentId, opened) => {
        const p = r.plans?.[sideKey(d)]?.[agentId];
        if (!p) return null;
        const tp = r.target_rule === "tp2" && finite(p.tp2) ? p.tp2 : p.tp1;
        return signalOf({ side: d > 0 ? "BUY" : "SELL", entry: p.entry, stop: p.stop, tp, opened_ms: opened, key: r.key, agent: agentId, conf: r.conf });
      };
      if (s) {
        const d = sideDir(s.side);
        if (quorumPasses(q0, d, r.rules) && !quorumPasses(q1, d, r.rules)) { blocked.add(s); count.blocked_quorum += 1; continue; }
        if (!veto(c0.lean, d) && veto(c1.lean, d)) { blocked.add(s); count.blocked_lean_veto += 1; continue; }
        if (s.agent === id) {
          const cand = (r.candidates ?? []).filter((x) => x.eligible !== false && x.id !== id).map((x) => x.id);
          const next = [...cand, ...speakersOn(c1, d).map((x) => x.id)].map((x) => planSignal(d, x, s.opened_ms)).find(Boolean);
          if (next) { replace.set(s, next); count.switched_agent += 1; } else { blocked.add(s); count.blocked_no_agent += 1; }
        }
        continue;
      }
      if (r.stance === "WAIT" && r.overruled?.by === "strategy_agents" && ["BUY", "SELL"].includes(r.overruled.wanted)) {
        const d = sideDir(r.overruled.wanted);
        if (veto(c0.lean, d) && !veto(c1.lean, d)) {
          const next = speakersOn(c1, d).map((x) => planSignal(d, x.id, r.close_ms)).find(Boolean);
          if (next) { extra.push(next); count.unblocked_lean_veto += 1; }
        }
      }
      if (r.stance === "WAIT") for (const [d, g] of [[1, r.guards.long], [-1, r.guards.short]]) if (!quorumPasses(q0, d, r.rules) && quorumPasses(q1, d, r.rules) && otherChecksPass(g)) count.wait_sides_newly_pass_quorum_not_replayable += 1;
    }
    const g = await guardCell(`A_without_${id}`, blocked, { replace, extra });
    loo[id] = { ...count, decisions_changed: count.blocked_quorum + count.blocked_lean_veto + count.blocked_no_agent + count.switched_agent + count.unblocked_lean_veto, ...delta(g.p.cc), all_net_r_delta: r4(netOf(g.p.cc.evaluated) - netOf(base.cc.evaluated)), oos: stats(within(g.p.cc.evaluated, cutMs, winTo)) };
  }

  const report = {
    schema: RFC1_STUDY, created_at_utc: iso(asOfMs), data_source: dataSource, synthetic, live_change: "none",
    promote_bar: PROMOTE_BAR,
    data: {
      m15: { bars: m15.length, from: m15[0].open_time, to: m15.at(-1).close_time, holes: v15.stats.holes_count },
      m5: { bars: c5.length, from: c5[0]?.open_time ?? null, to: c5.at(-1)?.close_time ?? null },
      h1: { bars: h1.length }, h4: { bars: h4.length },
      decisions: rows.length, non_wait: rows.filter((r) => r.stance !== "WAIT").length, signals: signals.length,
      decision_window: { from: iso(winFrom), to: iso(nowMs), cut: iso(cutMs) },
      plan_setups: setupsRec.length, plan_setups_by_source: setupsRec.reduce((o, s) => { o[s.source] = (o[s.source] ?? 0) + 1; return o; }, {})
    },
    cost_model: DEFAULT_REALISTIC_COST_MODEL.id,
    baseline: { trades: base.cc.evaluated.length, open_or_pending: base.ev.open, ...cell(base.cc), stress_ladder: ladder(base.cc) },
    agents: {
      table: agentsTable,
      vote_correlation: voteCorr, outcome_correlation_daily: outcomeCorr, correlation_agents: voteIds,
      consensus_replay_fidelity: { rows_with_agents_card: leanN, recomputed_lean_within_0_01: leanFid },
      leave_one_out: loo,
      notes: [
        "STRATEGY_AGENTS is one witness (WITNESS_WEIGHTS 0.1667; 0.1263 in the extended set): any double-counting of correlated agents is inside agentsConsensus, not across the quorum.",
        "own_plans: every plan an agent recorded on a decision bar, both sides, joined into setups and simulated on their own (no one-per-side rule): what the agent itself would have earned. plan_setups_live: the plan learner's live setups (the decided side only), re-simulated with costs; recorded_control_mean_r_gross is the learner's own control-arm R (gross, its own fill rule).",
        "Leave-one-out is a differential replay: the consensus with and without the agent (agentsConsensus on the recorded plans, voices from the live records at the bar), the quorum and the A6 lean veto re-run on both, and the selected agent replaced by the next eligible candidate or speaker. The reward guardrail on a replacement plan is not re-checked; a WAIT whose side newly passes the quorum is counted, not traded (the council's choice is not replayable)."
      ]
    },
    calibration: { all: calibration(pairs), oos: calibration(pairs.filter((p) => p.oos)), by_council_model: byModel, confidence_distribution: confDist, floors, floor_pbo: pboOf(floorSplit) },
    manipulation_active: ruleC,
    smc_confirm: { variants: { all: "every decision needs a 5m BOS/CHoCH/CHoCH+ in its direction (smcConfirm5m)", cont: "continuation agents only; reversal agents exempt", rev: "continuation agents need the BOS rule; reversal agents a 5m sweep (wick of a swing pivot or EQH/EQL, from 45 minutes before the close) or a CHoCH/CHoCH+ instead" }, decision_agent_classes: decisionClasses, no_lookahead: dLook, ...ruleD },
    htf_weighting: ruleE,
    order_blocks: ruleF,
    min_net_rrr_2: ruleG,
    modes_by_timeframe: ruleH
  };
  return { report: assertPriceFree(report), experiments };
}

// ---------------------------------------------------------------- smoke input
/** Deterministic synthetic input (plumbing only). */
export function smokeInput() {
  const m15 = generateSeededAmdSmokeBars(14);
  const group = (ms) => {
    const g = new Map();
    for (const b of m15) { const t = Date.parse(b.open_time), k = t - (t % ms); if (!g.has(k)) g.set(k, []); g.get(k).push(b); }
    return [...g.entries()].map(([k, bs]) => ({ open_time: iso(k), close_time: iso(k + ms), open: bs[0].open, high: Math.max(...bs.map((b) => b.high)), low: Math.min(...bs.map((b) => b.low)), close: bs.at(-1).close }));
  };
  const c5 = m15.flatMap((b) => {
    const t = Date.parse(b.open_time), step = (b.close - b.open) / 3;
    return [0, 1, 2].map((k) => { const o = b.open + step * k, c = o + step; return { open_time: iso(t + k * M5_MS), close_time: iso(t + (k + 1) * M5_MS), open: o, high: Math.max(o, c) + (k === 1 ? (b.high - Math.max(b.open, b.close)) : 0.05), low: Math.min(o, c) - (k === 1 ? (Math.min(b.open, b.close) - b.low) : 0.05), close: c }; });
  });
  const names = ["zone_pullback", "sweep_reversal", "breakout_retest", "range_fade"];
  const decisions = [];
  m15.forEach((b, i) => {
    if (i < 140) return;
    const side = i % 14 < 7 ? "SELL" : "BUY", dir = sideDir(side), atr = 3;
    const plan = (k) => ({ status: "live", entry: b.close + dir * 0.1 * k, stop: b.close - dir * 3, tp1: b.close + dir * 4, tp2: b.close + dir * 6, at_level: true });
    const plans = { [sideKey(dir)]: Object.fromEntries(names.slice(0, 1 + (i % 4)).map((n, k) => [n, plan(k)])) };
    const agent = names[i % 4] in plans[sideKey(dir)] ? names[i % 4] : "zone_pullback";
    const trade = i % 3 ? null : { side, action: "ENTER_LIMIT", entry: plans[sideKey(dir)][agent].entry, stop: b.close - dir * 3, tp: b.close + dir * 4, tp1: b.close + dir * 4, target: "tp1", strategy: agent };
    const lean = (i % 5) / 5 - 0.4;
    const witnesses = ["D1", "H4", "H1", "M15", "NEWS", "MACRO", "STRATEGY", "STRATEGY_AGENTS"].map((key, k) => ({ key, weight: WITNESS_WEIGHTS[key], available: true, stale: false, lean: k % 2 ? dir * 0.5 : lean, side: null, at: null }));
    const q = requorum(witnesses, Date.parse(b.close_time) + 90_000);
    const checks = (d) => [{ id: "market_open", pass: true }, { id: "quorum", pass: quorumPasses(q, d, { quorum_min: 0.5, lean: 0.15 }) }];
    decisions.push({
      decision_key: `smoke:${i}`, bar_close: b.close_time, stance: trade ? side : "WAIT", confidence: trade ? 0.4 + (i % 6) * 0.08 : 0.3, source: "council",
      trading_mode: ["scalp", "intraday", "swing"][i % 3], ww_source: "default", rules: { quorum_min: 0.5, lean: 0.15, min_confidence: 0.4 },
      quorum: q, witnesses, guard_long: { allowed: true, checks: checks(1) }, guard_short: { allowed: true, checks: checks(-1) },
      trade, selection: trade ? { agent } : null, plans, atr_h1: atr, amd: null
    });
  });
  const setups = decisions.filter((d) => d.trade).map((d, k) => ({ setup_key: d.decision_key, agent: d.trade.strategy, opened_at: d.bar_close, last_seen_at: d.bar_close, side: d.trade.side, entry: d.trade.entry, stop: d.trade.stop, tp1: d.trade.tp1, status: "resolved", resolved_at: iso(Date.parse(d.bar_close) + 4 * 3_600_000), control: JSON.stringify({ s: k % 2 ? "target" : "stop", r: k % 2 ? 1.3 : -1, f: 1 }), source: "live" }));
  return { series: { "5m": { bars: c5 }, "15m": { bars: m15 }, "1h": { bars: group(3_600_000) }, "4h": { bars: group(4 * 3_600_000) } }, d1: { decisions, setups }, overruled: [] };
}

// ---------------------------------------------------------------- markdown
const pct = (x) => (finite(x) ? `${Math.round(x * 100)}%` : "-");
const fmt = (s) => `${s.count} | ${s.count ? pct(s.win_rate) : "-"} | ${s.expectancy_r} | ${s.net_r}`;
const barLine = (bar) => `**${bar.verdict}**${bar.failed.length ? ` (failed ${bar.failed.join(", ")})` : ""}: ${bar.conditions.map((c) => `(${c.id}) ${c.pass ? "pass" : "FAIL"} ${c.value}`).join("; ")}`;

/** The data appendix: counts, R statistics, times and verdicts only. */
export function renderMarkdown(rep) {
  const L = [];
  const d = rep.data;
  L.push(`# PR-RFC1 replay: data appendix (${rep.schema})`, "");
  L.push(`Generated ${rep.created_at_utc} from ${rep.data_source}${rep.synthetic ? " (SYNTHETIC: plumbing only)" : ""}. Read-only; no live change. Cost model ${rep.cost_model}.`, "");
  L.push(`- 15m ${d.m15.bars} bars ${d.m15.from} to ${d.m15.to}; 5m ${d.m5.bars} bars from ${d.m5.from}; 1H ${d.h1.bars}; 4H ${d.h4.bars}.`);
  L.push(`- Decisions ${d.decisions} (${d.non_wait} non-WAIT, ${d.signals} valid plans). Window ${d.decision_window.from} to ${d.decision_window.to}; IS/OOS cut ${d.decision_window.cut}.`);
  L.push(`- plan_setups ${d.plan_setups} (${Object.entries(d.plan_setups_by_source).map(([k, v]) => `${k} ${v}`).join(", ")}).`, "");
  L.push("## Baseline (the engine's decisions, one open per side)", "", "| Set | n | win | exp R | net R |", "|---|---|---|---|---|");
  L.push(`| all | ${fmt(rep.baseline.all)} |`, `| IS | ${fmt(rep.baseline.is)} |`, `| OOS | ${fmt(rep.baseline.oos)} |`, "");
  L.push(`Stress ladder: ${rep.baseline.stress_ladder.map((s) => `${s.x}x net ${s.net_r}`).join(", ")}.`, "");
  L.push("## A. Strategy agents", "");
  L.push("| Agent | class | plan bars (status) | own setups | own n | own win | own mean R | own net R | own IS net | own OOS n | own OOS net | own net @1.5x | ledger setups | ledger n | ledger mean R | ledger net R | learner gross mean R | chosen |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [id, a] of Object.entries(rep.agents.table)) {
    const o = a.own_plans, p = a.plan_setups_live;
    L.push(`| ${id} | ${a.class} | ${Object.entries(a.plan_bars_by_status).map(([k, v]) => `${k} ${v}`).join(", ") || "none"} | ${o.setups} | ${o.all.n} | ${o.all.n ? pct(o.all.win_rate) : "-"} | ${o.all.mean_net_r} | ${o.all.net_r} | ${o.is.net_r} | ${o.oos.n} | ${o.oos.net_r} | ${o.net_r_1_5x} | ${p.setups} | ${p.all.n} | ${p.all.mean_net_r} | ${p.all.net_r} | ${p.recorded_control_mean_r_gross ?? "-"} (${p.recorded_control_n}) | ${a.selected_by_council} |`);
  }
  L.push("", `Consensus replay fidelity: the recomputed lean is within 0.01 of the recorded STRATEGY_AGENTS card on ${rep.agents.consensus_replay_fidelity.recomputed_lean_within_0_01} of ${rep.agents.consensus_replay_fidelity.rows_with_agents_card} rows.`, "");
  L.push("Leave-one-out (the consensus re-run without the agent):", "", "| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked | WAIT sides newly passing (not replayed) | IS Δ net R | OOS Δ net R | all Δ net R |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [id, x] of Object.entries(rep.agents.leave_one_out)) L.push(`| ${id} | ${x.rows_with_plan} | ${x.decisions_changed} | ${x.blocked_quorum} | ${x.blocked_lean_veto} | ${x.blocked_no_agent} | ${x.switched_agent} | ${x.unblocked_lean_veto} | ${x.wait_sides_newly_pass_quorum_not_replayable} | ${x.is_delta_net_r} | ${x.oos_delta_net_r} | ${x.all_net_r_delta} |`);
  const corr = (m) => Object.entries(m).filter(([, v]) => finite(v)).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12).map(([k, v]) => `${k.replace("~", " / ")} ${v}`).join("; ");
  L.push("", `Side-vote correlation, the 12 largest |r| (agents with >= 10 plan bars: ${rep.agents.correlation_agents.join(", ")}): ${corr(rep.agents.vote_correlation)}.`);
  L.push("", `Daily outcome correlation (own setups' net R per UTC day), the 12 largest |r|: ${corr(rep.agents.outcome_correlation_daily)}.`, "");
  const c = rep.calibration;
  L.push("## B. Confidence calibration", "", `All: n ${c.all.n}, mean confidence ${c.all.mean_conf}, win rate ${c.all.win_rate}, ECE ${c.all.ece}, Brier ${c.all.brier}. OOS: n ${c.oos.n}, ECE ${c.oos.ece}, Brier ${c.oos.brier}.`, "");
  L.push("By council model (labelled by first use):", "", "| model | non-WAIT | first | last | mean confidence | below 0.55 | closed n | win rate | ECE | Brier |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const [k, v] of Object.entries(c.by_council_model ?? {})) L.push(`| ${k} | ${v.decisions_non_wait} | ${v.first} | ${v.last} | ${v.mean_confidence} | ${v.below_0_55} | ${v.calibration.n} | ${v.calibration.win_rate ?? "-"} | ${v.calibration.ece ?? "-"} | ${v.calibration.brier ?? "-"} |`);
  L.push("");
  L.push("| bin | n | mean confidence | win rate |", "|---|---|---|---|");
  for (const b of c.all.bins) L.push(`| ${b.lo}-${b.hi} | ${b.n} | ${b.mean_conf ?? "-"} | ${b.win_rate ?? "-"} |`);
  L.push("", "| min_confidence | kept | kept OOS | blocked OOS | net R | OOS net R | IS Δ | OOS Δ | verdict |", "|---|---|---|---|---|---|---|---|---|");
  for (const f of c.floors) L.push(`| ${f.min_confidence} | ${f.decisions_kept} | ${f.decisions_kept_oos} | ${f.blocked_oos} | ${f.all.net_r} | ${f.oos.net_r} | ${f.is_delta_net_r} | ${f.oos_delta_net_r} | ${f.bar?.verdict ?? "baseline"} |`);
  for (const f of c.floors) if (f.bar) L.push("", `- ${f.min_confidence}: ${barLine(f.bar)}. Blocked decisions on their own: ${fmt(f.blocked_returns.closed_trades)} (n, win, exp, net).`);
  const m = rep.manipulation_active;
  L.push("", "## C. MANIPULATION_ACTIVE hard block", "", `Blocked ${m.blocked} (${m.blocked_oos} OOS). OOS ${fmt(m.oos)}; IS Δ ${m.is_delta_net_r}, OOS Δ ${m.oos_delta_net_r}. Blocked on their own ${fmt(m.blocked_returns.closed_trades)}; with the manipulation's direction ${fmt(m.blocked_with_manipulation_direction.closed_trades)}; against it ${fmt(m.blocked_against_manipulation_direction.closed_trades)}. Replay vs recorded AMD: state ${m.replay_fidelity.state_agreement} on ${m.replay_fidelity.recorded_bars} bars.`, "", `- ${barLine(m.bar)}.`);
  L.push("", "## D. SMC 5m confirmation", "", `No lookahead: ${rep.smc_confirm.no_lookahead.passed ? "passed" : "FAILED"} (${rep.smc_confirm.no_lookahead.checked} reads).`);
  for (const k of ["all", "cont", "rev"]) {
    const x = rep.smc_confirm[k];
    L.push("", `### D-${k}: ${rep.smc_confirm.variants[k]}`, "", `Grid: ${x.grid.map((g) => `${g.config} blocked ${g.blocked} (OOS ${g.blocked_oos}) IS Δ ${g.is_delta_net_r} OOS Δ ${g.oos_delta_net_r}`).join("; ")}. Chosen in-sample ${x.chosen_on_is}; statuses ${JSON.stringify(x.chosen.statuses)}. OOS ${fmt(x.chosen.oos)}. Pinned SMC_CONFIRM_RULE (${x.pinned_smc_confirm_rule.config}): IS Δ ${x.pinned_smc_confirm_rule.is_delta_net_r}, OOS Δ ${x.pinned_smc_confirm_rule.oos_delta_net_r}. Blocked on their own ${fmt(x.chosen.blocked_returns.closed_trades)}.`, "", `- ${barLine(x.bar)}.`);
  }
  const e = rep.htf_weighting;
  L.push("", "## E. Horizon-matched quorum weights", "", `Replay fidelity: the recomputed quorum check agrees with the recorded one on ${e.replay_fidelity.recomputed_pass_agrees} of ${e.replay_fidelity.quorum_checks} side checks; shares within 0.01 on ${e.replay_fidelity.shares_within_0_01} of ${e.replay_fidelity.share_rows} rows. Recorded weight sources: ${JSON.stringify(e.recorded_weights_sources)}. WAIT rows: ${e.wait_blocked_sides} blocked sides, ${e.wait_sides_blocked_by_quorum_alone} of them blocked by the quorum alone.`, "");
  L.push("| set | blocked | blocked OOS | WAIT sides newly passing (not replayed) | OOS net R | IS Δ | OOS Δ | verdict |", "|---|---|---|---|---|---|---|---|");
  for (const [k, x] of Object.entries(e.sets)) L.push(`| ${k} | ${x.blocked} | ${x.blocked_oos} | ${x.newly_allowed_wait_sides_not_replayable.n} | ${x.oos.net_r} | ${x.is_delta_net_r} | ${x.oos_delta_net_r} | ${x.bar.verdict} |`);
  for (const [k, x] of Object.entries(e.sets)) L.push("", `- ${k}: ${barLine(x.bar)}. Blocked on their own ${fmt(x.blocked_returns.closed_trades)}.`);
  const f = rep.order_blocks;
  if (f) {
    L.push("", "## F. Order blocks as primary key levels (SMC_TOOLKIT)", "", `No lookahead: ${f.no_lookahead.passed ? "passed" : "FAILED"} (${f.no_lookahead.checked} reads). ${f.buy_pct}.`);
    for (const [v, x] of Object.entries(f.variants)) {
      L.push("", `### ${v}`, "", "| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |", "|---|---|---|---|---|---|---|");
      for (const [c, y] of Object.entries(x.by_config)) L.push(`| ${c} | ${y.plans_changed} (${y.plans_changed_oos}) | ${y.oos.net_r} | ${y.is_delta_net_r} | ${y.oos_delta_net_r} | ${fmt(y.changed_decisions_on_their_own.ob_plan)} | ${fmt(y.changed_decisions_on_their_own.original_plan)} |`);
      L.push("", `By volume_share tier (mode-matched, OB plans on their own): ${Object.entries(x.by_config.mode_matched.by_volume_share_tier).map(([k, t]) => `${k} ${fmt(t)}`).join("; ") || "none"}.`, "", `- mode-matched: ${barLine(x.bar)}.`);
    }
  }
  const g = rep.min_net_rrr_2;
  if (g) {
    L.push("", "## G. Minimum net RRR 2.0 at the chosen target", "", `Kept ${g.kept}, dropped ${g.dropped} (${g.blocked_oos} OOS). Portfolio: all ${fmt(g.all)}; IS ${fmt(g.is)}; OOS ${fmt(g.oos)}; IS Δ ${g.is_delta_net_r}, OOS Δ ${g.oos_delta_net_r}. Ladder ${g.stress_ladder.map((x) => `${x.x}x ${x.net_r}`).join(", ")}. Dropped on their own ${fmt(g.blocked_returns.closed_trades)}.`, "", "| mode | decisions | kept | net > 2 share | gross >= 2 share | kept on own | dropped on own |", "|---|---|---|---|---|---|---|");
    for (const [m, x] of Object.entries(g.per_mode)) L.push(`| ${m} | ${x.decisions} | ${x.kept} | ${x.share_net_gt_2} | ${x.share_gross_ge_2} | ${fmt(x.kept_on_their_own)} | ${fmt(x.dropped_on_their_own)} |`);
    L.push("", `- ${barLine(g.bar)}.`);
  }
  const h = rep.modes_by_timeframe;
  if (h) {
    L.push("", "## H. Modes by timeframe playground", "", "| mode | decisions kept | blocked (cadence / quorum / reward) | blocked OOS | all net R | OOS net R | IS Δ | OOS Δ | verdict |", "|---|---|---|---|---|---|---|---|---|");
    for (const [m, x] of Object.entries(h.modes)) L.push(`| ${m} | ${x.decisions_kept} | ${x.blocked} (${x.blocked_by.cadence} / ${x.blocked_by.quorum} / ${x.blocked_by.reward}) | ${x.blocked_oos} | ${x.all.net_r} | ${x.oos.net_r} | ${x.is_delta_net_r} | ${x.oos_delta_net_r} | ${x.bar.verdict} |`);
    for (const [m, x] of Object.entries(h.modes)) L.push("", `- ${m}: ${barLine(x.bar)}. Blocked on their own ${fmt(x.blocked_returns.closed_trades)}.`);
  }
  L.push("");
  return L.join("\n");
}

// ---------------------------------------------------------------- CLI
const readJson = (file) => { const t = fs.readFileSync(file, "utf8"); return JSON.parse(t.slice(t.search(/[[{]/))); };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, dflt = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
  let input;
  if (process.argv.includes("--smoke")) input = { ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke" };
  else {
    if (!arg("--series") || !arg("--d1")) {
      console.error("Usage: node scripts/studies/rfc1/rfc1-replay.mjs --series <file> --d1 <file> [--overruled <file>] [--out <report.json>] [--md <appendix.md>] [--experiments <dir>] | --smoke");
      process.exit(1);
    }
    // --until <ISO>: only bars, decisions and setups at or before it (a sensitivity run, e.g. before the 11-30 feed and council-model switch).
    const until = arg("--until") ? Date.parse(arg("--until")) : Infinity;
    const series = readJson(arg("--series")).series, d1 = readJson(arg("--d1"));
    const cutBars = (o) => ({ ...o, bars: o.bars.filter((b) => Date.parse(b.close_time) <= until) });
    input = {
      series: Object.fromEntries(Object.entries(series).map(([k, v]) => [k, cutBars(v)])),
      d1: { ...d1, decisions: d1.decisions.filter((x) => Date.parse(x.bar_close) <= until), setups: (d1.setups ?? []).filter((x) => Date.parse(x.opened_at) <= until).map((x) => (x.resolved_at && Date.parse(x.resolved_at) > until ? { ...x, status: "open", resolved_at: null, control: null } : x)) },
      overruled: arg("--overruled") ? readJson(arg("--overruled")) : [], synthetic: false,
      dataSource: `KV 5m/15m/1h/4h series + D1 engine_decisions and plan_setups (read-only)${Number.isFinite(until) ? `, until ${new Date(until).toISOString()}` : ""}`
    };
  }
  const { report, experiments } = await runRfc1Study({ ...input, python: arg("--python", "python3"), runValidator: !process.argv.includes("--no-validator") });
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), text, "utf8"); };
  if (arg("--out")) write(arg("--out"), JSON.stringify(report, null, 2) + "\n");
  if (arg("--md")) write(arg("--md"), renderMarkdown(report));
  if (arg("--experiments")) for (const [k, e] of Object.entries(experiments)) write(path.join(arg("--experiments"), `experiment-${k}.json`), JSON.stringify(assertPriceFree(e, `experiment ${k}`)) + "\n");
  if (!arg("--out") && !arg("--md")) process.stdout.write(renderMarkdown(report));
  console.error(`B ${report.calibration.floors.map((f) => `${f.min_confidence}:${f.bar?.verdict ?? "base"}`).join(" ")}; C ${report.manipulation_active.bar.verdict}; D all ${report.smc_confirm.all.bar.verdict}, cont ${report.smc_confirm.cont.bar.verdict}, rev ${report.smc_confirm.rev.bar.verdict}; E ${Object.entries(report.htf_weighting.sets).map(([k, x]) => `${k}:${x.bar.verdict}`).join(" ")}; F ${Object.entries(report.order_blocks.variants).map(([k, x]) => `${k}:${x.bar.verdict}`).join(" ")}; G ${report.min_net_rrr_2.bar.verdict}; H ${Object.entries(report.modes_by_timeframe.modes).map(([k, x]) => `${k}:${x.bar.verdict}`).join(" ")}`);
}
