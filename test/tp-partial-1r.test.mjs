// TP_PARTIAL_1R_MODE, "Partial 1R + trail" (owner 2026-12-12 via the orchestrator: "Partial 1R + trail", "Record + jalur
// on", option (b) "one PR, record + on, hash re-pinned"). src/tp-partial-1r.mjs, src/omega-engine.mjs partial1rPlan, the
// v4 stamp and the era token in src/ledger-omega4.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planIntents, manageIntents, OMEGA_DEFAULTS, partial1rLot, partial1rPlan, partial1rFired, partial1rId, partial1rBeId, TP_PARTIAL_1R_RULE } from "../src/omega-engine.mjs";
import { positionCostPx } from "../src/profit-lock-gate.mjs";
import { tpPartial1rMode, TP_PARTIAL_1R_MODES, TP_PARTIAL_1R_VERSION, p1rTrack, p1rMinute, p1rClose, p1rOnStatus, p1rStamp } from "../src/tp-partial-1r.mjs";
import { replayOmega4, nextEra, withTpPartial1rEra, readTpPartial1rEra, tpPartial1rHistory, TP_PARTIAL_1R_ERA_TOKEN, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES, sha256Hex } from "../src/ledger-omega4.mjs";
import { FEATURE_SWITCHES, FEATURE_SWITCH_OVERRIDE_KEY } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { handInputs, replayScenarios } from "./fixtures/omega-market-path.mjs";
import { v4ReplayScenarios, decision, sellTrade, dec, path, lerp, levels, base, C, M1, WARM } from "./fixtures/omega-v4-replay.mjs";
import { engineBehaviourSource } from "./fixtures/engine-behaviour.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-12T10:00:00Z");
const SYM = (bid, over = {}) => ({ name: "XAUUSD", digits: 2, point: 0.01, spread_points: 20, stops_level_points: 0, volume_min: 0.01, volume_step: 0.01, bid, ask: Math.round((bid + 0.2) * 100) / 100, ...over });
// A BUY 0.04 lots at 4000, stop 3990 (R = 10), target 4060 (6R: the ladder's thirds rung is at 4020, 2R).
const POS = (over = {}) => ({ ticket: 7, side: "BUY", volume: 0.04, open_price: 4000, sl: 3990, tp: 4060, source: "omega", magic: 920200, intent_id: "open:1:B", opened_ms: NOW - 3_600_000, ...over });
const META = { "open:1:B": { mode: "scalp", r_dist: 10 } };
const S = { ...OMEGA_DEFAULTS, enabled: true };
// The planner always passes the ladder's candles; {} (none closed yet) means no ladder lock, so the 1R step shows alone.
const manage = ({ position = POS(), bid = 4010.5, settings = S, recent = [], mode = "on", sym = null, log = null } = {}) =>
  manageIntents({ positions: [position], sym: sym ?? SYM(bid), settings, signal: null, recentIntentIds: recent, now: NOW, positionMeta: META, candles: {}, ...(mode ? { partial1r: mode } : {}), ...(log ? { partial1rLog: log } : {}) });
const beOf = (position = POS(), bid = 4010.5) => Math.round((4000 + Math.max(0.4, positionCostPx(SYM(bid), S, position))) * 100) / 100;

// ------------------------------------------------------------------ the switch

