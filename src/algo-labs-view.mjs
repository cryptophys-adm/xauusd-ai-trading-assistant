// GET /api/algo-labs (PR-AL1, #903): read-only Nexus Technical › Algo Labs view
// (`cryptophys.algo-labs-view.v1`). Reads closed feed bars from KV (5m, 15m, 1H, 4H) and
// Lens B state; zero writes, zero DDL, no broker/account fields, never read by Decision Engine or Omega.

import { runAlPmShadow, readAlPmShadowSummary } from "./al-pm-shadow.mjs";
import { runAlPmPaperArm } from "./al-pm-paper-arm.mjs";
import { runAlPmLedgerArm } from "./al-pm-ledger-arm.mjs";
import { runZoneLadder, readZoneLadderSummary, zoneLadderMode, exhaustionDir } from "./al-zone-ladder.mjs";
import { ALGO_FRAME_MAX_BARS, ALGO_FRAME_5M_MAX_BARS, ALGO_FRAME_5M_SMC, buildMarketStructureFrame } from "./algo-structure-frame.mjs";
import { algoLabsModeState, evaluateAlgoLabs5m, algoLabsReading } from "./algo-labs-engine.mjs";
import { detectH4ReclaimContext, leiContextReading, leiContextMode, readLiquidityState, LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "./liquidity-lens.mjs";
import { readOmegaGates, readControl, killPauseOf } from "./ea-signal.mjs";
import { computeTrendSignals, trendSignalsReading, trendSignalsMode } from "./trend-signals.mjs";
import { analyzeAmd } from "./amd-analyzer.mjs";
import { openingRanges, rangeBreakout, sessionRangeReading, h1AtrOf15 } from "./opening-range.mjs";
import { dsEvidence } from "./zone-types.mjs";
import { readAlgoLabsPaperSummary, algoLabsPaperStep, stepActivePaperOnTick, algoPaperEntryBlock, algoSelfDefenseBlock, rFormOf } from "./algo-labs-paper.mjs";
import { alIntegrationEffectiveOf } from "./al-integration.mjs";
import { alGuardMode, writeAlGuardSnapshot } from "./al-guard.mjs";
import { alGuardSnapshotFrom } from "./al-guard-snapshot.mjs";
import { writeAlLevelsSnapshot } from "./al-levels.mjs";
import { alLevelsSnapshotWanted, klsWantsSnapshot } from "./kls-algo-labs.mjs";
import { alLevelsSnapshotFrom } from "./al-levels-snapshot.mjs";
import { alWitnessMode, writeAlWitnessSnapshot } from "./al-witness.mjs";
import { alWitnessSnapshotFrom } from "./al-witness-snapshot.mjs";
import { runAlPublicSnapshot } from "./al-public-snapshot.mjs";
import { alFilterMode, writeAlFilterSnapshot } from "./al-filter.mjs";
import { alFilterSnapshotFrom, algoEntryContextFrom } from "./al-filter-snapshot.mjs";
import { cachedCalendar } from "./econ-calendar.mjs";
import { algoNoiseReading } from "./algo-labs-noise.mjs";

export const ALGO_LABS_VIEW_SCHEMA = "cryptophys.algo-labs-view.v1";
const SYMBOL = "OANDA:XAUUSD";
const DRAW_BARS = 220;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);

/** F7: a live tick is used for the spread guard only while it is this fresh. */
export const ALGO_TICK_FRESH_MS = 60_000;

/**
 * Pure (F7, #932): lens B's health for the Algo Labs gate, read from the fields its producer writes
 * (src/lens-steps.mjs stores { at_ms, facts } at KV liquidity:state:v1; src/liquidity-lens.mjs liquidityFacts sets
 * facts.spread_spike, facts.thin, facts.excluded "rollover_quarantine" and facts.sweep { side, age_min, reclaimed }).
 * The gate read top-level spread_spike / thin_market / rollover and liqState.sweep, keys the state never has, so it
 * never blocked and never boosted. A missing, stale or unavailable state is "unmeasured": no block (Omega trades without
 * the lens then too), and the reason says so.
 */
export function lensBHealthOf(liqState, { now = Date.now() } = {}) {
  const facts = liqState?.facts;
  const fresh = finite(liqState?.at_ms) && now - liqState.at_ms <= LIQUIDITY_STATE_FRESH_MS && facts?.available === true;
  if (!fresh) {
    return { measured: false, spread_spike: false, thin_market: false, rollover: false, reclaimed_sweep: false, sweep_dir: 0, reason: !liqState ? "lens_b_no_state" : facts?.available !== true ? "lens_b_unavailable" : "lens_b_stale" };
  }
  const sw = facts.sweep;
  const ageMin = finite(sw?.age_min) ? sw.age_min + Math.round((now - liqState.at_ms) / 60_000) : null;
  const sweepFresh = sw?.reclaimed === true && ageMin != null && ageMin <= SWEEP_WITH_MAX_AGE_MIN;
  const out = {
    measured: true,
    spread_spike: facts.spread_spike === true,
    thin_market: facts.thin === true,
    rollover: facts.excluded === "rollover_quarantine",
    reclaimed_sweep: sweepFresh,
    sweep_dir: !sweepFresh ? 0 : sw.side === "sell_side" ? 1 : sw.side === "buy_side" ? -1 : 0,
  };
  out.reason = out.spread_spike ? "lens_b_spread_spike" : out.thin_market ? "lens_b_thin" : out.rollover ? "lens_b_rollover" : "lens_b_healthy";
  return out;
}

