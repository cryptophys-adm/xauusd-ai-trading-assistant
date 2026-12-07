// GET /api/algo-labs (PR-AL1, #903): read-only Nexus Technical › Algo Labs view
// (`cryptophys.algo-labs-view.v1`). Reads closed feed bars from KV (5m, 15m, 1H, 4H) and
// Lens B state; zero writes, zero DDL, no broker/account fields, never read by Decision Engine or Omega.

import { buildMarketStructureFrame } from "./algo-structure-frame.mjs";
import { algoLabsMode, evaluateAlgoLabs5m, algoLabsReading } from "./algo-labs-engine.mjs";
import { detectH4ReclaimContext, leiContextReading, readLiquidityState } from "./liquidity-lens.mjs";
import { computeTrendSignals, trendSignalsReading } from "./trend-signals.mjs";

export const ALGO_LABS_VIEW_SCHEMA = "cryptophys.algo-labs-view.v1";
const SYMBOL = "OANDA:XAUUSD";
const DRAW_BARS = 160;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const parse = (s) => {
  try {
    return typeof s === "string" ? JSON.parse(s) : (s ?? null);
  } catch {
    return null;
  }
};

async function kvSeries(kv, interval) {
  try {
    const raw = parse(await kv?.get?.(`market-data:v2:series:${SYMBOL}|${interval}`));
    if (Array.isArray(raw)) return raw;
    return Array.isArray(raw?.bars) ? raw.bars : Array.isArray(raw?.candles) ? raw.candles : [];
  } catch {
    return [];
  }
}

