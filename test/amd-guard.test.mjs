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

test("AG-11 hash impact: none; ENGINE_CODE_HASH c4460dcd… (TP_PARTIAL_1R moved it from e240305d…; 3b-3 moved it from c64e19de…; 3b-0 moved it from 240d311c…; LF-CONF's limit_first_conf moved it from dfea2283…; CGE2's RANGE_CELL_GATE trend moved it from 21cd5981…) and ENGINE_BEHAVIOUR_HASH 88a589e8…, no ENGINE_CODE module reads the AMD switches, neither is an era switch", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "c4460dcd850eb47a3aec264e7772d2e5f5b8773e9ed906ff3c66d16169582d92");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  assert.ok(!/amd_guard|amd-guard|AMD_MANIPULATION_GUARD_MODE|AMD_CORROBORATION_MODE|amd_corroboration/.test(engineCodeSource()));
  assert.equal("amd-guard" in ENGINE_CODE, false);
  assert.doesNotMatch(readFileSync(new URL("../src/ea-signal.mjs", import.meta.url), "utf8"), /amd/i, "the EA signal is unchanged: no AMD read");
  assert.ok(!ERA_SWITCHES.some((s) => /amd/i.test(s)));
});

// ---------------------------------------------------------------- the outcome step: RFC1's scoring, live

import { cellCOutcome, amdOutcomeStep, amdSideOutcomes, AMD_OUTCOME_RULE, AMD_OUTCOME_FINAL, AMD_OUTCOME_LOOKBACK_MS } from "../src/amd-guard-step.mjs";
import { AMD_GUARD_SCOPES, amdGuardScope, amdGuardRuleVersion, amdGuardSideChecks, amdCleanSides } from "../src/amd-guard.mjs";
import { AMD_ON_CLEAN_LABEL } from "../src/amd-guard-metrics.mjs";
import { ZONE_TREND_LEAN } from "../src/zone-types.mjs";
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
  // "on" also carries the scope, its rule version and the otherwise-clean sides (2026-12-03; none given here: scope all).
  assert.deepEqual(amdGuardPart(g), { mode: "on", state: "MANIPULATION", direction: -1, reclaimed: false, active: true, analyzed: true, would_block: true, applied: true, side: "BUY", reason: AMD_GUARD_CHECK,
    scope: "all", rule_version: "C", trend_lean: null, exempt_sides: [], would_block_sides: [] });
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

// ---------------------------------------------------------------- 2026-12-03: the "on" counterfactual and AMD_GUARD_SCOPE

const ACTIVE_BUYSIDE = Object.freeze({ state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } });
/** One decision on the real capture with the rule active (MANIP), the strategy's trend replaced by `trend`. */
function runOn(clock, env, { trend = STRATEGY.trend } = {}) {
  const loaded = { ...loadedOf(clock, { amdBars: MANIP }), strategy: { ...STRATEGY, trend } };
  const fullEnv = { ...BASE_ENV, ...clock.env, ...env };
  const assessment = de.assess(loaded, { now: clock.now, env: fullEnv });
  return COUNCILS.map((council) => ({ assessment, council, record: de.buildDecisionRecord({ key: keyOf(clock.close), barClose: clock.close, loaded, assessment, council, now: clock.now, decidedAt: clock.close, env: fullEnv }) }));
}
const failing = (g) => g.checks.filter((c) => !c.pass).map((c) => c.id);

