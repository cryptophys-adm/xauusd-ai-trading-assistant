// The agent inventory and the AI logic matrix are generated from the code (owner 2026-11-15, items a/P4): this
// test keeps them equal to the room rosters and to organism.json, so a new seat or AI task cannot ship unlisted.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { agentRoster, agentInventory, aiLogic, inventoryLayers, ENGINE_LOGIC, ROOMS, INVENTORY_SCHEMA, INVENTORY_HREF, AI_LOGIC_SCHEMA, meterLabels } from "../src/agent-inventory.mjs";
import { DESK_AGENTS } from "../src/war-room.mjs";
import { TF_DESKS } from "../src/timeframe-threads.mjs";
import { MACRO_AGENTS } from "../src/macro-room.mjs";
import { hudAgentsIn } from "../src/hud-reading.mjs";
import { HUD_PLATFORM_IDS } from "../src/platform-reports.mjs";
import { organismDna } from "../src/organism.mjs";
import { MANIFESTS } from "../src/indicator-manifests.mjs";
import { STRATEGY_AGENTS, AGENT_BREAKER, DEFAULT_AGENT } from "../src/strategy-agents.mjs";
import { PLAN_LEARNING_KEY } from "../src/plan-learning.mjs";

const DNA = JSON.parse(readFileSync(new URL("../organism.json", import.meta.url), "utf8"));
const ai = DNA.organs.find((o) => o.service === "xauusd-ai-trading-assistant");

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE agent_thread_messages (id INTEGER PRIMARY KEY, thread_id TEXT, agent TEXT, ts TEXT)");
  db.exec("CREATE TABLE ai_usage_daily (day TEXT, source TEXT, model TEXT, calls INTEGER, failed INTEGER, timeouts INTEGER)");
  const wrap = (sql, params = []) => ({ bind: (...a) => wrap(sql, a), all: async () => ({ results: db.prepare(sql).all(...params) }) });
  return { prepare: (sql) => wrap(sql), raw: db };
}

test("the roster is every seat of the code's rooms, plus the moderator and the system rows", () => {
  const expected = new Set([...Object.keys(DESK_AGENTS), ...Object.keys(TF_DESKS), ...Object.keys(MACRO_AGENTS), "technical", "news",
    ...["M15", "H1", "H4", "D1"].flatMap((r) => hudAgentsIn(r)), "moderator", "system"]);
  const roster = agentRoster({});
  assert.deepEqual(new Set(roster.map((a) => a.id)), expected);
  for (const a of roster) {
    assert.ok(a.rooms.length && a.rooms.every((r) => ROOMS[r]), a.id);
    assert.equal(a.worker, "xauusd-ai-trading-assistant");
    assert.equal(a.kernel_id, HUD_PLATFORM_IDS[a.id] ?? (a.id === "moderator" ? "xauusd-moderator" : null), a.id);
  }
  assert.equal(roster.find((a) => a.id === "system").model, null, "the system rows use no model");
  assert.deepEqual(roster.find((a) => a.id === "news").rooms.sort(), ["macro", "newsdaily", "tf", "warroom"]);
});

test("the DNA links the inventory at the top level, with the roster's count, and the RPC serves it", () => {
  assert.deepEqual(DNA.agents_inventory, { href: INVENTORY_HREF, schema: INVENTORY_SCHEMA, count: agentRoster({}).length });
  assert.deepEqual(organismDna().agents_inventory, DNA.agents_inventory);
  for (const o of DNA.organs) assert.equal(o.agents_inventory, undefined, `${o.service}: never inside an organ`);
});

test("every DNA engine has its logic, and only those", () => {
  assert.deepEqual(Object.keys(ENGINE_LOGIC).sort(), ai.engines.map((e) => e.task).sort());
  for (const [task, l] of Object.entries(ENGINE_LOGIC)) {
    assert.ok(l.source && l.inputs && l.output && l.validation && l.consumers?.length, task);
    assert.ok(l.room ? ROOMS[l.room] : l.trigger, `${task}: a room or its own trigger`);
  }
  assert.deepEqual(meterLabels("war_room_rebuttal"), ["war_room_rebuttal", "shadow:war_room_rebuttal"]);
  for (const gone of ["metric_opening", "metric_rebuttal", "news_reading"]) assert.equal(ENGINE_LOGIC[gone], undefined, `${gone}: its shadow arm left on 2026-12-13`);
});

