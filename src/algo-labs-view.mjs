// GET /api/algo-labs (PR-AL1, #903): read-only Nexus Technical › Algo Labs view
// (`cryptophys.algo-labs-view.v1`). Reads closed feed bars from KV (5m, 15m, 1H, 4H) and
// Lens B state; zero writes, zero DDL, no broker/account fields, never read by Decision Engine or Omega.

import { buildMarketStructureFrame } from "./algo-structure-frame.mjs";
import { algoLabsMode, evaluateAlgoLabs5m, algoLabsReading } from "./algo-labs-engine.mjs";
import { detectH4ReclaimContext, leiContextReading, readLiquidityState } from "./liquidity-lens.mjs";
import { computeTrendSignals, trendSignalsReading } from "./trend-signals.mjs";

export const ALGO_LABS_VIEW_SCHEMA = "cryptophys.algo-labs-view.v1";
const SYMBOL = "OANDA:XAUUSD";
const DRAW_BARS = 220;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);

/**
 * Pure: extracts a strictly price-only live tick snapshot for the PushHub `algo-tick` topic.
 * Never includes account, balance, equity, position, login, or server fields.
 */
export function extractAlgoTick(state, { source = "feed", now = Date.now() } = {}) {
  const sym = state && typeof state === "object" ? state.symbol : null;
  const bid = sym?.bid;
  const ask = sym?.ask;
  if (!finite(bid) || !finite(ask) || bid <= 0 || ask <= 0 || ask < bid) return null;
  return {
    symbol: SYMBOL,
    bid: r2(bid),
    ask: r2(ask),
    mid: r2((bid + ask) / 2),
    spread: r2(ask - bid),
    at_ms: now,
    source: source === "bridge" ? "bridge" : "feed",
  };
}

function snapToChartTime(tSec, chartTimes) {
  if (!finite(tSec) || !chartTimes.length) return null;
  const first = chartTimes[0];
  const last = chartTimes[chartTimes.length - 1];
  if (tSec <= first) return first;
  if (tSec >= last) return last;
  let lo = 0;
  let hi = chartTimes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (chartTimes[mid] < tSec) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(chartTimes[lo - 1] - tSec) <= Math.abs(chartTimes[lo] - tSec)) {
    return chartTimes[lo - 1];
  }
  return chartTimes[lo];
}

function clipSegmentToChart(rawFromS, p0, rawToS, p1, chartTimes) {
  if (!finite(rawFromS) || !finite(rawToS) || !finite(p0) || !finite(p1) || !chartTimes.length) return null;
  const first = chartTimes[0];
  const last = chartTimes[chartTimes.length - 1];
  if (rawToS < first || rawFromS > last) return null;
  let f = rawFromS;
  let q0 = p0;
  if (f < first && rawToS > f) {
    const ratio = (first - f) / (rawToS - f);
    q0 = p0 + ratio * (p1 - p0);
    f = first;
  }
  const fromS = snapToChartTime(f, chartTimes);
  const toS = snapToChartTime(rawToS, chartTimes);
  if (fromS == null || toS == null || toS <= fromS) return null;
  return { from_s: fromS, to_s: toS, p0: r2(q0), p1: r2(p1) };
}

function buildHarmonicsDraw(frame5m, chartTimes) {
  const barOpenS = Array.isArray(frame5m?.bar_open_s) ? frame5m.bar_open_s : [];
  if (!chartTimes.length || !barOpenS.length) return [];
  const lastTime = chartTimes[chartTimes.length - 1];
  const liveStates = new Set(["REVERSAL_CONFIRMED", "D_IN_PRZ", "PRZ_PROJECTED"]);
  const live = (frame5m?.harmonics ?? []).filter((h) => h && liveStates.has(h.state)).slice(0, 3);
  const out = [];
  for (const h of live) {
    const pts = h.points ?? {};
    const pt = (idx, price) => {
      if (!Number.isInteger(idx) || !finite(price)) return null;
      const rawT = barOpenS[idx];
      if (!finite(rawT)) return null;
      return { raw_s: rawT, time: snapToChartTime(rawT, chartTimes), price: r2(price), in_view: rawT >= chartTimes[0] };
    };
    const X = pt(pts.x_idx, pts.X);
    const A = pt(pts.a_idx, pts.A);
    const B = pt(pts.b_idx, pts.B);
    const C = pt(pts.c_idx, pts.C);
    const D = pt(pts.d_idx, pts.D);
    if (!X || !A || !B || !C) continue;
    const legs = [];
    const addLeg = (name, p0, p1, projected = false) => {
      if (!p0 || !p1) return;
      const seg = clipSegmentToChart(p0.raw_s, p0.price, p1.raw_s, p1.price, chartTimes);
      if (seg) legs.push({ leg: name, projected, ...seg });
    };
    addLeg("XA", X, A);
    addLeg("AB", A, B);
    addLeg("BC", B, C);
    const przMid = finite(h.prz?.prz_mid) ? r2(h.prz.prz_mid) : null;
    if (D) {
      addLeg("CD", C, D);
    } else if (przMid != null) {
      addLeg("CD", C, { raw_s: lastTime, price: przMid }, true);
    }
    const diagonals = [];
    const addDiag = (name, p0, p1, ratio) => {
      if (!p0 || !p1) return;
      const seg = clipSegmentToChart(p0.raw_s, p0.price, p1.raw_s, p1.price, chartTimes);
      if (seg) diagonals.push({ name, ratio: finite(ratio) ? Math.round(ratio * 1000) / 1000 : null, ...seg });
    };
    addDiag("XB", X, B, h.ratios?.ab_xa);
    if (finite(h.ratios?.xc_xa)) addDiag("XC", X, C, h.ratios.xc_xa);
    else addDiag("AC", A, C, h.ratios?.bc_ab);

    const przLow = finite(h.prz?.prz_low) ? r2(h.prz.prz_low) : null;
    const przHigh = finite(h.prz?.prz_high) ? r2(h.prz.prz_high) : null;
    const przFromS = snapToChartTime(C.raw_s, chartTimes);
    const przToS = D ? snapToChartTime(Math.min(lastTime, D.raw_s + 12 * 300), chartTimes) : lastTime;
    const tFromS = D ? snapToChartTime(D.raw_s, chartTimes) : snapToChartTime(C.raw_s, chartTimes);
    const tToS = D ? snapToChartTime(Math.min(lastTime, D.raw_s + 18 * 300), chartTimes) : lastTime;
    const targets = h.targets ?? null;

    out.push({
      pattern: h.pattern ?? "harmonic",
      name: h.name ?? h.pattern ?? "Harmonic",
      state: h.state,
      forming: h.state === "PRZ_PROJECTED",
      direction: h.direction === 1 ? 1 : -1,
      geometry_score: finite(h.geometry_score) ? h.geometry_score : null,
      legs,
      diagonals,
      pivots: {
        X: X.in_view ? { time: X.time, price: X.price } : null,
        A: A.in_view ? { time: A.time, price: A.price } : null,
        B: B.in_view ? { time: B.time, price: B.price } : null,
        C: C.in_view ? { time: C.time, price: C.price } : null,
        D: D && D.in_view ? { time: D.time, price: D.price } : null,
      },
      prz:
        przLow != null && przHigh != null && przFromS != null && przToS != null
          ? { low: przLow, high: przHigh, mid: przMid, from_s: przFromS, to_s: przToS }
          : null,
      t1: finite(targets?.t1) ? r2(targets.t1) : null,
      t2: finite(targets?.t2) ? r2(targets.t2) : null,
      t_from_s: tFromS,
      t_to_s: tToS,
      invalidation: finite(h.invalidation?.level) ? r2(h.invalidation.level) : null,
    });
  }
  return out;
}

