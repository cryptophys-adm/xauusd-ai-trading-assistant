// RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §8 P1, docs/RSI_LOOP_INVENTORY.md): one thin adapter per existing
// self-improvement loop. Each adapter reads the result a loop already returned at its call site (src/index.ts) and turns
// it into improvement-ledger rows: an applied change becomes a row (recordImprovement), a rollback closes the loop's open
// row (recordRollback). The loops themselves are not edited: an adapter runs after the loop has returned, only reads its
// result, never throws, and writes nothing unless RSI_MODE is "record". So no loop's decision or timing changes.
//
// Three loops report no explicit change (confidence calibration, pattern calibration, the plan learner refit or recompute
// every run): their adapter hashes the part of the result that matters to live behaviour and writes a row only when that
// hash moves (the last hash per loop sits in one KV doc, rsi:seen:v1; the first sight is a baseline, not a change).
//
// Price-free and actor-free: summaries carry loop names, counts, ids of witness/weight sets, modes and knob names; the
// validation is the loop's own evidence numbers (validationOf drops identity- and price-like keys).
import { recordImprovement, recordRollback, rsiMode, stateHash } from "./improvement-ledger.mjs";

/** The KV doc (SIGNAL_CACHE) with the last state hash of each change-detected loop. */
export const RSI_SEEN_KEY = "rsi:seen:v1";

const list = (x) => (Array.isArray(x) ? x : []);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

/**
 * Pure: the ledger operations for one loop's result. Each op is
 *   { op: "apply", loop, subsystem, before, after, summary, validation, windowDays? }
 *   { op: "rollback", loop, reason }
 *   { op: "seen", loop, subsystem, state, summary, validation }   (written only when the state hash moves)
 * An unknown loop, or a result with no change, gives [].
 */
