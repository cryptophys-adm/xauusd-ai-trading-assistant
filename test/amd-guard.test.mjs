// PR-RFC2a (xauusd#798, the follow-up to PR-RFC1 #799): AMD_MANIPULATION_GUARD_MODE (RFC1 Cell C) and
// AMD_CORROBORATION_MODE in the Decision Engine's live path (src/amd-guard.mjs, src/amd-guard-metrics.mjs,
// src/decision-engine.mjs assess / buildDecisionRecord), their FS1 rows and their stored-data metrics.
//
// The byte-equality proofs run on the frozen production capture of 2026-11-20 22:00 (test/fixtures/z2-capture-*.mjs,
// D1 strategy_inputs, SELECT only): at its own clock (Friday's close: every council answer is a WAIT) and at 20:45 the
// same day with the room check off (the market open, so the council's SELL trades). Each runs with the capture's own 15m
// AMD reading (MANIPULATION, reclaimed: the rule inactive) and with an unreclaimed-manipulation series scaled to its price
// and ATR (the rule active), and with each GMI footprint verdict, so record is proven equal to off where it matters most.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import { analyzeAmd, amdReading, AMD_DEFAULTS } from "../src/amd-analyzer.mjs";
import { AMD_FOOTPRINT_SIDE } from "../src/amd-inputs.mjs";
import {
  AMD_GUARD_MODES, AMD_GUARD_CHECK, AMD_DISTRIBUTION_AGENT, AMD_GUARD_RULE, amdManipulationGuardMode, amdCorroborationMode, manipulationActive,
  amdGuardCheck, corroborationSides, counterAbsorptionCaution, gateDistributionPlans, amdGuardRecord, amdCorroborationRecord
} from "../src/amd-guard.mjs";
import { amdGuardMetricsOf, readAmdGuardMetrics } from "../src/amd-guard-metrics.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { featureSwitchesPayload, resetFeatureSwitchMemoForTests } from "../src/feature-switch-store.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { datasetFeatures } from "../src/model-dataset.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";
import { replayAmdStructure, generateSeededAmdSmokeBars } from "../scripts/studies/amd/amd-replay.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { AMD_EVIDENCE, seedFs1 } from "./support/nexus-fs1-seed.mjs";

const M15 = 15 * 60_000;
const OFF = Object.freeze({ AMD_MANIPULATION_GUARD_MODE: "off", AMD_CORROBORATION_MODE: "off" });
const RECORD = Object.freeze({ AMD_MANIPULATION_GUARD_MODE: "record", AMD_CORROBORATION_MODE: "record" });
const ON = Object.freeze({ AMD_MANIPULATION_GUARD_MODE: "on", AMD_CORROBORATION_MODE: "on" });
// The deployed AMD_MODE ("record") and the strategy-agents execution off, as zone tests run the engine.
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", MODEL_RATE_LIMIT_RETRY_MS: "0" });

// ---------------------------------------------------------------- the real capture and its variants