test("P1R-1 the switch: off by default, record and on by name; the FS1 row (plans, honest text), wrangler record, no era or mode-evidence row", () => {
  assert.deepEqual([...TP_PARTIAL_1R_MODES], ["off", "record", "on"]);
  assert.equal(tpPartial1rMode({}), "off");
  assert.equal(tpPartial1rMode({ TP_PARTIAL_1R_MODE: " ON " }), "on");
  assert.equal(tpPartial1rMode({ TP_PARTIAL_1R_MODE: "record" }), "record");
  assert.equal(tpPartial1rMode({ TP_PARTIAL_1R_MODE: "yes" }), "off");
  assert.match(read("wrangler.jsonc"), /"TP_PARTIAL_1R_MODE": "record",/);
  assert.doesNotMatch(read("wrangler.jsonc"), /"TP_PARTIAL_1R_MODE": "on"/, "never on in the config: the owner flips it");
  assert.doesNotMatch(read("wrangler.preview.jsonc"), /TP_PARTIAL_1R_MODE/);
  const row = FEATURE_SWITCHES.find((x) => x.key === "TP_PARTIAL_1R_MODE");
  assert.ok(row);
  assert.deepEqual([row.group, row.default_value, row.config_value, row.worker, row.write, row.era_switch, row.restarts_mode_evidence, row.emergency_stop, row.read_only], ["plans", "off", "record", "ai", "feature-switch", false, false, false, false]);
  assert.deepEqual([...row.values], ["on", "record", "off"]);
  assert.deepEqual(["on", "record", "off", "x", undefined].map((v) => row.read(v)), ["on", "record", "off", "off", "off"]);
  for (const words of ["1R past the entry", "half the volume", "break-even", "0.02 lots", "at most once per position", "TP ladder partial", "new Omega parity era", "record: Omega and the Position Manager are unchanged", "R and times only", "off: nothing is computed"]) assert.ok(row.description.includes(words), words);
  // Not an Omega setting, so not a member of ERA_SWITCHES; "on" is its own era token instead (P1R-9).
  assert.equal("tp_partial_1r" in OMEGA_DEFAULTS, false);
  assert.equal(ERA_SWITCHES.includes("TP_PARTIAL_1R_MODE"), false);
  // It manages open positions only: the mode evidence's rule version does not read it.
  assert.equal(ruleVersionOf({ TP_PARTIAL_1R_MODE: "on" }), ruleVersionOf({}));
});

// ------------------------------------------------------------------ off and record: today's engine byte for byte

/** The engine's outputs over the committed fixtures (as engine-behaviour.mjs writes them) with the planner given `mode`. */
function outputsWith(mode, v4mode = null) {
  const plan = mode == null ? planIntents : (input) => planIntents({ ...input, tpPartial1r: mode });
  const lines = [];
  for (const [name, input] of handInputs()) lines.push(`hand/${name}=${JSON.stringify(plan(input))}`);
  const strip = (records) => Object.fromEntries(Object.entries(records).map(([k, r]) => {
    const j = JSON.parse(r.omega4_json); delete j.tp_partial_1r;
    return [k, { ...r, omega4_json: JSON.stringify(j) }];
  }));
  const stamps = [];
  for (const s of [...replayScenarios(), ...v4ReplayScenarios()]) {
    const trace = [];
    const run = replayOmega4({ ...s.opts, plan, trace, ...(v4mode ? { tpPartial1r: { mode: v4mode, history: [] } } : {}) });
    lines.push(`replay/${s.name}/trace=${JSON.stringify(trace.map((t) => [t.now, t.input, t.output]))}`);
    lines.push(`replay/${s.name}/records=${JSON.stringify(strip(run.records))}`);
    lines.push(`replay/${s.name}/checkpoint=${JSON.stringify({ ...run.checkpoint, trades: run.checkpoint.trades.map(({ p1r: _, p1r_mode: __, ...t }) => t) })}`);
    for (const r of Object.values(run.records)) { const j = JSON.parse(r.omega4_json); if (j.tp_partial_1r) stamps.push(j.tp_partial_1r); }
  }
  return { text: lines.join("\n"), stamps };
}

test("P1R-2 off and record: planIntents, v4's traces, records and checkpoints over the committed fixtures are today's byte for byte", async () => {
  const today = outputsWith(null);
  const off = outputsWith("off");
  const record = outputsWith("record", "record");
  assert.equal(await sha256Hex(off.text), await sha256Hex(today.text), "off is today's");
  assert.equal(await sha256Hex(record.text), await sha256Hex(today.text), "record is today's (the stamp aside)");
  assert.equal(today.stamps.length, 0, "no stamp without the mode");
  assert.ok(record.stamps.length > 0, "record stamps the replay's Omega positions");
  // The fingerprint itself: every switch at its default (TP_PARTIAL_1R off) gives ENGINE_BEHAVIOUR_HASH unmoved.
  assert.equal(await sha256Hex(engineBehaviourSource()), ENGINE_BEHAVIOUR_HASH);
  // record never reaches the planner: the plan's output has no partial_1r key, and neither does off.
  for (const [, input] of handInputs()) for (const m of ["off", "record"]) assert.equal("partial_1r" in planIntents({ ...input, tpPartial1r: m }), false);
  // manageIntents itself: off and record are the call without the switch.
  for (const bid of [4005, 4010.5, 4021, 4030]) {
    const without = JSON.stringify(manage({ bid, mode: null }));
    assert.equal(JSON.stringify(manage({ bid, mode: "off" })), without);
    assert.equal(JSON.stringify(manage({ bid, mode: "record" })), without);
  }
});