/**
 * Pure (F7): the live spread for the EA guard's spread-to-stop ratio, in the feed's price units (ask − bid; a broker
 * basis offset cancels), from a tick no older than ALGO_TICK_FRESH_MS; null when none (the guard then cannot measure).
 * The lens state carries only a ratio to the hour's median, never a spread in price, so it cannot stand in.
 */
export function liveSpreadOf(liveTick, { now = Date.now() } = {}) {
  if (!liveTick || !finite(liveTick.bid) || !finite(liveTick.ask) || liveTick.ask < liveTick.bid) return null;
  if (!finite(liveTick.at_ms) || Math.abs(now - liveTick.at_ms) > ALGO_TICK_FRESH_MS) return null;
  return r2(liveTick.ask - liveTick.bid);
}

/**
 * F6 (#932): runs Trend Signals (5m) and the LEI H4 context only when their switch is not "off". Returns
 * { trend_signals: { mode, fed, raw, reading }, lei_context: { mode, fed, raw, reading } }; raw and reading are null
 * when off. `fed` says whether Algo Labs uses it: trend signals only at "on", LEI never (it has no "on").
 */
export function algoContextRecord(env, { raw5m = [], raw4h = [], now = Date.now() } = {}) {
  const tsMode = trendSignalsMode(env);
  const leiMode = leiContextMode(env);
  const tsRaw = tsMode === "off" ? null : computeTrendSignals(raw5m.slice(-300), { timeframe: "5m", nowMs: now });
  const leiRaw = leiMode === "off" ? null : detectH4ReclaimContext(raw4h.slice(-120), { nowMs: now });
  return {
    trend_signals: { mode: tsMode, fed: tsMode === "on", raw: tsRaw, reading: tsRaw ? trendSignalsReading(tsRaw) : null },
    lei_context: { mode: leiMode, fed: false, raw: leiRaw, reading: leiRaw ? leiContextReading(leiRaw, env) : null },
  };
}

/** Pure: the price-free part of algoContextRecord (no raw analysis), for the view and a paper trade's meta. */
export function contextRecordOf(rec) {
  const part = (x) => ({ mode: x?.mode ?? "off", fed: x?.fed === true, reading: x?.reading ?? null });
  return { trend_signals: part(rec?.trend_signals), lei_context: part(rec?.lei_context) };
}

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

/**
 * Closed 15m and 1H bars each HTF frame analyses. The MTF hierarchy (evaluateMtfHierarchy) reads the swing-tier
 * trend, whose pivots are confirmed only 50 bars later (the swing lookback) and need a BOS after that, so a
 * short window leaves swing_dir at 0 and every 5m setup passes as with_trend. On 180 days of XAUUSD (2026-06-11 to
 * 2026-12-08) the 1H swing trend was set on 38% of bars with 240 bars and on 100% with 500; the 15m one on 61% with
 * 300 and on 93% with 500. The KV series keeps 2000 x 15m and 1000 x 1H, so the full analysis window is available.
 */
export const ALGO_LABS_HTF_BARS = ALGO_FRAME_MAX_BARS;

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
    const status = v.hard_block ? "block" : v.caution ? "caution" : v.boost ? "boost" : v.pass ? "pass" : "caution";
    return { id, label, status, detail: v.reason ?? status };
  });
}

async function kvJson(kv, key) {
  try {
    return parse(await kv?.get?.(key));
  } catch {
    return null;
  }
}

const isoMs = (v) => {
  if (finite(v)) return v > 1e12 ? v : v * 1000;
  const t = Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : null;
};

function normClosedBars(rawBars, intervalMs, nowMs, limit = 160) {
  const out = [];
  for (const b of Array.isArray(rawBars) ? rawBars : []) {
    const open = b?.open ?? b?.o;
    const high = b?.high ?? b?.h;
    const low = b?.low ?? b?.l;
    const close = b?.close ?? b?.c;
    if (![open, high, low, close].every(finite) || close <= 0) continue;
    const closeMs = isoMs(b?.close_time) ?? (isoMs(b?.open_time) != null ? isoMs(b.open_time) + intervalMs : isoMs(b?.time) != null ? isoMs(b.time) + intervalMs : null);
    if (closeMs == null || closeMs > nowMs) continue;
    const openMs = isoMs(b?.open_time) ?? (closeMs - intervalMs);
    out.push({
      open,
      high,
      low,
      close,
      volume: finite(b?.volume ?? b?.v) ? (b.volume ?? b.v) : null,
      open_ms: openMs,
      close_ms: closeMs,
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(closeMs).toISOString(),
    });
  }
  out.sort((a, b) => a.close_ms - b.close_ms);
  return out.slice(-limit);
}

/** Pure: computes previous completed UTC trading day's high/low (PDH/PDL) from closed 1H bars. */
function computePrevDayLevels(bars1h, nowMs) {
  if (!bars1h.length) return { pdh: null, pdl: null };
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);
  const byDay = new Map();
  for (const b of bars1h) {
    const dayKey = new Date(b.open_ms).toISOString().slice(0, 10);
    if (dayKey >= todayKey) continue;
    const cur = byDay.get(dayKey);
    if (!cur) byDay.set(dayKey, { high: b.high, low: b.low, count: 1 });
    else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.count += 1;
    }
  }
  const days = [...byDay.keys()].sort();
  const prevKey = days.at(-1);
  if (!prevKey) return { pdh: null, pdl: null };
  const prev = byDay.get(prevKey);
  return prev.count >= 4 ? { pdh: r2(prev.high), pdl: r2(prev.low) } : { pdh: null, pdl: null };
}

