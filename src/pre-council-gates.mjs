// Pre-council gates (owner 2026-12-03 via the orchestrator: "ini perlu penyesuaian karena masih demo jadi kerjakan sekarang
// saja"): PRE_COUNCIL_GATES_MODE (off | record | on; code default "off", wrangler "record"; FS1 group agents, not an era
// switch). Only the owner flips it to "on".
//
// The execution gates the EA signal applies after the council (src/ea-signal.mjs eaSignal: kill, pause and the event
// blackout as flags the EA honours; the range mode, the cell gate and the strategy arm as gates that take the signal's
// side away) were knowable at the 15m close, before the council was asked. This module reads them at the decision:
//   blackout    the high-impact USD event window in force at the decision (gatedEvents + blackoutWindow: eaSignal's
//               own inputs and window); both sides.
//   kill        EA_SIGNALS_ENABLED "false" or Omega's control "killed" (readControl); both sides.
//   pause       Omega's control "paused"; both sides.
//   arm         (STRATEGY_ARM_MODE "live") the arm state unreadable (both sides), or 1 to 3 strategies armed and none of a
//               side's candidate strategies armed (that side).
//   range_mode  (trading mode "range") the 1H regime not ranging (both sides: range_breakout), or no range strategy among
//               a side's candidates (that side: range_mode_agent); applyRangeMode's rule.
//   cell_gate   (RANGE_CELL_GATE not "off"; "trend" as the EA's, CGE2) every candidate strategy of a side is a range strategy and applyCellGate, the
//               EA's own rule over the same inputs (the H4/D1 trend, the plan learner's cells under the owner's bar, the
//               probation), takes the side away for each of them. A side with any other candidate is left to the EA.
// A side's candidates are the strategies decide() can trade on it: with strategy execution the consensus' speakers with a
// plan (only the armed ones while 1 to 3 are armed), else the live agent plans and the default agent's.
//
// "record": no behaviour change. The decision records `pre_gates` (price-free): each gate's state, the checks each side
// would get, `would_hold` (the gate ids) for a BUY or SELL decided while a gate would hold its side, and
// `council_call_would_skip` when "on" would not have asked the council.
// "on": a gate that holds adds its failing check (PRE_GATE_CHECKS) to the affected side's guardrails before the council,
// with a plain-words detail; with both sides closed the council is not asked (COUNCIL_SKIP_BLOCKED's skip), and the
// decision is WAIT, its message naming the gate. The EA signal's own gates are untouched: they stay the last line.
// "off": nothing is read or added.
import { gatedEvents } from "./econ-calendar.mjs";
import { applyCellGate, htfAt, loadHtfBars, structureAt, probationFrom, PROBATION_KEY, cellGateOf, regateCells, isRanging, RANGE_GATED_AGENTS } from "./htf-cells.mjs";
import { readPlanLearning } from "./plan-learning.mjs";
import { strategyArmMode } from "./strategy-arm.mjs";
import { DEFAULT_AGENT } from "./strategy-agents.mjs";

