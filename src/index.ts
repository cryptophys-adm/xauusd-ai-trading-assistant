import { WorkerEntrypoint, tracing } from "cloudflare:workers";
import { buildEvidenceFusion, indicatorPayloadsFromLocal, analysisAllowedForTimeframe, isHudSource, LOCAL_ENGINES, INGEST_ENGINES, validateLocalCalculation, WEBHOOK_EVIDENCE_CONTRACT_VERSION, NEWS_ANALYSIS_CONTRACT_VERSION, NEWS_MAX_AGE_MS, containsCredentialFields, stripCredentialFields } from "./evidence-fusion.mjs";
import { validateM5Context, freshM5Context } from "./m5-context.mjs";
import { filterRecentUniqueArticles } from "./news-filter.mjs";
import { hourArticles, newsGeopoliticsModeOf } from "./news-geopolitics.mjs";
import { parseTradingViewJson } from "./tradingview-json.mjs";
import { chatMessages, cleanModelText, extractJsonObject, extractModelText, MAX_TOKENS, runModel } from "./model-text.mjs";
import { knowledgeForPrompt } from "./knowledge-prompt.mjs";

// knowledge-base v4 is generated from the Pine SSOT sources and bundled with the Worker
// (scripts/build-knowledge-base.mjs); it no longer depends on a hand-maintained KV value.
const TECHNICAL_KNOWLEDGE = JSON.parse(knowledgeForPrompt("technical")) as JsonObject;
const NEWS_KNOWLEDGE = JSON.parse(knowledgeForPrompt("news")) as JsonObject;
const KNOWLEDGE_SHA = asText((TECHNICAL_KNOWLEDGE.provenance as JsonObject | undefined)?.content_sha256);
import { identityOf, ensureSchema, registerIdentity, listRegistry, policyFromEnv, PARITY_REGISTRY_VERSION } from "./parity-registry.mjs";
import { buildWebhookQueueTask, buildLocalCalculationQueueTask, sendQueueTask, createQueueConsumer } from "./queue-runtime.mjs";
import type { QueueTask } from "./queue-runtime.mjs";
import { buildCandleKey, nowIso } from "../lib/contracts.ts";

export interface Env {
  NEXUS_DASHBOARD_URL?: string;
  /** The push hub (ADR-0015 phase 1): the Nexus Worker's PushHub Durable Object, bound across scripts. */
  PUSH_HUB?: DurableObjectNamespace;
  /** Private R2 bucket xauusd-room-transcripts (owner 2026-11-15): room transcripts and D1 archives. */
  ROOM_TRANSCRIPTS?: R2Bucket;
  /** Call for Councils (docs/RFC_CALL_FOR_COUNCILS.md): "off" | "suggest" (default: the hourly suggestion flags) | "on" (P2 sessions; in P1 as "suggest"). */
  CFC_MODE?: string;
  /** Athena (Nexus Local, RFC #1064): "off" (code default) | "record" (wrangler). Record only; no "on" path is built. */
  ATHENA_MODE?: string;
  AMD_MODE?: string;
  SMC_STRUCTURE_MODE?: string;
  HARMONIC_PATTERNS_MODE?: string;
  CONFIDENCE_CALIBRATION_MODE?: string;
  /** "off" turns the Decision Engine off: the EA, Telegram and the ledger follow the H1 decision again. */
  DECISION_ENGINE?: string;
  /** AU1 (d) council skip: "on" skips the decision_council call when both sides fail guardrails. */
  COUNCIL_SKIP_BLOCKED?: string;
  /** Runtime trading mode override (scalp|intraday|swing); KV-backed selector takes precedence. */
  TRADING_MODE?: string;
  DECISION_TELEGRAM_MODE?: string;
  OMEGA_ENGINE_ENABLED?: string;
  OMEGA_EA_VERSION_GATE?: string;
  OMEGA_PROFILE_COUNCIL_DOWNGRADE?: string;
  PROFILE_COUNCIL_DAILY_USD?: string;
  DB: D1Database;
  SIGNAL_CACHE: KVNamespace;
  WEBHOOK_BUFFER: KVNamespace;
  KNOWLEDGE_BASE: KVNamespace;
  AI: Ai;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  WEBHOOK_SECRET?: string;
  /** S3 (2026-11-27): "on" restores the TradingView webhook handler; default "off" answers POST /webhook with 410. */
  WEBHOOK_INGEST?: string;
  CMC_API_KEY?: string;
  CMC_USDT_SHADOW?: string;
  RANGE_SHADOW_MODE?: string;
  CONFLUENCE_HANDOFF_SECRET?: string;
  // Beam (src/model-router.mjs, used by the live provider router): the Worker secret the owner sets through the platform;
  // MODEL_BASE_URL and MODEL_ID default to Reflection's endpoint and Beam.
  REFLECTION_API_KEY?: string;
  MODEL_BASE_URL?: string;
  MODEL_ID?: string;
  NEWS_INGESTION?: {
    pull(options?: { forceRefresh?: boolean; origin?: string }): Promise<Record<string, unknown>>;
  };
  // Cryptophys Platform AI Kernel (RFC_INDICATOR_AGENT_PLATFORM P4). Production only; the
  // caller identity is pinned in the binding props, there is no secret.
  AGENTS?: {
    whoami(agentId: string): Promise<Record<string, unknown>>;
    syscall(agentId: string, capability: string, input?: Record<string, unknown>): Promise<Record<string, unknown>>;
    observe?(agentId: string, capability: string, input?: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  // Aether, the Knowledge Guardian (RFC_AETHER_KNOWLEDGE_GUARDIAN A5): cryptophys-aether
  // KnowledgeIngress. Production only; no secret. Receives decision cards (no levels).
  AETHER?: {
    ingestCards(cards: unknown[]): Promise<{ accepted: number; rejected: Array<{ card_id: string | null; errors: string[] }>; truncated: number }>;
    canonInfo(): Promise<Record<string, unknown>>;
    // Phase A7: the items a person approved for shadow testing (never a live prompt).
    learnedPack(): Promise<Record<string, unknown>>;
    omegaPolicy?(): Promise<Record<string, unknown>>;
    // The Positioning & Liquidity analyst (docs/RFC_POSITIONING_LIQUIDITY.md §7.1, §10): the lens knobs in force and the
    // daily lens report; both optional until the Aether session adds them (the omegaPolicy pack is read meanwhile).
    lensPolicy?(): Promise<Record<string, unknown>>;
    ingestLensReport?(report: unknown): Promise<Record<string, unknown>>;
    // The Knowledge Council's facts (owner 2026-11-11, src/doctrine-facts.mjs).
    ingestDoctrineFacts?(facts: unknown): Promise<Record<string, unknown>>;
    // The Signal Ledger's execution report: the plan and the Omega policy per trading mode, in R.
    ingestExecutionReport?(report: unknown): Promise<Record<string, unknown>>;
    // MZ1 / AE2: owner-requested constitutional amendment for OWNER_RAISED_FACTS only (stops at pending_owner).
    requestOwnerAmendment?(input: unknown): Promise<Record<string, unknown>>;
  };
  // The deployed version (wrangler version_metadata); the doctrine facts carry its id.
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  // Aether's read-only sync checks (hardening 2026-11-09, src/aether-sync.mjs). Production only.
  AETHER_READER?: {
    overview?(): Promise<Record<string, unknown>>;
    sync(): Promise<Record<string, unknown>>;
  };
  XAUUSD_EVENTS: Queue<QueueTask>;
  INGEST_URL?: string;
  INGEST_SECRET?: string;
  AI_MODEL_ANALYST: string;
  AI_MODEL_COUNSELOR: string;
  AI_MODEL_REASONER: string;
  REQUIRED_SOURCES: string;
  INDICATOR_SOURCE?: string;
  ANALYSIS_TIMEFRAMES?: string;
  /** The news threads (owner 2026-11-15; MULTI_AGENT_BUS_ENABLED is read for one deploy when this is unset). */
  /** The deployed commit (40 hex) and time, injected by deploy-worker.yml (P5). */
  DEPLOY_COMMIT?: string;
  DEPLOYED_AT?: string;
  MULTI_AGENT_BUS_ENABLED?: string;
  MULTI_AGENT_MODEL?: string;
  MULTI_AGENT_FALLBACK_MODEL?: string;
  ROOM_AGENT_MODEL?: string;
  ROOM_AGENT_FALLBACK_MODEL?: string;
  MODERATOR_MODEL?: string;
  MODERATOR_FALLBACK_MODEL?: string;
  LIVE_ROOM_ENABLED?: string;
  WAR_ROOM_ENABLED?: string;
  WAR_ROOM_MAX_REBUTTALS?: string;
  WAR_ROOM_MAX_CALLS_PER_HOUR?: string;
  TF_THREADS_ENABLED?: string;
  TF_THREADS_MAX_CALLS_PER_HOUR?: string;
  MACRO_ROOM_ENABLED?: string;
  MACRO_CADENCE_HOURS?: string;
  MACRO_ROOM_MAX_CALLS_PER_HOUR?: string;
  NEWS_DAILY_ENABLED?: string;
  NEWS_DAILY_MAX_CALLS_PER_HOUR?: string;
  PREVIEW_FIXTURES_ENABLED?: string;
  PARITY_PROMOTE_AFTER?: string;
  PARITY_ABS_TOLERANCE?: string;
  PARITY_REL_TOLERANCE?: string;
}

type JsonObject = Record<string, unknown>;

type WebhookPayload = {
  schema_version?: string;
  secret?: string;
  source?: string;
  ticker?: string;
  symbol?: string;
  timeframe?: string;
  timestamp?: string;
  candle_time?: string;
  candle_key?: string;
  metrics?: unknown;
  [key: string]: unknown;
};

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const SOURCE_ALIASES: Record<string, string> = {
  prophet_r38: "prophet_r38",
  "prophet-r38": "prophet_r38",
  "prophet r38": "prophet_r38",
  prophet_r37_ssot: "prophet_r37_ssot",
  "prophet-r37-ssot": "prophet_r37_ssot",
  "prophet r37 ssot": "prophet_r37_ssot",
  gmi_v12_70: "gmi_v12_70",
  "gmi-v12.70": "gmi_v12_70",
  "gmi v12.70": "gmi_v12_70",
  prophet_r38_hud: "prophet_r38_hud",
  "prophet-r38-hud": "prophet_r38_hud",
  "prophet r38 hud": "prophet_r38_hud",
  gmi_v12_70_hud: "gmi_v12_70_hud",
  "gmi-v12.70-hud": "gmi_v12_70_hud",
  "gmi v12.70 hud": "gmi_v12_70_hud",
  // B10 (RFC_INDICATOR_ADOPTION): the *.hud.v2 adoption alerts and the Cryptophys Mizan Probe.
  // HUD comparator sources (*_hud): stored for parity only, they never start the AI chain.
  gmi_v12_70_adopt_hud: "gmi_v12_70_adopt_hud",
  prophet_r38_adopt_hud: "prophet_r38_adopt_hud",
  probe_mizan_hud: "probe_mizan_hud"
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}

async function readBodyLimited(request: Request, maxBytes: number): Promise<{ text: string; tooLarge: boolean }> {
  if (!request.body) return { text: "", tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("request body exceeds configured limit").catch(() => undefined);
        return { text: "", tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(body), tooLarge: false };
}

function normalizeSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return SOURCE_ALIASES[value.trim().toLowerCase()] || null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

import { m5ParityApproved, verifiedM5Reading, M5_VERIFIED_LABEL, M5_UNVERIFIED_LABEL } from "./m5-verification.mjs";
import { TRUSTED_IDENTITIES } from "./trusted-identities.mjs";
import { readCalibrationView, refreshCalibration, calibrateFor } from "./confidence-calibration.mjs";
import { RISK_KERNEL_VERSION, computeVarCvar, computeRiskThrottle, computeTcaSummary } from "./risk-kernel.mjs";
import { debiasQuorumMode, debiasWeights, detectDecisionBiases, debiasStamp } from "./debias-quorum.mjs";
import { readModelRouter, evaluateRouterRollback } from "./provider-router.mjs";
import { storeHudSnapshot, loadHudSnapshot, hudReadings, approvedComparable, barsVerified } from "./hud-store.mjs";
import { hudLevels, LEVEL_TIMEFRAMES } from "./hud-levels.mjs";
import { readGlobalConclusion } from "./global-conclusion.mjs";
import { readStrategy, readStrategyWithCharts, loadStrategyInputs, buildStrategy, ownTimeframePlan, loadOwnTimeframePlanInputs } from "./strategy-engine.mjs";
import { captureStrategyInputs, scoreStrategyCaptures, strategyInputsStatus } from "./strategy-inputs.mjs";
import { replayStrategyCaptures, readStrategyReplay } from "./strategy-replay.mjs";
import { runSignalLedger, readLedger, ingestStrategy, ingestDecision, ensureLedgerSchema, readExecutionReport, LEDGER_CRON, activeSetups } from "./signal-ledger.mjs";
import { runPatternCalibration, readPatternCalibration } from "./pattern-calibration.mjs";
import { runPlanLearning, readPlanLearning, planAdviceFor, planLearningMode } from "./plan-learning.mjs";
import { agentStatuses, agentCatalog, strategyAgentsMode, suspendedAgents, suspendedPatterns, syncAgentBreaker, DEFAULT_AGENT } from "./strategy-agents.mjs";
import { agentPolicyMode, agentPolicyStep, readAgentPolicy, policyView, policyStatuses, withAgentPolicy } from "./agent-policy.mjs";
import { runModelDataset, readModelDataset, readModelDatasetSummary, loadLabeledRows } from "./model-dataset.mjs";
import { runModelBaseline, readBaseline, baselineStatus, prospectiveRecord, modelBaselineRegularizedMode } from "./model-baseline.mjs";
import { readGbm, gbmStatus, readGbmPromotion } from "./model-gbm.mjs";
import { runDecisionEngine, runPendingDecision, decisionEngineEnabled, readLatestDecision, readDecisions, tradingMode, setTradingMode } from "./decision-engine.mjs";
import { decisionPartsOf } from "./composite-witness.mjs";
import { runComplianceChecks, readCompliance } from "./compliance.mjs";
import { pushDecisionCards, aetherPushStatus, pushWeightingReport, pushWitnessTuningReport, pushExecutionReport, pushModelReport } from "./aether-push.mjs";
import { sendOwnerCorrections, recordOwnerCorrection } from "./owner-corrections.mjs";
import { applyWitnessTuning, readWitnessTuning, resumeWitnessTuning, setOwnerWitnessWeights, witnessTuningMessage, witnessTuningReport, witnessWeightsImpact } from "./witness-tuning.mjs";
import { applyRoomTuning, readRoomTuning, roomTuningMessage, roomTuningReport } from "./room-tuning.mjs";
import { runTuneStep, readTuneRuns } from "./tune-runs.mjs";
import { pushDoctrineFacts } from "./doctrine-facts.mjs";
import { runAuditNotify } from "./change-notify.mjs";
import { fetchEffectiveDoctrine } from "./doctrine-consumer.mjs";
import { aetherSyncStatus } from "./aether-sync.mjs";
import { collectNexusAnalytics } from "./nexus-analytics.mjs";
import { pullLearnedPack, shadowCandidates, packStatus } from "./aether-pack.mjs";
import { pullOmegaPolicy } from "./omega-policy.mjs";
import { runLensStep, lensStatus, pushLensReport } from "./lens-steps.mjs";
import { intelViewsOn, readStrategyMemo } from "./intel-memo.mjs";
import { readLiquidityView } from "./liquidity-view.mjs";
import { readChartPatternsView } from "./chart-patterns-view.mjs";
import { readOrbView } from "./orb-view.mjs";
import { AMD_TF_KEYS, amdTfOf, readAmdView } from "./amd-view.mjs";
import { readHarmonicsView } from "./harmonics-view.mjs";
import { readSmcStructureView } from "./smc-structure-view.mjs";
import { readTauClockView } from "./tau-clock.mjs";
import { readAlgoLabsView, extractAlgoTick, runAlgoLabsPaperCron, runAlgoLabsTickCheck } from "./algo-labs-view.mjs";
import { pruneAlgoLabsPaperTrades } from "./algo-labs-paper.mjs";
import { pruneAlPmShadow } from "./al-pm-shadow.mjs";
import { pruneAlZoneLadder } from "./al-zone-ladder.mjs";
import { readGatingView } from "./gating-view.mjs";
import { runCotStep } from "./positioning-lens.mjs";
import { runCmcUsdtStep } from "./cmc-usdt-shadow.mjs";
import { runUs10yStep } from "./us10y-daily.mjs";
import { loadDecisionCards } from "./decision-cards.mjs";
import { marketIdleAt, idleHeartbeatDue } from "./market-idle.mjs";
import { readNeuronAllocation } from "./neuron-allocation.mjs";
import { agentInventory, aiLogic } from "./agent-inventory.mjs";
import { deriveRoomRuns, roomRunsStatus } from "./room-runs.mjs";
import { buildEvidencePack, parseTopicKey, topicCatalog } from "./cfc-pack.mjs";
import { runCfcTriggers, readSuggestions } from "./cfc-triggers.mjs";
import { archiveBusMessages } from "./bus-archive.mjs";
import { pruneModeShadowPlans } from "./mode-shadow.mjs";
import { readPublicProjection, recapsLimit } from "./public-projection.mjs";
import { publicAnalysis } from "./public-analysis.mjs";
import { smcIctZonesOf, keyLevelConfluenceOf } from "./key-level-confluence.mjs";
import { readPatterns, runPatternsStep } from "./public-patterns.mjs";
import { readHarmonics, runHarmonicsStep } from "./public-harmonics.mjs";
import { withAlPublic } from "./al-public.mjs";
import { closeDueImprovements, readRsiReport, runRsiReportStep } from "./rsi-report.mjs";
import { runAthenaRecord, pruneAthena } from "./athena-record.mjs";
import { readAthenaReading, readAthenaLedger, readAthenaCompare } from "./athena-report.mjs";
import { runRsiMetaStep } from "./rsi-meta.mjs";
import { runRsiBreakerStep } from "./rsi-breaker.mjs";
import { recordLoopResult, type RsiLoop } from "./rsi-adapters.mjs";
import { pruneImprovementLedger } from "./improvement-ledger.mjs";
import { smcConfirmStep } from "./smc-confirm-step.mjs";
import { amdOutcomeStep } from "./amd-guard-step.mjs";
import { harmonicNavOutcomeStep } from "./harmonic-nav-step.mjs";
import { harmonic1mOutcomeStep } from "./harmonic-1m-step.mjs";
import { readPublicWarRoom, readPublicWarRoomScene } from "./public-warroom.mjs";
import { readPublicTrackRecord } from "./public-track-record.mjs";
import { ownerModify, setDelegation, setDelegateMode, ensureHitlSchema } from "./omega-hitl.mjs";
import { readShadowMode, setShadowMode, shadowModeMessage, checkShadowBudget } from "./shadow-switch.mjs";
import { publishSnapshot, hubSubscribers } from "./push-hub.mjs";
import { reconcileLocalComputation, reconcileRecentCandles, backfillRecentAnalyses, closedH1CandleKeys, decisionLocalRecords, OBSERVED_PREFIX, LOCAL_TTL, PARITY_SWEEP_CRON } from "./parity-sweep.mjs";
import { loadWebhookPayloadsFromD1 } from "./webhook-payloads.mjs";
import { webhookIngestMode, retiredWebhookResponse, indicatorSourceModeOf } from "./webhook-retirement.mjs";
import { liveRoomEnabled, isFifteenMinuteClose, buildLiveRoomTask, listThreads, readThread, readLive, listH1Threads, readH1Thread, m15KeyForClose } from "./agent-threads.mjs";
import { warRoomEnabled, runWarRoomBar, runMissedWarRoom, MISSED_ROOM_CRON, earlySweepDecides, readWarRoom, readTldr, agentName } from "./war-room.mjs";
import { reputationOf, familyOf, REPUTATION_VERSION, REPUTATION_PRIOR, WEIGHT_RANGE } from "./reputation.mjs";
import { indicatorAgents } from "./indicator-registry.mjs";
import { wikiMetrics } from "./metric-glossary.mjs";
import { scoreRecentStatements, detectRecentStuckStates, scorecards, listStuckStates, outcomeSummary, ENGINE_SUBJECT, SCORING, SCORING_VERSION } from "./outcome-scoring.mjs";
import { scoreRecentStatementsV4, scorecardsV4Payload } from "./outcome-scoring-v4.mjs";
import { publishPlatformReports, platformStatus } from "./platform-reports.mjs";
import { runShadowVersions, readShadowVersions } from "./shadow-versions.mjs";
import { runProphetSelfcheck } from "./prophet-selfcheck.mjs";
import { tuningView } from "./tuning.mjs";
import { readCorrelations } from "./correlations.mjs";
import { probeIngestion } from "./ingestion-probe.mjs";
import { refreshCalendar, readCalendar, gatedEvents } from "./econ-calendar.mjs";
import { refreshEconReleases } from "./econ-releases.mjs";
import { sendLedgerAlerts, readLedgerAlerts } from "./ledger-alerts.mjs";
import { readAiUsage } from "./ai-usage.mjs";
import { roomMemoEnabled } from "./room-memo.mjs";
import { notifyH1Decision } from "./h1-telegram.mjs";
import { runPendingMacroRooms, readMacroRoom } from "./macro-room.mjs";
import { readCrowdReplay } from "./tuning-replay.mjs";
import { applyWeighting, weightingMessage, WEIGHTING_TIMEFRAMES } from "./weighting.mjs";
import { eaSignal, eaStatus, storeHeartbeat, readControl } from "./ea-signal.mjs";
import { ownerReader, OWNER_READ_PATHS } from "./access-jwt.mjs";
import { dedupeDeals, listDeals, omegaOverview, setControl, storeDeal } from "./ea-execution.mjs";
import { closeReconcileBackfill } from "./close-reconcile.mjs";
import { omegaHealth } from "./omega-health.mjs";
import { relayEaHeartbeat } from "./ea-heartbeat-relay.mjs";
import { relayStrategyArm } from "./strategy-arm-relay.mjs";
import { relayProfileChanges } from "./profile-agent.mjs";
import { computeRecommendations, readRecommendations } from "./strategy-recommendation.mjs";
import { runGridAdapt, readGridChoices, gridAdaptMode } from "./grid-adapt.mjs";
import { runAgentVetoRevert, agentVetoStatus } from "./agent-veto.mjs";
import { runRoomWaiveRevert, roomWaiveStatus } from "./room-waive.mjs";
import { freshPatternRevert } from "./fresh-pattern.mjs";
import { runEventTrigger } from "./event-trigger.mjs";
import { runCdGate, cdGateStatus } from "./cd-gate.mjs";
import { limitFirstRevert, limitFirstStatus, limitFirstRefusalDigest } from "./limit-first.mjs";
import { runExecutorSilentCheck } from "./executor-silent.mjs";
import { withFeatureSwitches, featureSwitchesPayload, setFeatureSwitch } from "./feature-switch-store.mjs";
import { runZoneReadingsStep, runZoneBreaker, zonesView, zoneReadingsMode } from "./zone-readings.mjs";
import { runStrategyCouncil, readCouncilVerdicts, readCouncilState, setCouncilAuto, pinStrategy, unpinStrategy } from "./strategy-council.mjs";
import { startSession, ownerMessage, closeSession, reopenSession, acceptOption, retryProposalHandoffs, listProposals, runSessionStep, listSessions, readSession, setSessionsSwitch } from "./cfc-session.mjs";
import { pollCouncilDecisions, platformStates, decisionsPollStatus } from "./council-decisions.mjs";
import { decideSuggestion, expireStaleProposals, readCouncilArchive } from "./cfc-lifecycle.mjs";
import { runKnobProposals } from "./council-knob-tuning.mjs";
import { setOwnerKnob, runOwnerKnobRevert } from "./council-knob-owner.mjs";
import { setRoomPin } from "./room-pin.mjs";
import { readKnobOverrides } from "./council-knobs.mjs";
import { organismStatus } from "./organism-status.mjs";
import { organismDna } from "./organism.mjs";
import { sendOmegaTelegram, escHtml, bridgeKey, bridgeSync, brokerOverview, clearConnection, setConnection, writeSettings, applyOmegaPolicy, closePosition, liveBridgeFields, brokerStatus, readSettings, profileAgentTick, setAccountProfile, modeSelectorTick, probationTick, setProbation, rangeExitStep } from "./omega-broker.mjs";
import { ownerModeAction, relayModeChanges, modeStatus, modeEvidenceStatus, rangeShadowStatus } from "./mode-selector.mjs";
import { notifyOwner } from "./owner-notify.mjs";
import { feedSync, setFeedConnection, clearFeedConnection, feedOverview } from "./feed-bridge.mjs";
import { corpusStatus, readCorpusBars, readMacroBars, readMt5Calendar, recordBrokerShadow } from "./corpus-oracle.mjs";
import { feedAt, feedLabel, keyCloseOf, readFeedFallback, setFeedFallback } from "./feed.mjs";
import { storeBrokerTrigger } from "./broker-trigger.mjs";
import { readWeightingReplay } from "./weighting-replay.mjs";
import { runPendingTimeframeThreads, runTimeframeThread, runShadowJob, readTimeframeThread, tfThreadsEnabled, tfAgentName } from "./timeframe-threads.mjs";
import { scoreShadowKnowledge, pruneShadowKnowledge, readShadowKnowledge, runShadowClosures } from "./shadow-knowledge.mjs";
import { runLearnedPromotion, readLearnedLive } from "./learned-live.mjs";
import { postKnowledgeVerdicts } from "./knowledge-verdicts.mjs";
import {
  H1_CHAIN, H1_CONSENSUS_FALLBACK_MS, H1_PENDING_PREFIX, H1_PENDING_TTL_S, H1_ROOM_RETRY_S, H1_ROOM_LOCK_PREFIX, H1_ROOM_LOCK_TTL_S, buildH1RoomTask, h1RoomGate, AWAITING_CONSENSUS, H1_PENDING_LOOKBACK_MS,
  h1BarTimes, finalizeDue, consensusInput, quorumDecisionInput, quorumOf, applyQuorum, emptyConsensusDecision, H1_DECISION_MODEL, consensusSummary
} from "./h1-consensus.mjs";
import { runNewsDaily, readNewsDaily, newsDailyEnabled } from "./news-daily.mjs";
import { runPositionManager, runPositionReport, readPositionManager } from "./position-manager.mjs";
import { pmLineBreakerTick, setPmLine } from "./pm-line-breaker.mjs";
import { runLimitCouncil } from "./limit-council.mjs";
import { setStrategyArm, disarmAll, readStrategyArm, dailyLossHit, strategyArmMode, ownerCheck } from "./strategy-arm.mjs";
import { runHealthAlerts, readHealthAlerts } from "./health-alerts.mjs";
import { classifyRejection, recordRejection, webhookLaneStatus } from "./webhook-rejections.mjs";
import { describeDegradedEvidence } from "./natural-language.mjs";
import { interpretWebhookRow, storedIndicatorMetrics } from "./webhook-interpretation.mjs";
import { plainDecisionText } from "./plain-decision.mjs";
import { validateTradePlan } from "./trade-plan.mjs";

function safeKeyPart(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 180);
}

// reconcileLocalComputation now lives in ./parity-sweep.mjs (shared by the queue
// tasks and the scheduled parity sweep); OBSERVED_PREFIX and LOCAL_TTL come from
// there too so the lane's KV layout has a single owner.


function extractText(result: unknown): string {
  return cleanModelText(extractRawText(result));
}

function extractRawText(result: unknown): string {
  return extractModelText(result);
}

/**
 * Owner rule: the decision text a trader reads is natural language. Only the reasoning,
 * confirmation and invalidation sentences may be rewritten; the decision, prices and
 * conditions never change, and the raw reasoner output is kept in the synthesis.
 */
async function plainDecision(env: Env, decision: JsonObject): Promise<JsonObject> {
  try {
    return (await plainDecisionText(env, decision)).decision as JsonObject;
  } catch (error) {
    console.warn("plain_decision_failed", error instanceof Error ? error.message : String(error));
    return decision;
  }
}


function parseDecision(text: string): JsonObject {
  const extracted = extractJsonObject(text);
  if (extracted) {
    try {
      const parsed = extracted;
      const decision = asText(parsed.decision).toUpperCase();
      const nullableNumber = (value: unknown): number | null =>
        typeof value === "number" && Number.isFinite(value) ? value : null;
      const confidence = nullableNumber(parsed.confidence);
      const entry = nullableNumber(parsed.entry_price);
      const stop = nullableNumber(parsed.stop_loss);
      const target = nullableNumber(parsed.take_profit);
      const riskReward = nullableNumber(parsed.risk_reward);
      const positionSize = nullableNumber(parsed.position_size_pct);
      const confidenceValid = parsed.confidence == null || (confidence !== null && confidence >= 0 && confidence <= 1);
      const numericFieldsValid = [parsed.entry_price, parsed.stop_loss, parsed.take_profit, parsed.risk_reward, parsed.position_size_pct]
        .every(value => value == null || (typeof value === "number" && Number.isFinite(value)));
      const pricesValid = entry !== null && entry > 0 && stop !== null && stop > 0 && target !== null && target > 0;
      const directionalPricesValid = decision === "BUY"
        ? entry !== null && stop !== null && target !== null && stop < entry && entry < target
        : decision === "SELL"
          ? entry !== null && stop !== null && target !== null && target < entry && entry < stop
          : true;
      if (["BUY", "SELL", "WAIT", "NO_TRADE"].includes(decision) && confidenceValid && numericFieldsValid) {
        if ((decision === "BUY" || decision === "SELL") &&
          (!pricesValid || !directionalPricesValid || confidence === null || riskReward === null || riskReward <= 0 || positionSize === null || positionSize <= 0 || positionSize > 100)) {
          return {
            decision: "WAIT", confidence: null, entry_price: null, stop_loss: null, take_profit: null,
            risk_reward: null, position_size_pct: null, trade_plan: null,
            reasoning: "Actionable model output lacks valid directional prices, confidence, positive risk/reward, or a positive position size within 0–100%; downgraded to WAIT.",
            raw_response: text
          };
        }
        if (positionSize !== null && (positionSize < 0 || positionSize > 100)) {
          return { decision: "WAIT", confidence: null, entry_price: null, stop_loss: null, take_profit: null, risk_reward: null, position_size_pct: null, trade_plan: null, reasoning: "Model position_size_pct was outside the permitted 0–100 range; downgraded to WAIT.", raw_response: text };
        }
        // trade_plan (RFC_HUD_AGENTS §7) is validated against the decision prices; an invalid plan is dropped, never the decision.
        const planCheck = validateTradePlan(parsed.trade_plan, { decision, entry_price: entry, stop_loss: stop, take_profit: target });
        const tradePlan = planCheck.plan;
        return {
          ...parsed,
          decision,
          confidence,
          entry_price: entry,
          stop_loss: stop,
          take_profit: target,
          risk_reward: riskReward,
          position_size_pct: positionSize,
          trade_plan: tradePlan,
          ...(planCheck.errors.length ? { trade_plan_errors: planCheck.errors } : {}),
          reasoning: asText(parsed.reasoning) || "No reasoning supplied."
        };
      }
    } catch {
      // Fall through to conservative WAIT decision.
    }
  }
  return {
    decision: "WAIT",
    confidence: null,
    entry_price: null,
    stop_loss: null,
    take_profit: null,
    risk_reward: null,
    position_size_pct: null,
    trade_plan: null,
    reasoning: "Model response did not contain a valid decision JSON object.",
    raw_response: text
  };
}

async function sendTelegram(env: Env, text: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  const response = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text,
      disable_web_page_preview: true
    })
  });
  if (!response.ok) {
    throw new Error("Telegram delivery failed with HTTP " + response.status);
  }
}

async function fetchNews(env: Env): Promise<{ available: boolean; articles: unknown[]; article_count: number; reason?: string; fetched_at: string; geopolitics?: unknown[] }> {
  const fetchedAt = new Date().toISOString();
  let body: Record<string, unknown>;
  try {
    if (env.NEWS_INGESTION) {
      body = await env.NEWS_INGESTION.pull({ forceRefresh: false });
    } else {
      if (!env.INGEST_URL || !env.INGEST_SECRET) {
        return { available: false, articles: [], article_count: 0, reason: "News ingestion RPC or HTTP credentials are not configured.", fetched_at: fetchedAt };
      }
      const pullUrl = env.INGEST_URL.replace(/\/+$/, "") + "/pull";
      const response = await fetch(pullUrl, { method: "POST", headers: { "Authorization": "Bearer " + env.INGEST_SECRET, "Accept": "application/json" } });
      if (!response.ok) return { available: false, articles: [], article_count: 0, reason: "Ingestion endpoint returned HTTP " + response.status + " " + response.statusText, fetched_at: fetchedAt };
      body = await response.json() as Record<string, unknown>;
    }
  } catch (error) {
    return { available: false, articles: [], article_count: 0, reason: "Failed to reach ingestion service: " + (error instanceof Error ? error.message : "Unknown error"), fetched_at: fetchedAt };
  }
  let rawArticles: unknown[] | null = null;
  for (const key of ["articles", "data", "results", "items"]) {
    if (Array.isArray(body[key])) { rawArticles = body[key] as unknown[]; break; }
  }
  if (!rawArticles || rawArticles.length === 0) return { available: false, articles: [], article_count: 0, reason: "Ingestion service returned no articles.", fetched_at: fetchedAt };
  // NEWS_GEOPOLITICS_MODE (src/news-geopolitics.mjs hourArticles): off and record store the hour's articles as before (a
  // GEOPOLITICS-only headline left out, the tag dropped from a mixed one); record keeps the pull's separate geopolitical list
  // beside them, for Nexus only.
  const split = hourArticles(rawArticles, (body as { geopolitics?: unknown }).geopolitics, newsGeopoliticsModeOf(env), Date.now(), filterRecentUniqueArticles);
  const articles = split.engine;
  if (articles.length === 0) return { available: false, articles: [], article_count: 0, reason: "No unique articles with a valid publication timestamp from the last hour were available.", fetched_at: fetchedAt };
  return { available: true, articles, article_count: articles.length, fetched_at: fetchedAt, ...(split.geopolitics.length ? { geopolitics: split.geopolitics } : {}) };
}


