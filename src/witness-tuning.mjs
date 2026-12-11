// Auto-tuning of the Decision Engine's witness weights (owner 2026-11-11: "harusnya bobot itu dinamis
// sesuai dengan auto tune yang ada di aether"). The same protocol as the rooms' quorum weighting
// (src/weighting.mjs, src/weighting-replay.mjs; owner decisions 2026-11-09: no operator, Aether audits):
//
//   - Replay. Every stored decision (D1 engine_decisions) holds each witness's lean, whether it counted
//     and every guardrail check of both sides. Under a set of weights W the replay recomputes the quorum
//     of those witnesses (quorumOf, as the live engine does) and the quorum check of each side with the
//     decision's own trading mode; every other check keeps its recorded result (no other check reads a
//     weight). The replayed stance is the side the guardrails allow (the larger share when both do),
//     else WAIT. The council's own choice and confidence cannot be replayed: the replay measures what
//     the weights let through, the same for every arm. Each stance is scored like every stance
//     (src/outcome-scoring.mjs, the closed 15m bars).
//   - Arms. The active weights (control) and, for each witness except SESSION (context only, it never
//     counts), that weight times 1.5 and divided by 1.5, the other counting witnesses rescaled so the
//     sum stays 1. A set with any card outside 0.01 to 0.28 (WM1; a composite card's parts summed, a part from 0.005) is not an arm (doctrine: at most 0.3 each).
//   - Statistics. As every shadow arm: paired one-sided sign test, Holm across the arms, the discovery
//     minimum (200 paired decisions) and the newest 100 as a holdout.
//   - Activation. Automatic, at most once per ACTIVATION_COOLDOWN_DAYS; never a set rolled back before.
//     Reverse shadow: once ROLLBACK_MIN_ROOMS decisions ran on the active set, a significantly better
//     previous set wins it back. Each change goes to the owner's Telegram, every report to Aether, and
//     the doctrine facts carry the weights in force (src/doctrine-facts.mjs), so the Knowledge Council
//     amends the doctrine through Cerebrum.
// WITNESS_TUNING_MODE "default" freezes the B-11 weights and stops every change. Read-only for prices:
// the report holds weights, counts, accuracies and p-values only.

import { SCORING_VERSION, scoreStance } from "./outcome-scoring.mjs";
import { pairedTally, holmAdjust, holmMonth, SHADOW_MIN_SAMPLE, SHADOW_SIGNIFICANCE, HOLDOUT_BARS } from "./shadow-versions.mjs";
import { ACTIVATION_COOLDOWN_DAYS, ROLLBACK_MIN_ROOMS, ROLLBACK_SIGNIFICANCE } from "./weighting.mjs";
// decision-engine.mjs imports this module too: its bindings are read only inside functions here.
import { EXTENDED_WITNESS_WEIGHTS, WITNESS_WEIGHTS, decisionWeightedEnabled, ensureDecisionSchema, keyCloseMs, modeThresholds, quorumOf } from "./decision-engine.mjs";
import { withoutStrategyWitness } from "./strategy-witness.mjs";
import { splitMacroCard } from "./macro-witness.mjs";
import { assembleMacro, assembleTechnical, compositeBoundsProblems, keyFloor, splitComposite, sw2Weights, COMPOSITE_GROUPS, PART_MIN_WEIGHT } from "./composite-witness.mjs";
import { WITNESS_PRIORS } from "./witness-weighting.mjs";
import { ownerCheck } from "./strategy-arm.mjs";

export const WITNESS_TUNING_VERSION = "cryptophys.witness-tuning.v1";
export const WITNESS_REPORT_VERSION = "cryptophys.witness-weighting-report.v1";
/** The report's timeframe for Aether (one row beside the rooms' 15, 60, 240, 1D). */
export const WITNESS_TIMEFRAME = "engine";
/** The B-11 witnesses (WITNESS_PRIORS equals EXTENDED_WITNESS_WEIGHTS; a test pins it). */
export const WITNESS_KEYS = Object.freeze(Object.keys(WITNESS_PRIORS));
/** SESSION is context only (it never counts in the quorum), so its weight is not tuned. */
// SW2 (orchestrator 2026-12-06, the owner's "nanti dituning oleh aether"): SESSION is a part of the Technical card with a lean
// of its own, so it is tuned like every other key (it was context only, fixed at 0.02, before).
export const TUNED_WITNESSES = Object.freeze([...WITNESS_KEYS]);
export const WITNESS_STEP = 1.5;
// WM1 (owner 2026-12-08, "a, turunkan minimum kartu witness jadi 1%"): the per-card floor 2% -> 1%. For a composite card it
// is the floor of the sum of its parts (compositeBoundsProblems); a part keeps PART_MIN_WEIGHT (0.005).
export const WITNESS_MIN = 0.01;
export const WITNESS_MAX = 0.28;
/** The 15m series keeps 2000 bars (about four weeks of trading): the replay reaches as far. */
export const WITNESS_REPLAY_DAYS = 21;
const DAY_MS = 86_400_000;
const SERIES_KEY = "market-data:v2:series:OANDA:XAUUSD|15m";
const LABEL = Object.freeze({ D1: "daily room", H4: "4-hour room", H1: "1-hour room", M15: "15-minute room", NEWS: "News Daily", MACRO: "Macro room", STRATEGY: "strategy engine", KEY_LEVELS: "key levels", REGIME: "regime", TREND_TF: "trend timeframes", MACRO_DRIVERS: "dollar and yields", MACRO_CALENDAR: "economic calendar", SESSION: "session", TECH_STRUCTURE: "structure", TECH_LIQUIDITY: "liquidity", TECH_AMD: "AMD", TECH_PATTERNS: "chart patterns", TECH_HARMONICS: "harmonics", CALENDAR: "economic calendar", STRATEGY_AGENTS: "strategy agents" });
const SCORED = new Set(["hit", "miss", "neutral", "missed_opportunity"]);
/** Recorded checks that no longer gate a decision. */
export const NON_GATING = Object.freeze(new Set(["confirmation"]));
/**
 * The witnesses outside the tuner, replayed at their recorded weight: lens A's POSITIONING, the MSS witness and the Algo
 * Labs witness (AL_INTEGRATION witness "on", src/al-witness.mjs: a fixed w of at most 0.10; the tuner never proposes or
 * stores its key, witnessWeightsProblems refuses it as unknown, so no tuned set raises it above w or zeroes it).
 */
export const OUTSIDE_TUNER = Object.freeze(new Set(["POSITIONING", "MSS", "ALGO_LABS"]));
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (x) => Math.round(x * 10_000) / 10_000;
const r3 = (x) => (isNum(x) ? Math.round(x * 1000) / 1000 : null);
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

// ---------------------------------------------------------------- weight sets

