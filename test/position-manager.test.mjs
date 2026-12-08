// The 5-minute Position Manager (owner 2026-11-17: live directly, risk-reducing only, USD 5 a day): the rules, the
// council on measured inputs, fail safe, the Omega intents checked against the live price, the cap and the report.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { positionFacts, positionAction, positionCouncilMessages, cleanCouncil, runPositionManager, positionReport, actionMessage, POSITION_COUNCIL_METER, THRESHOLD_PIPS } from "../src/position-manager.mjs";
import { resetPositionSchemaCacheForTests, pendingPositionActions } from "../src/position-actions.mjs";
import { positionManagerIntents, planIntents } from "../src/omega-engine.mjs";

const sym = (bid, extra = {}) => ({ bid, ask: bid + 0.2, point: 0.01, digits: 2, spread_points: 20, stops_level_points: 0, ...extra });
const decision = (over = {}) => ({ stance: "SELL", quorum: { long_share: 0.05, short_share: 0.9 }, quorum_prev: { long_share: 0.05, short_share: 0.9 },
  agent_confidence: { zone_pullback: { long: 0.3, short: 0.8 } }, agent_confidence_prev: { zone_pullback: { long: 0.3, short: 0.8 } }, ...over });
// A SELL opened at 3880.00, plan TP (TP1) 3870.00, stop 3890.00; key levels below for TP2.
const pos = (over = {}) => ({ ticket: 101, side: "SELL", open_price: 3880, sl: 3890, tp: 3870, volume: 0.01, intent_id: "open:1:S", magic: 20251109, comment: "omega", ...over });
const intent = { tp: 3870, strategy: "zone_pullback" };
const levels = [{ low: 3850, high: 3852 }, { low: 3860, high: 3862 }];
const facts = (bid, over = {}, dec = decision()) => positionFacts({ position: pos(over), sym: sym(bid), openIntent: intent, levels, decision: dec });