function buildAmdDraw(amdAnalysis, bars15m, chartTimes) {
  if (!amdAnalysis || !chartTimes.length) {
    return { state: amdAnalysis?.state ?? "NONE", direction: 0, score: null, accumulation: null, sweep: null, mss: null, fvg: null };
  }
  const firstTime = chartTimes[0];
  const lastTime = chartTimes[chartTimes.length - 1];
  const barSec = (idx) => (Number.isInteger(idx) && idx >= 0 && idx < bars15m.length ? Math.floor(bars15m[idx].open_ms / 1000) : null);
  const acc = amdAnalysis.accumulation ?? null;
  const manip = amdAnalysis.manipulation ?? null;
  const dist = amdAnalysis.distribution ?? null;

  let accDraw = null;
  if (acc && finite(acc.acc_high) && finite(acc.acc_low)) {
    const rawStart = barSec(acc.start_idx);
    const rawEnd = barSec(acc.end_idx);
    if (rawStart != null && rawEnd != null && rawEnd >= firstTime) {
      const fromS = snapToChartTime(rawStart, chartTimes);
      const toS = snapToChartTime(rawEnd, chartTimes);
      const untilS = snapToChartTime(Math.min(lastTime, rawEnd + 36 * 300), chartTimes);
      if (fromS != null && toS != null && toS >= fromS) {
        accDraw = {
          from_s: fromS,
          to_s: toS,
          until_s: Math.max(toS, untilS ?? toS),
          high: r2(acc.acc_high),
          low: r2(acc.acc_low),
          mid: finite(acc.acc_mid) ? r2(acc.acc_mid) : r2((acc.acc_high + acc.acc_low) / 2),
        };
      }
    }
  }

  let sweepDraw = null;
  if (manip && finite(manip.extreme_price)) {
    const rawSweep = barSec(manip.sweep_idx);
    if (rawSweep != null && rawSweep >= firstTime) {
      const tS = snapToChartTime(rawSweep, chartTimes);
      if (tS != null) {
        sweepDraw = {
          time_s: tS,
          to_s: snapToChartTime(Math.min(lastTime, tS + 18 * 300), chartTimes) ?? lastTime,
          price: r2(manip.extreme_price),
        };
      }
    }
  }

  let mssDraw = null;
  if (dist && finite(dist.mss_level)) {
    const rawMss = barSec(dist.mss_idx);
    if (rawMss != null && rawMss >= firstTime) {
      const tS = snapToChartTime(rawMss, chartTimes);
      if (tS != null) {
        mssDraw = {
          time_s: tS,
          to_s: snapToChartTime(Math.min(lastTime, tS + 18 * 300), chartTimes) ?? lastTime,
          price: r2(dist.mss_level),
        };
      }
    }
  }

  let fvgDraw = null;
  if (dist?.fvg_box && finite(dist.fvg_box.low) && finite(dist.fvg_box.high)) {
    const rawFvg = barSec(dist.fvg_box.idx);
    if (rawFvg != null && rawFvg >= firstTime) {
      const fromS = snapToChartTime(rawFvg, chartTimes);
      const toS = snapToChartTime(Math.min(lastTime, rawFvg + 24 * 300), chartTimes);
      if (fromS != null && toS != null && toS > fromS) {
        fvgDraw = { from_s: fromS, to_s: toS, low: r2(dist.fvg_box.low), high: r2(dist.fvg_box.high) };
      }
    }
  }

  return {
    state: amdAnalysis.state ?? "NONE",
    direction: amdAnalysis.direction === 1 ? 1 : amdAnalysis.direction === -1 ? -1 : 0,
    score: finite(amdAnalysis.score) ? r2(amdAnalysis.score) : null,
    accumulation: accDraw,
    sweep: sweepDraw,
    mss: mssDraw,
    fvg: fvgDraw,
  };
}

function buildOrbDraw(bars15m, chartTimes, atrH1, nowMs) {
  if (!bars15m.length || !chartTimes.length) return { sessions: [], active_width_atr: null, active_session: null };
  const firstTime = chartTimes[0];
  const lastTime = chartTimes[chartTimes.length - 1];
  const rawRanges = openingRanges(bars15m, { now: nowMs });
  const sessions = [];
  let activeWidthAtr = null;
  let activeSession = null;

  for (const r of rawRanges) {
    if (!finite(r.open_ms) || !finite(r.range_end_ms)) continue;
    let high = r.high;
    let low = r.low;
    let mid = r.mid;
    let width = r.width;
    let status = r.status;
    // If a session's window ended earlier today but its 3 opening 15m bars are still on our 5m chart, compute its historical box cleanly.
    if (status === "window_over" && (high == null || low == null)) {
      const rBars = bars15m.filter((b) => b.open_ms >= r.open_ms && b.open_ms < r.range_end_ms);
      if (rBars.length === 3) {
        high = Math.max(...rBars.map((b) => b.high));
        low = Math.min(...rBars.map((b) => b.low));
        mid = (high + low) / 2;
        width = high - low;
      }
    }
    if (!finite(high) || !finite(low) || high <= low) continue;
    const widthAtr = finite(atrH1) && atrH1 > 0 ? r2(width / atrH1) : null;
    if (status === "ok" && widthAtr != null) {
      activeWidthAtr = widthAtr;
      activeSession = r.session;
    }
    const rawFromS = Math.floor(r.open_ms / 1000);
    const rawToS = Math.floor((r.range_end_ms - 300_000) / 1000);
    const rawUntilS = finite(r.end_ms) ? Math.min(lastTime, Math.floor((r.end_ms - 300_000) / 1000)) : lastTime;
    if (rawUntilS < firstTime) continue;
    const fromS = snapToChartTime(rawFromS, chartTimes);
    const toS = snapToChartTime(Math.max(rawFromS, rawToS), chartTimes);
    const untilS = snapToChartTime(Math.max(rawToS, rawUntilS), chartTimes);
    if (fromS == null || toS == null || untilS == null) continue;
    const brk = rangeBreakout({ ...r, status: "ok", high, low, mid, width }, bars15m, { atr: atrH1 });
    sessions.push({
      key: r.key,
      session: r.session,
      status,
      from_s: fromS,
      to_s: Math.max(fromS, toS),
      until_s: Math.max(toS, untilS),
      high: r2(high),
      low: r2(low),
      mid: r2(mid),
      width_atr: widthAtr,
      breakout: brk ? { way: brk.way, held: brk.held, invalidated: brk.invalidated, bar_s: snapToChartTime(Math.floor(brk.bar_ms / 1000), chartTimes) } : null,
    });
  }
  const reading = sessionRangeReading(bars15m, { atr: atrH1 });
  if (activeWidthAtr == null && finite(reading?.range?.width_atr)) {
    activeWidthAtr = reading.range.width_atr;
    activeSession = reading.session ?? activeSession;
  }
  return { sessions, active_width_atr: activeWidthAtr, active_session: activeSession };
}

