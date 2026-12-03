// Gating phase 2, PR-G2.2: the owner's direct write of a council knob (src/council-knob-owner.mjs). Synthetic fixtures
// only; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { seedEnv } from "./support/cfc-fixtures.mjs";
import { decisionRow, runKnobProposals } from "../src/council-knob-tuning.mjs";
import { readKnobOverrides, resetKnobCache, KNOBS_KEY } from "../src/council-knobs.mjs";
import { ensureSessionSchema, resetSessionSchemaForTests } from "../src/cfc-session.mjs";
import { ensureLedgerSchema } from "../src/signal-ledger.mjs";
import { thresholdPart } from "../src/gating-view.mjs";
import {
  OWNER_KNOB_IDS, OWNER_KNOB_REVERT, ownerKnobMin, checkOwnerKnob, ownerRevertVerdict, setOwnerKnob, readOwnerKnobs, runOwnerKnobRevert, ownerKnobTrades
} from "../src/council-knob-owner.mjs";

const OWNER = "owner-sub-test";
const T0 = Date.parse("2026-11-01T00:00:00Z");
const MIN = 60_000, DAY = 86_400_000;

function decision(i, { stance = "SELL", bias = "BEARISH", confidence = 0.6, mode = "scalp", rShort = 1, rLong = -1 } = {}) {
  const key = `OANDA:XAUUSD:15:${T0 + i * 15 * MIN}`;
  const checks = (q) => [{ id: "market_open", pass: true }, { id: "fresh", pass: true }, { id: "quorum", pass: q }, { id: "no_veto", pass: true }];
  return {
    decision_key: key, decided_at: new Date(T0 + i * 15 * MIN).toISOString(),
    decision_json: JSON.stringify({ stance, bias, confidence, trading_mode: mode, quorum: { long_share: 0.2, short_share: 0.7, score: -0.3 }, rules: { lean: 0.1 },
      guardrails: { long: { checks: checks(false) }, short: { checks: checks(true) } }, trade: null }),
    setups: { SELL: JSON.stringify({ "e0@s1": { s: rShort > 0 ? "target" : "stop", r: rShort, f: 1 } }), BUY: JSON.stringify({ "e0@s1": { s: "stop", r: rLong, f: 1 } }) }
  };
}
// 40 low-confidence SELLs that lost, 20 at 0.7 that won: raising min_confidence drops the losers.
const GOOD = [...Array.from({ length: 40 }, (_, i) => decision(i, { confidence: 0.42, rShort: -1 })), ...Array.from({ length: 20 }, (_, i) => decision(40 + i, { confidence: 0.7, rShort: 1 }))];
const GOOD_ROWS = GOOD.map((d) => decisionRow(d, d.setups));

async function env0(extra = {}) {
  resetSessionSchemaForTests(); resetKnobCache();
  const env = await seedEnv();
  Object.assign(env, { OWNER_ACCESS_SUB: OWNER }, extra);
  await ensureSessionSchema(env.DB);
  await ensureLedgerSchema(env.DB);
  const { OMEGA_SCHEMA_SQL } = await import("../src/omega-broker.mjs");
  for (const q of OMEGA_SCHEMA_SQL ?? []) await env.DB.prepare(q).run();
  const { DECISION_SCHEMA_SQL } = await import("../src/decision-engine.mjs");
  const { PLAN_LEARNING_SCHEMA_SQL } = await import("../src/plan-learning.mjs");
  for (const q of [...DECISION_SCHEMA_SQL, ...PLAN_LEARNING_SCHEMA_SQL]) await env.DB.prepare(q).run();
  return env;
}
let tradeN = 0;
async function trade(env, { at, r, mode = "intraday" }) {
  const n = ++tradeN;
  const key = `OANDA:XAUUSD:15:${T0 + n * 15 * MIN}`;
  await env.DB.prepare("INSERT INTO omega_intents (id, kind, payload, status, created_ms, updated_ms) VALUES (?, 'open', ?, 'done', ?, ?)").bind(`i${n}`, JSON.stringify({ decision_key: key }), at, at).run();
  await env.DB.prepare("INSERT INTO signal_ledger (id, source, candle_key, opened_at, side, entry, stop, tp1, updated_at, trading_mode, omega_status, r_omega) VALUES (?, 'decision', ?, ?, 'SELL', 1, 1, 1, ?, ?, 'closed', ?)")
    .bind(`l${n}`, key, new Date(at).toISOString(), new Date(at).toISOString(), mode, r).run();
}
const doc = async (env) => JSON.parse(await env.SIGNAL_CACHE.get(KNOBS_KEY));
const events = async (env) => ((await env.DB.prepare("SELECT actor, action, detail FROM omega_events ORDER BY id").all()).results ?? []).map((e) => ({ ...e, detail: JSON.parse(e.detail) }));

