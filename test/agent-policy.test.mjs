import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AGENT_POLICY_BOUNDS, AGENT_POLICY_KEY, AGENT_POLICY_KNOBS_KEY, AGENT_POLICY_EPOCH_MS, agentPolicyKnobs, agentPolicyKnobsFromPack,
  policyStep, policyStatuses, policyMoveLines, policySeries, agentPolicyStep, withAgentPolicy, policyView, agentPolicyMode
} from "../src/agent-policy.mjs";
import { AGENT_IDS, AGENT_STATUSES, DEFAULT_AGENT, agentStatuses, agentCatalog, rosterLines, agentRoster } from "../src/strategy-agents.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-14T00:00:00Z");
/** n setups of one agent, each `r`, opened from `from` one hour apart and resolved an hour later. */
const run = (agent, n, r, from) => Array.from({ length: n }, (_, i) => ({ agent, opened_ms: from + i * 3_600_000, resolved_ms: from + i * 3_600_000 + 3_600_000, r: typeof r === "function" ? r(i) : r }));
const env = (extra = {}) => ({ STRATEGY_AGENTS_LIVE: "sweep_reversal", ...extra });
const knobs = agentPolicyKnobs();
const noShadow = (statuses) => Object.values(statuses).every((s) => s !== "shadow" && ["live", "suspended", "off", null].includes(s));

test("AG1: no agent is shadow: every status is live, suspended or off", () => {
  assert.deepEqual(AGENT_STATUSES, ["live", "suspended", "off"]);
  for (const mode of ["record", "on", "off"]) {
    const st = agentStatuses(env({ AGENT_POLICY_MODE: mode }));
    assert.ok(noShadow(st), JSON.stringify(st));
    assert.equal(Object.keys(st).length, AGENT_IDS.length);
  }
  assert.ok(agentCatalog(agentStatuses(env())).every((a) => a.status !== "shadow"));
  const { state } = policyStep({ env: env(), series: [], now: T0 });
  assert.ok(noShadow(policyStatuses(state)));
  assert.ok(!/shadow/i.test(JSON.stringify(policyView(state))), "no 'shadow' in the policy's words");
  assert.ok(!rosterLines(null, agentRoster(env())).join(" ").includes("Shadow"));
  assert.equal(AGENT_IDS.length, 17, "every agent of AGENT_IDS is in the pool");
});

test("AG1: zone_pullback is always live, whatever its record", () => {
  const series = run(DEFAULT_AGENT, 80, -1, T0 - 10 * DAY);
  const { state } = policyStep({ env: env(), series, now: T0 });
  assert.equal(state.agents[DEFAULT_AGENT].status, "live");
  assert.equal(state.agents[DEFAULT_AGENT].pinned, true);
  assert.equal(agentStatuses(env({ AGENT_POLICY_MODE: "on", AGENT_POLICY_STATE: state }), { now: T0 })[DEFAULT_AGENT], "live");
});

test("AG1: an agent that was shadow starts suspended and returns on its fresh record (>= 0R over the last N)", () => {
  // Before the epoch: losses that must not count; after it: N wins.
  const series = [...run("range_fade", 10, -1, AGENT_POLICY_EPOCH_MS - 5 * DAY), ...run("range_fade", knobs.return_window - 1, 0.5, AGENT_POLICY_EPOCH_MS + DAY)];
  let r = policyStep({ env: env(), series, now: T0 });
  assert.equal(r.state.agents.range_fade.status, "suspended", "one fresh setup short");
  assert.match(r.state.agents.range_fade.reason, /^suspended \(Aether\): 19 of 20 fresh setups/);
  const more = [...series, ...run("range_fade", 1, 0.2, AGENT_POLICY_EPOCH_MS + 3 * DAY)];
  r = policyStep({ env: env(), state: r.state, series: more, now: T0 + 60_000 });
  assert.equal(r.state.agents.range_fade.status, "live");
  assert.deepEqual(r.moves.map((m) => [m.id, m.from, m.to, m.kind]), [["range_fade", "suspended", "live", "return"]]);
  assert.equal(r.state.agents.range_fade.last_move.to, "live");
  // A negative last-N window does not return it.
  const bad = [...run("pattern_inside", 25, (i) => (i < 5 ? 1 : -0.4), AGENT_POLICY_EPOCH_MS + DAY)];
  assert.equal(policyStep({ env: env(), series: bad, now: T0 }).state.agents.pattern_inside.status, "suspended");
});

