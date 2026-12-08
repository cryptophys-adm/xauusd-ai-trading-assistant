// SW2 addenda 1 and 4 (owner 2026-12-06: "sertakan agent technical yang ada di group technical analysis", "pattern semua TF,
// harmonic juga semua TF baik yang masih forming maupun sudah fit"): the Technical card's new parts, each a pure read of a
// reading the engine already holds. Synthetic inputs, never a price in a part.
import test from "node:test";
import assert from "node:assert/strict";
import * as tp from "../src/technical-parts.mjs";

const NOW = Date.parse("2026-12-04T14:00:00Z");
// The parts' internal SW3 anchors carry prices by design (engine-internal; the card never copies them): left out here.
const noPrice = (x) => assert.doesNotMatch(JSON.stringify(x, (k, v) => (k === "anchors" ? undefined : v)), /\d{3,}\.\d/, "no price");

test("TP-1 patterns: every chart (15m, 1H, 4H, D1), confirmed 1.0, forming 0.4 to its side, busted 0; best per side per TF; TF weights", () => {
  const p = (tf, id, status, direction) => ({ tf, id, status, direction, upper: 4000.5, lower: 3990.25, target: 4100.75 });
  const r = tp.patternsPart([p("D", "double_bottom", "confirmed", 1), p("240", "wedge_rising", "confirmed", -1), p("60", "flag_bull", "forming", 1), p("60", "flag_bear", "forming", -1), p("15", "pipe_top", "busted", -1), p("15", "triangle", "forming", 0)], NOW);
  assert.deepEqual(r.tf_leans, { "1D": 1, "4H": -1, "1H": 0 });
  assert.equal(r.lean, Math.round((0.3 * 1 - 0.3 * 1 + 0.25 * 0) * 100) / 100);
  assert.deepEqual(r.tf, ["15m", "1H", "4H", "1D"]);
  assert.deepEqual(r.refs.find((x) => x.id === "pipe_top"), { view: "patterns", tf: "15m", id: "pipe_top", status: "busted", lean: 0 }, "invalidated: 0, still drawn");
  assert.equal(r.refs.find((x) => x.id === "flag_bull").lean, 0.4);
  // The calibration factor multiplies a pattern where active.
  const cal = { patterns: { double_bottom: { active: true, factor: 0.5 } } };
  assert.equal(tp.patternsPart([p("D", "double_bottom", "confirmed", 1)], NOW, { calibration: cal }).tf_leans["1D"], 0.5);
  assert.equal(tp.patternsPart(null, NOW), null);
  noPrice(r);
});

test("TP-2 harmonics: every TF read, forming and completed by stage; an unread TF drops out of the shares", () => {
  const h = (tf, state, direction) => ({ tf, pattern: "gartley", name: "Gartley", direction, state, geometry_score: 0.8, prz_width_atr: 0.2 });
  const r = tp.harmonicsPart([h("1D", "REVERSAL_CONFIRMED", "bullish"), h("4H", "D_IN_PRZ", "bearish"), h("1H", "FORMING_XABC", "bullish"), h("15m", "INVALIDATED", "bearish")], NOW);
  assert.deepEqual(r.tf_leans, { "1D": 1, "4H": -0.7, "1H": 0.2, "15m": 0 });
  const w = 0.25 + 0.25 + 0.2 + 0.15;
  assert.equal(r.lean, Math.round(((0.25 * 1 - 0.25 * 0.7 + 0.2 * 0.2) / w) * 100) / 100, "the shares of the TFs read");
  // The fast charts unread (stale): out of the shares; read without a pattern: 0 in them.
  const read = tp.harmonicsPart([h("1D", "REVERSAL_CONFIRMED", "bullish")], NOW, { read: ["1D", "4H", "1m"] });
  assert.equal(read.lean, Math.round((0.25 / (0.25 + 0.25 + 0.05)) * 100) / 100);
  assert.deepEqual(read.tf, ["1D", "4H", "1m"]);
  noPrice(r);
});

