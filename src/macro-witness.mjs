// SW1b (owner 2026-12-06, ~01:40Z: "kompromikan sebagai witness dan evidencenya di fundamental"): the Macro War Room and
// the dollar-and-yields witness (MACRO_DRIVERS) are one witness, key MACRO. The room's Dollar and Rates analysts read the
// same DXY and US 10-year that macroDriversLean computes from, so the two cards counted the same evidence twice.
//
// One card, "Macro" ("macro room + dollar and yields"), at the weight of both: w_MACRO + w_MACRO_DRIVERS of the weights in
// force (the B-11 set 0.0315 + 0.0237 = 0.0552; the live tuned set of 2026-12-04 0.0383 + 0.112 = 0.1503; the base set has
// no MACRO_DRIVERS and its MACRO card is left as it is). The weight sets keep a key per part (MACRO the room's, MACRO_DRIVERS
// the dollar and yields'; the tuner and Aether tune each), so every stored or tuned set keeps its own split.
// Its lean is the weight-blended mean of the parts that count (available, not stale, a lean): with one part out the other
// carries the full combined weight; with both out the card does not count. The quorum reads each part at its own share of
// the card's weight, its own age (the room's `at`) and its own analytics discount (keyed MACRO and MACRO_DRIVERS as
// before), so with both parts counting the quorum score is today's; only the per-card |lean| >= LEAN share test and the
// one-part-out cases differ. The parts stay on the card (`parts`) for the council and for Fundamental > Macro Room.
// Live, no switch (as SW1). Rollback: revert the PR.
//
// Stored history is not migrated: a record from before SW1b holds the two cards and merges on replay (withMergedMacro); the
// tuner's replay splits a merged card into its parts (splitMacroCard), weighs each by its key and merges them again.

export const MACRO_KEY = "MACRO";
export const MACRO_DRIVERS_KEY = "MACRO_DRIVERS";
export const MACRO_LABEL = "Macro";
export const MACRO_ROLE = "macro room + dollar and yields";
/** The B-11 split of the merged weight (0.0315 room : 0.0237 dollar and yields), used when a set holds only the merged MACRO. */
export const MACRO_PART_PRIORS = Object.freeze({ room: 0.0315, drivers: 0.0237 });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => Math.round(v * 10000) / 10000;
const LEAN = 0.15;
const sideOf = (v) => (!isNum(v) || Math.abs(v) < LEAN ? "NEUTRAL" : v > 0 ? "BULLISH" : "BEARISH");
const counts = (c) => Boolean(c) && c.available === true && c.stale !== true && isNum(c.lean);

/**
 * Pure: the room's and the drivers' own weights out of a weight set: a set that still holds MACRO_DRIVERS gives its own
 * split (every B-11 and tuned set); a set with only MACRO splits it by MACRO_PART_PRIORS. Null without a MACRO weight.
 */
export function macroPartWeights(W) {
  if (isNum(W?.[MACRO_DRIVERS_KEY])) return isNum(W?.[MACRO_KEY]) ? { room: W[MACRO_KEY], drivers: W[MACRO_DRIVERS_KEY] } : null;
  if (!isNum(W?.[MACRO_KEY])) return null;
  const all = MACRO_PART_PRIORS.room + MACRO_PART_PRIORS.drivers;
  return { room: (W[MACRO_KEY] * MACRO_PART_PRIORS.room) / all, drivers: (W[MACRO_KEY] * MACRO_PART_PRIORS.drivers) / all };
}

/**
 * Pure: the one MACRO card from the room's card and the drivers' card (each as the engine built them before SW1b, with its
 * own weight). `driversAsOf` is the drivers' input time when known.
 */
