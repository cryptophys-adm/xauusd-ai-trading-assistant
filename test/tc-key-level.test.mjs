// SW3 consumer 3b-1, the Key Level Agent (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 1; src/tc-key-level.mjs):
// TC_KEY_LEVEL_MODE. off computes nothing; record stamps decision.key_levels_confluence (price-free) and changes nothing:
// the decision, the plans and the guards are off's; on ranks the zones in a confluence of n >= 2 first and adds a candidate
// level for a cluster no zone covers, and restarts the mode evidence. Hand-built round numbers only; no market price.
import test from "node:test";
import assert from "node:assert/strict";
import * as tkl from "../src/tc-key-level.mjs";
import * as de from "../src/decision-engine.mjs";
import { zoneId } from "../src/technical-exclusions.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { loadedOf, TIGHT_ZONES, NOW, CLOSE } from "./support/nexus-gating-seed.mjs";

const Z = (low, high, role = "support") => ({ low, high, price: (low + high) / 2, role, candidate: true, label: `z${low}` });
const C = (low, high, dir, n, m = 0, parts_with = ["harmonics", "patterns"].slice(0, n)) => ({ low, high, dir, n, m, parts_with, parts_against: [], members: [] });

test("TKL-1 the rule: each zone's confluence, the n >= 2 zones first under on (stable), an uncovered n >= 2 cluster added; record keeps the reading", () => {
  assert.equal(tkl.tcKeyLevelMode({}), "off");
  assert.equal(tkl.tcKeyLevelMode({ TC_KEY_LEVEL_MODE: " ON " }), "on");
  const a = Z(90, 92), b = Z(100, 102), c = Z(110, 112, "resistance");
  const kl = { zones: [a, b, c], patterns: [] };
  const clusters = [C(99, 101, 1, 3, 0, ["harmonics", "patterns", "zones"]), C(109, 111, -1, 1, 0, ["zones"]), C(120, 121, -1, 2)];
  assert.deepEqual(tkl.zoneConfluence(b, clusters), { n: 3, m: 0, dir: 1, parts_with: ["harmonics", "patterns", "zones"] });
  assert.equal(tkl.zoneConfluence(a, clusters), null);
  const rec = tkl.keyLevelsWithConfluence(kl, clusters, { mode: "record", price: 105, atr: 2 });
  assert.equal(rec.key_levels, kl, "record: the reading is the same object");
  assert.deepEqual(rec.record.zones.map((x) => [x.id, x.n, x.dir]), [[zoneId(b), 3, 1], [zoneId(c), 1, -1]]);
  assert.deepEqual(rec.record.first, [zoneId(b)], "only n >= 2 ranks first");
  assert.deepEqual(rec.record.added, [{ n: 2, m: 0, dir: -1, parts_with: ["harmonics", "patterns"], width_atr: 0.5, distance_atr: 7.5 }]);
  assert.doesNotMatch(JSON.stringify(rec.record), /"(low|high|price)"\s*:/, "price-free");
  const on = tkl.keyLevelsWithConfluence(kl, clusters, { mode: "on", price: 105, atr: 2 }).key_levels;
  assert.deepEqual(on.zones.map((z) => z.label ?? z.source), [b.label, a.label, c.label, "confluence"]);
  assert.deepEqual([on.zones[3].role, on.zones[3].candidate, on.zones[3].low, on.zones[3].high], ["resistance", true, 120, 121]);
  assert.deepEqual(on.zones[0].confluence.n, 3);
  assert.equal(kl.zones.length, 3, "the input is not mutated");
  // No cluster: nothing ranks, nothing is added.
  assert.deepEqual(tkl.keyLevelsWithConfluence(kl, [], { mode: "on" }).record, { version: tkl.TC_KEY_LEVEL_VERSION, mode: "on", status: "no_cluster", zones: [], first: [], added: [] });
});

