// Deterministic subset of The Prophet v7.02 R38 source calculations.
// Source: pinescript/ssot/The-Prophet-v7.02-R38.txt
// This module deliberately does not claim full R38 engine parity.
const EPS = 0.0001;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const finite = (x) => Number.isFinite(x);
const values = (bars, field) => bars.map((bar) => bar[field]);

function smaAt(src, end, len) {
  if (end + 1 < len) return null;
  const window = src.slice(end - len + 1, end + 1);
  if (window.some((x) => !finite(x))) return null;
  return window.reduce((a, b) => a + b, 0) / len;
}
function wmaAt(src, end, len) {
  if (end + 1 < len) return null;
  const window = src.slice(end - len + 1, end + 1);
  if (window.some((x) => !finite(x))) return null;
  let sum = 0, weights = 0;
  for (let i = 0; i < len; i++) {
    const w = i + 1;
    sum += window[i] * w;
    weights += w;
  }
  return sum / weights;
}
// ta.hma(src, n) = wma(2 * wma(src, floor(n / 2)) - wma(src, n), floor(sqrt(n))): both lengths floored. The TradingView
// probe (orchestrator 2026-12-16) matched ta.hma(close, 13) to wma(2 * wma(6) - wma(13), 3) on 11,035 of 11,035 bars and
// ta.hma(close, 9) to half 4, root 3. The v6 reference documents no rounding; it says na values in the source are
// ignored, which this port does not do (a null anywhere in a window gives null): an open question, unchanged here.
export const hmaLengths = (len) => ({ half: Math.max(1, Math.floor(len / 2)), root: Math.max(1, Math.floor(Math.sqrt(len))) });
function hmaAt(src, end, len) {
  const { half, root } = hmaLengths(len);
  const diff = [];
  for (let i = 0; i <= end; i++) {
    const a = wmaAt(src, i, half), b = wmaAt(src, i, len);
    diff.push(a === null || b === null ? null : 2 * a - b);
  }
  return wmaAt(diff, end, root);
}
function wmaSeries(src, len) {
  return src.map((_, end) => wmaAt(src, end, len));
}
export function hmaSeries(src, len) {
  const { half, root } = hmaLengths(len);
  const a = wmaSeries(src, half), b = wmaSeries(src, len);
  const diff = src.map((_, i) => a[i] === null || b[i] === null ? null : 2 * a[i] - b[i]);
  return wmaSeries(diff, root);
}
function kwwAt(src, end, len) {
  if (!finite(src[end])) return { mean: null, sigma: null, z: null };
  const tau = 14.0, beta = 1 / Math.sqrt(3);
  let sumW = 0, sumPW = 0;
  for (let i = 0; i < len; i++) {
    const raw = src[end - i];
    const x = finite(raw) ? raw : src[end];
    const w = Math.exp(-Math.pow(i / tau, beta));
    sumW += w;
    sumPW += x * w;
  }
  const mean = sumPW / Math.max(sumW, EPS);
  let sumDev = 0;
  for (let i = 0; i < len; i++) {
    const raw = src[end - i];
    const x = finite(raw) ? raw : src[end];
    const w = Math.exp(-Math.pow(i / tau, beta));
    sumDev += w * Math.pow(x - mean, 2);
  }
  const sigma = Math.sqrt(sumDev / Math.max(sumW, EPS));
  return { mean, sigma, z: (src[end] - mean) / Math.max(sigma, EPS) };
}
function efficiencyAt(src, end, len) {
  if (end + 1 < len + 1) return null;
  const net = Math.abs(src[end] - src[end - len]);
  let path = 0;
  for (let i = end - len + 1; i <= end; i++) path += Math.abs(src[i] - src[i - 1]);
  return path === 0 ? 0 : net / path;
}
function hurstAt(src, end, len) {
  // Pine loop order is current bar toward older bars: src[i] / nz(src[i+1], src[i]).
  if (end < len) return 0.5;
  const ret = [];
  for (let offset = 0; offset < len; offset++) {
    const current = src[end - offset];
    const older = src[end - offset - 1];
    ret.push(Math.log(current / (finite(older) && older !== 0 ? older : current)));
  }
  const mean = ret.reduce((a, b) => a + b, 0) / len;
  let cum = 0, max = 0, min = 0, varSum = 0;
  for (const r of ret) {
    cum += r - mean;
    max = Math.max(max, cum);
    min = Math.min(min, cum);
    varSum += Math.pow(r - mean, 2);
  }
  const range = max - min, sd = Math.sqrt(varSum / (len - 1));
  const h = sd === 0 || range === 0 ? 0.5 : Math.log(range / sd) / Math.log(len);
  return clamp(h, 0, 1);
}
function volumeAnomalyAt(volume, end, len) {
  // MizanLib source: previous bar's volume / previous bar's SMA.
  if (end < 1) return 1.0;
  const previousSma = smaAt(volume, end - 1, len);
  const previousVolume = volume[end - 1];
  return previousSma === null || !finite(previousVolume) ? 1.0 : previousVolume / Math.max(previousSma, EPS);
}
function prophetVolumeRatioAt(volume, end, len) {
  // Pine: current volume divided by previous bar's SMA(volume, len).
  const prevAvg = end > 0 ? smaAt(volume, end - 1, len) : null;
  return Math.min(2.0, prevAvg !== null && prevAvg > 0 ? (volume[end] / prevAvg || 1.0) : 1.0);
}
function cycleAt(close, high, low, end, len) {
  if (end + 1 < len) return null;
  const h = Math.max(...high.slice(end - len + 1, end + 1));
  const l = Math.min(...low.slice(end - len + 1, end + 1));
  return h === l ? 0 : (close[end] - l) / (h - l) - 0.5;
}
function atrSeries(bars, len = 14) {
  const tr = [], out = [];
  for (let i = 0; i < bars.length; i++) {
    const prevClose = i > 0 ? bars[i - 1].close : bars[i].close;
    tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prevClose), Math.abs(bars[i].low - prevClose)));
    if (i + 1 < len) out.push(null);
    else if (i + 1 === len) out.push(tr.slice(0, len).reduce((a, b) => a + b, 0) / len);
    else out.push((out[i - 1] * (len - 1) + tr[i]) / len); // Pine ta.atr uses Wilder RMA.
  }
  return out;
}
function pivotHighAt(src, end, left, right) {
  const pivot = end - right;
  if (pivot < left || end >= src.length) return null;
  const v = src[pivot];
  if (!finite(v)) return null;
  for (let j = pivot - left; j <= pivot + right; j++) {
    if (j === pivot || !finite(src[j])) continue;
    if (src[j] >= v) return null;
  }
  return { value: v, pivotIndex: pivot };
}
function pivotLowAt(src, end, left, right) {
  const pivot = end - right;
  if (pivot < left || end >= src.length) return null;
  const v = src[pivot];
  if (!finite(v)) return null;
  for (let j = pivot - left; j <= pivot + right; j++) {
    if (j === pivot || !finite(src[j])) continue;
    if (src[j] <= v) return null;
  }
  return { value: v, pivotIndex: pivot };
}
const HTF_WEIGHTS = Object.freeze({ M15: 0.10, H1: 0.15, H4: 0.25, D1: 0.30, W1: 0.20 });
const HTF_MINUTES = Object.freeze({ M15: 15, H1: 60, H4: 240, D1: 1440, W1: 10080 });
function htfCloseTime(bar, timeframe) {
  if (bar.close_time && finite(Date.parse(bar.close_time))) return Date.parse(bar.close_time);
  return Date.parse(bar.open_time) + HTF_MINUTES[timeframe] * 60_000;
}
function buildHtfAlignment(chartBars, chartZ, higherTimeframes = {}, options = {}) {
  const names = Object.keys(HTF_WEIGHTS);
  const closedOnly = options.gmi_closed_only !== false;
  const series = {};
  for (const tf of names) {
    const htfBars = Array.isArray(higherTimeframes[tf]) ? higherTimeframes[tf] : [];
    const closes = htfBars.map(b => b.close);
    series[tf] = { bars: htfBars, z: closes.map((_, i) => i < 50 ? null : kwwAt(closes, i, 50).z) };
  }
  return chartBars.map((chartBar, i) => {
    const chartTime = Date.parse(chartBar.open_time);
    const zByTf = {}, missingTimeframes = [];
    for (const tf of names) {
      const { bars, z } = series[tf];
      let selected = -1;
      const containing = bars.findIndex(b => {
        const start = Date.parse(b.open_time), end = htfCloseTime(b, tf);
        return finite(start) && finite(end) && start <= chartTime && chartTime < end;
      });
      if (containing >= 0) selected = closedOnly ? containing - 1 : containing;
      else {
        for (let j = 0; j < bars.length; j++) if (htfCloseTime(bars[j], tf) <= chartTime) selected = j;
      }
      const value = selected >= 0 ? z[selected] : null;
      zByTf[tf] = finite(value) ? value : null;
      if (!finite(value)) missingTimeframes.push(tf);
    }
    const globalZ = names.reduce((sum, tf) => sum + (finite(zByTf[tf]) ? zByTf[tf] : 0) * HTF_WEIGHTS[tf], 0);
    const z = chartZ[i];
    const alignmentCode = !finite(z) ? 0 : z > 0 && globalZ > 0 ? 1 : z < 0 && globalZ < 0 ? -1 : z === 0 || globalZ === 0 ? 0 : 2;
    return {
      mode: closedOnly ? "previous_closed_htf_bar" : "forming_htf_bar_repaint_risk",
      z_by_timeframe: zByTf,
      weighted_global_z: globalZ,
      alignment_code: alignmentCode,
      alignment_text: alignmentCode === 1 ? "ALIGNED BULLISH" : alignmentCode === -1 ? "ALIGNED BEARISH" : alignmentCode === 2 ? "DIRECTION CONFLICT" : "NEUTRAL / N/A",
      missing_timeframes: missingTimeframes,
      data_status: missingTimeframes.length ? "blocked_missing_or_warmup_htf_history" : "history_ready_for_shadow",
      trusted_evidence_allowed: false
    };
  });
}
/**
 * R38's bias target lifecycle (Pine The-Prophet-v7.02-R38 826-834, 994, 999, 1040-1061). The state is
 * { latched, lastHit, reached, dir }: the latched target, the level last hit in this bias, whether the latch was reached,
 * and the bias it belongs to.
 */
