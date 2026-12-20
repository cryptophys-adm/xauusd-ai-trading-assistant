// Decision Engine (owner decisions 2026-11-09): ONE decision as the single source of truth, replacing
// the two decisions shown before (the H1 decision of the 1H room and the deterministic Global decision).
// "Hanya ada 1 decision engine sebagai ssot": every agent takes part, the timeframe rooms and the
// background and right-panel agents; the AI decides within guardrails; it runs at every 15m close.
//
// Tier 1, witnesses (each from its own data, unchanged): the D1, 4H, 1H and 15m War Rooms (every
// agent's bias, the room's conclusion), News Daily, the Macro War Room and the strategy engine (the
// multi-timeframe confluence with the Key Level Agent's zones, the 5m trigger, vetoes and cautions).
// Context, not weighted: the economic calendar (the event gate), the market regime, the cross-asset
// correlations and the previous decision.
//
// Tier 2, the AI Decision Council (one model call, the moderator model): the only reader across the
// timeframes. It weighs the witnesses and chooses the stance (BUY, SELL or WAIT), the entry type (at
// market or a limit at the planned pullback), the target (TP1 or TP2), its confidence and the reasons.
//
// Guardrails (deterministic; the council can never break them). A BUY or SELL needs, for its side:
//   fresh         the 15m and the 1H rooms are available and not stale;
//   quorum        more than half of the witnesses' weight leans that way (QUORUM_MIN);
//   no veto       none of the strategy engine's vetoes for that side;
//   levels        a plan from the Key Level Agent's zones (planForDirection), never a model price;
//   reward        at least MIN_RRR reward-to-risk to the chosen target;
//   confidence    the council's confidence is at least MIN_CONFIDENCE.
// The confirmation candle is the ENTRY TRIGGER, not a gate of the decision (owner 2026-11-11, "apa
// sebaiknya masuk sebagai penentu setup entry saja ?" -> yes): in 87 decisions from 2026-11-10 14:45 the
// 5m Prophet confirmation never printed at a 15m close, so the gate only ever passed through the rooms.
// Each side carries entry_trigger (a verified 5m or a 15m Prophet confirmation on that side); a market
// entry waits for it at execution (src/ea-signal.mjs, checked live), a limit at the key level does not.
// A council answer that breaks one becomes WAIT, with the reason kept (overruled). When the model
// fails or its answer is invalid, the deterministic fallback decides: the strategy engine's decision
// when its side passes every guardrail, otherwise WAIT. A high-impact USD event stays a caution
// (owner decision 2026-11-08); the EA itself does not enter during the event blackout.
//
// The decision is stored once per 15m bar (D1 engine_decisions, KV latest). It feeds the MT5 EA
// (src/ea-signal.mjs), Telegram, the Signal Ledger (source "decision") and the Nexus card. Kill
// switch: DECISION_ENGINE = "off" restores the H1 decision for the EA, Telegram and the ledger.
// The server never sizes a position; prices come only from the key-level plan.

