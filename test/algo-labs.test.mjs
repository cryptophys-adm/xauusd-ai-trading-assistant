import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  ALGO_STRUCTURE_FRAME_VERSION,
  enrichOrderBlocksDualSpan,
  dedupeSdZones,
  buildTargetConfluence,
  unifiedZoneAhead,
  buildMarketStructureFrame,
} from "../src/algo-structure-frame.mjs";
import {
  ALGO_LABS_VERSION,
  algoLabsMode,
  classifyEaSession,
  evaluateEaExecutionGuard,
  evaluateAlgoLabs5m,
  algoLabsReading,
  ALGO_LABS_RULES,
} from "../src/algo-labs-engine.mjs";
import {
  generateSynthetic5mBars,
  runAlgoLabsPhase0Study,
} from "../scripts/algo-labs-study.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";
import { engineCodeSource, ENGINE_CODE_HASH } from "../src/ledger-omega4.mjs";
import { ALGO_LABS_VIEW_SCHEMA, ALGO_LABS_HTF_BARS, readAlgoLabsView, extractAlgoTick } from "../src/algo-labs-view.mjs";
import {
  ALGO_PAPER_SCHEMA,
  stepPaperTradeOnBars,
  stepActivePaperOnTick,
  summarizePaperTrades,
  formatAlgoPaperTelegram,
  algoLabsPaperStep as rawPaperStep,
  readAlgoLabsPaperSummary,
  pruneAlgoLabsPaperTrades,
  resetAlgoPaperSchemaForTests,
  ALGO_MICRO_LOT_MODEL,
  ALGO_EQUITY_THROTTLE,
  algoEquityThrottleState,
  isMicroLotPaperTrade,
  stepMicroLotPaperTrade,
  stepAlgoPaperTrade,
} from "../src/algo-labs-paper.mjs";

// F7: Omega's gates all open (no kill, pause or blackout), as readOmegaGates returns them on a quiet day.
const OPEN_GATES = Object.freeze({ kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null });
const algoLabsPaperStep = (env, opts = {}) => rawPaperStep(env, { omegaGates: OPEN_GATES, ...opts });

test("AL0-1: algoLabsMode defaults to off, runs paper, and refuses demo/live as paper (F7)", () => {
  assert.equal(algoLabsMode({}), "off");
  assert.equal(algoLabsMode({ ALGO_LABS_MODE: "paper" }), "paper");
  assert.equal(algoLabsMode({ ALGO_LABS_MODE: "DEMO" }), "paper");
  assert.equal(algoLabsMode({ ALGO_LABS_MODE: "live" }), "paper");
  assert.equal(algoLabsMode({ ALGO_LABS_MODE: "shadow" }), "off");
});

test("AL0-2: Dual-Span OB Volume classifies all 4 cells of the 2x2 matrix (AL-D3)", () => {
  const bars = [
    { o: 100, h: 105, l: 99, c: 104, v: 2000, src: "mt5" }, // origin bull
    { o: 104, h: 108, l: 103, c: 107, v: 2200, src: "mt5" }, // break
    { o: 106, h: 106.5, l: 101, c: 103, v: 2500, src: "mt5" }, // retest red
    { o: 102, h: 105, l: 100.5, c: 104.5, v: 2100, src: "mt5" }, // retest reclaim green
  ];

  // 1. Support Confluence: active demand OB with Buy 75%, price holding above midpoint
  const [sup] = enrichOrderBlocksDualSpan(
    [{ kind: "order_block", state: "active", side: "demand", bottom: 100, top: 104, origin_idx: 0, break_idx: 1, buy_pct: 0.75, vol_total: 4200 }],
    bars,
  );
  assert.equal(sup.volume_pattern, "support_confluence");
  assert.equal(sup.pattern_dir, 1);

  // 2. Bearish Divergence (Trapped Buyers): supply_breaker formed with Buy 74% yet broken down
  const [bearDiv] = enrichOrderBlocksDualSpan(
    [{ kind: "breaker", state: "breaker", side: "supply_breaker", bottom: 106, top: 110, origin_idx: 0, break_idx: 1, buy_pct: 0.74, vol_total: 4200 }],
    bars,
  );
  assert.equal(bearDiv.volume_pattern, "bearish_divergence");
  assert.equal(bearDiv.pattern_dir, -1);
  assert.equal(bearDiv.veto_dir, 1);

  // 3. Bullish Divergence (Trapped Sellers): demand_breaker formed with Sell 72% (buy_pct 0.28) yet broken up
  const [bullDiv] = enrichOrderBlocksDualSpan(
    [{ kind: "breaker", state: "breaker", side: "demand_breaker", bottom: 98, top: 101, origin_idx: 0, break_idx: 1, buy_pct: 0.28, vol_total: 4200 }],
    bars,
  );
  assert.equal(bullDiv.volume_pattern, "bullish_divergence");
  assert.equal(bullDiv.pattern_dir, 1);
  assert.equal(bullDiv.veto_dir, -1);

  // 4. Resistance Confluence: active supply OB with Sell 70% (buy_pct 0.30), price holding below top
  const downBars = [
    { o: 110, h: 111, l: 105, c: 106, v: 2000, src: "mt5" },
    { o: 106, h: 107, l: 102, c: 103, v: 2200, src: "mt5" },
    { o: 104, h: 108, l: 103, c: 105, v: 2400, src: "mt5" },
  ];
  const [res] = enrichOrderBlocksDualSpan(
    [{ kind: "order_block", state: "active", side: "supply", bottom: 106, top: 110, origin_idx: 0, break_idx: 1, buy_pct: 0.30, vol_total: 4200 }],
    downBars,
  );
  assert.equal(res.volume_pattern, "resistance_confluence");
  assert.equal(res.pattern_dir, -1);
});

test("AL0-3: S&D overlap deduplication merges >=50% overlap into sd_confirmed and marks standalone watch_only (AL-D4)", () => {
  const primary = [
    { kind: "order_block", side: "demand", low: 3750, high: 3760, sd_confirmed: false, sd_sources: [] },
  ];
  const externalSd = [
    { source: "prophet_zone", side: "demand", low: 3752, high: 3760 }, // 100% of smaller overlaps -> merge!
    { source: "whale", side: "demand", low: 3700, high: 3710 }, // no overlap -> watch_only
  ];
  const { zones, watch_only_sd } = dedupeSdZones(primary, externalSd, 0.5);
  assert.equal(zones.length, 1);
  assert.equal(zones[0].sd_confirmed, true);
  assert.deepEqual(zones[0].sd_sources, ["prophet_zone"]);
  assert.equal(watch_only_sd.length, 1);
  assert.equal(watch_only_sd[0].watch_only, true);
});

test("AL0-4: Target Confluence includes BOTH forming and fit Harmonic Patterns & Chart Patterns (AL-D5b)", () => {
  const tc = buildTargetConfluence({
    price: 3760,
    atr: 5,
    pools: [{ kind: "EQH", price: 3789, broken: false }],
    harmonics: [
      { pattern: "gartley", state: "PRZ_PROJECTED", direction: -1, prz: { prz_low: 3788, prz_mid: 3789.5, prz_high: 3791 } },
      { pattern: "bat", state: "REVERSAL_CONFIRMED", direction: 1, targets: { t1: 3775, t2: 3790, progress: "none" } },
      { pattern: "crab", state: "INVALIDATED", direction: 1, targets: { t1: 3770, t2: 3780, progress: "none" } }, // must be ignored
    ],
    chartPatterns: [
      { id: "sym_tri", name: "Triangle", status: "forming", upper: 3775.5, lower: 3748 },
      { id: "bull_flag", name: "Bull Flag", status: "confirmed", direction: 1, target: 3789.2 },
    ],
  });

  // 3789 cluster should fuse EQH + forming Harmonic PRZ_PROJECTED + fit Harmonic T2 + fit Chart Pattern target!
  const topCluster = tc.above.find((c) => Math.abs(c.price - 3789) <= 2);
  assert.ok(topCluster, "expected high-confluence cluster near 3789");
  assert.equal(topCluster.has_harmonic, true);
  assert.equal(topCluster.has_chart_pattern, true);
  assert.ok(topCluster.confluence_count >= 4);
  assert.ok(topCluster.states.includes("forming"));
  assert.ok(topCluster.states.includes("fit"));
  assert.ok(topCluster.states.includes("intact"));

  // 3775 cluster should fuse fit Harmonic T1 + forming Chart Pattern upper boundary
  const midCluster = tc.above.find((c) => Math.abs(c.price - 3775) <= 2);
  assert.ok(midCluster);
  assert.equal(midCluster.has_harmonic, true);
  assert.equal(midCluster.has_chart_pattern, true);

  // Dead/invalidated harmonic at 3770 must NOT appear
  assert.equal(tc.all.some((c) => Math.abs(c.price - 3770) < 0.5), false);
});

