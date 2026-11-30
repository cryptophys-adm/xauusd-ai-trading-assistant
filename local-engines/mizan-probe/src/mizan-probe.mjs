// Local 15m port of Cryptophys Mizan Probe v1 (B26, MZ1).
// Mirrors pinescript/candidates/Cryptophys-Mizan-Probe.v1.txt and CryptophysMizanLib/4 exports
// bar-for-bar without modifying any existing frozen/SSOT files.
import { isNum, nz, sma, ema, stdev, highest, lowest } from "../../gmi/src/pine.mjs";
import { kwwCalc, hurstRsLast, entropyCalc, tdmProfileAt } from "../../gmi/src/mizan.mjs";
import { rsi, roc, macroPenalty } from "../../producer/src/macro-aether.mjs";
import { pineAtr, replayProphetR37ClosedBars } from "../../../src/prophet-r37-oscillator.mjs";

const H_QURAN = 2.0 - 2.0 / Math.sqrt(3.0);
const W_5M = 0.4018;
const W_15M = 0.3313;
const W_1H = 0.2001;
const W_4H = 0.0652;
const M15_WINDOW = 1000;

const round6 = (x) => (isNum(x) ? Math.round(x * 1e6) / 1e6 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const closedAt = (candles, closeMs) => (Array.isArray(candles) ? candles : []).filter((c) => Date.parse(c?.close_time ?? "") <= closeMs);

function phiWaveSeries(src, len = 55) {
  const sdSeries = stdev(src, len);
  return src.map((cur, t) => {
    if (!isNum(cur)) return null;
    const srcStd = Math.max(nz(sdSeries[t], 0), 0.0001);
    let dftSum = 0.0;
    for (let period = 7; period <= 55; period += 5) {
      if (period <= len) {
        let cosSum = 0.0;
        for (let i = 0; i < period; i++) {
          const val = t - i >= 0 && isNum(src[t - i]) ? src[t - i] : null;
          if (!isNum(val)) { cosSum = NaN; break; }
          cosSum += (val - cur) * Math.cos((2.0 * Math.PI * i) / period);
        }
        if (!Number.isFinite(cosSum)) return null;
        dftSum += cosSum / period;
      }
    }
    return clamp(dftSum / srcStd, -1.0, 1.0);
  });
}

function regimeScore(hurst) {
  if (!isNum(hurst)) return null;
  return Math.exp(-Math.pow(hurst - H_QURAN, 2) / (2.0 * Math.pow(0.30, 2)));
}

function oracleSignals(phiWave, zScore, regime) {
  if (!isNum(phiWave) || !isNum(zScore) || !isNum(regime)) return [false, false];
  let rawTrendBuy = phiWave >= 0.35 && regime >= 0.50;
  let rawTrendSell = phiWave <= -0.35 && regime >= 0.50;
  const rawRevBuy = zScore <= -1.5 && phiWave > -0.20;
  const rawRevSell = zScore >= 1.5 && phiWave < 0.20;
  if (zScore <= -0.618) rawTrendSell = false;
  if (zScore >= 0.618) rawTrendBuy = false;
  return [rawTrendBuy || rawRevBuy, rawTrendSell || rawRevSell];
}

function efficiencyRatioSeries(src, len = 14) {
  const absCh = src.map((v, i) => {
    if (!isNum(v)) return null;
    const prev = i > 0 && isNum(src[i - 1]) ? src[i - 1] : v;
    return Math.abs(v - prev);
  });
  return src.map((v, t) => {
    if (!isNum(v)) return null;
    const past = t - len >= 0 && isNum(src[t - len]) ? src[t - len] : v;
    const dirMove = Math.abs(v - past);
    let totalPath = 0.0;
    for (let k = 0; k < len; k++) {
      const idx = t - k;
      const c = idx >= 0 && isNum(absCh[idx]) ? absCh[idx] : 0.0;
      totalPath += c;
    }
    return totalPath === 0.0 ? 0.0 : dirMove / totalPath;
  });
}

const psiField = (rsiVal) => (nz(rsiVal, 50.0) - 50.0) / 50.0;

function gammaDilation(psiCur, psiPrev) {
  const v = Math.min(isNum(psiCur) && isNum(psiPrev) ? Math.abs(psiCur - psiPrev) : 0.0, 0.99);
  return 1.0 / Math.max(Math.sqrt(1.0 - v * v), 0.001);
}

function psiAdaptive(psiF, psiM, psiS, psiD, gammaF, gammaM, gammaS, gammaD, er) {
  const eff = Math.max(0.1, nz(er, 0));
  const pInvEff = Math.max(0.1, 1.0 - nz(er, 0));
  const aifF = Math.abs(psiF), aifM = Math.abs(psiM), aifS = Math.abs(psiS), aifD = Math.abs(psiD);
  const totalW = (aifF * eff) + (aifM * 1.0) + (aifS * pInvEff) + (aifD * 0.5 * pInvEff);
  const wF = totalW === 0 ? 0.25 : (aifF * eff) / totalW;
  const wM = totalW === 0 ? 0.25 : (aifM * 1.0) / totalW;
  const wS = totalW === 0 ? 0.25 : (aifS * pInvEff) / totalW;
  const wD = totalW === 0 ? 0.25 : (aifD * 0.5 * pInvEff) / totalW;
  const raw = (psiF * gammaF * wF) + (psiM * gammaM * wM) + (psiS * gammaS * wS) + (psiD * gammaD * wD);
  return clamp(raw, -1.0, 1.0);
}

function rhoPhase(psiF, psiM, psiS) {
  const spread = (Math.abs(psiF - psiM) + Math.abs(psiM - psiS) + Math.abs(psiF - psiS)) / 3.0;
  return clamp(1.0 - spread, 0.0, 1.0);
}

function mmlLiquiditySeries(vol, price, len = 20) {
  const turnover = vol.map((v, i) => (isNum(v) && isNum(price[i]) ? v * price[i] : null));
  const tAvg = sma(turnover, len);
  return turnover.map((tv, i) => {
    if (!isNum(tv) || !isNum(tAvg[i])) return null;
    return tAvg[i] === 0 ? 0.0 : Math.min(tv / tAvg[i], 2.0) / 2.0;
  });
}

function volAnomalyTensorSeries(vol, len = 20) {
  const volSma = sma(vol, len);
  return vol.map((v, i) => {
    if (!isNum(v)) return null;
    const avg = nz(volSma[i], v);
    const ratio = avg === 0 ? 1.0 : v / avg;
    return Math.max(1.0, Math.log(ratio + 1));
  });
}

function bosDetect(high, low, close, t, len = 20) {
  const hi = highest(high, len);
  const lo = lowest(low, len);
  if (t < 1 || !isNum(hi[t - 1]) || !isNum(lo[t - 1]) || !isNum(close[t])) return 0;
  return close[t] > hi[t - 1] ? 2 : close[t] < lo[t - 1] ? -2 : 0;
}

function sweepDetect(high, low, open, close, atr14, t, len = 20) {
  const hi = highest(high, len);
  const lo = lowest(low, len);
  if (t < 1 || !isNum(hi[t - 1]) || !isNum(lo[t - 1]) || !isNum(atr14[t])) return 0;
  const wickTop = high[t] - Math.max(open[t], close[t]);
  const wickBot = Math.min(open[t], close[t]) - low[t];
  const bearSweep = high[t] > hi[t - 1] && close[t] < hi[t - 1] && wickTop > atr14[t] * 0.30;
  const bullSweep = low[t] < lo[t - 1] && close[t] > lo[t - 1] && wickBot > atr14[t] * 0.30;
  return bearSweep ? -1 : bullSweep ? 1 : 0;
}

function lowestOffsetAt(arr, t, len = 365) {
  const count = Math.min(len, t + 1);
  if (count <= 0) return 0;
  let bestIdx = 0, bestVal = Infinity;
  for (let k = 0; k < count; k++) {
    const v = arr[t - k];
    if (isNum(v) && v < bestVal) { bestVal = v; bestIdx = k; }
  }
  return bestIdx;
}

function highestOffsetAt(arr, t, len = 365) {
  const count = Math.min(len, t + 1);
  if (count <= 0) return 0;
  let bestIdx = 0, bestVal = -Infinity;
  for (let k = 0; k < count; k++) {
    const v = arr[t - k];
    if (isNum(v) && v > bestVal) { bestVal = v; bestIdx = k; }
  }
  return bestIdx;
}

function markovWinRateSeries(oracleBuy, oracleSell, close, emaLen = 20) {
  const bullWin = close.map((c, i) => (i >= 10 && oracleBuy[i - 10] && c > nz(close[i - 10], c) ? 1.0 : 0.0));
  const bearWin = close.map((c, i) => (i >= 10 && oracleSell[i - 10] && c < nz(close[i - 10], c) ? 1.0 : 0.0));
  const emaBull = ema(bullWin, emaLen);
  const emaBear = ema(bearWin, emaLen);
  let mkBull = 0.50, mkBear = 0.50;
  for (let i = 0; i < close.length; i++) {
    if (i >= 10 && oracleBuy[i - 10] && isNum(emaBull[i])) mkBull = emaBull[i];
    if (i >= 10 && oracleSell[i - 10] && isNum(emaBear[i])) mkBear = emaBear[i];
  }
  return [mkBull, mkBear];
}

function recentPivotsAt(high, low, times, t, left = 10, right = 10) {
  let pl1 = null, ph1 = null;
  for (let i = 0; i <= t; i++) {
    const pIdx = i - right;
    if (pIdx >= left && i < high.length) {
      let isLow = true, isHigh = true;
      const pvL = low[pIdx], pvH = high[pIdx];
      for (let j = pIdx - left; j <= pIdx + right; j++) {
        if (j === pIdx) continue;
        if (!isNum(low[j]) || low[j] <= pvL) isLow = false;
        if (!isNum(high[j]) || high[j] >= pvH) isHigh = false;
      }
      if (isLow) pl1 = pvL;
      if (isHigh) ph1 = pvH;
    }
  }
  return [pl1, ph1];
}

function replayProbeFvgAndSmri({ open, high, low, close, volume, atr14 }) {
  const n = close.length;
  const volSma = sma(volume, 20);
  const bTgt = [], bMass = [], sTgt = [], sMass = [];
  const reservoir = [];
  let res = 0.0, fvgState = 0, fvgEdge = null;
  let lastQNet = 0.0, lastQUpPct = 50.0, lastQDnPct = 50.0;

  for (let i = 0; i < n; i++) {
    const a = atr14[i];
    const anom = i >= 1 && isNum(volume[i - 1])
      ? volume[i - 1] / Math.max(nz(volSma[i - 1], volume[i - 1]), 0.0001)
      : 1.0;
    const fvgBull = i >= 2 && low[i] > high[i - 2] && close[i - 1] > open[i - 1];
    const fvgBear = i >= 2 && high[i] < low[i - 2] && close[i - 1] < open[i - 1];

    if (fvgBull && anom >= 0.8 && isNum(a)) {
      bTgt.push(high[i - 2]);
      bMass.push(anom * ((low[i] - high[i - 2]) / Math.max(a, 0.0001)));
      if (bTgt.length > 20) { bTgt.shift(); bMass.shift(); }
    }
    if (fvgBear && anom >= 0.8 && isNum(a)) {
      sTgt.push(low[i - 2]);
      sMass.push(anom * ((low[i - 2] - high[i]) / Math.max(a, 0.0001)));
      if (sTgt.length > 20) { sTgt.shift(); sMass.shift(); }
    }

    let fvgIn = 0.0, fvgOut = 0.0;
    for (let k = bTgt.length - 1; k >= 0; k--) {
      if (low[i] <= bTgt[k]) {
        fvgIn += bMass[k];
        bTgt.splice(k, 1);
        bMass.splice(k, 1);
      } else {
        const decayed = bMass[k] * 0.995;
        if (decayed < 0.05) { bTgt.splice(k, 1); bMass.splice(k, 1); }
        else bMass[k] = decayed;
      }
    }
    for (let k = sTgt.length - 1; k >= 0; k--) {
      if (high[i] >= sTgt[k]) {
        fvgOut += sMass[k];
        sTgt.splice(k, 1);
        sMass.splice(k, 1);
      } else {
        const decayed = sMass[k] * 0.995;
        if (decayed < 0.05) { sTgt.splice(k, 1); sMass.splice(k, 1); }
        else sMass[k] = decayed;
      }
    }
    res = res * 0.995 + fvgIn - fvgOut;
    reservoir.push(res);

    let qUp = 0.0, qDn = 0.0;
    const c = close[i], safeAtr = Math.max(nz(a, 0), 0.0001);
    for (let k = 0; k < sTgt.length; k++) {
      if (sTgt[k] > c) qUp += sMass[k] / Math.pow(Math.max((sTgt[k] - c) / safeAtr, 0.1), 2);
    }
    for (let k = 0; k < bTgt.length; k++) {
      if (bTgt[k] < c) qDn += bMass[k] / Math.pow(Math.max((c - bTgt[k]) / safeAtr, 0.1), 2);
    }
    const qTotal = qUp + qDn;
    lastQNet = qTotal > 0 ? (qUp - qDn) / qTotal : 0.0;
    lastQUpPct = qTotal > 0 ? (qUp / qTotal) * 100.0 : 50.0;
    lastQDnPct = qTotal > 0 ? (qDn / qTotal) * 100.0 : 50.0;

    if (fvgBull) { fvgState = 1; fvgEdge = high[i - 2]; }
    else if (fvgBear) { fvgState = -1; fvgEdge = low[i - 2]; }
    else if ((fvgState === 1 && low[i] <= fvgEdge) || (fvgState === -1 && high[i] >= fvgEdge)) {
      fvgState = 0; fvgEdge = null;
    }
  }

  const resMax = highest(reservoir, 500), resMin = lowest(reservoir, 500);
  const rawSmri = reservoir.map((r, i) => {
    const hi = nz(resMax[i], r), lo = nz(resMin[i], r);
    return hi - lo === 0 ? 50.0 : ((r - lo) / Math.max(hi - lo, 0.0001)) * 100.0;
  });
  const smriEma = ema(rawSmri, 3);
  const smri = nz(smriEma.at(-1), rawSmri.at(-1));
  return { smri, q_net: lastQNet, q_up_pct: lastQUpPct, q_dn_pct: lastQDnPct, fvg_state: fvgState };
}

export function bayesianNetTick(priorEdge, markovMult, macroPen, rewardMult, breakBias, gravBonus, pocBonus, fvgBonus, singBonus, smrBias, divB) {
  return ((priorEdge * (Math.max(markovMult, 0.1) / 0.50)) * macroPen * rewardMult) +
    breakBias + gravBonus + pocBonus + fvgBonus + singBonus + smrBias + divB;
}

export function safeMode(entropyDyn, deltaPhi, rho, conf, noiseLvl) {
  return entropyDyn > 0.92 || (deltaPhi > 0.08 && rho < 0.50) || conf < 0.50 || noiseLvl > 0.85;
}

export function sniperOverride(netDecision, zScore, vetoBuy, vetoSell, inSafe) {
  let result = netDecision;
  if (!inSafe) {
    if (zScore <= -1.618 && !vetoBuy) result = Math.max(result, 0.60);
    else if (zScore <= -1.0 && !vetoBuy) result = Math.max(result, 0.30);
    else if (zScore <= -0.618 && !vetoBuy) { if (result > -0.50) result = Math.max(result, 0.15); }
    else if (zScore >= 1.618 && !vetoSell) result = Math.min(result, -0.60);
    else if (zScore >= 1.0 && !vetoSell) result = Math.min(result, -0.30);
    else if (zScore >= 0.618 && !vetoSell) { if (result < 0.50) result = Math.min(result, -0.15); }
  }
  return result;
}

export function actionCodeFromNet(netFinal) {
  if (!isNum(netFinal)) return 0;
  return netFinal > 0.50 ? 3 : netFinal > 0.25 ? 2 : netFinal > 0.10 ? 1 : netFinal < -0.50 ? -3 : netFinal < -0.25 ? -2 : netFinal < -0.10 ? -1 : 0;
}

function mtfSensorsAt(candles) {
  if (!candles?.length) return { z: null, hurst: 0.5, rsi14: null };
  const close = candles.map((b) => b.close);
  const { ma, sigma } = kwwCalc(close, 50);
  const t = close.length - 1;
  const z = isNum(close[t]) && isNum(ma[t]) && isNum(sigma[t]) ? (close[t] - ma[t]) / Math.max(sigma[t], 0.0001) : null;
  const hurst = hurstRsLast(close, 100);
  const r = rsi(close, 14);
  return { z, hurst, rsi14: r[t] ?? null };
}

/**
 * Pure: computes all Cryptophys Mizan Probe v1 fields plus `net_witness` (MZ1: Markov & dollar dials neutral,
 * s17 and s20 counted in vote, action_label never read) for the last closed 15m candle in `bundle`.
 */
export function computeMizanProbe(bundle, { mintick = 0.001 } = {}) {
  const m15 = (bundle?.timeframes?.M15?.candles || []).slice(-M15_WINDOW);
  if (m15.length < 2) return null;
  const t = m15.length - 1;
  const last = m15[t];
  const closeMs = Date.parse(last.close_time);
  const open = m15.map((b) => b.open);
  const high = m15.map((b) => b.high);
  const low = m15.map((b) => b.low);
  const close = m15.map((b) => b.close);
  const volume = m15.map((b) => (isNum(b.volume) ? b.volume : 0.0));
  const hlc3 = m15.map((b) => (b.high + b.low + b.close) / 3.0);
  const times = m15.map((b) => Date.parse(b.open_time));
  const atr14 = pineAtr(m15, 14);

  // Higher timeframes & external macro/gravity series (closed at or before M15 close).
  const m5Closed = closedAt(bundle?.timeframes?.M5?.candles, closeMs);
  const h1Closed = closedAt(bundle?.timeframes?.H1?.candles, closeMs);
  const h4Closed = closedAt(bundle?.timeframes?.H4?.candles, closeMs);
  const d1Closed = closedAt(bundle?.timeframes?.D1?.candles, closeMs);

  const s5 = mtfSensorsAt(m5Closed);
  const s1h = mtfSensorsAt(h1Closed);
  const sHtf = mtfSensorsAt(h4Closed);

  const oilBars = closedAt(bundle?.external_series?.["TVC:USOIL"]?.M15?.candles, closeMs);
  const dxyBars = closedAt(bundle?.external_series?.["TVC:DXY"]?.H4?.candles, closeMs);
  const usdtBars = closedAt(bundle?.external_series?.["CRYPTOCAP:USDT"]?.H4?.candles, closeMs);

  const rsiOil = oilBars.length >= 15 ? rsi(oilBars.map((b) => b.close), 14).at(-1) : null;
  const dxyCloses = dxyBars.map((b) => b.close);
  const rsiDxy = dxyCloses.length >= 15 ? rsi(dxyCloses, 14).at(-1) : null;
  const rocDxy = dxyCloses.length >= 15 ? roc(dxyCloses, 14).at(-1) : null;
  const usdtCloses = usdtBars.map((b) => b.close);
  const rocUsdt = usdtCloses.length >= 15 ? roc(usdtCloses, 14).at(-1) : null;

  // Core chart statistical stack
  const { ma, sigma } = kwwCalc(close, 50);
  const zKwwArr = close.map((c, i) => (isNum(c) && isNum(ma[i]) && isNum(sigma[i]) ? (c - ma[i]) / Math.max(sigma[i], 0.0001) : null));
  const zKww = zKwwArr[t];
  const hurst = hurstRsLast(close, 100);
  const entropyArr = entropyCalc(close, 50);
  const entropy = entropyArr[t];
  const phiWaveArr = phiWaveSeries(close, 55);
  const phiWave = phiWaveArr[t];
  const regime = regimeScore(hurst);

  // s4 Oracle signals series (for Markov history)
  const oracleBuyArr = new Array(m15.length).fill(false);
  const oracleSellArr = new Array(m15.length).fill(false);
  for (let i = 0; i < m15.length; i++) {
    const hAt = i === t ? hurst : hurstRsLast(close.slice(0, i + 1), 100);
    const [ob, os] = oracleSignals(phiWaveArr[i], zKwwArr[i], regimeScore(hAt));
    oracleBuyArr[i] = ob;
    oracleSellArr[i] = os;
  }
  const oracleBuy = oracleBuyArr[t], oracleSell = oracleSellArr[t];
  const oracleCode = oracleBuy && oracleSell ? 2 : oracleBuy ? 1 : oracleSell ? -1 : 0;

  // s5 MTF tensor
  const mtfH = (nz(s5.hurst, 0.5) * W_5M) + (nz(hurst, 0.5) * W_15M) + (nz(s1h.hurst, 0.5) * W_1H) + (nz(sHtf.hurst, 0.5) * W_4H);
  const mtfZ = (nz(s5.z, 0.0) * W_5M) + (nz(zKww, 0.0) * W_15M) + (nz(s1h.z, 0.0) * W_1H) + (nz(sHtf.z, 0.0) * W_4H);
  const dimScore = Math.exp(-nz(entropy, 0)) * (Math.abs(mtfZ) > 1.0 ? 1.0 : 0.5);
  const truePhi = dimScore * mtfH * nz(regime, 0.5);
  const phiTensor = Math.pow(Math.max(truePhi, 0), 1.0 / 3.0);
  const prevDimScore = t >= 1 ? Math.exp(-nz(entropyArr[t - 1], 0)) * (Math.abs(mtfZ) > 1.0 ? 1.0 : 0.5) : dimScore;
  const prevPhiTensor = Math.pow(Math.max(prevDimScore * mtfH * nz(regime, 0.5), 0), 1.0 / 3.0);
  const risk = (nz(entropy, 0) * 0.40) + (Math.min(Math.abs(nz(zKww, 0)) / 1.618, 1.0) * 0.40) + ((1.0 - nz(regime, 0.5)) * 0.20);

  // s11 Psi engine
  const rsiFast = rsi(close, 7), rsiMid = rsi(close, 14), rsiSlow = rsi(close, 21);
  const psiF = psiField(rsiFast[t]), psiFPrev = psiField(rsiFast[t - 1]);
  const psiM = psiField(rsiMid[t]), psiMPrev = psiField(rsiMid[t - 1]);
  const psiS = psiField(rsiSlow[t]), psiSPrev = psiField(rsiSlow[t - 1]);
  const rsiHtfArr = h4Closed.length >= 15 ? rsi(h4Closed.map((b) => b.close), 14) : [];
  const psiD = psiField(rsiHtfArr.at(-1)), psiDPrev = psiField(rsiHtfArr.at(-2));
  const gammaF = gammaDilation(psiF, psiFPrev), gammaM = gammaDilation(psiM, psiMPrev), gammaS = gammaDilation(psiS, psiSPrev), gammaD = gammaDilation(psiD, psiDPrev);
  const erArr = efficiencyRatioSeries(close, 14);
  const er = nz(erArr[t], 0.0);
  const psiAd = psiAdaptive(psiF, psiM, psiS, psiD, gammaF, gammaM, gammaS, gammaD, er);
  const rho = rhoPhase(psiF, psiM, psiS);

  // s12-s14 Gravity, MML, entropy, confidence, zone
  const gravity = (psiField(rsiOil) * 0.618) + (psiField(rsiDxy) * 0.382);
  const mmlArr = mmlLiquiditySeries(volume, close, 20);
  const mml = nz(mmlArr[t], 0.0);
  const entDyn = ((Math.abs(psiF - psiM) + Math.abs(psiM - psiS) + Math.abs(psiF - psiS)) / 3.0) * 0.75 + (Math.abs(mml - 0.5) * 0.25);
  const volT = nz(volAnomalyTensorSeries(volume, 20)[t], 1.0);
  const noise = clamp(((1.0 - er) * 0.60) + (entDyn * 0.40), 0.0, 1.0);
  const conf = clamp((rho * 0.30) + ((1.0 - entDyn) * 0.30) + (Math.abs(psiAd) * 0.20) + (mml * 0.20), 0.0, 1.0);
  const zone = conf < 0.15 ? 0 : conf < 0.30 ? 1 : conf < 0.50 ? 2 : conf < 0.70 ? 3 : conf < 0.85 ? 4 : 5;

  // s15-s16 Structure & macro trendline
  const bos = bosDetect(high, low, close, t, 20);
  const sweep = sweepDetect(high, low, open, close, atr14, t, 20);
  const extLo = lowestOffsetAt(low, t, 365);
  const extHi = highestOffsetAt(high, t, 365);
  let macroTl = null;
  if (d1Closed.length >= 2) {
    const dHighs = d1Closed.map((b) => b.high), dLows = d1Closed.map((b) => b.low), dTimes = d1Closed.map((b) => Date.parse(b.open_time));
    const dtLast = d1Closed.length - 1;
    const dLoOff = lowestOffsetAt(dLows, dtLast, 365), dHiOff = highestOffsetAt(dHighs, dtLast, 365);
    const dLowP = dLows[dtLast - dLoOff], dLowT = dTimes[dtLast - dLoOff];
    const dHighP = dHighs[dtLast - dHiOff], dHighT = dTimes[dtLast - dHiOff];
    if (isNum(dLowP) && isNum(dHighP) && isNum(dLowT) && isNum(dHighT) && dHighT !== dLowT) {
      const slope = (dHighP - dLowP) / (dHighT - dLowT);
      macroTl = dLowP + slope * (times[t] - dLowT);
    }
  }

  // s9, s8, s10, s21 FVG + SMRI + Q-gravity + trap
  const fvgRes = replayProbeFvgAndSmri({ open, high, low, close, volume, atr14 });
  const bullTrap = fvgRes.fvg_state === 1 && fvgRes.smri <= 20.0;
  const bearTrap = fvgRes.fvg_state === -1 && fvgRes.smri >= 80.0;
  const trapCode = bullTrap ? 1 : bearTrap ? -1 : 0;

  // s18 Divergence bonus via shared Prophet structure core
  let divB = 0.0;
  if (m15.length >= 60) {
    const r37 = replayProphetR37ClosedBars(
      m15.map((b, i) => ({ bar_index: i, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })),
      { mintick }
    );
    let sinceBull = 1000, sinceBear = 1000;
    for (let i = r37.structure.length - 1; i >= 0; i--) {
      if (sinceBull === 1000 && r37.structure[i].bull_div_event) sinceBull = r37.structure.length - 1 - i;
      if (sinceBear === 1000 && r37.structure[i].bear_div_event) sinceBear = r37.structure.length - 1 - i;
      if (sinceBull !== 1000 && sinceBear !== 1000) break;
    }
    if (sinceBull <= 10) divB = 0.40;
    else if (sinceBear <= 10) divB = -0.40;
  }

  // s22 Markov, s20 Bayesian net, s19 Energy & pivots, TDM POC bonus
  const [mkBull, mkBear] = markovWinRateSeries(oracleBuyArr, oracleSellArr, close, 20);
  const macroPen = macroPenalty(nz(rocDxy, 0) > 0, nz(rocUsdt, 0) > 0);
  const oracleSide = (oracleBuy ? 1.0 : 0.0) - (oracleSell ? 1.0 : 0.0);
  const priorEdge = clamp(0.5 * psiAd + 0.5 * oracleSide * phiTensor, -1.0, 1.0);
  const markovMult = priorEdge > 0 ? mkBull : priorEdge < 0 ? mkBear : 0.5;

  const gammaRes = ((gammaF + gammaM + gammaS + gammaD) / 4.0) - 1.0;
  const energy = (Math.abs(psiAd) * rho * mml) / Math.max(entDyn, 0.05);
  const [pivLow, pivHigh] = recentPivotsAt(high, low, times, t, 10, 10);
  const curAtr = nz(atr14[t], mintick);
  let projTp = null, projSl = null;
  if (isNum(pivHigh) && isNum(pivLow)) {
    const stateRange = Math.max(pivHigh - pivLow, curAtr) * Math.max(markovMult, 0.50);
    const baseTp = pivHigh + stateRange;
    const tpMod = 1.0 + (0.05 * (1.0 - entDyn));
    projTp = close[t] + Math.max(baseTp - close[t], mintick) * tpMod;
    const slMod = 1.0 - (0.03 * entDyn);
    projSl = close[t] - Math.max(close[t] - pivLow, mintick) * slMod;
  }

  const tdm = tdmProfileAt({ high, low, volume, hlc3, entropy: entropyArr, close, atr: atr14 }, t, 300, 40, mintick);
  const pocBonus = isNum(tdm.val) && close[t] < tdm.val ? 0.05 : isNum(tdm.vah) && close[t] > tdm.vah ? -0.05 : 0.0;
  const rewardMult = 0.5 + Math.min(energy, 1.0);
  const breakBias = 0.05 * bos + 0.10 * sweep;
  const gravBonus = 0.15 * fvgRes.q_net;
  const fvgBonus = 0.10 * fvgRes.fvg_state;
  const singBonus = phiTensor >= 0.618 ? 0.10 * Math.sign(nz(phiWave, 0)) : 0.0;
  const smrBias = fvgRes.smri >= 85.0 ? 0.10 : fvgRes.smri <= 15.0 ? -0.10 : 0.0;

  const netRaw = bayesianNetTick(priorEdge, markovMult, macroPen, rewardMult, breakBias, gravBonus, pocBonus, fvgBonus, singBonus, smrBias, divB);
  const netCore = bayesianNetTick(priorEdge, markovMult, macroPen, rewardMult, breakBias, 0.0, pocBonus, 0.0, singBonus, 0.0, divB);

  // s17 guardrails
  const deltaPhi = Math.abs(phiTensor - prevPhiTensor);
  const inSafe = safeMode(entDyn, deltaPhi, rho, conf, noise);
  const vetoBuy = fvgRes.q_dn_pct >= 90.0;
  const vetoSell = fvgRes.q_up_pct >= 90.0;
  const vetoCode = vetoBuy && vetoSell ? 2 : vetoBuy ? 1 : vetoSell ? -1 : 0;
  const netFinal = sniperOverride(netRaw, nz(zKww, 0), vetoBuy, vetoSell, inSafe);
  const actionCode = actionCodeFromNet(netFinal);

  // MZ1 Neutral Witness: Markov dial neutral (0.5 -> 1x) and dollar/macro dial neutral (1.0 -> 1x),
  // with s17 guardrails & s20 bayesian tick counted in the vote. Never reads action_label.
  const netNeutral = bayesianNetTick(priorEdge, 0.5, 1.0, rewardMult, breakBias, gravBonus, pocBonus, fvgBonus, singBonus, smrBias, divB);
  const netWitness = sniperOverride(netNeutral, nz(zKww, 0), vetoBuy, vetoSell, inSafe);

  const probeFields = {
    // probe_mizan_core
    z: round6(zKww), hurst: round6(hurst), entropy: round6(entropy), phi_wave: round6(phiWave),
    regime: round6(regime), oracle: oracleCode, er: round6(er), psi_ad: round6(psiAd),
    rho: round6(rho), ent_dyn: round6(entDyn), mml: round6(mml), noise: round6(noise),
    vol_t: round6(volT), conf: round6(conf), zone, risk: round6(risk),
    // probe_mizan_mtf
    mtf_h: round6(mtfH), mtf_z: round6(mtfZ), true_phi: round6(truePhi), phi_t: round6(phiTensor),
    psi_d: round6(psiD), gravity: round6(gravity), roc_dxy: round6(rocDxy), roc_usdt: round6(rocUsdt),
    macro: round6(macroPen),
    // probe_mizan_decision
    prior_edge: round6(priorEdge), markov: round6(markovMult), reward: round6(rewardMult),
    break_bias: round6(breakBias), grav_bonus: round6(gravBonus), poc_bonus: round6(pocBonus),
    fvg_bonus: round6(fvgBonus), sing_bonus: round6(singBonus), smr_bias: round6(smrBias),
    div_bonus: round6(divB), net_raw: round6(netRaw), net_core: round6(netCore),
    net_final: round6(netFinal), action_code: actionCode, safe: inSafe ? 1 : 0, veto: vetoCode,
    // probe_mizan_state
    bos, sweep, trap: trapCode, fvg: fvgRes.fvg_state, smri: round6(fvgRes.smri),
    q_net: round6(fvgRes.q_net), energy: round6(energy), ext_lo: extLo, ext_hi: extHi,
    tp: round6(projTp), sl: round6(projSl), macro_tl: round6(macroTl),
    // probe_mizan_witness (prior_edge already included above)
    net_witness: round6(netWitness)
  };

  return {
    open_time: last.open_time,
    close_time: last.close_time,
    candle: { o: open[t], h: high[t], l: low[t], c: close[t], volume: volume[t] },
    comparable: { probe_mizan_hud: probeFields }
  };
}
