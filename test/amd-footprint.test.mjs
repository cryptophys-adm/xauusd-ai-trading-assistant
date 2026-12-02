// AMD3 (the #737 audit): the AMD corroboration reads GMI's footprint verdict where the producer stores it
// (huds.fabio_amt.fields.footprint_status, the same value in huds.aegis_footprint), not a kinetic_engine fp_status that the
// stored 15m HUD never has, and it counts only in the box's own direction. The fixture is a real 15m HUD snapshot:
// the producer's buildHudSnapshot, stored and read back through storeHudSnapshot / loadHudSnapshot (KV hud:15:latest).
import test from "node:test";
import assert from "node:assert/strict";
import { amdInputsOf, footprintStatusOf, AMD_FOOTPRINT_SIDE } from "../src/amd-inputs.mjs";
import { analyzeAmd } from "../src/amd-analyzer.mjs";
import { readAmdView } from "../src/amd-view.mjs";
import { storeHudSnapshot, loadHudSnapshot } from "../src/hud-store.mjs";
import { buildHudSnapshot } from "../local-engines/producer/src/hud-snapshot.mjs";
import { d1, kv } from "./support/liquidity-view-seed.mjs";

// --- a real 15m HUD snapshot, from the producer ------------------------------------------------------------------
function series(count, minutes, endOpenMs) {
  const step = minutes * 60_000;
  return Array.from({ length: count }, (_, i) => {
    const openMs = endOpenMs - (count - 1 - i) * step;
    const open = 3900 + Math.sin(i / 9) * 15 + i * 0.02;
    const close = open + Math.sin(i / 3) * 3;
    return {
      time: openMs / 1000, open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + step).toISOString(),
      open, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.2, close, volume: 1000 + (i % 17) * 40
    };
  });
}
const lastM15Open = Date.parse("2026-11-03T09:00:00Z");
const hudNow = lastM15Open + 15 * 60_000 + 30_000;
const bundle = () => ({
  timeframes: {
    M5: { candles: series(1000, 5, lastM15Open + 10 * 60_000) },
    M1: { candles: series(3000, 1, lastM15Open + 14 * 60_000) },
    M15: { candles: series(1000, 15, lastM15Open) },
    H1: { candles: series(1000, 60, Date.parse("2026-11-03T08:00:00Z")) },
    H4: { candles: series(500, 240, Date.parse("2026-11-03T04:00:00Z")) },
    D1: { candles: series(500, 1440, Date.parse("2026-11-01T22:00:00Z")) },
    W1: { candles: series(260, 10080, Date.parse("2026-10-25T21:00:00Z")) }
  }
});
let stored = null;
async function storedM15Hud() {
  if (stored) return structuredClone(stored);
  const store = kv();
  const r = await storeHudSnapshot({ SIGNAL_CACHE: store }, buildHudSnapshot(bundle(), { chart: "M15", now: hudNow }), hudNow);
  assert.equal(r.status, 202, JSON.stringify(r.body));
  stored = await loadHudSnapshot({ SIGNAL_CACHE: store }, { timeframe: "15" });
  return structuredClone(stored);
}
const withFootprint = (snap, status, ids = ["fabio_amt", "aegis_footprint"]) => {
  for (const id of ids) snap.huds[id].fields.footprint_status = status;
  return snap;
};

// --- a bullish distribution box (the amd-view tests' series) -------------------------------------------------------
const M15_MS = 15 * 60_000;
const bar = (idx, o, h, l, c) => {
  const openMs = Date.parse("2026-11-16T00:00:00Z") + idx * M15_MS;
  return { open_time: new Date(openMs).toISOString(), close_time: new Date(openMs + M15_MS).toISOString(), open: o, high: h, low: l, close: c, volume: 100 };
};
function buildDistributionSeries(base = 2650) {
  const acc = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return bar(i, base - 0.5, base + 2.3, base - 1.2, base + 0.5);
    if (i === 37) return bar(i, base + 0.5, base + 1.2, base - 2.3, base - 0.5);
    const up = i % 2 === 0;
    return up ? bar(i, base - 0.5, base + 2.0, base - 1.5, base + 0.5) : bar(i, base + 0.5, base + 1.5, base - 2.0, base - 0.5);
  });
  return [...acc, bar(40, 2649.0, 2649.2, 2645.5, 2648.8), bar(41, 2649.0, 2653.0, 2649.0, 2652.8), bar(42, 2652.8, 2654.0, 2650.5, 2653.6)];
}

