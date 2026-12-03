// PH1 (owner 2026-12-03, for CTA's harmonic signals on every chart): PublicProjection.harmonics() and the 5-minute
// writer (src/public-harmonics.mjs): the public fields, the stable id, the end of a dead pattern, mode gating, the
// one-KV-key read, the per-chart reuse, and the proof that the detector and the Harmonics view read the same patterns.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HARMONICS_KEY, HARMONICS_PUBLIC_VERSION, HARMONIC_END_REASONS, PUBLIC_HARMONIC_CHARTS, chartHarmonics, harmonicEnd,
  harmonicPublicId, harmonicsValueOf, readHarmonics, runHarmonicsStep
} from "../src/public-harmonics.mjs";
import { HARMONIC_STATES } from "../src/harmonic-patterns.mjs";
import { seedSeries, NOW } from "./support/nexus-harmonics-seed.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const STEP_MS = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1h": 3_600e3, "4h": 14_400e3, "1D": 86_400e3 };

/** A KV over the seed series plus a writable store; counts reads and writes. */
function seedKv(series = seedSeries()) {
  const store = new Map();
  const kv = {
    reads: [], writes: 0,
    async get(k) { kv.reads.push(k); if (store.has(k)) return store.get(k); const m = /\|(.+)$/.exec(k); return m && series[m[1]] ? JSON.stringify(series[m[1]]) : null; },
    async put(k, v) { kv.writes += 1; store.set(k, v); }
  };
  return { kv, store, series };
}

const PATTERN_KEYS = ["id", "chart", "pattern", "name", "direction", "state", "live", "scale_k", "points", "prz", "invalidation", "targets", "progress",
  "geometry_score", "geometry_provisional", "d_formed_ms", "reversal_confirmed_ms", "ended"].sort();

test("PH1 mode not on: an empty, well-formed value, no series read; the reader answers the same", async () => {
  for (const mode of ["off", "record", undefined]) {
    const { kv, store } = seedKv();
    const env = { SIGNAL_CACHE: kv, ...(mode ? { HARMONIC_PATTERNS_MODE: mode } : {}) };
    const r = await runHarmonicsStep(env, { now: NOW });
    assert.equal(r.status, "written");
    assert.ok(kv.reads.every((k) => k === HARMONICS_KEY), "no series read while not on");
    const v = JSON.parse(store.get(HARMONICS_KEY));
    assert.deepEqual([v.version, v.mode, v.at_close_ms, v.patterns], [HARMONICS_PUBLIC_VERSION, mode ?? "off", null, []]);
    assert.deepEqual(Object.keys(v.charts), PUBLIC_HARMONIC_CHARTS.map((c) => c.chart));
    assert.ok(Object.values(v.charts).every((c) => c.status === "off" && c.closed_ms === null));
    assert.deepEqual(await readHarmonics(env), v);
    // a second run writes nothing
    assert.equal((await runHarmonicsStep(env, { now: NOW })).status, "unchanged");
    assert.equal(kv.writes, 1);
  }
  // nothing stored (or another version): the empty "off" value
  assert.deepEqual(await readHarmonics({ SIGNAL_CACHE: { async get() { return null; } } }), harmonicsValueOf({}, "off"));
  assert.deepEqual((await readHarmonics({ SIGNAL_CACHE: { async get() { return JSON.stringify({ version: "x", mode: "on", charts: {}, patterns: [{}] }); } } })).patterns, []);
  // a stored "on" value read after the switch went to record: the stored value's own mode governs until the step rewrites it
  assert.deepEqual(harmonicsValueOf({ "1m": { status: "ok", closed_ms: 1, patterns: [{ id: "x" }] } }, "record").patterns, []);
});

