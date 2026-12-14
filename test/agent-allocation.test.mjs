// Neuron allocation by reputation (owner 2026-11-14: "Setuju" to 45% over 60 decided calls -> shadow, 50% -> live),
// FROZEN both ways since 2026-12-14 (owner 2026-12-13, option (c) of the shadow removal): the stored roster stands, no
// agent moves, and a benched agent no longer answers in shadow.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as allocation from "../src/agent-allocation.mjs";
import { rosterSplit, readAllocationState, readAllocationEvents, ALLOCATION_RULES, ALLOCATION_STATE_KEY } from "../src/agent-allocation.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("AA-F1 frozen both ways: no re-scoring left (no decideAllocation, no hourly sync), the rules say frozen, no shadow cadence", () => {
  assert.equal(ALLOCATION_RULES.frozen, true);
  assert.equal(ALLOCATION_RULES.frozen_since, "2026-12-14");
  // The lines that moved seats until the freeze stay for the pages' colours.
  assert.deepEqual([ALLOCATION_RULES.demote_below, ALLOCATION_RULES.min_scored, ALLOCATION_RULES.promote_at, ALLOCATION_RULES.min_live], [0.45, 60, 0.5, 4]);
  assert.equal("shadow_every" in ALLOCATION_RULES, false, "no shadow turn, so no cadence");
  assert.equal("decideAllocation" in allocation, false);
  assert.equal("syncAgentAllocation" in allocation, false);
  // The hourly sweep no longer calls it, and no code writes the stored state or the event log.
  const index = read("src/index.ts");
  assert.doesNotMatch(index, /syncAgentAllocation/);
  assert.doesNotMatch(read("src/agent-allocation.mjs"), /SIGNAL_CACHE\.put|INSERT INTO agent_allocation_events/);
});

test("AA-F2 a room's roster: the benched agent stays out of the bus and never answers (no shadow list, on any bar)", () => {
  const state = { risk: { status: "shadow" } };
  const roster = ["m15", "news", "technical", "risk", "supertrend"];
  const split = rosterSplit(roster, state);
  assert.deepEqual(split, { live: ["m15", "news", "technical", "supertrend"], benched: ["risk"] });
  // A room that would keep fewer than two live agents keeps everyone.
  assert.deepEqual(rosterSplit(["news", "risk"], { news: { status: "shadow" }, risk: { status: "shadow" } }), { live: ["news", "risk"], benched: [] });
  assert.deepEqual(rosterSplit(roster, undefined).live, roster);
  // A stored entry for an agent the room no longer seats (the Projection Agent, gone 2026-12-14) changes nothing.
  assert.deepEqual(rosterSplit(roster, { ...state, projection: { status: "shadow" } }), split);
});

test("AA-F3 the rooms run no shadow turn: no shadow:<agent> step is written, and the brief no longer carries a shadow list", () => {
  for (const f of ["src/war-room.mjs", "src/timeframe-threads.mjs"]) {
    const s = read(f);
    assert.doesNotMatch(s, /base\("shadow:"/, `${f}: no shadow opening`);
    assert.doesNotMatch(s, /allocation\.shadow/, `${f}: no shadow list`);
    assert.doesNotMatch(s, /gateShadowTurns/, f);
    assert.match(s, /rosterSplit\(fullRoster, \(await readAllocationState\(env\)\)\.rooms\?\.\[?(M15|chart)\]?\)/, f);
  }
});

test("AA-F4 the frozen state is read as stored; AGENT_ALLOCATION off keeps everyone live; the log is read as stored", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({ bind: (...a) => stmt(sql, a), async run() { raw.prepare(sql).run(...params); return {}; }, async all() { return { results: raw.prepare(sql).all(...params) }; }, async first() { return raw.prepare(sql).get(...params) ?? null; } });
  const stored = { rooms: { M15: { risk: { status: "shadow", since: "2026-11-16T03:11:41.198Z" } } }, updated_at: "2026-12-10T14:11:26.864Z" };
  const kv = new Map([[ALLOCATION_STATE_KEY, JSON.stringify(stored)]]);
  const env = { DB: { prepare: (sql) => stmt(sql) }, SIGNAL_CACHE: { get: async (k) => kv.get(k) ?? null, put: async () => { throw new Error("frozen: never written"); } } };
  assert.deepEqual(await readAllocationState(env), stored);
  assert.deepEqual(await readAllocationState({ ...env, AGENT_ALLOCATION: "off" }), { rooms: {} });
  assert.deepEqual(await readAllocationEvents(env.DB), []);
  raw.prepare("INSERT INTO agent_allocation_events (at, room, agent, from_status, to_status, hit_rate, scored, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("2026-11-16T03:11:41.198Z", "M15", "risk", "live", "shadow", 0.4, 70, "r");
  assert.deepEqual((await readAllocationEvents(env.DB)).map((e) => [e.room, e.agent, e.from, e.to]), [["M15", "risk", "live", "shadow"]]);
});

test("AA-F5 a stored shadow answer (before the freeze) is still scored as its own call", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { agentStatements } = await import("../src/outcome-scoring.mjs");
  const { THREAD_SCHEMA_SQL } = await import("../src/agent-threads.mjs");
  const raw = new DatabaseSync(":memory:");
  for (const sql of THREAD_SCHEMA_SQL) raw.exec(sql);
  const stmt = (sql, params = []) => ({ bind: (...a) => stmt(sql, a), async all() { return { results: raw.prepare(sql).all(...params) }; } });
  const bar = "2026-11-16T10:15:00.000Z";
  const put = raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, bar_time, ts, stance, confidence, body_json, status) VALUES ('warroom:2026-11-16', ?, ?, ?, ?, ?, ?, 0.6, '{}', 'ok')");
  put.run(bar, "open:news", "news", bar, bar, "BUY");
  put.run(bar, "shadow:risk", "risk", bar, bar, "SELL");
  const byBar = await agentStatements({ DB: { prepare: (sql) => stmt(sql) } }, "15", "2026-11-16T00:00:00Z");
  const list = byBar.get(bar);
  assert.deepEqual(list.map((s) => [s.subject, s.source, s.stance]).sort(), [["agent:news", "room", "BUY"], ["agent:risk", "room_shadow", "SELL"]]);
});
