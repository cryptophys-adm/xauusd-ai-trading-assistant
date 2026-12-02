// SMC_CONFIRM_MODE's pure core (rule D1 of the AMD structure study, scripts/studies/amd/amd-structure-replay.mjs): does
// the 5m chart print a structure break (BOS, CHoCH or CHoCH+) in a decision's direction within `n` closed 5m bars after
// the decision's 15m close? One function for the study and the live path. Pure, closed bars only, price-free output.
import { smcBars, structureEvents } from "./smc-structure.mjs";

export const SMC_CONFIRM_VERSION = "cryptophys.smc-confirm.v1";
export const SMC_CONFIRM_MODES = Object.freeze(["off", "record", "on"]);
/** The study's frozen D1 config (in-sample choice): 3 closed 5m bars, the internal tier (k = 2). */
export const SMC_CONFIRM_RULE = Object.freeze({ n: 3, tier: "internal", barMs: 300_000, minBars: 60, maxBars: 400, staleMs: 15 * 60_000 });
/**
 * The pivot k per tier, pinned by value to the profile D1 was measured on (SMC_V1: internal 2, swing 5), not read from
 * the live SMC defaults: a new default profile (SMC_TOOLKIT, internalK 5) must not move the confirmation or its parity.
 */
export const SMC_CONFIRM_TIER_K = Object.freeze({ internal: 2, swing: 5 });
const TIER_K = SMC_CONFIRM_TIER_K;

/** SMC_CONFIRM_MODE: "off" (default), "record" or "on". */
export function smcConfirmMode(env) {
  const v = String(env?.SMC_CONFIRM_MODE ?? "off").trim().toLowerCase();
  return SMC_CONFIRM_MODES.includes(v) ? v : "off";
}

/**
 * Pure: the 5m confirmation of a decision.
 * - `candles5`: 5m candles ({ open_time, close_time, open, high, low, close }); only those closed at or before `now` count.
 * - `closeMs`: the decision's 15m bar close; `side`: "BUY" or "SELL".
 * Returns { schema, status, side, n, tier, bars_after, kind, at_ms }:
 * - "confirmed": the first event in the side's direction whose break bar closes in (closeMs, closeMs + n bars];
 * - "waiting": none yet and fewer than n bars have closed after closeMs;
 * - "missing": n bars closed after closeMs with no such event;
 * - "unread": too few bars, the newest closed bar is older than `staleMs` while the window is still open, or a bar of
 *   the window (closed after closeMs, by `now`) is marked `partial` (a thin-bar rebuild, market-data-ingestion
 *   mt5-fallback): its close is not evidence of a break, so the window is never confirmed or missing on it.
 *   Also unread: the series passed the window with fewer than n bars in it (a feed gap), never "missing".
 * Structure events are computed over the newest `maxBars` closed bars, a forward pass: an event at a bar uses bars up to it.
 */
const closeOfCandle = (c) => (typeof c?.close_time === "number" ? c.close_time : Date.parse(String(c?.close_time ?? "")));
const windowHas = (c, closeMs, windowEnd, now) => { const t = closeOfCandle(c); return Number.isFinite(t) && t > closeMs && t <= windowEnd && t <= now; };

export function smcConfirm5m(candles5, { closeMs, side, now = Infinity, rule = SMC_CONFIRM_RULE } = {}) {
  const dir = side === "BUY" ? 1 : side === "SELL" ? -1 : 0;
  const base = { schema: SMC_CONFIRM_VERSION, status: "unread", side: dir ? side : null, n: rule.n, tier: rule.tier, bars_after: 0, kind: null, at_ms: null };
  if (!dir || !Number.isFinite(closeMs)) return base;
  const b = smcBars(candles5, { now, maxBars: rule.maxBars });
  if (b.length < rule.minBars) return base;
  const windowEnd = closeMs + rule.n * rule.barMs;
  if ((Array.isArray(candles5) ? candles5 : []).some((c) => c?.partial === true && windowHas(c, closeMs, windowEnd, now))) return base;
  const after = b.filter((x) => x.t > closeMs && x.t <= windowEnd);
  const newest = b.at(-1).t;
  const k = TIER_K[rule.tier] ?? TIER_K.internal;
  const events = structureEvents(b, { k, tier: rule.tier }).events;
  const hit = events.find((e) => e.direction === dir && e.break_time > closeMs && e.break_time <= windowEnd);
  if (hit) return { ...base, status: "confirmed", bars_after: after.length, kind: hit.kind, at_ms: hit.break_time };
  // Missing only on full coverage: a gap in the window (fewer than n bars after the close) is no evidence of absence.
  if (newest >= windowEnd) return after.length >= rule.n ? { ...base, status: "missing", bars_after: after.length } : { ...base, bars_after: after.length };
  // The window is still open: waiting, unless the series stopped (a stale feed must never hold a decision as waiting).
  if (Number.isFinite(now) && now - newest > rule.staleMs) return { ...base, bars_after: after.length };
  return { ...base, status: "waiting", bars_after: after.length };
}

/** Pure: the pending confirmation a BUY or SELL decision carries at its decision (mode not "off"), else null. */
export function smcConfirmStamp(record, env) {
  const mode = smcConfirmMode(env);
  const side = String(record?.stance ?? "").toUpperCase();
  if (mode === "off" || (side !== "BUY" && side !== "SELL")) return null;
  return { schema: SMC_CONFIRM_VERSION, status: "waiting", side, n: SMC_CONFIRM_RULE.n, tier: SMC_CONFIRM_RULE.tier, bars_after: 0, kind: null, at_ms: null, mode };
}
