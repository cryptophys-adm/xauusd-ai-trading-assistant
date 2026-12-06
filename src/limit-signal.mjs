// LS1 (owner decision 2026-12-04 ~07:3xZ, relayed by the orchestrator: "Limit tanpa konfirmasi 5m"):
// LIMIT_SIGNAL_MODE (off | record | on; code default "off", wrangler "record"; FS1 group plans). Only the owner sets "on".
//
// A limit entry rests at a key level; the SMC 5m confirmation (src/smc-confirm.mjs, SMC_CONFIRM_MODE) was built for the
// market entry that chases price. Under "on":
//   1. the 5m confirmation gate (src/ea-signal.mjs applySmcConfirmGate) applies to ENTER_MARKET only; an ENTER_LIMIT
//      passes it as before 2026-12-02 03:04Z. limit_first, the kill, the pause, the blackout, the range mode, the cell
//      gate, the strategy arm and every Omega check stay as they are;
//   2. an ENTER_LIMIT signal stays valid for its mode's limit life (src/omega-limit-knobs.mjs max_pending_life: scalp 30,
//      intraday 60, swing 240, range 60 minutes) from its decision, not only to the next 15m close. The signal's
//      expires_ms, Omega's expired and signal_too_old checks (src/omega-engine.mjs planIntents through signalMaxAgeMs),
//      the v3 ledger's entry window (src/signal-ledger.mjs omegaEntry, src/ledger-v3-limit.mjs limitEntry) and the v4
//      replay with its limit counterfactual (src/ledger-omega4.mjs, src/ledger-omega-limit.mjs) all read the same stamp;
//   3. WAIT carry (the rule, explicit): a later decision keeps the earlier limit alive only while
//        - it is a WAIT (no trade), and
//        - its own decision time is before the limit's expiry (decided_ms + life), and
//        - the council did not want the other side (overruled.wanted is not the opposite side);
//      a new BUY or SELL (either side, market or limit) supersedes it, as a new signal does today. A carry keeps the
//      original signal's id, side, decision time and expiry: the EA's de-duplication (issued_ms) and Omega's
//      already_opened see the same signal, so nothing is placed twice; the chain runs decision to decision through the
//      stamp (each WAIT reads the stamp of the decision before it), so a missed decision ends nothing early and nothing
//      late (the expiry is fixed at the limit's own decision).
// record: the decision carries the same stamp (`limit_signal`, price-free: would_place "place" | "carry" | "none", the
//         signal's key, side, times and life), nothing else changes (the EA signal, Omega and the ledger's own results
//         are as with "off"); the v3 ledger adds what the longer window would have filled (omega_json.limit_signal).
// off:    nothing is computed, the record as before.
// Every reader keys on the decision's stamp (limit_signal.mode "on"), never on env at read time, so the live signal and
// the replays agree on every decision; a flip takes effect from the next decision.
import { limitKnobs } from "./omega-limit-knobs.mjs";