test("AG1: a policy-live agent is suspended by the breaker on its live spell, not on its old record", () => {
  const start = policyStep({ env: env(), series: run("orb_breakout", 20, 0.3, AGENT_POLICY_EPOCH_MS + DAY), now: T0 }).state;
  assert.equal(start.agents.orb_breakout.status, "live");
  const since = start.agents.orb_breakout.since_ms;
  // 29 losers since it went live: not yet (the breaker needs 30).
  const s29 = [...run("orb_breakout", 20, 0.3, AGENT_POLICY_EPOCH_MS + DAY), ...run("orb_breakout", 29, -0.5, since + 1)];
  let r = policyStep({ env: env(), state: start, series: s29, now: T0 + 2 * DAY });
  assert.equal(r.state.agents.orb_breakout.status, "live");
  r = policyStep({ env: env(), state: r.state, series: [...s29, ...run("orb_breakout", 1, -0.5, since + 40 * 3_600_000)], now: T0 + 3 * DAY });
  assert.equal(r.state.agents.orb_breakout.status, "suspended");
  assert.equal(r.moves[0].kind, "breaker");
  assert.match(r.state.agents.orb_breakout.reason, /^breaker: -0\.5R per setup over 30 setups since it went live/);
});

test("AG1 bounds: at most max_moves_per_week returns per rolling week; the breaker is never held", () => {
  const ids = ["range_fade", "pattern_inside", "pattern_curve", "pattern_bars", "orb_breakout"];
  const series = ids.flatMap((id) => run(id, 20, 0.2, AGENT_POLICY_EPOCH_MS + DAY));
  const r = policyStep({ env: env(), series, now: T0 });
  const returned = r.moves.filter((m) => m.kind === "return").length;
  assert.equal(returned, knobs.max_moves_per_week, "only the weekly budget returns");
  const held = ids.filter((id) => r.state.agents[id].status === "suspended");
  assert.equal(held.length, ids.length - knobs.max_moves_per_week);
  for (const id of held) assert.match(r.state.agents[id].reason, /held by the weekly bound/);
  // A week later the budget is free again.
  const later = policyStep({ env: env(), state: r.state, series, now: T0 + 8 * DAY });
  assert.ok(later.moves.filter((m) => m.kind === "return").length > 0);
});

test("AG1 bounds: Aether's knobs are clamped; no return on fewer than the floor; no more than the ceiling", () => {
  const k = agentPolicyKnobsFromPack({ values: { "agent_policy.return_window": 3, "agent_policy.max_moves_per_week": 99, other: 1 }, doctrine_sha: "abc" });
  assert.deepEqual(k.values, { "agent_policy.return_window": 15, "agent_policy.max_moves_per_week": AGENT_POLICY_BOUNDS.max_moves_per_week_ceiling });
  const forged = agentPolicyKnobs({ values: { "agent_policy.return_window": 2, "agent_policy.max_moves_per_week": 50 } });
  assert.equal(forged.return_window, AGENT_POLICY_BOUNDS.min_setups_floor, "a stored value below the floor is lifted");
  assert.equal(forged.max_moves_per_week, AGENT_POLICY_BOUNDS.max_moves_per_week_ceiling);
  assert.equal(agentPolicyKnobsFromPack({ values: {} }), null);
  // Even a hand-made knob object cannot return an agent on fewer than the floor.
  const r = policyStep({ env: env(), series: run("pattern_curve", 10, 1, AGENT_POLICY_EPOCH_MS + DAY), knobs: { return_window: 5, max_moves_per_week: 6 }, now: T0 });
  assert.equal(r.state.agents.pattern_curve.status, "suspended");
});

