// KEY_LEVEL_SET "algo_labs" (owner 2026-12-12 via the orchestrator drill: "Bangun, langsung bisa on"; TP study S1-S3).
// The zones, the entry and the stop stay today's ("all": the Key Level Agent's reading, TP1-KZ as today for the baseline
// plan). Only TP1 changes: the nearest Algo Labs target-confluence cluster or primary-zone near edge AHEAD of the entry in
// the trade's direction whose reward is in [TP1_MIN_R, KLS_AL_TP1_MAX_R] of the plan's own risk (|entry - stop|). With
// none, or without a usable snapshot, TP1 stays today's TP1-KZ choice and the plan says it fell back and why
// (no_snapshot | stale | none_in_band).
//
// TP2: today's TP2 stays unless it is at or inside the new TP1; then the next Algo Labs candidate beyond the new TP1, else
// today's projection rule (entry + max(3R, the new TP1's reward + 1R)). The rrr is recomputed for both targets.
//
// Data path (no second frame build, test HPM-4): the Algo Labs 5m run writes its bar-close snapshot (src/al-levels.mjs,
// src/al-levels-snapshot.mjs; v2 adds `targets`, the 5m target-confluence clusters) also while KEY_LEVEL_SET is "record"
// or "algo_labs"; the strategy inputs read it here with the levels surface's rule (the newest snapshot whose 5m bar closed
// at or before the decision's 15m close, at most AL_LEVELS_MAX_AGE_MS before it). This module imports no Algo Labs engine,
// frame or detector: only the snapshot ring reader.
//
// Candidates: every target cluster of the snapshot (both lists: the entry may differ from the frame's price) and the
// snapshot's zones (alZonesOf: order blocks, breakers and S&D-confirmed FVGs, the nearest four a side; an unconfirmed FVG
// is not one, the same list the levels surface uses), each zone by its near edge for the trade (a long: its low; a short:
// its high), any side.
//
// "record" (wrangler): today's set and plans stay in force byte for byte; the decision stamps, per side, the TP1 the
// algo_labs set would take (decision.key_level_set.algo_labs, R and ATR only, no price).
import { readAlLevelsRing, alLevelsMode, AL_LEVELS_MAX_AGE_MS } from "./al-levels.mjs";
import { keyLevelSetMode } from "./key-level-set.mjs";

export const KLS_AL_VERSION = "cryptophys.kls-algo-labs.v1";
/** The farthest TP1 the Algo Labs pick may take, in R of the plan's own risk. */
export const KLS_AL_TP1_MAX_R = 3.0;
/** The fall-back reasons. */
export const KLS_AL_REASONS = Object.freeze(["no_snapshot", "stale", "none_in_band"]);

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const pos = (x) => finite(x) && x > 0;
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const KIND_WORD = Object.freeze({ tc: "target confluence", order_block: "order block", breaker: "breaker", fvg: "FVG" });

/** Does the mode want the Algo Labs snapshot for TP1 (the pick in force, or its record stamp)? */
export const klsAlWanted = (mode) => mode === "record" || mode === "algo_labs";
/**
 * Is the Algo Labs levels snapshot wanted (src/algo-labs-view.mjs runAlgoLabsPaperCron writes it then): the levels surface
 * is not "off", or KEY_LEVEL_SET is "record" or "algo_labs". `klsWants` is what writeAlLevelsSnapshot takes.
 */
export const alLevelsSnapshotWanted = (env) => alLevelsMode(env) !== "off" || klsAlWanted(keyLevelSetMode(env));
export const klsWantsSnapshot = (env) => klsAlWanted(keyLevelSetMode(env));

/**
 * Pure: the strategy inputs' `klsAl` from the snapshot ring at the 15m close `closeMs`: { available, reason, bar_close_ms,
 * age_ms, targets, zones }. Unavailable: "no_snapshot" (none at or before the close) or "stale" (the newest at or before
 * the close is older than AL_LEVELS_MAX_AGE_MS); a snapshot after the close is never read (no lookahead).
 */
