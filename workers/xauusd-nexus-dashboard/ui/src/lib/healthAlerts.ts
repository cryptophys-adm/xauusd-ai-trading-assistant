import type { Tone } from "./health";

/**
 * The Priority Queue's tone and label per health-alert kind (GET /api/health/alerts, src/health-alerts.mjs).
 * A stopped Live War Room is a fault (red); every other open alert is late (amber), whatever its count.
 * TV-exit #6 (#696) added two kinds, both late and never escalated by repetition: `usdt_series_stale` (the
 * CoinMarketCap-built USDT 4h series stopped) and `calendar_value_missing` (one per event: a high-impact USD
 * release without its value; ISM, JOLTs and Personal Income on every release until TV-exit #9).
 */
export const FAULT_KINDS: ReadonlySet<string> = new Set(["war_room_stale"]);

/** Plain labels for the kinds that need one beside their subject; any other kind shows its subject only. */
export const ALERT_LABEL: Readonly<Record<string, string>> = Object.freeze({
  usdt_series_stale: "USDT series stale",
  calendar_value_missing: "Calendar value missing"
});

/** Pure: an open alert's tone from its kind only (never its count, never its subject). */
export function alertTone(kind: unknown): Tone {
  return typeof kind === "string" && FAULT_KINDS.has(kind) ? "fault" : "late";
}

/** Pure: an alert kind's label, or null when it has none. */
export function alertLabel(kind: unknown): string | null {
  return typeof kind === "string" && Object.prototype.hasOwnProperty.call(ALERT_LABEL, kind) ? ALERT_LABEL[kind] : null;
}