export const newBiasTarget = () => ({ latched: null, lastHit: null, reached: false, dir: 0 });
/** Pine 830-834: a change of bias direction resets everything. Mutates and returns `tp`. */
export function resetBiasTarget(tp, biasDir) {
  if (biasDir !== tp.dir) { tp.latched = null; tp.lastHit = null; tp.reached = false; tp.dir = biasDir; }
  return tp;
}
/** Pine 994/999: after a hit, a target at or beyond the hit level is excluded in the same bias (bull above, bear below). */
export const beyondLastHit = (side, price, lastHit) => lastHit === null || (side === 1 ? price > lastHit : price < lastHit);
/**
 * Pine 1040-1061, once per bar after the targets are chosen: the latch dies with its originating opposing OB; a confirmed
 * bar reaching it is a hit (recorded as lastHit); an empty latch takes the bar's raw target unless the context conflicts
 * or the bar hit. Mutates `tp`; returns whether this bar hit.
 */
export function stepBiasTarget(tp, { zones, raw, conflict, bar }) {
  if (tp.latched !== null && !zones.some((z) => ((tp.dir === 1 && z.dir === -1) || (tp.dir === -1 && z.dir === 1)) && tp.latched >= z.bottom && tp.latched <= z.top)) { tp.latched = null; tp.reached = false; }
  const justHit = bar.confirmed === true && tp.latched !== null && !tp.reached && ((tp.dir === 1 && bar.high >= tp.latched) || (tp.dir === -1 && bar.low <= tp.latched));
  if (justHit) { tp.lastHit = tp.latched; tp.latched = null; tp.reached = true; }
  const target = conflict ? null : raw;
  if (tp.latched === null && target !== null && !justHit && !conflict) { tp.latched = target; tp.reached = false; }
  return justHit;
}

