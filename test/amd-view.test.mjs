import test from "node:test";
import assert from "node:assert/strict";
import { readAmdView, amdInputsOf, AMD_VIEW_SCHEMA } from "../src/amd-view.mjs";
import { DECISION_LATEST_KEY } from "../src/decision-engine.mjs";
import { CONTROL_ARM, PLAN_LEARNING_KEY } from "../src/plan-learning.mjs";
import { d1, kv } from "./support/liquidity-view-seed.mjs";

const M15_MS = 15 * 60_000;
const bar = (idx, o, h, l, c) => {
  const openMs = Date.parse("2026-11-16T00:00:00Z") + idx * M15_MS;
  return {
    open_time: new Date(openMs).toISOString(),
    close_time: new Date(openMs + M15_MS).toISOString(),
    open: o, high: h, low: l, close: c, volume: 100
  };
};

function buildDistributionSeries(base = 2650) {
  const acc = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return bar(i, base - 0.5, base + 2.3, base - 1.2, base + 0.5);
    if (i === 37) return bar(i, base + 0.5, base + 1.2, base - 2.3, base - 0.5);
    const up = i % 2 === 0;
    return up ? bar(i, base - 0.5, base + 2.0, base - 1.5, base + 0.5) : bar(i, base + 0.5, base + 1.5, base - 2.0, base - 0.5);
  });
  return [
    ...acc,
    bar(40, 2649.0, 2649.2, 2645.5, 2648.8),
    bar(41, 2649.0, 2653.0, 2649.0, 2652.8),
    bar(42, 2652.8, 2654.0, 2650.5, 2653.6)
  ];
}

test("AMD View (PR 4): returns distribution analysis, feed provenance, shadow plan, and recent setups strictly read-only", async () => {
  const db = d1(), store = kv();
  const candles = buildDistributionSeries();
  const now = Date.parse(candles.at(-1).close_time) + 1_000;

  await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
  await store.put(DECISION_LATEST_KEY, JSON.stringify({
    decision_key: "OANDA:XAUUSD:15:1794846600000",
    bar_close: candles.at(-1).close_time,
    amd: { schema: "cryptophys.amd-phase.v1", state: "DISTRIBUTION", direction: 1, direction_label: "BULLISH", score: 0.85 },
    strategy_plans: {
      long: {
        amd_distribution: { status: "shadow", entry: 2649.85, stop: 2644.7, tp1: 2662.3, tp2: 2667.45, at_level: false, rrr: { tp1: 2.42 } }
      },
      short: {}
    }
  }));
  await store.put(PLAN_LEARNING_KEY, JSON.stringify({
    agents: [{ agent: "amd_distribution", setups: 12, mean_r: 0.42, fill_rate: 0.75, target_rate: 0.5 }]
  }));

  db.raw.exec("CREATE TABLE IF NOT EXISTS plan_setups (agent TEXT, side TEXT, opened_at TEXT, action TEXT, at_level INTEGER, status TEXT, results_json TEXT)");
  db.raw.prepare("INSERT INTO plan_setups VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "amd_distribution", "BUY", candles.at(-1).close_time, "ENTER_LIMIT", 0, "resolved", JSON.stringify({ [CONTROL_ARM]: { s: "tp1", r: 1.6, f: 1 } })
  );

  const seenSql = [];
  const origPrepare = db.prepare;
  db.prepare = (sql) => {
    seenSql.push(sql);
    if (/^\s*(CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|REPLACE)\b/i.test(sql)) throw new Error(`Mutation refused: ${sql}`);
    return origPrepare(sql);
  };
  const putsBefore = store.puts.length;

  const view = await readAmdView({ AMD_MODE: "record", DB: db, SIGNAL_CACHE: store }, {
    now,
    strategy: { price: 2653.6, atr_h1: 8 }
  });

  assert.equal(view.schema, AMD_VIEW_SCHEMA);
  assert.equal(view.mode, "record");
  assert.deepEqual(view.scale, { prices: "feed", symbol: "OANDA:XAUUSD" });
  assert.deepEqual(view.provenance, { bars: "feed_m15_closed", corroboration: "lens_b_non_pricing" });
  assert.equal(view.analysis.state, "DISTRIBUTION");
  assert.equal(view.analysis.direction, 1);
  assert.ok(view.plans.long);
  assert.equal(view.plans.long.role, "shadow");
  assert.equal(view.plans.short, null);
  assert.equal(view.record.setups, 12);
  assert.equal(view.recent.length, 1);
  assert.equal(view.recent[0].r, 1.6);
  assert.doesNotMatch(JSON.stringify(view.reading), /"extreme_price"|"acc_high"|"acc_low"|"draw_target"|"fvg_box"/);
  assert.ok(seenSql.every((s) => /^\s*SELECT\b/i.test(s)));
  assert.equal(store.puts.length, putsBefore);
});

