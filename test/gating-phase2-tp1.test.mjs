// Gating phase 2, PR-G2.5: the owner's TP1 floor (FS1 TP1_MIN_R, 0.8 to 1.5R). Synthetic levels only, no market data.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TP1_MIN_R, TP1_MIN_R_BOUNDS, tp1MinROf, tp1MinRRuleToken, tradeLevels, planForDirection } from "../src/strategy-engine.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { agentPlanPasses } from "../src/decision-engine.mjs";
import { agentContext } from "../src/strategy-agents.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { thresholdPart, GATING_FS1_CONTROLS } from "../src/gating-view.mjs";
import { ENGINE_CODE } from "../src/ledger-omega4.mjs";

const row = FEATURE_SWITCHES.find((e) => e.key === "TP1_MIN_R");
// A long at 100 with a 1H range of 10 and nothing behind it: the stop is 1.5 ranges away (risk 15); one key zone ahead.
const levelsAt = (low) => [{ low, high: low + 1, price: low + 0.5, major: true, key: true, label: "a synthetic key zone" }];
const long = (low, extra = {}) => tradeLevels({ dir: 1, price: 100, levels: levelsAt(low), atrH1: 10, keyZone: true, ...extra });

test("G25-1 the bounds and steps; anything outside or off a step reads as the code's 1R; the FS1 row", () => {
  assert.equal(TP1_MIN_R, 1, "the code's floor is unchanged");
  assert.deepEqual(TP1_MIN_R_BOUNDS, { min: 0.8, max: 1.5, step: 0.1 });
  assert.equal(tp1MinROf({}), 1);
  assert.deepEqual(["0.8", "0.9", "1.1", " 1.5 ", "1.20"].map((v) => tp1MinROf({ TP1_MIN_R: v })), [0.8, 0.9, 1.1, 1.5, 1.2]);
  for (const raw of ["0.7", "1.6", "1.25", "x", "", null, undefined]) assert.equal(tp1MinROf({ TP1_MIN_R: raw }), 1, String(raw));
  assert.deepEqual([...row.values], ["0.8", "0.9", "1", "1.1", "1.2", "1.3", "1.4", "1.5"]);
  assert.deepEqual([row.group, row.restarts_mode_evidence, row.era_switch, row.emergency_stop, row.config_value, row.default_value, row.read(undefined), row.read("1.3")], ["plans", true, false, false, null, "1", "1", "1.3"]);
  assert.ok(GATING_FS1_CONTROLS.includes("TP1_MIN_R"), "a Gating control on the plan and reward nodes");
});

test("G25-2 the rule version: the code's 1R leaves it as before; any other value adds +tp1_min_r:<value> (the mode evidence restarts)", () => {
  assert.equal(ruleVersionOf({}), "tp1_kz:on+witness_rule@sw1b");
  assert.equal(ruleVersionOf({ TP1_MIN_R: "1" }), "tp1_kz:on+witness_rule@sw1b", "1 is the code's value: the version as before");
  assert.equal(ruleVersionOf({ TP1_MIN_R: "1.6" }), "tp1_kz:on+witness_rule@sw1b", "out of bounds reads as 1");
  assert.equal(ruleVersionOf({ TP1_MIN_R: "1.2" }), "tp1_kz:on+tp1_min_r:1.2+witness_rule@sw1b");
  assert.equal(ruleVersionOf({ TP1_MIN_R: "0.8", SQUEEZE_GUARD: "off" }), "tp1_kz:on+squeeze_guard:off+tp1_min_r:0.8+witness_rule@sw1b");
  assert.deepEqual([tp1MinRRuleToken({}), tp1MinRRuleToken({ TP1_MIN_R: "0.9" })], [null, "tp1_min_r:0.9"]);
});

