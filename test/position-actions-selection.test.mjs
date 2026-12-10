// RT1 (#932 F3, #734 P1, #756): every branch of pendingPositionActions' per-ticket selection (src/position-actions.mjs),
// pinned as it stands. QF3 (test/audit-quick-fixes-327-734.test.mjs) pins close-over-sl and the tightest sl per side.
//
// Note: the selection knows no price and no live stop. "Valid" here is only a finite, positive sl; a tightest sl on the
// wrong side of price or looser than the live stop is chosen, then planIntents drops it (pm_dropped) and the broker sync
// marks it skipped; the co-pending row that was not chosen stays pending and is chosen on the next sync (ST-4, ST-5).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensurePositionSchema, pendingPositionActions, markPositionActions, resetPositionSchemaCacheForTests, ACTION_TTL_MS } from "../src/position-actions.mjs";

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
const NOW = Date.parse("2026-12-08T12:00:00Z");
async function seed(rows) {
  resetPositionSchemaCacheForTests();
  const db = d1();
  await ensurePositionSchema(db);
  for (const r of rows) {
    await db.prepare(`INSERT INTO position_actions (id, ticket, bar, at_ms, side, pips, price, action, rule, sl, tp, why, council, orig_sl, orig_tp, basis, status)
      VALUES (?, ?, 1, ?, ?, 10, 100, ?, 'test', ?, ?, 'why', NULL, 90, 120, 0, ?)`).bind(r.id, r.ticket ?? 1, r.at_ms ?? NOW - 10_000, r.side ?? "BUY", r.action, r.sl ?? null, r.tp ?? null, r.status ?? "pending").run();
  }
  return db;
}
const ids = async (db, now = NOW) => (await pendingPositionActions(db, { now })).map((r) => r.id).sort();

test("ST-1 one row per ticket: returned as is, whatever its action; tickets never mix", async () => {
  const db = await seed([
    { id: "pm:1:1", ticket: 1, action: "sl", sl: 95 },
    { id: "pm:2:1", ticket: 2, action: "tp", tp: 130 },
    { id: "pm:3:1", ticket: 3, action: "close" },
    { id: "pm1:4:1", ticket: 4, side: "SELL", action: "sl", sl: 0 }
  ]);
  assert.deepEqual(await ids(db), ["pm1:4:1", "pm:1:1", "pm:2:1", "pm:3:1"], "a lone row is not validated here (even sl 0)");
});

test("ST-2 close beats every sl and tp of its ticket, newest close first; other tickets untouched", async () => {
  const db = await seed([
    { id: "pm:1:1", ticket: 1, action: "close", at_ms: NOW - 50_000 },
    { id: "pm1:1:2", ticket: 1, action: "close", at_ms: NOW - 40_000 },
    { id: "pm:1:3", ticket: 1, action: "sl", sl: 99, at_ms: NOW - 1_000 },
    { id: "pm:1:4", ticket: 1, action: "tp", tp: 101, at_ms: NOW - 500 },
    { id: "pm:2:1", ticket: 2, action: "sl", sl: 97, at_ms: NOW - 2_000 },
    { id: "pm1:2:2", ticket: 2, action: "sl", sl: 96, at_ms: NOW - 1_000 }
  ]);
  const out = await pendingPositionActions(db, { now: NOW });
  assert.deepEqual(out.map((r) => r.id).sort(), ["pm1:1:2", "pm:2:1"], "ticket 1: the newest close; ticket 2: its tightest BUY sl (97 > 96)");
});