test("P1R-3 the live sync passes the planner only \"on\", and logs what it did once per ticket and outcome", () => {
  const src = read("src/omega-broker.mjs");
  assert.match(src, /const p1rOn = hasPositions && tpPartial1rMode\(env\) === "on";/);
  assert.match(src, /\.\.\.\(p1rOn \? \{ tpPartial1r: "on" \} : \{\}\) \}\);/);
  assert.match(src, /event\(db, now, "engine", "tp_partial_1r"/);
  // No executor or EA change: the intents are the kinds the executor already handles.
  assert.match(read("ea/mt5/OmegaExecutor.mq5"), /kind == "partial_close"/);
});

// ------------------------------------------------------------------ record: the counterfactual stamp

test("P1R-4 record's counterfactual on synthetic paths: touch 1R then break-even; touch 1R then TP1; never touch 1R; price-free", () => {
  const sym = { volume_min: 0.01, volume_step: 0.01 };
  const T = Date.parse("2026-12-12T09:00:00Z");
  // Touch 1R, then back through the break-even (0.05R of costs): half at +1R, half at the break-even.
  const a = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.04, sym });
  p1rMinute(a, { now: T, favR: 0.6, advR: -0.2 });
  p1rMinute(a, { now: T + M1, favR: 1.02, advR: 0.7 });
  p1rMinute(a, { now: T + 2 * M1, favR: 0.9, advR: 0.3 });
  p1rMinute(a, { now: T + 3 * M1, favR: 0.4, advR: 0.01 });
  p1rClose(a, { exitR: -1 }); // the actual trade later stopped out: the rest was already resolved at the break-even
  const sa = p1rStamp(a, { actualR: -1 });
  assert.deepEqual(sa, { version: TP_PARTIAL_1R_VERSION, mode: "record", touched_1r: true, touched_1r_at: new Date(T + M1).toISOString(), r_actual: -1, r_counterfactual: 0.525, lot_feasible: true, be_after_partial_hit: true, rest: "be", tp1_r: 3, be_r: 0.05 });
  // Touch 1R, then TP1 (3R): half at +1R, half at 3R = 2R.
  const b = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.04, sym });
  p1rMinute(b, { now: T, favR: 1.1, advR: 0.5 });
  p1rMinute(b, { now: T + M1, favR: 2.2, advR: 0.8 });
  p1rMinute(b, { now: T + 2 * M1, favR: 3.05, advR: 2 });
  const sb = p1rStamp(b, { actualR: 1.4 });
  assert.deepEqual([sb.touched_1r, sb.r_counterfactual, sb.be_after_partial_hit, sb.rest, sb.r_actual], [true, 2, false, "tp1", 1.4]);
  // Touch 1R, then the existing management exits at +1.6R before TP1 or the break-even: half at 1R, half at 1.6R.
  const c = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.04, sym });
  p1rMinute(c, { now: T, favR: 1.2, advR: 0.5 });
  p1rClose(c, { exitR: 1.6 });
  assert.deepEqual([p1rStamp(c, { actualR: 1.3 }).r_counterfactual, p1rStamp(c, { actualR: 1.3 }).rest, p1rStamp(c, { actualR: 1.3 }).be_after_partial_hit], [1.3, "exit", false]);
  // Never touch 1R: the counterfactual is the actual R; nothing about the break-even.
  const d = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.01, sym });
  p1rMinute(d, { now: T, favR: 0.8, advR: -0.4 });
  p1rMinute(d, { now: T + M1, favR: 0.3, advR: -1 });
  p1rClose(d, { exitR: -1 });
  assert.deepEqual(p1rStamp(d, { actualR: -1 }), { version: TP_PARTIAL_1R_VERSION, mode: "record", touched_1r: false, touched_1r_at: null, r_actual: -1, r_counterfactual: -1, lot_feasible: false, be_after_partial_hit: null, rest: null, tp1_r: 3, be_r: 0.05 });
  // A minute that hit the position's own stop touched nothing (the replay takes the stop first inside a minute).
  const e = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.04, sym });
  p1rMinute(e, { now: T, favR: 1.5, advR: -1, stopHit: true });
  assert.equal(e.touched_ms, null);
  // Touched and still open with neither reached: no counterfactual yet.
  const f = p1rTrack({ tp1R: 3, beR: 0.05, volume: 0.04, sym });
  p1rMinute(f, { now: T, favR: 1.1, advR: 0.5 });
  assert.deepEqual([p1rStamp(f, { actualR: null }).r_counterfactual, p1rStamp(f, { actualR: null }).be_after_partial_hit], [null, null]);
  // Under on, what the live rule did rides along ("fired" sticks).
  p1rOnStatus(f, { status: "stood_down", reason: "ladder_partial" });
  assert.deepEqual([p1rStamp(f, { mode: "on" }).on_status, p1rStamp(f, { mode: "on" }).on_reason, p1rStamp(f, { mode: "on" }).mode], ["stood_down", "ladder_partial", "on"]);
  // Price-free: R, times, booleans and codes only (no field holds a price; every number is a small R).
  for (const st of [sa, sb, p1rStamp(d, { actualR: -1 })]) {
    assert.deepEqual(Object.keys(st).sort(), ["be_after_partial_hit", "be_r", "lot_feasible", "mode", "r_actual", "r_counterfactual", "rest", "touched_1r", "touched_1r_at", "tp1_r", "version"]);
    for (const v of Object.values(st)) if (typeof v === "number") assert.ok(Math.abs(v) < 50, `${v} is an R, not a price`);
  }
});