test("AG-15 AMD_GUARD_SCOPE: all | trend, code default and wrangler.jsonc all; an FS1 row in plans, no era, no mode-evidence restart; the rule versions", () => {
  assert.deepEqual(AMD_GUARD_SCOPES, ["all", "trend"]);
  for (const [raw, want] of [[undefined, "all"], [null, "all"], ["", "all"], ["all", "all"], ["TREND", "trend"], [" trend ", "trend"], ["on", "all"]]) assert.equal(amdGuardScope({ AMD_GUARD_SCOPE: raw }), want, String(raw));
  const e = switchByKey("AMD_GUARD_SCOPE");
  assert.deepEqual([e.group, e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.write], ["plans", "all", null, false, false, "feature-switch"]);
  assert.deepEqual(e.values, ["all", "trend"]);
  assert.doesNotMatch(e.description, /[A-Z]{3,}_[A-Z]/, "plain words, no variable names");
  assert.doesNotMatch(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /^\s*"AMD_GUARD_SCOPE":/m, "left to the code default (text-binding cleanup 2026-12-12)");
  assert.equal(amdGuardScope({}), "all");
  assert.equal(amdGuardRuleVersion("all"), "C");
  assert.equal(amdGuardRuleVersion("trend"), "C+scope:trend");
  assert.ok(GATING_FS1_CONTROLS.includes("AMD_GUARD_SCOPE"));
});

test("AG-16 amdGuardSideChecks: all is today's one check on both sides; trend on the 13:30Z bar of 2026-12-03 (buy-side sweep, lean +0.18) lets the long through, noted only, and keeps the short blocked", () => {
  const all = amdGuardSideChecks(ACTIVE_BUYSIDE, { scope: "all", trend: 0.18 });
  assert.equal(all.long, all.short, "one check object on both sides, as before");
  assert.deepEqual(all.long, amdGuardCheck(ACTIVE_BUYSIDE));
  assert.deepEqual([all.scope, all.trend_lean, all.exempt], ["all", null, []]);
  // The 13:30Z bar: both sides failed amd_manipulation_active, the long's every other check passed, the trend lean +0.18.
  const t = amdGuardSideChecks(ACTIVE_BUYSIDE, { scope: "trend", trend: 0.18 });
  assert.deepEqual([t.long.id, t.long.pass, t.short.pass, t.exempt, t.trend_lean], [AMD_GUARD_CHECK, true, false, ["long"], 0.18]);
  assert.match(t.long.detail, /buy-side sweep above the accumulation, not reclaimed\), but the trend \(lean \+0\.18\) is with the long: noted only/);
  assert.deepEqual(t.short, amdGuardCheck(ACTIVE_BUYSIDE));
  assert.doesNotMatch(JSON.stringify(t), PRICE_LIKE);
  // A lean against the long exempts the short; under the threshold, or unreadable, both stay blocked.
  assert.deepEqual(amdGuardSideChecks(ACTIVE_BUYSIDE, { scope: "trend", trend: -0.18 }).exempt, ["short"]);
  assert.deepEqual(amdGuardSideChecks(ACTIVE_BUYSIDE, { scope: "trend", trend: ZONE_TREND_LEAN }).exempt, ["long"], "zone_ahead's rule: dir x lean >= ZONE_TREND_LEAN");
  for (const trend of [ZONE_TREND_LEAN - 0.02, 0, -0.1, null, undefined, NaN, "0.5"]) {
    const x = amdGuardSideChecks(ACTIVE_BUYSIDE, { scope: "trend", trend });
    assert.deepEqual([x.long.pass, x.short.pass, x.exempt], [false, false, []], `lean ${trend}: both blocked`);
  }
  // The rule inactive: both pass, whatever the scope.
  const idle = amdGuardSideChecks(null, { scope: "trend", trend: 0.5 });
  assert.deepEqual([idle.long.pass, idle.short.pass, idle.exempt], [true, true, []]);
});