test("AL0-5: MTF Hierarchy allows HTF-aligned 1.0x and restricts counter-trend 5m to Divergence at extremes 0.5x (AL-D5a)", () => {
  const mkFrame5m = (pattern, dir, side) => ({
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3760,
    atr: 5,
    primary_zones: [
      { kind: "order_block", state: "active", side, tier: "swing", low: 3756, high: 3761, mid: 3758.5, mitigation_pct: 0.2, formation_buy_pct: dir === 1 ? 0.72 : 0.28, retest_buy_pct: dir === 1 ? 0.70 : 0.30, retest_touches: 1, retest_bars_ago: 0, rel_vol_ratio: 1.2, volume_pattern: pattern, pattern_dir: dir, veto_dir: 0, sd_confirmed: true },
    ],
    ob_volume_zones: [
      { kind: "order_block", state: "active", side, tier: "swing", low: 3756, high: 3761, mid: 3758.5, mitigation_pct: 0.2, formation_buy_pct: dir === 1 ? 0.72 : 0.28, retest_buy_pct: dir === 1 ? 0.70 : 0.30, retest_touches: 1, retest_bars_ago: 0, rel_vol_ratio: 1.2, volume_pattern: pattern, pattern_dir: dir, veto_dir: 0, sd_confirmed: true },
    ],
    liquidity_l1: { pools: [], intact_pools: [], reclaim_sweeps: [] },
    harmonics: [],
    chart_patterns: [],
    target_confluence: {
      above: [{ price: 3780, side: "above", dist_atr: 4, primary_kind: "liquidity_pool", sources: ["liquidity_pool:EQH"], states: ["intact"], confluence_score: 1.8, confluence_count: 2, has_harmonic: true, has_chart_pattern: false }],
      below: [{ price: 3740, side: "below", dist_atr: 4, primary_kind: "liquidity_pool", sources: ["liquidity_pool:EQL"], states: ["intact"], confluence_score: 1.8, confluence_count: 2, has_harmonic: false, has_chart_pattern: true }],
      all: [],
    },
  });

  const htfUpMid = { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 55 }, liquidity_l1: { reclaim_sweeps: [] } };
  const htfUpExtreme = { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 88 }, liquidity_l1: { reclaim_sweeps: [] } };

  // HTF-aligned BUY -> allowed 1.0x
  const aligned = evaluateAlgoLabs5m({ frame5m: mkFrame5m("support_confluence", 1, "demand"), frame15m: htfUpMid });
  assert.equal(aligned.action, "BUY");
  assert.equal(aligned.risk_multiplier, 1.0);

  // Counter-trend SELL plain confluence -> BLOCKED
  const blockedPlain = evaluateAlgoLabs5m({ frame5m: mkFrame5m("resistance_confluence", -1, "supply"), frame15m: htfUpExtreme });
  assert.equal(blockedPlain.action, "WAIT");
  assert.equal(blockedPlain.reason, "counter_trend_requires_divergence");

  // Counter-trend SELL divergence NOT at extreme (pd 55%) -> BLOCKED
  const blockedMid = evaluateAlgoLabs5m({ frame5m: mkFrame5m("bearish_divergence", -1, "supply_breaker"), frame15m: htfUpMid });
  assert.equal(blockedMid.action, "WAIT");
  assert.equal(blockedMid.reason, "counter_trend_not_at_htf_extreme");

  // Counter-trend SELL divergence AT extreme (pd 88%) -> ALLOWED at 0.5x risk!
  const allowedExtreme = evaluateAlgoLabs5m({ frame5m: mkFrame5m("bearish_divergence", -1, "supply_breaker"), frame15m: htfUpExtreme });
  assert.equal(allowedExtreme.action, "SELL");
  assert.equal(allowedExtreme.risk_multiplier, 0.5);
  assert.equal(allowedExtreme.mtf.regime_tag, "counter_trend_extreme_divergence");
});

test("AL0-6: Lens B health gate and AMD MANIPULATION_ACTIVE hard-block 5m entries (AL-D5b)", () => {
  const bars = generateSynthetic5mBars(220, 42);
  const frame5m = buildMarketStructureFrame(bars, { timeframe: "5m", detectPatterns: false });
  assert.equal(frame5m.available, true);

  // Inject an actionable OB to isolate hard-block behavior
  const syntheticFrame = {
    ...frame5m,
    ob_volume_zones: [
      { kind: "order_block", state: "active", side: "demand", tier: "swing", low: frame5m.price - 3, high: frame5m.price + 0.5, mid: frame5m.price - 1.2, mitigation_pct: 0.1, formation_buy_pct: 0.72, retest_buy_pct: 0.68, retest_touches: 1, retest_bars_ago: 0, rel_vol_ratio: 1.3, volume_pattern: "support_confluence", pattern_dir: 1, veto_dir: 0, sd_confirmed: true },
    ],
  };

  const spreadBlocked = evaluateAlgoLabs5m({
    frame5m: syntheticFrame,
    validators_ctx: { lensB: { spread_spike: true } },
  });
  assert.equal(spreadBlocked.action, "WAIT");
  assert.equal(spreadBlocked.reason, "liquidity:lens_b_health_block");

  const amdBlocked = evaluateAlgoLabs5m({
    frame5m: syntheticFrame,
    validators_ctx: { amd: { phase: "MANIPULATION_ACTIVE", reclaimed: false } },
  });
  assert.equal(amdBlocked.action, "WAIT");
  assert.equal(amdBlocked.reason, "amd:amd_manipulation_active");
});

test("AL0-7: Limit-First vs <=0.25 ATR Reclaim Market and SL Liquidity Buffer (AL-D6)", () => {
  const baseFrame = {
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3763, // 0.6 ATR above OB high 3760 -> must use LIMIT
    atr: 5,
    primary_zones: [],
    ob_volume_zones: [
      { kind: "order_block", state: "active", side: "demand", tier: "swing", low: 3756, high: 3760, mid: 3758, mitigation_pct: 0.1, formation_buy_pct: 0.75, retest_buy_pct: 0.70, retest_touches: 1, retest_bars_ago: 1, rel_vol_ratio: 1.2, volume_pattern: "support_confluence", pattern_dir: 1, veto_dir: 0, sd_confirmed: true },
    ],
    liquidity_l1: {
      pools: [{ kind: "EQL", price: 3754.5, broken: false }], // sits right below OB low 3756 (<0.5 ATR of initial SL 3755.25)
      intact_pools: [{ kind: "EQL", price: 3754.5, broken: false }],
      reclaim_sweeps: [],
    },
    harmonics: [],
    chart_patterns: [],
    target_confluence: { above: [], below: [], all: [] },
  };

  const resLimit = evaluateAlgoLabs5m({ frame5m: baseFrame });
  assert.equal(resLimit.action, "BUY");
  assert.equal(resLimit.plan.order_type, "LIMIT");
  assert.equal(resLimit.plan.entry, 3760);
  assert.equal(resLimit.plan.sl_liquidity_buffered, true);
  assert.ok(resLimit.plan.stop < 3754.5, "SL must be pushed beyond intact EQL pool 3754.5");

  // Price right at OB edge (<= 0.25 ATR) -> MARKET allowed on fresh retest reclaim
  const resMarket = evaluateAlgoLabs5m({ frame5m: { ...baseFrame, price: 3760.5 } });
  assert.equal(resMarket.action, "BUY");
  assert.equal(resMarket.plan.order_type, "MARKET");
});

test("AL0-8: closed-bar filter prevents lookahead in buildMarketStructureFrame", () => {
  const bars = generateSynthetic5mBars(220, 77);
  const cutoffMs = Date.parse(bars[180].close_time);
  const base = buildMarketStructureFrame(bars, { timeframe: "5m", nowMs: cutoffMs, detectPatterns: false });
  const mutated = bars.map((b, i) => (i > 180 ? { ...b, high: b.high + 500, low: b.low - 500, close: b.close + 250 } : b));
  const after = buildMarketStructureFrame(mutated, { timeframe: "5m", nowMs: cutoffMs, detectPatterns: false });
  assert.deepEqual(after, base);
});

test("AL0-9: algoLabsReading & Phase 0 study output are strictly price-free", () => {
  const bars = generateSynthetic5mBars(300, 19);
  const summary = runAlgoLabsPhase0Study(bars, { synthetic: true, step: 15, detectPatterns: false });
  assert.equal(summary.available, true);
  assert.equal(summary.synthetic, true);
  assert.equal(summary.promote_ready, false);
  assert.equal(summary.verdict, "hold");
  assert.deepEqual(priceKeysIn(summary), []);

  const frame5m = buildMarketStructureFrame(bars, { timeframe: "5m", detectPatterns: false });
  const evalRes = evaluateAlgoLabs5m({ frame5m }, { ALGO_LABS_MODE: "paper" });
  const reading = algoLabsReading(evalRes);
  assert.equal(reading.schema, ALGO_LABS_VERSION);
  assert.equal(reading.applied, false);
  assert.deepEqual(priceKeysIn(reading), []);
});

