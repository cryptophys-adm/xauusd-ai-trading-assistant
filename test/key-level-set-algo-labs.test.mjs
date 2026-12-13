// KEY_LEVEL_SET "algo_labs" (owner 2026-12-12 via the orchestrator drill: "Bangun, langsung bisa on"; TP study S1-S3;
// src/kls-algo-labs.mjs). Today's set, entry and stop; only TP1 moves to the nearest Algo Labs target confluence or zone
// edge ahead in [TP1_MIN_R, 3R], else TP1-KZ's choice, stamped as a fall-back. "record" stamps it beside the shadow arms.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as al from "../src/al-levels.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import { KEY_LEVEL_SET_MODES, klsInForce, keyLevelSetRuleToken, KEY_LEVEL_SET_ALGO_LABS_RULE_TOKEN, keyLevelSetRecord } from "../src/key-level-set.mjs";
import { KLS_AL_TP1_MAX_R, klsAlPick, klsAlPlan, klsAlInputsOf, klsAlCandidates, readKlsAl, klsAlRecord, klsAlCarry, alLevelsSnapshotWanted, klsWantsSnapshot } from "../src/kls-algo-labs.mjs";
import { alLevelsSnapshotFrom, alTargetsOf } from "../src/al-levels-snapshot.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const M5 = 300_000, M15 = 900_000;
const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
const CLOSE = "2026-11-20T22:00:00.000Z";
const without = (o, k) => { const { [k]: _x, ...rest } = o; return rest; };
const PRICE_RE = /"(low|high|entry|stop|price|tp1|tp2|bar_close_ms)":\s*\d/;

// The capture's strategy: a SHORT at 3538.19, stop 3560.6 (risk 22.41), TP1-KZ's TP1 3511.07 (1.21R).
const ALL = se.buildStrategy(SLIM);
const SHORT = ALL.plan, RISK = Math.abs(SHORT.entry - SHORT.stop);
const below = (r) => Math.round((SHORT.entry - r * RISK) * 100) / 100;
/** An Algo Labs input around the short: clusters at 0.5R (too near), 1.6R (the pick), 2.4R and 3.6R (too far); a zone at 2.8R. */
const KLS_AL = Object.freeze({
  available: true, reason: null, bar_close_ms: Date.parse(CLOSE) - M5, age_ms: M5, tp1_min_r: 1,
  targets: [{ price: below(0.5), score: 3, count: 4, kind: "liquidity_pool" }, { price: below(1.6), score: 2.1, count: 3, kind: "liquidity_pool" }, { price: below(2.4), score: 1, count: 1, kind: "classic_level" }, { price: below(3.6), score: 4, count: 5, kind: "order_block" }],
  zones: [{ kind: "order_block", side: "demand", low: below(3.2), high: below(2.8) }]
});
const build = (mode, klsAl) => se.buildStrategy({ ...SLIM, ...(klsAl ? { klsAl } : {}), env: { KEY_LEVEL_SET: mode } });

