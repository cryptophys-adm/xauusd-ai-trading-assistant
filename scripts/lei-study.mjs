// Offline Liquidity Event Intelligence (LEI / SL Hunter) study harness (`xauusd#724` Phase 1).
// Strictly offline research tooling: zero live Worker runtime paths, zero wrangler/ENGINE changes.

import { validateQuantBars } from "../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, stressCostModels } from "../src/quant-cost-model.mjs";

export const LEI_SCHEMA = "cryptophys.lei-study.v1";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);

/** Maps UTC hour [0..23] to liquidity session label (`asian`, `london`, `ny`, `rollover`). */
export function sessionOfUtcHour(hour) {
  const h = ((Number(hour) || 0) % 24 + 24) % 24;
  if (h >= 0 && h <= 6) return "asian";
  if (h >= 7 && h <= 12) return "london";
  if (h >= 13 && h <= 20) return "ny";
  return "rollover";
}

function causalAtr(bars, idx, period = 14) {
  if (idx < period) return null;
  let sum = 0;
  for (let i = idx - period + 1; i <= idx; i += 1) {
    const prevC = bars[i - 1].close;
    sum += Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevC),
      Math.abs(bars[i].low - prevC)
    );
  }
  return sum > 0 ? sum / period : null;
}

/**
 * Pure causal closed-bar liquidity sweep detector (zero lookahead).
 * Checks whether bar `i` sweeps the trailing `[i - lookback, i - 1]` extreme by at least `minSweepAtr * ATR`
 * and classifies immediate `reclaim` (close back inside the swept level) vs `continuation` (close outside).
 */
export function detectLiquiditySweeps(
  bars = [],
  { lookback = 20, atrPeriod = 14, minSweepAtr = 0.15 } = {}
) {
  const events = [];
  const warmup = Math.max(lookback, atrPeriod);
  for (let i = warmup; i < bars.length; i += 1) {
    const atr = causalAtr(bars, i - 1, atrPeriod);
    if (!(atr > 0)) continue;

    let priorHigh = -Infinity;
    let priorLow = Infinity;
    for (let j = i - lookback; j < i; j += 1) {
      if (bars[j].high > priorHigh) priorHigh = bars[j].high;
      if (bars[j].low < priorLow) priorLow = bars[j].low;
    }

    const b = bars[i];
    const openMs = isNum(b.time) ? b.time * 1000 : Date.parse(String(b.open_time || ""));
    const session = Number.isFinite(openMs) ? sessionOfUtcHour(new Date(openMs).getUTCHours()) : "unknown";
    const minDepth = minSweepAtr * atr;

    const highBreach = b.high - priorHigh;
    const lowBreach = priorLow - b.low;

    if (lowBreach >= minDepth && !(highBreach >= minDepth)) {
      const outcome = b.close > priorLow ? "reclaim" : "continuation";
      events.push({
        bar_index: i,
        open_time: b.open_time ?? null,
        session,
        sweep_side: "sell_side_low",
        direction: outcome === "reclaim" ? "BUY" : "SELL",
        outcome,
        swept_level: r4(priorLow),
        wick_extreme: r4(b.low),
        sweep_depth_atr: r4(lowBreach / atr),
        atr: r4(atr)
      });
    } else if (highBreach >= minDepth && !(lowBreach >= minDepth)) {
      const outcome = b.close < priorHigh ? "reclaim" : "continuation";
      events.push({
        bar_index: i,
        open_time: b.open_time ?? null,
        session,
        sweep_side: "buy_side_high",
        direction: outcome === "reclaim" ? "SELL" : "BUY",
        outcome,
        swept_level: r4(priorHigh),
        wick_extreme: r4(b.high),
        sweep_depth_atr: r4(highBreach / atr),
        atr: r4(atr)
      });
    }
  }
  return events;
}

