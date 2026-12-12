// RFC2c (src/execution-gating.mjs): SL_LIQUIDITY_BUFFER_MODE, LIMIT_FIRST_DISCIPLINE_MODE and SCALP_HORIZON_WEIGHTS_MODE,
// each off | record | on, "record" by default. "record" stores decision.execution_gating only: the stance, the trade, the EA
// signal and Omega's plan are byte-equal to "off" on the frozen production capture of 2026-11-20 (EG-6).
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as sw from "../src/strategy-witness.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as eg from "../src/execution-gating.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const KEYS = ["SL_LIQUIDITY_BUFFER_MODE", "LIMIT_FIRST_DISCIPLINE_MODE", "SCALP_HORIZON_WEIGHTS_MODE"];
// EG-6 toggles the follow-up's ORB_REGIME_ROUTER_MODE (src/orb-regime-router.mjs) with them.
const ALL_KEYS = [...KEYS, "ORB_REGIME_ROUTER_MODE"];
const all = (v) => Object.fromEntries(KEYS.map((k) => [k, v]));
const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;

test("EG-1 the switches: off | record | on, record by default; FS1 rows, not era switches; no engine module", () => {
  for (const [k, fn] of [["SL_LIQUIDITY_BUFFER_MODE", eg.slLiquidityBufferMode], ["LIMIT_FIRST_DISCIPLINE_MODE", eg.limitFirstDisciplineMode], ["SCALP_HORIZON_WEIGHTS_MODE", eg.scalpHorizonWeightsMode]]) {
    assert.deepEqual([fn({}), fn({ [k]: "off" }), fn({ [k]: " ON " }), fn({ [k]: "bogus" }), fn({ [k]: "record" })], ["record", "off", "on", "record", "record"], k);
    const e = switchByKey(k);
    assert.deepEqual([e.default_value, e.config_value, [...e.values], e.worker, e.write, e.era_switch, e.read_only], ["record", null, ["on", "record", "off"], "ai", "feature-switch", false, false], k);
    assert.equal(readSwitch(e, undefined), "record");
    assert.equal(ERA_SWITCHES.includes(k), false);
  }
  assert.equal(switchByKey("SCALP_HORIZON_WEIGHTS_MODE").group, "agents");
  // No ENGINE_CODE module reads them: the decision side only.
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /execution-gating|decision-engine|strategy-engine/.test(m)), false);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd", "RRR-2 (min_entry_rrr_by_mode) moved the code hash, not RFC2c's switches; LS1 (LIMIT_SIGNAL_MODE), TC1 (TREND_CONTINUATION_MODE), CGE2 (RANGE_CELL_GATE trend) and TP_PARTIAL_1R (from e240305d) moved it since");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8", "the behaviour hash holds");
});

test("EG-2 the pools from the real capture: the named readers (1H EQH/EQL, PDH/PDL, 1H VAH/VAL), open on their side", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const s = se.buildStrategy(slim);
  const pools = eg.liquidityPools({ inputs: slim, price: s.price, atrH1: s.atr_h1 });
  assert.deepEqual(pools.above.map((p) => p.source), ["1H EQH", "PDH", "1H VAH"]);
  assert.deepEqual(pools.below.map((p) => p.source), ["PDL"]);
  assert.ok(pools.above.every((p) => p.low > s.price) && pools.below.every((p) => p.high < s.price));
  // The readers are the Key Level Agent's own: the previous day's bar and the 1H value area.
  assert.equal(pools.above.find((p) => p.source === "PDH").high, slim.d1Bars.at(-1).high);
  assert.equal(pools.above.find((p) => p.source === "1H VAH").high, slim.h1Snapshot.huds.fabio_amt.fields.vah);
  assert.equal(eg.liquidityPools({ inputs: slim, price: null, atrH1: 1 }), null);
});

