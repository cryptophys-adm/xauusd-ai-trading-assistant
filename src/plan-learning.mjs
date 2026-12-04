// Plan learner (owner 2026-11-13: "Kita butuh strategy modul learning yang adaptif terhadap price action
// supaya entry dan resiko lebih presisi"; docs/RFC_PLAN_LEARNING.md). The strategy engine places every
// plan by fixed rules (src/strategy-engine.mjs tradeLevels: the entry at the zone's near edge or at price,
// the stop behind the next zone plus 0.2 ATR). This module measures, on gold's own price action after each
// Decision Engine trade, where the entry and the stop should have been, and learns it per market condition.
//
//   setup      one plan the engine held: the first BUY or SELL decision of a run of decisions with the same
//              side, stop and target (the engine repeats a plan every 15 minutes while it stands). It lives
//              until the engine stops repeating it; an entry may fill only while it lives (at most 8 hours).
//   grid       each setup is replayed once per arm on the Signal Ledger's bars (1m where the 1m series
//              reaches, 15m before) with the ledger's own simulation (simulateSignal, SL+ at halfway); a
//              plan at its level is entered at market on the first bar, as Omega enters it:
//                entry shift   0, 0.1, 0.2 or 0.3 x the 1H ATR deeper than the plan's entry (toward the
//                              stop: a better price, fewer fills);
//                stop scale    0.5, 0.65, 0.8, 1 or 1.25 x the plan's stop distance, from the plan's entry.
//              The target stays the plan's key level. The control is the plan as it is (e0@s1). A result is
//              in R of the arm's own risk (the lot follows the stop distance); an entry that never fills is 0R.
//   context    the trading mode and the 1H regime of the decision (volatility and character, for example
//              "scalp|low-ranging"): the price action the plan stood in.
//   learner    per arm, the mean difference against the control on the same setups, shrunk toward the mean
//              over every context and that toward zero (a prior worth PRIOR setups). A context picks the arm
//              with the largest shrunk gain when it exceeds MARGIN R (and the arm was replayed on at least
//              MIN_PICK setups: one large outlier never moves a plan), else the plan as it is.
//   referee    walk-forward: for each setup the learner sees only setups resolved before it opened, picks,
//              and its pick is compared with the plan on that setup. A one-sided sign test on the older
//              part of the independent setups (none open while another runs), the newest part held out;
//              "better_than_plan" needs both.
// Shadow only: nothing here reaches a room, a decision, the EA signal or Omega. Applying a learned plan is
// a later, owner-approved step. Switch: PLAN_LEARNING_MODE = "shadow" (default) | "off".

import { RANGE_GATED_AGENTS, CELL_GATE, HTF_CONTEXTS, cellRecords, cellStatus, cellKey, htfAt, htfContext, loadHtfBars, isRanging } from "./htf-cells.mjs";
import { simulateSignal, ledgerSeries, toMs, decisionCloseMs, validSignal, FILL_WINDOW_MS, TRADING_MODES } from "./signal-ledger.mjs";
import { signTestP, SHADOW_SIGNIFICANCE } from "./shadow-versions.mjs";
import { modeShadowEvidence, ruleVersionOf, ensureModeShadowSchema } from "./mode-shadow.mjs";
import { FRESH_PATTERN_SOURCE, FRESH_PATTERN_PREFIX, freshPatternModeOf } from "./fresh-pattern.mjs";
import { RANGE_BOTH_SOURCE, RANGE_BOTH_PREFIX, RANGE_BOTH_DAILY_CAP, RANGE_EPISODE_BACKFILL_DAYS, rangeShadowMode, rangeKeyOf, rangeRuleVersionOf, capRangeBoth, logRangeBothCapped, rangeEpisodesFrom, writableEpisodes, ensureRangeEpisodesSchema } from "./range-shadow.mjs";

export const PLAN_LEARNING_VERSION = "cryptophys.plan-learning.v2";

// CGE1 (the owner 2026-12-04, verbatim: "ini juga tidak akan pernah ada setup : his range strategy's side in this H4/D1
// context is still collecting evidence (30 replayed setups needed): no live trade yet. cell_collecting / sweep_reversal
// SELL (neutral): collecting evidence, 0/30 setups"; relayed by the orchestrator). The range cells filled only from live
// setups, and a live setup is recorded only from a decision whose council stance is BUY or SELL, on that side
// (loadDecisions, decisionPlans): a range strategy's plan in a WAIT decision, or on the other side, was never counted, so a
// new H4/D1 context could sit at 0 setups for weeks. Every decision's range plans are now recorded as plan_setups with
// source 'range_all' (key "rangeall:" + the live rule's key): any stance, both sides, the same setup rules and replay
// (control arm only, as range_both), the same H4/D1 context tagging, at most RANGE_ALL_DAILY_CAP a UTC day. A plan the
// live source records (a BUY or SELL decision's own side) is not recorded again. Recording is unconditional and evidence
// only: nothing here places a trade. CELL_GATE_EVIDENCE_MODE decides who reads it: "off" (code default) nobody;
// "record" the plan learner's state and Nexus Gating show each cell twice (live, live + range_all) while the gate reads
// live only; "on" the cell gate (and the pre-council gate's copy of it) reads live + range_all. The bar is unchanged.
export const RANGE_ALL_SOURCE = "range_all";
export const RANGE_ALL_PREFIX = "rangeall:";
export const RANGE_ALL_DAILY_CAP = 300;
export const CELL_GATE_EVIDENCE_MODES = Object.freeze(["off", "record", "on"]);
/** The switch: "record" or "on" as set, anything else (the default) "off". */
export function cellEvidenceMode(env) {
  const v = String(env?.CELL_GATE_EVIDENCE_MODE ?? "off").trim().toLowerCase();
  return v === "record" || v === "on" ? v : "off";
}
/**
 * Pure: the cells the range cell gate reads from the learned state: live + range_all (`cells_all`) under "on" when the
 * state carries them, else the live cells (`cells`) as before.
 */
export function gateCellsOf(state, env) {
  if (cellEvidenceMode(env) === "on" && Array.isArray(state?.cells_all)) return state.cells_all;
  return Array.isArray(state?.cells) ? state.cells : [];
}
export const PLAN_LEARNING_KEY = "plan-learning:state:v1";
export const ENTRY_SHIFTS = Object.freeze([0, 0.1, 0.2, 0.3]);
export const STOP_SCALES = Object.freeze([0.5, 0.65, 0.8, 1, 1.25]);
const M15 = 15 * 60_000, HOUR = 3600_000, DAY = 24 * HOUR;
export const PLAN_RULES = Object.freeze({
  min_risk_atr: 0.25,        // an arm's stop distance is at least this many 1H ATR
  same_setup_atr: 0.05,      // stop and target within this many ATR: the same plan repeated
  setup_gap_ms: 2 * M15,     // a plan not repeated for this long has ended
  hold_max_ms: DAY,          // a filled arm is marked to market after this long
  prior: 20,                 // the shrinkage, in setups
  margin_r: 0.05,            // a pick must promise at least this much R per setup over the plan
  min_pick_setups: 20,       // an arm is picked only once it was replayed on this many setups
  market_band: 0.35,         // a plan at its level fills at market within this share of its stop distance (as Omega)
  min_setups: 60,            // the referee's minimum of independent setups (none open while another runs)
  min_decisive: 20,          // and of those where the pick and the plan ended differently
  holdout_share: 0.25, holdout_min: 15,
  window_days: 2,            // decisions read at each run
  backfill_days: 30,         // and at the first run, when no setup is stored yet
  learn_days: 90             // resolved setups the learner reads
});
/** The strategy agent whose plan a setup is: today the strategy engine's own key-level plan. */
export const DEFAULT_PLAN_AGENT = "zone_pullback";
export const armId = (e, k) => `e${e}@s${k}`;
export const CONTROL_ARM = armId(0, 1);
export const PLAN_ARMS = Object.freeze(ENTRY_SHIFTS.flatMap((e) => STOP_SCALES.map((k) => Object.freeze({ id: armId(e, k), entry_shift: e, stop_scale: k }))));

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => (finite(x) ? Math.round(x * 1000) / 1000 : null);
const iso = (ms) => new Date(ms).toISOString();

export function planLearningMode(env) {
  return String(env?.PLAN_LEARNING_MODE ?? "shadow").trim().toLowerCase() === "off" ? "off" : "shadow";
}

/** The price action a plan stood in: the trading mode and the 1H regime label. */
export const contextOf = (s) => `${TRADING_MODES.includes(s?.mode) ? s.mode : "none"}|${typeof s?.regime === "string" && s.regime ? s.regime : "unknown"}`;

