import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeAmd, amdMode, amdReading } from "../src/amd-analyzer.mjs";
import { STRATEGY_AGENTS, agentContext, agentPlans, agentStatuses } from "../src/strategy-agents.mjs";
import { agentData } from "../src/war-room.mjs";

const M15_MS = 15 * 60_000;
const bar = (idx, o, h, l, c) => ({
  open_time: new Date(Date.parse("2026-11-16T00:00:00Z") + idx * M15_MS).toISOString(),
  open: o, high: h, low: l, close: c
});

function buildAccumulationBars(count = 40, base = 2650) {
  return Array.from({ length: count }, (_, i) => {
    if (i === 36) return bar(i, base - 0.5, base + 2.3, base - 1.2, base + 0.5);
    if (i === 37) return bar(i, base + 0.5, base + 1.2, base - 2.3, base - 0.5);
    const up = i % 2 === 0;
    return up ? bar(i, base - 0.5, base + 2.0, base - 1.5, base + 0.5) : bar(i, base + 0.5, base + 1.5, base - 2.0, base - 0.5);
  });
}

test("amdMode reads on, record, off and defaults to off when unset or invalid", () => {
  assert.equal(amdMode(undefined), "off");
  assert.equal(amdMode({}), "off");
  assert.equal(amdMode({ AMD_MODE: "" }), "off");
  assert.equal(amdMode({ AMD_MODE: "bogus" }), "off");
  assert.equal(amdMode({ AMD_MODE: "RECORD" }), "record");
  assert.equal(amdMode({ AMD_MODE: " on " }), "on");
  assert.equal(amdMode({ AMD_MODE: "off" }), "off");
});

test("amd_distribution agent stays shadow under wrangler config and builds plans only on confirmed DISTRIBUTION", () => {
  const wranglerRaw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const liveMatch = wranglerRaw.match(/"STRATEGY_AGENTS_LIVE"\s*:\s*"([^"]*)"/);
  assert.ok(liveMatch);
  const statuses = agentStatuses({ STRATEGY_AGENTS_LIVE: liveMatch[1], STRATEGY_AGENTS_MODE: "on" });
  assert.equal(statuses.amd_distribution, "suspended");
  assert.ok(STRATEGY_AGENTS.some((a) => a.id === "amd_distribution"));

  const accBars = buildAccumulationBars(40, 2650);
  const distBars = [
    ...accBars,
    bar(40, 2649.0, 2649.2, 2645.5, 2648.8),
    bar(41, 2649.0, 2653.0, 2649.0, 2652.8),
    bar(42, 2652.8, 2654.0, 2650.5, 2653.6)
  ];

  const amdAcc = analyzeAmd(accBars, { atr15: 4.0, atr1h: 8.0 });
  const accCtx = agentContext({
    strategy: { price: 2650.0, atr_h1: 8.0, key_levels: { zones: [{ low: 2668, high: 2672, label: "R1", major: true }] } },
    bars: accBars,
    amd: amdAcc
  });
  assert.equal(agentPlans(1, accCtx, statuses).amd_distribution, undefined);

  const amdDist = analyzeAmd(distBars, { atr15: 4.0, atr1h: 8.0, htfBias: "BULLISH", corroboration: { gmi_absorption: 1 } });
  const distCtx = agentContext({
    strategy: { price: 2651.0, atr_h1: 8.0, key_levels: { zones: [{ low: 2670, high: 2674, label: "R2", major: true }] } },
    bars: distBars,
    amd: amdDist
  });
  const longPlans = agentPlans(1, distCtx, statuses);
  const shortPlans = agentPlans(-1, distCtx, statuses);
  assert.ok(longPlans.amd_distribution);
  assert.equal(longPlans.amd_distribution.status, "suspended");
  assert.equal(longPlans.amd_distribution.plan.chart, "15m");
  assert.ok(longPlans.amd_distribution.plan.stop < longPlans.amd_distribution.plan.entry);
  assert.ok(longPlans.amd_distribution.plan.tp1 > longPlans.amd_distribution.plan.entry);
  assert.ok(longPlans.amd_distribution.plan.tp2 >= longPlans.amd_distribution.plan.tp1);
  assert.equal(shortPlans.amd_distribution, undefined);

  const summary = amdReading(amdDist);
  assert.doesNotMatch(JSON.stringify(summary), /"extreme_price"|"acc_high"|"acc_low"|"draw_target"|"fvg_box"/);

  // AMD_MODE "off" (the #731 review, P2): the decision engine hands no AMD state (amdState null), so the agent, still a
  // shadow agent, has no plan to record even on the same distribution bars.
  const offCtx = agentContext({
    strategy: { price: 2651.0, atr_h1: 8.0, key_levels: { zones: [{ low: 2670, high: 2674, label: "R2", major: true }] } },
    bars: distBars
  });
  assert.equal("amd" in offCtx, false);
  assert.equal(agentPlans(1, offCtx, statuses).amd_distribution, undefined, "no AMD plan without an AMD state");
  assert.match(readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8"), /const amdState = amdMode\(env\) !== "off"/, "the engine reads AMD only when the mode is not off");
});

