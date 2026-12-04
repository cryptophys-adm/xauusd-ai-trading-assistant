// PR-RFC2a (xauusd#798, the follow-up to PR-RFC1 #799): the AMD MANIPULATION_ACTIVE guard and the AMD corroboration in
// the Decision Engine's live path, each behind its own FS1 switch (src/feature-switches.mjs). Pure and price-free: the
// switches, the rule, the per-side corroboration and the record stamps. The wiring is in src/decision-engine.mjs (assess
// and buildDecisionRecord); the stored-data metrics are in src/amd-guard-metrics.mjs.
//
// AMD_MANIPULATION_GUARD_MODE  off | record | on (code default off; wrangler.jsonc "record").
//   The rule is RFC1's Cell C exactly (scripts/studies/rfc1/rfc1-replay.mjs `manipActive`): the point-in-time AMD
//   analysis at the decision's 15m close (analyzeAmd over the same bars, ATR and inputs assess has always used, the one
//   the replay matched on 98 of 98 recorded bars) reads MANIPULATION with the sweep not reclaimed, in either direction.
//   - off: nothing is computed, read or written.
//   - record: no behaviour change (the guardrails, the council's evidence, the stance, the trade, the EA signal and
//     Omega are byte for byte off's). The decision records `amd_guard` with `would_block` (a BUY or SELL decided while
//     the rule is active); the 5-minute ledger step later scores it on its own exactly as RFC1 scored Cell C
//     (src/amd-guard-step.mjs, decision.amd_outcome), the saved R / missed R the metrics read.
//   - on: while the rule is active, both sides carry the failing guardrail check AMD_GUARD_CHECK, so no new entry: the
//     council's BUY or SELL is overruled to WAIT by that check (decide()). Open positions are untouched. An unreadable AMD
//     analysis never blocks (the rule blocks only on a reading of MANIPULATION).
//   RFC1's verdict for C is `hold`: only the owner moves record -> on, once the live record data supports it.
//
// AMD_CORROBORATION_MODE  off | record | on (code default off; wrangler.jsonc "record").
//   The AMD analyzer's two corroboration inputs (src/amd-inputs.mjs amdInputsOf), read explicitly into the decision:
//   - gmi_absorption: the 15m GMI footprint verdict (BULL/BEAR ABSORPTION, BUY/SELL WALL LIMIT, BULL/BEAR SQUEEZE);
//   - lens_b_sweep: lens B's fresh reclaimed sweep (a sell-side sweep is bullish, a buy-side sweep bearish).
//   Same side as a plan = corroborated. An opposite-side GMI footprint = counter-absorption (e.g. BEAR SQUEEZE or SELL
//   WALL LIMIT against a BUY plan): an explicit caution on that side in every mode but off.
//   - record: the decision records `amd_corroboration` (each side's corroboration, the counter-absorption caution, the
//     counterfactual block of a BUY or SELL taken against counter-absorption, and the amd_distribution_15r plans split
//     corroborated / uncorroborated). The caution joins the decision's recorded cautions only: the council's evidence,
//     the stance, the trade, the EA signal and Omega stay off's.
//   - on: the caution is also on the side's guardrail cautions (the council weighs it), and the Distribution-phase
//     confirmation amd_distribution_15r keeps its plan on a side only when that side is corroborated (an uncorroborated
//     plan is dropped before the consensus). Counter-absorption is a caution, never a block, in every mode.
//
// AMD_GUARD_SCOPE  all | trend (code default and wrangler.jsonc "all"; owner 2026-12-03, relayed: "masih demo jadi
//   kerjakan sekarang"). Read only while the guard is "on"; record and off ignore it.
//   - all: today's rule byte for byte: while active, both sides fail the check.
//   - trend: while active, the side with the trend passes with a "noted only" detail and the other side fails. With the
//     trend is zone_ahead's own rule (src/zone-types.mjs zoneAhead): dir x strategy.trend >= ZONE_TREND_LEAN. No readable
//     trend: both sides fail, as all.
//   The scope changes what the guard's evidence means, so "on" records stamp `rule_version` ("C", or "C+scope:trend") and
//   the metrics keep the versions apart.
//
// The "on" counterfactual (record only; owner via the orchestrator 2026-12-03 after AMD-ON-20261203): under "on" the
// council is skipped while both sides are blocked, so a side held back by this check alone left no record to score.
// buildDecisionRecord now records, for each side whose every other check passes ("otherwise clean"), what it would have
// traded: `amd_guard.would_block_sides` (blocked by this check alone), `amd_guard.exempt_sides` (let through by the
// trend scope), `amd_guard.counterfactual` (price-free: side, kind, basis, agent) and the levels in the sibling
// `amd_counterfactual` (decide()'s own selection with the side's check lifted, or the decision's own trade on an exempt
// side it traded). The 5-minute step scores each with the unchanged cellCOutcome into `amd_outcome_sides`. Nothing here
// changes a stance, a guardrail, a council call, the EA signal or Omega.
//
// Hash impact: none of this is in ENGINE_CODE (src/ledger-omega4.mjs), and src/ea-signal.mjs is unchanged, so
// ENGINE_CODE_HASH and ENGINE_BEHAVIOUR_HASH stay as they are and neither switch is an era switch: v4 replays each
// recorded signal, so a decision the guard makes WAIT is simply not a signal there either.