export function mergeMacroCards(room, drivers, { driversAsOf = null } = {}) {
  const wR = isNum(room?.weight) ? room.weight : 0, wD = isNum(drivers?.weight) ? drivers.weight : 0;
  const W = wR + wD;
  const rOn = counts(room) && wR > 0, dOn = counts(drivers) && wD > 0;
  const on = (rOn ? wR : 0) + (dOn ? wD : 0);
  const shareR = on > 0 && rOn ? wR / on : 0, shareD = on > 0 && dOn ? wD / on : 0;
  const lean = on > 0 ? r2((rOn ? shareR * room.lean : 0) + (dOn ? shareD * drivers.lean : 0)) : null;
  const available = Boolean(room?.available || drivers?.available);
  const summary = [room?.summary, drivers?.summary ? `Dollar and yields: ${drivers.summary}` : null].filter(Boolean).join(" | ").slice(0, 600) || null;
  return {
    key: MACRO_KEY, label: MACRO_LABEL, role: MACRO_ROLE, weight: r4(W),
    available: available && (on > 0 || Boolean(room?.stale || drivers?.stale)), stale: on === 0 && available, lean, side: sideOf(lean),
    decision: room?.decision ?? null, confidence: room?.confidence ?? null, summary, at: room?.at ?? null,
    parts: {
      room: { lean: room?.lean ?? null, confidence: room?.confidence ?? null, stale: Boolean(room?.stale), at: room?.at ?? null, available: Boolean(room?.available), share: shareR, weight: r4(wR), summary: room?.summary ?? null },
      drivers: { lean: drivers?.lean ?? null, stale: Boolean(drivers?.stale), as_of: driversAsOf ?? drivers?.as_of ?? null, summary: drivers?.summary ?? null, available: Boolean(drivers?.available), share: shareD, weight: r4(wD) }
    }
  };
}

/**
 * Pure: cards with the MACRO and MACRO_DRIVERS cards merged into one MACRO card at the MACRO card's place (a stored record
 * from before SW1b, or the engine's own cards). Without a MACRO_DRIVERS card the cards are returned as they are.
 */
export function withMergedMacro(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const drv = list.find((c) => c?.key === MACRO_DRIVERS_KEY);
  if (!drv) return cards;
  const room = list.find((c) => c?.key === MACRO_KEY) ?? null;
  const merged = mergeMacroCards(room, drv);
  const out = [];
  for (const c of list) {
    if (c?.key === MACRO_DRIVERS_KEY) { if (!room) out.push(merged); continue; }
    out.push(c?.key === MACRO_KEY ? merged : c);
  }
  return out;
}

/**
 * Pure: a merged MACRO card back into the room's and the drivers' cards (their leans, availability, staleness and the room's
 * age), each at its own part weight; any other card as [card]. The tuner's replay gives each its arm's weight and merges.
 */
export function splitMacroCard(c) {
  if (c?.key !== MACRO_KEY || !c.parts) return [c];
  const r = c.parts.room ?? {}, d = c.parts.drivers ?? {};
  return [
    { key: MACRO_KEY, label: "Macro room", available: Boolean(r.available), stale: Boolean(r.stale), lean: r.lean ?? null, decision: c.decision ?? null, confidence: r.confidence ?? null, summary: r.summary ?? null, at: r.at ?? null, weight: r.weight ?? null },
    { key: MACRO_DRIVERS_KEY, label: "Macro drivers", available: Boolean(d.available), stale: Boolean(d.stale), lean: d.lean ?? null, summary: d.summary ?? null, as_of: d.as_of ?? null, at: null, weight: d.weight ?? null }
  ];
}

/**
 * Pure: the parts the quorum reads for a merged card: [[discount key, weight, lean, part]] for each part that counts. Null
 * for any other card (the quorum reads it whole).
 */
export function macroQuorumParts(c) {
  if (c?.key !== MACRO_KEY || !c.parts || !isNum(c.weight)) return null;
  const out = [];
  for (const [k, p] of [[MACRO_KEY, c.parts.room], [MACRO_DRIVERS_KEY, c.parts.drivers]]) {
    if (p && isNum(p.share) && p.share > 0 && isNum(p.lean)) out.push([k, c.weight * p.share, p.lean, p]);
  }
  return out;
}
