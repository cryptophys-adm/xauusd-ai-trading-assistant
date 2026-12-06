// AG1: the strategy agents' status, managed by a policy Aether tunes (owner 2026-12-06: "tidak ada lagi agent shadow,
// target sebelum 20 dec semua tidak ada shadow, kecuali aether tuning"; on negative evidence "biarkan dinamis
// selanjutnya dikelola aether"). Every agent of AGENT_IDS sits in one pool. Its status is live or suspended (or off by
// the owner's own switches), never "shadow" by static config. The lens-policy pattern (src/lens-policy.mjs): the knobs
// start at an anchor, Aether's values are read back from the hourly pack pull (src/omega-policy.mjs) and clamped to
// bounds Aether cannot cross. No price anywhere in this module.
//
// The rules (pure, policyStep):
// - zone_pullback is always live: the default agent, load-bearing (PR-RFC1 §A: without it the portfolio lost 10.7R).
// - STRATEGY_AGENTS_OFF and STRATEGY_AGENTS_MODE "off" (the owner's config) still turn an agent off at once.
// - The owner's pins, STRATEGY_AGENTS_LIVE (FS1 "Live strategy agents"): always live, never moved by the policy. Only the
//   breaker suspends a pin, on its whole record (negative over at least AGENT_BREAKER.min_setups = 30 setups), exactly as
//   today, and lets it back when its record is no longer negative.
// - Every other agent is the policy's:
//   suspend: the breaker on its current live spell (negative over at least 30 setups opened since it went live), so an
//     agent let back is judged on what it did since, never re-suspended at once by its old record;
//   return: at least `return_window` resolved setups opened since it was suspended, and the last `return_window` of them
//     at 0R or better on average.
// - Hard bounds Aether cannot cross: no return on fewer than MIN_SETUPS_FLOOR fresh setups; at most
//   MAX_MOVES_CEILING returns per rolling week (the breaker's suspensions count towards it but are never held: the
//   breaker is the safeguard).
// - A suspended agent is still recorded and measured (its plans in every decision's strategy_plans, its setups in
//   plan_setups), never voted or chosen; it reads "suspended (Aether)" with the reason.
// AGENT_POLICY_MODE: "record" (the code default and wrangler's): the step computes and stores the policy's statuses
// beside today's, nothing else changes; "on": agentStatuses reads the policy (src/strategy-agents.mjs); "off": nothing.
import { AGENT_IDS, AGENT_BREAKER, DEFAULT_AGENT, STRATEGY_AGENTS, agentPolicyMode, configuredLiveAgents, offAgents, strategyAgentsMode } from "./strategy-agents.mjs";

export { agentPolicyMode };
export const AGENT_POLICY_VERSION = "cryptophys.agent-policy.v1";
export const AGENT_POLICY_KEY = "agent-policy:state:v1";
export const AGENT_POLICY_KNOBS_KEY = "agent-policy:knobs:v1";
/** Fresh data for the agents that were shadow by static config starts here (the AG1 study's window, 2026-12-02). */
export const AGENT_POLICY_EPOCH_MS = Date.parse("2026-12-02T00:00:00.000Z");
const WEEK_MS = 7 * 86_400_000;
const HISTORY_MS = 30 * 86_400_000;
const MAX_HISTORY = 60;

/** The bounds Aether cannot cross (owner 2026-12-06). */
export const AGENT_POLICY_BOUNDS = Object.freeze({
  /** No move on fewer resolved setups than this (a return needs at least max(return_window, this)). */
  min_setups_floor: 15,
  /** At most this many returns to live per rolling 7 days, whatever Aether sets. */
  max_moves_per_week_ceiling: 6,
  /** The breaker's evidence (AGENT_BREAKER.min_setups): suspensions are never held by the weekly bound. */
  breaker_min_setups: AGENT_BREAKER.min_setups
});

/**
 * The knobs Aether tunes, each clamped to its bound. return_window: the AG1 study (scripts/studies/ag1) found the rolling
 * mean over 10 setups swinging by ±0.5R between neighbouring windows; 20 halves that noise (about ±0.25R at a per-setup
 * spread near 1.1R) and stays reachable in about a week for an agent that plans most days.
 */
