// F7 (#932): Algo Labs safety. Paper only, no order path. Pins:
//   1. the Lens B health gate and the spread guard read the fields their producers really write, and block;
//   2. a "demo"/"live" ALGO_LABS_MODE is refused at read time (runs as paper, with a warning) and every message says PAPER;
//   3. Omega's kill, pause and event blackout stop new paper trades (the kill also withdraws pending paper limits);
//   4. the self-defence stays telemetry and says so;
//   5. the #931 review: bridge ticks do not price paper fills, and a tick that gaps through a stop fills at the tick.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { buildMarketStructureFrame } from "../src/algo-structure-frame.mjs";
import { algoLabsMode, algoLabsModeState, evaluateAlgoLabs5m } from "../src/algo-labs-engine.mjs";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";
import { lensBHealthOf, liveSpreadOf, extractAlgoTick, ALGO_TICK_FRESH_MS } from "../src/algo-labs-view.mjs";
import {
  algoLabsPaperStep,
  stepActivePaperOnTick,
  stepMicroLotPaperTrade,
  algoPaperEntryBlock,
  paperPriceTick,
  formatAlgoPaperTelegram,
  summarizePaperTrades,
  resetAlgoPaperSchemaForTests,
  ALGO_MICRO_LOT_MODEL,
} from "../src/algo-labs-paper.mjs";
import { liquidityFacts, buildBaseline, LIQUIDITY_STATE_FRESH_MS } from "../src/liquidity-lens.mjs";
import { readOmegaGates, killPauseOf, EA_CONTROL_KEY } from "../src/ea-signal.mjs";
import { nyToUtc } from "../src/positioning-lens.mjs";

const M1 = 60_000;
const DAY = 86_400_000;
const OPEN_GATES = Object.freeze({ kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null });

// ---------------------------------------------------------------- lens B's real producer output (as PL9 builds it)

const T0 = Date.parse("2026-11-18T14:00:00Z"); // Wednesday 09:00 New York
const nyWeeksAgo = (weeks, hour) => { const d = new Date(T0 - weeks * 7 * DAY); return nyToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, 0); };
const barsOf = (from, n, { p = () => 4100, v = () => 100, s = () => 20, range = 0.4 } = {}) => Array.from({ length: n }, (_, i) => { const c = p(i); return { t: from + i * M1, o: c, h: c + range / 2, l: c - range / 2, c, v: v(i), s: s(i) }; });
const KNOBS = { spike_pctl: 0.95, thin_pctl: 0.2, spread_widen: 2, sweep_lookback_min: 180, pool_tol_atr: 0.05, hvn_pctl: 0.85, profile_window_min: 240 };

/** The KV liquidity:state:v1 value src/lens-steps.mjs stores, around liquidityFacts' own output. */
function producerState({ liveSpread = 60, lastSpread = 60, sweep = true, at = T0 + 300 * M1 } = {}) {
  const hist = [0, 1, 2, 3].flatMap((w) => barsOf(nyWeeksAgo(w + 1, 9), 300, { v: (i) => 80 + (i % 40) }));
  const eligible = Object.fromEntries([9, 10, 11, 12, 13].map((h) => [3 * 24 + h, 60]));
  const baseline = buildBaseline(hist, { identity: "x", now: at, eligible });
  const p = (i) => 4100 + 2 * Math.sin(i / 6);
  const bars = barsOf(T0, 300, { p, v: (i) => (sweep && i === 298 ? 500 : 90), s: (i) => (i >= 295 ? lastSpread : 20) });
  if (sweep) {
    const top = Math.max(...bars.slice(0, 290).map((b) => b.h));
    bars[298] = { ...bars[298], h: top + 1, c: top - 1.5, o: top - 1, l: top - 1.6 };
  }
  const { facts, levels } = liquidityFacts({ bars, baseline, knobs: KNOBS, now: at, liveSpread });
  return { at_ms: at, identity: "x", mode: "intraday", facts, levels, levels_feed: [], feed_basis: null, feed_basis_known: false, medians: {}, median_any: null, baseline: facts.baseline, baseline_weeks: facts.baseline_weeks };
}