/** Pure: why a weight set may not be used (empty when every witness is present, inside its bounds, and the sum is 1). */
export function witnessWeightsProblems(w) {
  if (!w || typeof w !== "object" || Array.isArray(w)) return ["not_an_object"];
  const out = [];
  for (const k of Object.keys(w)) if (!WITNESS_KEYS.includes(k)) out.push(`unknown_witness:${k}`);
  for (const k of WITNESS_KEYS) {
    if (!isNum(w[k])) out.push(`missing:${k}`);
    // SW2: a composite card's part has its own floor (keyFloor); the card's parts together keep the per-witness bounds.
    else if (w[k] < keyFloor(k, WITNESS_MIN) - 1e-9 || w[k] > WITNESS_MAX + 1e-9) out.push(`out_of_bounds:${k}`);
  }
  out.push(...compositeBoundsProblems(w, { min: WITNESS_MIN, max: WITNESS_MAX }));
  if (!out.length) {
    const sum = WITNESS_KEYS.reduce((s, k) => s + w[k], 0);
    if (Math.abs(sum - 1) > 0.001) out.push("sum_not_1");
  }
  return out;
}

/** Pure: a short stable id of a weight set ("ww:" and 8 hex of its per-mille values). */
export function witnessWeightsId(w) {
  const text = WITNESS_KEYS.map((k) => Math.round((Number(w?.[k]) || 0) * 10_000)).join(",");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return `ww:${h.toString(16).padStart(8, "0")}`;
}

/** Pure: `active` with witness `key` times `factor`, the other tuned witnesses rescaled (SESSION fixed); null when out of bounds. */
export function shiftWeights(active, key, factor) {
  if (!TUNED_WITNESSES.includes(key) || !isNum(active?.[key])) return null;
  const fixed = WITNESS_KEYS.filter((k) => !TUNED_WITNESSES.includes(k)).reduce((s, k) => s + active[k], 0);
  const next = active[key] * factor;
  const others = TUNED_WITNESSES.filter((k) => k !== key);
  const rest = others.reduce((s, k) => s + active[k], 0);
  const room = 1 - fixed - next;
  if (!(rest > 0) || !(room > 0)) return null;
  const out = {};
  for (const k of WITNESS_KEYS) out[k] = r4(k === key ? next : others.includes(k) ? active[k] * room / rest : active[k]);
  const residual = r4(1 - WITNESS_KEYS.reduce((s, k) => s + out[k], 0));
  if (residual) { const big = others.reduce((a, b) => (out[b] > out[a] ? b : a), others[0]); out[big] = r4(out[big] + residual); }
  return witnessWeightsProblems(out).length ? null : out;
}

/** Pure: the plain words of a change from `from` to `to` (the witness whose weight was moved). */
export function weightsChange(to, from = EXTENDED_WITNESS_WEIGHTS) {
  const moved = TUNED_WITNESSES.filter((k) => Math.abs((to?.[k] ?? 0) - (from?.[k] ?? 0)) >= 0.0005)
    .sort((a, b) => Math.abs(to[b] - from[b]) - Math.abs(to[a] - from[a]));
  if (!moved.length) return "none: the B-11 weights";
  return moved.slice(0, 3).map((k) => `${LABEL[k]} ${to[k] > from[k] ? "up" : "down"} from ${pct(from[k])} to ${pct(to[k])}`).join(", ") + (moved.length > 3 ? `, and ${moved.length - 3} more rescaled` : "");
}

/** Pure: the arms next to the active set: each tuned witness times WITNESS_STEP and divided by it. */
export function neighbourWeights(active) {
  const out = [];
  for (const key of TUNED_WITNESSES) {
    for (const [direction, factor] of [["up", WITNESS_STEP], ["down", 1 / WITNESS_STEP]]) {
      const weights = shiftWeights(active, key, factor);
      if (!weights) continue;
      const id = witnessWeightsId(weights);
      if (id === witnessWeightsId(active) || out.some((c) => c.id === id)) continue;
      out.push({ id, changed: key, direction, change: `${LABEL[key]} ${direction} from ${pct(active[key])} to ${pct(weights[key])}`, weights });
    }
  }
  return out;
}

// ---------------------------------------------------------------- replay

/**
 * Pure: the replayed stance of one decision under `weights`. `d` is { witnesses: [{key, available, stale,
 * lean, at}], checks: { long: [{id, pass}], short: [...] }, mode, decided_ms }. Returns { stance,
 * long, short, quorum } or null when the record holds no guardrail checks.
 */
export function replayDecision(d, weights) {
  if (!Array.isArray(d?.checks?.long) || !Array.isArray(d?.checks?.short) || !d.checks.long.length || !d.checks.short.length) return null;
  // POSITIONING (docs/RFC_POSITIONING_LIQUIDITY.md §3.4) is outside the tuner: every arm keeps it at its recorded
  // weight and scales the arm's set by 1 - w, as the live engine does (SESSION is fixed the same way).
  // The MSS witness (src/mss-witness.mjs, MSS_WITNESS_MODE "on") is outside it too, at its recorded weight: the arm's set
  // scales by 1 - (the fixed witnesses' recorded weights), which is the live engine's (1 - pw)(1 - mw).
  const fixed = (d.witnesses || []).filter((c) => OUTSIDE_TUNER.has(c.key) && isNum(c.weight));
  const pw = fixed.reduce((sum, c) => sum + c.weight, 0);
  // SW1b / SW2 (src/composite-witness.mjs): a composite card splits into its parts by key (an SW1b card into MACRO and
  // MACRO_DRIVERS, an older CALENDAR card into the calendar part), each takes the arm's weight of its key and the Macro card is
  // rebuilt under today's rule (the room as context); a record from before holds the per-key cards already.
  const cards = assembleTechnical(assembleMacro((d.witnesses || []).flatMap((c) => (c?.parts?.calendar || c?.parts?.trend_tf ? splitComposite(c) : splitMacroCard(c).flatMap(splitComposite))).map((c) => ({ ...c, weight: OUTSIDE_TUNER.has(c.key) ? (isNum(c.weight) ? c.weight : 0) : isNum(weights?.[c.key]) ? weights[c.key] * (1 - pw) : 0 }))));
  // SW1 (src/strategy-witness.mjs): as the live engine, the STRATEGY card is context only and its weight goes to the TF rooms
  // (every decision replayed under today's rule, older records included).
  const q = quorumOf(withoutStrategyWitness(cards), { now: d.decided_ms });
  const t = modeThresholds(d.mode);
  const quorumPass = (dir) => {
    const share = dir > 0 ? q.long_share : q.short_share;
    const opposing = dir > 0 ? q.short_share : q.long_share;
    return share > t.quorum_min || (dir * (q.score ?? 0) >= t.lean && share > opposing);
  };
  // "confirmation" no longer gates a decision (owner 2026-11-11: the candle is the entry trigger), so an
  // older record's confirmation check is not applied: every decision is replayed under today's rule.
  const allowed = (dir) => quorumPass(dir) && d.checks[dir > 0 ? "long" : "short"].every((c) => c.id === "quorum" || NON_GATING.has(c.id) || c.pass === true);
  const long = allowed(1), short = allowed(-1);
  const stance = long && short ? (q.long_share >= q.short_share ? "BUY" : "SELL") : long ? "BUY" : short ? "SELL" : "WAIT";
  return { stance, long, short, quorum: { long: quorumPass(1), short: quorumPass(-1), long_share: q.long_share, short_share: q.short_share } };
}

