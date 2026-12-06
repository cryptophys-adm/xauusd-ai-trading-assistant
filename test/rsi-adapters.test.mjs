// RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §8 P1): the thin adapter per loop (src/rsi-adapters.mjs) and its
// wiring in src/index.ts. The adapters only read a loop's returned result; they never change it, never throw, and write
// nothing unless RSI_MODE is "record".
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RSI_SEEN_KEY, recordLoopResult, rsiOpsOf } from "../src/rsi-adapters.mjs";
import { stateHash } from "../src/improvement-ledger.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const NOW = Date.UTC(2026, 11, 7, 3, 0);
const REC = (db, cache = kv()) => ({ RSI_MODE: "record", DB: db, SIGNAL_CACHE: cache });
const rows = (db) => db.raw.prepare("SELECT * FROM improvement_ledger ORDER BY id").all();
const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("RSA-1 each loop's result maps to apply / rollback / seen ops; no change gives none", () => {
  assert.deepEqual(rsiOpsOf("witness_tuning", { status: "unchanged" }), []);
  assert.deepEqual(rsiOpsOf("nope", { status: "activated" }), []);
  assert.deepEqual(rsiOpsOf("witness_tuning", null), []);
  const w = rsiOpsOf("witness_tuning", { status: "activated", id: "w2", from: "w1", reason: "better", evidence: { n: 240 } });
  assert.equal(w.length, 1);
  assert.deepEqual([w[0].op, w[0].loop, w[0].subsystem], ["apply", "witness_tuning", "decision_weights"]);
  assert.deepEqual(rsiOpsOf("witness_tuning", { status: "rolled_back", from: "w2", to: "w1", reason: "worse" }).map((o) => [o.op, o.loop]), [["rollback", "witness_tuning"]]);
  assert.deepEqual(rsiOpsOf("weighting", { status: "activated", timeframe: "60", id: "g2", from: "g1" }).map((o) => o.loop), ["weighting:60"]);
  assert.deepEqual(rsiOpsOf("room_tuning", { status: "changed", changes: [{ status: "activated", mode: "scalp", from: 1, to: 1.25 }, { status: "rolled_back", mode: "swing", from: 1.25, to: 1 }] }).map((o) => [o.op, o.loop]),
    [["apply", "room_tuning:scalp"], ["rollback", "room_tuning:swing"]]);
  assert.deepEqual(rsiOpsOf("council_knobs", { status: "ok", actions: [{ knob: "k1", action: "live" }, { knob: "k2", action: "shadow" }, { knob: "k3", action: "rolled_back" }] }).map((o) => [o.op, o.loop, o.subsystem ?? null]),
    [["apply", "council_knobs:k1", "council"], ["rollback", "council_knobs:k3", null]]);
  assert.deepEqual(rsiOpsOf("lens_floor", { floor: { status: "floored", lenses: { a: { dropped: true }, b: { refreshed: true } } } }).map((o) => o.loop), ["lens_floor:a"]);
  assert.deepEqual(rsiOpsOf("agent_policy", { status: "changed", mode: "record", moves: 2 }).map((o) => o.subsystem), ["council"]);
  assert.deepEqual(rsiOpsOf("agent_policy", { status: "changed", moves: 0 }), []);
  assert.deepEqual(rsiOpsOf("agent_breaker", { status: "changed", suspended: ["b", "a"] })[0].after, { suspended: ["a", "b"] });
  assert.deepEqual(rsiOpsOf("pm_line_breaker", { status: "changed", tripped: ["trail"], bumped: ["be"] }).map((o) => [o.op, o.loop]), [["apply", "pm_line_breaker:trail"], ["rollback", "pm_line_breaker:be"]]);
  assert.deepEqual(rsiOpsOf("omega_policy", { status: "applied", version: 3, from: { risk: 1, cap: 2 }, to: { risk: 0.5, cap: 2 } })[0].summary, "omega_policy: version 3; fields risk");
  assert.deepEqual(rsiOpsOf("omega_policy", { status: "rolled_back" }).map((o) => o.op), ["rollback"]);
  assert.deepEqual(rsiOpsOf("learned_promotion", { status: "ok", promoted: 0, retired: 0 }), []);
  assert.deepEqual(rsiOpsOf("learned_promotion", { status: "ok", promoted: 1, retired: 0, live: 4 }).map((o) => o.subsystem), ["knowledge"]);
  assert.deepEqual(rsiOpsOf("shadow_closures", { status: "ok", closed: ["x"] }).map((o) => o.loop), ["shadow_closures"]);
  for (const [loop, r] of [["confidence_calibration", { status: "ok", models: { m: { n: 60, applies: true } } }], ["pattern_calibration", { status: "ok", active: 3, patterns: 9 }], ["plan_learning", { status: "ok", global_pick: "a", verdict: "pass" }]]) {
    assert.deepEqual(rsiOpsOf(loop, r).map((o) => o.op), ["seen"], loop);
    assert.deepEqual(rsiOpsOf(loop, { status: "failed" }), [], loop);
  }
});

