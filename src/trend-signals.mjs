// PR-TS1: Trend Signals Engine (cryptophys.trend-signals.v1, #782).
//
// Pure, deterministic, closed-bar signal & telemetry library:
//   - Volatility trigger flip triangles (1.9 * ATR(7) * (triggerWidth / 12)),
//     50-bar basis grading (Strong Solid 3 vs Normal Hollow 2 + upgrade event),
//     and Cryptophys native evidence grading (+/-1 clamped to [1, 4]).
//   - 4 overlays + Flip Dots: Adaptive Trail (with 1/4-band buffer_edge),
//     Trend Stepper, Trend Keel (2-stage ATR(200) corridor), Trail Cloud (lead/lag ATR(200)).
//   - 72-bar Linear Regression R^2 trend strength, Reversion Ladder (EMA 21*s +/- 1.0/1.5/2.0 offset),
//     and Wilder RSI(12) Exit Cross (+) — strictly advisory telemetry (never modifies SL/TP).
//   - Price-free output helper `trendSignalsReading()` safe for rooms, council and Aether.
//
// Constraints (#782 & AGENTS.md):
//   - Zero mutations to local-engines/** (ENGINE hashes untouched).
//   - TREND_SIGNALS_MODE defaults to "off"; PR-TS1 ships unwired (no live path imports this module).
//   - Closed-bar only (close_time <= nowMs), zero lookahead.

export const TREND_SIGNALS_VERSION = "cryptophys.trend-signals.v1";
export const TREND_SIGNALS_MODES = Object.freeze(["off", "record", "on"]);
export const TREND_SIGNALS_MIN_BARS = 220;

export const TREND_SIGNALS_DEFAULTS = Object.freeze({
  triggerWidth: 12,
  basisLength: 50,
  basisType: "ema", // "ema" | "sma"
  trailMult: 3.5,
  trailAtrLength: 21,
  trailReleaseLength: 28,
  stepperStep: 0.015,
  stepperBase: 0.5,
  stepperMaxAccel: 0.2,
  keelSpeed: 1.75,
  keelAtrLength: 200,
  cloudWidth: 3,
  cloudAtrLength: 200,
  r2Length: 72,
  ladderSpacing: 1,
  ladderAtrLength: 14,
  rsiOverbought: 70,
  rsiOversold: 30,
});

export const TREND_CONFIRMATION_RULES = Object.freeze({
  min_grade: 3,
  max_flip_age_bars: 3,
  min_r2: 0.45,
  min_overlay_align: 2,
  retest_atr: 0.25,
});

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const normDir = (d) => {
  if (d === 1 || d === "BUY" || d === "long" || d === "bullish") return 1;
  if (d === -1 || d === "SELL" || d === "short" || d === "bearish") return -1;
  return 0;
};

const dirWord = (d) => (d === 1 ? "bullish" : d === -1 ? "bearish" : "neutral");

/** TREND_SIGNALS_MODE: "off" (default) | "record" | "on". */
export function trendSignalsMode(env) {
  const v = String(env?.TREND_SIGNALS_MODE ?? "off").trim().toLowerCase();
  return TREND_SIGNALS_MODES.includes(v) ? v : "off";
}

function barCloseMs(b) {
  if (finite(b?.close_time)) return b.close_time;
  if (typeof b?.close_time === "string") {
    const t = Date.parse(b.close_time);
    if (Number.isFinite(t)) return t;
  }
  if (finite(b?.time)) return b.time;
  if (typeof b?.time === "string") {
    const t = Date.parse(b.time);
    if (Number.isFinite(t)) return t;
  }
  if (finite(b?.open_time)) return b.open_time;
  if (typeof b?.open_time === "string") {
    const t = Date.parse(b.open_time);
    if (Number.isFinite(t)) return t;
  }
  return NaN;
}

