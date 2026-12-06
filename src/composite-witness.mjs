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
/**
 * The Technical card's parts (owner 2026-12-06: "sertakan agent technical yang ada di group technical analysis"; TECHNICAL =
 * TREND_TF + KEY_LEVELS + REGIME + SESSION and every reading of the Technical nav group): name -> its weight key. Zones and
 * the key levels are one part (the same source, zone-readings), on the KEY_LEVELS key.
 */
export const TECHNICAL_PARTS = Object.freeze({ trend_tf: "TREND_TF", zones: "KEY_LEVELS", regime: "REGIME", session: "SESSION", structure: "TECH_STRUCTURE", liquidity: "TECH_LIQUIDITY", amd: "TECH_AMD", patterns: "TECH_PATTERNS", harmonics: "TECH_HARMONICS" });
/** A new Technical part's starting weight (each of structure, zones, liquidity, amd, patterns, harmonics; owner: the card stays). */
export const TECH_NEW_PART_WEIGHT = 0.01;
const TECH_NEW_KEYS = Object.freeze(["TECH_STRUCTURE", "TECH_LIQUIDITY", "TECH_AMD", "TECH_PATTERNS", "TECH_HARMONICS"]);
const TECH_OLD_KEYS = Object.freeze(["TREND_TF", "KEY_LEVELS", "REGIME", "SESSION"]);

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
 * Pure (SW2 addendum 5, src/technical-exclusions.mjs): a part whose objects all vote via Strategy agents (one object, one
 * vote): status "voted_elsewhere", it does not count, its refs kept (each marked excluded_by) for the UI to draw.
 */
export function votedElsewhere(part, agent) {
  return { ...part, lean: null, side: sideOf(null), weight: 0, share: 0, status: "voted_elsewhere", counts: false, voted_elsewhere: String(agent) };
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
    // Rounded down to 4 decimals, so the scaled parts never sum past the cap (rounding to nearest could give 0.2802).
    for (const [, p] of on) p.weight = Math.floor(p.weight * f * 10000 + 1e-9) / 10000;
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
  return sw2TechnicalWeights(sw2MacroWeights(w));
}

/**
 * Pure: the Technical card's keys in a set (SW2 addendum, orchestrator 2026-12-06): the card keeps its total; the six new parts
 * start at TECH_NEW_PART_WEIGHT each (structure, liquidity, amd, patterns, harmonics on keys of their own, zones on KEY_LEVELS,
 * merged with the key levels), funded by scaling TREND_TF, KEY_LEVELS, REGIME and SESSION by (T - 0.06) / T. A set that already
 * holds TECH_STRUCTURE, or lacks one of the four, is returned as it is.
 */
export function sw2TechnicalWeights(w) {
  if (!w || typeof w !== "object" || Array.isArray(w) || "TECH_STRUCTURE" in w || !TECH_OLD_KEYS.every((k) => isNum(w[k]))) return w;
  const T = TECH_OLD_KEYS.reduce((t, k) => t + w[k], 0), add = 6 * TECH_NEW_PART_WEIGHT;
  if (!(T > add)) return w;
  const f = (T - add) / T, out = {};
  for (const [k, v] of Object.entries(w)) out[k] = TECH_OLD_KEYS.includes(k) ? r4(v * f) : v;
  out.KEY_LEVELS = r4(out.KEY_LEVELS + TECH_NEW_PART_WEIGHT);
  for (const k of TECH_NEW_KEYS) out[k] = TECH_NEW_PART_WEIGHT;
  // Keep the card's total exact (to 4 decimals): the rounding residual to KEY_LEVELS.
  const drift = r4(T - [...TECH_OLD_KEYS, ...TECH_NEW_KEYS].reduce((t, k) => t + out[k], 0));
  if (drift) out.KEY_LEVELS = r4(out.KEY_LEVELS + drift);
  return out;
}

/** Pure: the Macro card's keys in a set (the first SW2 step; see sw2Weights). */
export function sw2MacroWeights(w) {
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
    return { key, label: key, lean: isNum(p?.lean) ? p.lean : null, available: context ? isNum(p?.lean) : available, stale: p?.status ? p.status === "stale" : Boolean(p?.stale), at: p?.at ?? null, context, weight: isNum(p?.weight) ? p.weight : null };
  });
}

/**
 * Pure: a composite card rebuilt from per-key cards (splitComposite's, each with its weight in the set replayed): the cards
 * keyed by `partsMap`'s keys become its parts (`context` names the parts that never count); every other card stays. Without
 * any of them the cards are returned as they are.
 */
