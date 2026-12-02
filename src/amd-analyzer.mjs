// Deterministic ICT/SMC AMD (Accumulation-Manipulation-Distribution) phase analyzer (`xauusd#707`).
// Pure closed-bar library: never mutates frozen local-engines, makes zero LLM calls, and separates
// raw geometry (`analyzeAmd`) from price-free room/knowledge summaries (`amdReading`).

export const AMD_SCHEMA = "cryptophys.amd-phase.v1";
export const AMD_MODES = Object.freeze(["on", "record", "off"]);

/** Pure switch: "record" persists price-free summaries on decisions; "on" also informs the 15m Technical room; "off" disables AMD. */
export function amdMode(env) {
  const v = String(env?.AMD_MODE ?? "").trim().toLowerCase();
  return AMD_MODES.includes(v) ? v : "off";
}
export const AMD_STATES = Object.freeze([
  "INSUFFICIENT_DATA",
  "NONE",
  "ACCUMULATION",
  "MANIPULATION",
  "DISTRIBUTION",
  "INVALIDATED",
  "EXPIRED"
]);

/** Initial baseline parameters marked for chronological IS/OOS calibration before any live gate activation. */
export const AMD_DEFAULTS = Object.freeze({
  minBars: 40,
  accMinBars: 8,
  accMaxBars: 32,
  rangeWidthMinAtr: 0.30,
  rangeWidthMaxAtr: 1.80,
  maxCompressionEr: 0.35,
  sweepMinAtr: 0.15,
  sweepMaxAtr: 2.50,
  reclaimMaxBars: 6,
  reclaimWickMin: 0.45,
  mssRightBars: 2,
  displacementBodyAtr: 0.70,
  displacementEff: 0.55,
  fvgMinAtr: 0.15,
  maxBoxWaitBars: 20,
  maxDistBars: 24,
  invalidSweepBufferAtr: 0.35
});

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const hi = (b) => b?.high ?? b?.h;
const lo = (b) => b?.low ?? b?.l;
const op = (b) => b?.open ?? b?.o;
const cl = (b) => b?.close ?? b?.c;

function computeAtr14(bars) {
  if (!Array.isArray(bars) || bars.length < 15) return null;
  let sum = 0;
  for (let i = bars.length - 14; i < bars.length; i += 1) {
    const prevC = cl(bars[i - 1]);
    const tr = Math.max(hi(bars[i]) - lo(bars[i]), Math.abs(hi(bars[i]) - prevC), Math.abs(lo(bars[i]) - prevC));
    sum += tr;
  }
  return sum > 0 ? sum / 14 : null;
}

function kaufmanEr(slice) {
  if (slice.length < 2) return 1;
  const net = Math.abs(cl(slice.at(-1)) - cl(slice[0]));
  let path = 0;
  for (let i = 1; i < slice.length; i += 1) path += Math.abs(cl(slice[i]) - cl(slice[i - 1]));
  return path > 0 ? net / path : 0;
}

function findCandidateBoxes(bars, atr15, atr1h, params) {
  const n = bars.length;
  const minEnd = Math.max(params.accMinBars - 1, n - 1 - params.maxBoxWaitBars - params.maxDistBars);
  const boxes = [];
  for (let end = minEnd; end < n; end += 1) {
    let best = null;
    for (let len = params.accMaxBars; len >= params.accMinBars; len -= 1) {
      const start = end - len + 1;
      if (start < 0) continue;
      const prior = bars.slice(start, end);
      const priorHigh = Math.max(...prior.map(hi));
      const priorLow = Math.min(...prior.map(lo));
      if (lo(bars[end]) < priorLow - 0.1 * atr15 || hi(bars[end]) > priorHigh + 0.1 * atr15) continue;
      const slice = bars.slice(start, end + 1);
      const accHigh = Math.max(...slice.map(hi));
      const accLow = Math.min(...slice.map(lo));
      const height = accHigh - accLow;
      const widthAtr = height / atr1h;
      if (widthAtr < params.rangeWidthMinAtr || widthAtr > params.rangeWidthMaxAtr) continue;
      const er = kaufmanEr(slice);
      if (er > params.maxCompressionEr) continue;
      const tol = 0.25 * atr15;
      const touchesTop = slice.filter((b) => accHigh - hi(b) <= tol).length;
      const touchesBottom = slice.filter((b) => lo(b) - accLow <= tol).length;
      if (touchesTop < 1 || touchesBottom < 1) continue;
      best = {
        start_idx: start,
        end_idx: end,
        acc_high: accHigh,
        acc_low: accLow,
        acc_mid: (accHigh + accLow) / 2,
        range_width_atr: r4(widthAtr),
        compression_er: r4(er),
        touches_top: touchesTop,
        touches_bottom: touchesBottom
      };
      break;
    }
    if (best) boxes.push(best);
  }
  return boxes;
}