/** A SELL at 2000, stop 2010 (R = 10), target 1960 (4R): price reaches 1989 (1.1R), then comes back to 2001. */
function touchCase({ balance = 100_000 } = {}) {
  const d0 = decision({ close: C, trade: sellTrade(2000, 2010, 1960), lv: levels([[1900, 1902]]) });
  const price = lerp([[C + 3 * M1, 2000], [C + 12 * M1, 1989], [C + 16 * M1, 1989], [C + 40 * M1, 2001.5]]);
  return { ...base({ balanceAt: () => balance }), bars: path(C - WARM, C + 60 * M1, price, 0.05), decisions: [dec(d0)], to: C + 60 * M1 };
}

test("P1R-5 record in the v4 replay: the trade's omega4_json carries the stamp; the trade itself is off's", () => {
  const off = replayOmega4(touchCase());
  const rec = replayOmega4({ ...touchCase(), tpPartial1r: { mode: "record", history: [] } });
  const k = Object.keys(off.records)[0];
  const jo = JSON.parse(off.records[k].omega4_json), jr = JSON.parse(rec.records[k].omega4_json);
  assert.equal(jo.tp_partial_1r, undefined);
  const { tp_partial_1r: st, ...rest } = jr;
  assert.deepEqual(rest, jo, "every other field is off's");
  assert.deepEqual({ ...rec.records[k], omega4_json: null }, { ...off.records[k], omega4_json: null });
  assert.equal(st.touched_1r, true);
  assert.equal(st.mode, "record");
  assert.equal(st.lot_feasible, true, "a 100k balance sizes a lot that splits");
  assert.equal(st.r_actual, off.records[k].r_omega4);
  assert.equal(st.tp1_r, 4);
  // The path came back through the break-even after the touch: half at +1R, half at the break-even (the costs in R).
  assert.deepEqual([st.rest, st.be_after_partial_hit, st.touched_1r_at], ["be", true, new Date(C + 11 * M1).toISOString()]);
  assert.ok(st.be_r > 0 && st.be_r < 0.1, String(st.be_r));
  assert.equal(st.r_counterfactual, Math.round((0.5 + 0.5 * st.be_r) * 1000) / 1000);
  // A small balance: the minimum lot does not split.
  const small = replayOmega4({ ...touchCase({ balance: 1000 }), tpPartial1r: { mode: "record", history: [] } });
  assert.equal(JSON.parse(Object.values(small.records)[0].omega4_json).tp_partial_1r.lot_feasible, false);
});

// ------------------------------------------------------------------ on

