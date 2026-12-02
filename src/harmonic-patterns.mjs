// Deterministic geometric XABCD harmonic pattern analyzer (`xauusd#710` Phase 1+2: Gartley, Bat, Butterfly, Crab, Deep Crab, Cypher, Shark).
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

/** The states of a pattern that is over: never presented as current, ranked after every live pattern. */
export const HARMONIC_DEAD_STATES = Object.freeze(["INVALIDATED", "EXPIRED"]);
/** Pure: 1 for INVALIDATED or EXPIRED, else 0 (a live pattern: REVERSAL_CONFIRMED, D_IN_PRZ, PRZ_PROJECTED). */
export const isDeadHarmonicState = (state) => (HARMONIC_DEAD_STATES.includes(state) ? 1 : 0);

/** HARMONIC_PATTERNS_MODE's closed-bar window per chart: the newest 160 closed bars (GET /api/harmonics, GET /api/chart-patterns). */
export const HARMONIC_VIEW_BARS = 160;

/** Pure switch, the one reader of HARMONIC_PATTERNS_MODE: "off" (the default) | "record" | "on"; anything else is "off". */
export function harmonicPatternsMode(env) {
  const m = String(env?.HARMONIC_PATTERNS_MODE ?? "off").trim().toLowerCase();
  return m === "record" || m === "on" ? m : "off";
}

/** The BC/AB ideal the geometry score measures a pattern without C beyond A against (Cypher and Shark score XC/XA). */
export const BC_AB_IDEAL = 0.618;