test("EG-3 the stop beyond the pool: inside 0.5 ATR moves past the pool + 0.1 ATR, chained, RRR recomputed; beyond or far: untouched", () => {
  const atrH1 = 4;
  const pools = { above: [{ source: "1H VAH", low: 110, high: 110 }, { source: "1H EQH", low: 111, high: 111.3 }], below: [{ source: "PDL", low: 90, high: 90 }] };
  // A short's stop 1 under the VAH (0.25 ATR): past the VAH, then the EQH 0.6 above it: 111.3 + 0.4.
  assert.deepEqual(eg.slBufferMove({ dir: -1, entry: 100, stop: 109, pools, atrH1 }), { moved: true, stop: 111.7, pools: ["1H VAH", "1H EQH"], move_atr: 0.68, risk_from: 9, risk_to: 111.7 - 100 });
  assert.deepEqual(eg.slBufferMove({ dir: -1, entry: 100, stop: 105, pools, atrH1 }), { moved: false }, "2.5 ATR under: not inside");
  assert.deepEqual(eg.slBufferMove({ dir: -1, entry: 100, stop: 112, pools, atrH1 }), { moved: false }, "already beyond");
  const long = eg.slBufferMove({ dir: 1, entry: 100, stop: 91, pools, atrH1 });
  assert.deepEqual([long.moved, Math.round(long.stop * 100) / 100, long.pools], [true, 89.6, ["PDL"]]);
  const plan = { entry: 100, stop: 109, tp1: 85, tp2: 80, rrr: { tp1: 1.67, tp2: 2.22 }, stop_note: "beyond a zone", at_level: true };
  const b = eg.slLiquidityBuffered(plan, -1, { pools, atrH1 });
  assert.deepEqual([b.stop, b.rrr, b.risk, b.entry, b.tp1, b.sl_liquidity_buffer.pools], [111.7, { tp1: 1.28, tp2: 1.71 }, 11.7, 100, 85, ["1H VAH", "1H EQH"]]);
  assert.equal(eg.slLiquidityBuffered(plan, -1, { pools: { above: [], below: [] }, atrH1 }), plan, "nothing traps it: the plan itself");
  // The record is price-free and says whether the reward guardrail would still pass.
  const rec = eg.slBufferRecord({ side: "SELL", entry: 100, stop: 109, tp: 85, rrr: 1.67 }, { pools, atrH1, mode: "record", minRrr: 1.5 });
  assert.deepEqual(rec, { mode: "record", applies: true, pools: ["1H VAH", "1H EQH"], move_atr: 0.68, move_r: 0.3, rrr_from: 1.67, rrr_to: 1.28, min_rrr: 1.5, reward_passes_after: false });
  assert.doesNotMatch(JSON.stringify(rec), PRICE_LIKE);
});

test("EG-4 on: planForDirection and the guardrails read the moved stop; a plan that no longer pays is held by the existing reward guardrail", () => {
  const zones = [{ low: 99, high: 101, price: 100, candidate: true, label: "r0" }, { low: 108, high: 108.5, price: 108.2, candidate: true, label: "r1" }, { low: 84, high: 85, price: 84.5, candidate: true, label: "s1" }, { low: 70, high: 71, price: 70.5, candidate: true, label: "s2" }];
  const strategy = { price: 100, atr_h1: 4, trend: -0.5, direction: "SHORT", plan: { at_level: true }, setup: { type: "none" }, key_levels: { zones } };
  const inputs = { h1Snapshot: { huds: { fabio_amt: { fields: { vah: 109.6, val: 60 } } } }, d1Bars: [], h1Bars: [] };
  const base = se.planForDirection(strategy, -1, {});
  const on = se.planForDirection(strategy, -1, { slBuffer: eg.slBufferArgs({ SL_LIQUIDITY_BUFFER_MODE: "on" }, { strategy, inputs }) });
  assert.equal(eg.slBufferArgs({}, { strategy, inputs }), null, "record: no buffer in the plan");
  assert.ok(on.stop > base.stop && on.stop > 109.6, "past the 1H VAH");
  assert.ok(on.rrr.tp2 < base.rrr.tp2);
  // The guardrail's reward check reads the buffered plan.
  const QUORUM = { long_share: 0.1, short_share: 0.8, neutral_share: 0.1, score: -0.6, bias: "BEARISH" };
  const reward = (env) => de.guardrailsFor(-1, { cards: [], quorum: QUORUM, strategy, inputs, now: Date.parse("2026-11-24T10:00:00Z"), env: { TRADING_MODE: "intraday", SQUEEZE_GUARD: "off", ...env } }).checks.find((c) => c.id === "reward");
  assert.deepEqual([reward({ SL_LIQUIDITY_BUFFER_MODE: "off" }), reward({ SL_LIQUIDITY_BUFFER_MODE: "record" })], [reward({ SL_LIQUIDITY_BUFFER_MODE: "off" }), reward({ SL_LIQUIDITY_BUFFER_MODE: "off" })], "record: the check as off");
  assert.notDeepEqual(reward({ SL_LIQUIDITY_BUFFER_MODE: "on" }).detail, reward({ SL_LIQUIDITY_BUFFER_MODE: "off" }).detail);
});

