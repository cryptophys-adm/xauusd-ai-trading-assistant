// Pluggable realistic execution cost model for offline quantitative research and replay
// (`xauusd#716` Workstream 3.3 / Q2). Leaves live Worker OMEGA4_SIM defaults unchanged.

import { rolloverQuarantineAt } from "./market-hours.mjs";

export const COST_MODEL_SCHEMA = "cryptophys.cost-model.v1";

/** Exact baseline parity preset matching live signal-ledger / replayOmega4 fixed spread USD 0.20 with zero extra fees. */
export const LEGACY_FIXED_COST_MODEL = Object.freeze({
  id: "legacy_fixed_0_20",
  schema: COST_MODEL_SCHEMA,
  base_spread: 0.2,
  session_multipliers: Object.freeze({ asia: 1, london: 1, new_york: 1, late: 1 }),
  rollover_multiplier: 1,
  news_multiplier: 1,
  slippage_points: 0,
  point: 0.01,
  commission_per_lot: 0,
  swap_long_per_lot_day: 0,
  swap_short_per_lot_day: 0,
  triple_swap_dow: 3,
  rollover_utc_hour: 22,
  latency_bars: 0,
  contract_size: 100
});

/** Conservative research preset reflecting session spread widening, empirical slippage, commission, triple-Wed swap, and >=1 bar execution delay. */
export const DEFAULT_REALISTIC_COST_MODEL = Object.freeze({
  id: "xauusd_realistic_v1",
  schema: COST_MODEL_SCHEMA,
  base_spread: 0.22,
  session_multipliers: Object.freeze({ asia: 1.2, london: 1.0, new_york: 1.0, late: 1.35 }),
  rollover_multiplier: 2.5,
  news_multiplier: 2.0,
  slippage_points: 8,
  point: 0.01,
  commission_per_lot: 7,
  swap_long_per_lot_day: -12,
  swap_short_per_lot_day: 3,
  triple_swap_dow: 3,
  rollover_utc_hour: 22,
  latency_bars: 1,
  contract_size: 100
});

const DAY_MS = 86_400_000;
const r4 = (x) => Math.round(x * 10000) / 10000;
const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Coarse UTC trading-session bucket used by outcome-scoring and cost scaling. */
export function utcSessionOf(ms) {
  const h = new Date(ms).getUTCHours();
  if (h < 7) return "asia";
  if (h < 13) return "london";
  if (h < 20) return "new_york";
  return "late";
}

/** Dynamic bid-ask spread in price units (USD/oz) at timestamp `ms`. */
export function effectiveSpread(ms, model = DEFAULT_REALISTIC_COST_MODEL, { newsActive = false, rollover = null } = {}) {
  const session = utcSessionOf(ms);
  const sMult = model?.session_multipliers?.[session] ?? 1;
  const inRollover = rollover == null ? rolloverQuarantineAt(ms) : Boolean(rollover);
  const rMult = inRollover ? model?.rollover_multiplier ?? 1 : 1;
  const nMult = newsActive ? model?.news_multiplier ?? 1 : 1;
  return r4((Number(model?.base_spread) || 0) * Math.max(sMult, rMult) * nMult);
}

/**
 * Counts weighted overnight swap events between `openMs` and `closeMs`, advancing by daily UTC `rolloverUtcHour`
 * boundaries and weighting `tripleSwapDow` (Wednesday = 3 by default) at 3x. Only business-day rollovers (Monday to
 * Friday, UTC) count: the triple day already carries the weekend, so a Saturday or Sunday boundary adds nothing
 * (the #720 review, P2: a trade held over a weekend was charged 2 extra nights).
 */
export function countSwapNights(openMs, closeMs, { rolloverUtcHour = 22, tripleSwapDow = 3 } = {}) {
  if (![openMs, closeMs].every(isNum) || !(closeMs > openMs)) return 0;
  const openDate = new Date(openMs);
  let cursor = Date.UTC(openDate.getUTCFullYear(), openDate.getUTCMonth(), openDate.getUTCDate(), rolloverUtcHour, 0, 0, 0);
  if (cursor <= openMs) cursor += DAY_MS;
  let nights = 0;
  for (; cursor <= closeMs; cursor += DAY_MS) {
    const dow = new Date(cursor).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    nights += dow === tripleSwapDow ? 3 : 1;
  }
  return nights;
}

