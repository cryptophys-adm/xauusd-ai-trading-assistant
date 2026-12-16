// Execution › Gating (owner 2026-12-02: "visualisasi kartu panel gating di Nexus > Execution > Gating"; the owner-approved
// mockup "Gating", phase 1). Pure: the page's node catalogue in the order the code applies its rules (the witnesses, the
// decision guardrails in guardrailsFor's order, the council and the stance, the execution gates in eaSignal's order, the
// result and Omega), each node's result read from GET /api/gating (src/gating-view.mjs: nothing is recomputed here), the
// thresholds per mode, the switch or setting behind each node with where it changes, and the owner's controls: each one
// an existing write path of the Omega Worker, never a new route (PR-G2.2 added POST /omega/api/council-knobs on the Omega
// Worker itself, PR-G2.3 POST /omega/api/room-pin; this page only posts to them). No React here.
import { noVenue } from "./format";
import { arr, num, obj, str } from "./intel";
import { gmt7ClockOf, utcClockOf } from "./entryZone";
import { amdMetricsLine, amdOnCleanLine, amdMetricsOf, FS_PATH, postSwitch, type PostResult, type SwitchValue } from "./featureSwitches";
import type { Tone } from "./tokens";

/**
 * The council prompt states a fixed share_needed_above of 0.5 (src/decision-engine.mjs QUORUM_MIN, the council's
 * evidence) while the quorum guardrail asked the mode's quorum_min: a known mismatch, fixed by PR 802 (merged: the evidence
 * now states the mode's quorum_min and lean). Off: the quorum node's warning chip is gone.
 */
export const QUORUM_PROMPT_MISMATCH = false;

// ---------------------------------------------------------------- stages and nodes

export type StageId = "witnesses" | "guardrails" | "council" | "gates" | "result";
export const STAGES: { id: StageId; n: string; title: string; hint: string }[] = [
  { id: "witnesses", n: "1", title: "Signal sources", hint: "Each signal source's live decision and directional score (−1 to +1) with its weight in the weighted vote. Weights are auto-tuned; LIQUIDITY is lens B's card for the council only and never counts." },
  { id: "guardrails", n: "2", title: "Decision guardrails", hint: "In guardrailsFor's order; every check runs on both sides and a side is allowed only when all of them pass." },
  { id: "council", n: "3", title: "Council and stance", hint: "The AI council decides inside the guardrails; the confidence floor and the strategy agents can still hold a BUY or SELL back to WAIT." },
  { id: "gates", n: "4", title: "Execution gates", hint: "In the order src/ea-signal.mjs applies them to the signal the EA reads. Kill, pause and the event blackout are flags the EA honours, shown on the Omega node." },
  { id: "result", n: "5", title: "Result and Omega", hint: "What the decision says, what the EA receives, and Omega's own settings for an allowed signal." }
];

/** The guardrail nodes, in guardrailsFor's order (test: every check id the code can emit has a node here). */
export const GUARD_IDS = ["market_open", "fresh", "quorum", "no_veto", "levels", "reward", "zone_ahead", "smc_zone_ahead", "room", "room_liquidity"] as const;
export const COUNCIL_IDS = ["allowed", "council", "confidence", "stance", "smc_confirm", "harmonic_prz", "harmonic_nav"] as const;
/**
 * PR-RFC2a: the AMD guard (RFC1 Cell C; in on its check amd_manipulation_active joins both sides' guardrails, added by
 * assess, not guardrailsFor) and the AMD corroboration (a caution for the council), drawn beside the guardrails.
 */
export const AMD_IDS = ["amd_guard", "amd_corroboration"] as const;
/**
 * The pre-council gates (src/pre-council-gates.mjs, PRE_COUNCIL_GATES_MODE): the EA signal's gates knowable at the close,
 * read before the council; in on their pre_* checks join the held side's guardrails (added by runDecisionEngine, not
 * guardrailsFor), so they are drawn beside the guardrails, not among GUARD_IDS.
 */
export const PRE_IDS = ["pre_council_gates"] as const;
/** The check ids the pre-council gates add in on. */
export const PRE_CHECK_IDS = ["pre_kill", "pre_pause", "pre_blackout", "pre_arm", "pre_range_mode", "pre_cell_gate"] as const;
/**
 * ICT setup layer (src/ict-setup.mjs, ICT_SETUP_MODE): the 15m ICT setup read as confirmation and context, beside the
 * guardrails. Never a check: in on it is a caution (a plan against a live setup) or a confluence note for the council.
 * The MSS witness (src/mss-witness.mjs, MSS_WITNESS_MODE) beside it: the newest structure shift per timeframe, a quorum
 * witness at its fitted weight (0: the 2026-12-03 study found no significant value); record keeps the readings and
 * the counterfactual (the per-timeframe table, would_change).
 */
export const ICT_IDS = ["ict_setup", "mss_witness"] as const;
/** The execution gates, in eaSignal's order (src/gating-view.mjs GATING_GATES). */
export const GATE_IDS = ["entry_trigger", "grid_adapt", "range_mode", "cell_gate", "arm_gate"] as const;
export const RESULT_IDS = ["final", "omega"] as const;
/** The flags on the Omega node's side band (clickable for their own panel). */
export const FLAG_IDS = ["flag_control", "flag_blackout"] as const;
/** The witnesses before a decision is read, in witnessCards' order (src/decision-engine.mjs), then lens B's card. */
// SW1b: one MACRO witness card (the macro room and the dollar and yields, card label "Macro"); the weight rows keep a key per
// part (MACRO the room, MACRO_DRIVERS the dollar and yields), and MACRO_DRIVERS keeps its label for them and for older records.
export const WITNESS_KEYS = ["D1", "H4", "H1", "M15", "NEWS", "MACRO", "STRATEGY", "STRATEGY_AGENTS", "KEY_LEVELS", "REGIME", "TREND_TF", "CALENDAR", "SESSION"] as const;
const WITNESS_LABEL: Record<string, string> = { D1: "Daily room", H4: "4H room", H1: "1H room", M15: "15m room", NEWS: "News Daily", MACRO: "Macro room", STRATEGY: "Strategy", STRATEGY_AGENTS: "Strategy agents", KEY_LEVELS: "Key levels", REGIME: "Regime", TREND_TF: "Trend TF", MACRO_DRIVERS: "Macro drivers", MACRO_CALENDAR: "Macro: calendar", TECH_STRUCTURE: "Technical: structure", TECH_LIQUIDITY: "Technical: liquidity", TECH_AMD: "Technical: AMD", TECH_PATTERNS: "Technical: patterns", TECH_HARMONICS: "Technical: harmonics", TECHNICAL: "Technical", CALENDAR: "Calendar", SESSION: "Session", LIQUIDITY: "Liquidity (lens B)" };

/** Where a read-only knob changes (the rulings' three words, plus the two existing pages a row already has). */
export type Where = "config" | "knob" | "auto" | "fs1_page" | "omega_page";
export const WHERE_TEXT: Record<Where, string> = {
  config: "config: changes via PR",
  knob: "council knob (owner or proposal → shadow)",
  auto: "auto-tuned (phase 2)",
  fs1_page: "FS1: changes on Master Switch",
  omega_page: "Omega setting: changes on the Omega page"
};
export const WHERE_HINT: Record<Where, string> = {
  config: "A constant in the code or a Worker variable in wrangler.jsonc: no owner control; it changes through a reviewed PR.",
  knob: "A council knob (src/council-knobs.mjs). The owner sets it here (Gating phase 2, PR-G2.2): a preview with its shadow evidence, then a confirm; it goes back by itself after 5 losing trades while the net since the write is below 0R, and the tuner never rolls it back. Without the owner it changes through a council proposal accepted on Call for Councils and its shadow test, which goes live and rolls back by itself.",
  auto: "Tuned by the system itself; read only here. An owner override is a phase 2 proposal.",
  fs1_page: "An FS1 switch the owner changes on the Master Switch page; shown read only here.",
  omega_page: "One of Omega's own settings, changed on the Omega page; shown read only here."
};

/** An owner control: each an existing route of the Omega Worker (CONTROL_ROUTES). */
export type Control =
  | { kind: "fs1"; key: string }
  | { kind: "omega"; key: "be_commission_per_lot" | "be_slippage_points" }
  | { kind: "control" }
  | { kind: "trading_mode" }
  | { kind: "strategy_arm" }
  | { kind: "knob"; id: string }
  | { kind: "room_pin"; mode: string };
export type ControlKind = Control["kind"];
/** The one route and method of each control kind (test: each control posts only here). */
export const CONTROL_ROUTES: Record<ControlKind, { method: "POST"; path: string; read?: string }> = {
  fs1: { method: "POST", path: FS_PATH },
  omega: { method: "POST", path: "/omega/api/settings" },
  control: { method: "POST", path: "/omega/api/control" },
  trading_mode: { method: "POST", path: "/omega/api/trading-mode" },
  strategy_arm: { method: "POST", path: "/omega/api/strategy-arm", read: "/omega/api/strategy-arm" },
  knob: { method: "POST", path: "/omega/api/council-knobs" },
  room_pin: { method: "POST", path: "/omega/api/room-pin" }
};

export type Setting = { k: string; v: string; where?: Where; control?: Control; era?: boolean; ev?: boolean };
export type ModeRow = { mode: string; value: string; where: Where };
export type NodeDef = {
  id: string; stage: StageId; title: string; code: string;
  /** The rule in one line (the node card). */
  rule: string;
  /** The rule in full (the side panel). */
  full: string;
  source: string;
  /** The per-mode table of the side panel, when the threshold depends on the mode. */
  modes?: (g: any) => ModeRow[];
  /** The node card's one threshold line for a mode. */
  threshold?: (g: any, mode: string) => string | null;
  settings: (g: any) => Setting[];
};

const MODES = ["scalp", "intraday", "swing", "range"] as const;
export const MODE_LIST: string[] = [...MODES];
const tmode = (g: any, m: string) => obj(obj(obj(g?.thresholds)?.modes)?.[m]);
const pctText = (x: unknown) => (num(x) ? `${Math.round(x * 100)}%` : "—");
const rText = (x: unknown) => (num(x) ? `${Number(x.toFixed(2))}R` : "—");
const fixed = (x: unknown, d = 2) => (num(x) ? x.toFixed(d) : "—");
const sw = (g: any, key: string): any => arr(g?.switches).find((r: any) => r?.key === key) ?? null;
const swValue = (g: any, key: string) => { const r = sw(g, key); return Array.isArray(r?.value) ? r.value.join(",") : str(r?.value) ?? "—"; };
/**
 * CGE1: the Cell gate node's rows for each range cell both ways (GET /api/gating cell_evidence, null while
 * CELL_GATE_EVIDENCE_MODE is off): its live record and its record with every decision's range plans, each with its status.
 */
export function cellEvidenceRows(g: any): { k: string; v: string }[] {
  const ev = obj(g?.cell_evidence);
  if (!ev) return [];
  const bar = num(obj(ev.bar)?.min_setups) ? obj(ev.bar)?.min_setups : "—";
  const part = (x: any) => { const o = obj(x); return `${num(o?.setups) ? o?.setups : 0}/${bar} ${str(o?.status) ?? "—"}${num(o?.mean_r) ? ` ${o.mean_r >= 0 ? "+" : ""}${fixed(o.mean_r)}R` : ""}`; };
  const head = { k: "cell gate reads", v: str(ev.gate_reads) === "live+range_all" ? "live + every decision's range plans" : "live setups only" };
  return [head, ...arr(ev.cells).map((c: any) => ({ k: `${str(c?.agent) ?? "?"} ${str(c?.side) ?? "?"} (${str(c?.context) ?? "?"})`, v: `live ${part(c?.live)} · with all plans ${part(c?.with_range_all)}` }))];
}
const cfg = (g: any, key: string) => { const v = obj(g?.config)?.[key]; return v == null ? "—" : String(v); };
const om = (g: any, key: string) => { const v = obj(obj(g?.omega)?.values)?.[key]; return v == null ? "—" : String(v); };
/** RRR-2 (RFC2c): min_entry_rrr_by_mode in words ("scalp 1.5, swing 2.5"; null: off). */
const omByMode = (g: any) => { const v = obj(obj(obj(g?.omega)?.values)?.min_entry_rrr_by_mode); const set = v ? MODES.filter((m) => num(v[m])) : []; return set.length ? set.map((m) => `${m} ${Number(v![m]).toFixed(1)}`).join(", ") : "off"; };
const knobWhere = (m: string, kind: "quorum" | "rrr") => (kind === "quorum" ? (m === "range" ? "config" : "knob") : (m === "intraday" || m === "swing" ? "knob" : "config")) as Where;
const inForce = (g: any) => str(obj(g?.thresholds)?.mode_in_force) ?? str(obj(g?.decision)?.trading_mode) ?? "intraday";
const ROUTES_TEXT = "an existing owner route of the Omega Worker";
/**
 * PR-G2.2: a council knob's setting line. An owner control when /api/gating marks the knob owner_write (the six of
 * OWNER_KNOB_IDS), else read only as before; the value says who set it.
 */
/**
 * PR-G2.3: the room guardrail's value for a mode, an owner control (the pin) when /api/gating carries room_atr_modes and
 * room_pin.owner_write; else read only as before (learned 0.5–1.5).
 */
function roomSetting(g: any, mode: string): Setting {
  const r = roomOf(g, mode);
  if (!r) return { k: "room ATR", v: num(obj(g?.decision)?.room_atr) ? `${obj(g?.decision)?.room_atr} (learned 0.5–1.5)` : "learned 0.5–1.5", where: "auto" };
  const v = `${roomText(r.value)} · ${ROOM_SOURCE_WORD[r.source]}`;
  return r.ownerWrite && !r.frozen ? { k: `room ATR · ${mode}`, v, control: { kind: "room_pin", mode } } : { k: `room ATR · ${mode}`, v, where: r.frozen ? "config" : "auto" };
}
function knobSetting(g: any, id: string, v: string): Setting {
  const k = knobOf(g, id);
  const by = k?.set_by === "owner" ? " · owner" : k?.set_by === "tuner" ? " · tuner" : "";
  return k?.ownerWrite ? { k: id, v: `${v}${by}`, control: { kind: "knob", id } } : { k: id, v: `${v}${by}`, where: "knob" };
}

