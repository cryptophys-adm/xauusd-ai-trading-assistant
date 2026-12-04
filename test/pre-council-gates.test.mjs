// Pre-council gates (src/pre-council-gates.mjs, PRE_COUNCIL_GATES_MODE): the EA signal's gates knowable at the 15m close,
// read before the council. off and record are today's decision byte for byte (record adds only decision.pre_gates); on
// holds each gate on its side(s) before the council; the EA signal is never more permissive than today's.
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as pg from "../src/pre-council-gates.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { replayDecision } from "../src/witness-tuning.mjs";
import { sideUnder } from "../src/council-knob-tuning.mjs";
import { CALENDAR_KEY } from "../src/econ-calendar.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { readFileSync } from "node:fs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };

test("PCG-1 the switch: off | record | on, off in code and record in wrangler; an FS1 row, not an era switch; no engine module", () => {
  assert.deepEqual([pg.preCouncilGatesMode({}), pg.preCouncilGatesMode({ PRE_COUNCIL_GATES_MODE: " ON " }), pg.preCouncilGatesMode({ PRE_COUNCIL_GATES_MODE: "record" }), pg.preCouncilGatesMode({ PRE_COUNCIL_GATES_MODE: "bogus" })], ["off", "on", "record", "off"]);
  const e = switchByKey("PRE_COUNCIL_GATES_MODE");
  assert.deepEqual([e.default_value, e.config_value, [...e.values], e.group, e.era_switch, e.read_only], ["off", "record", ["on", "record", "off"], "agents", false, false]);
  assert.equal(readSwitch(e, undefined), "off");
  assert.equal(ERA_SWITCHES.includes("PRE_COUNCIL_GATES_MODE"), false);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"PRE_COUNCIL_GATES_MODE": "record"/);
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /pre-council|decision-engine/.test(m)), false);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["caff0635", "88a589e8"]);
  assert.deepEqual([...pg.PRE_GATE_CHECK_IDS], ["pre_kill", "pre_pause", "pre_blackout", "pre_arm", "pre_range_mode", "pre_cell_gate"]);
});

// A side's guards as decide() reads them: strategy execution with the consensus' speakers and their plans.
const plan = { entry: 1, stop: 0, tp1: 2, rrr: { tp1: 1 } };
const guardsOf = ({ long = ["zone_pullback"], short = ["range_fade"], exec = true } = {}) => ({
  strategy_execution: exec,
  consensus: { long: long.map((id) => ({ id, voice: 1 })), short: short.map((id) => ({ id, voice: 1 })) },
  long: { allowed: true, checks: [{ id: "quorum", pass: true, detail: "" }], plans: Object.fromEntries(long.map((id) => [id, { status: "live", plan }])), plan },
  short: { allowed: true, checks: [{ id: "quorum", pass: true, detail: "" }], plans: Object.fromEntries(short.map((id) => [id, { status: "live", plan }])), plan }
});
const held = (r) => ({ long: r.checks.long.map((c) => c.id), short: r.checks.short.map((c) => c.id) });