test("PM1. the rules, in pips (1 pip = 0.10)", () => {
  // +35 pips (price 3876.30 ask for a SELL), council weakening: close.
  const f = facts(3876.3);
  assert.equal(f.pips, 35, "a SELL's exit is priced at the ask (bid + spread): 3880.00 - 3876.50");
  assert.deepEqual(positionAction(f, { momentum: "weakening", thesis: "weakening" }).action, "close");
  // +35 and still strong: stop to break-even after the round-trip costs (SL-D3, owner #756): 3880 - (0.20 spread + 7 / 100
  // commission + 2 x 8 x 0.01 slippage) = 3879.57.
  const be = positionAction(f, { momentum: "holding", thesis: "intact" });
  assert.deepEqual([be.action, be.rule, be.sl], ["sl", "breakeven", 3879.57]);
  // Council failed: the break-even lock applies as the mechanical fallback (owner 2026-11-19: "ya"); nothing else does.
  const fb = positionAction(f, null);
  assert.deepEqual([fb.action, fb.rule, fb.sl], ["sl", "breakeven", 3879.57]);
  assert.match(fb.why, /the council did not answer: the lock applies as the fallback/);
  assert.equal(positionAction(facts(3876.3, { sl: 3879.57 }), null).action, "none", "the stop already at break-even: no council, no action");
  // 30 pips beyond TP1 (3870 - 3.00 = 3867.00): the stop locks TP1 through the council, or as the fallback without it.
  const lock = positionAction(facts(3866.8), null);
  assert.deepEqual([lock.action, lock.rule, lock.sl], ["sl", "lock_tp1", 3870]);
  const lockC = positionAction(facts(3866.8), { momentum: "holding", thesis: "intact" });
  assert.deepEqual([lockC.action, lockC.rule], ["sl", "lock_tp1"]);
  assert.match(lockC.why, /the council reads holding, thesis intact/);
  // The council reads the momentum weakening beyond TP1: the profit is taken instead of locking TP1.
  const takeC = positionAction(facts(3866.8), { momentum: "weakening", thesis: "weakening" });
  assert.deepEqual([takeC.action, takeC.rule], ["close", "take_profit_weakening"]);
  // TP2 (PM PR 2): the target still at TP1 moves out to the next key level below (3862) only with the council's answer,
  // the momentum not weakening and the thesis intact; otherwise it holds and nothing is sent.
  const tp2 = positionAction(facts(3878.8), { momentum: "holding", thesis: "intact" });
  assert.deepEqual([tp2.action, tp2.tp], ["tp", 3862]);
  assert.match(tp2.why, /the council reads holding, thesis intact/);
  assert.deepEqual(Object.values((({ action, rule }) => ({ action, rule }))(positionAction(facts(3878.8), null))), ["hold", "tp2_waits_council"]);
  assert.equal(positionAction(facts(3878.8), { momentum: "weakening", thesis: "intact" }).rule, "tp2_waits_council");
  assert.equal(positionAction(facts(3878.8), { momentum: "strengthening", thesis: "weakening" }).rule, "tp2_waits_council");
  // Under the TP ladder: TP2 waits until the stop locks the ladder's TP1 (the first key level inside, here none: a third).
  const ladderF = (bid, over = {}) => positionFacts({ position: pos(over), sym: sym(bid), openIntent: intent, levels, decision: decision(), ladder: true });
  // ADR-0020 Amendment 6: before the TP1 lock, in profit, TP2 goes out with the stop at break-even plus the spread.
  const tpBe = positionAction(ladderF(3878.8), { momentum: "holding", thesis: "intact" });
  // SL-D3: the stop at 3880 - (0.20 spread + 7 / 100 commission + 2 x 8 x 0.01 slippage) = 3879.57.
  assert.deepEqual([tpBe.action, tpBe.rule, tpBe.tp, tpBe.sl], ["tp", "tp2_breakeven", 3862, 3879.57]);
  assert.match(tpBe.why, /one modification/);
  // No room for the break-even stop yet (+1 pip): it waits.
  const held = positionAction(ladderF(3879.7), { momentum: "holding", thesis: "intact" });
  assert.deepEqual([held.action, held.rule], ["hold", "tp2_waits_ladder"]);
  // The stop already past break-even (3879.5 for a SELL): the target goes out with the stop where it is.
  const past = positionAction(ladderF(3878.8, { sl: 3879.5 }), { momentum: "holding", thesis: "intact" });
  assert.deepEqual([past.rule, past.sl], ["tp2_breakeven", 3879.5]);
  // The stop at the ladder's TP1 (3880 - 10/3 = 3876.67 for a SELL): TP2 goes out.
  const lockedF = ladderF(3874, { sl: 3876.5 });
  assert.equal(lockedF.ladder_hold, false);
  assert.equal(positionAction(lockedF, { momentum: "holding", thesis: "intact" }).action, "tp");
});