import { ZONE_TREND_LEAN } from "./zone-types.mjs";

export const AMD_GUARD_VERSION = "cryptophys.amd-guard.v1";
export const AMD_GUARD_MODES = Object.freeze(["off", "record", "on"]);
/** The guardrail check id, and the reason code of a decision the guard held back (decision.overruled.failed[].check). */
export const AMD_GUARD_CHECK = "amd_manipulation_active";
/** The distribution confirmation agent the corroboration gates in "on" (src/strategy-agents.mjs amdDistribution15r). */
export const AMD_DISTRIBUTION_AGENT = "amd_distribution_15r";
/** Where the rule comes from (no number in it is a price). */
export const AMD_GUARD_RULE = Object.freeze({
  cell: "C",
  study: "scripts/studies/rfc1 (xauusd#798 PR-RFC1)",
  rule: "the AMD state is MANIPULATION with the sweep not reclaimed, in either direction",
  verdict: "hold"
});
/**
 * The outcome the saved R / missed R are read from: each counterfactual block scored on its own, RFC1 Cell C's way
 * (src/amd-guard-step.mjs AMD_OUTCOME_RULE: the Signal Ledger's simulation, net of the default realistic costs).
 */
export const AMD_GUARD_OUTCOME = "rfc1_cell_c_own_net";

const modeOf = (raw) => { const v = String(raw ?? "").trim().toLowerCase(); return AMD_GUARD_MODES.includes(v) ? v : "off"; };
/** Pure: AMD_MANIPULATION_GUARD_MODE ("off" unless "record" or "on"). */
export const amdManipulationGuardMode = (env) => modeOf(env?.AMD_MANIPULATION_GUARD_MODE);
/** Pure: AMD_CORROBORATION_MODE ("off" unless "record" or "on"). */
export const amdCorroborationMode = (env) => modeOf(env?.AMD_CORROBORATION_MODE);
export const AMD_GUARD_SCOPES = Object.freeze(["all", "trend"]);
/** Pure: AMD_GUARD_SCOPE ("all" unless "trend"). */
export const amdGuardScope = (env) => (String(env?.AMD_GUARD_SCOPE ?? "").trim().toLowerCase() === "trend" ? "trend" : "all");
/** Pure: the rule version an "on" record carries: "C" (scope all, the rule as it has been) or "C+scope:trend". */
export const amdGuardRuleVersion = (scope) => (scope === "trend" ? `${AMD_GUARD_RULE.cell}+scope:trend` : AMD_GUARD_RULE.cell);
/** The rule version of an "on" record stored before the scope existed (always scope all). */
export const AMD_GUARD_RULE_VERSION_ALL = AMD_GUARD_RULE.cell;

const sign = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.sign(v) : 0);
const sideWord = (dir) => (dir > 0 ? "BUY" : "SELL");
const sideOfStance = (stance) => (stance === "BUY" ? 1 : stance === "SELL" ? -1 : 0);

/**
 * Pure: RFC1 Cell C on one AMD analysis (analyzeAmd's raw output, or amdReading's summary): MANIPULATION with the sweep
 * not reclaimed. Null, unreadable or any other state: false.
 */
export function manipulationActive(a) {
  if (!a || typeof a !== "object" || a.state !== "MANIPULATION") return false;
  const reclaimed = a.manipulation && typeof a.manipulation === "object" ? a.manipulation.reclaimed === true : a.reclaimed === true;
  return !reclaimed;
}