export const NODES: NodeDef[] = [
  { id: "market_open", stage: "guardrails", title: "Market open", code: "market_open", rule: "No entry while the gold market is closed.",
    full: "The session at the bar's close (the market inputs' session, else the session clock at the decision). A BUY or SELL needs the market open; the same check on both sides.",
    source: "decision-engine.mjs · guardrailsFor", threshold: () => "same in every mode",
    settings: () => [{ k: "session clock", v: "market-hours.mjs", where: "config" }] },
  { id: "fresh", stage: "guardrails", title: "Rooms current", code: "fresh", rule: "The 15m and 1H rooms are available and not stale.",
    full: "Both the 15m and the 1H signal cards must be available and not stale. A room is stale once its last bar is older than its own staleness rule.",
    source: "decision-engine.mjs · guardrailsFor", threshold: () => "same in every mode",
    settings: () => [{ k: "rooms read", v: "15m and 1H", where: "config" }] },
  { id: "quorum", stage: "guardrails", title: "Weighted majority rule", code: "quorum", rule: "More than the mode's share of the signal sources' weight points this way.",
    full: "Passes when the side's share of the directional signal source weight is above the mode's quorum_min, or when the weighted average score is at least the mode's score threshold in that direction and the side's share beats the other side's (decision-engine.mjs: scoreDir ≥ LEAN and share > opposing). Neutral signal sources (|score| under 0.15) are left out of the shares. A signal source's weight decays 0.9 per hour of its age.",
    source: "decision-engine.mjs · guardrailsFor, quorumOf",
    modes: (g) => MODES.map((m) => ({ mode: m, value: `> ${pctText(tmode(g, m)?.quorum_min)} · or score ≥ ${fixed(tmode(g, m)?.lean)}`, where: knobWhere(m, "quorum") })),
    threshold: (g, m) => `> ${pctText(tmode(g, m)?.quorum_min)} or score ≥ ${fixed(tmode(g, m)?.lean)}`,
    settings: (g) => [
      inForce(g) === "range" ? { k: "decision.quorum_min.range", v: fixed(tmode(g, "range")?.quorum_min), where: "config" } : knobSetting(g, `decision.quorum_min.${inForce(g)}`, fixed(tmode(g, inForce(g))?.quorum_min)),
      { k: "signal source weights", v: str(obj(g?.decision)?.weights_id) ?? str(obj(g?.decision)?.weights_source) ?? "—", where: "auto" },
      // RFC2c: in scalp the Daily room weighs at most what the 15m room weighs.
      { k: "SCALP_HORIZON_WEIGHTS_MODE", v: swValue(g, "SCALP_HORIZON_WEIGHTS_MODE"), where: "fs1_page" },
      { k: "GLOBAL_DECISION_WEIGHTED", v: cfg(g, "GLOBAL_DECISION_WEIGHTED"), where: "config" }
    ] },
  { id: "no_veto", stage: "guardrails", title: "No veto", code: "no_veto", rule: "None of the strategy engine's vetoes for this side.",
    full: "riskChecks on the 1H snapshot, news, macro and calendar. A veto blocks the side; a caution (a GMI and Prophet conflict, a closed GMI gate, a high-impact USD event) never blocks. The vetoes: Prophet's ruthless cut loss on the 1H chart blocks a long; the GMI verdict −3 blocks a long and +3 a short (1H); in swing mode a composite sentiment at −0.6 or further against the trade. Since Gating phase 2 (PR-G2.6) the owner can take each veto off on Risk Gates › Setup (STRATEGY_VETOES_OFF, one toggle per veto; an emergency stop: the key typed; it restarts the mode evidence); a veto taken off no longer blocks and is named in the decision's waived_vetoes. The −0.6 threshold stays code.",
    source: "strategy-engine.mjs · riskChecks",
    modes: () => MODES.map((m) => ({ mode: m, value: m === "swing" ? "Prophet, GMI, composite ≤ −0.6" : "Prophet, GMI", where: "config" as Where })),
    threshold: (_g, m) => (m === "swing" ? "3 vetoes (swing adds the sentiment veto)" : "2 vetoes"),
    settings: (g) => [{ k: "STRATEGY_VETOES_OFF (vetoes on)", v: swValue(g, "STRATEGY_VETOES_OFF"), control: { kind: "fs1", key: "STRATEGY_VETOES_OFF" }, ev: sw(g, "STRATEGY_VETOES_OFF")?.restarts_mode_evidence === true }, { k: "sentiment threshold", v: "−0.6", where: "config" }] },
  { id: "levels", stage: "guardrails", title: "Key-level plan", code: "levels", rule: "A plan from the Key Level Agent's zones, never a model price.",
    full: "The side's plan from the strategy's key zones (planForDirection), aimed by zone type when Z2b's rules are on. No plan (price, 1H range or zones missing) fails the side. With TP1_KEY_ZONE_MODE on, TP1 is the nearest key zone ahead that pays at least TP1_MIN_R (1R by default; the owner sets 0.8 to 1.5 in steps of 0.1, an FS1 row that restarts the mode evidence). The detail names the zones in words; their prices stay off this page.",
    source: "decision-engine.mjs · guardrailsFor · planForDirection", threshold: (g, m) => (m === "scalp" ? "scalp aims at the nearest level" : `TP1 at least ${rText(obj(g?.thresholds)?.tp1_min_r ?? 1)}`),
    settings: (g) => [
      { k: "TP1_KEY_ZONE_MODE", v: swValue(g, "TP1_KEY_ZONE_MODE"), control: { kind: "fs1", key: "TP1_KEY_ZONE_MODE" }, ev: sw(g, "TP1_KEY_ZONE_MODE")?.restarts_mode_evidence === true },
      { k: "TP1_MIN_R", v: swValue(g, "TP1_MIN_R"), control: { kind: "fs1", key: "TP1_MIN_R" }, ev: sw(g, "TP1_MIN_R")?.restarts_mode_evidence === true },
      // RFC2c: the stop moved beyond an open liquidity pool (on), or the would-be move recorded (record).
      { k: "SL_LIQUIDITY_BUFFER_MODE", v: swValue(g, "SL_LIQUIDITY_BUFFER_MODE"), where: "fs1_page" }
    ] },
  { id: "reward", stage: "guardrails", title: "Reward", code: "reward", rule: "At least the mode's reward-to-risk to the best target.",
    full: "Intraday, swing and range: the best of TP1 and TP2 must pay at least the mode's min_rrr. Scalp: the target is the nearest key level ahead, with no reward minimum; TP1-KZ still asks TP1 to pay at least TP1_MIN_R (1R by default) in every mode.",
    source: "decision-engine.mjs · guardrailsFor · MODE_THRESHOLDS",
    modes: (g) => MODES.map((m) => ({ mode: m, value: m === "scalp" ? "nearest key level, no minimum" : `≥ ${rText(tmode(g, m)?.min_rrr)}`, where: knobWhere(m, "rrr") })),
    threshold: (g, m) => (m === "scalp" ? "nearest key level" : `≥ ${rText(tmode(g, m)?.min_rrr)}`),
    settings: (g) => [
      knobWhere(inForce(g), "rrr") === "knob" ? knobSetting(g, `decision.min_rrr.${inForce(g)}`, fixed(tmode(g, inForce(g))?.min_rrr, 1)) : { k: `decision.min_rrr.${inForce(g)}`, v: inForce(g) === "scalp" ? "none" : fixed(tmode(g, inForce(g))?.min_rrr, 1), where: "config" },
      { k: "TP1_MIN_R", v: swValue(g, "TP1_MIN_R"), control: { kind: "fs1", key: "TP1_MIN_R" }, ev: sw(g, "TP1_MIN_R")?.restarts_mode_evidence === true }
    ] },
  { id: "zone_ahead", stage: "guardrails", title: "Zone ahead", code: "zone_ahead", rule: "No trade into a decisive opposing zone inside the room it needs.",
    full: "Z2: the plan's recorded opposing zone ahead. trend: fails when the room to a decisive opposing zone is short of max(1R, 0.75 ATR 1H) and the trend is not with the trade; all: fails on any short room, with-trend too (owner-set only). record and off are config only. The check is in the guardrails only while ZONE_PRIORITY is on and the zones are typed.",
    source: "zone-types.mjs · zoneAheadCheck", threshold: (g) => { const n = obj(obj(g?.thresholds)?.zone_ahead_need); return `room ≥ max(${num(n?.r) ? n?.r : 1}R, ${num(n?.atr) ? n?.atr : 0.75} ATR 1H)`; },
    settings: (g) => [
      { k: "ZONE_AHEAD_MODE", v: swValue(g, "ZONE_AHEAD_MODE"), control: { kind: "fs1", key: "ZONE_AHEAD_MODE" }, ev: true },
      { k: "ZONE_PRIORITY", v: swValue(g, "ZONE_PRIORITY"), control: { kind: "fs1", key: "ZONE_PRIORITY" }, ev: sw(g, "ZONE_PRIORITY")?.restarts_mode_evidence === true }
    ] },
  { id: "smc_zone_ahead", stage: "guardrails", title: "SMC order block ahead", code: "smc_zone_ahead", rule: "No trade right in front of a strong opposing SMC order block.",
    full: "PR-RFC2b-SMC: the active SMC Demand and Supply order blocks of the Structure view (15m, 1H, 4H, daily), quality-weighted (1 − 0.5 × mitigation, × the own side's volume dominance 0.75–1.25, × 0.8 for an internal one, × the timeframe weight). A short fails when a strong Demand OB lies under its entry closer than max(1R, 0.75 ATR 1H); a long the mirror with a Supply OB. A strong one (score ≥ 1) blocks with no trend exemption; a weaker one never blocks. The zone-priority breaker never holds it. The record also counts, as information only, what Z2's trend and all rules would do over every OB. on: in the guardrails and on the trade itself; record: computed and recorded only (shown here as read); off: nothing. Never an entry level.",
    source: "smc-zone-ahead.mjs · smcZoneAhead", threshold: (g) => { const n = obj(obj(g?.thresholds)?.zone_ahead_need); return `strong OB, room ≥ max(${num(n?.r) ? n?.r : 1}R, ${num(n?.atr) ? n?.atr : 0.75} ATR 1H)`; },
    settings: (g) => [{ k: "SMC_ZONE_AHEAD_MODE", v: swValue(g, "SMC_ZONE_AHEAD_MODE"), control: { kind: "fs1", key: "SMC_ZONE_AHEAD_MODE" } }] },
  { id: "room", stage: "guardrails", title: "Room between zones", code: "room", rule: "Price is not squeezed between the nearest key zones.",
    full: "The nearest candidate key zones below and above price must be at least the mode's room apart, in 1H average ranges (learned per mode within 0.5 to 1.5, src/room-tuning.mjs; the owner may pin a mode's value, PR-G2.3, and the learner then pauses for that mode). RM1b waiver: when room is the side's only failing check, a 15m close beyond the facing edge of a corridor recorded in the last hour, with the trend, passes it. SQUEEZE_GUARD off removes the check (an FS1 emergency stop: the owner types the key).",
    source: "decision-engine.mjs · guardrailsFor · squeezeOf",
    threshold: (g) => { const a = obj(g?.decision)?.room_atr; return num(a) ? `≥ ${a} ATR (1H) apart` : "≥ the learned room (ATR 1H)"; },
    settings: (g) => [
      { k: "ROOM_BREAKOUT_WAIVE", v: swValue(g, "ROOM_BREAKOUT_WAIVE"), control: { kind: "fs1", key: "ROOM_BREAKOUT_WAIVE" } },
      roomSetting(g, inForce(g)),
      { k: "SQUEEZE_GUARD", v: swValue(g, "SQUEEZE_GUARD"), control: { kind: "fs1", key: "SQUEEZE_GUARD" }, ev: sw(g, "SQUEEZE_GUARD")?.restarts_mode_evidence === true }
    ] },
  { id: "room_liquidity", stage: "guardrails", title: "Room with lens B", code: "room_liquidity", rule: "Lens B's liquidity candidates do not create a squeeze.",
    full: "B18: only when the strategy carries lens B's management candidates. It fails only when lens B makes the squeeze (squeezed with the candidates, not without), so it never repeats room and the RM1b waiver never lifts it.",
    source: "decision-engine.mjs · guardrailsFor (B18)", threshold: () => "present only with lens B candidates",
    settings: () => [{ k: "rule", v: "the same room as above", where: "config" }] },

  { id: "allowed", stage: "council", title: "All guardrails", code: "allowed", rule: "A side is allowed only when every check passes.",
    full: "allowed = every check passes, per side. Every check runs on both sides; nothing short-circuits.",
    source: "decision-engine.mjs · guardrailsFor", settings: () => [{ k: "rule", v: "every check passes", where: "config" }] },
  { id: "council", stage: "council", title: "Council", code: "council", rule: "The AI council picks BUY, SELL or WAIT inside the guardrails.",
    full: "One model call reads every signal source and both sides' checks; its BUY or SELL stands only inside the guardrails. With COUNCIL_SKIP_BLOCKED on and both sides blocked, the call is skipped and the fallback (the strategy engine's decision) goes through the same guardrails. Lens B's LIQUIDITY card reaches the council only.",
    source: "decision-engine.mjs · askCouncil, decide",
    settings: (g) => [
      { k: "COUNCIL_CONF_RETRY", v: swValue(g, "COUNCIL_CONF_RETRY"), control: { kind: "fs1", key: "COUNCIL_CONF_RETRY" } },
      { k: "COUNCIL_SKIP_BLOCKED", v: swValue(g, "COUNCIL_SKIP_BLOCKED"), control: { kind: "fs1", key: "COUNCIL_SKIP_BLOCKED" }, ev: sw(g, "COUNCIL_SKIP_BLOCKED")?.restarts_mode_evidence === true }
    ] },
  { id: "confidence", stage: "council", title: "Confidence", code: "min_confidence", rule: "The council's confidence is at least the floor.",
    full: "decide() checks the confidence only for a side that passed every guardrail. The floor is the council knob decision.min_confidence when it is live, else MIN_CONFIDENCE (0.40). The council's confidence is capped at 0.95.",
    source: "decision-engine.mjs · minConfidenceOf, decide",
    modes: (g) => MODES.map((m) => ({ mode: m, value: `≥ ${pctText(obj(obj(g?.thresholds)?.min_confidence)?.value)}`, where: "knob" as Where })),
    threshold: (g) => `≥ ${pctText(obj(obj(g?.thresholds)?.min_confidence)?.value)} · cap 95%`,
    settings: (g) => [knobSetting(g, "decision.min_confidence", fixed(obj(obj(g?.thresholds)?.min_confidence)?.value))] },
  { id: "stance", stage: "council", title: "Stance", code: "stance", rule: "BUY, SELL or WAIT; a held-back BUY or SELL becomes WAIT.",
    full: "After the guardrails and the floor, decide() applies the strategy agents (the A6 score veto, the A7 arm veto, SV1b two_sided) and the reward check of the chosen plan. Any of them sets overruled (by, wanted, failed) and the stance becomes WAIT.",
    source: "decision-engine.mjs · decide · overruled",
    settings: (g) => [
      { k: "AGENT_VETO_RULE", v: swValue(g, "AGENT_VETO_RULE"), control: { kind: "fs1", key: "AGENT_VETO_RULE" } },
      // RFC2c: a council market entry mid-range, the edge zone away and untested, becomes a limit (on) or is recorded.
      { k: "LIMIT_FIRST_DISCIPLINE_MODE", v: swValue(g, "LIMIT_FIRST_DISCIPLINE_MODE"), where: "fs1_page" },
      // #798 Layer 2: the session's regime from the opening range's width; on makes market entries limits in rotation and defensive.
      { k: "ORB_REGIME_ROUTER_MODE", v: swValue(g, "ORB_REGIME_ROUTER_MODE"), where: "fs1_page" },
      { k: "STRATEGY_EXECUTION", v: cfg(g, "STRATEGY_EXECUTION"), where: "config" }
    ] },
  { id: "smc_confirm", stage: "council", title: "5m confirmation", code: "SMC_CONFIRM_MODE", rule: "Rule D1: a decision waits for a 5m BOS or CHoCH in its direction.",
    full: "Rule D1 (src/smc-confirm.mjs, FS1 since PR 794): record writes the confirmation status on each decision with no behaviour change; on holds the decision's side until the 5m chart prints a BOS or CHoCH in its direction within 3 closed 5m bars, else WAIT; off computes nothing. Registered off; the live path reads it from a later PR.",
    source: "smc-confirm.mjs · smcConfirmMode",
    settings: (g) => [{ k: "SMC_CONFIRM_MODE", v: swValue(g, "SMC_CONFIRM_MODE"), control: { kind: "fs1", key: "SMC_CONFIRM_MODE" } }] },
  { id: "harmonic_prz", stage: "council", title: "Harmonic PRZ levels", code: "HARMONIC_PRZ_LEVEL_MODE", rule: "The 1H, 4H and daily harmonic PRZ as key levels (xauusd#798 PR-RFC2b).",
    full: "Gated PRZ (geometry ≥ 0.70, no disjoint projections, width ≤ 1.2 ATR) join the Key Level Agent at weight 0.6: PRZ_PROJECTED a target waypoint and a Caution against the side trading into it within 0.75 ATR; D_IN_PRZ and REVERSAL_CONFIRMED a key level only with GMI absorption, a lens B sweep or a 15m CHoCH+ on its side; INVALIDATED and EXPIRED never. record writes what would change on the decision with every gate as off; on applies it. Shown read only: changed on the Harmonics page.",
    source: "harmonic-prz-levels.mjs · key-level-agent.mjs buildKeyLevelsWithHarmonic",
    settings: (g) => [{ k: "HARMONIC_PRZ_LEVEL_MODE", v: swValue(g, "HARMONIC_PRZ_LEVEL_MODE"), where: "fs1_page" }] },
  { id: "harmonic_nav", stage: "council", title: "Harmonic navigator", code: "HARMONIC_NAV_MODE", rule: "Each side read against the 1H, 4H and daily harmonic patterns: with, against or none (PR-H2).",
    full: "Gated harmonic patterns (the PRZ gate) per side: with = a confirmed reversal in the side's direction, not yet at T2; against = a live reversal zone ahead nearer than the R the side needs. on informs, never blocks: one caution on an against side, one support line for the council on a with side, and the with pattern's T1/T2 as harmonic key levels; no stop is moved. record stamps it with everything as off. Both keep the other arm as a shadow, scored by the ledger step (the shadow is a replay of the same council answer). Shown read only: changed on the Harmonics page.",
    source: "harmonic-nav.mjs · decision-engine.mjs harmonicNavShadow",
    settings: (g) => [{ k: "HARMONIC_NAV_MODE", v: swValue(g, "HARMONIC_NAV_MODE"), where: "fs1_page" }] },

  // Pre-council gates (src/pre-council-gates.mjs): beside the guardrails, read only (changed on the Feature Switches page).
  { id: "pre_council_gates", stage: "guardrails", title: "Pre-council gates", code: "PRE_COUNCIL_GATES_MODE", rule: "The EA's kill, pause, event blackout, strategy arm, range mode and cell gate, read before the council.",
    full: "The execution gates the EA signal applies after the council (stage 4, and the kill, pause and blackout flags on the Omega node) that are already knowable at the 15m close. on adds a held gate's failing check (pre_kill, pre_pause, pre_blackout, pre_arm, pre_range_mode, pre_cell_gate) to the side(s) it holds, so a BUY or SELL that could not be entered becomes WAIT and, with both sides closed, the council is not asked; a blackout bar then sends no signal to the Signal Ledger. record stores each gate's state, would_hold and the council call on would remove, with no behaviour change; off reads nothing. The EA signal keeps its own gates either way (defence in depth). Only the owner moves it to on.",
    source: "pre-council-gates.mjs · preCouncilGates · decision-engine.mjs runDecisionEngine",
    settings: (g) => [{ k: "PRE_COUNCIL_GATES_MODE", v: swValue(g, "PRE_COUNCIL_GATES_MODE"), where: "fs1_page" }] },
  // PR-RFC2a (src/amd-guard.mjs): beside the guardrails; their FS1 rows carry the live record (amd_metrics).
  { id: "amd_guard", stage: "guardrails", title: "AMD manipulation guard", code: "AMD_MANIPULATION_GUARD_MODE", rule: "RFC1 Cell C: no new entry while the AMD phase is an unreclaimed manipulation.",
    full: "RFC1 Cell C (src/amd-guard.mjs): while the point-in-time AMD phase at the 15m close is MANIPULATION with the sweep not reclaimed (either direction), on adds the failing check amd_manipulation_active to both sides, so a BUY or SELL is held back to WAIT; open positions are untouched. record changes nothing and records what it would have blocked; the 5-minute ledger step scores each such decision on its own, net of costs, as RFC1 did (87 closed at -0.26R each in the study). off computes nothing. RFC1's verdict is hold: only the owner moves it on.",
    source: "amd-guard.mjs · manipulationActive · decision-engine.mjs assess",
    settings: (g) => [
      { k: "AMD_MANIPULATION_GUARD_MODE", v: swValue(g, "AMD_MANIPULATION_GUARD_MODE"), control: { kind: "fs1", key: "AMD_MANIPULATION_GUARD_MODE" } },
      { k: "live record", v: amdMetricsLine(amdMetricsOf(sw(g, "AMD_MANIPULATION_GUARD_MODE")?.amd_metrics, "AMD_MANIPULATION_GUARD_MODE")) ?? "not read" },
      // 2026-12-03: the scope (read while the guard is on) and the "on" record of the otherwise-clean sides for it.
      { k: "AMD_GUARD_SCOPE", v: swValue(g, "AMD_GUARD_SCOPE"), control: { kind: "fs1", key: "AMD_GUARD_SCOPE" } },
      { k: "on, otherwise clean", v: amdOnCleanLine(amdMetricsOf(sw(g, "AMD_MANIPULATION_GUARD_MODE")?.amd_metrics, "AMD_MANIPULATION_GUARD_MODE"), swValue(g, "AMD_GUARD_SCOPE") === "trend" ? "C+scope:trend" : "C") ?? "none yet" }
    ] },
  { id: "amd_corroboration", stage: "guardrails", title: "AMD corroboration", code: "AMD_CORROBORATION_MODE", rule: "GMI absorption or lens B's sweep on the side corroborates; an opposite footprint is a caution.",
    full: "The 15m GMI footprint (absorption, wall limit, squeeze) and lens B's reclaimed sweep (src/amd-inputs.mjs). The same side corroborates; an opposite-side footprint is counter-absorption, an explicit caution recorded in record and on and given to the council in on, never a block (its counterfactual block is recorded). on also keeps the amd_distribution_15r confirmation plan only on a corroborated side.",
    source: "amd-guard.mjs · corroborationSides · amd-inputs.mjs amdInputsOf",
    settings: (g) => [
      { k: "AMD_CORROBORATION_MODE", v: swValue(g, "AMD_CORROBORATION_MODE"), control: { kind: "fs1", key: "AMD_CORROBORATION_MODE" } },
      { k: "live record", v: amdMetricsLine(amdMetricsOf(sw(g, "AMD_CORROBORATION_MODE")?.amd_metrics, "AMD_CORROBORATION_MODE")) ?? "not read" }
    ] },

  // ICT setup layer (src/ict-setup.mjs): read only, price-masked (states, bars ago and ATR distances only).
  // MSS witness (src/mss-witness.mjs): read only, price-free (sides, kinds, ages and weights).
  { id: "mss_witness", stage: "guardrails", title: "MSS signal source", code: "MSS_WITNESS_MODE", rule: "The newest BOS / CHoCH per timeframe as one signal source in the weighted vote at its fitted weight (0: no significant value).",
    full: "The newest market structure shift (an internal or swing BOS, CHoCH or CHoCH+, SMC_V1) on 5m, 15m, 1H, 4H and 1D (src/mss-witness.mjs), fresh while it is at most a fitted number of bars old on its own chart. The directional score is the weighted sum of the fresh charts, with horizon weights fitted from data (scripts/studies/mss-witness: 1H 0.3, 1D 0.7; 5m, 15m and 4H 0; a swing break counts fully, an internal 0.2, fitted). The signal source's weight was fitted with the weight tuner's estimator: no arm beat the control, so it is 0 (the fit, not a placeholder; re-fit at 200 non-scalp decisions). record keeps the readings and the counterfactual (the weighted vote and the deterministic stance with the signal source, would_change) with no behaviour change; on adds the signal source at the fitted weight, outside the weight tuner, so at 0 it moves nothing; a missing or stale reading drops out. on restarts the mode evidence (+mss_witness@1). RFC1 (SMC confirmation removed winners; OB entries -5.50R OOS): on is the owner's flip only, after the record counterfactual.",
    source: "mss-witness.mjs · mssReading · decision-engine.mjs assess",
    settings: (g) => [
      { k: "MSS_WITNESS_MODE", v: swValue(g, "MSS_WITNESS_MODE"), where: "fs1_page" },
      { k: "weight", v: "0 (fitted: mss-witness-study-v1)", where: "config" }
    ] },
  { id: "ict_setup", stage: "guardrails", title: "ICT setup", code: "ICT_SETUP_MODE", rule: "Liquidity sweep → displacement → MSS → retrace into the FVG or OTE: confirmation and context, never a block.",
    full: "The 15m ICT setup (src/ict-setup.mjs) at the decision's close, the 5m chart for its trigger: a liquidity sweep (equal pools, a swing, the previous day's high or low; lens B's reclaimed sweep corroborates), a displacement (one candle with a body of at least 1 ATR(15m), or a 2-3 candle impulse that leaves an FVG), a market structure shift (an internal BOS or CHoCH), then the retrace into the leg's FVG or its 0.62-0.79 OTE band; invalidated by a close beyond the sweep extreme, expired when a stage does not come in time. With or against the H1/H4 structure, and the London or New York kill zone. record stores it and the plan's agreement or conflict with no behaviour change; on gives the council a caution when the plan conflicts with a live setup and a confluence note when they agree, never a block. Its entry model is the shadow agent ict_sweep_mss, measured by the plan learner and never live.",
    source: "ict-setup.mjs · analyzeIctSetup · decision-engine.mjs assess",
    settings: (g) => [
      { k: "ICT_SETUP_MODE", v: swValue(g, "ICT_SETUP_MODE"), where: "fs1_page" },
      { k: "shadow agent", v: "ict_sweep_mss (never live)", where: "config" }
    ] },

  { id: "entry_trigger", stage: "gates", title: "Entry trigger", code: "trigger_required", rule: "A market entry waits for a 5m (or 15m) confirmation; a limit does not.",
    full: "ENTER_MARKET needs the confirmation the decision recorded, a broker 5m one on the 3 bars after the close (once the broker lane is ready), or a verified 5m one since. Until then the signal has no side and awaiting_reason carries the trigger's sentence. A WAIT carries no awaiting_reason: the decision's own trigger sentence per side is shown as recorded.",
    source: "ea-signal.mjs · entryTriggerFor",
    settings: (g) => [{ k: "rule", v: "market waits, limit not", where: "config" }, { k: "entry_order", v: om(g, "entry_order"), where: "omega_page", era: true }] },
  { id: "grid_adapt", stage: "gates", title: "Grid adaptation", code: "GRID_ADAPT_MODE", rule: "The grid's adapted entry and stop per strategy and regime.",
    full: "With GRID_ADAPT_MODE live the signal's entry and stop follow the grid's choice for the strategy and the 1H regime (chosen once a UTC day). It adjusts the plan; it never holds a signal.",
    source: "grid-adapt.mjs · applyGridChoice",
    settings: (g) => [{ k: "GRID_ADAPT_MODE", v: swValue(g, "GRID_ADAPT_MODE"), where: "fs1_page" }] },
  { id: "range_mode", stage: "gates", title: "Range mode", code: "range_breakout", rule: "In range mode only range strategies trade, only while the 1H regime ranges.",
    full: "Only when the trading mode is range: awaiting_reason range_breakout (the 1H regime is not ranging) or range_mode_agent (not a range strategy).",
    source: "htf-cells.mjs · applyRangeMode",
    settings: (g) => [{ k: "trading mode", v: inForce(g), control: { kind: "trading_mode" } }, { k: "range strategies", v: arr(obj(obj(g?.thresholds)?.cell_gate)?.agents).join(", ") || "—", where: "config" }] },
  { id: "cell_gate", stage: "gates", title: "Cell gate", code: "RANGE_CELL_GATE", rule: "A range strategy trades only with the H4/D1 trend, in a cell whose record passes.",
    full: "For the range strategies: awaiting_reason htf_against, htf_unknown, cell_collecting (under the cell bar's setups) or cell_below_bar (under its mean R); sweep_reversal's probation adds probation_unconfirmed and probation_reverted. RANGE_CELL_GATE trend (CGE2) keeps the H4/D1 trend filter and the probation but drops the evidence count: a cell with or neutral to the trend trades at full risk whatever its record (still stamped and measured). RANGE_CELL_GATE off stops the gate (an FS1 emergency stop: the owner types the key). The bar (CELL_GATE_MIN_SETUPS 20 to 60 in steps of 5, CELL_GATE_MIN_MEAN_R +0.00 to +0.30R in steps of 0.05; code default 30 setups at +0.10R) is two FS1 rows; it changes only the live gate: the plan learner's stored cells and the Omega note keep the code's bar.",
    source: "htf-cells.mjs · applyCellGate",
    settings: (g) => { const c = obj(obj(g?.thresholds)?.cell_gate); return [{ k: "RANGE_CELL_GATE", v: swValue(g, "RANGE_CELL_GATE"), control: { kind: "fs1", key: "RANGE_CELL_GATE" }, ev: sw(g, "RANGE_CELL_GATE")?.restarts_mode_evidence === true }, { k: "CELL_GATE_MIN_SETUPS", v: swValue(g, "CELL_GATE_MIN_SETUPS"), control: { kind: "fs1", key: "CELL_GATE_MIN_SETUPS" } }, { k: "CELL_GATE_MIN_MEAN_R", v: swValue(g, "CELL_GATE_MIN_MEAN_R"), control: { kind: "fs1", key: "CELL_GATE_MIN_MEAN_R" } }, { k: "cell bar in force", v: num(c?.min_setups) && num(c?.min_mean_r) ? `${c?.min_setups} setups, +${fixed(c?.min_mean_r)}R` : "—" }, { k: "CELL_GATE_EVIDENCE_MODE", v: swValue(g, "CELL_GATE_EVIDENCE_MODE") }, ...cellEvidenceRows(g)]; } },
  { id: "arm_gate", stage: "gates", title: "Arm gate", code: "strategy_disarmed", rule: "With 1 to 3 strategies armed, only an armed strategy's entry goes out.",
    full: "Read again at signal time while STRATEGY_ARM_MODE is live: awaiting_reason strategy_disarmed (the entry's strategy is not armed) or strategy_arm_unknown (the arm state could not be read; never AUTO by accident). None armed is AUTO: every strategy may trade.",
    source: "ea-signal.mjs · applyArmGate",
    settings: (g) => [{ k: "STRATEGY_ARM_MODE", v: cfg(g, "STRATEGY_ARM_MODE"), where: "config" }, { k: "armed", v: armedText(g), control: { kind: "strategy_arm" } }] },

  { id: "final", stage: "result", title: "Final result", code: "decision · signal", rule: "What the decision says and what the EA receives.",
    full: "The decision record (stance, bias, confidence, source, overruled, the strategy's choice) and the EA signal after every execution gate (a side, or NONE with awaiting_side and awaiting_reason). No prices: the entry, stop and targets stay off this page.",
    source: "decision-engine.mjs · decide → ea-signal.mjs · eaSignal", settings: () => [] },
  { id: "omega", stage: "result", title: "Omega and the EA", code: "omega_settings", rule: "Omega's own settings decide how an allowed signal is placed and managed.",
    full: "Omega reads the EA signal and places, sizes and manages the trade under the owner's settings (D1 omega_settings). A change goes through POST /omega/api/settings (writeSettings): its validation, an audit row and, for an era switch, a new parity era.",
    source: "omega-engine.mjs · settingsFrom · OMEGA_DEFAULTS",
    settings: (g) => [
      { k: "be_commission_per_lot", v: om(g, "be_commission_per_lot"), control: { kind: "omega", key: "be_commission_per_lot" }, era: true },
      { k: "be_slippage_points", v: om(g, "be_slippage_points"), control: { kind: "omega", key: "be_slippage_points" }, era: true },
      { k: "entry_order", v: om(g, "entry_order"), where: "omega_page", era: true },
      { k: "profit_lock_gate", v: om(g, "profit_lock_gate"), where: "fs1_page", era: true },
      { k: "limit_first", v: om(g, "limit_first"), where: "fs1_page", era: true },
      // RRR-1 / RRR-2: the minimum net RRR of a new entry, global and per mode (a mode's own value wins for that mode).
      { k: "min_entry_rrr", v: om(g, "min_entry_rrr") === "—" ? "off" : om(g, "min_entry_rrr"), where: "omega_page", era: true },
      { k: "min_entry_rrr_by_mode", v: omByMode(g), where: "omega_page", era: true }
    ] },
  { id: "flag_control", stage: "result", title: "Kill and pause", code: "kill · paused", rule: "Killed closes and stops the EA; paused allows no new entry.",
    full: "kill is true when EA_SIGNALS_ENABLED is \"false\" (kill_source env) or Omega set the EA to killed (kill_source omega); paused when Omega paused it. Flags on every signal that the EA honours: the side is not removed.",
    source: "ea-signal.mjs · eaSignal · readControl",
    settings: (g) => [{ k: "Omega control", v: str(obj(g?.execution)?.control_mode) ?? "—", control: { kind: "control" } }, { k: "EA_SIGNALS_ENABLED", v: cfg(g, "EA_SIGNALS_ENABLED"), where: "config" }] },
  { id: "flag_blackout", stage: "result", title: "Event blackout", code: "blackout", rule: "No entry from before to after a high-impact USD event.",
    full: "The economic calendar's gated events; blackout is true while now is inside the window around an event. BLACKOUT_BEFORE_MINUTES (30 to 240) and BLACKOUT_AFTER_MINUTES (0 to 90), in steps of 15, are FS1 rows; BLACKOUT_MINUTES, when set in the config, still sets both sides and wins. A flag the EA honours; on the decision side the same event is only a caution. This page reads it from Omega's stored planner notes (it notes a blackout when it plans a side), never computes it.",
    source: "omega-broker.mjs · the planner record (omega_events plan) · ea-signal.mjs blackoutWindow",
    settings: (g) => [{ k: "BLACKOUT_BEFORE_MINUTES", v: swValue(g, "BLACKOUT_BEFORE_MINUTES"), control: { kind: "fs1", key: "BLACKOUT_BEFORE_MINUTES" } }, { k: "BLACKOUT_AFTER_MINUTES", v: swValue(g, "BLACKOUT_AFTER_MINUTES"), control: { kind: "fs1", key: "BLACKOUT_AFTER_MINUTES" } }] },
];
export const NODE_BY_ID: Record<string, NodeDef> = Object.fromEntries(NODES.map((n) => [n.id, n]));

