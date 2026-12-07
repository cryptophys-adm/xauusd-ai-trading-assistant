// PR-AL0: Offline Phase 0 Real-Archive Ablation Study for Algo Labs (#903).
//
// Strictly read-only, causal closed-bar evaluation, price-free summary output:
//   - Evaluates 5m Dual-Span OB Volume 2x2 matrix (support_confluence, resistance_confluence,
//     bullish_divergence, bearish_divergence) on closed 5m bars aligned causally with 15m/1H.
//   - Measures marginal lift across key ablation arms:
//       A0: Raw 5m OB Volume (no HTF gate, no pattern targets, market entry)
//       A1: + MTF Hierarchy (HTF-aligned 1.0x + counter-trend divergence extreme 0.5x)
//       A2: + Limit-First at OB/Breaker edge (TTL 4 bars) + SL Liquidity Buffer
//       A3: + Harmonic & Chart Pattern (forming + fit) Target Confluence
//       A4: + Trend Strength R^2(72) alignment filter
//   - Chronological 60/40 IS/OOS split + Purged 5-Fold CV + 1x / 1.5x / 2x realistic cost stress.
//   - Refuses CLI without --input <5m.json> unless --synthetic is passed; synthetic is never promote_ready.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMarketStructureFrame } from "../src/algo-structure-frame.mjs";
import { evaluateAlgoLabs5m } from "../src/algo-labs-engine.mjs";
import { computeTrendSignals } from "../src/trend-signals.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, stressCostModels } from "../src/quant-cost-model.mjs";

export const ALGO_LABS_STUDY_VERSION = "cryptophys.algo-labs-study.v1";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);

function barCloseMs(b) {
  if (finite(b?.close_time)) return b.close_time;
  if (typeof b?.close_time === "string") {
    const t = Date.parse(b.close_time);
    if (Number.isFinite(t)) return t;
  }
  if (finite(b?.time)) return b.time > 1e12 ? b.time : b.time * 1000;
  return NaN;
}

/** Deterministic synthetic 5m bars with volume for unit testing only (never promote_ready). */
export function generateSynthetic5mBars(count = 420, seed = 903) {
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  const bars = [];
  let price = 3750;
  const t0 = Date.UTC(2026, 10, 15, 0, 0, 0);
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 28) * 1.8;
    const delta = wave + (rand() - 0.5) * 4.2;
    const open = price;
    const close = Math.max(100, open + delta);
    const high = Math.max(open, close) + rand() * 2.4;
    const low = Math.min(open, close) - rand() * 2.4;
    bars.push({
      time: Math.floor((t0 + i * 5 * 60_000) / 1000),
      open_time: new Date(t0 + i * 5 * 60_000).toISOString(),
      close_time: new Date(t0 + (i + 1) * 5 * 60_000).toISOString(),
      open,
      high,
      low,
      close,
      volume: Math.round(1200 + rand() * 2800),
      src: "mt5",
    });
    price = close;
  }
  return bars;
}

function aggregateBars(bars5m, factor) {
  const out = [];
  for (let i = 0; i + factor <= bars5m.length; i += factor) {
    const slice = bars5m.slice(i, i + factor);
    const first = slice[0];
    const last = slice[slice.length - 1];
    let high = -Infinity;
    let low = Infinity;
    let vol = 0;
    let mt5All = true;
    for (const b of slice) {
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
      vol += b.volume ?? 0;
      if (b.src !== "mt5" && b.src !== "mt5-feed") mt5All = false;
    }
    out.push({
      time: first.time,
      open_time: first.open_time,
      close_time: last.close_time,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: vol,
      ...(mt5All ? { src: "mt5" } : {}),
    });
  }
  return out;
}

function summarizeR(trades) {
  const n = trades.length;
  if (!n) return { trades: 0, net_r: 0, expectancy_r: 0, win_rate: 0, profit_factor: 0, max_dd_r: 0 };
  let net = 0;
  let wins = 0;
  let pos = 0;
  let neg = 0;
  let eq = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of trades) {
    const r = t.weighted_net_r;
    net += r;
    if (r > 0) {
      wins += 1;
      pos += r;
    } else if (r < 0) {
      neg += Math.abs(r);
    }
    eq += r;
    if (eq > peak) peak = eq;
    if (peak - eq > maxDd) maxDd = peak - eq;
  }
  return {
    trades: n,
    net_r: r4(net),
    expectancy_r: r4(net / n),
    win_rate: r4(wins / n),
    profit_factor: neg > 0 ? r4(pos / neg) : pos > 0 ? 99 : 0,
    max_dd_r: r4(maxDd),
  };
}

