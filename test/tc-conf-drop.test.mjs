// SW3 consumer 3b-0 (owner 2026-12-06: "aturan confidence drop perlu diadjust dengan adanya technical confluence juga
// seharusnya tidak hanya memperhatikan momentum"; src/tc-conf-drop.mjs): a confidence drop at a Technical confluence with
// the side is held under "on" unless another measured reason holds; against the side it acts as today, labelled; no
// cluster, k = 0 or "off": today's rule. Per consumer: Omega's strategy exit, the entry council, the Position Manager's
// target nearer and cut_loss. Hand-built facts only; no market price.
import test from "node:test";
import assert from "node:assert/strict";
import * as tcd from "../src/tc-conf-drop.mjs";
import { strategyExits } from "../src/omega-engine.mjs";
import { entryFacts, entryChoice } from "../src/limit-council.mjs";
import { targetPlan, ruleCore } from "../src/position-manager.mjs";

const WITH = (mode) => ({ mode, dir: 1, k: 1 }), AGAINST = (mode) => ({ mode, dir: -1, k: 2 }), FLAT = (mode) => ({ mode, dir: 1, k: 0 });

test("TCD-1 the rule: the stamp from the confluence record, the label by side, held only under on with no other reason", () => {
  assert.equal(tcd.tcConfDropMode({}), "off");
  assert.equal(tcd.tcConfDropStamp("off", { in_play: { dir: 1, n: 3, m: 0 } }), null);
  assert.deepEqual(tcd.tcConfDropStamp("record", { in_play: { dir: 1, n: 3, m: 1 } }), { mode: "record", dir: 1, n: 3, m: 1, k: 1 });
  assert.deepEqual(tcd.tcConfDropStamp("on", { status: "none_in_play", in_play: null }), { mode: "on", dir: 0, n: 0, m: 0, k: 0 });
  assert.deepEqual([tcd.confDropLabel(WITH("on"), "BUY"), tcd.confDropLabel(WITH("on"), "SELL"), tcd.confDropLabel(FLAT("on"), "BUY"), tcd.confDropLabel(null, "BUY")], ["held_by_confluence", "confirmed_by_confluence", null, null]);
  assert.deepEqual([tcd.confDropHeld(WITH("on"), "long"), tcd.confDropHeld(WITH("record"), "long"), tcd.confDropHeld(WITH("on"), "long", true), tcd.confDropHeld(AGAINST("on"), "BUY")], [true, false, false, false]);
  assert.deepEqual(tcd.tcFromSignal({ tc_conf_drop: "on", tc_dir: -1, tc_k: 2 }), { mode: "on", dir: -1, k: 2 });
  assert.equal(tcd.tcFromSignal({ tc_conf_drop: "off" }), null);
});

// Omega: an Omega-owned BUY in profit whose agent's confidence dropped.
const NOW = Date.parse("2026-12-08T10:00:00Z");
const pos = { ticket: 7, side: "BUY", open_price: 100, intent_id: "open:1:B", comment: "omega" };
const sig = (tc = null, extra = {}) => ({ strategy_execution: true, power: 0.3, power_ms: NOW - 60_000, agent_conf: "zone_pullback:0.5:0.2", agent_conf_prev: "zone_pullback:0.8:0.2", quorum_long_share: 0.7, quorum_long_share_prev: 0.71, ...(tc ? { tc_conf_drop: tc.mode, tc_dir: tc.dir, tc_k: tc.k } : {}), ...extra });
const exits = (signal, cdGate) => strategyExits({ positions: [pos], signal, sym: { bid: 101, ask: 101.1 }, agents: { "open:1:B": "zone_pullback" }, now: NOW, cdGate });
const closes = (r) => r.intents.filter((i) => i.reason === "confidence_drop").length;

test("TCD-2 Omega's strategy exit: off and record close as today; on holds at a confluence with the position unless the share fell; against and k = 0 close", () => {
  assert.ok(pos.comment && exits(sig()).intents.length >= 0);
  const base = closes(exits(sig()));
  assert.equal(base, 1, "today: the drop closes the winner");
  assert.equal(closes(exits(sig(WITH("record")))), 1, "record changes nothing");
  assert.equal(closes(exits(sig(WITH("on")))), 0, "on: held by the confluence");
  assert.equal(closes(exits(sig(WITH("on"), { quorum_long_share: 0.6, quorum_long_share_prev: 0.7 }))), 1, "with the share's fall it acts");
  assert.equal(closes(exits(sig(AGAINST("on")))), 1, "against: confirmed, as today");
  assert.equal(closes(exits(sig(FLAT("on")))), 1, "k = 0: today's rule");
  // The CDG log carries the label (record), and the held drop under on.
  const rec = exits(sig(AGAINST("record")), { cells: {} });
  assert.deepEqual([rec.cd[0].tc_label, rec.cd[0].tc_k], ["confirmed_by_confluence", 2]);
  const held = exits(sig(WITH("on")), { cells: {} });
  assert.deepEqual([held.cd[0].action, held.cd[0].tc_label], ["held", "held_by_confluence"]);
  assert.equal("tc_label" in exits(sig(), { cells: {} }).cd[0], false, "no stamp: no label");
});

