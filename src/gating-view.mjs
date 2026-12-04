// The Nexus Gating page's read (owner 2026-12-02: "visualisasi kartu panel gating di Nexus > Execution > Gating"; the
// owner-approved mockup "Gating", phase 1). GET /api/gating composes what the code already keeps, in the order the code
// applies it, and computes no rule of its own:
//   decision     the latest decision record (readLatestDecision): its stance, bias, confidence, source, overruled, the
//                strategy's choice in words, the rules of its mode, its timestamps and their freshness;
//   witnesses    the decision's witness cards (weight, lean, side, decision, confidence) and lens B's LIQUIDITY card,
//                which never counts toward the quorum;
//   quorum       the decision's quorum (shares, score, share_needed_above) beside the mode's quorum_min and lean;
//   guardrails   guardrailsFor's checks per side (id, pass, detail), the recorded entry triggers and the vetoes;
//   thresholds   MODE_THRESHOLDS per mode with the council's live knobs, minConfidenceOf, the knob registry;
//   switches     the FS1 rows the page names (featureSwitchesPayload's own rows: value, source, flags, write path);
//   config       the Worker variables the gates read, through each module's own accessor (read only here);
//   omega        the Omega settings that act on an allowed signal, with their era flags (readSettings, ERA_SWITCHES);
//   execution    the EA signal state as stored, never recomputed: the EA control (KV ea:control) and Omega's last
//                planner record (D1 omega_events, action "plan": the signal's decision key, awaiting_reason and
//                awaiting_side and the planner's note codes, written by the bridge sync in src/omega-broker.mjs), read
//                against the latest decision into the execution gates in the order eaSignal applies them; "unread"
//                with the reason when nothing is stored for this decision;
//   smc_zone_ahead  (PR-RFC2b-SMC) the latest decision's decision.smc_zone_ahead (block or pass per side's plan and for
//                the trade, which OB in words, the room in ATR and R) and a 7-day tally of its outcomes (one SELECT);
//   harmonic_prz the latest decision's harmonic PRZ record (PR-RFC2b, xauusd#798; HARMONIC_PRZ_LEVEL_MODE, shown read only
//                with the FS1 rows): its mode, whether it is applied, the counts by role, the micro readings, the Cautions
//                by side and the zones' effect, price-free (harmonicPrzPart); null while the decision carries none.
// Strictly read only (PR 807 ruling): every read goes through readOnlyEnv, so no statement but a SELECT reaches D1 and no
// KV put or delete happens (no schema check, no cache refresh): a read that would write fails and its part is null.
// Price-free and secret-free: no entry, stop, target, key level, squeeze corridor, market price or identity is copied,
// and every check detail passes maskDetail (the room check's prices become its ATR form; any other price-like number,
// "price hidden"). Never read by the Decision Engine or Omega.

import {
  MODE_THRESHOLDS, MIN_CONFIDENCE, LEAN, DECISION_LATEST_KEY, tradingMode, modeThresholds, minConfidenceOf, marketOpenAt,
  squeezeGuardEnabled, councilSkipBlockedEnabled, decisionWeightedEnabled, decisionEngineEnabled, liquidityWitnessEnabled
} from "./decision-engine.mjs";
import { KNOB_REGISTRY, readKnobOverrides } from "./council-knobs.mjs";
import { OWNER_KNOB_IDS, ownerKnobMin, readOwnerKnobs, readKnobSince } from "./council-knob-owner.mjs";
import { ROOM_PIN_STEP, readRoomPins } from "./room-pin.mjs";
import { featureSwitchesPayload } from "./feature-switch-store.mjs";
import { OMEGA_DEFAULTS } from "./omega-engine.mjs";
import { ERA_SWITCHES } from "./ledger-omega4.mjs";
import { blackoutWindow, readControl, rangeCellGateMode } from "./ea-signal.mjs";
import { strategyArmMode } from "./strategy-arm.mjs";
import { strategyExecutionEnabled } from "./strategy-agents.mjs";
import { gridAdaptMode } from "./grid-adapt.mjs";
import { CELL_GATE, RANGE_GATED_AGENTS, cellGateOf, cellStatus } from "./htf-cells.mjs";
import { readPlanLearning, cellEvidenceMode, RANGE_ALL_SOURCE } from "./plan-learning.mjs";
import { TP1_MIN_R, tp1MinROf, SQUEEZE_RULE } from "./strategy-engine.mjs";
import { ZONE_NEED } from "./zone-types.mjs";
import { readHarmonicNavMetrics } from "./harmonic-nav-metrics.mjs";

export const GATING_VIEW_SCHEMA = "cryptophys.gating-view.v1";

/**
 * The FS1 rows the page shows: the nine the owner changes here (CONTROLS, through FS1's own POST; PR-RFC2a's two AMD
 * switches the eighth and ninth, their rows carrying the live record `amd_metrics`), then the rows it shows read only
 * (GRID_ADAPT_MODE and PR-RFC2b's HARMONIC_PRZ_LEVEL_MODE are changed on the Feature switches page; profit_lock_gate and
 * limit_first are Omega settings rows).
 */
export const GATING_FS1_CONTROLS = Object.freeze(["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "SMC_ZONE_AHEAD_MODE", "TP1_KEY_ZONE_MODE", "ROOM_BREAKOUT_WAIVE", "AGENT_VETO_RULE", "COUNCIL_CONF_RETRY", "SMC_CONFIRM_MODE", "AMD_MANIPULATION_GUARD_MODE", "AMD_CORROBORATION_MODE",
  // The AMD guard's scope (2026-12-03), on the AMD guard node.
  "AMD_GUARD_SCOPE",
  // Gating phase 2, PR-G2.1 (owner "Ok fase 2"): the five FS1 rows behind the room check, the council skip, the cell gate and
  // the event blackout (two number rows, step 15), changed here through the same FS1 POST.
  "SQUEEZE_GUARD", "COUNCIL_SKIP_BLOCKED", "RANGE_CELL_GATE", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES",
  // PR-G2.4: the live range cell bar (two number rows), on the Cell gate node.
  "CELL_GATE_MIN_SETUPS", "CELL_GATE_MIN_MEAN_R",
  // PR-G2.5: TP1-KZ's floor (a number row that restarts the mode evidence), on the Plan and Reward nodes.
  "TP1_MIN_R",
  // PR-G2.6: the strategy vetoes (a token row and an emergency stop: the key typed), on the No veto node.
  "STRATEGY_VETOES_OFF"]);
// RFC2c: its three switches are shown read only (changed on the Feature switches page); so is ICT_SETUP_MODE
// (src/ict-setup.mjs), on the ICT setup node; and RFC2c's follow-up ORB_REGIME_ROUTER_MODE.
export const GATING_FS1_READ_ONLY = Object.freeze(["GRID_ADAPT_MODE", "HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE", "HARMONIC_1M_PRZ_MODE", "profit_lock_gate", "limit_first", "SL_LIQUIDITY_BUFFER_MODE", "LIMIT_FIRST_DISCIPLINE_MODE", "SCALP_HORIZON_WEIGHTS_MODE", "ICT_SETUP_MODE", "ORB_REGIME_ROUTER_MODE", "MSS_WITNESS_MODE", "PRE_COUNCIL_GATES_MODE",
  // CGE1: the range cell evidence switch, on the Cell gate node (read only here).
  "CELL_GATE_EVIDENCE_MODE"]);
export const GATING_FS1_KEYS = Object.freeze([...GATING_FS1_CONTROLS, ...GATING_FS1_READ_ONLY]);

/** The Omega settings the page shows; the first two are the owner's controls here (POST /omega/api/settings). */
export const GATING_OMEGA_CONTROLS = Object.freeze(["be_commission_per_lot", "be_slippage_points"]);
export const GATING_OMEGA_KEYS = Object.freeze([...GATING_OMEGA_CONTROLS, "entry_order", "profit_lock_gate", "limit_first", "max_signal_age_ms", "max_spread_points", "min_entry_rrr", "min_entry_rrr_by_mode"]);
/** settingsFrom's bounds of the two controls (src/omega-engine.mjs: num("be_commission_per_lot", 0, 50), ("be_slippage_points", 0, 200)). */
export const GATING_OMEGA_BOUNDS = Object.freeze({ be_commission_per_lot: Object.freeze([0, 50]), be_slippage_points: Object.freeze([0, 200]) });

