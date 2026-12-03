// Gating phase 2, PR-G2.3: the owner's pin of the room guardrail per trading mode (src/room-pin.mjs). Synthetic fixtures
// only; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { compareRooms, applyRoomTuning, activeRoom, readRoomTuning, resetRoomTuningCacheForTests, roomTuningState } from "../src/room-tuning.mjs";
import { EXTENDED_WITNESS_WEIGHTS, resetDecisionSchemaCacheForTests } from "../src/decision-engine.mjs";
import { ROOM_PIN_STEP, checkRoomPin, setRoomPin, readRoomPins, roomPinEvidence } from "../src/room-pin.mjs";
import { thresholdPart, readOnlyEnv } from "../src/gating-view.mjs";
import { nexusFacts } from "../src/doctrine-facts.mjs";

const OWNER = "owner-sub-test";
const M15 = 900_000;
const T0 = Date.parse("2026-11-02T00:00:00Z");

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE omega_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ms INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT)");
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args.map((v) => (v === undefined ? null : v))),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
test.beforeEach(() => { resetRoomTuningCacheForTests(); resetDecisionSchemaCacheForTests(); });

const IDS = ["market_open", "fresh", "quorum", "no_veto", "levels", "reward", "room"];
// A scalp decision the room alone held back (the corridor 0.8 of the 1H range); every BUY is right in this market.
const decision = (i) => ({
  key: `OANDA:XAUUSD:15:${T0 + i * M15}`, close_ms: T0 + (i + 1) * M15, mode: "scalp", decided_ms: T0 + (i + 1) * M15 + 60_000,
  witnesses: [{ key: "D1", available: true, stale: false, lean: 0.5, at: null }, { key: "H4", available: true, stale: false, lean: 0.5, at: null }, { key: "NEWS", available: true, stale: false, lean: -0.5, at: null }],
  checks: { long: IDS.map((id) => ({ id, pass: id !== "room" })), short: IDS.map((id) => ({ id, pass: !["levels", "quorum", "room"].includes(id) })) },
  room: { measured: true, ratio: 0.8 }, room_atr: 1, recorded_room: false
});
const outcome = (_key, _close, stance) => (stance === "BUY" ? "hit" : "missed_opportunity");
const replayAt = (now) => compareRooms({ decisions: Array.from({ length: 400 }, (_, i) => decision(i)), outcome, weights: EXTENDED_WITNESS_WEIGHTS, now });
const env0 = (extra = {}) => ({ DB: fakeD1(), OWNER_ACCESS_SUB: OWNER, ...extra });
const events = (env) => env.DB.raw.prepare("SELECT actor, action, detail FROM omega_events ORDER BY id").all().map((e) => ({ ...e, detail: JSON.parse(e.detail) }));

test("G23-1 the bounds and the step: 0.5 to 1.5 in steps of 0.05, never clamped; the four modes; owner only", async () => {
  assert.equal(ROOM_PIN_STEP, 0.05);
  assert.deepEqual(checkRoomPin("scalp", 0.9), { ok: true, mode: "scalp", value: 0.9 });
  assert.equal(checkRoomPin("Range", 1.5).ok, true);
  for (const v of [0.45, 1.55, 0.93, "1", null, NaN]) assert.equal(checkRoomPin("scalp", v).error, "invalid_value", String(v));
  assert.equal(checkRoomPin("weekly", 1).error, "unknown_mode");
  const env = env0();
  const replay = replayAt(T0 + 1100 * M15);
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 1.2, actor_sub: "someone-else", replay })).error, "owner_only");
  assert.equal((await setRoomPin({ ...env, OWNER_ACCESS_SUB: "" }, { mode: "scalp", value: 1.2, actor_sub: OWNER, replay })).error, "owner_only");
  assert.equal((await setRoomPin({ ...env, ROOM_TUNING_MODE: "default" }, { mode: "scalp", value: 1.2, actor_sub: OWNER, replay })).error, "room_tuning_frozen", "the freeze wins");
  assert.equal((await setRoomPin(env, { mode: "scalp", reset: true, actor_sub: OWNER })).error, "not_pinned");
  assert.equal(events(env).length, 0);
});

