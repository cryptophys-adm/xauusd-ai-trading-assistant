// COUNCIL_SUBSTITUTE_GATE_MODE (src/substitute-gate.mjs; owner 2026-12-14 "Buat gate pengganti"): the confidence floor's
// substitute, read from the quorum. SG-1 the switch, the rule and no hash; SG-2 the verdict (gemma's 0.95 on a weak quorum
// is held, a strong one passes, confidence never decides); SG-3 decide() off and on; SG-4 the real capture: off and unset add
// nothing, record is off byte for byte but its own stamp, on holds exactly what record says it would; SG-5 the rule token.
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as sg from "../src/substitute-gate.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { readFileSync } from "node:fs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };
const WEAK = { score: 0.05, bias: "NEUTRAL", long_share: 0.6, short_share: 0.3, neutral_share: 0.4 };
const STRONG = { score: 0.3, bias: "BULLISH", long_share: 0.85, short_share: 0.1, neutral_share: 0.2 };

test("SG-1 the switch: code default off, wrangler record, an FS1 row that restarts the mode evidence; outside ENGINE_CODE, the hashes stay", () => {
  assert.deepEqual(sg.SUBSTITUTE_GATE_MODES, ["off", "record", "on"]);
  for (const [raw, want] of [[undefined, "off"], ["", "off"], ["ON", "on"], [" record ", "record"], ["yes", "off"]]) assert.equal(sg.substituteGateMode({ COUNCIL_SUBSTITUTE_GATE_MODE: raw }), want);
  assert.deepEqual({ ...sg.SUBSTITUTE_GATE_RULE }, { id: "weak_evidence", share_below: 0.7, lean_below: 0.1 });
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /^\s*"COUNCIL_SUBSTITUTE_GATE_MODE": "record",$/m);
  const row = switchByKey("COUNCIL_SUBSTITUTE_GATE_MODE");
  assert.deepEqual([row.default_value, row.config_value, row.restarts_mode_evidence, row.read(undefined), row.read("on")], ["off", "record", true, "off", "on"]);
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /substitute|decision-engine|mode-shadow/.test(k)), false);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});

test("SG-2 the verdict: gemma's 0.95 on a weak quorum is held, a strong quorum passes; only both measures weak hold; confidence never decides", () => {
  const weak = sg.substituteGate({ stance: "BUY", quorum: WEAK, confidence: 0.95 });
  assert.equal(weak.would_block, true);
  assert.deepEqual(weak.inputs, { stance: "BUY", side_share: 0.6, opposing_share: 0.3, lean: 0.05, model_confidence: 0.95, evidence_confidence: 0.6 });
  assert.match(weak.reason, /buy side holds 60% of the witnesses' weight \(below 70%\) and the weighted lean toward it is \+5 \(below \+10\)/);
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: STRONG, confidence: 0.95 }).would_block, false);
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: STRONG, confidence: 0.05 }).would_block, false, "a low model confidence does not hold a backed side");
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: WEAK, confidence: 0.05 }).would_block, true);
  // Either measure strong passes.
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: { ...WEAK, long_share: 0.7 } }).would_block, false, "share at 0.70 passes");
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: { ...WEAK, score: 0.1 } }).would_block, false, "lean at +0.10 passes");
  // SELL reads the short side and the lean's sign.
  const sell = sg.substituteGate({ stance: "SELL", quorum: { score: -0.3, long_share: 0.1, short_share: 0.5 } });
  assert.deepEqual([sell.would_block, sell.inputs.side_share, sell.inputs.lean], [false, 0.5, 0.3]);
  assert.equal(sg.substituteGate({ stance: "SELL", quorum: STRONG }).would_block, true, "a sell against a bullish quorum");
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: {} }).would_block, true, "no evidence is not evidence");
  assert.equal(sg.substituteGate({ stance: "WAIT", quorum: WEAK }), null);
  assert.equal(sg.substituteGate({ stance: "BUY", quorum: { ...STRONG, long_share: 0.99 } }).inputs.evidence_confidence, 0.95);
});

const side = (dir) => ({ allowed: true, checks: [], cautions: [], plans: {}, plan: dir > 0
  ? { entry: 100, stop: 99, tp1: 102, tp2: 103, risk: 1, rrr: { tp1: 2, tp2: 3 }, at_level: true }
  : { entry: 100, stop: 101, tp1: 98, tp2: 97, risk: 1, rrr: { tp1: 2, tp2: 3 }, at_level: true } });
const GUARDS = { long: side(1), short: side(-1) };
const GEMMA_BUY = { stance: "BUY", bias: "BULLISH", confidence: 0.95, entry_type: "limit", target: "tp1" };