async function runNewsAnalysis(env: Env): Promise<JsonObject> {
  const traceConversationId = crypto.randomUUID();
  return tracing.enterSpan("invoke_agent", async (agentSpan) => {
    agentSpan.setAttributes({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "xauusd-decision-agent",
      "gen_ai.agent.id": "xauusd-ai-trading-assistant-production",
      "gen_ai.conversation.id": traceConversationId
    });
  const newsEvidence = await fetchNews(env);
  if (!newsEvidence.available || newsEvidence.articles.length === 0) {
    throw new Error("News ingestion unavailable: " + (newsEvidence.reason || "no articles returned"));
  }

  const articles = newsEvidence.articles;
  const digestInput = JSON.stringify(articles.map((item: unknown) => {
    if (item && typeof item === "object") {
      const article = item as JsonObject;
      return { id: article.id, url: article.url, title: article.title, published_at: article.published_at };
    }
    return item;
  }).sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(digestInput));
  const analysisKey = Array.from(new Uint8Array(digest)).map(v => v.toString(16).padStart(2, "0")).join("");

  const cached = await env.DB.prepare(
    "SELECT analysis_key, analyzed_at, fetched_at, article_count, recommendation_json FROM news_analyses WHERE analysis_key = ? LIMIT 1"
  ).bind(analysisKey).first<JsonObject>();
  if (cached) {
    const refreshedAt = new Date().toISOString();
    await env.DB.prepare(
      "UPDATE news_analyses SET fetched_at = ?, analyzed_at = ? WHERE analysis_key = ?"
    ).bind(newsEvidence.fetched_at, refreshedAt, analysisKey).run();
    const latest = {
      status: "ok",
      analysis_type: "fundamental_news",
      deduplicated: true,
      analysis_key: analysisKey,
      fetched_at: newsEvidence.fetched_at,
      analyzed_at: refreshedAt,
      article_count: cached.article_count,
      recommendation: JSON.parse(asText(cached.recommendation_json) || "{}")
    };
    await env.SIGNAL_CACHE.put("latest:news:fundamental", JSON.stringify(latest), { expirationTtl: 60 * 60 * 24 * 7 });
    return latest;
  }

  const evidence = {
    analysis_type: "fundamental_news",
    fetched_at: newsEvidence.fetched_at,
    article_count: newsEvidence.article_count,
    symbols: ["OANDA:XAUUSD", "TVC:USOIL", "TVC:DXY"],
    articles,
    policy: NEWS_KNOWLEDGE,
    // NEWS_GEOPOLITICS_MODE record: the hour's geopolitical headlines, beside the articles (never read as articles).
    ...(newsEvidence.geopolitics?.length ? { geopolitics: newsEvidence.geopolitics } : {})
  };

  // AU1 item 9 (owner 2026-11-28, "jawaban bernomor 1-9 setuju semua"): the news chain's three AI steps (analyst,
  // counselor, reasoner) are removed. The hour's articles are still stored as the evidence News Daily reads
  // (news-daily.mjs); the analysis fields stay in the row (NOT NULL), empty, and the recommendation says no model made one.
  const analystText = "";
  const counselorText = "";
  const reasonerText = "";
  const recommendation: JsonObject = { recommendation: null, confidence: null, source: "ingest_only", rationale: "No model reads the hourly articles any more (AU1 item 9); News Daily reads them." };

  const analyzedAt = new Date().toISOString();
  const result: JsonObject = {
    status: "ok",
    analysis_type: "fundamental_news",
    deduplicated: false,
    analysis_key: analysisKey,
    fetched_at: newsEvidence.fetched_at,
    analyzed_at: analyzedAt,
    article_count: newsEvidence.article_count,
    symbols: evidence.symbols,
    analyst_model: null,
    analyst_output: analystText,
    counselor_model: null,
    counselor_output: counselorText,
    reasoner_model: null,
    reasoner_output: reasonerText,
    recommendation
  };

  await env.DB.prepare(
    "INSERT INTO news_analyses (analysis_key, fetched_at, analyzed_at, article_count, evidence_json, analyst_output, counselor_output, reasoner_output, recommendation_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    analysisKey, newsEvidence.fetched_at, analyzedAt, newsEvidence.article_count,
    JSON.stringify(evidence), analystText, counselorText, reasonerText, JSON.stringify(recommendation)
  ).run();
  await env.SIGNAL_CACHE.put("latest:news:fundamental", JSON.stringify(result), { expirationTtl: 60 * 60 * 24 * 7 });
  return result;

  });
}

async function fetchLatestNewsAnalysis(env: Env): Promise<JsonObject | null> {
  try {
    const row = await env.DB.prepare(
      "SELECT analysis_key, fetched_at, analyzed_at, article_count, evidence_json, analyst_output, counselor_output, reasoner_output, recommendation_json FROM news_analyses ORDER BY analyzed_at DESC LIMIT 1"
    ).first<JsonObject>();
    if (!row) return null;
    let evidence: JsonObject | null = null;
    try {
      const parsed = JSON.parse(asText(row.evidence_json));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) evidence = parsed as JsonObject;
    } catch { /* malformed historical row is treated as missing evidence */ }
    let recommendation: JsonObject = {};
    try {
      const parsed = JSON.parse(asText(row.recommendation_json));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) recommendation = parsed as JsonObject;
    } catch { /* malformed recommendation is not trusted */ }
    return {
      schema_version: NEWS_ANALYSIS_CONTRACT_VERSION,
      status: "ok",
      analysis_type: "fundamental_news",
      analysis_key: asText(row.analysis_key),
      fetched_at: asText(row.fetched_at),
      analyzed_at: asText(row.analyzed_at),
      article_count: Number(row.article_count) || 0,
      symbols: Array.isArray(evidence?.symbols) ? evidence.symbols : [],
      evidence,
      analyst_output: asText(row.analyst_output),
      counselor_output: asText(row.counselor_output),
      reasoner_output: asText(row.reasoner_output),
      recommendation
    };
  } catch {
    return null;
  }
}

async function upsertSynthesis(
  env: Env,
  values: { candleKey: string; ticker: string; timeframe: string; timestamp: string; prophetMetrics: string; gmiMetrics: string; analysis: string; model: string }
): Promise<void> {
  const existing = await env.DB.prepare("SELECT id FROM ai_syntheses WHERE candle_key = ? ORDER BY id DESC LIMIT 1")
    .bind(values.candleKey).first<{ id: number }>();
  if (existing) {
    await env.DB.prepare("UPDATE ai_syntheses SET ticker = ?, timeframe = ?, timestamp = ?, prophet_metrics = ?, gmi_metrics = ?, ai_analysis = ?, ai_model = ? WHERE id = ?")
      .bind(values.ticker, values.timeframe, values.timestamp, values.prophetMetrics, values.gmiMetrics, values.analysis, values.model, existing.id).run();
  } else {
    await env.DB.prepare("INSERT INTO ai_syntheses (candle_key, ticker, timeframe, timestamp, prophet_metrics, gmi_metrics, ai_analysis, ai_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(values.candleKey, values.ticker, values.timeframe, values.timestamp, values.prophetMetrics, values.gmiMetrics, values.analysis, values.model).run();
  }
}

async function upsertTradeDecision(
  env: Env,
  values: { candleKey: string; decision: string; confidence: number | null; entry: number | null; stop: number | null; target: number | null; riskReward: number | null; size: number | null; reasoning: string }
): Promise<void> {
  const existing = await env.DB.prepare("SELECT id FROM trade_decisions WHERE candle_key = ? ORDER BY id DESC LIMIT 1")
    .bind(values.candleKey).first<{ id: number }>();
  if (existing) {
    await env.DB.prepare("UPDATE trade_decisions SET decision = ?, confidence = ?, entry_price = ?, stop_loss = ?, take_profit = ?, risk_reward = ?, position_size_pct = ?, reasoning = ? WHERE id = ?")
      .bind(values.decision, values.confidence, values.entry, values.stop, values.target, values.riskReward, values.size, values.reasoning, existing.id).run();
  } else {
    await env.DB.prepare("INSERT INTO trade_decisions (candle_key, decision, confidence, entry_price, stop_loss, take_profit, risk_reward, position_size_pct, reasoning) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(values.candleKey, values.decision, values.confidence, values.entry, values.stop, values.target, values.riskReward, values.size, values.reasoning).run();
  }
}

async function claimAnalysisRun(env: Env, candleKey: string, inputFingerprint: string): Promise<boolean> {
  const result = await env.DB.prepare(
    "INSERT INTO analysis_runs (candle_key, status, attempt_count, started_at, updated_at, result_json) VALUES (?, 'analyzing', 1, datetime('now'), datetime('now'), json_object('input_fingerprint', ?)) " +
    "ON CONFLICT(candle_key) DO UPDATE SET status = 'analyzing', attempt_count = analysis_runs.attempt_count + 1, started_at = datetime('now'), updated_at = datetime('now'), completed_at = NULL, error_code = NULL, result_json = json_object('input_fingerprint', ?) " +
    "WHERE (analysis_runs.status = 'degraded' AND COALESCE(json_extract(analysis_runs.result_json, '$.input_fingerprint'), '') != ?) OR analysis_runs.status = 'failed' OR (analysis_runs.status = 'analyzing' AND analysis_runs.updated_at < datetime('now', '-10 minutes'))"
  ).bind(candleKey, inputFingerprint, inputFingerprint, inputFingerprint).run();
  return Number(result.meta.changes) > 0;
}

async function setAnalysisRunStatus(env: Env, candleKey: string, status: string, details: JsonObject, errorCode: string | null = null): Promise<void> {
  try {
    const result = await env.DB.prepare(
      "UPDATE analysis_runs SET status = ?, updated_at = datetime('now'), completed_at = CASE WHEN ? = 'complete' THEN datetime('now') ELSE NULL END, error_code = ?, result_json = ? WHERE candle_key = ?"
    ).bind(status, status, errorCode, JSON.stringify(details), candleKey).run();
    if (!Number(result?.meta?.changes || 0)) {
      await env.DB.prepare(
        "INSERT INTO analysis_runs (candle_key, status, attempt_count, started_at, updated_at, completed_at, error_code, result_json) VALUES (?, ?, 1, datetime('now'), datetime('now'), CASE WHEN ? = 'complete' THEN datetime('now') ELSE NULL END, ?, ?)"
      ).bind(candleKey, status, status, errorCode, JSON.stringify(details)).run();
    }
  } catch (error) {
    console.error("analysis_run_status_update_failed", JSON.stringify({
      candle_key: candleKey,
      status,
      message: error instanceof Error ? error.message : "Unknown status update error"
    }));
  }
}




/** How long a local_calculation_reconcile task retries while the other approved records become visible. */
const LOCAL_TRIGGER_RETRY_MS = 4 * 60 * 1000;

/**
 * "local" (default): parity-approved local records drive the chain; "webhook": legacy webhook-driven chain, honoured
 * only while WEBHOOK_INGEST is "on" (C2: otherwise no webhook can arrive and the chain would stall silently).
 */
let indicatorSourceRefusalLogged = false;
function indicatorSourceMode(env: Env): "local" | "webhook" {
  const r = indicatorSourceModeOf(env);
  if (r.refused && !indicatorSourceRefusalLogged) {
    indicatorSourceRefusalLogged = true;
    console.warn(JSON.stringify({ event: "indicator_source_refused", asked: String(env.INDICATOR_SOURCE ?? "").slice(0, 40), used: r.mode }));
  }
  return r.mode;
}

/** ISO bar open time from a "<symbol>:<timeframe>:<open ms>" candle key, or "". */
function candleTimeFromKey(candleKey: string): string {
  const ms = Number(String(candleKey).split(":").pop());
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "";
}

async function runAnalysis(
  env: Env,
  candleKey: string,
  ticker: string,
  timeframe: string,
  webhookPayloads: Record<string, WebhookPayload>
): Promise<{ status: string; missing_evidence: string[] }> {
  return tracing.enterSpan("invoke_agent", async (agentSpan) => {
    agentSpan.setAttributes({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "xauusd-decision-agent",
      "gen_ai.agent.id": "xauusd-ai-trading-assistant-production",
      "gen_ai.conversation.id": candleKey
    });
  // Local-primary architecture (owner decision 2026-11-05): the indicator values the chain reads
  // are the local records. Owner decision 2026-11-09: approved by parity or not (a record parity
  // has not approved is labelled not_parity_approved and read with less weight); the H1 decision
  // never waits on the TradingView webhooks. INDICATOR_SOURCE="webhook" restores the legacy chain.
  const localPrimary = indicatorSourceMode(env) === "local";
  const [newsAnalysis, localCalculations] = await Promise.all([
    fetchLatestNewsAnalysis(env),
    decisionLocalRecords(env, safeKeyPart(candleKey)) as Promise<unknown[]>
  ]);
  const payloads: Record<string, WebhookPayload> = localPrimary
    ? indicatorPayloadsFromLocal(localCalculations, { symbol: ticker, timeframe, candleKey }) as Record<string, WebhookPayload>
    : webhookPayloads;
  const candleTime = asText(payloads.prophet_r38?.candle_time || payloads.prophet_r37_ssot?.candle_time || payloads.gmi_v12_70?.candle_time || payloads.prophet_r38?.timestamp || payloads.prophet_r37_ssot?.timestamp || payloads.gmi_v12_70?.timestamp) || candleTimeFromKey(candleKey);
  const fingerprintLocalCalculations = localCalculations.map((item: any) => ({
    engine: item.engine,
    schema_version: item.schema_version,
    symbol: item.symbol,
    timeframe: item.timeframe,
    candle_time: item.candle_time,
    candle_key: item.candle_key,
    computed_at: item.computed_at,
    calculation_version: item.calculation_version,
    values: item.values,
    provenance: item.provenance
  })).sort((a: any, b: any) => String(a.engine).localeCompare(String(b.engine)));
  const newsAnalyzedAt = Date.parse(asText(newsAnalysis?.analyzed_at));
  const newsFetchedAt = Date.parse(asText(newsAnalysis?.fetched_at));
  const newsNow = Date.now();
  const newsFreshness = Number.isFinite(newsAnalyzedAt) && Number.isFinite(newsFetchedAt) &&
    newsNow - newsAnalyzedAt <= NEWS_MAX_AGE_MS &&
    newsNow - newsFetchedAt <= NEWS_MAX_AGE_MS &&
    newsAnalyzedAt <= newsNow + 5 * 60 * 1000 &&
    newsFetchedAt <= newsNow + 5 * 60 * 1000;
  const fingerprintInput = JSON.stringify({
    candleKey, ticker, timeframe, payloads, localCalculations: fingerprintLocalCalculations, knowledge_sha256: KNOWLEDGE_SHA,
    news: {
      analysis_key: newsAnalysis?.analysis_key,
      status: newsAnalysis?.status,
      article_count: newsAnalysis?.article_count,
      recommendation: newsAnalysis?.recommendation,
      fresh: newsFreshness
    }
  });
  const fingerprintDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprintInput));
  const inputFingerprint = Array.from(new Uint8Array(fingerprintDigest)).map(value => value.toString(16).padStart(2, "0")).join("");
  const claimed = await claimAnalysisRun(env, candleKey, inputFingerprint);
  if (!claimed) return { status: "already_processed", missing_evidence: [] };

  let informational5mContext: unknown = null;
  try {
    const raw = await env.SIGNAL_CACHE?.get("context:m5:latest");
    if (raw) {
      const parsed = JSON.parse(raw);
      const fresh = freshM5Context(parsed, Date.now());
      // recent_bars feed only the live room; the H1 chain keeps the compact context.
      if (fresh) {
        const { recent_bars: _bars, ...compact } = fresh as JsonObject;
        // B2: the context's bar is labelled VERIFIED 5m only while prophet_m5 and gmi_m5 are
        // approved and that bar's observed 5m records come from them (as in the live room).
        // Either way it stays context: it never changes the H1 decision or prices.
        let verification: JsonObject = { verified: false, label: M5_UNVERIFIED_LABEL };
        try {
          const reading = await verifiedM5Reading(env, String(compact.candle_time)) as JsonObject;
          verification = reading.verified
            ? { verified: true, label: M5_VERIFIED_LABEL, trust_status: "approved_by_parity", summary: reading.summary as string }
            : { verified: false, label: M5_UNVERIFIED_LABEL, reason: (reading.reason as string) || "unverified" };
        } catch { /* stays unverified */ }
        informational5mContext = { ...compact, verification };
      }
    }
  } catch { informational5mContext = null; }

  const fusion = buildEvidenceFusion({
    candleKey,
    symbol: ticker,
    timeframe,
    candleTime,
    webhookPayloads,
    localCalculations,
    newsAnalysis,
    informational5mContext,
    webhookLane: localPrimary ? "calibration" : "required",
    // Owner decision 2026-11-09: the H1 decision is the agents' quorum; only an unusable candle stops it.
    decisionMode: localPrimary ? "quorum" : "evidence"
  });
  const newsEvidence = {
    available: Boolean(fusion.fundamental_news_analysis),
    article_count: Number(fusion.fundamental_news_analysis?.article_count) || 0,
    fetched_at: asText(fusion.fundamental_news_analysis?.fetched_at),
    analyzed_at: asText(fusion.fundamental_news_analysis?.analyzed_at),
    analysis_key: asText(fusion.fundamental_news_analysis?.analysis_key),
    reason: fusion.fundamental_news_analysis ? undefined : "No fresh, valid completed fundamental news analysis is available."
  };

  const evidence = {
    schema_version: fusion.schema_version,
    candle_key: candleKey,
    ticker,
    timeframe,
    candle_time: candleTime,
    input_lanes: fusion.input_lanes,
    source_payloads: payloads,
    indicator_source: localPrimary ? "local_computation" : "tradingview_webhook",
    local_calculation_evidence: fusion.local_calculations,
    fundamental_news_analysis: fusion.fundamental_news_analysis,
    informational_5m_context: fusion.informational_5m_context,
    evidence_fusion: fusion,
    policy: TECHNICAL_KNOWLEDGE,
    news_evidence: newsEvidence
  };

  if (!fusion.complete) {
    const timestamp = new Date().toISOString();
    // Plain language for the dashboard and Telegram; the machine-readable lists stay in evidence_fusion.
    const reasoning = describeDegradedEvidence(fusion.missing_evidence, fusion.validation_errors);
    const decision: JsonObject = {
      decision: "WAIT", confidence: null, entry_price: null, stop_loss: null, take_profit: null,
      risk_reward: null, position_size_pct: null, reasoning, confirmation: null, invalidation: null
    };
    const synthesis = {
      candle_key: candleKey, ticker, timeframe, timestamp, evidence_fusion: fusion,
      analysis_chain_status: "not_invoked_due_to_degraded_evidence",
      analyst_model: env.AI_MODEL_ANALYST, analyst_output: null,
      counselor_model: env.AI_MODEL_COUNSELOR, counselor_output: null,
      reasoner_model: env.AI_MODEL_REASONER, reasoner_output: null,
      news_evidence: newsEvidence, decision
    };
    // Persist the fail-closed WAIT synthesis to the same read models used by the dashboard.
    // This is not an AI invocation and never promotes incomplete evidence into a trade.
    await upsertSynthesis(env, {
      candleKey,
      ticker,
      timeframe,
      timestamp,
      prophetMetrics: JSON.stringify({
        prophet_r38: storedIndicatorMetrics(payloads.prophet_r38),
        prophet_r37_ssot: storedIndicatorMetrics(payloads.prophet_r37_ssot)
      }),
      gmiMetrics: JSON.stringify(storedIndicatorMetrics(payloads.gmi_v12_70)),
      analysis: JSON.stringify(synthesis),
      model: [env.AI_MODEL_ANALYST, env.AI_MODEL_COUNSELOR, env.AI_MODEL_REASONER].join(",")
    });
    await upsertTradeDecision(env, {
      candleKey,
      decision: "WAIT",
      confidence: null,
      entry: null,
      stop: null,
      target: null,
      riskReward: null,
      size: null,
      reasoning
    });
    await env.SIGNAL_CACHE.put("latest:" + safeKeyPart(ticker) + ":" + safeKeyPart(timeframe), JSON.stringify(synthesis), { expirationTtl: 60 * 60 * 24 * 7 });
    try {
      await notifyH1Decision(env, { candleKey, action: "WAIT", send: (text: string) => sendTelegram(env, text),
        text: ["XAUUSD AI DECISION SUPPORT", "Symbol: " + ticker, "Timeframe: " + timeframe, "Candle: " + candleKey, "Decision: WAIT", "Reason: " + reasoning.slice(0, 900), "Note: advisory only; no trade was executed."].join("\n") });
    } catch (error) {
      console.error("telegram_delivery_failed", JSON.stringify({ candle_key: candleKey, message: error instanceof Error ? error.message : "Unknown notification error" }));
    }
    const details: JsonObject = {
      input_fingerprint: inputFingerprint,
      status: "degraded",
      missing_evidence: fusion.missing_evidence,
      validation_errors: fusion.validation_errors,
      timestamp,
      decision,
      evidence_fusion: {
        schema_version: fusion.schema_version,
        candle_key: fusion.candle_key,
        symbol: fusion.symbol,
        timeframe: fusion.timeframe,
        candle_time: fusion.candle_time,
        webhook_sources: fusion.webhook_sources,
        local_calculation_versions: Object.fromEntries(Object.entries(fusion.local_calculations).map(([name, item]: [string, any]) => [name, item.calculation_version])),
        news_analysis_key: asText(fusion.fundamental_news_analysis?.analysis_key),
        news_analyzed_at: asText(fusion.fundamental_news_analysis?.analyzed_at)
      }
    };
    await env.WEBHOOK_BUFFER.put("analysis:" + safeKeyPart(candleKey), JSON.stringify({ ...details, created_at: timestamp, sources: Object.keys(payloads), decision: synthesis }), { expirationTtl: 60 * 60 * 24 * 14 });
    await setAnalysisRunStatus(env, candleKey, "degraded", details, "required_evidence_unavailable");
    return { status: "degraded", missing_evidence: fusion.missing_evidence };
  }

  // The H1 decision by Consensus Discussion (owner decision 2026-11-07): no model runs at the
  // close. The fused evidence is parked until the 1H War Room has spoken; the Reasoner then
  // decides last, from the room's consensus (finalizeH1Decision). Analyst and Counselor are retired.
  const parkedAt = new Date().toISOString();
  await env.WEBHOOK_BUFFER.put(H1_PENDING_PREFIX + safeKeyPart(candleKey), JSON.stringify({
    candle_key: candleKey, ticker, timeframe, parked_at: parkedAt, input_fingerprint: inputFingerprint, local_primary: localPrimary,
    sources: Object.keys(payloads), evidence, news_evidence: newsEvidence,
    prophet_metrics: JSON.stringify({ prophet_r38: storedIndicatorMetrics(payloads.prophet_r38), prophet_r37_ssot: storedIndicatorMetrics(payloads.prophet_r37_ssot) }),
    gmi_metrics: JSON.stringify(storedIndicatorMetrics(payloads.gmi_v12_70))
  }), { expirationTtl: H1_PENDING_TTL_S });
  await setAnalysisRunStatus(env, candleKey, "analyzing", { input_fingerprint: inputFingerprint, parked_at: parkedAt, chain: H1_CHAIN, stage: AWAITING_CONSENSUS }, AWAITING_CONSENSUS);
  // A chart without a War Room (only H1 has one) never gets a consensus: decide now (fail-closed).
  if (candleKey.split(":")[2] !== "60" || !h1BarTimes(candleKey)) await finalizeH1Decision(env, candleKey, { force: true });
  // The 1H room right away (owner request 2026-11-07), not at the next sweep.
  else await enqueueH1Room(env, candleKey);
  return { status: AWAITING_CONSENSUS, missing_evidence: fusion.missing_evidence };
  });
}

/** Enqueues the 1H room of a parked bar (src/h1-consensus.mjs). The sweep stays the fallback. */
async function enqueueH1Room(env: Env, candleKey: string): Promise<void> {
  if (!tfThreadsEnabled(env)) return;
  try {
    await sendQueueTask(env.XAUUSD_EVENTS, buildH1RoomTask({ candleKey }) as unknown as QueueTask);
  } catch (error) {
    console.error("h1_room_enqueue_failed", JSON.stringify({ candle_key: candleKey, error: error instanceof Error ? error.message : String(error) }));
  }
}

/**
 * The h1_room task: waits (redelivered every minute) for the bar's HUD snapshot until
 * H1_ROOM_HUD_WAIT_MS after the close, runs the 1H War Room, and the Reasoner decides as soon as
 * the room concludes. A room still waiting for its bar or its quorum is redelivered; the sweep
 * finishes anything the task could not.
 */
async function processH1RoomTask(env: Env, task: { candle_key: string }): Promise<void> {
  const key = task.candle_key;
  const retry = (why: string) => Object.assign(new Error("h1 room " + why), { name: "H1RoomPending", retryDelaySeconds: H1_ROOM_RETRY_S });
  if (!tfThreadsEnabled(env)) return;
  let hud: string | null = null;
  try { hud = await env.SIGNAL_CACHE.get("hud:60:" + key); } catch { hud = null; }
  if (h1RoomGate({ candleKey: key, now: Date.now(), hudReady: Boolean(hud) }) === "wait_for_hud") throw retry("waiting for its HUD snapshot");
  try { await env.SIGNAL_CACHE.put(H1_ROOM_LOCK_PREFIX + key, new Date().toISOString(), { expirationTtl: H1_ROOM_LOCK_TTL_S }); } catch { /* best effort */ }
  let result: Record<string, unknown>;
  try {
    result = await runTimeframeThread(env, { chart: "H1", candleKey: key });
  } finally {
    try { await env.SIGNAL_CACHE.delete(H1_ROOM_LOCK_PREFIX + key); } catch { /* expires on its own */ }
  }
  console.log("h1_room", JSON.stringify({ candle_key: key, ...result }));
  if (result.status === "no_bar" || result.status === "waiting_for_quorum") throw retry(String(result.status));
  if (result.status === "complete" || result.status === "already_complete") {
    const finalized = await finalizeH1Decision(env, key);
    console.log("h1_consensus_decision", JSON.stringify({ candle_key: key, via: "h1_room", ...finalized }));
    // ADR-0015: the concluded 1H room and the decision it feeds, to the open pages.
    if (result.status === "complete") await publishMarket(env, { threads: true, decision: true });
  }
  // Aether A7: the shadow calls of approved notes, after the decision (a no-op when disabled).
  const shadow = await runShadowJob(result);
  if (shadow) console.log("shadow_knowledge", JSON.stringify({ candle_key: key, ...shadow }));
}

/** Evidence-fusion fields kept in analysis_runs.result_json. */
function fusionDetails(fusion: any): JsonObject {
  return {
    schema_version: fusion.schema_version,
    candle_key: fusion.candle_key,
    symbol: fusion.symbol,
    timeframe: fusion.timeframe,
    candle_time: fusion.candle_time,
    webhook_sources: fusion.webhook_sources,
    local_calculation_versions: Object.fromEntries(Object.entries(fusion.local_calculations || {}).map(([name, item]: [string, any]) => [name, item?.calculation_version])),
    news_analysis_key: asText(fusion.fundamental_news_analysis?.analysis_key),
    news_analyzed_at: asText(fusion.fundamental_news_analysis?.analyzed_at)
  };
}

/**
 * The Reasoner decides LAST (owner decision 2026-11-07): once the 1H War Room of the bar has
 * concluded, or H1_CONSENSUS_FALLBACK_MS (45 minutes) after the close with whoever spoke, it reads
 * the room's communication bus, Consensus Discussion and conclusion beside the parked evidence
 * and writes the H1 decision. An empty room gives a fail-closed WAIT without a model call.
 * Idempotent: only the caller that moves the run's stage (error_code) from awaiting_consensus to
 * finalizing decides; status stays "analyzing" until the decision is written (CHECK constraint).
 */
async function finalizeH1Decision(env: Env, candleKey: string, { now = Date.now(), force = false }: { now?: number; force?: boolean } = {}): Promise<JsonObject> {
  let room: any = null;
  try { room = await readTimeframeThread(env.DB, "H1", { candleKey, env }); } catch { room = null; }
  const consensus = consensusInput(room);
  if (!force && !finalizeDue({ candleKey, now, roomConcluded: consensus.status === "concluded" })) return { status: "waiting_for_room", consensus: consensus.status };
  const claim = await env.DB.prepare(
    "UPDATE analysis_runs SET error_code = 'finalizing', updated_at = datetime('now') WHERE candle_key = ? AND status = 'analyzing' AND (error_code = 'awaiting_consensus' OR (error_code = 'finalizing' AND updated_at < datetime('now', '-10 minutes')))"
  ).bind(candleKey).run();
  if (!Number(claim?.meta?.changes || 0)) return { status: "not_pending" };
  let parked: any = null;
  try { parked = JSON.parse((await env.WEBHOOK_BUFFER.get(H1_PENDING_PREFIX + safeKeyPart(candleKey))) || "null"); } catch { parked = null; }
  if (!parked?.evidence) {
    // A failed run is re-analysed by the backfill, which parks the evidence again.
    await setAnalysisRunStatus(env, candleKey, "failed", { reason: "The parked evidence of the bar is missing." }, "h1_pending_evidence_missing");
    return { status: "failed", error: "h1_pending_evidence_missing" };
  }
  const evidence = parked.evidence;
  const fusion = evidence.evidence_fusion || {};
  const ticker = asText(parked.ticker), timeframe = asText(parked.timeframe);
  const isH1 = candleKey.split(":")[2] === "60";

  let decision: JsonObject;
  let overridden = false;
  // Owner decision 2026-11-09: the H1 decision is the room's quorum; a BUY or SELL takes its prices
  // from the Key Level Agent's zones (the strategy engine's tradeLevels), or stays WAIT without them.
  const quorum = quorumOf(consensus);
  let plan: JsonObject | null = null;
  if (quorum.stance === "BUY" || quorum.stance === "SELL") {
    try {
      // The 1-hour chart's own levels only (owner decisions 2026-11-09: independent timeframes).
      plan = ownTimeframePlan(await loadOwnTimeframePlanInputs(env), quorum.stance === "BUY" ? 1 : -1) as JsonObject | null;
    } catch (error) {
      console.error("h1_quorum_plan_failed", JSON.stringify({ candle_key: candleKey, message: error instanceof Error ? error.message : String(error) }));
      plan = null;
    }
  }
  if (consensus.status === "empty") {
    decision = isH1 ? emptyConsensusDecision() : { ...emptyConsensusDecision(), reasoning: "This chart has no War Room, so there is no consensus to decide from. The decision stays WAIT." };
  } else {
    // RM1 (owner 2026-11-28, "Hapus saja h1 reasoner"): no model call. The quorum and the plan decide (applyQuorum,
    // as before); the reasoning is built from the quorum, the room's conclusion and the plan (quorumDecisionInput),
    // then put in plain words as before (plain_decision).
    const guarded = applyQuorum(quorumDecisionInput({ consensus, quorum, plan }), { quorum, plan });
    overridden = guarded.overridden;
    decision = await plainDecision(env, guarded.decision as JsonObject);
  }

  const timestamp = new Date().toISOString();
  const synthesis = {
    candle_key: candleKey, ticker, timeframe, timestamp,
    evidence_fusion: fusion,
    analysis_chain: H1_CHAIN,
    consensus: consensusSummary(consensus, { overridden, quorum, plan, decidedAfterCloseS: h1BarTimes(candleKey) ? Math.round((Date.now() - (h1BarTimes(candleKey) as { close: number }).close) / 1000) : null }),
    // RM1: no model writes the H1 decision; both keys stay for readers, null.
    reasoner_model: null,
    reasoner_output: null,
    news_evidence: parked.news_evidence ?? evidence.news_evidence ?? null,
    decision
  };
  await upsertSynthesis(env, {
    candleKey, ticker, timeframe, timestamp,
    prophetMetrics: asText(parked.prophet_metrics) || "{}",
    gmiMetrics: asText(parked.gmi_metrics) || "{}",
    analysis: JSON.stringify(synthesis),
    model: H1_DECISION_MODEL
  });
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const confidence = num(decision.confidence);
  const reasoning = asText(decision.reasoning);
  const action = asText(decision.decision) || "WAIT";
  await upsertTradeDecision(env, {
    candleKey, decision: action, confidence,
    entry: num(decision.entry_price), stop: num(decision.stop_loss), target: num(decision.take_profit),
    riskReward: num(decision.risk_reward), size: num(decision.position_size_pct), reasoning
  });
  await env.SIGNAL_CACHE.put("latest:" + safeKeyPart(ticker) + ":" + safeKeyPart(timeframe), JSON.stringify(synthesis), { expirationTtl: 60 * 60 * 24 * 7 });
  try {
    // Owner decision 2026-11-08: only a BUY/SELL or a changed decision is sent (src/h1-telegram.mjs).
    await notifyH1Decision(env, { candleKey, action, send: (text: string) => sendTelegram(env, text), text: [
      "XAUUSD AI DECISION SUPPORT",
      "Symbol: " + ticker,
      "Timeframe: " + timeframe,
      "Candle: " + candleKey,
      "Decision: " + action,
      "Confidence: " + (confidence === null ? "not provided" : Math.round(confidence * 100) + "%"),
      "Reason: " + reasoning.slice(0, 900),
      "Note: advisory only; no trade was executed."
    ].join("\n") });
  } catch (error) {
    console.error("telegram_delivery_failed", JSON.stringify({ candle_key: candleKey, message: error instanceof Error ? error.message : "Unknown notification error" }));
  }
  await env.WEBHOOK_BUFFER.put("analysis:" + safeKeyPart(candleKey), JSON.stringify({
    status: "complete", created_at: timestamp, sources: parked.sources ?? [], decision: synthesis,
    missing_evidence: fusion.missing_evidence ?? [], validation_errors: fusion.validation_errors ?? []
  }), { expirationTtl: 60 * 60 * 24 * 14 });
  await setAnalysisRunStatus(env, candleKey, "complete", {
    input_fingerprint: parked.input_fingerprint,
    chain: H1_CHAIN,
    consensus: synthesis.consensus,
    missing_evidence: fusion.missing_evidence ?? [],
    validation_errors: fusion.validation_errors ?? [],
    decision: synthesis.decision,
    evidence_fusion: fusionDetails(fusion)
  }, null);
  return { status: "complete", decision: action, consensus: consensus.status, guard_overridden: overridden };
}

