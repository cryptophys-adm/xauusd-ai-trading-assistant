// Capture harness for the shadow removal (owner 2026-12-12, "Setuju semua"): runs the Decision Engine end to end on
// the mode-shadow fixtures and hashes what a live path reads (the decision rows, the mode_shadow_plans rows, the plan
// learner's setups including source 'shadow' and 'range_both', which the mode selector reads) plus the pure shadow pass.
// The pins in test/fixtures/shadow-removal/capture.json were taken on main b9381d6 before the removal.
import { createHash } from "node:crypto";
import * as de from "../../src/decision-engine.mjs";
import * as pl from "../../src/plan-learning.mjs";
import * as ms from "../../src/mode-selector.mjs";
import * as au from "../../src/ai-usage.mjs";
import * as rt from "../../src/room-tuning.mjs";
import { resetCouncilSchemaForTests } from "../../src/strategy-council.mjs";
import { resetLedgerSchemaCacheForTests } from "../../src/signal-ledger.mjs";
import { resetStrategyArmSchemaCacheForTests } from "../../src/strategy-arm.mjs";
import { resetSessionSchemaForTests } from "../../src/cfc-session.mjs";
import { d1, kv, failingAi, ENV_BASE, loaded, CLOSE, NOW, risingBars } from "../fixtures/mode-shadow.mjs";

const HOUR = 3_600_000;
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const reset = () => { de.resetDecisionSchemaCacheForTests(); pl.resetPlanLearningSchemaCacheForTests(); ms.resetModeSchemaForTests(); au.resetAiUsageSchemaCacheForTests(); rt.resetRoomTuningCacheForTests(); resetCouncilSchemaForTests(); resetLedgerSchemaCacheForTests(); resetStrategyArmSchemaCacheForTests(); resetSessionSchemaForTests(); };
const rows = (db, sql) => { try { return db.raw.prepare(sql).all(); } catch { return []; } };
const answer = (stance, confidence = 0.7) => ({ answer: { stance, bias: "BULLISH", confidence, entry_type: "limit", target: "tp1", summary: `Decision ${stance}, bias bullish: test.`, reasons: ["test"], risks: ["test"] } });

// [name, env overrides, live mode, loaded overrides]. MODEL_ARENA unset is the code's "on" (the hook's gate); "off" is production.
export const SCENARIOS = [
  ["buy", {}, "intraday", {}],
  ["buy-arena-off", { MODEL_ARENA: "off" }, "intraday", {}],
  ["wait", {}, "intraday", { decision: "WAIT" }],
  ["skip", { COUNCIL_SKIP_BLOCKED: "on" }, "swing", {}],
  ["asked", { COUNCIL_SKIP_BLOCKED: "off" }, "swing", {}],
  ["scalp", {}, "scalp", {}],
  ["trend", {}, "intraday", { regime: "normal-trending" }],
  ["shadow-off", { MODE_SHADOW_EVIDENCE: "off" }, "intraday", {}]
];
export const PURE = [
  ["i-null", "intraday", null, {}], ["i-buy", "intraday", answer("BUY"), {}], ["i-wait", "intraday", answer("WAIT"), {}],
  ["i-sell", "intraday", answer("SELL"), {}], ["s-wait", "swing", answer("WAIT"), {}], ["sc-buy", "scalp", answer("BUY"), {}],
  ["i-trend", "intraday", null, { regime: "normal-trending" }]
];

/** One decision on a fresh database and KV (the schema caches reset): { env, out }. */
export async function decideOnce(over = {}, mode = "intraday", lo = {}) {
  reset();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: failingAi, ...ENV_BASE, ...over };
  await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
  const out = await de.runDecisionEngine(env, { barClose: CLOSE, now: NOW, clock: () => NOW + 5_000, loaded: loaded(lo) });
  return { env, out };
}

export async function captureScenario([, over, mode, lo]) {
  const { env, out } = await decideOnce(over, mode, lo);
  const dec = rows(env.DB, "SELECT decision_key, bar_close, decided_at, stance, confidence, source, decision_json FROM engine_decisions ORDER BY 1");
  const plans = rows(env.DB, "SELECT * FROM mode_shadow_plans ORDER BY 1, 2, 4");
  const learn = await pl.runPlanLearning(env, { now: Date.parse(CLOSE) + 3 * HOUR, bars: risingBars(Date.parse(CLOSE)) });
  const setups = rows(env.DB, "SELECT * FROM plan_setups ORDER BY setup_key");
  const { jobs, ...result } = out;
  return { result: sha(result), decisions: sha(dec), plans: sha(plans), plan_rows: plans.length, learn: sha(learn), setups: sha(setups), setup_sources: [...new Set(setups.map((s) => s.source))].sort() };
}

export function capturePure([, live, council, lo]) {
  const l = loaded(lo);
  const env = { ...ENV_BASE, TRADING_MODE: live };
  const assessment = de.assess(l, { now: NOW, env });
  return sha(de.shadowModeDecisions({ loaded: l, assessment, council, env, now: NOW }));
}

export async function captureAll() {
  const scenarios = {}, pure = {};
  for (const s of SCENARIOS) scenarios[s[0]] = await captureScenario(s);
  for (const p of PURE) pure[p[0]] = capturePure(p);
  return { scenarios, pure };
}
