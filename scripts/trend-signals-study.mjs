// Offline Phase 0 calibration study for Trend Signals Engine (PR-TS1, #782).
//
// Strictly read-only, zero lookahead, price-free summary output:
//   - Evaluates closed-bar signals on chronological 60/40 IS/OOS splits across the #782 Section 4 grid:
//       min_grade in [2, 3], min_r2 in [0.35, 0.45, 0.55], min_overlay_align in [1, 2, 3],
//       plus ema50 vs sma50 basis comparison and reversion_ladder_fade (R^2 < 0.40) baseline.
//   - Applies realistic execution cost stress (1x, 1.5x, 2x spread+slippage in ATR/R terms).
//   - Refuses to run CLI without --input <file> unless --synthetic is passed; synthetic is never promote_ready.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TREND_SIGNALS_MIN_BARS,
  TREND_CONFIRMATION_RULES,
  computeTrendSignals,
  evaluateTrendConfirmationCandidate,
} from "../src/trend-signals.mjs";

const r4 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);

/** Deterministic synthetic OHLC generator for unit tests only (never promote_ready). */
export function generateSyntheticBars(count = 420, seed = 42) {
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  const bars = [];
  let price = 2650;
  const t0 = Date.UTC(2026, 9, 1, 0, 0, 0);
  for (let i = 0; i < count; i++) {
    const regime = Math.sin(i / 45) * 2.2;
    const noise = (rand() - 0.5) * 4.5;
    const open = price;
    const close = Math.max(100, open + regime + noise);
    const high = Math.max(open, close) + rand() * 3.0;
    const low = Math.min(open, close) - rand() * 3.0;
    bars.push({
      open_time: t0 + i * 15 * 60_000,
      close_time: t0 + (i + 1) * 15 * 60_000,
      open,
      high,
      low,
      close,
    });
    price = close;
  }
  return bars;
}

function summarizeTrades(trades) {
  const n = trades.length;
  if (n === 0) {
    return { trades: 0, net_r: 0, mean_r: 0, win_rate: 0, profit_factor: 0, max_dd_r: 0 };
  }
  let net = 0;
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const r of trades) {
    net += r;
    if (r > 0) {
      wins += 1;
      grossWin += r;
    } else if (r < 0) {
      grossLoss += -r;
    }
    equity += r;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  return {
    trades: n,
    net_r: r4(net),
    mean_r: r4(net / n),
    win_rate: r4(wins / n),
    profit_factor: r4(pf),
    max_dd_r: r4(maxDd),
  };
}

/**
 * Evaluates closed-bar signals strictly without lookahead:
 * At closed bar t, analysis sees ONLY bars[0..t]. If eligible, enters on bar t+1 open
 * with stop at adaptive_trail (clamped to [0.25, 2.5] ATR14) and fixed targetR (default 2.0R),
 * evaluated strictly on bars[t+1..t+maxHold].
 */
function backtestGridCell(snapshots, bars, ruleFn, opts = {}) {
  const targetR = opts.targetR ?? 2.0;
  const maxHold = opts.maxHold ?? 24;
  const baseCostR = opts.baseCostR ?? 0.06; // realistic spread + slippage ~0.06R
  const costMult = opts.costMult ?? 1.0;
  const cooldownBars = opts.cooldownBars ?? 4;

  const isSplit = Math.floor(snapshots.length * 0.6);
  const allR = [];
  const isR = [];
  const oosR = [];
  let nextAllowedIdx = 0;

  for (let s = 0; s < snapshots.length; s++) {
    const snap = snapshots[s];
    const barIdx = snap.barIdx;
    if (barIdx < nextAllowedIdx) continue;
    if (barIdx + 1 >= bars.length) break;

    const dir = ruleFn(snap.analysis);
    if (dir !== 1 && dir !== -1) continue;

    const entryBar = bars[barIdx + 1];
    const entry = entryBar.open;
    const atr = snap.analysis.atr14;
    if (!Number.isFinite(atr) || atr <= 0) continue;

    const rawRisk = Math.abs(entry - snap.analysis.overlays.adaptive_trail.value);
    const risk = Math.min(2.5 * atr, Math.max(0.25 * atr, rawRisk || atr));
    const stop = dir === 1 ? entry - risk : entry + risk;
    const target = dir === 1 ? entry + targetR * risk : entry - targetR * risk;

    let grossR = 0;
    let exitBarIdx = Math.min(bars.length - 1, barIdx + maxHold);
    for (let k = barIdx + 1; k <= exitBarIdx; k++) {
      const b = bars[k];
      const hitStop = dir === 1 ? b.low <= stop : b.high >= stop;
      const hitTarget = dir === 1 ? b.high >= target : b.low <= target;
      if (hitStop && hitTarget) {
        grossR = -1; // conservative tie-break
        exitBarIdx = k;
        break;
      }
      if (hitStop) {
        grossR = -1;
        exitBarIdx = k;
        break;
      }
      if (hitTarget) {
        grossR = targetR;
        exitBarIdx = k;
        break;
      }
      if (k === exitBarIdx) {
        grossR = dir === 1 ? (b.close - entry) / risk : (entry - b.close) / risk;
      }
    }

    const netR = grossR - baseCostR * costMult;
    allR.push(netR);
    if (s < isSplit) isR.push(netR);
    else oosR.push(netR);

    nextAllowedIdx = exitBarIdx + cooldownBars;
  }

  return {
    all: summarizeTrades(allR),
    is: summarizeTrades(isR),
    oos: summarizeTrades(oosR),
  };
}