test("ST-3 the tightest sl per side: highest for a BUY, lowest for a SELL, across any number of rows", async () => {
  const db = await seed([
    { id: "a", ticket: 1, side: "BUY", action: "sl", sl: 95, at_ms: NOW - 3_000 },
    { id: "b", ticket: 1, side: "BUY", action: "sl", sl: 97, at_ms: NOW - 20_000 },
    { id: "c", ticket: 1, side: "BUY", action: "sl", sl: 96, at_ms: NOW - 1_000 },
    { id: "d", ticket: 2, side: "SELL", action: "sl", sl: 105, at_ms: NOW - 3_000 },
    { id: "e", ticket: 2, side: "SELL", action: "sl", sl: 103, at_ms: NOW - 20_000 },
    { id: "f", ticket: 2, side: "SELL", action: "sl", sl: 104, at_ms: NOW - 1_000 },
    { id: "g", ticket: 3, side: "sell", action: "sl", sl: 104, at_ms: NOW - 2_000 },
    { id: "h", ticket: 3, side: "sell", action: "sl", sl: 103, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["b", "e", "h"], "the side is read case-insensitively");
});

test("ST-4 a non-finite or non-positive sl never takes part; with fewer than two valid sl rows the newest row is returned", async () => {
  // Two invalid and one valid sl: only one valid, so the newest row (an invalid one) is returned as it stands.
  const db = await seed([
    { id: "ok", ticket: 1, action: "sl", sl: 96, at_ms: NOW - 30_000 },
    { id: "zero", ticket: 1, action: "sl", sl: 0, at_ms: NOW - 20_000 },
    { id: "null", ticket: 1, action: "sl", sl: null, at_ms: NOW - 1_000 },
    // Two valid among three: the invalid one is skipped and the tightest valid wins.
    { id: "v1", ticket: 2, action: "sl", sl: 95, at_ms: NOW - 30_000 },
    { id: "v2", ticket: 2, action: "sl", sl: 97, at_ms: NOW - 20_000 },
    { id: "neg", ticket: 2, action: "sl", sl: -1, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["null", "v2"]);
});

test("ST-5 no price and no live stop are known here: the tightest sl is chosen even past price; the others stay pending and come next", async () => {
  // A BUY at about 100: 101 is above price (wrong side), 97 is valid. 101 is the tightest, so it is chosen.
  const db = await seed([
    { id: "wrong", ticket: 1, action: "sl", sl: 101, at_ms: NOW - 20_000 },
    { id: "valid", ticket: 1, action: "sl", sl: 97, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["wrong"]);
  // The sync marks the chosen one skipped (planIntents dropped it); the other was never marked and is chosen next.
  await markPositionActions(db, ["wrong"], "skipped");
  assert.deepEqual(await ids(db), ["valid"]);
});

test("ST-6 mixed sl and tp rows: a tp row never competes; with one valid sl the newest row wins, whatever its action", async () => {
  const db = await seed([
    { id: "sl", ticket: 1, action: "sl", sl: 97, at_ms: NOW - 20_000 },
    { id: "tp", ticket: 1, action: "tp", tp: 110, sl: 98, at_ms: NOW - 1_000 },
    { id: "sl2a", ticket: 2, action: "sl", sl: 96, at_ms: NOW - 30_000 },
    { id: "sl2b", ticket: 2, action: "sl", sl: 95, at_ms: NOW - 20_000 },
    { id: "tp2", ticket: 2, action: "tp", tp: 110, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["sl2a", "tp"], "ticket 1: newest (the tp, its own sl not compared); ticket 2: two valid sl rows, the tightest");
});

test("ST-7 two valid sl rows with no known side: the newest row", async () => {
  const db = await seed([
    { id: "old", ticket: 1, side: "", action: "sl", sl: 97, at_ms: NOW - 20_000 },
    { id: "new", ticket: 1, side: "", action: "sl", sl: 95, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["new"]);
});

test("ST-8 ties: an equal sl keeps the newer row (strictly tighter only replaces it)", async () => {
  const db = await seed([
    { id: "older", ticket: 1, action: "sl", sl: 97, at_ms: NOW - 20_000 },
    { id: "newer", ticket: 1, action: "sl", sl: 97, at_ms: NOW - 1_000 },
    { id: "s-older", ticket: 2, side: "SELL", action: "sl", sl: 103, at_ms: NOW - 20_000 },
    { id: "s-newer", ticket: 2, side: "SELL", action: "sl", sl: 103, at_ms: NOW - 1_000 }
  ]);
  assert.deepEqual(await ids(db), ["newer", "s-newer"]);
});

test("ST-9 the TTL: a row exactly ACTION_TTL_MS old is no longer pending for selection; one just inside is; non-pending rows never", async () => {
  assert.equal(ACTION_TTL_MS, 6 * 60_000);
  const db = await seed([
    { id: "edge", ticket: 1, action: "sl", sl: 99, at_ms: NOW - ACTION_TTL_MS },
    { id: "inside", ticket: 1, action: "sl", sl: 95, at_ms: NOW - ACTION_TTL_MS + 1 },
    { id: "done", ticket: 2, action: "close", status: "applied" },
    { id: "skip", ticket: 2, action: "sl", sl: 96, status: "skipped" }
  ]);
  assert.deepEqual(await ids(db), ["inside"], "the expired 99 no longer competes with 95");
  assert.deepEqual(await ids(db, NOW + 1), [], "a millisecond later both are past the TTL");
});
