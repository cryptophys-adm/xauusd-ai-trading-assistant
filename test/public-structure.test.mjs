// MS2 (owner 2026-12-04 via the orchestrator: "kenapa tidak ada market structure di key level ?"): D1 in the public
// analysis' structure and each chart's latest SMC structure event (src/market-structure.mjs, src/public-analysis.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { marketStructure, latestStructureEvent, swingStructure } from "../src/market-structure.mjs";
import { publicAnalysis, publicEvent, analysisLeaks } from "../src/public-analysis.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";

const M15 = 900_000, T0 = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
/** A zigzag that falls, then breaks up: closed 15m bars, oldest first. */
function bars(n = 160, tail = []) {
  const out = [];
  let p = 100;
  for (let i = 0; i < n + tail.length; i += 1) {
    const o = p, c = i < n ? 100 + 3 * Math.sin((i * Math.PI) / 8) - i * 0.01 : tail[i - n];
    out.push({ open_time: iso(T0 + i * M15), close_time: iso(T0 + (i + 1) * M15), open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c });
    p = c;
  }
  return out;
}

test("MS2-1 latestStructureEvent: the last SMC event of closed bars, its kind, direction, tier, age and protected swing", () => {
  const b = bars(160, [104, 108]);
  const e = latestStructureEvent(b);
  assert.ok(e, "a break up after the zigzag");
  assert.deepEqual(Object.keys(e).filter((k) => k !== "protected_level" && k !== "level" && k !== "pivot_time"), ["kind", "dir", "tier", "bars_ago"]);
  // SM1: the broken pivot's price, two decimals, positive.
  assert.ok(e.level > 0 && Math.round(e.level * 100) === e.level * 100);
  assert.ok(["BOS", "CHoCH"].includes(e.kind) && ["up", "down"].includes(e.dir) && ["swing", "internal"].includes(e.tier) && Number.isInteger(e.bars_ago) && e.bars_ago >= 0);
  assert.ok(e.protected_level > 0 && Math.round(e.protected_level * 100) === e.protected_level * 100, "two decimals, positive");
  // Closed bars only: a bar closing after `now` is not read.
  const cut = Date.parse(b.at(-1).close_time) - 1;
  assert.deepEqual(latestStructureEvent(b, { now: cut }), latestStructureEvent(b.slice(0, -1)));
  assert.equal(latestStructureEvent(bars(10)), null, "too few bars: no event");
});

test("MS2-2 marketStructure: d1 only when its bars are given, events only when asked; the decision record's strip as before", () => {
  const short = bars(10);
  const old = marketStructure({ h4Bars: short, h1Bars: short, m15Bars: short });
  assert.deepEqual(Object.keys(old), ["h4", "h1", "m15"], "no d1 key without d1Bars");
  assert.deepEqual(old.h4, swingStructure(short), "no event: the swing structure as before");
  const all = marketStructure({ d1Bars: bars(160, [104, 108]), h4Bars: short, h1Bars: short, m15Bars: short, events: true });
  assert.deepEqual(Object.keys(all), ["h4", "h1", "m15", "d1"]);
  assert.ok(all.d1.event);
  // Without `events` (the decision record's strip): no event, the record as before.
  const strip = marketStructure({ h4Bars: bars(160, [104, 108]), h1Bars: short, m15Bars: short });
  assert.deepEqual(strip.h4, swingStructure(bars(160, [104, 108])));
});

test("MS2-3 publicAnalysis: D1 first, events per chart; without D1 and events the structure is byte-identical to before", () => {
  const kl = { price: 100, atr_h1: 2, candidates: [], patterns: [] };
  const now = Date.parse("2026-12-04T10:00:00Z");
  const before = { h4: { label: "LH/LL", trend: "down" }, h1: { label: "HH/HL", trend: "up" }, m15: null };
  assert.deepEqual(publicAnalysis(kl, { structure: before, now }).structure, { H4: { trend: "down", label: "LH/LL" }, H1: { trend: "up", label: "HH/HL" } });
  const ev = { kind: "CHoCH", dir: "up", tier: "swing", bars_ago: 3, protected_level: 3612.456 };
  const s = publicAnalysis(kl, { structure: { ...before, d1: { label: "HH/LL", trend: "expanding", event: { ...ev, kind: "BOS" } }, h1: { ...before.h1, event: ev } }, now }).structure;
  assert.deepEqual(Object.keys(s), ["D1", "H4", "H1"]);
  assert.deepEqual(s.D1, { trend: null, label: "HH/LL", event: { kind: "BOS", dir: "up", tier: "swing", bars_ago: 3, protected_level: 3612.46 } });
  assert.deepEqual(s.H1, { trend: "up", label: "HH/HL", event: { kind: "CHoCH", dir: "up", tier: "swing", bars_ago: 3, protected_level: 3612.46 } });
  assert.deepEqual(s.H4, { trend: "down", label: "LH/LL" }, "no event: as before");
  // An event alone (no swing label yet) still shows; a malformed event is dropped.
  assert.deepEqual(publicAnalysis(kl, { structure: { m15: { label: null, trend: null, event: ev } }, now }).structure, { "15m": { trend: null, label: null, event: publicEvent(ev) } });
  assert.deepEqual(publicAnalysis(kl, { structure: { m15: { label: null, trend: null, event: { ...ev, kind: "MSS" } } }, now }).structure, {});
  assert.equal(publicEvent({ ...ev, bars_ago: -1 }), null);
  assert.deepEqual(publicEvent({ ...ev, protected_level: 0 }), { kind: "CHoCH", dir: "up", tier: "swing", bars_ago: 3 }, "no level unless positive");
  assert.deepEqual(publicEvent({ ...ev, level: 3600.004 }), { kind: "CHoCH", dir: "up", tier: "swing", bars_ago: 3, protected_level: 3612.46, level: 3600 }, "SM1: the broken pivot");
  assert.equal("level" in publicEvent({ ...ev, level: -1 }), false);
});

test("MS2-4 the real capture: every chart's event reaches the public analysis, and it leaks nothing", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const structure = marketStructure({ d1Bars: slim.d1Bars, h4Bars: slim.h4Bars, h1Bars: slim.h1Bars, m15Bars: slim.m15Bars, events: true });
  const out = publicAnalysis({ price: 100, atr_h1: 2, candidates: [], patterns: [] }, { structure, now: slim.now });
  assert.deepEqual(Object.keys(out.structure), ["D1", "H4", "H1", "15m"]);
  for (const v of Object.values(out.structure)) assert.deepEqual(Object.keys(v.event).slice(0, 4), ["kind", "dir", "tier", "bars_ago"]);
  assert.deepEqual(analysisLeaks(out), []);
});

test("MS2-5 the engine hashes do not move (display only, no engine code)", () => {
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["21cd5981", "88a589e8"]);
});
