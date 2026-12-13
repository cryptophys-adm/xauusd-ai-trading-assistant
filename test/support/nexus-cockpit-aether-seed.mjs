// The Nexus Aether page's fixtures (test/fixtures/nexus-cockpit/aether/*.json): the five bodies the page polls
// (workers/xauusd-nexus-dashboard/ui/src/pages/Aether.tsx), for a UI mockup of a busy, healthy system on Friday
// 2026-12-11 at 14:00 UTC (the market open). Deterministic: a fixed clock, seeded generators, a fresh D1 and KV per call.
//   overview.json          GET /api/aether/overview: the Nexus Worker answers env.AETHER.overview() (cryptophys-aether
//                          AetherReader -> src/reader.mjs aetherOverview). That service lives in another repository, so
//                          this body is HAND-BUILT in aetherOverview's exact shape (its keys, its weightingSummary,
//                          weightingProgress and syncChecks, mirrored below). Its numbers are tied to the readers here:
//                          the cards and the ingest log are what the real pushDecisionCards sent to a stub Aether over
//                          the seeded month; the weighting reports are the real weightingReport / witnessTuningReport of
//                          replays the real compareWeighting / compareWitnessWeights computed on seeded rooms; the canon
//                          ids, hashes and roles are cryptophys-aether's canon.generated.mjs (aether.canon.v1); the
//                          doctrine's rule texts are shortened (anchors and dates as the canon has them).
//   status.json            GET /api/aether/status: src/index.ts' body from the REAL readers (aetherPushStatus, packStatus,
//                          aetherSyncStatus, fetchEffectiveDoctrine) over the seeded D1 and a stub AETHER_READER whose
//                          overview() and sync() answer the overview above (the learned pack stored by the real
//                          pullLearnedPack from the approved knowledge items).
//   nexus-analytics.json   GET /api/aether/nexus-analytics: the REAL collectNexusAnalytics over the seeded D1 (Omega's
//                          bridge and intents, a week of room messages and their compliance checks).
//   weighting-engine.json  GET /api/weighting/engine: readWitnessTuning's body composed as it composes it, around the real
//                          compareWitnessWeights and ownerPinView over seeded stored decisions (the D1 read is the part
//                          not driven: the stored decisions are synthetic, in replayDecision's shape).
//   engine-decisions.json  GET /api/engine/decisions?limit=1: the REAL readDecisions and outcomeSummary over a WAIT decision
//                          built by the real Decision Engine (assess, buildDecisionRecord) and a month of engine:15 scores.
// No price, broker name or e-mail anywhere: the decision is a WAIT without key levels, Omega's intents carry no fill price
// (so the slippage is the reader's own no-sample value), the cards carry no text, and the decision's key and symbol lose
// the feed's vendor prefix (the one edit made to a reader's answer).
// Regenerate: node test/support/nexus-cockpit-aether-seed.mjs --write
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { d1, kv } from "../fixtures/mode-shadow.mjs";
import { wranglerVars } from "./nexus-fs1-seed.mjs";
import { goldClosedAt } from "../../src/market-hours.mjs";
import { pushDecisionCards, aetherPushStatus, weightingReport, resetAetherPushSchemaCacheForTests } from "../../src/aether-push.mjs";
import { pullLearnedPack, packStatus, resetAetherPackSchemaCacheForTests } from "../../src/aether-pack.mjs";
import { aetherSyncStatus, LOCAL_KB_SHA } from "../../src/aether-sync.mjs";
import { fetchEffectiveDoctrine, resetDoctrineConsumerCacheForTests } from "../../src/doctrine-consumer.mjs";
import { collectNexusAnalytics } from "../../src/nexus-analytics.mjs";
import { OMEGA_SCHEMA_SQL, resetOmegaBrokerSchemaForTests } from "../../src/omega-broker.mjs";
import { THREAD_SCHEMA_SQL, resetThreadSchemaCacheForTests } from "../../src/agent-threads.mjs";
import { COMPLIANCE_SCHEMA_SQL, resetComplianceSchemaCacheForTests } from "../../src/compliance.mjs";
import { resetShadowSchemaCacheForTests, resetShadowReadCacheForTests, signTestP } from "../../src/shadow-versions.mjs";
import { resetShadowKnowledgeSchemaCacheForTests } from "../../src/shadow-knowledge.mjs";
import { resetRoomRunsSchemaCacheForTests } from "../../src/room-runs.mjs";
import { resetLearnedLiveForTests } from "../../src/learned-live.mjs";
import { ensureOutcomeSchema, outcomeSummary, resetOutcomeSchemaCacheForTests, ENGINE_SUBJECT, SCORING, SCORING_VERSION } from "../../src/outcome-scoring.mjs";
import { WEIGHTING_DEFAULT, weightingId, weightingChange, neighbourPoints, agentWeight, TF_MS } from "../../src/weighting.mjs";
import { compareWeighting } from "../../src/weighting-replay.mjs";
import { familyOf } from "../../src/reputation.mjs";
import { REGIMES } from "../../src/market-regime.mjs";
import { EXTENDED_WITNESS_WEIGHTS, assess, buildDecisionRecord, decisionKeyFor, decisionEngineEnabled, ensureDecisionSchema, readDecisions, resetDecisionSchemaCacheForTests, DECISION_SCHEMA_SQL } from "../../src/decision-engine.mjs";
import { WITNESS_KEYS, compareWitnessWeights, neighbourWeights, ownerPinView, replayDecision, weightsChange, witnessTuningReport, witnessWeightsId } from "../../src/witness-tuning.mjs";