// The gating seed's real engine input, with hand-built Technical parts: a bullish cluster on the 3990-3997 support zone
// (harmonics and patterns with it, the zone's own part against: n = 2, m = 1) and a bearish one at 4020-4022 that no zone covers (harmonics, patterns: n = 2).
const part = (name, lean, anchors) => ({ lean, at: new Date(NOW).toISOString(), reason: name, tf: ["1H"], refs: [], anchors });
const technical = {
  harmonics: part("harmonics", 0.2, [{ part: "harmonics", tf: "4H", id: "4H:gartley", dir: 1, low: 3992, high: 3995 }, { part: "harmonics", tf: "1H", id: "1H:bat", dir: -1, low: 4020, high: 4022 }]),
  patterns: part("patterns", 0.1, [{ part: "patterns", tf: "1H", id: "double_bottom", dir: 1, low: 3994, high: 3994 }, { part: "patterns", tf: "15m", id: "double_top", dir: -1, low: 4021, high: 4021 }])
};
const loaded = () => ({ ...loadedOf(TIGHT_ZONES), technical });
const ENV = { GLOBAL_DECISION_WEIGHTED: "true" };
const assessWith = (mode) => de.assess(loaded(), { now: NOW, env: { ...ENV, ...(mode ? { TC_KEY_LEVEL_MODE: mode } : {}) } });
const without = ({ key_levels_confluence, ...a }) => JSON.parse(JSON.stringify(a));

test("TKL-2 off computes nothing; record stamps the zones' confluence and changes nothing: the cards, the quorum, the guards and the plans are off's", () => {
  const off = assessWith(undefined), rec = assessWith("record");
  assert.equal("key_levels_confluence" in off, false);
  assert.equal("key_levels_confluence" in assessWith("off"), false);
  const r = rec.key_levels_confluence;
  assert.deepEqual([r.mode, r.status, r.first, r.added.map((x) => [x.n, x.dir, x.parts_with])], ["record", "ok", [zoneId(TIGHT_ZONES[0])], [[2, -1, ["harmonics", "patterns"]]]]);
  assert.deepEqual(r.zones.find((x) => x.id === zoneId(TIGHT_ZONES[0])), { id: zoneId(TIGHT_ZONES[0]), n: 2, m: 1, dir: 1, parts_with: ["harmonics", "patterns"] }, "the seed zone reads as resistance at the price: the zones part votes against");
  assert.deepEqual(without(rec), without(off), "everything else as off");
  // The record carries the stamp, price-free, and is otherwise off's.
  const recordOf = (a, mode) => de.buildDecisionRecord({ key: "k", barClose: CLOSE, loaded: loaded(), assessment: a, now: NOW, env: { ...ENV, ...(mode ? { TC_KEY_LEVEL_MODE: mode } : {}) } });
  const dr = recordOf(rec, "record"), d0 = recordOf(off, undefined);
  assert.deepEqual(dr.key_levels_confluence, r);
  assert.doesNotMatch(JSON.stringify(dr.key_levels_confluence), /"(low|high|price|entry|stop)"\s*:/);
  const { key_levels_confluence, ...rest } = dr;
  assert.deepEqual(JSON.parse(JSON.stringify(rest)), JSON.parse(JSON.stringify(d0)), "the record as off's");
  assert.equal(ruleVersionOf({ TC_KEY_LEVEL_MODE: "record" }), ruleVersionOf({}), "no mode-evidence restart under record");
});