/**
 * Pure: the comparison of the arms. `decisions` sorted by close_ms ({ key, close_ms, witnesses, checks,
 * mode, decided_ms, recorded_weights }); `outcome(key, closeMs, stance)` scores a stance or returns null.
 */
export function compareWitnessWeights({ decisions, outcome, active = EXTENDED_WITNESS_WEIGHTS, previous = null, activatedAt = null, now = Date.now() }) {
  const scoreArm = (weights) => {
    const scored = new Map();
    for (const d of decisions) {
      const r = replayDecision(d, weights);
      const result = r ? outcome(d.key, d.close_ms, r.stance) : null;
      if (result) scored.set(d.key, { stance: r.stance, result });
    }
    return scored;
  };
  const ctrl = scoreArm(active);
  const pairsOf = (mine, list = decisions) => list.filter((d) => mine.has(d.key) && ctrl.has(d.key)).map((d) => [mine.get(d.key), ctrl.get(d.key)]);
  const entries = neighbourWeights(active).map((arm) => {
    const mine = scoreArm(arm.weights);
    const pairs = pairsOf(mine);
    const cut = Math.max(0, pairs.length - HOLDOUT_BARS);
    const all = pairedTally(pairs), discovery = pairedTally(pairs.slice(0, cut)), holdout = pairedTally(pairs.slice(cut));
    return {
      id: arm.id, changed: arm.changed, direction: arm.direction, change: arm.change, weights: arm.weights,
      same_decisions: pairs.length, differing_decisions: pairs.filter(([a, b]) => a.stance !== b.stance).length,
      entries_taken: [...mine.values()].filter((s) => s.stance !== "WAIT").length,
      paired: { candidate_better: all.candidate_better, control_better: all.control_better, p_value: all.p_value, significance: SHADOW_SIGNIFICANCE },
      accuracy: all.accuracy, control_accuracy: all.control_accuracy,
      discovery: { ...discovery, p_holm: null }, holdout: { ...holdout, required_bars: HOLDOUT_BARS, complete: holdout.bars >= HOLDOUT_BARS },
      criteria: { minimum_sample: discovery.bars >= SHADOW_MIN_SAMPLE, higher_outcome_score: null, holdout_no_worse: null },
      verdict: "collecting"
    };
  });
  const live = entries.filter((k) => k.criteria.minimum_sample);
  const adjusted = holmAdjust(live.map((k) => k.discovery.p_value));
  live.forEach((k, i) => { k.discovery.p_holm = adjusted[i]; });
  for (const k of live) {
    const d = k.discovery, h = k.holdout;
    k.criteria.higher_outcome_score = d.accuracy !== null && d.control_accuracy !== null ? d.accuracy > d.control_accuracy && d.p_holm !== null && d.p_holm < SHADOW_SIGNIFICANCE : null;
    k.criteria.holdout_no_worse = h.complete && (h.accuracy !== null && h.control_accuracy !== null ? h.accuracy >= h.control_accuracy : h.candidate_better >= h.control_better);
    k.verdict = k.criteria.higher_outcome_score !== true ? "not_better" : k.criteria.holdout_no_worse ? "better_than_active: activated automatically" : "holdout_failed";
  }
  let reverse = null;
  if (previous && activatedAt) {
    const since = Date.parse(activatedAt);
    const after = decisions.filter((d) => d.close_ms >= since);
    const prev = scoreArm(previous);
    const t = pairedTally(after.filter((d) => prev.has(d.key) && ctrl.has(d.key)).map((d) => [prev.get(d.key), ctrl.get(d.key)]));
    reverse = { previous_id: witnessWeightsId(previous), since: activatedAt, rooms: t.bars, previous_better: t.candidate_better, active_better: t.control_better, p_value: t.p_value, previous_accuracy: t.accuracy, active_accuracy: t.control_accuracy };
  }
  const ctrlTally = pairedTally([...ctrl.values()].map((s) => [s, s]));
  return {
    version: WITNESS_TUNING_VERSION, family: "witness_weighting", timeframe: WITNESS_TIMEFRAME, name: "Decision Engine witness weights",
    rooms: decisions.length,
    control: { id: witnessWeightsId(active), weights: active, change: "none: the active weights", scored_rooms: ctrl.size, accuracy: ctrlTally.accuracy, entries_taken: [...ctrl.values()].filter((s) => s.stance !== "WAIT").length },
    // Fidelity: with the weights each decision was made with, how often the replayed quorum check matches the recorded one.
    replay_fidelity: replayFidelity(decisions),
    holm: { month: holmMonth(now), alpha: SHADOW_SIGNIFICANCE, tests: adjusted.filter((p) => p !== null).length, live: live.map((k) => k.id) },
    candidates: entries,
    reverse
  };
}

// ---------------------------------------------------------------- live state (D1 witness_weighting_state)

export const WITNESS_STATE_SQL = [
  `CREATE TABLE IF NOT EXISTS witness_weighting_state (
    id TEXT PRIMARY KEY CHECK (id = 'engine'),
    active_json TEXT NOT NULL,
    previous_json TEXT,
    source_json TEXT,
    activated_at TEXT NOT NULL,
    history_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`
];
let schemaReady = false;
let stateCache = null;
const STATE_CACHE_MS = 60_000;
const HISTORY_MAX = 40;
export function resetWitnessTuningCacheForTests() { schemaReady = false; stateCache = null; replayCache = null; }
async function ensureSchema(db) {
  if (schemaReady) return;
  for (const sql of WITNESS_STATE_SQL) await db.prepare(sql).run();
  schemaReady = true;
}
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
export const tuningFrozen = (env) => String(env?.WITNESS_TUNING_MODE ?? "").trim().toLowerCase() === "default";

/**
 * Pure: a set stored before a witness existed, with that witness added at its prior: the tuned witnesses
 * the set holds give it its weight in proportion, the fixed ones (the session) keep theirs. A stored copy
 * of the default set from before the witness (`before`) becomes `next` (today's default, or the default
 * of the step after), never a rescaled one. A set that already holds the witness is returned as it is.
 */
