// TV6b (#758, the owner: "lanjutkan migrasi semua, lepas dari tradingview"): the War Room chart's caption names the broker
// feed. GET /api/ohlcv (market-data-ingestion/src/chart-reader.mjs readChartCandles) serves the MT5 broker's closed bars
// since TV-exit #2/#7 (FEED_PRIMARY mt5) and carries `sources` { mt5, tradingview }: the count of each candle's `src` in
// the window, where "tradingview" bars are the ones retained from before the exit (no new ones arrive). The caption
// reads those counts, never a guess. Pure and null-safe. No React here.

export const CHART_FEED_LABEL = "Broker feed (MT5) closed bars";

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Pure: the chart caption's source words from one /api/ohlcv body (without the " · feed scale" tail). */
export function chartFeedCaption(d: unknown): string {
  const o = d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  const tf = typeof o.timeframe === "string" && o.timeframe ? o.timeframe : "…";
  const src = o.sources && typeof o.sources === "object" ? (o.sources as Record<string, unknown>) : {};
  const mt5 = count(src.mt5), kept = count(src.tradingview);
  if (!kept) return `${CHART_FEED_LABEL} · ${tf}`;
  const history = `${kept} older TradingView bars kept as history`;
  return mt5 ? `${CHART_FEED_LABEL} · ${tf} · ${history}` : `${history} · ${tf} · no broker feed (MT5) bar yet`;
}