/** A 5m frame with one actionable demand OB, so only the gates decide (as AL0-6). */
function actionableFrame() {
  const frame5m = buildMarketStructureFrame(generateSynthetic5mBars(220, 42), { timeframe: "5m", detectPatterns: false });
  assert.equal(frame5m.available, true);
  return {
    ...frame5m,
    ob_volume_zones: [
      { kind: "order_block", state: "active", side: "demand", tier: "swing", low: frame5m.price - 3, high: frame5m.price + 0.5, mid: frame5m.price - 1.2, mitigation_pct: 0.1, formation_buy_pct: 0.72, retest_buy_pct: 0.68, retest_touches: 1, retest_bars_ago: 0, rel_vol_ratio: 1.3, volume_pattern: "support_confluence", pattern_dir: 1, veto_dir: 0, sd_confirmed: true },
    ],
  };
}

test("F7-1: lens B health reads the producer's facts (spread_spike, thin, rollover, sweep) and the gate blocks on them", () => {
  const state = producerState();
  assert.equal(state.facts.available, true);
  assert.equal(state.facts.spread_spike, true, "the producer's widened spread (3x the hour's median)");
  // The pre-F7 read: top-level keys the stored state never has, so it never blocked.
  for (const k of ["spread_spike", "thin_market", "rollover", "sweep", "conditions", "spread", "quote"]) assert.equal(state[k], undefined, k);

  const now = state.at_ms + 2 * M1;
  const lens = lensBHealthOf(state, { now });
  assert.equal(lens.measured, true);
  assert.equal(lens.spread_spike, true);
  assert.equal(lens.reason, "lens_b_spread_spike");
  assert.equal(lens.reclaimed_sweep, true, "the producer's reclaimed buy-side sweep, minutes old");
  assert.equal(lens.sweep_dir, -1);

  const frame5m = actionableFrame();
  const blocked = evaluateAlgoLabs5m({ frame5m, validators_ctx: { lensB: lens } });
  assert.equal(blocked.action, "WAIT");
  assert.equal(blocked.reason, "liquidity:lens_b_health_block");

  // A normal spread: the same producer, no block.
  const calm = lensBHealthOf(producerState({ liveSpread: 20, lastSpread: 20 }), { now });
  assert.equal(calm.spread_spike, false);
  assert.equal(calm.reason, "lens_b_healthy");
  const passes = evaluateAlgoLabs5m({ frame5m, validators_ctx: { lensB: calm } });
  assert.notEqual(passes.reason, "liquidity:lens_b_health_block");

  // Thin and rollover from the producer's own flags (thin and excluded "rollover_quarantine").
  const thin = lensBHealthOf({ ...state, facts: { ...state.facts, spread_spike: false, thin: true } }, { now });
  assert.equal(thin.thin_market, true);
  assert.equal(evaluateAlgoLabs5m({ frame5m, validators_ctx: { lensB: thin } }).reason, "liquidity:lens_b_health_block");
  const roll = lensBHealthOf({ ...state, facts: { ...state.facts, spread_spike: false, excluded: "rollover_quarantine" } }, { now });
  assert.equal(roll.rollover, true);
  assert.equal(evaluateAlgoLabs5m({ frame5m, validators_ctx: { lensB: roll } }).reason, "liquidity:lens_b_health_block");

  // Stale, missing or unavailable: unmeasured, no block, and the validator says so.
  const stale = lensBHealthOf(state, { now: state.at_ms + LIQUIDITY_STATE_FRESH_MS + 1 });
  assert.deepEqual([stale.measured, stale.spread_spike, stale.reason], [false, false, "lens_b_stale"]);
  assert.equal(lensBHealthOf(null).reason, "lens_b_no_state");
  assert.equal(lensBHealthOf({ at_ms: now, facts: { available: false } }, { now }).reason, "lens_b_unavailable");
  const unmeasured = evaluateAlgoLabs5m({ frame5m, validators_ctx: { lensB: stale } });
  assert.notEqual(unmeasured.reason, "liquidity:lens_b_health_block");
  assert.equal(unmeasured.validators.liquidity.reason, "lens_b_unmeasured");
  // A sweep older than 15 minutes no longer boosts.
  assert.equal(lensBHealthOf(state, { now: state.at_ms + 16 * M1 }).reclaimed_sweep, false);
});

