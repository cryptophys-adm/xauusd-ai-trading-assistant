// Item 7 (owner "setuju dibangun", relayed 2026-12-03): the owner's pin of the Decision Engine's witness weights
// (src/witness-tuning.mjs setOwnerWitnessWeights, resumeWitnessTuning, witnessWeightsImpact; the Omega Worker's
// POST /api/witness-weights, /resume, /replay). Synthetic fixtures only; no network (a local key pair signs the Access
// JWTs and the OmegaGateway RPC is a stub).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  WITNESS_KEYS, witnessWeightsProblems, witnessWeightsId, shiftWeights, compareWitnessWeights, applyWitnessTuning, activeWitnessTuning,
  witnessTuningState, readWitnessTuning, resetWitnessTuningCacheForTests, ownerWeightsProblems, ownerWeightsOf, isOwnerPinned,
  setOwnerWitnessWeights, resumeWitnessTuning, witnessImpact, witnessWeightsImpact, replayFidelity, replayDecision, witnessTuningReport,
  OWNER_WITNESS_BOUNDS, OUTSIDE_TUNER, neighbourWeights
} from "../src/witness-tuning.mjs";
import { EXTENDED_WITNESS_WEIGHTS, assess, resetDecisionSchemaCacheForTests } from "../src/decision-engine.mjs";
import { ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { nexusFacts } from "../src/doctrine-facts.mjs";
import { handle, resetKeyCacheForTests } from "../workers/xauusd-omega/src/omega.mjs";

const OWNER = "owner-sub-test";
const M15 = 900_000, DAY = 86_400_000;
const T0 = Date.parse("2026-11-02T00:00:00Z");
const ON = { GLOBAL_DECISION_WEIGHTED: "true", OWNER_ACCESS_SUB: OWNER };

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
test.beforeEach(() => { resetWitnessTuningCacheForTests(); resetDecisionSchemaCacheForTests(); });

const PASS = (ids) => ids.map((id) => ({ id, pass: true }));
const IDS = ["market_open", "fresh", "quorum", "confirmation", "no_veto", "levels", "reward"];
// The decision of test/witness-tuning.test.mjs: under B-11 the long holds the quorum (BUY); with News Daily up it does not (WAIT).
const decision = (i, over = {}) => ({
  key: `OANDA:XAUUSD:15:${T0 + i * M15}`, close_ms: T0 + (i + 1) * M15, mode: "intraday", decided_ms: T0 + (i + 1) * M15 + 60_000,
  witnesses: [{ key: "D1", available: true, stale: false, lean: 0.5, at: null }, { key: "NEWS", available: true, stale: false, lean: -0.5, at: null }, { key: "MACRO", available: true, stale: false, lean: -0.5, at: null }, { key: "SESSION", available: false, stale: false, lean: null, at: null }],
  checks: { long: PASS(IDS), short: IDS.map((id) => ({ id, pass: id !== "levels" && id !== "quorum" })) },
  recorded_weights: { ...EXTENDED_WITNESS_WEIGHTS }, recorded_quorum: { long: true, short: false },
  ...over
});
const outcome = (_key, _close, stance) => (stance === "WAIT" ? "hit" : "miss");
const NEWS_UP = shiftWeights(EXTENDED_WITNESS_WEIGHTS, "NEWS", 1.5);
const H4_UP = shiftWeights(EXTENDED_WITNESS_WEIGHTS, "H4", 1.5); // H4 sits in none of the decisions: the shares stay those of B-11
const env0 = (extra = {}) => ({ ...ON, DB: fakeD1(), ...extra });
const events = (env) => env.DB.raw.prepare("SELECT actor, action, detail FROM omega_events ORDER BY id").all().map((e) => ({ ...e, detail: JSON.parse(e.detail) }));
const stateRows = (env) => { try { return env.DB.raw.prepare("SELECT * FROM witness_weighting_state").all(); } catch { return []; } };
const lines = () => { const sent = []; return { sent, send: async (t) => { sent.push(t); } }; };

test("OP-1 validation: 14 witnesses, each 0.02 to 0.28, sum 1, SESSION fixed at 0.02; POSITIONING and MSS are not the owner's", () => {
  assert.deepEqual(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS }), []);
  assert.deepEqual(ownerWeightsProblems(NEWS_UP), []);
  assert.equal(WITNESS_KEYS.length, 14);
  assert.deepEqual(OWNER_WITNESS_BOUNDS.fixed, { SESSION: 0.02 });
  assert.deepEqual(OWNER_WITNESS_BOUNDS.outside.sort(), [...OUTSIDE_TUNER].sort());
  const moved = { ...EXTENDED_WITNESS_WEIGHTS, SESSION: 0.03, D1: EXTENDED_WITNESS_WEIGHTS.D1 - 0.01 };
  assert.deepEqual(witnessWeightsProblems(moved), [], "a valid tuner set");
  assert.deepEqual(ownerWeightsProblems(moved), ["fixed:SESSION"], "but SESSION is fixed for the owner");
  assert.ok(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, POSITIONING: 0.05 }).includes("unknown_witness:POSITIONING"));
  assert.ok(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, MSS: 0.05 }).includes("unknown_witness:MSS"));
  assert.ok(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, D1: 0.3 }).includes("out_of_bounds:D1"));
  assert.ok(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, D1: 0.019 }).includes("out_of_bounds:D1"));
  assert.deepEqual(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, D1: EXTENDED_WITNESS_WEIGHTS.D1 + 0.01 }), ["sum_not_1"]);
  const { NEWS, ...missing } = EXTENDED_WITNESS_WEIGHTS;
  assert.ok(ownerWeightsProblems(missing).includes("missing:NEWS"));
  assert.ok(ownerWeightsProblems({ ...EXTENDED_WITNESS_WEIGHTS, NEWS: "0.06" }).includes("missing:NEWS"));
  for (const bad of [null, [], "x", 1]) assert.deepEqual(ownerWeightsProblems(ownerWeightsOf(bad)), ["not_an_object"]);
  assert.equal(ownerWeightsOf({ ...EXTENDED_WITNESS_WEIGHTS, D1: 0.123456 }).D1, 0.1235, "stored to 4 decimals");
});

