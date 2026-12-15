import { buildLocalEngineInput } from "./engine-inputs.mjs";
import { feedPrimary, applyMt5Fallback, applyBrokerSeries, fillHoles, recordPrimaryShadow } from "./mt5-fallback.mjs";
import { applyCmcUsdt } from "./cmc-usdt-series.mjs";
import { applyUs10y } from "./us10y-series.mjs";
import { runBrokerShadow } from "./broker-shadow.mjs";
import { runBrokerTrigger } from "./broker-trigger.mjs";
import { calculateProphetR38Core } from "../../local-engines/prophet-r38/src/core.mjs";
import { publishLocalComputation, publishM5LocalComputation, publishM15LocalComputation, publishHtfLocalComputation, publishHudSnapshots, LAST_PUBLISH_KEY, LAST_HUD_PUBLISH_KEY } from "./local-publisher.mjs";
import { m5WebhookCandleKey } from "../../local-engines/producer/src/m5-local-producer.mjs";
import { SERIES, LAST_REFRESH_KEY, refreshSeries, buildBundle, closedCandlesFromColumns, mergeCandles, planRequest, marketClosed, closureId, settleSeconds, SETTLE_SECONDS } from "./tradingview-source.mjs";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const WORKER_NAME = "xauusd-tradingview-pull-adapter";
const STATUS_KEY = LAST_REFRESH_KEY;

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

function getBearer(request) {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) diff |= (a[i % (a.length || 1)] || 0) ^ (b[i % (b.length || 1)] || 0);
  return diff === 0;
}

/**
 * The cron runs every minute, so writing the refresh summary on every run cost 1,440 KV writes a
 * day on its own (owner 2026-11-11, resource management: "KV writes"). The summary is written when
 * something happened (a pull, an update, a derived bar, an error or a new status) or when the stored
 * one is older than STATUS_REWRITE_MS; an idle "up_to_date" minute writes nothing.
 */
export const STATUS_REWRITE_MS = 30 * 60_000;
export async function writeRefreshStatus(kv, summary, now = Date.now()) {
  if (!kv) return false;
  let previous = null;
  try { previous = JSON.parse((await kv.get(STATUS_KEY)) || "null"); } catch { previous = null; }
  // A new closed-market idle mark is always written: the cron reads it to stand still (closedMarketIdle).
  const quiet = summary.status === "up_to_date" && !(summary.requested > 0) && !(summary.updated?.length) && !(summary.derived?.length)
    && (summary.closed_idle ?? null) === (previous?.closed_idle ?? null);
  const fresh = previous?.status === summary.status && Date.parse(previous?.checked_at || "") > now - STATUS_REWRITE_MS;
  if (quiet && fresh) return false;
  await kv.put(STATUS_KEY, JSON.stringify(summary), { expirationTtl: 60 * 60 * 24 * 7 });
  return true;
}

async function pull(env, options = {}) {
  const result = await refreshSeries(env, options);
  const now = Date.now();
  // Gold is closed and this run left nothing to bootstrap or heal: mark the closure idle, so the next
  // minutes of the same closure read only this summary (closedMarketIdle).
  const closure = closureId(Math.floor(now / 1000));
  const idle = closure && result.status === "up_to_date" && !result.due?.bootstrap?.length && !result.due?.heal?.length;
  const summary = { ...result, ...(idle ? { closed_idle: closure } : {}), checked_at: new Date(now).toISOString() };
  await writeRefreshStatus(env.MARKET_DATA_CACHE, summary, now);
  return summary;
}

/**
 * Closed-market idle (2026-11-14, resource audit; owner: "lebih hemat read/write D1 dan KV"). From Friday
 * 17:30 to Sunday 18:00 New York no gold bar closes, yet every minute's run read all 15 series twice, the
 * fallback switch and each publisher's dedupe key: about 40 KV reads a minute. Once one full run of a
 * closure left nothing to bootstrap or heal, pull() marks the closure in the refresh summary; while the
 * mark matches the current closure, a run reads only that summary and stops (one KV read), rewriting it
 * every STATUS_REWRITE_MS as a heartbeat. The reopen (closureId null) runs the full cycle again, the first
 * post-open pull included. A closure without the mark (a fallback to heal, an empty series) runs in full.
 */