export const PRE_COUNCIL_GATES_MODES = Object.freeze(["off", "record", "on"]);
/** PRE_COUNCIL_GATES_MODE: "off" unless set to "record" or "on" (the code default is off; wrangler sets record). */
export const preCouncilGatesMode = (env) => { const v = String(env?.PRE_COUNCIL_GATES_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
/** The gates, in the order a side's checks get them. */
export const PRE_GATE_IDS = Object.freeze(["kill", "pause", "blackout", "arm", "range_mode", "cell_gate"]);
/** The guardrail check id each gate adds under "on" (beside guardrailsFor's own, as PR-RFC2a's amd_manipulation_active). */
export const PRE_GATE_CHECKS = Object.freeze({ kill: "pre_kill", pause: "pre_pause", blackout: "pre_blackout", arm: "pre_arm", range_mode: "pre_range_mode", cell_gate: "pre_cell_gate" });
export const PRE_GATE_CHECK_IDS = Object.freeze(PRE_GATE_IDS.map((g) => PRE_GATE_CHECKS[g]));
/** The gates that do not depend on the trading mode or the side (the mode shadows get them too). */
export const PRE_GATES_BOTH_SIDES = Object.freeze(["kill", "pause", "blackout"]);

const SIDES = ["long", "short"];
const sideWord = (k) => (k === "long" ? "BUY" : "SELL");

/** Pure: the strategies decide() can trade on a side of `guards` (see the header). */
export function sideCandidates(guards, k) {
  const g = guards?.[k];
  if (!g) return [];
  const hasPlan = (id) => Boolean(g.plans?.[id]?.plan);
  let ids;
  if (guards.strategy_execution === true) ids = ((guards.consensus?.[k]) || []).map((x) => x?.id).filter((id) => typeof id === "string" && hasPlan(id));
  else ids = [...Object.entries(g.plans || {}).filter(([, a]) => a?.status === "live" && a.plan).map(([id]) => id), ...(g.plan ? [DEFAULT_AGENT] : [])];
  const armed = guards.arms?.mode === "live" && Array.isArray(guards.arms.ids) ? guards.arms.ids : [];
  if (armed.length) ids = ids.filter((id) => armed.includes(id));
  return [...new Set(ids)];
}

/**
 * Pure: each gate's state and the checks each side would get.
 * `facts`: { kill, killSource, paused, blackout, blackoutReason, tradingMode, regime, arms (null unless the arm is live),
 * cellGate (false when RANGE_CELL_GATE is off), cellInputs ({ htf, cells, structure, probation } or null) }.
 * Returns { gates: { <id>: { hold, sides?, detail } }, checks: { long: [check], short: [check] } }; a check is
 * { id, pass: false, detail }.
 */
export function preCouncilGates(guards, facts = {}) {
  const gates = {};
  const checks = { long: [], short: [] };
  const hold = (id, sides, detail) => { gates[id] = { hold: true, sides, detail }; for (const k of sides) checks[k].push({ id: PRE_GATE_CHECKS[id], pass: false, detail }); };
  const clear = (id, detail) => { gates[id] = { hold: false, sides: [], detail }; };
  if (facts.kill) hold("kill", SIDES, `the EA is killed (${facts.killSource === "env" ? "EA_SIGNALS_ENABLED is false" : "Omega's kill switch"}): no entry is executed`);
  else clear("kill", "the EA is not killed");
  if (facts.paused && !facts.kill) hold("pause", SIDES, "Omega paused the EA: no new entry is executed");
  else clear("pause", "the EA is not paused");
  if (facts.blackout) hold("blackout", SIDES, `the event blackout is in force (${String(facts.blackoutReason || "a high-impact USD event").slice(0, 160)}): the EA enters nothing`);
  else clear("blackout", facts.blackoutRead === false ? "the event calendar could not be read: no blackout assumed, as the EA does" : "no high-impact USD event window is in force");
  const cand = { long: sideCandidates(guards, "long"), short: sideCandidates(guards, "short") };
  // The strategy arm (STRATEGY_ARM "live" only, as the EA's applyArmGate).
  const arms = facts.arms ?? null;
  if (!arms) clear("arm", "the strategy arm is not live");
  else if (arms.known === false) hold("arm", SIDES, "the strategy arm state could not be read: the EA takes no entry");
  else {
    const ids = Array.isArray(arms.ids) ? arms.ids : [];
    const unarmed = ids.length ? SIDES.filter((k) => !sideCandidates({ ...guards, arms: { mode: "live", ids: [] } }, k).some((id) => ids.includes(id))) : [];
    if (unarmed.length) hold("arm", unarmed, `no armed strategy (${ids.join(", ")}) has a plan on the ${unarmed.map(sideWord).join(" and ")} side`);
    else clear("arm", ids.length ? `an armed strategy (${ids.join(", ")}) has a plan on each side` : "AUTO: no strategy is armed, every strategy may trade");
  }
  // The range mode (applyRangeMode's rule) in the "range" trading mode only.
  if (facts.tradingMode !== "range") clear("range_mode", "the trading mode is not range");
  else if (!isRanging(facts.regime ?? null)) hold("range_mode", SIDES, `range mode: the 1H regime is ${facts.regime ?? "unknown"}, not ranging (a breakout): no range trade`);
  else {
    const none = SIDES.filter((k) => !cand[k].some((id) => RANGE_GATED_AGENTS.includes(id)));
    if (none.length) hold("range_mode", none, `range mode: no range strategy (${RANGE_GATED_AGENTS.join(" or ")}) has a plan on the ${none.map(sideWord).join(" and ")} side`);
    else clear("range_mode", "range mode: a range strategy has a plan on each side");
  }
  // The cell gate (applyCellGate, the EA's rule) where every candidate of a side is a range strategy.
  if (facts.cellGate === false) clear("cell_gate", "RANGE_CELL_GATE is off");
  else {
    const held = [];
    const why = {};
    for (const k of SIDES) {
      const ids = cand[k];
      if (!ids.length || !ids.every((id) => RANGE_GATED_AGENTS.includes(id)) || !facts.cellInputs) continue;
      const reasons = ids.map((id) => applyCellGate({ signal_id: "pre", side: sideWord(k), trade_agent: id }, facts.cellInputs)).map((s) => (s.side === "NONE" ? s.awaiting_reason : null));
      if (reasons.every(Boolean)) { held.push(k); why[k] = ids.map((id, i) => `${id} ${reasons[i]}`).join(", "); }
    }
    if (held.length) hold("cell_gate", held, `the range strategies' cell gate holds the ${held.map((k) => `${sideWord(k)} side (${why[k]})`).join(" and the ")}`);
    else clear("cell_gate", "no side whose every candidate is a range strategy held by its cell");
  }
  return { gates, checks };
}

/** Whether the cell gate could hold a side (every candidate a range strategy): its inputs are read only then. */
export function needsCellInputs(guards) {
  return SIDES.some((k) => { const ids = sideCandidates(guards, k); return ids.length > 0 && ids.every((id) => RANGE_GATED_AGENTS.includes(id)); });
}

/**
 * The facts at the decision (never throws): the same reads eaSignal makes. `tradingMode` and `regime` come from the
 * decision. `readers` replace the reads in tests.
 */
export async function preCouncilFacts(env, { now = Date.now(), guards = null, tradingMode = null, regime = null, readers = {} } = {}) {
  // ea-signal imports decision-engine, which imports this module: read lazily, so the graph has no cycle at load.
  const { readControl, blackoutWindow, rangeCellGateMode } = await import("./ea-signal.mjs");
  const envKill = String(env?.EA_SIGNALS_ENABLED ?? "true").trim().toLowerCase() === "false";
  let control = { mode: "active" };
  try { control = await (readers.control ?? readControl)(env); } catch { control = { mode: "active" }; }
  const kill = envKill || control?.mode === "killed";
  let blackout = false, blackoutReason = null, blackoutRead = true;
  try {
    const { beforeMs, afterMs } = blackoutWindow(env);
    const events = await (readers.events ?? gatedEvents)(env, { now });
    const active = (Array.isArray(events) ? events : []).filter((e) => {
      const t = Date.parse(e?.time ?? e?.date ?? e?.datetime ?? e?.start ?? "");
      return Number.isFinite(t) && now >= t - beforeMs && now <= t + afterMs;
    });
    if (active.length) { blackout = true; blackoutReason = active.map((e) => e.title ?? e.event ?? e.name ?? "high-impact USD event").join("; ").slice(0, 160); }
  } catch { blackout = false; blackoutRead = false; }
  const arms = strategyArmMode(env) === "live" ? (guards?.arms ?? { known: false, mode: "live", ids: [] }) : null;
  const cellMode = rangeCellGateMode(env);
  const cellGate = cellMode !== "off";
  let cellInputs = null;
  if (cellGate && needsCellInputs(guards)) {
    try {
      let probation = null;
      try { probation = probationFrom((await env?.SIGNAL_CACHE?.get?.(PROBATION_KEY)) ?? null); } catch { probation = probationFrom(null); }
      const [bars, state] = await Promise.all([(readers.htfBars ?? loadHtfBars)(env), (readers.planLearning ?? readPlanLearning)(env)]);
      cellInputs = { htf: htfAt(bars, now), cells: regateCells(Array.isArray(state?.cells) ? state.cells : [], cellGateOf(env)), structure: structureAt(bars, now), probation, ...(cellMode === "trend" ? { mode: cellMode } : {}) };
    } catch { cellInputs = null; }
  }
  return { kill, killSource: envKill ? "env" : kill ? "omega" : "", paused: control?.mode === "paused", blackout, blackoutReason, blackoutRead, tradingMode, regime, arms, cellGate, cellInputs };
}

/** Pure: the held gate ids of a side. */
const heldOn = (r, k) => PRE_GATE_IDS.filter((id) => r.gates[id]?.hold && r.gates[id].sides.includes(k));

/**
 * Pure: "on" — the holds join the sides' guardrails (a copy of `guards`, each held side not allowed). Other modes:
 * `guards` itself.
 */
export function withPreGateChecks(guards, r, mode) {
  if (mode !== "on" || !r) return guards;
  const out = { ...guards };
  for (const k of SIDES) {
    if (!r.checks[k].length || !guards?.[k]) continue;
    out[k] = { ...guards[k], checks: [...(guards[k].checks || []), ...r.checks[k]], allowed: false };
  }
  return out;
}

/** Pure: the side-independent holds only (kill, pause, blackout), for the mode shadows. */
export function bothSidesOnly(r) {
  if (!r) return r;
  const keep = new Set(PRE_GATES_BOTH_SIDES.map((id) => PRE_GATE_CHECKS[id]));
  return { gates: r.gates, checks: { long: r.checks.long.filter((c) => keep.has(c.id)), short: r.checks.short.filter((c) => keep.has(c.id)) } };
}

/**
 * Pure: the decision's `pre_gates` stamp (price-free). `before`: the guards as guardrailsFor and assess left them (each
 * side's allowed without the pre-gates); `stance`: the decision's; `councilSkipped`: the council was not asked.
 */
export function preGatesStamp(r, { mode, before, stance, councilSkipped = false, skipEnabled = false } = {}) {
  if (!r || mode === "off") return null;
  const held = { long: heldOn(r, "long"), short: heldOn(r, "short") };
  const k = stance === "BUY" ? "long" : stance === "SELL" ? "short" : null;
  const open = (s) => Boolean(before?.[s]?.allowed) && !held[s].length;
  const gates = Object.fromEntries(PRE_GATE_IDS.map((id) => [id, { hold: Boolean(r.gates[id]?.hold), sides: r.gates[id]?.sides ?? [], detail: String(r.gates[id]?.detail ?? "").slice(0, 240) }]));
  return {
    mode, gates, held,
    // A BUY or SELL decided while a gate would hold its side (record; under on such a side is closed before the council).
    would_hold: k && held[k].length ? held[k] : null,
    // The council call "on" removes: today it is asked (not skipped) while no side would stay open. COUNCIL_SKIP_BLOCKED
    // off keeps asking under on too.
    council_call_would_skip: Boolean(skipEnabled) && !councilSkipped && mode === "record" && !open("long") && !open("short") && (held.long.length > 0 || held.short.length > 0),
    applied: mode === "on" && (held.long.length > 0 || held.short.length > 0)
  };
}

/** Pure: the message line under "on" when a gate held a side (null otherwise). */
export function preGatesLine(stamp) {
  if (!stamp?.applied) return null;
  const parts = PRE_GATE_IDS.filter((id) => stamp.gates?.[id]?.hold).map((id) => `${id.replace("_", " ")} (${stamp.gates[id].sides.map(sideWord).join(", ")})`);
  return parts.length ? `Pre-council gate: ${parts.join("; ")} held before the council.` : null;
}
