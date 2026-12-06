// MS3 (2026-12-03, record only): the shadow modes' full record (src/mode-shadow-record.mjs, D1 mode_shadow_record). For
// every 15m decision and every mode not in force, one compact row whether or not it trades: stance, reason, per side the
// guardrail checks with the numbers a replay needs. The live decision and MS2's mode_shadow_plans rows are unchanged
// byte for byte; the mode selector does not read the new rows.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import * as pl from "../src/plan-learning.mjs";
import * as ms from "../src/mode-selector.mjs";
import * as au from "../src/ai-usage.mjs";
import * as rt from "../src/room-tuning.mjs";
import {
  replayShadowStance, replayChecks, ensureModeShadowRecordSchema, pruneModeShadowRecords, MODE_SHADOW_RECORD_KEEP_DAYS
} from "../src/mode-shadow-record.mjs";
import { resetCouncilSchemaForTests } from "../src/strategy-council.mjs";
import { resetLedgerSchemaCacheForTests } from "../src/signal-ledger.mjs";
import { resetStrategyArmSchemaCacheForTests } from "../src/strategy-arm.mjs";
import { resetSessionSchemaForTests } from "../src/cfc-session.mjs";
import { priceKeysIn } from "../scripts/quant-replay-cli.mjs";
import { d1, kv, failingAi, ENV_BASE, loaded, CLOSE, NOW } from "./fixtures/mode-shadow.mjs";

const { assess, shadowModeDecisions, runDecisionEngine, modeThresholds, TRADING_MODE_KEY } = de;
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const reset = () => { de.resetDecisionSchemaCacheForTests(); pl.resetPlanLearningSchemaCacheForTests(); ms.resetModeSchemaForTests(); au.resetAiUsageSchemaCacheForTests(); rt.resetRoomTuningCacheForTests(); resetCouncilSchemaForTests(); resetLedgerSchemaCacheForTests(); resetStrategyArmSchemaCacheForTests(); resetSessionSchemaForTests(); };
const decisionEnv = async (over = {}, mode = "intraday") => { reset(); const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: failingAi, ...ENV_BASE, ...over }; await env.SIGNAL_CACHE.put(TRADING_MODE_KEY, mode); return env; };
const decideBar = (env, l = loaded()) => runDecisionEngine(env, { barClose: CLOSE, now: NOW, clock: () => NOW + 5_000, loaded: l });
const rows = (env, t) => { try { return env.DB.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all(); } catch { return []; } };
const records = (env) => rows(env, "mode_shadow_record").sort((a, b) => a.mode.localeCompare(b.mode));
const answer = (stance, confidence = 0.7) => ({ answer: { stance, bias: "BULLISH", confidence, entry_type: "limit", target: "tp1", summary: `Decision ${stance}, bias bullish: test.`, reasons: ["test"], risks: [], weighed: [] } });
const pure = (live, { l = loaded(), council = null, over = {}, full = false } = {}) => {
  const env = { ...ENV_BASE, TRADING_MODE: live, ...over };
  const assessment = assess(l, { now: NOW, env });
  return shadowModeDecisions({ loaded: l, assessment, council, env, now: NOW, full });
};
// The code's thresholds of a mode in the record's compact keys (the replay's "code thresholds").
const codeTh = (mode, knobs = null) => { const t = modeThresholds(mode, knobs); return { q: t.quorum_min, r: t.min_rrr, l: t.lean, n: t.target === "nearest" ? 1 : 0 }; };

