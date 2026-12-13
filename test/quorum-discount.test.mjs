// QUORUM_DISCOUNT_MODE (src/quorum-discount.mjs; owner 2026-12-12 "diskon bobot pakai switch record", room-level share-weighted,
// stuck sources on STRATEGY): the explicit map, the factors, off and record byte for byte on the frozen capture, the record
// stamp's would-flip, on's scaled weights and rule token, and no hash moves.
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as qd from "../src/quorum-discount.mjs";
import { replayStance } from "../src/mss-witness.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };
const r4 = (x) => Math.round(x * 10_000) / 10_000;

test("QD-1 the switch and the explicit map: code default off; charts to room cards, the three stuck sources to STRATEGY, nothing else", () => {
  assert.deepEqual(qd.QUORUM_DISCOUNT_MODES, ["off", "record", "on"]);
  for (const [raw, want] of [[undefined, "off"], ["", "off"], ["ON", "on"], [" record ", "record"], ["yes", "off"]]) assert.equal(qd.quorumDiscountMode({ QUORUM_DISCOUNT_MODE: raw }), want);
  assert.deepEqual({ ...qd.QD_ROOM_OF_CHART }, { "15": "M15", "60": "H1", "240": "H4", "1D": "D1" });
  assert.deepEqual({ ...qd.QD_STUCK_CARD }, { prophet_r37: "STRATEGY", prophet_r38: "STRATEGY", gmi_v12_70: "STRATEGY" });
  assert.deepEqual([qd.complianceDiscount(15), qd.complianceDiscount(15.1), qd.complianceDiscount(25), qd.complianceDiscount(90), qd.complianceDiscount(null)], [1, 0.849, 0.75, 0.25, 1]);
  assert.equal(qd.stuckSource("prophet_r37.signal"), "prophet_r37");
  // Not an ENGINE_CODE module: the hashes stay.
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /quorum|decision-engine|nexus-analytics|mode-shadow/.test(k)), false);
  assert.equal(ENGINE_CODE_HASH, "c4460dcd850eb47a3aec264e7772d2e5f5b8773e9ed906ff3c66d16169582d92");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});

test("QD-2 the factors: share-weighted per room, only agents above 15 stance-bias conflicts per 100 discount (the other checks never weigh); an open mapped stuck source zeroes STRATEGY; the rest is listed unmapped", () => {
  const compliance = { agents: [
    // 5 conflicts in 20 messages = 25 per 100 -> 0.75; 20 of the room's 100 messages -> 1 - 0.2 x 0.25
    { chart: "15", agent: "chronos_matrix", messages: 20, rate_per_100: 30, by_check: { stance_bias_conflict: { count: 5 }, calibration_talk: { count: 1 } } },
    // 90 per 100 on the other checks, 10 per 100 conflicts: under the rule, no discount (only the conflict rate weighs)
    { chart: "15", agent: "prophet", messages: 30, rate_per_100: 100, by_check: { stance_bias_conflict: { count: 3 }, order_wording: { count: 27 } } },
    { chart: "15", agent: "risk", messages: 50, rate_per_100: 0, by_check: {} },
    // 6 conflicts in 10 = 60 per 100 -> 0.4; 10 of 40 -> 1 - 0.25 x 0.6
    { chart: "60", agent: "aegis_footprint", messages: 10, rate_per_100: 60, by_check: { stance_bias_conflict: { count: 6 } } },
    { chart: "60", agent: "kinetic_engine", messages: 30, rate_per_100: null, by_check: {} },
    { chart: "news", agent: "news", messages: 5, rate_per_100: 80, by_check: { stance_bias_conflict: { count: 4 } } }, // no room card
    { chart: "240", agent: "bench", messages: 0, shadow_messages: 4, rate_per_100: null, by_check: {} }
  ] };
  const stuck = [{ field: "prophet_r37.signal", status: "open" }, { field: "gmi_v12_70.trend", status: "cleared" }, { field: "mystery.x", status: "open" }];
  const f = qd.quorumDiscountFactors({ compliance, stuck });
  assert.deepEqual(Object.keys(f.cards).sort(), ["H1", "M15", "STRATEGY"]);
  assert.equal(f.cards.M15.factor, 0.95);
  assert.deepEqual(f.cards.M15.agents, [{ agent: "chronos_matrix", share: 0.2, conflict_rate_per_100: 25, discount: 0.75 }]);
  assert.deepEqual(f.cards.M15.source, ["stance_bias_conflict"]);
  assert.equal(qd.conflictRate({ messages: 30, by_check: { stance_bias_conflict: { count: 3 }, order_wording: { count: 27 } } }), 10, "the other checks never weigh");
  assert.equal(qd.conflictRate({ messages: 0, by_check: { stance_bias_conflict: { count: 3 } } }), null);
  assert.equal(f.cards.H1.factor, 0.85);
  assert.deepEqual([f.cards.STRATEGY.factor, f.cards.STRATEGY.stuck, f.cards.STRATEGY.source], [0, ["prophet_r37"], ["stuck", "disqualified"]]);
  assert.deepEqual(f.unmapped, [{ kind: "compliance", name: "news", chart: "news", reason: "no room card for this chart" }, { kind: "stuck", name: "mystery", reason: "no card for this stuck source" }]);
  assert.deepEqual(qd.quorumDiscountFactors({}), { cards: {}, unmapped: [] });
  const cards = [{ key: "M15", weight: 0.2 }, { key: "H1", weight: 0.1 }, { key: "MACRO", weight: 0.3 }];
  assert.deepEqual(qd.withQuorumDiscount(cards, f).map((c) => [c.key, c.weight]), [["M15", 0.19], ["H1", 0.085], ["MACRO", 0.3]]);
  assert.equal(qd.withQuorumDiscount(cards, { cards: {} }), cards, "no factor: the same array");
});

