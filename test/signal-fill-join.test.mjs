// The signal <-> fill join (src/signal-fill-join.mjs): a deal reaches its Omega intent by the position ticket and
// the ledger trade by the intent's decision key, never by the executor's signal_id. SF-1 the pick, SF-2 the read
// (SELECT only, chunked), SF-3 the counts, SF-4 the execution:fills pack over the production schema (counts only, no
// ticket and no price in the pack).
import test from "node:test";
import assert from "node:assert/strict";
import { pickIntent, readDealLinks, dealLinkSummary, DEAL_LINK_VERSION, DEAL_LINK_PATH } from "../src/signal-fill-join.mjs";
import { buildEvidencePack, priceKeysIn } from "../src/cfc-pack.mjs";
import { EA_EXECUTION_SCHEMA_SQL } from "../src/ea-execution.mjs";
import { NOW, database, d1, seedEnv, seedTrades } from "./support/cfc-fixtures.mjs";

const H = 3600_000;

test("SF-1 pickIntent: the latest intent with the deal's ticket created before the position opened; none, null", () => {
  const intents = [
    { id: "a", kind: "open", ticket: 501, created_ms: 100_000, decision_key: null },
    { id: "b", kind: "place_limit", ticket: 501, created_ms: 500_000, decision_key: "k" },
    { id: "c", kind: "open", ticket: 501, created_ms: 9_000_000, decision_key: "later" },
    { id: "d", kind: "open", ticket: 777, created_ms: 4000 }
  ];
  assert.equal(pickIntent(intents, { position_ticket: 501, opened_ms: 600_000, closed_ms: 8_000_000 })?.id, "b");
  assert.equal(pickIntent(intents, { position_ticket: 501, opened_ms: 500_000 - 30_000 })?.id, "b", "a minute of clock slack");
  assert.equal(pickIntent(intents, { position_ticket: 501, opened_ms: null, closed_ms: 200_000 })?.id, "a", "no open time: the close");
  assert.equal(pickIntent(intents, { position_ticket: 999, opened_ms: 6000 }), null);
  assert.equal(pickIntent(intents, { position_ticket: null, opened_ms: 6000 }), null);
  assert.equal(pickIntent(intents, { position_ticket: 501, opened_ms: 20_000 }), null, "only intents before the position opened");
});

function intentsDb() {
  return database();
}
const addIntent = (db, id, kind, ticket, created, decisionKey = null) => db.prepare("INSERT INTO omega_intents (id, kind, payload, status, result, created_ms, updated_ms) VALUES (?, ?, ?, 'done', ?, ?, ?)")
  .run(id, kind, JSON.stringify({ side: "BUY", ...(decisionKey ? { decision_key: decisionKey } : {}) }), JSON.stringify({ ok: true, ticket }), created, created);

test("SF-2 readDealLinks: SELECT only, every ticket bound in chunks; a close intent or a missing ticket links nothing", async () => {
  const db = intentsDb();
  addIntent(db, "i-open", "open", 501, 1000, "dk-1");
  addIntent(db, "i-limit", "place_limit", 502, 1000);
  addIntent(db, "i-close", "close", 503, 1000, "dk-x");
  for (let t = 1000; t < 1120; t++) addIntent(db, `bulk-${t}`, "open", t, 1000);
  const env = d1(db);
  const seen = [];
  const spy = { prepare: (sql) => { seen.push(sql); return env.prepare(sql); } };
  const deals = [
    { deal_ticket: 1, position_ticket: 501, opened_ms: 2000, closed_ms: 3000 },
    { deal_ticket: 2, position_ticket: 502, opened_ms: 2000, closed_ms: 3000 },
    { deal_ticket: 3, position_ticket: 503, opened_ms: 2000, closed_ms: 3000 },
    { deal_ticket: 4, position_ticket: null, opened_ms: 2000, closed_ms: 3000 },
    ...Array.from({ length: 120 }, (_, i) => ({ deal_ticket: 100 + i, position_ticket: 1000 + i, opened_ms: 2000, closed_ms: 3000 }))
  ];
  const links = await readDealLinks(spy, deals);
  assert.deepEqual(links.get("1"), { intent_id: "i-open", kind: "open", decision_key: "dk-1" });
  assert.deepEqual(links.get("2"), { intent_id: "i-limit", kind: "place_limit", decision_key: null });
  assert.equal(links.has("3"), false, "a close intent is not the opening intent");
  assert.equal(links.has("4"), false);
  assert.equal(links.size, 122);
  assert.ok(seen.length === 3 && seen.every((q) => /^\s*SELECT/i.test(q)), `chunked SELECTs: ${seen.length}`);
  assert.deepEqual(await readDealLinks({ prepare: () => { throw new Error("no table"); } }, deals), new Map(), "never throws");
});