test("AL0-10: PR-AL0 stays strictly unwired from live Decision Engine/Omega and leaves ENGINE_CODE_HASH unchanged", () => {
  const hash = crypto.createHash("sha256").update(engineCodeSource()).digest("hex");
  assert.equal(hash, ENGINE_CODE_HASH);

  const liveFiles = [
    "src/decision-engine.mjs",
    "src/ea-signal.mjs",
    "src/omega-engine.mjs",
    "src/strategy-agents.mjs",
    "src/ledger-omega4.mjs",
  ];
  for (const rel of liveFiles) {
    const content = fs.readFileSync(path.resolve(rel), "utf8");
    assert.equal(content.includes("algo-structure-frame"), false, `${rel} must not import algo-structure-frame.mjs in PR-AL0`);
    assert.equal(content.includes("algo-labs-engine"), false, `${rel} must not import algo-labs-engine.mjs in PR-AL0`);
  }
});

test("AL0b-1: MT5-native volume required for divergence and counter-trend bullish divergence is veto-only", () => {
  const mkDivFrame = (pattern, dir, side, source) => ({
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3760,
    atr: 5,
    primary_zones: [],
    ob_volume_zones: [
      { kind: "breaker", state: "breaker", side, tier: "swing", low: 3756, high: 3761, mid: 3758.5, mitigation_pct: 0.1, formation_buy_pct: dir === 1 ? 0.25 : 0.75, retest_buy_pct: 0.5, retest_touches: 1, retest_bars_ago: 0, rel_vol_ratio: 1.2, formation_source: source, volume_pattern: pattern, pattern_dir: dir, veto_dir: -dir, sd_confirmed: true },
    ],
    liquidity_l1: { pools: [], intact_pools: [], reclaim_sweeps: [] },
    harmonics: [],
    chart_patterns: [],
    target_confluence: { above: [], below: [], all: [] },
  });

  const htfDownExtreme = { trend: { swing_dir: -1 }, dealing_range: { pd_pct: 12 }, liquidity_l1: { reclaim_sweeps: [] } };
  const htfUpExtreme = { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 88 }, liquidity_l1: { reclaim_sweeps: [] } };

  // Pre-MT5 proxy divergence rejected
  const proxyBear = evaluateAlgoLabs5m({ frame5m: mkDivFrame("bearish_divergence", -1, "supply_breaker", "bar_proxy"), frame15m: htfUpExtreme });
  assert.equal(proxyBear.action, "WAIT");
  assert.equal(proxyBear.reason, "divergence_requires_mt5_volume");

  // MT5-native bearish divergence at HTF extreme allowed at 0.5x
  const mt5Bear = evaluateAlgoLabs5m({ frame5m: mkDivFrame("bearish_divergence", -1, "supply_breaker", "mt5"), frame15m: htfUpExtreme });
  assert.equal(mt5Bear.action, "SELL");
  assert.equal(mt5Bear.risk_multiplier, 0.5);

  // MT5-native counter-trend bullish divergence returns WAIT + veto_side SELL (prevents falling-knife long)
  const mt5BullCounter = evaluateAlgoLabs5m({ frame5m: mkDivFrame("bullish_divergence", 1, "demand_breaker", "mt5"), frame15m: htfDownExtreme });
  assert.equal(mt5BullCounter.action, "WAIT");
  assert.equal(mt5BullCounter.reason, "counter_trend_bullish_divergence_veto_only");
  assert.equal(mt5BullCounter.veto_side, "SELL");
});

test("AL1-1: readAlgoLabsView returns view schema, 7 validators, 2x2 OB matrix, and price-free reading", async () => {
  const bars5m = generateSynthetic5mBars(240, 903);
  const kv = {
    async get(key) {
      if (key.endsWith("|5m")) return JSON.stringify(bars5m);
      return JSON.stringify(bars5m.filter((_, i) => i % 3 === 0));
    },
  };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv, ALGO_LABS_MODE: "paper" }, { now: Date.parse(bars5m.at(-1).close_time) + 1000 });
  assert.equal(view.schema, ALGO_LABS_VIEW_SCHEMA);
  assert.equal(view.mode, "paper");
  assert.equal(view.paper_only, true);
  assert.equal(view.mode_warning, null);
  assert.deepEqual(view.entry_gate.omega, { kill: false, kill_source: null, paused: false, blackout: false, blackout_reason: null });
  assert.equal(view.liquidity_streamline.lens_b_measured, false, "no lens state in this fixture");
  assert.equal(view.validators.length, 7);
  assert.ok(view.bars.length > 0 && view.bars.length <= 220);
  assert.ok(Array.isArray(view.ob_matrix.support_confluence));
  assert.ok(Array.isArray(view.ob_matrix.bearish_divergence));
  assert.ok(Array.isArray(view.harmonics_draw));
  assert.ok(Array.isArray(view.chart_patterns_draw));
  assert.deepEqual(priceKeysIn(view.evaluation.reading), []);
});

test("AL1-2: GET /api/algo-labs and Nexus Technical › Algo Labs wiring", () => {
  const indexSrc = fs.readFileSync(path.resolve("src/index.ts"), "utf8");
  assert.match(indexSrc, /INTEL_VIEW_PATHS[^\n]*"\/api\/algo-labs"/);
  assert.ok(indexSrc.includes('if (url.pathname === "/api/algo-labs")'));

  const appShell = fs.readFileSync(path.resolve("workers/xauusd-nexus-dashboard/ui/src/components/AppShell.tsx"), "utf8");
  const techSlice = appShell.slice(appShell.indexOf('{ title: "Technical"'), appShell.indexOf('{ title: "Intelligence"'));
  assert.ok(techSlice.includes('{ label: "Algo Labs", href: "/#/algo-labs", key: "algo-labs"'));

  const appTsx = fs.readFileSync(path.resolve("workers/xauusd-nexus-dashboard/ui/src/App.tsx"), "utf8");
  assert.ok(appTsx.includes('"algo-labs": AlgoLabs'));
});

test("AL1-3: buildMarketStructureFrame normalizes smc.trend string directions to -1/0/1 and reads smc.eq_pools", () => {
  const bars = generateSynthetic5mBars(260, 903);
  const frame = buildMarketStructureFrame(bars, { timeframe: "5m", detectPatterns: false });
  assert.equal(frame.available, true);
  assert.ok([-1, 0, 1].includes(frame.trend.swing_dir), `swing_dir must be numeric -1|0|1, got ${frame.trend.swing_dir}`);
  assert.ok([-1, 0, 1].includes(frame.trend.internal_dir), `internal_dir must be numeric -1|0|1, got ${frame.trend.internal_dir}`);
  assert.notEqual(frame.trend.internal_dir, 0, "trending synthetic series should emit non-zero internal_dir");
  assert.ok(Array.isArray(frame.liquidity_l1.pools));
  for (const p of frame.liquidity_l1.pools) {
    assert.ok(typeof p.price === "number" && Number.isFinite(p.price), "eq_pool price must be finite");
  }
});

test("AL1-4: extractAlgoTick returns strictly price-only quote and drops account fields", () => {
  const tick = extractAlgoTick(
    {
      connected: true,
      server: "SecretBroker-Live",
      account: { login: 123456, balance: 50000, equity: 50200 },
      positions: [{ ticket: 99 }],
      symbol: { name: "XAUUSD", bid: 4410.25, ask: 4410.55 },
    },
    { source: "feed", now: 1_700_000_000_000 },
  );
  assert.deepEqual(tick, {
    symbol: "OANDA:XAUUSD",
    bid: 4410.25,
    ask: 4410.55,
    mid: 4410.4,
    spread: 0.3,
    at_ms: 1_700_000_000_000,
    source: "feed",
  });
  assert.equal(extractAlgoTick({ symbol: { bid: 0, ask: 4410 } }), null);
  assert.equal(extractAlgoTick({ symbol: { bid: 4412, ask: 4410 } }), null);
  assert.equal(extractAlgoTick(null), null);
});

test("AL1-5: OB origin_time_s snaps to drawn chart bars and AlgoLabs uses fullZone OB bars + algo-tick push", async () => {
  const bars5m = generateSynthetic5mBars(260, 903);
  const kv = {
    async get(key) {
      if (key.endsWith("|5m")) return JSON.stringify(bars5m);
      return JSON.stringify(bars5m.filter((_, i) => i % 3 === 0));
    },
  };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv }, { now: Date.parse(bars5m.at(-1).close_time) + 1000 });
  const chartTimeSet = new Set(view.bars.map((b) => b.time));
  for (const z of view.ob_zones) {
    if (z.origin_time_s != null) {
      assert.ok(chartTimeSet.has(z.origin_time_s), `origin_time_s ${z.origin_time_s} must snap to a drawn bar`);
    }
  }
  const algoTsx = fs.readFileSync(path.resolve("workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx"), "utf8");
  assert.ok(algoTsx.includes("useFeedTickData<AlgoTick>()"), "AlgoLabs takes the algo-tick stream from the page's one socket (feed ticks only)");
  assert.ok(algoTsx.includes("fullZone: true"), "AlgoLabs enables opt-in full-zone OB volume bar");
  assert.ok(algoTsx.includes("harmonics_draw"), "AlgoLabs draws real harmonic pattern geometry");
  assert.ok(algoTsx.includes("chart_patterns_draw"), "AlgoLabs draws real chart pattern geometry");
  // The 5m chart is back as it was (owner 2026-12-10): its OB zones carry their edge prices again.
  assert.ok(algoTsx.includes("highText: fmtPrice(z.high)"), "AlgoLabs' chart keeps the OB edge prices");
});

