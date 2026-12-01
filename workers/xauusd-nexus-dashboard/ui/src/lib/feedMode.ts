// VAL1 (the orchestrator 2026-12-01, from validating #706): the War Room's data source card picks its state from the feed
// label the AI Worker gives, not from the fallback mark alone. Under FEED_PRIMARY "mt5" (TV-exit #2) the pull adapter
// writes `fallback.since_sec` on every broker-primary write too (market-data-ingestion/src/mt5-fallback.mjs
// applyMt5Fallback), so GET /omega/api/feed-fallback says `active` while MT5 is simply the primary feed, and its
// `cause.back_at` is when the old TradingView pull was due back (src/feed.mjs fallbackCause).
//
// The label: the Decision Engine's latest decision `feed` (src/decision-engine.mjs, feedLabel of the bundle's feed,
// market-data-ingestion/src/tradingview-source.mjs feedOfRecord), which the War Room already reads with the Global
// Conclusion (GET /api/conclusion/global `engine`, lib/market.tsx). Its values (src/feed.mjs FEED_LABELS):
//   - "mt5"           MT5 is the primary feed and the feed bridge serves: normal, not a fallback (ok, quiet);
//   - "mt5_executor"  MT5 is the primary feed but the feed bridge is stale, so the executor's own broker serves: degraded (late);
//   - "tradingview", "mt5_fallback", none or anything else: the card as before (#706).
// Pure and null-safe. No React here.

/** The fallback state GET /omega/api/feed-fallback sends (src/feed.mjs readFeedFallback, plus Omega's can_control). */
export type FeedFallback = {
  mode?: "auto" | "off";
  mode_source?: "owner" | "default";
  set_at?: string | null;
  set_by?: string | null;
  reason?: string | null;
  active?: boolean;
  active_since?: string | null;
  cause?: { code: string; text: string; back_at: string | null } | null;
  corpus?: { source: string; last_bar_close: string; age_s: number } | null;
  can_control?: boolean;
  events?: Array<{ at: string; mode: string; previous_mode: string | null; reason: string; actor: string }>;
};

export type FeedCardMode = "primary" | "degraded" | "legacy";
export type FeedCard = {
  mode: FeedCardMode;
  tone: "ok" | "late";
  pulse: boolean;
  /** The first line's words. */
  line: string;
  /** The ⓘ beside the first line, or null. */
  hint: string | null;
  /** The amber line under it: why (legacy: the server's cause; degraded: the executor's broker), or null. */
  why: string | null;
};

export const MT5_PRIMARY_HINT = "FEED_PRIMARY is mt5: the broker's MT5 bars from the feed bridge are the normal feed, not a fallback.";
export const MT5_EXECUTOR_HINT = "FEED_PRIMARY is mt5, but the feed bridge's bars are stale, so the executor's own broker serves them (another venue). Prices and decisions run on it until the feed bridge is back.";
export const MT5_EXECUTOR_WHY = "Degraded: the feed bridge is stale; the executor's broker serves the bars.";

const hhmm = (iso?: string | null) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(11, 16) + " UTC" : "—");

/** Pure: the decision's feed label as the card reads it ("mt5", "mt5_executor", else null: today's card). */
export function feedLabelOf(engine: unknown): "mt5" | "mt5_executor" | null {
  const f = engine && typeof engine === "object" ? (engine as Record<string, unknown>).feed : null;
  return f === "mt5" || f === "mt5_executor" ? f : null;
}

/** Pure: the card's first lines from the fallback state and the decision's feed label. */
export function feedCardOf(state: FeedFallback | null, feed: unknown): FeedCard {
  if (feed === "mt5") return { mode: "primary", tone: "ok", pulse: false, line: "Broker MT5 (primary)", hint: MT5_PRIMARY_HINT, why: null };
  if (feed === "mt5_executor") return { mode: "degraded", tone: "late", pulse: true, line: "Broker MT5 (executor's broker)", hint: MT5_EXECUTOR_HINT, why: MT5_EXECUTOR_WHY };
  // #706's card, unchanged: the fallback mark says whether the broker's bars stand in, with the server's cause.
  const active = Boolean(state?.active);
  const cause = active && state?.cause ? state.cause : null;
  return {
    mode: "legacy", tone: active ? "late" : "ok", pulse: active,
    line: active ? `Broker MT5 bars since ${hhmm(state?.active_since)}` : "Broker MT5 (primary)",
    hint: null,
    why: cause ? `Why: ${cause.text}${cause.back_at ? ` · primary expected back ${hhmm(cause.back_at)}` : ""}` : null
  };
}