function buildChartPatternsDraw(frame5m, chartTimes) {
  const barOpenS = Array.isArray(frame5m?.bar_open_s) ? frame5m.bar_open_s : [];
  if (!chartTimes.length) return [];
  const lastTime = chartTimes[chartTimes.length - 1];
  const active = (frame5m?.chart_patterns ?? []).filter((p) => p && (p.status === "forming" || p.status === "confirmed")).slice(0, 3);
  const out = [];
  for (const p of active) {
    const rawFrom = Number.isInteger(p.start_bar) && finite(barOpenS[p.start_bar])
      ? barOpenS[p.start_bar]
      : typeof p.line_from === "string" && Number.isFinite(Date.parse(p.line_from))
        ? Math.floor(Date.parse(p.line_from) / 1000) - 300
        : null;
    const rawTo = Number.isInteger(p.end_bar) && finite(barOpenS[p.end_bar])
      ? barOpenS[p.end_bar]
      : typeof p.line_to === "string" && Number.isFinite(Date.parse(p.line_to))
        ? Math.floor(Date.parse(p.line_to) / 1000) - 300
        : lastTime;
    const u0 = finite(p.upper_from) ? p.upper_from : p.upper;
    const l0 = finite(p.lower_from) ? p.lower_from : p.lower;
    const upperSeg = finite(u0) && finite(p.upper) ? clipSegmentToChart(rawFrom, u0, rawTo, p.upper, chartTimes) : null;
    const lowerSeg = finite(l0) && finite(p.lower) ? clipSegmentToChart(rawFrom, l0, rawTo, p.lower, chartTimes) : null;
    if (!upperSeg && !lowerSeg) continue;
    const anchorFrom = snapToChartTime(Math.max(chartTimes[0], (upperSeg?.to_s ?? lowerSeg?.to_s ?? lastTime) - 10 * 300), chartTimes);
    out.push({
      id: p.id,
      name: p.name ?? p.id,
      status: p.status,
      direction: p.direction ?? 0,
      upper_line: upperSeg,
      lower_line: lowerSeg,
      target: finite(p.target) ? r2(p.target) : null,
      target_up: finite(p.target_up) ? r2(p.target_up) : null,
      target_down: finite(p.target_down) ? r2(p.target_down) : null,
      target_from_s: anchorFrom,
      target_to_s: lastTime,
    });
  }
  return out;
}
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
  const chartTimes = chartBars.map((b) => b.time);
  const lastCloseS = chartBars.length ? chartBars[chartBars.length - 1].close_s : null;

  const obZones = (frame5m.ob_volume_zones ?? []).map((z) => {
    const rawOriginS = finite(z.origin_open_ms) ? Math.floor(z.origin_open_ms / 1000) : null;
    return {
      kind: z.kind,
      state: z.state,
      side: z.side,
      tier: z.tier,
      low: r2(z.low),
      high: r2(z.high),
      mid: r2(z.mid),
      origin_time_s: rawOriginS != null ? snapToChartTime(rawOriginS, chartTimes) : null,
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
    };
  });

  const harmonicsDraw = buildHarmonicsDraw(frame5m, chartTimes);
  const chartPatternsDraw = buildChartPatternsDraw(frame5m, chartTimes);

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
    harmonics_draw: harmonicsDraw,
    chart_patterns_draw: chartPatternsDraw,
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
