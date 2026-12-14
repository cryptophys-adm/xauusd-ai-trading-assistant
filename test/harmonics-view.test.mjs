import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HARMONICS_VIEW_SCHEMA, readHarmonicsView } from "../src/harmonics-view.mjs";
import { HARMONIC_VIEW_BARS, detectHarmonicPatterns, harmonicPatternsMode } from "../src/harmonic-patterns.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const H1_MS = 3_600_000;
const mkBar = (idx, baseMs, o, h, l, c) => ({
  open_time: new Date(baseMs + idx * H1_MS).toISOString(),
  close_time: new Date(baseMs + (idx + 1) * H1_MS).toISOString(),
  open: o, high: h, low: l, close: c, volume: 100
});

function pathFromAnchors(anchors, baseMs) {
  const out = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const [i0, p0] = anchors[s];
    const [i1, p1] = anchors[s + 1];
    const steps = i1 - i0;
    for (let k = 0; k < steps; k += 1) {
      const idx = i0 + k;
      const cur = p0 + ((p1 - p0) * k) / steps;
      const nxt = p0 + ((p1 - p0) * (k + 1)) / steps;
      const hi = Math.max(cur, nxt) + (idx === i0 ? 0 : 0.2);
      const lo = Math.min(cur, nxt) - (idx === i0 ? 0 : 0.2);
      out.push(mkBar(idx, baseMs, cur, hi, lo, nxt));
    }
  }
  const [lastIdx, lastP] = anchors.at(-1);
  out.push(mkBar(lastIdx, baseMs, lastP - 0.1, lastP + 0.1, lastP - 0.1, lastP));
  return out;
}

test("HV1: harmonicPatternsMode defaults to off and accepts record/on", () => {
  assert.equal(harmonicPatternsMode(undefined), "off");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "" }), "off");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "Record" }), "record");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "ON" }), "on");
});

test("HV2: readHarmonicsView with mode=off returns schema without touching KV", async () => {
  let kvCalled = false;
  const view = await readHarmonicsView(
    {
      HARMONIC_PATTERNS_MODE: "off",
      SIGNAL_CACHE: { async get() { kvCalled = true; return null; } }
    },
    { now: Date.UTC(2026, 11, 2, 0, 0, 0) }
  );
  assert.equal(kvCalled, false);
  assert.equal(view.schema, HARMONICS_VIEW_SCHEMA);
  assert.equal(view.mode, "off");
  assert.deepEqual(view.charts, {});
});

test("HV3: readHarmonicsView filters unclosed bars, caps at 160 bars, and enriches XABCD timestamps", async () => {
  const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);
  // Prepend 130 steady bars + Bullish Gartley ending near index 170, plus 1 unclosed bar past `now`
  const warmup = Array.from({ length: 130 }, (_, i) => mkBar(i, baseMs, 2640, 2641, 2639, 2640));
  const xabc = pathFromAnchors([
    [130, 2640], [136, 2600], [144, 2700], [151, 2638.2], [158, 2680], [162, 2655]
  ], baseMs);
  xabc[6] = mkBar(136, baseMs, 2602, 2603, 2600, 2601);
  xabc[14] = mkBar(144, baseMs, 2697, 2700, 2696, 2699);
  xabc[21] = mkBar(151, baseMs, 2640, 2641, 2638.2, 2639);
  xabc[28] = mkBar(158, baseMs, 2678, 2680, 2677, 2679);

  const approach = Array.from({ length: 8 }, (_, k) =>
    mkBar(163 + k, baseMs, 2652 - k * 2, 2653 - k * 2, 2650 - k * 2, 2651 - k * 2)
  );
  const closedSeries = [...warmup, ...xabc, ...approach];
  const cutoffMs = Date.parse(closedSeries[closedSeries.length - 1].close_time);
  const withForming = [
    ...closedSeries,
    mkBar(closedSeries.length, baseMs, 9999, 9999, 9999, 9999)
  ];

  const kv = {
    async get(key) {
      if (key === "market-data:v2:series:OANDA:XAUUSD|1h") {
        return JSON.stringify({ candles: withForming });
      }
      return null;
    }
  };

  const view = await readHarmonicsView(
    { HARMONIC_PATTERNS_MODE: "record", SIGNAL_CACHE: kv },
    { now: cutoffMs }
  );
  assert.equal(view.schema, HARMONICS_VIEW_SCHEMA);
  assert.equal(view.mode, "record");
  assert.equal(view.scale.prices, "feed");

  const h1 = view.charts["60"];
  assert.equal(h1.ohlcv.length, HARMONIC_VIEW_BARS);
  assert.ok(h1.ohlcv.every((b) => b.close !== 9999), "unclosed forming bar excluded");

  const gartley = h1.patterns.find((p) => p.pattern === "gartley" && p.direction === 1);
  assert.ok(gartley, "Bullish Gartley detected in 160-bar H1 window");
  assert.equal(gartley.pivots.X.time, h1.ohlcv[gartley.pivots.X.idx].time);
  assert.equal(gartley.pivots.C.time, h1.ohlcv[gartley.pivots.C.idx].time);
  assert.equal(gartley.invalidation.d_beyond_x, false);
  assert.equal(typeof gartley.invalidation.level, "number");
  assert.ok(Array.isArray(gartley.profile_ideals?.ab_xa));

  // Price-free reading contract: zero raw price numbers from X/A/B/C/PRZ
  const readingJson = JSON.stringify(h1.reading);
  assert.equal(readingJson.includes(String(gartley.pivots.X.price)), false);
  assert.equal(readingJson.includes(String(gartley.prz.prz_mid)), false);
});

