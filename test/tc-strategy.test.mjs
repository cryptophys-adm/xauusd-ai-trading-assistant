// SW3 consumer 3b-2, the Strategy (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 2; src/tc-strategy.mjs):
// TC_STRATEGY_MODE. off computes nothing; record stamps decision.strategy_confluence (price-free) and changes nothing (the
// pick, the candidates and the trade are off's); on scores with the fourth term and trades the placed plan, and restarts
// the mode evidence. Hand-built round numbers only; no market price.
import test from "node:test";
import assert from "node:assert/strict";
import * as tst from "../src/tc-strategy.mjs";
import * as de from "../src/decision-engine.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { loadedOf, TIGHT_ZONES, NOW } from "./support/nexus-gating-seed.mjs";

const C = (low, high, dir, n, m = 0) => ({ low, high, dir, n, m, parts_with: [], parts_against: [], members: [] });
// ATR 10. A bullish cluster 99-101 (n 3) and a bearish one 110-112 (n 2) ahead of a long.
const CLUSTERS = [C(99, 101, 1, 3), C(110, 112, -1, 2)];
const planA = { entry: 100, stop: 95, tp1: 115, tp2: 125, risk: 5, rrr: { tp1: 3, tp2: 5 }, at_level: true };
const planB = { entry: 104, stop: 99, tp1: 119, tp2: null, risk: 5, rrr: { tp1: 3 }, at_level: true };

test("TST-1 the rule: the entry cluster, the four-term confluence, the placement (SL beyond the cluster within 0.25 ATR, TP1 at the first opposing cluster), the R moves", () => {
  assert.equal(tst.tcStrategyMode({}), "off");
  assert.equal(tst.tcStrategyMode({ TC_STRATEGY_MODE: " On " }), "on");
  assert.equal(tst.entryCluster(planA, 1, CLUSTERS).n, 3);
  assert.equal(tst.entryCluster(planA, -1, CLUSTERS), null, "a cluster against the side is no entry cluster");
  assert.equal(tst.entryCluster(planB, 1, CLUSTERS), null);
  assert.equal(tst.confluenceWithCluster(0.6, true), 0.7);
  assert.equal(tst.confluenceWithCluster(0.6, false), 0.45);
  const a = tst.placePlan(planA, 1, CLUSTERS, { atr: 10 });
  assert.deepEqual([a.plan.stop, a.plan.tp1, a.plan.risk, a.plan.rrr.tp1, a.plan.rrr.tp2, a.sl_r, a.tp1_r], [98, 110, 2, 5, 12.5, 0.6, -1]);
  assert.equal(planA.stop, 95, "the input is not mutated");
  // The SL would sit more than 0.25 ATR beyond the agent's own: it stays; TP1 still caps.
  const t = tst.placePlan(planA, 1, [C(90, 101, 1, 3), C(110, 112, -1, 2)], { atr: 10 });
  assert.deepEqual([t.plan.stop, t.sl_r, t.plan.tp1], [95, null, 110], "89 would be 0.6 ATR wider than the agent's 95, more than 0.25");
  // Nothing to move: the same plan object.
  const far = { entry: 200, stop: 195, tp1: 205, rrr: { tp1: 1 } };
  assert.equal(tst.placePlan(far, 1, CLUSTERS, { atr: 10 }).plan, far);
  // A short mirrors it.
  const s = tst.placePlan({ entry: 111, stop: 116, tp1: 95, rrr: { tp1: 3.2 } }, -1, [C(110, 112, -1, 2), C(99, 101, 1, 3)], { atr: 10 });
  assert.deepEqual([s.plan.stop, s.plan.tp1], [113, 101]);
});

// The strategy arm's pick: B wins on confidence without the term; with it A (its entry in the bullish cluster) wins, and
// B's capped TP1 no longer pays 1.5R, so B is skipped.
const pickWith = (tc) => de.pickStrategy({
  side: "long", speakers: [{ id: "agent_a", voice: 1 }, { id: "agent_b", voice: 1 }], plans: { agent_a: { plan: planA }, agent_b: { plan: planB } },
  agentConfidence: { agent_a: { long: 0.6 }, agent_b: { long: 0.62 } }, quorum: { long_share: 0.7 }, strategy: { direction: "LONG", alignment: 0.5 },
  stance: "BUY", opts: { minRrr: 1.5 }, ...(tc ? { tc } : {})
});