import { feedLabel, latestM1Close } from "./feed.mjs";
import { limitSignalMode, limitSignalStamp } from "./limit-signal.mjs";
import { limitRrMode, limitRrStamp, applyLimitRr, limitTpMaxR } from "./limit-rr.mjs";
import { trendContinuationMode, trendContinuationStamp } from "./trend-continuation.mjs";
import { decidePriceGateMode, decidePriceGateStamp, applyDecidePriceGate } from "./decide-price-gate.mjs";
import { goldClosedAt, nextGoldChange, SESSIONS, nyHour } from "./market-hours.mjs";
import { harmonicPrzCautions } from "./harmonic-prz-levels.mjs";
import { tauClockDecisionStamp, tauClockMode } from "./tau-clock.mjs";
import { harmonicNavMode, harmonicNavStamp, navCaution, navSide, navSupport, navTargetLevels } from "./harmonic-nav.mjs";
import { harmonic1mPrzMode, harmonic1mStamp, h1mCaution, h1mSide, h1mSupport } from "./harmonic-1m-prz.mjs";
import { loadStrategyInputs, buildStrategy, planForDirection, zoneLevels, riskChecks, triggerOf, squeezeOf, roomAtrOf, SQUEEZE_RULE, STRATEGY_PARAMS, atr, TP1_MIN_R, tp1MinROf, tp1KeyZoneMode, entryZoneMode, squeezeGuardEnabled } from "./strategy-engine.mjs";
import { buildGlobalConclusion } from "./global-conclusion.mjs";
import { readMacroRoom } from "./macro-room.mjs";
import { readCorrelations } from "./correlations.mjs";
import { us10yFresh } from "./us10y-daily.mjs";
import { loadRegimeMap, regimeAtClose } from "./market-regime.mjs";
import { eventRisk, gateCalendar } from "./econ-calendar.mjs";
import { calendarOutlook, calendarPartLean, surpriseStrength, surprisePull, CALENDAR_PART_IMPACTS } from "./calendar-agent.mjs";
import { calendarIntel } from "./econ-releases.mjs";
import { hudLevels } from "./hud-levels.mjs";
import { callBusModel, BUS_MAX_TOKENS } from "./model-call.mjs";
import { councilConfRetryMode, confRetryNeeded, takeConfRetry, confRetryRecord, CONF_RETRY_NOTE } from "./council-conf-retry.mjs";
import { naturalLanguageErrors, onlyNaturalLanguageErrors, NATURAL_LANGUAGE_CORRECTION } from "./natural-language.mjs";
import { shouldNotifyH1 } from "./h1-telegram.mjs";
import { fetchEffectiveDoctrine, formatDoctrineDirectives } from "./doctrine-consumer.mjs";
import { activeWitnessTuning } from "./witness-tuning.mjs";
import { collectNexusAnalytics } from "./nexus-analytics.mjs";
import { quorumDiscountMode, withQuorumDiscount, quorumDiscountStamp } from "./quorum-discount.mjs";
import { substituteGateMode, substituteGate, SUBSTITUTE_GATE_CHECK } from "./substitute-gate.mjs";
import { councilWouldSkip } from "./would-skip.mjs";
import { storeCouncilEvidence } from "./council-evidence-store.mjs";
import { debiasQuorumMode, debiasWeights, detectDecisionBiases, debiasStamp } from "./debias-quorum.mjs";
import { marketStructure } from "./market-structure.mjs";
import { pineAtr } from "./prophet-r37-oscillator.mjs";
import { learnedBlock, learnedKnowledgeEnabled } from "./learned-knowledge.mjs";
import { effectiveLearnedPack } from "./learned-live.mjs";
import { modelAdvice } from "./model-dataset.mjs";
import { shadowKnowledgeEnabled, shadowItems, planShadowCalls, runShadowCalls } from "./shadow-knowledge.mjs";
import { calibrationMode, readCalibration, calibrateFor } from "./confidence-calibration.mjs";
import { sessionOf } from "./outcome-scoring.mjs";
import { agentVetoRuleOf, resolveAgentVetoRule, A6_MIN_ONE_SIDED } from "./agent-veto.mjs";
import { roomBreakoutWaiveOf, roomWaiverFor, resolveRoomBreakoutWaive, loadRoomCorridors } from "./room-waive.mjs";
import { freshPatternModeOf, resolveFreshPatternMode, freshPlansRecord } from "./fresh-pattern.mjs";
import { smcZoneAheadMode, smcVerdictOf, smcZoneAheadCheck, smcZoneAheadRecord, SMC_ZONE_AHEAD_CHECK } from "./smc-zone-ahead.mjs";
import { aroundSet, zoneAheadMode, zoneAheadChecks, zoneAheadCheck, zonePlanPasses, zoneAimMode, zoneAimHeld, zoneFactorOf, zoneAheadSd, withZoneAhead } from "./zone-types.mjs";
import { sessionRangeReading, orbMode } from "./opening-range.mjs";
import { analyzeAmd, amdReading, amdMode } from "./amd-analyzer.mjs";
import { amdInputsOf, footprintStatusOf } from "./amd-inputs.mjs";
import { mssWitnessMode, mssReading, withMssWitness, mssWitnessRecord, replayStance } from "./mss-witness.mjs";
import { alWitnessMode, readAlWitness, alWitnessCard, withAlWitness, alWitnessStamp } from "./al-witness.mjs";
import { withoutStrategyWitness, WITNESS_RULE } from "./strategy-witness.mjs";
import { compositeCard, compositeQuorumParts, partOf, votedElsewhere, sw2Weights, MACRO_PARTS, TECHNICAL_PARTS } from "./composite-witness.mjs";
import { sessionLean } from "./session-lean.mjs";
import { amdPart, harmonicsFromBars, liquidityPart, patternsPart, structurePart } from "./technical-parts.mjs";
import { tcConfDropMode, tcConfDropStamp } from "./tc-conf-drop.mjs";
import { techConfluenceMode, technicalAnchors, confluenceOf, confluenceRecord, lastClosedClose, confluenceClusters } from "./technical-confluence.mjs";
import { tcKeyLevelMode, keyLevelsWithConfluence } from "./tc-key-level.mjs";
import { tcPmMode, confluenceLevels } from "./tc-pm.mjs";
import { tcStrategyMode, TC_STRATEGY_CTX, TC_STRATEGY_VERSION, candidateConfluence, strategyConfluenceRecord } from "./tc-strategy.mjs";
import { planSourceRefs, speakingSourceRefs, exclusionsOf, singleExclusion, excludeWhole, zoneId } from "./technical-exclusions.mjs";
import { keyLevelSetRecord, klsInForce } from "./key-level-set.mjs";
import { klsAlPlan, klsAlRecord } from "./kls-algo-labs.mjs";
import { wornZoneObstacleRecord, isWornZone, withQuorum, zoneSkip, trendExempt } from "./worn-zone-obstacle.mjs";
import { ictSetupMode, analyzeIctSetup, ictConflictCaution, ictConfluenceNote, ictSetupRecord } from "./ict-setup.mjs";
import {
  amdManipulationGuardMode, amdCorroborationMode, corroborationSides, counterAbsorptionCaution, gateDistributionPlans,
  amdGuardRecord, amdCorroborationRecord, AMD_DISTRIBUTION_AGENT, amdGuardScope, amdGuardSideChecks, amdCleanSides, AMD_GUARD_CHECK
} from "./amd-guard.mjs";
import { freshPatternPlans, withFreshPlans, agentStatuses, agentContext, agentPlans, agentCatalog, agentsConsensus, priceActionReading, suspendedPatterns, slimPlan, AGENT_IDS, DEFAULT_AGENT, strategyExecutionEnabled, agentConfidences, keyLevelTargets } from "./strategy-agents.mjs";
import { readPlanLearning, contextOf } from "./plan-learning.mjs";
import { readArmState, strategyArmMode } from "./strategy-arm.mjs";
import { publishToPlatform } from "./platform-reports.mjs";
import { positioningCard, positioningNow, POSITIONING_PROMPT } from "./positioning-lens.mjs";
import { lensKnobs, readLensState } from "./lens-policy.mjs";
import { mizanCard, mizanNow, mizanKnobs, readMizanState, mizanParityState, mizanIdentityPinned, recordMizanReading, MIZAN_PROMPT } from "./mizan-witness.mjs";
import { readLiquidityState, sweepFor, LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "./liquidity-lens.mjs";
import { RANGE_GATED_AGENTS, isRanging } from "./htf-cells.mjs";
import { alLevelsMode, alLevelsInputsOf, alLevelsStamp } from "./al-levels.mjs";
import { preCouncilGatesMode, preCouncilFacts, preCouncilGates, withPreGateChecks, bothSidesOnly, preGatesStamp, preGatesLine } from "./pre-council-gates.mjs";
import { alGuardMode, readAlGuard, withAlGuardChecks, alGuardStamp, alGuardLine } from "./al-guard.mjs";
import { alFilterMode, readAlFilterSnapshot, alFilterReading, withAlFilterChecks, alFilterStamp, alFilterLine } from "./al-filter.mjs";
import { modeShadowEvidence, writeShadowPlans } from "./mode-shadow.mjs";
import { readZoneHolds, applyZoneHolds, recordDecisionRule } from "./zone-readings.mjs";
import { smcConfirmStamp } from "./smc-confirm.mjs";
// RFC2c (src/execution-gating.mjs): SL_LIQUIDITY_BUFFER_MODE, LIMIT_FIRST_DISCIPLINE_MODE, SCALP_HORIZON_WEIGHTS_MODE.
import { orbRegimeStamp } from "./orb-regime-router.mjs";
import { slBufferArgs, slBufferedPlans, scalpHorizonWeightsMode, scalpHorizonCards, scalpHorizonRecord, limitFirstDisciplineMode, executionGatingStamp } from "./execution-gating.mjs";
import { blockedLines, summaryText, clipText } from "./decision-text.mjs";
import { decisionJsonForStorage, hydrateDecisions } from "./decision-storage.mjs";

/**
 * Pure: the pre-gates' holds, the AL_INTEGRATION guard's and the filter's in the shape withPreGateChecks reads
 * ({ checks }); null when none.
 */
export function shadowHolds(preGates, alGuard, alFilter = null) {
  const extra = [alGuard, alFilter].filter(Boolean);
  if (!preGates && !extra.length) return null;
  if (!extra.length) return preGates;
  const side = (k) => [...(preGates?.checks?.[k] ?? []), ...extra.flatMap((x) => x.checks?.[k] ?? [])];
  return { gates: preGates?.gates ?? {}, checks: { long: side("long"), short: side("short") } };
}
export const DECISION_ENGINE_VERSION = "cryptophys.decision-engine.v1";
export const SYMBOL = "OANDA:XAUUSD";
const M15_MS = 900_000;
// STRATEGY_AGENTS (owner 2026-11-13: "libatkan agen strategi dalam decision council. Atur ulang
// pembobotannya. agen strategi ini sejajar dengan TF karena merupakan konsensus dari beberapa agen"):
// the live strategy agents' consensus (src/strategy-agents.mjs agentsConsensus) is a witness with the
// weight of the D1, 4H and 1H rooms. The other witnesses gave it its weight in proportion; the session's
// 0.02 and the calendar's 0.08 (owner 2026-11-12) were kept. When no agent sees its setup the witness
// drops out and the others' shares are the ones from before it.
/** Witness weights (sum 1). A missing or stale witness drops out and the rest renormalise. */
export const WITNESS_WEIGHTS = Object.freeze({ D1: 0.1667, H4: 0.1667, H1: 0.1667, M15: 0.125, NEWS: 0.0833, MACRO: 0.0416, STRATEGY: 0.0833, STRATEGY_AGENTS: 0.1667 });
// CALENDAR (owner 2026-11-12: "horizon news release mempengaruhi bobot", 0.08): the economic calendar
// counts only inside a release's horizon. The other witnesses gave it 0.08 in proportion (the session's
// 0.02 floor kept), so outside a horizon, when CALENDAR drops out, their shares are the B-11 ones.
// SW2 (owner 2026-12-06): the Macro card is the fundamental voice, its parts each a weight key: MACRO_DRIVERS (the dollar and
// yields, with the room's 0.0315 since the room is the narrative, not counted), MACRO_CALENDAR (0.02, every impact) and NEWS;
// CALENDAR's own card retired, the rest of its 0.08 spread over every witness in proportion (src/composite-witness.mjs
// sw2Weights over the B-11 set of SW1b).
export const B11_SW1B_WEIGHTS = Object.freeze({ D1: 0.1263, H4: 0.1263, H1: 0.1263, M15: 0.0947, NEWS: 0.0632, MACRO: 0.0315, STRATEGY: 0.0632, KEY_LEVELS: 0.0395, REGIME: 0.0395, TREND_TF: 0.0395, MACRO_DRIVERS: 0.0237, SESSION: 0.02, CALENDAR: 0.08, STRATEGY_AGENTS: 0.1263 });
export const EXTENDED_WITNESS_WEIGHTS = Object.freeze(sw2Weights(B11_SW1B_WEIGHTS));
/**
 * The witness weights in force: the auto-tuned set the run loaded (env.DYNAMIC_WITNESS_WEIGHTS, from
 * src/witness-tuning.mjs) when present, else the B-11 set while GLOBAL_DECISION_WEIGHTED is on, else the base set.
 */
export function activeWitnessWeights(env) {
  if (env?.DYNAMIC_WITNESS_WEIGHTS && typeof env.DYNAMIC_WITNESS_WEIGHTS === "object") {
    // A set stored before SW2 folds into the SW2 keys (sw2Weights; the stored state itself is never written).
    return sw2Weights(env.DYNAMIC_WITNESS_WEIGHTS);
  }
  return decisionWeightedEnabled(env) ? EXTENDED_WITNESS_WEIGHTS : WITNESS_WEIGHTS;
}
/** The squeeze guardrail (owner 2026-11-13): on unless SQUEEZE_GUARD is "off" (src/strategy-engine.mjs holds the reader). */
export { squeezeGuardEnabled };
export function decisionWeightedEnabled(env) { return String(env?.GLOBAL_DECISION_WEIGHTED ?? "false").trim().toLowerCase() === "true"; }
export const QUORUM_MIN = 0.5;
export const LEAN = 0.15;
export const QUORUM_DECAY_PER_HOUR = 0.9;
export const MIN_RRR = STRATEGY_PARAMS.min_rrr;
export const MIN_CONFIDENCE = STRATEGY_PARAMS.min_confidence;
/** The witness rule each decision record carries (`witness_rule`, as `confidence_prompt` carries its wording); src/strategy-witness.mjs. */
export { WITNESS_RULE };
/** The council's confidence wording: "v2" defines it as its own judgement of the stance (owner 2026-11-17, fix b). */
export const COUNCIL_CONFIDENCE_PROMPT = "v2";
export const COUNCIL_DEADLINE_MS = 90_000;
export const COUNCIL_SKIP_REASON = "skipped_both_sides_blocked";
export function councilSkipBlockedEnabled(env) { return String(env?.COUNCIL_SKIP_BLOCKED ?? "off").trim().toLowerCase() === "on"; }
/** The sweep decides a bar whose 15m room did not trigger the engine this long after its close. */
export const SWEEP_AFTER_MS = 4 * 60_000;
export const DECISION_LATEST_KEY = "decision-engine:latest";
/** The caution of a decision made on the MT5 fallback feed (docs/RFC_MT5_FALLBACK.md). */
// TV-exit #6 (2026-11-28): news (#4, the publishers' feeds) and the USDT market cap (#3, CoinMarketCap) no longer come from
// TradingView, so only the 10-year yield waits while the broker's bars stand in.
export const MT5_FALLBACK_CAUTION = "Market data comes from the broker's MT5 bars because TradingView sends no bars (its quota used up, a pause or an outage); the dollar index is computed from the broker's currency pairs, and the 10-year yield is stale.";
/**
 * TV-exit #2 (the orchestrator, 2026-11-28): the caution of a decision made while MT5 is the primary feed but the feed
 * bridge is stale, so the executor's own broker serves (another venue; its basis to the feed was about -0.17).
 */
export const MT5_EXECUTOR_CAUTION = "Market data comes from the executor's own broker because the feed bridge's bars are stale; that broker is another venue, so its prices sit a little apart from the usual feed, and levels built on them may be off by that gap.";
export const TRADING_MODE_KEY = "trading:mode";
/** Runtime trading mode: env first, then KV (UI selector), default intraday. */
export async function tradingMode(env) {
  const envMode = String(env?.TRADING_MODE ?? "").trim().toLowerCase();
  if (TRADING_MODES_LIST.includes(envMode)) return envMode;
  try {
    const v = String(await env?.SIGNAL_CACHE?.get?.(TRADING_MODE_KEY) ?? "").trim().toLowerCase();
    if (TRADING_MODES_LIST.includes(v)) return v;
  } catch { /* ignore */ }
  return "intraday";
}
/**
 * A person sets the trading mode (owner 2026-11-13: "ya, kerjakan semua"): only through the Omega Worker's
 * POST /api/trading-mode (a signed-in person, same origin), never a GET. A server TRADING_MODE pins the mode,
 * and then the stored one has no effect, so the change is refused rather than silently ignored.
 */
// "range" (owner 2026-11-18, confirmed: "Setuju"): the 4th mode, for a ranging 1H regime: only the range strategies trade
// (src/htf-cells.mjs applyRangeMode), with the intraday thresholds; it leaves by itself on a breakout.
export const TRADING_MODES_LIST = Object.freeze(["scalp", "intraday", "swing", "range"]);
export async function setTradingMode(env, { mode, actor = "" } = {}) {
  const asked = String(mode ?? "").trim().toLowerCase();
  if (!TRADING_MODES_LIST.includes(asked)) return { ok: false, error: "mode must be scalp, intraday, swing or range" };
  if (!String(actor).trim()) return { ok: false, error: "a person makes this change" };
  const envMode = String(env?.TRADING_MODE ?? "").trim().toLowerCase();
  if (TRADING_MODES_LIST.includes(envMode)) return { ok: false, error: "pinned_by_server", mode: envMode };
  const previous = await tradingMode(env);
  if (previous === asked) return { ok: true, mode: asked, previous, changed: false };
  await env.SIGNAL_CACHE.put(TRADING_MODE_KEY, asked);
  return { ok: true, mode: asked, previous, changed: true };
}
export const DECISION_TELEGRAM_KEY = "telegram:decision-engine:last:v1";

/** The trading modes' thresholds (owner 2026-11-10). Unknown modes read as intraday. Doctrine: engine_thresholds. */
export const MODE_THRESHOLDS = Object.freeze({
  // Scalp (owner 2026-11-12: "untuk mode scalping jangan TP berdasarkan RRR tapi target di Key Level
  // terdekat", "Tanpa batas RRR"): the target is the nearest key level ahead, with no reward minimum.
  // TP1-KZ replaces that for TP1 in every mode (owner 2026-11-23: "ok setuju, TP1 ke key zone minimal 1R, karena di
  // perjalanan position manager juga mengawal jika perlu close lebih cepat untuk mengamankan profit"): the strategy
  // agents' TP1 is the nearest key zone ahead and pays at least TP1_MIN_R (1R); scalp's min_rrr stays 0, so for scalp
  // the floor is 1R on TP1 (src/strategy-engine.mjs tp1KeyZoneOf; switch TP1_KEY_ZONE_MODE).
  scalp: Object.freeze({ quorum_min: 0.45, min_rrr: 0, lean: 0.1, target: "nearest" }),
  intraday: Object.freeze({ quorum_min: 0.5, min_rrr: 1.5, lean: 0.15 }),
  swing: Object.freeze({ quorum_min: 0.6, min_rrr: 2.0, lean: 0.2 }),
  // Range (owner 2026-11-18): the intraday thresholds; what differs is who may trade (the range strategies only).
  range: Object.freeze({ quorum_min: 0.5, min_rrr: 1.5, lean: 0.15 })
});
/**
 * Pure: the mode and its thresholds. `knobs` are the council's live knob values (src/council-knob-tuning.mjs, already
 * clamped to their bounds): decision.quorum_min.<mode> and decision.min_rrr.<mode> replace the mode's value.
 */
export function modeThresholds(mode, knobs = null) {
  const m = String(mode ?? "intraday").trim().toLowerCase();
  const key = Object.hasOwn(MODE_THRESHOLDS, m) ? m : "intraday";
  const out = { mode: key, ...MODE_THRESHOLDS[key] };
  const q = knobs?.[`decision.quorum_min.${key}`], r = knobs?.[`decision.min_rrr.${key}`];
  if (typeof q === "number" && Number.isFinite(q)) out.quorum_min = q;
  if (typeof r === "number" && Number.isFinite(r) && key !== "scalp") out.min_rrr = r;
  return out;
}
/** The council's confidence floor: the live knob decision.min_confidence when set, else MIN_CONFIDENCE. */
export function minConfidenceOf(env) {
  const v = env?.COUNCIL_KNOBS?.["decision.min_confidence"];
  return typeof v === "number" && Number.isFinite(v) ? v : MIN_CONFIDENCE;
}

const STANCES = ["BUY", "SELL", "WAIT"];
const BIASES = ["BULLISH", "BEARISH", "NEUTRAL"];
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const clip = (s, n) => String(s ?? "").slice(0, n);
const dirOf = (s) => (s === "BUY" || s === "BULLISH" || s === "LONG" ? 1 : s === "SELL" || s === "BEARISH" || s === "SHORT" ? -1 : 0);
const sideOf = (v) => (!isNum(v) || Math.abs(v) < LEAN ? "NEUTRAL" : v > 0 ? "BULLISH" : "BEARISH");
const stanceOf = (dir) => (dir > 0 ? "BUY" : dir < 0 ? "SELL" : "WAIT");

/** The engine is on unless DECISION_ENGINE is "off". */
export function decisionEngineEnabled(env) {
  return String(env?.DECISION_ENGINE ?? "on").trim().toLowerCase() !== "off";
}

/** The decision key of the 15m bar that closed at `closeIso` (OANDA:XAUUSD:15:<open ms>), or null. */
export function decisionKeyFor(closeIso) {
  const t = Date.parse(String(closeIso ?? ""));
  if (!Number.isFinite(t)) return null;
  const close = Math.floor(t / M15_MS) * M15_MS;
  return `${SYMBOL}:15:${close - M15_MS}`;
}
/** The close (ms) of a decision key's bar. */
export const keyCloseMs = (key) => Number(String(key ?? "").split(":").pop()) + M15_MS;

// ---------------------------------------------------------------- witnesses and quorum

/**
 * Pure: the witness cards from the Global Conclusion's rows (the four rooms, News Daily, the Macro
 * room) and the strategy engine. Each: lean in [-1, 1] (the room's agents' confidence-weighted bias),
 * the witness's own decision and confidence, its summary, and whether it counts (available, not stale).
 */
export function witnessCards({ global = null, strategy = null, context = {}, env = null } = {}) {
  const rows = new Map((global?.timeframes || []).map((t) => [t.key, t]));
  // With GLOBAL_DECISION_WEIGHTED (owner 2026-11-10: on) every witness takes its B-11 weight, so the
  // extended witnesses hold their designed 20 % instead of being added on top of a full set.
  const W = activeWitnessWeights(env);
  const cards = [];
  for (const key of ["D1", "H4", "H1", "M15", "NEWS", "MACRO"]) {
    const t = rows.get(key);
    const lean = isNum(t?.lean) ? r2(t.lean) : null;
    cards.push({
      key, label: t?.label ?? key, role: t?.role ?? null, weight: W[key],
      available: Boolean(t?.available) && lean != null, stale: Boolean(t?.stale), lean, side: sideOf(lean),
      decision: t?.action ?? null, confidence: isNum(t?.confidence) ? r2(t.confidence) : null, summary: clip(t?.summary, 400) || null, at: t?.at ?? null
    });
  }
  const dir = dirOf(strategy?.direction);
  const sLean = strategy ? r2(dir * Math.max(isNum(strategy.alignment) ? strategy.alignment : 0, isNum(strategy.confidence) ? strategy.confidence : 0)) : null;
  cards.push({
    key: "STRATEGY", label: "Strategy", role: "multi-timeframe confluence", weight: W.STRATEGY,
    available: Boolean(strategy), stale: false, lean: sLean, side: sideOf(sLean),
    decision: strategy?.decision ?? null, state: strategy?.state ?? null, confidence: isNum(strategy?.confidence) ? strategy.confidence : null,
    summary: clip(strategy?.headline, 400) || null, at: null
  });
  // The strategy agents' consensus (owner 2026-11-13): which side the live agents see their setups on. It
  // counts only while an agent speaks; `voices` names who speaks for each side.
  const sa = context?.strategy_agents ?? null;
  const saLean = isNum(sa?.lean) ? r2(clamp(sa.lean, -1, 1)) : null;
  cards.push({
    key: "STRATEGY_AGENTS", label: "Strategy agents", role: "the agents' setups on the chart", weight: W.STRATEGY_AGENTS ?? (decisionWeightedEnabled(env) ? EXTENDED_WITNESS_WEIGHTS : WITNESS_WEIGHTS).STRATEGY_AGENTS,
    available: saLean != null, stale: false, lean: saLean, side: sideOf(saLean), decision: null, confidence: null, summary: clip(sa?.summary, 400) || null, at: null,
    ...(sa ? { voices: { long: sa.long ?? [], short: sa.short ?? [], live: sa.live ?? null } } : {})
  });
  if (decisionWeightedEnabled(env)) {
    // Owner 2026-11-10 ("buat witness baru benar-benar independen"): each extended witness reads its own
    // data (price against the Key Level Agent's zones, the 1H bars and sensors, the D1/4H/1H bars, the
    // dollar and yields), never the strategy engine's direction or a room's lean (independentWitnesses).
    const ind = context?.independent ?? {};
    // SW2: the Technical card, the one rule-based chart-reading voice (src/composite-witness.mjs): the trend timeframes, the
    // zones and key levels (one part), the regime, the session (src/session-lean.mjs, London and New York only) and the readings
    // of the Technical group (structure, liquidity, AMD, patterns, harmonics; context.technical). It replaces the TREND_TF,
    // KEY_LEVELS, REGIME and SESSION cards.
    const tech = context?.technical ?? {};
    const sl = Array.isArray(context?.m15Bars) ? sessionLean(context.m15Bars, context?.now ?? Date.now(), { events: context?.calendar?.events ?? [] }) : null;
    const indPart = (key, w, tf, ref) => partOf(key, W[key], { lean: w?.lean, available: isNum(w?.lean), stale: w?.stale === true, at: context?.now ? new Date(context.now).toISOString() : null, reason: w?.summary ?? "no reading", tf, refs: ref ? [ref] : Array.isArray(w?.refs) ? w.refs : [] });
    // SW2 addendum 5: a part whose objects all vote via Strategy agents (src/technical-exclusions.mjs) says so; it does not count.
    const exclPart = (p, w) => (w?.voted_elsewhere ? votedElsewhere(p, w.voted_elsewhere) : p);
    const techPart = (name) => { const t = tech[name]; return exclPart(partOf(TECHNICAL_PARTS[name], W[TECHNICAL_PARTS[name]], t ? { lean: t.lean, available: isNum(t.lean), stale: t.stale === true, at: t.at ?? null, reason: t.reason ?? "", tf: t.tf ?? [], tf_leans: t.tf_leans, refs: t.refs ?? [] } : { lean: null, available: false, reason: "no reading" }), t); };
    const slBy = sl ? singleExclusion("session", { lean: sl.lean, ref: sl.ref }, context?.exclusions ?? null) : null;
    const technicalCard = compositeCard({ key: "TECHNICAL", label: "Technical", role: "the rule-based chart-reading voice: trend, zones and key levels, regime, session, structure, liquidity, AMD, patterns, harmonics", parts: {
      trend_tf: indPart("TREND_TF", ind.trend_tf, ["1H", "4H", "1D"], ind.trend_tf ? { view: "structure", tf: "1H" } : null),
      zones: exclPart(indPart("KEY_LEVELS", ind.key_levels, ["15m", "1H"], null), ind.key_levels),
      regime: indPart("REGIME", ind.regime, ["1H"], null),
      session: slBy ? votedElsewhere(partOf(TECHNICAL_PARTS.session, W.SESSION, { lean: null, available: false, at: context?.now ? new Date(context.now).toISOString() : null, reason: sl.reason, tf: sl.tf, refs: [{ ...sl.ref, excluded_by: slBy }] }), slBy) : partOf(TECHNICAL_PARTS.session, W.SESSION, sl ? { lean: sl.lean, available: true, at: context?.now ? new Date(context.now).toISOString() : null, reason: sl.reason, tf: sl.tf, refs: [sl.ref], inputs: sl.inputs } : { lean: null, available: false, reason: "outside the London and New York sessions" }),
      structure: techPart("structure"), liquidity: techPart("liquidity"), amd: techPart("amd"), patterns: techPart("patterns"), harmonics: techPart("harmonics")
    } });
    if (sl && technicalCard.parts.session) technicalCard.parts.session.inputs = sl.inputs;
    // SW3 step 2 (TECH_CONFLUENCE_MODE; src/technical-confluence.mjs, docs/RFC_SW3_TECHNICAL_CONFLUENCE.md): where the
    // anchored parts meet. "record" stamps the card's confluence (price-free) and leaves the lean; "on" applies the
    // multiplier to the lean (the weight never moves); "off" computes nothing.
    const tcMode = techConfluenceMode(env);
    if (tcMode !== "off") {
      try {
        const now = context?.now ?? Date.now();
        const price = lastClosedClose(context?.m15Bars ?? [], now) ?? (isNum(strategy?.price) ? strategy.price : null);
        const atr = isNum(strategy?.atr_h1) ? strategy.atr_h1 : null;
        const anchors = technicalAnchors({ strategy, technical: tech, session: slBy ? null : sl, exclusions: context?.exclusions ?? null, price });
        const conf = confluenceOf(anchors, { price, atr });
        technicalCard.confluence = confluenceRecord(conf, { mode: tcMode, lean_linear: technicalCard.lean, atr });
        if (tcMode === "on" && technicalCard.confluence.multiplier !== 1) {
          technicalCard.lean = technicalCard.confluence.lean_confluence;
          technicalCard.side = sideOf(technicalCard.lean);
        }
      } catch { /* the card as without confluence */ }
    }
    cards.push(technicalCard);
    // SW2: the Macro card, the one fundamental voice (src/composite-witness.mjs): the dollar and yields, the economic calendar
    // (every impact, always on) and News Daily vote; the Macro War Room is its narrative (context, not counted). It takes the
    // MACRO card's place; the NEWS and CALENDAR cards are its parts.
    const md = ind.macro_drivers, news = rows.get("NEWS"), room = rows.get("MACRO");
    const cal = calendarPartLean(context?.calendar_all ?? null, context?.now ?? Date.now());
    const newsLean = isNum(news?.lean) ? r2(news.lean) : null, roomLean = isNum(room?.lean) ? r2(room.lean) : null;
    const macroCard = compositeCard({ key: "MACRO", label: "Macro", role: "the fundamental voice: dollar and yields, the economic calendar, the news", parts: {
      drivers: partOf(MACRO_PARTS.drivers, W.MACRO_DRIVERS, { lean: md?.lean, available: isNum(md?.lean), stale: md?.stale === true, at: md?.as_of ?? null, as_of: md?.as_of ?? null, reason: md?.summary ?? "no dollar or yield print", tf: ["4H", "1D"] }),
      calendar: partOf(MACRO_PARTS.calendar, W.MACRO_CALENDAR, cal ? { lean: cal.lean, available: true, at: cal.as_of, reason: cal.summary, impacts: cal.impacts, refs: [], tf: [] } : { lean: null, available: false, reason: "no calendar read" }),
      news: partOf(MACRO_PARTS.news, W.NEWS, { lean: newsLean, available: Boolean(news?.available) && newsLean != null, stale: Boolean(news?.stale), at: news?.at ?? null, reason: clip(news?.summary, 300) || "no News Daily reading", tf: [] }),
      room: partOf(MACRO_PARTS.room, W.MACRO ?? 0, { lean: roomLean, context: true, at: room?.at ?? null, confidence: isNum(room?.confidence) ? r2(room.confidence) : undefined, reason: clip(room?.summary, 300) || "no Macro War Room conclusion", tf: ["4H", "1D"] })
    }, extra: cal ? { calendar: { impacts: cal.impacts, n_releases: cal.n_releases, n_consensus: cal.n_consensus, as_of: cal.as_of } } : {} });
    if (macroCard.parts.calendar && cal) Object.assign(macroCard.parts.calendar, { impacts: cal.impacts, n_releases: cal.n_releases, n_consensus: cal.n_consensus });
    const mi = cards.findIndex((c) => c.key === "MACRO");
    cards.splice(mi, 1, macroCard);
    cards.splice(cards.findIndex((c) => c.key === "NEWS"), 1);
  }
  return cards;
}
/** Pure: the weighted quorum of the counting witnesses: the score and each side's share of the weight. */
const _decayFactor = (c, now, decayPerHour) => {
  const t = Date.parse(String(c?.at ?? ""));
  if (!Number.isFinite(t)) return 1;
  const ageHours = Math.max(0, (now - t) / 3_600_000);
  const f = Number(decayPerHour);
  if (!Number.isFinite(f) || f <= 0 || f > 1) return 1;
  return Math.pow(f, ageHours);
};
export function quorumOf(cards, { now = Date.now(), decayPerHour = QUORUM_DECAY_PER_HOUR, analytics = null } = {}) {
  // SW1 (src/strategy-witness.mjs): a card marked quorum: false (the STRATEGY card, context only) stays for the council and
  // the record but never counts; no other card carries the mark.
  const counting = (cards || []).filter((c) => c.available && !c.stale && isNum(c.lean) && c.quorum !== false);
  const discounts = analytics?.quorum_weighting_input?.agent_weight_discounts;
  const decayed = counting.map((c) => {
    // SW1b: the merged MACRO card counts each part at its share of the card's weight, its own age and its own discount
    // (keyed MACRO and MACRO_DRIVERS, as the two cards were), so with both parts counting the score is the two cards'.
    const parts = compositeQuorumParts(c);
    if (parts && parts.length) {
      let pw = 0, pl = 0;
      for (const [k, w0, lean, p] of parts) {
        let w = w0 * _decayFactor(p, now, decayPerHour);
        if (discounts?.[k] !== undefined) w *= discounts[k];
        pw += w; pl += w * lean;
      }
      return { ...c, lean: pw > 0 ? pl / pw : c.lean, _w: pw };
    }
    let w = c.weight * _decayFactor(c, now, decayPerHour);
    // Apply agent-level compliance discount or stuck disqualification from Nexus Analytics & Intelligent Aether
    if (analytics?.quorum_weighting_input?.agent_weight_discounts?.[c.key] !== undefined) {
      w *= analytics.quorum_weighting_input.agent_weight_discounts[c.key];
    }
    return { ...c, _w: w };
  });
  const allWeight = decayed.reduce((s, c) => s + c._w, 0);
  if (!allWeight) return { score: null, bias: "NEUTRAL", long_share: 0, short_share: 0, neutral_share: 0, witnesses: 0, weight: 0, share_needed_above: 0.5 };
  // Neutral witnesses are excluded from the quorum denominator (G-06): only directional weight counts.
  const directional = decayed.filter((c) => Math.abs(c.lean) >= LEAN);
  const dirWeight = directional.reduce((s, c) => s + c._w, 0);
  const total = dirWeight > 0 ? dirWeight : allWeight;
  const share = (pred) => r2(directional.filter(pred).reduce((s, c) => s + c._w, 0) / total);
  const score = r2(decayed.reduce((s, c) => s + c._w * c.lean, 0) / allWeight);

  // Dynamic Quorum Consensus floor adapted via Nexus Analytics & Aether (execution friction + volatility)
  const baseShare = 0.5;
  const friction = analytics?.quorum_weighting_input?.friction_surcharge ?? 0;
  const vol = analytics?.quorum_weighting_input?.volatility_surcharge ?? 0;
  const shareNeededAbove = r2(clamp(baseShare + friction + vol, 0.45, 0.75));

  return {
    score, bias: sideOf(score),
    long_share: share((c) => c.lean >= LEAN), short_share: share((c) => c.lean <= -LEAN),
    neutral_share: r2((allWeight - dirWeight) / allWeight),
    witnesses: counting.length, weight: r2(allWeight),
    share_needed_above: shareNeededAbove
  };
}

// ---------------------------------------------------------------- the Technical card's readings
/**
 * Pure (SW2): the readings of the Technical group the Technical card's new parts vote with (src/technical-parts.mjs), from
 * state the engine already holds at the decision: the MSS bars (structure), lens B's state (liquidity), the AMD analysis, the
 * key-level agent's patterns with their calibration (patterns) and the harmonic PRZ reading (harmonics). Never throws.
 */
export function technicalReadings({ inputs = {}, strategy = null, liquidity = null, now = Date.now(), exclusions = null, base = null } = {}) {
  const safe = (fn) => { try { return fn() ?? undefined; } catch { return undefined; } };
  // Each reading computed here from the bars, as its Nexus page computes it, never from a switch's "record" output: a switch
  // left at "record" (MSS_WITNESS_MODE, the AMD modes, HARMONIC_PRZ_LEVELS) changes no decision, the card's parts included.
  // SW2 "one source": the pages' windows (inputs.technicalBars, src/strategy-engine.mjs), else the bars the inputs hold.
  const tb = inputs?.technicalBars ?? null;
  const bars = { "15": (tb?.["15"] ?? inputs?.m15Bars ?? []).slice(-160), "60": (tb?.["60"] ?? inputs?.h1Bars ?? []).slice(-160) };
  // SW3 3b-1: `base`, the same inputs' reading without the exclusions (keyLevelsConfluenceAt's, made before the plans),
  // lends the parts the exclusions never touch (harmonics, the AMD analysis, the liquidity reading), so they are made once.
  const amd = base ? undefined : safe(() => { const a = amdInputsOf({ strategy, liquidityState: liquidity?.state ?? null, m15Snapshot: inputs?.m15Snapshot ?? null, now }); return analyzeAmd(inputs?.amdBars ?? inputs?.m15Bars ?? [], { atr1h: strategy?.atr_h1 ?? null, htfBias: a.htfBias, corroboration: a.corroboration }); });
  const out = {
    structure: safe(() => structurePart(bars, now, { exclude: exclusions?.structure ?? null })),
    liquidity: base ? base.liquidity : safe(() => liquidityPart(liquidity, now)),
    amd: base ? base.amd : safe(() => amdPart(amd, now)),
    patterns: safe(() => patternsPart(strategy?.key_levels?.patterns ?? null, now, { calibration: inputs?.patternCalibration ?? null, exclude: exclusions?.patterns ?? null })),
    harmonics: base ? base.harmonics : safe(() => harmonicsFromBars(tb ?? { "15": inputs?.m15Bars, "60": inputs?.h1Bars, "240": inputs?.h4Bars, D: inputs?.d1Bars }, now))
  };
  // SW2 addendum 5: a single-object part whose object a speaking agent trades (the sweep, the distribution) votes there.
  for (const name of ["liquidity", "amd"]) { const by = singleExclusion(name, out[name], exclusions); if (by) out[name] = excludeWhole(out[name], by, name); }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

// ---------------------------------------------------------------- composite sentiment
/** Pure: the Macro card's lean (SW2, a card with parts), or null without one: the composite sentiment's macro number. */
export function macroCardLean(cards) {
  const m = (cards || []).find((c) => c?.key === "MACRO" && c.parts && c.parts.calendar);
  return m && isNum(m.lean) ? m.lean : null;
}
export function compositeSentiment({ news = null, macro = null, newsLean = null, macroScore = null } = {}) {
  let nl = isNum(newsLean) ? newsLean : null;
  if (nl == null && news) {
    if (isNum(news.lean)) nl = news.lean;
    else if (news.counts) {
      const c = news.counts;
      const b = Number(c.bullish) || 0, s = Number(c.bearish) || 0, n = Number(c.neutral) || 0;
      if (b + s + n) nl = (b - s) / (b + s + n);
    } else if (news?.tldr?.status === "ok") {
      nl = dirOf(news.tldr.stance) * (isNum(news.tldr.confidence) ? news.tldr.confidence : 0.5);
    }
  }
  let ms = isNum(macroScore) ? macroScore : null;
  if (ms == null && macro) {
    const mc = macro?.conclusion?.status === "ok" ? macro.conclusion : macro?.conclusion ?? null;
    if (mc && isNum(mc.confidence)) ms = dirOf(mc.bias ?? mc.stance ?? mc.action) * mc.confidence;
    else if (isNum(macro.lean)) ms = macro.lean;
    else if (isNum(macro.score)) ms = macro.score;
  }
  const parts = [];
  if (isNum(nl)) parts.push({ v: nl, w: 0.5 });
  if (isNum(ms)) parts.push({ v: ms, w: 0.5 });
  if (!parts.length) return null;
  const tw = parts.reduce((s, p) => s + p.w, 0);
  return r2(parts.reduce((s, p) => s + p.v * p.w, 0) / tw);
}

// ---------------------------------------------------------------- market context (owner 2026-11-09)
// "masukan sentiment, regime, macro drivers dan juga session (perlu ditambah hari tanggal dan market
// open/closed) menjadi pertimbangan global decision": the right panel's cards go to the council in
// `context.market`, give deterministic cautions, and a closed market is a guardrail.

// The sessions and the New York clock live in src/market-hours.mjs (Track A PR 2: one session clock); SESSIONS is
// re-exported here for the readers that import it from the Decision Engine.
export { SESSIONS };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Pure: the session at `now`: day and date (UTC), market open or closed, the active sessions, the next change. */
export function sessionAt(now) {
  const d = new Date(now), h = nyHour(now);
  const open = marketOpenAt(now);
  const active = open ? SESSIONS.filter((x) => (h >= x.from && h < x.to) || (h + 24 >= x.from && h + 24 < x.to)).map((x) => x.name) : [];
  // The next weekly close (Friday 17:00 New York) while open, or the reopen (Sunday 18:00 New York) while closed.
  const next = new Date(nextGoldChange(now).at);
  return {
    day: DAYS[d.getUTCDay()], date: d.toISOString().slice(0, 10), time_utc: d.toISOString().slice(11, 16), new_york_hour: Math.floor(h),
    market_open: open, active, overlap: active.length > 1,
    liquidity: !open ? "closed" : active.length > 1 ? "high" : active.length ? "normal" : "thin",
    next_change: { to: open ? "closed" : "open", at: next.toISOString(), minutes: Math.round((next.getTime() - now) / 60_000) }
  };
}

/** Pure: the regime of a HUD snapshot (the Nexus regime radar's sensors, 0 to 1) and the bar regime label. */
export function regimeOf(snapshot, label = null) {
  const r = snapshot ? hudLevels(snapshot).regime : null;
  const v = Object.fromEntries((r?.axes || []).map((a) => [a.key, a.value]));
  const character = v.trend == null ? null : v.trend > 0.6 ? "trending" : v.trend < 0.45 ? "mean-reverting" : "weakly trending";
  return { label: label ?? null, character, chaos: r?.chaos === true, stretch_z: isNum(r?.z) ? r2(r.z) : null, sensors: v };
}

/**
 * Pure: the macro drivers of the last 24 hours (News Daily's market context, as on the Nexus card) and
 * the cross-asset correlations; `lean` is the dollar's pull on gold (a falling dollar is bullish).
 */
export function macroDriversOf(context = null, correlations = null, now = Date.now()) {
  const pctOf = (k) => (isNum(context?.[k]?.change_24h_percent) ? r2(context[k].change_24h_percent) : null);
  // usdt_dominance holds the USDT market cap change (label fixed 2026-11-27); the stored key stays for record continuity.
  const drivers = { gold: pctOf("gold"), dollar: pctOf("dollar"), oil: pctOf("oil"), usdt_dominance: pctOf("usdt") };
  // The dollar's pull (the lean, the gold-dollar link and the dollar caution) only while fresh, as MACRO_DRIVERS.
  const dollarStale = drivers.dollar != null && !macroInputFresh(context?.dollar?.as_of, now);
  if (dollarStale) drivers.dollar = null;
  const link = drivers.gold == null || drivers.dollar == null ? null : Math.sign(drivers.gold) === -Math.sign(drivers.dollar) ? "inverse (usual)" : "same way (the inverse link is off)";
  const lean = drivers.dollar == null ? null : r2(Math.max(-1, Math.min(1, -drivers.dollar / 0.5)));
  return { change_24h_percent: drivers, dollar_stale: dollarStale, dollar_as_of: context?.dollar?.as_of ?? null, gold_dollar_link: link, lean, cross_assets: (correlations?.assets || []).filter((a) => a.available).map((a) => ({ name: a.name, change_1d: a.change?.["1d"] ?? null, correlation_with_gold: a.correlation?.short ?? null })) };
}

/** Pure: the market sentiment: the witnesses' weighted lean, the composite (news and macro) and the 24-hour headlines. */
export function sentimentOf({ quorum = null, news = null, macro = null, macroLean = null } = {}) {
  const c = news?.counts ?? {};
  return {
    // SW2: the composite is the Macro card's lean (one macro number everywhere) when the card was built.
    weighted_lean: quorum?.score ?? null, bias: quorum?.bias ?? null, composite: isNum(macroLean) ? macroLean : compositeSentiment({ news, macro }),
    headlines: { bullish: Number(c.bullish) || 0, bearish: Number(c.bearish) || 0, neutral: Number(c.neutral) || 0 },
    news_tldr: news?.tldr?.status === "ok" ? { stance: news.tldr.stance ?? null, confidence: news.tldr.confidence ?? null } : null
  };
}

/** Pure: the right panel's market context: sentiment, regime (15m and 1H), macro drivers and the session. */
export function marketContextOf(loaded, quorum = null, now = Date.now(), { macroLean = null } = {}) {
  const { inputs = {}, correlations = null, regime = null, macro = null, calendar = null, calendar_all = null } = loaded || {};
  return {
    sentiment: sentimentOf({ quorum, news: inputs.news ?? null, macro, macroLean }),
    // Owner 2026-12-20 ("Semua ikut"): the council's calendar reads every impact; the High leans ride along as `high`.
    calendar: calendar_all ? calendarContextOf(calendar_all, { high: calendar }) : calendarContextOf(calendar),
    regime: { m15: regimeOf(inputs.m15Snapshot ?? null), h1: regimeOf(inputs.h1Snapshot ?? null, typeof regime === "string" ? regime : null) },
    macro_drivers: macroDriversOf(inputs.news?.context ?? null, correlations, now),
    session: sessionAt(now)
  };
}

/**
 * Pure: the Calendar Agent's view for the council (owner 2026-11-10): the releases still inside their
 * horizon with actual, forecast, surprise and the rule's effect on gold, the learned horizon, and the
 * next events with their scenario. Null without a calendar.
 * Owner 2026-12-20 ("Semua ikut", "Bobot impact"): read from the every-impact outlook, the leans weigh each event by its
 * impact (High 1, Medium 0.5, Low 0.25; src/calendar-agent.mjs calendarOutlook), each event names its impact, `impacts`
 * lists the impacts read, and `high` keeps the High-only leans (the dataset's calendar_consensus_lean stays on them).
 * The event gate, the session lean and the agents keep the High events (loaded.calendar).
 */
export function calendarContextOf(outlook, { high = null } = {}) {
  if (!outlook) return null;
  const pick = (p) => ({ title: p.title, time: p.time, ...(outlook.impacts ? { impact: p.impact ?? null } : {}), status: p.status, horizon_hours_before: p.horizon?.hours_before ?? null, horizon_hours_after: p.horizon?.hours_after ?? null, horizon_learned: p.horizon?.learned === true, ...(p.pre_release ? { pre_release: p.pre_release } : {}), ...(p.release ? { release: p.release } : {}), ...(p.history ? { history: p.history } : {}), scenario: p.text });
  return {
    summary: outlook.summary, consensus_lean: outlook.consensus_lean ?? 0, surprise_lean: outlook.surprise_lean ?? 0,
    ...(outlook.impacts ? { impacts: outlook.impacts, high: high ? { consensus_lean: high.consensus_lean ?? 0, surprise_lean: high.surprise_lean ?? 0 } : null } : {}),
    released: (outlook.events || []).filter((p) => p.status === "released").map(pick),
    next: (outlook.events || []).filter((p) => p.status === "upcoming" || p.status === "imminent").slice(0, 3).map(pick)
  };
}

/**
 * Pure: the CALENDAR witness (owner 2026-11-12: "horizon news release mempengaruhi bobot"), from the
 * Calendar Agent's outlook. It leans only inside a release's horizon:
 *   - after a release, inside its (learned) horizon: the surprise's pull on gold (the rule's direction
 *     scaled by the surprise), times the strength of the kind's measured reaction (consensusStrength of
 *     its post-release hit rate; whole while unmeasured);
 *   - otherwise before a release, inside its (learned) pre-release horizon: the consensus lean, already
 *     scaled by the measured pre-release drift (src/calendar-agent.mjs).
 * Outside every horizon it has no lean (context; it drops out of the quorum).
 */
export function calendarWitness(outlook) {
  const events = outlook?.events || [];
  // A kind whose reaction gold has not followed reliably (strength 0) does not lean, like a held-back consensus.
  const parts = events.filter((p) => p.status === "released" && p.release?.gold_direction)
    .map((p) => ({ p, v: surprisePull(p.release) * surpriseStrength(p.history ? { horizon_hours: p.history.horizon_hours, hit_rate: p.history.hit_rate } : null) }))
    .filter((x) => x.v);
  if (parts.length) {
    const lean = r2(clamp1(parts.reduce((t, x) => t + x.v, 0) / parts.length));
    return { phase: "after", lean, summary: parts.map(({ p, v }) => `${p.title} released ${p.release.surprise_z != null ? `${p.release.surprise_z > 0 ? "+" : ""}${p.release.surprise_z} SD ` : ""}→ ${r2(v)} until ${String(p.horizon?.to ?? "").slice(11, 16)} UTC`).join("; ") };
  }
  const before = events.filter((p) => p.status === "imminent" && p.consensus_lean);
  if (before.length) {
    const lean = r2(clamp1(before.reduce((t, p) => t + p.consensus_lean, 0) / before.length));
    return { phase: "before", lean, summary: before.map((p) => `${p.title} at ${String(p.time).slice(11, 16)} UTC: consensus ${r2(p.consensus_lean)}${p.pre_release?.contrarian ? ` (contrarian: against ${Math.round(p.pre_release.against_rate * 100)}% over ${p.pre_release.contrarian_hours}h)` : p.pre_release?.horizon_hours > 0 ? ` (drift ${Math.round(p.pre_release.hit_rate * 100)}% over ${p.pre_release.horizon_hours}h)` : ""}`).join("; ") };
  }
  const imminent = events.filter((p) => p.status === "imminent");
  return { phase: imminent.length ? "before" : null, lean: null, summary: imminent.length ? `${imminent.map((p) => p.title).join(", ")} ahead, no consensus held` : "no release inside its horizon" };
}

/** Pure: the cautions the market context gives a side (never a block; the council weighs them). */
export function contextCautions(dir, market = null) {
  const out = [];
  const session = market?.session, h1 = market?.regime?.h1, m15 = market?.regime?.m15, macro = market?.macro_drivers;
  if (session?.market_open && session.liquidity === "thin") out.push("between the trading sessions: thin liquidity");
  if (session?.market_open && session.next_change?.to === "closed" && session.next_change.minutes <= 120) out.push(`the market closes for the weekend in ${session.next_change.minutes} minutes`);
  const z = h1?.stretch_z;
  if (isNum(z) && Math.abs(z) >= 2.5 && Math.sign(z) === dir) out.push(`price is stretched ${Math.abs(z)} standard deviations ${dir > 0 ? "above" : "below"} its 1-hour mean, in the trade's direction`);
  if (m15?.chaos && !h1?.chaos) out.push("the 15-minute regime reads chaotic");
  const dx = macro?.change_24h_percent?.dollar;
  if (isNum(dx) && Math.abs(dx) >= 0.3 && Math.sign(dx) === dir) out.push(`the dollar ${dx > 0 ? "rose" : "fell"} ${Math.abs(dx)}% in 24 hours, against a ${dir > 0 ? "long" : "short"} in gold`);
  // A release inside its horizon whose surprise points against the trade (owner 2026-11-10).
  for (const p of market?.calendar?.released || []) {
    const r = p.release;
    if (r && r.gold_direction && r.gold_direction === -dir && Math.abs(r.surprise_z ?? 0) >= 0.5) out.push(`${p.title} surprised ${r.surprise_z > 0 ? "+" : ""}${r.surprise_z} standard deviations, which by its rule ${r.gold_direction > 0 ? "lifts" : "weighs on"} gold, against a ${dir > 0 ? "long" : "short"}, inside its ${p.horizon_hours_after}-hour horizon`);
  }
  return out;
}

// ---------------------------------------------------------------- independent extended witnesses
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const closesOf = (bars) => (bars || []).filter((b) => isNum(b?.close));

/**
 * Pure: KEY_LEVELS from price against the Key Level Agent's zones only. Near support leans bullish
 * (a bounce), near resistance bearish, scaled to at most 0.6: 0.6 x (distance to resistance - distance
 * to support) / (sum). A zone at price counts as the side price holds (above its centre: support).
 */
export function keyLevelsLean({ price = null, zones = [], atrH1 = null, exclude = null } = {}) {
  if (!isNum(price)) return null;
  const zs = (zones || []).filter((z) => isNum(z?.low) && isNum(z?.high));
  const all = zs.some((z) => z.candidate) ? zs.filter((z) => z.candidate) : zs;
  // SW2 addendum 5 (src/technical-exclusions.mjs): a zone a speaking agent trades votes there; the lean reads the others.
  const byOf = (z) => exclude?.get?.(zoneId(z)) ?? null;
  const major = all.filter((z) => !byOf(z));
  const roleOf = (z) => (z.role === "support" || (z.role === "at price" && price >= (z.price ?? (z.low + z.high) / 2)) ? "support" : "resistance");
  const out = all.filter(byOf).map((z) => ({ view: "zones", id: zoneId(z), role: roleOf(z), excluded_by: byOf(z) }));
  const sup = major.filter((z) => roleOf(z) === "support");
  const res = major.filter((z) => roleOf(z) === "resistance");
  const nearest = (list, d) => list.slice().sort((a, b) => d(a) - d(b))[0];
  const dS = (z) => Math.max(0, price - z.high), dR = (z) => Math.max(0, z.low - price);
  const dSup = sup.length ? Math.min(...sup.map(dS)) : null;
  const dRes = res.length ? Math.min(...res.map(dR)) : null;
  const refs = [...out, ...(sup.length ? [{ view: "zones", id: zoneId(nearest(sup, dS)), role: "support" }] : []), ...(res.length ? [{ view: "zones", id: zoneId(nearest(res, dR)), role: "resistance" }] : [])];
  if (dSup == null && dRes == null) return out.length ? { lean: null, voted_elsewhere: out[0].excluded_by, refs, summary: "The key zone near price votes via Strategy agents." } : null;
  const unit = isNum(atrH1) && atrH1 > 0 ? atrH1 : null;
  const fmt = (d) => (unit ? `${r2(d / unit)} ATR` : r2(d));
  let lean;
  // Production 2026-11-10 15:00: price sat in a zone 0.09 ATR under resistance and the plain ratio gave
  // +0.6. Squeezed between two zones there is no edge: the gap counts in at least one 1H ATR.
  if (dSup != null && dRes != null) { const span = Math.max(dRes + dSup, unit ?? 0); lean = span > 0 ? 0.6 * (dRes - dSup) / span : 0; }
  else if (dSup != null) lean = unit && dSup <= unit ? 0.3 : 0;
  else lean = unit && dRes <= unit ? -0.3 : 0;
  const parts = [dSup != null ? `${fmt(dSup)} above support` : null, dRes != null ? `${fmt(dRes)} below resistance` : null].filter(Boolean);
  return { lean: r2(lean), summary: `price is ${parts.join(" and ")}`, refs };
}

/**
 * Pure: REGIME from the 1H bars and sensors only: the direction of the last 20 closed 1H bars times
 * their efficiency (net move / path), full in a persistent market (Hurst at least 0.55), 0.6 in between,
 * 0.3 when mean-reverting (Hurst under 0.45); 0 in chaos.
 */
export function regimeLean({ h1Bars = [], regime = null, n = 20 } = {}) {
  const c = closesOf(h1Bars).slice(-(n + 1)).map((b) => b.close);
  if (c.length < 6) return null;
  const net = c.at(-1) - c[0];
  let path = 0;
  for (let i = 1; i < c.length; i++) path += Math.abs(c[i] - c[i - 1]);
  const er = path > 0 ? Math.abs(net) / path : 0;
  const hurst = regime?.sensors?.trend;
  const k = isNum(hurst) ? (hurst >= 0.55 ? 1 : hurst < 0.45 ? 0.3 : 0.6) : 0.6;
  const lean = regime?.chaos ? 0 : clamp1(Math.sign(net) * er * k);
  return { lean: r2(lean), summary: `${regime?.chaos ? "chaotic; " : ""}1H efficiency ${r2(er)} over ${c.length - 1} bars, ${net >= 0 ? "up" : "down"}${isNum(hurst) ? `, Hurst ${r2(hurst)}` : ""}` };
}

/**
 * Pure: TREND_TF from the closed bars only: on D1, 4H and 1H, (close - 20-bar mean) / (2 x 14-bar ATR),
 * each within [-1, 1], weighted 0.4, 0.35 and 0.25 (a missing timeframe drops out).
 */
export function trendTfLean({ d1Bars = [], h4Bars = [], h1Bars = [] } = {}) {
  const one = (bars) => {
    const c = closesOf(bars);
    if (c.length < 20) return null;
    const mean = c.slice(-20).reduce((t, b) => t + b.close, 0) / 20;
    const a = atr(c.slice(-30));
    return isNum(a) && a > 0 ? clamp1((c.at(-1).close - mean) / (2 * a)) : null;
  };
  const parts = [["D1", one(d1Bars), 0.4], ["4H", one(h4Bars), 0.35], ["1H", one(h1Bars), 0.25]].filter((p) => isNum(p[1]));
  if (!parts.length) return null;
  const w = parts.reduce((t, p) => t + p[2], 0);
  return { lean: r2(parts.reduce((t, p) => t + p[1] * p[2], 0) / w), summary: parts.map(([k, v]) => `${k} ${v >= 0 ? "+" : ""}${r2(v)}`).join(", ") };
}

/**
 * The macro drivers read 4-hour series (TVC:DXY and TVC:US10Y): a value counts while its last bar closed
 * within two bars (8 hours), the rule of the rooms (2 x the period). Owner 2026-11-12: "kerjakan perbaikan
 * cek kesegaran macro drivers". On 2026-11-11 the TradingView quota ran out at 13:05 UTC and the dollar's
 * 24-hour change of the last News Daily kept counting for hours. A value whose age is unknown counts as
 * stale: it cannot be vouched for.
 */
//
// TV-exit #13: while the 10-year row is daily (FRED DGS10 and the Treasury's par curve, correlations' `timeframe` "1D"),
// its 1-day change is the change between the last two business-day prints, and it counts by its own rule (us10yFresh:
// the latest business day whose print is due at 23:00Z, with 4 hours' grace for a late posting), not this 8-hour one.
export const MACRO_DRIVERS_MAX_AGE_MS = 8 * 3_600_000;
export function macroInputFresh(iso, now = Date.now()) {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) && t <= now + 60_000 && now - t <= MACRO_DRIVERS_MAX_AGE_MS;
}

/**
 * Pure: MACRO_DRIVERS from the dollar and yields only (not the macro room, which is its own witness):
 * -0.6 x (DXY 24h % / 0.5) - 0.4 x (US 10-year 1-day change in bp / 10), within [-1, 1]. Each input
 * counts only while fresh (`macroInputFresh`); a stale one drops out and the other carries the lean; with
 * both stale the witness is stale and does not count.
 */
export function macroDriversLean({ newsContext = null, correlations = null, now = Date.now() } = {}) {
  const dollar = newsContext?.dollar;
  const dxyRaw = isNum(dollar?.change_24h_percent) ? dollar.change_24h_percent : null;
  const us10 = (correlations?.assets || []).find((a) => a.id === "us10y" && a.available);
  const bpRaw = isNum(us10?.change?.["1d"]) ? us10.change["1d"] : null;
  const dxy = dxyRaw != null && macroInputFresh(dollar?.as_of, now) ? dxyRaw : null;
  const daily = us10?.timeframe === "1D";
  const bp = bpRaw != null && (daily ? us10yFresh(us10?.date, now) : macroInputFresh(us10?.last_close_time, now)) ? bpRaw : null;
  const us10Stale = daily ? `US 10-year last print ${us10?.date ?? "of unknown date"}` : `US 10-year last bar ${us10?.last_close_time ?? "of unknown age"}`;
  // Thin-bar guard: News Daily refuses the dollar's 24h change across a missing bucket or a partial bar (`stale`).
  const dxyRefused = dxyRaw == null && (dollar?.stale === "gap" || dollar?.stale === "partial") ? `DXY 24h change refused (${dollar.stale})` : null;
  if (dxyRaw == null && bpRaw == null) return dxyRefused ? { lean: null, stale: true, summary: `stale: ${dxyRefused}` } : null;
  const staleText = [dxyRaw != null && dxy == null ? `DXY last bar ${dollar?.as_of ?? "of unknown age"}` : dxyRefused, bpRaw != null && bp == null ? us10Stale : null].filter(Boolean);
  if (dxy == null && bp == null) return { lean: null, stale: true, summary: `stale: ${staleText.join(", ")}` };
  const parts = [dxy != null ? [-dxy / 0.5, 0.6] : null, bp != null ? [-bp / 10, 0.4] : null].filter(Boolean);
  const w = parts.reduce((t, p) => t + p[1], 0);
  const asOf = [dxy != null ? dollar.as_of : null, bp != null ? us10.last_close_time : null].filter(Boolean).sort()[0] ?? null;
  const summary = [dxy != null ? `DXY ${dxy > 0 ? "+" : ""}${r2(dxy)}% in 24h` : null, bp != null ? `US 10-year ${bp > 0 ? "+" : ""}${r2(bp)} bp in a day` : null].filter(Boolean).join(", ");
  return { lean: r2(clamp1(parts.reduce((t, p) => t + clamp1(p[0]) * p[1], 0) / w)), stale: false, as_of: asOf, summary: staleText.length ? `${summary} (left out, stale: ${staleText.join(", ")})` : summary };
}

/** Pure: the four independent extended witnesses from the loaded inputs. */
export function independentWitnesses(loaded = {}, { now = Date.now(), exclusions = null } = {}) {
  const { inputs = {}, strategy = null, correlations = null } = loaded || {};
  const h1Regime = regimeOf(inputs.h1Snapshot ?? null);
  const price = isNum(strategy?.price) ? strategy.price : closesOf(inputs.m15Bars).at(-1)?.close ?? closesOf(inputs.h1Bars).at(-1)?.close ?? null;
  const atrH1 = isNum(strategy?.atr_h1) ? strategy.atr_h1 : atr(closesOf(inputs.h1Bars));
  return {
    key_levels: keyLevelsLean({ price, zones: strategy?.key_levels?.zones ?? [], atrH1, exclude: exclusions?.zones ?? null }),
    regime: regimeLean({ h1Bars: inputs.h1Bars ?? [], regime: h1Regime }),
    trend_tf: trendTfLean({ d1Bars: inputs.d1Bars ?? [], h4Bars: inputs.h4Bars ?? [], h1Bars: inputs.h1Bars ?? [] }),
    macro_drivers: macroDriversLean({ newsContext: inputs.news?.context ?? null, correlations, now })
  };
}

// ---------------------------------------------------------------- guardrails

/**
 * Pure: the guardrails for one side (dir +1 long, -1 short) and the plan the side would trade.
 * `inputs` are the strategy engine's inputs (snapshots, news, calendar, confirmations).
 */
export function guardrailsFor(dir, { cards, quorum, strategy, inputs = {}, macro = null, now = Date.now(), env = null, roomCorridors = null }) {
  // Adaptive thresholds per trading mode (Cloudflare Workers: env is threaded in; no process.env).
  const { mode: MODE, quorum_min: QUORUM_MIN, min_rrr: MIN_RRR, lean: LEAN } = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS);

  const side = stanceOf(dir);
  const card = (k) => (cards || []).find((c) => c.key === k);
  const checks = [];
  const add = (id, pass, detail) => checks.push({ id, pass: Boolean(pass), detail });
  // The session (owner 2026-11-09): no entry while the market is closed.
  const session = inputs.market?.session ?? sessionAt(now);
  add("market_open", session.market_open, `${session.day} ${session.date} ${session.time_utc} UTC: the market is ${session.market_open ? "open" : "closed"}`);
  const fresh = ["M15", "H1"].filter((k) => !(card(k)?.available && !card(k)?.stale));
  add("fresh", !fresh.length, fresh.length ? `the ${fresh.map((k) => card(k)?.label ?? k).join(" and ")} room ${fresh.length > 1 ? "are" : "is"} missing or stale` : "the 15m and 1H rooms are current");
  const share = dir > 0 ? quorum.long_share : quorum.short_share;
  const opposing = dir > 0 ? quorum.short_share : quorum.long_share;
  const scoreDir = dir * (quorum.score ?? 0);
  const quorumPass = share > QUORUM_MIN || (scoreDir >= LEAN && share > opposing);
  const quorumDetail = share > QUORUM_MIN
    ? `${Math.round((share || 0) * 100)}% of the witnesses' weight leans ${dir > 0 ? "bullish" : "bearish"} (more than ${Math.round(QUORUM_MIN * 100)}% needed)`
    : quorumPass
      ? `${Math.round((share || 0) * 100)}% of the witnesses' weight leans ${dir > 0 ? "bullish" : "bearish"} (meets directional lean threshold)`
      : `${Math.round((share || 0) * 100)}% of the witnesses' weight leans ${dir > 0 ? "bullish" : "bearish"} (more than ${Math.round(QUORUM_MIN * 100)}% needed)`;
  add("quorum", quorumPass, quorumDetail);
  // The entry trigger (owner 2026-11-11): recorded with the side, never a gate of the decision.
  let trigger = { fired: false, source: null, note: "no confirmation" };
  try { trigger = triggerOf(dir, { confirmations: inputs.confirmations ?? null, m15Snapshot: inputs.m15Snapshot ?? null }); } catch { /* none */ }
  const roomConfirmed = ["M15", "H1"].filter((k) => card(k)?.decision === side);
  const entryTrigger = { fired: trigger.fired === true, source: trigger.fired ? (trigger.source ?? null) : null, note: trigger.note ?? null, rooms_agree: roomConfirmed };
  let risk = { vetoes: [], cautions: [], supports: [] };
  // SW2: the swing sentiment check reads the Macro card's lean (one macro number everywhere) when the card was built.
  // SW2 (orchestrator 2026-12-06, the conservative option): the swing composite-sentiment veto keeps its old input, the news
  // and Macro room composite (riskChecks computes it from news and macro when no composite is passed), so the risk guard does
  // not change silently; the Macro card's lean feeds the market context only. SW2d decides the veto's dollar/yields input.
  try { risk = riskChecks(dir, { h1Snapshot: inputs.h1Snapshot ?? null, m15Snapshot: inputs.m15Snapshot ?? null, news: inputs.news ?? null, macro: macro ?? inputs.macro ?? null, calendar: inputs.calendar ?? null, mode: env?.TRADING_MODE ?? null, env, now }); } catch { /* none */ }
  add("no_veto", !risk.vetoes.length, risk.vetoes.length ? risk.vetoes.join("; ") : "no veto");
  const nearest = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS).target === "nearest";
  // Z2b (src/zone-types.mjs zoneAim): the side's plan is the execution copy aimed by zone type (its stop past a decisive
  // opposing-type zone, its TP2 at the next decisive opposing key zone, zoneAhead last), before the checks read it. The
  // quorum and the agents' consensus are already made (assess); a copy that fails the reward gate keeps the base.
  const aim = zoneAimMode(env, inputs.modes ?? null);
  const basePlan = planForDirection(strategy, dir, { scalp: nearest, slBuffer: slBufferArgs(env, { strategy, inputs }) });
  // KEY_LEVEL_SET smc_ict (the strategy's set in force): TP1 is D2's, so the zone aim never applies TP1-KZ. algo_labs
  // likewise: TP1 is the Algo Labs pick (planForDirection), so the zone aim's TP1-KZ rule (tp_typed) does not move it.
  const plan = aim ? zoneAimHeld(basePlan, ...zoneAimArgs(strategy, dir, aim, tp1KeyZoneMode(env) === "on" && !klsInForce(strategy?.key_level_set?.mode) && strategy?.key_level_set?.mode !== "algo_labs", DEFAULT_AGENT), (p) => agentPlanPasses(p, { target_rule: nearest ? "nearest" : "rrr", min_rrr: MIN_RRR })) : basePlan;
  add("levels", Boolean(plan), plan ? `entry ${plan.entry_note}, stop ${plan.stop_note}` : "no key-level plan (price, 1H range or zones missing)");
  if (nearest) {
    // Scalp: the target is the nearest key level ahead (the plan's first target), whatever it pays.
    const atLevel = Boolean(plan) && isNum(plan.tp1) && plan.tp1_note !== TP1_PROJECTION;
    add("reward", atLevel, !plan ? "no plan" : atLevel ? `the target is the nearest key level, ${plan.tp1_note} (${plan.rrr?.tp1 ?? 0}R; scalp: no reward-to-risk minimum)` : "no key level ahead for the scalp target");
  } else {
    const best = plan ? Math.max(plan.rrr?.tp1 ?? 0, plan.rrr?.tp2 ?? 0) : 0;
    add("reward", Boolean(plan) && best >= MIN_RRR, plan ? `${best}R to the best target (at least ${MIN_RRR}R needed)` : "no plan");
  }
  // Z2 (owner 2026-11-23, "Langsung prioritaskan"; docs/RFC_DEMAND_SUPPLY_ZONES.md §5): no trade into a decisive opposing
  // demand or supply zone inside ZONE_NEED, against the trend ('trend'), or at all ('all', owner-set only). It reads the
  // plan's recorded opposing_ahead (Z0's zoneAhead on the final plan); a with-trend plan is noted in the detail only, never
  // a caution. ZONE_PRIORITY "off", ZONE_AHEAD_MODE "record" or "off", or untyped zones: no check.
  const zoneMode = zoneAheadMode(env, inputs.modes ?? null);
  if (zoneAheadChecks(zoneMode)) { const z = zoneAheadCheck(plan, zoneMode, dir); add("zone_ahead", z.pass, z.detail); }
  // PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE "on" only; src/smc-zone-ahead.mjs): no plan right in front of a strong opposing SMC
  // order block (a Demand OB under a short, a Supply OB over a long) inside the room it needs; no trend exemption, and
  // never held by the zone-priority breaker. "record" and "off": no check (record writes decision.smc_zone_ahead only).
  if (smcZoneAheadMode(env) === "on") { const z = smcZoneAheadCheck(smcVerdictOf(strategy, plan, dir), dir); add("smc_zone_ahead", z.pass, z.detail); }
  // Squeezed between key zones (owner 2026-11-13: "no trade"): the same check on both sides, because it
  // is about the place, not the direction. SQUEEZE_GUARD "off" leaves the check out.
  let roomWaived = null;
  if (squeezeGuardEnabled(env)) {
    // The room in 1H ranges: the trading mode's learned value (src/room-tuning.mjs, owner 2026-11-19), inside 0.5 to 1.5.
    const roomAtr = roomAtrOf(env?.ROOM_CORRIDOR_ATR);
    const ranges = roomAtr === 1 ? "one 1H average range" : `${roomAtr} times the 1H average range`;
    let sq = null;
    try { sq = squeezeOf(strategy, { corridorAtr: roomAtr, ...(trendExempt(strategy, dir) ? { dir } : {}) }); } catch { sq = null; }
    const zone = (z) => (z.low === z.high ? z.low.toFixed(2) : `${z.low.toFixed(2)}–${z.high.toFixed(2)}`);
    const roomDetail = !sq ? "no price or 1H range to measure the room with"
      : sq.corridor == null ? `no key zone ${sq.below ? "above" : sq.above ? "below" : "above or below"} price within reach: there is room to move`
      : sq.squeezed ? `price is squeezed: the key zones below (${zone(sq.below)}) and above (${zone(sq.above)}) are ${sq.corridor.toFixed(2)} apart, less than ${ranges} (${sq.needed.toFixed(2)})`
      : `the key zones below and above price are ${sq.corridor.toFixed(2)} apart (${sq.corridor_atr} times the 1H average range; at least ${roomAtr} needed)`;
    // RM1b (src/room-waive.mjs, ROOM_BREAKOUT_WAIVE; owner 2026-11-25: "Turn variant (d) on now"): a squeeze that is the
    // side's only failing check passes when the 15m close broke out of a corridor of the last hour, with the trend. Only
    // while the waiver is in force and the earlier corridors were read (runDecisionEngine); else the check as before.
    const waiver = sq?.squeezed && roomCorridors && roomBreakoutWaiveOf(env) === "on" ? roomWaiverFor(dir, { checks, price: strategy?.price ?? null, cards, corridors: roomCorridors }) : null;
    if (waiver) roomWaived = waiver.tag;
    add("room", !sq?.squeezed || Boolean(waiver), waiver ? `${roomDetail}; ${waiver.words}` : roomDetail);
    // B18 (Track B PR 18): lens B's own block, only with management candidates (key_levels.management: rule 3's gates).
    // It fails only when lens B makes the squeeze (squeezed with the candidates beside the zones, not without), so it
    // never repeats "room", the RM1b waiver never lifts it, and it can only add a WAIT. The detail is in ATR only.
    const mgmt = Array.isArray(strategy?.key_levels?.management) ? strategy.key_levels.management : null;
    if (mgmt?.length) {
      let sqB = null;
      try { sqB = squeezeOf({ ...strategy, key_levels: { ...strategy.key_levels, zones: [...(strategy.key_levels.zones || []), ...mgmt.map((z) => ({ ...z, candidate: true }))] } }, { corridorAtr: roomAtr }); } catch { sqB = null; }
      const lensSqueeze = Boolean(sqB?.squeezed) && !sq?.squeezed;
      add("room_liquidity", !lensSqueeze, lensSqueeze ? `lens B's liquidity squeezes price: with its candidates the key zones are ${sqB.corridor_atr} times the 1H average range apart (at least ${roomAtr} needed)` : "lens B's liquidity adds no squeeze");
    }
  }
  // PR-RFC2b: a projected harmonic PRZ near price against the side, only while HARMONIC_PRZ_LEVEL_MODE is "on" (the
  // strategy's harmonic_prz.applied); "record" adds none, so the cautions are as "off" gives them.
  const cautions = [...risk.cautions, ...contextCautions(dir, inputs.market ?? null), ...harmonicPrzCautions(dir, strategy?.harmonic_prz ?? null)];
  return { side, allowed: checks.every((c) => c.pass), checks, plan, vetoes: risk.vetoes, cautions, supports: risk.supports ?? [], min_rrr: MIN_RRR, target_rule: nearest ? "nearest" : "rrr", entry_trigger: entryTrigger,
    // PR-G2.6: the vetoes the owner left off that would have fired on this side (absent when none), for the record.
    ...(Array.isArray(risk.waived) && risk.waived.length ? { waived_vetoes: risk.waived.map((w) => w.id) } : {}),
    // Z2: the zone_ahead mode the side was checked in, for the plan filter (zonePlanPasses) and the council; absent when off.
    ...(zoneMode !== "off" ? { zone_ahead: zoneMode } : {}),
    // Z2b: the zone rules in force ({ tp, stop, factor }), for the agents' copies and pickStrategy's factor; absent when inert.
    ...(aim ? { zone_aim: aim } : {}),
    // RM1b: the waiver of this side's room check ({ corridor, broke_at, trend }), only when room alone held it back.
    ...(roomWaived ? { room_waived: roomWaived } : {}) };
}

