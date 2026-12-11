// RFC #943 stage C (owner 2026-12-11: "jangan replace semua bobot"): Algo Labs as one ADDITIONAL witness card in the
// Decision Engine's quorum, AL_INTEGRATION surface `witness` (code default "off").
//
// The weights. No existing weight is replaced, zeroed or swapped. Under "on" the card counts at AL_WITNESS_WEIGHT
// (= AL_WITNESS_WEIGHT_CAP, 0.10; RFC #943 C bounds it at 0.10) and every other card's weight is multiplied by
// (1 - w), so the set in force keeps its ratios and its total of 1 (the POSITIONING / MIZAN / MSS rule, withPositioning).
// The scaling is the LAST weight step of the decision (src/decision-engine.mjs assess, after the auto-tuner's set is
// resolved through activeWitnessWeights, after SW1's STRATEGY redistribution, just before quorumOf): the card's weight
// is this module's constant, never a key of the tuned set, so a tuned set can neither raise it above w nor zero it. The
// tuner never sees the card in "record" (it is not in decision.witnesses) and keeps it at its recorded weight in "on"
// (src/witness-tuning.mjs OUTSIDE_TUNER, as POSITIONING and MSS); its weight sets refuse an unknown key such as
// ALGO_LABS (witnessWeightsProblems) and its arms move only the B-11 keys. Nexus' compliance discounts (Aether's
// quorum_weighting_input) only ever multiply a weight by 1 or less. The composite cards' cap (src/composite-witness.mjs
// CARD_MAX_WEIGHT 0.28) still holds: a capped card times (1 - w) is below the cap.
//
// The source: a bar-close snapshot. The Algo Labs 5m run (src/algo-labs-view.mjs runAlgoLabsPaperCron, about 8 s after
// each 5m close, only while ALGO_LABS_MODE is paper) already builds the frame and evaluates; when this surface is not
// "off" it stores a small price-free snapshot of that evaluation (src/al-witness-snapshot.mjs, which only the Algo Labs
// run imports) in a ring of AL_WITNESS_RING at KV AL_WITNESS_SNAPSHOT_KEY. The decision reads the newest snapshot whose
// 5m bar closed at or before its 15m close and at most AL_WITNESS_MAX_AGE_MS before it: closed bars only, no lookahead,
// no second frame build. Without one the card is unavailable and drops out, and the others renormalise as for any
// missing witness. This module (the decision engine imports it) reaches no Algo Labs engine, frame or detector (HPM-4).
//
// The reduction (alWitnessReading, pure): Algo Labs' reading becomes the card's stance, lean and confidence.
//   direction  the evaluation's action (BUY +1, SELL -1; basis "entry"); a WAIT blocked only by execution (the EA guard:
//              session, spread to stop, the paper ledger's daily loss or streak, its open position) or by the net RRR
//              floor reads the candidate's pattern_dir (basis "setup"); a WAIT whose candidate is hard-blocked reads
//              the pattern_dir with its lean pulled to 0 (basis "held"). Anything else (no OB volume signal, no frame,
//              the MTF hierarchy refusing the side, the divergence's MT5 volume rule, an opposing zone ahead): no
//              direction, the card is unavailable.
//   lean       |lean| = clamp(0.25 + 0.05 x boosts + 0.15 x [MTF aligned] + 0.10 x trend5 + 0.05 x [rel vol >= 1.5]
//              + 0.05 x [S&D confirmed], 0.15, 0.75), signed by the direction. boosts: the 7 validators' boost count;
//              trend5: +1 when the 5m MarketStructureFrame swing trend agrees, -1 against, 0 flat; rel vol and S&D:
//              the dual-span OB volume candidate's rel_vol_ratio and sd_confirmed. Pulled to 0 on that side when a
//              validator hard-blocks it or veto_side names it.
//   confidence (passing validators / 7) x noise factor x caution factor, at most 0.95: the 5m noise class
//              (src/algo-labs-noise.mjs, read by the run) turbulent 0.7, transition 0.85, stable or unknown 1; any
//              validator's caution (an aligned AMD manipulation) 0.8. The confidence is shown, never weighed: the
//              quorum reads weight and lean only.
//   summary    plain words, counts and labels only: no price.
//
// Modes. "off" reads and writes nothing (the decision is byte for byte today's). "record": the card is computed and
// stored on the decision (decision.al_witness: the card, the weight it would have, the quorum with it), weight 0 in
// effect, not in the quorum, not shown to the council: the decision, the council prompt, the trade, the EA signal and
// Omega are byte for byte "off". "on": the card joins the quorum at w, the others at (1 - w), and the council reads it
// with the other witnesses; decision.al_witness also stores the quorum without it.
//
// Hash impact: none. The decision engine and Algo Labs are outside ENGINE_CODE (src/ledger-omega4.mjs) and v4 replays
// each recorded signal, so ENGINE_CODE_HASH and ENGINE_BEHAVIOUR_HASH do not move in any mode.
import { alIntegrationMode } from "./al-integration.mjs";
import { compositeQuorumParts } from "./composite-witness.mjs";

