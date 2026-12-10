// RT1 (#734 audit P1 "throttle repeated modify_* retries on deterministic refusals", #756, #932 F3): src/pm-refusal-throttle.mjs
// and its use in withAttempt (src/omega-broker.mjs). PM_REFUSAL_THROTTLE_MODE: code default off, wrangler record, FS1 row.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pmRefusalThrottleMode, deterministicRefusal, refusalHold, REFUSAL_THROTTLE_RULE, REFUSAL_THROTTLE_KINDS, REFUSAL_THROTTLE_REASONS, PM_REFUSAL_THROTTLE_MODES } from "../src/pm-refusal-throttle.mjs";
import { withAttempt, CLOSE_MAX_ATTEMPTS } from "../src/omega-broker.mjs";
import { STOP_COMMAND_MS } from "../src/omega-engine.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-08T12:00:00Z");

function d1() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("CREATE TABLE omega_intents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, result TEXT, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL)");
  raw.exec("CREATE TABLE omega_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ms INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT)");
  const sqls = [];
  return {
    raw, sqls,
    prepare(sql) {
      sqls.push(sql);
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = raw.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return raw.prepare(sql).get(...params) ?? null; },
        async all() { return { results: raw.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const put = (db, id, kind, status, error, updated) => db.raw.prepare("INSERT INTO omega_intents (id, kind, payload, status, result, created_ms, updated_ms) VALUES (?, ?, '{}', ?, ?, ?, ?)")
  .run(id, kind, status, error === undefined ? null : JSON.stringify({ ok: status === "done", error }), updated - 1000, updated);
const events = (db) => db.raw.prepare("SELECT action, detail FROM omega_events").all().map((r) => ({ action: r.action, ...JSON.parse(r.detail) }));

test("RT1-1 the switch: off by default, record and on only by name; the rule's numbers and their sources", () => {
  assert.deepEqual([...PM_REFUSAL_THROTTLE_MODES], ["off", "record", "on"]);
  assert.equal(pmRefusalThrottleMode({}), "off");
  assert.equal(pmRefusalThrottleMode({ PM_REFUSAL_THROTTLE_MODE: " ON " }), "on");
  assert.equal(pmRefusalThrottleMode({ PM_REFUSAL_THROTTLE_MODE: "record" }), "record");
  assert.equal(pmRefusalThrottleMode({ PM_REFUSAL_THROTTLE_MODE: "yes" }), "off");
  assert.equal(REFUSAL_THROTTLE_RULE.hold_ms, STOP_COMMAND_MS, "the hold is the commanded-stop window");
  assert.equal(REFUSAL_THROTTLE_RULE.hold_ms, 5 * 60_000);
  assert.equal(CLOSE_MAX_ATTEMPTS, 10, "the retry cap the #734 audit named");
  assert.deepEqual([...REFUSAL_THROTTLE_KINDS], ["modify_sl", "modify_tp", "modify_sltp"]);
  // wrangler record; FS1 row in plans, code default off, the AI Worker's env (where OmegaGateway.bridgeSync runs).
  assert.match(read("wrangler.jsonc"), /"PM_REFUSAL_THROTTLE_MODE": "record",/);
  const row = FEATURE_SWITCHES.find((x) => x.key === "PM_REFUSAL_THROTTLE_MODE");
  assert.ok(row);
  assert.deepEqual([row.group, row.default_value, row.config_value, row.worker, row.era_switch], ["plans", "off", "record", "ai", false]);
  assert.deepEqual(["on", "record", "off", "x", undefined].map((v) => row.read(v)), ["on", "record", "off", "off", "off"]);
});

test("RT1-2 which refusals count: the EA's deterministic ModifyRefusal reasons and the broker's invalid stops; nothing else", () => {
  for (const r of ["sl_removal_forbidden", "sl_widening_forbidden", "sl_wrong_side", "tp_wrong_side", "stops_level", "freeze_level"]) {
    assert.equal(deterministicRefusal(`refused: ${r}`), r, r);
    // Each is one of the EA's own ModifyRefusal reasons (ea/mt5/OmegaExecutor.mq5).
    assert.match(read("ea/mt5/OmegaExecutor.mq5"), new RegExp(`"refused: ${r}"`), r);
  }
  assert.equal(deterministicRefusal("Invalid stops"), "invalid_stops", "trade.ResultRetcodeDescription() for retcode 10016");
  assert.equal(deterministicRefusal("invalid stop"), "invalid_stops");
  assert.deepEqual(REFUSAL_THROTTLE_REASONS.length, 7);
  for (const e of ["refused: no_price", "refused: margin", "Requote", "Market is closed", "", null, undefined, "timeout"]) assert.equal(deterministicRefusal(e), null, String(e));
});

test("RT1-3 refusalHold: the newest attempt's deterministic refusal holds for hold_ms; anything else never holds", () => {
  const H = REFUSAL_THROTTLE_RULE.hold_ms;
  const failed = (id, error, at) => ({ id, status: "failed", result: JSON.stringify({ ok: false, error }), updated_ms: at });
  const rows = [failed("ms:1:be", "refused: stops_level", NOW - 60_000)];
  assert.deepEqual(refusalHold("modify_sl", rows, { now: NOW }), { hold: true, reason: "stops_level", refused_id: "ms:1:be", until_ms: NOW - 60_000 + H });
  assert.equal(refusalHold("modify_sl", rows, { now: NOW - 60_000 + H }), null, "exactly at the end of the hold: sent again");
  assert.equal(refusalHold("close", rows, { now: NOW }), null, "only the modifies");
  assert.equal(refusalHold("modify_sl", [failed("x", "refused: no_price", NOW - 1000)], { now: NOW }), null, "a transient refusal keeps today's retry");
  assert.equal(refusalHold("modify_sl", [{ id: "x", status: "expired", result: null, updated_ms: NOW - 1000 }], { now: NOW }), null, "never answered: retried");
  // The newest attempt decides: an older refusal followed by a newer non-deterministic failure does not hold.
  assert.equal(refusalHold("modify_sltp", [failed("x", "Invalid stops", NOW - 50_000), failed("x:1", "refused: no_price", NOW - 10_000)], { now: NOW }), null);
  assert.equal(refusalHold("modify_tp", [failed("x:1", "refused: tp_wrong_side", NOW - 10_000), failed("x", "refused: no_price", NOW - 50_000)], { now: NOW }).reason, "tp_wrong_side");
  assert.equal(refusalHold("modify_sl", [], { now: NOW }), null);
  assert.equal(refusalHold("modify_sl", [{ id: "x", status: "failed", result: "not json", updated_ms: NOW }], { now: NOW }), null);
});

test("RT1-4 withAttempt off: the query and the retry exactly as before (no result read, a refusal re-sent at once)", async () => {
  const db = d1();
  put(db, "ms:1:be", "modify_sl", "failed", "refused: sl_wrong_side", NOW - 5_000);
  const it = { id: "ms:1:be", kind: "modify_sl", ticket: 1 };
  assert.deepEqual(await withAttempt(db, it, { now: NOW }), { ...it, id: "ms:1:be:1" });
  assert.deepEqual(await withAttempt(db, it), { ...it, id: "ms:1:be:1" }, "no options: off");
  assert.ok(db.sqls.every((q) => q === "SELECT id, status FROM omega_intents WHERE id = ? OR id LIKE ?"), "off reads exactly today's columns");
  assert.deepEqual(events(db), []);
});

test("RT1-5 withAttempt on: a deterministic refusal holds the same modify for the hold, said once; a new id, a close, an entry never held", async () => {
  const db = d1();
  put(db, "ms:1:be", "modify_sl", "failed", "refused: stops_level", NOW - 30_000);
  const it = { id: "ms:1:be", kind: "modify_sl", ticket: 1 };
  assert.equal(await withAttempt(db, it, { throttle: "on", now: NOW }), null, "held");
  assert.equal(await withAttempt(db, it, { throttle: "on", now: NOW + 5_000 }), null, "held on the next sync too");
  const ev = events(db);
  assert.equal(ev.length, 1, "said once, not every sync");
  assert.deepEqual([ev[0].action, ev[0].mode, ev[0].held, ev[0].refusal, ev[0].refused_id, ev[0].attempts, ev[0].hold_ms], ["pm_refusal_throttle", "on", true, "stops_level", "ms:1:be", 1, 5 * 60_000]);
  assert.ok(!/\d{4}\.\d/.test(JSON.stringify(ev[0])), "no price in the event");
  // After the hold: the next attempt goes, with its attempt suffix.
  assert.deepEqual(await withAttempt(db, it, { throttle: "on", now: NOW - 30_000 + REFUSAL_THROTTLE_RULE.hold_ms }), { ...it, id: "ms:1:be:1" });
  // A new plan (another id) is never held; nor a non-modify, nor an entry.
  assert.deepEqual(await withAttempt(db, { id: "ms:1:be2", kind: "modify_sl" }, { throttle: "on", now: NOW }), { id: "ms:1:be2", kind: "modify_sl" });
  put(db, "close:1", "close", "failed", "refused: stops_level", NOW - 1_000);
  assert.deepEqual(await withAttempt(db, { id: "close:1", kind: "close" }, { throttle: "on", now: NOW }), { id: "close:1:1", kind: "close" });
  assert.deepEqual(await withAttempt(db, { id: "open:9", kind: "open" }, { throttle: "on", now: NOW }), { id: "open:9", kind: "open" });
  // The in-flight and cap rules come first, as before.
  put(db, "ms:2:be", "modify_sl", "sent", null, NOW - 1_000);
  assert.equal(await withAttempt(db, { id: "ms:2:be", kind: "modify_sl" }, { throttle: "on", now: NOW }), null);
});

test("RT1-6 withAttempt record: nothing held, the re-send that on would have held is said once (would_hold)", async () => {
  const db = d1();
  put(db, "pm:1:s:5", "modify_sltp", "failed", "Invalid stops", NOW - 30_000);
  const it = { id: "pm:1:s:5", kind: "modify_sltp", ticket: 1 };
  assert.deepEqual(await withAttempt(db, it, { throttle: "record", now: NOW }), { ...it, id: "pm:1:s:5:1" }, "record sends as off does");
  const ev = events(db);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].mode, ev[0].would_hold, ev[0].held, ev[0].refusal], ["record", true, undefined, "invalid_stops"]);
  // A transient refusal: no event at all.
  put(db, "pm:2:s:5", "modify_sl", "failed", "refused: no_price", NOW - 30_000);
  await withAttempt(db, { id: "pm:2:s:5", kind: "modify_sl" }, { throttle: "record", now: NOW });
  assert.equal(events(db).length, 1);
});

test("RT1-7 wiring and the engine hashes", () => {
  assert.match(read("src/omega-broker.mjs"), /const attempt = await withAttempt\(db, planned, \{ throttle: pmRefusalThrottleMode\(env\), now \}\);/);
  // OmegaGateway.bridgeSync resolves the FS1 overrides first (this.fs()), so the owner's flip reaches the sync.
  assert.match(read("src/index.ts"), /async bridgeSync\([^)]*\): Promise<JsonObject> \{\n    await this\.fs\(\);/);
  // withAttempt is not a hashed name (src/ledger-omega4.mjs omega-broker list): both hashes as on main 5e4b833.
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["e240305d", "88a589e8"]);
});