/** Pure: an arm's entry and stop for a plan ({ side, entry, stop, tp1, atr_h1 }), or null when the arm does not fit it. */
export function variantOf(plan, arm) {
  const dir = plan?.side === "BUY" ? 1 : plan?.side === "SELL" ? -1 : 0;
  if (!dir || ![plan.entry, plan.stop, plan.tp1, plan.atr_h1].every(finite) || plan.atr_h1 <= 0) return null;
  const risk0 = dir * (plan.entry - plan.stop);
  if (!(risk0 > 0)) return null;
  const entry = r2(plan.entry - dir * arm.entry_shift * plan.atr_h1);
  const stop = r2(plan.entry - dir * arm.stop_scale * risk0);
  const risk = dir * (entry - stop);
  if (!(risk >= PLAN_RULES.min_risk_atr * plan.atr_h1) || !(dir * (plan.tp1 - entry) > 0)) return null;
  return { side: plan.side, entry, stop, tp1: plan.tp1, risk: r2(risk), rrr: r2((dir * (plan.tp1 - entry)) / risk) };
}

/**
 * Pure: the setups of `decisions` (BUY or SELL, oldest first: { key, close_ms, decided_at, side, entry,
 * stop, tp1, atr_h1, mode, action, at_level, regime }). A decision repeating the stop and the target of
 * the latest setup of its side and strategy agent (`agent`, the default agent without one) within the gap
 * extends that setup; any other opens a new one.
 */
export function setupsFrom(decisions) {
  const out = [], cur = {};
  for (const d of decisions || []) {
    if (!finite(d?.close_ms) || !finite(d.atr_h1) || d.atr_h1 <= 0 || !validSignal({ side: d.side, entry: d.entry, stop: d.stop, tp1: d.tp1 })) continue;
    const agent = typeof d.agent === "string" && d.agent ? d.agent : DEFAULT_PLAN_AGENT, slot = `${d.side}:${agent}`;
    const c = cur[slot], tol = PLAN_RULES.same_setup_atr * d.atr_h1;
    if (c && d.close_ms - c.last_seen_ms <= PLAN_RULES.setup_gap_ms && Math.abs(d.stop - c.stop) <= tol && Math.abs(d.tp1 - c.tp1) <= tol) { c.last_seen_ms = d.close_ms; c.decisions += 1; continue; }
    const s = {
      setup_key: agent === DEFAULT_PLAN_AGENT ? `${d.key}:${d.side}` : `${d.key}:${d.side}:${agent}`, decision_key: d.key, agent, opened_ms: d.close_ms, decided_ms: finite(toMs(d.decided_at)) ? Math.max(toMs(d.decided_at), d.close_ms) : d.close_ms, last_seen_ms: d.close_ms, decisions: 1,
      side: d.side, entry: d.entry, stop: d.stop, tp1: d.tp1, atr_h1: d.atr_h1,
      mode: TRADING_MODES.includes(d.mode) ? d.mode : null, action: d.action === "ENTER_MARKET" ? "ENTER_MARKET" : "ENTER_LIMIT", at_level: d.at_level === true || d.at_level === 1,
      regime: typeof d.regime === "string" && d.regime ? d.regime : null,
      // A pattern family's plan: the Projection Agent's pattern it traded.
      pattern: typeof d.pattern === "string" && d.pattern ? d.pattern : null,
      // Track A PR 6: a pattern plan's chart and its lapse (valid_until_ms), only when the plan has them.
      ...(typeof d.chart === "string" && d.chart ? { chart: d.chart } : {}), ...(finite(d.valid_until_ms) ? { valid_until_ms: d.valid_until_ms } : {}),
      // Z0 (recorded only): the zone types of its entry, stop and first target and the room to the opposing zone ahead.
      ...zoneColumnsOf(d)
    };
    s.context = contextOf(s);
    out.push(s); cur[slot] = s;
  }
  return out;
}

/** Z0's plan_setups columns, in their order: the type words of a plan's zones and the room to the opposing zone ahead. */
export const ZONE_SETUP_COLUMNS = Object.freeze(["entry_zone_type", "stop_zone_type", "tp1_zone_type", "opposing_room_atr"]);
/** Pure: Z0's columns a decision plan carries ({} for an untyped plan: KEY_LEVEL_ZONE_TYPES off, or a plan of before Z0). */
const zoneColumnsOf = (d) => (ZONE_SETUP_COLUMNS.some((k) => k in (d || {})) ? Object.fromEntries(ZONE_SETUP_COLUMNS.map((k) => [k, d[k] ?? null])) : {});
/**
 * Pure: Z0's columns from a plan's zone_types and opposing_ahead (objects, or JSON text from a json_extract), or {}
 * when the plan has neither.
 */
export function zoneColumns(zoneTypes, opposingAhead) {
  const parse = (v) => { if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return null; } };
  const zt = parse(zoneTypes), oa = parse(opposingAhead);
  const typed = zt && typeof zt === "object", measured = oa && typeof oa === "object";
  if (!typed && !measured) return {};
  const word = (k) => (typed && typeof zt[k]?.type === "string" ? zt[k].type : null);
  return { entry_zone_type: word("entry"), stop_zone_type: word("stop"), tp1_zone_type: word("tp1"), opposing_room_atr: measured && finite(oa.room_atr) ? oa.room_atr : null };
}

/** How long an entry of the setup may fill: while the engine repeated the plan, at least one bar, at most the ledger's window. */
export const fillWindowOf = (s) => Math.min(FILL_WINDOW_MS, Math.max(M15, s.last_seen_ms + M15 - s.opened_ms));

/**
 * Pure: every arm's outcome of one ended setup on `bars` (closed, oldest first). { status: "resolved",
 * results: { arm: { s, r, f } } } once every fitting arm is final ("s" the exit, "lapse" when the plan's valid_until_ms closed a winner, "r" in R of the arm's own
 * risk with 0 for no fill, "f" 1 when filled); "open" while one still runs; "unavailable" without bars
 * right after the decision. `resolved_ms` is the last arm's exit.
 */
export function replaySetup(setup, bars, { now = Date.now(), arms = PLAN_ARMS } = {}) {
  // A 1m bar counts from the minute the decision was made; a coarser bar from the decided bar's close.
  const after = (bars || []).filter((b) => { const o = toMs(b.open_time); return o >= (toMs(b.close_time) - o <= 5 * 60_000 ? setup.decided_ms : setup.opened_ms); });
  if (!after.length || toMs(after[0].open_time) - setup.opened_ms > 3 * M15) return { status: now - setup.opened_ms > 2 * DAY ? "unavailable" : "open", results: {} };
  const results = {};
  let open = false, last = setup.opened_ms;
  // A plan at its level is entered at market, as Omega enters it (production 2026-11-13: one plan in
  // four counted as never filled because price had left the exact entry in the minute the council took):
  // on the first bar after the decision, when its open is within MARKET_BAND of the plan's stop distance
  // from the entry. The arm keeps its stop and target distances from that fill. A deeper entry stays a limit.
  const dir = setup.side === "BUY" ? 1 : -1, first = after[0].open;
  const market = setup.at_level === true && finite(first) && Math.abs(first - setup.entry) <= PLAN_RULES.market_band * dir * (setup.entry - setup.stop);
  const filled = market ? { ...setup, entry: first, stop: r2(setup.stop + first - setup.entry), tp1: r2(setup.tp1 + first - setup.entry) } : null;
  // MS2: a shadow setup (source 'shadow') is replayed on the control arm only (`arms`), to save CPU.
  for (const arm of arms) {
    const v = variantOf(arm.entry_shift === 0 && filled ? filled : setup, arm);
    if (!v) { results[arm.id] = { s: "invalid", r: null, f: 0 }; continue; }
    const sim = simulateSignal({ side: v.side, entry: v.entry, stop: v.stop, tp1: v.tp1, progressive_stop: v.entry, opened_at: iso(setup.opened_ms) }, after, { now, fillWindowMs: fillWindowOf(setup), holdMaxMs: PLAN_RULES.hold_max_ms, ...(finite(setup.valid_until_ms) ? { lapseMs: setup.valid_until_ms } : {}) });
    if (sim.status === "closed") results[arm.id] = { s: sim.exit_reason, r: r3(sim.r_tp1), f: 1 };
    else if (sim.status === "cancelled") results[arm.id] = { s: sim.exit_reason, r: 0, f: 0 };
    else { open = true; continue; }
    if (finite(toMs(sim.closed_at))) last = Math.max(last, toMs(sim.closed_at));
  }
  // Resolved at the last arm's exit on the bars, not at the time of this run: the referee may only learn
  // from what had ended before a later setup opened.
  return open ? { status: "open", results: {} } : { status: "resolved", results, resolved_ms: last };
}

/** Z5 (src/zone-readings.mjs): the control arm alone, the plan as it is (the shadow setups' replay). */
export const CONTROL_ONLY = Object.freeze(PLAN_ARMS.filter((a) => a.id === CONTROL_ARM));
/**
 * Pure (Z5): the outcome step of one ended setup on the control arm only, replaySetup's rule and result, so a
 * counterfactual (zone_blocked_setups, zone_rule_arms) is scored exactly as plan learning scores a plan (a limit that
 * never fills is 0R).
 */
export const setupOutcome = (setup, bars, { now = Date.now() } = {}) => replaySetup(setup, bars, { now, arms: CONTROL_ONLY });

