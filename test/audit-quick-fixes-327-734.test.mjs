// Audit quick-fixes:
// - #327 minor follow-up: keep `pr_url` (https only) and `sha` in council-decisions REF_KEYS and surface in cfc-lifecycle.
// - #734 P1 follow-up: pendingPositionActions resolves co-pending rows per ticket safely (close > tightest valid SL > newest).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cleanUpdate, pollCouncilDecisions, platformStates, resetDecisionsSchemaForTests } from "../src/council-decisions.mjs";
import { readCouncilArchive } from "../src/cfc-lifecycle.mjs";
import { ensureSessionSchema, resetSessionSchemaForTests } from "../src/cfc-session.mjs";
import { resetCfcSchemaCacheForTests } from "../src/cfc-triggers.mjs";
import { ensurePositionSchema, pendingPositionActions, resetPositionSchemaCacheForTests } from "../src/position-actions.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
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

const NOW = Date.parse("2026-12-07T12:00:00Z");

test("QF1 (#327): cleanUpdate keeps https pr_url and sha, drops unsafe pr_url schemes", () => {
  const ok = cleanUpdate({
    schema: "typed_proposal.v1",
    proposal_id: "cp_1",
    state: "in_progress",
    at: "2026-12-07T11:00:00Z",
    refs: {
      intent_id: "int_1",
      pr_url: "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/896",
      sha: "7bfcc146",
      assignee: "owner"
    }
  });
  assert.deepEqual(ok.refs, {
    intent_id: "int_1",
    assignee: "owner",
    pr_url: "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/896",
    sha: "7bfcc146"
  });

  const unsafe = cleanUpdate({
    schema: "typed_proposal.v1",
    proposal_id: "cp_1",
    state: "in_progress",
    at: "2026-12-07T11:00:00Z",
    refs: { pr_url: "javascript:alert(1)", sha: "abc1234" }
  });
  assert.equal(unsafe.refs.pr_url, undefined);
  assert.equal(unsafe.refs.sha, "abc1234");
});

test("QF2 (#327): council archive proposalView surfaces platform pr_url and sha", async () => {
  resetSessionSchemaForTests();
  resetDecisionsSchemaForTests();
  resetCfcSchemaCacheForTests();
  const db = d1();
  await ensureSessionSchema(db);
  await db.prepare(`INSERT INTO council_sessions (id, topic_key, topic_text, type, question, state, participants, options, reason, created_by, created_ms, updated_ms)
    VALUES ('cfc_1', 't_1', 'Topic', 'review', 'Should we fix X?', 'closed', '[]', NULL, NULL, 'owner', ?, ?)`).bind(NOW - 10_000, NOW - 5_000).run();
  await db.prepare(`INSERT INTO council_proposals (id, session_id, option_id, kind, title, knob, from_value, value, spec, option_json, state, note, report_id, accepted_by, accepted_ms, updated_ms)
    VALUES ('cp_1', 'cfc_1', 'o1', 'repository_task', 'Fix X', NULL, NULL, NULL, 'spec', '{}', 'handed_off', NULL, 'rpt_1', 'owner', ?, ?)`).bind(NOW - 8_000, NOW - 5_000).run();

  const env = {
    DB: db,
    COUNCIL_DECISIONS_POLL: "on",
    AGENTS: {
      observe: async () => ({
        outcome: "succeeded",
        result: {
          available: true,
          origin: "xauusd",
          updates: [{
            schema: "typed_proposal.v1",
            proposal_id: "cp_1",
            state: "proposed",
            at: "2026-12-07T11:55:00Z",
            refs: {
              intent_id: "int_1",
              pr_url: "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/896",
              sha: "7bfcc146"
            }
          }],
          next_cursor: "c1"
        }
      })
    }
  };
  await pollCouncilDecisions(env, { now: NOW });
  const states = await platformStates(env, ["cp_1"]);
  assert.equal(states.cp_1.refs.pr_url, "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/896");
  assert.equal(states.cp_1.refs.sha, "7bfcc146");

  const archive = await readCouncilArchive(env, { now: NOW });
  const item = archive.items.find((x) => x.proposal?.id === "cp_1");
  assert.ok(item, "proposal present in archive");
  assert.equal(item.proposal.platform.pr_url, "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/896");
  assert.equal(item.proposal.platform.sha, "7bfcc146");
});

test("QF3 (#734 P1): pendingPositionActions prefers close first, then tightest valid SL per side", async () => {
  resetPositionSchemaCacheForTests();
  const db = d1();
  await ensurePositionSchema(db);
  const ins = async ({ id, ticket, side, action, sl, at_ms }) => {
    await db.prepare(`INSERT INTO position_actions (id, ticket, bar, at_ms, side, pips, price, action, rule, sl, tp, why, council, orig_sl, orig_tp, basis, status)
      VALUES (?, ?, 1, ?, ?, 10, 4105, ?, 'test', ?, NULL, 'why', NULL, 4090, 4120, 0, 'pending')`)
      .bind(id, ticket, at_ms, side, action, sl).run();
  };

  // Ticket 101 (BUY): older pm1 has tighter SL (4103) than newer pm (4100) -> pm1 wins.
  await ins({ id: "pm1:101:1", ticket: 101, side: "BUY", action: "sl", sl: 4103, at_ms: NOW - 20_000 });
  await ins({ id: "pm:101:2", ticket: 101, side: "BUY", action: "sl", sl: 4100, at_ms: NOW - 5_000 });

  // Ticket 102 (SELL): older pm1 has tighter SL (4107) than newer pm (4110) -> pm1 wins.
  await ins({ id: "pm1:102:1", ticket: 102, side: "SELL", action: "sl", sl: 4107, at_ms: NOW - 20_000 });
  await ins({ id: "pm:102:2", ticket: 102, side: "SELL", action: "sl", sl: 4110, at_ms: NOW - 5_000 });

  // Ticket 103 (BUY): older close beats newer sl.
  await ins({ id: "pm1:103:1", ticket: 103, side: "BUY", action: "close", sl: null, at_ms: NOW - 25_000 });
  await ins({ id: "pm:103:2", ticket: 103, side: "BUY", action: "sl", sl: 4102, at_ms: NOW - 5_000 });

  const picked = await pendingPositionActions(db, { now: NOW });
  const byTicket = Object.fromEntries(picked.map((r) => [r.ticket, r]));
  assert.equal(byTicket[101].id, "pm1:101:1");
  assert.equal(byTicket[101].sl, 4103);
  assert.equal(byTicket[102].id, "pm1:102:1");
  assert.equal(byTicket[102].sl, 4107);
  assert.equal(byTicket[103].id, "pm1:103:1");
  assert.equal(byTicket[103].action, "close");
});
