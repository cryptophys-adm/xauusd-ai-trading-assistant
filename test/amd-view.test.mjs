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
  // the shadow variant is listed next to amd_distribution (owner 2026-12-01), with its own plans and record
  assert.deepEqual(Object.keys(view.variants), ["amd_distribution_15r"]);
  assert.deepEqual(view.variants.amd_distribution_15r, { plans: { long: null, short: null }, record: { setups: 0, mean_r: null, fill_rate: null, target_rate: null } });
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
  const fresh = { at_ms: now - 60_000, facts: { sweep: { side: "sell_side", age_min: 6, vol_pctl: 92, reclaimed: true } } };
  assert.deepEqual(amdInputsOf({ strategy: { direction: 1 }, liquidityState: fresh, m15Snapshot: { huds: { fabio_amt: { fields: { footprint_status: "BULL ABSORPTION" } } } }, now }),
    { htfBias: "BULLISH", corroboration: { lens_b_sweep: 1, gmi_absorption: 1 } });
  assert.deepEqual(amdInputsOf({ now }), { htfBias: "NEUTRAL", corroboration: { lens_b_sweep: 0, gmi_absorption: 0 } }, "nothing stored: neutral, no corroboration");
  assert.equal(amdInputsOf({ strategy: { direction: -1 }, now }).htfBias, "BEARISH");
  assert.deepEqual(["LONG", "SHORT", "NONE"].map((direction) => amdInputsOf({ strategy: { direction }, now }).htfBias), ["BULLISH", "BEARISH", "NEUTRAL"], "buildStrategy's own strings");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, at_ms: now - 16 * 60_000 }, now }).corroboration.lens_b_sweep, 0, "a stale lens state");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, facts: { sweep: { ...fresh.facts.sweep, age_min: 16 } } }, now }).corroboration.lens_b_sweep, 0, "a sweep older than 15 minutes");
  assert.equal(amdInputsOf({ liquidityState: { ...fresh, facts: { sweep: { ...fresh.facts.sweep, reclaimed: false } } }, now }).corroboration.lens_b_sweep, 0, "not reclaimed");
  // the sweep's age at read time is its stored age plus the state's age (the orchestrator's review of #745)
  const aged = (stateMin, sweepMin) => amdInputsOf({ liquidityState: { at_ms: now - stateMin * 60_000, facts: { sweep: { side: "sell_side", age_min: sweepMin, reclaimed: true } } }, now }).corroboration.lens_b_sweep;
  assert.equal(aged(14, 14), 0, "a 14-minute sweep in a 14-minute-old state is 28 minutes old");
  assert.equal(aged(1, 10), 1, "11 minutes old");
  assert.equal(aged(5, 10), 1, "15 minutes: still in");
  assert.equal(aged(6, 10), 0, "16 minutes: out");

  // the view: the same bars, with and without the stored inputs; the pillar moves only with them
  const viewWith = async (extra) => {
    const store = kv(), candles = buildDistributionSeries();
    const at = Date.parse(candles.at(-1).close_time) + 1_000;
    await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
    if (extra) {
      await store.put("liquidity:state:v1", JSON.stringify({ ...fresh, at_ms: at - 60_000 }));
      await store.put("hud:15:latest", JSON.stringify({ huds: { aegis_footprint: { fields: { footprint_status: "BUY WALL LIMIT" } } } }));
    }
    return readAmdView({ AMD_MODE: "record", DB: d1(), SIGNAL_CACHE: store }, { now: at, strategy: { price: 2653.6, atr_h1: 8, direction: extra ? 1 : 0 } });
  };
  const bare = await viewWith(false), full = await viewWith(true);
  assert.deepEqual(full.inputs, { htf_bias: "BULLISH", corroboration: { lens_b_sweep: 1, gmi_absorption: 1 } });
  assert.deepEqual(bare.inputs, { htf_bias: "NEUTRAL", corroboration: { lens_b_sweep: 0, gmi_absorption: 0 } });
  assert.equal(full.analysis.state, "DISTRIBUTION");
  assert.equal(bare.analysis.pillars.htf_corroboration, 0);
  assert.ok(full.analysis.pillars.htf_corroboration > 0, JSON.stringify(full.analysis.pillars));
  assert.ok(full.analysis.score > bare.analysis.score);
});