test("G25-3 the plan: TP1-KZ's first target under the floor gives no plan, at or over it a plan; the default is 1R as before", () => {
  // 0.9R to the key zone (113.5 - 100 over 15).
  assert.equal(long(113.5), null, "the code's 1R: no plan");
  assert.equal(long(113.5, { tp1MinR: 1 }), null);
  const low = long(113.5, { tp1MinR: 0.8 });
  assert.ok(low && low.tp1 === 113.5 && low.rrr.tp1 === 0.9, "a floor of 0.8R: the plan to the key zone");
  // 1.2R to the key zone (118 - 100 over 15).
  assert.ok(long(118)?.tp1 === 118, "the code's 1R: a plan");
  assert.equal(long(118, { tp1MinR: 1.3 }), null, "a floor of 1.3R: no plan");
  assert.deepEqual(long(118, { tp1MinR: 1.2 }), long(118), "at the floor: the same plan");
  // Without TP1-KZ the floor does nothing.
  assert.deepEqual(tradeLevels({ dir: 1, price: 100, levels: levelsAt(113.5), atrH1: 10, tp1MinR: 1.5 }), tradeLevels({ dir: 1, price: 100, levels: levelsAt(113.5), atrH1: 10 }));
  // planForDirection passes it to tradeLevels only with keyZone.
  const strategy = { direction: "LONG", price: 100, atr_h1: 10, key_levels: { zones: [{ low: 113.5, high: 114.5, price: 114, candidate: true }] }, plan: { at_level: true } };
  assert.equal(planForDirection(strategy, 1, { keyZone: true }), null);
  assert.equal(planForDirection(strategy, 1, { keyZone: true, tp1MinR: 0.8 })?.tp1, 113.5);
  assert.deepEqual(planForDirection(strategy, 1, { tp1MinR: 0.8 }), planForDirection(strategy, 1), "no keyZone: no floor");
});

test("G25-4 the guards and the agents read the floor in force; the context is as before at 1R", () => {
  const plan = { entry: 100, stop: 85, tp1: 113.5, tp2: 145, rrr: { tp1: 0.9, tp2: 3 } };
  assert.equal(agentPlanPasses(plan, { target_rule: "rrr", min_rrr: 1.5, tp1_min_r: 1 }), false);
  assert.equal(agentPlanPasses(plan, { target_rule: "rrr", min_rrr: 1.5, tp1_min_r: 0.8 }), true);
  assert.equal("tp1MinR" in agentContext({ keyZone: true }), false, "the code's 1R: the context as before");
  assert.equal("tp1MinR" in agentContext({ keyZone: true, tp1MinR: 1 }), false);
  assert.equal(agentContext({ keyZone: true, tp1MinR: 1.2 }).tp1MinR, 1.2);
  const de = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(de, /const tp1MinR = tp1MinROf\(env\);/);
  assert.match(de, /\{ tp1_min_r: tp1MinR \}/);
  assert.match(de, /guards\.long\.tp1_min_r = tp1MinR; guards\.short\.tp1_min_r = tp1MinR;/);
  assert.match(de, /planForDirection\(strategy, dir, \{ scalp, keyZone, entryZone, slBuffer, tp1MinR \}\)/);
  assert.match(de, /tp1MinR: tp1MinROf\(env\) \}\);/, "the execution-gating stamp reads the floor in force");
  assert.doesNotMatch(de, /tp1_min_r: TP1_MIN_R|= TP1_MIN_R;/, "no reader of the code's constant left in the guards");
});

test("G25-5 not an Omega era: no ENGINE_CODE function reads it; the Gating thresholds show the floor in force and the code's", () => {
  const hashed = Object.values(ENGINE_CODE).flatMap(([, names]) => names);
  for (const n of ["tp1MinROf", "tp1MinRRuleToken", "tradeLevels", "planForDirection", "ruleVersionOf"]) assert.ok(!hashed.includes(n), `${n} is not in ENGINE_CODE`);
  assert.deepEqual([thresholdPart({}, { mode: "intraday" }).tp1_min_r, thresholdPart({}, { mode: "intraday" }).tp1_min_r_code], [1, 1]);
  assert.deepEqual([thresholdPart({ TP1_MIN_R: "1.3" }, { mode: "intraday" }).tp1_min_r, thresholdPart({ TP1_MIN_R: "1.3" }, { mode: "intraday" }).tp1_min_r_code], [1.3, 1]);
});
