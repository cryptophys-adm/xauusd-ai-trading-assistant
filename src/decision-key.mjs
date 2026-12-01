// Canonical key conversion between M15 `decision_key` (bar_open_ms) and Omega `signal_issued_ms` (bar_close_ms).
// `decision_key` uses the bar's open timestamp (`close - M15_MS`, src/decision-engine.mjs), whereas `eaSignal`
// and `omega_intents` store `signal_issued_ms` at the bar's close (`open + M15_MS`).

export const M15_MS = 900_000;

/**
 * Derive `OANDA:XAUUSD:15:<bar_open_ms>` from an Omega entry's `signal_issued_ms` (`bar_close_ms`).
 * Returns null if `issuedMs` is missing, non-finite, or not above `M15_MS`.
 */
export function decisionKeyFromIssuedMs(issuedMs, symbol = "OANDA:XAUUSD", timeframe = 15) {
  const n = typeof issuedMs === "number" ? issuedMs : typeof issuedMs === "string" && issuedMs.trim() ? Number(issuedMs) : NaN;
  if (!Number.isFinite(n) || n <= M15_MS) return null;
  return `${symbol}:${timeframe}:${Math.trunc(n) - M15_MS}`;
}

/**
 * SQLite expression joining an `omega_intents` payload column to `signal_ledger.candle_key` / `engine_decisions.decision_key`.
 * Prefers direct `$.decision_key` when stamped, falling back to `signal_issued_ms - 900000`.
 */
export function entryDecisionKeySql(payloadCol = "i.payload") {
  return `COALESCE(json_extract(${payloadCol}, '$.decision_key'), CASE WHEN CAST(json_extract(${payloadCol}, '$.signal_issued_ms') AS INTEGER) > ${M15_MS} THEN 'OANDA:XAUUSD:15:' || (CAST(json_extract(${payloadCol}, '$.signal_issued_ms') AS INTEGER) - ${M15_MS}) ELSE NULL END)`;
}
