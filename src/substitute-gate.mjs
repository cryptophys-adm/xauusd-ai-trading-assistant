// COUNCIL_SUBSTITUTE_GATE_MODE (owner 2026-12-14: "Buat gate pengganti", relayed by the orchestrator): a substitute for the
// council's confidence floor that does not read the model's own confidence. Since the moderator moved to gemma-4-26b
// (#1024), the council reports 0.50 to 0.85 in production (0.95 on 23 of 23 preview answers), so the 0.40 floor in
// decide() does not bind. It did not bind on gpt-oss either (0 of 1,238 directional answers below it since 12-01).
//
// The rule ("weak_evidence"): a council BUY or SELL is held when the witnesses barely back it on BOTH measures the quorum
// already computes, independent of the model:
//   - the side's share of the witnesses' weight (quorum.long_share or short_share) is below 0.70, and
//   - the weighted lean toward that side (quorum.score, signed for the side) is below 0.10.
// A missing share or lean counts as weak (no evidence is not evidence).
//
// The threshold comes from a replay of the gpt-oss council's 131 traded BUY/SELL decisions since 2026-12-01 (v3 scoring:
// the 0.5 ATR threshold over the next four 15m bars, recomputed from the ledger's 1m bars for the council's side; ledger
// R for the closed ones). The rule would have held 21 (16%): 7 hits and 12 misses (37%), average R -0.56 on 6 closed,
// against 52 hits and 47 misses (53%), average R -0.29 on 21 closed, for the 110 it passes. The PR body has the table and
// the other thresholds tried. The samples are small; record first.
//
// The side being allowed is already required for a trade (decide() reads it before the floor). Stuck states weigh only
// on STRATEGY, which is context only since SW1, so they cannot back or weaken a side's quorum; they are not inputs here.
//
// Modes (FS1 row, code default off, wrangler record; only the owner sets on):
//   off     nothing is computed or stamped; the decision byte for byte as before.
//   record  decision.substitute_gate = { version, rule, mode, inputs, would_block, reason } on every council answer with a
//           BUY or SELL stance; the decision is unchanged. inputs.evidence_confidence (min(0.95, side share), the value the
//           H1 room already uses when the model gives none) is stamped beside the model's raw confidence for a later fit.
//   on      decide() holds the side like the floor does: overruled { by: "guardrail", failed: [{ check: "substitute_gate" }] }.
// Hash impact: none in any mode. The decision engine and this module are outside ENGINE_CODE (src/ledger-omega4.mjs), and
// Omega and the EA only see the decision's stance. "on" holds trades in every mode's replay, so it restarts the mode
// evidence ("+substitute_gate@1" joins src/mode-shadow.mjs ruleVersionOf); off and record keep it.

export const SUBSTITUTE_GATE_MODES = Object.freeze(["off", "record", "on"]);
export const SUBSTITUTE_GATE_VERSION = "substitute-gate.v1";
export const SUBSTITUTE_GATE_CHECK = "substitute_gate";
export const SUBSTITUTE_GATE_RULE_TOKEN = "substitute_gate@1";
export const SUBSTITUTE_GATE_RULE = Object.freeze({ id: "weak_evidence", share_below: 0.7, lean_below: 0.1 });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const pct = (v) => `${Math.round(v * 100)}%`;

/** COUNCIL_SUBSTITUTE_GATE_MODE: "off" unless "record" or "on". */
export function substituteGateMode(env) {
  const v = String(env?.COUNCIL_SUBSTITUTE_GATE_MODE ?? "").trim().toLowerCase();
  return SUBSTITUTE_GATE_MODES.includes(v) ? v : "off";
}

/**
 * Pure: the gate's verdict on a council stance against the quorum. null for WAIT (or anything but BUY or SELL).
 * `confidence` is the model's raw value, stamped only: it never decides.
 */
export function substituteGate({ stance, quorum, confidence = null } = {}) {
  if (stance !== "BUY" && stance !== "SELL") return null;
  const long = stance === "BUY";
  const share = isNum(long ? quorum?.long_share : quorum?.short_share) ? (long ? quorum.long_share : quorum.short_share) : null;
  const opposing = isNum(long ? quorum?.short_share : quorum?.long_share) ? (long ? quorum.short_share : quorum.long_share) : null;
  const lean = isNum(quorum?.score) ? (long ? quorum.score : -quorum.score) : null;
  const weakShare = share == null || share < SUBSTITUTE_GATE_RULE.share_below;
  const weakLean = lean == null || lean < SUBSTITUTE_GATE_RULE.lean_below;
  const would_block = weakShare && weakLean;
  const side = long ? "buy" : "sell";
  const shareText = share == null ? "no quorum share" : `the ${side} side holds ${pct(share)} of the witnesses' weight`;
  const leanText = lean == null ? "no weighted lean" : `the weighted lean toward it is ${lean >= 0 ? "+" : ""}${Math.round(lean * 100)}`;
  const reason = would_block
    ? `${shareText} (below ${pct(SUBSTITUTE_GATE_RULE.share_below)}) and ${leanText} (below +${Math.round(SUBSTITUTE_GATE_RULE.lean_below * 100)}): the witnesses barely back the ${side}`
    : `${shareText} and ${leanText}: the witnesses back the ${side}`;
  return {
    version: SUBSTITUTE_GATE_VERSION, rule: SUBSTITUTE_GATE_RULE.id,
    inputs: { stance, side_share: r2(share), opposing_share: r2(opposing), lean: r2(lean), model_confidence: isNum(confidence) ? r2(confidence) : null, evidence_confidence: share == null ? null : r2(Math.min(0.95, share)) },
    would_block, reason
  };
}