function armedText(g: any): string {
  const s = obj(obj(g?.execution)?.signal);
  return s?.arm_mode === "armed" ? str(s.armed) ?? "armed" : s?.arm_mode === "auto" ? "auto (none armed)" : "—";
}

// ---------------------------------------------------------------- results

export type State = "pass" | "fail" | "unread" | "skip" | "read";
export const STATE_TONE: Record<State, Tone> = { pass: "ok", fail: "fault", unread: "off", skip: "off", read: "plain" };
export const STATE_WORD: Record<State, string> = { pass: "pass", fail: "fail", unread: "not evaluated", skip: "does not apply", read: "read" };
export type SideResult = { state: State; detail: string };
export type Result = { long?: SideResult; short?: SideResult; one?: SideResult; label?: string };

const side = (g: any, s: "long" | "short") => obj(obj(g?.guardrails)?.[s]);
/** Why a guardrail check is not in a decision (the code adds it only then). */
const ABSENT: Record<string, string> = {
  zone_ahead: "not in this decision: ZONE_PRIORITY off, ZONE_AHEAD_MODE record or off, or the zones untyped",
  smc_zone_ahead: "not in this decision: SMC_ZONE_AHEAD_MODE off",
  room: "not in this decision: SQUEEZE_GUARD off",
  room_liquidity: "not in this decision: no lens B candidates"
};
function guardResult(g: any, id: string): Result {
  const one = (s: "long" | "short"): SideResult => {
    const sd = side(g, s);
    if (!sd) return { state: "unread", detail: "no decision read" };
    const c = arr(sd.checks).find((x: any) => x?.id === id);
    // PR-RFC2b-SMC: under "record" the check is not in the guardrails; its recorded verdict is read (never pass or fail).
    if (!c && id === "smc_zone_ahead") { const v = smcSide(g, s); if (v) return { state: "read", detail: `record: ${smcVerdictText(v)}` }; }
    if (!c) return { state: "unread", detail: ABSENT[id] ?? "not in this decision" };
    return { state: c.pass === true ? "pass" : "fail", detail: str(c.detail) ?? "" };
  };
  return { long: one("long"), short: one("short") };
}
const firstFail = (g: any, s: "long" | "short"): string | null => str(arr(side(g, s)?.checks).find((c: any) => c?.pass === false)?.id);