/**
 * The decision's freshness (the mockup's rule, approved with it): a decision is made at every 15m close, so it is ok up
 * to one bar plus 5 minutes after its bar closed (the next one is due), late up to two bars plus 5, fault beyond; off
 * while the gold market is closed (no decision is due).
 */
export const GATING_FRESH = Object.freeze({ ok_ms: 20 * 60_000, late_ms: 35 * 60_000 });
export const GATING_FRESH_RULE = "ok up to 20 min after the bar closed, late up to 35 min, fault beyond; off while the market is closed";

/** The execution gates in the order eaSignal applies them (src/ea-signal.mjs). Kill, pause and blackout are flags. */
export const GATING_GATES = Object.freeze(["entry_trigger", "grid_adapt", "range_mode", "cell_gate", "arm_gate"]);
/** Each gate's awaiting_reason codes (src/htf-cells.mjs applyRangeMode, applyCellGate; src/ea-signal.mjs applyArmGate). */
export const GATE_REASONS = Object.freeze({
  range_mode: Object.freeze(["range_breakout", "range_mode_agent"]),
  cell_gate: Object.freeze(["htf_unknown", "htf_against", "cell_collecting", "cell_below_bar", "probation_reverted", "probation_unconfirmed"]),
  arm_gate: Object.freeze(["strategy_disarmed", "strategy_arm_unknown"])
});

// ---------------------------------------------------------------- masking