test("PCG-2 each gate on the right side(s): kill, pause and the blackout both; the arm, the range mode and the cell gate per side", () => {
  const g = guardsOf();
  assert.deepEqual(held(pg.preCouncilGates(g, {})), { long: [], short: [] }, "nothing in force: nothing held");
  assert.deepEqual(held(pg.preCouncilGates(g, { kill: true, killSource: "env" })), { long: ["pre_kill"], short: ["pre_kill"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { paused: true })), { long: ["pre_pause"], short: ["pre_pause"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { kill: true, paused: true })), { long: ["pre_kill"], short: ["pre_kill"] }, "a killed EA is not also paused (eaSignalFrom)");
  const b = pg.preCouncilGates(g, { blackout: true, blackoutReason: "CPI m/m" });
  assert.deepEqual(held(b), { long: ["pre_blackout"], short: ["pre_blackout"] });
  assert.match(b.checks.long[0].detail, /event blackout is in force \(CPI m\/m\)/);
  // The arm: unreadable holds both; armed ids hold the side with no armed candidate.
  assert.deepEqual(held(pg.preCouncilGates(g, { arms: { known: false, ids: [] } })), { long: ["pre_arm"], short: ["pre_arm"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { arms: { known: true, mode: "live", ids: ["zone_pullback"] } })), { long: [], short: ["pre_arm"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { arms: { known: true, mode: "live", ids: [] } })), { long: [], short: [] }, "AUTO");
  assert.deepEqual(held(pg.preCouncilGates(g, { arms: null })), { long: [], short: [] }, "the arm not live");
  // The range mode: not ranging holds both; ranging holds a side with no range strategy.
  assert.deepEqual(held(pg.preCouncilGates(g, { tradingMode: "range", regime: "normal-trending" })), { long: ["pre_range_mode"], short: ["pre_range_mode"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { tradingMode: "range", regime: "normal-ranging" })), { long: ["pre_range_mode"], short: [] });
  assert.deepEqual(held(pg.preCouncilGates(g, { tradingMode: "intraday", regime: "normal-trending" })), { long: [], short: [] });
  // The cell gate: only where every candidate is a range strategy, by applyCellGate itself.
  const cells = (status) => ({ htf: { trend: "down", h4: "down", d1: "down" }, cells: [{ agent: "range_fade", side: "SELL", context: "with", setups: 40, mean_r: 0.2, status }], structure: null, probation: null });
  assert.deepEqual(held(pg.preCouncilGates(g, { cellInputs: cells("collecting") })), { long: [], short: ["pre_cell_gate"] });
  assert.deepEqual(held(pg.preCouncilGates(g, { cellInputs: cells("pass") })), { long: [], short: [] });
  assert.deepEqual(held(pg.preCouncilGates(g, { cellInputs: cells("collecting"), cellGate: false })), { long: [], short: [] }, "RANGE_CELL_GATE off");
  assert.deepEqual(held(pg.preCouncilGates(guardsOf({ short: ["range_fade", "zone_pullback"] }), { cellInputs: cells("collecting") })), { long: [], short: [] }, "a mixed side is left to the EA");
  assert.equal(pg.needsCellInputs(guardsOf({ short: ["zone_pullback"] })), false);
  assert.equal(pg.needsCellInputs(g), true);
  // Without strategy execution the candidates are the live plans and the default agent's.
  assert.deepEqual(pg.sideCandidates(guardsOf({ exec: false }), "short"), ["range_fade", "zone_pullback"]);
  // Every check fails, with words and no price.
  const all = pg.preCouncilGates(g, { kill: true, blackout: true, arms: { known: false }, tradingMode: "range", regime: "x-trending", cellInputs: cells("collecting") });
  assert.ok([...all.checks.long, ...all.checks.short].every((c) => c.pass === false && c.detail.length > 10));
  assert.doesNotMatch(JSON.stringify(all), PRICE_LIKE);
});

test("PCG-3 the stamp, on's checks and the message line: record holds nothing; on closes the held sides", () => {
  const g = guardsOf();
  const r = pg.preCouncilGates(g, { blackout: true, blackoutReason: "NFP" });
  assert.equal(pg.withPreGateChecks(g, r, "record"), g, "record: the guards themselves");
  const on = pg.withPreGateChecks(g, r, "on");
  assert.deepEqual([on.long.allowed, on.short.allowed, on.long.checks.at(-1).id, g.long.allowed], [false, false, "pre_blackout", true], "a copy: the input untouched");
  const rec = pg.preGatesStamp(r, { mode: "record", before: g, stance: "SELL", skipEnabled: true });
  assert.deepEqual([rec.would_hold, rec.held, rec.council_call_would_skip, rec.applied], [["blackout"], { long: ["blackout"], short: ["blackout"] }, true, false]);
  assert.equal(pg.preGatesStamp(r, { mode: "record", before: g, stance: "SELL", skipEnabled: false }).council_call_would_skip, false, "COUNCIL_SKIP_BLOCKED off: on asks it anyway");
  assert.equal(pg.preGatesStamp(r, { mode: "record", before: g, stance: "WAIT", skipEnabled: true }).would_hold, null);
  assert.equal(pg.preGatesLine(rec), null, "record: no message line");
  const onStamp = pg.preGatesStamp(r, { mode: "on", before: g, stance: "WAIT", councilSkipped: true, skipEnabled: true });
  assert.deepEqual([onStamp.applied, onStamp.council_call_would_skip], [true, false]);
  assert.equal(pg.preGatesLine(onStamp), "Pre-council gate: blackout (BUY, SELL) held before the council.");
  assert.equal(pg.preGatesStamp(r, { mode: "off" }), null);
  // One side only: the other stays open, the council is still asked.
  const arm = pg.preCouncilGates(g, { arms: { known: true, mode: "live", ids: ["zone_pullback"] } });
  assert.equal(pg.preGatesStamp(arm, { mode: "record", before: g, stance: "BUY", skipEnabled: true }).council_call_would_skip, false);
  assert.deepEqual(pg.preGatesStamp(arm, { mode: "record", before: g, stance: "SELL", skipEnabled: true }).would_hold, ["arm"]);
  // The mode shadows get the side-independent holds only.
  const mixed = pg.preCouncilGates(g, { paused: true, arms: { known: true, mode: "live", ids: ["zone_pullback"] } });
  assert.deepEqual(held(pg.bothSidesOnly(mixed)), { long: ["pre_pause"], short: ["pre_pause"] });
});