test("G23-2 preview (no write) with the learner's value and its replay; confirm checks from; the pin is in force; event and Telegram", async () => {
  const env = env0();
  const now = T0 + 1100 * M15;
  const replay = replayAt(now);
  const sent = [];
  const pv = await setRoomPin(env, { mode: "scalp", value: 0.75, actor_sub: OWNER, now, replay, send: async (t) => sent.push(t) });
  assert.equal(pv.confirm_required, true);
  assert.deepEqual([pv.preview.from, pv.preview.value, pv.preview.learner, pv.preview.pinned, pv.preview.min, pv.preview.max], [1, 0.75, 1, false, 0.5, 1.5]);
  assert.equal(pv.preview.evidence.active, 1);
  assert.equal(pv.preview.evidence.arm.value, 0.75, "0.75 is one of the learner's arms: its replay is shown");
  assert.match(pv.preview.evidence.arm.verdict, /^better_than_active/);
  assert.equal(roomPinEvidence(replay, "scalp", 0.9).arm, null, "a value off the learner's arms: no arm");
  assert.equal((await roomTuningState(env, { now, useCache: false })).scalp.stored, false, "a preview writes nothing");
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 0.75, confirm: true, from: 1.25, actor_sub: OWNER, now, replay })).error, "stale");
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 0.75, confirm: true, actor_sub: OWNER, now, replay })).error, "stale", "no from: stale");
  const ok = await setRoomPin(env, { mode: "scalp", value: 0.75, confirm: true, from: 1, actor_sub: OWNER, now, replay, send: async (t) => sent.push(t) });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual([ok.room.value, ok.room.pinned, ok.room.learner], [0.75, true, 1]);
  resetRoomTuningCacheForTests();
  const a = await activeRoom(env, "scalp", { now });
  assert.deepEqual([a.value, a.source, a.learner], [0.75, "owner_pinned", 1]);
  assert.equal((await activeRoom(env, "intraday", { now })).source, "default", "the other modes untouched");
  assert.equal((await nexusFacts(env))["decision.room_min_atr_scalp"], 0.75, "the doctrine facts carry the pin");
  const ev = events(env);
  assert.deepEqual(ev.map((e) => [e.actor, e.action, e.detail.mode, e.detail.from, e.detail.to, e.detail.learner]), [["owner", "room_pin", "scalp", 1, 0.75, 1]]);
  assert.deepEqual(sent, ["XAUUSD SYSTEM · Room guardrail (scalp) pinned by the owner at 0.75 times the 1H average range (was 1; the learner's value 1). The learner pauses for this mode until the owner unpins it."]);
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 0.75, confirm: true, from: 0.75, actor_sub: OWNER, now, replay })).error, "unchanged");
});

test("G23-3 the learner pauses for a pinned mode (no activation, no rollback) and keeps scoring the arms around the pin", async () => {
  const env = env0();
  const now = T0 + 1100 * M15;
  const replay = replayAt(now);
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 1.25, confirm: true, from: 1, actor_sub: OWNER, now, replay })).ok, true);
  // The same replay activates 0.75 on an unpinned scalp mode (RT5); pinned, the mode is paused.
  const applied = await applyRoomTuning(env, { replay, now: now + 60_000 });
  assert.deepEqual([applied.status, applied.changes, applied.paused], ["unchanged", [], ["scalp"]]);
  const back = { modes: { scalp: { reverse: { rooms: 150, previous_better: 120, active_better: 10, p_value: 0.0001 } } }, candidates: [] };
  assert.deepEqual((await applyRoomTuning(env, { replay: back, now: now + 30 * 86_400_000 })).paused, ["scalp"], "no rollback either");
  resetRoomTuningCacheForTests();
  assert.equal((await activeRoom(env, "scalp", { now })).value, 1.25);
  // The read (the learner's replay) runs on the pin and reports it.
  const read = await readRoomTuning(env, { now, useCache: false });
  assert.equal(read.modes.scalp.active, 1.25);
  assert.deepEqual(read.pins, { scalp: { value: 1.25, learner: 1, since: new Date(now).toISOString() } });
  // An unpinned mode still moves (a fresh database: the schema again).
  resetRoomTuningCacheForTests();
  const other = await applyRoomTuning(env0(), { replay, now });
  assert.deepEqual(other.changes.map((c) => [c.mode, c.to]), [["scalp", 0.75]]);
});