export const AGENT_POLICY_KNOBS = Object.freeze({
  "agent_policy.return_window": Object.freeze({ unit: "resolved setups opened since the suspension, the last of which must average 0R or better", start: 20, bound: Object.freeze({ min: 15, max: 40 }) }),
  "agent_policy.max_moves_per_week": Object.freeze({ unit: "returns to live per rolling 7 days (suspensions by the breaker are never held)", start: 3, bound: Object.freeze({ min: 1, max: AGENT_POLICY_BOUNDS.max_moves_per_week_ceiling }) })
});

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r3 = (x) => (finite(x) ? Math.round(x * 1000) / 1000 : null);
const iso = (ms) => new Date(ms).toISOString();
const label = (id) => STRATEGY_AGENTS.find((a) => a.id === id)?.label ?? id;

/** Pure: Aether's values for the policy knobs (flat fact names), each clamped to its bound; null when none is set. */
export function agentPolicyKnobsFromPack(pack) {
  const v = pack?.values && typeof pack.values === "object" ? pack.values : pack?.facts && typeof pack.facts === "object" ? pack.facts : null;
  if (!v) return null;
  const out = {};
  for (const [name, k] of Object.entries(AGENT_POLICY_KNOBS)) {
    const x = Number(v[name]);
    if (v[name] != null && Number.isFinite(x)) out[name] = Math.round(clamp(x, k.bound.min, k.bound.max));
  }
  return Object.keys(out).length ? { values: out, doctrine_sha: typeof pack.doctrine_sha === "string" ? pack.doctrine_sha : null } : null;
}

/** Pure: the knobs in force: Aether's stored values clamped again (a stored value never crosses a bound), else the anchors. */
export function agentPolicyKnobs(stored = null) {
  const v = stored?.values ?? {};
  const pick = (name) => { const k = AGENT_POLICY_KNOBS[name], x = Number(v[name]); return v[name] != null && Number.isFinite(x) ? Math.round(clamp(x, k.bound.min, k.bound.max)) : k.start; };
  const returnWindow = Math.max(pick("agent_policy.return_window"), AGENT_POLICY_BOUNDS.min_setups_floor);
  const maxMoves = Math.min(pick("agent_policy.max_moves_per_week"), AGENT_POLICY_BOUNDS.max_moves_per_week_ceiling);
  return { return_window: returnWindow, max_moves_per_week: maxMoves, source: Object.keys(v).length ? "aether" : "anchor", doctrine_sha: stored?.doctrine_sha ?? null };
}

/** Stores Aether's policy knobs (from the hourly pack pull). Returns the stored record or null. */
export async function storeAgentPolicyKnobs(env, pack, { now = Date.now() } = {}) {
  const k = agentPolicyKnobsFromPack(pack);
  if (!k || !env?.SIGNAL_CACHE?.put) return null;
  const rec = { ...k, pulled_at: iso(now) };
  await env.SIGNAL_CACHE.put(AGENT_POLICY_KNOBS_KEY, JSON.stringify(rec));
  return rec;
}

/** The live setups the policy reads (the plan learner's control arm): agent, opened, resolved and R. No price. */
export const AGENT_POLICY_SETUPS_SQL = "SELECT agent, opened_at, resolved_at, json_extract(results_json, '$.\"e0@s1\".r') AS r FROM plan_setups WHERE source = 'live' AND status = 'resolved' AND results_json IS NOT NULL";

/** Pure: D1 rows as the policy's series: [{ agent, opened_ms, resolved_ms, r }], resolved order. */
export function policySeries(rows = []) {
  return (Array.isArray(rows) ? rows : []).map((x) => ({ agent: x.agent, opened_ms: Date.parse(x.opened_at), resolved_ms: Date.parse(x.resolved_at), r: Number(x.r) }))
    .filter((x) => AGENT_IDS.includes(x.agent) && finite(x.opened_ms) && finite(x.resolved_ms) && finite(x.r)).sort((a, b) => a.resolved_ms - b.resolved_ms);
}

const statsOf = (xs) => ({ n: xs.length, mean_r: xs.length ? r3(xs.reduce((s, x) => s + x.r, 0) / xs.length) : null });

/**
 * Pure: one step of the policy. `state` the stored one (or null), `series` policySeries over every agent, `knobs`
 * agentPolicyKnobs(...), `now` ms. Returns { state, moves } (moves: this step's, each { id, from, to, at_ms, reason, kind }).
 */
