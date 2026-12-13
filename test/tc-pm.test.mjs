// SW3 consumer 3b-3, the Position Manager (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 4; src/tc-pm.mjs): TC_PM_MODE.
// off computes nothing; record carries the clusters to the PM and stamps what it would do (lines_json, price-free) with
// every action as off; on locks at the first opposing cluster reached in profit and trails behind an agreeing cluster
// between the entry and the price, only ever tightening the stop. Hand-built round numbers only; no market price.
import test from "node:test";
import assert from "node:assert/strict";
import * as tpm from "../src/tc-pm.mjs";
import { positionAction, pmLinesJson } from "../src/position-manager.mjs";
import * as de from "../src/decision-engine.mjs";
import { managementFields } from "../src/ea-signal.mjs";
import { loadedOf, TIGHT_ZONES, NOW, CLOSE } from "./support/nexus-gating-seed.mjs";

const Z = (low, high, dir, n) => ({ low, high, dir, n });
// A BUY from 100, price 104, SL 98 (R = 2.0 = 20 pips): an opposing cluster 103-105 reached; an agreeing one 101-102 behind.
const facts = (mode, levels, over = {}) => ({ ticket: 7, side: "BUY", dir: 1, open: 100, price: 104, sl: 98, tp: 110, tp1: 108, tp2: null, spread: 0.1, point: 0.01, pips: 40, band_pips: 5, band_r: 0.5, mode: "intraday", r: 2, r_dist_pips: 20, agent: "zone_pullback", agent_conf: 0.6, agent_conf_prev: 0.6, agent_trend: "flat", stance: "BUY", with_decision: true, against_decision: false, share: 0.7, share_prev: 0.7, ladder_hold: false, beyond_tp1_pips: -40, ...(mode ? { confluence: { mode, levels } } : {}), ...over });
const BOTH = [Z(101, 102, 1, 3), Z(103, 105, -1, 2)];

test("TPM-1 the rule: the levels (n >= 2), the signal's round trip on the broker's scale, lock and trail (the tighter), never a wider stop, the short mirrored", () => {
  assert.equal(tpm.tcPmMode({}), "off");
  assert.deepEqual(tpm.confluenceLevels([{ low: 103, high: 105, dir: -1, n: 2, m: 1 }, { low: 90, high: 91, dir: 1, n: 1 }, { low: 95, high: 96, dir: 0, n: 3 }]), [{ low: 103, high: 105, dir: -1, n: 2, m: 1 }]);
  const sig = tpm.tcPmSignal({ tc_pm_mode: "record", confluence_levels: [{ low: 101, high: 102, dir: 1, n: 3, m: 0 }] });
  assert.deepEqual(sig, { tc_pm: "record", tc_levels: "101:102:1:3" });
  assert.deepEqual(tpm.tcPmSignal({ confluence_levels: [] }), {}, "off: no keys");
  assert.deepEqual(tpm.tcPmOf({ ...sig, feed_basis: 2, feed_basis_known: true }), { mode: "record", levels: [{ low: 103, high: 104, dir: 1, n: 3 }] });
  assert.equal(tpm.tcPmOf({ ...sig, feed_basis: 2, feed_basis_known: false }), null, "no known basis: nothing");
  assert.deepEqual(tpm.confluencePlan(facts("on", BOTH)), { kind: "trail", sl: 100.9 }, "the trail is tighter than break-even");
  assert.deepEqual(tpm.confluencePlan(facts("on", [Z(103, 105, -1, 2)])), { kind: "lock", sl: 100.1 }, "break-even with the spread");
  assert.deepEqual(tpm.confluencePlan(facts("on", [Z(103, 105, -1, 2)], { be_cost: 0.3 })), { kind: "lock", sl: 100.3 }, "the costs the PM's break-evens cover");
  assert.equal(tpm.confluencePlan(facts("on", [Z(105, 107, -1, 2)])), null, "the opposing cluster not reached yet");
  assert.equal(tpm.confluencePlan(facts("on", BOTH, { sl: 101.5 })), null, "never a wider stop");
  assert.equal(tpm.confluencePlan(facts("on", [Z(103, 105, -1, 2)], { price: 103.5, open: 104, pips: -5 })), null, "no lock at a loss");
  const short = facts("on", [Z(98, 99, -1, 3), Z(95, 97, 1, 2)], { side: "SELL", dir: -1, open: 100, price: 96, sl: 102 });
  assert.deepEqual(tpm.confluencePlan(short), { kind: "trail", sl: 99.1 });
  assert.deepEqual(tpm.confluenceLine(facts("record", BOTH), tpm.confluencePlan(facts("record", BOTH))), { version: tpm.TC_PM_VERSION, mode: "record", would: "trail", sl_r: 1.45 });
});