test("G22-1 owner only; the six registry knobs; registry bounds; min_confidence floor 0.40 unless the calibration is on", async () => {
  assert.deepEqual([...OWNER_KNOB_IDS].sort(), ["decision.min_confidence", "decision.min_rrr.intraday", "decision.min_rrr.swing", "decision.quorum_min.intraday", "decision.quorum_min.scalp", "decision.quorum_min.swing"]);
  assert.deepEqual([OWNER_KNOB_REVERT.losing_trades, OWNER_KNOB_REVERT.net_below_r], [5, 0], "pre-registered");
  assert.equal(ownerKnobMin("decision.min_confidence", {}), 0.4, "record (the default) keeps the floor");
  assert.equal(ownerKnobMin("decision.min_confidence", { CONFIDENCE_CALIBRATION_MODE: "record" }), 0.4);
  assert.equal(ownerKnobMin("decision.min_confidence", { CONFIDENCE_CALIBRATION_MODE: "on" }), 0.3, "on: the registry's own min");
  assert.equal(checkOwnerKnob({}, "decision.min_confidence", 0.35).error, "below_floor");
  assert.equal(checkOwnerKnob({ CONFIDENCE_CALIBRATION_MODE: "on" }, "decision.min_confidence", 0.35).ok, true);
  assert.equal(checkOwnerKnob({}, "decision.min_confidence", 0.65).error, "invalid_value", "above the registry's max");
  assert.equal(checkOwnerKnob({}, "decision.min_rrr.intraday", 0.9).error, "invalid_value");
  assert.equal(checkOwnerKnob({}, "agents.max_risk_atr", 2).error, "unknown_knob");
  const env = await env0();
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.5, actor_sub: "someone-else", rows: GOOD_ROWS })).error, "owner_only");
  assert.equal((await setOwnerKnob({ ...env, OWNER_ACCESS_SUB: "" }, { knob: "decision.min_confidence", value: 0.5, actor_sub: OWNER, rows: GOOD_ROWS })).error, "owner_only", "no owner configured: nobody");
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.4, actor_sub: OWNER, rows: GOOD_ROWS })).error, "unchanged", "0.40 is today's value");
  assert.equal(await env.SIGNAL_CACHE.get(KNOBS_KEY), null, "no write on a refusal");
});