test("AG1: the owner's pin is always live; only the breaker on its whole record suspends it", () => {
  // A pin with a negative fresh window but a positive whole record stays live.
  const s = [...run("sweep_reversal", 40, 0.5, AGENT_POLICY_EPOCH_MS - 20 * DAY), ...run("sweep_reversal", 20, -0.3, AGENT_POLICY_EPOCH_MS + DAY)];
  let r = policyStep({ env: env(), series: s, now: T0 });
  assert.equal(r.state.agents.sweep_reversal.status, "live");
  assert.equal(r.state.agents.sweep_reversal.pinned, true);
  // The breaker: negative over at least 30 setups of its whole record.
  r = policyStep({ env: env(), state: r.state, series: run("sweep_reversal", 30, -0.2, AGENT_POLICY_EPOCH_MS), now: T0 + DAY });
  assert.equal(r.state.agents.sweep_reversal.status, "suspended");
  assert.equal(r.moves[0].kind, "breaker");
  // agentStatuses applies the breaker to a pin from the records, in every mode.
  const records = [{ agent: "sweep_reversal", setups: 30, mean_r: -0.2 }];
  for (const mode of ["record", "on"]) assert.equal(agentStatuses(env({ AGENT_POLICY_MODE: mode }), { records })["sweep_reversal"], "suspended");
  // In "on" a pin is live even if a stored policy state says suspended (the pin wins; only the breaker moves it).
  const state = { computed_ms: T0, agents: { sweep_reversal: { status: "suspended" } } };
  assert.equal(agentStatuses(env({ AGENT_POLICY_MODE: "on", AGENT_POLICY_STATE: state }), { now: T0 }).sweep_reversal, "live");
});

test("AG1: record changes nothing; on reads the policy; a stale or missing state falls back to the switches", () => {
  const { state } = policyStep({ env: env(), series: run("range_fade", 25, 0.4, AGENT_POLICY_EPOCH_MS + DAY), now: T0 });
  assert.equal(state.agents.range_fade.status, "live");
  const rec = agentStatuses(env({ AGENT_POLICY_MODE: "record", AGENT_POLICY_STATE: state }), { now: T0 });
  assert.equal(rec.range_fade, "suspended", "record: the switches' status (not pinned: suspended)");
  const on = agentStatuses(env({ AGENT_POLICY_MODE: "on", AGENT_POLICY_STATE: state }), { now: T0 });
  assert.equal(on.range_fade, "live", "on: the policy's status");
  const stale = agentStatuses(env({ AGENT_POLICY_MODE: "on", AGENT_POLICY_STATE: state }), { now: T0 + 3 * 3_600_000 });
  assert.equal(stale.range_fade, "suspended", "a stale state is not read");
  assert.equal(agentStatuses(env({ AGENT_POLICY_MODE: "on" }), { now: T0 }).range_fade, "suspended", "no state: the switches");
  assert.equal(agentPolicyMode({}), "record", "the code default");
  assert.equal(agentPolicyMode({ AGENT_POLICY_MODE: "ON " }), "on");
  assert.equal(agentPolicyMode({ AGENT_POLICY_MODE: "bogus" }), "record");
});

