import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HARMONICS_VIEW_SCHEMA,
  HARMONIC_VIEW_BARS,
  harmonicPatternsMode,
  readHarmonicsView
} from "../src/harmonics-view.mjs";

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
