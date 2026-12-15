// The follow-up to #1036 (orchestrator 2026-12-15). DQF-1: DEBIAS_QUORUM_MODE "record" is record only: the council's
// messages, the stored evidence, the decision, the EA signal and Omega's intents are "off"'s byte for byte, and only
// decision.debias_audit is added; "on" is the mode that changes what the council reads (the anti-bias sentence and
// context.calibration_anchor). DQF-2: a plain baseline model's probability is not clamped (MODEL_BASELINE_REGULARIZED off is
// as before #1036); only a regularized model is shrunk and clamped. DQF-3: the risk kernel assumes no price, ATR, equity,
// win probability or payoff: a figure whose input is missing is null, and no price literal is left in the code. DQF-4: both
// switches are FS1 rows read as the code reads them, both "on" in wrangler (owner 2026-12-15), "on" joins the rule version,
// hashes stay.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as ce from "../src/council-evidence-store.mjs";
import { debiasQuorumMode, DEBIAS_QUORUM_RULE_TOKEN } from "../src/debias-quorum.mjs";
import { predict, modelBaselineRegularizedMode } from "../src/model-baseline.mjs";
import { auditOpenExposure, computeVarCvar, computeRiskThrottle } from "../src/risk-kernel.mjs";
import { CALIBRATION_KV_KEY } from "../src/confidence-calibration.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const MODEL = "@cf/test/moderator";

// The frozen production capture through runDecisionEngine (the harness of test/substitute-gate.test.mjs SG-4), with a
// calibration fit in KV so the anchor has something to carry.
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - 86_400_000, closeMs = Math.floor(now / 900_000) * 900_000, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending", analytics: null });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "market", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2 },
    positions: [], orders: []
  });
  return async (mode) => {
    de.resetDecisionSchemaCacheForTests(); ce.resetCouncilEvidenceSchemaForTests();
    const prompts = [];
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async (model, input) => { prompts.push(JSON.stringify([model, input])); return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off", ...(mode ? { DEBIAS_QUORUM_MODE: mode } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    await env.SIGNAL_CACHE.put(CALIBRATION_KV_KEY, JSON.stringify({ fitted_at: close, models: { [MODEL]: { n: 80, wins: 30, win_rate: 0.375, mean_confidence: 0.7, ece_raw: 0.3, eligible: false, applies: false, reason: "insufficient_n" } } }));
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    const evidence = await ce.readCouncilEvidence(env.DB, stored.decision_key);
    return { stored, signal, intents, prompts, sent, evidence: evidence?.messages ?? null };
  };
}

test("DQF-1 record is record only: the council's messages, the stored evidence, the decision, the EA signal and Omega are off's byte for byte but decision.debias_audit; on is what changes the prompt", async () => {
  const run = await captureRun();
  const base = await run(null), off = await run("off"), rec = await run("record"), on = await run("on");
  assert.ok(base.prompts.length >= 1 && base.evidence, "the council was asked and its evidence stored");
  assert.equal("debias_audit" in base.stored, false);
  assert.deepEqual([off.stored, off.signal, off.intents, off.prompts, off.sent, off.evidence], [base.stored, base.signal, base.intents, base.prompts, base.sent, base.evidence], "off is unset");
  // record: the model reads exactly what it reads under off.
  assert.deepEqual(rec.prompts, off.prompts, "the council's messages");
  assert.deepEqual(rec.evidence, off.evidence, "the stored evidence (system and user message)");
  assert.equal(rec.prompts.join("").includes("Anti-bias discipline"), false);
  assert.equal(rec.prompts.join("").includes("calibration_anchor"), false);
  const { debias_audit: audit, ...recRest } = rec.stored;
  assert.deepEqual([recRest, rec.signal, rec.intents, rec.sent], [off.stored, off.signal, off.intents, off.sent], "nothing but the stamp");
  assert.equal(audit.mode, "record");
  assert.equal("calibration_anchor" in (rec.stored.context ?? {}), false);
  // on: the anti-bias sentence and the anchor (not vacuous: the fit in KV is what record leaves out).
  assert.ok(on.prompts.join("").includes("Anti-bias discipline"), "on adds the sentence");
  assert.ok(on.evidence[1].content.includes("calibration_anchor"), "on adds the anchor to the evidence");
  assert.equal(on.stored.debias_audit.mode, "on");
});

test("DQF-2 predict: a plain model is not clamped (as before #1036); a regularized model is shrunk toward its base rate and clamped", () => {
  const plain = { keys: ["x"], scale: { x: [0, 1] }, weights: [3], bias: 0, base_rate: 0.4 };
  assert.equal(predict(plain, { x: 6 }), 1, "sigmoid(18) rounds to 1: no 0.99 ceiling on a plain model");
  assert.equal(predict(plain, { x: -6 }), 0, "and no 0.01 floor");
  assert.equal(predict(plain, { x: 0 }), 0.5);
  const reg = { ...plain, shrink_alpha: 1 };
  assert.equal(predict(reg, { x: 6 }), 0.99);
  assert.equal(predict(reg, { x: -6 }), 0.01);
  assert.equal(predict({ ...plain, shrink_alpha: 0.5 }, { x: 6 }), 0.7, "0.4 + 0.5 x (1 - 0.4)");
  assert.equal(predict({ ...plain, shrink_alpha: 0 }, { x: 6 }), 0.4, "alpha 0 is the base rate");
});