export async function closedMarketIdle(kv, now = Date.now()) {
  const closure = closureId(Math.floor(now / 1000));
  if (!closure || !kv) return false;
  let status = null;
  try { status = JSON.parse((await kv.get(STATUS_KEY)) || "null"); } catch { status = null; }
  if (status?.closed_idle !== closure) return false;
  if (!(Date.parse(status.checked_at || "") > now - STATUS_REWRITE_MS)) {
    await kv.put(STATUS_KEY, JSON.stringify({ ...status, status: "up_to_date", requested: 0, updated: [], derived: [], market_closed: true, checked_at: new Date(now).toISOString() }), { expirationTtl: 60 * 60 * 24 * 7 });
  }
  return true;
}

async function readLatest(env) {
  if (!env.MARKET_DATA_CACHE) return { available: false, reason: "market_data_cache_not_configured" };
  const bundle = await buildBundle(env);
  const now = Date.now();
  const latestCandleAt = Date.parse(bundle.latest_closed_m5_close_time || "");
  if (!Number.isFinite(latestCandleAt)) return { available: false, reason: "no_successful_pull_yet" };
  if (latestCandleAt > now + 5 * 60 * 1000) return { available: false, reason: "latest_closed_candle_time_in_future" };
  if (now - latestCandleAt > 15 * 60 * 1000) {
    return {
      available: false,
      reason: "latest_closed_market_candle_stale",
      latest_closed_m5_close_time: bundle.latest_closed_m5_close_time,
      candle_age_ms: now - latestCandleAt
    };
  }
  return { available: true, ...bundle };
}

function publicError(error) {
  const code = asString(error?.code) || "market_data_pull_failed";
  const status = code === "gateway_not_configured" || code === "cache_not_configured" ? 503 : 502;
  return { status, body: { worker: WORKER_NAME, available: false, error: code, checked_at: new Date().toISOString() } };
}

async function handlePull(request, env) {
  if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) {
    return json({ error: "unauthorized" }, 401);
  }
  try {
    const result = await pull(env);
    const status = result.status === "mcp_quota_exceeded" ? 429
      : ["mcp_quota_cooldown_active", "gateway_unavailable", "daily_budget_exhausted"].includes(result.status) ? 503 : 200;
    return json({ worker: WORKER_NAME, ...result }, status);
  } catch (error) {
    const result = publicError(error);
    return json(result.body, result.status);
  }
}