test("AL1-6: readAlgoLabsView streamlines external S&D + PDH/PDL Liquidity and emits amd_draw + orb_draw", async () => {
  const bars5m = generateSynthetic5mBars(260, 903);
  const lastCloseMs = Date.parse(bars5m.at(-1).close_time);
  const bars15m = bars5m.filter((_, i) => i % 3 === 0);
  // Build 36 hourly bars spanning yesterday and today so PDH/PDL compute cleanly.
  const bars1h = [];
  for (let i = 36; i >= 1; i -= 1) {
    const closeMs = lastCloseMs - i * 3_600_000;
    const openMs = closeMs - 3_600_000;
    const base = 3650 + (i % 7) * 2;
    bars1h.push({
      open: base,
      high: base + 6,
      low: base - 4,
      close: base + 1,
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(closeMs).toISOString(),
    });
  }
  const hud15 = {
    timeframe: "15",
    chart_plane: {
      zones: {
        prophet: [{ side: "demand", bottom: 3640, top: 3648, active: true, touches: 1 }],
      },
    },
  };
  const kv = {
    async get(key) {
      if (key.endsWith("|5m")) return JSON.stringify(bars5m);
      if (key.endsWith("|15m")) return JSON.stringify(bars15m);
      if (key.endsWith("|1h")) return JSON.stringify(bars1h);
      if (key.endsWith("|4h")) return JSON.stringify(bars1h.filter((_, i) => i % 4 === 0));
      if (key === "hud:15:latest") return JSON.stringify(hud15);
      return null;
    },
  };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv }, { now: lastCloseMs + 1000 });
  assert.ok(view.sd_streamline && view.sd_streamline.external_boxes >= 1, "external S&D boxes streamlined");
  assert.ok(view.liquidity_streamline && view.liquidity_streamline.pdh != null && view.liquidity_streamline.pdl != null, "PDH/PDL streamlined into liquidity");
  assert.ok(view.amd_draw && typeof view.amd_draw.state === "string", "amd_draw present");
  assert.ok(view.orb_draw && Array.isArray(view.orb_draw.sessions), "orb_draw present");
  const algoTsx = fs.readFileSync(path.resolve("workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx"), "utf8");
  assert.ok(algoTsx.includes("boxes={overlays.boxes}"), "AlgoLabs passes AMD/ORB boxes to IntelChart");
  assert.ok(algoTsx.includes("amd_draw") && algoTsx.includes("orb_draw"), "AlgoLabs renders AMD and ORB overlays");
});

test("AL2-1: EA session classifier and pre-trade execution guard enforce rollover, spread, daily DD, cooldown, and 1-position limits", () => {
  assert.equal(classifyEaSession(Date.parse("2026-12-08T21:30:00Z")).blocked, true);
  assert.equal(classifyEaSession(Date.parse("2026-12-08T03:00:00Z")).size_cap, 0.5);
  assert.equal(classifyEaSession(Date.parse("2026-12-08T13:00:00Z")).size_cap, 1.0);
  assert.equal(classifyEaSession(Date.parse("2026-12-08T18:00:00Z")).size_cap, 0.75);

  const gRoll = evaluateEaExecutionGuard({ nowMs: Date.parse("2026-12-08T22:00:00Z") });
  assert.equal(gRoll.allowed, false);
  assert.equal(gRoll.reason, "session_rollover_blocked");

  const gSpread = evaluateEaExecutionGuard({ nowMs: Date.parse("2026-12-08T13:00:00Z"), spread: 0.8, stopDist: 4.0 });
  assert.equal(gSpread.allowed, false);
  assert.equal(gSpread.reason, "spread_to_sl_excessive");

  const gDaily = evaluateEaExecutionGuard({ nowMs: Date.parse("2026-12-08T13:00:00Z"), riskState: { daily_r: -2.1 } });
  assert.equal(gDaily.allowed, false);
  assert.equal(gDaily.reason, "daily_loss_limit_reached");

  const gCool = evaluateEaExecutionGuard({ nowMs: Date.parse("2026-12-08T13:00:00Z"), riskState: { consecutive_losses: 2, bars_since_last_loss: 5 } });
  assert.equal(gCool.allowed, false);
  assert.equal(gCool.reason, "loss_streak_cooldown");

  const gSlot = evaluateEaExecutionGuard({ nowMs: Date.parse("2026-12-08T13:00:00Z"), riskState: { has_open_position: true } });
  assert.equal(gSlot.allowed, false);
  assert.equal(gSlot.reason, "position_already_open");
});

test("AL2-2: stepPaperTradeOnBars simulates limit fill, partial TP1 + BE, TP2 runner, expiry, and veto exit", () => {
  const baseMs = Date.parse("2026-12-08T13:00:00Z");
  const limitTrade = {
    trade_key: "algo5m:t1:BUY",
    opened_at: new Date(baseMs).toISOString(),
    bar_close_ms: baseMs,
    side: "BUY",
    order_type: "LIMIT",
    pattern_cell: "support_confluence",
    entry_price: 3760,
    stop_price: 3755,
    current_stop: 3755,
    tp1_price: 3768,
    tp2_price: 3775,
    atr_5m: 4,
    ttl_bars_5m: 3,
    max_hold_bars_5m: 36,
    status: "PENDING_LIMIT",
    partial_taken: 0,
    be_moved: 0,
    bars_held: 0,
    mfe_r: 0,
    mae_r: 0,
  };

  // Expiry after 3 bars without touch
  const expired = stepPaperTradeOnBars(limitTrade, [
    { close_ms: baseMs + 300_000, high: 3765, low: 3762, close: 3764 },
    { close_ms: baseMs + 600_000, high: 3766, low: 3763, close: 3765 },
    { close_ms: baseMs + 900_000, high: 3767, low: 3763, close: 3766 },
  ]);
  assert.equal(expired.status, "EXPIRED");
  assert.equal(expired.realised_r, 0);

  // Fill -> TP1 partial (50%) + BE -> TP2 full win
  const won = stepPaperTradeOnBars(limitTrade, [
    { close_ms: baseMs + 300_000, high: 3762, low: 3759.5, close: 3761 },
    { close_ms: baseMs + 600_000, high: 3769, low: 3761, close: 3768 },
    { close_ms: baseMs + 900_000, high: 3776, low: 3767, close: 3775 },
  ]);
  assert.equal(won.status, "CLOSED");
  assert.equal(won.exit_reason, "TP1_TP2");
  assert.equal(won.partial_taken, 1);
  assert.equal(won.be_moved, 1);
  assert.ok(won.realised_r > 2.0, `Expected net > +2.0R, got ${won.realised_r}`);

  // Fill -> TP1 partial -> pullback to BE stop (TP1_BE locks profit!)
  const partialBe = stepPaperTradeOnBars(limitTrade, [
    { close_ms: baseMs + 300_000, high: 3762, low: 3759.5, close: 3761 },
    { close_ms: baseMs + 600_000, high: 3769, low: 3761, close: 3768 },
    { close_ms: baseMs + 900_000, high: 3766, low: 3759.8, close: 3760 },
  ]);
  assert.equal(partialBe.status, "CLOSED");
  assert.equal(partialBe.exit_reason, "TP1_BE");
  assert.ok(partialBe.realised_r > 0.5, `TP1_BE should lock positive R, got ${partialBe.realised_r}`);
});