test("OP-2 owner only; refused while unweighted or frozen; an invalid set is a 400; nothing is written", async () => {
  const env = env0();
  for (const sub of ["someone-else", null, ""]) {
    const r = await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: sub });
    assert.deepEqual([r.ok, r.error, r.http_status], [false, "owner_only", 403]);
  }
  assert.equal((await setOwnerWitnessWeights({ ...env, OWNER_ACCESS_SUB: "" }, { weights: NEWS_UP, actor_sub: OWNER })).error, "owner_only", "fail closed");
  assert.equal((await resumeWitnessTuning(env, { actor_sub: "someone-else" })).error, "owner_only");
  assert.equal((await witnessWeightsImpact(env, { weights: NEWS_UP, actor_sub: "someone-else" })).error, "owner_only");
  const off = await setOwnerWitnessWeights({ ...env, GLOBAL_DECISION_WEIGHTED: "false" }, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS) });
  assert.deepEqual([off.error, off.http_status], ["decision_unweighted", 409]);
  const frozen = await setOwnerWitnessWeights({ ...env, WITNESS_TUNING_MODE: "default" }, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS) });
  assert.deepEqual([frozen.error, frozen.http_status], ["tuning_frozen", 409]);
  const bad = await setOwnerWitnessWeights(env, { weights: { ...EXTENDED_WITNESS_WEIGHTS, D1: 0.29 }, actor_sub: OWNER, confirm: true, from: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS) });
  assert.deepEqual([bad.error, bad.http_status], ["invalid_weights", 400]);
  assert.ok(bad.problems.includes("out_of_bounds:D1"));
  assert.deepEqual((await resumeWitnessTuning(env, { actor_sub: OWNER, confirm: true })).error, "not_pinned");
  assert.equal(events(env).length, 0);
  assert.equal(stateRows(env).length, 0);
});

