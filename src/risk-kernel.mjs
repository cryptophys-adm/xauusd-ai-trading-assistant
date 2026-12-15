// Unified Institutional Risk Kernel & Realistic TCA Parity (src/risk-kernel.mjs)
// Pure ES module outside ENGINE_CODE (preserves ENGINE_CODE_HASH / ENGINE_BEHAVIOUR_HASH).
// Provides:
//   1. Open Exposure & Naked-SL Audit across all positions (Omega + manual/external)
//   2. Cornish-Fisher Value-at-Risk (VaR) & Expected Shortfall (CVaR)
//   3. Quarter-Kelly + Volatility-Targeted + Drawdown Risk Throttle
//   4. Realistic Post-Cost TCA Summary & Signal-vs-Broker Parity Attribution

import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts } from "./quant-cost-model.mjs";

export const RISK_KERNEL_VERSION = "cryptophys.risk-kernel.v1";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Pure: audits all open positions (Omega-managed and manual/external) for stop-loss protection,
 * notional exposure, and equity-at-risk. Any position missing a valid directional stop loss
 * receives `unprotected: true` (`severity: "critical"`) and an advisory 2*ATR failsafe SL.
 */
export function auditOpenExposure(positions, { equity = 0, atr1h = null, contractSize = 100 } = {}) {
  const list = Array.isArray(positions) ? positions : [];
  // No assumed ATR: without a real 1H ATR there is no advisory failsafe stop (null).
  const atr = isNum(atr1h) && atr1h > 0 ? atr1h : null;
  const cSize = isNum(contractSize) && contractSize > 0 ? contractSize : 100;
  const eq = isNum(equity) && equity > 0 ? equity : 0;

  let netLots = 0;
  let grossLots = 0;
  let protectedRiskUsd = 0;
  let unprotectedCount = 0;
  let manualCount = 0;
  let totalNotionalUsd = 0;

  const audited = list.map((p) => {
    const sideRaw = String(p?.side ?? p?.type ?? "").toUpperCase();
    const dir = sideRaw === "BUY" || sideRaw === "LONG" || p?.type === 0 ? 1 : sideRaw === "SELL" || sideRaw === "SHORT" || p?.type === 1 ? -1 : 0;
    const lots = isNum(Number(p?.lots ?? p?.volume)) && Number(p?.lots ?? p?.volume) > 0 ? Number(p?.lots ?? p?.volume) : 0;
    const entry = Number(p?.entry ?? p?.open_price ?? p?.price_open);
    const sl = Number(p?.stop_loss ?? p?.sl);
    const tp = Number(p?.take_profit ?? p?.tp);
    const cur = Number(p?.current ?? p?.price_current ?? entry);
    const refPx = isNum(cur) && cur > 0 ? cur : (isNum(entry) && entry > 0 ? entry : 0);

    const hasSl = isNum(sl) && sl > 0;
    const wrongSideSl = hasSl && isNum(entry) && dir !== 0 && ((dir > 0 && sl >= entry) || (dir < 0 && sl <= entry));
    const unprotected = !hasSl || wrongSideSl;

    if (dir !== 0) netLots += dir * lots;
    grossLots += lots;
    const usdPerDollar = lots * cSize;
    const notionalUsd = refPx * usdPerDollar;
    totalNotionalUsd += notionalUsd;

    const isManual = String(p?.source ?? "").toLowerCase() === "manual" || String(p?.source ?? "").toLowerCase() === "external" || Number(p?.magic) === 0;
    if (isManual) manualCount += 1;

    let riskUsd = null;
    if (!unprotected && isNum(entry)) {
      riskUsd = Math.abs(entry - sl) * usdPerDollar;
      protectedRiskUsd += riskUsd;
    } else if (unprotected) {
      unprotectedCount += 1;
    }

    const failsafeBase = isNum(entry) && entry > 0 ? entry : refPx;
    const failsafeSl = dir !== 0 && failsafeBase > 0 && atr != null ? r2(failsafeBase - dir * 2 * atr) : null;

    return {
      ticket: p?.ticket ?? p?.id ?? null,
      side: dir > 0 ? "BUY" : dir < 0 ? "SELL" : "UNKNOWN",
      source: p?.source ?? (isManual ? "manual" : "omega"),
      lots: r4(lots),
      entry: isNum(entry) ? r2(entry) : null,
      stop_loss: hasSl ? r2(sl) : null,
      take_profit: isNum(tp) && tp > 0 ? r2(tp) : null,
      unprotected,
      severity: unprotected ? "critical" : "ok",
      reason: !hasSl ? "missing_stop_loss" : wrongSideSl ? "wrong_side_stop_loss" : null,
      usd_per_dollar_move: r2(usdPerDollar),
      notional_usd: r2(notionalUsd),
      protected_risk_usd: r2(riskUsd),
      advisory_failsafe_sl: failsafeSl
    };
  });

  return {
    positions_count: audited.length,
    manual_count: manualCount,
    unprotected_count: unprotectedCount,
    net_lots: r4(netLots),
    gross_lots: r4(grossLots),
    total_notional_usd: r2(totalNotionalUsd),
    protected_risk_usd: r2(protectedRiskUsd),
    protected_risk_pct: eq > 0 ? r2((protectedRiskUsd / eq) * 100) : null,
    leverage: eq > 0 ? r2(totalNotionalUsd / eq) : null,
    status: unprotectedCount > 0 ? "critical_unprotected" : audited.length > 0 ? "protected" : "flat",
    positions: audited
  };
}

