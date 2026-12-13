// Record-only noise reading of Algo Labs paper trades (xauusd#903): src/algo-labs-noise.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";
import { ALGO_NOISE_RULES, ALGO_NOISE_VERSION, algoNoiseReading, efficiencyRatios, hudKineticOf, noiseOfBars } from "../src/algo-labs-noise.mjs";
import { algoLabsPaperStep, resetAlgoPaperSchemaForTests } from "../src/algo-labs-paper.mjs";
import { readAlgoLabsView } from "../src/algo-labs-view.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";

const barsOf = (closes) => closes.map((c, i) => ({ open: i ? closes[i - 1] : c, high: Math.max(c, i ? closes[i - 1] : c) + 0.1, low: Math.min(c, i ? closes[i - 1] : c) - 0.1, close: c }));
const line = (n, start = 100, step = 1) => Array.from({ length: n }, (_, i) => start + i * step);
const zigzag = (n, start = 100) => Array.from({ length: n }, (_, i) => start + (i % 2));
// A trending path with small pullbacks: efficiency well above zero, below one.
const trending = (n, start = 100) => Array.from({ length: n }, (_, i) => start + i * 0.5 + (i % 3 === 0 ? -0.4 : 0));

test("NZ-1: the efficiency ratio is 1 on a straight line and 0 when the path goes nowhere (market-regime.mjs's formula)", () => {
  assert.equal(efficiencyRatios(barsOf(line(30))).at(-1), 1);
  assert.equal(efficiencyRatios(barsOf(zigzag(30))).at(-1), 0);
  assert.equal(efficiencyRatios(barsOf(line(20))).at(-1), null, "20 bars give no 20-bar ratio yet");
  assert.equal(ALGO_NOISE_RULES.er_period, 20);
});

test("NZ-2: the class comes from the timeframe's own history (q30/q70), not a fixed cut", () => {
  // A noisy history, then 20 straight bars: the least noisy bar of its history.
  const calm = noiseOfBars(barsOf([...zigzag(240), ...line(20, 101)]));
  assert.equal(calm.available, true);
  assert.equal(calm.er, 1);
  assert.equal(calm.noise, 0);
  assert.equal(calm.noise_pct, 0);
  assert.equal(calm.class, "stable");
  assert.equal(calm.history, ALGO_NOISE_RULES.history_bars);
  // A trending history, then 20 bars going nowhere: the noisiest bar of its history.
  const t = trending(240);
  const rough = noiseOfBars(barsOf([...t, ...zigzag(20, t.at(-1))]));
  assert.ok(rough.noise > 0.9);
  assert.ok(rough.noise_pct > ALGO_NOISE_RULES.q_high);
  assert.equal(rough.class, "turbulent");
  // On a real-looking series the class follows the reading's own percentile.
  const synth = generateSynthetic5mBars(420, 77);
  for (let n = 120; n <= 420; n += 30) {
    const r = noiseOfBars(synth.slice(0, n));
    const expected = r.noise_pct <= 0.3 ? "stable" : r.noise_pct > 0.7 ? "turbulent" : "transition";
    assert.equal(r.class, expected, `bar ${n}`);
    assert.ok(r.regime === null || /^(low|normal|high)-(trending|ranging)$/.test(r.regime), r.regime);
  }
});

test("NZ-3: too little data, or garbage, reads as unavailable and never throws", () => {
  assert.deepEqual(noiseOfBars(barsOf(line(20))), { available: false, reason: "insufficient_bars" });
  assert.deepEqual(noiseOfBars(barsOf(line(40))), { available: false, reason: "insufficient_history" });
  assert.deepEqual(noiseOfBars(null), { available: false, reason: "insufficient_bars" });
  const r = algoNoiseReading({ closed5m: [null, {}, { close: "x" }], hud15: [1, 2, 3], hud60: "x" });
  assert.equal(r.schema, ALGO_NOISE_VERSION);
  assert.equal(r.applied, false);
  assert.equal(r.tf["5m"].available, false);
  assert.deepEqual(r.hud, { "15m": null, "1H": null });
  assert.equal(r.would_be_multiplier, null);
});