test("OP-3 preview (no write), stale refusal, pin: the engine uses the owner's set; event, one Telegram line, history, doctrine fact", async () => {
  const env = env0();
  const now = T0 + 401 * M15;
  const B11 = witnessWeightsId(EXTENDED_WITNESS_WEIGHTS);
  const pre = await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: OWNER, now });
  assert.equal(pre.confirm_required, true);
  assert.equal(pre.preview.from, B11);
  assert.equal(pre.preview.from_source, "default");
  assert.equal(pre.preview.to, witnessWeightsId(NEWS_UP));
  assert.match(pre.preview.change, /News Daily up/);
  assert.equal(pre.preview.sum, 1);
  assert.equal(stateRows(env).length, 0, "the preview writes nothing");
  assert.equal(events(env).length, 0);
  const stale = await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, from: "ww:00000000", now });
  assert.deepEqual([stale.ok, stale.error, stale.http_status], [false, "stale", 409]);
  assert.equal((await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, now })).error, "stale", "from is required");
  const { sent, send } = lines();
  const pin = await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, from: B11, now, send });
  assert.equal(pin.ok, true, JSON.stringify(pin));
  assert.equal(pin.changed, true);
  assert.equal(pin.active.source, "owner");
  const active = await activeWitnessTuning(env, { now: now + 1 });
  assert.deepEqual([active.source, active.id], ["owner", witnessWeightsId(NEWS_UP)]);
  assert.deepEqual(active.weights, NEWS_UP);
  assert.equal(active.pinned_at, new Date(now).toISOString());
  const state = await witnessTuningState(env, { now, useCache: false });
  assert.equal(isOwnerPinned(state), true);
  assert.deepEqual(state.previous, { ...EXTENDED_WITNESS_WEIGHTS }, "the set before the pin");
  assert.deepEqual(state.history.map((h) => h.kind), ["owner_pinned"]);
  assert.doesNotMatch(JSON.stringify(state), /@/, "no actor email anywhere");
  const ev = events(env);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].actor, ev[0].action], ["owner", "witness_weights_pinned"]);
  assert.deepEqual([ev[0].detail.from_id, ev[0].detail.to_id], [B11, witnessWeightsId(NEWS_UP)]);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^XAUUSD SYSTEM · Decision Engine witness weights pinned by the owner \(ww:[0-9a-f]{8}\): News Daily up .*Auto-tuning paused until the owner resumes it\.$/);
  assert.doesNotMatch(sent[0], /\n/);
  // The engine weighs its witnesses with the owner's set and records the source.
  const a = assess({ inputs: { calendar: { events: [] } }, strategy: null, global: { timeframes: [] } }, { now: T0, env: ON, witnessWeights: active });
  assert.equal(a.witness_weights_source, "owner");
  assert.equal(a.witness_weights.NEWS, NEWS_UP.NEWS);
  const facts = await nexusFacts(env);
  assert.equal(facts["decision.witness_tuning"], "owner_pinned");
  assert.deepEqual(facts["decision.witness_weights"], NEWS_UP);
  // The same set again is no change; the frozen switch still wins over the pin.
  assert.equal((await setOwnerWitnessWeights(env, { weights: NEWS_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(NEWS_UP), now })).changed, false);
  assert.equal((await activeWitnessTuning({ ...env, WITNESS_TUNING_MODE: "default" })).source, "default");
  assert.equal((await nexusFacts({ ...env, WITNESS_TUNING_MODE: "default" }))["decision.witness_tuning"], "default");
});

