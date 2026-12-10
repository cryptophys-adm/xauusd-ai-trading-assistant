// RT1, the refusal-retry throttle (#734 audit P1, "throttle repeated modify_* retries on deterministic refusals":
// "deterministic invalid_stops doesn't spam 10 retries"; follow-up #756, tracker #932 F3).
//
// What it holds back: Omega re-plans its stop and target management every bridge sync (about 5 s), and withAttempt
// (src/omega-broker.mjs) re-sends a failed non-entry intent under its base id with an attempt suffix (":1", ":2", ...) up
// to CLOSE_MAX_ATTEMPTS (10). A modify the EA refused for a reason that cannot clear within seconds was re-sent on every
// sync until the 10 attempts ran out. Under PM_REFUSAL_THROTTLE_MODE "on" the re-send of that same modify (same base id)
// waits REFUSAL_THROTTLE_RULE.hold_ms after the refusal; a new plan (a new base id: another bar, another level) is never
// held.
//
// Which refusals count (deterministic: the same request is refused again while price stays where it is):
// - the EA's own ModifyRefusal reasons (ea/mt5/OmegaExecutor.mq5): sl_removal_forbidden, sl_widening_forbidden,
//   sl_wrong_side, tp_wrong_side, stops_level, freeze_level;
// - the broker's retcode for invalid stops (MT5 TRADE_RETCODE_INVALID_STOPS 10016; the EA reports
//   trade.ResultRetcodeDescription(), "Invalid stops"), the case the #734 audit names.
// Not counted: no_price, a refusal without a reason, any other broker error, and an intent the EA never answered
// (expired): those may clear on the next sync and keep today's retry.
//
// Hold: 5 minutes, STOP_COMMAND_MS (src/omega-engine.mjs), the window in which Omega already treats a stop it commanded
// as the current one (commandedStops); within it the Position Manager's next 5-minute bar re-plans from fresh prices.
//
// Modes (FS1 row PM_REFUSAL_THROTTLE_MODE; code default "off", wrangler "record"; the owner alone sets "on"):
//   on      the re-send waits until hold_ms after the refusal (withAttempt returns null, as for an intent in flight);
//   record  nothing changes: a re-send that "on" would have held is logged once (omega_events pm_refusal_throttle, would_hold);
//   off     nothing is computed or read.
import { STOP_COMMAND_MS } from "./omega-engine.mjs";

export const PM_REFUSAL_THROTTLE_MODES = Object.freeze(["off", "record", "on"]);
export const pmRefusalThrottleMode = (env) => { const v = String(env?.PM_REFUSAL_THROTTLE_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
export const REFUSAL_THROTTLE_KINDS = Object.freeze(["modify_sl", "modify_tp", "modify_sltp"]);
export const REFUSAL_THROTTLE_REASONS = Object.freeze(["sl_removal_forbidden", "sl_widening_forbidden", "sl_wrong_side", "tp_wrong_side", "stops_level", "freeze_level", "invalid_stops"]);
export const REFUSAL_THROTTLE_RULE = Object.freeze({ hold_ms: STOP_COMMAND_MS });

/** Pure: the deterministic refusal a result's error names ("stops_level", "invalid_stops", ...), or null. */
export function deterministicRefusal(error) {
  const e = String(error ?? "").trim().toLowerCase();
  if (!e) return null;
  const m = /^refused:\s*([a-z_]+)/.exec(e);
  if (m) return REFUSAL_THROTTLE_REASONS.includes(m[1]) ? m[1] : null;
  return /\binvalid stops?\b/.test(e) ? "invalid_stops" : null;
}

const parseJson = (s) => { try { return typeof s === "string" ? JSON.parse(s) : s && typeof s === "object" ? s : null; } catch { return null; } };

/**
 * Pure: whether the next attempt of a modify (`kind`) should wait, from the rows of its earlier attempts (`rows`: { id,
 * status, result, updated_ms }, any order): { hold: true, reason, refused_id, until_ms } when the newest attempt failed with
 * a deterministic refusal less than hold_ms before `now`, else null. A kind other than a modify is never held.
 */
export function refusalHold(kind, rows, { now = Date.now(), holdMs = REFUSAL_THROTTLE_RULE.hold_ms } = {}) {
  if (!REFUSAL_THROTTLE_KINDS.includes(kind) || !Array.isArray(rows) || !rows.length) return null;
  const last = [...rows].sort((a, b) => (Number(b.updated_ms) || 0) - (Number(a.updated_ms) || 0))[0];
  if (last?.status !== "failed") return null;
  const reason = deterministicRefusal(parseJson(last.result)?.error);
  const at = Number(last.updated_ms);
  if (!reason || !Number.isFinite(at)) return null;
  const until = at + holdMs;
  return now < until ? { hold: true, reason, refused_id: String(last.id), until_ms: until } : null;
}
