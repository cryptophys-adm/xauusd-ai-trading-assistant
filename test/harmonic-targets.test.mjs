// PR-H1 (owner 2026-12-03): T1/T2 of a confirmed harmonic reversal (src/harmonic-targets.mjs), the provisional
// geometry flag and the target progress on GET /api/harmonics, and the proof that the detector's own output (state,
// geometry_score, order: what src/harmonic-prz-levels.mjs and the harmonic v2 study read) is unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HARMONIC_PROGRESS, HARMONIC_TARGET_RATIOS, harmonicTargets } from "../src/harmonic-targets.mjs";
import { detectHarmonicPatterns } from "../src/harmonic-patterns.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** A bar from its low and high only (the targets read the range). */
const bar = (l, h) => ({ open: (l + h) / 2, high: h, low: l, close: (l + h) / 2 });
const flat = (n, l, h) => Array.from({ length: n }, () => bar(l, h));

/** A synthetic detected pattern: X, A, B, C, D prices, the reversal bar and (optional) the invalidating bar. */
const pat = (pattern, direction, { X, A, B, C, D }, conf, extra = {}) => ({
  pattern, direction, scale_k: 2, confirmation_index: conf, invalidated_index: null,
  points: { x_idx: 0, a_idx: 1, b_idx: 2, c_idx: 3, d_idx: conf, X, A, B, C, D }, ...extra
});

test("HT1 the ratios and words: T1 0.382, T2 0.618; progress none | t1_reached | t2_reached", () => {
  assert.deepEqual(HARMONIC_TARGET_RATIOS, { t1: 0.382, t2: 0.618 });
  assert.deepEqual(HARMONIC_PROGRESS, ["none", "t1_reached", "t2_reached"]);
  // the caveat is in the module: the conventional targets, untested here
  assert.match(read("src/harmonic-targets.mjs"), /conventional harmonic ones/);
  assert.match(read("src/harmonic-targets.mjs"), /UNTESTED here/);
});

test("HT2 A-D family (Gartley, Bat, Butterfly, Crab, Deep Crab): both directions, measured from D toward A", () => {
  // bullish Gartley: A 4100, D 4021 -> leg 79: T1 = 4021 + 0.382*79 = 4051.178, T2 = 4021 + 0.618*79 = 4069.822
  const bull = pat("gartley", 1, { X: 4000, A: 4100, B: 4038.2, C: 4080, D: 4021 }, 10);
  const none = harmonicTargets(bull, flat(16, 4022, 4040));
  assert.deepEqual(none, { leg: "AD", t1: 4051.178, t2: 4069.822, t1_reached_index: null, t2_reached_index: null, progress: "none" });
  const t1 = harmonicTargets(bull, [...flat(12, 4022, 4040), bar(4040, 4052), ...flat(3, 4045, 4050)]);
  assert.deepEqual([t1.t1_reached_index, t1.t2_reached_index, t1.progress], [12, null, "t1_reached"]);
  const t2 = harmonicTargets(bull, [...flat(12, 4022, 4040), bar(4040, 4052), bar(4050, 4070), bar(4060, 4065)]);
  assert.deepEqual([t2.t1_reached_index, t2.t2_reached_index, t2.progress], [12, 13, "t2_reached"]);
  // one bar through both: T1 and T2 on the same bar
  const both = harmonicTargets(bull, [...flat(12, 4022, 4040), bar(4040, 4075)]);
  assert.deepEqual([both.t1_reached_index, both.t2_reached_index], [12, 12]);
  // bearish Butterfly (mirror): A 4000, D 4120 -> T1 = 4120 - 0.382*120 = 4074.16, T2 = 4120 - 0.618*120 = 4045.84
  const bear = pat("butterfly", -1, { X: 4100, A: 4000, B: 4078.6, C: 4025, D: 4120 }, 10);
  const b2 = harmonicTargets(bear, [...flat(12, 4100, 4118), bar(4070, 4100), bar(4045, 4075)]);
  assert.deepEqual([b2.leg, b2.t1, b2.t2, b2.t1_reached_index, b2.t2_reached_index, b2.progress], ["AD", 4074.16, 4045.84, 12, 13, "t2_reached"]);
  // the reversal bar itself never counts: only the bars after it
  const sameBar = [...flat(10, 4022, 4040), bar(4021, 4060), ...flat(3, 4022, 4040)];
  assert.equal(harmonicTargets(bull, sameBar).t1_reached_index, null);
});