function orderBlockEngine(bars, atr, er, volume, hasVolume, intensity, zScore, structure, confirmation, htfAlignment, options = {}) {
  const pivotLen = options.ob_length ?? 5;
  const maxActive = options.ob_max_active ?? 30;
  const maxAge = options.ob_max_age ?? 120;
  const maxDistanceAtr = options.key_level_max_distance_atr ?? 3.0;
  const minScore = options.key_level_min_score ?? 55.0;
  const touchLookback = options.key_level_touch_lookback ?? 40;
  const retestBandAtr = options.ob_retest_band_atr ?? 0.15;
  const maxZoneAtr = options.ob_zone_max_atr ?? 3.0;
  const mitigationBufferAtr = options.ob_mitigation_buffer_atr ?? 0.25;
  const highVolMultiplier = options.ob_high_volume_multiplier ?? 1.5;
  const dynamicVolume = options.ob_dynamic_volume !== false;
  const allowInside = options.ob_allow_inside !== false;
  const closeOnly = options.ob_mitigation === "Close";
  const stopBufferAtr = options.tm_stop_buffer_atr ?? 0.5;
  const rrMin = options.tm_rr_min ?? 2.0;
  const rrBasis = options.tm_rr_basis ?? "EDGE";
  const mintick = options.mintick ?? 0.01;
  const zones = [];
  let priorDirectionState = 0;
  // R38 target lifecycle: the bias target is latched until it is hit or its opposing OB dies; after a hit, targets at
  // or beyond the hit level are excluded in the same bias; all reset when the bias direction changes.
  const tp = newBiasTarget();
  return bars.map((bar, i) => {
    const atrNow = atr[i], currentVolume = volume[i];
    if (i >= pivotLen) {
      const recentHighs = bars.slice(i - pivotLen + 1, i + 1).map(b => b.high);
      const recentLows = bars.slice(i - pivotLen + 1, i + 1).map(b => b.low);
      if (bars[i - pivotLen].high > Math.max(...recentHighs)) priorDirectionState = 0;
      else if (bars[i - pivotLen].low < Math.min(...recentLows)) priorDirectionState = 1;
    }
    const volumePivot = pivotHighAt(volume, i, pivotLen, pivotLen);
    const newBull = bar.confirmed === true && volumePivot !== null && priorDirectionState === 1;
    const newBear = bar.confirmed === true && volumePivot !== null && priorDirectionState === 0;
    if ((newBull || newBear) && finite(atrNow)) {
      const pivotIndex = volumePivot.pivotIndex;
      const sourceBar = bars[pivotIndex], sourceAtr = finite(atr[pivotIndex]) ? atr[pivotIndex] : atrNow;
      const sourceMid = (sourceBar.high + sourceBar.low) / 2;
      const spanCap = Math.max(sourceAtr * maxZoneAtr, mintick);
      const dir = newBull ? 1 : -1;
      const top = dir === -1 ? sourceBar.high : Math.min(sourceMid, sourceBar.low + spanCap);
      const bottom = dir === -1 ? Math.max(sourceMid, sourceBar.high - spanCap) : sourceBar.low;
      const span = Math.max(top - bottom, mintick);
      const volumeSma = smaAt(volume, pivotIndex, 20);
      const sourceNoise = finite(er[pivotIndex]) ? 1 - er[pivotIndex] : 0;
      const adjustedMultiplier = dynamicVolume ? Math.max(1, highVolMultiplier * (1 - sourceNoise * 0.3)) : highVolMultiplier;
      const highVolume = volumeSma !== null && finite(volume[pivotIndex]) && volume[pivotIndex] > volumeSma * adjustedMultiplier;
      zones.unshift({
        dir, top, bottom, mid: (top + bottom) / 2, initialSpan: span,
        atrLocked: Math.max(sourceAtr, mintick), born: i, sourceIndex: pivotIndex, highVolume
      });
    }

    if (bar.confirmed === true) {
      for (let j = zones.length - 1; j >= 0; j--) {
        const z = zones[j];
        const allowUpdate = i > z.born;
        if (allowUpdate) {
          const buffer = Math.max(z.atrLocked * mitigationBufferAtr, 0);
          if (z.dir === -1 && bar.high > z.bottom && bar.low <= z.top) z.bottom = Math.min(z.top, Math.max(z.bottom, bar.high));
          else if (z.dir === 1 && bar.low < z.top && bar.high >= z.bottom) z.top = Math.max(z.bottom, Math.min(z.top, bar.low));
          z.mid = (z.top + z.bottom) / 2;
          const consumed = z.top - z.bottom <= mintick;
          const brokenWick = z.dir === -1 ? bar.high >= z.top : bar.low <= z.bottom;
          const brokenClose = z.dir === -1 ? bar.close > z.top + buffer : bar.close < z.bottom - buffer;
          const invalid = allowUpdate && (consumed || (closeOnly ? brokenClose : (brokenWick || brokenClose)));
          if (invalid || i - z.born > maxAge) zones.splice(j, 1);
        } else if (i - z.born > maxAge) zones.splice(j, 1);
      }
      for (const dir of [1, -1]) {
        let count = zones.filter(z => z.dir === dir).length;
        for (let j = zones.length - 1; j >= 0 && count > maxActive; j--) {
          if (zones[j].dir === dir) { zones.splice(j, 1); count--; }
        }
      }
    }

    const structureNow = structure[i];
    const bullFresh = structureNow.bull_structure_event_bar !== null && i - structureNow.bull_structure_event_bar <= (options.struct_fresh_bars ?? 6);
    const bearFresh = structureNow.bear_structure_event_bar !== null && i - structureNow.bear_structure_event_bar <= (options.struct_fresh_bars ?? 6);
    const alignment = htfAlignment[i].alignment_code;
    const macroBull = zScore[i] > 0, macroBear = zScore[i] < 0;
    const macroCycleConflict = (intensity[i] === 3 && macroBear) || (intensity[i] === -3 && macroBull);
    const pgCycleConflict = (intensity[i] === 3 && (alignment === -1 || alignment === 2)) || (intensity[i] === -3 && (alignment === 1 || alignment === 2));
    const contextConflict = macroCycleConflict || pgCycleConflict;
    const biasDir = intensity[i] === 3 ? 1 : intensity[i] === -3 ? -1 : 0;
    resetBiasTarget(tp, biasDir);
    const touchBand = finite(atrNow) ? atrNow * retestBandAtr : 0;
    let bestBuy = null, bestSell = null, bestBullTarget = null, bestBearTarget = null;
    let activeBull = 0, activeBear = 0;
    for (const z of zones) {
      const age = i - z.born;
      let touches = 0, lastTouchBack = -10000;
      for (let back = 1; back <= touchLookback; back++) {
        const k = i - back;
        if (k >= 0 && bars[k].low <= z.top + touchBand && bars[k].high >= z.bottom - touchBand) {
          if (back - lastTouchBack >= 3) { touches++; lastTouchBack = back; }
        }
      }
      const widthAtr = finite(atrNow) && atrNow > 0 ? (z.top - z.bottom) / Math.max(atrNow, mintick) : Infinity;
      const buyDistance = bar.close - z.top, sellDistance = z.bottom - bar.close;
      const score = (distance, structureFresh, cycleAligned, macroAligned, pgAligned) => {
        const safeAtr = Math.max(finite(atrNow) ? atrNow : mintick, mintick);
        const distanceScore = 25 * Math.max(0, 1 - Math.max(distance, 0) / (safeAtr * maxDistanceAtr));
        const ageScore = 20 * Math.max(0, 1 - age / Math.max(maxAge, 1));
        const retestScore = 15 * Math.min(touches, 3) / 3;
        const widthScore = 15 * Math.max(0, 1 - widthAtr / 3);
        return distanceScore + ageScore + retestScore + widthScore + (structureFresh ? 10 : 4) + (cycleAligned ? 5 : 0) + (macroAligned ? 5 : 0) + (pgAligned ? 5 : 0);
      };
      const entryEligible = z.dir === 1
        ? biasDir === 1 && bar.close > (allowInside ? z.mid : z.top) && bar.close - z.top <= (finite(atrNow) ? atrNow : 0) * maxDistanceAtr
        : biasDir === -1 && bar.close < (allowInside ? z.mid : z.bottom) && z.bottom - bar.close <= (finite(atrNow) ? atrNow : 0) * maxDistanceAtr;
      if (z.dir === 1) activeBull++; else activeBear++;
      if (entryEligible && z.dir === 1) {
        const s = score(buyDistance, bullFresh, intensity[i] === 3, macroBull, alignment === 1);
        if (!bestBuy || s > bestBuy.score) bestBuy = { level: z.mid, score: s, top: z.top, bottom: z.bottom, born: z.born };
      }
      if (entryEligible && z.dir === -1) {
        const s = score(sellDistance, bearFresh, intensity[i] === -3, macroBear, alignment === -1);
        if (!bestSell || s > bestSell.score) bestSell = { level: z.mid, score: s, top: z.top, bottom: z.bottom, born: z.born };
      }
      const targetScore = (distanceAtr) => 20 * Math.max(0, 1 - age / Math.max(maxAge, 1)) + 15 * Math.min(touches, 3) / 3 + 15 * Math.max(0, 1 - widthAtr / 3) + 25 * Math.max(0, 1 - Math.max(distanceAtr, 0) / 6);
      if (z.dir === -1 && intensity[i] === 3 && z.bottom > bar.close && beyondLastHit(1, z.bottom, tp.lastHit)) {
        const s = targetScore((z.bottom - bar.close) / Math.max(finite(atrNow) ? atrNow : mintick, mintick));
        if (!bestBullTarget || s > bestBullTarget.score) bestBullTarget = { price: z.bottom, score: s };
      }
      if (z.dir === 1 && intensity[i] === -3 && z.top < bar.close && beyondLastHit(-1, z.top, tp.lastHit)) {
        const s = targetScore((bar.close - z.top) / Math.max(finite(atrNow) ? atrNow : mintick, mintick));
        if (!bestBearTarget || s > bestBearTarget.score) bestBearTarget = { price: z.top, score: s };
      }
    }
    const tpRaw = intensity[i] === 3 ? (bestBullTarget ? bestBullTarget.price : null) : intensity[i] === -3 ? (bestBearTarget ? bestBearTarget.price : null) : null;
    const tpJustHit = stepBiasTarget(tp, { zones, raw: tpRaw, conflict: contextConflict, bar });
    const buyObPass = intensity[i] === 3 && bestBuy !== null && bestBuy.score >= minScore;
    const sellObPass = intensity[i] === -3 && bestSell !== null && bestSell.score >= minScore;
    const stopBuy = bestBuy ? bestBuy.bottom - (finite(atrNow) ? atrNow : 0) * stopBufferAtr : null;
    const stopSell = bestSell ? bestSell.top + (finite(atrNow) ? atrNow : 0) * stopBufferAtr : null;
    const buyRef = bestBuy ? (rrBasis === "EDGE" ? bestBuy.top : bestBuy.level) : null;
    const sellRef = bestSell ? (rrBasis === "EDGE" ? bestSell.bottom : bestSell.level) : null;
    const buyRisk = buyRef !== null && stopBuy !== null ? buyRef - stopBuy : null;
    const sellRisk = sellRef !== null && stopSell !== null ? stopSell - sellRef : null;
    const buyReward = bestBullTarget && buyRef !== null ? bestBullTarget.price - buyRef : null;
    const sellReward = bestBearTarget && sellRef !== null ? sellRef - bestBearTarget.price : null;
    const buyRR = buyRisk > 0 && buyReward > 0 ? buyReward / buyRisk : null;
    const sellRR = sellRisk > 0 && sellReward > 0 ? sellReward / sellRisk : null;
    const buyTradeReady = intensity[i] === 3 && !contextConflict && buyObPass && bestBullTarget !== null && buyRR !== null && buyRR >= rrMin;
    const sellTradeReady = intensity[i] === -3 && !contextConflict && sellObPass && bestBearTarget !== null && sellRR !== null && sellRR >= rrMin;
    return {
      active_bull_ob_count: activeBull, active_bear_ob_count: activeBear,
      best_buy_ob: bestBuy, best_sell_ob: bestSell,
      best_bullish_ob_target: bestBullTarget, best_bearish_ob_target: bestBearTarget,
      // The HUD's bias target (Pine bias_tp): the latched target, the level last hit in this bias, and whether this bar hit it.
      bias_tp: tp.latched, bias_tp_last_hit: tp.lastHit, bias_tp_just_hit: tpJustHit,
      ob_buy_candidate_available: buyObPass, ob_sell_candidate_available: sellObPass,
      ob_filter_status: intensity[i] === 3 ? (buyObPass ? "BULL OB PASS" : activeBull === 0 ? "BLOCK_NO_ACTIVE_BULL_OB" : "BLOCK_NO_QUALIFIED_BULL_OB") : intensity[i] === -3 ? (sellObPass ? "BEAR OB PASS" : activeBear === 0 ? "BLOCK_NO_ACTIVE_BEAR_OB" : "BLOCK_NO_QUALIFIED_BEAR_OB") : "BLOCK_TREND_UNRESOLVED",
      forecast_context_conflict: contextConflict,
      buy_stop_level: stopBuy, sell_stop_level: stopSell, buy_rr: buyRR, sell_rr: sellRR,
      buy_trade_ready: buyTradeReady, sell_trade_ready: sellTradeReady,
      buy_limit_level: buyTradeReady ? bestBuy.level : null, sell_limit_level: sellTradeReady ? bestSell.level : null,
      buy_target_level: buyTradeReady ? bestBullTarget.price : null, sell_target_level: sellTradeReady ? bestBearTarget.price : null,
      active_order_block_zones: i === bars.length - 1 ? zones.map(z => ({ ...z })) : undefined,
      calculation_scope: "R38_SOURCE_DERIVED_ORDER_BLOCK_RANKING_PARTIAL",
      parity_status: "not_proven", trusted_evidence_allowed: false
    };
  });
}
function structureStateMachine(bars, oscillator, volumeRatio, hasVolume, atr, options = {}) {
  const legacy = options.legacy_mode === true;
  const stateMaxAge = options.state_max_age ?? 50;
  const pivotLeft = options.pivot_left ?? 5, pivotRight = options.pivot_right ?? 2;
  const bodyFloorAtr = options.body_floor_atr ?? 0.10, wickBodyRatio = options.wick_body_ratio ?? 1.5;
  let lastPhValue = null, lastPricePh = null, lastPhIndex = null;
  let lastPlValue = null, lastPricePl = null, lastPlIndex = null;
  let dState = 0, bState = 0, stateBar = null, bullEventBar = null, bearEventBar = null, subtype = 0;
  const output = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i], osc = oscillator[i], prevOsc = i > 0 ? oscillator[i - 1] : null;
    const crossUp = finite(osc) && finite(prevOsc) && osc > 0 && prevOsc <= 0;
    const crossDown = finite(osc) && finite(prevOsc) && osc < 0 && prevOsc >= 0;
    let bearDiv = false, bullDiv = false, bearDivOriginBar = null, bearDivOriginValue = null, bullDivOriginBar = null, bullDivOriginValue = null;
    const ph = pivotHighAt(oscillator, i, pivotLeft, pivotRight);
    const pl = pivotLowAt(oscillator, i, pivotLeft, pivotRight);
    if ((crossUp || crossDown) && (Math.abs(dState) < 3 || !legacy)) {
      dState = 0; bState = 1;
      if (!legacy) { subtype = 0; stateBar = null; bullEventBar = null; bearEventBar = null; }
    }
    if (ph) {
      const pivotHigh = bars[ph.pivotIndex].high;
      if (lastPricePh !== null && pivotHigh > lastPricePh && lastPhValue !== null && ph.value < lastPhValue && ph.value > 0) {
        dState = -1; bState = 2; bearEventBar = i; bearDiv = true;
        bearDivOriginBar = lastPhIndex; bearDivOriginValue = lastPhValue;
        if (!legacy) bullEventBar = null;
      }
      lastPhValue = ph.value; lastPricePh = pivotHigh; lastPhIndex = ph.pivotIndex;
    }
    if (pl) {
      const pivotLow = bars[pl.pivotIndex].low;
      if (lastPricePl !== null && pivotLow < lastPricePl && lastPlValue !== null && pl.value > lastPlValue && pl.value < 0) {
        dState = 1; bState = 2; bullEventBar = i; bullDiv = true;
        bullDivOriginBar = lastPlIndex; bullDivOriginValue = lastPlValue;
        if (!legacy) bearEventBar = null;
      }
      lastPlValue = pl.value; lastPricePl = pivotLow; lastPlIndex = pl.pivotIndex;
    }
    const body = Math.abs(bar.close - bar.open);
    const lowerWick = Math.min(bar.open, bar.close) - bar.low;
    const upperWick = bar.high - Math.max(bar.open, bar.close);
    const effectiveBody = legacy ? body : Math.max(body, (finite(atr[i]) ? atr[i] : 0) * bodyFloorAtr);
    const bottomRejection = lowerWick > effectiveBody * wickBodyRatio;
    const topRejection = upperWick > effectiveBody * wickBodyRatio;
    const realVolume = legacy ? volumeRatio[i] > 1 : (hasVolume[i] && volumeRatio[i] > 1);
    if (dState === -1) {
      if (lastPricePh !== null && bar.close > lastPricePh) {
        if (topRejection || (legacy ? !realVolume : (hasVolume[i] && !realVolume))) {
          dState = 3; bState = -4; subtype = 1; bearEventBar = i;
          if (!legacy) bullEventBar = null;
        } else {
          dState = -3; bState = 3; subtype = 2; bullEventBar = i;
          if (!legacy) bearEventBar = null;
        }
        stateBar = i;
      } else if (i > 0 && bar.close < bars[i - 1].low && bar.close < bar.open) {
        bState = -3; bearEventBar = i;
        if (!legacy) bullEventBar = null;
      }
    }
    if (dState === 1) {
      if (lastPricePl !== null && bar.close < lastPricePl) {
        if (bottomRejection || (legacy ? !realVolume : (hasVolume[i] && !realVolume))) {
          dState = -3; bState = 3; subtype = 3; bullEventBar = i;
          if (!legacy) bearEventBar = null;
        } else {
          dState = 3; bState = -4; subtype = 4; bearEventBar = i;
          if (!legacy) bullEventBar = null;
        }
        stateBar = i;
      } else if (i > 0 && bar.close > bars[i - 1].high && bar.close > bar.open) {
        bState = 3; bullEventBar = i;
        if (!legacy) bearEventBar = null;
      }
    }
    if (!legacy && (dState === 3 || dState === -3) && stateBar !== null && i - stateBar > stateMaxAge) {
      dState = 0; bState = 1; subtype = 0; stateBar = null; bullEventBar = null; bearEventBar = null;
    }
    output.push({
      d_enc: dState, b_enc: bState, structure_state_bar: stateBar,
      bull_structure_event_bar: bullEventBar, bear_structure_event_bar: bearEventBar,
      subtype_code: subtype, oscillator_pivot_high: ph?.value ?? null, oscillator_pivot_low: pl?.value ?? null,
      bear_divergence_event: bearDiv, bull_divergence_event: bullDiv,
      bear_divergence_origin_bar: bearDivOriginBar, bear_divergence_origin_value: bearDivOriginValue,
      bull_divergence_origin_bar: bullDivOriginBar, bull_divergence_origin_value: bullDivOriginValue,
      last_price_pivot_high: lastPricePh, last_price_pivot_low: lastPricePl
    });
  }
  return output;
}
function confirmationGate(bars, fast, slow, zScore, volumeRatio, hasVolume, structure, intensity, options = {}) {
  const legacy = options.legacy_mode === true;
  const autoWindow = options.auto_window !== false;
  const timeframeMinutes = options.timeframe_minutes ?? 5;
  const confirmationWindow = options.confirmation_window ?? (autoWindow ? (timeframeMinutes <= 1 ? 5 : timeframeMinutes <= 5 ? 4 : 3) : 3);
  const freshBars = options.struct_fresh_bars ?? 6;
  let lastBuyIndex = null, lastSellIndex = null, buyMinZ = null, sellMaxZ = null;
  let buyPassBar = null, sellPassBar = null, buyHqBar = null, sellHqBar = null;
  return bars.map((bar, i) => {
    const confirmedBar = bar.confirmed === true;
    const buyCandidate = confirmedBar && crossover(fast, slow, i) && fast[i] < -0.15;
    const sellCandidate = confirmedBar && crossunder(fast, slow, i) && fast[i] > 0.15;
    if (buyCandidate) {
      lastBuyIndex = i; buyPassBar = null; buyHqBar = null;
      if (!legacy) { lastSellIndex = lastSellIndex; sellPassBar = null; sellHqBar = null; }
      buyMinZ = zScore[i];
      if (!legacy) sellMaxZ = null;
    }
    if (sellCandidate) {
      lastSellIndex = i; sellPassBar = null; sellHqBar = null;
      if (!legacy) { buyPassBar = null; buyHqBar = null; buyMinZ = null; }
      sellMaxZ = zScore[i];
    }
    const barsSinceBuy = lastBuyIndex === null ? null : i - lastBuyIndex;
    const barsSinceSell = lastSellIndex === null ? null : i - lastSellIndex;
    const hasBuy = barsSinceBuy !== null, hasSell = barsSinceSell !== null;
    const sellSupersedesBuy = hasSell && (!hasBuy || barsSinceSell < barsSinceBuy);
    const buySupersedesSell = hasBuy && (!hasSell || barsSinceBuy < barsSinceSell);
    const buyWindow = hasBuy && barsSinceBuy >= 0 && barsSinceBuy <= confirmationWindow && (legacy || !sellSupersedesBuy);
    const sellWindow = hasSell && barsSinceSell >= 0 && barsSinceSell <= confirmationWindow && (legacy || !buySupersedesSell);
    const st = structure[i];
    const bullFresh = st.bull_structure_event_bar !== null && i - st.bull_structure_event_bar <= freshBars;
    const bearFresh = st.bear_structure_event_bar !== null && i - st.bear_structure_event_bar <= freshBars;
    const freshBullDiv = st.d_enc === 1 && bullFresh;
    const freshBearDiv = st.d_enc === -1 && bearFresh;
    const freshBullSweep = st.d_enc === -3 && st.subtype_code === 3 && bullFresh;
    const freshBearSweep = st.d_enc === 3 && st.subtype_code === 1 && bearFresh;
    const bullishStructure = legacy
      ? ((st.b_enc === 3 || st.d_enc === 1 || (st.d_enc === -3 && st.subtype_code === 3)) && st.d_enc !== 3)
      : (bullFresh && (st.d_enc === 1 || (st.b_enc === 3 && st.d_enc !== 0) || (st.d_enc === -3 && (st.subtype_code === 3 || st.subtype_code === 2))));
    const bearishStructure = legacy
      ? ((st.b_enc === -3 || st.d_enc === -1 || (st.d_enc === 3 && st.subtype_code === 4)) && st.d_enc !== -3)
      : (bearFresh && (st.d_enc === -1 || (st.b_enc === -3 && st.d_enc !== 0) || (st.d_enc === 3 && (st.subtype_code === 1 || st.subtype_code === 4))));
    const prev = i > 0 ? bars[i - 1] : null;
    const bullPrice = !!prev && bar.close > bar.open && bar.close > prev.high;
    const bearPrice = !!prev && bar.close < bar.open && bar.close < prev.low;
    const bullEarlyPrice = !!prev && bar.close > bar.open && bar.close > prev.close;
    const bearEarlyPrice = !!prev && bar.close < bar.open && bar.close < prev.close;
    const isVolumeValid = legacy ? volumeRatio[i] >= 0.85 : (hasVolume[i] && volumeRatio[i] >= 0.85);
    const buyQualityPoints = (intensity[i] === 3 ? 1 : 0) + (zScore[i] > 0 ? 1 : 0) + (isVolumeValid ? 1 : 0);
    const sellQualityPoints = (intensity[i] === -3 ? 1 : 0) + (zScore[i] < 0 ? 1 : 0) + (isVolumeValid ? 1 : 0);
    const buyVolumePass = legacy ? buyQualityPoints >= 2 : (!hasVolume[i] || volumeRatio[i] >= 0.85);
    const sellVolumePass = legacy ? sellQualityPoints >= 2 : (!hasVolume[i] || volumeRatio[i] >= 0.85);
    if (buyWindow) buyMinZ = buyMinZ === null || !finite(buyMinZ) ? zScore[i] : Math.min(buyMinZ, zScore[i]);
    if (sellWindow) sellMaxZ = sellMaxZ === null || !finite(sellMaxZ) ? zScore[i] : Math.max(sellMaxZ, zScore[i]);
    const buyDepthPass = finite(buyMinZ) && buyMinZ <= -0.618;
    const sellDepthPass = finite(sellMaxZ) && sellMaxZ >= 0.618;
    const buyBase = confirmedBar && buyWindow && bullPrice && bullishStructure;
    const sellBase = confirmedBar && sellWindow && bearPrice && bearishStructure;
    const buyConfirmedRaw = buyBase && buyVolumePass;
    const sellConfirmedRaw = sellBase && sellVolumePass;
    const buyEarly = confirmedBar && buyWindow && bullEarlyPrice && bullishStructure && buyVolumePass && !buyConfirmedRaw;
    const sellEarly = confirmedBar && sellWindow && bearEarlyPrice && bearishStructure && sellVolumePass && !sellConfirmedRaw;
    const buyHighQualityRaw = legacy ? (buyBase && buyQualityPoints === 3) : (buyConfirmedRaw && hasVolume[i] && volumeRatio[i] >= 1.0 && buyDepthPass);
    const sellHighQualityRaw = legacy ? (sellBase && sellQualityPoints === 3) : (sellConfirmedRaw && hasVolume[i] && volumeRatio[i] >= 1.0 && sellDepthPass);
    if (buyConfirmedRaw && buyPassBar === null) buyPassBar = i;
    if (sellConfirmedRaw && sellPassBar === null) sellPassBar = i;
    if (buyConfirmedRaw && buyHighQualityRaw && buyHqBar === null) buyHqBar = i;
    if (sellConfirmedRaw && sellHighQualityRaw && sellHqBar === null) sellHqBar = i;
    return {
      confirmation_window: confirmationWindow,
      buy_candidate: buyCandidate, sell_candidate: sellCandidate,
      buy_window_active: buyWindow, sell_window_active: sellWindow,
      bullish_price_confirm: bullPrice, bearish_price_confirm: bearPrice,
      bullish_structure_confirm: bullishStructure, bearish_structure_confirm: bearishStructure,
      buy_volume_pass: buyVolumePass, sell_volume_pass: sellVolumePass,
      buy_depth_pass: buyDepthPass, sell_depth_pass: sellDepthPass,
      buy_early_confirmation: buyEarly, sell_early_confirmation: sellEarly,
      buy_confirmed: buyPassBar === i, sell_confirmed: sellPassBar === i,
      buy_high_quality: buyHqBar === i, sell_high_quality: sellHqBar === i,
      buy_passed_current_setup: buyPassBar !== null && lastBuyIndex !== null && buyPassBar >= lastBuyIndex,
      sell_passed_current_setup: sellPassBar !== null && lastSellIndex !== null && sellPassBar >= lastSellIndex,
      buy_min_z_in_window: buyMinZ, sell_max_z_in_window: sellMaxZ,
      gate_status: buyWindow ? (buyPassBar !== null && lastBuyIndex !== null && buyPassBar >= lastBuyIndex ? "BUY_CONFIRMED" : !bullPrice ? "BUY_WAIT_PRICE" : !bullishStructure ? "BUY_WAIT_STRUCTURE" : !buyVolumePass ? "BUY_WAIT_VOLUME" : "BUY_WAIT") : sellWindow ? (sellPassBar !== null && lastSellIndex !== null && sellPassBar >= lastSellIndex ? "SELL_CONFIRMED" : !bearPrice ? "SELL_WAIT_PRICE" : !bearishStructure ? "SELL_WAIT_STRUCTURE" : !sellVolumePass ? "SELL_WAIT_VOLUME" : "SELL_WAIT") : "NO_ACTIVE_SETUP"
    };
  });
}
function crossover(a, b, i) {
  return i > 0 && finite(a[i]) && finite(b[i]) && finite(a[i - 1]) && finite(b[i - 1]) && a[i] > b[i] && a[i - 1] <= b[i - 1];
}
function crossunder(a, b, i) {
  return i > 0 && finite(a[i]) && finite(b[i]) && finite(a[i - 1]) && finite(b[i - 1]) && a[i] < b[i] && a[i - 1] >= b[i - 1];
}