export const NOW_ISO = "2026-12-11T14:00:00.000Z";
export const NOW = Date.parse(NOW_ISO);
export const AETHER_FILES = { "overview.json": "overview", "status.json": "status", "nexus-analytics.json": "analytics", "weighting-engine.json": "weighting", "engine-decisions.json": "decisions" };

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const at = (s) => Date.parse(s);
const r3 = (x) => Math.round(x * 1000) / 1000;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
/** Seeded generator (mulberry32) and a string seed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const seedOf = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

// ---------------------------------------------------------------- the canon (cryptophys-aether canon.generated.mjs)

const CANON = Object.freeze({
  version: "aether.canon.v1",
  content_sha256: "88edb924a77172731a8a3eabbc42f5e7a96bec823d0da5cd3803a3668bdb021d",
  kb_version: 4,
  kb_content_sha256: LOCAL_KB_SHA, // the KB v4 hash both sides carry (kb_match ok)
  file_list: [
    { path: "canon/doctrine.json", sha256: "df139ba7021047872ec30ce12e88808fd235f6f5831a3e0709c25524ee02d964" },
    { path: "canon/roles.json", sha256: "17c63ede0e513b4666677ab4f317113f8a0926f0bbb7237dd9b1910d19121345" },
    { path: "canon/definitions.json", sha256: "81d81bdb9dd07d03f07d89ecb5ff51ec5d7e27c4e3ec2a04a6273bfab23eea61" },
    { path: "canon/indicator/kb-v4.json", sha256: "fbf09afcf4b8978ef3c8fcd775eaa4526c93ffbad2c5b65f8c11d0b538a09b1a" }
  ],
  kb: { version: 4, status: "derived_from_pine_ssot", sections: ["input_lanes", "field_dictionary", "decision_policy", "analysis_requirements", "limitations", "news_policy", "provenance"], input_lanes: ["tradingview_webhook", "local_computation", "local_engines", "naming_rule", "fundamental_news", "lane_rules"] },
  roles: [
    ["prophet_r38", "Prophet R38", "engine", "structure"], ["prophet_r37", "Prophet R37 (GMI shared core)", "engine", "structure"], ["gmi_v12_70", "GMI v12.70", "engine", "trend"],
    ["mizan", "CryptophysMizanLib", "library", "library"], ["r37_funnel", "R37 Funnel", "hud", "structure"], ["prophet", "Prophet", "hud", "structure"],
    ["trade_management", "Trade Management", "hud", "execution"], ["interstellar_eyes", "The Interstellar Eyes", "hud", "levels"], ["kinetic_engine", "Kinetic Engine (TVA)", "hud", "trend"],
    ["fabio_amt", "Fabio AMT Sensors", "hud", "volume"], ["chronos_matrix", "Chronos Matrix", "hud", "levels"], ["aegis_footprint", "Aegis Footprint Matrix", "hud", "order flow"],
    ["tactical_muscles", "Tactical Muscles", "hud", "momentum"], ["macro_aether", "Macro & Aether Sensors", "hud", "macro"], ["gabfx_price_action", "GABFX Price Action", "hud", "price action"],
    ["playbook_execution", "Playbook Execution", "hud", "execution"], ["decision_matrix", "Decision Matrix", "hud", "trend"], ["grid_bot_protocol", "Grid Bot Protocol", "hud", "execution"],
    ["supertrend", "Supertrend", "indicator", "trend"], ["order_blocks", "Order Blocks", "indicator", "order flow"], ["m15", "15m Desk", "desk", "timeframe desk"],
    ["h1", "1H Desk", "desk", "timeframe desk"], ["h4", "4H Desk", "desk", "timeframe desk"], ["d1", "D1 Desk", "desk", "timeframe desk"],
    ["htf", "Higher-Timeframe Desk", "desk", "higher timeframe"], ["news", "News Analyst", "desk", "fundamentals"], ["technical", "Technical Analyst", "desk", "price action"],
    ["risk", "Risk Manager", "desk", "risk"], ["moderator", "Moderator", "moderator", "moderator"]
  ].map(([id, name, kind, family]) => ({ id, name, kind, family })),
  definitions: ["outcome_scoring", "stuck_states", "reputation", "shadow_promotion", "parity", "compliance_checks", "decision_card"]
});
const CANON_SHA12 = CANON.content_sha256.slice(0, 12);

/** The doctrine in force: the canon's 20 rules (ids, classes, anchors, dates), their texts shortened for the mockup. */
const a = (fact, format, value) => ({ fact, format, value, canon_value: value });
const RULES = [
  ["execution_boundary", "constitutional", "2026-10", "2026-11-11", "No Worker places an order or reads a broker credential. Trades run only on the owner's own MetaTrader 5 terminal, at most 2% of equity per trade; a real account needs the typed LIVE arm.", "xauusd AGENTS.md rule 8; docs/SSOT.md", [a("omega.risk_pct_max", "num", 2), a("omega.live_arm_required", "bool", true)]],
  ["no_levels_to_kernel", "constitutional", "2026-11-05", "2026-11-11", "Reports to the kernel and decision cards to Aether never carry a price level, a size or order wording.", "xauusd docs/SSOT.md §2", []],
  ["kernel_rules", "constitutional", "2026-11", null, "Kernel calls use RPC Service Bindings without shared secrets; reports are info or warning, never critical; a denial is final.", "xauusd AGENTS.md rule 7", []],
  ["parity_trust_only", "constitutional", "2026-10", "2026-11-11", "Local engine trust comes only from the parity registry: 24 consecutive candles that match TradingView. Nothing is marked verified by hand.", "xauusd AGENTS.md rule 6", [a("parity.approval_candles", "num", 24), a("lanes.indicator_source", "text", "local")]],
  ["fail_closed_wait", "constitutional", "2026-10", "2026-11-11", "Missing evidence means WAIT, never a guess. A failed guardrail or a closed market is always WAIT.", "xauusd docs/SSOT.md, Decision Engine", []],
  ["learned_is_not_canon", "constitutional", "2026-11-07", "2026-11-11", "Learned knowledge is labelled as learned, cites its evidence and never redefines a canon field or rule.", "RFC_AETHER_KNOWLEDGE_GUARDIAN §0.4", []],
  ["promotion_by_owner", "constitutional", "2026-11-05", "2026-11-11", "No engine parameter, prompt or knowledge item is promoted automatically: candidates run in shadow and the owner approves a promotion PR.", "RFC_AETHER_KNOWLEDGE_GUARDIAN §9", []],
  ["doctrine_protocol", "constitutional", "2026-11-11", null, "The Knowledge Council checks every anchored fact against the running system daily; a drift measured twice goes to Cerebrum, which votes and executes.", "owner decision 2026-11-11", []],
  ["decision_engine_ssot", "operational", "2026-11-09", "2026-11-13", "The Decision Engine is the single decision: at every 15m close one council weighs the witnesses inside guardrails it cannot break. No card weighs more than 0.28.", "xauusd src/decision-engine.mjs", [a("decision.engine_enabled", "bool", true), a("decision.cadence", "text", "15m"), a("decision.guardrails", "list", ["market_open", "fresh", "quorum", "no_veto", "levels", "reward", "room", "confidence"])]],
  ["engine_thresholds", "operational", "2026-11-11", "2026-11-19", "A BUY or SELL needs more than the mode's quorum of witness weight (intraday 50%), a plan paying at least 1.5R, room to move and a confidence of at least 0.4.", "xauusd src/decision-engine.mjs guardrailsFor", [a("decision.quorum_min_scalp", "pct", 0.45), a("decision.quorum_min_intraday", "pct", 0.5), a("decision.quorum_min_swing", "pct", 0.6), a("decision.quorum_min_range", "pct", 0.5), a("decision.min_rrr_intraday", "num", 1.5), a("decision.min_confidence", "num", 0.4)]],
  ["confirmation_required", "operational", "2026-11-11", "2026-11-12", "The rooms and the Decision Engine decide without a confirmation gate; the confirmation candle is the trigger for market orders.", "xauusd src/ea-signal.mjs entryTriggerFor", [a("decision.confirmation_required", "bool", false), a("decision.execution_trigger", "text", "prophet_candle_for_market_orders_broker_5m")]],
  ["h1_quorum", "operational", "2026-11-09", "2026-11-11", "The H1 decision is the 1H room's quorum: BUY or SELL only when the moderator concluded it and more than the quorum share (default 50%) agrees.", "xauusd docs/SSOT.md, The H1 decision", [a("rooms.quorum_share_default", "pct", 0.5)]],
  ["independent_rooms", "operational", "2026-11-09", null, "Each timeframe's room reads only its own data; only the Decision Engine's council reads across timeframes.", "xauusd docs/SSOT.md, Independent rooms", []],
  ["bias_beside_action", "operational", "2026-11-06", null, "Every opening states its action and its bias, even when the action is WAIT.", "xauusd docs/SSOT.md", []],
  ["support_rules", "operational", "2026-11-06", null, "A BUY or SELL conclusion needs at least one agent holding that stance.", "xauusd docs/SSOT.md, Conclusion", []],
  ["calibration_status_once", "operational", "2026-11-05", "2026-11-11", "Agents never mention calibration in their text; readers see each agent's status once. Unverified 15m agents speak at confidence 0.4 or lower.", "xauusd docs/SSOT.md", [a("room.m15_unverified_confidence_cap", "num", 0.4)]],
  ["own_data_only", "operational", "2026-11-05", null, "Each HUD or indicator agent analyses only its own HUD's or indicator's data.", "xauusd docs/SSOT.md; RFC_HUD_AGENTS", []],
  ["weighting_auto", "operational", "2026-11-09", "2026-11-11", "Each room's quorum weighting is tuned per timeframe: at most one activation every 7 days, rolled back after 100 rooms when worse.", "xauusd docs/SSOT.md, Room quorum weighting", [a("weighting.mode", "text", "auto"), a("weighting.activation_min_days", "num", 7), a("weighting.rollback_min_rooms", "num", 100)]],
  ["event_caution", "operational", "2026-11-08", "2026-11-11", "A high-impact USD event is a caution from 120 minutes before to 30 minutes after, never a forced WAIT; no new entry in that window.", "xauusd src/econ-calendar.mjs", [a("calendar.blackout_before_min", "num", 120), a("calendar.blackout_after_min", "num", 30)]],
  ["omega_execution_gates", "operational", "2026-11-09", "2026-11-11", "Omega opens at most once per signal, within 10 minutes, outside the rollover quarantine, at a spread of at most 60 points, risking 0.5% of equity.", "xauusd src/omega-engine.mjs", [a("omega.max_signal_age_min", "num", 10), a("omega.rollover_quarantine_utc", "text", "21:55-22:15"), a("omega.max_spread_points", "num", 60), a("omega.max_positions", "num", 1), a("omega.max_daily_loss_pct", "num", 2), a("omega.risk_pct", "num", 0.5)]]
];
/** effectiveDoctrine's shape (no live amendment: the two executed ones were folded into this canon by a reviewed PR). */
const DOCTRINE_RULES = RULES.map(([id, cls, since, updated, rule, source, anchors]) => ({ id, class: cls, rule, canon_rule: rule, anchors, source, since, updated, amended: null }));
/** The amendments Cerebrum executed, as Aether applied them (appliedAmendments), against the canon before this one. */
const APPLIED = [
  { amendment_id: "cns_7k2m9q", rule: "omega_execution_gates", action: "amend_doctrine", values: { "omega.max_signal_age_min": 10 }, previous: { "omega.max_signal_age_min": 15 }, canon: "4be1d07c93fa", session: "kc_20261118-0352", executed_by: "cerebrum", executed_at: "2026-11-18T04:20:00.000Z", applied_at: "2026-11-18T04:20:06.000Z" },
  { amendment_id: "cns_3f8d1w", rule: "engine_thresholds", action: "amend_doctrine", values: { "decision.min_confidence": 0.4 }, previous: { "decision.min_confidence": 0.45 }, canon: "4be1d07c93fa", session: "kc_20261126-0352", executed_by: "cerebrum", executed_at: "2026-11-26T05:02:00.000Z", applied_at: "2026-11-26T05:02:04.000Z" }
];