test("AL2-3: D1 paper ledger step, summary, retention prune, and strict record-only isolation", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() {
      const r = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: r.changes } };
    },
    async first() {
      return raw.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: raw.prepare(sql).all(...params) };
    },
  });
  const DB = { prepare: (sql) => stmt(sql) };
  const now = Date.parse("2026-12-08T13:05:00Z");
  const evalBundle = {
    atr5m: 4,
    closed5m: [{ close_ms: now, high: 3762, low: 3758, close: 3760 }],
    evalRes: {
      action: "BUY",
      ea_guard: { spread_to_sl_ratio: 0.04 }, // F7: a measured spread (a fresh live tick)
      candidate_pattern: "support_confluence",
      sd_confirmed: true,
      risk_multiplier: 1.0,
      mtf: { regime_tag: "with_trend" },
      boost_count: 2,
      plan: {
        order_type: "MARKET",
        ttl_bars_5m: 0,
        entry: 3760,
        stop: 3755,
        tp1: 3768,
        tp2: 3775,
        risk_pct: 0.5,
        max_hold_bars_5m: 36,
        session: "London/NY Overlap",
        sl_liquidity_buffered: false,
        tp1_sources: ["liquidity_pool:EQH"],
        has_pattern_target_confluence: false,
      },
    },
  };

  // Inert when mode is off
  assert.equal((await algoLabsPaperStep({ DB }, { now, evalBundle })).status, "off");

  // Opens paper trade when mode is paper
  const step1 = await algoLabsPaperStep({ DB, ALGO_LABS_MODE: "paper" }, { now, evalBundle });
  assert.equal(step1.status, "written");
  assert.ok(step1.opened);

  const sum1 = await readAlgoLabsPaperSummary({ DB }, { now, currentPrice: 3765 });
  assert.equal(sum1.schema, ALGO_PAPER_SCHEMA);
  assert.equal(sum1.active_trade.status, "OPEN");
  assert.equal(sum1.active_trade.unrealized_r, 1);

  // Advance to TP2 close
  const step2 = await algoLabsPaperStep(
    { DB, ALGO_LABS_MODE: "paper" },
    {
      now: now + 600_000,
      evalBundle: {
        atr5m: 4,
        closed5m: [
          { close_ms: now, high: 3762, low: 3758, close: 3760 },
          { close_ms: now + 300_000, high: 3769, low: 3760, close: 3768 },
          { close_ms: now + 600_000, high: 3776, low: 3767, close: 3775 },
        ],
        evalRes: { action: "WAIT" },
      },
    },
  );
  assert.equal(step2.status, "written");
  assert.equal(step2.updated, 1);

  const sum2 = await readAlgoLabsPaperSummary({ DB }, { now: now + 600_000 });
  assert.equal(sum2.active_trade, null);
  assert.equal(sum2.stats.closed_trades, 1);
  assert.equal(sum2.stats.win_rate_pct, 100);

  // Retention prune drops >90d closed rows
  const pruned = await pruneAlgoLabsPaperTrades({ DB }, { now: now + 95 * 86_400_000 });
  assert.equal(pruned.deleted, 1);

  // Strict record-only isolation: live decision / Omega / EA paths never import algo-labs-paper.mjs
  for (const rel of ["src/decision-engine.mjs", "src/ea-signal.mjs", "src/omega-engine.mjs", "src/strategy-agents.mjs"]) {
    assert.equal(fs.readFileSync(path.resolve(rel), "utf8").includes("algo-labs-paper"), false, `${rel} must never import algo-labs-paper.mjs`);
  }
});

test("AL2b-1: 5m Structure Trail advances runner SL behind confirmed swing low on BOS and closes TP1_TRAIL with locked profit", () => {
  const baseMs = Date.parse("2026-12-08T10:00:00Z");
  const trade = {
    trade_key: "algo5m:trail1:BUY",
    opened_at: new Date(baseMs).toISOString(),
    bar_close_ms: baseMs,
    side: "BUY",
    order_type: "MARKET",
    pattern_cell: "support_confluence",
    entry_price: 3760,
    stop_price: 3755,
    current_stop: 3755,
    tp1_price: 3768,
    tp2_price: 3785,
    atr_5m: 4,
    ttl_bars_5m: 0,
    max_hold_bars_5m: 36,
    status: "OPEN",
    partial_taken: 0,
    be_moved: 0,
    bars_held: 0,
    mfe_r: 0,
    mae_r: 0,
  };
  // Bar 0 hits TP1 (3768) -> BE at 3760. Bars 1..5 form a confirmed higher swing low at bar 3 (low 3766)
  // followed by upward BOS at bar 6 (close 3774 > 3771), advancing stop to 3766 - 0.15*4 = 3765.40;
  // Bar 7 pulls back to 3765.0 -> exits TP1_TRAIL with runner profit locked above BE!
  const bars = [
    { close_ms: baseMs + 300_000, high: 3770, low: 3760.5, close: 3769 },
    { close_ms: baseMs + 600_000, high: 3771, low: 3768, close: 3769 },
    { close_ms: baseMs + 900_000, high: 3769, low: 3767, close: 3767.5 },
    { close_ms: baseMs + 1_200_000, high: 3768, low: 3766, close: 3767 }, // confirmed swing low = 3766
    { close_ms: baseMs + 1_500_000, high: 3769, low: 3767, close: 3768.5 },
    { close_ms: baseMs + 1_800_000, high: 3771, low: 3768, close: 3770.5 }, // pivot 3 confirmed here (i=5)
    { close_ms: baseMs + 2_100_000, high: 3775, low: 3770, close: 3774 }, // BOS above 3771 -> trails stop to 3765.40
    { close_ms: baseMs + 2_400_000, high: 3773, low: 3765, close: 3765.2 }, // hits trailed stop
  ];
  const res = stepPaperTradeOnBars(trade, bars);
  assert.equal(res.status, "CLOSED");
  assert.equal(res.exit_reason, "TP1_TRAIL");
  assert.equal(res.current_stop, 3765.4);
  assert.ok(res.realised_r > 1.2, `TP1_TRAIL should beat TP1_BE, got ${res.realised_r}`);
});

test("AL2b-2: summarizePaperTrades computes per-session breakdown and Fail-Safe Auto-Mute / Auto-Demotion", () => {
  const now = Date.parse("2026-12-08T15:00:00Z");
  const rows = [];
  for (let i = 0; i < 20; i += 1) {
    rows.push({
      trade_key: `asia:${i}`,
      opened_at: new Date(now - (40 - i) * 3_600_000).toISOString(),
      closed_at: new Date(now - (39 - i) * 3_600_000).toISOString(),
      bar_close_ms: now - (40 - i) * 3_600_000,
      side: "BUY",
      order_type: "LIMIT",
      pattern_cell: "support_confluence",
      session: "Asia",
      status: "CLOSED",
      realised_r: i % 4 === 0 ? 1.0 : -1.0, // negative rolling 20 (-0.5R avg) & MaxDD > 6R
      entry_price: 3760,
      stop_price: 3755,
      current_stop: 3755,
      tp1_price: 3768,
      tp2_price: 3775,
    });
  }
  const sum = summarizePaperTrades(rows, { now });
  assert.equal(sum.by_session.Asia.trades, 20);
  assert.equal(sum.by_session.Asia.auto_muted, true);
  assert.equal(sum.by_session.London.auto_muted, false);
  assert.ok(sum.self_defense.muted_sessions.includes("Asia"));
  assert.ok(sum.self_defense.muted_cells.includes("support_confluence"));
  assert.equal(sum.self_defense.global_demote_triggered, true);
  assert.equal(sum.self_defense.status, "demote_triggered");
});

test("AL2b-3: formatAlgoPaperTelegram emits English event alerts and algoLabsPaperStep sends on state transitions", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() {
      const r = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: r.changes } };
    },
    async first() {
      return raw.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: raw.prepare(sql).all(...params) };
    },
  });
  const DB = { prepare: (sql) => stmt(sql) };
  const sent = [];
  const send = async (text) => { sent.push(text); };
  const now = Date.parse("2026-12-08T13:05:00Z");

  await algoLabsPaperStep(
    { DB, ALGO_LABS_MODE: "paper" },
    {
      now,
      send,
      evalBundle: {
        atr5m: 4,
        closed5m: [{ close_ms: now, high: 3762, low: 3758, close: 3760 }],
        evalRes: {
          action: "BUY",
          ea_guard: { spread_to_sl_ratio: 0.04 }, // F7: a measured spread (a fresh live tick)
          candidate_pattern: "support_confluence",
          sd_confirmed: true,
          risk_multiplier: 1.0,
          mtf: { regime_tag: "with_trend" },
          plan: { order_type: "MARKET", ttl_bars_5m: 0, entry: 3760, stop: 3755, tp1: 3768, tp2: 3775, risk_pct: 0.5, session: "London/NY Overlap" },
        },
      },
    },
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0], /\[Algo Labs 5m · PAPER\] NEW ▲ BUY MARKET/);

  // Advance to TP2 close -> sends CLOSED alert
  await algoLabsPaperStep(
    { DB, ALGO_LABS_MODE: "paper" },
    {
      now: now + 600_000,
      send,
      evalBundle: {
        atr5m: 4,
        closed5m: [
          { close_ms: now, high: 3762, low: 3758, close: 3760 },
          { close_ms: now + 300_000, high: 3776, low: 3760, close: 3775 },
        ],
        evalRes: { action: "WAIT" },
      },
    },
  );
  assert.equal(sent.length, 2);
  // New trades follow the standalone 0.01-lot model: one position, closed whole at the hard TP (no 50% partial)
  assert.match(sent[1], /CLOSED ▲ BUY · TP2_HIT/);
  assert.ok(formatAlgoPaperTelegram("FILLED", { side: "SELL", entry_price: 3780, current_stop: 3785, tp1_price: 3770, tp2_price: 3760, pattern_cell: "bearish_divergence" }).includes("FILLED ▼ SELL"));
});