test("TP-3 amd: the distribution side once manipulation is confirmed; accumulation and an unconfirmed manipulation give 0", () => {
  const a = (state, direction, mss) => ({ state, direction, score: 0.6, distribution: { mss_confirmed: mss }, manipulation: { reclaimed: true } });
  assert.equal(tp.amdPart(a("DISTRIBUTION", -1, true), NOW).lean, -1);
  assert.equal(tp.amdPart(a("MANIPULATION", 1, true), NOW).lean, 1);
  assert.equal(tp.amdPart(a("MANIPULATION", 1, false), NOW).lean, 0);
  assert.equal(tp.amdPart(a("ACCUMULATION", 1, false), NOW).lean, 0);
  assert.equal(tp.amdPart(null, NOW), null);
  assert.deepEqual(tp.amdPart(a("DISTRIBUTION", -1, true), NOW).refs[0].view, "amd");
});

test("TP-4 liquidity: a reclaimed sweep at most 15 minutes old gives its reversal side; older, unreclaimed or none give 0", () => {
  const st = (sweep, agoMin = 0) => ({ state: { at_ms: NOW - agoMin * 60_000, facts: { sweep } } });
  const ssl = { side: "sell_side", reclaimed: true, age_min: 4 };
  const r = tp.liquidityPart(st(ssl), NOW);
  assert.ok([1, -1].includes(r.lean), JSON.stringify(r));
  assert.equal(r.refs[0].view, "liquidity");
  assert.equal(tp.liquidityPart(st({ ...ssl, reclaimed: false }), NOW).lean, 0);
  assert.equal(tp.liquidityPart(st({ ...ssl, age_min: 30 }), NOW).lean, 0, "older than 15 minutes");
  assert.equal(tp.liquidityPart(st(null), NOW).lean, 0);
  assert.equal(tp.liquidityPart(null, NOW), null);
});

test("TP-5 structure: 15m 0.4 and 1H 0.6 by the last confirmed break (an older one half); without MSS bars no part", () => {
  assert.equal(tp.structurePart(null, NOW), null);
  const none = tp.structurePart({ "15": [], "60": [] }, NOW);
  assert.deepEqual([none.lean, none.refs], [0, []]);
  assert.deepEqual(tp.STRUCTURE_TF_WEIGHTS, { "15": 0.4, "60": 0.6 });
});

test("TP-6 one source: the harmonics part reads the Harmonics page's charts, windows and fast-chart rule, through the same detector", async () => {
  const { HARMONICS_CHARTS } = await import("../src/harmonics-view.mjs");
  const { HARMONIC_VIEW_BARS, detectHarmonicPatterns } = await import("../src/harmonic-patterns.mjs");
  assert.deepEqual(tp.TECH_HARMONIC_CHARTS.map((c) => [c.tf, c.bars, c.stale_after_s ?? null]), HARMONICS_CHARTS.map((c) => [c.tf, c.bars ?? HARMONIC_VIEW_BARS, c.stale_after_s ?? null]));
  // A zig-zag series that the detector reads; 300 bars given, the page's 160 used.
  const M = 3_600_000, t0 = NOW - 300 * M;
  const zz = (i) => 100 + 10 * Math.sin(i / 6) + 4 * Math.sin(i / 2.3);
  const bars = Array.from({ length: 300 }, (_, i) => ({ open_time: new Date(t0 + i * M).toISOString(), close_time: new Date(t0 + (i + 1) * M).toISOString(), open: zz(i - 1), high: Math.max(zz(i - 1), zz(i)) + 0.5, low: Math.min(zz(i - 1), zz(i)) - 0.5, close: zz(i) }));
  const r = tp.harmonicsFromBars({ "60": bars }, NOW);
  const page = detectHarmonicPatterns(bars.slice(-HARMONIC_VIEW_BARS), { timeframe: "1H" });
  assert.deepEqual(r.tf, ["1H"]);
  assert.equal(r.refs.length, Math.min(24, (page.patterns ?? []).length), "the page's detections, one ref each");
  // A 1m series whose last close is 11 minutes old is unread (the page's 600 s), so it drops out of the shares.
  const m1 = Array.from({ length: 60 }, (_, i) => ({ open_time: new Date(NOW - (71 - i) * 60_000).toISOString(), close_time: new Date(NOW - (70 - i) * 60_000 - 600_000).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5 }));
  assert.deepEqual(tp.harmonicsFromBars({ "1": m1, "60": bars }, NOW).tf, ["1H"]);
  assert.deepEqual(tp.harmonicsFromBars({}, NOW).tf, []);
});