test("PH2 on: six charts in the view's order, public fields only, from one KV key", async () => {
  const { kv, store } = seedKv();
  const env = { SIGNAL_CACHE: kv, HARMONIC_PATTERNS_MODE: "on" };
  const w = await runHarmonicsStep(env, { now: NOW });
  assert.equal(w.status, "written");
  assert.deepEqual(PUBLIC_HARMONIC_CHARTS.map((c) => [c.chart, c.interval, c.bars]), [["1m", "1m", 240], ["5m", "5m", 192], ["15m", "15m", 160], ["1H", "1h", 160], ["4H", "4h", 160], ["daily", "1D", 160]]);
  kv.reads.length = 0;
  const r = await readHarmonics(env);
  assert.deepEqual(kv.reads, [HARMONICS_KEY], "the reader reads one key and nothing else");
  assert.equal(r.mode, "on");
  assert.deepEqual(Object.keys(r.charts), ["1m", "5m", "15m", "1H", "4H", "daily"]);
  // the seed's 5m series is stale at NOW: unread, with no pattern, as the Harmonics page shows it
  assert.deepEqual([r.charts["5m"].status, r.charts["5m"].reason], ["unread", "stale"]);
  assert.ok(!r.patterns.some((p) => p.chart === "5m"));
  assert.equal(r.at_close_ms, Math.max(...Object.values(r.charts).map((c) => c.closed_ms).filter((t) => t !== null)));
  assert.ok(r.patterns.length > 0);
  for (const p of r.patterns) {
    assert.deepEqual(Object.keys(p).sort(), PATTERN_KEYS, `${p.chart} ${p.pattern}`);
    assert.ok(HARMONIC_STATES.includes(p.state));
    assert.ok(["bullish", "bearish"].includes(p.direction));
    assert.match(p.id, /^hp-[0-9a-f]{8}$/);
    for (const k of ["X", "A", "B", "C"]) assert.ok(Number.isFinite(p.points[k].price) && Number.isFinite(p.points[k].time_ms), `${p.id} ${k}`);
    assert.ok(p.prz.low <= p.prz.high);
    assert.ok(Number.isFinite(p.invalidation.level) && ["x", "outer_prz"].includes(p.invalidation.basis));
    assert.equal(p.geometry_provisional, p.points.D === null);
    assert.equal(p.d_formed_ms, p.points.D?.time_ms ?? null);
    assert.equal(p.live, !["INVALIDATED", "EXPIRED"].includes(p.state));
    if (["D_IN_PRZ", "PRZ_PROJECTED", "FORMING_XABC"].includes(p.state)) assert.equal(p.reversal_confirmed_ms, null);
    if (p.state === "REVERSAL_CONFIRMED") assert.ok(p.reversal_confirmed_ms >= p.d_formed_ms);
    assert.equal(p.targets.t1_reached, p.targets.t1_reached_ms !== null);
    assert.equal(p.progress, p.targets.t2_reached ? "t2_reached" : p.targets.t1_reached ? "t1_reached" : "none");
    // PR-H3: T1/T2 from D (null only until D forms), as the Harmonics page shows them
    assert.equal(p.targets.t1 === null, p.points.D === null, `${p.id} targets iff D`);
  }
  // PR-H3: each chart in stage order (REVERSAL_CONFIRMED, D_IN_PRZ, PRZ_PROJECTED, FORMING_XABC, dead), score within a stage
  const rank = (st) => Math.min(["REVERSAL_CONFIRMED", "D_IN_PRZ", "PRZ_PROJECTED", "FORMING_XABC", "INVALIDATED", "EXPIRED"].indexOf(st), 4);
  for (const c of Object.keys(r.charts)) {
    const ps = r.patterns.filter((p) => p.chart === c);
    for (let i = 1; i < ps.length; i += 1) {
      const a = ps[i - 1], b = ps[i];
      assert.ok(rank(a.state) < rank(b.state) || (rank(a.state) === rank(b.state) && a.geometry_score >= b.geometry_score), `${c}: ${a.state} ${a.geometry_score} before ${b.state} ${b.geometry_score}`);
    }
  }
  // never a decision, plan, guardrail, Nexus/Omega or navigator field, at any depth
  const raw = store.get(HARMONICS_KEY);
  assert.doesNotMatch(raw, /"(stance|trade|plan|plans|guardrails|cautions|supports|confidence|decision|harmonic_nav|nav|omega|account|lots?|entry|stop|tp1|tp2|witness\w*|ohlcv|ratios|_ratio_error|distance_to_prz_atr)"/);
});

