// CGE2 (owner 2026-12-04: "tuning agar semua strategy tidak perlu evidence karena sudah ada di shadow dan omega bisa
// menggunakan"): RANGE_CELL_GATE "trend" keeps the H4/D1 trend filter and sweep_reversal's probation and drops only the
// evidence count. "on" (the code default) and "off" are today's, byte for byte.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyCellGate, cellGateText, probationFrom, RANGE_CELL_GATE_MODES, regateCells, cellGateOf } from "../src/htf-cells.mjs";
import { gateCellsOf } from "../src/plan-learning.mjs";
import { rangeCellGateMode } from "../src/ea-signal.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import * as pg from "../src/pre-council-gates.mjs";

const sig = (agent, side) => ({ signal_id: "s1", side, action: "ENTER_LIMIT", entry: 4000, stop: side === "BUY" ? 3990 : 4010, tp1: side === "BUY" ? 4020 : 3980, trade_agent: agent });
const down = { h4: "down", d1: "down", trend: "down" };
const flat = { h4: "flat", d1: "flat", trend: "flat" };
const cell = (agent, side, context, setups, mean_r, status) => ({ agent, side, context, setups, mean_r, status });
const CELLS = [
  cell("range_fade", "SELL", "with", 2, 0.4, "collecting"),
  cell("range_fade", "BUY", "neutral", 45, -0.05, "below_bar"),
  cell("sweep_reversal", "BUY", "neutral", 2, null, "collecting"),
  cell("sweep_reversal", "SELL", "with", 40, 0.3, "pass")
];
const confirmed = { BUY: { h1: true, h4: false }, SELL: { h1: false, h4: true } };
const unconfirmed = { BUY: { h1: false, h4: false }, SELL: { h1: false, h4: false } };
const RAW = [undefined, null, "", "on", "off", " OFF ", "Off", "trend", " TREND ", "Trend", "bogus"];

