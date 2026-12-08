// RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §6 Audit, §7): the append-only improvement ledger
// (src/improvement-ledger.mjs), its closer and the weekly report (src/rsi-report.mjs), the RSI_MODE switch and the wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  IMPROVEMENT_LEDGER_SCHEMA_SQL, RSI_LEDGER_VERSION, canonicalJson, ensureImprovementLedgerSchema, recordImprovement,
  recordRollback, rsiMode, stateHash, summaryOf, validationOf
} from "../src/improvement-ledger.mjs";
import {
  RSI_REPORT_KEY, RSI_REPORT_VERSION, closeDueImprovements, readRsiReport, rsiReportOf, runRsiReportStep, weekStartMs
} from "../src/rsi-report.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 7, 3, 0); // Monday 2026-12-07 03:00Z
const REC = (db, extra = {}) => ({ RSI_MODE: "record", DB: db, ...extra });
const rows = (db) => db.raw.prepare("SELECT * FROM improvement_ledger ORDER BY id").all();

test("RSI-1 RSI_MODE: off by default, record only when set; the FS1 entry reads it the same way", () => {
  assert.equal(rsiMode({}), "off");
  assert.equal(rsiMode({ RSI_MODE: "record" }), "record");
  assert.equal(rsiMode({ RSI_MODE: " RECORD " }), "record");
  for (const v of ["on", "freeze", "yes", "", null]) assert.equal(rsiMode({ RSI_MODE: v }), "off");
  const sw = FEATURE_SWITCHES.find((x) => x.key === "RSI_MODE");
  assert.ok(sw, "RSI_MODE is an FS1 switch");
  assert.deepEqual([sw.values, sw.default_value, sw.config_value, sw.group], [["record", "off"], "off", "record", "knowledge"]);
  for (const v of ["record", "off", "on", undefined, "RECORD"]) assert.equal(sw.read(v), rsiMode({ RSI_MODE: v }), `RSI-FS ${v}`);
  assert.match(read("wrangler.jsonc"), /"RSI_MODE": "record"/);
});

test("RSI-2 a change is recorded once, with before/after hashes, a price-free summary and no identity; off writes nothing", async () => {
  const db = d1();
  assert.deepEqual(await recordImprovement({ DB: db }, { loop: "witness_tuning", subsystem: "decision_weights", summary: "x" }), { status: "off" });
  assert.throws(() => db.raw.prepare("SELECT 1 FROM improvement_ledger").all(), "off creates no table");
  const before = { weights: { a: 1, b: 2 } }, after = { weights: { b: 2.5, a: 1 } };
  const w = await recordImprovement(REC(db), {
    loop: "witness_tuning", subsystem: "decision_weights", before, after, now: NOW,
    summary: "raised the GMI witness weight; old stop near 4021.5 and $3,998",
    validation: { n: 42, replay_delta_r: 0.08, actor: "someone", nested: { email: "a@b", price: 4010, note: "entry 4012" } }
  });
  assert.equal(w.status, "written");
  const [r] = rows(db);
  assert.equal(r.loop, "witness_tuning");
  assert.equal(r.level, "L1");
  assert.equal(r.subsystem, "decision_weights");
  assert.equal(r.before_hash, await stateHash(before));
  assert.equal(r.after_hash, await stateHash({ weights: { a: 1, b: 2.5 } }), "the hash is of the canonical JSON: key order does not matter");
  assert.match(r.before_hash, /^[0-9a-f]{16}$/);
  assert.equal(r.summary, "raised the GMI witness weight; old stop near [n] and [n]");
  assert.deepEqual(JSON.parse(r.validation_json), { n: 42, replay_delta_r: 0.08, nested: { note: "entry [n]" } });
  assert.equal(r.applied_at, new Date(NOW).toISOString());
  assert.equal(r.window_end, new Date(NOW + 7 * DAY).toISOString());
  assert.deepEqual([r.rolled_back, r.closed_at, r.realised_json, r.ledger_version], [0, null, null, RSI_LEDGER_VERSION]);
  // the same change again (same key) is written once
  const again = await recordImprovement(REC(db), { loop: "witness_tuning", subsystem: "decision_weights", before, after, now: NOW, summary: "again" });
  assert.equal(again.status, "duplicate");
  assert.equal(rows(db).length, 1);
  // an unknown subsystem or level, or no loop, is skipped
  for (const bad of [{ loop: "x", subsystem: "nope" }, { loop: "x", subsystem: "council", level: "L9" }, { subsystem: "council" }]) {
    assert.equal((await recordImprovement(REC(db), { summary: "s", ...bad })).status, "skipped");
  }
  // never throws: a failing database answers "failed"
  const broken = { prepare: () => { throw new Error("d1 down"); } };
  assert.equal((await recordImprovement(REC(broken), { loop: "x", subsystem: "council", summary: "s" })).status, "failed");
});