test("G22-2 preview carries the shadow evidence; confirm checks from (stale otherwise) and writes by:owner; readers, event, Telegram, Gating row", async () => {
  const env = await env0();
  const now = T0 + 30 * DAY;
  const sent = [];
  const pv = await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.5, actor_sub: OWNER, now, rows: GOOD_ROWS, send: async (t) => sent.push(t) });
  assert.equal(pv.confirm_required, true);
  assert.deepEqual([pv.preview.from, pv.preview.value, pv.preview.min, pv.preview.max], [0.4, 0.5, 0.4, 0.6]);
  assert.deepEqual([pv.preview.evidence.changed, pv.preview.evidence.removed, pv.preview.evidence.mean_gain_r, pv.preview.evidence.pass], [40, 40, 1, true]);
  assert.deepEqual(pv.preview.revert, { ...OWNER_KNOB_REVERT, mode: "all" });
  assert.equal(await env.SIGNAL_CACHE.get(KNOBS_KEY), null, "a preview writes nothing");
  assert.equal(sent.length, 0);
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.5, confirm: true, from: 0.45, actor_sub: OWNER, now, rows: GOOD_ROWS })).error, "stale");
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.5, confirm: true, actor_sub: OWNER, now, rows: GOOD_ROWS })).error, "stale", "no from: stale");
  const ok = await setOwnerKnob(env, { knob: "decision.min_confidence", value: 0.5, confirm: true, from: 0.4, actor_sub: OWNER, now, rows: GOOD_ROWS, send: async (t) => sent.push(t) });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const live = (await doc(env)).live["decision.min_confidence"];
  assert.deepEqual([live.value, live.from, live.by, live.since_ms, live.prior], [0.5, 0.4, "owner", now, null]);
  resetKnobCache();
  assert.deepEqual(await readKnobOverrides(env, { now }), { "decision.min_confidence": 0.5 }, "every reader applies it");
  const ev = await events(env);
  assert.deepEqual([ev.length, ev[0].actor, ev[0].action, ev[0].detail.from, ev[0].detail.to, ev[0].detail.evidence.changed], [1, "owner", "council_knob", 0.4, 0.5, 40]);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^XAUUSD SYSTEM · Council knob .+ \(decision\.min_confidence\) set by the owner: 0\.4 → 0\.5\. Shadow evidence: 40 changed decisions, \+1R each; the tuner's gate passes it\. It goes back by itself after 5 losing trades while the net since then is below 0R\.$/);
  const owned = await readOwnerKnobs(env);
  assert.deepEqual(Object.keys(owned), ["decision.min_confidence"]);
  const row = thresholdPart(env, { mode: "intraday", knobs: { "decision.min_confidence": 0.5 }, owned }).knobs.find((k) => k.id === "decision.min_confidence");
  assert.deepEqual([row.live, row.set_by, row.owner_write, row.owner_min, row.write, row.owner.from], [0.5, "owner", true, 0.4, "council-proposal", 0.4]);
  const plain = thresholdPart(env, { mode: "intraday" }).knobs.find((k) => k.id === "decision.min_rrr.swing");
  assert.deepEqual([plain.set_by, plain.owner], [null, null], "no override: neither");
  resetKnobCache();
});

test("G22-3 the tuner never rolls back an owner value; a proposal on an owner-held knob stays in shadow (owner_held)", async () => {
  const env = await env0();
  const now = T0 + 30 * DAY;
  await env.SIGNAL_CACHE.put(KNOBS_KEY, JSON.stringify({ version: 1, live: { "decision.min_confidence": { value: 0.5, from: 0.4, by: "owner", since_ms: T0 - DAY, prior: null } }, held: {}, retired: [] }));
  // Decisions since the owner's write where the old value would have done far better: the tuner's rollback test would fire.
  for (const d of Array.from({ length: 25 }, (_, i) => { const x = decision(3000 + i, { stance: "WAIT", confidence: 0.42, rShort: 1 }); const j = JSON.parse(x.decision_json); j.overruled = { by: "guardrail", wanted: "SELL", failed: [{ check: "confidence" }] }; return { ...x, decision_json: JSON.stringify(j) }; })) {
    await env.DB.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, 'council', ?)").bind(d.decision_key, d.decided_at, d.decided_at, "WAIT", 0.42, d.decision_json).run();
  }
  await env.DB.prepare("INSERT INTO council_proposals (id, session_id, option_id, kind, title, knob, from_value, value, spec, option_json, state, note, report_id, accepted_by, accepted_ms, updated_ms) VALUES ('cp1', 's', 'o', 'policy_parameter', 't', 'decision.min_confidence', 0.5, 0.55, NULL, '{}', 'queued_shadow', NULL, NULL, 'owner', ?, ?)").bind(now - DAY, now - DAY).run();
  const r = await runKnobProposals(env, { now, publish: async () => ({}) });
  assert.equal(r.status, "ok", JSON.stringify(r));
  assert.deepEqual(r.actions, [{ knob: "decision.min_confidence", action: "owner_held" }]);
  const p = await env.DB.prepare("SELECT state, note FROM council_proposals WHERE id = 'cp1'").first();
  assert.equal(p.state, "shadow"); assert.match(p.note, /the owner holds this knob/);
  const live = (await doc(env)).live["decision.min_confidence"];
  assert.deepEqual([live.value, live.by], [0.5, "owner"], "kept");
  resetKnobCache();
});

