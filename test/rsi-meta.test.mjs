// RSI-1 P2 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §5, §6, §8 P2): the L2 meta-evaluator (src/rsi-meta.mjs) and the
// drawdown breaker (src/rsi-breaker.mjs), both in record: computed and stored, never applied.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RSI_META_BOUNDS, RSI_META_KEY, holdoutOf, metaLoopOf, overlapOrderOf, readRsiMeta, rsiMetaMode, rsiMetaOf, runRsiMetaStep
} from "../src/rsi-meta.mjs";
import {
  RSI_BREAKER_KEY, RSI_BREAKER_RULES, breakerOf, nextBreakerState, readRsiBreaker, rsiBreakerMode, runRsiBreakerStep
} from "../src/rsi-breaker.mjs";
import { recordImprovement } from "../src/improvement-ledger.mjs";
import { readRsiReport, rsiReportOf } from "../src/rsi-report.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 3, 0); // Monday
const iso = (t) => new Date(t).toISOString();
const row = (i, { delta = null, rolled = 0, n = 30, loop = "witness_tuning", sub = "decision_weights", before = `b${i}`, after = `a${i}`, closed = true, applied = NOW - (20 - i) * DAY } = {}) => ({
  loop, level: "L1", subsystem: sub, before_hash: before, after_hash: after, applied_at: iso(applied), window_end: iso(applied + 7 * DAY),
  realised_json: rolled ? JSON.stringify({ rollback: true }) : closed ? JSON.stringify({ kind: "observational", delta, window: { n, mean_r: 0 } }) : null,
  rolled_back: rolled, closed_at: closed || rolled ? iso(applied + 7 * DAY) : null
});

test("RSM-1 switches: RSI_META_MODE and RSI_BREAKER_MODE off by default, record in wrangler; the FS1 rows read the same", () => {
  for (const [key, reader] of [["RSI_META_MODE", rsiMetaMode], ["RSI_BREAKER_MODE", rsiBreakerMode]]) {
    assert.equal(reader({}), "off");
    assert.equal(reader({ [key]: " Record " }), "record");
    for (const v of ["on", "freeze", ""]) assert.equal(reader({ [key]: v }), "off", `${key} ${v}`);
    const sw = FEATURE_SWITCHES.find((x) => x.key === key);
    assert.deepEqual([sw.values, sw.default_value, sw.config_value, sw.group], [["record", "off"], "off", "record", "knowledge"]);
    assert.match(read("wrangler.jsonc"), new RegExp(`"${key}": "record"`));
  }
});

test("RSM-2 a loop whose changes hurt over freeze_min closed rows is proposed frozen and its step shrunk; never applied", () => {
  const rows = [row(1, { delta: -0.2 }), row(2, { delta: -0.1 }), row(3, { delta: 0.05 }), row(4, { delta: -0.3 })];
  const m = metaLoopOf(rows, { now: NOW });
  assert.equal(m.closed, 4);
  assert.equal(m.realised_value, -0.1375);
  assert.equal(m.hit_rate, 0.25);
  assert.equal(m.regret, -0.6);
  assert.equal(m.frozen, true);
  assert.deepEqual(m.actions.map((a) => a.action), ["freeze", "shrink_step"]);
  assert.equal(m.step_factor, RSI_META_BOUNDS.shrink);
  // The step never goes below the meta-bound, however often it shrinks.
  let prev = null;
  for (let i = 0; i < 6; i += 1) prev = metaLoopOf(rows, { now: NOW, prev });
  assert.equal(prev.step_factor, RSI_META_BOUNDS.step_min);
});

test("RSM-3 consistent help grows the step slowly (bounded); a frozen loop unfreezes once its last changes all helped", () => {
  const good = [row(1, { delta: 0.1 }), row(2, { delta: 0.2 }), row(3, { delta: 0.15 })];
  const g = metaLoopOf(good, { now: NOW });
  assert.deepEqual(g.actions.map((a) => a.action), ["grow_step"]);
  assert.equal(g.step_factor, RSI_META_BOUNDS.grow);
  let prev = null;
  for (let i = 0; i < 10; i += 1) prev = metaLoopOf(good, { now: NOW, prev });
  assert.equal(prev.step_factor, RSI_META_BOUNDS.step_max);
  const u = metaLoopOf(good, { now: NOW, prev: { frozen: true, step_factor: 0.5 } });
  assert.equal(u.frozen, false);
  assert.equal(u.actions[0].action, "unfreeze");
  // Fewer than min_closed closed rows: no action at all.
  assert.deepEqual(metaLoopOf(good.slice(0, 2), { now: NOW }).actions, []);
});

