// The Nexus Gating page's fixtures (test/fixtures/nexus-gating/*.json) are this seed's answers: GET /api/gating's body
// (src/index.ts: { status: "ok", ...readGatingView(env) }) over decisions built by the real Decision Engine
// (assess, buildDecisionRecord: guardrailsFor's checks, the witness cards, the quorum, decide's overruled), stored where
// the engine stores them (KV decision-engine:latest), and read with the production config (wrangler.jsonc's vars), the
// real FS1 payload, the real Omega settings and the stored signal state (the EA control in KV, Omega's last planner record
// in D1 omega_events, as src/omega-broker.mjs writes it), so the page's contract never drifts:
//   gating.json         mixed: the council's BUY held back by the room check (price squeezed between key zones): the long
//                       side fails room alone, the short side fails quorum and room; the stance WAIT, so every execution
//                       gate is unread. The room details print the zones' prices: the body carries them masked.
//   gating-pass.json    pass: room to move, the council's BUY as a limit entry: every guardrail passes on the long side;
//                       Omega's stored plan for it has no awaiting_reason, so the EA receives BUY and the gates pass or
//                       do not apply.
//   gating-trigger.json fail at execution: the same BUY as a market entry with no 5m confirmation yet: Omega's stored
//                       plan carries the trigger's sentence as awaiting_reason, so the EA receives NONE and the gates
//                       after the trigger are unread.
//   gating-noplan.json  the pass decision with no stored plan for it (Omega's last plan is an older decision's): the
//                       signal and the gates are unread, with the reason (the view never computes the signal).
//   gating-prz.json     the pass decision carrying the real harmonic PRZ record (PR-RFC2b): the harmonic_prz that
//                       HARMONIC_PRZ_LEVEL_MODE "record" wrote on the frozen 2026-11-20 22:00 production capture
//                       (test/support/nexus-harmonic-prz-seed.mjs captureRun), shown read only beside the switch.
//   gating-empty.json   no decision stored yet: the decision parts are null; thresholds, switches, config and Omega answer.
//   gating-off.json, gating-error.json  src/index.ts' 404 (INTEL_VIEWS off) and 500 (readGatingView threw) bodies.
// test/nexus-gating-page.test.mjs checks each file against this seed, byte for byte. After a change to readGatingView or
// to what it reads, regenerate them: node test/support/nexus-gating-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assess, buildDecisionRecord, decisionKeyFor, DECISION_LATEST_KEY, DECISION_SCHEMA_SQL, ensureDecisionSchema, resetDecisionSchemaCacheForTests, modeThresholds } from "../../src/decision-engine.mjs";
import { executionGatingStamp } from "../../src/execution-gating.mjs";
import { preCouncilGates, preGatesStamp } from "../../src/pre-council-gates.mjs";
import { orbRegimeStamp } from "../../src/orb-regime-router.mjs";
import { smcObZones } from "../../src/smc-zone-ahead.mjs";
import { readGatingView } from "../../src/gating-view.mjs";
import { resetFeatureSwitchMemoForTests } from "../../src/feature-switch-store.mjs";
import { readSettings, resetOmegaBrokerSchemaForTests } from "../../src/omega-broker.mjs";
import { resetCellGateMemoForTests, resetDecisionHistoryMemoForTests, resetFeedBasisMemoForTests } from "../../src/ea-signal.mjs";
import { resetKnobCache } from "../../src/council-knobs.mjs";
import { resetStrategyArmSchemaCacheForTests, STRATEGY_ARMS_KEY } from "../../src/strategy-arm.mjs";
import { d1, kv } from "../fixtures/mode-shadow.mjs";
import { wranglerVars } from "./nexus-fs1-seed.mjs";
import { PLAN_LEARNING_KEY, PLAN_LEARNING_VERSION, CONTROL_ARM, RANGE_ALL_SOURCE, RANGE_ALL_DAILY_CAP, cellEvidence } from "../../src/plan-learning.mjs";
import { CELL_GATE } from "../../src/htf-cells.mjs";
import { captureInputs, captureRun } from "./nexus-harmonic-prz-seed.mjs";

