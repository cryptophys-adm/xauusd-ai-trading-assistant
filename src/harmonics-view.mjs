// GET /api/harmonics (#710 PR-H3): read-only Nexus Intelligence view of geometric XABCD harmonic patterns
// (`cryptophys.harmonics-view.v1`). Strictly closed-bar feed data (`scale.prices: "feed"`), zero writes/DDL,
// zero broker/account fields, and zero changes to hashed local-engines.

import {
  BC_AB_IDEAL, HARMONIC_PROFILES, HARMONIC_VIEW_BARS, detectHarmonicPatterns, harmonicPatternsMode, harmonicReading,
  isDeadHarmonicState
} from "./harmonic-patterns.mjs";

export const HARMONICS_VIEW_SCHEMA = "cryptophys.harmonics-view.v1";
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

/**
 * Enriches a detected harmonic pattern with bar timestamps and profile metadata for IntelChart rendering. Every index is
 * the detector's own (`points.*_idx`, `confirmation_index`) on the same bars as `ohlcv`; none is guessed from a price:
 * a pattern without one (D not formed, no confirmation, an older detector) has a null index and time.
 */
export function enrichPatternPivots(p, ohlcv) {
  const pts = p?.points ?? {};
  const idxOf = (idx) => (Number.isInteger(idx) && idx >= 0 && ohlcv[idx] ? idx : null);
  const timeOf = (idx) => (idxOf(idx) !== null ? (ohlcv[idx].time ?? null) : null);
  const at = (idx, priceVal) => ({ idx: idxOf(idx), time: timeOf(idx), price: r2(priceVal) });
  const dVal = finite(pts.D) ? pts.D : null;
  const dIdx = dVal !== null ? idxOf(pts.d_idx) : null;
  const confirmIdx = p?.state === "REVERSAL_CONFIRMED" ? idxOf(p?.confirmation_index) : null;
  const profile = HARMONIC_PROFILES[p?.pattern] ?? null;

  return {
    ...p,
    // false for INVALIDATED and EXPIRED: the detector ranks those after every live pattern, and the page hides them by default.
    live: !isDeadHarmonicState(p?.state),
    pivots: {
      X: at(pts.x_idx, pts.X),
      A: at(pts.a_idx, pts.A),
      B: at(pts.b_idx, pts.B),
      C: at(pts.c_idx, pts.C),
      D: {
        idx: dIdx,
        time: timeOf(dIdx),
        price: r2(dVal),
        target_mid: r2(p?.prz?.prz_mid)
      }
    },
    // The bar that confirmed the reversal (REVERSAL_CONFIRMED only), where the page draws its confirmation marker.
    confirmation: { idx: confirmIdx, time: timeOf(confirmIdx) },
    // The detector's own rule (harmonicInvalidation): a close beyond `level` invalidates the pattern.
    invalidation: {
      d_beyond_x: Boolean(profile?.d_beyond_x),
      basis: p?.invalidation?.basis ?? null,
      atr_buffer: finite(p?.invalidation?.atr_buffer) ? p.invalidation.atr_buffer : null,
      level: r2(p?.invalidation?.level)
    },
    // The ratios the detector judges each profile on: XC/XA and CD/XC (with their ideals) for C beyond A (Cypher, Shark).
    profile_ideals: profile
      ? {
          ab_xa: profile.ab_xa,
          ab_ideal: profile.ab_ideal,
          bc_ab: profile.bc_ab,
          bc_ideal: profile.c_beyond_a ? null : BC_AB_IDEAL,
          cd_bc: profile.cd_bc ?? null,
          ad_xa: profile.ad_xa,
          ad_ideal: profile.ad_ideal,
          xc_xa: profile.xc_xa ?? null,
          xc_ideal: profile.xc_ideal ?? null,
          cd_xc: profile.cd_xc ?? null,
          cd_xc_ideal: profile.cd_xc_ideal ?? null,
          c_beyond_a: Boolean(profile.c_beyond_a),
          d_beyond_x: Boolean(profile.d_beyond_x)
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