const diffOf = (s, arm) => { const a = s.results?.[arm], c = s.results?.[CONTROL_ARM]; return finite(a?.r) && finite(c?.r) ? a.r - c.r : null; };

/**
 * Pure: what the resolved setups teach. Per arm, the mean R, the fill and target rates and the mean
 * difference against the plan; per context, each arm's shrunk gain and the pick.
 */
export function learn(setups, { prior = PLAN_RULES.prior, margin = PLAN_RULES.margin_r, minPick = PLAN_RULES.min_pick_setups } = {}) {
  const list = (setups || []).filter((s) => finite(s.results?.[CONTROL_ARM]?.r));
  const sum = {}, byCtx = {};
  const arms = PLAN_ARMS.map((arm) => {
    let n = 0, r = 0, d = 0, f = 0, t = 0;
    for (const s of list) {
      const x = s.results[arm.id];
      if (!finite(x?.r)) continue;
      const diff = x.r - s.results[CONTROL_ARM].r;
      n += 1; r += x.r; d += diff; f += x.f ? 1 : 0; t += x.s === "target" ? 1 : 0;
      const c = (byCtx[s.context] ??= {}), a = (c[arm.id] ??= { n: 0, d: 0 });
      a.n += 1; a.d += diff;
    }
    sum[arm.id] = { n, est: n ? d / (n + prior) : 0 };
    return { ...arm, n, mean_r: n ? r3(r / n) : null, mean_diff: n ? r3(d / n) : null, gain: r3(sum[arm.id].est), fill_rate: n ? r3(f / n) : null, target_rate: f ? r3(t / f) : null };
  });
  const best = (est) => {
    let pick = CONTROL_ARM, top = margin;
    for (const arm of PLAN_ARMS) if (arm.id !== CONTROL_ARM && sum[arm.id].n >= minPick && est(arm.id) > top) { pick = arm.id; top = est(arm.id); }
    return { pick, gain: pick === CONTROL_ARM ? 0 : r3(top) };
  };
  const global = best((id) => sum[id].est);
  const counts = {};
  for (const s of list) counts[s.context] = (counts[s.context] || 0) + 1;
  const contexts = Object.keys(byCtx).sort().map((context) => {
    const est = (id) => { const a = byCtx[context][id]; return a ? (a.d + prior * sum[id].est) / (a.n + prior) : sum[id].est; };
    return { context, n: counts[context] || 0, ...best(est), gains: Object.fromEntries(PLAN_ARMS.filter((a) => a.id !== CONTROL_ARM).map((a) => [a.id, r3(est(a.id))])) };
  });
  return { setups: list.length, arms, global, contexts };
}

/** Pure: the arm a learned state picks for a context (the pick over every context for one not seen yet). */
export function pickFor(state, context) {
  const c = (state?.contexts || []).find((x) => x.context === context);
  return (c ?? state?.global)?.pick ?? CONTROL_ARM;
}

/**
 * Pure: the referee. Each setup's pick comes from the setups resolved before it opened; its result is
 * compared with the plan's on that setup. The newest part is held out of the sign test.
 */
export function walkForward(setups, rules = PLAN_RULES) {
  const list = (setups || []).filter((s) => finite(s.results?.[CONTROL_ARM]?.r) && finite(s.opened_ms)).sort((a, b) => a.opened_ms - b.opened_ms);
  const byResolved = list.slice().sort((a, b) => (a.resolved_ms ?? Infinity) - (b.resolved_ms ?? Infinity));
  const steps = [];
  let known = 0, state = null, at = -1;
  for (const s of list) {
    while (known < byResolved.length && (byResolved[known].resolved_ms ?? Infinity) <= s.opened_ms) known += 1;
    if (known !== at) { state = learn(byResolved.slice(0, known), { prior: rules.prior, margin: rules.margin_r, minPick: rules.min_pick_setups }); at = known; }
    const pick = pickFor(state, s.context);
    const d = pick === CONTROL_ARM ? 0 : diffOf(s, pick) ?? 0;
    steps.push({ pick, d, opened_ms: s.opened_ms, resolved_ms: s.resolved_ms ?? s.opened_ms });
  }
  // The engine writes a new plan at almost every 15m close, so setups overlap and share one price move
  // (production 2026-11-13: 189 setups in four days, 1.2 decisions each). The sign test counts only setups
  // that opened after the one counted before them had ended, as independent trades.
  const independent = [];
  let free = -Infinity;
  for (const x of steps) if (x.opened_ms >= free) { independent.push(x); free = x.resolved_ms; }
  const part = (xs) => {
    const wins = xs.filter((x) => x.d > 0).length, losses = xs.filter((x) => x.d < 0).length;
    return { setups: xs.length, picked: xs.filter((x) => x.pick !== CONTROL_ARM).length, pick_better: wins, plan_better: losses, mean_diff: xs.length ? r3(xs.reduce((a, x) => a + x.d, 0) / xs.length) : null, p_value: signTestP(wins, losses) };
  };
  const n = independent.length;
  const hold = n >= rules.min_setups ? Math.max(rules.holdout_min, Math.round(n * rules.holdout_share)) : 0;
  const discovery = part(independent.slice(0, n - hold)), holdout = hold ? part(independent.slice(-hold)) : null;
  const decisive = discovery.pick_better + discovery.plan_better;
  const verdict = n < rules.min_setups || decisive < rules.min_decisive ? "collecting"
    : finite(discovery.p_value) && discovery.p_value < SHADOW_SIGNIFICANCE && discovery.mean_diff > 0 && holdout && holdout.mean_diff > 0 ? "better_than_plan" : "not_better";
  return { setups: list.length, independent: n, all: part(steps), discovery, holdout, verdict, needs: { independent: rules.min_setups, decisive: rules.min_decisive } };
}

/**
 * Pure: the learned placement for a decision's trade, or null when the learner keeps the plan (or the
 * decision has no trade). Advice only: it is shown beside the plan and changes nothing.
 */
export function planAdviceFor(decision, state) {
  const t = decision?.trade;
  if (!t || !state?.learned) return null;
  const plan = { side: t.side, entry: t.entry, stop: t.stop, tp1: t.tp, atr_h1: decision?.strategy?.atr_h1, mode: decision?.trading_mode, regime: decision?.context?.regime_1h };
  const context = contextOf(plan), pick = pickFor(state.learned, context);
  const arm = PLAN_ARMS.find((a) => a.id === pick);
  if (!arm || pick === CONTROL_ARM) return { context, arm: CONTROL_ARM, keeps_plan: true };
  const v = variantOf(plan, arm);
  if (!v) return { context, arm: CONTROL_ARM, keeps_plan: true };
  const seen = (state.learned.contexts || []).find((c) => c.context === context);
  return { context, arm: pick, keeps_plan: false, entry_shift: arm.entry_shift, stop_scale: arm.stop_scale, entry: v.entry, stop: v.stop, tp: v.tp1, rrr: v.rrr, plan_rrr: finite(t.rrr) ? t.rrr : null, gain: (seen ?? state.learned.global).gain, context_setups: seen?.n ?? 0, verdict: state.walk_forward?.verdict ?? "collecting" };
}

// ---------------------------------------------------------------------------
// Storage and the run.

export const PLAN_LEARNING_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS plan_setups (
    setup_key TEXT PRIMARY KEY,
    decision_key TEXT NOT NULL,
    agent TEXT NOT NULL DEFAULT 'zone_pullback',
    opened_at TEXT NOT NULL, decided_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, decisions INTEGER NOT NULL DEFAULT 1,
    side TEXT NOT NULL, entry REAL NOT NULL, stop REAL NOT NULL, tp1 REAL NOT NULL, atr_h1 REAL NOT NULL,
    mode TEXT, action TEXT, at_level INTEGER NOT NULL DEFAULT 0, regime TEXT, context TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', resolved_at TEXT, results_json TEXT,
    version TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_plan_setups_status ON plan_setups(status, opened_at)"
];
// Per database (MS2: every plan_setups reader now ensures the schema before it filters source = 'live').
let schemaReady = new WeakSet();
export function resetPlanLearningSchemaCacheForTests() { schemaReady = new WeakSet(); }
export async function ensurePlanLearningSchema(db) {
  if (!db || schemaReady.has(db)) return;
  for (const sql of PLAN_LEARNING_SCHEMA_SQL) await db.prepare(sql).run();
  // The pattern of a pattern family's setup (2026-11-13; the table of before has no such column).
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN pattern TEXT").run(); } catch { /* exists */ }
  // Range mode step 1 (owner 2026-11-18): a range strategy's setup's side to the H4/D1 trend (src/htf-cells.mjs).
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN htf TEXT").run(); } catch { /* exists */ }
  // MS2 (2026-11-23, src/mode-shadow.mjs): 'live' (the engine's own decisions) or 'shadow' (another mode's deterministic
  // pass, mode_shadow_plans). Only the mode selector reads shadow rows; every other reader filters source = 'live'.
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN source TEXT NOT NULL DEFAULT 'live'").run(); } catch { /* exists */ }
  // The target rule the setup was planned under ("tp1_kz:on" | "tp1_kz:off", plus "+zone_ahead@1" while Z2's check is in
  // the guardrails; ruleVersionOf). Rows of before MS2: NULL.
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN rule_version TEXT").run(); } catch { /* exists */ }
  // Z0 (2026-11-24, src/zone-types.mjs): the demand/supply type of the setup's entry, stop and first-target zones and the
  // room to the nearest decisive opposing zone ahead (in 1H ATR). Recorded only; NULL with KEY_LEVEL_ZONE_TYPES off.
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN entry_zone_type TEXT").run(); } catch { /* exists */ }
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN stop_zone_type TEXT").run(); } catch { /* exists */ }
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN tp1_zone_type TEXT").run(); } catch { /* exists */ }
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN opposing_room_atr REAL").run(); } catch { /* exists */ }
  // Track A PR 6: a pattern plan's chart and the time its setup lapses (valid_until_ms; the replay's lapse exit).
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN chart TEXT").run(); } catch { /* exists */ }
  try { await db.prepare("ALTER TABLE plan_setups ADD COLUMN valid_until_ms INTEGER").run(); } catch { /* exists */ }
  schemaReady.add(db);
}