// ---------------------------------------------------------------- PR-RFC2b-SMC: the SMC order-block zone_ahead record

const smcLatest = (g: any) => obj(obj(g?.smc_zone_ahead)?.latest);
const smcSide = (g: any, s: "long" | "short" | "trade") => obj(smcLatest(g)?.[s]);
const ATR = (x: unknown) => (num(x) ? `${x} ATR` : "—");
/** Pure: an OB's words (no price): "1H swing Supply OB (score 1.62, mitigated 20%, dominance 70%)". */
export function smcObText(o: any): string {
  const x = obj(o);
  if (!x) return "—";
  const side = x.side === "demand" ? "Demand" : x.side === "supply" ? "Supply" : "—";
  const dom = num(x.dominance) ? `, dominance ${pctText(x.dominance)}` : ", no MT5 volume";
  return `${str(x.tf) ?? "—"} ${str(x.tier) ?? ""} ${side} OB (score ${num(x.score) ? x.score : "—"}, mitigated ${pctText(x.mitigation_pct)}${dom})`.replace(/\s+/g, " ");
}
/** Pure: a recorded verdict in words: block or pass, which OB and how far. */
export function smcVerdictText(v: any): string {
  const x = obj(v);
  if (!x) return "—";
  const o = obj(x.ob);
  if (!o) return `would pass: no strong opposing OB ahead${obj(x.nearest) ? ` (nearest ${smcObText(x.nearest)}, ${ATR(obj(x.nearest)?.room_atr)} away)` : ""}`;
  const where = o.inside === true ? "the entry sits inside it" : `${ATR(o.room_atr)} ahead (${rText(o.room_r)} of the ${rText(x.need_r)} needed)`;
  const why = x.block === true ? "; no trend exemption" : "";
  return `${x.block === true ? "would block" : "would pass"}: ${smcObText(o)}, ${where}${why}`;
}
/** The outcome words of decision.smc_zone_ahead.outcome. */
export const SMC_OUTCOME_WORDS: Record<string, string> = { would_block: "would block", would_pass: "would pass", blocked: "blocked", passed: "passed", no_trade: "no trade" };
/** Pure: the side panel's lines for the SMC node: the latest decision's trade verdict and the 7-day tally. */
export function smcRecordLines(g: any): { latest: string | null; trade: string | null; tally: string | null; mode: string | null } {
  const l = smcLatest(g);
  const r = obj(obj(g?.smc_zone_ahead)?.recent);
  const t = smcSide(g, "trade");
  const o = obj(r?.outcomes), b = obj(r?.by_side);
  const n = (x: unknown) => (num(x) ? x : 0);
  return {
    mode: l ? str(l.mode) : null,
    latest: l ? `${SMC_OUTCOME_WORDS[str(l.outcome) ?? ""] ?? "—"} · ${n(obj(l.obs)?.strong_demand)} strong Demand, ${n(obj(l.obs)?.strong_supply)} strong Supply OBs read${obj(l.confluence)?.applied === true ? " · in the key levels" : " · key levels unchanged"}` : null,
    trade: t ? `${str(t.side) ?? "—"}${str(t.agent) ? ` (${t.agent})` : ""}: ${smcVerdictText(t)}` : null,
    tally: r ? `last ${n(r.days)} days: ${n(r.decisions)} decisions · ${n(o?.would_block) + n(o?.blocked)} trades blocked or would be (BUY ${n(obj(b?.BUY)?.would_block) + n(obj(b?.BUY)?.blocked)}, SELL ${n(obj(b?.SELL)?.would_block) + n(obj(b?.SELL)?.blocked)}) · ${n(o?.would_pass) + n(o?.passed)} pass · side plans held: long ${n(r.long_plan_blocks)}, short ${n(r.short_plan_blocks)} · if the trend exempted every OB: ${n(obj(r.variants)?.exempt_all)} trades, none: ${n(obj(r.variants)?.exempt_none)}` : null
  };
}

/** Pure: one node's result in the latest decision (null-safe; nothing read is "unread"). */
export function resultOf(g: any, id: string): Result {
  const d = obj(g?.decision);
  if ((GUARD_IDS as readonly string[]).includes(id)) return guardResult(g, id);
  if (!d) return { one: { state: "unread", detail: "no decision read" } };
  const o = obj(d.overruled);
  const wanted = str(o?.wanted) ?? (d.stance === "BUY" || d.stance === "SELL" ? d.stance : null);
  if (id === "allowed") {
    const a = (s: "long" | "short"): SideResult => { const sd = side(g, s); const f = firstFail(g, s); return !sd ? { state: "unread", detail: "no decision read" } : sd.allowed === true ? { state: "pass", detail: "every check passes" } : { state: "fail", detail: `held back by ${f ?? "a check"}` }; };
    return { long: a("long"), short: a("short") };
  }
  if (id === "council") {
    if (d.source === "council") return { one: { state: "pass", detail: `asked${str(d.model) ? ` (${d.model})` : ""}: it answered ${wanted ?? d.stance ?? "—"}` }, label: "asked" };
    return { one: { state: "skip", detail: `${str(d.council_note) ?? "no answer"}: the deterministic fallback decided${str(d.fallback_reason) ? ` (${d.fallback_reason})` : ""}` }, label: "skipped" };
  }
  if (id === "confidence") {
    const floor = obj(obj(g?.thresholds)?.min_confidence)?.value;
    if (!wanted) return { one: { state: "unread", detail: "not evaluated: no BUY or SELL was wanted" }, label: "not evaluated" };
    const failed = arr(o?.failed).map((f: any) => str(f?.check));
    if (failed.includes("confidence")) return { one: { state: "fail", detail: str(arr(o?.failed).find((f: any) => f?.check === "confidence")?.detail) ?? "below the floor" } };
    if (o?.by === "guardrail" && failed.some((c) => c && ((GUARD_IDS as readonly string[]).includes(c) || c === "amd_manipulation_active" || (PRE_CHECK_IDS as readonly string[]).includes(c)))) return { one: { state: "unread", detail: "not evaluated: the side failed a guardrail first" }, label: "not evaluated" };
    return { one: { state: "pass", detail: `${pctText(d.confidence)} against the floor of ${pctText(floor)}` } };
  }
  if (id === "stance") {
    const st = str(d.stance) ?? "—";
    return { one: { state: "read", detail: o ? `the ${o.wanted ?? "trade"} was held back by ${o.by ?? "a rule"}: ${arr(o.failed).map((f: any) => `${f?.check}${str(f?.detail) ? ` (${f.detail})` : ""}`).join("; ")}` : `the stance is ${st}` }, label: st };
  }
  if (id === "smc_confirm") {
    const v = swValue(g, "SMC_CONFIRM_MODE");
    return { one: { state: v === "off" || v === "—" ? "skip" : "unread", detail: v === "off" ? "off: computes nothing" : v === "—" ? "the switch could not be read" : `${v}: the live path reads it from a later PR` }, label: v === "—" ? "—" : v };
  }
  if (id === "harmonic_prz") {
    const v = swValue(g, "HARMONIC_PRZ_LEVEL_MODE");
    const h = obj(g?.harmonic_prz);
    if (!h) return { one: { state: v === "off" ? "skip" : "unread", detail: v === "off" ? "off: computes nothing" : v === "—" ? "the switch could not be read" : "the latest decision carries no harmonic PRZ record" }, label: v === "—" ? "—" : v };
    const c = obj(h.counts) ?? {}, e = obj(h.effect) ?? {};
    const n = (k: string) => (num(c[k]) ? c[k] : 0);
    const cautions = arr(h.cautions).map((x: any) => `${str(x?.side) ?? "side"}: ${str(x?.text) ?? ""}`).join("; ");
    const detail = `${h.applied === true ? "applied" : "record only, the key levels as off"} · ${n("key_level")} key level, ${n("waypoint")} waypoint, ${n("held")} held, ${n("removed")} removed, ${n("rejected")} rejected of ${n("scanned")} · zones near price ${num(e.zones_without) ? e.zones_without : "—"} → ${num(e.zones_with) ? e.zones_with : "—"}, ${num(e.zones_with_prz) ? e.zones_with_prz : 0} with a PRZ · ${cautions ? `Cautions ${cautions}` : "no PRZ Caution"}`;
    return { one: { state: "read", detail }, label: str(h.mode) ?? v };
  }
  if (id === "harmonic_nav") {
    const v = swValue(g, "HARMONIC_NAV_MODE");
    const h = obj(g?.harmonic_nav);
    if (!h) return { one: { state: v === "off" ? "skip" : "unread", detail: v === "off" ? "off: computes nothing" : v === "—" ? "the switch could not be read" : "the latest decision carries no harmonic navigator record" }, label: v === "—" ? "—" : v };
    const side = (k: "long" | "short") => {
      const x = obj(h[k]) ?? {}, w = obj(x.with), a = obj(x.against);
      const bits = [w ? `with ${str(w.tf) ?? ""} ${str(w.pattern) ?? ""} (T1 ${num(w.t1_r) ? w.t1_r : "—"}R, T2 ${num(w.t2_r) ? w.t2_r : "—"}R)` : null, a ? `against ${str(a.tf) ?? ""} ${str(a.pattern) ?? ""} ${a.inside === true ? "around the entry" : `${num(a.dist_r) ? a.dist_r : "—"}R ahead`} (needs ${num(a.need_r) ? a.need_r : "—"}R)` : null].filter(Boolean);
      return `${k} ${str(x.label) ?? "none"}${bits.length ? `: ${bits.join(", ")}` : ""}`;
    };
    const sh = obj(h.shadow);
    const m = obj(h.metrics), arms = obj(m?.arms);
    const armLine = (k: "on" | "off") => { const a = obj(arms?.[k]); return a ? `${k} ${num(a.trades) ? a.trades : 0} trades, ${num(a.r) ? a.r : 0}R` : null; };
    const detail = [`${h.applied === true ? "applied" : "record only, everything as off"}`, side("long"), side("short"), `${num(h.target_levels) ? h.target_levels : 0} T1/T2 key levels`,
      sh ? `shadow (${str(sh.arm) ?? "—"}): ${str(sh.stance) ?? "—"}${sh.differs === true ? ", differs" : ", same"}` : null,
      arms ? `30 days: ${[armLine("on"), armLine("off")].filter(Boolean).join(" · ")}` : null].filter(Boolean).join(" · ");
    return { one: { state: "read", detail }, label: str(h.mode) ?? v };
  }
  if (id === "pre_council_gates") {
    const v = swValue(g, "PRE_COUNCIL_GATES_MODE");
    if (v === "off") return { one: { state: "skip", detail: "off: reads nothing" }, label: "off" };
    const p = obj(d.pre_gates);
    if (!p) return { one: { state: "unread", detail: v === "—" ? "the switch could not be read" : "not recorded on this decision" }, label: v === "—" ? "—" : v };
    const gates = obj(p.gates) ?? {};
    const holding = Object.keys(gates).filter((k) => obj(gates[k])?.hold === true);
    const sideTxt = (k: string) => arr(obj(gates[k])?.sides).map((s: any) => (s === "long" ? "BUY" : "SELL")).join(", ");
    const list = holding.map((k) => `${k.replace("_", " ")} (${sideTxt(k)})`).join("; ");
    if (!holding.length) return { one: { state: "pass", detail: "no gate holds a side" }, label: str(p.mode) ?? v };
    if (p.applied === true) return { one: { state: "fail", detail: `held before the council: ${list}` }, label: "held" };
    const wh = arr(p.would_hold);
    return { one: { state: "read", detail: `record: ${list}${wh.length ? ` · would have held the ${d.stance} (${wh.join(", ")})` : ""}${p.council_call_would_skip === true ? " · on would not have asked the council" : ""}` }, label: wh.length ? "would hold" : "holds a side" };
  }
  if (id === "amd_guard") {
    const v = swValue(g, "AMD_MANIPULATION_GUARD_MODE");
    if (v === "off") return { one: { state: "skip", detail: "off: computes nothing" }, label: "off" };
    const a = obj(d.amd_guard);
    if (!a) return { one: { state: "unread", detail: v === "—" ? "the switch could not be read" : "not recorded on this decision" }, label: v === "—" ? "—" : v };
    const read = `AMD ${str(a.state) ?? "—"}${a.state === "MANIPULATION" ? (a.reclaimed === true ? ", reclaimed" : ", not reclaimed") : ""}`;
    const out = obj(d.amd_outcome);
    const scored = out && out.status === "closed" && num(out.net_r) ? `; on its own it closed at ${rText(out.net_r)}` : out ? `; its own outcome: ${str(out.status) ?? "—"}` : "";
    if (!a.active) return { one: { state: "pass", detail: `${read}: the rule is inactive` }, label: str(a.mode) ?? v };
    // 2026-12-03 ("on" only): the scope's exempt side and the sides held back with every other check passing.
    const sides = (v: unknown) => arr(v).filter((x: unknown) => x === "long" || x === "short").join(" and ");
    const onWords = a.mode === "on" ? `${sides(a.exempt_sides) ? ` · scope trend let the ${sides(a.exempt_sides)} through` : ""}${sides(a.would_block_sides) ? ` · held the ${sides(a.would_block_sides)} with every other check passing (counterfactual recorded)` : ""}` : "";
    if (a.applied) return { one: { state: "fail", detail: `${read}: held the ${a.side ?? "trade"} back (amd_manipulation_active)${onWords}` }, label: "held" };
    if (a.mode === "on" && onWords) return { one: { state: sides(a.would_block_sides) ? "fail" : "pass", detail: `${read}${onWords}` }, label: sides(a.would_block_sides) ? "held" : "let through" };
    return { one: { state: "read", detail: a.would_block ? `${read}: record, would have blocked the ${a.side ?? "trade"}${scored}` : `${read}: active, no BUY or SELL to block` }, label: a.would_block ? "would block" : "active" };
  }
  if (id === "amd_corroboration") {
    const v = swValue(g, "AMD_CORROBORATION_MODE");
    if (v === "off") return { one: { state: "skip", detail: "off: computes nothing" }, label: "off" };
    const c = obj(d.amd_corroboration);
    if (!c) return { one: { state: "unread", detail: v === "—" ? "the switch could not be read" : "not recorded on this decision" }, label: v === "—" ? "—" : v };
    const sideTxt = (k: "long" | "short") => { const x = obj(c[k]); return !x ? "—" : x.counter_absorption ? "counter-absorption" : x.corroborated ? `corroborated (${arr(x.sources).join(", ")})` : "none"; };
    const fp = str(c.footprint_status) ? ` · footprint ${c.footprint_status}` : "";
    const detail = `▲ ${sideTxt("long")} · ▼ ${sideTxt("short")}${fp}`;
    if (c.counter_absorption === true) return { one: { state: "read", detail: `${detail} · the ${c.side ?? "trade"} was taken against counter-absorption (a caution; counterfactual block recorded)` }, label: "caution" };
    return { one: { state: c.corroborated === true ? "pass" : "read", detail }, label: c.side ? (c.corroborated ? "corroborated" : "uncorroborated") : str(c.mode) ?? v };
  }
  if (id === "mss_witness") {
    const m = obj(obj(g?.mss_witness)?.latest);
    const v = swValue(g, "MSS_WITNESS_MODE");
    if (!m) return { one: { state: v === "off" ? "skip" : "unread", detail: v === "off" ? "off: reads nothing" : v === "—" ? "the switch could not be read" : "not recorded on this decision" }, label: v === "—" ? "—" : v };
    return { one: { state: m.would_change ? "read" : m.counted || m.available ? "pass" : "skip", detail: mssLine(m) }, label: mssLabel(m) };
  }
  if (id === "ict_setup") {
    const x = obj(d.ict_setup);
    const v = swValue(g, "ICT_SETUP_MODE");
    if (!x) return { one: { state: v === "off" ? "skip" : "unread", detail: v === "off" ? "off: computes nothing" : v === "—" ? "the switch could not be read" : "not recorded on this decision" }, label: v === "—" ? "—" : v };
    return { one: { state: ictStateOf(x), detail: ictLine(x) }, label: ictLabel(x) };
  }
  if ((GATE_IDS as readonly string[]).includes(id)) {
    const gate = arr(obj(g?.execution)?.gates).find((x: any) => x?.id === id);
    if (!gate) return { one: { state: "unread", detail: "the EA signal could not be read" } };
    const s: State = ["pass", "fail", "skip", "unread"].includes(gate.state) ? gate.state : "unread";
    if (id === "entry_trigger" && d.stance === "WAIT") {
      // A WAIT has no awaiting_reason: the trigger's own sentence per side, as the decision recorded it.
      const t = (k: "long" | "short") => str(obj(side(g, k)?.entry_trigger)?.note);
      return { one: { state: "unread", detail: `the stance is WAIT · ▲ ${t("long") ?? "—"} · ▼ ${t("short") ?? "—"}` }, label: "not evaluated" };
    }
    return { one: { state: s, detail: noVenue(str(gate.words) ?? "") }, label: s === "unread" ? "not evaluated" : s === "skip" ? "does not apply" : undefined };
  }
  if (id === "final") return { one: { state: "read", detail: eaLine(g) }, label: eaSide(g) };
  if (id === "omega") return { one: { state: "read", detail: `control ${str(obj(g?.execution)?.control_mode) ?? "active"} · ${eaSide(g) === "NONE" ? "nothing to place" : eaSide(g) === "—" ? "the signal not evaluated" : `${eaSide(g)} to place`}` } };
  if (id === "flag_control") {
    const x = obj(g?.execution);
    if (!x) return { one: { state: "unread", detail: "the EA signal could not be read" } };
    return x.kill === true ? { one: { state: "fail", detail: `killed (${str(x.kill_source) ?? "—"})` }, label: "killed" } : x.paused === true ? { one: { state: "fail", detail: "paused: no new entry" }, label: "paused" } : { one: { state: "pass", detail: `control ${str(x.control_mode) ?? "active"}` }, label: str(x.control_mode) ?? "active" };
  }
  if (id === "flag_blackout") {
    const x = obj(g?.execution);
    if (!x) return { one: { state: "unread", detail: "the EA signal could not be read" } };
    const w = obj(x.blackout_window);
    if (x.blackout !== true && x.blackout !== false) return { one: { state: "unread", detail: "not stored: Omega's planner notes a blackout only when it plans a side on the latest decision" }, label: "not evaluated" };
    return x.blackout === true ? { one: { state: "fail", detail: str(x.blackout_reason) ?? "Omega's planner noted a blackout" }, label: "blackout" } : { one: { state: "pass", detail: `no high-impact USD event in the window (${num(w?.before_min) ? w?.before_min : "—"} min before, ${num(w?.after_min) ? w?.after_min : "—"} after)` }, label: "clear" };
  }
  return { one: { state: "unread", detail: "" } };
}