test("HV4: backend route /api/harmonics and Nexus Intelligence > Harmonics nav/routing are cleanly wired", () => {
  const indexTs = read("src/index.ts");
  assert.match(indexTs, /const INTEL_VIEW_PATHS: readonly string\[\] = \[[^\]]*"\/api\/harmonics"/);
  assert.match(indexTs, /url\.pathname === "\/api\/harmonics"[\s\S]*readHarmonicsView\(env\)/);

  const intelTs = read("workers/xauusd-nexus-dashboard/ui/src/lib/intel.ts");
  assert.match(intelTs, /export const HARMONICS_READS = \{\s*harmonics: \{ path: "\/api\/harmonics", everyMs: 120_000, chart: false \}/);

  const shell = read("workers/xauusd-nexus-dashboard/ui/src/components/AppShell.tsx");
  assert.match(shell, /\{ label: "Harmonics", href: "\/#\/harmonics", key: "harmonics", icon: Triangle \}/);

  const app = read("workers/xauusd-nexus-dashboard/ui/src/App.tsx");
  assert.match(app, /const Harmonics = lazy\(\(\) => import\("\.\/pages\/Harmonics"\)\);/);
  assert.match(app, /harmonics: Harmonics/);

  const page = read("workers/xauusd-nexus-dashboard/ui/src/pages/Harmonics.tsx");
  for (const sym of ["export function HarmonicsView", "export function buildHarmonicOverlays", "export const harmonicsReady", "export const intelViewsOff"]) {
    assert.ok(page.includes(sym), `missing export: ${sym}`);
  }
});

test("HV5 (issue 710 validation): HARMONIC_PATTERNS_MODE and HARMONIC_VIEW_BARS have one export, shared by both views", async () => {
  const shared = await import("../src/harmonic-patterns.mjs");
  assert.equal(shared.HARMONIC_VIEW_BARS, 160);
  for (const [env, want] of [[undefined, "off"], [{}, "off"], [{ HARMONIC_PATTERNS_MODE: "" }, "off"], [{ HARMONIC_PATTERNS_MODE: " Record " }, "record"], [{ HARMONIC_PATTERNS_MODE: "ON" }, "on"], [{ HARMONIC_PATTERNS_MODE: "shadow" }, "off"], [{ HARMONIC_PATTERNS_MODE: null }, "off"]]) {
    assert.equal(shared.harmonicPatternsMode(env), want, JSON.stringify(env));
  }
  const files = ["src/harmonic-patterns.mjs", "src/harmonics-view.mjs", "src/chart-patterns-view.mjs"].map((f) => [f, read(f)]);
  const defining = (re) => files.filter(([, t]) => re.test(t)).map(([f]) => f);
  assert.deepEqual(defining(/function harmonicPatternsMode\(/), ["src/harmonic-patterns.mjs"]);
  assert.deepEqual(defining(/HARMONIC_VIEW_BARS = /), ["src/harmonic-patterns.mjs"]);
  assert.deepEqual(defining(/env\?\.HARMONIC_PATTERNS_MODE/), ["src/harmonic-patterns.mjs"]);
  for (const f of ["src/harmonics-view.mjs", "src/chart-patterns-view.mjs"]) {
    assert.match(read(f), /import \{[^}]*\bHARMONIC_VIEW_BARS\b[^}]*\bharmonicPatternsMode\b[^}]*\} from "\.\/harmonic-patterns\.mjs";|import \{[^}]*\bharmonicPatternsMode\b[^}]*\bHARMONIC_VIEW_BARS\b[^}]*\} from "\.\/harmonic-patterns\.mjs";|import \{[^}]*\bHARMONIC_VIEW_BARS\b[^}]*\} from "\.\/harmonic-patterns\.mjs";/, f);
    assert.match(read(f), /harmonicPatternsMode/);
  }
  // the behaviour is the same in both views: off reads nothing, record runs the detector on the newest 160 closed bars
  const { readChartPatternsView } = await import("../src/chart-patterns-view.mjs");
  const reads = [];
  const kv = { async get(k) { reads.push(k); return null; } };
  const hv = await readHarmonicsView({ SIGNAL_CACHE: kv }, { now: Date.UTC(2026, 11, 2) });
  assert.deepEqual([hv.mode, hv.charts, reads.length], ["off", {}, 0]);
  const cp = await readChartPatternsView({ SIGNAL_CACHE: kv }, { now: Date.UTC(2026, 11, 2) });
  assert.equal("harmonic_patterns" in cp, false, "chart-patterns view: no harmonic section while off");
});