test("AMD engine path (#732 follow-up): assess() scores the HTF & corroboration pillar from the same stored inputs as the view", async () => {
  const de = await import("../src/decision-engine.mjs");
  const candles = buildDistributionSeries();
  const at = Date.parse(candles.at(-1).close_time) + 1_000;
  const zones = [{ low: 2640, high: 2642, price: 2641, candidate: true, label: "S1" }, { low: 2670, high: 2674, price: 2672, candidate: true, label: "R1" }];
  const loadedOf = (liquidityState, direction = "LONG") => ({
    inputs: { calendar: { events: [] }, amdBars: candles, m15Bars: candles },
    strategy: { decision: "WAIT", state: "SETUP_READY", direction, confidence: 0.6, alignment: 0.5, price: 2653.6, atr_h1: 8, key_levels: { zones }, plan: { at_level: true } },
    global: { timeframes: [] }, correlations: null, regime: "normal-trending",
    liquidity: { state: liquidityState, knobs: { enabled: false } }
  });
  const env = { AMD_MODE: "record" };
  const fresh = { at_ms: at - 60_000, facts: { sweep: { side: "sell_side", age_min: 5, vol_pctl: 95, reclaimed: true } } };
  const withSweep = de.assess(loadedOf(fresh), { now: at, env }).amd;
  const stale = de.assess(loadedOf({ ...fresh, at_ms: at - 20 * 60_000 }), { now: at, env }).amd;
  const none = de.assess(loadedOf(null, "NONE"), { now: at, env }).amd;
  assert.equal(withSweep.state, "DISTRIBUTION");
  assert.ok(withSweep.pillars.htf_corroboration > stale.pillars.htf_corroboration, `a fresh reclaimed sweep adds Lens B corroboration: ${JSON.stringify([withSweep.pillars, stale.pillars])}`);
  assert.ok(stale.pillars.htf_corroboration > 0, "LONG reads BULLISH: the bias part scores even without a sweep");
  assert.equal(none.pillars.htf_corroboration, 0, "no direction and no stored state: nothing");
  // the view on the same stored inputs gives the same pillar
  const store = kv();
  await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
  await store.put("liquidity:state:v1", JSON.stringify(fresh));
  const view = await readAmdView({ AMD_MODE: "record", DB: d1(), SIGNAL_CACHE: store }, { now: at, strategy: { price: 2653.6, atr_h1: 8, direction: "LONG" } });
  assert.equal(view.analysis.pillars.htf_corroboration, withSweep.pillars.htf_corroboration);
});

test("AMD engine path (#732 follow-up): the AMD pillar now scoring changes no guard, plan, entry, stop or target", async () => {
  const de = await import("../src/decision-engine.mjs");
  const candles = buildDistributionSeries();
  const at = Date.parse(candles.at(-1).close_time) + 1_000;
  const zones = [{ low: 2640, high: 2642, price: 2641, candidate: true, label: "S1" }, { low: 2670, high: 2674, price: 2672, candidate: true, label: "R1" }];
  const loaded = (liquidityState) => ({
    inputs: { calendar: { events: [] }, amdBars: candles, m15Bars: candles },
    strategy: { decision: "WAIT", state: "SETUP_READY", direction: "LONG", confidence: 0.6, alignment: 0.5, price: 2653.6, atr_h1: 8, key_levels: { zones }, plan: { at_level: true } },
    global: { timeframes: [] }, correlations: null, regime: "normal-trending",
    liquidity: { state: liquidityState, knobs: { enabled: false } }
  });
  const fresh = { at_ms: at - 60_000, facts: { sweep: { side: "sell_side", age_min: 5, vol_pctl: 95, reclaimed: true } } };
  // amd_distribution is a shadow agent (not in STRATEGY_AGENTS_LIVE): its plan is recorded, never picked
  const strip = (a) => JSON.parse(JSON.stringify(a.guards, (k, v) => (k === "amd_distribution" ? undefined : v)));
  const scored = de.assess(loaded(fresh), { now: at, env: { AMD_MODE: "record" } });
  const unscored = de.assess(loaded(null), { now: at, env: { AMD_MODE: "record" } });
  const off = de.assess(loaded(fresh), { now: at, env: { AMD_MODE: "off" } });
  assert.ok(scored.amd.pillars.htf_corroboration > unscored.amd.pillars.htf_corroboration);
  assert.deepEqual(strip(scored), strip(unscored), "the same guards, plans, entries, stops and targets");
  assert.deepEqual(strip(scored), strip(off), "and the same as with AMD off");
});