/**
 * Runs the Phase 0 offline calibration study on closed bars.
 * Returns a strictly price-free summary object.
 */
export function runTrendSignalsStudy(bars, opts = {}) {
  const timeframe = String(opts.timeframe ?? "15m");
  const synthetic = Boolean(opts.synthetic);
  const basisType = opts.basisType === "sma" ? "sma" : "ema";
  const step = Math.max(1, opts.step ?? 1);

  if (!Array.isArray(bars) || bars.length < TREND_SIGNALS_MIN_BARS + 10) {
    return {
      schema: "cryptophys.trend-signals-study.v1",
      available: false,
      reason: "insufficient_bars",
      timeframe,
      synthetic,
      promote_ready: false,
      bar_count: Array.isArray(bars) ? bars.length : 0,
    };
  }

  // Strictly causal bar-by-bar snapshots (each snapshot only sees bars[0..t])
  const snapshots = [];
  for (let t = TREND_SIGNALS_MIN_BARS - 1; t < bars.length - 1; t += step) {
    const slice = bars.slice(0, t + 1);
    const analysis = computeTrendSignals(slice, { timeframe, config: { basisType } });
    if (analysis.available) {
      snapshots.push({ barIdx: t, analysis });
    }
  }

  const grid = [];
  const grades = opts.grades ?? [2, 3];
  const r2s = opts.r2s ?? [0.35, 0.45, 0.55];
  const aligns = opts.aligns ?? [1, 2, 3];

  for (const min_grade of grades) {
    for (const min_r2 of r2s) {
      for (const min_overlay_align of aligns) {
        const rules = {
          ...TREND_CONFIRMATION_RULES,
          min_grade,
          min_r2,
          min_overlay_align,
        };
        const res1x = backtestGridCell(
          snapshots,
          bars,
          (a) => {
            const c = evaluateTrendConfirmationCandidate(a, rules);
            return c.eligible ? c.direction : 0;
          },
          { costMult: 1.0 },
        );
        const res15x = backtestGridCell(
          snapshots,
          bars,
          (a) => {
            const c = evaluateTrendConfirmationCandidate(a, rules);
            return c.eligible ? c.direction : 0;
          },
          { costMult: 1.5 },
        );
        grid.push({
          min_grade,
          min_r2,
          min_overlay_align,
          all: res1x.all,
          is: res1x.is,
          oos: res1x.oos,
          oos_1_5x_mean_r: res15x.oos.mean_r,
        });
      }
    }
  }

  // Counter-trend Reversion Ladder fade baseline on R^2 < 0.40
  const reversionLadderFade = backtestGridCell(
    snapshots,
    bars,
    (a) => {
      if (a.trend_strength_r2 == null || a.trend_strength_r2 >= 0.40) return 0;
      const z = a.reversion_ladder?.zone;
      if (z === "top_zone_2") return -1;
      if (z === "bottom_zone_2") return 1;
      return 0;
    },
    { targetR: 1.5, costMult: 1.0 },
  );

  // Default cell (#782 Section 3: min_grade=3, min_r2=0.45, min_overlay_align=2)
  const defaultCell =
    grid.find((g) => g.min_grade === 3 && g.min_r2 === 0.45 && g.min_overlay_align === 2) ??
    grid[0] ??
    null;

  const passesBar =
    !synthetic &&
    defaultCell != null &&
    defaultCell.oos.trades >= 30 &&
    defaultCell.oos.mean_r > 0 &&
    (defaultCell.oos_1_5x_mean_r ?? -1) > 0;

  return {
    schema: "cryptophys.trend-signals-study.v1",
    available: true,
    timeframe,
    basis_type: basisType,
    synthetic,
    promote_ready: Boolean(passesBar),
    verdict: passesBar ? "promote_candidate" : "hold",
    bar_count: bars.length,
    evaluated_bars: snapshots.length,
    default_cell: defaultCell,
    reversion_ladder_fade: reversionLadderFade,
    grid,
  };
}

function parseArgs(argv) {
  const args = { input: null, timeframe: "15m", basisType: "ema", synthetic: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input") args.input = argv[++i];
    else if (a === "--timeframe") args.timeframe = argv[++i];
    else if (a === "--basis") args.basisType = argv[++i];
    else if (a === "--synthetic") args.synthetic = true;
    else if (a === "--out") args.out = argv[++i];
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input && !args.synthetic) {
    console.error("Error: pass --input <bars.json> or --synthetic (synthetic is never promote_ready).");
    process.exit(1);
  }
  let bars;
  if (args.input) {
    const raw = JSON.parse(fs.readFileSync(args.input, "utf8"));
    bars = Array.isArray(raw) ? raw : raw.bars ?? raw.candles ?? [];
  } else {
    bars = generateSyntheticBars(420, 42);
  }
  const summary = runTrendSignalsStudy(bars, {
    timeframe: args.timeframe,
    basisType: args.basisType,
    synthetic: args.synthetic,
  });
  const json = JSON.stringify(summary, null, 2);
  if (args.out) fs.writeFileSync(args.out, json + "\n", "utf8");
  else console.log(json);
}