export const AL_WITNESS_SCHEMA = "cryptophys.al-witness.v1";
export const AL_WITNESS_SNAPSHOT_KEY = "al:witness:snapshot:v1";
/** The card's key in the quorum. */
export const AL_WITNESS_KEY = "ALGO_LABS";
/** RFC #943 C: the card's weight is at most 0.10. */
export const AL_WITNESS_WEIGHT_CAP = 0.1;
/** The weight under "on": the cap (no fitted value yet; the record counterfactual is the evidence for a lower one). */
export const AL_WITNESS_WEIGHT = AL_WITNESS_WEIGHT_CAP;
/** The rule token src/mode-shadow.mjs ruleVersionOf adds while the surface is "on" (it changes the quorum). */
export const AL_WITNESS_RULE_TOKEN = "al_witness@1";
/** The snapshots kept (newest last): three 5m closes cover one 15m bar, plus one spare for a late decision run. */
export const AL_WITNESS_RING = 4;
/** The oldest a snapshot's 5m bar may be against the decision's 15m close: two 5m bars. */
export const AL_WITNESS_MAX_AGE_MS = 10 * 60_000;
/** The reduction's constants (see the header). */
export const AL_WITNESS_RULES = Object.freeze({
  lean_base: 0.25, lean_per_boost: 0.05, lean_aligned: 0.15, lean_trend5: 0.1, lean_rel_vol: 0.05, rel_vol_min: 1.5, lean_sd: 0.05,
  lean_min: 0.15, lean_max: 0.75,
  validators: 7, noise_factor: Object.freeze({ turbulent: 0.7, transition: 0.85, stable: 1 }), caution_factor: 0.8, confidence_max: 0.95
});
const KV_TTL_S = 6 * 3600;

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const r4 = (x) => Math.round(x * 10_000) / 10_000;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const sideWord = (d) => (d > 0 ? "BUY" : d < 0 ? "SELL" : null);
const LEAN = 0.15;
const sideOf = (v) => (!finite(v) || Math.abs(v) < LEAN ? "NEUTRAL" : v > 0 ? "BULLISH" : "BEARISH");

/** The witness surface's mode ("off" | "record" | "on"). */
export const alWitnessMode = (env) => alIntegrationMode(env, "witness");

/** Pure: the ring with `snap` added (one per bar close, newest last, at most AL_WITNESS_RING). */
export function alWitnessRingWith(ring, snap) {
  const prior = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms !== snap?.bar_close_ms);
  return (snap ? [...prior, snap] : prior).sort((a, b) => a.bar_close_ms - b.bar_close_ms).slice(-AL_WITNESS_RING);
}