const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
const STRATEGY = se.buildStrategy(SLIM);
/** An accumulation, then a sell-side sweep that has not reclaimed (test/amd-analyzer.test.mjs's shape), scaled to the capture. */
function manipulationBars() {
  const k = STRATEGY.atr_h1 / 8, base = STRATEGY.price;
  const bar = (o, h, l, c) => ({ open: base + (o - 2650) * k, high: base + (h - 2650) * k, low: base + (l - 2650) * k, close: base + (c - 2650) * k });
  const acc = Array.from({ length: 40 }, (_, i) => (i === 36 ? bar(2649.5, 2652.3, 2648.8, 2650.5) : i === 37 ? bar(2650.5, 2651.2, 2647.7, 2649.5)
    : i % 2 === 0 ? bar(2649.5, 2652, 2648.5, 2650.5) : bar(2650.5, 2651.5, 2648, 2649.5)));
  return [...acc, bar(2648, 2648.2, 2645.5, 2646)];
}
const MANIP = manipulationBars();
const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const globalAt = (at) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const withFootprint = (slim, status) => {
  if (status === null) return slim;
  const snap = structuredClone(slim.m15Snapshot);
  snap.huds.fabio_amt.fields.footprint_status = status;
  return { ...slim, m15Snapshot: snap };
};
/** The two clocks: the capture's own (the market closed: every answer a WAIT), and 20:45 with the room check off (a SELL trades). */
const CLOCKS = [
  { name: "capture", close: "2026-11-20T22:00:00.000Z", now: SLIM.now, env: {} },
  { name: "open", close: "2026-11-20T20:45:00.000Z", now: Date.parse("2026-11-20T20:45:30Z"), env: { SQUEEZE_GUARD: "off" } }
];
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}: the witnesses lean bearish.`, reasons: ["The witnesses lean bearish."], risks: [], weighed: [] } });
const COUNCILS = [answer("SELL"), answer("BUY"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
const FOOTPRINTS = [null, ...Object.keys(AMD_FOOTPRINT_SIDE), "SELL CONTROL"];

const loadedOf = (clock, { amdBars = null, footprint = null } = {}) => ({
  inputs: { ...withFootprint(SLIM, footprint), ...(amdBars ? { amdBars } : {}) }, strategy: STRATEGY, global: globalAt(clock.close), correlations: null, regime: "normal-trending"
});
const keyOf = (close) => `OANDA:XAUUSD:15:${Date.parse(close) - M15}`;
const EXECUTOR = (price) => ({
  connected: true, received_ms: 0,
  account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: price, ask: price + 0.2, spread_points: 20, atr_value: 6 },
  positions: []
});

/** One decision through the pure path: the assessment, the council's evidence and prompt, the record, the EA signal and Omega's plan. */
function run(clock, mods, env) {
  const loaded = loadedOf(clock, mods);
  const fullEnv = { ...BASE_ENV, ...clock.env, ...env };
  const assessment = de.assess(loaded, { now: clock.now, env: fullEnv });
  const evidence = de.councilEvidence({ barClose: clock.close, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards });
  return COUNCILS.map((council) => {
    const record = de.buildDecisionRecord({ key: keyOf(clock.close), barClose: clock.close, loaded, assessment, council, now: clock.now, decidedAt: clock.close, env: fullEnv });
    const signalNow = Date.parse(clock.close) + 60_000;
    const signal = ea.eaSignalFromDecision({ decision: record, now: signalNow });
    const executor = { ...EXECUTOR(signal.entry || STRATEGY.price), received_ms: signalNow - 2_000 };
    const omega = planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true }, executor, now: signalNow, engineEnabled: true });
    return { assessment, evidence, messages: de.councilMessages(evidence), record, signal, omega, management: ea.managementFields(record) };
  });
}
/** Everything record must leave equal to off: the stance, the trade, the EA signal, Omega, the council's evidence and prompt. */
const BEHAVIOUR = (x) => ({
  stance: x.record.stance, bias: x.record.bias, confidence: x.record.confidence, source: x.record.source, trade: x.record.trade, overruled: x.record.overruled,
  selection: x.record.selection, guardrails: x.record.guardrails, vetoes: x.record.vetoes, strategy_plans: x.record.strategy_plans, amd: x.record.amd ?? null,
  signal: x.signal, management: x.management, omega: x.omega, evidence: x.evidence, messages: x.messages
});

// ---------------------------------------------------------------- the switches

test("AG-1 the switches: off | record | on, code default off, wrangler.jsonc record; FS1 rows in plans, no era, no mode-evidence restart", () => {
  assert.deepEqual(AMD_GUARD_MODES, ["off", "record", "on"]);
  for (const [fn, key] of [[amdManipulationGuardMode, "AMD_MANIPULATION_GUARD_MODE"], [amdCorroborationMode, "AMD_CORROBORATION_MODE"]]) {
    assert.equal(fn({}), "off");
    assert.equal(fn({ [key]: " On " }), "on");
    assert.equal(fn({ [key]: "RECORD" }), "record");
    assert.equal(fn({ [key]: "bogus" }), "off");
    const e = switchByKey(key);
    assert.deepEqual([e.group, e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.emergency_stop, e.read_only, e.write], ["plans", "off", "record", false, false, false, false, "feature-switch"]);
    assert.deepEqual([...e.values], ["on", "record", "off"]);
    for (const raw of [undefined, null, "", "on", "record", "off", " ON ", "x"]) assert.equal(readSwitch(e, raw), fn(raw === undefined ? {} : { [key]: raw }), `${key} ${JSON.stringify(raw)}`);
  }
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(w, /"AMD_MANIPULATION_GUARD_MODE": "record"/);
  assert.match(w, /"AMD_CORROBORATION_MODE": "record"/);
  assert.equal(AMD_GUARD_RULE.verdict, "hold", "RFC1's verdict for C: on waits for the owner and the live record");
});

// ---------------------------------------------------------------- the rule is Cell C exactly

test("AG-2 the rule is RFC1 Cell C: MANIPULATION with the sweep not reclaimed, either direction, on the raw analysis and its summary alike", () => {
  const raw = analyzeAmd(MANIP, { atr1h: STRATEGY.atr_h1 });
  assert.deepEqual([raw.state, raw.direction, raw.manipulation.reclaimed], ["MANIPULATION", 1, false]);
  assert.equal(manipulationActive(raw), true);
  assert.equal(manipulationActive(amdReading(raw)), true, "the price-free summary reads the same");
  const own = analyzeAmd(SLIM.m15Bars, { atr1h: STRATEGY.atr_h1 });
  assert.deepEqual([own.state, own.manipulation.reclaimed], ["MANIPULATION", true], "the capture's own bars: a reclaimed manipulation");
  assert.equal(manipulationActive(own), false);
  for (const a of [null, undefined, {}, { state: "DISTRIBUTION", manipulation: { reclaimed: true } }, { state: "INVALIDATED", manipulation: { reclaimed: false } }, { state: "ACCUMULATION" }, { state: "NONE" }, { state: "EXPIRED" }, { state: "INSUFFICIENT_DATA" }]) {
    assert.equal(manipulationActive(a), false, JSON.stringify(a));
  }
  assert.equal(manipulationActive({ state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } }), true, "either direction");
  assert.equal(manipulationActive({ state: "MANIPULATION", direction: -1, reclaimed: false }), true);
  // The replay's own definition (scripts/studies/rfc1/rfc1-replay.mjs manipActive: r.state === "MANIPULATION" && !r.reclaimed)
  // over the AMD structure replay's readings: the same answer on every bar.
  const timed = MANIP.map((b, i) => ({ ...b, open_time: new Date(Date.parse(SLIM.m15Bars[0].open_time) + i * M15).toISOString(), close_time: new Date(Date.parse(SLIM.m15Bars[0].open_time) + (i + 1) * M15).toISOString() }));
  const readings = [...replayAmdStructure(generateSeededAmdSmokeBars(14), [], {}), ...replayAmdStructure(timed, [], {})];
  assert.ok(readings.length > 100);
  assert.equal(manipulationActive(readings.at(-1)), true, "the replay reads the scaled series' last bar as active, as the live analysis does");
  const replayActive = (r) => Boolean(r && r.state === "MANIPULATION" && !r.reclaimed);
  for (const r of readings) assert.equal(manipulationActive(r), replayActive(r), `bar ${r.bar_idx}`);
  assert.ok(readings.some(replayActive), "the smoke series has active bars");
  // The check's words name no price.
  const c = amdGuardCheck(raw);
  assert.deepEqual([c.id, c.pass], [AMD_GUARD_CHECK, false]);
  assert.doesNotMatch(c.detail, PRICE_LIKE);
  assert.equal(amdGuardCheck(own).pass, true);
  assert.equal(amdGuardCheck(null).pass, true, "an unreadable analysis never blocks");
  assert.equal(AMD_DEFAULTS.reclaimMaxBars, 6);
});

// ---------------------------------------------------------------- record is byte-equal to off

test("AG-3 record leaves the stance, the trade, the EA signal, Omega and the council's evidence byte-equal to off on the real capture (rule inactive and active, every footprint)", () => {
  let traded = 0, wouldBlock = 0, cautioned = 0;
  for (const clock of CLOCKS) {
    for (const amdBars of [null, MANIP]) {
      for (const footprint of FOOTPRINTS) {
        const mods = { amdBars, footprint };
        const off = run(clock, mods, OFF), unset = run(clock, mods, {}), rec = run(clock, mods, RECORD);
        for (let i = 0; i < COUNCILS.length; i++) {
          const label = `${clock.name} ${amdBars ? "active" : "inactive"} ${footprint} ${COUNCILS[i].answer?.stance ?? "fallback"}`;
          assert.equal(JSON.stringify(BEHAVIOUR(rec[i])), JSON.stringify(BEHAVIOUR(off[i])), label);
          // Off is today's engine: no new key on the record or the assessment, the record byte for byte as with the switches unset.
          assert.equal(JSON.stringify(off[i].record), JSON.stringify(unset[i].record), `${label}: off is unset`);
          for (const k of ["amd_guard", "amd_corroboration"]) { assert.equal(k in off[i].record, false); assert.equal(k in off[i].assessment, false); }
          // Record: only its stamps and the recorded caution are new.
          const { amd_guard: g, amd_corroboration: c, cautions, ...restRec } = rec[i].record;
          const { cautions: offCautions, ...restOff } = off[i].record;
          assert.equal(JSON.stringify(restRec), JSON.stringify(restOff), `${label}: nothing else moved`);
          assert.deepEqual(cautions, [...new Set([...offCautions, ...c.cautions])], `${label}: the caution joins the recorded cautions`);
          assert.equal(g.mode, "record");
          assert.equal(g.active, Boolean(amdBars), label);
          assert.equal(g.applied, false);
          assert.equal(g.would_block, Boolean(amdBars) && ["BUY", "SELL"].includes(rec[i].record.stance), label);
          const fpSide = footprint ? AMD_FOOTPRINT_SIDE[footprint] ?? 0 : 0;
          assert.equal(c.gmi_absorption, fpSide, label);
          assert.equal(c.cautions.length, fpSide ? 1 : 0, label);
          // The council never sees record's caution.
          for (const side of ["long", "short"]) assert.ok(!rec[i].evidence[side].cautions.some((t) => /Counter-absorption/.test(t)), label);
          for (const x of [g, c]) assert.doesNotMatch(JSON.stringify(x), PRICE_LIKE, `${label}: price-free`);
          if (rec[i].record.trade) traded++;
          if (g.would_block) wouldBlock++;
          if (c.cautions.length) cautioned++;
        }
      }
    }
  }
  assert.ok(traded > 0, "some decisions trade (the open clock's SELL)");
  assert.ok(wouldBlock > 0, "record's counterfactual block is exercised on a traded decision");
  assert.ok(cautioned > 0);
});

test("AG-4 record through runDecisionEngine (the fallback council, a sqlite D1): the stored decision equals off's but for its stamps", async () => {
  const stored = async (env, amdBars) => {
    de.resetDecisionSchemaCacheForTests();
    const clock = CLOCKS[1];
    const r = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { throw new Error("model down"); } }, ...BASE_ENV, ...clock.env, ...env };
    await r.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    await de.runDecisionEngine(r, { barClose: clock.close, now: clock.now, clock: () => clock.now + 5_000, loaded: loadedOf(clock, { amdBars, footprint: "BULL SQUEEZE" }) });
    return JSON.parse(r.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  };
  for (const amdBars of [null, MANIP]) {
    const off = await stored(OFF, amdBars), rec = await stored(RECORD, amdBars);
    const strip = ({ amd_guard, amd_corroboration, cautions, ...rest }) => rest;
    assert.equal(JSON.stringify(strip(rec)), JSON.stringify(strip(off)));
    assert.equal(rec.amd_guard.active, Boolean(amdBars));
    assert.equal(rec.amd_corroboration.short.counter_absorption, true, "a bullish squeeze counters a SELL");
    assert.equal(rec.amd_corroboration.long.corroborated, true);
    assert.ok(rec.cautions.includes("Counter-absorption: the 15m GMI footprint reads BULL SQUEEZE against a SELL (opposite-side absorption; AMD corroboration)"));
    assert.equal("amd_guard" in off, false);
  }
});

// ---------------------------------------------------------------- on

test("AG-5 guard on: while the rule is active both sides fail amd_manipulation_active, a BUY or SELL is WAIT with that reason, the EA has no side; inactive it changes nothing", () => {
  const clock = CLOCKS[1];
  const offActive = run(clock, { amdBars: MANIP }, OFF), onActive = run(clock, { amdBars: MANIP }, { AMD_MANIPULATION_GUARD_MODE: "on" });
  const sell = 0;
  assert.ok(offActive[sell].record.trade, "off: the SELL trades");
  const held = onActive[sell];
  assert.equal(held.record.stance, "WAIT");
  assert.equal(held.record.trade, null);
  assert.deepEqual(held.record.overruled.failed.map((f) => f.check), [AMD_GUARD_CHECK]);
  assert.equal(held.record.overruled.wanted, "SELL");
  for (const side of ["long", "short"]) {
    assert.equal(held.record.guardrails[side].allowed, false);
    assert.deepEqual(held.record.guardrails[side].checks.at(-1), amdGuardCheck(analyzeAmd(MANIP, { atr1h: STRATEGY.atr_h1 })));
    assert.equal(held.evidence[side].allowed, false, "the council sees the side closed");
  }
  assert.deepEqual([held.record.amd_guard.would_block, held.record.amd_guard.applied, held.record.amd_guard.side, held.record.amd_guard.reason], [true, true, "SELL", AMD_GUARD_CHECK]);
  assert.match(held.record.summary, /was held back \(the AMD phase reads MANIPULATION/);
  // The model's features keep their set (as room_liquidity): the block shows in g_<side>_allowed only.
  assert.deepEqual(Object.keys(datasetFeatures(held.record)).filter((k) => /amd/.test(k)), []);
  assert.deepEqual(Object.keys(datasetFeatures(held.record)).filter((k) => /^g_/.test(k)).sort(), Object.keys(datasetFeatures(offActive[2].record)).filter((k) => /^g_/.test(k)).sort(), "the guardrail features of off's WAIT");
  assert.equal(datasetFeatures(held.record).g_short_allowed, 0);
  assert.equal(held.signal.side, "NONE", "no new entry");
  assert.deepEqual(held.omega.intents.filter((x) => x.kind === "open"), []);
  // Inactive (the capture's own reclaimed manipulation): the check passes and the decision is off's.
  const offIn = run(clock, {}, OFF), onIn = run(clock, {}, { AMD_MANIPULATION_GUARD_MODE: "on" });
  for (let i = 0; i < COUNCILS.length; i++) {
    for (const k of ["stance", "trade", "overruled"]) assert.deepEqual(onIn[i].record[k], offIn[i].record[k], k);
    assert.deepEqual(onIn[i].signal, offIn[i].signal);
    assert.deepEqual(onIn[i].record.guardrails.short.checks.at(-1), { id: AMD_GUARD_CHECK, pass: true, detail: "the AMD phase is not an unreclaimed manipulation" });
  }
});

test("AG-6 corroboration on: the counter-absorption caution reaches the council on its side; same side corroborates; never a block", () => {
  const clock = CLOCKS[1];
  const off = run(clock, { footprint: "BULL SQUEEZE" }, OFF), on = run(clock, { footprint: "BULL SQUEEZE" }, { AMD_CORROBORATION_MODE: "on" });
  const caution = "Counter-absorption: the 15m GMI footprint reads BULL SQUEEZE against a SELL (opposite-side absorption; AMD corroboration)";
  assert.ok(on[0].evidence.short.cautions.includes(caution));
  assert.ok(!on[0].evidence.long.cautions.some((t) => /Counter-absorption/.test(t)));
  assert.deepEqual(on[0].record.stance, off[0].record.stance, "a caution, not a block: the stub council's SELL still trades");
  assert.ok(on[0].record.trade);
  const c = on[0].record.amd_corroboration;
  assert.deepEqual([c.mode, c.side, c.corroborated, c.counter_absorption, c.would_block, c.footprint_status], ["on", "SELL", false, true, true, "BULL SQUEEZE"]);
  assert.deepEqual(c.long, { corroborated: true, sources: ["gmi_absorption"], counter_absorption: false });
  assert.equal(on[0].record.cautions.filter((t) => t === caution).length, 1, "recorded once");
  // A bearish footprint corroborates the SELL.
  const bear = run(clock, { footprint: "SELL WALL LIMIT" }, { AMD_CORROBORATION_MODE: "on" })[0].record.amd_corroboration;
  assert.deepEqual([bear.corroborated, bear.counter_absorption, bear.would_block], [true, false, false]);
});

test("AG-7 the Distribution-phase confirmation: amd_distribution_15r keeps its plan only on a corroborated side in on; record and off never touch the plans", () => {
  const plans = { zone_pullback: { status: "live", plan: { entry: 1 } }, [AMD_DISTRIBUTION_AGENT]: { status: "shadow", plan: { entry: 2 } } };
  const yes = { corroborated: true }, no = { corroborated: false };
  assert.equal(gateDistributionPlans(plans, no, "record").plans, plans);
  assert.equal(gateDistributionPlans(plans, no, "off").plans, plans);
  assert.equal(gateDistributionPlans(plans, yes, "on").plans, plans);
  const dropped = gateDistributionPlans(plans, no, "on");
  assert.deepEqual([Object.keys(dropped.plans), dropped.dropped], [["zone_pullback"], AMD_DISTRIBUTION_AGENT]);
  assert.ok(plans[AMD_DISTRIBUTION_AGENT], "the input is not mutated");
  assert.equal(gateDistributionPlans({ zone_pullback: plans.zone_pullback }, no, "on").dropped, null);
  // The record's split: corroborated / uncorroborated per side, and the sides on dropped it on.
  const rec = amdCorroborationRecord({ mode: "record", corroboration: { gmi_absorption: 0, lens_b_sweep: 1 }, stance: "BUY", distribution: { long: true, short: true } });
  assert.deepEqual(rec.distribution_15r, { long: "corroborated", short: "uncorroborated" });
  assert.deepEqual(rec.long.sources, ["lens_b_sweep"]);
  const on = amdCorroborationRecord({ mode: "on", corroboration: { gmi_absorption: 0, lens_b_sweep: 1 }, stance: "WAIT", distribution: { long: true, short: false }, dropped: ["short"] });
  assert.deepEqual([on.distribution_15r, on.dropped_15r, on.side, on.corroborated, on.would_block], [{ long: "corroborated", short: "uncorroborated" }, ["short"], null, null, false]);
});

test("AG-8 the per-side corroboration: either input on the side corroborates; only the GMI footprint against the side is counter-absorption", () => {
  assert.deepEqual(corroborationSides({ gmi_absorption: 1, lens_b_sweep: -1 }), {
    long: { corroborated: true, sources: ["gmi_absorption"], counter_absorption: false },
    short: { corroborated: true, sources: ["lens_b_sweep"], counter_absorption: true }
  });
  assert.deepEqual(corroborationSides(null), { long: { corroborated: false, sources: [], counter_absorption: false }, short: { corroborated: false, sources: [], counter_absorption: false } });
  assert.equal(counterAbsorptionCaution(1, corroborationSides({ gmi_absorption: -1 }), "bear squeeze"), "Counter-absorption: the 15m GMI footprint reads BEAR SQUEEZE against a BUY (opposite-side absorption; AMD corroboration)");
  assert.equal(counterAbsorptionCaution(1, corroborationSides({ gmi_absorption: 1 }), "BULL SQUEEZE"), null);
  // The guard's record: would_block only for a BUY or SELL; on only when decide() named the check.
  const active = { state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } };
  assert.equal(amdGuardRecord({ mode: "record", analysis: active, stance: "WAIT" }).would_block, false);
  assert.deepEqual(amdGuardRecord({ mode: "record", analysis: active, stance: "BUY" }), { version: "cryptophys.amd-guard.v1", mode: "record", rule: "C", reason: AMD_GUARD_CHECK, state: "MANIPULATION", direction: -1, reclaimed: false, active: true, analyzed: true, would_block: true, applied: false, side: "BUY" });
  const on = amdGuardRecord({ mode: "on", analysis: active, stance: "WAIT", overruled: { by: "guardrail", wanted: "SELL", failed: [{ check: "room" }, { check: AMD_GUARD_CHECK }] } });
  assert.deepEqual([on.would_block, on.applied, on.side], [true, true, "SELL"]);
  assert.equal(amdGuardRecord({ mode: "on", analysis: active, stance: "WAIT" }).would_block, false, "a council WAIT: nothing held");
  assert.deepEqual([amdGuardRecord({ mode: "record", analysis: null }).analyzed, amdGuardRecord({ mode: "record", analysis: null }).active], [false, false]);
});

// ---------------------------------------------------------------- the metrics

test("AG-9 the metrics from stored data: saved R / missed R / R per trade from the stored RFC1-comparable outcome; corroborated, uncorroborated and counter-absorption counts; read only; unreadable is null", async () => {
  const seed = await seedFs1();
  const row = (k) => seed.owner.switches.find((r) => r.key === k);
  assert.deepEqual(row("AMD_MANIPULATION_GUARD_MODE").amd_metrics, { days: 30, outcome: "rfc1_cell_c_own_net", decisions: 5, active: 4, would_block: 3, applied: 0, scored: 2, unscored: 1, saved_r: 1, missed_r: 1.6, net_r: -0.6, per_trade_r: 0.3, last_at: "2026-11-25T03:25:00.000Z" });
  assert.deepEqual(row("AMD_CORROBORATION_MODE").amd_metrics, { days: 30, outcome: "rfc1_cell_c_own_net", decisions: 5, traded: 4, corroborated_count: 2, uncorroborated_count: 2, counter_absorption_caution: 3, would_block: 1, scored: 1, unscored: 0, saved_r: 1, missed_r: 0, net_r: 1, per_trade_r: -1, distribution_15r: { corroborated: 1, uncorroborated: 2 }, last_at: "2026-11-25T03:25:00.000Z" });
  assert.equal(AMD_EVIDENCE.length, 5);
  for (const k of ["AMD_MANIPULATION_GUARD_MODE", "AMD_CORROBORATION_MODE"]) { const { last_at, ...counts } = row(k).amd_metrics; assert.doesNotMatch(JSON.stringify(counts), PRICE_LIKE); }
  // The pure rule: on's held decisions count as applied, never in the R; an open ledger row is unscored.
  const m = amdGuardMetricsOf([
    { bar_close: "b", guard: JSON.stringify({ active: true, would_block: true, applied: true }) },
    { bar_close: "a", guard: { active: true, would_block: true, applied: false }, outcome: JSON.stringify({ status: "closed", net_r: -2 }) },
    { guard: { active: true, would_block: true }, outcome: { status: "open", net_r: null } },
    { guard: "not json" }, { corroboration: null }
  ]);
  assert.deepEqual([m.guard.decisions, m.guard.applied, m.guard.would_block, m.guard.saved_r, m.guard.missed_r, m.guard.unscored, m.guard.per_trade_r, m.guard.last_at], [3, 1, 2, 2, 0, 1, -2, "b"]);
  assert.deepEqual(amdGuardMetricsOf(null).guard.decisions, 0);
  // Read only: no write reaches the store; a store without the tables, or none, reads null.
  const db = d1();
  const writes = [];
  const spy = { prepare: (sql) => { if (!/^\s*SELECT/i.test(sql)) writes.push(sql); return db.prepare(sql); } };
  assert.equal(await readAmdGuardMetrics({ DB: spy }, { now: Date.parse("2026-11-25T03:40:00Z") }), null, "no engine_decisions table: null");
  assert.deepEqual(writes, []);
  assert.equal(await readAmdGuardMetrics({}), null);
  // A would-block decision the step has not scored yet: unscored.
  de.resetDecisionSchemaCacheForTests();
  await de.ensureDecisionSchema(db);
  db.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES ('k', '2026-11-25T03:00:00.000Z', 'x', 'BUY', 0.5, 'council', ?)").run(JSON.stringify({ amd_guard: amdGuardRecord({ mode: "record", analysis: { state: "MANIPULATION", manipulation: { reclaimed: false } }, stance: "BUY" }) }));
  const read = await readAmdGuardMetrics({ DB: db }, { now: Date.parse("2026-11-25T03:40:00Z") });
  assert.deepEqual([read.guard.would_block, read.guard.unscored, read.guard.scored, read.corroboration.decisions], [1, 1, 0, 0]);
  assert.equal((await readAmdGuardMetrics({ DB: db }, { now: Date.parse("2026-12-30T00:00:00Z") })).guard.decisions, 0, "outside the 30 days");
});

test("AG-10 the GET rows carry amd_metrics (null when the store is unreadable); no other row does", async () => {
  resetFeatureSwitchMemoForTests();
  const p = await featureSwitchesPayload({ SIGNAL_CACHE: kv() }, { now: Date.parse("2026-11-25T03:40:00Z") });
  for (const r of p.switches) {
    if (r.key === "AMD_MANIPULATION_GUARD_MODE" || r.key === "AMD_CORROBORATION_MODE") assert.equal(r.amd_metrics, null, r.key);
    else assert.equal("amd_metrics" in r, false, r.key);
  }
});

// ---------------------------------------------------------------- the hashes

test("AG-11 hash impact: none; ENGINE_CODE_HASH 48fa04d7… (RFC2c's min_entry_rrr_by_mode moved it from 3973a408…) and ENGINE_BEHAVIOUR_HASH 88a589e8…, no ENGINE_CODE module reads the AMD switches, neither is an era switch", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "48fa04d7903fe81d23f5008964b6fbda1780c8dba0420bd8d40b9d5c6d0c5296");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  assert.ok(!/amd_guard|amd-guard|AMD_MANIPULATION_GUARD_MODE|AMD_CORROBORATION_MODE|amd_corroboration/.test(engineCodeSource()));
  assert.equal("amd-guard" in ENGINE_CODE, false);
  assert.doesNotMatch(readFileSync(new URL("../src/ea-signal.mjs", import.meta.url), "utf8"), /amd/i, "the EA signal is unchanged: no AMD read");
  assert.ok(!ERA_SWITCHES.some((s) => /amd/i.test(s)));
});

// ---------------------------------------------------------------- the outcome step: RFC1's scoring, live

import { cellCOutcome, amdOutcomeStep, AMD_OUTCOME_RULE, AMD_OUTCOME_FINAL, AMD_OUTCOME_LOOKBACK_MS } from "../src/amd-guard-step.mjs";
import { RFC1_RULES, signalOf } from "../scripts/studies/rfc1/rfc1-replay.mjs";
import { evaluateSignals } from "../scripts/studies/amd/amd-structure-replay.mjs";
import { runQuantExperiment } from "../scripts/quant-replay-cli.mjs";
import { DEFAULT_REALISTIC_COST_MODEL } from "../src/quant-cost-model.mjs";
import { FILL_WINDOW_MS } from "../src/signal-ledger.mjs";
import { amdGuardPart, amdCorroborationPart, amdOutcomePart, decisionPart, GATING_FS1_CONTROLS } from "../src/gating-view.mjs";

const SMOKE = generateSeededAmdSmokeBars(14);
/** Decisions on the smoke series: at every 25th bar a BUY and a SELL plan of 1 ATR risk and 1.5 R to TP. */
function smokeDecisions() {
  const out = [];
  for (let i = 60; i < SMOKE.length - 40; i += 25) {
    const c = SMOKE[i].close, atr = 3;
    for (const side of ["BUY", "SELL"]) {
      const dir = side === "BUY" ? 1 : -1, entry = c - dir * 0.3;
      out.push({ stance: side, bar_close: SMOKE[i].close_time, trade: { side, entry, stop: entry - dir * atr, tp: entry + dir * 1.5 * atr } });
    }
  }
  return out;
}

test("AG-12 the outcome is RFC1 Cell C's scoring: signalOf, evaluateSignals without the one-per-side rule and the realistic costs give the same net R per decision", async () => {
  assert.equal(AMD_OUTCOME_RULE.lots, RFC1_RULES.lots);
  assert.equal(AMD_OUTCOME_RULE.cost_model, DEFAULT_REALISTIC_COST_MODEL.id);
  assert.equal(AMD_OUTCOME_RULE.fill_window_ms, FILL_WINDOW_MS);
  const now = Date.parse(SMOKE.at(-1).close_time);
  const ds = smokeDecisions();
  const signals = ds.map((d) => signalOf({ side: d.trade.side, entry: d.trade.entry, stop: d.trade.stop, tp: d.trade.tp, opened_ms: Date.parse(d.bar_close), key: `${d.bar_close}|${d.stance}` }));
  const ev = evaluateSignals(signals, SMOKE, now, { dedupe: false });
  const exp = await runQuantExperiment({ bars: SMOKE, trades: ev.trades, timeframe: "M15", asOfMs: now, strategyId: "ag12", costModel: DEFAULT_REALISTIC_COST_MODEL, stressMultipliers: [1] });
  const rfc1 = new Map(exp.trades.map((t, i) => [ev.trades[i].sig.key, t.net_r]));
  assert.ok(rfc1.size >= 10, `${rfc1.size} closed`);
  let closed = 0;
  for (const d of ds) {
    const o = cellCOutcome(d, SMOKE, { now });
    const want = rfc1.get(`${d.bar_close}|${d.stance}`);
    if (want === undefined) { assert.notEqual(o.status, "closed"); continue; }
    closed++;
    assert.equal(o.status, "closed");
    assert.ok(Math.abs(o.net_r - want) <= 0.005 + 1e-9, `${d.bar_close} ${d.stance}: ${o.net_r} vs RFC1 ${want}`);
    assert.ok(o.net_r < o.gross_r, "net of costs");
  }
  assert.equal(closed, rfc1.size);
  // A disordered plan is no signal (RFC1's signalOf drops it); a WAIT has nothing to score.
  assert.equal(cellCOutcome({ stance: "BUY", bar_close: SMOKE[70].close_time, trade: { side: "BUY", entry: 10, stop: 11, tp: 12 } }, SMOKE, { now }), null);
  assert.equal(cellCOutcome({ stance: "WAIT", bar_close: SMOKE[70].close_time, trade: null }, SMOKE, { now }), null);
});

test("AG-13 the 5-minute step: scores only the counterfactual blocks, writes amd_outcome until final, never again; off reads nothing; the metrics read it", async () => {
  const now = Date.parse(SMOKE.at(-1).close_time);
  const ds = smokeDecisions().filter((d) => Date.parse(d.bar_close) >= now - AMD_OUTCOME_LOOKBACK_MS).slice(0, 6);
  assert.equal(ds.length, 6);
  const db = d1();
  de.resetDecisionSchemaCacheForTests();
  await de.ensureDecisionSchema(db);
  const active = { state: "MANIPULATION", direction: 1, manipulation: { reclaimed: false } };
  ds.forEach((d, i) => {
    const key = `OANDA:XAUUSD:15:${Date.parse(d.bar_close) - M15}:${i}`;
    const json = { ...d, decision_key: key, amd_guard: amdGuardRecord({ mode: "record", analysis: i < 4 ? active : null, stance: d.stance }) };
    db.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, 0.6, 'council', ?)").run(key, d.bar_close, d.bar_close, d.stance, JSON.stringify(json));
  });
  assert.deepEqual(await amdOutcomeStep({ DB: db }, { now, bars: SMOKE }), { status: "off" });
  const env = { DB: db, ...RECORD };
  const first = await amdOutcomeStep(env, { now, bars: SMOKE });
  assert.equal(first.status, "written");
  assert.equal(first.decisions.length, 4, "the four would-block decisions only");
  const stored = db.raw.prepare("SELECT json_extract(decision_json, '$.amd_outcome') AS o FROM engine_decisions ORDER BY rowid").all().map((r) => (r.o ? JSON.parse(r.o) : null));
  assert.deepEqual(stored.slice(4), [null, null]);
  for (const o of stored.slice(0, 4)) { assert.equal(o.rule, AMD_OUTCOME_RULE.id); assert.ok(AMD_OUTCOME_FINAL.includes(o.status) || ["open", "pending"].includes(o.status)); }
  const again = await amdOutcomeStep(env, { now, bars: SMOKE });
  assert.ok(["unchanged", "idle"].includes(again.status), "a final outcome is never rewritten");
  const m = await readAmdGuardMetrics({ DB: db }, { now });
  const closed = stored.slice(0, 4).filter((o) => o.status === "closed").map((o) => o.net_r);
  assert.equal(m.guard.scored, closed.length);
  assert.equal(m.outcome, "rfc1_cell_c_own_net");
  assert.ok(Math.abs(m.guard.per_trade_r - Math.round((closed.reduce((a, r) => a + r, 0) / closed.length) * 100) / 100) < 1e-9);
  assert.ok(Math.abs(m.guard.net_r - Math.round(-closed.reduce((a, r) => a + r, 0) * 100) / 100) < 0.011, "net_r = saved - missed = minus the blocked decisions' own sum");
  for (const o of stored.slice(0, 4)) assert.doesNotMatch(JSON.stringify(o), PRICE_LIKE);
});

test("AG-14 the Gating view: both switches are its FS1 controls; the decision's AMD stamps pass price-free, null when absent", () => {
  // PR-G2.1 appends its five rows after the pair; the pair stays together.
  const amdAt = GATING_FS1_CONTROLS.indexOf("AMD_MANIPULATION_GUARD_MODE");
  assert.deepEqual(GATING_FS1_CONTROLS.slice(amdAt, amdAt + 2), ["AMD_MANIPULATION_GUARD_MODE", "AMD_CORROBORATION_MODE"]);
  const g = amdGuardRecord({ mode: "on", analysis: { state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } }, stance: "WAIT", overruled: { wanted: "BUY", failed: [{ check: AMD_GUARD_CHECK }] } });
  assert.deepEqual(amdGuardPart(g), { mode: "on", state: "MANIPULATION", direction: -1, reclaimed: false, active: true, analyzed: true, would_block: true, applied: true, side: "BUY", reason: AMD_GUARD_CHECK });
  const c = amdCorroborationRecord({ mode: "record", corroboration: { gmi_absorption: -1, lens_b_sweep: 1 }, footprintStatus: "SELL WALL LIMIT", stance: "BUY", distribution: { long: true, short: false } });
  const part = amdCorroborationPart(c);
  assert.deepEqual([part.side, part.corroborated, part.counter_absorption, part.would_block, part.long.sources, part.distribution_15r.long], ["BUY", true, true, true, ["lens_b_sweep"], "corroborated"]);
  assert.deepEqual(amdOutcomePart({ rule: "rfc1_cell_c_own_net", status: "closed", net_r: -0.8, gross_r: -0.7 }), { rule: "rfc1_cell_c_own_net", status: "closed", net_r: -0.8 });
  for (const f of [amdGuardPart, amdCorroborationPart, amdOutcomePart]) for (const x of [null, undefined, 3, "x"]) assert.equal(f(x), null);
  const d = decisionPart({ decision_key: "OANDA:XAUUSD:15:1", bar_close: "2026-12-02T08:45:00.000Z", stance: "WAIT", amd_guard: g, amd_corroboration: c, amd_outcome: { status: "open", net_r: null } }, { now: Date.parse("2026-12-02T08:50:00Z") });
  assert.deepEqual([d.amd_guard.applied, d.amd_corroboration.counter_absorption, d.amd_outcome.status], [true, true, "open"]);
  assert.doesNotMatch(JSON.stringify({ g: d.amd_guard, c: d.amd_corroboration, o: d.amd_outcome }), PRICE_LIKE);
  assert.deepEqual([decisionPart({ decision_key: "k", stance: "WAIT" }).amd_guard, decisionPart({ decision_key: "k" }).amd_outcome], [null, null]);
});
