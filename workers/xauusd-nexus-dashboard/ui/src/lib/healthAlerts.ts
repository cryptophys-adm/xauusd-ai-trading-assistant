import type { Tone } from "./health";

/**
 * The Priority Queue's tone and label per health alert (GET /api/health/alerts, src/health-alerts.mjs).
 * VAL1b: since TX-fix1 (#700) every row carries the server's `severity`, "fault" or "late", and the queue reads it.
 * FAULT_KINDS is only the fallback for a row without that field: the server's FAULT_ALERT_KINDS (pinned equal by
 * VAL1B-4), now including FB1's (#741) feed_bridge_disconnected and macro_feed_stale. Repetition never raises a tone.
 * TV-exit #6 (#696) added two late kinds with labels: `usdt_series_stale` (the CoinMarketCap-built USDT 4h series
 * stopped) and `calendar_value_missing` (one per event: a high-impact USD release without its value).
 */
export const FAULT_KINDS: ReadonlySet<string> = new Set(["war_room_stale", "limit_fail_closed", "omega_symbol", "market_data_stale", "feed_bridge_disconnected", "macro_feed_stale", "calendar_stale", "sl_missing"]);

/** Plain labels for the kinds that need one beside their subject; any other kind shows its subject only. */
export const ALERT_LABEL: Readonly<Record<string, string>> = Object.freeze({
  usdt_series_stale: "USDT series stale",
  calendar_value_missing: "Calendar value missing",
  calendar_stale: "Calendar stale",
  calendar_refresh_failing: "Calendar refresh failing",
  feed_bridge_disconnected: "Feed bridge disconnected",
  macro_feed_stale: "Macro feed stale",
  sl_missing: "Stop loss missing"
});

/**
 * Pure: an open alert's tone. The row's own `severity` wins ("fault" is red, "late" amber); without it (an older
 * server), the kind decides through FAULT_KINDS. Never its count, never its subject.
 */
export function alertTone(kind: unknown, severity?: unknown): Tone {
  if (severity === "fault") return "fault";
  if (severity === "late") return "late";
  return typeof kind === "string" && FAULT_KINDS.has(kind) ? "fault" : "late";
}

/** Pure: an alert kind's label, or null when it has none. */
export function alertLabel(kind: unknown): string | null {
  return typeof kind === "string" && Object.prototype.hasOwnProperty.call(ALERT_LABEL, kind) ? ALERT_LABEL[kind] : null;
}