test("PH3 the same pattern keeps its id across passes; the id is the chart, profile, direction and X-A-B-C bar times", () => {
  const series = seedSeries();
  let compared = 0, moved = 0;
  for (const c of PUBLIC_HARMONIC_CHARTS) {
    const now = c.interval === "5m" ? NOW - 2 * 3_600e3 : NOW;
    const a = chartHarmonics(c, series[c.interval], { now });
    const b = chartHarmonics(c, series[c.interval], { now: now - 3 * STEP_MS[c.interval] });
    if (a.status !== "ok" || b.status !== "ok") continue;
    const key = (p) => `${p.pattern}|${p.direction}|${p.points.X.time_ms}|${p.points.A.time_ms}|${p.points.B.time_ms}|${p.points.C.time_ms}`;
    const earlier = new Map(b.patterns.map((p) => [key(p), p]));
    for (const p of a.patterns) {
      const q = earlier.get(key(p));
      if (!q) continue;
      compared += 1;
      assert.equal(p.id, q.id, `${c.chart} ${p.pattern}`);
      if (p.state !== q.state) moved += 1;
    }
    // distinct patterns, distinct ids
    assert.equal(new Set(a.patterns.map((p) => p.id)).size, a.patterns.length);
  }
  assert.ok(compared >= 8, `compared ${compared}`);
  assert.ok(moved >= 2, "the id holds while the state moves (PRZ_PROJECTED -> REVERSAL_CONFIRMED)");
  // an index shift alone never changes it: the same pattern on a window one bar shorter at the start
  const bars = Array.from({ length: 6 }, (_, i) => ({ close_time: new Date(NOW - (6 - i) * 60e3).toISOString() }));
  const p = { pattern: "bat", direction: 1, points: { x_idx: 1, a_idx: 2, b_idx: 3, c_idx: 4 } };
  const shifted = { ...p, points: { x_idx: 0, a_idx: 1, b_idx: 2, c_idx: 3 } };
  assert.equal(harmonicPublicId("1m", p, bars), harmonicPublicId("1m", shifted, bars.slice(1)));
  assert.notEqual(harmonicPublicId("1m", p, bars), harmonicPublicId("5m", p, bars));
  assert.notEqual(harmonicPublicId("1m", p, bars), harmonicPublicId("1m", { ...p, direction: -1 }, bars));
  // D, the state and the scores are not part of it
  assert.equal(harmonicPublicId("1m", p, bars), harmonicPublicId("1m", { ...p, state: "INVALIDATED", geometry_score: 0.1, points: { ...p.points, d_idx: 5, D: 1 } }, bars));
});