/** The node's overall state (its icon): any side failing is fail, all unread is unread, else pass; one-result nodes their own. */
export function overallOf(r: Result): State {
  if (r.one) return r.one.state;
  const s = [r.long?.state, r.short?.state];
  if (s.includes("fail")) return "fail";
  if (s.every((x) => x === "unread" || x === "skip")) return "unread";
  return "pass";
}

/** Why the stored signal state does not cover the latest decision (src/gating-view.mjs executionPart), or null. */
export const unreadReason = (g: any): string | null => { const r = str(obj(g?.execution)?.unread_reason); return r ? noVenue(r) : null; };
/** What the EA receives: BUY, SELL or NONE ("—" without a stored signal for this decision). */
export function eaSide(g: any): string {
  const s = obj(obj(g?.execution)?.signal);
  return s && !unreadReason(g) ? (s.side === "BUY" || s.side === "SELL" ? s.side : "NONE") : "—";
}
/** The EA's line: the side, or NONE with what it awaits (a WAIT has no awaiting_reason); unread with the reason. */
export function eaLine(g: any): string {
  const s = obj(obj(g?.execution)?.signal);
  if (!s) return "the EA signal state could not be read";
  const why = unreadReason(g);
  if (why && obj(g?.decision)?.stance !== "WAIT") return `not evaluated: ${why}`;
  if (s.side === "BUY" || s.side === "SELL") return `side ${s.side}${str(s.trade_agent) ? ` · ${s.trade_agent}` : ""}`;
  const r = str(s.awaiting_reason);
  return r ? `side NONE · awaiting ${str(s.awaiting_side) ?? "—"}: ${r}` : `side NONE · ${obj(g?.decision)?.stance === "WAIT" ? "a WAIT has no awaiting_reason" : "nothing awaited"}`;
}

/** The decision's choice of strategy in words (no price). */
export function strategyLine(g: any): string {
  const d = obj(g?.decision);
  const t = obj(d?.trade), s = obj(d?.selection), st = obj(d?.strategy);
  if (t?.agent) return `${t.agent} · ${t.action === "ENTER_MARKET" ? "at market" : t.action === "ENTER_LIMIT" ? "limit" : String(t.action ?? "—").toLowerCase()}${num(t.rrr) ? ` · ${rText(t.rrr)}` : ""}`;
  if (s?.agent) return `${s.agent} (${s.mode ?? "—"})${str(s.reason) ? ` · ${s.reason}` : ""}`;
  if (st) return `strategy engine ${String(st.decision ?? "—")} · ${String(st.state ?? "—").toLowerCase().replace(/_/g, " ")} (not traded)`;
  return "—";
}

// ---------------------------------------------------------------- edges

export type EdgeState = "pass" | "fail" | "unread";
/** The colour of an edge out of a state: pass and read ok, fail red, the rest grey and dashed. */
export const edgeOf = (s: State | undefined): EdgeState => (s === "pass" || s === "read" ? "pass" : s === "fail" ? "fail" : "unread");

// ---------------------------------------------------------------- witnesses

export type Witness = { key: string; label: string; weight: number | null; lean: number | null; side: string | null; decision: string | null; confidence: number | null; counts: boolean; available: boolean; stale: boolean; liquidity: boolean; at: string | null; state: string | null; leanReason: string | null };
/** Pure: the witness cards in the decision's order, then LIQUIDITY; before a read, the keys with nothing known. */
export function witnessesOf(g: any): Witness[] {
  const w = obj(g?.witnesses);
  const cards = arr(w?.cards).filter((c: any) => obj(c) && str(c.key));
  const list: Witness[] = (cards.length ? cards : WITNESS_KEYS.map((key) => ({ key }))).map((c: any) => ({
    key: String(c.key), label: str(c.label) && c.label !== c.key ? c.label : WITNESS_LABEL[c.key] ?? String(c.key),
    weight: num(c.weight) ? c.weight : null, lean: num(c.lean) ? c.lean : null, side: str(c.side), decision: str(c.decision), confidence: num(c.confidence) ? c.confidence : null,
    counts: c.counts !== false && c.key !== "SESSION", available: c.available === true, stale: c.stale === true, liquidity: false, at: str(c.at), state: str(c.state), leanReason: null
  }));
  const l = obj(w?.liquidity);
  list.push({ key: "LIQUIDITY", label: WITNESS_LABEL.LIQUIDITY, weight: num(l?.weight) ? l?.weight : null, lean: num(l?.lean) ? l?.lean : null, side: str(l?.side), decision: null, confidence: null, counts: false, available: Boolean(l), stale: false, liquidity: true, at: null, state: null, leanReason: str(l?.lean_reason) });
  return list;
}
/** Whether a witness's weight reaches the quorum's shares: counted, available, fresh and directional (|lean| ≥ the band). */
export function directional(w: Witness, band = 0.15): boolean {
  return w.counts && w.available && !w.stale && w.lean != null && Math.abs(w.lean) >= band;
}
/** The lean's direction tone and glyph (|lean| under the band is neutral). */
export function leanTone(lean: number | null, band = 0.15): { tone: Tone; glyph: string } {
  if (lean == null) return { tone: "off", glyph: "" };
  return lean >= band ? { tone: "bull", glyph: "▲" } : lean <= -band ? { tone: "bear", glyph: "▼" } : { tone: "neutral", glyph: "·" };
}
export const signedText = (x: number | null) => (x == null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}`);
export const weightText = (x: number | null) => (x == null ? "—" : x.toFixed(3).replace(/^0/, ""));
export const witnessNodeId = (key: string) => `w_${key}`;

// ---------------------------------------------------------------- the heading

export type Fresh = { tone: Tone; text: string; title: string };
/** The decision's freshness as the server rated it (src/gating-view.mjs freshnessOf); the page never recomputes it. */
export function freshOf(g: any): Fresh | null {
  const f = obj(obj(g?.decision)?.freshness);
  if (!f) return null;
  const age = num(f.age_seconds) ? f.age_seconds : null;
  const ageText = age == null ? "" : age < 3600 ? ` · ${Math.round(age / 60)}m` : ` · ${Math.round(age / 3600)}h`;
  const title = str(f.rule) ?? "";
  switch (f.status) {
    case "ok": return { tone: "ok", text: `fresh${ageText}`, title };
    case "late": return { tone: "late", text: `late${ageText}`, title };
    case "off": return { tone: "off", text: "market closed", title };
    default: return { tone: "fault", text: `fault${ageText}`, title };
  }
}
/** "08:45 UTC · 15:45 GMT+7" of an ISO time, "—" without one. */
export function clockPair(iso: unknown): string {
  const ms = Date.parse(String(iso ?? ""));
  return Number.isFinite(ms) && ms > 0 ? `${utcClockOf(ms)} UTC · ${gmt7ClockOf(ms)} GMT+7` : "—";
}
export { pctText as pct, rText };

// ---------------------------------------------------------------- controls (owner only; each an existing route)

/** A refusal carries the route's `preview` when it sends one (PR-G2.2: a `stale` confirm answers with the fresh preview). */
export type OwnerResult = { ok: true; data: any } | { ok: false; error: string; preview?: any };
/**
 * One owner POST to an existing route of the Omega Worker, with the Omega page's omegaJson rule (same origin, JSON; a
 * non-2xx answer or ok false is a failure, its `error` the code, else "HTTP <status>"). Never throws.
 */
export async function ownerPost(path: string, body: unknown, fetchImpl: typeof fetch = fetch): Promise<OwnerResult> {
  let res: Response;
  try {
    res = await fetchImpl(path, { method: "POST", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, error: "network" };
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok === false) {
    const error = typeof data?.error === "string" && data.error ? data.error.slice(0, 120) : `HTTP ${res.status}`;
    return obj(data?.preview) ? { ok: false, error, preview: data.preview } : { ok: false, error };
  }
  return { ok: true, data };
}

/** A change the owner confirmed, per control kind. */
export type Change =
  /** An FS1 row's value; a token row (PR-G2.6's STRATEGY_VETOES_OFF) sends its on-list. */
  | { kind: "fs1"; key: string; value: SwitchValue }
  | { kind: "omega"; key: "be_commission_per_lot" | "be_slippage_points"; value: number }
  | { kind: "control"; mode: "active" | "paused" | "killed"; reason: string; confirm?: string }
  | { kind: "trading_mode"; mode?: string; action?: "auto" }
  | { kind: "strategy_arm"; strategy_id: string; action: "arm" | "disarm"; expected_version: number | null; request_id: string }
  /** PR-G2.2: the owner's confirmed knob value; `from` repeats the value the preview showed in force. */
  | { kind: "knob"; knob: string; value: number; from: number }
  | { kind: "knob_reset"; knob: string }
  /** PR-G2.3: the owner's room pin for a mode; `from` repeats the value the preview showed in force. */
  | { kind: "room_pin"; mode: string; value: number; from: number }
  | { kind: "room_unpin"; mode: string };

/** Pure: the route and body of one change (CONTROL_ROUTES; FS1's body is lib/featureSwitches.ts postBody's). */
export function requestOf(c: Change): { method: "POST"; path: string; body: Record<string, unknown> } {
  const r = CONTROL_ROUTES[c.kind === "knob_reset" ? "knob" : c.kind === "room_unpin" ? "room_pin" : c.kind];
  switch (c.kind) {
    case "fs1": return { ...r, body: { key: c.key, value: c.value } };
    case "omega": return { ...r, body: { [c.key]: c.value } };
    case "control": return { ...r, body: { mode: c.mode, reason: c.reason, ...(c.confirm ? { confirm: c.confirm } : {}) } };
    case "trading_mode": return { ...r, body: c.action ? { action: c.action } : { mode: c.mode } };
    case "strategy_arm": return { ...r, body: { strategy_id: c.strategy_id, action: c.action, request_id: c.request_id, expected_version: c.expected_version } };
    case "knob": return { ...r, body: { knob: c.knob, value: c.value, confirm: true, from: c.from } };
    case "knob_reset": return { ...r, body: { knob: c.knob, reset: true } };
    case "room_pin": return { ...r, body: { mode: c.mode, value: c.value, confirm: true, from: c.from } };
    case "room_unpin": return { ...r, body: { mode: c.mode, reset: true } };
  }
}

/** Sends one change: FS1 through its own helper (postSwitch), every other through ownerPost. Never throws. */
export async function sendChange(c: Change, fetchImpl: typeof fetch = fetch): Promise<OwnerResult> {
  if (c.kind === "fs1") {
    const r: PostResult = await postSwitch({ key: c.key, value: c.value }, fetchImpl);
    return r.ok ? { ok: true, data: r } : { ok: false, error: r.error };
  }
  const q = requestOf(c);
  return ownerPost(q.path, q.body, fetchImpl);
}

/** The Omega settings' bounds and value for a control (from /api/gating's omega part; settingsFrom's bounds). */
export function omegaSetting(g: any, key: string): { value: number | null; min: number; max: number; def: number | null } {
  const o = obj(g?.omega);
  const b = arr(obj(o?.bounds)?.[key]);
  const v = obj(o?.values)?.[key], d = obj(o?.defaults)?.[key];
  return { value: num(v) ? v : null, min: num(b[0]) ? b[0] : 0, max: num(b[1]) ? b[1] : 0, def: num(d) ? d : null };
}
/** Pure: an Omega number the owner typed, refused outside the bounds (the server checks again). */
export function omegaValueError(key: string, v: number, min: number, max: number): string | null {
  return Number.isFinite(v) && v >= min && v <= max ? null : `${key} must be a number from ${min} to ${max}`;
}
/** An FS1 number row's bounds and step (PR-G2.1: the FS1 GET carries `number` beside its steps), or null. */
export type NumberSpec = { min: number; max: number; step: number; unit: string | null };
export function numberOf(raw: any): NumberSpec | null {
  const n = obj(raw?.number);
  return n && num(n.min) && num(n.max) && num(n.step) && n.step > 0 && n.max >= n.min ? { min: n.min, max: n.max, step: n.step, unit: str(n.unit) } : null;
}
/** Pure: the next value of a number row one step up (dir 1) or down (-1), held inside its bounds, as the row's text. */
export function stepNumber(current: unknown, dir: 1 | -1, n: NumberSpec): string {
  const v = Number(current);
  const base = Number.isFinite(v) ? v : n.min;
  const next = Math.min(n.max, Math.max(n.min, base + dir * n.step));
  return String(Math.round(next * 1e6) / 1e6);
}
/** Pure: a token row's on-list after one token is tapped, from the list shown (the draft, else the value in force), in the row's token order. */
export function tapToken(tokens: string[], shown: string[], token: string): string[] {
  const on = new Set(shown);
  if (on.has(token)) on.delete(token); else on.add(token);
  return tokens.filter((t) => on.has(t));
}
/** Pure: the same on-list, whatever the order. */
export const sameTokens = (a: string[], b: string[]): boolean => a.length === b.length && a.every((t) => b.includes(t));
/** Pure: a token row's change in words, "off: prophet · back on: gmi"; for the vetoes, "veto off" and "veto back on". */
export function tokenChangeText(before: string[], after: string[], noun: string | null = null): string {
  const off = before.filter((t) => !after.includes(t)), on = after.filter((t) => !before.includes(t));
  const w = noun ? `${noun} ` : "";
  return [off.length ? `${w}off: ${off.join(", ")}` : null, on.length ? `${w}back on: ${on.join(", ")}` : null].filter(Boolean).join(" · ") || "no change";
}
/** The words beside a token row's toggles: what a pressed token means. */
export const TOKEN_HINT: Record<string, string> = {
  STRATEGY_VETOES_OFF: "A lit veto is on and blocks its side; tap one to take it off (no block, no caution; the decision names it in waived_vetoes)."
};
/** "30–240 minutes, step 15". */
export const numberText = (n: NumberSpec) => `${n.min}–${n.max}${n.unit ? ` ${n.unit}` : ""}, step ${n.step}`;
export const ERA_WARNING = "Changing this starts a new parity era.";
export const EV_WARNING = "Not an era switch. ev: a change restarts the mode evidence (rule_version moves, so the mode selector counts setups again).";
export const OWNER_ONLY = "Owner only: viewer.can_control is false, so the control is not shown.";
export const CONTROL_HINT: Record<ControlKind, string> = {
  fs1: `writes POST ${FS_PATH} (setFeatureSwitch): one Telegram line and an audit row; takes effect within ~30 s`,
  omega: "writes POST /omega/api/settings (writeSettings): validation, an audit row and, for an era switch, a new era",
  control: `writes POST /omega/api/control: ${ROUTES_TEXT}, audited; applied at the next EA poll`,
  trading_mode: `writes POST /omega/api/trading-mode: ${ROUTES_TEXT}; the next decision uses it`,
  strategy_arm: `writes POST /omega/api/strategy-arm: ${ROUTES_TEXT}; read again at signal time`,
  knob: "writes POST /omega/api/council-knobs (setCouncilKnob): a preview with the shadow evidence first, then the confirm; an Omega event and one Telegram line; the next decision uses it",
  room_pin: "writes POST /omega/api/room-pin (setRoomPin): a preview with the learner's value and replay first, then the confirm; an Omega event and one Telegram line; the next decision uses it"
};

// ---------------------------------------------------------------- PR-G2.2: the council knobs (owner write)

/** The owner-writable council knobs, in the order the page lists them (src/council-knob-owner.mjs OWNER_KNOB_IDS). */
export const KNOB_IDS = ["decision.min_confidence", "decision.min_rrr.intraday", "decision.min_rrr.swing", "decision.quorum_min.scalp", "decision.quorum_min.intraday", "decision.quorum_min.swing"] as const;
export type Knob = {
  id: string; label: string; unit: string | null;
  /** In force: the live value, else the code's. */
  value: number | null; code: number | null; live: number | null;
  /** The owner's bounds: the registry's, min raised to 0.40 for min_confidence while the calibration is not on. */
  min: number; max: number; step: number;
  set_by: "owner" | "tuner" | null; ownerWrite: boolean;
  /** When the live value was set (the owner's or, since PR-G2.4, the tuner's); for the owner's write also the value before it and the pre-registered revert. */
  since: string | null; from: number | null; revert: { losing_trades: number; net_below_r: number; mode: string } | null;
};
/** Pure: one knob as /api/gating's thresholds.knobs gives it (src/gating-view.mjs thresholdPart), or null. */
export function knobOf(g: any, id: string): Knob | null {
  const k = arr(obj(g?.thresholds)?.knobs).find((x: any) => x?.id === id);
  if (!obj(k) || !num(k.min) || !num(k.max) || !num(k.step) || !(k.step > 0)) return null;
  const o = obj(k.owner), rv = obj(o?.revert);
  const code = num(k.code) ? k.code : null, live = num(k.live) ? k.live : null;
  return {
    id, label: str(k.label) ?? id, unit: str(k.unit), value: live ?? code, code, live,
    min: num(k.owner_min) ? k.owner_min : k.min, max: k.max, step: k.step,
    set_by: k.set_by === "owner" || k.set_by === "tuner" ? k.set_by : null, ownerWrite: k.owner_write === true,
    since: str(o?.since) ?? str(k.since), from: num(o?.from) ? o!.from : null,
    revert: rv && num(rv.losing_trades) && num(rv.net_below_r) ? { losing_trades: rv.losing_trades, net_below_r: rv.net_below_r, mode: str(rv.mode) ?? "all" } : null
  };
}
const decimals = (step: number) => Math.min(4, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
/** "0.45", "1.5R": a knob value at its step's precision. */
export function knobText(v: unknown, k: { step: number; unit: string | null }): string {
  if (!num(v)) return "—";
  const t = v.toFixed(decimals(k.step));
  return k.unit === "R" ? `${t}R` : t;
}
/** Pure: the knob one step up (1) or down (-1), held inside the owner's bounds, rounded to the step. */
export function stepKnob(current: unknown, dir: 1 | -1, k: { min: number; max: number; step: number }): number {
  const base = num(current) ? current : k.min;
  const next = Math.min(k.max, Math.max(k.min, Math.round((base + dir * k.step) / k.step) * k.step));
  return Number(next.toFixed(decimals(k.step) + 2));
}
/** "0.45–0.70, step 0.05". */
export const knobRangeText = (k: Knob) => `${knobText(k.min, k)}–${knobText(k.max, k)}, step ${k.step}`;
/** The preview's request: { knob, value } only, never confirm (the route writes nothing for it). */
export const knobPreviewBody = (knob: string, value: number) => ({ knob, value });
/** PR-G2.2: the preview POST (no write): the knob's shadow evidence for the value. Never throws. */
export function previewKnob(knob: string, value: number, fetchImpl: typeof fetch = fetch): Promise<OwnerResult> {
  return ownerPost(CONTROL_ROUTES.knob.path, knobPreviewBody(knob, value), fetchImpl);
}
const signedR = (x: unknown) => (num(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x)}R` : "n/a");
/** Pure: the preview's shadow evidence in words (council-knob-tuning.mjs knobEvidence: the R the value would have changed). */
export function knobEvidenceLines(ev: any): string[] {
  const e = obj(ev);
  if (!e) return ["no shadow evidence read"];
  const n = num(e.changed) ? e.changed : 0;
  return [
    `${n} decision${n === 1 ? "" : "s"} over the last 60 days would have traded differently (${num(e.removed) ? e.removed : 0} fewer, ${num(e.added) ? e.added : 0} more, ${num(e.switched) ? e.switched : 0} switched side)`,
    `mean gain ${signedR(e.mean_gain_r)} per changed decision · newest quarter ${signedR(e.recent_gain_r)} · bootstrap 2.5% bound ${signedR(e.bootstrap_low_r)}`,
    e.pass === true ? "the tuner's own gate passes this value" : `the tuner's gate does not pass it${str(e.reason) ? `: ${e.reason}` : ""}`
  ];
}
/** Pure: the pre-registered revert in words (council-knob-owner.mjs OWNER_KNOB_REVERT). */
export function knobRevertText(r: any): string {
  const x = obj(r);
  const n = num(x?.losing_trades) ? x!.losing_trades : 5, net = num(x?.net_below_r) ? x!.net_below_r : 0;
  const mode = str(x?.mode) ?? "all";
  return `goes back by itself once ${n} closed Omega trades since the write lost (${mode === "all" ? "every mode" : `${mode} mode`}) while their net is below ${net}R; checked hourly, with an Omega event and one Telegram line`;
}
/** The route's refusals in words (omega.mjs POST /api/council-knobs, council-knob-owner.mjs setOwnerKnob). */
export const KNOB_ERRORS: Record<string, string> = {
  stale: "the value in force moved since the preview; the fresh preview is below, confirm again or cancel",
  below_floor: "min_confidence stays at 0.40 or above while the confidence calibration is not on",
  unchanged: "that is already the value in force",
  invalid_value: "outside the knob's bounds or off its step",
  unknown_knob: "not an owner-writable knob",
  not_owner_held: "the owner does not hold this knob; nothing to reset",
  owner_only: "viewer.can_control is false. Nothing changed.",
  same_origin_only: "the request did not come from this page. Nothing changed.",
  council_knobs_unavailable: "the AI Worker has no setCouncilKnob yet. Nothing changed.",
  council_knob_failed: "the AI Worker did not answer. Nothing changed.",
  unavailable: "the knob store could not be read. Nothing changed.",
  network: "the request did not reach the Omega Worker. Nothing changed."
};
export const knobErrorWords = (code: string) => KNOB_ERRORS[code] ?? "refused. Nothing changed.";

