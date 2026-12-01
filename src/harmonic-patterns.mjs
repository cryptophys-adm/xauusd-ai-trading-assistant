// Deterministic geometric XABCD harmonic pattern analyzer (`xauusd#710` Phase 1: Gartley & Bat).
// Reuses right-confirmed alternating zigzag pivots from src/chart-patterns.mjs; keeps Prophet's
// cycle-alignment HUD row untouched, makes zero LLM calls, and enforces price-free summaries.

import { zigzag } from "./chart-patterns.mjs";

export const HARMONIC_SCHEMA = "cryptophys.harmonic-ratios.v1";
export const HARMONIC_STATES = Object.freeze([
  "FORMING_XABC",
  "PRZ_PROJECTED",
  "D_IN_PRZ",
  "REVERSAL_CONFIRMED",
  "INVALIDATED",
  "EXPIRED"
]);

export const HARMONIC_PROFILES = Object.freeze({
  gartley: Object.freeze({
    id: "gartley",
    name: "Gartley",
    ab_xa: Object.freeze([0.568, 0.668]),
    ab_ideal: 0.618,
    bc_ab: Object.freeze([0.362, 0.906]),
    cd_bc: Object.freeze([1.130, 1.618]),
    ad_xa: Object.freeze([0.736, 0.836]),
    ad_ideal: 0.786,
    d_beyond_x: false
  }),
  bat: Object.freeze({
    id: "bat",
    name: "Bat",
    ab_xa: Object.freeze([0.352, 0.550]),
    ab_ideal: 0.441,
    bc_ab: Object.freeze([0.362, 0.906]),
    cd_bc: Object.freeze([1.618, 2.618]),
    ad_xa: Object.freeze([0.836, 0.936]),
    ad_ideal: 0.886,
    d_beyond_x: false
  })
});

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const hi = (b) => b?.high ?? b?.h;
const lo = (b) => b?.low ?? b?.l;
const op = (b) => b?.open ?? b?.o;
const cl = (b) => b?.close ?? b?.c;

function toZigzagBars(bars) {
  return bars.map((b) => ({ o: op(b), h: hi(b), l: lo(b), c: cl(b) }));
}

function computeAtr14(bars) {
  if (!Array.isArray(bars) || bars.length < 15) return null;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i += 1) {
    const prevC = cl(bars[i - 1]);
    sum += Math.max(hi(bars[i]) - lo(bars[i]), Math.abs(hi(bars[i]) - prevC), Math.abs(lo(bars[i]) - prevC));
  }
  return sum > 0 ? sum / 14 : null;
}

/**
 * Pure: computes three independent PRZ projections for D given confirmed points X, A, B, C and `dir` (+1 bullish, -1 bearish).
 */
export function computePrz(X, A, B, C, dir, profile, atr = null) {
  const xa = Math.abs(A - X);
  const ab = Math.abs(B - A);
  const bc = Math.abs(C - B);
  const dXaIdeal = A - dir * (profile.ad_ideal * xa);
  const dXaLow = Math.min(A - dir * (profile.ad_xa[0] * xa), A - dir * (profile.ad_xa[1] * xa));
  const dXaHigh = Math.max(A - dir * (profile.ad_xa[0] * xa), A - dir * (profile.ad_xa[1] * xa));
  const cdMid = 0.5 * (profile.cd_bc[0] + profile.cd_bc[1]);
  const dBc = C - dir * (cdMid * bc);
  const dAbcd = C - dir * ab;

  // The PRZ is the AD/XA band (the pattern's defining ratio), widened only by the BC and ABCD projections that land
  // within a tolerance of it (half the ATR, at least 5% of XA). A projection farther away is not confluence: the gap
  // between it and the band is never PRZ (the #723 review, P2: the min/max hull made the whole gap a zone, so a candle
  // in it could read D_IN_PRZ and REVERSAL_CONFIRMED). Such a PRZ is marked `disjoint_projections`.
  const tol = Math.max(isNum(atr) && atr > 0 ? 0.5 * atr : 0, 0.05 * xa);
  const near = (p) => p >= dXaLow - tol && p <= dXaHigh + tol;
  const confluent = [dBc, dAbcd].filter(near);
  const points = [dXaLow, dXaHigh, dXaIdeal, ...confluent];
  let przLow = Math.min(...points);
  let przHigh = Math.max(...points);
  if (!profile.d_beyond_x) {
    if (dir > 0) przLow = Math.max(przLow, X);
    else przHigh = Math.min(przHigh, X);
  }
  const przMid = (przLow + przHigh) / 2;
  const widthAtr = isNum(atr) && atr > 0 ? r4((przHigh - przLow) / atr) : null;
  const disjoint = confluent.length < 2 || (dir > 0 ? dBc < X || dAbcd < X : dBc > X || dAbcd > X) || (przLow > przHigh);

  return {
    prz_low: r4(Math.min(przLow, przHigh)),
    prz_high: r4(Math.max(przLow, przHigh)),
    prz_mid: r4(przMid),
    prz_width_atr: widthAtr,
    projections: { d_xa: r4(dXaIdeal), d_bc: r4(dBc), d_abcd: r4(dAbcd) },
    confluent_projections: confluent.length,
    disjoint_projections: disjoint
  };
}