test("AG-17 scope all under on: the guardrails, stance, trade, EA signal, Omega and the council's evidence are on's as before; record and off are unaffected by the scope byte for byte", () => {
  for (const clock of CLOCKS) {
    const base = run(clock, { amdBars: MANIP }, { AMD_MANIPULATION_GUARD_MODE: "on" });
    const all = run(clock, { amdBars: MANIP }, { AMD_MANIPULATION_GUARD_MODE: "on", AMD_GUARD_SCOPE: "all" });
    base.forEach((b, i) => {
      assert.deepEqual(BEHAVIOUR(all[i]), BEHAVIOUR(b), `${clock.name} #${i}: scope all = the default`);
      // Both sides carry the one failing check exactly as the guard always added it.
      for (const side of ["long", "short"]) assert.deepEqual(b.assessment.guards[side].checks.at(-1), amdGuardCheck(amdReadingOfBars()));
      assert.deepEqual([b.record.amd_guard.scope, b.record.amd_guard.rule_version], ["all", "C"]);
    });
    for (const mode of ["record", "off"]) {
      const plain = run(clock, { amdBars: MANIP }, { AMD_MANIPULATION_GUARD_MODE: mode });
      const scoped = run(clock, { amdBars: MANIP }, { AMD_MANIPULATION_GUARD_MODE: mode, AMD_GUARD_SCOPE: "trend" });
      plain.forEach((p, i) => {
        assert.equal(JSON.stringify(scoped[i].record), JSON.stringify(p.record), `${clock.name} ${mode} #${i}: the scope changes nothing`);
        assert.deepEqual(BEHAVIOUR(scoped[i]), BEHAVIOUR(p));
        assert.equal(p.record.amd_counterfactual, undefined);
        if (p.record.amd_guard) for (const k of ["scope", "rule_version", "would_block_sides", "exempt_sides", "counterfactual"]) assert.ok(!(k in p.record.amd_guard), `${mode}: no ${k}`);
      });
    }
  }
});
/** The capture's AMD analysis over MANIP, as assess reads it (the rule active). */
function amdReadingOfBars() {
  return analyzeAmd(MANIP, { atr1h: STRATEGY.atr_h1, htfBias: undefined, corroboration: undefined });
}

test("AG-18 the on counterfactual: recorded only for a side whose only failing check is AMD (or a trend-exempt side with none); a side failing another check records nothing; the decision is unchanged", () => {
  const open = CLOCKS[1];
  // The open clock: the short fails only AMD, the long also fails quorum.
  const xs = runOn(open, { AMD_MANIPULATION_GUARD_MODE: "on" });
  for (const { assessment, council, record } of xs) {
    assert.deepEqual(failing(assessment.guards.short), [AMD_GUARD_CHECK]);
    assert.ok(failing(assessment.guards.long).length > 1);
    assert.equal(record.stance, "WAIT");
    assert.deepEqual(record.amd_guard.would_block_sides, ["short"]);
    assert.deepEqual(record.amd_guard.exempt_sides, []);
    assert.equal(record.amd_guard.counterfactual.length, 1, "nothing for the long");
    const cf = record.amd_guard.counterfactual[0];
    assert.deepEqual([cf.side, cf.kind, cf.basis, cf.trade], ["short", "blocked", council.answer?.stance === "SELL" ? "council" : "engine_plan", true]);
    assert.deepEqual(Object.keys(record.amd_counterfactual), ["short"]);
    const lv = record.amd_counterfactual.short;
    assert.equal(lv.side, "SELL");
    assert.ok(lv.stop > lv.entry && lv.tp < lv.entry, "an ordered SELL");
    assert.doesNotMatch(JSON.stringify(record.amd_guard), PRICE_LIKE, "amd_guard stays price-free");
  }
  // The council's SELL held back by the guard: its own answer is the counterfactual, the guard's applied stamp as before.
  const sell = xs.find((x) => x.council.answer?.stance === "SELL").record;
  assert.deepEqual([sell.amd_guard.would_block, sell.amd_guard.applied, sell.amd_guard.side, sell.trade], [true, true, "SELL", null]);
  // The same decisions with the counterfactual stripped equal what the code produced before it existed: the stance,
  // the trade, the overruled and the guardrails come from decide() on the live guards only.
  const strip = (r) => { const { amd_counterfactual, ...rest } = r; const { scope, rule_version, trend_lean, exempt_sides, would_block_sides, counterfactual, ...g } = rest.amd_guard; return { ...rest, amd_guard: g }; };
  const again = runOn(open, { AMD_MANIPULATION_GUARD_MODE: "on" });
  again.forEach((y, i) => assert.equal(JSON.stringify(strip(y.record)), JSON.stringify(strip(xs[i].record))));
  // amdCleanSides on its own: AMD alone -> blocked; AMD plus anything -> nothing; exempt and clean -> exempt.
  const C = (id, pass) => ({ id, pass });
  assert.deepEqual(amdCleanSides({ long: { checks: [C("quorum", true), C(AMD_GUARD_CHECK, false)] }, short: { checks: [C("quorum", false), C(AMD_GUARD_CHECK, false)] } }), [{ side: "long", kind: "blocked" }]);
  assert.deepEqual(amdCleanSides({ long: { checks: [C("quorum", true), C(AMD_GUARD_CHECK, true)] }, short: { checks: [C(AMD_GUARD_CHECK, false)] } }, ["long"]), [{ side: "long", kind: "exempt" }, { side: "short", kind: "blocked" }]);
  assert.deepEqual(amdCleanSides({ long: { checks: [C("room", false), C(AMD_GUARD_CHECK, true)] }, short: { checks: [C("quorum", true)] } }, ["long"]), [], "an exempt side failing another check, and a side without the check, record nothing");
});