// ---------------------------------------------------------------- PR-G2.3: the room pin per trading mode (owner write)

export type RoomSource = "default" | "auto_tuned" | "owner_pinned" | "frozen";
export const ROOM_SOURCE_WORD: Record<RoomSource, string> = { default: "default", auto_tuned: "learner", owner_pinned: "owner pin", frozen: "frozen" };
export type Room = {
  mode: string; value: number; source: RoomSource; learner: number | null; since: string | null;
  min: number; max: number; step: number; ownerWrite: boolean; frozen: boolean;
};
/** Pure: one mode's room as /api/gating gives it (thresholds.room_atr_modes, src/room-pin.mjs readRoomPins), or null. */
export function roomOf(g: any, mode: string): Room | null {
  const t = obj(g?.thresholds);
  const r = obj(obj(t?.room_atr_modes)?.[mode]);
  if (!r || !num(r.value)) return null;
  const b = arr(t?.room_atr_bounds), pin = obj(t?.room_pin);
  const source: RoomSource = r.source === "auto_tuned" || r.source === "owner_pinned" || r.source === "frozen" ? r.source : "default";
  return {
    mode, value: r.value, source, learner: num(r.learner) ? r.learner : null, since: str(r.since),
    min: num(b[0]) ? b[0] : 0.5, max: num(b[1]) ? b[1] : 1.5, step: num(pin?.step) && pin!.step > 0 ? pin!.step : 0.05,
    ownerWrite: pin?.owner_write === true, frozen: source === "frozen"
  };
}
/** "1.15× ATR": a room value (times the 1H average range). */
export const roomText = (v: unknown) => (num(v) ? `${Number(v.toFixed(2))}× ATR` : "—");
/** Pure: the room one step up or down inside its bounds, rounded to the step. */
export const stepRoom = (current: unknown, dir: 1 | -1, r: { min: number; max: number; step: number }) => stepKnob(current, dir, r);
/** The preview's request: { mode, value } only, never confirm. */
export const roomPreviewBody = (mode: string, value: number) => ({ mode, value });
/** PR-G2.3: the preview POST (no write): the learner's value and its replay of the mode. Never throws. */
export function previewRoomPin(mode: string, value: number, fetchImpl: typeof fetch = fetch): Promise<OwnerResult> {
  return ownerPost(CONTROL_ROUTES.room_pin.path, roomPreviewBody(mode, value), fetchImpl);
}
const VERDICT_WORDS: Record<string, string> = { collecting: "still collecting", not_better: "not better than the value in force", holdout_failed: "better in discovery, failed the holdout" };
const verdictWords = (v: unknown) => { const t = str(v) ?? ""; return t.startsWith("better_than_active") ? "better than the value in force" : VERDICT_WORDS[t] ?? (t || "—"); };
/** Pure: the preview's replay in words (room-pin.mjs roomPinEvidence: the learner's last 21 days of the mode). */
export function roomEvidenceLines(ev: any, value: number | null): string[] {
  const e = obj(ev);
  if (!e) return ["no replay read for this mode"];
  const n = (x: unknown) => (num(x) ? x : 0);
  const lines = [`${n(e.decisions)} decisions over the learner's last 21 days, ${n(e.scored)} scored; at the value in force (${roomText(e.active)}) ${pctText(e.accuracy)} right, ${n(e.entries_taken)} entries`];
  const a = obj(e.arm);
  lines.push(a
    ? `the learner's arm at ${roomText(a.value)}: ${verdictWords(a.verdict)} · ${pctText(a.accuracy)} right against ${pctText(a.control_accuracy)} for the value in force, over ${n(a.same_decisions)} decisions (${n(a.differing_decisions)} decided differently)`
    : `the learner has no arm at ${roomText(value)} (its arms sit 0.25 either side of the value in force): this value is untested`);
  return lines;
}
export const ROOM_ERRORS: Record<string, string> = {
  room_tuning_frozen: "ROOM_TUNING_MODE is default: every mode holds 1 and a pin is refused. Nothing changed.",
  stale: "the value in force moved since the preview; the fresh preview is below, confirm again or cancel",
  unchanged: "the mode is pinned at that value already",
  invalid_value: "outside 0.5–1.5 or off the 0.05 step",
  unknown_mode: "not a trading mode",
  not_pinned: "the mode is not pinned; nothing to unpin",
  owner_only: "viewer.can_control is false. Nothing changed.",
  same_origin_only: "the request did not come from this page. Nothing changed.",
  room_pin_unavailable: "the AI Worker has no setRoomPin yet. Nothing changed.",
  room_pin_failed: "the AI Worker did not answer. Nothing changed.",
  unavailable: "the learner's state could not be read. Nothing changed.",
  network: "the request did not reach the Omega Worker. Nothing changed."
};
export const roomErrorWords = (code: string) => ROOM_ERRORS[code] ?? "refused. Nothing changed.";
export const ROOM_FROZEN_TEXT = "Frozen: ROOM_TUNING_MODE is default, so every mode holds 1× ATR and the learner and the owner's pin are both off. It changes through the config (a PR).";

// ---------------------------------------------------------------- the ICT setup node (price-masked)

