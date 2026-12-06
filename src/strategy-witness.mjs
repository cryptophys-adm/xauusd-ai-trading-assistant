// SW1 (owner 2026-12-06: "keluarkan dan distribusi ke masing masing TF"): the STRATEGY witness card leaves the quorum and
// its weight goes to the four timeframe rooms (D1, H4, H1, M15) in proportion to their own weights.
//
// Evidence (read-only D1 study, 952 engine decisions, 22 Nov to 4 Dec): the STRATEGY lean correlated 0.90 with the weighted
// lean of the D1/H4/H1/M15 rooms and agreed in sign 457/457; without it no BUY or SELL lost the quorum. It counted the rooms
// twice. Only the card's vote leaves: the strategy engine (buildStrategy) and everything that reads it (guardrailsFor,
// planForDirection, agentContext, decide's fallback, pickStrategy's alignment) are untouched, and the council still sees the
// card (counts: false).
//
// Owner 2026-12-06, ~01:10Z: "langsung on saja tidak perlu switch": always on, no switch. The STRATEGY card stays in the
// witnesses with counts: false and is left out of the quorum; each TF card's weight becomes w_tf x (1 + w_S / sum of the
// four TF weights), applied to the effective weights (after the tuned set, POSITIONING, MIZAN, the scalp horizon cap and
// the MSS witness), so the total weight is unchanged. A missing or stale room is left to the quorum's own renormalisation.
// Rollback: revert the PR.

/**
 * The witness rule each decision record carries (`witness_rule`, src/decision-engine.mjs), so a reader that replays or compares
 * decisions can tell the eras apart (orchestrator 2026-12-06): "sw1" the STRATEGY card is context only, "sw1b" also the one
 * MACRO witness (src/macro-witness.mjs), "sw2" the Macro and Technical cards with their parts (src/composite-witness.mjs: the
 * calendar and the news into Macro; trend, zones & key levels, regime, session and the Technical group's readings into
 * Technical; one object, one vote with the strategy agents, src/technical-exclusions.mjs). A record without it is from before.
 * The owner chose to restart the mode evidence for each ("Restart", 2026-12-06): src/mode-shadow.mjs ruleVersionOf ends with
 * WITNESS_RULE_TOKEN.
 */
export const WITNESS_RULE = "sw2";
export const WITNESS_RULE_TOKEN = `witness_rule@${WITNESS_RULE}`;

/** The timeframe rooms that take the STRATEGY weight. */
export const TF_WITNESS_KEYS = Object.freeze(["D1", "H4", "H1", "M15"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => Math.round(v * 10000) / 10000;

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