/** The 15m bar the decisions close (a Wednesday, the market open), and the read 7 minutes later (fresh, ok). */
export const CLOSE = "2026-12-02T08:45:00.000Z";
export const NOW = Date.parse(CLOSE) + 7 * 60_000;

/** src/index.ts GET /api/gating: INTEL_VIEWS off answers 404 with this body, a readGatingView failure 500 with this one. */
export const OFF_BODY = { status: "not_found", reason: "intel_views_off" };
export const ERROR_BODY = { status: "error", error: "gating_unavailable" };

const zone = (low, high, label) => ({ low, high, price: (low + high) / 2, candidate: true, label });
/** Room to move: the nearest key zones below and above price 3.2 times the 1H average range apart. */
export const OPEN_ZONES = Object.freeze([zone(3995, 3998, "1H swing low"), zone(3980, 3980, "4H pivot S1"), zone(4030, 4032, "1H swing high"), zone(4050, 4050, "Daily R1")]);
/** Squeezed: the nearest key zones below and above price 0.7 times the 1H average range apart. */
export const TIGHT_ZONES = Object.freeze([zone(3990, 3997, "1H swing low"), zone(4004, 4010, "15m swing high"), zone(3960, 3962, "4H pivot S1"), zone(4040, 4042, "1H swing high"), zone(4060, 4062, "Daily R1")]);

/**
 * PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE "record", wrangler.jsonc's): the strategy's SMC OBs, as smcObInputs gives them: a 1H
 * swing Supply OB 0.4 ATR over price (sell-side dominance 0.7: buy_pct 0.3) and a weak 15m internal Demand OB
 * under it. The decisions then record what the check would have decided (decision.smc_zone_ahead); nothing else changes.
 */
export const SMC_OB = Object.freeze({
  mode: "record", atr_h1: 10, trend: 0.4, levels: 4, charts: { "15m": 500, "1H": 500, "4H": 500, daily: 500 },
  zones: smcObZones({
    "60": { order_blocks: [{ state: "active", side: "supply", tier: "swing", top: 4010, bottom: 4004, mitigation_pct: 0.2, buy_pct: 0.3, vol_total: 4200, origin_time: Date.parse("2026-12-02T03:00:00Z") }] },
    "15": { order_blocks: [{ state: "active", side: "demand", tier: "internal", top: 3992, bottom: 3989, mitigation_pct: 0.5, buy_pct: null, vol_total: null, origin_time: Date.parse("2026-12-02T06:30:00Z") }] }
  })
});
const room = (key, lean, action) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: CLOSE, stale: false });
/** The engine's inputs: four rooms and Macro lean bullish, News Daily bearish; the strategy engine's long setup at price. */
export function loadedOf(zones) {
  return {
    inputs: { calendar: { events: [] }, m15Bars: [] },
    strategy: { decision: "BUY", state: "SETUP_READY", direction: "LONG", confidence: 0.6, alignment: 0.5, headline: "The long setup is ready.", price: 4000, atr_h1: 10, key_levels: { zones: zones.map((z) => ({ ...z })) }, plan: { at_level: true }, smc_ob: SMC_OB },
    global: { timeframes: [room("D1", 0.5, "BUY"), room("H4", 0.4, "BUY"), room("H1", 0.3, "BUY"), room("M15", 0.35, "BUY"), room("NEWS", -0.2, "SELL"), room("MACRO", 0.1, "WAIT")] },
    correlations: null, regime: "normal-trending"
  };
}
const council = (entry_type) => ({ model: "council-model", answer: { stance: "BUY", bias: "BULLISH", confidence: 0.7, entry_type, target: "tp1", summary: "Decision BUY, bias bullish: the rooms lean up.", reasons: ["The rooms lean bullish."], risks: [], weighed: [] } });
/** The env the decisions were made with: the B-11 weighted witnesses, as production runs them. */
// ICT_SETUP_MODE "record" as deployed (wrangler.jsonc): the decisions carry decision.ict_setup for the ICT node.
const DECISION_ENV = Object.freeze({ GLOBAL_DECISION_WEIGHTED: "true", ICT_SETUP_MODE: "record", MSS_WITNESS_MODE: "record" });