test("PCG-4 preCouncilFacts reads what eaSignal reads: the env kill, Omega's control, the gated events in the blackout window", async () => {
  const now = Date.parse("2026-12-03T13:15:00Z");
  const env = { SIGNAL_CACHE: kv() };
  const ev = (minutes) => [{ currency: "USD", impact: "High", time: new Date(now + minutes * 60_000).toISOString(), title: "CPI m/m" }];
  const facts = (e, o = {}) => pg.preCouncilFacts(e, { now, guards: guardsOf({ short: ["zone_pullback"] }), readers: { events: async () => o.events ?? [], control: async () => o.control ?? { mode: "active" } } });
  assert.deepEqual(await facts(env), { kill: false, killSource: "", paused: false, blackout: false, blackoutReason: null, blackoutRead: true, tradingMode: null, regime: null, arms: null, cellGate: true, cellInputs: null });
  assert.deepEqual((({ kill, killSource }) => ({ kill, killSource }))(await facts({ ...env, EA_SIGNALS_ENABLED: "false" })), { kill: true, killSource: "env" });
  assert.deepEqual((({ kill, killSource, paused }) => ({ kill, killSource, paused }))(await facts(env, { control: { mode: "killed" } })), { kill: true, killSource: "omega", paused: false });
  assert.equal((await facts(env, { control: { mode: "paused" } })).paused, true);
  // The window: 120 minutes before to 30 after, BLACKOUT_* as the EA reads them.
  assert.equal((await facts(env, { events: ev(119) })).blackout, true);
  assert.equal((await facts(env, { events: ev(121) })).blackout, false);
  assert.equal((await facts(env, { events: ev(-29) })).blackout, true);
  assert.equal((await facts({ ...env, BLACKOUT_AFTER_MINUTES: "10" }, { events: ev(-29) })).blackout, false);
  assert.equal((await facts(env, { events: ev(10) })).blackoutReason, "CPI m/m");
  assert.equal((await pg.preCouncilFacts(env, { now, readers: { events: async () => { throw new Error("down"); } } })).blackoutRead, false, "unreadable: no blackout, as the EA");
  // The arm only while STRATEGY_ARM is live; unread arms are unknown.
  assert.deepEqual((await pg.preCouncilFacts({ ...env, STRATEGY_ARM_MODE: "live" }, { now, guards: guardsOf(), readers: { events: async () => [] } })).arms, { known: false, mode: "live", ids: [] });
  // The cell inputs only when a side's candidates are all range strategies.
  let read = 0;
  const readers = { events: async () => [], htfBars: async () => { read += 1; return { h4: [], d1: [], h1: [] }; }, planLearning: async () => ({ cells: [] }) };
  await pg.preCouncilFacts(env, { now, guards: guardsOf({ short: ["zone_pullback"] }), readers });
  assert.equal(read, 0);
  const f = await pg.preCouncilFacts(env, { now, guards: guardsOf(), readers });
  assert.equal(read, 1);
  assert.ok(f.cellInputs && Array.isArray(f.cellInputs.cells));
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as EG-6).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, extra = {}, setup = async () => {} }) => {
    de.resetDecisionSchemaCacheForTests();
    let calls = 0;
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { calls += 1; return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { PRE_COUNCIL_GATES_MODE: sw } : {}), ...extra };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    await setup(env);
    const warn = console.warn; console.warn = () => {};
    let sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, calls, sent };
  };
  return { run, answer, now };
}

const blackoutAt = (now) => async (env) => env.SIGNAL_CACHE.put(CALENDAR_KEY, JSON.stringify({ version: 1, events: [{ currency: "USD", impact: "High", time: new Date(now + 30 * 60_000).toISOString(), title: "CPI m/m" }] }));

