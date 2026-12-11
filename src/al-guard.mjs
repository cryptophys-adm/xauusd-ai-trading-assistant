// RFC #943 stage G (owner 2026-12-11 via the orchestrator: "jangan tiru cara entry-nya tapi gunakan knowledge yang ada di
// algo labs"; then "resume building now", build order guard, levels, witness): Algo Labs' `veto_side` and hard blocks as
// a decision-time guardrail, AL_INTEGRATION surface `guard` (code default "off").
//
// Veto only. The guard can close a side the council might take, and it never opens one: under "on" a hold joins that
// side's guardrails as a failing check (`al_veto_side` or `al_hard_block`, each with a plain-words detail), the same
// way PRE_COUNCIL_GATES_MODE's holds do (src/pre-council-gates.mjs withPreGateChecks). The council and every other
// guardrail stay as they are.
//
// What holds a side:
//   al_veto_side   Algo Labs' 5m evaluation named that side as vetoed (evaluateAlgoLabs5m `veto_side`: the OB volume
//                  pattern's veto direction, or the counter-trend bullish divergence that is veto-only for SELL).
//   al_hard_block  one of Algo Labs' seven validators hard-blocks an entry on that side (evaluateSevenValidators for
//                  that side's direction): Liquidity Lens B unhealthy (spread spike, thin market, rollover) holds
//                  both sides; an active AMD manipulation phase holds the side that would chase the sweep, or both sides
//                  when the sweep direction is unknown.
//
// Closed bars only, and no second frame build: the Algo Labs 5m run (runAlgoLabsPaperCron, about 8 s after every 5m
// close) already builds the frame. When this surface is not "off" it stores a small price-free snapshot of that reading
// at KV AL_GUARD_SNAPSHOT_KEY: the last AL_GUARD_RING bar closes. The decision takes the newest snapshot whose 5m bar
// closed at or before the decision's own 15m close (no lookahead), and only if that bar is at most AL_GUARD_MAX_AGE_MS
// older than the close. With no such snapshot, for example when ALGO_LABS_MODE is off or the run failed, the guard
// holds nothing and records "unavailable".
//
// "record": nothing changes; the decision stores `al_guard` (price-free), with `would_hold` naming the checks a BUY or
// SELL decided now would have met. "on": the holds join the guardrails before the council. "off": nothing is read or
// written.
//
// Hash impact: none. The decision engine and Algo Labs are outside ENGINE_CODE (src/ledger-omega4.mjs), and v4 replays
// each recorded signal, so ENGINE_CODE_HASH and ENGINE_BEHAVIOUR_HASH do not move at any mode.
import { alIntegrationMode } from "./al-integration.mjs";
import { evaluateSevenValidators } from "./algo-labs-engine.mjs";

export const AL_GUARD_SNAPSHOT_KEY = "al:guard:snapshot:v1";
export const AL_GUARD_SCHEMA = "cryptophys.al-guard.v1";
/** The snapshots kept (newest last): three 5m closes cover one 15m bar, plus one spare for a late decision run. */
export const AL_GUARD_RING = 4;
/** The oldest a snapshot's 5m bar may be against the decision's 15m close: two 5m bars. */
export const AL_GUARD_MAX_AGE_MS = 10 * 60_000;
export const AL_GUARD_CHECKS = Object.freeze({ veto: "al_veto_side", hard: "al_hard_block" });
export const AL_GUARD_CHECK_IDS = Object.freeze([AL_GUARD_CHECKS.veto, AL_GUARD_CHECKS.hard]);
const KV_TTL_S = 6 * 3600;

const SIDES = ["long", "short"];
const sideWord = (k) => (k === "long" ? "BUY" : "SELL");
const isSide = (s) => s === "BUY" || s === "SELL";
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x).map((x) => x.slice(0, 64)).slice(0, 8) : []);

/** The guard surface's mode ("off" | "record" | "on"). */
export const alGuardMode = (env) => alIntegrationMode(env, "guard");

/**
 * Pure: the price-free snapshot of one Algo Labs 5m run. `barCloseMs`: the close of the newest closed 5m bar the run read.
 * `frame5m` and `validatorsCtx`: the run's own frame and validator context (no new frame is built); the hard blocks are
 * evaluated per side from them. Null without a bar close.
 */
export function alGuardSnapshotFrom({ evalRes = null, frame5m = null, validatorsCtx = null, barCloseMs = null, now = Date.now() } = {}) {
  if (!finite(barCloseMs)) return null;
  const blocksFor = (dir) => {
    if (!frame5m || frame5m.available !== true) return null;
    try { return strs(evaluateSevenValidators(dir, frame5m, validatorsCtx ?? {}).hard_blocks); } catch { return null; }
  };
  const buy = blocksFor(1);
  const sell = blocksFor(-1);
  return {
    schema: AL_GUARD_SCHEMA,
    bar_close_ms: barCloseMs,
    at_ms: now,
    veto_side: isSide(evalRes?.veto_side) ? evalRes.veto_side : null,
    // Null for a side: the frame was unavailable, so the validators could not be read (not "no block").
    hard_blocks: { BUY: buy, SELL: sell },
    reason: typeof evalRes?.reason === "string" ? evalRes.reason.slice(0, 80) : null,
  };
}

/** Pure: the ring with `snap` added (one per bar close, newest last, at most AL_GUARD_RING). */
export function alGuardRingWith(ring, snap) {
  const prior = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms !== snap?.bar_close_ms);
  return snap ? [...prior, snap].sort((a, b) => a.bar_close_ms - b.bar_close_ms).slice(-AL_GUARD_RING) : prior.slice(-AL_GUARD_RING);
}