test("AG1: the owner's overrides win: STRATEGY_AGENTS_OFF and STRATEGY_AGENTS_MODE off; the FS1 pin list", () => {
  const { state } = policyStep({ env: env(), series: run("range_fade", 25, 0.4, AGENT_POLICY_EPOCH_MS + DAY), now: T0 });
  const on = (extra) => agentStatuses(env({ AGENT_POLICY_MODE: "on", AGENT_POLICY_STATE: state, ...extra }), { now: T0 });
  assert.equal(on({ STRATEGY_AGENTS_OFF: "range_fade" }).range_fade, "off");
  assert.equal(policyStep({ env: env({ STRATEGY_AGENTS_OFF: "range_fade" }), now: T0 }).state.agents.range_fade.status, "off");
  const all = on({ STRATEGY_AGENTS_MODE: "off" });
  assert.ok(Object.entries(all).every(([id, s]) => (id === DEFAULT_AGENT ? s === "live" : s === "off")));
  // FS1 "Live strategy agents" (STRATEGY_AGENTS_LIVE) pins a suspended pool agent live at once, in both modes.
  for (const mode of ["record", "on"]) assert.equal(agentStatuses(env({ AGENT_POLICY_MODE: mode, STRATEGY_AGENTS_LIVE: "sweep_reversal,pattern_curve" }), { now: T0 }).pattern_curve, "live");
  const fs1 = FEATURE_SWITCHES.find((x) => x.key === "STRATEGY_AGENTS_LIVE");
  assert.match(fs1.description, /pin list/);
  assert.ok(!/stays in shadow/.test(fs1.description));
});

test("AG1: AGENT_POLICY_MODE is an FS1 switch, record by default; wrangler leaves it to that default", () => {
  const sw = FEATURE_SWITCHES.find((x) => x.key === "AGENT_POLICY_MODE");
  assert.ok(sw, "registered");
  assert.equal(sw.default_value, "record");
  assert.equal(sw.config_value, null, "not set in wrangler: the code default record runs");
  assert.deepEqual(sw.values, ["on", "record", "off"]);
  assert.equal(sw.read(undefined), "record");
  assert.equal(sw.read("on"), "on");
  const wr = fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(wr, /^\s*"AGENT_POLICY_MODE":/m, "left to the code default (text-binding cleanup 2026-12-12)");
  assert.equal(agentPolicyMode({}), "record");
});

/** A KV and a D1 double for the ledger step. */
function fakeEnv(mode, rows) {
  const kv = new Map();
  return {
    AGENT_POLICY_MODE: mode, STRATEGY_AGENTS_LIVE: "sweep_reversal",
    SIGNAL_CACHE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    DB: { prepare: (sql) => ({ all: async () => { assert.match(sql, /^SELECT agent, opened_at, resolved_at/); return { results: rows }; } }) },
    kv
  };
}
const rowsOf = (agent, n, r, from) => run(agent, n, r, from).map((x) => ({ agent: x.agent, opened_at: new Date(x.opened_ms).toISOString(), resolved_at: new Date(x.resolved_ms).toISOString(), r: x.r }));

test("AG1 step: record stores the policy and tells no one; on tells the owner each move; off does nothing", async () => {
  const rows = rowsOf("range_fade", 25, 0.4, AGENT_POLICY_EPOCH_MS + DAY);
  for (const [mode, expectTold] of [["record", 0], ["on", 1]]) {
    const e = fakeEnv(mode, rows), sent = [];
    const out = await agentPolicyStep(e, { now: T0, send: async (t) => { sent.push(t); } });
    assert.equal(out.status, "changed");
    const stored = JSON.parse(e.kv.get(AGENT_POLICY_KEY));
    assert.equal(stored.agents.range_fade.status, "live");
    assert.equal(stored.mode, mode);
    assert.equal(sent.length, expectTold);
    if (expectTold) { assert.match(sent[0], /Range|range/); assert.ok(!/shadow/i.test(sent[0])); }
    const again = await agentPolicyStep(e, { now: T0 + 60_000, send: async (t) => { sent.push(t); } });
    assert.equal(again.status, "unchanged");
  }
  const off = fakeEnv("off", rows);
  assert.deepEqual(await agentPolicyStep(off, { now: T0 }), { status: "off" });
  assert.equal(off.kv.size, 0);
  // Aether's stored knobs are read (and clamped) by the step.
  const e = fakeEnv("record", rows);
  e.kv.set(AGENT_POLICY_KNOBS_KEY, JSON.stringify({ values: { "agent_policy.return_window": 30 } }));
  await agentPolicyStep(e, { now: T0 });
  const st = JSON.parse(e.kv.get(AGENT_POLICY_KEY));
  assert.equal(st.knobs.return_window, 30);
  assert.equal(st.agents.range_fade.status, "suspended", "25 fresh setups < 30");
});