/** Filters to valid closed bars (close_time <= nowMs when provided), sorted chronologically. */
export function filterClosedBars(candles = [], nowMs = null) {
  if (!Array.isArray(candles)) return [];
  const hasNow = finite(nowMs);
  const out = [];
  for (let i = 0; i < candles.length; i++) {
    const b = candles[i];
    if (
      !b ||
      !finite(b.open) ||
      !finite(b.high) ||
      !finite(b.low) ||
      !finite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    const ts = barCloseMs(b);
    if (hasNow) {
      if (!Number.isFinite(ts) || ts > nowMs) continue;
    }
    out.push({
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      _ts: Number.isFinite(ts) ? ts : i,
    });
  }
  out.sort((a, b) => a._ts - b._ts);
  return out;
}

/** Local Wilder RMA ATR (replicated locally; zero edits to local-engines/**). */
export function rmaAtr(bars, period) {
  const n = bars.length;
  const out = new Array(n).fill(null);
  if (n === 0 || period <= 0) return out;
  const tr = new Array(n);
  for (let i = 0; i < n; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    if (i === 0) {
      tr[i] = h - l;
    } else {
      const pc = bars[i - 1].close;
      tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
  }
  if (n < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let rma = sum / period;
  out[period - 1] = rma;
  for (let i = period; i < n; i++) {
    rma = (rma * (period - 1) + tr[i]) / period;
    out[i] = rma;
  }
  return out;
}

/** Standard EMA series seeded by SMA of first `period` values. */
export function emaSeries(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < n; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Standard SMA series. */
export function smaSeries(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (n < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Wilder RSI series of length `period`. */
export function wilderRsiSeries(closes, period) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period || period <= 0) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** Linear Regression R^2 over the trailing `length` closes (default 72). */
export function linearRegressionR2(closes, length = 72) {
  const n = closes.length;
  if (n < length || length < 2) return null;
  const start = n - length;
  const meanX = (length - 1) / 2;
  let sumY = 0;
  for (let i = 0; i < length; i++) sumY += closes[start + i];
  const meanY = sumY / length;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < length; i++) {
    const dx = i - meanX;
    const dy = closes[start + i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  if (denX === 0 || denY === 0) return 0;
  return clamp((num * num) / (denX * denY), 0, 1);
}

/** Computes the 1.9 * ATR(7) * (triggerWidth / 12) volatility flip trigger & 50-bar basis grading. */
function computeTrigger(bars, closes, atr7, basis50, triggerWidth) {
  const n = bars.length;
  const scale = triggerWidth / 12;
  let dir = 1;
  let upper = closes[0];
  let lower = closes[0];
  let initialized = false;
  let flipIndex = 0;
  let flippedOnLast = false;
  let gradeBase = 2;
  let signalUpgrade = false;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const a = atr7[i];
    if (!finite(a)) continue;
    const band = 1.9 * a * scale;
    if (!initialized) {
      dir = i > 0 && c < closes[i - 1] ? -1 : 1;
      upper = c + band;
      lower = c - band;
      flipIndex = i;
      const b = basis50[i];
      gradeBase = finite(b) && ((dir === 1 && c > b) || (dir === -1 && c < b)) ? 3 : 2;
      initialized = true;
      flippedOnLast = false;
      signalUpgrade = false;
      continue;
    }

    const prevUpper = upper;
    const prevLower = lower;
    let flipped = false;
    let upgraded = false;

    if (dir === 1) {
      if (c < prevLower) {
        dir = -1;
        upper = c + band;
        lower = c - band;
        flipIndex = i;
        flipped = true;
      } else {
        lower = Math.max(prevLower, c - band);
        upper = c + band;
      }
    } else {
      if (c > prevUpper) {
        dir = 1;
        lower = c - band;
        upper = c + band;
        flipIndex = i;
        flipped = true;
      } else {
        upper = Math.min(prevUpper, c + band);
        lower = c - band;
      }
    }

    const b = basis50[i];
    if (flipped) {
      gradeBase = finite(b) && ((dir === 1 && c > b) || (dir === -1 && c < b)) ? 3 : 2;
    } else if (gradeBase === 2 && finite(b)) {
      const crossed = (dir === 1 && c > b) || (dir === -1 && c < b);
      if (crossed) {
        gradeBase = 3;
        upgraded = true;
      }
    }

    if (i === n - 1) {
      flippedOnLast = flipped;
      signalUpgrade = upgraded;
    }
  }

  return {
    direction: dir,
    upper,
    lower,
    corridor_stop: dir === 1 ? lower : upper,
    flipped_on_bar: flippedOnLast,
    bars_since_flip: n - 1 - flipIndex,
    grade_base: gradeBase,
    signal_upgrade: signalUpgrade,
  };
}

/** Overlay 1: Adaptive Trail (mult * ATR(21), release window, 1/4-band buffer_edge). */
function computeAdaptiveTrail(closes, atr21, mult, releaseLength) {
  const n = closes.length;
  let dir = 1;
  let trail = closes[0];
  let extreme = closes[0];
  let barsInLeg = 0;
  let init = false;
  let flippedOnLast = false;
  let lastBand = 0;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const a = atr21[i];
    if (!finite(a)) continue;
    const band = mult * a;
    lastBand = band;
    if (!init) {
      dir = i > 0 && c < closes[i - 1] ? -1 : 1;
      extreme = c;
      trail = dir === 1 ? c - band : c + band;
      barsInLeg = 0;
      init = true;
      continue;
    }

    let flipped = false;
    barsInLeg += 1;
    // Gentle release decay only after releaseLength bars in the same leg without new extreme
    const releaseFactor = barsInLeg > releaseLength ? 0.92 : 1.0;

    if (dir === 1) {
      if (c < trail) {
        dir = -1;
        extreme = c;
        trail = c + band;
        barsInLeg = 0;
        flipped = true;
      } else {
        if (c > extreme) {
          extreme = c;
          barsInLeg = 0;
        }
        trail = Math.max(trail, extreme - band * releaseFactor);
      }
    } else {
      if (c > trail) {
        dir = 1;
        extreme = c;
        trail = c - band;
        barsInLeg = 0;
        flipped = true;
      } else {
        if (c < extreme) {
          extreme = c;
          barsInLeg = 0;
        }
        trail = Math.min(trail, extreme + band * releaseFactor);
      }
    }

    if (i === n - 1) flippedOnLast = flipped;
  }

  const bufferEdge = trail + dir * (0.25 * lastBand);
  return {
    name: "adaptive_trail",
    dot: "trail_flip",
    direction: dir,
    value: trail,
    buffer_edge: bufferEdge,
    flipped_on_bar: flippedOnLast,
  };
}

/** Overlay 2: Trend Stepper (accelerating close-based mirror-stop stepper). */
function computeTrendStepper(closes, atr14, stepInc, baseFactor, maxAccel) {
  const n = closes.length;
  let dir = 1;
  let stepper = closes[0];
  let extreme = closes[0];
  let af = stepInc;
  let init = false;
  let flippedOnLast = false;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const a = atr14[i];
    if (!finite(a)) continue;
    if (!init) {
      dir = i > 0 && c < closes[i - 1] ? -1 : 1;
      extreme = c;
      stepper = dir === 1 ? c - baseFactor * a : c + baseFactor * a;
      af = stepInc;
      init = true;
      continue;
    }

    let flipped = false;
    const nextStep = stepper + af * (extreme - stepper);
    if (dir === 1) {
      if (c < nextStep) {
        dir = -1;
        stepper = Math.max(extreme, c + baseFactor * a);
        extreme = c;
        af = stepInc;
        flipped = true;
      } else {
        stepper = Math.min(nextStep, c);
        if (c > extreme) {
          extreme = c;
          af = Math.min(maxAccel, af + stepInc);
        }
      }
    } else {
      if (c > nextStep) {
        dir = 1;
        stepper = Math.min(extreme, c - baseFactor * a);
        extreme = c;
        af = stepInc;
        flipped = true;
      } else {
        stepper = Math.max(nextStep, c);
        if (c < extreme) {
          extreme = c;
          af = Math.min(maxAccel, af + stepInc);
        }
      }
    }

    if (i === n - 1) flippedOnLast = flipped;
  }

  return {
    name: "trend_stepper",
    dot: "stepper_flip",
    direction: dir,
    value: stepper,
    flipped_on_bar: flippedOnLast,
  };
}

/** Overlay 3: Trend Keel (2-stage ATR(200) corridor: tracker + cumulative push keel). */
function computeTrendKeel(closes, atr200, speed) {
  const n = closes.length;
  let tracker = closes[0];
  let keel = closes[0];
  let dir = 1;
  let cumPush = 0;
  let init = false;
  let flippedOnLast = false;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const a = atr200[i];
    if (!finite(a) || a <= 0) continue;
    const corridor = speed * a;
    const halfCorridor = 0.5 * corridor;

    if (!init) {
      tracker = c;
      keel = c;
      dir = i > 0 && c < closes[i - 1] ? -1 : 1;
      cumPush = 0;
      init = true;
      continue;
    }

    // Stage 1: tracker follows close inside speed * ATR(200)
    if (c > tracker + corridor) tracker = c - corridor;
    else if (c < tracker - corridor) tracker = c + corridor;

    // Stage 2: keel follows tracker inside halfCorridor; turns only after cumulative push >= 1.0 * ATR(200)
    let flipped = false;
    if (tracker > keel + halfCorridor) {
      const excess = tracker - (keel + halfCorridor);
      keel = tracker - halfCorridor;
      if (dir === -1) {
        cumPush += excess;
        if (cumPush >= a) {
          dir = 1;
          cumPush = 0;
          flipped = true;
        }
      } else {
        cumPush = 0;
      }
    } else if (tracker < keel - halfCorridor) {
      const excess = keel - halfCorridor - tracker;
      keel = tracker + halfCorridor;
      if (dir === 1) {
        cumPush += excess;
        if (cumPush >= a) {
          dir = -1;
          cumPush = 0;
          flipped = true;
        }
      } else {
        cumPush = 0;
      }
    }

    if (i === n - 1) flippedOnLast = flipped;
  }

  return {
    name: "trend_keel",
    dot: "keel_turn",
    direction: dir,
    value: keel,
    tracker,
    flipped_on_bar: flippedOnLast,
  };
}

/** Overlay 4: Trail Cloud (cloud_lead + cloud_lag corridors of (width + 0.5) * ATR(200)). */
function computeTrailCloud(closes, atr200, width) {
  const n = closes.length;
  let lead = closes[0];
  let lag = closes[0];
  let dir = 1;
  let init = false;
  let flippedOnLast = false;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const a = atr200[i];
    if (!finite(a) || a <= 0) continue;
    const band = (width + 0.5) * a;

    if (!init) {
      lead = c;
      lag = c;
      dir = i > 0 && c < closes[i - 1] ? -1 : 1;
      init = true;
      continue;
    }

    if (c > lead + band) lead = c - band;
    else if (c < lead - band) lead = c + band;

    if (lead > lag + band) lag = lead - band;
    else if (lead < lag - band) lag = lead + band;

    const prevDir = dir;
    if (lead > lag) dir = 1;
    else if (lead < lag) dir = -1;

    if (i === n - 1) flippedOnLast = dir !== prevDir;
  }

  return {
    name: "trail_cloud",
    dot: "cloud_flip",
    direction: dir,
    value: lead,
    lead,
    lag,
    flipped_on_bar: flippedOnLast,
  };
}

/** Reversion Ladder (balance = EMA(21 * spacing), offset = (2 + 0.6 * spacing) * ATR(14)). */
function computeReversionLadder(closes, atr14, spacing) {
  const period = Math.max(1, Math.round(21 * spacing));
  const balSeries = emaSeries(closes, period);
  const lastIdx = closes.length - 1;
  const c = closes[lastIdx];
  const balance = balSeries[lastIdx];
  const a14 = atr14[lastIdx];
  if (!finite(balance) || !finite(a14) || a14 <= 0) {
    return {
      balance: null,
      offset: null,
      upper: [],
      lower: [],
      zone: "unknown",
    };
  }
  const offset = (2 + 0.6 * spacing) * a14;
  const upper = [balance + 1.0 * offset, balance + 1.5 * offset, balance + 2.0 * offset];
  const lower = [balance - 1.0 * offset, balance - 1.5 * offset, balance - 2.0 * offset];

  let zone = "above_balance";
  if (c >= upper[1]) zone = "top_zone_2";
  else if (c >= upper[0]) zone = "top_zone_1";
  else if (c >= balance) zone = "above_balance";
  else if (c > lower[0]) zone = "below_balance";
  else if (c > lower[1]) zone = "bottom_zone_1";
  else zone = "bottom_zone_2";

  return { balance, offset, upper, lower, zone };
}

/** Cryptophys Native Grading (+/-1 clamped to [1, 4]). */
function computeNativeGrade(gradeBase, dir, ctx = {}) {
  let delta = 0;
  const hasConfirm =
    normDir(ctx.gmi_absorption_dir) === dir ||
    normDir(ctx.smc_event_dir) === dir ||
    (ctx.lens_b_normal !== false && normDir(ctx.lens_b_sweep_dir) === dir);
  if (hasConfirm) delta += 1;

  const hasPenalty =
    (finite(ctx.opposing_key_zone_atr) && ctx.opposing_key_zone_atr < 0.75) ||
    ctx.lens_b_spread_widened === true;
  if (hasPenalty) delta -= 1;

  return clamp(gradeBase + delta, 1, 4);
}

/**
 * Computes full Trend Signals analysis on closed bars.
 * Returns internal overlay price levels (for strategy planning / studies) plus price-free telemetry.
 * Always use `trendSignalsReading(analysis)` before sending to rooms, council, or Aether.
 */
export function computeTrendSignals(candles = [], opts = {}) {
  const cfg = { ...TREND_SIGNALS_DEFAULTS, ...(opts.config ?? {}) };
  const timeframe = String(opts.timeframe ?? "15m");
  const nowMs = opts.nowMs ?? null;
  const bars = filterClosedBars(candles, nowMs);

  if (bars.length < TREND_SIGNALS_MIN_BARS) {
    return {
      schema: TREND_SIGNALS_VERSION,
      available: false,
      reason: "insufficient_bars",
      timeframe,
      bar_count: bars.length,
      min_bars: TREND_SIGNALS_MIN_BARS,
    };
  }

  const closes = bars.map((b) => b.close);
  const lastIdx = bars.length - 1;

  const atr7 = rmaAtr(bars, 7);
  const atr14 = rmaAtr(bars, cfg.ladderAtrLength);
  const atr21 = rmaAtr(bars, cfg.trailAtrLength);
  const atr200 = rmaAtr(bars, cfg.keelAtrLength);

  const basis50 =
    cfg.basisType === "sma"
      ? smaSeries(closes, cfg.basisLength)
      : emaSeries(closes, cfg.basisLength);

  const trigger = computeTrigger(bars, closes, atr7, basis50, cfg.triggerWidth);
  const adaptiveTrail = computeAdaptiveTrail(closes, atr21, cfg.trailMult, cfg.trailReleaseLength);
  const trendStepper = computeTrendStepper(
    closes,
    atr14,
    cfg.stepperStep,
    cfg.stepperBase,
    cfg.stepperMaxAccel,
  );
  const trendKeel = computeTrendKeel(closes, atr200, cfg.keelSpeed);
  const trailCloud = computeTrailCloud(closes, atr200, cfg.cloudWidth);

  const overlays = {
    adaptive_trail: adaptiveTrail,
    trend_stepper: trendStepper,
    trend_keel: trendKeel,
    trail_cloud: trailCloud,
  };
  const overlayList = [adaptiveTrail, trendStepper, trendKeel, trailCloud];
  const overlayAlignment = overlayList.filter((o) => o.direction === trigger.direction).length;
  const flipDots = overlayList.filter((o) => o.flipped_on_bar).map((o) => ({
    overlay: o.name,
    dot: o.dot,
    direction: o.direction,
  }));

  const trendStrengthR2 = r4(linearRegressionR2(closes, cfg.r2Length));
  const reversionLadder = computeReversionLadder(closes, atr14, cfg.ladderSpacing);

  const rsiPeriod = Math.max(2, Math.round(6 + cfg.triggerWidth / 2));
  const rsiSeries = wilderRsiSeries(closes, rsiPeriod);
  const rsiNow = rsiSeries[lastIdx];
  const rsiPrev = rsiSeries[lastIdx - 1];
  let climaxExit = null;
  if (finite(rsiPrev) && finite(rsiNow)) {
    if (rsiPrev >= cfg.rsiOverbought && rsiNow < cfg.rsiOverbought) climaxExit = "long_exit";
    else if (rsiPrev <= cfg.rsiOversold && rsiNow > cfg.rsiOversold) climaxExit = "short_exit";
  }

  const signalGrade = computeNativeGrade(trigger.grade_base, trigger.direction, opts.ctx ?? {});

  return {
    schema: TREND_SIGNALS_VERSION,
    available: true,
    timeframe,
    bar_count: bars.length,
    signal_dir: trigger.direction,
    signal_grade: signalGrade,
    grade_base: trigger.grade_base,
    signal_upgrade: trigger.signal_upgrade,
    flipped_on_bar: trigger.flipped_on_bar,
    bars_since_flip: trigger.bars_since_flip,
    basis50: basis50[lastIdx],
    basis_type: cfg.basisType,
    atr7: atr7[lastIdx],
    atr14: atr14[lastIdx],
    atr21: atr21[lastIdx],
    atr200: atr200[lastIdx],
    trigger,
    overlays,
    overlay_alignment: overlayAlignment,
    flip_dots: flipDots,
    trend_strength_r2: trendStrengthR2,
    reversion_ladder: reversionLadder,
    momentum_rsi: r2(rsiNow),
    climax_exit: climaxExit,
  };
}

/**
 * Pure price-free reading safe for War Rooms, Council prompts, and Aether knowledge cards.
 * Strips all raw price levels (basis50, overlay values, ladder prices, atr raw values).
 */
export function trendSignalsReading(analysis) {
  if (!analysis || analysis.available !== true) {
    return {
      schema: TREND_SIGNALS_VERSION,
      available: false,
      reason: analysis?.reason ?? "unavailable",
    };
  }
  const ov = analysis.overlays ?? {};
  return {
    schema: TREND_SIGNALS_VERSION,
    available: true,
    timeframe: analysis.timeframe ?? "15m",
    signal_dir: analysis.signal_dir,
    signal_side: dirWord(analysis.signal_dir),
    signal_grade: analysis.signal_grade,
    grade_base: analysis.grade_base,
    signal_upgrade: Boolean(analysis.signal_upgrade),
    flipped_on_bar: Boolean(analysis.flipped_on_bar),
    bars_since_flip: analysis.bars_since_flip,
    trend_strength_r2: analysis.trend_strength_r2,
    overlay_alignment: analysis.overlay_alignment,
    overlays_state: {
      adaptive_trail: dirWord(ov.adaptive_trail?.direction ?? 0),
      trend_stepper: dirWord(ov.trend_stepper?.direction ?? 0),
      trend_keel: dirWord(ov.trend_keel?.direction ?? 0),
      trail_cloud: dirWord(ov.trail_cloud?.direction ?? 0),
    },
    flip_dots: (analysis.flip_dots ?? []).map((d) => ({
      overlay: d.overlay,
      dot: d.dot,
      side: dirWord(d.direction),
    })),
    ladder_zone: analysis.reversion_ladder?.zone ?? "unknown",
    momentum_rsi: analysis.momentum_rsi,
    climax_exit: analysis.climax_exit ?? null,
  };
}

/**
 * Pure candidate eligibility check matching #782 Section 3 (`trend_confirmation` rules).
 * Does not place trades or wire into strategy-agents.mjs in PR-TS1.
 */
export function evaluateTrendConfirmationCandidate(analysis, rules = TREND_CONFIRMATION_RULES) {
  if (!analysis || analysis.available !== true) {
    return { eligible: false, direction: 0, reason: "unavailable" };
  }
  const dir = analysis.signal_dir;
  if (dir !== 1 && dir !== -1) {
    return { eligible: false, direction: 0, reason: "no_direction" };
  }
  if (analysis.signal_grade < rules.min_grade) {
    return { eligible: false, direction: dir, reason: "grade_below_min" };
  }
  if (analysis.bars_since_flip > rules.max_flip_age_bars) {
    return { eligible: false, direction: dir, reason: "flip_too_old" };
  }
  if (!finite(analysis.trend_strength_r2) || analysis.trend_strength_r2 < rules.min_r2) {
    return { eligible: false, direction: dir, reason: "r2_below_min" };
  }
  if (analysis.overlays?.adaptive_trail?.direction !== dir) {
    return { eligible: false, direction: dir, reason: "adaptive_trail_not_aligned" };
  }
  if (analysis.overlay_alignment < rules.min_overlay_align) {
    return { eligible: false, direction: dir, reason: "overlay_alignment_below_min" };
  }
  const opposingExit = dir === 1 ? "long_exit" : "short_exit";
  if (analysis.climax_exit === opposingExit) {
    return { eligible: false, direction: dir, reason: "opposing_climax_exit" };
  }
  return { eligible: true, direction: dir, reason: "qualified" };
}
