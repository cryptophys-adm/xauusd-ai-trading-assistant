// Read-only operational diagnostics for the local_computation lane.
//
// The lane's state lives in KV (series caches, last refresh and last publish summaries).
// The Nexus dashboard reaches this through the MarketDataReader RPC entrypoint.
import { SERIES, LAST_REFRESH_KEY, readSeries } from "./tradingview-source.mjs";
import { LAST_PUBLISH_KEY } from "./local-publisher.mjs";

async function readJson(kv, key) {
  const raw = await kv.get(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function readDiagnostics(env, { now = Date.now() } = {}) {
  const kv = env.MARKET_DATA_CACHE;
  if (!kv) return { status: 503, body: { error: "cache_not_configured" } };
  const [lastRefresh, lastPublish, records] = await Promise.all([
    readJson(kv, LAST_REFRESH_KEY),
    readJson(kv, LAST_PUBLISH_KEY),
    Promise.all(SERIES.map((spec) => readSeries(kv, spec)))
  ]);
  return {
    status: 200,
    body: {
      worker: "xauusd-tradingview-pull-adapter",
      checked_at: new Date(now).toISOString(),
      publisher_configured: typeof env.AI_WORKER?.submit === "function",
      last_refresh: lastRefresh,
      last_publish: lastPublish,
      series: SERIES.map((spec, index) => {
        const record = records[index];
        const last = Array.isArray(record?.candles) ? record.candles.at(-1) : null;
        return {
          series: spec.key,
          symbol: spec.symbol,
          interval: spec.interval,
          timeframe: spec.timeframe,
          role: spec.role,
          derived_from: spec.derived_from || null,
          cadence_seconds: spec.cadence || null,
          candle_count: typeof record?.candle_count === "number" ? record.candle_count : (Array.isArray(record?.candles) ? record.candles.length : 0),
          fetched_at: typeof record?.fetched_at === "string" ? record.fetched_at : null,
          latest_open_time: last?.open_time || null,
          latest_close_time: last?.close_time || null
        };
      })
    }
  };
}