test("AG1: withAgentPolicy threads the state only in on; the move lines and series are price-free", async () => {
  const e = fakeEnv("on", []);
  e.kv.set(AGENT_POLICY_KEY, JSON.stringify({ computed_ms: T0, agents: {} }));
  assert.ok((await withAgentPolicy(e)).AGENT_POLICY_STATE);
  const r = fakeEnv("record", []);
  r.kv.set(AGENT_POLICY_KEY, JSON.stringify({ computed_ms: T0, agents: {} }));
  assert.equal((await withAgentPolicy(r)).AGENT_POLICY_STATE, undefined);
  const lines = policyMoveLines([{ id: "range_fade", from: "suspended", to: "live", kind: "return", reason: "returned by the policy: 0.4R per setup over the last 20 fresh setups" }, { id: "orb_breakout", from: "live", to: "suspended", kind: "breaker", reason: "breaker: -0.5R per setup over 30 setups since it went live" }]);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => !/shadow|price|entry|stop/i.test(l)));
  assert.deepEqual(policySeries([{ agent: "nope", opened_at: "2026-12-03T00:00:00Z", resolved_at: "2026-12-03T01:00:00Z", r: 1 }, { agent: "range_fade", opened_at: "x", resolved_at: "2026-12-03T01:00:00Z", r: 1 }]), []);
});

test("AG1: /api/agents/inventory speaks the same vocabulary: live, suspended or off with the reason, never shadow", async () => {
  const { inventoryLayers, statusReason } = await import("../src/agent-inventory.mjs");
  const series = run("range_fade", 25, 0.4, AGENT_POLICY_EPOCH_MS + DAY);
  const { state } = policyStep({ env: env(), series, now: T0 });
  const records = [{ agent: "sweep_reversal", setups: 31, mean_r: -0.1 }];
  for (const mode of ["record", "on"]) {
    const inv = inventoryLayers(env({ AGENT_POLICY_MODE: mode }), { roomSeatCount: 0, records, policy: state, now: T0 });
    const items = inv.strategy_agents.items;
    assert.ok(items.every((a) => ["live", "suspended", "off"].includes(a.status) && typeof a.reason === "string" && a.reason.length), mode);
    assert.ok(!/shadow/i.test(JSON.stringify(items.map((a) => [a.status, a.reason, a.policy ?? null]))), `${mode}: no "shadow"`);
    const by = Object.fromEntries(items.map((a) => [a.id, a]));
    assert.equal(by.zone_pullback.reason, "the default agent: always live");
    assert.equal(by.sweep_reversal.status, "suspended");
    assert.match(by.sweep_reversal.reason, /^breaker: -0\.1R per setup over 31 setups \(the owner's pin\)/);
    assert.equal(by.range_fade.policy.status, "live", "the policy's own status beside the one in force");
    assert.equal(inv.strategy_agents.agent_policy.mode, mode);
    if (mode === "on") { assert.equal(by.range_fade.status, "live"); assert.match(by.range_fade.reason, /^returned by the policy/); }
    else { assert.equal(by.range_fade.status, "suspended"); assert.match(by.range_fade.reason, /AGENT_POLICY_MODE record: the policy records only/); }
  }
  assert.match(statusReason("pattern_curve", "off"), /^off by the owner's switches/);
});
