// #755 (the Nexus part): the AMD panel's real inputs and the 1.5R shadow variant. The fixtures (test/fixtures/
// nexus-amd-inputs/*.json) are this seed's answers from the real code on main. No network: an in-memory KV and D1.
//   amd-booleans.json   GET /api/amd (src/amd-view.mjs readAmdView, wrapped as src/index.ts sends it) over 43 closed 15m
//                       bars whose accumulation box tops out 8 above its middle, so the draw target lies 1.59R from the
//                       distribution entry: amd_distribution and amd_distribution_15r both plan long (the agents' own
//                       plan(), src/strategy-agents.mjs, recorded by src/decision-engine.mjs strategyPlansOf). The
//                       strategy's direction is LONG (htf_bias BULLISH), lens B holds a fresh reclaimed sell-side sweep
//                       (lens_b_sweep 1) and the 15m HUD's footprint reads none (gmi_absorption 0). Each agent's
//                       record is src/plan-learning.mjs agentRecords over its resolved setups.
//   amd-zero.json       the same bars with the box's usual top: the draw target is under 1.5R, so only amd_distribution
//                       plans and amd_distribution_15r has none and no setup yet (record setups 0). The strategy's
//                       direction is NONE (htf_bias NEUTRAL), no lens B state, and the footprint reads a SELL WALL LIMIT
//                       (gmi_absorption -1).
//   ohlcv-m15.json, ohlcv-m15-zero.json   GET /api/ohlcv?timeframe=M15&limit=160 (market-data-ingestion/src/
//                       chart-reader.mjs readChartCandles) over each case's bars, for the page's chart.
// Since CTA's AMD3 (#762) the server writes the corroboration signed (+1 / -1 / 0), so amd-booleans.json (the name is
// historical) holds signed numbers; the render check's AMD3_SIGNED case still derives its own values from it
// (workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx), and the boolean chips are checked on literal inputs. test/nexus-amd-inputs.test.mjs checks each file against this seed, byte for byte.
// Regenerate:
//   node test/support/nexus-amd-inputs-seed.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { d1, kv } from "./liquidity-view-seed.mjs";

const MIN = 60_000, M15 = 15 * MIN;
const BASE = 4050;
const FIRST_OPEN = Date.parse("2026-12-01T08:00:00Z");
export const LAST_CLOSE = FIRST_OPEN + 43 * M15; // 18:45 UTC, a Tuesday
export const NOW = LAST_CLOSE + MIN;
const iso = (ms) => new Date(ms).toISOString();
const here = dirname(fileURLToPath(import.meta.url));
export const DIR = join(here, "../fixtures/nexus-amd-inputs");
export const FILES = { "amd-booleans.json": "booleans", "amd-zero.json": "zero", "ohlcv-m15.json": "ohlcv", "ohlcv-m15-zero.json": "ohlcvZero" };

const r2 = (x) => Math.round(x * 100) / 100;
const bar = (i, o, h, l, c) => {
  const t = FIRST_OPEN + i * M15;
  return { time: t / 1000, open_time: iso(t), close_time: iso(t + M15), open: r2(BASE + o), high: r2(BASE + h), low: r2(BASE + l), close: r2(BASE + c), volume: 100 };
};

/**
 * test/amd-view.test.mjs' distribution series around BASE: a 40-bar accumulation box, a sweep of its low that is
 * reclaimed, then a displaced break of the last swing high (the MSS) with an unfilled FVG. With `top`, every fourth of
 * the box's first 30 bars reaches BASE + top, so the box (and its draw target) tops out there.
 */
export function amdBars(top = null) {
  const acc = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return bar(i, -0.5, 2.3, -1.2, 0.5);
    if (i === 37) return bar(i, 0.5, 1.2, -2.3, -0.5);
    if (top != null && i < 30 && i % 4 === 0) return bar(i, -0.5, top, -1.5, 0.5);
    return i % 2 === 0 ? bar(i, -0.5, 2.0, -1.5, 0.5) : bar(i, 0.5, 1.5, -2.0, -0.5);
  });
  return [...acc, bar(40, -1.0, -0.8, -4.5, -1.2), bar(41, -1.0, 3.0, -1.0, 2.8), bar(42, 2.8, 4.0, 0.5, 3.6)];
}

/** A resolved setup as the plan learner keeps it (its control arm: r, filled, the exit). */
const setupsOf = async (agent, rows) => {
  const { CONTROL_ARM } = await import("../../src/plan-learning.mjs");
  return rows.map(([r, f, s]) => ({ agent, context: "trend", results: { [CONTROL_ARM]: { r, f, s } } }));
};