test("the AMD summary reaches the Technical Analyst only when the room has one (AMD_MODE on; the #731 review, P2)", () => {
  const evidence = { m15: { candles: [{ t: 1 }] } };
  const summary = { state: "DISTRIBUTION", direction: 1, score: 0.7 };
  const desk = { available: false, reading: [] };
  assert.deepEqual(agentData("technical", { ...evidence, amd: summary }, null, null, desk).amd, summary);
  assert.equal("amd" in agentData("technical", evidence, null, null, desk), false, "off or record: the room never sets evidence.amd");
  assert.equal("amd" in agentData("risk", { ...evidence, amd: summary }, null, null, desk), false, "the Technical Analyst only");
  const room = readFileSync(new URL("../src/war-room.mjs", import.meta.url), "utf8");
  assert.match(room, /if \(amdMode\(env\) === "on"\) \{[\s\S]{0,200}evidence\.amd = amd;/, "evidence.amd is set only under AMD_MODE on");
});

test("amd_distribution_15r (owner 2026-12-01): amd_distribution's plan only when the draw target is at least 1.5R; shadow under wrangler config", () => {
  const wranglerRaw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const live = wranglerRaw.match(/"STRATEGY_AGENTS_LIVE"\s*:\s*"([^"]*)"/)[1];
  const statuses = agentStatuses({ STRATEGY_AGENTS_LIVE: live, STRATEGY_AGENTS_MODE: "on" });
  assert.equal(statuses.amd_distribution_15r, "suspended", "recorded, never picked");
  const base = STRATEGY_AGENTS.find((a) => a.id === "amd_distribution"), v = STRATEGY_AGENTS.find((a) => a.id === "amd_distribution_15r");
  const accBars = buildAccumulationBars(40, 2650);
  const distBars = [...accBars, bar(40, 2649.0, 2649.2, 2645.5, 2648.8), bar(41, 2649.0, 2653.0, 2649.0, 2652.8), bar(42, 2652.8, 2654.0, 2650.5, 2653.6)];
  const amd = analyzeAmd(distBars, { atr15: 4.0, atr1h: 8.0, htfBias: "BULLISH", corroboration: { gmi_absorption: 1 } });
  const ctxFor = (draw) => agentContext({ strategy: { price: 2651.0, atr_h1: 8.0, key_levels: { zones: [{ low: 2670, high: 2674, label: "R2", major: true }] } }, bars: distBars, amd: { ...amd, distribution: { ...amd.distribution, draw_target: draw } } });
  const p = (agent, ctx) => agent.plan(1, ctx);
  // a far draw target: the same plan as amd_distribution, under its own id
  const far = ctxFor(2700), bp = p(base, far), vp = p(v, far);
  assert.ok(bp && vp);
  assert.deepEqual([vp.entry, vp.stop, vp.tp1], [bp.entry, bp.stop, bp.tp1]);
  assert.ok((2700 - vp.entry) >= 1.5 * Math.abs(vp.entry - vp.stop));
  // a draw target between 1R and 1.5R: amd_distribution plans, the variant does not
  const risk = Math.abs(bp.entry - bp.stop);
  const mid = ctxFor(bp.entry + 1.2 * risk);
  assert.ok(p(base, mid), "amd_distribution still plans at 1.2R");
  assert.equal(p(v, mid), null, "the variant needs 1.5R");
  assert.equal(p(v, ctxFor(null)), null, "no draw target: no plan");
  // 1.5R is measured in the plan's own R (its floored risk, the R of its rrr)
  assert.ok(Math.abs(bp.risk - Math.abs(bp.entry - bp.stop)) < 0.02, "the returned stop already carries the floor");
  assert.equal(p(v, ctxFor(bp.entry + 1.49 * bp.risk)), null);
  assert.ok(p(v, ctxFor(bp.entry + 1.51 * bp.risk)));
});

