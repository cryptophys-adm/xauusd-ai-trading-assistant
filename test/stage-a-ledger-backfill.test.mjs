// Stage A widening study (scripts/studies/stage-a-ledger/ledger-backfill.mjs): the plain baseline and the be_1r and
// time_36 arms on synthetic 1m bars (R units: entry 100, stop 99, so 1R is one point).
import test from "node:test";
import assert from "node:assert/strict";
import { replayTrade, overlapsLive, familySummary, runStudy, signTestP, pureBlock, toMarkdown } from "../scripts/studies/stage-a-ledger/ledger-backfill.mjs";
import { signTestP as stageASignTestP } from "../src/al-pm-shadow.mjs";
import { assertPriceFree } from "../scripts/quant-replay-cli.mjs";

const FILL = Date.parse("2026-12-10T10:02:30.000Z");
const MIN0 = Math.floor(FILL / 60000) * 60000;
/** 1m bars after the fill minute from a list of [high, low, close] in R (entry 100, 1R = 1). */
const bars = (path) => path.map(([h, l, c], i) => ({ minute_ms: MIN0 + (i + 1) * 60000, o: 100, h: 100 + h, l: 100 + l, c: 100 + c }));
const buy = (o = {}) => ({ side: "BUY", entry: 100, stop: 99, tp1: 102, filled_at: new Date(FILL).toISOString(), opened_at: new Date(FILL - 60000).toISOString(), ...o });

test("SLB-1 baseline: the stop or a full close at TP1; a bar touching both is stopped first", () => {
  let r = replayTrade(buy(), bars([[0.5, -0.2, 0.3], [2.1, 0, 2]]));
  assert.deepEqual([r.baseline.r, r.baseline.exit, r.be_1r.acted, r.time_36.acted], [2, "target_hit", false, false]);
  r = replayTrade(buy(), bars([[2.5, -1.5, 0]]));
  assert.deepEqual([r.baseline.r, r.baseline.exit], [-1, "stopped"], "both touched in one bar: stop first");
  assert.equal(replayTrade(buy({ tp1: 99.5 }), bars([[1, 0, 0]])).ok, false, "a TP1 on the wrong side is refused");
  assert.equal(replayTrade(buy(), []).reason, "no_bars");
});

test("SLB-2 be_1r: armed at +1R from the next bar; acted when the breakeven stop makes the exit, else the baseline", () => {
  // +1R reached, then back to entry: be_1r exits at 0 while the baseline is stopped at -1.
  let r = replayTrade(buy(), bars([[1.2, 0.1, 1], [0.8, -0.1, 0.2], [0.2, -1.2, -1]]));
  assert.deepEqual([r.baseline.r, r.be_1r.r, r.be_1r.acted, r.be_1r.delta_r, r.be_1r.armed], [-1, 0, true, 1, true]);
  // the same bar reaching +1R and coming back below entry: armed only from the next bar, so that bar's low does not count.
  r = replayTrade(buy(), bars([[1.2, -0.5, 0], [2.2, 0.1, 2]]));
  assert.deepEqual([r.be_1r.acted, r.be_1r.r, r.be_1r.armed], [false, 2, true]);
  // armed, then TP1: no action, delta 0.
  r = replayTrade(buy(), bars([[1.2, 0.1, 1], [2.2, 0.5, 2]]));
  assert.deepEqual([r.be_1r.acted, r.be_1r.delta_r], [false, 0]);
  // a cut win: +1R, back to entry (0), while the baseline goes on to TP1 later: delta -2.
  r = replayTrade(buy(), bars([[1.2, 0.1, 1], [0.3, -0.1, 0], [2.2, 0, 2]]));
  assert.deepEqual([r.baseline.r, r.be_1r.r, r.be_1r.delta_r], [2, 0, -2]);
});

test("SLB-3 time_36: out at the last close before the 36th 5m bar ends (bar 1 holds the fill), with the added drawdown", () => {
  // flat bars for four hours: the baseline never resolves inside the time stop, then hits TP1.
  const path = Array.from({ length: 240 }, (_, i) => (i < 200 ? [0.4, -0.6, 0.25] : [2.1, 0, 2]));
  const r = replayTrade(buy(), bars(path));
  assert.deepEqual([r.baseline.r, r.time_36.acted, r.time_36.r, r.time_36.delta_r], [2, true, 0.25, -1.75]);
  assert.equal(r.time_36.exit, "time_36");
  assert.equal(r.time_36.added_dd_r, 0, "the time arm ends sooner, so no added drawdown");
  // the fill at 10:02:30 sits in the 10:00 5m bar; 36 bars end at 13:00; the last 1m bar entered starts at 12:59.
  const short = replayTrade(buy(), bars(path.slice(0, 177)));
  assert.equal(short.ok, false, "bars end before the baseline resolves: unresolved");
});

test("SLB-4 the overlap flag, the summary, the sign test as stage A's, and a price-free report", () => {
  const t = buy();
  assert.equal(overlapsLive(t, [{ side: "BUY", signal_issued_ms: FILL }]), true);
  assert.equal(overlapsLive(t, [{ side: "SELL", signal_issued_ms: FILL }]), false);
  assert.equal(overlapsLive(t, [{ side: "BUY", signal_issued_ms: FILL + 6 * 3600000 }]), false);
  for (const [k, n] of [[0, 1], [3, 5], [10, 12], [20, 40]]) assert.equal(signTestP(k, n), stageASignTestP(k, n));
  const rows = [{ be_1r: { acted: true, delta_r: 1, added_dd_r: 0 } }, { be_1r: { acted: true, delta_r: -2, added_dd_r: 0.5 } }, { be_1r: { acted: false, delta_r: 0, added_dd_r: 0 } }];
  const s = familySummary(rows, "be_1r");
  assert.deepEqual([s.n, s.n_acted, s.mean_delta_r_acted, s.mean_delta_r_all, s.better, s.worse, s.worst_added_dd_r, s.passes], [3, 2, -0.5, -0.333, 1, 1, 0.5, null]);
  const ledger = [buy({ id: "a", trading_mode: "intraday" }), buy({ id: "b", side: "SELL", entry: 100, stop: 101, tp1: 98 })];
  const out = runStudy(ledger, bars([[1.2, 0.1, 1], [0.3, -0.1, 0], [2.2, 0, 2]]), [{ side: "SELL", signal_issued_ms: FILL }]);
  assert.equal(out.replayed, 2);
  assert.equal(out.overlaps_live, 1);
  assert.equal(out.families.be_1r.n, 1, "the overlapping row is out of the arm's gate");
  assert.equal(out.families_with_overlap.be_1r.n, 2);
  assert.doesNotThrow(() => assertPriceFree(out, "study"));
  assert.deepEqual(Object.keys(out.baseline.exits), ["target_hit"], "the buy reached its target; exit labels are not price keys");
  assert.match(toMarkdown(out), /\| be_1r \| 1 \| 1 of 30 \|/);
  assert.match(pureBlock().sha256, /^[0-9a-f]{64}$/);
  assert.match(pureBlock().text, /^\/\/ ---- PURE BLOCK START[\s\S]*PURE BLOCK END ----$/);
});