// Scenarios run through runDecisionEngine; the hashes of the live decision rows and of mode_shadow_plans were taken on
// main 8548865 before this change (the record write is new; nothing else may move).
const SCENARIOS = [
  ["buy", {}, "intraday", () => loaded()],
  ["wait", {}, "intraday", () => loaded({ decision: "WAIT" })],
  ["skip", { COUNCIL_SKIP_BLOCKED: "on" }, "swing", () => loaded()],
  ["asked", { COUNCIL_SKIP_BLOCKED: "off" }, "swing", () => loaded()],
  ["scalp", {}, "scalp", () => loaded()],
  ["trend", {}, "intraday", () => loaded({ regime: "normal-trending" })]
];
const MAIN = {
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  buy: ["2d9282cb296daabb86a2605fa0f8356ce9b17111caf45d0872be6e7e87ea3e47", "ea0d832c52a1a073f7afd802a880a37ad04bfe48c55b5ca4d716f259a3653eaf", 2],
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  wait: ["506894b9127b3123b370a2b03736b58989a446f33e1c636c7c38c4efc9b8c47c", "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945", 0],
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  skip: ["35fdf69fe693ae4ade4647e857585360571202867f82fd143fd8cdb3284cea07", "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945", 0],
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  asked: ["ec9a365f3e879beaca4ed1e3b2a8e1b7acc778d6ed7522d1e6a15c000e5932a1", "318fbfe199d53af1e79a714cfa13e3bde4466492574cf579d6076107bb7fb855", 3],
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  scalp: ["9204029c01b452e293b956e4d9febaf860601ec38cd93d3f00e1a75aa3f1ceb2", "5390333f27d2c4fa4f4d6b7bb861497f86462a143878cdcb10620ddbcdc8f194", 2],
  // SW1b (2026-12-06): re-pinned again. Every decision record carries `witness_rule` "sw1b" (the witness era token), and the mode evidence restarts (the owner: "Restart"): MS2's rows carry rule_version ...+witness_rule@sw1b; nothing else in this output moved.
  // SW1 (2026-12-06, owner: "keluarkan dan distribusi ke masing masing TF"): re-pinned. The STRATEGY witness left the quorum, which moves the
  // quorum and what reads it (the record, the council's messages, the quorum check, management's power); see test/strategy-witness.test.mjs.
  trend: ["3feb3d55d8b956f79d519e6309a70b0970e75f731c7d2b51815903fd25c069b8", "76b065f8b04b88f51d7ff2b6e366777d0b6c09888e59ab61fa49fe82c227498d", 1]
};
// shadowModeDecisions' output without `full`, hashed on main 8548865.
const PURE_MAIN = {
  "i-null": ["intraday", null, {}, "927601bc32145989c61291bc4c3bad9270f4b4c959ff146c2ecf870b17fb4fb3"],
  "i-buy": ["intraday", answer("BUY"), {}, "927601bc32145989c61291bc4c3bad9270f4b4c959ff146c2ecf870b17fb4fb3"],
  "i-wait": ["intraday", answer("WAIT"), {}, "5903dd6f6aac63f018e5ee72d55d47c737ac14ecc81417c5843fd26a43eff2ea"],
  "i-low": ["intraday", answer("BUY", 0.3), {}, "404ae038dec05dd3f6bb89c86048cac8d4372d3cc94cd6fe0be07b8ca384bd6b"],
  "i-sell": ["intraday", answer("SELL"), {}, "86eb9e29c20d72d30434a61c16132792ebb8b5a046f1e572d6852ae542dd9d58"],
  "s-wait": ["swing", answer("WAIT"), {}, "46222209208635dce690db77d172f044387c3c77256fe4ea881bd3905ff87c1b"],
  "sc-buy": ["scalp", answer("BUY"), {}, "bd287f078b00c8dd8482d51e1f1a01c08f3438eccbe3be75d91af97c48058a7c"],
  "i-trend": ["intraday", null, { regime: "normal-trending" }, "3241da6aa2aaa2488bd2ebabd30fb61cb9d67032dd1ecdb689a927030938193a"]
};

test("MSR-1 byte for byte: the live decision and the mode_shadow_plans rows equal main's in every scenario; the pure pass without `full` is main's, and `full` only adds `record`", async () => {
  for (const [name, over, mode, l] of SCENARIOS) {
    const env = await decisionEnv(over, mode);
    await decideBar(env, l());
    const dec = env.DB.raw.prepare("SELECT decision_key, bar_close, decided_at, stance, confidence, source, decision_json FROM engine_decisions").all();
    const plans = rows(env, "mode_shadow_plans");
    assert.deepEqual([sha(dec), sha(plans), plans.length], MAIN[name], name);
    assert.ok(records(env).length >= 1, `${name}: the full record is written`);
  }
  for (const [name, [live, council, lo, hash]] of Object.entries(PURE_MAIN)) {
    const l = loaded(lo);
    assert.equal(sha(pure(live, { l, council })), hash, name);
    const full = pure(live, { l, council, full: true });
    assert.ok(full.every((x) => x.record && typeof x.record === "object"), `${name}: every mode has its record`);
    assert.equal(sha(full.map(({ record, ...x }) => x)), hash, `${name}: full adds only the record`);
  }
});

