// SW2 addendum 5, the no-dualism rule (owner 2026-12-06: "batal, jangan dikeluarkan"; one object, one vote): the objects
// the speaking live strategy agents trade vote there, and the matching Technical part leaves them out, keeping them in its
// refs marked `excluded_by`. Shadow agents exclude nothing. Pure; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import { patternsPart, structurePart } from "../src/technical-parts.mjs";
import { zoneId, planSourceRefs, speakingSourceRefs, exclusionsOf, singleExclusion, excludeWhole, entryZone } from "../src/technical-exclusions.mjs";
import { agentsConsensus } from "../src/strategy-agents.mjs";
import { votedElsewhere, partOf } from "../src/composite-witness.mjs";

const LIVE = JSON.parse(readFileSync(new URL("./fixtures/witness-state-live-2026-12-04.json", import.meta.url), "utf8")).active;
const NOW = Date.parse("2026-12-02T14:00:00Z");
const PATTERNS = [
  { tf: "15", id: "double_bottom", status: "confirmed", direction: 1 },
  { tf: "60", id: "rectangle", status: "forming", direction: 1 },
  { tf: "240", id: "head_shoulders", status: "confirmed", direction: -1 }
];
const plan = (extra = {}) => ({ entry: 1, stop: 0, tp1: 2, tp2: 3, at_level: true, rrr: { tp1: 1, tp2: 2 }, ...extra });

test("EX-1 exclusion by id: the pattern a speaking pattern agent trades leaves the patterns part, the rest votes", () => {
  const all = patternsPart(PATTERNS, NOW);
  const ex = exclusionsOf([{ view: "patterns", tf: "15m", id: "double_bottom", agent: "pattern_peaks", dir: 1 }]);
  const cut = patternsPart(PATTERNS, NOW, { exclude: ex.patterns });
  assert.equal(all.tf_leans["15m"], 1);
  assert.equal(cut.tf_leans["15m"], undefined, "the 15m TF had only that pattern");
  assert.equal(cut.lean, Math.round((all.lean - 0.15) * 100) / 100, "its 0.15 share of the lean leaves");
  // Another id on the same chart, or the same id on another chart, is not excluded.
  assert.equal(patternsPart(PATTERNS, NOW, { exclude: exclusionsOf([{ view: "patterns", tf: "1H", id: "double_bottom", agent: "pattern_peaks" }]).patterns }).lean, all.lean);
});

test("EX-2 an excluded object stays drawn and marked; a part with every object excluded is voted_elsewhere and does not count", () => {
  const ex = exclusionsOf([{ view: "patterns", tf: "15m", id: "double_bottom", agent: "pattern_peaks", dir: 1 }]);
  const cut = patternsPart(PATTERNS, NOW, { exclude: ex.patterns });
  assert.deepEqual(cut.refs[0], { view: "patterns", tf: "15m", id: "double_bottom", status: "confirmed", lean: 1, excluded_by: "pattern_peaks" }, "marked refs come first");
  assert.equal(cut.refs.filter((r) => !r.excluded_by).length, 2);
  const only = patternsPart([PATTERNS[0]], NOW, { exclude: ex.patterns });
  assert.deepEqual([only.lean, only.voted_elsewhere, only.refs.length], [null, "pattern_peaks", 1]);
  const p = votedElsewhere(partOf("TECH_PATTERNS", 0.01, { lean: null, refs: only.refs }), "pattern_peaks");
  assert.deepEqual([p.status, p.counts, p.weight, p.voted_elsewhere, p.refs[0].excluded_by], ["voted_elsewhere", false, 0, "pattern_peaks", "pattern_peaks"]);
  // A single-object part (the sweep, the distribution): the object marked, the lean gone.
  const liq = { lean: 1, at: null, reason: "A reclaimed sell-side sweep.", tf: ["1m"], refs: [{ view: "liquidity", sweep_time: "2026-12-02T13:50:00.000Z", lean: 1 }] };
  const by = singleExclusion("liquidity", liq, exclusionsOf([{ view: "liquidity", dir: 1, agent: "sweep_reversal" }]));
  assert.equal(by, "sweep_reversal");
  assert.equal(singleExclusion("liquidity", liq, exclusionsOf([{ view: "liquidity", dir: -1, agent: "sweep_reversal" }])), null, "the other side's sweep is another object");
  const w = excludeWhole(liq, by, "liquidity");
  assert.deepEqual([w.lean, w.voted_elsewhere, w.refs[0].excluded_by, w.refs[0].sweep_time], [null, "sweep_reversal", "sweep_reversal", liq.refs[0].sweep_time]);
});

