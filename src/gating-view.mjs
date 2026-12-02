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
//   execution    the EA signal as eaSignal builds it (the read /api/ea/status and the Omega overview do), reduced to its
//                side, awaiting_* and flags, and the execution gates in the order eaSignal applies them.
// Price-free and secret-free: no entry, stop, target, key level, squeeze corridor, market price or identity is copied,
// and every check detail passes maskDetail (the room check's prices become its ATR form; any other price-like number,
// "price hidden"). Never read by the Decision Engine or Omega.

import {
  MODE_THRESHOLDS, MIN_CONFIDENCE, LEAN, QUORUM_MIN, readLatestDecision, tradingMode, modeThresholds, minConfidenceOf, marketOpenAt,
  squeezeGuardEnabled, councilSkipBlockedEnabled, decisionWeightedEnabled, decisionEngineEnabled, liquidityWitnessEnabled
} from "./decision-engine.mjs";
import { KNOB_REGISTRY, readKnobOverrides } from "./council-knobs.mjs";
import { featureSwitchesPayload } from "./feature-switch-store.mjs";
import { readSettings } from "./omega-broker.mjs";
import { OMEGA_DEFAULTS } from "./omega-engine.mjs";
import { ERA_SWITCHES } from "./ledger-omega4.mjs";
import { eaSignal, blackoutWindow, readControl } from "./ea-signal.mjs";
import { strategyArmMode } from "./strategy-arm.mjs";
import { strategyExecutionEnabled } from "./strategy-agents.mjs";
import { gridAdaptMode } from "./grid-adapt.mjs";
import { CELL_GATE, RANGE_GATED_AGENTS } from "./htf-cells.mjs";
import { TP1_MIN_R, SQUEEZE_RULE } from "./strategy-engine.mjs";
import { ZONE_NEED } from "./zone-types.mjs";

export const GATING_VIEW_SCHEMA = "cryptophys.gating-view.v1";

/**
 * The FS1 rows the page shows: the seven the owner changes here (CONTROLS, through FS1's own POST), then the rows it
 * shows read only (GRID_ADAPT_MODE is changed on the Feature switches page; profit_lock_gate and limit_first are Omega
 * settings rows).
 */