test("AL2b-4: TP2 runner is strictly farther in profit than TP1 for both BUY and SELL even when highest confluence is far away", () => {
  const mkFrame = (dir, targets) => ({
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3780,
    atr: 4,
    primary_zones: [],
    ob_volume_zones: [
      {
        kind: "order_block",
        state: "active",
        side: dir === 1 ? "demand" : "supply",
        tier: "swing",
        low: dir === 1 ? 3774 : 3781,
        high: dir === 1 ? 3779 : 3786,
        mid: dir === 1 ? 3776.5 : 3783.5,
        mitigation_pct: 0,
        formation_buy_pct: dir === 1 ? 0.78 : 0.22,
        retest_buy_pct: dir === 1 ? 0.75 : 0.25,
        retest_touches: 1,
        retest_bars_ago: 0,
        rel_vol_ratio: 1.2,
        formation_source: "mt5",
        volume_pattern: dir === 1 ? "support_confluence" : "resistance_confluence",
        pattern_dir: dir,
        veto_dir: 0,
        sd_confirmed: true,
      },
    ],
    liquidity_l1: { pools: [], intact_pools: [], reclaim_sweeps: [] },
    harmonics: [],
    chart_patterns: [],
    target_confluence: {
      above: dir === 1 ? targets : [],
      below: dir === -1 ? targets : [],
      all: targets,
    },
  });

  // Case 1 BUY: highest confluence is FAR (+4R @ 3803), lower confluence is NEAR (+2R @ 3791)
  const buyRes = evaluateAlgoLabs5m({
    frame5m: mkFrame(1, [
      { price: 3803, dist_atr: 5.75, confluence_score: 3.5, confluence_count: 3, sources: ["liquidity_pool:EQH"], states: ["intact"], has_harmonic: true, has_chart_pattern: false },
      { price: 3791, dist_atr: 2.75, confluence_score: 1.2, confluence_count: 1, sources: ["order_block:supply"], states: ["active"], has_harmonic: false, has_chart_pattern: false },
    ]),
    frame15m: { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 40 }, liquidity_l1: { reclaim_sweeps: [] } },
  });
  assert.equal(buyRes.action, "BUY");
  assert.ok(buyRes.plan.entry < buyRes.plan.tp1, `BUY entry (${buyRes.plan.entry}) must be < tp1 (${buyRes.plan.tp1})`);
  assert.ok(buyRes.plan.tp1 < buyRes.plan.tp2, `BUY tp1 (${buyRes.plan.tp1}) must be < tp2 (${buyRes.plan.tp2})`);

  // Case 2 BUY: only ONE far target (+4R @ 3805) -> fallback TP2 must still be > TP1
  const buySingle = evaluateAlgoLabs5m({
    frame5m: mkFrame(1, [
      { price: 3805, dist_atr: 6.25, confluence_score: 2.5, confluence_count: 2, sources: ["liquidity_pool:EQH"], states: ["intact"], has_harmonic: false, has_chart_pattern: false },
    ]),
    frame15m: { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 40 }, liquidity_l1: { reclaim_sweeps: [] } },
  });
  assert.equal(buySingle.action, "BUY");
  assert.ok(buySingle.plan.tp2 > buySingle.plan.tp1, `BUY fallback tp2 (${buySingle.plan.tp2}) must exceed tp1 (${buySingle.plan.tp1})`);

  // Case 3 SELL: highest confluence is FAR (-4R @ 3757), lower confluence is NEAR (-2R @ 3769)
  const sellRes = evaluateAlgoLabs5m({
    frame5m: mkFrame(-1, [
      { price: 3757, dist_atr: 5.75, confluence_score: 3.5, confluence_count: 3, sources: ["liquidity_pool:EQL"], states: ["intact"], has_harmonic: true, has_chart_pattern: false },
      { price: 3769, dist_atr: 2.75, confluence_score: 1.2, confluence_count: 1, sources: ["order_block:demand"], states: ["active"], has_harmonic: false, has_chart_pattern: false },
    ]),
    frame15m: { trend: { swing_dir: -1 }, dealing_range: { pd_pct: 60 }, liquidity_l1: { reclaim_sweeps: [] } },
  });
  assert.equal(sellRes.action, "SELL");
  assert.ok(sellRes.plan.entry > sellRes.plan.tp1, `SELL entry (${sellRes.plan.entry}) must be > tp1 (${sellRes.plan.tp1})`);
  assert.ok(sellRes.plan.tp1 > sellRes.plan.tp2, `SELL tp1 (${sellRes.plan.tp1}) must be > tp2 (${sellRes.plan.tp2})`);

  // Case 4 Paper ledger defensive guard on legacy row with inverted TP1/TP2
  const sum = summarizePaperTrades([
    {
      trade_key: "legacy:1",
      opened_at: "2026-12-08T00:30:00Z",
      bar_close_ms: Date.parse("2026-12-08T00:30:00Z"),
      side: "BUY",
      order_type: "LIMIT",
      pattern_cell: "support_confluence",
      status: "PENDING_LIMIT",
      entry_price: 3778,
      stop_price: 3772,
      current_stop: 3772,
      tp1_price: 3800,
      tp2_price: 3793,
    },
  ]);
  assert.ok(sum.active_trade.tp2_price > sum.active_trade.tp1_price, "summarizePaperTrades normalizes legacy inverted TP2");
  assert.equal(sum.recent_trades[0].tp2_price, sum.active_trade.tp2_price, "recent_trades carries normalized tp2_price matching active_trade");
  assert.equal(sum.recent_trades[0].current_stop, sum.active_trade.current_stop, "recent_trades carries current_stop matching active_trade");
});

test("AL2c-1 (AL-TP-MFE): TP1 capped at +1.0R net and TP2 at 2.0R, never the +14R PDH or a far OB", () => {
  // Reproduces live 2026-12-08 BUY setup: Entry ~3765.62, SL ~3761.52 (risk ~4.10),
  // with a far PDH target at 3823.29 (+14R) and realistic supply OB targets at 3775.5 (+2.4R) & 3787.06 (+5.2R).
  const frame5m = {
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3766.0,
    atr: 3.5,
    primary_zones: [],
    ob_volume_zones: [
      {
        kind: "order_block",
        state: "active",
        side: "demand",
        tier: "swing",
        low: 3762.5,
        high: 3766.5,
        mid: 3764.5,
        mitigation_pct: 0,
        formation_buy_pct: 0.78,
        retest_buy_pct: 0.74,
        retest_touches: 1,
        retest_bars_ago: 0,
        rel_vol_ratio: 1.2,
        formation_source: "mt5",
        volume_pattern: "support_confluence",
        pattern_dir: 1,
        veto_dir: 0,
        sd_confirmed: true,
      },
    ],
    liquidity_l1: { pools: [], intact_pools: [], reclaim_sweeps: [] },
    harmonics: [],
    chart_patterns: [],
    target_confluence: {
      above: [
        { price: 3823.29, dist_atr: 16.4, confluence_score: 4.0, confluence_count: 3, sources: ["liquidity_pool:PDH"], states: ["intact"], has_harmonic: false, has_chart_pattern: false },
        { price: 3787.06, dist_atr: 6.0, confluence_score: 2.4, confluence_count: 2, sources: ["order_block:supply"], states: ["active"], has_harmonic: false, has_chart_pattern: false },
        { price: 3775.50, dist_atr: 2.7, confluence_score: 1.8, confluence_count: 1, sources: ["order_block:supply"], states: ["active"], has_harmonic: false, has_chart_pattern: false },
      ],
      below: [],
      all: [],
    },
  };
  const res = evaluateAlgoLabs5m({
    frame5m,
    frame15m: { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 35 }, liquidity_l1: { reclaim_sweeps: [] } },
  });
  assert.equal(res.action, "BUY");
  const risk = res.plan.entry - res.plan.stop;
  const tp1R = (res.plan.tp1 - res.plan.entry) / risk;
  const tp2R = (res.plan.tp2 - res.plan.entry) / risk;
  assert.ok(tp1R <= 1.15, `TP1 R (${tp1R.toFixed(2)}R) must stay within the 1.0R net cap (not +14R PDH, not the +2.4R OB)`);
  assert.ok(tp2R <= 2.15, `TP2 R (${tp2R.toFixed(2)}R) must stay within the 2.0R cap`);
  assert.equal(res.plan.net_rrr, 1, "TP1 at +1.0R net of costs (no structural target inside the band: the measured cap)");
  assert.equal(res.plan.meets_min_rrr, true, "the entry floor follows TP1");
  assert.deepEqual(res.plan.tp1_sources, ["measured_intraday_cap"]);
  assert.ok(Math.abs(tp2R - 2) < 1e-6, "TP2 at the 2.0R fallback (the OBs at +2.4R and +5.2R are past the cap)");
});