test("AG-19 scope trend under on: the with-trend side passes noted only and trades for real; its outcome is recorded too; no readable trend blocks both", () => {
  const open = CLOCKS[1];
  const env = { AMD_MANIPULATION_GUARD_MODE: "on", AMD_GUARD_SCOPE: "trend" };
  // Trend with the short: the short is let through; the council's SELL trades, and the decision's own trade is its record.
  const withShort = runOn(open, env, { trend: -0.18 });
  for (const { assessment, council, record } of withShort) {
    const s = assessment.guards.short.checks.find((c) => c.id === AMD_GUARD_CHECK);
    assert.deepEqual([s.pass, assessment.guards.short.allowed], [true, true]);
    assert.match(s.detail, /noted only/);
    assert.equal(assessment.guards.long.checks.find((c) => c.id === AMD_GUARD_CHECK).pass, false, "the long against the trend stays blocked");
    assert.deepEqual([record.amd_guard.scope, record.amd_guard.rule_version, record.amd_guard.trend_lean, record.amd_guard.exempt_sides, record.amd_guard.would_block_sides], ["trend", "C+scope:trend", -0.18, ["short"], []]);
    const cf = record.amd_guard.counterfactual.find((x) => x.side === "short");
    assert.equal(cf.kind, "exempt");
    if (council.answer?.stance === "SELL") {
      assert.equal(record.stance, "SELL", "the exempt side trades for real");
      assert.equal(cf.basis, "decision");
      assert.deepEqual([record.amd_counterfactual.short.entry, record.amd_counterfactual.short.stop, record.amd_counterfactual.short.tp], [record.trade.entry, record.trade.stop, record.trade.tp]);
    }
  }
  // Trend with the long on the capture (the long also fails quorum): the long is exempt but not clean, so no record for it;
  // the short, against the trend, is blocked by AMD alone and gets its counterfactual.
  for (const { assessment, record } of runOn(open, env, { trend: 0.18 })) {
    assert.equal(assessment.guards.long.checks.find((c) => c.id === AMD_GUARD_CHECK).pass, true);
    assert.deepEqual([record.amd_guard.exempt_sides, record.amd_guard.would_block_sides, record.amd_guard.counterfactual.map((x) => x.side)], [["long"], ["short"], ["short"]]);
  }
  // No readable trend: both blocked, as all.
  for (const { assessment, record } of runOn(open, env, { trend: null })) {
    for (const side of ["long", "short"]) assert.equal(assessment.guards[side].checks.find((c) => c.id === AMD_GUARD_CHECK).pass, false);
    assert.deepEqual([record.stance, record.amd_guard.exempt_sides, record.amd_guard.trend_lean], ["WAIT", [], null]);
  }
});