/**
 * Pure (Z2b): zoneAim's recorded set and context for an agent's plan on a side: the strategy's recorded set (aroundSet,
 * as decision.key_levels keeps it), its 1H ATR and trend, every zone for the stop's search, TP1-KZ's switch, and the
 * agent's geometry (key-level targets: tp_typed; the tradeLevels stop of the default agent: stop_skip).
 */
/** Pure: how many key zones (the candidates) and SMC OBs the strategy marks worn (WORN_ZONE_OBSTACLE_MODE record and on). */
function wornCounts(strategy) {
  const zones = (strategy?.key_levels?.zones || []).filter((z) => z?.candidate === true);
  const ob = Array.isArray(strategy?.worn_zone_obstacle?.ob_worn) ? strategy.worn_zone_obstacle.ob_worn : [];
  return { zones: zones.filter(isWornZone).length, of_zones: zones.length, obs: ob.filter((x) => x === true).length, of_obs: ob.length };
}

function zoneAimArgs(strategy, dir, aim, keyZone, id) {
  const zones = strategy?.key_levels?.zones;
  const skip = zoneSkip(strategy, dir);
  return [aroundSet(zones, strategy?.price), { dir, atrH1: strategy?.atr_h1, trend: strategy?.trend ?? null, aim, keyZone, typedTargets: keyLevelTargets(id), stopFromZones: id === DEFAULT_AGENT, levels: zoneLevels(zones), ...(skip ? { skip } : {}) }];
}

/**
 * Pure (Z2b): a side's agent plans ({ id: { status, plan } }) as execution copies aimed by zone type (zoneAimHeld with
 * `passes`, the consensus' own reward gate), or the plans themselves while Z2b is inert. Called where assess attaches
 * them, after agentsConsensus, the agents' confidence and the quorum have read the plans as they are.
 */
export function aimedAgentPlans(plans, dir, { strategy = null, aim = null, keyZone = false, passes = () => true } = {}) {
  if (!aim || !plans) return plans;
  return Object.fromEntries(Object.entries(plans).map(([id, a]) => [id, a?.plan ? { ...a, plan: zoneAimHeld(a.plan, ...zoneAimArgs(strategy, dir, aim, keyZone, id), passes) } : a]));
}

/**
 * EP1 (2026-12-02, record only): the plan's entry against the price when the decision was handed out. The plan is built
 * from the bar's close; the council can answer minutes later (the 14:00Z decision of 2026-12-02 was decided 708 s after
 * its close), and nothing re-checked the plan against price. DECIDE_PRICE_CHECK "record" (the default) keeps this on the
 * record; "off" leaves it out. It never changes the stance or the trade (a gate is a separate, owner-approved step).
 */
export const DECIDE_PRICE_CHECK_MODES = Object.freeze(["off", "record"]);
export const decidePriceCheckMode = (env) => (env?.DECIDE_PRICE_CHECK === "off" ? "off" : "record");
/** How old the 1m bar may be (its open before the decision) for its close to stand for the price at the decision. */
export const DECIDE_PRICE_MAX_AGE_MS = 5 * 60_000;
/** The spread the check adds to a feed price for a BUY's ask (as the ledger's OMEGA_SIM.spread). */
export const DECIDE_PRICE_SPREAD = 0.2;
/**
 * Pure: { price, bar_open_ms, latency_seconds, away_r, wrong_side } for a BUY or SELL trade and a feed price `latest`
 * ({ close, bar_open_ms }); null without a trade, a price, or with a price bar older than DECIDE_PRICE_MAX_AGE_MS.
 * away_r: how far price stood beyond the entry toward the target, in the plan's risk (negative: toward the stop).
 * wrong_side (ENTER_LIMIT only): a BUY limit at or above the ask, a SELL limit at or below the bid (the broker and the EA
 * refuse it, ea/mt5/CryptophysXAUUSD.mq5).
 */
export function decidePriceCheck(trade, latest, { decidedMs, barCloseMs = NaN, spread = DECIDE_PRICE_SPREAD } = {}) {
  if (!trade || !(trade.side === "BUY" || trade.side === "SELL") || !isNum(trade.entry) || !isNum(trade.stop)) return null;
  const price = Number(latest?.close), at = Number(latest?.bar_open_ms);
  if (!(price > 0) || !Number.isFinite(at) || !Number.isFinite(decidedMs) || decidedMs - at > DECIDE_PRICE_MAX_AGE_MS) return null;
  const dir = trade.side === "BUY" ? 1 : -1, risk = Math.abs(trade.entry - trade.stop);
  const limit = trade.action === "ENTER_LIMIT";
  const wrong = limit && (dir > 0 ? trade.entry >= price + spread : trade.entry <= price);
  return {
    price, bar_open_ms: at,
    latency_seconds: Number.isFinite(barCloseMs) ? Math.max(0, Math.round((decidedMs - barCloseMs) / 1000)) : null,
    away_r: risk > 0 ? Math.round((dir * (price - trade.entry) / risk) * 100) / 100 : null,
    wrong_side: wrong
  };
}

/**
 * EP4 (2026-12-02): the prices a decision's summary cites that are none of its trade's prices. The council writes the
 * summary before the strategy arm picks the plan traded (decide's selection), so the text can describe another plan:
 * the 14:30Z summary of 2026-12-02 read "a clear entry at 3645.22" (the close) while the trade was orb_breakout's limit
 * at 3626.79. Prices are numbers with two decimals of at least 100 (the gold scale); a number within 0.015 of a trade
 * price is the trade's. An empty list: the summary and the plan agree (or the summary cites none).
 */
export function summaryForeignPrices(summary, trade) {
  if (!trade || typeof summary !== "string") return [];
  const own = ["entry", "entry_low", "entry_high", "stop", "tp", "tp1", "tp2", "progressive_stop"].map((k) => trade[k]).filter(isNum);
  const cited = (summary.match(/(?<![\d.])\d{3,6}\.\d{1,2}(?![\d.])/g) || []).map(Number).filter((x) => x >= 100);
  return [...new Set(cited.filter((x) => !own.some((p) => Math.abs(p - x) < 0.015)))];
}

/**
 * Pure (EP4): the record's note when the summary cites prices outside the plan traded: those prices and the plan in
 * words (deterministic, from the trade). Null when they agree. The summary itself is never rewritten.
 */
export function summaryPlanNote(summary, trade) {
  const foreign = summaryForeignPrices(summary, trade);
  if (!foreign.length) return null;
  const f = (x) => (isNum(x) ? x.toFixed(2) : "n/a");
  const zone = isNum(trade.entry_low) && isNum(trade.entry_high) ? ` (zone ${f(trade.entry_low)}–${f(trade.entry_high)})` : "";
  const who = trade.strategy ?? trade.agent ?? null;
  const how = trade.action === "ENTER_MARKET" ? "market" : "limit";
  return {
    prices_not_in_plan: foreign,
    text: `The plan traded${who ? ` is the ${String(who).replace(/_/g, " ")} strategy's` : " is"}: a ${how} ${trade.side} at ${f(trade.entry)}${zone}, stop ${f(trade.stop)}, ${String(trade.target ?? "tp1").toUpperCase()} ${f(trade.tp)}. The summary above also cites ${foreign.map(f).join(", ")}, which ${foreign.length > 1 ? "are" : "is"} not in this plan.`
  };
}

/**
 * Pure: the trade a side takes with the council's choices, inside the guardrails: a market entry only
 * when price is at the level (else a limit at the planned pullback), and the chosen target only when
 * it pays at least MIN_RRR (else the other one). Null when no target pays enough.
 */
export function tradeFor(side, plan, { entryType = "limit", target = "tp1", minRrr = MIN_RRR } = {}) {
  if (!plan || !(side === "BUY" || side === "SELL")) return null;
  // The trading mode's reward threshold (audit 2026-11-11: scalp passed its 1.2R guardrail, then
  // tradeFor still asked 1.5R and turned the trade into WAIT).
  const pays = (t) => isNum(plan[t]) && (plan.rrr?.[t] ?? 0) >= minRrr;
  // Quick Win Priority: Default target is "tp1" at the nearest key level. If the chosen target doesn't pay 1.5R, alternate.
  const t = pays(target) ? target : pays(target === "tp1" ? "tp2" : "tp1") ? (target === "tp1" ? "tp2" : "tp1") : null;
  if (!t) return null;
  // FP1 (src/fresh-pattern.mjs): a fresh 15m pattern plan enters at market by design, whatever the council's entry type
  // or the fallback's "limit" (a resting limit would miss the breakout and distort FP1's revert sample).
  const market = (entryType !== "limit" || Boolean(plan.fresh_pattern)) && plan.at_level === true;
  return {
    side, action: market ? "ENTER_MARKET" : "ENTER_LIMIT", entry: plan.entry, stop: plan.stop, target: t, tp: plan[t],
    // EZ1: the plan's entry zone (feed scale), beside the entry, when it has one.
    ...(isNum(plan.entry_low) && isNum(plan.entry_high) ? { entry_low: plan.entry_low, entry_high: plan.entry_high } : {}),
    tp1: plan.tp1, tp2: plan.tp2, risk: plan.risk, rrr: plan.rrr?.[t] ?? null, rrr_all: plan.rrr ?? null,
    progressive_stop: plan.progressive_stop ?? null,
    entry_note: plan.entry_note, stop_note: plan.stop_note, tp_note: plan[`${t}_note`] ?? null, at_level: plan.at_level === true,
    // A market entry waits for the confirmation candle at execution; a limit at the key level waits for price.
    trigger_required: market,
    // The strategy agent whose plan this is, when it is not the default agent's.
    ...(plan.agent && plan.agent !== DEFAULT_AGENT ? { strategy: plan.agent, setup: plan.setup ?? null, ...(plan.pattern ? { pattern: plan.pattern } : {}) } : {}),
    // Track A PR 5: a pattern plan's chart and, once a plan carries it, the time its setup lapses (recorded only).
    ...(plan.agent && plan.agent !== DEFAULT_AGENT && plan.pattern && typeof plan.chart === "string" ? { chart: plan.chart } : {}),
    ...(isNum(plan.valid_until_ms) ? { valid_until_ms: plan.valid_until_ms } : {}),
    // Z0 (recorded only): the plan's zone type words and its nearest decisive opposing zone ahead, when it has them.
    ...(plan.zone_types ? { zone_types: plan.zone_types } : {}), ...(plan.opposing_ahead ? { opposing_ahead: plan.opposing_ahead } : {}),
    // Z2b (record only): the zone rules that moved a price of this copy, as distances from the entry.
    ...(plan.zone_rules ? { zone_rules: plan.zone_rules } : {})
  };
}

// ---------------------------------------------------------------- the council

export const COUNCIL_JSON_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  properties: {
    stance: { type: "string", enum: STANCES },
    bias: { type: "string", enum: BIASES },
    confidence: { type: "number" },
    entry_type: { type: "string", enum: ["market", "limit"] },
    target: { type: "string", enum: ["tp1", "tp2"] },
    // The strategy agent whose plan the trade takes (src/strategy-agents.mjs); optional: the default agent's otherwise.
    strategy: { type: "string", enum: [...AGENT_IDS] },
    summary: { type: "string" },
    reasons: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    weighed: { type: "array", items: { type: "string" } }
  },
  required: ["stance", "bias", "confidence", "entry_type", "target", "summary", "reasons", "risks", "weighed"]
});

// The council's own list of the keys it may name in `weighed`. B15: LIQUIDITY joins it (the council may say it weighed
// lens B's card); it is the council's list only, never src/witness-weighting.mjs's or src/witness-tuning.mjs's keys.
const WITNESS_KEYS = ["D1", "H4", "H1", "M15", "NEWS", "MACRO", "STRATEGY", "STRATEGY_AGENTS", "POSITIONING", "LIQUIDITY"];

/** Pure: a side's live agents with a plan the guardrails accept, the default first: [[id, { status, plan }]]. */
export function liveAgentPlans(g) {
  // The default agent is exempt from the reward guardrail (its plan is the guardrail's own), not from TP1-KZ's floor.
  const tp1Floor = (plan) => !isNum(g?.tp1_min_r) || (plan.rrr?.tp1 ?? 0) >= g.tp1_min_r;
  // Z2: a plan into an opposing demand or supply zone the side's zone_ahead rule refuses is left out (zonePlanPasses).
  const all = Object.entries(g?.plans || {}).filter(([id, a]) => a?.status === "live" && a.plan && (id === DEFAULT_AGENT ? tp1Floor(a.plan) : agentPlanPasses(a.plan, g)) && zonePlanPasses(a.plan, g));
  return all.sort(([a], [b]) => (a === DEFAULT_AGENT ? -1 : b === DEFAULT_AGENT ? 1 : 0));
}

/**
 * Pure: the reward guardrail on an agent's own plan: scalp needs a real level as the first target, the other modes MIN_RRR to the
 * best target; with TP1-KZ (`g.tp1_min_r`) the first target also pays at least that many R, in every mode.
 */
export function agentPlanPasses(plan, g) {
  if (!plan || !isNum(plan.entry) || !isNum(plan.stop) || !isNum(plan.tp1)) return false;
  if (isNum(g?.tp1_min_r) && !((plan.rrr?.tp1 ?? 0) >= g.tp1_min_r)) return false;
  if (g?.target_rule === "nearest") return plan.tp1_note !== TP1_PROJECTION;
  return Math.max(plan.rrr?.tp1 ?? 0, plan.rrr?.tp2 ?? 0) >= (isNum(g?.min_rrr) ? g.min_rrr : MIN_RRR);
}

/** Pure: the council's evidence (the witnesses, the quorum, both sides' guardrails and plans, the context). */
export function councilEvidence({ barClose, cards, quorum, guards, context = {}, agentRecords = null, condition = null, sessionRange = null, thresholds = null }) {
  // The quorum the guardrail applies (guardrailsFor: the mode's quorum_min, or the lean path), not the module's 0.5
  // (orchestrator 2026-12-02: scalp 0.45 and swing 0.6 were shown to the council as 0.5).
  const qt = thresholds && isNum(thresholds.quorum_min) && isNum(thresholds.lean) ? thresholds : modeThresholds(null);
  // Z2, only while ZONE_PRIORITY is on (a side carries its zone_ahead mode): each plan adds its zone words, the room to the
  // nearest decisive opposing zone ahead in 1H ranges and whether it is with the trend. Nothing goes to the cautions.
  const zoneOn = Boolean(guards?.long?.zone_ahead || guards?.short?.zone_ahead);
  const zoneWordsOf = (p) => (zoneOn ? { zone_types: p.zone_types ?? null, opposing_zone_ahead_atr: p.opposing_ahead?.room_atr ?? null, with_trend: p.opposing_ahead ? p.opposing_ahead.with_trend === true : null } : {});
  const plan = (g) => (g.plan ? { entry: g.plan.entry, entry_note: g.plan.entry_note, at_level: g.plan.at_level, stop: g.plan.stop, stop_note: g.plan.stop_note, tp1: g.plan.tp1, tp1_note: g.plan.tp1_note, tp2: g.plan.tp2, tp2_note: g.plan.tp2_note, progressive_stop: g.plan.progressive_stop ?? null, reward_to_risk: g.plan.rrr, ...zoneWordsOf(g.plan) } : null);
  // The strategies the council may choose from on a side: only when a live agent other than the default
  // sees its setup there (else the evidence is as before: one plan).
  const strategies = (g) => {
    const live = liveAgentPlans(g);
    // FP1: a fresh 15m pattern plan is offered even when it is the only live plan on the side.
    if (live.length < 2 && !live.some(([, a]) => a.plan?.fresh_pattern)) return null;
    const catalog = agentCatalog();
    // What each strategy earned on this system's own setups (the plan learner's replay, in R per setup),
    // overall and in the present market condition; null while it has no resolved setup.
    const record = (id) => {
      const r = (Array.isArray(agentRecords) ? agentRecords : []).find((x) => x?.agent === id);
      if (!r) return null;
      const here = (r.contexts || []).find((c) => c.context === condition) ?? null;
      return { setups: r.setups, mean_r_per_setup: r.mean_r, filled: r.fill_rate, reached_target: r.target_rate, in_this_market_condition: here ? { setups: here.setups, mean_r_per_setup: here.mean_r } : null };
    };
    // A pattern family's plan names its pattern: that pattern's own trades here, when it has any.
    const patternRecord = (id, pattern) => {
      const x = pattern ? ((Array.isArray(agentRecords) ? agentRecords : []).find((r) => r?.agent === id)?.patterns || []).find((q) => q.pattern === pattern) : null;
      return x ? { setups: x.setups, mean_r_per_setup: x.mean_r } : null;
    };
    return live.map(([id, a]) => ({ id, name: catalog.find((c) => c.id === id)?.label ?? id, made_for: catalog.find((c) => c.id === id)?.fits ?? null, setup: a.plan.setup ?? null, record: record(id), ...(a.plan.pattern ? { this_pattern_record: patternRecord(id, a.plan.pattern) } : {}), ...(a.plan.fresh_pattern ? { fresh_breakout: { chart: a.plan.fresh_pattern.chart, closed_bars_ago: a.plan.fresh_pattern.breakout_age_bars, measured_target_r: a.plan.fresh_pattern.target_r } } : {}), plan: plan({ plan: a.plan }) }));
  };
  const side = (g) => ({ allowed: g.allowed, checks: g.checks.map((c) => ({ check: c.id, pass: c.pass, detail: c.detail })), entry_trigger: g.entry_trigger ? { fired: g.entry_trigger.fired, note: g.entry_trigger.note } : null, plan: plan(g), ...(g.liquidity ? { liquidity: g.liquidity } : {}), ...(strategies(g) ? { strategies: strategies(g) } : {}), vetoes: g.vetoes, cautions: g.cautions, supports: g.supports ?? [] });
  return {
    bar_close: barClose,
    // A card that never counts (B15's LIQUIDITY: council only) says so; every other card counts while available and fresh.
    witnesses: cards.map((c) => ({ key: c.key, name: c.label, role: c.role, weight: c.weight, counts: c.counts === false ? false : c.available && !c.stale, lean: c.lean, own_decision: c.decision, state: c.state ?? undefined, confidence: c.confidence, summary: c.summary, ...(c.key === "MACRO" && c.parts ? { parts: { room: { lean: c.parts.room?.lean ?? null, counts: c.parts.room?.share > 0 }, dollar_and_yields: { lean: c.parts.drivers?.lean ?? null, counts: c.parts.drivers?.share > 0 } } } : {}) })),
    // Production 2026-11-09 13:15: the council read the weighted lean (0.42) as the quorum. The quorum
    // is the share of weight leaning one way; the lean is only its strength.
    quorum: { bullish_share: quorum.long_share, bearish_share: quorum.short_share, neutral_share: quorum.neutral_share, share_needed_above: qt.quorum_min, or_lean_at_least: qt.lean, weighted_lean: quorum.score, lean_bias: quorum.bias },
    long: side(guards.long), short: side(guards.short),
    // The Projection Agent's reading (chart patterns, the way each broke, its record on gold), given with
    // the strategies it helps to choose from.
    ...((strategies(guards.long) || strategies(guards.short)) && Array.isArray(guards.price_action) && guards.price_action.length ? { price_action: guards.price_action } : {}),
    // Track A PR 9: the open session's opening range (src/opening-range.mjs sessionRangeReading), inside a window only.
    ...(sessionRange ? { session_range: sessionRange } : {}),
    context
  };
}

/**
 * Track A PR 9: how the council reads session_range (src/opening-range.mjs sessionRangeReading). Words only; the
 * reading holds no price.
 */
export const SESSION_RANGE_PROMPT = "session_range is the opening range of the London or New York session open now (its first three 15m bars; width in 1H average ranges; status not_formed, range_event for a high-impact release inside it, or ok): where the last close sits, any 15m breakout (held, retesting the edge, or invalidated back through the middle) and the bars left in the window. It is context for orb_breakout; it never adds a side on its own.";

/**
 * The council's sentence on a strong quorum (owner 2026-12-17, "Draft prompt fix"). The same for both sides; it changes
 * no quorum, guardrail, threshold or model: a WAIT stays allowed for a reason the council names.
 */
export const STRONG_QUORUM_SHARE = 0.75;
export const STRONG_QUORUM_LEAN = 0.2;

/** Pure: the evidence's session block shows thin liquidity or no active session (context.market.session). */
export function thinOrNoSession(session) {
  if (!session || typeof session !== "object") return false;
  return session.liquidity === "thin" || (Array.isArray(session.active) && session.active.length === 0);
}

/**
 * Pure: the side a strong quorum names in the council's evidence ("BUY" or "SELL"), or null. Strong: that side's share
 * of the witnesses' weight is at least STRONG_QUORUM_SHARE, the weighted lean at least STRONG_QUORUM_LEAN toward it, and
 * the side's guardrails allow it, and the session block shows neither thin liquidity nor no active session. It reads the
 * evidence only; it decides nothing.
 */
export function strongQuorumSide(evidence) {
  const q = evidence?.quorum;
  const lean = Number(q?.weighted_lean);
  if (!q || !Number.isFinite(lean)) return null;
  // Owner 2026-12-17 (#1074 review): thin liquidity or no active session is a reason to wait. Named in the sentence, gemma
  // still returned the side on such bars (replay v2), so on them the sentence is not added and the council answers as before.
  if (thinOrNoSession(evidence?.context?.market?.session)) return null;
  if (Number(q.bullish_share) >= STRONG_QUORUM_SHARE && lean >= STRONG_QUORUM_LEAN && evidence?.long?.allowed === true) return "BUY";
  if (Number(q.bearish_share) >= STRONG_QUORUM_SHARE && lean <= -STRONG_QUORUM_LEAN && evidence?.short?.allowed === true) return "SELL";
  return null;
}

export const STRONG_QUORUM_PROMPT = "A strong quorum is a decision, not a reason to wait for more: when one side's share of the witnesses' weight (quorum.bullish_share or quorum.bearish_share) is at least 0.75, quorum.weighted_lean is at least 0.2 toward that side and that side's allowed is true, return that side as the stance unless you name in reasons a concrete reason to wait: evidence that conflicts with it (a higher-timeframe room or the Macro witness leaning the other way, a calendar surprise against it), a caution on that side (a high-impact release inside its horizon, a chaotic regime), thin liquidity or no active session (context.market.session) or news. A confirmation candle that has not fired yet is not such a reason: return the side with a 'limit' entry at the key level. This holds for BUY and SELL alike.";

/**
 * Owner 2026-12-20 ("Semua ikut", "Bobot impact"): the council's sentence for a calendar context read over every impact
 * (calendarContextOf with `impacts`). Added only then, like the other evidence-led sentences.
 */
export const CALENDAR_IMPACTS_PROMPT = "context.market.calendar reads the USD events of every impact listed in its impacts, and each event names its impact: its consensus_lean and surprise_lean weigh each event by impact (High 1, Medium 0.5, Low 0.25), and its high holds the same two leans over High-impact events only. A Medium or Low release weighs less than a High one; the event window (context.events) still reads High-impact events only.";

/** The learned notes' consumer id of the council (Aether items address it in `audience.agents`). */
export const COUNCIL_AGENT = "council";

/**
 * Pure: the council's messages. `learned` is the bundled learned notes' block for the council (Aether A9,
 * owner 2026-11-13: "strengthen autonomous learning & knowledge looping"), or null.
 */