test("PCG-5 the real capture: off and record are today's decision byte for byte but record's own pre_gates (stance, trade, EA signal, Omega)", async () => {
  const { run, answer, now } = await captureRun();
  const seen = [];
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      for (const [label, setup] of [["calm", async () => {}], ["blackout", blackoutAt(now)]]) {
        const base = await run({ mode, ans }), off = await run({ mode, ans, sw: "off", setup }), rec = await run({ mode, ans, sw: "record", setup });
        const tag = `${mode} ${ans.stance} ${ans.entry_type} ${label}`;
        assert.equal("pre_gates" in off.stored, false, `${tag}: off adds nothing`);
        assert.deepEqual(off.stored, base.stored, `${tag}: off is the unset switch`);
        const { pre_gates: p, ...rest } = rec.stored;
        assert.deepEqual(rest, off.stored, `${tag}: the stored record but its own field`);
        assert.deepEqual([rec.signal, rec.intents, rec.calls, rec.sent], [off.signal, off.intents, off.calls, off.sent], `${tag}: the EA signal, Omega, the council call and the message`);
        assert.ok(p, `${tag}: stamped`);
        assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
        seen.push([tag, off.stored.stance, p.would_hold, p.council_call_would_skip]);
      }
    }
  }
  // The capture trades: under the blackout record names what on would hold, and that on would not ask the council.
  assert.deepEqual(seen.find(([t]) => t === "intraday SELL market blackout"), ["intraday SELL market blackout", "SELL", ["blackout"], true]);
  assert.deepEqual(seen.find(([t]) => t === "intraday SELL market calm"), ["intraday SELL market calm", "SELL", null, false]);
});

test("PCG-6 on: the blackout, kill and pause hold both sides before the council (not asked, WAIT, the message names the gate); the EA is never more permissive", async () => {
  const { run, answer, now } = await captureRun();
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" });
  assert.equal(off.stored.stance, "SELL");
  assert.equal(off.calls > 0, true);
  // Nothing in force: on is off's decision, signal and Omega plan (its stamp aside).
  const calm = await run({ ans, sw: "on" });
  const { pre_gates: cp, ...calmRest } = calm.stored;
  assert.deepEqual([calmRest, calm.signal, calm.intents, calm.calls, cp.applied], [off.stored, off.signal, off.intents, off.calls, false]);
  for (const [gate, setup, extra] of [
    ["blackout", blackoutAt(now), {}],
    ["kill", async () => {}, { EA_SIGNALS_ENABLED: "false" }],
    ["kill", async (env) => env.SIGNAL_CACHE.put(ea.EA_CONTROL_KEY, JSON.stringify({ mode: "killed" })), {}],
    ["pause", async (env) => env.SIGNAL_CACHE.put(ea.EA_CONTROL_KEY, JSON.stringify({ mode: "paused" })), {}]
  ]) {
    const on = await run({ ans, sw: "on", setup, extra });
    assert.equal(on.calls, 0, `${gate}: the council is not asked`);
    assert.equal(on.stored.council_note, de.COUNCIL_SKIP_REASON, `${gate}: skipped as skipped_both_sides_blocked`);
    assert.equal(on.stored.stance, "WAIT", gate);
    assert.equal(on.stored.trade, null, `${gate}: no trade, no Signal Ledger row`);
    for (const k of ["long", "short"]) assert.deepEqual([on.stored.guardrails[k].allowed, on.stored.guardrails[k].checks.at(-1).id], [false, `pre_${gate}`], `${gate} ${k}`);
    assert.deepEqual([on.stored.pre_gates.applied, on.stored.pre_gates.held.long, on.stored.pre_gates.held.short], [true, [gate], [gate]]);
    assert.equal(on.signal.side ?? "NONE", "NONE", `${gate}: no side to the EA`);
    assert.equal(on.intents.intents.some((i) => i.kind === "open" || i.kind === "place_limit"), false, `${gate}: Omega opens nothing`);
    assert.match(de.decisionMessage(on.stored), new RegExp(`Pre-council gate: ${gate} \\(BUY, SELL\\) held before the council\\.`), gate);
    assert.doesNotMatch(de.decisionMessage(off.stored), /Pre-council gate/);
    // The same decision under off, with the EA's own flags: its signal carries the gate (the EA would not enter either).
    const flags = gate === "blackout" ? { blackout: true } : gate === "kill" ? { kill: true } : { paused: true };
    const eaOff = ea.eaSignalFromDecision({ decision: off.stored, now: now + 6_000, ...flags });
    assert.ok(eaOff.blackout || eaOff.kill || eaOff.paused, `${gate}: today the EA holds it at the end`);
  }
});

