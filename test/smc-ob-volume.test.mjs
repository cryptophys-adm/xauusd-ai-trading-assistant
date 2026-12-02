// Order block buy/sell volume and its distribution (owner 2026-12-02, after comparing /#/structure 5m with OpenMarket;
// display only): src/smc-structure.mjs obVolumeSplit and drawnVolumeShares, the view's fields (src/smc-structure-view.mjs)
// and the seed's fixtures. Tick volume split by bar direction, not real order flow. Pure, no network, no KV/D1.
import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeBars, analyzeSmc, drawnVolumeShares, obVolume, obVolumeSplit, orderBlocks, smcBars, SMC_TOOLKIT, SMC_V1, SMC_VIEW_BARS
} from "../src/smc-structure.mjs";
import { SMC_CHARTS, smcChart } from "../src/smc-structure-view.mjs";
import { NOW as SEED_NOW, smcSeries } from "./support/nexus-smc-seed.mjs";
import { readFileSync } from "node:fs";

const T0 = Date.parse("2026-11-30T00:00:00Z"), M15 = 15 * 60_000, BASE = 2600;
const candle = (i, o, h, l, c, extra = {}) => ({ open_time: new Date(T0 + i * M15).toISOString(), close_time: new Date(T0 + (i + 1) * M15).toISOString(), open: BASE + o, high: BASE + h, low: BASE + l, close: BASE + c, volume: 100, src: "mt5", ...extra });
/** A seeded random walk on MT5 tick volume (deterministic), every 7th bar a doji. */
function walk(n, seed = 7) {
  let s = seed, p = 0;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = i % 7 === 3 ? o : p + (rnd() - 0.5) * 4;
    return candle(i, o, Math.max(o, p) + rnd() * 1.5, Math.min(o, p) - rnd() * 1.5, p, { volume: 40 + Math.round(rnd() * 200) });
  });
}
const NEW_FIELDS = ["vol_total", "vol_buy", "vol_sell", "buy_pct", "vol_share_drawn"];
const fixture = JSON.parse(readFileSync(new URL("./fixtures/nexus-smc/smc-record.json", import.meta.url), "utf8"));
const seedCharts = () => {
  const series = smcSeries();
  return SMC_CHARTS.map((c) => [c, series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`]]);
};

/**
 * The seed of OBV-1: a bullish break at bar 4 of the pivot at bar 0; the order block is the last down bar before it
 * (bar 1), and its span runs to the break: bar 1 down (200), bar 2 a doji (50), bar 3 up (120), bar 4 up (300).
 */
function splitSeed(extra = {}) {
  const bars = [
    candle(0, 10, 10.5, 9.5, 10, { volume: 70 }),
    candle(1, 10, 10.2, 8.8, 9, { volume: 200, ...(extra[1] ?? {}) }),
    candle(2, 9, 9.6, 8.6, 9, { volume: 50, ...(extra[2] ?? {}) }),
    candle(3, 9, 10.4, 8.9, 10.2, { volume: 120 }),
    candle(4, 10.2, 12.5, 10.1, 12.3, { volume: 300 }),
    candle(5, 12.3, 13, 12, 12.8, { volume: 90 })
  ];
  const b = smcBars(bars, { maxBars: Infinity });
  return { b, ev: [{ tier: "internal", kind: "BOS", direction: 1, price: BASE + 10.5, pivot_idx: 0, break_idx: 4 }] };
}

test("OBV-1. the split by bar direction: up is buy, down is sell, a doji half each; exact numbers on a seed", () => {
  const { b, ev } = splitSeed();
  assert.deepEqual(obVolumeSplit(b, 1, 4), { total: 670, buy: 445, sell: 225, buy_pct: 0.6642, reason: null }, "200 sell + 50 half each + 120 + 300 buy");
  assert.deepEqual(obVolumeSplit(b, 3, 3), { total: 120, buy: 120, sell: 0, buy_pct: 1, reason: null }, "an up bar");
  assert.deepEqual(obVolumeSplit(b, 1, 1), { total: 200, buy: 0, sell: 200, buy_pct: 0, reason: null }, "a down bar");
  assert.deepEqual(obVolumeSplit(b, 2, 2), { total: 50, buy: 25, sell: 25, buy_pct: 0.5, reason: null }, "a doji");
  const { active, breakers, drawn_volume } = orderBlocks(b, ev);
  assert.equal(active.length, 1);
  const [ob] = active;
  assert.equal(ob.origin_idx, 1, "the last down bar before the break");
  assert.deepEqual(NEW_FIELDS.map((k) => ob[k]), [670, 445, 225, 0.6642, 1]);
  assert.equal(ob.activity_volume, ob.vol_total, "activity_volume kept, equal to vol_total");
  assert.equal(ob.volume_share, 1, "volume_share (per side, active only) unchanged");
  assert.deepEqual([breakers.length, drawn_volume], [0, { drawn: 1, counted: 1, partial: false }]);
});

test("OBV-2. null on a zero volume and on a non-MT5 bar: every new field null, with the existing volume_reason", () => {
  for (const [name, extra, reason] of [["volume 0", { 2: { volume: 0 } }, "no_volume"], ["volume missing", { 2: { volume: null } }, "no_volume"], ["TradingView bar", { 1: { src: "tradingview" } }, "mixed_source"], ["the executor's broker", { 2: { src: "mt5-exec" } }, "mixed_source"]]) {
    const { b, ev } = splitSeed(extra);
    assert.deepEqual(obVolumeSplit(b, 1, 4), { total: null, buy: null, sell: null, buy_pct: null, reason }, name);
    const [ob] = orderBlocks(b, ev).active;
    assert.deepEqual(NEW_FIELDS.map((k) => ob[k]), [null, null, null, null, null], name);
    assert.equal(ob.volume_reason, reason, name);
    assert.equal(ob.activity_volume, null, name);
  }
  // The mt5-feed source (the same venue) counts.
  const { b } = splitSeed({ 2: { src: "mt5-feed" } });
  assert.equal(obVolumeSplit(b, 1, 4).total, 670);
});

test("OBV-3. vol_share_drawn: over every order block and breaker drawn, both sides, sums to 1; a box without volume is left out and the chart reads partial", () => {
  const items = [{ vol_total: 300 }, { vol_total: 100 }, { vol_total: null }, { vol_total: 200 }, { vol_total: 1 }];
  const d = drawnVolumeShares(items);
  assert.deepEqual(d, { drawn: 5, counted: 4, partial: true });
  assert.equal(items[2].vol_share_drawn, null);
  assert.ok(Math.abs(items.reduce((s, x) => s + (x.vol_share_drawn ?? 0), 0) - 1) < 1e-9, "largest remainder: exactly 1 at 4 decimals");
  assert.deepEqual(items.map((x) => x.vol_share_drawn), [0.4992, 0.1664, null, 0.3328, 0.0016]);
  assert.deepEqual(drawnVolumeShares([{ vol_total: null }]), { drawn: 1, counted: 0, partial: false });
  assert.deepEqual(drawnVolumeShares([]), { drawn: 0, counted: 0, partial: false });
  // Every chart of the seed and of random walks (V1 and Toolkit): the drawn set with volume sums to 1 (±1e-4).
  const charts = [...seedCharts().map(([c, candles]) => [c.label, smcChart(candles, c, { now: SEED_NOW })])];
  for (const seed of [3, 7, 19]) for (const opts of [SMC_V1, SMC_TOOLKIT]) {
    const a = analyzeSmc(walk(400, seed), { maxBars: 400, opts });
    charts.push([`walk ${seed} ${opts === SMC_V1 ? "v1" : "toolkit"}`, a]);
  }
  let checked = 0;
  for (const [name, ch] of charts) {
    const drawn = [...ch.order_blocks, ...ch.breakers];
    const counted = drawn.filter((x) => typeof x.vol_total === "number");
    assert.deepEqual(ch.ob_volume, { drawn: drawn.length, counted: counted.length, partial: counted.length > 0 && counted.length < drawn.length }, name);
    for (const x of drawn) assert.equal(x.vol_share_drawn == null, x.vol_total == null, `${name}: a share exactly when there is volume`);
    if (counted.length) { assert.ok(Math.abs(counted.reduce((s, x) => s + x.vol_share_drawn, 0) - 1) <= 1e-4, name); checked += 1; }
    const sides = new Set(counted.map((x) => x.side));
    if (counted.length && ch.breakers.some((x) => x.vol_total != null) && ch.order_blocks.some((x) => x.vol_total != null)) assert.ok(sides.size >= 2, `${name}: breakers and order blocks share one denominator`);
  }
  assert.ok(checked >= 8, `${checked} charts with volume`);
  // The seed's 4H is partial (TradingView bars in some spans), its 1D has none.
  assert.equal(fixture.charts["240"].ob_volume.partial, true);
  assert.deepEqual([fixture.charts.D.ob_volume.counted, fixture.charts.D.ob_volume.partial], [0, false]);
});

test("OBV-4. no lookahead: a bar still open, or one after the read time, changes no volume field", () => {
  for (const [c, candles] of seedCharts()) {
    const ms = c.interval_s * 1000, last = candles.at(-1), lastClose = Date.parse(last.close_time);
    const now = lastClose + ms / 2;
    const forming = { ...last, open_time: last.close_time, close_time: new Date(lastClose + ms).toISOString(), open: last.close, high: last.close + 40, low: last.close - 40, close: last.close + 30, volume: 99_999 };
    const later = { ...forming, open_time: forming.close_time, close_time: new Date(lastClose + 2 * ms).toISOString() };
    const base = smcChart(candles, c, { now });
    for (const extra of [[forming], [forming, later]]) {
      const ch = smcChart([...candles, ...extra], c, { now });
      assert.deepEqual([ch.order_blocks, ch.breakers, ch.ob_volume], [base.order_blocks, base.breakers, base.ob_volume], c.label);
    }
  }
  // A box's split reads its own bars only: the bars after its break never enter it.
  const b = smcBars(walk(300, 11), { maxBars: Infinity });
  const full = analyzeBars(b, { opts: SMC_V1 });
  for (const ob of [...full.order_blocks, ...full.breakers]) {
    const cut = obVolumeSplit(b.slice(0, ob.break_idx + 1), ob.origin_idx, ob.break_idx);
    assert.deepEqual([cut.total, cut.buy, cut.sell, cut.buy_pct], [ob.vol_total, ob.vol_buy, ob.vol_sell, ob.buy_pct]);
  }
});

test("OBV-5. vol_total is obVolume's sum over the same span (= activity_volume); buy + sell = total; buy_pct rounded to 4 decimals", () => {
  let n = 0;
  for (const seed of [5, 7, 13, 29]) for (const opts of [SMC_V1, SMC_TOOLKIT]) {
    const b = smcBars(walk(500, seed), { maxBars: Infinity });
    const a = analyzeBars(b, { opts });
    for (const ob of [...a.order_blocks, ...a.breakers]) {
      const v = obVolume(b, ob.origin_idx, ob.break_idx);
      assert.equal(ob.vol_total, v.volume);
      assert.equal(ob.activity_volume, ob.vol_total);
      assert.equal(ob.vol_buy + ob.vol_sell, ob.vol_total);
      assert.equal(ob.buy_pct, Math.round((ob.vol_buy / ob.vol_total) * 1e4) / 1e4);
      n += 1;
    }
  }
  assert.ok(n > 20, `${n} boxes`);
});

test("OBV-6. the view serves the fields on every order block and breaker, raw volumes and no new price; V1's other fields unchanged", () => {
  const OB_KEYS = ["top", "bottom", "side", "state", "tier", "event", "origin_time", "break_time", "mitigation_pct", "activity_volume", "volume_share", "volume_reason", ...NEW_FIELDS, "source_id"];
  const BR_KEYS = ["top", "bottom", "side", "tier", "origin_time", "breaker_time", "volume_reason", ...NEW_FIELDS, "source_id"];
  for (const tf of ["5", "15", "60", "240", "D"]) {
    const ch = fixture.charts[tf];
    assert.ok(ch.order_blocks.length + ch.breakers.length > 0, tf);
    for (const o of ch.order_blocks) assert.deepEqual(Object.keys(o).filter((k) => k !== "from_edge"), OB_KEYS, tf);
    for (const o of ch.breakers) assert.deepEqual(Object.keys(o).filter((k) => k !== "from_edge"), BR_KEYS, tf);
    assert.deepEqual(Object.keys(ch.ob_volume), ["drawn", "counted", "partial"]);
  }
  // analyzeSmc (V1, the studies' profile): the order block keys are main's plus the five new ones, in that order.
  const a = analyzeSmc(walk(300, 3), { maxBars: SMC_VIEW_BARS, opts: SMC_V1 });
  const MAIN = ["kind", "state", "side", "direction", "top", "bottom", "origin_idx", "origin_time", "break_idx", "break_time", "breaker_idx", "breaker_time", "tier", "event", "mitigation_pct", "activity_volume", "volume_reason", "volume_share"];
  for (const ob of [...a.order_blocks, ...a.breakers]) assert.deepEqual(Object.keys(ob), [...MAIN, ...NEW_FIELDS, "source_id"]);
  assert.ok("ob_volume" in a);
});
