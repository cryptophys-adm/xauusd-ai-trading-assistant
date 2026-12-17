// The page render check's registry (scripts/render-check.mjs bundles this file with esbuild as CommonJS, lightweight-charts
// aliased to scripts/lw-stub.mjs). Each entry is a pure, null-safe view with the fixture of its route: the check renders
// it with renderToStaticMarkup over the fixture, the routes' not_found bodies, each path nulled in turn and each array
// emptied, and fails on a throw, "NaN", "undefined" or "[object Object]" in the markup. A page that joins Intelligence
// (Track C) adds its view and its test/fixtures/nexus-intel/*.json here (C2: the Liquidity page's LiquidityView; C3: the
// Chart patterns page's PatternsView; ZN1: the Zones page's ZonesView over test/fixtures/nexus-zones/*.json; C4: the
// Opening range page's OrbView over orb*.json; MR1: System status's Model router card over test/fixtures/nexus-mr1/*.json,
// the seed's answers from CL1 PR2's real readModelRouter: test/support/nexus-mr1-seed.mjs; TV6a: System status's lane
// tiles, pull adapter, quota and news sources, the Calendar and the Priority Queue over test/fixtures/nexus-tv6a/*.json,
// the answers of test/support/nexus-tv6a-seed.mjs over the real code after TV-exit #3..#6; Gating: Execution › Gating's
// GatingView over test/fixtures/nexus-gating/*.json, the seed's real GET /api/gating answers: test/support/nexus-gating-seed.mjs).
import { AccountMenu } from "../src/components/AccountMenu";
import { OwnerOnly } from "../src/components/OwnerOnly";
import { SideNav } from "../src/components/AppShell";
import { TvQuote } from "../src/components/TvQuote";
import { NextEventView } from "../src/components/NextEventCard";
import { StatusMarqueeView } from "../src/components/StatusMarquee";
import { tickerItems } from "../src/lib/statusTicker";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import lens from "../../../../test/fixtures/nexus-intel/lens.json";
import liquidity from "../../../../test/fixtures/nexus-intel/liquidity.json";
import unavailable from "../../../../test/fixtures/nexus-intel/liquidity-unavailable.json";
import levelReadingsOff from "../../../../test/fixtures/nexus-intel/liquidity-level-readings-off.json";
import decision from "../../../../test/fixtures/nexus-intel/engine-decision.json";
import ez1Global from "../../../../test/fixtures/nexus-ez1/conclusion-global.json";
import ez1Overview from "../../../../test/fixtures/nexus-ez1/omega-overview.json";
import chartPatterns from "../../../../test/fixtures/nexus-intel/chart-patterns.json";
import strategyAgents from "../../../../test/fixtures/nexus-intel/strategy-agents.json";
import { LensHeader, LensView } from "../src/components/LensPanel";
import { LEVEL_MOVES_HINT, LiquidityView } from "../src/pages/Liquidity";
import { PatternsUnread, PatternsView } from "../src/pages/Patterns";
import { DecisionPlanView } from "../src/components/PlanLadder";
import { OmegaSignalView } from "../src/components/OmegaZone";
import { Mt5ChartCanvas } from "../src/pages/Omega";
import { ExecutionGatingAudit } from "../src/pages/Audit";
import { knownFeedBasis } from "../src/lib/entryZone";
import fs1Owner from "../../../../test/fixtures/nexus-fs1/feature-switches.json";
import fs1Viewer from "../../../../test/fixtures/nexus-fs1/feature-switches-viewer.json";
import fs1Revert from "../../../../test/fixtures/nexus-fs1/feature-switches-revert.json";
import fs1Replies from "../../../../test/fixtures/nexus-fs1/post-replies.json";
import fs1Record from "../../../../test/fixtures/nexus-fs1/feature-switches-record.json";
import fs1Hold from "../../../../test/fixtures/nexus-fs1/feature-switches-hold.json";
import zonesHeld from "../../../../test/fixtures/nexus-zones/zones.json";
import zonesLegacy from "../../../../test/fixtures/nexus-zones/zones-legacy.json";
import zonesClear from "../../../../test/fixtures/nexus-zones/zones-clear.json";
import zonesEmpty from "../../../../test/fixtures/nexus-zones/zones-empty.json";
import zonesOffBody from "../../../../test/fixtures/nexus-zones/zones-off.json";
import zonesErrorBody from "../../../../test/fixtures/nexus-zones/zones-error.json";
import zonesSwitches from "../../../../test/fixtures/nexus-zones/feature-switches-held.json";
import { BreakerPanel, ZonesLoading, ZonesSetup, ZonesTabs, ZonesUnread, ZonesView } from "../src/pages/Zones";
import { ModelSetup, ModelTabs } from "../src/pages/Model";
import { NO_EFFECT_NOTE, breakerOf } from "../src/lib/zones";
import { ConfirmBody, MasterSwitchView, SwitchRowView, SwitchesLoading, SwitchesView, type RowStatus } from "../src/pages/Switches";
import { engineTiles } from "../src/lib/switchHomes";
import SwitchCard, { SwitchCardView } from "../src/components/SwitchCard";
import { AmdGuardAuditView } from "../src/pages/Audit";
import { ConfirmDialog } from "../src/components/ConfirmDialog";
import { POST_ERRORS, confirmText, rowOf, type Change } from "../src/lib/featureSwitches";
import { PollError } from "../src/components/ui";
import type { Poll } from "../src/lib/usePoll";
import gatingMixed from "../../../../test/fixtures/nexus-gating/gating.json";
import weightingEngine from "../../../../test/fixtures/nexus-gating/weighting-engine.json";
import weightingFrozen from "../../../../test/fixtures/nexus-gating/weighting-engine-frozen.json";
import weightingPinned from "../../../../test/fixtures/nexus-gating/weighting-engine-pinned.json";
import weightsPinPreview from "../../../../test/fixtures/nexus-gating/weights-pin-preview.json";
import weightsImpact from "../../../../test/fixtures/nexus-gating/weights-impact.json";
import weightingSeeded from "../../../../test/fixtures/nexus-gating/weighting-engine-seeded.json";
import gatingPass from "../../../../test/fixtures/nexus-gating/gating-pass.json";
import gatingTrigger from "../../../../test/fixtures/nexus-gating/gating-trigger.json";
import gatingNoPlan from "../../../../test/fixtures/nexus-gating/gating-noplan.json";
import gatingPrz from "../../../../test/fixtures/nexus-gating/gating-prz.json";
import gatingEmpty from "../../../../test/fixtures/nexus-gating/gating-empty.json";
import gatingOff from "../../../../test/fixtures/nexus-gating/gating-off.json";
import gatingError from "../../../../test/fixtures/nexus-gating/gating-error.json";
import { GatingLoading, GatingView, type QuorumTab } from "../src/pages/Gating";
import { SmcZoneAheadAuditView } from "../src/components/SmcZoneAhead";
import h3fOff from "../../../../test/fixtures/nexus-h3f/feature-switches-off.json";
import h3fOn from "../../../../test/fixtures/nexus-h3f/feature-switches-on.json";
import h3fViewer from "../../../../test/fixtures/nexus-h3f/feature-switches-viewer.json";
import h3fReplies from "../../../../test/fixtures/nexus-h3f/correction-replies.json";
import h3fSession from "../../../../test/fixtures/nexus-h3f/council-session.json";
import h3fWar from "../../../../test/fixtures/nexus-h3f/war-room.json";
import h3fH1 from "../../../../test/fixtures/nexus-h3f/thread-h1.json";
import h3fVerdicts from "../../../../test/fixtures/nexus-h3f/strategy-verdicts.json";
import { ConclusionHero, NewsTab } from "../src/components/ThreadsPanel";
import wr2Before from "../../../../test/fixtures/nexus-wr2/conclusion-before-sw1.json";
import wr2After from "../../../../test/fixtures/nexus-wr2/conclusion-after-sw1.json";
import wr2Stale from "../../../../test/fixtures/nexus-wr2/conclusion-after-sw1-stale-drivers.json";
import n3Sample from "../../../../test/fixtures/nexus-n3/decision-parts-sample.json";
import n3Joined from "../../../../test/fixtures/nexus-n3/decision-parts-joined.json";
import n3Patterns from "../../../../test/fixtures/nexus-intel/chart-patterns.json";
import n3Harmonics from "../../../../test/fixtures/nexus-harmonics/harmonics.json";
import pmShadowMixed from "../../../../test/fixtures/nexus-pm-shadow/pm-shadow.json";
import pmShadowCollecting from "../../../../test/fixtures/nexus-pm-shadow/pm-shadow-collecting.json";
import pmShadowNoBars from "../../../../test/fixtures/nexus-pm-shadow/pm-shadow-run-failed.json";
import pmShadowOff from "../../../../test/fixtures/nexus-pm-shadow/pm-shadow-off.json";
import { PmShadowSection } from "../src/components/PmShadowSection";
import { OmegaPmShadowLineView } from "../src/components/OmegaPmShadowLine";
import { AlgoLabsView } from "../src/pages/AlgoLabs";
import algoLabs from "../../../../test/fixtures/nexus-algo-labs/algo-labs.json";
import algoLabsFew from "../../../../test/fixtures/nexus-algo-labs/algo-labs-few.json";
import algoLabsEmpty from "../../../../test/fixtures/nexus-algo-labs/algo-labs-empty.json";
import cockpitFs from "../../../../test/fixtures/nexus-algo-cockpit/feature-switches.json";
import wrcBuy from "../../../../test/fixtures/nexus-warroom-cockpit/conclusion-buy.json";
import wrcBuyAl from "../../../../test/fixtures/nexus-warroom-cockpit/conclusion-buy-al.json";
import wrcFs from "../../../../test/fixtures/nexus-warroom-cockpit/feature-switches.json";
import wrcLevels from "../../../../test/fixtures/nexus-warroom-cockpit/hud-levels.json";
import wrcMode from "../../../../test/fixtures/nexus-warroom-cockpit/trading-mode.json";
import { WarRoomCockpitView, WarRoomRecordsView } from "../src/components/WarRoomCockpit";
import { WarRoomView } from "../src/pages/WarRoom";
import { lastAutoOf, type TradingMode } from "../src/lib/tradingMode";
import n3Orb from "../../../../test/fixtures/nexus-intel/orb.json";
import { TechnicalAnalysisView, FastHarmonicsRow } from "../src/pages/TechnicalAnalysis";
import { CalendarReleasesView } from "../src/pages/FundamentalAnalysis";
import wr2Sw2 from "../../../../test/fixtures/nexus-wr2/conclusion-after-sw2.json";
import { QuorumMeter, WitnessBoard } from "../src/components/WitnessBoard";
import { MacroWitnessView } from "../src/components/MacroWitness";
import n2Daily from "../../../../test/fixtures/nexus-n2/daily.json";
import n2Hourly from "../../../../test/fixtures/nexus-n2/hourly.json";
import n2Analysis from "../../../../test/fixtures/nexus-n2/analysis.json";
import { HeadlinesView, HourlyView, NewsTabs, NewsTodayView } from "../src/pages/News";
import { Post } from "../src/components/Post";
import { VerdictLine } from "../src/pages/Strategy";
import { CorrectionControl, CorrectionFooter, CorrectionPanel, GateOverride, ROW, type Phase } from "../src/components/Correction";
import { OpinionCard } from "../src/pages/Councils";
import orb from "../../../../test/fixtures/nexus-intel/orb.json";
import orbCandles from "../../../../test/fixtures/nexus-intel/orb-candles.json";
import orbDecision from "../../../../test/fixtures/nexus-intel/orb-decision.json";
import orbAgents from "../../../../test/fixtures/nexus-intel/orb-agents.json";
import orbOverlap from "../../../../test/fixtures/nexus-intel/orb-overlap.json";
import orbOverlapCandles from "../../../../test/fixtures/nexus-intel/orb-overlap-candles.json";
import orbOverlapDecision from "../../../../test/fixtures/nexus-intel/orb-overlap-decision.json";
import orbOverlapAgents from "../../../../test/fixtures/nexus-intel/orb-overlap-agents.json";
import orbMismatch from "../../../../test/fixtures/nexus-intel/orb-mismatch.json";
import { OrbUnread, OrbView } from "../src/pages/Orb";
import amdFixture from "../../../../test/fixtures/nexus-intel/amd.json";
import { AmdUnread, AmdView } from "../src/pages/Amd";
import smcRecord from "../../../../test/fixtures/nexus-smc/smc-record.json";
import smcIct from "../../../../test/fixtures/nexus-smc/smc-ict.json";
import smcEmpty from "../../../../test/fixtures/nexus-smc/smc-empty.json";
import smcOff from "../../../../test/fixtures/nexus-smc/smc-off.json";
import smcIntelOff from "../../../../test/fixtures/nexus-smc/smc-intel-off.json";
import { StructureUnread, StructureView } from "../src/pages/Structure";
import { obVolDistText, obVolRows } from "../src/lib/smc";
import amdBooleans from "../../../../test/fixtures/nexus-amd-inputs/amd-booleans.json";
import amdZero from "../../../../test/fixtures/nexus-amd-inputs/amd-zero.json";
import amdOhlcv from "../../../../test/fixtures/nexus-amd-inputs/ohlcv-m15.json";
import amdOhlcvZero from "../../../../test/fixtures/nexus-amd-inputs/ohlcv-m15-zero.json";
import amdTf5m from "../../../../test/fixtures/nexus-amd-tf/amd-5m.json";
import amdTf1h from "../../../../test/fixtures/nexus-amd-tf/amd-1h.json";
import amdTf4h from "../../../../test/fixtures/nexus-amd-tf/amd-4h.json";
import amdTf1d from "../../../../test/fixtures/nexus-amd-tf/amd-1d.json";
import amdTf1hFew from "../../../../test/fixtures/nexus-amd-tf/amd-1h-few.json";
import harmonicsRecord from "../../../../test/fixtures/nexus-harmonics/harmonics.json";
import harmonicsEmpty from "../../../../test/fixtures/nexus-harmonics/harmonics-empty.json";
import harmonicsOff from "../../../../test/fixtures/nexus-harmonics/harmonics-off.json";
import harmonicsIntelOff from "../../../../test/fixtures/nexus-harmonics/harmonics-intel-off.json";
import { HarmonicsUnread, HarmonicsView } from "../src/pages/Harmonics";
import przRecord from "../../../../test/fixtures/nexus-harmonic-prz/decision-record.json";
import przOn from "../../../../test/fixtures/nexus-harmonic-prz/decision-on.json";
import przOff from "../../../../test/fixtures/nexus-harmonic-prz/decision-off.json";
import { HarmonicPrzView } from "../src/components/HarmonicPrz";
import pmOn from "../../../../test/fixtures/nexus-pm-lines/lines-on.json";
import pmOff from "../../../../test/fixtures/nexus-pm-lines/lines-off.json";
import pmHandOff from "../../../../test/fixtures/nexus-pm-lines/lines-hand-off.json";
import pmNew from "../../../../test/fixtures/nexus-pm-lines/lines-new.json";
import pmAfterOn from "../../../../test/fixtures/nexus-pm-lines/lines-after-on.json";
import pmError from "../../../../test/fixtures/nexus-pm-lines/lines-error.json";
import pmReplies from "../../../../test/fixtures/nexus-pm-lines/post-replies.json";
import { PmLinesFrame, PmLinesLoading, PmLinesView, type PmLinesProps } from "../src/components/PmLines";
import { replyResult } from "../src/lib/pmLines";
import f4Empty from "../../../../test/fixtures/nexus-f4/overview-empty.json";
import f4Fresh from "../../../../test/fixtures/nexus-f4/overview-fresh.json";
import f4Viewer from "../../../../test/fixtures/nexus-f4/overview-viewer.json";
import f4Stale from "../../../../test/fixtures/nexus-f4/overview-stale.json";
import f4Replies from "../../../../test/fixtures/nexus-f4/replies.json";
import { DisconnectDialog, FeedsView, type FeedMsg, type FeedUi } from "../src/pages/Feeds";
import { LOCAL_ERRORS, errorWords as feedErrorWords, replyResult as feedReply } from "../src/lib/feeds";
import os1Pending from "../../../../test/fixtures/nexus-os1/overview-pending.json";
import os1Ok from "../../../../test/fixtures/nexus-os1/overview-ok.json";
import os1Disconnected from "../../../../test/fixtures/nexus-os1/overview-disconnected.json";
import os1NotSeen from "../../../../test/fixtures/nexus-os1/overview-not-seen.json";
import os1NotSeenViewer from "../../../../test/fixtures/nexus-os1/overview-not-seen-viewer.json";
import os1NotSeenSpace from "../../../../test/fixtures/nexus-os1/overview-not-seen-space.json";
import os1NotSeenPlain from "../../../../test/fixtures/nexus-os1/overview-not-seen-plain.json";
import os1Feeds from "../../../../test/fixtures/nexus-os1/overview-feeds.json";
import os1FeedsViewer from "../../../../test/fixtures/nexus-os1/overview-feeds-viewer.json";
import os1Replies from "../../../../test/fixtures/nexus-os1/replies.json";
import { ConnectionMessage, RecoveryHeldChip, RecoveryHeldLine, ServerCheckLine } from "../src/components/OmegaStatus";
import { RECOVERY_HELD_HINT, SERVER_CHECK_HINT, recoveryHeldOf, savedMsg, serverCheckOf } from "../src/lib/omegaStatus";
import { BARS_STOPPED_HINT } from "../src/pages/Feeds";
import cf2Suggestions from "../../../../test/fixtures/nexus-cf2/suggestions.json";
import cf2SuggestionsEmpty from "../../../../test/fixtures/nexus-cf2/suggestions-empty.json";
import cf2SuggestionsOff from "../../../../test/fixtures/nexus-cf2/suggestions-off.json";
import cf2Sessions from "../../../../test/fixtures/nexus-cf2/sessions.json";
import cf2SessionsOff from "../../../../test/fixtures/nexus-cf2/sessions-off.json";
import cf2Running from "../../../../test/fixtures/nexus-cf2/session-running.json";
import cf2Decided from "../../../../test/fixtures/nexus-cf2/session-decided.json";
import cf2Reopened from "../../../../test/fixtures/nexus-cf2/session-reopened.json";
import cf2Archive from "../../../../test/fixtures/nexus-cf2/archive.json";
import cf2ArchiveActive from "../../../../test/fixtures/nexus-cf2/archive-active.json";
import cf2ArchiveEnded from "../../../../test/fixtures/nexus-cf2/archive-ended.json";
import cf2ArchiveEndedExpired from "../../../../test/fixtures/nexus-cf2/archive-ended-expired.json";
import cf2ArchiveEndedPage1 from "../../../../test/fixtures/nexus-cf2/archive-ended-page1.json";
import cf2Pick from "../../../../test/fixtures/nexus-cf2/session-pick.json";
import cf2Veto from "../../../../test/fixtures/nexus-cf2/session-veto.json";
import cf2NoQuorum from "../../../../test/fixtures/nexus-cf2/session-noquorum.json";
import cf2SuggestionsAuto from "../../../../test/fixtures/nexus-cf2/suggestions-auto.json";
import cf2SessionsAuto from "../../../../test/fixtures/nexus-cf2/sessions-auto.json";
import cf2ArchiveEmpty from "../../../../test/fixtures/nexus-cf2/archive-empty.json";
import cf2ArchiveOff from "../../../../test/fixtures/nexus-cf2/archive-off.json";
import cf2Replies from "../../../../test/fixtures/nexus-cf2/decide-replies.json";
import { ArchiveUnread, ArchiveView, CouncilHeader, SessionDetailView, SessionsView, SuggestionCard, SuggestionsView, Tabs } from "../src/pages/Councils";
import { archiveOf, chainFor, decideResult, detailOf, sessionsOf, suggestionsOf, type Decision } from "../src/lib/councilArchive";
import mr1Healthy from "../../../../test/fixtures/nexus-mr1/healthy.json";
import mr1Rollback from "../../../../test/fixtures/nexus-mr1/rollback.json";
import mr1BeamNear from "../../../../test/fixtures/nexus-mr1/beam-near-cap.json";
import mr1BeamOut from "../../../../test/fixtures/nexus-mr1/beam-exhausted.json";
import mr1Off from "../../../../test/fixtures/nexus-mr1/router-off.json";
import mr1Empty from "../../../../test/fixtures/nexus-mr1/empty.json";
import mr1PayloadError from "../../../../test/fixtures/nexus-mr1/payload-error.json";
import mr1NotFound from "../../../../test/fixtures/nexus-mr1/http-404-today.json";
import mr1Bad from "../../../../test/fixtures/nexus-mr1/http-502.json";
import { ModelRouterPanel } from "../src/components/ModelRouterCard";
import { routerStateOf, type GroupKey } from "../src/lib/modelRouter";
import { localNow } from "../src/lib/pollState";
import tv6aStatus from "../../../../test/fixtures/nexus-tv6a/status.json";
import tv6aCalendar from "../../../../test/fixtures/nexus-tv6a/calendar.json";
import tv6aLane from "../../../../test/fixtures/nexus-tv6a/local-lane.json";
import tv6aAlerts from "../../../../test/fixtures/nexus-tv6a/health-alerts.json";
import { HealthTiles, NEWS_SOURCES_HINT, NewsSourcesView, PullAdapterView, US10Y_HISTORY_HINT, US10Y_PAUSED_HINT, US10Y_SOURCE_HINT, US10Y_TV_HINT, USDT_SOURCE_HINT, us10yModeOf } from "../src/pages/Status";
import val1FeedTv from "../../../../test/fixtures/nexus-val1/feed-tradingview.json";
import val1FeedMt5 from "../../../../test/fixtures/nexus-val1/feed-mt5.json";
import val1FeedExec from "../../../../test/fixtures/nexus-val1/feed-mt5-executor.json";
import val1CorrFred from "../../../../test/fixtures/nexus-val1/correlations-fred.json";
import val1CorrTv from "../../../../test/fixtures/nexus-val1/correlations-tradingview.json";
import { FeedFallbackView } from "../src/components/FeedFallbackCard";
import { MT5_EXECUTOR_HINT, MT5_EXECUTOR_WHY, MT5_PRIMARY_HINT } from "../src/lib/feedMode";
import { PLATFORM_REFS_HINT } from "../src/lib/councilArchive";
import { AMD_AGENTS_15M_ONLY, AMD_HTF_NOT_COMPUTED_HINT, AMD_INPUTS_HINT, AMD_TF_INPUTS_HINT, AMD_UNCALIBRATED_HINT, AMD_VARIANT_HINT, CHART_TF_LABEL } from "../src/lib/intel";
import { CalendarView, MT5_ACTUAL_HINT, NO_VALUE_HINT } from "../src/pages/Calendar";
import { PriorityQueueView } from "../src/components/PriorityQueue";
import GlobalDecision from "../src/components/GlobalDecision";
import { MarketContext } from "../src/lib/market";
import { healthItems } from "../src/lib/health";
import { councilOpinionTarget, councilOptionsTarget, emptyDraft, engineTarget, errorOf, gateOf, replyOf, roomConclusionTarget, roomMessageTarget, strategyVerdictTarget, type Draft, type Target } from "../src/lib/corrections";
import tv6bOhlcvMt5 from "../../../../test/fixtures/nexus-tv6b/ohlcv-mt5.json";
import tv6bOhlcvMixed from "../../../../test/fixtures/nexus-tv6b/ohlcv-mixed.json";
import tv6bOhlcvRetained from "../../../../test/fixtures/nexus-tv6b/ohlcv-retained.json";
import tv6bCorrStale from "../../../../test/fixtures/nexus-tv6b/correlations-stale.json";
import { ChartCredit } from "../src/components/ui";
import { CHART_FEED_LABEL, chartFeedCaption } from "../src/lib/chartFeed";
import { dailyHint } from "../src/lib/correlations";
import { CorrelationsView } from "../src/pages/Correlations";
import SpacetimeAmbient, { AmbientToggleView } from "../src/components/SpacetimeAmbient";
import tauRecord from "../../../../test/fixtures/nexus-tau-clock/tau-clock.json";
import tauOff from "../../../../test/fixtures/nexus-tau-clock/tau-clock-off.json";
import tauBaseline from "../../../../test/fixtures/nexus-tau-clock/tau-clock-baseline.json";
import tauMixed from "../../../../test/fixtures/nexus-tau-clock/tau-clock-mixed.json";
import tauIntelOff from "../../../../test/fixtures/nexus-tau-clock/tau-clock-intel-off.json";
import tauError from "../../../../test/fixtures/nexus-tau-clock/tau-clock-error.json";
import { TauClockView } from "../src/pages/TauClock";
import athReading from "../../../../test/fixtures/nexus-athena/reading.json";
import athReadingNot from "../../../../test/fixtures/nexus-athena/reading-not-holding.json";
import athReadingOff from "../../../../test/fixtures/nexus-athena/reading-off.json";
import athReadingShort from "../../../../test/fixtures/nexus-athena/reading-no-history.json";
import athReadingGap from "../../../../test/fixtures/nexus-athena/reading-bar-gap.json";
import athLedger1 from "../../../../test/fixtures/nexus-athena/ledger-1.json";
import athLedger5 from "../../../../test/fixtures/nexus-athena/ledger-5.json";
import athLedgerEmpty from "../../../../test/fixtures/nexus-athena/ledger-empty.json";
import athLedgerOff from "../../../../test/fixtures/nexus-athena/ledger-off.json";
import athLedgerArm from "../../../../test/fixtures/nexus-athena/ledger-arm.json";
import athCompare from "../../../../test/fixtures/nexus-athena/compare.json";
import athCompareReady from "../../../../test/fixtures/nexus-athena/compare-ready.json";
import athCompareEmpty from "../../../../test/fixtures/nexus-athena/compare-empty.json";
import athCompareOff from "../../../../test/fixtures/nexus-athena/compare-off.json";
import { CompareView, LedgerView, ReadingView } from "../src/pages/Athena";
import wikiMetrics from "../../../../test/fixtures/nexus-wiki/metrics.json";
import { AgentsView, ArchitectureView, ExecutionView, GlossaryView, PipelineView, SwitchesWikiView } from "../src/pages/Wiki";
import { wikiMetricsOf } from "../src/lib/wikiMetrics";

export type Entry = {
  /** The view's name, as the check prints it. */
  name: string;
  /** A pure view of one route's body. */
  View: ComponentType<{ d: any }>;
  /** The route's body (test/fixtures/nexus-intel/*.json). */
  fixture: unknown;
  /** Text the fixture's own render must show (the view rendered its content, not its empty state). */
  shows?: string[];
  /** Text the fixture's own render must not show (EZ1: with no zone fields nothing new is drawn). */
  hides?: string[];
  /** Bodies beside the check's own not_found bodies that the route answers with no data. */
  missing?: unknown[];
};

/** A deep merge of plain objects (arrays and values replaced): the fixture with the fields a later backend PR fills. */
export function merged(base: any, add: any): any {
  if (add == null || typeof add !== "object" || Array.isArray(add) || base == null || typeof base !== "object" || Array.isArray(base)) return add === undefined ? base : add;
  const out: any = { ...base };
  for (const [k, v] of Object.entries(add)) out[k] = merged(base[k], v);
  return out;
}

/**
 * The Liquidity page (Track C2) over its reads. /api/liquidity is the contract (test/fixtures/nexus-intel/
 * liquidity.json; liquidity-unavailable.json: no recent broker bar; liquidity-level-readings-off.json: the seed's answer
 * with LENS_LEVEL_READINGS off, level_moves null and the skip unscored). Since B15 the fixture carries the LIQUIDITY
 * card and the quorum with liquidity (the latest decision's decision.liquidity), since B16 lens B's conditions, and
 * since B19 the skips' outcomes and effects.level_moves. LATER is the page's own stand-in for the level moves until backends B17-B19
 * publish theirs (the mockup's "all backend PRs deployed" board); it is not a contract. The clock is the fixture's
 * (lens B's state 2 minutes old, the card 13 minutes old).
 */
export const LIQUIDITY_NOW = (liquidity as any).state.at_ms + 2 * 60_000;
export const LATER = {
  effects: { level_moves: [{ at_ms: (liquidity as any).state.at_ms - 3_600_000, side: "BUY", action: "level", outcome: "hit" }] }
};
export const LIQUIDITY_FULL = merged(liquidity, LATER);
/** The B15 fields null: the latest decision has no decision.liquidity (the switch off; lens B off, floored or stale; a decision before B15). */
export const NO_CARD = { card: null, quorum_with_liquidity: null };
const CARD = (liquidity as any).card;
/**
 * Lens B's conditions (B16) in their other shapes, as src/liquidity-lens.mjs liquidityConditions and src/liquidity-view.mjs
 * viewConditions write them: each warning state, unmeasured, an excluded minute in one session, a node at price, the
 * rooms not reading them (lens B off or floored, or LENS_ROOM_LINE brief), stale, and no thresholds (knobs without them).
 */
const COND = (liquidity as any).conditions;
export const COND_WARN = { ...COND, spread: { ...COND.spread, ratio: 2.3, state: "widened" }, depth: { ...COND.depth, vol_pctl_15m: 0.12, state: "thin" }, activity: { ...COND.activity, vol_pctl: 0.97, state: "spike" } };
export const COND_UNMEASURED = { ...COND, spread: { ...COND.spread, ratio: null, state: "unmeasured" }, depth: { ...COND.depth, vol_pctl_15m: null, state: "unmeasured" }, activity: { ...COND.activity, vol_pctl: null, state: "unmeasured" } };
export const COND_EXCLUDED = { ...COND, session: { names: ["London"], overlap: false, liquidity: "normal", excluded: "session_open" }, levels: { inside_node: true, nodes_above: 2, nodes_below: 1, pools_above: 1, pools_below: 0, pools_at: 1 } };
export const COND_OFF = { ...COND, in_rooms: false };
export const COND_BRIEF = { ...COND, in_rooms: false, room_line: "brief" };
export const COND_STALE = { ...COND, at_ms: LIQUIDITY_NOW - 22 * 60_000, stale: true, in_rooms: false };
export const COND_NO_THRESHOLDS = { ...COND, spread: { ...COND.spread, widen: null }, depth: { ...COND.depth, thin_pctl: null }, activity: { ...COND.activity, spike_pctl: null } };
/**
 * The card's other shapes, as src/decision-engine.mjs liquidityCard writes them (the fixture's card is the agreeing one):
 * one per lean_reason, a bearish lean, and a stale card (the latest decision 22 minutes old).
 */
const NO_LEAN = { lean: 0, side: "NEUTRAL", agreeing: [] };
export const CARD_REASONS: Record<string, any> = {
  sweep_with_agreeing_witness: CARD,
  no_agreeing_witness: { ...CARD, ...NO_LEAN, lean_reason: "no_agreeing_witness", summary: "A reclaimed sell-side sweep on a tick-volume spike 3 minutes ago on the broker's own bars, but no counting witness leans bullish: no lean. Council only: it never counts in the quorum." },
  sweep_stale: { ...CARD, ...NO_LEAN, sweep: null, sweep_age_min: null, lean_reason: "sweep_stale", summary: "The last reclaimed sweep on the broker's tick volume is more than 15 minutes old: no lean. Council only: it never counts in the quorum." },
  not_reclaimed: { ...CARD, ...NO_LEAN, sweep: null, sweep_age_min: null, lean_reason: "not_reclaimed", summary: "The last sweep on the broker's tick volume did not close back inside: no lean. Council only: it never counts in the quorum." },
  no_sweep: { ...CARD, ...NO_LEAN, sweep: null, sweep_age_min: null, lean_reason: "no_sweep", summary: "No reclaimed sweep on the broker's tick volume in the last 15 minutes: no lean. Council only: it never counts in the quorum." }
};
export const CARD_BEARISH = { ...CARD, lean: -0.6, side: "BEARISH", sweep: "buy_side", sweep_age_min: 6, agreeing: ["M15"], summary: "A reclaimed buy-side sweep on a tick-volume spike 6 minutes ago on the broker's own bars, and 15m War Room leans bearish too: it leans bearish. Council only: it never counts in the quorum." };
export const CARD_STALE = { ...CARD, at_ms: LIQUIDITY_NOW - 22 * 60_000, stale: true };
/** quorum_with_liquidity with neither side's quorum check holding (liquidityQuorum at intraday: 0.5 and a lean of 0.15). */
export const QUORUM_NOT_MET = { score: 0.08, bias: "NEUTRAL", long_share: 0.48, short_share: 0.2, neutral_share: 0.32, share_needed_above: 0.5, quorum_min: 0.5, long_met: false, short_met: false, met: false };
/** /api/lens with lens B's intraday weight from Aether at 0.36 (the lens panel's Aether source; the LIQUIDITY card reads its own weight). */
export const LENS_AETHER = merged(lens, { liquidity: { weights: { intraday: { weight: 0.36, source: "aether" } } } });
export const LENS_OFF = merged(lens, { switches: { liquidity_enabled: false }, liquidity: { weights: { scalp: { weight: 0, source: "switch_off" }, intraday: { weight: 0, source: "switch_off" }, swing: { weight: 0, source: "switch_off" }, range: { weight: 0, source: "switch_off" } }, facts: null, line: null } });
/**
 * The live mix of 2026-11-23 (the reviewer's 14-day D1 count after B8 went live): every effects list empty but makers,
 * one row whose outcome is "pending" (B8's outcomeOf reads anything not hit/miss/neutral, NULL included, as pending).
 */
/** LENS_LEVEL_READINGS on and a skip not scored yet (its outcome still unknown): level moves listed, the skip waits. */
export const SKIP_UNSCORED = { effects: { skips: ((liquidity as any).effects.skips ?? []).map((x: any) => ({ ...x, outcome: null })) } };
/** The texts the page no longer writes since B17-B19 are live (any of them in a render is stale). */
export const PRE_BACKEND = ["B19 is deployed", "B17 is deployed", "B18 is deployed", "Fills after backend B1"];
/** LENS_LEVEL_READINGS off: the level moves' line and the skip's. */
export const READINGS_OFF = "Not recorded: LENS_LEVEL_READINGS is off.";
export const LEVEL_READINGS_OFF = levelReadingsOff;
/**
 * B19's level moves in every outcome (src/liquidity-view.mjs: { at_ms, side, mode, action, outcome }, no price): the
 * fixture's two, a missed ladder lock on a short, a key level lock with no side, mode or known outcome (pending), a
 * neutral one three days back, and one older than the panel's 7 days (not shown).
 */
const LM_AT = (liquidity as any).state.at_ms, HOUR_MS = 3_600_000;
export const LEVEL_MOVES = [
  ...(liquidity as any).effects.level_moves,
  { at_ms: LM_AT - 6 * HOUR_MS, side: "SELL", mode: "scalp", action: "ladder_lock", outcome: "miss" },
  { at_ms: LM_AT - 8 * HOUR_MS, side: null, mode: null, action: "key_level_lock", outcome: "odd" },
  { at_ms: LM_AT - 72 * HOUR_MS, side: "BUY", mode: "intraday", action: "ladder_lock", outcome: "neutral" },
  { at_ms: LM_AT - 216 * HOUR_MS, side: "BUY", mode: "swing", action: "ladder_lock", outcome: "hit" }
];
export const LIVE_EFFECTS = { effects: { blocks: [], makers: [{ at_ms: (liquidity as any).state.at_ms - 5_400_000, side: "BUY", mode: "scalp", outcome: "pending" }], skips: [], deferrals: [], level_moves: null, pm_actions: [] } };
/**
 * The Chart patterns page (Track C3) over its reads. /api/chart-patterns is backend B9's contract
 * (test/fixtures/nexus-intel/chart-patterns.json, byte for byte): two plans (the 15m ascending triangle's pattern_lines
 * plan, armed, with its entry zone; the 1H rectangle top's pattern_inside plan, shadow, without one), and every field a
 * later backend PR fills null. /api/strategy-agents is a sample body built with the route's own code
 * (strategy-agents.json); the page reads no /api/neuron-allocation (the Projection Agent's seat left with the agent). PATTERNS_LATER is the page's own stand-in for the later
 * fields (the mockup's "all backend PRs deployed" board); it is not a contract. The clock is two minutes after the
 * fixture's decision (Monday 15:02 UTC, the market open).
 */
export const PATTERNS_NOW = Date.parse((chartPatterns as any).decision.bar_close) + 2 * 60_000;
const P = chartPatterns as any;
const laterPattern = (p: any) => p.status === "forming" ? {} : { held: true, breakout_bars_ago: 3, bars_since_breakout: 3, horizon_bars: 19, bars_left: 16, ...(p.plan ? { plan: { reach: "continuation" } } : {}) };
export const PATTERNS_LATER = { patterns: P.patterns.map((p: any) => merged(p, laterPattern(p))) };
export const PATTERNS_FULL = merged(P, PATTERNS_LATER);
/** No plan: the latest decision without a trade agent (WAIT) and no pattern agent plan. */
export const PATTERNS_NO_PLAN = merged(P, { decision: { trade_agent: null, council_strategy: null }, patterns: P.patterns.map((p: any) => ({ ...p, plan: null })) });
/** CHART_PATTERNS_MODE off: no pattern and no measured target. */
export const PATTERNS_OFF = merged(P, { mode: "off", patterns: [], far_targets: [] });
const NO_CALIBRATION = { version: null, computed_at: null, base_rate: null, resolved: null, pending: null, patterns: null, by_tf: null, open: null };
const unread = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 120_000 });
const PATTERN_PANELS = ["Lines on the chart", "Patterns on this chart", "Measured targets, every chart", "Measured record per chart", "Pattern agents"];
const PATTERN_HINT = "A plan&#x27;s TP1 is the nearest key zone at 1R or more; its TP2 is the measured target when that lies beyond TP1.";
const patternsView = (props: Record<string, unknown> = {}) => ({ d }: { d: any }) => <PatternsView d={d} agents={strategyAgents} now={PATTERNS_NOW} {...props} />;

/**
 * The Opening range page (Track C4) over its reads. /api/orb is backend B14's contract (test/fixtures/nexus-intel/
 * orb.json, byte for byte: Tue 24 Nov 10:00 UTC, London live, broken up and retesting, its long plan picked; New York of
 * the day before over, a release inside its range). The other files are the real routes' answers on seeded environments
 * (test/support/nexus-orb-seed.mjs): orb-overlap*.json the mockup's hour (Mon 23 Nov 15:00 UTC, both windows live, New
 * York holding the long side, London's long side invalidated, armed), orb-mismatch.json 16 March 2026 (London silent:
 * the clock mismatch; New York formed, no breakout). The ORB_* variants below are derived from them for the states no
 * seeded hour shows at once; they are not contracts.
 */
const O = orb as any, OV = orbOverlap as any;
const NY_24 = Date.parse("2026-11-24T13:00:00Z");
const NO_PLANS = { long: null, short: null };
const NO_BREAKOUT = { side: null, bar_ms: null, bars_since: null, state: "none" };
/** Tue 24 Nov 08:32 UTC: London's range building (2 of 3 bars), New York's not yet; no plan anywhere. */
export const ORB_FORMING = merged(O, {
  bar_close: "2026-11-24T08:30:00.000Z", overlap: { long: null, short: null },
  sessions: {
    london: { phase: "forming", bars_built: 2, bars_left: 33, status: "not_formed", status_detail: "the first three 15m bars of the session are still coming", high: null, low: null, mid: null, width: null, width_atr: null, breakout: NO_BREAKOUT, edges_in_zones: [], plans: NO_PLANS },
    new_york: { date_ny: "2026-11-24", open_ms: NY_24, range_end_ms: NY_24 + 2_700_000, end_ms: NY_24 + 31_500_000, phase: "forming", bars_built: 0, bars_left: 0, status: "not_formed", status_detail: "the first three 15m bars of the session are still coming", events_in_range: [] }
  }
});
/** The weekend: the market closed, the next range London's on Monday 30 Nov. */
export const ORB_CLOSED = merged(O, { market: { open: false, next_range: { session: "london", open_ms: Date.parse("2026-11-30T08:00:00Z") } } });
/** The agent off (STRATEGY_AGENTS_OFF orb_breakout): no range read, the ORB levels off with it. */
export const ORB_OFF = merged(O, { mode: "off", levels_mode: "off" });
/** The mockup's hour with New York's breakout invalidated too: both sides off, no plan (the UI's state; one range breaks one way). */
export const ORB_BOTH_INVALIDATED = merged(OV, { overlap: { long: null }, sessions: { london: { invalidated: { long: true, short: true } }, new_york: { breakout: { state: "invalidated" }, invalidated: { long: true, short: true }, plans: NO_PLANS } } });
/** London's window over with no breakout: "none by 11:45 NY", "no plan: no breakout". */
export const ORB_NO_BREAKOUT = merged(OV, { overlap: { long: null }, sessions: { london: { phase: "over", bars_left: 0, breakout: NO_BREAKOUT, invalidated: { long: false, short: false } }, new_york: { breakout: NO_BREAKOUT, plans: NO_PLANS } } });
/** New York live with a release inside its range (orb.json's New York is the same state, its window over). */
export const ORB_RANGE_EVENT = merged(OV, { overlap: { long: null }, sessions: { new_york: { status: "range_event", status_detail: "a high-impact release fell inside the range, so the session is not traded", high: null, low: null, mid: null, width: null, width_atr: null, breakout: NO_BREAKOUT, edges_in_zones: [], plans: NO_PLANS, events_in_range: [{ title: "Retail sales", time: "2026-11-23T13:30:00.000Z" }] } } });
/** London's range narrower than the band. */
export const ORB_TOO_NARROW = merged(OV, { sessions: { london: { status: "too_narrow", status_detail: "the range is narrower than the width band", width_atr: 0.2, breakout: NO_BREAKOUT, invalidated: { long: false, short: false } } } });
/** New York broken down and held, its short plan an order at price: the bear side. */
export const ORB_SHORT = merged(OV, { overlap: { long: null, short: "new_york" }, sessions: { new_york: { breakout: { side: "short", state: "held" }, plans: { long: null, short: { entry: 4095.28, stop: 4097.12, tp1: 4090.5, tp2: 4088.1, rrr: 2.6, entry_type: "at_level", lapse_ms: OV.sessions.new_york.end_ms, role: "shadow", picked: false } } } } });
const orbView = (props: Record<string, unknown> = {}) => ({ d }: { d: any }) => <OrbView d={d} agents={orbAgents} decision={orbDecision} candles={orbCandles} {...props} />;
const overlapView = (props: Record<string, unknown> = {}) => ({ d }: { d: any }) => <OrbView d={d} agents={orbOverlapAgents} decision={orbOverlapDecision} candles={orbOverlapCandles} {...props} />;
const ORB_PANELS = ["Sessions", "Ranges on the chart", "Records per session", "Recent sessions", "Where it counted"];
const orbUnread = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 60_000 });
const amdView = (props: Record<string, unknown> = {}) => ({ d }: { d: any }) => <AmdView d={d} agents={orbAgents} candles={orbCandles} {...props} />;
const AMD_OFF = merged(amdFixture, { mode: "off" });
/**
 * The Harmonics page (issue 710) over test/fixtures/nexus-harmonics/*.json, the seed's real GET /api/harmonics answers
 * (test/support/nexus-harmonics-seed.mjs). One chart alone opens that chart's tab: HARMONICS_1H its Cypher (C beyond A,
 * XC/XA and CD/XC), HARMONICS_4H its Butterfly (D beyond X, invalidated past the outer PRZ edge).
 */
const onlyChart = (tf: string) => ({ ...(harmonicsRecord as any), charts: { [tf]: (harmonicsRecord as any).charts[tf] } });
export const HARMONICS_1H = onlyChart("60");
export const HARMONICS_4H = onlyChart("240");

const PANELS = ["Positioning &amp; Liquidity analyst", "Score against the floor", "Levels on the chart", "Facts, last 24 hours", "Sweeps and outcomes", "Baseline per New York hour of the week", "What it changed in Omega", "In the latest decision"];
const HINT = "Liquidity never opens, sizes or prices an entry.";
const NOT_FOUND = { status: "not_found", reason: "intel_views_off" };

/**
 * EZ1 (the entry zone, owner-approved mockup 2026-11-23): the Decision card's zone parts over GET /api/conclusion/global
 * (test/fixtures/nexus-ez1/conclusion-global.json: the engine on, its trade's entry_low/entry_high on the feed scale)
 * and the Omega Signal card's over GET /omega/api/overview (omega-overview.json). The variants: the engine off (the
 * strategy plan's band, 2684.30–2685.50 here so the source shows), no zone fields at all, a stale decision, and each
 * of the five planner codes with the code's own detail.
 */
const clone = (v: any) => JSON.parse(JSON.stringify(v));
export const EZ1_ENGINE_OFF = merged({ ...clone(ez1Global), engine: null }, { global: { strategy: { plan: { entry_low: 2684.3, entry_high: 2685.5 } } } });
export function withoutZone(body: any): any {
  const out = clone(body);
  for (const p of [out?.engine?.trade, out?.global?.strategy?.plan]) if (p) { delete p.entry_low; delete p.entry_high; }
  if (out?.engine) delete out.engine.entry_zone_mode;
  if (out?.signal) { delete out.signal.entry_zone_low; delete out.signal.entry_zone_high; delete out.signal.entry_zone_edge; }
  return out;
}
export const EZ1_NO_ZONE = withoutZone(ez1Global);
/** The planner's details as src/omega-engine.mjs writes them (broker scale; invented sample prices). */
export const EZ1_DETAILS: Record<string, string> = {
  limit_in_zone: "2685.32 -> 2684.64",
  limit_zone_edge: JSON.stringify({ plan_entry: 2685.32, edge: 2686.02, away_r_plan: 0.462, away_r_edge: 0.307 }),
  zone_passed: "the entry zone 2684.62-2686.02 is passed",
  zone_tight: "a limit at 2684.68 leaves 0.56 of risk to the plan's stop, under 0.6 (0.5 x the plan's 1.2)",
  zone_rr: "a limit at 2686.02 pays 0.869 R to the target, under 1"
};
export const EZ1_CODE_SHOWS: Record<string, string[]> = {
  limit_in_zone: ["READY / MANAGING", "adjust", "Limit in the entry zone: the plan&#x27;s level was through price (or inside the stops level); stop and TP1 kept.", "from 2685.32 to 2684.64 · broker"],
  limit_zone_edge: ["READY / MANAGING", "adjust", "Limit at the zone&#x27;s near edge: the plan&#x27;s level is out of the placement band; stop and TP1 kept.", "plan 2685.32 · 0.462R away → edge 2686.02 · 0.307R away · broker"],
  zone_passed: ["NOT ENTERING", "why", "Refused: price already passed the entry zone.", "the entry zone 2684.62-2686.02 is passed · broker"],
  zone_tight: ["NOT ENTERING", "why", "Refused: zone too tight. A limit inside it keeps under half the plan&#x27;s risk.", "a limit at 2684.68 leaves 0.56 of risk to the plan&#x27;s stop, under 0.6 (0.5 x the plan&#x27;s 1.2) · broker"],
  zone_rr: ["NOT ENTERING", "why", "Refused: R:R below the minimum. A limit inside the zone pays under 1R to TP1.", "a limit at 2686.02 pays 0.869 R to the target, under 1 · broker"]
};
export const ez1Code = (code: string) => merged(clone(ez1Overview), { broker: { planner: { codes: [code], details: { [code]: EZ1_DETAILS[code] } } } });
/**
 * Three OM-LEAN fixes kept on the page as before OM-LEAN (#553 reverted): engine_off by which switch is off
 * (broker.engine.env_enabled), and an intent that sets no entry (a modify) with "—" as its Entry, not "Market (Ask)".
 */
const engineOff = (engine: any) => merged(clone(ez1Overview), { broker: { engine, planner: { codes: ["engine_off"], details: {} } } });
export const OMEGA_ENGINE_OFF_SERVER = engineOff({ env_enabled: false, enabled: true });
export const OMEGA_ENGINE_OFF_LOCAL = engineOff({ env_enabled: true, enabled: false });
export const OMEGA_MODIFY_INTENT = merged(clone(ez1Overview), { broker: { intents: [{ id: "i-modify:sl", kind: "modify_sl", side: "BUY", ticket: 4101, sl: 2681.2, created_ms: (ez1Overview as any).broker.intents[0].created_ms, status: "done" }] } });
/**
 * The Omega chart's text (owner 2026-11-23: less cosmetic text on the chart, not a new layout): the chart's overlay and
 * its one scale caption over GET /omega/api/overview (the EZ1 fixture: basis +0.42 known; then the basis unknown). The
 * lines and their labels are drawn on the canvas, which the static render has not got; test/nexus-omega-chart-text.test.mjs
 * pins those.
 */
export const OMEGA_NO_BASIS = merged(clone(ez1Overview), { signal: { feed_basis: 0, feed_basis_known: false } });
export function OmegaChartView({ d }: { d: any }) {
  const br = d?.broker?.bridge ?? {};
  return (
    <Mt5ChartCanvas tf="M15" symbol={br.symbol ?? "XAUUSD"} server={br.server ?? ""} digits={typeof br.digits === "number" ? br.digits : 2} bid={br.bid} ask={br.ask}
      signal={d?.signal ?? null} positions={Array.isArray(br.positions) ? br.positions : []} showBidAsk showPlan showPositions keyZones={[]} showKeyLevels feedBasis={knownFeedBasis(d?.signal)} limit={null} />
  );
}
const OMEGA_CHART_OLD = ["candles, PLAN lines", "(feed ", "basis (intents", "not converted (the basis is unknown)", ">feed<", "broker", "Bid", "Ask", "22 pts", "2684.64"];
const EZ1_ZONE_SHOWS = ["Entry zone", "2684.20–2685.60", "· feed scale", "zone · feed scale", "plan 2684.90", "key zone 2683.60–2686.60", "Omega limit", "not available on this page", "near edge", "2685.60", "feed · allowed", "min 1R · feed scale"];
const EZ1_NEW = ["Entry zone", "zone · feed scale", "Omega limit", "EZ1"];

/**
 * FS1, the Feature switches page (Settings › Feature switches, the owner-reviewed mockup) over GET
 * /omega/api/feature-switches: test/fixtures/nexus-fs1/*.json, the seeded answers of the real registry and store
 * (test/support/nexus-fs1-seed.mjs): the owner's (three overrides), a viewer's (read only), the veto rule's automatic
 * revert, and the POST's replies. The states: the tooltip open, saving, saved (a switch and an Omega setting), each
 * error code, the first load, a failed GET, and each confirm (normal, era, mode evidence, emergency stop, reset).
 */
const FS1_ROW = (key: string, d: any = fs1Owner) => (d as any).switches.find((r: any) => r.key === key);
export const FS1_SAVED_AT = Date.parse("2026-11-25T03:41:00Z");
const fs1Status = (key: string, s: RowStatus) => ({ d }: { d: any }) => <SwitchesView d={d} status={{ [key]: s }} />;
const fs1Unread = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 60_000 });
/** One confirm, rendered as the dialog shows it (the row as the varied body). */
const fs1Confirm = (c: (r: any) => Change) => ({ d }: { d: any }) => {
  const r = rowOf(d);
  if (!r) return <p>no row</p>;
  const t = confirmText(r, c(r));
  return <ConfirmDialog options={{ title: t.title, tone: t.tone, confirmLabel: t.confirmLabel, typed: t.typed ?? undefined, body: <ConfirmBody t={t} /> }} onDone={() => {}} />;
};
const MS_TILES_OWNER = engineTiles({ owner: true, organism: { organism: { omega: { control_mode: "active" } } }, shadow: { mode: "on" }, feedFallback: { mode: "auto" } });
const MS_TILES_VIEWER = engineTiles({ owner: false, organism: { organism: { omega: { control_mode: "killed" } } } });
const FS1_GROUPS = ["Demand and supply zones", "Plans, entries and targets", "Strategy agents and councils", "Trading-mode evidence", "Liquidity lens and calendar", "Knowledge and shadow arms", "Omega engine (owner settings)"];
const FS1_ROW_VIEW = (canControl: boolean, open = false) => ({ d }: { d: any }) => {
  const r = rowOf(d);
  return r ? <SwitchRowView r={r} canControl={canControl} open={open} onTip={() => {}} onChange={() => {}} /> : <p>no row</p>;
};

/**
 * ZN1, the Zones page (Intelligence › Zones, the owner-approved mockup) over GET /api/zones: test/fixtures/nexus-zones/
 * *.json, the seed's real zonesView answers (test/support/nexus-zones-seed.mjs): held (zone_ahead, tp and stop held by the
 * tick of 2026-11-24 07:22 UTC), clear (nothing held), empty (no table yet), off (404) and error (500), with the held
 * state's read-only GET /api/feature-switches for the holds' since and until. ZONES_OWN_TIMES and ZONES_EFFECTIVE are the
 * page's own stand-ins for fields xauusd may add to breaker.held (since, until, effective); they are not a contract.
 */
const ZH = zonesHeld as any;
const heldWith = (extra: Record<string, Record<string, unknown>>) => merged(ZH, { breaker: { held: ZH.breaker.held.map((h: any) => ({ ...h, ...(extra[h.rule] ?? {}) })) } });
export const ZONES_OWN_TIMES = heldWith({ zone_ahead: { since: "2026-11-24T08:00:00.000Z", until: "2026-12-01T08:00:00.000Z" } });
export const ZONES_EFFECTIVE = heldWith({ tp: { effective: false }, stop: { effective: true } });
const zonesUnread = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: 1, lastFail: 2, failures: 1, stale: false, intervalMs: 120_000 });
const zonesStale: Poll = { data: ZH, error: "/api/zones 500 zones_unavailable", loading: false, refresh: () => {}, lastOk: 1, lastFail: 2, failures: 4, stale: true, intervalMs: 120_000 };
const HELD_SPAN = ["since", "11-24 07:22 UTC · 14:22 GMT+7", "until", "12-01 07:22 UTC · 14:22 GMT+7"];
const ZONES_PANELS = ["Zone breaker", "Readings", "Held back", "Rule arms", "Stances", "Omega attribution"];


/**
 * H3f, the owner's correction control (test/fixtures/nexus-h3f/*.json, the seed's answers of the real Omega route and AI
 * Worker: test/support/nexus-h3f-seed.mjs). The footer slot over each feature-switch read (owner on, owner off, a
 * viewer), the chips after each 200, the popover in every state (Rate, Correct, sending, every error code, the 409 off
 * message, over 500 characters, the phone sheet), and the Call for Councils opinion cards with and without a cited ref.
 */
type H3fReply = { status: number; body: any };
const H3F_REPLIES = h3fReplies as unknown as Record<string, H3fReply>;
export const H3F_ENGINE = engineTarget((ez1Global as any).engine) as Target;
const H3F_ERRORS = Object.entries(H3F_REPLIES).filter(([, r]) => r.status !== 200 && r.status !== 409);
const replyView = (r: any) => replyOf(typeof r?.status === "number" ? r.status : 0, r?.body);
const panelOf = (draft: Draft, phase: Phase, extra: { sheet?: boolean; reply?: any } = {}) => ({ d }: { d: any }) => {
  const r = extra.reply !== undefined ? replyView(d) : null;
  const error = r?.kind === "error" ? errorOf(r.status, r.code) : null;
  return <CorrectionPanel target={H3F_ENGINE} draft={draft} phase={r?.kind === "off" ? "off" : error ? "error" : phase} error={error} sheet={extra.sheet} />;
};
const RATED: Draft = { ...emptyDraft("rate"), rating: "up" };
const CORRECTING: Draft = { tab: "correct", rating: null, category: "invalidation_too_tight", text: "The stop sat inside the noise; it belongs under the sweep low." };
const LONG: Draft = { ...CORRECTING, text: "The stop sat inside the noise of the last swing; it should sit under the sweep low, not above it. ".repeat(6).slice(0, 512) };
/** A host's footer row with the slot at its end (the render check needs markup even when the slot is empty). */
const footer = (gateBody: any, sent: any = null) => (
  <div className="flex flex-wrap items-center gap-2"><span className="eyebrow">1H room</span>
    <CorrectionFooter gate={gateOf(gateBody)} target={H3F_ENGINE} sent={sent} /></div>
);
const opinionView = (gateBody: any, i: number) => ({ d }: { d: any }) => (
  <GateOverride.Provider value={gateOf(gateBody)}><OpinionCard m={d?.messages?.[i] ?? {}} /></GateOverride.Provider>
);
export const H3F_VIEWS: Entry[] = [
  { name: "H3fFooterOwner", View: ({ d }) => footer(d), fixture: h3fOn, shows: ['aria-label="Rate / correct"', 'title="Rate / correct"', 'aria-expanded="false"', "M21 15a2 2 0 0 1-2 2H7l-4 4V5"], hides: ["Sent to the platform"] },
  { name: "H3fFooterOff", View: ({ d }) => footer(d), fixture: h3fOff, shows: ["1H room"], hides: ["Rate / correct"] },
  { name: "H3fFooterViewer", View: ({ d }) => footer(d), fixture: h3fViewer, shows: ["1H room"], hides: ["Rate / correct"] },
  { name: "H3fControlOwner", View: ({ d }) => <GateOverride.Provider value={gateOf(d)}><CorrectionControl target={H3F_ENGINE} /></GateOverride.Provider>, fixture: h3fOn, shows: ['aria-label="Rate / correct"'], hides: ['role="dialog"'] },
  { name: "H3fControlNoTarget", View: ({ d }) => <div>host<GateOverride.Provider value={gateOf(d)}><CorrectionControl target={null} /></GateOverride.Provider></div>, fixture: h3fOn, hides: ["Rate / correct"] },
  ...(["rated", "deduplicated", "price", "secret", "secret_price"] as const).map((k) => ({
    name: `H3fChips_${k}`, View: ({ d }: { d: any }) => { const r = replyView(d); return footer(h3fOn, r.kind === "sent" ? r.sent : null); }, fixture: H3F_REPLIES[k],
    shows: [k === "deduplicated" ? "Already recorded" : "Sent to the platform&#x27;s teaching record", ...(k === "price" || k === "secret_price" ? ["prices masked"] : []), ...(k === "secret" || k === "secret_price" ? ["secret removed"] : []), `title="${H3F_REPLIES[k].body.correction_id}"`],
    hides: [...(k === "deduplicated" ? ["Sent to the platform"] : ["Already recorded"]), ...(k === "rated" || k === "deduplicated" ? ["prices masked", "secret removed"] : [])]
  })),
  { name: "H3fPanelRate", View: panelOf(emptyDraft("rate"), "idle"), fixture: H3F_ENGINE, shows: ["Rate or correct this output", "nexus_engine", "ev:xauusd/engine_decisions/XAUUSD:15:1795096800000", "agent:council", "2026-11-19 14:00 UTC · 21:00 GMT+7", "Category, optional", "Send rating", 'disabled=""'], hides: ["What was wrong", 'role="alert"'] },
  { name: "H3fPanelRateUp", View: panelOf(RATED, "idle"), fixture: H3F_ENGINE, shows: ['aria-pressed="true"', "border-ok-fill/50 bg-ok-fill/14 text-ok", "Send rating"], hides: ["bull", "green"] },
  { name: "H3fPanelRateDown", View: panelOf({ ...RATED, rating: "down" }, "idle"), fixture: H3F_ENGINE, shows: ["border-off-fill/55 bg-off-fill/16"], hides: ["bear", "red-"] },
  { name: "H3fPanelCorrect", View: panelOf(CORRECTING, "idle"), fixture: H3F_ENGINE, shows: ["What was wrong", "Prices are masked as [level].", "62/500", "Rating, optional", "Send correction", "Describe the level, do not type it", "Invalidation too tight"], hides: ["Over 500 characters"] },
  { name: "H3fPanelSending", View: panelOf(RATED, "sending"), fixture: H3F_ENGINE, shows: ["Sending…", 'disabled=""'] },
  { name: "H3fPanelOver500", View: panelOf(LONG, "idle"), fixture: H3F_ENGINE, shows: ["512/500", "Over 500 characters: shorten to send.", "text-fault", 'aria-invalid="true"'] },
  { name: "H3fPanelSheet", View: panelOf({ ...CORRECTING, category: "evidence_missing", text: "" }, "idle", { sheet: true }), fixture: H3F_ENGINE, shows: ["rounded-t-[16px]", "h-[44px]", "flex-1", "Send correction"] },
  { name: "H3fPanelSheetRate", View: panelOf(RATED, "idle", { sheet: true }), fixture: H3F_ENGINE, shows: ["rounded-t-[16px]", "Send rating"] },
  { name: "H3fPanelOff", View: panelOf(emptyDraft("rate"), "idle", { reply: true }), fixture: H3F_REPLIES.disabled, shows: ["409 disabled", "Owner corrections are off. Turn them on in", 'href="/#/audit"', "Decision Journal › Corrections"], hides: ["Send rating", 'href="/#/switches"', "Master Switch"] },
  ...H3F_ERRORS.map(([k, r]) => ({
    name: `H3fError_${k}`, View: panelOf(k.includes("category") || k === "empty" || k.includes("text") || k === "body_too_large" ? CORRECTING : RATED, "idle", { reply: true }), fixture: r,
    shows: ['role="alert"', `${r.status} ${String(r.body.error).replace(/'/g, "&#x27;")}`, errorOf(r.status, r.body.error).words.replace(/'/g, "&#x27;"), ...(r.status === 429 ? ["border-late-fill/35"] : ["border-fault-fill/35"])]
  })),
  { name: "H3fCouncilOwnerCited", View: opinionView(h3fOn, 0), fixture: h3fSession, shows: ["Risk Manager", "evidence (2)", 'aria-label="Rate / correct"'] },
  { name: "H3fCouncilOwnerOwnRef", View: opinionView(h3fOn, 1), fixture: h3fSession, shows: ["Technical Analyst", "evidence (1)", 'aria-label="Rate / correct"'] },
  { name: "H3fCouncilOwnerNoCited", View: opinionView(h3fOn, 2), fixture: h3fSession, shows: ["Projection Agent", 'aria-label="Rate / correct"'], hides: ["evidence ("] },
  { name: "H3fCouncilOwnerMessage", View: opinionView(h3fOn, 3), fixture: h3fSession, shows: ["You", "Which setups were stopped"], hides: ["Rate / correct"] },
  { name: "H3fCouncilViewer", View: opinionView(h3fViewer, 0), fixture: h3fSession, shows: ["Risk Manager", "evidence (2)"], hides: ["Rate / correct"] },
  { name: "H3fCouncilOff", View: opinionView(h3fOff, 0), fixture: h3fSession, shows: ["Risk Manager"], hides: ["Rate / correct"] },
  { name: "H3fCouncilOptions", View: ({ d }) => <div>options<CorrectionFooter gate={gateOf(h3fOn)} target={councilOptionsTarget(d)} sent={null} className={ROW} /></div>, fixture: h3fSession, shows: ['aria-label="Rate / correct"', "justify-end"] },
  ...([["On", h3fOn, true], ["Viewer", h3fViewer, false], ["Off", h3fOff, false]] as const).flatMap(([k, gate, shown]) => [
    { name: `H3fRoomConclusion${k}`, View: ({ d }: { d: any }) => (
      <GateOverride.Provider value={gateOf(gate)}><ConclusionHero c={d?.room?.conclusion} title="15m War Room" waiting="No conclusion this round."
        correction={<CorrectionControl target={roomConclusionTarget(d?.room, "M15")} className={`mt-[12px] ${ROW}`} />} /></GateOverride.Provider>), fixture: h3fWar,
      shows: ["The room leans short", ...(shown ? ['aria-label="Rate / correct"'] : [])], hides: shown ? [] : ["Rate / correct"] },
    { name: `H3fRoomPosts${k}`, View: ({ d }: { d: any }) => (
      <GateOverride.Provider value={gateOf(gate)}>{[...(d?.room?.openings ?? []), ...(d?.room?.debate ?? [])].filter(Boolean).map((m: any, i: number) => (
        <Post key={i} m={m} text={m?.claim ?? m?.argument} correction={<CorrectionControl target={roomMessageTarget(m, d?.room)} />} />))}</GateOverride.Provider>), fixture: h3fWar,
      shows: ["lower high under the session open", ...(shown ? ['aria-label="Rate / correct"'] : [])], hides: shown ? [] : ["Rate / correct"] },
    { name: `H3fVerdict${k}`, View: ({ d }: { d: any }) => <GateOverride.Provider value={gateOf(gate)}><VerdictLine v={d?.verdicts?.zone_pullback} id="zone_pullback" /></GateOverride.Provider>, fixture: h3fVerdicts,
      shows: ["WF pass", ...(shown ? ['aria-label="Rate / correct"'] : [])], hides: shown ? [] : ["Rate / correct"] }
  ]),
  { name: "H3fRoomH1Conclusion", View: ({ d }) => <GateOverride.Provider value={gateOf(h3fOn)}><ConclusionHero c={d?.thread?.conclusion} title="1H War Room" waiting="No conclusion this round."
    correction={<CorrectionControl target={roomConclusionTarget(d?.thread, "H1")} className={`mt-[12px] ${ROW}`} />} /></GateOverride.Provider>, fixture: h3fH1, shows: ['aria-label="Rate / correct"'] }
];

/**
 * C5, the Position Manager lines on the Omega page (test/fixtures/nexus-pm-lines/*.json, the seed's answers of the real
 * readPositionManager, pmLineBreakerTick, setPmLine and the Omega Worker's POST route: test/support/nexus-pm-lines-seed.mjs).
 * Every state of the block: all on, one off by its breaker (owner and viewer), off by the switch only and by both (the
 * button's refusal "also off by the switch"), no closes yet, after the owner's turn-on, the AI Worker's failed read, a
 * failed GET, the confirm box, sending, and each code the POST answers. R is neutral: no bull or bear class anywhere.
 */
type PmReply = { status: number; body: any };
const PM_REPLIES = pmReplies as unknown as Record<string, PmReply>;
const pmView = (props: Partial<PmLinesProps> = {}) => ({ d }: { d: any }) => <PmLinesView d={d} canControl {...props} />;
const pmRefused = ({ d }: { d: any }) => {
  const r = replyResult(Number(d?.status) || 0, d?.body);
  return <PmLinesView d={pmOff} canControl open="pm_fast_cut" error={r.ok ? null : r.error} />;
};
const PM_NO_DIRECTION = ["text-bull", "text-bear", "emerald", "rose-"];
const PM_OFF_SINCE = "off since Mon 23 Nov 16:35 UTC · 23:35 GMT+7";
const pmUnread = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 60_000 });
export const PM_VIEWS: Entry[] = [
  { name: "PmLinesAllOn", View: pmView(), fixture: pmOn,
    shows: ["Position Manager lines", "take_profit_weakening", "@1", "Last 15", "vs hold", "Closes", "+0.31R", "+0.12R", "−0.38R", "+0.21R", "+1.12R", "−0.06R", ">23<", ">41<", "text-ok", "tp_further_key_level_beyond"],
    hides: ["Turn back on", "text-fault", "off since", "off by the", ...PM_NO_DIRECTION] },
  { name: "PmLinesBreakerOff", View: pmView(), fixture: pmOff, shows: ["pm_fast_cut", "text-fault", ">off<", "−0.29R", "−0.11R", PM_OFF_SINCE, "Turn back on"], hides: ["off by the", "Refused", ...PM_NO_DIRECTION] },
  { name: "PmLinesBreakerOffViewer", View: pmView({ canControl: false }), fixture: pmOff, shows: [PM_OFF_SINCE, ">off<"], hides: ["Turn back on", "<button"] },
  { name: "PmLinesSwitchOff", View: pmView(), fixture: pmHandOff, shows: ["tp2_target", "off by the", 'href="/#/omega/setup/switches"', "Omega › Setup › Position Manager: PM_LINES_OFF", ">switch<", PM_OFF_SINCE, "Turn back on"], hides: ["Refused", 'href="/#/switches"', ...PM_NO_DIRECTION] },
  { name: "PmLinesSwitchOffOnly", View: pmView(), fixture: { ...pmHandOff, lines: (pmHandOff as any).lines.filter((l: any) => l.id !== "pm_fast_cut") }, shows: ["off by the", 'href="/#/omega/setup/switches"'], hides: ["Turn back on", "off since", 'href="/#/switches"'] },
  { name: "PmLinesAlsoOffBySwitch", View: pmView({ open: "pm_fast_cut", error: (replyResult(PM_REPLIES.off_by_PM_LINES_OFF.status, PM_REPLIES.off_by_PM_LINES_OFF.body) as any).error }), fixture: pmHandOff,
    shows: ["Refused: off_by_PM_LINES_OFF", "also off by the", 'role="alert"', 'href="/#/omega/setup/switches"', "Confirm"], hides: ["@1 back on.", 'href="/#/switches"'] },
  { name: "PmLinesNoClosesYet", View: pmView(), fixture: pmNew, shows: ["take_profit_weakening", "—", ">0<", "text-ok"], hides: ["R<", "Turn back on", "text-fault"] },
  { name: "PmLinesAfterTurnOn", View: pmView({ done: "pm_fast_cut@1" }), fixture: pmAfterOn, shows: ["pm_fast_cut@1 back on.", "+0.31R"], hides: ["off since", "Turn back on", "text-fault"] },
  { name: "PmLinesConfirm", View: pmView({ open: "pm_fast_cut" }), fixture: pmOff, shows: ["glass-inner", "back on?", "pm_fast_cut@1", "Confirm", "Cancel", PM_OFF_SINCE], hides: ["Turn back on", "Sending…", "Refused"] },
  { name: "PmLinesSending", View: pmView({ open: "pm_fast_cut", phase: "sending" }), fixture: pmOff, shows: ["Sending…", 'disabled=""', "Cancel"], hides: ["Confirm<", "Refused"] },
  ...Object.keys(PM_REPLIES).filter((k) => k !== "ok" && k !== "off_by_PM_LINES_OFF").map((k) => ({
    name: `PmLinesRefused_${k}`, View: pmRefused, fixture: PM_REPLIES[k], shows: ["Refused: ", 'role="alert"', "Confirm", PM_OFF_SINCE], hides: ["@1 back on."]
  })),
  { name: "PmLinesRefusedNoBody", View: pmRefused, fixture: { status: 503, body: {} }, shows: ["Refused: HTTP 503", "nothing changed."] },
  { name: "PmLinesRefusedNetwork", View: ({ d }) => <PmLinesView d={pmOff} canControl open="pm_fast_cut" error={String(d?.error ?? "network")} />, fixture: { error: "network" }, shows: ["Refused: network", "no answer from Omega. Nothing changed."] },
  { name: "PmLinesOkReply", View: ({ d }) => { const r = replyResult(Number(d?.status) || 0, d?.body); return <PmLinesView d={pmAfterOn} canControl done={r.ok ? "pm_fast_cut@1" : null} />; }, fixture: PM_REPLIES.ok, shows: ["pm_fast_cut@1 back on."] },
  { name: "PmLinesReadFailed", View: pmView(), fixture: pmError, shows: ["/api/omega/position-manager read failed: D1_ERROR: the database is unavailable", "last ok"], hides: ["Last 15", "No lines yet"] },
  { name: "PmLinesNoLines", View: pmView(), fixture: { status: "ok", lines: [] }, shows: ["No lines yet", "The route sent no Position Manager lines."], hides: ["Last 15"] },
  { name: "PmLinesUnread", View: ({ d }) => <PmLinesFrame><PollError poll={pmUnread(`/api/omega/position-manager 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} /></PmLinesFrame>, fixture: { error: "internal_error" },
    shows: ["Position Manager lines", "/api/omega/position-manager 500 internal_error", "retry 60s", "Retry now"] },
  { name: "PmLinesLoading", View: () => <PmLinesLoading />, fixture: pmOn, shows: ["Position Manager lines", "animate-pulse"], hides: ["Last 15"] }
];

/**
 * F4, the Data feeds page (Live › Data feeds, #/feeds; test/fixtures/nexus-f4/*.json, the seed's answers of the real Omega
 * routes and AI Worker: test/support/nexus-f4-seed.mjs). Every state of the card: no feed bridge yet, one fresh feed
 * (owner and viewer), a stale feed whose login is sealed to an old key beside a fresh feed with its terminal down and
 * its login cleared, sending, saved, disconnected, each code the POST and DELETE answer and the page's own refusals,
 * and the disconnect's confirm box (a reason required). The feeds-only entries vary every feed path (the overview's are
 * capped). Status tones only: no bull, bear or green; no value attribute on any input; no account data.
 */
type F4Reply = { status: number; body: any };
const F4_REPLIES = f4Replies as unknown as Record<string, F4Reply>;
const esc = (t: string) => t.replace(/'/g, "&#x27;");
const f4Ui = (id: string, u: FeedUi) => ({ [id]: u });
const f4Msg = (r: any, cleared = false): FeedMsg => { const x = feedReply(Number(r?.status) || 0, r?.body); return x.ok ? (cleared ? { kind: "cleared" } : { kind: "saved", version: x.version, server: x.server }) : { kind: "error", code: x.error }; };
const feedsOnly = (base: any) => ({ d }: { d: any }) => <FeedsView d={{ ...base, broker: { ...(base as any).broker, feeds: d?.feeds }, viewer: d?.viewer }} />;
// The panel's own entry animation (framer-motion) is the only style in the markup; the browser sets it through the CSSOM.
const F4_NO_DIRECTION = ["text-bull", "text-bear", "emerald", "green", "rose-", "value=\"", "Balance", "Equity", "balance", "equity"];
const F4_FRESH_SHOWS = ["Data Feeds", "oanda", "Data feed (no trading)", ">fresh<", "synced 12s ago", ">connected<", "OANDA-Demo-1", "XAUUSD", "stored · v1", "Fri 27 Nov 04:59 UTC · 11:59 GMT+7", "ccd56eb1e2d15266", "1.9.0", "text-ok"];
const F4_ERROR_FIXTURES: [string, F4Reply, any][] = Object.entries(F4_REPLIES).filter(([, r]) => r.status !== 200).map(([k, r]) => [k, r, k === "kid_mismatch" ? f4Stale : f4Fresh]);
export const F4_VIEWS: Entry[] = [
  { name: "F4Empty", View: FeedsView, fixture: f4Empty, shows: ["Data Feeds", "No feed bridge has connected yet", "A feed bridge shows here after its first sync from the VPS.", "owner"], hides: ["Save feed login", "<form", ...F4_NO_DIRECTION] },
  { name: "F4Fresh", View: FeedsView, fixture: f4Fresh,
    shows: [...F4_FRESH_SHOWS, "owner", "Feed login · data only", "Save feed login", ">Disconnect<", 'type="password"', 'autoComplete="new-password"', 'name="login"', 'name="server"', 'placeholder="OANDA-Demo-1"'],
    hides: ["Login sealed to an old key", "Refused", "read only", ...F4_NO_DIRECTION] },
  { name: "F4FreshFeeds", View: feedsOnly(f4Fresh), fixture: { feeds: (f4Fresh as any).broker.feeds, viewer: (f4Fresh as any).viewer }, shows: [...F4_FRESH_SHOWS, "Save feed login"] },
  { name: "F4Viewer", View: FeedsView, fixture: f4Viewer, shows: [...F4_FRESH_SHOWS, "read only"], hides: ["<form", "<input", "<button", "Save feed login", "Disconnect", "Feed login", ...F4_NO_DIRECTION] },
  { name: "F4StaleOldKey", View: FeedsView, fixture: f4Stale,
    shows: [">stale<", "last sync 6 min ago", "Login sealed to an old key", "The feed gets no login until it is entered again.", "stored to an old key · v1", "text-late", "border-late-fill/35", "97f95ff94b0dbbdc",
      "backup", "synced 10s ago", ">not connected<", "text-fault", "disconnected · v1", "Fri 27 Nov 05:06 UTC · 12:06 GMT+7", "Backup-Demo"],
    hides: ["Refused", ...F4_NO_DIRECTION] },
  { name: "F4StaleFeeds", View: feedsOnly(f4Stale), fixture: { feeds: (f4Stale as any).broker.feeds, viewer: (f4Stale as any).viewer }, shows: ["Login sealed to an old key", ">stale<"] },
  { name: "F4StaleViewer", View: ({ d }) => <FeedsView d={{ ...d, viewer: (f4Viewer as any).viewer }} />, fixture: f4Stale, shows: ["Login sealed to an old key", "read only"], hides: ["<form", "<button"] },
  { name: "F4Sending", View: ({ d }) => <FeedsView d={d} ui={f4Ui("oanda", { phase: "sending" })} />, fixture: f4Fresh, shows: ["Encrypting…", 'disabled=""'], hides: ["Save feed login", "Refused"] },
  { name: "F4Saved", View: ({ d }) => <FeedsView d={f4Fresh} ui={f4Ui("oanda", { msg: f4Msg(d) })} />, fixture: F4_REPLIES.stored, shows: [esc("Saved v1 for OANDA-Demo-1; applied at the feed's next sync.")], hides: ["Refused"] },
  { name: "F4Cleared", View: ({ d }) => <FeedsView d={f4Stale} ui={f4Ui("backup", { msg: f4Msg(d, true) })} />, fixture: F4_REPLIES.cleared, shows: ["Disconnected; the feed gets no login from its next sync."], hides: ["Refused"] },
  ...F4_ERROR_FIXTURES.map(([k, r, base]) => {
    const code = String(r.body.error);
    return { name: `F4Error_${k}`, View: ({ d }: { d: any }) => <FeedsView d={base} ui={f4Ui("oanda", { msg: f4Msg(d) })} />, fixture: r,
      shows: ['role="alert"', `Refused: ${esc(code)}`, esc(feedErrorWords(code)), "text-fault",
        ...(k === "feed_bridge_not_seen" ? ["The feed bridge has not synced yet. Start it on the VPS first, then retry."] : []),
        ...(k === "kid_mismatch" ? [esc("The feed's key changed. Reload the page and retry.")] : [])], hides: ["Saved v"] };
  }),
  ...LOCAL_ERRORS.map((code) => ({ name: `F4Local_${code}`, View: ({ d }: { d: any }) => <FeedsView d={f4Fresh} ui={f4Ui("oanda", { msg: { kind: "error", code: String(d?.error ?? code) } })} />, fixture: { error: code },
    shows: ['role="alert"', `Refused: ${code}`, esc(feedErrorWords(code))] })),
  { name: "F4RefusedNoBody", View: ({ d }) => <FeedsView d={f4Fresh} ui={f4Ui("oanda", { msg: f4Msg(d) })} />, fixture: { status: 503, body: {} }, shows: ["Refused: HTTP 503", "Nothing changed."] },
  { name: "F4ViewerMessage", View: ({ d }) => <FeedsView d={f4Viewer} ui={f4Ui("oanda", { msg: f4Msg(d) })} />, fixture: F4_REPLIES.forbidden, shows: ["Refused: forbidden", "A person makes this change, never a service token."], hides: ["<form"] },
  { name: "F4DisconnectDialog", View: ({ d }) => <DisconnectDialog feed={{ bridge_id: typeof d?.bridge_id === "string" ? d.bridge_id : "oanda" }} onDone={() => {}} />, fixture: { bridge_id: "oanda" },
    shows: ["Disconnect the oanda feed?", "Reason (required)", 'aria-required="true"', 'placeholder="e.g. rotate the feed login"', 'disabled=""', ">Disconnect<", "border-fault-fill/40", "Trading is not affected: this is a data feed."], hides: ["Type the key to confirm"] }
];

/**
 * OS1, three backend fields shown (test/fixtures/nexus-os1/*.json, the seed's answers of the real Omega routes and AI
 * Worker: test/support/nexus-os1-seed.mjs). The Omega page's Broker connection card: the server check in each status
 * (none, pending, ok, disconnected, not_seen with a hyphen or a space for the hint, not_seen with no hint, a viewer); the
 * Save's answer with and without the near-match warning; the Last recovery card's hold with and without its cause, and a
 * plain dispatch. The Data feeds card: a feed whose bars stopped, one that never sent a bar, one with a fresh bar (owner
 * and viewer). Each view is framed by its card's title, so a state that shows nothing still renders. Status tones only.
 */
const OS1_NO_DIRECTION = ["text-bull", "text-bear", "emerald", "green", "rose-", "dangerouslySetInnerHTML"];
const OS1_REPLIES = os1Replies as unknown as Record<string, { status: number; body: any }>;
const os1Check = ({ d }: { d: any }) => <section><h2>Broker connection</h2><ServerCheckLine sc={serverCheckOf(d)} /></section>;
const os1Saved = ({ d }: { d: any }) => <section><h2>Broker connection</h2><ConnectionMessage msg={savedMsg(d?.body)} /></section>;
const os1Held = ({ d }: { d: any }) => { const h = recoveryHeldOf(d); return <section><h4>Last recovery</h4><RecoveryHeldChip held={h} /><RecoveryHeldLine held={h} /></section>; };
const os1FeedsOnly = (base: any) => ({ d }: { d: any }) => <FeedsView d={{ ...base, broker: { ...(base as any).broker, feeds: d?.feeds }, viewer: d?.viewer }} />;
const OS1_HELD_HINT = esc(RECOVERY_HELD_HINT), OS1_CHECK_HINT = esc(SERVER_CHECK_HINT);
const os1Exact = (name: string) => `<code class="mono whitespace-pre rounded-sm border border-white/10 bg-black/30 px-1 text-[11.5px] text-slate-100">${name}</code>`;
export const OS1_VIEWS: Entry[] = [
  { name: "OS1ServerCheckNone", View: os1Check, fixture: f4Fresh, shows: ["Broker connection"], hides: ["Server check", "chip"] },
  { name: "OS1ServerCheckPending", View: os1Check, fixture: os1Pending, shows: ["Server check", ">checking server<", "text-late", OS1_CHECK_HINT, esc("Waiting for the terminal's first login on this name.")], hides: ["did you mean", "Check spaces", "text-fault", ...OS1_NO_DIRECTION] },
  { name: "OS1ServerCheckOk", View: os1Check, fixture: os1Ok, shows: [">server seen<", "text-ok", "Logged in on the exact stored server name."], hides: ["did you mean", "text-late", "text-fault", ...OS1_NO_DIRECTION] },
  { name: "OS1ServerCheckDisconnected", View: os1Check, fixture: os1Disconnected, shows: [">disconnected<", "text-off", "Logged in on this name before; not connected now."], hides: ["did you mean", "Check", "check the", "exactly", "text-fault", ...OS1_NO_DIRECTION] },
  { name: "OS1ServerCheckNotSeen", View: os1Check, fixture: os1NotSeen,
    shows: [">server not seen<", "text-fault", esc("The terminal has not logged into a server named exactly 'Placeholder-Live-2'. Check spaces, hyphens and case, then enter the connection again."), `did you mean ${os1Exact("Placeholder-Live 2")}?`], hides: OS1_NO_DIRECTION },
  { name: "OS1ServerCheckNotSeenSpace", View: os1Check, fixture: os1NotSeenSpace, shows: [esc("named exactly 'Placeholder-Live2'"), `did you mean ${os1Exact("Placeholder-Live 2")}?`] },
  { name: "OS1ServerCheckNotSeenPlain", View: os1Check, fixture: os1NotSeenPlain, shows: [">server not seen<", esc("named exactly 'Other-Server'")], hides: ["did you mean"] },
  { name: "OS1ServerCheckNotSeenViewer", View: os1Check, fixture: os1NotSeenViewer, shows: [">server not seen<", `did you mean ${os1Exact("Placeholder-Live 2")}?`], hides: ["<button", "<form", "<input"] },
  { name: "OS1ServerCheckExactHint", View: os1Check, fixture: merged(os1NotSeen, { broker: { server_check: { did_you_mean: " placeholder_LIVE 2" } } }), shows: [`did you mean ${os1Exact(" placeholder_LIVE 2")}?`] },
  { name: "OS1ServerCheckUnknown", View: os1Check, fixture: merged(os1Ok, { broker: { server_check: { status: "later" } } }), shows: ["Broker connection"], hides: ["Server check"] },
  { name: "OS1SaveNearMatch", View: os1Saved, fixture: OS1_REPLIES.near_match,
    shows: ["Saved v1 for Placeholder-Live-2; applied at next bridge sync.", "text-ok", "text-late", esc("A server named 'Placeholder-Live 2' was seen before; the name entered is 'Placeholder-Live-2'. Saved as entered."), `did you mean ${os1Exact("Placeholder-Live 2")}?`],
    hides: ["Refused", ...OS1_NO_DIRECTION] },
  { name: "OS1SaveNearMatchSpace", View: os1Saved, fixture: OS1_REPLIES.near_match_space, shows: ["Saved v1 for Placeholder-Live2; applied at next bridge sync.", esc("the name entered is 'Placeholder-Live2'"), `did you mean ${os1Exact("Placeholder-Live 2")}?`] },
  { name: "OS1SaveNoWarning", View: os1Saved, fixture: OS1_REPLIES.saved, shows: ["Saved v1 for Placeholder-Live 2; applied at next bridge sync.", "text-ok"], hides: ["did you mean", "text-late", "Saved as entered"] },
  { name: "OS1RecoveryHeldCause", View: os1Held, fixture: os1NotSeen,
    shows: [">recovery held<", "text-late", OS1_HELD_HINT, "border-late-fill/35", esc("3 terminal restarts did not reconnect: the terminal has not logged into a server named exactly 'Placeholder-Live-2'."),
      "3 dispatches · connection v1 · server not seen · since Fri 27 Nov 04:51 UTC · 11:51 GMT+7"], hides: OS1_NO_DIRECTION },
  { name: "OS1RecoveryHeldNoCause", View: os1Held, fixture: os1Disconnected, shows: [">recovery held<", "3 terminal restarts did not reconnect; no more restarts until the connection is entered again or the terminal is healthy again.", "3 dispatches · connection v1 · since Fri 27 Nov 04:51 UTC · 11:51 GMT+7"], hides: ["server not seen"] },
  { name: "OS1RecoveryDispatched", View: os1Held, fixture: os1NotSeenSpace, shows: ["Last recovery"], hides: ["recovery held", "dispatches"] },
  { name: "OS1RecoveryNone", View: os1Held, fixture: os1Ok, shows: ["Last recovery"], hides: ["recovery held"] },
  { name: "OS1FeedsStale", View: FeedsView, fixture: os1Feeds,
    shows: ["Bars stopped", esc(BARS_STOPPED_HINT), "Last bar 21 min ago, while the feed keeps syncing.", "Re-enter the feed login below.", "text-late", "border-late-fill/35", ">Last bar<", ">21 min ago<", ">2 min ago<", ">—<", "Save feed login"],
    hides: [">0 s<", ">0s ago<", ...OS1_NO_DIRECTION] },
  { name: "OS1FeedsStaleFeeds", View: os1FeedsOnly(os1Feeds), fixture: { feeds: (os1Feeds as any).broker.feeds, viewer: (os1Feeds as any).viewer }, shows: ["Bars stopped", "Re-enter the feed login below."] },
  { name: "OS1FeedsStaleViewer", View: FeedsView, fixture: os1FeedsViewer, shows: ["Bars stopped", "Last bar 21 min ago, while the feed keeps syncing.", "Re-enter the feed login.", "read only"], hides: ["login below", "<form", "<button", "<input", ...OS1_NO_DIRECTION] }
];

// CF2, the Call for Councils page (test/fixtures/nexus-cf2/*.json: test/support/nexus-cf2-seed.mjs over #677's and #680's
// real code; CFC_MODE on, with the council-decided sessions run in auto).
export const CF2_NOW = Date.parse("2026-11-28T14:48:00Z");
const CF2_ARCHIVE = archiveOf(cf2Archive);
const CF2_ACTIVE = archiveOf(cf2ArchiveActive), CF2_ENDED = archiveOf(cf2ArchiveEnded);
const CF2_REPLIES = cf2Replies as unknown as Record<string, { status: number; body: any }>;
const CF2_OWNER = { canControl: true, on: true, show: true };
const CF2_VIEWER = { canControl: false, on: true, show: false };
const cf2Sug = (canControl: boolean, sessionsOn = true) => ({ d }: { d: any }) => <SuggestionsView sug={suggestionsOf(d, CF2_NOW)} archive={CF2_ARCHIVE} now={CF2_NOW} canControl={canControl} sessionsOn={sessionsOn} />;
const cf2Card = (key: string, decision: Decision = "approve") => ({ d }: { d: any }) => {
  const sug = suggestionsOf(cf2Suggestions, CF2_NOW).open[1];
  const r = decideResult(d?.status ?? null, d?.body ?? null, decision, CF2_NOW);
  return <SuggestionCard s={r.suggestion && key !== "session_refused" ? r.suggestion : sug} now={CF2_NOW} canControl state={{ result: r, decision }} />;
};
const cf2Detail = (gate: any, canControl: boolean, actions: any = {}) => ({ d }: { d: any }) => {
  const chain = chainFor(CF2_ARCHIVE, { sessionId: d?.session?.id ?? null });
  const det = detailOf(d?.session, chain);
  return <GateOverride.Provider value={gate}>{det ? <SessionDetailView d={det} chain={chain} now={CF2_NOW} canControl={canControl} enabled actions={actions} /> : <span>no session</span>}</GateOverride.Provider>;
};
const CF2_ACTIONS = { onAccept: () => {}, onVeto: () => {}, onClose: () => {}, onReopen: () => {} };
const cf2Active = (ui: any = {}) => ({ d }: { d: any }) => <ArchiveView active={archiveOf(d)} ended={CF2_ENDED} now={CF2_NOW} ui={ui} />;
const cf2Ended = (ui: any = {}) => ({ d }: { d: any }) => <ArchiveView active={CF2_ACTIVE} ended={archiveOf(d)} now={CF2_NOW} ui={{ open: true, ...ui }} />;
const CF2_DECIDE_SHOWS: Record<string, string[]> = {
  already_decided: ["409 already_decided", "It was decided before yours arrived.", 'role="status"', ">rejected<"],
  expired: ["409 expired", "It expired before yours arrived.", ">expired<", "expired, not decided"],
  session_refused: ["409 session_refused", "The session did not start: council sessions are off", "Try again", 'role="alert"'],
  not_found: ["404 not_found", "no longer on the server"], bad_request: ["400 bad_request", "a Nexus bug, not yours"],
  owner_only: ["403 owner_only", "Only the owner decides."], same_origin_only: ["403 same_origin_only", "not sent from this page"]
};
const CF2_SUMMARY = "Archive: 5 expired · 2 closed · 1 aborted · 1 refused · 1 rejected · 1 vetoed";
export const CF2_VIEWS: Entry[] = [
  { name: "Cf2SuggestionsOwner", View: cf2Sug(true), fixture: cf2Suggestions,
    shows: ["Open", "soonest expiry first", "execution:recoveries", "expiring", "expires in 42m", "15:30 UTC · 22:30 GMT+7", "expires in 3h 12m", "expires in 11h 05m", "Approve", "Reject", "Evidence", "border-late-fill/30", "bg-late-fill",
      "Recent", "strategy:zone_pullback@intraday|normal-trending", ">veto_window<", ">awaiting pick<", "Recent: 5 expired · 1 aborted · 1 refused · 1 rejected · 1 vetoed"], hides: ["Accept", "example.com", "Open a session on", "Build the evidence pack", "Approve is off"] },
  { name: "Cf2SuggestionsViewer", View: cf2Sug(false), fixture: cf2Suggestions, shows: ["expires in 42m", "only the owner approves or rejects"], hides: [">Approve<", ">Reject<"] },
  { name: "Cf2SuggestionsAuto", View: cf2Sug(true), fixture: cf2SuggestionsAuto, shows: [">Approve<", ">Reject<", "expires in 42m"], hides: ["Approve is off"] },
  { name: "Cf2SuggestionsEmpty", View: cf2Sug(true), fixture: cf2SuggestionsEmpty, shows: ["0 open suggestions", "The flags run once an hour while the market is open.", "No recent topic needs anyone now."] },
  { name: "Cf2SuggestionsOff", View: cf2Sug(true, false), fixture: cf2SuggestionsOff, shows: ["CFC_MODE off", "No new suggestions and no sessions. The archive stays readable.", "expires in 42m", "Approve is off while sessions are off.", 'title="Sessions are off: an approval cannot open a session"', ">Reject<"] },
  { name: "Cf2CardSending", View: ({ d }) => { const x = suggestionsOf(d, CF2_NOW).open[2]; return x ? <SuggestionCard s={x} now={CF2_NOW} canControl state={{ sending: "approve" }} /> : <span>none</span>; }, fixture: cf2Suggestions, shows: ["Approving", 'aria-busy="true"', 'disabled=""', "engine:model"] },
  { name: "Cf2CardApproved", View: ({ d }) => { const x = suggestionsOf(d, CF2_NOW).recent.find((y) => y.status === "approved"); return x ? <SuggestionCard s={x} now={CF2_NOW} canControl /> : <span>none</span>; }, fixture: cf2Suggestions, shows: [">approved<", "approved by owner", "Open session"], hides: [">Approve<"] },
  { name: "Cf2CardRejected", View: ({ d }) => { const x = suggestionsOf(d, CF2_NOW).recent.find((y) => y.status === "rejected"); return x ? <SuggestionCard s={x} now={CF2_NOW} canControl /> : <span>none</span>; }, fixture: cf2Suggestions, shows: [">rejected<", "rejected by owner", "No session opened.", "27 Nov 06:40 UTC · 13:40 GMT+7"] },
  { name: "Cf2CardExpired", View: ({ d }) => { const x = suggestionsOf(d, CF2_NOW).recent.find((y) => y.status === "expired"); return x ? <SuggestionCard s={x} now={CF2_NOW} canControl /> : <span>none</span>; }, fixture: cf2Suggestions, shows: [">expired<", "expired, not decided"], hides: [">Approve<", "expires in"] },
  ...Object.keys(CF2_DECIDE_SHOWS).map((k) => ({ name: `Cf2Decide_${k}`, View: cf2Card(k), fixture: CF2_REPLIES[k], shows: CF2_DECIDE_SHOWS[k] })),
  { name: "Cf2SessionsOwner", View: ({ d }) => <SessionsView sessions={sessionsOf(d, CF2_NOW)} archive={CF2_ARCHIVE} now={CF2_NOW} details={{ [(cf2Running as any).session.id]: detailOf((cf2Running as any).session) }} />, fixture: cf2Sessions,
    shows: ["Running", "running", "responses", "9/16 calls", "Risk Manager", "responded", "Camarilla Levels (Multi-Timeframe)", "waiting", "not yet", "awaiting pick", "Waiting for the owner&#x27;s pick: no quorum (2 of 5 spoke)", "Ended", ">decided<", ">aborted<", ">closed<", "council", "4 agree", "1 change",
      "Raise the intraday reward floor", "Skip the first London hour after a range night", "veto 22m", "the daily council budget is used up"], hides: ["example.com", "Accept"] },
  { name: "Cf2SessionsAuto", View: ({ d }) => <SessionsView sessions={sessionsOf(d, CF2_NOW)} archive={CF2_ARCHIVE} now={CF2_NOW} />, fixture: cf2SessionsAuto, shows: ["Running", "Ended", "veto 22m"] },
  { name: "Cf2SessionsOff", View: ({ d }) => <SessionsView sessions={sessionsOf(d, CF2_NOW)} archive={null} now={CF2_NOW} />, fixture: cf2SessionsOff, shows: ["Running", "Ended", ">closed<"] },
  { name: "Cf2DetailDecided", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2Decided,
    shows: ["Options the council weighed", "council&#x27;s pick", "decided by", "Decided by council", "quorum · 6 spoke · needs 4", "raise_rrr: 4 of 6 seats support (needs 4); the knob is inside its bounds", "Raise the intraday reward floor", "decision.min_rrr.intraday: 1.5 → 1.7 R", "knob change · shadow test first", "no change",
      "4 agree · 1 change · 1 disagree · 0 abstain", 'role="img"', "Seat votes", "Opening opinions", "Responses to each other", "Re-open with fresh evidence", ">shadow<", "next shadow", 'aria-label="Rate / correct"'],
    hides: [">Accept<", ">Close<", ">Veto<", "Write to the agents", "Waiting for the owner"] },
  { name: "Cf2DetailViewer", View: cf2Detail(CF2_VIEWER, false, CF2_ACTIONS), fixture: cf2Decided, shows: ["council&#x27;s pick", "Seat votes", "Decided by council"], hides: ["Re-open", "Rate / correct", "Write to the agents", ">Accept<"] },
  { name: "Cf2DetailPick", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2Pick,
    shows: ["awaiting pick", "Waiting for the owner&#x27;s pick.", "Skip the first New York hour", "Ask more reward intraday", ">Accept<", "The owner picks one; the session ends with it.", ">Close<", "Write to the agents"], hides: ["&#x27;s pick<", "Decided by council", ">Veto<"] },
  { name: "Cf2DetailPickViewer", View: cf2Detail(CF2_VIEWER, false, CF2_ACTIONS), fixture: cf2Pick, shows: ["Waiting for the owner&#x27;s pick.", "Skip the first New York hour"], hides: [">Accept<", ">Close<"] },
  { name: "Cf2DetailNoQuorum", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2NoQuorum, shows: ["Waiting for the owner&#x27;s pick: no quorum (2 of 5 spoke).", ">Accept<", "Widen the intraday stop after a range night"], hides: ["Decided by council"] },
  { name: "Cf2DetailVeto", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2Veto,
    shows: [">veto_window<", "next owner", "veto ends in 22m · 15:10 UTC · 22:10 GMT+7", "It is handed to the platform at 15:10 UTC · 22:10 GMT+7 unless the owner vetoes it.", ">Veto<", "btn-danger", "Decided by council", "task: 4 of 4 seats support (needs 3); the task has a spec", "council&#x27;s pick"], hides: [">Accept<", ">Close<"] },
  { name: "Cf2DetailVetoViewer", View: cf2Detail(CF2_VIEWER, false, CF2_ACTIONS), fixture: cf2Veto, shows: ["veto ends in 22m", "unless the owner vetoes it"], hides: [">Veto<"] },
  { name: "Cf2DetailVetoed", View: cf2Detail(CF2_OWNER, true, { ...CF2_ACTIONS, notice: "Vetoed. The council&apos;s task is not handed off." }), fixture: cf2Veto, shows: ['role="status"', "Vetoed."] },
  { name: "Cf2DetailRunning", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2Running, shows: ["running", "responses", ">Close<", "Write to the agents", "Send"], hides: ["Options the council weighed", "&#x27;s pick", ">Veto<"] },
  { name: "Cf2DetailReopened", View: cf2Detail(CF2_OWNER, true, CF2_ACTIONS), fixture: cf2Reopened, shows: [">closed<", "reopened as", "by owner"], hides: ["example.com"] },
  { name: "Cf2ArchiveActive", View: cf2Active(), fixture: cf2ArchiveActive,
    shows: ["Needs someone", "9 of 9", "Needs you", "In progress", "strategy:zone_pullback@intraday|normal-trending", "in_progress", ">shadow<", ">veto_window<", "veto ends in 22m", "decision.min_rrr.intraday 1.5 → 1.7", "owner", "platform", 'aria-expanded="false"', CF2_SUMMARY],
    hides: ["data:market_feed", "out_of_scope", "Load more", 'id="cfc-archive-list"', "in the last"] },
  { name: "Cf2ArchiveOpen", View: cf2Ended(), fixture: cf2ArchiveEnded,
    shows: ['aria-expanded="true"', "11 of 11 ended", "data:market_feed", "expired at 12:30 UTC · 19:30 GMT+7", "rejected at 27 Nov 06:40 UTC · 13:40 GMT+7", 'data-line="one"', "out_of_scope", ">refused<", ">vetoed<", "free:zone-pullback-exits-review", "Status", ">all<"], hides: ["Load more", "example.com"] },
  { name: "Cf2ArchiveOpenExpired", View: cf2Ended({ filter: "expired" }), fixture: cf2ArchiveEndedExpired, shows: ["5 of 5 expired", "seat:risk@15"], hides: ["out_of_scope", "risk:london"] },
  { name: "Cf2ArchivePage1", View: cf2Ended(), fixture: cf2ArchiveEndedPage1, shows: ["Load more", "4 of 11 loaded", CF2_SUMMARY], hides: ["in the last"] },
  { name: "Cf2ArchiveEmpty", View: ({ d }) => <ArchiveView active={archiveOf(d)} ended={null} now={CF2_NOW} />, fixture: cf2ArchiveEmpty, shows: ["0 chains", "A chain starts when a suggestion is approved, rejected or expires."] },
  { name: "Cf2ArchiveOff", View: cf2Active(), fixture: cf2ArchiveOff, shows: ["Needs someone", "Archive: 5 expired"] },
  { name: "Cf2Archive404", View: ({ d }) => <ArchiveUnread poll={unread(`/api/council/archive 404 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "Not found" }, shows: ["/api/council/archive 404 Not found", "The archive is not on this Worker yet."] },
  { name: "Cf2Archive503", View: ({ d }) => <ArchiveUnread poll={unread(`/api/council/archive 503 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "unavailable" }, shows: ["/api/council/archive 503", ">error<"] },
  { name: "Cf2HeaderOwner", View: ({ d }) => <CouncilHeader mode={d?.mode ?? null} sessions={sessionsOf(d, CF2_NOW)} canControl />, fixture: cf2Sessions, shows: ["CFC_MODE on", "the owner approves each topic and picks each session&#x27;s option", "sessions on", "3/4 today", "Turn off"] },
  { name: "Cf2HeaderAuto", View: ({ d }) => <CouncilHeader mode={d?.mode ?? null} sessions={sessionsOf(d, CF2_NOW)} canControl />, fixture: cf2SessionsAuto, shows: ["CFC_MODE auto", "the council picks an option by itself once at least 4 seats spoke"] },
  { name: "Cf2HeaderViewer", View: ({ d }) => <CouncilHeader mode={d?.mode ?? null} sessions={sessionsOf(d, CF2_NOW)} canControl={false} />, fixture: cf2Sessions, shows: ["sessions on", "the owner approves"], hides: ["Turn off", "Turn on"] },
  // A page's own switch card (owner 2026-12-11): Councils' CFC_MODE, the same row, confirm and write as Master Switch had.
  { name: "SwitchCardCouncilsOwner", View: ({ d }) => <SwitchCard page="councils" id="cfc-switches" title="Switch" fs={d} />, fixture: fs1Owner,
    shows: ['data-switch-card="CFC_MODE"', "Call for Councils", "CFC_MODE", ">suggest<", 'aria-pressed="true"', "override", 'aria-label="Reset to config: CFC_MODE"'], hides: ["switches not read", "ZONE_PRIORITY"] },
  { name: "SwitchCardCouncilsViewer", View: ({ d }) => <SwitchCardView d={d} keys={["CFC_MODE"]} title="Switch" />, fixture: fs1Viewer,
    shows: ['data-switch-card="CFC_MODE"', "CFC_MODE", "read only"], hides: ["aria-pressed", "Reset to"] },
  { name: "SwitchCardJournalOwner", View: ({ d }) => <SwitchCard page="audit" id="journal-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['data-switch-card="OWNER_CORRECTIONS"', "OWNER_CORRECTIONS"], hides: ["switches not read", "not a switch yet", "METRIC_REBUTTAL"] },
  { name: "SwitchCardOmegaEntry", View: ({ d }) => <SwitchCard page="omega" card="Entry orders" id="omega-entry-switches" title="Entry orders" fs={d} />, fixture: fs1Owner,
    shows: ['data-switch-card="limit_first,limit_first_conf,limit_supersede,LIMIT_FIRST_DISCIPLINE_MODE"', "Entry orders", ">limit_first<", ">LIMIT_FIRST_DISCIPLINE_MODE<"], hides: ["switches not read", "not a switch yet", ">change_thresholds<"] },
  { name: "SwitchCardOmegaPm", View: ({ d }) => <SwitchCard page="omega" card="Position Manager" id="omega-pm-switches" title="Position Manager" fs={d} />, fixture: fs1Owner,
    shows: ['data-switch-card="profit_lock_gate,change_thresholds,pm_fast_1m,reentry_1m,cd_gate,zone_mgmt,zone_sd,PM_LINES_OFF,PM_REFUSAL_THROTTLE_MODE"', "Position Manager", ">PM_LINES_OFF<", ">zone_sd<"], hides: ["switches not read", "not a switch yet", ">limit_first<"] },
  { name: "GatingSetupOwner", View: ({ d }) => <GatingView d={GM} canControl initial={{ page: "setup", fs: d }} />, fixture: fs1Owner,
    shows: ['id="gating-tab-setup" aria-selected="true"', "Gate switches", 'data-switch-card="PRE_COUNCIL_GATES_MODE,COUNCIL_CONF_RETRY', ">GRID_ADAPT_MODE<", ">STRATEGY_VETOES_OFF<"], hides: ["Thresholds for", "Pipeline<span", "switches not read", "not a switch yet"] },
  { name: "GatingSetupViewer", View: ({ d }) => <GatingView d={GM} canControl={false} initial={{ page: "setup", fs: d }} />, fixture: fs1Viewer,
    shows: ["Gate switches", "read only", ">TP1_MIN_R<"], hides: ['role="switch"', "Thresholds for"] },
  { name: "GatingPipelineTabs", View: () => <GatingView d={GM} canControl />, fixture: {},
    shows: ['id="gating-tab-pipeline" aria-selected="true"', 'id="gating-tab-setup" aria-selected="false"', "Thresholds for"], hides: ["Gate switches", "data-switch-card"] },
  { name: "SwitchCardTaOwner", View: ({ d }) => <SwitchCard page="technical-analysis" id="ta-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['data-switch-card="TECH_CONFLUENCE_MODE,TC_CONF_DROP_MODE,TC_KEY_LEVEL_MODE,TC_STRATEGY_MODE,TC_PM_MODE"', ">TECH_CONFLUENCE_MODE<", ">TC_PM_MODE<"], hides: ["switches not read", "not a switch yet"] },
  { name: "SwitchCardUnread", View: () => <SwitchCardView d={null} keys={["CFC_MODE"]} />, fixture: {}, shows: ["switches not read"], hides: [">CFC_MODE<"] },
  { name: "SwitchCardMissing", View: ({ d }) => <SwitchCardView d={d} keys={["NOT_A_SWITCH"]} />, fixture: fs1Owner, shows: ["not a switch yet"] },
  { name: "Cf2HeaderOff", View: ({ d }) => <CouncilHeader mode={d?.mode ?? null} sessions={sessionsOf(d, CF2_NOW)} canControl />, fixture: cf2SessionsOff, shows: ["CFC_MODE off", "sessions off", "Turn on", 'disabled=""'] },
  { name: "Cf2Tabs", View: ({ d }) => <Tabs tab="archive" open={suggestionsOf(d, CF2_NOW).open.length} running={1} />, fixture: cf2Suggestions, shows: ["Suggestions", "Sessions", "Archive", 'aria-current="page"', ">3<"] },
  { name: "Cf2ConfirmApprove", View: ({ d }) => <ConfirmDialog options={{ title: "Approve this topic?", body: <span className="mono">{d?.topic ?? "—"}</span>, confirmLabel: "Approve", tone: "ok" }} onDone={() => {}} />, fixture: { topic: "strategy:zone_pullback:exits" }, shows: ["Approve this topic?", "border-ok-fill/40", "Approve", "Cancel"] },
  { name: "Cf2ConfirmReject", View: ({ d }) => <ConfirmDialog options={{ title: "Reject this topic?", body: <span className="mono">{d?.topic ?? "—"}</span>, confirmLabel: "Reject", tone: "late" }} onDone={() => {}} />, fixture: { topic: "strategy:zone_pullback:exits" }, shows: ["Reject this topic?", "border-late-fill/40", "Reject"], hides: ["confirm-reason"] },
  { name: "Cf2ConfirmAccept", View: ({ d }) => <ConfirmDialog options={{ title: `Accept "${d?.title ?? "—"}"?`, body: "The session ends with this pick.", confirmLabel: "Accept", tone: "ok" }} onDone={() => {}} />, fixture: { title: "Skip the first New York hour" }, shows: ["Accept &quot;Skip the first New York hour&quot;?", "border-ok-fill/40", ">Accept<"] },
  { name: "Cf2ConfirmVeto", View: ({ d }) => <ConfirmDialog options={{ title: "Veto the council's task?", body: <span>{d?.title ?? "—"}</span>, confirmLabel: "Veto", tone: "fault" }} onDone={() => {}} />, fixture: { title: "Place the entry limit 0.1 ATR inside the zone" }, shows: ["Veto the council&#x27;s task?", "border-fault-fill/40", ">Veto<"] }
];

// MR1, the Model router card (test/fixtures/nexus-mr1/*.json: test/support/nexus-mr1-seed.mjs over CL1 PR2's readModelRouter).
/** A poll of the card's read: live (a good read just now) unless `over` says otherwise. */
export const mr1Poll = (over: Partial<Poll> = {}): Poll => ({ data: {}, error: null, loading: false, refresh: () => {}, lastOk: localNow(), lastFail: null, failures: 0, stale: false, intervalMs: 60_000, ...over });
export const mr1View = (http = 200, opts: { open?: string; group?: GroupKey } = {}) => ({ d }: { d: any }) =>
  <ModelRouterPanel state={routerStateOf({ answer: { http, body: d }, error: null })} poll={mr1Poll()} initialOpen={opts.open ?? null} initialGroup={opts.group ?? null} />;
export const MR1_ERROR = "/api/model-router 502 proxy_failed";
export const mr1ErrorView = ({ d }: { d: any }) => {
  const error = `/api/model-router 502${typeof d?.error === "string" ? ` ${d.error}` : ""}`;
  return <ModelRouterPanel state={routerStateOf({ answer: null, error })} poll={mr1Poll({ data: null, error, lastOk: null, lastFail: 1, failures: 1 })} />;
};
const MR1_NO_DATA = ["no data yet"];
const MR1_NO_GREEN = ["text-bull", "fill-bull-fill", "bg-bull-fill"];
export const MR1_VIEWS: Entry[] = [
  { name: "Mr1NotServed404", View: mr1View(404), fixture: mr1NotFound, shows: [...MR1_NO_DATA, "No router data yet", "GET /api/model-router"], hides: ["Beam", "USD", "rollback"] },
  { name: "Mr1Empty", View: mr1View(), fixture: mr1Empty, shows: [...MR1_NO_DATA, "No routed calls yet", "Fills with the first call after ROUTER_DECISION or ROUTER_TEXT turns on."], hides: ["Beam", "USD"] },
  { name: "Mr1Healthy", View: mr1View(), fixture: mr1Healthy,
    shows: ["Model router", "routing · 2 of 2 groups", "Route order: Beam, then Workers AI", ">first<", ">standby<", "Role groups · last 24 h", "Decision roles", "Text roles",
      "decision_council, war_room_conclusion, tf_room_conclusion, macro_room_conclusion", "news_daily_tldr, plain_decision", ">240<", ">120<", ">96.4%<", ">53<", "Beam quota today",
      "input tokens · resets 00:00 UTC · 07:00 GMT+7", "2.41M", "6.00M", "296k", "600k", "Beam 30 rpm", "Rollback, per role", ">armed<",
      "00:05 UTC · 07:05 GMT+7", "▲</span> BUY 26%", "▼</span> SELL 19%", "WAIT 55%", "n 31", "n 640", "7 days before the switch · 21 Nov 00:05 – 28 Nov 00:05 UTC",
      "switch time: ROUTER_DECISION on 28 Nov 00:05 UTC · 07:05 GMT+7", "BUY −5 pts", "WAIT +10 pts", "ROUTER_DECISION", "ROUTER_TEXT", "last turned on 28 Nov 00:05 UTC · 07:05 GMT+7", 'href="/#/model/setup"'],
    hides: ["rolled back for", "Re-arms", "no data yet", "news_analyst", "caps: spec", "USD", "reaker", "aiku", "laude"] },
  { name: "Mr1GroupOpen", View: mr1View(200, { group: "decision" }), fixture: mr1Healthy, shows: ['aria-expanded="true"', "Hide the roles of Decision roles", ">97.4%<", ">92.9%<"] },
  { name: "Mr1Rollback", View: mr1View(), fixture: mr1Rollback,
    shows: ["2 rollbacks", "off for 2 roles", "taking Beam", "Beam rolled back",
      "Beam rolled back for decision_council: validity 93.1% over 24 h, under 95%", "Beam rolled back for war_room_conclusion: timeouts 2.6% over 24 h, over 2%",
      "Beam re-armed after its rollback at 27 Nov 21:40 UTC · 04:40 GMT+7", "sent 07:52", "sent 06:15", "Re-arms when the owner turns ROUTER_DECISION off and on again."],
    hides: ["Validity under 95%", "Why calls fell through", "reaker", "aiku", "laude", "USD"] },
  { name: "Mr1Detail", View: mr1View(200, { open: "decision_council" }), fixture: mr1Rollback,
    shows: ["Hide decision_council detail", "by provider · last 24 h", "Output / call", ">68<", ">64%<", ">95.3%<", "5.0 s / 6.8 s", ">1038<", "the remainder", ">36%<",
      "Why calls fell through", "limit_rpm 22 · rolled_back 6 · http_503 3 · schema 3 · timeout 1", "Rollback rule · Beam on decision_council, over 24 h",
      "Validity under 95%", "93.1% · fired", "Timeouts over 2%", "0% · not fired", "rolled back 07:52 UTC · 14:52 GMT+7 · 29 calls"],
    hides: ["Shadow comparison"] },
  { name: "Mr1BeamNearCap", View: mr1View(), fixture: mr1BeamNear, shows: ["Beam near quota", ">near quota<", "4.90M", "text-late", "input tokens · resets 00:00 UTC · 07:00 GMT+7"], hides: ["used up", "aiku", "USD"] },
  { name: "Mr1BeamExhausted", View: mr1View(), fixture: mr1BeamOut, shows: ["Beam out of quota", "used up at 05:20", "taking Beam", "used up at 05:20 UTC · 12:20 GMT+7", "512k", "text-late", "Workers AI 53%"], hides: ["aiku", "USD"] },
  { name: "Mr1Off", View: mr1View(), fixture: mr1Off, shows: ["router off", ">all calls<", "router off now · every call is Workers AI", 'href="/#/model/setup"', "Model Lab › Setup"], hides: [...MR1_NO_GREEN, "stance", "rolled back for", "border-ok-fill/30"] },
  { name: "Mr1PayloadError", View: mr1View(), fixture: mr1PayloadError, shows: ["/api/model-router unavailable", 'role="alert"', "read failed", "Retry now", "ROUTER_DECISION"], hides: ["no data yet", "standby", ">first<"] },
  { name: "Mr1Error", View: mr1ErrorView, fixture: mr1Bad, shows: [MR1_ERROR, 'role="alert"', "Retry now", ">error<"], hides: ["no data yet", "Beam"] },
  { name: "Mr1Loading", View: () => <ModelRouterPanel state={routerStateOf({ answer: null, error: null })} poll={mr1Poll({ data: null, loading: true, lastOk: null })} />, fixture: mr1Healthy, shows: ["animate-pulse"], hides: ["no data yet"] }
];

/**
 * TV6a (TV-exit texts, 2026-11-28): the panels whose words changed after TV-exit #3..#6, over the seed's answers
 * (test/support/nexus-tv6a-seed.mjs). The clock is the seed's (Tuesday 2026-12-01 19:00 UTC, gold trading). Their shows
 * and hides pin the new words: the news provider from /health ("—" without it), no TradingView side on the news sources,
 * the quota's calls as the chart bars and the 10-year yield, the calendar's actual_source chip, CoinMarketCap for USDT and
 * the two new alert kinds.
 */
export const TV6A_NOW = Date.parse("2026-12-01T19:00:00Z");
const tv6aPoll = (data: unknown): Poll => mr1Poll({ data, intervalMs: 300_000 });
const NO_PROVIDER = merged(tv6aStatus, { ingestion_worker: { provider: null } });
const TV6B_LANE = { ...tv6aLane, series: [...(tv6aLane.series ?? []), { series: "US10Y|1D", role: "external", latest_close_time: "2026-12-01T00:00:00Z", candle_count: 30 }] };
export const TV6A_VIEWS: Entry[] = [
  { name: "Tv6aHealthTiles", View: ({ d }) => <HealthTiles items={healthItems(d, tv6aLane, TV6A_NOW)} />, fixture: tv6aStatus,
    shows: ["provider RSS/GDELT · last hourly pull ok"],
    hides: ["TradingView MCP OAuth", "TradingView MCP budget", "the news and the bars stop", "provider —"] },
  { name: "Tv6aHealthTilesNoProvider", View: ({ d }) => <HealthTiles items={healthItems(d, null, TV6A_NOW)} />, fixture: NO_PROVIDER, shows: ["provider — · last hourly pull ok"], hides: ["RSS/GDELT", "TradingView MCP"] },
  { name: "Tv6aNewsSources", View: ({ d }) => <NewsSourcesView shadow={d?.ingestion_worker?.news_shadow} />, fixture: tv6aStatus,
    shows: [">News sources<", esc(NEWS_SOURCES_HINT), "<b class=\"text-slate-200\">5</b> headlines about gold, oil or the dollar", "today 1 runs, 5 headlines", "7 / 8 working, 1 externally limited", "external rate limit (HTTP 429)", "HTTP 503"],
    hides: ["TradingView", "(shadow)", "the same story", "headlines here", "shared"] },
  { name: "Tv6aPullAdapter", View: ({ d }) => <PullAdapterView lane={d} />, fixture: TV6B_LANE,
    shows: ["<td class=\"mono\">USDT|4h</td>", "from CoinMarketCap", esc(USDT_SOURCE_HINT), "US10Y|1D", "from FRED / Treasury", esc(US10Y_SOURCE_HINT)], hides: ["TradingView"] },
  { name: "Tv6aCalendar", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />, fixture: tv6aCalendar,
    shows: [">mt5<", esc(MT5_ACTUAL_HINT), esc(NO_VALUE_HINT), "Core PCE Price Index m/m", "ISM Manufacturing PMI", "JOLTS Job Openings", "Personal Income m/m", "actual 0.3"],
    hides: ["TradingView"] },
  // Economic Calendar's switch card (owner 2026-12-11: 4 rows, so a card; CALENDAR_PRIMARY_MODE the fifth, 2026-12-16) under the header panel; a viewer sees the values.
  { name: "CalendarViewSwitches", View: ({ d }) => <CalendarView v={tv6aCalendar} poll={tv6aPoll(tv6aCalendar)} now={TV6A_NOW} switches={<SwitchCard page="calendar" id="calendar-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ["Economic Calendar", 'id="calendar-switches-title"', 'data-switch-card="CALENDAR_CONTRARIAN,CALENDAR_PRIMARY_MODE,BLACKOUT_BEFORE_MINUTES,BLACKOUT_AFTER_MINUTES,EVENT_TRIGGER_MODE"', ">CALENDAR_CONTRARIAN<", ">CALENDAR_PRIMARY_MODE<", ">BLACKOUT_BEFORE_MINUTES<", ">BLACKOUT_AFTER_MINUTES<", ">EVENT_TRIGGER_MODE<", 'role="switch"', "Core PCE Price Index m/m"],
    hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "CalendarViewSwitchesViewer", View: ({ d }) => <CalendarView v={null} poll={mr1Poll({ data: null, error: "/api/calendar 500 calendar_unavailable" })} now={TV6A_NOW} switches={<SwitchCard page="calendar" id="calendar-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ['id="calendar-switches-title"', ">CALENDAR_CONTRARIAN<", ">EVENT_TRIGGER_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  { name: "Tv6aCalendarAll", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} all />, fixture: tv6aCalendar, shows: ["German Prelim CPI m/m", "Building Permits", ">mt5<"] },
  // The consensus badge, always shown (owner 2026-12-15: "perbaiki agar lean consensus selalu muncul", "seperti sebelumnya"):
  // the direction the forecasts state whether or not the engine weighs it, beside the surprise badge after a release, and
  // the weighed consensus_lean alone for a body without `outlook.consensus` (an older worker).
  { name: "CalendarConsensusNotWeighed", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: merged(tv6aCalendar, { outlook: { consensus_lean: 0, consensus: { scope_hours: 24, n_events: 2, n_with_consensus: 2, direction: 1, raw_lean: 1, weighed_lean: 0, state: "not_weighed" } } }),
    shows: ["consensus: gold up", 'data-consensus-state="not_weighed"', "Shown as a rule: before past releases of this kind gold did not drift this way reliably, so the Decision Engine does not weigh it."], hides: ["no consensus lean"] },
  { name: "CalendarConsensusWeighed", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: merged(tv6aCalendar, { outlook: { consensus_lean: -0.21, consensus: { scope_hours: 24, n_events: 1, n_with_consensus: 1, direction: -1, raw_lean: -1, weighed_lean: -0.21, state: "weighed" } } }),
    shows: ["consensus: gold down", 'data-consensus-state="weighed"', "The Decision Engine weighs it at -0.21"], hides: ["no consensus lean", "consensus: gold up"] },
  { name: "CalendarConsensusContrarian", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: merged(tv6aCalendar, { outlook: { consensus_lean: 0.9, consensus: { scope_hours: 48, n_events: 1, n_with_consensus: 1, direction: -1, raw_lean: -1, weighed_lean: 0.9, state: "contrarian" } } }),
    shows: ["consensus: gold down", 'data-consensus-state="contrarian"', "high-impact USD events of the next 48 hours", "the Decision Engine weighs it at +0.9 (CALENDAR_CONTRARIAN)"] },
  { name: "CalendarConsensusOffsetting", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: merged(tv6aCalendar, { outlook: { consensus_lean: 0, consensus: { scope_hours: 24, n_events: 2, n_with_consensus: 2, direction: -1, raw_lean: -1, weighed_lean: 0, state: "offsetting" } } }),
    shows: ["consensus: gold down", 'data-consensus-state="offsetting"', "and the weights cancel out."], hides: ["does not weigh it"] },
  { name: "CalendarConsensusWithSurprise", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: merged(tv6aCalendar, { outlook: { surprise_lean: -0.6, released: [{ title: "Core PCE Price Index m/m", time: "2026-12-01T13:30:00.000Z", actual: 0.3, gold_direction: -1 }], consensus: { scope_hours: 24, n_events: 1, n_with_consensus: 1, direction: 1, raw_lean: 1, weighed_lean: 0, state: "not_weighed" } } }),
    shows: ["surprise: gold down", "consensus: gold up"], hides: ["no consensus lean"] },
  { name: "CalendarConsensusLegacy", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />,
    fixture: (() => { const { consensus: _c, ...outlook } = (tv6aCalendar as any).outlook; return { ...tv6aCalendar, outlook: { ...outlook, consensus_lean: 0.5 } }; })(),
    shows: ["consensus: gold up", 'data-consensus-state="legacy"'], hides: ["Decision Engine weighs", "does not weigh it"] },
  { name: "Tv6aCalendarNoSource", View: ({ d }) => <CalendarView v={d} poll={tv6aPoll(d)} now={TV6A_NOW} />, fixture: merged(tv6aCalendar, { actual_source: null }), hides: [">mt5<", esc(MT5_ACTUAL_HINT)] },
  { name: "Tv6aPriorityQueue", View: ({ d }) => <PriorityQueueView data={d} />, fixture: tv6aAlerts,
    shows: [">USDT series stale<", ">Calendar value missing<", 'data-kind="usdt_series_stale" data-tone="late"', 'data-kind="calendar_value_missing" data-tone="late"', 'data-kind="war_room_stale" data-tone="fault"', "Resolved in the last 24 hours (1)"],
    hides: ['data-kind="calendar_value_missing" data-tone="fault"', 'data-kind="usdt_series_stale" data-tone="fault"'] },
  { name: "Tv6aPriorityQueueEmpty", View: ({ d }) => <PriorityQueueView data={d} />, fixture: { open: [], resolved_24h: [] }, shows: ["No open items. The system is nominal."] }
];

/**
 * TV6b (#758, TradingView retired): the panels whose words or rows changed, over real-code fixtures (test/support/
 * nexus-tv6a-seed.mjs, nexus-val1-seed.mjs and nexus-tv6b-seed.mjs). System status keeps no TradingView quota, OAuth or
 * budget, and the pull adapter no calls badge (/api/local-lane has no `budget` since TV-exit #7); the War Room chart's
 * caption names the broker feed and counts the older TradingView bars it still holds, with the library's attribution;
 * the data source card is titled "Data source"; the Correlations table labels the daily 10-year row "daily · FRED" and
 * calls it stale only on the server's `fresh` false.
 */
const tv6bCaption = ({ d }: { d: any }) => <div><span>{`${chartFeedCaption(d)} · feed scale`}</span> <ChartCredit /></div>;
const TV6B_US10Y_HINT = esc(dailyHint((val1CorrFred as any).assets.find((a: any) => a.id === "us10y")));
export const TV6B_VIEWS: Entry[] = [
  { name: "Tv6bStatusTiles", View: ({ d }) => <HealthTiles items={healthItems(d, tv6aLane, TV6A_NOW)} />, fixture: tv6aStatus,
    shows: ['data-row="ai"', 'data-row="news"', 'data-row="lane"', 'data-row="pull"', 'data-row="bars"'], hides: ['data-row="oauth"', 'data-row="budget"', "TradingView", "OAuth", "calls today"] },
  { name: "Tv6bPullAdapterNoBudget", View: ({ d }) => <PullAdapterView lane={d} />, fixture: tv6aLane,
    shows: ["Pull adapter · xauusd-tradingview-pull-adapter", "Last refresh:"], hides: ["calls today", "TradingView quota", "bg-cyan-400/60"] },
  { name: "Tv6bChartCaptionMt5", View: tv6bCaption, fixture: tv6bOhlcvMt5, shows: [`${CHART_FEED_LABEL} · H1 · feed scale`, ">Charts by TradingView</a>"], hides: ["older TradingView bars", "TradingView closed bars"] },
  { name: "Tv6bChartCaptionMixed", View: tv6bCaption, fixture: tv6bOhlcvMixed, shows: [`${CHART_FEED_LABEL} · H1 · 8 older TradingView bars kept as history · feed scale`, ">Charts by TradingView</a>"] },
  { name: "Tv6bChartCaptionRetained", View: tv6bCaption, fixture: tv6bOhlcvRetained, shows: ["12 older TradingView bars kept as history · H1 · no broker feed (MT5) bar yet · feed scale"], hides: [`${CHART_FEED_LABEL} ·`] },
  { name: "Tv6bDataSource", View: ({ d }) => <FeedFallbackView state={d?.fallback ?? null} feed={d?.engine?.feed ?? null} />, fixture: val1FeedMt5,
    shows: ["Data source</div>", ">Broker MT5 (primary)<", "Fallback switch:"], hides: ["MT5 fallback</div>", "TradingView"] },
  { name: "Tv6bCorrelationsDaily", View: ({ d }) => <CorrelationsView v={d} />, fixture: val1CorrFred,
    shows: ['data-cadence="daily"', "daily · FRED", TV6B_US10Y_HINT, ">11-30<", 'title="A daily series has no 4h change"', 'title="12 business days"'], hides: [">stale<", "daily · Treasury"] },
  { name: "Tv6bCorrelationsStale", View: ({ d }) => <CorrelationsView v={d} />, fixture: tv6bCorrStale, shows: ["daily · Treasury", ">stale<", "text-late"] },
  { name: "Tv6bCorrelations4h", View: ({ d }) => <CorrelationsView v={d} />, fixture: val1CorrTv, hides: ["daily ·", 'data-cadence="daily"', ">stale<", "business days"] }
];

// VAL1 (the orchestrator 2026-12-01, from validating #705, #706 and #732): the data source card by the decision's feed label,
// the 10-year yield rows by US10Y_SOURCE (from /api/correlations), the platform's assignee and expiry in the Archive, and the
// AMD pillar as a reading since #745 passes its inputs. Fixtures: test/support/nexus-val1-seed.mjs and nexus-cf2-seed.mjs over the real code.
const val1Feed = ({ d }: { d: any }) => <FeedFallbackView state={d?.fallback ?? null} feed={d?.engine?.feed ?? null} />;
const VAL1_LANE = { ...tv6aLane, series: [...(tv6aLane.series ?? []), { series: "US10Y|1D", symbol: "US10Y", interval: "1D", timeframe: "D1", role: "context", derived_from: null, cadence_seconds: null, candle_count: 22, fetched_at: "2026-12-01T18:56:00.000Z", latest_open_time: "2026-11-30T00:00:00.000Z", latest_close_time: "2026-11-30T21:00:00.000Z" }] };
const val1Lane = (corr: unknown) => ({ d }: { d: any }) => <PullAdapterView lane={d} us10y={us10yModeOf(corr)} />;
const laneRow = (series: string, cell: string) => `<td class="mono">${series}</td><td class="text-slate-400">context</td><td class="text-slate-400"><span class="inline-flex items-center gap-1.5">${cell}`;
const VAL1_EMAIL = (() => { const a = JSON.parse(JSON.stringify(cf2ArchiveActive)); for (const it of a.items ?? []) if (it?.proposal?.platform?.assignee) it.proposal.platform.assignee = "dev.lead@example.com"; return a; })();
export const VAL1_VIEWS: Entry[] = [
  { name: "Val1FeedMt5Primary", View: val1Feed, fixture: val1FeedMt5, shows: ['data-feed-mode="primary"', ">Broker MT5 (primary)<", esc(MT5_PRIMARY_HINT), "Fallback switch:", "Broker corpus: last bar 60s ago"],
    hides: ["Broker MT5 bars since", "Why:", "expected back", "Why the fallback runs", "animate-"] },
  { name: "Val1FeedMt5Executor", View: val1Feed, fixture: val1FeedExec, shows: ['data-feed-mode="degraded"', "Broker MT5 (executor&#x27;s broker)", esc(MT5_EXECUTOR_HINT), esc(MT5_EXECUTOR_WHY), "Why the feed is degraded", "bg-late-fill"],
    hides: ["Broker MT5 bars since", "expected back", "TradingView"] },
  { name: "Val1FeedTradingview", View: val1Feed, fixture: val1FeedTv, shows: ['data-feed-mode="legacy"', "Broker MT5 bars since 17:01 UTC", "Why: the TradingView quota is used up · primary expected back 00:00 UTC", "Why the fallback runs"],
    hides: [esc(MT5_PRIMARY_HINT), "executor"] },
  { name: "Val1PullAdapterFred", View: val1Lane(val1CorrFred), fixture: VAL1_LANE,
    shows: [laneRow("US10Y|1D", "from FRED / Treasury"), esc(US10Y_SOURCE_HINT), laneRow("US10Y|4h", "history, no new bars"), esc(US10Y_HISTORY_HINT)], hides: ["from TradingView", "not updated"] },
  { name: "Val1PullAdapterTradingview", View: val1Lane(val1CorrTv), fixture: VAL1_LANE,
    shows: [laneRow("US10Y|4h", "no new bars"), esc(US10Y_TV_HINT), laneRow("US10Y|1D", "not updated"), esc(US10Y_PAUSED_HINT)], hides: ["FRED", "Treasury", "history, no new bars", "from TradingView"] },
  { name: "Val1PullAdapterNoMode", View: val1Lane(null), fixture: VAL1_LANE, shows: [laneRow("US10Y|1D", "from FRED / Treasury")], hides: ["from TradingView", "history, no new bars", "not updated"] },
  { name: "Val1ArchiveRefs", View: cf2Active(), fixture: cf2ArchiveActive,
    shows: ['data-refs="platform"', "assignee xauusd-worker · expires 4 Dec 07:42 UTC · 14:42 GMT+7", esc(PLATFORM_REFS_HINT), "in_progress"], hides: ["example.com"] },
  { name: "Val1ArchiveRefsMasked", View: cf2Active(), fixture: VAL1_EMAIL, shows: ["assignee owner · expires 4 Dec 07:42 UTC · 14:42 GMT+7"], hides: ["example.com", "dev.lead"] },
  // #755: the heading's static "bars: feed 15m · corrob: Lens B non-pricing" chip is gone; the real inputs show instead.
  { name: "Val1AmdHtfComputed", View: amdView(), fixture: amdFixture,
    shows: ["HTF &amp; Corrob", 'data-amd-inputs=""'], hides: ["not computed yet", 'data-pillar="htf_corroboration"', "Lens B non-pricing", 'data-amd-inputs="not-computed"'] }
];

/**
 * VAL1b (the owner 2026-12-01): the War Room's Decision card with /api/conclusion/global's `global` null while its
 * `engine` is set (it threw on `g.summary` when the engine had no summary), and the Priority Queue reading each row's
 * `severity` (TX-fix1, #700), with the kind list only as the fallback.
 */
const val1bPoll = (data: unknown): Poll => mr1Poll({ data, intervalMs: 60_000 });
const val1bMarket = (d: any) => ({ threads: {}, news: null, m5: null, global: d?.global ?? null, strategy: null, engine: d?.engine ?? null, setups: [], loading: false, error: null, failed: {}, okAt: {}, intervalOf: () => 60_000, pollOf: () => val1bPoll(d), busy: false, retry: async () => {} });
const VAL1B_GLOBAL_NULL = { status: "ok", global: null, engine: { ...(ez1Global as any).engine, summary: undefined } };
const VAL1B_ALERTS = { open: [
  { alert_key: "feed_bridge_disconnected", kind: "feed_bridge_disconnected", severity: "fault", status: "open", subject: "The MT5 feed bridge stopped sending bars.", opened_at: "2026-12-01T15:00:00.000Z", resolved_at: null, reported: null },
  { alert_key: "market_data_stale:old", kind: "market_data_stale", status: "open", subject: "Prices stopped (an older server: no severity field).", opened_at: "2026-12-01T15:05:00.000Z", resolved_at: null, reported: null },
  { alert_key: "calendar_value_missing:x", kind: "calendar_value_missing", severity: "late", status: "open", subject: "No released value for JOLTS Job Openings.", opened_at: "2026-12-01T15:10:00.000Z", resolved_at: null, reported: null }
], resolved_24h: [] };
export const VAL1B_VIEWS: Entry[] = [
  { name: "Val1bDecisionGlobalNull", View: ({ d }) => <MarketContext.Provider value={val1bMarket(d) as any}><GlobalDecision /></MarketContext.Provider>, fixture: VAL1B_GLOBAL_NULL },
  { name: "Val1bQueueSeverity", View: ({ d }) => <PriorityQueueView data={d} />, fixture: VAL1B_ALERTS,
    shows: ['data-kind="feed_bridge_disconnected" data-tone="fault"', 'data-kind="market_data_stale" data-tone="fault"', 'data-kind="calendar_value_missing" data-tone="late"'] }
];

/**
 * #755 (the Nexus part): the AMD panel's real inputs (/api/amd `inputs`) in the heading, and the 1.5R shadow variant
 * (`variants.amd_distribution_15r`) next to the base agent. Fixtures: test/support/nexus-amd-inputs-seed.mjs over the real
 * readAmdView (booleans: both agents plan, the variant has 5 setups; zero: the draw target under 1.5R, the variant has no
 * plan and no setup). Since CTA's AMD3 (#762) the server writes the corroboration signed (+1 / −1 / 0), so the seeded
 * fixtures hold signed numbers; the boolean shape (a server before AMD3) is derived from the booleans fixture.
 */
const amdInputsView = (candles: unknown) => ({ d }: { d: any }) => <AmdView d={d} agents={orbAgents} candles={candles} />;
const escAttr = (t: string) => t.replace(/&/g, "&amp;").replace(/'/g, "&#x27;");
/** The AMD3 (#762) shape: the corroboration as signed numbers (+1 / −1 / 0), here 0 and a negative. */
export const AMD3_SIGNED = merged(amdBooleans, { inputs: { corroboration: { lens_b_sweep: 0, gmi_absorption: -1 } } });
/** The pre-AMD3 shape: the corroboration as booleans (a server before #762), which the panel still reads. */
export const AMD_BOOLEANS = merged(amdBooleans, { inputs: { corroboration: { lens_b_sweep: true, gmi_absorption: false } } });
/** An answer with no `variants` (a server before #751). */
export const AMD_NO_VARIANT = (() => { const { variants: _v, ...rest } = amdBooleans as any; return rest; })();
const OLD_CHIP = ["bars: feed 15m", "Lens B non-pricing"];
export const AMD_INPUTS_VIEWS: Entry[] = [
  { name: "AmdInputsBooleans", View: amdInputsView(amdOhlcv), fixture: AMD_BOOLEANS,
    shows: ['data-input="htf_bias"><span class="chip border-bull-fill/30 bg-bull-fill/10 text-bull">HTF bias ▲ BULLISH</span>', 'text-ok">Lens B sweep · on</span>', 'text-off">GMI absorption · off</span>', escAttr(AMD_INPUTS_HINT)],
    hides: [...OLD_CHIP, "· ▲ BULLISH</span>", "· none</span>", "Corroboration —"] },
  { name: "AmdInputsSigned", View: amdInputsView(amdOhlcv), fixture: AMD3_SIGNED,
    shows: ['text-off">Lens B sweep · none</span>', 'text-bear">GMI absorption · ▼ BEARISH</span>', escAttr(AMD_INPUTS_HINT)],
    hides: [...OLD_CHIP, "Lens B sweep · on", "GMI absorption · off", "· —</span>"] },
  { name: "AmdInputsVariantHealthy", View: amdInputsView(amdOhlcv), fixture: amdBooleans,
    shows: ['data-variant="amd_distribution_15r"', ">amd_distribution_15r</span>", 'text-ghost">shadow · draw ≥ 1.5R</span>', escAttr(AMD_VARIANT_HINT), "4,049.85", "4,044.70", "4,058.00 / 4,065.30", "1.58R", ">5</span>", "+0.92R", ">80%<", ">75%<", ">feed scale</span>"],
    hides: ["No setups yet", "Not in this answer"] },
  { name: "AmdInputsVariantZeroSetups", View: amdInputsView(amdOhlcvZero), fixture: amdZero,
    shows: ['data-variant="amd_distribution_15r"', "No setups yet", "No plan on this side: no distribution plan, or its draw target is under 1.5R.", 'text-neutral">HTF bias · NEUTRAL</span>', 'text-off">Lens B sweep · none</span>', 'text-bear">GMI absorption · ▼ BEARISH</span>'],
    hides: [...OLD_CHIP, ">0%<", "Not in this answer"] },
  { name: "AmdInputsNoVariant", View: amdInputsView(amdOhlcv), fixture: AMD_NO_VARIANT,
    shows: ['data-variant="amd_distribution_15r"', "Not in this answer.", 'text-bull">Lens B sweep · ▲ BULLISH</span>'],
    hides: ["No setups yet", "draw target is under 1.5R", ">+0.92R<"] }
];

/**
 * AMD per timeframe (owner 2026-12-02): the AMD page's tabs (5m, 15m, 1H, 4H, 1D; the Market structure page's TfTabs)
 * over GET /api/amd?tf=5m|1h|4h|1d: test/fixtures/nexus-amd-tf/*.json, the real view's answers (test/support/nexus-amd-tf-seed.mjs).
 * `tf0` opens a tab as the Market structure views do. Each tab with its reading (not calibrated, the bias one step up, the
 * shadow agents 15m only), a tab with too few bars (its empty state), a tab whose body has not arrived (loading), the
 * 15m tab as today with the tabs above it, and the unread page with its tabs. The 15m views above stay as they are.
 */
const TAB_ON = (k: string) => `data-tf="${k}" class="mono rounded-md border px-2.5 py-1 text-[11px] transition border-cyan-400/50 bg-cyan-400/15 text-cyan-200"`;
const amdTfView = (tf0: "5" | "15" | "60" | "240" | "D") => ({ d }: { d: any }) => <AmdView d={d} agents={orbAgents} tf0={tf0} />;
const AMD_TF_COMMON = ["Not calibrated", escAttr(AMD_UNCALIBRATED_HINT), "Corroboration · 15m only", escAttr(AMD_TF_INPUTS_HINT), "amd_distribution · 15m only", "Shadow strategy: 15m only", escAttr(AMD_AGENTS_15M_ONLY)];
const AMD_TF_HIDES = ["Recent shadow setups", 'data-variant="amd_distribution_15r"', "Lens B sweep", "AMD structure on 15m chart", "Long shadow plan"];
export const AMD_TF_VIEWS: Entry[] = [
  { name: "AmdTf5m", View: amdTfView("5"), fixture: amdTf5m,
    shows: [TAB_ON("5"), "· 5m · Read-only", "AMD structure on 5m chart", "DISTRIBUTION", "HTF bias ▼ BEARISH", "Width (15m ATR)", "Price / ATR 5m", ...AMD_TF_COMMON], hides: [...AMD_TF_HIDES, TAB_ON("15")] },
  { name: "AmdTf1H", View: amdTfView("60"), fixture: amdTf1h,
    shows: [TAB_ON("60"), "· 1H · Read-only", "AMD structure on 1H chart", "DISTRIBUTION", "HTF bias ▲ BULLISH", "Width (4H ATR)", "Price / ATR 1H", "ATR (4H) 8.00", ...AMD_TF_COMMON], hides: [...AMD_TF_HIDES, TAB_ON("15")] },
  { name: "AmdTf4H", View: amdTfView("240"), fixture: amdTf4h,
    shows: [TAB_ON("240"), "· 4H · Read-only", "AMD structure on 4H chart", "HTF bias ▼ BEARISH", "Width (1D ATR)", "Price / ATR 4H", ...AMD_TF_COMMON], hides: AMD_TF_HIDES },
  { name: "AmdTf1D", View: amdTfView("D"), fixture: amdTf1d,
    shows: [TAB_ON("D"), "· 1D · Read-only", "AMD structure on 1D chart", "HTF bias · none above 1D", "Width (1W ATR)", "Price / ATR 1D", ...AMD_TF_COMMON], hides: AMD_TF_HIDES },
  { name: "AmdTfFewBars", View: amdTfView("60"), fixture: amdTf1hFew,
    shows: [TAB_ON("60"), "Too few closed 1H bars", "AMD reads at least 40 closed 1H feed bars; this chart has 20.", "INSUFFICIENT_DATA", "Not calibrated"], hides: ["Accumulation box", "score ", "throws"] },
  { name: "AmdTfLoading", View: amdTfView("240"), fixture: amdBooleans, shows: [TAB_ON("240"), "Loading the 4H AMD view"], hides: ["Shadow strategy", "Not calibrated"] },
  { name: "AmdTf15Tabs", View: amdTfView("15"), fixture: amdBooleans,
    shows: [TAB_ON("15"), 'data-tf="5"', 'data-tf="60"', 'data-tf="240"', 'data-tf="D"', "· 15m · Read-only", "AMD structure on 15m chart", "Shadow strategy (amd_distribution)", "Recent shadow setups", 'data-variant="amd_distribution_15r"'], hides: ["Not calibrated", "15m only"] },
  { name: "AmdUnreadTabs", View: ({ d }) => <AmdUnread poll={orbUnread(`/api/amd?tf=4h 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} tf="240" onTf={() => {}} />, fixture: { status: "error", error: "amd_unavailable" },
    shows: [TAB_ON("240"), "/api/amd?tf=4h 500 amd_unavailable", "· 4H · Read-only"] }
];

/**
 * Issue 780 PR-SMC3, the Market structure page (Intelligence › Market structure) over GET /api/smc-structure:
 * test/fixtures/nexus-smc/*.json, the real view's answers (test/support/nexus-smc-seed.mjs). Record with data on each
 * chart tab (15m and 1H volume shares; 4H mixed source; 1D no volume: the reason in words, never 0%), every chart empty,
 * mode off, the Intelligence views off, and a failed read.
 */
const SMC_CHIPS = ["Structure", "EQH/EQL", "P/E/D", "OB &amp; Breakers", "FVG", "Sweeps"];
/**
 * P/E/D on every chart (owner 2026-12-02, "belum muncul premium & discount"): the chip on by default, the range location
 * in the facts ("premium · 66%"). The bands themselves are canvas drawings (the browser check shows them; their model
 * is test/nexus-amd-tf.test.mjs AMDTFUI-9).
 */
const PED_ON = '<button type="button" aria-pressed="true" class="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition border-cyan-400/50 bg-cyan-400/10 text-fg"><span>P/E/D</span><span class="mono text-muted">1</span></button>';
const pedFact = (tf: string) => { const r = (smcRecord as any).charts[tf].reading; return `${r.range_location} · ${Math.round(r.pct_in_range * 100)}%`; };
/**
 * The analysis profile (owner 2026-12-02): the Toolkit chip and its ⓘ on every chart tab; P/E/D reads the 50-bar trailing
 * swing leg over up to 500 closed bars (the 5m seed is a whole rally: premium, where V1 read the pause).
 */
const PROFILE_CHIP = "Toolkit · swing 50 · internal 5";
const PED_VIEWS: Entry[] = (["5", "15", "60", "240", "D"] as const).map((tf) => ({
  name: `StructurePed${tf}`, View: ({ d }: { d: any }) => <StructureView d={d} tf0={tf} />, fixture: smcRecord,
  shows: [PED_ON, "Range location", pedFact(tf), PROFILE_CHIP, 'aria-label="About the analysis profile"', "a high or low unbeaten for 50 bars on each side", "up to 500 closed bars per chart"]
}));
/**
 * Order block volume (owner 2026-12-02) on every chart tab, no new view (IP3's time): the panel and its ⓘ, the
 * distribution's denominator in words (4H partial, 1D none), the table's share column, and the chart's labels
 * ("12.4K · 26% · B 61% / S 39%", or the reason in words), which the page also lists for a screen reader (the canvas
 * drawing itself is the browser check's).
 */
const obShows = (tf: "5" | "15" | "60" | "240" | "D") => {
  const ch = (smcRecord as any).charts[tf];
  return [`Order block volume · ${CHART_TF_LABEL[tf]}`, 'aria-label="About order block volume"', "Tick-volume split by bar direction (close vs open)", "Share of drawn", obVolDistText(ch) ?? "", ...obVolRows(ch).map((r) => `<li>${r.label.replace(/</g, "&lt;")}</li>`)];
};
const SMC_VIEWS: Entry[] = [
  { name: "StructureRecord15", View: ({ d }) => <StructureView d={d} />, fixture: smcRecord,
    shows: ["Market structure", "SMC_STRUCTURE_MODE · record", "Read-only · never read by the Decision Engine or Omega", "feed scale · XAUUSD", "Structure chart · 15m", "Detail · 15m", "Swing trend", "Order block", "% vol", ...SMC_CHIPS, ...obShows("15"), "all with MT5 volume"],
    hides: ["ICT setup ·", ">0% vol", "mixed source", "no volume", ">0%<", "Vol share · partial"] },
  { name: "StructureRecord5m", View: ({ d }) => <StructureView d={d} tf0="5" />, fixture: smcRecord, shows: ["Structure chart · 5m", "Detail · 5m", "% vol", 'data-tf="5" class="mono rounded-md border px-2.5 py-1 text-[11px] transition border-cyan-400/50', ...obShows("5"), " · B "], hides: [">0%<"] },
  ...PED_VIEWS,
  { name: "StructureRecord1H", View: ({ d }) => <StructureView d={d} tf0="60" />, fixture: smcRecord, shows: ["Structure chart · 1H", "% vol", "Breaker", ...obShows("60")], hides: [">0% vol", ">0%<"] },
  { name: "StructureRecord4HMixed", View: ({ d }) => <StructureView d={d} tf0="240" />, fixture: smcRecord, shows: ["Structure chart · 4H", "mixed source", "before the chart", ...obShows("240"), "partial · ", "Vol share · partial", 'aria-label="About the partial volume shares"', "Some order blocks on this chart have no MT5 volume; shares are of the others."], hides: ["% vol", ">0%<"] },
  { name: "StructureRecord1DNoVolume", View: ({ d }) => <StructureView d={d} tf0="D" />, fixture: smcRecord, shows: ["Structure chart · 1D", "no volume", "before the chart", ...obShows("D"), "none with MT5 volume"], hides: ["% vol", ">0%<", " · B "] },
  // ICT setup layer (ICT_SETUP_MODE record): the panel with a live bullish 15m setup, the state per chart and the kill zones.
  { name: "StructureIct15", View: ({ d }) => <StructureView d={d} />, fixture: smcIct,
    shows: ["ICT setup · 15m", "ICT_SETUP_MODE · record", "In FVG / OTE", 'data-ict-tf="5"', 'data-ict-tf="D"', 'data-kz="london"', 'data-kz="new_york"', "▲ bullish", "equal lows", "Kill zones over this chart", "shadow agent ict_sweep_mss"], hides: ["Not calibrated · rules set on 15m"] },
  { name: "StructureIct4H", View: ({ d }) => <StructureView d={d} tf0="240" />, fixture: smcIct, shows: ["ICT setup · 4H", "Not calibrated · rules set on 15m", "Intraday charts only."], hides: ['data-kz="london"'] },
  { name: "StructureEmpty", View: ({ d }) => <StructureView d={d} />, fixture: smcEmpty, shows: ["No 15m candles yet", "No structure on this chart", "0 items"] },
  // The page's switch card (owner 2026-12-11: 3 rows, so a card) under the heading, here with the structure switched off.
  { name: "StructureOffSwitches", View: ({ d }) => <StructureView d={d} switches={<SwitchCard page="structure" id="structure-switches" title="Switches" fs={fs1Owner} />} />, fixture: smcOff,
    shows: ["SMC structure is off", 'data-switch-card="MSS_WITNESS_MODE,SMC_STRUCTURE_MODE,ICT_SETUP_MODE"', ">MSS_WITNESS_MODE<", ">SMC_STRUCTURE_MODE<", ">ICT_SETUP_MODE<"], hides: ["switches not read", "not a switch yet"] },
  { name: "StructureOff", View: ({ d }) => <StructureView d={d} />, fixture: smcOff, shows: ["SMC structure is off", "SMC structure off", "SMC_STRUCTURE_MODE · off", "Switched off by the owner: SMC_STRUCTURE_MODE is off on the AI Worker"], hides: ["Structure chart", "Detail ·", "Toolkit ·"] },
  { name: "StructureIntelOff", View: ({ d }) => <StructureView d={d} />, fixture: smcIntelOff, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker."] },
  { name: "StructureUnread500", View: ({ d }) => <StructureUnread poll={orbUnread(`/api/smc-structure 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "smc_structure_unavailable" }, shows: ["/api/smc-structure 500 smc_structure_unavailable"] }
];


/**
 * Execution › Gating (owner 2026-12-02, the owner-approved mockup "Gating"): GatingView over GET /api/gating, the fixtures
 * of test/support/nexus-gating-seed.mjs (the real Decision Engine's records through the real readGatingView): mixed (the
 * BUY held back by room; short fails quorum), pass (BUY at a limit, every gate passes or does not apply), trigger (a market
 * BUY waiting for its 5m trigger), noplan (no stored signal state for the decision: unread with the reason), empty (no decision yet), off (404) and the unread state. The panel states (viewer,
 * owner with a confirm open, a code constant, an Omega era switch, saved and failed) render the mixed body over a small
 * fixture, so the full bodies' variants stay at four views.
 */
const GM = gatingMixed as any;
const gatingPoll = (code: string): Poll => ({ data: null, error: code, loading: false, refresh: () => {}, lastOk: 1, lastFail: 2, failures: 1, stale: false, intervalMs: 60_000 });
const gatingPanel = (initial: any, canControl = true, body: any = GM) => ({ d }: { d: any }) => <GatingView d={body} canControl={canControl} initial={{ ...initial, sel: typeof d?.sel === "string" ? d.sel : initial.sel }} />;
/**
 * PR-G2.2: the owner holds decision.quorum_min.intraday at 0.55 (gating-view thresholdPart's shape for an owner entry:
 * set_by owner, since, from and the pre-registered revert), the intraday row's quorum_min with it.
 */
const GATING_KNOB_OWNER = {
  ...GM,
  thresholds: { ...GM.thresholds,
    modes: { ...GM.thresholds.modes, intraday: { ...GM.thresholds.modes.intraday, quorum_min: 0.55 } },
    knobs: GM.thresholds.knobs.map((k: any) => (k.id === "decision.quorum_min.intraday" ? { ...k, live: 0.55, set_by: "owner", owner: { since: "2026-12-03T02:30:00.000Z", from: 0.5, revert: { losing_trades: 5, net_below_r: 0, mode: "intraday" } } } : k)) }
};
/** PR-G2.3: the owner pinned intraday's room at 1.2 (the learner's 1.0 kept), swing learned 1.25; readRoomPins' shape. */
const GM_ROOMS = GM.thresholds.room_atr_modes;
const GATING_ROOM_PINNED = { ...GM, thresholds: { ...GM.thresholds, room_atr_modes: { ...GM_ROOMS,
  intraday: { value: 1.2, source: "owner_pinned", learner: 1, since: "2026-12-03T02:40:00.000Z" }, swing: { value: 1.25, source: "auto_tuned", learner: 1.25, since: "2026-11-30T06:00:00.000Z" } } } };
/** PR-G2.3: ROOM_TUNING_MODE default: every mode frozen at 1. */
const GATING_ROOM_FROZEN = { ...GM, thresholds: { ...GM.thresholds, room_atr_modes: Object.fromEntries(Object.keys(GM_ROOMS).map((m) => [m, { value: 1, source: "frozen", learner: 1, since: null }])) } };
/** PR-G2.6: the owner took the Prophet veto off (an FS1 override: the vetoes on are gmi and swing_sentiment). */
const GATING_VETO_WAIVED = { ...GM, switches: GM.switches.map((r: any) => (r.key === "STRATEGY_VETOES_OFF" ? { ...r, value: ["gmi", "swing_sentiment"], values: { ...r.values, on: ["gmi", "swing_sentiment"] }, source: "override", set_by: "owner", set_at: "2026-12-03T05:10:00.000Z" } : r)) };
/**
 * Gating phase 2, item 7 (read only): the Quorum node's witness weights over GET /api/weighting/engine (the seed's bodies,
 * test/support/nexus-gating-weights-seed.mjs): auto-tuned with arms, frozen at B-11, off (the base set of 8, as
 * readWitnessTuning answers with GLOBAL_DECISION_WEIGHTED off), loading and unread.
 */
const WE = weightingEngine as any;
const WEIGHTS_OFF = { ...WE, mode: "off", active: { id: "ww:cab185ae", source: "base", activated_at: null, change: "daily room up from 12.6% to 16.7%, 4-hour room up from 12.6% to 16.7%, 1-hour room up from 12.6% to 16.7%, and 10 more rescaled",
  weights: { D1: 0.1667, H4: 0.1667, H1: 0.1667, M15: 0.125, NEWS: 0.0833, MACRO: 0.0416, STRATEGY: 0.0833, STRATEGY_AGENTS: 0.1667 } }, candidates: [], reverse: null, history: [],
  owner_pin: { ...WE.owner_pin, tuner: "off", can_pin: false, last_change: null, cooldown_until: null } };
const gatingWeights = (weights: any, canControl = true, weightsError: string | null = null, w: any = null, tab?: QuorumTab) => () => <GatingView d={GM} canControl={canControl} initial={{ sel: "quorum", weights: w, ...(tab ? { tab } : {}) }} weights={weights} weightsError={weightsError} />;
/** Item 7 (#837): the owner's draft, the pin's preview and the impact as the routes answer them (the seed's). */
const WP = weightingPinned as any, PP = (weightsPinPreview as any).preview, IMP = weightsImpact as any, WS = weightingSeeded as any;
const OWNER_DRAFT = PP.weights as Record<string, number>;
/** PR-G2.3: a preview as setRoomPin answers it (room-pin.mjs: from, value, learner, bounds, the learner's replay of the mode). */
const ROOM_PREVIEW = { mode: "intraday", from: 1, value: 1.25, learner: 1, pinned: false, min: 0.5, max: 1.5, step: 0.05, unit: "x 1H average range",
  evidence: { active: 1, decisions: 412, scored: 388, accuracy: 0.44, entries_taken: 51, arm: { value: 1.25, verdict: "not_better", accuracy: 0.43, control_accuracy: 0.44, same_decisions: 380, differing_decisions: 22 } } };
/** PR-G2.2: a preview as setOwnerKnob answers it (council-knob-owner.mjs: from, value, code, bounds, evidence summary, revert). */
const KNOB_PREVIEW = { knob: "decision.min_confidence", label: "Minimum council confidence to act", unit: "share", from: 0.4, value: 0.45, code: 0.4, min: 0.4, max: 0.6, step: 0.05,
  evidence: { changed: 34, removed: 31, added: 0, switched: 3, mean_gain_r: 0.08, recent_gain_r: 0.05, bootstrap_low_r: 0.01, pass: true, reason: null }, revert: { losing_trades: 5, net_below_r: 0, mode: "all" } };
/**
 * PR-RFC2a: the pass body (a BUY at a limit) with the AMD stamps the Decision Engine writes at record (the guard would have
 * blocked the BUY, which closed at -0.8R on its own; a bearish footprint countered it) and the two FS1 rows with their live
 * record from the FS1 seed (feature-switches.json); GATING_AMD_HELD is on, the BUY held back by amd_manipulation_active.
 */
const AMD_ROWS = (fs1Owner as any).switches.filter((r: any) => r.key === "AMD_MANIPULATION_GUARD_MODE" || r.key === "AMD_CORROBORATION_MODE");
const GATING_AMD = {
  ...(gatingPass as any),
  switches: [...(gatingPass as any).switches.filter((r: any) => !AMD_ROWS.some((a: any) => a.key === r.key)), ...AMD_ROWS],
  decision: { ...(gatingPass as any).decision,
    amd_guard: { mode: "record", state: "MANIPULATION", direction: -1, reclaimed: false, active: true, analyzed: true, would_block: true, applied: false, side: "BUY", reason: "amd_manipulation_active" },
    amd_corroboration: { mode: "record", footprint_status: "SELL WALL LIMIT", gmi_absorption: -1, lens_b_sweep: 0, long: { corroborated: false, sources: [], counter_absorption: true }, short: { corroborated: true, sources: ["gmi_absorption"], counter_absorption: false }, side: "BUY", corroborated: false, counter_absorption: true, would_block: true, cautions: ["Counter-absorption: the 15m GMI footprint reads SELL WALL LIMIT against a BUY (opposite-side absorption; AMD corroboration)"], distribution_15r: { long: null, short: null } },
    amd_outcome: { rule: "rfc1_cell_c_own_net", status: "closed", net_r: -0.8 } }
};
const GATING_AMD_HELD = { ...GATING_AMD, decision: { ...GATING_AMD.decision, stance: "WAIT", overruled: { by: "guardrail", wanted: "BUY", failed: [{ check: "amd_manipulation_active", detail: "the AMD phase reads MANIPULATION (a buy-side sweep above the accumulation, not reclaimed): no new entry until it reclaims or resolves" }] },
  amd_guard: { ...GATING_AMD.decision.amd_guard, mode: "on", applied: true }, amd_outcome: null } };
/** ICT setup layer: the pass body (a BUY) with a live bearish ICT setup it conflicts with (gating-view ictSetupPart's shape), and the FS1 row. */
const ICT_ROW = (fs1Owner as any).switches.find((r: any) => r.key === "ICT_SETUP_MODE");
const GATING_ICT = {
  ...(gatingPass as any),
  switches: [...(gatingPass as any).switches.filter((r: any) => r.key !== "ICT_SETUP_MODE"), ICT_ROW],
  decision: { ...(gatingPass as any).decision,
    ict_setup: { mode: "record", state: "in_fvg_or_ote", reason: null, side: "SELL", with_trend: true, htf_bias: "down", kill_zone: { now: null, at_sweep: "london" },
      sweep: { source: "EQH", bars_ago: 4, lens_b: true }, displacement: { kind: "candle", body_atr: 2.45, fvg: false, bars_ago: 3 }, mss: { kind: "BOS", tier: "internal", bars_ago: 3 },
      zone: { fvg: true, ote: true, entered: "fvg" }, atr_from_close: { invalidation: 3.43, target: 1.2, fvg: 0.15, ote: 1.73 }, target_kind: "EQL", ped: "discount", amd_phase: null,
      trigger: { status: "waiting", fired: false, kind: null }, stance: "BUY", agreement: "conflict", management: null } }
};
/** MSS witness: the pass body (a BUY) with a record-mode MSS counterfactual (gating-view mssWitnessPart's shape) and its 7-day tally. */
const MSS_ROW = (fs1Owner as any).switches.find((r: any) => r.key === "MSS_WITNESS_MODE");
const GATING_MSS = {
  ...(gatingPass as any),
  switches: [...(gatingPass as any).switches.filter((r: any) => r.key !== "MSS_WITNESS_MODE"), MSS_ROW],
  mss_witness: {
    latest: { mode: "record", weight: 0, available: true, counted: false, applied: false, lean: -1, fresh: 2, htf: "down", trigger_5m: "sell",
      charts: [
        { tf: "5m", side: "sell", kind: "CHoCH", tier: "internal", bars_ago: 2, fresh: true, with_trend: true, weight: 0 },
        { tf: "15m", side: "sell", kind: "BOS", tier: "internal", bars_ago: 0, fresh: true, with_trend: true, weight: 0 },
        { tf: "1H", side: "sell", kind: "BOS", tier: "swing", bars_ago: 27, fresh: true, with_trend: true, weight: 0.3 },
        { tf: "4H", side: "sell", kind: "BOS", tier: "internal", bars_ago: 6, fresh: false, with_trend: true, weight: 0 },
        { tf: "1D", side: "sell", kind: "BOS", tier: "swing", bars_ago: 3, fresh: true, with_trend: true, weight: 0.7 }
      ],
      stance: "BUY", replay_without: "BUY", replay_with: "BUY", would_change: false, to: null,
      quorum_without: { score: 0.21, long_share: 0.62, short_share: 0.38 }, quorum_with: { score: 0.21, long_share: 0.62, short_share: 0.38 } },
    recent: { days: 7, decisions: 412, counted: 288, would_change: 0, to: { BUY: 0, SELL: 0, WAIT: 0 } }
  }
};
const GATING_PRICES = ["3990", "3997", "4004", "4010", "4000.00", "7.00 apart"];
const GATING_VIEWS: Entry[] = [
  { name: "GatingMixed", View: ({ d }) => <GatingView d={d} canControl />, fixture: gatingMixed,
    shows: ["Execution › Risk Gates", "Risk Gates", "fresh · 7m", "owner", "08:45 UTC · 15:45 GMT+7", "Thresholds for", "in force", "Pipeline", "WAIT", "BUY held back: room",
      "Market open", "Rooms current", "Weighted majority rule", "No veto", "Key-level plan", "Reward", "Zone ahead", "SMC order block ahead", "Room between zones", "Room with lens B", "All guardrails", "Council", "Confidence", "Stance",
      "5m confirmation", "Entry trigger", "Grid adaptation", "Range mode", "Cell gate", "Arm gate", "Final result", "Omega and the EA", "Kill and pause", "Event blackout",
      "Liquidity (lens B)", "council only", "not counted", "side NONE", "— (a WAIT has none)", "FS1 · owner", "Omega settings · owner", "council knob", "auto-tuned", "config"],
    hides: [...GATING_PRICES, "provisional", "known mismatch"], missing: [gatingOff] },
  { name: "GatingPass", View: ({ d }) => <GatingView d={d} canControl />, fixture: gatingPass, shows: ["▲ BUY", "allowed", "side BUY", "a limit entry needs no trigger", "not range mode", "passed (the arm set is not stored with the decision)", "zone_pullback · limit", "BUY signal"], hides: GATING_PRICES },
  { name: "GatingNoPlan", View: ({ d }) => <GatingView d={d} canControl />, fixture: gatingNoPlan, shows: ["no stored signal state for this decision", "side —", "Event blackout", "not evaluated"], hides: [...GATING_PRICES, "side BUY"] },
  { name: "GatingTrigger", View: ({ d }) => <GatingView d={d} />, fixture: gatingTrigger, shows: ["waiting for a verified 5m (or 15m) Prophet buy confirmation", "not reached: entry_trigger held the signal", "viewer · read only", "side NONE"], hides: GATING_PRICES },
  { name: "GatingEmpty", View: ({ d }) => <GatingView d={d} canControl />, fixture: gatingEmpty, shows: ["no decision yet", "no decision read", "Pipeline"] },
  { name: "GatingOff", View: ({ d }) => <GatingView d={d} />, fixture: gatingOff, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker"] },
  { name: "GatingUnread", View: ({ d }) => <GatingView d={null} unread poll={gatingPoll(`/api/gating 502 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "proxy_failed" }, shows: ["/api/gating 502 proxy_failed", "retry 60s", "last ok", "Retry now", "error"], hides: ["fresh ·"] },
  { name: "GatingUnread500", View: ({ d }) => <GatingView d={null} unread poll={gatingPoll(`/api/gating 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: gatingError, shows: ["/api/gating 500 gating_unavailable"] },
  // RFC2c: the Decision Audit's execution-gating panel over the trigger fixture's records (price-free); empty without any.
  { name: "AuditExecutionGating", View: ({ d }) => <ExecutionGatingAudit rows={d?.execution_gating} />, fixture: gatingTrigger, shows: ["Execution gating (RFC2c)", "record: clear of every pool", "record: no change", "edge 0.20 ATR away"], hides: GATING_PRICES },
  { name: "GatingLoading", View: () => <GatingLoading />, fixture: {}, shows: ["Risk Gates", "animate-pulse"] },
  { name: "GatingPanelConstant", View: gatingPanel({ sel: "reward" }), fixture: { sel: "reward" }, shows: ["Thresholds per mode", "nearest key level, no minimum", "≥ 1.5R", "≥ 2R", "council knob (owner or proposal → shadow)", "config: changes via PR", "decision-engine.mjs · guardrailsFor · MODE_THRESHOLDS", "Latest decision"] },
  { name: "GatingPanelQuorum", View: gatingPanel({ sel: "quorum" }), fixture: { sel: "quorum" }, shows: ["share_needed_above", "or score ≥", "&gt; 45% · or score ≥ 0.10", "&gt; 60% · or score ≥ 0.20"] },
  { name: "GatingPanelOwnerConfirm", View: gatingPanel({ sel: "zone_ahead", pending: { kind: "fs1", key: "ZONE_AHEAD_MODE", value: "all" } }), fixture: { sel: "zone_ahead" },
    shows: ["Set zone-ahead check to all?", "ZONE_AHEAD_MODE: trend → all", "Confirm change", "Not an era switch.", "restarts the mode evidence", "Restarts mode evidence.", "all also blocks a with-trend", "role=\"radio\"", "writes POST /omega/api/feature-switches"], hides: ["Type the key to confirm"] },
  { name: "GatingPanelViewer", View: gatingPanel({ sel: "zone_ahead" }, false), fixture: { sel: "zone_ahead" }, shows: ["viewer · read only", "Owner only", "ZONE_AHEAD_MODE", "ZONE_PRIORITY", "Not an era switch."], hides: ["Confirm change", "role=\"radio\"", "Save<"] },
  { name: "GatingPanelOmega", View: gatingPanel({ sel: "omega", pending: { kind: "omega", key: "be_commission_per_lot", value: 6 } }), fixture: { sel: "omega" },
    shows: ["Set be_commission_per_lot from 7 to 6?", "Changing this starts a new parity era.", "ERA_SWITCHES", "0–50", "0–200", "writes POST /omega/api/settings", "Omega setting: changes on the Omega page", "FS1: changes on Omega", 'href="/#/omega/setup/switches"'], hides: ["FS1: changes on Master Switch"] },
  { name: "GatingPanelOmegaSaved", View: gatingPanel({ sel: "omega", status: { phase: "saved", at: Date.parse("2026-12-02T08:53:00Z") }, statusFor: { kind: "omega", key: "be_commission_per_lot", value: 6 } }), fixture: { sel: "omega" }, shows: ["saved 08:53 UTC · 15:53 GMT+7"] },
  { name: "GatingPanelOmegaFailed", View: gatingPanel({ sel: "omega", status: { phase: "failed", error: "be_slippage_points must be a number from 0 to 200" }, statusFor: { kind: "omega", key: "be_slippage_points", value: 250 } }), fixture: { sel: "omega" }, shows: ["failed", "be_slippage_points must be a number from 0 to 200", "Retry"] },
  { name: "GatingPanelFs1Failed", View: gatingPanel({ sel: "room", status: { phase: "failed", error: "owner_only" }, statusFor: { kind: "fs1", key: "ROOM_BREAKOUT_WAIVE", value: "off" } }), fixture: { sel: "room" }, shows: ["owner_only: viewer.can_control is false. Nothing changed.", "auto-tuned (phase 2)"] },
  { name: "GatingPanelPriorityConfirm", View: gatingPanel({ sel: "zone_ahead", pending: { kind: "fs1", key: "ZONE_PRIORITY", value: "off" } }), fixture: { sel: "zone_ahead" }, shows: ["Turn zone priority off?", "ZONE_PRIORITY: on → off", "Type the key to confirm"] },
  // PR-G2.1 (Gating phase 2): the squeeze guard, the council skip, the cell gate and the blackout minutes as FS1 controls.
  { name: "GatingPanelCellGateConfirm", View: gatingPanel({ sel: "cell_gate", pending: { kind: "fs1", key: "RANGE_CELL_GATE", value: "off" } }), fixture: { sel: "cell_gate" }, shows: ["Set range cell gate to off?", "RANGE_CELL_GATE: on → off", "Type the key to confirm", "FS1 · owner"] },
  // CGE2: the third value, the HTF trend filter and the probation without the evidence count.
  { name: "GatingPanelCellGateTrendConfirm", View: gatingPanel({ sel: "cell_gate", pending: { kind: "fs1", key: "RANGE_CELL_GATE", value: "trend" } }), fixture: { sel: "cell_gate" }, shows: ["Set range cell gate to trend?", "RANGE_CELL_GATE: on → trend", "Type the key to confirm", "RANGE_CELL_GATE trend (CGE2) keeps the H4/D1 trend filter"] },
  { name: "GatingPanelSqueezeConfirm", View: gatingPanel({ sel: "room", pending: { kind: "fs1", key: "SQUEEZE_GUARD", value: "off" } }), fixture: { sel: "room" }, shows: ["Turn squeeze guardrail off?", "Type the key to confirm", "Not an era switch."] },
  { name: "GatingPanelCouncilSkip", View: gatingPanel({ sel: "council", pending: { kind: "fs1", key: "COUNCIL_SKIP_BLOCKED", value: "off" } }), fixture: { sel: "council" }, shows: ["COUNCIL_SKIP_BLOCKED: on → off", "Confirm change"], hides: ["Type the key to confirm"] },
  { name: "GatingPanelBlackout", View: gatingPanel({ sel: "flag_blackout", pending: { kind: "fs1", key: "BLACKOUT_BEFORE_MINUTES", value: "135" } }), fixture: { sel: "flag_blackout" }, shows: ["Lower BLACKOUT_BEFORE_MINUTES", "Raise BLACKOUT_AFTER_MINUTES", "30–240 minutes, step 15", "0–90 minutes, step 15", "135 min", "BLACKOUT_BEFORE_MINUTES: 120 → 135"] },
  { name: "GatingPanelBlackoutViewer", View: gatingPanel({ sel: "flag_blackout" }, false), fixture: { sel: "flag_blackout" }, shows: ["Owner only", "BLACKOUT_BEFORE_MINUTES"], hides: ["Raise BLACKOUT", "Confirm change"] },
  { name: "GatingPanelBlackoutSaved", View: gatingPanel({ sel: "flag_blackout", status: { phase: "saved", at: Date.parse("2026-12-02T08:53:00Z") }, statusFor: { kind: "fs1", key: "BLACKOUT_AFTER_MINUTES", value: "45" } }), fixture: { sel: "flag_blackout" }, shows: ["saved 08:53 UTC · 15:53 GMT+7"] },
  { name: "GatingPanelKill", View: gatingPanel({ sel: "flag_control", pending: { kind: "control", mode: "killed", reason: "test" } }), fixture: { sel: "flag_control" }, shows: ["Set the Omega control to killed?", "Type the key to confirm", "writes POST /omega/api/control"] },
  { name: "GatingPanelMode", View: gatingPanel({ sel: "range_mode", pending: { kind: "trading_mode", mode: "range" } }), fixture: { sel: "range_mode" }, shows: ["Pin the trading mode to range?", "writes POST /omega/api/trading-mode"] },
  { name: "GatingPanelArm", View: gatingPanel({ sel: "arm_gate" }), fixture: { sel: "arm_gate" }, shows: ["Reading the arm state", "writes POST /omega/api/strategy-arm"] },
  // PR-G2.2 (Gating phase 2): the council knobs, the owner's direct write (POST /omega/api/council-knobs), preview first.
  { name: "GatingPanelKnobs", View: gatingPanel({ sel: "council" }), fixture: { sel: "council" },
    shows: ["Council knobs", "decision.min_confidence", "decision.min_rrr.intraday", "decision.min_rrr.swing", "decision.quorum_min.scalp", "decision.quorum_min.intraday", "decision.quorum_min.swing",
      "council knob · owner", "0.40–0.60, step 0.05", "1.0R–2.5R, step 0.1", "0.45–0.70, step 0.05", "code default", "set by code", "Preview", "aria-label=\"Raise decision.quorum_min.swing\"", "writes POST /omega/api/council-knobs"], hides: ["Owner only", "Reset<"] },
  { name: "GatingPanelKnobPreview", View: gatingPanel({ sel: "confidence", knob: { id: "decision.min_confidence", draft: 0.45, preview: KNOB_PREVIEW } }), fixture: { sel: "confidence" },
    shows: ["Set minimum council confidence to act from 0.40 to 0.45?", "decision.min_confidence: 0.40 → 0.45", "Shadow evidence (replayed from stored decisions, an estimate)", "34 decisions over the last 60 days would have traded differently (31 fewer, 0 more, 3 switched side)",
      "mean gain +0.08R per changed decision · newest quarter +0.05R · bootstrap 2.5% bound +0.01R", "the tuner&#x27;s own gate passes this value", "once 5 closed Omega trades since the write lost (every mode) while their net is below 0R", "not an era switch", "Confirm change"] },
  { name: "GatingPanelKnobGateFails", View: gatingPanel({ sel: "reward", knob: { id: "decision.min_rrr.intraday", draft: 1.2, preview: { ...KNOB_PREVIEW, knob: "decision.min_rrr.intraday", unit: "R", from: 1.5, value: 1.2, code: 1.5, step: 0.1, evidence: { changed: 12, removed: 0, added: 12, switched: 0, mean_gain_r: -0.1, recent_gain_r: null, bootstrap_low_r: null, pass: false, reason: "12 of 30 changed decisions measured" }, revert: { losing_trades: 5, net_below_r: 0, mode: "intraday" } } } }), fixture: { sel: "reward" },
    shows: ["from 1.5R to 1.2R?", "12 more", "mean gain −0.1R", "the tuner&#x27;s gate does not pass it: 12 of 30 changed decisions measured", "(intraday mode)"] },
  { name: "GatingPanelKnobStale", View: gatingPanel({ sel: "confidence", knob: { id: "decision.min_confidence", preview: { ...KNOB_PREVIEW, from: 0.45, value: 0.5 } }, status: { phase: "failed", error: "stale" }, statusFor: { kind: "knob", knob: "decision.min_confidence", value: 0.5, from: 0.4 } }), fixture: { sel: "confidence" },
    shows: ["stale: the value in force moved since the preview", "from 0.45 to 0.50?", "Confirm change"] },
  { name: "GatingPanelKnobBelowFloor", View: gatingPanel({ sel: "confidence", knob: { id: "decision.min_confidence", draft: 0.35, error: "below_floor" } }), fixture: { sel: "confidence" },
    shows: ["below_floor: min_confidence stays at 0.40 or above while the confidence calibration is not on"], hides: ["Confirm change"] },
  { name: "GatingPanelKnobOwnerHeld", View: gatingPanel({ sel: "quorum" }, true, GATING_KNOB_OWNER), fixture: { sel: "quorum" },
    shows: ["0.55 · owner", "set by owner since 02:30 UTC · 09:30 GMT+7", "The owner&#x27;s value (was 0.50)", "the tuner never rolls it back", "(intraday mode)", "Reset", "&gt; 55% · or score ≥"] },
  { name: "GatingPanelKnobReset", View: gatingPanel({ sel: "quorum", pending: { kind: "knob_reset", knob: "decision.quorum_min.intraday" } }, true, GATING_KNOB_OWNER), fixture: { sel: "quorum" },
    shows: ["Reset vote share needed, intraday mode?", "decision.quorum_min.intraday: 0.55 → 0.50, the value before the owner&#x27;s"] },
  { name: "GatingPanelKnobSaved", View: gatingPanel({ sel: "quorum", status: { phase: "saved", at: Date.parse("2026-12-03T02:30:00Z") }, statusFor: { kind: "knob", knob: "decision.quorum_min.intraday", value: 0.55, from: 0.5 } }, true, GATING_KNOB_OWNER), fixture: { sel: "quorum" },
    shows: ["saved 02:30 UTC · 09:30 GMT+7"] },
  // PR-G2.3 (Gating phase 2): the room pin per trading mode on the Room node (POST /omega/api/room-pin), preview first.
  { name: "GatingPanelRoomPin", View: gatingPanel({ sel: "room" }), fixture: { sel: "room" },
    shows: ["room ATR · intraday", "room pin · owner", "Room in the other modes", "room ATR · scalp", "room ATR · swing", "room ATR · range", "0.5× ATR–1.5× ATR, step 0.05", "aria-label=\"Raise the intraday room\"", "aria-label=\"Lower the range room\"", "Preview", "writes POST /omega/api/room-pin", "default"], hides: ["Owner only", ">Unpin<", "Frozen:"] },
  { name: "GatingPanelRoomPreview", View: gatingPanel({ sel: "room", room: { mode: "intraday", draft: 1.25, preview: ROOM_PREVIEW } }), fixture: { sel: "room" },
    shows: ["Pin the intraday room at 1.25× ATR?", "room · intraday: 1× ATR → 1.25× ATR", "The learner&#x27;s replay (from stored decisions, an estimate)", "412 decisions over the learner&#x27;s last 21 days, 388 scored; at the value in force (1× ATR) 44% right, 51 entries",
      "the learner&#x27;s arm at 1.25× ATR: not better than the value in force · 43% right against 44% for the value in force, over 380 decisions (22 decided differently)", "the learner pauses for intraday until the owner unpins it", "Confirm pin"] },
  { name: "GatingPanelRoomUntested", View: gatingPanel({ sel: "room", room: { mode: "intraday", draft: 1.15, preview: { ...ROOM_PREVIEW, value: 1.15, evidence: { ...ROOM_PREVIEW.evidence, arm: null } } } }), fixture: { sel: "room" },
    shows: ["the learner has no arm at 1.15× ATR (its arms sit 0.25 either side of the value in force): this value is untested"] },
  { name: "GatingPanelRoomStale", View: gatingPanel({ sel: "room", room: { mode: "intraday", preview: { ...ROOM_PREVIEW, from: 1.25, value: 1.3 } }, status: { phase: "failed", error: "stale" }, statusFor: { kind: "room_pin", mode: "intraday", value: 1.3, from: 1 } }), fixture: { sel: "room" },
    shows: ["stale: the value in force moved since the preview", "room · intraday: 1.25× ATR → 1.3× ATR", "Confirm pin"] },
  { name: "GatingPanelRoomPinned", View: gatingPanel({ sel: "room" }, true, GATING_ROOM_PINNED), fixture: { sel: "room" },
    shows: ["1.2× ATR · owner pin", "since 02:40 UTC · 09:40 GMT+7", "the learner&#x27;s value", "Pinned by the owner: the learner pauses for intraday", "Unpin", "1.25× ATR", "learner", "since 06:00 UTC · 13:00 GMT+7"] },
  { name: "GatingPanelRoomUnpin", View: gatingPanel({ sel: "room", pending: { kind: "room_unpin", mode: "intraday" } }, true, GATING_ROOM_PINNED), fixture: { sel: "room" },
    shows: ["Unpin the intraday room?", "room · intraday: 1.2× ATR → 1× ATR, the learner&#x27;s value"] },
  { name: "GatingPanelRoomFrozen", View: gatingPanel({ sel: "room" }, true, GATING_ROOM_FROZEN), fixture: { sel: "room" },
    shows: ["1× ATR · frozen", "config: changes via PR", "frozen"], hides: ["Raise the", "room pin · owner", ">Preview<"] },
  { name: "GatingPanelRoomRefused", View: gatingPanel({ sel: "room", room: { mode: "intraday", draft: 1.25, error: "room_tuning_frozen" } }), fixture: { sel: "room" },
    shows: ["room_tuning_frozen: ROOM_TUNING_MODE is default"], hides: ["Confirm pin"] },
  { name: "GatingPanelRoomViewer", View: gatingPanel({ sel: "room" }, false, GATING_ROOM_PINNED), fixture: { sel: "room" },
    shows: ["Owner only", "1.2× ATR · owner pin", "Room in the other modes"], hides: [">Preview<", "aria-label=\"Raise the", ">Unpin<", "Confirm pin"] },
  { name: "GatingPanelKnobViewer", View: gatingPanel({ sel: "council" }, false, GATING_KNOB_OWNER), fixture: { sel: "council" },
    shows: ["Council knobs", "Owner only", "set by owner since 02:30 UTC · 09:30 GMT+7", "0.40–0.60, step 0.05"], hides: [">Preview<", "aria-label=\"Raise decision", ">Reset<", "Confirm change"] },
  // PR-G2.6: STRATEGY_VETOES_OFF on the No veto node: one toggle per veto, the confirm with the key typed and the mode-evidence warning.
  { name: "GatingPanelVetoes", View: gatingPanel({ sel: "no_veto" }), fixture: { sel: "no_veto" },
    shows: ["STRATEGY_VETOES_OFF (vetoes on)", "FS1 · owner", "in force <span class=\"mono text-fg\">prophet,gmi,swing_sentiment</span>", "allowed any of prophet, gmi, swing_sentiment", "A lit veto is on and blocks its side",
      "aria-pressed=\"true\"", ">swing_sentiment<", "Not an era switch."], hides: ["Type the key to confirm", "FS1: changes on Master Switch"] },
  { name: "GatingPanelVetoesConfirm", View: gatingPanel({ sel: "no_veto", pending: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: ["gmi", "swing_sentiment"] } }), fixture: { sel: "no_veto" },
    shows: ["Change strategy vetoes?", "STRATEGY_VETOES_OFF: prophet,gmi,swing_sentiment → gmi,swing_sentiment", "veto off: prophet", "Type the key to confirm", "placeholder=\"STRATEGY_VETOES_OFF\"", "Restarts mode evidence.", "· off", "Confirm change"] },
  { name: "GatingPanelVetoesAllOff", View: gatingPanel({ sel: "no_veto", pending: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: [] } }), fixture: { sel: "no_veto" },
    shows: ["STRATEGY_VETOES_OFF: prophet,gmi,swing_sentiment → none", "veto off: prophet, gmi, swing_sentiment"] },
  { name: "GatingPanelVetoesWaived", View: gatingPanel({ sel: "no_veto" }, true, GATING_VETO_WAIVED), fixture: { sel: "no_veto" },
    shows: ["in force <span class=\"mono text-fg\">gmi,swing_sentiment</span>", "source override", "aria-pressed=\"false\""], hides: ["Type the key to confirm"] },
  { name: "GatingPanelVetoesBackOn", View: gatingPanel({ sel: "no_veto", pending: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: ["prophet", "gmi", "swing_sentiment"] } }, true, GATING_VETO_WAIVED), fixture: { sel: "no_veto" },
    shows: ["STRATEGY_VETOES_OFF: gmi,swing_sentiment → prophet,gmi,swing_sentiment", "veto back on: prophet", "· back on"] },
  { name: "GatingPanelVetoesSaved", View: gatingPanel({ sel: "no_veto", status: { phase: "saved", at: Date.parse("2026-12-03T05:10:00Z") }, statusFor: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: ["gmi", "swing_sentiment"] } }, true, GATING_VETO_WAIVED), fixture: { sel: "no_veto" },
    shows: ["saved 05:10 UTC · 12:10 GMT+7", "in force <span class=\"mono text-fg\">gmi,swing_sentiment</span>"] },
  { name: "GatingPanelVetoesRefused", View: gatingPanel({ sel: "no_veto", status: { phase: "failed", error: "invalid_value" }, statusFor: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: ["gmi"] } }), fixture: { sel: "no_veto" },
    shows: ["allowed: any of prophet, gmi, swing_sentiment."] },
  { name: "GatingPanelVetoesViewer", View: gatingPanel({ sel: "no_veto" }, false), fixture: { sel: "no_veto" },
    shows: ["Owner only", "prophet,gmi,swing_sentiment"], hides: ["the tokens on", "Type the key to confirm", "A lit veto"] },
  // Gating phase 2, item 7 (read only): the witness weights on the Quorum node.
  { name: "GatingPanelWeights", View: gatingWeights(WE), fixture: {},
    shows: ["Signal source weights", "set <span class=\"mono text-fg\">ww:", "set by the tuner since 14:00 UTC · 21:00 GMT+7", "tuner auto: the tuner is running normally; an hourly sweep may move one signal source at a time", "Nothing is pinned, so the tuner runs normally.", "against B-11: daily room up from 13.5% to 20.2%",
      "Daily room", ">20.2%<", ">13.5%<", "+6.7 pts", "sum 1", "each signal source 1.0%–28.0% · each part of a group at least 0.5%",
      "replay over 21 days: 1612 decisions, 1540 scored · the active set 54.2% right, 402 entries · fidelity 98.6%", "Arms one step away: 35, 2 with a sample",
      "better on discovery, failed the holdout", "56.1% right against 54.2% for the active set, 52 of 1540 decided differently · Holm p 0.05",
      "reverse shadow since the last move: 380 decisions, the set before 53.1% right against 54.8% for the active set (p 0.31)", "activated by the tuner", "Set weights manually", "writes POST /omega/api/witness-weights after a preview and the confirm",
      "cooldown: the tuner&#x27;s next automatic activation no earlier than 6 Dec 14:00 UTC · 6 Dec 21:00 GMT+7 (7 days after its own last change; your pin starts none; a rollback may still come earlier)"],
    hides: ["Confirm change", "Witness weights: active against B-11\" aria-pressed", "Auto-tuning paused", "Impact preview", "seeded by the owner", "Resume", "text-muted\">fixed</span>"] },
  { name: "GatingPanelWeightsFrozen", View: gatingWeights(weightingFrozen), fixture: {},
    shows: ["set by B-11 default", "tuner frozen at the B-11 set (WITNESS_TUNING_MODE default)", "No arms: the tuner does not replay while it is frozen", ">13.5%<", "The owner&#x27;s pin is refused while the tuner is frozen"], hides: ["against B-11:", "reverse shadow since the last move", "Last changes", "Set weights manually"] },
  { name: "GatingPanelWeightsOff", View: gatingWeights(WEIGHTS_OFF), fixture: {},
    shows: ["tuner off: GLOBAL_DECISION_WEIGHTED is off, so the base set of 8 counts", "set by base set (unweighted)", ">16.7%<", "not counted", "No arms: the tuner does not replay while it is off", "The owner&#x27;s pin is refused while GLOBAL_DECISION_WEIGHTED is off"], hides: ["Set weights manually"] },
  { name: "GatingPanelWeightsLoading", View: gatingWeights(undefined), fixture: {}, shows: ["Reading the signal source weights…"] },
  { name: "GatingPanelWeightsUnread", View: gatingWeights(undefined, true, "HTTP 500"), fixture: {}, shows: ["The signal source weights could not be read (HTTP 500)."] },
  { name: "GatingPanelWeightsViewer", View: gatingWeights(WE, false), fixture: {}, shows: ["Signal source weights", "· viewer", "Owner only: viewer.can_control is false, so the pin is not shown."], hides: ["Set weights manually", "Resume<"] },
  // Item 7 (#837): the owner's pin. The draft (sliders, typed shares, locks, the sum and the bounds), the impact preview beside
  // the pin's own preview, the confirm with WEIGHTS typed, a refusal, the pinned set the tuner keeps running from, and the set
  // that replaced it (2026-12-04: no resume).
  { name: "GatingPanelWeightsEdit", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, locked: ["MACRO_CALENDAR"] }), fixture: {},
    shows: ["Set weights manually", "draft · not saved", "aria-label=\"Daily room weight\"", "aria-label=\"Lock Macro: calendar\"", "aria-pressed=\"true\" aria-label=\"Lock Macro: calendar\"", "aria-label=\"Session weight\"",
      "sum 1.000", "1 locked", "inside the bounds and summing to 1: the server checks it again", "replay over", "Preview impact", "Reset to current", "now 20.2%",
      "role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"weights-drawer-title\"", "Draft against the active set", "aria-label=\"Signal source weights: Rooms", "not counted: redistributed to the TF rooms"],
    hides: ["Pin this set", "Type WEIGHTS to confirm", "Session fixed at"] },
  { name: "GatingPanelWeightsInvalid", View: gatingWeights(WE, true, null, { edit: true, draft: { ...OWNER_DRAFT, D1: 0.31, MACRO_CALENDAR: 0.001 } }), fixture: {},
    shows: ["Daily room outside 1.0%–28.0%", "Macro: calendar outside 0.5%–28.0%", "sum 1."], hides: ["inside the bounds and summing to 1", "is fixed at"] },
  { name: "GatingPanelWeightsImpact", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, preview: PP, impact: IMP }), fixture: {},
    shows: ["Impact preview", "replay from stored decisions, an estimate", "1612 stored decisions over the last 21 days", "intraday<span class=\"ml-1 text-[10px] text-ok\">in force</span>", "+9</span> <span class=\"text-fault\">−4",
      "The stance changes on 13 of 1612: SELL → WAIT 6 · WAIT → BUY 4 · WAIT → SELL 2 · BUY → WAIT 1.", "Your set reads level with the active set on the tuner&#x27;s own replay (53.8% against 53.8% right over 1612 paired decisions; 3 better, 2 worse, p 0.50). Not better on the tuner&#x27;s sign test.",
      "replay fidelity 98.4%", "35 arms around your set", "Only the quorum check is recomputed", "Back to edit", "Pin this set…"],
    hides: ["Type WEIGHTS to confirm"] },
  { name: "GatingPanelWeightsConfirm", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, preview: PP, impact: IMP, confirm: true }), fixture: {},
    shows: ["Pin the signal source weights to your set?", "(the tuner) → ww:867e8f11 (owner) · 18 signal sources change", "what changes: 1-hour room up from 12.4% to 17.4%",
      "majority-rule checks flip and 13 stances change; your set 53.8% right against 53.8% for the active set",
      "the tuner keeps running from your set: its arms are drawn around it, an hourly sweep replaces it only with a set better on discovery and holdout (Holm), and the reverse shadow may roll it back to the set before the pin (the set in force now,",
      "cooldown: the tuner&#x27;s next automatic activation no earlier than 6 Dec 14:00 UTC · 6 Dec 21:00 GMT+7 (7 days after its own last change; your pin starts none; a rollback may still come earlier)",
      "witness_weights_pinned", "Type WEIGHTS to confirm", "placeholder=\"WEIGHTS\"", "Pin weights"],
    hides: ["auto-tuning pauses", "Resume", "no cooldown"] },
  // 2026-12-04: no automatic change of the tuner's within 7 days: it may replace the owner's set from its next sweep.
  { name: "GatingPanelWeightsConfirmNoCooldown", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, preview: { ...PP, cooldown_until: null }, impact: IMP, confirm: true }), fixture: {},
    shows: ["no cooldown: the tuner may replace your set from its next sweep, only with a set better on discovery and holdout", "Type WEIGHTS to confirm"], hides: ["auto-tuning pauses", "Resume"] },
  { name: "GatingPanelWeightsStale", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, preview: { ...PP, from: "ww:0b0b0b0b" }, impact: IMP, confirm: true, status: { phase: "failed", error: "stale" } }), fixture: {},
    shows: ["stale: the set in force moved since the preview", "ww:0b0b0b0b (the tuner) → ww:867e8f11", "Pin weights"] },
  { name: "GatingPanelWeightsRefused", View: gatingWeights(WE, true, null, { edit: true, draft: OWNER_DRAFT, error: "tuning_frozen" }), fixture: {},
    shows: ["refused ", "tuning_frozen: WITNESS_TUNING_MODE is default"] },
  { name: "GatingPanelWeightsPinned", View: gatingWeights(WP), fixture: {},
    shows: ["owner pin", "set by the owner since 08:15 UTC · 15:15 GMT+7", "tuner running from the owner&#x27;s set: an hourly sweep replaces it only with a set better on discovery and holdout (Holm), and the reverse shadow may roll it back to the set before the pin",
      "The owner&#x27;s set, active since 2 Dec 08:15 UTC · 2 Dec 15:15 GMT+7; the tuner keeps running from it and replaces it only with a set better on discovery and holdout", "the set before the pin <span class=\"mono\">ww:ebd24841</span>",
      "cooldown: the tuner&#x27;s next automatic activation no earlier than 6 Dec 14:00 UTC · 6 Dec 21:00 GMT+7 (7 days after its own last change; your pin starts none; a rollback may still come earlier)", ">before pin<", ">17.4%<", "+5.0 pts", "Arms around the owner&#x27;s set: 35, 0 with a sample",
      "reverse shadow since the last move: 104 decisions, the set before 53.8% right against 54.5% for the active set (p 1.00)", "pinned by the owner", "Set weights manually"],
    hides: ["Resume", "paused", "seeded by the owner"] },
  { name: "GatingPanelWeightsPinnedViewer", View: gatingWeights(WP, false), fixture: {}, shows: ["owner pin", "The owner&#x27;s set, active since", "Owner only: viewer.can_control is false"], hides: ["Resume", "Set weights manually"] },
  // 2026-12-04: the tuner replaced the owner's set with a better arm at its sweep; the set in force is the tuner's, the owner's seed is information.
  { name: "GatingPanelWeightsSeeded", View: gatingWeights(WS), fixture: {},
    shows: ["set by the tuner since 14:06 UTC · 21:06 GMT+7", "tuner auto: the tuner is running normally", "seeded by the owner&#x27;s set <span class=\"mono\">ww:867e8f11</span> (set 2 Dec 08:15 UTC · 2 Dec 15:15 GMT+7); the tuner replaced it at 6 Dec 14:06 UTC · 6 Dec 21:06 GMT+7",
      "cooldown: the tuner&#x27;s next automatic activation no earlier than 13 Dec 14:06 UTC · 13 Dec 21:06 GMT+7", "Arms one step away: 35", "activated by the tuner", "reverse shadow since the last move: 76 decisions", "Set weights manually"],
    hides: ["owner pin", "The owner&#x27;s set, active since", "Resume", ">before pin<"] },
  { name: "GatingPanelWeightsSaved", View: gatingWeights(WP, true, null, { status: { phase: "saved", at: Date.parse("2026-12-02T08:15:00Z") } }), fixture: {}, shows: ["saved 08:15 UTC · 15:15 GMT+7", "· owner"] },
  // Gating polish (2026-12-10): the weight strip on the Quorum card (canvas and phone list), auto and pinned; the panel's four
  // tabs; the editor as a drawer (a right-hand overlay at lg, a full-height sheet below; the 390 sheet is checked in a browser).
  { name: "GatingQuorumCardAuto", View: () => <GatingView d={GM} canControl initial={{ view: "graph" }} weights={WE} />, fixture: {},
    shows: ["aria-label=\"Signal source weights: Rooms", "Strategy not counted: redistributed to the TF rooms (stored", "strategy → rooms", "tuner auto"], hides: ["pinned by owner", "border-dashed border-ghost-fill"] },
  { name: "GatingQuorumCardPinned", View: () => <GatingView d={GM} canControl initial={{ view: "graph" }} weights={WP} />, fixture: {},
    shows: ["pinned by owner · since 2 Dec 08:15 UTC · 2 Dec 15:15 GMT+7", "border-dashed border-ghost-fill", "Signal source weights, the owner&#x27;s set: Rooms", "owner&#x27;s set"], hides: ["tuner auto"] },
  { name: "GatingQuorumCardList", View: () => <GatingView d={GM} canControl initial={{ view: "list" }} weights={WP} />, fixture: {},
    shows: ["pinned by owner · since 2 Dec 08:15 UTC · 2 Dec 15:15 GMT+7", "Signal source weights, the owner&#x27;s set: Rooms"] },
  ...(["rule", "weights", "arms", "history"] as const).map((tab) => ({ name: `GatingPanelTab${tab[0].toUpperCase()}${tab.slice(1)}`, View: gatingWeights(WE, true, null, null, tab), fixture: {},
    shows: [`id="qtab-${tab}" aria-controls="qpanel-${tab}" aria-selected="true"`, `role="tabpanel" id="qpanel-${tab}" aria-labelledby="qtab-${tab}">`, "role=\"tablist\""],
    hides: [`role="tabpanel" id="qpanel-${tab}" aria-labelledby="qtab-${tab}" hidden`, "Session fixed at"] })),
  { name: "GatingWeightsDrawer", View: gatingWeights(WE, true, null, { edit: true, draft: { ...OWNER_DRAFT, STRATEGY: 0.09, D1: OWNER_DRAFT.D1 - (0.09 - OWNER_DRAFT.STRATEGY) } }), fixture: {},
    shows: ["role=\"dialog\"", "lg:left-auto lg:w-[780px]", "absolute inset-0 flex flex-col", "Cancel", "Reset to current", "Preview impact", "The strip shows what the weighted vote counts", "aria-expanded=\"false\""], hides: ["Pin this set"] },
  { name: "GatingPanelWeightsOlder", View: gatingWeights({ ...WE, owner_pin: undefined }), fixture: {}, shows: ["Read only. This read carries no owner_pin"], hides: ["Set weights manually"] },
  // PR-RFC2b-SMC: the SMC order-block node under record (the seed's 1H swing Supply OB 0.4 ATR over the BUY's entry).
  { name: "GatingPanelSmcZoneAhead", View: gatingPanel({ sel: "smc_zone_ahead" }), fixture: { sel: "smc_zone_ahead" },
    shows: ["SMC order block ahead", "smc_zone_ahead", "SMC_ZONE_AHEAD_MODE", "What it decided or would have", "record: would block: 1H swing Supply OB (score 1.62, mitigated 20%, dominance 70%), 0.4 ATR ahead (0.33R of the 1R needed); no trend exemption",
      "record: would pass: no strong opposing OB ahead (nearest 15m internal Demand OB (score 0.6, mitigated 50%, no MT5 volume), 1.2 ATR away)",
      "no trade · 0 strong Demand, 1 strong Supply OBs read · key levels unchanged", "last 7 days: 1 decisions", "side plans held: long 1, short 0 · if the trend exempted every OB: 0 trades, none: 0", "smc-zone-ahead.mjs · smcZoneAhead", "No trade right in front of a strong opposing SMC order block."], hides: [...GATING_PRICES, "Confirm change"] },
  { name: "GatingAmd", View: ({ d }) => <GatingView d={d} canControl />, fixture: GATING_AMD,
    shows: ["AMD manipulation guard", "AMD corroboration", "would block", "caution", "30d: 3 would block · saved 1R · missed 1.6R · net -0.6R · +0.3R per blocked trade · 1 unscored"] },
  { name: "GatingPanelAmdGuard", View: gatingPanel({ sel: "amd_guard" }, true, GATING_AMD), fixture: { sel: "amd_guard" },
    shows: ["AMD_MANIPULATION_GUARD_MODE", "RFC1 Cell C", "87 closed at -0.26R each", "AMD MANIPULATION, not reclaimed: record, would have blocked the BUY; on its own it closed at -0.8R"] },
  { name: "GatingPanelAmdCorroboration", View: gatingPanel({ sel: "amd_corroboration" }, true, GATING_AMD), fixture: { sel: "amd_corroboration" },
    shows: ["AMD_CORROBORATION_MODE", "never a block", "▲ counter-absorption · ▼ corroborated (gmi_absorption) · footprint SELL WALL LIMIT", "30d: 2 corroborated · 2 uncorroborated · 3 counter-absorption cautions"] },
  { name: "GatingMss", View: ({ d }) => <GatingView d={d} canControl />, fixture: GATING_MSS, shows: ["MSS signal source", "▼ score"] },
  { name: "GatingMssPanel", View: ({ d }) => <GatingView d={GATING_MSS} canControl initial={{ sel: typeof d?.sel === "string" ? d.sel : "mss_witness" }} />, fixture: { sel: "mss_witness" },
    shows: ["MSS_WITNESS_MODE", "mss-witness.mjs · mssReading · decision-engine.mjs assess", "data-mss-table", 'data-mss-tf="15m"', 'data-mss-tf="1D"', "0 (fitted: mss-witness-study-v1)", "no significant value", "7d: 412 decisions · with a fresh MSS 288 · would change 0 (to BUY 0 · to SELL 0 · to WAIT 0)", "FS1: changes on Market Structure", 'href="/#/structure"'] },
  { name: "GatingIct", View: ({ d }) => <GatingView d={d} canControl />, fixture: GATING_ICT, shows: ["ICT setup", "conflict"] },
  { name: "GatingIctPanel", View: ({ d }) => <GatingView d={GATING_ICT} canControl initial={{ sel: typeof d?.sel === "string" ? d.sel : "ict_setup" }} />, fixture: { sel: "ict_setup" },
    shows: ["ICT_SETUP_MODE", "ict-setup.mjs · analyzeIctSetup · decision-engine.mjs assess", "ict_sweep_mss (never live)", "FS1: changes on Market Structure", 'href="/#/structure"',
      "▼ bearish · in FVG / OTE", "with the H1/H4 trend", "swept equal highs 4 bars ago (lens B agrees)", "kill zone london", "invalidation 3.43 ATR away", "the BUY conflicts with it (a caution in on)"] },
  { name: "GatingAmdHeld", View: ({ d }) => <GatingView d={d} canControl />, fixture: GATING_AMD_HELD, shows: ["AMD manipulation guard", "held"] },
  { name: "GatingPanelAmdHeld", View: gatingPanel({ sel: "amd_guard" }, true, GATING_AMD_HELD), fixture: { sel: "amd_guard" }, shows: ["held the BUY back (amd_manipulation_active)"] },
  { name: "GatingPanelAmdHeldConfidence", View: gatingPanel({ sel: "confidence" }, true, GATING_AMD_HELD), fixture: { sel: "confidence" }, shows: ["not evaluated: the side failed a guardrail first"] },
  { name: "GatingPanelSmc", View: gatingPanel({ sel: "smc_confirm" }), fixture: { sel: "smc_confirm" }, shows: ["SMC_CONFIRM_MODE", "off: computes nothing", "Rule D1"] },
  // PR-RFC2b: the harmonic PRZ switch and the latest decision's record, read only (gating-prz.json: the real record-mode telemetry).
  { name: "GatingPrz", View: ({ d }) => <GatingView d={d} canControl />, fixture: gatingPrz, shows: ["Harmonic PRZ levels", "HARMONIC_PRZ_LEVEL_MODE"], hides: GATING_PRICES },
  // The key-level plan's SL_LIQUIDITY_BUFFER_MODE moved to Liquidity's card (owner 2026-12-11): the panel links there.
  { name: "GatingPanelLevelsLiquidityHome", View: gatingPanel({ sel: "levels" }), fixture: { sel: "levels" }, shows: ["SL_LIQUIDITY_BUFFER_MODE", "FS1: changes on Liquidity", 'href="/#/liquidity"'], hides: ["FS1: changes on Master Switch"] },
  { name: "GatingPanelStanceOrbHome", View: gatingPanel({ sel: "stance" }), fixture: { sel: "stance" }, shows: ["ORB_REGIME_ROUTER_MODE", "FS1: changes on Opening Range (ORB)", 'href="/#/orb"'] },
  { name: "GatingPanelPrz", View: gatingPanel({ sel: "harmonic_prz" }, true, gatingPrz), fixture: { sel: "harmonic_prz" }, shows: ["HARMONIC_PRZ_LEVEL_MODE", "record only, the key levels as off", "1 waypoint", "10 rejected of 11", "no PRZ Caution", "FS1: changes on Harmonics", 'href="/#/harmonics"'], hides: ["Confirm change", "FS1: changes on Master Switch"] },
  { name: "GatingPanelPrzNone", View: gatingPanel({ sel: "harmonic_prz" }), fixture: { sel: "harmonic_prz" }, shows: ["HARMONIC_PRZ_LEVEL_MODE", "the latest decision carries no harmonic PRZ record"] },
  { name: "GatingPanelTrigger", View: gatingPanel({ sel: "entry_trigger" }), fixture: { sel: "entry_trigger" }, shows: ["the stance is WAIT", "waiting for a verified 5m (or 15m) Prophet buy confirmation", "waiting for a verified 5m (or 15m) Prophet sell confirmation"] },
  { name: "GatingPanelWitness", View: gatingPanel({ sel: "w_LIQUIDITY" }), fixture: { sel: "w_LIQUIDITY" }, shows: ["no · council only, not counted", "auto-tuned (phase 2)"] },
  { name: "GatingPanelRoomUnread", View: ({ d }) => <GatingView d={null} unread poll={gatingPoll("/api/gating 502")} initial={{ sel: typeof d?.sel === "string" ? d.sel : "room" }} />, fixture: { sel: "room" }, shows: ["The switch could not be read.", "/api/gating 502"], hides: ["Confirm change", "role=\"radio\""] },
  // PR-RFC2b-SMC: the Decision audit's SMC order-block panel over the same payload (gating-pass: a BUY that would be blocked).
  { name: "AuditSmcZoneAhead", View: ({ d }) => <SmcZoneAheadAuditView d={d} />, fixture: gatingPass,
    shows: ["SMC_ZONE_AHEAD_MODE · record", "would block", "record only · stance, trade, EA and Omega as off", "BUY (zone_pullback): would block: 1H swing Supply OB (score 1.62, mitigated 20%, dominance 70%), 0.4 ATR ahead (0.57R of the 1.07R needed)", "Long side&#x27;s plan: ", "Short side&#x27;s plan: ", "1 trades blocked or would be (BUY 1, SELL 0)", "would pass: no strong opposing OB ahead (nearest 15m internal Demand OB (score 0.6, mitigated 50%, no MT5 volume), 3.8 ATR away)", "Order blocks are never an entry level."],
    hides: [...GATING_PRICES, "No SMC order-block record"] },
  { name: "AuditSmcZoneAheadNone", View: ({ d }) => <SmcZoneAheadAuditView d={d} />, fixture: gatingEmpty, shows: ["No SMC order-block record", "SMC_ZONE_AHEAD_MODE is off"] },
  { name: "GatingGraph", View: ({ d }) => <GatingView d={GM} canControl initial={{ view: "graph", mode: typeof d?.mode === "string" ? d.mode : "swing" }} />, fixture: { mode: "swing" }, shows: ["&gt; 60% or score ≥ 0.20", "swing"] }
];


/**
 * N1-B and N1-C (owner 2026-12-05, relayed): the account menu (Owner and Viewer, open), the sidebar as a viewer (no
 * Execution) and as the owner, the Owner only page (denied and checking), and the header's TradingView widget frames
 * (the quote and the tape; the real widget does not render in a static render: the frame, its URL and the attribution do).
 */
const N1_NOOP = () => {};
/** War Room 2026-12-05: the next-event card over an /api/calendar body, and the header's running line over its items. */
const WR_NOW = Date.parse("2026-12-04T14:03:00Z");
const wrIso = (m: number) => new Date(WR_NOW + m * 60_000).toISOString();
const WR_CAL = { fetched_at: wrIso(-30), risk: { active: [] }, events: [
  { title: "ISM Services PMI", time: wrIso(-120), currency: "USD", impact: "High", forecast: "52.0", previous: "51.5" },
  { title: "Non-Farm Employment Change", time: wrIso(87), currency: "USD", impact: "High", forecast: "180K", previous: "227K", projection: { gold_if_above_forecast: -1, gold_if_below_forecast: 1 } },
  { title: "German Factory Orders", time: wrIso(30), currency: "EUR", impact: "High", forecast: "0.5%", previous: "1.1%" }
] };
const WR_ORG = { status: "ok", organism: { market_state: "open", decision_engine: { enabled: true, latest_decided_at: wrIso(-3) }, omega: { control_mode: "active", ea_connected: true, ea_heartbeat_age_ms: 12_000, bridge_connected: true, bridge_sync_age_ms: 8_000 } } };
const WR_ALERTS = { open: [{ kind: "calendar_value_missing", severity: "late" }], resolved_24h: [] };
const WR_LANES = [{ key: "pull", label: "Pull adapter", tone: "late" as const, detail: "last bar 9m ago" }, { key: "ai", label: "AI Worker", tone: "ok" as const, detail: "ok" }];
const WR_VIEWS: Entry[] = [
  { name: "WrNextEvent", View: ({ d }) => <NextEventView v={d} now={WR_NOW} />, fixture: WR_CAL, shows: ["Next event", "Non-Farm Employment Change", "in 1h 27m", "Fri 04 Dec 15:30 UTC</span><span>USD</span><span>high impact", "180K", "227K", "gold ▼", "gold ▲", "no event risk", 'href="/#/calendar"'], hides: ["ISM Services PMI", "German Factory Orders"] },
  { name: "WrNextEventRisk", View: ({ d }) => <NextEventView v={d} now={WR_NOW} />, fixture: { ...WR_CAL, risk: { active: [WR_CAL.events[1]] } }, shows: ["event risk"], hides: ["no event risk"] },
  { name: "WrNextEventNone", View: ({ d }) => <NextEventView v={d} now={WR_NOW} />, fixture: { fetched_at: wrIso(-30), events: [WR_CAL.events[0]] }, shows: ["No high-impact USD event ahead this week."] },
  { name: "WrMarqueeOwner", View: ({ d }) => <StatusMarqueeView items={tickerItems({ now: WR_NOW, owner: true, organism: d, alerts: WR_ALERTS, health: { items: WR_LANES, readFailed: [] }, feedFallback: { mode: "auto" }, shadow: { mode: "on" } })} />, fixture: WR_ORG,
    shows: ['role="status"', "Market open", "Decision Engine on · last decision 3m ago", "Omega control active", "EA heartbeat fresh · 12s", "Bridge synced 8s ago", "MT5 fallback auto", "Shadow mode on", "Priority Queue 1 open · Calendar value missing", "Pull adapter last bar 9m ago", "nexus-marquee-track", 'aria-hidden="true"'], hides: ["AI Worker"] },
  { name: "WrMarqueeViewer", View: ({ d }) => <StatusMarqueeView items={tickerItems({ now: WR_NOW, owner: false, organism: d, alerts: { open: [] }, health: { items: [WR_LANES[1]], readFailed: [] } })} />, fixture: WR_ORG,
    shows: ["Market open", "Decision Engine on", "Priority Queue clear", "All lanes healthy"], hides: ["Omega", "EA heartbeat", "Bridge", "MT5 fallback", "Shadow mode"] },
  { name: "WrMarqueeEmpty", View: () => <StatusMarqueeView items={[]} />, fixture: {}, shows: ["System status loading"], hides: ["nexus-marquee-track"] }
];

/**
 * The Wiki (owner 2026-12-15): the four static pages over lib/wikiContent.ts, and Agents & Metrics and the Glossary over
 * GET /api/wiki/metrics (test/fixtures/nexus-wiki/metrics.json, the route's shape): the dictionary, a filter, the route
 * not served yet (404) and any other body, which lists nothing and writes nothing in by hand.
 */
const wikiReady = (d: unknown) => ({ kind: "ready" as const, data: wikiMetricsOf(d) });
const WIKI_VIEWS: Entry[] = [
  { name: "WikiArchitecture", View: () => <ArchitectureView />, fixture: {},
    shows: ["Architecture", "Wiki · Read-only", "xauusd-ai-trading-assistant", "xauusd-fundamental-news-ingestion", "xauusd-tradingview-pull-adapter", "xauusd-nexus-dashboard", "xauusd-omega",
      "From a bar to an order", "NEWS_INGESTION · RPC", "Push topics", "war-room", "What is record only", 'role="img"', 'href="/#/wiki-agents"', "Agents &amp; Metrics →"],
    hides: ["← "] },
  { name: "WikiPipeline", View: () => <PipelineView />, fixture: {},
    shows: ["Decision Pipeline", "Weighted majority rule", "Consensus Discussion", "AI Decision Council", ">0.45<", ">0.60<", ">1.5R<", ">none<", "market_open", "room_liquidity", "substitute_gate", "decide_price",
      ">record<", ">by switch<", "Before the council is asked", "What a decision record holds", 'href="/#/gating"', "← Agents &amp; Metrics", "Execution →"],
    hides: ["witness", "Witness", "Quorum", ">lean<"] },
  { name: "WikiExecution", View: () => <ExecutionView />, fixture: {},
    shows: ["Execution", "Omega planner", "Position Manager", "place_limit", "close_all", ">killed<", "typed word KILL", "typed word LIVE", "This page describes.", 'href="/#/omega"'],
    hides: ["<button", "<input"] },
  { name: "WikiSwitches", View: () => <SwitchesWikiView />, fixture: {},
    shows: ["Switches", ">off<", ">record<", ">on<", "Owner override", "Demand and supply zones", "Omega engine (owner settings)", 'href="/#/switches"', "Master Switch", "Glossary →"],
    hides: ["<button", "<input", 'role="switch"'] },
  { name: "WikiAgents", View: ({ d }) => <AgentsView answer={wikiReady(d)} />, fixture: wikiMetrics,
    shows: ["Agents &amp; Metrics", ">30<", ">87<", ">6<", "version cryptophys.wiki-metrics.v1", ">Structure<", ">Order flow<", ">Timeframe desk<", "Momentum &amp; Divergence (Composite Stochastic)", "formerly Prophet",
      "Volume-Pivot Zones", "formerly Order Blocks", "Volume Delta &amp; Volume-Pivot Zones", "dismantled 2026-11-11", "Dismantled by the owner on 2026-11-11", "Price z-score (KWW-weighted, 50)", ">kww_zscore</code>", ">active_bull</code>", ">active_bear</code>", "formerly the price z-score",
      "13 metrics", "1 metric<", "No metric listed for this agent.", ">Indicator<", ">Script<", "pinescript/ssot/The-Prophet-v7.02-R38.txt", ">Built-in<", "ta.supertrend", 'type="search"'],
    hides: ["Not available yet", "supply", "Supply", "demand"] },
  { name: "WikiAgentsFiltered", View: ({ d }) => <AgentsView answer={wikiReady(d)} query="hurst" />, fixture: wikiMetrics,
    shows: ["Hurst exponent (R/S estimate)", "open=\"\"", "1 metric<"], hides: ["kww_zscore", "Volume-Pivot Zones", ">Order flow<"] },
  { name: "WikiAgentsNoMatch", View: ({ d }) => <AgentsView answer={wikiReady(d)} query="zzz" />, fixture: wikiMetrics, shows: ["No agent or metric matches “zzz”."] },
  { name: "WikiAgentsUnavailable", View: () => <AgentsView answer={{ kind: "unavailable" }} />, fixture: {}, shows: ["Not available yet", "once that route is deployed"], hides: ['type="search"'] },
  { name: "WikiAgentsLoading", View: () => <AgentsView answer={null} />, fixture: {}, shows: ["animate-pulse"], hides: ["Not available yet"] },
  { name: "WikiGlossary", View: ({ d }) => <GlossaryView answer={wikiReady(d)} />, fixture: wikiMetrics,
    shows: ["Glossary", "Council vocabulary", "Signal source", "formerly witness", "Directional score", "formerly lean", "Weighted majority rule", "formerly quorum (the gate)", "Rule-Based Composite Score (15m)", ">Terms<", ">ATR<", ">RVOL<", ">CPR<", ">POC<", ">FVG<", ">R<", ">Athena<", ">Four-trend rule<", ">Lock ladder<", ">Record stage<", "← Switches"],
    hides: ["Not available yet", " →<"] },
  { name: "WikiGlossaryUnavailable", View: () => <GlossaryView answer={{ kind: "unavailable" }} />, fixture: {}, shows: ["Not available yet", ">ATR<"], hides: ["formerly witness"] }
];

// Athena (owner 2026-12-17): Live Reading, Paper Ledger and vs Omega over test/fixtures/nexus-athena/*.json, bodies of
// the three Athena reads in m2s8's draft contracts cryptophys.athena.reading.v1, .ledger.v1 and .compare.v1 (RFC #1064
// NL-1, NL-2). R only: no price, level or account figure on any of them.
const ATHENA_NO = ["price", "Price", "balance", "equity", "lots", "account", "$"];
const ATHENA_VIEWS: Entry[] = [
  { name: "AthenaReading", View: ({ d }) => <ReadingView d={d} />, fixture: athReading,
    shows: ["Athena › Live Reading", "Live Reading", "Record only: no order is sent and no decision reads Athena.", "data-athena-banner", "ATHENA_MODE · record", 'data-athena-state="ready"',
      'data-athena-tf="D1"', 'data-athena-tf="H4"', 'data-athena-tf="H1"', 'data-athena-tf="M15"', "+0.42", "cloud +0.38", "mark ±0.15", 'data-athena-side="long"', "▲ Buy", "long 71% · short 29%", 'data-athena-entry="holds"', "Holds",
      "07:00–20:00 UTC · 14:00–03:00 GMT+7", "Inside the hours", "Recent decisions", 'data-athena-decisions="4"', ">Entry<", "Trends not aligned", "No quorum side", "Outside the hours", "WAIT", "17 Dec 08:00 UTC · 15:00 GMT+7"],
    hides: [...ATHENA_NO, "Not enough history yet", "Recording starts", "KEY_LEVELS"] },
  { name: "AthenaReadingNotHolding", View: ({ d }) => <ReadingView d={d} />, fixture: athReadingNot, shows: ['data-athena-entry="not"', "Does not hold", "▼ Sell", 'data-athena-side="short"', "−0.08", "long 36% · short 64%", "Trends not aligned"], hides: ATHENA_NO },
  { name: "AthenaReadingOff", View: ({ d }) => <ReadingView d={d} />, fixture: athReadingOff, shows: ["Recording starts when ATHENA_MODE is record.", "ATHENA_MODE · off", 'data-athena-state="off"', "data-athena-banner"], hides: ["data-athena-tf", "Recent decisions"] },
  { name: "AthenaReadingNoHistory", View: ({ d }) => <ReadingView d={d} />, fixture: athReadingShort, shows: ["Not enough history yet", 'data-athena-history="short"', 'data-athena-state="no_history"', "never guessed", 'data-athena-entry="unknown"', "· None", 'data-athena-decisions="1"', "Not enough history"], hides: [...ATHENA_NO, "data-athena-quorum", "Incomplete bars"] },
  { name: "AthenaReadingBarGap", View: ({ d }) => <ReadingView d={d} />, fixture: athReadingGap,
    shows: ["Incomplete bars", 'data-athena-history="gap"', 'data-athena-state="no_history"', "A 15m, 1H or 4H bar is missing", "never guessed", 'data-athena-entry="unknown"', 'data-athena-decisions="2"', ">Entry<"],
    hides: [...ATHENA_NO, "data-athena-quorum", "Not enough history yet", 'data-athena-history="short"'] },
  { name: "AthenaLedger1", View: ({ d }) => <LedgerView d={d} variant={1} />, fixture: athLedger1,
    shows: ["Athena › Paper Ledger", "Record only: no order is sent and no decision reads Athena.", 'data-athena-variant="1"', "1 position · of record", "Up to 5", 'aria-selected="true"',
      "At 1.5× spread cost · net at 1×: +0.6R", 'data-athena-total="trades"', ">6<", "83%", "+0.098R", "1.58", "+0.6R", "1.0R", "Longest losing run", 'data-athena-curve="6"', 'data-athena-open="1"', 'data-athena-closed="6"',
      "Lock 1", "Lock 2", "Lock 3", "No lock", "Target", "Stop", "Opposite plan", "+0.18R", "−1.00R", "+1.00R", "25 min", "12 h", "2 h 30 min", "data-athena-exits", "Lock 1 · 1", "Stop · 1",
      "Live version · nexus-local-live-2026-12-17", 'data-athena-live="nexus-local-live-2026-12-17"', "engine commit f8c341a", "· not traded live"],
    hides: [...ATHENA_NO, "No paper position yet", "Day limit", 'data-athena-live="no"'] },
  { name: "AthenaLedger5", View: ({ d }) => <LedgerView d={d} variant={5} />, fixture: athLedger5, shows: ['data-athena-variant="5"', 'data-athena-open="2"', 'data-athena-closed="9"', 'data-athena-curve="9"', "−0.12R", "2.0R", "78%", "Target · 2", 'data-athena-live="no"', ">Not traded live<", "It is not traded live."], hides: [...ATHENA_NO, "Live version ·"] },
  { name: "AthenaLedgerArm", View: ({ d }) => <LedgerView d={d} variant="momentum_atr" />, fixture: athLedgerArm,
    shows: ['data-athena-variant="momentum_atr"', 'data-athena-arms="3"', 'data-athena-arm="momentum"', 'data-athena-arm="atr_stop"', 'data-athena-arm="momentum_atr"', ">Experimental<", ">Momentum<", ">ATR stop<", ">Momentum + ATR<",
      'data-athena-live="experimental"', "Experimental, not the live version", "data-athena-exp-note", "the target extension first", 'data-athena-closed="6"', 'data-athena-open="1"', "+3.00R", "+2.10R",
      "Target, extended", "Extension lock", "ATR trail", "Target, extended · 2", "Extension lock · 1", "ATR trail · 1", "Stop · 2"],
    hides: [...ATHENA_NO, "Live version ·", 'data-athena-live="nexus-local', "net at 1×"] },
  { name: "AthenaLedgerEmpty", View: ({ d }) => <LedgerView d={d} />, fixture: athLedgerEmpty, shows: ["No paper position yet", 'data-athena-totals', "At 1.5× spread cost"], hides: ["data-athena-curve", "data-athena-open", "data-athena-exits"] },
  { name: "AthenaLedgerOff", View: ({ d }) => <LedgerView d={d} />, fixture: athLedgerOff, shows: ["Recording starts when ATHENA_MODE is record.", 'data-athena-variant="1"'], hides: ["data-athena-totals"] },
  { name: "AthenaCompare", View: ({ d }) => <CompareView d={d} />, fixture: athCompare,
    shows: ["Athena › vs Omega", "Record only: no order is sent and no decision reads Athena.", "Weekly R", "Athena, 1 position", "Omega realised", "1H-only baseline", "Athena, up to 5", 'data-athena-weeks="4"', "23 Nov", "14 Dec", "+3.3R", "+1.6R", "+0.4R", "+8.6R",
      "Stage 1 gate", 'data-athena-gate-row="weeks"', ">4<", "of 8", ">46<", "of 100", "Resolved trades, up to 5", "+0.071R (95% low −0.012R)", "lower bound &gt; 0", "≥ 1.3", "3.1R", "≤ 8R", 'data-met="false"', 'data-met="true"', "Not met", "Met",
      "Live version · nexus-local-live-2026-12-17", 'data-athena-live="nexus-local-live-2026-12-17"', 'data-athena-up5="secondary"', "not traded live",
      "Experimental arms", 'data-athena-experimental="3"', 'data-athena-exp-totals="3"', 'data-athena-exp-weeks="4"', 'data-athena-exp-arm="momentum"', 'data-athena-exp-arm="atr_stop"', 'data-athena-exp-arm="momentum_atr"',
      "Experimental, not the live version", "Not part of the stage-1 gate.", "+4.8R", "+8.6R", "+5.3R", "+3.9R", "+6.9R", "3.40"],
    hides: [...ATHENA_NO, "Both counts reached", 'data-athena-live="no"'] },
  { name: "AthenaCompareReady", View: ({ d }) => <CompareView d={d} />, fixture: athCompareReady, shows: ["Both counts reached: the verdict is the owner", ">8<", ">112<", "+0.071R (95% low +0.011R)"], hides: ['data-met="false"'] },
  { name: "AthenaCompareEmpty", View: ({ d }) => <CompareView d={d} />, fixture: athCompareEmpty, shows: ["No week recorded yet", "Stage 1 gate", "Not yet", 'data-met="unknown"', ">0<", 'data-athena-exp-totals="3"', "Experimental, not the live version"], hides: ["data-athena-weeks", "data-athena-exp-weeks"] },
  { name: "AthenaCompareOff", View: ({ d }) => <CompareView d={d} />, fixture: athCompareOff, shows: ["Recording starts when ATHENA_MODE is record.", "ATHENA_MODE · off"], hides: ["data-athena-gate", "Weekly R", "data-athena-experimental"] },
  { name: "AthenaOwnerOnly", View: () => <OwnerOnly role="viewer" page="Paper Ledger" group="Athena" />, fixture: {}, shows: ["Owner only", "Athena › Paper Ledger", "Paper Ledger is for the owner"], hides: ["Execution ›"] },
  { name: "AthenaSideNavOwner", View: () => <SideNav current="athena-ledger" mobile={false} choices={{}} onToggle={N1_NOOP} navigate={N1_NOOP} role="owner" />, fixture: {},
    shows: ["Athena", ">Live Reading</a>", ">Paper Ledger</a>", ">vs Omega</a>", 'href="/#/athena"', 'href="/#/athena-ledger"', 'href="/#/athena-compare"', 'aria-current="page"', 'aria-controls="nav-d-athena"'] }
];

const N1_VIEWS: Entry[] = [
  { name: "N1AccountOwner", View: () => <AccountMenu role="owner" variant="header" initialOpen />, fixture: {}, shows: ["Owner", "Switch account", "Sign out", 'href="/cdn-cgi/access/logout"', 'href="/account/switch"', 'role="menu"', 'aria-expanded="true"', "Signed in as owner"], hides: ["@", "Viewer"] },
  { name: "N1AccountViewer", View: () => <AccountMenu role="viewer" variant="mobile" initialOpen />, fixture: {}, shows: ["Viewer", "Switch account", "Sign out", "Signed in as viewer"], hides: ["@", "Owner"] },
  { name: "N1AccountClosed", View: () => <AccountMenu role="checking" variant="mobile" />, fixture: {}, shows: ["Checking", 'aria-expanded="false"'], hides: ['role="menu"'] },
  { name: "N1SideNavViewer", View: () => <SideNav current="" mobile={false} choices={{}} onToggle={N1_NOOP} navigate={N1_NOOP} role="viewer" />, fixture: {}, shows: ["Command", "War Room", "Fundamental · 4", "System · 4"], hides: ["Execution", "Omega", "Risk Gates", "#/gating", "Athena", "Live Reading", "#/athena"] },
  { name: "N1SideNavChecking", View: () => <SideNav current="" mobile={true} choices={{}} onToggle={N1_NOOP} navigate={N1_NOOP} role="checking" />, fixture: {}, shows: ["Command"], hides: ["Execution", "Risk Gates", "Athena", "#/athena"] },
  { name: "N1SideNavOwner", View: () => <SideNav current="gating" mobile={false} choices={{}} onToggle={N1_NOOP} navigate={N1_NOOP} role="owner" />, fixture: {}, shows: ["Execution", ">Omega</a>", ">Risk Gates</a>", 'aria-current="page"'] },
  { name: "N1OwnerOnly", View: () => <OwnerOnly role="viewer" page="Risk Gates" />, fixture: {}, shows: ["Owner only", "Execution › Risk Gates", "Risk Gates is for the owner", "Back to War Room", "Sign out", "Switch account"], hides: ["Checking access"] },
  { name: "N1OwnerOnlyOmega", View: () => <OwnerOnly role="viewer" page="Omega" />, fixture: {}, shows: ["Owner only", "Omega is for the owner"] },
  { name: "N1TvQuote", View: () => <TvQuote />, fixture: {}, shows: ['<iframe src="https://www.tradingview-widget.com/embed-widget/single-quote/?locale=en#', "OANDA%3AXAUUSD", "%22colorTheme%22%3A%22dark%22", "%22isTransparent%22%3Atrue", "%22page-uri%22", 'title="XAUUSD quote by TradingView"', 'data-tv-widget="quote"'], hides: ["<script", "/api/ohlcv", "quote by TradingView</a>", "<a "] },
  { name: "N1TvTape", View: () => <TvQuote kind="tape" />, fixture: {}, shows: ["/embed-widget/ticker-tape/?locale=en#", "TVC%3ADXY", "TVC%3AUS10Y", "TVC%3AUSOIL", 'data-tv-widget="tape"'], hides: ["<script"] },
  { name: "N1OwnerChecking", View: () => <OwnerOnly role="checking" page="Omega" />, fixture: {}, shows: ["Checking access", 'data-owner-only="checking"'], hides: ["Owner only", "Sign out"] },
];

// N2, Fundamental › News: the five tabs' pure views over synthetic bodies of the AI Worker's news reads.
const N2_VIEWS: Entry[] = [
  { name: "N2Tabs", View: () => <NewsTabs tab="headlines" />, fixture: {}, shows: ['aria-label="News"', 'href="/#/news"', 'href="/#/news/headlines"', 'href="/#/news/hourly"', 'href="/#/news/sources"', 'aria-current="page"', ">Headlines</a>"], hides: ['href="/#/news/shadow"'] },
  { name: "N2Today", View: ({ d }) => <NewsTodayView d={d?.daily} />, fixture: n2Daily, shows: ['data-news-tab="today"', "Today&#x27;s news", "Gold leans bullish", "Central bank buying stays firm", "Gold ▲ +0.8%", "DXY ▼ -0.3%", "WTI · 0%", "USDT mcap —", "6 headlines", "1 geopolitical", "never an order", 'href="/#/calendar"'], hides: ["CorrectionControl", "ev:"] },
  { name: "N2TodayNone", View: () => <NewsTodayView d={null} />, fixture: {}, shows: ["No news analysis yet."] },
  { name: "N2HeadlinesAll", View: ({ d }) => <HeadlinesView d={d?.daily} />, fixture: n2Daily, shows: ['data-news-tab="headlines"', 'aria-pressed="true"', "Fed officials signal patience", "A slower path for real yields supports gold.", "Markets await US jobs report", "untagged", 'rel="noopener noreferrer"', "Oil flat as OPEC+ holds output"], hides: ["javascript:"] },
  { name: "N2HeadlinesBear", View: ({ d }) => <HeadlinesView d={d?.daily} filter="BEARISH" />, fixture: n2Daily, shows: ["Dollar steadies ahead of payrolls"], hides: ["Fed officials signal patience", "Markets await US jobs report"] },
  { name: "N2HeadlinesGeo", View: ({ d }) => <HeadlinesView d={d?.daily} filter="geopolitics" />, fixture: n2Daily, shows: ["Missile strikes in the Middle East lift safe-haven demand", "Geopolitics", "Escalation supports gold as a safe haven."], hides: ["Dollar steadies ahead of payrolls"] },
  { name: "N2HeadlinesGeoNone", View: ({ d }) => <HeadlinesView d={{ ...d?.daily, items: (d?.daily?.items ?? []).filter((i: any) => !i?.symbols?.includes?.("GEOPOLITICS")) }} filter="geopolitics" />, fixture: n2Daily, shows: ["No geopolitical headline in this window.", "Geopolitics <span"], hides: ["Missile strikes"] },
  { name: "N2HeadlinesEmpty", View: () => <HeadlinesView d={{ items: [] }} />, fixture: {}, shows: ["No headlines in this window."] },
  { name: "N2Hourly", View: ({ d }) => <HourlyView list={d} />, fixture: n2Hourly, shows: ['data-news-tab="hourly"', "12-04 13:00 UTC", "none (ingest only)", ">7<", 'aria-expanded="false"'], hides: ["data-news-detail"] },
  { name: "N2HourlyOpen", View: ({ d }) => <HourlyView list={n2Hourly} open="news:2026-12-04T13" detail={d} />, fixture: n2Analysis, shows: ['data-news-detail="news:2026-12-04T13"', ">Hide<", "stores its headlines only", "rss:fed-watch · 2", "gdelt · 1", "Gold holds gains in Asia"], hides: ["Analyst ·"] },
  { name: "N2HourlyModel", View: ({ d }) => <HourlyView list={n2Hourly} open="news:2026-12-04T13" detail={{ ...d, analyst_model: "analyst-model", analyst_output: "Gold bid on softer yields." }} />, fixture: n2Analysis, shows: ["Analyst · analyst-model", "Gold bid on softer yields."], hides: ["stores its headlines only", "Counselor"] },
  { name: "N2HourlyNone", View: () => <HourlyView list={{ items: [] }} />, fixture: {}, shows: ["No hourly news ingest yet."] }
];

// N2a (owner 2026-12-06: "tab news juga harus tetap ada seperti sebelumnya ... History news sekarang malah hilang"): the War
// Room's News tab, first and open on load, with the day's whole headline history; Fundamental › News is the breakdown.
const N2A_VIEWS: Entry[] = [
  { name: "N2aWarRoomNewsTab", View: ({ d }) => (d?.daily ? <NewsTab d={d.daily} /> : null), fixture: n2Daily, shows: ["News conclusion", "Gold leans bullish", "6 headlines", "Fed officials signal patience", "Markets await US jobs report", "A slower path for real yields supports gold.", "untagged", 'href="/#/news"'] }
];

// WR2 (owner "Ok semua", 2026-12-06): the witness board and the Macro witness over synthetic decisions (no price), before
// and after the engine's SW1/SW1b (STRATEGY as context; MACRO and MACRO_DRIVERS merged): the UI reads counts and parts.
// N3 (owner 2026-12-06): Fundamental › Analysis and Technical › Analysis over #882's sample record (placeholder ids, no
// price) and the views' own fixtures: the parts, each chart's drawing and legend, a missing ref, the 1m/5m harmonics.
const N3_VIEWS: Entry[] = [
  { name: "N3TechnicalSw2", View: ({ d }) => <TechnicalAnalysisView parts={d} patterns={n3Patterns} harmonics={n3Harmonics} orb={n3Orb} />, fixture: n3Sample, shows: ["Technical signal source", "Weight split", "Trend by timeframe", 'data-tf-chart="15m"', 'data-tf-chart="1D"', "1m and 5m harmonics"] },
  { name: "N3TechnicalJoined", View: ({ d }) => <TechnicalAnalysisView parts={d} patterns={n3Patterns} harmonics={n3Harmonics} orb={n3Orb} />, fixture: n3Joined, shows: ["stale, left out", "not in the view now: nothing drawn"] },
  { name: "N3TechnicalBeforeSw2", View: () => <TechnicalAnalysisView parts={{ error: "Not found" }} patterns={n3Patterns} harmonics={n3Harmonics} orb={n3Orb} />, fixture: {}, shows: ["arrives with the engine&#x27;s SW2", 'data-tf-chart="4H"'] },
  { name: "N3FastHarmonics", View: () => <FastHarmonicsRow view={n3Harmonics} />, fixture: {}, shows: ["1m and 5m harmonics", 'href="/#/harmonics"'] },
  { name: "N3MacroSw2", View: ({ d }) => <MacroWitnessView witnesses={[d?.macro]} extras={{ calendar: <CalendarReleasesView cal={null} /> }} />, fixture: n3Sample, shows: ["Weight split", "Narrative, not counted", 'href="/#/news"', "Economic calendar"] }
];

// Algo Labs' Omega PM shadow section (components/PmShadowSection.tsx) over test/fixtures/nexus-pm-shadow/*.json, the
// answers of test/support/nexus-pm-shadow-seed.mjs through the real shadowSummary, shadowPositions and shadowGate.
const PM_SHADOW_FAILED = { ...pmShadowMixed, last_run: { status: "failed", reason: "error", at: pmShadowMixed.last_run.at } };
const PM_SHADOW_VIEWS: Entry[] = [
  { name: "PmShadowMixed", View: ({ d }) => <PmShadowSection d={d} />, fixture: pmShadowMixed,
    shows: ["Omega PM shadow", "pm_shadow · record", "window 90 days", "36 closed with R", "2 open, tracking", "10 Dec 10:35 UTC · 10 Dec 17:35 GMT+7", "inside the draft thresholds",
      "outside: sign p ≥ 0.05, drawdown 1.33R &gt; 1R", "collecting 8/30", "info only", "not decided yet", "no_tp 6", "no_r 1", "3 owner-modified positions", "▲ long", "▼ short", "−0.50R", "+0.25R",
      "row p118", "Omega&#x27;s result", "+1.14R", "kept Omega&#x27;s exit", "exits bar 28 · +1.33R · ΔR +0.19R", "Omega closed (bar 24)"],
    hides: ["meets", "passes", "ticket", "Collecting: no family", "Last run", "Pick a position"] },
  { name: "PmShadowDrillOpen", View: ({ d }) => <PmShadowSection d={d} initialKey="p121" />, fixture: pmShadowMixed,
    shows: ["row p121", "▲ long · open, tracking", "running, bar 14 · trail_stop, stop at +0.70R", "stop_to_be, stop at 0R"], hides: ["ticket", "row p118"] },
  { name: "PmShadowCollecting", View: ({ d }) => <PmShadowSection d={d} />, fixture: pmShadowCollecting,
    shows: ["Collecting: no family has 30 positions", "collecting 1/30", "6 closed with R"], hides: ["inside the draft thresholds", "outside:"] },
  { name: "PmShadowNoBars", View: ({ d }) => <PmShadowSection d={d} />, fixture: pmShadowNoBars,
    shows: ["Last run found no broker bars, so nothing was replayed", "broker corpus stale over 10 min", "from earlier runs", "text-late"] },
  { name: "PmShadowRunFailed", View: ({ d }) => <PmShadowSection d={d} />, fixture: PM_SHADOW_FAILED,
    shows: ["Last run failed and recorded nothing", "text-fault", "inside the draft thresholds"], hides: ["(error)"] },
  { name: "PmShadowOff", View: ({ d }) => <PmShadowSection d={d} />, fixture: pmShadowOff,
    shows: ["Shadow off", "pm_shadow · off", "AL_INTEGRATION pm_shadow is off"], hides: ["Family", "Positions"] },
  { name: "PmShadowUnread", View: ({ d }) => <PmShadowSection d={d?.pm_shadow} error={typeof d?.error === "string" ? d.error : null} />, fixture: { error: "502 proxy_failed" },
    shows: ["GET /api/algo-labs · 502 proxy_failed", "next good read"] },
  // The Omega page's one PM shadow line (components/OmegaPmShadowLine.tsx) over the same fixtures as GET /api/algo-labs bodies.
  { name: "OmegaPmLineRecord", View: ({ d }) => <OmegaPmShadowLineView d={d} />, fixture: { pm_shadow: pmShadowMixed },
    shows: ["PM shadow", "record only", "36 closed positions in 90 d", "2 open, tracking", "largest mean ΔR trail +0.28R", "2 of 6 families have 30+ acted", "gate not decided yet", "/#/algo-labs/pm-shadow"],
    hides: ["passes", "meets", "graduat", "ticket"] },
  { name: "OmegaPmLineCollecting", View: ({ d }) => <OmegaPmShadowLineView d={d} />, fixture: { pm_shadow: pmShadowCollecting },
    shows: ["collecting 5/30", "gate not decided yet"], hides: ["families have"] },
  { name: "OmegaPmLineNoBars", View: ({ d }) => <OmegaPmShadowLineView d={d} />, fixture: { pm_shadow: pmShadowNoBars },
    shows: ["last run found no broker bars, so nothing was replayed", "text-late"] },
  { name: "OmegaPmLineOff", View: ({ d }) => <OmegaPmShadowLineView d={d} />, fixture: { pm_shadow: pmShadowOff },
    shows: ["off: AL_INTEGRATION pm_shadow is off, so nothing is recorded"], hides: ["closed position", "gate not decided yet"] },
  { name: "OmegaPmLineUnread", View: ({ d }) => <OmegaPmShadowLineView d={null} error={typeof d?.error === "string" ? d.error : null} />, fixture: { error: "502 proxy_failed" },
    shows: ["not read just now; Omega does not depend on it"], hides: ["502", "text-fault", "role=\"alert\""] }
];

// The Algo Labs page (redesign, mockup 2) over test/fixtures/nexus-algo-labs/*.json, the answers of
// test/support/nexus-algo-labs-seed.mjs through the real summarizePaperTrades, shadow1rSummary, paperByNoise, planRForm,
// zoneDistAtr and the noise readings. The 5m chart panel is back on top as it was (owner 2026-12-10), with its price
// labels; outside that panel the markup carries no price (test/nexus-algo-labs-page.test.mjs ALP2 scans for them).
export const AL_NOW = Date.parse("2026-12-10T09:40:20.000Z");
const AL_TICK = { symbol: "XAUUSD", bid: 4212.31, ask: 4212.59, mid: 4212.45, spread: 0.28, at_ms: AL_NOW - 4_000, source: "feed" };
const AL_UNREAD: Poll = { data: null, error: "/api/algo-labs 502 proxy_failed", loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 60_000 };
const AL_TRADE_KEY = String((algoLabs as any).paper.recent_trades[2].trade_key);
export const ALGO_LABS_VIEWS: Entry[] = [
  { name: "AlgoLabsOverview", View: ({ d }) => <AlgoLabsView data={d} tick={AL_TICK} now={AL_NOW} initialTab="records" />, fixture: algoLabs,
    shows: ["Signal now · 5m", "Trend across timeframes", "Checks on the signal", "No block", "1 boost · 4 pass · 1 caution · 1 off", ">paper<", "entries open", "4 s", "Paper trades",
      "stop at entry", "TP1 2.14R", "Same trades, two targets", 'data-curve-points="42"', "+1R target · record only, not applied", "Graduation to demo", "1 of 4 met", "needs 1.30", "at most 8R",
      "By session", "By pattern", "By market noise at entry", "Recent trades", "+1R arm", "Omega PM shadow", "Supporting analysis", "Order-block volume by pattern",
      "Targets above and below", "Market noise now", "Support 2 · Resistance 1 · Bear div 0 · Bull div 1", "1.32 ATR", "0.6 ATR below price",
      "HTF zone confirms"],
    hides: ["Bid ", "Ask ", "Spr ", "Live Mid", "ALGO_LABS_MODE ·", "text-bull\">+", "Algo Labs Chart · 5m", "data-al-cockpit", "S&amp;D", "upply", "emand"] },
  { name: "AlgoLabsSupportOpen", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} openSupport={["ob", "targets", "noise"]} initialTab="records" />, fixture: algoLabs,
    shows: ["Order-block volume", "mitigated 34%", "Formation", "▲ Above price", "▼ Below price", "PDH", "Gartley T1", "EQL pool", "What it is for", "Efficiency"],
    hides: [] },
  { name: "AlgoLabsTradeOpen", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} initialTradeKey={AL_TRADE_KEY} initialTab="records" />, fixture: algoLabs,
    shows: ["Plan exit and the +1R arm", "The trade", "Market noise at entry", "Its own rank", "ATR from entry", "not applied", 'aria-expanded="true"'] },
  { name: "AlgoLabsFew", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} initialTab="records" />, fixture: algoLabsFew,
    shows: ["3 closed trades so far", "The two curves appear once 20 trades have closed", "no losses", "not read under 20 closed trades", "Profit factor"], hides: ["data-curve-points"] },
  { name: "AlgoLabsEmpty", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} initialTab="records" />, fixture: algoLabsEmpty,
    shows: ["· WAIT", "No paper plan on this bar", "No closed trades yet", "—, no trades", "No paper trades recorded yet", "0 of 100"], hides: ["data-curve-points", "data-open-trade"] },
  { name: "AlgoLabsUnread", View: () => <AlgoLabsView data={null} poll={AL_UNREAD} />, fixture: {},
    shows: ["/api/algo-labs 502 proxy_failed", "retry ", "Retry now"], hides: ["Paper trades", ">paper<", "Nothing on this page is shown"] },
  // The cockpit (owner 2026-12-10, the default tab): the 5m chart as it was, then the lamp rail and the instruments,
  // the switch rack over test/fixtures/nexus-algo-cockpit/feature-switches.json (today: AL_INTEGRATION read only, the
  // other two rows not served yet; live: all three writable, AL_INTEGRATION requested on and effective record).
  { name: "AlgoCockpitOverview", View: ({ d }) => <AlgoLabsView data={d} tick={AL_TICK} now={AL_NOW} fs={(cockpitFs as any).today} />, fixture: algoLabs,
    shows: ["Algo Labs Chart · 5m (288 closed bars + live forming bar)", "Sim Plan", "data-al-cockpit", 'data-lamp="mode"', "Omega gate", "clear", "2.1/4R", "demote", "▲ BUY", "2.14",
      "LIMIT · 6b", "1.32 ATR", "2.14 · 3.64R", 'data-attitude="1H"', "LIQ", "AMD+", "ORB", "PRJ", "GO", "1 boost · 4 pass · 1 caution · 1 off", "Chaos", "5m <span", "turb",
      "▲ long", "London · be protected", "stop · BE", "TP1 2.14R", "TP2 3.64R", "14/36", 'data-equity-points="42"', "+1R arm", "29%", "0.95", "−0.02R", "6.4R", "88%",
      "Graduation to demo", "42/100", "not decided", "be_1r", 'href="/#/algo-labs/pm-shadow"', "Signal → Omega", 'href="/#/switches"', 'data-switch-live="no"',
      "not a switch yet", "read only", 'aria-selected="true"'],
    hides: ["Paper trades", "Supporting analysis", "Signal now · 5m", 'data-switch-live="yes"', "text-bull\">+", "data-switch-drift"] },
  { name: "AlgoCockpitFew", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} fs={(cockpitFs as any).today} />, fixture: algoLabsFew,
    shows: ["data-al-cockpit", "no open trade", "collecting 3/20", "∞", "no losses"], hides: ["data-open-trade-tape", "data-equity-points", ">99<"] },
  { name: "AlgoCockpitEmpty", View: ({ d }) => <AlgoLabsView data={d} now={AL_NOW} fs={(cockpitFs as any).today} />, fixture: algoLabsEmpty,
    shows: ["◆ WAIT", "no open trade", "collecting 0/20", "Graduation to demo", "0/100"], hides: ["data-open-trade-tape", "data-equity-points"] },
  { name: "AlgoCockpitSwitchesLive", View: ({ d }) => <AlgoLabsView data={d} tick={AL_TICK} now={AL_NOW} fs={(cockpitFs as any).live} />, fixture: algoLabs,
    shows: ['data-switch="ALGO_LABS_MODE" data-switch-live="yes"', 'data-switch="AL_INTEGRATION" data-switch-live="yes"', 'data-switch="ALGO_LABS_SELF_DEFENSE_ENFORCE" data-switch-live="yes"',
      'data-rack-read="yes"', "requested on · effective record", 'role="switch"'],
    hides: ["not a switch yet", "owner only"] },
  // AL_INTEGRATION as production serves it since #964 (pm_shadow=record,guard=record, effective_surfaces in the server's
  // order): a line per surface, guard included (Orchestrator 2026-12-11: a save from the rack must not drop it).
  { name: "AlgoCockpitSwitchesGuard", View: ({ d }) => <AlgoLabsView data={d} tick={AL_TICK} now={AL_NOW} fs={AL_FS_GUARD} />, fixture: algoLabs,
    shows: ['data-surface="pm_shadow"', 'data-surface="signal_stamp"', 'data-surface="witness"', 'data-surface="guard"', 'aria-label="AL_INTEGRATION guard"', 'data-switch="AL_INTEGRATION" data-switch-live="yes"'],
    hides: ["requested on · effective record"] }
];

/** cockpitFs.live with AL_INTEGRATION as production serves it (#964): four surfaces, effective_surfaces, every canonical value. */
const AL_GUARD_ORDER = ["pm_shadow", "signal_stamp", "witness", "guard"];
const AL_GUARD_VALUES = AL_GUARD_ORDER.reduce<Record<string, string>[]>((acc, k) => acc.flatMap((p) => ["off", "record", "on"].map((m) => ({ ...p, [k]: m }))), [{}])
  .map((p) => AL_GUARD_ORDER.filter((k) => p[k] !== "off").map((k) => `${k}=${p[k]}`).join(",") || "off");
const AL_FS_GUARD = {
  ...(cockpitFs as any).live,
  switches: (cockpitFs as any).live.switches.map((r: any) => r.key !== "AL_INTEGRATION" ? r : {
    ...r, values: AL_GUARD_VALUES, value: "pm_shadow=record,guard=record", effective: "pm_shadow=record,guard=record",
    effective_surfaces: Object.fromEntries(AL_GUARD_ORDER.map((k) => { const m = k === "pm_shadow" || k === "guard" ? "record" : "off"; return [k, { requested: m, effective: m, on_path_built: k === "guard", note: null }]; }))
  })
};

/**
 * War Room › Cockpit and Records (owner 2026-12-11): the cockpit over the WR2 decision (WAIT, no plan) and a BUY with
 * the engine's plan, the owner and a viewer, the switch rack locked (read only, missing, unread) and live, a requested
 * value differing from the effective one, the server's mode pin; then the Records tab. The fixture is the whole read
 * (conclusion, calendar, HUD levels, switches, trading mode), so the check's null variants reach every part. The chart
 * slot is a placeholder: PriceChart is unchanged and not part of these views.
 */
const WRC_CHART = <div data-chart-slot="" />;
const wrcTm = (m: any, now = WR_NOW): TradingMode => {
  const sel = m && typeof m === "object" ? { auto: m.auto === true, owner_pinned: m.owner_pinned === true, last_switch: m.last_switch ?? null } : null;
  const mode = typeof m?.mode === "string" ? m.mode : null;
  return { mode, pinned: m?.pinned === true, error: typeof m?.error === "string" ? m.error : null, sel, lastAuto: lastAutoOf(sel, mode, now), postMode: async () => {}, changeMode: async () => {}, reload: async () => {} };
};
const wrcRead = (conclusion: unknown, fs: unknown, mode: unknown = wrcMode) => ({ conclusion, cal: WR_CAL, levels: (wrcLevels as any).levels, fs, mode });
const wrcCockpit = (role: "owner" | "viewer" | "checking") => ({ d }: { d: any }) => (
  <WarRoomCockpitView e={d?.conclusion?.engine ?? null} s={d?.conclusion?.global?.strategy ?? null} cal={d?.cal ?? null} levels={d?.levels ?? null}
    fs={d?.fs ?? null} tm={wrcTm(d?.mode)} role={role} now={WR_NOW} chart={WRC_CHART} />
);
const WRC_INSTS = ['data-inst="decision"', 'data-inst="quorum"', 'data-inst="guardrails"', 'data-inst="event"', 'data-inst="witnesses"', 'data-inst="rooms"', 'data-inst="plan"', 'data-inst="controls"', 'data-inst="session"', 'data-inst="sentiment"', 'data-inst="algo-labs"'];
export const WARROOM_COCKPIT_VIEWS: Entry[] = [
  { name: "WrCockpitWait", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).live),
    shows: [...WRC_INSTS, "data-wr-rail", "data-chart-slot", "◆ WAIT", 'data-lamp="plan-none"', "Long setup forming at the 4H demand.", "Non-Farm Employment Change", "in 1h 27m", "14:00 UTC · 21:00 GMT+7", "intraday · auto",
      "London + New York", "clear · in 1h 27m", 'data-switch="ENTRY_ZONE_MODE" data-switch-live="yes"', 'data-switch="LIMIT_SIGNAL_MODE" data-switch-live="yes"', 'data-switch="LIMIT_RR_MODE" data-switch-live="yes"', 'data-switch="LIMIT_TP_MAX_R" data-switch-live="yes"',
      'data-switch="TREND_CONTINUATION_MODE" data-switch-live="yes"', 'aria-label="LIMIT_TP_MAX_R up"', 'data-switch="TRADING_MODE" data-switch-live="yes"', "data-mode-veto", "Veto · swing", "data-regime", 'data-guard="confirmation" data-pass="no"', "data-lean-band", 'data-room="D1"', 'data-room="M15"', "5m trigger"],
    hides: ["data-plan-tape", "Signal → Omega", "KeyLevels", "Camarilla", "data-switches-link", 'data-room="M5"'] },
  { name: "WrCockpitBuy", View: wrcCockpit("owner"), fixture: wrcRead(wrcBuy, (wrcFs as any).live),
    shows: ["▲ BUY", 'data-plan="BUY"', "data-plan-tape", "+1.49R", "+2.76R", "−0.16R … +0.16R", "+0.27R", "buy confirmed", 'data-guard="confirmation" data-pass="yes"', "engine",
      'data-al="guard" data-al-mode="none"', 'data-al="levels" data-al-mode="none"', 'data-al="witness" data-al-mode="none"', 'data-al="filter" data-al-mode="none"', "5m bar —"], hides: ['data-lamp="plan-none"', "not read", 'data-room="M5"'] },
  // Algo Labs (owner 2026-12-12): the four record stamps, made by the server's own builders, read only; no price.
  { name: "WrCockpitAlStamps", View: wrcCockpit("owner"), fixture: wrcRead(wrcBuyAl, (wrcFs as any).live),
    shows: ['data-al="guard" data-al-mode="record"', 'data-al="levels" data-al-mode="record"', 'data-al="witness" data-al-mode="record"', 'data-al="filter" data-al-mode="record"',
      "5m bar 13:55 UTC · 20:55 GMT+7", 'data-al-cell="would hold"', "▼ SELL", 'data-al-cell="zones"', "▲ bullish", "fails zone, targets", "fails MTF, veto and blocks, validators, macro"], hides: ["not read", "data-al-cell=\"joined\""] },
  // Since #994 an unread filter item is skipped: news and macro unread on the BUY side, the SELL side's macro unread.
  { name: "WrCockpitAlUnreadSkipped", View: wrcCockpit("owner"), fixture: wrcRead({ ...(wrcBuyAl as any), engine: { ...(wrcBuyAl as any).engine, al_filter: { ...(wrcBuyAl as any).engine.al_filter,
      items: { BUY: { ...(wrcBuyAl as any).engine.al_filter.items.BUY, g: null, h: null }, SELL: { ...Object.fromEntries("abcdefghijkl".split("").map((x) => [x, true])), h: null } },
      all_pass: { BUY: false, SELL: true }, nulls: { BUY: 2, SELL: 1 } } } }, (wrcFs as any).live),
    shows: ['data-al="filter" data-al-mode="record"', "fails zone, targets · 2 unread, skipped", "all pass · 1 unread, skipped", "unread items are skipped"], hides: ["fails MTF", "fails zone, targets, news", "not all-pass"] },
  { name: "WrCockpitViewer", View: wrcCockpit("viewer"), fixture: wrcRead(wr2After, (wrcFs as any).live),
    shows: ['data-switch="ENTRY_ZONE_MODE" data-switch-live="no"', 'data-switch="LIMIT_SIGNAL_MODE" data-switch-live="no"', 'data-switch="TRADING_MODE" data-switch-live="no"', "owner only"], hides: ['data-switch-live="yes"', "data-mode-veto", "data-mode-auto"] },
  { name: "WrCockpitReadOnly", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).readonly),
    shows: ['data-switch="ENTRY_ZONE_MODE" data-switch-live="yes"', 'data-switch="LIMIT_SIGNAL_MODE" data-switch-live="no"', 'data-switch="LIMIT_TP_MAX_R" data-switch-live="no"', 'data-switch="LIMIT_RR_MODE" data-switch-live="yes"', "read only"], hides: ["data-switches-link"] },
  { name: "WrCockpitMissing", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).missing),
    shows: ['data-switch="LIMIT_SIGNAL_MODE" data-switch-live="no"', 'data-switch="TREND_CONTINUATION_MODE" data-switch-live="no"', "not a switch yet"] },
  { name: "WrCockpitFsViewer", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).viewer),
    shows: ['data-switch="ENTRY_ZONE_MODE" data-switch-live="no"', "owner only"] },
  { name: "WrCockpitDrift", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).drift), shows: ["requested on · effective record", 'data-effective="record"'] },
  { name: "WrCockpitServerPin", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).live, { mode: "swing", pinned: true, auto: false }),
    shows: ["server pin", 'data-switch="TRADING_MODE" data-switch-live="no"', "pinned by the server (TRADING_MODE)", "current intraday"], hides: ["data-mode-auto"] },
  { name: "WrCockpitOwnerPin", View: wrcCockpit("owner"), fixture: wrcRead(wr2After, (wrcFs as any).live, { mode: "intraday", pinned: false, auto: false, owner_pinned: true, last_switch: null }),
    shows: ["owner pin", "data-mode-auto"], hides: ["data-mode-veto"] },
  { name: "WrCockpitUnread", View: wrcCockpit("checking"), fixture: { conclusion: null, cal: null, levels: null, fs: null, mode: null },
    shows: [...WRC_INSTS, "switches not read", "calendar unread", "regime unread", "no signal sources", "◆ WAIT"] },
  { name: "WrRecords", View: ({ d }) => <WarRoomRecordsView e={d?.engine ?? null} s={d?.global?.strategy ?? null} threads={<div data-threads-slot="" />} />, fixture: wr2After,
    shows: ["data-wr-records", "data-threads-slot", "The higher timeframes lean long", "D1 and 4H rooms lean long with higher lows.", "15m structure is short-term bearish.", "High-impact USD release inside the next two hours", "no 5m confirmation yet", "confidence 0.52 under 0.55",
      "Signal source notes", "4H room: pullback into a fresh order block.", "Market context", "Macro 24h", 'data-record="context"'] },
  { name: "WrRecordsEmpty", View: ({ d }) => <WarRoomRecordsView e={d?.engine ?? null} s={d?.global?.strategy ?? null} />, fixture: { engine: null, global: null }, shows: ["No decision yet.", "No guardrails on this decision.", "No signal source notes.", "No market context."] },
  { name: "WrTabsCockpit", View: () => <WarRoomView cockpit={<div data-cockpit-slot="" />} records={<div data-records-slot="" />} />, fixture: {},
    shows: ['role="tablist" aria-label="War Room view"', 'id="wr-tab-cockpit" aria-selected="true"', 'id="wr-tab-records" aria-selected="false"', "data-cockpit-slot"], hides: ["data-records-slot"] },
  { name: "WrTabsRecords", View: () => <WarRoomView initialTab="records" cockpit={<div data-cockpit-slot="" />} records={<div data-records-slot="" />} />, fixture: {},
    shows: ['id="wr-tab-records" aria-selected="true"', "data-records-slot"], hides: ["data-cockpit-slot"] }
];

const WR2_VIEWS: Entry[] = [
  { name: "Wr2BoardBeforeSw1", View: ({ d }) => <WitnessBoard witnesses={d?.engine?.witnesses} band={d?.engine?.rules?.quorum_lean_band} />, fixture: wr2Before, shows: ["Signal sources that vote (12)", "Context, not counted (2)", ">Strategy<", "Macro 24h", 'href="/#/fundamental-analysis"', "data-witness-context"], hides: ["context, not counted"] },
  { name: "Wr2BoardAfterSw1", View: ({ d }) => <WitnessBoard witnesses={d?.engine?.witnesses} band={d?.engine?.rules?.quorum_lean_band} />, fixture: wr2After, shows: ["Signal sources that vote (10)", "Context, not counted (3)", "context, not counted", 'href="/#/fundamental-analysis"'], hides: ["Macro 24h"] },
  { name: "Wr2Quorum", View: ({ d }) => <QuorumMeter q={d?.engine?.quorum} need={d?.engine?.quorum?.share_needed_above} />, fixture: wr2After, shows: ["Weighted vote", "+24", "▲ 71%", "▼ 29%", "needs &gt; 50% a side", "bg-bull-fill", "bg-neutral-fill", "bg-bear-fill"] },
  { name: "Wr2MacroMerged", View: ({ d }) => <MacroWitnessView witnesses={d?.engine?.witnesses} />, fixture: wr2After, shows: ["Macro signal source", 'data-macro-witness="merged"', "Macro War Room", "confidence", "Drivers: DXY and US 10Y", "DXY −0.3% over 24h, US 10Y −4 bp", "Counts in the weighted vote"], hides: ["left out, stale", "predates the merge"] },
  { name: "Wr2MacroStale", View: ({ d }) => <MacroWitnessView witnesses={d?.engine?.witnesses} />, fixture: wr2Stale, shows: ["left out, stale", 'data-macro-part="Drivers: DXY and US 10Y"', "opacity-50"] },
  { name: "Wr2MacroSw2", View: ({ d }) => <MacroWitnessView witnesses={d?.engine?.witnesses} />, fixture: wr2Sw2, shows: ["Economic calendar", "Narrative, not counted", "data-macro-context", "Drivers: DXY and US 10Y"] },
  { name: "Wr2MacroTwoCards", View: ({ d }) => <MacroWitnessView witnesses={d?.engine?.witnesses} />, fixture: wr2Before, shows: ['data-macro-witness="two-cards"', "predates the merge", "Macro War Room", "Drivers: DXY and US 10Y"] },
  // War Room › Cockpit and Records (owner 2026-12-11), inside this array so the registry's order stays.
  ...WARROOM_COCKPIT_VIEWS
];

export const VIEWS: Entry[] = [
  {
    name: "ZonesHeld", View: ({ d }) => <ZonesView d={d} switches={zonesSwitches} />, fixture: zonesHeld,
    shows: [...ZONES_PANELS, ...HELD_SPAN, "Supply &amp; Demand", "Technical · Z5 · demand and supply zones", "zone readings on", "cryptophys.zones-view.v1", "03:40 UTC · 10:40 GMT+7",
      "checked 11-24 07:22 UTC · 14:22 GMT+7", ">Setup<", "href=\"/#/zones/setup\"", "bg-late-fill", ">clear<", "no hold", "rule:tp_typed", "rule:stop_skip", ">block<",
      "edge +0.059", "own 43% n153 · untyped 37% n86", "+0.15R", "+0.10R vs +0.30R", "+0.05R vs +0.20R", "tripped", "Rule version tp1_kz:on+zone_ahead@1+debias_quorum@2+witness_rule@sw2.",
      "30 days · prior 20", "▲</span> demand", "▼</span> supply", "untyped", "from_above", "All readings", ">245<", ">40%<", ">0.62<", ">0.51<", "aria-sort=\"ascending\"",
      "▲ BUY", "▼ SELL", "−0.15R", "75%", "100%", "−0.1 · 0 · +0.4R", "−0.20R", "7 days · 672 decisions", "WAIT", ">24<",
      "intent:level_source_zone", "pm:zone_trail", "−0.009R", "−0.017R", ">advisory<", ">16<", NO_EFFECT_NOTE],
    hides: ["no breaker tick yet", ">0 readings · ", ">0 resolved · ", "sample", "price", "feed scale", "broker scale", "also seen by"],
    missing: [zonesOffBody]
  },
  { name: "ZonesHeldNoSwitches", View: ({ d }) => <ZonesView d={d} switches={null} />, fixture: zonesLegacy, shows: ["bg-late-fill", "rule:tp_typed"], hides: [">since<", ">until<"] },
  { name: "ZonesHeldOwnTimesNoSwitches", View: ({ d }) => <ZonesView d={d} switches={null} />, fixture: zonesHeld, shows: ["bg-late-fill", "rule:tp_typed", ">since<", ">until<"] },
  { name: "ZonesHeldOwnTimes", View: ({ d }) => <ZonesView d={d} switches={zonesSwitches} />, fixture: ZONES_OWN_TIMES, shows: ["11-24 08:00 UTC · 15:00 GMT+7", "12-01 08:00 UTC · 15:00 GMT+7", "12-01 07:22 UTC · 14:22 GMT+7"] },
  { name: "ZonesEffective", View: ({ d }) => <ZonesView d={d} switches={zonesSwitches} />, fixture: ZONES_EFFECTIVE, shows: [`Held: tp joins ZONE_AIM_OFF for the run while Z2b has it on. ${NO_EFFECT_NOTE}`], hides: [`Held: stop joins ZONE_AIM_OFF for the run while Z2b has it on. ${NO_EFFECT_NOTE}`] },
  { name: "ZonesClear", View: ({ d }) => <ZonesView d={d} switches={null} />, fixture: zonesClear,
    shows: [">clear<", "no hold", "n &lt; 30", "— vs —", "n0", "edge +0.059", "0 resolved · 30 days", "Fills once zone_ahead holds a decision back and its setup resolves.", "Fills while a Z2b rule (tp, stop) is on and its plans resolve.", "0 zone-attributed closes · 30 days", "no advisory"],
    hides: ["bg-late-fill", ">tripped<", ">since<"] },
  { name: "ZonesEmpty", View: ({ d }) => <ZonesView d={d} switches={null} />, fixture: zonesEmpty,
    shows: [...ZONES_PANELS, "zone readings on", "no breaker tick yet", "The breaker ticks hourly once ZONE_READINGS is on.", "0 readings · 30 days", "Readings arrive once a decision&#x27;s 8 closed 15m bars are in.",
      "0 decisions · 7 days", "Fills from the Decision Engine&#x27;s records.", "0 zone-attributed closes · 30 days", "Fills when Omega closes a trade a zone placed or managed.", "no advisory"],
    hides: ["Checks", "All readings", "checked "] },
  { name: "ZonesOff", View: ZonesView, fixture: zonesOffBody, shows: ["Supply &amp; Demand", "zone readings off", "ZONE_READINGS off · nothing recorded, no hold reaches a decision", "/api/zones 404 · zone_readings_off", ">Setup<", "href=\"/#/zones/setup\""], hides: ["zone readings on", "Zone breaker", "href=\"/#/switches\""] },
  { name: "ZonesUnread500", View: ({ d }) => <ZonesUnread poll={zonesUnread(`/api/zones 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: zonesErrorBody, shows: ["/api/zones 500 zones_unavailable", "retry 2m", "last ok", "Retry now", "zone readings on"] },
  { name: "ZonesUnread502", View: ({ d }) => <ZonesUnread poll={zonesUnread(`/api/zones 502 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "proxy_failed" }, shows: ["/api/zones 502 proxy_failed", "Retry now"], hides: ["zone readings on"] },
  { name: "ZonesStale", View: ({ d }) => <ZonesView d={d} switches={zonesSwitches} poll={zonesStale} />, fixture: zonesHeld, shows: ["stale", "Retry now", "Zone breaker", "rule:tp_typed"] },
  { name: "ZonesLoading", View: () => <ZonesLoading />, fixture: zonesHeld, shows: ["Supply &amp; Demand", "animate-pulse"], hides: ["zone readings"] },
  { name: "ZonesSortedByN", View: ({ d }) => <ZonesView d={d} initialSort={{ key: "n", dir: "desc" }} />, fixture: zonesHeld, shows: ["aria-sort=\"descending\"", "All readings"] },
  // The breaker and the switches' body as the varied body, so each of their paths is nulled (the page's variants are capped).
  { name: "ZonesBreaker", View: ({ d }) => <BreakerPanel b={breakerOf({ breaker: d }, zonesSwitches)} />, fixture: ZH.breaker, shows: [...HELD_SPAN, "rule:stop_skip", "tripped"] },
  { name: "ZonesSwitches", View: ({ d }) => <ZonesView d={zonesHeld} switches={d} />, fixture: zonesSwitches, shows: [...HELD_SPAN] },
  // Supply & Demand's Setup tab (owner 2026-12-11: a tab of its own on a large page; 11 rows): the zone switches on the shared card.
  { name: "ZonesSetupOwner", View: ({ d }) => <ZonesSetup d={zonesHeld} fs={d} tabs={<ZonesTabs tab="setup" onPick={() => {}} />} />, fixture: fs1Owner,
    shows: ["Supply &amp; Demand", "zone readings on", 'id="zones-tab-setup" aria-selected="true"', 'id="zones-tab-zones" aria-selected="false"', "Zone switches",
      'data-switch-card="ZONE_PRIORITY,ZONE_AHEAD_MODE,SMC_ZONE_AHEAD_MODE,KEY_LEVEL_ZONE_TYPES,ZONE_AIM_OFF,ZONE_AIM_TP,ZONE_SOURCES_OFF,ZONE_READINGS,KEY_LEVEL_SET,SD_LEVELS,WORN_ZONE_OBSTACLE_MODE"', ">ZONE_READINGS<", ">WORN_ZONE_OBSTACLE_MODE<"],
    hides: ["Zone breaker", "switches not read", "not a switch yet", "read only"] },
  { name: "ZonesSetupViewer", View: ({ d }) => <ZonesSetup d={zonesOffBody} fs={d} tabs={<ZonesTabs tab="setup" onPick={() => {}} />} />, fixture: fs1Viewer,
    shows: ["zone readings off", "Zone switches", "read only", ">ZONE_READINGS<"], hides: ['role="switch"', "Zone breaker"] },
  { name: "ZonesTabsOff", View: () => <ZonesView d={zonesOffBody} tabs={<ZonesTabs tab="zones" onPick={() => {}} />} />, fixture: {},
    shows: ['id="zones-tab-zones" aria-selected="true"', 'id="zones-tab-setup" aria-selected="false"', "ZONE_READINGS off · nothing recorded, no hold reaches a decision", "href=\"/#/zones/setup\""], hides: ["Zone switches", "data-switch-card"] },

  {
    name: "FS1Owner", View: SwitchesView, fixture: fs1Owner,
    shows: [...FS1_GROUPS, "Master Switch", "System · owner", "3 overrides", "as of 03:40 UTC · 10:40 GMT+7", "omega_settings", "role=\"switch\"", "aria-pressed=\"true\"",
      "Reset to config: ENTRY_ZONE_MODE", "Reset to config: CFC_MODE", "Reset to default: change_thresholds", "ZONE_SOURCES_OFF", "LIQUIDITY_WITNESS", "LENS_ROOM_LINE", "CALENDAR_CONTRARIAN",
      "aria-label=\"Emergency stop\"", ">era<", ">ev<", "2026-11-25 02:14 UTC · 09:14 GMT+7", "deploy (wrangler.jsonc)", "OMEGA_DEFAULTS"],
    hides: ["read only", "sample", "provisional", "owner@", ".com", "Reset to config: METRIC_REBUTTAL", "Reset to config: ZONE_PRIORITY", "bull"]
  },
  {
    name: "FS1Viewer", View: SwitchesView, fixture: fs1Viewer,
    shows: [...FS1_GROUPS, "System · viewer", "read only", "as of 03:40 UTC · 10:40 GMT+7", "none on", "conf,tpw,limit,skip", "prophet_zone,prophet_best,whale,gabfx,gmi_flag"],
    hides: ["role=\"switch\"", "aria-pressed", "Reset to", "overrides"]
  },
  // System › Master Switch (owner 2026-12-11): the master card first, the rows not moved yet, the engine tiles (option A:
  // links, no write) and the links to the cards that hold the moved rows (War Room 5, Algo Labs 2).
  { name: "MasterSwitchOwner", View: ({ d }) => <MasterSwitchView d={d} tiles={MS_TILES_OWNER} />, fixture: fs1Owner,
    shows: ["Master Switch", ">Master <", "RSI_BREAKER_MODE", "ALGO_LABS_MODE", "data-engine-tiles", 'data-engine="omega" data-tone="ok"', ">active<",
      'data-engine="shadow" data-tone="ok"', 'data-engine="feed" data-tone="ok"', 'href="/#/neurons"', 'href="/#/feeds"', "On their cards", 'data-moved-home="/#/"', 'data-moved-home="/#/councils"', 'data-moved-home="/#/audit"', 'data-moved-home="/#/omega/setup/switches"', 'data-moved-home="/#/gating/setup"', 'data-moved-home="/#/technical-analysis"', 'data-moved-home="/#/algo-labs"', 'data-moved-home="/#/structure"', 'data-moved-home="/#/zones/setup"', 'data-moved-home="/#/liquidity"', 'data-moved-home="/#/amd"', 'data-moved-home="/#/patterns"', 'data-moved-home="/#/harmonics"', 'data-moved-home="/#/orb"', 'data-moved-home="/#/calendar"', 'data-moved-home="/#/news"', 'data-moved-home="/#/shadow"', 'data-moved-home="/#/aether"', 'data-moved-home="/#/strategy"', 'data-moved-home="/#/model/setup"'],
    hides: ["CFC_MODE", "OWNER_CORRECTIONS", "METRIC_REBUTTAL", ">PRE_COUNCIL_GATES_MODE<", ">COUNCIL_CONF_RETRY<", ">GRID_ADAPT_MODE<", ">STRATEGY_VETOES_OFF<", ">TECH_CONFLUENCE_MODE<", ">TC_PM_MODE<", ">MSS_WITNESS_MODE<", ">SMC_STRUCTURE_MODE<", ">ICT_SETUP_MODE<", ">ZONE_PRIORITY<", ">ZONE_READINGS<", ">WORN_ZONE_OBSTACLE_MODE<", ">LIQUIDITY_WITNESS<", ">LENS_ROOM_LINE<", ">LENS_LEVEL_READINGS<", ">SL_LIQUIDITY_BUFFER_MODE<", ">AMD_MODE<", ">AMD_MANIPULATION_GUARD_MODE<", ">AMD_GUARD_SCOPE<", ">AMD_CORROBORATION_MODE<", ">CHART_PATTERNS_MODE<", ">HARMONIC_PATTERNS_MODE<", ">HARMONIC_PRZ_LEVEL_MODE<", ">HARMONIC_NAV_MODE<", ">HARMONIC_1M_PRZ_MODE<", ">ORB_REGIME_ROUTER_MODE<", ">CALENDAR_CONTRARIAN<", ">BLACKOUT_BEFORE_MINUTES<", ">BLACKOUT_AFTER_MINUTES<", ">EVENT_TRIGGER_MODE<", ">NEWS_GEOPOLITICS_MODE<", 'aria-label="Liquidity lens and calendar"', ">MODE_SHADOW_EVIDENCE<", ">MODE_PROBATION<", 'aria-label="Trading-mode evidence"', ">SHADOW_KNOWLEDGE_ENABLED<", ">KNOWLEDGE_VERDICT_POSTS<", ">STRATEGY_AGENTS_LIVE<", ">AGENT_POLICY_MODE<", ">AGENT_VETO_RULE<", 'aria-label="Strategy agents and councils"', ">ROUTER_DECISION<", ">ROUTER_TEXT<", ">CONFIDENCE_CALIBRATION_MODE<", ">MODEL_GBM_CONNECT<", ">RSI_MODE<", ">RSI_META_MODE<", 'aria-label="Knowledge and shadow arms"', ">limit_first<", ">change_thresholds<", ">PM_LINES_OFF<", ">PM_REFUSAL_THROTTLE_MODE<", "ENTRY_ZONE_MODE", "LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "LIMIT_TP_MAX_R", "TREND_CONTINUATION_MODE", "AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE"] },
  // News' switch card (owner 2026-12-11: 1 row, so a card), drawn by the page under its heading above the tab bar.
  { name: "NewsSwitchCard", View: ({ d }) => <SwitchCard page="news" id="news-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['id="news-switches-title"', 'data-switch-card="NEWS_GEOPOLITICS_MODE"', ">NEWS_GEOPOLITICS_MODE<"], hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "NewsSwitchCardViewer", View: ({ d }) => <SwitchCard page="news" id="news-switches" title="Switches" fs={d} />, fixture: fs1Viewer,
    shows: ['id="news-switches-title"', ">NEWS_GEOPOLITICS_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  // Shadow Testing's switch card (owner 2026-12-11: 2 rows, so a card), drawn by the page under its header panel.
  { name: "ShadowSwitchCard", View: ({ d }) => <SwitchCard page="shadow" id="shadow-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['id="shadow-switches-title"', 'data-switch-card="MODE_SHADOW_EVIDENCE,MODE_PROBATION"', ">MODE_SHADOW_EVIDENCE<", ">MODE_PROBATION<"], hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "ShadowSwitchCardViewer", View: ({ d }) => <SwitchCard page="shadow" id="shadow-switches" title="Switches" fs={d} />, fixture: fs1Viewer,
    shows: ['id="shadow-switches-title"', ">MODE_SHADOW_EVIDENCE<", ">MODE_PROBATION<", "read only"], hides: ['role="switch"', 'role="group"'] },
  // Aether's switch card (owner 2026-12-11: 2 rows, so a card), drawn by the page under its header panel in both states.
  { name: "AetherSwitchCard", View: ({ d }) => <SwitchCard page="aether" id="aether-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['id="aether-switches-title"', 'data-switch-card="SHADOW_KNOWLEDGE_ENABLED,KNOWLEDGE_VERDICT_POSTS"', ">SHADOW_KNOWLEDGE_ENABLED<", ">KNOWLEDGE_VERDICT_POSTS<"], hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "AetherSwitchCardViewer", View: ({ d }) => <SwitchCard page="aether" id="aether-switches" title="Switches" fs={d} />, fixture: fs1Viewer,
    shows: ['id="aether-switches-title"', ">SHADOW_KNOWLEDGE_ENABLED<", ">KNOWLEDGE_VERDICT_POSTS<", "read only"], hides: ['role="switch"', 'role="group"'] },
  // Strategy Agents' switch card (owner 2026-12-11: 3 rows, so a card), drawn by the page under its registry panel.
  { name: "StrategySwitchCard", View: ({ d }) => <SwitchCard page="strategy" id="strategy-switches" title="Switches" fs={d} />, fixture: fs1Owner,
    shows: ['id="strategy-switches-title"', 'data-switch-card="STRATEGY_AGENTS_LIVE,AGENT_POLICY_MODE,AGENT_VETO_RULE"', ">STRATEGY_AGENTS_LIVE<", ">AGENT_POLICY_MODE<", ">AGENT_VETO_RULE<"], hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "StrategySwitchCardViewer", View: ({ d }) => <SwitchCard page="strategy" id="strategy-switches" title="Switches" fs={d} />, fixture: fs1Viewer,
    shows: ['id="strategy-switches-title"', ">STRATEGY_AGENTS_LIVE<", ">AGENT_POLICY_MODE<", ">AGENT_VETO_RULE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  // Model Lab's Setup tab (owner 2026-12-11: a tab of its own on a large page; 9 rows): the model switches on the shared card.
  { name: "ModelSetupOwner", View: ({ d }) => <ModelSetup fs={d} tabs={<ModelTabs tab="setup" onPick={() => {}} />} />, fixture: fs1Owner,
    shows: ['id="model-tab-setup" aria-selected="true"', 'id="model-tab-models" aria-selected="false"', 'aria-label="Model Lab"', "Model switches", 'data-switch-card="ROUTER_DECISION,ROUTER_TEXT,CONFIDENCE_CALIBRATION_MODE,MODEL_GBM_CONNECT,MODEL_BASELINE_REGULARIZED,RSI_MODE,RSI_META_MODE,OUTCOME_SCORING_V4_MODE"', ">ROUTER_DECISION<", ">ROUTER_TEXT<", ">CONFIDENCE_CALIBRATION_MODE<", ">MODEL_GBM_CONNECT<", ">RSI_MODE<", ">RSI_META_MODE<"],
    hides: ["Learning pipeline", "switches not read", "not a switch yet", "read only"] },
  { name: "ModelSetupViewer", View: ({ d }) => <ModelSetup fs={d} tabs={<ModelTabs tab="setup" onPick={() => {}} />} />, fixture: fs1Viewer,
    shows: ["Model switches", "read only", ">ROUTER_DECISION<", ">RSI_META_MODE<"], hides: ['role="switch"', 'role="group"', "Learning pipeline"] },
  { name: "MasterSwitchViewer", View: ({ d }) => <MasterSwitchView d={d} tiles={MS_TILES_VIEWER} />, fixture: fs1Viewer,
    shows: ["Master Switch", "System · viewer", "read only", 'data-engine="omega" data-tone="fault"', ">killed<", "owner only", 'data-engine="shadow" data-tone="off"'],
    hides: ["ENTRY_ZONE_MODE", 'role="switch"'] },
  { name: "FS1Revert", View: SwitchesView, fixture: fs1Revert, shows: ["Automatic revert to classic: since 2026-11-24 08:00 UTC · 15:00 GMT+7, until 2026-12-01 08:00 UTC · 15:00 GMT+7."] },
  { name: "FS1ConfigOnly", View: ({ d }) => <SwitchesView d={d} open="ZONE_AHEAD_MODE" />, fixture: fs1Record,
    shows: ["record is set in the config (wrangler.jsonc) and cannot be set here; the panel sets trend or all.", "Set in the config; not settable here"], hides: ["aria-pressed=\"true\">trend<"] },
  { name: "FS1SavedNote", View: ({ d }) => <SwitchesView d={d} open="ENTRY_ZONE_MODE" status={{ ENTRY_ZONE_MODE: { phase: "saved", at: FS1_SAVED_AT, changed: true, era: false } }} />, fixture: fs1Owner, shows: ["Takes effect within ~30 s."] },
  // Z5: the zone breaker's holds (feature-switches-hold.json, its real tick): the held mark, one tooltip line per hold.
  { name: "FS1ZoneHold", View: ({ d }) => <SwitchesView d={d} open="ZONE_AHEAD_MODE" />, fixture: fs1Hold,
    shows: [">held<", "Held by the zone breaker since 2026-11-24 07:22 UTC · 14:22 GMT+7 until 2026-12-01 07:22 UTC · 14:22 GMT+7 (block): your setting is unchanged."] },
  { name: "FS1ZoneHoldTokens", View: ({ d }) => <SwitchesView d={d} open="ZONE_AIM_OFF" />, fixture: fs1Hold,
    shows: ["tp held by the zone breaker since 2026-11-24 07:22 UTC · 14:22 GMT+7 until 2026-12-01 07:22 UTC · 14:22 GMT+7 (rule:tp_typed): your setting is unchanged.", "stop held by the zone breaker since", "(rule:stop_skip)"],
    hides: ["factor held by"] },
  { name: "FS1RowZoneHold", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("ZONE_AIM_OFF", fs1Hold), shows: ["Zone aims", ">held<", "tp held by the zone breaker"] },
  { name: "FS1RowZoneHoldSingle", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("ZONE_AHEAD_MODE", fs1Hold), shows: [">held<", "Held by the zone breaker since"] },
  // PR-RFC2a: the AMD switches' live record (feature-switches.json, the seed's five stamped decisions and their ledger outcomes).
  { name: "FS1RowAmdGuard", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("AMD_MANIPULATION_GUARD_MODE"),
    shows: ["AMD manipulation guard (RFC1 C)", "30d: 3 would block · saved 1R · missed 1.6R · net -0.6R · +0.3R per blocked trade · 1 unscored", "87 closed blocked decisions at -0.26R each", "Live record of 5 stamped decisions", "Rule active on 4; 2 scored, 1 unscored; 0 held back by on"], hides: ["held (on)"] },
  { name: "FS1RowAmdCorroboration", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("AMD_CORROBORATION_MODE"),
    shows: ["AMD corroboration", "30d: 2 corroborated · 2 uncorroborated · 3 counter-absorption cautions · 1 counterfactual block (saved 1R · missed 0R · net +1R)", "amd_distribution_15r plans: 1 corroborated, 2 uncorroborated."] },
  { name: "AuditAmdGuard", View: AmdGuardAuditView, fixture: fs1Owner,
    shows: ["AMD guard and corroboration", "guard record", "corroboration record", "AMD_MANIPULATION_GUARD_MODE", "AMD_CORROBORATION_MODE", "record · config", "-0.6R", "+1R", "<b class=\"text-fg\">2</b> corroborated", "Last 30 days.", "rfc1_cell_c_own_net", "Per trade"],
    hides: ["could not be read", "No record read"] },
  { name: "FS1TipOpen", View: ({ d }) => <SwitchesView d={d} open="CFC_MODE" />, fixture: fs1Owner, shows: ["aria-expanded=\"true\"", "aria-describedby=\"fs-tip-CFC_MODE\"", "2026-11-24 22:05 UTC · 05:05 GMT+7"] },
  { name: "FS1Saving", View: fs1Status("ENTRY_ZONE_MODE", { phase: "saving" }), fixture: fs1Owner, shows: ["saving…", "aria-busy=\"true\""] },
  { name: "FS1Saved", View: fs1Status("ENTRY_ZONE_MODE", { phase: "saved", at: FS1_SAVED_AT, changed: true, era: false }), fixture: fs1Owner, shows: ["saved", "03:41 UTC · 10:41 GMT+7 · owner"], hides: ["· new era"] },
  { name: "FS1SavedUnchanged", View: fs1Status("ENTRY_ZONE_MODE", { phase: "saved", at: FS1_SAVED_AT, changed: false, era: false }), fixture: fs1Owner, shows: ["no change"] },
  { name: "FS1SavedOmega", View: fs1Status("change_thresholds", { phase: "saved", at: FS1_SAVED_AT, changed: true, era: true }), fixture: fs1Owner, shows: ["saved", "03:41 UTC · 10:41 GMT+7 · owner · new era"] },
  ...POST_ERRORS.map((code) => ({ name: `FS1Failed_${code}`, View: fs1Status("ENTRY_ZONE_MODE", { phase: "failed", error: code }), fixture: fs1Owner, shows: [code, "role=\"alert\""] })),
  { name: "FS1FailedReply", View: ({ d }: { d: any }) => <SwitchesView d={fs1Owner} status={{ ENTRY_ZONE_MODE: { phase: "failed", error: String(d?.error ?? "read failed") } }} />, fixture: (fs1Replies as any).invalid_value, shows: ["invalid_value", "allowed: edge, on, off."] },
  { name: "FS1Loading", View: () => <SwitchesLoading />, fixture: fs1Owner, shows: ["Master Switch", "animate-pulse"] },
  { name: "FS1GetError", View: ({ d }) => <PollError poll={fs1Unread(`/omega/api/feature-switches 502 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "feature_switches_failed" }, shows: ["/omega/api/feature-switches 502 feature_switches_failed", "Retry now"] },
  { name: "FS1ConfirmNormal", View: fs1Confirm(() => ({ value: "off" })), fixture: FS1_ROW("CHART_PATTERNS_MODE"), shows: ["Turn chart patterns off?", "CHART_PATTERNS_MODE: on → off", "Turn off"], hides: ["Starts a new era.", "Restarts mode evidence.", "Type the key to confirm"] },
  { name: "FS1ConfirmEra", View: fs1Confirm(() => ({ value: "off" })), fixture: FS1_ROW("reentry_1m"), shows: ["Turn 1m re-entry after a lock stop off?", "reentry_1m: on → off", "Starts a new era."] },
  { name: "FS1ConfirmEv", View: fs1Confirm(() => ({ value: "all" })), fixture: FS1_ROW("ZONE_AHEAD_MODE"), shows: ["Set zone-ahead check to all?", "ZONE_AHEAD_MODE: trend → all", "Restarts mode evidence.", "Set"] },
  { name: "FS1ConfirmEmergency", View: fs1Confirm(() => ({ value: "off" })), fixture: FS1_ROW("KEY_LEVEL_ZONE_TYPES"), shows: ["Turn typed key-level zones off?", "KEY_LEVEL_ZONE_TYPES: on → off", "Restarts mode evidence.", "Type the key to confirm", "disabled=\"\""] },
  { name: "FS1ConfirmReset", View: fs1Confirm(() => ({ reset: true })), fixture: FS1_ROW("ENTRY_ZONE_MODE"), shows: ["Reset entry zone to config?", "ENTRY_ZONE_MODE: on → edge", "Reset"] },
  { name: "FS1ConfirmTokens", View: fs1Confirm(() => ({ value: ["tp"] })), fixture: FS1_ROW("ZONE_AIM_OFF"), shows: ["Change zone aims?", "ZONE_AIM_OFF: none → tp", "Save"] },
  // One row as the varied body, so each of its paths is nulled (the page's variants are capped).
  { name: "FS1RowOwner", View: FS1_ROW_VIEW(true), fixture: FS1_ROW("ENTRY_ZONE_MODE"), shows: ["Entry zone", "Reset to config: ENTRY_ZONE_MODE"] },
  { name: "FS1RowTokens", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("ZONE_SOURCES_OFF"), shows: ["Zone typing sources", "prophet_zone", "aria-expanded=\"true\""] },
  { name: "FS1RowOmega", View: FS1_ROW_VIEW(true, true), fixture: FS1_ROW("change_thresholds"), shows: ["Change thresholds", "Reset to default: change_thresholds", "2026-11-24 14:30 UTC · 21:30 GMT+7", "An Omega setting"] },
  // No registry row is read-only since METRIC_REBUTTAL left with the metric shadow arm (owner 2026-12-13); the row's
  // read-only path stays, so a row marked read_only is rendered here.
  { name: "FS1RowReadOnly", View: FS1_ROW_VIEW(true, true), fixture: { ...FS1_ROW("OWNER_CORRECTIONS"), read_only: true }, shows: ["Owner corrections to the platform (H3f)", "Read only: shown for information"], hides: ["role=\"switch\""] },
  { name: "FS1RowVeto", View: FS1_ROW_VIEW(false, true), fixture: FS1_ROW("AGENT_VETO_RULE", fs1Revert), shows: ["Strategy-agent veto rule", "Automatic revert to classic"] },

  { name: "EZ1DecisionEngineOn", View: DecisionPlanView, fixture: ez1Global, shows: EZ1_ZONE_SHOWS, hides: ["stale"] },
  { name: "EZ1DecisionStale", View: ({ d }) => <DecisionPlanView d={d} suffix=" · stale 12m" />, fixture: ez1Global, shows: ["Entry zone", "2684.20–2685.60", "· stale 12m"] },
  { name: "EZ1DecisionEngineOff", View: DecisionPlanView, fixture: EZ1_ENGINE_OFF, shows: ["Entry zone", "2684.30–2685.50", "plan 2684.90", "Omega limit"], hides: ["2684.20–2685.60", "EZ1b"] },
  { name: "EZ1DecisionNoZone", View: DecisionPlanView, fixture: EZ1_NO_ZONE, shows: ["2684.90", "min 1R · feed scale"], hides: EZ1_NEW },
  { name: "EZ1OmegaSignal", View: OmegaSignalView, fixture: ez1Overview, shows: ["2684.900", "2684.200–2685.600", "EZ1b · entry_zone_edge", "+0.420", "broker − feed", "14:00:00 UTC · 21:00 GMT+7", "21:07 GMT+7", "in zone · from 2685.32", "near edge · from 2685.32", "zone 2684.62–2686.02"] },
  { name: "EZ1OmegaSignalNoZone", View: OmegaSignalView, fixture: withoutZone(ez1Overview), shows: ["2684.900"], hides: ["Entry zone", "Near edge"] },
  ...Object.keys(EZ1_DETAILS).map((code) => ({ name: `EZ1OmegaWhy_${code}`, View: OmegaSignalView, fixture: ez1Code(code), shows: EZ1_CODE_SHOWS[code] })),
  { name: "OmegaWhyEngineOffServer", View: OmegaSignalView, fixture: OMEGA_ENGINE_OFF_SERVER, shows: ["NOT ENTERING", "The server switch is off (OMEGA_ENGINE_ENABLED). Only the Worker setting turns it on.", "engine_off"], hides: ["Turn it on with Algo Trading"] },
  { name: "OmegaWhyEngineOffLocal", View: OmegaSignalView, fixture: OMEGA_ENGINE_OFF_LOCAL, shows: ["NOT ENTERING", "The engine is switched off. Turn it on with Algo Trading, or in Setup (Engine enabled).", "engine_off"], hides: ["OMEGA_ENGINE_ENABLED"] },
  { name: "OmegaChartCaption", View: OmegaChartView, fixture: ez1Overview, shows: ["prices: feed · MT5 +0.42", "Charts by TradingView", "XAUUSD, M15"], hides: [...OMEGA_CHART_OLD, "not converted"] },
  { name: "OmegaChartCaptionNoBasis", View: OmegaChartView, fixture: OMEGA_NO_BASIS, shows: ["prices: feed · MT5 lines not converted", "Charts by TradingView"], hides: [...OMEGA_CHART_OLD, "MT5 +"] },
  { name: "OmegaModifyIntent", View: OmegaSignalView, fixture: OMEGA_MODIFY_INTENT, shows: ["modify_sl", "SL 2681.20 · broker"], hides: ["Market (Ask)", "market"] },
  { name: "LensView", View: LensView, fixture: lens, shows: ["Lens A · Positioning (CFTC)", "Lens B · Liquidity (broker M1)", "at floor", "fresh", "insufficient"] },
  { name: "LensHeader", View: LensHeader, fixture: lens, shows: ["Intraday mode"] },
  {
    name: "LiquidityView", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: liquidity,
    shows: [...PANELS, HINT, "lens B on", "LIQUIDITY", "fresh 13m", "Council only: it never counts in the weighted vote.", "0.03", "a tenth of lens B&#x27;s 0.30, at most 0.06", "▲ +0.60 bullish", "▲ sell-side", "3 min ago",
      "fresh sweep, H1 and M15 agree", "sweep_with_agreeing_witness", "made", "14:47 UTC", "lens B state", "14:46 UTC", "Weighted vote with liquidity", "Informational: the weighted vote with the LIQUIDITY card added at its weight. No gate reads it.", "▲ 0.67", "+0.17", "▲ long",
      "Level moves", "ladder lock", "key level lock", "past a lens B level", "1 hit", "1 pending", "Position Manager actions",
      "Mon 09:20 NY", "14:20 UTC · 21:20 GMT+7", "Mon 05:00 NY", "10:00 UTC · 17:00 GMT+7", "▼ short", "intraday", LEVEL_MOVES_HINT, "baseline insufficient · 2 of 4 weeks", "backfill done"],
    hides: ["No LIQUIDITY card in the latest decision", "council only", "never counted", "LENS_LEVEL_READINGS", "Not in this answer", ...PRE_BACKEND],
    missing: [NOT_FOUND]
  },
  {
    name: "LiquidityViewNoCard", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), ...NO_CARD },
    shows: ["No LIQUIDITY card in the latest decision", "None while the switch is off, lens B is off, floored or stale, or the decision came before the card (B15).", "Weighted vote", "WAIT"],
    hides: ["Weighted vote with liquidity", "Council only: it never counts in the weighted vote."]
  },
  ...Object.entries(CARD_REASONS).filter(([code]) => code !== "sweep_with_agreeing_witness").map(([code, card]) => ({
    name: `LiquidityViewReason_${code}`, View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), card },
    shows: [code, card.sweep ? "3 min ago" : "none", "· 0.00 neutral"], hides: ["▲ +0.60"]
  })),
  // The card and the quorum with liquidity as the varied body, so each of their paths is nulled (the page's variants are capped).
  { name: "LiquidityViewCard", View: ({ d }) => <LiquidityView d={{ ...(liquidity as any), card: d }} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: CARD, shows: ["LIQUIDITY", "fresh sweep, H1 and M15 agree"] },
  { name: "LiquidityViewQuorumWithLiquidity", View: ({ d }) => <LiquidityView d={{ ...(liquidity as any), quorum_with_liquidity: d }} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: (liquidity as any).quorum_with_liquidity, shows: ["Weighted vote with liquidity", "▲ long"] },
  { name: "LiquidityViewCardBearish", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), card: CARD_BEARISH }, shows: ["▼ −0.60 bearish", "▼ buy-side", "6 min ago", "fresh sweep, M15 agrees"] },
  { name: "LiquidityViewCardStale", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), card: CARD_STALE }, shows: ["stale 22m", "▲ +0.60 bullish", "14:38 UTC"], hides: ["fresh 13m"] },
  // No level moves here: a long move would also read "▲ long".
  { name: "LiquidityViewQuorumNotMet", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), quorum_with_liquidity: QUORUM_NOT_MET, effects: { ...(liquidity as any).effects, level_moves: [] } }, shows: ["Weighted vote with liquidity", "▲ 0.48", "+0.08"], hides: ["▲ long"] },
  // Lens B's conditions (B16) in the Facts panel; the conditions as the varied body, so each of their paths is nulled.
  { name: "LiquidityViewConditions", View: ({ d }) => <LiquidityView d={{ ...(liquidity as any), conditions: d }} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: COND,
    shows: ["Spread normal · 1.1× typical", "Depth normal · p41", "Activity normal · p62", "London + New York overlap · liquidity high", "outside a high-volume node · 0 nodes above, 1 below · pools 1 above, 0 below, 0 at price", "intraday mode · baseline insufficient, 2 of 4 weeks", "14:58 UTC", "What the rooms read", "Spread 2× (widened)", "Spread above 2×", "Spike, 95th or more", "Thin, 20th or less", "thresholds of the intraday mode"],
    hides: ["No conditions yet", "stale", "tick volume 62nd", "The rooms are not reading"] },
  { name: "LiquidityViewNoConditions", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: null }, shows: ["No conditions yet", "The AI Worker gives none while lens B has no available facts.", "tick volume 62nd", "as lens B flags them in the intraday mode"], hides: ["What the rooms read", "thresholds of the", "Spread 2×"] },
  { name: "LiquidityViewConditionsWarn", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_WARN }, shows: ["Spread widened · 2.3× typical", "Depth thin · p12", "Activity spike · p97"] },
  { name: "LiquidityViewConditionsUnmeasured", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_UNMEASURED }, shows: ["Spread unmeasured", "Depth unmeasured", "Activity unmeasured"] },
  { name: "LiquidityViewConditionsExcluded", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_EXCLUDED }, shows: ["London · liquidity normal · minute excluded from the baseline (session open)", "inside a high-volume node · 2 nodes above, 1 below · pools 1 above, 0 below, 1 at price"] },
  { name: "LiquidityViewConditionsOff", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_OFF }, shows: ["The rooms are not reading these now: lens B is off or at its floor, or its state is older than 15 minutes."], hides: ["What the rooms read"] },
  { name: "LiquidityViewConditionsBrief", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_BRIEF }, shows: ["The rooms read only lens B&#x27;s brief line, not these conditions (LENS_ROOM_LINE brief)."], hides: ["What the rooms read"] },
  { name: "LiquidityViewConditionsStale", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_STALE }, shows: ["stale 22m", "14:38 UTC"] },
  { name: "LiquidityViewConditionsNoThresholds", View: ({ d }: { d: any }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: { ...(liquidity as any), conditions: COND_NO_THRESHOLDS }, shows: ["Spread widened", "Volume spike", "as lens B flags them in the intraday mode"], hides: ["thresholds of the", "Spread 2×", "95th or more", "20th or less"] },
  {
    name: "LiquidityViewUnavailable", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: unavailable,
    shows: [...PANELS, HINT, "lens B off", "No recent broker bars", "No levels yet", "No sweep yet"],
    missing: [NOT_FOUND]
  },
  {
    name: "LiquidityViewLater", View: ({ d }) => <LiquidityView d={d} lens={LENS_AETHER} decision={decision} now={LIQUIDITY_NOW} />, fixture: LIQUIDITY_FULL,
    shows: [...PANELS, HINT, "LIQUIDITY", "Weighted vote with liquidity", "Level moves"],
    missing: [NOT_FOUND]
  },
  // B19's level moves as the varied body, so each move's paths are nulled: grouped by action, each move's time, side,
  // mode and neutral outcome; the empty list reads its own Empty.
  {
    name: "LiquidityViewLevelMoves", View: ({ d }) => <LiquidityView d={merged(liquidity, { effects: { level_moves: d } })} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: LEVEL_MOVES,
    shows: ["ladder lock", "key level lock", "1 hit", "1 miss", "1 neutral", "2 pending", "Mon 03:58 NY", "08:58 UTC · 15:58 GMT+7", "Fri 09:58 NY", "▼ short", "▲ long", "scalp", LEVEL_MOVES_HINT],
    hides: ["2 hit", "swing", "Sat 09:58 NY", "No level move in the last 7 days."]
  },
  {
    name: "LiquidityViewNoLevelMoves", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: merged(liquidity, { effects: { level_moves: [] } }),
    shows: ["Level moves", "No level move in the last 7 days.", LEVEL_MOVES_HINT], hides: ["ladder lock", "past a lens B level", READINGS_OFF, ...PRE_BACKEND]
  },
  // LENS_LEVEL_READINGS off (the seed's own answer): the level moves' heading and hint, the off line with the way to the
  // switch (the page's own card since the switches moved there), the skip not scored with the switch named.
  {
    name: "LiquidityViewLevelReadingsOff", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: levelReadingsOff,
    shows: [...PANELS, "Level moves", LEVEL_MOVES_HINT, READINGS_OFF, 'href="/#/liquidity" data-switches-link', "</svg>Switches</a>", "not scored", "LENS_LEVEL_READINGS off", "Position Manager actions"],
    hides: ["ladder lock", "past a lens B level", "No level move in the last 7 days.", "Not scored yet", "Not in this answer", 'href="/#/switches"', "Master Switch", ...PRE_BACKEND],
    missing: [NOT_FOUND]
  },
  // Liquidity's switch card (owner 2026-12-11: 4 rows, so a card) under the heading, live and before the first view.
  {
    name: "LiquidityViewSwitches", View: ({ d }) => <LiquidityView d={levelReadingsOff} lens={lens} decision={decision} now={LIQUIDITY_NOW} switches={<SwitchCard page="liquidity" id="liquidity-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ['id="liquidity-switches-title"', 'data-switch-card="LIQUIDITY_WITNESS,LENS_ROOM_LINE,LENS_LEVEL_READINGS,SL_LIQUIDITY_BUFFER_MODE"', ">LIQUIDITY_WITNESS<", ">LENS_ROOM_LINE<", ">LENS_LEVEL_READINGS<", ">SL_LIQUIDITY_BUFFER_MODE<", 'role="switch"', READINGS_OFF],
    hides: ["switches not read", "not a switch yet", "read only"]
  },
  {
    name: "LiquidityViewSwitchesNoView", View: ({ d }) => <LiquidityView d={{}} now={LIQUIDITY_NOW} switches={<SwitchCard page="liquidity" id="liquidity-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ["No liquidity view yet", 'id="liquidity-switches-title"', ">LENS_LEVEL_READINGS<", "read only"], hides: ['role="switch"']
  },
  // The switch on and a skip whose outcome is not known yet: the level moves listed, the skip waiting, no time invented.
  {
    name: "LiquidityViewSkipUnscored", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: merged(liquidity, SKIP_UNSCORED),
    shows: ["Not scored yet", "Each skip is scored once its outcome is known.", "ladder lock", "past a lens B level"],
    hides: ["LENS_LEVEL_READINGS", ...PRE_BACKEND]
  },
  {
    name: "LiquidityViewPendingMaker", View: ({ d }) => <LiquidityView d={d} lens={lens} decision={decision} now={LIQUIDITY_NOW} />, fixture: merged(liquidity, LIVE_EFFECTS),
    shows: ["1 pending", "none in 7 days", "No Position Manager action on a sweep in the last 7 days.", READINGS_OFF], hides: PRE_BACKEND
  },
  { name: "LiquidityViewLensOff", View: ({ d }) => <LiquidityView d={d} lens={LENS_OFF} decision={decision} now={LIQUIDITY_NOW} />, fixture: merged(liquidity, { state: { on: false } }), shows: ["lens B off", "Omega ignores these levels (lens B off)", "Switched off by the owner."] },
  { name: "LiquidityViewLens", View: ({ d }) => <LiquidityView d={liquidity} lens={d} decision={decision} now={LIQUIDITY_NOW} />, fixture: lens, shows: ["Lens B · Liquidity (broker M1)", "Score against the floor"] },
  {
    name: "PatternsView", View: patternsView(), fixture: chartPatterns,
    shows: [...PATTERN_PANELS, PATTERN_HINT, "patterns on", "calibration auto", "calibrated 22m ago", "price 4,100.00 · feed scale", "ATR (1H) 2.19",
      "Agent plan", "armed", "Charts by TradingView", "zone 4,098.12–4,098.92", "TP2 of the plan", "No held breakouts yet", "No horizon yet", "No plan reach yet", "No filled mean R yet", "No higher-chart pattern agent yet"],
    hides: ["Projection seat", "No horizon for the seat yet", "/api/neuron-allocation", "Neuron Budget"],
    missing: [NOT_FOUND]
  },
  { name: "PatternsView1H", View: patternsView({ tf: "60" }), fixture: chartPatterns, shows: ["Inside the pattern", "▼ short", "shadow", "not the measured target", "last 60 closed bars"] },
  { name: "PatternsView4H", View: patternsView({ tf: "240" }), fixture: chartPatterns, shows: ["The agent plans&#x27; lines show on the 15m and 1H charts, where their patterns are.", "pattern agents trade the 15m and 1H charts only"] },
  { name: "PatternsViewDaily", View: patternsView({ tf: "D" }), fixture: chartPatterns, shows: ["(daily) · last 60 closed bars", "inverted descending scallop"] },
  { name: "PatternsViewLater", View: patternsView(), fixture: PATTERNS_FULL, shows: ["Since breakout", "held", "at price (continuation)", "No filled mean R yet"], hides: ["Projection seat", "judged on its horizon"] },
  { name: "PatternsViewModeOff", View: patternsView(), fixture: PATTERNS_OFF, shows: ["patterns off", "Chart patterns off", "Switched off by the owner: no chart pattern is read.", "Measured record per chart", "Pattern agents"], hides: ["Projection seat", "the Projection Agent reads no chart pattern"] },
  // Chart Patterns' switch card (owner 2026-12-11: 1 row, so a card) under the heading, so with patterns off the owner turns
  // them back on from the page that says they are off; a viewer sees the value.
  { name: "PatternsViewOffSwitches", View: ({ d }) => <PatternsView d={PATTERNS_OFF} agents={strategyAgents} now={PATTERNS_NOW} switches={<SwitchCard page="patterns" id="patterns-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ["Chart patterns off", 'id="patterns-switches-title"', 'data-switch-card="CHART_PATTERNS_MODE"', ">CHART_PATTERNS_MODE<"],
    hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "PatternsUnreadSwitchesViewer", View: ({ d }) => <PatternsUnread poll={unread("/api/chart-patterns 500 chart_patterns_unavailable")} switches={<SwitchCard page="patterns" id="patterns-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ["/api/chart-patterns 500 chart_patterns_unavailable", 'id="patterns-switches-title"', ">CHART_PATTERNS_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  { name: "PatternsViewNoPlan", View: patternsView(), fixture: PATTERNS_NO_PLAN, shows: ["No agent plan", "The latest decision has no trade agent: no Entry, Stop or TP line."] },
  { name: "PatternsViewNoEntryZone", View: patternsView({ tf: "60" }), fixture: chartPatterns, shows: ["No entry zone yet", "This plan carries no entry_low or entry_high, so the entry zone cannot be drawn."] },
  { name: "PatternsViewCalibrationOff", View: patternsView(), fixture: merged(P, { calibration_mode: "off", calibration: NO_CALIBRATION }), shows: ["calibration off", "No measured record", "Calibration is switched off by the owner: every pattern keeps its default weights."] },
  { name: "PatternsViewNoCalibration", View: patternsView(), fixture: merged(P, { calibration: NO_CALIBRATION }), shows: ["No measured record yet"] },
  { name: "PatternsViewNoCandles", View: patternsView({ tf: "60" }), fixture: merged(P, { charts: { "60": { ohlcv: [] } } }), shows: ["No 1H candles yet", "The chart&#x27;s closed bars come with /api/chart-patterns every 2 minutes."] },
  { name: "PatternsViewMarketClosed", View: patternsView({ now: Date.parse("2026-11-21T15:00:00Z") }), fixture: chartPatterns, shows: ["market closed", "Market closed", "Patterns read closed bars. The next 15m bar closes Sun 18:15 New York · Sun 23:15 UTC"] },
  { name: "PatternsViewIntelOff", View: patternsView(), fixture: NOT_FOUND, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker."] },
  { name: "PatternsViewAgents", View: ({ d }) => <PatternsView d={chartPatterns} agents={d} now={PATTERNS_NOW} />, fixture: strategyAgents, shows: ["Reversal tops and bottoms", "1 held back", "suspended", "double top (Adam &amp; Adam)"] },
  { name: "PatternsUnread500", View: ({ d }) => <PatternsUnread poll={unread(`/api/chart-patterns 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "chart_patterns_unavailable" }, shows: ["/api/chart-patterns 500 chart_patterns_unavailable"] },
  { name: "PatternsUnread404", View: ({ d }) => <PatternsUnread poll={unread(`/api/chart-patterns 404 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "Not found" }, shows: ["/api/chart-patterns 404 Not found"] },
  {
    name: "OrbView", View: orbView(), fixture: orb,
    shows: [...ORB_PANELS, "Opening Range (ORB)", "Technical · ORB agent · London and New York · 15m", ">live<", "ORB levels on", "feed scale · ATR (1H) 8.00", "window · 27 bars left", "03:00–03:45 NY", "08:00–08:45 UTC · 15:00–15:45 GMT+7", "11:45 NY",
      "1.25 ATR", "retesting", "2,605.50", "at price", "picked", "range event (high-impact USD 08:30 NY)", "not traded: an event inside the range", "held back", "−0.20R", "stop", "target before entry", "Charts by TradingView", "No strategy pick in the latest decision", "London high", "candidate"],
    hides: ["sample data", "provisional", "armed<", "No ORB setup yet", "undefined"],
    missing: [NOT_FOUND]
  },
  {
    name: "OrbViewOverlap", View: overlapView(), fixture: orbOverlap,
    shows: [...ORB_PANELS, ">armed<", "window · 7 bars left", "window · 27 bars left", "13:00–13:45 UTC · 20:00–20:45 GMT+7", "16:45 NY", "limit at the edge", "4,098.52", "4,096.68", "4,103.60", "4,107.60", "2.8", "holds the side", "▲ long</span> invalidated · no plan", "New York holds the long side",
      "Overlap 08:00–11:45 NY", "invalidated", "no ▼ breakout", "▲ up", "1 bar ago", "held", "Opening range · New York", "62%", "0.47", "0.29", ">chosen<", "under 40%", "Zone pullback", "London high", "New York low", "TP1", "lapsed in profit", "time limit", "lapsed, no fill", "+1.1R", "open", "decision 15:00 UTC · 22:00 GMT+7"],
    hides: ["sample data", "No ORB setup yet", "text-bull\">+", "text-bear\">−"]
  },
  { name: "OrbViewMismatch", View: orbView({ decision: null, candles: null }), fixture: orbMismatch, shows: ["clock mismatch (New York on summer time, London not)", "07:00–07:45 UTC · 14:00–14:45 GMT+7", "ended", "not traded: clock mismatch", "no plan: no breakout yet", "No ORB setup yet", "No session range in the latest decision"] },
  { name: "OrbViewForming", View: orbView(), fixture: ORB_FORMING, shows: ["No ORB setup yet", "London&#x27;s range is building; New York&#x27;s sets at 08:45 NY (13:45 UTC).", "building 2 of 3 bars", "no plan until the range sets at 03:45 NY", "forming"] },
  { name: "OrbViewMarketClosed", View: orbView(), fixture: ORB_CLOSED, shows: ["market closed", "Market closed", "The London range sets Monday 03:45 New York (08:45 UTC, 15:45 GMT+7)."], hides: ["window · 27 bars left"] },
  { name: "OrbViewModeOff", View: orbView(), fixture: ORB_OFF, shows: ["ORB off", "Opening range off", "Switched off by the owner: no range is read and the ORB agent makes no plan.", "ORB levels off", "Records per session"], hides: ["Ranges on the chart"] },
  { name: "OrbViewBothInvalidated", View: overlapView(), fixture: ORB_BOTH_INVALIDATED, shows: ["invalidated · no plan", "No ORB setup yet"] },
  { name: "OrbViewNoBreakout", View: overlapView(), fixture: ORB_NO_BREAKOUT, shows: ["none by 11:45 NY", "no plan: no breakout", "no plan: no breakout yet"] },
  { name: "OrbViewRangeEvent", View: overlapView(), fixture: ORB_RANGE_EVENT, shows: ["range event (high-impact USD 08:30 NY)", "not traded: an event inside the range", "Neither session holds a side yet"] },
  { name: "OrbViewTooNarrow", View: overlapView(), fixture: ORB_TOO_NARROW, shows: ["too narrow", "0.20 ATR", "not traded: the range is too narrow"] },
  { name: "OrbViewShort", View: overlapView(), fixture: ORB_SHORT, shows: ["▼ down", "New York holds the short side", "at price", "4,095.28", "holds the side"] },
  { name: "OrbViewNotArmed", View: ({ d }) => <OrbView d={orbOverlap} agents={orbOverlapAgents} decision={d} candles={orbOverlapCandles} />, fixture: merged(orbOverlapDecision, { decision: { armed: { ids: ["zone_pullback"] } } }), shows: ["not armed: plans are recorded, not traded"], hides: [">armed<"] },
  { name: "OrbViewAuto", View: ({ d }) => <OrbView d={orbOverlap} agents={orbOverlapAgents} decision={d} candles={orbOverlapCandles} />, fixture: merged(orbOverlapDecision, { decision: { armed: { mode: "auto", ids: [] } } }), shows: ["no strategy armed: the best plan of all is picked"] },
  { name: "OrbViewAgents", View: ({ d }) => <OrbView d={orb} agents={d} decision={orbDecision} candles={orbCandles} />, fixture: orbAgents, shows: [">live<"] },
  { name: "OrbViewCandles", View: ({ d }) => <OrbView d={orbOverlap} agents={orbOverlapAgents} decision={orbOverlapDecision} candles={d} />, fixture: orbOverlapCandles, shows: ["last closed bar Mon 23 Nov 15:00 UTC · 22:00 GMT+7"] },
  { name: "OrbViewStale", View: overlapView({ mark: { show: true, dim: true, suffix: " · stale 7m", note: null } }), fixture: orbOverlap, shows: ["Sessions"] },
  // Opening Range's switch card (owner 2026-12-11: 1 row, so a card) under the heading, in every state of the page; a
  // viewer sees the value.
  { name: "OrbViewOffSwitches", View: ({ d }) => <OrbView d={ORB_OFF} agents={orbAgents} decision={orbDecision} candles={orbCandles} switches={<SwitchCard page="orb" id="orb-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ["Opening range off", 'id="orb-switches-title"', 'data-switch-card="ORB_REGIME_ROUTER_MODE"', ">ORB_REGIME_ROUTER_MODE<", 'role="group"', 'aria-pressed="true"'],
    hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "OrbUnreadSwitchesViewer", View: ({ d }) => <OrbUnread poll={orbUnread("/api/orb 500 orb_unavailable")} switches={<SwitchCard page="orb" id="orb-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ["/api/orb 500 orb_unavailable", 'id="orb-switches-title"', ">ORB_REGIME_ROUTER_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  { name: "OrbViewIntelOff", View: orbView(), fixture: NOT_FOUND, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker."] },
  { name: "OrbUnread500", View: ({ d }) => <OrbUnread poll={orbUnread(`/api/orb 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "orb_unavailable" }, shows: ["/api/orb 500 orb_unavailable", "Retry now"] },
  { name: "OrbUnread404", View: ({ d }) => <OrbUnread poll={orbUnread(`/api/orb 404 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { error: "Not found" }, shows: ["/api/orb 404 Not found"] },
  { name: "AmdView", View: amdView(), fixture: amdFixture, shows: ["AMD structure", "DISTRIBUTION", "BULLISH", "amd_distribution", "feed scale · XAUUSD", "Shadow strategy (amd_distribution)", "Recent shadow setups"], hides: ["undefined", "NaN"], missing: [NOT_FOUND] },
  { name: "AmdViewModeOff", View: amdView(), fixture: AMD_OFF, shows: ["AMD off", "AMD structure off", "Switched off by the owner: AMD_MODE is off on the AI Worker."] },
  // AMD Cycle's switch card (owner 2026-12-11: 4 rows, so a card) under the heading, so with AMD off the owner turns it
  // back on from the page that says it is off; a viewer sees the values.
  { name: "AmdViewOffSwitches", View: ({ d }) => <AmdView d={AMD_OFF} agents={orbAgents} candles={orbCandles} switches={<SwitchCard page="amd" id="amd-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ["AMD structure off", 'id="amd-switches-title"', 'data-switch-card="AMD_MODE,AMD_MANIPULATION_GUARD_MODE,AMD_GUARD_SCOPE,AMD_CORROBORATION_MODE"', ">AMD_MODE<", ">AMD_MANIPULATION_GUARD_MODE<", ">AMD_GUARD_SCOPE<", ">AMD_CORROBORATION_MODE<", 'role="group"', 'aria-pressed="true"'],
    hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "AmdUnreadSwitchesViewer", View: ({ d }) => <AmdUnread poll={orbUnread("/api/amd 500 amd_unavailable")} switches={<SwitchCard page="amd" id="amd-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ["/api/amd 500 amd_unavailable", 'id="amd-switches-title"', ">AMD_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  { name: "AmdViewIntelOff", View: amdView(), fixture: NOT_FOUND, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker."] },
  { name: "HarmonicsView", View: HarmonicsView, fixture: harmonicsRecord, shows: ["Harmonics", "HARMONIC_PATTERNS_MODE · record", "12 active patterns", "1m (3)", "Live (", "Target reached (", "Invalidated / expired (", "5m (unread)", "feed scale · XAUUSD", "Gartley", "AB / XA", "BC / AB", "AD / XA", "CD / BC", "0.618", "A close below X − 0.10 ATR"], hides: ["XC / XA", "Separated D projections"], missing: [harmonicsIntelOff] },
  { name: "HarmonicsViewCypher", View: HarmonicsView, fixture: HARMONICS_1H, shows: ["Cypher", "XC / XA", "CD / XC", "1.271", "1.272", "0.795", "0.786", "Range only", "CD / BC", "Disjoint projections: fewer than two of the BC and ABCD projections of D fall within tolerance (the larger of 0.5 ATR and 5% of XA) of the CD/XC band, or one of them lies beyond X."], hides: ["AD / XA"] },
  { name: "HarmonicsViewDBeyondX", View: ({ d }) => <HarmonicsView d={d} initialBucket="reached" />, fixture: HARMONICS_4H, shows: ["Butterfly", "A close below the PRZ low − 0.25 ATR (D beyond X allowed)", "of the AD/XA band."], hides: ["XC / XA"] },
  // 1m and 5m (owner 2026-12-02): the 1m chart's own 240-bar window, and the 5m chart unread (stale) with its reason.
  { name: "HarmonicsView1m", View: ({ d }) => <HarmonicsView d={d} initialTf="1" />, fixture: harmonicsRecord, shows: ["XABCD Chart · 1m", "Shark", "Live (3)", "AB / XA"] },
  { name: "HarmonicsViewReached", View: ({ d }) => <HarmonicsView d={d} initialTf="1" initialBucket="reached" />, fixture: harmonicsRecord, shows: ["XABCD Chart · 1m", "Target reached (1)", "Gartley", "T2 reached ·", "UTC", "Live (3)"] },
  { name: "HarmonicsViewEnded", View: ({ d }) => <HarmonicsView d={d} initialBucket="ended" />, fixture: harmonicsRecord, shows: ["XABCD Chart · 15m", "Invalidated / expired (1)", "INVALIDATED"] },
  { name: "HarmonicsView5mUnread", View: ({ d }) => <HarmonicsView d={d} initialTf="5" />, fixture: harmonicsRecord, shows: ["XABCD Chart · 5m", "5m unread: The newest closed 5m bar is 115 min old (stale after 15 min)", "5m unread"], hides: ["No qualifying XABCD pattern"] },
  { name: "HarmonicsViewEmpty", View: HarmonicsView, fixture: harmonicsEmpty, shows: ["0 active patterns", "No qualifying XABCD pattern in the last 160 closed 15m bars."] },
  { name: "HarmonicsViewModeOff", View: HarmonicsView, fixture: harmonicsOff, shows: ["Harmonics off", "Harmonic detection is off", "Switched off by the owner: HARMONIC_PATTERNS_MODE is off on the AI Worker."] },
  // Harmonics' switch card (owner 2026-12-11: 4 rows, so a card) under the heading, so with harmonics off the owner turns
  // them back on from the page that says they are off; a viewer sees the values.
  { name: "HarmonicsViewOffSwitches", View: ({ d }) => <HarmonicsView d={harmonicsOff} switches={<SwitchCard page="harmonics" id="harmonics-switches" title="Switches" fs={d} />} />, fixture: fs1Owner,
    shows: ["Harmonic detection is off", 'id="harmonics-switches-title"', 'data-switch-card="HARMONIC_PATTERNS_MODE,HARMONIC_PRZ_LEVEL_MODE,HARMONIC_NAV_MODE,HARMONIC_1M_PRZ_MODE"', ">HARMONIC_PATTERNS_MODE<", ">HARMONIC_PRZ_LEVEL_MODE<", ">HARMONIC_NAV_MODE<", ">HARMONIC_1M_PRZ_MODE<", 'role="group"', 'aria-pressed="true"'],
    hides: ["switches not read", "not a switch yet", "read only"] },
  { name: "HarmonicsUnreadSwitchesViewer", View: ({ d }) => <HarmonicsUnread poll={orbUnread("/api/harmonics 500 harmonics_unavailable")} switches={<SwitchCard page="harmonics" id="harmonics-switches" title="Switches" fs={d} />} />, fixture: fs1Viewer,
    shows: ["/api/harmonics 500 harmonics_unavailable", 'id="harmonics-switches-title"', ">HARMONIC_PATTERNS_MODE<", ">HARMONIC_1M_PRZ_MODE<", "read only"], hides: ['role="switch"', 'role="group"'] },
  { name: "HarmonicsViewIntelOff", View: HarmonicsView, fixture: harmonicsIntelOff, shows: ["intel_views_off", "The Intelligence views are off on the AI Worker."] },
  { name: "HarmonicsUnread500", View: ({ d }) => <HarmonicsUnread poll={orbUnread(`/api/harmonics 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "harmonics_unavailable" }, shows: ["/api/harmonics 500 harmonics_unavailable", "Retry now"] },
  { name: "AmdUnread500", View: ({ d }) => <AmdUnread poll={orbUnread(`/api/amd 500 ${typeof d?.error === "string" ? d.error : "read failed"}`)} />, fixture: { status: "error", error: "amd_unavailable" }, shows: ["/api/amd 500 amd_unavailable", "Retry now"] },
  // PR-RFC2b: the Decision audit's harmonic PRZ panel over test/fixtures/nexus-harmonic-prz/*.json (the seed's real
  // decisions: test/support/nexus-harmonic-prz-seed.mjs). No price on any of them.
  { name: "HarmonicPrzRecord", View: HarmonicPrzView, fixture: przRecord, shows: ["HARMONIC_PRZ_LEVEL_MODE · record", "record only · key levels unchanged", "1H, 4H, 1D", "11 scanned", "target waypoint", "Gartley", "rejected by the gate", "disjoint projections", "width &gt; 1.2 ATR", "Zones near price if applied", "No PRZ Caution."], hides: ["applied to the key levels", "[level]"] },
  { name: "HarmonicPrzOn", View: HarmonicPrzView, fixture: przOn, shows: ["HARMONIC_PRZ_LEVEL_MODE · on", "applied to the key levels", "key level", "held: no microstructure", "removed (dead)", "confirmed by GMI absorption", "GMI absorption <span class=\"text-bull\">bullish</span>", "a projected bearish Crab PRZ on the 1H chart lies 0.5 ATR away: a long runs into its reversal zone"], hides: ["record only", "would add", "[level]"] },
  { name: "HarmonicPrzOff", View: HarmonicPrzView, fixture: przOff, shows: ["No harmonic PRZ record", "HARMONIC_PRZ_LEVEL_MODE is off on the AI Worker"], hides: ["HARMONIC_PRZ_LEVEL_MODE ·"] },
  { name: "LiquidityViewDecision", View: ({ d }) => <LiquidityView d={LIQUIDITY_FULL} lens={lens} decision={d} now={LIQUIDITY_NOW} />, fixture: decision, shows: ["Weighted vote", "WAIT"] },
  // The spacetime ambient (owner 2026-12-12): the backdrop, decoration only (aria-hidden, behind the content, no pointer
  // events); its canvas draws in the browser. The footer's toggle is a device preference, not a feature switch.
  // Intelligence › Activity Clock (owner 2026-12-12) over test/fixtures/nexus-tau-clock/*.json, the seed's bodies of the
  // tau session's contract tau-clock-view.v1 (test/support/nexus-tau-clock-seed.mjs). Price-free and broker-free.
  { name: "TauClockVisual", View: ({ d }) => <TauClockView d={d} />, fixture: tauRecord,
    shows: ["Activity Clock", "Nothing reads this clock; it drives no decision.", "TAU_CLOCK_MODE · record", 'data-tau-cockpit="REC"', 'data-tau-chamber="run"', 'data-tau-rate="0.85"', 'data-tau-dial="live"', "0.85×", "Δ +81 τ",
      "Session trace", 'data-tau-chart="day"', "Tau bars", 'data-tau-chart="bars-60"', "75m", "Signal source age", "35.5τ", "436.3τ", "1041.2τ", "960m", "1/64", "18d", "21:00 GMT+7",
      "Evidence", "tau better + live info", "not shown", "no (post-hoc split)", "0.167", "partial Spearman · 4659 pairs", "0.87–0.89", "tau · clock 1.04–1.13", "25–111 min", "11.06 → 11.21", "0.257 → 0.103", "no volume in the bar"],
    hides: ["OANDA", "XAUUSD", "mt5", "Off: nothing recorded", "data-tau-warning", "Clock rate today", "Day so far"], missing: [tauIntelOff] },
  { name: "TauClockVisual15", View: ({ d }) => <TauClockView d={d} initialSize="15" />, fixture: tauRecord, shows: ['data-tau-chart="bars-15"', "over 24 h: 75 bars", "18m", 'aria-selected="true"'] },
  { name: "TauClockSetup", View: ({ d }) => <TauClockView d={d} tab="setup" />, fixture: tauRecord,
    shows: ["Clock facts", ">Mode<", ">record<", "EA feed · M1 tick volume", "22:00 UTC · 05:00 GMT+7", "15 tau min · 60 tau min", "18 days · sufficient (5–20)", 'aria-selected="true" class="h-11 rounded-md px-3.5 text-[12.5px] font-semibold sm:h-8 bg-white/10 text-fg ring-1 ring-white/20">Setup<'],
    hides: ["OANDA", "mt5", "Clock rate today"] },
  { name: "TauClockRecord", View: ({ d }) => <TauClockView d={d} tab="record" />, fixture: tauRecord,
    shows: ["Bars today", "Decision stamps", "(the last 96)", "14:00 UTC · 21:00 GMT+7", "0.85×", "older than the series", "24 of 64", "Show more", "24 rows", "18 d · sufficient"], hides: ["OANDA", "d15:"] },
  { name: "TauClockOff", View: ({ d }) => <TauClockView d={d} />, fixture: tauOff, shows: ["TAU_CLOCK_MODE · off", "Off: nothing recorded", 'data-tau-cockpit="OFF"', 'data-tau-chamber="rest"', 'data-tau-dial="rest"', "Evidence", "tau better + live info"], hides: ['data-tau-chart="day"', "Δ "] },
  { name: "TauClockOffSetup", View: ({ d }) => <TauClockView d={d} tab="setup" />, fixture: tauOff, shows: ["Clock facts", ">off<", "EA feed · M1 tick volume"], hides: ["sufficient", "Clock switch"] },
  { name: "TauClockOffRecord", View: ({ d }) => <TauClockView d={d} tab="record" />, fixture: tauOff, shows: ["Off: nothing recorded"], hides: ["data-tau-table"] },
  { name: "TauClockBaseline", View: ({ d }) => <TauClockView d={d} />, fixture: tauBaseline, shows: ["Baseline 3 of 5 days", "BASE 3/5", "no seasonal baseline yet", 'data-tau-chamber="rest"', 'data-tau-dial="rest"', "64/64"] },
  { name: "TauClockMixed", View: ({ d }) => <TauClockView d={d} tab="record" />, fixture: tauMixed, shows: ["Mixed source: the latest closed bar is not from the feed venue", "mixed source: the bar is not from the feed venue"] },
  { name: "TauClockMixedVisual", View: ({ d }) => <TauClockView d={d} />, fixture: tauMixed, shows: ["No signal source with a time at this decision", "NO SOURCE", "SRC MIX", 'data-tau-chamber="rest"', "Δ −86 τ"] },
  { name: "TauClockIntelOff", View: ({ d }) => <TauClockView d={d} />, fixture: tauIntelOff, shows: ["intel_views_off", "TAU_CLOCK_MODE · not read"] },
  { name: "TauClockError", View: ({ d }) => <TauClockView d={d} />, fixture: tauError, shows: ["tau_clock_unavailable", "answered 500"] },
  { name: "SpacetimeAmbientServer", View: () => <SpacetimeAmbient />, fixture: {},
    shows: ['data-ambient="on"', 'aria-hidden="true"', "pointer-events-none fixed inset-0 -z-10", "data-ambient-still", "data-ambient-canvas"], hides: ["<button", "Ambient"] },
  { name: "AmbientToggleOn", View: () => <AmbientToggleView pref="on" />, fixture: {},
    shows: ['aria-pressed="true"', 'data-ambient-toggle="on"', ">Ambient<", ": on", "Background motion, decoration only. Stored on this device."], hides: ['aria-pressed="false"'] },
  { name: "AmbientToggleOff", View: () => <AmbientToggleView pref="off" />, fixture: {},
    shows: ['aria-pressed="false"', 'data-ambient-toggle="off"', ">Ambient<", ": off", "text-muted"], hides: ['aria-pressed="true"'] },
  ...PM_VIEWS,
  ...TV6B_VIEWS,
  ...F4_VIEWS,
  ...OS1_VIEWS,
  ...H3F_VIEWS,
  ...CF2_VIEWS,
  ...MR1_VIEWS,
  ...TV6A_VIEWS,
  ...VAL1_VIEWS,
  ...VAL1B_VIEWS,
  ...AMD_INPUTS_VIEWS,
  ...SMC_VIEWS,
  ...AMD_TF_VIEWS,
  ...GATING_VIEWS,
  ...N1_VIEWS,
  ...WR_VIEWS,
  ...N2_VIEWS,
  ...N2A_VIEWS,
  ...WR2_VIEWS,
  ...N3_VIEWS,
  ...PM_SHADOW_VIEWS,
  ...ALGO_LABS_VIEWS,
  ...WIKI_VIEWS,
  ...ATHENA_VIEWS
];

/**
 * The self-test (render-check.mjs --self-test): views that are broken on purpose, one per finding the check must catch.
 * The check has to fail on every one of them; if it passes one, the check itself is broken.
 */
const fixture = { a: 1, b: 2, label: "ready", obj: { k: 1 }, list: [1, 2] };
export const BROKEN: Entry[] = [
  { name: "SelfTestNaN", View: ({ d }) => <span>share {d?.a / d?.b}</span>, fixture },
  { name: "SelfTestUndefined", View: ({ d }) => <span>{`state ${d?.label}`}</span>, fixture },
  { name: "SelfTestObject", View: ({ d }) => <span>{`value ${d?.obj ?? "—"}`}</span>, fixture },
  { name: "SelfTestThrow", View: ({ d }) => <span>{d.list.length} items</span>, fixture }
];

/** One view's static markup. */
export function render(View: ComponentType<{ d: any }>, d: unknown): string {
  return renderToStaticMarkup(createElement(View, { d }));
}