test("SF-3 dealLinkSummary: counts by the decision key against the ledger's candle keys; the old signal_id match beside it", () => {
  const deals = [{ deal_ticket: 1, signal_id: "abcdefghijkl" }, { deal_ticket: 2 }, { deal_ticket: 3 }, { deal_ticket: 4, signal_id: "ck-9" }];
  const links = new Map([["1", { intent_id: "x", kind: "open", decision_key: "ck-1" }], ["2", { intent_id: "y", kind: "open", decision_key: "ck-gone" }], ["3", { intent_id: "z", kind: "open", decision_key: null }]]);
  assert.deepEqual(dealLinkSummary(deals, links, new Set(["ck-1", "ck-9"])), {
    version: DEAL_LINK_VERSION, joined_to_an_intent: 3, with_a_decision_key: 2, matching_a_ledger_trade: 1, matching_by_signal_id: 1, path: DEAL_LINK_PATH
  });
  assert.deepEqual(dealLinkSummary([], new Map(), []), { version: DEAL_LINK_VERSION, joined_to_an_intent: 0, with_a_decision_key: 0, matching_a_ledger_trade: 0, matching_by_signal_id: 0, path: DEAL_LINK_PATH });
});

test("SF-4 the execution:fills pack matches a fill to its ledger trade by the ticket and the decision key; counts only, no ticket, no price", async () => {
  const env = await seedEnv();
  await seedTrades(env, { agent: "zone_pullback", n: 4, exits: [["stop", "stop"], ["target", "target"]] });
  const db = env.DB.db;
  for (const sql of EA_EXECUTION_SCHEMA_SQL) db.exec(sql);
  for (const col of ["source TEXT", "strategy TEXT", "account_ref TEXT"]) { try { db.exec(`ALTER TABLE ea_deals ADD COLUMN ${col}`); } catch { /* present */ } }
  const ck = db.prepare("SELECT candle_key FROM signal_ledger WHERE source = 'decision' ORDER BY opened_at DESC LIMIT 1").get().candle_key;
  addIntent(db, "i-ledger", "open", 880001, NOW - 6 * H, ck);
  addIntent(db, "i-old", "open", 880002, NOW - 6 * H);
  const deal = db.prepare("INSERT INTO ea_deals (deal_ticket, position_ticket, mode, side, volume, entry_price, exit_price, profit, reason, signal_id, opened_ms, closed_ms, received_at, source) VALUES (?, ?, 'real', 'BUY', 0.01, 4001.25, 4010.5, 9.25, 'tp', ?, ?, ?, ?, 'omega')");
  deal.run(990001, 880001, "abcdefghijkl", NOW - 5 * H, NOW - 4 * H, new Date(NOW).toISOString());
  deal.run(990002, 880002, "mnopqrstuvwx", NOW - 5 * H, NOW - 4 * H, new Date(NOW).toISOString());
  deal.run(990003, 880003, null, NOW - 5 * H, NOW - 4 * H, new Date(NOW).toISOString());
  const pack = await buildEvidencePack(env, "execution:fills", { now: NOW });
  const f = pack.sections.fills;
  assert.equal(f.deals, 3);
  assert.equal(f.with_a_signal, 2);
  assert.equal(f.matching_a_ledger_trade, 1, "by the ticket and the decision key");
  assert.deepEqual([f.link.joined_to_an_intent, f.link.with_a_decision_key, f.link.matching_a_ledger_trade, f.link.matching_by_signal_id], [2, 1, 1, 0]);
  const text = JSON.stringify(pack);
  for (const id of ["880001", "990001", "i-ledger", "abcdefghijkl", "4001.25", "4010.5"]) assert.ok(!text.includes(id), `${id} stays out of the pack`);
  assert.deepEqual(priceKeysIn(pack), []);
});