export function klsAlInputsOf(ring, closeMs) {
  const none = (reason) => ({ available: false, reason, bar_close_ms: null, age_ms: null, targets: [], zones: [] });
  if (!finite(closeMs)) return none("no_snapshot");
  const before = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms <= closeMs).sort((a, b) => b.bar_close_ms - a.bar_close_ms);
  const snap = before[0] ?? null;
  if (!snap) return none("no_snapshot");
  if (closeMs - snap.bar_close_ms > AL_LEVELS_MAX_AGE_MS) return none("stale");
  return {
    available: true, reason: null, bar_close_ms: snap.bar_close_ms, age_ms: closeMs - snap.bar_close_ms,
    targets: (Array.isArray(snap.targets) ? snap.targets : []).filter((t) => pos(t?.price)).map((t) => ({ price: t.price, score: finite(t.score) ? t.score : null, count: Number.isInteger(t.count) ? t.count : null, kind: typeof t.kind === "string" ? t.kind : null })),
    zones: (Array.isArray(snap.zones) ? snap.zones : []).filter((z) => pos(z?.low) && pos(z?.high) && z.high >= z.low && KIND_WORD[z.kind]).map((z) => ({ kind: z.kind, side: z.side ?? null, low: z.low, high: z.high, ...(z.sd ? { sd: true } : {}) }))
  };
}

/** The strategy inputs' `klsAl` (one KV read): null unless KEY_LEVEL_SET is "record" or "algo_labs". Never throws. */
export async function readKlsAl(env, { closeMs } = {}) {
  if (!klsAlWanted(keyLevelSetMode(env))) return null;
  try { return klsAlInputsOf(await readAlLevelsRing(env), closeMs); } catch { return klsAlInputsOf([], closeMs); }
}

/** Pure: the TP1 candidates of a `klsAl` for a side: [{ price, kind, score?, count? }] (a zone by its near edge). */
export function klsAlCandidates(klsAl, dir) {
  if (!klsAl?.available || !(dir === 1 || dir === -1)) return [];
  return [
    ...(klsAl.targets || []).filter((t) => pos(t?.price)).map((t) => ({ price: t.price, kind: "tc", score: t.score ?? null, count: t.count ?? null })),
    ...(klsAl.zones || []).filter((z) => pos(z?.low) && pos(z?.high)).map((z) => ({ price: dir > 0 ? z.low : z.high, kind: z.kind }))
  ];
}

/**
 * Pure: the nearest candidate ahead of `entry` (in `dir`) whose reward is in [minR, maxR] x |entry - stop|, with its
 * reward in R; null when none.
 */
export function klsAlPick({ dir, entry, stop, candidates = [], minR = 1, maxR = KLS_AL_TP1_MAX_R }) {
  if (!(dir === 1 || dir === -1) || !finite(entry) || !finite(stop)) return null;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  const eps = 1e-9;
  return (candidates || []).filter((c) => finite(c?.price) && dir * (c.price - entry) > 0)
    .map((c) => ({ ...c, r: dir * (c.price - entry) / risk }))
    .filter((c) => c.r >= minR - eps && c.r <= maxR + eps)
    .sort((a, b) => a.r - b.r || (b.score ?? 0) - (a.score ?? 0))[0] ?? null;
}

/**
 * Pure: the plan with the Algo Labs TP1 (and TP2 where needed), and its price-free stamp `kls_al` { version, applied,
 * kind, al_tp1_r, al_tp1_atr, fell_back, reason, base_tp1_r, tp2_moved }. A plan that already carries `kls_al` is
 * returned as it is (one pick per plan). Without a plan, or one without entry, stop and TP1: the plan as it is. Under
 * KEY_LEVEL_SET record the caller keeps its own plan and reads only the stamp.
 */