export function councilMessages(evidence, { learned = null, antiBias = false } = {}) {
  const doctrineSnippet = (evidence?.context?.doctrine ? `\n\n${evidence.context.doctrine}` : "") + (learned ? `\n\n${learned}` : "");
  const system = [
    "You are the AI Decision Council of the XAUUSD system: the ONE decision for the trader, made at the close of each 15-minute bar.",
    "Witnesses each speak from their own data: the D1, 4H, 1H and 15m War Rooms (their agents' bias as a lean from -1 bearish to +1 bullish, and the room's own decision), the Macro witness (the one fundamental voice: the dollar and yields, the economic calendar over every impact and News Daily vote as its parts; the Macro War Room's conclusion is its narrative, shown, not counted) and the strategy engine (the multi-timeframe confluence, the key-level plan and the entry trigger). The strategy agents are one more witness, weighted like a timeframe room: the consensus of the agents that see their own setup on the chart now (its summary names who speaks for the buy side and who for the sell side; it does not count while no agent sees a setup). You are the only one who reads across them.",
    "Decide the stance: BUY, SELL or WAIT. A BUY is possible only when long.allowed is true, a SELL only when short.allowed is true; otherwise the guardrails turn it into WAIT, so choose WAIT yourself and say which check is missing. WAIT is always allowed.",
    `The quorum guardrail is already evaluated in long.checks and short.checks: it compares quorum.bullish_share or quorum.bearish_share (the share of the witnesses' weight leaning that way) with quorum.share_needed_above, or passes a side whose quorum.weighted_lean reaches quorum.or_lean_at_least toward it while its share is above the other side's. quorum.weighted_lean is the strength of the lean from -1 to +1, not the quorum; never compare it with quorum.share_needed_above.`,
    "context.market.calendar is the Calendar Agent: each release still inside its horizon with its actual against the forecast, the surprise in standard deviations, the rule's effect on gold (gold_direction +1 up, -1 down) and, when enough past releases are measured, the learned horizon and how often gold followed the rule. A large surprise inside its horizon outweighs a weak technical lean; a release gold has not followed reliably weighs less. Before a release (owner 2026-11-12), pre_release says how often gold drifted the consensus way in the hours before past releases of the kind and the consensus lean's strength from it (contrarian: gold drifted against it significantly, so the lean is the other way); horizon_hours_before is the learned window. The Macro witness's calendar part reads every USD release of the last and next 24 hours, every impact, always (the surprises decayed with age, the consensus before).",
    // Owner 2026-12-20 ("Semua ikut"): only when the calendar context reads every impact (it carries `impacts`).
    ...(evidence?.context?.market?.calendar?.impacts ? [CALENDAR_IMPACTS_PROMPT] : []),
    "context.market holds the right panel's cards: the market sentiment (the witnesses' weighted lean, the news and macro composite, the 24-hour headlines), the regime of the 15m and 1H charts (trending or mean-reverting, chaos, stretch), the macro drivers (gold, the dollar, oil and the USDT market cap over 24 hours, the gold-dollar link, cross-asset correlations) and the session (day, date, market open or closed, the active sessions and their liquidity, the next close or open). Weigh them: they confirm or weaken the witnesses and explain the cautions.",
    "Weigh the witnesses by their weight and by how well their reasoning holds up; the higher timeframes carry the trend, the 15m and 1H rooms carry the setup, the strategy engine carries location and trigger. Cautions (an event, conflicts, chaotic regime) lower your confidence.",
    "The confirmation candle (a verified 5m or a 15m Prophet confirmation, in long.entry_trigger and short.entry_trigger) is the entry trigger, not a condition of your stance: decide the side from the witnesses inside the guardrails. A market entry waits for that candle before it is executed; a limit entry at the key level waits only for price, so prefer 'limit' while entry_trigger has not fired.",
    // Owner 2026-12-17 ("Draft prompt fix"): on 12-16 the council answered WAIT on 29 strong quorums whose side was
    // allowed, most often "waiting for the confirmation candle", which the sentence above already says is not a condition.
    // Only when the evidence shows one (strongQuorumSide), like the other evidence-led sentences.
    ...(strongQuorumSide(evidence) ? [STRONG_QUORUM_PROMPT] : []),
    "Prioritize target 'tp1' (structural quick win at the nearest strong key level / liquidity pool) to avoid prolonged floating duration risk. Use 'limit' entry at the key level pullback rather than chasing market momentum. A target needs at least 1.5R.",
    // Owner 2026-11-17 (fix b): the council's confidence was 0 on most WAIT bars, once explained as "the confidence metric is missing".
    `confidence is your own judgement, 0 to 1, of how sure you are that the stance you return is the right one now (for WAIT: that waiting is right). It is not an input: no confidence value is given to you and none is missing, and no guardrail checks a confidence before you answer. Never answer 0 because something is missing; say what is missing in reasons instead. Below ${MIN_CONFIDENCE} a BUY or SELL becomes WAIT. bias is where the weight of the evidence leans (BULLISH, BEARISH or NEUTRAL), even when the stance is WAIT.`,
    "Never invent a price: the levels come only from the plans in the evidence. Never mention position size. Write summary, reasons and risks in plain sentences a trader would write: no field names, no words joined by underscores or dots, no key=value. The summary starts with the stance and the bias, for example \"Decision WAIT, bias bullish: ...\". Give one to four reasons and up to three risks. In weighed, list the witness keys you relied on most.",
    ...(evidence?.long?.strategies || evidence?.short?.strategies ? ["A side may list strategies: the strategy agents that see their own setup on the chart now, each with what it is made for (made_for), the setup it sees and its own plan. price_action, when present, is the Projection Agent's reading of the charts: the chart patterns it sees on the 15m, 1H and 4H charts, whether each has broken and which way (upward or downward), and how often that pattern reached its target on gold. Choose the strategy whose made_for matches that price action and what the witnesses describe (the regime, the structure, how price came to the level) and return its id in strategy; the trade then takes that agent's entry, stop and targets. Each strategy's record is what it earned on this system's own past setups, in R per setup, overall and in the present market condition: weigh it with the number of setups behind it, and treat a strategy without a record as untested. Without a clear match keep the first one. The side and the guardrails are decided as before; a strategy only changes where the trade enters, stops and targets."] : []),
    ...((evidence?.witnesses || []).some((w) => w.key === "POSITIONING") ? [POSITIONING_PROMPT] : []),
    ...((evidence?.witnesses || []).some((w) => w.key === "MIZAN") ? [MIZAN_PROMPT] : []),
    ...((evidence?.witnesses || []).some((w) => w.key === "LIQUIDITY") ? [LIQUIDITY_PROMPT] : []),
    ...(evidence?.long?.liquidity || evidence?.short?.liquidity ? ["A side may carry liquidity: the broker's own tick volume shows a reclaimed sweep on a volume spike in the last 15 minutes, sweep_with (the reversal is for that side) or sweep_against, with the lens weight to weigh it at. It confirms a pullback the strategy agents already plan; it never creates a plan or a side on its own."] : []),
    ...(zonePriorityIn(evidence) ? [ZONE_PRIORITY_PROMPT] : []),
    // Track A PR 9: only while a session window is open (the evidence carries session_range).
    ...(evidence?.session_range ? [SESSION_RANGE_PROMPT] : []),
    ...(evidence?.context?.model ? ["context.model is the platform's own model, trained on this system's past decisions and connected only after it beat the base rate on decisions it had not seen: long_target_first and short_target_first are its chances for each side against their base rates. Weigh it like a witness; it never overrides the guardrails or the levels."] : []),
    ...(antiBias || evidence?.context?.calibration_anchor ? ["Anti-bias discipline: treat confidence strictly as empirical win probability anchored toward recent realized win rates rather than narrative conviction, discount overlapping timeframe or indicator echoes that share the same underlying price impulse, and state at least one concrete premortem invalidation failure mode in risks before returning BUY or SELL."] : []),
    "Return only the JSON object."
  ].join(" ") + doctrineSnippet;
  return [
    { role: "system", content: system },
    { role: "user", content: `EVIDENCE:\n${JSON.stringify(councilEvidenceForPrompt(evidence))}` }
  ];
}

/**
 * Pure (owner 2026-12-13, "bangun opsi a"): the evidence as the council's user message carries it, without
 * context.doctrine. The doctrine is already in the system message, word for word (councilMessages appends it), so the
 * evidence no longer sends it a second time (about 1.5k tokens a call). Every other key, and the key order, as before.
 */
export function councilEvidenceForPrompt(evidence) {
  if (!evidence?.context || typeof evidence.context !== "object" || !("doctrine" in evidence.context)) return evidence;
  const { doctrine: _doctrine, ...context } = evidence.context;
  return { ...evidence, context };
}

/** The council prompt accounting's version (decision.council_prompt). */
export const COUNCIL_PROMPT_ACCOUNTING_VERSION = "council-prompt.v1";
const fnv1a32 = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
};
// Characters per token, measured with the o200k tokenizer on the council's own prompt (2026-12-13): prose about 4.5,
// the evidence JSON about 3.2. Estimates only; the model's own counts per call are in `attempts`.
const PROSE_CHARS_PER_TOKEN = 4.5, JSON_CHARS_PER_TOKEN = 3.2;
const estProse = (n) => Math.round(n / PROSE_CHARS_PER_TOKEN), estJson = (n) => Math.round(n / JSON_CHARS_PER_TOKEN);

/**
 * Pure (Step A, record only; owner 2026-12-13): the council prompt's size per block, for decision.council_prompt. Chars
 * and estimated tokens for the system message (its static instructions, the doctrine, the learned notes) and each
 * top-level evidence block, and a hash of the evidence message. Price-free (lengths and a hash only); nothing reads it
 * for a decision.
 */
export function councilPromptAccounting(evidence, messages, { learned = null } = {}) {
  const system = String(messages?.[0]?.content ?? ""), user = String(messages?.[1]?.content ?? "");
  const doctrine = evidence?.context?.doctrine ? String(evidence.context.doctrine) : "";
  const learnedText = learned ? String(learned) : "";
  const staticChars = Math.max(0, system.length - (doctrine ? doctrine.length + 2 : 0) - (learnedText ? learnedText.length + 2 : 0));
  const ev = councilEvidenceForPrompt(evidence) ?? {};
  const blocks = {};
  for (const [k, v] of Object.entries(ev)) {
    if (v === undefined) continue;
    const chars = JSON.stringify(v).length;
    blocks[k] = { chars, est_tokens: estJson(chars) };
  }
  return {
    version: COUNCIL_PROMPT_ACCOUNTING_VERSION,
    evidence_hash: fnv1a32(user),
    system: {
      chars: system.length, est_tokens: estProse(system.length),
      static: { chars: staticChars, est_tokens: estProse(staticChars) },
      doctrine: { chars: doctrine.length, est_tokens: estProse(doctrine.length) },
      learned: { chars: learnedText.length, est_tokens: estProse(learnedText.length) }
    },
    evidence: { chars: user.length, est_tokens: estJson(user.length), blocks },
    est_tokens: estProse(system.length) + estJson(user.length),
    attempts: []
  };
}

/**
 * Z2: the council's one sentence on the owner's demand and supply priority (owner 2026-11-23, "Langsung prioritaskan"),
 * only when the evidence carries it (ZONE_PRIORITY on: a zone_ahead check, or a plan's with_trend word).
 */
export const ZONE_PRIORITY_PROMPT = "Since 2026-11-23 the owner gives demand and supply zones priority: a plan's zone_types name the type of the zones at its entry, stop and targets, opposing_zone_ahead_atr is how far ahead, in 1H average ranges, the nearest strong or medium zone against the trade lies (null when there is none) and with_trend says whether the higher-timeframe trend is with the trade; the zone_ahead check, where it is listed, already holds back a plan that runs into such a zone inside the room it needs against the trend, so weigh a with-trend plan that meets one for its location and its targets, not as a missing check.";
const zonePriorityIn = (evidence) => ["long", "short"].some((k) => {
  const s = evidence?.[k];
  return (Array.isArray(s?.checks) && s.checks.some((c) => c?.check === "zone_ahead")) || (s?.plan && typeof s.plan === "object" && "with_trend" in s.plan);
});

/** Pure: the council answer's errors (empty when valid). Normalises the answer in place. */
export function validateCouncil(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return { valid: false, errors: ["not_an_object"] };
  const errors = [];
  o.stance = String(o.stance ?? "").toUpperCase();
  o.bias = String(o.bias ?? "").toUpperCase();
  if (!STANCES.includes(o.stance)) errors.push("stance_invalid");
  if (!BIASES.includes(o.bias)) errors.push("bias_invalid");
  if (!isNum(o.confidence) || o.confidence < 0 || o.confidence > 1) errors.push("confidence_invalid");
  if (!["market", "limit"].includes(o.entry_type)) o.entry_type = "limit";
  if (!["tp1", "tp2"].includes(o.target)) o.target = "tp1";
  if (!AGENT_IDS.includes(o.strategy)) delete o.strategy;
  if (typeof o.summary !== "string" || !o.summary.trim()) errors.push("summary_missing");
  if (!Array.isArray(o.reasons) || !o.reasons.length || o.reasons.some((r) => typeof r !== "string")) errors.push("reasons_invalid");
  if (!Array.isArray(o.risks) || o.risks.some((r) => typeof r !== "string")) o.risks = [];
  o.weighed = Array.isArray(o.weighed) ? o.weighed.map((k) => String(k).toUpperCase()).filter((k) => WITNESS_KEYS.includes(k)) : [];
  if (!errors.length) errors.push(...naturalLanguageErrors([o.summary, ...o.reasons, ...o.risks].join(" ")));
  return { valid: errors.length === 0, errors };
}

/**
 * Pure: the final decision from the council's answer (or null) and the guardrails. The council's
 * BUY or SELL stands only inside the guardrails; without a valid answer the fallback decides.
 */
export function decide({ answer = null, guards, strategy = null, quorum, minConfidence = MIN_CONFIDENCE, guardConfidence = null, substituteGateOn = false }) {
  const pick = (dir) => (dir > 0 ? guards.long : guards.short);
  let source = answer ? "council" : "fallback";
  let stance, confidence, entryType, target, overruled = null, chosen = null, selection = null, softened = null, waived = null;
  if (answer) {
    stance = answer.stance; confidence = r2(Math.max(0, Math.min(0.95, answer.confidence)));
    entryType = answer.entry_type; target = answer.target; chosen = answer.strategy ?? null;
  } else {
    // Fallback: the strategy engine's decision when its side passes every guardrail.
    const sd = dirOf(strategy?.decision);
    stance = sd ? strategy.decision : "WAIT";
    confidence = isNum(strategy?.confidence) ? r2(strategy.confidence) : 0;
    entryType = "limit"; target = "tp1";
  }
  const dir = dirOf(stance);
  let trade = null, smcHeld = null;
  if (dir) {
    const g = pick(dir);
    waived = g.room_waived ?? null;
    if (!g.allowed) overruled = { by: "guardrail", wanted: stance, failed: g.checks.filter((c) => !c.pass).map((c) => ({ check: c.id, detail: c.detail })) };
    // CONFIDENCE_CALIBRATION_MODE "on" (src/confidence-calibration.mjs): the guard reads the model's calibrated value.
    else if ((isNum(guardConfidence) ? guardConfidence : confidence) < minConfidence) overruled = { by: "guardrail", wanted: stance, failed: [{ check: "confidence", detail: isNum(guardConfidence) ? `calibrated confidence ${Math.round(guardConfidence * 100)}% is below ${Math.round(minConfidence * 100)}%` : `confidence ${Math.round(confidence * 100)}% is below ${Math.round(minConfidence * 100)}%` }] };
    // COUNCIL_SUBSTITUTE_GATE_MODE "on" (src/substitute-gate.mjs): the floor's substitute, read from the quorum, not the model.
    else if (substituteGateOn && answer && substituteGate({ stance, quorum })?.would_block) overruled = { by: "guardrail", wanted: stance, failed: [{ check: SUBSTITUTE_GATE_CHECK, detail: substituteGate({ stance, quorum }).reason }] };
    else {
      const minRrr = isNum(g.min_rrr) ? g.min_rrr : MIN_RRR;
      // The council's strategy agent, when it is live and its plan passes the reward guardrail; else the
      // default agent's plan, as before the agents.
      const agent = chosen && chosen !== DEFAULT_AGENT ? liveAgentPlans(g).find(([id]) => id === chosen)?.[1] ?? null : null;
      // Scalp: always the nearest key level (the plan's first target), whatever the council chose.
      const opts = { entryType, target: g.target_rule === "nearest" ? "tp1" : target, minRrr };
      if (guards.strategy_execution === true) {
        // Owner 2026-11-16 (docs/RFC_STRATEGY_EXECUTION.md): only a plan of an agent that speaks on this side
        // (the consensus' speakers: live, its own setup, its plan passing the reward guardrail, the default agent
        // only at its level), the council's choice first, else the strongest voice; never against the agents' lean.
        const word = dir > 0 ? "buy" : "sell";
        const speakers = [...((dir > 0 ? guards.consensus?.long : guards.consensus?.short) || [])].sort((a, b) => (b.voice - a.voice) || (a.id === DEFAULT_AGENT ? -1 : b.id === DEFAULT_AGENT ? 1 : 0));
        const lean = guards.consensus?.lean;
        const opposite = (dir > 0 ? guards.consensus?.short : guards.consensus?.long) || [];
        // SV1b (src/agent-veto.mjs, AGENT_VETO_RULE "two_sided"): an agent that speaks on both sides does not count
        // against the side it also speaks for (A6: the lean veto needs A6_MIN_ONE_SIDED one-sided opposing agents; A7:
        // the arm veto ignores such an armed agent). "classic" (the default): the vetoes as before.
        const twoSided = guards.veto_rule === "two_sided";
        const alsoFor = (x) => speakers.some((o) => o.id === x.id);
        const leanDetail = isNum(lean) ? `the strategy agents lean against the decision (${lean > 0 ? "+" : ""}${Math.round(lean * 100)})` : null;
        const leanAgainst = isNum(lean) && dir * lean <= -LEAN;
        if (leanAgainst && (!twoSided || opposite.filter((x) => !alsoFor(x)).length >= A6_MIN_ONE_SIDED)) overruled = { by: "strategy_agents", wanted: stance, failed: [{ check: "strategy_agents", detail: leanDetail }] };
        else if (guards.arms?.mode === "live") {
          if (leanAgainst) softened = { rule: "A6", old_detail: leanDetail };
          // The strategy arm (owner 2026-11-17, docs/RFC_STRATEGY_RECOMMENDATION.md): 1 to 3 armed, only they; none
          // armed, AUTO: every speaker. Either way ONE strategy, the best by measured confidence x confluence.
          const armed = Array.isArray(guards.arms.ids) ? guards.arms.ids : [];
          const armedAgainst = opposite.filter((x) => armed.includes(x.id));
          const armBlocks = twoSided ? armedAgainst.filter((x) => !alsoFor(x)) : armedAgainst;
          if (guards.arms.known === false) overruled = { by: "strategy_arm", wanted: stance, failed: [{ check: "strategy_arm", detail: "the arm state could not be read" }] };
          else if (armed.length && armBlocks.length) overruled = { by: "strategy_arm", wanted: stance, failed: [{ check: "strategy_arm", detail: `an armed strategy sees its setup on the other side (${armBlocks.map((x) => x.id).join(", ")})` }] };
          else {
            if (armed.length && armedAgainst.length) softened ??= { rule: "A7", old_detail: `an armed strategy sees its setup on the other side (${armedAgainst.map((x) => x.id).join(", ")})` };
            const pick = pickStrategy({ side: dir > 0 ? "long" : "short", speakers, plans: g.plans, agentConfidence: guards.agent_confidence, quorum, strategy, armed, stance, opts, tc: guards[TC_STRATEGY_CTX] ?? null, ...(g.zone_ahead ? { zoneAhead: g.zone_ahead } : {}), ...(g.zone_aim?.factor ? { zoneFactor: true } : {}) });
            selection = pick;
            if (!pick.agent) overruled = { by: "strategy_arm", wanted: stance, failed: [{ check: "strategy_arm", detail: pick.reason }] };
            else trade = { ...pick.trade, agent: pick.agent };
          }
        } else {
          if (leanAgainst) softened = { rule: "A6", old_detail: leanDetail };
          // Z2: a speaker whose plan the side's zone_ahead rule refuses is skipped (zonePlanPasses; always true when off).
          const clear = (x) => zonePlanPasses(g.plans?.[x.id]?.plan, g);
          const pickOf = speakers.find((x) => x.id === chosen && clear(x)) ?? speakers.find((x) => g.plans?.[x.id]?.plan && clear(x));
          const zoneSkipped = !pickOf && speakers.some((x) => g.plans?.[x.id]?.plan && !clear(x));
          if (!pickOf && zoneSkipped) overruled = { by: "strategy_agents", wanted: stance, failed: [{ check: "zone_ahead", detail: `every strategy agent's plan on the ${word} side runs into a demand or supply zone against the trade, inside the room it needs` }] };
          else if (!pickOf) overruled = { by: "strategy_agents", wanted: stance, failed: [{ check: "strategy_agents", detail: `no live strategy agent sees its setup on the ${word} side` }] };
          else {
            const t = tradeFor(stance, g.plans[pickOf.id].plan, opts);
            trade = t ? { ...t, agent: pickOf.id } : null;
            if (!trade) overruled = { by: "guardrail", wanted: stance, failed: [{ check: "reward", detail: `no target pays ${minRrr}R` }] };
          }
        }
      } else {
        // TP1-KZ: the default agent's own plan (its key zone, at least 1R), not the guardrail's; none, no trade.
        const base = isNum(g.tp1_min_r) ? (g.plans?.[DEFAULT_AGENT]?.plan ?? null) : g.plan;
        trade = (agent ? tradeFor(stance, agent.plan, opts) : null) ?? (base ? tradeFor(stance, base, opts) : null);
        if (!trade) overruled = { by: "guardrail", wanted: stance, failed: [{ check: "reward", detail: `no target pays ${minRrr}R` }] };
      }
    }
    // PR-RFC2b-SMC (strategy.smc_ob in mode "on" only): the trade itself, whichever plan it took (an agent's at market
    // too), never enters right in front of a strong opposing SMC order block; "record" leaves the decision as "off".
    if (!overruled && trade && strategy?.smc_ob?.mode === "on") {
      const v = smcVerdictOf(withQuorum(strategy, quorum), trade, dir);
      if (v?.block) { smcHeld = { side: stance, agent: trade.agent ?? null, verdict: v }; overruled = { by: "guardrail", wanted: stance, failed: [{ check: SMC_ZONE_AHEAD_CHECK, detail: smcZoneAheadCheck(v, dir).detail }] }; trade = null; }
    }
    if (overruled) stance = "WAIT";
    // FP1: a trade from a fresh 15m pattern plan carries its record.
    const fp = trade?.agent ? pick(dir)?.plans?.[trade.agent]?.plan?.fresh_pattern ?? null : null;
    if (fp) trade = { ...trade, fresh_pattern: fp };
  }
  const bias = answer?.bias ?? quorum.bias;
  // SV1b: a BUY or SELL that trades only because A6 or A7 lifted a veto the classic rule would have kept says so.
  // RM1b: one that trades on a side whose room check was waived (room alone held it back) says so too.
  return { stance, bias, confidence, source, trade, overruled, selection, ...(softened && !overruled && trade ? { veto_softened: softened } : {}), ...(waived && !overruled && trade ? { room_waived: waived } : {}), ...(smcHeld ? { smc_zone_ahead: smcHeld } : {}) };
}

/**
 * Pure: the ONE strategy for an entry (owner 2026-11-17: "wajib memilih strategy terbaik dengan tingkat confidence dan
 * confluence tertinggi"; the score confidence x confluence, confirmed in the session). Measured inputs only, never the
 * council's own number:
 *   confidence  the agent's confidence on the side (src/strategy-agents.mjs agentConfidence: the quorum's direction,
 *               its own setup, its measured record), at least MIN_CONFIDENCE;
 *   confluence  the mean of three measured agreements with its plan, 0 to 1: its entry at a key level now (1 or 0),
 *               the quorum's share of the witnesses' weight on the side, and the strategy engine's multi-timeframe
 *               alignment on the side (0 when the engine leans the other way);
 *   score       confidence x confluence; a tie goes to the better reward-to-risk of the trade, then the default agent.
 * `armed` (1 to 3 ids) limits the candidates; empty is AUTO (every speaker). A candidate whose plan does not pay the
 * mode's R is skipped. Returns { mode, agent, trade, score, candidates, reason }; the losers stay in `candidates`.
 */
export function pickStrategy({ side, speakers = [], plans = {}, agentConfidence = null, quorum = null, strategy = null, armed = [], stance, opts = {}, zoneAhead = null, zoneFactor = false, tc = null }) {
  const mode = armed.length ? "armed" : "auto";
  const share = isNum(side === "long" ? quorum?.long_share : quorum?.short_share) ? (side === "long" ? quorum.long_share : quorum.short_share) : 0;
  const engineDir = String(strategy?.direction ?? "").toUpperCase();
  const alignment = isNum(strategy?.alignment) && engineDir === (side === "long" ? "LONG" : "SHORT") ? Math.max(0, Math.min(1, strategy.alignment)) : 0;
  const pool = speakers.filter((x) => (mode === "auto" || armed.includes(x.id)) && plans?.[x.id]?.plan);
  // SW3 3b-2 (tc: TC_STRATEGY_MODE's clusters, src/tc-strategy.mjs): "on" scores with the fourth term (the entry inside an
  // agreeing cluster) and trades the placed plan; "record" scores and places too, only for the stamp.
  const tcOn = tc?.mode === "on", tcRec = tc && (tc.mode === "on" || tc.mode === "record");
  const stamps = [];
  const scored = (useTc) => pool.map((x) => {
    const plan0 = plans[x.id].plan;
    const confidence = isNum(agentConfidence?.[x.id]?.[side]) ? agentConfidence[x.id][side] : null;
    const three = r2(((plan0.at_level ? 1 : 0) + share + alignment) / 3);
    // Z2b (zoneFactor: the side's zone rules have 'factor' on): the score x the plan's entry-zone factor (zoneFactorOf:
    // 1.2 own-type fresh or tested, 0.85 opposite-type, else 1), carried on a typed plan's candidate. Eligibility is not read.
    const factor = zoneFactor ? zoneFactorOf(plan0, side === "long" ? 1 : -1) : null;
    const cc = useTc ? candidateConfluence({ id: x.id, plan: plan0, dir: side === "long" ? 1 : -1, three, confidence, factor: factor ?? 1, clusters: tc.clusters, atr: tc.atr }) : null;
    if (cc && useTc === "stamp") stamps.push(cc.stamp);
    const plan = cc ? cc.plan : plan0;
    const confluence = cc ? cc.stamp.confluence_with : three;
    // Z2: a plan the side's zone_ahead rule refuses is ineligible, marked zone_ahead: false (zoneAhead: the guardrails' mode).
    const zoneClear = zonePlanPasses(plan, { zone_ahead: zoneAhead });
    const trade = confidence != null && confidence >= MIN_CONFIDENCE && zoneClear ? tradeFor(stance, plan, opts) : null;
    const score = confidence == null ? null : r2(confidence * confluence * (factor ?? 1));
    return { id: x.id, confidence, confluence, score, ...(factor != null ? { zone_factor: factor } : {}), rrr: trade?.rrr ?? null, eligible: Boolean(trade), ...(zoneClear ? {} : { zone_ahead: false }), trade };
  }).sort((a, b) => (b.eligible - a.eligible) || ((b.score ?? -1) - (a.score ?? -1)) || ((b.rrr ?? 0) - (a.rrr ?? 0)) || (a.id === DEFAULT_AGENT ? -1 : b.id === DEFAULT_AGENT ? 1 : 0));
  const without = scored(false);
  // The confluence pass never breaks the pick: on any failure the pick is "off"'s and the stamp says so (status "failed").
  let withTc = null;
  if (tcRec) { try { withTc = scored("stamp"); } catch { withTc = null; } }
  const candidates = tcOn && withTc ? withTc : without;
  const best = candidates.find((c) => c.eligible) ?? null;
  const tcStamp = !tcRec ? null : withTc
    ? strategyConfluenceRecord({ mode: tc.mode, side, clusters: tc.clusters, stamps, pickWithout: without.find((c) => c.eligible)?.id ?? null, pickWith: withTc.find((c) => c.eligible)?.id ?? null })
    : { version: TC_STRATEGY_VERSION, mode: tc.mode, side, status: "failed" };
  const word = side === "long" ? "buy" : "sell";
  const reason = best ? null : !pool.length ? (mode === "armed" ? `no armed strategy sees its setup on the ${word} side` : `no live strategy agent sees its setup on the ${word} side`)
    : `no ${mode === "armed" ? "armed " : ""}strategy on the ${word} side reaches confidence ${Math.round(MIN_CONFIDENCE * 100)}% with a plan that pays${candidates.some((c) => c.zone_ahead === false) ? " and stays clear of an opposing demand or supply zone" : ""}`;
  return { mode, agent: best?.id ?? null, trade: best?.trade ?? null, score: best?.score ?? null, candidates: candidates.map(({ trade, ...c }) => c), reason, ...(tcStamp ? { strategy_confluence: tcStamp } : {}) };
}

/** Pure: the fallback's text when the council did not answer. */
function fallbackText({ stance, quorum, strategy, overruled, reason }) {
  const b = String(quorum.bias || "NEUTRAL").toLowerCase();
  const why = overruled ? `the strategy's ${overruled.wanted} was held back (${overruled.failed.map((f) => f.detail).join("; ")})` : strategy?.headline ? strategy.headline.replace(/\.$/, "") : "no witness set gives a trade";
  return {
    summary: `Decision ${stance}, bias ${b}: ${why}. The council did not answer (${reason}), so the deterministic fallback decided.`,
    reasons: [`The witnesses' weighted lean is ${quorum.score == null ? "unknown" : `${quorum.score > 0 ? "+" : ""}${Math.round(quorum.score * 100)}`}.`, ...(strategy?.headline ? [`Strategy engine: ${strategy.headline}`] : [])].slice(0, 4),
    risks: []
  };
}

// ---------------------------------------------------------------- inputs, storage, run

/** Reads every witness and the context. Never throws for a missing source. */
export async function loadDecisionInputs(env, { now = Date.now() } = {}) {
  const safe = async (fn, fb = null) => { try { return await fn(); } catch { return fb; } };
  // Start independent D1/KV reads concurrently with loadStrategyInputs; preserve consecutive loadStrategyInputs->buildStrategy contract line.
  const macroP = safe(() => readMacroRoom(env.DB, { now }));
  const correlationsP = safe(() => readCorrelations(env, { now }));
  const regimeP = safe(async () => regimeAtClose(await loadRegimeMap(env, "60"), now));
  const calP = safe(async () => {
    const [g, intel] = await Promise.all([gateCalendar(env, { now }), calendarIntel(env, { now })]);
    return { events: g.events, intel };
  });
  const analyticsP = safe(async () => collectNexusAnalytics(env, { now, days: 30, regime: await regimeP }));
  // AL_INTEGRATION levels: loadStrategyInputs reads the Algo Labs snapshot at or before the 15m close at `now` (the run's
  // own close: every other input is read as of `now` too).
  const inputs = await loadStrategyInputs(env, { now });
  const strategy = await safe(async () => buildStrategy(inputs));
  const [macro, correlations, regime, cal, analytics] = await Promise.all([macroP, correlationsP, regimeP, calP, analyticsP]);
  const { D1: d1, H4: h4, H1: h1, M15: m15 } = inputs.rooms;
  const global = buildGlobalConclusion({ d1, h4, h1, m15, news: inputs.news, macro, h1Decision: inputs.h1Chain, strategy, now });
  const calendar = await safe(async () => calendarOutlook(cal.events, now, { intel: cal.intel }));
  // SW2: the Macro card's calendar part reads every impact (CALENDAR_PART_IMPACTS); since 2026-12-20 the council's calendar too
  // (marketContextOf). The gate and the session lean keep the High outlook.
  const calendar_all = await safe(async () => calendarOutlook(cal.events, now, { intel: cal.intel, impacts: CALENDAR_PART_IMPACTS }));
  return { inputs, strategy, macro, global, correlations, regime, calendar, calendar_all, analytics };
}

/**
 * Pure (G, the orchestrator 2026-12-16; observability only): the stored record's 5m trigger with why it is or is not
 * verified (`reason`: null when verified, else "no_local_5m_record", "not_a_5m_identity", "prophet_m5_parity_not_approved",
 * "unavailable" or "check_failed"), the 5m record's `candle_key`, and `read_ms_after_close` (when the record was read,
 * in ms after the 5m bar's close). The record only: the council's evidence keeps the four fields it had, and `verified`
 * means what it did.
 */
export function recordM5Trigger(trigger, m5) {
  if (!trigger || !m5) return trigger ?? null;
  return { ...trigger, reason: m5.reason ?? null, candle_key: m5.candle_key ?? null, read_ms_after_close: Number.isFinite(m5.read_ms_after_close) ? m5.read_ms_after_close : null };
}

/** Pure: the context the council reads beside the witnesses (no weights). */
export function councilContext({ inputs = {}, correlations = null, regime = null, previous = null, market = null, now = Date.now() }) {
  const risk = eventRisk(inputs.calendar?.events || [], now);
  const m5 = inputs.confirmations?.m5_prophet_r38 ?? null;
  return {
    // The 5m entry trigger (the Prophet R38 confirmation of the latest closed 5m bar, when fresh).
    m5_trigger: m5 ? { buy_confirmed: m5.buy_confirmed === true, sell_confirmed: m5.sell_confirmed === true, verified: m5.verified === true, candle_time: m5.candle_time ?? null } : null,
    events: { active: risk.active.map((e) => ({ title: e.title, time: e.time })), next: risk.next.slice(0, 3).map((e) => ({ title: e.title, time: e.time })) },
    regime_1h: regime ?? null,
    cross_assets: (correlations?.assets || []).filter((a) => a.available).map((a) => ({ name: a.name, change_1d: a.change?.["1d"] ?? null, correlation_with_gold: a.correlation?.short ?? null })),
    // The right panel's cards (owner 2026-11-09): sentiment, regime, macro drivers and the session.
    market: market ?? { session: sessionAt(now), macro_drivers: macroDriversOf(inputs.news?.context ?? null, correlations, now) },
    h1_decision: inputs.h1Chain ? { decision: inputs.h1Chain.decision ?? null, confidence: inputs.h1Chain.confidence ?? null } : null,
    previous_decision: previous ? { stance: previous.stance, confidence: previous.confidence, at: previous.bar_close } : null
  };
}