/** The ATR buffers of the invalidation rule: past X for the standard profiles, past the outer PRZ edge for `d_beyond_x`. */
export const INVALIDATION_ATR = Object.freeze({ x: 0.1, outer_prz: 0.25 });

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
    d_beyond_x: false,
    c_beyond_a: false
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
    d_beyond_x: false,
    c_beyond_a: false
  }),
  butterfly: Object.freeze({
    id: "butterfly",
    name: "Butterfly",
    ab_xa: Object.freeze([0.736, 0.836]),
    ab_ideal: 0.786,
    bc_ab: Object.freeze([0.362, 0.906]),
    cd_bc: Object.freeze([1.618, 2.618]),
    ad_xa: Object.freeze([1.222, 1.668]),
    ad_ideal: 1.272,
    d_beyond_x: true,
    c_beyond_a: false
  }),
  crab: Object.freeze({
    id: "crab",
    name: "Crab",
    ab_xa: Object.freeze([0.352, 0.648]),
    ab_ideal: 0.500,
    bc_ab: Object.freeze([0.362, 0.906]),
    cd_bc: Object.freeze([2.240, 3.618]),
    ad_xa: Object.freeze([1.568, 1.668]),
    ad_ideal: 1.618,
    d_beyond_x: true,
    c_beyond_a: false
  }),
  deep_crab: Object.freeze({
    id: "deep_crab",
    name: "Deep Crab",
    ab_xa: Object.freeze([0.836, 0.936]),
    ab_ideal: 0.886,
    bc_ab: Object.freeze([0.362, 0.906]),
    cd_bc: Object.freeze([2.000, 3.618]),
    ad_xa: Object.freeze([1.568, 1.668]),
    ad_ideal: 1.618,
    d_beyond_x: true,
    c_beyond_a: false
  }),
  cypher: Object.freeze({
    id: "cypher",
    name: "Cypher",
    ab_xa: Object.freeze([0.352, 0.648]),
    ab_ideal: 0.500,
    bc_ab: Object.freeze([1.130, 2.618]),
    xc_xa: Object.freeze([1.130, 1.464]),
    xc_ideal: 1.272,
    cd_bc: Object.freeze([1.130, 2.618]),
    cd_xc: Object.freeze([0.736, 0.836]),
    cd_xc_ideal: 0.786,
    ad_xa: Object.freeze([0.550, 1.000]),
    ad_ideal: 0.786,
    d_beyond_x: false,
    c_beyond_a: true
  }),
  shark: Object.freeze({
    id: "shark",
    name: "Shark",
    ab_xa: Object.freeze([0.352, 0.906]),
    ab_ideal: 0.618,
    bc_ab: Object.freeze([1.130, 2.618]),
    xc_xa: Object.freeze([1.130, 1.668]),
    xc_ideal: 1.272,
    cd_bc: Object.freeze([1.618, 2.240]),
    cd_xc: Object.freeze([0.836, 1.180]),
    cd_xc_ideal: 0.886,
    ad_xa: Object.freeze([0.836, 1.180]),
    ad_ideal: 0.886,
    d_beyond_x: true,
    c_beyond_a: true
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
  const xc = Math.abs(C - X);
  const useXc = Boolean(profile.c_beyond_a && Array.isArray(profile.cd_xc) && xc > 0);
  const dXaIdeal = useXc
    ? C - dir * (profile.cd_xc_ideal * xc)
    : A - dir * (profile.ad_ideal * xa);
  const dXaLow = useXc
    ? Math.min(C - dir * (profile.cd_xc[0] * xc), C - dir * (profile.cd_xc[1] * xc))
    : Math.min(A - dir * (profile.ad_xa[0] * xa), A - dir * (profile.ad_xa[1] * xa));
  const dXaHigh = useXc
    ? Math.max(C - dir * (profile.cd_xc[0] * xc), C - dir * (profile.cd_xc[1] * xc))
    : Math.max(A - dir * (profile.ad_xa[0] * xa), A - dir * (profile.ad_xa[1] * xa));
  const cdMid = 0.5 * (profile.cd_bc[0] + profile.cd_bc[1]);
  const dBc = C - dir * (cdMid * bc);
  const dAbcd = C - dir * ab;

  // The PRZ is the primary D ratio band (AD/XA, or CD/XC when C extends beyond A), widened only by BC and ABCD
  // projections within tolerance (half ATR, at least 5% of XA). Farther projections are excluded so gaps are not PRZ.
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
  const beyondInvalid = !profile.d_beyond_x && (dir > 0 ? dBc < X || dAbcd < X : dBc > X || dAbcd > X);
  const disjoint = confluent.length < 2 || beyondInvalid || (przLow > przHigh);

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

/**
 * Pure: the invalidation rule the scanner applies to every closed bar after C. A close below `level` (bullish) or above
 * it (bearish) invalidates the pattern. Standard profiles: X -/+ 0.1 ATR. `d_beyond_x` profiles (Butterfly, Crab, Deep
 * Crab, Shark): the outer PRZ edge (`prz_low` bullish, `prz_high` bearish) -/+ 0.25 ATR. `level` is unrounded.
 */
export function harmonicInvalidation(profile, dir, X, prz, atr) {
  if (profile?.d_beyond_x) {
    const buf = INVALIDATION_ATR.outer_prz;
    return { basis: "outer_prz", atr_buffer: buf, level: dir > 0 ? prz.prz_low - buf * atr : prz.prz_high + buf * atr };
  }
  const buf = INVALIDATION_ATR.x;
  return { basis: "x", atr_buffer: buf, level: dir > 0 ? X - buf * atr : X + buf * atr };
}

function ratioFitScore(actual, [loB, hiB], ideal) {
  const halfSpan = Math.max(1e-6, (hiB - loB) / 2);
  return clamp01(1 - Math.abs(actual - ideal) / (halfSpan * 1.5));
}

/**
 * Pure deterministic closed-bar XABCD harmonic scanner (`gartley`, `bat`, `butterfly`, `crab`, `deep_crab`, `cypher`, `shark`).
 * Uses right-confirmed `zigzag` pivots only (never provisional swings) to enforce zero lookahead.
 */
export function detectHarmonicPatterns(bars = [], { timeframe = "H1", atr = null, scales = [2, 3, 5], minBars = 40, profiles = null } = {}) {
  if (!Array.isArray(bars) || bars.length < minBars) {
    return { schema: HARMONIC_SCHEMA, status: "insufficient_data", timeframe, patterns: [] };
  }
  const a = isNum(atr) && atr > 0 ? atr : computeAtr14(bars);
  if (!a) {
    return { schema: HARMONIC_SCHEMA, status: "insufficient_data", timeframe, patterns: [] };
  }

  const activeProfiles = Array.isArray(profiles) && profiles.length
    ? profiles.map((p) => (typeof p === "string" ? HARMONIC_PROFILES[p] : p)).filter(Boolean)
    : Object.values(HARMONIC_PROFILES);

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
      if (dir > 0 && !(A.p > X.p && B.p > X.p && B.p < A.p && C.p > B.p)) continue;
      if (dir < 0 && !(A.p < X.p && B.p < X.p && B.p > A.p && C.p < B.p)) continue;

      const xa = Math.abs(A.p - X.p);
      const ab = Math.abs(B.p - A.p);
      const bc = Math.abs(C.p - B.p);
      const xc = Math.abs(C.p - X.p);
      if (xa <= 0 || ab <= 0 || bc <= 0) continue;

      const abXa = ab / xa;
      const bcAb = bc / ab;
      const xcXa = xc / xa;

      for (const profile of activeProfiles) {
        if (profile.c_beyond_a) {
          if (dir > 0 && C.p <= A.p) continue;
          if (dir < 0 && C.p >= A.p) continue;
          if (Array.isArray(profile.xc_xa) && (xcXa < profile.xc_xa[0] || xcXa > profile.xc_xa[1])) continue;
        } else {
          if (dir > 0 && C.p > A.p) continue;
          if (dir < 0 && C.p < A.p) continue;
        }
        if (abXa < profile.ab_xa[0] || abXa > profile.ab_xa[1]) continue;
        if (bcAb < profile.bc_ab[0] || bcAb > profile.bc_ab[1]) continue;

        const prz = computePrz(X.p, A.p, B.p, C.p, dir, profile, a);
        const inv = harmonicInvalidation(profile, dir, X.p, prz, a);
        const cConfirmedIdx = C.i + k;
        const maxCdBars = k * 20;

        let state = "PRZ_PROJECTED";
        let inPrzIdx = -1;
        let reversalIdx = -1;
        let dExtreme = null;
        let dIdx = -1;
        let invalidated = false;
        let invalidatedIdx = -1;

        // Walk strictly post-C closed bars (`i > C.i`), gated on confirmation bar `cConfirmedIdx` for tradeable reversal.
        // The walk runs to the last closed bar: a confirmed reversal stays under the invalidation rule. The earliest
        // terminal event wins: INVALIDATED on the first close beyond `inv.level`, or EXPIRED once more than `maxCdBars`
        // bars have closed since the reversal (REVERSAL_CONFIRMED) or since the PRZ touch with no reversal yet (D_IN_PRZ);
        // a bar past that window is not judged. PRZ_PROJECTED expires after the walk, as before.
        for (let i = C.i + 1; i <= lastIdx; i += 1) {
          const b = bars[i];
          const closeP = cl(b);
          const openP = op(b);
          const highP = hi(b);
          const lowP = lo(b);

          if (reversalIdx >= 0 ? i - reversalIdx > maxCdBars : inPrzIdx >= 0 && i - inPrzIdx > maxCdBars) {
            state = "EXPIRED";
            break;
          }

          // Invalidation (harmonicInvalidation): standard patterns past X, extension patterns (`d_beyond_x`) past the outer
          // PRZ. Closes only: a wick beyond the level does not invalidate.
          const breached = dir > 0 ? closeP < inv.level : closeP > inv.level;
          if (breached) {
            state = "INVALIDATED";
            invalidated = true;
            invalidatedIdx = i;
            break;
          }

          // After the reversal only the invalidation rule and the expiry apply: D and its bar no longer move.
          if (reversalIdx >= 0) continue;

          if (inPrzIdx === -1) {
            const touched = lowP <= prz.prz_high && highP >= prz.prz_low;
            if (touched) {
              inPrzIdx = i;
              dExtreme = dir > 0 ? lowP : highP;
              dIdx = i;
              state = "D_IN_PRZ";
            }
          } else if (i > inPrzIdx && i >= cConfirmedIdx) {
            // D is the extreme since the PRZ touch; its bar is the first bar that set it.
            if (dir > 0 ? lowP < dExtreme : highP > dExtreme) { dExtreme = dir > 0 ? lowP : highP; dIdx = i; }
            // Reversal confirmed only AFTER D_IN_PRZ on a subsequent directional closed candle reclaiming away from PRZ
            const bullishReclaim = dir > 0 && closeP > openP && closeP >= prz.prz_mid && closeP - lowP > 0.4 * Math.max(highP - lowP, 1e-6);
            const bearishReclaim = dir < 0 && closeP < openP && closeP <= prz.prz_mid && highP - closeP > 0.4 * Math.max(highP - lowP, 1e-6);
            if (bullishReclaim || bearishReclaim) {
              reversalIdx = i;
              state = "REVERSAL_CONFIRMED";
            }
          }
        }

        if (!invalidated && state === "PRZ_PROJECTED" && lastIdx - C.i > maxCdBars) {
          state = "EXPIRED";
        }

        const adActual = dExtreme != null ? Math.abs(A.p - dExtreme) / xa : profile.ad_ideal;
        // CD/BC as measured on the D found so far (null before D): computePrz projects D from CD/BC's mid band, no gate.
        const cdBcActual = dExtreme != null ? Math.abs(C.p - dExtreme) / bc : null;
        const cdXcActual = profile.c_beyond_a && xc > 0
          ? (dExtreme != null ? Math.abs(C.p - dExtreme) / xc : profile.cd_xc_ideal)
          : null;
        const abFit = ratioFitScore(abXa, profile.ab_xa, profile.ab_ideal);
        const bcFit = profile.c_beyond_a
          ? ratioFitScore(xcXa, profile.xc_xa, profile.xc_ideal)
          : ratioFitScore(bcAb, profile.bc_ab, BC_AB_IDEAL);
        const adFit = profile.c_beyond_a
          ? ratioFitScore(cdXcActual, profile.cd_xc, profile.cd_xc_ideal)
          : ratioFitScore(adActual, profile.ad_xa, profile.ad_ideal);
        const geomScore = r4(clamp01(0.45 * abFit + 0.25 * bcFit + 0.30 * adFit - (prz.disjoint_projections ? 0.15 : 0)));
        const ratioError = Math.abs(abXa - profile.ab_ideal) + (profile.c_beyond_a
          ? (dExtreme != null ? Math.abs(cdXcActual - profile.cd_xc_ideal) : 0)
          : (dExtreme != null ? Math.abs(adActual - profile.ad_ideal) : 0));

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
          // The closed bar that confirmed the reversal, else null; kept for audit when a later bar invalidated or expired it.
          confirmation_index: reversalIdx >= 0 ? reversalIdx : null,
          // The closed bar whose close breached the invalidation level (INVALIDATED only), else null.
          invalidated_index: invalidatedIdx >= 0 ? invalidatedIdx : null,
          // d_idx: the bar of D (the extreme since the PRZ touch), null while D has not formed.
          points: { x_idx: X.i, a_idx: A.i, b_idx: B.i, c_idx: C.i, d_idx: dIdx >= 0 ? dIdx : null, X: X.p, A: A.p, B: B.p, C: C.p, D: dExtreme },
          ratios: {
            ab_xa: r4(abXa),
            bc_ab: r4(bcAb),
            ad_xa: r4(adActual),
            cd_bc: r4(cdBcActual),
            ...(profile.c_beyond_a ? { xc_xa: r4(xcXa), cd_xc: r4(cdXcActual) } : {})
          },
          prz,
          invalidation: { basis: inv.basis, atr_buffer: inv.atr_buffer, level: r4(inv.level) },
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
  // Live patterns (REVERSAL_CONFIRMED, D_IN_PRZ, PRZ_PROJECTED) rank before dead ones (INVALIDATED, EXPIRED); within
  // each group the order is geometry_score, then scale_k, as before.
  const patterns = [...dedupedMap.values()]
    .sort((x, y) => isDeadHarmonicState(x.state) - isDeadHarmonicState(y.state)
      || y.geometry_score - x.geometry_score || y.scale_k - x.scale_k)
    .map(({ _ratio_error, ...rest }) => rest);

  // atr: the ATR every ATR rule above used (the caller's, else the 14-bar ATR of these bars).
  return { schema: HARMONIC_SCHEMA, status: "ok", timeframe, atr: r4(a), patterns };
}

/**
 * Pure, strictly price-free summary safe for War Rooms, Aether cards, and Kernel reports. Live patterns come first
 * (the detector's order); each carries `live` (false for INVALIDATED and EXPIRED), and `live_count` counts the live ones,
 * so a dead pattern is never read as the current one.
 */
export function harmonicReading(result) {
  if (!result || result.status !== "ok") {
    return { schema: result?.schema ?? HARMONIC_SCHEMA, status: result?.status ?? "empty", live_count: 0, patterns: [] };
  }
  const ordered = [...(result.patterns || [])].sort((x, y) => isDeadHarmonicState(x.state) - isDeadHarmonicState(y.state));
  return {
    schema: result.schema,
    status: result.status,
    timeframe: result.timeframe,
    live_count: ordered.filter((p) => !isDeadHarmonicState(p.state)).length,
    patterns: ordered.map((p) => ({
      pattern: p.pattern,
      name: p.name,
      direction: p.direction,
      direction_label: p.direction_label,
      scale_k: p.scale_k,
      state: p.state,
      live: !isDeadHarmonicState(p.state),
      ratios: p.ratios,
      prz_width_atr: p.prz?.prz_width_atr ?? null,
      disjoint_projections: p.prz?.disjoint_projections ?? false,
      distance_to_prz_atr: p.distance_to_prz_atr,
      geometry_score: p.geometry_score,
      reversal_confirmation_score: p.reversal_confirmation_score
    }))
  };
}