test("PCG-7 the tuner's replay and the knob evidence read a pre_* check as gating; the dataset leaves it out; the Gating page names it", async () => {
  const w = (key, lean) => ({ key, available: true, stale: false, lean, at: "2026-12-03T13:00:00Z" });
  const d = { witnesses: [w("D1", -0.6), w("H4", -0.6), w("H1", -0.6), w("M15", -0.6)], mode: "intraday", decided_ms: Date.parse("2026-12-03T13:00:00Z"),
    checks: { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "reward", pass: true }] } };
  assert.equal(replayDecision(d, de.EXTENDED_WITNESS_WEIGHTS).stance, "SELL");
  const heldD = { ...d, checks: { ...d.checks, short: [...d.checks.short, { id: "pre_blackout", pass: false }] } };
  assert.equal(replayDecision(heldD, de.EXTENDED_WITNESS_WEIGHTS).stance, "WAIT", "a held side stays held under any weights");
  // Knob evidence: a looser quorum never reopens a side a pre-council gate held.
  const row = { stance: "WAIT", mode: "intraday", bias: "BEARISH", confidence: 0.7, overruled: null, quorum: { long_share: 0.1, short_share: 0.5, score: -0.5 }, lean: 0.15, plan_rrr: { long: 2, short: 2 }, trade_rrr: null,
    checks: { long: { quorum: false }, short: { quorum: false, reward: true } }, r: { BUY: 0, SELL: 1 } };
  assert.equal(sideUnder(row, "decision.quorum_min.intraday", 0.4), "SELL");
  assert.equal(sideUnder({ ...row, checks: { ...row.checks, short: { ...row.checks.short, pre_blackout: false } } }, "decision.quorum_min.intraday", 0.4), null);
  const md = await import("../src/model-dataset.mjs");
  const src = readFileSync(new URL("../src/model-dataset.mjs", import.meta.url), "utf8");
  assert.match(src, /!c\.id\.startsWith\("pre_"\)/);
  assert.ok(md);
  // The Gating page (server part): the row read only and the decision's stamp, price-free.
  const gv = await import("../src/gating-view.mjs");
  assert.ok(gv.GATING_FS1_READ_ONLY.includes("PRE_COUNCIL_GATES_MODE"));
  const g = guardsOf();
  const stamp = pg.preGatesStamp(pg.preCouncilGates(g, { blackout: true, blackoutReason: "CPI 4,123.50 print" }), { mode: "record", before: g, stance: "SELL", skipEnabled: true });
  const part = gv.preGatesPart(stamp);
  assert.deepEqual([part.mode, part.gates.blackout.hold, part.gates.blackout.sides, part.would_hold, part.council_call_would_skip, part.applied], ["record", true, ["long", "short"], ["blackout"], true, false]);
  assert.doesNotMatch(JSON.stringify(part), PRICE_LIKE);
  assert.equal(gv.preGatesPart(null), null);
});

test("PCG-8 the mode shadows: on's side-independent holds (kill, pause, blackout) hold every mode; none: the shadows as today", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: "", at: close, stale: false });
  const loaded = { inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" };
  const env = { TRADING_MODE: "intraday", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", ...RFC2C_OFF };
  const assessment = de.assess(loaded, { now, env });
  const council = { answer: { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "limit", target: "tp1" } };
  const base = de.shadowModeDecisions({ loaded, assessment, council, env, now });
  assert.ok(base.some((r) => r.stance === "SELL"), "the capture trades in another mode");
  assert.deepEqual(de.shadowModeDecisions({ loaded, assessment, council, env, now, preGates: null }), base);
  const held = pg.bothSidesOnly(pg.preCouncilGates(assessment.guards, { blackout: true, blackoutReason: "CPI", arms: { known: true, mode: "live", ids: ["nothing"] } }));
  const rows = de.shadowModeDecisions({ loaded, assessment, council, env, now, preGates: held });
  assert.ok(rows.every((r) => r.stance === "WAIT"), "no mode trades through a blackout");
  assert.ok(rows.filter((r) => r.mode !== "range").every((r) => String(r.reason).includes("pre_blackout")), "held by the blackout's check");
  assert.ok(rows.every((r) => !String(r.reason ?? "").includes("pre_arm")), "the arm is the live mode's own: left to each mode's decide");
  // MS3 (#841): with the council skipped, the full shadow records keep the held check, failed.
  const full = de.shadowModeDecisions({ loaded, assessment, council: { answer: null, skipped: true }, env, now, full: true, preGates: held });
  assert.ok(full.filter((r) => r.mode !== "range").every((r) => JSON.stringify(r.record).includes("!pre_blackout")), "recorded as a failed check");
  assert.ok(full.filter((r) => r.mode !== "range").every((r) => r.stance === "WAIT" && r.reason === "council_skipped" && r.trade === null), "WAIT council_skipped, as any skipped bar");
});