function addWitness(w, key, prior, before, next) {
  if (!w || typeof w !== "object" || Array.isArray(w) || key in w) return w;
  const held = Object.keys(w);
  if (held.length === Object.keys(before).length && Object.keys(before).every((k) => Math.abs((Number(w[k]) || 0) - before[k]) < 1e-9)) return { ...next };
  const tuned = held.filter((k) => TUNED_WITNESSES.includes(k));
  const fixed = held.filter((k) => !TUNED_WITNESSES.includes(k)).reduce((s, k) => s + (Number(w[k]) || 0), 0);
  const rest = tuned.reduce((s, k) => s + (Number(w[k]) || 0), 0);
  if (!(rest > 0)) return w;
  const f = (1 - fixed - prior) / rest;
  const out = { ...w, [key]: prior };
  for (const k of tuned) out[k] = r4((Number(w[k]) || 0) * f);
  const drift = r4(1 - Object.keys(out).reduce((s, k) => s + out[k], 0));
  if (drift) { const top = tuned.reduce((a, b) => (out[a] >= out[b] ? a : b)); out[top] = r4(out[top] + drift); }
  return out;
}
/** The B-11 set before the CALENDAR witness (owner 2026-11-12) and the one before STRATEGY_AGENTS (owner 2026-11-13). */
const B11_BEFORE_CALENDAR = Object.freeze({ D1: 0.16, H4: 0.16, H1: 0.16, M15: 0.12, NEWS: 0.08, MACRO: 0.04, STRATEGY: 0.08, KEY_LEVELS: 0.05, REGIME: 0.05, TREND_TF: 0.05, MACRO_DRIVERS: 0.03, SESSION: 0.02 });
const B11_BEFORE_AGENTS = Object.freeze({ D1: 0.1469, H4: 0.1469, H1: 0.1469, M15: 0.1103, NEWS: 0.0735, MACRO: 0.0367, STRATEGY: 0.0735, KEY_LEVELS: 0.0459, REGIME: 0.0459, TREND_TF: 0.0459, MACRO_DRIVERS: 0.0276, SESSION: 0.02, CALENDAR: 0.08 });
/** Pure: a set stored before the CALENDAR witness, with it (0.08, its prior then). */
export function withCalendarWeight(w) { return w && typeof w === "object" && "MACRO_CALENDAR" in w ? w : addWitness(w, "CALENDAR", B11_BEFORE_AGENTS.CALENDAR, B11_BEFORE_CALENDAR, B11_BEFORE_AGENTS); }
/** Pure: a set stored before the strategy agents' witness, with it at its prior. */
export function withStrategyAgentsWeight(w) { return addWitness(w, "STRATEGY_AGENTS", WITNESS_PRIORS.STRATEGY_AGENTS, B11_BEFORE_AGENTS, WITNESS_PRIORS); }
/** Pure: a stored set with every witness added since it was stored. */
export const withCurrentWitnesses = (w) => sw2Weights(withStrategyAgentsWeight(withCalendarWeight(w)));

/**
 * Item 7 (owner "setuju dibangun", relayed 2026-12-03): the owner's pin of the active witness set. The stored state's
 * source is { owner: true, pinned_at } while the owner's set is active: the engine uses it (source "owner") and the
 * replay draws the arms around it.
 * 2026-12-04 (owner: "Weight quorum terbukti worse, tapi maaih tunggu 7 hari, cabut aturan 7hari ini karena kita punya
 * preview"): the owner's pin and resume no longer start the cooldown. ACTIVATION_COOLDOWN_DAYS still keeps two automatic
 * changes (an activation or a rollback) 7 days apart.
 * 2026-12-04 (owner: "auto tuner juga harus tetap jalan dengan konfig yang baru, dan setiap perubahan auto tuning juga
 * harus override yang active sehingga nilai yang active adalah nilai yang riil."): the pin no longer pauses the tuner; the
 * owner's set is its seed. Each hourly sweep runs as for any active set: the reverse shadow may roll it back to the set
 * before the pin, and an arm better on discovery and holdout (Holm, never a rolled-back set) replaces it (source
 * auto_tuned, { owner_seed } kept as information only). The active set in D1 is always what the engine uses. The resume
 * is a no-op confirmation: there is nothing to resume.
 */
export const isOwnerPinned = (state) => state?.stored === true && state?.source?.owner === true;
/** The witnesses the owner cannot move: SESSION (context only, it never counts) stays at its B-11 weight. */
export const WITNESS_FIXED = Object.freeze({});

/** Pure: why an owner's set may not be pinned (empty when it may): the tuner's checks and SESSION at 0.02. */
export function ownerWeightsProblems(w) {
  const out = witnessWeightsProblems(w);
  if (out.includes("not_an_object")) return out;
  for (const [k, v] of Object.entries(WITNESS_FIXED)) if (isNum(w[k]) && Math.abs(w[k] - v) > 1e-9) out.push(`fixed:${k}`);
  return out;
}

/** Pure: the owner's set as stored (each weight to 4 decimals, the witnesses in B-11 order); null when not an object. */
export function ownerWeightsOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  // A set written with the keys before SW2 (MACRO, CALENDAR) folds into today's (sw2Weights).
  const input = sw2Weights(raw);
  const out = {};
  for (const k of WITNESS_KEYS) if (k in input) out[k] = isNum(input[k]) ? r4(input[k]) : input[k];
  for (const k of Object.keys(input)) if (!(k in out)) out[k] = input[k];
  return out;
}

/** The stored state, or the B-11 default. Never throws. */
export async function witnessTuningState(env, { now = Date.now(), useCache = true } = {}) {
  const fallback = { weights: { ...EXTENDED_WITNESS_WEIGHTS }, id: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS), previous: null, source: null, activated_at: null, history: [], stored: false };
  if (!env?.DB) return fallback;
  if (useCache && stateCache && now - stateCache.at < STATE_CACHE_MS) return stateCache.value;
  let value = fallback;
  try {
    await ensureSchema(env.DB);
    const row = await env.DB.prepare("SELECT active_json, previous_json, source_json, activated_at, history_json FROM witness_weighting_state WHERE id = 'engine'").first();
    const weights = row ? withCurrentWitnesses(parse(row.active_json)) : null;
    if (weights && !witnessWeightsProblems(weights).length) {
      const previous = row.previous_json ? withCurrentWitnesses(parse(row.previous_json)) : null;
      value = { weights, id: witnessWeightsId(weights), previous: previous && !witnessWeightsProblems(previous).length ? previous : null, source: parse(row.source_json), activated_at: row.activated_at, history: parse(row.history_json) || [], stored: true };
    }
  } catch { value = fallback; }
  if (useCache) stateCache = { at: now, value };
  return value;
}

/**
 * The witness weights the engine uses now. Without GLOBAL_DECISION_WEIGHTED the base set of seven; with
 * WITNESS_TUNING_MODE "default" the B-11 set; else the owner's pinned set (source "owner"), the activated set
 * (source "auto_tuned") or B-11 ("default").
 */
