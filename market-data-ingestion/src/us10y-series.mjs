// TV-exit #13 (the owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"; the orchestrator's design): the
// US 10-year yield as a daily series, `US10Y|1D`, built from the AI Worker's FRED and Treasury samples (src/us10y-daily.mjs
// there, KV `us10y:daily:v1` in the namespace this Worker shares as MARKET_DATA_CACHE).
//
// Switch `US10Y_SOURCE`: "fred" (shipped) or "tradingview" (the code default, as before).
//   - fred: TradingView is never asked for `TVC:US10Y|4h` (src/tradingview-source.mjs; no pull, no heal), so its 500
//     bars stay as the frozen history; every US10Y_EVERY_MIN minutes the samples' prints are written into `US10Y|1D`
//     (one candle a print, open = high = low = close = the yield, volume null, `src` "fred" or "treasury"), and the record
//     says `mode: "fred"`, which is what the AI Worker's readers follow (src/correlations.mjs readCorrelations).
//   - tradingview: the record, if any, is marked `mode: "tradingview"` once, so the readers go back to the 4h series,
//     and TradingView's pulls of it resume.
// This Worker stays the series' only writer (as for TV-exit #3's USDT). Never in the engines' bundle.

import { US10Y_SAMPLES_KEY, US10Y_DAILY_KEY, US10Y_CLOSE_UTC, US10Y_KEEP } from "../../src/us10y-daily.mjs";
import { writeSeries, readSeries } from "./tradingview-source.mjs";

export const US10Y_TV_KEY = "TVC:US10Y|4h";
export const US10Y_EVERY_MIN = 15;
export const US10Y_DAILY_SPEC = Object.freeze({ key: US10Y_DAILY_KEY, symbol: "US10Y", interval: "1D", timeframe: "D1", seconds: 86_400, retain: US10Y_KEEP, role: "context" });

export function us10ySource(env) {
  return String(env?.US10Y_SOURCE ?? "tradingview").trim().toLowerCase() === "fred" ? "fred" : "tradingview";
}

/** Pure: the samples' prints as daily candles (time = the date's 00:00 UTC, close_time = the print's nominal close). */
export function us10yCandles(observations) {
  return (Array.isArray(observations) ? observations : [])
    .filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(String(o?.date ?? "")) && Number.isFinite(o?.value))
    .map((o) => {
      const open = Date.parse(`${o.date}T00:00:00.000Z`);
      return { time: open / 1000, date: o.date, open_time: new Date(open).toISOString(), close_time: new Date(Date.parse(o.date + US10Y_CLOSE_UTC)).toISOString(),
        open: o.value, high: o.value, low: o.value, close: o.value, volume: null, src: o.src === "treasury" ? "treasury" : "fred" };
    })
    .sort((a, b) => a.time - b.time)
    .slice(-US10Y_KEEP);
}

const sameCandles = (a, b) => a.length === b.length && a.every((c, i) => c.time === b[i].time && c.close === b[i].close && c.src === b[i].src);

/** Cron step: writes `US10Y|1D` from the samples under US10Y_SOURCE "fred"; marks it under "tradingview". Never throws. */
export async function applyUs10y(env, { now = Date.now() } = {}) {
  const kv = env?.MARKET_DATA_CACHE;
  if (!kv) return { status: "unavailable" };
  const mode = us10ySource(env);
  if (Math.floor(Math.floor(now / 1000) / 60) % US10Y_EVERY_MIN !== 11) return { status: "not_due" };
  try {
    const own = await readSeries(kv, US10Y_DAILY_SPEC);
    if (mode === "tradingview") {
      if (!own || own.mode === "tradingview") return { status: "off" };
      await writeSeries(kv, US10Y_DAILY_SPEC, { ...own, mode: "tradingview", fetched_at: new Date(now).toISOString() });
      return { status: "marked_tradingview" };
    }
    let state = null;
    try { state = JSON.parse((await kv.get(US10Y_SAMPLES_KEY)) || "null"); } catch { state = null; }
    const candles = us10yCandles(state?.observations);
    if (!candles.length) return { status: "no_samples" };
    const mismatches = Array.isArray(state?.mismatches) ? state.mismatches : [];
    if (own?.mode === "fred" && Array.isArray(own.candles) && sameCandles(own.candles, candles) && (own.mismatches?.length ?? 0) === mismatches.length) return { status: "up_to_date" };
    const before = Array.isArray(own?.candles) ? own.candles.length : 0;
    await writeSeries(kv, US10Y_DAILY_SPEC, { series: US10Y_DAILY_SPEC.key, symbol: US10Y_DAILY_SPEC.symbol, interval: US10Y_DAILY_SPEC.interval, timeframe: US10Y_DAILY_SPEC.timeframe,
      mode: "fred", source: "fred", fetched_at: new Date(now).toISOString(), candle_count: candles.length, volume_available: false, mismatches, candles });
    return { status: "written", candles: candles.length, added: Math.max(0, candles.length - before), last_date: candles.at(-1).date, last_src: candles.at(-1).src, mismatches: mismatches.length };
  } catch (error) {
    return { status: "failed", error: String(error?.message ?? error).slice(0, 120) };
  }
}