export function assembleComposite(cards, { key, label, role, partsMap, context = [] }) {
  const list = Array.isArray(cards) ? cards : [];
  const keys = new Set(Object.values(partsMap));
  if (!list.some((c) => keys.has(c?.key))) return list;
  const by = (k) => list.find((c) => c?.key === k) ?? null;
  const parts = {};
  for (const [name, k] of Object.entries(partsMap)) {
    const c = by(k);
    parts[name] = partOf(k, c?.weight ?? 0, c ? { lean: c.lean, available: c.available !== false && isNum(c.lean), stale: c.stale === true, at: c.at ?? null, context: context.includes(name) } : { lean: null, available: false, context: context.includes(name) });
  }
  const card = compositeCard({ key, label, role, parts });
  const out = [];
  let placed = false;
  for (const c of list) {
    if (keys.has(c?.key)) { if (!placed) { out.push(card); placed = true; } continue; }
    out.push(c);
  }
  return out;
}
/** Pure: the Macro card rebuilt from per-key cards (assembleComposite). */
export const assembleMacro = (cards) => assembleComposite(cards, { key: "MACRO", label: "Macro", role: "the fundamental voice", partsMap: MACRO_PARTS, context: [...MACRO_CONTEXT_PARTS] });
/** Pure: the Technical card rebuilt from per-key cards (assembleComposite). */
export const assembleTechnical = (cards) => assembleComposite(cards, { key: "TECHNICAL", label: "Technical", role: "the rule-based chart-reading voice", partsMap: TECHNICAL_PARTS });

/**
 * The composite cards' weight keys (the room weighs nothing and is not a key of the sets). A part key's own floor is
 * PART_MIN_WEIGHT; the per-witness bounds (WITNESS_MIN to WITNESS_MAX) apply to the card, the sum of its parts (orchestrator
 * 2026-12-06: "WITNESS_MIN and WITNESS_MAX (0.28) apply at card level").
 */
export const COMPOSITE_GROUPS = Object.freeze({ MACRO: Object.freeze(["MACRO_DRIVERS", "MACRO_CALENDAR", "NEWS"]), TECHNICAL: Object.freeze(Object.values(TECHNICAL_PARTS)) });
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

/**
 * Pure: the witness under `key` as a card ({ key, lean, available, stale, weight }): the card itself, or (SW2) the part of a
 * composite card that carries that key (TREND_TF in the Technical card, NEWS in the Macro card), or null. For readers that
 * looked a witness up by key before SW2 (room-waive's TREND_TF).
 */
export function witnessByKey(cards, key) {
  const list = Array.isArray(cards) ? cards : [];
  const card = list.find((c) => c?.key === key);
  if (card) return card;
  for (const c of list) {
    for (const p of Object.values(c?.parts ?? {})) {
      if (p?.key === key) return { key, lean: p.lean ?? null, available: p.status ? p.status !== "absent" && p.status !== "context" : p.available !== false, stale: p.status === "stale", weight: p.weight ?? 0, at: p.at ?? null };
    }
  }
  return null;
}

// ---------------------------------------------------------------- the read path (GET /api/decision/parts)
const PART_FIELDS = Object.freeze(["lean", "side", "weight", "share", "status", "counts", "at", "reason", "tf", "tf_leans", "refs", "key", "voted_elsewhere", "impacts", "n_releases", "n_consensus", "inputs", "confidence", "as_of", "stored_weight"]);
const REF_FIELDS = Object.freeze(["view", "tf", "id", "event", "bar_time", "sweep_time", "phase", "session", "date", "status", "stage", "role", "lean", "excluded_by"]);
const CARD_FIELDS = Object.freeze(["key", "label", "role", "weight", "available", "stale", "lean", "side", "counts", "summary", "at", "confluence"]);
const pick = (o, fields) => Object.fromEntries(fields.filter((f) => o?.[f] !== undefined).map((f) => [f, o[f]]));
/** Pure: a composite card as the read path serves it: the listed fields only (ids, words, leans, weights; never a price). */
export function slimCompositeCard(card) {
  if (!card || !card.parts || typeof card.parts !== "object") return null;
  const parts = Object.fromEntries(Object.entries(card.parts).map(([n, p]) => [n, { ...pick(p, PART_FIELDS), refs: (Array.isArray(p?.refs) ? p.refs : []).map((r) => pick(r, REF_FIELDS)) }]));
  return { ...pick(card, CARD_FIELDS), counts: card.counts === true || (card.counts !== false && card.available === true && card.stale !== true && Number(card.weight) > 0), parts };
}
/**
 * Pure (SW2, viewer-safe): the latest decision's Macro and Technical cards with their parts, for the panels Fundamental >
 * Analysis and Technical > Analysis (owner 2026-12-06: "breakdownnya harus ditampilkan di panel baru"). Null without a
 * decision; a card the record does not hold (a decision before SW2) is null.
 */
export function decisionPartsOf(decision) {
  if (!decision || typeof decision !== "object") return null;
  const cards = Array.isArray(decision.witnesses) ? decision.witnesses : [];
  const card = (key) => slimCompositeCard(cards.find((c) => c?.key === key && c.parts) ?? null);
  return { decision_key: decision.decision_key ?? null, bar_close: decision.bar_close ?? null, witness_rule: decision.witness_rule ?? null, macro: card("MACRO"), technical: card("TECHNICAL") };
}