export const PRICE_HIDDEN = "price hidden";
/** A price-like number: thousands grouping ("2,345.67") or a decimal with 3+ integer digits ("2345.6", "123.45"). */
const PRICE_NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{3,}\.\d+)`;
const PRICE_RANGE_RE = new RegExp(String.raw`(?<![\w.,])${PRICE_NUMBER}\s*[–-]\s*${PRICE_NUMBER}(?![\w.])`, "g");
const PRICE_RE = new RegExp(String.raw`(?<![\w.,])${PRICE_NUMBER}(?![\w.])`, "g");
/** A bare whole number of 4 or 5 digits ("zone 3990"), never part of a date, a time or a key ("2026-12-02", "08:45"). */
const PRICE_INT_RE = /(?<![\w.,:\-/])\d{4,5}(?![\w.,:\-/])/g;
/** Pure: any text with every price-like number (and price range) replaced by "price hidden". */
export function maskPrices(text) {
  if (typeof text !== "string") return text;
  return text.replace(PRICE_RANGE_RE, PRICE_HIDDEN).replace(PRICE_RE, PRICE_HIDDEN).replace(PRICE_INT_RE, PRICE_HIDDEN);
}

// guardrailsFor's room detail (src/decision-engine.mjs): the two forms that print the corridor in money.
const ROOM_SQUEEZED = /^price is squeezed: the key zones below \([^)]*\) and above \([^)]*\) are [^,]* apart, less than (.+?) \([^)]*\)(; .*)?$/;
const ROOM_APART = /^the key zones below and above price are [^ ]+ apart \(([\d.]+) times the 1H average range; at least ([\d.]+) needed\)(; .*)?$/;

/**
 * Pure: a guardrail check's detail as the page may show it. `room` keeps its ATR form (the squeezed corridor's width in
 * ATR is the decision's own squeeze.corridor_atr; without it the width reads "price hidden"); every detail then has any
 * price-like number replaced (maskPrices). `squeeze` is the decision's recorded squeeze, read for corridor_atr only.
 */
export function maskDetail(id, detail, { squeeze = null } = {}) {
  if (typeof detail !== "string") return null;
  let d = detail;
  if (id === "room") {
    const s = ROOM_SQUEEZED.exec(d);
    if (s) {
      const atr = Number.isFinite(squeeze?.corridor_atr) ? `${squeeze.corridor_atr} times the 1H average range` : PRICE_HIDDEN;
      d = `price is squeezed: the key zones below and above price are ${atr} apart, less than ${s[1]}${s[2] ?? ""}`;
    } else {
      const a = ROOM_APART.exec(d);
      if (a) d = `the key zones below and above price are ${a[1]} times the 1H average range apart (at least ${a[2]} needed)${a[3] ?? ""}`;
      // A room detail in neither known form: its two-decimal numbers are the corridor in money (toFixed(2)).
      else d = d.replace(/(?<![\w.])\d+\.\d{2}(?![\w.])/g, PRICE_HIDDEN);
    }
  }
  return maskPrices(d).slice(0, 400);
}

// ---------------------------------------------------------------- the parts

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v, n = 200) => (typeof v === "string" && v ? maskPrices(v).slice(0, n) : null);
const iso = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);
const words = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => maskPrices(x).slice(0, 300)) : []);

/** Pure: the freshness of a decision whose bar closed at `barClose`, at `now`. */
export function freshnessOf(barClose, now = Date.now()) {
  const t = Date.parse(String(barClose ?? ""));
  if (!Number.isFinite(t)) return { status: "fault", age_seconds: null, rule: GATING_FRESH_RULE };
  const age = Math.max(0, now - t);
  const status = !marketOpenAt(now) ? "off" : age <= GATING_FRESH.ok_ms ? "ok" : age <= GATING_FRESH.late_ms ? "late" : "fault";
  return { status, age_seconds: Math.round(age / 1000), rule: GATING_FRESH_RULE };
}

function checksOf(side, squeeze) {
  return (Array.isArray(side?.checks) ? side.checks : []).filter((c) => c && typeof c.id === "string")
    .map((c) => ({ id: c.id, pass: c.pass === true, detail: maskDetail(c.id, c.detail, { squeeze }) }));
}
const triggerOf = (t) => (t && typeof t === "object" ? { fired: t.fired === true, source: str(t.source, 40), note: str(t.note, 300) } : null);

/** Pure: the decision part (null without a decision). */
export function decisionPart(d, { now = Date.now() } = {}) {
  if (!d || typeof d !== "object" || !d.decision_key) return null;
  const sq = d.squeeze && typeof d.squeeze === "object" ? d.squeeze : null;
  const o = d.overruled && typeof d.overruled === "object" ? d.overruled : null;
  const sel = d.selection && typeof d.selection === "object" ? d.selection : null;
  const t = d.trade && typeof d.trade === "object" ? d.trade : null;
  const st = d.strategy && typeof d.strategy === "object" ? d.strategy : null;
  return {
    decision_key: String(d.decision_key).slice(0, 80), bar_close: iso(d.bar_close), decided_at: iso(d.decided_at), latency_seconds: num(d.latency_seconds),
    freshness: freshnessOf(d.bar_close, now),
    trading_mode: str(d.trading_mode, 20), stance: str(d.stance, 10), bias: str(d.bias, 10), confidence: num(d.confidence), source: str(d.source, 20),
    council_note: str(d.council_note, 80), model: str(d.model, 80), fallback_reason: str(d.fallback_reason, 300),
    overruled: o ? { by: str(o.by, 40), wanted: str(o.wanted, 10), failed: (Array.isArray(o.failed) ? o.failed : []).map((f) => ({ check: str(f?.check, 40), detail: maskDetail(f?.check, f?.detail, { squeeze: sq }) })) } : null,
    selection: sel ? { mode: str(sel.mode, 20), agent: str(sel.agent, 60), reason: str(sel.reason, 300) } : null,
    trade: t ? { agent: str(t.agent, 60), action: str(t.action, 20), rrr: num(t.rrr), target: str(t.target, 10) } : null,
    strategy: st ? { decision: str(st.decision, 10), state: str(st.state, 40), direction: str(st.direction, 10), confidence: num(st.confidence) } : null,
    strategy_execution: d.strategy_execution === true,
    armed: d.armed && typeof d.armed === "object" ? { mode: str(d.armed.mode, 20), ids: words(d.armed.ids) } : null,
    rules: d.rules && typeof d.rules === "object" ? { quorum_min: num(d.rules.quorum_min), min_rrr: num(d.rules.min_rrr), min_confidence: num(d.rules.min_confidence), lean: num(d.rules.lean), quorum_lean_band: num(d.rules.quorum_lean_band) } : null,
    room_atr: num(d.room_atr), squeezed: sq ? sq.squeezed === true : null, corridor_atr: num(sq?.corridor_atr),
    weighted: d.weighted === true, weights_source: str(d.witness_weights_source, 40), weights_id: str(d.witness_weights_id, 80),
    cautions: words(d.cautions).slice(0, 8),
    // PR-RFC2a (src/amd-guard.mjs, src/amd-guard-step.mjs): the decision's own AMD guard, corroboration and outcome stamps,
    // price-free (states, sides, counts and R); null when the decision has none (the switch off, or before PR-RFC2a).
    amd_guard: amdGuardPart(d.amd_guard), amd_corroboration: amdCorroborationPart(d.amd_corroboration), amd_outcome: amdOutcomePart(d.amd_outcome),
    // ICT_SETUP_MODE (src/ict-setup.mjs): the decision's ICT setup, price-masked (states, sides, bars ago, ATR distances).
    ict_setup: ictSetupPart(d.ict_setup),
    // PRE_COUNCIL_GATES_MODE (src/pre-council-gates.mjs): each gate's state and the sides it holds, price-free; null when off.
    pre_gates: preGatesPart(d.pre_gates)
  };
}

const PRE_GATES = ["kill", "pause", "blackout", "arm", "range_mode", "cell_gate"];
const sideKeys = (v) => (Array.isArray(v) ? v.filter((k) => k === "long" || k === "short") : []);
/** Pure: decision.pre_gates as the page shows it (gate states, held sides, would_hold), or null. */
export function preGatesPart(p) {
  if (!p || typeof p !== "object") return null;
  const g = p.gates && typeof p.gates === "object" ? p.gates : {};
  const ids = (v) => (Array.isArray(v) ? v.filter((x) => PRE_GATES.includes(x)) : []);
  return {
    mode: str(p.mode, 10),
    gates: Object.fromEntries(PRE_GATES.map((id) => [id, g[id] && typeof g[id] === "object" ? { hold: g[id].hold === true, sides: sideKeys(g[id].sides), detail: str(g[id].detail, 240) } : null])),
    held: { long: ids(p.held?.long), short: ids(p.held?.short) },
    would_hold: Array.isArray(p.would_hold) ? ids(p.would_hold) : null,
    council_call_would_skip: p.council_call_would_skip === true, applied: p.applied === true
  };
}

const ICT_STATE_WORDS = ["none", "liquidity_swept", "displacement", "mss_confirmed", "in_fvg_or_ote", "invalidated", "expired"];
const kzWord = (v) => (v === "london" || v === "new_york" ? v : null);
const trendWord = (v) => (v === "up" || v === "down" || v === "mixed" ? v : null);
/**
 * Pure: decision.ict_setup as the page shows it, price-masked: the state, side, trend alignment, kill zone, the stages'
 * kinds and bars ago, the levels only as ATR(15m) distances from the close, the plan's agreement; or null.
 */
export function ictSetupPart(x) {
  if (!x || typeof x !== "object") return null;
  const o = (v) => (v && typeof v === "object" ? v : null);
  const sw = o(x.sweep), dp = o(x.displacement), ms = o(x.mss), kz = o(x.kill_zone), tr = o(x.trigger), af = o(x.atr_from_close), mg = o(x.management);
  return {
    mode: str(x.mode, 10), state: ICT_STATE_WORDS.includes(x.state) ? x.state : null, reason: str(x.reason, 40), side: sideWord(x.side),
    with_trend: bool(x.with_trend), htf_bias: trendWord(x.htf_bias), kill_zone: { now: kzWord(kz?.now), at_sweep: kzWord(kz?.at_sweep) },
    sweep: sw ? { source: str(sw.source, 20), bars_ago: num(sw.bars_ago), lens_b: sw.lens_b === true } : null,
    displacement: dp ? { kind: str(dp.kind, 10), body_atr: num(dp.body_atr), fvg: dp.fvg === true, bars_ago: num(dp.bars_ago) } : null,
    mss: ms ? { kind: str(ms.kind, 10), tier: str(ms.tier, 10), bars_ago: num(ms.bars_ago) } : null,
    zone: { fvg: Boolean(x.fvg), ote: Boolean(x.ote), entered: str(x.zone_entered, 10) },
    atr_from_close: af ? { invalidation: num(af.invalidation), target: num(af.target), fvg: num(af.fvg), ote: num(af.ote) } : null,
    target_kind: str(o(x.target)?.kind, 20), ped: str(x.ped, 20), amd_phase: str(x.amd_phase, 30),
    trigger: tr ? { status: str(tr.status, 20), fired: tr.fired === true, kind: str(tr.kind, 10) } : null,
    stance: sideWord(x.stance), agreement: ["agree", "conflict", "none"].includes(x.agreement) ? x.agreement : null,
    management: mg ? { stop_beyond_invalidation_atr: num(mg.stop_beyond_invalidation_atr), target_beyond_tp1_atr: num(mg.target_beyond_tp1_atr) } : null
  };
}

const bool = (v) => (v === true ? true : v === false ? false : null);
const sideWord = (v) => (v === "BUY" || v === "SELL" ? v : null);
const sidesOf = (v) => (Array.isArray(v) ? ["long", "short"].filter((k) => v.includes(k)) : []);
/** Pure: decision.amd_guard as the page shows it, or null. */
export function amdGuardPart(g) {
  if (!g || typeof g !== "object") return null;
  return { mode: str(g.mode, 10), state: str(g.state, 20), direction: num(g.direction), reclaimed: bool(g.reclaimed), active: g.active === true, analyzed: g.analyzed !== false,
    would_block: g.would_block === true, applied: g.applied === true, side: sideWord(g.side), reason: str(g.reason, 40),
    // "on" only (2026-12-03): the scope, its rule version and the otherwise-clean sides (price-free words).
    ...(g.mode === "on" ? { scope: g.scope === "trend" ? "trend" : "all", rule_version: str(g.rule_version, 30), trend_lean: num(g.trend_lean),
      exempt_sides: sidesOf(g.exempt_sides), would_block_sides: sidesOf(g.would_block_sides) } : {}) };
}
/** Pure: decision.amd_corroboration as the page shows it (each side's corroboration and counter-absorption), or null. */
export function amdCorroborationPart(c) {
  if (!c || typeof c !== "object") return null;
  const sideOf = (x) => (x && typeof x === "object" ? { corroborated: x.corroborated === true, sources: words(x.sources).slice(0, 2), counter_absorption: x.counter_absorption === true } : null);
  const dist = (v) => (v === "corroborated" || v === "uncorroborated" ? v : null);
  return { mode: str(c.mode, 10), footprint_status: str(c.footprint_status, 40), gmi_absorption: num(c.gmi_absorption), lens_b_sweep: num(c.lens_b_sweep),
    long: sideOf(c.long), short: sideOf(c.short), side: sideWord(c.side), corroborated: bool(c.corroborated), counter_absorption: bool(c.counter_absorption),
    would_block: c.would_block === true, cautions: words(c.cautions).slice(0, 2),
    distribution_15r: { long: dist(c.distribution_15r?.long), short: dist(c.distribution_15r?.short) } };
}
/** Pure: decision.amd_outcome (the counterfactual block's own outcome, RFC1's scoring), or null. */
export function amdOutcomePart(o) {
  if (!o || typeof o !== "object") return null;
  return { rule: str(o.rule, 40), status: str(o.status, 20), net_r: num(o.net_r) };
}

const CARD_KEYS = ["key", "label", "role"];
/** Pure: the witness cards as the page shows them (no summary: a room's words may quote a price). */
export function witnessPart(d) {
  if (!d || typeof d !== "object") return null;
  const cards = (Array.isArray(d.witnesses) ? d.witnesses : []).filter((c) => c && typeof c.key === "string").map((c) => ({
    ...Object.fromEntries(CARD_KEYS.map((k) => [k, str(c[k], 80)])),
    weight: num(c.weight), counts: c.counts !== false, available: c.available === true, stale: c.stale === true,
    lean: num(c.lean), side: str(c.side, 10), decision: str(c.decision, 10), confidence: num(c.confidence), at: iso(c.at),
    state: str(c.state, 40), phase: str(c.phase, 40)
  }));
  const l = d.liquidity?.card;
  const liquidity = l && typeof l === "object" ? {
    key: "LIQUIDITY", label: str(l.label, 40) ?? "Liquidity", weight: num(l.weight), counts: false, lean: num(l.lean), side: str(l.side, 10),
    lean_reason: str(l.lean_reason, 40), lens_weight: num(l.lens_weight), at_ms: num(l.at_ms)
  } : null;
  return { cards, liquidity };
}

/** Pure: the quorum the decision recorded, beside its mode's quorum_min and lean (decision.rules). */
export function quorumPart(d) {
  const q = d?.quorum;
  if (!q || typeof q !== "object") return null;
  return {
    score: num(q.score), bias: str(q.bias, 10), long_share: num(q.long_share), short_share: num(q.short_share), neutral_share: num(q.neutral_share),
    witnesses: num(q.witnesses), weight: num(q.weight), share_needed_above: num(q.share_needed_above),
    quorum_min: num(d.rules?.quorum_min), lean: num(d.rules?.lean)
  };
}

/** Pure: the guardrails per side (the ids in the order the long side ran them), the recorded triggers and the vetoes. */
export function guardrailPart(d) {
  const g = d?.guardrails;
  if (!g || typeof g !== "object") return null;
  const sq = d.squeeze && typeof d.squeeze === "object" ? d.squeeze : null;
  const side = (s) => (s && typeof s === "object" ? { allowed: s.allowed === true, checks: checksOf(s, sq), entry_trigger: triggerOf(s.entry_trigger) } : null);
  const long = side(g.long), short = side(g.short);
  const ids = [...new Set([...(long?.checks ?? []), ...(short?.checks ?? [])].map((c) => c.id))];
  return { ids, long, short, vetoes: { long: words(d.vetoes?.long), short: words(d.vetoes?.short) } };
}

// ---------------------------------------------------------------- PR-RFC2b-SMC: the SMC order-block zone_ahead record

/** The outcomes decision.smc_zone_ahead.outcome takes (src/smc-zone-ahead.mjs smcZoneAheadRecord). */
export const SMC_ZA_OUTCOMES = Object.freeze(["would_block", "would_pass", "blocked", "passed", "no_trade"]);
/** The window of the record's tally on the page. */
export const SMC_ZA_DAYS = 7;
const SMC_ZA_SIDE = /^(demand|supply)$/;
/** Pure: one recorded OB's words (no price: a timeframe word, scores, ATR and R; the origin bar's time). */
const smcObOf = (o) => (o && typeof o === "object" ? {
  tf: str(o.tf, 10), side: SMC_ZA_SIDE.test(String(o.side)) ? o.side : null, tier: str(o.tier, 10), quality: num(o.quality), score: num(o.score), strong: o.strong === true,
  mitigation_pct: num(o.mitigation_pct), dominance: num(o.dominance), room_atr: num(o.room_atr), room_r: num(o.room_r), inside: o.inside === true, origin_ms: num(o.origin_ms)
} : null);
/** Pure: one recorded verdict (a side's plan or the trade). */
const smcVerdictPart = (v) => (v && typeof v === "object" ? {
  block: v.block === true, by: v.by === "strong" ? v.by : null,
  variants: v.variants && typeof v.variants === "object" ? { exempt_all: v.variants.exempt_all === true, exempt_none: v.variants.exempt_none === true } : null,
  need_r: num(v.need_r), need_atr: num(v.need_atr), ob: smcObOf(v.ob), nearest: smcObOf(v.nearest), with_trend: v.with_trend === true, trend_lean: num(v.trend_lean),
  ...(v.side !== undefined ? { side: str(v.side, 10), agent: str(v.agent, 60) } : {})
} : null);
/** Pure: the latest decision's smc_zone_ahead record as the page shows it (null when the decision has none). */
export function smcZoneAheadPart(d) {
  const z = d?.smc_zone_ahead;
  if (!z || typeof z !== "object") return null;
  const o = z.obs && typeof z.obs === "object" ? z.obs : {};
  return {
    mode: str(z.mode, 10), outcome: SMC_ZA_OUTCOMES.includes(z.outcome) ? z.outcome : null, min_score: num(z.min_score),
    need: { r: num(z.need?.r), atr: num(z.need?.atr) },
    obs: { demand: num(o.demand), supply: num(o.supply), strong_demand: num(o.strong_demand), strong_supply: num(o.strong_supply) },
    confluence: { levels: num(z.confluence?.levels), applied: z.confluence?.applied === true },
    long: smcVerdictPart(z.long), short: smcVerdictPart(z.short), trade: smcVerdictPart(z.trade)
  };
}
/** The tally's one SELECT (engine_decisions, the last SMC_ZA_DAYS days): outcome x side, and each side's plan blocks. */
export const SMC_ZA_TALLY_SQL = `SELECT json_extract(decision_json, '$.smc_zone_ahead.outcome') AS outcome, json_extract(decision_json, '$.smc_zone_ahead.trade.side') AS side,
    COUNT(*) AS n, SUM(CASE WHEN json_extract(decision_json, '$.smc_zone_ahead.long.block') = 1 THEN 1 ELSE 0 END) AS long_plan_blocks,
    SUM(CASE WHEN json_extract(decision_json, '$.smc_zone_ahead.short.block') = 1 THEN 1 ELSE 0 END) AS short_plan_blocks,
    SUM(CASE WHEN json_extract(decision_json, '$.smc_zone_ahead.trade.variants.exempt_all') = 1 THEN 1 ELSE 0 END) AS trade_exempt_all_blocks,
    SUM(CASE WHEN json_extract(decision_json, '$.smc_zone_ahead.trade.variants.exempt_none') = 1 THEN 1 ELSE 0 END) AS trade_exempt_none_blocks
  FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.smc_zone_ahead') IS NOT NULL GROUP BY 1, 2`;