function simulateSweepTrades(bars, events, { onlyReclaim = true, tpR = 1.5, slBufferAtr = 0.25, maxHoldBars = 24, costModel = DEFAULT_REALISTIC_COST_MODEL } = {}) {
  const latency = Math.max(1, Number(costModel?.latency_bars) || 1);
  const trades = [];
  let busyUntil = -1;

  for (const ev of events) {
    if (onlyReclaim && ev.outcome !== "reclaim") continue;
    const entryIdx = ev.bar_index + latency;
    if (entryIdx <= busyUntil || entryIdx >= bars.length) continue;

    const entryBar = bars[entryIdx];
    const entry = entryBar.open;
    const atr = ev.atr || 1;
    const buf = slBufferAtr * atr;
    const side = ev.direction;
    const stop = side === "BUY" ? Math.min(ev.wick_extreme - buf, entry - 0.5 * atr) : Math.max(ev.wick_extreme + buf, entry + 0.5 * atr);
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    const target = side === "BUY" ? entry + tpR * risk : entry - tpR * risk;

    let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars - 1);
    let exitPrice = bars[exitIdx].close;
    let exitReason = "time_exit";

    for (let k = entryIdx; k <= exitIdx; k += 1) {
      const kb = bars[k];
      const stopHit = side === "BUY" ? kb.low <= stop : kb.high >= stop;
      const tpHit = side === "BUY" ? kb.high >= target : kb.low <= target;
      // Conservative tie-break: stop wins if both hit on the same bar
      if (stopHit) {
        exitIdx = k;
        exitPrice = stop;
        exitReason = "sl";
        break;
      }
      if (tpHit) {
        exitIdx = k;
        exitPrice = target;
        exitReason = "tp";
        break;
      }
    }

    const openMs = bars[entryIdx].time * 1000;
    const closeMs = Date.parse(bars[exitIdx].close_time || "") || bars[exitIdx].time * 1000;
    const costed = applyExecutionCosts(
      { side, entry, exit: exitPrice, stop, open_ms: openMs, close_ms: closeMs, lots: 0.01 },
      costModel
    );

    busyUntil = exitIdx;
    trades.push({
      bar_index: ev.bar_index,
      entry_index: entryIdx,
      exit_index: exitIdx,
      session: ev.session,
      sweep_side: ev.sweep_side,
      outcome: ev.outcome,
      exit_reason: exitReason,
      open_ms: openMs,
      close_ms: closeMs,
      side,
      entry: r4(entry),
      stop: r4(stop),
      exit: r4(exitPrice),
      gross_r: costed.gross_r,
      cost_r: costed.cost_r,
      net_r: costed.net_r
    });
  }
  return trades;
}

function summarizeTrades(trades = []) {
  const n = trades.length;
  if (!n) return { n_trades: 0, net_r: 0, expectancy_r: 0, win_rate: 0, profit_factor: 0 };
  let net = 0;
  let wins = 0;
  let pos = 0;
  let neg = 0;
  for (const t of trades) {
    net += t.net_r;
    if (t.net_r > 0) {
      wins += 1;
      pos += t.net_r;
    } else if (t.net_r < 0) {
      neg += Math.abs(t.net_r);
    }
  }
  return {
    n_trades: n,
    net_r: r4(net),
    expectancy_r: r4(net / n),
    win_rate: r4(wins / n),
    profit_factor: neg > 0 ? r4(pos / neg) : pos > 0 ? 999 : 0
  };
}

/**
 * Runs an end-to-end offline chronological IS/OOS LEI sweep study with session breakdowns and cost-stress ladder.
 */
export function runLeiStudy(
  rawBars = [],
  {
    timeframe = "M15",
    asOfMs = Date.now(),
    oosRatio = 0.4,
    lookback = 20,
    minSweepAtr = 0.15,
    onlyReclaim = true,
    costModel = DEFAULT_REALISTIC_COST_MODEL,
    stressMultipliers = [1, 1.5, 2]
  } = {}
) {
  const validated = validateQuantBars(rawBars, { timeframe, asOfMs });
  const bars = validated.bars;
  const events = detectLiquiditySweeps(bars, { lookback, minSweepAtr });
  const rawTrades = simulateSweepTrades(bars, events, { onlyReclaim, costModel });

  const splitBarIdx = Math.floor(bars.length * (1 - Math.max(0.05, Math.min(0.8, oosRatio))));
  const trades = rawTrades.map((t) => ({
    ...t,
    split: t.bar_index < splitBarIdx ? "is" : "oos"
  }));
  const isTrades = trades.filter((t) => t.split === "is");
  const oosTrades = trades.filter((t) => t.split === "oos");

  const bySession = {};
  for (const s of ["asian", "london", "ny", "rollover"]) {
    bySession[s] = summarizeTrades(trades.filter((t) => t.session === s));
  }

  const ladder = stressCostModels(costModel, stressMultipliers).map((m) => {
    const stressed = simulateSweepTrades(bars, events, { onlyReclaim, costModel: m });
    return { model_id: m.id, multiplier: m.stress_multiplier, summary: summarizeTrades(stressed) };
  });

  return {
    schema: LEI_SCHEMA,
    timeframe,
    dataset_stats: validated.stats,
    events_detected: events.length,
    reclaim_events: events.filter((e) => e.outcome === "reclaim").length,
    continuation_events: events.filter((e) => e.outcome === "continuation").length,
    summary: summarizeTrades(trades),
    is_summary: summarizeTrades(isTrades),
    oos_summary: summarizeTrades(oosTrades),
    by_session: bySession,
    stress_ladder: ladder,
    trades
  };
}