test("RSM-4 oscillation (many applies in 7 days, or back-and-forth) shrinks the step; thin windows lengthen it", () => {
  const recent = [1, 2, 3, 4].map((i) => row(i, { delta: 0.1, applied: NOW - i * 3_600_000, closed: true }));
  const o = metaLoopOf(recent, { now: NOW });
  assert.equal(o.applies_7d, 4);
  assert.equal(o.oscillating, true);
  assert.equal(o.actions.find((a) => a.action === "shrink_step").reason, "oscillation");
  const back = [row(1, { delta: 0.1, before: "x", after: "y" }), row(2, { delta: 0.1, before: "y", after: "x" }), row(3, { delta: 0.1, before: "x", after: "y" })];
  assert.equal(metaLoopOf(back, { now: NOW }).oscillating, true);
  const thin = [row(1, { delta: 0.1, n: 5 }), row(2, { delta: 0.1, n: 5 }), row(3, { delta: 0.1, n: 40 })];
  const th = metaLoopOf(thin, { now: NOW });
  assert.ok(th.actions.some((a) => a.action === "lengthen_window" && a.to === RSI_META_BOUNDS.lengthen));
});

test("RSM-5 order: loops of one subsystem with overlapping open windows are ranked by realised value; the holdout scores per mode", () => {
  const open = [row(1, { loop: "a", closed: false, applied: NOW - DAY }), row(2, { loop: "b", closed: false, applied: NOW - DAY }), row(3, { loop: "c", sub: "council", closed: false, applied: NOW - DAY })];
  assert.deepEqual(overlapOrderOf(open, { a: { realised_value: -0.1 }, b: { realised_value: 0.2 } }), { decision_weights: { overlapping: 2, order: ["b", "a"], spacing_days: 7 } });
  const trades = [
    { mode: "scalp", r: 1, closed_at: iso(NOW - 5 * DAY) }, { mode: "scalp", r: -1, closed_at: iso(NOW - 4 * DAY) }, { mode: "scalp", r: -1, closed_at: iso(NOW - 3 * DAY) },
    { mode: "swing", r: 2, closed_at: iso(NOW - 2 * DAY) }, { mode: "swing", r: NaN, closed_at: iso(NOW - DAY) }
  ];
  const h = holdoutOf(trades);
  assert.deepEqual(h.by_mode.scalp, { n: 3, mean_r: -0.3333, total_r: -1, max_drawdown_r: -2, below_trade_floor: true });
  assert.equal(h.by_mode.swing.n, 1);
  assert.equal(h.all.n, 4);
  const meta = rsiMetaOf({ rows: [...open, row(4, { delta: -0.1 })], trades, now: NOW });
  assert.deepEqual(Object.keys(meta.loops), ["a", "b", "c", "witness_tuning"]);
  assert.match(JSON.stringify(meta), /observational/);
  assert.doesNotMatch(JSON.stringify(meta), /"(actor|owner|user|email|price|entry|stop|tp1|tp2)"/);
});

test("RSM-6 the meta step: record only, at most every 6 hours, reads D1 and writes one KV key; off reads nothing", async () => {
  const db = d1(), cache = kv();
  assert.deepEqual(await runRsiMetaStep({ DB: db, SIGNAL_CACHE: cache }, { now: NOW }), { status: "off" });
  assert.equal(cache.m.size, 0);
  const env = { RSI_MODE: "record", RSI_META_MODE: "record", DB: db, SIGNAL_CACHE: cache };
  for (const [i, d] of [[1, -0.2], [2, -0.1], [3, -0.3], [4, -0.2]]) {
    await recordImprovement(env, { loop: "room_tuning:scalp", subsystem: "decision_weights", summary: "x", after: { i }, now: NOW - (30 - i) * DAY, key: `k${i}` });
    db.raw.prepare("UPDATE improvement_ledger SET realised_json = ?, closed_at = ? WHERE change_key = ?").run(JSON.stringify({ delta: d, window: { n: 30 } }), iso(NOW - (20 - i) * DAY), `k${i}`);
  }
  const w = await runRsiMetaStep(env, { now: NOW });
  assert.deepEqual([w.status, w.loops, w.frozen], ["written", 1, 1]);
  const meta = await readRsiMeta(env);
  assert.deepEqual(meta.frozen_loops, ["room_tuning:scalp"]);
  assert.equal(meta.holdout.all.n, 0, "no signal_ledger table: an empty holdout, no failure");
  assert.deepEqual(await runRsiMetaStep(env, { now: NOW + 3_600_000 }), { status: "fresh" });
  assert.equal((await runRsiMetaStep(env, { now: NOW + 7 * 3_600_000 })).status, "written");
  assert.ok(cache.m.has(RSI_META_KEY));
  // The ledger rows are untouched (the meta step never writes D1).
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM improvement_ledger WHERE closed_at IS NOT NULL").get().n, 4);
});

