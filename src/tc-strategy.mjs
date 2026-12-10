// SW3 consumer 3b-2, the Strategy (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 2; owner 2026-12-06: "technical juga beri
// inputan ke key level dan strategy, omega dan position/risk"). TC_STRATEGY_MODE: "off" (the code default) computes nothing;
// "record" stamps decision.strategy_confluence (price-free) and changes nothing; "on" applies:
//   (a) the score: pickStrategy's confluence gets a fourth term, averaged with its three: the plan's entry inside an
//       agreeing cluster of n >= 2 (1 or 0). Confidence x confluence still picks the one strategy;
//   (b) placement, risk-reducing or neutral only: an entry inside an agreeing cluster puts the SL beyond the cluster's far
//       edge plus the SL buffer, when that is not wider than the agent's own SL plus 0.25 x ATR(1H); TP1 is capped at the
//       near edge of the first opposing cluster of n >= 2 between the entry and TP1. A plan that then fails the mode's
//       minimum R is skipped, as today (tradeFor).
// The clusters are confluenceClusters over the Technical anchors without the exclusions (a level stays a level whoever
// trades it; the agent's own object is part of the picture its entry sits in).
import { sw3RawMode } from "./sw3-consumers.mjs";
export const TC_STRATEGY_VERSION = "cryptophys.tc-strategy.v1";
export const TC_STRATEGY_MODES = Object.freeze(["off", "record", "on"]);
export const TC_STRATEGY_RULES = Object.freeze({ min_n: 2, sl_widen_max_atr: 0.25, sl_buffer_atr: 0.1 });
/** "on" adds "+tc_strategy@v1" to the mode-evidence rule version (src/mode-shadow.mjs): the pick and the plans change. */
export const TC_STRATEGY_RULE_TOKEN = "tc_strategy@v1";

/** The clusters for the pick ride on the assessment's guards under this symbol (spread-safe; never in JSON). */
export const TC_STRATEGY_CTX = Symbol.for("cryptophys.tc-strategy.ctx");

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

/** TC_STRATEGY_MODE: "off" (the code default), "record" or "on". */
export function tcStrategyMode(env) {
  const v = String(sw3RawMode(env, "TC_STRATEGY_MODE") ?? "off").trim().toLowerCase();
  return TC_STRATEGY_MODES.includes(v) ? v : "off";
}

const usable = (clusters) => (Array.isArray(clusters) ? clusters : []).filter((c) => isNum(c?.low) && isNum(c?.high) && c.low <= c.high && isNum(c?.n) && c.dir);

/** Pure: the agreeing cluster of n >= min_n the plan's entry sits in (dir +1 long, -1 short), or null. */
export function entryCluster(plan, dir, clusters, rules = TC_STRATEGY_RULES) {
  if (!plan || !isNum(plan.entry) || !dir) return null;
  return usable(clusters).filter((c) => c.dir === dir && c.n >= rules.min_n && plan.entry >= c.low && plan.entry <= c.high).sort((a, b) => b.n - a.n || a.m - b.m)[0] ?? null;
}

/** Pure: the four-term confluence: the mean of pickStrategy's three terms and the cluster term (1 or 0). */
export const confluenceWithCluster = (three, inside) => r2((3 * (isNum(three) ? three : 0) + (inside ? 1 : 0)) / 4);

/**
 * Pure: the plan placed against the clusters. Returns { plan, sl_r, tp1_r }: the plan (the same object when nothing moves)
 * and the moves in R of the agent's own risk (null when that price did not move). The SL moves beyond the entry cluster's far
 * edge plus sl_buffer_atr x ATR when that stays within sl_widen_max_atr x ATR of the agent's own SL; TP1 caps at the near
 * edge of the first opposing cluster of n >= min_n strictly between the entry and TP1. The R multiples are recomputed.
 */
export function placePlan(plan, dir, clusters, { atr = null, rules = TC_STRATEGY_RULES } = {}) {
  const out = { plan, sl_r: null, tp1_r: null };
  if (!plan || !dir || !isNum(plan.entry) || !isNum(plan.stop) || !isNum(atr) || atr <= 0) return out;
  const risk0 = Math.abs(plan.entry - plan.stop);
  if (!(risk0 > 0)) return out;
  let stop = plan.stop, tp1 = plan.tp1;
  const ec = entryCluster(plan, dir, clusters, rules);
  if (ec) {
    const cand = dir > 0 ? ec.low - rules.sl_buffer_atr * atr : ec.high + rules.sl_buffer_atr * atr;
    const limit = dir > 0 ? plan.stop - rules.sl_widen_max_atr * atr : plan.stop + rules.sl_widen_max_atr * atr;
    const onRightSide = dir > 0 ? cand < plan.entry : cand > plan.entry;
    const withinLimit = dir > 0 ? cand >= limit : cand <= limit;
    if (onRightSide && withinLimit && cand !== plan.stop) stop = r2(cand);
  }
  if (isNum(tp1)) {
    const opp = usable(clusters).filter((c) => c.dir === -dir && c.n >= rules.min_n)
      .map((c) => (dir > 0 ? c.low : c.high))
      .filter((edge) => (dir > 0 ? edge > plan.entry && edge < tp1 : edge < plan.entry && edge > tp1))
      .sort((a, b) => dir * (a - b))[0];
    if (isNum(opp)) tp1 = r2(opp);
  }
  if (stop === plan.stop && tp1 === plan.tp1) return out;
  const risk = Math.abs(plan.entry - stop);
  const rr = (t) => (isNum(t) && risk > 0 ? r2(Math.abs(t - plan.entry) / risk) : null);
  const placed = {
    ...plan, stop, tp1, risk: r2(risk),
    rrr: { ...(plan.rrr ?? {}), tp1: rr(tp1), ...(isNum(plan.tp2) ? { tp2: rr(plan.tp2) } : {}) },
    tc_placed: true
  };
  return { plan: placed, sl_r: stop === plan.stop ? null : r2((dir * (stop - plan.stop)) / risk0), tp1_r: tp1 === plan.tp1 ? null : r2((dir * (tp1 - plan.tp1)) / risk0) };
}

/**
 * Pure: one candidate under the confluence: { id, inside, n, confluence_without, confluence_with, score_without,
 * score_with, sl_r, tp1_r, rrr_tp1_without, rrr_tp1_with } (price-free) and the placed plan.
 */
export function candidateConfluence({ id, plan, dir, three, confidence, factor = 1, clusters, atr }) {
  const ec = entryCluster(plan, dir, clusters);
  const placed = placePlan(plan, dir, clusters, { atr });
  const withC = confluenceWithCluster(three, Boolean(ec));
  const score = (c) => (isNum(confidence) ? r2(confidence * c * (isNum(factor) ? factor : 1)) : null);
  return {
    plan: placed.plan,
    stamp: {
      id, inside: Boolean(ec), n: ec?.n ?? null, confluence_without: isNum(three) ? three : null, confluence_with: withC,
      score_without: score(three), score_with: score(withC), sl_r: placed.sl_r, tp1_r: placed.tp1_r,
      rrr_tp1_without: plan?.rrr?.tp1 ?? null, rrr_tp1_with: placed.plan?.rrr?.tp1 ?? null
    }
  };
}

/** Pure: the price-free stamp: { version, mode, side, clusters_n, candidates: [stamps], pick_without, pick_with }. */
export function strategyConfluenceRecord({ mode, side, clusters, stamps, pickWithout = null, pickWith = null }) {
  return { version: TC_STRATEGY_VERSION, mode, side, clusters_n: usable(clusters).length, candidates: stamps, pick_without: pickWithout, pick_with: pickWith };
}