// ---------------------------------------------------------------- mirrors of cryptophys-aether src/reader.mjs (pure)

const list = (v) => (Array.isArray(v) ? v : []);
function historyList(history) {
  if (Array.isArray(history)) return history.filter((h) => h && typeof h === "object");
  return [];
}
/** cryptophys-aether weightingSummary, verbatim in effect (the "room" branch left out: no room report here). */
function weightingSummary(timeframe, report, receivedAt) {
  const r = report && typeof report === "object" ? report : {};
  const candidates = list(r.candidates).filter((c) => c && typeof c === "object").map((c) => ({
    id: c.id, changed: c.changed ?? null, change: c.change ?? null, verdict: c.verdict ?? null,
    ...(timeframe === "engine" ? { params: c.params ?? null, same_rooms: c.same_rooms ?? null, differing_decisions: c.differing_decisions ?? null } : {}),
    discovery: c.discovery ? { bars: c.discovery.bars ?? null, accuracy: c.discovery.accuracy ?? null, control_accuracy: c.discovery.control_accuracy ?? null, p_holm: c.discovery.p_holm ?? null } : null,
    holdout: c.holdout ? { bars: c.holdout.bars ?? null, required_bars: c.holdout.required_bars ?? null, complete: Boolean(c.holdout.complete), accuracy: c.holdout.accuracy ?? null, control_accuracy: c.holdout.control_accuracy ?? null } : null
  }));
  const rank = (v) => (String(v).startsWith("better_than_active") ? 0 : String(v).startsWith("running") ? 1 : 2);
  candidates.sort((x, y) => rank(x.verdict) - rank(y.verdict) || (x.discovery?.p_holm ?? 1) - (y.discovery?.p_holm ?? 1));
  return {
    timeframe, received_at: receivedAt ?? null, generated_at: r.generated_at ?? null, mode: r.mode ?? null, equation: r.equation ?? null,
    rooms: r.rooms ?? 0, window_days: r.window_days ?? null, regimes: r.regimes ?? null,
    active: r.active ? { id: r.active.id ?? null, params: r.active.params ?? null, source: r.active.source ?? null, activated_at: r.active.activated_at ?? null, change: r.active.change ?? null } : null,
    ...(timeframe === "engine" ? { kind: "witness_weights", replay_fidelity: r.replay_fidelity ?? null, control: r.control ?? null } : {}),
    agents: list(r.agents).map((x) => ({ agent: x.agent, weight: x.weight ?? null, accuracy: x.accuracy ?? null, calibration: x.calibration ?? null, decisive: x.decisive ?? null })),
    candidates: candidates.slice(0, 16),
    reverse: r.reverse ? { previous_id: r.reverse.previous_id ?? null, since: r.reverse.since ?? null, rooms: r.reverse.rooms ?? 0, p_value: r.reverse.p_value ?? null, previous_accuracy: r.reverse.previous_accuracy ?? null, active_accuracy: r.reverse.active_accuracy ?? null } : null,
    history: historyList(r.history).slice(-12).reverse()
  };
}
const WEIGHTING_DISCOVERY_MIN = 200;
/** cryptophys-aether weightingProgress. */
function weightingProgress(timeframe, report, receivedAt) {
  const r = report && typeof report === "object" ? report : {};
  const cands = list(r.candidates).filter((c) => c && typeof c === "object");
  const paired = (c) => Number(c.discovery?.bars ?? 0) + Number(c.holdout?.bars ?? 0);
  const best = [...cands].sort((x, y) => paired(y) - paired(x))[0] || null;
  const verdicts = {};
  for (const c of cands) { const v = String(c.verdict ?? "unknown").split(":")[0]; verdicts[v] = (verdicts[v] || 0) + 1; }
  return {
    timeframe, received_at: receivedAt ?? null, mode: r.mode ?? null, rooms: r.rooms ?? 0, window_days: r.window_days ?? null,
    active: r.active?.id ?? null, candidates: cands.length, verdicts,
    discovery: best ? { have: best.discovery?.bars ?? 0, need: WEIGHTING_DISCOVERY_MIN } : null,
    holdout: best ? { have: best.holdout?.bars ?? 0, need: best.holdout?.required_bars ?? null, complete: Boolean(best.holdout?.complete) } : null,
    reverse: r.reverse ? { rooms: r.reverse.rooms ?? 0, need: 100 } : null
  };
}
const SYNC_LIMIT_MS = { ingest: 2 * HOUR, "15": 3 * HOUR, "60": 3 * HOUR, "240": 9 * HOUR, "1D": 50 * HOUR, engine: 3 * HOUR };
/** cryptophys-aether syncChecks for a system where every feed is fresh (each check ok). */
function syncChecks({ lastIngestAt, pending, oldestPendingAt, weighting, aiUsed }) {
  const age = (s) => Math.round((NOW - at(s)) / MIN);
  const checks = {};
  checks.ingest = { status: "ok", age_minutes: age(lastIngestAt), limit_minutes: SYNC_LIMIT_MS.ingest / MIN, last_at: lastIngestAt };
  checks.canon_index = { status: "ok", indexed: true, canon: CANON_SHA12, indexed_canon: CANON_SHA12 };
  checks.embed_backlog = { status: "ok", pending, oldest_minutes: pending ? age(oldestPendingAt) : 0 };
  for (const w of weighting) checks[`weighting_${w.timeframe}`] = { status: "ok", age_minutes: age(w.received_at), limit_minutes: SYNC_LIMIT_MS[w.timeframe] / MIN, last_at: w.received_at };
  checks.ai_usage = { status: "ok", used_today: aiUsed, limit: null };
  return { version: "cryptophys.aether-sync.v1", overall: "ok", market_open: true, kb_content_sha256: CANON.kb_content_sha256, canon_sha256: CANON.content_sha256, checks };
}

// ---------------------------------------------------------------- the AI Worker env (a fresh D1 and KV)

