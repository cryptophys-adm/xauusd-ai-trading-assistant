// DPG-2 (owner 2026-12-04 ~03:19Z, relayed by the orchestrator: "Decision masih telat, harga sudah jauh di bawah entry
// BUY"; study docs/studies/DPG-1.md): DECIDE_PRICE_GATE_MODE (off | record | on; code default "off", wrangler "record";
// FS1 group plans, not an era switch: Omega's code and the v4 replay never read it, each decision's trade is).
//
// The decision's plan is built from the bar's close and handed out up to minutes later. When its limit is already past
// price at that moment (decide_price_check.wrong_side, src/decision-engine.mjs decidePriceCheck: a BUY limit at or above
// the ask, a SELL limit at or below the bid), the EA refuses the order and the ledger cancels it (limit_wrong_side, EP2);
// left to rest it is adverse selection (DPG-1: 1 win in 15 fills, -4.53R). DPG-1 found no arm that beats WAIT (every
// alternative NOT_PROVEN), so "on" applies arm B:
//   on      a BUY or SELL whose limit is past price at decide time becomes WAIT, with the guardrail-style reason
//           "price already past the entry at decide time" (overruled.by decide_price_gate, check decide_price);
//   record  the same verdict stamped on the record (decide_price_gate, price-free), nothing else changes: the stance,
//           the trade, the EA signal and the ledger are as with "off"; the ledger scores the shadow arm (WAIT = 0R)
//           against the plan's own outcome (signal-ledger.mjs decidePriceGateReport);
//   off     nothing is computed, the record as before.
// Never an executor, VPS or Omega change.

export const DECIDE_PRICE_GATE_MODES = Object.freeze(["off", "record", "on"]);
/** DECIDE_PRICE_GATE_MODE: "off" unless set to "record" or "on" (the code default is off; wrangler sets record). */
export const decidePriceGateMode = (env) => { const v = String(env?.DECIDE_PRICE_GATE_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
/** The guardrail-style check id and its words. */
export const DECIDE_PRICE_CHECK_ID = "decide_price";
export const DECIDE_PRICE_GATE_REASON = "price already past the entry at decide time";
/** The arm "on" applies (DPG-1: B, WAIT when wrong_side). */
export const DECIDE_PRICE_GATE_ARM = "B";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * Pure: the gate's stamp for a decision `record` with a BUY or SELL trade and its decide-time check `check` (null when
 * no fresh price was read), under `mode` ("record" or "on"). Price-free: { mode, arm, would, wanted, wrong_side, away_r,
 * latency_seconds, reason }. `would` is "WAIT" only for a wrong-side limit; "pass" otherwise (and with no check: the
 * gate never holds a decision it could not measure). Null for "off", a WAIT, or a record without a trade.
 */
export function decidePriceGateStamp(record, check, mode) {
  if (mode !== "record" && mode !== "on") return null;
  const t = record?.trade, stance = record?.stance;
  if (!t || !(stance === "BUY" || stance === "SELL")) return null;
  const wrong = check?.wrong_side === true;
  return {
    mode, arm: DECIDE_PRICE_GATE_ARM, would: wrong ? "WAIT" : "pass", wanted: stance,
    wrong_side: check ? wrong : null, away_r: isNum(check?.away_r) ? check.away_r : null,
    latency_seconds: isNum(check?.latency_seconds) ? check.latency_seconds : isNum(record?.latency_seconds) ? record.latency_seconds : null,
    reason: wrong ? DECIDE_PRICE_GATE_REASON : check ? "the entry is on the right side of price" : "no fresh price to check"
  };
}

/**
 * Pure: the record with the gate applied ("on" and a WAIT stamp): stance WAIT, no trade, overruled as the guardrails
 * overrule (by decide_price_gate, the decide_price check with its reason), the summary led by the hold as
 * buildDecisionRecord words an overrule; the plan note (EP4) and the 5m confirmation go with the trade. Any other
 * record is returned as it is.
 */
export function applyDecidePriceGate(record, stamp) {
  if (stamp?.mode !== "on" || stamp.would !== "WAIT" || !record?.trade) return record;
  const body = String(record.summary ?? "").replace(/^Decision\s+(BUY|SELL|WAIT)[^:]*:\s*/i, "");
  const { summary_plan_note: _note, smc_confirm: _smc, ...rest } = record;
  return {
    ...rest,
    stance: "WAIT", trade: null,
    overruled: { by: "decide_price_gate", wanted: stamp.wanted, failed: [{ check: DECIDE_PRICE_CHECK_ID, detail: DECIDE_PRICE_GATE_REASON }] },
    fallback_reason: record.fallback_reason ?? null,
    // Codex P2 on #859: a decision the deterministic fallback made (no council answer) is the strategy's, as
    // buildDecisionRecord's fallbackText words its own overrules.
    summary: `Decision WAIT, bias ${String(record.bias ?? "neutral").toLowerCase()}: the ${record.source === "council" ? "council's" : "strategy's"} ${stamp.wanted} was held back (${DECIDE_PRICE_GATE_REASON}). ${body}`.trim()
  };
}