export const DECISION_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS engine_decisions (
    decision_key TEXT PRIMARY KEY,
    bar_close TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    stance TEXT NOT NULL CHECK (stance IN ('BUY', 'SELL', 'WAIT')),
    confidence REAL,
    source TEXT NOT NULL,
    decision_json TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_engine_decisions_close ON engine_decisions(bar_close)"
];
let schemaReady = false;
export function resetDecisionSchemaCacheForTests() { schemaReady = false; }
export async function ensureDecisionSchema(db) {
  if (schemaReady) return;
  for (const sql of DECISION_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady = true;
}

/** The latest stored decision (KV first, then D1), or null. Never throws. */
export async function readLatestDecision(env) {
  try { const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(DECISION_LATEST_KEY)) || "null"); if (v?.decision_key) return v; } catch { /* D1 */ }
  try {
    await ensureDecisionSchema(env.DB);
    const row = await env.DB.prepare("SELECT decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT 1").first();
    return row ? (await hydrateDecisions(env.DB, [JSON.parse(row.decision_json)]))[0] ?? null : null;
  } catch { return null; }
}

/** The stored decisions of the last `limit` bars, newest first. */
export async function readDecisions(env, { limit = 24 } = {}) {
  await ensureDecisionSchema(env.DB);
  const rows = (await env.DB.prepare("SELECT decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT ?").bind(Math.max(1, Math.min(200, Number(limit) || 24))).all()).results || [];
  // DS1: a stored row's harmonic_prz.patterns_ref is resolved, so the decisions read as the live records did.
  return hydrateDecisions(env.DB, rows.map((r) => { try { return JSON.parse(r.decision_json); } catch { return null; } }).filter(Boolean));
}

/**
 * The confidence on a Telegram line (owner 2026-11-17, fix c): a BUY or SELL shows the council's confidence, named as
 * such; a WAIT shows none (a WAIT's number read as "0% confidence" in the market).
 */
export function confidenceText(d) {
  if (d?.stance === "WAIT") return null;
  return `${d?.source === "council" ? "council confidence" : "confidence"} ${Math.round((d?.confidence || 0) * 100)}%`;
}

/** Pure: the strategy arm's pick in one line: "Strategy X (ARMED|AUTO), score 0.62, picked over Y 0.55, Z 0.41". */
export function selectionLine(sel) {
  const label = (id) => agentCatalog().find((a) => a.id === id)?.label ?? id;
  const others = (sel.candidates || []).filter((c) => c.id !== sel.agent).slice(0, 3).map((c) => `${label(c.id)} ${c.score ?? "n/a"}${c.eligible ? "" : " (not eligible)"}`);
  return `Strategy: ${label(sel.agent)} (${sel.mode === "armed" ? "ARMED" : "AUTO"}), score ${sel.score} = confidence × confluence${others.length ? `, picked over ${others.join(", ")}` : ""}`;
}

/** Pure: the Telegram text of a decision (prices only from the key-level plan; never a size). */
export function decisionMessage(d) {
  const t = d.trade;
  const px = (v) => (isNum(v) ? v.toFixed(2) : "n/a");
  return [
    `XAUUSD DECISION ENGINE · ${d.stance}`,
    [`15m bar closed ${String(d.bar_close).slice(11, 16)} UTC`, `bias ${String(d.bias).toLowerCase()}`, confidenceText(d), d.source === "council" ? "AI council" : "fallback"].filter(Boolean).join(" · "),
    ...(t ? [`${t.action === "ENTER_MARKET" ? "Market" : "Limit"} ${t.side} at ${px(t.entry)}, stop ${px(t.stop)}, target ${t.target.toUpperCase()} ${px(t.tp)} (${t.rrr}R)`] : []),
    // The strategy arm's pick (owner 2026-11-17): which strategy, by what score, over which candidates.
    ...(d.selection?.agent ? [selectionLine(d.selection)] : []),
    // The strategy agent the council chose, when it is not the default agent's plan.
    ...(t?.strategy ? [`Strategy: ${agentCatalog().find((a) => a.id === t.strategy)?.label ?? t.strategy}${t.setup ? ` (${t.setup})` : ""}`] : []),
    // Message-time text (src/decision-text.mjs): why a WAIT's sides are blocked first, then the summary in words, never
    // cut inside a sentence. The stored summary is unchanged.
    ...blockedLines(d),
    clipText(summaryText(d), 700),
    ...(d.overruled ? [`Guardrail: ${d.overruled.wanted} held back (${d.overruled.failed.map((f) => f.check).join(", ")}).`] : []),
    // PRE_COUNCIL_GATES_MODE "on" (src/pre-council-gates.mjs): the gate that held a side before the council; none otherwise.
    ...(preGatesLine(d.pre_gates) ? [preGatesLine(d.pre_gates)] : []),
    ...(alGuardLine(d.al_guard) ? [alGuardLine(d.al_guard)] : []),
    ...(alFilterLine(d.al_filter) ? [alFilterLine(d.al_filter)] : []),
    "Advisory only: the server places no order and gives no position size."
  ].join("\n");
}

/** Minutes without a Decision Engine message before a heartbeat is sent (owner 2026-11-11); "0" turns it off. */
export const DECISION_HEARTBEAT_MINUTES = 60;
export function heartbeatMinutes(env) {
  const v = Number(env?.DECISION_TELEGRAM_HEARTBEAT_MINUTES ?? DECISION_HEARTBEAT_MINUTES);
  return Number.isFinite(v) && v >= 0 ? v : DECISION_HEARTBEAT_MINUTES;
}

/** The heartbeat: the stance still holds, since when, and this bar's reading. */
export function heartbeatMessage(d, since) {
  const at = (iso) => String(iso ?? "").slice(11, 16) + " UTC";
  return [
    `XAUUSD DECISION ENGINE · still ${d.stance}`,
    `No change ${since ? `since the 15m bar of ${at(since)}` : "to report"}. ${[`Bar closed ${at(d.bar_close)}`, `bias ${String(d.bias).toLowerCase()}`, confidenceText(d), d.source === "council" ? "AI council" : "fallback"].filter(Boolean).join(" · ")}.`,
    ...blockedLines(d),
    clipText(summaryText(d), 300),
    "Heartbeat: the engine decides every 15m bar. A stance change is posted in the Cryptophys-Nexus chat; without a change, this heartbeat comes once an hour.",
    "Advisory only: the server places no order and gives no position size."
  ].join("\n");
}

// The hourly heartbeat goes to the Cryptophys-Cerebrum chat through the platform kernel (owner 2026-11-17: only the
// "still <stance>" heartbeat moves to Cerebrum, trading information stays in Nexus; no silent fallback to Nexus, a
// failure is logged). Contract: platform docs/XAUUSD-INTEGRATION.md §6 (kind xauusd_digest, body.telegram_topic
// "ea_heartbeat", plain-text body.text). Published as xauusd-reasoner, the decision agent: it sends about one H1
// report an hour, so the heartbeat (at most one an hour) stays within the kernel's 4 reports an hour per agent and
// leaves xauusd-risk-manager's budget to the health alerts and the EA relay.
export const DECISION_HEARTBEAT_TOPIC = "ea_heartbeat";
export const DECISION_HEARTBEAT_AGENT = "xauusd-reasoner";

/** Pure: the kernel report for one heartbeat. */
export function heartbeatReport(d, since) {
  return {
    kind: "xauusd_digest",
    severity: "info",
    subject: clip(`Decision Engine heartbeat: still ${d.stance}`, 200),
    ai_status: "deterministic",
    body: {
      telegram_topic: DECISION_HEARTBEAT_TOPIC,
      text: clipText(heartbeatMessage(d, since), 1800),
      observation: "Decision Engine hourly heartbeat: the stance holds (no trading action)",
      stance: d.stance ?? null,
      since: since ?? null,
      bar_close: d.bar_close ?? null,
      decision_key: d.decision_key ?? null,
      source: "xauusd-ai-trading-assistant"
    }
  };
}

/**
 * Sends the decision to Telegram when the stance is new: a BUY or SELL after a different stance, or
 * any change (BUY -> WAIT). The same stance on the next bar is not sent again; DECISION_TELEGRAM_MODE
 * = "all" sends every BUY or SELL bar. With no message for DECISION_TELEGRAM_HEARTBEAT_MINUTES (owner
 * 2026-11-11: "telegram bot lebih dari 1 jam tidak mengirim pesan"), one heartbeat says the stance holds.
 */
export async function notifyDecision(env, d, send, { now = Date.now(), publish = publishToPlatform } = {}) {
  if (typeof send !== "function") return { sent: false, reason: "no_sender" };
  const kv = env?.SIGNAL_CACHE;
  let prev = null;
  try { prev = JSON.parse((await kv?.get?.(DECISION_TELEGRAM_KEY)) || "null"); } catch { prev = null; }
  if (prev?.decision_key === d.decision_key) return { sent: false, reason: "already_handled" };
  const all = String(env?.DECISION_TELEGRAM_MODE ?? "changes").trim().toLowerCase() === "all";
  const changed = prev?.stance ? prev.stance !== d.stance : d.stance !== "WAIT";
  const notify = all ? shouldNotifyH1(d.stance, prev?.stance ?? null, "changes") : changed;
  const since = prev && prev.stance === d.stance ? (prev.since ?? null) : d.bar_close;
  // A state written before the heartbeat existed has no sent_at: count from now, never a burst at deploy.
  const lastSent = Date.parse(prev?.sent_at ?? "") || (prev ? now : NaN);
  const minutes = heartbeatMinutes(env);
  const heartbeat = !notify && minutes > 0 && Number.isFinite(lastSent) && now - lastSent >= minutes * 60_000;
  let relay = null;
  if (notify) await send(decisionMessage(d));
  else if (heartbeat) {
    // To Cerebrum only. On a failure the hour still restarts (a retry every bar would spend the agent's budget).
    try { relay = await publish(env, DECISION_HEARTBEAT_AGENT, heartbeatReport(d, since)); } catch (e) { relay = { outcome: "failed", reason: clip(String(e?.message ?? e), 200) }; }
    if (relay?.outcome !== "success") console.error(JSON.stringify({ event: "decision_heartbeat_relay_failed", agent_id: DECISION_HEARTBEAT_AGENT, outcome: relay?.outcome ?? null, reason: relay?.reason ?? null, decision_key: d.decision_key }));
  }
  const sentAt = notify || heartbeat ? new Date(now).toISOString() : (Number.isFinite(lastSent) ? new Date(lastSent).toISOString() : null);
  try { await kv?.put?.(DECISION_TELEGRAM_KEY, JSON.stringify({ stance: d.stance, decision_key: d.decision_key, at: new Date(now).toISOString(), since, sent_at: sentAt }), { expirationTtl: 14 * 86_400 }); } catch { /* best effort */ }
  const out = { sent: notify || (heartbeat && relay?.outcome === "success"), reason: notify ? "changed" : heartbeat ? "heartbeat" : "unchanged" };
  if (heartbeat) out.heartbeat = { channel: "cerebrum", outcome: relay?.outcome ?? null, reason: relay?.reason ?? null, report_id: relay?.report_id ?? null };
  return out;
}

/** Pure: the witnesses, the quorum and both sides' guardrails (with their plans) from the loaded inputs. */
/**
 * SW3 3b-2: the clusters for the strategy arm's pick (src/tc-strategy.mjs), or null under "off" or on any failure: the
 * Technical anchors without the exclusions (the agent's own object is part of the picture its entry sits in).
 */
export function strategyClustersOf({ strategy = null, context = {}, env = null, now = Date.now() } = {}) {
  const mode = tcStrategyMode(env);
  if (mode === "off" || !strategy) return null;
  try {
    const m15 = Array.isArray(context?.m15Bars) ? context.m15Bars : [];
    const price = lastClosedClose(m15, now) ?? (isNum(strategy.price) ? strategy.price : null);
    const atr = isNum(strategy.atr_h1) ? strategy.atr_h1 : null;
    const strip = (t) => (t && Array.isArray(t.anchors) ? { ...t, anchors: t.anchors.map(({ excluded_by, ...a }) => a) } : t);
    const tech = Object.fromEntries(Object.entries(context?.technical ?? {}).map(([k, v]) => [k, strip(v)]));
    const sl = m15.length ? sessionLean(m15, now, { events: context?.calendar?.events ?? [] }) : null;
    const clusters = confluenceClusters(technicalAnchors({ strategy, technical: tech, session: sl, exclusions: null, price }), { atr });
    return { mode, clusters, atr };
  } catch { return null; }
}

/**
 * SW3 3b-1: the key zones under the confluence at this decision (src/tc-key-level.mjs). The clusters are the Technical
 * parts' anchors (src/technical-confluence.mjs) without the exclusions: they are made before the agents' plans, which the
 * exclusions come from, and a level stays a level whoever trades it. Returns { strategy, record }: the strategy with the
 * ranked key levels under "on" (else the same object) and the price-free stamp (null under "off" or on any failure).
 */
export function keyLevelsConfluenceAt(loaded, strategy, { env = null, now = Date.now() } = {}) {
  const mode = tcKeyLevelMode(env);
  if (mode === "off" || !strategy) return { strategy, record: null, technical: null };
  let technical = null;
  try {
    const inputs = loaded?.inputs ?? {}, m15 = Array.isArray(inputs.m15Bars) ? inputs.m15Bars : [];
    const price = lastClosedClose(m15, now) ?? (isNum(strategy.price) ? strategy.price : null);
    const atr = isNum(strategy.atr_h1) ? strategy.atr_h1 : null;
    technical = loaded?.technical ?? technicalReadings({ inputs, strategy, liquidity: loaded?.liquidity ?? null, now, exclusions: null });
    const sl = m15.length ? sessionLean(m15, now, { events: loaded?.calendar?.events ?? [] }) : null;
    const clusters = confluenceClusters(technicalAnchors({ strategy, technical, session: sl, exclusions: null, price }), { atr });
    const { key_levels, record } = keyLevelsWithConfluence(strategy.key_levels ?? null, clusters, { mode, price, atr });
    return { strategy: mode === "on" && key_levels && key_levels !== strategy.key_levels ? { ...strategy, key_levels } : strategy, record, technical: loaded?.technical ? null : technical };
  } catch { return { strategy, record: null, technical }; }
}

/**
 * SW3 3b-3: the Position Manager's confluence levels at this decision (src/tc-pm.mjs confluenceLevels), or null on any
 * failure: the clusters of the Technical anchors without the exclusions (a level stays a level whoever trades it).
 */
export function pmConfluenceLevelsOf({ strategy = null, context = {}, now = Date.now() } = {}) {
  if (!strategy) return null;
  try {
    const m15 = Array.isArray(context?.m15Bars) ? context.m15Bars : [];
    const price = lastClosedClose(m15, now) ?? (isNum(strategy.price) ? strategy.price : null);
    const atr = isNum(strategy.atr_h1) ? strategy.atr_h1 : null;
    const strip = (t) => (t && Array.isArray(t.anchors) ? { ...t, anchors: t.anchors.map(({ excluded_by, ...a }) => a) } : t);
    const tech = Object.fromEntries(Object.entries(context?.technical ?? {}).map(([k, v]) => [k, strip(v)]));
    const sl = m15.length ? sessionLean(m15, now, { events: context?.calendar?.events ?? [] }) : null;
    return confluenceLevels(confluenceClusters(technicalAnchors({ strategy, technical: tech, session: sl, exclusions: null, price }), { atr }));
  } catch { return null; }
}

export function assess(loaded, { now = Date.now(), env = null, analytics = null, witnessWeights = null, agentRecords = null, witnesses = null } = {}) {
  const { inputs = {}, strategy: strategy0 = null, global = null, macro = null, correlations = null, regime = null } = loaded || {};
  // SW3 3b-1 (TC_KEY_LEVEL_MODE, src/tc-key-level.mjs): the key zones under the Technical confluence, before the plans read
  // them. "on" ranks and adds (the plans and the guards read the ranked set); "record" only stamps; "off" computes nothing.
  // A shadow pass (witnesses given: MS2's modes, the harmonic and KEY_LEVEL_SET arms) needs the ranked set only under "on";
  // under "record" only the live pass stamps, so the cost is paid once per decision run.
  const { strategy, record: keyLevelsConf, technical: techBase } = witnesses && tcKeyLevelMode(env) !== "on" ? { strategy: strategy0, record: null, technical: null } : keyLevelsConfluenceAt(loaded, strategy0, { env, now });
  // The extended witnesses read their own data (owner 2026-11-10), and the session describes SESSION
  // (context: a session has no direction).
  const session = sessionAt(now);
  // The strategy agents (owner 2026-11-13, src/strategy-agents.mjs): each agent's own plan per side. The
  // guardrail's plan is the default agent's; a live agent's plan may be chosen by the council, a shadow
  // agent's is only recorded and measured. The plans read the chart and the key levels, never the quorum,
  // so they are made first: their consensus is a witness of the quorum (owner 2026-11-13).
  const statuses = agentStatuses(env, { records: agentRecords });
  const thresholds = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS);
  const scalp = thresholds.target === "nearest";
  // TP1-KZ (owner 2026-11-23): the agents' plans take TP1 at the nearest key zone, at least 1R; the guardrails keep
  // their own plan (planForDirection without keyZone) for their checks. "off": today's plans and gates.
  // KEY_LEVEL_SET smc_ict: TP1 is D2's (src/key-level-set.mjs), so TP1-KZ's floor and plan rule are not applied.
  const keyZone = tp1KeyZoneMode(env) === "on" && !klsInForce(strategy?.key_level_set?.mode);
  // PR-G2.5: the owner's TP1 floor (FS1 TP1_MIN_R, 0.8 to 1.5R; the code's 1R by default), for the plans and the guards.
  const tp1MinR = tp1MinROf(env);
  // EZ1 (owner 2026-11-23): the agents' plans carry their entry zone (src/strategy-engine.mjs ENTRY_ZONE). "off": none.
  const entryZone = entryZoneMode(env) !== "off";
  // The patterns the breaker holds back: their own trades here lost (a pattern family skips them).
  const heldPatterns = suspendedPatterns(agentRecords).map((x) => `${x.agent}:${x.id}`);
  // PR-RFC2a (src/amd-guard.mjs): the MANIPULATION_ACTIVE guard and the AMD corroboration read the same point-in-time
  // analysis, also while AMD_MODE is off; only AMD_MODE decides what the agents and the record's `amd` see (amdState).
  const amdGuardMode = amdManipulationGuardMode(env), amdCorrMode = amdCorroborationMode(env);
  const amdAnalysis = amdMode(env) !== "off" || amdGuardMode !== "off" || amdCorrMode !== "off"
    ? (() => {
        try {
          // One rule with /api/amd (src/amd-inputs.mjs): lens B's stored state (loaded.liquidity.state), not the
          // `loaded.liquidity.sweeps` it used to read, which the state never has (the #732 review follow-up).
          const amdIn = amdInputsOf({ strategy, liquidityState: loaded?.liquidity?.state ?? null, m15Snapshot: inputs?.m15Snapshot ?? null, now });
          return analyzeAmd(inputs.amdBars ?? inputs.m15Bars ?? [], { atr1h: strategy?.atr_h1 ?? null, htfBias: amdIn.htfBias, corroboration: amdIn.corroboration });
        } catch { return null; }
      })()
    : null;
  // RFC2c: SL_LIQUIDITY_BUFFER_MODE "on" only (else null: the plans as before).
  const slBuffer = slBufferArgs(env, { strategy, inputs });
  const amdState = amdMode(env) !== "off" ? amdAnalysis : null;
  let amdCorr = null;
  if (amdCorrMode !== "off") {
    try { amdCorr = amdInputsOf({ strategy, liquidityState: loaded?.liquidity?.state ?? null, m15Snapshot: inputs?.m15Snapshot ?? null, now }).corroboration; } catch { amdCorr = null; }
  }
  const amdSides = amdCorrMode !== "off" ? corroborationSides(amdCorr) : null;
  // ICT_SETUP_MODE (src/ict-setup.mjs): the 15m ICT setup (5m trigger) at this close, read while the switch is not off.
  // Its only effects in "record" are the record's ict_setup and the shadow agent ict_sweep_mss's recorded plan; "on"
  // adds a caution and a confluence note for the council below; "off" computes nothing.
  const ictMode = ictSetupMode(env);
  let ictAnalysis = null;
  if (ictMode !== "off") {
    try {
      ictAnalysis = analyzeIctSetup(inputs.amdBars ?? inputs.m15Bars ?? [], { now, d1Bars: inputs.d1Bars ?? [], h1Bars: inputs.h1Bars ?? [], h4Bars: inputs.h4Bars ?? [], m5Bars: inputs.ictM5Bars ?? null, liquidityState: loaded?.liquidity?.state ?? null, amdPhase: amdAnalysis?.state ?? null });
    } catch { ictAnalysis = null; }
  }
  const ctxOf = (dir) => agentContext({ strategy, bars: inputs.m15Bars ?? [], regime, scalp, basePlan: planForDirection(strategy, dir, { scalp, keyZone, entryZone, slBuffer, tp1MinR }), calibration: inputs.patternCalibration ?? null, suspendedPatterns: heldPatterns, keyZone, entryZone, tp1MinR, events: inputs.calendar?.events ?? [], amd: amdState, ict: ictAnalysis });
  const plansOf = (dir) => {
    try { const p = agentPlans(dir, ctxOf(dir), statuses); return slBuffer ? slBufferedPlans(p, dir, slBuffer) : p; } catch { return {}; }
  };
  const plans = { long: plansOf(1), short: plansOf(-1) };
  // AMD_CORROBORATION_MODE (src/amd-guard.mjs): which sides had a Distribution-phase confirmation plan, and in "on" that
  // plan only on a corroborated side (before the consensus). Off and record leave `plans` untouched.
  const amdDistribution = amdSides ? { long: Boolean(plans.long?.[AMD_DISTRIBUTION_AGENT]), short: Boolean(plans.short?.[AMD_DISTRIBUTION_AGENT]) } : null;
  const amdDropped = [];
  if (amdSides && amdCorrMode === "on") {
    for (const k of ["long", "short"]) {
      const g = gateDistributionPlans(plans[k], amdSides[k], amdCorrMode);
      if (g.dropped) { plans[k] = g.plans; amdDropped.push(k); amdDistribution[k] = false; }
    }
  }
  // FP1 (src/fresh-pattern.mjs, FRESH_PATTERN_MODE as runDecisionEngine resolved it): the pattern agents' fresh 15m
  // plans, which ignore TP1-KZ. "on": they join the agents' plans (an agent without a plan takes its fresh plan; one on
  // the same pattern carries fresh_pattern) before the consensus; "record": only recorded; "off": none.
  const freshMode = freshPatternModeOf(env);
  let fresh = null;
  if (freshMode !== "off") {
    try { fresh = { long: freshPatternPlans(1, ctxOf(1), statuses), short: freshPatternPlans(-1, ctxOf(-1), statuses) }; } catch { fresh = null; }
    if (freshMode === "on" && fresh) { plans.long = withFreshPlans(plans.long, fresh.long); plans.short = withFreshPlans(plans.short, fresh.short); }
  }
  let consensus = null;
  const passes = (plan) => agentPlanPasses(plan, { target_rule: scalp ? "nearest" : "rrr", min_rrr: thresholds.min_rrr, ...(keyZone ? { tp1_min_r: tp1MinR } : {}) });
  try { consensus = agentsConsensus(plans, { records: agentRecords, statuses, passes }); } catch { consensus = null; }
  // SW2 addendum 5 (src/technical-exclusions.mjs): the objects the speaking live agents trade, left out of the matching
  // Technical part (one object, one vote). Each plan carries its objects' ids (source_refs).
  const atrOf = isNum(strategy?.atr_h1) ? strategy.atr_h1 : null;
  for (const [k, dir] of [["long", 1], ["short", -1]]) for (const [id, a] of Object.entries(plans[k] || {})) if (a?.plan && !Array.isArray(a.plan.source_refs)) a.plan = { ...a.plan, source_refs: planSourceRefs(id, a.plan, { zones: strategy?.key_levels?.zones ?? [], atr: atrOf, now, dir }) };
  const exclusions = exclusionsOf(speakingSourceRefs(plans, consensus));
  const context = { regime, correlations, session, calendar: loaded?.calendar ?? null, calendar_all: loaded?.calendar_all ?? null, now, m15Bars: loaded?.inputs?.m15Bars ?? null, technical: loaded?.technical ?? technicalReadings({ inputs, strategy, liquidity: loaded?.liquidity ?? null, now, exclusions, base: techBase }), independent: independentWitnesses(loaded, { now, exclusions }), strategy_agents: consensus, exclusions };
  // The witness weights (owner 2026-11-11: "harusnya bobot itu dinamis sesuai dengan auto tune yang ada di
  // aether"): the set the auto-tuning activated (src/witness-tuning.mjs: replay, discovery and holdout,
  // reverse shadow), loaded by runDecisionEngine; else B-11 (source "default") or the base set ("base").
  const tuned = witnessWeights && decisionWeightedEnabled(env) && witnessWeights.weights && typeof witnessWeights.weights === "object" ? witnessWeights : null;
  const effectiveEnv = tuned ? { ...env, DYNAMIC_WITNESS_WEIGHTS: tuned.weights } : env;
  const source = tuned ? (tuned.source ?? "default") : decisionWeightedEnabled(env) ? "default" : "base";
  // POSITIONING (docs/RFC_POSITIONING_LIQUIDITY.md §3.4): lens A's witness at its per-mode weight (Aether moves it within
  // its bound; the owner's switch turns it off), outside the witness tuner: the set in force scales by 1 - w.
  // MS2 (shadowModeDecisions): another mode's deterministic pass keeps the live decision's witnesses, quorum and market.
  const cards0 = witnesses?.cards ?? withMizanWitness(withPositioning(witnessCards({ global, strategy, context, env: effectiveEnv }), loaded?.positioning ?? null), loaded?.mizan ?? null);
  // RFC2c (SCALP_HORIZON_WEIGHTS_MODE): in scalp the D1 witness weighs at most what M15 weighs; "on" applies it, "record"
  // keeps the counterfactual only (scalp_weights), "off" nothing. MS2's shadow pass keeps the live cards (witnesses given).
  const scalpWeights = scalpHorizonWeightsMode(env);
  const cardsS = !witnesses?.cards && scalp && scalpWeights === "on" ? scalpHorizonCards(cards0) : cards0;
  // MSS_WITNESS_MODE (src/mss-witness.mjs): the newest structure shift per timeframe, one witness at its fitted weight (0).
  // "on": it joins the quorum (every other witness scaled by 1 - w); "record": only its counterfactual quorum is kept
  // (decision.mss_witness); "off": nothing is read. MS2's shadow pass keeps the live cards (witnesses given).
  const mssMode = witnesses?.cards ? "off" : mssWitnessMode(env);
  let mssRead = null;
  if (mssMode !== "off") {
    try { mssRead = mssReading(inputs?.mssBars ?? {}, { now, mode: thresholds.mode }); } catch { mssRead = null; }
  }
  const cardsM = mssMode === "on" && mssRead ? withMssWitness(cardsS, mssRead) : cardsS;
  // SW1 (owner 2026-12-06: "keluarkan dan distribusi ke masing masing TF", "langsung on saja tidak perlu switch";
  // src/strategy-witness.mjs): the STRATEGY card is context only (counts: false, out of the quorum) and its effective weight
  // goes to D1/H4/H1/M15 by their own weights, the last weight step. MS2's shadow pass keeps the live cards (witnesses given).
  const cardsW0 = witnesses?.cards ? cardsM : withoutStrategyWitness(cardsM);
  // QUORUM_DISCOUNT_MODE (src/quorum-discount.mjs; owner 2026-12-12): the compliance and stuck-state discounts mapped to
  // their cards (room level, share-weighted; stuck sources on STRATEGY), from Nexus Analytics. "on": the mapped cards' weights
  // are scaled before the quorum (after SW1, before the Algo Labs card's share); "record": only the counterfactual quorum
  // (decision.quorum_discount); "off": nothing is read. MS2's shadow pass keeps the live cards (witnesses given).
  const qdMode = witnesses?.cards ? "off" : quorumDiscountMode(env);
  const qdFactors = qdMode !== "off" ? (analytics?.quorum_discount_input ?? null) : null;
  const cardsW = qdMode === "on" && qdFactors ? withQuorumDiscount(cardsW0, qdFactors) : cardsW0;
  // AL_INTEGRATION witness (RFC #943 stage C, src/al-witness.mjs; owner 2026-12-11 "jangan replace semua bobot"): the Algo
  // Labs 5m card, reduced from the bar-close snapshot runDecisionEngine read into loaded.al_witness. The LAST weight step,
  // after the tuned set (activeWitnessWeights) and SW1's redistribution: "on" adds the card at a share w (at most 0.10) of the counting weight in force (al-witness.mjs withAlWitness)
  // and scales every other card by 1 - w, so no tuned key can move it; "record" only computes the quorum with it
  // (decision.al_witness); "off" reads nothing. MS2's shadow pass keeps the live cards (witnesses given).
  const alMode = witnesses?.cards ? "off" : alWitnessMode(env);
  const alRead = alMode !== "off" ? (loaded?.al_witness ?? null) : null;
  const alCard = alRead ? alWitnessCard(alRead) : null;
  const cardsPreDebias = alMode === "on" && alCard ? withAlWitness(cardsW, alCard) : cardsW;
  const debiasMode = witnesses?.cards ? "off" : debiasQuorumMode(env);
  const debiasStats = debiasMode !== "off" ? debiasWeights(cardsPreDebias) : null;
  const quorumRawPreDebias = debiasMode !== "off" ? (witnesses?.quorum ?? quorumOf(cardsPreDebias, { now, analytics })) : null;
  const quorumDebiased = debiasStats ? quorumOf(debiasStats.cards, { now, analytics }) : null;
  const cards = debiasMode === "on" && debiasStats ? debiasStats.cards : cardsPreDebias;
  const quorum = witnesses?.quorum ?? (debiasMode === "on" && quorumDebiased ? quorumDebiased : quorumRawPreDebias ?? quorumOf(cards, { now, analytics }));
  // QUORUM_DISCOUNT_MODE record and on: the quorum without and with the discounts (the decision's own is one of them).
  const qdCards = qdFactors ? (alMode === "on" && alCard ? withAlWitness(cardsW0, alCard) : cardsW0) : null;
  const qdQuorums = qdFactors ? (qdMode === "on"
    ? { today: cardsW === cardsW0 ? quorum : quorumOf(qdCards, { now, analytics }), on: quorum }
    : { today: quorum, on: quorumOf(alMode === "on" && alCard ? withAlWitness(withQuorumDiscount(cardsW0, qdFactors), alCard) : withQuorumDiscount(cards, qdFactors), { now, analytics }) }) : null;
  // The quorum without the Algo Labs card (the decision's own unless "on" added it), for the record-only counterfactuals.
  const quorumNoAl = cards === cardsW ? quorum : quorumOf(cardsW, { now, analytics });
  const alQuorums = alMode !== "off" ? (alMode === "on"
    ? { without: quorumNoAl, with: alCard ? quorum : null }
    : { without: quorum, with: alCard ? quorumOf(withAlWitness(cards, alCard), { now, analytics }) : null }) : null;
  const mssQuorums = mssMode !== "off" ? (mssMode === "on"
    ? { actual: cardsM === cardsS ? quorum : quorumOf(witnesses?.cards ? cardsS : withoutStrategyWitness(cardsS), { now, analytics }), with: quorum }
    : { actual: quorum, with: mssRead ? quorumOf(withMssWitness(cards, mssRead), { now, analytics }) : quorum }) : null;
  // SW1: the scalp horizon's counterfactual is read as the live quorum is: the cap first, then the STRATEGY card out and its
  // weight to the TF rooms (the record's weights stay the cap's own, before the redistribution).
  const quorumSW = (c) => quorumOf(withoutStrategyWitness(c), { now, analytics });
  const scalpRecord = !witnesses?.cards && scalpWeights !== "off" ? scalpHorizonRecord(cards0, { mode: scalpWeights, scalp, thresholds, quorum: cardsM === cards0 ? quorumNoAl : quorumSW(cards0), quorumWith: quorumSW }) : null;
  const market = witnesses?.market ?? marketContextOf(loaded, quorum, now, { macroLean: macroCardLean(cards) });
  const withMarket = { ...inputs, market };
  // RM1b: the corridors of the last hour's decisions, read by runDecisionEngine only while ROOM_BREAKOUT_WAIVE is in force.
  const roomCorridors = loaded?.room_corridors ?? null;
  // WORN_ZONE_OBSTACLE_MODE "on" (src/worn-zone-obstacle.mjs): the strategy with the trend exemption's sides marked from
  // this quorum (a side's weighted share at least 0.70); the strategy itself under "off" and "record".
  const strategyG = withQuorum(strategy, quorum);
  const guards = { long: guardrailsFor(1, { cards, quorum, strategy: strategyG, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }), short: guardrailsFor(-1, { cards, quorum, strategy: strategyG, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }) };
  // SW3 3b-2 (TC_STRATEGY_MODE, src/tc-strategy.mjs): the clusters the strategy arm's pick reads (engine-internal, with
  // prices; a symbol key, so never in the record or JSON). Off: none.
  // A shadow pass (witnesses given) reads the clusters only under "on"; under "record" only the live pass stamps.
  if (!witnesses || tcStrategyMode(env) === "on") { const ctx = strategyClustersOf({ strategy, context, env, now }); if (ctx) guards[TC_STRATEGY_CTX] = ctx; }
  // KEY_LEVEL_SET record (src/key-level-set.mjs): the shadow arm's guardrails, the same checks on the strategy with the
  // filtered set in force (its would-be D2 plan); read only by buildDecisionRecord's decision.key_level_set. MS2's shadow
  // pass (witnesses given) computes none.
  // A second arm (smc_ict_confluence, src/key-level-confluence.mjs): the same checks with the confluence in force. Each
  // arm reads the live WORN_ZONE_OBSTACLE_MODE through withQuorum, as the live guardrails do.
  let klsShadow = null, klsShadowC = null;
  if (!witnesses?.cards && strategy?.key_level_set?.mode === "record" && strategy.key_level_set.reading) {
    const armOf = (s) => { const q = withQuorum(s, quorum); return { long: guardrailsFor(1, { cards, quorum, strategy: q, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }), short: guardrailsFor(-1, { cards, quorum, strategy: q, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }) }; };
    try { klsShadow = armOf({ ...strategy, key_levels: strategy.key_level_set.reading, plan: strategy.key_level_set.plan ?? null, key_level_set: { mode: "smc_ict" } }); } catch { klsShadow = null; }
    const c = strategy.key_level_set.confluence;
    if (c?.reading) {
      try { klsShadowC = armOf({ ...strategy, key_levels: c.reading, plan: c.plan ?? null, key_level_set: { mode: "smc_ict_confluence" } }); } catch { klsShadowC = null; }
    }
  }
  // KEY_LEVEL_SET record / algo_labs (src/kls-algo-labs.mjs): each side's guardrail plan's Algo Labs TP1, R and ATR only.
  // algo_labs: the pick the plan carries (planForDirection made it); record: the pick computed on today's plan, which stays
  // as it is. For decision.key_level_set.algo_labs only; MS2's shadow pass computes none.
  let klsAlStamp = null;
  const klsMode = strategy?.key_level_set?.mode;
  if (!witnesses?.cards && (klsMode === "record" || klsMode === "algo_labs") && strategy.key_level_set.algo_labs) {
    try {
      const carry = strategy.key_level_set.algo_labs;
      const side = (dir, g) => (g?.plan ? klsAlPlan(g.plan, dir, carry, { tp1MinR: carry.tp1_min_r, atrH1: strategy.atr_h1 }).stamp : null);
      klsAlStamp = klsAlRecord({ mode: klsMode, carry, sides: { long: side(1, guards.long), short: side(-1, guards.short) } });
    } catch { klsAlStamp = null; }
  }
  // WORN_ZONE_OBSTACLE_MODE record (src/worn-zone-obstacle.mjs): each side's guardrails as "on" would decide them (a worn
  // zone no obstacle), for decision.worn_zone_obstacle's flips only; nothing else reads them. Absent under "off" and "on".
  // Two arms: "on" in full (with the trend exemption) and the worn rule alone, so each flip carries its reason.
  let wzShadow = null;
  if (!witnesses?.cards && strategy?.worn_zone_obstacle?.mode === "record") {
    const on = { ...strategy, worn_zone_obstacle: { ...strategy.worn_zone_obstacle, mode: "on" } };
    const arm = (s) => ({ long: guardrailsFor(1, { cards, quorum, strategy: s, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }), short: guardrailsFor(-1, { cards, quorum, strategy: s, inputs: withMarket, macro, now, env: effectiveEnv, roomCorridors }) });
    try { const full = withQuorum(on, quorum); wzShadow = { ...arm(full), worn: arm(withQuorum(on, quorum, { exempt: false })), trend_exempt: full.worn_zone_obstacle.trend_exempt }; } catch { wzShadow = null; }
  }
  // MT5 fallback (owner 2026-11-11: trade as usual): the decision stands on the broker's bars while
  // TradingView is down; news and the macro series are stale, which the council should weigh.
  // TV-exit #2: no caution on "mt5" (the feed bridge serves, the usual venue); the degraded "mt5_executor" says so.
  const feedCaution = inputs?.m5Feed === "mt5_fallback" ? MT5_FALLBACK_CAUTION : inputs?.m5Feed === "mt5_executor" ? MT5_EXECUTOR_CAUTION : null;
  if (feedCaution) for (const g of [guards.long, guards.short]) g.cautions = [...g.cautions, feedCaution];
  // AMD_MANIPULATION_GUARD_MODE "on" (RFC1 Cell C): the check on both sides; while the rule is active no side is allowed.
  // "record" and "off" add nothing here (the record's amd_guard is written by buildDecisionRecord).
  // AMD_GUARD_SCOPE (read in "on" only): "all" is the rule as it has been (one check, both sides); "trend" lets the side
  // with the strategy's trend through, noted only (zone_ahead's rule, src/amd-guard.mjs amdGuardSideChecks).
  const amdOn = amdGuardMode === "on" ? amdGuardSideChecks(amdAnalysis, { scope: amdGuardScope(env), trend: strategy?.trend ?? null }) : null;
  if (amdOn) {
    for (const [g, c] of [[guards.long, amdOn.long], [guards.short, amdOn.short]]) { g.checks = [...g.checks, c]; if (!c.pass) g.allowed = false; }
  }
  // AMD_CORROBORATION_MODE "on": the counter-absorption caution on its side, for the council. "record" keeps it out of
  // the council's evidence (buildDecisionRecord adds it to the recorded cautions only).
  if (amdSides && amdCorrMode === "on") {
    const fp = footprintStatusOf(inputs?.m15Snapshot ?? null);
    for (const [dir, g] of [[1, guards.long], [-1, guards.short]]) { const c = counterAbsorptionCaution(dir, amdSides, fp); if (c) g.cautions = [...g.cautions, c]; }
  }
  // ICT_SETUP_MODE "on": a side against a live ICT setup carries an explicit caution, a side with it a confluence note
  // (evidence for the council, never a block). "record" and "off" add nothing here.
  if (ictMode === "on" && ictAnalysis) {
    for (const [dir, g] of [[1, guards.long], [-1, guards.short]]) {
      const c = ictConflictCaution(dir, ictAnalysis), n = ictConfluenceNote(dir, ictAnalysis);
      if (c) g.cautions = [...g.cautions, c];
      if (n) g.supports = [...(g.supports ?? []), n];
    }
  }
  // PR-H2 HARMONIC_NAV_MODE "on" (src/harmonic-nav.mjs): the navigator informs and never blocks. A side trading into a
  // gated harmonic reversal zone nearer than the R it needs carries one caution; a side with a confirmed gated reversal
  // (not at T2) one support line, both for the council. "record" and "off" add nothing here (runDecisionEngine stamps
  // decision.harmonic_nav). No check is added or changed.
  if (harmonicNavMode(env) === "on" && inputs?.harmonicNav) {
    for (const [dir, g] of [[1, guards.long], [-1, guards.short]]) {
      const reading = navSide(dir, inputs.harmonicNav, g.plan, { atrH1: strategy?.atr_h1 ?? null });
      const c = navCaution(reading), n = navSupport(reading);
      if (c) g.cautions = [...g.cautions, c];
      if (n) g.supports = [...(g.supports ?? []), n];
    }
  }
  // PR-H5 HARMONIC_1M_PRZ_MODE "on" (src/harmonic-1m-prz.mjs): the 1m harmonic PRZ informs and never blocks, as the
  // navigator does. A side trading into a live gated 1m reversal zone nearer than the R it needs carries one caution; a
  // side with a fresh confirmed gated 1m reversal (not at T2) one support line, both for the council. "record" and "off"
  // add nothing here (runDecisionEngine stamps decision.harmonic_1m). No check is added or changed.
  if (harmonic1mPrzMode(env) === "on" && inputs?.harmonic1m?.mode === "on") {
    for (const [dir, g] of [[1, guards.long], [-1, guards.short]]) {
      const reading = h1mSide(dir, inputs.harmonic1m, g.plan, { atrH1: strategy?.atr_h1 ?? null });
      const c = h1mCaution(reading), n = h1mSupport(reading);
      if (c) g.cautions = [...g.cautions, c];
      if (n) g.supports = [...(g.supports ?? []), n];
    }
  }
  // Z2b: the execution copies, made here after the consensus, the agents' confidence inputs and the quorum (they read
  // `plans` as they are); the guardrails' own plan was aimed in guardrailsFor. Inert: the plans themselves.
  const aimed = (dir, g) => aimedAgentPlans(dir > 0 ? plans.long : plans.short, dir, { strategy: strategyG, aim: g.zone_aim ?? null, keyZone, passes });
  guards.long.plans = aimed(1, guards.long); guards.short.plans = aimed(-1, guards.short);
  // WORN_ZONE_OBSTACLE_MODE "on", a trend-exempt side: the agents' plans were built before the quorum, so their recorded
  // opposing zone is read again with the side's exemption (the strategy pick's zone rule reads it). Other sides as built.
  for (const [dir, key] of [[1, "long"], [-1, "short"]]) {
    if (!trendExempt(strategyG, dir) || !guards[key].plans) continue;
    const skip = zoneSkip(strategyG, dir);
    guards[key].plans = Object.fromEntries(Object.entries(guards[key].plans).map(([id, a]) => [id, a?.plan ? { ...a, plan: withZoneAhead(a.plan, strategyG, dir, { skip }) } : a]));
  }
  if (keyZone) { guards.long.tp1_min_r = tp1MinR; guards.short.tp1_min_r = tp1MinR; }
  // Execution per the strategy agents (owner 2026-11-16, docs/RFC_STRATEGY_EXECUTION.md): the trade only from an
  // agent that speaks on the decision's side, and each live agent's confidence on both sides at this 15m close.
  guards.strategy_execution = strategyExecutionEnabled(env);
  guards.consensus = consensus;
  // FP1: the fresh plans and the mode, for the decision record (decision.fresh_plans, on a side the guardrails allow);
  // a decision without a fresh plan records nothing new (its record is as before, byte for byte).
  if (fresh && (Object.keys(fresh.long ?? {}).length || Object.keys(fresh.short ?? {}).length)) { guards.fresh = fresh; guards.fresh_mode = freshMode; }
  // SV1b (src/agent-veto.mjs): the two-sided veto rule, only when it is in force (runDecisionEngine resolves it into env).
  if (agentVetoRuleOf(env) === "two_sided") guards.veto_rule = "two_sided";
  try { guards.agent_confidence = agentConfidences(plans, { score: quorum.score, records: agentRecords, passes, statuses }); } catch { guards.agent_confidence = null; }
  // The Projection Agent's reading of the price action, for the council's choice of strategy.
  let priceAction = [];
  try { priceAction = priceActionReading(strategy?.key_levels?.patterns, inputs.patternCalibration ?? null); } catch { priceAction = []; }
  guards.price_action = priceAction;
  // Lens B (RFC §5.2): each side's sweep reading for the council, only while the lens is on; never a plan.
  const liq = liquidityEvidence(loaded?.liquidity ?? null, now);
  if (liq) { guards.long.liquidity = { sweep: liq.sweepFor("BUY"), lens_weight: liq.weight }; guards.short.liquidity = { sweep: liq.sweepFor("SELL"), lens_weight: liq.weight }; }
  const pos = cards.find((c) => c.key === "POSITIONING") ?? null;
  const miz = cards.find((c) => c.key === "MIZAN") ?? null;
  // B15: lens B's LIQUIDITY card, for the council's view only. It joins neither `cards` (the quorum, the guardrails, the
  // power, pickStrategy, decision.witnesses) nor the witness weights; quorum_with_liquidity is what the quorum would read
  // with it, informational only. LIQUIDITY_WITNESS = "off": no card and no `liquidity` here.
  const liqCard = liquidityWitnessEnabled(env) ? liquidityCard(loaded?.liquidity ?? null, cards, { now }) : null;
  // Track A PR 9: the open session's opening range for the council (src/opening-range.mjs), while orb_breakout is on.
  const sessionRange = orbMode(env) === "on" ? sessionRangeReading(inputs.m15Bars ?? [], { atr: strategy?.atr_h1 ?? null, events: inputs.calendar?.events ?? [] }) : null;
  const amdSummary = amdState ? amdReading(amdState) : null;
  // SW3 3b-3 (TC_PM_MODE, src/tc-pm.mjs): the clusters of n >= 2 as the Position Manager's management levels (the feed's
  // scale), only on the live pass and while the mode is not off.
  const pmLevels = !witnesses && tcPmMode(env) !== "off" ? pmConfluenceLevelsOf({ strategy, context, now }) : null;
  return { cards, quorum, guards, market, ...(pmLevels ? { confluence_levels: pmLevels } : {}), ...(scalpRecord ? { scalp_weights: scalpRecord } : {}), ...(keyLevelsConf ? { key_levels_confluence: keyLevelsConf } : {}), witness_weights: { ...activeWitnessWeights(effectiveEnv) }, witness_weights_source: source, witness_weights_id: tuned?.id ?? null,
    ...(sessionRange ? { session_range: sessionRange } : {}),
    ...(amdSummary ? { amd: amdSummary } : {}),
    // PR-RFC2a: what buildDecisionRecord stamps (decision.amd_guard, decision.amd_corroboration); absent while off.
    ...(amdGuardMode !== "off" ? { amd_guard: { mode: amdGuardMode, analysis: amdAnalysis, ...(amdOn ? { scope: amdOn.scope, trend_lean: amdOn.trend_lean, exempt: amdOn.exempt } : {}) } } : {}),
    // KEY_LEVEL_SET record and smc_ict: what buildDecisionRecord stamps (decision.key_level_set); absent under "all".
    ...(strategy?.key_level_set ? { key_level_set: { mode: strategy.key_level_set.mode, summary: strategy.key_level_set.summary ?? null, plan: strategy.key_level_set.plan ?? null, shadow: klsShadow,
      ...(strategy.key_level_set.confluence ? { confluence: { zones: strategy.key_level_set.confluence.zones ?? null, plan: strategy.key_level_set.confluence.plan ?? null, shadow: klsShadowC } } : {}),
      ...(strategy.key_level_set.mode === "smc_ict_confluence" ? { confluence: { zones: strategy.key_level_set.confluence_zones ?? null } } : {}),
      ...(klsAlStamp ? { algo_labs: klsAlStamp } : {}) } } : {}),
    // WORN_ZONE_OBSTACLE_MODE record and on: the worn counts and, under record, the shadow guardrails (buildDecisionRecord).
    ...(strategy?.worn_zone_obstacle ? { worn_zone_obstacle: { mode: strategy.worn_zone_obstacle.mode, counts: wornCounts(strategy), shadow: wzShadow, trend_exempt: strategyG?.worn_zone_obstacle?.trend_exempt ?? wzShadow?.trend_exempt ?? null } } : {}),
    // MSS_WITNESS_MODE record and on: what buildDecisionRecord stamps (decision.mss_witness); absent while off.
    ...(mssQuorums ? { mss_witness: { mode: mssMode, reading: mssRead, actual: mssQuorums.actual, with: mssQuorums.with } } : {}),
    // AL_INTEGRATION witness record and on: what buildDecisionRecord stamps (decision.al_witness); absent while off.
    ...(alQuorums ? { al_witness: { mode: alMode, reading: alRead, card: alCard ? ((alMode === "on" ? cards : withAlWitness(cards, alCard)).find((c) => c.key === alCard.key) ?? alCard) : null, without: alQuorums.without, with: alQuorums.with } } : {}),
    // QUORUM_DISCOUNT_MODE record and on: what buildDecisionRecord stamps (decision.quorum_discount); absent while off.
    ...(qdQuorums ? { quorum_discount: { mode: qdMode, factors: qdFactors, cards: qdCards, today: qdQuorums.today, on: qdQuorums.on } } : {}),
    ...(debiasStats ? { debias_quorum: { mode: debiasMode, stats: debiasStats, quorum_raw: quorumRawPreDebias, quorum_debiased: quorumDebiased } } : {}),
    // ICT_SETUP_MODE record and on: what buildDecisionRecord stamps (decision.ict_setup); absent while off.
    ...(ictMode !== "off" ? { ict_setup: { mode: ictMode, analysis: ictAnalysis } } : {}),
    ...(amdSides ? { amd_corroboration: { mode: amdCorrMode, corroboration: amdCorr, footprint_status: footprintStatusOf(inputs?.m15Snapshot ?? null), distribution: amdDistribution, dropped: amdDropped } } : {}),
    ...(pos ? { positioning: { weight: pos.weight, source: loaded.positioning.knobs?.weight_source ?? null, mode: loaded.positioning.knobs?.mode ?? null, lean: pos.lean, stale: pos.stale } } : {}),
    ...(miz ? { mizan: { weight: miz.weight, source: loaded.mizan.knobs?.weight_source ?? null, mode: loaded.mizan.knobs?.mode ?? null, lean: miz.lean, stale: miz.stale, identity_pinned: loaded.mizan.knobs?.identity_pinned ?? null, parity_running: loaded.mizan.knobs?.parity_running ?? null } }
      // Without a card (weight 0) the record still says why once the witness could vote (the owner's before-parity switch on,
      // or parity approved): the gate in force, the pin and whether the parity group runs. Awaiting parity (the default)
      // adds nothing, so the record stays byte for byte as before.
      : loaded?.mizan?.knobs && loaded.mizan.knobs.weight_source !== "awaiting_parity" ? { mizan: { weight: 0, source: loaded.mizan.knobs.weight_source ?? null, mode: loaded.mizan.knobs.mode ?? null, lean: null, stale: null, identity_pinned: loaded.mizan.knobs.identity_pinned ?? null, parity_running: loaded.mizan.knobs.parity_running ?? null } } : {}),
    ...(liqCard ? { liquidity: { card: liqCard, quorum_with_liquidity: liquidityQuorum(cards, liqCard, { now, analytics, env: effectiveEnv }) } } : {}) };
}