/**
 * Reproduces the source-defined Prophet oscillator sensors for a closed OHLCV
 * series. Outputs are a deterministic partial calculation, not a complete R38
 * signal/OB/risk engine. Callers must supply bars in chronological order.
 */
export function calculateProphetR38Core(bars, options = {}) {
  if (!Array.isArray(bars) || bars.length === 0) throw new TypeError("bars must be a non-empty chronological OHLCV array");
  for (const [i, b] of bars.entries()) {
    if (![b.open, b.high, b.low, b.close].every(finite) || b.high < Math.max(b.open, b.close) || b.low > Math.min(b.open, b.close) || b.high < b.low) {
      throw new TypeError(`invalid OHLC at index ${i}`);
    }
    if (b.volume !== null && b.volume !== undefined && (!finite(b.volume) || b.volume < 0)) throw new TypeError(`invalid volume at index ${i}`);
    if (i > 0 && finite(Date.parse(bars[i - 1].open_time)) && finite(Date.parse(b.open_time)) && Date.parse(bars[i - 1].open_time) >= Date.parse(b.open_time)) throw new TypeError("bars must be strictly chronological");
  }
  const fastLen = options.fast_len ?? 13, midLen = options.mid_len ?? 34, slowLen = options.slow_len ?? 55, smoothLen = options.smooth_len ?? 6;
  for (const [name, n] of Object.entries({ fast_len: fastLen, mid_len: midLen, slow_len: slowLen, smooth_len: smoothLen })) {
    if (!Number.isInteger(n) || n < 1) throw new TypeError(`${name} must be a positive integer`);
  }
  const close = values(bars, "close"), high = values(bars, "high"), low = values(bars, "low");
  const volume = bars.map((b) => finite(b.volume) ? b.volume : null);
  // Pine: has_volume = nz(ta.cum(nz(volume)), 0.0) > 0.0 — cumulative up to the
  // current bar only. A whole-series flag would leak future volume into early bars.
  let cumVolume = 0;
  const hasVolume = volume.map((v) => (cumVolume += finite(v) ? v : 0) > 0);
  const result = [];
  const atr = atrSeries(bars, 14);
  const raw = [], fast = [], slow = [], core = [], zScore = [], hurst = [], er = [], volAnom = [], volRatio = [];
  for (let i = 0; i < bars.length; i++) {
    const erNow = efficiencyAt(close, i, 14);
    const legacyAnom = volumeAnomalyAt(volume, i, 20);
    const ratio = prophetVolumeRatioAt(volume, i, 20);
    const useRatio = options.legacy_mode ? legacyAnom : ratio;
    const volumeFactor = finite(useRatio) ? Math.min(2.0, useRatio) : 1.0;
    const cf = cycleAt(close, high, low, i, fastLen);
    const cm = cycleAt(close, high, low, i, midLen);
    const cs = cycleAt(close, high, low, i, slowLen);
    const rawComp = cf === null || cm === null || cs === null ? null :
      (cf * volumeFactor * 0.5) + (cm * volumeFactor * 0.35) + (cs * volumeFactor * 0.15);
    raw.push(rawComp);
    er.push(erNow);
    volAnom.push(legacyAnom);
    volRatio.push(ratio);
    const kww = kwwAt(close, i, 50);
    zScore.push(kww.z);
    hurst.push(hurstAt(close, i, 100));
    fast.push(null); slow.push(null); core.push(null);
  }
  const baseFast = hmaSeries(raw, smoothLen);
  const chopFast = hmaSeries(raw, smoothLen * 2);
  const baseSlow = hmaSeries(raw, Math.round(smoothLen * 2.2));
  const chopSlow = hmaSeries(raw, Math.round(smoothLen * 2.2) * 2);
  const tensorCore = hmaSeries(raw, Math.round(smoothLen * 1.5));
  for (let i = 0; i < bars.length; i++) {
    if (er[i] !== null && baseFast[i] !== null && chopFast[i] !== null) fast[i] = baseFast[i] * er[i] + chopFast[i] * (1 - er[i]);
    if (er[i] !== null && baseSlow[i] !== null && chopSlow[i] !== null) slow[i] = baseSlow[i] * er[i] + chopSlow[i] * (1 - er[i]);
    core[i] = tensorCore[i];
  }
  const structure = structureStateMachine(bars, fast, volRatio, hasVolume, atr, options);
  const cycles = bars.map((_, i) => {
    const cf = cycleAt(close, high, low, i, fastLen), cm = cycleAt(close, high, low, i, midLen), cs = cycleAt(close, high, low, i, slowLen);
    return cf !== null && cm !== null && cs !== null && cf > 0 && cm > 0 && cs > 0 ? 3 : cf !== null && cm !== null && cs !== null && cf < 0 && cm < 0 && cs < 0 ? -3 : 0;
  });
  const confirmation = confirmationGate(bars, fast, slow, zScore, volRatio, hasVolume, structure, cycles, options);
  const htfAlignment = buildHtfAlignment(bars, zScore, options.higher_timeframes, options);
  const orderBlocks = orderBlockEngine(bars, atr, er, volume, hasVolume, cycles, zScore, structure, confirmation, htfAlignment, options);
  for (let i = 0; i < bars.length; i++) {
    const f = fast[i], s = slow[i];
    const buyCandidate = bars[i].confirmed === true && crossover(fast, slow, i) && f < -0.15;
    const sellCandidate = bars[i].confirmed === true && crossunder(fast, slow, i) && f > 0.15;
    const cycle = [cycleAt(close, high, low, i, fastLen), cycleAt(close, high, low, i, midLen), cycleAt(close, high, low, i, slowLen)];
    const intensity = cycle.every((x) => x !== null && x > 0) ? 3 : cycle.every((x) => x !== null && x < 0) ? -3 : 0;
    const d = { ...bars[i], index: i, structure: structure[i], confirmation: confirmation[i], htf_alignment: htfAlignment[i], order_blocks: orderBlocks[i], oscillator: { fast: f, slow: s, core: core[i], raw_composite: raw[i] }, sensors: { kww_zscore_50: zScore[i], hurst_rs_100: hurst[i], efficiency_ratio_14: er[i], volume_anomaly_20: volAnom[i], volume_ratio_20: volRatio[i], has_volume: hasVolume[i], atr14: atr[i], cycle_intensity: intensity }, events: { raw_buy_cross_candidate: buyCandidate, raw_sell_cross_candidate: sellCandidate }, calculation_scope: "R38_SOURCE_DERIVED_OSCILLATOR_STRUCTURE_CONFIRMATION_HTF_OB_PARTIAL", parity_status: "not_proven", trusted_evidence_allowed: false };
    result.push(d);
  }
  return {
    schema_version: "cryptophys.prophet-r38-core.v1",
    source: {
      path: "pinescript/ssot/The-Prophet-v7.02-R38.txt",
      source_git_blob_sha: "04deedcfbe09ec31379367c0388417ed499e508d",
      source_sha256: null,
      source_hash_status: "sha256_not_independently_verified",
      declared_version: "The Prophet v7.02 R38",
      imported_library: "cryptophys/CryptophysMizanLib/4"
    },
    implementation_scope: "oscillator sensors, divergence/structure state machine, adaptive confirmation gate, closed-bar HTF alignment diagnostic, source-derived OB zone lifecycle/ranking/RR trade-readiness calculation, and the bias target latching/TP-hit lifecycle; excludes complete position-management states and chart-rendering/alerts",
    history_requirements: { M5: 101, higher_timeframes: { M15: 51, H1: 51, H4: 51, D1: 51, W1: 51 }, chart_oscillator_slow_warmup: Math.max(slowLen, Math.round(smoothLen * 2.2) * 2) + Math.round(Math.sqrt(Math.round(smoothLen * 2.2) * 2)), kww_zscore_50: 50, efficiency_ratio_14: 15, volume_ratio_20: 21 },
    has_volume: hasVolume.length ? hasVolume[hasVolume.length - 1] : false,
    outputs: result
  };
}
