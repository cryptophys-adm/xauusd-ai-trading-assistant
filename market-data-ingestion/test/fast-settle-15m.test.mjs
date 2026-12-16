import test from "node:test";
import assert from "node:assert/strict";
import { SERIES, writeSeries } from "../src/tradingview-source.mjs";

const { default: worker, internals } = await import("../src/index.mjs");

class MemoryKV {
  constructor() { this.map = new Map(); }
  async get(key) { return this.map.get(key) ?? null; }
  async put(key, value) { this.map.set(key, value); }
}

async function seedSeriesAt(kv, nowSec) {
  for (const spec of SERIES) {
    const count = Math.min(spec.retain, spec.interval === "1m" ? 3000 : spec.interval === "5m" ? 5000 : 500);
    const lastOpen = Math.floor(nowSec / spec.seconds) * spec.seconds;
    const t = Array.from({ length: count }, (_, i) => lastOpen - (count - 1 - i) * spec.seconds);
    const o = t.map((_, i) => 2300 + Math.sin(i / 9));
    const c = o.map((x, i) => x + Math.sin(i / 3) * 0.4);
    const h = o.map((x, i) => Math.max(x, c[i]) + 0.3);
    const l = o.map((x, i) => Math.min(x, c[i]) - 0.3);
    const v = t.map((_, i) => (spec.symbol === "TVC:DXY" ? null : 100 + (i % 13)));
    const candles = internals.closedCandlesFromColumns({ t, o, h, l, c, v }, spec, nowSec);
    await writeSeries(kv, spec, {
      series: spec.key,
      symbol: spec.symbol,
      interval: spec.interval,
      timeframe: spec.timeframe,
      fetched_at: new Date(nowSec * 1000).toISOString(),
      candle_count: candles.length,
      volume_available: candles.length > 0 && candles.every((bar) => bar.volume !== null),
      ...(spec.derived_from ? { derived_from: spec.derived_from } : {}),
      candles
    });
  }
}

test("shouldFastSettle15m triggers only in MT5 primary mode within 52s of a 15m close while the 15m boundary is unsettled", () => {
  const { shouldFastSettle15m } = internals;
  const at15m = Date.parse("2026-11-04T10:15:02.000Z");
  const lateWindow = Date.parse("2026-11-04T10:15:50.000Z");
  const midBar = Date.parse("2026-11-04T10:17:02.000Z");
  const pastWindow = Date.parse("2026-11-04T10:15:55.000Z");
  const staleM5Key = `OANDA:XAUUSD:5:${Date.parse("2026-11-04T10:05:00.000Z")}`;
  const expectedM5Key = `OANDA:XAUUSD:5:${Date.parse("2026-11-04T10:10:00.000Z")}`;

  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: at15m, m5Status: "no_fresh_m5_close" }), true);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: lateWindow, m5Status: "no_fresh_m5_close" }), true);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: at15m, m5Status: "already_published", m5CandleKey: staleM5Key }), true);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "tradingview" }, nowMs: at15m, m5Status: "no_fresh_m5_close" }), false);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: at15m, m5Status: "published", m5CandleKey: expectedM5Key }), false);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: at15m, m5Status: "already_published", m5CandleKey: expectedM5Key }), false);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: midBar, m5Status: "no_fresh_m5_close" }), false);
  assert.equal(shouldFastSettle15m({ env: { FEED_PRIMARY: "mt5" }, nowMs: pastWindow, m5Status: "no_fresh_m5_close" }), false);
});