export async function activeWitnessTuning(env, { now = Date.now() } = {}) {
  if (!decisionWeightedEnabled(env)) return { weights: { ...WITNESS_WEIGHTS }, id: witnessWeightsId(WITNESS_WEIGHTS), source: "base", activated_at: null };
  if (tuningFrozen(env)) return { weights: { ...EXTENDED_WITNESS_WEIGHTS }, id: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS), source: "default", frozen: true, activated_at: null };
  const s = await witnessTuningState(env, { now });
  if (isOwnerPinned(s)) return { weights: { ...s.weights }, id: s.id, source: "owner", activated_at: s.activated_at, pinned_at: s.source.pinned_at ?? s.activated_at };
  const tuned = s.stored && s.id !== witnessWeightsId(EXTENDED_WITNESS_WEIGHTS);
  return { weights: { ...s.weights }, id: s.id, source: tuned ? "auto_tuned" : "default", activated_at: tuned ? s.activated_at : null };
}

async function writeState(env, { weights, previous, source, event, now }) {
  await ensureSchema(env.DB);
  const at = new Date(now).toISOString();
  const prev = await witnessTuningState(env, { now, useCache: false });
  const history = [...(prev.history || []), { ...event, at, id: witnessWeightsId(weights) }].slice(-HISTORY_MAX);
  await env.DB.prepare(
    "INSERT INTO witness_weighting_state (id, active_json, previous_json, source_json, activated_at, history_json, updated_at) VALUES ('engine', ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET active_json = excluded.active_json, previous_json = excluded.previous_json, source_json = excluded.source_json, activated_at = excluded.activated_at, history_json = excluded.history_json, updated_at = excluded.updated_at"
  ).bind(JSON.stringify(weights), previous ? JSON.stringify(previous) : null, source ? JSON.stringify(source) : null, at, JSON.stringify(history), at).run();
  stateCache = null;
}

/** Pure: whether the reverse shadow says to roll back (the previous set significantly better). */
export function witnessRollbackDecision(state, replay) {
  const r = replay?.reverse;
  if (!state?.previous || !r) return { rollback: false, reason: "nothing to compare with" };
  if (r.rooms < ROLLBACK_MIN_ROOMS) return { rollback: false, reason: `${r.rooms} of ${ROLLBACK_MIN_ROOMS} decisions on the active weights` };
  if (r.previous_better > r.active_better && r.p_value !== null && r.p_value < ROLLBACK_SIGNIFICANCE) return { rollback: true, reason: `the previous weights were right ${r.previous_better} times where the active ones were wrong, against ${r.active_better} (p ${r.p_value})` };
  return { rollback: false, reason: "the active weights hold" };
}

/** The tuner's own changes: the cooldown runs from the last of these only (never from the owner's pin or resume). */
const AUTO_CHANGE_KINDS = new Set(["activated", "rolled_back"]);
/** Every change the history shows (the page's "last change"). */
const CHANGE_KINDS = new Set([...AUTO_CHANGE_KINDS, "owner_pinned", "owner_resumed"]);
/** Pure: the end of the cooldown after the tuner's last own change, as an ISO time; null when none runs at `now`. */
export function autoCooldownUntil(state, now = Date.now()) {
  const last = (state?.history || []).filter((h) => AUTO_CHANGE_KINDS.has(h.kind)).at(-1);
  const until = last ? Date.parse(last.at) + ACTIVATION_COOLDOWN_DAYS * DAY_MS : NaN;
  return Number.isFinite(until) && until > now ? new Date(until).toISOString() : null;
}

/** Pure: the automatic choice: the arm better on discovery and holdout with the lowest Holm p, then the larger gain. */
export function witnessAutoDecision(state, replay, { now = Date.now() } = {}) {
  // The cooldown counts the tuner's own changes only (2026-12-04): the owner's pin and resume, previewed before they
  // were confirmed, start none.
  if (autoCooldownUntil(state, now)) return { action: "none", reason: `the tuner's last automatic change was less than ${ACTIVATION_COOLDOWN_DAYS} days ago` };
  // Ids from before a witness was added (CALENDAR 2026-11-12, STRATEGY_AGENTS 2026-11-13) never match a
  // candidate of today; production had no stored state or history when either came (D1
  // witness_weighting_state empty on both days).
  const rejected = new Set((state?.history || []).filter((h) => h.kind === "rolled_back").map((h) => h.from));
  const gain = (c) => (c.discovery?.accuracy ?? 0) - (c.discovery?.control_accuracy ?? 0);
  const better = (replay?.candidates || [])
    .filter((c) => String(c.verdict).startsWith("better_than_active") && !witnessWeightsProblems(c.weights).length && !rejected.has(c.id) && c.id !== state?.id)
    .sort((a, b) => (a.discovery?.p_holm ?? 1) - (b.discovery?.p_holm ?? 1) || gain(b) - gain(a));
  if (!better.length) return { action: "none", reason: "no candidate is better than the active weights on discovery and holdout" };
  const c = better[0];
  return { action: "activate", weights: c.weights, id: c.id, reason: c.change, evidence: { p_holm: c.discovery?.p_holm ?? null, accuracy: c.discovery?.accuracy ?? null, control_accuracy: c.discovery?.control_accuracy ?? null, holdout_accuracy: c.holdout?.accuracy ?? null } };
}

/** Sweep step: rolls back or activates a weight set automatically. Never throws. */
export async function applyWitnessTuning(env, { replay, now = Date.now() } = {}) {
  if (!env?.DB) return { status: "unavailable" };
  if (!decisionWeightedEnabled(env)) return { status: "frozen", reason: "GLOBAL_DECISION_WEIGHTED is off" };
  if (tuningFrozen(env)) return { status: "frozen", reason: "WITNESS_TUNING_MODE default" };
  try {
    const state = await witnessTuningState(env, { now, useCache: false });
    // The owner's set is the tuner's seed (2026-12-04): the sweep runs as for any active set, and a change it makes
    // replaces the owner's set (the decisions record "auto_tuned" from then on); who seeded it stays as information.
    const ownerSeed = isOwnerPinned(state) ? { id: state.id, pinned_at: state.source.pinned_at ?? state.activated_at } : null;
    const seeded = ownerSeed ? { owner_seed: ownerSeed } : {};
    const back = witnessRollbackDecision(state, replay);
    if (back.rollback) {
      await writeState(env, { weights: state.previous, previous: null, source: { rolled_back_from: state.id, ...seeded }, event: { kind: "rolled_back", from: state.id, reason: back.reason }, now });
      return { status: "rolled_back", from: state.id, to: witnessWeightsId(state.previous), reason: back.reason, weights: state.previous, ...(ownerSeed ? { replaced_owner: ownerSeed } : {}) };
    }
    const d = witnessAutoDecision(state, replay, { now });
    if (d.action === "activate") {
      await writeState(env, { weights: d.weights, previous: state.weights, source: { auto: true, evidence: d.evidence, ...seeded }, event: { kind: "activated", from: state.id, reason: d.reason, evidence: d.evidence }, now });
      return { status: "activated", id: d.id, from: state.id, reason: d.reason, evidence: d.evidence, weights: d.weights, ...(ownerSeed ? { replaced_owner: ownerSeed } : {}) };
    }
    return { status: "unchanged", reason: d.reason };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 200) };
  }
}