/** The live setups' filter every plan_setups reader but the mode selector uses (MS2). */
export const LIVE_SETUPS = "source = 'live'";

async function loadDecisions(db, sinceIso) {
  const rows = (await db.prepare(`SELECT decision_key, decided_at, stance,
      json_extract(decision_json, '$.trade.side') AS side, json_extract(decision_json, '$.trade.entry') AS entry, json_extract(decision_json, '$.trade.stop') AS stop,
      json_extract(decision_json, '$.trade.tp') AS tp, json_extract(decision_json, '$.trade.action') AS action, json_extract(decision_json, '$.trade.at_level') AS at_level,
      json_extract(decision_json, '$.strategy.atr_h1') AS atr_h1, json_extract(decision_json, '$.trading_mode') AS mode, json_extract(decision_json, '$.context.regime_1h') AS regime,
      json_extract(decision_json, '$.strategy_plans') AS plans,
      json_extract(decision_json, '$.trade.zone_types') AS zone_types, json_extract(decision_json, '$.trade.opposing_ahead') AS opposing_ahead
    FROM engine_decisions WHERE stance IN ('BUY', 'SELL') AND bar_close >= ? ORDER BY bar_close`).bind(sinceIso).all()).results || [];
  return rows.filter((r) => r.side === r.stance).flatMap(decisionPlans).filter((d) => finite(d.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
}

/**
 * MS2: the shadow modes' decisions since `sinceIso` (mode_shadow_plans, written by the Decision Engine), as the plans
 * decisionPlans reads, each with its mode and rule version, oldest first.
 */
async function loadShadowDecisions(db, sinceIso) {
  await ensureModeShadowSchema(db);
  const rows = (await db.prepare("SELECT decision_key, decided_at, mode, side, plans_json, atr_h1, regime, rule_version FROM mode_shadow_plans WHERE bar_close >= ? ORDER BY bar_close, mode").bind(sinceIso).all()).results || [];
  return rows.flatMap((r) => {
    let p = null;
    try { p = JSON.parse(r.plans_json); } catch { p = null; }
    const t = p?.trade ?? {};
    return decisionPlans({ decision_key: r.decision_key, decided_at: r.decided_at, side: r.side, atr_h1: r.atr_h1, mode: r.mode, regime: r.regime, plans: p, entry: t.entry, stop: t.stop, tp: t.tp, action: t.action, at_level: t.at_level === true, zone_types: t.zone_types ?? null, opposing_ahead: t.opposing_ahead ?? null })
      .map((d) => ({ ...d, rule_version: r.rule_version ?? null }));
  }).filter((d) => finite(d.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
}

/**
 * Pure (MS2): the shadow setups of shadow decisions, with the live setup rules (setupsFrom) per mode, so one mode's run
 * never extends another's. The key is "shadow:<mode>:" before the live rule's key: it can never be a live setup's key
 * (those start with the decision key). Each keeps its first decision's rule version.
 */
export function shadowSetupsFrom(decisions) {
  const byMode = new Map();
  for (const d of decisions || []) { if (!TRADING_MODES.includes(d?.mode)) continue; if (!byMode.has(d.mode)) byMode.set(d.mode, []); byMode.get(d.mode).push(d); }
  const out = [];
  for (const [mode, list] of byMode) {
    const rv = new Map(list.map((d) => [`${d.key}:${d.side}:${d.agent}`, d.rule_version ?? null]));
    for (const s of setupsFrom(list)) out.push({ ...s, setup_key: `shadow:${mode}:${s.setup_key}`, source: "shadow", rule_version: rv.get(`${s.decision_key}:${s.side}:${s.agent}`) ?? null });
  }
  return out.sort((a, b) => a.opened_ms - b.opened_ms || (a.setup_key < b.setup_key ? -1 : 1));
}

/**
 * Pure (range shadow c2, src/range-shadow.mjs): the range_both setups of engine decisions of any stance (`rows`:
 * decision_key, decided_at, atr_h1, mode, regime, plans): while the 1H regime ranges, both sides' range strategy plans
 * through the live setup rules (setupsFrom). The key is "rangeboth:" before the live rule's key (never a live or a
 * shadow setup's key); source range_both; the range key in force (`rangeKey`). Oldest first.
 */
export function rangeBothSetupsFrom(rows, { rangeKey }) {
  const plans = [];
  for (const r of rows || []) {
    if (!isRanging(r?.regime)) continue;
    for (const side of ["BUY", "SELL"]) plans.push(...decisionPlans({ ...r, side }).filter((d) => RANGE_GATED_AGENTS.includes(d.agent)));
  }
  const list = plans.filter((d) => finite(d.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
  return setupsFrom(list).map((s) => ({ ...s, setup_key: `${RANGE_BOTH_PREFIX}${s.setup_key}`, source: RANGE_BOTH_SOURCE, rule_version: rangeKey }))
    .sort((a, b) => a.opened_ms - b.opened_ms || (a.setup_key < b.setup_key ? -1 : 1));
}

/**
 * Pure (CGE1): the range_all setups of engine decisions of any stance (`rows`: decision_key, decided_at, stance, side =
 * the decision's trade side, atr_h1, mode, regime, plans = its strategy_plans): the range strategies' plans on BOTH sides
 * through the live setup rules (setupsFrom), except the plans the live source already records (a BUY or SELL decision
 * whose trade side is its stance: that side's plans, loadDecisions and decisionPlans). Key "rangeall:" before the live
 * rule's key; source range_all. Oldest first.
 */
export function rangeAllSetupsFrom(rows) {
  const plans = [];
  for (const r of rows || []) {
    const liveSide = (r?.stance === "BUY" || r?.stance === "SELL") && r.side === r.stance ? r.stance : null;
    for (const side of ["BUY", "SELL"]) {
      if (side === liveSide) continue;
      plans.push(...decisionPlans({ ...r, side }).filter((d) => RANGE_GATED_AGENTS.includes(d.agent)));
    }
  }
  const list = plans.filter((d) => finite(d.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
  return setupsFrom(list).map((s) => ({ ...s, setup_key: `${RANGE_ALL_PREFIX}${s.setup_key}`, source: RANGE_ALL_SOURCE }))
    .sort((a, b) => a.opened_ms - b.opened_ms || (a.setup_key < b.setup_key ? -1 : 1));
}

/**
 * Pure (CGE1): whether two setups of one agent and side are one plan seen by both streams: their stop and target within
 * PLAN_RULES.same_setup_atr of the larger ATR, and each seen within PLAN_RULES.setup_gap_ms of the other (the rule
 * setupsFrom extends a setup by). A live plan repeated on a later WAIT or opposite-stance decision lands in range_all
 * while the live stream ends its setup (and the reverse): without this the cell would count that plan twice.
 */
export function sameRangePlan(a, b) {
  if (a?.agent !== b?.agent || a?.side !== b?.side) return false;
  if (![a.opened_ms, b.opened_ms, a.stop, b.stop, a.tp1, b.tp1, a.atr_h1, b.atr_h1].every(finite)) return false;
  const lastA = finite(a.last_seen_ms) ? a.last_seen_ms : a.opened_ms, lastB = finite(b.last_seen_ms) ? b.last_seen_ms : b.opened_ms;
  if (a.opened_ms - lastB > PLAN_RULES.setup_gap_ms || b.opened_ms - lastA > PLAN_RULES.setup_gap_ms) return false;
  const tol = PLAN_RULES.same_setup_atr * Math.max(a.atr_h1, b.atr_h1);
  return Math.abs(a.stop - b.stop) <= tol && Math.abs(a.tp1 - b.tp1) <= tol;
}

/**
 * Pure (CGE1): the cells each way: `live` (the live setups, as the gate reads them today) and `all` (live + range_all,
 * one setup per opening decision, agent and side, the live one first; a range_all setup that continues a live one, or
 * that a live one continues, sameRangePlan, counts once), and per cell both records with their status under `gate` (the
 * bar in force): [{ agent, side, context, n_live, n_range_all, live: { setups, mean_r, status }, with_range_all:
 * { setups, mean_r, status } }].
 */
export function cellEvidence(liveRows, allRows, { arm = CONTROL_ARM, gate = CELL_GATE } = {}) {
  const live = (liveRows || []).filter((s) => RANGE_GATED_AGENTS.includes(s?.agent));
  const seen = new Set(live.map((s) => `${s.decision_key}|${s.agent}|${s.side}`));
  const bySlot = new Map();
  for (const s of live) { const k = `${s.agent}|${s.side}`; if (!bySlot.has(k)) bySlot.set(k, []); bySlot.get(k).push(s); }
  const continued = (s) => (bySlot.get(`${s.agent}|${s.side}`) || []).some((l) => sameRangePlan(l, s));
  const extra = (allRows || []).filter((s) => RANGE_GATED_AGENTS.includes(s?.agent) && !seen.has(`${s.decision_key}|${s.agent}|${s.side}`) && !continued(s));
  const cellsLive = cellRecords(live, { arm }), cellsAll = cellRecords([...live, ...extra], { arm });
  const keys = new Set([...cellsLive, ...cellsAll].map((c) => cellKey(c.agent, c.side, c.context)));
  const find = (list, k) => list.find((c) => cellKey(c.agent, c.side, c.context) === k) ?? null;
  const ctxOf = (s) => (HTF_CONTEXTS.includes(s.htf) ? s.htf : "unknown");
  const view = (c) => ({ setups: c?.setups ?? 0, mean_r: c?.mean_r ?? null, status: cellStatus(c?.setups ?? 0, c?.mean_r ?? null, gate) });
  const rows = [...keys].sort().map((k) => {
    const [agent, side, context] = k.split("|");
    const n = (list) => list.filter((s) => s.agent === agent && s.side === side && ctxOf(s) === context && finite(s.results?.[arm]?.r)).length;
    return { agent, side, context, n_live: n(live), n_range_all: n(extra), live: view(find(cellsLive, k)), with_range_all: view(find(cellsAll, k)) };
  });
  return { live: cellsLive, all: cellsAll, rows };
}

/**
 * Pure (FP1, src/fresh-pattern.mjs): the pattern_fresh setups of engine decisions of any stance (`rows`: decision_key,
 * decided_at, atr_h1, mode, regime, plans = the decision's fresh_plans) through the live setup rules (setupsFrom). The
 * key is "fresh:" before the live rule's key (never another source's key); source pattern_fresh. Oldest first.
 */
export function freshSetupsFrom(rows) {
  const plans = [];
  for (const r of rows || []) {
    for (const side of ["BUY", "SELL"]) plans.push(...decisionPlans({ ...r, side }).filter((d) => typeof d.agent === "string" && d.agent.startsWith("pattern_") && finite(d.entry) && finite(d.stop) && finite(d.tp1)));
  }
  const list = plans.filter((d) => finite(d.close_ms)).sort((a, b) => a.close_ms - b.close_ms);
  return setupsFrom(list).map((s) => ({ ...s, setup_key: `${FRESH_PATTERN_PREFIX}${s.setup_key}`, source: FRESH_PATTERN_SOURCE, rule_version: "fresh_pattern@1" }))
    .sort((a, b) => a.opened_ms - b.opened_ms || (a.setup_key < b.setup_key ? -1 : 1));
}

/** FP1: the engine decisions since `sinceIso` that recorded fresh plans, any stance (oldest first). */
async function loadFreshDecisions(db, sinceIso) {
  return (await db.prepare(`SELECT decision_key, decided_at, json_extract(decision_json, '$.strategy.atr_h1') AS atr_h1, json_extract(decision_json, '$.trading_mode') AS mode,
      json_extract(decision_json, '$.context.regime_1h') AS regime, json_extract(decision_json, '$.fresh_plans') AS plans
    FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.fresh_plans') IS NOT NULL ORDER BY bar_close`).bind(sinceIso).all()).results || [];
}

/** Range shadow c2: the ranging engine decisions since `sinceIso`, any stance, with their plans (oldest first). */
async function loadRangeDecisions(db, sinceIso) {
  return (await db.prepare(`SELECT decision_key, decided_at, json_extract(decision_json, '$.strategy.atr_h1') AS atr_h1, json_extract(decision_json, '$.trading_mode') AS mode,
      json_extract(decision_json, '$.context.regime_1h') AS regime, json_extract(decision_json, '$.strategy_plans') AS plans
    FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.context.regime_1h') LIKE '%-ranging' ORDER BY bar_close`).bind(sinceIso).all()).results || [];
}

/** CGE1: every engine decision since `sinceIso` (any stance), as rangeAllSetupsFrom reads it. */
async function loadAllRangeDecisions(db, sinceIso) {
  return (await db.prepare(`SELECT decision_key, decided_at, stance, json_extract(decision_json, '$.trade.side') AS side,
      json_extract(decision_json, '$.strategy.atr_h1') AS atr_h1, json_extract(decision_json, '$.trading_mode') AS mode,
      json_extract(decision_json, '$.context.regime_1h') AS regime, json_extract(decision_json, '$.strategy_plans') AS plans
    FROM engine_decisions WHERE bar_close >= ? ORDER BY bar_close`).bind(sinceIso).all()).results || [];
}
/** CGE1: where the range_all setups start: the window once some are stored, else the backfill (as the live setups). */
async function rangeAllSince(db, { now }) {
  const stored = await db.prepare("SELECT setup_key FROM plan_setups WHERE source = ? LIMIT 1").bind(RANGE_ALL_SOURCE).first();
  return stored ? { since: now - PLAN_RULES.window_days * DAY, empty: false } : { since: now - PLAN_RULES.backfill_days * DAY, empty: true };
}

/**
 * Range shadow c2: where the range_both setups start. Stored ones: the window (window_days), as the live setups. None
 * yet: the backfill (backfill_days), from no earlier than the first live range setup of the range key in force (a
 * decision of before would be stamped with a rule it was not planned under); no such setup: the window.
 */
async function rangeBothSince(db, { now, rangeKey }) {
  const stored = await db.prepare("SELECT setup_key FROM plan_setups WHERE source = ? LIMIT 1").bind(RANGE_BOTH_SOURCE).first();
  if (stored) return { since: now - PLAN_RULES.window_days * DAY, empty: false };
  const rows = (await db.prepare(`SELECT rule_version, MIN(opened_at) AS first FROM plan_setups WHERE ${LIVE_SETUPS} AND rule_version IS NOT NULL AND agent IN (${RANGE_GATED_AGENTS.map(() => "?").join(", ")}) GROUP BY rule_version`).bind(...RANGE_GATED_AGENTS).all()).results || [];
  const firsts = rows.filter((r) => rangeKeyOf(r.rule_version) === rangeKey).map((r) => toMs(r.first)).filter(finite);
  if (!firsts.length) return { since: now - PLAN_RULES.window_days * DAY, empty: false };
  return { since: Math.max(now - PLAN_RULES.backfill_days * DAY, Math.min(...firsts)), empty: true };
}

/**
 * Range shadow b: the intraday range episodes (src/range-shadow.mjs rangeEpisodesFrom) from the hourly engine decisions'
 * 1H regime, upserted into range_episodes. From the stored open episode's start (an hour before), else the window;
 * the first run backfills RANGE_EPISODE_BACKFILL_DAYS. Returns { written, open }.
 */
async function updateRangeEpisodes(db, { now }) {
  await ensureRangeEpisodesSchema(db);
  const open = await db.prepare("SELECT start_ms FROM range_episodes WHERE status = 'open' ORDER BY start_ms DESC LIMIT 1").first();
  const any = open || (await db.prepare("SELECT start_ms FROM range_episodes LIMIT 1").first());
  const since = open ? Number(open.start_ms) - HOUR : now - (any ? PLAN_RULES.window_days : RANGE_EPISODE_BACKFILL_DAYS) * DAY;
  const rows = (await db.prepare("SELECT bar_close, json_extract(decision_json, '$.context.regime_1h') AS regime FROM engine_decisions WHERE bar_close >= ? AND substr(bar_close, 15, 2) = '00' ORDER BY bar_close").bind(iso(since)).all()).results || [];
  const closes = rows.map((r) => ({ close_ms: toMs(r.bar_close), regime: r.regime })).filter((c) => finite(c.close_ms));
  if (!closes.length) return { written: 0, open: 0 };
  const episodes = writableEpisodes(rangeEpisodesFrom(closes), { firstMs: open ? null : closes[0].close_ms });
  const stamp = iso(now);
  await runAll(db, episodes.map((e) => db.prepare("INSERT INTO range_episodes (start_ms, opened_ms, end_ms, hours, status, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(start_ms) DO UPDATE SET opened_ms = excluded.opened_ms, end_ms = excluded.end_ms, hours = excluded.hours, status = excluded.status, updated_at = excluded.updated_at")
    .bind(e.start_ms, e.opened_ms, e.end_ms, e.hours, e.status, stamp)));
  return { written: episodes.length, open: episodes.filter((e) => e.status === "open").length };
}

/**
 * Pure: the plans one directional decision row holds, one per strategy agent that saw its setup on the
 * decided side (`plans`: the record's strategy_plans, src/strategy-agents.mjs). A decision of before the
 * agents holds one: its trade, the default agent's.
 */
export function decisionPlans(r) {
  const base = { key: r.decision_key, close_ms: decisionCloseMs(r.decision_key), decided_at: r.decided_at, side: r.side, atr_h1: Number(r.atr_h1), mode: r.mode, regime: r.regime };
  let plans = r.plans;
  if (typeof plans === "string") { try { plans = JSON.parse(plans); } catch { plans = null; } }
  const mine = plans && typeof plans === "object" ? plans[r.side === "BUY" ? "long" : "short"] : null;
  const list = Object.entries(mine && typeof mine === "object" ? mine : {}).filter(([, p]) => p && typeof p === "object")
    .map(([agent, p]) => ({ ...base, agent, entry: Number(p.entry), stop: Number(p.stop), tp1: Number(p.tp1), action: p.at_level ? "ENTER_MARKET" : "ENTER_LIMIT", at_level: p.at_level === true, pattern: typeof p.pattern === "string" ? p.pattern : null, ...(typeof p.chart === "string" && p.chart ? { chart: p.chart } : {}), ...(finite(Number(p.valid_until_ms)) && p.valid_until_ms != null ? { valid_until_ms: Number(p.valid_until_ms) } : {}), ...zoneColumns(p.zone_types, p.opposing_ahead) }));
  if (list.length) return list;
  return [{ ...base, agent: DEFAULT_PLAN_AGENT, entry: Number(r.entry), stop: Number(r.stop), tp1: Number(r.tp), action: r.action, at_level: r.at_level === 1 || r.at_level === true, ...zoneColumns(r.zone_types, r.opposing_ahead) }];
}

/**
 * Pure: each strategy agent's own record on its resolved setups (its plan as it is, the control arm): the
 * setups, the mean R per setup, how often it filled and reached its target, and the same per context.
 */
export function agentRecords(setups) {
  const by = {};
  for (const s of setups || []) {
    const x = s.results?.[CONTROL_ARM];
    if (!finite(x?.r)) continue;
    const a = (by[s.agent ?? DEFAULT_PLAN_AGENT] ??= { n: 0, r: 0, f: 0, t: 0, st: 0, ctx: {}, pat: {}, pc: {} });
    const c = (a.ctx[s.context] ??= { n: 0, r: 0 });
    a.n += 1; a.r += x.r; a.f += x.f ? 1 : 0; a.t += x.s === "target" ? 1 : 0; a.st += x.s === "stop" ? 1 : 0; c.n += 1; c.r += x.r;
    if (s.pattern) { const q = (a.pat[s.pattern] ??= { n: 0, r: 0, t: 0, f: 0 }); q.n += 1; q.r += x.r; q.f += x.f ? 1 : 0; q.t += x.s === "target" ? 1 : 0; }
    // Track A PR 6 (evidence only, no breaker reads it): the record per pattern@chart.
    if (s.pattern && s.chart) { const q = (a.pc[`${s.pattern}@${s.chart}`] ??= { n: 0, r: 0, t: 0, f: 0, l: 0 }); q.n += 1; q.r += x.r; q.f += x.f ? 1 : 0; q.t += x.s === "target" ? 1 : 0; q.l += x.s === "lapse" ? 1 : 0; }
  }
  return Object.keys(by).sort().map((agent) => {
    const a = by[agent];
    return { agent, setups: a.n, mean_r: r3(a.r / a.n), fill_rate: r3(a.f / a.n), target_rate: a.f ? r3(a.t / a.f) : null, stop_rate: a.f ? r3(a.st / a.f) : null, contexts: Object.keys(a.ctx).sort().map((context) => ({ context, setups: a.ctx[context].n, mean_r: r3(a.ctx[context].r / a.ctx[context].n) })),
      // A pattern family: each pattern's own record (the breaker holds a losing pattern back, not its family).
      ...(Object.keys(a.pat).length ? { patterns: Object.keys(a.pat).sort().map((pattern) => ({ pattern, setups: a.pat[pattern].n, mean_r: r3(a.pat[pattern].r / a.pat[pattern].n), fill_rate: r3(a.pat[pattern].f / a.pat[pattern].n), target_rate: a.pat[pattern].f ? r3(a.pat[pattern].t / a.pat[pattern].f) : null })) } : {}),
      ...(Object.keys(a.pc).length ? { pattern_charts: Object.keys(a.pc).sort().map((key) => { const q = a.pc[key]; return { key, setups: q.n, mean_r: r3(q.r / q.n), fill_rate: r3(q.f / q.n), target_rate: q.f ? r3(q.t / q.f) : null, lapse_exits: q.l }; }) } : {}) };
  });
}

/** One D1 batch (one subrequest: the first run stores the whole stored history), else one statement at a time. */
async function runAll(db, statements) {
  if (!statements.length) return;
  if (typeof db.batch === "function") { for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50)); return; }
  for (const st of statements) await st.run();
}

const fromRow = (r) => {
  let results = null;
  try { results = r.results_json ? JSON.parse(r.results_json) : null; } catch { results = null; }
  const s = { setup_key: r.setup_key, decision_key: r.decision_key, agent: r.agent ?? DEFAULT_PLAN_AGENT, pattern: r.pattern ?? null, opened_ms: toMs(r.opened_at), decided_ms: toMs(r.decided_at), last_seen_ms: toMs(r.last_seen_at), decisions: Number(r.decisions) || 1, side: r.side, entry: r.entry, stop: r.stop, tp1: r.tp1, atr_h1: r.atr_h1, mode: r.mode ?? null, action: r.action ?? null, at_level: r.at_level === 1, regime: r.regime ?? null, context: r.context, htf: r.htf ?? null, status: r.status, resolved_ms: r.resolved_at ? toMs(r.resolved_at) : null, results,
    ...(typeof r.chart === "string" && r.chart ? { chart: r.chart } : {}), ...(r.valid_until_ms != null && finite(Number(r.valid_until_ms)) ? { valid_until_ms: Number(r.valid_until_ms) } : {}) };
  return s;
};
/** Pure (Z5): a stored row in plan_setups' columns as the setup the replay reads (the plan learner's own reader). */
export const setupFromRow = (r) => fromRow(r);

/** The statements that store one new setup (`source`, `ruleVersion`: its plan_setups.source and rule_version). */
function setupInserts(db, s, { stamp, source, ruleVersion }) {
  const values = [s.setup_key, s.decision_key, s.agent, s.pattern ?? null, iso(s.opened_ms), iso(s.decided_ms), iso(s.last_seen_ms), s.decisions, s.side, s.entry, s.stop, s.tp1, s.atr_h1, s.mode, s.action, s.at_level ? 1 : 0, s.regime, s.context, PLAN_LEARNING_VERSION, stamp, source, ruleVersion ?? null];
  // Z0: a typed setup also writes its zone columns; an untyped one (KEY_LEVEL_ZONE_TYPES off) writes today's row.
  const typed = ZONE_SETUP_COLUMNS.some((c) => c in s);
  const out = [typed
    ? db.prepare(`INSERT OR IGNORE INTO plan_setups (setup_key, decision_key, agent, pattern, opened_at, decided_at, last_seen_at, decisions, side, entry, stop, tp1, atr_h1, mode, action, at_level, regime, context, status, version, updated_at, source, rule_version, ${ZONE_SETUP_COLUMNS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values, ...ZONE_SETUP_COLUMNS.map((c) => s[c] ?? null))
    : db.prepare("INSERT OR IGNORE INTO plan_setups (setup_key, decision_key, agent, pattern, opened_at, decided_at, last_seen_at, decisions, side, entry, stop, tp1, atr_h1, mode, action, at_level, regime, context, status, version, updated_at, source, rule_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)").bind(...values)];
  // Track A PR 6: the chart and the lapse, only for a setup that has them (every other row is written as before).
  if (s.chart || finite(s.valid_until_ms)) out.push(db.prepare("UPDATE plan_setups SET chart = ?, valid_until_ms = ? WHERE setup_key = ?").bind(s.chart ?? null, finite(s.valid_until_ms) ? s.valid_until_ms : null, s.setup_key));
  return out;
}
const setupExtend = (db, s, stamp) => db.prepare("UPDATE plan_setups SET last_seen_at = ?, decisions = ?, updated_at = ? WHERE setup_key = ? AND status = 'open'").bind(iso(s.last_seen_ms), s.decisions, stamp, s.setup_key);

/**
 * One run: new setups from the engine's decisions, the replay of the setups that ended, and the learned
 * state (KV). Never throws; never touches a decision.
 */
export async function runPlanLearning(env, { now = Date.now(), bars = null } = {}) {
  if (planLearningMode(env) === "off") return { status: "disabled" };
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  try {
    await ensurePlanLearningSchema(db);
    const shadowOn = modeShadowEvidence(env) === "on";
    const empty = !(await db.prepare(`SELECT setup_key FROM plan_setups WHERE ${LIVE_SETUPS} LIMIT 1`).first());
    const since = now - (empty ? PLAN_RULES.backfill_days : PLAN_RULES.window_days) * DAY;
    const decisions = await loadDecisions(db, iso(since));
    const known = new Map(((await db.prepare("SELECT setup_key, last_seen_at, status FROM plan_setups WHERE opened_at >= ?").bind(iso(since)).all()).results || []).map((r) => [r.setup_key, r]));
    let added = 0, extended = 0;
    const shadow = { added: 0, extended: 0, resolved: 0, unavailable: 0 };
    const writes = [];
    // A live setup's rule version is the target rule in force at this run (the decision record does not carry it; the
    // plan learner runs within minutes of the decision on the same Worker's vars). MS2.
    const liveRule = ruleVersionOf(env);
    const shadowSetups = shadowOn ? shadowSetupsFrom(await loadShadowDecisions(db, iso(since))) : [];
    for (const s of [...setupsFrom(decisions), ...shadowSetups]) {
      const k = known.get(s.setup_key), stamp = iso(now), isShadow = s.source === "shadow";
      if (!k) {
        // A plan already running when the window starts is the tail of an older setup, not a new one.
        if (!empty && s.opened_ms - since < HOUR) continue;
        writes.push(...setupInserts(db, s, { stamp, source: isShadow ? "shadow" : "live", ruleVersion: isShadow ? s.rule_version : liveRule }));
        if (isShadow) shadow.added += 1; else added += 1;
      } else if (k.status === "open" && toMs(k.last_seen_at) < s.last_seen_ms) {
        writes.push(setupExtend(db, s, stamp));
        if (isShadow) shadow.extended += 1; else extended += 1;
      }
    }
    await runAll(db, writes);
    // Range shadow c2 (src/range-shadow.mjs): both sides' range plans while the 1H regime ranges, in their own rows
    // (source range_both), at most RANGE_BOTH_DAILY_CAP a day; only the mode selector's range evidence reads them.
    const rangeOn = rangeShadowMode(env) === "on";
    const both = { added: 0, extended: 0, resolved: 0, unavailable: 0, capped: [] };
    if (rangeOn) {
      const rangeKey = rangeRuleVersionOf(env), stamp = iso(now);
      const rs = await rangeBothSince(db, { now, rangeKey });
      const bothKnown = new Map(((await db.prepare("SELECT setup_key, last_seen_at, status FROM plan_setups WHERE source = ? AND opened_at >= ?").bind(RANGE_BOTH_SOURCE, iso(rs.since)).all()).results || []).map((r) => [r.setup_key, r]));
      const fresh = [], bothWrites = [];
      for (const s of rangeBothSetupsFrom(await loadRangeDecisions(db, iso(rs.since)), { rangeKey })) {
        const k = bothKnown.get(s.setup_key);
        if (!k) { if (!rs.empty && s.opened_ms - rs.since < HOUR) continue; fresh.push(s); }
        else if (k.status === "open" && toMs(k.last_seen_at) < s.last_seen_ms) { bothWrites.push(setupExtend(db, s, stamp)); both.extended += 1; }
      }
      const counts = Object.fromEntries(((await db.prepare("SELECT substr(opened_at, 1, 10) AS day, COUNT(*) AS n FROM plan_setups WHERE source = ? AND opened_at >= ? GROUP BY day").bind(RANGE_BOTH_SOURCE, iso(rs.since - DAY)).all()).results || []).map((r) => [r.day, Number(r.n) || 0]));
      const capped = capRangeBoth(fresh, counts, RANGE_BOTH_DAILY_CAP);
      for (const s of capped.kept) bothWrites.push(...setupInserts(db, s, { stamp, source: RANGE_BOTH_SOURCE, ruleVersion: s.rule_version }));
      both.added = capped.kept.length;
      both.capped = capped.capped;
      logRangeBothCapped(capped.capped);
      await runAll(db, bothWrites);
    }
    // CGE1: every decision's range plans (any stance, both sides) in their own rows (source range_all), whatever the
    // switch says; only CELL_GATE_EVIDENCE_MODE decides who reads them (buildState).
    const allOut = { added: 0, extended: 0, resolved: 0, unavailable: 0, capped: [] };
    {
      const stamp = iso(now);
      const ra = await rangeAllSince(db, { now });
      const allKnown = new Map(((await db.prepare("SELECT setup_key, last_seen_at, status FROM plan_setups WHERE source = ? AND opened_at >= ?").bind(RANGE_ALL_SOURCE, iso(ra.since)).all()).results || []).map((r) => [r.setup_key, r]));
      const fresh = [], allWrites = [];
      for (const s of rangeAllSetupsFrom(await loadAllRangeDecisions(db, iso(ra.since)))) {
        const k = allKnown.get(s.setup_key);
        if (!k) { if (!ra.empty && s.opened_ms - ra.since < HOUR) continue; fresh.push(s); }
        else if (k.status === "open" && toMs(k.last_seen_at) < s.last_seen_ms) { allWrites.push(setupExtend(db, s, stamp)); allOut.extended += 1; }
      }
      const counts = Object.fromEntries(((await db.prepare("SELECT substr(opened_at, 1, 10) AS day, COUNT(*) AS n FROM plan_setups WHERE source = ? AND opened_at >= ? GROUP BY day").bind(RANGE_ALL_SOURCE, iso(ra.since - DAY)).all()).results || []).map((r) => [r.day, Number(r.n) || 0]));
      const capped = capRangeBoth(fresh, counts, RANGE_ALL_DAILY_CAP);
      for (const s of capped.kept) allWrites.push(...setupInserts(db, s, { stamp, source: RANGE_ALL_SOURCE, ruleVersion: liveRule }));
      allOut.added = capped.kept.length;
      allOut.capped = capped.capped;
      await runAll(db, allWrites);
    }
    // FP1 (src/fresh-pattern.mjs): the fresh 15m pattern plans in their own rows (source pattern_fresh), whatever the
    // council chose, while FRESH_PATTERN_MODE is not "off"; replayed on the control arm only, in their own queue.
    const freshOn = freshPatternModeOf(env) !== "off";
    const freshOut = { added: 0, extended: 0, resolved: 0, unavailable: 0 };
    if (freshOn) {
      const stamp = iso(now), fsince = now - PLAN_RULES.window_days * DAY;
      const freshKnown = new Map(((await db.prepare("SELECT setup_key, last_seen_at, status FROM plan_setups WHERE source = ? AND opened_at >= ?").bind(FRESH_PATTERN_SOURCE, iso(fsince)).all()).results || []).map((r) => [r.setup_key, r]));
      const freshWrites = [];
      for (const s of freshSetupsFrom(await loadFreshDecisions(db, iso(fsince)))) {
        const k = freshKnown.get(s.setup_key);
        if (!k) { freshWrites.push(...setupInserts(db, s, { stamp, source: FRESH_PATTERN_SOURCE, ruleVersion: s.rule_version })); freshOut.added += 1; }
        else if (k.status === "open" && toMs(k.last_seen_at) < s.last_seen_ms) { freshWrites.push(setupExtend(db, s, stamp)); freshOut.extended += 1; }
      }
      await runAll(db, freshWrites);
    }
    // A setup replayed by an older version of the rules is replayed again.
    await db.prepare("UPDATE plan_setups SET status = 'open', results_json = NULL, resolved_at = NULL, version = ? WHERE version <> ? AND status IN ('resolved', 'unavailable')").bind(PLAN_LEARNING_VERSION, PLAN_LEARNING_VERSION).run();
    // The setups the engine no longer repeats are replayed until every arm is final.
    const open = ((await db.prepare(`SELECT * FROM plan_setups WHERE status = 'open' AND ${LIVE_SETUPS} AND last_seen_at <= ? ORDER BY opened_at LIMIT 200`).bind(iso(now - PLAN_RULES.setup_gap_ms)).all()).results || []).map(fromRow);
    // MS2: the shadow setups in their own queue (they never crowd out a live one), on the control arm only.
    const openShadow = shadowOn ? ((await db.prepare("SELECT * FROM plan_setups WHERE status = 'open' AND source = 'shadow' AND last_seen_at <= ? ORDER BY opened_at LIMIT 200").bind(iso(now - PLAN_RULES.setup_gap_ms)).all()).results || []).map((r) => ({ ...fromRow(r), source: "shadow" })) : [];
    // Range shadow c2: the range_both setups in a queue of their own too, on the control arm only, by the same replay
    // (a limit entry fills only when a bar trades through it within fillWindowOf; an at-level plan's market band).
    const openBoth = rangeOn ? ((await db.prepare("SELECT * FROM plan_setups WHERE status = 'open' AND source = ? AND last_seen_at <= ? ORDER BY opened_at LIMIT 200").bind(RANGE_BOTH_SOURCE, iso(now - PLAN_RULES.setup_gap_ms)).all()).results || []).map((r) => ({ ...fromRow(r), source: RANGE_BOTH_SOURCE })) : [];
    const openFresh = freshOn ? ((await db.prepare("SELECT * FROM plan_setups WHERE status = 'open' AND source = ? AND last_seen_at <= ? ORDER BY opened_at LIMIT 200").bind(FRESH_PATTERN_SOURCE, iso(now - PLAN_RULES.setup_gap_ms)).all()).results || []).map((r) => ({ ...fromRow(r), source: FRESH_PATTERN_SOURCE })) : [];
    const openAll = ((await db.prepare("SELECT * FROM plan_setups WHERE status = 'open' AND source = ? AND last_seen_at <= ? ORDER BY opened_at LIMIT 200").bind(RANGE_ALL_SOURCE, iso(now - PLAN_RULES.setup_gap_ms)).all()).results || []).map((r) => ({ ...fromRow(r), source: RANGE_ALL_SOURCE }));
    let resolved = 0, unavailable = 0;
    if (open.length || openShadow.length || openBoth.length || openFresh.length || openAll.length) {
      const series = bars ?? (await ledgerSeries(env)).bars;
      const updates = [];
      const controlOnly = PLAN_ARMS.filter((a) => a.id === CONTROL_ARM);
      for (const s of [...open, ...openShadow, ...openBoth, ...openFresh, ...openAll]) {
        const isShadow = s.source === "shadow", isBoth = s.source === RANGE_BOTH_SOURCE, isFresh = s.source === FRESH_PATTERN_SOURCE, isAll = s.source === RANGE_ALL_SOURCE;
        const out = replaySetup(s, series, isShadow || isBoth || isFresh || isAll ? { now, arms: controlOnly } : { now });
        if (out.status === "open") continue;
        updates.push(db.prepare("UPDATE plan_setups SET status = ?, resolved_at = ?, results_json = ?, updated_at = ? WHERE setup_key = ?").bind(out.status, iso(out.resolved_ms ?? now), out.status === "resolved" ? JSON.stringify(out.results) : null, iso(now), s.setup_key));
        if (isShadow) shadow[out.status === "resolved" ? "resolved" : "unavailable"] += 1;
        else if (isBoth) both[out.status === "resolved" ? "resolved" : "unavailable"] += 1;
        else if (isFresh) freshOut[out.status === "resolved" ? "resolved" : "unavailable"] += 1;
        else if (isAll) allOut[out.status === "resolved" ? "resolved" : "unavailable"] += 1;
        else if (out.status === "resolved") resolved += 1; else unavailable += 1;
      }
      await runAll(db, updates);
    }
    // The range strategies' setups get their side's context to the H4/D1 trend at their decision (once; "unknown" when
    // the cached bars do not reach back that far), for the evidence gate per cell (src/htf-cells.mjs).
    let tagged = 0;
    const untagged = (await db.prepare(`SELECT setup_key, side, decided_at FROM plan_setups WHERE htf IS NULL AND agent IN (${RANGE_GATED_AGENTS.map(() => "?").join(", ")}) LIMIT 500`).bind(...RANGE_GATED_AGENTS).all()).results || [];
    if (untagged.length) {
      const htfBars = await loadHtfBars(env);
      await runAll(db, untagged.map((r) => db.prepare("UPDATE plan_setups SET htf = ? WHERE setup_key = ? AND htf IS NULL").bind(htfContext(r.side, htfAt(htfBars, toMs(r.decided_at)).trend), r.setup_key)));
      tagged = untagged.length;
    }
    // Range shadow b: the intraday range episodes (their own table; a failure here fails nothing else).
    let episodes = null;
    if (rangeOn) { try { episodes = await updateRangeEpisodes(db, { now }); } catch (e) { episodes = { status: "failed", error: String(e?.message ?? e).slice(0, 200) }; } }
    const previous = await readPlanLearning(env);
    // The learned state is the live setups' only: shadow and range_both work alone leave it as it is.
    const shadowOut = { ...(shadowOn ? { shadow } : {}), ...(rangeOn ? { range_both: both, range_episodes: episodes } : {}), ...(freshOn ? { pattern_fresh: freshOut } : {}), ...(cellEvidenceMode(env) === "off" ? {} : { range_all: allOut }) };
    // CGE1: off keeps today's state and result (no cells_all, no range_all count); record and on rebuild when range_all
    // moved or the state lacks it.
    const evidenceMode = cellEvidenceMode(env);
    const evidenceStale = evidenceMode === "off" ? previous != null && "cells_all" in previous : !Array.isArray(previous?.cells_all) || previous?.cell_evidence?.mode !== evidenceMode || allOut.added > 0 || allOut.resolved > 0 || allOut.unavailable > 0;
    if (!added && !extended && !resolved && !unavailable && !tagged && !evidenceStale && previous?.version === PLAN_LEARNING_VERSION && Array.isArray(previous?.cells)) return { status: "unchanged", setups: previous.setups?.resolved ?? 0, ...shadowOut };
    const state = await buildState(db, { now, evidenceMode });
    await env.SIGNAL_CACHE?.put?.(PLAN_LEARNING_KEY, JSON.stringify(state));
    return { status: "ok", added, extended, resolved, unavailable, setups: state.setups.resolved, verdict: state.walk_forward.verdict, global_pick: state.learned.global.pick, ...shadowOut };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 200) };
  }
}

async function buildState(db, { now, evidenceMode = "off" }) {
  // MS2: the learner, the referee, the agents' records and the range cells read the live setups only.
  const rows = ((await db.prepare(`SELECT * FROM plan_setups WHERE status = 'resolved' AND ${LIVE_SETUPS} AND opened_at >= ? ORDER BY opened_at`).bind(iso(now - PLAN_RULES.learn_days * DAY)).all()).results || []).map(fromRow);
  const counts = (await db.prepare(`SELECT SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN status = 'unavailable' THEN 1 ELSE 0 END) AS unavailable, MIN(opened_at) AS since FROM plan_setups WHERE ${LIVE_SETUPS}`).first()) || {};
  return {
    version: PLAN_LEARNING_VERSION, generated_at: iso(now), mode: "shadow",
    grid: { entry_shifts: ENTRY_SHIFTS, stop_scales: STOP_SCALES, control: CONTROL_ARM },
    rules: { market_band: PLAN_RULES.market_band, prior: PLAN_RULES.prior, margin_r: PLAN_RULES.margin_r, min_pick_setups: PLAN_RULES.min_pick_setups, min_risk_atr: PLAN_RULES.min_risk_atr, hold_max_hours: PLAN_RULES.hold_max_ms / HOUR, fill_window_max_hours: FILL_WINDOW_MS / HOUR, learn_days: PLAN_RULES.learn_days, significance: SHADOW_SIGNIFICANCE },
    setups: { resolved: rows.length, open: Number(counts.open) || 0, unavailable: Number(counts.unavailable) || 0, since: counts.since ?? null },
    // The grid is learned on the default agent's plans; every agent's own record stands beside it.
    learned: learn(rows.filter((s) => s.agent === DEFAULT_PLAN_AGENT)),
    walk_forward: walkForward(rows.filter((s) => s.agent === DEFAULT_PLAN_AGENT)),
    agents: agentRecords(rows),
    // The range strategies' records per cell (agent x side x H4/D1 context) and the gate's bar (src/htf-cells.mjs).
    cells: cellRecords(rows, { arm: CONTROL_ARM }),
    cell_gate: CELL_GATE,
    // CGE1 (record or on): the cells with every decision's range plans (cells_all) and each cell both ways.
    ...(evidenceMode === "off" ? {} : await cellEvidenceState(db, rows, { now, evidenceMode }))
  };
}

/** CGE1: the state's cells_all and cell_evidence from the live rows and the resolved range_all setups. */
async function cellEvidenceState(db, liveRows, { now, evidenceMode }) {
  const allRows = ((await db.prepare(`SELECT * FROM plan_setups WHERE status = 'resolved' AND source = ? AND opened_at >= ? ORDER BY opened_at`).bind(RANGE_ALL_SOURCE, iso(now - PLAN_RULES.learn_days * DAY)).all()).results || []).map(fromRow);
  const ev = cellEvidence(liveRows, allRows, { arm: CONTROL_ARM });
  return { cells_all: ev.all, cell_evidence: { mode: evidenceMode, source: RANGE_ALL_SOURCE, daily_cap: RANGE_ALL_DAILY_CAP, cells: ev.rows } };
}

/** The learned state (KV), or null. */
export async function readPlanLearning(env) {
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(PLAN_LEARNING_KEY)) || "null"); } catch { return null; }
}