test("OP-4 while pinned the tuner pauses: no activation, no rollback; the replay draws its arms around the owner's set", async () => {
  const env = env0({ SIGNAL_CACHE: { async get() { return null; } } });
  const now = T0 + 401 * M15;
  await setOwnerWitnessWeights(env, { weights: H4_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS), now });
  const decisions = Array.from({ length: 400 }, (_, i) => decision(i));
  const better = compareWitnessWeights({ decisions, outcome, active: H4_UP, now });
  assert.ok(better.candidates.some((c) => String(c.verdict).startsWith("better_than_active")), "a candidate the tuner would activate");
  const paused = await applyWitnessTuning(env, { replay: better, now: now + 30 * DAY });
  assert.deepEqual([paused.status, paused.reason, paused.id], ["paused", "owner_pinned", witnessWeightsId(H4_UP)]);
  const worse = { ...better, reverse: { rooms: 500, previous_better: 300, active_better: 5, p_value: 0.0001 } };
  assert.equal((await applyWitnessTuning(env, { replay: worse, now: now + 30 * DAY })).status, "paused", "no rollback either");
  assert.deepEqual((await activeWitnessTuning(env, { now: now + 31 * DAY })).weights, H4_UP);
  assert.deepEqual((await witnessTuningState(env, { now, useCache: false })).history.map((h) => h.kind), ["owner_pinned"]);
  const read = await readWitnessTuning(env, { now, useCache: false });
  assert.equal(read.mode, "owner_pinned");
  assert.equal(read.active.source, "owner");
  assert.equal(read.control.id, witnessWeightsId(H4_UP), "the arms are drawn around the owner's set");
  assert.deepEqual(read.candidates.map((c) => c.id), neighbourWeights(H4_UP).map((c) => c.id));
  assert.equal(read.reverse, null, "no reverse shadow while paused");
  assert.equal(read.owner_pin.pinned, true);
  assert.equal(read.owner_pin.tuner, "owner_pinned");
  assert.equal(read.owner_pin.auto_before_pin.id, witnessWeightsId(EXTENDED_WITNESS_WEIGHTS));
  assert.equal(read.owner_pin.cooldown_until, null, "the owner's pin starts no cooldown (2026-12-04); the tuner had no change of its own");
  assert.equal(read.owner_pin.last_change.kind, "owner_pinned", "the page still shows the pin as the last change");
  assert.equal(witnessTuningReport(read).mode, "owner_pinned", "Aether's report says the tuner is paused");
});