/** The Reasoner's H1 decision of one bar, for the 1H tab: decided, awaiting the room, or not started. */
async function reasonerDecisionOf(env: Env, candleKey: string): Promise<JsonObject> {
  try {
    const run = await env.DB.prepare("SELECT status, error_code FROM analysis_runs WHERE candle_key = ?").bind(candleKey).first<{ status: string; error_code: string | null }>();
    if (!run) return { status: "not_started" };
    if (run.status === "analyzing") return { status: run.error_code === "finalizing" ? "deciding" : "awaiting_consensus", fallback_minutes: H1_CONSENSUS_FALLBACK_MS / 60_000 };
    const row = await env.DB.prepare("SELECT ai_analysis FROM ai_syntheses WHERE candle_key = ? ORDER BY id DESC LIMIT 1").bind(candleKey).first<{ ai_analysis: string }>();
    const synth = row ? JSON.parse(row.ai_analysis || "{}") : {};
    const d = synth.decision || {};
    return {
      status: run.status === "complete" ? "decided" : run.status, chain: synth.analysis_chain ?? null,
      decision: asText(d.decision) || null, confidence: typeof d.confidence === "number" ? d.confidence : null,
      reasoning: asText(d.reasoning) || null, consensus: synth.consensus ?? null, decided_at: synth.timestamp ?? null
    };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * The sweep's side of the 45-minute fallback: every H1 bar still awaiting its decision is
 * finalized once its room concluded or 45 minutes passed since the close.
 */
async function finalizePendingH1Decisions(env: Env, now = Date.now()): Promise<JsonObject> {
  const since = new Date(now - H1_PENDING_LOOKBACK_MS).toISOString().replace("T", " ").slice(0, 19);
  const rows = ((await env.DB.prepare(
    "SELECT candle_key FROM analysis_runs WHERE status = 'analyzing' AND (error_code = 'awaiting_consensus' OR (error_code = 'finalizing' AND updated_at < datetime('now', '-10 minutes'))) AND updated_at >= ? ORDER BY candle_key LIMIT 6"
  ).bind(since).all<{ candle_key: string }>()).results) || [];
  const out: JsonObject = {};
  for (const row of rows) {
    try { out[row.candle_key] = await finalizeH1Decision(env, row.candle_key, { now }); }
    catch (error) { out[row.candle_key] = { status: "error", message: error instanceof Error ? error.message.slice(0, 200) : String(error) }; }
  }
  return { pending: rows.length, results: out };
}
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.WEBHOOK_SECRET) {
    return json({ error: "WEBHOOK_SECRET is not configured" }, 503);
  }

  const limitedBody = await readBodyLimited(request, 65536).catch(() => null);
  if (!limitedBody) return json({ error: "Unable to read request body" }, 400);
  if (limitedBody.tooLarge) return json({ error: "Payload exceeds 64 KiB limit" }, 413);
  let body: WebhookPayload;
  let normalizedTokens = 0;
  try {
    // TradingView alerts can contain bare NaN/Infinity (Pine str.tostring(na)); map them to null.
    const parsed = parseTradingViewJson(limitedBody.text);
    body = parsed.value as WebhookPayload;
    normalizedTokens = parsed.normalized_tokens;
  } catch {
    return json({ error: "Request body must be valid JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Request body must be a JSON object" }, 400);
  }

  const headerSecret = request.headers.get("x-webhook-secret") || "";
  const bodySecret = asText(body.secret);
  if (headerSecret !== env.WEBHOOK_SECRET && bodySecret !== env.WEBHOOK_SECRET) {
    // Keep why (no part of either secret) so a 401 in TradingView's log can be explained.
    await recordRejection(env.DB, classifyRejection({ headerSecret, bodySecret, expected: env.WEBHOOK_SECRET }), {
      source: asText(body.source), timeframe: asText(body.timeframe), candleTime: asText(body.candle_time || body.timestamp),
      contentType: request.headers.get("content-type"), userAgent: request.headers.get("user-agent"),
      receivedSecret: bodySecret || headerSecret, expectedSecret: env.WEBHOOK_SECRET
    });
    return json({ error: "Unauthorized" }, 401);
  }

  const source = normalizeSource(body.source);
  if (!source) {
    return json({
      error: "Unsupported source",
      accepted_sources: ["prophet_r38", "prophet_r37_ssot", "gmi_v12_70", "prophet_r38_hud", "gmi_v12_70_hud", "gmi_v12_70_adopt_hud", "prophet_r38_adopt_hud", "probe_mizan_hud"]
    }, 400);
  }

  const ticker = asText(body.ticker || body.symbol);
  const timeframe = asText(body.timeframe);
  const candleTime = asText(body.candle_time || body.timestamp);
  if (!ticker || !timeframe || !candleTime) {
    return json({ error: "ticker/symbol, timeframe, and candle_time/timestamp are required" }, 400);
  }

  const candleKey = safeKeyPart(asText(body.candle_key) || [ticker, timeframe, candleTime].join(":"));
  if (asText(body.candle_key) && asText(body.candle_key) !== safeKeyPart(asText(body.candle_key))) {
    return json({ error: "candle_key contains unsupported characters" }, 400);
  }
  const cleanBody = stripCredentialFields(body) as WebhookPayload;
  const storedPayload: WebhookPayload = { ...cleanBody, schema_version: WEBHOOK_EVIDENCE_CONTRACT_VERSION, source, ticker, timeframe, candle_time: candleTime, candle_key: candleKey };
  delete storedPayload.secret;

  await env.DB.prepare(
    "INSERT INTO webhook_sources (candle_key, source, payload) VALUES (?, ?, ?) ON CONFLICT(candle_key, source) DO UPDATE SET payload = excluded.payload, received_at = datetime('now')"
  ).bind(candleKey, source, JSON.stringify(storedPayload)).run();

  await env.WEBHOOK_BUFFER.put("candle:" + candleKey + ":" + source, JSON.stringify(storedPayload), {
    expirationTtl: 60 * 60 * 24 * 14
  });
  // Only analysis timeframes (H1 in production) start the AI chain. Other timeframes,
  // such as 5m or 15m parity comparators, are stored for parity and nothing else.
  // HUD comparator sources (*_hud) are parity evidence only: they never start the AI chain.
  const storedOnlyReason = isHudSource(source)
    ? "hud_comparator_source"
    : !analysisAllowedForTimeframe(timeframe, env.ANALYSIS_TIMEFRAMES || "60") ? "timeframe_not_analysed" : null;
  if (storedOnlyReason) {
    return json({
      status: "accepted", candle_key: candleKey, source,
      analysis_status: "stored_only", queued: false, reason: storedOnlyReason,
      normalized_non_finite_tokens: normalizedTokens
    }, 202);
  }
  const task = buildWebhookQueueTask({
    candleKey, source, ticker, timeframe, enqueuedAt: new Date().toISOString()
  });
  try {
    await sendQueueTask(env.XAUUSD_EVENTS, task);
  } catch (error) {
    console.error("webhook_queue_send_failed", JSON.stringify({
      event_id: task.event_id, source,
      error_name: error instanceof Error ? error.name : "UnknownError"
    }));
    return json({ error: "Failed to durably enqueue webhook event", event_id: task.event_id }, 503);
  }
  return json({
    status: "accepted", candle_key: candleKey, source,
    analysis_status: "queued", queued: true, event_id: task.event_id,
    normalized_non_finite_tokens: normalizedTokens
  }, 202);
}

/**
 * local_computation ingest shared by the authenticated HTTP endpoint and the
 * RPC entrypoint (LocalComputationIngress). Records are stored as observed;
 * only parity-approved identities enter the trusted lane.
 */
async function ingestLocalCalculation(env: Env, payload: unknown): Promise<{ status: number; body: JsonObject }> {
  const preliminary = validateLocalCalculation(payload);
  if (!preliminary.valid && preliminary.errors.some(error => error !== "calculation_stale" && error !== "computed_at_in_future")) {
    return { status: 400, body: { error: "Invalid local calculation contract", validation_errors: preliminary.errors } };
  }
  const record = payload as Record<string, unknown>;
  if (containsCredentialFields(record)) {
    return { status: 400, body: { error: "Credential-like fields are not permitted in evidence payloads" } };
  }
  const key = safeKeyPart(asText(record.candle_key));
  const engine = asText(record.engine);
  // Only the decision lane's engines are ingested (S4, 2026-11-28, retired gmi_hud and the adoption records).
  if (!key || !INGEST_ENGINES.includes(engine)) {
    return { status: 400, body: { error: "Invalid candle_key or engine" } };
  }
  const validation = validateLocalCalculation(record, {
    symbol: asText(record.symbol),
    timeframe: asText(record.timeframe),
    candle_key: key,
    candle_time: asText(record.candle_time)
  });
  if (!validation.valid) return { status: 400, body: { error: "Invalid or stale local calculation contract", validation_errors: validation.errors } };
  const identity = identityOf(record);
  if (!identity) return { status: 400, body: { error: "Local calculation provenance must carry SHA-256 source_hash and implementation_hash" } };
  const stored = {
    schema_version: record.schema_version,
    engine,
    symbol: record.symbol,
    timeframe: record.timeframe,
    candle_time: record.candle_time,
    candle_key: key,
    computed_at: record.computed_at,
    calculation_version: record.calculation_version,
    values: record.values,
    provenance: record.provenance,
    // The MT5 fallback (docs/RFC_MT5_FALLBACK.md): built on the broker's bars while TradingView was down.
    // TV-exit #2: or on MT5 as the primary feed ("mt5", "mt5_executor"); src/feed.mjs FEED_LABELS.
    ...(await (async () => { const own = feedLabel(record.feed); const f = own !== "tradingview" ? own : await feedAt(env, keyCloseOf(key) ?? NaN); return f !== "tradingview" ? { feed: f } : {}; })()),
    received_at: new Date().toISOString()
  };
  // Persist the observed output and identity before queueing reconciliation.
  await ensureSchema(env.DB);
  await registerIdentity(env.DB, identity);
  await env.WEBHOOK_BUFFER.put(OBSERVED_PREFIX + key + ":" + engine, JSON.stringify(stored), LOCAL_TTL);

  const task = buildLocalCalculationQueueTask({
    candleKey: key,
    engine,
    ticker: asText(record.symbol),
    timeframe: asText(record.timeframe),
    candleTime: asText(record.candle_time),
    enqueuedAt: new Date().toISOString()
  });
  try {
    await sendQueueTask(env.XAUUSD_EVENTS, task);
  } catch (error) {
    console.error("local_calculation_queue_send_failed", JSON.stringify({
      event_id: task.event_id, engine,
      error_name: error instanceof Error ? error.name : "UnknownError"
    }));
    return { status: 503, body: { error: "Failed to durably enqueue local calculation" } };
  }
  return {
    status: 202,
    body: {
      status: "accepted", schema_version: record.schema_version, engine,
      candle_key: key, trust_status: "candidate_pending_parity",
      analysis_status: "queued", queued: true, event_id: task.event_id
    }
  };
}

async function processWebhookReconcileTask(env: Env, task: Extract<QueueTask, { kind: "webhook_reconcile" }>): Promise<void> {
  await reconcileLocalComputation(env, task.candle_key);
  // Parity runs on every timeframe; only analysis timeframes (H1 in production) start the AI chain.
  if (!analysisAllowedForTimeframe(task.timeframe, env.ANALYSIS_TIMEFRAMES || "60")) return;
  // Local-primary: a webhook only calibrates the local engines and never starts the chain.
  if (indicatorSourceMode(env) === "local") return;
  const required = (env.REQUIRED_SOURCES || "prophet_r38,prophet_r37_ssot,gmi_v12_70").split(",").map(value => value.trim()).filter(Boolean);
  const payloads = await loadWebhookPayloadsFromD1(env, task.candle_key, required);
  const missing = required.filter(source => !payloads[source]);
  await env.WEBHOOK_BUFFER.put("reconciled:" + safeKeyPart(task.candle_key) + ":" + task.source, JSON.stringify({
    status: missing.length ? "waiting_for_sources" : "sources_complete",
    candle_key: task.candle_key, source: task.source,
    received_sources: Object.keys(payloads), missing_sources: missing,
    reconciled_at: new Date().toISOString()
  }), LOCAL_TTL);
  if (missing.length) return;
  const existing = await env.WEBHOOK_BUFFER.get("analysis:" + safeKeyPart(task.candle_key));
  if (existing) {
    try { if ((JSON.parse(existing) as JsonObject).status === "complete") return; } catch { /* retry */ }
  }
  try {
    await runAnalysis(env, task.candle_key, task.ticker, task.timeframe, payloads);
  } catch (error) {
    await setAnalysisRunStatus(env, task.candle_key, "failed", {
      message: error instanceof Error ? error.message : "Unknown analysis error", event_id: task.event_id
    }, "analysis_failed");
    throw error;
  }
}

async function processLocalCalculationReconcileTask(env: Env, task: Extract<QueueTask, { kind: "local_calculation_reconcile" }>): Promise<void> {
  await reconcileLocalComputation(env, task.candle_key);
  // Parity runs on every timeframe; only analysis timeframes (H1 in production) start the AI chain.
  if (!analysisAllowedForTimeframe(task.timeframe, env.ANALYSIS_TIMEFRAMES || "60")) return;
  const required = (env.REQUIRED_SOURCES || "prophet_r38,prophet_r37_ssot,gmi_v12_70").split(",").map(value => value.trim()).filter(Boolean);
  const localRecords = await decisionLocalRecords(env, task.candle_key);
  if (localRecords.length < LOCAL_ENGINES.length) {
    // Local-primary: these records are the trigger. Right after publication the other
    // engines' records may not be visible here yet (KV across locations), so retry for a
    // few minutes instead of waiting for the 15-minute sweep; the sweep stays the backstop.
    const enqueuedMs = Date.parse(asText(task.enqueued_at));
    if (indicatorSourceMode(env) === "local" && Number.isFinite(enqueuedMs) && Date.now() - enqueuedMs < LOCAL_TRIGGER_RETRY_MS) {
      throw Object.assign(new Error("local records not all visible yet"), { name: "RetryableError" });
    }
    return;
  }
  const payloads = await loadWebhookPayloadsFromD1(env, task.candle_key, required);
  // Local-primary: the local records are enough; webhooks are calibration only.
  if (indicatorSourceMode(env) !== "local" && !required.every(source => payloads[source])) return;
  const existing = await env.WEBHOOK_BUFFER.get("analysis:" + safeKeyPart(task.candle_key));
  if (existing) {
    try { if ((JSON.parse(existing) as JsonObject).status === "complete") return; } catch { /* retry */ }
  }
  try {
    await runAnalysis(env, task.candle_key, task.ticker, task.timeframe, payloads);
  } catch (error) {
    await setAnalysisRunStatus(env, task.candle_key, "failed", {
      message: error instanceof Error ? error.message : "Unknown analysis error", event_id: task.event_id
    }, "analysis_failed");
    throw error;
  }
}

async function processQueueTask(env: Env, task: QueueTask): Promise<void> {
  await tracing.enterSpan("process_queue", async span => {
    span.setAttributes({
      "messaging.system": "cloudflare_queues",
      "messaging.destination.name": "xauusd-webhook-events",
      "messaging.operation.type": "process",
      "messaging.message.id": task.event_id,
      "cryptophys.queue.task_kind": task.kind,
      "cryptophys.candle_key": task.candle_key
    });
    if (task.kind === "webhook_reconcile") return processWebhookReconcileTask(env, task);
    if (task.kind === "local_calculation_reconcile") return processLocalCalculationReconcileTask(env, task);
    if (task.kind === "analysis") {
      // The /v1/analyze bundle path is retired (owner 2026-11-15: "setujui semua"; unused since 2026-11-11): acknowledged.
      console.log("analysis_bundle_retired", JSON.stringify({ candle_key: (task as { candle_key?: string }).candle_key ?? null }));
      return;
    }
    if (task.kind === "news_thread") {
      // The news thread is removed (AU1 item 8, owner 2026-11-28): a task already queued is acknowledged.
      console.log("news_thread_retired", JSON.stringify({ analysis_key: task.analysis_key ?? null }));
      return;
    }
    if (task.kind === "live_room") {
      // The Live War Room 15m meets at each 15m close; the legacy live room is retired (owner 2026-11-15).
      if (!warRoomEnabled(env)) { console.log("live_room_skipped", JSON.stringify({ bar_time: task.bar_time, reason: "war room off" })); return; }
      const result = await runWarRoomBar(env, task, { deferFinalPublish: true });
      console.log("war_room", JSON.stringify({ bar_time: task.bar_time, ...result }));
      // Quorum (production 2026-11-06): redeliver after a model minute; the ok openings are kept.
      if (result?.status === "waiting_for_quorum") throw Object.assign(new Error("war room waiting for quorum"), { name: "WarRoomQuorumPending", retryDelaySeconds: 60 });
      const finalPublish = typeof result?.final_publish === "function" ? (result.final_publish as () => Promise<unknown>)().catch(() => null) : Promise.resolve();
      // Decision Engine (owner decisions 2026-11-09): the single decision, as soon as the 15m room has concluded,
      // overlapped with pushing the War Room conclusion snapshot to Nexus.
      if (result?.status === "complete" || result?.status === "already_complete") await Promise.all([finalPublish, decideBar(env, String(task.bar_time))]);
      else await finalPublish;
      // The room's shadow calls, after the decision: Aether A7's notes under test (owner 2026-11-13) and the
      // metric-format arm (owner 2026-11-14), one result per job.
      const shadow = await runShadowJob(result);
      if (shadow) console.log("war_room_shadow", JSON.stringify({ chart: "15", bar_time: task.bar_time, ...shadow }));
      return;
    }
    if (task.kind === "hud_agents") {
      // The per-H1 HUD agents are retired (owner 2026-11-15; none ran since the War Room, 2026-11-05): acknowledged.
      console.log("hud_agents_retired", JSON.stringify({ candle_key: task.candle_key }));
      return;
    }
    if (task.kind === "h1_room") return processH1RoomTask(env, task);
    if (task.kind === "council_step") {
      // Call for Councils P2 (owner 2026-11-17): one step of a session; a failed step aborts it (never retried in a loop).
      const r = await runSessionStep(env, { session_id: task.session_id, step: task.step }, { enqueue: (t: unknown) => sendQueueTask(env.XAUUSD_EVENTS, t as QueueTask) });
      console.log("council_step", JSON.stringify({ session_id: task.session_id, step: task.step, ...r }));
      return;
    }
    if (task.kind === "multi_agent_bus") {
      // The H1 bus is retired (owner 2026-11-15; no producer since 2026-11-07): a stale task is acknowledged.
      console.log("multi_agent_bus_retired", JSON.stringify({ candle_key: task.candle_key }));
      return;
    }
    throw new Error("Unsupported queue task kind");
  });
}

async function consumeQueue(batch: MessageBatch<QueueTask>, env: Env): Promise<void> {
  const consumer = createQueueConsumer(task => processQueueTask(env, task), {
    retryDelaySeconds: 30,
    onFailure: details => console.error("queue_task_failed", JSON.stringify(details))
  });
  await consumer(batch);
}

/**
 * RPC-only ingress for the local_computation lane (Service Binding with
 * entrypoint "LocalComputationIngress"). RPC methods are not reachable over
 * public HTTP, so internal producers need no shared secret.
 */
/**
 * Owner decision 2026-11-08 ("the confirmation is critical"): the strategy engine is evaluated at every
 * closed 5m bar, with that bar's verified Prophet confirmation and close, not only when the 15m room
 * meets. Deterministic, no model call. A TRIGGERED setup goes to the Signal Ledger at once (the ledger
 * keeps one per hour and none while one of the same side is open) and its alert to Telegram.
 */
/** GET /api/conclusion/global's body: the Decision Engine's decision travels with the witnesses (rooms, news, macro, strategy). */
async function globalConclusionBody(env: Env): Promise<JsonObject> {
  const on = decisionEngineEnabled(env);
  // The live setups with their locked levels and lifecycle (src/signal-ledger.mjs activeSetups).
  const [global, engine, setups] = await Promise.all([readGlobalConclusion(env), on ? readLatestDecision(env) : Promise.resolve(null), on ? activeSetups(env) : Promise.resolve([])]);
  // The Omega chart's and the War Room's key levels (owner 2026-12-04, src/key-level-confluence.mjs): the candidates that
  // meet an SMC/ICT zone, merged; the same selection the public analysis posts. Absent under KEY_LEVEL_SET all.
  const confluence = global && typeof global === "object" ? keyLevelConfluenceOf((global as any).strategy ?? null) : null;
  return { status: "ok", global: confluence ? { ...(global as any), key_level_confluence: confluence } : global, engine, setups } as JsonObject;
}

/** GET /api/threads/timeframe?chart=…'s body for one of the 1H, 4H and D1 tabs of the Nexus right panel. */
async function timeframeThreadBody(env: Env, chart: string): Promise<JsonObject> {
  const thread = await readTimeframeThread(env.DB, chart, { env });
  if (!thread) return { status: "not_found", enabled: tfThreadsEnabled(env), chart } as JsonObject;
  // The 1H tab ends with the Reasoner's H1 decision of that bar (owner decision 2026-11-07).
  if (chart === "H1" && thread.candle_key) thread.reasoner_decision = await reasonerDecisionOf(env, String(thread.candle_key));
  return { status: "ok", enabled: tfThreadsEnabled(env), thread } as JsonObject;
}

/**
 * ADR-0015 phase 1, the rest (owner 2026-11-14: "lanjut"): the open Nexus pages get the 1H/4H/D1 rooms and the
 * global decision from the push hub as they change, instead of reading them every minute. Each snapshot is the
 * body of the read it replaces. Never throws (a page polls as before when it fails).
 */
async function publishMarket(env: Env, { threads = false, decision = false }: { threads?: boolean; decision?: boolean }): Promise<void> {
  try {
    if (threads) {
      const charts = ["D1", "H4", "H1"];
      const bodies = await Promise.all(charts.map((c) => timeframeThreadBody(env, c)));
      await publishSnapshot(env, "threads", Object.fromEntries(charts.map((c, i) => [c, bodies[i]])));
    }
    if (decision) await publishSnapshot(env, "decision", await globalConclusionBody(env));
  } catch (e) {
    console.warn("push_publish_failed", e instanceof Error ? e.message : String(e));
  }
}

/**
 * The Decision Engine for one 15m bar (src/decision-engine.mjs): the AI council within guardrails,
 * stored once per bar; its message to Telegram and a BUY or SELL to the Signal Ledger. Never throws.
 */
async function decideBar(env: Env, barClose: string | null, now = Date.now()): Promise<void> {
  const deps = {
    send: (text: string) => sendTelegram(env, text),
    recordSignal: async (d: unknown) => { await ensureLedgerSchema(env.DB); return ingestDecision(env, d); }
  };
  try {
    // AG1 (src/agent-policy.mjs): with AGENT_POLICY_MODE "on" the run reads the policy's agent statuses (env.AGENT_POLICY_STATE).
    const runEnv = await withAgentPolicy(env);
    const result = barClose ? await runDecisionEngine(runEnv, { barClose, now, ...deps }) : await runPendingDecision(runEnv, { now, ...deps });
    const decided = result.status !== "disabled" && result.status !== "already_decided" && result.status !== "too_soon" && result.status !== "market_closed";
    if (decided) console.log("decision_engine", JSON.stringify(result));
    // ADR-0015: the new decision to the open pages at once.
    if (decided) await publishMarket(env, { decision: true });
    // The council's shadow jobs, after the decision: Aether A7's notes under test (owner 2026-11-13) and the other
    // shadow calls, one result per job (the model arena was removed on 2026-12-12).
    const shadow = await runShadowJob(result);
    if (shadow && Object.values(shadow).some((r: any) => r?.status !== "nothing_to_do" && r?.status !== "not_an_arena_bar")) console.log("council_shadow", JSON.stringify({ chart: "council", ...shadow }));
  } catch (error) {
    console.error("decision_engine_failed", error instanceof Error ? error.message : String(error));
  }
}

async function evaluateStrategyAtM5Close(env: Env, context: Record<string, unknown>): Promise<void> {
  // While the Decision Engine is on, it is the only decision: the strategy engine is one of its witnesses.
  if (decisionEngineEnabled(env)) return;
  try {
    const now = Date.now();
    const strategy = await readStrategy(env, { now, m5Context: context });
    if (strategy?.decision !== "BUY" && strategy?.decision !== "SELL") return;
    await ensureLedgerSchema(env.DB);
    const added = await ingestStrategy(env, strategy, { now });
    let alerts: unknown = null;
    if (added) alerts = await sendLedgerAlerts(env, { send: (text: string) => sendTelegram(env, text) });
    console.log("strategy_m5", JSON.stringify({ candle_time: context.candle_time, decision: strategy.decision, state: strategy.state, recorded: added, alerts }));
  } catch (error) {
    console.error("strategy_m5_failed", error instanceof Error ? error.message : String(error));
  }
}

async function ingestM5Context(env: Env, payload: unknown, waitUntil?: (p: Promise<unknown>) => void): Promise<{ status: number; body: JsonObject }> {
  const p = (payload && typeof payload === "object" && !Array.isArray(payload)) ? (payload as Record<string, unknown>) : null;
  if (!p) return { status: 400, body: { error: "Invalid 5m context payload" } };
  const validation = validateM5Context(p, Date.now());
  if (!validation.valid) {
    const first = validation.errors[0] || "invalid";
    return { status: 400, body: { error: first, validation_errors: validation.errors } };
  }
  const kv = env.SIGNAL_CACHE;
  if (!kv || typeof kv.put !== "function") return { status: 503, body: { error: "kv_not_configured" } };
  let recentConfirmations: Array<{ buy_confirmed: boolean; sell_confirmed: boolean; candle_time: string }> = [];
  try {
    const prev = JSON.parse((await kv.get("context:m5:latest")) || "null");
    if (Array.isArray(prev?.recent_confirmations)) {
      recentConfirmations = prev.recent_confirmations.filter((c: any) => Date.now() - Date.parse(c.candle_time) <= 16 * 60_000);
    }
  } catch { /* ignore */ }
  if (p.buy_confirmed === true || p.sell_confirmed === true) {
    recentConfirmations.push({ buy_confirmed: p.buy_confirmed === true, sell_confirmed: p.sell_confirmed === true, candle_time: String(p.candle_time) });
  }
  // The MT5 fallback (docs/RFC_MT5_FALLBACK.md): a 5m bar built on the broker's bars says so.
  const atFeed = await feedAt(env, Date.parse(String(p.candle_time)));
  const feed = atFeed !== "tradingview" ? atFeed : feedLabel(p.feed);
  const stored = { ...p, feed, recent_confirmations: recentConfirmations, received_at: new Date().toISOString() };
  await kv.put("context:m5:latest", JSON.stringify(stored), { expirationTtl: 900 });
  // Owner decision 2026-11-08: the 5m trigger is checked at every closed 5m bar, beside the reply.
  const evaluation = evaluateStrategyAtM5Close(env, stored);
  if (waitUntil) waitUntil(evaluation); else await evaluation;
  // The live room meets at each 15m candle close; every 5m context still refreshes the KV
  // execution context above.
  if ((liveRoomEnabled(env) || warRoomEnabled(env)) && isFifteenMinuteClose(p.candle_time)) {
    // Phase C6: the 15m HUD snapshot is read here, where it was just written, and carried
    // in the task (the consumer may run where the KV write has not propagated yet).
    let hud: unknown = null;
    if (warRoomEnabled(env)) {
      try { hud = await loadHudSnapshot(env, { timeframe: "15", candleKey: m15KeyForClose(String(p.candle_time)) }); } catch { hud = null; }
    }
    try {
      await sendQueueTask(env.XAUUSD_EVENTS, buildLiveRoomTask({ barTime: String(p.candle_time), context: stored, hud: hud as Record<string, unknown> | null }) as unknown as QueueTask);
    } catch (error) {
      console.error("live_room_enqueue_failed", error instanceof Error ? error.message : String(error));
    }
  }
  return { status: 200, body: { status: "ok", key: "context:m5:latest" } };
}

export class LocalComputationIngress extends WorkerEntrypoint<Env> {
  /**
   * FS1 (src/feature-switch-store.mjs): this call's env with the owner's feature-switch overrides, resolved once on a copy
   * (env itself is never written; without an override it is env itself).
   */
  private async fs(): Promise<void> { this.env = await withFeatureSwitches(this.env); }
  async submit(record: unknown): Promise<{ status: number; body: JsonObject }> {
    await this.fs();
    return ingestLocalCalculation(this.env, record);
  }
  async submitContext(record: unknown): Promise<{ status: number; body: JsonObject }> {
    await this.fs();
    return ingestM5Context(this.env, record, (p) => this.ctx.waitUntil(p));
  }
  /** Phase C2: HUD snapshot of a closed H1 or 15m bar (HUD agents only, never decision evidence). */
  async submitHud(snapshot: unknown): Promise<{ status: number; body: JsonObject }> {
    await this.fs();
    return storeHudSnapshot(this.env, snapshot) as Promise<{ status: number; body: JsonObject }>;
  }
  /**
   * The MT5 fallback (docs/RFC_MT5_FALLBACK.md): the broker's closed M1 bars from the Corpus Oracle,
   * for the pull adapter while the TradingView gateway is down. Read-only.
   */
  /** 5m execution for Omega (docs/RFC_OMEGA_5M_EXECUTION.md): the broker 5m bar's trigger and structure. */
  async submitBrokerTrigger(payload: unknown): Promise<Record<string, unknown>> {
    await this.fs();
    return storeBrokerTrigger(this.env, payload);
  }
  /** Corpus Oracle phase 2: the broker shadow lane's agreement for one 15m bar (feeds nothing). */
  async recordBrokerShadow(payload: unknown): Promise<Record<string, unknown>> {
    await this.fs();
    return recordBrokerShadow(this.env, payload);
  }
  async corpusBars(request: { since_ms?: number; limit?: number; base?: string; prefer_feed?: boolean } = {}): Promise<Record<string, unknown>> {
    await this.fs();
    // With a base (stage 2: XAGUSD, USOIL, the DXY pairs): that macro symbol's bars; else the traded pair's.
    if (typeof request?.base === "string" && request.base) return readMacroBars(this.env, { base: request.base, sinceMs: Number(request?.since_ms) || 0, limit: Number(request?.limit) || undefined });
    // F1: the MT5 fallback asks for a fresh feed bridge's bars first (prefer_feed); the broker shadow lane does not.
    return readCorpusBars(this.env, { sinceMs: Number(request?.since_ms) || 0, limit: Number(request?.limit) || undefined, preferFeed: request?.prefer_feed === true });
  }
}

/**
 * Omega Execution Engine (workers/xauusd-omega, omega.cryptophys.work and nexus.cryptophys.work/omega):
 * the only caller, over its Service Binding. Omega verifies the Access JWT and passes the identity as
 * the actor; every change is audited. v1: the EA overview and the EA control (active, paused, killed).
 * Phase 2 (owner decisions 2026-11-09, src/omega-broker.mjs): the broker engine settings, the broker
 * connection (an envelope only the host bridge can open) and the bridge sync that plans the intents.
 */
/**
 * Owner notifications from the Cerebrum kernel (owner 2026-11-11: "buat notif telegram jika ada yang
 * perlu approve owner di semua cerebrum"): the kernel's Service Binding OWNER_TELEGRAM calls notify()
 * when something waits for the owner's approval (src/owner-notify.mjs). Plain text to the owner's
 * Telegram, links only to the Cerebrum Console, rate-limited; nothing else is reachable here.
 */