test("AG-20 the step scores each counterfactual side with cellCOutcome into amd_outcome_sides until final; the metrics keep the rule versions apart under their own label", async () => {
  const now = Date.parse(SMOKE.at(-1).close_time);
  const ds = smokeDecisions().filter((d) => Date.parse(d.bar_close) >= now - AMD_OUTCOME_LOOKBACK_MS).slice(0, 6);
  // amdSideOutcomes on its own: the same outcome as cellCOutcome per side; a final side is kept; nothing moved -> null.
  const buy = ds.find((d) => d.stance === "BUY"), sell = ds.find((d) => d.stance === "SELL");
  const cf = { long: { ...buy.trade, side: "BUY" }, short: { ...sell.trade, side: "SELL" } };
  const first = amdSideOutcomes(cf, null, buy.bar_close, SMOKE, { now });
  assert.deepEqual(first.long, cellCOutcome({ stance: "BUY", bar_close: buy.bar_close, trade: cf.long }, SMOKE, { now }));
  assert.equal(amdSideOutcomes(cf, first, buy.bar_close, SMOKE, { now }), null, "nothing moved");
  assert.deepEqual(amdSideOutcomes({ long: { side: "BUY", entry: 10, stop: 11, tp: 12 } }, null, buy.bar_close, SMOKE, { now }).long.status, "invalid");
  // The step on a store: two "on" rows (scope all, then trend), one record-period row; off reads nothing.
  const db = d1();
  de.resetDecisionSchemaCacheForTests();
  await de.ensureDecisionSchema(db);
  const rows = [
    { d: ds[0], g: amdGuardRecord({ mode: "on", analysis: ACTIVE_BUYSIDE, on: { scope: "all", would_block_sides: [ds[0].stance === "BUY" ? "long" : "short"], counterfactual: [{ side: ds[0].stance === "BUY" ? "long" : "short", kind: "blocked", basis: "engine_plan", trade: true }] } }), cf: { [ds[0].stance === "BUY" ? "long" : "short"]: ds[0].trade } },
    { d: ds[1], g: amdGuardRecord({ mode: "on", analysis: ACTIVE_BUYSIDE, on: { scope: "trend", trend_lean: 0.2, exempt: [ds[1].stance === "BUY" ? "long" : "short"], counterfactual: [{ side: ds[1].stance === "BUY" ? "long" : "short", kind: "exempt", basis: "decision", trade: true }] } }), cf: { [ds[1].stance === "BUY" ? "long" : "short"]: ds[1].trade } },
    { d: ds[2], g: amdGuardRecord({ mode: "record", analysis: ACTIVE_BUYSIDE, stance: ds[2].stance }), cf: null }
  ];
  rows.forEach(({ d, g, cf: c }, i) => {
    const key = `OANDA:XAUUSD:15:${Date.parse(d.bar_close) - M15}:${i}`;
    const json = { ...d, stance: i < 2 ? "WAIT" : d.stance, trade: i < 2 ? null : d.trade, decision_key: key, amd_guard: g, ...(c ? { amd_counterfactual: c } : {}) };
    db.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, 0.6, 'council', ?)").run(key, d.bar_close, d.bar_close, json.stance, JSON.stringify(json));
  });
  assert.deepEqual(await amdOutcomeStep({ DB: db }, { now, bars: SMOKE }), { status: "off" });
  const env = { DB: db, AMD_MANIPULATION_GUARD_MODE: "on" };
  const out = await amdOutcomeStep(env, { now, bars: SMOKE });
  assert.equal(out.status, "written");
  assert.deepEqual(out.decisions.map((x) => (x.sides ? "sides" : "outcome")), ["outcome", "sides", "sides"], "the record-period block as before, then the two on rows' sides");
  const stored = db.raw.prepare("SELECT json_extract(decision_json, '$.amd_outcome_sides') AS os FROM engine_decisions ORDER BY rowid").all().map((r) => (r.os ? JSON.parse(r.os) : null));
  assert.equal(stored[2], null);
  for (const os of stored.slice(0, 2)) { const [o] = Object.values(os); assert.equal(o.rule, AMD_OUTCOME_RULE.id); assert.doesNotMatch(JSON.stringify(os), PRICE_LIKE); }
  const again = await amdOutcomeStep(env, { now, bars: SMOKE });
  assert.ok(["unchanged", "idle"].includes(again.status), "a final side is never rewritten");
  const m = await readAmdGuardMetrics({ DB: db }, { now });
  assert.equal(m.guard.on_clean.label, AMD_ON_CLEAN_LABEL);
  assert.deepEqual(Object.keys(m.guard.on_clean.versions), ["C", "C+scope:trend"], "never pooled");
  const rOf = (os) => { const [o] = Object.values(os); return o.status === "closed" ? o.net_r : null; };
  const c = m.guard.on_clean.versions.C, t = m.guard.on_clean.versions["C+scope:trend"];
  assert.deepEqual([c.blocked.sides, c.exempt.sides, t.blocked.sides, t.exempt.sides], [1, 0, 0, 1]);
  // Split by basis: the held side's R came from the engine's plan, the let-through side's from the decision itself.
  assert.deepEqual([Object.keys(c.blocked.by_basis), Object.keys(c.exempt.by_basis), Object.keys(t.blocked.by_basis), Object.keys(t.exempt.by_basis)], [["engine_plan"], [], [], ["decision"]]);
  assert.deepEqual(c.blocked.by_basis.engine_plan, { sides: 1, no_trade: 0, scored: c.blocked.scored, unscored: c.blocked.unscored, saved_r: c.blocked.saved_r, missed_r: c.blocked.missed_r, net_r: c.blocked.net_r, per_trade_r: c.blocked.per_trade_r });
  assert.equal(t.exempt.by_basis.decision.total_r, t.exempt.total_r);
  // A council answer and an engine plan in one version are never read as one basis.
  const mixed = amdGuardMetricsOf([{ bar_close: "x", guard: amdGuardRecord({ mode: "on", analysis: ACTIVE_BUYSIDE, on: { scope: "trend", trend_lean: 0.2, would_block_sides: ["long", "short"], counterfactual: [{ side: "long", kind: "blocked", basis: "council", trade: true }, { side: "short", kind: "blocked", basis: "engine_plan", trade: true }] } }),
    outcome: null, outcome_sides: { long: { status: "closed", net_r: 0.5 }, short: { status: "closed", net_r: -1 } } }]).guard.on_clean.versions["C+scope:trend"].blocked;
  assert.deepEqual([mixed.net_r, mixed.by_basis.council.net_r, mixed.by_basis.engine_plan.net_r], [0.5, -0.5, 1]);
  assert.equal(c.blocked.scored, rOf(stored[0]) === null ? 0 : 1);
  if (rOf(stored[1]) !== null) assert.equal(t.exempt.total_r, rOf(stored[1]));
  // No on counterfactual anywhere: no on_clean key (the metrics as they were).
  assert.equal("on_clean" in amdGuardMetricsOf([{ bar_close: "x", guard: rows[2].g, outcome: null }]).guard, false);
});