test("G22-4 the tuner re-reads before its write: an owner write made during its run wins", async () => {
  const env = await env0();
  const now = T0 + 30 * DAY;
  const kv = env.SIGNAL_CACHE;
  let reads = 0;
  const get = kv.get.bind(kv);
  env.SIGNAL_CACHE = { ...kv, get: async (k, ...a) => {
    reads++;
    if (k === KNOBS_KEY && reads === 2) await kv.put(KNOBS_KEY, JSON.stringify({ version: 1, live: { "decision.min_rrr.swing": { value: 2.5, from: 2, by: "owner", since_ms: now, prior: null } }, held: {}, retired: [] }));
    return get(k, ...a);
  }, put: kv.put.bind(kv) };
  const r = await runKnobProposals(env, { now, publish: async () => ({}) });
  assert.equal(r.status, "ok", JSON.stringify(r));
  const d = JSON.parse(await kv.get(KNOBS_KEY));
  assert.deepEqual([d.live["decision.min_rrr.swing"]?.value, d.live["decision.min_rrr.swing"]?.by], [2.5, "owner"]);
  assert.equal(d.day, new Date(now).toISOString().slice(0, 10), "the tuner's own fields still written");
  resetKnobCache();
});

test("G22-5 the revert verdict: 5 losses and net below 0R, both needed", () => {
  assert.deepEqual(ownerRevertVerdict([-1, -1, -1, -1, -0.5]), { n: 5, losses: 5, net_r: -4.5, revert: true });
  assert.equal(ownerRevertVerdict([-1, -1, -1, -1]).revert, false, "4 losses");
  assert.equal(ownerRevertVerdict([-1, -1, -1, -1, -1, 3, 3]).revert, false, "5 losses, net +1R");
  assert.equal(ownerRevertVerdict([-1, -1, -1, -1, -1, 2, 2]).revert, true, "net -1R");
  assert.equal(ownerRevertVerdict([-1, -1, -1, -1, -1, 2.5, 2.5]).revert, false, "net 0R is not below 0");
  assert.deepEqual(ownerRevertVerdict(null), { n: 0, losses: 0, net_r: 0, revert: false });
  assert.equal(ownerRevertVerdict([NaN, -1, -1, -1, -1, -1]).n, 5, "non-numbers ignored");
});

test("G22-6 the hourly revert: by the knob's mode, since the write; the tuner's prior returns; event, record and Telegram", async () => {
  const env = await env0();
  const since = T0 + 10 * DAY, now = T0 + 20 * DAY;
  const prior = { value: 0.55, from: 0.5, proposal_id: "cp_t", since_ms: T0 };
  await env.SIGNAL_CACHE.put(KNOBS_KEY, JSON.stringify({ version: 1, live: {
    "decision.quorum_min.swing": { value: 0.6, from: 0.55, by: "owner", since_ms: since, prior },
    "decision.min_rrr.intraday": { value: 2, from: 1.5, by: "owner", since_ms: since, prior: null }
  }, held: {}, retired: [] }));
  for (let i = 0; i < 4; i++) await trade(env, { at: since + (i + 1) * 3600_000, r: -1, mode: "swing" });
  await trade(env, { at: since + 5 * 3600_000, r: -0.5, mode: "swing" });
  for (let i = 0; i < 3; i++) await trade(env, { at: since - (i + 1) * 3600_000, r: -1, mode: "swing" }); // before the write: not counted
  for (let i = 0; i < 6; i++) await trade(env, { at: since + (i + 1) * 3600_000, r: -1, mode: "scalp" }); // another mode
  await trade(env, { at: since + 3600_000, r: 2, mode: "intraday" });
  assert.equal((await ownerKnobTrades(env.DB, { sinceMs: since, mode: "swing" })).length, 5);
  assert.equal((await ownerKnobTrades(env.DB, { sinceMs: since })).length, 12, "all modes for a mode-free knob");
  const sent = [];
  const r = await runOwnerKnobRevert(env, { now, send: async (t) => sent.push(t) });
  assert.equal(r.status, "reverted", JSON.stringify(r));
  assert.deepEqual(r.reverted, ["decision.quorum_min.swing"]);
  assert.deepEqual(r.knobs.find((k) => k.knob === "decision.quorum_min.swing"), { knob: "decision.quorum_min.swing", n: 5, losses: 5, net_r: -4.5, revert: true });
  const d = await doc(env);
  assert.deepEqual(d.live["decision.quorum_min.swing"], { ...prior, since_ms: now }, "the tuner's value returns, its clock restarted");
  assert.equal(d.live["decision.min_rrr.intraday"].by, "owner", "the intraday knob kept (no losses)");
  assert.deepEqual(d.owner_reverted.map((x) => [x.knob, x.value, x.to, x.n, x.losses, x.net_r]), [["decision.quorum_min.swing", 0.6, 0.55, 5, 5, -4.5]]);
  const ev = await events(env);
  assert.deepEqual(ev.map((e) => [e.actor, e.action, e.detail.knob, e.detail.from, e.detail.to]), [["agent:knobs", "council_knob_reverted", "decision.quorum_min.swing", 0.6, 0.55]]);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^XAUUSD SYSTEM · Council knob .+ \(decision\.quorum_min\.swing\) back from the owner's 0\.6 to 0\.55: 5 of the 5 trades since the owner's value lost, net -4\.5R\. The owner can set it again\.$/);
  assert.equal((await runOwnerKnobRevert(env, { now })).status, "kept", "the next hour: nothing more to do");
  resetKnobCache();
});