/** Stores the snapshot into the ring (surface "off": nothing read or written). Never throws; returns a status. */
export async function writeAlGuardSnapshot(env, snap) {
  if (alGuardMode(env) === "off") return "off";
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.put || !snap) return "skipped";
  try {
    let ring = [];
    try { ring = JSON.parse((await kv.get(AL_GUARD_SNAPSHOT_KEY)) ?? "[]"); } catch { ring = []; }
    await kv.put(AL_GUARD_SNAPSHOT_KEY, JSON.stringify(alGuardRingWith(ring, snap)), { expirationTtl: KV_TTL_S });
    return "written";
  } catch {
    return "failed";
  }
}

/** The stored ring ([] when absent or unreadable). Never throws. */
export async function readAlGuardRing(env) {
  try {
    const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(AL_GUARD_SNAPSHOT_KEY)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Pure: the newest snapshot whose bar closed at or before `closeMs` and at most AL_GUARD_MAX_AGE_MS before it; else null. */
export function alGuardSnapshotAt(ring, closeMs) {
  if (!finite(closeMs)) return null;
  const ok = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms <= closeMs && closeMs - s.bar_close_ms <= AL_GUARD_MAX_AGE_MS);
  return ok.sort((a, b) => b.bar_close_ms - a.bar_close_ms)[0] ?? null;
}

/**
 * Pure: the guard's reading at a decision. Returns { available, snapshot_bar_close_ms, age_ms, veto_side, hard_blocks,
 * held: { long: [check id], short: [check id] }, checks: { long: [check], short: [check] } }; a check is
 * { id, pass: false, detail }. Unavailable: nothing held.
 */
export function alGuardChecks(snap, { closeMs = null } = {}) {
  const checks = { long: [], short: [] };
  if (!snap) return { available: false, snapshot_bar_close_ms: null, age_ms: null, veto_side: null, hard_blocks: { BUY: null, SELL: null }, held: { long: [], short: [] }, checks };
  const hb = { BUY: Array.isArray(snap.hard_blocks?.BUY) ? snap.hard_blocks.BUY : null, SELL: Array.isArray(snap.hard_blocks?.SELL) ? snap.hard_blocks.SELL : null };
  const veto = isSide(snap.veto_side) ? snap.veto_side : null;
  for (const k of SIDES) {
    const side = sideWord(k);
    if (veto === side) checks[k].push({ id: AL_GUARD_CHECKS.veto, pass: false, detail: `Algo Labs vetoes the ${side} side at the last closed 5m bar (${String(snap.reason ?? "veto").slice(0, 80)}): no ${side} entry` });
    if (hb[side]?.length) checks[k].push({ id: AL_GUARD_CHECKS.hard, pass: false, detail: `Algo Labs hard block on the ${side} side (${hb[side].join(", ")}): no ${side} entry` });
  }
  return {
    available: true,
    snapshot_bar_close_ms: snap.bar_close_ms,
    age_ms: finite(closeMs) ? closeMs - snap.bar_close_ms : null,
    veto_side: veto,
    hard_blocks: hb,
    held: { long: checks.long.map((c) => c.id), short: checks.short.map((c) => c.id) },
    checks,
  };
}

/** The guard's reading at the decision that closed at `closeMs` (one KV read; "off" reads nothing and returns null). */
export async function readAlGuard(env, { closeMs } = {}) {
  if (alGuardMode(env) === "off") return null;
  return alGuardChecks(alGuardSnapshotAt(await readAlGuardRing(env), closeMs), { closeMs });
}

/**
 * Pure: "on": the holds join the sides' guardrails (a copy of `guards`; a held side is not allowed). Veto only: a side
 * that was not allowed stays not allowed, and nothing is ever made allowed. Other modes: `guards` itself.
 */
export function withAlGuardChecks(guards, r, mode) {
  if (mode !== "on" || !r?.available) return guards;
  const out = { ...guards };
  for (const k of SIDES) {
    if (!r.checks[k].length || !guards?.[k]) continue;
    out[k] = { ...guards[k], checks: [...(guards[k].checks || []), ...r.checks[k]], allowed: false };
  }
  return out;
}

/** Pure: the decision's `al_guard` stamp (price-free), or null when "off". `stance`: the decision's. */
export function alGuardStamp(r, { mode, stance } = {}) {
  if (!r || mode === "off" || !mode) return null;
  const k = stance === "BUY" ? "long" : stance === "SELL" ? "short" : null;
  return {
    schema: AL_GUARD_SCHEMA,
    mode,
    available: Boolean(r.available),
    snapshot_bar_close: finite(r.snapshot_bar_close_ms) ? new Date(r.snapshot_bar_close_ms).toISOString() : null,
    age_s: finite(r.age_ms) ? Math.round(r.age_ms / 1000) : null,
    veto_side: r.veto_side ?? null,
    hard_blocks: r.hard_blocks ?? { BUY: null, SELL: null },
    held: r.held ?? { long: [], short: [] },
    // A BUY or SELL decided while the guard holds its side (record; under "on" that side is closed before the council).
    would_hold: k && r.held?.[k]?.length ? r.held[k] : null,
    applied: mode === "on" && Boolean(r.available) && (r.held.long.length > 0 || r.held.short.length > 0),
  };
}

/** Pure: the message line under "on" when the guard held a side (null otherwise). */
export function alGuardLine(stamp) {
  if (!stamp?.applied) return null;
  const parts = SIDES.filter((k) => stamp.held?.[k]?.length).map((k) => `${sideWord(k)} (${stamp.held[k].map((id) => (id === AL_GUARD_CHECKS.veto ? "veto side" : "hard block")).join(", ")})`);
  return parts.length ? `Algo Labs guard: ${parts.join("; ")} held before the council.` : null;
}