test("OP-5 resume: preview, stale, the owner's set stays active as the tuner's seed; the cooldown runs from the tuner's own last change only", async () => {
  const env = env0();
  const now = T0 + 401 * M15;
  // An auto-tuned set first, then the owner's pin over it, then a re-pin: the set before the first pin stays `previous`.
  const auto = compareWitnessWeights({ decisions: Array.from({ length: 400 }, (_, i) => decision(i)), outcome, now });
  const activated = await applyWitnessTuning(env, { replay: auto, now });
  assert.equal(activated.status, "activated");
  const autoId = activated.id;
  await setOwnerWitnessWeights(env, { weights: H4_UP, actor_sub: OWNER, confirm: true, from: autoId, now: now + DAY });
  const H4_H1_UP = shiftWeights(H4_UP, "H1", 1.5);
  await setOwnerWitnessWeights(env, { weights: H4_H1_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(H4_UP), now: now + 2 * DAY });
  let state = await witnessTuningState(env, { useCache: false });
  assert.equal(witnessWeightsId(state.previous), autoId, "a re-pin keeps the tuner's own set as the one before the pin");
  assert.equal(state.source.pinned_at, new Date(now + DAY).toISOString(), "pinned since the first pin");
  const pre = await resumeWitnessTuning(env, { actor_sub: OWNER, now: now + 3 * DAY });
  assert.equal(pre.confirm_required, true);
  assert.deepEqual([pre.preview.active, pre.preview.auto_before_pin.id], [witnessWeightsId(H4_H1_UP), autoId]);
  assert.equal(pre.preview.cooldown_until, new Date(now + 7 * DAY).toISOString(), "7 days after the tuner's own activation, not after the pin or the resume");
  assert.equal((await resumeWitnessTuning(env, { actor_sub: OWNER, confirm: true, from: witnessWeightsId(H4_UP), now: now + 3 * DAY })).error, "stale");
  const { sent, send } = lines();
  const res = await resumeWitnessTuning(env, { actor_sub: OWNER, confirm: true, from: witnessWeightsId(H4_H1_UP), now: now + 3 * DAY, send });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.active.source, "auto_tuned");
  const active = await activeWitnessTuning(env, { now: now + 3 * DAY + 1 });
  assert.deepEqual([active.source, active.id], ["auto_tuned", witnessWeightsId(H4_H1_UP)], "the owner's set stays active, the tuner's again");
  state = await witnessTuningState(env, { useCache: false });
  assert.equal(isOwnerPinned(state), false);
  assert.deepEqual(state.history.map((h) => h.kind), ["activated", "owner_pinned", "owner_pinned", "owner_resumed"]);
  assert.deepEqual(events(env).map((e) => e.action), ["witness_weights_pinned", "witness_weights_pinned", "witness_weights_resumed"]);
  assert.deepEqual(events(env).at(-1).detail, { active_id: witnessWeightsId(H4_H1_UP), auto_before_id: autoId, cooldown_until: new Date(now + 7 * DAY).toISOString() });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^XAUUSD SYSTEM · Decision Engine witness weights handed back to auto-tuning by the owner/);
  assert.match(sent[0], /the tuner's next automatic change no earlier than \S+ \(7 days after its own last change\)\.$/);
  assert.equal((await nexusFacts(env))["decision.witness_tuning"], "auto");
  // The seed: the arms around the owner's set; within 7 days of the tuner's own activation nothing moves (two automatic
  // changes stay 7 days apart), after it the tuner acts: the pin and the resume added no wait.
  const around = compareWitnessWeights({ decisions: Array.from({ length: 400 }, (_, i) => decision(i)), outcome, active: H4_H1_UP, now });
  assert.ok(around.candidates.some((c) => String(c.verdict).startsWith("better_than_active")));
  const soon = await applyWitnessTuning(env, { replay: around, now: now + 7 * DAY - 1 });
  assert.equal(soon.status, "unchanged");
  assert.match(soon.reason, /7 days/);
  const later = await applyWitnessTuning(env, { replay: around, now: now + 7 * DAY });
  assert.equal(later.status, "activated");
  assert.equal(later.from, witnessWeightsId(H4_H1_UP));
  assert.ok(neighbourWeights(H4_H1_UP).some((c) => c.id === later.id), "the next set is one of the arms around the owner's");
  assert.equal((await resumeWitnessTuning(env, { actor_sub: OWNER, confirm: true, from: later.id, now: now + 12 * DAY })).error, "not_pinned");
});