/** Stores the snapshot into the ring (surface "off": nothing read or written). Never throws; returns a status. */
export async function writeAlWitnessSnapshot(env, snap) {
  if (alWitnessMode(env) === "off") return "off";
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.put || !snap || !finite(snap.bar_close_ms)) return "skipped";
  try {
    let ring = [];
    try { ring = JSON.parse((await kv.get(AL_WITNESS_SNAPSHOT_KEY)) ?? "[]"); } catch { ring = []; }
    await kv.put(AL_WITNESS_SNAPSHOT_KEY, JSON.stringify(alWitnessRingWith(ring, snap)), { expirationTtl: KV_TTL_S });
    return "written";
  } catch {
    return "failed";
  }
}

/** Pure: the newest snapshot whose bar closed at or before `closeMs` and at most AL_WITNESS_MAX_AGE_MS before it; else null. */
export function alWitnessSnapshotAt(ring, closeMs) {
  if (!finite(closeMs)) return null;
  const ok = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms <= closeMs && closeMs - s.bar_close_ms <= AL_WITNESS_MAX_AGE_MS);
  return ok.sort((a, b) => b.bar_close_ms - a.bar_close_ms)[0] ?? null;
}

const UNAVAILABLE = (why, snap = null, closeMs = null) => ({
  schema: AL_WITNESS_SCHEMA, available: false, why, basis: null, dir: 0, lean: null, confidence: null, held_by: [],
  snapshot_bar_close_ms: finite(snap?.bar_close_ms) ? snap.bar_close_ms : null,
  age_ms: finite(snap?.bar_close_ms) && finite(closeMs) ? closeMs - snap.bar_close_ms : null,
  inputs: null, summary: why === "no_snapshot" ? "No Algo Labs 5m reading at or before this close." : `Algo Labs 5m gives no direction (${why}).`
});

/**
 * Pure: the reduction of one snapshot (see the header) into the card's reading: { available, why, basis ("entry" |
 * "setup" | "held"), dir, lean, confidence, held_by, snapshot_bar_close_ms, age_ms, inputs, summary }. Price-free.
 */
