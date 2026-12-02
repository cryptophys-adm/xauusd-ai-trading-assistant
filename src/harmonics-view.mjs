// GET /api/harmonics (#710 PR-H3): read-only Nexus Intelligence view of geometric XABCD harmonic patterns
// (`cryptophys.harmonics-view.v1`). Strictly closed-bar feed data (`scale.prices: "feed"`), zero writes/DDL,
// zero broker/account fields, and zero changes to hashed local-engines.

import { detectHarmonicPatterns, harmonicReading, HARMONIC_PROFILES } from "./harmonic-patterns.mjs";

export const HARMONICS_VIEW_SCHEMA = "cryptophys.harmonics-view.v1";
export const HARMONIC_VIEW_BARS = 160;
const SYMBOL = "OANDA:XAUUSD";

export const HARMONICS_CHARTS = Object.freeze([
  Object.freeze({ tf: "15", label: "15m", interval: "15m", interval_s: 900 }),
  Object.freeze({ tf: "60", label: "1H", interval: "1h", interval_s: 3_600 }),
  Object.freeze({ tf: "240", label: "4H", interval: "4h", interval_s: 14_400 }),
  Object.freeze({ tf: "D", label: "daily", interval: "1D", interval_s: 86_400 })
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const parse = (s, d = null) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? d); } catch { return d; } };
const isoMs = (s) => { const t = Date.parse(String(s ?? "")); return Number.isFinite(t) ? t : null; };

async function kvJson(kv, key) {
  try { return parse(await kv?.get?.(key), null); } catch { return null; }
}

/** Pure switch: HARMONIC_PATTERNS_MODE = "off" (default) | "record" | "on". */
export function harmonicPatternsMode(env) {
  const m = String(env?.HARMONIC_PATTERNS_MODE ?? "off").trim().toLowerCase();
  return m === "record" || m === "on" ? m : "off";
}

/** Pure: closed bar normalized to /api/ohlcv format (`time` in unix seconds = open_time). */
export function ohlcvRow(c, intervalS) {
  const close = isoMs(c?.close_time), open = isoMs(c?.open_time);
  const t = open ?? (close !== null ? close - intervalS * 1000 : null);
  return {
    time: t === null ? null : Math.floor(t / 1000),
    open: finite(c?.open) ? r2(c.open) : null,
    high: finite(c?.high) ? r2(c.high) : null,
    low: finite(c?.low) ? r2(c.low) : null,
    close: finite(c?.close) ? r2(c.close) : null,
    volume: finite(c?.volume) ? c.volume : null
  };
}

function findDPivotIndex(ohlcv, cIdx, dPrice, direction) {
  if (!finite(dPrice) || !Array.isArray(ohlcv) || ohlcv.length === 0) return null;
  const start = Number.isInteger(cIdx) && cIdx >= 0 ? Math.min(cIdx + 1, ohlcv.length - 1) : 0;
  let bestIdx = ohlcv.length - 1;
  let bestDiff = Infinity;
  for (let i = start; i < ohlcv.length; i += 1) {
    const px = direction > 0 ? ohlcv[i]?.low : ohlcv[i]?.high;
    if (!finite(px)) continue;
    const diff = Math.abs(px - dPrice);
    if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
  }
  return bestIdx;
}

/** Enriches a detected harmonic pattern with bar timestamps and profile metadata for IntelChart rendering. */
export function enrichPatternPivots(p, ohlcv) {
  const pts = p?.points ?? {};
  const at = (idx, priceVal) => ({
    idx: Number.isInteger(idx) ? idx : null,
    time: Number.isInteger(idx) && ohlcv[idx] ? (ohlcv[idx].time ?? null) : null,
    price: r2(priceVal)
  });
  const dVal = finite(pts.D) ? pts.D : null;
  const dIdx = dVal !== null ? findDPivotIndex(ohlcv, pts.c_idx, dVal, p.direction) : null;
  const dTime = dIdx !== null && ohlcv[dIdx] ? (ohlcv[dIdx].time ?? null) : null;
  const profile = HARMONIC_PROFILES[p?.pattern] ?? null;

  return {
    ...p,
    pivots: {
      X: at(pts.x_idx, pts.X),
      A: at(pts.a_idx, pts.A),
      B: at(pts.b_idx, pts.B),
      C: at(pts.c_idx, pts.C),
      D: {
        idx: dIdx,
        time: dTime,
        price: r2(dVal),
        target_mid: r2(p?.prz?.prz_mid)
      }
    },
    invalidation: {
      d_beyond_x: Boolean(profile?.d_beyond_x),
      level: profile?.d_beyond_x ? null : r2(pts.X)
    },
    profile_ideals: profile
      ? {
          ab_xa: profile.ab_xa,
          ab_ideal: profile.ab_ideal,
          bc_ab: profile.bc_ab,
          cd_bc: profile.cd_bc ?? null,
          ad_xa: profile.ad_xa,
          ad_ideal: profile.ad_ideal,
          c_beyond_a: Boolean(profile.c_beyond_a)
        }
      : null
  };
}

/** Read-only Harmonics view payload (`cryptophys.harmonics-view.v1`). */
export async function readHarmonicsView(env, { now = Date.now() } = {}) {
  const mode = harmonicPatternsMode(env);
  const generatedAt = new Date(now).toISOString();
  if (mode === "off") {
    return {
      schema: HARMONICS_VIEW_SCHEMA,
      mode: "off",
      symbol: SYMBOL,
      scale: { prices: "feed" },
      generated_at: generatedAt,
      charts: {}
    };
  }

  const kv = env?.SIGNAL_CACHE;
  const charts = {};
  for (const c of HARMONICS_CHARTS) {
    const rec = await kvJson(kv, `market-data:v2:series:${SYMBOL}|${c.interval}`);
    const bars = (Array.isArray(rec?.candles) ? rec.candles : [])
      .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x.close_time) !== null && isoMs(x.close_time) <= now)
      .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
      .slice(-HARMONIC_VIEW_BARS);
    const ohlcv = bars.map((x) => ohlcvRow(x, c.interval_s));
    const det = detectHarmonicPatterns(bars, { timeframe: c.label });
    const patterns = (det.patterns ?? []).map((p) => enrichPatternPivots(p, ohlcv));
    charts[c.tf] = {
      label: c.label,
      interval_s: c.interval_s,
      ohlcv,
      patterns,
      reading: harmonicReading(det)
    };
  }

  return {
    schema: HARMONICS_VIEW_SCHEMA,
    mode,
    symbol: SYMBOL,
    scale: { prices: "feed" },
    generated_at: generatedAt,
    charts
  };
}