export const LIMIT_SIGNAL_MODES = Object.freeze(["off", "record", "on"]);
/** LIMIT_SIGNAL_MODE: "off" unless set to "record" or "on" (the code default is off; wrangler sets record). */
export const limitSignalMode = (env) => { const v = String(env?.LIMIT_SIGNAL_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
export const LIMIT_SIGNAL_REASONS = Object.freeze({
  place: "a limit entry, valid for its mode's limit life",
  carry: "a WAIT keeps the earlier limit alive within its life",
  market: "a market entry: the 5m confirmation and the 15m life as before",
  expired: "the earlier limit's life has passed",
  against: "the council wanted the other side: the earlier limit ends",
  none: "no earlier limit to keep"
});
const M1 = 60_000, M15 = 15 * M1;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const closeOfKey = (key) => { const open = Number(String(key ?? "").split(":").pop()); return Number.isFinite(open) && open > 0 ? open + M15 : NaN; };
/** Pure: a decision's time in ms (decided_at, never before its bar's close; the close without one). */
export const decisionMs = (d) => { const c = closeOfKey(d?.decision_key), t = Date.parse(String(d?.decided_at ?? "")); return finite(t) ? (finite(c) ? Math.max(t, c) : t) : c; };
/** Pure: the limit life of a trading mode in minutes (max_pending_life; an unknown mode reads as intraday). */
export const limitLifeMin = (mode) => limitKnobs(mode).max_pending_life;

/** Pure: the live limit a stored decision leaves (its own ENTER_LIMIT, or the one its stamp carries), or null. */
export function liveLimitOf(d) {
  const s = d?.limit_signal;
  if (s && (s.would_place === "place" || s.would_place === "carry") && typeof s.signal_id === "string" && finite(s.expires_ms)) return { signal_id: s.signal_id, side: s.side, decided_ms: s.decided_ms, life_min: s.life_min, expires_ms: s.expires_ms, trading_mode: s.trading_mode ?? null };
  const t = d?.trade;
  if (!t || t.action !== "ENTER_LIMIT" || !(d.stance === "BUY" || d.stance === "SELL") || t.side !== d.stance) return null;
  const at = decisionMs(d), life = limitLifeMin(d.trading_mode);
  if (!finite(at) || typeof d.decision_key !== "string") return null;
  return { signal_id: d.decision_key, side: d.stance, decided_ms: at, life_min: life, expires_ms: at + life * M1, trading_mode: d.trading_mode ?? null };
}

/**
 * Pure: the stamp of a decision `record` under `mode` ("record" or "on"), with `previous` the stored decision before it.
 * Price-free: { mode, would_place, signal_id, side, decided_ms, life_min, expires_ms, trading_mode, reason }; the signal
 * fields are null for would_place "none". Null for "off".
 */
export function limitSignalStamp(record, previous, mode) {
  if (mode !== "record" && mode !== "on") return null;
  const none = (why) => ({ mode, would_place: "none", signal_id: null, side: null, decided_ms: null, life_min: null, expires_ms: null, trading_mode: null, reason: LIMIT_SIGNAL_REASONS[why] });
  const stance = record?.stance;
  if (stance === "BUY" || stance === "SELL") {
    const own = liveLimitOf({ ...record, limit_signal: null });
    return own ? { mode, would_place: "place", ...own, reason: LIMIT_SIGNAL_REASONS.place } : none("market");
  }
  const live = liveLimitOf(previous);
  if (!live) return none("none");
  if (!(decisionMs(record) < live.expires_ms)) return none("expired");
  const other = live.side === "BUY" ? "SELL" : "BUY";
  if (record?.overruled?.wanted === other) return none("against");
  return { mode, would_place: "carry", ...live, reason: LIMIT_SIGNAL_REASONS.carry };
}

/** Pure: the decision's stamp when it is "on" (the readers' one test), else null. */
export const limitSignalOn = (d) => (d?.limit_signal?.mode === "on" ? d.limit_signal : null);

/** Pure: the decision whose trade the signal carries: the carried limit's own decision under "on" (via `byKey`), else `d`. */
export function entryDecisionOf(d, byKey) {
  const s = limitSignalOn(d);
  if (s?.would_place !== "carry") return d;
  const own = typeof byKey === "function" ? byKey(s.signal_id) : null;
  return own?.decision_key === s.signal_id && own?.trade?.action === "ENTER_LIMIT" && own.stance === s.side ? own : d;
}

/** Pure: the signal with its limit life under "on" (expires_ms at the limit's expiry, limit_life_ms); else as it is. */
export function withLimitLife(sig, d) {
  const s = limitSignalOn(d);
  if (!s || !(s.would_place === "place" || s.would_place === "carry") || sig?.action !== "ENTER_LIMIT" || sig.signal_id !== s.signal_id || !(sig.side === "BUY" || sig.side === "SELL")) return sig;
  return { ...sig, expires_ms: s.expires_ms, limit_life_ms: s.life_min * M1 };
}

/** Pure: whether the SMC 5m confirmation gates this signal (under "on", only a market entry; else every BUY or SELL). */
export const smcGates = (sig, d) => !(limitSignalOn(d) && sig?.action === "ENTER_LIMIT");

/** Pure: Omega's signal age limit for a signal: its limit life under "on" (limit_life_ms on an ENTER_LIMIT), else `maxAgeMs`. */
export const signalMaxAgeMs = (signal, maxAgeMs) => (signal?.action === "ENTER_LIMIT" && finite(signal?.limit_life_ms) && signal.limit_life_ms > 0 ? Math.max(maxAgeMs, signal.limit_life_ms) : maxAgeMs);

/**
 * Pure: the end of a limit decision's entry window under the longer life, for the ledger: its expiry, cut at the first
 * later decision (decided before the expiry) that does not carry it (a new signal, an opposite wish, a WAIT past the
 * chain). `own` the limit's decision ({ decision_key, decided_at | at_ms, trading_mode, ... }), `later` the stored
 * decisions after it with their stamps ({ at_ms | decided_at, decision_key, limit_signal }). NaN without the times.
 */
export function limitWindowEnd(own, later = []) {
  const live = liveLimitOf({ ...own, limit_signal: null });
  if (!live) return NaN;
  let end = live.expires_ms;
  for (const d of later) {
    const at = finite(d?.at_ms) ? d.at_ms : decisionMs(d);
    if (!finite(at) || at <= live.decided_ms || at >= end) continue;
    if (d.decision_key === own.decision_key) continue;
    const s = d.limit_signal;
    if (s?.would_place === "carry" && s.signal_id === own.decision_key) continue;
    end = at;
  }
  return end;
}
