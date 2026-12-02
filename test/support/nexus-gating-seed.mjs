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
import { assess, buildDecisionRecord, decisionKeyFor, DECISION_LATEST_KEY, ensureDecisionSchema, resetDecisionSchemaCacheForTests, modeThresholds } from "../../src/decision-engine.mjs";
import { executionGatingStamp } from "../../src/execution-gating.mjs";
import { readGatingView } from "../../src/gating-view.mjs";
import { resetFeatureSwitchMemoForTests } from "../../src/feature-switch-store.mjs";
import { readSettings, resetOmegaBrokerSchemaForTests } from "../../src/omega-broker.mjs";
import { resetCellGateMemoForTests, resetDecisionHistoryMemoForTests, resetFeedBasisMemoForTests } from "../../src/ea-signal.mjs";
import { resetKnobCache } from "../../src/council-knobs.mjs";
import { resetStrategyArmSchemaCacheForTests, STRATEGY_ARMS_KEY } from "../../src/strategy-arm.mjs";
import { d1, kv } from "../fixtures/mode-shadow.mjs";
import { wranglerVars } from "./nexus-fs1-seed.mjs";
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

const room = (key, lean, action) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: CLOSE, stale: false });
/** The engine's inputs: four rooms and Macro lean bullish, News Daily bearish; the strategy engine's long setup at price. */
export function loadedOf(zones) {
  return {
    inputs: { calendar: { events: [] }, m15Bars: [] },
    strategy: { decision: "BUY", state: "SETUP_READY", direction: "LONG", confidence: 0.6, alignment: 0.5, headline: "The long setup is ready.", price: 4000, atr_h1: 10, key_levels: { zones: zones.map((z) => ({ ...z })) }, plan: { at_level: true } },
    global: { timeframes: [room("D1", 0.5, "BUY"), room("H4", 0.4, "BUY"), room("H1", 0.3, "BUY"), room("M15", 0.35, "BUY"), room("NEWS", -0.2, "SELL"), room("MACRO", 0.1, "WAIT")] },
    correlations: null, regime: "normal-trending"
  };
}
const council = (entry_type) => ({ model: "council-model", answer: { stance: "BUY", bias: "BULLISH", confidence: 0.7, entry_type, target: "tp1", summary: "Decision BUY, bias bullish: the rooms lean up.", reasons: ["The rooms lean bullish."], risks: [], weighed: [] } });
/** The env the decisions were made with: the B-11 weighted witnesses, as production runs them. */
const DECISION_ENV = Object.freeze({ GLOBAL_DECISION_WEIGHTED: "true" });

/** One decision record from the real engine. */
export function decisionOf(zones, entryType) {
  const loaded = loadedOf(zones);
  const assessment = assess(loaded, { now: NOW, env: DECISION_ENV });
  const record = buildDecisionRecord({ key: decisionKeyFor(CLOSE), barClose: CLOSE, loaded, assessment, council: council(entryType), now: NOW, env: DECISION_ENV });
  // RFC2c: the execution-gating record runDecisionEngine adds at the switches' default ("record"), Omega's limit_first on.
  const eg = executionGatingStamp(record, { env: DECISION_ENV, strategy: loaded.strategy, inputs: loaded.inputs, assessment, thresholds: modeThresholds(DECISION_ENV.TRADING_MODE), limitFirst: true, entryZone: "edge" });
  if (eg.stamp) record.execution_gating = eg.stamp;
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
  return env;
}

/** Omega's planner record as src/omega-broker.mjs writes it (omega_events, action "plan", actor "engine"). */
export function storePlan(env, detail, ms = NOW - 60_000) {
  env.DB.raw.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'engine', 'plan', ?)").run(ms, JSON.stringify(detail));
}
/** The trigger's sentence the signal awaits (src/ea-signal.mjs entryTriggerFor, a market BUY with no 5m confirmation). */
export const TRIGGER_NOTE = "waiting for a verified 5m (or 15m) Prophet buy confirmation";

/** The route's body for one stored decision (or none) and Omega's stored plan (or none). */
export async function bodyFor(decision, plan = null) {
  const env = await freshEnv();
  if (decision) {
    await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify(decision));
    // Stored in D1 too, as the engine stores it: the RFC2c part lists the latest decisions' execution_gating from there.
    env.DB.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)").run(decision.decision_key, decision.bar_close, decision.decided_at, decision.stance, decision.confidence ?? null, decision.source, JSON.stringify(decision));
  }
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