export function alWitnessReading(snap, { closeMs = null, rules = AL_WITNESS_RULES } = {}) {
  if (!snap || !finite(snap.bar_close_ms)) return UNAVAILABLE("no_snapshot");
  const action = snap.action === "BUY" || snap.action === "SELL" ? snap.action : "WAIT";
  const pdir = snap.pattern_dir === 1 || snap.pattern_dir === -1 ? snap.pattern_dir : 0;
  const hard = Array.isArray(snap.hard_blocks) ? snap.hard_blocks.filter((x) => typeof x === "string") : [];
  let basis = null, dir = 0;
  if (action !== "WAIT") { basis = "entry"; dir = action === "BUY" ? 1 : -1; }
  else if (pdir && (snap.blocked_by === "execution" || snap.blocked_by === "rrr")) { basis = "setup"; dir = pdir; }
  else if (pdir && snap.blocked_by === "hard_block") { basis = "held"; dir = pdir; }
  if (!dir) return UNAVAILABLE(String(snap.reason ?? "no_setup").slice(0, 60) || "no_setup", snap, closeMs);
  const v = snap.validators && typeof snap.validators === "object" ? Object.values(snap.validators) : [];
  const boosts = v.filter((x) => x?.b === true).length;
  const passes = v.filter((x) => x?.p === true).length;
  const caution = v.some((x) => x?.c === true);
  const aligned = snap.mtf?.aligned === true;
  const t5 = finite(snap.trend?.dir_5m) ? Math.sign(snap.trend.dir_5m) : 0;
  const trend5 = t5 === dir ? 1 : t5 === -dir ? -1 : 0;
  const relVol = finite(snap.ob?.rel_vol_ratio) && snap.ob.rel_vol_ratio >= rules.rel_vol_min;
  const sd = snap.ob?.sd_confirmed === true;
  const mag = clamp(rules.lean_base + rules.lean_per_boost * boosts + (aligned ? rules.lean_aligned : 0) + rules.lean_trend5 * trend5 + (relVol ? rules.lean_rel_vol : 0) + (sd ? rules.lean_sd : 0), rules.lean_min, rules.lean_max);
  const heldBy = [];
  if (hard.length) heldBy.push("hard_block");
  if (snap.veto_side === sideWord(dir)) heldBy.push("veto_side");
  const lean = heldBy.length ? 0 : r2(dir * mag);
  const noise = typeof snap.noise?.["5m"] === "string" ? snap.noise["5m"] : null;
  const nf = rules.noise_factor[noise] ?? 1;
  const confidence = r2(Math.min(rules.confidence_max, (v.length ? passes / rules.validators : 0) * nf * (caution ? rules.caution_factor : 1)));
  const side = sideWord(dir);
  const what = basis === "entry" ? `${side} entry` : basis === "setup" ? `${side} setup (held by ${snap.blocked_by === "rrr" ? "the net reward-to-risk floor" : "execution"}, not by the market)` : `${side} setup held by a hard block`;
  const words = [
    `Algo Labs 5m at the last closed bar: ${what}`,
    snap.ob?.pattern ? `order-block volume ${String(snap.ob.pattern).replace(/_/g, " ")}` : null,
    snap.mtf?.regime_tag ? `regime ${String(snap.mtf.regime_tag).replace(/_/g, " ")}` : null,
    `${boosts} of ${rules.validators} validators boost, ${passes} pass`,
    t5 ? `5m swing trend ${t5 > 0 ? "up" : "down"}` : "5m swing trend flat",
    noise ? `noise ${noise}` : null,
    heldBy.includes("veto_side") ? `Algo Labs vetoes the ${side} side` : null,
    heldBy.length ? "lean held at 0" : null
  ].filter(Boolean);
  return {
    schema: AL_WITNESS_SCHEMA, available: true, why: null, basis, dir, lean, confidence, held_by: heldBy,
    snapshot_bar_close_ms: snap.bar_close_ms, age_ms: finite(closeMs) ? closeMs - snap.bar_close_ms : null,
    inputs: { action, pattern: snap.ob?.pattern ?? null, boosts, passes, caution, mtf_aligned: snap.mtf?.aligned ?? null, regime_tag: snap.mtf?.regime_tag ?? null, trend_5m: t5, rel_vol_ok: relVol, sd_confirmed: sd, noise_5m: noise, veto_side: snap.veto_side ?? null, hard_blocks: hard.slice(0, 8) },
    summary: `${words.join("; ")}.`.slice(0, 400)
  };
}

