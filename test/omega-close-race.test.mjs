// The close race (owner 2026-12-14, "Izinkan, file itu saja": src/omega-broker.mjs only). At 11:23Z one pass planned a
// close (lean_flip) and a delegated stop (delegated_stop_atr) on the same delegated position; the close ran first, the stop
// came back position_not_found, and the owner got an "Omega Intent Rejected" alert for nothing. OCR-1 the pure helpers;
// OCR-2 the planner no longer adds a delegated stop on a ticket the same plan closes; OCR-3 a stop answered
// position_not_found at most 60 s after a done full close on its ticket is recorded superseded_by_close with no alert, and
// every other rejection still alerts (a partial close, or a close after the rejection: Codex's review); OCR-4 bridgeSync is outside ENGINE_CODE, so the hashes stay.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  bridgeSync, resetOmegaBrokerSchemaForTests, OMEGA_SCHEMA_SQL, CLOSING_KINDS, SUPERSEDED_BY_CLOSE_MS, closingTickets, supersededByClose, delegatedStopsToAdd
} from "../src/omega-broker.mjs";
import { EA_EXECUTION_SCHEMA_SQL, resetEaExecutionSchemaForTests } from "../src/ea-execution.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";

test("OCR-1 the helpers: the tickets a plan closes (all on close_all); superseded only for a modify_sl's position_not_found within 60 s of a done close", () => {
  assert.deepEqual([...CLOSING_KINDS], ["close", "close_all"], "a partial close leaves volume open (Codex P1)");
  assert.deepEqual([...closingTickets([{ kind: "close", ticket: 7 }, { kind: "close", ticket: "8" }, { kind: "partial_close", ticket: 10 }, { kind: "modify_sl", ticket: 9 }, { kind: "open" }])], [7, 8]);
  assert.ok(closingTickets([{ kind: "close_all" }]).has("*"));
  assert.equal(closingTickets(null).size, 0);
  const at = 1_000_000;
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: at - 900 }), true);
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: at - SUPERSEDED_BY_CLOSE_MS }), true, "60 s is inside");
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: at - SUPERSEDED_BY_CLOSE_MS - 1 }), false);
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: null }), false, "no close, a real rejection");
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: at + 500 }), false, "a close after the rejection explains nothing (Codex P2)");
  assert.equal(supersededByClose({ kind: "modify_sl", error: "position_not_found", at, closeAt: at }), true, "the same instant counts");
  assert.equal(supersededByClose({ kind: "modify_sl", error: "invalid_stops", at, closeAt: at }), false, "another error alerts");
  assert.equal(supersededByClose({ kind: "modify_tp", error: "position_not_found", at, closeAt: at }), false, "another kind alerts");
});

