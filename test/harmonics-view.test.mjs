import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HARMONICS_VIEW_SCHEMA, readHarmonicsView } from "../src/harmonics-view.mjs";
import { HARMONIC_VIEW_BARS, harmonicPatternsMode } from "../src/harmonic-patterns.mjs";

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
  assert.match(app, /import Harmonics from "\.\/pages\/Harmonics";/);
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