function ratioFitScore(actual, [loB, hiB], ideal) {
  const halfSpan = Math.max(1e-6, (hiB - loB) / 2);
  return clamp01(1 - Math.abs(actual - ideal) / (halfSpan * 1.5));
}

/**
 * Pure deterministic closed-bar XABCD harmonic scanner (`gartley`, `bat`).
 * Uses right-confirmed `zigzag` pivots only (never provisional swings) to enforce zero lookahead.
 */
export function detectHarmonicPatterns(bars = [], { timeframe = "H1", atr = null, scales = [2, 3, 5], minBars = 40 } = {}) {
  if (!Array.isArray(bars) || bars.length < minBars) {
    return { schema: HARMONIC_SCHEMA, status: "insufficient_data", timeframe, patterns: [] };
  }
  const a = isNum(atr) && atr > 0 ? atr : computeAtr14(bars);
  if (!a) {
    return { schema: HARMONIC_SCHEMA, status: "insufficient_data", timeframe, patterns: [] };
  }

  const zzBars = toZigzagBars(bars);
  const candidates = [];
  const lastIdx = bars.length - 1;

  for (const k of scales) {
    // Discard trailing unconfirmed (`prov: true`) extremes to maintain causal confirmation `i + k <= lastIdx`.
    const confirmed = zigzag(zzBars, k).filter((q) => !q.prov && q.i + k <= lastIdx);
    if (confirmed.length < 4) continue;

    for (let idx = 3; idx < confirmed.length; idx += 1) {
      const X = confirmed[idx - 3];
      const A = confirmed[idx - 2];
      const B = confirmed[idx - 1];
      const C = confirmed[idx];

      // Pattern polarity: Bullish XABCD has X=L, A=H, B=L, C=H (D forms down in PRZ); Bearish is X=H, A=L, B=H, C=L.
      const dir = X.t === "L" && A.t === "H" && B.t === "L" && C.t === "H" ? 1 : X.t === "H" && A.t === "L" && B.t === "H" && C.t === "L" ? -1 : 0;
      if (!dir) continue;
      if (dir > 0 && !(A.p > X.p && B.p > X.p && B.p < A.p && C.p > B.p && C.p <= A.p)) continue;
      if (dir < 0 && !(A.p < X.p && B.p < X.p && B.p > A.p && C.p < B.p && C.p >= A.p)) continue;

      const xa = Math.abs(A.p - X.p);
      const ab = Math.abs(B.p - A.p);
      const bc = Math.abs(C.p - B.p);
      if (xa <= 0 || ab <= 0 || bc <= 0) continue;

      const abXa = ab / xa;
      const bcAb = bc / ab;

      for (const profile of Object.values(HARMONIC_PROFILES)) {
        if (abXa < profile.ab_xa[0] || abXa > profile.ab_xa[1]) continue;
        if (bcAb < profile.bc_ab[0] || bcAb > profile.bc_ab[1]) continue;

        const prz = computePrz(X.p, A.p, B.p, C.p, dir, profile, a);
        const cConfirmedIdx = C.i + k;
        const maxCdBars = k * 20;

        let state = "PRZ_PROJECTED";
        let inPrzIdx = -1;
        let reversalIdx = -1;
        let dExtreme = null;
        let invalidated = false;

        // Walk strictly post-C closed bars (`i > C.i`), gated on confirmation bar `cConfirmedIdx` for tradeable reversal
        for (let i = C.i + 1; i <= lastIdx; i += 1) {
          const b = bars[i];
          const closeP = cl(b);
          const openP = op(b);
          const highP = hi(b);
          const lowP = lo(b);

          // Invalidation: closed candle breaks X boundary on Gartley/Bat
          if (!profile.d_beyond_x && (dir > 0 ? closeP < X.p - 0.1 * a : closeP > X.p + 0.1 * a)) {
            state = "INVALIDATED";
            invalidated = true;
            break;
          }

          if (inPrzIdx === -1) {
            const touched = lowP <= prz.prz_high && highP >= prz.prz_low;
            if (touched) {
              inPrzIdx = i;
              dExtreme = dir > 0 ? lowP : highP;
              state = "D_IN_PRZ";
            }
          } else if (i > inPrzIdx && i >= cConfirmedIdx) {
            dExtreme = dir > 0 ? Math.min(dExtreme, lowP) : Math.max(dExtreme, highP);
            // Reversal confirmed only AFTER D_IN_PRZ on a subsequent directional closed candle reclaiming away from PRZ
            const bullishReclaim = dir > 0 && closeP > openP && closeP >= prz.prz_mid && closeP - lowP > 0.4 * Math.max(highP - lowP, 1e-6);
            const bearishReclaim = dir < 0 && closeP < openP && closeP <= prz.prz_mid && highP - closeP > 0.4 * Math.max(highP - lowP, 1e-6);
            if (bullishReclaim || bearishReclaim) {
              reversalIdx = i;
              state = "REVERSAL_CONFIRMED";
              break;
            }
          }
        }

        if (!invalidated && state === "PRZ_PROJECTED" && lastIdx - C.i > maxCdBars) {
          state = "EXPIRED";
        }

        const adActual = dExtreme != null ? Math.abs(A.p - dExtreme) / xa : profile.ad_ideal;
        const abFit = ratioFitScore(abXa, profile.ab_xa, profile.ab_ideal);
        const bcFit = ratioFitScore(bcAb, profile.bc_ab, 0.618);
        const adFit = ratioFitScore(adActual, profile.ad_xa, profile.ad_ideal);
        const geomScore = r4(clamp01(0.45 * abFit + 0.25 * bcFit + 0.30 * adFit - (prz.disjoint_projections ? 0.15 : 0)));
        const ratioError = Math.abs(abXa - profile.ab_ideal) + (dExtreme != null ? Math.abs(adActual - profile.ad_ideal) : 0);

        let revScore = 0;
        if (state === "REVERSAL_CONFIRMED" && reversalIdx >= 0) {
          const rb = bars[reversalIdx];
          const span = Math.max(hi(rb) - lo(rb), 1e-6);
          revScore = r4(clamp01(0.5 + 0.5 * (Math.abs(cl(rb) - op(rb)) / span)));
        } else if (state === "D_IN_PRZ") {
          revScore = 0.25;
        }

        const lastClose = cl(bars[lastIdx]);
        const distPrzAtr = r4(Math.abs(lastClose - prz.prz_mid) / a);

        candidates.push({
          pattern: profile.id,
          name: profile.name,
          direction: dir,
          direction_label: dir > 0 ? "BULLISH" : "BEARISH",
          scale_k: k,
          timeframe,
          state,
          confirmed_c_index: cConfirmedIdx,
          points: { x_idx: X.i, a_idx: A.i, b_idx: B.i, c_idx: C.i, X: X.p, A: A.p, B: B.p, C: C.p, D: dExtreme },
          ratios: { ab_xa: r4(abXa), bc_ab: r4(bcAb), ad_xa: r4(adActual) },
          prz,
          distance_to_prz_atr: distPrzAtr,
          geometry_score: geomScore,
          reversal_confirmation_score: revScore,
          _ratio_error: ratioError
        });
      }
    }
  }

  // Deterministic deduplication: unique (pattern, direction, X..C), preferring lowest ratio error then highest k.
  const dedupedMap = new Map();
  for (const p of candidates) {
    const key = `${p.pattern}:${p.direction}:${p.points.x_idx}:${p.points.a_idx}:${p.points.b_idx}:${p.points.c_idx}`;
    const prev = dedupedMap.get(key);
    if (!prev || p._ratio_error < prev._ratio_error || (p._ratio_error === prev._ratio_error && p.scale_k > prev.scale_k)) {
      dedupedMap.set(key, p);
    }
  }
  const patterns = [...dedupedMap.values()]
    .sort((x, y) => y.geometry_score - x.geometry_score || y.scale_k - x.scale_k)
    .map(({ _ratio_error, ...rest }) => rest);

  return { schema: HARMONIC_SCHEMA, status: "ok", timeframe, patterns };
}

/** Pure, strictly price-free summary safe for War Rooms, Aether cards, and Kernel reports. */
export function harmonicReading(result) {
  if (!result || result.status !== "ok") {
    return { schema: result?.schema ?? HARMONIC_SCHEMA, status: result?.status ?? "empty", patterns: [] };
  }
  return {
    schema: result.schema,
    status: result.status,
    timeframe: result.timeframe,
    patterns: (result.patterns || []).map((p) => ({
      pattern: p.pattern,
      name: p.name,
      direction: p.direction,
      direction_label: p.direction_label,
      scale_k: p.scale_k,
      state: p.state,
      ratios: p.ratios,
      prz_width_atr: p.prz?.prz_width_atr ?? null,
      disjoint_projections: p.prz?.disjoint_projections ?? false,
      distance_to_prz_atr: p.distance_to_prz_atr,
      geometry_score: p.geometry_score,
      reversal_confirmation_score: p.reversal_confirmation_score
    }))
  };
}