test("P1R-6 on: one partial_close of half the volume at +1R, then the stop to break-even (never inside the costs)", () => {
  const log = [];
  const out = manage({ log });
  const partial = out.find((x) => x.kind === "partial_close"), be = out.find((x) => x.kind === "modify_sl");
  assert.deepEqual(partial, { id: "p1r:7", kind: "partial_close", ticket: 7, volume: 0.02, reason: "partial_1r_50pct" });
  assert.deepEqual(be, { id: "ms:7:p1r", kind: "modify_sl", ticket: 7, sl: beOf(), tp: 4060, reason: "partial_1r_break_even" });
  assert.ok(be.sl > 4000 + positionCostPx(SYM(4010.5), S, POS()) - 0.005, "break-even covers the round-trip costs");
  assert.equal(out.filter((x) => x.kind === "partial_close").length, 1, "exactly one partial");
  assert.deepEqual(log, [{ ticket: 7, status: "fired", volume: 0.02, break_even: true }]);
  // Short of 1R: nothing.
  assert.deepEqual(manage({ bid: 4009.7 }).filter((x) => x.kind === "partial_close" || x.id === "ms:7:p1r"), []);
  // The ids and the rule.
  assert.deepEqual([partial1rId(7), partial1rBeId(7), TP_PARTIAL_1R_RULE.at_r, TP_PARTIAL_1R_RULE.share, TP_PARTIAL_1R_RULE.min_lot], ["p1r:7", "ms:7:p1r", 1, 0.5, 0.02]);
  // A SELL the same way.
  const sell = manageIntents({ positions: [POS({ side: "SELL", open_price: 4000, sl: 4010, tp: 3940 })], sym: SYM(3989.3), settings: S, recentIntentIds: [], now: NOW, positionMeta: META, candles: {}, partial1r: "on" });
  assert.equal(sell.find((x) => x.kind === "partial_close")?.id, "p1r:7");
  assert.ok(sell.find((x) => x.id === "ms:7:p1r").sl < 4000);
  // Through planIntents: the plan says what it did (partial_1r), its intents carry the partial.
  const input = handInputs().find(([n]) => n === "open")[1];
  const ex = { ...input.executor, positions: [POS()], symbol: { ...input.executor.symbol, bid: 4010.5, ask: 4010.7 } };
  const p = planIntents({ ...input, signal: { ...input.signal, side: "NONE" }, executor: ex, positionMeta: META, candles: {}, tpPartial1r: "on" });
  assert.ok(p.intents.some((x) => x.id === "p1r:7"));
  assert.equal(p.partial_1r[0].status, "fired");
});

test("P1R-7 on: never again on the next sync, nor after a restart (the state is the intents' ids), only the break-even while it is missing", () => {
  // Next sync: the partial went out (its id among the recent intents), the stop is at break-even: nothing.
  assert.deepEqual(manage({ position: POS({ volume: 0.02, sl: beOf() }), recent: ["p1r:7", "ms:7:p1r"] }), []);
  // After a worker restart nothing in memory survives; the recent omega_intents ids rebuild it. A stale snapshot without
  // the stop: no second partial, the break-even planned again (its modify id; withAttempt numbers the attempt).
  const log = [];
  const again = manage({ position: POS({ volume: 0.02 }), recent: ["p1r:7"], log });
  assert.deepEqual(again.map((x) => x.id), ["ms:7:p1r"]);
  assert.deepEqual(log, [{ ticket: 7, status: "done", break_even: true }]);
  // An attempt-numbered id counts as the partial too.
  assert.equal(partial1rFired(["p1r:7:1"], 7), true);
  assert.equal(partial1rFired(["p1r:70"], 7), false);
  // Far past 1R later: still one partial in all.
  assert.equal(manage({ position: POS({ volume: 0.02, sl: beOf() }), bid: 4030, recent: ["p1r:7"] }).filter((x) => x.kind === "partial_close").length, 0);
});

test("P1R-8 on: skipped with lot_infeasible at the minimum lot; the lot rule is the ladder's step and minimum", () => {
  const log = [];
  assert.deepEqual(manage({ position: POS({ volume: 0.01 }), log }).filter((x) => x.kind === "partial_close" || x.id === "ms:7:p1r"), []);
  assert.deepEqual(log, [{ ticket: 7, status: "skipped", reason: "lot_infeasible" }]);
  assert.deepEqual(partial1rLot(0.01, { volume_min: 0.01, volume_step: 0.01 }), { feasible: false, volume: null });
  assert.deepEqual(partial1rLot(0.02, { volume_min: 0.01, volume_step: 0.01 }), { feasible: true, volume: 0.01 });
  assert.deepEqual(partial1rLot(0.03, { volume_min: 0.01, volume_step: 0.01 }), { feasible: true, volume: 0.01 }, "half floored to the step, the minimum left open");
  assert.deepEqual(partial1rLot(0.03, { volume_min: 0.02, volume_step: 0.01 }), { feasible: false, volume: null }, "half below the broker's minimum");
  assert.deepEqual(partial1rLot(0.5, { volume_min: 0.1, volume_step: 0.1 }), { feasible: true, volume: 0.2 });
  // No stop distance at entry: nothing, said.
  const noR = partial1rPlan({ position: POS(), sym: SYM(4010.5), meta: null, recent: [] });
  assert.deepEqual([noR.status, noR.reason, noR.partial], ["skipped", "no_r", null]);
});