test("RSI-3 append-only: a rollback closes the open row only, never rewrites before/after; no other UPDATE or DELETE exists", async () => {
  const db = d1();
  await recordImprovement(REC(db), { loop: "council_knobs", subsystem: "council", before: { k: 1 }, after: { k: 2 }, summary: "k up", now: NOW - DAY, key: "c1" });
  await recordImprovement(REC(db), { loop: "council_knobs", subsystem: "council", before: { k: 2 }, after: { k: 3 }, summary: "k up again", now: NOW, key: "c2" });
  const snapshot = rows(db).map((r) => [r.before_hash, r.after_hash, r.summary, r.validation_json]);
  // the latest open row of the loop
  assert.deepEqual(await recordRollback(REC(db), { loop: "council_knobs", reason: "objective fell below 4000 tolerance", now: NOW + 1000 }), { status: "closed" });
  let [a, b] = rows(db);
  assert.deepEqual([a.rolled_back, b.rolled_back], [0, 1]);
  assert.deepEqual(JSON.parse(b.realised_json), { rollback: true, reason: "objective fell below [n] tolerance" });
  // a closed row is never touched again; the next rollback takes the next open row, or reports none
  assert.deepEqual(await recordRollback(REC(db), { loop: "council_knobs", key: "c2", now: NOW + 2000 }), { status: "no_open_row" });
  assert.deepEqual(await recordRollback(REC(db), { loop: "council_knobs", key: "c1", now: NOW + 3000 }), { status: "closed" });
  assert.deepEqual(await recordRollback(REC(db), { loop: "council_knobs", now: NOW + 4000 }), { status: "no_open_row" });
  assert.deepEqual(rows(db).map((r) => [r.before_hash, r.after_hash, r.summary, r.validation_json]), snapshot, "before/after, summary and validation unchanged");
  assert.deepEqual(await recordRollback({ DB: db }, { loop: "council_knobs" }), { status: "off" });
  // the modules' SQL: INSERT, the closing UPDATEs (each WHERE closed_at IS NULL, never setting before/after), SELECTs and
  // the one retention DELETE (closed rows past the retention only, RSI-9)
  for (const f of ["src/improvement-ledger.mjs", "src/rsi-report.mjs", "src/rsi-adapters.mjs"]) {
    const src = read(f);
    assert.doesNotMatch(src, /DROP TABLE|INSERT OR REPLACE/i, f);
    const deletes = [...src.matchAll(/DELETE FROM improvement_ledger[^"`]*/g)].map((m) => m[0]);
    assert.ok(deletes.every((d) => /WHERE closed_at IS NOT NULL AND closed_at < \?/.test(d)), `${f}: only the retention DELETE of closed rows`);
    assert.equal(deletes.length, f === "src/improvement-ledger.mjs" ? 1 : 0, f);
    for (const m of src.matchAll(/UPDATE improvement_ledger SET ([^"`]*?) WHERE ([^"`]*)/g)) {
      assert.doesNotMatch(m[1], /before_hash|after_hash|summary|validation_json|applied_at|loop\s*=/, `${f}: ${m[1]}`);
      assert.match(m[2], /closed_at IS NULL/, `${f}: only an open row`);
    }
  }
});

test("RSI-4 the migration records the run-time schema; the schema is idempotent", async () => {
  const db = d1();
  await ensureImprovementLedgerSchema(db);
  await ensureImprovementLedgerSchema(db);
  const fresh = d1();
  fresh.raw.exec(read("migrations/0032_improvement_ledger.sql"));
  const cols = (x) => x.raw.prepare("PRAGMA table_info(improvement_ledger)").all().map((c) => [c.name, c.type, c.notnull, c.pk]);
  assert.deepEqual(cols(fresh), cols(db));
  assert.deepEqual(cols(db).map((c) => c[0]), ["id", "change_key", "loop", "level", "subsystem", "before_hash", "after_hash", "summary", "validation_json", "applied_at", "window_end", "realised_json", "rolled_back", "closed_at", "ledger_version"]);
  const idx = (x) => x.raw.prepare("PRAGMA index_list(improvement_ledger)").all().map((i) => i.name).filter((n) => n.startsWith("idx_")).sort();
  assert.deepEqual(idx(fresh), idx(db));
  assert.equal(IMPROVEMENT_LEDGER_SCHEMA_SQL.length, 4);
});

test("RSI-5 helpers: canonical JSON, the price-free summary and the identity-free validation", async () => {
  assert.equal(canonicalJson({ b: [ { y: 1, x: 2 } ], a: null }), '{"a":null,"b":[{"x":2,"y":1}]}');
  assert.equal(await stateHash(null), null);
  assert.equal(await stateHash({ a: 1, b: 2 }), await stateHash({ b: 2, a: 1 }));
  assert.equal(summaryOf("weight 0.62 -> 0.70 over 14 days, n 120, near 4015.2"), "weight 0.62 -> 0.70 over 14 days, n [n], near [n]", "any 3-5 digit number reads as a price and is masked");
  assert.equal(summaryOf(""), "change");
  assert.equal(summaryOf("x".repeat(500)).length, 240);
  assert.deepEqual(validationOf({ owner: "o", user_id: 1, approved_by: "p", n: 3, list: [{ tp1: 4000, r: 0.2 }] }), { n: 3, list: [{ r: 0.2 }] });
});

test("RSI-6 the closer: a row whose window ended is closed once with its before/after reading of closed trades", async () => {
  const db = d1();
  db.raw.exec("CREATE TABLE signal_ledger (id INTEGER PRIMARY KEY, status TEXT, r_tp1 REAL, closed_at TEXT)");
  const put = (at, r, status = "closed") => db.raw.prepare("INSERT INTO signal_ledger (status, r_tp1, closed_at) VALUES (?, ?, ?)").run(status, r, new Date(at).toISOString());
  const applied = NOW - 8 * DAY;
  // before the change (the same 7-day span): two trades, mean 0.5; inside the window: three trades, mean 1.0
  put(applied - 3 * DAY, 0.2); put(applied - 1 * DAY, 0.8);
  put(applied + 1 * DAY, 1.5); put(applied + 2 * DAY, 0.5); put(applied + 3 * DAY, 1.0);
  put(applied + 2 * DAY, 9, "open"); put(applied + 10 * DAY, 9); // not closed, and after the window: neither counts
  await recordImprovement(REC(db), { loop: "room_tuning", subsystem: "council", before: { g: 1 }, after: { g: 2 }, summary: "guardrail", now: applied, windowDays: 7, key: "r1" });
  await recordImprovement(REC(db), { loop: "room_tuning", subsystem: "council", after: { g: 3 }, summary: "still open", now: NOW - DAY, windowDays: 7, key: "r2" });
  const c = await closeDueImprovements(REC(db), { now: NOW });
  assert.deepEqual(c, { status: "ok", due: 1, closed: 1 });
  const [r1, r2] = rows(db);
  const x = JSON.parse(r1.realised_json);
  assert.deepEqual([x.kind, x.metric, x.window, x.before, x.delta], ["observational", "mean_r_tp1", { n: 3, mean_r: 1 }, { n: 2, mean_r: 0.5 }, 0.5]);
  assert.equal(r1.closed_at, new Date(NOW).toISOString());
  assert.equal(r2.closed_at, null, "a window still running stays open");
  // a second run closes nothing more; off does nothing
  assert.deepEqual(await closeDueImprovements(REC(db), { now: NOW }), { status: "ok", due: 0, closed: 0 });
  assert.deepEqual(await closeDueImprovements({ DB: db }, { now: NOW + 30 * DAY }), { status: "off" });
});

test("RSI-7 the weekly report: per loop, price-free and actor-free, built once on a Monday; the reader answers from one KV key", async () => {
  assert.equal(weekStartMs(NOW), Date.UTC(2026, 11, 7));
  assert.equal(weekStartMs(Date.UTC(2026, 11, 13, 23, 59)), Date.UTC(2026, 11, 7), "Sunday belongs to the week that began on Monday");
  const db = d1(), store = kv();
  db.raw.exec("CREATE TABLE signal_ledger (id INTEGER PRIMARY KEY, status TEXT, r_tp1 REAL, closed_at TEXT)");
  const lastWeek = Date.UTC(2026, 11, 2);
  await recordImprovement(REC(db), { loop: "witness_tuning", subsystem: "decision_weights", after: { a: 1 }, summary: "w1", now: lastWeek, windowDays: 3, key: "w1" });
  await recordImprovement(REC(db), { loop: "witness_tuning", subsystem: "decision_weights", after: { a: 2 }, summary: "w2", now: lastWeek + DAY, key: "w2" });
  await recordImprovement(REC(db), { loop: "pm_line_breaker", subsystem: "execution", after: { off: ["x"] }, summary: "line off", now: lastWeek + 2 * DAY, key: "b1" });
  await recordRollback(REC(db), { loop: "witness_tuning", key: "w2", reason: "worse", now: lastWeek + 2 * DAY });
  await closeDueImprovements(REC(db), { now: lastWeek + 4 * DAY });
  const env = REC(db, { SIGNAL_CACHE: store });
  assert.deepEqual(await runRsiReportStep(env, { now: NOW + DAY }), { status: "not_monday" });
  const w = await runRsiReportStep(env, { now: NOW });
  assert.equal(w.status, "written");
  const rep = JSON.parse(store.m.get(RSI_REPORT_KEY));
  assert.equal(rep.version, RSI_REPORT_VERSION);
  assert.deepEqual(rep.week, { start: "2026-11-30T00:00:00.000Z", end: "2026-12-07T00:00:00.000Z" });
  assert.deepEqual(rep.totals, { applied: 3, rolled_back: 1, closed_with_effect: 1 });
  assert.deepEqual(rep.loops.witness_tuning, { level: "L1", subsystem: "decision_weights", applied: 2, rolled_back: 1, open: 0, closed_with_effect: 1, mean_delta_r: null });
  assert.equal(rep.breaker_events, 1);
  assert.deepEqual([rep.holdout, rep.frozen_loops, rep.l3_proposals_waiting], [{ status: "pending_p2", score: null }, [], null]);
  // once per week
  assert.equal((await runRsiReportStep(env, { now: NOW + 3_600_000 })).status, "done");
  // price-free and actor-free: no price-like number in any string, no identity key
  const text = JSON.stringify(rep);
  assert.doesNotMatch(text, /"(actor|owner|user|email|price|entry|stop|tp1|tp2)"/);
  for (const s of text.match(/"[^"]*"/g)) if (!/^"\d{4}-\d{2}-\d{2}T/.test(s)) assert.doesNotMatch(s, /\b\d{3,5}(\.\d+)?\b/, s);
  // the reader: the report key (P2 adds the meta and breaker keys beside it, RSM-7); nothing stored answers an empty,
  // well-formed value
  assert.deepEqual(await readRsiReport(env), { version: RSI_REPORT_VERSION, mode: "record", meta_mode: "off", breaker_mode: "off", report: rep, meta: null, breaker: null });
  assert.deepEqual(await readRsiReport({ SIGNAL_CACHE: kv() }), { version: RSI_REPORT_VERSION, mode: "off", meta_mode: "off", breaker_mode: "off", report: null, meta: null, breaker: null });
  assert.deepEqual(await runRsiReportStep({ ...env, RSI_MODE: "off" }, { now: NOW }), { status: "off" });
  // the pure builder with nothing
  assert.deepEqual(rsiReportOf({ weekStart: "a", weekEnd: "b", generatedAt: "c" }).totals, { applied: 0, rolled_back: 0, closed_with_effect: 0 });
});

test("RSI-8 wiring: the ledger step runs the closer and the Monday report; GET /api/rsi/report reads its keys; no decision path imports the ledger", () => {
  const idx = read("src/index.ts");
  assert.match(idx, /const rc = await closeDueImprovements\(env\)/);
  assert.match(idx, /const rr = await runRsiReportStep\(env\)/);
  assert.match(idx, /url\.pathname === "\/api\/rsi\/report"\) \{[\s\S]{0,400}readRsiReport\(env\)/);
  // the RSI modules import only each other (P2: the report reads the meta and breaker records)
  const rsi = ["./improvement-ledger.mjs", "./rsi-meta.mjs", "./rsi-breaker.mjs"];
  for (const f of ["src/improvement-ledger.mjs", "src/rsi-report.mjs", "src/rsi-meta.mjs", "src/rsi-breaker.mjs"]) {
    const imports = [...read(f).matchAll(/^import [^\n]* from "(.+)";$/gm)].map((m) => m[1]);
    assert.ok(imports.every((i) => rsi.includes(i)), `${f} imports ${imports}`);
  }
});

test("RSI-9 retention: closed rows older than 400 days are dropped, open rows and recent closed rows kept; wired in the retention line", async () => {
  const { pruneImprovementLedger, IMPROVEMENT_LEDGER_KEEP_DAYS } = await import("../src/improvement-ledger.mjs");
  const db = d1();
  const env = REC(db);
  const old = NOW - (IMPROVEMENT_LEDGER_KEEP_DAYS + 10) * DAY;
  await recordImprovement(env, { loop: "a", subsystem: "council", summary: "old closed", now: old, key: "a1" });
  await recordRollback(env, { loop: "a", key: "a1", now: old + DAY });
  await recordImprovement(env, { loop: "b", subsystem: "council", summary: "old open", now: old, key: "b1" });
  await recordImprovement(env, { loop: "c", subsystem: "council", summary: "recent closed", now: NOW - DAY, key: "c1" });
  await recordRollback(env, { loop: "c", key: "c1", now: NOW });
  assert.deepEqual(await pruneImprovementLedger(env, { now: NOW }), { status: "ok", pruned: 1 });
  assert.deepEqual(rows(db).map((r) => r.change_key), ["b1", "c1"]);
  assert.match(read("src/index.ts"), /await pruneImprovementLedger\(env\);/);
});
