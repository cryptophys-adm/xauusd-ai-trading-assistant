#!/usr/bin/env node
// Unified offline end-to-end shadow study runner connecting Q1 (dataset contract), Q2 (realistic cost model),
// Q3 (experiment exporter), Q6 (ADR-0021 hash-chained ledger anchor), #707 (AMD), and #710 (Harmonic XABCD).
// Strictly offline & read-only toward production: zero Worker bindings, zero LLM calls, zero broker credentials.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateQuantBars } from "../src/quant-dataset.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, utcSessionOf } from "../src/quant-cost-model.mjs";
import { appendChainedEvent, verifyLedgerChain, buildLedgerAnchorReport } from "../src/quant-ledger-chain.mjs";
import { analyzeAmd, amdReading } from "../src/amd-analyzer.mjs";
import { detectHarmonicPatterns, harmonicReading } from "../src/harmonic-patterns.mjs";
import { runQuantExperiment } from "./quant-replay-cli.mjs";

export const SHADOW_STUDY_SCHEMA = "cryptophys.pattern-shadow-study.v1";

function simulateStopFirstTrade(bars, signalBarIdx, { side, stop, target, lots = 0.1, maxHoldBars = 24, regime = "unknown" }) {
  const entryIdx = signalBarIdx + 1;
  if (entryIdx >= bars.length) return null;
  const entry = bars[entryIdx].open;
  const dir = side === "BUY" ? 1 : -1;
  const risk = dir * (entry - stop);
  if (!(risk > 0)) return null;
  const tp = dir * (target - entry) >= 1.2 * risk ? target : entry + dir * 2.0 * risk;

  let exitIdx = Math.min(bars.length - 1, entryIdx + maxHoldBars);
  let exitPrice = bars[exitIdx].close;
  let exitReason = "time_exit";

  for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + maxHoldBars); j += 1) {
    const b = bars[j];
    const hitStop = dir > 0 ? b.low <= stop : b.high >= stop;
    const hitTarget = dir > 0 ? b.high >= tp : b.low <= tp;
    // Conservative stop-first resolution when both stop and target lie within one closed bar.
    if (hitStop) {
      exitIdx = j;
      exitPrice = stop;
      exitReason = "stop";
      break;
    }
    if (hitTarget) {
      exitIdx = j;
      exitPrice = tp;
      exitReason = "target";
      break;
    }
  }

  return {
    side,
    entry,
    exit: exitPrice,
    stop,
    lots,
    open_ms: bars[entryIdx].time * 1000,
    close_ms: Date.parse(bars[exitIdx].close_time),
    session: utcSessionOf(bars[entryIdx].time * 1000),
    regime,
    mode: "intraday",
    exit_idx: exitIdx,
    exit_reason: exitReason
  };
}

/**
 * Pure causal walk: evaluates `detector` ("amd" | "harmonic") bar by bar on closed history only,
 * executes next-bar-open counterfactual trades under realistic costs, and anchors a price-free digest.
 */