export function policyStep({ env = {}, state = null, series = [], knobs = agentPolicyKnobs(), now = Date.now() } = {}) {
  const prevAgents = state?.agents && typeof state.agents === "object" ? state.agents : {};
  const history = (Array.isArray(state?.moves) ? state.moves : []).filter((m) => finite(m?.at_ms) && now - m.at_ms < HISTORY_MS);
  const pins = new Set(configuredLiveAgents(env)), off = new Set(offAgents(env)), modeOn = strategyAgentsMode(env) === "on";
  const of = (id) => series.filter((x) => x.agent === id);
  const agents = {}, moves = [];
  const returnsThisWeek = () => [...history, ...moves].filter((m) => m.to === "live" && m.kind === "return" && now - m.at_ms < WEEK_MS).length;
  for (const id of AGENT_IDS) {
    const prev = prevAgents[id] ?? null;
    const all = of(id), cumulative = statsOf(all);
    let next;
    if (id === DEFAULT_AGENT) {
      next = { status: "live", pinned: true, reason: "the default agent: always live (load-bearing, PR-RFC1 §A)", since_ms: prev?.status === "live" ? prev.since_ms : now, record: cumulative };
    } else if (!modeOn || off.has(id)) {
      next = { status: "off", pinned: false, reason: !modeOn ? "STRATEGY_AGENTS_MODE off (the owner)" : "STRATEGY_AGENTS_OFF (the owner)", since_ms: prev?.status === "off" ? prev.since_ms : now, record: cumulative };
    } else if (pins.has(id)) {
      // The owner's pin: only the breaker on the whole record moves it (today's rule).
      const broken = cumulative.n >= AGENT_POLICY_BOUNDS.breaker_min_setups && cumulative.mean_r < 0;
      next = broken
        ? { status: "suspended", pinned: true, reason: `breaker: ${cumulative.mean_r}R per setup over ${cumulative.n} setups (the owner's pin; back when the record is no longer negative)`, since_ms: prev?.status === "suspended" ? prev.since_ms : now, record: cumulative }
        : { status: "live", pinned: true, reason: "the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker", since_ms: prev?.status === "live" ? prev.since_ms : now, record: cumulative };
      if (prev && prev.status !== next.status && ["live", "suspended"].includes(prev.status)) moves.push({ id, from: prev.status, to: next.status, at_ms: now, kind: broken ? "breaker" : "breaker_clear", reason: next.reason });
    } else {
      // The pool. A new agent, or one that was shadow by static config, starts suspended on fresh data from the epoch.
      const was = prev && !prev.pinned && ["live", "suspended"].includes(prev.status) ? prev
        : prev?.status === "live" ? { status: "live", since_ms: now }
          : { status: "suspended", since_ms: prev ? now : Math.min(now, AGENT_POLICY_EPOCH_MS) };
      const spell = all.filter((x) => x.opened_ms >= was.since_ms), spellStats = statsOf(spell);
      if (was.status === "live") {
        const broken = spell.length >= AGENT_POLICY_BOUNDS.breaker_min_setups && spellStats.mean_r < 0;
        next = broken
          ? { status: "suspended", pinned: false, reason: `breaker: ${spellStats.mean_r}R per setup over ${spellStats.n} setups since it went live`, since_ms: now, record: cumulative, spell: spellStats }
          : { status: "live", pinned: false, reason: `live by the policy: ${spellStats.n} setups since it went live, ${spellStats.mean_r ?? "-"}R per setup`, since_ms: was.since_ms, record: cumulative, spell: spellStats };
        if (broken) moves.push({ id, from: "live", to: "suspended", at_ms: now, kind: "breaker", reason: next.reason });
      } else {
        const need = Math.max(knobs.return_window, AGENT_POLICY_BOUNDS.min_setups_floor);
        const last = spell.slice(-need), lastStats = statsOf(last);
        const recovered = spell.length >= need && lastStats.mean_r >= 0;
        if (recovered && returnsThisWeek() < knobs.max_moves_per_week) {
          next = { status: "live", pinned: false, reason: `returned by the policy: ${lastStats.mean_r}R per setup over the last ${need} fresh setups`, since_ms: now, record: cumulative, spell: { n: 0, mean_r: null } };
          moves.push({ id, from: "suspended", to: "live", at_ms: now, kind: "return", reason: next.reason });
        } else {
          const why = recovered ? `recovered (${lastStats.mean_r}R over the last ${need}) but held by the weekly bound (${knobs.max_moves_per_week} returns per 7 days)`
            : spell.length < need ? `${spell.length} of ${need} fresh setups since ${iso(was.since_ms).slice(0, 10)}` : `${lastStats.mean_r}R per setup over the last ${need} fresh setups (needs 0R or better)`;
          next = { status: "suspended", pinned: false, reason: `suspended (Aether): ${why}`, since_ms: was.since_ms, record: cumulative, spell: spellStats };
        }
      }
    }
    const lastMove = [...moves].reverse().find((m) => m.id === id) ?? prev?.last_move ?? null;
    agents[id] = { ...next, ...(lastMove ? { last_move: lastMove } : {}) };
  }
  const out = {
    version: AGENT_POLICY_VERSION, computed_at: iso(now), computed_ms: now, mode: agentPolicyMode(env),
    knobs, bounds: AGENT_POLICY_BOUNDS, agents, moves: [...history, ...moves].slice(-MAX_HISTORY)
  };
  return { state: out, moves };
}