test("EG-5 limit-first discipline: a council market entry mid-range with the edge zone away and untested fires; the exceptions; only with limit_first on and edge", () => {
  const zones = [{ low: 103, high: 105, price: 104, candidate: true }, { low: 90, high: 92, price: 91, candidate: true }];
  const strategy = { price: 100, atr_h1: 4, trend: -0.1, key_levels: { zones } };
  const bars = (highs) => highs.map((h, i) => ({ high: h, low: h - 1, close: h - 0.5, i }));
  const quiet = bars([100.5, 100.8, 101, 100.6]);
  const rec = (over = {}) => ({ source: "council", trade: { side: "SELL", action: "ENTER_MARKET", entry: 100, stop: 106, tp: 92 }, ...over });
  const d = eg.limitFirstDiscipline(rec(), { mode: "record", strategy, m15Bars: quiet });
  assert.deepEqual(d, { mode: "record", fires: true, edge_away_atr: 0.75, tested: false, breakout: null, would: "ENTER_LIMIT", reason: "a market entry mid-range: the edge zone is away and untested" });
  // Tested in the last hour: no.
  assert.equal(eg.limitFirstDiscipline(rec(), { mode: "record", strategy, m15Bars: bars([100.5, 103.2, 101, 100.6]) }).fires, false);
  // At the zone (within 0.25 ATR): no.
  assert.equal(eg.limitFirstDiscipline(rec(), { mode: "record", strategy: { ...strategy, price: 102.5 }, m15Bars: quiet }).fires, false);
  // Breakouts: FP1's fresh pattern, RM1b's waiver, the last close through a key zone with the trend.
  assert.equal(eg.limitFirstDiscipline(rec({ trade: { ...rec().trade, fresh_pattern: { id: "x" } } }), { mode: "record", strategy, m15Bars: quiet }).breakout, "fresh_pattern");
  assert.equal(eg.limitFirstDiscipline(rec({ room_waived: { trend: -1 } }), { mode: "record", strategy, m15Bars: quiet }).breakout, "room_waived");
  const broke = [...quiet.slice(0, 3), { high: 93, low: 91, close: 92.5 }, { high: 92.5, low: 89, close: 89.5 }];
  const z = eg.limitFirstDiscipline(rec(), { mode: "record", strategy: { ...strategy, trend: -0.5, price: 89.5, key_levels: { zones: [...zones, { low: 95, high: 96, candidate: true }] } }, m15Bars: broke });
  assert.deepEqual([z.breakout, z.fires], ["zone_break", false]);
  assert.equal(eg.breakoutOf({ strategy: { ...strategy, trend: 0.5, key_levels: { zones } }, m15Bars: broke, dir: -1 }), null, "against the trend: no exception");
  // Not applicable: a limit, the fallback, limit_first off, ENTRY_ZONE_MODE not edge.
  assert.equal(eg.limitFirstDiscipline(rec({ trade: { ...rec().trade, action: "ENTER_LIMIT" } }), { mode: "record", strategy, m15Bars: quiet }), null);
  assert.equal(eg.limitFirstDiscipline(rec({ source: "fallback" }), { mode: "record", strategy, m15Bars: quiet }), null);
  assert.equal(eg.limitFirstDiscipline(rec(), { mode: "record", strategy, m15Bars: quiet, limitFirst: false }), null);
  assert.equal(eg.limitFirstDiscipline(rec(), { mode: "record", strategy, m15Bars: quiet, entryZone: "on" }), null);
  // The stamp: record keeps the trade, on makes it a limit with the same prices.
  const env = (v) => ({ ...all("off"), LIMIT_FIRST_DISCIPLINE_MODE: v });
  const r = rec();
  assert.equal(eg.executionGatingStamp(r, { env: env("record"), strategy, inputs: { m15Bars: quiet } }).trade, r.trade);
  const on = eg.executionGatingStamp(r, { env: env("on"), strategy, inputs: { m15Bars: quiet } }).trade;
  assert.deepEqual(on, { ...r.trade, action: "ENTER_LIMIT", trigger_required: false, limit_first_discipline: true });
  assert.equal(eg.executionGatingStamp(r, { env: all("off"), strategy, inputs: { m15Bars: quiet } }).stamp, null, "off: nothing");
});

