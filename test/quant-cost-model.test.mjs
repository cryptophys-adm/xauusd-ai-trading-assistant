import test from "node:test";
import assert from "node:assert/strict";
import {
  COST_MODEL_SCHEMA,
  LEGACY_FIXED_COST_MODEL,
  DEFAULT_REALISTIC_COST_MODEL,
  utcSessionOf,
  effectiveSpread,
  countSwapNights,
  applyExecutionCosts,
  stressCostModels
} from "../src/quant-cost-model.mjs";

test("Q2: LEGACY_FIXED_COST_MODEL reproduces fixed USD 0.20 spread with zero slippage/commission/swap", () => {
  assert.equal(LEGACY_FIXED_COST_MODEL.schema, COST_MODEL_SCHEMA);
  const openMs = Date.parse("2026-11-18T14:00:00Z"); // NY session Wednesday
  const closeMs = Date.parse("2026-11-18T16:00:00Z");
  assert.equal(effectiveSpread(openMs, LEGACY_FIXED_COST_MODEL, { newsActive: true }), 0.2);

  const res = applyExecutionCosts({
    side: "BUY",
    entry: 2650,
    exit: 2655,
    stop: 2645,
    lots: 0.1,
    open_ms: openMs,
    close_ms: closeMs,
    news_entry: true
  }, LEGACY_FIXED_COST_MODEL);

  // Gross: +5 * 0.1 * 100 = USD 50; risk: USD 50 (1.0R); spread cost: 0.20 * 0.1 * 100 = USD 2 (0.04R)
  assert.equal(res.gross_usd, 50);
  assert.equal(res.cost_usd, 2);
  assert.equal(res.net_usd, 48);
  assert.equal(res.gross_r, 1);
  assert.equal(res.net_r, 0.96);
  assert.equal(res.breakdown.slippage_usd, 0);
  assert.equal(res.breakdown.commission_usd, 0);
  assert.equal(res.breakdown.swap_usd, 0);
});

test("Q2: DEFAULT_REALISTIC_COST_MODEL scales spread across sessions, rollover quarantine, and news", () => {
  const londonMs = Date.parse("2026-11-16T09:00:00Z");
  const asiaMs = Date.parse("2026-11-16T02:00:00Z");
  const rolloverMs = Date.parse("2026-11-16T22:05:00Z"); // within NY 16:55-18:15 rollover quarantine
  assert.equal(utcSessionOf(londonMs), "london");
  assert.equal(utcSessionOf(asiaMs), "asia");
  const sLondon = effectiveSpread(londonMs, DEFAULT_REALISTIC_COST_MODEL);
  const sAsia = effectiveSpread(asiaMs, DEFAULT_REALISTIC_COST_MODEL);
  const sRollover = effectiveSpread(rolloverMs, DEFAULT_REALISTIC_COST_MODEL);
  const sNews = effectiveSpread(londonMs, DEFAULT_REALISTIC_COST_MODEL, { newsActive: true });
  assert.ok(sAsia > sLondon);
  assert.ok(sRollover > sAsia);
  assert.ok(sNews > sLondon);
});

test("Q2: countSwapNights weights Wednesday rollover 3x and stressCostModels degrades net R monotonically", () => {
  // Tuesday 2026-11-17 20:00 UTC -> Wednesday 2026-11-18 23:00 UTC crosses Tue 22:00 (1) + Wed 22:00 (3) = 4 swap nights
  const openTue = Date.parse("2026-11-17T20:00:00Z");
  const closeWedNight = Date.parse("2026-11-18T23:00:00Z");
  assert.equal(countSwapNights(openTue, closeWedNight), 4);

  const trade = {
    side: "BUY",
    entry: 2650,
    exit: 2656,
    stop: 2645,
    lots: 0.1,
    open_ms: openTue,
    close_ms: closeWedNight
  };
  const stressed = stressCostModels(DEFAULT_REALISTIC_COST_MODEL, [1, 1.5, 2]).map((m) => applyExecutionCosts(trade, m));
  assert.ok(stressed[0].net_r > stressed[1].net_r && stressed[1].net_r > stressed[2].net_r);
  assert.ok(stressed[0].cost_usd > 0);
  assert.equal(stressed[0].breakdown.swap_nights, 4);
  assert.ok(stressed[0].breakdown.swap_usd < 0);
});

test("Q2b (#720 review): a trade held over the weekend is charged business-day rollovers only (the triple day carries the weekend)", () => {
  // Monday 10:00 to the next Monday 10:00: Mon, Tue, Wed (x3), Thu, Fri = 7 events; Saturday and Sunday add none
  assert.equal(countSwapNights(Date.parse("2026-11-16T10:00:00Z"), Date.parse("2026-11-23T10:00:00Z")), 7);
  // Friday 10:00 to Monday 10:00: Friday's rollover only
  assert.equal(countSwapNights(Date.parse("2026-11-20T10:00:00Z"), Date.parse("2026-11-23T10:00:00Z")), 1);
});
