// Athena (Nexus Local, RFC #1064): the paper positions' rules, one at a time on hand-made bars (the parity test checks
// the whole against the local study). Prices here are made up; 1R is 60.
import test from "node:test";
import assert from "node:assert/strict";
import { athenaPaperState, athenaPaperStep, lockStep, ATHENA_BASE_SPREAD, ATHENA_COST_MULTIPLE, ATHENA_ARMS } from "../src/athena-paper.mjs";

const M1 = 60_000, T0 = Date.UTC(2026, 11, 15, 10, 0, 0);
const bar = (i, o, h, l, c) => ({ open_ms: T0 + i * M1, close_ms: T0 + (i + 1) * M1, open: o, high: h, low: l, close: c });
const sig = (side, entry, at = T0 + M1, id = `S${at}`) => ({ id, side, entry, stop: side === "BUY" ? entry - 60 : entry + 60, tp: side === "BUY" ? entry + 60 : entry - 60, issued_ms: at, expires_ms: at + 900_000 });
/** Runs bars through a state; `signals` maps a 15m close to its signal (null: a wait). */
function run(bars, signals, opts = {}) {
  const st = athenaPaperState({ spread: 0, ...opts });
  const closes = Object.keys(signals).map(Number).sort((a, b) => a - b);
  const decide = (clock) => { const c = closes.filter((x) => x <= clock).at(-1); return c == null ? null : { close_ms: c, signal: signals[c] }; };
  const events = [];
  for (const b of bars) events.push(...athenaPaperStep(st, b, decide).events);
  return { st, events, closes: events.filter((e) => e.kind === "close") };
}

test("PAP-1 the default cost is 1.5 times the backtest spread, paid at the ask or bid and once more on the result; 1x is kept beside it", () => {
  assert.equal(ATHENA_COST_MULTIPLE, 1.5);
  assert.equal(ATHENA_BASE_SPREAD, 0.22);
  assert.deepEqual(ATHENA_ARMS.filter((a) => !a.experimental).map((a) => [a.arm, a.max_positions, a.cost_multiple, a.plan]), [["p1", 1, 1.5, "athena"], ["p5", 5, 1.5, "athena"], ["p1_c1", 1, 1, "athena"], ["p5_c1", 5, 1, "athena"], ["base", 1, 1.5, "baseline"]]);
  // the experimental arms: Athena's 1-position plan at the default cost, each with its management (src/athena-manage.mjs)
  assert.deepEqual(ATHENA_ARMS.filter((a) => a.experimental).map((a) => [a.arm, a.max_positions, a.cost_multiple, a.plan, a.manage]), [["mom", 1, 1.5, "momentum", "momentum"], ["atr", 1, 1.5, "atr_stop", "atr_stop"], ["mom_atr", 1, 1.5, "momentum_atr", "momentum_atr"]]);
  const spread = 0.33;
  // the plan enters at bar 0's close (the ask), and bar 1 reaches the target
  const { closes, events } = run([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1070, 1000, 1065)], { [T0 + M1]: sig("BUY", 1000) }, { spread });
  const open = events.find((e) => e.kind === "open").pos;
  assert.equal(open.entry, 1000.17, "the ask: close + spread / 2, to the cent");
  assert.deepEqual([open.stop, open.tp], [940.17, 1060.17]);
  assert.equal(closes[0].exit_reason, "target");
  assert.equal(Math.round(closes[0].r * 1e6) / 1e6, Math.round(((60 - spread) / 60) * 1e6) / 1e6, "a target books 1R less the spread once more");
  // a sell enters at the bid
  const sell = run([bar(0, 1000, 1000, 1000, 1000)], { [T0 + M1]: sig("SELL", 1000) }, { spread }).events.find((e) => e.kind === "open").pos;
  assert.equal(sell.entry, 999.84, "the bid: close - spread / 2, to the cent");
});