test("the inventory reads each agent's last message; the matrix sums live and shadow labels and gives a verdict", async () => {
  const db = d1();
  const now = Date.parse("2026-11-15T12:00:00Z");
  db.raw.prepare("INSERT INTO agent_thread_messages (thread_id, agent, ts) VALUES (?, ?, ?)").run("warroom:2026-11-13", "prophet", "2026-11-13T20:00:00Z");
  db.raw.prepare("INSERT INTO agent_thread_messages (thread_id, agent, ts) VALUES (?, ?, ?)").run("tf:D1", "d1", "2026-11-01T00:00:00Z");
  const env = { DB: db, WAR_ROOM_ENABLED: "true", TF_THREADS_ENABLED: "true", MACRO_ROOM_ENABLED: "true", NEWS_THREADS_ENABLED: "true", NEWS_DAILY_ENABLED: "true" };
  const inv = await agentInventory(env, { now });
  assert.equal(inv.schema, INVENTORY_SCHEMA);
  assert.equal(inv.count, 27, "27 since the Projection Agent left the rooms (2026-12-14)");
  assert.equal(inv.layers.room_seats.count, inv.agents.length);
  assert.equal(inv.layers.manifests.count, MANIFESTS.length);
  assert.equal(inv.layers.manifests.dismantled, 6, "the Projection Agent the sixth (2026-12-14)");
  assert.equal(inv.layers.manifests.active, MANIFESTS.length - 6);
  for (const id of ["htf", "r37_funnel", "gabfx_price_action", "playbook_execution", "grid_bot_protocol"]) {
    assert.equal(inv.layers.manifests.items.find((x) => x.id === id)?.status, "dismantled", id);
  }
  assert.equal(inv.layers.strategy_agents.count, STRATEGY_AGENTS.length);
  assert.equal(inv.layers.strategy_agents.mode, "on");
  for (const a of inv.layers.strategy_agents.items) {
    assert.ok(["live", "suspended", "off"].includes(a.status), a.id);
  }
  const by = Object.fromEntries(inv.agents.map((a) => [a.id, a]));
  assert.deepEqual([by.prophet.state, by.prophet.messages_7d, by.prophet.last_message_at], ["active", 1, "2026-11-13T20:00:00Z"]);
  assert.deepEqual([by.d1.state, by.d1.last_message_at], ["dormant", "2026-11-01T00:00:00Z"], "older than 7 days");
  assert.equal((await agentInventory({ DB: db }, { now })).agents.find((a) => a.id === "calendar").state, "flag_off");

  const ins = db.raw.prepare("INSERT INTO ai_usage_daily (day, source, model, calls, failed, timeouts) VALUES (?, ?, 'm', ?, 0, ?)");
  ins.run("2026-11-13", "war_room_opening", 100, 1);
  ins.run("2026-11-13", "shadow:war_room_opening", 7, 0);
  ins.run("2026-11-16", "shadow:war_room_rebuttal", 3, 0);
  ins.run("2026-11-16", "shadow:arena:war_room_rebuttal", 5, 0);
  const logic = await aiLogic(env, { now: Date.parse("2026-11-16T12:00:00Z") });
  assert.equal(logic.schema, AI_LOGIC_SCHEMA);
  assert.equal(logic.count, ai.engines.length);
  const e = Object.fromEntries(logic.engines.map((x) => [x.engine, x]));
  assert.deepEqual([e.war_room_opening.usage.calls, e.war_room_opening.usage.live, e.war_room_opening.usage.shadow, e.war_room_opening.usage.timeouts, e.war_room_opening.verdict], [107, 100, 7, 1, "active"]);
  assert.deepEqual([e.war_room_rebuttal.usage.shadow, e.war_room_rebuttal.usage.live, e.war_room_rebuttal.verdict], [3, 0, "active"], "a shadow call is metered under shadow:<engine>; the arena label is no longer read");
  assert.equal(e.mode_council.verdict, "declared_only");
  assert.equal((await aiLogic({ DB: db }, { now })).engines.find((x) => x.engine === "macro_room_opening").verdict, "dormant_flagged");
});