/**
 * Pure: the tally from SMC_ZA_TALLY_SQL's rows: { days, decisions, outcomes: { outcome: n }, by_side: { BUY, SELL },
 * long_plan_blocks, short_plan_blocks, variants: { exempt_all, exempt_none } } (the trades each variant would have blocked:
 * the trend exempting every OB, or none; the owner's promotion data).
 */
export function smcZoneAheadTally(rows, { days = SMC_ZA_DAYS } = {}) {
  const outcomes = Object.fromEntries(SMC_ZA_OUTCOMES.map((k) => [k, 0]));
  const bySide = { BUY: Object.fromEntries(SMC_ZA_OUTCOMES.map((k) => [k, 0])), SELL: Object.fromEntries(SMC_ZA_OUTCOMES.map((k) => [k, 0])) };
  let decisions = 0, longBlocks = 0, shortBlocks = 0, exemptAll = 0, exemptNone = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const n = Number(r?.n) || 0;
    decisions += n; longBlocks += Number(r?.long_plan_blocks) || 0; shortBlocks += Number(r?.short_plan_blocks) || 0;
    exemptAll += Number(r?.trade_exempt_all_blocks) || 0; exemptNone += Number(r?.trade_exempt_none_blocks) || 0;
    if (!SMC_ZA_OUTCOMES.includes(r?.outcome)) continue;
    outcomes[r.outcome] += n;
    if (r.side === "BUY" || r.side === "SELL") bySide[r.side][r.outcome] += n;
  }
  return { days, decisions, outcomes, by_side: bySide, long_plan_blocks: longBlocks, short_plan_blocks: shortBlocks, variants: { exempt_all: exemptAll, exempt_none: exemptNone } };
}
// ---------------------------------------------------------------- the MSS witness (src/mss-witness.mjs)