test("MSR-2 a WAIT shadow mode writes one row with its failing checks; an all-WAIT bar writes one row per mode and no plan rows", async () => {
  const env = await decisionEnv();
  await decideBar(env);
  const recs = records(env);
  assert.deepEqual(recs.map((r) => [r.mode, r.stance, r.reason]), [["range", "BUY", null], ["scalp", "BUY", null], ["swing", "WAIT", "no_veto"]]);
  const swing = recs.filter((r) => r.mode === "swing");
  assert.equal(swing.length, 1, "one row for the waiting mode");
  const rec = JSON.parse(swing[0].record_json);
  assert.deepEqual(rec.L.c.filter((c) => c.startsWith("!")), ["!no_veto"], "the long side's failing check");
  assert.deepEqual(rec.S.c.filter((c) => c.startsWith("!")), ["!quorum"], "the short side's failing check");
  assert.deepEqual([rec.th.q, rec.th.r, rec.th.l, rec.th.n], [0.6, 2, 0.2, 0], "swing's thresholds as the code ran them");
  assert.equal(rows(env, "mode_shadow_plans").some((r) => r.mode === "swing"), false, "no plan row for the waiting mode, as before");
  assert.deepEqual([swing[0].decision_key, swing[0].bar_close, swing[0].rule_version], ["OANDA:XAUUSD:15:1794229200000", CLOSE, "tp1_kz:on+witness_rule@sw1b"]);
  // A bar on which no mode trades: three rows (one per mode), no mode_shadow_plans row.
  const wait = await decisionEnv();
  await decideBar(wait, loaded({ decision: "WAIT" }));
  assert.deepEqual(records(wait).map((r) => [r.mode, r.stance]), [["range", "WAIT"], ["scalp", "WAIT"], ["swing", "WAIT"]]);
  assert.deepEqual(rows(wait, "mode_shadow_plans"), []);
});

test("MSR-3 the replay helper re-derives every stored stance and reason from the stored row at the code's thresholds (stored and recomputed checks)", async () => {
  const councils = [null, answer("BUY"), answer("SELL"), answer("WAIT"), answer("BUY", 0.3), answer("SELL", 0.3)];
  const loads = [{}, { decision: "WAIT" }, { decision: "SELL" }, { regime: "normal-trending" }, { news: 0.9 }, { news: 0 }, { bars: false }];
  const envs = [{}, { STRATEGY_EXECUTION: "off" }, { STRATEGY_AGENTS_LIVE: "" }, { COUNCIL_KNOBS: { "decision.quorum_min.swing": 0.55, "decision.min_rrr.intraday": 1.2 } }, { SQUEEZE_GUARD: "off" }];
  let n = 0, waits = 0;
  for (const live of ["scalp", "intraday", "swing", "range"]) for (const council of councils) for (const lo of loads) for (const over of envs) {
    for (const x of pure(live, { l: loaded(lo), council, over, full: true })) {
      const tag = `${live}/${x.mode} ${council?.answer?.stance ?? "fallback"} ${JSON.stringify(lo)} ${JSON.stringify(over)}`;
      const th = x.record.rg === 0 ? null : { ...codeTh(x.mode, over.COUNCIL_KNOBS ?? null), f: 0.4 };
      if (th) assert.deepEqual([x.record.th.q, x.record.th.r, x.record.th.l, x.record.th.n], [th.q, th.r, th.l, th.n], `${tag}: the stored thresholds are the code's`);
      for (const recompute of [false, true]) {
        const rp = replayShadowStance(x.record, th, { recompute });
        assert.deepEqual([rp.stance, rp.reason], [x.stance, x.reason], `${tag} recompute=${recompute}`);
        assert.equal(rp.known, true, tag);
      }
      if (x.record.L) for (const k of ["L", "S"]) {
        assert.deepEqual(replayChecks(x.record, k, null, { recompute: true }).map((c) => (c.pass ? c.id : `!${c.id}`)), x.record[k].c, `${tag}: ${k} checks recomputed`);
      }
      n += 1; if (x.stance === "WAIT") waits += 1;
    }
  }
  assert.ok(n > 400 && waits > 100 && waits < n, `${n} rows, ${waits} WAIT`);
});

test("MSR-4 a loosened threshold replays: a quorum-held side opens at a lower quorum_min and meets the agents' stage; a raised min_rrr closes a trade", () => {
  const sell = pure("intraday", { council: answer("SELL"), full: true });
  const swing = sell.find((x) => x.mode === "swing");
  assert.equal(swing.stance, "WAIT");
  assert.ok(swing.reason.split(",").includes("quorum"));
  const loose = replayShadowStance(swing.record, { q: -1 });
  assert.notEqual(loose.reason, swing.reason, "the quorum no longer holds the side");
  assert.ok(!loose.reason.split(",").includes("quorum"));
  const buy = pure("intraday", { council: answer("BUY"), full: true }).find((x) => x.mode === "range");
  assert.equal(buy.stance, "BUY");
  assert.deepEqual(replayShadowStance(buy.record, { r: 99 }), { stance: "WAIT", reason: "reward", side: "L", known: true });
  assert.deepEqual(replayShadowStance(buy.record, { f: 0.9 }).reason, "confidence");
  // Scalp's reward is the nearest key level, not a minimum R: min_rrr leaves it as recorded.
  const scalp = pure("intraday", { council: answer("BUY"), full: true }).find((x) => x.mode === "scalp");
  assert.equal(replayShadowStance(scalp.record, { r: 99 }).stance, "BUY");
});

