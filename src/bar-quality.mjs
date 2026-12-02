// Thin-bar guard (FB4 follow-up, the orchestrator 2026-12-01, per-value design approved 2026-12-02). After the feed
// outage of 2026-12-01 00:31-13:10Z the macro series held thin bars (a 1h or 4h bucket built from the few minutes
// before the gap) and missing buckets (no minute at all). The writer (market-data-ingestion/src/mt5-fallback.mjs) now
// marks a bar built from too few minutes `partial` (with its `coverage`), and the readers refuse only the values that
// read a gap or a partial bar: a change whose two ends straddle a missing bucket or sit on a partial bar, a correlation
// pair across a gap. Gold's trading pauses (the weekend, the daily break) are never a gap. Pure; never throws.
import { goldPausedAt, goldPausedMsBetween } from "./market-hours.mjs";

const MINUTE = 60_000;
/** A bucket is whole when its minutes cover at least this share of its trading minutes... */
export const BAR_MIN_COVERAGE = 0.8;
/** ...and its first minute is at most this late after the bucket's first trading minute. */
export const BAR_MAX_LATE_MS = 5 * MINUTE;

/**
 * Pure (writer): the quality of one bucket [startMs, startMs + seconds) from the source minutes' times (ms) inside it.
 * Expected minutes are the bucket's minutes less gold's paused time; `late` is from the bucket's first trading minute.
 * A bucket gold does not trade in at all is never partial.
 */
export function bucketQuality(minuteTimesMs, startMs, seconds) {
  const endMs = startMs + seconds * 1000;
  const inside = (minuteTimesMs || []).filter((t) => Number.isFinite(t) && t >= startMs && t < endMs);
  const expected = Math.round((endMs - startMs - goldPausedMsBetween(startMs, endMs)) / MINUTE);
  if (expected <= 0) return { partial: false, coverage: 1, late_ms: 0 };
  let tradeStart = startMs;
  while (tradeStart < endMs && goldPausedAt(tradeStart)) tradeStart += MINUTE;
  const first = inside.length ? Math.min(...inside) : null;
  const coverage = Math.min(1, Math.round((new Set(inside).size / expected) * 100) / 100);
  const late = first === null ? endMs - tradeStart : Math.max(0, first - tradeStart);
  return { partial: coverage < BAR_MIN_COVERAGE || late > BAR_MAX_LATE_MS, coverage, late_ms: late };
}

/**
 * Pure (reader): whether a whole bucket of trading time is missing between two consecutive bars of one series, by their
 * close times (ms) and the bar length. Gold's pauses between them do not count.
 */
export function gapBetween(prevCloseMs, closeMs, barMs) {
  if (![prevCloseMs, closeMs, barMs].every(Number.isFinite) || !(barMs > 0)) return false;
  const openMs = closeMs - barMs;
  if (!(openMs > prevCloseMs)) return false;
  return openMs - prevCloseMs - goldPausedMsBetween(prevCloseMs, openMs) >= barMs / 2;
}

/**
 * Pure (reader): per bar of a series ({ t: close ms, partial }, oldest first), `gap_before`: a bucket is missing
 * between it and the bar before.
 */
export function withGaps(series, barMs) {
  return (series || []).map((b, i) => ({ ...b, gap_before: i > 0 && gapBetween(series[i - 1].t, b.t, barMs) }));
}

/**
 * Pure (reader): what spoils the step from bar j0 to bar j1 (j0 <= j1) of a withGaps series: "partial" when either end
 * (or a bar between) is partial, "gap" when a bucket is missing between them, null when clean. A missing end is "gap".
 */
export function stepFlaw(series, j0, j1) {
  if (!Number.isInteger(j0) || !Number.isInteger(j1) || j0 < 0 || j1 < j0 || j1 >= (series || []).length) return "gap";
  for (let k = j0 + 1; k <= j1; k += 1) if (series[k].gap_before) return "gap";
  for (let k = j0; k <= j1; k += 1) if (series[k].partial) return "partial";
  return null;
}

/** Pure: a series key's bar length in ms ("TVC:DXY|4h" → 4 hours), null when unknown. */
export function barMsOfKey(key) {
  const m = /\|(\d+)([mhD])$/.exec(String(key ?? ""));
  if (!m) return null;
  return Number(m[1]) * { m: MINUTE, h: 60 * MINUTE, D: 24 * 60 * MINUTE }[m[2]];
}