test("CGT-1 the FS1 row: on | trend | off, default on, no wrangler value, still an emergency stop; its reader is the accessor's", () => {
  const e = switchByKey("RANGE_CELL_GATE");
  assert.deepEqual([[...e.values], e.default_value, e.config_value, e.emergency_stop, e.group, e.era_switch, e.restarts_mode_evidence], [["on", "trend", "off"], "on", null, true, "plans", false, false]);
  assert.match(e.description, /Trend keeps the H4\/D1 trend filter and sweep_reversal's counter-trend probation but drops the evidence count/);
  assert.deepEqual([...RANGE_CELL_GATE_MODES], [...e.values]);
  for (const raw of RAW) assert.equal(readSwitch(e, raw), rangeCellGateMode(raw === undefined ? {} : { RANGE_CELL_GATE: raw }), String(raw));
  assert.deepEqual(RAW.map((raw) => rangeCellGateMode({ RANGE_CELL_GATE: raw })), ["on", "on", "on", "on", "off", "off", "off", "trend", "trend", "trend", "on"]);
  assert.doesNotMatch(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"RANGE_CELL_GATE"/, "wrangler unchanged: the owner sets it");
});

test("CGT-2 trend lets a collecting cell and a below-bar cell trade at full risk; the stamp still carries the record", () => {
  const collecting = applyCellGate(sig("range_fade", "SELL"), { htf: down, cells: CELLS, mode: "trend" });
  assert.deepEqual([collecting.side, collecting.awaiting_reason, collecting.entry, collecting.htf_context, collecting.cell_gate, collecting.cell_gate_mode, collecting.risk_scale, collecting.probation], ["SELL", undefined, 4000, "with", "collecting:2:0.4", "trend", undefined, undefined]);
  // A signal that trades gets no Omega note (Omega notes only a held signal); the Gating view's cell node says "trend".
  assert.equal(cellGateText(collecting), "range_fade SELL (with): cell collecting");
  const below = applyCellGate(sig("range_fade", "BUY"), { htf: flat, cells: CELLS, mode: "trend" });
  assert.deepEqual([below.side, below.awaiting_reason, below.htf_context, below.cell_gate], ["BUY", undefined, "neutral", "below_bar:45:-0.05"]);
  // The owner's case: sweep_reversal BUY (neutral) at 2/30 setups, held as cell_collecting under "on", trades under "trend".
  const on = applyCellGate(sig("sweep_reversal", "BUY"), { htf: flat, cells: CELLS });
  assert.deepEqual([on.side, on.awaiting_reason], ["NONE", "cell_collecting"]);
  assert.match(cellGateText(on), /sweep_reversal BUY \(neutral\): collecting evidence, 2\/30 setups/);
  const trend = applyCellGate(sig("sweep_reversal", "BUY"), { htf: flat, cells: CELLS, mode: "trend" });
  assert.deepEqual([trend.side, trend.cell_gate, trend.risk_scale], ["BUY", "collecting:2:na", undefined]);
  assert.equal(cellGateText(trend), "sweep_reversal BUY (neutral): cell collecting");
  // No record at all: still trades with or neutral to the trend.
  assert.equal(applyCellGate(sig("range_fade", "BUY"), { htf: { h4: "up", d1: "up", trend: "up" }, cells: [], mode: "trend" }).side, "BUY");
  // Under trend, the passing signal is the "on" signal plus the mode stamp, nothing else.
  const pass = sig("sweep_reversal", "SELL");
  assert.deepEqual(applyCellGate(pass, { htf: down, cells: CELLS, mode: "trend" }), { ...applyCellGate(pass, { htf: down, cells: CELLS }), cell_gate_mode: "trend" });
});

test("CGT-3 trend keeps the trend filter: an unknown trend and a range fade against the trend still hold", () => {
  for (const htf of [null, { h4: null, d1: "down", trend: null }]) {
    for (const agent of ["range_fade", "sweep_reversal"]) {
      const s = applyCellGate(sig(agent, "SELL"), { htf, cells: CELLS, structure: confirmed, probation: probationFrom(null), mode: "trend" });
      assert.deepEqual([s.side, s.awaiting_reason, s.awaiting_side], ["NONE", "htf_unknown", "SELL"], agent);
    }
  }
  const against = applyCellGate(sig("range_fade", "BUY"), { htf: down, cells: [cell("range_fade", "BUY", "against", 50, 0.5, "pass")], structure: confirmed, probation: probationFrom(null), mode: "trend" });
  assert.deepEqual([against.side, against.awaiting_reason, against.entry], ["NONE", "htf_against", 0]);
  assert.match(cellGateText(against), /range strategies fade only with the trend/);
  // Other agents and a WAIT stay untouched.
  const zone = sig("zone_pullback", "BUY");
  assert.equal(applyCellGate(zone, { htf: down, cells: [], mode: "trend" }), zone);
});

test("CGT-4 trend leaves the probation as it is: CHoCH/BOS needed, half risk, revert; full risk only when its cell passes", () => {
  const base = sig("sweep_reversal", "BUY");
  const passCell = [cell("sweep_reversal", "BUY", "against", 40, 0.2, "pass")];
  const lowCell = [cell("sweep_reversal", "BUY", "against", 3, 0.9, "collecting")];
  const belowCell = [cell("sweep_reversal", "BUY", "against", 60, -0.1, "below_bar")];
  const cases = [];
  for (const cells of [[], lowCell, belowCell, passCell]) for (const structure of [confirmed, unconfirmed, null]) for (const probation of [probationFrom(null), { enabled: false, reverted: {} }, { enabled: true, reverted: { "sweep_reversal|BUY|against": { at_ms: 1 } } }]) cases.push({ htf: down, cells, structure, probation });
  for (const c of cases) assert.deepEqual(applyCellGate(base, { ...c, mode: "trend" }), { ...applyCellGate(base, c), cell_gate_mode: "trend" }, JSON.stringify(c));
  const p = applyCellGate(base, { htf: down, cells: lowCell, structure: confirmed, probation: probationFrom(null), mode: "trend" });
  assert.deepEqual([p.side, p.probation, p.probation_state, p.risk_scale, p.structure_tf], ["BUY", true, "probation", 0.5, "H1"], "no graduation on a collecting cell");
  assert.equal(applyCellGate(base, { htf: down, cells: lowCell, structure: unconfirmed, probation: probationFrom(null), mode: "trend" }).awaiting_reason, "probation_unconfirmed");
  assert.equal(applyCellGate(base, { htf: down, cells: belowCell, structure: confirmed, probation: { enabled: true, reverted: { "sweep_reversal|BUY|against": { at_ms: 1 } } }, mode: "trend" }).awaiting_reason, "probation_reverted");
  assert.equal(applyCellGate(base, { htf: down, cells: lowCell, structure: confirmed, probation: { enabled: false, reverted: {} }, mode: "trend" }).awaiting_reason, "htf_against", "the owner's probation off");
  const g = applyCellGate(base, { htf: down, cells: passCell, structure: unconfirmed, probation: probationFrom(null), mode: "trend" });
  assert.deepEqual([g.side, g.probation_state, g.risk_scale], ["BUY", "graduated", undefined], "graduates only when its cell passes");
});

test("CGT-5 on and off are today's byte for byte: no mode, mode on and any unknown mode give the same signal", () => {
  const inputs = [];
  for (const htf of [null, down, flat, { h4: "up", d1: "up", trend: "up" }]) for (const structure of [confirmed, unconfirmed]) inputs.push({ htf, cells: CELLS, structure, probation: probationFrom(null) });
  for (const agent of ["range_fade", "sweep_reversal", "zone_pullback"]) for (const side of ["BUY", "SELL"]) for (const i of inputs) {
    const today = JSON.stringify(applyCellGate(sig(agent, side), i));
    assert.equal(JSON.stringify(applyCellGate(sig(agent, side), { ...i, mode: "on" })), today);
    assert.equal(today.includes("cell_gate_mode"), false);
  }
  // eaSignal: its inline "off" read is unchanged (no applyCellGate under off) and its inputs carry a mode only under trend.
  const ea = readFileSync(new URL("../src/ea-signal.mjs", import.meta.url), "utf8");
  assert.ok(ea.includes('const celled = String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase() === "off" ? ranged : applyCellGate(ranged, await cellGateInputs(env, { now }));'));
  assert.ok(ea.includes('probation, ...(mode === "trend" ? { mode } : {}) };'));
  // The behaviour fingerprint (every switch at its default) holds.
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});

test("CGT-6 the pre-council gates read the same mode: trend holds no side for the evidence, still for the trend", async () => {
  const plan = { entry: 1, stop: 0, tp1: 2, rrr: { tp1: 1 } };
  const guards = { strategy_execution: true, consensus: { long: [{ id: "zone_pullback", voice: 1 }], short: [{ id: "range_fade", voice: 1 }] },
    long: { allowed: true, checks: [], plans: { zone_pullback: { status: "live", plan } }, plan }, short: { allowed: true, checks: [], plans: { range_fade: { status: "live", plan } }, plan } };
  const inputs = { htf: down, cells: [cell("range_fade", "SELL", "with", 2, 0.4, "collecting")], structure: null, probation: null };
  const shortHeld = (r) => r.checks.short.map((c) => c.id);
  assert.deepEqual(shortHeld(pg.preCouncilGates(guards, { cellInputs: inputs })), ["pre_cell_gate"]);
  assert.deepEqual(shortHeld(pg.preCouncilGates(guards, { cellInputs: { ...inputs, mode: "trend" } })), []);
  assert.deepEqual(shortHeld(pg.preCouncilGates(guards, { cellInputs: { ...inputs, htf: { h4: "up", d1: "up", trend: "up" }, mode: "trend" } })), ["pre_cell_gate"], "against the trend");
  const readers = { events: async () => [], htfBars: async () => ({ h4: [], d1: [], h1: [] }), planLearning: async () => ({ cells: [] }) };
  const now = Date.parse("2026-12-04T03:00:00Z");
  const kv = { get: async () => null };
  const on = await pg.preCouncilFacts({ SIGNAL_CACHE: kv }, { now, guards, readers });
  assert.deepEqual(Object.keys(on.cellInputs), ["htf", "cells", "structure", "probation"], "on: today's inputs");
  const trend = await pg.preCouncilFacts({ SIGNAL_CACHE: kv, RANGE_CELL_GATE: "trend" }, { now, guards, readers });
  assert.deepEqual([trend.cellGate, trend.cellInputs.mode], [true, "trend"]);
  assert.deepEqual([(await pg.preCouncilFacts({ SIGNAL_CACHE: kv, RANGE_CELL_GATE: "off" }, { now, guards, readers })).cellGate], [false]);
});

test("CGT-7 trend composes with CELL_GATE_EVIDENCE_MODE on (#857): evidence picks the cells, trend drops only their count", async () => {
  // The learned state: the live cells and the cells with every decision's range plans (cells_all).
  const state = {
    cells: [cell("range_fade", "SELL", "with", 2, 0.4, "collecting"), cell("sweep_reversal", "BUY", "against", 3, 0.5, "collecting")],
    cells_all: [cell("range_fade", "SELL", "with", 33, 0.2, "pass"), cell("sweep_reversal", "BUY", "against", 40, 0.25, "pass")]
  };
  const gate = (sig, env, extra = {}) => applyCellGate(sig, { htf: down, cells: regateCells(gateCellsOf(state, env), cellGateOf(env)), structure: confirmed, probation: probationFrom(null), ...(rangeCellGateMode(env) === "trend" ? { mode: "trend" } : {}), ...extra });
  const envs = { on_off: {}, on_on: { CELL_GATE_EVIDENCE_MODE: "on" }, trend_off: { RANGE_CELL_GATE: "trend" }, trend_on: { RANGE_CELL_GATE: "trend", CELL_GATE_EVIDENCE_MODE: "on" } };
  // A with cell: held only under on + live cells; trend trades it whichever cells; the stamp follows the evidence mode.
  const fade = Object.fromEntries(Object.entries(envs).map(([k, e]) => { const g = gate(sig("range_fade", "SELL"), e); return [k, [g.side, g.cell_gate]]; }));
  assert.deepEqual(fade, { on_off: ["NONE", "collecting:2:0.4"], on_on: ["SELL", "pass:33:0.2"], trend_off: ["SELL", "collecting:2:0.4"], trend_on: ["SELL", "pass:33:0.2"] });
  // A counter-trend reversal: trend never graduates it by itself; it graduates when the cell the evidence mode reads passes.
  const rev = Object.fromEntries(Object.entries(envs).map(([k, e]) => { const g = gate(sig("sweep_reversal", "BUY"), e); return [k, [g.side, g.probation_state, g.risk_scale ?? 1]]; }));
  assert.deepEqual(rev, { on_off: ["BUY", "probation", 0.5], on_on: ["BUY", "graduated", 1], trend_off: ["BUY", "probation", 0.5], trend_on: ["BUY", "graduated", 1] });
  // The owner's bar applies to the evidence cells under trend too (a 40-setup bar: cells_all's fade cell collects, still trades).
  const bar = { RANGE_CELL_GATE: "trend", CELL_GATE_EVIDENCE_MODE: "on", CELL_GATE_MIN_SETUPS: "40" };
  assert.deepEqual([gate(sig("range_fade", "SELL"), bar).side, gate(sig("range_fade", "SELL"), bar).cell_gate], ["SELL", "collecting:33:0.2"]);
  // A range fade against the trend still holds in every combination.
  for (const e of Object.values(envs)) assert.equal(gate(sig("range_fade", "BUY"), e).awaiting_reason, "htf_against");
  // The pre-council gates read both: the evidence cells (gateCellsOf) and the trend mode.
  const readers = { events: async () => [], htfBars: async () => ({ h4: [], d1: [], h1: [] }), planLearning: async () => state };
  const plan = { entry: 1, stop: 0, tp1: 2, rrr: { tp1: 1 } };
  const guards = { strategy_execution: true, consensus: { long: [], short: [{ id: "range_fade", voice: 1 }] }, long: { allowed: true, checks: [], plans: {}, plan: null }, short: { allowed: true, checks: [], plans: { range_fade: { status: "live", plan } }, plan } };
  const f = await pg.preCouncilFacts({ SIGNAL_CACHE: { get: async () => null }, ...envs.trend_on }, { now: Date.parse("2026-12-05T06:00:00Z"), guards, readers });
  assert.deepEqual([f.cellInputs.mode, f.cellInputs.cells.map((c) => c.setups)], ["trend", [33, 40]]);
});