test("HV6 (issue 710 validation): the view carries the detector's D bar, confirmation bar, invalidation level and Cypher/Shark ideals", async () => {
  const { HARMONIC_PROFILES } = await import("../src/harmonic-patterns.mjs");
  const { enrichPatternPivots } = await import("../src/harmonics-view.mjs");
  const ohlcv = Array.from({ length: 10 }, (_, i) => ({ time: 1_000 + i * 60 }));
  const base = { pattern: "shark", direction: 1, state: "REVERSAL_CONFIRMED", confirmation_index: 8, prz: { prz_mid: 1 },
    points: { x_idx: 0, a_idx: 2, b_idx: 3, c_idx: 5, d_idx: 6, X: 10, A: 20, B: 15, C: 22, D: 9 },
    invalidation: { basis: "outer_prz", atr_buffer: 0.25, level: 7.123 } };
  const v = enrichPatternPivots(base, ohlcv);
  assert.deepEqual(v.pivots.D, { idx: 6, time: 1_360, price: 9, target_mid: 1 });
  assert.deepEqual(v.confirmation, { idx: 8, time: 1_480 });
  assert.deepEqual(v.invalidation, { d_beyond_x: true, basis: "outer_prz", atr_buffer: 0.25, level: 7.12 });
  const s = HARMONIC_PROFILES.shark;
  assert.deepEqual([v.profile_ideals.xc_xa, v.profile_ideals.xc_ideal, v.profile_ideals.cd_xc, v.profile_ideals.cd_xc_ideal, v.profile_ideals.bc_ideal], [s.xc_xa, s.xc_ideal, s.cd_xc, s.cd_xc_ideal, null]);
  assert.equal(enrichPatternPivots({ ...base, pattern: "gartley" }, ohlcv).profile_ideals.bc_ideal, 0.618);
  // not confirmed: no confirmation bar even with an index; an index off the bars: none
  assert.deepEqual(enrichPatternPivots({ ...base, state: "D_IN_PRZ" }, ohlcv).confirmation, { idx: null, time: null });
  assert.deepEqual(enrichPatternPivots({ ...base, confirmation_index: 99 }, ohlcv).confirmation, { idx: null, time: null });
  // an older payload: no invalidation, no d_idx: nulls, never a guess
  const old = enrichPatternPivots({ ...base, invalidation: undefined, confirmation_index: undefined, points: { ...base.points, d_idx: undefined } }, ohlcv);
  assert.deepEqual([old.pivots.D.idx, old.pivots.D.time, old.confirmation.idx, old.invalidation.level, old.invalidation.basis], [null, null, null, null, null]);
});