test("PH4 a dead pattern carries when and why it ended; a live one carries null", () => {
  assert.deepEqual(HARMONIC_END_REASONS, ["invalidated", "expired"]);
  const series = seedSeries();
  const all = PUBLIC_HARMONIC_CHARTS.flatMap((c) => chartHarmonics(c, series[c.interval], { now: NOW }).patterns);
  const dead = all.filter((p) => !p.live);
  assert.ok(dead.some((p) => p.ended.reason === "invalidated") && dead.some((p) => p.ended.reason === "expired"), "the seed covers both");
  for (const p of all) {
    if (p.live) { assert.equal(p.ended, null); continue; }
    assert.equal(p.ended.reason, p.state === "INVALIDATED" ? "invalidated" : "expired");
    assert.ok(Number.isFinite(p.ended.at_ms) && p.ended.at_ms > p.points.C.time_ms, `${p.chart} ${p.pattern}`);
  }
  // the detector's own rules, on bar indices: INVALIDATED at its breaching bar; EXPIRED at k x 20 + 1 bars after the
  // reversal, else after the first PRZ touch, else after C
  const bars = Array.from({ length: 80 }, (_, i) => ({ close_time: new Date(i * 60e3 + 60e3).toISOString(), high: 10, low: 9 }));
  const at = (i) => (i + 1) * 60e3;
  assert.deepEqual(harmonicEnd({ state: "INVALIDATED", invalidated_index: 33 }, bars), { reason: "invalidated", at_ms: at(33) });
  assert.deepEqual(harmonicEnd({ state: "EXPIRED", scale_k: 2, confirmation_index: 20, points: { c_idx: 5 } }, bars), { reason: "expired", at_ms: at(61) });
  const touch = bars.map((b, i) => (i === 12 ? { ...b, low: 4, high: 6 } : b));
  assert.deepEqual(harmonicEnd({ state: "EXPIRED", scale_k: 2, confirmation_index: null, prz: { prz_low: 5, prz_high: 5.5 }, points: { c_idx: 5 } }, touch), { reason: "expired", at_ms: at(53) });
  assert.deepEqual(harmonicEnd({ state: "EXPIRED", scale_k: 2, confirmation_index: null, prz: { prz_low: 5, prz_high: 5.5 }, points: { c_idx: 5 } }, bars), { reason: "expired", at_ms: at(46) });
  assert.equal(harmonicEnd({ state: "REVERSAL_CONFIRMED" }, bars), null);
});

test("PH5 the writer detects only the charts whose close changed, and writes only on a change", async () => {
  const { kv } = seedKv();
  const env = { SIGNAL_CACHE: kv, HARMONIC_PATTERNS_MODE: "on" };
  const first = await runHarmonicsStep(env, { now: NOW });
  assert.deepEqual(first.detected, ["1m", "15m", "1H", "4H", "daily"]);
  const second = await runHarmonicsStep(env, { now: NOW });
  assert.deepEqual([second.status, second.detected], ["unchanged", []]);
  assert.equal(kv.writes, 1);
  // 7 KV reads per run: six series and the stored value
  kv.reads.length = 0;
  await runHarmonicsStep(env, { now: NOW });
  assert.equal(kv.reads.length, 7);
  // one 1m bar later: only 1m is detected again; the others keep their stored patterns
  const { kv: kv2, series } = seedKv();
  const env2 = { SIGNAL_CACHE: kv2, HARMONIC_PATTERNS_MODE: "on" };
  const m1 = series["1m"].candles;
  const last = m1.at(-1);
  m1.push({ ...last, open_time: last.close_time, close_time: new Date(Date.parse(last.close_time) + 60e3).toISOString() });
  await runHarmonicsStep(env2, { now: NOW });
  const before = await readHarmonics(env2);
  const later = await runHarmonicsStep(env2, { now: NOW + 60e3 });
  assert.deepEqual(later.detected, ["1m"]);
  const after = await readHarmonics(env2);
  for (const c of ["15m", "1H", "4H", "daily"]) assert.deepEqual(after.patterns.filter((p) => p.chart === c), before.patterns.filter((p) => p.chart === c));
  // the mode going on from record detects every chart once
  const { kv: kv3 } = seedKv();
  await runHarmonicsStep({ SIGNAL_CACHE: kv3, HARMONIC_PATTERNS_MODE: "record" }, { now: NOW });
  assert.deepEqual((await runHarmonicsStep({ SIGNAL_CACHE: kv3, HARMONIC_PATTERNS_MODE: "on" }, { now: NOW })).detected, ["1m", "15m", "1H", "4H", "daily"]);
  // no KV: disabled; a throwing KV: failed, never thrown
  assert.equal((await runHarmonicsStep({}, { now: NOW })).status, "disabled");
  assert.equal((await runHarmonicsStep({ HARMONIC_PATTERNS_MODE: "on", SIGNAL_CACHE: { async get() { return null; }, async put() { throw new Error("kv down"); } } }, { now: NOW })).status, "failed");
});

