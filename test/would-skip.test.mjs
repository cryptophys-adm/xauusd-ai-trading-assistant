// would_skip (src/would-skip.mjs; record only, the call-frequency study's rules B, C and D): WS-1 the opening majority and
// the lean bucket; WS-2 B and C on a War Room run; WS-3 D on a decision; WS-4 the hourly derive stamps B and C on the stored
// War Room documents (this pass's previous run or the stored one) and nothing else; WS-5 the decision record carries D only
// against the previous bar's council decision, and the stamp changes nothing else; WS-6 no switch, no binding, no hash.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import * as ws from "../src/would-skip.mjs";
import * as de from "../src/decision-engine.mjs";
import { deriveRoomRuns, resetRoomRunsSchemaCacheForTests } from "../src/room-runs.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const step = (s, stance, bias, status = "ok") => ({ step: s, stance, status, body_json: JSON.stringify(bias ? { bias } : {}) });
const doc = (barClose, opens, { stance = "WAIT", bias = "NEUTRAL", status = "concluded", run_id = barClose } = {}) => ({
  room: "warroom", run_id, bar_close: barClose, status, stance, bias, body: { steps: opens.map(([a, s, b, st]) => step(`open:${a}`, s, b, st)) }
});

test("WS-1 the opening majority (live openings only, ties null) and the 0.2 lean bucket", () => {
  const d = { body: { steps: [step("open:a", "BUY", "BULLISH"), step("open:b", "BUY", "BULLISH"), step("open:c", "WAIT", "NEUTRAL"), step("shadow:x", "SELL", "BEARISH"), step("debate:a", "SELL", "BEARISH"), step("open:d", null, null, "invalid_output")] } };
  assert.deepEqual(ws.openingMajority(d), { n: 3, stance: "BUY", bias: "BULLISH" });
  assert.deepEqual(ws.openingMajority({ body: { steps: [step("open:a", "BUY", "BULLISH"), step("open:b", "SELL", "BEARISH")] } }), { n: 2, stance: null, bias: null }, "a tie is no majority");
  assert.deepEqual(ws.openingMajority(null), { n: 0, stance: null, bias: null });
  assert.deepEqual([0, 0.19, 0.2, 0.39, -0.01, -0.2, -0.21, null].map(ws.leanBucket), [0, 0, 1, 1, -1, -1, -2, null]);
});

test("WS-2 B and C on a War Room run: B skips :15 and :45; C when both majorities are known and equal; carried and changed from the run before", () => {
  const prev = doc("2026-12-14T10:00:00.000Z", [["a", "BUY", "BULLISH"], ["b", "BUY", "BULLISH"]], { stance: "BUY", bias: "BULLISH" });
  const same = doc("2026-12-14T10:15:00.000Z", [["a", "BUY", "BULLISH"], ["b", "BUY", "BULLISH"], ["c", "WAIT", "NEUTRAL"]], { stance: "WAIT", bias: "BULLISH" });
  const s = ws.roomWouldSkip(same, prev);
  assert.deepEqual([s.version, s.prev_run_id, s.B.would_skip, s.C.would_skip], [ws.WOULD_SKIP_VERSION, prev.run_id, true, true]);
  assert.deepEqual(s.carried, { stance: "BUY", bias: "BULLISH" });
  assert.deepEqual(s.changed, { stance: true, bias: false }, "the conclusion changed although the majority did not: what C would have frozen");
  const moved = ws.roomWouldSkip(doc("2026-12-14T10:30:00.000Z", [["a", "SELL", "BEARISH"], ["b", "SELL", "BEARISH"]]), { ...same, status: "concluded" });
  assert.deepEqual([moved.B.would_skip, moved.C.would_skip], [false, false], ":30 runs under B; a new majority runs under C");
  const gap = ws.roomWouldSkip(same, { ...prev, bar_close: "2026-12-14T09:45:00.000Z" });
  assert.deepEqual([gap.prev_run_id, gap.B.would_skip, gap.C.would_skip, gap.carried, gap.changed, gap.C.prev_opening], [null, true, false, null, null, null], "no run the bar before: B still says, C cannot");
  assert.equal(ws.roomWouldSkip(same, { ...prev, status: "failed" }).C.would_skip, false, "a failed run carries nothing");
  assert.equal(ws.roomWouldSkip(doc("2026-12-14T10:15:00.000Z", [["a", "BUY", null]]), prev).C.would_skip, false, "an unknown bias is not unchanged");
  assert.equal(ws.roomWouldSkip({ ...same, room: "tf:H1" }, prev), null, "the War Room only");
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
});

