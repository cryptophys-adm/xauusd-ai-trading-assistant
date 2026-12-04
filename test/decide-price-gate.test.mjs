// DPG-2 (src/decide-price-gate.mjs, DECIDE_PRICE_GATE_MODE) and its study DPG-1 (docs/studies/DPG-1.md,
// scripts/dpg1-study.mjs). off and record are today's decision byte for byte (record adds only decision.decide_price_gate);
// on makes a BUY or SELL whose limit is already past price at decide time a WAIT; the ledger scores the shadow arm.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as dpg from "../src/decide-price-gate.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES } from "../src/ledger-omega4.mjs";
import { checkWords } from "../src/decision-text.mjs";
import { simulateSignal, decidePriceGateReport, executionReport } from "../src/signal-ledger.mjs";
import * as study from "../scripts/dpg1-study.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const M1_KEY = "market-data:v2:series:OANDA:XAUUSD|1m";
const OFF_REST = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };

test("DPG-1 the switch: off by default, record in wrangler, an FS1 row in plans, not an era switch", () => {
  assert.deepEqual([dpg.decidePriceGateMode({}), dpg.decidePriceGateMode({ DECIDE_PRICE_GATE_MODE: " ON " }), dpg.decidePriceGateMode({ DECIDE_PRICE_GATE_MODE: "record" }), dpg.decidePriceGateMode({ DECIDE_PRICE_GATE_MODE: "yes" })], ["off", "on", "record", "off"]);
  const e = switchByKey("DECIDE_PRICE_GATE_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value, [...e.values]], ["plans", "off", "record", ["on", "record", "off"]]);
  assert.equal(readSwitch(e, "bogus"), "off");
  assert.equal(ERA_SWITCHES.includes("DECIDE_PRICE_GATE_MODE"), false);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"DECIDE_PRICE_GATE_MODE": "record"/);
  assert.equal(checkWords("decide_price"), "price already past the entry at decide time");
});

test("DPG-2 the stamp: WAIT only for a wrong-side limit, pass otherwise or with no fresh price; price-free; none for off or a WAIT", () => {
  const rec = { stance: "BUY", latency_seconds: 130, trade: { side: "BUY", action: "ENTER_LIMIT", entry: 3655.97, stop: 3638.84 } };
  const wrong = { price: 3652, bar_open_ms: 1, latency_seconds: 130, away_r: -0.11, wrong_side: true };
  assert.deepEqual(dpg.decidePriceGateStamp(rec, wrong, "record"), { mode: "record", arm: "B", would: "WAIT", wanted: "BUY", wrong_side: true, away_r: -0.11, latency_seconds: 130, reason: "price already past the entry at decide time" });
  assert.equal(dpg.decidePriceGateStamp(rec, { ...wrong, wrong_side: false, away_r: 0.2 }, "on").would, "pass");
  assert.deepEqual(dpg.decidePriceGateStamp(rec, null, "on"), { mode: "on", arm: "B", would: "pass", wanted: "BUY", wrong_side: null, away_r: null, latency_seconds: 130, reason: "no fresh price to check" });
  assert.equal(dpg.decidePriceGateStamp(rec, wrong, "off"), null);
  assert.equal(dpg.decidePriceGateStamp({ ...rec, stance: "WAIT" }, wrong, "on"), null);
  assert.equal(dpg.decidePriceGateStamp({ ...rec, trade: null }, wrong, "on"), null);
  assert.doesNotMatch(JSON.stringify(dpg.decidePriceGateStamp(rec, wrong, "on")), PRICE_LIKE);
});