const MSS_SIDES = ["buy", "sell"];
const MSS_STANCES = ["BUY", "SELL", "WAIT"];
const MSS_TF = ["5m", "15m", "1H", "4H", "1D"];
/** Pure: the latest decision's mss_witness as the page shows it (price-free: sides, kinds, ages, weights), or null. */
export function mssWitnessPart(d) {
  const m = d?.mss_witness;
  if (!m || typeof m !== "object") return null;
  const q = (x) => (x && typeof x === "object" ? { score: num(x.score), long_share: num(x.long_share), short_share: num(x.short_share) } : null);
  const st = (v) => (MSS_STANCES.includes(v) ? v : null);
  return {
    mode: str(m.mode, 10), weight: num(m.weight), available: m.available === true || m.counted === true, counted: m.counted === true, applied: m.applied === true, lean: num(m.lean), fresh: num(m.fresh),
    htf: ["up", "down", "mixed"].includes(m.htf) ? m.htf : null, trigger_5m: MSS_SIDES.includes(m.trigger_5m) ? m.trigger_5m : null,
    charts: (Array.isArray(m.charts) ? m.charts : []).filter((c) => MSS_TF.includes(c?.tf)).map((c) => ({
      tf: c.tf, side: MSS_SIDES.includes(c.side) ? c.side : null, kind: ["BOS", "CHoCH", "CHoCH+"].includes(c.kind) ? c.kind : null,
      tier: ["internal", "swing"].includes(c.tier) ? c.tier : null, bars_ago: num(c.bars_ago), fresh: c.fresh === true, with_trend: bool(c.with_trend), weight: num(c.weight)
    })),
    stance: st(m.stance), replay_without: st(m.replay_without), replay_with: st(m.replay_with), would_change: m.would_change === true, to: st(m.to),
    quorum_without: q(m.quorum_without), quorum_with: q(m.quorum_with)
  };
}
/** The days the MSS tally covers. */
export const MSS_TALLY_DAYS = 7;
/** The tally's one SELECT (engine_decisions, the last MSS_TALLY_DAYS days): would_change x to, and the decisions with a fresh reading (`counted`: available, or counted before the fitted weight). */
export const MSS_TALLY_SQL = `SELECT json_extract(decision_json, '$.mss_witness.would_change') AS would_change, json_extract(decision_json, '$.mss_witness.to') AS to_stance,
    COUNT(*) AS n, SUM(CASE WHEN json_extract(decision_json, '$.mss_witness.available') = 1 OR json_extract(decision_json, '$.mss_witness.counted') = 1 THEN 1 ELSE 0 END) AS counted
  FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.mss_witness') IS NOT NULL GROUP BY 1, 2`;
/** Pure: the tally from MSS_TALLY_SQL's rows: { days, decisions, counted, would_change, to: { BUY, SELL, WAIT } }. */
export function mssWitnessTally(rows, { days = MSS_TALLY_DAYS } = {}) {
  const to = { BUY: 0, SELL: 0, WAIT: 0 };
  let decisions = 0, counted = 0, change = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const n = Number(r?.n) || 0;
    decisions += n; counted += Number(r?.counted) || 0;
    if (Number(r?.would_change) === 1 || r?.would_change === true) { change += n; if (MSS_STANCES.includes(r?.to_stance)) to[r.to_stance] += n; }
  }
  return { days, decisions, counted, would_change: change, to };
}
async function mssWitnessRecent(env, now) {
  try {
    const res = await env.DB.prepare(MSS_TALLY_SQL).bind(new Date(now - MSS_TALLY_DAYS * 86_400_000).toISOString()).all();
    return mssWitnessTally(res?.results ?? []);
  } catch { return null; }
}

/** The tally through the read-only env (SELECT only); null when it cannot be read. */
async function smcZoneAheadRecent(env, now) {
  try {
    const res = await env.DB.prepare(SMC_ZA_TALLY_SQL).bind(new Date(now - SMC_ZA_DAYS * 86_400_000).toISOString()).all();
    return smcZoneAheadTally(res?.results ?? []);
  } catch { return null; }
}

/**
 * Pure (CGE1): the range cells both ways from the plan learner's state, for the Cell gate node: null while
 * CELL_GATE_EVIDENCE_MODE is off (or the state has no cell_evidence yet). Each cell's live record and its record with every
 * decision's range plans (range_all), each with its status under the bar in force, and which one the gate reads.
 * Counts, R and statuses only: no price.
 */
export function cellEvidencePart(state, env) {
  const mode = cellEvidenceMode(env);
  const ev = state?.cell_evidence;
  if (mode === "off" || !ev || !Array.isArray(ev.cells)) return null;
  const bar = cellGateOf(env);
  const side = (x) => { const setups = num(x?.setups) ?? 0, mean = num(x?.mean_r); return { setups, mean_r: mean, status: cellStatus(setups, mean, bar) }; };
  return {
    mode, source: RANGE_ALL_SOURCE, gate_reads: mode === "on" ? "live+range_all" : "live", bar: { min_setups: bar.min_setups, min_mean_r: bar.min_mean_r },
    cells: ev.cells.filter((c) => RANGE_GATED_AGENTS.includes(c?.agent)).map((c) => ({ agent: c.agent, side: c.side, context: c.context, n_live: num(c.n_live) ?? 0, n_range_all: num(c.n_range_all) ?? 0, live: side(c.live), with_range_all: side(c.with_range_all) }))
  };
}

/** Pure: every mode's thresholds with the live knobs (modeThresholds), the code's own, and the knob registry. */
export function thresholdPart(env, { mode, knobs = {}, owned = {}, rooms = null, since = {} } = {}) {
  const modes = Object.fromEntries(Object.keys(MODE_THRESHOLDS).map((m) => {
    const t = modeThresholds(m, knobs);
    return [m, { quorum_min: t.quorum_min, min_rrr: t.min_rrr, lean: t.lean, target: t.target ?? "rrr" }];
  }));
  const code = Object.fromEntries(Object.entries(MODE_THRESHOLDS).map(([m, t]) => [m, { quorum_min: t.quorum_min, min_rrr: t.min_rrr, lean: t.lean, target: t.target ?? "rrr" }]));
  return {
    mode_in_force: mode, modes, code,
    min_confidence: { value: minConfidenceOf({ ...env, COUNCIL_KNOBS: knobs }), code: MIN_CONFIDENCE, cap: 0.95 },
    quorum_lean_band: LEAN, tp1_min_r: tp1MinROf(env), tp1_min_r_code: TP1_MIN_R,
    zone_ahead_need: { r: ZONE_NEED.risk, atr: ZONE_NEED.atr },
    room_atr_bounds: [SQUEEZE_RULE.min_atr, SQUEEZE_RULE.max_atr],
    // PR-G2.3: each mode's room in force, who set it (default, the learner, the owner's pin) and the learner's own value.
    room_atr_modes: rooms, room_pin: { step: ROOM_PIN_STEP, owner_write: true },
    cell_gate: { ...cellGateOf(env), code: { min_setups: CELL_GATE.min_setups, min_mean_r: CELL_GATE.min_mean_r }, agents: [...RANGE_GATED_AGENTS] },
    knobs: KNOB_REGISTRY.map((k) => ({ id: k.id, label: k.label, code: k.current, live: num(knobs?.[k.id]), min: k.min, max: k.max, step: k.step, unit: k.unit, write: "council-proposal", owner_write: OWNER_KNOB_IDS.includes(k.id), owner_min: ownerKnobMin(k.id, env), set_by: owned?.[k.id] ? "owner" : num(knobs?.[k.id]) != null ? "tuner" : null, since: num(knobs?.[k.id]) != null && typeof since?.[k.id] === "string" ? since[k.id] : null, owner: owned?.[k.id] ? { since: owned[k.id].since ?? null, from: owned[k.id].from ?? null, revert: owned[k.id].revert ?? null } : null }))
  };
}

const onOff = (b) => (b ? "on" : "off");
/** Pure: the Worker variables the gates read, through each module's own accessor (null-safe on a bare env). */
export function configPart(env) {
  const { beforeMs, afterMs } = blackoutWindow(env);
  return {
    DECISION_ENGINE: onOff(decisionEngineEnabled(env)),
    SQUEEZE_GUARD: onOff(squeezeGuardEnabled(env)),
    COUNCIL_SKIP_BLOCKED: onOff(councilSkipBlockedEnabled(env)),
    STRATEGY_EXECUTION: onOff(strategyExecutionEnabled(env)),
    GLOBAL_DECISION_WEIGHTED: decisionWeightedEnabled(env) ? "true" : "false",
    LIQUIDITY_WITNESS: onOff(liquidityWitnessEnabled(env)),
    EA_SIGNALS_ENABLED: String(env?.EA_SIGNALS_ENABLED ?? "true").trim().toLowerCase() === "false" ? "false" : "true",
    BLACKOUT_BEFORE_MINUTES: Math.round(beforeMs / 60_000), BLACKOUT_AFTER_MINUTES: Math.round(afterMs / 60_000),
    RANGE_CELL_GATE: rangeCellGateMode(env),
    STRATEGY_ARM_MODE: strategyArmMode(env),
    GRID_ADAPT_MODE: gridAdaptMode(env)
  };
}

