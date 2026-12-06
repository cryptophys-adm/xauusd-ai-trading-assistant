// SW3 step 1 (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md): the pure confluence core, src/technical-confluence.mjs.
// Synthetic, round numbers only (an ATR of 10 on a price near 100): no market data.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CONFLUENCE_PARAMS, ANCHOR_PARTS, techConfluenceMode, usableAnchors, clustersOf, clusterVote, confluenceOf, applyConfluence, confluenceRecord,
  confluenceClusters, CONFLUENCE_RISK, confluenceRiskScale
} from "../src/technical-confluence.mjs";

const ATR = 10;
const zone = (low, high, dir = 1, extra = {}) => ({ part: "zones", tf: "1H", id: `z${low}`, dir, low, high, ...extra });
const level = (part, at, dir = 1, extra = {}) => ({ part, tf: "15m", id: `${part}${at}`, dir, low: at, high: at, ...extra });

test("SW3-1 the switch: off by default, record and on read, anything else off", () => {
  assert.equal(techConfluenceMode({}), "off");
  assert.equal(techConfluenceMode({ TECH_CONFLUENCE_MODE: "record" }), "record");
  assert.equal(techConfluenceMode({ TECH_CONFLUENCE_MODE: " ON " }), "on");
  assert.equal(techConfluenceMode({ TECH_CONFLUENCE_MODE: "shadow" }), "off");
});

test("SW3-2 usable anchors: unknown parts, no direction, no band and excluded objects are dropped; levels are padded", () => {
  const out = usableAnchors([
    zone(95, 100), level("patterns", 101), { part: "trend_tf", dir: 1, low: 1, high: 2 }, level("structure", 99, 0),
    { part: "harmonics", dir: 1, low: NaN, high: 3 }, level("liquidity", 98, -1, { excluded_by: "sweep_reversal" })
  ], ATR);
  assert.deepEqual(out.map((a) => a.part), ["zones", "patterns"]);
  const p = out[1];
  assert.equal(r(p.high - p.low), CONFLUENCE_PARAMS.pad_atr * ATR, "a single level becomes a pad_atr x ATR band");
  assert.ok(!ANCHOR_PARTS.includes("trend_tf") && !ANCHOR_PARTS.includes("regime") && !ANCHOR_PARTS.includes("amd"));
});

test("SW3-3 clusters: overlap and gaps within link_atr x ATR link; a wider gap starts a new cluster", () => {
  const a = usableAnchors([zone(90, 95), level("harmonics", 97), level("patterns", 120)], ATR);
  const cs = clustersOf(a, ATR);
  assert.equal(cs.length, 2, "97 is 2 from 95 (<= 2.5): linked; 120 is far: its own cluster");
  assert.deepEqual(cs[0].members.map((m) => m.part), ["zones", "harmonics"]);
});

test("SW3-4 one part, one vote: several anchors of a part count once, by the sign of their sum", () => {
  const c = clustersOf(usableAnchors([zone(95, 100, 1), zone(96, 99, 1, { id: "z2" }), level("harmonics", 97, 1), level("patterns", 98, -1)], ATR), ATR)[0];
  const v = clusterVote(c);
  assert.equal(v.dir, 1);
  assert.deepEqual(v.parts_with, ["harmonics", "zones"]);
  assert.deepEqual(v.parts_against, ["patterns"]);
  assert.equal(v.n, 2); assert.equal(v.m, 1);
});

test("SW3-5 the multiplier: k = n - m - 1 steps of 0.25, capped at 1.5 and 0.5", () => {
  const four = [zone(95, 100), level("harmonics", 97), level("patterns", 98), level("structure", 99), level("liquidity", 96)];
  const c = confluenceOf(four, { price: 97.5, atr: ATR });
  assert.equal(c.status, "ok"); assert.equal(c.n, 5); assert.equal(c.distance_atr, 0);
  assert.equal(c.multiplier_with, 1.5, "1 + 0.25 x 4 = 2, capped at 1.5");
  assert.equal(c.multiplier_against, 0.5);
  const two = confluenceOf([zone(95, 100), level("harmonics", 97)], { price: 97, atr: ATR });
  assert.equal(two.multiplier_with, 1.25); assert.equal(two.multiplier_against, 0.75);
  const one = confluenceOf([zone(95, 100)], { price: 97, atr: ATR });
  assert.equal(one.multiplier_with, 1, "a single part is no confluence");
  const mixed = confluenceOf([zone(95, 100, 1), level("harmonics", 97, 1), level("patterns", 98, -1)], { price: 97, atr: ATR });
  assert.equal(mixed.multiplier_with, 1, "2 with, 1 against: k = 0");
});

test("SW3-6 in play: the cluster containing the price, else the nearest within in_play_atr x ATR, else none", () => {
  const anchors = [zone(80, 82, -1), level("harmonics", 81, -1), zone(95, 100, 1), level("patterns", 97, 1)];
  assert.equal(confluenceOf(anchors, { price: 98, atr: ATR }).dir, 1, "inside the upper cluster");
  const below = confluenceOf(anchors, { price: 86, atr: ATR });
  assert.equal(below.dir, -1, "4 from the lower cluster's high, 9 from the upper: the lower");
  assert.equal(below.distance_atr, 0.4);
  const far = confluenceOf(anchors, { price: 200, atr: ATR });
  assert.equal(far.status, "none_in_play"); assert.equal(far.multiplier_with, 1); assert.equal(far.clusters_n, 2);
});