/** Causal trade simulator for 5m Limit-First / Market plans using realistic execution costs. */
function simulatePlans(bars5m, signals, { costModel = DEFAULT_REALISTIC_COST_MODEL, maxHoldBars = 36, cooldownBars = 3 } = {}) {
  const trades = [];
  let busyUntil = -1;

  for (const sig of signals) {
    const idx = sig.barIdx;
    if (idx <= busyUntil || idx + 1 >= bars5m.length) continue;
    const plan = sig.evalRes.plan;
    const side = sig.evalRes.action;
    const dir = sig.evalRes.direction;
    if (!plan || (dir !== 1 && dir !== -1)) continue;

    // Limit-First fill check within TTL bars, or immediate next-bar open for MARKET
    let entryIdx = -1;
    let fillPrice = null;
    if (plan.order_type === "MARKET") {
      entryIdx = idx + 1;
      fillPrice = bars5m[entryIdx].open;
    } else {
      const ttl = Math.max(1, plan.ttl_bars_5m || 4);
      const endFill = Math.min(bars5m.length - 1, idx + ttl);
      for (let k = idx + 1; k <= endFill; k += 1) {
        const b = bars5m[k];
        const filled = dir === 1 ? b.low <= plan.entry : b.high >= plan.entry;
        if (filled) {
          entryIdx = k;
          fillPrice = plan.entry;
          break;
        }
      }
    }
    if (entryIdx < 0 || !finite(fillPrice)) continue;

    const risk = Math.abs(fillPrice - plan.stop);
    if (!(risk > 0)) continue;
    const stop = plan.stop;
    const target = plan.tp1;

    let exitIdx = Math.min(bars5m.length - 1, entryIdx + maxHoldBars - 1);
    let exitPrice = bars5m[exitIdx].close;
    let exitReason = "time_exit";

    for (let k = entryIdx; k <= exitIdx; k += 1) {
      const b = bars5m[k];
      const stopHit = dir === 1 ? b.low <= stop : b.high >= stop;
      const tpHit = dir === 1 ? b.high >= target : b.low <= target;
      // Conservative tie-break: stop wins if both touched on same bar
      if (stopHit) {
        exitIdx = k;
        exitPrice = stop;
        exitReason = "sl";
        break;
      }
      if (tpHit) {
        exitIdx = k;
        exitPrice = target;
        exitReason = "tp1";
        break;
      }
    }

    const openMs = barCloseMs(bars5m[entryIdx]) - 5 * 60_000;
    const closeMs = barCloseMs(bars5m[exitIdx]);
    const costed = applyExecutionCosts(
      { side, entry: fillPrice, exit: exitPrice, stop, open_ms: openMs, close_ms: closeMs, lots: 0.01 },
      costModel,
    );
    const mult = sig.evalRes.risk_multiplier ?? 1;
    busyUntil = exitIdx + cooldownBars;

    trades.push({
      bar_idx: idx,
      pattern: sig.evalRes.candidate_pattern,
      regime_tag: sig.evalRes.mtf?.regime_tag ?? "with_trend",
      order_type: plan.order_type,
      exit_reason: exitReason,
      has_pattern_target: Boolean(plan.has_pattern_target_confluence),
      risk_multiplier: mult,
      gross_r: costed.gross_r,
      cost_r: costed.cost_r,
      net_r: costed.net_r,
      weighted_net_r: r4(costed.net_r * mult),
    });
  }
  return trades;
}

/** Purged 5-Fold OOS check (drops embargo bars around each fold boundary). */
function purgedKFoldSummary(trades, totalBars, k = 5, embargoBars = 36) {
  const foldSize = Math.floor(totalBars / k);
  const folds = [];
  let positiveFolds = 0;
  for (let f = 0; f < k; f += 1) {
    const start = f * foldSize;
    const end = f === k - 1 ? totalBars : (f + 1) * foldSize;
    const foldTrades = trades.filter((t) => t.bar_idx >= start + embargoBars && t.bar_idx < end - embargoBars);
    const s = summarizeR(foldTrades);
    if (s.trades > 0 && s.expectancy_r > 0) positiveFolds += 1;
    folds.push({ fold: f + 1, ...s });
  }
  return { k, embargo_bars: embargoBars, positive_folds: positiveFolds, folds };
}

