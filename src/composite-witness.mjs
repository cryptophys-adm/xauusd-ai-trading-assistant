// SW2 (owner 2026-12-06): the composite witness cards. "macro adalah suara dari fundamental dan trend tf diganti technical
// sekarang suara gabungan dari trend tf dan semua technical": Macro is the single fundamental voice (the dollar and yields,
// the economic calendar, the news; the Macro War Room as its narrative, not counted) and Technical the single rule-based
// chart-reading voice. Each part keeps its own weight key, tuned by Aether, and is read by the quorum at its own share of
// the card's weight, its own age and its own discount (the SW1b pattern, src/macro-witness.mjs). The record shape is
// src/witness-parts.d.mts. Live, no switch; witness_rule "sw2". Rollback: revert the PR.

/** The per-witness ceiling (doctrine: at most 0.3 each): a composite card's counted weight never exceeds it. */
export const CARD_MAX_WEIGHT = 0.28;
/** A part's own weight floor (the card's own floor is the per-witness one). */
export const PART_MIN_WEIGHT = 0.005;

/** The Macro card's parts: name -> its weight key. The room is the narrative: context, never counted. */
export const MACRO_PARTS = Object.freeze({ drivers: "MACRO_DRIVERS", calendar: "MACRO_CALENDAR", news: "NEWS", room: "MACRO" });
export const MACRO_CONTEXT_PARTS = Object.freeze(["room"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => Math.round(v * 10000) / 10000;
const LEAN = 0.15;
export const sideOf = (v) => (!isNum(v) || Math.abs(v) < LEAN ? "NEUTRAL" : v > 0 ? "BULLISH" : "BEARISH");

/**
 * Pure: one part as the record keeps it. `input` is { lean, available, stale, at, reason, tf, tf_leans, refs, context }; `weight`
 * is its weight key's value in the set in force.
 */
export function partOf(key, weight, input = {}) {
  const lean = isNum(input.lean) ? r2(Math.max(-1, Math.min(1, input.lean))) : null;
  const context = input.context === true;
  const status = context ? "context" : input.stale === true ? "stale" : lean == null || input.available === false ? "absent" : "fresh";
  const counts = !context && status === "fresh" && isNum(weight) && weight > 0;
  return {
    lean, side: sideOf(lean), weight: counts ? r4(weight) : 0, share: 0, status, counts, at: input.at ?? null,
    reason: String(input.reason ?? "").slice(0, 300), tf: Array.isArray(input.tf) ? input.tf : [],
    ...(input.tf_leans ? { tf_leans: input.tf_leans } : {}), refs: Array.isArray(input.refs) ? input.refs : [], key,
    ...(isNum(input.confidence) ? { confidence: input.confidence } : {}), ...(input.as_of ? { as_of: input.as_of } : {}),
    ...(context && isNum(weight) ? { stored_weight: r4(weight) } : {})
  };
}

/**
 * Pure: a composite card from its parts ({ name: part } from partOf). Its weight is the sum of the counting parts' weights,
 * capped at CARD_MAX_WEIGHT (the parts scaled down in proportion); its lean the weight-blended mean of the counting parts.
 * With no part counting the card does not count (available while some part is there, stale while one is stale).
 */
export function compositeCard({ key, label, role, parts, summary = null, extra = {} }) {
  const entries = Object.entries(parts);
  const on = entries.filter(([, p]) => p.counts);
  let W = on.reduce((s, [, p]) => s + p.weight, 0);
  if (W > CARD_MAX_WEIGHT) {
    const f = CARD_MAX_WEIGHT / W;
    for (const [, p] of on) p.weight = r4(p.weight * f);
    W = on.reduce((s, [, p]) => s + p.weight, 0);
  }
  for (const [, p] of on) p.share = W > 0 ? p.weight / W : 0;
  const lean = W > 0 ? r2(on.reduce((s, [, p]) => s + p.share * p.lean, 0)) : null;
  const available = entries.some(([, p]) => p.status !== "absent" && p.status !== "context");
  const ats = on.map(([, p]) => p.at).filter(Boolean).sort();
  return {
    key, label, role, weight: r4(W), available: available && (W > 0 || entries.some(([, p]) => p.status === "stale")),
    stale: W === 0 && entries.some(([, p]) => p.status === "stale"), lean, side: sideOf(lean), counts: W > 0,
    decision: null, confidence: null, summary: summary ?? (on.length ? on.map(([n, p]) => `${n} ${p.lean > 0 ? "+" : ""}${p.lean}`).join(", ") : "no part counts"),
    at: ats.at(-1) ?? null, parts, ...extra
  };
}

/**
 * Pure: the parts the quorum reads for a composite card: [[discount key, weight, lean, part]] for each counting part. Null for a
 * card without composite parts. A card written by SW1b ({ room, drivers } with `share`, no `counts`) reads the same way.
 */
export function compositeQuorumParts(c) {
  if (!c?.parts || typeof c.parts !== "object" || !isNum(c.weight)) return null;
  const out = [];
  for (const [name, p] of Object.entries(c.parts)) {
    if (!p || p.counts === false || !isNum(p.share) || p.share <= 0 || !isNum(p.lean)) continue;
    out.push([p.key ?? (name === "room" ? "MACRO" : name === "drivers" ? "MACRO_DRIVERS" : name), c.weight * p.share, p.lean, p]);
  }
  return out;
}

/** The calendar part's weight (owner: "Bobotnya sekitar 2% nanti dituning oleh aether"). */
export const MACRO_CALENDAR_WEIGHT = 0.02;

/**
 * Pure: a weight set as SW2 reads it (orchestrator 2026-12-06: the stored-set fold lives in code, no write to the stored
 * state). From a set stored before SW2:
 *   - MACRO (the room, context only since SW2) adds to MACRO_DRIVERS: the room's weight goes to the hard data;
 *   - CALENDAR retires as a card: MACRO_CALENDAR takes MACRO_CALENDAR_WEIGHT and the rest of CALENDAR's weight is spread over
 *     every other witness in proportion to its weight (MACRO_CALENDAR stays exactly 0.02), so the sum is kept;
 * every other key keeps its stored value. A set that already holds MACRO_CALENDAR, or that holds neither MACRO_DRIVERS nor
 * CALENDAR (the base set), is returned as it is.
 */
export function sw2Weights(w) {
  if (!w || typeof w !== "object" || Array.isArray(w) || "MACRO_CALENDAR" in w || !("MACRO_DRIVERS" in w || "CALENDAR" in w)) return w;
  const num = (k) => (isNum(w[k]) ? w[k] : 0);
  const out = {};
  for (const [k, v] of Object.entries(w)) {
    if (k === "MACRO" || k === "CALENDAR") continue;
    out[k] = k === "MACRO_DRIVERS" ? num("MACRO_DRIVERS") + num("MACRO") : v;
  }
  if (!("MACRO_DRIVERS" in out) && isNum(w.MACRO)) out.MACRO_DRIVERS = w.MACRO;
  const cal = isNum(w.CALENDAR) ? w.CALENDAR : MACRO_CALENDAR_WEIGHT;
  const freed = cal - MACRO_CALENDAR_WEIGHT;
  const rest = Object.values(out).reduce((s, v) => s + (isNum(v) ? v : 0), 0);
  const f = rest > 0 ? 1 + freed / rest : 1;
  const res = {};
  for (const [k, v] of Object.entries(out)) res[k] = isNum(v) ? r4(v * f) : v;
  res.MACRO_CALENDAR = MACRO_CALENDAR_WEIGHT;
  // The rounding residual (to 4 decimals) to MACRO_DRIVERS, the key the fold made (equal weights stay equal), so the set still
  // sums to its stored total.
  const total = Object.values(w).reduce((s, v) => s + (isNum(v) ? v : 0), 0);
  const drift = r4(total - Object.values(res).reduce((s, v) => s + (isNum(v) ? v : 0), 0));
  if (drift && isNum(res.MACRO_DRIVERS)) res.MACRO_DRIVERS = r4(res.MACRO_DRIVERS + drift);
  return res;
}

/**
 * Pure: a stored card as per-key witness cards ({ key, lean, available, stale, at, context }) for the tuner's replay: an SW2
 * composite card by its parts' keys, an SW1b MACRO card ({ room, drivers }) as MACRO and MACRO_DRIVERS, a record's CALENDAR card
 * (before SW2) as the calendar part's key; any other card as it is.
 */
export function splitComposite(c) {
  if (c?.key === "CALENDAR") return [{ ...c, key: "MACRO_CALENDAR" }];
  if (!c?.parts || typeof c.parts !== "object") return [c];
  return Object.entries(c.parts).map(([name, p]) => {
    const key = p?.key ?? (name === "room" ? "MACRO" : name === "drivers" ? "MACRO_DRIVERS" : name);
    const context = p?.status === "context" || key === "MACRO";
    const available = p?.status ? p.status !== "absent" && p.status !== "context" : Boolean(p?.available);
    return { key, label: key, lean: isNum(p?.lean) ? p.lean : null, available: context ? isNum(p?.lean) : available, stale: p?.status ? p.status === "stale" : Boolean(p?.stale), at: p?.at ?? null, context, weight: null };
  });
}

/**
 * Pure: the Macro card rebuilt from per-key cards (splitComposite's, each with its weight in the set replayed): the cards keyed
 * MACRO_DRIVERS, MACRO_CALENDAR, NEWS and MACRO (the room, context) become its parts; every other card stays. Without any of
 * them the cards are returned as they are.
 */
export function assembleMacro(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const keys = new Set(Object.values(MACRO_PARTS));
  if (!list.some((c) => keys.has(c?.key))) return list;
  const by = (k) => list.find((c) => c?.key === k) ?? null;
  const part = (name) => {
    const c = by(MACRO_PARTS[name]);
    return partOf(MACRO_PARTS[name], c?.weight ?? 0, c ? { lean: c.lean, available: c.available !== false && isNum(c.lean), stale: c.stale === true, at: c.at ?? null, context: name === "room" } : { lean: null, available: false, context: name === "room" });
  };
  const card = compositeCard({ key: "MACRO", label: "Macro", role: "the fundamental voice", parts: { drivers: part("drivers"), calendar: part("calendar"), news: part("news"), room: part("room") } });
  const out = [];
  let placed = false;
  for (const c of list) {
    if (keys.has(c?.key)) { if (!placed) { out.push(card); placed = true; } continue; }
    out.push(c);
  }
  return out;
}

/**
 * The composite cards' weight keys (the room weighs nothing and is not a key of the sets). A part key's own floor is
 * PART_MIN_WEIGHT; the per-witness bounds (WITNESS_MIN to WITNESS_MAX) apply to the card, the sum of its parts (orchestrator
 * 2026-12-06: "WITNESS_MIN and WITNESS_MAX (0.28) apply at card level").
 */
export const COMPOSITE_GROUPS = Object.freeze({ MACRO: Object.freeze(["MACRO_DRIVERS", "MACRO_CALENDAR", "NEWS"]), TECHNICAL: Object.freeze(["TREND_TF", "KEY_LEVELS", "REGIME", "SESSION"]) });
export const PART_KEYS = Object.freeze(Object.values(COMPOSITE_GROUPS).flat());
/** Pure: the floor of a weight key: PART_MIN_WEIGHT for a part key, else `min`. */
export const keyFloor = (k, min) => (PART_KEYS.includes(k) ? PART_MIN_WEIGHT : min);
/** Pure: why a set's composite cards break the per-witness bounds (empty when inside): "card_bounds:MACRO". */
export function compositeBoundsProblems(w, { min, max }) {
  const out = [];
  for (const [card, keys] of Object.entries(COMPOSITE_GROUPS)) {
    if (!keys.every((k) => isNum(w?.[k]))) continue;
    const s = keys.reduce((t, k) => t + w[k], 0);
    if (s < min - 1e-9 || s > max + 1e-9) out.push(`card_bounds:${card}`);
  }
  return out;
}