test("P1R-9 on and the TP ladder, \"1R wins\": the 1R partial owns the ticket (a ladder partial before \"on\" stands it down; in the same sync the ladder yields; after it the ladder takes none; an infeasible 1R leaves the ladder its partial)", () => {
  // The ladder partialled before (pl:7:1): the 1R partial stands down.
  const log1 = [];
  const before = manage({ recent: ["pl:7:1"], log: log1 });
  assert.equal(before.some((x) => x.id === "p1r:7"), false);
  assert.deepEqual(log1, [{ ticket: 7, status: "stood_down", reason: "ladder_partial" }]);
  // The ladder would partial in this very sync (target 4030: its thirds rung 4010 is reached at 1R too): "1R wins", the
  // ladder yields and the 1R partial fires; off, the same input gives today's ladder partial.
  const log2 = [];
  const same = manage({ position: POS({ tp: 4030 }), log: log2 });
  assert.deepEqual(same.filter((x) => x.kind === "partial_close").map((x) => x.id), ["p1r:7"]);
  assert.equal(log2[0].status, "fired");
  assert.ok(manage({ position: POS({ tp: 4030 }), mode: "off" }).some((x) => x.id === "pl:7:1"), "off: today's ladder partial");
  // A 1R partial that cannot fire (no R at entry) leaves the ladder its partial.
  const noR = manage({ position: POS({ tp: 4030, intent_id: "open:no-meta" }) });
  assert.deepEqual(noR.filter((x) => x.kind === "partial_close").map((x) => x.id), ["pl:7:1"]);
  // The 1R partial went first: at the ladder's rung (4020) the ladder takes no partial; off, the same input partials.
  // (0.04 lots on both sides, so the ladder's share, 37.5% at the normal band, has a lot to take.)
  const after = manage({ position: POS({ sl: beOf() }), bid: 4021, recent: ["p1r:7"] });
  assert.equal(after.some((x) => x.kind === "partial_close"), false);
  assert.ok(manage({ position: POS({ sl: beOf() }), bid: 4021, recent: ["p1r:7"], mode: "off" }).some((x) => x.id === "pl:7:1"), "off: today's ladder partial");
  // Without the ladder, the single scale-out the same way: one taken before "on" (ps:...) stands the 1R down; in the same
  // sync the scale-out yields to the 1R partial.
  const noLadder = { ...S, tp_ladder: false };
  const log3 = [];
  const scale = manage({ settings: noLadder, bid: 4015.5, log: log3 });
  assert.deepEqual(scale.filter((x) => x.kind === "partial_close").map((x) => x.id), ["p1r:7"]);
  assert.equal(log3[0].status, "fired");
  const log4 = [];
  const scaledBefore = manage({ settings: noLadder, bid: 4015.5, recent: ["ps:7:4"], log: log4 });
  assert.equal(scaledBefore.some((x) => x.id === "p1r:7"), false);
  assert.deepEqual(log4, [{ ticket: 7, status: "stood_down", reason: "scale_out_partial" }]);
  const first = manage({ settings: noLadder, bid: 4010.5 });
  assert.deepEqual(first.filter((x) => x.kind === "partial_close").map((x) => x.id), ["p1r:7"]);
  assert.equal(manage({ settings: noLadder, position: POS({ volume: 0.02, sl: beOf() }), bid: 4016, recent: ["p1r:7"] }).some((x) => x.kind === "partial_close"), false, "no scale-out after the 1R partial");
});

test("P1R-10 on in the v4 replay (the era's history): the partial at 1R, the break-even, and the stamp says it fired", () => {
  const on = replayOmega4({ ...touchCase(), tpPartial1r: { mode: "on", history: [{ at_ms: 0, on: true }] } });
  const j = JSON.parse(Object.values(on.records)[0].omega4_json);
  assert.ok(j.exits.some((x) => x.code === "partial_1r_50pct" && x.share === 0.5), JSON.stringify(j.exits));
  assert.equal(j.partials, 1);
  assert.equal(j.tp_partial_1r.on_status, "fired");
  assert.equal(j.tp_partial_1r.mode, "on");
  // record's history without "on": the planner never got it.
  const rec = replayOmega4({ ...touchCase(), tpPartial1r: { mode: "record", history: [{ at_ms: 0, on: false }] } });
  assert.equal(JSON.parse(Object.values(rec.records)[0].omega4_json).exits.some((x) => x.code === "partial_1r_50pct"), false);
});