function resetMemos() {
  resetAetherPushSchemaCacheForTests(); resetAetherPackSchemaCacheForTests(); resetDoctrineConsumerCacheForTests();
  resetOmegaBrokerSchemaForTests(); resetThreadSchemaCacheForTests(); resetComplianceSchemaCacheForTests();
  resetShadowSchemaCacheForTests(); resetShadowReadCacheForTests(); resetShadowKnowledgeSchemaCacheForTests();
  resetRoomRunsSchemaCacheForTests(); resetLearnedLiveForTests(); resetOutcomeSchemaCacheForTests(); resetDecisionSchemaCacheForTests();
}

const CHART_MS = { "15": 15 * MIN, "60": HOUR, "240": 4 * HOUR, "1D": DAY };
/** Aether went live 2026-11-09: the AI Worker's hourly sweep pushes cards from then on (at :07, after the bar close). */
const PUSH_START = at("2026-11-09T00:07:00.000Z");
const cardId = (chart, open) => `d:${chart}:${open}:1`;
/** The two cards Aether's card guard refuses (a 3-digit number in an agent's text). */
const REFUSED = new Set([cardId("15", at("2026-12-11T09:30:00.000Z")), cardId("60", at("2026-12-08T15:00:00.000Z"))]);

/** The latest `limit` closed bars of a chart at `now` (market open at the bar's open), newest first. */
function closedBars(chart, now, limit) {
  const ms = CHART_MS[chart], out = [];
  for (let open = Math.floor((now - ms) / ms) * ms; out.length < limit && open > PUSH_START - 30 * DAY; open -= ms) {
    if (open + ms <= now && !goldClosedAt(open)) out.push(open);
  }
  return out;
}

/**
 * The month of card pushes: the real pushDecisionCards every hour against a stub Aether whose ingestCards keeps what it
 * accepted (Aether's decision_cards) and logs each call (Aether's ingest_log). A card is resent once its outcome lands
 * (4 candles after its close), as the content hash changes.
 */
async function runPushes(env) {
  const stored = new Map(), log = [];
  let now = PUSH_START;
  env.AETHER = {
    ingestCards: async (cards) => {
      const rejected = cards.filter((c) => REFUSED.has(c.card_id)).map((c) => ({ card_id: c.card_id, errors: ["card.agents[2].text: number"] }));
      for (const c of cards) if (!REFUSED.has(c.card_id)) stored.set(c.card_id, c);
      log.push({ received_at: iso(now + 4_000), accepted: cards.length - rejected.length, rejected: rejected.length });
      return { accepted: cards.length - rejected.length, rejected };
    },
    learnedPack: async () => PACK
  };
  const load = async (_env, { chart, limit }) => closedBars(chart, now, limit).map((open) => ({
    card_id: cardId(chart, open), chart, bar_open: iso(open), outcome: now >= open + 5 * CHART_MS[chart] ? "scored" : "pending"
  }));
  for (; now <= NOW; now += HOUR) await pushDecisionCards(env, { now, load });
  return { stored, log };
}

// ---------------------------------------------------------------- knowledge (Aether's knowledge_items, the learned pack)

const ROLE_TEXT = (agent, phrase, pct) => `In the last 7 days the ${agent.replace(/_/g, " ")} agent ${phrase} in ${pct}% of the rooms it spoke in. Its role and the owner rules forbid this.`;
const CAUTION_TEXT = (chart, session, agent, wrong, base) => `On the ${chart} chart in the ${session} session, the ${agent.replace(/_/g, " ")} agent was wrong in ${wrong}% of its decisive calls over 30 days, against ${base}% in its other situations.`;
const PARAM_TEXT = (name, episodes, longest, value) => `The ${name} structure stayed stuck in ${episodes} separate episodes over 30 days, the longest for ${longest} hourly candles. Test in shadow a latch that expires after ${value} hourly candles instead of 50.`;
const METRIC = "paired sign test on decisive pairs, one-sided, alpha 0.05 (Holm-adjusted)";
const KNOWLEDGE = [
  { item_id: "k-param-prophet-r37-statemaxage-16", version: 1, kind: "param_candidate", agent: "moderator", status: "approved", proposal_id: "cns_p4r9ta",
    text: PARAM_TEXT("Prophet", 4, 31, 16), situation: { family: "prophet_r37", stuck: "structure latch" },
    params: { family: "prophet_r37", grid: "TUNING_GRID.prophet_r37.stateMaxAge", values: { stateMaxAge: 16 }, hypothesis: "fewer and shorter stuck structure episodes without a worse decisive accuracy", metric: METRIC },
    evidence: { family: "prophet_r37", window_days: 30, episodes: 4, longest_candles: 31, proposed_value: 16, default_value: 50, tested_values: [8, 12] }, audience: { agents: ["moderator"], charts: ["60"] },
    created_at: "2026-12-07T02:52:40.000Z", updated_at: "2026-12-09T10:14:00.000Z" },
  { item_id: "k-caution-kinetic-engine-15-asia", version: 1, kind: "caution", agent: "kinetic_engine", status: "approved", proposal_id: "cns_c2k8vn",
    text: CAUTION_TEXT("quarter-hour", "Asia", "kinetic_engine", 61, 44), situation: { chart: "15", session: "asia" }, params: null,
    evidence: { agent: "kinetic_engine", chart: "15", session: "asia", window_days: 30, decisive: 41, wrong: 25, wrong_pct: 61, baseline_wrong_pct: 44, baseline_decisive: 212, p_value: 0.021 }, audience: { agents: ["kinetic_engine", "moderator"], charts: ["15"] },
    created_at: "2026-12-04T02:52:31.000Z", updated_at: "2026-12-05T08:40:00.000Z" },
  { item_id: "k-role-fabio-amt-natural-language", version: 1, kind: "role_reminder", agent: "fabio_amt", status: "approved", proposal_id: "cns_r6f1hz",
    text: ROLE_TEXT("fabio_amt", "used field names instead of plain words", 9), situation: { check: "natural_language" }, params: null,
    evidence: { agent: "fabio_amt", check: "natural_language", window_days: 7, rooms_with_break: 14, rooms: 156, rate_pct: 9 }, audience: { agents: ["fabio_amt", "moderator"], charts: [] },
    created_at: "2026-12-01T02:52:18.000Z", updated_at: "2026-12-02T09:05:00.000Z" },
  { item_id: "k-caution-chronos-matrix-60-new-york", version: 1, kind: "caution", agent: "chronos_matrix", status: "pending", proposal_id: "cns_c9m3qe",
    text: CAUTION_TEXT("hourly", "New York", "chronos_matrix", 58, 41), situation: { chart: "60", session: "new_york" }, params: null,
    evidence: { agent: "chronos_matrix", chart: "60", session: "new_york", window_days: 30, decisive: 36, wrong: 21, wrong_pct: 58, baseline_wrong_pct: 41, baseline_decisive: 118, p_value: 0.034 }, audience: { agents: ["chronos_matrix", "moderator"], charts: ["60"] },
    created_at: "2026-12-11T02:52:44.000Z", updated_at: "2026-12-11T02:52:44.000Z" },
  { item_id: "k-role-macro-aether-data-scope", version: 1, kind: "role_reminder", agent: "macro_aether", status: "pending", proposal_id: "cns_r2d7lw",
    text: ROLE_TEXT("macro_aether", "named another agent's indicator", 7), situation: { check: "data_scope" }, params: null,
    evidence: { agent: "macro_aether", check: "data_scope", window_days: 7, rooms_with_break: 11, rooms: 151, rate_pct: 7 }, audience: { agents: ["macro_aether", "moderator"], charts: [] },
    created_at: "2026-12-10T02:52:37.000Z", updated_at: "2026-12-10T02:52:37.000Z" },
  { item_id: "k-caution-tactical-muscles-240-late", version: 1, kind: "caution", agent: "tactical_muscles", status: "rejected", proposal_id: "cns_c5t0yb",
    text: CAUTION_TEXT("four-hour", "late", "tactical_muscles", 64, 45), situation: { chart: "240", session: "late" }, params: null,
    evidence: { agent: "tactical_muscles", chart: "240", session: "late", window_days: 30, decisive: 14, wrong: 9, wrong_pct: 64, baseline_wrong_pct: 45, baseline_decisive: 61, p_value: 0.047 }, audience: { agents: ["tactical_muscles", "moderator"], charts: ["240"] },
    created_at: "2026-11-28T02:52:29.000Z", updated_at: "2026-11-30T16:22:00.000Z" },
  { item_id: "k-param-gmi-v12-70-statemaxage-16", version: 1, kind: "param_candidate", agent: "moderator", status: "expired", proposal_id: "cns_p8g2sk",
    text: PARAM_TEXT("GMI", 3, 22, 16), situation: { family: "gmi_v12_70", stuck: "structure latch" },
    params: { family: "gmi_v12_70", grid: "TUNING_GRID.gmi_v12_70.stateMaxAge", values: { stateMaxAge: 16 }, hypothesis: "fewer and shorter stuck structure episodes without a worse decisive accuracy", metric: METRIC },
    evidence: { family: "gmi_v12_70", window_days: 30, episodes: 3, longest_candles: 22, proposed_value: 16, default_value: 50, tested_values: [8, 12] }, audience: { agents: ["moderator"], charts: ["60"] },
    created_at: "2026-11-20T02:52:12.000Z", updated_at: "2026-11-27T02:52:12.000Z" }
];
/** KnowledgeIngress.learnedPack: the approved items (the shape packProblems accepts). */
const packItems = KNOWLEDGE.filter((k) => k.status === "approved").map((k) => {
  const content = { item_id: k.item_id, version: k.version, kind: k.kind, label: "learned", audience: k.audience, situation: k.situation, text: k.text, params: k.params };
  return { ...content, content_sha256: sha256(JSON.stringify(content)), proposal_id: k.proposal_id, review: "approved" };
});
const PACK = { version: "cryptophys.learned-pack.v1", sha256: sha256(JSON.stringify(packItems)), items: packItems };