test("SG-3 decide(): off is today's (gemma's 0.95 trades on a weak quorum); on holds it like the floor; a strong quorum trades in both; the fallback is never gated", () => {
  const off = de.decide({ answer: GEMMA_BUY, guards: GUARDS, quorum: WEAK });
  assert.equal(off.stance, "BUY");
  assert.deepEqual(de.decide({ answer: GEMMA_BUY, guards: GUARDS, quorum: WEAK, substituteGateOn: false }), off);
  const on = de.decide({ answer: GEMMA_BUY, guards: GUARDS, quorum: WEAK, substituteGateOn: true });
  assert.equal(on.stance, "WAIT");
  assert.equal(on.trade, null);
  assert.deepEqual([on.overruled.by, on.overruled.wanted, on.overruled.failed[0].check], ["guardrail", "BUY", sg.SUBSTITUTE_GATE_CHECK]);
  assert.equal(on.confidence, 0.95, "the recorded confidence stays the model's");
  assert.deepEqual(de.decide({ answer: GEMMA_BUY, guards: GUARDS, quorum: STRONG, substituteGateOn: true }), de.decide({ answer: GEMMA_BUY, guards: GUARDS, quorum: STRONG }));
  // The floor still comes first; the gate never lifts a hold.
  const low = de.decide({ answer: { ...GEMMA_BUY, confidence: 0.2 }, guards: GUARDS, quorum: WEAK, substituteGateOn: true });
  assert.equal(low.overruled.failed[0].check, "confidence");
  const blocked = de.decide({ answer: GEMMA_BUY, guards: { ...GUARDS, long: { ...side(1), allowed: false, checks: [{ id: "quorum", pass: false, detail: "x" }] } }, quorum: WEAK, substituteGateOn: true });
  assert.equal(blocked.overruled.failed[0].check, "quorum", "a guard that already holds keeps its reason");
  const fb = de.decide({ answer: null, guards: GUARDS, quorum: WEAK, strategy: { decision: "BUY", confidence: 0.6 }, substituteGateOn: true });
  assert.equal(fb.stance, "BUY", "the strategy fallback is not the council");
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (the harness of test/quorum-discount.test.mjs QD-4).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, closeMs = Math.floor(now / M15) * M15, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  // The capture's bearish rooms (a strong quorum), or mixed rooms whose sell quorum is weak but still allowed.
  const LEANS = { strong: [-0.5, -0.45, -0.4, -0.35, -0.2, -0.1], weak: [0.4, 0.2, -0.4, -0.35, -0.2, 0.3] };
  const loaded = (rooms = "strong") => { const L = LEANS[rooms]; return { inputs: slim, strategy, global: { timeframes: [row("D1", L[0]), row("H4", L[1]), row("H1", L[2]), row("M15", L[3], "SELL"), row("NEWS", L[4]), row("MACRO", L[5])] }, correlations: null, regime: "normal-trending", analytics: null }; };
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.95, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, rooms = "strong" }) => {
    de.resetDecisionSchemaCacheForTests();
    const prompts = [];
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async (model, input) => { prompts.push(JSON.stringify([model, input])); return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { COUNCIL_SUBSTITUTE_GATE_MODE: sw } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(rooms), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, prompts, sent };
  };
  return { run, answer };
}

test("SG-4 the real capture (its strong bearish rooms, and mixed rooms whose sell quorum is weak but allowed): off and unset add nothing; record is off byte for byte (decision, prompt, EA signal, Omega, message) but its own substitute_gate; on holds exactly what record says", async () => {
  const { run, answer } = await captureRun();
  let held = 0, passed = 0;
  for (const rooms of ["strong", "weak"]) for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      const tag = `${rooms} ${mode} ${ans.stance} ${ans.entry_type}`;
      const base = await run({ mode, ans, rooms }), off = await run({ mode, ans, sw: "off", rooms }), rec = await run({ mode, ans, sw: "record", rooms }), on = await run({ mode, ans, sw: "on", rooms });
      assert.equal("substitute_gate" in base.stored, false, `${tag}: unset adds nothing`);
      assert.deepEqual([off.stored, off.signal, off.intents, off.prompts, off.sent], [base.stored, base.signal, base.intents, base.prompts, base.sent], `${tag}: off is today's`);
      const { substitute_gate: stamp, ...recRest } = rec.stored;
      assert.deepEqual([recRest, rec.signal, rec.intents, rec.prompts, rec.sent], [off.stored, off.signal, off.intents, off.prompts, off.sent], `${tag}: record changes nothing`);
      assert.equal(stamp.mode, "record");
      assert.equal(stamp.version, sg.SUBSTITUTE_GATE_VERSION);
      assert.deepEqual(stamp, { ...sg.substituteGate({ stance: ans.stance, quorum: off.stored.quorum, confidence: 0.95 }), mode: "record" }, `${tag}: the stamp is the verdict on the decision's quorum`);
      assert.doesNotMatch(JSON.stringify(stamp), PRICE_LIKE, `${tag}: price-free`);
      assert.equal(on.stored.substitute_gate.would_block, stamp.would_block);
      if (stamp.would_block && rec.stored.stance !== "WAIT") {
        held += 1;
        assert.equal(on.stored.stance, "WAIT", `${tag}: on holds it`);
        assert.equal(on.stored.overruled.failed[0].check, sg.SUBSTITUTE_GATE_CHECK);
      } else {
        passed += 1;
        assert.equal(on.stored.stance, rec.stored.stance, `${tag}: on changes nothing the gate passes`);
      }
    }
  }
  assert.ok(held + passed === 12);
  assert.ok(held > 0 && passed > 0, `the capture exercises both branches (held ${held}, passed ${passed})`);
});

test("SG-5 on joins the rule version (+substitute_gate@1, the mode evidence restarts); record and off keep it", () => {
  assert.match(ruleVersionOf({ COUNCIL_SUBSTITUTE_GATE_MODE: "on" }), /\+substitute_gate@1/);
  assert.equal(ruleVersionOf({ COUNCIL_SUBSTITUTE_GATE_MODE: "record" }), ruleVersionOf({}));
  assert.equal(ruleVersionOf({ COUNCIL_SUBSTITUTE_GATE_MODE: "off" }), ruleVersionOf({}));
});
