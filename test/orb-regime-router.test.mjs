// ORB_REGIME_ROUTER_MODE (src/orb-regime-router.mjs; #798 Layer 2, the follow-up to RFC2c's #818): the session's regime from
// the opening range's width in ATR(1H) and the 1H regime; "on" turns a market entry into a limit in rotation and defensive
// sessions; "record" (default) stores only. The real-capture proof that record equals off is EG-6 (test/execution-gating.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { orbRegimeOf, orbRegimeStamp, orbRegimeRouterMode, ORB_ROUTER } from "../src/orb-regime-router.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ERA_SWITCHES } from "../src/ledger-omega4.mjs";

const M15 = 15 * 60_000;
// New York opens 08:00 New York time: 13:00Z on 2026-12-02 (EST). The range is the 13:00, 13:15 and 13:30 bars.
const OPEN = Date.parse("2026-12-02T13:00:00Z");
/** 15m bars from 12:00Z to 14:15Z; the range's three bars span `width` (in price), the others stay inside it. */
function sessionBars(width) {
  const out = [];
  for (let t = OPEN - 4 * M15; t <= OPEN + 5 * M15; t += M15) {
    const inRange = t >= OPEN && t < OPEN + 3 * M15;
    const hi = inRange && t === OPEN ? 4000 + width : 4000 + width / 2, lo = inRange && t === OPEN + M15 ? 4000 : 4000 + width / 2 - 0.1;
    out.push({ open_time: new Date(t).toISOString(), close_time: new Date(t + M15).toISOString(), open: lo + 0.05, high: Math.max(hi, lo + 0.1), low: lo, close: lo + 0.05 });
  }
  return out;
}
const snap = (chaos) => ({ huds: { kinetic_engine: { fields: { is_chaos: chaos } } } });
const ATR = 10;

test("ORB-R1 the switch: record by default; an FS1 row in plans; not an era switch", () => {
  assert.deepEqual([orbRegimeRouterMode({}), orbRegimeRouterMode({ ORB_REGIME_ROUTER_MODE: "off" }), orbRegimeRouterMode({ ORB_REGIME_ROUTER_MODE: " On " }), orbRegimeRouterMode({ ORB_REGIME_ROUTER_MODE: "x" })], ["record", "off", "on", "record"]);
  const e = switchByKey("ORB_REGIME_ROUTER_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value, [...e.values], e.era_switch], ["plans", "record", null, ["on", "record", "off"], false]);
  assert.equal(ERA_SWITCHES.includes("ORB_REGIME_ROUTER_MODE"), false);
  assert.deepEqual(ORB_ROUTER, { compression_atr: 1.2, rotation_atr: 2, defensive_risk_scale: 0.5 });
});

test("ORB-R2 the regime: compression_trend, rotation (wide or ranging), defensive (both chaotic), neutral", () => {
  const of = (width, h1Regime, chaos = [false, false]) => orbRegimeOf({ inputs: { m15Bars: sessionBars(width), h1Snapshot: snap(chaos[0]), m15Snapshot: snap(chaos[1]) }, atrH1: ATR, h1Regime });
  const c = of(8, "normal-trending");
  assert.deepEqual([c.regime, c.width_atr, c.session, c.range_status], ["compression_trend", 0.8, "new_york", "ok"]);
  assert.equal(of(8, "normal-ranging").regime, "rotation", "a ranging 1H is rotation whatever the width");
  assert.deepEqual([of(25, "normal-trending").regime, of(25, "normal-trending").width_atr], ["rotation", 2.5]);
  assert.equal(of(15, "normal-trending").regime, "neutral", "between 1.2 and 2.0");
  assert.equal(of(8, "normal-trending", [true, true]).regime, "defensive", "dual chaos first");
  assert.equal(of(8, "normal-trending", [true, false]).regime, "compression_trend", "one chaotic chart is not defensive");
  // Outside a session window: no range, neutral (unless ranging or chaotic).
  const out = orbRegimeOf({ inputs: { m15Bars: [] }, atrH1: ATR, h1Regime: "normal-trending" });
  assert.deepEqual([out.regime, out.width_atr], ["neutral", null]);
  assert.doesNotMatch(JSON.stringify(c), /\d{3,}\.\d/, "price-free");
});

test("ORB-R3 the stamp: record keeps the trade; on makes a market entry a limit in rotation and defensive only; off nothing", () => {
  const trade = { side: "SELL", action: "ENTER_MARKET", entry: 4005, stop: 4012, tp: 3990, trigger_required: true };
  const rec = { trade };
  const inputs = (w, chaos = false) => ({ m15Bars: sessionBars(w), h1Snapshot: snap(chaos), m15Snapshot: snap(chaos) });
  const st = (mode, w, h1Regime = "normal-trending", chaos = false, r = rec) => orbRegimeStamp(r, { env: { ORB_REGIME_ROUTER_MODE: mode }, inputs: inputs(w, chaos), atrH1: ATR, h1Regime });
  assert.deepEqual(st("off", 25), { stamp: null, trade });
  const recW = st("record", 25);
  assert.equal(recW.trade, trade, "record: the very same trade");
  assert.deepEqual([recW.stamp.regime, recW.stamp.would, recW.stamp.risk_scale_would], ["rotation", "ENTER_LIMIT", 1]);
  assert.deepEqual(st("on", 25).trade, { ...trade, action: "ENTER_LIMIT", trigger_required: false, orb_regime: "rotation" });
  const def = st("on", 8, "normal-trending", true);
  assert.deepEqual([def.trade.action, def.stamp.regime, def.stamp.risk_scale_would], ["ENTER_LIMIT", "defensive", 0.5]);
  assert.equal(st("on", 8).trade, trade, "compression_trend: unchanged");
  assert.equal(st("on", 15).trade, trade, "neutral: unchanged");
  const limit = { trade: { ...trade, action: "ENTER_LIMIT", trigger_required: false } };
  assert.equal(st("on", 25, "normal-trending", false, limit).trade, limit.trade, "a limit stays as it is");
  assert.equal(st("on", 25, "normal-trending", false, { trade: null }).stamp.would, null, "WAIT: nothing to change");
});