// ---------------------------------------------------------------- room weighting: seeded rooms, the real replay

/** The seeded month of rooms starts here (the agents' scored statements too). */
const WORLD_START = at("2026-10-20T00:00:00.000Z");
const ROOM_AGENTS = {
  "15": ["prophet", "kinetic_engine", "tactical_muscles", "fabio_amt", "aegis_footprint", "chronos_matrix", "gabfx_price_action", "supertrend", "order_blocks"],
  "60": ["prophet", "kinetic_engine", "interstellar_eyes", "fabio_amt", "chronos_matrix", "aegis_footprint", "tactical_muscles", "macro_aether", "decision_matrix", "supertrend", "order_blocks"],
  "240": ["prophet", "kinetic_engine", "interstellar_eyes", "macro_aether", "decision_matrix", "gabfx_price_action", "supertrend", "order_blocks"],
  "1D": ["prophet", "interstellar_eyes", "macro_aether", "decision_matrix", "gabfx_price_action", "supertrend", "order_blocks"]
};
const REPLAY_DAYS = { "15": 10, "60": 30, "240": 90, "1D": 365 };
const BIAS = { up: "BULLISH", down: "BEARISH", flat: "NEUTRAL" };
const STANCE = { BULLISH: "BUY", BEARISH: "SELL", NEUTRAL: "WAIT" };
const resultOf = (stance, truth) => stance === "WAIT" ? (truth === "flat" ? "hit" : "missed_opportunity") : truth === "flat" ? "neutral" : (stance === "BUY") === (truth === "up") ? "hit" : "miss";

/** A timeframe's seeded rooms, the agents' scored statements and the outcome of any stance on each room's bar. */
function roomWorld(tf) {
  const ms = TF_MS[tf], next = rng(seedOf(`rooms:${tf}`));
  const skill = Object.fromEntries(ROOM_AGENTS[tf].map((id) => [id, 0.3 + (seedOf(`${tf}:${id}`) % 260) / 1000]));
  const rooms = [], rows = [], truth = new Map();
  let regime = "normal-ranging";
  for (let open = WORLD_START; open + ms <= NOW; open += ms) {
    if (goldClosedAt(open)) continue;
    const close = open + ms, key = `OANDA:XAUUSD:${tf}:${open}`, u = next();
    const t = u < 0.37 ? "up" : u < 0.72 ? "down" : "flat";
    if (next() < (tf === "15" ? 0.03 : tf === "60" ? 0.1 : 0.3)) regime = REGIMES[Math.floor(next() * REGIMES.length)];
    truth.set(key, t);
    const entries = [];
    for (const agent of ROOM_AGENTS[tf]) {
      if (next() > 0.9) continue;
      const others = Object.values(BIAS).filter((b) => b !== BIAS[t]);
      const edge = ((seedOf(`${tf}:${agent}:${regime}`) % 300) - 150) / 1000; // each agent reads some regimes better
      const bias = next() < skill[agent] + edge ? BIAS[t] : others[Math.floor(next() * 2)];
      entries.push({ agent, bias });
      if (close + SCORING.horizon * ms <= NOW) {
        const conf = 0.5 + next() * 0.3, result = resultOf(STANCE[bias], t);
        rows.push({ agent, close_ms: close, result, brier: r3((conf - (result === "hit" ? 1 : 0)) ** 2), regime });
      }
    }
    if (!entries.length) continue;
    const count = (b) => entries.filter((e) => e.bias === b).length;
    const bias = ["BULLISH", "BEARISH", "NEUTRAL"].sort((x, y) => count(y) - count(x))[0];
    rooms.push({ candle_key: key, close_ms: close, bias, stance: STANCE[bias], regime, entries });
  }
  const closeOf = new Map(rooms.map((r) => [r.candle_key, r.close_ms]));
  const outcome = (key, stance) => (closeOf.get(key) + SCORING.horizon * ms <= NOW ? resultOf(stance, truth.get(key)) : null);
  return { rooms, rows, outcome };
}

/** Each timeframe's weighting state: the active point, the one before it and the history (as src/weighting.mjs writes it). */
function weightingStates() {
  const d = WEIGHTING_DEFAULT, dId = weightingId(d);
  const point = (base, k, v) => ({ ...base, [k]: v });
  const half7 = point(d, "half_life_days", 7), prior20 = point(d, "prior", 20), q55 = point(d, "calibration_beta", 0.5);
  const ev = (p, acc, ctrl, hold) => ({ p_holm: p, accuracy: acc, control_accuracy: ctrl, holdout_accuracy: hold });
  return {
    "15": { params: prior20, previous: d, activated_at: "2026-12-05T11:07:00.000Z", received_at: "2026-12-11T13:05:00.000Z", history: [
      { kind: "activated", from: dId, reason: weightingChange(half7), evidence: ev(0.031, 0.571, 0.548, 0.56), at: "2026-11-20T09:07:00.000Z", id: weightingId(half7) },
      { kind: "rolled_back", from: weightingId(half7), reason: `the previous weighting was right 38 times where the active one was wrong, against 21 (p ${signTestP(38, 21)})`, at: "2026-11-27T15:07:00.000Z", id: dId },
      { kind: "activated", from: dId, reason: weightingChange(prior20), evidence: ev(0.018, 0.566, 0.541, 0.552), at: "2026-12-05T11:07:00.000Z", id: weightingId(prior20) }
    ] },
    "60": { params: q55, previous: d, activated_at: "2026-12-06T10:07:00.000Z", received_at: "2026-12-11T13:05:00.000Z", history: [
      { kind: "activated", from: dId, reason: weightingChange(q55), evidence: ev(0.024, 0.583, 0.551, 0.574), at: "2026-12-06T10:07:00.000Z", id: weightingId(q55) }
    ] },
    "240": { params: d, previous: null, activated_at: null, received_at: "2026-12-11T12:05:00.000Z", history: [] },
    "1D": { params: d, previous: null, activated_at: null, received_at: "2026-12-10T22:10:00.000Z", history: [] }
  };
}

