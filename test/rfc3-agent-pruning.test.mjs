// PR-RFC3, agent pruning (owner-approved 2026-12-02; evidence scripts/studies/rfc1/rfc1-report.md §A): range_fade,
// pattern_inside, orb_breakout, pattern_curve and (owner, same day) pattern_bars leave STRATEGY_AGENTS_LIVE for shadow (still recorded and measured,
// never chosen). These tests pin the membership, the consensus contract with fewer live agents (the agents' lean and the
// STRATEGY_AGENTS witness's place in the quorum), that neither the AUTO pick nor the arm can take a shadowed agent, that
// the shadow plans are still recorded, and FS1's "Live strategy agents" row, which moves the live set without a PR.
// Synthetic plans only (no price data); no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AGENT_IDS, DEFAULT_AGENT, agentStatuses, agentsConsensus, configuredLiveAgents, agentRoster, rosterLines, CONSENSUS_RULES
} from "../src/strategy-agents.mjs";
import { pickStrategy, quorumOf, strategyPlansOf, liveAgentPlans, MIN_CONFIDENCE, WITNESS_WEIGHTS, EXTENDED_WITNESS_WEIGHTS } from "../src/decision-engine.mjs";
import { switchByKey, readSwitch, envForm, normalizeValue, FEATURE_SWITCH_OVERRIDE_KEY } from "../src/feature-switches.mjs";
import { withFeatureSwitches, resetFeatureSwitchMemoForTests } from "../src/feature-switch-store.mjs";

const WRANGLER = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const LIVE_RAW = WRANGLER.match(/"STRATEGY_AGENTS_LIVE":\s*"([^"]*)"/)[1];
const ENV = Object.freeze({ STRATEGY_AGENTS_LIVE: LIVE_RAW });
// The live set before this PR (main at 3e3be02), for the before/after membership.
const BEFORE = "sweep_reversal,breakout_retest,range_fade,pattern_peaks,pattern_lines,pattern_curve,pattern_bars,pattern_pole,pattern_gaps,pattern_legs,pattern_event,pattern_inside,orb_breakout";
// pattern_bars: the owner's addition the same day (own -0.62R on 5, ledger -1.02R on 2; a weak live SELL at 16:45Z).
const DEMOTED = ["range_fade", "pattern_inside", "orb_breakout", "pattern_curve", "pattern_bars"];
const KEPT = ["sweep_reversal", "breakout_retest", "pattern_lines", "pattern_peaks"];
// n < 20 on both views in the report and no negative reading: left as they were (live). pattern_legs +0.29R own on 13
// (ledger +0.20R on 5), pattern_event +1.43R on 2, pattern_pole and pattern_gaps no plan in the window.
const UNJUDGED = ["pattern_pole", "pattern_gaps", "pattern_legs", "pattern_event"];

/** A synthetic plan that passes every reward check (no price data: round numbers on an arbitrary scale). */
const plan = (dir, { at_level = true } = {}) => ({ entry: 100, stop: 100 - dir * 2, tp1: 100 + dir * 5, tp2: 100 + dir * 8, at_level, rrr: { tp1: 2.5, tp2: 4 }, setup: "synthetic" });
/** Every agent with a plan on one side, under the given statuses (agentPlans' shape: { id: { status, plan } }). */
const allPlans = (dir, statuses) => Object.fromEntries(AGENT_IDS.filter((id) => statuses[id] !== "off").map((id) => [id, { status: statuses[id], plan: plan(dir) }]));

test("R3-1 membership: the five demoted agents are shadow, the kept and the unjudged ones live, zone_pullback always live; the before/after diff is exactly the five", () => {
  const before = BEFORE.split(","), after = LIVE_RAW.split(",");
  assert.deepEqual(before.filter((id) => !after.includes(id)).sort(), [...DEMOTED].sort(), "removed: exactly the five");
  assert.deepEqual(after.filter((id) => !before.includes(id)), [], "nothing added");
  const s = agentStatuses(ENV);
  for (const id of DEMOTED) assert.equal(s[id], "suspended", `${id} shadow (recorded, never chosen)`);
  for (const id of [DEFAULT_AGENT, ...KEPT, ...UNJUDGED]) assert.equal(s[id], "live", `${id} live`);
  assert.deepEqual([s.amd_distribution, s.amd_distribution_15r], ["suspended", "suspended"], "the AMD agents stay shadow");
  assert.equal(Object.values(s).filter((v) => v === "live").length, 9, "9 live (13 + the default before)");
  assert.equal(Object.values(agentStatuses({ STRATEGY_AGENTS_LIVE: BEFORE })).filter((v) => v === "live").length, 14);
  // The roster notice the owner gets on the first ledger step after the deploy: one line per demoted agent.
  const lines = rosterLines(agentRoster({ STRATEGY_AGENTS_LIVE: BEFORE }), agentRoster(ENV));
  assert.equal(lines.length, 5);
  for (const l of lines) assert.match(l, / moves from live to suspended\.$/);
});