function toChartBars(rawBars, nowMs) {
  const out = [];
  for (const b of Array.isArray(rawBars) ? rawBars : []) {
    const open = b?.open ?? b?.o;
    const high = b?.high ?? b?.h;
    const low = b?.low ?? b?.l;
    const close = b?.close ?? b?.c;
    if (![open, high, low, close].every(finite) || close <= 0) continue;
    const closeMs = finite(b?.close_time)
      ? b.close_time
      : typeof b?.close_time === "string"
        ? Date.parse(b.close_time)
        : finite(b?.time)
          ? (b.time > 1e12 ? b.time : b.time * 1000) + 300_000
          : NaN;
    if (Number.isFinite(closeMs) && closeMs > nowMs) continue;
    const timeSec = finite(b?.time)
      ? b.time > 1e12
        ? Math.floor(b.time / 1000)
        : Math.floor(b.time)
      : Number.isFinite(closeMs)
        ? Math.floor((closeMs - 300_000) / 1000)
        : NaN;
    if (!Number.isFinite(timeSec)) continue;
    out.push({
      time: timeSec,
      open: r2(open),
      high: r2(high),
      low: r2(low),
      close: r2(close),
      volume: finite(b?.volume ?? b?.v) ? Math.round(b.volume ?? b.v) : null,
      src: typeof b?.src === "string" ? b.src : null,
      close_s: Number.isFinite(closeMs) ? Math.floor(closeMs / 1000) : timeSec + 300,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out.slice(-DRAW_BARS);
}

function summarizeTf(frame) {
  if (!frame || frame.available !== true) return { available: false, swing_dir: 0, internal_dir: 0, location: null, pd_pct: null };
  return {
    available: true,
    swing_dir: frame.trend?.swing_dir ?? 0,
    internal_dir: frame.trend?.internal_dir ?? 0,
    location: frame.dealing_range?.location ?? null,
    pd_pct: frame.dealing_range?.pd_pct ?? null,
    atr: r2(frame.atr),
  };
}

function formatValidators(validators = {}) {
  const map = [
    ["liquidity", "Liquidity Lens B + LEI H4"],
    ["amd", "AMD Phase + GMI Absorption"],
    ["trend", "Trend Strength R²(72) + RSI(12)"],
    ["harmonic", "Harmonic (Forming & Fit)"],
    ["orb_classic", "ORB Width + Classic Levels"],
    ["chart_pattern", "Chart Patterns (Forming & Fit)"],
    ["price_projection", "Price Projection"],
  ];
  return map.map(([id, label]) => {
    const v = validators?.[id] ?? null;
    if (!v) return { id, label, status: "neutral", detail: "not evaluated" };
    if (id === "price_projection" && !v.active) {
      return { id, label, status: "advisory_off", detail: v.reason ?? "advisory_off_uncalibrated" };
    }
    const status = v.hard_block ? "block" : v.boost ? "boost" : v.pass ? "pass" : "caution";
    return { id, label, status, detail: v.reason ?? status };
  });
}

/**
 * Pure/read-only view composer for Technical › Algo Labs (`GET /api/algo-labs`).
 */
export async function readAlgoLabsView(env, { now = Date.now() } = {}) {
  const mode = algoLabsMode(env);
  const kv = env?.SIGNAL_CACHE;
  const [raw5m, raw15m, raw1h, raw4h, liqState] = await Promise.all([
    kvSeries(kv, "5m"),
    kvSeries(kv, "15m"),
    kvSeries(kv, "1h"),
    kvSeries(kv, "4h"),
    readLiquidityState(env),
  ]);

  const frame5m = buildMarketStructureFrame(raw5m.slice(-500), { timeframe: "5m", nowMs: now, detectPatterns: true });
  const frame15m = buildMarketStructureFrame(raw15m.slice(-300), { timeframe: "15m", nowMs: now, detectPatterns: false });
  const frame1h = buildMarketStructureFrame(raw1h.slice(-240), { timeframe: "1H", nowMs: now, detectPatterns: false });

  const leiRaw = detectH4ReclaimContext(raw4h.slice(-120), { nowMs: now });
  const leiH4 = leiContextReading(leiRaw, env);
  const ts5mRaw = computeTrendSignals(raw5m.slice(-300), { timeframe: "5m", nowMs: now });
  const ts5m = trendSignalsReading(ts5mRaw);

  const lensB = liqState
    ? {
        spread_spike: Boolean(liqState.spread_spike || liqState.conditions?.spread_spike),
        thin_market: Boolean(liqState.thin_market || liqState.conditions?.thin_market),
        rollover: Boolean(liqState.rollover || liqState.conditions?.rollover),
        reclaimed_sweep: Boolean(liqState.sweep?.reclaimed),
        sweep_dir: liqState.sweep?.side === "sell_side" ? 1 : liqState.sweep?.side === "buy_side" ? -1 : 0,
      }
    : {};

  const evalRes = evaluateAlgoLabs5m(
    {
      frame5m,
      frame15m: frame15m.available ? frame15m : null,
      frame1h: frame1h.available ? frame1h : null,
      validators_ctx: {
        lensB,
        leiH4,
        trendSignals: ts5mRaw,
        priceProjection: { calibrated: false, promote_ready: false },
      },
    },
    env,
  );

  const reading = algoLabsReading(evalRes);
  const chartBars = toChartBars(raw5m, now);
  const lastCloseS = chartBars.length ? chartBars[chartBars.length - 1].close_s : null;

  const obZones = (frame5m.ob_volume_zones ?? []).map((z) => ({
    kind: z.kind,
    state: z.state,
    side: z.side,
    tier: z.tier,
    low: r2(z.low),
    high: r2(z.high),
    mid: r2(z.mid),
    mitigation_pct: z.mitigation_pct,
    formation_buy_pct: z.formation_buy_pct,
    retest_buy_pct: z.retest_buy_pct,
    retest_touches: z.retest_touches,
    retest_bars_ago: z.retest_bars_ago,
    rel_vol_ratio: z.rel_vol_ratio,
    formation_source: z.formation_source,
    sd_confirmed: Boolean(z.sd_confirmed),
    volume_pattern: z.volume_pattern,
    pattern_dir: z.pattern_dir,
    veto_dir: z.veto_dir,
  }));

  const obMatrix = {
    support_confluence: obZones.filter((z) => z.volume_pattern === "support_confluence"),
    resistance_confluence: obZones.filter((z) => z.volume_pattern === "resistance_confluence"),
    bearish_divergence: obZones.filter((z) => z.volume_pattern === "bearish_divergence"),
    bullish_divergence: obZones.filter((z) => z.volume_pattern === "bullish_divergence"),
  };

  const mapTargets = (list) =>
    (list ?? []).slice(0, 6).map((t) => ({
      price: r2(t.price),
      dist_atr: t.dist_atr,
      primary_kind: t.primary_kind,
      confluence_score: t.confluence_score,
      confluence_count: t.confluence_count,
      states: t.states,
      sources: t.sources.slice(0, 4),
      has_harmonic: Boolean(t.has_harmonic),
      has_chart_pattern: Boolean(t.has_chart_pattern),
    }));

  return {
    schema: ALGO_LABS_VIEW_SCHEMA,
    mode,
    phase0_verdict: "hold",
    generated_at: new Date(now).toISOString(),
    scale: { prices: "feed", symbol: SYMBOL },
    price: frame5m.available ? r2(frame5m.price) : null,
    atr_5m: frame5m.available ? r2(frame5m.atr) : null,
    last_close_s: lastCloseS,
    bars: chartBars,
    mtf: {
      "5m": summarizeTf(frame5m),
      "15m": summarizeTf(frame15m),
      "1H": summarizeTf(frame1h),
      lei_h4: leiH4,
      trend_5m: ts5m,
    },
    evaluation: {
      reading,
      veto_side: evalRes.veto_side ?? null,
      plan: evalRes.plan
        ? {
            order_type: evalRes.plan.order_type,
            ttl_bars_5m: evalRes.plan.ttl_bars_5m,
            entry: r2(evalRes.plan.entry),
            stop: r2(evalRes.plan.stop),
            tp1: r2(evalRes.plan.tp1),
            tp2: r2(evalRes.plan.tp2),
            risk_atr: evalRes.plan.risk_atr,
            net_rrr: evalRes.plan.net_rrr,
            sl_liquidity_buffered: evalRes.plan.sl_liquidity_buffered,
            tp1_sources: evalRes.plan.tp1_sources,
            has_pattern_target_confluence: evalRes.plan.has_pattern_target_confluence,
          }
        : null,
    },
    validators: formatValidators(evalRes.validators ?? {}),
    ob_matrix: obMatrix,
    ob_zones: obZones,
    intact_pools: (frame5m.liquidity_l1?.intact_pools ?? []).slice(0, 8).map((p) => ({
      kind: p.kind,
      price: r2(p.price),
      touches: p.touches,
    })),
    target_confluence: {
      above: mapTargets(frame5m.target_confluence?.above),
      below: mapTargets(frame5m.target_confluence?.below),
    },
  };
}