test("AL2c-2: stepActivePaperOnTick executes intrabar TP1/BE/TP2 on live ticks immediately with zero duplicate Telegram alerts", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() {
      const r = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: r.changes } };
    },
    async first() {
      return raw.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: raw.prepare(sql).all(...params) };
    },
  });
  const DB = { prepare: (sql) => stmt(sql) };
  const sent = [];
  const send = async (text) => { sent.push(text); };
  const t0 = Date.parse("2026-12-08T01:00:00Z");

  // Open a BUY LIMIT trade on closed 5m bar
  await algoLabsPaperStep(
    { DB, ALGO_LABS_MODE: "paper" },
    {
      now: t0,
      send,
      evalBundle: {
        atr5m: 4,
        closed5m: [{ close_ms: t0, high: 3768, low: 3764, close: 3766 }],
        evalRes: {
          action: "BUY",
          ea_guard: { spread_to_sl_ratio: 0.04 }, // F7: a measured spread (a fresh live tick)
          candidate_pattern: "support_confluence",
          sd_confirmed: true,
          risk_multiplier: 1.0,
          mtf: { regime_tag: "with_trend" },
          plan: { order_type: "LIMIT", ttl_bars_5m: 4, entry: 3765, stop: 3761, tp1: 3775, tp2: 3787, risk_pct: 0.5, session: "Asia" },
        },
        // bullish 5m momentum on the signal bar: the micro-lot TP1 decision on a later tick extends instead of closing
        trend5m: { available: true, signal_dir: 1, overlay_alignment: 4, climax_exit: null },
      },
    },
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0], /NEW ▲ BUY LIMIT/);

  // 1) Live tick 30s later fills the BUY LIMIT mid-bar (ask <= 3765) -> instant FILLED alert
  const r1 = await stepActivePaperOnTick(
    { DB, ALGO_LABS_MODE: "paper" },
    { now: t0 + 30_000, liveTick: { bid: 3764.6, ask: 3764.9, at_ms: t0 + 30_000 }, send },
  );
  assert.equal(r1.status, "written");
  assert.equal(r1.has_active_trade, true);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /FILLED ▲ BUY/);

  // 2) Live tick hits TP1 (3775) -> 0.01-lot Smart Hybrid locks SL+ (momentum stored with the trade), no close
  const r2 = await stepActivePaperOnTick(
    { DB, ALGO_LABS_MODE: "paper" },
    { now: t0 + 60_000, liveTick: { bid: 3775.4, ask: 3775.7, at_ms: t0 + 60_000 }, send },
  );
  assert.equal(r2.status, "written");
  assert.equal(sent.length, 3);
  assert.match(sent[2], /TP1 EXTEND \(0\.01\) \+ SL\+ LOCK/);

  // Re-running with same tick does not duplicate alerts
  const r2Dup = await stepActivePaperOnTick(
    { DB, ALGO_LABS_MODE: "paper" },
    { now: t0 + 75_000, liveTick: { bid: 3775.4, ask: 3775.7, at_ms: t0 + 75_000 }, send },
  );
  assert.equal(r2Dup.status, "unchanged");
  assert.equal(sent.length, 3);

  // 3) Live tick hits TP2 (3787) -> the whole 0.01 lot closes at the hard TP, has_active_trade becomes false
  const r3 = await stepActivePaperOnTick(
    { DB, ALGO_LABS_MODE: "paper" },
    { now: t0 + 90_000, liveTick: { bid: 3787.2, ask: 3787.5, at_ms: t0 + 90_000 }, send },
  );
  assert.equal(r3.status, "written");
  assert.equal(r3.has_active_trade, false);
  assert.equal(sent.length, 4);
  assert.match(sent[3], /CLOSED ▲ BUY · TP2_HIT/);

  // 4) Subsequent tick check sees idle state immediately
  const r4 = await stepActivePaperOnTick(
    { DB, ALGO_LABS_MODE: "paper" },
    { now: t0 + 105_000, liveTick: { bid: 3788.0, ask: 3788.3, at_ms: t0 + 105_000 }, send },
  );
  assert.equal(r4.status, "idle");
  assert.equal(r4.has_active_trade, false);
  assert.equal(sent.length, 4);
});

test("AL2d-1: directional AMD MANIPULATION guard blocks chasing the fakeout sweep but allows distribution-aligned 5m OB at 0.5x caution", () => {
  const mkFrame = (dir) => ({
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe: "5m",
    price: 3783.0,
    atr: 3.5,
    primary_zones: [],
    ob_volume_zones: [
      {
        kind: "order_block",
        state: "active",
        side: dir === 1 ? "demand" : "supply",
        tier: "swing",
        low: dir === 1 ? 3779.0 : 3782.0,
        high: dir === 1 ? 3783.5 : 3786.0,
        mid: dir === 1 ? 3781.25 : 3784.0,
        mitigation_pct: 0,
        formation_buy_pct: dir === 1 ? 0.8 : 0.18,
        retest_buy_pct: dir === 1 ? 0.74 : 0.25,
        retest_touches: 1,
        retest_bars_ago: 0,
        rel_vol_ratio: 1.2,
        formation_source: "mt5",
        volume_pattern: dir === 1 ? "support_confluence" : "resistance_confluence",
        pattern_dir: dir,
        veto_dir: 0,
        sd_confirmed: true,
      },
    ],
    liquidity_l1: { pools: [], intact_pools: [], reclaim_sweeps: [] },
    harmonics: [],
    chart_patterns: [],
    target_confluence: { above: [], below: [], all: [] },
  });

  // Buy-side sweep (amd.direction = -1 expecting bearish distribution):
  // 1) BUY chases the fakeout sweep -> HARD BLOCK
  const buyChasing = evaluateAlgoLabs5m({
    frame5m: mkFrame(1),
    validators_ctx: { amd: { phase: "MANIPULATION_ACTIVE", reclaimed: false, direction: -1 } },
  });
  assert.equal(buyChasing.action, "WAIT");
  assert.equal(buyChasing.reason, "amd:amd_manipulation_chasing_sweep");

  // 2) SELL aligns with expected bearish distribution -> ALLOWED at 0.5x caution
  const sellAligned = evaluateAlgoLabs5m({
    frame5m: mkFrame(-1),
    validators_ctx: { amd: { phase: "MANIPULATION_ACTIVE", reclaimed: false, direction: -1 } },
  });
  assert.equal(sellAligned.action, "SELL");
  assert.equal(sellAligned.risk_multiplier, 0.5);
  assert.equal(sellAligned.validators.amd.caution, true);
  assert.equal(sellAligned.validators.amd.reason, "amd_manipulation_aligned_caution");
});

test("AL2e-1: HTF frames analyse the full SMC window so the 15m/1H swing trend that gates counter-trend 5m setups is set", async () => {
  assert.equal(ALGO_LABS_HTF_BARS, 500, "HTF frames use the frame's full analysis window");
  // Rising zigzag (100 bars up, 40 bars down): higher highs and higher lows, a bullish swing trend.
  const zigzag = (n, endCloseMs, stepMs) => {
    const out = [];
    let px = 3000;
    for (let i = 0; i < n; i += 1) {
      const open = px;
      const close = px + (i % 140 < 100 ? 0.9 : -1.25);
      px = close;
      const closeMs = endCloseMs - (n - 1 - i) * stepMs;
      out.push({
        open,
        high: Math.max(open, close) + 0.6,
        low: Math.min(open, close) - 0.6,
        close,
        open_time: new Date(closeMs - stepMs).toISOString(),
        close_time: new Date(closeMs).toISOString(),
      });
    }
    return out;
  };
  const bars5m = generateSynthetic5mBars(260, 917);
  const lastCloseMs = Date.parse(bars5m.at(-1).close_time);
  const bars15m = zigzag(600, lastCloseMs, 900_000);
  const bars1h = zigzag(600, lastCloseMs, 3_600_000);

  // The old 240 x 1H window confirms no swing pivot + BOS on this series: swing_dir stayed 0.
  const nowMs = lastCloseMs + 1000;
  assert.equal(buildMarketStructureFrame(bars1h.slice(-240), { timeframe: "1H", nowMs, detectPatterns: false }).trend.swing_dir, 0);

  const kv = {
    async get(key) {
      if (key.endsWith("|5m")) return JSON.stringify(bars5m);
      if (key.endsWith("|15m")) return JSON.stringify(bars15m);
      if (key.endsWith("|1h")) return JSON.stringify(bars1h);
      if (key.endsWith("|4h")) return JSON.stringify(bars1h.filter((_, i) => i % 4 === 0));
      return null;
    },
  };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv }, { now: nowMs });
  assert.equal(view.mtf["1H"].swing_dir, 1, "1H swing trend is set from the full window");
  assert.equal(view.mtf["15m"].swing_dir, 1, "15m swing trend is set from the full window");
});

// ---- Standalone parity: the local machine's 0.01-lot management and equity throttle on the paper ledger ----------
function microTrade(over = {}) {
  const baseMs = Date.parse("2026-12-08T10:00:00Z");
  return {
    trade_key: "algo5m:micro:BUY",
    opened_at: new Date(baseMs).toISOString(),
    bar_close_ms: baseMs,
    side: "BUY",
    order_type: "MARKET",
    pattern_cell: "support_confluence",
    entry_price: 3760,
    stop_price: 3755,
    current_stop: 3755,
    tp1_price: 3766,
    tp2_price: 3775,
    atr_5m: 4,
    ttl_bars_5m: 0,
    max_hold_bars_5m: 36,
    status: "OPEN",
    filled_at: new Date(baseMs).toISOString(),
    filled_bar_ms: baseMs,
    partial_taken: 0,
    be_moved: 0,
    bars_held: 0,
    mfe_r: 0,
    mae_r: 0,
    meta_json: JSON.stringify({ mgmt: { model: ALGO_MICRO_LOT_MODEL } }),
    ...over,
  };
}
const BULL_TREND = { available: true, signal_dir: 1, overlay_alignment: 4, climax_exit: null };
const at = (k) => Date.parse("2026-12-08T10:00:00Z") + k * 300_000;