/** Pure: the owner's Telegram line for an automatic change, or null (plain words, no price). */
export function witnessTuningMessage(result) {
  if (!result || !["activated", "rolled_back"].includes(result.status)) return null;
  if (result.status === "activated") {
    const e = result.evidence || {};
    const p = (x) => (isNum(x) ? Math.round(x * 100) + "%" : "?");
    const owner = result.replaced_owner ? ` They replace the owner's set ${result.replaced_owner.id} (pinned ${result.replaced_owner.pinned_at}).` : "";
    return `Auto-tuning (Decision Engine witnesses): new weights active. Change: ${result.reason}. Replay: right in ${p(e.accuracy)} of decided calls against ${p(e.control_accuracy)} before (holdout ${p(e.holdout_accuracy)}).${owner} They roll back by themselves if they do worse.`;
  }
  const owner = result.replaced_owner ? ` This replaces the owner's set ${result.replaced_owner.id} (pinned ${result.replaced_owner.pinned_at}) with the set before the pin.` : "";
  return `Auto-tuning (Decision Engine witnesses): the weights were rolled back to the previous set. Reason: ${result.reason}.${owner}`;
}

// ---------------------------------------------------------------- the owner's pin (item 7)

/** The bounds an owner's set is checked against (the page shows them). */
// SW2: a composite card's part keys have their own floor (part_min); each card's parts together keep min to max (groups).
export const OWNER_WITNESS_BOUNDS = Object.freeze({ keys: WITNESS_KEYS, min: WITNESS_MIN, max: WITNESS_MAX, sum: 1, sum_tolerance: 0.001, decimals: 4, fixed: WITNESS_FIXED, outside: [...OUTSIDE_TUNER], part_min: PART_MIN_WEIGHT, groups: COMPOSITE_GROUPS });

async function omegaEvent(db, now, actor, action, detail) {
  try { await db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)").bind(now, actor, action, JSON.stringify(detail)).run(); } catch { /* best effort */ }
}
async function tell(send, line) {
  if (typeof send !== "function") return;
  try { await send(line); } catch { /* best effort */ }
}
/** The refusals every owner write shares: the owner, the store, and a tuner that is running (weighted, not frozen). */
function ownerGate(env, actor_sub) {
  if (ownerCheck(env, actor_sub) !== "owner") return { ok: false, error: "owner_only", http_status: 403 };
  if (!env?.DB) return { ok: false, error: "unavailable" };
  if (!decisionWeightedEnabled(env)) return { ok: false, error: "decision_unweighted", detail: "GLOBAL_DECISION_WEIGHTED is off: the engine uses the base set", http_status: 409 };
  if (tuningFrozen(env)) return { ok: false, error: "tuning_frozen", detail: "WITNESS_TUNING_MODE default: the B-11 set is frozen", http_status: 409 };
  return null;
}
const sourceWord = (state) => (isOwnerPinned(state) ? "owner" : state.stored && state.id !== witnessWeightsId(EXTENDED_WITNESS_WEIGHTS) ? "auto_tuned" : "default");

/** What the tuner does with the owner's set (2026-12-04): it keeps running from it. */
export const OWNER_SEED_WORD = "the tuner keeps running from this set: an hourly sweep replaces it only with a set better on discovery and holdout (Holm), and the reverse shadow may roll it back to the set before the pin";
/** The Telegram line of the owner's pin (plain words, no price). */
export function ownerWitnessLine({ id, change, cooldownUntil = null }) {
  const wait = cooldownUntil ? ` The tuner's next automatic activation no earlier than ${cooldownUntil} (${ACTIVATION_COOLDOWN_DAYS} days after its own last change); a reverse-shadow rollback may still come earlier.` : "";
  return `XAUUSD SYSTEM · Decision Engine witness weights set by the owner (${id}): ${change}. Active now; ${OWNER_SEED_WORD}.${wait}`;
}

/**
 * The owner's pin: { weights } previews (no write); { weights, confirm: true, from } pins, refused as "stale" when the
 * active set is no longer `from` (its id). The owner is checked here again; sessions never call this.
 */
export async function setOwnerWitnessWeights(env, { weights, confirm = false, from = null, actor_sub = null, now = Date.now(), send = null } = {}) {
  const refused = ownerGate(env, actor_sub);
  if (refused) return refused;
  const to = ownerWeightsOf(weights);
  const problems = ownerWeightsProblems(to);
  if (problems.length) return { ok: false, error: "invalid_weights", problems, bounds: OWNER_WITNESS_BOUNDS, http_status: 400 };
  try {
    const state = await witnessTuningState(env, { now, useCache: false });
    const pinned = isOwnerPinned(state);
    const toId = witnessWeightsId(to);
    const sum = r4(WITNESS_KEYS.reduce((s, k) => s + to[k], 0));
    const preview = {
      from: state.id, from_weights: state.weights, from_source: sourceWord(state),
      to: toId, weights: to, sum, change: weightsChange(to, state.weights), change_from_default: weightsChange(to),
      tuner: OWNER_SEED_WORD, cooldown_until: autoCooldownUntil(state, now), bounds: OWNER_WITNESS_BOUNDS
    };
    if (pinned && toId === state.id) return { ok: true, changed: false, preview };
    if (confirm !== true) return { ok: true, confirm_required: true, preview };
    if (typeof from !== "string" || from !== state.id) return { ok: false, error: "stale", preview, http_status: 409 };
    const at = new Date(now).toISOString();
    // The set before the first pin stays `previous` across re-pins: it is the tuner's own, shown as auto_before_pin.
    await writeState(env, { weights: to, previous: pinned ? state.previous : state.weights, source: { owner: true, pinned_at: pinned ? (state.source.pinned_at ?? at) : at }, event: { kind: "owner_pinned", from: state.id, reason: preview.change }, now });
    replayCache = null;
    await omegaEvent(env.DB, now, "owner", "witness_weights_pinned", { from_id: state.id, to_id: toId, from: state.weights, to, change: preview.change });
    await tell(send, ownerWitnessLine({ id: toId, change: preview.change, cooldownUntil: preview.cooldown_until }));
    return { ok: true, changed: true, active: { id: toId, weights: to, source: "owner", pinned_at: at }, preview };
  } catch (e) {
    return { ok: false, error: "unavailable", detail: String(e?.message ?? e).slice(0, 160) };
  }
}

/**
 * The owner's resume, kept for compatibility (2026-12-04): the pin no longer pauses the tuner, so there is nothing to
 * resume. Any call (preview or confirm) answers that the tuner is already running; nothing is written, no Omega event,
 * no Telegram line. The owner is checked as for every owner route.
 */
export async function resumeWitnessTuning(env, { actor_sub = null } = {}) {
  const refused = ownerGate(env, actor_sub);
  if (refused) return refused;
  return { ok: true, changed: false, tuner: "running", detail: "the tuner is already running: the owner's pin no longer pauses it (2026-12-04), so there is nothing to resume" };
}