export function rsiOpsOf(loop, result) {
  const r = result && typeof result === "object" ? result : {};
  switch (loop) {
    // Decision Engine weighting per room timeframe (src/weighting.mjs) and the witness weights (src/witness-tuning.mjs).
    case "weighting":
    case "witness_tuning": {
      const name = loop === "weighting" ? `weighting:${r.timeframe ?? "?"}` : "witness_tuning";
      if (r.status === "activated") return [{ op: "apply", loop: name, subsystem: "decision_weights", before: { id: r.from ?? null }, after: { id: r.id ?? null }, summary: `${name}: activated ${r.id ?? "?"} (from ${r.from ?? "?"})`, validation: { reason: r.reason ?? null, evidence: r.evidence ?? null } }];
      if (r.status === "rolled_back") return [{ op: "rollback", loop: name, reason: `rolled back ${r.from ?? "?"} to ${r.to ?? "?"}: ${r.reason ?? ""}` }];
      return [];
    }
    // The room guardrail per trading mode (src/room-tuning.mjs): one loop per mode.
    case "room_tuning":
      return list(r.changes).flatMap((c) => {
        const name = `room_tuning:${c?.mode ?? "?"}`;
        if (c?.status === "activated") return [{ op: "apply", loop: name, subsystem: "decision_weights", before: { value: c.from ?? null }, after: { value: c.to ?? null }, summary: `${name}: room multiple ${c.from ?? "?"} -> ${c.to ?? "?"}`, validation: { reason: c.reason ?? null, evidence: c.evidence ?? null } }];
        if (c?.status === "rolled_back") return [{ op: "rollback", loop: name, reason: `rolled back ${c.from ?? "?"} to ${c.to ?? "?"}: ${c.reason ?? ""}` }];
        return [];
      });
    // Council knobs (src/council-knob-tuning.mjs): one loop per knob; "live" applies, "rolled_back" reverts.
    case "council_knobs":
      return list(r.actions).flatMap((a) => {
        const name = `council_knobs:${a?.knob ?? "?"}`;
        if (a?.action === "live") return [{ op: "apply", loop: name, subsystem: "council", before: null, after: { knob: a.knob, live: true }, summary: `${name}: proposal went live`, validation: { evidence: a.evidence ?? null } }];
        if (a?.action === "rolled_back") return [{ op: "rollback", loop: name, reason: "the old value did better on the changed decisions" }];
        return [];
      });
    // Lens A/B weight floor (src/lens-policy.mjs lensFloorStep, from runLensStep): a lens dropped to its floor.
    case "lens_floor": {
      const lenses = r.floor?.lenses ?? r.lenses ?? {};
      return Object.entries(lenses).filter(([, x]) => x?.dropped).map(([lens]) => ({ op: "apply", loop: `lens_floor:${lens}`, subsystem: "decision_weights", before: null, after: { lens, floored: true }, summary: `lens_floor:${lens}: weights dropped to the floor (hit share under the score floor)`, validation: null }));
    }
    // AG1 agent policy (src/agent-policy.mjs): pool statuses moved.
    case "agent_policy":
      if (r.status === "changed" && num(r.moves) > 0) return [{ op: "apply", loop: "agent_policy", subsystem: "council", before: null, after: { moves: num(r.moves), mode: r.mode ?? null }, summary: `agent_policy: ${num(r.moves)} status move(s) (${r.mode ?? "?"})`, validation: { moves: num(r.moves), mode: r.mode ?? null } }];
      return [];
    // The strategy agents' breaker (src/strategy-agents.mjs syncAgentBreaker): the suspended set changed.
    case "agent_breaker":
      if (r.status === "changed") {
        const ids = [...list(r.suspended)].map(String).sort();
        return [{ op: "apply", loop: "agent_breaker", subsystem: "council", before: null, after: { suspended: ids }, summary: `agent_breaker: ${ids.length} agent(s) suspended`, validation: { suspended: ids.length } }];
      }
      return [];
    // PM line breaker (src/pm-line-breaker.mjs): a tripped line goes off (apply); a version bump turns it on (rollback).
    case "pm_line_breaker":
      return [
        ...list(r.tripped).map((id) => ({ op: "apply", loop: `pm_line_breaker:${id}`, subsystem: "execution", before: { line: String(id), on: true }, after: { line: String(id), on: false }, summary: `pm_line_breaker:${id}: line off (last closes averaged under 0R)`, validation: null })),
        ...list(r.bumped).map((id) => ({ op: "rollback", loop: `pm_line_breaker:${id}`, reason: "line back on with a new version" }))
      ];
    // Omega risk policy from Aether (src/omega-broker.mjs applyOmegaPolicy).
    case "omega_policy":
      if (r.status === "applied") {
        const changed = Object.keys(r.to ?? {}).filter((k) => JSON.stringify(r.to?.[k]) !== JSON.stringify(r.from?.[k])).sort();
        return [{ op: "apply", loop: "omega_policy", subsystem: "execution", before: r.from ?? null, after: r.to ?? null, summary: `omega_policy: version ${r.version ?? "?"}; fields ${changed.join(", ") || "none"}`, validation: { fields: changed.length, version: r.version ?? null } }];
      }
      if (r.status === "rolled_back") return [{ op: "rollback", loop: "omega_policy", reason: "losing Omega trades under the policy (PF under 1 and below baseline)" }];
      return [];
    // Learned notes going live / retiring (src/learned-live.mjs runLearnedPromotion).
    case "learned_promotion":
      if (r.status === "ok" && (num(r.promoted) || num(r.retired))) return [{ op: "apply", loop: "learned_promotion", subsystem: "knowledge", before: null, after: { promoted: num(r.promoted), retired: num(r.retired), live: num(r.live) }, summary: `learned_promotion: ${num(r.promoted)} promoted, ${num(r.retired)} retired, ${num(r.live)} live`, validation: { promoted: num(r.promoted), retired: num(r.retired) } }];
      return [];
    // KA1 shadow closures (src/shadow-knowledge.mjs runShadowClosures): items retired by their shadow verdict.
    case "shadow_closures": {
      const closed = list(r.closed).map(String).sort();
      if (r.status === "ok" && closed.length) return [{ op: "apply", loop: "shadow_closures", subsystem: "knowledge", before: null, after: { closed }, summary: `shadow_closures: ${closed.length} learned item(s) closed (shadow)`, validation: { closed: closed.length } }];
      return [];
    }
    // Change-detected loops: the part of the result that matters to behaviour, hashed.
    case "confidence_calibration":
      if (r.status !== "ok") return [];
      {
        const applies = Object.fromEntries(Object.entries(r.models ?? {}).map(([m, f]) => [m, f?.applies === true]).sort(([a], [b]) => a.localeCompare(b)));
        const on = Object.values(applies).filter(Boolean).length;
        return [{ op: "seen", loop: "confidence_calibration", subsystem: "council", state: applies, summary: `confidence_calibration: applies on ${on} of ${Object.keys(applies).length} model(s)`, validation: { models: Object.fromEntries(Object.entries(r.models ?? {}).map(([m, f]) => [m, { n: f?.n ?? null, ece_holdout: f?.ece_holdout ?? null }])) } }];
      }
    case "pattern_calibration":
      if (r.status !== "ok") return [];
      return [{ op: "seen", loop: "pattern_calibration", subsystem: "decision_weights", state: { active: num(r.active), patterns: num(r.patterns) }, summary: `pattern_calibration: ${num(r.active)} of ${num(r.patterns)} pattern(s) active`, validation: { resolved: r.resolved ?? null, base_rate: r.base_rate ?? null } }];
    case "plan_learning":
      if (r.status !== "ok") return [];
      return [{ op: "seen", loop: "plan_learning", subsystem: "execution", state: { pick: r.global_pick ?? null, verdict: r.verdict ?? null }, summary: `plan_learning (shadow): pick ${typeof r.global_pick === "string" ? r.global_pick : JSON.stringify(r.global_pick ?? null)}, verdict ${r.verdict ?? "?"}`, validation: { setups: r.setups ?? null, verdict: r.verdict ?? null } }];
    default:
      return [];
  }
}