const Q = { bias: "BULLISH", score: 0.25, long_share: 0.8, short_share: 0.1 };
const PREV = { decision_key: "OANDA:XAUUSD:15:1797238800000", bar_close: "2026-12-14T10:00:00.000Z", source: "council", stance: "BUY", bias: "BULLISH", quorum: { bias: "BULLISH", score: 0.31 }, guardrails: { long: { allowed: true }, short: { allowed: false } } };
const NOW_D = { key: "OANDA:XAUUSD:15:1797239700000", barClose: "2026-12-14T10:15:00.000Z", source: "council", stance: "WAIT", bias: "BULLISH", quorum: Q, allowed: { long: true, short: false }, previous: PREV };

test("WS-3 D: quorum bias, the lean's bucket and both allowed flags unchanged would skip; any change runs; only against the bar before's council decision", () => {
  const s = ws.councilWouldSkip(NOW_D);
  assert.deepEqual([s.rule, s.prev_key, s.would_skip], [ws.WOULD_SKIP_RULES.D, PREV.decision_key, true]);
  assert.deepEqual(s.same, { bias: true, lean_bucket: true, long_allowed: true, short_allowed: true });
  assert.deepEqual(s.lean_bucket, { now: 1, prev: 1 });
  assert.deepEqual([s.carried, s.changed], [{ stance: "BUY", bias: "BULLISH" }, { stance: true, bias: false }], "a stance flip D would have frozen");
  assert.equal(ws.councilWouldSkip({ ...NOW_D, quorum: { ...Q, score: 0.41 } }).would_skip, false, "another lean bucket");
  assert.equal(ws.councilWouldSkip({ ...NOW_D, quorum: { ...Q, bias: "NEUTRAL" } }).would_skip, false);
  assert.equal(ws.councilWouldSkip({ ...NOW_D, allowed: { long: true, short: true } }).would_skip, false);
  for (const [why, x] of [["not the council now", { ...NOW_D, source: "fallback" }], ["the previous is not the council's", { ...NOW_D, previous: { ...PREV, source: "fallback" } }],
    ["no previous", { ...NOW_D, previous: null }], ["a gap", { ...NOW_D, barClose: "2026-12-14T10:30:00.000Z" }], ["the same bar again", { ...NOW_D, key: PREV.decision_key }]]) assert.equal(ws.councilWouldSkip(x), null, why);
});

function roomsDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE agent_thread_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, run_id TEXT NOT NULL, step TEXT NOT NULL, parent_id INTEGER, agent TEXT NOT NULL, bar_time TEXT, ts TEXT NOT NULL, stance TEXT, confidence REAL, body_json TEXT, refs_json TEXT, model TEXT, status TEXT, latency_ms INTEGER, fallback_used INTEGER, usage_tokens INTEGER)");
  db.exec(readFileSync(new URL("../migrations/0021_thread_bar_index.sql", import.meta.url), "utf8"));
  const wrap = (sql, params = []) => ({
    bind: (...a) => wrap(sql, a),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
const put = (db, t, run, s, agent, stance, body = {}, status = "ok") => db.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, bar_time, ts, stance, confidence, body_json, model, status, fallback_used, usage_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 100)")
  .run(t, run, s, agent, run, run, stance, stance ? 0.6 : null, JSON.stringify(body), s === "brief" ? null : "m", status);
function warRun(db, bar, opens, conclusion) {
  const t = "warroom:" + bar.slice(0, 10);
  put(db, t, bar, "brief", "system", null, { roster: opens.map((o) => o[0]) }, "info");
  for (const [a, s, b] of opens) put(db, t, bar, `open:${a}`, a, s, { bias: b });
  put(db, t, bar, "conclusion", "moderator", conclusion[0], { summary: "x", bias: conclusion[1] });
}

test("WS-4 the hourly derive stamps B and C on War Room documents (the run before from this pass, else the stored one); the 1H room and every other field unchanged", async () => {
  resetRoomRunsSchemaCacheForTests();
  const db = roomsDb();
  const up = [["a", "BUY", "BULLISH"], ["b", "BUY", "BULLISH"]];
  warRun(db, "2026-12-14T10:00:00.000Z", up, ["BUY", "BULLISH"]);
  warRun(db, "2026-12-14T10:15:00.000Z", up, ["WAIT", "BULLISH"]);
  put(db, "tf:H1", "2026-12-14T10:00:00.000Z", "brief", "system", null, { candle_key: "OANDA:XAUUSD:60:1" }, "info");
  put(db, "tf:H1", "2026-12-14T10:00:00.000Z", "conclusion", "moderator", "WAIT", { bias: "NEUTRAL" });
  const env = { DB: db, ROOM_RUNS_SHADOW: "on" };
  const now = Date.parse("2026-12-14T10:40:00Z");
  assert.deepEqual(await deriveRoomRuns(env, { now }), { status: "ok", derived: 3, skipped: 0 });
  const rows = Object.fromEntries(db.raw.prepare("SELECT room, run_id, body_json FROM room_runs").all().map((r) => [`${r.room}|${r.run_id}`, JSON.parse(r.body_json)]));
  const first = rows["warroom|2026-12-14T10:00:00.000Z"].would_skip, second = rows["warroom|2026-12-14T10:15:00.000Z"].would_skip;
  assert.deepEqual([first.B.would_skip, first.C.would_skip, first.prev_run_id], [false, false, null], "no run before the first");
  assert.deepEqual([second.B.would_skip, second.C.would_skip, second.prev_run_id, second.changed], [true, true, "2026-12-14T10:00:00.000Z", { stance: true, bias: false }]);
  assert.equal("would_skip" in rows["tf:H1|2026-12-14T10:00:00.000Z"], false, "the War Room only");
  // A later pass finds the run before in the stored documents.
  warRun(db, "2026-12-14T10:30:00.000Z", [["a", "SELL", "BEARISH"], ["b", "SELL", "BEARISH"]], ["SELL", "BEARISH"]);
  assert.deepEqual(await deriveRoomRuns(env, { now: now + 900_000 }), { status: "ok", derived: 1, skipped: 0 });
  const third = JSON.parse(db.raw.prepare("SELECT body_json FROM room_runs WHERE run_id = '2026-12-14T10:30:00.000Z'").get().body_json).would_skip;
  assert.deepEqual([third.prev_run_id, third.B.would_skip, third.C.would_skip, third.C.prev_opening], ["2026-12-14T10:15:00.000Z", false, false, { stance: "BUY", bias: "BULLISH", n: 2 }]);
  // The rest of the document is buildRunDoc's: with the stamp taken out, nothing else moved.
  const { would_skip: _w, ...rest } = rows["warroom|2026-12-14T10:15:00.000Z"];
  assert.deepEqual(Object.keys(rest).sort(), ["agents", "brief", "conclusion", "steps", "thread_id"]);
});

test("WS-5 buildDecisionRecord: D against the bar before's council decision only; without it the record has no would_skip; the stamp is the record's only difference", () => {
  // Decide on a synthetic assessment: the record path is buildDecisionRecord's, whatever the inputs' detail.
  const assessment = { cards: [], quorum: { ...Q, neutral_share: 0.1 }, guards: { long: { allowed: true, checks: [], cautions: [], plans: {}, plan: null }, short: { allowed: false, checks: [{ id: "quorum", pass: false }], cautions: [], plans: {}, plan: null } }, market: {} };
  const council = { answer: { stance: "WAIT", bias: "BULLISH", confidence: 0.7, entry_type: "limit", target: "tp1", summary: "Decision WAIT.", reasons: ["x"], risks: [], weighed: ["H1"] }, model: "m" };
  let base;
  try { base = de.buildDecisionRecord({ key: NOW_D.key, barClose: NOW_D.barClose, loaded: { inputs: {}, strategy: null }, assessment, council, previous: null, now: Date.parse("2026-12-14T10:15:05Z") }); }
  catch (e) { return assert.fail(`buildDecisionRecord on a minimal assessment: ${e.message}`); }
  assert.equal("would_skip" in base, false, "no previous decision, no stamp");
  const withPrev = de.buildDecisionRecord({ key: NOW_D.key, barClose: NOW_D.barClose, loaded: { inputs: {}, strategy: null }, assessment, council, previous: PREV, now: Date.parse("2026-12-14T10:15:05Z") });
  assert.equal(withPrev.would_skip.rule, ws.WOULD_SKIP_RULES.D);
  assert.equal(withPrev.would_skip.would_skip, true);
  assert.equal(withPrev.would_skip.prev_key, PREV.decision_key);
  const { would_skip: _w, ...rest } = withPrev;
  // The previous decision is also the council's context (previous_decision) and agent_confidence_prev, as before this stamp.
  const strip = (r) => JSON.parse(JSON.stringify(r, (k, v) => (k === "agent_confidence_prev" || k === "previous_decision" ? undefined : v)));
  assert.deepEqual(strip(rest), strip(base), "nothing else moved");
});

test("WS-6 no switch, no binding, no model call; outside ENGINE_CODE, so the hashes stay", () => {
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(w, /WOULD_SKIP/);
  assert.doesNotMatch(readFileSync(new URL("../src/would-skip.mjs", import.meta.url), "utf8"), /env\.|AI\.run|runModel|fetch\(/);
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /would|room-runs|decision-engine/.test(k)), false);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