/** How many recent decisions the execution-gating part lists (the Decision Audit's RFC2c panel). */
export const GATING_EG_RECENT = 12;
const egNum = (v) => num(v);
const egBool = (v) => (typeof v === "boolean" ? v : null);
/**
 * Pure (RFC2c): one decision's execution_gating record as the page shows it: its key, close, stance and trade action,
 * then each rule's outcome, words and numbers only (ATR, R, weights, shares). Null without a record.
 */
export function executionGatingRow(d) {
  const e = d?.execution_gating;
  if (!d?.decision_key || !e || typeof e !== "object") return null;
  const sl = e.sl_buffer && typeof e.sl_buffer === "object" ? e.sl_buffer : null;
  const lf = e.limit_first_discipline && typeof e.limit_first_discipline === "object" ? e.limit_first_discipline : null;
  const sw = e.scalp_weights && typeof e.scalp_weights === "object" ? e.scalp_weights : null;
  const orb = e.orb_regime && typeof e.orb_regime === "object" ? e.orb_regime : null;
  const q = (x) => (x && typeof x === "object" ? { long_share: egNum(x.long_share), short_share: egNum(x.short_share), score: egNum(x.score) } : null);
  const p = (x) => (x && typeof x === "object" ? { long: egBool(x.long), short: egBool(x.short) } : null);
  return {
    decision_key: String(d.decision_key).slice(0, 80), bar_close: iso(d.bar_close), stance: str(d.stance, 10), trading_mode: str(d.trading_mode, 20),
    action: str(d.trade?.action, 20), agent: str(d.trade?.agent, 60),
    sl_buffer: sl ? { mode: str(sl.mode, 10), applies: egBool(sl.applies), pools: words(sl.pools).slice(0, 6), move_atr: egNum(sl.move_atr), move_r: egNum(sl.move_r), rrr_from: egNum(sl.rrr_from), rrr_to: egNum(sl.rrr_to), min_rrr: egNum(sl.min_rrr), reward_passes_after: egBool(sl.reward_passes_after), applied: Boolean(sl.applied) } : null,
    limit_first_discipline: lf ? { mode: str(lf.mode, 10), fires: egBool(lf.fires), edge_away_atr: egNum(lf.edge_away_atr), tested: egBool(lf.tested), breakout: str(lf.breakout, 40), would: str(lf.would, 20), reason: str(lf.reason, 200) } : null,
    scalp_weights: sw ? { mode: str(sw.mode, 10), adjusted: egBool(sw.adjusted), d1_weight_from: egNum(sw.d1_weight_from), d1_weight_to: egNum(sw.d1_weight_to), m15_weight: egNum(sw.m15_weight), quorum_from: q(sw.quorum_from), quorum_to: q(sw.quorum_to), pass_from: p(sw.pass_from), pass_to: p(sw.pass_to), changes: egBool(sw.changes) } : null,
    orb_regime: orb ? { mode: str(orb.mode, 10), regime: str(orb.regime, 30), width_atr: egNum(orb.width_atr), session: str(orb.session, 20), h1_regime: str(orb.h1_regime, 30), would: str(orb.would, 20), risk_scale_would: egNum(orb.risk_scale_would), why: str(orb.why, 200) } : null
  };
}

/** Pure: the Omega settings part from the stored settings (null when unreadable). */
export function omegaPart(stored) {
  if (!stored || typeof stored !== "object") return null;
  const values = Object.fromEntries(GATING_OMEGA_KEYS.map((k) => [k, stored[k] ?? OMEGA_DEFAULTS[k] ?? null]));
  const defaults = Object.fromEntries(GATING_OMEGA_KEYS.map((k) => [k, OMEGA_DEFAULTS[k] ?? null]));
  return { write: "omega-settings", controls: [...GATING_OMEGA_CONTROLS], values, defaults, bounds: GATING_OMEGA_BOUNDS, era_switches: GATING_OMEGA_KEYS.filter((k) => ERA_SWITCHES.includes(k)) };
}

const gateOf = (sig) => {
  const r = typeof sig?.awaiting_reason === "string" ? sig.awaiting_reason : "";
  if (!r) return null;
  for (const [g, codes] of Object.entries(GATE_REASONS)) if (codes.includes(r)) return g;
  return "entry_trigger";
};

/**
 * Pure: the execution gates of one EA signal, in eaSignal's order. A gate before the one that held the signal passed (or
 * did not apply: "skip"); the one that held it failed; any after it was not reached ("unread"). Without a BUY or SELL
 * decision every gate is "unread". `config` is configPart's.
 */
export function gatesOf(sig, { stance = null, config = {}, tradingMode: mode = null, stored = false } = {}) {
  const decided = stance === "BUY" || stance === "SELL";
  const side = sig?.side === "BUY" || sig?.side === "SELL" ? sig.side : null;
  const held = side ? null : gateOf(sig);
  const agent = typeof sig?.trade_agent === "string" ? sig.trade_agent : "";
  const unread = (why) => GATING_GATES.map((id) => ({ id, state: "unread", words: why }));
  if (!decided) return unread(stance === "WAIT" ? "the stance is WAIT" : "no decision");
  if (!side && !held) return unread("the decision carries no priced trade");
  const at = held ? GATING_GATES.indexOf(held) : GATING_GATES.length;
  const passed = {
    entry_trigger: sig?.trigger_required === false ? { state: "skip", words: "a limit entry needs no trigger" } : { state: "pass", words: `fired${sig?.trigger_source ? ` (${sig.trigger_source})` : ""}` },
    grid_adapt: config.GRID_ADAPT_MODE !== "live" ? { state: "skip", words: "GRID_ADAPT_MODE off: the plan's own entry and stop" } : sig?.grid_cell ? { state: "pass", words: `adapted: ${String(sig.grid_cell).slice(0, 40)}` } : stored ? { state: "pass", words: "passed: it adjusts the entry and stop, never holds a signal (the adapted cell is not stored)" } : { state: "pass", words: "no adapted cell: the plan's own entry and stop" },
    range_mode: (sig?.trading_mode ?? mode) !== "range" ? { state: "skip", words: "not range mode" } : { state: "pass", words: `the 1H regime ranges${agent ? `; ${agent} is a range strategy` : ""}` },
    cell_gate: config.RANGE_CELL_GATE === "off" ? { state: "skip", words: "RANGE_CELL_GATE off" } : !RANGE_GATED_AGENTS.includes(agent) ? { state: "skip", words: "not a range strategy" } : { state: "pass", words: sig?.cell_gate ? `cell ${String(sig.cell_gate).slice(0, 40)}${config.RANGE_CELL_GATE === "trend" && !String(sig.cell_gate).startsWith("pass") ? " (trend: no evidence needed)" : ""}` : config.RANGE_CELL_GATE === "trend" ? "with or neutral to the trend (trend: no evidence needed)" : "its cell passes" },
    arm_gate: config.STRATEGY_ARM_MODE !== "live" ? { state: "skip", words: `STRATEGY_ARM_MODE ${config.STRATEGY_ARM_MODE ?? "off"}` } : { state: "pass", words: sig?.arm_mode === "armed" ? `armed: ${String(sig?.armed ?? "").slice(0, 120)}` : sig?.arm_mode === "auto" ? "auto: none armed" : "passed (the arm set is not stored with the decision)" }
  };
  return GATING_GATES.map((id, i) => (i < at ? { id, ...passed[id] } : i === at ? { id, state: "fail", words: maskPrices(String(sig?.awaiting_reason ?? "")).slice(0, 300) } : { id, state: "unread", words: `not reached: ${held} held the signal` }));
}