// ------------------------------------------------------------------ the era and the hashes

test("P1R-11 the era: on is the token tp_partial_1r=on (a new parity era at the override's time); record and the code hash alone carry the era", async () => {
  const A = Date.parse("2026-12-12T12:00:00Z");
  const stored = { behaviour_hash: ENGINE_BEHAVIOUR_HASH, code_hash: "e240305dbe396d20e05e8793fd0c69df0edfcda7afb5acf8bcae2e8ab195672c", switches: [], since_ms: A - 86_400_000, previous: [], carried: [] };
  // This PR's deploy with record: a new code hash, the same behaviour hash and switches: the era is carried.
  const rec = withTpPartial1rEra({ switches: [], switchesMs: null }, { token: null, at_ms: null }, stored.switches, A);
  const carried = nextEra(stored, { switches: rec.switches, switchesMs: rec.switchesMs, now: A + 60_000, deployedMs: A });
  assert.equal(carried.era.since_ms, stored.since_ms);
  assert.deepEqual(carried.events, ["era carried (behaviour identical)"]);
  assert.equal(carried.era.code_hash, ENGINE_CODE_HASH);
  // The owner's flip to on at A + 1h: the token, a new era from the override's time.
  const on = withTpPartial1rEra({ switches: [], switchesMs: null }, { token: TP_PARTIAL_1R_ERA_TOKEN, at_ms: A + 3_600_000 }, carried.era.switches, A);
  assert.deepEqual(on, { switches: [TP_PARTIAL_1R_ERA_TOKEN], switchesMs: A + 3_600_000 });
  const era = nextEra(carried.era, { switches: on.switches, switchesMs: on.switchesMs, now: A + 3_700_000 });
  assert.equal(era.era.since_ms, A + 3_600_000);
  assert.equal(era.era.reason, `switch on: ${TP_PARTIAL_1R_ERA_TOKEN}`);
  assert.deepEqual(tpPartial1rHistory(era.era), [{ at_ms: stored.since_ms, on: false }, { at_ms: A + 3_600_000, on: true }]);
  // The store unreadable keeps the token; Omega's settings moving keeps it beside them.
  assert.deepEqual(withTpPartial1rEra(null, null, era.era.switches), { switches: null, switchesMs: null });
  assert.deepEqual(withTpPartial1rEra({ switches: ["entry_order=council"], switchesMs: A + 5 }, null, era.era.switches).switches, ["entry_order=council", TP_PARTIAL_1R_ERA_TOKEN]);
  assert.equal(withTpPartial1rEra({ switches: ["entry_order=council"], switchesMs: A + 5 }, null, era.era.switches).switchesMs, A + 5);
  // The reader: the owner's override (KV) wins over the env, with its time.
  const kv = { get: async (k) => (k === FEATURE_SWITCH_OVERRIDE_KEY ? JSON.stringify({ TP_PARTIAL_1R_MODE: { value: "on", actor: "owner", at: new Date(A).toISOString() } }) : null) };
  assert.deepEqual(await readTpPartial1rEra({ SIGNAL_CACHE: kv, TP_PARTIAL_1R_MODE: "record" }), { token: TP_PARTIAL_1R_ERA_TOKEN, at_ms: A });
  assert.deepEqual((await readTpPartial1rEra({ SIGNAL_CACHE: { get: async () => null }, TP_PARTIAL_1R_MODE: "record" })).token, null);
});

test("P1R-12 the hashes: ENGINE_CODE_HASH c4460dcd… (TP_PARTIAL_1R moved it from e240305d…); ENGINE_BEHAVIOUR_HASH 88a589e8… stands (off is the default)", () => {
  assert.notEqual(ENGINE_CODE_HASH, "e240305dbe396d20e05e8793fd0c69df0edfcda7afb5acf8bcae2e8ab195672c");
  assert.equal(ENGINE_CODE_HASH, "c4460dcd850eb47a3aec264e7772d2e5f5b8773e9ed906ff3c66d16169582d92");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});