test("TKL-3 on: the plans read the ranked set (the confluence zone first, the uncovered cluster a candidate level); the evidence restarts", () => {
  const off = loaded().strategy;
  const at = de.keyLevelsConfluenceAt(loaded(), off, { env: { TC_KEY_LEVEL_MODE: "on" }, now: NOW });
  const zs = at.strategy.key_levels.zones;
  assert.equal(zs[0].label, TIGHT_ZONES[0].label, "the zone in the n = 2 cluster first");
  assert.deepEqual(zs.map((z) => z.label ?? z.source).slice(1, TIGHT_ZONES.length), TIGHT_ZONES.slice(1).map((z) => z.label), "the others in the agent's order");
  assert.deepEqual([zs.at(-1).source, zs.at(-1).role, zs.at(-1).candidate, zs.at(-1).low, zs.at(-1).high], ["confluence", "resistance", true, 4020, 4022]);
  assert.equal(off.key_levels.zones.length, TIGHT_ZONES.length, "the loaded strategy is not mutated");
  assert.equal(de.keyLevelsConfluenceAt(loaded(), off, { env: { TC_KEY_LEVEL_MODE: "record" }, now: NOW }).strategy, off, "record: the same strategy object");
  assert.equal(de.keyLevelsConfluenceAt(loaded(), off, { env: {}, now: NOW }).record, null);
  const on = assessWith("on");
  assert.equal(on.key_levels_confluence.mode, "on");
  assert.match(ruleVersionOf({ TC_KEY_LEVEL_MODE: "on" }), /\+tc_key_level@v1\+witness_rule@sw2$/);
  // A failure inside falls back to the strategy as it is.
  assert.deepEqual(de.keyLevelsConfluenceAt({ technical: { harmonics: { anchors: [{ part: "harmonics", dir: 1, low: "x", high: null }] } } }, { key_levels: null, atr_h1: 10, price: 4000 }, { env: { TC_KEY_LEVEL_MODE: "on" }, now: NOW }).record.status, "no_cluster");
});

test("TKL-4 the cost is paid once: the live reading reuses the exclusion-free one's harmonics, AMD and liquidity, and is what it was; shadow passes stamp nothing under record", () => {
  const l = loadedOf(TIGHT_ZONES);
  const inputs = { ...l.inputs, m15Bars: Array.from({ length: 60 }, (_, i) => ({ open_time: new Date(NOW - (61 - i) * 900_000).toISOString(), close_time: new Date(NOW - (60 - i) * 900_000).toISOString(), open: 4000 + (i % 7), high: 4004 + (i % 7), low: 3996 + (i % 5), close: 4001 + (i % 6) })) };
  const strat = l.strategy;
  const exclusions = { patterns: new Map(), structure: new Map(), zones: new Map(), session: [] };
  const base = de.technicalReadings({ inputs, strategy: strat, now: NOW, exclusions: null });
  assert.deepEqual(de.technicalReadings({ inputs, strategy: strat, now: NOW, exclusions, base }), de.technicalReadings({ inputs, strategy: strat, now: NOW, exclusions }), "the shared reading equals the one made from scratch");
  const loadedB = { ...l, inputs };
  const off = de.assess(loadedB, { now: NOW, env: ENV }), rec = de.assess(loadedB, { now: NOW, env: { ...ENV, TC_KEY_LEVEL_MODE: "record" } });
  assert.deepEqual(without(rec), without(off), "the live pass under record, without loaded.technical, as off");
  const shadow = de.assess(loadedB, { now: NOW, env: { ...ENV, TC_KEY_LEVEL_MODE: "record" }, witnesses: { cards: off.cards, quorum: off.quorum, market: off.market } });
  assert.equal("key_levels_confluence" in shadow, false, "a shadow pass under record computes nothing");
});

test("TKL-5 under on the live reading borrows the base reading's AMD part: its inputs read nothing the ranking changes (the direction and the 1H ATR, never the key zones)", async () => {
  const { amdInputsOf } = await import("../src/amd-inputs.mjs");
  const l = loadedOf(TIGHT_ZONES);
  const ranked = de.keyLevelsConfluenceAt({ ...l, technical }, l.strategy, { env: { TC_KEY_LEVEL_MODE: "on" }, now: NOW }).strategy;
  assert.notDeepEqual(ranked.key_levels, l.strategy.key_levels, "the ranking changed the key zones");
  assert.deepEqual(amdInputsOf({ strategy: ranked, now: NOW }), amdInputsOf({ strategy: l.strategy, now: NOW }));
  assert.deepEqual([ranked.direction, ranked.atr_h1], [l.strategy.direction, l.strategy.atr_h1], "analyzeAmd's strategy inputs");
});