function findConfirmedSwing(bars, fromIdx, toIdx, rightBars, wantHigh) {
  let found = null;
  const maxPivot = toIdx - rightBars;
  for (let i = Math.max(rightBars, fromIdx); i <= maxPivot; i += 1) {
    let ok = true;
    const val = wantHigh ? hi(bars[i]) : lo(bars[i]);
    for (let j = 1; j <= rightBars; j += 1) {
      if (wantHigh) {
        if (!(val > hi(bars[i - j]) && val >= hi(bars[i + j]))) { ok = false; break; }
      } else if (!(val < lo(bars[i - j]) && val <= lo(bars[i + j]))) { ok = false; break; }
    }
    if (ok) found = { idx: i, confirmed_idx: i + rightBars, price: val };
  }
  return found;
}

function detectUnfilledFvg(bars, fromIdx, toIdx, dir, atr15, params) {
  for (let i = Math.max(fromIdx + 2, 2); i <= toIdx; i += 1) {
    if (dir > 0 && lo(bars[i]) > hi(bars[i - 2])) {
      const gapLow = hi(bars[i - 2]);
      const gapHigh = lo(bars[i]);
      const h = gapHigh - gapLow;
      if (h >= params.fvgMinAtr * atr15) {
        const filled = bars.slice(i + 1, toIdx + 1).some((b) => lo(b) <= gapLow);
        if (!filled) return { low: gapLow, high: gapHigh, height_atr: r4(h / atr15), idx: i };
      }
    }
    if (dir < 0 && hi(bars[i]) < lo(bars[i - 2])) {
      const gapLow = hi(bars[i]);
      const gapHigh = lo(bars[i - 2]);
      const h = gapHigh - gapLow;
      if (h >= params.fvgMinAtr * atr15) {
        const filled = bars.slice(i + 1, toIdx + 1).some((b) => hi(b) >= gapHigh);
        if (!filled) return { low: gapLow, high: gapHigh, height_atr: r4(h / atr15), idx: i };
      }
    }
  }
  return null;
}