/** Pure: how often the replay, with the weights each decision was made with, matches the recorded quorum check. */
export function replayFidelity(decisions) {
  let checked = 0, matched = 0;
  for (const d of decisions) {
    if (!d.recorded_weights || !d.recorded_quorum) continue;
    const r = replayDecision(d, d.recorded_weights);
    if (!r) continue;
    for (const side of ["long", "short"]) {
      if (typeof d.recorded_quorum[side] !== "boolean") continue;
      checked += 1; if (r.quorum[side] === d.recorded_quorum[side]) matched += 1;
    }
  }
  return { checks: checked, matched, share: checked ? r3(matched / checked) : null };
}

/**
 * Pure: the impact of `proposed` against `active` over the stored decisions: the quorum checks that flip per trading
 * mode and side, the stance transitions, and the paired comparison the tuner would make (scored by `outcome`).
 */
export function witnessImpact({ decisions, outcome, active, proposed }) {
  const flips = {}, transitions = {};
  let replayed = 0, differing = 0;
  const pairs = [];
  for (const d of decisions) {
    const a = replayDecision(d, active), b = replayDecision(d, proposed);
    if (!a || !b) continue;
    replayed += 1;
    const mode = modeThresholds(d.mode).mode;
    const m = (flips[mode] ??= { decisions: 0, long: { now_pass: 0, now_fail: 0 }, short: { now_pass: 0, now_fail: 0 } });
    m.decisions += 1;
    for (const side of ["long", "short"]) if (a.quorum[side] !== b.quorum[side]) m[side][b.quorum[side] ? "now_pass" : "now_fail"] += 1;
    if (a.stance !== b.stance) { differing += 1; const k = `${a.stance}->${b.stance}`; transitions[k] = (transitions[k] ?? 0) + 1; }
    const ra = outcome(d.key, d.close_ms, a.stance), rb = outcome(d.key, d.close_ms, b.stance);
    if (ra && rb) pairs.push([{ stance: b.stance, result: rb }, { stance: a.stance, result: ra }]);
  }
  const t = pairedTally(pairs);
  const entries = (i) => pairs.filter((p) => p[i].stance !== "WAIT").length;
  return {
    replayed, quorum_flips: flips, stance: { differing, transitions },
    tuner: {
      scored: t.bars, proposed_better: t.candidate_better, active_better: t.control_better, p_value: t.p_value,
      proposed_accuracy: t.accuracy, active_accuracy: t.control_accuracy, proposed_entries: entries(0), active_entries: entries(1),
      minimum_sample: SHADOW_MIN_SAMPLE, meets_minimum_sample: t.bars >= SHADOW_MIN_SAMPLE, significance: SHADOW_SIGNIFICANCE,
      significant: t.p_value !== null && t.p_value < SHADOW_SIGNIFICANCE && t.candidate_better > t.control_better,
      arms_around_proposed: neighbourWeights(proposed).length
    }
  };
}

/**
 * Read only: the impact preview of an owner's set (POST /omega/api/witness-weights/replay). Loads the stored decisions
 * and the 15m bars as the tuner does, never writes. The owner is checked here again.
 */
export async function witnessWeightsImpact(env, { weights, days = WITNESS_REPLAY_DAYS, actor_sub = null, now = Date.now() } = {}) {
  if (ownerCheck(env, actor_sub) !== "owner") return { ok: false, error: "owner_only", http_status: 403 };
  const proposed = ownerWeightsOf(weights);
  const problems = ownerWeightsProblems(proposed);
  if (problems.length) return { ok: false, error: "invalid_weights", problems, bounds: OWNER_WITNESS_BOUNDS, http_status: 400 };
  const span = Math.min(WITNESS_REPLAY_DAYS, Math.max(1, Math.round(Number(days)) || WITNESS_REPLAY_DAYS));
  try {
    const active = await activeWitnessTuning(env, { now });
    const { decisions, outcome } = await loadReplayInputs(env, { days: span, now });
    return {
      ok: true, window_days: span, scoring: SCORING_VERSION, decisions: decisions.length,
      active: { id: active.id, source: active.source }, proposed: { id: witnessWeightsId(proposed), weights: proposed, change: weightsChange(proposed, active.weights) },
      ...witnessImpact({ decisions, outcome, active: active.weights, proposed }),
      replay_fidelity: replayFidelity(decisions),
      caveats: [
        "Only the quorum check is recomputed; every other guardrail keeps its recorded result.",
        "The council's own choice and confidence cannot be replayed: this measures what the weights let through.",
        "POSITIONING and MSS stay at their recorded weights (outside the tuner).",
        `Stances are scored on the closed 15m bars (${SCORING_VERSION}); not trade results in R.`
      ]
    };
  } catch (e) {
    return { ok: false, error: "unavailable", detail: String(e?.message ?? e).slice(0, 160) };
  }
}

// ---------------------------------------------------------------- loading and the report

const truthy = (v) => v === true || v === 1 || v === "1" || v === "true";

/** Pure: a decision from its projected row (see loadDecisions). */
export function decisionFromRow(row) {
  const close = keyCloseMs(row.decision_key);
  if (!Number.isFinite(close)) return null;
  const witnesses = (parse(row.w) || []).map(([key, available, stale, lean, at, weight]) => ({ key, available: truthy(available), stale: truthy(stale), lean: isNum(lean) ? lean : null, at: at ?? null, ...(OUTSIDE_TUNER.has(key) && isNum(weight) ? { weight } : {}) }));
  const checks = (s) => (parse(s) || []).map(([id, pass]) => ({ id, pass: truthy(pass) }));
  const long = checks(row.gl), short = checks(row.gs);
  const quorumOfSide = (list) => { const q = list.find((c) => c.id === "quorum"); return q ? q.pass : null; };
  const recorded = parse(row.weights);
  return {
    key: row.decision_key, close_ms: close, mode: row.mode ?? null,
    decided_ms: Number.isFinite(Date.parse(row.decided_at)) ? Date.parse(row.decided_at) : close,
    witnesses, checks: { long, short },
    recorded_weights: recorded && typeof recorded === "object" && !Array.isArray(recorded) ? recorded : null,
    recorded_quorum: { long: quorumOfSide(long), short: quorumOfSide(short) }
  };
}