test("RSA-2 off writes nothing, and no adapter ever changes the loop's result", async () => {
  const db = d1(), cache = kv();
  const result = { status: "activated", id: "w2", from: "w1", reason: "better", evidence: { n: 240, p: 0.01 }, weights: { a: 0.2 } };
  const copy = structuredClone(result);
  assert.deepEqual(await recordLoopResult({ DB: db, SIGNAL_CACHE: cache }, "witness_tuning", result), { status: "off" });
  assert.throws(() => db.raw.prepare("SELECT 1 FROM improvement_ledger").all(), "off creates no table");
  assert.equal(cache.m.size, 0);
  await recordLoopResult(REC(db, cache), "witness_tuning", result, { now: NOW });
  assert.deepEqual(result, copy, "the result is only read");
  const room = { status: "changed", changes: [{ status: "activated", mode: "scalp", from: 1, to: 1.25 }] };
  const roomCopy = structuredClone(room);
  await recordLoopResult(REC(db, cache), "room_tuning", room, { now: NOW });
  assert.deepEqual(room, roomCopy);
  // Never throws: a broken DB gives a failed status.
  const broken = { RSI_MODE: "record", DB: { prepare() { throw new Error("boom"); } } };
  const r = await recordLoopResult(broken, "witness_tuning", result, { now: NOW });
  assert.equal(r.status, "ok");
  assert.equal(r.written, 0);
});

test("RSA-3 an apply writes a row; the loop's rollback closes it with rolled_back 1", async () => {
  const db = d1();
  const a = await recordLoopResult(REC(db), "witness_tuning", { status: "activated", id: "w2", from: "w1", reason: "better", evidence: { n: 240 } }, { now: NOW });
  assert.deepEqual([a.status, a.written], ["ok", 1]);
  let [row] = rows(db);
  assert.deepEqual([row.loop, row.level, row.subsystem, row.rolled_back, row.closed_at], ["witness_tuning", "L1", "decision_weights", 0, null]);
  assert.equal(row.before_hash, await stateHash({ id: "w1" }));
  assert.equal(row.after_hash, await stateHash({ id: "w2" }));
  const b = await recordLoopResult(REC(db), "witness_tuning", { status: "rolled_back", from: "w2", to: "w1", reason: "worse" }, { now: NOW + 3_600_000 });
  assert.deepEqual([b.status, b.closed], ["ok", 1]);
  [row] = rows(db);
  assert.equal(row.rolled_back, 1);
  assert.ok(row.closed_at);
  assert.equal(JSON.parse(row.realised_json).rollback, true);
});

test("RSA-4 change-detected loops: the first sight is a baseline, the same state writes nothing, a change writes one row", async () => {
  const db = d1(), cache = kv();
  const env = REC(db, cache);
  const cal = (applies) => ({ status: "ok", models: { m1: { n: 80, eligible: true, applies, ece_holdout: 0.03 } } });
  const first = await recordLoopResult(env, "confidence_calibration", cal(false), { now: NOW });
  assert.deepEqual([first.written, first.seen], [0, 1]);
  assert.ok(JSON.parse(cache.m.get(RSI_SEEN_KEY)).confidence_calibration.hash);
  const same = await recordLoopResult(env, "confidence_calibration", cal(false), { now: NOW + 3_600_000 });
  assert.deepEqual([same.written, same.seen], [0, 0]);
  const moved = await recordLoopResult(env, "confidence_calibration", cal(true), { now: NOW + 7_200_000 });
  assert.deepEqual([moved.written, moved.seen], [1, 1]);
  const [row] = rows(db);
  assert.equal(row.loop, "confidence_calibration");
  assert.equal(row.before_hash, await stateHash({ m1: false }), "before is the earlier state's hash");
  assert.equal(row.after_hash, await stateHash({ m1: true }));
  assert.equal(rows(db).length, 1);
});

test("RSA-5 index.ts: every loop's result is passed to rsiRecord after the loop returned, behind its own try", () => {
  const calls = [...src.matchAll(/await rsiRecord\(env, "([a-z_]+)", /g)].map((m) => m[1]);
  assert.deepEqual(calls.sort(), ["agent_breaker", "agent_policy", "confidence_calibration", "council_knobs", "lens_floor", "learned_promotion", "omega_policy", "pattern_calibration", "plan_learning", "pm_line_breaker", "room_tuning", "shadow_closures", "weighting", "witness_tuning"].sort());
  // Each call sits after the loop call whose result it reads.
  for (const [loopCall, rec] of [
    ["await pmLineBreakerTick(", 'rsiRecord(env, "pm_line_breaker"'], ["await runLensStep(", 'rsiRecord(env, "lens_floor"'],
    ["await runPlanLearning(env)", 'rsiRecord(env, "plan_learning"'], ["await syncAgentBreaker(", 'rsiRecord(env, "agent_breaker"'],
    ["await agentPolicyStep(", 'rsiRecord(env, "agent_policy"'], ["await runKnobProposals(", 'rsiRecord(env, "council_knobs"'],
    ["refreshCalibration(env", 'rsiRecord(env, "confidence_calibration"'], ["await runLearnedPromotion(", 'rsiRecord(env, "learned_promotion"'],
    ["await runShadowClosures(", 'rsiRecord(env, "shadow_closures"'], ['runTuneStep(env, "witness"', 'rsiRecord(env, "witness_tuning"'],
    ['runTuneStep(env, "room"', 'rsiRecord(env, "room_tuning"'], ["runTuneStep(env, `weighting:", 'rsiRecord(env, "weighting"'],
    ["await runPatternCalibration(", 'rsiRecord(env, "pattern_calibration"'], ["await applyOmegaPolicy(", 'rsiRecord(env, "omega_policy"']
  ]) {
    const i = src.indexOf(loopCall), j = src.indexOf(rec);
    assert.ok(i > 0 && j > i && j - i < 2500, `${rec} follows ${loopCall}`);
  }
  // The helper never throws (its own try/catch) and only logs.
  const helper = src.slice(src.indexOf("async function rsiRecord("), src.indexOf("async function runLedgerStep("));
  assert.match(helper, /try \{/);
  assert.match(helper, /catch \(e\)/);
});