// ---------------------------------------------------------------- B15: LIQUIDITY, lens B's council-only card

/**
 * The LIQUIDITY card's rule (B15): its weight is `share` x lens B's council weight in force (liquidity.council_weight_<mode>
 * as lensKnobs gives it: Aether's value or the anchor, held at the anchor while the baseline is insufficient), at most
 * `cap`; its lean is 0 or +-`lean`. Council only: it never counts in the quorum and has no witness-weighting or
 * witness-tuning key.
 */
export const LIQUIDITY_WITNESS = Object.freeze({ share: 0.1, cap: 0.06, lean: 0.6 });
/** The council's sentence for the card, only when the evidence carries it. */
export const LIQUIDITY_PROMPT = "LIQUIDITY is lens B's council-only card from the broker's own tick volume: it leans only on a reclaimed sweep on a volume spike in the last 15 minutes (a sell-side sweep bullish, a buy-side one bearish) and only when another counting witness already leans the same way, else its lean is 0. counts is false: it is outside the quorum and the guardrails, it never creates a plan or a side, and it carries a small weight; weigh it as confirmation at most.";
/** The card is on unless LIQUIDITY_WITNESS is "off" (then no card, no decision.liquidity, and the council's prompt as before). */
export function liquidityWitnessEnabled(env) { return String(env?.LIQUIDITY_WITNESS ?? "on").trim().toLowerCase() !== "off"; }
/** Pure: the card's weight, min(cap, share x lens B's council weight), or null without a weight. */
export function liquidityCardWeight(councilWeight) {
  const w = Number(councilWeight);
  return typeof councilWeight === "number" && Number.isFinite(w) && w >= 0 ? r4(Math.min(LIQUIDITY_WITNESS.cap, LIQUIDITY_WITNESS.share * w)) : null;
}

/**
 * Pure: lens B's LIQUIDITY card (B15), or null: none while lens B is off, floored (lensKnobs active false) or its state is
 * stale or unavailable (liquidityEvidence: LIQUIDITY_STATE_FRESH_MS), or its weight is 0. The lean is +-0.6 only from a
 * reclaimed sweep at most SWEEP_WITH_MAX_AGE_MIN (15) minutes old at `now` (the facts' age plus the state's, sweepFor's
 * rule) when another counting card (`cards`: available, fresh, a lean) leans the same way (|lean| >= LEAN); otherwise 0.
 * No price: its summary is words and minutes; the sweep is named by its side only.
 */
export function liquidityCard(liquidity, cards = [], { now = Date.now() } = {}) {
  const ev = liquidityEvidence(liquidity, now);
  if (!ev) return null;
  const st = liquidity.state, k = liquidity.knobs;
  const weight = liquidityCardWeight(k.weight);
  if (!(weight > 0)) return null;
  const s = st.facts.sweep ?? null;
  const age = s && isNum(s.age_min) ? s.age_min + Math.max(0, Math.round((now - Number(st.at_ms)) / 60_000)) : null;
  const facts = s && s.reclaimed === true && age != null ? { sweep: { ...s, age_min: age } } : null;
  const dir = facts && sweepFor(facts, "BUY") === "sweep_with" ? 1 : facts && sweepFor(facts, "SELL") === "sweep_with" ? -1 : 0;
  const agreeing = dir ? (cards || []).filter((c) => c?.key !== "LIQUIDITY" && c.available && !c.stale && isNum(c.lean) && dir * c.lean >= LEAN) : [];
  const lean = agreeing.length ? dir * LIQUIDITY_WITNESS.lean : 0;
  const reason = !s ? "no_sweep" : s.reclaimed !== true ? "not_reclaimed" : !dir ? (age != null && age > SWEEP_WITH_MAX_AGE_MIN ? "sweep_stale" : "no_sweep") : agreeing.length ? "sweep_with_agreeing_witness" : "no_agreeing_witness";
  const sideText = (x) => (x === "buy_side" ? "buy-side" : "sell-side");
  const names = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0]);
  const way = dir > 0 ? "bullish" : "bearish";
  const summary = (reason === "sweep_with_agreeing_witness" ? `A reclaimed ${sideText(s.side)} sweep on a tick-volume spike ${age} minutes ago on the broker's own bars, and ${names(agreeing.map((c) => c.label ?? c.key))} ${agreeing.length > 1 ? "lean" : "leans"} ${way} too: it leans ${way}.`
    : reason === "no_agreeing_witness" ? `A reclaimed ${sideText(s.side)} sweep on a tick-volume spike ${age} minutes ago on the broker's own bars, but no counting witness leans ${way}: no lean.`
    : reason === "sweep_stale" ? "The last reclaimed sweep on the broker's tick volume is more than 15 minutes old: no lean."
    : reason === "not_reclaimed" ? "The last sweep on the broker's tick volume did not close back inside: no lean."
    : "No reclaimed sweep on the broker's tick volume in the last 15 minutes: no lean.") + " Council only: it never counts in the quorum.";
  return {
    key: "LIQUIDITY", label: "Liquidity", role: "the broker's tick-volume sweeps, council only", weight, counts: false,
    available: true, stale: false, lean, side: sideOf(lean), decision: null, confidence: null, summary, at: null,
    at_ms: Number(st.at_ms), sweep: dir ? s.side : null, sweep_age_min: dir ? age : null, lean_reason: reason,
    agreeing: agreeing.map((c) => c.key), lens_weight: k.weight, mode: k.mode ?? null
  };
}

/** Pure: the cards unchanged plus lens B's card (B15), for the council's view only; without a card, the cards themselves. */
export function withLiquidity(cards, card) {
  return card ? [...(cards || []), card] : cards;
}

/**
 * Pure: quorum_with_liquidity (B15): what the quorum would read with the card added at its weight, and whether each
 * side's quorum check (guardrailsFor's rule at the mode's thresholds) would then hold. Informational: no gate reads it.
 */
export function liquidityQuorum(cards, card, { now = Date.now(), analytics = null, env = null } = {}) {
  const q = quorumOf(withLiquidity(cards, card), { now, analytics });
  const t = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS);
  const met = (dir) => {
    const share = dir > 0 ? q.long_share : q.short_share, opposing = dir > 0 ? q.short_share : q.long_share;
    return share > t.quorum_min || (dir * (q.score ?? 0) >= t.lean && share > opposing);
  };
  const long = met(1), short = met(-1);
  return { score: q.score, bias: q.bias, long_share: q.long_share, short_share: q.short_share, neutral_share: q.neutral_share, witnesses: q.witnesses, weight: q.weight, share_needed_above: q.share_needed_above, quorum_min: t.quorum_min, long_met: long, short_met: short, met: long || short };
}

// ---------------------------------------------------------------- MS2: the shadow modes

/**
 * Pure (MS2, 2026-11-23): the deterministic part of this decision for every mode that is not in force, with the live
 * decision's witnesses (cards, quorum, market) and the live council's answer; no model call, no room, no price in a room.
 * For each mode m: m's geometry (the scalp flag and SCALP_TARGET "nearest", under TP1-KZ), m's thresholds
 * (modeThresholds(m, knobs): quorum_min, min_rrr, lean), m's room (`rooms[m]`), m's vetoes, m's reward gate on each
 * agent's plan (agentPlanPasses) and so m's speakers and agent selection; then decide() exactly as the live decision:
 *   the side   the council's BUY or SELL (the one it wanted, even when the live gates overruled it); on the council's
 *              WAIT, the side m's guardrails allow, unless the live guardrails allowed it too (the council saw that
 *              side open and chose to wait: its judgement stands); both open: the quorum's lean; without a valid
 *              answer, the deterministic fallback (the strategy engine's decision and confidence), as live;
 *   the rest   the council's confidence, entry type, target and strategy, through m's guardrails, the confidence floor,
 *              the agents' lean, the strategy arm and pickStrategy.
 * Range trades only while the 1H regime ranges and only from the range strategies (RANGE_GATED_AGENTS): the others'
 * plans are not offered, and a trade by another agent is WAIT. Returns [{ mode, stance, agent, plans, trade, reason }]
 * (`plans`: the decided side's agent plans as the record keeps them; range: the range strategies' only).
 */
export function shadowModeDecisions({ loaded, assessment, council = null, env = null, now = Date.now(), analytics = null, witnessWeights = null, agentRecords = null, rooms = {}, preGates = null }) {
  const live = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS).mode;
  const answer = council?.answer ?? null;
  const witnesses = { cards: assessment.cards, quorum: assessment.quorum, market: assessment.market };
  const out = [];
  for (const m of TRADING_MODES_LIST) {
    if (m === live) continue;
    if (m === "range" && !isRanging(loaded?.regime ?? null)) { out.push({ mode: m, stance: "WAIT", agent: null, plans: null, trade: null, reason: "range_breakout" }); continue; }
    const envM = { ...env, TRADING_MODE: m, ...(isNum(rooms?.[m]) ? { ROOM_CORRIDOR_ATR: rooms[m] } : {}) };
    const a = assess(loaded, { now, env: envM, analytics, witnessWeights, agentRecords, witnesses });
    if (assessment.guards?.arms) a.guards.arms = assessment.guards.arms;
    // PRE_COUNCIL_GATES_MODE "on": the live decision's side-independent holds (kill, pause, blackout) hold every mode too.
    if (preGates) a.guards = withPreGateChecks(a.guards, preGates, "on");
    const onlyRange = (plans) => Object.fromEntries(Object.entries(plans || {}).filter(([id]) => RANGE_GATED_AGENTS.includes(id)));
    if (m === "range") {
      a.guards.long.plans = onlyRange(a.guards.long.plans); a.guards.short.plans = onlyRange(a.guards.short.plans);
      if (a.guards.consensus) a.guards.consensus = { ...a.guards.consensus, long: (a.guards.consensus.long || []).filter((x) => RANGE_GATED_AGENTS.includes(x.id)), short: (a.guards.consensus.short || []).filter((x) => RANGE_GATED_AGENTS.includes(x.id)) };
    }
    let asked = null;
    if (answer) {
      let stance = answer.stance;
      if (stance !== "BUY" && stance !== "SELL") {
        const open = [[1, a.guards.long, assessment.guards.long], [-1, a.guards.short, assessment.guards.short]].filter(([, g, lg]) => g.allowed && !lg.allowed).map(([dir]) => dir);
        const dir = open.length === 1 ? open[0] : open.length === 2 ? Math.sign(assessment.quorum?.score ?? 0) : 0;
        stance = stanceOf(dir);
      }
      asked = { ...answer, stance };
    }
    const d = decide({ answer: asked, guards: a.guards, strategy: loaded?.strategy ?? null, quorum: assessment.quorum, minConfidence: minConfidenceOf(env), ...(substituteGateMode(env) === "on" ? { substituteGateOn: true } : {}) });
    let stance = d.stance, reason = d.overruled ? d.overruled.failed.map((f) => f.check).join(",") : null;
    const agent = d.trade ? (d.trade.agent ?? d.trade.strategy ?? DEFAULT_AGENT) : null;
    if (m === "range" && d.trade && !RANGE_GATED_AGENTS.includes(agent)) { stance = "WAIT"; reason = "range_mode_agent"; }
    const trading = stance === "BUY" || stance === "SELL";
    const side = stance === "BUY" ? "long" : "short";
    out.push({
      mode: m, stance, agent: trading ? agent : null,
      plans: trading ? (strategyPlansOf(a.guards)?.[side] ?? {}) : null,
      // Z0: the trade's zone words and opposing zone ahead ride along when the zones are typed, as on the live record.
      trade: trading ? { entry: d.trade.entry, stop: d.trade.stop, tp: d.trade.tp, action: d.trade.action, at_level: d.trade.at_level === true, ...(d.trade.zone_types ? { zone_types: d.trade.zone_types } : {}), ...(d.trade.opposing_ahead ? { opposing_ahead: d.trade.opposing_ahead } : {}), ...(d.trade.zone_rules ? { zone_rules: d.trade.zone_rules } : {}) } : null,
      reason
    });
  }
  return out;
}

/**
 * Pure: the cards with lens A's POSITIONING witness (RFC §3.4) at `positioning.knobs.weight`, the others scaled by
 * 1 - w (addWitness's rule), so the weights still sum to one. Without the lens (off, no report) the cards are as they are.
 */
export function withPositioning(cards, positioning) {
  const k = positioning?.knobs;
  const w = Number(k?.weight);
  if (!positioning?.facts || k?.enabled !== true || !(w > 0 && w < 1)) return cards;
  const card = positioningCard(positioning.facts, { weight: w, knobs: k });
  return [...cards.map((c) => ({ ...c, weight: isNum(c.weight) ? r4(c.weight * (1 - w)) : c.weight })), card];
}
/**
 * Pure (MZ1 / B26): adds the MIZAN witness card at `mizan.knobs.weight`, scaling every other witness by `1 - w`.
 * Absent while `mizan.knobs.active` is false (e.g. awaiting parity or floored).
 */
export function withMizanWitness(cards, mizan) {
  const k = mizan?.knobs;
  const w = Number(k?.weight);
  if (!mizan?.reading || k?.active !== true || !(w > 0 && w < 1)) return cards;
  const card = mizanCard(mizan.reading, { weight: w, knobs: k });
  return [...cards.map((c) => ({ ...c, weight: isNum(c.weight) ? r4(c.weight * (1 - w)) : c.weight })), card];
}
const r4 = (v) => Math.round(v * 10000) / 10000;

/** Pure: lens B's evidence for the council (on, fresh, available), or null. */
export function liquidityEvidence(liquidity, now = Date.now()) {
  const st = liquidity?.state, k = liquidity?.knobs;
  if (!k?.active || !st?.facts?.available || !(now - Number(st.at_ms) <= LIQUIDITY_STATE_FRESH_MS)) return null;
  return { weight: k.weight, sweepFor: (side) => (sweepFor(st.facts, side) ?? null) };
}

/** Pure: both sides' agent plans as the record keeps them ({ long: { id: { status, entry, stop, ... } }, short }), or null without any. */
export function strategyPlansOf(guards) {
  // Z2b: a plan's zone_rules ride along (record only; MS2's shadow rows keep them as recorded).
  const side = (g) => Object.fromEntries(Object.entries(g?.plans || {}).map(([id, a]) => [id, { status: a.status, ...slimPlan(a.plan), ...(a.plan?.zone_rules ? { zone_rules: a.plan.zone_rules } : {}) }]));
  const long = side(guards?.long), short = side(guards?.short);
  return Object.keys(long).length || Object.keys(short).length ? { long, short } : null;
}

/** The first target's note when no key level lies ahead (src/strategy-engine.mjs tradeLevels). */
export const TP1_PROJECTION = "a 2R projection";
export const KEY_LEVELS_KEPT = 12;
/**
 * Pure: the Key Level Agent's candidate (and qualified) zones nearest to price ({ low, high }, lowest first), or []. Z0:
 * the recorded set of src/zone-types.mjs aroundSet (the same rule), which adds zone_type, zone_strength, zone_freshness
 * and zone_rank beside low and high when the zones are typed (KEY_LEVEL_ZONE_TYPES on); zoneAhead reads only this set.
 */
export function keyLevelsAround(strategy, n = KEY_LEVELS_KEPT) {
  return aroundSet(strategy?.key_levels?.zones, strategy?.price, n);
}

/**
 * Pure (Z6): the decision's supply and demand box levels while SD_LEVELS is "record" or "signal" (the strategy's
 * key_levels.sd_levels and sd_levels_mode, src/zone-types.mjs sdLevels), and opposing_ahead_sd: each side's guardrail plan
 * measured by zoneAhead over the recorded set and the decisive sd levels, a counterfactual only (the guardrails' own
 * zone_ahead keeps reading the recorded set). {} while SD_LEVELS is "off": the record as before.
 */
export function sdRecordOf(strategy, guards) {
  const kl = strategy?.key_levels;
  if (!Array.isArray(kl?.sd_levels) || (kl.sd_levels_mode !== "record" && kl.sd_levels_mode !== "signal")) return {};
  const around = keyLevelsAround(strategy);
  const side = (g, dir) => (g?.plan ? zoneAheadSd(g.plan, around, kl.sd_levels, { dir, atrH1: strategy.atr_h1, trend: strategy.trend ?? null }) : null);
  const oa = { long: side(guards?.long, 1), short: side(guards?.short, -1) };
  return { sd_levels: kl.sd_levels, sd_levels_mode: kl.sd_levels_mode, ...(oa.long || oa.short ? { opposing_ahead_sd: oa } : {}) };
}

/**
 * Pure (Z2): decision.zone_blocked, when zone_ahead is a side's only failing check: { side, agent, plan (slim),
 * opposing_ahead }, the guardrails' plan (the default agent's). The side the decision wanted first, else long, then short.
 */