test("AMD3: the stored 15m HUD has GMI's footprint verdict under fabio_amt and aegis_footprint, never under kinetic_engine", async () => {
  const snap = await storedM15Hud();
  assert.equal(snap.timeframe, "15");
  assert.ok(snap.huds.kinetic_engine, "the producer computed GMI on this bundle");
  assert.equal("fp_status" in snap.huds.kinetic_engine.fields, false, "the path the old read used does not exist");
  assert.deepEqual(Object.keys(snap.huds.kinetic_engine.fields).sort(), ["alpha", "entropy", "is_chaos", "omega", "theta"]);
  const fp = snap.huds.fabio_amt.fields.footprint_status;
  assert.equal(typeof fp, "string");
  assert.equal(snap.huds.aegis_footprint.fields.footprint_status, fp, "the same gmi-core fp_status in both HUDs");
  assert.equal(footprintStatusOf(snap), fp);
  // the producer's own verdict on this bundle reads through the same rule
  assert.equal(amdInputsOf({ m15Snapshot: snap, now: hudNow }).corroboration.gmi_absorption, AMD_FOOTPRINT_SIDE[fp] ?? 0);
});

test("AMD3: gmi_absorption is signed by the footprint's side, from fabio_amt, else aegis_footprint", async () => {
  const snap = await storedM15Hud();
  const side = (s) => amdInputsOf({ m15Snapshot: s, now: hudNow }).corroboration.gmi_absorption;
  const expected = {
    "BULL SQUEEZE": 1, "BUY WALL LIMIT": 1, "BULL ABSORPTION": 1,
    "BEAR SQUEEZE": -1, "SELL WALL LIMIT": -1, "BEAR ABSORPTION": -1,
    "BULLISH CVD DIV": 0, "BEARISH CVD DIV": 0, "NO LTF DATA": 0, "NEUTRAL": 0
  };
  for (const [status, want] of Object.entries(expected)) assert.equal(side(withFootprint(structuredClone(snap), status)), want, status);
  // fabio_amt empty (GMI absent there): aegis_footprint's copy is read
  const fallback = withFootprint(withFootprint(structuredClone(snap), null, ["fabio_amt"]), "BEAR SQUEEZE", ["aegis_footprint"]);
  assert.equal(side(fallback), -1);
  // the old path alone corroborates nothing
  const old = withFootprint(structuredClone(snap), null);
  old.huds.kinetic_engine.fields.fp_status = "BULL ABSORPTION";
  assert.equal(side(old), 0);
  assert.equal(side(null), 0);
});

test("AMD3: lens B's sweep is signed by its side (sell-side +1, buy-side -1), as liquidity-lens sweepFor reads sweep_with", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const state = (s) => ({ at_ms: now - 60_000, facts: { sweep: { side: s, age_min: 5, vol_pctl: 90, reclaimed: true } } });
  const sweep = (s) => amdInputsOf({ liquidityState: state(s), now }).corroboration.lens_b_sweep;
  assert.equal(sweep("sell_side"), 1);
  assert.equal(sweep("buy_side"), -1);
  assert.equal(sweep("sell"), 0, "an unknown side is no corroboration");
});