test("EX-3 an agent that is not live (suspended, AG1) excludes nothing: only the consensus's speakers (live, their setup, passing) do", () => {
  const src = [{ view: "patterns", tf: "15m", id: "double_bottom" }];
  for (const status of ["suspended", "off", "shadow"]) {
    const plans = { long: { pattern_peaks: { status, plan: plan({ source_refs: src }) } }, short: {} };
    assert.deepEqual(speakingSourceRefs(plans, agentsConsensus(plans, {})), [], status);
  }
  const plans = { long: { pattern_peaks: { status: "suspended", plan: plan({ source_refs: src }) } }, short: {} };
  // Even a consensus naming it (it never does) excludes nothing for a plan that is not live.
  assert.deepEqual(speakingSourceRefs(plans, { long: [{ id: "pattern_peaks" }] }), []);
  const live = { long: { pattern_peaks: { status: "live", plan: plan({ source_refs: src }) } }, short: {} };
  assert.deepEqual(speakingSourceRefs(live, agentsConsensus(live, {})), [{ view: "patterns", tf: "15m", id: "double_bottom", agent: "pattern_peaks", dir: 1 }]);
  // A live plan failing the guardrail does not speak: nothing excluded.
  assert.deepEqual(speakingSourceRefs(live, agentsConsensus(live, { passes: () => false })), []);
});

test("EX-4 no double count: a pattern both a fit plan and a Technical ref votes once, through the agent", () => {
  const live = { long: { pattern_peaks: { status: "live", plan: plan({ pattern: "double_bottom", chart: "15m" }) } }, short: {} };
  live.long.pattern_peaks.plan.source_refs = planSourceRefs("pattern_peaks", live.long.pattern_peaks.plan);
  const c = agentsConsensus(live, {});
  assert.equal(c.lean > 0, true, "the agent's vote");
  const ex = exclusionsOf(speakingSourceRefs(live, c));
  const part = patternsPart(PATTERNS, NOW, { exclude: ex.patterns });
  const counted = part.refs.filter((r) => !r.excluded_by && r.id === "double_bottom" && r.tf === "15m");
  assert.deepEqual(counted, [], "the pattern does not count again in the Technical card");
  assert.equal(part.refs.find((r) => r.id === "double_bottom").excluded_by, "pattern_peaks");
});

test("EX-5 the plans' source refs: ids only, from the agent or the plan's fields; never a price", () => {
  const zones = [{ low: 99, high: 100, role: "support", candidate: true, label: "round 100" }, { low: 104, high: 105, role: "resistance", candidate: true, label: "PDH" }];
  assert.deepEqual(planSourceRefs("pattern_lines", plan({ pattern: "rectangle", chart: "1H" })), [{ view: "patterns", tf: "1H", id: "rectangle" }]);
  assert.deepEqual(planSourceRefs("pattern_inside", plan({ pattern: "rectangle", chart: "15m" })), [{ view: "patterns", tf: "15m", id: "rectangle" }]);
  assert.deepEqual(planSourceRefs("orb_breakout", plan({ pattern: "orb_new_york" }), { now: NOW }), [{ view: "orb", session: "new_york", date: "2026-12-02" }]);
  assert.deepEqual(planSourceRefs("amd_distribution", plan(), { dir: -1 }), [{ view: "amd", phase: "DISTRIBUTION", dir: -1 }]);
  assert.deepEqual(planSourceRefs("zone_pullback", plan({ entry: 99.5 }), { zones }), [{ view: "zones", id: zoneId(zones[0]) }]);
  assert.deepEqual(planSourceRefs("zone_pullback", plan({ entry: 102 }), { zones, atr: 1 }), [], "no zone within half an ATR");
  assert.equal(entryZone(zones, 100.4, 1), zones[0]);
  assert.deepEqual(planSourceRefs("range_fade", plan()), [], "a range, not a key zone");
  assert.deepEqual(planSourceRefs("sweep_reversal", plan({ source_refs: [{ view: "liquidity", dir: 1 }] })), [{ view: "liquidity", dir: 1 }]);
  assert.match(zoneId(zones[0]), /^z[0-9a-f]{8}$/);
  assert.doesNotMatch(JSON.stringify(zones.map(zoneId)), /99|100|104|105/);
});