const worker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      let lastRefresh = null;
      try { lastRefresh = JSON.parse((await env.MARKET_DATA_CACHE?.get(STATUS_KEY)) || "null"); } catch { lastRefresh = null; }
      let lastHud = null;
      try { lastHud = JSON.parse((await env.MARKET_DATA_CACHE?.get(LAST_HUD_PUBLISH_KEY)) || "null"); } catch { lastHud = null; }
      return json({
        status: "ok",
        worker: WORKER_NAME,
        // Version provenance (owner 2026-11-15, P5): injected by the deploy workflow.
        commit: String(env.DEPLOY_COMMIT ?? "").slice(0, 12) || null,
        deployed_at: env.DEPLOYED_AT ?? null,
        provider: "mt5",
        pull_auth_configured: Boolean(asString(env.MARKET_DATA_INGEST_SECRET)),
        local_publisher_configured: typeof env.AI_WORKER?.submit === "function",
        cache_configured: Boolean(env.MARKET_DATA_CACHE),
        cron: "*/5 * * * *",
        series: SERIES.map(({ symbol, interval, timeframe, retain, role, derived_from }) => ({ symbol, interval, timeframe, retain, role, derived_from: derived_from || null })),
        // The HUD publisher per chart: status and candle only (D1 catch-up, 2026-11-06).
        last_hud_publish: lastHud ? { published_at: lastHud.published_at ?? null, charts: Object.fromEntries(Object.entries(lastHud.charts || {}).map(([c, r]) => [c, { status: r?.status ?? null, candle_key: r?.candle_key ?? null, ...(r?.catch_up ? { catch_up: true } : {}), ...(r?.chart_plane ? { chart_plane: r.chart_plane } : {}) }])) } : null,
        last_refresh: lastRefresh ? { status: lastRefresh.status, checked_at: lastRefresh.checked_at, requested: lastRefresh.requested, failed: lastRefresh.failed, quota_cooldown_until: lastRefresh.quota_cooldown_until, closed_idle: lastRefresh.closed_idle ?? null } : null
      });
    }
    if (request.method === "POST" && url.pathname === "/pull") return handlePull(request, env);
    if (request.method === "POST" && url.pathname === "/publish-local") {
      if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) return json({ error: "unauthorized" }, 401);
      const result = await publishLocalComputation(env, { force: url.searchParams.get("force") === "true" });
      const failed = ["publisher_not_configured", "cache_not_configured", "partial_failure"].includes(result.status);
      return json({ worker: WORKER_NAME, ...result }, failed ? 503 : 200);
    }
    if (request.method === "GET" && url.pathname === "/local-computation/latest") {
      if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) return json({ error: "unauthorized" }, 401);
      let last = null;
      try { last = JSON.parse((await env.MARKET_DATA_CACHE?.get(LAST_PUBLISH_KEY)) || "null"); } catch { last = null; }
      return json({ worker: WORKER_NAME, last_publish: last }, last ? 200 : 404);
    }
    if (request.method === "GET" && url.pathname === "/engine-inputs") {
      if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) {
        return json({ error: "unauthorized" }, 401);
      }
      const engine = (url.searchParams.get("engine") || "").toLowerCase();
      if (!["mizan", "prophet", "gmi"].includes(engine)) {
        return json({ error: "engine_required", allowed_engines: ["mizan", "prophet", "gmi"] }, 400);
      }
      const latest = await readLatest(env);
      if (!latest.available) return json(latest, 503);
      return json(buildLocalEngineInput(latest, engine), 200);
    }
    if (request.method === "GET" && url.pathname === "/engine-shadow") {
      if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) {
        return json({ error: "unauthorized" }, 401);
      }
      const engine = (url.searchParams.get("engine") || "").toLowerCase();
      if (!["mizan", "prophet", "gmi"].includes(engine)) {
        return json({ error: "engine_required", allowed_engines: ["mizan", "prophet", "gmi"] }, 400);
      }
      const latest = await readLatest(env);
      if (engine !== "prophet") {
        if (latest.available) {
          const contract = buildLocalEngineInput(latest, engine);
          return json({
            worker: WORKER_NAME,
            engine,
            engine_shadow_status: "blocked_no_local_calculator",
            calculation_status: contract.calculation_status,
            data_status: contract.data_status,
            history_gaps: contract.history_gaps,
            unavailable_inputs: contract.unavailable_inputs,
            missing_dependencies: contract.missing_dependencies,
            calculation_allowed_for_trusted_evidence: false,
            parity_status: "not_proven"
          }, 501);
        }
        return json({
          worker: WORKER_NAME,
          engine,
          engine_shadow_status: "blocked_no_local_calculator",
          calculation_status: engine === "mizan" ? "blocked_source_identity" : "blocked_missing_gmi_inputs",
          data_status: latest.reason || "market_data_unavailable",
          calculation_allowed_for_trusted_evidence: false,
          parity_status: "not_proven"
        }, 501);
      }
      if (!latest.available) return json(latest, 503);
      const contract = buildLocalEngineInput(latest, engine);
      if (contract.data_status !== "history_ready_for_shadow") {
        return json({
          worker: WORKER_NAME,
          engine,
          engine_shadow_status: "blocked_insufficient_history",
          data_status: contract.data_status,
          history_gaps: contract.history_gaps,
          calculation_allowed_for_trusted_evidence: false,
          parity_status: "not_proven"
        }, 503);
      }
      const htf = {
        M15: latest.timeframes?.M15?.candles || [],
        H1: latest.timeframes?.H1?.candles || [],
        H4: latest.timeframes?.H4?.candles || [],
        D1: latest.timeframes?.D1?.candles || [],
        W1: latest.timeframes?.W1?.candles || []
      };
      const bars = (latest.timeframes?.M5?.candles || []).slice(-500).map((bar) => ({ ...bar, confirmed: true }));
      const calculated = calculateProphetR38Core(bars, {
        timeframe_minutes: 5,
        gmi_closed_only: true,
        higher_timeframes: htf
      });
      return json({
        worker: WORKER_NAME,
        engine,
        engine_shadow_status: "partial_calculation_available",
        calculation_status: "partial_unverified_kernel",
        implementation_scope: calculated.implementation_scope,
        source: calculated.source,
        symbol: latest.source?.canonical_symbol || "OANDA:XAUUSD",
        provider: latest.source?.provider || null,
        fetched_at: latest.fetched_at,
        latest_closed_m5_close_time: latest.latest_closed_m5_close_time,
        history_requirements: calculated.history_requirements,
        input_history_counts: {
          M5: bars.length,
          M5_available_in_cache: latest.timeframes?.M5?.candle_count || 0,
          M5_engine_window_limit: 500,
          M15: htf.M15.length,
          H1: htf.H1.length,
          H4: htf.H4.length,
          D1: htf.D1.length,
          W1: htf.W1.length
        },
        output_count: Math.min(20, calculated.outputs.length),
        outputs: calculated.outputs.slice(-20),
        parity_status: "not_proven",
        calculation_allowed_for_trusted_evidence: false,
        warnings: [
          "This is a partial local R38 kernel, not the full R38 engine.",
          "TradingView fixture parity has not been demonstrated.",
          "Never use these outputs as trusted evidence or live trade instructions."
        ]
      }, 200);
    }
    if (request.method === "GET" && url.pathname === "/latest") {
      if (!constantTimeEqual(getBearer(request), asString(env.MARKET_DATA_INGEST_SECRET))) {
        return json({ error: "unauthorized" }, 401);
      }
      const latest = await readLatest(env);
      return json(latest, latest.available ? 200 : 503);
    }
    return json({ error: "not_found" }, 404);
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil((async () => {
      // Gold closed and this closure already idle: one KV read, nothing else (closedMarketIdle).
      try { if (await closedMarketIdle(env.MARKET_DATA_CACHE)) return; } catch { /* run the full cycle */ }
      let pullStatus = null;
      // The records the refresh left, so the bundle below reads no series again (2026-11-14).
      const records = [];
      try {
        const pulled = await pull(env, { keep: records });
        pullStatus = pulled?.status ?? null;
      } catch (error) {
        pullStatus = asString(error?.code) || "market_data_pull_failed";
        // Keep logs sanitized: never log URLs, secrets, request headers or raw provider payloads.
        console.error(JSON.stringify({
          worker: WORKER_NAME,
          event: "scheduled_pull_failed",
          code: asString(error?.code) || "market_data_pull_failed",
          checked_at: new Date().toISOString()
        }));
      }
      // The MT5 fallback (docs/RFC_MT5_FALLBACK.md): while TradingView is down, the broker's closed M1 bars
      // stand in for the chart source, before the bundle is built for the engines and the 5m context.
      try {
        const fallback = await applyMt5Fallback(env, pullStatus);
        // The fallback rewrote series: the bundle is read from KV again.
        if (fallback.status === "active") records.length = 0;
        if (!["off", "inactive", "market_closed"].includes(fallback.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "mt5_fallback", ...fallback }));
      } catch (error) {
        records.length = 0;
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "mt5_fallback_failed", code: asString(error?.code) || "fallback_failed" }));
      }
      // BF1 (d): the holes inside the 1m series' last 10 hours, filled from the corpus (feed first) every 5 minutes.
      try {
        const fill = await fillHoles(env);
        if (fill.status === "filled") records.length = 0;
        if (["filled", "nothing_in_corpus", "failed"].includes(fill.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "fill_holes", ...fill }));
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "fill_holes_failed", code: asString(error?.code) || "fill_holes_failed" }));
      }
      // Independent pre-bundle maintenance steps run concurrently before building the bundle.
      await Promise.all([
        (async () => {
          try {
            const shadow = await recordPrimaryShadow(env);
            if (["recorded", "failed"].includes(shadow.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "primary_shadow", ...shadow }));
          } catch { /* never fatal */ }
        })(),
        (async () => {
          try {
            const usdt = await applyCmcUsdt(env);
            if (["appended", "failed"].includes(usdt.status)) { if (usdt.status === "appended") records.length = 0; console.log(JSON.stringify({ worker: WORKER_NAME, event: "cmc_usdt_series", ...usdt })); }
          } catch { /* never fatal */ }
        })(),
        (async () => {
          try {
            const us10y = await applyUs10y(env);
            if (["written", "marked_tradingview", "failed"].includes(us10y.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "us10y_series", ...us10y }));
          } catch { /* never fatal */ }
        })(),
        (async () => {
          try {
            const broker = await applyBrokerSeries(env);
            if (broker.some((x) => x.bars || x.status === "failed")) console.log(JSON.stringify({ worker: WORKER_NAME, event: "broker_series", series: broker }));
          } catch (error) {
            console.error(JSON.stringify({ worker: WORKER_NAME, event: "broker_series_failed", code: asString(error?.code) || "broker_series_failed" }));
          }
        })()
      ]);
      // Build the bundle once for both publish and informational 5m context.
      let latestBundle = null;
      try { latestBundle = await buildBundle(env, Date.now(), records); } catch { latestBundle = null; }
      let { m5Status, m5CandleKey } = await publishBundleCycle(env, latestBundle);
      // Near a 15m close in MT5 primary mode, if the broker minute closing the 15m bar has not settled by
      // cron +1s, poll at 5s intervals (skipping bundle rebuilds when no new M1 arrived) up to +52s.
      const fastDelayMs = env?.FAST_SETTLE_15M_DELAY_MS != null && Number.isFinite(Number(env.FAST_SETTLE_15M_DELAY_MS)) && Number(env.FAST_SETTLE_15M_DELAY_MS) >= 0
        ? Number(env.FAST_SETTLE_15M_DELAY_MS) : FAST_SETTLE_15M_DELAY_MS;
      for (let retry = 0; retry < FAST_SETTLE_15M_MAX_RETRIES && shouldFastSettle15m({ env, nowMs: Date.now(), m5Status, m5CandleKey }); retry++) {
        if (fastDelayMs > 0) await new Promise((r) => setTimeout(r, fastDelayMs));
        let fb = null;
        try { fb = await applyMt5Fallback(env, pullStatus); } catch { fb = null; }
        if (fb?.status !== "active") continue;
        let retryBundle = null;
        try { retryBundle = await buildBundle(env, Date.now(), []); } catch { retryBundle = null; }
        ({ m5Status, m5CandleKey } = await publishBundleCycle(env, retryBundle));
      }
    })());
  }
};