test("OCR-2 the planner: a delegated stop is not added on a ticket the same plan closes (or on any when it closes all); otherwise as before", () => {
  const stops = [{ id: "ds:11", kind: "modify_sl", ticket: 11 }, { id: "ds:12", kind: "modify_sl", ticket: 12 }, { id: "ds:13", kind: "modify_sl", ticket: 13 }];
  // The 11:23Z shape: the plan closes 11 (lean_flip); 12 already has a stop move; 13 is clean.
  const plan = [{ id: "cl:11:lf:1", kind: "close", ticket: 11, reason: "lean_flip" }, { id: "pm:12:sl", kind: "modify_sl", ticket: 12 }];
  assert.deepEqual(delegatedStopsToAdd(stops, plan, new Set()).map((s) => s.id), ["ds:13"]);
  assert.deepEqual(delegatedStopsToAdd(stops, [{ kind: "partial_close", ticket: 13 }], new Set()).map((s) => s.id), ["ds:11", "ds:12", "ds:13"], "a partial close keeps the stop: the rest stays open (Codex P1)");
  assert.deepEqual(delegatedStopsToAdd(stops, [{ kind: "close_all" }], new Set()), [], "close all: none");
  assert.deepEqual(delegatedStopsToAdd(stops, [], new Set(["ds:12"])).map((s) => s.id), ["ds:11", "ds:13"], "a recent one is not sent again (as before)");
  assert.deepEqual(delegatedStopsToAdd(stops, [], new Set()).map((s) => s.id), ["ds:11", "ds:12", "ds:13"], "no close: every stop (as before)");
});

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);
const NOW = Date.parse("2026-12-14T11:23:50Z");
const STATE = {
  connected: true, server: "AnyBroker-Demo", received_ms: NOW - 500,
  account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 100, ask: 100.2, spread_points: 20 },
  positions: []
};
const SIGNAL = { side: "WAIT", issued_ms: NOW - 60_000, expires_ms: NOW + 600_000, blackout: false, kill: false, paused: false };
function brokerEnv() {
  resetOmegaBrokerSchemaForTests(); resetEaExecutionSchemaForTests();
  const DB = d1();
  for (const sql of OMEGA_SCHEMA_SQL) DB.raw.exec(sql);
  for (const sql of EA_EXECUTION_SCHEMA_SQL) DB.raw.exec(sql);
  return { DB, SIGNAL_CACHE: kv(), OMEGA_ENGINE_ENABLED: "false", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "1" };
}
const addIntent = (db, id, kind, ticket, status, created, reason) => db.raw.prepare("INSERT INTO omega_intents (id, kind, payload, status, result, created_ms, updated_ms) VALUES (?, ?, ?, ?, NULL, ?, ?)")
  .run(id, kind, JSON.stringify({ id, kind, ticket, reason, ...(kind === "modify_sl" ? { sl: 99 } : {}) }), status, created, created);

async function run(env, results) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (String(url).includes("api.telegram.org")) sent.push(JSON.parse(init.body).text); return new Response("{}", { status: 200 }); };
  try { await bridgeSync(env, { state: STATE, results, publicKey: SPKI, kid: KID, bridgeVersion: "1.7.0" }, { now: NOW, signal: SIGNAL }); }
  finally { globalThis.fetch = real; }
  return sent;
}
const rejected = (sent) => sent.filter((t) => t.includes("Omega Intent Rejected"));