/** Pure: a state's statuses as { id: status } (null without a state). */
export function policyStatuses(state) {
  if (!state?.agents) return null;
  return Object.fromEntries(AGENT_IDS.map((id) => [id, state.agents[id]?.status ?? null]));
}

/** Pure: the owner's lines for this step's moves (sent only in "on"). */
export function policyMoveLines(moves) {
  return (moves || []).map((m) => m.to === "live"
    ? `${label(m.id)} is live again (Aether policy): ${m.reason.replace(/^returned by the policy: /, "")}.`
    : `${label(m.id)} is suspended (Aether policy): ${m.reason.replace(/^breaker: /, "")}. It stays recorded and measured, never voted or chosen.`);
}

/** The stored policy state (KV), or null. */
export async function readAgentPolicy(env) {
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(AGENT_POLICY_KEY)) || "null"); } catch { return null; }
}

/** The env a decision run reads: AGENT_POLICY_STATE set from KV when the mode is "on" (agentStatuses reads it). */
export async function withAgentPolicy(env) {
  if (agentPolicyMode(env) !== "on") return env;
  const state = await readAgentPolicy(env);
  return state ? { ...env, AGENT_POLICY_STATE: state } : env;
}

/**
 * The ledger step's policy run (src/index.ts runLedgerStep): read the live setups (D1 SELECT), the stored state and
 * Aether's knobs (KV), compute, store the state when it changed, and in "on" tell the owner each move. "off": nothing.
 * Never throws.
 */
export async function agentPolicyStep(env, { now = Date.now(), send = null } = {}) {
  const mode = agentPolicyMode(env);
  if (mode === "off") return { status: "off" };
  try {
    const kv = env?.SIGNAL_CACHE, db = env?.DB;
    if (!kv?.put || !db?.prepare) return { status: "unavailable" };
    const rows = (await db.prepare(AGENT_POLICY_SETUPS_SQL).all())?.results ?? [];
    const state = await readAgentPolicy(env);
    let stored = null;
    try { stored = JSON.parse((await kv.get(AGENT_POLICY_KNOBS_KEY)) || "null"); } catch { stored = null; }
    const { state: next, moves } = policyStep({ env, state, series: policySeries(rows), knobs: agentPolicyKnobs(stored), now });
    const same = state && JSON.stringify(policyStatuses(state)) === JSON.stringify(policyStatuses(next)) && state.mode === next.mode && JSON.stringify(state.knobs) === JSON.stringify(next.knobs);
    // Rewritten at least hourly (the reasons and records move), at once on a status change.
    if (!same || !finite(state?.computed_ms) || now - state.computed_ms >= 3_600_000) await kv.put(AGENT_POLICY_KEY, JSON.stringify(next));
    let told = 0;
    if (mode === "on" && moves.length && typeof send === "function") {
      try { await send(policyMoveLines(moves).join("\n")); told = moves.length; } catch { told = 0; }
    }
    return { status: same ? "unchanged" : "changed", mode, moves: moves.length, told };
  } catch (error) {
    return { status: "failed", error: String(error?.message ?? error).slice(0, 120) };
  }
}

/** Pure: the per-agent view for the pages: { id: { status, reason, pinned, since, last_move } } (null without a state). */
export function policyView(state) {
  if (!state?.agents) return null;
  return Object.fromEntries(AGENT_IDS.map((id) => {
    const a = state.agents[id];
    if (!a) return [id, null];
    return [id, { status: a.status, label: a.status === "suspended" ? "suspended (Aether)" : a.status, reason: a.reason, pinned: Boolean(a.pinned), since: finite(a.since_ms) ? iso(a.since_ms) : null, record: a.record ?? null, last_move: a.last_move ? { from: a.last_move.from, to: a.last_move.to, at: iso(a.last_move.at_ms), kind: a.last_move.kind, reason: a.last_move.reason } : null }];
  }));
}