test("AMD View (PR 4): handles cold D1 with missing tables gracefully", async () => {
  const cold = await readAmdView({ AMD_MODE: "off", DB: d1(), SIGNAL_CACHE: kv() }, { now: Date.now() });
  assert.equal(cold.schema, AMD_VIEW_SCHEMA);
  assert.equal(cold.mode, "off");
  assert.equal(cold.analysis.state, "INSUFFICIENT_DATA");
  assert.deepEqual(cold.recent, []);
  assert.equal(cold.plans.long, null);
  assert.equal(cold.plans.short, null);
});

test("AMD View (#732 review, P2): the analyzer gets the HTF bias and Lens B / GMI corroboration, so its pillar can score", async () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const fresh = { at_ms: now - 60_000, facts: { sweep: { side: "sell", age_min: 6, vol_pctl: 92, reclaimed: true } } };
  assert.deepEqual(amdInputsOf({ strategy: { direction: 1 }, liquidityState: fresh, m15Snapshot: { huds: { kinetic_engine: { fields: { fp_status: "ABSORPTION BID" } } } }, now }),
    { htfBias: "BULLISH", corroboration: { lens_b_sweep: true, gmi_absorption: true } });
  assert.deepEqual(amdInputsOf({ now }), { htfBias: "NEUTRAL", corroboration: { lens_b_sweep: false, gmi_absorption: false } }, "nothing stored: neutral, no corroboration");
  assert.equal(amdInputsOf({ strategy: { direction: -1 }, now }).htfBias, "BEARISH");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, at_ms: now - 16 * 60_000 }, now }).corroboration.lens_b_sweep, false, "a stale lens state");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, facts: { sweep: { ...fresh.facts.sweep, age_min: 16 } } }, now }).corroboration.lens_b_sweep, false, "a sweep older than 15 minutes");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, facts: { sweep: { ...fresh.facts.sweep, reclaimed: false } } }, now }).corroboration.lens_b_sweep, false, "not reclaimed");

  // the view: the same bars, with and without the stored inputs; the pillar moves only with them
  const viewWith = async (extra) => {
    const store = kv(), candles = buildDistributionSeries();
    const at = Date.parse(candles.at(-1).close_time) + 1_000;
    await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
    if (extra) {
      await store.put("liquidity:state:v1", JSON.stringify({ ...fresh, at_ms: at - 60_000 }));
      await store.put("hud:15:latest", JSON.stringify({ huds: { kinetic_engine: { fields: { fp_status: "WALL" } } } }));
    }
    return readAmdView({ AMD_MODE: "record", DB: d1(), SIGNAL_CACHE: store }, { now: at, strategy: { price: 2653.6, atr_h1: 8, direction: extra ? 1 : 0 } });
  };
  const bare = await viewWith(false), full = await viewWith(true);
  assert.deepEqual(full.inputs, { htf_bias: "BULLISH", corroboration: { lens_b_sweep: true, gmi_absorption: true } });
  assert.deepEqual(bare.inputs, { htf_bias: "NEUTRAL", corroboration: { lens_b_sweep: false, gmi_absorption: false } });
  assert.equal(full.analysis.state, "DISTRIBUTION");
  assert.equal(bare.analysis.pillars.htf_corroboration, 0);
  assert.ok(full.analysis.pillars.htf_corroboration > 0, JSON.stringify(full.analysis.pillars));
  assert.ok(full.analysis.score > bare.analysis.score);
});