export const GATING_FS1_CONTROLS = Object.freeze(["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "TP1_KEY_ZONE_MODE", "ROOM_BREAKOUT_WAIVE", "AGENT_VETO_RULE", "COUNCIL_CONF_RETRY", "SMC_CONFIRM_MODE"]);
export const GATING_FS1_READ_ONLY = Object.freeze(["GRID_ADAPT_MODE", "profit_lock_gate", "limit_first"]);
export const GATING_FS1_KEYS = Object.freeze([...GATING_FS1_CONTROLS, ...GATING_FS1_READ_ONLY]);

/** The Omega settings the page shows; the first two are the owner's controls here (POST /omega/api/settings). */
export const GATING_OMEGA_CONTROLS = Object.freeze(["be_commission_per_lot", "be_slippage_points"]);
export const GATING_OMEGA_KEYS = Object.freeze([...GATING_OMEGA_CONTROLS, "entry_order", "profit_lock_gate", "limit_first", "max_signal_age_ms", "max_spread_points"]);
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
    cautions: words(d.cautions).slice(0, 8)
  };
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

/** Pure: every mode's thresholds with the live knobs (modeThresholds), the code's own, and the knob registry. */
export function thresholdPart(env, { mode, knobs = {} } = {}) {
  const modes = Object.fromEntries(Object.keys(MODE_THRESHOLDS).map((m) => {
    const t = modeThresholds(m, knobs);
    return [m, { quorum_min: t.quorum_min, min_rrr: t.min_rrr, lean: t.lean, target: t.target ?? "rrr" }];
  }));
  const code = Object.fromEntries(Object.entries(MODE_THRESHOLDS).map(([m, t]) => [m, { quorum_min: t.quorum_min, min_rrr: t.min_rrr, lean: t.lean, target: t.target ?? "rrr" }]));
  return {
    mode_in_force: mode, modes, code,
    min_confidence: { value: minConfidenceOf({ ...env, COUNCIL_KNOBS: knobs }), code: MIN_CONFIDENCE, cap: 0.95 },
    quorum_lean_band: LEAN, council_prompt_quorum: QUORUM_MIN, tp1_min_r: TP1_MIN_R,
    zone_ahead_need: { r: ZONE_NEED.risk, atr: ZONE_NEED.atr },
    room_atr_bounds: [SQUEEZE_RULE.min_atr, SQUEEZE_RULE.max_atr],
    cell_gate: { min_setups: CELL_GATE.min_setups, min_mean_r: CELL_GATE.min_mean_r, agents: [...RANGE_GATED_AGENTS] },
    knobs: KNOB_REGISTRY.map((k) => ({ id: k.id, label: k.label, code: k.current, live: num(knobs?.[k.id]), min: k.min, max: k.max, step: k.step, unit: k.unit, write: "council-proposal" }))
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
    RANGE_CELL_GATE: String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase() === "off" ? "off" : "on",
    STRATEGY_ARM_MODE: strategyArmMode(env),
    GRID_ADAPT_MODE: gridAdaptMode(env)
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
export function gatesOf(sig, { stance = null, config = {}, tradingMode: mode = null } = {}) {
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
    grid_adapt: config.GRID_ADAPT_MODE !== "live" ? { state: "skip", words: "GRID_ADAPT_MODE off: the plan's own entry and stop" } : sig?.grid_cell ? { state: "pass", words: `adapted: ${String(sig.grid_cell).slice(0, 40)}` } : { state: "pass", words: "no adapted cell: the plan's own entry and stop" },
    range_mode: (sig?.trading_mode ?? mode) !== "range" ? { state: "skip", words: "not range mode" } : { state: "pass", words: `the 1H regime ranges${agent ? `; ${agent} is a range strategy` : ""}` },
    cell_gate: config.RANGE_CELL_GATE === "off" ? { state: "skip", words: "RANGE_CELL_GATE off" } : !RANGE_GATED_AGENTS.includes(agent) ? { state: "skip", words: "not a range strategy" } : { state: "pass", words: `cell ${String(sig?.cell_gate ?? "").slice(0, 40)}` },
    arm_gate: config.STRATEGY_ARM_MODE !== "live" ? { state: "skip", words: `STRATEGY_ARM_MODE ${config.STRATEGY_ARM_MODE ?? "off"}` } : { state: "pass", words: sig?.arm_mode === "armed" ? `armed: ${String(sig?.armed ?? "").slice(0, 120)}` : "auto: none armed" }
  };
  return GATING_GATES.map((id, i) => (i < at ? { id, ...passed[id] } : i === at ? { id, state: "fail", words: maskPrices(String(sig?.awaiting_reason ?? "")).slice(0, 300) } : { id, state: "unread", words: `not reached: ${held} held the signal` }));
}

const SIGNAL_WORDS = ["side", "awaiting_side", "awaiting_reason", "trigger_source", "trade_agent", "arm_mode", "armed", "htf_context", "cell_gate", "regime_1h", "grid_cell", "trading_mode", "source"];
/** Pure: the execution part from one EA signal and the EA control. */
export function executionPart(sig, { control = null, config = {}, stance = null, mode = null, window = null } = {}) {
  if (!sig || typeof sig !== "object") return null;
  const signal = Object.fromEntries(SIGNAL_WORDS.map((k) => [k, typeof sig[k] === "string" && sig[k] !== "" ? maskPrices(sig[k]).slice(0, 300) : null]));
  signal.side = sig.side === "BUY" || sig.side === "SELL" ? sig.side : "NONE";
  signal.trigger_required = typeof sig.trigger_required === "boolean" ? sig.trigger_required : null;
  return {
    control_mode: typeof control?.mode === "string" ? control.mode : null,
    kill: sig.kill === true, kill_source: typeof sig.kill_source === "string" ? sig.kill_source.slice(0, 20) : "", paused: sig.paused === true,
    blackout: sig.blackout === true, blackout_reason: maskPrices(String(sig.blackout_reason ?? "")).slice(0, 160),
    blackout_window: window,
    signal,
    gates: gatesOf(sig, { stance, config, tradingMode: mode })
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

/**
 * GET /api/gating's body. Reads only: the latest decision (KV, else D1), the trading mode, the council's live knobs, the
 * FS1 payload's rows, the Omega settings and the EA signal, each the way its own read route reads it. A part that
 * cannot be read is null; the rest still answers.
 */
export async function readGatingView(env, { now = Date.now() } = {}) {
  const [decision, mode, knobs] = await Promise.all([
    readLatestDecision(env).catch(() => null),
    tradingMode(env).catch(() => null),
    readKnobOverrides(env, { now }).catch(() => ({}))
  ]);
  let switches = null;
  try {
    const p = await featureSwitchesPayload(env, { now, canControl: false });
    switches = GATING_FS1_KEYS.map((k) => (p.switches || []).find((r) => r.key === k)).filter(Boolean);
  } catch { switches = null; }
  let omega = null;
  try { omega = omegaPart((await readSettings(env)).settings); } catch { omega = null; }
  const config = configPart(env);
  const { beforeMs, afterMs } = blackoutWindow(env);
  let execution = null;
  try {
    const control = await readControl(env);
    const sig = await eaSignal(env, { now, control });
    execution = executionPart(sig, { control, config, stance: decision?.stance ?? null, mode: mode ?? decision?.trading_mode ?? null, window: { before_min: Math.round(beforeMs / 60_000), after_min: Math.round(afterMs / 60_000) } });
  } catch { execution = null; }
  return maskDeep({
    schema: GATING_VIEW_SCHEMA, generated_at: new Date(now).toISOString(), server_ms: now,
    decision: decisionPart(decision, { now }),
    witnesses: witnessPart(decision),
    quorum: quorumPart(decision),
    guardrails: guardrailPart(decision),
    thresholds: thresholdPart(env, { mode: mode ?? decision?.trading_mode ?? "intraday", knobs }),
    switches,
    config,
    omega,
    execution
  });
}