test("PH6 sinceCloseMs equal to the stored close answers unchanged, without the patterns", async () => {
  const { kv } = seedKv();
  const env = { SIGNAL_CACHE: kv, HARMONIC_PATTERNS_MODE: "on" };
  await runHarmonicsStep(env, { now: NOW });
  const full = await readHarmonics(env);
  assert.deepEqual(await readHarmonics(env, { sinceCloseMs: full.at_close_ms }), { version: HARMONICS_PUBLIC_VERSION, mode: "on", at_close_ms: full.at_close_ms, unchanged: true });
  assert.ok((await readHarmonics(env, { sinceCloseMs: full.at_close_ms - 60e3 })).patterns.length > 0);
  assert.ok((await readHarmonics(env, { sinceCloseMs: null })).patterns.length > 0);
});

test("PH7 the detector's reading, as the Harmonics view shows it: same patterns, states, scores, order and targets", async () => {
  const { readHarmonicsView } = await import("../src/harmonics-view.mjs");
  const series = seedSeries();
  const kv = { async get(k) { const m = /\|(.+)$/.exec(k); return m && series[m[1]] ? JSON.stringify(series[m[1]]) : null; } };
  const view = await readHarmonicsView({ HARMONIC_PATTERNS_MODE: "on", SIGNAL_CACHE: kv }, { now: NOW });
  const tfOf = { "1m": "1", "5m": "5", "15m": "15", "1H": "60", "4H": "240", daily: "D" };
  for (const c of PUBLIC_HARMONIC_CHARTS) {
    const pub = chartHarmonics(c, series[c.interval], { now: NOW });
    const v = view.charts[tfOf[c.chart]];
    assert.deepEqual(pub.patterns.map((p) => [p.pattern, p.state, p.geometry_score, p.scale_k, p.progress, p.targets.t1, p.targets.t2, p.invalidation.level, p.prz.low, p.prz.high]),
      v.patterns.map((p) => [p.pattern, p.state, p.geometry_score, p.scale_k, p.progress, p.targets.t1, p.targets.t2, p.invalidation.level, Math.round(p.prz.prz_low * 100) / 100, Math.round(p.prz.prz_high * 100) / 100]), c.chart);
  }
});

test("PH8 wiring: the RPC reads one key, the 5-minute step writes it; never the navigator, the decision or a guard path", () => {
  const src = read("src/public-harmonics.mjs");
  const imports = src.split("\n").filter((l) => /^import /.test(l)).map((l) => /from "(.+)"/.exec(l)[1]);
  assert.deepEqual(imports, ["./harmonic-patterns.mjs", "./harmonic-targets.mjs", "./harmonics-view.mjs"]);
  const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
  assert.doesNotMatch(code, /harmonicNav|env\.DB|\.prepare\(|withFeatureSwitches/);
  const idx = read("src/index.ts");
  assert.match(idx, /async harmonics\(input\?: \{ sinceCloseMs\?: number \}\): Promise<JsonObject> \{\n\s+return readHarmonics\(this\.env, \{ sinceCloseMs: input\?\.sinceCloseMs \?\? null \}\)/);
  assert.match(idx, /const ph = await runHarmonicsStep\(env\)/);
  // the detector, the PRZ level wiring and the navigator do not know this module
  for (const f of ["src/harmonic-patterns.mjs", "src/harmonic-prz-levels.mjs", "src/harmonic-nav.mjs", "src/harmonic-targets.mjs", "src/decision-engine.mjs"]) assert.doesNotMatch(read(f), /public-harmonics/, f);
});
