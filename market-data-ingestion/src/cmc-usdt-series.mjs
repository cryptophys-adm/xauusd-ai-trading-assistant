// TV-exit #3 (the owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"; the orchestrator's plan #3):
// the USDT market cap 4h series (`CRYPTOCAP:USDT|4h`, read by the local GMI macro kinematics and the macro room) from
// CoinMarketCap's hourly samples instead of TradingView.
//
// The AI Worker samples CoinMarketCap once an hour (src/cmc-usdt-shadow.mjs there, CoinGecko when CoinMarketCap fails)
// into KV `cmc:usdt:shadow:v1`, the namespace this Worker shares as MARKET_DATA_CACHE. Under USDT_SOURCE "cmc" this
// Worker stays the only writer of the series: TradingView is never asked for it, and every CMC_USDT_EVERY_MIN minutes
// the 4h bars the samples complete (the same bars4hFromSamples) are appended after the series' last bar, so the 500
// TradingView bars stay as the history. A bar carries src "cmc", "coingecko" or "mixed" (barSource, TX-fix1) and volume
// null (the engines read closes).
// USDT_SOURCE "tradingview" (the default) changes nothing.

import { bars4hFromSamples, CMC_SHADOW_KEY } from "../../src/cmc-usdt-shadow.mjs";
import { SERIES, readSeries, writeSeries, mergeCandles } from "./tradingview-source.mjs";

export const USDT_SERIES_KEY = "CRYPTOCAP:USDT|4h";
export const CMC_USDT_EVERY_MIN = 15;
const H4 = 14_400;

export function usdtSource(env) {
  return String(env?.USDT_SOURCE ?? "tradingview").trim().toLowerCase() === "cmc" ? "cmc" : "tradingview";
}

/**
 * Pure (TX-fix1, found by the frontend session): a bar's source from the hourly samples it is built of (its open through
 * its close hour): "cmc" when all are CoinMarketCap's, "coingecko" when all are CoinGecko's (an hour CoinMarketCap failed),
 * "mixed" otherwise. A sample without `src` is CoinMarketCap's (the sampler marks only CoinGecko's).
 */
export function barSource(samples, time) {
  const from = time * 1000, to = (time + H4) * 1000;
  const srcs = new Set((samples || []).filter((s) => Number.isFinite(s?.h) && s.h >= from && s.h <= to && s?.mcap != null).map((s) => (s.src === "coingecko" ? "coingecko" : "cmc")));
  return srcs.size === 1 ? [...srcs][0] : srcs.size ? "mixed" : "cmc";
}

/** Pure: the CoinMarketCap 4h bars after `after` (seconds) as series candles, closed by `nowSec`. */
export function cmcCandles(samples, { after = -Infinity, nowSec }) {
  return bars4hFromSamples(samples)
    .filter((b) => b.time > after && b.time + H4 <= nowSec)
    .map((b) => ({ time: b.time, open_time: new Date(b.time * 1000).toISOString(), close_time: new Date((b.time + H4) * 1000).toISOString(),
      open: b.open, high: b.high, low: b.low, close: b.close, volume: null, src: barSource(samples, b.time) }));
}

/** Cron step: appends the CoinMarketCap 4h bars to the USDT series under USDT_SOURCE "cmc". Never throws. */
export async function applyCmcUsdt(env, { now = Date.now() } = {}) {
  if (usdtSource(env) !== "cmc") return { status: "off" };
  const kv = env?.MARKET_DATA_CACHE;
  if (!kv) return { status: "unavailable" };
  const nowSec = Math.floor(now / 1000);
  if (Math.floor(nowSec / 60) % CMC_USDT_EVERY_MIN !== 8) return { status: "not_due" };
  try {
    let state = null;
    try { state = JSON.parse((await kv.get(CMC_SHADOW_KEY)) || "null"); } catch { state = null; }
    const samples = Array.isArray(state?.samples) ? state.samples : [];
    if (!samples.length) return { status: "no_samples" };
    const spec = SERIES.find((s) => s.key === USDT_SERIES_KEY);
    const own = await readSeries(kv, spec);
    const after = own?.candles?.at(-1)?.time ?? -Infinity;
    const bars = cmcCandles(samples, { after, nowSec });
    if (!bars.length) return { status: "up_to_date" };
    const candles = mergeCandles(own?.candles, bars, spec.retain);
    await writeSeries(kv, spec, { ...(own || {}), series: spec.key, symbol: spec.symbol, interval: spec.interval, timeframe: spec.timeframe,
      fetched_at: new Date(now).toISOString(), candle_count: candles.length, volume_available: false, source: "cmc", candles });
    return { status: "appended", bars: bars.length };
  } catch (error) {
    return { status: "failed", error: String(error?.message ?? error).slice(0, 120) };
  }
}