// 1m and 5m (owner 2026-12-02: "harmonic pattern sekalian tambah 1m dan 5m"): the MT5 broker's closed-bar series the
// War Room chart reads (KV |1m and |5m), each with its own window, and "unread" with a reason when not current.
test("HV7: 1m and 5m charts come first, read their own window, and read unread (never an empty success) when not current", async () => {
  const { HARMONICS_CHARTS, HARMONIC_FAST_BARS, unreadReason } = await import("../src/harmonics-view.mjs");
  assert.deepEqual(HARMONICS_CHARTS.map((c) => c.tf), ["1", "5", "15", "60", "240", "D"]);
  assert.deepEqual(HARMONIC_FAST_BARS, { "1": 240, "5": 192 });
  assert.deepEqual(HARMONICS_CHARTS.slice(0, 2).map((c) => [c.interval, c.interval_s, c.bars, c.stale_after_s]), [["1m", 60, 240, 600], ["5m", 300, 192, 900]]);
  const now = Date.parse("2026-12-01T12:00:00Z");
  const candles = (n, stepS, endMs) => Array.from({ length: n }, (_, i) => ({
    open_time: new Date(endMs - (n - i) * stepS * 1000).toISOString(),
    close_time: new Date(endMs - (n - i - 1) * stepS * 1000).toISOString(),
    open: 4000 + (i % 5), high: 4003 + (i % 5), low: 3998 + (i % 5), close: 4001 + (i % 5), volume: 10
  }));
  const view = async (series) => readHarmonicsView({
    HARMONIC_PATTERNS_MODE: "on",
    SIGNAL_CACHE: { async get(k) { const m = /\|(.+)$/.exec(k); return series[m[1]] ? JSON.stringify(series[m[1]]) : null; } }
  }, { now });
  // fresh: 400 closed 1m bars plus one still open, newest closed at `now`: status ok, the last 240, the open one left out
  const ok = await view({ "1m": { candles: [...candles(400, 60, now), ...candles(1, 60, now + 60_000)] }, "5m": { candles: candles(300, 300, now - 900_000) } });
  assert.deepEqual(Object.keys(ok.charts), ["1", "5", "15", "60", "240", "D"]);
  const m1 = ok.charts["1"];
  assert.deepEqual([m1.status, m1.reason, m1.reason_text, m1.bars, m1.ohlcv.length, m1.last_close_time], ["ok", null, null, 240, 240, new Date(now).toISOString()]);
  assert.equal(m1.reading.status, "ok");
  // 5m newest closed exactly 900 s ago: still ok (the boundary); one ms later, unread
  assert.deepEqual([ok.charts["5"].status, ok.charts["5"].ohlcv.length], ["ok", 192]);
  const late = await view({ "5m": { candles: candles(300, 300, now - 900_001) } });
  const s5 = late.charts["5"];
  assert.deepEqual([s5.status, s5.reason, s5.ohlcv, s5.patterns, s5.reading.status, s5.reading.live_count], ["unread", "stale", [], [], "unread", 0]);
  assert.equal(s5.reason_text, "The newest closed 5m bar is 15 min old (stale after 15 min)");
  assert.equal(s5.last_close_time, new Date(now - 900_001).toISOString());
  // no series, and a series with no closed bar
  assert.deepEqual([late.charts["1"].status, late.charts["1"].reason, late.charts["1"].reason_text], ["unread", "no_series", "No 1m broker series in the cache"]);
  const future = await view({ "1m": { candles: candles(5, 60, now + 600_000) } });
  assert.deepEqual([future.charts["1"].reason, future.charts["1"].reason_text], ["no_closed_bars", "No closed 1m bar in the 1m broker series"]);
  assert.equal(unreadReason(null, HARMONICS_CHARTS[0]), null);
  // 15m to daily keep their contract: 160 bars, no freshness fields, an empty chart still an empty chart
  for (const tf of ["15", "60", "240", "D"]) assert.deepEqual(Object.keys(ok.charts[tf]), ["label", "interval_s", "ohlcv", "patterns", "reading"]);
});

test("HV8: 1m and 5m stay in this view: the chart patterns view (the only other harmonics consumer) is byte-equal with or without them", async () => {
  const { buildHarmonicPatternsSection, VIEW_CHARTS } = await import("../src/chart-patterns-view.mjs");
  assert.deepEqual(VIEW_CHARTS.map((c) => c.tf), ["15", "60", "240", "D"]);
  const bars = (n) => Array.from({ length: n }, (_, i) => ({ open: 4000 + (i % 9), high: 4004 + (i % 9), low: 3997 + (i % 9), close: 4001 + ((i * 7) % 9), close_time: new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString() }));
  const base = { "15": bars(160), "60": bars(160), "240": bars(160), D: bars(160) };
  const without = buildHarmonicPatternsSection(base, "on");
  const withFast = buildHarmonicPatternsSection({ ...base, "1": bars(240), "5": bars(192) }, "on");
  assert.equal(JSON.stringify(withFast), JSON.stringify(without));
  assert.deepEqual(Object.keys(withFast.timeframes), ["15", "60", "240", "D"]);
  assert.deepEqual(Object.keys(withFast.reading), ["15", "60", "240", "D"]);
  // the chart patterns view reads its harmonic bars per VIEW_CHARTS only, never a |1m or |5m key for them
  const src = read("src/chart-patterns-view.mjs");
  assert.doesNotMatch(src, /HARMONICS_CHARTS|HARMONIC_FAST_BARS|from "\.\/harmonics-view\.mjs"|\|1m|\|5m/);
});