test("NZ-4: the HUD part reads the GMI kinetic engine's entropy and is_chaos, with the snapshot's age", () => {
  const now = Date.parse("2026-12-09T06:40:00Z");
  const snap = (openIso, fields) => ({ timeframe: "15", candle_time: openIso, huds: { kinetic_engine: { fields } } });
  // The 15m bar opened 06:10 closed 06:25: 15 minutes old, within two bars.
  assert.deepEqual(hudKineticOf(snap("2026-12-09T06:10:00Z", { entropy: 0.81234, is_chaos: true }), 900_000, { now }), { entropy: 0.812, is_chaos: true, age_min: 15, fresh: true });
  assert.equal(hudKineticOf(snap("2026-12-09T04:00:00Z", { entropy: 0.3 }), 900_000, { now }).fresh, false);
  assert.equal(hudKineticOf({ huds: {} }, 900_000, { now }), null);
  const r = algoNoiseReading({ hud15: snap("2026-12-09T06:10:00Z", { entropy: 0.5, is_chaos: false }), hud60: snap("2026-12-09T05:00:00Z", { entropy: 0.9, is_chaos: true }), now });
  assert.equal(r.hud["15m"].entropy, 0.5);
  assert.deepEqual(r.hud["1H"], { entropy: 0.9, is_chaos: true, age_min: 40, fresh: true });
});

test("NZ-5: a paper trade stores the reading in its meta and is otherwise the same trade (record only)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const now = Date.parse("2026-12-09T06:40:00Z");
  const gates = { kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null };
  const synth = generateSynthetic5mBars(300, 5);
  const noise = algoNoiseReading({ closed5m: synth, now });
  assert.equal(noise.would_be_multiplier, Math.round((1 - noise.tf["5m"].noise_pct) * 100) / 100);
  const open = async (withNoise) => {
    resetAlgoPaperSchemaForTests();
    const raw = new DatabaseSync(":memory:");
    const stmt = (sql, params = []) => ({
      bind: (...a) => stmt(sql, a),
      async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
      async first() { return raw.prepare(sql).get(...params) ?? null; },
      async all() { return { results: raw.prepare(sql).all(...params) }; },
    });
    const evalBundle = {
      atr5m: 4,
      closed5m: [{ close_ms: now, high: 12, low: 8, close: 10 }],
      evalRes: { action: "BUY", candidate_pattern: "support_confluence", risk_multiplier: 1, mtf: {}, ea_guard: { spread_to_sl_ratio: 0.04 }, plan: { order_type: "MARKET", entry: 10, stop: 8, tp1: 14, tp2: 18, risk_pct: 0.5 } },
      ...(withNoise ? { noise } : {}),
    };
    const step = await algoLabsPaperStep({ DB: { prepare: (sql) => stmt(sql) }, ALGO_LABS_MODE: "paper" }, { now, evalBundle, omegaGates: gates });
    assert.ok(step.opened);
    const { meta_json, ...row } = raw.prepare("SELECT * FROM algo_labs_paper_trades").get();
    return { row, meta: JSON.parse(meta_json) };
  };
  const a = await open(true);
  const b = await open(false);
  assert.deepEqual(a.meta.noise, noise);
  assert.equal(b.meta.noise, undefined);
  assert.deepEqual(a.row, b.row, "same entry, stop, targets, risk and status with or without the reading");
  const { noise: _n, ...restA } = a.meta;
  assert.deepEqual(restA, b.meta);
});

test("NZ-6: record only: the view is the only importer, the paper step only stores it, and it carries no price", async () => {
  const src = new URL("../src/", import.meta.url);
  const importers = readdirSync(src)
    .filter((f) => /\.(mjs|ts)$/.test(f))
    .filter((f) => /(from|import\()\s*["'][^"']*algo-labs-noise(\.mjs)?["']/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(importers, ["algo-labs-view.mjs"]);
  const paper = readFileSync(new URL("algo-labs-paper.mjs", src), "utf8");
  assert.equal(paper.match(/bundle\.noise/g)?.length, 2, "only the line that copies it into meta_json reads it");
  assert.match(paper, /\.\.\.\(bundle\.noise \? \{ noise: bundle\.noise \} : \{\}\)/);
  const engine = readFileSync(new URL("algo-labs-engine.mjs", src), "utf8");
  assert.doesNotMatch(engine, /would_be_multiplier|algo-labs-noise/);

  const bars5m = generateSynthetic5mBars(400, 902);
  const now = Date.parse(bars5m.at(-1).close_time) + 1000;
  const kv = { async get(key) { return JSON.stringify(key.endsWith("|5m") ? bars5m : bars5m.filter((_, i) => i % 3 === 0)); } };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv, ALGO_LABS_MODE: "paper" }, { now });
  assert.equal(view.noise.schema, ALGO_NOISE_VERSION);
  assert.equal(view.noise.applied, false);
  assert.equal(view.noise.tf["5m"].available, true);
  assert.deepEqual(priceKeysIn(view.noise), []);
});