export function zoneBlockedOf(guards, d = null) {
  const only = (g) => Array.isArray(g?.checks) && g.checks.some((c) => c.id === "zone_ahead" && !c.pass) && g.checks.every((c) => c.pass || c.id === "zone_ahead");
  const wanted = dirOf(d?.overruled?.wanted ?? null);
  const order = wanted < 0 ? ["short", "long"] : ["long", "short"];
  const side = order.find((k) => only(guards?.[k]) && guards[k].plan);
  if (!side) return null;
  const plan = guards[side].plan;
  return { side, agent: DEFAULT_AGENT, plan: slimPlan(plan), opposing_ahead: plan.opposing_ahead ?? null };
}

/** Pure: the whole decision record from the loaded inputs, their assessment and the council's result (or null). */
/** The model advice the council was given (kept on the decision record), or null. */
const modelAdviceOf = (council) => (council?.model_advice && typeof council.model_advice === "object" ? council.model_advice : null);

/** The closed 15m bars the ratio's range covers (CDG measurement, orchestrator 2026-11-25). */
export const ATR_RANGE_BARS = 16;
/**
 * Pure, a measurement only (CDG, orchestrator ruling 2026-11-25; nothing reads it for a decision): ATR(14) of the closed
 * 15m bars (pineAtr, the Pine RMA, over the decision's own 15m feed series) divided by the high - low of the last
 * ATR_RANGE_BARS (16) closed 15m bars, 3 places. A bar is closed when its close_time is at or before the decision's
 * bar close. Null with fewer than 16 closed bars, no ATR or no range. A ratio, never a price.
 */
export function atrRangeRatio(bars, barClose) {
  const closeMs = Date.parse(String(barClose ?? ""));
  const ok = (b) => isNum(b?.high) && isNum(b?.low) && isNum(b?.close) && b.high >= b.low;
  const closed = (Array.isArray(bars) ? bars : []).filter((b) => ok(b) && (!Number.isFinite(closeMs) || !(Date.parse(String(b.close_time ?? "")) > closeMs)));
  if (closed.length < ATR_RANGE_BARS) return null;
  let atrNow = null;
  try { atrNow = pineAtr(closed, 14).at(-1); } catch { atrNow = null; }
  const last = closed.slice(-ATR_RANGE_BARS);
  const range = Math.max(...last.map((b) => b.high)) - Math.min(...last.map((b) => b.low));
  if (!isNum(atrNow) || !(range > 0)) return null;
  return Math.round((atrNow / range) * 1000) / 1000;
}

/**
 * Pure, record only (AMD_MANIPULATION_GUARD_MODE "on"): for each otherwise-clean side (src/amd-guard.mjs amdCleanSides:
 * held back by the AMD check alone, or let through by its trend scope with no failing check), the trade it would have
 * taken. The decision's own trade when it traded that side (basis "decision"); else decide()'s own selection on a copy
 * of the guards with that side's AMD check lifted: with the council's own answer when it wanted that side ("council";
 * its calibrated confidence, as live, when CONFIDENCE_CALIBRATION_MODE applied one),
 * otherwise as if the council chose the side at the confidence floor with the default entry and target and no strategy
 * preference ("engine_plan"). decide() may still hold it (the agents' lean, the arm, the reward, the SMC block): then no
 * levels, and held_by names the check. Returns { list (price-free), levels: { long?, short? } }. Never changes `decision`.
 */
export function amdCounterfactuals({ guards, strategy = null, quorum, decision, answer = null, exempt = [], minConfidence = MIN_CONFIDENCE, guardConfidence = null, substituteGateOn = false }) {
  const list = [], levels = {};
  for (const { side, kind } of amdCleanSides(guards, exempt)) {
    const stance = side === "long" ? "BUY" : "SELL";
    let t = null, basis = "engine_plan", heldBy = null;
    if (decision?.stance === stance && decision?.trade) { t = decision.trade; basis = "decision"; }
    else {
      const g = guards[side];
      const lifted = { ...guards, [side]: { ...g, allowed: true, checks: g.checks.filter((c) => c.id !== AMD_GUARD_CHECK) } };
      // The council's own answer when it wanted this side (its entry type, target, strategy and confidence).
      const own = answer?.stance === stance;
      if (own) basis = "council";
      try {
        // The council's answer is read as live: its calibrated confidence when CONFIDENCE_CALIBRATION_MODE applied one.
        const gc = { ...(own && isNum(guardConfidence) ? { guardConfidence } : {}), ...(own && substituteGateOn ? { substituteGateOn } : {}) };
        const r = decide({ answer: own ? answer : { stance, bias: side === "long" ? "BULLISH" : "BEARISH", confidence: minConfidence, entry_type: "limit", target: "tp1", strategy: null }, guards: lifted, strategy, quorum, minConfidence, ...gc });
        t = r.trade ?? null;
        heldBy = r.overruled?.failed?.[0]?.check ?? (t ? null : "no_trade");
      } catch { heldBy = "error"; }
    }
    const tp = isNum(t?.tp) ? t.tp : t?.tp1;
    const ok = Boolean(t) && [t.entry, t.stop, tp].every(isNum);
    list.push({ side, kind, basis, trade: ok, agent: ok ? (t.agent ?? null) : null, held_by: ok ? null : heldBy ?? "no_trade" });
    if (ok) levels[side] = { side: stance, action: t.action ?? null, entry: t.entry, stop: t.stop, tp, agent: t.agent ?? null };
  }
  return { list, levels };
}

/**
 * PR-H2 (HARMONIC_NAV_MODE record or on): the navigator's other arm, from the same council answer through decide(), the
 * way MS2 replays a mode. Under "on" the arm is the navigator "off" (no harmonicNav T1/T2 among the key levels, no caution
 * or support); under "record" it is the navigator "on". The strategy is rebuilt from the same inputs with the arm's mode
 * (the T1/T2 key levels change the plans), assess() reuses the live witnesses and quorum, the live strategy arm and the
 * pre-council holds carry over, and the confidence calibration applies as it did live. Caveat: the council's answer was
 * formed on the live arm's evidence, so this arm is a replay, not an independent decision. Returns { arm, stance, trade,
 * differs } (`differs`: the arm's stance or trade differs from the live arm's, both through the same decide()), or null.
 */
export function harmonicNavShadow({ loaded, assessment, council = null, env = null, now = Date.now(), analytics = null, witnessWeights = null, agentRecords = null, preGates = null, calibration = null }) {
  const mode = harmonicNavMode(env);
  const nav = loaded?.inputs?.harmonicNav;
  if (mode === "off" || !nav) return null;
  try {
    const arm = mode === "on" ? "off" : "on";
    const inputs = arm === "off" ? (({ harmonicNav, ...rest }) => rest)(loaded.inputs) : { ...loaded.inputs, harmonicNav: { ...nav, mode: "on" } };
    const strategy = buildStrategy(inputs);
    const envA = { ...env, HARMONIC_NAV_MODE: arm };
    const a = assess({ ...loaded, inputs, strategy }, { now, env: envA, analytics, witnessWeights, agentRecords, witnesses: { cards: assessment.cards, quorum: assessment.quorum, market: assessment.market } });
    if (assessment.guards?.arms) a.guards.arms = assessment.guards.arms;
    if (preGates) a.guards = withPreGateChecks(a.guards, preGates, "on");
    const answer = council?.answer ?? null;
    const cc = calibration && answer && isNum(answer.confidence) ? calibrateFor(calibration.fits, council?.model ?? null, r2(Math.max(0, Math.min(0.95, answer.confidence)))) : null;
    const gc = { ...(cc && calibration.mode === "on" && cc.applies ? { guardConfidence: cc.calibrated } : {}), ...(substituteGateMode(env) === "on" ? { substituteGateOn: true } : {}) };
    const minConfidence = minConfidenceOf(env);
    const d = decide({ answer, guards: a.guards, strategy, quorum: assessment.quorum, minConfidence, ...gc });
    const live = decide({ answer, guards: assessment.guards, strategy: loaded.strategy ?? null, quorum: assessment.quorum, minConfidence, ...gc });
    const tradeOf = (x) => (x.trade ? { side: x.trade.side, entry: x.trade.entry, stop: x.trade.stop, tp: x.trade.tp, action: x.trade.action } : null);
    const trade = tradeOf(d), liveTrade = tradeOf(live);
    return { arm, stance: d.stance, trade, differs: d.stance !== live.stance || JSON.stringify(trade) !== JSON.stringify(liveTrade) };
  } catch {
    return null;
  }
}

/**
 * PR-H5 (HARMONIC_1M_PRZ_MODE record or on): the 1m harmonic PRZ's other arm, exactly as harmonicNavShadow replays the
 * navigator's: under "on" the arm is the 1m PRZ "off" (no 1m levels, no caution or support), under "record" it is "on";
 * the strategy rebuilt from the same inputs with the arm's mode, assess() on the live witnesses and quorum, decide() on the
 * same council answer with the live confidence calibration. A replay, not an independent decision. { arm, stance, trade,
 * differs }, or null.
 */
export function harmonic1mShadow({ loaded, assessment, council = null, env = null, now = Date.now(), analytics = null, witnessWeights = null, agentRecords = null, preGates = null, calibration = null }) {
  const mode = harmonic1mPrzMode(env);
  const h = loaded?.inputs?.harmonic1m;
  if (mode === "off" || !h) return null;
  try {
    const arm = mode === "on" ? "off" : "on";
    const inputs = arm === "off" ? (({ harmonic1m, ...rest }) => rest)(loaded.inputs) : { ...loaded.inputs, harmonic1m: { ...h, mode: "on" } };
    const strategy = buildStrategy(inputs);
    const envA = { ...env, HARMONIC_1M_PRZ_MODE: arm };
    const a = assess({ ...loaded, inputs, strategy }, { now, env: envA, analytics, witnessWeights, agentRecords, witnesses: { cards: assessment.cards, quorum: assessment.quorum, market: assessment.market } });
    if (assessment.guards?.arms) a.guards.arms = assessment.guards.arms;
    if (preGates) a.guards = withPreGateChecks(a.guards, preGates, "on");
    const answer = council?.answer ?? null;
    const cc = calibration && answer && isNum(answer.confidence) ? calibrateFor(calibration.fits, council?.model ?? null, r2(Math.max(0, Math.min(0.95, answer.confidence)))) : null;
    const gc = { ...(cc && calibration.mode === "on" && cc.applies ? { guardConfidence: cc.calibrated } : {}), ...(substituteGateMode(env) === "on" ? { substituteGateOn: true } : {}) };
    const minConfidence = minConfidenceOf(env);
    const d = decide({ answer, guards: a.guards, strategy, quorum: assessment.quorum, minConfidence, ...gc });
    const live = decide({ answer, guards: assessment.guards, strategy: loaded.strategy ?? null, quorum: assessment.quorum, minConfidence, ...gc });
    const tradeOf = (x) => (x.trade ? { side: x.trade.side, entry: x.trade.entry, stop: x.trade.stop, tp: x.trade.tp, action: x.trade.action } : null);
    const trade = tradeOf(d), liveTrade = tradeOf(live);
    return { arm, stance: d.stance, trade, differs: d.stance !== live.stance || JSON.stringify(trade) !== JSON.stringify(liveTrade) };
  } catch {
    return null;
  }
}