/**
 * Pure: Cornish-Fisher Value-at-Risk and analytical tail Expected Shortfall (CVaR)
 * for a given net gold lot exposure over `horizonHours`. Nothing is assumed for a missing input: without a 1H ATR the
 * result is null; without a price the notional is null; without an equity the percentages are null.
 */
export function computeVarCvar({
  netLots = 0,
  price = null,
  equity = null,
  atr1h = null,
  contractSize = 100,
  horizonHours = 24,
  skew = -0.35,
  excessKurtosis = 2.5
} = {}) {
  const absLots = Math.abs(Number(netLots) || 0);
  if (!(isNum(atr1h) && atr1h > 0)) return null;
  const atr = atr1h;
  const cSize = isNum(contractSize) && contractSize > 0 ? contractSize : 100;
  const h = isNum(horizonHours) && horizonHours > 0 ? horizonHours : 24;
  const eq = isNum(equity) && equity > 0 ? equity : 0;

  // Approximate hourly standard deviation of price from 1H ATR (ATR ≈ 1.25 * sigma for normal/fat-tailed FX/gold bars).
  const sigma1hPrice = atr / 1.25;
  const sigmaHorizonUsd = absLots * cSize * sigma1hPrice * Math.sqrt(h);

  const cfZ = (z) => {
    const s = Number(skew) || 0;
    const k = Number(excessKurtosis) || 0;
    const z2 = z * z;
    return z + ((z2 - 1) * s) / 6 + ((z * (z2 - 3)) * k) / 24 - (((2 * z2 - 5) * z) * s * s) / 36;
  };

  const z95 = 1.6448536;
  const z99 = 2.3263479;
  const cf95 = Math.max(z95, cfZ(z95));
  const cf99 = Math.max(z99, cfZ(z99));

  // Analytical Gaussian Expected Shortfall multiplier phi(z) / (1 - alpha), scaled by Cornish-Fisher tail ratio.
  const phi = (z) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  const esScale95 = (phi(z95) / 0.05) * (cf95 / z95);
  const esScale99 = (phi(z99) / 0.01) * (cf99 / z99);

  const var95Usd = sigmaHorizonUsd * cf95;
  const cvar95Usd = sigmaHorizonUsd * esScale95;
  const var99Usd = sigmaHorizonUsd * cf99;
  const cvar99Usd = sigmaHorizonUsd * esScale99;

  return {
    horizon_hours: h,
    net_lots: r4(Number(netLots) || 0),
    notional_usd: isNum(price) && price > 0 ? r2(absLots * cSize * price) : null,
    sigma_horizon_usd: r2(sigmaHorizonUsd),
    var_95_usd: r2(var95Usd),
    var_95_pct: eq > 0 ? r2((var95Usd / eq) * 100) : null,
    cvar_95_usd: r2(cvar95Usd),
    cvar_95_pct: eq > 0 ? r2((cvar95Usd / eq) * 100) : null,
    var_99_usd: r2(var99Usd),
    var_99_pct: eq > 0 ? r2((var99Usd / eq) * 100) : null,
    cvar_99_usd: r2(cvar99Usd),
    cvar_99_pct: eq > 0 ? r2((cvar99Usd / eq) * 100) : null
  };
}