test("scheduled fast-settle skips empty polls without rebuilding and settles immediately when broker M1 arrives on 3rd check", async (t) => {
  const closeSec = Math.floor(Date.parse("2026-11-04T10:15:00.000Z") / 1000);
  t.mock.timers.enable({ apis: ["Date"], now: closeSec * 1000 + 2000 });
  const kv = new MemoryKV();
  // Seed closed bars ending BEFORE 10:15 (last 1m bar closes at 10:13 -> M5/M15 10:15 bucket incomplete on initial run)
  // and mark the prior 10:05-10:10 M5 / 09:45-10:00 M15 closes as already published (normal production state).
  await seedSeriesAt(kv, closeSec - 65);
  await kv.put(`market-data:v2:local-published:OANDA:XAUUSD:5:${(closeSec - 600) * 1000}`, JSON.stringify({ status: "published" }));
  await kv.put(`market-data:v2:local-published:OANDA:XAUUSD:15:${(closeSec - 1800) * 1000}`, JSON.stringify({ status: "published" }));

  let mt5Calls = 0;
  const contexts = [];
  const posts = [];
  const ai = {
    async corpusBars(req) {
      // Only count OANDA:XAUUSD MT5 primary calls (since_ms near closeSec), ignore macro/broker series with different since_ms.
      if (req?.prefer_feed) mt5Calls += 1;
      // Call 1 (initial) and Call 2 (1st empty retry): empty; Call 3 (2nd retry): final 10:13 and 10:14 M1 bars arrive.
      if (mt5Calls >= 3) {
        return {
          status: "ok",
          source: "broker_mt5",
          feed: true,
          bars: [
            { t: (closeSec - 120) * 1000, o: 2300, h: 2301, l: 2299, c: 2300.5, v: 120 },
            { t: (closeSec - 60) * 1000, o: 2300.5, h: 2301.2, l: 2300, c: 2300.8, v: 130 }
          ]
        };
      }
      return { status: "ok", source: "broker_mt5", feed: true, bars: [] };
    },
    async submit(body) { posts.push(body); return { status: 202, body: { status: "accepted" } }; },
    async submitContext(body) { contexts.push(body); return { status: 202, body: { status: "accepted" } }; },
    async submitHud() { return { status: 202, body: { status: "accepted" } }; }
  };

  const env = {
    MARKET_DATA_INGEST_SECRET: "test-secret",
    MARKET_DATA_CACHE: kv,
    AI_WORKER: ai,
    FEED_PRIMARY: "mt5",
    FEED_FALLBACK_MODE: "auto",
    M5_PARITY_PUBLISH: "true",
    M15_PARITY_PUBLISH: "true",
    HUD_SNAPSHOT_PUBLISH: "true",
    FAST_SETTLE_15M_DELAY_MS: "0"
  };

  const pending = [];
  await worker.scheduled({ cron: "* * * * *" }, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);

  assert.ok(mt5Calls >= 3, `expected fast-settle retry to re-query corpusBars across empty poll until M1 arrived (got ${mt5Calls})`);
  assert.equal(contexts.length, 1, "fast-settle forwards 15m m5Context immediately on retry");
  assert.equal(contexts[0].candle_time, "2026-11-04T10:15:00.000Z");
  assert.ok(posts.some((p) => p.timeframe === "15" && p.candle_time === "2026-11-04T10:00:00.000Z"));
});

test("readSeries serves read-your-own-writes immediately when Cloudflare KV returns stale edge cache after applyMt5Fallback", async (t) => {
  const closeSec = Math.floor(Date.parse("2026-11-04T10:15:00.000Z") / 1000);
  t.mock.timers.enable({ apis: ["Date"], now: closeSec * 1000 + 2000 });

  // Simulates Cloudflare KV's 60s edge cache: once a series key is read, subsequent get() calls keep returning
  // the pre-write edge copy even though put() updated backing storage.
  class StaleReadKV {
    constructor() { this.backing = new Map(); this.edgeCache = new Map(); }
    async get(key) {
      if (this.edgeCache.has(key)) return this.edgeCache.get(key);
      const val = this.backing.get(key) ?? null;
      if (val !== null && key.startsWith("market-data:v2:series:")) this.edgeCache.set(key, val);
      return val;
    }
    async put(key, value) { this.backing.set(key, value); }
  }

  const kv = new StaleReadKV();
  await seedSeriesAt(kv, closeSec - 65);
  await kv.put(`market-data:v2:local-published:OANDA:XAUUSD:5:${(closeSec - 600) * 1000}`, JSON.stringify({ status: "published" }));
  await kv.put(`market-data:v2:local-published:OANDA:XAUUSD:15:${(closeSec - 1800) * 1000}`, JSON.stringify({ status: "published" }));

  const contexts = [];
  const posts = [];
  const ai = {
    async corpusBars(req) {
      if (req?.prefer_feed) {
        return {
          status: "ok",
          source: "broker_mt5",
          feed: true,
          bars: [
            { t: (closeSec - 120) * 1000, o: 2300, h: 2301, l: 2299, c: 2300.5, v: 120 },
            { t: (closeSec - 60) * 1000, o: 2300.5, h: 2301.2, l: 2300, c: 2300.8, v: 130 }
          ]
        };
      }
      return { status: "ok", source: "broker_mt5", feed: true, bars: [] };
    },
    async submit(body) { posts.push(body); return { status: 202, body: { status: "accepted" } }; },
    async submitContext(body) { contexts.push(body); return { status: 202, body: { status: "accepted" } }; },
    async submitHud() { return { status: 202, body: { status: "accepted" } }; }
  };

  const env = {
    MARKET_DATA_INGEST_SECRET: "test-secret",
    MARKET_DATA_CACHE: kv,
    AI_WORKER: ai,
    FEED_PRIMARY: "mt5",
    FEED_FALLBACK_MODE: "auto",
    M5_PARITY_PUBLISH: "true",
    M15_PARITY_PUBLISH: "true",
    HUD_SNAPSHOT_PUBLISH: "true",
    FAST_SETTLE_15M_DELAY_MS: "0"
  };

  const pending = [];
  await worker.scheduled({ cron: "* * * * *" }, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);

  assert.equal(contexts.length, 1, "buildBundle must observe read-your-own-writes M5 close immediately despite stale KV edge cache");
  assert.equal(contexts[0].candle_time, "2026-11-04T10:15:00.000Z");
  assert.ok(posts.some((p) => p.timeframe === "15" && p.candle_time === "2026-11-04T10:00:00.000Z"));
});