/** One decision record from the real engine. */
export function decisionOf(zones, entryType) {
  const loaded = loadedOf(zones);
  const assessment = assess(loaded, { now: NOW, env: DECISION_ENV });
  const record = buildDecisionRecord({ key: decisionKeyFor(CLOSE), barClose: CLOSE, loaded, assessment, council: council(entryType), now: NOW, env: DECISION_ENV });
  // RFC2c: the execution-gating record runDecisionEngine adds at the switches' default ("record"), Omega's limit_first on.
  const eg = executionGatingStamp(record, { env: DECISION_ENV, strategy: loaded.strategy, inputs: loaded.inputs, assessment, thresholds: modeThresholds(DECISION_ENV.TRADING_MODE), limitFirst: true, entryZone: "edge" });
  if (eg.stamp) record.execution_gating = eg.stamp;
  // ORB_REGIME_ROUTER_MODE at its default ("record"), as runDecisionEngine stamps it.
  const orb = orbRegimeStamp(record, { env: DECISION_ENV, inputs: loaded.inputs, atrH1: loaded.strategy.atr_h1, h1Regime: loaded.regime });
  if (orb.stamp) record.execution_gating = { ...(record.execution_gating ?? {}), orb_regime: orb.stamp };
  // PRE_COUNCIL_GATES_MODE "record" as deployed (wrangler.jsonc): a high-impact USD event's blackout in force at this close,
  // so the stamp names what "on" would have held (the BUY) and the council call it would have removed.
  const pre = preCouncilGates(assessment.guards, { blackout: true, blackoutReason: "Core PCE Price Index m/m", tradingMode: "intraday", regime: loaded.regime, arms: null, cellGate: true, cellInputs: null });
  record.pre_gates = preGatesStamp(pre, { mode: "record", before: assessment.guards, stance: record.stance, councilSkipped: false, skipEnabled: true });
  return record;
}

/** A fresh AI Worker env with the production config: an empty KV and D1, the Omega settings row, no arm armed. */
export async function freshEnv() {
  resetFeatureSwitchMemoForTests();
  resetOmegaBrokerSchemaForTests();
  resetStrategyArmSchemaCacheForTests();
  resetCellGateMemoForTests();
  resetFeedBasisMemoForTests();
  resetDecisionHistoryMemoForTests();
  resetKnobCache();
  const env = { ...wranglerVars(), SIGNAL_CACHE: kv(), DB: d1() };
  await readSettings(env);
  resetDecisionSchemaCacheForTests();
  await ensureDecisionSchema(env.DB);
  await env.SIGNAL_CACHE.put(STRATEGY_ARMS_KEY, JSON.stringify({ version: 0, ids: [], at: NOW }));
  // CGE1 (CELL_GATE_EVIDENCE_MODE "record", wrangler.jsonc's): the plan learner's state with each range cell both ways,
  // from the real cellEvidence over a few setups (the 2026-12-03 case: sweep_reversal SELL neutral, 0 live setups and
  // range_all's plans from the WAIT decisions).
  await env.SIGNAL_CACHE.put(PLAN_LEARNING_KEY, JSON.stringify(seedLearnedState()));
  return env;
}