test("SW3-7 missing inputs fail soft", () => {
  assert.equal(confluenceOf([zone(1, 2)], { price: 1, atr: 0 }).status, "no_atr");
  assert.equal(confluenceOf([zone(1, 2)], { price: null, atr: ATR }).status, "no_price");
  assert.equal(confluenceOf([], { price: 1, atr: ATR }).status, "no_anchor");
  assert.equal(confluenceOf(null, { price: 1, atr: ATR }).status, "no_anchor");
});

test("SW3-8 apply: with the cluster up, against it down, otherwise unchanged; clamped to [-1, 1]", () => {
  const c = confluenceOf([zone(95, 100), level("harmonics", 97), level("structure", 98)], { price: 97, atr: ATR });
  assert.deepEqual(applyConfluence(0.4, c), { lean: 0.6, multiplier: 1.5 });
  assert.deepEqual(applyConfluence(-0.4, c), { lean: -0.2, multiplier: 0.5 });
  assert.deepEqual(applyConfluence(0.9, c), { lean: 1, multiplier: 1.5 });
  assert.deepEqual(applyConfluence(0, c), { lean: 0, multiplier: 1 });
  assert.deepEqual(applyConfluence(null, c), { lean: null, multiplier: 1 });
  assert.deepEqual(applyConfluence(0.4, confluenceOf([], { price: 1, atr: ATR })), { lean: 0.4, multiplier: 1 });
});

test("SW3-9 one object, one vote: an excluded object neither counts nor lifts the multiplier", () => {
  const c = confluenceOf([zone(95, 100), level("patterns", 97, 1, { excluded_by: "pattern_lines" })], { price: 97, atr: ATR });
  assert.equal(c.n, 1); assert.equal(c.multiplier_with, 1);
});

test("SW3-10 the record is price-free: parts, timeframes, ids and ATR multiples only", () => {
  const c = confluenceOf([zone(95, 100), level("harmonics", 97), level("structure", 98)], { price: 97, atr: ATR });
  const rec = confluenceRecord(c, { mode: "record", lean_linear: 0.4, atr: ATR });
  assert.equal(rec.applied, false); assert.equal(rec.lean_linear, 0.4); assert.equal(rec.lean_confluence, 0.6); assert.equal(rec.multiplier, 1.5);
  assert.equal(rec.in_play.width_atr, 0.5);
  const text = JSON.stringify(rec);
  for (const price of ["95", "97", "98", "100"]) assert.ok(!new RegExp(`[:\\[,]${price}(\\.\\d+)?[,}\\]]`).test(text), `no price ${price} in the record`);
  for (const m of rec.in_play.members) assert.deepEqual(Object.keys(m).sort(), ["dir", "id", "part", "tf"]);
  assert.equal(confluenceRecord(c, { mode: "on", lean_linear: 0.4, atr: ATR }).applied, true);
  assert.equal(confluenceRecord(null, {}).status, "no_anchor");
});

test("SW3-12 consumers: every cluster with its vote, sorted by low (Key Level, Strategy, Position Manager)", () => {
  const cs = confluenceClusters([level("patterns", 120, -1), zone(95, 100), level("harmonics", 97), level("structure", 119, -1)], { atr: ATR });
  assert.equal(cs.length, 2);
  assert.deepEqual(cs.map((c) => [c.dir, c.n]), [[1, 2], [-1, 2]]);
  assert.ok(cs[0].low < cs[1].low);
  assert.deepEqual(confluenceClusters([zone(1, 2)], { atr: 0 }), []);
});

test("SW3-13 Omega's risk scale only reduces: against a cluster of k >= 1 it is 0.5, otherwise 1, never above 1", () => {
  const c = confluenceOf([zone(95, 100, -1), level("harmonics", 97, -1), level("structure", 98, -1)], { price: 97, atr: ATR });
  assert.equal(confluenceRiskScale(1, c), 0.5, "a BUY into a bearish confluence");
  assert.equal(confluenceRiskScale(-1, c), 1, "a SELL with it: unchanged, never more");
  const weak = confluenceOf([zone(95, 100, -1)], { price: 97, atr: ATR });
  assert.equal(confluenceRiskScale(1, weak), 1, "one part is no confluence");
  assert.equal(confluenceRiskScale(0, c), 1);
  assert.equal(confluenceRiskScale(1, null), 1);
  assert.ok(CONFLUENCE_RISK.against_scale > 0 && CONFLUENCE_RISK.against_scale < 1);
});

test("SW3-11 step 2: the decision engine imports the module (behind TECH_CONFLUENCE_MODE); the read path and the omega engine do not", () => {
  assert.match(readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8"), /from "\.\/technical-confluence\.mjs"/);
  for (const f of ["src/index.ts", "src/composite-witness.mjs", "src/omega-engine.mjs"]) {
    assert.ok(!readFileSync(new URL(`../${f}`, import.meta.url), "utf8").includes("technical-confluence"), `${f} must not import SW3 in step 2`);
  }
});

function r(v) { return Math.round(v * 1000) / 1000; }