const ICT_STATE_TEXT: Record<string, string> = {
  none: "no setup", liquidity_swept: "liquidity swept", displacement: "displacement", mss_confirmed: "MSS confirmed",
  in_fvg_or_ote: "in FVG / OTE", invalidated: "invalidated", expired: "expired"
};
const ICT_SOURCE_TEXT: Record<string, string> = { EQL: "equal lows", EQH: "equal highs", PDL: "PDL", PDH: "PDH", swing_low: "a swing low", swing_high: "a swing high" };
/** Pure: the ICT node's label: the state, or the plan's conflict / agreement with a live setup. */
export function ictLabel(x: any): string {
  if (x?.agreement === "conflict") return "conflict";
  if (x?.agreement === "agree") return "agrees";
  return ICT_STATE_TEXT[str(x?.state) ?? "none"] ?? "—";
}
/** Pure: the ICT node's state: a conflict reads as a caution (read), a live setup the plan agrees with as pass. */
export function ictStateOf(x: any): State {
  if (x?.agreement === "agree") return "pass";
  if (x?.state === "none" || !x?.state) return "skip";
  return "read";
}
/** Pure: the ICT node's line: the stages, the side and its trend, the kill zone, the levels in ATR, the plan's agreement. */
export function ictLine(x: any): string {
  const st = str(x?.state) ?? "none";
  if (st === "none") return `no ICT setup at this close${str(x?.reason) ? ` (${String(x.reason).replace(/_/g, " ")})` : ""}`;
  const side = str(x?.side) === "BUY" ? "▲ bullish" : str(x?.side) === "SELL" ? "▼ bearish" : "—";
  const trend = x?.with_trend === true ? "with the H1/H4 trend" : x?.with_trend === false ? "counter-trend" : "no H1/H4 trend";
  const sw = obj(x?.sweep), dp = obj(x?.displacement), ms = obj(x?.mss), kz = obj(x?.kill_zone), af = obj(x?.atr_from_close), tr = obj(x?.trigger);
  const parts = [
    `${side} · ${ICT_STATE_TEXT[st] ?? st}${str(x?.reason) ? ` (${String(x.reason).replace(/_/g, " ")})` : ""} · ${trend}`,
    sw ? `swept ${ICT_SOURCE_TEXT[str(sw.source) ?? ""] ?? "liquidity"}${num(sw.bars_ago) ? ` ${sw.bars_ago} bars ago` : ""}${sw.lens_b ? " (lens B agrees)" : ""}` : null,
    dp ? `displacement ${str(dp.kind) ?? ""}${num(dp.body_atr) ? ` ${fixed(dp.body_atr)} ATR` : ""}` : null,
    ms ? `${str(ms.kind) ?? "MSS"}` : null,
    kz && (kz.at_sweep || kz.now) ? `kill zone ${String(kz.at_sweep ?? kz.now).replace("_", " ")}` : null,
    af && num(af.invalidation) ? `invalidation ${fixed(af.invalidation)} ATR away` : null,
    af && num(af.target) ? `target (${str(x?.target_kind) ?? "liquidity"}) ${fixed(af.target)} ATR away` : null,
    tr ? `5m trigger ${tr.fired ? `fired (${str(tr.kind) ?? ""})` : String(str(tr.status) ?? "—").replace(/_/g, " ")}` : null,
    x?.agreement === "conflict" ? `the ${str(x?.stance) ?? "plan"} conflicts with it (a caution in on)` : x?.agreement === "agree" ? `the ${str(x?.stance) ?? "plan"} agrees (confluence in on)` : null
  ];
  return parts.filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------- the MSS witness node (price-free)

/** The MSS record names its charts by label (5m, 15m, 1H, 4H, 1D); older forms map to them. */
export const MSS_TF_LABEL: Record<string, string> = { "5": "5m", "15": "15m", "60": "1H", "240": "4H", D: "1D", "5m": "5m", "15m": "15m", "1H": "1H", "4H": "4H", "1D": "1D" };
/** Pure: the MSS node's label: would change to …, the lean's side, or not counted. */
export function mssLabel(m: any): string {
  if (m?.would_change) return `would → ${str(m?.to) ?? "—"}`;
  if (!m?.counted && !m?.available) return "no fresh MSS";
  const l = num(m?.lean) ? m.lean : 0;
  return l >= 0.15 ? "▲ score" : l <= -0.15 ? "▼ score" : "neutral";
}
/** Pure: the MSS node's line: the lean, the fresh charts, the 4H/1D structure and the counterfactual. */
export function mssLine(m: any): string {
  const fresh = arr(m?.charts).filter((c: any) => c?.fresh && c?.side).map((c: any) => `${MSS_TF_LABEL[c.tf] ?? c.tf} ${c.kind ?? "MSS"} ${c.side === "buy" ? "▲" : "▼"}`);
  const lean = num(m?.lean) ? `score ${m.lean >= 0 ? "+" : ""}${fixed(m.lean)}` : "no score";
  const cf = m?.would_change ? `with it the replay reads ${str(m?.replay_with) ?? "—"} instead of ${str(m?.replay_without) ?? "—"}` : `the replay is unchanged (${str(m?.replay_with) ?? "—"})`;
  return [`${str(m?.mode) ?? "—"} · ${lean}`, fresh.length ? fresh.join(", ") : "no fresh MSS", m?.htf ? `4H/1D ${m.htf}` : null, cf].filter(Boolean).join(" · ");
}
/** Pure: the per-timeframe rows of the MSS table (price-free). */
export function mssRows(m: any): { tf: string; side: string; kind: string; age: string; fresh: boolean; trend: string; weight: string }[] {
  return arr(m?.charts).map((c: any) => ({
    tf: MSS_TF_LABEL[c?.tf] ?? String(c?.tf ?? "—"),
    side: c?.side === "buy" ? "▲ buy" : c?.side === "sell" ? "▼ sell" : "—",
    kind: c?.kind ? `${c.kind}${c?.tier ? ` · ${c.tier}` : ""}` : "—",
    age: num(c?.bars_ago) ? `${c.bars_ago} bars` : "—",
    fresh: c?.fresh === true,
    trend: c?.with_trend === true ? "with" : c?.with_trend === false ? "counter" : "—",
    weight: num(c?.weight) ? fixed(c.weight) : "—"
  }));
}
/** Pure: the 7-day tally's line, or null. */
export function mssTallyLine(t: any): string | null {
  if (!t || !num(t?.decisions)) return null;
  const to = obj(t?.to);
  return `${t.days ?? 7}d: ${t.decisions} decisions · with a fresh MSS ${num(t?.counted) ? t.counted : 0} · would change ${num(t?.would_change) ? t.would_change : 0} (to BUY ${num(to?.BUY) ? to?.BUY : 0} · to SELL ${num(to?.SELL) ? to?.SELL : 0} · to WAIT ${num(to?.WAIT) ? to?.WAIT : 0})`;
}

// ---------------------------------------------------------------- Gating phase 2, item 7: the witness weights

/**
 * The Decision Engine's witness weights as GET /api/weighting/engine gives them (src/witness-tuning.mjs readWitnessTuning):
 * the active set beside the B-11 starting set, who set it and since when, the tuner's replay of the arms around it, the
 * reverse shadow and the history. Since #837 the owner may pin a set (owner_pin, below); since 2026-12-04 the pin is the
 * tuner's seed: the tuner keeps running from it and a better set replaces it.
 */
// SW2: no witness is fixed any more (SESSION is a tuned part of the Technical card); the server's bounds say so.
export const WEIGHTS_BOUNDS = { min: 0.01, max: 0.28, fixed: "" } as const;
export const TUNER_MODE_WORD: Record<string, string> = {
  auto: "auto: the tuner is running normally; an hourly sweep may move one signal source at a time",
  default: "frozen at the B-11 set (WITNESS_TUNING_MODE default)",
  off: "off: GLOBAL_DECISION_WEIGHTED is off, so the base set of 8 counts",
  owner_pinned: "running from the owner's set: an hourly sweep replaces it only with a set better on discovery and holdout (Holm), and the reverse shadow may roll it back to the set before the pin"
};
/** Shown beside "Set weights manually" while nothing is pinned. */
export const WEIGHTS_UNPINNED_NOTE = "Nothing is pinned, so the tuner runs normally. To pin your own set, use Set weights manually: preview its impact, then confirm; your set is active at once and the tuner keeps running from it.";
export const WEIGHTS_SOURCE_WORD: Record<string, string> = { auto_tuned: "the tuner", default: "B-11 default", base: "base set (unweighted)", owner: "the owner" };
export const ARM_VERDICT_WORD: Record<string, string> = {
  collecting: "collecting",
  not_better: "not better",
  holdout_failed: "better on discovery, failed the holdout",
  "better_than_active: activated automatically": "better: activated automatically"
};
export const HISTORY_KIND_WORD: Record<string, string> = { activated: "activated by the tuner", rolled_back: "rolled back by the reverse shadow", owner_pinned: "pinned by the owner", owner_resumed: "resumed by the owner (before 2026-12-04)" };
/** An older read without owner_pin: the section stays read only. */
export const WEIGHTS_READ_ONLY_NOTE = "Read only. This read carries no owner_pin, so the owner's pin is not offered here.";

export type WeightRow = { key: string; label: string; active: number | null; def: number | null; fixed: boolean };
export type WeightArm = { id: string; change: string; verdict: string; accuracy: number | null; control: number | null; differing: number; same: number; pHolm: number | null };
export type WeightsView = {
  mode: string; modeWord: string; id: string | null; source: string | null; sourceWord: string; activatedAt: string | null; change: string | null;
  rows: WeightRow[]; sum: number | null;
  rooms: number | null; scored: number | null; accuracy: number | null; entries: number | null; fidelity: number | null; windowDays: number | null;
  arms: WeightArm[]; armsTested: number; reverse: { previousId: string | null; rooms: number; previousAccuracy: number | null; activeAccuracy: number | null; pValue: number | null } | null;
  history: { kind: string; word: string; at: string | null; id: string | null; from: string | null }[];
};
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Pure: the GET body as the section reads it, or null when it is not a good read. Arms with a sample first, best accuracy first. */
export function weightsOf(w: any): WeightsView | null {
  const b = obj(w);
  if (!b || b.status !== "ok" || !obj(b.active)) return null;
  const a = obj(b.active)!, aw = obj(a.weights) ?? {}, dw = obj(b.default_weights) ?? {};
  const keys = [...Object.keys(dw), ...Object.keys(aw).filter((k) => !(k in dw))];
  const rows: WeightRow[] = keys.map((k) => ({ key: k, label: WITNESS_LABEL[k] ?? k, active: num(aw[k]) ? aw[k] : null, def: num(dw[k]) ? dw[k] : null, fixed: k === WEIGHTS_BOUNDS.fixed }));
  const vals = rows.map((r) => r.active).filter((v): v is number => v != null);
  const ctl = obj(b.control), fid = obj(b.replay_fidelity), rv = obj(b.reverse);
  const arms: WeightArm[] = arr(b.candidates).map((c: any) => ({
    id: str(c?.id) ?? "—", change: str(c?.change) ?? "—", verdict: str(c?.verdict) ?? "collecting",
    accuracy: num(c?.accuracy) ? c.accuracy : null, control: num(c?.control_accuracy) ? c.control_accuracy : null,
    differing: num(c?.differing_decisions) ? c.differing_decisions : 0, same: num(c?.same_decisions) ? c.same_decisions : 0,
    pHolm: num(obj(c?.discovery)?.p_holm) ? obj(c?.discovery)!.p_holm : null
  }));
  const tested = arms.filter((x) => x.verdict !== "collecting").sort((x, y) => (y.accuracy ?? -1) - (x.accuracy ?? -1));
  const mode = str(b.mode) ?? "auto", source = str(a.source);
  return {
    mode, modeWord: TUNER_MODE_WORD[mode] ?? mode, id: str(a.id), source, sourceWord: source ? WEIGHTS_SOURCE_WORD[source] ?? source : "—",
    activatedAt: str(a.activated_at), change: str(a.change), rows, sum: vals.length ? r4(vals.reduce((s, v) => s + v, 0)) : null,
    rooms: num(b.rooms) ? b.rooms : null, scored: num(ctl?.scored_rooms) ? ctl!.scored_rooms : null, accuracy: num(ctl?.accuracy) ? ctl!.accuracy : null,
    entries: num(ctl?.entries_taken) ? ctl!.entries_taken : null, fidelity: num(fid?.share) ? fid!.share : null, windowDays: num(b.window_days) ? b.window_days : null,
    arms: [...tested, ...arms.filter((x) => x.verdict === "collecting")], armsTested: tested.length,
    reverse: rv ? { previousId: str(rv.previous_id), rooms: num(rv.rooms) ? rv.rooms : 0, previousAccuracy: num(rv.previous_accuracy) ? rv.previous_accuracy : null, activeAccuracy: num(rv.active_accuracy) ? rv.active_accuracy : null, pValue: num(rv.p_value) ? rv.p_value : null } : null,
    history: arr(b.history).slice(-5).reverse().map((h: any) => ({ kind: str(h?.kind) ?? "—", word: HISTORY_KIND_WORD[str(h?.kind) ?? ""] ?? str(h?.kind) ?? "—", at: str(h?.at), id: str(h?.id), from: str(h?.from) }))
  };
}
/** "12.6%": a weight as a share (one decimal), "—" when absent. */
export const weightPct = (v: number | null): string => (v == null ? "—" : `${(Math.round(v * 1000) / 10).toFixed(1)}%`);
/** "+6.3 pts" or "−0.9 pts" against the B-11 set; "" when unchanged (under 0.05 points). */
export function weightDelta(active: number | null, def: number | null): string {
  if (active == null || def == null) return "";
  const d = Math.round((active - def) * 1000) / 10;
  return Math.abs(d) < 0.05 ? "" : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} pts`;
}
/** "54.2%": a replay accuracy (0..1) with one decimal, "—" when absent. */
export const accPct = (v: number | null): string => (v == null ? "—" : `${(Math.round(v * 1000) / 10).toFixed(1)}%`);
export const armAccuracyText = (x: WeightArm): string => (x.accuracy == null || x.control == null ? "no sample yet" : `${accPct(x.accuracy)} right against ${accPct(x.control)} for the active set, ${x.differing} of ${x.same} decided differently`);

// ---------------------------------------------------------------- item 7: the owner's pin of the witness weights (owner write)

/**
 * The owner's pin (#837, src/witness-tuning.mjs; the Omega Worker's routes, a person, same origin, JSON, the owner only):
 * POST /omega/api/witness-weights { weights } previews and { weights, confirm: true, from } pins (the tuner keeps running
 * from the owner's set); /replay { weights, days } is the read-only impact preview. The /resume route stays on the Omega
 * Worker as a no-op confirmation for compatibility (2026-12-04: nothing to resume); the page no longer calls it. The server
 * checks everything again; the page's checks only spare a refused round trip.
 */
export const WEIGHTS_ROUTES = { pin: "/omega/api/witness-weights", replay: "/omega/api/witness-weights/replay" } as const;
/** The word the owner types to confirm a pin. */
export const WEIGHTS_CONFIRM_WORD = "WEIGHTS";
/** The impact preview's windows (the route takes 1 to 21 days, the tuner's window). */
export const IMPACT_DAYS = [7, 14, 21] as const;
export type WeightsBounds = { keys: string[]; min: number; max: number; sumTolerance: number; decimals: number; fixed: Record<string, number>; outside: string[]; partMin?: number; groups?: Record<string, string[]> };
export type OwnerPin = {
  pinned: boolean; tuner: string; canPin: boolean; pinnedAt: string | null;
  autoBefore: { id: string; weights: Record<string, number> } | null;
  lastChange: { kind: string; at: string | null; id: string | null } | null;
  cooldownUntil: string | null; bounds: WeightsBounds;
  /** The owner's set the tuner replaced (information only), or null. */
  ownerSeed: { id: string; pinnedAt: string | null; replacedAt: string | null } | null;
};
const numMap = (x: any): Record<string, number> => Object.fromEntries(Object.entries(obj(x) ?? {}).filter(([, v]) => num(v))) as Record<string, number>;
/** Pure: the read's owner_pin (readWitnessTuning's ownerPinView), or null for an older read (the section stays read only). */
export function ownerPinOf(w: any): OwnerPin | null {
  const p = obj(obj(w)?.owner_pin);
  if (!p) return null;
  const b = obj(p.bounds), ab = obj(p.auto_before_pin), lc = obj(p.last_change), os = obj(p.owner_seed);
  const keys = arr(b?.keys).filter((k: unknown): k is string => typeof k === "string");
  return {
    pinned: p.pinned === true, tuner: str(p.tuner) ?? "auto", canPin: p.can_pin === true, pinnedAt: str(p.pinned_at),
    autoBefore: ab && str(ab.id) ? { id: ab.id, weights: numMap(ab.weights) } : null,
    lastChange: lc ? { kind: str(lc.kind) ?? "—", at: str(lc.at), id: str(lc.id) } : null,
    cooldownUntil: str(p.cooldown_until),
    ownerSeed: os && str(os.id) ? { id: os.id, pinnedAt: str(os.pinned_at), replacedAt: str(os.replaced_at) } : null,
    bounds: {
      keys: keys.length ? keys : Object.keys(obj(obj(w)?.default_weights) ?? {}),
      min: num(b?.min) ? b!.min : WEIGHTS_BOUNDS.min, max: num(b?.max) ? b!.max : WEIGHTS_BOUNDS.max,
      sumTolerance: num(b?.sum_tolerance) ? b!.sum_tolerance : 0.001, decimals: num(b?.decimals) ? b!.decimals : 4,
      fixed: obj(b?.fixed) ? numMap(b!.fixed) : {},
      outside: arr(b?.outside).filter((k: unknown): k is string => typeof k === "string"),
      // SW2: a composite card's part keys have their own floor; each card's parts together keep min to max.
      ...(num(b?.part_min) ? { partMin: b!.part_min } : {}),
      ...(obj(b?.groups) ? { groups: Object.fromEntries(Object.entries(b!.groups as Record<string, unknown>).map(([g, ks]) => [g, arr(ks).filter((k: unknown): k is string => typeof k === "string")])) } : {})
    }
  };
}
/** Why the pin is not offered, per tuner state (ownerPinView: can_pin only under auto and owner_pinned). */
export const PIN_REFUSED_WORD: Record<string, string> = {
  frozen: "The owner's pin is refused while the tuner is frozen (WITNESS_TUNING_MODE default holds B-11); it changes through the config.",
  off: "The owner's pin is refused while GLOBAL_DECISION_WEIGHTED is off: the engine counts the base set, unweighted."
};

export type WeightsDraft = Record<string, number>;
/** Pure: a set as the editor holds it: the bounds' witnesses in order, each to 4 decimals. */
export function draftOf(weights: Record<string, number>, b: WeightsBounds): WeightsDraft {
  return Object.fromEntries(b.keys.map((k) => [k, num(weights[k]) ? r4(weights[k]) : (b.fixed[k] ?? b.min)]));
}
/** Pure: the set's sum to 4 decimals. */
export const draftSum = (d: WeightsDraft): number => r4(Object.values(d).reduce((t, v) => t + (num(v) ? v : 0), 0));
/**
 * Pure: the set with one witness moved to `value` and every other witness that is neither fixed nor locked rescaled in
 * proportion so the set sums to 1, each held inside the bounds (the tuner's shiftWeights, with the owner's locks). The value
 * is held where the others can still absorb it; a fixed or locked witness, or one with nothing left to rescale, does not move.
 */
export function setDraftWeight(d: WeightsDraft, key: string, value: number, locked: string[], b: WeightsBounds): WeightsDraft {
  if (!(key in d) || key in b.fixed || locked.includes(key) || !Number.isFinite(value)) return d;
  const free = b.keys.filter((k) => k !== key && !(k in b.fixed) && !locked.includes(k));
  if (!free.length) return d;
  // SW2: a composite card's part key has its own floor (partMin); every other key the per-witness one.
  const parts = new Set(Object.values(b.groups ?? {}).flat());
  const floor = (k: string) => (parts.has(k) && num(b.partMin) ? b.partMin : b.min);
  const held = b.keys.filter((k) => k !== key && !free.includes(k)).reduce((t, k) => t + d[k], 0);
  const lo = Math.max(floor(key), 1 - held - free.length * b.max), hi = Math.min(b.max, 1 - held - free.reduce((t, k) => t + floor(k), 0));
  if (lo > hi) return d;
  const v = r4(Math.min(hi, Math.max(lo, value)));
  const out: WeightsDraft = { ...d, [key]: v };
  // Water-filling: share the room in proportion to the current weights; a witness pushed past a bound is held there.
  let pool = [...free], room = 1 - held - v;
  for (let guard = 0; guard < free.length + 1 && pool.length; guard += 1) {
    const base = pool.reduce((t, k) => t + d[k], 0);
    const next = pool.map((k) => [k, base > 0 ? room * d[k] / base : room / pool.length] as const);
    const over = next.filter(([k, x]) => x > b.max || x < floor(k));
    if (!over.length) { for (const [k, x] of next) out[k] = r4(x); pool = []; break; }
    for (const [k, x] of over) { out[k] = x > b.max ? b.max : floor(k); room -= out[k]; }
    pool = pool.filter((k) => !over.some(([o]) => o === k));
  }
  // The rounding residual goes to the largest free witness that can take it (as the tuner does).
  const residual = r4(1 - draftSum(out));
  if (residual) {
    const fit = [...free].sort((x, y) => out[y] - out[x]).find((k) => out[k] + residual >= floor(k) - 1e-9 && out[k] + residual <= b.max + 1e-9);
    if (fit) out[fit] = r4(out[fit] + residual);
  }
  // A move the server would refuse (a card's parts together out of bounds) is not made.
  return draftProblems(out, b).length ? d : out;
}
/**
 * Pure: why the server would refuse the set (ownerWeightsProblems: the tuner's witnessWeightsProblems and the fixed
 * witnesses), as its codes; empty when it would accept it.
 */
export function draftProblems(d: WeightsDraft, b: WeightsBounds): string[] {
  const out: string[] = [];
  for (const k of Object.keys(d)) if (!b.keys.includes(k)) out.push(`unknown_witness:${k}`);
  const parts = new Set(Object.values(b.groups ?? {}).flat());
  for (const k of b.keys) {
    const floor = parts.has(k) && num(b.partMin) ? b.partMin : b.min;
    if (!num(d[k])) out.push(`missing:${k}`);
    else if (d[k] < floor - 1e-9 || d[k] > b.max + 1e-9) out.push(`out_of_bounds:${k}`);
  }
  for (const [g, ks] of Object.entries(b.groups ?? {})) {
    if (!ks.every((k) => num(d[k]))) continue;
    const s = ks.reduce((t, k) => t + d[k], 0);
    if (s < b.min - 1e-9 || s > b.max + 1e-9) out.push(`card_bounds:${g}`);
  }
  if (!out.length && Math.abs(b.keys.reduce((t, k) => t + d[k], 0) - 1) > b.sumTolerance) out.push("sum_not_1");
  for (const [k, v] of Object.entries(b.fixed)) if (num(d[k]) && Math.abs(d[k] - v) > 1e-9) out.push(`fixed:${k}`);
  return out;
}
/** Pure: a refusal code in words ("daily room outside 2.0%–28.0%"). */
export function draftProblemText(code: string, b: WeightsBounds): string {
  const [kind, key] = code.split(":");
  const label = key ? WITNESS_LABEL[key] ?? key : "";
  switch (kind) {
    case "out_of_bounds": return `${label} outside ${weightPct(key && num(b.partMin) && Object.values(b.groups ?? {}).flat().includes(key) ? b.partMin : b.min)}–${weightPct(b.max)}`;
    case "card_bounds": return `the ${key === "MACRO" ? "Macro" : key === "TECHNICAL" ? "Technical" : key} card's parts together outside ${weightPct(b.min)}–${weightPct(b.max)}`;
    case "missing": return `${label} has no weight`;
    case "unknown_witness": return `${label} is not a tuned signal source`;
    case "fixed": return `${label} is fixed at ${weightPct(b.fixed[key] ?? null)}`;
    case "sum_not_1": return "the set does not sum to 1";
    default: return code;
  }
}
/** Pure: the witnesses the draft moves against a set, largest move first. */
export function draftChanges(d: WeightsDraft, from: Record<string, number>): { key: string; from: number | null; to: number }[] {
  return Object.keys(d).filter((k) => !num(from[k]) || Math.abs(d[k] - from[k]) >= 0.00005)
    .map((k) => ({ key: k, from: num(from[k]) ? from[k] : null, to: d[k] }))
    .sort((x, y) => Math.abs(y.to - (y.from ?? 0)) - Math.abs(x.to - (x.from ?? 0)));
}