test("PAP-2 stop first: a bar that touches both the stop and the target (or a lock) is the stop", () => {
  // bar 1 reaches both the target and the stop
  const both = run([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1070, 930, 1000)], { [T0 + M1]: sig("BUY", 1000) }).closes;
  assert.deepEqual([both.length, both[0].exit_reason, Math.round(both[0].r * 100) / 100], [1, "stop", -1]);
  const sell = run([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1065, 935, 1000)], { [T0 + M1]: sig("SELL", 1000) }).closes;
  assert.deepEqual([sell[0].exit_reason, Math.round(sell[0].r * 100) / 100], ["stop", -1]);
  // bar 1 reaches a lock's trigger and the stop: the stop
  const lockAndStop = run([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1025, 935, 1010)], { [T0 + M1]: sig("BUY", 1000) }).closes;
  assert.deepEqual([lockAndStop[0].exit_reason, lockAndStop[0].pos.stage], ["stop", 0]);
});

test("PAP-3 the locks: +8 moves the stop to +1, +20 to +8, +40 to +25; the stop is never widened; a close back through it exits there", () => {
  const locks = [[8, 1], [20, 8], [40, 25]];
  assert.deepEqual(lockStep({ entry: 1000, tp: 1060, price: 1008, currentStop: 940, locks }), { new_sl: 1001, step: 1 });
  assert.deepEqual(lockStep({ entry: 1000, tp: 1060, price: 1045, currentStop: 940, locks }), { new_sl: 1025, step: 3 });
  assert.equal(lockStep({ entry: 1000, tp: 1060, price: 1021, currentStop: 1025, locks }), null, "never widened");
  assert.equal(lockStep({ entry: 1000, tp: 1060, price: 1007.99, currentStop: 940, locks }), null);
  assert.deepEqual(lockStep({ entry: 1000, tp: 940, price: 979, currentStop: 1060, locks }), { new_sl: 992, step: 2 });
  // on bars: up to +21 (lock 2 at +8), back to +7.5 without a close below: still open; then through +8: exits at lock2
  const bars = [bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1021, 1000, 1015), bar(2, 1015, 1016, 1008.5, 1009), bar(3, 1009, 1010, 1007, 1007.5)];
  const { closes } = run(bars, { [T0 + M1]: sig("BUY", 1000) });
  assert.deepEqual(closes.map((c) => [c.exit_reason, c.pos.stage, Math.round(c.r * 1e4) / 1e4]), [["lock2", 2, Math.round((8 / 60) * 1e4) / 1e4]]);
  // a bar that reaches a trigger and closes back through the new stop exits at the stop on that bar
  const back = run([bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1009, 999, 1000)], { [T0 + M1]: sig("BUY", 1000) }).closes;
  assert.deepEqual(back.map((c) => [c.exit_reason, Math.round(c.r * 1e4) / 1e4]), [["lock1", Math.round((1 / 60) * 1e4) / 1e4]]);
});

test("PAP-4 the 72 hour limit closes at the bar's close", () => {
  const bars = [bar(0, 1000, 1000, 1000, 1000)];
  for (let i = 1; i <= 72 * 60; i++) bars.push(bar(i, 1000, 1002, 998, 1001));
  const { closes } = run(bars, { [T0 + M1]: sig("BUY", 1000) });
  assert.equal(closes.length, 1);
  assert.equal(closes[0].exit_reason, "time");
  assert.equal(closes[0].close_ms - closes[0].pos.fill_ms, 72 * 3_600_000);
});

test("PAP-5 an opposite plan closes what is open at the bar's close, and the new side waits for the next bar", () => {
  const bars = [bar(0, 1000, 1000, 1000, 1000), bar(1, 1000, 1003, 997, 1002)];
  for (let i = 2; i < 20; i++) bars.push(bar(i, 1002, 1004, 1000, 1002));
  const at2 = T0 + 15 * M1;
  const { closes, events } = run(bars, { [T0 + M1]: sig("BUY", 1000), [at2]: sig("SELL", 1002, at2) });
  assert.equal(closes[0].exit_reason, "opposite");
  assert.equal(closes[0].close_ms, at2);
  const opens = events.filter((e) => e.kind === "open");
  assert.deepEqual(opens.map((e) => [e.pos.side, e.pos.fill_ms]), [["BUY", T0 + M1], ["SELL", at2 + M1]], "the sell enters on the next bar, flat");
});