test("MSR-5 a skipped council (VAL1 C) still writes no mode_shadow_plans row; the full record keeps each mode's checks as WAIT (council_skipped)", async () => {
  const env = await decisionEnv({ COUNCIL_SKIP_BLOCKED: "on" }, "swing");
  const out = await decideBar(env);
  assert.equal(out.stance, "WAIT");
  assert.deepEqual(rows(env, "mode_shadow_plans"), []);
  const recs = records(env);
  assert.deepEqual(recs.map((r) => [r.mode, r.stance, r.reason]), [["intraday", "WAIT", "council_skipped"], ["range", "WAIT", "council_skipped"], ["scalp", "WAIT", "council_skipped"]]);
  for (const r of recs) {
    const rec = JSON.parse(r.record_json);
    assert.equal(rec.ask, "skipped");
    assert.ok(rec.L.c.length && rec.S.c.length, "the checks are recorded");
    assert.equal(replayShadowStance(rec).reason, "council_skipped");
  }
});

test("MSR-6 range outside a ranging 1H regime: a tiny row (no pass ran); the switch off writes nothing", async () => {
  const env = await decisionEnv();
  await decideBar(env, loaded({ regime: "normal-trending" }));
  const range = records(env).find((r) => r.mode === "range");
  assert.deepEqual([range.stance, range.reason, JSON.parse(range.record_json)], ["WAIT", "range_breakout", { v: 1, m: "range", rg: 0 }]);
  const off = await decisionEnv({ MODE_SHADOW_EVIDENCE: "off" });
  await decideBar(off);
  assert.deepEqual(rows(off, "mode_shadow_record"), [], "off: no table, no row (MS2's switch)");
});

test("MSR-7 price-free and small: no price key and no plan price in a record; every record well under 1 KB", async () => {
  let max = 0;
  for (const [name, over, mode, l] of SCENARIOS) {
    const env = await decisionEnv(over, mode);
    await decideBar(env, l());
    const plans = rows(env, "mode_shadow_plans").map((r) => JSON.parse(r.plans_json));
    const prices = new Set(plans.flatMap((p) => [p.trade?.entry, p.trade?.stop, p.trade?.tp]).filter((v) => typeof v === "number"));
    for (const r of records(env)) {
      const rec = JSON.parse(r.record_json);
      assert.deepEqual(priceKeysIn(rec), [], `${name}/${r.mode}`);
      const nums = JSON.stringify(rec).match(/-?\d+(\.\d+)?/g).map(Number);
      assert.ok(!nums.some((v) => v > 100 && prices.has(v)), `${name}/${r.mode}: no plan price`);
      max = Math.max(max, Buffer.byteLength(r.record_json) + r.decision_key.length + r.bar_close.length + r.created_at.length + (r.rule_version?.length ?? 0) + 16);
    }
  }
  assert.ok(max < 600, `the largest row is ${max} bytes`);
});

test("MSR-8 the schema is idempotent and the migration records it; the retention drops rows older than 90 days, bounded; the cron's retention line runs it", async () => {
  const db = d1();
  await ensureModeShadowRecordSchema(db);
  await ensureModeShadowRecordSchema(db);
  const fresh = d1();
  fresh.raw.exec(readFileSync(new URL("../migrations/0031_mode_shadow_record.sql", import.meta.url), "utf8"));
  const cols = (x) => x.raw.prepare("PRAGMA table_info(mode_shadow_record)").all().map((c) => [c.name, c.type, c.notnull, c.pk]);
  assert.deepEqual(cols(fresh), cols(db));
  assert.equal(MODE_SHADOW_RECORD_KEEP_DAYS, 90);
  const at = (ms) => new Date(ms).toISOString();
  const put = (key, closeMs) => db.raw.prepare("INSERT INTO mode_shadow_record (decision_key, bar_close, mode, stance, reason, record_json, rule_version, created_at) VALUES (?, ?, 'swing', 'WAIT', 'quorum', '{}', 'tp1_kz:on+witness_rule@sw1b', ?)").run(key, at(closeMs), at(closeMs));
  put("old1", NOW - 95 * 86_400_000); put("old2", NOW - 91 * 86_400_000); put("new", NOW - 89 * 86_400_000);
  assert.deepEqual(await pruneModeShadowRecords({ DB: db }, { now: NOW, max: 1 }), { status: "ok", pruned: 1 });
  assert.deepEqual(await pruneModeShadowRecords({ DB: db }, { now: NOW }), { status: "ok", pruned: 1 });
  assert.deepEqual(db.raw.prepare("SELECT decision_key FROM mode_shadow_record").all().map((r) => r.decision_key), ["new"]);
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /await pruneModeShadowPlans\(env\); await pruneModeShadowRecords\(env\);/);
});

test("MSR-9 record only: the mode selector and the plan learner do not read the new rows", () => {
  for (const f of ["mode-selector.mjs", "plan-learning.mjs", "range-shadow.mjs", "lens-steps.mjs"]) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /mode_shadow_record|mode-shadow-record/, f);
  }
});