test("F7-2: the spread guard reads the live tick's ask − bid, blocks a wide spread, and an unmeasured spread opens nothing", () => {
  const now = Date.parse("2026-12-08T13:05:00Z");
  const frame5m = actionableFrame();
  const clean = evaluateAlgoLabs5m({ frame5m, nowMs: now });
  assert.ok(clean.action === "BUY" || clean.action === "SELL", `actionable without a spread: ${clean.reason}`);
  const stop = Math.abs(clean.plan.entry - clean.plan.stop);
  // The feed sync's state, through the same extractor the worker uses.
  const wide = extractAlgoTick({ symbol: { bid: 1000, ask: 1000 + stop * 0.3 } }, { source: "feed", now });
  const spread = liveSpreadOf(wide, { now });
  assert.ok(spread > 0);
  const blocked = evaluateAlgoLabs5m({ frame5m, nowMs: now, spread });
  assert.equal(blocked.action, "WAIT");
  assert.ok(blocked.ea_guard.blocks.includes("spread_to_sl_excessive"), JSON.stringify(blocked.ea_guard.blocks));
  const narrow = liveSpreadOf(extractAlgoTick({ symbol: { bid: 1000, ask: 1000 + stop * 0.02 } }, { source: "bridge", now }), { now });
  const ok = evaluateAlgoLabs5m({ frame5m, nowMs: now, spread: narrow });
  assert.equal(ok.action, clean.action);
  assert.ok(Number.isFinite(ok.ea_guard.spread_to_sl_ratio));
  assert.equal(algoPaperEntryBlock({ omegaGates: OPEN_GATES, evalRes: ok }), null);
  // No fresh tick: the ratio is unmeasured and the paper step may not open on it.
  assert.equal(liveSpreadOf(wide, { now: now + ALGO_TICK_FRESH_MS + 1 }), null, "a stale tick");
  assert.equal(liveSpreadOf(null, { now }), null);
  assert.equal(clean.ea_guard.spread_to_sl_ratio, null);
  assert.equal(algoPaperEntryBlock({ omegaGates: OPEN_GATES, evalRes: clean }).reason, "spread_unmeasured");
});

test("F7-3: demo and live are refused at read time (paper, with a warning) and every Algo Labs message says PAPER", () => {
  for (const v of ["live", "LIVE", " demo "]) {
    const st = algoLabsModeState({ ALGO_LABS_MODE: v });
    assert.equal(st.mode, "paper", v);
    assert.equal(st.refused, true);
    assert.match(st.warning, /refused: Algo Labs is paper only/);
    assert.equal(algoLabsMode({ ALGO_LABS_MODE: v }), "paper");
  }
  assert.deepEqual(algoLabsModeState({ ALGO_LABS_MODE: "paper" }), { mode: "paper", requested: "paper", refused: false, warning: null });
  assert.equal(algoLabsModeState({}).mode, "off");
  assert.equal(algoLabsModeState({ ALGO_LABS_MODE: "armed" }).mode, "off");
  const evalLive = evaluateAlgoLabs5m({ frame5m: actionableFrame() }, { ALGO_LABS_MODE: "live" });
  assert.equal(evalLive.mode, "paper");

  const trade = { side: "BUY", order_type: "LIMIT", pattern_cell: "support_confluence", entry_price: 10, stop_price: 9, current_stop: 9, tp1_price: 12, tp2_price: 14, realised_r: 1, exit_reason: "TP1_FULL", partial_taken: 1 };
  for (const kind of ["OPENED", "FILLED", "PROTECTED", "CLOSED", "CANCELLED"]) {
    for (const mode of ["live", "demo", "paper", undefined]) {
      const text = formatAlgoPaperTelegram(kind, trade, { mode });
      assert.match(text, /\[Algo Labs 5m · PAPER\]/, `${kind}/${mode}`);
      assert.doesNotMatch(text, /LIVE|DEMO/, `${kind}/${mode}`);
    }
  }
});