test("OP-5b 2026-12-04 the owner's pin and resume start no cooldown: right after a resume the tuner activates a better set (evidence rule unchanged); its next own change waits 7 days", async () => {
  // Owner: "Weight quorum terbukti worse, tapi maaih tunggu 7 hari, cabut aturan 7hari ini karena kita punya preview."
  const env = env0();
  const now = T0 + 401 * M15;
  await setOwnerWitnessWeights(env, { weights: H4_UP, actor_sub: OWNER, confirm: true, from: witnessWeightsId(EXTENDED_WITNESS_WEIGHTS), now });
  const pre = await resumeWitnessTuning(env, { actor_sub: OWNER, now: now + 3_600_000 });
  assert.deepEqual([pre.preview.cooldown_until, pre.preview.cooldown_days], [null, 7], "no cooldown runs: the tuner has made no change of its own");
  const { sent, send } = lines();
  assert.equal((await resumeWitnessTuning(env, { actor_sub: OWNER, confirm: true, from: witnessWeightsId(H4_UP), now: now + 3_600_000, send })).ok, true);
  assert.equal(events(env).at(-1).detail.cooldown_until, null);
  assert.match(sent[0], /the tuner may change it from its next sweep, only for a set better on discovery and holdout\.$/);
  assert.doesNotMatch(sent[0], /no earlier than/);
  assert.equal((await readWitnessTuning(env, { now: now + 3_600_000, useCache: false })).owner_pin.cooldown_until, null);
  const around = compareWitnessWeights({ decisions: Array.from({ length: 400 }, (_, i) => decision(i)), outcome, active: H4_UP, now });
  // The evidence rule is unchanged: nothing better on discovery and holdout, nothing moves.
  const none = await applyWitnessTuning(env, { replay: { ...around, candidates: around.candidates.map((c) => ({ ...c, verdict: "not_better" })) }, now: now + 3_600_000 + 60_000 });
  assert.equal(none.status, "unchanged");
  assert.match(none.reason, /no candidate is better/);
  // The next sweep, a minute after the resume (an hour after the pin): the better set activates.
  const next = await applyWitnessTuning(env, { replay: around, now: now + 3_600_000 + 60_000 });
  assert.equal(next.status, "activated", JSON.stringify(next));
  assert.equal(next.from, witnessWeightsId(H4_UP));
  // Two automatic changes stay 7 days apart.
  const again = compareWitnessWeights({ decisions: Array.from({ length: 400 }, (_, i) => decision(i)), outcome, active: (await activeWitnessTuning(env, { now: now + 2 * 3_600_000 })).weights, now });
  const day6 = await applyWitnessTuning(env, { replay: again, now: now + 3_600_000 + 60_000 + 6 * DAY });
  assert.equal(day6.status, "unchanged");
  assert.match(day6.reason, /the tuner's last automatic change was less than 7 days ago/);
  assert.deepEqual((await witnessTuningState(env, { useCache: false })).history.map((h) => h.kind), ["owner_pinned", "owner_resumed", "activated"]);
});

test("OP-6 the impact preview: quorum flips per mode and side, stance transitions, the tuner's paired comparison; read only", async () => {
  const decisions = [...Array.from({ length: 6 }, (_, i) => decision(i)), ...Array.from({ length: 4 }, (_, i) => decision(10 + i, { mode: "scalp" }))];
  const same = witnessImpact({ decisions, outcome, active: EXTENDED_WITNESS_WEIGHTS, proposed: EXTENDED_WITNESS_WEIGHTS });
  assert.equal(same.replayed, 10);
  assert.equal(same.stance.differing, 0);
  assert.deepEqual(same.stance.transitions, {});
  for (const m of Object.values(same.quorum_flips)) assert.deepEqual([m.long, m.short], [{ now_pass: 0, now_fail: 0 }, { now_pass: 0, now_fail: 0 }]);
  const imp = witnessImpact({ decisions, outcome, active: EXTENDED_WITNESS_WEIGHTS, proposed: NEWS_UP });
  assert.deepEqual(imp.quorum_flips.intraday, { decisions: 6, long: { now_pass: 0, now_fail: 6 }, short: { now_pass: 6, now_fail: 0 } }, "the short quorum passes, its key levels still hold it back");
  // Per mode: scalp's lower quorum minimum (0.45) keeps the long there.
  assert.deepEqual(imp.quorum_flips.scalp, { decisions: 4, long: { now_pass: 0, now_fail: 0 }, short: { now_pass: 4, now_fail: 0 } });
  assert.deepEqual(imp.stance, { differing: 6, transitions: { "BUY->WAIT": 6 } });
  assert.deepEqual([imp.tuner.scored, imp.tuner.proposed_better, imp.tuner.active_better, imp.tuner.proposed_entries, imp.tuner.active_entries], [10, 6, 0, 4, 10]);
  assert.equal(imp.tuner.meets_minimum_sample, false);
  assert.ok(imp.tuner.arms_around_proposed > 0);
  assert.doesNotMatch(JSON.stringify(imp), /\d{4}\.\d/, "no price");
  // Through D1: owner only, validated, and nothing written.
  const env = env0({ SIGNAL_CACHE: { async get() { return null; } } });
  const bad = await witnessWeightsImpact(env, { weights: { ...EXTENDED_WITNESS_WEIGHTS, SESSION: 0.03, D1: EXTENDED_WITNESS_WEIGHTS.D1 - 0.01 }, actor_sub: OWNER });
  assert.deepEqual([bad.error, bad.http_status, bad.problems], ["invalid_weights", 400, ["fixed:SESSION"]]);
  const ok = await witnessWeightsImpact(env, { weights: NEWS_UP, actor_sub: OWNER, days: 99, now: T0 + 30 * M15 });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.window_days, 21, "at most the tuner's window");
  assert.deepEqual([ok.active.source, ok.proposed.id], ["default", witnessWeightsId(NEWS_UP)]);
  assert.ok(ok.caveats.length >= 3);
  assert.equal(stateRows(env).length, 0);
  assert.equal(events(env).length, 0);
});

