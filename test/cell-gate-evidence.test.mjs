// CGE1 (the owner 2026-12-04, relayed by the orchestrator: "ini juga tidak akan pernah ada setup : ... cell_collecting /
// sweep_reversal SELL (neutral): collecting evidence, 0/30 setups"): every decision's range plans as the range cells'
// evidence (plan_setups source range_all), and CELL_GATE_EVIDENCE_MODE off | record | on for who reads them
// (src/plan-learning.mjs). No network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pl from "../src/plan-learning.mjs";
import { applyCellGate, regateCells, cellGateOf, CELL_GATE } from "../src/htf-cells.mjs";
import { cellEvidencePart } from "../src/gating-view.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const M1 = 60_000, M15 = 15 * M1, HOUR = 60 * M1;
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const keyOf = (closeMs) => `OANDA:XAUUSD:15:${closeMs - M15}`;
const SR_SHORT = { entry: 4020, stop: 4030, tp1: 4005, at_level: false };
const SR_LONG = { entry: 4000, stop: 3990, tp1: 4015, at_level: false };
const plans = () => ({ long: { sweep_reversal: SR_LONG, zone_pullback: { entry: 3999, stop: 3989, tp1: 4014, at_level: false } }, short: { sweep_reversal: SR_SHORT } });

function insertDecision(db, closeMs, { stance = "WAIT", plans: p = plans(), regime = "normal-trending" } = {}) {
  db.raw.exec("CREATE TABLE IF NOT EXISTS engine_decisions (decision_key TEXT PRIMARY KEY, bar_close TEXT NOT NULL, decided_at TEXT NOT NULL, stance TEXT NOT NULL, decision_json TEXT NOT NULL)");
  const trade = stance === "WAIT" ? {} : stance === "SELL" ? { side: "SELL", entry: 4020, stop: 4030, tp: 4005, action: "ENTER_LIMIT" } : { side: "BUY", entry: 4000, stop: 3990, tp: 4015, action: "ENTER_LIMIT" };
  db.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, decision_json) VALUES (?, ?, ?, ?, ?)")
    .run(keyOf(closeMs), iso(closeMs), iso(closeMs + M1), stance, JSON.stringify({ trading_mode: "intraday", context: { regime_1h: regime }, strategy: { atr_h1: 10 }, strategy_plans: p, trade }));
}
const rising = (from, n = 300) => Array.from({ length: n }, (_, i) => ({ open_time: iso(from + i * M1), close_time: iso(from + (i + 1) * M1), open: 4000 + i * 0.25, high: 4000.5 + i * 0.25, low: 3999.5 + i * 0.25, close: 4000.25 + i * 0.25 }));
const envOf = (extra = {}) => ({ DB: d1(), SIGNAL_CACHE: kv(), ...extra });
const reset = () => pl.resetPlanLearningSchemaCacheForTests();
const rowsOf = (env) => env.DB.raw.prepare("SELECT setup_key, decision_key, agent, side, source, status FROM plan_setups ORDER BY setup_key").all().map((r) => ({ ...r }));

test("CGE-1 the switch: off by default, record and on as set; the FS1 row (record in wrangler); outside the engine's hashed code", () => {
  assert.equal(pl.cellEvidenceMode({}), "off");
  assert.equal(pl.cellEvidenceMode({ CELL_GATE_EVIDENCE_MODE: " RECORD " }), "record");
  assert.equal(pl.cellEvidenceMode({ CELL_GATE_EVIDENCE_MODE: "on" }), "on");
  assert.equal(pl.cellEvidenceMode({ CELL_GATE_EVIDENCE_MODE: "yes" }), "off", "an unknown value reads off");
  const row = FEATURE_SWITCHES.find((e) => e.key === "CELL_GATE_EVIDENCE_MODE");
  assert.deepEqual([row.values, row.default_value, row.config_value, row.group], [["on", "record", "off"], "off", "record", "plans"]);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"CELL_GATE_EVIDENCE_MODE": "record",/);
  const hashed = Object.values(ENGINE_CODE).flatMap(([, names]) => names);
  for (const n of ["gateCellsOf", "cellEvidenceMode", "cellEvidence", "rangeAllSetupsFrom"]) assert.ok(!hashed.includes(n), `${n} is not in ENGINE_CODE`);
  assert.equal(Object.keys(ENGINE_CODE).includes("plan-learning"), false);
});