/** Pure: Omega's last planner record (omega_events "plan": { ms, detail }) as the page reads it, or null. */
export function planOf(row) {
  if (!row || typeof row !== "object") return null;
  let d = null;
  try { d = typeof row.detail === "string" ? JSON.parse(row.detail) : row.detail; } catch { d = null; }
  if (!d || typeof d !== "object") return null;
  return {
    at_ms: Number.isFinite(Number(row.ms)) ? Number(row.ms) : null,
    decision_key: typeof d.decision_key === "string" ? d.decision_key.slice(0, 80) : null,
    awaiting_reason: typeof d.awaiting_reason === "string" && d.awaiting_reason ? d.awaiting_reason.slice(0, 300) : null,
    awaiting_side: d.awaiting_side === "BUY" || d.awaiting_side === "SELL" ? d.awaiting_side : null,
    notes: String(d.notes ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 30)
  };
}

export const NO_PLAN_REASON = "no stored signal state: Omega's planner has recorded no plan (the engine off, or no bridge sync yet)";
/**
 * Pure: the execution part from the stored state only: the EA control (KV), the environment's kill switch and Omega's last
 * planner record, against the latest decision. The signal is the planner's when it planned on this decision (its
 * awaiting_reason, else the decision's own side); the gates read from it (gatesOf). A record for another decision, or
 * none, leaves the signal and the gates unread, with the reason. Blackout is the planner's "blackout" note, known only
 * when it planned a side; otherwise null.
 */
export function executionPart({ decision = null, plan = null, control = null, config = {}, mode = null, window = null } = {}) {
  const envKill = config.EA_SIGNALS_ENABLED === "false";
  const killed = envKill || control?.mode === "killed";
  const stance = decision?.stance ?? null;
  const key = decision?.decision_key ?? null;
  const decided = stance === "BUY" || stance === "SELL";
  const current = Boolean(plan && key && plan.decision_key === key);
  const unreadWhy = !decided ? null
    : !plan ? NO_PLAN_REASON
    : !current ? `no stored signal state for this decision: Omega's last plan is for ${plan.decision_key ?? "no decision"}`
    : null;
  const awaiting = current ? plan.awaiting_reason : null;
  const side = decided && current && !awaiting ? stance : "NONE";
  const t = decision?.trade && typeof decision.trade === "object" ? decision.trade : null;
  const sig = {
    side, awaiting_reason: awaiting, awaiting_side: current ? plan.awaiting_side : null,
    trade_agent: typeof t?.agent === "string" ? t.agent : null, trading_mode: decision?.trading_mode ?? mode,
    trigger_required: t?.action === "ENTER_MARKET" ? true : t?.action === "ENTER_LIMIT" ? false : null,
    arm_mode: Array.isArray(decision?.armed?.ids) ? (decision.armed.ids.length ? "armed" : "auto") : null,
    armed: Array.isArray(decision?.armed?.ids) ? decision.armed.ids.join(",") : null
  };
  const gates = unreadWhy ? GATING_GATES.map((id) => ({ id, state: "unread", words: unreadWhy })) : gatesOf(sig, { stance, config, tradingMode: mode, stored: true });
  const planned = current && decided;
  return {
    source: "stored", control_mode: typeof control?.mode === "string" ? control.mode : null,
    kill: killed, kill_source: envKill ? "env" : control?.mode === "killed" ? "omega" : "", paused: control?.mode === "paused" && !killed,
    blackout: planned ? plan.notes.includes("blackout") : null, blackout_reason: "",
    blackout_window: window,
    plan: plan ? { at_ms: plan.at_ms, decision_key: plan.decision_key, notes: plan.notes, current } : null,
    unread_reason: unreadWhy ?? (plan || !decided ? null : NO_PLAN_REASON),
    signal: unreadWhy
      ? { side: null, awaiting_side: null, awaiting_reason: null, trade_agent: sig.trade_agent, arm_mode: sig.arm_mode, armed: sig.armed, trading_mode: sig.trading_mode, trigger_required: sig.trigger_required, source: "omega_plan" }
      : { side, awaiting_side: sig.awaiting_side, awaiting_reason: awaiting ? maskPrices(awaiting) : null, trade_agent: sig.trade_agent, arm_mode: sig.arm_mode, armed: sig.armed, trading_mode: sig.trading_mode, trigger_required: sig.trigger_required, source: "omega_plan" },
    gates
  };
}

const PRZ_ROLES = Object.freeze(["key_level", "waypoint", "held", "capped", "removed", "rejected"]);
/**
 * Pure (PR-RFC2b): the latest decision's harmonic PRZ record as the page shows it, or null without one (the mode off).
 * Price-free: the decision's harmonic_prz carries words, counts, scores and ATR multiples only (src/harmonic-prz-levels.mjs
 * harmonicPrzTelemetry); only those fields are copied, and every Caution passes maskPrices.
 */
export function harmonicPrzPart(d) {
  const t = d?.harmonic_prz;
  if (!t || typeof t !== "object" || (t.mode !== "record" && t.mode !== "on")) return null;
  const c = t.counts && typeof t.counts === "object" ? t.counts : {};
  const e = t.effect && typeof t.effect === "object" ? t.effect : {};
  const sign = (v) => (v === 1 || v === -1 ? v : 0);
  return {
    mode: t.mode, applied: t.applied === true && t.mode === "on",
    counts: { scanned: num(c.scanned) ?? 0, ...Object.fromEntries(PRZ_ROLES.map((r) => [r, num(c[r]) ?? 0])) },
    micro: { gmi_absorption: sign(t.micro?.gmi_absorption), lens_b_sweep: sign(t.micro?.lens_b_sweep), smc_choch_plus: sign(t.micro?.smc_choch_plus) },
    cautions: (Array.isArray(t.cautions) ? t.cautions : []).slice(0, 6).map((x) => ({ side: x?.side === "long" || x?.side === "short" ? x.side : null, text: maskPrices(str(x?.text, 200) ?? "") })),
    effect: {
      zones_without: num(e.zones_near?.without), zones_with: num(e.zones_near?.with), zones_added: num(e.zones_added) ?? 0, zones_removed: num(e.zones_removed) ?? 0,
      zones_with_prz: num(e.zones_with_prz) ?? 0,
      candidates_added: Array.isArray(e.candidates_added) ? e.candidates_added.length : 0, candidates_removed: Array.isArray(e.candidates_removed) ? e.candidates_removed.length : 0
    }
  };
}

/**
 * PR-H2: the latest decision's harmonic navigator record (decision.harmonic_nav), price-free, or null while it carries none
 * (HARMONIC_NAV_MODE off): the mode, whether it applied, each side's label and its with / against reading in R, the
 * cautions and supports (texts masked), the T1/T2 key levels added, and the shadow arm's stance (never its trade's
 * prices); `metrics` the live arm against the shadow arm (src/harmonic-nav-metrics.mjs), or null.
 */
export function harmonicNavPart(d, metrics = null) {
  const t = d?.harmonic_nav;
  if (!t || typeof t !== "object" || (t.mode !== "record" && t.mode !== "on")) return null;
  const words = ["with", "against", "mixed", "none"];
  const sideOf = (x) => {
    const w = x?.with && typeof x.with === "object" ? x.with : null, a = x?.against && typeof x.against === "object" ? x.against : null;
    return {
      label: words.includes(x?.label) ? x.label : "none",
      with: w ? { pattern: str(w.pattern, 24), tf: str(w.tf, 8), state: str(w.state, 24), progress: str(w.progress, 16), t1_r: num(w.t1_r), t2_r: num(w.t2_r), stop_beyond_invalidation: typeof w.stop_beyond_invalidation === "boolean" ? w.stop_beyond_invalidation : null } : null,
      against: a ? { pattern: str(a.pattern, 24), tf: str(a.tf, 8), state: str(a.state, 24), dist_r: num(a.dist_r), dist_atr: num(a.dist_atr), need_r: num(a.need_r), inside: a.inside === true } : null
    };
  };
  const text = (x) => (typeof x === "string" ? maskPrices(str(x, 240) ?? "") : null);
  const sh = t.shadow && typeof t.shadow === "object" ? t.shadow : null;
  return {
    mode: t.mode, applied: t.applied === true && t.mode === "on",
    long: sideOf(t.long), short: sideOf(t.short),
    cautions: { long: text(t.cautions?.long), short: text(t.cautions?.short) },
    supports: { long: text(t.supports?.long), short: text(t.supports?.short) },
    target_levels: num(t.target_levels) ?? 0,
    shadow: sh ? { arm: sh.arm === "on" || sh.arm === "off" ? sh.arm : null, stance: str(sh.stance, 8), differs: sh.differs === true } : null,
    metrics: metrics && typeof metrics === "object" ? metrics : null
  };
}

