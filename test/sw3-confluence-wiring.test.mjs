// SW3 step 2 (owner 2026-12-06: "apakah sudah mengutamakan konjungsi?", "kerjakan sekarang";
// docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §3): the Technical confluence wired into the decision engine behind
// TECH_CONFLUENCE_MODE. off computes nothing; record stamps the card and the record (price-free) and leaves the lean and the
// quorum; on scales the lean as the core says (the weight never moves) and restarts the mode evidence. Hand-built round
// numbers only; no market price.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import * as de from "../src/decision-engine.mjs";
import * as tc from "../src/technical-confluence.mjs";
import { zoneId, exclusionsOf } from "../src/technical-exclusions.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";

const LIVE = JSON.parse(readFileSync(new URL("./fixtures/witness-state-live-2026-12-04.json", import.meta.url), "utf8")).active;
const NOW = Date.parse("2026-12-02T03:00:00Z"); // Asia: no session part, so the hand-built parts are the only anchors
const BAR = 15 * 60_000;
const bar = (closeMs, close) => ({ open_time: new Date(closeMs - BAR).toISOString(), close_time: new Date(closeMs).toISOString(), open: close, high: close + 0.1, low: close - 0.1, close });
const ZONE = { low: 99.6, high: 99.9, role: "support", candidate: true, label: "hand-built" };
const strategy = { price: 100, atr_h1: 1, key_levels: { zones: [ZONE], patterns: [] } };
const part = (name, lean, anchors) => ({ lean, at: new Date(NOW).toISOString(), reason: name, tf: ["1H"], refs: [], anchors });
// Three parts agree at one price (zones, patterns, harmonics), all bullish: strength k = 2, x1.5 with, x0.5 against.
const technical = (patternsLean = 0.6) => ({
  patterns: part("patterns", patternsLean, [{ part: "patterns", tf: "1H", id: "double_bottom", dir: 1, low: 99.8, high: 99.8 }]),
  harmonics: part("harmonics", 0.4, [{ part: "harmonics", tf: "4H", id: "4H:gartley", dir: 1, low: 99.7, high: 99.95 }])
});
const cardsFor = (mode, tech = technical(), extra = {}) => de.witnessCards({
  global: { timeframes: [] }, strategy,
  context: { now: NOW, m15Bars: [bar(NOW - BAR, 100)], independent: { key_levels: { lean: 0.3, summary: "above support" }, trend_tf: { lean: 0.2, summary: "up" } }, technical: tech, ...extra },
  env: { GLOBAL_DECISION_WEIGHTED: "true", DYNAMIC_WITNESS_WEIGHTS: LIVE, ...(mode ? { TECH_CONFLUENCE_MODE: mode } : {}) }
});
const techOf = (cards) => cards.find((c) => c.key === "TECHNICAL");
const strip = (cards) => cards.map(({ confluence, ...c }) => c);

test("TC-1 off (the code default) computes nothing: no confluence on the card", () => {
  for (const mode of [undefined, "off", "bogus"]) assert.equal("confluence" in techOf(cardsFor(mode)), false, String(mode));
  assert.equal(tc.techConfluenceMode({}), "off");
});

test("TC-2 record stamps the card's confluence and changes nothing else: the lean, the cards and the quorum are off's", () => {
  const off = cardsFor("off"), rec = cardsFor("record");
  const c = techOf(rec).confluence;
  assert.deepEqual([c.mode, c.status, c.applied, c.in_play.n, c.in_play.m, c.in_play.dir, c.multiplier], ["record", "ok", false, 3, 0, 1, 1.5]);
  assert.deepEqual(c.in_play.parts_with, ["harmonics", "patterns", "zones"]);
  assert.equal(c.lean_linear, techOf(off).lean);
  assert.equal(c.lean_confluence, Math.min(1, Math.round(techOf(off).lean * 1.5 * 100) / 100), "what on would set");
  assert.deepEqual(strip(rec), off, "every card as off, the lean included");
  assert.deepEqual(de.quorumOf(rec, { now: NOW }), de.quorumOf(off, { now: NOW }), "the quorum unchanged");
  assert.equal(ruleVersionOf({ TECH_CONFLUENCE_MODE: "record" }), ruleVersionOf({}), "no mode-evidence restart");
});

test("TC-3 the stamp carries no price: members by part, timeframe and id; width and distance in ATR multiples", () => {
  const c = techOf(cardsFor("record")).confluence;
  const text = JSON.stringify(c);
  assert.doesNotMatch(text, /99\.|100\.|"low"|"high"|"price"/);
  assert.deepEqual(c.in_play.members.map((m) => [m.part, m.tf, m.id, m.dir]).sort(), [["harmonics", "4H", "4H:gartley", 1], ["patterns", "1H", "double_bottom", 1], ["zones", null, zoneId(ZONE), 1]]);
  assert.equal(c.in_play.distance_atr, 0.05);
  assert.equal(typeof c.in_play.width_atr, "number");
});