/** readWeightingReplay's value, composed as it composes it, around the real compareWeighting and agentWeight. */
function roomReplay(tf, state, analytics) {
  const { rooms, rows, outcome } = roomWorld(tf);
  const days = REPLAY_DAYS[tf], windowStart = NOW - days * DAY;
  const inWindow = rooms.filter((r) => r.close_ms >= windowStart);
  const comparison = compareWeighting({ rows, rooms: inWindow, outcome, active: state.params, previous: state.previous, activatedAt: state.activated_at, now: NOW, moderator: new Map(inWindow.map((r) => [r.candle_key, r.stance])), horizonMs: SCORING.horizon * TF_MS[tf], timeframe: tf, analytics });
  const byAgent = new Map();
  for (const r of rows) (byAgent.get(r.agent) || byAgent.set(r.agent, []).get(r.agent)).push(r);
  const agents = [...byAgent].map(([agent, l]) => ({ agent, family: familyOf(agent), ...agentWeight(l, state.params, NOW, { horizonMs: 0 }) })).sort((x, y) => y.weight - x.weight);
  return { window_days: days, active: { id: weightingId(state.params), params: state.params, activated_at: state.activated_at, source: state.activated_at ? { auto: true } : null, change: weightingChange(state.params) }, agents, ...comparison, history: state.history.slice(-10), nexus_analytics: analytics };
}

// ---------------------------------------------------------------- witness weights: seeded stored decisions, the real replay

const B11 = { ...EXTENDED_WITNESS_WEIGHTS };
const B11_ID = witnessWeightsId(B11);
const armOf = (from, key, direction) => neighbourWeights(from).find((x) => x.changed === key && x.direction === direction);
const H1_DOWN = armOf(B11, "H1", "down");
const STRAT_UP = armOf(B11, "STRATEGY_AGENTS", "up");
const ENGINE_ACTIVATED_AT = "2026-12-05T15:06:00.000Z";
const ENGINE_HISTORY = [
  { kind: "activated", from: B11_ID, reason: H1_DOWN.change, evidence: { p_holm: 0.036, accuracy: 0.552, control_accuracy: 0.531, holdout_accuracy: 0.547 }, at: "2026-11-21T13:06:00.000Z", id: H1_DOWN.id },
  { kind: "rolled_back", from: H1_DOWN.id, reason: `the previous weights were right 31 times where the active ones were wrong, against 14 (p ${signTestP(31, 14)})`, at: "2026-11-28T16:06:00.000Z", id: B11_ID },
  { kind: "activated", from: B11_ID, reason: STRAT_UP.change, evidence: { p_holm: 0.022, accuracy: 0.561, control_accuracy: 0.537, holdout_accuracy: 0.556 }, at: ENGINE_ACTIVATED_AT, id: STRAT_UP.id }
];
const MODES = ["intraday", "intraday", "intraday", "scalp", "intraday", "swing", "intraday", "range"];
const OTHER_CHECKS = ["market_open", "fresh", "no_veto", "levels", "reward", "room", "confidence"];

/** 21 days of stored 15m decisions in replayDecision's shape, recorded with the set in force at each close. */
function witnessWorld() {
  const next = rng(seedOf("witness:engine")), decisions = [], truth = new Map();
  for (let open = NOW - 21 * DAY; open + 15 * MIN <= NOW - 15 * MIN; open += 15 * MIN) {
    if (goldClosedAt(open)) continue;
    const close = open + 15 * MIN, key = `OANDA:XAUUSD:15:${open}`, bias = (next() - 0.5) * 0.9;
    const u = next();
    const flat = Math.max(0.18, 0.76 - Math.abs(bias) * 1.2);
    truth.set(key, u < flat ? "flat" : u < flat + (1 - flat) * 0.78 ? (bias >= 0 ? "up" : "down") : (bias >= 0 ? "down" : "up"));
    const witnesses = WITNESS_KEYS.map((k) => ({ key: k, available: next() > 0.06, stale: next() < 0.03, lean: k === "SESSION" ? null : Math.round(Math.max(-1, Math.min(1, bias + (next() - 0.5) * 1.1)) * 100) / 100, at: iso(close - Math.round(next() * 40) * MIN) }));
    const checks = (side) => [{ id: "quorum", pass: false }, ...OTHER_CHECKS.map((id) => ({ id, pass: next() > (side === "long" ? 0.1 : 0.12) }))];
    const d = { key, close_ms: close, mode: MODES[decisions.length % MODES.length], decided_ms: close + 6 * MIN, witnesses, checks: { long: checks("long"), short: checks("short") } };
    const weights = close >= at(ENGINE_ACTIVATED_AT) ? STRAT_UP.weights : B11;
    const r = replayDecision(d, weights);
    for (const side of ["long", "short"]) d.checks[side][0].pass = next() < 0.987 ? r.quorum[side] : !r.quorum[side];
    d.recorded_weights = weights;
    d.recorded_quorum = { long: d.checks.long[0].pass, short: d.checks.short[0].pass };
    decisions.push(d);
  }
  const outcome = (key, closeMs, stance) => (closeMs + SCORING.horizon * 15 * MIN <= NOW ? resultOf(stance, truth.get(key)) : null);
  return { decisions, outcome };
}

/** GET /api/weighting/engine: readWitnessTuning's value around the real compareWitnessWeights and ownerPinView. */
function witnessBody(env) {
  const { decisions, outcome } = witnessWorld();
  const active = { id: STRAT_UP.id, weights: STRAT_UP.weights, source: "auto_tuned", activated_at: ENGINE_ACTIVATED_AT };
  const state = { previous: B11, history: ENGINE_HISTORY, activated_at: ENGINE_ACTIVATED_AT, source: { auto: true, evidence: ENGINE_HISTORY.at(-1).evidence } };
  const comparison = compareWitnessWeights({ decisions, outcome, active: active.weights, previous: state.previous, activatedAt: state.activated_at, now: NOW });
  return {
    status: "ok", window_days: 21, scoring: SCORING_VERSION, mode: "auto",
    active: { ...active, change: weightsChange(active.weights) },
    default_weights: { ...B11 },
    ...comparison,
    history: ENGINE_HISTORY.slice(-10),
    owner_pin: ownerPinView(env, active, state, NOW)
  };
}

// ---------------------------------------------------------------- Omega, room messages and compliance (the analytics' reads)