test("AMD view (#745 review): with the owner's lens B switch off the view reads no lens B state, as the engine", async () => {
  const { resetLensStateMemoForTests } = await import("../src/lens-policy.mjs");
  const candles = buildDistributionSeries();
  const at = Date.parse(candles.at(-1).close_time) + 1_000;
  const fresh = { at_ms: at - 60_000, facts: { sweep: { side: "sell_side", age_min: 5, reclaimed: true } } };
  const run = async (liquidityEnabled) => {
    resetLensStateMemoForTests();
    const store = kv(), db = d1();
    db.raw.exec("CREATE TABLE omega_settings (id INTEGER PRIMARY KEY, settings TEXT)");
    db.raw.prepare("INSERT INTO omega_settings VALUES (1, ?)").run(JSON.stringify({ liquidity_enabled: liquidityEnabled }));
    await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
    await store.put("liquidity:state:v1", JSON.stringify(fresh));
    return readAmdView({ AMD_MODE: "record", DB: db, SIGNAL_CACHE: store }, { now: at, strategy: { price: 2653.6, atr_h1: 8, direction: "LONG" } });
  };
  assert.equal((await run(true)).inputs.corroboration.lens_b_sweep, 1);
  assert.equal((await run(false)).inputs.corroboration.lens_b_sweep, 0, "switch off: no lens B corroboration");
  resetLensStateMemoForTests();
});

test("AMD inputs (#737, #760; signed since AMD3): gmi_absorption reads real buildHudSnapshot fabio_amt/aegis_footprint fields, never dead kinetic_engine.fp_status", async () => {
  const { buildHudSnapshot } = await import("../local-engines/producer/src/hud-snapshot.mjs");
  const series = (count, minutes, endOpenMs) => {
    const step = minutes * 60_000;
    return Array.from({ length: count }, (_, i) => {
      const openMs = endOpenMs - (count - 1 - i) * step;
      const open = 3900 + Math.sin(i / 9) * 15 + i * 0.02;
      const close = open + Math.sin(i / 3) * 3;
      return { time: openMs / 1000, open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + step).toISOString(), open, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.2, close, volume: 1000 + (i % 17) * 40 };
    });
  };
  const last = Date.parse("2026-11-03T09:00:00Z");
  const now = Date.parse("2026-11-03T10:03:00Z");
  const bundle = {
    timeframes: {
      H1: { candles: series(400, 60, last) },
      M15: { candles: series(400, 15, last + 45 * 60_000) },
      M1: { candles: series(400, 1, last + 59 * 60_000) },
      H4: { candles: series(360, 240, Date.parse("2026-11-03T04:00:00Z")) },
      D1: { candles: series(360, 1440, Date.parse("2026-11-01T22:00:00Z")) },
      W1: { candles: series(220, 10080, Date.parse("2026-10-25T21:00:00Z")) }
    }
  };
  const realSnap = buildHudSnapshot(bundle, { chart: "M15", now });
  assert.equal(realSnap.huds.kinetic_engine.fields.fp_status, undefined, "producer never writes kinetic_engine.fp_status");
  assert.ok("footprint_status" in realSnap.huds.fabio_amt.fields);
  assert.ok("footprint_status" in realSnap.huds.aegis_footprint.fields);

  // Dead path alone must stay false
  assert.equal(amdInputsOf({ m15Snapshot: { huds: { kinetic_engine: { fields: { fp_status: "BULL ABSORPTION" } } } }, now }).corroboration.gmi_absorption, 0);

  // Real snapshot fields drive gmi_absorption, signed by the verdict's side (AMD3): gmi-core's own strings
  const withAbs = structuredClone(realSnap);
  withAbs.huds.fabio_amt.fields.footprint_status = "BULL ABSORPTION";
  assert.equal(amdInputsOf({ m15Snapshot: withAbs, now }).corroboration.gmi_absorption, 1);

  const fallbackAegis = structuredClone(realSnap);
  fallbackAegis.huds.fabio_amt.fields.footprint_status = null;
  fallbackAegis.huds.aegis_footprint.fields.footprint_status = "BEAR SQUEEZE";
  assert.equal(amdInputsOf({ m15Snapshot: fallbackAegis, now }).corroboration.gmi_absorption, -1);

  const quiet = structuredClone(realSnap);
  quiet.huds.fabio_amt.fields.footprint_status = "NEUTRAL";
  quiet.huds.aegis_footprint.fields.footprint_status = "NEUTRAL";
  assert.equal(amdInputsOf({ m15Snapshot: quiet, now }).corroboration.gmi_absorption, 0);
});