export const FAST_SETTLE_15M_DELAY_MS = 5_000;
export const FAST_SETTLE_15M_MAX_RETRIES = 8;
export const FAST_SETTLE_15M_WINDOW_SEC = 52;

/**
 * Pure: within the first FAST_SETTLE_15M_WINDOW_SEC seconds after a 15m close in MT5 primary mode,
 * if the M5/M15 bucket for the just-closed 15m boundary has not settled yet (either `no_fresh_m5_close`
 * or `published`/`already_published` for an earlier bar), retry quickly instead of waiting a full minute.
 */
export function shouldFastSettle15m({ env, nowMs = Date.now(), m5Status, m5CandleKey = null } = {}) {
  if (feedPrimary(env) !== "mt5") return false;
  const nowSec = Math.floor(Number(nowMs) / 1000);
  if (!Number.isFinite(nowSec) || (nowSec % 900) >= FAST_SETTLE_15M_WINDOW_SEC) return false;
  if (m5Status === "no_fresh_m5_close") return true;
  if (m5Status === "already_published" || m5Status === "published") {
    const boundarySec = Math.floor(nowSec / 900) * 900;
    const expectedM5Key = m5WebhookCandleKey((boundarySec - 300) * 1000);
    return Boolean(m5CandleKey) && m5CandleKey !== expectedM5Key;
  }
  return false;
}