// #718 review (P2): the inventory's strategy-agent status is the runtime one, breaker included, as the decision path's.
test("BRK-1. a live-by-config agent the breaker holds reads shadow, with why; the switches alone would say live", () => {
  const id = STRATEGY_AGENTS.map((a) => a.id).find((x) => x !== DEFAULT_AGENT);
  const env = { STRATEGY_AGENTS_LIVE: id };
  const held = [{ agent: id, setups: AGENT_BREAKER.min_setups, mean_r: -0.21 }];
  const item = (layers) => layers.strategy_agents.items.find((a) => a.id === id);
  const on = inventoryLayers(env, { roomSeatCount: 0, records: held });
  assert.deepEqual(item(on), { ...item(on), status: "suspended", suspended: { by: "breaker", configured: "live", setups: AGENT_BREAKER.min_setups, mean_r: -0.21 } });
  assert.deepEqual(on.strategy_agents.breaker, { min_setups: AGENT_BREAKER.min_setups, read: true, suspended: 1 });
  // Below the minimum, or a non-negative record: live, no suspension.
  for (const records of [[{ agent: id, setups: AGENT_BREAKER.min_setups - 1, mean_r: -0.5 }], [{ agent: id, setups: 40, mean_r: 0 }], []]) {
    const l = inventoryLayers(env, { roomSeatCount: 0, records });
    assert.equal(item(l).status, "live", JSON.stringify(records));
    assert.equal("suspended" in item(l), false);
    assert.equal(l.strategy_agents.breaker.suspended, 0);
  }
  // Without records (KV unreadable): the switches' status, and the layer says the breaker was not read.
  const none = inventoryLayers(env, { roomSeatCount: 0 });
  assert.equal(item(none).status, "live");
  assert.equal(none.strategy_agents.breaker.read, false);
  // A shadow-by-config agent with a negative record is not "suspended": the breaker moved nothing.
  const shadowId = STRATEGY_AGENTS.map((a) => a.id).find((x) => x !== DEFAULT_AGENT && x !== id);
  const s2 = inventoryLayers(env, { roomSeatCount: 0, records: [{ agent: shadowId, setups: 50, mean_r: -1 }] });
  assert.equal(s2.strategy_agents.items.find((a) => a.id === shadowId).status, "suspended");
  assert.equal("suspended" in s2.strategy_agents.items.find((a) => a.id === shadowId), false);
  // The default agent is never suspended.
  const d = inventoryLayers({}, { roomSeatCount: 0, records: [{ agent: DEFAULT_AGENT, setups: 99, mean_r: -1 }] });
  assert.equal(d.strategy_agents.items.find((a) => a.id === DEFAULT_AGENT).status, "live");
});

test("BRK-2. GET /api/agents/inventory reads the plan learner's records from SIGNAL_CACHE, as the decision path does", async () => {
  const id = STRATEGY_AGENTS.map((a) => a.id).find((x) => x !== DEFAULT_AGENT);
  const state = { agents: [{ agent: id, setups: 31, mean_r: -0.4 }] };
  const kv = { get: async (k) => (k === PLAN_LEARNING_KEY ? JSON.stringify(state) : null) };
  const inv = await agentInventory({ DB: d1(), SIGNAL_CACHE: kv, STRATEGY_AGENTS_LIVE: id }, { now: Date.parse("2026-12-01T00:00:00Z") });
  const a = inv.layers.strategy_agents.items.find((x) => x.id === id);
  assert.deepEqual([a.status, a.suspended?.by, a.suspended?.setups], ["suspended", "breaker", 31]);
  assert.equal(inv.layers.strategy_agents.breaker.read, true);
  const broken = await agentInventory({ DB: d1(), SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); } }, STRATEGY_AGENTS_LIVE: id }, { now: Date.parse("2026-12-01T00:00:00Z") });
  assert.equal(broken.layers.strategy_agents.items.find((x) => x.id === id).status, "live", "unreadable KV: the switches' status");
  assert.equal(broken.layers.strategy_agents.breaker.read, false);
});
