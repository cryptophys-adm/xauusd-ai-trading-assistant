// Athena (Nexus Local, RFC #1064): the engine port's rules, beside the parity test. ATH-1 is the local repository's NL-15
// (closed bars only; the day in progress is not a daily bar), ported onto the synthetic market.
import test from "node:test";
import assert from "node:assert/strict";
import { athenaDecision, athenaInputsAt, dailyBars, trendLean, entryRuleHolds, ATHENA_RULES } from "../src/athena-engine.mjs";
import { athenaFixtureSeries } from "./support/athena-bars.mjs";

const H = 3_600_000;
const S = athenaFixtureSeries();
/** A 15m close in the last week of the market, at `hour`:`min` UTC on a weekday, with full history. */
function closeAt(hour, min = 0) {
  for (let i = S.m15.length - 1; i >= 0; i--) {
    const d = new Date(S.m15[i].close_ms);
    if (d.getUTCHours() === hour && d.getUTCMinutes() === min && d.getUTCDay() >= 2 && d.getUTCDay() <= 4) return S.m15[i].close_ms;
  }
  throw new Error("no such close");
}

test("ATH-1 (NL-15) a decision reads closed bars only: later and still-forming bars change nothing; the day in progress is not a daily bar", () => {
  const at = closeAt(14, 15); // the 1H and 4H bars of this close are still forming
  const base = athenaDecision(athenaInputsAt(S, at));
  assert.equal(base.history_ok, true);
  assert.equal(base.cards.length, 7);
  const now = athenaInputsAt(S, at);
  // the 1H and 4H series with every later bar, and bars still forming at this close, given absurd values
  const tail = (bars) => bars.filter((b) => b.close_ms > at).map((b) => ({ ...b, open: 99999, high: 99999, low: 1, close: 99999 }));
  const withLater = { m15: now.m15, h1: [...now.h1, ...tail(S.h1)], h4: [...now.h4, ...tail(S.h4)] };
  assert.ok(withLater.h1.some((b) => b.open_ms < at && b.close_ms > at), "a 1H bar is still forming at the close");
  const bad = athenaDecision(withLater);
  assert.deepEqual(bad.cards, base.cards);
  assert.equal(bad.stance, base.stance);
  assert.deepEqual(bad.trade, base.trade);
  // the input builder itself never hands over a bar that closes later
  for (const k of ["m15", "h1", "h4"]) assert.ok(now[k].every((b) => b.close_ms <= at), k);
  // the daily reading: the last daily bar is yesterday's, whatever today's closed 1H bars did
  const d = dailyBars(now.h1);
  assert.ok(d.at(-1).close_ms <= at - 10 * H, "the last daily bar closed before today's session");
  const today = now.h1.filter((b) => b.open_ms > d.at(-1).close_ms);
  assert.ok(today.length >= 5, "today has closed 1H bars");
  const moved = now.h1.map((b) => (b.open_ms > d.at(-1).close_ms ? { ...b, high: b.high + 500, low: b.low + 500, open: b.open + 500, close: b.close + 500 } : b));
  assert.equal(trendLean(dailyBars(moved)), trendLean(d), "the day in progress does not move the daily reading");
});

test("ATH-2 too little history is recorded as such, never guessed: no cards, no side, no plan", () => {
  const at = closeAt(12);
  const full = athenaInputsAt(S, at);
  const short = { m15: full.m15, h1: full.h1.slice(-ATHENA_RULES.min_h1_bars + 1), h4: full.h4 };
  const d = athenaDecision(short);
  assert.equal(d.reason, "not_enough_history");
  assert.equal(d.history_ok, false);
  assert.deepEqual([d.cards, d.side, d.trade, d.stance], [[], null, null, "WAIT"]);
  assert.equal(d.history.h1, ATHENA_RULES.min_h1_bars - 1);
  assert.equal(athenaDecision({ ...full, h4: full.h4.slice(-ATHENA_RULES.min_h4_bars + 1) }).reason, "not_enough_history");
});

test("ATH-3 the entry rule: all four readings at least 0.15 on the quorum's side, at a close from 07:00 to 20:00 UTC; the plan is 1R each way", () => {
  const cards = (d1, h4, h1, m15) => [["D1", d1], ["H4", h4], ["H1", h1], ["M15", m15]].map(([key, lean]) => ({ key, lean }));
  assert.equal(entryRuleHolds(cards(0.2, 0.15, 0.5, 0.9), 1), true);
  assert.equal(entryRuleHolds(cards(0.2, 0.14, 0.5, 0.9), 1), false);
  assert.equal(entryRuleHolds(cards(-0.2, -0.3, -0.15, -1), -1), true);
  assert.equal(entryRuleHolds(cards(0.2, 0.3, 0.5, 0.9), -1), false);
  assert.equal(entryRuleHolds(cards(0.2, null, 0.5, 0.9), 1), false);
  // on the market: every traded decision obeys the rule and the hours, every waiting one says why
  let traded = 0, outside = 0;
  for (const b of S.m15.slice(-1500)) {
    const d = athenaDecision(athenaInputsAt(S, b.close_ms));
    const hour = new Date(b.close_ms).getUTCHours();
    if (d.reason === "ok") {
      traded++;
      const dir = d.stance === "BUY" ? 1 : -1;
      assert.ok(hour >= 7 && hour < 20);
      assert.equal(entryRuleHolds(d.cards, dir), true);
      assert.equal(d.trade.side, d.stance);
      assert.equal(Math.round(dir * (d.trade.tp - d.trade.entry) * 100) / 100, ATHENA_RULES.burst_tp);
      assert.equal(Math.round(dir * (d.trade.entry - d.trade.stop) * 100) / 100, ATHENA_RULES.burst_stop);
      assert.deepEqual(d.trade.locks, [{ at: 8, to: 1 }, { at: 20, to: 8 }, { at: 40, to: 25 }]);
    }
    if (d.reason === "outside_burst_hours") { outside++; assert.ok(hour < 7 || hour >= 20); assert.equal(d.entry_rule_holds, true); assert.equal(d.trade, null); }
    if (d.reason === "trend_not_aligned") assert.equal(d.entry_rule_holds, false);
  }
  assert.ok(traded > 0 && outside > 0);
});