test("R3-2 the consensus with fewer live agents: shadow plans never speak; the lean stays (buy - sell) / (voices + silent) inside [-1, 1]; live counts only live agents", () => {
  const s = agentStatuses(ENV);
  const plans = { long: allPlans(1, s), short: {} };
  const c = agentsConsensus(plans, { statuses: s });
  const ids = c.long.map((x) => x.id);
  for (const id of DEMOTED) assert.ok(!ids.includes(id), `${id} does not speak`);
  assert.deepEqual(ids.sort(), [DEFAULT_AGENT, ...KEPT, ...UNJUDGED].sort(), "every live agent with its setup speaks");
  assert.equal(c.live, 9);
  const L = c.long.reduce((a, x) => a + x.voice, 0);
  assert.equal(c.lean, Math.round((L / (L + CONSENSUS_RULES.silent)) * 100) / 100, "the same normalisation, over the live voices only");
  assert.ok(c.lean > 0 && c.lean <= 1);
  // Both sides: the lean is a share of the live voices, never above 1 in size.
  const mixed = agentsConsensus({ long: allPlans(1, s), short: Object.fromEntries(Object.entries(allPlans(-1, s)).slice(0, 3)) }, { statuses: s });
  assert.ok(Math.abs(mixed.lean) <= 1);
  assert.ok(!mixed.short.some((x) => DEMOTED.includes(x.id)));
  // Only demoted agents see a setup: nobody speaks, the witness does not count (lean null).
  const onlyDemoted = { long: Object.fromEntries(DEMOTED.map((id) => [id, { status: s[id], plan: plan(1) }])), short: {} };
  const none = agentsConsensus(onlyDemoted, { statuses: s });
  assert.deepEqual([none.lean, none.speaking, none.live], [null, 0, 9]);
  // The same plans before the demotion: they spoke.
  const old = agentStatuses({ STRATEGY_AGENTS_LIVE: BEFORE });
  assert.equal(agentsConsensus({ long: Object.fromEntries(DEMOTED.map((id) => [id, { status: old[id], plan: plan(1) }])), short: {} }, { statuses: old }).speaking, 5);
});

test("R3-3 the quorum: STRATEGY_AGENTS is one witness with a fixed weight; fewer live agents change only its lean, and an absent lean drops it from the normalisation", () => {
  assert.equal(WITNESS_WEIGHTS.STRATEGY_AGENTS, 0.1667);
  assert.equal(EXTENDED_WITNESS_WEIGHTS.STRATEGY_AGENTS, 0.1345); // SW2: CALENDAR's rest spread in proportion
  // The weights the witnesses count with sum to 1 (to the rounding of the stored weights), whatever the agents' count.
  const sum = (w) => Object.values(w).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum(WITNESS_WEIGHTS) - 1) < 0.002);
  assert.ok(Math.abs(sum(EXTENDED_WITNESS_WEIGHTS) - 1) < 0.002);
  const card = (key, lean, weight = WITNESS_WEIGHTS[key]) => ({ key, weight, available: lean != null, stale: false, lean, at: null });
  const others = [card("D1", 0.6), card("H4", 0.4), card("H1", -0.2), card("M15", 0.3), card("NEWS", 0), card("MACRO", -0.4), card("STRATEGY", 0.5)];
  const withSa = quorumOf([...others, card("STRATEGY_AGENTS", 0.8)]);
  const silent = quorumOf([...others, card("STRATEGY_AGENTS", null)]);
  const without = quorumOf(others);
  assert.deepEqual(silent, without, "a silent agents' witness is left out, the rest normalised as if it were absent");
  for (const q of [withSa, silent]) {
    assert.ok(q.score >= -1 && q.score <= 1);
    assert.ok(Math.abs(q.long_share + q.short_share - 1) <= 0.01, "the directional shares still sum to 1");
  }
  assert.ok(withSa.weight > silent.weight, "its weight counts in full when it speaks");
});