export function buildDecisionRecord({ key, barClose, loaded, assessment = null, council = null, previous = null, now = Date.now(), decidedAt = new Date(now).toISOString(), env = null, analytics = null, calibration = null }) {
  const { inputs = {}, strategy = null } = loaded || {};
  const { mode: MODE, quorum_min: MODE_QUORUM_MIN, min_rrr: MODE_MIN_RRR, lean: MODE_LEAN } = modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS);
  const assessed = assessment ?? assess(loaded, { now, env, analytics });
  const { cards, quorum, guards, market } = assessed;
  const answer = council?.answer ?? null;
  // Per-model confidence calibration (src/confidence-calibration.mjs; `calibration` is { mode, fits } unless off): the
  // council's raw confidence, as decide() clamps it, against the model's cached fit. Only "on" with a fit that applies
  // changes the guard; the recorded confidence stays the raw value.
  const cc = calibration && answer && isNum(answer.confidence) ? calibrateFor(calibration.fits, council?.model ?? null, r2(Math.max(0, Math.min(0.95, answer.confidence)))) : null;
  const ccApplied = Boolean(cc && calibration.mode === "on" && cc.applies);
  // COUNCIL_SUBSTITUTE_GATE_MODE (src/substitute-gate.mjs): record stamps the verdict on a council BUY or SELL; on holds it.
  const sgMode = substituteGateMode(env);
  const sgOn = sgMode === "on";
  const d = decide({ answer, guards, strategy, quorum, minConfidence: minConfidenceOf(env), ...(ccApplied ? { guardConfidence: cc.calibrated } : {}), ...(sgOn ? { substituteGateOn: true } : {}) });
  const sgStamp = sgMode !== "off" && answer ? substituteGate({ stance: answer.stance, quorum, confidence: answer.confidence }) : null;
  // PR-RFC2a (src/amd-guard.mjs): the guard's and the corroboration's price-free stamps; absent while their switch is off.
  // MSS_WITNESS_MODE record and on (src/mss-witness.mjs): the per-timeframe readings, the lean and the counterfactual.
  const mw = assessed.mss_witness;
  const mssWitness = mw ? mssWitnessRecord({
    mode: mw.mode, reading: mw.reading, actual: mw.actual, withMss: mw.with, stance: d.stance,
    checks: { long: (guards.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (guards.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) },
    thresholds: { quorum_min: MODE_QUORUM_MIN, lean: MODE_LEAN }
  }) : null;
  // AL_INTEGRATION witness record and on (src/al-witness.mjs): the card, the weight it has or would have, the quorum with
  // and without it, and the replayed stances (the witness tuner's deterministic rule, as decision.mss_witness).
  // QUORUM_DISCOUNT_MODE record and on (src/quorum-discount.mjs): each mapped card's weight today and under on, the quorum and
  // the replayed stance with and without the discounts (would_flip).
  const qd = assessed.quorum_discount;
  const quorumDiscount = qd ? (() => {
    const checks = { long: (guards.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (guards.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) };
    const th = { quorum_min: MODE_QUORUM_MIN, lean: MODE_LEAN };
    const replay = qd.today && qd.on ? { today: replayStance(qd.today, checks, th), on: replayStance(qd.on, checks, th) } : null;
    return quorumDiscountStamp({ mode: qd.mode, factors: qd.factors, cards: qd.cards, today: qd.today, on: qd.on, replay });
  })() : null;
  const aw = assessed.al_witness;
  const alWitness = aw ? (() => {
    const checks = { long: (guards.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (guards.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) };
    const th = { quorum_min: MODE_QUORUM_MIN, lean: MODE_LEAN };
    const replay = aw.card && aw.without && aw.with ? { without: replayStance(aw.without, checks, th).stance, with: replayStance(aw.with, checks, th).stance } : null;
    return alWitnessStamp({ mode: aw.mode, reading: aw.reading, card: aw.card, without: aw.without, withIt: aw.with, replay });
  })() : null;
  // KEY_LEVEL_SET record and smc_ict (src/key-level-set.mjs): the set's counts; under record the shadow arm's replayed stance.
  const kls = assessed.key_level_set ? keyLevelSetRecord({
    mode: assessed.key_level_set.mode, summary: assessed.key_level_set.summary, plan: assessed.key_level_set.plan, quorum, stance: d.stance,
    checks: { long: (guards.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (guards.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) },
    shadowChecks: assessed.key_level_set.shadow ? { long: (assessed.key_level_set.shadow.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (assessed.key_level_set.shadow.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) } : null,
    thresholds: { quorum_min: MODE_QUORUM_MIN, lean: MODE_LEAN },
    // KEY_LEVEL_SET record / algo_labs: the Algo Labs TP1 per side (price-free; src/kls-algo-labs.mjs klsAlRecord).
    ...(assessed.key_level_set.algo_labs ? { algoLabs: assessed.key_level_set.algo_labs } : {}),
    ...(assessed.key_level_set.confluence ? { confluence: { zones: assessed.key_level_set.confluence.zones ?? null, plan: assessed.key_level_set.confluence.plan ?? null,
      shadowChecks: assessed.key_level_set.confluence.shadow ? { long: (assessed.key_level_set.confluence.shadow.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (assessed.key_level_set.confluence.shadow.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) } : null } } : {})
  }) : null;
  // WORN_ZONE_OBSTACLE_MODE record and on (src/worn-zone-obstacle.mjs): the worn counts; under record which checks flip.
  const wzo = assessed.worn_zone_obstacle ? wornZoneObstacleRecord({
    mode: assessed.worn_zone_obstacle.mode, counts: assessed.worn_zone_obstacle.counts, trendExempt: assessed.worn_zone_obstacle.trend_exempt ?? null,
    wornChecks: assessed.worn_zone_obstacle.shadow?.worn ? { long: (assessed.worn_zone_obstacle.shadow.worn.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (assessed.worn_zone_obstacle.shadow.worn.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) } : null,
    checks: { long: (guards.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (guards.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) },
    shadowChecks: assessed.worn_zone_obstacle.shadow ? { long: (assessed.worn_zone_obstacle.shadow.long?.checks || []).map((c) => ({ id: c.id, pass: c.pass })), short: (assessed.worn_zone_obstacle.shadow.short?.checks || []).map((c) => ({ id: c.id, pass: c.pass })) } : null
  }) : null;
  // AMD_MANIPULATION_GUARD_MODE "on": what each otherwise-clean side would have traded (record only; amdCounterfactuals).
  const amdCf = assessed.amd_guard?.mode === "on" ? amdCounterfactuals({ guards, strategy, quorum, decision: d, answer, exempt: assessed.amd_guard.exempt ?? [], minConfidence: minConfidenceOf(env), guardConfidence: ccApplied ? cc.calibrated : null, substituteGateOn: sgOn }) : null;
  const amdGuard = assessed.amd_guard ? amdGuardRecord({
    mode: assessed.amd_guard.mode, analysis: assessed.amd_guard.analysis, stance: d.stance, overruled: d.overruled,
    ...(amdCf ? { on: { scope: assessed.amd_guard.scope, trend_lean: assessed.amd_guard.trend_lean, exempt: assessed.amd_guard.exempt, would_block_sides: amdCf.list.filter((x) => x.kind === "blocked").map((x) => x.side), counterfactual: amdCf.list } } : {})
  }) : null;
  const ac = assessed.amd_corroboration;
  const amdCorroboration = ac ? amdCorroborationRecord({ mode: ac.mode, corroboration: ac.corroboration, footprintStatus: ac.footprint_status, stance: d.stance, distribution: ac.distribution, dropped: ac.dropped }) : null;
  let text;
  if (answer) {
    if (d.overruled) {
      const why = d.overruled.failed.map((f) => f.detail).join("; ");
      const body = answer.summary.replace(/^Decision\s+(BUY|SELL|WAIT)[^:]*:\s*/i, "");
      text = {
        summary: `Decision WAIT, bias ${String(d.bias).toLowerCase()}: the council's ${d.overruled.wanted} was held back (${why}). ${body}`,
        reasons: answer.reasons.slice(0, 4),
        risks: answer.risks.slice(0, 3)
      };
    } else {
      text = { summary: answer.summary, reasons: answer.reasons.slice(0, 4), risks: answer.risks.slice(0, 3) };
    }
  } else {
    text = fallbackText({ stance: d.stance, quorum, strategy, overruled: d.overruled, reason: council?.reason ?? "no answer" });
  }
  // AMD_CORROBORATION_MODE record and on: the counter-absorption caution in the decision's evidence ("on" already put it
  // on the side's guardrail cautions, so the set keeps it once).
  const cautions = [...new Set([...guards.long.cautions, ...guards.short.cautions, ...(amdCorroboration?.cautions ?? [])])];
  const latencySec = Math.max(0, Math.round((Date.parse(decidedAt) - Date.parse(barClose)) / 1000));
  const debiasAudit = assessed?.debias_quorum
    ? (() => {
        const dq = assessed.debias_quorum;
        const biasFlags = detectDecisionBiases({
          cards,
          quorumRaw: dq.quorum_raw,
          quorumDebiased: dq.quorum_debiased,
          quorumMin: MODE_QUORUM_MIN,
          debiasStats: dq.stats,
          calibration: cc ? { raw: cc.raw, shrunk: cc.shrunk ?? cc.calibrated } : null,
          latencySec
        });
        return debiasStamp({ mode: dq.mode, stats: dq.stats, quorumRaw: dq.quorum_raw, quorumDebiased: dq.quorum_debiased, biasFlags });
      })()
    : null;
  return {
    version: DECISION_ENGINE_VERSION, decision_key: key, symbol: SYMBOL, timeframe: "15",
    bar_close: barClose, decided_at: decidedAt, latency_seconds: latencySec,
    stance: d.stance, bias: d.bias, confidence: d.confidence, source: d.source,
    ...(cc ? { confidence_calibration: { mode: calibration.mode, ...cc, applied: ccApplied } } : {}),
    ...(debiasAudit ? { debias_audit: debiasAudit } : {}),
    // The strategy arm's choice (owner 2026-11-17): AUTO or ARMED, the strategy picked and the candidates it beat.
    selection: d.selection ? (({ strategy_confluence, ...sel }) => sel)(d.selection) : null,
    // SW3 3b-2 (TC_STRATEGY_MODE, src/tc-strategy.mjs): the pick and the placement under the confluence (price-free).
    ...(d.selection?.strategy_confluence ? { strategy_confluence: d.selection.strategy_confluence } : {}),
    armed: guards.arms ? { mode: guards.arms.mode, version: guards.arms.version ?? null, ids: guards.arms.ids ?? [] } : null,
    // Which wording of the council's confidence produced this decision (the 7-day before/after comparison).
    confidence_prompt: COUNCIL_CONFIDENCE_PROMPT,
    model: council?.model ?? null, fallback_model_used: council?.fallback_used === true,
    council_note: answer ? null : (council?.reason ?? null), council_errors: council?.errors ?? [],
    fallback_reason: answer ? null : (d.overruled ? `the strategy's ${d.overruled.wanted} was held back (${d.overruled.failed.map((f) => f.check).join(", ")})` : (council?.reason ?? null)),
    summary: text.summary, reasons: text.reasons, risks: text.risks, weighed: answer?.weighed ?? [],
    overruled: d.overruled, trade: d.trade,
    // EP4: only when the summary cites prices that are not the plan traded's ({ prices_not_in_plan, text }).
    ...(summaryPlanNote(text.summary, d.trade) ? { summary_plan_note: summaryPlanNote(text.summary, d.trade) } : {}),
    // CR1 (src/council-conf-retry.mjs): only when the council was re-asked for a missing-confidence WAIT ({ first, second }).
    ...(council?.conf_retry ? { conf_retry: council.conf_retry } : {}),
    // Step A (owner 2026-12-13, record only): the council prompt's size per block and each attempt's metered tokens.
    ...(council?.prompt_accounting ? { council_prompt: council.prompt_accounting } : {}),
    // SV1b: only a BUY or SELL that trades because A6 or A7 lifted a classic veto ({ rule, old_detail }, words only).
    ...(d.veto_softened ? { veto_softened: d.veto_softened } : {}),
    // RM1b: only a BUY or SELL that trades on a side whose room check was waived ({ corridor, broke_at, trend }; ATR, words).
    ...(d.room_waived ? { room_waived: d.room_waived } : {}),
    // Execution per the strategy agents (owner 2026-11-16, docs/RFC_STRATEGY_EXECUTION.md): each live agent's
    // confidence on both sides at this close, and at the close one bar before (null when that decision is missing).
    strategy_execution: guards.strategy_execution === true,
    agent_confidence: guards.agent_confidence ?? null,
    agent_confidence_prev: previous && previous.decision_key !== key && Date.parse(barClose) - Date.parse(previous.bar_close) === 15 * 60_000 ? previous.agent_confidence ?? null : null,
    quorum, witnesses: cards, witness_rule: WITNESS_RULE,
    // SW3 step 2: the Technical confluence (price-free), only while TECH_CONFLUENCE_MODE is record or on.
    ...(() => { const c = (cards || []).find((x) => x?.key === "TECHNICAL")?.confluence; return c ? { technical_confluence: c } : {}; })(),
    // SW3 3b-1 (TC_KEY_LEVEL_MODE, src/tc-key-level.mjs): the key zones' confluence (price-free); absent under "off".
    ...(assessed?.key_levels_confluence ? { key_levels_confluence: assessed.key_levels_confluence } : {}),
    // SW3 3b-3 (TC_PM_MODE, src/tc-pm.mjs): the Position Manager's confluence levels (the feed's scale) and the mode, while
    // the mode is not off; the EA signal carries them as tc_pm and tc_levels.
    ...(tcPmMode(env) !== "off" && Array.isArray(assessed?.confluence_levels) ? { tc_pm_mode: tcPmMode(env), confluence_levels: assessed.confluence_levels } : {}),
    // SW3 3b-0 (TC_CONF_DROP_MODE, src/tc-conf-drop.mjs): the confidence drop's confluence stamp (price-free), for Omega's
    // strategy exit (through the EA signal), the entry council and the Position Manager; absent under "off".
    ...(() => { const t = tcConfDropStamp(tcConfDropMode(env), (cards || []).find((x) => x?.key === "TECHNICAL")?.confluence ?? null); return t ? { tc_conf_drop: t } : {}; })(),
    guardrails: { long: { allowed: guards.long.allowed, checks: guards.long.checks, entry_trigger: guards.long.entry_trigger ?? null }, short: { allowed: guards.short.allowed, checks: guards.short.checks, entry_trigger: guards.short.entry_trigger ?? null } },
    // Z2: the side the zone_ahead check alone held back, with its plan and the opposing zone ahead; absent otherwise.
    ...(zoneBlockedOf(guards, d) ? { zone_blocked: zoneBlockedOf(guards, d) } : {}),
    // PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE "record" or "on"): what the SMC order-block zone_ahead decided or would have
    // decided for each side's plan and for the trade (block or pass, which OB, the room in ATR and R), price-free.
    ...(smcZoneAheadRecord(strategy, guards, d) ? { smc_zone_ahead: smcZoneAheadRecord(strategy, guards, d) } : {}),
    cautions, vetoes: { long: guards.long.vetoes, short: guards.short.vetoes }, supports: { long: guards.long.supports ?? [], short: guards.short.supports ?? [] },
    context: (() => {
      const c = councilContext({ inputs, correlations: loaded?.correlations ?? null, regime: loaded?.regime ?? null, previous, market, now });
      return { ...c, m5_trigger: recordM5Trigger(c.m5_trigger, inputs?.confirmations?.m5_prophet_r38 ?? null), ...(modelAdviceOf(council) ? { model: modelAdviceOf(council) } : {}) };
    })(),
    strategy: strategy ? { decision: strategy.decision, state: strategy.state, direction: strategy.direction, confidence: strategy.confidence, headline: strategy.headline, price: strategy.price, atr_h1: strategy.atr_h1 } : null,
    // The Key Level Agent's candidate zones around price, on the feed's scale (owner 2026-11-12): Omega's
    // stop and target follow them while a position is open (src/omega-engine.mjs).
    key_levels: keyLevelsAround(strategy),
    // B18: lens B's management candidates ({ low, high }, the feed's scale), only when present (rule 3's gates); read
    // only by the signal's management_levels (src/ea-signal.mjs managementFields) for Omega's management mode.
    ...(Array.isArray(strategy?.key_levels?.management) && strategy.key_levels.management.length ? { management_levels: strategy.key_levels.management.map((z) => ({ low: z.low, high: z.high })) } : {}),
    // Z6 (SD_LEVELS "record" or "signal"): the supply and demand boxes as their own levels; the signal carries the
    // decisive ones under "signal" (src/ea-signal.mjs managementFields). Absent while SD_LEVELS is "off".
    ...sdRecordOf(strategy, guards),
    // PR-RFC2b (HARMONIC_PRZ_LEVEL_MODE "record" or "on"): the harmonic PRZ telemetry, price-free (words, counts, scores and
    // ATR multiples): what the PRZ levels, waypoints and Cautions are, or would be under "record". Absent while "off".
    ...(strategy?.harmonic_prz ? { harmonic_prz: strategy.harmonic_prz } : {}),
    // The corridor price stood in (src/strategy-engine.mjs squeezeOf): the nearest key zones below and
    // above and how far apart they are, kept on every decision so the "room" guardrail can be measured.
    squeeze: squeezeOf(strategy, { corridorAtr: roomAtrOf(env?.ROOM_CORRIDOR_ATR) }),
    // The room the guardrail asked for in this decision's mode (src/room-tuning.mjs): the replay's fidelity reads it.
    room_atr: roomAtrOf(env?.ROOM_CORRIDOR_ATR),
    // Every strategy agent's own plan per side (src/strategy-agents.mjs), live or shadow: what each would
    // have traded here, kept so the plan learner can measure each agent on the bars that follow.
    strategy_plans: strategyPlansOf(assessment?.guards ?? guards),
    // FP1 (src/fresh-pattern.mjs): the fresh 15m pattern plans on a side the guardrails allow, and the mode in force;
    // the plan learner records them as source pattern_fresh whatever the council chose.
    ...(((assessment?.guards ?? guards)?.fresh_mode) ? { fresh_pattern_mode: (assessment?.guards ?? guards).fresh_mode } : {}),
    ...(() => { const g = assessment?.guards ?? guards; const f = g?.fresh ? freshPlansRecord(g.fresh, g, slimPlan) : null; return f ? { fresh_plans: f } : {}; })(),
    // Track A PR 9: the open session's opening range the council read (no price), only inside a session window.
    ...(assessment?.session_range ? { session_range: assessment.session_range } : {}),
    // #707 PR 3: strictly price-free AMD phase summary when AMD_MODE is "record" or "on".
    ...(assessment?.amd ? { amd: assessment.amd } : {}),
    // PR-RFC2a: AMD_MANIPULATION_GUARD_MODE and AMD_CORROBORATION_MODE record/on (price-free; src/amd-guard.mjs).
    ...(amdGuard ? { amd_guard: amdGuard } : {}),
    // The "on" counterfactual's levels (amd_guard stays price-free): { long?, short? } { side, action, entry, stop, tp, agent }.
    ...(amdCf && Object.keys(amdCf.levels).length ? { amd_counterfactual: amdCf.levels } : {}),
    ...(mssWitness ? { mss_witness: mssWitness } : {}),
    ...(alWitness ? { al_witness: alWitness } : {}),
    ...(quorumDiscount ? { quorum_discount: quorumDiscount } : {}),
    ...(sgStamp ? { substitute_gate: { ...sgStamp, mode: sgMode } } : {}),
    // would_skip D (src/would-skip.mjs; record only, never applied): would the council have been skipped against the
    // previous bar's council decision? Only when the previous decision is the council's, 15 minutes before.
    ...((ws) => (ws ? { would_skip: ws } : {}))(councilWouldSkip({ key, barClose, source: d.source, stance: d.stance, bias: d.bias, quorum, allowed: { long: guards.long?.allowed, short: guards.short?.allowed }, previous })),
    ...(kls ? { key_level_set: kls } : {}),
    ...(wzo ? { worn_zone_obstacle: wzo } : {}),
    ...(amdCorroboration ? { amd_corroboration: amdCorroboration } : {}),
    // ICT_SETUP_MODE record and on (src/ict-setup.mjs): the 15m ICT setup, the plan's agreement or conflict with it and,
    // for a trade with a live setup on its side, the ICT invalidation and target against its stop and first target.
    ...(assessed.ict_setup ? { ict_setup: ictSetupRecord({ mode: assessed.ict_setup.mode, analysis: assessed.ict_setup.analysis, stance: d.stance, trade: d.trade ?? null }) } : {}),
    // The Projection Agent's chart patterns behind those levels (src/chart-patterns.mjs): which pattern, on
    // which chart, and whether it broke out; kept so each pattern's outcome on gold can be measured.
    chart_patterns: (strategy?.key_levels?.patterns || []).slice(0, 16).map((p) => ({ tf: p.tf, id: p.id, status: p.status, direction: p.direction, upper: p.upper, lower: p.lower, target: p.target })),
    // The swing structure of the 4H, 1H and 15m bars (src/market-structure.mjs): labels only, shown beside
    // the decision; not a witness, not read by the council.
    structure: marketStructure({ h4Bars: inputs.h4Bars ?? [], h1Bars: inputs.h1Bars ?? [], m15Bars: inputs.m15Bars ?? [] }),
    // CDG measurement (orchestrator 2026-11-25): ATR(14) over the 16-bar 15m range (atrRangeRatio), a number only;
    // nothing reads it for a decision. Absent when it cannot be measured (fewer than 16 closed 15m bars).
    ...(atrRangeRatio(inputs.m15Bars, barClose) != null ? { atr_range_ratio: atrRangeRatio(inputs.m15Bars, barClose) } : {}),
    // The price feed the decision stood on: TradingView, or the broker's bars (MT5 fallback).
    feed: feedLabel(inputs?.m5Feed),
    // EZ1b: the entry zone's switch at this decision ("edge": Omega may rest a limit at the zone's near edge), only
    // when the zone is on; the signal carries it to Omega and v4 replays it from here.
    ...(entryZoneMode(env) === "edge" && isNum(d.trade?.entry_low) ? { entry_zone_mode: "edge" } : {}),
    trading_mode: MODE, weighted: decisionWeightedEnabled(env), weights: (assessment?.witness_weights ?? { ...activeWitnessWeights(env) }), witness_weights_source: (assessment?.witness_weights_source ?? (decisionWeightedEnabled(env) ? "default" : "base")), witness_weights_id: assessment?.witness_weights_id ?? null, ...(assessment?.positioning ? { positioning: assessment.positioning } : {}), ...(assessment?.mizan ? { mizan: assessment.mizan } : {}),
    // B15: lens B's council-only card and the quorum it would give (informational); absent with the card off or none.
    ...(assessment?.liquidity ? { liquidity: assessment.liquidity } : {}), rules: { quorum_min: MODE_QUORUM_MIN, min_rrr: MODE_MIN_RRR, min_confidence: minConfidenceOf(env), lean: MODE_LEAN, quorum_lean_band: LEAN },
    advisory: "The server places no order and gives no position size; the EA sizes each trade from the owner's risk input.",
    // The deployed Worker version that decided (2026-11-11: a deploy outside GitHub Actions put back an older build unseen).
    worker_version: typeof env?.CF_VERSION_METADATA?.id === "string" ? env.CF_VERSION_METADATA.id : null
  };
}

/**
 * The council's output budget (owner 2026-11-11). gpt-oss-120b reasons before its JSON and the reasoning
 * shares the budget: at 4096 tokens 2 of 14 answers were cut off (2026-11-11 01:30 and 04:00 UTC) while a
 * normal answer uses about 1,000. A cut-off answer is asked once more, briefly, with twice the budget.
 */
export const COUNCIL_MAX_TOKENS = 6144;
export const COUNCIL_RETRY_MIN_MS = 20_000;
const COUNCIL_BRIEF_NOTE = "Your previous answer ran out of tokens before the JSON. Reply with the JSON object only. Keep any reasoning very short.";

/**
 * Asks the council. Never throws. Besides one plain-language correction, an answer cut off by its token
 * limit is asked once more, briefly, with twice the budget; an answer that is still invalid is asked once
 * from the moderator role's fallback model (as the rooms' conclusions are), within the deadline.
 */
export async function askCouncil(env, evidence, { clock = () => Date.now(), deadlineMs = COUNCIL_DEADLINE_MS } = {}) {
  if (!env?.AI) return { answer: null, reason: "no model binding", errors: [] };
  const deadline = clock() + deadlineMs;
  const runState = {};
  // The council's learned notes (chart 15, the bar's session); none unless LEARNED_KNOWLEDGE_ENABLED.
  const closeMs = Date.parse(evidence?.bar_close ?? "");
  const learned = Number.isFinite(closeMs) && learnedKnowledgeEnabled(env) ? learnedBlock(env, { agent: COUNCIL_AGENT, chart: "15", session: sessionOf(closeMs), pack: await effectiveLearnedPack(env) }) : null;
  // DEBIAS_QUORUM_MODE: the anti-bias sentence only under "on". "record" stamps decision.debias_audit and changes nothing
  // the model reads (the council's messages and evidence are "off"'s byte for byte; test DQF-1).
  const base = councilMessages(evidence, { learned, antiBias: debiasQuorumMode(env) === "on" });
  // Step A (record only): the prompt's size per block and each attempt's metered tokens (decision.council_prompt).
  let accounting = null;
  try { accounting = councilPromptAccounting(evidence, base, { learned }); } catch { accounting = null; }
  const logAttempt = (kind, r) => { if (accounting) accounting.attempts.push({ kind, status: r?.status ?? null, usage_tokens: r?.usage_tokens ?? null, calls: r?.calls ?? null }); };
  // The first request's messages, on the answer for a caller that re-asks with them: not enumerable, never stored.
  const withMessages = (r) => Object.defineProperty(accounting ? { ...r, prompt_accounting: accounting } : r, "messages", { value: base, enumerable: false });
  let kind = "first";
  let messages = base;
  let errors = [];
  let maxTokens = COUNCIL_MAX_TOKENS;
  let skipPrimary = null;
  let corrected = false, briefed = false, fellBack = false;
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await callBusModel(env, { messages, schemaName: "decision_council", schema: COUNCIL_JSON_SCHEMA, maxTokens, effort: "low", deadline, clock, runState, role: "moderator", skipPrimary });
    logAttempt(kind, r);
    if (r.status !== "answered") return withMessages({ answer: null, reason: r.status === "budget_exhausted" ? "out of time" : `model failed: ${clip(r.error, 120)}`, errors, model: r.model ?? null });
    last = r;
    const obj = r.obj && typeof r.obj === "object" ? { ...r.obj } : null;
    const v = r.truncated ? { valid: false, errors: ["answer_cut_off"] } : validateCouncil(obj);
    if (v.valid) {
      // CR1 (src/council-conf-retry.mjs, COUNCIL_CONF_RETRY): a WAIT for a missing confidence on a decision whose side
      // passes is asked once more with one correction (capped a day); the second valid answer is the answer.
      if (councilConfRetryMode(env) === "on" && confRetryNeeded(obj, evidence) && deadline - clock() > COUNCIL_RETRY_MIN_MS && await takeConfRetry(env, { now: clock() })) {
        const again = [...messages, { role: "assistant", content: clip(r.text, 4000) }, { role: "user", content: CONF_RETRY_NOTE }];
        let second = null, r2nd = null;
        try {
          r2nd = await callBusModel(env, { messages: again, schemaName: "decision_council", schema: COUNCIL_JSON_SCHEMA, maxTokens, effort: "low", deadline, clock, runState, role: "moderator", skipPrimary });
          logAttempt("conf_retry", r2nd);
          const o2 = r2nd?.status === "answered" && r2nd.obj && typeof r2nd.obj === "object" ? { ...r2nd.obj } : null;
          if (o2 && !r2nd.truncated && validateCouncil(o2).valid) second = o2;
        } catch { second = null; }
        const conf_retry = confRetryRecord(obj, second);
        if (second) return withMessages({ answer: second, model: r2nd.model, fallback_used: r2nd.fallback_used === true, errors, retries: attempt + 1, conf_retry });
        return withMessages({ answer: obj, model: r.model, fallback_used: r.fallback_used === true, errors, ...(attempt ? { retries: attempt } : {}), conf_retry });
      }
      return withMessages({ answer: obj, model: r.model, fallback_used: r.fallback_used === true, errors, ...(attempt ? { retries: attempt } : {}) });
    }
    errors = v.errors;
    const timeLeft = deadline - clock() > COUNCIL_RETRY_MIN_MS;
    if (r.truncated && !briefed && timeLeft) {
      briefed = true; maxTokens = COUNCIL_MAX_TOKENS * 2; kind = "brief";
      messages = [...base.slice(0, -1), { ...base.at(-1), content: `${base.at(-1)?.content ?? ""}\n\n${COUNCIL_BRIEF_NOTE}` }];
      continue;
    }
    if (!r.truncated && !corrected && onlyNaturalLanguageErrors(v.errors)) {
      corrected = true; kind = "correction";
      messages = [...messages, { role: "assistant", content: clip(r.text, 4000) }, { role: "user", content: NATURAL_LANGUAGE_CORRECTION }];
      continue;
    }
    if (!fellBack && !r.fallback_used && timeLeft) {
      fellBack = true; kind = "fallback"; skipPrimary = `${r.truncated ? "answer cut off" : `invalid_output (${v.errors.slice(0, 4).join(", ")})`}`;
      messages = base; maxTokens = COUNCIL_MAX_TOKENS;
      continue;
    }
    break;
  }
  return withMessages({ answer: null, reason: last?.truncated ? "answer cut off" : `invalid answer (${errors.join(", ")})`, errors, model: last?.model ?? null });
}

/**
 * Decides the 15m bar that closed at `barClose`, once. Stores it (D1 and KV), sends Telegram through
 * `send`, and records a BUY or SELL in the Signal Ledger through `recordSignal`. Never throws.
 */
export async function runDecisionEngine(env, { barClose, now = Date.now(), clock = () => Date.now(), send = null, recordSignal = null, loaded = null } = {}) {
  if (!decisionEngineEnabled(env)) return { status: "disabled" };
  if (!env?.DB) return { status: "unavailable" };
  const key = decisionKeyFor(barClose);
  if (!key) return { status: "invalid_bar" };
  const closeIso = new Date(keyCloseMs(key)).toISOString();
  try {
    await ensureDecisionSchema(env.DB);
    if (await env.DB.prepare("SELECT 1 AS x FROM engine_decisions WHERE decision_key = ?").bind(key).first()) return { status: "already_decided", decision_key: key };
    // Batch 1 (parallel): read decision config overrides & latest decision concurrently while keeping exact env mutation semantics.
    const [previous, mode, knobs, vetoRule, freshMode, zoneHoldsRaw] = await Promise.all([
      readLatestDecision(env),
      tradingMode(env).catch(() => env?.TRADING_MODE),
      import("./council-knobs.mjs").then((m) => m.readKnobOverrides(env, { now })).catch(() => ({})),
      resolveAgentVetoRule(env, { now }).then((r) => r.rule).catch(() => "classic"),
      resolveFreshPatternMode(env).then((r) => r.value).catch(() => "record"),
      readZoneHolds(env).catch(() => null)
    ]);
    let room = SQUEEZE_RULE.corridor_atr;
    try { room = (await (await import("./room-tuning.mjs")).activeRoom(env, mode, { now })).value; } catch { room = SQUEEZE_RULE.corridor_atr; }
    env = { ...env, TRADING_MODE: mode, COUNCIL_KNOBS: knobs, ROOM_CORRIDOR_ATR: room, AGENT_VETO_RULE: vetoRule };
    let roomWaive = "off";
    try { roomWaive = (await resolveRoomBreakoutWaive(env, { now })).value; } catch { roomWaive = "off"; }
    env = { ...env, ROOM_BREAKOUT_WAIVE: roomWaive };
    env = { ...env, FRESH_PATTERN_MODE: freshMode };
    const ownerEnv = env;
    let zoneHeld = [];
    try { if (zoneHoldsRaw) ({ env, held: zoneHeld } = applyZoneHolds(env, zoneHoldsRaw)); } catch { env = ownerEnv; zoneHeld = []; }

    // Batch 2 (parallel): load inputs, Lens A/B, Mizan, Algo Labs witness, witness tuning, plan learning, arms.
    const [data, lensRes, mizanRes, alWitnessRes, witnessWeights, agentRecords, armState] = await Promise.all([
      loaded ? Promise.resolve(loaded) : loadDecisionInputs(env, { now }),
      loaded?.positioning === undefined || loaded?.liquidity === undefined ? (async () => {
        try {
          const lens = await readLensState(env, { now });
          const pk = lensKnobs("positioning", env.TRADING_MODE, { policy: lens.policy, floor: lens.floor, enabled: lens.switches.positioning });
          const [posFacts, liqState] = await Promise.all([
            pk.enabled ? positioningNow(env, { now, knobs: pk }) : Promise.resolve(null),
            lens.switches.liquidity ? readLiquidityState(env) : Promise.resolve(null)
          ]);
          return {
            positioning: { knobs: pk, facts: posFacts },
            liquidity: { state: liqState, knobs: lensKnobs("liquidity", env.TRADING_MODE, { policy: lens.policy, floor: lens.floor, enabled: lens.switches.liquidity, baseline: liqState?.baseline ?? null }) }
          };
        } catch { return { positioning: null, liquidity: null }; }
      })() : Promise.resolve(null),
      loaded?.mizan === undefined ? (async () => {
        try {
          const [mState, parity, reading] = await Promise.all([
            readMizanState(env, { now }),
            mizanParityState(env.DB, { now }),
            mizanNow(env, { now })
          ]);
          const mk = mizanKnobs(env.TRADING_MODE, { policy: mState.policy, floor: mState.floor, parityApproved: parity.approved, parityFrozen: parity.frozen, parityRunning: parity.running, identityPinned: mizanIdentityPinned(reading) });
          return { knobs: mk, reading: mk.active ? reading : null };
        } catch { return null; }
      })() : Promise.resolve(undefined),
      loaded?.al_witness === undefined && alWitnessMode(env) !== "off"
        ? readAlWitness(env, { closeMs: keyCloseMs(key) }).catch(() => null)
        : Promise.resolve(undefined),
      activeWitnessTuning(env, { now }).catch(() => null),
      readPlanLearning(env).then((p) => p?.agents ?? null).catch(() => null),
      strategyArmMode(env) === "live" ? readArmState(env) : Promise.resolve(undefined)
    ]);
    if (roomWaive === "on" && data.room_corridors === undefined) data.room_corridors = await loadRoomCorridors(env.DB, closeIso);
    if (lensRes) {
      if (data.positioning === undefined) data.positioning = lensRes.positioning;
      if (data.liquidity === undefined) data.liquidity = lensRes.liquidity;
    }
    if (data.mizan === undefined) data.mizan = mizanRes;
    if (data.al_witness === undefined && alWitnessMode(env) !== "off") data.al_witness = alWitnessRes;

    const assessment = assess(data, { now, env, analytics: data.analytics, witnessWeights, agentRecords });
    if (strategyArmMode(env) === "live") assessment.guards.arms = armState;

    // Batch 3 (parallel): read pre-council gates, AL guard/filter snapshots, doctrine, and calibration fits concurrently.
    const preMode = preCouncilGatesMode(env);
    const alGuardM = alGuardMode(env);
    const alFilterM = alFilterMode(env);
    const calMode = calibrationMode(env);
    const guardsBefore = assessment.guards;
    const closeMs = Date.parse(closeIso);
    const [preFacts, alGuard, alFilterSnap, doctrinePayload, calFits] = await Promise.all([
      preMode !== "off" ? preCouncilFacts(env, { now, guards: assessment.guards, tradingMode: modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS).mode, regime: typeof data.regime === "string" ? data.regime : null }).catch(() => null) : Promise.resolve(null),
      alGuardM !== "off" ? readAlGuard(env, { closeMs }).catch(() => null) : Promise.resolve(null),
      alFilterM !== "off" ? readAlFilterSnapshot(env, { closeMs }).catch(() => undefined) : Promise.resolve(undefined),
      fetchEffectiveDoctrine(env, { now }).catch(() => null),
      calMode === "off" ? Promise.resolve(null) : readCalibration(env)
    ]);

    let preGates = null;
    if (preMode !== "off" && preFacts) {
      try {
        preGates = preCouncilGates(assessment.guards, preFacts);
        if (preMode === "on") assessment.guards = withPreGateChecks(assessment.guards, preGates, "on");
      } catch { preGates = null; }
    }
    if (alGuard && alGuardM === "on") assessment.guards = withAlGuardChecks(assessment.guards, alGuard, "on");
    const alGuardOnHolds = alGuardM === "on" && alGuard?.available ? alGuard : null;
    let alFilter = null;
    if (alFilterM !== "off" && alFilterSnap !== undefined) {
      try {
        alFilter = alFilterReading(alFilterSnap ?? null, { closeMs, bars15: data.inputs?.m15Bars ?? [], plans: { long: assessment.guards.long?.plan ?? null, short: assessment.guards.short?.plan ?? null }, events: data.inputs?.calendar?.events ?? [], releases: data.inputs?.releases ?? [], macroCard: (assessment.cards || []).find((c) => c?.key === "MACRO") ?? null });
        if (alFilterM === "on") assessment.guards = withAlFilterChecks(assessment.guards, alFilter, "on");
      } catch { alFilter = null; }
    }
    const alFilterOnHolds = alFilterM === "on" && alFilter?.available ? alFilter : null;
    const context = councilContext({ inputs: data.inputs, correlations: data.correlations, regime: data.regime, previous, market: assessment.market, now });
    if (doctrinePayload?.rules?.length) {
      context.doctrine = formatDoctrineDirectives(doctrinePayload.rules, { role: "council", confNote: councilConfRetryMode(env) === "on" });
    }
    const inputs = data.inputs || {};
    const advice = await modelAdvice(env, {
      barClose: closeIso, witnesses: assessment.cards, quorum: assessment.quorum,
      guardrails: { long: { allowed: assessment.guards.long.allowed, checks: assessment.guards.long.checks, entry_trigger: assessment.guards.long.entry_trigger ?? null }, short: { allowed: assessment.guards.short.allowed, checks: assessment.guards.short.checks, entry_trigger: assessment.guards.short.entry_trigger ?? null } },
      structure: marketStructure({ h4Bars: inputs.h4Bars ?? [], h1Bars: inputs.h1Bars ?? [], m15Bars: inputs.m15Bars ?? [] }),
      context, feed: feedLabel(inputs.m5Feed), tradingMode: modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS).mode
    });
    if (advice) context.model = advice;
    // CONFIDENCE_CALIBRATION_MODE (FS1; default record): reused from Batch 3 above.
    const calibration = calMode === "off" ? null : { mode: calMode, fits: calFits };
    // The anchor is evidence the model reads, so only under DEBIAS_QUORUM_MODE "on" (never "record").
    if (debiasQuorumMode(env) === "on" && calibration?.fits?.models) {
      const fitted = Object.entries(calibration.fits.models).filter(([, f]) => f && Number.isFinite(f.win_rate) && (f.n ?? 0) >= 20).sort((a, b) => (b[1].n ?? 0) - (a[1].n ?? 0));
      if (fitted.length) {
        const [mName, mFit] = fitted[0];
        context.calibration_anchor = { model: mName, n: mFit.n, empirical_win_rate: mFit.win_rate, mean_raw_confidence: mFit.mean_confidence ?? null, ece_raw: mFit.ece_raw ?? null };
      }
    }
    // B15: the council reads lens B's LIQUIDITY card beside the witnesses (counts: false); every gate keeps assessment.cards.
    const evidence = councilEvidence({ barClose: closeIso, cards: withLiquidity(assessment.cards, assessment.liquidity?.card ?? null), quorum: assessment.quorum, guards: assessment.guards, context, agentRecords, condition: contextOf({ mode: modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS).mode, regime: data.regime }), sessionRange: assessment.session_range ?? null, thresholds: modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS) });
    const councilStarted = clock();
    const skipCouncil = councilSkipBlockedEnabled(env) && !assessment.guards.long.allowed && !assessment.guards.short.allowed;
    const council = skipCouncil
      ? { answer: null, reason: COUNCIL_SKIP_REASON, errors: [], skipped: true }
      : await askCouncil(env, evidence, { clock });
    const councilMs = clock() - councilStarted;
    if (advice) council.model_advice = advice;
    let record = buildDecisionRecord({ key, barClose: closeIso, loaded: data, assessment, council, previous, now, decidedAt: new Date(clock()).toISOString(), env, calibration });
    // Z5: the decision-side zone rules the breaker held for this decision ([{ rule, by }]); absent when none.
    if (zoneHeld.length) record.zone_rules_held = zoneHeld;
    // AL_INTEGRATION levels (RFC #943, src/al-levels.mjs): the Algo Labs levels the inputs carried at this close, price-free
    // (counts per kind, each level in ATR from price); under "on" they are among the key levels (joined), under "record"
    // nothing read them. "off": nothing read, nothing added.
    const alLevelsM = alLevelsMode(env);
    if (alLevelsM !== "off") {
      try { const al = alLevelsStamp(data.inputs?.alLevels ?? alLevelsInputsOf(null, { mode: alLevelsM }), { price: record.strategy?.price ?? null, atrH1: record.strategy?.atr_h1 ?? null, keyLevels: record.key_levels }); if (al) record.al_levels = al; } catch { /* the record as before */ }
    }
    // PRE_COUNCIL_GATES_MODE record/on: each gate's state, the side(s) it holds, would_hold and the council call on removes.
    if (alGuard) { const ag = alGuardStamp(alGuard, { mode: alGuardM, stance: record.stance }); if (ag) record.al_guard = ag; }
    if (alFilter) { const af = alFilterStamp(alFilter, { mode: alFilterM, stance: record.stance }); if (af) record.al_filter = af; }
    if (preGates) { const pg = preGatesStamp(preGates, { mode: preMode, before: guardsBefore, stance: record.stance, councilSkipped: Boolean(council?.skipped), skipEnabled: councilSkipBlockedEnabled(env) }); if (pg) record.pre_gates = pg; }
    // RFC2c (src/execution-gating.mjs): the execution-gating record (price-free), and under LIMIT_FIRST_DISCIPLINE_MODE "on"
    // a mid-range council market entry as a limit. Every switch "off": nothing read, nothing added.
    try {
      let limitFirst = true;
      if (limitFirstDisciplineMode(env) !== "off" && record.trade?.action === "ENTER_MARKET") {
        try { const row = await env.DB.prepare("SELECT settings FROM omega_settings WHERE id = 1").first(); limitFirst = String(JSON.parse(row?.settings || "{}")?.limit_first ?? "on") !== "off"; } catch { limitFirst = true; }
      }
      const eg = executionGatingStamp(record, { env, strategy: data.strategy ?? null, inputs: data.inputs ?? {}, assessment, thresholds: modeThresholds(env?.TRADING_MODE, env?.COUNCIL_KNOBS), limitFirst, entryZone: entryZoneMode(env), tp1MinR: tp1MinROf(env) });
      if (eg.stamp) record.execution_gating = eg.stamp;
      if (eg.trade !== record.trade) record.trade = eg.trade;
    } catch { /* the record as before */ }
    // ORB_REGIME_ROUTER_MODE (src/orb-regime-router.mjs, #798 Layer 2): the session's regime from the opening range's width
    // and the 1H regime; "on" makes a market entry a limit in rotation and defensive sessions. "off": nothing.
    try {
      const orb = orbRegimeStamp(record, { env, inputs: data.inputs ?? {}, atrH1: data.strategy?.atr_h1 ?? null, h1Regime: typeof data.regime === "string" ? data.regime : null });
      if (orb.stamp) record.execution_gating = { ...(record.execution_gating ?? {}), orb_regime: orb.stamp };
      if (orb.trade !== record.trade) record.trade = orb.trade;
    } catch { /* the record as before */ }
    // EP1 (record only): where price stood when the plan was handed out; absent with no trade, no fresh price, or "off".
    if (record.trade && decidePriceCheckMode(env) === "record") {
      try {
        const check = decidePriceCheck(record.trade, await latestM1Close(env), { decidedMs: Date.parse(record.decided_at), barCloseMs: Date.parse(closeIso) });
        if (check) record.decide_price_check = check;
      } catch { /* the record as before */ }
    }
    // PR-H2 HARMONIC_NAV_MODE record/on (src/harmonic-nav.mjs): each side's navigator reading (with / against / mixed /
    // none, in R of the side's guardrail plan), the cautions, supports and T1/T2 key levels it added ("on") or would add
    // ("record"), and the other arm (harmonicNavShadow). "off": nothing computed, the record as before.
    if (harmonicNavMode(env) !== "off" && data.inputs?.harmonicNav) {
      try {
        const nav = data.inputs.harmonicNav, atrH1 = data.strategy?.atr_h1 ?? null;
        const sides = { long: navSide(1, nav, assessment.guards.long.plan, { atrH1 }), short: navSide(-1, nav, assessment.guards.short.plan, { atrH1 }) };
        const shadow = harmonicNavShadow({ loaded: data, assessment, council, env, now, analytics: data.analytics, witnessWeights, agentRecords, preGates: shadowHolds(preMode === "on" ? preGates : null, alGuardOnHolds, alFilterOnHolds), calibration });
        record.harmonic_nav = harmonicNavStamp({ mode: harmonicNavMode(env), nav, sides, targets: navTargetLevels(nav).length, shadow });
      } catch { /* the record as before */ }
    }
    // PR-H5 HARMONIC_1M_PRZ_MODE record/on (src/harmonic-1m-prz.mjs): each side's 1m reading (with / against / mixed /
    // none, in R of the side's guardrail plan), the cautions, supports and 1m key levels it added ("on") or would add
    // ("record"), and the other arm (harmonic1mShadow). "off": nothing computed, the record as before.
    if (harmonic1mPrzMode(env) !== "off" && data.inputs?.harmonic1m) {
      try {
        const h = data.inputs.harmonic1m, atrH1 = data.strategy?.atr_h1 ?? null;
        const sides = { long: h1mSide(1, h, assessment.guards.long.plan, { atrH1 }), short: h1mSide(-1, h, assessment.guards.short.plan, { atrH1 }) };
        const shadow = harmonic1mShadow({ loaded: data, assessment, council, env, now, analytics: data.analytics, witnessWeights, agentRecords, preGates: shadowHolds(preMode === "on" ? preGates : null, alGuardOnHolds, alFilterOnHolds), calibration });
        record.harmonic_1m = harmonic1mStamp({ mode: harmonic1mPrzMode(env), h, sides, shadow });
      } catch { /* the record as before */ }
    }
    // DPG-2 DECIDE_PRICE_GATE_MODE record/on (src/decide-price-gate.mjs): the decide-time gate's verdict (price-free);
    // "on" turns a BUY or SELL whose limit is already past price into WAIT ("price already past the entry at decide
    // time"). "off": nothing computed, the record as before. Before the 5m confirmation, which a WAIT never carries.
    const dpgMode = decidePriceGateMode(env);
    if (dpgMode !== "off" && record.trade) {
      try {
        const check = record.decide_price_check ?? decidePriceCheck(record.trade, await latestM1Close(env), { decidedMs: Date.parse(record.decided_at), barCloseMs: Date.parse(closeIso) });
        const stamp = decidePriceGateStamp(record, check, dpgMode);
        if (stamp) record = { ...applyDecidePriceGate(record, stamp), decide_price_gate: stamp };
      } catch { /* the record as before */ }
    }
    // LR1 LIMIT_RR_MODE record/on (src/limit-rr.mjs): a limit's target pays 1R to LIMIT_TP_MAX_R; "on" moves it to the
    // nearest key level that does, or holds the decision (WAIT) when none does. "off": nothing computed. Before LS1's
    // stamp, which reads the stance and trade as they leave this step.
    const lrMode = limitRrMode(env);
    if (lrMode !== "off" && record.trade) {
      try { const lr = limitRrStamp(record, data.strategy?.key_levels?.zones ?? [], { mode: lrMode, maxR: limitTpMaxR(env) }); if (lr) record = { ...applyLimitRr(record, lr), limit_rr: lr }; } catch { /* the record as before */ }
    }
    // LS1 LIMIT_SIGNAL_MODE record/on (src/limit-signal.mjs): the limit this decision places or carries (a WAIT keeps
    // the earlier limit alive within its life), price-free. "off": nothing computed, the record as before.
    const lsMode = limitSignalMode(env);
    if (lsMode !== "off") {
      try { const ls = limitSignalStamp(record, previous, lsMode); if (ls) record = { ...record, limit_signal: ls }; } catch { /* the record as before */ }
    }
    // TC1 TREND_CONTINUATION_MODE record/on (src/trend-continuation.mjs): a limit's eligibility to convert to a market
    // entry once a strong side leaves it behind and the 5m structure confirms (price-free). After LS1's stamp (its life).
    const tcMode = trendContinuationMode(env);
    if (tcMode !== "off" && record.trade) {
      try { const tc = trendContinuationStamp(record, data.strategy?.key_levels?.zones ?? [], { mode: tcMode, maxR: limitTpMaxR(env) }); if (tc) record = { ...record, trend_continuation: tc }; } catch { /* the record as before */ }
    }
    // TAU_CLOCK_MODE record (src/tau-clock.mjs): the activity clock's stamp (the bar's clock rate and tau, each witness's
    // age in minutes and in tau). Record-only and price-free; nothing reads it. "off": nothing computed, the record as before.
    if (tauClockMode(env) === "record") {
      try { record.tau_clock = await tauClockDecisionStamp(env, { barCloseMs: keyCloseMs(key), cards: record.witnesses, now }); } catch { /* the record as before */ }
    }
    // SMC_CONFIRM_MODE record/on (src/smc-confirm.mjs): the pending 5m confirmation, finished by the 5-minute step.
    const smcStamp = smcConfirmStamp(record, env);
    if (smcStamp) record.smc_confirm = smcStamp;
    // Z2: ZONE_AHEAD_MODE "all" is owner-set only (no trend exemption): one warning line per decision; Z5 alarms on its share.
    if (zoneAheadMode(env, data.inputs?.modes ?? null) === "all") console.warn(JSON.stringify({ event: "zone_ahead_mode_all", decision_key: key, stance: record.stance, blocked: ["long", "short"].filter((k) => assessment.guards[k].checks.some((c) => c.id === "zone_ahead" && !c.pass)) }));
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
      // DS1 (src/decision-storage.mjs): the stored row keeps harmonic_prz.patterns only when they changed (readers restore them).
      .bind(key, closeIso, record.decided_at, record.stance, record.confidence ?? null, record.source, await decisionJsonForStorage(env.DB, record, closeIso)).run();
    if (!Number(ins?.meta?.changes)) return { status: "already_decided", decision_key: key };
    // Batch 4 (parallel): persist council evidence, zone decision rule, Mizan reading, and latest KV cache concurrently.
    await Promise.all([
      (async () => {
        if (!council?.skipped && Array.isArray(council?.messages)) {
          await storeCouncilEvidence(env.DB, { key, barClose: closeIso, messages: council.messages, evidenceHash: council.prompt_accounting?.evidence_hash ?? null, model: council.model ?? null, now });
        }
      })(),
      recordDecisionRule(ownerEnv, { decisionKey: key, barClose: closeIso, now }),
      assessment?.mizan && isNum(assessment.mizan.lean) && Math.abs(assessment.mizan.lean) >= 0.15
        ? recordMizanReading(env.DB, { closeMs: keyCloseMs(key), lean: assessment.mizan.lean, mode: MODE }, { now }).catch(() => null)
        : Promise.resolve(),
      Promise.resolve(env.SIGNAL_CACHE?.put?.(DECISION_LATEST_KEY, JSON.stringify(record), { expirationTtl: 2 * 86_400 })).catch(() => null)
    ]);
    // MS2 (src/mode-shadow.mjs): the deterministic part of this decision for each mode not in force, with the same
    // witnesses and council answer; a mode that would trade writes its plans to mode_shadow_plans, after the live record
    // (which stays as it is). The mode selector's evidence only. MODE_SHADOW_EVIDENCE "off": nothing is computed or written.
    // VAL1 (C): a skipped council (AU1 d, both live sides blocked) asked nothing, so there is no answer to replay in
    // another mode; its bar writes no mode_shadow_plans rows (they would read as the council's silence, not its answer).
    // MS3's full record (mode_shadow_record) was dropped on 2026-12-12 (owner: "Setuju semua"); a skipped council's bar
    // therefore computes nothing here (it never wrote a mode_shadow_plans row).
    if (modeShadowEvidence(env) === "on" && !council?.skipped) {
      try {
        const rooms = {};
        for (const m of TRADING_MODES_LIST) {
          if (m === env.TRADING_MODE) continue;
          try { rooms[m] = (await (await import("./room-tuning.mjs")).activeRoom(env, m, { now })).value; } catch { /* the rule's 1 */ }
        }
        const shadows = shadowModeDecisions({ loaded: data, assessment, council, env, now, analytics: data.analytics, witnessWeights, agentRecords, rooms, preGates: shadowHolds(preMode === "on" && preGates ? bothSidesOnly(preGates) : null, alGuardOnHolds, alFilterOnHolds) });
        await writeShadowPlans(ownerEnv, { record, rows: shadows, now });
      } catch { /* the live decision stands */ }
    }
    let telegram = null, ledger = null;
    try { telegram = await notifyDecision(env, record, send, { now: clock() }); } catch (e) { telegram = { sent: false, reason: `failed: ${clip(e?.message ?? e, 120)}` }; }
    if (record.trade && typeof recordSignal === "function") { try { ledger = await recordSignal(record); } catch { ledger = 0; } }
    const out = { status: "decided", decision_key: key, stance: record.stance, source: record.source, confidence: record.confidence, latency_seconds: record.latency_seconds, overruled: Boolean(record.overruled), telegram, ledger };
    // Shadow jobs, handed back for the caller to run after the decision; they never change it. Not enumerable.
    const jobs = [];
    // Aether A7 for the council (owner 2026-11-13, "1-3"): a learned note addressed to the council is tested
    // by one extra council call with the note, put through the same guardrails, against the stance that was
    // decided.
    if (!council?.skipped && shadowKnowledgeEnabled(env)) {
      jobs.push(["knowledge", async () => {
          const plan = planShadowCalls({ items: await shadowItems(env), roster: [COUNCIL_AGENT], openings: [{ agent: COUNCIL_AGENT, status: "ok", stance: record.stance }], chart: "M15" });
          if (!plan.length) return { status: "nothing_to_do" };
          const base = learnedKnowledgeEnabled(env) ? learnedBlock(env, { agent: COUNCIL_AGENT, chart: "15", session: sessionOf(keyCloseMs(key)), pack: await effectiveLearnedPack(env) }) : null;
          return runShadowCalls(env, {
            calls: plan, candleKey: key, statementClose: closeIso, clock, schema: COUNCIL_JSON_SCHEMA, schemaName: "decision_council", maxTokens: COUNCIL_MAX_TOKENS, role: "moderator", deadlineMs: COUNCIL_DEADLINE_MS,
            // The live call's prompt plus the note: under DEBIAS_QUORUM_MODE "on" that includes the anti-bias sentence.
            messagesFor: (_agent, note) => councilMessages(evidence, { learned: [base, note].filter(Boolean).join("\n\n") || null, antiBias: debiasQuorumMode(env) === "on" }),
            validate: (o) => validateCouncil(o),
            toStance: (o) => decide({ answer: o, guards: assessment.guards, strategy: data.strategy ?? null, quorum: assessment.quorum, ...(substituteGateMode(env) === "on" ? { substituteGateOn: true } : {}) }).stance
          });
      }]);
    }
    if (jobs.length) {
      Object.defineProperty(out, "shadow_job", {
        enumerable: false,
        value: async () => {
          const res = {};
          for (const [name, job] of jobs) { try { res[name] = await job(); } catch (e) { res[name] = { status: "error", message: clip(e?.message ?? e, 200) }; } }
          return res;
        }
      });
    }
    return out;
  } catch (e) {
    return { status: "failed", decision_key: key, error: clip(e?.message ?? e, 200) };
  }
}


/** XAUUSD trades from Sunday 18:00 to Friday 17:00 New York time (23:00/22:00 UTC in US standard time, 22:00/21:00 in daylight time). */
export function marketOpenAt(ms) {
  return !goldClosedAt(ms);
}

/** Sweep fallback: decides the last closed 15m bar when no 15m room triggered the engine. */
export async function runPendingDecision(env, { now = Date.now(), ...rest } = {}) {
  if (!decisionEngineEnabled(env)) return { status: "disabled" };
  const close = Math.floor(now / M15_MS) * M15_MS;
  if (now - close < SWEEP_AFTER_MS) return { status: "too_soon" };
  if (!marketOpenAt(close - 1)) return { status: "market_closed" };
  return runDecisionEngine(env, { barClose: new Date(close).toISOString(), now, ...rest });
}