test("PM2. a loss of 30 pips: cut only on a measured reason the council confirms; a WAIT alone holds (owner 2026-11-19)", () => {
  const weak = { momentum: "weakening", thesis: "weakening" };
  const loss = (dec, council = weak) => positionAction(facts(3882.8, {}, dec), council);
  const dropped = { agent_confidence: { zone_pullback: { long: 0.3, short: 0.6 } } };
  assert.equal(facts(3882.8).pips, -30);
  assert.equal(loss(decision()).action, "hold", "still strong: held to the original stop");
  // A WAIT alone is never a reason to cut, whatever the council says (362862558 was cut on it, 2026-11-19).
  const wait = loss(decision({ stance: "WAIT" }), { momentum: "weakening", thesis: "broken" });
  assert.deepEqual([wait.action, wait.rule], ["hold", "hold_to_stop"]);
  assert.match(wait.why, /the decision is WAIT, not a reason alone/);
  // A measured reason with the council's thesis weakening or broken: cut.
  assert.equal(loss(decision({ stance: "BUY" })).action, "close", "the decision turned to the other side");
  assert.equal(loss(decision(dropped)).action, "close", "the agent's measured confidence dropped");
  assert.equal(loss(decision({ quorum: { long_share: 0.2, short_share: 0.7 } })).action, "close", "the quorum's share on the side fell");
  const both = loss(decision({ stance: "WAIT", ...dropped }));
  assert.deepEqual([both.action, both.rule], ["close", "cut_loss"]);
  assert.match(both.why, /confidence dropped 0\.8 to 0\.6; the decision is WAIT; the council calls the thesis weakening: loss cut/);
  // The council decides with the measured reason: thesis intact holds; no answer holds the stop (no action).
  const intact = loss(decision({ stance: "BUY" }), { momentum: "holding", thesis: "intact" });
  assert.deepEqual([intact.action, intact.rule], ["hold", "hold_thesis_intact"]);
  const silent = loss(decision({ stance: "BUY" }), null);
  assert.deepEqual([silent.action, silent.rule], ["none", "council_unavailable"]);
  // The council's thesis alone (no measured reason) never cuts: a single model reading is not a measurement.
  assert.equal(loss(decision(), { momentum: "weakening", thesis: "broken" }).action, "hold");
  assert.equal(loss(decision({ agent_confidence_prev: {} })).action, "none", "a missing measured input: no action");
  assert.equal(positionAction(null, null).action, "none");
});

test("PM3. the council sees measured inputs only and never its own confidence; its answer is checked", () => {
  const msgs = positionCouncilMessages(facts(3876.1), { levels });
  const ev = JSON.parse(msgs[1].content);
  assert.deepEqual(Object.keys(ev.measured).sort(), ["agent", "agent_confidence_15m_ago", "agent_confidence_now", "agent_trend", "decision_stance", "quorum_share_15m_ago", "quorum_share_with_position"]);
  assert.doesNotMatch(msgs[1].content, /"confidence":/, "never the council's self-reported confidence");
  assert.match(msgs[0].content, /you never choose the action, a size or a price/);
  assert.equal(cleanCouncil({ momentum: "up", thesis: "intact" }), null);
});

test("PM4. Omega: intents only that reduce risk, checked against the live price; never an open or a wider stop", () => {
  const positions = [pos()];
  const actions = [
    { id: "pm:101:7000", ticket: 101, action: "sl", rule: "breakeven", sl: 3879.8 },
    { id: "pm:999:7000", ticket: 999, action: "close", rule: "cut_loss" }
  ];
  let r = positionManagerIntents({ positions, sym: sym(3876.1), actions });
  assert.deepEqual(r.intents.map((i) => [i.id, i.kind, i.sl]), [["pm:101:s:7000", "modify_sl", 3879.8]]);
  assert.ok(r.intents.every((i) => i.id.length <= 31));
  // A wider stop (above 3890 for a SELL) is refused; so is a stop on the wrong side of price.
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [{ id: "pm:101:1", ticket: 101, action: "sl", rule: "x", sl: 3895 }] }).intents.length, 0);
  assert.equal(positionManagerIntents({ positions, sym: sym(3882), actions: [{ id: "pm:101:1", ticket: 101, action: "sl", rule: "x", sl: 3881 }] }).intents.length, 0, "no room: price is above the new stop");
  // A target moved inward is refused; out to TP2 passes.
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [{ id: "pm:101:1", ticket: 101, action: "tp", rule: "tp2_target", tp: 3875 }] }).intents.length, 0);
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [{ id: "pm:101:1", ticket: 101, action: "tp", rule: "tp2_target", tp: 3862 }] }).intents[0].kind, "modify_tp");
  // In the plan: a close from the manager, and no open intent from it.
  const executor = { connected: true, received_ms: 1_000, positions, account: { trade_mode: "demo" }, symbol: sym(3876.1) };
  const plan = planIntents({ executor, now: 1_000, engineEnabled: true, settings: { enabled: true }, pmActions: [{ id: "pm:101:7001", ticket: 101, action: "close", rule: "take_profit_weakening" }] });
  assert.ok(plan.intents.some((i) => i.id === "pm:101:c:7001" && i.kind === "close" && i.reason === "pm_take_profit_weakening"));
  assert.ok(!plan.intents.some((i) => i.kind === "open"));
});

function memDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE ai_usage_daily (day TEXT, source TEXT, model TEXT, calls INTEGER, prompt_tokens INTEGER, completion_tokens INTEGER, cached_tokens INTEGER, PRIMARY KEY (day, source, model))");
  const wrap = (sql) => { let args = []; const s = { bind: (...a) => { args = a; return s; }, run: async () => db.prepare(sql).run(...args), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }) }; return s; };
  return { prepare: wrap, raw: db };
}

test("PM5. the runner: once per position and 5m bar, live only, no Telegram line before the broker answers, the daily cap stops the council", async () => {
  resetPositionSchemaCacheForTests();
  const db = memDb(), sent = [], calls = [];
  // CH1 (2026-11-23): the runner's rules as they were, with the change thresholds off in Omega's settings (token tpw
  // would need a measured reason for this weakening close: test/change-thresholds.test.mjs).
  db.raw.exec("CREATE TABLE omega_settings (id INTEGER PRIMARY KEY, settings TEXT)");
  db.raw.prepare("INSERT INTO omega_settings VALUES (1, ?)").run(JSON.stringify({ change_thresholds: "off" }));
  const kv = new Map();
  const env = { DB: db, POSITION_MANAGER_MODE: "live", POSITION_COUNCIL_DAILY_USD: "5", SIGNAL_CACHE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) } };
  const call = async (_e, req) => { calls.push(req); return { status: "answered", obj: { momentum: "weakening", thesis: "weakening", reason: "momentum fading at the zone" } }; };
  // SLG1 (2026-11-23): the profit-lock gate is on by default; open here (the runner's `gates`), so the lock may apply.
  const base = { call, send: async (t) => sent.push(t), executor: { positions: [pos()], symbol: sym(3876.1) }, openIntents: { "open:1:S": intent }, signal: null, decision: decision(), gates: { 101: { open: true, mfe_r: 1.1, mfe_atr: 1.6 } } };
  const now = Date.parse("2026-11-17T08:00:30Z");
  assert.equal((await runPositionManager({ ...env, POSITION_MANAGER_MODE: "off" }, { ...base, now })).status, "off");
  const r = await runPositionManager(env, { ...base, now });
  assert.deepEqual(r.positions.map((p) => [p.action, p.rule]), [["close", "take_profit_weakening"]]);
  assert.equal(calls[0].meterSource, POSITION_COUNCIL_METER);
  assert.equal(sent.length, 0, "the action is said by Omega once the broker answers (owner 2026-11-19), not when it is decided");
  assert.equal((await runPositionManager(env, { ...base, now: now + 60_000 })).positions.length, 0, "once per 5m bar");
  assert.deepEqual((await pendingPositionActions(db, { now: now + 60_000 })).map((a) => a.action), ["close"]);
  // The cap reached: no council call, no action, one Telegram line a day.
  db.raw.prepare("INSERT INTO ai_usage_daily (day, source, model, calls, prompt_tokens, completion_tokens, cached_tokens) VALUES ('2026-11-17', 'position_council', '@cf/openai/gpt-oss-120b', 1, 100000000, 10000000, 0)").run();
  const before = calls.length;
  const capped = await runPositionManager(env, { ...base, now: now + 300_000 });
  assert.equal(calls.length, before, "no council call past the cap");
  assert.deepEqual(capped.positions.map((p) => [p.action, p.rule]), [["sl", "breakeven"]], "past the cap the stop lock still applies as the fallback");
  assert.ok(sent.some((t) => /paused for today/.test(t)));
});