test("EX-6 the merged zones & key levels part: a zone a speaking agent trades leaves the lean; the next zone decides; the part's refs", () => {
  const zones = [{ low: 99, high: 100, role: "support", candidate: true }, { low: 96, high: 97, role: "support", candidate: true }, { low: 104, high: 105, role: "resistance", candidate: true }];
  const all = de.keyLevelsLean({ price: 100.5, zones, atrH1: 2 });
  assert.deepEqual(all.refs, [{ view: "zones", id: zoneId(zones[0]), role: "support" }, { view: "zones", id: zoneId(zones[2]), role: "resistance" }]);
  const cut = de.keyLevelsLean({ price: 100.5, zones, atrH1: 2, exclude: new Map([[zoneId(zones[0]), "zone_pullback"]]) });
  assert.ok(cut.lean < all.lean, "the support under price now is the farther one");
  assert.deepEqual(cut.refs[0], { view: "zones", id: zoneId(zones[0]), role: "support", excluded_by: "zone_pullback" });
  assert.deepEqual(cut.refs.slice(1).map((r) => r.id), [zoneId(zones[1]), zoneId(zones[2])]);
  const lone = de.keyLevelsLean({ price: 100.5, zones: [zones[0]], atrH1: 2, exclude: new Map([[zoneId(zones[0]), "breakout_retest"]]) });
  assert.deepEqual([lone.lean, lone.voted_elsewhere], [null, "breakout_retest"]);
  // In the card: the zones part on the KEY_LEVELS key (3.69 + 1.00 in the live set's fold), voted_elsewhere when its only zone votes via an agent.
  const card = (kl) => de.witnessCards({ global: { timeframes: [] }, strategy: null, context: { now: NOW, independent: { key_levels: kl, trend_tf: { lean: 0.5, summary: "up" } } }, env: { GLOBAL_DECISION_WEIGHTED: "true", DYNAMIC_WITNESS_WEIGHTS: LIVE } }).find((c) => c.key === "TECHNICAL");
  assert.equal(card(all).parts.zones.status, "fresh");
  assert.deepEqual(card(all).parts.zones.refs, all.refs);
  const z = card(lone).parts.zones;
  assert.deepEqual([z.status, z.counts, z.voted_elsewhere, z.refs[0].excluded_by], ["voted_elsewhere", false, "breakout_retest", "breakout_retest"]);
});

test("EX-7 structure and session: the 15m break a speaking breakout_retest trades and the opening range a speaking orb_breakout broke", () => {
  // Structure: an exclusion map keyed by chart and side; a break of the other side or the other chart stays.
  const ex = exclusionsOf([{ view: "structure", tf: "15m", dir: 1, agent: "breakout_retest" }]);
  assert.deepEqual([...ex.structure.entries()], [["15m|1", "breakout_retest"]]);
  assert.equal(structurePart(null, NOW, { exclude: ex.structure }), null);
  // Session: matched by session and date.
  const sx = exclusionsOf([{ view: "orb", session: "new_york", date: "2026-12-02", agent: "orb_breakout", dir: 1 }]);
  assert.equal(singleExclusion("session", { lean: 0.5, ref: { view: "orb", session: "new_york", date: "2026-12-02" } }, sx), "orb_breakout");
  assert.equal(singleExclusion("session", { lean: 0.5, ref: { view: "orb", session: "london", date: "2026-12-02" } }, sx), null);
  assert.equal(singleExclusion("amd", { lean: -1 }, exclusionsOf([{ view: "amd", dir: -1, agent: "amd_distribution" }])), "amd_distribution");
});