/** Pure: every string in a JSON value with its price-like numbers masked (the last pass over the whole body). */
export function maskDeep(v) {
  if (typeof v === "string") return maskPrices(v);
  if (Array.isArray(v)) return v.map(maskDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x)]));
  return v;
}

// ---------------------------------------------------------------- the read

/** A SQL statement that only reads (a SELECT, or a WITH … SELECT). */
const READ_SQL = /^\s*(?:SELECT|WITH)\b/i;
/**
 * The env every read of the view goes through: D1 answers SELECTs only (anything else rejects before it reaches the
 * database: no schema check, no insert, no update), KV answers get and list only (put and delete reject). A read that
 * would write therefore fails inside its own try and its part is null, never a write.
 */
export function readOnlyEnv(env) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  const refused = () => Promise.reject(new Error("gating_view_read_only"));
  const roStatement = { bind() { return roStatement; }, run: refused, first: refused, all: refused, raw: refused };
  const DB = db ? { prepare: (sql) => (READ_SQL.test(String(sql)) ? db.prepare(sql) : roStatement), batch: refused, exec: refused, dump: refused } : db;
  const SIGNAL_CACHE = kv ? { get: (...a) => kv.get(...a), getWithMetadata: (...a) => kv.getWithMetadata?.(...a), list: (...a) => kv.list?.(...a), put: refused, delete: refused } : kv;
  // Only the plain configuration values (strings, numbers, booleans) pass through beside the two wrapped bindings: no
  // other binding (AI, queues, services, R2, Durable Objects, other KV) is reachable from the route (PR 807 review).
  const plain = Object.fromEntries(Object.entries(env ?? {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)));
  return { ...plain, DB, SIGNAL_CACHE };
}

/** The latest decision as the engine stores it: KV decision-engine:latest, else the newest D1 row (SELECT only). */
async function latestDecision(env) {
  try { const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(DECISION_LATEST_KEY)) || "null"); if (v?.decision_key) return v; } catch { /* D1 */ }
  try { const row = await env.DB.prepare("SELECT decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT 1").first(); return row ? JSON.parse(row.decision_json) : null; } catch { return null; }
}
/** The Omega settings as stored (D1 omega_settings, the row writeSettings keeps), over OMEGA_DEFAULTS; null when unreadable. */
async function omegaSettings(env) {
  try {
    const row = await env.DB.prepare("SELECT settings FROM omega_settings WHERE id = 1").first();
    const stored = row?.settings ? JSON.parse(row.settings) : {};
    return { ...OMEGA_DEFAULTS, ...(stored && typeof stored === "object" ? stored : {}) };
  } catch { return null; }
}
/** RFC2c: the latest decisions' execution_gating records (SELECT only), newest first; [] when none, null when unreadable. */
async function recentExecutionGating(env) {
  try {
    const rows = (await env.DB.prepare("SELECT decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT ?").bind(GATING_EG_RECENT).all())?.results ?? [];
    return rows.map((r) => { try { return executionGatingRow(JSON.parse(r.decision_json)); } catch { return null; } }).filter(Boolean);
  } catch { return null; }
}
/** Omega's last planner record (src/omega-broker.mjs writes it when its notes, decision or awaiting_reason change). */
async function lastPlan(env) {
  try { return planOf(await env.DB.prepare("SELECT ms, detail FROM omega_events WHERE action = 'plan' ORDER BY id DESC LIMIT 1").first()); } catch { return null; }
}

/**
 * GET /api/gating's body. Reads only, through readOnlyEnv: the latest decision, the trading mode, the council's live knobs,
 * the FS1 payload's rows (its Omega rows from the stored settings), the Omega settings, the EA control and Omega's last
 * planner record. A part that cannot be read is null; the rest still answers.
 */
export async function readGatingView(rawEnv, { now = Date.now() } = {}) {
  const env = readOnlyEnv(rawEnv);
  const [decision, mode, knobs, settings, plan, egRecent, smcRecent, owned, rooms, since, mssRecent, learned] = await Promise.all([
    latestDecision(env), tradingMode(env).catch(() => null), readKnobOverrides(env, { now }).catch(() => ({})), omegaSettings(env), lastPlan(env), recentExecutionGating(env), smcZoneAheadRecent(env, now), readOwnerKnobs(env).catch(() => ({})), readRoomPins(env).catch(() => null), readKnobSince(env).catch(() => ({})), mssWitnessRecent(env, now),
    cellEvidenceMode(env) === "off" ? Promise.resolve(null) : readPlanLearning(env).catch(() => null)
  ]);
  let switches = null;
  try {
    const p = await featureSwitchesPayload(env, { now, canControl: false });
    switches = GATING_FS1_KEYS.map((k) => (p.switches || []).find((r) => r.key === k)).filter(Boolean).map((r) => omegaRow(r, settings));
  } catch { switches = null; }
  const omega = omegaPart(settings);
  const config = configPart(env);
  const { beforeMs, afterMs } = blackoutWindow(env);
  let control = null;
  try { control = await readControl(env); } catch { control = null; }
  const execution = executionPart({ decision, plan, control, config, mode: mode ?? decision?.trading_mode ?? null, window: { before_min: Math.round(beforeMs / 60_000), after_min: Math.round(afterMs / 60_000) } });
  return maskDeep({
    schema: GATING_VIEW_SCHEMA, generated_at: new Date(now).toISOString(), server_ms: now,
    decision: decisionPart(decision, { now }),
    witnesses: witnessPart(decision),
    quorum: quorumPart(decision),
    guardrails: guardrailPart(decision),
    thresholds: thresholdPart(env, { mode: mode ?? decision?.trading_mode ?? "intraday", knobs, owned, rooms, since }),
    switches,
    config,
    omega,
    execution,
    // RFC2c: the record outcomes of the latest decisions (price-free), for the Decision Audit.
    execution_gating: egRecent,
    harmonic_prz: harmonicPrzPart(decision),
    // PR-H2: the harmonic navigator's record on the latest decision and its live arm against its shadow arm (one SELECT).
    harmonic_nav: harmonicNavPart(decision, decision?.harmonic_nav ? await readHarmonicNavMetrics(env, { now }).catch(() => null) : null),
    // PR-RFC2b-SMC: what the SMC order-block zone_ahead decided or would have decided (the latest decision's record, and
    // the last SMC_ZA_DAYS days' tally); null parts when the decisions carry none (SMC_ZONE_AHEAD_MODE off) or unreadable.
    smc_zone_ahead: { latest: smcZoneAheadPart(decision), recent: smcRecent },
    // MSS witness (src/mss-witness.mjs): the latest decision's per-timeframe MSS and counterfactual, and the last
    // MSS_TALLY_DAYS days' would_change (to BUY, SELL, WAIT); null parts while MSS_WITNESS_MODE is off or unreadable.
    mss_witness: { latest: mssWitnessPart(decision), recent: mssRecent },
    // CGE1: the range cells live only and with every decision's range plans (null while CELL_GATE_EVIDENCE_MODE is off).
    cell_evidence: cellEvidencePart(learned, env)
  });
}

/**
 * An FS1 "omega-settings" row with its value from the stored settings (the payload reads them through readSettings,
 * whose schema check is refused here): the source "default" at OMEGA_DEFAULTS, else "override", as the payload rules.
 */
function omegaRow(r, settings) {
  if (r?.write !== "omega-settings" || !settings || !(r.key in settings)) return r;
  const value = settings[r.key];
  return { ...r, value, source: JSON.stringify(value) === JSON.stringify(OMEGA_DEFAULTS[r.key]) ? "default" : "override" };
}