// ---------------------------------------------------------------- the paper ledger (node:sqlite, as the AL2 tests)

function memDb() {
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  return { raw, DB: { prepare: (sql) => stmt(sql) } };
}
const memKv = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };

function buyBundle(now, { orderType = "MARKET" } = {}) {
  return {
    atr5m: 4,
    closed5m: [{ close_ms: now, high: 3762, low: 3758, close: 3760 }],
    evalRes: {
      action: "BUY",
      candidate_pattern: "support_confluence",
      risk_multiplier: 1,
      mtf: {},
      ea_guard: { spread_to_sl_ratio: 0.04 },
      plan: { order_type: orderType, ttl_bars_5m: 4, entry: 3760, stop: 3755, tp1: 3768, tp2: 3775, risk_pct: 0.5, max_hold_bars_5m: 36, session: "London" },
    },
  };
}

test("F7-4: Omega's kill, pause and blackout are read as eaSignal reads them, and no paper trade opens under any", async () => {
  // The readers: the EA control in KV and the env kill switch, by the same rules as eaSignal.
  assert.deepEqual(await readOmegaGates({ SIGNAL_CACHE: memKv() }, { blackout: false }), { kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null });
  assert.equal((await readOmegaGates({ SIGNAL_CACHE: memKv({ [EA_CONTROL_KEY]: JSON.stringify({ mode: "killed" }) }) }, { blackout: false })).kill_source, "omega");
  assert.equal((await readOmegaGates({ SIGNAL_CACHE: memKv({ [EA_CONTROL_KEY]: JSON.stringify({ mode: "paused" }) }) }, { blackout: false })).paused, true);
  assert.deepEqual(killPauseOf({ EA_SIGNALS_ENABLED: "false" }, { mode: "active" }), { kill: true, kill_source: "env", paused: false });

  const now = Date.parse("2026-12-08T13:05:00Z");
  const cases = [
    [{ ...OPEN_GATES, kill: true, kill_source: "omega" }, "omega_killed"],
    [{ ...OPEN_GATES, kill: true, kill_source: "env" }, "omega_killed"],
    [{ ...OPEN_GATES, paused: true }, "omega_paused"],
    [{ ...OPEN_GATES, blackout: true, blackout_reason: "Non-Farm Employment Change" }, "omega_blackout"],
    [null, "omega_gates_unread"],
  ];
  for (const [omegaGates, reason] of cases) {
    const { raw, DB } = memDb();
    const sent = [];
    const step = await algoLabsPaperStep({ DB, ALGO_LABS_MODE: "paper" }, { now, evalBundle: buyBundle(now), omegaGates, send: async (t) => { sent.push(t); } });
    assert.equal(step.opened, null, reason);
    assert.equal(step.status, "blocked", reason);
    assert.equal(step.entry_block.reason, reason);
    assert.ok(step.entry_block.detail.length > 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM algo_labs_paper_trades").get().n, 0, reason);
    assert.equal(sent.length, 0);
  }
  // Open gates: it opens.
  const { DB } = memDb();
  const open = await algoLabsPaperStep({ DB, ALGO_LABS_MODE: "paper" }, { now, evalBundle: buyBundle(now), omegaGates: OPEN_GATES });
  assert.ok(open.opened);
  assert.equal(open.entry_block, null);
});

test("F7-5: the kill switch withdraws a pending paper limit (bar and tick paths); a pause leaves it resting", async () => {
  const now = Date.parse("2026-12-08T13:05:00Z");
  for (const path of ["bar", "tick"]) {
    const { raw, DB } = memDb();
    const env = { DB, ALGO_LABS_MODE: "paper" };
    const opened = await algoLabsPaperStep(env, { now, evalBundle: buyBundle(now, { orderType: "LIMIT" }), omegaGates: OPEN_GATES });
    assert.ok(opened.opened);
    const paused = await algoLabsPaperStep(env, { now: now + 1000, evalBundle: { ...buyBundle(now), evalRes: { action: "WAIT" } }, omegaGates: { ...OPEN_GATES, paused: true } });
    assert.equal(paused.cancelled, 0);
    assert.equal(raw.prepare("SELECT status FROM algo_labs_paper_trades").get().status, "PENDING_LIMIT");
    const sent = [];
    const killed = { ...OPEN_GATES, kill: true, kill_source: "omega" };
    const send = async (t) => { sent.push(t); };
    if (path === "bar") {
      const r = await algoLabsPaperStep(env, { now: now + 2000, evalBundle: { ...buyBundle(now), evalRes: { action: "WAIT" } }, omegaGates: killed, send });
      assert.equal(r.cancelled, 1);
    } else {
      // a tick at the limit price would fill it; under the kill it is withdrawn first
      const r = await stepActivePaperOnTick(env, { now: now + 2000, liveTick: { bid: 3759.8, ask: 3760, at_ms: now + 2000, source: "feed" }, omegaGates: killed, send });
      assert.equal(r.status, "written");
    }
    const row = raw.prepare("SELECT status, exit_reason, realised_r, filled_at FROM algo_labs_paper_trades").get();
    assert.deepEqual({ ...row }, { status: "EXPIRED", exit_reason: "OMEGA_KILLED", realised_r: 0, filled_at: null }, path);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /\[Algo Labs 5m · PAPER\] CANCELLED ▲ BUY LIMIT/);
  }
});