test("HT3 C-beyond-A family (Cypher, Shark): measured on the C-D leg, both directions", () => {
  // bullish Cypher: C 4127.2, D 4028 -> leg 99.2: T1 = 4028 + 37.8944 = 4065.8944, T2 = 4028 + 61.3056 = 4089.3056
  const cy = pat("cypher", 1, { X: 4000, A: 4100, B: 4050, C: 4127.2, D: 4028 }, 10);
  const r = harmonicTargets(cy, [...flat(12, 4030, 4050), bar(4050, 4066), bar(4066, 4090)]);
  assert.deepEqual([r.leg, r.t1, r.t2, r.t1_reached_index, r.t2_reached_index], ["CD", 4065.8944, 4089.3056, 12, 13]);
  // the A-D reading would be a different level: the C-D leg is the one used
  assert.notEqual(r.t1, 4028 + 0.382 * (4100 - 4028));
  // bearish Shark: C 3872.8, D 3985 -> T1 = 3985 - 0.382*112.2 = 3942.1396
  const sh = pat("shark", -1, { X: 4100, A: 4000, B: 4050, C: 3872.8, D: 3985 }, 10);
  const s = harmonicTargets(sh, [...flat(12, 3960, 3984), bar(3940, 3960)]);
  assert.deepEqual([s.leg, s.t1, s.t1_reached_index, s.progress], ["CD", 3942.1396, 12, "t1_reached"]);
});

test("HT4 a touch counts only before the invalidating bar, and only within the detector's k x 20 window", () => {
  const bull = pat("gartley", 1, { X: 4000, A: 4100, B: 4038.2, C: 4080, D: 4021 }, 10);
  const bars = [...flat(12, 4022, 4040), bar(4040, 4055), ...flat(5, 4000, 4040), bar(4040, 4075)];
  // T1 at 12 before an invalidation at 15: kept; T2 at 18, after it: not counted
  const inv = harmonicTargets({ ...bull, state: "INVALIDATED", invalidated_index: 15 }, bars);
  assert.deepEqual([inv.t1_reached_index, inv.t2_reached_index, inv.progress], [12, null, "t1_reached"]);
  // an invalidation before any touch: nothing reached, though price later reached both
  const early = harmonicTargets({ ...bull, state: "INVALIDATED", invalidated_index: 12 }, bars);
  assert.deepEqual([early.t1_reached_index, early.t2_reached_index, early.progress], [null, null, "none"]);
  // the invalidating bar itself is never a touch
  assert.equal(harmonicTargets({ ...bull, invalidated_index: 12 }, bars).t1_reached_index, null);
  // k = 2: 40 bars after the reversal (index 50) is the last bar looked at
  const late = [...flat(51, 4022, 4040), bar(4040, 4060)];
  assert.equal(harmonicTargets(bull, late).t1_reached_index, null, "a touch at 51 is past the window");
  const inWindow = [...flat(50, 4022, 4040), bar(4040, 4060)];
  assert.equal(harmonicTargets(bull, inWindow).t1_reached_index, 50);
});

test("HT5 no targets without D and a confirmed reversal, or for an unknown profile", () => {
  const base = pat("gartley", 1, { X: 4000, A: 4100, B: 4038.2, C: 4080, D: 4021 }, 10);
  const empty = { leg: null, t1: null, t2: null, t1_reached_index: null, t2_reached_index: null, progress: "none" };
  assert.deepEqual(harmonicTargets({ ...base, confirmation_index: null }, flat(20, 4022, 4080)), { ...empty, leg: null });
  assert.deepEqual(harmonicTargets({ ...base, points: { ...base.points, D: null } }, flat(20, 4022, 4080)), empty);
  assert.deepEqual(harmonicTargets({ ...base, pattern: "unknown" }, flat(20, 4022, 4080)), empty);
  assert.deepEqual(harmonicTargets({ ...base, direction: 0 }, flat(20, 4022, 4080)), empty);
  assert.deepEqual(harmonicTargets(null), empty);
  // a pattern is never mutated
  const frozen = Object.freeze({ ...base, points: Object.freeze({ ...base.points }) });
  assert.doesNotThrow(() => harmonicTargets(frozen, flat(20, 4022, 4080)));
});