test("AMD3: the analyzer counts corroboration only in the box's direction; opposite-side or direction-less evidence adds nothing", () => {
  const bars = buildDistributionSeries();
  const pillar = (corroboration) => analyzeAmd(bars, { atr15: 4.0, atr1h: 8.0, htfBias: "NEUTRAL", corroboration }).pillars.htf_corroboration;
  const box = analyzeAmd(bars, { atr15: 4.0, atr1h: 8.0 });
  assert.equal(box.state, "DISTRIBUTION");
  assert.equal(box.direction, 1, "a bullish box (its sweep was below)");
  const none = pillar({});
  assert.equal(none, 0);
  assert.ok(pillar({ gmi_absorption: 1 }) > none, "bullish footprint for a bullish box");
  assert.ok(pillar({ lens_b_sweep: 1 }) > none, "sell-side sweep for a bullish box");
  assert.equal(pillar({ gmi_absorption: -1 }), none, "bearish absorption does not corroborate a bullish box");
  assert.equal(pillar({ lens_b_sweep: -1 }), none, "a buy-side sweep does not corroborate a bullish box");
  assert.equal(pillar({ gmi_absorption: true, lens_b_sweep: true }), none, "a direction-less true counts for neither side");
  assert.equal(pillar({ prophet_trap: 1 }), none, "prophet_trap is not an input");
  assert.equal(pillar(null), none);
  assert.equal(pillar({ gmi_absorption: 1, lens_b_sweep: -1 }), pillar({ gmi_absorption: 1 }), "one aligned input is enough");
});

test("AMD3: assess() and /api/amd read the same corroboration from a real stored 15m HUD, in the box's direction only", async () => {
  const de = await import("../src/decision-engine.mjs");
  const candles = buildDistributionSeries();
  const at = Date.parse(candles.at(-1).close_time) + 1_000;
  const zones = [{ low: 2640, high: 2642, price: 2641, candidate: true, label: "S1" }, { low: 2670, high: 2674, price: 2672, candidate: true, label: "R1" }];
  const env = { AMD_MODE: "record" };
  const hud = await storedM15Hud();
  const engine = (m15Snapshot) => de.assess({
    inputs: { calendar: { events: [] }, amdBars: candles, m15Bars: candles, m15Snapshot },
    strategy: { decision: "WAIT", state: "SETUP_READY", direction: "NONE", confidence: 0.6, alignment: 0.5, price: 2653.6, atr_h1: 8, key_levels: { zones }, plan: { at_level: true } },
    global: { timeframes: [] }, correlations: null, regime: "normal-trending",
    liquidity: { state: null, knobs: { enabled: false } }
  }, { now: at, env });
  const view = async (m15Snapshot) => {
    const store = kv();
    await store.put("market-data:v2:series:OANDA:XAUUSD|15m", JSON.stringify({ candles }));
    await store.put("hud:15:latest", JSON.stringify(m15Snapshot));
    return readAmdView({ AMD_MODE: "record", DB: d1(), SIGNAL_CACHE: store }, { now: at, strategy: { price: 2653.6, atr_h1: 8, direction: "NONE" } });
  };
  const bull = withFootprint(structuredClone(hud), "BULL ABSORPTION");
  const bear = withFootprint(structuredClone(hud), "BEAR ABSORPTION");
  const eBull = engine(bull), eBear = engine(bear), vBull = await view(bull), vBear = await view(bear);
  assert.equal(eBull.amd.state, "DISTRIBUTION");
  assert.ok(eBull.amd.pillars.htf_corroboration > 0, "a bullish footprint corroborates the bullish box");
  assert.equal(eBear.amd.pillars.htf_corroboration, 0, "a bearish one does not");
  assert.equal(vBull.inputs.corroboration.gmi_absorption, 1);
  assert.equal(vBear.inputs.corroboration.gmi_absorption, -1);
  assert.equal(vBull.analysis.pillars.htf_corroboration, eBull.amd.pillars.htf_corroboration, "one rule for the engine and the view");
  assert.equal(vBear.analysis.pillars.htf_corroboration, eBear.amd.pillars.htf_corroboration);
  // record only: the corroboration moves the AMD summary, never a guard, plan, entry, stop or target
  const strip = (a) => JSON.parse(JSON.stringify(a.guards, (k, v) => (k === "amd_distribution" || k === "amd_distribution_15r" ? undefined : v)));
  assert.deepEqual(strip(eBull), strip(eBear));
});