test("PAP-6 a plan enters once, within 10 minutes of its bar and half a stop of its price; positions up to the variant's count", () => {
  const flatBars = (n, px = 1000) => Array.from({ length: n }, (_, i) => bar(i, px, px + 1, px - 1, px));
  // 11 minutes late: never
  const late = run(flatBars(30), { [T0 - 11 * M1]: sig("BUY", 1000, T0 - 11 * M1) });
  assert.equal(late.events.filter((e) => e.kind === "open").length, 0);
  // price 31 away: never
  const far = run([bar(0, 1031, 1032, 1030, 1031)], { [T0 + M1]: sig("BUY", 1000) });
  assert.equal(far.events.filter((e) => e.kind === "open").length, 0);
  // one plan, one entry, even with room for five
  const once = run(flatBars(14), { [T0 + M1]: sig("BUY", 1000) }, { maxPositions: 5 });
  assert.equal(once.events.filter((e) => e.kind === "open").length, 1);
  // five plans in a row on five positions, the sixth waits
  const sigs = {};
  for (let k = 0; k < 6; k++) sigs[T0 + (1 + k * 15) * M1] = sig("BUY", 1000, T0 + (1 + k * 15) * M1);
  const five = run(flatBars(100), sigs, { maxPositions: 5, dayCapR: 100 });
  assert.equal(five.events.filter((e) => e.kind === "open").length, 5);
  // with the 3R day limit counting the open risk, at most three unlocked positions are open at once
  assert.equal(run(flatBars(100), sigs, { maxPositions: 5 }).events.filter((e) => e.kind === "open").length, 3);
});

test("PAP-7 the 3R day limit: the day's realised R stops new entries; with several positions the open risk counts", () => {
  const st = athenaPaperState({ spread: 0, maxPositions: 5 });
  st.day = Math.floor((T0 + M1) / 86_400_000); st.day_r = -3;
  const decide = () => ({ close_ms: T0 + M1, signal: sig("BUY", 1000) });
  assert.equal(athenaPaperStep(st, bar(0, 995, 995, 995, 995), decide).events.length, 0, "-3R realised: no entry");
  const st2 = athenaPaperState({ spread: 0, maxPositions: 5 });
  st2.day = Math.floor((T0 + M1) / 86_400_000); st2.day_r = -1;
  st2.open = [{ id: "a", side: "BUY", dir: 1, entry: 990, stop: 930, tp: 1050, risk: 60, fill_ms: T0, plus: false, stage: 0 }];
  // -1 realised, 1 open at full risk, 1 new: -3, which is the limit (allowed at exactly -3)
  assert.equal(athenaPaperStep(st2, bar(0, 995, 995, 995, 995), decide).events.filter((e) => e.kind === "open").length, 1);
  const st3 = athenaPaperState({ spread: 0, maxPositions: 5 });
  st3.day = st2.day; st3.day_r = -1.5;
  st3.open = [{ id: "a", side: "BUY", dir: 1, entry: 990, stop: 930, tp: 1050, risk: 60, fill_ms: T0, plus: false, stage: 0 }];
  // (the bar stays under the open position's first lock trigger, so its full risk is still open)
  assert.equal(athenaPaperStep(st3, bar(0, 995, 995, 995, 995), decide).events.length, 0, "-1.5 - 1 open - 1 new is past -3");
  // a locked position (stop beyond the entry) carries no open risk
  const st4 = athenaPaperState({ spread: 0, maxPositions: 5 });
  st4.day = st2.day; st4.day_r = -1.5;
  st4.open = [{ id: "a", side: "BUY", dir: 1, entry: 990, stop: 991, tp: 1050, risk: 60, fill_ms: T0, plus: true, stage: 1 }];
  assert.equal(athenaPaperStep(st4, bar(0, 995, 995, 995, 995), decide).events.filter((e) => e.kind === "open").length, 1);
});