const COMPLIANCE_AGENTS = ["prophet", "kinetic_engine", "tactical_muscles", "fabio_amt", "aegis_footprint", "chronos_matrix", "macro_aether", "supertrend"];
const CHECK_IDS = ["natural_language", "data_scope", "stance_bias_conflict", "calibration_talk", "order_wording"];
function seedOmegaAndRooms(env) {
  const db = env.DB.raw, next = rng(seedOf("omega+rooms"));
  for (const sql of [...OMEGA_SCHEMA_SQL, ...THREAD_SCHEMA_SQL, ...COMPLIANCE_SCHEMA_SQL]) db.prepare(sql).run();
  // Omega's bridge state as the analytics read it: the live spread and one open position, its stop locked in profit.
  db.prepare("INSERT INTO omega_bridge (id, kid, public_key, bridge_version, state, synced_ms) VALUES (1, 'bridge-k1', NULL, '2.4.1', ?, ?)")
    .run(JSON.stringify({ spread_points: 18, positions: [{ side: "long", sl_locked: true, swap: -0.4 }] }), NOW - 4_000);
  // The latest 40 intents (opens, stop moves, closes) with their round trip; no fill price is recorded here.
  const kinds = ["open", "modify_sl", "modify_sl", "close", "place_limit", "modify_sltp", "delete_order", "modify_sl"];
  for (let i = 0; i < 40; i += 1) {
    const created = NOW - 20 * MIN - i * 97 * MIN, kind = kinds[i % kinds.length];
    db.prepare("INSERT INTO omega_intents (id, kind, payload, status, result, created_ms, updated_ms) VALUES (?, ?, ?, 'done', ?, ?, ?)")
      .run(`it:${created}:${i}`, kind, JSON.stringify({ kind, decision_key: decisionKeyFor(iso(created)), reason: kind === "close" ? "pm_take_profit_weakening" : kind.startsWith("modify") ? "pm_lock" : "engine" }), JSON.stringify({ ok: true, retcode: "done" }), created, created + 170 + Math.round(next() * 260));
  }
  // A week of room messages (openings and conclusions) and the compliance checks that flagged a few of them.
  const ins = db.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, bar_time, ts, stance, confidence, body_json, model, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 'room-model', 'ok')");
  const chk = db.prepare("INSERT INTO compliance_checks (message_id, check_id, thread_id, chart, bar_time, agent, step, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [thread, ms] of [["warroom", 15 * MIN], ["tf:H1", HOUR]]) {
    for (let close = Math.floor((NOW - 7 * DAY) / ms) * ms + ms; close <= NOW; close += ms) {
      if (goldClosedAt(close - ms)) continue;
      const tid = thread === "warroom" ? `warroom:${iso(close).slice(0, 10)}` : thread, bar = iso(close), run = `run:${close}`;
      for (const agent of [...COMPLIANCE_AGENTS, "moderator"]) {
        const step = agent === "moderator" ? "conclusion" : `open:${agent}`;
        const id = Number(ins.run(tid, run, step, agent, bar, iso(close + 90_000), "WAIT", 0.5, ).lastInsertRowid);
        if (agent !== "moderator" && next() < 0.021) chk.run(id, CHECK_IDS[Math.floor(next() * 4)], tid, thread === "warroom" ? "15" : "60", bar, agent, step, "a field name in the text", iso(close + 120_000));
      }
    }
  }
}

/** A month of the Decision Engine's scored 15m statements (engine:15), the record outcome_summary reads. */
async function seedEngineScores(env) {
  await ensureOutcomeSchema(env.DB);
  const next = rng(seedOf("engine:15")), ins = env.DB.raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, confidence, result, scoring_version, scored_at, session) VALUES (?, 'engine', '15', ?, ?, ?, ?, ?, ?, ?, ?)");
  for (let open = NOW - 30 * DAY; open + 5 * 15 * MIN <= NOW; open += 15 * MIN) {
    if (goldClosedAt(open)) continue;
    const u = next(), stance = u < 0.12 ? "BUY" : u < 0.21 ? "SELL" : "WAIT", v = next();
    const result = stance === "WAIT" ? (v < 0.71 ? "hit" : "missed_opportunity") : v < 0.57 ? "hit" : v < 0.9 ? "miss" : "neutral";
    const h = new Date(open).getUTCHours(), session = h < 7 ? "asia" : h < 12 ? "london" : h < 20 ? "new_york" : "late";
    ins.run(ENGINE_SUBJECT, `OANDA:XAUUSD:15:${open}`, iso(open + 15 * MIN), stance, r3(0.4 + next() * 0.35), result, SCORING_VERSION, iso(open + 5 * 15 * MIN + 2 * MIN), session);
  }
}

/** The latest decision (13:45 close, decided at 13:51) from the real engine: a WAIT, the daily room leaning up alone. */
function latestDecision(env) {
  const close = "2026-12-11T13:45:00.000Z", now = at(close) + 6 * MIN;
  const room = (key, lean, action, confidence) => ({ key, label: key, role: key, available: true, lean, action, confidence, summary: `${key} reads its own chart.`, at: close, stale: false });
  const loaded = {
    inputs: { calendar: { events: [] }, m15Bars: [] },
    strategy: { decision: "WAIT", state: "NO_SETUP", direction: null, confidence: 0.32, alignment: 0.24, headline: "No setup at a key level yet.", key_levels: { zones: [] }, plan: null },
    global: { timeframes: [room("D1", 0.42, "BUY", 0.64), room("H4", 0.18, "WAIT", 0.55), room("H1", 0.06, "WAIT", 0.52), room("M15", -0.04, "WAIT", 0.5), room("NEWS", 0.12, "WAIT", 0.5), room("MACRO", 0.08, "WAIT", 0.48)] },
    correlations: null, regime: "normal-ranging"
  };
  const witnessWeights = { weights: STRAT_UP.weights, source: "auto_tuned", id: STRAT_UP.id };
  const assessment = assess(loaded, { now, env, witnessWeights });
  const council = { model: "council-model", answer: { stance: "WAIT", bias: "BULLISH", confidence: 0.46, entry_type: null, target: null, summary: "Decision WAIT, bias bullish: the daily room leans up while the intraday rooms are flat.", reasons: ["The 1H and 15m rooms are flat.", "No setup sits at a key level."], risks: ["A US data release this afternoon."], weighed: [] } };
  return buildDecisionRecord({ key: decisionKeyFor(close), barClose: close, loaded, assessment, council, now, env });
}

// ---------------------------------------------------------------- the seed