/**
 * Pure: Quarter-Kelly + Volatility-Targeting + Progressive Drawdown Circuit Breaker. Nothing is assumed for a missing
 * input: without a win probability or a payoff the result is null; without both ATRs there is no volatility scaling
 * (vol_scale null, the Kelly and drawdown terms alone).
 */
export function computeRiskThrottle({
  calibratedProb = null,
  payoffR = null,
  currentDrawdownPct = 0,
  maxDrawdownPct = 10,
  currentAtr = null,
  baselineAtr = null,
  baseRiskPct = 1.0
} = {}) {
  if (!isNum(calibratedProb) || !(isNum(payoffR) && payoffR > 0)) return null;
  const p = clamp(calibratedProb, 0.01, 0.99);
  const b = payoffR;
  const dd = Math.max(0, Number(currentDrawdownPct) || 0);
  const maxDd = isNum(maxDrawdownPct) && maxDrawdownPct > 0 ? maxDrawdownPct : 10;
  const volKnown = isNum(currentAtr) && currentAtr > 0 && isNum(baselineAtr) && baselineAtr > 0;
  const base = isNum(baseRiskPct) && baseRiskPct > 0 ? baseRiskPct : 1.0;

  const kellyFull = (p * b - (1 - p)) / b;
  const kellyQuarter = Math.max(0, 0.25 * kellyFull) * 100; // in %
  const kellyCapped = Math.min(base, kellyQuarter);

  const volScale = volKnown ? clamp(baselineAtr / currentAtr, 0.5, 1.25) : 1;

  const ddRatio = dd / maxDd;
  let ddThrottle = 1.0;
  let state = "normal";
  let reason = "within risk limits";
  if (ddRatio >= 0.85) {
    ddThrottle = 0.0;
    state = "halted";
    reason = `drawdown ${r2(dd)}% reached >=85% of max ${r2(maxDd)}% limit`;
  } else if (ddRatio >= 0.60) {
    ddThrottle = 0.35;
    state = "throttled";
    reason = `drawdown ${r2(dd)}% in severe zone (60-85% of max limit)`;
  } else if (ddRatio >= 0.35) {
    ddThrottle = 0.65;
    state = "throttled";
    reason = `drawdown ${r2(dd)}% in caution zone (35-60% of max limit)`;
  } else if (kellyFull <= 0) {
    state = "throttled";
    reason = `negative/zero Kelly edge (p=${r4(p)}, b=${r2(b)})`;
  }

  const effectiveRiskPct = ddThrottle === 0 ? 0 : Math.min(base, kellyCapped * volScale * ddThrottle);
  const multiplier = base > 0 ? effectiveRiskPct / base : 0;

  return {
    effective_risk_pct: r4(effectiveRiskPct),
    multiplier: r4(multiplier),
    kelly_full: r4(kellyFull),
    kelly_quarter_pct: r4(kellyQuarter),
    vol_scale: volKnown ? r4(volScale) : null,
    dd_throttle: r4(ddThrottle),
    state,
    reason
  };
}

/**
 * Pure: computes realistic post-cost TCA summary over closed `signal_ledger` items
 * using `DEFAULT_REALISTIC_COST_MODEL` (session spreads, slippage, commission, swap).
 */