// ---------------------------------------------------------------- the decision harness (as test/key-level-set.test.mjs)
const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const globalAt = (at) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", GLOBAL_DECISION_WEIGHTED: "true", MODEL_RATE_LIMIT_RETRY_MS: "0" });
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}.`, reasons: ["The witnesses lean bearish."], risks: [], weighed: [] } });
const COUNCILS = [answer("SELL"), answer("BUY"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
function run(strategy, env) {
  const loaded = { inputs: { ...SLIM }, strategy, global: globalAt(CLOSE), correlations: null, regime: "normal-trending" };
  const fullEnv = { ...BASE_ENV, ...env };
  const assessment = de.assess(loaded, { now: SLIM.now, env: fullEnv });
  return COUNCILS.map((council) => {
    const record = de.buildDecisionRecord({ key: `OANDA:XAUUSD:15:${Date.parse(CLOSE) - M15}`, barClose: CLOSE, loaded, assessment, council, now: SLIM.now, decidedAt: CLOSE, env: fullEnv });
    const signalNow = Date.parse(CLOSE) + 60_000;
    const signal = ea.eaSignalFromDecision({ decision: record, now: signalNow });
    const executor = { connected: true, received_ms: signalNow - 2000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 }, symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: signal.entry || strategy.price, ask: (signal.entry || strategy.price) + 0.2, spread_points: 20, atr_value: 6 }, positions: [] };
    const omega = planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true }, executor, now: signalNow, engineEnabled: true });
    return { assessment, record, signal, omega, management: ea.managementFields(record), evidence: de.councilEvidence({ barClose: CLOSE, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards }) };
  });
}

test("KLA-1 the switch: a fifth value, algo_labs; not a filtered set (klsInForce false); its own rule token, under algo_labs only; the FS1 row keeps restarts_mode_evidence; wrangler unchanged", () => {
  assert.ok(KEY_LEVEL_SET_MODES.includes("algo_labs"));
  assert.equal(klsInForce("algo_labs"), false);
  assert.equal(keyLevelSetRuleToken({ KEY_LEVEL_SET: "algo_labs" }), KEY_LEVEL_SET_ALGO_LABS_RULE_TOKEN);
  assert.equal(KEY_LEVEL_SET_ALGO_LABS_RULE_TOKEN, "key_level_set:algo_labs");
  const base = ruleVersionOf({}).replace(/\+witness_rule@sw2$/, "");
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "algo_labs" }), `${base}+key_level_set:algo_labs+witness_rule@sw2`);
  for (const m of ["all", "record", "smc_ict", "smc_ict_confluence"]) assert.doesNotMatch(ruleVersionOf({ KEY_LEVEL_SET: m }), /algo_labs/, m);
  const e = switchByKey("KEY_LEVEL_SET");
  assert.ok(e.values.includes("algo_labs"));
  assert.equal(e.read("ALGO_LABS"), "algo_labs");
  assert.deepEqual([e.default_value, e.config_value, e.restarts_mode_evidence], ["all", "record", true]);
  assert.match(e.description, /algo_labs/);
  assert.match(e.description, /Bangun, langsung bisa on/);
  assert.match(readFileSync(join(ROOT, "wrangler.jsonc"), "utf8"), /"KEY_LEVEL_SET": "record"/);
  assert.equal(KLS_AL_TP1_MAX_R, 3);
});

test("KLA-2 the pick: the nearest Algo Labs candidate ahead in [TP1_MIN_R, 3R]; under TP1_MIN_R skipped, beyond 3R ignored, behind the entry never", () => {
  const c = klsAlCandidates(KLS_AL, -1);
  const pick = klsAlPick({ dir: -1, entry: SHORT.entry, stop: SHORT.stop, candidates: c, minR: 1 });
  assert.equal(pick.price, below(1.6));
  assert.equal(pick.kind, "tc");
  // A higher floor skips 1.6R: the 2.4R cluster.
  assert.equal(klsAlPick({ dir: -1, entry: SHORT.entry, stop: SHORT.stop, candidates: c, minR: 2 }).price, below(2.4));
  // Only the far ones: the zone's near edge (a short: its high) at 2.8R; the 3.6R cluster is beyond the cap.
  const far = klsAlCandidates({ ...KLS_AL, targets: KLS_AL.targets.slice(3) }, -1);
  const z = klsAlPick({ dir: -1, entry: SHORT.entry, stop: SHORT.stop, candidates: far, minR: 1 });
  assert.deepEqual([z.price, z.kind], [below(2.8), "order_block"]);
  assert.equal(klsAlPick({ dir: -1, entry: SHORT.entry, stop: SHORT.stop, candidates: klsAlCandidates({ ...KLS_AL, targets: KLS_AL.targets.slice(3), zones: [] }, -1), minR: 1 }), null, "3.6R is beyond 3R");
  // A long reads the same list the other way: every candidate is below its entry, so none is ahead.
  assert.equal(klsAlPick({ dir: 1, entry: SHORT.entry, stop: SHORT.entry - RISK, candidates: klsAlCandidates(KLS_AL, 1), minR: 1 }), null);
  // A long takes a zone by its low (its near edge from below).
  const up = { available: true, targets: [], zones: [{ kind: "breaker", side: "supply", low: 110, high: 112 }] };
  assert.deepEqual(klsAlPick({ dir: 1, entry: 100, stop: 95, candidates: klsAlCandidates(up, 1), minR: 1 }), { price: 110, kind: "breaker", r: 2 });
});

test("KLA-3 the plan: TP1 moves, TP2 kept unless at or inside it (then the next Algo Labs candidate, else a projection), rrr recomputed; entry and stop never move; fall-backs stamped no_snapshot | stale | none_in_band", () => {
  const { plan, stamp } = klsAlPlan(SHORT, -1, KLS_AL, { tp1MinR: 1, atrH1: ALL.atr_h1 });
  assert.equal(plan.tp1, below(1.6));
  assert.match(plan.tp1_note, /Algo Labs target confluence/);
  assert.deepEqual([plan.entry, plan.stop, plan.entry_low, plan.entry_high, plan.risk, plan.at_level], [SHORT.entry, SHORT.stop, SHORT.entry_low, SHORT.entry_high, SHORT.risk, SHORT.at_level]);
  // TP2 (3R projection) lies beyond the new TP1: kept.
  assert.deepEqual([plan.tp2, plan.tp2_note], [SHORT.tp2, SHORT.tp2_note]);
  assert.deepEqual(plan.rrr, { tp1: 1.6, tp2: Math.round(Math.abs(SHORT.tp2 - SHORT.entry) / RISK * 100) / 100 });
  assert.deepEqual([stamp.applied, stamp.kind, stamp.al_tp1_r, stamp.fell_back, stamp.reason, stamp.base_tp1_r, stamp.tp2_moved], [true, "tc", 1.6, false, null, 1.21, false]);
  assert.equal(stamp.al_tp1_atr, Math.round(1.6 * RISK / ALL.atr_h1 * 100) / 100);
  assert.equal(plan.zone_types.tp1, null, "the TP1 is no typed key zone");
  assert.doesNotMatch(JSON.stringify(stamp), PRICE_RE);
  // One pick per plan.
  assert.equal(klsAlPlan(plan, -1, { ...KLS_AL, targets: [] }, { tp1MinR: 1 }).plan, plan);
  // TP2 at or inside the new TP1: the next Algo Labs candidate beyond it, else the projection.
  const nearTp2 = { ...SHORT, tp2: below(1.5) };
  const moved = klsAlPlan(nearTp2, -1, KLS_AL, { tp1MinR: 1 });
  assert.deepEqual([moved.plan.tp1, moved.plan.tp2, moved.stamp.tp2_moved], [below(1.6), below(2.4), true]);
  assert.equal(moved.plan.rrr.tp2, 2.4);
  const proj = klsAlPlan(nearTp2, -1, { ...KLS_AL, targets: KLS_AL.targets.slice(0, 2), zones: [] }, { tp1MinR: 1 });
  assert.equal(proj.plan.tp2, Math.round((SHORT.entry - 3 * RISK) * 100) / 100);
  assert.equal(proj.plan.tp2_note, "a projection beyond the first target");
  // Fall-backs: the plan's prices untouched, the reason stamped.
  for (const [input, reason] of [[null, "no_snapshot"], [{ available: false, reason: "stale" }, "stale"], [{ available: false, reason: "no_snapshot" }, "no_snapshot"], [{ ...KLS_AL, targets: KLS_AL.targets.slice(3), zones: [] }, "none_in_band"]]) {
    const fb = klsAlPlan(SHORT, -1, input, { tp1MinR: 1 });
    assert.deepEqual(without(fb.plan, "kls_al"), SHORT, reason);
    assert.deepEqual([fb.stamp.applied, fb.stamp.fell_back, fb.stamp.reason, fb.stamp.al_tp1_r, fb.stamp.base_tp1_r], [false, true, reason, null, 1.21]);
  }
});

test("KLA-4 the strategy under algo_labs: today's set, zones, entry and stop; only TP1 (TP2 where needed) and rrr differ; planForDirection and the agents take the same pick; no snapshot falls back to TP1-KZ", () => {
  const ALG = build("algo_labs", KLS_AL);
  assert.deepEqual(ALG.key_levels, ALL.key_levels, "today's set in force");
  assert.equal(ALG.key_level_set.mode, "algo_labs");
  assert.equal(ALG.key_level_set.algo_labs.available, true);
  for (const k of ["entry", "entry_low", "entry_high", "stop", "risk", "at_level", "entry_note", "stop_note", "opposing_ahead"]) assert.deepEqual(ALG.plan[k], ALL.plan[k], k);
  assert.equal(ALG.plan.tp1, below(1.6));
  assert.notEqual(ALG.plan.rrr.tp1, ALL.plan.rrr.tp1);
  const changed = Object.keys({ ...ALG.plan, ...ALL.plan }).filter((k) => JSON.stringify(ALG.plan[k]) !== JSON.stringify(ALL.plan[k])).sort();
  assert.deepEqual(changed, ["kls_al", "rrr", "tp1", "tp1_note", "zone_types"]);
  // Everything else in the strategy but key_level_set, plan and the plan-reading words is all's.
  for (const k of ["direction", "confidence", "trend", "alignment", "price", "atr_h1", "layers", "vetoes", "cautions", "supports", "setup"]) assert.deepEqual(ALG[k], ALL[k], k);
  // planForDirection (the decision's sides and the agents' base plan): the same pick on each side's own plan.
  for (const opts of [{ keyZone: true }, { keyZone: false }, { keyZone: true, tp1MinR: 1.2 }]) {
    const a = se.planForDirection(ALL, -1, opts), g = se.planForDirection(ALG, -1, opts);
    assert.deepEqual([g.entry, g.stop], [a.entry, a.stop]);
    assert.equal(g.tp1, below(1.6));
    const l = se.planForDirection(ALG, 1, opts), la = se.planForDirection(ALL, 1, opts);
    assert.deepEqual(without(l, "kls_al"), la, "the long has no Algo Labs candidate ahead: TP1-KZ's plan as it is");
    assert.equal(l.kls_al.reason, "none_in_band");
  }
  // No snapshot (the inputs carry none) or a stale one: TP1-KZ's choice, stamped.
  for (const [input, reason] of [[undefined, "no_snapshot"], [{ available: false, reason: "stale", targets: [], zones: [] }, "stale"]]) {
    const s = build("algo_labs", input);
    assert.deepEqual(without(s.plan, "kls_al"), ALL.plan, reason);
    assert.deepEqual([s.plan.kls_al.fell_back, s.plan.kls_al.reason], [true, reason]);
    assert.equal(s.state, ALL.state);
  }
});

test("KLA-5 the agents' plans under algo_labs take the Algo Labs TP1 on their own entry and stop", async () => {
  const { agentContext, agentPlans } = await import("../src/strategy-agents.mjs");
  const ALG = build("algo_labs", KLS_AL);
  const bars = SLIM.m15Bars;
  const plansAll = agentPlans(-1, agentContext({ strategy: ALL, bars, keyZone: true, basePlan: se.planForDirection(ALL, -1, { keyZone: true }) }), {});
  const plansAlg = agentPlans(-1, agentContext({ strategy: ALG, bars, keyZone: true, basePlan: se.planForDirection(ALG, -1, { keyZone: true }) }), {});
  assert.deepEqual(Object.keys(plansAlg).sort(), Object.keys(plansAll).sort());
  assert.ok(Object.keys(plansAlg).length >= 1);
  for (const id of Object.keys(plansAlg)) {
    const a = plansAll[id].plan, g = plansAlg[id].plan;
    assert.deepEqual([g.entry, g.stop], [a.entry, a.stop], id);
    assert.ok(g.kls_al, `${id} carries the stamp`);
    if (g.kls_al.applied) {
      const r = Math.abs(g.tp1 - g.entry) / Math.abs(g.entry - g.stop);
      assert.ok(r >= 1 - 1e-6 && r <= KLS_AL_TP1_MAX_R + 1e-6, `${id}: ${r}R in band`);
    } else assert.equal(g.tp1, a.tp1, `${id}: fell back to its own TP1`);
  }
  // Every other value: the agents' context as before (no klsAl).
  assert.equal("klsAl" in agentContext({ strategy: build("record", KLS_AL), keyZone: true }), false);
  assert.equal("klsAl" in agentContext({ strategy: ALL, keyZone: true }), false);
});

test("KLA-6 all, smc_ict and smc_ict_confluence: byte for byte as before (the Algo Labs input is never read); the decision, the EA signal and Omega unchanged", () => {
  for (const mode of ["all", "smc_ict", "smc_ict_confluence"]) {
    const plain = build(mode), withAl = build(mode, KLS_AL);
    assert.equal(JSON.stringify(withAl), JSON.stringify(plain), `${mode}: the strategy`);
    for (const d of [1, -1]) assert.equal(JSON.stringify(se.planForDirection(withAl, d, { keyZone: true })), JSON.stringify(se.planForDirection(plain, d, { keyZone: true })));
    assert.equal(JSON.stringify(withAl).includes("kls_al"), false);
  }
  const a = run(ALL, { KEY_LEVEL_SET: "all" }), b = run(build("all", KLS_AL), { KEY_LEVEL_SET: "all" });
  for (let i = 0; i < COUNCILS.length; i++) for (const k of ["record", "signal", "omega", "management", "evidence"]) assert.equal(JSON.stringify(b[i][k]), JSON.stringify(a[i][k]), `${k} ${i}`);
});

test("KLA-7 record: today's strategy and decision in force byte for byte; decision.key_level_set.algo_labs stamps each side's Algo Labs TP1 (R and ATR only) beside the shadow arms", () => {
  const REC = build("record", KLS_AL);
  assert.equal(JSON.stringify(without(REC, "key_level_set")), JSON.stringify(ALL), "record: today's strategy");
  assert.equal(REC.key_level_set.algo_labs.available, true);
  for (const d of [1, -1]) assert.equal(JSON.stringify(se.planForDirection(REC, d, { keyZone: true })), JSON.stringify(se.planForDirection(ALL, d, { keyZone: true })), "record: planForDirection as all");
  const all = run(ALL, { KEY_LEVEL_SET: "all" }), rec = run(REC, { KEY_LEVEL_SET: "record" });
  for (let i = 0; i < COUNCILS.length; i++) {
    const { key_level_set: kls, ...rest } = rec[i].record;
    assert.equal(JSON.stringify(rest), JSON.stringify(all[i].record), `council ${i}: only decision.key_level_set is new`);
    for (const k of ["signal", "omega", "management", "evidence"]) assert.equal(JSON.stringify(rec[i][k]), JSON.stringify(all[i][k]), k);
    const s = kls.algo_labs;
    assert.deepEqual([s.mode, s.in_force, s.available, s.reason, s.min_r, s.max_r, s.age_s], ["record", false, true, null, 1, 3, 300]);
    assert.deepEqual([s.short.applied, s.short.kind, s.short.al_tp1_r, s.short.fell_back, s.short.reason], [true, "tc", 1.6, false, null]);
    assert.equal(s.short.base_tp1_r, Math.round(Math.abs(all[i].assessment.guards.short.plan.tp1 - SHORT.entry) / RISK * 100) / 100);
    assert.ok(Number.isFinite(s.short.al_tp1_atr));
    assert.deepEqual([s.long.applied, s.long.fell_back, s.long.reason], [false, true, "none_in_band"]);
    assert.doesNotMatch(JSON.stringify(s), PRICE_RE, "price-free");
    // The existing shadow arm is still there.
    assert.ok(["BUY", "SELL", "WAIT"].includes(kls.stance));
  }
  // No snapshot under record: stamped as no_snapshot on both sides.
  const recNone = run(build("record"), { KEY_LEVEL_SET: "record" })[0].record.key_level_set.algo_labs;
  assert.deepEqual([recNone.available, recNone.reason, recNone.short.reason, recNone.long.reason], [false, "no_snapshot", "no_snapshot", "no_snapshot"]);
  // The stamp's builder alone, and keyLevelSetRecord keeps it only under record and algo_labs.
  const stamp = klsAlRecord({ mode: "record", carry: klsAlCarry(null), sides: {} });
  assert.deepEqual([stamp.long, stamp.short, stamp.reason], [null, null, "no_snapshot"]);
  assert.equal("algo_labs" in keyLevelSetRecord({ mode: "smc_ict", algoLabs: stamp }), false);
  assert.ok("algo_labs" in keyLevelSetRecord({ mode: "algo_labs", algoLabs: stamp }));
});

test("KLA-8 the decision under algo_labs: the guardrail plan's TP1 is the pick (zones, entry, stop as all's); the record stamps it in force; the EA signal and Omega read it through the trade", () => {
  const ALG = build("algo_labs", KLS_AL);
  const all = run(ALL, { KEY_LEVEL_SET: "all" }), alg = run(ALG, { KEY_LEVEL_SET: "algo_labs" });
  const ga = all[0].assessment.guards.short.plan, gg = alg[0].assessment.guards.short.plan;
  assert.deepEqual([gg.entry, gg.stop], [ga.entry, ga.stop]);
  assert.equal(gg.tp1, below(1.6));
  for (let i = 0; i < COUNCILS.length; i++) {
    const r = alg[i].record;
    assert.deepEqual(r.key_levels, all[i].record.key_levels, "the recorded key levels are today's");
    const s = r.key_level_set.algo_labs;
    assert.deepEqual([r.key_level_set.mode, s.in_force, s.short.applied, s.short.al_tp1_r], ["algo_labs", true, true, 1.6]);
    assert.doesNotMatch(JSON.stringify(r.key_level_set), PRICE_RE);
    const t = r.trade, ta = all[i].record.trade;
    if (t && ta) {
      assert.deepEqual([t.entry, t.stop], [ta.entry, ta.stop], `council ${i}: entry and stop as all's`);
      assert.equal(alg[i].signal.entry, all[i].signal.entry);
      assert.equal(alg[i].signal.sl, all[i].signal.sl);
    }
  }
  // A tradable moment of the same capture (two hours earlier, the market open, every room bearish, the squeeze guard off):
  // the council's SELL trades the guardrail plan; its entry and stop are all's, its TP1 the Algo Labs pick (the trade the
  // EA signal and Omega read).
  const now = SLIM.now - 2 * 3600_000, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const bear = (at) => ({ timeframes: ["D1", "H4", "H1", "M15"].map((k) => row(k, -0.8, "SELL", at)).concat([row("NEWS", -0.5, "SELL", at), row("MACRO", -0.5, "SELL", at)]) });
  const tradeOf = (strategy, mode) => {
    const env = { ...BASE_ENV, SQUEEZE_GUARD: "off", KEY_LEVEL_SET: mode };
    const loaded = { inputs: { ...SLIM }, strategy, global: bear(close), correlations: null, regime: "normal-trending" };
    const assessment = de.assess(loaded, { now, env });
    return de.buildDecisionRecord({ key: "k", barClose: close, loaded, assessment, council: answer("SELL"), now, decidedAt: close, env });
  };
  const ta = tradeOf(ALL, "all"), tg = tradeOf(ALG, "algo_labs");
  assert.deepEqual([ta.stance, tg.stance], ["SELL", "SELL"]);
  assert.deepEqual([tg.trade.entry, tg.trade.stop, tg.trade.entry_low, tg.trade.entry_high, tg.trade.tp2], [ta.trade.entry, ta.trade.stop, ta.trade.entry_low, ta.trade.entry_high, ta.trade.tp2]);
  assert.deepEqual([ta.trade.tp1, tg.trade.tp1], [SHORT.tp1, below(1.6)]);
  assert.equal(tg.trade.rrr_all.tp1, 1.6);
  assert.deepEqual(tg.key_levels, ta.key_levels);
  assert.deepEqual([tg.key_level_set.algo_labs.in_force, tg.key_level_set.algo_labs.short.applied], [true, true]);
});