test("TC-4 on scales the lean as the core says (with x1.5, against x0.5); the weight and the other cards stay; the rule version restarts", () => {
  const off = cardsFor("off"), on = cardsFor("on");
  const t0 = techOf(off), t1 = techOf(on);
  assert.equal(t1.weight, t0.weight, "the weight never moves");
  assert.equal(t1.lean, Math.min(1, Math.round(t0.lean * 1.5 * 100) / 100));
  assert.equal(t1.confluence.applied, true);
  assert.deepEqual(strip(on).filter((c) => c.key !== "TECHNICAL"), off.filter((c) => c.key !== "TECHNICAL"));
  // Against: a bearish Technical lean at a bullish cluster is scaled down.
  const bear = { patterns: part("patterns", -0.9, technical().patterns.anchors), harmonics: technical().harmonics };
  const offB = techOf(cardsFor("off", bear, { independent: { key_levels: { lean: -0.6, summary: "x" }, trend_tf: { lean: -0.8, summary: "down" } } }));
  const onB = techOf(cardsFor("on", bear, { independent: { key_levels: { lean: -0.6, summary: "x" }, trend_tf: { lean: -0.8, summary: "down" } } }));
  assert.ok(offB.lean < 0);
  assert.equal(onB.lean, Math.round(offB.lean * 0.5 * 100) / 100);
  assert.match(ruleVersionOf({ TECH_CONFLUENCE_MODE: "on" }), /\+tech_confluence@v1\+witness_rule@sw2$/);
});

test("TC-5 technicalAnchors: zones by the part's role rule and zoneId, the parts' own anchors, the session's on its breakout side; excluded objects marked", () => {
  const zones = [ZONE, { low: 101, high: 101.2, role: "resistance", candidate: true }, { low: 98, high: 98.1, role: "support" }];
  const ex = exclusionsOf([{ view: "zones", id: zoneId(ZONE), agent: "zone_pullback", dir: 1 }, { view: "orb", session: "london", date: "2026-12-02", agent: "orb_breakout", dir: 1 }]);
  const a = tc.technicalAnchors({ strategy: { key_levels: { zones } }, technical: technical(), session: { anchor: { part: "session", tf: "15m", id: "london:2026-12-02", dir: 1, low: 99, high: 99.5 } }, exclusions: ex, price: 100 });
  const z = a.filter((x) => x.part === "zones");
  assert.deepEqual(z.map((x) => [x.dir, x.excluded_by ?? null]), [[1, "zone_pullback"], [-1, null]], "candidates only (the zones part's set)");
  assert.equal(a.find((x) => x.part === "session").excluded_by, "orb_breakout");
  assert.deepEqual(a.filter((x) => x.part === "patterns" || x.part === "harmonics").length, 2);
  // An excluded anchor never counts: with the zone voting via Strategy agents, two parts are left (k = 1, x1.25).
  const conf = tc.confluenceOf(a, { price: 100, atr: 1 });
  assert.deepEqual([conf.n, conf.multiplier_with], [2, 1.25]);
  assert.deepEqual(tc.technicalAnchors({ strategy: { key_levels: { zones } }, price: null }), [], "no price: no zone side");
  assert.equal(tc.lastClosedClose([bar(NOW - BAR, 100), bar(NOW + BAR, 101)], NOW), 100, "the last closed 15m close");
});

test("TC-6 the record and the read path carry the stamp: decision.technical_confluence and the parts read's Technical card", async () => {
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /technical_confluence: c/);
  const { decisionPartsOf } = await import("../src/composite-witness.mjs");
  const cards = cardsFor("record");
  const parts = decisionPartsOf({ decision_key: "k", bar_close: "t", witness_rule: "sw2", witnesses: cards, technical_confluence: techOf(cards).confluence });
  assert.deepEqual(parts.technical.confluence, techOf(cards).confluence);
});

test("TC-7 the cost: the anchors, the clusters and the stamp add under 1 ms at p95", () => {
  const zones = Array.from({ length: 12 }, (_, i) => ({ low: 90 + i * 1.5, high: 90.4 + i * 1.5, role: i % 2 ? "resistance" : "support", candidate: i < 6 }));
  const tech = { harmonics: part("harmonics", 0.2, Array.from({ length: 24 }, (_, i) => ({ part: "harmonics", tf: "1H", id: `h${i}`, dir: i % 2 ? 1 : -1, low: 92 + i * 0.4, high: 92.5 + i * 0.4 }))), patterns: part("patterns", 0.1, Array.from({ length: 24 }, (_, i) => ({ part: "patterns", tf: "15m", id: `p${i}`, dir: 1, low: 91 + i * 0.5, high: 91 + i * 0.5 }))) };
  const times = [];
  for (let k = 0; k < 400; k++) {
    const t = performance.now();
    const a = tc.technicalAnchors({ strategy: { key_levels: { zones } }, technical: tech, price: 100 });
    tc.confluenceRecord(tc.confluenceOf(a, { price: 100, atr: 1 }), { mode: "record", lean_linear: 0.3, atr: 1 });
    times.push(performance.now() - t);
  }
  const p95 = times.slice(50).sort((x, y) => x - y)[Math.floor(0.95 * 350)];
  assert.ok(p95 < 1, `p95 ${p95.toFixed(3)} ms`);
});