/**
 * Computes realistic post-cost PnL and R-multiple metrics for one simulated trade.
 *
 * `entry` and `exit` are treated as mid/bid reference prices prior to applying half-spread + adverse slippage at both
 * entry and exit, round-trip commission, and overnight swap charges.
 */
export function applyExecutionCosts(trade, model = DEFAULT_REALISTIC_COST_MODEL) {
  const dir = trade?.side === "BUY" ? 1 : trade?.side === "SELL" ? -1 : 0;
  if (!dir || ![trade.entry, trade.exit, trade.stop].every(isNum)) {
    throw new Error("Invalid trade fields: require side (BUY|SELL), entry, exit, stop");
  }
  const lots = isNum(trade.lots) && trade.lots > 0 ? trade.lots : 0.01;
  const contractSize = Number(model?.contract_size) || 100;
  const riskPrice = Math.abs(trade.entry - trade.stop);
  if (!(riskPrice > 0)) throw new Error("Stop distance must be positive");

  const openMs = isNum(trade.open_ms) ? trade.open_ms : Date.parse(trade.open_time || "");
  const closeMs = isNum(trade.close_ms) ? trade.close_ms : Date.parse(trade.close_time || "");
  const entrySpread = isNum(openMs) ? effectiveSpread(openMs, model, { newsActive: Boolean(trade.news_entry) }) : model.base_spread;
  const exitSpread = isNum(closeMs) ? effectiveSpread(closeMs, model, { newsActive: Boolean(trade.news_exit) }) : model.base_spread;

  const spreadUsd = 0.5 * (entrySpread + exitSpread) * lots * contractSize;
  const slipPerSidePrice = (Number(model?.slippage_points) || 0) * (Number(model?.point) || 0.01);
  const slippageUsd = 2 * slipPerSidePrice * lots * contractSize;
  const commissionUsd = (Number(model?.commission_per_lot) || 0) * lots;
  const swapNights = isNum(openMs) && isNum(closeMs)
    ? countSwapNights(openMs, closeMs, { rolloverUtcHour: model?.rollover_utc_hour ?? 22, tripleSwapDow: model?.triple_swap_dow ?? 3 })
    : 0;
  const swapRate = dir > 0 ? Number(model?.swap_long_per_lot_day) || 0 : Number(model?.swap_short_per_lot_day) || 0;
  const swapUsd = swapNights * swapRate * lots; // negative = cost, positive = credit

  const grossUsd = dir * (trade.exit - trade.entry) * lots * contractSize;
  const riskUsd = riskPrice * lots * contractSize;
  const frictionUsd = spreadUsd + slippageUsd + commissionUsd - swapUsd;
  const netUsd = grossUsd - frictionUsd;

  return {
    model_id: model.id,
    gross_usd: r4(grossUsd),
    cost_usd: r4(frictionUsd),
    net_usd: r4(netUsd),
    risk_usd: r4(riskUsd),
    gross_r: r4(grossUsd / riskUsd),
    cost_r: r4(frictionUsd / riskUsd),
    net_r: r4(netUsd / riskUsd),
    breakdown: {
      entry_spread: entrySpread,
      exit_spread: exitSpread,
      spread_usd: r4(spreadUsd),
      slippage_usd: r4(slippageUsd),
      commission_usd: r4(commissionUsd),
      swap_nights: swapNights,
      swap_usd: r4(swapUsd)
    }
  };
}

/** Generates scaled stress presets (e.g. 1x, 1.5x, 2x) for execution cost sensitivity testing. */
export function stressCostModels(base = DEFAULT_REALISTIC_COST_MODEL, multipliers = [1, 1.5, 2]) {
  return multipliers.map((m) => Object.freeze({
    ...base,
    id: `${base.id}_x${m}`,
    base_spread: r4(base.base_spread * m),
    slippage_points: r4(base.slippage_points * m),
    commission_per_lot: r4(base.commission_per_lot * m),
    swap_long_per_lot_day: base.swap_long_per_lot_day < 0 ? r4(base.swap_long_per_lot_day * m) : base.swap_long_per_lot_day,
    swap_short_per_lot_day: base.swap_short_per_lot_day < 0 ? r4(base.swap_short_per_lot_day * m) : base.swap_short_per_lot_day,
    stress_multiplier: m
  }));
}