test("KLA-9 the snapshot: v2 carries the nearest target-confluence clusters a side (score, count, kind); the strategy inputs read it under record and algo_labs by the levels' age rule; written when KEY_LEVEL_SET wants it; the records stay price-free", async () => {
  const P = 100;
  const tc = (price, i) => ({ price, side: price > P ? "above" : "below", confluence_score: 1 + i / 10, confluence_count: 1 + (i % 3), primary_kind: "liquidity_pool", sources: ["x"], states: ["intact"] });
  const frame = { available: true, price: P, atr: 1, primary_zones: [{ kind: "order_block", side: "supply", tier: "internal", low: 103, high: 104, sd_confirmed: false }], target_confluence: { above: Array.from({ length: 10 }, (_, i) => tc(P + 1 + i, i)), below: Array.from({ length: 10 }, (_, i) => tc(P - 1 - i, i)) } };
  const targets = alTargetsOf(frame);
  assert.equal(targets.filter((t) => t.side === "above").length, al.AL_LEVELS_TARGETS_PER_SIDE);
  assert.equal(targets.filter((t) => t.side === "below").length, al.AL_LEVELS_TARGETS_PER_SIDE);
  assert.ok(targets.every((t) => Math.abs(t.price - P) <= 8), "the nearest eight a side");
  assert.deepEqual(Object.keys(targets[0]).sort(), ["count", "kind", "price", "score", "side"]);
  const close = Date.UTC(2026, 11, 12, 10, 15);
  const snap = alLevelsSnapshotFrom({ frame5m: frame, barCloseMs: close - M5, now: close - M5 + 8_000 });
  assert.equal(snap.schema, al.AL_LEVELS_SNAPSHOT_SCHEMA);
  assert.equal(snap.targets.length, 16);
  assert.deepEqual(alTargetsOf({ available: false }), []);
  // A v1 snapshot (no targets) is read with none.
  const v1 = { ...snap, schema: al.AL_LEVELS_SCHEMA }; delete v1.targets;
  assert.deepEqual(klsAlInputsOf([v1], close).targets, []);
  // The age rule: at or before the close, at most AL_LEVELS_MAX_AGE_MS; stale and none told apart; never a later one.
  assert.equal(klsAlInputsOf([snap], close).available, true);
  assert.equal(klsAlInputsOf([snap], close).age_ms, M5);
  assert.equal(klsAlInputsOf([{ ...snap, bar_close_ms: close - al.AL_LEVELS_MAX_AGE_MS - M5 }], close).reason, "stale");
  assert.equal(klsAlInputsOf([], close).reason, "no_snapshot");
  assert.equal(klsAlInputsOf([{ ...snap, bar_close_ms: close + M5 }], close).reason, "no_snapshot");
  // Written when KEY_LEVEL_SET wants it, even with the levels surface off; not otherwise.
  const puts = [];
  const kv = { get: async () => null, put: async (k, v) => { puts.push(k); } };
  const write = (env) => al.writeAlLevelsSnapshot(env, snap, { klsWants: klsWantsSnapshot(env) });
  assert.equal(await write({ SIGNAL_CACHE: kv }), "off");
  assert.equal(await write({ SIGNAL_CACHE: kv, KEY_LEVEL_SET: "all" }), "off");
  assert.equal(await write({ SIGNAL_CACHE: kv, KEY_LEVEL_SET: "smc_ict" }), "off");
  for (const m of ["record", "algo_labs"]) assert.equal(await write({ SIGNAL_CACHE: kv, KEY_LEVEL_SET: m }), "written", m);
  assert.equal(await write({ SIGNAL_CACHE: kv, AL_INTEGRATION: "levels=record" }), "written", "the levels surface alone, as before");
  assert.deepEqual([...new Set(puts)], [al.AL_LEVELS_SNAPSHOT_KEY]);
  assert.equal(alLevelsSnapshotWanted({ KEY_LEVEL_SET: " Algo_Labs " }), true);
  assert.equal(alLevelsSnapshotWanted({ KEY_LEVEL_SET: "smc_ict" }), false);
  assert.equal(alLevelsSnapshotWanted({ AL_INTEGRATION: "levels=on" }), true);
  // The view writes it under the same rule.
  assert.match(readFileSync(join(ROOT, "src/algo-labs-view.mjs"), "utf8"), /if \(alLevelsSnapshotWanted\(env\)\) await writeAlLevelsSnapshot\([^\n]*\{ klsWants: klsWantsSnapshot\(env\) \}\);/);
  // The inputs: read only under record and algo_labs; the levels surface's own input untouched (off: absent).
  let reads = 0;
  const kvR = { get: async (k) => { if (k === al.AL_LEVELS_SNAPSHOT_KEY) { reads += 1; return JSON.stringify([snap]); } return null; }, put: async () => {} };
  assert.equal(await readKlsAl({ SIGNAL_CACHE: kvR }, { closeMs: close }), null);
  assert.equal(reads, 0, "all: nothing read");
  for (const m of ["record", "algo_labs"]) {
    const inputs = await se.loadStrategyInputs({ SIGNAL_CACHE: kvR, DB: null, KEY_LEVEL_SET: m, TP1_MIN_R: "1.2" }, { now: close + 5_000, closeMs: close });
    assert.deepEqual([inputs.klsAl.available, inputs.klsAl.age_ms, inputs.klsAl.targets.length, inputs.klsAl.tp1_min_r], [true, M5, 16, 1.2], m);
    assert.equal("alLevels" in inputs, false, "the levels surface stays off");
    assert.equal("klsBars" in inputs, m === "record", "algo_labs builds no SMC/ICT set");
    assert.equal(inputs.modes.keyLevelSet, m);
    const slim = slimInputs(inputs);
    assert.equal("klsAl" in slim, m === "algo_labs", "stored for the replay only under algo_labs");
    assert.equal(slim.modes?.keyLevelSet, m === "algo_labs" ? "algo_labs" : undefined);
    const built = se.buildStrategy({ ...inputs, env: undefined });
    assert.equal(built.key_level_set.algo_labs.tp1_min_r, 1.2, "the owner's floor reaches the pure build through the inputs");
  }
  const allInputs = await se.loadStrategyInputs({ SIGNAL_CACHE: kvR, DB: null }, { now: close + 5_000, closeMs: close });
  assert.equal("klsAl" in allInputs, false);
  // The decision's al_levels stamp keeps its schema and carries no target (records stay as before).
  const stamp = al.alLevelsStamp(al.alLevelsInputsOf(snap, { mode: "record", closeMs: close }), { price: P, atrH1: 1 });
  assert.equal(stamp.schema, al.AL_LEVELS_SCHEMA);
  assert.equal("targets" in stamp, false);
  assert.doesNotMatch(JSON.stringify(stamp), /"(low|high|price)":\s*\d/);
});