async function computeAlgoLabsContext(env, { now = Date.now(), liveTick = null } = {}) {
  const modeState = algoLabsModeState(env);
  const mode = modeState.mode;
  const kv = env?.SIGNAL_CACHE;
  const [raw5m, raw15m, raw1h, raw4h, liqState, hud15, hud60, hud240] = await Promise.all([
    kvSeries(kv, "5m"),
    kvSeries(kv, "15m"),
    kvSeries(kv, "1h"),
    kvSeries(kv, "4h"),
    readLiquidityState(env),
    kvJson(kv, "hud:15:latest"),
    kvJson(kv, "hud:60:latest"),
    kvJson(kv, "hud:240:latest"),
  ]);

  const closed5m = normClosedBars(raw5m, 300_000, now, 300);
  const closed15m = normClosedBars(raw15m, 900_000, now, 160);
  const closed1h = normClosedBars(raw1h, 3_600_000, now, 120);

  const frame15m = buildMarketStructureFrame(raw15m.slice(-ALGO_LABS_HTF_BARS), { timeframe: "15m", nowMs: now, detectPatterns: false });
  const frame1h = buildMarketStructureFrame(raw1h.slice(-ALGO_LABS_HTF_BARS), { timeframe: "1H", nowMs: now, detectPatterns: false });
  const atrH1 = frame1h.available && finite(frame1h.atr) ? frame1h.atr : h1AtrOf15(closed15m);

  // 1. Streamlined S&D external boxes from live HUD snapshots (Prophet, GMI Aegis OB, Whale, GabFX)
  const ds = dsEvidence({
    snapshots: { "15": hud15, "60": hud60, "240": hud240 },
    bars15: closed15m,
    atrH1,
  });
  const externalSdBoxes = (ds.boxes ?? [])
    .filter((b) => finite(b?.bottom) && finite(b?.top) && b.top > b.bottom)
    .map((b) => ({
      source: `${b.source}@${b.tf}`,
      side: b.side,
      low: b.bottom,
      high: b.top,
    }));

  // 2. Streamlined L1 Liquidity external pools (PDH / PDL from previous completed UTC day)
  const { pdh, pdl } = computePrevDayLevels(closed1h, now);
  const lastPrice = closed5m.at(-1)?.close ?? closed15m.at(-1)?.close ?? null;
  const externalPools = [];
  const classicLevels = [];
  if (pdh != null) {
    externalPools.push({ kind: "PDH", price: pdh, low: pdh, high: pdh, touches: 1, status: lastPrice != null && lastPrice > pdh ? "broken" : "intact", broken: lastPrice != null && lastPrice > pdh });
    classicLevels.push({ label: "PDH", kind: "classic", price: pdh });
  }
  if (pdl != null) {
    externalPools.push({ kind: "PDL", price: pdl, low: pdl, high: pdl, touches: 1, status: lastPrice != null && lastPrice < pdl ? "broken" : "intact", broken: lastPrice != null && lastPrice < pdl });
    classicLevels.push({ label: "PDL", kind: "classic", price: pdl });
  }

  // The owner 2026-12-16: the 5m structure reads up to ALGO_FRAME_5M_MAX_BARS (1500) closed bars; both the input slice and
  // the frame's own cap (maxBars, default 500) take it. The 15m and 1H frames above stay at ALGO_LABS_HTF_BARS (500).
  // The owner 2026-12-16 ("8 aktif, 5 breaker"): the 5m frame keeps 8 active OBs and 5 breakers per side
  // (ALGO_FRAME_5M_SMC); the 15m and 1H frames keep SMC_TOOLKIT's 4 and 3.
  const frame5m = buildMarketStructureFrame(raw5m.slice(-ALGO_FRAME_5M_MAX_BARS), {
    timeframe: "5m",
    maxBars: ALGO_FRAME_5M_MAX_BARS,
    smcProfile: ALGO_FRAME_5M_SMC,
    nowMs: now,
    detectPatterns: true,
    externalSdBoxes,
    externalPools,
    classicLevels,
  });

  // F6 (#932, #901, #902): the switches gate the engines. "off" runs neither; "record" runs one and stores its reading
  // (the view, and the meta of a paper trade it opens) without feeding Algo Labs; only TREND_SIGNALS_MODE "on" feeds
  // the trend validator and the 0.01-lot TP1 momentum. LEI_CONTEXT_MODE has no "on" (LEI-D4), so LEI never feeds it.
  // Algo Labs runs without either: the validators treat a missing reading as neutral (no block, no boost).
  const contextRecord = algoContextRecord(env, { raw5m, raw4h, now });
  const leiH4 = {};
  const ts5mRaw = contextRecord.trend_signals.mode === "on" ? contextRecord.trend_signals.raw : null;
  const ts5m = ts5mRaw ? contextRecord.trend_signals.reading : null;
  // Record only (xauusd#903): the market's noise at this bar, stored on a paper trade the cron opens and shown by the
  // view. Nothing reads it to decide, gate or size (src/algo-labs-noise.mjs). One exception, behind AL_INTEGRATION witness
  // (src/al-witness.mjs): its 5m class lowers the Algo Labs witness card's shown confidence (never its weight or lean).
  const noise = algoNoiseReading({ closed5m, closed15m, closed1h, hud15, hud60, now });

  // 3. Real AMD Cycle on closed 15m bars (Power of 3)
  const htfBias = frame1h.available && frame1h.trend?.swing_dir === 1 ? "BULLISH" : frame1h.available && frame1h.trend?.swing_dir === -1 ? "BEARISH" : "NEUTRAL";
  const amdBars = closed15m.slice(-120);
  const amdAnalysis = closed15m.length >= 25
    ? analyzeAmd(amdBars, { atr15: frame15m.available ? frame15m.atr : null, atr1h: atrH1, htfBias })
    : { state: "INSUFFICIENT_DATA", direction: 0, score: null };

  const chartBars = toChartBars(raw5m, now);
  const chartTimes = chartBars.map((b) => b.time);

  // 4. Real ORB Sessions (London & New York) + AMD draw geometry snapped onto 5m chart bars
  const amdDraw = buildAmdDraw(amdAnalysis, closed15m.slice(-120), chartTimes);
  const orbDraw = buildOrbDraw(closed15m, chartTimes, atrH1, now);

  const lensB = lensBHealthOf(liqState, { now });

  const paperSummary = await readAlgoLabsPaperSummary(env, { now, currentPrice: frame5m.available ? frame5m.price : lastPrice });
  const liveSpread = liveSpreadOf(liveTick, { now });

  const amdValidatorCtx = {
    phase: amdAnalysis.state === "MANIPULATION" ? "MANIPULATION_ACTIVE" : amdAnalysis.state,
    reclaimed: amdAnalysis.state === "DISTRIBUTION",
    direction: amdAnalysis.direction ?? 0,
  };
  const orbValidatorCtx = {
    width_atr: orbDraw.active_width_atr,
    session: orbDraw.active_session,
  };

  const validatorsCtx = {
    lensB,
    leiH4,
    amd: amdValidatorCtx,
    orb: orbValidatorCtx,
    trendSignals: ts5mRaw,
    priceProjection: { calibrated: false, promote_ready: false },
  };
  const evalRes = evaluateAlgoLabs5m(
    {
      frame5m,
      frame15m: frame15m.available ? frame15m : null,
      frame1h: frame1h.available ? frame1h : null,
      nowMs: now,
      spread: liveSpread,
      riskState: paperSummary.risk_state,
      validators_ctx: validatorsCtx,
    },
    env,
  );

  return {
    mode,
    modeState,
    contextRecord,
    liveSpread,
    closed5m,
    closed15m,
    chartBars,
    chartTimes,
    frame5m,
    frame15m,
    frame1h,
    leiH4,
    ts5m,
    lensB,
    externalSdBoxes,
    pdh,
    pdl,
    amdDraw,
    orbDraw,
    paperSummary,
    evalRes,
    validatorsCtx,
    noise,
    // AL_INTEGRATION public's snapshot (src/al-public-snapshot.mjs) and the record-only zone ladder's ORB exit
    // (src/al-zone-ladder.mjs) read these from the same run, closed15m above included: no second build.
    closed1h,
    raw4h,
    atrH1,
    amdAnalysis,
    amdBars,
  };
}