/** One box's AMD evaluation (exported for its tests; analyzeAmd is the entry point). */
export function evaluateBox(bars, acc, a15, htfBias, corroboration, cfg) {
  const n = bars.length;
  const lastIdx = n - 1;
  const emptyPillars = { accumulation: 0, manipulation: 0, displacement_fvg: 0, mss: 0, htf_corroboration: 0 };
  if (acc.end_idx === lastIdx) {
    const pAcc = r4(Math.min(0.20, 0.10 + (acc.compression_er <= 0.25 ? 0.05 : 0) + (acc.touches_top >= 2 && acc.touches_bottom >= 2 ? 0.05 : 0)));
    return { schema: AMD_SCHEMA, state: "ACCUMULATION", direction: 0, score: pAcc, accumulation: acc, manipulation: null, distribution: null, pillars: { ...emptyPillars, accumulation: pAcc } };
  }

  // Scan post-accumulation bars for sweep (Manipulation)
  let dir = 0;
  let sweepIdx = -1;
  let extreme = null;
  let sweepDepthAtr = 0;
  for (let i = acc.end_idx + 1; i < n; i += 1) {
    const downDepth = (acc.acc_low - lo(bars[i])) / a15;
    const upDepth = (hi(bars[i]) - acc.acc_high) / a15;
    if (downDepth >= cfg.sweepMinAtr && (!dir || dir === 1)) {
      dir = 1;
      if (sweepIdx === -1 || lo(bars[i]) < extreme) {
        extreme = lo(bars[i]);
        sweepIdx = i;
        sweepDepthAtr = (acc.acc_low - extreme) / a15;
      }
    } else if (upDepth >= cfg.sweepMinAtr && (!dir || dir === -1)) {
      dir = -1;
      if (sweepIdx === -1 || hi(bars[i]) > extreme) {
        extreme = hi(bars[i]);
        sweepIdx = i;
        sweepDepthAtr = (extreme - acc.acc_high) / a15;
      }
    }
    // The box waits maxBoxWaitBars for its sweep: a sweep that comes later is not this box's (the #722 review, P2;
    // before, this guard could never fire, so a stale box revived as MANIPULATION or DISTRIBUTION instead of EXPIRED).
    if (sweepIdx === -1 && i - acc.end_idx >= cfg.maxBoxWaitBars) break;
  }

  if (sweepIdx === -1) {
    const state = lastIdx - acc.end_idx > cfg.maxBoxWaitBars ? "EXPIRED" : "ACCUMULATION";
    const pAcc = r4(Math.min(0.20, 0.10 + (acc.compression_er <= 0.25 ? 0.05 : 0)));
    return { schema: AMD_SCHEMA, state, direction: 0, score: pAcc, accumulation: acc, manipulation: null, distribution: null, pillars: { ...emptyPillars, accumulation: pAcc } };
  }

  if (sweepDepthAtr > cfg.sweepMaxAtr) {
    return {
      schema: AMD_SCHEMA, state: "INVALIDATED", direction: dir, score: 0, accumulation: acc,
      manipulation: { extreme_price: extreme, sweep_idx: sweepIdx, sweep_depth_atr: r4(sweepDepthAtr), reclaimed: false },
      distribution: null, pillars: emptyPillars
    };
  }

  // Check reclaim back inside box within reclaimMaxBars
  const reclaimLimit = Math.min(lastIdx, sweepIdx + cfg.reclaimMaxBars);
  let reclaimIdx = -1;
  for (let i = sweepIdx; i <= reclaimLimit; i += 1) {
    const span = Math.max(hi(bars[i]) - lo(bars[i]), 1e-6);
    if (dir > 0) {
      const lowerWick = (Math.min(op(bars[i]), cl(bars[i])) - lo(bars[i])) / span;
      if (cl(bars[i]) > acc.acc_low + 0.05 * a15 || (i === sweepIdx && lowerWick >= cfg.reclaimWickMin && cl(bars[i]) >= acc.acc_low)) {
        reclaimIdx = i;
        break;
      }
    } else {
      const upperWick = (hi(bars[i]) - Math.max(op(bars[i]), cl(bars[i]))) / span;
      if (cl(bars[i]) < acc.acc_high - 0.05 * a15 || (i === sweepIdx && upperWick >= cfg.reclaimWickMin && cl(bars[i]) <= acc.acc_high)) {
        reclaimIdx = i;
        break;
      }
    }
  }

  const brokenExtreme = bars.slice(sweepIdx + 1).some((b) => (dir > 0 ? cl(b) < extreme - cfg.invalidSweepBufferAtr * a15 : cl(b) > extreme + cfg.invalidSweepBufferAtr * a15));
  if (brokenExtreme || (reclaimIdx === -1 && lastIdx - sweepIdx >= cfg.reclaimMaxBars)) {
    return {
      schema: AMD_SCHEMA, state: "INVALIDATED", direction: dir, score: 0, accumulation: acc,
      manipulation: { extreme_price: extreme, sweep_idx: sweepIdx, sweep_depth_atr: r4(sweepDepthAtr), reclaimed: false },
      distribution: null, pillars: emptyPillars
    };
  }

  const manip = {
    extreme_price: extreme,
    sweep_idx: sweepIdx,
    reclaim_idx: reclaimIdx >= 0 ? reclaimIdx : null,
    sweep_depth_atr: r4(sweepDepthAtr),
    reclaimed: reclaimIdx >= 0
  };

  const pAcc = r4(Math.min(0.20, 0.12 + (acc.compression_er <= 0.25 ? 0.08 : 0)));
  const pManip = r4(Math.min(0.20, 0.10 + (manip.reclaimed ? 0.10 : 0)));

  if (!manip.reclaimed) {
    const score = r4(pAcc + pManip);
    return { schema: AMD_SCHEMA, state: "MANIPULATION", direction: dir, score, accumulation: acc, manipulation: manip, distribution: null, pillars: { ...emptyPillars, accumulation: pAcc, manipulation: pManip } };
  }

  // Distribution check: right-confirmed opposing MSS + Displacement / FVG
  const oppSwing = findConfirmedSwing(bars, acc.start_idx, sweepIdx + cfg.mssRightBars, cfg.mssRightBars, dir > 0);
  let mssIdx = -1;
  if (oppSwing) {
    for (let i = Math.max(reclaimIdx, oppSwing.confirmed_idx); i < n; i += 1) {
      if (dir > 0 ? cl(bars[i]) > oppSwing.price : cl(bars[i]) < oppSwing.price) {
        mssIdx = i;
        break;
      }
    }
  }

  const postReclaim = bars.slice(reclaimIdx);
  let maxDispAtr = 0;
  let dispOk = false;
  for (const b of postReclaim) {
    const body = Math.abs(cl(b) - op(b));
    const span = Math.max(hi(b) - lo(b), 1e-6);
    const bodyAtr = body / a15;
    const eff = body / span;
    if (bodyAtr > maxDispAtr) maxDispAtr = bodyAtr;
    if (bodyAtr >= cfg.displacementBodyAtr && eff >= cfg.displacementEff && (dir > 0 ? cl(b) > op(b) : cl(b) < op(b))) {
      dispOk = true;
    }
  }
  // The distribution FVG belongs to the reclaim leg: its displacement bar (the middle one) is the reclaim bar or later,
  // never a gap formed while price was still outside the box (the #722 review, P2).
  const fvg = detectUnfilledFvg(bars, Math.max(acc.end_idx, reclaimIdx - 1), lastIdx, dir, a15, cfg);
  const drawTarget = dir > 0 ? acc.acc_high : acc.acc_low;

  const pDisp = r4(Math.min(0.20, (dispOk ? 0.12 : 0) + (fvg ? 0.08 : 0)));
  const pMss = mssIdx >= 0 ? 0.20 : 0;
  const biasAligned = (dir > 0 && htfBias === "BULLISH") || (dir < 0 && htfBias === "BEARISH");
  // Corroboration is signed (+1 bullish, -1 bearish, 0 none; src/amd-inputs.mjs) and counts only in this box's direction
  // (AMD3, the #737 audit): opposite-side absorption or a sweep of the wrong side never raises the pillar, and a
  // direction-less `true` counts for neither side. Lens B's sweep and GMI's footprint are the only inputs.
  const sideOf = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.sign(v) : 0);
  const hasCorrob = dir !== 0 && (sideOf(corroboration?.lens_b_sweep) === dir || sideOf(corroboration?.gmi_absorption) === dir);
  const pHtf = r4(Math.min(0.20, (biasAligned ? 0.12 : 0) + (hasCorrob ? 0.08 : 0)));
  const pillars = { accumulation: pAcc, manipulation: pManip, displacement_fvg: pDisp, mss: pMss, htf_corroboration: pHtf };
  const totalScore = r4(pAcc + pManip + pDisp + pMss + pHtf);

  if (mssIdx >= 0 && (dispOk || fvg)) {
    const expired = lastIdx - mssIdx > cfg.maxDistBars;
    return {
      schema: AMD_SCHEMA,
      state: expired ? "EXPIRED" : "DISTRIBUTION",
      direction: dir,
      score: totalScore,
      accumulation: acc,
      manipulation: manip,
      distribution: {
        mss_confirmed: true,
        mss_idx: mssIdx,
        mss_level: oppSwing.price,
        displacement_atr: r4(maxDispAtr),
        fvg_box: fvg,
        draw_target: drawTarget
      },
      pillars
    };
  }

  return {
    schema: AMD_SCHEMA,
    state: "MANIPULATION",
    direction: dir,
    score: totalScore,
    accumulation: acc,
    manipulation: manip,
    distribution: {
      mss_confirmed: mssIdx >= 0,
      mss_idx: mssIdx >= 0 ? mssIdx : null,
      mss_level: oppSwing?.price ?? null,
      displacement_atr: r4(maxDispAtr),
      fvg_box: fvg,
      draw_target: drawTarget
    },
    pillars
  };
}

