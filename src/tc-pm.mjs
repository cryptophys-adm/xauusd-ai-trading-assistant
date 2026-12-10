// SW3 consumer 3b-3, the Position Manager (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 4; owner 2026-12-06: "technical
// juga beri inputan ke key level dan strategy, omega dan position/risk"). TC_PM_MODE: "off" (the code default) computes
// nothing; "record" carries the confluence clusters of n >= 2 to the Position Manager as management levels and stamps the
// action it would take on each evaluation (position_actions.lines_json `confluence`, price-free) with every action as off;
// "on" takes that action, risk-reducing only, as every PM rule already is:
//   lock   the first opposing cluster ahead of the position, once the price reaches it in profit: the SL to break-even
//          (the entry plus the round-trip costs the PM's break-evens cover);
//   trail  an agreeing cluster wholly between the entry and the price (behind the position): the SL behind its far edge
//          (one spread beyond);
// only when it tightens the SL and stays on the right side of the price; the tighter of the two. The PM never widens an
// SL, never adds to a position and never opens one. "on" acts only where the fixed rules hold (action "none" or "hold").
//
// Plumbing: the decision's `confluence_levels` ([{ low, high, dir, n, m }], the feed's scale, while the mode is not off);
// the EA signal's `tc_pm` (the mode) and `tc_levels` ("low:high:dir:n" joined by ","; the EA ignores both); the PM reads
// them on the broker's scale through the signal's feed_basis, as it reads key_levels.
import { sw3RawMode } from "./sw3-consumers.mjs";
export const TC_PM_VERSION = "cryptophys.tc-pm.v1";
export const TC_PM_MODES = Object.freeze(["off", "record", "on"]);
export const TC_PM_RULES = Object.freeze({ min_n: 2 });
/** The Position Manager's pip (src/position-manager.mjs PIP), for the R of a move (r_dist_pips x PIP). */
export const TC_PM_PIP = 0.1;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

/** TC_PM_MODE: "off" (the code default), "record" or "on". */
export function tcPmMode(env) {
  const v = String(sw3RawMode(env, "TC_PM_MODE") ?? "off").trim().toLowerCase();
  return TC_PM_MODES.includes(v) ? v : "off";
}

/** Pure: the decision's management levels from the clusters (confluenceClusters): n >= min_n with a side, rounded, sorted by low. */
export function confluenceLevels(clusters, rules = TC_PM_RULES) {
  return (Array.isArray(clusters) ? clusters : [])
    .filter((c) => isNum(c?.low) && isNum(c?.high) && c.low <= c.high && (c.dir === 1 || c.dir === -1) && isNum(c?.n) && c.n >= rules.min_n)
    .map((c) => ({ low: r2(c.low), high: r2(c.high), dir: c.dir, n: c.n, m: isNum(c.m) ? c.m : 0 }))
    .sort((a, b) => a.low - b.low);
}

/** Pure: the EA signal's keys from the decision: { tc_pm, tc_levels } while the mode is record or on, else {}. */
export function tcPmSignal(decision) {
  const mode = decision?.tc_pm_mode;
  if (mode !== "record" && mode !== "on") return {};
  const lv = Array.isArray(decision?.confluence_levels) ? decision.confluence_levels : [];
  return { tc_pm: mode, tc_levels: lv.map((z) => `${z.low}:${z.high}:${z.dir}:${z.n}`).join(",") };
}

/** Pure: the PM's reading of the signal: { mode, levels } on the broker's scale, or null (off, absent or no known basis). */
export function tcPmOf(signal) {
  const mode = signal?.tc_pm;
  if ((mode !== "record" && mode !== "on") || signal?.feed_basis_known !== true || !isNum(signal?.feed_basis)) return null;
  const b = signal.feed_basis;
  const levels = String(signal.tc_levels ?? "").split(",").filter(Boolean).map((s) => s.split(":").map(Number))
    .filter(([lo, hi, dir, n]) => isNum(lo) && isNum(hi) && lo > 0 && lo <= hi && (dir === 1 || dir === -1) && isNum(n))
    .map(([lo, hi, dir, n]) => ({ low: lo + b, high: hi + b, dir, n }));
  return { mode, levels };
}

/**
 * Pure: the action the confluence would take for the facts (positionFacts: side dir, open, price, sl, spread, be_cost,
 * confluence { mode, levels }): { kind: "lock" | "trail", sl } or null. Only a tighter SL on the right side of the price.
 */
export function confluencePlan(f) {
  const c = f?.confluence;
  if (!c || !Array.isArray(c.levels) || !c.levels.length || !isNum(f.open) || !isNum(f.price) || !(f.dir === 1 || f.dir === -1)) return null;
  const d = f.dir, sl = isNum(f.sl) ? f.sl : null;
  const tighter = (x) => isNum(x) && (d > 0 ? x < f.price : x > f.price) && (sl == null || (d > 0 ? x > sl : x < sl));
  const out = [];
  // Lock: the first opposing cluster ahead of the entry; reached in profit, the SL to break-even.
  const ahead = c.levels.filter((z) => z.dir === -d && (d > 0 ? z.low > f.open : z.high < f.open)).sort((a, b) => d * ((d > 0 ? a.low : a.high) - (d > 0 ? b.low : b.high)))[0];
  if (ahead && (d > 0 ? f.price >= ahead.low : f.price <= ahead.high) && d * (f.price - f.open) > 0) {
    const be = r2(f.open + d * (isNum(f.be_cost) ? f.be_cost : isNum(f.spread) ? f.spread : 0));
    if (tighter(be)) out.push({ kind: "lock", sl: be });
  }
  // Trail: an agreeing cluster wholly between the entry and the price; the SL one spread beyond its far edge.
  const pad = isNum(f.spread) ? f.spread : 0;
  const behind = c.levels.filter((z) => z.dir === d && (d > 0 ? z.low > f.open && z.high < f.price : z.high < f.open && z.low > f.price))
    .map((z) => r2(d > 0 ? z.low - pad : z.high + pad)).filter(tighter).sort((a, b) => d * (b - a))[0];
  if (isNum(behind)) out.push({ kind: "trail", sl: behind });
  return out.sort((a, b) => d * (b.sl - a.sl))[0] ?? null;
}

/** Pure: the price-free line for lines_json: { version, mode, would, sl_r } (sl_r: the SL's move in R, toward the price). */
export function confluenceLine(f, plan) {
  if (!f?.confluence) return null;
  const rPx = isNum(f.r_dist_pips) && f.r_dist_pips > 0 ? f.r_dist_pips * TC_PM_PIP : null;
  const move = plan && isNum(f.sl) && rPx ? r2((f.dir * (plan.sl - f.sl)) / rPx) : null;
  return { version: TC_PM_VERSION, mode: f.confluence.mode, would: plan?.kind ?? null, sl_r: move };
}