test("G23-4 re-pin keeps the learner's value; unpin returns it (and its previous), and the learner resumes", async () => {
  const env = env0();
  const now = T0 + 1100 * M15;
  const replay = replayAt(now);
  // The learner had moved scalp to 0.75 (previous 1) before the owner pinned it.
  await applyRoomTuning(env, { replay, now });
  resetRoomTuningCacheForTests();
  const sent = [];
  assert.equal((await setRoomPin(env, { mode: "scalp", value: 1.1, confirm: true, from: 0.75, actor_sub: OWNER, now: now + 1000, replay })).ok, true);
  const re = await setRoomPin(env, { mode: "scalp", value: 1.3, confirm: true, from: 1.1, actor_sub: OWNER, now: now + 2000, replay });
  assert.deepEqual([re.room.value, re.room.learner], [1.3, 0.75], "the learner's value survives a re-pin");
  const un = await setRoomPin(env, { mode: "scalp", reset: true, actor_sub: OWNER, now: now + 3000, send: async (t) => sent.push(t) });
  assert.equal(un.ok, true, JSON.stringify(un));
  assert.deepEqual([un.room.value, un.room.pinned], [0.75, false]);
  const s = (await roomTuningState(env, { now, useCache: false })).scalp;
  assert.deepEqual([s.active, s.previous, s.source?.auto], [0.75, 1, true], "the learner's row as it was");
  assert.deepEqual(s.history.map((h) => h.kind), ["activated", "owner_pinned", "owner_pinned", "owner_unpinned"]);
  assert.deepEqual(sent, ["XAUUSD SYSTEM · Room guardrail (scalp) unpinned by the owner: back to the learner's 0.75 times the 1H average range (was 1.3). The learner adjusts it again."]);
  resetRoomTuningCacheForTests();
  assert.equal((await activeRoom(env, "scalp", { now })).source, "auto_tuned");
  assert.equal((await applyRoomTuning(env, { replay, now: now + 4000 })).paused, undefined, "resumed");
});

test("G23-5 the Gating page: each mode's room, its source and the learner's value, read with SELECT only", async () => {
  const env = env0();
  const now = T0 + 1100 * M15;
  const replay = replayAt(now);
  await setRoomPin(env, { mode: "swing", value: 1.4, confirm: true, from: 1, actor_sub: OWNER, now, replay });
  const rooms = await readRoomPins(readOnlyEnv(env));
  assert.deepEqual(rooms.swing, { value: 1.4, source: "owner_pinned", learner: 1, since: new Date(now).toISOString() });
  assert.deepEqual(rooms.scalp, { value: 1, source: "default", learner: 1, since: null });
  assert.deepEqual((await readRoomPins({ ...env, ROOM_TUNING_MODE: "default" })).swing.source, "frozen");
  assert.deepEqual((await readRoomPins({ DB: { prepare: () => ({ all: async () => { throw new Error("no table"); } }) } })).range, { value: 1, source: "default", learner: 1, since: null }, "unreadable: the defaults");
  const t = thresholdPart(env, { mode: "swing", rooms });
  assert.deepEqual([t.room_atr_modes.swing.source, t.room_pin.step, t.room_pin.owner_write, t.room_atr_bounds], ["owner_pinned", 0.05, true, [0.5, 1.5]]);
});

test("G23-6 the route and the gateway: owner, same origin, JSON, 405 list; the AI Worker checks the owner again", () => {
  const omega = readFileSync(new URL("../workers/xauusd-omega/src/omega.mjs", import.meta.url), "utf8");
  const i = omega.indexOf('if (route === "POST /api/room-pin")');
  assert.ok(i > 0);
  const block = omega.slice(i, omega.indexOf("\n    }\n", i));
  for (const t of ["personJson(request, url, identity, 512)", "same_origin_only", "OWNER_ACCESS_SUB", "owner_only", "env.OMEGA.setRoomPin", "confirm: r.body.confirm === true", "\"room_pin_failed\""]) assert.ok(block.includes(t), t);
  assert.match(omega, /"\/api\/correction", "\/api\/room-pin"\]\.includes\(path\)\) return json\(\{ error: "method_not_allowed" \}, 405\)/);
  const idx = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const g = idx.slice(idx.indexOf("async setRoomPin("), idx.indexOf("async setCouncilKnob("));
  assert.ok(g.includes("await this.fs()") && g.includes("setRoomPin(this.env") && g.includes("actor_sub: input?.actor_sub ?? null"));
});