export function computeTcaSummary(items, costModel = DEFAULT_REALISTIC_COST_MODEL) {
  const list = Array.isArray(items) ? items : [];
  let trades = 0;
  let grossR = 0;
  let netR = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let netWinR = 0;
  let netLossR = 0;
  let spreadUsd = 0;
  let slippageUsd = 0;
  let commissionUsd = 0;
  let swapUsd = 0;

  for (const x of list) {
    if (x?.status !== "closed") continue;
    const entry = Number(x?.entry);
    const stop = Number(x?.stop);
    const rTp1 = Number(x?.r_tp1);
    const side = String(x?.side ?? "").toUpperCase();
    const dir = side === "BUY" ? 1 : side === "SELL" ? -1 : 0;
    if (!dir || !isNum(entry) || !isNum(stop) || !isNum(rTp1)) continue;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;

    const exit = isNum(Number(x?.exit_price)) ? Number(x.exit_price) : entry + dir * rTp1 * risk;
    try {
      const res = applyExecutionCosts({
        side,
        entry,
        exit,
        stop,
        lots: isNum(Number(x?.lots)) && Number(x.lots) > 0 ? Number(x.lots) : 0.05,
        open_time: x?.filled_at ?? x?.opened_at ?? null,
        close_time: x?.closed_at ?? null
      }, costModel);

      trades += 1;
      grossR += res.gross_r;
      netR += res.net_r;
      if (res.gross_r > 0) grossWinR += res.gross_r;
      else if (res.gross_r < 0) grossLossR += -res.gross_r;
      if (res.net_r > 0) netWinR += res.net_r;
      else if (res.net_r < 0) netLossR += -res.net_r;

      spreadUsd += res.breakdown.spread_usd;
      slippageUsd += res.breakdown.slippage_usd;
      commissionUsd += res.breakdown.commission_usd;
      swapUsd += res.breakdown.swap_usd;
    } catch {
      // Skip malformed historical row safely.
    }
  }

  const costDragR = grossR - netR;
  return {
    model_id: costModel?.id ?? DEFAULT_REALISTIC_COST_MODEL.id,
    trades,
    gross_r: r4(grossR),
    net_r: r4(netR),
    cost_drag_r: r4(costDragR),
    avg_cost_r_per_trade: trades > 0 ? r4(costDragR / trades) : null,
    gross_expectancy_r: trades > 0 ? r4(grossR / trades) : null,
    net_expectancy_r: trades > 0 ? r4(netR / trades) : null,
    gross_pf: grossLossR > 0 ? r4(grossWinR / grossLossR) : null,
    net_pf: netLossR > 0 ? r4(netWinR / netLossR) : null,
    cost_decomposition_usd: {
      spread_usd: r2(spreadUsd),
      slippage_usd: r2(slippageUsd),
      commission_usd: r2(commissionUsd),
      swap_usd: r2(swapUsd)
    }
  };
}

/**
 * Pure: structured diagnostic explaining Signal-Ledger vs Live-Broker divergence.
 */
export function computeParityAttribution({
  ledgerNetR = 0,
  ledgerTrades = 0,
  brokerPnlUsd = 0,
  brokerTrades = 0,
  brokerPf = null,
  brokerMaxDdUsd = 0,
  missedBy = {},
  unprotectedCount = 0
} = {}) {
  const flags = [];
  if (isNum(brokerPf) && brokerPf < 0.8 && (brokerTrades ?? 0) >= 10) {
    flags.push({
      code: "negative_skew_tail_risk",
      severity: "critical",
      detail: `Broker profit factor is ${r2(brokerPf)} with $${r2(brokerPnlUsd)} PnL and $${r2(brokerMaxDdUsd)} max DD across ${brokerTrades} trades, indicating tail losses outweigh small winners.`
    });
  }
  const totalMissed = Object.values(missedBy || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const limitThrough = Number(missedBy?.limit_through_price || 0);
  if (limitThrough >= 5 || (totalMissed > 0 && limitThrough / totalMissed >= 0.35)) {
    flags.push({
      code: "high_limit_through_price_miss_rate",
      severity: "warn",
      detail: `${limitThrough} missed entries refused due to limit_through_price (decide latency moving price past level).`
    });
  }
  if ((unprotectedCount ?? 0) > 0) {
    flags.push({
      code: "unprotected_manual_exposure",
      severity: "critical",
      detail: `${unprotectedCount} open position(s) lack a stop loss, creating uncapped downside tail risk.`
    });
  }
  if ((ledgerNetR ?? 0) > 0 && (brokerPnlUsd ?? 0) < 0) {
    flags.push({
      code: "cost_erosion",
      severity: "warn",
      detail: `Signal ledger shows ${r2(ledgerNetR)}R (${ledgerTrades} trades) while live broker execution realized $${r2(brokerPnlUsd)} (${brokerTrades} trades).`
    });
  }

  const severity = flags.some((f) => f.severity === "critical")
    ? "critical"
    : flags.some((f) => f.severity === "warn")
    ? "warn"
    : "ok";

  return { severity, flags };
}