test("HV9: the detector's runtime on the 1m window (240 bars, every profile, scales 2/3/5) stays far inside a Worker's CPU budget", (t) => {
  // A seeded random walk of 1m bars with a 0.6 ATR-ish range: many zigzag pivots, the busy case for the XABC loop.
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let p = 4000;
  const series = Array.from({ length: 240 }, (_, i) => {
    const o = p; p += (rnd() - 0.5) * 3;
    return { open: o, high: Math.max(o, p) + rnd(), low: Math.min(o, p) - rnd(), close: p, close_time: new Date(Date.UTC(2026, 10, 1) + (i + 1) * 60_000).toISOString() };
  });
  // "the 1m window" exercises the real view bars count
  detectHarmonicPatterns(series, { timeframe: "1m" });
  const runs = [];
  for (let r = 0; r < 25; r += 1) {
    const t0 = performance.now();
    const det = detectHarmonicPatterns(series, { timeframe: "1m" });
    runs.push(performance.now() - t0);
    assert.equal(det.status, "ok");
  }
  runs.sort((a, b) => a - b);
  const median = runs[Math.floor(runs.length / 2)];
  // Bench note (2026-12-02, this container): median ≈ 1 ms, worst ≈ 5 ms (the first runs) for 240 1m bars. The bound is generous on purpose.
  assert.ok(median < 50, `median ${median.toFixed(2)} ms`);
  t.diagnostic(`detectHarmonicPatterns 1m x240: median ${median.toFixed(2)} ms, max ${runs.at(-1).toFixed(2)} ms`);
});

test("HV-STAGE PR-H3: the view orders by stage, then score, then scale; the detector's own sort is unchanged", async () => {
  const { byHarmonicStage, HARMONIC_STAGE_ORDER } = await import("../src/harmonics-view.mjs");
  assert.deepEqual(HARMONIC_STAGE_ORDER, ["REVERSAL_CONFIRMED", "D_IN_PRZ", "PRZ_PROJECTED", "FORMING_XABC", "INVALIDATED", "EXPIRED"]);
  const p = (state, geometry_score, scale_k = 2, tag = state) => ({ state, geometry_score, scale_k, tag });
  // the detector's order (live before dead, then score): a provisional PRZ_PROJECTED 0.92 above a formed D_IN_PRZ 0.61
  const detectorOrder = [p("PRZ_PROJECTED", 0.92), p("REVERSAL_CONFIRMED", 0.7), p("D_IN_PRZ", 0.61), p("PRZ_PROJECTED", 0.8, 3, "pp-k3"), p("PRZ_PROJECTED", 0.8, 2, "pp-k2"), p("EXPIRED", 0.95), p("INVALIDATED", 0.5)];
  const ordered = byHarmonicStage(detectorOrder);
  assert.deepEqual(ordered.map((x) => x.tag), ["REVERSAL_CONFIRMED", "D_IN_PRZ", "PRZ_PROJECTED", "pp-k3", "pp-k2", "EXPIRED", "INVALIDATED"]);
  // a D_IN_PRZ pattern with a lower score ranks before a PRZ_PROJECTED one with a higher score
  assert.ok(ordered.findIndex((x) => x.tag === "D_IN_PRZ") < ordered.findIndex((x) => x.tag === "PRZ_PROJECTED"));
  // FORMING_XABC after PRZ_PROJECTED; the input is not mutated
  assert.deepEqual(byHarmonicStage([p("FORMING_XABC", 0.99), p("PRZ_PROJECTED", 0.1)]).map((x) => x.state), ["PRZ_PROJECTED", "FORMING_XABC"]);
  assert.equal(detectorOrder[0].tag, "PRZ_PROJECTED");
  // the detector still sorts live before dead, then geometry_score, then scale_k
  const det = readFileSync(new URL("../src/harmonic-patterns.mjs", import.meta.url), "utf8");
  assert.match(det, /\.sort\(\(x, y\) => isDeadHarmonicState\(x\.state\) - isDeadHarmonicState\(y\.state\)\n\s+\|\| y\.geometry_score - x\.geometry_score \|\| y\.scale_k - x\.scale_k\)/);
  assert.doesNotMatch(det, /byHarmonicStage|HARMONIC_STAGE_ORDER/);
  for (const f of ["src/harmonic-prz-levels.mjs", "src/harmonic-nav.mjs"]) assert.doesNotMatch(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"), /byHarmonicStage|harmonics-view/, f);
});