/**
 * Runs the Phase 0 offline ablation study on closed 5m bars (plus optional 15m/1H series).
 * Returns a strictly price-free summary object (`priceKeysIn() === []`).
 */
export function runAlgoLabsPhase0Study(raw5mBars = [], opts = {}) {
  const synthetic = Boolean(opts.synthetic);
  const step = Math.max(1, opts.step ?? 3); // evaluate every `step` closed 5m bars
  const window5m = opts.window5m ?? 180;
  const detectPatterns = opts.detectPatterns !== false;
  const costModel = opts.costModel ?? DEFAULT_REALISTIC_COST_MODEL;

  const bars5m = (Array.isArray(raw5mBars) ? raw5mBars : [])
    .filter((b) => finite(b?.open) && finite(b?.high) && finite(b?.low) && finite(b?.close) && b.close > 0)
    .sort((a, b) => barCloseMs(a) - barCloseMs(b));

  if (bars5m.length < window5m + 40) {
    return {
      schema: ALGO_LABS_STUDY_VERSION,
      available: false,
      reason: "insufficient_bars",
      synthetic,
      promote_ready: false,
      bar_count_5m: bars5m.length,
    };
  }

  const bars15m = Array.isArray(opts.bars15m) && opts.bars15m.length ? opts.bars15m : aggregateBars(bars5m, 3);
  const bars1h = Array.isArray(opts.bars1h) && opts.bars1h.length ? opts.bars1h : aggregateBars(bars5m, 12);

  // Build strictly causal snapshots at closed bar index `t`
  const armSignals = {
    A0_raw_5m_ob_market: [],
    A1_mtf_hierarchy: [],
    A2_limit_first_sl_buffer: [],
    A3_full_pattern_targets: [],
    A4_with_trend_r2_filter: [],
  };

  for (let t = window5m; t < bars5m.length - 12; t += step) {
    const nowMs = barCloseMs(bars5m[t]);
    const slice5m = bars5m.slice(Math.max(0, t - window5m + 1), t + 1);
    const frame5mNoPat = buildMarketStructureFrame(slice5m, { timeframe: "5m", nowMs, detectPatterns: false });
    if (!frame5mNoPat.available) continue;

    // Causal HTF slices (only closed bars with close_time <= nowMs)
    const slice15m = bars15m.filter((b) => barCloseMs(b) <= nowMs).slice(-160);
    const slice1h = bars1h.filter((b) => barCloseMs(b) <= nowMs).slice(-120);
    const frame15m = slice15m.length >= 30 ? buildMarketStructureFrame(slice15m, { timeframe: "15m", nowMs, detectPatterns: false }) : null;
    const frame1h = slice1h.length >= 30 ? buildMarketStructureFrame(slice1h, { timeframe: "1H", nowMs, detectPatterns: false }) : null;

    // A0: Raw 5m OB Volume (no HTF gate, market entry)
    const evalA0 = evaluateAlgoLabs5m({
      frame5m: frame5mNoPat,
      frame15m: null,
      frame1h: null,
      rules: { market_reclaim_max_atr: 99 },
    });
    if (evalA0.action === "BUY" || evalA0.action === "SELL") {
      armSignals.A0_raw_5m_ob_market.push({ barIdx: t, evalRes: evalA0 });
    }

    // A1: + MTF Hierarchy (market entry)
    const evalA1 = evaluateAlgoLabs5m({
      frame5m: frame5mNoPat,
      frame15m,
      frame1h,
      rules: { market_reclaim_max_atr: 99 },
    });
    if (evalA1.action === "BUY" || evalA1.action === "SELL") {
      armSignals.A1_mtf_hierarchy.push({ barIdx: t, evalRes: evalA1 });
    }

    // A2: + Limit-First at OB/Breaker edge + SL Liquidity Buffer (no pattern targets)
    const evalA2 = evaluateAlgoLabs5m({
      frame5m: frame5mNoPat,
      frame15m,
      frame1h,
    });
    if (evalA2.action === "BUY" || evalA2.action === "SELL") {
      armSignals.A2_limit_first_sl_buffer.push({ barIdx: t, evalRes: evalA2 });
    }

    // A3: + Harmonic & Chart Pattern (forming + fit) Target Confluence
    const frame5mFull = detectPatterns
      ? buildMarketStructureFrame(slice5m, { timeframe: "5m", nowMs, detectPatterns: true })
      : frame5mNoPat;
    const evalA3 = evaluateAlgoLabs5m({
      frame5m: frame5mFull,
      frame15m,
      frame1h,
    });
    if (evalA3.action === "BUY" || evalA3.action === "SELL") {
      armSignals.A3_full_pattern_targets.push({ barIdx: t, evalRes: evalA3 });
    }

    // A4: + Trend Signals R^2(72) filter (requires R^2 >= 0.45 for confluence, or divergence extreme)
    if (evalA3.action === "BUY" || evalA3.action === "SELL") {
      const slice220 = bars5m.slice(Math.max(0, t - 239), t + 1);
      const ts = slice220.length >= 220 ? computeTrendSignals(slice220, { timeframe: "5m", nowMs }) : { available: false };
      const r2Ok = ts.available && ts.trend_strength_r2 >= 0.45 && ts.signal_dir === evalA3.direction;
      if (r2Ok || evalA3.is_divergence) {
        armSignals.A4_with_trend_r2_filter.push({ barIdx: t, evalRes: evalA3 });
      }
    }
  }

  const splitIdx = Math.floor(bars5m.length * 0.6);
  const stressModels = stressCostModels(costModel, [1, 1.5, 2]);
  const arms = {};

  for (const [armName, sigs] of Object.entries(armSignals)) {
    const trades1x = simulatePlans(bars5m, sigs, { costModel: stressModels[0] });
    const trades15x = simulatePlans(bars5m, sigs, { costModel: stressModels[1] });
    const trades2x = simulatePlans(bars5m, sigs, { costModel: stressModels[2] });

    const isTrades = trades1x.filter((x) => x.bar_idx < splitIdx);
    const oosTrades = trades1x.filter((x) => x.bar_idx >= splitIdx);
    const oos15x = trades15x.filter((x) => x.bar_idx >= splitIdx);
    const oos2x = trades2x.filter((x) => x.bar_idx >= splitIdx);

    // Breakdown by 2x2 OB Volume cell
    const byPattern = {};
    for (const p of ["support_confluence", "resistance_confluence", "bullish_divergence", "bearish_divergence"]) {
      byPattern[p] = summarizeR(trades1x.filter((x) => x.pattern === p));
    }

    arms[armName] = {
      signals_generated: sigs.length,
      all: summarizeR(trades1x),
      is: summarizeR(isTrades),
      oos: summarizeR(oosTrades),
      oos_cost_stress: {
        x1_5: summarizeR(oos15x),
        x2_0: summarizeR(oos2x),
      },
      by_pattern: byPattern,
      purged_5fold: purgedKFoldSummary(trades1x, bars5m.length, 5, 36),
    };
  }

  const primaryArm = arms.A3_full_pattern_targets;
  const passesPromotion =
    !synthetic &&
    primaryArm.oos.trades >= 30 &&
    primaryArm.oos.expectancy_r > 0 &&
    primaryArm.oos_cost_stress.x1_5.expectancy_r > 0 &&
    primaryArm.purged_5fold.positive_folds >= 3;

  return {
    schema: ALGO_LABS_STUDY_VERSION,
    available: true,
    synthetic,
    bar_count_5m: bars5m.length,
    mt5_bar_count_5m: bars5m.filter((b) => b.src === "mt5" || b.src === "mt5-feed").length,
    step_bars_5m: step,
    promote_ready: Boolean(passesPromotion),
    verdict: passesPromotion ? "promote_candidate" : "hold",
    arms,
  };
}

function parseArgs(argv) {
  const args = { input: null, synthetic: false, step: 3, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--input") args.input = argv[++i];
    else if (a === "--synthetic") args.synthetic = true;
    else if (a === "--step") args.step = Number(argv[++i]) || 3;
    else if (a === "--out") args.out = argv[++i];
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input && !args.synthetic) {
    console.error("Error: pass --input <bars5m.json> or --synthetic (synthetic is never promote_ready).");
    process.exit(1);
  }
  let bars5m;
  if (args.input) {
    const raw = JSON.parse(fs.readFileSync(args.input, "utf8"));
    bars5m = Array.isArray(raw) ? raw : raw["5m"] ?? raw.bars ?? raw.candles ?? [];
  } else {
    bars5m = generateSynthetic5mBars(420, 903);
  }
  const summary = runAlgoLabsPhase0Study(bars5m, { synthetic: args.synthetic, step: args.step });
  const json = JSON.stringify(summary, null, 2);
  if (args.out) fs.writeFileSync(args.out, json + "\n", "utf8");
  else console.log(json);
}