test("TCD-3 the entry council: a drop at a confluence with the side no longer skips under on (htf_against or the share's fall still do); record labels only", () => {
  const request = { side: "BUY", entry_order: "council", mode: "intraday", agent: "zone_pullback" };
  const decision = (tc) => ({ stance: "BUY", agent_confidence: { zone_pullback: { long: 0.5, short: 0.2 } }, agent_confidence_prev: { zone_pullback: { long: 0.8, short: 0.2 } }, quorum: { long_share: 0.7, short_share: 0.2 }, ...(tc ? { tc_conf_drop: tc } : {}) });
  const holds = (tc, rooms = []) => entryFacts({ request, decision: decision(tc), rooms }).holds;
  assert.equal(holds(null).confidence_drop, true, "today");
  assert.deepEqual([holds(WITH("record")).confidence_drop, holds(WITH("record")).confidence_drop_confluence], [true, "held_by_confluence"]);
  assert.deepEqual([holds(WITH("on")).confidence_drop, holds(WITH("on")).confidence_drop_confluence], [false, "held_by_confluence"]);
  assert.equal(holds(WITH("on"), [{ room: "4H", bias: "BEARISH" }]).confidence_drop, true, "htf_against keeps it");
  assert.deepEqual([holds(AGAINST("on")).confidence_drop, holds(AGAINST("on")).confidence_drop_confluence], [true, "confirmed_by_confluence"]);
  assert.equal(holds(FLAT("on")).confidence_drop, true);
  // The council's skip on the drop: entryChoice no longer takes it as a measured reason under on.
  const f = entryFacts({ request, decision: decision(WITH("on")) });
  const ask = { answer: "skip", measured: ["confidence_drop"], reason: "the agent's confidence dropped" };
  assert.deepEqual([entryChoice(f, ask).choice, entryChoice(f, ask).rule], ["enter_market", "no_measured_reason"], "on: the drop alone is no skip reason");
  assert.deepEqual([entryChoice(entryFacts({ request, decision: decision(WITH("record")) }), ask).choice], ["skip"], "record: the skip as today");
});

// The Position Manager: a BUY whose agent's confidence dropped.
const facts = (tc, over = {}) => ({ ticket: 7, side: "BUY", dir: 1, open: 100, price: 101, sl: 99, tp: 110, tp1: 105, tp2: null, spread: 0.1, point: 0.01, pips: 10, band_pips: 5, band_r: 0.5, mode: "intraday", r: 0.5, r_dist_pips: 20, agent: "zone_pullback", agent_conf: 0.5, agent_conf_prev: 0.8, agent_trend: "drop", stance: "BUY", with_decision: true, against_decision: false, share: 0.7, share_prev: 0.71, loosen: { delegated: false, levels: [{ low: 103, high: 103.5 }] }, ...(tc ? { tc: { ...tc, label: tcd.confDropLabel(tc, "BUY") } } : {}), ...over });

test("TCD-4 the PM's target nearer on confidence_drop: held at a confluence with the position under on; record, against and k = 0 as today", () => {
  const plan = (tc, over) => targetPlan(facts(tc, over), { target: "nearer", target_reason: "confidence_drop" });
  assert.equal(plan(null).ok, true, "today: the target moves nearer");
  assert.equal(plan(WITH("record")).ok, true);
  assert.deepEqual([plan(WITH("on")).ok, /held by a technical confluence/.test(plan(WITH("on")).why)], [false, true]);
  assert.equal(plan(WITH("on"), { share: 0.6, share_prev: 0.7 }).ok, true, "the share's fall keeps it");
  assert.equal(plan(AGAINST("on")).ok, true);
  assert.equal(plan(FLAT("on")).ok, true);
});

test("TCD-5 the PM's cut_loss: the drop is no reason on its own at a confluence with the position under on; the other reasons still cut", () => {
  const loss = (tc, over) => ruleCore(facts(tc, { pips: -20, r: -1, price: 98, sl: 95, with_decision: false, ...over }), { thesis: "broken", momentum: "weakening" });
  assert.equal(loss(null).rule, "cut_loss", "today: the drop and a broken thesis cut");
  assert.equal(loss(WITH("record")).rule, "cut_loss");
  assert.equal(loss(WITH("on")).rule, "hold_to_stop", "on: no measured reason left");
  assert.equal(loss(WITH("on"), { against_decision: true, stance: "SELL" }).rule, "cut_loss", "the decision against still cuts");
  assert.equal(loss(AGAINST("on")).rule, "cut_loss");
  assert.equal(loss(FLAT("on")).rule, "cut_loss");
});
