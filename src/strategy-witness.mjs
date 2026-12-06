// SW1 (owner 2026-12-06: "keluarkan dan distribusi ke masing masing TF"): the STRATEGY witness card leaves the quorum and
// its weight goes to the four timeframe rooms (D1, H4, H1, M15) in proportion to their own weights.
//
// Evidence (read-only D1 study, 952 engine decisions, 22 Nov to 4 Dec): the STRATEGY lean correlated 0.90 with the weighted
// lean of the D1/H4/H1/M15 rooms and agreed in sign 457/457; without it no BUY or SELL lost the quorum. It counted the rooms
// twice. Only the card's vote leaves: the strategy engine (buildStrategy) and everything that reads it (guardrailsFor,
// planForDirection, agentContext, decide's fallback, pickStrategy's alignment) are untouched, and the council still sees the
// card (counts: false).
//
// STRATEGY_WITNESS_MODE: off | record | on; code default off, wrangler record.
//   off     today's quorum, byte for byte;
//   record  the live quorum and decision unchanged; the decision gains strategy_witness (price-free): the quorum "on" would
//           read (alt) and whether each side's quorum check would then hold (guardrailsFor's rule at the mode's thresholds);
//   on      the STRATEGY card stays in the witnesses with counts: false and is left out of the quorum; each TF card's weight
//           becomes w_tf x (1 + w_S / sum of the four TF weights), applied to the effective weights (after the tuned set,
//           POSITIONING, MIZAN, the scalp horizon cap and the MSS witness), so the total weight is unchanged. A missing or
//           stale room is left to the quorum's own renormalisation.

export const STRATEGY_WITNESS_MODES = Object.freeze(["off", "record", "on"]);
/** STRATEGY_WITNESS_MODE: "off" unless "record" or "on". */
export function strategyWitnessMode(env) {
  const v = String(env?.STRATEGY_WITNESS_MODE ?? "").trim().toLowerCase();
  return STRATEGY_WITNESS_MODES.includes(v) ? v : "off";
}

/** The timeframe rooms that take the STRATEGY weight. */
export const TF_WITNESS_KEYS = Object.freeze(["D1", "H4", "H1", "M15"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => Math.round(v * 10000) / 10000;
const r2 = (v) => Math.round(v * 100) / 100;

/** Pure: the STRATEGY card's effective weight in `cards` (0 without the card or a weight). */
export function strategyWeightOf(cards) {
  const s = (cards || []).find((c) => c?.key === "STRATEGY");
  return isNum(s?.weight) && s.weight > 0 ? s.weight : 0;
}

/**
 * Pure: the cards with the STRATEGY card out of the quorum (counts: false, quorum: false; it stays for the council) and its
 * weight spread over the four TF cards by their own weights. Without a STRATEGY card the cards are returned as they are;
 * without TF weight the STRATEGY card is still left out (nothing to spread to).
 */
export function withoutStrategyWitness(cards) {
  const list = Array.isArray(cards) ? cards : [];
  if (!list.some((c) => c?.key === "STRATEGY")) return cards;
  const wS = strategyWeightOf(list);
  const tfSum = list.filter((c) => TF_WITNESS_KEYS.includes(c?.key) && isNum(c.weight)).reduce((s, c) => s + c.weight, 0);
  const factor = wS > 0 && tfSum > 0 ? 1 + wS / tfSum : 1;
  return list.map((c) => {
    if (c?.key === "STRATEGY") return { ...c, counts: false, quorum: false };
    if (factor !== 1 && TF_WITNESS_KEYS.includes(c?.key) && isNum(c.weight)) return { ...c, weight: r4(c.weight * factor) };
    return c;
  });
}

/** Pure: whether a side's quorum check holds (guardrailsFor's rule: share above quorum_min, or a lean of at least `lean` with the larger share). */
export function quorumMet(q, dir, { quorum_min, lean }) {
  const share = dir > 0 ? q?.long_share : q?.short_share;
  const opposing = dir > 0 ? q?.short_share : q?.long_share;
  const s = isNum(share) ? share : 0, o = isNum(opposing) ? opposing : 0;
  return s > quorum_min || (dir * (isNum(q?.score) ? q.score : 0) >= lean && s > o);
}

/** Pure: decision.strategy_witness (price-free): { mode, w_strategy, alt: { score, long_share, short_share, long_met, short_met } }. */
export function strategyWitnessRecord({ mode, wStrategy, alt, thresholds }) {
  return {
    mode,
    w_strategy: isNum(wStrategy) ? r4(wStrategy) : 0,
    alt: {
      score: isNum(alt?.score) ? r2(alt.score) : null,
      long_share: isNum(alt?.long_share) ? alt.long_share : 0,
      short_share: isNum(alt?.short_share) ? alt.short_share : 0,
      long_met: quorumMet(alt, 1, thresholds),
      short_met: quorumMet(alt, -1, thresholds)
    }
  };
}