test("DQF-3 the risk kernel assumes nothing: null for a figure whose input is missing; no price literal in the kernel or its route", () => {
  assert.equal(computeVarCvar({ netLots: 0.01, price: 100 }), null, "no ATR, no VaR");
  assert.equal(computeVarCvar({ netLots: 0.01, atr1h: 0 }), null);
  const v = computeVarCvar({ netLots: 0.01, atr1h: 2 });
  assert.ok(v.var_95_usd > 0 && v.cvar_95_usd > v.var_95_usd);
  assert.deepEqual([v.notional_usd, v.var_95_pct, v.cvar_99_pct], [null, null, null], "no price: no notional; no equity: no percentages");
  assert.equal(computeVarCvar({ netLots: 0.01, atr1h: 2, price: 100 }).notional_usd, 100);
  assert.ok(computeVarCvar({ netLots: 0.01, atr1h: 2, equity: 500 }).var_95_pct > 0);
  assert.equal(computeRiskThrottle({ payoffR: 1.5 }), null, "no win probability");
  assert.equal(computeRiskThrottle({ calibratedProb: 0.55 }), null, "no payoff");
  assert.equal(computeRiskThrottle({}), null);
  const noVol = computeRiskThrottle({ calibratedProb: 0.55, payoffR: 1.5 });
  const flat = computeRiskThrottle({ calibratedProb: 0.55, payoffR: 1.5, currentAtr: 2, baselineAtr: 2 });
  assert.equal(noVol.vol_scale, null, "no ATRs: no volatility scaling");
  assert.equal(flat.vol_scale, 1);
  assert.equal(noVol.effective_risk_pct, flat.effective_risk_pct, "the Kelly and drawdown terms alone");
  const audit = auditOpenExposure([{ ticket: 1, source: "manual", side: "BUY", lots: 0.01, entry: 100, stop_loss: null, current: 101 }]);
  assert.deepEqual([audit.unprotected_count, audit.positions[0].advisory_failsafe_sl], [1, null], "no ATR: no advisory stop");
  assert.equal(auditOpenExposure([{ ticket: 1, source: "manual", side: "BUY", lots: 0.01, entry: 100, stop_loss: null, current: 101 }], { atr1h: 2 }).positions[0].advisory_failsafe_sl, 96);
  // The source: no literal price, and the route passes no literal fallback.
  const kernel = read("../src/risk-kernel.mjs");
  assert.doesNotMatch(kernel, /\b3[5-9]\d\d\b/, "no gold price literal in the kernel");
  assert.doesNotMatch(kernel, /atr1h = 15|: 15;|\? atr1h : 15|equity = 1000|calibratedProb = 0\.40|payoffR = 1\.5/);
  const index = read("../src/index.ts");
  const route = index.slice(index.indexOf('url.pathname === "/api/risk-kernel"'), index.indexOf('url.pathname === "/api/agents/inventory"'));
  assert.ok(route.length > 500);
  assert.doesNotMatch(route, /\b3[5-9]\d\d\b|: 15;|baselineAtr: 15|equity: 1000|: 0\.40\)|: 1\.5;/, "no literal price, ATR, equity, probability or payoff fallback in the route");
  assert.match(route, /computeRiskThrottle\(\{ calibratedProb: prob, payoffR \}\)/);
});

test("DQF-4 both switches are FS1 rows read as the code reads them; both on in wrangler; on joins the rule version; hashes stay", async () => {
  const dq = switchByKey("DEBIAS_QUORUM_MODE"), mb = switchByKey("MODEL_BASELINE_REGULARIZED");
  assert.deepEqual([dq.group, dq.default_value, dq.config_value, dq.restarts_mode_evidence, dq.values], ["plans", "off", "on", true, ["on", "record", "off"]]);
  assert.deepEqual([mb.group, mb.default_value, mb.config_value, mb.restarts_mode_evidence, mb.values], ["knowledge", "off", "on", false, ["on", "off"]]);
  for (const raw of [undefined, "", "on", " ON ", "record", "off", "bogus", "true"]) {
    assert.equal(dq.read(raw), debiasQuorumMode({ DEBIAS_QUORUM_MODE: raw }), `DEBIAS_QUORUM_MODE ${raw}`);
    assert.equal(mb.read(raw), modelBaselineRegularizedMode({ MODEL_BASELINE_REGULARIZED: raw }), `MODEL_BASELINE_REGULARIZED ${raw}`);
  }
  const w = read("../wrangler.jsonc");
  assert.match(w, /"DEBIAS_QUORUM_MODE":\s*"on"/, "owner 2026-12-15: on");
  assert.match(w, /"MODEL_BASELINE_REGULARIZED":\s*"on"/, "owner 2026-12-15: on");
  assert.ok(ruleVersionOf({ DEBIAS_QUORUM_MODE: "on" }).includes(`+${DEBIAS_QUORUM_RULE_TOKEN}`));
  assert.equal(ruleVersionOf({ DEBIAS_QUORUM_MODE: "record" }), ruleVersionOf({}));
  assert.equal(ruleVersionOf({ DEBIAS_QUORUM_MODE: "off" }), ruleVersionOf({}));
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /debias|risk-kernel|model-baseline|decision-engine|mode-shadow/.test(k)), false);
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