test("TST-2 pickStrategy: record stamps both picks and the moves and changes nothing; on picks with the term and trades the placed plan", () => {
  const off = pickWith(null), rec = pickWith({ mode: "record", clusters: CLUSTERS, atr: 10 }), on = pickWith({ mode: "on", clusters: CLUSTERS, atr: 10 });
  assert.equal(off.agent, "agent_b");
  assert.equal("strategy_confluence" in off, false);
  const { strategy_confluence: sc, ...recRest } = rec;
  assert.deepEqual(recRest, off, "record: the pick, the candidates and the trade are off's");
  assert.deepEqual([sc.mode, sc.side, sc.clusters_n, sc.pick_without, sc.pick_with], ["record", "long", 2, "agent_b", "agent_a"]);
  const a = sc.candidates.find((c) => c.id === "agent_a"), b = sc.candidates.find((c) => c.id === "agent_b");
  assert.deepEqual([a.inside, a.n, a.confluence_without, a.confluence_with, a.score_without, a.score_with, a.sl_r, a.tp1_r, a.rrr_tp1_with], [true, 3, 0.73, 0.8, 0.44, 0.48, 0.6, -1, 5]);
  assert.deepEqual([b.inside, b.score_with, b.tp1_r, b.rrr_tp1_with], [false, 0.34, -1.8, 1.2]);
  assert.doesNotMatch(JSON.stringify(sc), /"(entry|stop|tp1|tp2|low|high|price)"\s*:/, "price-free");
  assert.deepEqual([on.agent, on.trade.stop, on.trade.tp, on.trade.rrr], ["agent_a", 98, 110, 5], "on: A with its placed plan");
  assert.equal(on.candidates.find((c) => c.id === "agent_b").eligible, false, "B's capped TP1 pays 1.2R < 1.5R: skipped");
  assert.equal(on.strategy_confluence.mode, "on");
});

test("TST-2b the confluence pass never breaks the pick: a failing pass leaves off's pick under record and under on, and the stamp says failed", () => {
  // Clusters whose read throws inside the pass (a getter), as any unforeseen shape would.
  const bad = [{ get low() { throw new Error("boom"); }, high: 101, dir: 1, n: 3, m: 0 }];
  const off = pickWith(null);
  for (const mode of ["record", "on"]) {
    const { strategy_confluence: sc, ...rest } = pickWith({ mode, clusters: bad, atr: 10 });
    assert.deepEqual(rest, off, `${mode}: the pick, the candidates and the trade are off's`);
    assert.deepEqual([sc.mode, sc.side, sc.status], [mode, "long", "failed"]);
    assert.equal("candidates" in sc, false);
  }
});

test("TST-3 the engine: off carries no clusters; record keeps the assessment as off's (the clusters ride on a symbol, never in JSON); the record hoists the stamp; on restarts the evidence", () => {
  const loaded = loadedOf(TIGHT_ZONES);
  const ENV = { GLOBAL_DECISION_WEIGHTED: "true" };
  const off = de.assess(loaded, { now: NOW, env: ENV }), rec = de.assess(loaded, { now: NOW, env: { ...ENV, TC_STRATEGY_MODE: "record" } });
  assert.equal(off.guards[tst.TC_STRATEGY_CTX], undefined);
  assert.equal(rec.guards[tst.TC_STRATEGY_CTX].mode, "record");
  assert.ok(Array.isArray(rec.guards[tst.TC_STRATEGY_CTX].clusters));
  assert.equal(JSON.stringify(rec), JSON.stringify(off), "record: the assessment as off's in JSON");
  assert.equal(de.strategyClustersOf({ strategy: loaded.strategy, env: {} }), null);
  const shadow = de.assess(loaded, { now: NOW, env: { ...ENV, TC_STRATEGY_MODE: "record" }, witnesses: { cards: off.cards, quorum: off.quorum, market: off.market } });
  assert.equal(shadow.guards[tst.TC_STRATEGY_CTX], undefined, "a shadow pass under record carries no clusters");
  assert.equal(ruleVersionOf({ TC_STRATEGY_MODE: "record" }), ruleVersionOf({}));
  assert.match(ruleVersionOf({ TC_STRATEGY_MODE: "on" }), /\+tc_strategy@v1\+witness_rule@sw2$/);
  // The record builder: the stamp leaves the selection for decision.strategy_confluence.
  const record = de.buildDecisionRecord({ key: "k", barClose: "2026-12-02T08:45:00.000Z", loaded, assessment: rec, now: NOW, env: { ...ENV, TC_STRATEGY_MODE: "record" } });
  assert.equal(record.selection?.strategy_confluence, undefined);
});
