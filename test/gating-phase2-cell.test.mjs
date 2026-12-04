// Gating phase 2, PR-G2.4: the owner's range cell bar (FS1 CELL_GATE_MIN_SETUPS, CELL_GATE_MIN_MEAN_R). Synthetic only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CELL_GATE, CELL_GATE_BOUNDS, cellBarValueOf, cellGateMinSetups, cellGateMinMeanR, cellGateOf, regateCells, cellStatus, applyCellGate } from "../src/htf-cells.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { thresholdPart } from "../src/gating-view.mjs";
import { ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { readKnobSince } from "../src/council-knob-owner.mjs";
import { KNOBS_KEY } from "../src/council-knobs.mjs";

const row = (key) => FEATURE_SWITCHES.find((e) => e.key === key);
const cell = (setups, mean_r, over = {}) => ({ agent: "range_fade", side: "SELL", context: "with", setups, mean_r, status: cellStatus(setups, mean_r), ...over });

test("G24-1 the bounds and steps; anything outside or off a step reads as the code's bar", () => {
  assert.deepEqual(CELL_GATE, { min_setups: 30, min_mean_r: 0.1 }, "the code's bar is unchanged");
  assert.deepEqual(CELL_GATE_BOUNDS.min_setups, { min: 20, max: 60, step: 5 });
  assert.deepEqual(CELL_GATE_BOUNDS.min_mean_r, { min: 0, max: 0.3, step: 0.05 });
  assert.deepEqual(cellGateOf({}), { min_setups: 30, min_mean_r: 0.1 });
  assert.deepEqual(cellGateOf({ CELL_GATE_MIN_SETUPS: "20", CELL_GATE_MIN_MEAN_R: "0" }), { min_setups: 20, min_mean_r: 0 });
  assert.deepEqual(cellGateOf({ CELL_GATE_MIN_SETUPS: " 60 ", CELL_GATE_MIN_MEAN_R: "0.30" }), { min_setups: 60, min_mean_r: 0.3 });
  for (const raw of ["15", "65", "22", "x", "", " ", null, undefined]) assert.equal(cellGateMinSetups({ CELL_GATE_MIN_SETUPS: raw }), 30, String(raw));
  for (const raw of ["-0.05", "0.35", "0.12", "abc", ""]) assert.equal(cellGateMinMeanR({ CELL_GATE_MIN_MEAN_R: raw }), 0.1, String(raw));
  assert.equal(cellBarValueOf("0.15", CELL_GATE_BOUNDS.min_mean_r, 0.1), 0.15, "floating steps land exactly");
  assert.deepEqual([...row("CELL_GATE_MIN_SETUPS").values], ["20", "25", "30", "35", "40", "45", "50", "55", "60"]);
  assert.deepEqual([...row("CELL_GATE_MIN_MEAN_R").values], ["0", "0.05", "0.1", "0.15", "0.2", "0.25", "0.3"]);
  for (const k of ["CELL_GATE_MIN_SETUPS", "CELL_GATE_MIN_MEAN_R"]) {
    const e = row(k);
    assert.deepEqual([e.group, e.emergency_stop, e.era_switch, e.restarts_mode_evidence, e.worker, e.config_value], ["plans", false, false, false, "ai", null], k);
    assert.equal(e.read(undefined), e.default_value, `${k}: the default is the code's`);
  }
  assert.deepEqual([row("CELL_GATE_MIN_SETUPS").default_value, row("CELL_GATE_MIN_MEAN_R").default_value], ["30", "0.1"]);
});

test("G24-2 regateCells: the code's bar returns the stored cells as they are; another bar re-reads each status", () => {
  const cells = [cell(25, 0.12), cell(35, 0.12), cell(40, 0.05), cell(31, 0)];
  assert.deepEqual(cells.map((c) => c.status), ["collecting", "pass", "below_bar", "below_bar"]);
  assert.equal(regateCells(cells, cellGateOf({})), cells, "the code's bar: the same array, byte-equal");
  assert.deepEqual(regateCells(cells, { min_setups: 20, min_mean_r: 0.1 }).map((c) => c.status), ["pass", "pass", "below_bar", "below_bar"], "fewer setups needed");
  assert.deepEqual(regateCells(cells, { min_setups: 30, min_mean_r: 0.2 }).map((c) => c.status), ["collecting", "below_bar", "below_bar", "below_bar"], "a higher mean needed");
  assert.deepEqual(regateCells(cells, { min_setups: 30, min_mean_r: 0 }).map((c) => c.status), ["collecting", "pass", "pass", "pass"], "+0.00R: a flat record passes");
  assert.deepEqual(regateCells(cells, { min_setups: 60, min_mean_r: 0.1 }).map((c) => c.status), ["collecting", "collecting", "collecting", "collecting"]);
  assert.deepEqual(regateCells(null, { min_setups: 20, min_mean_r: 0 }), []);
  assert.deepEqual(cells.map((c) => c.status), ["collecting", "pass", "below_bar", "below_bar"], "the stored cells are not mutated");
});

test("G24-3 the gate (applyCellGate, unchanged) follows the regated status: a held signal trades under a lower bar and the reverse", () => {
  const sig = { signal_id: "s1", side: "SELL", action: "SELL_LIMIT", trade_agent: "range_fade", entry: 1, stop: 2, tp1: 0.5 };
  const htf = { trend: "down", h4: "down", d1: "down" };
  const cells = [cell(25, 0.12)];
  assert.equal(applyCellGate(sig, { htf, cells }).awaiting_reason, "cell_collecting", "the code's bar: 25 of 30");
  const low = applyCellGate(sig, { htf, cells: regateCells(cells, cellGateOf({ CELL_GATE_MIN_SETUPS: "25" })) });
  assert.deepEqual([low.side, low.cell_gate, low.awaiting_reason], ["SELL", "pass:25:0.12", undefined]);
  const high = applyCellGate(sig, { htf, cells: regateCells([cell(35, 0.12)], cellGateOf({ CELL_GATE_MIN_MEAN_R: "0.15" })) });
  assert.deepEqual([high.side, high.awaiting_reason], ["NONE", "cell_below_bar"]);
});

test("G24-4 wiring: the signal's gate inputs regate under the bar in force; the engine's hashed code is untouched; the Gating row", () => {
  const ea = readFileSync(new URL("../src/ea-signal.mjs", import.meta.url), "utf8");
  const fn = ea.slice(ea.indexOf("async function cellGateInputs("), ea.indexOf("async function cellGateBase("));
  // CGE1: the cells (live, or live + range_all under CELL_GATE_EVIDENCE_MODE "on") are regated under the bar in force.
  assert.match(fn, /regateCells\(gateCellsOf\(\{ cells: base\.cells, cells_all: cellsAll \}, env\), cellGateOf\(env\)\)/);
  const hashed = Object.values(ENGINE_CODE).flatMap(([, names]) => names);
  for (const n of ["cellGateInputs", "cellGateBase", "regateCells", "cellGateOf", "cellStatus", "cellRecords", "gateCellsOf"]) assert.ok(!hashed.includes(n), `${n} is not in ENGINE_CODE`);
  assert.ok(hashed.includes("applyCellGate") && hashed.includes("eaSignal"), "the gate and the signal stay hashed, as they are");
  assert.deepEqual(thresholdPart({}, { mode: "range" }).cell_gate, { min_setups: 30, min_mean_r: 0.1, code: { min_setups: 30, min_mean_r: 0.1 }, agents: ["range_fade", "sweep_reversal"] });
  assert.deepEqual(thresholdPart({ CELL_GATE_MIN_SETUPS: "45", CELL_GATE_MIN_MEAN_R: "0.2" }, { mode: "range" }).cell_gate.min_setups, 45);
  assert.equal(thresholdPart({ CELL_GATE_MIN_MEAN_R: "0.2" }, { mode: "range" }).cell_gate.min_mean_r, 0.2);
});

test("G24-5 add-on: /api/gating's knob rows carry when the live value was set, the tuner's too (additive; the owner's block unchanged)", async () => {
  const T = Date.UTC(2026, 0, 2, 3, 4, 5);
  const live = { "decision.min_confidence": { value: 0.45, since_ms: T }, "decision.min_rrr.intraday": { value: 1.6, from: 1.5, by: "owner", since_ms: T + 60_000, prior: null }, "decision.quorum_min.intraday": { value: 0.55 } };
  const kv = { get: async (k) => (k === KNOBS_KEY ? JSON.stringify({ version: 1, live, held: {}, retired: [] }) : null) };
  const since = await readKnobSince({ SIGNAL_CACHE: kv });
  assert.deepEqual(since, { "decision.min_confidence": "2026-01-02T03:04:05.000Z", "decision.min_rrr.intraday": "2026-01-02T03:05:05.000Z" }, "no since_ms: absent");
  assert.deepEqual(await readKnobSince({}), {});
  assert.deepEqual(await readKnobSince({ SIGNAL_CACHE: { get: async () => "not json" } }), {});
  const knobs = { "decision.min_confidence": 0.45, "decision.min_rrr.intraday": 1.6, "decision.quorum_min.intraday": 0.55 };
  const owned = { "decision.min_rrr.intraday": { since: "2026-01-02T03:05:05.000Z", from: 1.5, revert: null } };
  const rows = Object.fromEntries(thresholdPart({}, { mode: "intraday", knobs, owned, since }).knobs.map((k) => [k.id, k]));
  assert.deepEqual([rows["decision.min_confidence"].set_by, rows["decision.min_confidence"].since, rows["decision.min_confidence"].owner], ["tuner", "2026-01-02T03:04:05.000Z", null]);
  assert.deepEqual([rows["decision.min_rrr.intraday"].set_by, rows["decision.min_rrr.intraday"].since, rows["decision.min_rrr.intraday"].owner.since], ["owner", "2026-01-02T03:05:05.000Z", "2026-01-02T03:05:05.000Z"]);
  assert.deepEqual([rows["decision.quorum_min.intraday"].set_by, rows["decision.quorum_min.intraday"].since], ["tuner", null]);
  assert.equal(rows["decision.min_rrr.swing"].since, null, "a code value has no since");
  assert.equal(thresholdPart({}, { mode: "intraday", knobs: {}, since }).knobs.find((k) => k.id === "decision.min_confidence").since, null, "a since without a live value is not shown");
});