test("AL3-1: equity throttle halves risk only while closed paper equity is more than 4R below its peak", () => {
  const rows = (rs) => rs.map((r, i) => ({ status: "CLOSED", realised_r: r, bar_close_ms: 1_000 + i }));
  assert.equal(algoEquityThrottleState([]).active, false);
  assert.equal(algoEquityThrottleState(rows([2, 1, -1, -1, -1, -1])).active, false); // exactly 4R below: not yet
  const st = algoEquityThrottleState([...rows([2, 1, -1, -1, -1, -1, -0.5]), { status: "OPEN", realised_r: null, bar_close_ms: 9_999 }]);
  assert.deepEqual(st, { dd_from_peak_r: 4.5, threshold_r: 4, active: true, multiplier: ALGO_EQUITY_THROTTLE.multiplier });
  assert.equal(algoEquityThrottleState(rows([2, 1, -1, -1, -1, -1, -0.5, 8]).reverse()).active, false);
  assert.equal(summarizePaperTrades(rows([2, 1, -1, -1, -1, -1, -0.5])).equity_throttle.active, true);
});

test("AL3-2: micro-lot TP1 without aligned momentum closes 100% at TP1; legacy rows keep the 50% partial replay", () => {
  const bars = [{ close_ms: at(1), high: 3767, low: 3759, close: 3765 }];
  const res = stepMicroLotPaperTrade(microTrade(), bars, { trend5m: null });
  assert.equal(res.status, "CLOSED");
  assert.equal(res.exit_reason, "TP1_FULL");
  assert.equal(res.realised_r, Number((1.2 - (ALGO_LABS_RULES.estimated_cost_atr * 4) / 5).toFixed(3)));

  assert.equal(isMicroLotPaperTrade(microTrade()), true);
  const legacy = stepAlgoPaperTrade(microTrade({ meta_json: null }), bars, { trend5m: null });
  assert.equal(legacy.status, "BE_PROTECTED");
  assert.equal(legacy.partial_taken, 1);
});

test("AL3-3: micro-lot TP1 with aligned momentum locks SL+, extends TP2 -> TP3 near target, then takes TP3", () => {
  let t = microTrade();
  // bar 1: TP1 (3766) hit with bullish momentum -> SL+ at entry + max(1R, 75% of 6) = 3765, no close
  t = stepMicroLotPaperTrade(t, [{ close_ms: at(1), high: 3767, low: 3760, close: 3766.5 }], { trend5m: BULL_TREND });
  assert.equal(t.status, "BE_PROTECTED");
  assert.equal(t.partial_taken, 1);
  assert.equal(t.current_stop, 3765);
  assert.equal(JSON.parse(t.meta_json).micro_tp1_extended, true);
  // bar 2 closes 1.0 below TP2 (inside the 2.0 trigger band) with momentum -> TP 3775 -> 3785, SL+ at 85% of 15 = 3772.75
  const bars = [{ close_ms: at(1), high: 3767, low: 3760, close: 3766.5 }, { close_ms: at(2), high: 3774.5, low: 3766, close: 3774 }];
  t = stepMicroLotPaperTrade(t, bars, { trend5m: BULL_TREND });
  assert.equal(t.tp2_price, 3785);
  assert.equal(t.current_stop, 3772.75);
  assert.equal(JSON.parse(t.meta_json).tp_extensions, 1);
  // no new bar -> nothing to do; same call again is a no-op
  assert.equal(stepMicroLotPaperTrade(t, bars, { trend5m: BULL_TREND }).changed, false);
  // bar 3 reaches 3785 -> TP3_HIT for the whole position
  t = stepMicroLotPaperTrade(t, [...bars, { close_ms: at(3), high: 3786, low: 3774, close: 3785.5 }], { trend5m: BULL_TREND });
  assert.equal(t.status, "CLOSED");
  assert.equal(t.exit_reason, "TP3_HIT");
  assert.equal(t.realised_r, Number((5 - (ALGO_LABS_RULES.estimated_cost_atr * 4) / 5).toFixed(3)));
});

test("AL3-4: micro-lot runner is trailed by the ATR ratchet and the stored momentum drives the tick-path TP1 decision", () => {
  // TP1 extension on the bar path, then a straight run to 3772 with momentum fading (no extension): ratchet 3772 - 6 = 3766
  let t = stepMicroLotPaperTrade(microTrade(), [{ close_ms: at(1), high: 3767, low: 3760, close: 3766.5 }], { trend5m: BULL_TREND });
  const fading = { ...BULL_TREND, overlay_alignment: 1 };
  t = stepMicroLotPaperTrade(t, [{ close_ms: at(1), high: 3767, low: 3760, close: 3766.5 }, { close_ms: at(2), high: 3772, low: 3766, close: 3771.5 }], { trend5m: fading });
  assert.equal(t.current_stop, 3766);
  assert.equal(t.status, "BE_PROTECTED");

  // Tick path (no trend5m argument) reuses the momentum stored by the last closed-bar step
  let u = stepMicroLotPaperTrade(microTrade(), [{ close_ms: at(1), high: 3763, low: 3759, close: 3762 }], { trend5m: BULL_TREND });
  assert.equal(JSON.parse(u.meta_json).mgmt.trend_5m.signal_dir, 1);
  u = stepMicroLotPaperTrade(u, [], { liveTick: { bid: 3766.2, ask: 3766.4, at_ms: at(1) + 60_000 } });
  assert.equal(u.status, "BE_PROTECTED");
  assert.equal(u.current_stop, 3765);
});

test("AL3-5: D1 ledger stamps new trades with the micro-lot model and throttles risk_pct in drawdown", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  const DB = { prepare: (sql) => stmt(sql) };
  const env = { DB, ALGO_LABS_MODE: "paper" };
  const now = Date.parse("2026-12-08T13:05:00Z");
  // seed: +1R then 5 x -1R closed trades -> 5R below the peak
  await algoLabsPaperStep(env, { now, evalBundle: { closed5m: [{ close_ms: now - 600_000, high: 1, low: 1, close: 1 }], evalRes: { action: "WAIT" } } });
  for (const [i, r] of [1, -1, -1, -1, -1, -1].entries()) {
    raw.prepare(
      `INSERT INTO algo_labs_paper_trades (trade_key, opened_at, bar_close_ms, side, order_type, pattern_cell, entry_price, stop_price,
        current_stop, tp1_price, tp2_price, status, realised_r, closed_at) VALUES (?, ?, ?, 'BUY', 'MARKET', 'x', 1, 0, 0, 2, 3, 'CLOSED', ?, ?)`,
    ).run(`seed:${i}`, new Date(now - 86_400_000).toISOString(), now - 86_400_000 + i, r, new Date(now - 86_400_000).toISOString());
  }
  const evalBundle = {
    atr5m: 4,
    trend5m: null,
    closed5m: [{ close_ms: now, high: 3762, low: 3758, close: 3760 }],
    evalRes: {
      action: "BUY",
      ea_guard: { spread_to_sl_ratio: 0.04 }, // F7: a measured spread (a fresh live tick)
      candidate_pattern: "support_confluence",
      risk_multiplier: 1,
      mtf: {},
      plan: { order_type: "MARKET", entry: 3760, stop: 3755, tp1: 3766, tp2: 3775, risk_pct: 0.5, max_hold_bars_5m: 36 },
    },
  };
  const step = await algoLabsPaperStep(env, { now, evalBundle });
  assert.ok(step.opened);
  const row = raw.prepare("SELECT * FROM algo_labs_paper_trades WHERE trade_key = ?").get(step.opened);
  assert.equal(row.risk_pct, 0.25);
  assert.equal(JSON.parse(row.meta_json).mgmt.model, ALGO_MICRO_LOT_MODEL);

  // next bar hits TP1 without momentum -> the D1 step closes it at TP1 and persists meta/tp2
  const step2 = await algoLabsPaperStep(env, {
    now: now + 300_000,
    evalBundle: { ...evalBundle, closed5m: [...evalBundle.closed5m, { close_ms: now + 300_000, high: 3767, low: 3759, close: 3765 }], evalRes: { action: "WAIT" } },
  });
  assert.equal(step2.updated, 1);
  const closed = raw.prepare("SELECT * FROM algo_labs_paper_trades WHERE trade_key = ?").get(step.opened);
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.exit_reason, "TP1_FULL");
  assert.equal(JSON.parse(closed.meta_json).mgmt.last_bar_ms, now + 300_000);
});