test("PM6. the daily report: a close against holding to the original stop and target", () => {
  const rows = [{ ticket: 101, side: "SELL", action: "close", rule: "take_profit_weakening", status: "applied", at_ms: 1000, pips: 35, price: 3876.5, orig_sl: 3890, orig_tp: 3870, basis: 0 }];
  // After the close price went back up to the original stop: holding would have lost 100 pips; the close saved 135.
  const bars = [{ open_time: 2000, high: 3885, low: 3875, close: 3884 }, { open_time: 3000, high: 3891, low: 3884, close: 3890 }];
  const rep = positionReport(rows, bars, { now: 10_000 });
  assert.deepEqual([rep.items[0].held_pips, rep.items[0].saved_pips, rep.saved_pips], [-100, 135, 135]);
  assert.equal(THRESHOLD_PIPS, 30);
  assert.match(actionMessage({ ticket: 1, side: "BUY", pips: -31, action: "close", why: "cut", council: null }), /-31 pips · close · applied at the broker\ncut$/);
  assert.match(actionMessage({ ticket: 1, side: "SELL", pips: 12, action: "tp", tp: 3862, why: "out", council: "holding, thesis intact: ok" }, { applied: false, reason: "the TP ladder holds the target" }),
    /#1 SELL · \+12 pips · target to 3862 · NOT applied: the TP ladder holds the target\nout\nCouncil: holding/);
});

test("PM-R the profit and loss band in R of the stop at entry, per mode (owner 2026-11-18: \"Per mode\")", async () => {
  const { pmBand, PM_R_BAND } = await import("../src/position-manager.mjs");
  assert.deepEqual({ ...PM_R_BAND }, { scalp: 0.3, intraday: 0.5, range: 0.5, swing: 0.7 });
  // A 140-pip stop (14.00): scalp 42 pips, intraday and range 70, swing 98.
  assert.deepEqual(pmBand({ r_dist: 14, mode: "scalp" }), { pips: 42, r: 0.3, mode: "scalp", r_dist_pips: 140 });
  assert.equal(pmBand({ r_dist: 14, mode: "range" }).pips, 70);
  assert.equal(pmBand({ r_dist: 14, mode: "swing" }).pips, 98);
  // No mode on the intent: the decision's, else intraday. No r_dist: |entry - sl|. Neither: 30 pips.
  assert.equal(pmBand({ r_dist: 14 }, "swing").mode, "swing");
  assert.equal(pmBand({ r_dist: 14 }).mode, "intraday");
  assert.equal(pmBand({ entry: 3880, sl: 3890, mode: "intraday" }).pips, 50);
  assert.deepEqual(pmBand({ tp: 3870 }), { pips: 30, r: null, mode: "intraday", r_dist_pips: null });

  // A SELL from 3880 with a 10.00 stop on intraday: the band is 50 pips. +35 is inside it (no council needed, no action).
  const ri = { tp: 3870, strategy: "zone_pullback", mode: "intraday", r_dist: 10 };
  const fR = (bid, dec = decision()) => positionFacts({ position: pos(), sym: sym(bid), openIntent: ri, levels: [], decision: dec });
  const inside = positionAction(fR(3876.3), { momentum: "weakening", thesis: "weakening" });
  assert.deepEqual([inside.action, inside.rule], ["hold", "inside_band"]);
  assert.match(inside.why, /±50 pip band \(±0\.5R intraday\)/);
  // +55 pips (0.55R) and weakening: closed, and the line says the R.
  const take = positionAction(fR(3874.3), { momentum: "weakening", thesis: "weakening" });
  assert.deepEqual([take.action, take.rule], ["close", "take_profit_weakening"]);
  assert.match(take.why, /\+55 pips \(\+0\.55R, band 0\.5R intraday\)/);
  // -30 pips is no longer a cut on intraday with a 100-pip stop; -52 with the decision turned and the council agreeing is.
  assert.equal(positionAction(fR(3882.8, decision({ stance: "BUY" })), { momentum: "weakening", thesis: "broken" }).action, "hold");
  const cut = positionAction(fR(3885, decision({ stance: "BUY" })), { momentum: "weakening", thesis: "weakening" });
  assert.deepEqual([cut.action, cut.rule], ["close", "cut_loss"]);
  // Scalp with the same stop: 30 pips, as before.
  const fs = positionFacts({ position: pos(), sym: sym(3876.3), openIntent: { ...ri, mode: "scalp" }, levels: [], decision: decision() });
  assert.equal(fs.band_pips, 30);
  assert.equal(positionAction(fs, { momentum: "weakening", thesis: "weakening" }).action, "close");
  // lock_tp1 stays at 30 pips beyond TP1 whatever the band.
  assert.equal(positionAction(positionFacts({ position: pos(), sym: sym(3866.8), openIntent: ri, levels: [], decision: decision() }), null).rule, "lock_tp1");
});

test("PM-CS1. a stale snapshot never loosens a stop Omega has just commanded: a second pending action of the ticket is dropped (#897 follow-up)", () => {
  // A SELL whose snapshot still shows the entry stop (3890). Omega sent the 1m layer's 3878 a moment ago (stops).
  const positions = [pos()];
  const loose = { id: "pm:101:7000", ticket: 101, action: "sl", rule: "breakeven", sl: 3879.8 };
  const stops = { 101: [3878] };
  // Without the commanded stop the looser 3879.8 passes as "tighter than 3890" and would replace 3878.
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [loose] }).intents.length, 1, "the snapshot alone: as before");
  const r = positionManagerIntents({ positions, sym: sym(3876.1), actions: [loose], stops });
  assert.equal(r.intents.length, 0, "looser than the stop just commanded: no intent");
  assert.match(r.dropped[0].reason, /already at or beyond/);
  // A stop tighter than the commanded one still goes.
  const tight = { id: "pm:101:7001", ticket: 101, action: "sl", rule: "lock_tp1", sl: 3877 };
  assert.deepEqual(positionManagerIntents({ positions, sym: sym(3875), actions: [tight], stops }).intents.map((i) => [i.kind, i.sl]), [["modify_sl", 3877]]);
  // The 1m layer's own action (a fast id) reads the commanded stop too.
  const fast = { id: "pm1:101:29900000", ticket: 101, action: "sl", rule: "pm1_tighten", sl: 3879.8 };
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [fast], stops }).intents.length, 0);
  // TP2 with a stop (modify_sltp) never carries a stop looser than the commanded one.
  const sltp = { id: "pm:101:7002", ticket: 101, action: "tp", rule: "tp2_target", tp: 3862, sl: 3879.8 };
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [sltp], sltp: true }).intents[0]?.kind, "modify_sltp", "the snapshot alone: as before");
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [sltp], sltp: true, stops }).intents.length, 0);
  // Another ticket's commanded stops change nothing; a BUY reads the highest.
  assert.equal(positionManagerIntents({ positions, sym: sym(3876.1), actions: [loose], stops: { 202: [3878] } }).intents.length, 1);
  const buy = [pos({ ticket: 303, side: "BUY", open_price: 3880, sl: 3870, tp: 3890 })];
  const bs = (bid) => sym(bid);
  assert.equal(positionManagerIntents({ positions: buy, sym: bs(3885), actions: [{ id: "pm:303:7000", ticket: 303, action: "sl", rule: "breakeven", sl: 3880.2 }], stops: { 303: [3882, 3881] } }).intents.length, 0);
});

test("PM-CS2. planIntents hands its commanded stops to the Position Manager's intents", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/omega-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /const pm = positionManagerIntents\(\{ positions, sym, actions: pmActions, [^\n]*\bstops,/);
  assert.match(src, /const p = withCommandedStop\(snap, stops\);/);
});