/** One case over the real readAmdView; `tf` (AMD per timeframe, 2026-12-02) is passed only when given, so the default call is main's. */
export async function amdCase({ top, direction, lensSweep, footprint, records, tf }) {
  const { readAmdView } = await import("../../src/amd-view.mjs");
  const { analyzeAmd, amdReading } = await import("../../src/amd-analyzer.mjs");
  const { amdInputsOf } = await import("../../src/amd-inputs.mjs");
  const { agentContext, agentPlans, agentStatuses } = await import("../../src/strategy-agents.mjs");
  const { DECISION_LATEST_KEY, strategyPlansOf } = await import("../../src/decision-engine.mjs");
  const { CONTROL_ARM, PLAN_LEARNING_KEY, agentRecords } = await import("../../src/plan-learning.mjs");
  const { LIQUIDITY_STATE_KEY } = await import("../../src/liquidity-lens.mjs");
  const { resetLensStateMemoForTests } = await import("../../src/lens-policy.mjs");
  const { readFileSync } = await import("node:fs");
  resetLensStateMemoForTests();
  const store = kv(), db = d1();
  const bars = amdBars(top);
  await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ series: "OANDA:XAUUSD|15m", fetched_at: iso(NOW - MIN), candles: bars }));
  const liquidityState = lensSweep ? { at_ms: NOW - MIN, facts: { sweep: { side: "sell_side", age_min: 6, vol_pctl: 0.92, reclaimed: true } } } : null;
  if (liquidityState) await store.put(LIQUIDITY_STATE_KEY, JSON.stringify(liquidityState));
  const m15Snapshot = { huds: { fabio_amt: { fields: { footprint_status: footprint } } } };
  await store.put("hud:15:latest", JSON.stringify(m15Snapshot));
  const strategy = { price: bars.at(-1).close, atr_h1: 8, direction, key_levels: { zones: [{ low: BASE + 20, high: BASE + 24, label: "R2", major: true }] } };

  // The latest decision as the engine records it: the AMD state from the same inputs (amdInputsOf, one rule with the
  // view), each agent's plan on each side, and the shadow agents' statuses under the deployed STRATEGY_AGENTS_LIVE.
  const inputs = amdInputsOf({ strategy, liquidityState, m15Snapshot, now: NOW });
  const amd = analyzeAmd(bars, { atr15: 4, atr1h: 8, htfBias: inputs.htfBias, corroboration: inputs.corroboration });
  const live = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8").match(/"STRATEGY_AGENTS_LIVE"\s*:\s*"([^"]*)"/)[1];
  const statuses = agentStatuses({ STRATEGY_AGENTS_LIVE: live, STRATEGY_AGENTS_MODE: "on", AMD_MODE: "record" });
  const ctx = agentContext({ strategy, bars, amd });
  const strategy_plans = strategyPlansOf({ long: { plans: agentPlans(1, ctx, statuses) }, short: { plans: agentPlans(-1, ctx, statuses) } });
  await store.put(DECISION_LATEST_KEY, JSON.stringify({ decision_key: `OANDA:XAUUSD:15:${LAST_CLOSE - M15}`, bar_close: iso(LAST_CLOSE), amd: amdReading(amd), strategy_plans, trade: null }));

  // Each agent's record over its resolved setups, and amd_distribution's recent setups (plan_setups).
  const setups = [];
  for (const [agent, rows] of Object.entries(records)) setups.push(...(await setupsOf(agent, rows)));
  await store.put(PLAN_LEARNING_KEY, JSON.stringify({ agents: agentRecords(setups) }));
  db.raw.exec("CREATE TABLE plan_setups (agent TEXT, side TEXT, opened_at TEXT, action TEXT, at_level INTEGER, status TEXT, results_json TEXT)");
  const ins = db.raw.prepare("INSERT INTO plan_setups VALUES (?, ?, ?, ?, ?, ?, ?)");
  ins.run("amd_distribution", "BUY", iso(LAST_CLOSE - 8 * M15), "ENTER_LIMIT", 0, "resolved", JSON.stringify({ [CONTROL_ARM]: { s: "target", r: 1.6, f: 1 } }));
  ins.run("amd_distribution", "SELL", iso(LAST_CLOSE - 30 * M15), "ENTER_LIMIT", 0, "resolved", JSON.stringify({ [CONTROL_ARM]: { s: "stop", r: -1, f: 1 } }));

  return { status: "ok", ...(await readAmdView({ AMD_MODE: "record", DB: db, SIGNAL_CACHE: store }, { now: NOW, strategy, ...(tf === undefined ? {} : { tf }) })) };
}

const BASE_RECORD = [[1.6, 1, "target"], [-1, 1, "stop"], [2.1, 1, "target"], [0, 0, "lapse"], [-1, 1, "stop"], [1.2, 1, "target"], [-1, 1, "stop"], [1.8, 1, "target"]];
export const BOOLEANS_CASE = Object.freeze({
  top: 8, direction: "LONG", lensSweep: true, footprint: "NEUTRAL",
  records: { amd_distribution: BASE_RECORD, amd_distribution_15r: [[1.8, 1, "target"], [-1, 1, "stop"], [2.2, 1, "target"], [0, 0, "lapse"], [1.6, 1, "target"]] }
});
export const seedBooleans = () => amdCase(BOOLEANS_CASE);
export const seedZero = () => amdCase({ top: null, direction: "NONE", lensSweep: false, footprint: "SELL WALL LIMIT", records: { amd_distribution: BASE_RECORD } });

export async function seedOhlcv(top = 8) {
  const { SERIES, writeSeries } = await import("../../market-data-ingestion/src/tradingview-source.mjs");
  const { readChartCandles } = await import("../../market-data-ingestion/src/chart-reader.mjs");
  const cache = kv();
  const spec = SERIES.find((s) => s.key === "OANDA:XAUUSD|15m");
  const candles = amdBars(top).map((c) => ({ ...c, src: "mt5-feed" }));
  await writeSeries(cache, spec, { series: spec.key, symbol: spec.symbol, interval: spec.interval, timeframe: spec.timeframe, fetched_at: iso(NOW - MIN), candle_count: candles.length, candles });
  const r = await readChartCandles({ MARKET_DATA_CACHE: cache }, { timeframe: "M15", limit: 160 });
  if (r.status !== 200) throw new Error(`readChartCandles: ${JSON.stringify(r)}`);
  return r.body;
}

export async function seedAll() {
  return { booleans: await seedBooleans(), zero: await seedZero(), ohlcv: await seedOhlcv(8), ohlcvZero: await seedOhlcv(null) };
}

if (process.argv.includes("--write")) {
  const all = JSON.parse(JSON.stringify(await seedAll()));
  mkdirSync(DIR, { recursive: true });
  for (const [file, k] of Object.entries(FILES)) writeFileSync(join(DIR, file), JSON.stringify(all[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).join(", ")} to ${DIR}`);
}