test("DPG-3 apply: on and WAIT only; stance WAIT, no trade, overruled with the decide_price check, the summary led by the hold", () => {
  const rec = { stance: "SELL", bias: "BEARISH", source: "council", summary: "Decision SELL, bias bearish: the witnesses lean short.", trade: { side: "SELL" }, summary_plan_note: { text: "x" }, smc_confirm: { status: "waiting" }, confidence: 0.6 };
  const on = dpg.applyDecidePriceGate(rec, { mode: "on", would: "WAIT", wanted: "SELL" });
  assert.deepEqual([on.stance, on.trade, on.confidence, "summary_plan_note" in on, "smc_confirm" in on], ["WAIT", null, 0.6, false, false]);
  assert.deepEqual(on.overruled, { by: "decide_price_gate", wanted: "SELL", failed: [{ check: "decide_price", detail: "price already past the entry at decide time" }] });
  assert.equal(on.summary, "Decision WAIT, bias bearish: the council's SELL was held back (price already past the entry at decide time). the witnesses lean short.");
  // Codex P2: a fallback decision (no council answer) is held back as the strategy's, never the council's.
  const fb = dpg.applyDecidePriceGate({ ...rec, source: "fallback", summary: "Decision SELL, bias bearish: the strategy's setup." }, { mode: "on", would: "WAIT", wanted: "SELL" });
  assert.equal(fb.summary, "Decision WAIT, bias bearish: the strategy's SELL was held back (price already past the entry at decide time). the strategy's setup.");
  assert.doesNotMatch(fb.summary, /council/);
  assert.equal(dpg.applyDecidePriceGate(rec, { mode: "record", would: "WAIT", wanted: "SELL" }), rec, "record never applies");
  assert.equal(dpg.applyDecidePriceGate(rec, { mode: "on", would: "pass", wanted: "SELL" }), rec);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as PCG-5), with the 1m series set so the plan's
// limit is past price (or not) when the decision is made.
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "limit", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  const decidedMs = now + 5_000;
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ sw, m1Close = null }) => {
    de.resetDecisionSchemaCacheForTests();
    let calls = 0;
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { calls += 1; return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", ...OFF_REST, ...(sw ? { DECIDE_PRICE_GATE_MODE: sw } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    if (m1Close != null) await env.SIGNAL_CACHE.put(M1_KEY, JSON.stringify({ candles: [{ time: Math.floor(decidedMs / 1000) - 60, open: m1Close, high: m1Close, low: m1Close, close: m1Close }] }));
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => decidedMs, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, calls, sent };
  };
  return { run };
}