test("R3-4 AUTO can never pick a demoted agent, even with the best plan and confidence; armed, a demoted agent is never a candidate either", () => {
  const s = agentStatuses(ENV);
  const plans = allPlans(1, s);
  const consensus = agentsConsensus({ long: plans, short: {} }, { statuses: s });
  // The demoted agents carry the highest confidence: if they were candidates they would win.
  const agentConfidence = Object.fromEntries(AGENT_IDS.map((id) => [id, { long: DEMOTED.includes(id) ? 0.99 : MIN_CONFIDENCE + 0.05, short: 0 }]));
  const quorum = { long_share: 0.7, short_share: 0.3 };
  const pick = pickStrategy({ side: "long", speakers: consensus.long, plans, agentConfidence, quorum, strategy: null, armed: [], stance: "BUY" });
  assert.equal(pick.mode, "auto");
  assert.ok(pick.agent && !DEMOTED.includes(pick.agent), `picked ${pick.agent}`);
  assert.ok(!pick.candidates.some((c) => DEMOTED.includes(c.id)), "no demoted agent among the candidates");
  // Before the demotion the same inputs picked one of them (the test would catch a pick that ignored the statuses).
  const old = agentStatuses({ STRATEGY_AGENTS_LIVE: BEFORE });
  const oldPlans = allPlans(1, old);
  const oldPick = pickStrategy({ side: "long", speakers: agentsConsensus({ long: oldPlans, short: {} }, { statuses: old }).long, plans: oldPlans, agentConfidence, quorum, strategy: null, armed: [], stance: "BUY" });
  assert.ok(DEMOTED.includes(oldPick.agent), `before: ${oldPick.agent}`);
  // Armed: only speakers can be candidates, and a shadow agent never speaks.
  const armed = pickStrategy({ side: "long", speakers: consensus.long, plans, agentConfidence, quorum, strategy: null, armed: ["range_fade"], stance: "BUY" });
  assert.equal(armed.agent, null, "an armed shadow agent is never the trade");
  // The arm route and the strategy council arm only from the live ids (src/index.ts liveAgentIds).
  const liveIds = Object.entries(s).filter(([, v]) => v === "live").map(([id]) => id);
  for (const id of DEMOTED) assert.ok(!liveIds.includes(id), `${id} cannot be armed`);
  const idx = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(idx, /async function liveAgentIds\(env: Env\): Promise<string\[\]> \{[\s\S]{0,300}=== "live"\)\.map\(\(\[id\]\) => id\);/);
});

test("R3-5 the shadow recording continues: a demoted agent's plan is computed (only 'off' is skipped), recorded under strategy_plans, and never a live plan", () => {
  const src = readFileSync(new URL("../src/strategy-agents.mjs", import.meta.url), "utf8");
  assert.match(src, /export function agentPlans\(dir, ctx, statuses\) \{[\s\S]{0,700}if \(status === "off"\) continue;/);
  const s = agentStatuses(ENV);
  for (const id of DEMOTED) assert.notEqual(s[id], "off");
  const guards = { long: { plans: allPlans(1, s) }, short: { plans: {} } };
  const recorded = strategyPlansOf(guards);
  for (const id of DEMOTED) assert.equal(recorded.long[id].status, "suspended", `${id} recorded`);
  const live = liveAgentPlans(guards.long).map(([id]) => id);
  for (const id of DEMOTED) assert.ok(!live.includes(id), `${id} never a live plan`);
  assert.equal(live[0], DEFAULT_AGENT);
});

test("R3-6 FS1 'Live strategy agents': the tokens are AGENT_IDS without zone_pullback; the config is wrangler's; an owner override re-promotes without a PR", async () => {
  const e = switchByKey("STRATEGY_AGENTS_LIVE");
  assert.ok(e && e.group === "agents" && e.write === "feature-switch" && e.resolve === "env");
  assert.deepEqual([...e.values.tokens], AGENT_IDS.filter((id) => id !== DEFAULT_AGENT), "one token per agent the owner may set live");
  assert.deepEqual(e.config_value, readSwitch(e, LIVE_RAW));
  assert.deepEqual(e.config_value, configuredLiveAgents(ENV));
  assert.deepEqual(e.default_value, [], "unset: only zone_pullback");
  assert.deepEqual(normalizeValue(e, ["orb_breakout", "Sweep_Reversal"]), { value: ["sweep_reversal", "orb_breakout"] });
  assert.deepEqual(normalizeValue(e, ["zone_pullback"]), { error: "invalid_value" }, "the default agent is not a token: it is always live");
  assert.equal(envForm(e, [...e.config_value]), LIVE_RAW, "the env form is wrangler's own text");
  // The owner's override, as setFeatureSwitch stores it, reaches agentStatuses through the run's env copy.
  resetFeatureSwitchMemoForTests();
  const store = new Map();
  const kv = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  store.set(FEATURE_SWITCH_OVERRIDE_KEY, JSON.stringify({ STRATEGY_AGENTS_LIVE: { value: envForm(e, [...e.config_value, "range_fade"]), actor: "owner", at: "2026-12-02T00:00:00.000Z" } }));
  const env = { ...ENV, SIGNAL_CACHE: kv };
  const run = await withFeatureSwitches(env, { now: 1 });
  assert.notEqual(run, env);
  assert.equal(env.STRATEGY_AGENTS_LIVE, LIVE_RAW, "env itself is never written");
  assert.equal(agentStatuses(run).range_fade, "live", "re-promoted by the owner's switch");
  assert.equal(agentStatuses(run).pattern_inside, "suspended");
  assert.equal(agentStatuses(env).range_fade, "suspended");
  resetFeatureSwitchMemoForTests();
});