test("OP-7 without a pin nothing changes: the tuner, the engine's set, the doctrine fact, the report and the fidelity are as before", async () => {
  const env = env0({ SIGNAL_CACHE: { async get() { return null; } } });
  const now = T0 + 401 * M15;
  const decisions = Array.from({ length: 400 }, (_, i) => decision(i));
  // replayFidelity is the old inline loop, moved: the same counts.
  const replay = compareWitnessWeights({ decisions, outcome, now });
  assert.deepEqual(replay.replay_fidelity, { checks: 800, matched: 800, share: 1 });
  assert.deepEqual(replayFidelity(decisions), replay.replay_fidelity);
  assert.equal((await activeWitnessTuning(env, { now })).source, "default");
  assert.equal((await activeWitnessTuning(env, { now })).pinned_at, undefined, "no new key on the unpinned path");
  assert.equal((await applyWitnessTuning(env, { replay, now })).status, "activated");
  const read = await readWitnessTuning(env, { now: now + 1, useCache: false });
  assert.equal(read.mode, "auto");
  assert.equal(read.active.source, "auto_tuned");
  assert.equal("pinned_at" in read.active, false);
  assert.deepEqual(Object.keys(read).filter((k) => k === "owner_pin"), ["owner_pin"], "the one additive key");
  assert.deepEqual([read.owner_pin.pinned, read.owner_pin.tuner, read.owner_pin.can_pin, read.owner_pin.auto_before_pin], [false, "auto", true, null]);
  assert.equal("owner_pin" in witnessTuningReport(read), false, "Aether's report is unchanged");
  assert.equal((await nexusFacts(env))["decision.witness_tuning"], "auto");
  assert.equal((await readWitnessTuning({ ...env, WITNESS_TUNING_MODE: "default" }, { now, useCache: false })).owner_pin.can_pin, false);
  assert.equal((await readWitnessTuning({ DB: env.DB }, { now, useCache: false })).owner_pin.tuner, "off");
  // The replay of one decision is the same under any state: replayDecision reads only the weights.
  assert.deepEqual(replayDecision(decisions[0], EXTENDED_WITNESS_WEIGHTS).stance, "BUY");
});

test("OP-8 the witness module is outside ENGINE_CODE (the engine hashes do not move)", () => {
  for (const file of Object.keys(ENGINE_CODE)) assert.doesNotMatch(file, /witness|doctrine-facts|cfc-pack/, file);
});

// ---------------------------------------------------------------- the Omega Worker's routes