test("amd_distribution_15r: recorded under strategy_plans and never picked; its resolved setups make its own learning record", async () => {
  const de = await import("../src/decision-engine.mjs");
  const { agentRecords, CONTROL_ARM } = await import("../src/plan-learning.mjs");
  const statuses = agentStatuses({ AMD_MODE: "record" });
  assert.equal(statuses.amd_distribution_15r, "suspended", "the default env");
  const accBars = buildAccumulationBars(40, 2650);
  const distBars = [...accBars, bar(40, 2649.0, 2649.2, 2645.5, 2648.8), bar(41, 2649.0, 2653.0, 2649.0, 2652.8), bar(42, 2652.8, 2654.0, 2650.5, 2653.6)];
  const amd = analyzeAmd(distBars, { atr15: 4.0, atr1h: 8.0, htfBias: "BULLISH", corroboration: { gmi_absorption: 1 } });
  const ctx = agentContext({ strategy: { price: 2651.0, atr_h1: 8.0, key_levels: { zones: [{ low: 2670, high: 2674, label: "R2", major: true }] } }, bars: distBars, amd: { ...amd, distribution: { ...amd.distribution, draw_target: 2700 } } });
  const guards = { long: { plans: agentPlans(1, ctx, statuses) }, short: { plans: {} } };
  const recorded = de.strategyPlansOf(guards);
  assert.equal(recorded.long.amd_distribution_15r.status, "suspended", "recorded under strategy_plans");
  assert.ok(!de.liveAgentPlans(guards.long).some(([id]) => id === "amd_distribution_15r"), "never a live plan, so never the trade");
  // learning: a resolved setup of each AMD agent lands in its own record
  const setup = (agent, r, s) => ({ agent, context: "trend", results: { [CONTROL_ARM]: { r, f: 1, s } } });
  const recs = agentRecords([setup("amd_distribution_15r", 1.5, "target"), setup("amd_distribution", -1, "stop"), setup("amd_distribution_15r", -1, "stop")]);
  assert.deepEqual(recs.map((a) => [a.agent, a.setups, a.mean_r]), [["amd_distribution", 1, -1], ["amd_distribution_15r", 2, 0.25]]);
  // a strong positive record never promotes it: only STRATEGY_AGENTS_LIVE does
  const strong = agentRecords(Array.from({ length: 40 }, () => setup("amd_distribution_15r", 2, "target")));
  assert.equal(strong[0].mean_r, 2);
  assert.equal(agentStatuses({ AMD_MODE: "record" }, { records: strong }).amd_distribution_15r, "suspended", "a positive record leaves it suspended (the pool's policy decides in on)");
  const withRecord = { long: { plans: agentPlans(1, ctx, agentStatuses({ AMD_MODE: "record" }, { records: strong })) }, short: { plans: {} } };
  assert.ok(!de.liveAgentPlans(withRecord.long).some(([id]) => id === "amd_distribution_15r"), "still never picked");
});