/** CGE1: a learned state's cells and cell_evidence over seeded setups (counts and R only). */
export function seedLearnedState() {
  const row = (i, agent, side, htf, r, src) => ({ decision_key: `OANDA:XAUUSD:15:${1796200000000 + i * 900_000}`, agent, side, htf, source: src, results: { [CONTROL_ARM]: { r } } });
  const live = [...Array.from({ length: 4 }, (_, i) => row(i, "sweep_reversal", "SELL", "with", 0.3, "live")), row(4, "range_fade", "BUY", "neutral", 0, "live")];
  const all = [...Array.from({ length: 12 }, (_, i) => row(20 + i, "sweep_reversal", "SELL", "neutral", i % 3 === 0 ? 0.6 : -0.2, "range_all")), row(40, "range_fade", "BUY", "neutral", 0.4, "range_all")];
  const ev = cellEvidence(live, all);
  return { version: PLAN_LEARNING_VERSION, cells: ev.live, cell_gate: CELL_GATE, cells_all: ev.all, cell_evidence: { mode: "record", source: RANGE_ALL_SOURCE, daily_cap: RANGE_ALL_DAILY_CAP, cells: ev.rows } };
}

/** Omega's planner record as src/omega-broker.mjs writes it (omega_events, action "plan", actor "engine"). */
export function storePlan(env, detail, ms = NOW - 60_000) {
  env.DB.raw.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'engine', 'plan', ?)").run(ms, JSON.stringify(detail));
}
/** The trigger's sentence the signal awaits (src/ea-signal.mjs entryTriggerFor, a market BUY with no 5m confirmation). */
export const TRIGGER_NOTE = "waiting for a verified 5m (or 15m) Prophet buy confirmation";

/**
 * The decision where the engine stores it: KV decision-engine:latest and (PR-RFC2b-SMC) its engine_decisions row, which
 * the page's 7-day smc_zone_ahead tally and the AMD rows' metrics read (one SELECT each).
 */
export async function storeDecision(env, decision) {
  await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify(decision));
  for (const sql of DECISION_SCHEMA_SQL) env.DB.raw.prepare(sql).run();
  env.DB.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(decision.decision_key, decision.bar_close, decision.decided_at, decision.stance, decision.confidence ?? null, decision.source, JSON.stringify(decision));
}

/** The route's body for one stored decision (or none) and Omega's stored plan (or none). */
export async function bodyFor(decision, plan = null) {
  const env = await freshEnv();
  if (decision) await storeDecision(env, decision);
  if (plan) storePlan(env, plan);
  return { status: "ok", ...(await readGatingView(env, { now: NOW })) };
}

/** The seeded answers (see the header). Deterministic: a fresh env and memo on every call. */
export async function seedGating() {
  const mixed = await bodyFor(decisionOf(TIGHT_ZONES, "limit"));
  const passDecision = decisionOf(OPEN_ZONES, "limit"), key = passDecision.decision_key;
  const pass = await bodyFor(passDecision, { notes: "live_not_armed", decision_key: key });
  const trigger = await bodyFor(decisionOf(OPEN_ZONES, "market"), { notes: "no_side", decision_key: key, awaiting_reason: TRIGGER_NOTE, awaiting_side: "BUY" });
  const noplan = await bodyFor(passDecision, { notes: "no_side", decision_key: "OANDA:XAUUSD:15:1796199300000" });
  const prz = await bodyFor({ ...passDecision, harmonic_prz: captureRun(await captureInputs("record")).record.harmonic_prz }, { notes: "live_not_armed", decision_key: key });
  const empty = await bodyFor(null);
  return JSON.parse(JSON.stringify({ mixed, pass, trigger, noplan, prz, empty, off: OFF_BODY, error: ERROR_BODY }));
}

/** The fixture files and the seed's answer each one holds. */
export const FILES = { "gating.json": "mixed", "gating-pass.json": "pass", "gating-trigger.json": "trigger", "gating-noplan.json": "noplan", "gating-prz.json": "prz", "gating-empty.json": "empty", "gating-off.json": "off", "gating-error.json": "error" };

// CLI: `node test/support/nexus-gating-seed.mjs --write` rewrites the fixtures from the seed.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = await seedGating();
  const dir = new URL("../fixtures/nexus-gating/", import.meta.url);
  for (const [name, key] of Object.entries(FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).length} fixtures to test/fixtures/nexus-gating/`);
}