async function readSeen(kv) {
  try { const v = JSON.parse((await kv.get(RSI_SEEN_KEY)) || "null"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/**
 * Records one loop's result in the improvement ledger (RSI_MODE "record" only). Runs after the loop returned; reads its
 * result only; never throws. Returns { status, written, closed, seen } for the log line.
 */
export async function recordLoopResult(env, loop, result, { now = Date.now() } = {}) {
  if (rsiMode(env) !== "record") return { status: "off" };
  try {
    const ops = rsiOpsOf(loop, result);
    if (!ops.length) return { status: "none" };
    let written = 0, closed = 0, seen = 0;
    const seenOps = ops.filter((o) => o.op === "seen");
    const kv = env?.SIGNAL_CACHE;
    let seenDoc = null, dirty = false;
    if (seenOps.length && kv?.get && kv?.put) seenDoc = await readSeen(kv);
    for (const o of ops) {
      if (o.op === "apply") {
        const w = await recordImprovement(env, { loop: o.loop, subsystem: o.subsystem, before: o.before, after: o.after, summary: o.summary, validation: o.validation, now });
        written += w.status === "written" ? 1 : 0;
      } else if (o.op === "rollback") {
        const c = await recordRollback(env, { loop: o.loop, reason: o.reason, now });
        closed += c.status === "closed" ? 1 : 0;
      } else if (o.op === "seen" && seenDoc) {
        const h = await stateHash(o.state);
        const prev = seenDoc[o.loop]?.hash ?? null;
        if (prev === h) continue;
        seenDoc[o.loop] = { hash: h, at: new Date(now).toISOString() };
        dirty = true;
        seen += 1;
        // The first sight is the baseline: no ledger row (nothing was changed by the loop that we saw).
        if (prev === null) continue;
        const w = await recordImprovement(env, { loop: o.loop, subsystem: o.subsystem, beforeHash: prev, after: o.state, summary: o.summary, validation: o.validation, now });
        written += w.status === "written" ? 1 : 0;
      }
    }
    if (dirty) await kv.put(RSI_SEEN_KEY, JSON.stringify(seenDoc));
    return { status: "ok", written, closed, seen };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}