test("RSB-1 the breaker trips on -6 R over the full last 20 trades or a 10 % account drawdown; partial windows do not", () => {
  const r = (xs) => breakerOf({ rs: xs });
  assert.equal(r(Array(19).fill(-1)).tripped, false, "19 trades: no rolling sum yet");
  assert.deepEqual(r(Array(20).fill(-0.3)).reasons, ["rolling_net_r"]);
  assert.equal(r([...Array(20).fill(-0.29)]).tripped, false);
  assert.deepEqual(breakerOf({ accounts: [{ peak: 1000, balance: 900 }] }).reasons, ["account_drawdown"]);
  assert.equal(breakerOf({ accounts: [{ peak: 1000, balance: 901 }, { peak: 0, balance: 1 }] }).tripped, false);
  const both = breakerOf({ rs: Array(25).fill(-1), accounts: [{ peak: 100, balance: 50 }] });
  assert.deepEqual([both.reasons, both.rolling.n, both.rolling.net_r, both.drawdown.max_pct], [["rolling_net_r", "account_drawdown"], 20, -20, 50]);
  assert.deepEqual(RSI_BREAKER_RULES, { trades: 20, net_r_floor: -6, dd_pct: 10, events_kept: 20, live_hours: 24 });
});

test("RSB-2 record latches like P3's on would (only the owner unfreezes); a cleared condition is an event, not an unfreeze", () => {
  const trip = breakerOf({ rs: Array(20).fill(-1) }), ok = breakerOf({ rs: Array(20).fill(0.1) });
  let st = nextBreakerState(null, ok, { now: NOW });
  assert.deepEqual([st.state, st.events.length], ["clear", 0]);
  st = nextBreakerState(st, trip, { now: NOW + 1 });
  assert.deepEqual([st.state, st.events.map((e) => e.kind)], ["would_freeze", ["trip"]]);
  const since = st.since;
  st = nextBreakerState(st, ok, { now: NOW + 2 });
  assert.deepEqual([st.state, st.since, st.events.map((e) => e.kind)], ["would_freeze", since, ["trip", "condition_cleared"]]);
  st = nextBreakerState(st, trip, { now: NOW + 3 });
  assert.equal(st.events.at(-1).kind, "tripped_again");
  assert.match(st.note, /nothing is frozen/);
  assert.doesNotMatch(JSON.stringify(st), /account_ref|balance"|login|server/);
});

test("RSB-3 the breaker step: record only; reads the ledger's Omega R and the accounts' peak; writes KV only on change; never touches trading", async () => {
  const db = d1(), cache = kv();
  assert.deepEqual(await runRsiBreakerStep({ DB: db, SIGNAL_CACHE: cache }, { now: NOW }), { status: "off" });
  db.raw.exec("CREATE TABLE signal_ledger (id TEXT, omega_status TEXT, r_omega REAL, omega_size REAL, omega_closed_at TEXT)");
  db.raw.exec("CREATE TABLE omega_accounts (account_ref TEXT, legacy INTEGER, balance_peak REAL, last_balance REAL, last_seen_ms INTEGER)");
  for (let i = 0; i < 20; i += 1) db.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'closed', -0.5, ?, ?)").run(`t${i}`, i === 0 ? null : 1, iso(NOW - i * 3_600_000));
  db.raw.prepare("INSERT INTO omega_accounts VALUES ('acc', 0, 1000, 980, ?)").run(NOW - 3_600_000);
  const env = { RSI_BREAKER_MODE: "record", DB: db, SIGNAL_CACHE: cache };
  const a = await runRsiBreakerStep(env, { now: NOW });
  assert.deepEqual([a.status, a.state, a.reasons], ["would_freeze", "would_freeze", ["rolling_net_r"]]);
  const st = await readRsiBreaker(env);
  assert.equal(st.condition.rolling.net_r, -10);
  assert.equal(st.condition.drawdown.max_pct, 2);
  assert.doesNotMatch(JSON.stringify(st), /acc"|1000|980/, "no account identity or money amount");
  assert.equal((await runRsiBreakerStep(env, { now: NOW + 300_000 })).status, "unchanged");
  assert.ok(cache.m.has(RSI_BREAKER_KEY));
  // Source check: the breaker module reads two tables and writes only its KV key.
  const src = read("src/rsi-breaker.mjs");
  assert.doesNotMatch(src, /INSERT|UPDATE|DELETE|omega_settings|kill|EA_SIGNALS/);
});

test("RSM-7 the weekly report carries the holdout score, frozen loops, meta actions and the breaker's events of the week; the reader adds meta and breaker", async () => {
  const meta = rsiMetaOf({ rows: [row(1, { delta: -0.2 }), row(2, { delta: -0.1 }), row(3, { delta: -0.3 }), row(4, { delta: -0.2 })], trades: [{ mode: "scalp", r: 0.5, closed_at: iso(NOW - DAY) }], now: NOW });
  const breaker = nextBreakerState(null, breakerOf({ rs: Array(20).fill(-1) }), { now: NOW - DAY });
  const rep = rsiReportOf({ weekStart: iso(NOW - 7 * DAY), weekEnd: iso(NOW), applied: [], closed: [], generatedAt: iso(NOW), meta, breaker });
  assert.equal(rep.holdout.status, "record");
  assert.equal(rep.holdout.score.all.n, 1);
  assert.deepEqual(rep.frozen_loops, ["witness_tuning"]);
  assert.deepEqual(Object.keys(rep.meta_actions), ["witness_tuning"]);
  assert.deepEqual([rep.drawdown_breaker.state, rep.drawdown_breaker.events.length], ["would_freeze", 1]);
  const none = rsiReportOf({ weekStart: iso(NOW - 7 * DAY), weekEnd: iso(NOW), generatedAt: iso(NOW) });
  assert.deepEqual([none.holdout.status, none.frozen_loops, none.drawdown_breaker], ["pending_p2", [], null]);
  const cache = kv();
  cache.m.set(RSI_META_KEY, JSON.stringify(meta));
  cache.m.set(RSI_BREAKER_KEY, JSON.stringify(breaker));
  const out = await readRsiReport({ RSI_MODE: "record", RSI_META_MODE: "record", RSI_BREAKER_MODE: "record", SIGNAL_CACHE: cache });
  assert.deepEqual([out.mode, out.meta_mode, out.breaker_mode, out.report, out.meta.version, out.breaker.state], ["record", "record", "record", null, meta.version, "would_freeze"]);
});

test("RSM-8 wiring: meta and breaker run in the ledger step before the Monday report; no loop or decision path imports them", () => {
  const src = read("src/index.ts");
  const i = src.indexOf("await runRsiMetaStep(env)"), j = src.indexOf("await runRsiBreakerStep(env)"), k = src.indexOf("await runRsiReportStep(env)");
  assert.ok(i > 0 && j > i && k > j, "meta, then breaker, then the report");
  for (const f of ["src/decision-engine.mjs", "src/omega-broker.mjs", "src/witness-tuning.mjs", "src/room-tuning.mjs", "src/council-knob-tuning.mjs", "src/rsi-adapters.mjs"]) {
    assert.doesNotMatch(read(f), /rsi-meta\.mjs|rsi-breaker\.mjs|rsi:meta|rsi:breaker/, f);
  }
});

test("RSB-4 v2: only live accounts count (not legacy, seen within 24 h); a v1 state is not carried over", async () => {
  const db = d1(), cache = kv();
  db.raw.exec("CREATE TABLE signal_ledger (id TEXT, omega_status TEXT, r_omega REAL, omega_size REAL, omega_closed_at TEXT)");
  db.raw.exec("CREATE TABLE omega_accounts (account_ref TEXT, legacy INTEGER, balance_peak REAL, last_balance REAL, last_seen_ms INTEGER)");
  const add = (ref, legacy, peak, bal, seen) => db.raw.prepare("INSERT INTO omega_accounts VALUES (?, ?, ?, ?, ?)").run(ref, legacy, peak, bal, seen);
  add("stale", 0, 1000, 22, NOW - 4 * 86_400_000);   // 97.8 % down, last seen 4 days ago
  add("legacy", 1, 1000, 100, NOW - 60_000);         // 90 % down, legacy
  add("never", 0, 1000, 100, null);                  // never seen
  add("live", 0, 1000, 950, NOW - 60_000);           // 5 % down, live
  // a v1 state latched by the stale account
  cache.m.set(RSI_BREAKER_KEY, JSON.stringify({ version: "cryptophys.rsi-breaker.v1", state: "would_freeze", since: iso(NOW - 3_600_000), events: [{ kind: "trip" }] }));
  const env = { RSI_BREAKER_MODE: "record", DB: db, SIGNAL_CACHE: cache };
  const a = await runRsiBreakerStep(env, { now: NOW });
  assert.deepEqual([a.state, a.reasons], ["clear", []]);
  const st = await readRsiBreaker(env);
  assert.deepEqual([st.version, st.state, st.since, st.events.length], ["cryptophys.rsi-breaker.v2", "clear", null, 0]);
  assert.deepEqual([st.condition.drawdown.measure, st.condition.drawdown.accounts, st.condition.drawdown.max_pct], ["peak since baseline", 1, 5]);
  // a live account 10 % down trips it
  add("live2", 0, 1000, 900, NOW - 60_000);
  const b = await runRsiBreakerStep(env, { now: NOW + 300_000 });
  assert.deepEqual([b.state, b.reasons], ["would_freeze", ["account_drawdown"]]);
});