test("G22-7 reset returns the value before the owner's; only an owner-held knob resets", async () => {
  const env = await env0();
  const now = T0 + 30 * DAY;
  const sent = [];
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_rrr.swing", reset: true, actor_sub: OWNER, now })).error, "not_owner_held");
  const w = await setOwnerKnob(env, { knob: "decision.min_rrr.swing", value: 2.5, confirm: true, from: 2, actor_sub: OWNER, now, rows: [] });
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.equal(w.preview.evidence.changed, 0, "no rows: the evidence says so");
  const r = await setOwnerKnob(env, { knob: "decision.min_rrr.swing", reset: true, actor_sub: OWNER, now: now + DAY, send: async (t) => sent.push(t) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await doc(env)).live["decision.min_rrr.swing"], undefined, "no prior: the code's value");
  assert.deepEqual([r.knob.value, r.knob.set_by], [2, null]);
  assert.deepEqual(sent, ["XAUUSD SYSTEM · Council knob Minimum reward to risk, swing mode (decision.min_rrr.swing) reset by the owner: 2.5 → 2."]);
  assert.equal((await setOwnerKnob(env, { knob: "decision.min_rrr.swing", reset: true, actor_sub: "x", now })).error, "owner_only");
  resetKnobCache();
});

test("G22-8 the route and the gateway: owner, same origin, JSON, 405 list; the AI Worker checks the owner again", () => {
  const omega = readFileSync(new URL("../workers/xauusd-omega/src/omega.mjs", import.meta.url), "utf8");
  const i = omega.indexOf('if (route === "POST /api/council-knobs")');
  assert.ok(i > 0);
  const block = omega.slice(i, omega.indexOf("\n    }\n", i));
  for (const t of ["personJson(request, url, identity, 1024)", "same_origin_only", "OWNER_ACCESS_SUB", "owner_only", "env.OMEGA.setCouncilKnob", "confirm: r.body.confirm === true", "\"council_knob_failed\""]) assert.ok(block.includes(t), t);
  assert.match(omega, /"\/api\/feature-switches", "\/api\/council-knobs", "\/api\/doctrine\/owner-amendment"/);
  const idx = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const g = idx.slice(idx.indexOf("async setCouncilKnob("), idx.indexOf("async setFeatureSwitch("));
  assert.ok(g.includes("await this.fs()") && g.includes("setOwnerKnob(this.env") && g.includes("actor_sub: input?.actor_sub ?? null"));
  assert.match(idx, /getUTCMinutes\(\) < 5\) \{\n\s+const ownerKnobs = await runOwnerKnobRevert\(env/);
});