/** Pure, price-free: the guardrail check of the rule in "on" (pass while inactive). */
export function amdGuardCheck(a) {
  if (!manipulationActive(a)) return { id: AMD_GUARD_CHECK, pass: true, detail: "the AMD phase is not an unreclaimed manipulation" };
  const dir = sign(a.direction);
  const swept = dir > 0 ? "a sell-side sweep below the accumulation" : dir < 0 ? "a buy-side sweep above the accumulation" : "a sweep of the accumulation";
  return { id: AMD_GUARD_CHECK, pass: false, detail: `the AMD phase reads MANIPULATION (${swept}, not reclaimed): no new entry until it reclaims or resolves` };
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * Pure, price-free: the check each side carries in "on" under `scope`, with `trend` the strategy's trend lean
 * (strategy.trend). Scope all, or the rule inactive: amdGuardCheck's one check on both sides (today's object). Scope
 * trend while active: the side with the trend (dir x lean >= ZONE_TREND_LEAN, zone_ahead's rule) passes, noted only;
 * the other side fails; no readable lean, both fail. Returns { long, short, scope, trend_lean, exempt }.
 */
export function amdGuardSideChecks(a, { scope = "all", trend = null } = {}) {
  const c = amdGuardCheck(a);
  const lean = isNum(trend) ? r2(trend) : null;
  if (c.pass || scope !== "trend") return { long: c, short: c, scope: scope === "trend" ? "trend" : "all", trend_lean: scope === "trend" ? lean : null, exempt: [] };
  const read = c.detail.replace(/:\s*no new entry.*$/, "");
  const leanWord = lean === null ? null : `${lean > 0 ? "+" : ""}${lean}`;
  const of = (dir, word) => (lean !== null && dir * lean >= ZONE_TREND_LEAN
    ? { id: AMD_GUARD_CHECK, pass: true, detail: `${read}, but the trend (lean ${leanWord}) is with the ${word}: noted only (AMD guard scope trend)` }
    : c);
  const long = of(1, "long"), short = of(-1, "short");
  return { long, short, scope: "trend", trend_lean: lean, exempt: [...(long.pass ? ["long"] : []), ...(short.pass ? ["short"] : [])] };
}

/**
 * Pure: each side's corroboration from amdInputsOf's signed inputs ({ gmi_absorption, lens_b_sweep }, +1 bullish,
 * -1 bearish, 0 none). corroborated: either input on the side; counter_absorption: the GMI footprint against the side.
 */
export function corroborationSides(corroboration) {
  const gmi = sign(corroboration?.gmi_absorption), lens = sign(corroboration?.lens_b_sweep);
  const of = (dir) => {
    const sources = [...(gmi === dir ? ["gmi_absorption"] : []), ...(lens === dir ? ["lens_b_sweep"] : [])];
    return { corroborated: sources.length > 0, sources, counter_absorption: gmi === -dir };
  };
  return { long: of(1), short: of(-1) };
}

/** Pure, price-free: the counter-absorption caution of a side, or null when there is none. */
export function counterAbsorptionCaution(dir, sides, footprintStatus = null) {
  const s = dir > 0 ? sides?.long : sides?.short;
  if (!s?.counter_absorption) return null;
  const read = typeof footprintStatus === "string" && footprintStatus.trim() ? footprintStatus.trim().toUpperCase() : dir > 0 ? "bearish absorption" : "bullish absorption";
  return `Counter-absorption: the 15m GMI footprint reads ${read} against a ${sideWord(dir)} (opposite-side absorption; AMD corroboration)`;
}

/**
 * Pure: the plans of one side with the Distribution-phase confirmation gated ("on" only): amd_distribution_15r keeps
 * its plan only when the side is corroborated. Returns { plans, dropped } (dropped: the agent id, or null). Any other
 * mode, or a corroborated side, returns the same object untouched.
 */
export function gateDistributionPlans(plans, side, mode) {
  if (mode !== "on" || !plans || !plans[AMD_DISTRIBUTION_AGENT] || side?.corroborated) return { plans, dropped: null };
  const { [AMD_DISTRIBUTION_AGENT]: _dropped, ...rest } = plans;
  return { plans: rest, dropped: AMD_DISTRIBUTION_AGENT };
}

/** Pure, price-free: the AMD analysis as the guard records it. */
function readingOf(a) {
  if (!a || typeof a !== "object") return { state: null, direction: 0, reclaimed: null };
  const reclaimed = a.manipulation && typeof a.manipulation === "object" ? a.manipulation.reclaimed === true : a.state === "MANIPULATION" ? a.reclaimed === true : null;
  return { state: typeof a.state === "string" ? a.state : null, direction: sign(a.direction), reclaimed };
}

/**
 * Pure: decision.amd_guard ("record" or "on"), price-free. `would_block`: the guard holds (on) or would have held
 * (record) a BUY or SELL; `side` that side. In "on" a held decision is a WAIT whose overruled names AMD_GUARD_CHECK.
 */
export function amdGuardRecord({ mode, analysis = null, stance = "WAIT", overruled = null, on = null } = {}) {
  const active = manipulationActive(analysis);
  const heldOn = mode === "on" && Array.isArray(overruled?.failed) && overruled.failed.some((f) => f?.check === AMD_GUARD_CHECK);
  const wanted = heldOn ? overruled.wanted : stance;
  const dir = sideOfStance(wanted);
  const would = active && dir !== 0 && (mode === "record" || heldOn);
  return {
    version: AMD_GUARD_VERSION, mode, rule: AMD_GUARD_RULE.cell, reason: AMD_GUARD_CHECK,
    ...readingOf(analysis), active, analyzed: Boolean(analysis && typeof analysis === "object"),
    would_block: would, applied: would && mode === "on", side: would ? sideWord(dir) : null,
    // "on" only (record and off stay as they were): the scope, its rule version and the otherwise-clean sides.
    ...(mode === "on" ? amdGuardOnPart(on) : {})
  };
}

const SIDE_KEYS = ["long", "short"];
/** Pure, price-free: the "on" part of decision.amd_guard (scope, rule version, the otherwise-clean sides). */
function amdGuardOnPart(on) {
  const scope = on?.scope === "trend" ? "trend" : "all";
  const sides = (v) => (Array.isArray(v) ? SIDE_KEYS.filter((k) => v.includes(k)) : []);
  const cf = Array.isArray(on?.counterfactual) ? on.counterfactual.filter((x) => x && SIDE_KEYS.includes(x.side)).map((x) => ({
    side: x.side, kind: x.kind === "exempt" ? "exempt" : "blocked", basis: x.basis === "decision" || x.basis === "council" ? x.basis : "engine_plan",
    trade: x.trade === true, agent: typeof x.agent === "string" ? x.agent : null, held_by: typeof x.held_by === "string" ? x.held_by : null
  })) : [];
  return {
    scope, rule_version: amdGuardRuleVersion(scope), trend_lean: isNum(on?.trend_lean) ? r2(on.trend_lean) : null,
    exempt_sides: sides(on?.exempt), would_block_sides: sides(on?.would_block_sides), counterfactual: cf
  };
}

/**
 * Pure: the "on" sides worth a counterfactual from the side guardrails ({ long, short }, each { checks }) and the
 * scope's exempt sides: "blocked" when this check is the side's only failing check, "exempt" when the scope let the side
 * through and no check fails. A side failing any other check gives nothing.
 */
export function amdCleanSides(guards, exempt = []) {
  const out = [];
  for (const k of SIDE_KEYS) {
    const checks = Array.isArray(guards?.[k]?.checks) ? guards[k].checks : [];
    const amd = checks.find((c) => c?.id === AMD_GUARD_CHECK);
    if (!amd) continue;
    const failing = checks.filter((c) => c && c.pass === false);
    if (amd.pass === false && failing.length === 1) out.push({ side: k, kind: "blocked" });
    else if (amd.pass === true && failing.length === 0 && exempt.includes(k)) out.push({ side: k, kind: "exempt" });
  }
  return out;
}

/**
 * Pure: decision.amd_corroboration ("record" or "on"), price-free: the inputs, each side, the decision's side, the
 * cautions recorded, the counterfactual block (a BUY or SELL taken against counter-absorption) and the
 * amd_distribution_15r plans split corroborated / uncorroborated (dropped: the sides "on" dropped it on).
 */
export function amdCorroborationRecord({ mode, corroboration = null, footprintStatus = null, stance = "WAIT", distribution = null, dropped = [] } = {}) {
  const sides = corroborationSides(corroboration);
  const dir = sideOfStance(stance);
  const own = dir > 0 ? sides.long : dir < 0 ? sides.short : null;
  const cautions = [counterAbsorptionCaution(1, sides, footprintStatus), counterAbsorptionCaution(-1, sides, footprintStatus)].filter(Boolean);
  const dist = (k, dirK) => (distribution?.[k] ? (sides[k].corroborated ? "corroborated" : "uncorroborated") : dropped.includes(dirK) ? "uncorroborated" : null);
  return {
    version: AMD_GUARD_VERSION, mode,
    footprint_status: typeof footprintStatus === "string" && footprintStatus.trim() ? footprintStatus.trim().toUpperCase() : null,
    gmi_absorption: sign(corroboration?.gmi_absorption), lens_b_sweep: sign(corroboration?.lens_b_sweep),
    long: sides.long, short: sides.short,
    side: dir ? sideWord(dir) : null,
    corroborated: own ? own.corroborated : null,
    counter_absorption: own ? own.counter_absorption : null,
    cautions,
    // The counterfactual block: counter-absorption is never a block, so this is recorded in record and on alike.
    would_block: Boolean(own?.counter_absorption),
    distribution_15r: { long: dist("long", "long"), short: dist("short", "short") },
    ...(dropped.length ? { dropped_15r: [...dropped] } : {})
  };
}