export async function runPatternShadowStudy({
  bars = [],
  detector = "amd",
  symbol = "XAUUSD",
  brokerSource = null,
  timeframe = "M15",
  atr = null,
  asOfMs = Date.now(),
  costModel = DEFAULT_REALISTIC_COST_MODEL,
  stressMultipliers = [1, 1.5, 2],
  gitCommit = "unknown",
  day = null,
  minBars = 40,
  scales = [2],
  maxHoldBars = 24
} = {}) {
  if (!["amd", "harmonic"].includes(detector)) throw new Error(`Unsupported detector: ${detector}`);
  const validated = validateQuantBars(bars, { timeframe, asOfMs });
  const validBars = validated.bars;
  const trades = [];
  const readings = [];
  let busyUntil = -1;

  for (let i = minBars - 1; i < validBars.length - 1; i += 1) {
    const slice = validBars.slice(0, i + 1);
    if (detector === "amd") {
      const res = analyzeAmd(slice, { atr15: atr, atr1h: atr ? atr * 2 : null });
      const pub = amdReading(res);
      readings.push({ index: i, ...pub });
      if (i > busyUntil && res.state === "DISTRIBUTION" && res.direction !== 0 && res.manipulation?.extreme_price != null) {
        const sim = simulateStopFirstTrade(validBars, i, {
          side: res.direction > 0 ? "BUY" : "SELL",
          stop: res.manipulation.extreme_price - res.direction * 0.1,
          target: res.distribution?.draw_target,
          maxHoldBars
        });
        if (sim) {
          busyUntil = sim.exit_idx;
          trades.push(sim);
        }
      }
    } else {
      const res = detectHarmonicPatterns(slice, { timeframe, atr, scales, minBars });
      const pub = harmonicReading(res);
      readings.push({ index: i, count: pub.patterns.length, top_state: pub.patterns[0]?.state ?? null });
      const top = res.patterns.find((p) => p.state === "REVERSAL_CONFIRMED");
      if (i > busyUntil && top) {
        const stopLevel = top.direction > 0 ? Math.min(top.points.X, top.prz.prz_low) - 0.5 : Math.max(top.points.X, top.prz.prz_high) + 0.5;
        const sim = simulateStopFirstTrade(validBars, i, {
          side: top.direction > 0 ? "BUY" : "SELL",
          stop: stopLevel,
          target: top.points.C,
          maxHoldBars
        });
        if (sim) {
          busyUntil = sim.exit_idx;
          trades.push(sim);
        }
      }
    }
  }

  const experiment = await runQuantExperiment({
    bars: validBars,
    trades,
    symbol,
    brokerSource,
    timeframe,
    asOfMs,
    costModel,
    stressMultipliers,
    gitCommit,
    strategyId: `shadow_${detector}`
  });

  // Anchor strictly price-free summary + dataset provenance into ADR-0021 hash chain.
  const studyDay = day ?? new Date(asOfMs).toISOString().slice(0, 10);
  const tsUtc = new Date(asOfMs).toISOString();
  const chain = [];
  chain.push(await appendChainedEvent(chain, {
    event_type: "shadow_study.dataset",
    ts_utc: tsUtc,
    payload: {
      detector,
      timeframe,
      dataset_sha256: experiment.dataset.dataset_sha256,
      bar_count: experiment.dataset.bar_count
    }
  }));
  chain.push(await appendChainedEvent(chain, {
    event_type: "shadow_study.completed",
    ts_utc: tsUtc,
    payload: {
      experiment_id: experiment.experiment_id,
      detector,
      readings_count: readings.length,
      trade_count: experiment.trade_count,
      net_r: experiment.summary.net_r,
      profit_factor: experiment.summary.profit_factor
    }
  }));

  const ledgerVerification = await verifyLedgerChain(chain);
  const ledgerAnchor = await buildLedgerAnchorReport({
    ledger: `shadow_${detector}`,
    day: studyDay,
    chain
  });

  return {
    schema: SHADOW_STUDY_SCHEMA,
    detector,
    timeframe,
    readings_count: readings.length,
    experiment,
    ledger_verification: ledgerVerification,
    ledger_anchor: ledgerAnchor
  };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--") && i + 1 < argv.length) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.input) {
    console.error("Usage: node scripts/quant-pattern-shadow-study.mjs --input <bars.json> [--detector amd|harmonic] [--out <study.json>]");
    process.exit(1);
  }
  const payload = JSON.parse(readFileSync(args.input, "utf8"));
  const res = await runPatternShadowStudy({
    ...payload,
    detector: args.detector || payload.detector || "amd"
  });
  const text = JSON.stringify(res, null, 2) + "\n";
  if (args.out) {
    writeFileSync(args.out, text, "utf8");
    console.log(`wrote ${args.out} (${res.experiment.experiment_id})`);
  } else {
    process.stdout.write(text);
  }
}