/** The impact preview as the section shows it (witnessWeightsImpact's body), or null. */
export type ImpactView = {
  windowDays: number | null; decisions: number; replayed: number; activeId: string | null; proposedId: string | null; change: string | null;
  modes: { mode: string; decisions: number; long: { pass: number; fail: number }; short: { pass: number; fail: number } }[];
  differing: number; transitions: [string, number][];
  tuner: { scored: number; better: number; worse: number; p: number | null; accuracy: number | null; activeAccuracy: number | null; entries: number | null; activeEntries: number | null; minimum: number; meetsMinimum: boolean; significant: boolean; arms: number | null };
  fidelity: number | null; caveats: string[];
};
const n0 = (x: unknown) => (num(x) ? x : 0);
const MODE_ORDER = ["scalp", "intraday", "swing", "range"];
export function impactOf(r: any): ImpactView | null {
  const b = obj(r);
  if (!b || b.ok !== true || !obj(b.quorum_flips)) return null;
  const t = obj(b.tuner) ?? {};
  const modes = Object.entries(obj(b.quorum_flips)!).map(([mode, m]: [string, any]) => ({
    mode, decisions: n0(m?.decisions), long: { pass: n0(m?.long?.now_pass), fail: n0(m?.long?.now_fail) }, short: { pass: n0(m?.short?.now_pass), fail: n0(m?.short?.now_fail) }
  })).sort((x, y) => (MODE_ORDER.indexOf(x.mode) + 1 || 9) - (MODE_ORDER.indexOf(y.mode) + 1 || 9));
  const st = obj(b.stance);
  return {
    windowDays: num(b.window_days) ? b.window_days : null, decisions: n0(b.decisions), replayed: n0(b.replayed),
    activeId: str(obj(b.active)?.id), proposedId: str(obj(b.proposed)?.id), change: str(obj(b.proposed)?.change),
    modes, differing: n0(st?.differing),
    transitions: Object.entries(obj(st?.transitions) ?? {}).filter(([, v]) => num(v)).sort((x, y) => (y[1] as number) - (x[1] as number)) as [string, number][],
    tuner: {
      scored: n0(t.scored), better: n0(t.proposed_better), worse: n0(t.active_better), p: num(t.p_value) ? t.p_value : null,
      accuracy: num(t.proposed_accuracy) ? t.proposed_accuracy : null, activeAccuracy: num(t.active_accuracy) ? t.active_accuracy : null,
      entries: num(t.proposed_entries) ? t.proposed_entries : null, activeEntries: num(t.active_entries) ? t.active_entries : null,
      minimum: num(t.minimum_sample) ? t.minimum_sample : 200, meetsMinimum: t.meets_minimum_sample === true, significant: t.significant === true,
      arms: num(t.arms_around_proposed) ? t.arms_around_proposed : null
    },
    fidelity: num(obj(b.replay_fidelity)?.share) ? obj(b.replay_fidelity)!.share : null,
    caveats: arr(b.caveats).filter((c: unknown): c is string => typeof c === "string")
  };
}
/** "BUY → WAIT 7": a stance transition. */
export const transitionText = ([k, n]: [string, number]) => `${k.replace("->", " → ")} ${n}`;
/** Pure: the tuner's paired comparison in one sentence (the verdict the owner reads before the confirm). */
export function impactVerdict(v: ImpactView): string {
  const t = v.tuner;
  if (t.accuracy == null || t.activeAccuracy == null) return "The tuner's replay scored no decision for this set.";
  const d = Math.round((t.accuracy - t.activeAccuracy) * 1000) / 10;
  const where = Math.abs(d) < 0.05 ? "level with" : d > 0 ? `${d.toFixed(1)} pts over` : `${Math.abs(d).toFixed(1)} pts under`;
  const sample = t.meetsMinimum ? "" : ` Under the tuner's ${t.minimum}-decision minimum, so no verdict either way.`;
  const sig = t.significant ? " Better on the tuner's sign test." : t.meetsMinimum ? " Not better on the tuner's sign test." : "";
  return `Your set reads ${where} the active set on the tuner's own replay (${accPct(t.accuracy)} against ${accPct(t.activeAccuracy)} right over ${t.scored} paired decisions; ${t.better} better, ${t.worse} worse${t.p != null ? `, p ${t.p.toFixed(2)}` : ""}).${sig}${sample}`;
}
/** True when the owner's set reads worse than the active set (the page warns; nothing stops the owner). */
export const impactWorse = (v: ImpactView) => v.tuner.accuracy != null && v.tuner.activeAccuracy != null && v.tuner.accuracy < v.tuner.activeAccuracy - 0.0005;

/** The preview, impact and pin requests (bodies exactly as the routes read them). */
export const pinPreviewBody = (weights: WeightsDraft) => ({ weights });
export const pinConfirmBody = (weights: WeightsDraft, from: string) => ({ weights, confirm: true, from });
export const impactBody = (weights: WeightsDraft, days: number) => ({ weights, days });
/** The pin's preview (no write). Never throws. */
export const previewPin = (weights: WeightsDraft, f: typeof fetch = fetch) => ownerPost(WEIGHTS_ROUTES.pin, pinPreviewBody(weights), f);
/** The read-only impact preview (never writes). Never throws. */
export const previewImpact = (weights: WeightsDraft, days: number, f: typeof fetch = fetch) => ownerPost(WEIGHTS_ROUTES.replay, impactBody(weights, days), f);
/** The pin: `from` repeats the active set's id the preview showed (a moved set is refused as stale). Never throws. */
export const pinWeights = (weights: WeightsDraft, from: string, f: typeof fetch = fetch) => ownerPost(WEIGHTS_ROUTES.pin, pinConfirmBody(weights, from), f);

/** The routes' refusals in words (omega.mjs POST /api/witness-weights*, witness-tuning.mjs ownerGate and the owner writes). */
export const WEIGHTS_ERRORS: Record<string, string> = {
  stale: "the set in force moved since the preview; the fresh preview is below, confirm again or cancel",
  unchanged: "that is already the set in force",
  invalid_weights: "the server refused the set (each tuned signal source 1%–28%, a composite card's parts summed and a part from 0.5%, summing to 1). Nothing changed.",
  tuning_frozen: "WITNESS_TUNING_MODE is default: B-11 is frozen and a pin is refused. Nothing changed.",
  decision_unweighted: "GLOBAL_DECISION_WEIGHTED is off: the engine counts the base set and a pin is refused. Nothing changed.",
  owner_only: "viewer.can_control is false. Nothing changed.",
  same_origin_only: "the request did not come from this page. Nothing changed.",
  witness_weights_unavailable: "the AI Worker has no route for the signal source weights yet. Nothing changed.",
  witness_weights_failed: "the AI Worker did not answer. Nothing changed.",
  unavailable: "the tuner's state could not be read. Nothing changed.",
  network: "the request did not reach the Omega Worker. Nothing changed."
};
export const weightsErrorWords = (code: string) => WEIGHTS_ERRORS[code] ?? "refused. Nothing changed.";
export const WITNESS_WORD = WITNESS_LABEL;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "6 Dec 14:00 UTC · 6 Dec 21:00 GMT+7": a moment days away (the pin, the cooldown), each clock with its own day. */
export function dayClockPair(iso: unknown): string {
  const ms = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const u = new Date(ms), g = new Date(ms + 7 * 3_600_000);
  return `${u.getUTCDate()} ${MONTHS[u.getUTCMonth()]} ${utcClockOf(ms)} UTC · ${g.getUTCDate()} ${MONTHS[g.getUTCMonth()]} ${gmt7ClockOf(ms)} GMT+7`;
}

// ---------------------------------------------------------------- Gating polish (2026-12-10): the weight strip

/**
 * The strip's groups, in the canvas's order: the four TF rooms, the strategy agents, the strategy card, then the Macro and
 * Technical cards. A card's part keys come from the read's owner_pin.bounds.groups when it has them (the server's
 * COMPOSITE_GROUPS), else the keys below. A key no group names goes to "Other", so the strip always holds the whole set.
 */
export const STRIP_GROUPS: readonly { id: string; label: string; short: string; card?: string; keys: readonly string[] }[] = [
  { id: "rooms", label: "Rooms", short: "rooms", keys: ["D1", "H4", "H1", "M15"] },
  { id: "agents", label: "Strategy agents", short: "agents", keys: ["STRATEGY_AGENTS"] },
  { id: "strategy", label: "Strategy", short: "strategy", keys: ["STRATEGY"] },
  { id: "macro", label: "Macro", short: "macro", card: "MACRO", keys: ["MACRO_DRIVERS", "MACRO_CALENDAR", "NEWS"] },
  { id: "technical", label: "Technical", short: "tech", card: "TECHNICAL", keys: ["TREND_TF", "KEY_LEVELS", "REGIME", "SESSION", "TECH_STRUCTURE", "TECH_LIQUIDITY", "TECH_AMD", "TECH_PATTERNS", "TECH_HARMONICS"] }
];
/** Each group's fill opacity, darker down the list (the strip is one tone, the groups told apart by lightness). */
const STRIP_ALPHA = [0.95, 0.78, 0.64, 0.52, 0.42, 0.34];
export type WeightGroup = { id: string; label: string; short: string; alpha: number; keys: string[] };
/** Pure: `keys` in the strip's groups and order (empty groups left out; keys no group names go to a last "Other"). */
export function weightGroupsOf(keys: readonly string[], groups?: Record<string, string[]>): WeightGroup[] {
  const have = new Set(keys), used = new Set<string>();
  const out: WeightGroup[] = [];
  STRIP_GROUPS.forEach((g, i) => {
    const from = g.card && groups?.[g.card]?.length ? groups[g.card] : g.keys;
    const ks = from.filter((k) => have.has(k) && !used.has(k));
    ks.forEach((k) => used.add(k));
    if (ks.length) out.push({ id: g.id, label: g.label, short: g.short, alpha: STRIP_ALPHA[i], keys: ks });
  });
  const rest = keys.filter((k) => !used.has(k));
  if (rest.length) out.push({ id: "other", label: "Other", short: "other", alpha: STRIP_ALPHA[STRIP_ALPHA.length - 1], keys: rest });
  return out;
}
/** The timeframe rooms that take the STRATEGY weight (src/strategy-witness.mjs TF_WITNESS_KEYS). */
export const TF_ROOM_KEYS = ["D1", "H4", "H1", "M15"] as const;
export const STRATEGY_NOT_COUNTED = "not counted: redistributed to the TF rooms";
/**
 * Pure, a mirror of src/strategy-witness.mjs withoutStrategyWitness on a weight map (SW1, 2026-12-06): the STRATEGY witness
 * leaves the quorum and each TF room's weight becomes w_tf × (1 + w_S / the four rooms' sum), rounded to 4 decimals as the
 * engine rounds it. `weights` is the counting set (STRATEGY out); `strategy` the weight it carried; `factor` the rooms' scale.
 * Without a STRATEGY key the set is returned as it is. The tuner replays every decision the same way.
 */
export function effectiveWeightsOf(w: Record<string, number>): { weights: Record<string, number>; strategy: number; factor: number } {
  if (!("STRATEGY" in w)) return { weights: { ...w }, strategy: 0, factor: 1 };
  const wS = num(w.STRATEGY) && w.STRATEGY > 0 ? w.STRATEGY : 0;
  const tfSum = TF_ROOM_KEYS.reduce((t, k) => t + (num(w[k]) ? w[k] : 0), 0);
  const factor = wS > 0 && tfSum > 0 ? 1 + wS / tfSum : 1;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(w)) {
    if (k === "STRATEGY") continue;
    out[k] = factor !== 1 && (TF_ROOM_KEYS as readonly string[]).includes(k) && num(v) ? r4(v * factor) : v;
  }
  return { weights: out, strategy: wS, factor };
}
/** `share`: the weight the quorum counts; `stored`: the set's own value; `incl`: the Strategy weight a TF room carries. */
export type StripSeg = { key: string; label: string; share: number; stored: number; incl: number };
/** `counted` false: the STRATEGY group, kept in the strip as a marker with its stored weight (it draws no width). */
export type StripGroup = WeightGroup & { share: number; stored: number; counted: boolean; segs: StripSeg[] };
/** `tone`: ok (cyan) while the tuner owns the set, shadow (violet, Tailwind "ghost") while the owner's set is pinned. */
export type WeightStrip = { groups: StripGroup[]; total: number; tone: "ok" | "shadow" };
export const stripTone = (pinned: boolean): "ok" | "shadow" => (pinned ? "shadow" : "ok");
/**
 * Pure: a stored set as the quorum counts it, the strip's model: its groups with their effective shares and segments (the
 * STRATEGY weight spread over the TF rooms, effectiveWeightsOf); null when the set has no weight. The editor's sliders stay on
 * the stored values; only the strip shows the effective ones.
 */
export function weightStripOf(weights: Record<string, unknown> | null | undefined, opts: { groups?: Record<string, string[]>; pinned?: boolean } = {}): WeightStrip | null {
  const w = Object.fromEntries(Object.entries(obj(weights) ?? {}).filter(([, v]) => num(v) && (v as number) >= 0)) as Record<string, number>;
  const keys = Object.keys(w);
  if (!keys.length) return null;
  const eff = effectiveWeightsOf(w).weights;
  const total = r4(Object.values(eff).reduce((t, x) => t + x, 0));
  if (total <= 0) return null;
  const groups = weightGroupsOf(keys, opts.groups).map((g) => {
    const segs = g.keys.map((k) => {
      const share = k in eff ? eff[k] : 0;
      return { key: k, label: WITNESS_LABEL[k] ?? k, share, stored: w[k], incl: k in eff ? r4(Math.max(0, share - w[k])) : 0 };
    });
    const counted = segs.some((x) => x.key in eff);
    return { ...g, share: r4(segs.reduce((t, x) => t + x.share, 0)), stored: r4(segs.reduce((t, x) => t + x.stored, 0)), counted, segs };
  });
  return { groups, total, tone: stripTone(opts.pinned === true) };
}
const notCountedText = (g: StripGroup) => `${g.label} ${STRATEGY_NOT_COUNTED} (stored ${weightPct(g.stored)})`;
/** "Witness weights: Rooms 60.2%, Strategy agents 12.4%, Strategy not counted: …, …": the strip as words (its aria-label). */
export const stripText = (s: WeightStrip): string => `Signal source weights${s.tone === "shadow" ? ", the owner's set" : ""}: ${s.groups.map((g) => (g.counted ? `${g.label} ${weightPct(g.share)}` : notCountedText(g))).join(", ")}`;
/** "rooms 60% · agents 12% · strategy → rooms · macro 14% · tech 14%": the card's one-line legend, each group in whole percent. */
export const stripLegend = (s: WeightStrip): string => s.groups.map((g) => (g.counted ? `${g.short} ${Math.round(g.share * 100)}%` : `${g.short} → rooms`)).join(" · ");
/** A strip segment's tooltip: its counted share, and for a TF room the Strategy weight it carries over its stored value. */
export const stripSegTitle = (x: StripSeg, g: StripGroup): string =>
  g.counted ? `${x.label} ${weightPct(x.share)}${x.incl > 0 ? ` (incl. Strategy ${weightPct(x.incl)}; stored ${weightPct(x.stored)})` : ""} · ${g.label} ${weightPct(g.share)}` : notCountedText(g);
/** The owner's bounds in words (the read's bounds; SW2 and WM1: no fixed witness, a 1% card floor, a 0.5% part floor). */
export function boundsText(b: { min: number; max: number; partMin?: number; fixed?: Record<string, number> }): string {
  const fixed = Object.entries(b.fixed ?? {}).map(([k, v]) => `${WITNESS_LABEL[k] ?? k} fixed at ${weightPct(v)}`);
  return [`each signal source ${weightPct(b.min)}–${weightPct(b.max)}`, ...(num(b.partMin) ? [`each part of a group at least ${weightPct(b.partMin)}`] : []), ...fixed].join(" · ");
}