test("QD-3 the stamp: weights today and under on, the counts flag, and would_flip from the replayed stances", () => {
  const factors = { cards: { M15: { factor: 0.5, source: ["stance_bias_conflict"], agents: [], stuck: [] }, STRATEGY: { factor: 0, source: ["stuck", "disqualified"], agents: [], stuck: ["prophet_r37"] } }, unmapped: [] };
  const cards = [{ key: "M15", weight: 0.3 }, { key: "STRATEGY", weight: 0.2, quorum: false }];
  const today = { score: -0.3, bias: "BEARISH", long_share: 0.2, short_share: 0.55 }, on = { score: -0.1, bias: "NEUTRAL", long_share: 0.3, short_share: 0.45 };
  const checks = { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "rrr", pass: true }] };
  const th = { quorum_min: 0.5, lean: 0.4 };
  const s = qd.quorumDiscountStamp({ mode: "record", factors, cards, today, on, replay: { today: replayStance(today, checks, th), on: replayStance(on, checks, th) } });
  assert.deepEqual(s.cards.map((c) => [c.key, c.weight_today, c.weight_on, c.counts]), [["M15", 0.3, 0.15, true], ["STRATEGY", 0.2, 0, false]]);
  assert.deepEqual(s.replay, { today: "SELL", on: "WAIT" });
  assert.deepEqual(s.would_flip, { bias: true, quorum_long: false, quorum_short: true, stance: true });
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (the harness of test/al-witness.test.mjs ALW-5).
async function captureRun(analytics) {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, closeMs = Math.floor(now / M15) * M15, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending", analytics });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, snaps = [] }) => {
    de.resetDecisionSchemaCacheForTests();
    const prompts = [];
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async (model, input) => { prompts.push(JSON.stringify([model, input])); return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { QUORUM_DISCOUNT_MODE: sw } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, prompts, sent };
  };
  return { run, answer, closeMs, loaded, now, slim };
}

// A discount on the bearish M15 and H1 rooms, and STRATEGY disqualified (context only since SW1).
const ANALYTICS = { quorum_discount_input: { cards: {
  M15: { factor: 0.3, source: ["stance_bias_conflict"], agents: [{ agent: "chronos_matrix", share: 0.7, conflict_rate_per_100: 100, discount: 0.25 }], stuck: [] },
  H1: { factor: 0.5, source: ["stance_bias_conflict"], agents: [{ agent: "aegis_footprint", share: 0.5, conflict_rate_per_100: 100, discount: 0.25 }], stuck: [] },
  STRATEGY: { factor: 0, source: ["stuck", "disqualified"], agents: [], stuck: ["prophet_r37"] } }, unmapped: [{ kind: "stuck", name: "mystery", reason: "no card for this stuck source" }] } };

