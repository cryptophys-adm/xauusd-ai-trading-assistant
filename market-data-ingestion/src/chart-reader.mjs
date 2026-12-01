// Read-only chart data for the Nexus dashboard. Serves the same closed bars the local engines use (no resampling, no
// forming bar): the MT5 broker's since TV-exit #2/#7, and the TradingView bars still retained from before (VAL1, #739
// review: each candle keeps its `src`, and `basis` says when the window mixes them).
import { SERIES, CANONICAL_SYMBOL, PROVIDER, readSeries } from "./tradingview-source.mjs";

export const CHART_TIMEFRAMES = Object.freeze(["M5", "M15", "H1", "H4", "D1", "W1"]);
const MAX_LIMIT = 1000;

const finite = (x) => typeof x === "number" && Number.isFinite(x);

/** Pure: a stored candle's source: "mt5" for the broker's bars (src mt5, mt5-feed, mt5-exec), else "tradingview". */
export function candleSource(c) {
  return /^mt5/.test(String(c?.src ?? "")) ? "mt5" : "tradingview";
}

/** Pure: the window's basis and its counts by source. */
export function chartBasis(candles) {
  const mt5 = candles.filter((c) => c.src === "mt5");
  const tv = candles.length - mt5.length;
  const sources = { mt5: mt5.length, tradingview: tv };
  if (!tv) return { basis: "MT5 broker closed bars (forming bar excluded)", sources };
  if (!mt5.length) return { basis: "TradingView closed bars retained from before the TV exit (forming bar excluded)", sources };
  return { basis: `Mixed: ${tv} TradingView closed bars retained from before the TV exit and ${mt5.length} MT5 broker closed bars (each candle's src; forming bar excluded)`, sources };
}

export async function readChartCandles(env, { timeframe = "H1", limit = 300 } = {}) {
  const tf = String(timeframe || "").toUpperCase();
  if (!CHART_TIMEFRAMES.includes(tf)) return { status: 400, body: { error: "unsupported_timeframe", allowed: CHART_TIMEFRAMES } };
  const n = Math.min(MAX_LIMIT, Math.max(10, Math.floor(Number(limit)) || 300));
  const spec = SERIES.find((s) => s.symbol === CANONICAL_SYMBOL && s.timeframe === tf);
  if (!env.MARKET_DATA_CACHE) return { status: 503, body: { error: "cache_not_configured" } };
  const record = await readSeries(env.MARKET_DATA_CACHE, spec);
  const candles = (Array.isArray(record?.candles) ? record.candles : [])
    .slice(-n)
    .filter((c) => [c.time, c.open, c.high, c.low, c.close].every(finite))
    .map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: finite(c.volume) ? c.volume : null, src: candleSource(c) }));
  if (candles.length === 0) return { status: 503, body: { error: "no_data_yet", symbol: CANONICAL_SYMBOL, timeframe: tf } };
  const last = candles.at(-1);
  return {
    status: 200,
    body: {
      symbol: CANONICAL_SYMBOL,
      timeframe: tf,
      interval_seconds: spec.seconds,
      provider: PROVIDER,
      ...chartBasis(candles),
      fetched_at: typeof record?.fetched_at === "string" ? record.fetched_at : null,
      latest_close_time: new Date((last.time + spec.seconds) * 1000).toISOString(),
      count: candles.length,
      candles
    }
  };
}