test("AG-21 the on counterfactual reads the council's calibrated confidence as live; the step scores stored sides after the guard is off and never fills its batch with finished rows", async () => {
  // (1) Calibration: the council's own SELL, held by AMD alone, replays with its calibrated confidence. A fit that puts
  // it under the floor holds the counterfactual on "confidence", as the live guard would; a synthetic plan ignores it.
  const open = CLOCKS[1];
  const x = runOn(open, { AMD_MANIPULATION_GUARD_MODE: "on" }).find((y) => y.council.answer?.stance === "SELL");
  const { assessment, council } = x;
  const base = { guards: assessment.guards, strategy: { ...STRATEGY }, quorum: assessment.quorum, decision: x.record, answer: council.answer, minConfidence: 0.5 };
  const raw = de.amdCounterfactuals(base);
  assert.deepEqual([raw.list[0].basis, raw.list[0].trade], ["council", true]);
  const low = de.amdCounterfactuals({ ...base, guardConfidence: 0.05 });
  assert.deepEqual([low.list[0].basis, low.list[0].trade, low.list[0].held_by, low.levels.short], ["council", false, "confidence", undefined]);
  const synthetic = de.amdCounterfactuals({ ...base, answer: null, guardConfidence: 0.05 });
  assert.deepEqual([synthetic.list[0].basis, synthetic.list[0].trade], ["engine_plan", true], "a calibration belongs to the council's answer only");
  // Wired in buildDecisionRecord: an applying fit that pulls the answer under the floor moves the counterfactual with it.
  const model = "test-model";
  const calibration = { mode: "on", fits: { fitted_at: null, models: { [model]: { eligible: true, applies: true, a: 1, b: -10, n: 99 } } } };
  const fullEnv = { ...BASE_ENV, ...open.env, AMD_MANIPULATION_GUARD_MODE: "on" };
  const loaded = { ...loadedOf(open, { amdBars: MANIP }), strategy: { ...STRATEGY } };
  const rec = de.buildDecisionRecord({ key: keyOf(open.close), barClose: open.close, loaded, assessment, council: { ...council, model }, now: open.now, decidedAt: open.close, env: fullEnv, calibration });
  assert.equal(rec.confidence_calibration.applied, true);
  assert.deepEqual([rec.amd_guard.counterfactual[0].trade, rec.amd_guard.counterfactual[0].held_by], [false, "confidence"]);
  assert.equal(rec.amd_counterfactual, undefined, "no levels for a held side");

  // (2) and (3): the step on a store.
  const now = Date.parse(SMOKE.at(-1).close_time);
  const ds = smokeDecisions().filter((d) => Date.parse(d.bar_close) >= now - AMD_OUTCOME_LOOKBACK_MS);
  const live = ds.find((d) => d.stance === "BUY");
  const db = d1();
  de.resetDecisionSchemaCacheForTests();
  await de.ensureDecisionSchema(db);
  const put = (key, barClose, json) => db.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, 'WAIT', 0.6, 'council', ?)").run(key, barClose, barClose, JSON.stringify(json));
  // 205 older rows whose only side is final, then one open row: the batch of 200 must still reach it.
  const done = { rule: AMD_OUTCOME_RULE.id, status: "closed", net_r: 0.5, gross_r: 0.6 };
  const t0 = Date.parse(live.bar_close) - 300 * M15;
  for (let i = 0; i < 205; i++) put(`done:${i}`, new Date(t0 + i * M15).toISOString(), { amd_counterfactual: { long: { ...live.trade, side: "BUY" } }, amd_outcome_sides: { long: i % 2 ? done : { ...done, status: "invalid" } } });
  put("open", live.bar_close, { amd_counterfactual: { long: { ...live.trade, side: "BUY" } } });
  // Guard off, corroboration still on: the step runs and keeps scoring the stored "on" rows.
  const env = { DB: db, AMD_MANIPULATION_GUARD_MODE: "off", AMD_CORROBORATION_MODE: "record" };
  const out = await amdOutcomeStep(env, { now: Date.parse(live.bar_close) + 30 * 3600_000, bars: SMOKE });
  assert.equal(out.status, "written");
  assert.deepEqual(out.decisions.map((d) => d.decision_key), ["open"], "only the open row, past 205 finished ones");
  const os = JSON.parse(db.raw.prepare("SELECT json_extract(decision_json, '$.amd_outcome_sides') AS os FROM engine_decisions WHERE decision_key = 'open'").get().os);
  assert.deepEqual(os.long, cellCOutcome({ stance: "BUY", bar_close: live.bar_close, trade: { ...live.trade, side: "BUY" } }, SMOKE, { now: Date.parse(live.bar_close) + 30 * 3600_000 }));
  // Both switches off: the step is off and reads nothing, as before.
  assert.deepEqual(await amdOutcomeStep({ DB: db }, { now, bars: SMOKE }), { status: "off" });
});