async function publishBundleCycle(env, latestBundle) {
  let m5Context = null;
  let m5Status = null;
  let m5CandleKey = null;
  let publishedM15 = null;
  // Stage A (parallel critical path): publish HUD BEFORE H1 (2026-11-09 invariant) alongside M5, M15, and 5m trigger.
  await Promise.all([
    (async () => {
      try {
        const trigger = await runBrokerTrigger(env, { bundle: latestBundle });
        if (!["off", "unavailable", "already_sent"].includes(trigger.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "broker_trigger", ...trigger }));
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "broker_trigger_failed", code: asString(error?.code) || "broker_trigger_failed" }));
      }
    })(),
    (async () => {
      try {
        const hud = await publishHudSnapshots(env, { bundle: latestBundle });
        const failed = Object.entries(hud.charts || {}).filter(([, r]) => !["published", "already_published", "no_fresh_close"].includes(r.status));
        if (failed.length) console.error(JSON.stringify({ worker: WORKER_NAME, event: "hud_snapshot_publish_failed", charts: Object.fromEntries(failed.map(([c, r]) => [c, r.status])) }));
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "hud_snapshot_publish_failed", code: asString(error?.code) || "publish_failed" }));
      }
    })(),
    (async () => {
      try {
        const publishedM5 = await publishM5LocalComputation(env, { bundle: latestBundle });
        m5Status = publishedM5?.status ?? null;
        m5CandleKey = publishedM5?.candle_key ?? null;
        m5Context = publishedM5.context || null;
        if (!["m5_publish_disabled", "no_fresh_m5_close", "already_published"].includes(publishedM5.status)) {
          console.log(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_m5", status: publishedM5.status, candle_key: publishedM5.candle_key || null, gmi_error: publishedM5.gmi_error || null }));
        }
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_m5_failed", code: asString(error?.code) || "publish_failed" }));
      }
    })(),
    (async () => {
      try {
        publishedM15 = await publishM15LocalComputation(env, { bundle: latestBundle });
        if (!["m15_publish_disabled", "no_fresh_m15_close", "already_published"].includes(publishedM15.status)) {
          console.log(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_m15", status: publishedM15.status, candle_key: publishedM15.candle_key || null, gmi_error: publishedM15.gmi_error || null }));
        }
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_m15_failed", code: asString(error?.code) || "publish_failed" }));
      }
    })()
  ]);
  // Stage B (parallel): immediately forward 5m/15m trigger context alongside H1/HTF/broker-shadow (HUD already landed in Stage A).
  await Promise.all([
    (async () => {
      try {
        if (m5Context && typeof env.AI_WORKER?.submitContext === "function") {
          const result = await env.AI_WORKER.submitContext(m5Context);
          if (result?.status && result.status >= 400) {
            console.error(JSON.stringify({ worker: WORKER_NAME, event: "m5_context_submit_failed", status: result.status }));
          }
        }
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "m5_context_submit_failed", code: asString(error?.code) || "submit_failed" }));
      }
    })(),
    (async () => {
      try {
        const published = await publishLocalComputation(env, { bundle: latestBundle });
        if (!["no_fresh_h1_close", "already_published"].includes(published.status)) {
          console.log(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish", status: published.status, candle_key: published.candle_key || null }));
        }
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_failed", code: asString(error?.code) || "publish_failed" }));
      }
    })(),
    (async () => {
      try {
        const htf = await publishHtfLocalComputation(env, { bundle: latestBundle });
        const notable = Object.entries(htf.charts || {}).filter(([, r]) => !["no_fresh_close", "already_published"].includes(r.status));
        if (htf.status !== "htf_publish_disabled" && notable.length) {
          console.log(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_htf", charts: Object.fromEntries(notable.map(([c, r]) => [c, { status: r.status, candle_key: r.candle_key || null, gmi_error: r.gmi_error || null }])) }));
        }
      } catch (error) {
        console.error(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_htf_failed", code: asString(error?.code) || "publish_failed" }));
      }
    })(),
    (async () => {
      if (publishedM15 && (publishedM15.status === "published" || publishedM15.status === "partial_failure")) {
        try {
          const shadow = await runBrokerShadow(env, { bundle: latestBundle, tvRecords: publishedM15.records, candleKey: publishedM15.candle_key });
          if (!["off", "unavailable"].includes(shadow.status)) console.log(JSON.stringify({ worker: WORKER_NAME, event: "broker_shadow", ...shadow }));
        } catch (error) {
          console.error(JSON.stringify({ worker: WORKER_NAME, event: "local_computation_publish_m15_failed", code: asString(error?.code) || "publish_failed" }));
        }
      }
    })()
  ]);
  return { m5Status, m5CandleKey, m5Context };
}

export const internals = {
  closedCandlesFromColumns,
  mergeCandles,
  planRequest,
  marketClosed,
  SERIES,
  settleSeconds,
  SETTLE_SECONDS,
  FAST_SETTLE_15M_DELAY_MS,
  FAST_SETTLE_15M_MAX_RETRIES,
  FAST_SETTLE_15M_WINDOW_SEC,
  shouldFastSettle15m,
  publishBundleCycle,
  buildBundle,
  constantTimeEqual,
  resetForTests() {}
};

export default worker;