test("DPG-4 the real capture: off is the unset switch; record adds only its stamp (stance, trade, EA signal, Omega, message); on holds a wrong-side limit", async () => {
  const { run } = await captureRun();
  const probe = await run({});
  assert.equal(probe.stored.stance, "SELL");
  assert.equal(probe.stored.trade.action, "ENTER_LIMIT");
  const entry = probe.stored.trade.entry;
  for (const [label, m1Close] of [["past", entry + 1], ["right side", entry - 5], ["no price", null]]) {
    const base = await run({ m1Close }), off = await run({ sw: "off", m1Close }), rec = await run({ sw: "record", m1Close }), on = await run({ sw: "on", m1Close });
    assert.equal("decide_price_gate" in off.stored, false, `${label}: off adds nothing`);
    assert.deepEqual(off.stored, base.stored, `${label}: off is the unset switch`);
    const { decide_price_gate: stamp, ...rest } = rec.stored;
    assert.deepEqual(rest, off.stored, `${label}: record's stored record but its own field`);
    assert.deepEqual([rec.signal, rec.intents, rec.calls, rec.sent], [off.signal, off.intents, off.calls, off.sent], `${label}: the EA signal, Omega, the council call and the message`);
    assert.doesNotMatch(JSON.stringify(stamp), PRICE_LIKE, `${label}: price-free`);
    assert.equal(stamp.would, label === "past" ? "WAIT" : "pass", label);
    if (label === "past") {
      assert.deepEqual([on.stored.stance, on.stored.trade, on.stored.overruled.by, on.stored.decide_price_gate.mode], ["WAIT", null, "decide_price_gate", "on"]);
      assert.match(on.stored.summary, /^Decision WAIT, bias bearish: the council's SELL was held back \(price already past the entry at decide time\)\./);
      assert.equal(on.intents.intents.some((i) => i.kind === "open" || i.kind === "place_limit"), false, "Omega opens nothing");
      assert.equal(on.calls, off.calls, "the council is asked as before");
    } else {
      const { decide_price_gate: s2, ...onRest } = on.stored;
      assert.deepEqual([onRest, on.signal, on.intents, s2.would], [off.stored, off.signal, off.intents, "pass"], `${label}: on is off when the limit is on the right side`);
    }
  }
});

test("DPG-5 the ledger scores the shadow arm: what the gated decisions' plans and Omega gave (WAIT = 0R); absent without a stamp", () => {
  const rows = [
    { id: "decision:K1", status: "closed", r_tp1: -1, omega_status: "closed", r_omega: -0.5, omega_size: 1 },
    { id: "decision:K2", status: "cancelled", r_tp1: null, omega_status: "closed", r_omega: 0.4, omega_size: 0.5 },
    { id: "decision:K3", status: "closed", r_tp1: 1.5, omega_status: "closed", r_omega: 1, omega_size: 1 }
  ];
  assert.deepEqual(decidePriceGateReport(rows, [{ decision_key: "K1" }, { decision_key: "K2" }, { decision_key: "K9" }]), {
    rule: "DECIDE_PRICE_GATE_MODE on (arm B): WAIT when the limit is already past price at decide time; its shadow is 0R per gated decision",
    gated: 3, in_ledger: 2, unscored: 0, plan: { closed: 1, cancelled: 1, open: 0, sum_r: -1, wins: 0 }, omega: { closed: 2, sum_r: -0.3 }, gate_value_r: { plan: 1, omega: 0.3 }
  });
  // Codex P2: an "on" hold has no ledger baseline (no trade, no row); it is unscored, never a neutral 0R.
  const mixed = decidePriceGateReport(rows, [{ decision_key: "K1", mode: "record" }, { decision_key: "K3", mode: "on" }, { decision_key: "K4", mode: "on" }]);
  assert.deepEqual([mixed.gated, mixed.in_ledger, mixed.unscored, mixed.plan.sum_r, mixed.gate_value_r.plan], [1, 1, 2, -1, 1], "K3's row is not scored: its stamp is an on-mode hold");
  const onlyOn = decidePriceGateReport([], [{ decision_key: "K5", mode: "on" }]);
  assert.deepEqual([onlyOn.gated, onlyOn.unscored, onlyOn.plan.closed], [0, 1, 0]);
  assert.equal("decide_price_gate" in executionReport([], { now: Date.parse("2026-12-04T04:00:00Z") }), false);
  assert.equal(executionReport(rows, { now: Date.parse("2026-12-04T04:00:00Z"), gateStamped: [{ decision_key: "K1" }] }).decide_price_gate.gated, 1);
});

test("DPG-6 the study's arms on the ledger's simulateSignal: a wrong-side limit WAITs (B), fills at the decide price (C/D) or re-anchors (E)", () => {
  const t0 = Date.parse("2026-12-04T03:17:00Z");
  const bars = [[3652, 3653, 3651, 3652.5], [3652.5, 3660, 3652, 3659], [3659, 3676, 3658, 3675]].map(([o, h, l, c], i) => ({ open_time: new Date(t0 + i * 60_000).toISOString(), close_time: new Date(t0 + (i + 1) * 60_000).toISOString(), open: o, high: h, low: l, close: c }));
  const d = study.studyInput({ decision_key: "K", decided_at: new Date(t0 - 10_000).toISOString(), latency_seconds: 130,
    trade: { side: "BUY", action: "ENTER_LIMIT", entry: 3655.97, stop: 3638.84, tp1: 3675.32, progressive_stop: 3655.97 }, decide_price_check: { price: 3652, away_r: -0.23, wrong_side: true } });
  assert.equal(study.armSignal(d, "B"), null);
  assert.equal(study.armSignal(d, "C0.1"), null, "away_r below -0.1: WAIT");
  assert.deepEqual([study.armSignal(d, "D").entry, study.armSignal(d, "D").entry_action, study.armSignal(d, "D").progressive_stop], [3652, "ENTER_MARKET", 3652]);
  assert.equal(study.armSignal(d, "E0.1").entry, 3650.29);
  const o = study.armOutcomes(d, bars, { now: t0 + 3 * 60_000, sim: simulateSignal });
  assert.deepEqual([o.A1.state, o.B.state, o.D.state], ["cancelled", "wait", "trade"]);
  assert.ok(o.D.r > 1, "the decide-price fill reaches TP1");
  assert.equal(o.A0.state, "trade", "without EP2 the rally back through the entry fills it like a stop order");
  const s = study.summarize([{ arms: o }]);
  assert.equal(study.verdictOf(s, "D"), "NOT_PROVEN", "one trade is never SUPPORTED");
  assert.equal(study.latencyBucket(130), "<150s");
  assert.match(readFileSync(new URL("../docs/studies/DPG-1.md", import.meta.url), "utf8"), /Pre-registered plan \(frozen 2026-12-04T03:22Z, before any arm was simulated\)/);
});