test("HT6 the detector is untouched: same patterns, states, scores and order; it never imports the targets", async () => {
  const det = read("src/harmonic-patterns.mjs");
  assert.doesNotMatch(det, /harmonic-targets|harmonicTargets|progress|geometry_provisional/);
  assert.doesNotMatch(read("src/harmonic-prz-levels.mjs"), /harmonic-targets|harmonicTargets|geometry_provisional/);
  // the view adds fields beside the detector's own, never in place of them
  const { readHarmonicsView, byHarmonicStage } = await import("../src/harmonics-view.mjs");
  const { seedSeries, NOW } = await import("./support/nexus-harmonics-seed.mjs");
  const series = seedSeries();
  const kv = { async get(k) { const m = /\|(.+)$/.exec(k); return series[m[1]] ? JSON.stringify(series[m[1]]) : null; } };
  const view = await readHarmonicsView({ HARMONIC_PATTERNS_MODE: "record", SIGNAL_CACHE: kv }, { now: NOW });
  const added = ["targets", "progress", "geometry_provisional"];
  for (const [tf, interval] of [["15", "15m"], ["60", "1h"], ["240", "4h"]]) {
    const bars = series[interval].candles.filter((x) => Date.parse(x.close_time) <= NOW).slice(-160);
    // PR-H3: the view lists the detector's patterns in stage order (byHarmonicStage), never re-scored or re-stated
    const raw = byHarmonicStage(detectHarmonicPatterns(bars, { timeframe: view.charts[tf].label }).patterns);
    const shown = view.charts[tf].patterns;
    assert.deepEqual(shown.map((p) => [p.pattern, p.direction, p.state, p.geometry_score, p.scale_k]), raw.map((p) => [p.pattern, p.direction, p.state, p.geometry_score, p.scale_k]), `${tf}: same order and fields`);
    for (const [i, p] of shown.entries()) {
      for (const key of Object.keys(raw[i])) if (key !== "invalidation") assert.deepEqual(p[key], raw[i][key], `${tf} ${p.pattern}.${key}`);
      for (const key of added) assert.ok(key in p, `${tf} ${p.pattern} has ${key}`);
      assert.equal(p.geometry_provisional, raw[i].points.D == null);
    }
  }
  // the seed covers every progress word: 1m Gartley ran to T2, 4H Butterfly touched T1, 15m Gartley none yet
  assert.equal(view.charts["1"].patterns.find((p) => p.pattern === "gartley").progress, "t2_reached");
  assert.equal(view.charts["240"].patterns.find((p) => p.pattern === "butterfly").progress, "t1_reached");
  assert.equal(view.charts["15"].patterns.find((p) => p.pattern === "gartley" && p.state === "REVERSAL_CONFIRMED").progress, "none");
  const g1 = view.charts["1"].patterns.find((p) => p.pattern === "gartley");
  assert.ok(g1.targets.t1_reached.idx > g1.confirmation_index && g1.targets.t2_reached.idx >= g1.targets.t1_reached.idx);
  assert.equal(g1.targets.t2_reached.time, view.charts["1"].ohlcv[g1.targets.t2_reached.idx].time);
  // a projected pattern: provisional geometry, no targets
  const proj = view.charts["15"].patterns.find((p) => p.state === "PRZ_PROJECTED");
  assert.deepEqual([proj.geometry_provisional, proj.progress, proj.targets.t1, proj.targets.t2], [true, "none", null, null]);
  // the price-free reading carries none of it
  assert.doesNotMatch(JSON.stringify(view.charts["1"].reading), /"targets"|"t1"|"t2"/);
});

test("HT7 PR-H3 targets from D: a D_IN_PRZ pattern has T1/T2 with { from: \"d\" }, scanned from the bar after D; the default (the navigator's) is unchanged", () => {
  // bullish Gartley, D at bar 10, no reversal yet (D_IN_PRZ); the PRZ was first touched at bar 10
  const dInPrz = { ...pat("gartley", 1, { X: 4000, A: 4100, B: 4038.2, C: 4080, D: 4021 }, 10), state: "D_IN_PRZ", confirmation_index: null, prz: { prz_low: 4015, prz_high: 4025 } };
  const bars = [...flat(10, 4030, 4040), bar(4021, 4030), bar(4040, 4052), bar(4050, 4070)];
  const fromD = harmonicTargets(dInPrz, bars, { from: "d" });
  assert.deepEqual([fromD.leg, fromD.t1, fromD.t2, fromD.t1_reached_index, fromD.t2_reached_index, fromD.progress], ["AD", 4051.178, 4069.822, 11, 12, "t2_reached"]);
  // the navigator's reading (the default): no targets before a confirmed reversal, as before
  assert.deepEqual(harmonicTargets(dInPrz, bars), { leg: null, t1: null, t2: null, t1_reached_index: null, t2_reached_index: null, progress: "none" });
  assert.match(read("src/harmonic-nav.mjs"), /const t = harmonicTargets\(p, bars\);/);
  // D's own bar never counts: a touch on bar 10 itself is not a touch
  assert.equal(harmonicTargets(dInPrz, [...flat(10, 4030, 4040), bar(4021, 4060)], { from: "d" }).t1_reached_index, null);
  // a confirmed reversal, from D: a touch between D and the reversal counts now (the default still scans after the reversal)
  const conf = { ...dInPrz, state: "REVERSAL_CONFIRMED", confirmation_index: 12 };
  const early = [...flat(10, 4030, 4040), bar(4021, 4030), bar(4040, 4052), bar(4030, 4045), bar(4040, 4045)];
  assert.equal(harmonicTargets(conf, early, { from: "d" }).t1_reached_index, 11);
  assert.equal(harmonicTargets(conf, early).t1_reached_index, null);
  // the window: k = 2, 40 bars after the first PRZ touch (bar 10) for a D_IN_PRZ pattern, so bar 50 is the last looked at
  const late = (n) => [...flat(10, 4030, 4040), bar(4021, 4030), ...flat(n - 11, 4025, 4040), bar(4040, 4060)];
  assert.equal(harmonicTargets(dInPrz, late(50), { from: "d" }).t1_reached_index, 50);
  assert.equal(harmonicTargets(dInPrz, late(51), { from: "d" }).t1_reached_index, null);
  // and never at or after the invalidating bar; no D, no targets
  assert.equal(harmonicTargets({ ...dInPrz, state: "INVALIDATED", invalidated_index: 11 }, bars, { from: "d" }).t1_reached_index, null);
  assert.equal(harmonicTargets({ ...dInPrz, points: { ...dInPrz.points, D: null, d_idx: null } }, bars, { from: "d" }).t1, null);
});