test("CGE-2 range_all: a WAIT decision's range plans on both sides; a SELL decision's other side only (its own side is live); no other agent", () => {
  const row = (closeMs, stance, side = stance === "WAIT" ? null : stance) => ({ decision_key: keyOf(closeMs), decided_at: iso(closeMs + M1), stance, side, atr_h1: 10, mode: "intraday", regime: "normal-trending", plans: JSON.stringify(plans()) });
  const out = pl.rangeAllSetupsFrom([row(T0, "WAIT"), row(T0 + 2 * HOUR, "SELL"), row(T0 + 4 * HOUR, "BUY", "SELL")]);
  assert.deepEqual(out.map((s) => [s.setup_key, s.side, s.agent, s.source]), [
    [`rangeall:${keyOf(T0)}:BUY:sweep_reversal`, "BUY", "sweep_reversal", "range_all"],
    [`rangeall:${keyOf(T0)}:SELL:sweep_reversal`, "SELL", "sweep_reversal", "range_all"],
    [`rangeall:${keyOf(T0 + 2 * HOUR)}:BUY:sweep_reversal`, "BUY", "sweep_reversal", "range_all"],
    // A BUY stance whose trade side is not its stance records no live setup (loadDecisions): both sides are range_all.
    [`rangeall:${keyOf(T0 + 4 * HOUR)}:BUY:sweep_reversal`, "BUY", "sweep_reversal", "range_all"],
    [`rangeall:${keyOf(T0 + 4 * HOUR)}:SELL:sweep_reversal`, "SELL", "sweep_reversal", "range_all"]
  ]);
  assert.ok(out.every((s) => s.agent !== "zone_pullback"), "only the range strategies");
});

test("CGE-3 the run records range_all whatever the switch, de-duplicated with live, replayed on the control arm; the live rows are as before", async () => {
  const runOnce = async (extra) => {
    reset();
    const env = envOf(extra);
    insertDecision(env.DB, T0);                      // WAIT: both sides range_all
    insertDecision(env.DB, T0 + HOUR, { stance: "SELL" }); // SELL: its SELL plans live, its BUY plan range_all
    const out = await pl.runPlanLearning(env, { now: T0 + 5 * HOUR, bars: rising(T0) });
    return { env, out, rows: rowsOf(env) };
  };
  const off = await runOnce({}), rec = await runOnce({ CELL_GATE_EVIDENCE_MODE: "record" });
  for (const r of [off, rec]) {
    assert.deepEqual(r.rows.filter((x) => x.agent === "sweep_reversal").map((x) => [x.source, x.side, x.decision_key === keyOf(T0) ? "wait" : "sell"]).sort(), [
      ["live", "SELL", "sell"], ["range_all", "BUY", "sell"], ["range_all", "BUY", "wait"], ["range_all", "SELL", "wait"]
    ].sort(), "no plan is both live and range_all (by decision and side)");
  }
  assert.deepEqual(off.rows.filter((x) => x.source !== "range_all"), rec.rows.filter((x) => x.source !== "range_all"), "the live rows do not depend on the switch");
  const res = off.env.DB.raw.prepare("SELECT results_json FROM plan_setups WHERE source = 'range_all' AND status = 'resolved'").all().map((r) => Object.keys(JSON.parse(r.results_json)));
  assert.ok(res.length > 0 && res.every((k) => k.length === 1 && k[0] === pl.CONTROL_ARM), "the control arm only");
  assert.equal("range_all" in off.out, false, "off: the run's result as before");
  assert.equal(rec.out.range_all.added, 3);
  // Off: the learned state is today's (no cells_all, no cell_evidence); record adds them.
  const st = async (env) => JSON.parse(await env.SIGNAL_CACHE.get(pl.PLAN_LEARNING_KEY));
  const offState = await st(off.env), recState = await st(rec.env);
  assert.equal("cells_all" in offState || "cell_evidence" in offState, false);
  assert.deepEqual(recState.cells, offState.cells, "the live cells are unchanged");
  assert.equal(recState.cell_evidence.mode, "record");
  assert.ok(Array.isArray(recState.cells_all));
  // A second run reads the stored range_all rows and adds nothing twice.
  const again = await pl.runPlanLearning(rec.env, { now: T0 + 5 * HOUR + M15, bars: rising(T0) });
  assert.equal(again.range_all.added, 0);
  assert.equal(rowsOf(rec.env).filter((x) => x.source === "range_all").length, 3);
});