const TEAM = "cryptophys.cloudflareaccess.com", AUD = "a".repeat(64), NOW_S = 1_794_220_000;
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const certsFetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
async function jwt(claims) {
  const head = enc({ alg: "RS256", kid: "k1" }), body = enc({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW_S + 600, ...claims });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
const ORIGIN = "https://omega.cryptophys.work";
const req = (method, path, { token, body, headers = {} } = {}) => new Request(`${ORIGIN}${path}`, {
  method, body: body == null ? undefined : JSON.stringify(body),
  headers: { "cf-access-jwt-assertion": token, origin: ORIGIN, ...(body != null ? { "content-type": "application/json" } : {}), ...headers }
});
function gateway(reply = (name, input) => ({ ok: true, name, input })) {
  const calls = [];
  const O = new Proxy({}, { get: (_t, name) => (name === "then" ? undefined : async (input) => { calls.push({ name: String(name), input }); return reply(String(name), input); }) });
  return { O, calls };
}

test("OP-9 POST /api/witness-weights, /resume, /replay: a person, the owner, same origin, JSON; the refusal's status passes through", async () => {
  resetKeyCacheForTests();
  const opts = { fetchImpl: certsFetch, now: NOW_S };
  const owner = await jwt({ email: "owner@example.com", sub: OWNER }), guest = await jwt({ email: "guest@example.com", sub: "guest-sub" }), svc = await jwt({ common_name: "ci.access" });
  const { O, calls } = gateway();
  const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OMEGA: O, OWNER_ACCESS_SUB: OWNER };
  const body = { weights: NEWS_UP, confirm: true, from: "ww:0123abcd" };
  for (const path of ["/api/witness-weights", "/api/witness-weights/resume", "/api/witness-weights/replay"]) {
    assert.equal((await handle(req("POST", path, { token: guest, body }), env, opts)).status, 403, `${path} guest`);
    assert.equal((await handle(req("POST", path, { token: svc, body }), env, opts)).status, 403, `${path} a service token never pins`);
    const cross = await handle(req("POST", path, { token: owner, body, headers: { "sec-fetch-site": "cross-site" } }), env, opts);
    assert.deepEqual([cross.status, (await cross.json()).error], [403, "same_origin_only"]);
    assert.equal((await handle(req("POST", path, { token: owner, body }), { ...env, OWNER_ACCESS_SUB: "" }, opts)).status, 403, `${path} fail closed`);
    assert.equal((await handle(req("GET", path, { token: owner }), env, opts)).status, 405);
  }
  assert.deepEqual(calls, [], "nothing reached the AI Worker");
  const pin = await handle(req("POST", "/api/witness-weights", { token: owner, body }), env, opts);
  assert.equal(pin.status, 200);
  assert.deepEqual(calls.at(-1), { name: "setWitnessWeights", input: { weights: NEWS_UP, confirm: true, from: "ww:0123abcd", actor: "owner@example.com", actor_sub: OWNER } });
  await handle(req("POST", "/api/witness-weights/resume", { token: owner, body: { confirm: true, from: "ww:0123abcd" } }), env, opts);
  assert.deepEqual(calls.at(-1), { name: "resumeWitnessWeights", input: { confirm: true, from: "ww:0123abcd", actor: "owner@example.com", actor_sub: OWNER } });
  await handle(req("POST", "/api/witness-weights/replay", { token: owner, body: { weights: NEWS_UP, days: 7 } }), env, opts);
  assert.deepEqual(calls.at(-1), { name: "witnessWeightsImpact", input: { weights: NEWS_UP, days: 7, actor: "owner@example.com", actor_sub: OWNER } });
  const noWeights = await handle(req("POST", "/api/witness-weights", { token: owner, body: { weights: [1, 2] } }), env, opts);
  assert.deepEqual([noWeights.status, (await noWeights.json()).error], [400, "invalid_weights"]);
  // The AI Worker's refusals keep their status (409 stale, 409 not_pinned, 403 owner_only).
  const refuse = gateway(() => ({ ok: false, error: "stale", http_status: 409 }));
  const stale = await handle(req("POST", "/api/witness-weights", { token: owner, body }), { ...env, OMEGA: refuse.O }, opts);
  assert.deepEqual([stale.status, (await stale.json()).error], [409, "stale"]);
});