export function klsAlPlan(plan, dir, klsAl, { tp1MinR = 1, maxR = KLS_AL_TP1_MAX_R, atrH1 = null } = {}) {
  if (!plan || plan.kls_al || ![plan.entry, plan.stop, plan.tp1].every(finite) || !(dir === 1 || dir === -1)) return { plan, stamp: plan?.kls_al ?? null };
  const entry = plan.entry, risk = Math.abs(entry - plan.stop);
  if (!(risk > 0)) return { plan, stamp: null };
  const baseR = r2(Math.abs(plan.tp1 - entry) / risk);
  const atrOk = pos(atrH1);
  const stamp = (pick, reason, tp2Moved = false) => ({
    version: KLS_AL_VERSION, applied: Boolean(pick), kind: pick ? pick.kind : null,
    al_tp1_r: pick ? r2(pick.r) : null, al_tp1_atr: pick && atrOk ? r2(Math.abs(pick.price - entry) / atrH1) : null,
    fell_back: !pick, reason: pick ? null : reason, base_tp1_r: baseR, tp2_moved: tp2Moved
  });
  if (!klsAl?.available) { const s = stamp(null, klsAl?.reason === "stale" ? "stale" : "no_snapshot"); return { plan: { ...plan, kls_al: s }, stamp: s }; }
  const candidates = klsAlCandidates(klsAl, dir);
  const pick = klsAlPick({ dir, entry, stop: plan.stop, candidates, minR: tp1MinR, maxR });
  if (!pick) { const s = stamp(null, "none_in_band"); return { plan: { ...plan, kls_al: s }, stamp: s }; }
  const tp1 = r2(pick.price);
  const out = { ...plan, tp1, tp1_note: `the Algo Labs ${KIND_WORD[pick.kind] ?? "level"} ahead (${r2(pick.r)}R)` };
  let tp2Moved = false;
  if (!finite(plan.tp2) || dir * (plan.tp2 - tp1) <= 0) {
    // TP2 at or inside the new TP1: the next Algo Labs candidate beyond it, else today's projection rule.
    const next = candidates.filter((c) => finite(c.price) && dir * (c.price - tp1) > 0).sort((a, b) => dir * (a.price - b.price))[0] ?? null;
    out.tp2 = next ? r2(next.price) : r2(entry + dir * Math.max(3 * risk, Math.abs(tp1 - entry) + risk));
    out.tp2_note = next ? `the next Algo Labs ${KIND_WORD[next.kind] ?? "level"} beyond the first target` : "a projection beyond the first target";
    tp2Moved = true;
  }
  out.rrr = { tp1: r2(Math.abs(out.tp1 - entry) / risk), tp2: r2(Math.abs(out.tp2 - entry) / risk) };
  if (out.zone_types && typeof out.zone_types === "object") out.zone_types = { ...out.zone_types, tp1: null, ...(tp2Moved ? { tp2: null } : {}) };
  const s = stamp(pick, null, tp2Moved);
  out.kls_al = s;
  return { plan: out, stamp: s };
}

/**
 * Pure: what the strategy carries for the pick (key_level_set.algo_labs): the inputs' availability, reason and candidates
 * (prices, as the strategy's own key levels), plus the TP1 floor in force (the inputs' tp1_min_r, which loadStrategyInputs
 * reads from the env, else `tp1MinR`). Never recorded as is.
 */
export function klsAlCarry(klsAl, { tp1MinR = 1 } = {}) {
  const k = klsAl && typeof klsAl === "object" ? klsAl : { available: false, reason: "no_snapshot", bar_close_ms: null, age_ms: null, targets: [], zones: [] };
  return { available: Boolean(k.available), reason: k.available ? null : (k.reason === "stale" ? "stale" : "no_snapshot"), bar_close_ms: finite(k.bar_close_ms) ? k.bar_close_ms : null, age_ms: finite(k.age_ms) ? k.age_ms : null, targets: Array.isArray(k.targets) ? k.targets : [], zones: Array.isArray(k.zones) ? k.zones : [], tp1_min_r: finite(k.tp1_min_r) ? k.tp1_min_r : finite(tp1MinR) ? tp1MinR : 1 };
}

/** Pure: a side's record stamp from a plan's `kls_al` (price-free), or null without a plan. */
export function klsAlSideStamp(stamp) {
  if (!stamp) return null;
  const { version: _v, ...rest } = stamp;
  return rest;
}

/**
 * Pure: decision.key_level_set.algo_labs (record and algo_labs): { version, mode, available, reason, age_s, max_r, long,
 * short } with each side { applied, kind, al_tp1_r, al_tp1_atr, fell_back, reason, base_tp1_r, tp2_moved } or null (no
 * plan). R and ATR only, never a price.
 */
export function klsAlRecord({ mode, carry = null, sides = {} } = {}) {
  return {
    version: KLS_AL_VERSION, mode, in_force: mode === "algo_labs",
    available: Boolean(carry?.available), reason: carry?.available ? null : (carry?.reason ?? "no_snapshot"),
    age_s: finite(carry?.age_ms) ? Math.round(carry.age_ms / 1000) : null,
    min_r: finite(carry?.tp1_min_r) ? carry.tp1_min_r : null, max_r: KLS_AL_TP1_MAX_R,
    long: klsAlSideStamp(sides.long ?? null), short: klsAlSideStamp(sides.short ?? null)
  };
}