test("OCR-3 a stop answered position_not_found right after a done close on its ticket is superseded_by_close, no alert; every other rejection alerts", async () => {
  // The 11:23Z shape: the close's result before the stop's, in the same answer.
  let env = brokerEnv();
  addIntent(env.DB, "d:cl:11:lf:1", "close", 11, "sent", NOW - 7_000, "lean_flip");
  addIntent(env.DB, "d:ds:11", "modify_sl", 11, "sent", NOW - 7_000, "delegated_stop_atr");
  let sent = await run(env, [{ id: "d:cl:11:lf:1", ok: true, ticket: 11, executed_ms: NOW - 3_000 }, { id: "d:ds:11", ok: false, ticket: 11, error: "position_not_found", executed_ms: NOW - 2_800 }]);
  assert.deepEqual(rejected(sent), [], "no rejection alert");
  const row = env.DB.raw.prepare("SELECT status, result FROM omega_intents WHERE id = 'd:ds:11'").get();
  assert.equal(row.status, "failed", "the terminal's answer stands");
  assert.equal(JSON.parse(row.result).superseded_by_close, true);
  const ev = env.DB.raw.prepare("SELECT detail FROM omega_events WHERE action = 'superseded_by_close'").all();
  assert.equal(ev.length, 1);
  assert.deepEqual((({ intent_id, kind, reason, close_gap_ms }) => ({ intent_id, kind, reason, close_gap_ms }))(JSON.parse(ev[0].detail)), { intent_id: "d:ds:11", kind: "modify_sl", reason: "delegated_stop_atr", close_gap_ms: 200 });

  // The stop's result first, the close already done from an earlier answer: superseded too.
  env = brokerEnv();
  addIntent(env.DB, "d:cl:21:lf:1", "close", 21, "done", NOW - 20_000, "lean_flip");
  env.DB.raw.prepare("UPDATE omega_intents SET result = ? WHERE id = 'd:cl:21:lf:1'").run(JSON.stringify({ ok: true, ticket: 21, executed_ms: NOW - 15_000 }));
  addIntent(env.DB, "d:ds:21", "modify_sl", 21, "sent", NOW - 20_000, "delegated_stop_atr");
  sent = await run(env, [{ id: "d:ds:21", ok: false, ticket: 21, error: "position_not_found", executed_ms: NOW - 14_000 }]);
  assert.deepEqual(rejected(sent), []);

  // Still alerts: no close on the ticket; a close more than 60 s away; a close that failed; another error; another kind.
  const alerts = async (setup, result, extra = []) => { const e = brokerEnv(); setup(e.DB); return rejected(await run(e, [result, ...extra])).length; };
  assert.equal(await alerts((db) => addIntent(db, "d:ds:31", "modify_sl", 31, "sent", NOW - 5_000, "delegated_stop_atr"), { id: "d:ds:31", ok: false, ticket: 31, error: "position_not_found", executed_ms: NOW - 1_000 }), 1, "no close: a real rejection");
  assert.equal(await alerts((db) => {
    addIntent(db, "cl:32:x", "close", 32, "done", NOW - 200_000, "x");
    db.raw.prepare("UPDATE omega_intents SET result = ? WHERE id = 'cl:32:x'").run(JSON.stringify({ ok: true, ticket: 32, executed_ms: NOW - 190_000 }));
    addIntent(db, "d:ds:32", "modify_sl", 32, "sent", NOW - 5_000, "delegated_stop_atr");
  }, { id: "d:ds:32", ok: false, ticket: 32, error: "position_not_found", executed_ms: NOW - 1_000 }), 1, "a close long before");
  assert.equal(await alerts((db) => { addIntent(db, "cl:36:x", "close", 36, "sent", NOW - 5_000, "x"); addIntent(db, "d:ds:36", "modify_sl", 36, "sent", NOW - 5_000, "delegated_stop_atr"); },
    { id: "d:ds:36", ok: false, ticket: 36, error: "position_not_found", executed_ms: NOW - 2_000 }, [{ id: "cl:36:x", ok: true, ticket: 36, executed_ms: NOW - 1_000 }]), 1, "a close after the rejection (Codex P2)");
  assert.equal(await alerts((db) => { addIntent(db, "cl:37:x", "partial_close", 37, "done", NOW - 3_000, "x"); addIntent(db, "d:ds:37", "modify_sl", 37, "sent", NOW - 5_000, "delegated_stop_atr"); },
    { id: "d:ds:37", ok: false, ticket: 37, error: "position_not_found", executed_ms: NOW - 1_000 }), 1, "a partial close supersedes nothing");
  assert.equal(await alerts((db) => { addIntent(db, "cl:33:x", "close", 33, "failed", NOW - 5_000, "x"); addIntent(db, "d:ds:33", "modify_sl", 33, "sent", NOW - 5_000, "delegated_stop_atr"); },
    { id: "d:ds:33", ok: false, ticket: 33, error: "position_not_found", executed_ms: NOW - 1_000 }), 1, "a failed close supersedes nothing");
  assert.equal(await alerts((db) => { addIntent(db, "cl:34:x", "close", 34, "done", NOW - 3_000, "x"); addIntent(db, "d:ds:34", "modify_sl", 34, "sent", NOW - 5_000, "delegated_stop_atr"); },
    { id: "d:ds:34", ok: false, ticket: 34, error: "invalid_stops", executed_ms: NOW - 1_000 }), 1, "another error");
  assert.equal(await alerts((db) => { addIntent(db, "cl:35:x", "close", 35, "done", NOW - 3_000, "x"); addIntent(db, "tp:35", "modify_tp", 35, "sent", NOW - 5_000, "x"); },
    { id: "tp:35", ok: false, ticket: 35, error: "position_not_found", executed_ms: NOW - 1_000 }), 1, "another kind");
});

test("OCR-4 bridgeSync and the new helpers are outside ENGINE_CODE; the hashes stay c4460dcd / 88a589e8", async () => {
  const names = ENGINE_CODE["omega-broker"][1];
  for (const n of ["bridgeSync", "closingTickets", "supersededByClose", "delegatedStopsToAdd"]) assert.equal(names.includes(n), false, n);
  assert.equal("omega-hitl" in ENGINE_CODE, false);
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