// Relative imports of one file (static and dynamic), as test HPM-4 reads them.
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
function relImports(file) {
  const out = [];
  for (const m of readFileSync(file, "utf8").matchAll(IMPORT_RE)) {
    if (!m[1].startsWith(".")) continue;
    const p = normalize(resolve(dirname(file), m[1]));
    const hit = [p, `${p}.mjs`, `${p}.ts`, `${p}.js`].find((c) => existsSync(c) && statSync(c).isFile());
    if (hit) out.push(hit);
  }
  return out;
}

test("KLA-10 isolation and hashes: the pick imports only the snapshot reader and the switch; the decision side reaches no Algo Labs engine, frame or snapshot builder; neither engine hash moves", async () => {
  const src = (f) => normalize(join(ROOT, "src", f));
  assert.deepEqual(relImports(src("kls-algo-labs.mjs")).sort(), [src("al-levels.mjs"), src("key-level-set.mjs")].sort());
  const seen = new Set(), queue = [src("decision-engine.mjs"), src("strategy-engine.mjs"), src("strategy-agents.mjs")];
  while (queue.length) { const f = queue.pop(); if (seen.has(f)) continue; seen.add(f); for (const g of relImports(f)) if (!seen.has(g)) queue.push(g); }
  assert.ok(seen.has(src("kls-algo-labs.mjs")));
  for (const f of ["al-levels-snapshot.mjs", "algo-labs-engine.mjs", "algo-structure-frame.mjs", "algo-labs-view.mjs"]) assert.equal(seen.has(src(f)), false, f);
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "c4460dcd850eb47a3aec264e7772d2e5f5b8773e9ed906ff3c66d16169582d92");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  for (const f of ["ea-signal", "omega-engine", "omega-broker", "position-manager", "limit-council"]) assert.doesNotMatch(readFileSync(src(`${f}.mjs`), "utf8"), /kls-algo-labs|algo_labs/, f);
});

test("KLA-11 the docs: the SSOT KEY_LEVEL_SET section and the CHANGELOG name algo_labs, the record stamp and the owner's words", () => {
  const ssot = readFileSync(join(ROOT, "docs/SSOT.md"), "utf8"), log = readFileSync(join(ROOT, "docs/CHANGELOG.md"), "utf8");
  assert.match(ssot, /KEY_LEVEL_SET algo_labs/);
  assert.match(ssot, /owner 2026-12-12 via the orchestrator drill/);
  assert.match(ssot, /decision\.key_level_set\.algo_labs/);
  // The entry's own day (not the file's first 4000 characters: every later entry would push it out).
  const from = log.indexOf("## 2026-12-12"), next = log.indexOf("\n## ", from + 1);
  const head = from < 0 ? "" : log.slice(from, next < 0 ? undefined : next);
  assert.match(head, /## 2026-12-12/);
  assert.match(head, /algo_labs/);
  assert.match(head, /TP study S1–S3/);
});