/** The stored decisions since `sinceIso`, projected in D1 to what the replay reads (no summaries). */
export async function loadDecisions(db, sinceIso) {
  await ensureDecisionSchema(db);
  const checks = (side) => `(SELECT json_group_array(json_array(json_extract(c.value, '$.id'), json_extract(c.value, '$.pass'))) FROM json_each(d.decision_json, '$.guardrails.${side}.checks') c)`;
  const sql = "SELECT d.decision_key, d.bar_close, json_extract(d.decision_json, '$.trading_mode') AS mode, json_extract(d.decision_json, '$.decided_at') AS decided_at, json_extract(d.decision_json, '$.weights') AS weights, " +
    "(SELECT json_group_array(json_array(json_extract(w.value, '$.key'), json_extract(w.value, '$.available'), json_extract(w.value, '$.stale'), json_extract(w.value, '$.lean'), json_extract(w.value, '$.at'), json_extract(w.value, '$.weight'))) FROM json_each(d.decision_json, '$.witnesses') w) AS w, " +
    `${checks("long")} AS gl, ${checks("short")} AS gs FROM engine_decisions d WHERE d.bar_close >= ? ORDER BY d.bar_close`;
  const rows = (await db.prepare(sql).bind(sinceIso).all()).results || [];
  return rows.map(decisionFromRow).filter(Boolean).sort((a, b) => a.close_ms - b.close_ms);
}

let replayCache = null;
const READ_CACHE_MS = 5 * 60_000;

/**
 * Pure: the owner's pin as the page shows it: whether the owner's set is active, the tuner's state, the cooldown and the
 * bounds. `pinned` is false once the tuner has replaced the owner's set; `owner_seed` then says which set of the owner's
 * it replaced (information only).
 */
export function ownerPinView(env, active, state, now = Date.now()) {
  const pinned = active?.source === "owner";
  const seed = !pinned && active?.source === "auto_tuned" && state?.source?.owner_seed?.id ? state.source.owner_seed : null;
  const last = (state?.history || []).filter((h) => CHANGE_KINDS.has(h.kind)).at(-1) ?? null;
  const cooldownUntil = autoCooldownUntil(state, now);
  const tuner = active?.source === "base" ? "off" : active?.frozen ? "frozen" : pinned ? "owner_pinned" : "auto";
  return {
    pinned, tuner, can_pin: tuner === "auto" || tuner === "owner_pinned",
    pinned_at: pinned ? (active.pinned_at ?? null) : null,
    auto_before_pin: pinned && state?.previous ? { id: witnessWeightsId(state.previous), weights: state.previous } : null,
    last_change: last ? { kind: last.kind, at: last.at, id: last.id ?? null } : null,
    cooldown_until: cooldownUntil,
    owner_seed: seed ? { id: seed.id, pinned_at: seed.pinned_at ?? null, replaced_at: state.activated_at ?? null } : null,
    bounds: OWNER_WITNESS_BOUNDS
  };
}

/** The stored decisions of the window and the scorer of a stance on the closed 15m bars (memoised). Never throws. */
async function loadReplayInputs(env, { days, now }) {
  let bars = [];
  try {
    const record = JSON.parse((await env.SIGNAL_CACHE?.get?.(SERIES_KEY)) || "null");
    bars = (Array.isArray(record?.candles) ? record.candles : []).filter((c) => [c.open, c.high, c.low, c.close].every(Number.isFinite) && c.close_time).sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
  } catch { bars = []; }
  const windowStart = now - days * DAY_MS;
  let decisions = [];
  try { decisions = env?.DB ? await loadDecisions(env.DB, new Date(windowStart).toISOString()) : []; } catch { decisions = []; }
  const memo = new Map();
  const outcome = (key, closeMs, stance) => {
    const k = `${key}|${stance}`;
    if (memo.has(k)) return memo.get(k);
    const s = bars.length ? scoreStance({ stance, bars, closeMs }) : { result: "no_data" };
    const v = SCORED.has(s.result) ? s.result : null;
    memo.set(k, v);
    return v;
  };
  return { decisions, outcome };
}

/** Loads the decisions, the 15m bars and the state, and replays the arms (cached 5 minutes). */
export async function readWitnessTuning(env, { days = WITNESS_REPLAY_DAYS, now = Date.now(), useCache = true } = {}) {
  if (useCache && replayCache && now - replayCache.at < READ_CACHE_MS) return replayCache.value;
  const active = await activeWitnessTuning(env, { now });
  const state = await witnessTuningState(env, { now });
  const { decisions, outcome } = await loadReplayInputs(env, { days, now });
  // The arms are drawn around the active set; the reverse shadow compares it with the set before it, the owner's set
  // as any other (2026-12-04: the pin no longer pauses the tuner).
  const shadow = active.source === "auto_tuned" || active.source === "owner";
  const comparison = compareWitnessWeights({ decisions, outcome, active: active.weights, previous: shadow ? state.previous : null, activatedAt: shadow ? state.activated_at : null, now });
  const owner = active.source === "owner";
  const value = {
    window_days: days, scoring: SCORING_VERSION, mode: active.frozen ? "default" : active.source === "base" ? "off" : owner ? "owner_pinned" : "auto",
    active: { id: active.id, weights: active.weights, source: active.source, activated_at: active.activated_at, change: weightsChange(active.weights), ...(owner ? { pinned_at: active.pinned_at } : {}) },
    // The B-11 starting set every tuned set is drawn against (owner 2026-11-13: the page no longer copies it).
    default_weights: { ...EXTENDED_WITNESS_WEIGHTS },
    ...comparison,
    history: (state.history || []).slice(-10),
    // Item 7: the owner's pin (additive; the page's pin panel reads it).
    owner_pin: ownerPinView(env, active, state, now)
  };
  if (useCache) replayCache = { at: now, value };
  return value;
}

/** Pure: the report for Aether's audit (weights, counts, accuracies, p-values; no price, level or size). */
export function witnessTuningReport(replay, { now = Date.now() } = {}) {
  const stat = (t) => (t ? { bars: t.bars, candidate_better: t.candidate_better, control_better: t.control_better, p_value: t.p_value, ...(t.p_holm !== undefined ? { p_holm: t.p_holm } : {}), accuracy: t.accuracy, control_accuracy: t.control_accuracy, ...(t.complete !== undefined ? { complete: t.complete, required_bars: t.required_bars } : {}) } : null);
  return {
    version: WITNESS_REPORT_VERSION, equation: replay?.version ?? WITNESS_TUNING_VERSION, generated_at: new Date(now).toISOString(),
    mode: replay?.mode ?? "auto", timeframe: WITNESS_TIMEFRAME, window_days: replay?.window_days ?? null, rooms: replay?.rooms ?? 0,
    active: replay?.active ? { id: replay.active.id, params: replay.active.weights, source: replay.active.source, activated_at: replay.active.activated_at ?? null, change: replay.active.change } : null,
    control: replay?.control ? { scored_rooms: replay.control.scored_rooms, accuracy: replay.control.accuracy, entries_taken: replay.control.entries_taken } : null,
    replay_fidelity: replay?.replay_fidelity ?? null,
    agents: [],
    holm: replay?.holm ?? null,
    candidates: (replay?.candidates || []).map((c) => ({ id: c.id, changed: c.changed, change: c.change, params: c.weights, verdict: c.verdict, same_rooms: c.same_decisions, differing_decisions: c.differing_decisions, discovery: stat(c.discovery), holdout: stat(c.holdout) })),
    reverse: replay?.reverse ?? null,
    history: (replay?.history || []).slice(-10)
  };
}