test("CGE-4 off and record are byte-equal on the gate; on reads live + range_all; the bar is unchanged", () => {
  const live = [{ agent: "sweep_reversal", side: "SELL", context: "with", setups: 47, mean_r: 0.246, status: "pass" }];
  const all = [...live, { agent: "sweep_reversal", side: "SELL", context: "neutral", setups: 31, mean_r: 0.2, status: "pass" }];
  const state = { cells: live, cells_all: all };
  const sig = { side: "SELL", trade_agent: "sweep_reversal", signal_id: "s1", action: "SELL_LIMIT", entry: 1, stop: 2, tp1: 0.5 };
  const htf = { trend: "mixed", h4: "down", d1: "up" };
  const gate = (env) => applyCellGate(sig, { htf, cells: regateCells(pl.gateCellsOf(state, env), cellGateOf(env)) });
  const off = gate({}), rec = gate({ CELL_GATE_EVIDENCE_MODE: "record" }), on = gate({ CELL_GATE_EVIDENCE_MODE: "on" });
  assert.equal(JSON.stringify(rec), JSON.stringify(off), "record is off byte for byte");
  assert.deepEqual([off.awaiting_reason, off.cell_gate], ["cell_collecting", "collecting:0:na"]);
  assert.deepEqual([on.awaiting_reason, on.side, on.cell_gate], [undefined, "SELL", "pass:31:0.2"]);
  // The owner's bar still applies to range_all's cells (40 setups: 31 collects).
  assert.equal(applyCellGate(sig, { htf, cells: regateCells(pl.gateCellsOf(state, { CELL_GATE_EVIDENCE_MODE: "on", CELL_GATE_MIN_SETUPS: "40" }), cellGateOf({ CELL_GATE_MIN_SETUPS: "40" })) }).awaiting_reason, "cell_collecting");
  // No cells_all yet (a state built under off): on reads the live cells.
  assert.deepEqual(pl.gateCellsOf({ cells: live }, { CELL_GATE_EVIDENCE_MODE: "on" }), live);
  assert.deepEqual(pl.gateCellsOf(null, {}), []);
  // The two readers of the gate's cells use it (the EA signal and the pre-council gate).
  for (const f of ["../src/ea-signal.mjs", "../src/pre-council-gates.mjs"]) assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /regateCells\(gateCellsOf\(/, f);
  // The mode selector never reads range_all.
  const ms = readFileSync(new URL("../src/mode-selector.mjs", import.meta.url), "utf8");
  assert.equal((ms.match(/source <> \?/g) || []).length, 2);
});

test("CGE-5 the record view: each cell live and with every decision's plans, statuses under the bar in force; null while off", () => {
  const row = (i, agent, side, htf, r) => ({ decision_key: `k${i}`, agent, side, htf, results: { [pl.CONTROL_ARM]: { r } } });
  const live = [row(1, "sweep_reversal", "SELL", "with", 0.3)];
  const all = [row(1, "sweep_reversal", "SELL", "with", 0.3), ...Array.from({ length: 30 }, (_, i) => row(10 + i, "sweep_reversal", "SELL", "neutral", 0.2))];
  const ev = pl.cellEvidence(live, all);
  assert.deepEqual(ev.rows.map((c) => [c.side, c.context, c.n_live, c.n_range_all, c.live.status, c.with_range_all.setups, c.with_range_all.status]), [
    ["SELL", "neutral", 0, 30, "collecting", 30, "pass"],
    ["SELL", "with", 1, 0, "collecting", 1, "collecting"]
  ], "the same decision, agent and side counts once (live first)");
  const state = { cell_evidence: { mode: "record", cells: ev.rows } };
  assert.equal(cellEvidencePart(state, {}), null, "off: no part");
  const part = cellEvidencePart(state, { CELL_GATE_EVIDENCE_MODE: "record", CELL_GATE_MIN_SETUPS: "35" });
  assert.deepEqual([part.gate_reads, part.bar.min_setups, part.cells[0].with_range_all.status], ["live", 35, "collecting"], "regated under the owner's bar");
  assert.equal(cellEvidencePart(state, { CELL_GATE_EVIDENCE_MODE: "on" }).gate_reads, "live+range_all");
  assert.doesNotMatch(JSON.stringify(part), /entry|stop|tp1|40\d\d/, "no price");
});

test("CGE-6 the 2026-12-03 case: sweep_reversal SELL neutral had no live setup, its plans sat in WAIT decisions; range_all counts them", async () => {
  reset();
  const env = envOf({ CELL_GATE_EVIDENCE_MODE: "record" });
  // Twelve WAIT decisions with a fresh sweep_reversal short plan each (a new target each time: a new setup), no SELL stance.
  for (let i = 0; i < 12; i += 1) insertDecision(env.DB, T0 + i * HOUR, { plans: { short: { sweep_reversal: { entry: 4020 + i, stop: 4030 + i, tp1: 4005 + i, at_level: false } } } });
  await pl.runPlanLearning(env, { now: T0 + 14 * HOUR, bars: rising(T0, 900) });
  // The H4/D1 context: neutral for SELL (as on 12-03); the tagger needs bars it does not have here, so set it as it would.
  env.DB.raw.prepare("UPDATE plan_setups SET htf = 'neutral' WHERE agent = 'sweep_reversal'").run();
  env.DB.raw.prepare("UPDATE plan_setups SET status = 'resolved', results_json = ? WHERE status <> 'resolved' AND source = 'range_all'").run(JSON.stringify({ [pl.CONTROL_ARM]: { s: "stop", r: -1, f: 1 } }));
  await env.SIGNAL_CACHE.put(pl.PLAN_LEARNING_KEY, "null"); // the rows were edited by hand above: rebuild the state
  const out = await pl.runPlanLearning(env, { now: T0 + 14 * HOUR + M15, bars: rising(T0, 900) });
  assert.equal(out.status, "ok");
  const st = JSON.parse(await env.SIGNAL_CACHE.get(pl.PLAN_LEARNING_KEY));
  const cell = st.cell_evidence.cells.find((c) => c.agent === "sweep_reversal" && c.side === "SELL" && c.context === "neutral");
  assert.deepEqual([cell.n_live, cell.n_range_all, cell.live.setups, cell.with_range_all.setups], [0, 12, 0, 12]);
  assert.equal(st.cells.find((c) => c.agent === "sweep_reversal" && c.side === "SELL" && c.context === "neutral"), undefined, "the live cells (the gate under record) are as before");
  assert.equal(st.cells_all.find((c) => c.agent === "sweep_reversal" && c.side === "SELL" && c.context === "neutral").setups, 12);
  assert.equal(CELL_GATE.min_setups, 30, "the bar is unchanged");
});

test("CGE-7 one plan seen by both streams counts once: a live plan repeated on a later WAIT (or the reverse) within the setup gap", () => {
  const setup = (key, openedMs, lastMs, { stop = 4030, tp1 = 4005, side = "SELL", agent = "sweep_reversal", r = 1 } = {}) => ({ decision_key: key, agent, side, htf: "neutral", opened_ms: openedMs, last_seen_ms: lastMs, stop, tp1, atr_h1: 10, results: { [pl.CONTROL_ARM]: { r } } });
  // The SELL decision at T0 records the live setup; the WAIT decisions at T0+15m and T0+30m repeat the same plan (range_all).
  const live = [setup("k0", T0, T0)];
  const repeat = setup("k1", T0 + M15, T0 + 2 * M15);
  const n = (liveRows, allRows) => pl.cellEvidence(liveRows, allRows).rows.find((c) => c.side === "SELL" && c.context === "neutral");
  assert.deepEqual([n(live, [repeat]).n_live, n(live, [repeat]).n_range_all, n(live, [repeat]).with_range_all.setups], [1, 0, 1], "the repeat continues the live setup");
  // The reverse: the WAIT decisions first (range_all), then a SELL decision within the gap with the same plan (live).
  const early = setup("k2", T0 - 2 * M15, T0 - M15);
  assert.equal(n(live, [early]).n_range_all, 0, "a live setup continuing a range_all one");
  // Not the same plan: beyond the gap, another stop or target, another side or agent.
  assert.equal(n(live, [setup("k3", T0 + 3 * M15, T0 + 3 * M15)]).n_range_all, 1, "45 minutes later: a new setup");
  assert.equal(n(live, [setup("k4", T0 + M15, T0 + M15, { stop: 4031 })]).n_range_all, 1, "the stop moved over 0.05 ATR");
  assert.equal(n(live, [setup("k5", T0 + M15, T0 + M15, { tp1: 4004 })]).n_range_all, 1, "the target moved over 0.05 ATR");
  assert.equal(pl.cellEvidence(live, [setup("k6", T0 + M15, T0 + M15, { agent: "range_fade" })]).rows.find((c) => c.agent === "range_fade").n_range_all, 1, "another agent");
  assert.equal(pl.sameRangePlan(live[0], { ...repeat, side: "BUY" }), false, "another side");
  assert.equal(pl.sameRangePlan(live[0], { ...repeat, stop: undefined }), false, "no prices: never merged (the decision-key rule still applies)");
  assert.equal(pl.sameRangePlan(live[0], repeat), true);
  assert.equal(pl.sameRangePlan(repeat, live[0]), true, "symmetric");
});