/** The stored ring ([] when absent or unreadable). Never throws. */
export async function readAlWitnessRing(env) {
  try {
    const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(AL_WITNESS_SNAPSHOT_KEY)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** The card's reading at the decision that closed at `closeMs` (one KV read; "off" reads nothing and returns null). */
export async function readAlWitness(env, { closeMs } = {}) {
  if (alWitnessMode(env) === "off") return null;
  return alWitnessReading(alWitnessSnapshotAt(await readAlWitnessRing(env), closeMs), { closeMs });
}

/** Pure: the witness card of a reading (the shape of src/decision-engine.mjs witnessCards), or null when unavailable. */
export function alWitnessCard(reading, { weight = AL_WITNESS_WEIGHT } = {}) {
  if (!reading?.available || !finite(reading.lean)) return null;
  return {
    key: AL_WITNESS_KEY, label: "Algo Labs (5m)", role: "Algo Labs' 5m order-block volume evaluation at the last closed 5m bar", weight: r4(Math.min(weight, AL_WITNESS_WEIGHT_CAP)),
    available: true, stale: false, lean: reading.lean, side: sideOf(reading.lean),
    decision: sideWord(reading.dir) && reading.basis !== "held" ? sideWord(reading.dir) : "WAIT", confidence: reading.confidence,
    summary: reading.summary, at: new Date(reading.snapshot_bar_close_ms).toISOString()
  };
}

/**
 * Pure: the weight the other cards count with before the card joins, as quorumOf counts it: available, not stale, with a
 * lean and not quorum: false; a composite (TECHNICAL, MACRO) at its weight times the shares of its counting parts.
 */
export function countingWeightOf(cards) {
  let total = 0;
  for (const c of cards || []) {
    if (!c || c.key === AL_WITNESS_KEY || !c.available || c.stale || !finite(c.lean) || c.quorum === false || !finite(c.weight)) continue;
    const parts = compositeQuorumParts(c);
    total += parts && parts.length ? parts.reduce((a, [, w0]) => a + w0, 0) : c.weight;
  }
  return total;
}

/**
 * Pure: the cards with the Algo Labs card in, every other card's weight times (1 - w); the cards as they are without one.
 * w is the card's own share, never above AL_WITNESS_WEIGHT_CAP. The owner's bound is on the share of the weight in force
 * ("w <= 0.10"), and the weights in force sum below 1 when a witness or a composite part is missing, so the card's weight
 * is w times the others' counting weight S: with the others at (1 - w) S its share of the counting total is exactly w
 * (before the per-card age decay and Aether's discounts, which only lower a weight). A card already there is replaced.
 */
export function withAlWitness(cards, card) {
  const w = Math.min(Number(card?.weight), AL_WITNESS_WEIGHT_CAP);
  if (!card || !(w > 0 && w < 1)) return cards;
  const others = (cards || []).filter((c) => c?.key !== AL_WITNESS_KEY);
  const S = countingWeightOf(others);
  if (!(S > 0)) return cards;
  return [...others.map((c) => ({ ...c, weight: finite(c.weight) ? r4(c.weight * (1 - w)) : c.weight })), { ...card, weight: r4(w * S), share_cap: w }];
}

const slimQ = (q) => (q ? { score: q.score ?? null, bias: q.bias ?? null, long_share: q.long_share ?? null, short_share: q.short_share ?? null, witnesses: q.witnesses ?? null, weight: q.weight ?? null } : null);

/**
 * Pure: decision.al_witness (record and on; null when off). `without` / `withIt`: the quorum without and with the card
 * (record: `without` is the decision's own; on: `withIt` is). `replay`: the replayed stances ({ without, with }) under
 * the witness tuner's deterministic rule, when given. Price-free.
 */
export function alWitnessStamp({ mode, reading = null, card = null, without = null, withIt = null, replay = null } = {}) {
  if (!mode || mode === "off") return null;
  const r = reading ?? UNAVAILABLE("no_snapshot");
  const counted = Boolean(card);
  const wouldChange = Boolean(counted && replay?.without && replay?.with && replay.without !== replay.with);
  return {
    schema: AL_WITNESS_SCHEMA, mode, rule: AL_WITNESS_RULE_TOKEN,
    available: Boolean(r.available), counted, applied: mode === "on" && counted,
    snapshot_bar_close: finite(r.snapshot_bar_close_ms) ? new Date(r.snapshot_bar_close_ms).toISOString() : null,
    age_s: finite(r.age_ms) ? Math.round(r.age_ms / 1000) : null,
    // The weight the card has ("on") or would have ("record"); 0 when there is no card. The others' factor is 1 - w.
    weight: counted ? card.weight : 0, share: counted ? (card.share_cap ?? card.weight) : 0, weight_cap: AL_WITNESS_WEIGHT_CAP, others_factor: counted ? r4(1 - (card.share_cap ?? card.weight)) : 1,
    weight_in_effect: mode === "on" && counted ? card.weight : 0,
    basis: r.basis ?? null, why: r.why ?? null, lean: r.lean ?? null, side: sideOf(r.lean), confidence: r.confidence ?? null, held_by: r.held_by ?? [],
    decision: card?.decision ?? null, summary: r.summary ?? null, inputs: r.inputs ?? null,
    quorum_without: slimQ(without), quorum_with: slimQ(withIt),
    ...(replay ? { replay: { without: replay.without ?? null, with: replay.with ?? null }, would_change: wouldChange } : {})
  };
}