/**
 * Isolated 5m cron/event hook for ALGO_LABS_MODE != "off": advances open/pending paper trades on closed 5m bars
 * (plus optional live tick) and logs newly triggered setups into `algo_labs_paper_trades`. Inert when mode is "off". Never throws.
 */
export async function runAlgoLabsPaperCron(env, { now = Date.now(), liveTick = null, send = null } = {}) {
  const modeState = algoLabsModeState(env);
  if (modeState.mode === "off") return { status: "off", has_active_trade: false };
  if (modeState.warning) console.warn("algo_labs_mode_refused", modeState.warning);
  try {
    const [ctx, omegaGates] = await Promise.all([computeAlgoLabsContext(env, { now, liveTick }), readOmegaGates(env, { now })]);
    // The feed's 1m series and the cached calendar (two KV reads), only for the filter's snapshot (AL_INTEGRATION filter
    // not off), a setup that may open a paper trade (its entry snapshot's ORB, exhaustion and session volume profile), or
    // the zone ladder's exhaustion row (zone_ladder not off and the 15m P/E/D in its band: the row's session VP stamp).
    const filterOn = alFilterMode(env) !== "off";
    const setup = ctx.evalRes?.action === "BUY" || ctx.evalRes?.action === "SELL";
    const exhVp = zoneLadderMode(env) !== "off" && exhaustionDir(ctx.frame15m?.available ? ctx.frame15m.dealing_range?.pd_pct : null) !== 0;
    let extra = null;
    if (filterOn || setup || exhVp) {
      try {
        const [raw1m, cal] = await Promise.all([kvSeries(env?.SIGNAL_CACHE, "1m"), cachedCalendar(env)]);
        extra = { bars1m: normClosedBars(raw1m, 60_000, now, 1500), events: Array.isArray(cal?.events) ? cal.events : [] };
      } catch { extra = null; }
    }
    const barCloseMs = ctx.closed5m.at(-1)?.close_ms ?? null;
    const step = await algoLabsPaperStep(env, {
      now,
      liveTick,
      send,
      omegaGates,
      evalBundle: {
        closed5m: ctx.closed5m,
        evalRes: ctx.evalRes,
        atr5m: ctx.frame5m.available ? ctx.frame5m.atr : null,
        trend5m: ctx.ts5m ?? null,
        contextRecord: ctx.contextRecord.trend_signals.mode !== "off" || ctx.contextRecord.lei_context.mode !== "off" ? contextRecordOf(ctx.contextRecord) : null,
        noise: ctx.noise,
        // Record only: the entry snapshot's ORB, exhaustion and session volume profile readings (price levels here; the
        // snapshot stores them against the entry in 1H ATR).
        entryContext: setup ? algoEntryContextFrom({ frame5m: ctx.frame5m, frame15m: ctx.frame15m?.available ? ctx.frame15m : null, barCloseMs, closed15m: ctx.closed15m, bars1m: extra?.bars1m ?? [], events: extra?.events ?? [], pdh: ctx.pdh, pdl: ctx.pdl }) : null,
      },
    });
    // RFC #943 stage A (AL_INTEGRATION pm_shadow; off reads nothing): Algo Labs' management rules as a counterfactual
    // on Omega's open positions, from this run's context (scale-free inputs only); R-only rows, never a command.
    const shadow = await runAlPmShadow(env, { now, context: { veto_side: ctx.evalRes?.veto_side ?? null, trend5m: ctx.contextRecord.trend_signals.reading ?? null } });
    // Stage A widening, PR 3 (same gate; off reads nothing): the paper arm, Algo Labs' closed paper trades against a plain
    // baseline, R-only rows with source 'paper'; reads the paper ledger, the feed's 1m archive and the per-bar log only.
    const paperArm = await runAlPmPaperArm(env, { now });
    // Stage A widening, PR 4 (same gate): the ledger arm, the Decision Engine's closed signals against the same plain
    // baseline, source 'ledger'; a trade a live position also took is flagged overlaps_live and left out of its gate.
    const ledgerArm = await runAlPmLedgerArm(env, { now });
    // RFC #943 stage G (AL_INTEGRATION guard; off writes nothing): this run's veto_side and per-side hard blocks as a
    // price-free snapshot the decision reads at its 15m close (src/al-guard.mjs), so the decision builds no frame.
    if (alGuardMode(env) !== "off") await writeAlGuardSnapshot(env, alGuardSnapshotFrom({ evalRes: ctx.evalRes, frame5m: ctx.frame5m, frame15m: ctx.frame15m?.available ? ctx.frame15m : null, frame1h: ctx.frame1h?.available ? ctx.frame1h : null, validatorsCtx: ctx.validatorsCtx, barCloseMs: ctx.closed5m.at(-1)?.close_ms ?? null, now }));
    // RFC #943 AL_INTEGRATION levels (off writes nothing): this run's zones, structure levels and PDH/PDL as a bar-close
    // snapshot the strategy inputs read at the 15m close (src/al-levels.mjs), so the decision builds no Algo Labs frame.
    // KEY_LEVEL_SET record / algo_labs (owner 2026-12-12) want it too: its TP1 reads the snapshot's targets and zones.
    if (alLevelsSnapshotWanted(env)) await writeAlLevelsSnapshot(env, alLevelsSnapshotFrom({ frame5m: ctx.frame5m, frame15m: ctx.frame15m, frame1h: ctx.frame1h, pdh: ctx.pdh, pdl: ctx.pdl, barCloseMs: ctx.closed5m.at(-1)?.close_ms ?? null, now }), { klsWants: klsWantsSnapshot(env) });
    // RFC #943 stage C (AL_INTEGRATION witness; off writes nothing): this run's evaluation as a price-free snapshot the
    // decision reduces to its Algo Labs witness card at its 15m close (src/al-witness.mjs), so the decision builds no frame.
    if (alWitnessMode(env) !== "off") await writeAlWitnessSnapshot(env, alWitnessSnapshotFrom({ evalRes: ctx.evalRes, frame5m: ctx.frame5m, frame15m: ctx.frame15m, frame1h: ctx.frame1h, noise: ctx.noise, barCloseMs: ctx.closed5m.at(-1)?.close_ms ?? null, now }));
    // AL_INTEGRATION filter (off reads and writes nothing): the owner's checklist readings at this bar close (MTF per
    // side, zones, targets, patterns, ORB, P/E/D, PDH/PDL, the session volume profile from the feed's 1m series in KV),
    // price-free, for the decision to read at its 15m close (src/al-filter.mjs).
    if (filterOn) {
      try {
        await writeAlFilterSnapshot(env, alFilterSnapshotFrom({ evalRes: ctx.evalRes, frame5m: ctx.frame5m, frame15m: ctx.frame15m?.available ? ctx.frame15m : null, frame1h: ctx.frame1h?.available ? ctx.frame1h : null, validatorsCtx: ctx.validatorsCtx, barCloseMs, closed15m: ctx.closed15m, bars1m: extra?.bars1m ?? [], events: extra?.events ?? [], pdh: ctx.pdh, pdl: ctx.pdl, now }));
      } catch { /* the paper step stands */ }
    }
    // AL_INTEGRATION zone_ladder (record only; off reads, computes and writes nothing): the ladder counterfactual beside
    // the paper trade, from this run's frame and bars, R only in its own table; the paper trade's row is never touched.
    let ladderVp = null;
    if (exhVp) {
      try {
        const ec = algoEntryContextFrom({ frame5m: ctx.frame5m, frame15m: ctx.frame15m?.available ? ctx.frame15m : null, barCloseMs, closed15m: ctx.closed15m, bars1m: extra?.bars1m ?? [], events: extra?.events ?? [], pdh: ctx.pdh, pdl: ctx.pdl });
        ladderVp = { profile: extra ? (ec?.vp ?? { why: "vp_no_session" }) : { why: "vp_not_read" }, unit: ec?.unit ?? null };
      } catch { ladderVp = null; }
    }
    const ladder = await runZoneLadder(env, { now, step, ctx, vp: ladderVp });
    // AL_INTEGRATION public (owner 2026-12-11; off builds and writes nothing): this run's context as the education
    // snapshot PublicProjection.analysis() reads (src/al-public.mjs); never read by a decision, the paper step or Omega.
    const pub = await runAlPublicSnapshot(env, { now, ctx });
    return { ...step, ...(modeState.warning ? { mode_warning: modeState.warning } : {}), ...(shadow.status !== "off" && shadow.status !== "idle" ? { pm_shadow: shadow } : {}), ...(paperArm.status !== "off" && paperArm.status !== "idle" ? { pm_paper_arm: paperArm } : {}), ...(ledgerArm.status !== "off" && ledgerArm.status !== "idle" ? { pm_ledger_arm: ledgerArm } : {}), ...(pub.status !== "off" ? { public_snapshot: pub } : {}), ...(ladder.status !== "off" && ladder.status !== "idle" ? { zone_ladder: ladder } : {}) };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Lightweight live-tick check between 5m bar closes: updates active paper trades on live Bid/Ask
 * and sends real-time Telegram alerts immediately with zero heavy SMC/pattern computation.
 */
export async function runAlgoLabsTickCheck(env, { now = Date.now(), liveTick = null, send = null } = {}) {
  if (algoLabsModeState(env).mode === "off") return { status: "off", has_active_trade: false };
  // F7: the kill switch withdraws pending paper limits between bar closes too (one KV read; no blackout lookup here,
  // as the tick path opens nothing).
  const omegaGates = { ...killPauseOf(env, await readControl(env)), blackout: false, blackout_reason: null };
  return stepActivePaperOnTick(env, { now, liveTick, send, omegaGates });
}

/**
 * Pure (Algo Labs redesign): a zone's distance from `price` in ATR: 0 when the price is inside it, above 0 when the zone
 * is above the price (to its low), below 0 when it is below (to its high). Null without a price, an ATR or a zone.
 */
export function zoneDistAtr(zone, price, atr) {
  const lo = Number(zone?.low);
  const hi = Number(zone?.high);
  if (!finite(price) || !finite(atr) || !(atr > 0) || !finite(lo) || !finite(hi)) return null;
  const low = Math.min(lo, hi);
  const high = Math.max(lo, hi);
  if (price >= low && price <= high) return 0;
  return r2(((price < low ? low : high) - price) / atr);
}

/** Pure (Algo Labs redesign): a plan's levels in R and ATR against `ref`, with the reference's age; null without a plan. */
export function planRForm(plan, { ref = null, atr = null, refAgeS = null } = {}) {
  if (!plan) return null;
  const entry = Number(plan.entry);
  const stop = Number(plan.stop);
  const dir = entry > stop ? 1 : entry < stop ? -1 : 0;
  const f = rFormOf({ dir, entry, stop, tp1: plan.tp1, tp2: plan.tp2, atr, ref });
  return f ? { ...f, ref_age_s: refAgeS } : null;
}

/** The paper summary with the reference age on the open trade's r_form (a copy; the summary itself is not changed). */
function withRefAge(summary, refAgeS) {
  const at = summary?.active_trade;
  if (!at?.r_form) return summary;
  return { ...summary, active_trade: { ...at, r_form: { ...at.r_form, ref_age_s: refAgeS } } };
}

/**
 * Pure/read-only view composer for Technical › Algo Labs (`GET /api/algo-labs`).
 */
export async function readAlgoLabsView(env, { now = Date.now() } = {}) {
  const omegaGatesP = readOmegaGates(env, { now });
  const {
    mode,
    modeState,
    chartBars,
    chartTimes,
    frame5m,
    frame15m,
    frame1h,
    contextRecord,
    lensB,
    externalSdBoxes,
    pdh,
    pdl,
    amdDraw,
    orbDraw,
    paperSummary,
    evalRes,
    noise,
  } = await computeAlgoLabsContext(env, { now });
  const ctxRec = contextRecordOf(contextRecord);

  const lastCloseS = chartBars.length ? chartBars[chartBars.length - 1].close_s : null;
  const reading = algoLabsReading(evalRes);
  const omegaGates = await omegaGatesP;
  const wouldOpen = Boolean(evalRes && (evalRes.action === "BUY" || evalRes.action === "SELL") && evalRes.plan);
  const entryBlock =
    algoPaperEntryBlock({ omegaGates, evalRes }) ??
    (wouldOpen
      ? algoSelfDefenseBlock(paperSummary.self_defense, { cell: evalRes.candidate_pattern ?? "unknown", session: evalRes.plan.session ?? evalRes.ea_guard?.session?.label ?? null })
      : null);

  // Algo Labs redesign (additive): the reference price and ATR the R/ATR forms below are measured against, and how old
  // the reference is. The view has no live tick; the page takes live tick age from the `algo-tick` push (at_ms).
  const refPrice = frame5m.available && finite(frame5m.price) ? frame5m.price : null;
  const refAtr = frame5m.available && finite(frame5m.atr) && frame5m.atr > 0 ? frame5m.atr : null;
  const refAgeS = finite(lastCloseS) ? Math.max(0, Math.round(now / 1000 - lastCloseS)) : null;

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
      // origin_time_s is snapped to the drawn chart (an origin before the window pins to its left edge); origin_raw_s keeps
      // the OB's real origin bar open (s) and origin_in_view says whether it is inside the drawn bars (display only).
      origin_time_s: rawOriginS != null ? snapToChartTime(rawOriginS, chartTimes) : null,
      origin_raw_s: rawOriginS,
      origin_in_view: rawOriginS != null && chartTimes.length ? rawOriginS >= chartTimes[0] : null,
      mitigation_pct: z.mitigation_pct,
      formation_buy_pct: z.formation_buy_pct,
      retest_buy_pct: z.retest_buy_pct,
      retest_touches: z.retest_touches,
      retest_bars_ago: z.retest_bars_ago,
      rel_vol_ratio: z.rel_vol_ratio,
      formation_source: z.formation_source,
      sd_confirmed: Boolean(z.sd_confirmed),
      sd_sources: Array.isArray(z.sd_sources) ? z.sd_sources.slice(0, 4) : [],
      volume_pattern: z.volume_pattern,
      pattern_dir: z.pattern_dir,
      veto_dir: z.veto_dir,
      dist_atr: zoneDistAtr(z, refPrice, refAtr),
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
    // F7 (#932): paper only; a refused "demo"/"live" setting is named here and runs as paper.
    paper_only: true,
    mode_warning: modeState.warning,
    // F7: Omega's kill, pause and blackout as Algo Labs reads them, and why no new paper trade may open now (null: it may).
    entry_gate: {
      omega: { kill: omegaGates.kill, kill_source: omegaGates.kill_source || null, paused: omegaGates.paused, blackout: omegaGates.blackout, blackout_reason: omegaGates.blackout_reason ?? null },
      block: entryBlock,
    },
    phase0_verdict: "hold",
    // Algo Labs cockpit: AL_INTEGRATION per surface, requested beside effective ("on" without a built on-path is "record").
    al_integration: alIntegrationEffectiveOf(env),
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
      // F6: { mode, fed, reading }; reading null when the switch is "off" (the engine did not run).
      lei_h4: ctxRec.lei_context,
      trend_5m: ctxRec.trend_signals,
    },
    // Record only: the noise reading a paper trade opened on this bar would store (src/algo-labs-noise.mjs).
    noise,
    evaluation: {
      reading,
      veto_side: evalRes.veto_side ?? null,
      ea_guard: evalRes.ea_guard ?? null,
      plan: evalRes.plan
        ? {
            order_type: evalRes.plan.order_type,
            ttl_bars_5m: evalRes.plan.ttl_bars_5m,
            entry: r2(evalRes.plan.entry),
            stop: r2(evalRes.plan.stop),
            tp1: r2(evalRes.plan.tp1),
            tp2: r2(evalRes.plan.tp2),
            risk_atr: evalRes.plan.risk_atr,
            risk_pct: evalRes.plan.risk_pct ?? 0.5,
            net_rrr: evalRes.plan.net_rrr,
            partial_tp1_pct: evalRes.plan.partial_tp1_pct ?? 50,
            be_trigger_r: evalRes.plan.be_trigger_r ?? 1.0,
            max_hold_bars_5m: evalRes.plan.max_hold_bars_5m ?? 36,
            session: evalRes.plan.session ?? evalRes.ea_guard?.session?.label ?? null,
            sl_liquidity_buffered: evalRes.plan.sl_liquidity_buffered,
            tp1_sources: evalRes.plan.tp1_sources,
            has_pattern_target_confluence: evalRes.plan.has_pattern_target_confluence,
            // Algo Labs redesign (additive): the plan in R and ATR against the reference price; no price inside.
            r_form: planRForm(evalRes.plan, { ref: refPrice, atr: refAtr, refAgeS }),
          }
        : null,
    },
    validators: formatValidators(evalRes.validators ?? {}),
    // AL_INTEGRATION zone_ladder (record only): the ladder counterfactual per variant and exit, R and shares only.
    paper: { ...withRefAge(paperSummary, refAgeS), zone_ladder: await readZoneLadderSummary(env, { now }) },
    // Algo Labs redesign (additive): what every r_form and dist_atr is measured against (no price).
    r_ref: { source: "last_closed_5m", age_s: refAgeS, atr_available: refAtr != null },
    // RFC #943 stage A: the Omega PM shadow's gate fields per rule family (R only; n, mean delta R, sign-test p).
    pm_shadow: await readAlPmShadowSummary(env, { now }),
    ob_matrix: obMatrix,
    ob_zones: obZones,
    sd_streamline: {
      external_boxes: externalSdBoxes.length,
      confirmed_ob_count: obZones.filter((z) => z.sd_confirmed).length,
      watch_only_count: (frame5m.watch_only_sd ?? []).length,
      watch_only_sd: (frame5m.watch_only_sd ?? []).slice(0, 6).map((w) => ({
        source: w.source,
        side: w.side,
        low: r2(w.low),
        high: r2(w.high),
      })),
    },
    liquidity_streamline: {
      l1_intact_count: (frame5m.liquidity_l1?.intact_pools ?? []).length,
      pdh,
      pdl,
      reclaim_sweeps_count: (frame5m.liquidity_l1?.reclaim_sweeps ?? []).length,
      lens_b_healthy: !(lensB.spread_spike || lensB.thin_market || lensB.rollover),
      lens_b_measured: lensB.measured === true,
      lens_b_reason: lensB.reason ?? null,
      lei_h4_bias: ctxRec.lei_context.reading?.active ? ctxRec.lei_context.reading.bias : ctxRec.lei_context.mode === "off" ? "off" : "idle",
    },
    amd_draw: amdDraw,
    orb_draw: orbDraw,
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