test("QD-4 the real capture: off and unset add nothing; record is off byte for byte (decision, council prompt, EA signal, Omega, message) but its own quorum_discount", async () => {
  const { run, answer } = await captureRun(ANALYTICS);
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      const tag = `${mode} ${ans.stance} ${ans.entry_type}`;
      const base = await run({ mode, ans }), off = await run({ mode, ans, sw: "off" }), rec = await run({ mode, ans, sw: "record" });
      assert.equal("quorum_discount" in base.stored, false, `${tag}: unset adds nothing`);
      assert.deepEqual([off.stored, off.signal, off.intents, off.prompts, off.sent], [base.stored, base.signal, base.intents, base.prompts, base.sent], `${tag}: off is today's`);
      const { quorum_discount: p, ...recRest } = rec.stored;
      assert.deepEqual([recRest, rec.signal, rec.intents, rec.prompts, rec.sent], [off.stored, off.signal, off.intents, off.prompts, off.sent], `${tag}: record changes nothing`);
      assert.equal(p.mode, "record");
      assert.deepEqual(p.quorum_today.short_share, off.stored.quorum.short_share, `${tag}: today is the decision's quorum`);
      const m15 = p.cards.find((c) => c.key === "M15"), strat = p.cards.find((c) => c.key === "STRATEGY");
      assert.equal(m15.weight_on, r4(m15.weight_today * 0.3), tag);
      assert.equal(strat.counts, false, `${tag}: STRATEGY is context only, so its 0 moves no quorum`);
      assert.ok(p.quorum_on && typeof p.quorum_on.score === "number", `${tag}: the counterfactual quorum (QD-5 pins it as on's own)`);
      assert.equal(typeof p.would_flip.stance, "boolean", tag);
      assert.deepEqual(p.unmapped, ANALYTICS.quorum_discount_input.unmapped);
      assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
    }
  }
});

test("QD-5 on: the mapped room cards' weights scaled, the rest unchanged, the quorum is record's quorum_on; the rule version gains +quorum_discount@1", async () => {
  const { run, answer } = await captureRun(ANALYTICS);
  const ans = answer("SELL", "market");
  const rec = await run({ ans, sw: "record" }), on = await run({ ans, sw: "on" });
  const recBy = Object.fromEntries(rec.stored.witnesses.map((c) => [c.key, c]));
  for (const c of on.stored.witnesses) {
    const f = { M15: 0.3, H1: 0.5, STRATEGY: 0 }[c.key];
    assert.equal(c.weight, f != null ? r4(recBy[c.key].weight * f) : recBy[c.key].weight, c.key);
  }
  assert.deepEqual(on.stored.quorum.short_share, rec.stored.quorum_discount.quorum_on.short_share);
  assert.deepEqual(on.stored.quorum_discount.quorum_today.short_share, rec.stored.quorum.short_share);
  assert.equal(on.stored.quorum_discount.mode, "on");
  assert.match(ruleVersionOf({ QUORUM_DISCOUNT_MODE: "on" }), /\+quorum_discount@1/);
  assert.doesNotMatch(ruleVersionOf({ QUORUM_DISCOUNT_MODE: "record" }), /quorum_discount/);
  assert.equal(ruleVersionOf({ QUORUM_DISCOUNT_MODE: "record" }), ruleVersionOf({}), "record and off keep the mode evidence");
  // Without the analytics input: on is off's decision exactly.
  const { run: bare } = await captureRun(null);
  const off0 = await bare({ ans, sw: "off" }), on0 = await bare({ ans, sw: "on" });
  assert.deepEqual([on0.stored, on0.signal, on0.intents, on0.prompts], [off0.stored, off0.signal, off0.intents, off0.prompts]);
});

test("QD-6 only stance_bias_conflict weighs: high order_wording / calibration_talk with 0 conflicts gives factor 1 (no card); stuck on STRATEGY is context only", () => {
  const compliance = { agents: [
    { chart: "15", agent: "loud", messages: 10, violations: 18, rate_per_100: 180, by_check: { order_wording: { count: 9 }, calibration_talk: { count: 6 }, natural_language: { count: 2 }, data_scope: { count: 1 } } },
    { chart: "15", agent: "quiet", messages: 10, rate_per_100: 0, by_check: {} },
    { chart: "60", agent: "loud", messages: 5, rate_per_100: 100, by_check: { order_wording: { count: 5 }, stance_bias_conflict: { count: 0 } } }
  ] };
  assert.equal(qd.conflictRate(compliance.agents[0]), 0);
  const f = qd.quorumDiscountFactors({ compliance });
  assert.deepEqual(f.cards, {}, "no room card is discounted: every factor stays 1");
  assert.deepEqual(f.unmapped, []);
  // The owner ("stuck tetap STRATEGY saja"): an open stuck source zeroes STRATEGY in the stamp, which counts: false (SW1).
  const g = qd.quorumDiscountFactors({ compliance, stuck: [{ field: "gmi_v12_70.trend", status: "open" }] });
  assert.deepEqual(Object.keys(g.cards), ["STRATEGY"]);
  const stamp = qd.quorumDiscountStamp({ mode: "record", factors: g, cards: [{ key: "STRATEGY", weight: 0.07, quorum: false }, { key: "M15", weight: 0.11 }] });
  assert.deepEqual(stamp.cards.map((c) => [c.key, c.factor, c.counts]), [["STRATEGY", 0, false]]);
});