test("F7-6: the self-defence is telemetry only and says so", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ trade_key: `t${i}`, status: "CLOSED", side: "BUY", pattern_cell: "support_confluence", session: "London", realised_r: -1, bar_close_ms: i, closed_at: new Date(Date.parse("2026-12-01T00:00:00Z") + i * M1).toISOString(), entry_price: 1, stop_price: 0, tp1_price: 2, tp2_price: 3 }));
  const sd = summarizePaperTrades(rows, { now: Date.parse("2026-12-08T00:00:00Z") }).self_defense;
  assert.equal(sd.status, "demote_triggered");
  assert.equal(sd.enforced, false);
});

test("F7-7 (#931 review): a bridge tick does not price paper fills, and a tick that gaps through the stop fills at the tick", () => {
  const feed = { bid: 1, ask: 1.1, at_ms: 5 };
  assert.equal(paperPriceTick(feed), feed, "no source: the feed");
  assert.equal(paperPriceTick({ ...feed, source: "feed" }).source, "feed");
  assert.equal(paperPriceTick({ ...feed, source: "bridge" }), null);

  const t0 = Date.parse("2026-12-08T10:00:00Z");
  const trade = {
    trade_key: "k", side: "BUY", order_type: "MARKET", status: "OPEN", entry_price: 100, stop_price: 95, current_stop: 95, tp1_price: 110, tp2_price: 120,
    partial_taken: 0, be_moved: 0, atr_5m: 5, bar_close_ms: t0, filled_at: new Date(t0).toISOString(), filled_bar_ms: t0, bars_held: 0, mfe_r: 0, mae_r: 0,
    meta_json: JSON.stringify({ mgmt: { model: ALGO_MICRO_LOT_MODEL, last_bar_ms: t0 } }),
  };
  // A gap: the bid jumps from above the stop to 2R below entry.
  const next = stepMicroLotPaperTrade(trade, [], { liveTick: { bid: 90, ask: 90.2, at_ms: t0 + 30_000 } });
  assert.equal(next.status, "CLOSED");
  assert.equal(next.exit_reason, "SL_HIT");
  assert.ok(next.realised_r < -1.9, `filled at the tick, not the stop: ${next.realised_r}`);
  // A touch exactly at the stop is -1R less the cost, as before.
  const touch = stepMicroLotPaperTrade(trade, [], { liveTick: { bid: 95, ask: 95.2, at_ms: t0 + 30_000 } });
  assert.ok(touch.realised_r > -1.1 && touch.realised_r < -1, String(touch.realised_r));
});
