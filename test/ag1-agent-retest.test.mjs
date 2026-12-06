import test from "node:test";
import assert from "node:assert/strict";
import { AG1_NON_LIVE, plansWith, agentSeries, overruledOf } from "../scripts/studies/ag1/ag1-agent-retest.mjs";
import { AGENT_IDS } from "../src/strategy-agents.mjs";

test("AG1 study: the named non-live agents are agents; plansWith switches or drops one agent only", () => {
  for (const id of AG1_NON_LIVE) assert.ok(AGENT_IDS.includes(id), id);
  const plans = { long: { zone_pullback: { status: "live", entry: 1 }, range_fade: { status: "shadow", entry: 2 } }, short: { range_fade: { status: "shadow", entry: 3 } } };
  const on = plansWith(plans, "range_fade", { status: "live" });
  assert.equal(on.long.range_fade.status, "live");
  assert.equal(on.short.range_fade.status, "live");
  assert.equal(on.long.zone_pullback.status, "live");
  assert.equal(on.long.range_fade.plan.entry, 2, "the plan itself is untouched");
  const off = plansWith(plans, "range_fade", { drop: true });
  assert.deepEqual(Object.keys(off.long), ["zone_pullback"]);
  assert.deepEqual(off.short, {});
  assert.equal(plansWith(plans, null).long.range_fade.status, "shadow", "no id: the recorded statuses");
});

test("AG1 study: an agent's series is its live resolved setups in resolved order; the overrule rows keep the council's fields", () => {
  const s = [
    { agent: "range_fade", source: "live", control_r: 1, resolved_ms: 30, opened_ms: 1 },
    { agent: "range_fade", source: "shadow", control_r: -1, resolved_ms: 10, opened_ms: 2 },
    { agent: "range_fade", source: "live", control_r: -0.5, resolved_ms: 20, opened_ms: 3 },
    { agent: "orb_breakout", source: "live", control_r: 2, resolved_ms: 5, opened_ms: 4 },
    { agent: "range_fade", source: "live", control_r: null, resolved_ms: 40, opened_ms: 5 }
  ];
  assert.deepEqual(agentSeries(s, "range_fade").map((x) => x.r), [-0.5, 1]);
  assert.deepEqual(agentSeries(s, "range_fade", { until: 25 }).map((x) => x.r), [-0.5]);
  assert.deepEqual(overruledOf([{ decision_key: "k", overruled: { by: "strategy_agents", wanted: "BUY" }, strategy_execution: 1, selection: { candidates: [{ id: "a", eligible: true }] } }]),
    [{ k: "k", by: "strategy_agents", wanted: "BUY", se: 1, cand: [{ id: "a", eligible: true }] }]);
});