test("TPM-2 positionAction: record acts as off and stamps the line; on tightens the stop where the rules hold; a close stays a close", () => {
  // After the PM's own break-even (SL 100.1): the fixed rules hold; the trail behind 101-102 tightens to 100.9.
  const atBe = { sl: 100.1 };
  const off = positionAction(facts(null, null, atBe), null);
  assert.equal(off.action, "none", "the fixed rules hold this position");
  assert.deepEqual(positionAction(facts("record", BOTH, atBe), null), off, "record: the action as off");
  const on = positionAction(facts("on", BOTH, atBe), null);
  assert.deepEqual([on.action, on.rule, on.sl], ["sl", "confluence_trail", 100.9]);
  // Inside the PM's band (+4 pips of 5): an opposing cluster at 100.3-100.6 reached locks break-even early.
  const early = { price: 100.4, pips: 4, r: 0.2 };
  const off2 = positionAction(facts(null, null, early), null);
  assert.equal(off2.action, "hold", "inside the band the fixed rules hold");
  const lock = positionAction(facts("on", [Z(100.3, 100.6, -1, 2)], early), null);
  assert.deepEqual([lock.action, lock.rule, lock.sl], ["sl", "confluence_lock", 100.1]);
  assert.deepEqual(positionAction(facts("on", [Z(100.3, 100.6, -1, 2)], { ...early, gate: { open: false } }), null), positionAction(facts(null, null, { ...early, gate: { open: false } }), null), "a closed profit-lock gate holds the lock");
  assert.deepEqual(positionAction(facts("on", BOTH, { sl: 101.5 }), null), positionAction(facts(null, null, { sl: 101.5 }), null), "nothing tighter: as off");
  // Another rule's action is never replaced: the decision against with a broken thesis closes.
  const closeF = (mode) => facts(mode, BOTH, { stance: "SELL", with_decision: false, against_decision: true });
  assert.deepEqual(positionAction(closeF("on"), { thesis: "broken", momentum: "weakening" }), positionAction(closeF(null), { thesis: "broken", momentum: "weakening" }));
  // lines_json: the confluence line, price-free; absent without the facts.
  const lines = pmLinesJson(facts("record", BOTH), null, off);
  assert.deepEqual(lines.confluence, { version: tpm.TC_PM_VERSION, mode: "record", would: "trail", sl_r: 1.45 });
  assert.doesNotMatch(JSON.stringify(lines.confluence), /"(sl|low|high|price|open)"\s*:/);
  assert.equal("confluence" in pmLinesJson(facts(null), null, off), false);
});

test("TPM-3 the engine: off carries nothing; record puts the levels in the record and the EA signal's management fields, the live pass only, and leaves the assessment as off's otherwise", () => {
  const ENV = { GLOBAL_DECISION_WEIGHTED: "true" };
  const technical = { harmonics: { lean: 0.2, at: null, reason: "h", tf: ["4H"], refs: [], anchors: [{ part: "harmonics", tf: "4H", id: "4H:gartley", dir: 1, low: 3992, high: 3995 }] }, patterns: { lean: 0.1, at: null, reason: "p", tf: ["1H"], refs: [], anchors: [{ part: "patterns", tf: "1H", id: "double_bottom", dir: 1, low: 3994, high: 3994, excluded_by: "pattern_peaks" }] } };
  const loaded = { ...loadedOf(TIGHT_ZONES), technical };
  const off = de.assess(loaded, { now: NOW, env: ENV }), rec = de.assess(loaded, { now: NOW, env: { ...ENV, TC_PM_MODE: "record" } });
  assert.equal("confluence_levels" in off, false);
  const lv = rec.confluence_levels;
  assert.ok(Array.isArray(lv) && lv.length >= 1, "a cluster of n >= 2");
  assert.ok(lv.every((z) => z.n >= 2 && (z.dir === 1 || z.dir === -1)));
  const { confluence_levels, ...rest } = rec;
  assert.equal(JSON.stringify(rest), JSON.stringify(off), "everything else as off");
  const shadow = de.assess(loaded, { now: NOW, env: { ...ENV, TC_PM_MODE: "record" }, witnesses: { cards: off.cards, quorum: off.quorum, market: off.market } });
  assert.equal("confluence_levels" in shadow, false, "a shadow pass computes nothing");
  const record = de.buildDecisionRecord({ key: "k", barClose: CLOSE, loaded, assessment: rec, now: NOW, env: { ...ENV, TC_PM_MODE: "record" } });
  assert.equal(record.tc_pm_mode, "record");
  assert.deepEqual(record.confluence_levels, lv);
  const sig = managementFields(record);
  assert.equal(sig.tc_pm, "record");
  assert.equal(sig.tc_levels.split(",").length, lv.length);
  const record0 = de.buildDecisionRecord({ key: "k", barClose: CLOSE, loaded, assessment: off, now: NOW, env: ENV });
  assert.equal("tc_pm" in managementFields(record0), false);
});

test("TPM-4 a failing confluence pass never breaks the live path: the action as off, the line status failed", () => {
  const bad = facts("on", null, { sl: 100.1 });
  bad.confluence = { mode: "on", get levels() { throw new Error("boom"); } };
  const off = positionAction(facts(null, null, { sl: 100.1 }), null);
  assert.deepEqual(positionAction(bad, null), off);
  const badRec = facts("record", null, { sl: 100.1 });
  badRec.confluence = { mode: "record", get levels() { throw new Error("boom"); } };
  assert.deepEqual(pmLinesJson(badRec, null, off).confluence, { version: tpm.TC_PM_VERSION, mode: "record", status: "failed" });
});