test("EG-6 the real capture through runDecisionEngine: record is off byte for byte (stance, trade, stored record but its own field, EA signal, Omega's intents)", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  // The capture's bar closed on a Friday night (market closed): the decision is taken one day earlier, market open.
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async (mode, ans, sw) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", ...Object.fromEntries(ALL_KEYS.map((k) => [k, sw])) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const warn = console.warn; console.warn = () => {};
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded() }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents };
  };
  const seen = [];
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      const off = await run(mode, ans, "off"), rec = await run(mode, ans, "record");
      const tag = `${mode} ${ans.stance} ${ans.entry_type}`;
      assert.equal("execution_gating" in off.stored, false, `${tag}: off adds nothing`);
      const { execution_gating: g, ...rest } = rec.stored;
      assert.deepEqual(rest, off.stored, `${tag}: the stored record but its own field`);
      assert.deepEqual([rec.stored.stance, rec.stored.trade], [off.stored.stance, off.stored.trade], tag);
      assert.deepEqual(rec.signal, off.signal, `${tag}: the EA signal`);
      assert.deepEqual(rec.intents, off.intents, `${tag}: Omega's intents`);
      if (g) assert.doesNotMatch(JSON.stringify(g), PRICE_LIKE, `${tag}: price-free`);
      seen.push([tag, off.stored.stance, off.stored.trade?.action ?? null, Object.keys(g ?? {}).sort()]);
    }
  }
  // The capture gives trades: the record fires where it applies (scalp: the weights; a council market SELL: both rules).
  assert.deepEqual(seen.find(([t]) => t === "intraday SELL market"), ["intraday SELL market", "SELL", "ENTER_MARKET", ["limit_first_discipline", "orb_regime", "sl_buffer"]]);
  assert.ok(seen.filter(([t]) => t.startsWith("scalp")).every(([, , , k]) => k.includes("scalp_weights")));
});

test("EG-7 scalp weights: record keeps the cards and stores the counterfactual; on caps D1 at M15 in scalp only", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY;
  const row = (key, lean) => ({ key, label: key, role: key, available: true, lean, action: "WAIT", confidence: 0.6, summary: "", at: new Date(now).toISOString(), stale: false });
  const loaded = { inputs: slim, strategy, global: { timeframes: [row("D1", 0.6), row("H4", -0.2), row("H1", -0.3), row("M15", -0.4), row("NEWS", 0.1), row("MACRO", 0)] }, correlations: null, regime: "normal-trending" };
  const a = (mode, sw) => de.assess(loaded, { now, env: { TRADING_MODE: mode, GLOBAL_DECISION_WEIGHTED: "true", ...all("off"), SCALP_HORIZON_WEIGHTS_MODE: sw } });
  const off = a("scalp", "off"), rec = a("scalp", "record"), on = a("scalp", "on");
  const w = (x, k) => x.cards.find((c) => c.key === k).weight;
  assert.deepEqual(rec.cards, off.cards);
  assert.deepEqual(rec.quorum, off.quorum);
  assert.equal("scalp_weights" in off, false);
  // SW2: the B-11 set read the SW2 way (CALENDAR's rest spread in proportion): D1 0.1345, M15 0.1009.
  assert.deepEqual([rec.scalp_weights.adjusted, rec.scalp_weights.d1_weight_from, rec.scalp_weights.d1_weight_to, rec.scalp_weights.m15_weight], [true, 0.135, 0.101, 0.101]);
  assert.equal(w(on, "D1"), w(on, "M15"));
  assert.ok(w(off, "D1") > w(off, "M15"));
  // SW1 (2026-12-06): the live cards carry the redistribution (the STRATEGY card out, its weight to the TF rooms), applied
  // after the cap; the cards before it are rebuilt from B-11's weights.
  const raw = (cards) => cards.map((c) => (c.key === "STRATEGY" ? (({ counts, quorum, ...r }) => r)(c) : sw.TF_WITNESS_KEYS.includes(c.key) ? { ...c, weight: de.EXTENDED_WITNESS_WEIGHTS[c.key] } : c));
  assert.deepEqual(on.quorum, de.quorumOf(sw.withoutStrategyWitness(eg.scalpHorizonCards(raw(off.cards))), { now }));
  assert.deepEqual(rec.scalp_weights.quorum_to, { long_share: on.quorum.long_share, short_share: on.quorum.short_share, score: on.quorum.score });
  // Not scalp: nothing, even on.
  assert.deepEqual(a("intraday", "on").cards, a("intraday", "off").cards);
  assert.equal("scalp_weights" in a("intraday", "record"), false);
});