export class OwnerNotifier extends WorkerEntrypoint<Env> {
  async notify(input: unknown): Promise<JsonObject> {
    return notifyOwner(this.env, input, { send: (text: string) => sendTelegram(this.env, text) }) as Promise<JsonObject>;
  }
}

/**
 * Owner 2026-11-12 ("Omega dan EA di AI Mesh"): the platform kernel's Service Binding XAUUSD_OMEGA_HEALTH reads
 * the execution host's liveness for the AI Mesh page (src/omega-health.mjs). health() only: no control, no
 * account figures; OmegaGateway stays bound to the Omega Worker alone.
 */
/**
 * Owner 2026-11-12 ("DNA untuk XAUUSD dan Omega dengan auto-register"): the platform Forge's Service Binding
 * EXT_ORGANISM_XAUUSD reads this repository's DNA (organism.json, src/organism.mjs) for its organism census.
 * dna() only: read-only, no registry access here; the platform decides what to register by consensus.
 */
export class OrganismDna extends WorkerEntrypoint<Env> {
  async dna(): Promise<JsonObject> {
    return organismDna({ service: "xauusd-ai-trading-assistant", commit: this.env.DEPLOY_COMMIT, at: this.env.DEPLOYED_AT }) as unknown as JsonObject;
  }
}

/**
 * The content Worker's only read (content roadmap P2, docs/RFC_CONTENT_AGENT.md): the public projection's
 * recaps of decisions older than the delay, with no level, plan or account data (src/public-projection.mjs).
 * Read-only; it exposes nothing else of this Worker.
 */
export class PublicProjection extends WorkerEntrypoint<Env> {
  /**
   * FS1 (src/feature-switch-store.mjs): this call's env with the owner's feature-switch overrides, resolved once on a copy
   * (env itself is never written; without an override it is env itself).
   */
  private async fs(): Promise<void> { this.env = await withFeatureSwitches(this.env); }
  async recaps(input?: { days?: number; limit?: number }): Promise<JsonObject> {
    await this.fs();
    // RC1: the row limit covers the window (days x 96 + 1, at most 200) unless the caller names one.
    const days = Number(input?.days) || 2;
    return readPublicProjection(this.env, { days, limit: recapsLimit({ days, limit: input?.limit }) }) as Promise<JsonObject>;
  }
  /**
   * The real-time public analysis (owner 2026-11-14: "Real-time, hanya analisa"): the Key Level Agent's zones,
   * the H1/H4/D1 chart patterns and the structure, with no decision, plan or account data (src/public-analysis.mjs).
   * KM1 (owner 2026-11-25): plus each chart's own key-level map (zones_by_chart) and its latest bar close (closed), from
   * the same inputs readStrategy reads (readStrategyWithCharts): no read beyond readStrategy's and readLatestDecision's.
   */
  async analysis(): Promise<JsonObject> {
    await this.fs();
    const [read, latest] = await Promise.all([readStrategyWithCharts(this.env).catch(() => null), readLatestDecision(this.env).catch(() => null)]);
    // SMC/ICT confluence (owner 2026-12-04, src/key-level-confluence.mjs): the strategy's SMC/ICT zones, null under all.
    const smcZones = smcIctZonesOf((read as any)?.strategy ?? null);
    const base = publicAnalysis((read as any)?.strategy?.key_levels ?? null, { structure: (read as any)?.structure ?? (latest as any)?.structure ?? null, charts: (read as any)?.charts ?? null, ...(smcZones ? { smcZones } : {}), structureMap: (read as any)?.structure_map ?? null }) as unknown as JsonObject;
    // AL_INTEGRATION public (owner 2026-12-11, education only; src/al-public.mjs): off reads nothing and returns `base`
    // itself; record reads the bar-close snapshot and stamps the log only; on adds the price-free fields from it.
    return (await withAlPublic(this.env, base)) as JsonObject;
  }
  /**
   * PT1 (2026-11-27, for CTA's fast pass: confirmed and busted patterns on every chart within about 5 minutes): the
   * public patterns of M15, H1, H4 and D1 the 5-minute step wrote, from one KV key and nothing else (no strategy,
   * decision or feature-switch read; src/public-patterns.mjs). `sinceCloseMs` equal to the stored at_close_ms answers
   * { unchanged: true }.
   */
  async patterns(input?: { sinceCloseMs?: number }): Promise<JsonObject> {
    return readPatterns(this.env, { sinceCloseMs: input?.sinceCloseMs ?? null }) as Promise<JsonObject>;
  }
  /**
   * PH1 (owner 2026-12-03, for CTA's harmonic signals on every chart): the harmonic XABCD patterns of 1m, 5m, 15m, 1H, 4H
   * and daily the 5-minute step wrote, from one KV key and nothing else (no detector run, strategy, decision or
   * feature-switch read per call; src/public-harmonics.mjs). Empty unless HARMONIC_PATTERNS_MODE is "on". `sinceCloseMs`
   * equal to the stored at_close_ms answers { unchanged: true }.
   */
  async harmonics(input?: { sinceCloseMs?: number }): Promise<JsonObject> {
    return readHarmonics(this.env, { sinceCloseMs: input?.sinceCloseMs ?? null }) as Promise<JsonObject>;
  }
  /**
   * The latest War Room reading of one source (owner 2026-11-18, confirmed: "Real-time analysis"): "15m", "1h", "4h",
   * "1d" (a room's bias, reasons and metrics) or "news" (the 24-hour digest). Never the decision, its confidence or a
   * price (src/public-warroom.mjs).
   */
  async warroom(input?: { source?: string }): Promise<JsonObject> {
    await this.fs();
    return readPublicWarRoom(this.env, { source: String(input?.source ?? "") }) as Promise<JsonObject>;
  }
  /**
   * The holo war room's scene (owner 2026-11-19): the latest public scene of the 15m, 1H, 4H and 1D rooms, the roster
   * and each analyst's filtered claim and rebuttal; never a stance, confidence, decision or price (src/public-warroom.mjs).
   */
  async warroomScene(): Promise<JsonObject> {
    await this.fs();
    return readPublicWarRoomScene(this.env) as Promise<JsonObject>;
  }
  /**
   * The public track record (owner 2026-11-20, confirmed: "Yes, build it"): win rate, expectancy, net R and profit
   * factor per exit scenario, in R only, aggregates only, from results closed more than the public delay ago; the
   * managed exit from the Signal Ledger's own policy (PUBLIC_MANAGED_SOURCE "v3", default), or with "v4" only while the v4
   * replay matches the live account (src/public-track-record.mjs).
   */
  async trackRecord(): Promise<JsonObject> {
    await this.fs();
    return readPublicTrackRecord(this.env) as Promise<JsonObject>;
  }
}

export class OmegaHealth extends WorkerEntrypoint<Env> {
  async health(): Promise<JsonObject> {
    return omegaHealth(this.env) as Promise<JsonObject>;
  }
}

/** The Omega overview (EA and broker, their deals merged): GET /omega/api/overview's body without the viewer. */
async function omegaOverviewBody(env: Env): Promise<JsonObject> {
    const ea = (await omegaOverview(env)) as Record<string, any>;
    const broker = (await brokerOverview(env)) as Record<string, any>;
    // F1: the data-only feed bridges (their key, freshness and connection; no account data).
    broker.feeds = await feedOverview(env);
    const eaDeals = Array.isArray(ea?.deals) ? ea.deals : [];
    const bridgeDeals = Array.isArray(broker?.bridge?.deals) ? broker.bridge.deals : [];
    const dealsMap = new Map();
    for (const d of bridgeDeals) {
      if (d?.deal_ticket) dealsMap.set(d.deal_ticket, d);
    }
    for (const d of eaDeals) {
      if (d?.deal_ticket) dealsMap.set(d.deal_ticket, d);
    }
    const combinedDeals = Array.from(dealsMap.values()).sort(
      (a: any, b: any) => (Number(b.closed_ms) || 0) - (Number(a.closed_ms) || 0)
    );
    return { ...ea, deals: combinedDeals, broker } as JsonObject;
}

/**
 * ADR-0015 phase 1, the rest (owner 2026-11-14: "lanjut"): after a bridge sync, the Omega overview goes to the
 * open Omega pages through the push hub, computed once for all of them and only while one listens (it reads
 * the deals, the signal and the broker state). Replaces the page's 0.5-second overview stream. Never throws.
 */
async function publishOmegaOverview(env: Env, state: unknown = null): Promise<void> {
  try {
    if (!(await hubSubscribers(env, "omega-overview"))) return;
    const body = await omegaOverviewBody(env) as Record<string, any>;
    // This sync's own quote, account and positions (the D1 row can be up to 30 s old): the page's chart and
    // prices move at the bridge's 5-second sync, with nothing written (owner 2026-11-14: realtime, no added cost).
    // Converted with the same units per dollar as the sync (the owner's value with the connection, until trades measure it).
    const ownerUnits = Number(body?.broker?.connection?.units_per_usd) > 0 ? Number(body.broker.connection.units_per_usd) : null;
    const live = state ? liveBridgeFields(state, { ownerUnitsPerUsd: ownerUnits }) : null;
    if (live && body?.broker?.bridge) body.broker = { ...body.broker, bridge: { ...body.broker.bridge, ...live } };
    await publishSnapshot(env, "omega-overview", body);
  } catch (e) {
    console.warn("omega_push_failed", e instanceof Error ? e.message : String(e));
  }
}

/**
 * xauusd#903 (Algo Labs live tick): publishes a price-only quote snapshot to PushHub topic `algo-tick`
 * only while at least one Algo Labs page subscribes. Prefers data-only feed bridge ticks when fresh (<20s)
 * so the chart stays on feed scale; falls back to bridge ticks otherwise. Never throws; zero account data.
 */
let lastAlgoFeedTickMs = 0;
async function publishAlgoTick(env: Env, state: unknown = null, source: "feed" | "bridge" = "feed"): Promise<void> {
  try {
    if (source !== "feed") return;
    const now = Date.now();
    const tick = extractAlgoTick(state, { source, now });
    if (!tick) return;
    lastAlgoFeedTickMs = now;
    if (!(await hubSubscribers(env, "algo-tick"))) return;
    await publishSnapshot(env, "algo-tick", tick);
  } catch (e) {
    console.warn("algo_tick_push_failed", e instanceof Error ? e.message : String(e));
  }
}

/**
 * xauusd#903 (real-time paper EA trigger): drives Algo Labs paper execution & Telegram notifications
 * directly from live feed ticks instead of waiting 2-7 minutes behind LEDGER_CRON.
 * - Full closed-bar evaluation runs once ~8s after each 5m bar close (`:00:08`, `:05:08`, ...).
 * - Lightweight live-tick check runs every 15s while an active paper trade exists (0 KV/SMC overhead).
 */
let lastAlgoPaperBarBucket = 0;
let lastAlgoPaperTickMs = 0;
let algoPaperHasActiveTrade: boolean | null = null;
let algoPaperInFlight = false;
async function maybeRunAlgoPaperOnSync(env: Env, state: unknown = null, source: "feed" | "bridge" = "feed"): Promise<void> {
  if (algoPaperInFlight) return;
  const now = Date.now();
  if (marketIdleAt(env, now)) return;
  if (source === "bridge" && now - lastAlgoFeedTickMs < 20_000) return;
  const tick = extractAlgoTick(state, { source, now });
  const barBucket = Math.floor((now - 8_000) / 300_000);
  const runFullBar = barBucket > lastAlgoPaperBarBucket;
  const runTickCheck = !runFullBar && tick != null && algoPaperHasActiveTrade !== false && now - lastAlgoPaperTickMs >= 15_000;
  if (!runFullBar && !runTickCheck) return;
  algoPaperInFlight = true;
  try {
    if (runFullBar) {
      lastAlgoPaperBarBucket = barBucket;
      lastAlgoPaperTickMs = now;
      const al = await runAlgoLabsPaperCron(env, { now, liveTick: tick, send: (t: string) => sendTelegram(env, t) }) as { status?: string; has_active_trade?: boolean };
      if (typeof al?.has_active_trade === "boolean") algoPaperHasActiveTrade = al.has_active_trade;
      if (al?.status === "written" || al?.status === "failed") console.log("algo_labs_paper_sync", JSON.stringify(al));
    } else if (tick) {
      lastAlgoPaperTickMs = now;
      const r = await runAlgoLabsTickCheck(env, { now, liveTick: tick, send: (t: string) => sendTelegram(env, t) }) as { status?: string; has_active_trade?: boolean };
      if (typeof r?.has_active_trade === "boolean") algoPaperHasActiveTrade = r.has_active_trade;
      if (r?.status === "written" || r?.status === "failed") console.log("algo_labs_paper_tick", JSON.stringify(r));
    }
  } catch (e) {
    console.warn("algo_labs_paper_sync_failed", e instanceof Error ? e.message : String(e));
  } finally {
    algoPaperInFlight = false;
  }
}

