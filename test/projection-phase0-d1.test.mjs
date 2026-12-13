import test from "node:test";
import assert from "node:assert/strict";
import { generateSyntheticBars } from "../scripts/price-projection-study.mjs";
import {
  SWEEP_SCALES, SELECTORS, aggregateBars, chooseScale, crossCheck, evaluateSweep, gatesOf, parseD1Rows, runCli, runD1Phase0
} from "../scripts/studies/projection-phase0-d1.mjs";

// Synthetic 1m bars only (no real prices): one shared series, so the heavier runs happen once.
const MIN_BARS = generateSyntheticBars({ count: 60 * 24 * 5, intervalS: 60, sigma: 0.0004, seed: 11 });
const ROWS = MIN_BARS.map((b) => ({ minute_ms: Date.parse(b.open_time), o: b.open, h: b.high, l: b.low, c: b.close }));
const END = MIN_BARS.at(-1).close_time;
const SUMMARY = runD1Phase0(ROWS, { endIso: END, inputSha: "x" });

test("D1-1: parseD1Rows reads wrangler's [{results}], {results} and plain arrays, and drops invalid rows", () => {
  const good = { minute_ms: 60000, o: 1, h: 2, l: 0.5, c: 1.5 };
  const bad = [{ minute_ms: 120000, o: 1, h: 0.5, l: 2, c: 1 }, { minute_ms: "x", o: 1, h: 1, l: 1, c: 1 }, { minute_ms: 180000, o: 1, h: 1, l: 1, c: 0 }];
  assert.equal(parseD1Rows([{ results: [good, ...bad] }]).length, 1);
  assert.equal(parseD1Rows({ results: [good] }).length, 1);
  assert.equal(parseD1Rows([good, ...bad]).length, 1);
  assert.deepEqual(parseD1Rows(null), []);
});

test("D1-2: aggregateBars keeps complete UTC buckets closed by the end, counts duplicates and conflicts, and builds OHLC", () => {
  const base = Date.UTC(2026, 10, 17, 0, 0, 0);
  const rows = [];
  for (let m = 0; m < 30; m++) rows.push({ minute_ms: base + m * 60000, o: 100 + m, h: 101 + m, l: 99 + m, c: 100.5 + m });
  rows.splice(20, 1); // the second 15m bucket loses a minute: partial, dropped
  rows.push({ ...rows[0] }); // an identical duplicate
  rows.push({ ...rows[1], c: 999 }); // a conflicting duplicate (first row kept)
  rows.push({ minute_ms: base + 45 * 60000, o: 1, h: 1, l: 1, c: 1 }); // at/after the end: dropped
  const { bars, provenance } = aggregateBars(rows, { intervalS: 900, endMs: base + 45 * 60000 });
  assert.equal(bars.length, 1);
  assert.deepEqual(bars[0], { open_time: new Date(base).toISOString(), close_time: new Date(base + 900000).toISOString(), open: 100, high: 115, low: 99, close: 114.5 });
  assert.equal(provenance.duplicate_minutes, 2);
  assert.equal(provenance.conflicting_duplicates, 1);
  assert.equal(provenance.minutes_after_end, 1);
  assert.equal(provenance.buckets_partial_dropped, 1);
});

test("D1-3: the sweep grid is 0.50..1.00 by 0.05, and scale 1.0 is the module and the harness exactly", () => {
  assert.deepEqual(SWEEP_SCALES, [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1]);
  const r = SUMMARY.timeframes["15m"];
  assert.equal(r.available, true);
  assert.deepEqual(r.consistency, { fan_mismatch: 0, touch_mismatch: 0 });
  for (const k of ["coverage_80", "coverage_50", "crps_skill_score", "waypoint_ece", "waypoint_touch_samples"]) assert.equal(r.as_built[k], r.harness_as_built[k], k);
  assert.equal(r.as_built.folds_in_band, r.harness_as_built.folds_in_band);
  assert.equal(r.sweep.length, SWEEP_SCALES.length);
  // A narrower fan covers less: coverage 80 never rises as sigma shrinks.
  for (let i = 1; i < r.sweep.length; i++) assert.ok(r.sweep[i].coverage_80 >= r.sweep[i - 1].coverage_80);
});

test("D1-4: nested OOS chooses each fold's scale on its train origins only, under both declared selectors", () => {
  const r = SUMMARY.timeframes["15m"];
  assert.deepEqual(Object.keys(r.nested_oos), ["primary", "secondary"]);
  assert.equal(r.nested_oos.primary.selector, SELECTORS.primary);
  assert.equal(r.nested_oos.primary.oos.origins, r.nested_oos.primary.folds.reduce((a, f) => a + f.test_origins, 0));
  for (const f of r.nested_oos.primary.folds) assert.ok(SWEEP_SCALES.includes(f.chosen_scale));
  assert.equal(r.verdict, r.nested_oos.primary.gates.all_pass ? "gates_pass_oos" : "hold");
  // The selectors on hand-made rows: CRPS picks the lowest mean CRPS; coverage picks coverage 80 nearest 0.80.
  const row = (crps, in80) => ({ t: 0, n: 10, crps_rw: 1, per: [{ crps: crps[0], in80: in80[0], in50: 5, touches: [] }, { crps: crps[1], in80: in80[1], in50: 5, touches: [] }] });
  const train = [row([0.9, 1.0], [7, 9]), row([0.9, 1.0], [7, 9])];
  assert.equal(chooseScale(train, SELECTORS.primary, [0.5, 1]), 0);
  assert.equal(chooseScale(train, SELECTORS.secondary, [0.5, 1]), 0); // 0.70 and 0.90 tie on distance; lower CRPS wins
  const train2 = [row([0.9, 1.0], [6, 8]), row([0.9, 1.0], [6, 8])];
  assert.equal(chooseScale(train2, SELECTORS.secondary, [0.5, 1]), 1);
});

test("D1-5: the summary is price-free: no input price appears among its numbers", () => {
  const prices = new Set(ROWS.flatMap((r) => [r.o, r.h, r.l, r.c]));
  const walk = (v, at) => {
    if (typeof v === "number") assert.ok(!prices.has(v), `price-like number at ${at}`);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  walk(SUMMARY, "$");
  assert.ok(!/"(open|high|low|close|price)"\s*:/.test(JSON.stringify(SUMMARY)));
});

test("D1-6: 4H and 1D without enough bars are reported insufficient, not run; the CLI refuses without --end", () => {
  for (const tf of ["4H", "1D"]) {
    const r = SUMMARY.timeframes[tf];
    assert.equal(r.available, false);
    assert.equal(r.reason, "insufficient");
    assert.ok(r.bars < r.bars_needed);
    assert.equal(r.harness_as_built, null);
  }
  assert.equal(evaluateSweep([], { timeframe: "1H" }).reason, "insufficient");
  const logs = [];
  assert.equal(runCli(["--d1-json", "x.json"], { log: (m) => logs.push(m) }).status, 1);
  assert.match(logs[0], /refused/);
  assert.throws(() => runD1Phase0(ROWS, { endIso: "not a date" }), /--end/);
});

test("D1-7: the cross-check compares log returns only; a source against itself correlates 1", () => {
  const c = crossCheck(ROWS, ROWS, { endMs: Date.parse(END) });
  assert.equal(c.log_return_correlation_15m, 1);
  assert.equal(c.buckets_15m.primary, c.buckets_15m.cross);
  assert.equal(gatesOf(null, 0).all_pass, false);
});
