#!/usr/bin/env node
// Unified offline Node quantitative experiment runner and cost-stress exporter (`xauusd#716` Q3).
// Consumes canonical bars and simulated trade inputs without touching Worker runtime or secrets.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDatasetManifest, sha256Hex } from "../src/quant-dataset.mjs";
import {
  DEFAULT_REALISTIC_COST_MODEL,
  applyExecutionCosts,
  stressCostModels
} from "../src/quant-cost-model.mjs";

export const EXPERIMENT_SCHEMA = "cryptophys.quant-experiment.v1";

const r4 = (x) => Math.round(x * 10000) / 10000;

export function summarizeTradeR(trades = []) {
  const rs = trades.map((t) => Number(t.net_r)).filter(Number.isFinite);
  const n = rs.length;
  if (!n) {
    return { count: 0, wins: 0, losses: 0, net_r: 0, expectancy_r: 0, win_rate: 0, profit_factor: 0, max_dd_r: 0 };
  }
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let eq = 0;
  let peak = 0;
  let maxDd = 0;
  for (const r of rs) {
    if (r > 0) {
      wins += 1;
      grossWin += r;
    } else if (r < 0) {
      losses += 1;
      grossLoss += Math.abs(r);
    }
    eq += r;
    if (eq > peak) peak = eq;
    const dd = peak - eq;
    if (dd > maxDd) maxDd = dd;
  }
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 999 : 0;
  return {
    count: n,
    wins,
    losses,
    net_r: r4(eq),
    expectancy_r: r4(eq / n),
    win_rate: r4(wins / n),
    profit_factor: r4(pf),
    max_dd_r: r4(maxDd)
  };
}

/**
 * Pure: builds canonical dataset manifest, evaluates trade costs, runs cost-stress ladder,
 * and emits deterministic `cryptophys.quant-experiment.v1` JSON payload.
 */
export async function runQuantExperiment({
  bars = [],
  trades = [],
  symbol = "XAUUSD",
  brokerSource = null,
  timeframe = "M15",
  asOfMs = Date.now(),
  costModel = DEFAULT_REALISTIC_COST_MODEL,
  stressMultipliers = [1, 1.5, 2],
  gitCommit = "unknown",
  strategyId = "unspecified",
  seed = 7
} = {}) {
  const dataset = await buildDatasetManifest({ symbol, brokerSource, timeframe, bars, asOfMs });
  const evaluated = trades.map((t, idx) => ({
    trade_index: idx,
    side: t.side,
    open_ms: t.open_ms ?? Date.parse(t.open_time || ""),
    close_ms: t.close_ms ?? Date.parse(t.close_time || ""),
    regime: t.regime ?? "unknown",
    session: t.session ?? "unknown",
    mode: t.mode ?? "intraday",
    ...applyExecutionCosts(t, costModel)
  }));

  const stressLadder = stressCostModels(costModel, stressMultipliers).map((stressedModel) => {
    const res = trades.map((t) => applyExecutionCosts(t, stressedModel));
    return {
      model_id: stressedModel.id,
      stress_multiplier: stressedModel.stress_multiplier,
      summary: summarizeTradeR(res)
    };
  });

  const summary = summarizeTradeR(evaluated);
  // The evaluated trades and the effective cost settings are part of the id (the #721 review, P2): two runs on the
  // same bars and model id but different trades or custom costs no longer share an experiment_id.
  const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));
  const idSeed = JSON.stringify({
    strategy_id: strategyId,
    git_commit: gitCommit,
    dataset_sha256: dataset.dataset_sha256,
    cost_model_id: costModel.id,
    cost_model_sha256: await sha256Hex(canonical(costModel)),
    trades_sha256: await sha256Hex(canonical(evaluated)),
    seed,
    trade_count: evaluated.length
  });
  const experimentId = (await sha256Hex(idSeed)).slice(0, 24);

  return {
    schema: EXPERIMENT_SCHEMA,
    experiment_id: experimentId,
    created_at_utc: new Date(asOfMs).toISOString(),
    git_commit: gitCommit,
    strategy_id: strategyId,
    seed,
    dataset,
    cost_model_id: costModel.id,
    trade_count: evaluated.length,
    trades: evaluated,
    summary,
    stress_ladder: stressLadder
  };
}

/** The keys a study report or committed artifact must never carry (quant_validator.py FORBIDDEN_KEYS, plus geometry). */
export const PRICE_KEYS = Object.freeze([
  "entry", "exit", "stop", "tp", "tp1", "tp2", "entry_price", "exit_price", "stop_loss", "take_profit", "lots", "volume",
  "balance", "equity", "account_number", "price", "open", "high", "low", "close", "extreme", "draw", "fvg", "geometry"
]);

/** Pure: the paths of every forbidden key in `obj` (empty when it is price-free). */
export function priceKeysIn(obj, keys = PRICE_KEYS, at = "$") {
  const found = [];
  if (Array.isArray(obj)) obj.forEach((v, i) => found.push(...priceKeysIn(v, keys, `${at}[${i}]`)));
  else if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      if (keys.includes(k)) found.push(`${at}.${k}`);
      found.push(...priceKeysIn(v, keys, `${at}.${k}`));
    }
  }
  return found;
}

/** Throws when `obj` carries a forbidden key: a report or artifact that leaves the machine stays price-free. */
export function assertPriceFree(obj, label = "report") {
  const found = priceKeysIn(obj);
  if (found.length) throw new Error(`${label} is not price-free: ${found.slice(0, 5).join(", ")}`);
  return obj;
}

/** Pure: an experiment's evaluated trades reduced to the validator's inputs (R, times, labels), never a price. */
export function priceFreeTrades(evaluated = [], splitOf = () => null) {
  return evaluated.map((t) => {
    const split = splitOf(t);
    return {
      net_r: t.net_r, gross_r: t.gross_r, cost_r: t.cost_r, side: t.side, open_ms: t.open_ms, close_ms: t.close_ms,
      regime: t.regime ?? "unknown", session: t.session ?? "unknown", mode: t.mode ?? "intraday",
      ...(split ? { split } : {})
    };
  });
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
    console.error("Usage: node scripts/quant-replay-cli.mjs --input <experiment-input.json> [--out <artifact.json>]");
    process.exit(1);
  }
  const input = JSON.parse(readFileSync(args.input, "utf8"));
  const out = await runQuantExperiment(input);
  const text = JSON.stringify(out, null, 2) + "\n";
  if (args.out) {
    writeFileSync(args.out, text, "utf8");
    console.log(`wrote ${args.out} (${out.experiment_id})`);
  } else {
    process.stdout.write(text);
  }
}