export class OmegaGateway extends WorkerEntrypoint<Env> {
  /**
   * FS1 (src/feature-switch-store.mjs): this call's env with the owner's feature-switch overrides, resolved once on a copy
   * (env itself is never written; without an override it is env itself).
   */
  private async fs(): Promise<void> { this.env = await withFeatureSwitches(this.env); }
  async overview(): Promise<JsonObject> {
    await this.fs();
    return omegaOverviewBody(this.env);
  }
  /** The Omega badge's light status (UI audit DEF-10): one bridge row and the settings. */
  async status(): Promise<JsonObject> {
    await this.fs();
    return brokerStatus(this.env) as Promise<JsonObject>;
  }
  async deals(options: { limit?: number } = {}): Promise<JsonObject> {
    await this.fs();
    return { deals: await listDeals(this.env, { limit: options?.limit ?? 200, account: "last" }) } as JsonObject;
  }
  async setControl(input: { mode?: string; reason?: string; actor?: string }): Promise<JsonObject> {
    await this.fs();
    const result = await setControl(this.env, input ?? {}) as JsonObject;
    // The strategy arm (owner 2026-11-17, ADR-0020): the kill switch disarms every armed strategy in the same call.
    if (input?.mode === "killed" && result?.ok !== false) {
      try { await disarmAll(this.env, { reason: "kill_switch", send: (t: string) => sendTelegram(this.env, t) }); } catch (e) { console.error("strategy_disarm_failed", e instanceof Error ? e.message : String(e)); }
    }
    return result;
  }
  /** The strategy arm's state for the Strategy Agents page (owner 2026-11-17). */
  async strategyArm(input?: { viewer?: string; viewer_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    // CF2a: the owner's sub is configured, never learned; can_arm is the owner alone (an unset var arms nobody).
    const check = ownerCheck(this.env, input?.viewer_sub ?? null);
    return { ...(await readStrategyArm(this.env)), allowed: await liveAgentIds(this.env), blocked: await armBlocked(this.env), owner_check: check, can_arm: check === "owner", council: await readCouncilState(this.env) } as JsonObject;
  }
  /** Call for Councils P2 (owner 2026-11-17): start a session, write to its seats, or switch sessions on or off. Owner only. */
  async council(input: { action?: string; topic_key?: string; text?: string; seats?: string[]; session_id?: string; option_id?: string; to?: string[]; on?: boolean; actor?: string; actor_sub?: string | null; suggestion_id?: number | null; decision?: string; idempotency_key?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    const actor = String(input?.actor ?? "owner");
    const enqueue = (t: unknown) => sendQueueTask(this.env.XAUUSD_EVENTS, t as QueueTask);
    if (input?.action === "switch") return setSessionsSwitch(this.env, { on: input?.on === true, actor }) as Promise<JsonObject>;
    if (input?.action === "start") return startSession(this.env, { topic_key: input?.topic_key ?? null, text: input?.text ?? null, seats: input?.seats ?? null, actor, enqueue }) as Promise<JsonObject>;
    if (input?.action === "message") return ownerMessage(this.env, { session_id: String(input?.session_id ?? ""), text: String(input?.text ?? ""), to: input?.to ?? [], actor, enqueue }) as Promise<JsonObject>;
    if (input?.action === "close") return closeSession(this.env, { session_id: String(input?.session_id ?? ""), actor }) as Promise<JsonObject>;
    if (input?.action === "reopen") return reopenSession(this.env, { session_id: String(input?.session_id ?? ""), actor, enqueue }) as Promise<JsonObject>;
    if (input?.action === "accept") return acceptOption(this.env, { session_id: String(input?.session_id ?? ""), option_id: String(input?.option_id ?? ""), actor }) as Promise<JsonObject>;
    // CFC-A1: the owner approves (the session starts at once) or rejects a suggested topic.
    if (input?.action === "decide") return decideSuggestion(this.env, { suggestion_id: input?.suggestion_id ?? null, decision: String(input?.decision ?? ""), idempotency_key: input?.idempotency_key ?? null, enqueue }) as Promise<JsonObject>;
    return { ok: false, error: "action must be start, message, close, reopen, accept, switch or decide" } as JsonObject;
  }
  /** The owner's "Council auto-arm" toggle (owner 2026-11-17; refused while the code ceiling is off). */
  async setCouncilAuto(input: { on?: boolean; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    return setCouncilAuto(this.env, { on: input?.on === true, actor: String(input?.actor ?? "owner"), actor_sub: input?.actor_sub ?? null }) as Promise<JsonObject>;
  }
  /**
   * SV1b: the owner's force of the strategy agents' veto rule (src/agent-veto.mjs): "two_sided" or "classic" pins it, "auto"
   * clears the force. Through the Omega Worker's owner-only POST /api/strategy-council; since FS1 it writes through the
   * feature-switch store (setFeatureSwitch: the owner checked again, one audit row, one Telegram line), the single store.
   */
  async setAgentVetoRule(input: { rule?: string; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    const rule = String(input?.rule ?? "").trim().toLowerCase();
    if (!["two_sided", "classic", "auto"].includes(rule)) return { ok: false, error: "veto_rule must be two_sided, classic or auto" } as JsonObject;
    const r = await setFeatureSwitch(this.env, { key: "AGENT_VETO_RULE", value: rule, reset: rule === "auto", actor: String(input?.actor ?? "owner"), actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    if (r.ok !== true) return r as unknown as JsonObject;
    return { ok: true, changed: r.changed === true, force: rule, rule: r.veto?.rule ?? null, source: r.veto?.source ?? null } as JsonObject;
  }
  /**
   * FS1: the owner's feature-switch panel (src/feature-switch-store.mjs), for the Omega Worker's GET /api/feature-switches:
   * every switch with its value in force; viewer.can_control from the owner check (OWNER_ACCESS_SUB).
   */
  async featureSwitches(input?: { viewer_sub?: string | null }): Promise<JsonObject> {
    return featureSwitchesPayload(this.env, { canControl: ownerCheck(this.env, input?.viewer_sub ?? null) === "owner" }) as unknown as Promise<JsonObject>;
  }
  /**
   * Gating phase 2, PR-G2.3: the owner's POST /api/room-pin through the Omega Worker ({ mode, value } previews with the
   * learner's value, { mode, value, confirm: true, from } pins, { mode, reset: true } unpins); setRoomPin checks the
   * owner again.
   */
  async setRoomPin(input: { mode?: string; value?: unknown; reset?: boolean; confirm?: boolean; from?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await setRoomPin(this.env, { mode: input?.mode, value: input?.value, reset: input?.reset === true, confirm: input?.confirm === true, from: input?.from ?? null, actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    return r as unknown as JsonObject;
  }
  /**
   * Gating phase 2, PR-G2.2: the owner's POST /api/council-knobs through the Omega Worker ({ knob, value } previews with
   * the knob's shadow evidence, { knob, value, confirm: true, from } writes, { knob, reset: true } returns the value
   * before the owner's); the owner is checked again in setOwnerKnob.
   */
  async setCouncilKnob(input: { knob?: string; value?: unknown; reset?: boolean; confirm?: boolean; from?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await setOwnerKnob(this.env, { knob: input?.knob, value: input?.value, reset: input?.reset === true, confirm: input?.confirm === true, from: input?.from ?? null, actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    return r as unknown as JsonObject;
  }
  /**
   * Item 7: the owner's pin of the Decision Engine's witness weights, through the Omega Worker's POST /api/witness-weights
   * ({ weights } previews, { weights, confirm: true, from } pins; the tuner keeps running from the owner's set, 2026-12-04); setOwnerWitnessWeights checks the
   * owner again, writes D1 witness_weighting_state, the omega_events row and one Telegram line.
   */
  async setWitnessWeights(input: { weights?: unknown; confirm?: boolean; from?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await setOwnerWitnessWeights(this.env, { weights: input?.weights, confirm: input?.confirm === true, from: typeof input?.from === "string" ? input.from : null, actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    return r as unknown as JsonObject;
  }
  /** Item 7: the owner's POST /api/witness-weights/resume, a no-op confirmation since 2026-12-04 (the tuner is already running). */
  async resumeWitnessWeights(input: { confirm?: boolean; from?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await resumeWitnessTuning(this.env, { confirm: input?.confirm === true, from: typeof input?.from === "string" ? input.from : null, actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    return r as unknown as JsonObject;
  }
  /** Item 7: the owner's read-only impact preview of a witness set (POST /api/witness-weights/replay); never writes. */
  async witnessWeightsImpact(input: { weights?: unknown; days?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await witnessWeightsImpact(this.env, { weights: input?.weights, days: typeof input?.days === "number" ? input.days : undefined, actor_sub: input?.actor_sub ?? null });
    return r as unknown as JsonObject;
  }
  /**
   * FS1: the owner's POST /api/feature-switches through the Omega Worker ({ key, value } or { key, reset: true }); the owner
   * is checked again here. A switch of the override store writes its audit row and its Telegram line in setFeatureSwitch;
   * an Omega setting goes through the settings page's write path, told by the change audit's sweep as a save is.
   */
  async setFeatureSwitch(input: { key?: string; value?: unknown; reset?: boolean; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    const r = await setFeatureSwitch(this.env, { key: input?.key, value: input?.value, reset: input?.reset === true, actor: String(input?.actor ?? "owner"), actor_sub: input?.actor_sub ?? null, send: (t: string) => sendTelegram(this.env, t) });
    if (r.ok === true && r.audit === "settings") this.ctx.waitUntil(runAuditNotify(this.env).then(() => undefined, () => undefined));
    return r as unknown as JsonObject;
  }
  /**
   * HAIC H3f (owner "2. yes", 2026-11-25): the owner's rating or correction of a Nexus output, through the Omega Worker's
   * owner-only POST /api/correction (which checked the owner and the shape). The owner is checked again here; the record
   * is stored by recordOwnerCorrection (src/owner-corrections.mjs; off unless OWNER_CORRECTIONS, read from the FS1-resolved
   * env) and sent by the sweep as nexus-teacher. The reply never carries the text: only the id, the redactions and
   * whether it was a duplicate. Never changes a parameter, a weight, a gate or a trade.
   */
  async recordCorrection(input: { input?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    const subject = String(input?.actor ?? "").trim().toLowerCase().slice(0, 190);
    if (!subject) return { ok: false, error: "invalid_actor" } as JsonObject;
    // The shared contract's actor form for the owner (test/fixtures/correction-v1: "owner:<Access email>").
    const actor = subject.startsWith("owner:") ? subject : `owner:${subject}`;
    const r = await recordOwnerCorrection(this.env, (input?.input ?? null) as never, { actor, owner: true }) as Record<string, unknown>;
    if (r?.ok !== true) return { ok: false, error: String(r?.error ?? "correction_failed").slice(0, 120) } as JsonObject;
    return { ok: true, correction_id: r.correction_id, redactions: Array.isArray(r.redactions) ? r.redactions : [], deduplicated: r.deduplicated === true } as JsonObject;
  }
  /** The owner's manual arm or disarm pins a strategy against the council until the owner unpins it. */
  async unpinStrategy(input: { strategy_id?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    if (typeof input?.strategy_id !== "string" || !/^[a-z0-9_]{2,40}$/.test(input.strategy_id)) return { ok: false, error: "unknown strategy" } as JsonObject;
    return unpinStrategy(this.env, { strategy_id: input.strategy_id }) as Promise<JsonObject>;
  }
  /** The owner's one click: arm or disarm one strategy (ADR-0020; at most 3; never moves the quorum). */
  async setStrategyArm(input: { strategy_id?: string; action?: string; request_id?: string; expected_version?: number; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    const r = await this.armByOwner(input);
    // The owner's click pins the strategy against the council until the owner unpins it (owner 2026-11-17).
    if ((r as Record<string, unknown>)?.ok === true && typeof input?.strategy_id === "string") { try { await pinStrategy(this.env, { strategy_id: input.strategy_id, actor: String(input?.actor ?? "owner"), action: String(input?.action ?? "") }); } catch { /* the arm stands */ } }
    return r;
  }
  private async armByOwner(input: { strategy_id?: string; action?: string; request_id?: string; expected_version?: number; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    return setStrategyArm(this.env, {
      strategy_id: input?.strategy_id, action: input?.action, request_id: input?.request_id ?? null, expected_version: input?.expected_version ?? null,
      actor: String(input?.actor ?? "owner"), actor_sub: input?.actor_sub ?? null, reason: "owner", allowed: await liveAgentIds(this.env), blocked: input?.action === "arm" ? await armBlocked(this.env) : null,
      send: (t: string) => sendTelegram(this.env, t)
    }) as Promise<JsonObject>;
  }
  /** The owner's account profile controls (docs/RFC_ACCOUNT_PROFILES.md §10): ceiling, profile, agent mode, accept, decline. */
  /** The owner's reversal-probation switch (the omega Worker has checked OWNER_ACCESS_SUB and same origin). */
  async setProbation(input: { enabled?: unknown; actor?: string }): Promise<JsonObject> {
    await this.fs();
    return setProbation(this.env, { enabled: input?.enabled, actor: String(input?.actor ?? "owner") }) as Promise<JsonObject>;
  }
  /** B5: the owner turns a Position Manager line back on (the omega Worker has checked OWNER_ACCESS_SUB, same origin and the body). */
  async setPmLine(input: { line?: unknown; enabled?: unknown; actor?: string }): Promise<JsonObject> {
    await this.fs();
    return setPmLine(this.env, { line: input?.line, enabled: input?.enabled, actor: String(input?.actor ?? "owner"), send: (t: string) => sendOmegaTelegram(this.env, t) }) as Promise<JsonObject>;
  }
  /** MZ1 / AE2: owner-requested constitutional amendment for OWNER_RAISED_FACTS (e.g. parity.mizan_before_parity); stops at pending_owner and audits both steps. */
  async requestOwnerAmendment(input: { fact?: unknown; value?: unknown; reason?: unknown; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    const fact = typeof input?.fact === "string" ? input.fact.trim() : "";
    if (fact !== "parity.mizan_before_parity" || typeof input?.value !== "boolean") return { ok: false, error: "invalid_owner_amendment_request" } as JsonObject;
    if (typeof this.env?.AETHER?.requestOwnerAmendment !== "function") return { ok: false, error: "aether_unavailable" } as JsonObject;
    const actor = String(input?.actor ?? "").trim().slice(0, 120);
    const actorSub = String(input?.actor_sub ?? "").trim().slice(0, 128);
    if (!actor || !actorSub) return { ok: false, error: "owner_identity_required" } as JsonObject;
    const reason = typeof input?.reason === "string" && input.reason.trim() ? input.reason.trim().slice(0, 200) : null;
    const now = Date.now();
    try {
      await this.env.DB.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)")
        .bind(now, actor, "owner_amendment_requested", JSON.stringify({ fact, value: input.value, ...(reason ? { reason } : {}) })).run();
    } catch { /* non-fatal audit */ }
    const res = await this.env.AETHER.requestOwnerAmendment({ fact, value: input.value, reason, actor, actorSub }) as JsonObject;
    try {
      await this.env.DB.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)")
        .bind(Date.now(), actor, "owner_amendment_proposed", JSON.stringify({ fact, value: input.value, status: res?.status ?? null, proposal_id: res?.proposal_id ?? null })).run();
    } catch { /* non-fatal audit */ }
    return res;
  }

  async setAccountProfile(input: { account_ref?: string; action?: string; value?: string | null; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    return setAccountProfile(this.env, { account_ref: String(input?.account_ref ?? ""), action: String(input?.action ?? ""), value: input?.value ?? null, actor: String(input?.actor ?? "owner") }) as Promise<JsonObject>;
  }
  async setSettings(input: { body?: unknown; actor: string }): Promise<JsonObject> {
    await this.fs();
    const result = await writeSettings(this.env, { body: input?.body, actor: String(input?.actor ?? "") }) as JsonObject;
    // The change audit on Telegram (src/change-notify.mjs): told at once, debounced per switch per minute.
    if (result?.ok !== false) this.ctx.waitUntil(runAuditNotify(this.env).then(() => undefined, () => undefined));
    return result;
  }
  async setConnection(input: { envelope?: unknown; server?: unknown; trade_symbol?: unknown; units_per_usd?: unknown; actor: string }): Promise<JsonObject> {
    await this.fs();
    const units = input?.units_per_usd == null || input.units_per_usd === "" ? null : Number(input.units_per_usd);
    return setConnection(this.env, { envelope: input?.envelope, server: input?.server, trade_symbol: typeof input?.trade_symbol === "string" ? input.trade_symbol : null, units_per_usd: units, actor: String(input?.actor ?? "") }) as Promise<JsonObject>;
  }
  async clearConnection(input: { reason?: unknown; actor: string }): Promise<JsonObject> {
    await this.fs();
    return clearConnection(this.env, { reason: input?.reason, actor: String(input?.actor ?? "") }) as Promise<JsonObject>;
  }
  /** F1: a data-only feed bridge's sync (POST /api/bridge/feed-sync, the feed's own service token). Never returns intents. */
  async feedSync(input: { bridgeId?: unknown; state?: unknown; publicKey?: unknown; kid?: unknown; bridgeVersion?: unknown; corpus?: unknown; corpusMacro?: unknown; tickOnly?: unknown }): Promise<JsonObject> {
    await this.fs();
    if (input?.tickOnly === true) {
      const hasSubs = (await hubSubscribers(this.env, "algo-tick")) > 0;
      if (hasSubs) {
        const tick = extractAlgoTick(input?.state ?? null, { source: "feed", now: Date.now() });
        if (tick) {
          lastAlgoFeedTickMs = tick.at_ms;
          await publishSnapshot(this.env, "algo-tick", tick);
        }
      }
      return { ok: true, role: "feed", tick_only: true, live_stream: hasSubs } as JsonObject;
    }
    const result = await feedSync(this.env, (input ?? {}) as Record<string, unknown>) as JsonObject;
    let liveStream = false;
    if (result?.ok !== false) {
      liveStream = (await hubSubscribers(this.env, "algo-tick")) > 0;
      if (liveStream) this.ctx.waitUntil(publishAlgoTick(this.env, input?.state ?? null, "feed"));
      this.ctx.waitUntil(maybeRunAlgoPaperOnSync(this.env, input?.state ?? null, "feed"));
    }
    return { ...result, live_stream: liveStream } as JsonObject;
  }
  async setFeedConnection(input: { bridgeId?: unknown; envelope?: unknown; server?: unknown; actor: string }): Promise<JsonObject> {
    await this.fs();
    return setFeedConnection(this.env, { bridgeId: input?.bridgeId, envelope: input?.envelope, server: input?.server, actor: String(input?.actor ?? "") }) as Promise<JsonObject>;
  }
  async clearFeedConnection(input: { bridgeId?: unknown; reason?: unknown; actor: string }): Promise<JsonObject> {
    await this.fs();
    return clearFeedConnection(this.env, { bridgeId: input?.bridgeId, reason: input?.reason, actor: String(input?.actor ?? "") }) as Promise<JsonObject>;
  }
  async bridgeKey(): Promise<JsonObject | null> {
    await this.fs();
    return bridgeKey(this.env) as Promise<JsonObject | null>;
  }
  async bridgeSync(input: { state?: unknown; results?: unknown; publicKey?: unknown; kid?: unknown; bridgeVersion?: unknown; corpus?: unknown; corpusMacro?: unknown; calendar?: unknown; bridgeSymbol?: unknown }): Promise<JsonObject> {
    await this.fs();
    const result = await bridgeSync(this.env, input ?? {}) as JsonObject;
    // The bridge gets its answer at once; the open Omega pages get the new state after it.
    if (result?.ok !== false) {
      this.ctx.waitUntil(publishOmegaOverview(this.env, input?.state ?? null));
      this.ctx.waitUntil(maybeRunAlgoPaperOnSync(this.env, input?.state ?? null, "bridge"));
    }
    // A soft downgrade waiting for the profile council (ADR-0020 Amendment 5, about 2 minutes): convened now, after the
    // answer. If it does not finish, the next syncs apply the downgrade once PENDING_DOWNGRADE_MAX_MS has passed.
    if (result?.profile_review_started === true) {
      delete (result as Record<string, unknown>).profile_review_started;
      this.ctx.waitUntil(profileAgentTick(this.env).then(() => undefined, (e) => console.error("profile_review_failed", e instanceof Error ? e.message : String(e))));
    }
    return result;
  }
  /** A person sets the trading mode (owner 2026-11-13); the owner hears of each change on Telegram. */
  /**
   * The owner's trading-mode actions (phase 4, src/mode-selector.mjs; owner 2026-11-18: "owner punya hak veto untuk
   * mengubah mode kapan pun"): a mode pins it, "auto" hands it to the selector and council, "veto" reverts the last
   * automatic switch. Owner only (OWNER_ACCESS_SUB), audited, one Telegram line.
   */
  async setTradingMode(input: { mode?: string; action?: string; actor?: string; actor_sub?: string | null }): Promise<JsonObject> {
    await this.fs();
    if (ownerCheck(this.env, input?.actor_sub ?? null) !== "owner") return { ok: false, error: "owner_only" } as JsonObject;
    if (!String(input?.actor ?? "").trim()) return { ok: false, error: "a person makes this change" } as JsonObject;
    const now = Date.now();
    return ownerModeAction(this.env, { mode: input?.mode ?? null, action: input?.action ?? null, actor: String(input?.actor ?? "owner").slice(0, 120), now,
      notify: async (text: string) => { try { await sendTelegram(this.env, text); } catch (e) { console.error("trading_mode_telegram_failed", e instanceof Error ? e.message : String(e)); } } }) as Promise<JsonObject>;
  }
  /** The MT5 fallback switch and its state (owner 2026-11-11), for the War Room through Omega. */
  async feedFallback(): Promise<JsonObject> {
    await this.fs();
    return readFeedFallback(this.env) as Promise<JsonObject>;
  }
  /** A person switches the MT5 fallback on ("auto") or off, with a reason; audited and sent to Telegram. */
  async setFeedFallback(input: { mode?: string; reason?: string; actor?: string }): Promise<JsonObject> {
    await this.fs();
    const result = await setFeedFallback(this.env, input ?? {}) as JsonObject;
    if (result.ok === true && result.changed === true) {
      const on = result.mode === "auto";
      const text = `XAUUSD SYSTEM · MT5 fallback switched ${on ? "ON" : "OFF"} by the owner (${String(input?.reason ?? "").slice(0, 160)}). ${on ? "Whenever TradingView sends no bars (its quota used up, a pause or an outage), prices come from the broker's MT5 bars and decisions trade on them." : "Whenever TradingView sends no bars (its quota used up, a pause or an outage), prices stop and decisions hold WAIT."}`;
      try { await sendTelegram(this.env, text); } catch (e) { console.error("feed_fallback_telegram_failed", e instanceof Error ? e.message : String(e)); }
    }
    return result;
  }
  /** The shadow kill switch and today's shadow spend (owner 2026-11-14), for Nexus through Omega. */
  async shadowMode(): Promise<JsonObject> {
    await this.fs();
    return readShadowMode(this.env) as Promise<JsonObject>;
  }
  /** A person switches every shadow model call on or off, with a reason; audited and sent to Telegram. */
  async setShadowMode(input: { mode?: string; reason?: string; actor?: string }): Promise<JsonObject> {
    await this.fs();
    const result = await setShadowMode(this.env, input ?? {}) as JsonObject;
    if (result.ok === true && result.changed === true) {
      try { await sendTelegram(this.env, shadowModeMessage(result, { reason: String(input?.reason ?? "") })); } catch (e) { console.error("shadow_mode_telegram_failed", e instanceof Error ? e.message : String(e)); }
    }
    return result;
  }
  async closePosition(input: { ticket: number; reason?: string; actor?: string }): Promise<JsonObject> {
    await this.fs();
    return closePosition(this.env, input ?? {}) as Promise<JsonObject>;
  }
  /** The owner's edit of a position's SL/TP or a pending order's price/SL/TP (owner 2026-11-19, src/omega-hitl.mjs). */
  async ownerModify(input: { target?: string; ticket?: number; sl?: number | null; tp?: number | null; price?: number | null; actor?: string }): Promise<JsonObject> {
    await this.fs();
    await ensureHitlSchema(this.env.DB);
    return ownerModify(this.env, { ...(input ?? {}), target: input?.target === "order" ? "order" : "position" }) as Promise<JsonObject>;
  }
  /** Delegate a manual position to Omega or take it back (owner 2026-11-19). */
  async setDelegation(input: { ticket?: number; on?: boolean; actor?: string }): Promise<JsonObject> {
    await this.fs();
    return setDelegation(this.env, input ?? {}) as Promise<JsonObject>;
  }
  /** The toggle: delegate every manual position opened from now on (owner 2026-11-19). */
  async setDelegateMode(input: { on?: boolean; actor?: string }): Promise<JsonObject> {
    await this.fs();
    return setDelegateMode(this.env, input ?? {}) as Promise<JsonObject>;
  }
}

const DASHBOARD_CORS = { "access-control-allow-origin": "*" };

function dashboardJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...DASHBOARD_CORS, "cache-control": "no-store" } });
}

function parseJsonText(value: unknown, fallback: unknown): unknown {
  try { return JSON.parse(asText(value) || "null") ?? fallback; } catch { return fallback; }
}

const LOCAL_LANE_FRESH_MS = 2 * 60 * 60 * 1000;

/**
 * The Nexus Intelligence views (Track B) behind INTEL_VIEWS: B8 GET /api/liquidity, B9 GET /api/chart-patterns; the Gating
 * page's read (GET /api/gating, src/gating-view.mjs, owner 2026-12-02) beside them.
 */
const INTEL_VIEW_PATHS: readonly string[] = ["/api/liquidity", "/api/chart-patterns", "/api/orb", "/api/amd", "/api/harmonics", "/api/smc-structure", "/api/algo-labs", "/api/tau-clock", "/api/gating"];

/**
 * Read-only API for the Nexus dashboard (nexus.cryptophys.work proxies /api/*).
 * Exposes analysis summaries only: no secrets, no write operations.
 */
async function handleDashboardApi(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (request.method !== "GET" || !url.pathname.startsWith("/api/")) return null;
  // N1b (owner "ya", 2026-12-05): account, positions, deals and execution state are the owner's (or an Access service
  // token's: CI, the EA, the bridges). The Access JWT is verified here (src/access-jwt.mjs), fail closed; every other
  // read is unchanged and needs no JWT. /api/ea/* is left as it is (the executor path).
  if (OWNER_READ_PATHS.includes(url.pathname) && !(await ownerReader(request, env as unknown as Record<string, unknown>)).reader) {
    return dashboardJson({ status: "error", error: "owner_only" }, 403);
  }
  const limitParam = () => Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || "20") || 20));
  if (url.pathname === "/api/status") {
    // The News Worker's /health (src/ingestion-probe.mjs): { error: "timeout" } after a timeout and one retry within the same
    // 5-second budget, { error: "unreachable" } on a real error.
    const ingestion: unknown = await probeIngestion(asText(env.INGEST_URL || "https://news.cryptophys.work").replace(/\/+$/, "") + "/health", { fetcher: (u, init) => fetch(u, init) });
    // Parity removal S5: the parity registry, calibration and comparison keys are gone from local_lane. Only the
    // legacy webhook mode still reads the last comparison, for its meaning of "fresh".
    let lastComparison: string | null = null;
    if (indicatorSourceMode(env) === "webhook") {
      try {
        const row = await env.DB.prepare("SELECT MAX(compared_at) AS last FROM engine_parity_comparisons").first<{ last: string | null }>();
        lastComparison = row?.last ?? null;
      } catch { /* comparisons unavailable */ }
    }
    // Local-primary: the lane is fresh while approved local records exist for a recent closed H1 candle.
    let localRecordFresh = false;
    try {
      const recent = closedH1CandleKeys(Date.now(), { lookback: 2 });
      localRecordFresh = (await Promise.all(recent.map(key => env.WEBHOOK_BUFFER.get("localcalc:" + key + ":prophet")))).some(Boolean);
    } catch { localRecordFresh = false; }
    const lastMs = lastComparison ? Date.parse(lastComparison) : NaN;
    // The TradingView alert lane: the last accepted alert and the last hour's 401s (never the secret).
    const webhook = await webhookLaneStatus(env.DB).catch(() => null);
    return dashboardJson({
      ai_worker: {
        status: "ok",
        webhook,
        ingest_url: asText(env.INGEST_URL),
        ingest_secret: Boolean(env.INGEST_SECRET),
        webhook_secret: Boolean(env.WEBHOOK_SECRET),
        // Analyst and Counselor serve the news analysis only; the H1 decision is the Reasoner's,
        // after the 1H War Room's Consensus Discussion (owner decision 2026-11-07).
        models: { analyst: env.AI_MODEL_ANALYST, counselor: env.AI_MODEL_COUNSELOR, reasoner: env.AI_MODEL_REASONER },
        h1_chain: H1_CHAIN,
        // local_computation arrives over the LocalComputationIngress RPC entrypoint.
        local_lane: {
          rpc_entrypoint: "LocalComputationIngress",
          indicator_source: indicatorSourceMode(env),
          // Local-primary: fresh = approved local records for a recent H1 candle. Legacy webhook
          // mode keeps the old meaning (a parity comparison in the last 2 hours).
          fresh: indicatorSourceMode(env) === "local" ? localRecordFresh : Number.isFinite(lastMs) && Date.now() - lastMs < LOCAL_LANE_FRESH_MS
        }
      },
      ingestion_worker: ingestion,
      timestamp: new Date().toISOString()
    });
  }
  if (url.pathname === "/api/news") {
    const rows = await env.DB.prepare("SELECT analysis_key, fetched_at, analyzed_at, article_count, recommendation_json FROM news_analyses ORDER BY analyzed_at DESC LIMIT ?").bind(limitParam()).all<JsonObject>();
    const items = (rows.results || []).map(r => {
      const rec = parseJsonText(r.recommendation_json, {}) as JsonObject;
      return { analysis_key: r.analysis_key, fetched_at: r.fetched_at, analyzed_at: r.analyzed_at, article_count: r.article_count, recommendation: rec?.recommendation ?? null, confidence: rec?.confidence ?? null };
    });
    return dashboardJson({ status: "ok", count: items.length, items });
  }
  // Exact routes under a prefix route are excluded here, or the prefix route would answer them
  // as an id (production 2026-11-06: /api/news/daily and /api/threads/timeframe read as ids; N2's
  // /api/news/shadow-compare left with the news shadow comparison on 2026-12-13).
  if (url.pathname.startsWith("/api/news/") && url.pathname !== "/api/news/daily") {
    const key = decodeURIComponent(url.pathname.slice("/api/news/".length));
    const row = await env.DB.prepare("SELECT analysis_key, fetched_at, analyzed_at, article_count, evidence_json, analyst_output, counselor_output, reasoner_output, recommendation_json FROM news_analyses WHERE analysis_key = ? LIMIT 1").bind(key).first<JsonObject>();
    if (!row) return dashboardJson({ status: "not_found" }, 404);
    return dashboardJson({
      status: "ok", analysis_key: row.analysis_key, fetched_at: row.fetched_at, analyzed_at: row.analyzed_at, article_count: row.article_count,
      evidence: parseJsonText(row.evidence_json, null),
      analyst_model: env.AI_MODEL_ANALYST, analyst_output: asText(row.analyst_output),
      counselor_model: env.AI_MODEL_COUNSELOR, counselor_output: asText(row.counselor_output),
      reasoner_model: env.AI_MODEL_REASONER, reasoner_output: asText(row.reasoner_output),
      recommendation: parseJsonText(row.recommendation_json, {})
    });
  }
  if (url.pathname === "/api/decisions") {
    const rows = await env.DB.prepare("SELECT candle_key, created_at, decision, confidence, entry_price, stop_loss, take_profit, risk_reward, position_size_pct, reasoning FROM trade_decisions ORDER BY created_at DESC LIMIT ?").bind(limitParam()).all<JsonObject>();
    const items = (rows.results || []).map(r => ({ candle_key: r.candle_key, timestamp: r.created_at, decision: r.decision, confidence: r.confidence, entry_price: r.entry_price, stop_loss: r.stop_loss, take_profit: r.take_profit, risk_reward: r.risk_reward, position_size_pct: r.position_size_pct, reasoning: asText(r.reasoning).slice(0, 300) }));
    // The H1 chain's scored record (the kernel's Signal Analyst reads it here; owner 2026-11-15).
    const outcome_summary = await outcomeSummary(env.DB, { subject: "chain:h1", timeframe: "60" }).catch(() => null);
    return dashboardJson({ status: "ok", count: items.length, items, outcome_summary });
  }
  if (url.pathname === "/api/decision/parts") {
    // SW2 (owner 2026-12-06): the latest decision's Macro and Technical cards with their parts, viewer-safe (ids, words,
    // leans and weights; never a price): the panels Fundamental > Analysis and Technical > Analysis read it.
    try {
      return dashboardJson({ status: "ok", parts: decisionPartsOf(await readLatestDecision(env)) });
    } catch (error) {
      console.error("decision_parts_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname.startsWith("/api/decision/")) {
    const key = decodeURIComponent(url.pathname.slice("/api/decision/".length));
    const row = await env.DB.prepare("SELECT candle_key, timestamp, ai_analysis, prophet_metrics, gmi_metrics FROM ai_syntheses WHERE candle_key = ? ORDER BY timestamp DESC LIMIT 1").bind(key).first<JsonObject>();
    if (!row) return dashboardJson({ status: "not_found" }, 404);
    return dashboardJson({ status: "ok", candle_key: row.candle_key, timestamp: row.timestamp, synthesis: parseJsonText(row.ai_analysis, null), tradingview_reading: interpretWebhookRow(row) });
  }
  if (url.pathname === "/api/threads") {
    try {
      const kind = url.searchParams.get("kind") || "news";
      const limit = Number(url.searchParams.get("limit") || "20");
      const items = kind === "h1" ? await listH1Threads(env.DB, { limit }) : await listThreads(env.DB, { kind, limit });
      return dashboardJson({ status: "ok", count: items.length, items });
    } catch (error) {
      console.error("threads_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "threads_unavailable" }, 500);
    }
  }
  if (url.pathname.startsWith("/api/threads/") && url.pathname !== "/api/threads/timeframe") {
    try {
      const threadId = decodeURIComponent(url.pathname.slice("/api/threads/".length));
      const thread = threadId.startsWith("h1:") ? await readH1Thread(env.DB, threadId.slice(3)) : await readThread(env.DB, threadId);
      if (!thread) return dashboardJson({ status: "not_found" }, 404);
      return dashboardJson({ status: "ok", thread });
    } catch (error) {
      console.error("thread_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "thread_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/war-room/latest") {
    try {
      const bar = url.searchParams.get("bar");
      const room = await readWarRoom(env.DB, { barTime: bar && Number.isFinite(Date.parse(bar)) ? bar : null, metrics: true });
      if (!room) return dashboardJson({ status: "not_found", enabled: warRoomEnabled(env) }, 404);
      return dashboardJson({ status: "ok", enabled: warRoomEnabled(env), room });
    } catch (error) {
      console.error("war_room_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/health/alerts") {
    // The Nexus Priority Queue: open health alerts and those resolved in the last 24 hours.
    try {
      return dashboardJson({ status: "ok", ...(await readHealthAlerts(env.DB)) });
    } catch (error) {
      console.error("health_alerts_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/omega/position-manager") {
    // The Position Manager's recent actions, its mode and today's council spend against the cap: read-only.
    return dashboardJson({ status: "ok", ...(await readPositionManager(env, { limit: Number(url.searchParams.get("limit") || 50) })) });
  }
  if (url.pathname === "/api/news/daily") {
    // The News tab: the last 24 hours of news, each headline with its gold bias, and the TLDR.
    try {
      // NEWS_GEOPOLITICS_MODE record: Nexus also shows the day's geopolitical headlines (the engine's readers do not).
      const daily = await readNewsDaily(env.DB, { geopoliticsForDisplay: true });
      if (!daily) return dashboardJson({ status: "not_found", enabled: newsDailyEnabled(env) }, 404);
      return dashboardJson({ status: "ok", enabled: newsDailyEnabled(env), daily });
    } catch (error) {
      console.error("news_daily_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/tldr") {
    try {
      return dashboardJson({ status: "ok", ...(await readTldr(env.DB)) });
    } catch (error) {
      console.error("tldr_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/live") {
    try {
      const items = await readLive(env.DB, { since: Number(url.searchParams.get("since") || "0"), limit: Number(url.searchParams.get("limit") || "50") });
      const m5Verified = await m5ParityApproved(env.DB);
      return dashboardJson({ status: "ok", enabled: liveRoomEnabled(env), cadence: "15m", label: m5Verified ? M5_VERIFIED_LABEL : M5_UNVERIFIED_LABEL, m5_verified: m5Verified, items });
    } catch (error) {
      console.error("live_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "live_unavailable" }, 500);
    }
  }
  // Exact routes before the /api/hud/:candle_key prefix (the #110 lesson): levels and regime of
  // the latest HUD snapshot of one timeframe, for the Nexus level ladder and regime radar.
  if (url.pathname === "/api/hud/levels") {
    const timeframe = url.searchParams.get("tf") || "60";
    if (!LEVEL_TIMEFRAMES.includes(timeframe)) return dashboardJson({ status: "error", error: "tf must be 15, 60, 240 or 1D" }, 400);
    try {
      const snapshot = await loadHudSnapshot(env, { timeframe });
      if (!snapshot) return dashboardJson({ status: "not_found", timeframe }, 404);
      const verified = (await approvedComparable(env, snapshot.candle_key)) ? await barsVerified(env, snapshot.candle_key) : false;
      return dashboardJson({ status: "ok", levels: hudLevels(snapshot, { barsVerified: verified }) });
    } catch (error) {
      console.error("hud_levels_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/key-levels") {
    // Key Level Agent (owner decision 2026-11-06): the zones where the key levels of every chart stack.
    try {
      return dashboardJson({ status: "ok", key_levels: (await readStrategy(env)).key_levels });
    } catch (error) {
      console.error("key_levels_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/strategy") {
    // Strategy engine (owner decision 2026-11-06): the decision from the consensus of all agents
    // across D1 to 5m, with its key levels and reward-to-risk. Advisory only.
    try {
      return dashboardJson({ status: "ok", strategy: await readStrategy(env) });
    } catch (error) {
      console.error("strategy_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/ledger") {
    // Signal Ledger: every directional signal followed to its outcome in R (advisory, never money).
    // Plus synchronized Omega MT5 broker execution & TCA telemetry.
    try {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "30") || 30));
      // N1b: the broker state (positions, account) only for the owner or a service token; null for anyone else.
      const brokerReader = (await ownerReader(request, env as unknown as Record<string, unknown>)).reader;
      const [ledger, omega] = await Promise.all([
        readLedger(env, { days }),
        !brokerReader ? Promise.resolve(null) : brokerOverview(env).catch((err) => {
          console.warn("brokerOverview in ledger endpoint failed:", err);
          return null;
        })
      ]);
      return dashboardJson({ status: "ok", ledger, omega });
    } catch (error) {
      console.error("ledger_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/macro") {
    // Macro War Room (owner decision 2026-11-08): the latest session, with its bus, discussion and conclusion.
    try {
      return dashboardJson({ status: "ok", macro: await readMacroRoom(env.DB) });
    } catch (error) {
      console.error("macro_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/alerts") {
    // Backlog 11.2: the Telegram alerts of the Signal Ledger (recorded and pending events). Read-only;
    // says whether the bot is configured, never a secret value.
    try {
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get("days") || "7") || 7));
      return dashboardJson({ status: "ok", alerts: await readLedgerAlerts(env, { days }) });
    } catch (error) {
      console.error("alerts_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/ai-usage") {
    // Owner 2026-11-11 ("kurangi neuron/hari"): Workers AI tokens and estimated neurons per day, source
    // and model, with the room memo counters (src/ai-usage.mjs, src/room-memo.mjs). Read-only.
    try {
      const days = Math.min(31, Math.max(1, Number(url.searchParams.get("days") || "2") || 2));
      return dashboardJson({ status: "ok", usage: await readAiUsage(env.DB, { days }), room_memo_enabled: roomMemoEnabled(env) });
    } catch (error) {
      console.error("ai_usage_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/compliance") {
    // Agent compliance (RFC_AETHER_KNOWLEDGE_GUARDIAN A1): rule breaks per 100 room messages.
    try {
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get("days") || "7") || 7));
      return dashboardJson({ status: "ok", compliance: await readCompliance(env, { days }) });
    } catch (error) {
      console.error("compliance_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/aether/status") {
    // Aether A5: the push ledger of decision cards sent to cryptophys-aether (no card content).
    try {
      return dashboardJson({ status: "ok", aether: { ...(await aetherPushStatus(env)), learned_pack: await packStatus(env), sync: await aetherSyncStatus(env), doctrine: await fetchEffectiveDoctrine(env) } });
    } catch (error) {
      console.error("aether_status_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/aether/nexus-analytics") {
    // Intelligent Aether Bridge: exposes synthesized Nexus Analytics telemetry feeding the quorum weighting engine.
    try {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "30") || 30));
      return dashboardJson({ status: "ok", ...(await collectNexusAnalytics(env, { days })) });
    } catch (error) {
      console.error("nexus_analytics_api_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/decision-cards") {
    // Decision cards for Aether (RFC_AETHER_KNOWLEDGE_GUARDIAN §6.1): no levels, prices or sizes.
    try {
      const chart = url.searchParams.get("chart") || "60";
      return dashboardJson({ status: "ok", cards: await loadDecisionCards(env, { chart, limit: Number(url.searchParams.get("limit") || "6") || 6 }) });
    } catch (error) {
      console.error("decision_cards_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/engine/decision") {
    // The Decision Engine's latest decision (owner decisions 2026-11-09: the single SSOT).
    try {
      return dashboardJson({ status: "ok", enabled: decisionEngineEnabled(env), decision: await readLatestDecision(env) });
    } catch (error) {
      console.error("engine_decision_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/engine/decisions") {
    try {
      // The Decision Engine's scored record (the kernel's Signal Analyst reads it here; owner 2026-11-15).
      const outcome_summary = await outcomeSummary(env.DB, { subject: ENGINE_SUBJECT, timeframe: "15" }).catch(() => null);
      return dashboardJson({ status: "ok", enabled: decisionEngineEnabled(env), decisions: await readDecisions(env, { limit: Number(url.searchParams.get("limit") || "24") || 24 }), outcome_summary });
    } catch (error) {
      console.error("engine_decisions_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/trading-mode") {
    // Read only (owner 2026-11-13): a GET never changes the mode. A person changes it through the Omega
    // Worker's POST /api/trading-mode (Access identity, same origin), which calls OmegaGateway.setTradingMode.
    if (url.searchParams.has("mode")) return dashboardJson({ status: "error", error: "read_only", hint: "POST /omega/api/trading-mode as a signed-in person" }, 405);
    try {
      const sel = await modeStatus(env) as Record<string, unknown>;
      return dashboardJson({ status: "ok", mode: await tradingMode(env), pinned: ["scalp", "intraday", "swing", "range"].includes(String(env.TRADING_MODE ?? "").trim().toLowerCase()),
        // Phase 4: Auto (selector + council) or pinned by the owner; the last switch (an automatic one can be vetoed).
        auto: sel.auto === true, owner_pinned: sel.pinned === true, baseline: sel.baseline ?? null, last_switch: sel.last_switch ?? null,
        // MS2 (additive): each mode's evidence per 1H regime, live against shadow, and the probation (src/mode-selector.mjs).
        selector: await modeEvidenceStatus(env).catch(() => null) });
    }
    catch (error) { console.error("trading_mode_failed", error); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/limit-first") {
    // E1 (src/limit-first.mjs): the switch, the limit-first orders, the revert and the record-only own-type gate's
    // evidence (pass and block: n, mean R, fill; the promotion criterion). Read only; no price.
    const view = await limitFirstStatus(env) as Record<string, unknown>;
    return dashboardJson(view, view.status === "failed" ? 500 : 200);
  }
  if (url.pathname === "/api/range-shadow") {
    // Range shadow (src/range-shadow.mjs): range's cells with and without the both-side setups, the cap and the intraday
    // range episodes. Read only; no price, no lot.
    const view = await rangeShadowStatus(env) as Record<string, unknown>;
    return dashboardJson(view, view.status === "failed" ? 500 : 200);
  }
  if (url.pathname === "/api/deals") {
    try {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit") || "200") || 200));
      return dashboardJson({ status: "ok", deals: await listDeals(env, { limit, account: "last" }) });
    } catch (error) {
      console.error("deals_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "deals_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/organism/status") {
    // Measured only (owner 2026-11-12): no treasury, quota or sync label that nothing measured.
    try {
      return dashboardJson({ status: "ok", organism: await organismStatus(env), timestamp: new Date().toISOString() });
    } catch (error) {
      console.error("organism_status_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/patterns/calibration") {
    // The chart patterns' measured record on gold and the weight factors in force (src/pattern-calibration.mjs).
    // The Nexus page's view of the patterns themselves is GET /api/chart-patterns (B9, INTEL_VIEW_PATHS below).
    return dashboardJson({ status: "ok", calibration: await readPatternCalibration(env) });
  }
  if (url.pathname === "/api/feature-switches") {
    // FS1 (src/feature-switch-store.mjs): every feature switch with its value in force, read-only here (no viewer: the
    // owner's panel changes them through Omega's POST /omega/api/feature-switches).
    return dashboardJson(await featureSwitchesPayload(env, { canControl: false }));
  }
  if (url.pathname === "/api/zones") {
    // Z5 (src/zone-readings.mjs zonesView): the zone readings, the zone_blocked cohort, the rule arms, the breaker, the
    // stance shares and Omega's attribution. Words, ATR and R only; SELECT only (a table not there yet reads as []).
    // Gated on ZONE_READINGS alone (B8 folds it under INTEL_VIEWS when it lands); a POST is refused in fetch (405).
    if (zoneReadingsMode(env) === "off") return dashboardJson({ status: "not_found", reason: "zone_readings_off" }, 404);
    try { return dashboardJson(await zonesView(env)); }
    catch (error) { console.error("zones_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "zones_unavailable" }, 500); }
  }
  if (url.pathname === "/api/strategy-agents") {
    // The strategy agents (src/strategy-agents.mjs): the registry with each agent's status and what it is
    // made for, its measured record from the plan learner, and for the latest decision each agent's plan
    // and the one the trade took.
    try {
      const [state, latest, reco, council, veto, cdGate, policyState] = await Promise.all([readPlanLearning(env), decisionEngineEnabled(env) ? readLatestDecision(env) : Promise.resolve(null), readRecommendations(env), readCouncilVerdicts(env), agentVetoStatus(env).catch(() => null), cdGateStatus(env).catch(() => null), readAgentPolicy(env)]);
      // AG1: the policy's statuses and reasons beside the status in force (equal in "on"; recorded only in "record").
      const pview = policyView(policyState) as Record<string, any> | null;
      const statusEnv = agentPolicyMode(env) === "on" && policyState ? { ...env, AGENT_POLICY_STATE: policyState } : env;
      const verdicts = (((council as Record<string, any> | null)?.verdicts ?? {}) as Record<string, any>);
      const d = latest as Record<string, any> | null;
      const records = ((state as Record<string, any> | null)?.agents ?? []) as Array<Record<string, any>>;
      const cards = (((reco as Record<string, any> | null)?.cards ?? []) as Array<Record<string, any>>);
      return dashboardJson({
        status: "ok", mode: strategyAgentsMode(env), default_agent: DEFAULT_AGENT,
        // The recommendation cards (RFC §3), from KV: computed on the ledger step, never on this poll.
        recommendations: reco ? { computed_at: (reco as Record<string, any>).computed_at ?? null, context: (reco as Record<string, any>).context ?? null } : null,
        agents: agentCatalog(agentStatuses(statusEnv, { records }), { suspended: suspendedAgents(records).map((x) => x.id) }).map((a) => { const c = cards.find((x) => x.id === a.id) ?? null; return { ...a, record: records.find((r) => r.agent === a.id) ?? null, card: c, recommendation: c?.recommendation ?? null, arm: c?.arm ?? null, verdicts: verdicts[a.id] ?? null, policy: pview?.[a.id] ?? null }; }),
        agent_policy: { mode: agentPolicyMode(env), computed_at: (policyState as Record<string, any> | null)?.computed_at ?? null, knobs: (policyState as Record<string, any> | null)?.knobs ?? null, bounds: (policyState as Record<string, any> | null)?.bounds ?? null, statuses: policyStatuses(policyState), moves: ((policyState as Record<string, any> | null)?.moves ?? []).slice(-10).map((m: Record<string, any>) => ({ id: m.id, from: m.from, to: m.to, at: new Date(m.at_ms).toISOString(), kind: m.kind, reason: m.reason })) },
        council: council ? { day: (council as Record<string, any>).day ?? null, acting: (council as Record<string, any>).acting ?? false } : null,
        // The patterns the breaker holds back (their own trades here lost; the rest of the family trades on).
        suspended_patterns: suspendedPatterns(records),
        // SV1b (src/agent-veto.mjs): the veto rule in force and its source, the softened decisions, the closed softened trades and their mean R.
        veto_rule: veto,
        // CDG (src/cd-gate.mjs): the learned confidence-drop gate's cells per agent|side|bucket, read only.
        cd_gate: cdGate,
        latest: d ? { decision_key: d.decision_key, bar_close: d.bar_close, stance: d.stance, chosen: d.trade ? (d.trade.strategy ?? DEFAULT_AGENT) : null, plans: d.strategy_plans ?? null } : null
      });
    } catch (error) {
      console.error("strategy_agents_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/plan-learning") {
    // The plan learner (src/plan-learning.mjs, shadow): each entry and stop arm against the plan on gold's
    // own price action, the pick per market condition, the walk-forward verdict, and what it would place
    // for the latest decision. Advice only: no decision and no order reads it.
    try {
      const [state, latest] = await Promise.all([readPlanLearning(env), decisionEngineEnabled(env) ? readLatestDecision(env) : Promise.resolve(null)]);
      const d = latest as Record<string, any> | null;
      const trade = d?.trade ? { decision_key: d.decision_key, bar_close: d.bar_close, side: d.trade.side, entry: d.trade.entry, stop: d.trade.stop, tp: d.trade.tp, rrr: d.trade.rrr ?? null } : null;
      const grid = await readGridChoices(env);
      return dashboardJson({ status: "ok", mode: planLearningMode(env), learning: state, latest: trade ? { plan: trade, advice: planAdviceFor(d, state) } : null, grid_adapt: grid ? { mode: gridAdaptMode(env), day: grid.day ?? null, gate: grid.gate ?? null, slices: grid.slices ?? {}, held: grid.held ?? {} } : { mode: gridAdaptMode(env), slices: {} } });
    } catch (error) {
      console.error("plan_learning_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/council/suggestions") {
    // Call for Councils P1 (docs/RFC_CALL_FOR_COUNCILS.md §1.2, §12): the topics the deterministic flags suggest,
    // the mode (CFC_MODE) and the catalogue of topic keys the page's picker offers. Read-only; no session in P1.
    try {
      return dashboardJson({ status: "ok", ...(await readSuggestions(env, { limit: Number(url.searchParams.get("limit") || "50") || 50 })), catalog: topicCatalog() });
    } catch (error) {
      console.error("council_suggestions_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/council/archive") {
    // CFC-A4: every topic's chain (topic -> session -> proposal), newest change first, one status and the next actor each.
    try { return dashboardJson({ status: "ok", ...(await readCouncilArchive(env, { cursor: url.searchParams.get("cursor"), limit: Number(url.searchParams.get("limit") || "20") || 20, scope: url.searchParams.get("scope"), status: url.searchParams.get("status") })) }); }
    catch (error) { console.error("council_archive_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/council/sessions") {
    // Call for Councils P2: the sessions (newest first), whether they run, and the limits. Read-only.
    try { return dashboardJson({ status: "ok", ...(await listSessions(env)) }); }
    catch (error) { console.error("council_sessions_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/council/proposals") {
    // The options the owner accepted and where each stands (shadow test, handed to the platform, live). Read-only.
    try {
      const listed = await listProposals(env);
      const platform = await platformStates(env, listed.proposals.map((p: { id: string }) => p.id));
      return dashboardJson({ status: "ok", proposals: listed.proposals.map((p: { id: string }) => ({ ...p, platform: platform[p.id] ?? null })), live_knobs: await readKnobOverrides(env), platform_poll: await decisionsPollStatus(env) });
    }
    catch (error) { console.error("council_proposals_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/council/session") {
    // One session: each seat's opinion by round, the moderator's options, the owner's messages. Read-only.
    const id = String(url.searchParams.get("id") ?? "");
    if (!/^cfc_[a-z0-9_]{4,40}$/.test(id)) return dashboardJson({ status: "error", error: "invalid_id" }, 400);
    try { const s = await readSession(env, id); return s ? dashboardJson({ status: "ok", session: s }) : dashboardJson({ status: "error", error: "not_found" }, 404); }
    catch (error) { console.error("council_session_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/council/evidence") {
    // Call for Councils P1: the evidence pack of one topic (src/cfc-pack.mjs), built now from the stored tables, with
    // no price in it. The topic key is checked against the topic grammar first; anything else is a 400.
    const topic = url.searchParams.get("topic");
    const parsed = parseTopicKey(topic);
    if (!parsed.ok) return dashboardJson({ status: "error", error: "invalid_topic", detail: parsed.error }, 400);
    try {
      const pack = await buildEvidencePack(env, parsed.key);
      if (pack.error) return dashboardJson({ status: "error", error: "invalid_topic", detail: pack.error }, 400);
      return dashboardJson({ status: "ok", pack });
    } catch (error) {
      console.error("council_evidence_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/model/dataset/summary") {
    // The custom model's dataset: rows by label status, outcomes per side (src/model-dataset.mjs).
    return dashboardJson({ status: "ok", dataset: await readModelDatasetSummary(env) });
  }
  if (url.pathname === "/api/model/baseline") {
    // The self-trained baseline: walk-forward checks, the prospective record, the features it leans on.
    return dashboardJson({ status: "ok", baseline: baselineStatus(await readBaseline(env)) });
  }
  if (url.pathname === "/api/model/gbm") {
    // The daily decision model (src/model-gbm.mjs): the trainer's walk-forward checks, its top features and
    // its prospective record from the shadow predictions (never the trees).
    try {
      const rows = (await loadLabeledRows(env, { limit: 2000 })) as Array<Record<string, any>>;
      const prospective = prospectiveRecord(rows.map((r) => ({ ...r, shadow: r.shadow?.gbm ?? null })));
      // MA1 (b): the gate's state from the AI Worker's own key (promoted, would_promote or not_promoted).
      return dashboardJson({ status: "ok", gbm: gbmStatus(await readGbm(env), prospective, await readGbmPromotion(env)) });
    } catch (error) {
      console.error("model_gbm_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "model_gbm_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/model/dataset") {
    // The labeled rows for training, paged by bar close (behind Cloudflare Access like every /api route).
    try {
      return dashboardJson({ status: "ok", dataset: await readModelDataset(env, { since: url.searchParams.get("since") || "", limit: Number(url.searchParams.get("limit") || "1000") }) });
    } catch (error) {
      console.error("model_dataset_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "model_dataset_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/conclusion/global") {
    try {
      return dashboardJson(await globalConclusionBody(env));
    } catch (error) {
      console.error("global_conclusion_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/hud/latest" || url.pathname.startsWith("/api/hud/")) {
    try {
      const askedTf = url.searchParams.get("tf") || "60";
      const timeframe = LEVEL_TIMEFRAMES.includes(askedTf) ? askedTf : "60";
      const tail = decodeURIComponent(url.pathname.slice("/api/hud/".length));
      const candleKey = tail === "latest" ? null : tail;
      const snapshot = await loadHudSnapshot(env, { timeframe: candleKey ? candleKey.split(":")[2] || timeframe : timeframe, candleKey });
      if (!snapshot) return dashboardJson({ status: "not_found" }, 404);
      return dashboardJson({ status: "ok", hud: await hudReadings(env, snapshot) });
    } catch (error) {
      console.error("hud_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/public-projection") {
    // Content roadmap P1: recaps of past decisions for a future content agent, after the public delay, with no
    // level, plan or account data (src/public-projection.mjs); read-only, behind Access like the rest of /api.
    try {
      return dashboardJson({ status: "ok", ...(await readPublicProjection(env, { days: Number(url.searchParams.get("days") || "7") || 7 })) });
    } catch (error) {
      console.error("public_projection_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "public_projection_unavailable" }, 500);
    }
  }

  if (url.pathname === "/api/model-router") {
    // CL1 PR2: the live provider chain (src/provider-router.mjs): switches, per role and provider, spend against the caps,
    // the breaker, the rollbacks and the council's stance mix; read-only, counts only.
    try {
      return dashboardJson({ status: "ok", ...(await readModelRouter(env as unknown as Record<string, unknown>, { days: Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "7") || 7)) })) });
    } catch (error) {
      console.error("model_router_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "model_router_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/confidence-calibration") {
    // Per-model confidence calibration (src/confidence-calibration.mjs): the switch, the rules, per model n, ECE and the
    // reliability bins; read-only, price-free.
    try {
      return dashboardJson({ status: "ok", ...(await readCalibrationView(env)) });
    } catch (error) {
      console.error("confidence_calibration_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "confidence_calibration_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/risk-kernel") {
    // Unified Institutional Risk Kernel & Realistic TCA summary (src/risk-kernel.mjs).
    // Strictly read-only, non-PII, non-broker-credential summary (viewer-safe).
    try {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "30") || 30));
      const [calView, latest, ledger] = await Promise.all([
        readCalibrationView(env).catch(() => null),
        readLatestDecision(env).catch(() => null),
        readLedger(env, { days }).catch(() => null)
      ]);
      const d = (latest && typeof latest === "object" ? latest : null) as Record<string, any> | null;
      const calModels = ((calView as Record<string, any> | null)?.models ?? {}) as Record<string, any>;
      const modelId = typeof d?.model === "string" ? d.model : Object.keys(calModels)[0] ?? null;
      const cc = modelId && typeof d?.confidence === "number" ? calibrateFor(calView, modelId, d.confidence) : null;
      const calModel = modelId ? calModels[modelId] ?? null : null;

      let debiasSummary = d?.debias_audit ?? null;
      if (!debiasSummary && Array.isArray(d?.witnesses)) {
        const stats = debiasWeights(d.witnesses);
        const biasFlags = detectDecisionBiases({
          cards: d.witnesses,
          quorumRaw: d.quorum ?? null,
          debiasStats: stats,
          calibration: cc ? { raw: cc.raw, shrunk: cc.shrunk ?? cc.calibrated } : null,
          latencySec: typeof d.latency_seconds === "number" ? d.latency_seconds : null
        });
        debiasSummary = debiasStamp({ mode: "advisory", stats, quorumRaw: d.quorum ?? null, biasFlags });
      }

      // No assumed inputs (2026-12-15): a figure whose input is missing is null, never built on a literal price, ATR,
      // equity, win probability or payoff.
      const atr1h = typeof d?.strategy?.atr_h1 === "number" && Number.isFinite(d.strategy.atr_h1) && d.strategy.atr_h1 > 0 ? d.strategy.atr_h1 : null;
      const refPx = typeof d?.strategy?.price === "number" && Number.isFinite(d.strategy.price) && d.strategy.price > 0 ? d.strategy.price : null;
      const prob = typeof cc?.effective_confidence === "number" ? cc.effective_confidence : (typeof calModel?.win_rate === "number" ? calModel.win_rate : null);
      const tcaRealistic = (ledger as Record<string, any> | null)?.tca_realistic ?? computeTcaSummary([]);
      const ledgerTp1 = (ledger as Record<string, any> | null)?.by_source?.decision?.tp1 ?? (ledger as Record<string, any> | null)?.all?.tp1 ?? null;
      const payoffR = typeof d?.trade?.rrr?.tp1 === "number" && Number.isFinite(d.trade.rrr.tp1) && d.trade.rrr.tp1 > 0 ? d.trade.rrr.tp1 : null;

      return dashboardJson({
        status: "ok",
        version: RISK_KERNEL_VERSION,
        generated_at: new Date().toISOString(),
        active_switches: {
          debias_quorum_mode: debiasQuorumMode(env),
          model_baseline_regularized: modelBaselineRegularizedMode(env)
        },
        calibration_health: {
          mode: (calView as Record<string, any> | null)?.mode ?? "record",
          active_model: modelId,
          n: calModel?.n ?? 0,
          win_rate: calModel?.win_rate ?? null,
          mean_confidence: calModel?.mean_confidence ?? null,
          ece_raw: calModel?.ece_raw ?? null,
          ece_holdout: calModel?.ece_holdout ?? null,
          ece_quantile_holdout: calModel?.ece_quantile_holdout ?? null,
          brier_skill_holdout: calModel?.brier_skill_holdout ?? null,
          applies: Boolean(calModel?.applies),
          applies_adaptive: Boolean(calModel?.applies_adaptive),
          decision_calibration: cc
        },
        debias_summary: debiasSummary,
        // Null without a win probability (a calibration fit or the model's win rate) or a payoff (the latest decision's
        // trade). No baseline ATR is kept, so there is no volatility scaling (vol_scale null).
        risk_throttle: computeRiskThrottle({ calibratedProb: prob, payoffR }),
        tca_realistic: {
          ...tcaRealistic,
          ledger_reported_r: ledgerTp1?.total_r ?? null,
          ledger_reported_pf: ledgerTp1?.profit_factor ?? null,
          ledger_reported_trades: ledgerTp1?.trades ?? null
        },
        // Per 0.01 lot from the latest decision's 1H ATR; null without it. No equity is read here, so no percentages.
        var_template_per_001_lot: computeVarCvar({ netLots: 0.01, price: refPx, atr1h, horizonHours: 24 })
      });
    } catch (error) {
      console.error("risk_kernel_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "risk_kernel_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/agents/inventory" || url.pathname === "/api/ai/logic") {
    // Generated from the code rosters, the role models and the DNA, plus D1 use (src/agent-inventory.mjs); read-only.
    try {
      return dashboardJson(url.pathname === "/api/ai/logic" ? await aiLogic(env, { days: Number(url.searchParams.get("days") || "14") || 14 }) : await agentInventory(env));
    } catch (error) {
      console.error("agent_inventory_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "inventory_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/room-runs/status") {
    // ADR-0015 phase 2a in shadow (src/room-runs.mjs): the run documents per room and the last comparisons.
    try {
      return dashboardJson(await roomRunsStatus(env, { limit: Number(url.searchParams.get("limit") || "24") }));
    } catch (error) {
      console.error("room_runs_status_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "room_runs_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/neuron-allocation") {
    // What each agent costs in neurons and delivers in hit rate (src/neuron-allocation.mjs); read-only.
    try {
      return dashboardJson(await readNeuronAllocation(env, { days: Number(url.searchParams.get("days") || "7") }));
    } catch (error) {
      console.error("neuron_allocation_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error", error: "neuron_allocation_unavailable" }, 500);
    }
  }
  if (url.pathname === "/api/scorecards/v4") {
    try {
      return dashboardJson(await scorecardsV4Payload(env, { days: Number(url.searchParams.get("days") || "30") || 30 }));
    } catch (error) {
      console.error("scorecards_v4_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/scorecards") {
    try {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "30") || 30));
      const subjects = await scorecards(env.DB, { days, snapshot: true }) as JsonObject[];
      // P7 (RFC §7): the room agents' track records, by chart, best weight first.
      const agents = (tf: string, nameOf: (id: string) => string) => subjects
        .filter(c => c.timeframe === tf && String(c.subject).startsWith("agent:"))
        .map((c): JsonObject => { const id = String(c.subject).slice(6); return { id, name: nameOf(id), family: familyOf(id), ...reputationOf(c) }; })
        .sort((x, y) => Number(y.weight) - Number(x.weight) || Number(y.decisive) - Number(x.decisive));
      return dashboardJson({
        status: "ok", version: SCORING_VERSION, scoring: SCORING, window_days: days, subjects,
        reputation: { version: REPUTATION_VERSION, prior: REPUTATION_PRIOR, weight_range: WEIGHT_RANGE, rooms: { "15m": agents("15", agentName), "1H": agents("60", tfAgentName) } },
        stuck_states: (await listStuckStates(env.DB, { limit: 20 })).filter(s => s.status === "open")
      });
    } catch (error) {
      console.error("scorecards_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/threads/timeframe") {
    // The 1H, 4H and D1 tabs of the Nexus right panel (15m reads /api/war-room/latest).
    const asked = (url.searchParams.get("chart") || "").toUpperCase();
    const chart = ({ "1H": "H1", "4H": "H4", D: "D1", "1D": "D1" } as Record<string, string>)[asked] ?? asked;
    if (!["H1", "H4", "D1"].includes(chart)) return dashboardJson({ status: "error", error: "chart must be H1, H4 or D1" }, 400);
    try {
      const body = await timeframeThreadBody(env, chart);
      return dashboardJson(body, body.status === "ok" ? 200 : 404);
    } catch (error) {
      console.error("tf_thread_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/indicator-agents") {
    // P2 (RFC_INDICATOR_AGENT_PLATFORM §9): every indicator agent's manifest with its live state.
    try {
      return dashboardJson({ status: "ok", ...(await indicatorAgents(env)) });
    } catch (error) {
      console.error("indicator_agents_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/wiki/metrics") {
    // MN1 (owner 2026-12-15): the Nexus Wiki's "Agents & Metrics" page, generated from the manifests and the metric
    // glossary (src/metric-glossary.mjs). Static and read-only: names, labels and formulas in words; no price, account
    // or decision data.
    return dashboardJson({ status: "ok", ...wikiMetrics() });
  }
  if (url.pathname === "/api/shadow-versions") {
    try {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || "30") || 30));
      return dashboardJson({ status: "ok", ...(await readShadowVersions(env, { days, candidates: await shadowCandidates(env) })) });
    } catch (error) {
      console.error("shadow_versions_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/calendar") {
    // Backlog 11.1: the week's economic events (ForexFactory export, cached hourly) and the event-risk gate.
    try { return dashboardJson({ status: "ok", ...(await readCalendar(env)) }); }
    catch (error) {
      console.error("calendar_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/correlations") {
    // Backlog 11.3: DXY, US10Y and silver beside gold on the cached 4h series (context only).
    try { return dashboardJson({ status: "ok", ...(await readCorrelations(env)) }); }
    catch (error) {
      console.error("correlations_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/ea/signal") {
    // The MT5 Expert Advisor's signal (owner decisions 2026-11-09, src/ea-signal.mjs): one flat object.
    // Behind Cloudflare Access (ai.cryptophys.work/api/*): the EA sends a service token.
    try { return dashboardJson(await eaSignal(env)); }
    catch (error) { console.error("ea_signal_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ kill: true, side: "NONE", error: "unavailable" }, 500); }
  }
  if (url.pathname === "/api/lens") {
    // The Positioning & Liquidity analyst (docs/RFC_POSITIONING_LIQUIDITY.md §10): per lens the weight per mode and its
    // source, the score, the floor, lens B's baseline, the COT freshness and the owner's switches. No price.
    try { return dashboardJson({ status: "ok", ...(await lensStatus(env)) }); }
    catch (error) { console.error("lens_status_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (INTEL_VIEW_PATHS.includes(url.pathname)) {
    // The Nexus Intelligence views (Track B): B8 the liquidity view (src/liquidity-view.mjs), B9 the chart patterns
    // view (src/chart-patterns-view.mjs, ?history=0..24; the feed's prices only). Nexus only (behind Cloudflare
    // Access), with prices labelled by scale; read-only. The strategy memo is read once for the views
    // (readStrategy, 60 s per isolate); INTEL_VIEWS = "off" answers 404.
    if (!intelViewsOn(env)) return dashboardJson({ status: "not_found", reason: "intel_views_off" }, 404);
    if (url.pathname === "/api/gating") {
      // The Nexus Gating page (Execution › Gating, owner 2026-12-02; src/gating-view.mjs): the latest decision's guardrails,
      // witnesses and quorum, the thresholds per mode, the FS1 rows and Omega settings behind them and the EA signal's gates,
      // composed from their own reads; price-free (every check detail masked) and secret-free. It needs no strategy memo.
      try { return dashboardJson({ status: "ok", ...(await readGatingView(env)) }); }
      catch (error) { console.error("gating_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "gating_unavailable" }, 500); }
    }
    if (url.pathname === "/api/smc-structure") {
      // xauusd#780 PR-SMC2 (src/smc-structure-view.mjs): the SMC structure of the feed's last 160 closed bars per chart.
      // It needs no strategy memo, so it answers before that read; SMC_STRUCTURE_MODE "off" reads no KV at all.
      try { return dashboardJson({ status: "ok", ...(await readSmcStructureView(env)) }); }
      catch (error) { console.error("smc_structure_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "smc_structure_unavailable" }, 500); }
    }
    if (url.pathname === "/api/algo-labs") {
      // xauusd#903 PR-AL1 (src/algo-labs-view.mjs): read-only Technical › Algo Labs 5m OB volume & target confluence view.
      try { return dashboardJson({ status: "ok", ...(await readAlgoLabsView(env)) }); }
      catch (error) { console.error("algo_labs_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "algo_labs_unavailable" }, 500); }
    }
    if (url.pathname === "/api/tau-clock") {
      // Activity clock (src/tau-clock.mjs, owner 2026-12-12): the feed's tick-volume clock, its setup and the record-only
      // stamps on the 15m decisions. Price-free; read by no decision path. TAU_CLOCK_MODE "off" reads no KV or D1.
      try { return dashboardJson({ status: "ok", ...(await readTauClockView(env)) }); }
      catch (error) { console.error("tau_clock_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "tau_clock_unavailable" }, 500); }
    }
    const strategy = await readStrategyMemo(env);
    if (url.pathname === "/api/liquidity") {
      try { return dashboardJson({ status: "ok", ...(await readLiquidityView(env, { strategy })) }); }
      catch (error) { console.error("liquidity_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "liquidity_unavailable" }, 500); }
    }
    if (url.pathname === "/api/chart-patterns") {
      try { return dashboardJson({ status: "ok", ...(await readChartPatternsView(env, { strategy, history: url.searchParams.get("history") })) }); }
      catch (error) { console.error("chart_patterns_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "chart_patterns_unavailable" }, 500); }
    }
    if (url.pathname === "/api/orb") {
      // B14: the London and New York opening ranges and the orb_breakout agent (src/orb-view.mjs; the feed's prices only).
      try { return dashboardJson({ status: "ok", ...(await readOrbView(env, { strategy })) }); }
      catch (error) { console.error("orb_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "orb_unavailable" }, 500); }
    }
    if (url.pathname === "/api/amd") {
      // ?tf=15m (default, today's body) | 5m | 1h | 4h | 1d (owner 2026-12-02, src/amd-view.mjs readAmdTfView); anything else 400.
      const tf = amdTfOf(url.searchParams.get("tf"));
      if (!tf) return dashboardJson({ status: "error", error: "invalid_tf", allowed: AMD_TF_KEYS }, 400);
      try { return dashboardJson({ status: "ok", ...(await readAmdView(env, { strategy, tf })) }); }
      catch (error) { console.error("amd_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "amd_unavailable" }, 500); }
    }
    if (url.pathname === "/api/harmonics") {
      try { return dashboardJson({ status: "ok", ...(await readHarmonicsView(env)) }); }
      catch (error) { console.error("harmonics_view_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "harmonics_unavailable" }, 500); }
    }
  }
  if (url.pathname === "/api/athena/reading" || url.pathname === "/api/athena/ledger" || url.pathname === "/api/athena/compare") {
    // Athena (Nexus Local, RFC #1064; src/athena-report.mjs): the owner's three pages, R only (no price, level or
    // account figure). Owner-only (OWNER_READ_PATHS, checked above). ATHENA_MODE "off" answers with empty lists.
    try {
      const body = url.pathname === "/api/athena/reading"
        ? await readAthenaReading(env, { limit: Number(url.searchParams.get("limit") || "50") })
        : url.pathname === "/api/athena/ledger"
          ? await readAthenaLedger(env, { variant: Number(url.searchParams.get("variant") || "1"), arm: url.searchParams.get("arm"), limit: Number(url.searchParams.get("limit") || "100") })
          : await readAthenaCompare(env, { weeks: Number(url.searchParams.get("weeks") || "8") });
      return dashboardJson({ status: "ok", ...body });
    } catch (error) { console.error("athena_report_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "athena_unavailable" }, 500); }
  }
  if (url.pathname === "/api/rsi/report") {
    // RSI-1 P1 (src/rsi-report.mjs): the weekly self-improvement report from one KV key. Price-free and actor-free
    // (loop names, counts, R multiples, timestamps), so any dashboard viewer may read it.
    try { return dashboardJson({ status: "ok", ...(await readRsiReport(env)) }); }
    catch (error) { console.error("rsi_report_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error", error: "rsi_report_unavailable" }, 500); }
  }
  if (url.pathname === "/api/corpus/status") {
    // Corpus Oracle phase 1 (owner 2026-11-11, src/corpus-oracle.mjs): the broker corpus from Omega's
    // active broker, pair and user; freshness, completeness and the basis against the TradingView feed.
    try { return dashboardJson({ status: "ok", ...(await corpusStatus(env)) }); }
    catch (error) { console.error("corpus_status_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/ea/status") {
    try { return dashboardJson({ status: "ok", ...(await eaStatus(env)) }); }
    catch (error) { console.error("ea_status_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/tuning/runs") {
    // The auto-tuning steps of the sweep (src/tune-runs.mjs): the latest run of each step and the recent
    // runs (?step=weighting:15|weighting:60|weighting:240|weighting:1D|witness, ?limit=).
    try { return dashboardJson({ status: "ok", ...(await readTuneRuns(env, { step: url.searchParams.get("step"), limit: Number(url.searchParams.get("limit")) || 48 })) }); }
    catch (error) { console.error("tune_runs_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/weighting/room") {
    // The room guardrail per trading mode (src/room-tuning.mjs, owner 2026-11-19): the value in force per mode, the
    // replay of the values next to it (discovery with Holm, holdout), the reverse shadow, the fidelity and the history.
    // RM1b: `breakout_waive`, the room breakout waiver's state (src/room-waive.mjs roomWaiveStatus: the value in force and
    // its source, the hold, the waived ledger rows, the closed waived trades counted since the last hold and their mean R).
    try { return dashboardJson({ status: "ok", ...(await readRoomTuning(env)), breakout_waive: await roomWaiveStatus(env).catch(() => null) }); }
    catch (error) { console.error("room_tuning_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/weighting/engine") {
    // The Decision Engine's witness weights (src/witness-tuning.mjs): the active set, the replay of the
    // sets next to it (discovery with Holm, holdout), the reverse shadow, the replay fidelity and the history.
    try { return dashboardJson({ status: "ok", ...(await readWitnessTuning(env)) }); }
    catch (error) { console.error("witness_tuning_read_failed", error instanceof Error ? error.message : String(error)); return dashboardJson({ status: "error" }, 500); }
  }
  if (url.pathname === "/api/weighting") {
    // The H1 quorum weighting (src/weighting.mjs): the active point, each agent's own weight, the replay
    // of the neighbouring grid points (discovery with Holm, holdout), the reverse shadow and the history.
    try {
      const tf = url.searchParams.get("timeframe") || "60";
      if (!(WEIGHTING_TIMEFRAMES as readonly string[]).includes(tf)) return dashboardJson({ status: "error", error: "timeframe must be one of 15, 60, 240, 1D" }, 400);
      return dashboardJson({ status: "ok", ...(await readWeightingReplay(env, { timeframe: tf })) });
    } catch (error) {
      console.error("weighting_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/tuning") {
    // Aether A8 (RFC §9, K7): every TUNING_GRID point, running (discovery test with Holm, holdout),
    // stopped or untested. Read-only, built from the cached 30-day shadow view.
    try {
      const shadow = await readShadowVersions(env, { days: 30, candidates: await shadowCandidates(env) });
      // A8 part 2: the deterministic replay of the reputation parameters (src/tuning-replay.mjs). Non-fatal.
      let crowd: unknown = null;
      try { crowd = await readCrowdReplay(env, { days: 30 }); } catch (error) { console.error("crowd_replay_failed", error instanceof Error ? error.message : String(error)); }
      let strategyInputs: unknown = null, strategy: unknown = null;
      try { strategyInputs = await strategyInputsStatus(env); } catch { strategyInputs = null; }
      try { strategy = await readStrategyReplay(env); } catch (error) { console.error("strategy_replay_failed", error instanceof Error ? error.message : String(error)); }
      let knowledge: unknown = null;
      try { knowledge = await readShadowKnowledge(env); } catch (error) { console.error("shadow_knowledge_read_failed", error instanceof Error ? error.message : String(error)); }
      let learnedLive: unknown = null;
      try { learnedLive = await readLearnedLive(env); } catch { learnedLive = null; }
      return dashboardJson({ status: "ok", ...tuningView(shadow, { crowd, strategy, knowledge }), strategy_inputs: strategyInputs, learned_live: learnedLive });
    } catch (error) {
      console.error("tuning_read_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/platform/status") {
    try {
      return dashboardJson({ status: "ok", ...(await platformStatus(env)) });
    } catch (error) {
      console.error("platform_status_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/stuck-states") {
    try {
      return dashboardJson({ status: "ok", scoring: SCORING, items: await listStuckStates(env.DB, { limit: limitParam() }) });
    } catch (error) {
      console.error("stuck_states_failed", error instanceof Error ? error.message : String(error));
      return dashboardJson({ status: "error" }, 500);
    }
  }
  if (url.pathname === "/api/m5-context") {
    try {
      const raw = await env.SIGNAL_CACHE?.get("context:m5:latest");
      if (!raw) return dashboardJson({ status: "not_found" }, 404);
      return dashboardJson({ status: "ok", context: JSON.parse(raw) });
    } catch {
      return dashboardJson({ status: "error" }, 500);
    }
  }
  return dashboardJson({ error: "Not found" }, 404);
}

/**
 * Signal Ledger (owner request 2026-11-07; every 5 minutes since 2026-11-12, "ya kerjakan keduanya"):
 * new signals, each followed to its outcome in R on the closed bars (1m where the 1m series reaches),
 * then each new ledger event to Telegram once, then the execution report to Aether when it changed.
 * Never feeds a room or a decision. Never throws.
 */
/**
 * Health alerts (gap 2, owner decision 2026-11-06): detect operational problems, keep them as open alerts
 * for the Nexus Priority Queue and report state changes to the platform kernel (warning / info, never
 * critical). Non-fatal by design. Also the closed market's hourly heartbeat (src/market-idle.mjs).
 */
// FB1 (2026-12-01): the feed bridge's two alerts join the market-data ones on Telegram, once on open and once on resolve.
// SL-D2 (#756, 2026-12-02): an Omega position without its stop loss, per ticket, the same way.
const MARKET_DATA_TELEGRAM_KINDS = new Set(["market_data_stale", "market_data_fallback", "feed_bridge_disconnected", "macro_feed_stale", "calendar_stale", "calendar_refresh_failing", "sl_missing"]);
const MARKET_DATA_BACK_TEXT: Record<string, string> = {
  market_data_fallback: "XAUUSD SYSTEM · TradingView is back; the broker's bars were replaced and the MT5 fallback ended.",
  feed_bridge_disconnected: "XAUUSD SYSTEM · The feed bridge is back; its bars serve the gold 1m series again.",
  macro_feed_stale: "XAUUSD SYSTEM · The MT5 macro symbols are flowing again; the dollar index, silver and oil series resume.",
  // FB2 (f): the ForexFactory calendar, once on open and once on resolve.
  calendar_stale: "XAUUSD SYSTEM · The economic calendar holds this week's events again; the event-risk gate and the rooms read them.",
  calendar_refresh_failing: "XAUUSD SYSTEM · The ForexFactory calendar refreshed again."
};
async function runHealthStep(env: Env): Promise<void> {
  await runEaHeartbeatRelay(env);
  try {
    const health = await runHealthAlerts(env);
    if (health.opened || health.resolved || (Array.isArray(health.published) && health.published.length)) console.log("health_alerts", JSON.stringify(health));
    // The market data stopping (or coming back) goes to the owner's Telegram once (2026-11-11: the feed
    // stood still for hours behind a TradingView quota and only the stale decisions showed it).
    for (const [list, state] of [[health.opened_alerts, "open"], [health.resolved_alerts, "resolved"]] as const) {
      for (const a of (Array.isArray(list) ? list : []) as Array<{ key?: string; kind?: string; subject?: string }>) {
        if (!MARKET_DATA_TELEGRAM_KINDS.has(String(a.kind))) continue;
        const ticket = String(a.key ?? "").split(":")[1] ?? "";
        const back = a.kind === "sl_missing"
          ? `XAUUSD SYSTEM · Omega position #${/^\d+$/.test(ticket) ? ticket : "?"}: the stop-loss alert cleared (a stop is on the terminal again, or the position closed).`
          : MARKET_DATA_BACK_TEXT[String(a.kind)] ?? "XAUUSD SYSTEM · Market data is flowing again; rooms, news and parity resume.";
        try { await sendTelegram(env, state === "open" ? `XAUUSD SYSTEM · ${a.subject}` : back); }
        catch (e) { console.error("market_data_telegram_failed", e instanceof Error ? e.message : String(e)); }
      }
    }
  } catch (e) { console.error("health_alerts_failed", e instanceof Error ? e.message : String(e)); }
}

/** EA health (the self-healing recoveries) to the Cerebrum chat through the kernel; at most one report per 30 min. */
async function runEaHeartbeatRelay(env: Env): Promise<void> {
  const relay = await relayEaHeartbeat(env);
  if (relay.status !== "disabled" && relay.status !== "waiting" && relay.status !== "idle") console.log("ea_heartbeat_relay", JSON.stringify(relay));
}

/** The strategy arm's platform record (RFC §10): arm/disarm events and picks as strategy_arm.v1, at most one per 30 min. */
async function runStrategyArmRelay(env: Env): Promise<void> {
  const relay = await relayStrategyArm(env);
  if (relay.status !== "disabled" && relay.status !== "waiting" && relay.status !== "idle") console.log("strategy_arm_relay", JSON.stringify(relay));
}

/** The strategies that can be armed: the live ones (a shadow or off agent cannot speak, so it could never trade). */
async function liveAgentIds(env: Env): Promise<string[]> {
  let records: unknown = null;
  try { records = (await readPlanLearning(env))?.agents ?? null; } catch { records = null; }
  const statuses = agentStatuses(env, { records }) as Record<string, string>;
  return Object.entries(statuses).filter(([, s]) => s === "live").map(([id]) => id);
}
/** Why an arm is refused now (the kill switch or the daily loss floor), or null. */
async function armBlocked(env: Env): Promise<string | null> {
  try {
    const control = await readControl(env);
    if (control?.mode === "killed" || String((env as unknown as Record<string, unknown>).EA_SIGNALS_ENABLED ?? "true").trim().toLowerCase() === "false") return "the kill switch is on";
    const row = await env.DB.prepare("SELECT state FROM omega_bridge WHERE id = 1").first<{ state: string | null }>();
    const settings = await readSettings(env) as { settings?: { max_daily_loss_pct?: number } };
    if (dailyLossHit(row?.state ? JSON.parse(row.state) : null, Number(settings?.settings?.max_daily_loss_pct))) return "the daily loss limit is hit";
  } catch { return null; }
  return null;
}

// RSI-1 P1 (src/rsi-adapters.mjs): after a self-improvement loop has returned, its result is read and turned into
// improvement-ledger rows (RSI_MODE "record" only). Reads the result only and never throws, so the loop's decision and
// cadence are unchanged; one log line when a row was written or closed, or the write failed.
async function rsiRecord(env: Env, loop: RsiLoop, result: unknown): Promise<void> {
  try {
    const r = await recordLoopResult(env, loop, result) as { status?: string; written?: number; closed?: number };
    if (r.status === "failed" || Number(r.written) || Number(r.closed)) console.log("rsi_ledger", JSON.stringify({ loop, ...r }));
  } catch (e) { console.error("rsi_ledger_failed", e instanceof Error ? e.message : String(e)); }
}

async function runLedgerStep(env: Env): Promise<void> {
  await runEaHeartbeatRelay(env);
  // ES1 (orchestrator 2026-11-27): the executor bridge that stops syncing in trading hours, once per episode on the
  // Omega Telegram (critical with a position or pending order open); FS3 keeps a market-wide stop quiet, this does not.
  try {
    const es = await runExecutorSilentCheck(env, { send: (text: string) => sendOmegaTelegram(env, escHtml(text)) }) as { status?: string };
    if (es?.status === "opened" || es?.status === "back" || es?.status === "failed") console.log("executor_silent", JSON.stringify(es));
  } catch (e) { console.error("executor_silent_failed", e instanceof Error ? e.message : String(e)); }
  // The change audit on Telegram (owner 2026-11-20): every change that affects trading, debounced per switch per minute.
  try {
    const audit = await runAuditNotify(env) as { status?: string };
    if (audit?.status === "failed") console.log("audit_notify", JSON.stringify(audit));
  } catch (e) { console.error("audit_notify_failed", e instanceof Error ? e.message : String(e)); }
  await runStrategyArmRelay(env);
  // The profile agent's evidence steps (docs/RFC_ACCOUNT_PROFILES.md phase 3): the loss streak and the upgrades,
  // then its risk_profile.v1 record to the platform (at most one report per 30 minutes).
  try {
    const step = await profileAgentTick(env) as { status?: string };
    if (step?.status === "changed" || step?.status === "proposed" || step?.status === "failed") console.log("profile_agent", JSON.stringify(step));
  } catch (e) { console.error("profile_agent_failed", e instanceof Error ? e.message : String(e)); }
  // PT1 (src/public-patterns.mjs, 2026-11-27): the public patterns of M15, H1, H4 and D1 for CTA's fast pass, on a new
  // close of any chart only (pattern detection alone, no strategy build), written to one KV key only when they changed.
  try {
    const pt = await runPatternsStep(env) as { status?: string };
    if (pt?.status === "written" || pt?.status === "failed") console.log("public_patterns", JSON.stringify(pt));
  } catch (e) { console.error("public_patterns_failed", e instanceof Error ? e.message : String(e)); }
  // PH1 (src/public-harmonics.mjs, 2026-12-03): the public harmonic patterns of 1m, 5m, 15m, 1H, 4H and daily for CTA,
  // detected on a new close of each chart only, written to one KV key only when they changed; empty unless
  // HARMONIC_PATTERNS_MODE is "on".
  try {
    const ph = await runHarmonicsStep(env) as { status?: string };
    if (ph?.status === "written" || ph?.status === "failed") console.log("public_harmonics", JSON.stringify(ph));
  } catch (e) { console.error("public_harmonics_failed", e instanceof Error ? e.message : String(e)); }
  // RSI-1 P1 (src/rsi-report.mjs, RSI_MODE record): close the improvement-ledger rows whose attribution window ended with
  // their observational realised effect, and on a Monday (UTC) build last week's RSI report once. Records only.
  try {
    const rc = await closeDueImprovements(env) as { status?: string; closed?: number };
    if ((rc?.closed ?? 0) > 0 || rc?.status === "failed") console.log("rsi_close", JSON.stringify(rc));
    // RSI-1 P2 (record): the L2 meta-evaluator at most every 6 hours (src/rsi-meta.mjs) and the drawdown breaker each
    // step (src/rsi-breaker.mjs), both before the Monday report so it carries them. Computed and stored only.
    const rm = await runRsiMetaStep(env) as { status?: string };
    if (rm?.status === "written" || rm?.status === "failed") console.log("rsi_meta", JSON.stringify(rm));
    const rb = await runRsiBreakerStep(env) as { status?: string };
    if (rb?.status === "would_freeze" || rb?.status === "failed") console.log("rsi_breaker", JSON.stringify(rb));
    const rr = await runRsiReportStep(env) as { status?: string };
    if (rr?.status === "written" || rr?.status === "failed") console.log("rsi_report", JSON.stringify(rr));
  } catch (e) { console.error("rsi_step_failed", e instanceof Error ? e.message : String(e)); }
  // SMC_CONFIRM_MODE record/on (src/smc-confirm-step.mjs): finishes each recent decision's 5m confirmation.
  try {
    const sc = await smcConfirmStep(env) as { status?: string };
    if (sc?.status === "written" || sc?.status === "failed") console.log("smc_confirm", JSON.stringify(sc));
  } catch (e) { console.error("smc_confirm_failed", e instanceof Error ? e.message : String(e)); }
  // PR-RFC2a (src/amd-guard-step.mjs): the RFC1-comparable outcome of each AMD counterfactual block (record).
  try {
    const ao = await amdOutcomeStep(env) as { status?: string };
    if (ao?.status === "written" || ao?.status === "failed") console.log("amd_outcome", JSON.stringify(ao));
  } catch (e) { console.error("amd_outcome_failed", e instanceof Error ? e.message : String(e)); }
  // PR-H2 (src/harmonic-nav-step.mjs): the harmonic navigator's live and shadow arms, scored as the AMD counterfactuals.
  try {
    const hn = await harmonicNavOutcomeStep(env) as { status?: string };
    if (hn?.status === "written" || hn?.status === "failed") console.log("harmonic_nav_outcome", JSON.stringify(hn));
  } catch (e) { console.error("harmonic_nav_outcome_failed", e instanceof Error ? e.message : String(e)); }
  // PR-H5 (src/harmonic-1m-step.mjs): the 1m harmonic PRZ's live and shadow arms, scored as the navigator's.
  try {
    const h1 = await harmonic1mOutcomeStep(env) as { status?: string };
    if (h1?.status === "written" || h1?.status === "failed") console.log("harmonic_1m_outcome", JSON.stringify(h1));
  } catch (e) { console.error("harmonic_1m_outcome_failed", e instanceof Error ? e.message : String(e)); }
  // Range mode's breakout exit (owner 2026-11-18): back to the mode it came from once the 1H regime trends.
  try {
    const x = await rangeExitStep(env) as { status?: string };
    if (x?.status === "changed" || x?.status === "failed") console.log("range_exit", JSON.stringify(x));
  } catch (e) { console.error("range_exit_failed", e instanceof Error ? e.message : String(e)); }
  // Reversal probation's revert check (src/htf-cells.mjs): a cell whose last probation trades average under 0R stops.
  try {
    const p = await probationTick(env) as { status?: string };
    if (p?.status === "changed" || p?.status === "failed") console.log("probation", JSON.stringify(p));
  } catch (e) { console.error("probation_failed", e instanceof Error ? e.message : String(e)); }
  // B5 (src/pm-line-breaker.mjs): the Position Manager lines' breaker: a line whose last 15 closes average under 0R goes off.
  try {
    const b = await pmLineBreakerTick(env, { send: (t: string) => sendOmegaTelegram(env, t) }) as { status?: string };
    if (b?.status === "changed" || b?.status === "failed") console.log("pm_line_breaker", JSON.stringify(b));
    await rsiRecord(env, "pm_line_breaker", b);
  } catch (e) { console.error("pm_line_breaker_failed", e instanceof Error ? e.message : String(e)); }
  try {
    const relay = await relayProfileChanges(env) as { status?: string };
    if (relay?.status !== "disabled" && relay?.status !== "waiting" && relay?.status !== "idle") console.log("risk_profile_relay", JSON.stringify(relay));
  } catch (e) { console.error("risk_profile_relay_failed", e instanceof Error ? e.message : String(e)); }
  // The trading-mode selector (phase 4, src/mode-selector.mjs): once a UTC day; then its mode.v1 record.
  try {
    const mode = await modeSelectorTick(env) as { status?: string };
    if (mode?.status === "changed" || mode?.status === "failed") console.log("mode_selector", JSON.stringify(mode));
  } catch (e) { console.error("mode_selector_failed", e instanceof Error ? e.message : String(e)); }
  try {
    const relay = await relayModeChanges(env) as { status?: string };
    if (relay?.status === "sent" || relay?.status === "failed") console.log("mode_relay", JSON.stringify(relay));
  } catch (e) { console.error("mode_relay_failed", e instanceof Error ? e.message : String(e)); }
  // The Positioning & Liquidity analyst (docs/RFC_POSITIONING_LIQUIDITY.md): lens B's facts and baseline, both lenses'
  // readings and scores, and the automatic floor (an event and one line to the owner's private chat). Before the
  // Position Manager, so it reads this run's liquidity.
  try {
    const lens = await runLensStep(env, { notify: (text: string) => sendOmegaTelegram(env, text) }) as { liquidity?: { status?: string }; floor?: { status?: string } };
    if (lens.floor?.status === "floored" || lens.floor?.status === "failed" || lens.liquidity?.status === "failed") console.log("lens_step", JSON.stringify(lens));
    await rsiRecord(env, "lens_floor", lens);
  } catch (e) { console.error("lens_step_failed", e instanceof Error ? e.message : String(e)); }
  // The 5-minute Position Manager (owner 2026-11-17, src/position-manager.mjs): each open Omega position once a 5m
  // bar; risk-reducing only; POSITION_MANAGER_MODE "off" stops it. Then its daily report after 21:00 UTC.
  try {
    const pm = await runPositionManager(env, { send: (text: string) => sendTelegram(env, text) });
    if (pm.status === "ran" || pm.status === "failed") console.log("position_manager", JSON.stringify(pm));
    // Limit entries (docs/RFC_OMEGA_LIMIT_ENTRY.md stage 3, src/limit-council.mjs): the entry council's answers and each
    // resting Omega limit at the 15m close, in the same run and under the same daily cap; off while entry_order is market.
    const lc = await runLimitCouncil(env) as { status?: string };
    if (lc.status === "ran" || lc.status === "failed") console.log("limit_council", JSON.stringify(lc));
    const pr = await runPositionReport(env, { send: (text: string) => sendTelegram(env, text) });
    if (pr.status === "reported" || pr.status === "failed") console.log("position_report", JSON.stringify(pr));
  } catch (e) { console.error("position_manager_failed", e instanceof Error ? e.message : String(e)); }
  try {
    // While the Decision Engine is on, only its decisions are new signals (src/decision-engine.mjs).
    const engineOn = decisionEngineEnabled(env);
    const ledger = await runSignalLedger(env, { readStrategy: engineOn ? null : readStrategy, h1Decisions: !engineOn });
    if (ledger.status === "ok" && (Number((ledger.added as Record<string, number>).h1_decision) || Number((ledger.added as Record<string, number>).strategy) || Number(ledger.changed))) console.log("signal_ledger", JSON.stringify(ledger));
    // The v4 Omega replay (src/ledger-omega4.mjs) and its hourly parity check against the live account.
    const v4 = (ledger as { omega4?: { replay?: { status?: string; written?: number }; parity?: { status?: string } | null } }).omega4;
    // Every run: its wall time and work (decisions seen, minutes replayed, planIntents and positionAction calls).
    if (v4 && v4.replay?.status !== "off") console.log("ledger_omega4", JSON.stringify(v4));
    // Backlog 11.2 (owner decision 2026-11-08): each new ledger event to the owner's Telegram, once.
    const alerts = await sendLedgerAlerts(env, { send: (text: string) => sendTelegram(env, text) });
    if (alerts.status !== "disabled" && (Number(alerts.sent) || Number(alerts.seeded) || Number(alerts.failed))) console.log("ledger_alerts", JSON.stringify(alerts));
    // The plan and the Omega policy per trading mode, in R, to Aether when it changed (owner 2026-11-12).
    const execution = await pushExecutionReport(env, await readExecutionReport(env));
    if (execution.status !== "disabled" && execution.status !== "unchanged") console.log("execution_report", JSON.stringify(execution));
  } catch (e) { console.error("signal_ledger_failed", e instanceof Error ? e.message : String(e)); }
  // The duplicate deal rows of before 2026-11-13 are removed in batches, then a unique index holds one row
  // per deal ticket (owner 2026-11-13: "setuju, bersihkan duplikat deal lewat PR").
  const deals = await dedupeDeals(env);
  if (deals.status !== "clean") console.log("ea_deals_dedupe", JSON.stringify(deals));
  // CA1 (src/close-reconcile.mjs): the one-time 30-day pass over the close intents whose ack was lost, behind its KV
  // marker; the Omega sync reconciles new ones live.
  const closeAcks = await closeReconcileBackfill(env) as { status?: string };
  if (closeAcks.status !== "done") console.log("close_reconcile_backfill", JSON.stringify(closeAcks));
  // The plan learner (owner 2026-11-13, docs/RFC_PLAN_LEARNING.md): the engine's plans replayed with other
  // entries and stops on the bars that followed. Shadow only; it reads decisions and never writes one.
  const plans = await runPlanLearning(env);
  if (plans.status !== "unchanged" && plans.status !== "disabled") console.log("plan_learning", JSON.stringify(plans));
  await rsiRecord(env, "plan_learning", plans);
  // Z5 (src/zone-readings.mjs): the zone readings behind their cursor (at most 200 decisions a run) and the counterfactual
  // tables (zone_blocked_setups, zone_rule_arms; never plan_setups), after the plan learner. ZONE_READINGS "off": nothing.
  try {
    const zr = await runZoneReadingsStep(env) as { status?: string; readings?: { status?: string; written?: number }; counterfactuals?: { status?: string; added?: number; resolved?: number } };
    if (zr.readings?.status === "failed" || zr.counterfactuals?.status === "failed" || Number(zr.readings?.written) || Number(zr.counterfactuals?.added) || Number(zr.counterfactuals?.resolved)) console.log("zone_readings", JSON.stringify(zr));
  } catch (e) { console.error("zone_readings_failed", e instanceof Error ? e.message : String(e)); }
  // The strategy agents' breaker (src/strategy-agents.mjs): the owner hears once when a live agent's
  // measured record turns negative (it is suspended, still recorded and measured) and when it is live again.
  if (plans.status === "ok") {
    const breaker = await syncAgentBreaker(env, ((await readPlanLearning(env)) as Record<string, any> | null)?.agents ?? [], { send: (text: string) => sendTelegram(env, text) });
    if (breaker.status !== "unchanged" || breaker.roster) console.log("strategy_agents_breaker", JSON.stringify(breaker));
    await rsiRecord(env, "agent_breaker", breaker);
    // AG1 (src/agent-policy.mjs): the pool's statuses, computed and stored beside today's ("record"), decisive in "on".
    const policy = await agentPolicyStep(env, { send: (text: string) => sendTelegram(env, text) });
    if (policy.status !== "unchanged" && policy.status !== "off") console.log("agent_policy", JSON.stringify(policy));
    await rsiRecord(env, "agent_policy", policy);
  }
  // Z5's zone breaker, beside it, hourly: decision-side holds of Z2/Z2b's rules in KV (one 'XAUUSD ZONES' line per change)
  // and the daily alarm lines. It never writes an owner switch, omega_settings or any Omega/PM state.
  try {
    const zb = await runZoneBreaker(env, { send: (text: string) => sendTelegram(env, text) }) as { status?: string };
    if (zb.status === "changed" || zb.status === "failed" || Number((zb as { alarmed?: number }).alarmed)) console.log("zone_breaker", JSON.stringify(zb));
  } catch (e) { console.error("zone_breaker_failed", e instanceof Error ? e.message : String(e)); }
  // The strategy recommendation cards (RFC §3): read-only, deterministic, at most every 15 minutes into KV.
  const reco = await computeRecommendations(env);
  if (reco.status === "failed") console.error("strategy_recommendations_failed", JSON.stringify(reco));
  // The strategy council's verdicts and, when the owner's toggle and the code ceiling allow, its arm/disarm (once a UTC day).
  try {
    const council = await runStrategyCouncil(env, { send: (text: string) => sendTelegram(env, text), cards: (((await readRecommendations(env)) as Record<string, any> | null)?.cards ?? []), allowed: await liveAgentIds(env), blocked: await armBlocked(env) });
    if (council.status === "computed" || council.status === "failed") console.log("strategy_council", JSON.stringify(council));
  } catch (e) { console.error("strategy_council_failed", e instanceof Error ? e.message : String(e)); }
  // The grid's automatic entry/stop per strategy x regime (src/grid-adapt.mjs, owner 2026-11-17): once a UTC day.
  const grid = await runGridAdapt(env, { send: (text: string) => sendTelegram(env, text) });
  if (grid.status === "computed" || grid.status === "failed") console.log("grid_adapt", JSON.stringify(grid));
  // SV1b (src/agent-veto.mjs, owner 2026-11-24: "auto-revert"): the strategy agents' softened veto rule back to classic for
  // 7 days once its latest 15 closed softened trades average below 0R; once a UTC day, beside the grid's check.
  const veto = await runAgentVetoRevert(env, { send: (text: string) => sendTelegram(env, text) });
  if (veto.status === "reverted" || veto.status === "failed") console.log("agent_veto", JSON.stringify(veto));
  // RM1b (src/room-waive.mjs, owner 2026-11-25: "Turn variant (d) on now"): the room breakout waiver off for 7 days once its
  // latest 15 closed waived trades average below 0R; once a UTC day, beside SV1b's check (the same rule, no cron of its own).
  const roomWaive = await runRoomWaiveRevert(env, { send: (text: string) => sendTelegram(env, text) });
  if (roomWaive.status === "reverted" || roomWaive.status === "failed") console.log("room_waive", JSON.stringify(roomWaive));
  // FP1 (src/fresh-pattern.mjs): the fresh 15m pattern exception's named auto-revert (FRESH_PATTERN_MODE to "record"
  // once, if its first 30 closed trades average below +0.10R at the broker; one Omega event, one Telegram line).
  const freshRevert = await freshPatternRevert(env, { send: (text: string) => sendTelegram(env, text) });
  if (freshRevert.status === "reverted" || freshRevert.status === "kept" || freshRevert.status === "failed") console.log("fresh_pattern_revert", JSON.stringify(freshRevert));
  // ET1 (src/event-trigger.mjs, EVENT_TRIGGER_MODE "record"): a verified 5m confirmation on a side the latest 15m WAIT
  // was waiting for, recorded once per decision and side with its counterfactual R (no model call, no order).
  const eventTrigger = await runEventTrigger(env) as { status?: string; recorded?: number };
  if (eventTrigger.status === "failed" || (eventTrigger.recorded ?? 0) > 0) console.log("event_trigger_step", JSON.stringify(eventTrigger));
  // CDG (src/cd-gate.mjs, owner 2026-11-25: "Learned gate, hold otherwise (Recommended)"): the learned confidence-drop
  // gate once a UTC day (KV, its history, one Omega event and one Telegram line per pass/fail change), then its named
  // auto-revert (cd_gate back to "off" once, if its first 15 outcomes average worse than the earlier rule). No cron of its own.
  try {
    const cdg = await runCdGate(env, { send: (text: string) => sendTelegram(env, text), write: (body: Record<string, unknown>, actor: string) => writeSettings(env, { body, actor }) });
    if (cdg.gate.status === "changed" || cdg.gate.status === "failed" || cdg.revert.status === "reverted" || cdg.revert.status === "kept" || cdg.revert.status === "failed") console.log("cd_gate", JSON.stringify({ gate: cdg.gate.status, revert: cdg.revert }));
  } catch (e) { console.error("cd_gate_failed", e instanceof Error ? e.message : String(e)); }
  // E1 (src/limit-first.mjs): limit-first's named auto-revert (limit_first back to "off" once, if its first 30 closed
  // trades average worse than the plan replay at the plan's own entry). No cron of its own.
  try {
    const lfr = await limitFirstRevert(env, { send: (text: string) => sendTelegram(env, text), write: (body: Record<string, unknown>, actor: string) => writeSettings(env, { body, actor }) }) as { status?: string };
    if (lfr.status === "reverted" || lfr.status === "kept" || lfr.status === "failed") console.log("limit_first_revert", JSON.stringify(lfr));
    // A pullback signal whose limit cannot rest gets no entry at all: one Telegram line an hour says how many and why.
    const lfd = await limitFirstRefusalDigest(env, { send: (text: string) => sendTelegram(env, text) }) as { status?: string };
    if (lfd.status === "sent" || lfd.status === "failed") console.log("limit_first_refusals", JSON.stringify(lfd));
  } catch (e) { console.error("limit_first_revert_failed", e instanceof Error ? e.message : String(e)); }
  // PR-G2.2: an owner-set council knob goes back by itself after 5 losing trades while the net since the write is below
  // 0R (pre-registered); checked in the first five minutes of each hour.
  if (new Date().getUTCMinutes() < 5) {
    const ownerKnobs = await runOwnerKnobRevert(env, { send: (text: string) => sendTelegram(env, text) });
    if (ownerKnobs.status === "reverted" || ownerKnobs.status === "failed") console.log("council_knobs_owner", JSON.stringify(ownerKnobs));
  }
  // Council proposals, phase 2 (docs/RFC_COUNCIL_PROPOSALS.md, owner 2026-11-17: "Live otomatis + rollback otomatis"):
  // an accepted knob change is tested in shadow, goes live when it proves better, and rolls back by itself. Daily.
  const knobs = await runKnobProposals(env, { send: (text: string) => sendTelegram(env, text) });
  if (knobs.status === "failed" || (knobs.status === "ok" && knobs.actions?.length)) console.log("council_knobs", JSON.stringify(knobs));
  await rsiRecord(env, "council_knobs", knobs);
  // The custom model's dataset (owner 2026-11-13, docs/RFC_CUSTOM_MODEL.md): features and labels per decision.
  const dataset = await runModelDataset(env);
  if (dataset.status === "failed" || Number(dataset.added) || Number(dataset.labeled) || Number(dataset.wide) || Number(dataset.unavailable)) console.log("model_dataset", JSON.stringify(dataset));
  // The baseline model learns by itself every hour from the labeled rows (src/model-baseline.mjs, shadow
  // only), and its report goes to Aether as knowledge (owner 2026-11-13: "strengthen autonomous learning").
  const baseline = await runModelBaseline(env, { loadRows: () => loadLabeledRows(env, { limit: 2000 }), loadLiveNotes: async () => ((await readLearnedLive(env)) as { items?: unknown[] } | null)?.items ?? [], loadGbm: () => readGbm(env) });
  if (baseline.status !== "fresh" && baseline.status !== "disabled") {
    const { report, ...summary } = baseline as Record<string, unknown>;
    const pushed = report ? await pushModelReport(env, report).catch((e) => ({ status: "failed", error: String(e) })) : null;
    console.log("model_baseline", JSON.stringify({ ...summary, gate_message: undefined, aether: pushed?.status ?? null }));
    // The gate connects or disconnects the model by itself; the owner hears of each change.
    if (summary.gate_message) await sendTelegram(env, String(summary.gate_message)).catch((e) => console.error("model_gate_telegram_failed", e instanceof Error ? e.message : String(e)));
  }
}

// CMC USDT shadow log: counts, status codes and error statistics only (no key, no value).
function logCmcUsdt(r: Record<string, unknown>): void {
  if (r.status !== "not_due" && r.status !== "off" && r.status !== "no_key") console.log("cmc_usdt_shadow", JSON.stringify(r));
}
// TV-exit #13 US10Y samples log: status codes, counts and dates only (no key, no value).
function logUs10y(r: Record<string, unknown>): void {
  if (r.status !== "not_due" && r.status !== "already_pulled" && r.status !== "no_key") console.log("us10y_daily", JSON.stringify(r));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: { ...DASHBOARD_CORS, "access-control-allow-methods": "GET,OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
    }
    // FS1: the owner's feature-switch overrides, resolved once for this request on a copy of env (src/feature-switch-store.mjs).
    env = await withFeatureSwitches(env);
    if (request.method === "GET" && url.pathname === "/dashboard") {
      // The old debate/raw-output page is retired: Nexus (threads + live room) is the only dashboard.
      return Response.redirect(String(env.NEXUS_DASHBOARD_URL || "https://nexus.cryptophys.work/"), 302);
    }
    // Z5: GET /api/zones is read-only; any other method is refused.
    if (url.pathname === "/api/zones" && request.method !== "GET") return dashboardJson({ status: "method_not_allowed" }, 405);
    // The Gating page's read is read-only too: its changes go through the owner's existing routes on the Omega Worker.
    if (url.pathname === "/api/gating" && request.method !== "GET") return dashboardJson({ status: "method_not_allowed" }, 405);
    const dashboardResponse = await handleDashboardApi(request, env, url).catch(() => dashboardJson({ status: "error", error: "dashboard_api_failed" }, 500));
    if (dashboardResponse) return dashboardResponse;
    if (request.method === "GET" && url.pathname === "/ready") {
      try {
        await env.DB.prepare("SELECT status FROM analysis_runs LIMIT 1").first<{ status: string }>();
      } catch {
        return json({ status: "not_ready", d1_analysis_runs: false, reason: "Required analysis_runs D1 migration is not available." }, 503);
      }
      try {
        await ensureSchema(env.DB);
        const counts = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM engine_parity_registry GROUP BY status").all<{ status: string; n: number }>();
        return json({
          status: env.XAUUSD_EVENTS ? "ready" : "not_ready",
          schema_version: "cryptophys.evidence-fusion.v1",
          local_calculation_contract: "cryptophys.local-calculation.v1",
          d1_analysis_runs: true,
          event_queue: Boolean(env.XAUUSD_EVENTS),
          // Parity removal S2: trust is the frozen identity table (src/trusted-identities.mjs); the registry is
          // kept read-only (no comparison writes it) until S6.
          provenance_mode: "frozen_identity_registry",
          trusted_identities: TRUSTED_IDENTITIES.length,
          parity_registry: PARITY_REGISTRY_VERSION,
          parity_policy: policyFromEnv(env as unknown as Record<string, unknown>),
          registry_status_counts: Object.fromEntries((counts.results || []).map(row => [row.status, Number(row.n)]))
        });
      } catch {
        return json({ status: "not_ready", d1_analysis_runs: true, reason: "Engine parity registry is not available." }, 503);
      }
    }
    if (request.method === "GET" && url.pathname === "/provenance/registry") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      await ensureSchema(env.DB);
      return json({ registry: PARITY_REGISTRY_VERSION, policy: policyFromEnv(env as unknown as Record<string, unknown>), entries: await listRegistry(env.DB) });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        status: "ok",
        service: "xauusd-ai-trading-assistant",
        // Version provenance (owner 2026-11-15, P5): injected by the deploy workflow, never read from git here.
        commit: String(env.DEPLOY_COMMIT ?? "").slice(0, 12) || null,
        deployed_at: env.DEPLOYED_AT ?? null,
        knowledge_base: { version: 4, source: "bundled, generated from pinescript/ssot", content_sha256: KNOWLEDGE_SHA },
        bindings: {
          d1: Boolean(env.DB),
          signal_cache: Boolean(env.SIGNAL_CACHE),
          webhook_buffer: Boolean(env.WEBHOOK_BUFFER),
          knowledge_base: Boolean(env.KNOWLEDGE_BASE),
          workers_ai: Boolean(env.AI),
          event_queue: Boolean(env.XAUUSD_EVENTS),
          news_ingestion_rpc: Boolean(env.NEWS_INGESTION)
        },
        secrets_configured: {
          webhook_secret: Boolean(env.WEBHOOK_SECRET),
          confluence_handoff_secret: Boolean(env.CONFLUENCE_HANDOFF_SECRET),
          telegram_bot_token: Boolean(env.TELEGRAM_BOT_TOKEN),
          telegram_chat_id: Boolean(env.TELEGRAM_CHAT_ID),
          ingest_secret: Boolean(env.INGEST_SECRET)
        },
        ingest_configured: {
          ingest_url: asText(env.INGEST_URL),
          ingest_secret: Boolean(env.INGEST_SECRET)
        }
      });
    }
    if (request.method === "POST" && url.pathname === "/api/ea/heartbeat") {
      // The EA's state for monitoring (src/ea-signal.mjs); behind Cloudflare Access like every /api/* path.
      let body: unknown;
      try {
        const limited = await readBodyLimited(request, 16384);
        if (limited.tooLarge) return json({ error: "Payload exceeds 16 KiB limit" }, 413);
        body = JSON.parse(limited.text);
      } catch { return json({ error: "Request body must be valid JSON" }, 400); }
      const r = await storeHeartbeat(env, body);
      return json(r, r.ok ? 200 : 400);
    }
    if (request.method === "POST" && url.pathname === "/api/ea/deal") {
      // A position the EA closed (src/ea-execution.mjs, D1 ea_deals, stored once per deal); behind Access.
      let body: unknown;
      try {
        const limited = await readBodyLimited(request, 4096);
        if (limited.tooLarge) return json({ error: "Payload exceeds 4 KiB limit" }, 413);
        body = JSON.parse(limited.text);
      } catch { return json({ error: "Request body must be valid JSON" }, 400); }
      try {
        const r = await storeDeal(env, body);
        return json(r, r.ok ? 200 : 400);
      } catch (error) {
        console.error("ea_deal_store_failed", error instanceof Error ? error.message : String(error));
        return json({ ok: false, error: "store_failed" }, 500);
      }
    }
    if (request.method === "POST" && url.pathname === "/webhook") {
      // S3: retired (410 before the body or the secret is read; nothing written). WEBHOOK_INGEST "on" restores it.
      if (webhookIngestMode(env) !== "on") return retiredWebhookResponse();
      return handleWebhook(request, env);
    }
    if (request.method === "POST" && url.pathname === "/evidence/local-calculation") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const declaredLength = Number.parseInt(request.headers.get("content-length") || "0", 10);
      if (Number.isFinite(declaredLength) && declaredLength > 65536) return json({ error: "Payload exceeds 64 KiB limit" }, 413);
      let bodyText: string;
      try {
        const limitedBody = await readBodyLimited(request, 65536);
        if (limitedBody.tooLarge) return json({ error: "Payload exceeds 64 KiB limit" }, 413);
        bodyText = limitedBody.text;
      } catch { return json({ error: "Request body could not be read" }, 400); }
      let payload: unknown;
      try { payload = JSON.parse(bodyText); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
      const result = await ingestLocalCalculation(env, payload);
      return json(result.body, result.status);
    }
    if (request.method === "POST" && url.pathname === "/evidence/m5-context") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      let bodyText: string;
      try {
        const limitedBody = await readBodyLimited(request, 65536);
        if (limitedBody.tooLarge) return json({ error: "Payload exceeds 64 KiB limit" }, 413);
        bodyText = limitedBody.text;
      } catch { return json({ error: "Request body could not be read" }, 400); }
      let payload: unknown;
      try { payload = JSON.parse(bodyText); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
      const result = await ingestM5Context(env, payload);
      return json(result.body, result.status);
    }
    if (request.method === "POST" && url.pathname === "/preview/hud-snapshot") {
      // Preview-only HTTP twin of the RPC LocalComputationIngress.submitHud, for the
      // preview-e2e proof of the HUD agents. Production never sets PREVIEW_FIXTURES_ENABLED.
      if (String(env.PREVIEW_FIXTURES_ENABLED || "false") !== "true") return json({ error: "Not found" }, 404);
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const limitedBody = await readBodyLimited(request, 65536);
      if (limitedBody.tooLarge) return json({ error: "Payload exceeds 64 KiB limit" }, 413);
      let payload: unknown;
      try { payload = JSON.parse(limitedBody.text); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
      const result = await storeHudSnapshot(env, payload);
      return json(result.body, result.status);
    }
    if (request.method === "POST" && url.pathname === "/preview/news-analysis-fixture") {
      // Exists only where PREVIEW_FIXTURES_ENABLED is "true" (wrangler.preview.jsonc). Production never sets it.
      if (String(env.PREVIEW_FIXTURES_ENABLED || "false") !== "true") return json({ error: "Not found" }, 404);
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const now = new Date().toISOString();
      const analysisKey = "preview-fixture-" + crypto.randomUUID();
      const evidence = { articles: [
        { title: "Fed signals patience on rate cuts as inflation cools", published_at: now, source: "preview-fixture" },
        { title: "Dollar index slips; gold steadies near session highs", published_at: now, source: "preview-fixture" }
      ] };
      const recommendation = { stance: "WAIT_FOR_TECHNICAL_CONFIRMATION", confidence: 0.4, summary: "Preview fixture: mixed macro signals, no clear driver." };
      await env.DB.prepare(
        "INSERT INTO news_analyses (analysis_key, fetched_at, analyzed_at, article_count, evidence_json, analyst_output, counselor_output, reasoner_output, recommendation_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(analysisKey, now, now, 2, JSON.stringify(evidence), "preview fixture", "preview fixture", "Preview fixture reasoner: wait for technical confirmation.", JSON.stringify(recommendation)).run();
      return json({ status: "ok", analysis_key: analysisKey }, 202);
    }
    if (request.method === "POST" && url.pathname === "/preview/reasoner-probe") {
      // Preview only (PREVIEW_FIXTURES_ENABLED): one call on AI_MODEL_REASONER, so preview-e2e proves the
      // Reasoner model (model migration 2026-11-07) before production; since RM1 the news Reasoner's model only.
      if (String(env.PREVIEW_FIXTURES_ENABLED || "false") !== "true") return json({ error: "Not found" }, 404);
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const t0 = Date.now();
      try {
        const { result, variant } = await runModel(env.AI as unknown as { run: (model: string, input: unknown) => Promise<unknown> }, env.AI_MODEL_REASONER, {
          messages: chatMessages([
            "You are the Reasoner of an XAUUSD advisory test. Use only the data below.",
            "The 1H War Room concluded WAIT with a NEUTRAL bias and no confirmed signal.",
            "Return ONLY a JSON object with keys: decision (BUY, SELL, WAIT, or NO_TRADE), confidence (number 0-1 or null), entry_price, stop_loss, take_profit, risk_reward, position_size_pct, reasoning.",
            "Set prices to null without exact price evidence. Never imply automatic execution."
          ]),
          maxTokens: MAX_TOKENS.reasoner,
          effort: "medium",
          // Metered like every other call (the preview D1's ai_usage_daily), so the preview's spend is complete.
          meter: env.DB ? { db: env.DB, source: "preview_reasoner_probe" } : null
        });
        const text = extractText(result);
        return json({ status: "ok", model: env.AI_MODEL_REASONER, request_form: variant, latency_ms: Date.now() - t0, decision: parseDecision(text), text: text.slice(0, 600) });
      } catch (error) {
        return json({ status: "error", model: env.AI_MODEL_REASONER, latency_ms: Date.now() - t0, error: error instanceof Error ? error.message.slice(0, 300) : String(error) }, 502);
      }
    }
    if (url.pathname === "/news/analyze" && request.method === "POST") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      try {
        return json(await runNewsAnalysis(env));
      } catch (error) {
        return json({ status: "error", error: error instanceof Error ? error.message : "Unknown news analysis error" }, 502);
      }
    }
    if (url.pathname === "/news/latest" && request.method === "GET") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const latest = await env.SIGNAL_CACHE.get("latest:news:fundamental");
      if (latest) return new Response(latest, { headers: JSON_HEADERS });
      const row = await env.DB.prepare("SELECT analysis_key, fetched_at, analyzed_at, article_count, recommendation_json FROM news_analyses ORDER BY analyzed_at DESC LIMIT 1").first<JsonObject>();
      if (!row) return json({ status: "not_found", message: "No fundamental news analysis has completed yet." }, 404);
      return json({ status: "ok", analysis_type: "fundamental_news", ...row, recommendation: JSON.parse(asText(row.recommendation_json) || "{}") });
    }
    return json({ error: "Not found", endpoints: ["GET /health", "GET /ready", "GET /dashboard", "POST /webhook", "POST /evidence/local-calculation", "POST /news/analyze", "GET /news/latest", "GET /api/status", "GET /api/news", "GET /api/news/:key", "GET /api/decisions", "GET /api/decision/:key"] }, 404);
  },
  async queue(batch: MessageBatch<QueueTask>, env: Env): Promise<void> {
    // FS1: the owner's feature-switch overrides, resolved once for this batch on a copy of env.
    return consumeQueue(batch, await withFeatureSwitches(env));
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Closed-market idle (src/market-idle.mjs, 2026-11-14): from two hours after the Friday close to the
    // Sunday reopen nothing the ledger step or the sweep reads can change.
    const idle = marketIdleAt(env, event.scheduledTime || Date.now());
    if (event.cron === LEDGER_CRON && idle) return;
    // FS1: the owner's feature-switch overrides, resolved once for this cron run on a copy of env (an idle ledger step
    // above reads nothing at all, as before).
    env = await withFeatureSwitches(env);
    // DPG-3 (src/war-room.mjs MISSED_ROOM_CRON): the missed-room sweep 5 minutes after each 15m close, ahead of the +10
    // sweep (which stays as the backstop). It runs a room the queue never started and then decides its bar; a room
    // already started is left to its queue task and its decision (a decision now could pre-empt a slow room's).
    if (event.cron === MISSED_ROOM_CRON) {
      if (idle) return;
      ctx.waitUntil(runMissedWarRoom(env).then(async (r) => {
        if (r.status === "ran" || r.status === "failed") console.log("war_room_missed", JSON.stringify({ sweep: "early", ...r }));
        if (earlySweepDecides(r)) await decideBar(env, null);
      }).catch(e => console.error("war_room_missed_failed", e instanceof Error ? e.message : String(e))));
      return;
    }
    if (event.cron === LEDGER_CRON) {
      ctx.waitUntil(runLedgerStep(env));
      // PR-AL2c (xauusd#903): run Algo Labs paper backstop in parallel so slow ledger steps never delay 5m alerts.
      ctx.waitUntil(runAlgoLabsPaperCron(env, { send: (t: string) => sendTelegram(env, t) }).then((al) => {
        const res = al as { status?: string; has_active_trade?: boolean };
        if (typeof res?.has_active_trade === "boolean") algoPaperHasActiveTrade = res.has_active_trade;
        if (res?.status === "written" || res?.status === "failed") console.log("algo_labs_paper", JSON.stringify(res));
      }).catch((e) => console.error("algo_labs_paper_failed", e instanceof Error ? e.message : String(e))));
      // Athena (Nexus Local, RFC #1064; src/athena-record.mjs): the four-trend reading and its paper positions, record only.
      // ATHENA_MODE "off" returns at once; nothing in a decision, guardrail, council, Omega or EA path reads the record.
      ctx.waitUntil(runAthenaRecord(env, { now: event.scheduledTime || Date.now() }).then((r) => {
        const res = r as { status?: string };
        if (res?.status && res.status !== "off") console.log("athena_record", JSON.stringify(res));
      }).catch((e) => console.error("athena_record_failed", e instanceof Error ? e.message : String(e))));
      // Per-model confidence calibration (src/confidence-calibration.mjs): refitted once an hour (the first run after
      // the hour), cached in KV for the decision; off reads and writes nothing.
      if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 5) {
        ctx.waitUntil(refreshCalibration(env, { now: event.scheduledTime || Date.now() }).then(async r => {
          if (r?.status !== "off") console.log("confidence_calibration", JSON.stringify(r));
          await rsiRecord(env, "confidence_calibration", r);
        }).catch(e => console.error("confidence_calibration_failed", e instanceof Error ? e.message : String(e))));
      }
      return;
    }
    if (event.cron === PARITY_SWEEP_CRON && idle) {
      // Kept: the macro rooms (a High-impact event can still be due) and, on the first sweep of each hour,
      // the heartbeat: the economic calendar (the next week's events) and the health alerts.
      ctx.waitUntil(runPendingMacroRooms(env).then(m => {
        if (m.status !== "disabled" && m.status !== "idle") console.log("macro_room", JSON.stringify(m));
      }).catch(e => console.error("macro_room_failed", e instanceof Error ? e.message : String(e))));
      // The change audit (src/change-notify.mjs) on every closed-market sweep: the ledger step sleeps while the market is
      // closed, and a change held by its minute should not wait for the hourly heartbeat.
      ctx.waitUntil(runAuditNotify(env).then(() => undefined, (e) => console.error("audit_notify_failed", e instanceof Error ? e.message : String(e))));
      if (idleHeartbeatDue(event.scheduledTime)) {
        ctx.waitUntil((async () => {
          try {
            const calendar = await refreshCalendar(env);
            if (calendar.status !== "fresh" && calendar.status !== "backoff") console.log("econ_calendar", JSON.stringify(calendar));
          } catch (e) { console.error("econ_calendar_failed", e instanceof Error ? e.message : String(e)); }
          // Lens A (docs/RFC_POSITIONING_LIQUIDITY.md §3.1): a report published after the idle starts is still read; the
          // one-time backfill waits for a trading sweep, so the idle sweep stays light.
          try {
            const cot = await runCotStep(env, { allowBackfill: false });
            if (cot.status !== "fresh" && cot.status !== "not_due" && cot.status !== "backfill_pending") console.log("cot_reports", JSON.stringify(cot));
          } catch (e) { console.error("cot_reports_failed", e instanceof Error ? e.message : String(e)); }
          // CMC USDT shadow (src/cmc-usdt-shadow.mjs): crypto trades on the weekend too, so the hourly sample runs here.
          try { logCmcUsdt(await runCmcUsdtStep(env, { now: event.scheduledTime || Date.now() })); } catch (e) { console.error("cmc_usdt_shadow_failed", e instanceof Error ? e.message : String(e)); }
          // TV-exit #13 (src/us10y-daily.mjs): the 10-year yield's FRED and Treasury prints, only while one is due.
          try { logUs10y(await runUs10yStep(env, { now: event.scheduledTime || Date.now() })); } catch (e) { console.error("us10y_daily_failed", e instanceof Error ? e.message : String(e)); }
          // The Knowledge Council's facts (src/doctrine-facts.mjs), hourly while the market is closed too: on 2026-11-21 the
          // council of 03:52 UTC read an old build's facts (91 → 21) and amended the doctrine; the next council needs this
          // build's facts, fresh (under 3 hours), before the Sunday reopen.
          try {
            const facts = await pushDoctrineFacts(env);
            if (facts.status !== "ok" && facts.status !== "disabled") console.log("doctrine_facts", JSON.stringify(facts));
          } catch (e) { console.error("doctrine_facts_failed", e instanceof Error ? e.message : String(e)); }
          // Audit #327: poll platform council proposal updates (read-only RPC) on weekend hourly heartbeats too so
          // Saturday/Sunday status changes reach Nexus without waiting up to 48 hours for Sunday reopen.
          try {
            const polled = await pollCouncilDecisions(env, { now: event.scheduledTime || Date.now() });
            if (polled.status !== "off" && (polled.status !== "ok" || polled.stored)) console.log("council_decisions_poll", JSON.stringify(polled));
          } catch (e) { console.error("council_decisions_poll_failed", e instanceof Error ? e.message : String(e)); }
          await runHealthStep(env);
          console.log("sweep_idle", JSON.stringify({ at: new Date(event.scheduledTime || Date.now()).toISOString(), heartbeat: true }));
        })());
      }
      return;
    }
    if (event.cron === PARITY_SWEEP_CRON) {
      // Idempotent re-reconciliation of the most recently closed H1 candles. The
      // per-event reconcile tasks run within seconds of evidence arrival and can
      // all miss a candle when KV has not yet settled (cached misses); without a
      // later sweep those parity comparisons would be lost permanently.
      // Timeframe War Rooms (owner decision 2026-11-06): the D1, 4H and 1H rooms of the bars that
      // just closed, one after another, beside the sweep (a room takes up to about 5.5 minutes).
      // Behind TF_THREADS_ENABLED; idempotent per bar.
      // The H1 decision follows its room (owner decision 2026-11-07): the Reasoner runs as soon as
      // the 1H room concludes, and the sweep finalizes any bar still waiting 45 minutes after its close.
      const onRoom = async ({ chart, key, result }: { chart: string; key: string; result: Record<string, unknown> }) => {
        // ADR-0015: a room that just concluded goes to the open pages.
        if (result?.status === "complete") await publishMarket(env, { threads: true, decision: true });
        if (chart !== "H1" || (result?.status !== "complete" && result?.status !== "already_complete")) return;
        const finalized = await finalizeH1Decision(env, key);
        if (finalized.status !== "not_pending") console.log("h1_consensus_decision", JSON.stringify({ candle_key: key, ...finalized }));
      };
      ctx.waitUntil(runPendingTimeframeThreads(env, { onRoom }).then(tf => {
        if (tf.status !== "disabled") console.log("tf_threads", JSON.stringify(tf));
      }).catch(e => console.error("tf_threads_failed", e instanceof Error ? e.message : String(e))));
      // Decision Engine fallback: a 15m bar whose room did not trigger the engine is decided by the sweep,
      // after the room itself meets from the cached 5m series when it never started (runMissedWarRoom).
      ctx.waitUntil(runMissedWarRoom(env).then(r => {
        if (r.status === "ran" || r.status === "failed") console.log("war_room_missed", JSON.stringify(r));
      }).catch(e => console.error("war_room_missed_failed", e instanceof Error ? e.message : String(e))).then(() => decideBar(env, null)));
      ctx.waitUntil(finalizePendingH1Decisions(env).then(r => {
        if (Number(r.pending)) console.log("h1_consensus_pending", JSON.stringify(r));
      }).catch(e => console.error("h1_consensus_pending_failed", e instanceof Error ? e.message : String(e))));
      // Macro War Room (owner decisions 2026-11-08, hourly 2026-11-11): 20 minutes after a 1-hour close and 30 minutes
      // after a High-impact USD event; at most one session per sweep, in its own waitUntil.
      ctx.waitUntil(runPendingMacroRooms(env).then(m => {
        if (m.status !== "disabled" && m.status !== "idle") console.log("macro_room", JSON.stringify(m));
      }).catch(e => console.error("macro_room_failed", e instanceof Error ? e.message : String(e))));
      // Call for Councils P1 (docs/RFC_CALL_FOR_COUNCILS.md §1.2): the deterministic suggestion flags, once an hour
      // (the first sweep after the hour), behind CFC_MODE. Suggestions only: no model call, no session, nothing a
      // decision, a room or Omega reads. Skipped while the market is closed (the idle branch above returns first).
      if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) {
        ctx.waitUntil(runCfcTriggers(env, { now: event.scheduledTime || Date.now() }).then(r => {
          if (r.status === "failed" || (r.status === "ok" && (r.created?.length || r.unavailable?.length))) console.log("cfc_triggers", JSON.stringify(r));
        }).catch(e => console.error("cfc_triggers_failed", e instanceof Error ? e.message : String(e))));
        // Accepted council proposals the platform has not received yet: re-sent once an hour; in CFC_MODE "auto" one with no
        // follow-up within 7 days expires first (CFC-A4).
        ctx.waitUntil(expireStaleProposals(env, { now: event.scheduledTime || Date.now() }).then(x => { if (x.status === "failed" || Number(x.expired) > 0) console.log("council_proposal_expiry", JSON.stringify(x)); return retryProposalHandoffs(env); })
          .then(r => { if (r.pending) console.log("council_proposal_handoffs", JSON.stringify(r)); })
          .catch(e => console.error("council_proposal_handoffs_failed", e instanceof Error ? e.message : String(e))));
        // The platform's state of each handed-off proposal (council.decisions.read), behind COUNCIL_DECISIONS_POLL.
        ctx.waitUntil(pollCouncilDecisions(env, { now: event.scheduledTime || Date.now() }).then(r => { if (r.status !== "off" && (r.status !== "ok" || r.stored)) console.log("council_decisions_poll", JSON.stringify(r)); })
          .catch(e => console.error("council_decisions_poll_failed", e instanceof Error ? e.message : String(e))));
      }
      ctx.waitUntil(reconcileRecentCandles(env).then(async result => {
        try { await backfillRecentAnalyses(env, { loadPayloads: loadWebhookPayloadsFromD1, runAnalysis, setStatus: setAnalysisRunStatus }); } catch (e) { console.error("backfill_failed", e instanceof Error ? e.message : String(e)); }
        // RFC_INDICATOR_AGENT_PLATFORM P1: score statements whose horizon has closed, and
        // detect stuck states once an hour (the first sweep after the hour). Never touches
        // a decision; failures are logged and retried by the next sweep.
        try {
          const scored = await scoreRecentStatements(env);
          if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) await detectRecentStuckStates(env);
          console.log("outcome_scoring", JSON.stringify(scored));
        } catch (e) { console.error("outcome_scoring_failed", e instanceof Error ? e.message : String(e)); }
        // Outcome scoring v4 (OUTCOME_SCORING_V4_MODE record; owner 2026-12-13): v3's scored statements again, in R, with
        // calibration and intervals, into its own table. Record only: nothing reads it but GET /api/scorecards/v4.
        try {
          const v4 = await scoreRecentStatementsV4(env);
          if (v4.status !== "off" && (v4.status !== "ok" || v4.scored || v4.flat)) console.log("outcome_scoring_v4", JSON.stringify(v4));
        } catch (e) { console.error("outcome_scoring_v4_failed", e instanceof Error ? e.message : String(e)); }
        // RFC_INDICATOR_AGENT_PLATFORM P3: shadow versions, once an hour (first sweep after the
        // H1 close). Computed and scored only; never shown in a room or used by a decision.
        if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) {
          // Aether A7: pull the learned pack first; approved parameter candidates in TUNING_GRID run
          // as extra shadow versions (scored only, never in a room). Non-fatal.
          try {
            const pulled = await pullLearnedPack(env);
            if (pulled.status !== "disabled" && (pulled.status !== "ok" || pulled.changed)) console.log("aether_pack", JSON.stringify(pulled));
          } catch (e) { console.error("aether_pack_failed", e instanceof Error ? e.message : String(e)); }
          // Autonomous promotion of learned notes (owner 2026-11-13: "buat agar autonomous"): a note the shadow
          // arm found better goes live for the tested agents on the 1H chart; one that turns worse, or that a
          // person rejected, retires. Every change goes to the owner on Telegram (src/learned-live.mjs).
          try {
            const promoted = await runLearnedPromotion(env, { knowledge: await readShadowKnowledge(env) });
            if (promoted.status !== "no_pack" && (promoted.status !== "ok" || Number(promoted.promoted) || Number(promoted.retired))) console.log("learned_promotion", JSON.stringify({ ...promoted, message: undefined }));
            await rsiRecord(env, "learned_promotion", { ...promoted, message: undefined });
            if (promoted.message) await sendTelegram(env, String(promoted.message)).catch((e) => console.error("learned_promotion_telegram_failed", e instanceof Error ? e.message : String(e)));
          } catch (e) { console.error("learned_promotion_failed", e instanceof Error ? e.message : String(e)); }
          // KA1 (owner 2026-11-24: "buka arm, biarkan system menilai dirinya sendiri"): after the promotion, an item whose
          // final shadow verdict is not better, failed its holdout or is worse closes by itself (learned_live 'retired');
          // the first run settles the items tested until #492 once (KV shadow-knowledge:settle:v1). Only with the arm on.
          let closurePlan: unknown = null;
          try {
            const closures = await runShadowClosures(env);
            if (closures.status === "ok") closurePlan = closures.plan ?? null;
            if (closures.status !== "disabled" && (closures.status !== "ok" || closures.closed?.length || closures.settle)) console.log("shadow_knowledge_closures", JSON.stringify({ ...closures, message: undefined }));
            await rsiRecord(env, "shadow_closures", { status: closures.status, closed: closures.closed });
            if (closures.message) await sendTelegram(env, String(closures.message)).catch((e) => console.error("shadow_knowledge_closures_telegram_failed", e instanceof Error ? e.message : String(e)));
          } catch (e) { console.error("shadow_knowledge_closures_failed", e instanceof Error ? e.message : String(e)); }
          // KA2 (platform PF3, knowledge.verdict): the arm's verdicts posted to the platform as the shadow-knowledge agent,
          // for Aether's curator: one call per item on each verdict change, collecting at most once a UTC day. Off unless
          // SHADOW_KNOWLEDGE_ENABLED and KNOWLEDGE_VERDICT_POSTS "on" (src/knowledge-verdicts.mjs). One log line, no Telegram.
          try {
            const verdicts = await postKnowledgeVerdicts(env, { plan: closurePlan });
            if (!["disabled", "unavailable", "no_plan"].includes(verdicts.status) && (verdicts.status !== "ok" || verdicts.posted?.length || verdicts.not_found?.length || verdicts.invalid?.length || verdicts.stopped)) console.log("knowledge_verdicts", JSON.stringify(verdicts));
          } catch (e) { console.error("knowledge_verdicts_failed", e instanceof Error ? e.message : String(e)); }
          try { console.log("shadow_versions", JSON.stringify(await runShadowVersions(env, { candidates: await shadowCandidates(env) }))); }
          catch (e) { console.error("shadow_versions_failed", e instanceof Error ? e.message : String(e)); }
          // The Prophet r38 self-check (src/prophet-selfcheck.mjs, record only): every 3rd UTC hour while gold trades, the
          // newest closed 5m and 15m bars' stored records against their recomputation. One price-free log line.
          try {
            const sc = await runProphetSelfcheck(env, { now: event.scheduledTime || Date.now() });
            if (sc.status !== "not_due" && sc.status !== "off") console.log("prophet_selfcheck", JSON.stringify(sc));
          } catch (e) { console.error("prophet_selfcheck_failed", e instanceof Error ? e.message : String(e)); }
          // Neuron allocation (src/agent-allocation.mjs) is frozen both ways since 2026-12-14 (owner, option (c)): the
          // hourly sweep no longer re-scores the rooms' agents; the stored roster stands as it is.
          // The shadow kill switch's cost breaker (owner 2026-11-14, src/shadow-switch.mjs): past the day's shadow
          // neuron budget, shadow turns off and the owner is told.
          const breaker = await checkShadowBudget(env, { send: (text: string) => sendTelegram(env, text) });
          if (breaker.status !== "within_budget" && breaker.status !== "off") console.log("shadow_breaker", JSON.stringify(breaker));
          // Auto-tuning per timeframe (owner decisions 2026-11-09: no operator; each timeframe independent):
          // replay each room's quorum under the grid points next to its active weighting, activate the best
          // point the replay rates better on discovery and holdout, roll back one the reverse shadow finds
          // worse, tell the owner on Telegram, and report to Aether (audit). The 15m and 1H rooms every
          // hour, the 4H room every four hours, the daily room once a day.
          const hourNow = new Date(event.scheduledTime || Date.now()).getUTCHours();
          // Every step leaves a row in D1 auto_tune_runs (src/tune-runs.mjs; owner 2026-11-11: "ya buat catatan
          // hasil auto-tune di D1"): the deployed version, what the replay saw, what was applied and pushed.
          for (const timeframe of ["15", "60", ...(hourNow % 4 === 2 ? ["240"] : []), ...(hourNow === 23 ? ["1D"] : [])]) {
            const run = await runTuneStep(env, `weighting:${timeframe}`, async () => {
              let replay = await readWeightingReplay(env, { timeframe, useCache: false });
              const applied = await applyWeighting(env, { timeframe, replay });
              if (applied.status !== "unchanged") console.log("weighting", JSON.stringify(applied));
              const line = weightingMessage(applied);
              if (line) {
                try { await sendTelegram(env, line); } catch (e) { console.error("weighting_telegram_failed", e instanceof Error ? e.message : String(e)); }
                replay = await readWeightingReplay(env, { timeframe, useCache: false });
              }
              const pushed = await pushWeightingReport(env, replay);
              if (pushed.status !== "disabled" && pushed.status !== "unchanged") console.log("weighting_report", JSON.stringify({ timeframe, ...pushed }));
              return { replay, applied, pushed };
            });
            if (run.error) console.error("weighting_failed", JSON.stringify({ timeframe, message: run.error }));
            await rsiRecord(env, "weighting", run.applied);
          }
          // The Decision Engine's witness weights, the same protocol (owner 2026-11-11: "harusnya bobot itu
          // dinamis sesuai dengan auto tune yang ada di aether"): replay the stored decisions under the sets
          // next to the active one, activate or roll back automatically, tell the owner, report to Aether.
          {
            const run = await runTuneStep(env, "witness", async () => {
              let replay = await readWitnessTuning(env, { useCache: false });
              const applied = await applyWitnessTuning(env, { replay });
              if (applied.status !== "unchanged") console.log("witness_tuning", JSON.stringify(applied));
              const line = witnessTuningMessage(applied);
              if (line) {
                try { await sendTelegram(env, line); } catch (e) { console.error("witness_tuning_telegram_failed", e instanceof Error ? e.message : String(e)); }
                replay = await readWitnessTuning(env, { useCache: false });
              }
              const pushed = await pushWitnessTuningReport(env, witnessTuningReport(replay));
              if (pushed.status !== "disabled" && pushed.status !== "unchanged") console.log("witness_tuning_report", JSON.stringify(pushed));
              return { replay, applied, pushed };
            });
            if (run.error) console.error("witness_tuning_failed", run.error);
            await rsiRecord(env, "witness_tuning", run.applied);
          }
          // The room guardrail per trading mode, the same protocol (owner 2026-11-19: "guardrail room biarkan protocol
          // learning dan knowledge yang melakukan adjustment secara dinamis"; bounds 0.5 to 1.5 times the 1H range).
          {
            const run = await runTuneStep(env, "room", async () => {
              let replay = await readRoomTuning(env, { useCache: false });
              const applied = await applyRoomTuning(env, { replay });
              if (applied.status !== "unchanged") console.log("room_tuning", JSON.stringify(applied));
              let told = false;
              for (const change of applied.changes ?? []) {
                const line = roomTuningMessage(change);
                if (!line) continue;
                told = true;
                try { await sendTelegram(env, line); } catch (e) { console.error("room_tuning_telegram_failed", e instanceof Error ? e.message : String(e)); }
              }
              if (told) replay = await readRoomTuning(env, { useCache: false });
              const pushed = await pushWitnessTuningReport(env, roomTuningReport(replay));
              if (pushed.status !== "disabled" && pushed.status !== "unchanged") console.log("room_tuning_report", JSON.stringify(pushed));
              return { replay, applied, pushed };
            });
            if (run.error) console.error("room_tuning_failed", run.error);
            await rsiRecord(env, "room_tuning", run.applied);
          }
        }
        // The Signal Ledger runs on its own 5-minute schedule (LEDGER_CRON, runLedgerStep below).
        // The chart patterns' calibration on gold, once an hour (src/pattern-calibration.mjs, owner 2026-11-12).
        if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) {
          const calibrated = await runPatternCalibration(env);
          if (calibrated.status !== "disabled") console.log("pattern_calibration", JSON.stringify(calibrated));
          await rsiRecord(env, "pattern_calibration", calibrated);
        }
        // Aether A8 (owner go 2026-11-08): the strategy engine's inputs once per closed H1 bar (from 40
        // minutes after the close), and the outcomes of earlier captures, for the threshold replay.
        // D1 only; never feeds a room or a decision. Non-fatal.
        try {
          const captured = await captureStrategyInputs(env, { load: loadStrategyInputs, build: buildStrategy });
          const scoredInputs = await scoreStrategyCaptures(env);
          // A8 part 4: each threshold arm's decision on the stored hours, computed once (a few hours per sweep).
          const replayed = await replayStrategyCaptures(env);
          // Backlog 11.1: the economic calendar, refreshed at most once an hour (non-fatal).
          const calendar = await refreshCalendar(env);
          if (calendar.status !== "fresh" && calendar.status !== "backoff") console.log("econ_calendar", JSON.stringify(calendar));
          // Lens A of the Positioning & Liquidity analyst (docs/RFC_POSITIONING_LIQUIDITY.md §3.1): the CFTC report,
          // backfilled once, then fetched only while a new week's report is due (at most one request per series an hour).
          const cot = await runCotStep(env);
          if (cot.status !== "fresh" && cot.status !== "not_due") console.log("cot_reports", JSON.stringify(cot));
          // CMC USDT shadow (src/cmc-usdt-shadow.mjs): at most one sample per UTC hour; feeds nothing live.
          try { logCmcUsdt(await runCmcUsdtStep(env, { now: event.scheduledTime || Date.now() })); } catch (e) { console.error("cmc_usdt_shadow_failed", e instanceof Error ? e.message : String(e)); }
          // TV-exit #13 (src/us10y-daily.mjs): the 10-year yield's FRED and Treasury prints, only while one is due.
          try { logUs10y(await runUs10yStep(env, { now: event.scheduledTime || Date.now() })); } catch (e) { console.error("us10y_daily_failed", e instanceof Error ? e.message : String(e)); }
          // The released values, surprises and gold's reactions (src/econ-releases.mjs, owner 2026-11-10).
          const releases = await refreshEconReleases(env, { gatedEvents: await gatedEvents(env, { fallback: false }), readMt5: readMt5Calendar });
          // FB2 (e): the official first prints' outcome too (checked, waiting with its reason, failed); "off" stays quiet.
          const official = releases.official;
          const officialNews = Boolean(official && (Number(official.checked) || Number(official.waiting) || !["ok", "off"].includes(String(official.status))));
          if (releases.live || releases.backfill || releases.reactions || releases.status !== "ok" || officialNews) console.log("econ_releases", JSON.stringify(releases));
          // Aether A7: score the shadow note answers and their controls; drop those older than 60 days.
          const shadowScored = await scoreShadowKnowledge(env);
          if (Number(shadowScored.scored)) console.log("shadow_knowledge_scored", JSON.stringify(shadowScored));
          // The model arena (AI Neuron B) and MS3's full record (mode_shadow_record) were removed on 2026-12-12 (owner:
          // "Setuju semua"); their tables are left, orphaned, and no longer pruned.
          // MS2: the shadow modes' plans (mode_shadow_plans) older than 90 days dropped, bounded (src/mode-shadow.mjs).
          // RSI-1 (src/improvement-ledger.mjs): improvement-ledger rows closed more than 400 days ago dropped; open rows kept.
          // PR-AL2 (src/algo-labs-paper.mjs): algo_labs_paper_trades closed/expired rows older than 90 days dropped; open rows kept.
          if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) { await pruneShadowKnowledge(env); await pruneModeShadowPlans(env); await pruneImprovementLedger(env); await pruneAlgoLabsPaperTrades(env); await pruneAlPmShadow(env); await pruneAlZoneLadder(env); await pruneAthena(env); }
          if (captured.status === "captured" || Number(scoredInputs.scored) || Number(replayed.hours) || Number(replayed.failed)) console.log("strategy_inputs", JSON.stringify({ captured, scored: scoredInputs, replayed }));
        } catch (e) { console.error("strategy_inputs_failed", e instanceof Error ? e.message : String(e)); }
        // Agent compliance (RFC_AETHER_KNOWLEDGE_GUARDIAN A1): deterministic rule checks of the room
        // messages stored since the last run. Read-only over the rooms; never changes a decision.
        try {
          const compliance = await runComplianceChecks(env);
          if (compliance.status === "ok" && Number(compliance.violations)) console.log("compliance_checks", JSON.stringify(compliance));
        } catch (e) { console.error("compliance_checks_failed", e instanceof Error ? e.message : String(e)); }
        // HAIC H3f (platform docs/design/HAIC-H3.md §7.2): the owner's corrections, sent as nexus-teacher every sweep;
        // a transport failure waits for the next sweep, the kernel's failed is final and stops the sweep, a denial backs off
        // an hour. Off unless OWNER_CORRECTIONS is "on" (no D1 read then).
        try {
          const corr = await sendOwnerCorrections(env);
          if (corr.status !== "disabled" && (corr.status !== "ok" || Number(corr.sent) || Number(corr.rejected) || Number(corr.invalid) || corr.stopped)) console.log("owner_corrections", JSON.stringify(corr));
        } catch (e) { console.error("owner_corrections_failed", e instanceof Error ? e.message : String(e)); }
        // Aether A5: push the decision cards whose content changed to cryptophys-aether, once an
        // hour (first sweep after the H1 close). Never waits on Aether; a no-op without the binding.
        if (new Date(event.scheduledTime || Date.now()).getUTCMinutes() < 25) {
          try {
            const pushed = await pushDecisionCards(env);
            if (pushed.status !== "disabled" && (pushed.status !== "ok" || Number(pushed.pushed))) console.log("aether_push", JSON.stringify(pushed));
          } catch (e) { console.error("aether_push_failed", e instanceof Error ? e.message : String(e)); }
          // The Knowledge Council's Nexus and Omega seats (owner 2026-11-11): the facts this Worker runs
          // with, hourly; Aether proposes lasting doctrine differences to Cerebrum, which executes them.
          try {
            const facts = await pushDoctrineFacts(env);
            if (facts.status !== "ok" && facts.status !== "disabled") console.log("doctrine_facts", JSON.stringify(facts));
          } catch (e) { console.error("doctrine_facts_failed", e instanceof Error ? e.message : String(e)); }
          // The Positioning & Liquidity analyst's daily lens report (cryptophys.lens-report.v1: weights, scores, floors;
          // no price), when Aether offers KnowledgeIngress.ingestLensReport.
          try {
            const lr = await pushLensReport(env);
            if (lr.status !== "disabled" && lr.status !== "sent_today") console.log("lens_report", JSON.stringify(lr));
          } catch (e) { console.error("lens_report_failed", e instanceof Error ? e.message : String(e)); }
          // Sync live effective doctrine from Aether into KV cache for agent consumption
          try {
            const doc = await fetchEffectiveDoctrine(env, { force: true });
            if (doc.source === "aether") console.log("doctrine_synced", JSON.stringify({ version: doc.version, rules: doc.rules.length, applied: doc.applied.length }));
          } catch (e) { console.error("doctrine_sync_failed", e instanceof Error ? e.message : String(e)); }
        }
        await runHealthStep(env);
        // B-12 (issue #227): Aether's policy pack, pulled hourly; applied within hard bounds only behind the owner's
        // switch, audited, reported to Telegram and rolled back after 50 losing Omega trades.
        try {
          const pulled = await pullOmegaPolicy(env);
          if (pulled.status !== "fresh" && pulled.status !== "unavailable") console.log("omega_policy_pull", JSON.stringify(pulled));
          const omegaPolicy = await applyOmegaPolicy(env, { notify: (text: string) => sendTelegram(env, text) });
          if (omegaPolicy.status === "applied" || omegaPolicy.status === "rolled_back") console.log("omega_policy", JSON.stringify(omegaPolicy));
          await rsiRecord(env, "omega_policy", omegaPolicy);
        } catch (e) { console.error("omega_policy_failed", e instanceof Error ? e.message : String(e)); }
        // RFC_INDICATOR_AGENT_PLATFORM P4: advisory reports to the Cryptophys Platform kernel.
        // Non-fatal by design; a no-op without the AGENTS binding (preview, tests).
        try {
          const published = await publishPlatformReports(env);
          if (published.status !== "disabled") console.log("platform_reports", JSON.stringify(published));
        } catch (e) { console.error("platform_reports_failed", e instanceof Error ? e.message : String(e)); }
        console.log("Scheduled parity sweep completed", JSON.stringify({
          swept_at: result.swept_at,
          candle_keys: result.candle_keys,
          results: Object.fromEntries(Object.entries(result.results).map(([key, value]) => [key,
            "comparisons" in value
              ? Object.fromEntries(Object.entries(value.comparisons).map(([engine, outcome]) => [engine, `${outcome.result}${outcome.counted ? "" : " (not counted)"}`]))
              : { error: value.error }
          ]))
        }));
      }).catch(error => {
        console.error("Scheduled parity sweep failed", error instanceof Error ? error.message : String(error));
      }));
      return;
    }
    ctx.waitUntil(runNewsAnalysis(env).then(result => {
      console.log("Scheduled fundamental news analysis completed", JSON.stringify({
        analysis_key: result.analysis_key,
        article_count: result.article_count,
        analyzed_at: result.analyzed_at
      }));
    }).catch(error => {
      console.error("Scheduled fundamental news analysis failed", error instanceof Error ? error.message : String(error));
    }).then(async () => {
      // News Daily (owner decision 2026-11-06): the rolling 24-hour analysis, after the hourly
      // batch is stored (it also runs when the hour brought no new article).
      try {
        const daily = await runNewsDaily(env);
        if (daily.status !== "disabled") console.log("news_daily", JSON.stringify(daily));
      } catch (e) { console.error("news_daily_failed", e instanceof Error ? e.message : String(e)); }
    }));
    // CL1 PR2: the provider router's hourly rollback check and router_calls prune (src/provider-router.mjs).
    ctx.waitUntil(evaluateRouterRollback(env as unknown as Record<string, unknown>, { now: event.scheduledTime || Date.now(), send: (text: string) => sendTelegram(env, text) }).then((r) => {
      if (r.status !== "off" && r.status !== "ok") console.log("router_rollback", JSON.stringify({ status: r.status, added: r.added ?? [], notified: r.notified ?? [] }));
    }).catch((e) => console.error("router_rollback_failed", e instanceof Error ? e.message : String(e))));
    // ADR-0015 (owner 2026-11-15; docs/RFC_ROOM_CELLS.md): the hour's concluded room runs as run documents, which
    // outcome scoring and the ROOM_RUNS_READERS read. The comparison half (room_runs_compare) was retired on 2026-12-12.
    ctx.waitUntil(deriveRoomRuns(env, { backfill: true }).then((derived) => {
      if (derived.status === "disabled") return;
      console.log("room_runs", JSON.stringify({ derived }));
    }).catch((e) => console.error("room_runs_failed", e instanceof Error ? e.message : String(e))));
    // The retired H1 bus's table (owner 2026-11-15, "setujui semua"): archived to R2, dropped only after the
    // archive reads back equal (src/bus-archive.mjs). Once it is gone, one sqlite_master read per hour.
    ctx.waitUntil(archiveBusMessages(env).then((r) => {
      if (r.status !== "absent") console.log("bus_archive", JSON.stringify(r));
    }).catch((e) => console.error("bus_archive_failed", e instanceof Error ? e.message : String(e))));
  }
};