export async function seedAether() {
  resetMemos();
  const env = { ...wranglerVars(), SIGNAL_CACHE: kv(), DB: d1() };

  // 1. The month of card pushes (real pushDecisionCards), the learned pack (real pullLearnedPack, pulled hourly).
  const { stored, log } = await runPushes(env);
  await pullLearnedPack(env, { now: at("2026-12-09T10:52:00.000Z") });
  await pullLearnedPack(env, { now: at("2026-12-11T13:52:00.000Z") });

  // 2. What the analytics read, then the real collectNexusAnalytics.
  seedOmegaAndRooms(env);
  await seedEngineScores(env);
  const analyticsValue = await collectNexusAnalytics(env, { now: NOW, days: 30 });
  const analytics = { status: "ok", ...analyticsValue };

  // 3. The witness weights (GET /api/weighting/engine) and each room's weighting replay, reported as xauusd reports them.
  const weighting = witnessBody(env);
  const states = weightingStates();
  const reports = [];
  for (const tf of ["15", "60", "240", "1D"]) {
    const replay = roomReplay(tf, states[tf], analyticsValue);
    reports.push({ timeframe: tf, received_at: states[tf].received_at, report: weightingReport(replay, { now: at(states[tf].received_at) - 3_000, nexusAnalytics: analyticsValue }) });
  }
  const engineReceived = "2026-12-11T13:06:00.000Z";
  reports.push({ timeframe: "engine", received_at: engineReceived, report: witnessTuningReport(weighting, { now: at(engineReceived) - 3_000 }) });
  reports.sort((x, y) => (x.timeframe < y.timeframe ? -1 : 1)); // weighting_reports_tf ORDER BY timeframe

  // 4. The overview (hand-built in aetherOverview's shape, from the facts above).
  const since = NOW - DAY;
  const cards = {};
  for (const c of [...stored.values()].sort((x, y) => (x.chart < y.chart ? -1 : x.chart > y.chart ? 1 : 0))) {
    const e = (cards[c.chart] ||= { cards: 0, latest_bar: null });
    e.cards += 1; if (!e.latest_bar || c.bar_open > e.latest_bar) e.latest_bar = c.bar_open;
  }
  const day = log.filter((l) => at(l.received_at) >= since);
  const lastDayCards = [...stored.values()].filter((c) => at(c.bar_open) >= since).length;
  const aiUsed = 46;
  const lastIngestAt = log.at(-1).received_at;
  const sessionAt = "2026-12-11T03:52:00.000Z";
  const doctrine = {
    version: "aether.canon.doctrine.v2", audited: "2026-11-11",
    rules: DOCTRINE_RULES,
    retired: [
      { id: "advisory_only", retired: "2026-11-11", superseded_by: "execution_boundary", reason: "Omega plans and sizes trades since 2026-11-09." },
      { id: "no_confirmation_no_entry", retired: "2026-11-11", superseded_by: "confirmation_required", reason: "The Decision Engine requires a confirmation trigger since 2026-11-09." }
    ],
    applied: APPLIED.slice(-20).reverse(),
    council: {
      agent: "knowledge-council", schedule_utc: "daily 03:52", mode: "propose",
      last_session: { session_id: "kc_20261211-0352", held_at: sessionAt, mode: "propose", facts_at: "2026-12-11T03:09:00.000Z", review: RULES.map(([id, cls]) => ({ rule: id, class: cls, status: "in_sync", action: null, drifts: [], seats: null, reasons: [], unreported: [] })), proposals: [] },
      proposals: [
        { session_id: "kc_20261126-0352", rule_id: "engine_thresholds", action: "amend_doctrine", proposal_id: "cns_3f8d1w", status: "executed", detail: null, created_at: "2026-11-26T03:52:20.000Z", values: { "decision.min_confidence": 0.4 } },
        { session_id: "kc_20261118-0352", rule_id: "omega_execution_gates", action: "amend_doctrine", proposal_id: "cns_7k2m9q", status: "executed", detail: null, created_at: "2026-11-18T03:52:16.000Z", values: { "omega.max_signal_age_min": 10 } }
      ]
    },
    facts: { received_at: "2026-12-11T13:09:00.000Z", measured_at: "2026-12-11T13:08:41.000Z", seats: { nexus: { version_id: "a41c9e07-b2d5-4f61-9c3e-5d2a8f10b7e4", facts: 31 }, omega: { version_id: "7d03f2be-96a1-4c08-8e55-1b9f4a6c2d30", facts: 12 } } }
  };
  const overview = {
    service: "cryptophys-aether", phase: "A6", generated_at: NOW_ISO,
    canon: {
      version: CANON.version, content_sha256: CANON.content_sha256, files: CANON.file_list.length,
      kb_version: CANON.kb_version, kb_content_sha256: CANON.kb_content_sha256,
      file_list: CANON.file_list, kb: CANON.kb, roles: CANON.roles, definitions: CANON.definitions,
      doctrine: DOCTRINE_RULES.map((r) => ({ id: r.id, class: r.class, rule: r.rule, since: r.since, updated: r.updated, amended: r.amended }))
    },
    cards,
    ingest: { last_24h: { accepted: day.reduce((s, l) => s + l.accepted, 0), rejected: day.reduce((s, l) => s + l.rejected, 0), calls: day.length }, recent: log.slice(-24).reverse() },
    indexes: { canon: { indexed: true, vectors: 212 }, market: { pending_cards: 0 } },
    ai: { used_today: aiUsed, daily_limit: null },
    knowledge: {
      counts: KNOWLEDGE.reduce((o, k) => ({ ...o, [k.status]: (o[k.status] || 0) + 1 }), {}),
      items: [...KNOWLEDGE].sort((x, y) => (x.updated_at < y.updated_at ? 1 : -1)).map((k) => ({ item_id: k.item_id, version: k.version, kind: k.kind, agent: k.agent, status: k.status, text: k.text, situation: k.situation, params: k.params, evidence: k.evidence, detail: null, created_at: k.created_at, updated_at: k.updated_at }))
    },
    guardian: {
      window_hours: 24, cards: lastDayCards, threshold_per_100: 20,
      findings: [["news", "calibration_talk", 1, 31], ["fabio_amt", "natural_language", 3, 96], ["macro_aether", "data_scope", 2, 96], ["kinetic_engine", "stance_bias_conflict", 2, 112], ["technical", "natural_language", 1, lastDayCards]]
        .map(([agent, check, breaks, messages]) => ({ agent, check, breaks, messages, per_100: Math.round((breaks / messages) * 1000) / 10 })).sort((x, y) => y.per_100 - x.per_100)
    },
    weighting: reports.map((w) => weightingSummary(w.timeframe, w.report, w.received_at)),
    execution: null, // not on the page: the reader's no-report value
    model: null,
    doctrine,
    progress: {
      curation: {
        version: "cryptophys.aether-curation-progress.v1", schedule_utc: "daily 02:52", cards: [...stored.values()].filter((c) => at(c.bar_open) >= NOW - 30 * DAY).length,
        role_drift: { window_days: 7, cards: [...stored.values()].filter((c) => at(c.bar_open) >= NOW - 7 * DAY).length, span_days: 6.9, need: { span_days: 6, rooms: 20, rooms_with_break: 10, rate_pct_above: 5 }, ready: 1,
          agents: [{ agent: "fabio_amt", rooms: 156, check: "natural_language", rooms_with_break: 14, rate_pct: 9, ready: true }, { agent: "macro_aether", rooms: 151, check: "data_scope", rooms_with_break: 11, rate_pct: 7, ready: false }, { agent: "kinetic_engine", rooms: 162, check: "stance_bias_conflict", rooms_with_break: 6, rate_pct: 4, ready: false }] },
        caution: { window_days: 30, decisive_outcomes: 2184, need: { decisive: 12, baseline_decisive: 12, alpha: 0.05 }, ready: 1,
          situations: [{ agent: "chronos_matrix", chart: "60", session: "new_york", decisive: 36, wrong_pct: 58, baseline_decisive: 118, baseline_wrong_pct: 41, ready: true }, { agent: "kinetic_engine", chart: "15", session: "asia", decisive: 41, wrong_pct: 61, baseline_decisive: 212, baseline_wrong_pct: 44, ready: false }] },
        engine: { window_days: 30, need: { episodes: 3, cards: 10 }, ready: 0,
          families: [{ family: "prophet_r37", name: "Prophet", episodes: 2, cards: 9, longest_candles: 14, next_value: 16, ready: false }, { family: "gmi_v12_70", name: "GMI", episodes: 1, cards: 4, longest_candles: 9, next_value: 16, ready: false }] }
      },
      weighting: reports.map((w) => weightingProgress(w.timeframe, w.report, w.received_at))
    },
    sync: syncChecks({ lastIngestAt, pending: 0, oldestPendingAt: null, weighting: reports, aiUsed })
  };

  // 5. GET /api/aether/status: the real readers, Aether answering with the overview above.
  env.AETHER_READER = { overview: async () => overview, sync: async () => overview.sync };
  const status = { status: "ok", aether: { ...(await aetherPushStatus(env, { now: NOW })), learned_pack: await packStatus(env, { now: NOW }), sync: await aetherSyncStatus(env, { now: NOW }), doctrine: await fetchEffectiveDoctrine(env, { now: NOW }) } };

  // 6. GET /api/engine/decisions?limit=1: the real engine's WAIT stored where it stores it, read back by the route's readers.
  await ensureDecisionSchema(env.DB);
  for (const sql of DECISION_SCHEMA_SQL) env.DB.raw.prepare(sql).run();
  const decision = latestDecision(env);
  env.DB.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(decision.decision_key, decision.bar_close, decision.decided_at, decision.stance, decision.confidence ?? null, decision.source, JSON.stringify(decision));
  const outcome_summary = await outcomeSummary(env.DB, { subject: ENGINE_SUBJECT, timeframe: "15", now: NOW }).catch(() => null);
  const decisions = { status: "ok", enabled: decisionEngineEnabled(env), decisions: await readDecisions(env, { limit: 1 }), outcome_summary };

  // The one edit to a reader's answer: the feed's vendor prefix of the decision key and symbol is dropped (no vendor name).
  const masked = JSON.parse(JSON.stringify(decisions).replaceAll("OANDA:XAUUSD", "XAUUSD"));
  return JSON.parse(JSON.stringify({ overview, status, analytics, weighting, decisions: masked }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = await seedAether();
  const dir = new URL("../fixtures/nexus-cockpit/aether/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const [name, key] of Object.entries(AETHER_FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(AETHER_FILES).length} fixtures to test/fixtures/nexus-cockpit/aether/`);
}