/** Evaluates closed bars deterministically for ICT/SMC Accumulation -> Manipulation -> Distribution phases. */
export function analyzeAmd(bars = [], { atr15 = null, atr1h = null, htfBias = "NEUTRAL", corroboration = {}, params = AMD_DEFAULTS } = {}) {
  const cfg = { ...AMD_DEFAULTS, ...params };
  const emptyPillars = { accumulation: 0, manipulation: 0, displacement_fvg: 0, mss: 0, htf_corroboration: 0 };

  if (!Array.isArray(bars) || bars.length < cfg.minBars) {
    return { schema: AMD_SCHEMA, state: "INSUFFICIENT_DATA", direction: 0, score: 0, accumulation: null, manipulation: null, distribution: null, pillars: emptyPillars };
  }
  const a15 = isNum(atr15) && atr15 > 0 ? atr15 : computeAtr14(bars);
  const a1h = isNum(atr1h) && atr1h > 0 ? atr1h : a15 ? a15 * 2 : null;
  if (!a15 || !a1h) {
    return { schema: AMD_SCHEMA, state: "INSUFFICIENT_DATA", direction: 0, score: 0, accumulation: null, manipulation: null, distribution: null, pillars: emptyPillars };
  }

  const boxes = findCandidateBoxes(bars, a15, a1h, cfg);
  if (!boxes.length) {
    return { schema: AMD_SCHEMA, state: "NONE", direction: 0, score: 0, accumulation: null, manipulation: null, distribution: null, pillars: emptyPillars };
  }

  const evals = boxes.map((b) => evaluateBox(bars, b, a15, htfBias, corroboration, cfg));
  // Prefer active progressed cycle (DISTRIBUTION > MANIPULATION > INVALIDATED > ACCUMULATION) keeping latest cycle in that tier.
  const rank = { DISTRIBUTION: 4, MANIPULATION: 3, INVALIDATED: 2, ACCUMULATION: 1, EXPIRED: 0 };
  let best = evals.at(-1);
  for (const e of evals) {
    if (rank[e.state] >= rank[best.state]) best = e;
  }
  return best;
}

/** Pure, strictly price-free summary safe for War Rooms, Aether cards, and Kernel reports. */
export function amdReading(analysis) {
  if (!analysis || typeof analysis !== "object") {
    return { schema: AMD_SCHEMA, state: "NONE", direction: 0, direction_label: "NEUTRAL", score: 0 };
  }
  const dir = Number(analysis.direction) || 0;
  return {
    schema: analysis.schema ?? AMD_SCHEMA,
    state: analysis.state ?? "NONE",
    direction: dir,
    direction_label: dir > 0 ? "BULLISH" : dir < 0 ? "BEARISH" : "NEUTRAL",
    score: analysis.score ?? 0,
    range_width_atr: analysis.accumulation?.range_width_atr ?? null,
    compression_er: analysis.accumulation?.compression_er ?? null,
    sweep_depth_atr: analysis.manipulation?.sweep_depth_atr ?? null,
    reclaimed: analysis.manipulation?.reclaimed ?? false,
    mss_confirmed: analysis.distribution?.mss_confirmed ?? false,
    displacement_atr: analysis.distribution?.displacement_atr ?? null,
    fvg_height_atr: analysis.distribution?.fvg_box?.height_atr ?? null,
    pillars: analysis.pillars ?? null
  };
}
