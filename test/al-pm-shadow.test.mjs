// RFC #943 stage A, PR-ALI1: the Omega PM shadow (src/al-pm-shadow.mjs). Record only: R-only rows in al_pm_shadow,
// never a command to Omega. Prices below are synthetic broker-scale fixtures (no market data).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  alTp2R, AL_PM_SHADOW_TP2_CAP_R, aggregate5m, simulateFamily, actualROf, actualMaeR, signTestP, shadowSummary, runAlPmShadow, readAlPmShadowSummary,
  resetAlPmShadowSchemaForTests, AL_PM_FAMILIES, AL_PM_GATE_FAMILIES, AL_PM_SHADOW_HORIZON_BARS,
} from "../src/al-pm-shadow.mjs";
import { ALGO_LABS_RULES } from "../src/algo-labs-engine.mjs";

const M1 = 60_000, M5 = 300_000;
const T0 = Date.parse("2026-12-09T10:00:00Z");
const BULL = { available: true, signal_dir: 1, overlay_alignment: 4, climax_exit: null };
/** 5m bars from T0: each [high, low, close]. */
const bars5 = (rows) => rows.map(([h, l, c], i) => ({ close_ms: T0 + (i + 1) * M5, open: c, high: h, low: l, close: c }));
const flat = (n, px = 100.5) => Array.from({ length: n }, () => [px + 0.3, px - 0.3, px]);
const POS = { side: "BUY", entry: 100, r: 2, tp: 104, atr: 1, actual: { closed: false } };

test("ALI1-1 TP2 is Algo Labs' own fallback rule (buildExecutionPlan): min(max_tp2_r, max(2.5, tp1R + 1.5))", () => {
  assert.equal(AL_PM_SHADOW_TP2_CAP_R, 6, "the stage A shadow keeps its registered TP2 cap");
  assert.equal(ALGO_LABS_RULES.max_tp2_r, 2, "AL-TP-MFE: Algo Labs' own signal caps TP2 at 2.0R");
  assert.deepEqual([alTp2R(0.5), alTp2R(1), alTp2R(2), alTp2R(3), alTp2R(5)], [2.5, 2.5, 3.5, 4.5, 6]);
  const src = readFileSync(new URL("../src/algo-labs-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /const fallbackTp2R = Math\.min\(rules\.max_tp2_r, Math\.max\(2\.5, tp1R \+ 1\.5\)\);/, "the engine's rule is unchanged");
  assert.equal(AL_PM_SHADOW_HORIZON_BARS, 36);
});

test("ALI1-2 broker M1 aggregated to closed 5m bars from the open on", () => {
  const m1 = Array.from({ length: 12 }, (_, i) => ({ t: T0 + i * M1, o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i }));
  const b = aggregate5m(m1, { now: T0 + 12 * M1 });
  assert.deepEqual(b.map((x) => x.close_ms), [T0 + M5, T0 + 2 * M5], "the third bucket is not closed yet");
  assert.deepEqual([b[0].open, b[0].high, b[0].low, b[0].close], [100, 105, 99, 104.5]);
  assert.equal(aggregate5m(m1, { fromMs: T0 + 3 * M1, now: T0 + 12 * M1 })[0].low, 102, "from the open's minute on");
});

test("ALI1-3 each family's counterfactual (R only): veto, BE at +1R, time stop, TP1 hybrid to TP2, no momentum, no TP", () => {
  // veto at bar 3's close: out at that close (+0.25R)
  const vetoCtx = { [T0 + 3 * M5]: { veto_side: "BUY" } };
  const v = simulateFamily("veto", POS, bars5(flat(10)), vetoCtx);
  assert.deepEqual([v.status, v.exit_r, v.exit_bar_ms, v.decisions[0].action], ["exit", 0.25, T0 + 3 * M5, "close_veto"]);
  assert.equal(simulateFamily("be_1r", POS, bars5(flat(10)), vetoCtx).status, "pending", "another family ignores the veto");
  // BE: +1.25R on bar 1, back to entry on bar 2 -> 0R
  const be = simulateFamily("be_1r", POS, bars5([[102.5, 100.2, 102], [101, 99.5, 100.1], ...flat(3)]));
  assert.deepEqual([be.status, be.exit_r, be.decisions.map((d) => d.action)], ["exit", 0, ["stop_to_be", "stop_hit"]]);
  assert.equal(be.decisions[0].would_stop_r, 0);
  // time stop at bar 36
  const t = simulateFamily("time_36", POS, bars5(flat(40)));
  assert.deepEqual([t.status, t.bars_held, t.exit_r], ["exit", 36, 0.25]);
  // TP1 touched with momentum: SL+ lock at max(1R, 75% of TP1) = +1.5R, then TP2 (3.5R) after Omega's actual close at TP
  const rows = [[101, 99.8, 100.8], [104.2, 100.5, 103.9], [105, 103.5, 104.8], [107.3, 104.5, 107]];
  const ctx = { [T0 + 2 * M5]: { trend: BULL } };
  const pos = { ...POS, actual: { closed: true, close_ms: T0 + M5 + 2 * M1 } }; // Omega closed at its TP inside bar 2
  const h = simulateFamily("tp1_hybrid", pos, bars5(rows), ctx);
  assert.deepEqual([h.status, h.exit_r, h.bars_held], ["exit", 3.5, 4]);
  assert.deepEqual(h.decisions.map((d) => [d.action, d.would_stop_r]), [["lock_sl_plus", 1.5], ["tp2_hit", 1.5]]);
  // same touch without momentum: Algo Labs closes 100% at TP1 too -> the actual outcome
  const same = simulateFamily("tp1_hybrid", pos, bars5(rows), {});
  assert.deepEqual([same.status, same.decisions[0].action], ["actual", "close_tp1_same"]);
  // no TP: the TP families skip, the others run
  for (const f of ["tp1_hybrid", "trail", "tp_extend"]) assert.deepEqual([simulateFamily(f, { ...POS, tp: null }, bars5(flat(3))).status, simulateFamily(f, { ...POS, tp: null }, bars5(flat(3))).reason], ["skipped", "no_tp"]);
  assert.equal(simulateFamily("veto", { ...POS, tp: null }, bars5(flat(3)), vetoCtx).status, "exit");
  // Omega exited before the family acted: the actual outcome
  const early = simulateFamily("veto", { ...POS, actual: { closed: true, close_ms: T0 + M5 + M1 } }, bars5(flat(10)), vetoCtx);
  assert.equal(early.status, "actual");
  // every number a family returns is R, never a price
  for (const f of AL_PM_FAMILIES) {
    const s = simulateFamily(f, pos, bars5(rows), ctx);
    for (const d of s.decisions) assert.ok(Math.abs(d.would_stop_r) < 20, `${f} ${d.action}`);
    if (s.exit_r != null) assert.ok(Math.abs(s.exit_r) < 20);
  }
});

test("ALI1-4 actual R from the deals (as cd-gate's revert), MAE in R, the one-sided sign test and the summary", () => {
  assert.equal(actualROf([{ entry_price: 100, exit_price: 103, volume: 0.01 }], { side: "BUY", r: 2 }), 1.5);
  assert.equal(actualROf([{ entry_price: 100, exit_price: 99, volume: 0.02 }, { entry_price: 100, exit_price: 104, volume: 0.02 }], { side: "SELL", r: 2 }), -0.75);
  assert.equal(actualROf([], { side: "BUY", r: 2 }), null);
  assert.equal(actualMaeR({ ...POS, actual: { closed: true, close_ms: T0 + 2 * M5 } }, bars5([[101, 99, 100], [101, 98.5, 100], [101, 97, 100]])), 0.75);
  assert.equal(signTestP(5, 5), 0.031);
  assert.equal(signTestP(0, 0), null);
  const out = [
    ...Array.from({ length: 6 }, () => ({ family: "veto", actual_r: -1, cf_r: 0.2, delta_r: 1.2, added_dd_r: -0.4, owner_modified: 0, reason: "acted" })),
    { family: "veto", actual_r: 1, cf_r: 1, delta_r: 0, added_dd_r: 0, owner_modified: 0, reason: "actual" },
    { family: "veto", actual_r: -1, cf_r: 0, delta_r: 1, added_dd_r: 0, owner_modified: 1, reason: "acted" },
  ];
  const s = shadowSummary(out, [{ family: "*", reason: "no_r" }, { family: "tp1_hybrid", reason: "no_tp" }]);
  assert.deepEqual(s.families.veto, { gate: true, n: 7, n_acted: 6, owner_modified: 1, mean_actual_r: -0.714, mean_cf_r: 0.314, mean_delta_r: 1.029, better: 6, worse: 0, sign_p: 0.016, worst_added_dd_r: 0 });
  assert.deepEqual(s.skipped, { no_r: 1, no_tp: 1 });
  assert.equal(s.families.combined.gate, false);
  assert.deepEqual(Object.keys(s.families), [...AL_PM_GATE_FAMILIES, "combined"]);
});

// ---------------------------------------------------------------- the runner on node:sqlite

function harness() {
  resetAlPmShadowSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  raw.exec(`CREATE TABLE omega_bridge (id INTEGER PRIMARY KEY, state TEXT);
    CREATE TABLE omega_intents (id TEXT PRIMARY KEY, kind TEXT, payload TEXT, status TEXT, created_ms INTEGER, updated_ms INTEGER);
    CREATE TABLE ea_deals (id INTEGER PRIMARY KEY AUTOINCREMENT, position_ticket INTEGER, side TEXT, volume REAL, entry_price REAL, exit_price REAL, closed_ms INTEGER);
    CREATE TABLE omega_events (ms INTEGER, actor TEXT, action TEXT, detail TEXT);`);
  const sqls = [];
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { sqls.push(sql); const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { sqls.push(sql); return raw.prepare(sql).get(...params) ?? null; },
    async all() { sqls.push(sql); return { results: raw.prepare(sql).all(...params) }; },
  });
  const DB = { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); } };
  return { raw, DB, sqls };
}
const EXEC = (positions) => JSON.stringify({ server: "Demo-Server", symbol: { name: "XAUUSD" }, connected: true, positions });
const POSITION = { ticket: 7001, side: "BUY", volume: 0.01, open_price: 100, sl: 98, tp: 104, intent_id: "open:dec1:1", opened_ms: T0 };

test("ALI1-5 record: per-bar context, decisions while open, outcomes at the close; R-only rows; writes only al_pm_shadow tables", async () => {
  const { raw, DB, sqls } = harness();
  raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(EXEC([POSITION]));
  raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES (?, 'open', ?, 'done')").run("open:dec1:1", JSON.stringify({ entry: 100, sl: 98, tp: 104, r_dist: 2 }));
  // the broker's M1: flat, then a run through TP1 (bar 2) to +3.5R (bar 4)
  const path = [...Array(5).fill([100.6, 100.2, 100.4]), ...Array(4).fill([101, 100.4, 100.8]), [104.2, 100.8, 103.9], ...Array(5).fill([105, 103.6, 104.8]), ...Array(5).fill([107.3, 104.6, 107])];
  const m1 = path.map(([h, l, c], i) => ({ t: T0 + i * M1, o: c, h, l, c }));
  const pre = Array.from({ length: 75 }, (_, i) => ({ t: T0 - (75 - i) * M1, o: 100, h: 100.5, l: 99.5, c: 100 }));
  const read = async () => ({ server: "Demo-Server", symbol: "XAUUSD", bars: [...pre, ...m1] });
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const ctx = { veto_side: null, trend5m: { ...BULL, schema: "x" } };
  // bar closes 1 and 2 with the position open
  const r1 = await runAlPmShadow(env, { now: T0 + M5 + 8000, context: ctx, read });
  assert.equal(r1.status, "recorded", JSON.stringify(r1));
  await runAlPmShadow(env, { now: T0 + 2 * M5 + 8000, context: ctx, read });
  // Omega closes at its TP inside bar 3: the position leaves the state, its deal arrives
  raw.prepare("UPDATE omega_bridge SET state = ? WHERE id = 1").run(EXEC([]));
  raw.prepare("INSERT INTO ea_deals (position_ticket, side, volume, entry_price, exit_price, closed_ms) VALUES (7001, 'BUY', 0.01, 100, 104, ?)").run(T0 + 2 * M5 + 30_000);
  for (const k of [3, 4, 5]) await runAlPmShadow(env, { now: T0 + k * M5 + 8000, context: ctx, read });
  const rows = raw.prepare("SELECT * FROM al_pm_shadow ORDER BY kind, family").all();
  const outcomes = rows.filter((r) => r.kind === "outcome");
  assert.deepEqual(outcomes.map((o) => o.family).sort(), [...AL_PM_FAMILIES].sort());
  const of = (f) => outcomes.find((o) => o.family === f);
  assert.deepEqual([of("veto").actual_r, of("veto").cf_r, of("veto").reason], [2, 2, "actual"], "no veto: the actual +2R");
  assert.equal(of("tp1_hybrid").cf_r, 3.5, "the runner to TP2");
  assert.equal(of("tp1_hybrid").delta_r, 1.5);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM al_pm_shadow_ctx").get().n, 0, "context rows dropped once resolved");
  assert.ok(rows.some((r) => r.kind === "decision" && r.family === "tp1_hybrid" && r.action === "lock_sl_plus"));
  // R only: no price column, every number small
  const cols = Object.keys(rows[0]);
  for (const c of cols) assert.doesNotMatch(c, /price|entry|exit_px|sl$|tp$|open|close_px|server|account|login/i, c);
  for (const r of rows) for (const k of ["would_stop_r", "actual_r", "cf_r", "delta_r", "actual_mae_r", "cf_mae_r", "added_dd_r"]) if (r[k] != null) assert.ok(Math.abs(r[k]) < 20, `${k} ${r[k]}`);
  // writes: only al_pm_shadow and al_pm_shadow_ctx; omega_intents only read
  const writes = sqls.filter((s) => !/^\s*SELECT/i.test(s));
  for (const s of writes) assert.match(s, /\b(al_pm_shadow|al_pm_shadow_ctx|al_pm_shadow_at|al_pm_bar_ctx)\b/, s);
  assert.ok(sqls.filter((s) => /omega_intents/.test(s)).every((s) => /^\s*SELECT/i.test(s)), "omega_intents is never written");
  // the summary
  const sum = await readAlPmShadowSummary(env, { now: T0 + 6 * M5 });
  assert.equal(sum.families.tp1_hybrid.n, 1);
  assert.equal(sum.families.tp1_hybrid.mean_delta_r, 1.5);
  assert.equal(sum.tracking, 0);
});

test("ALI1-6 skips: no r_dist (manual) -> no_r once; stale or another broker's bars -> no_broker_bars, nothing computed", async () => {
  const { raw, DB } = harness();
  raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(EXEC([{ ...POSITION, ticket: 7002, intent_id: "open:missing:1" }, { ...POSITION, ticket: 7003 }]));
  raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES (?, 'open', ?, 'done')").run("open:dec1:1", JSON.stringify({ entry: 100, sl: 98, tp: 104, r_dist: 2 }));
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const stale = async () => ({ server: "Demo-Server", symbol: "XAUUSD", bars: [{ t: T0 - 60 * M1, o: 1, h: 1, l: 1, c: 1 }] });
  const r = await runAlPmShadow(env, { now: T0 + M5 + 8000, context: {}, read: stale });
  assert.deepEqual([r.status, r.reason], ["skipped", "no_broker_bars"]);
  const other = async () => ({ server: "Other-Server", symbol: "XAUUSD", bars: [{ t: T0 + 4 * M1, o: 1, h: 1, l: 1, c: 1 }] });
  assert.equal((await runAlPmShadow(env, { now: T0 + M5 + 8000, context: {}, read: other })).reason, "no_broker_bars");
  assert.deepEqual(raw.prepare("SELECT ticket, reason FROM al_pm_shadow WHERE kind = 'skip'").all().map((x) => ({ ...x })), [{ ticket: 7002, reason: "no_r" }]);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM al_pm_shadow WHERE kind = 'decision'").get().n, 0);
});

test("ALI1-7 off reads and computes nothing; on records like record; the module never commands Omega", async () => {
  const touched = [];
  const DB = new Proxy({}, { get: (_t, k) => { touched.push(k); throw new Error("no DB access when off"); } });
  for (const v of [undefined, "", "pm_shadow=off", "signal_stamp=record", "pm_shadow=nonsense"]) {
    assert.deepEqual(await runAlPmShadow({ DB, AL_INTEGRATION: v }, { read: () => { throw new Error("no read"); } }), { status: "off" }, String(v));
    assert.equal((await readAlPmShadowSummary({ DB, AL_INTEGRATION: v })).mode, "off");
  }
  assert.deepEqual(touched, []);
  const { DB: db } = harness();
  assert.equal((await runAlPmShadow({ DB: db, AL_INTEGRATION: "pm_shadow=on" }, { read: async () => ({ bars: [] }) })).status, "idle", "on runs the record path (no position: idle)");
  const src = readFileSync(new URL("../src/al-pm-shadow.mjs", import.meta.url), "utf8");
  for (const word of ["planIntents", "withAttempt", "writeSettings", "sendOmegaTelegram", "omega-engine.mjs", "omega-broker.mjs"]) assert.ok(!src.includes(word), word);
  assert.doesNotMatch(src, /(INSERT|UPDATE|DELETE)[^"`]*\bomega_/i, "no write to an omega_ table");
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(view, /runAlPmShadow\(env, \{ now, context: \{ veto_side: ctx\.evalRes\?\.veto_side \?\? null, trend5m: ctx\.contextRecord\.trend_signals\.reading \?\? null \} \}\)/, "only scale-free inputs from the feed context");
});

// ---------------------------------------------------------------- PR-ALI1b: the view's additive fields (positions, last_run, window_days, gate)

import { positionKey, shadowGate, shadowPositions, lastRunOf, AL_PM_GATE } from "../src/al-pm-shadow.mjs";

test("ALI1b-1 positions: keys from each position's first row id, R only, newest first, open / closed / skipped; no ticket and no price", () => {
  assert.equal(positionKey(12), "p12");
  assert.equal(positionKey("12"), "p12");
  for (const bad of [null, undefined, 0, -3, 1.5, "x"]) assert.equal(positionKey(bad), null, String(bad));
  const closed = AL_PM_FAMILIES.map((f) => ({ ticket: 7001, side: "SELL", family: f, bars_held: 7, actual_r: 0.591, cf_r: f === "be_1r" || f === "combined" ? 0 : 0.591, delta_r: f === "be_1r" || f === "combined" ? -0.591 : 0, added_dd_r: 0, owner_modified: 0, reason: f === "be_1r" || f === "combined" ? "acted" : "actual", at_ms: T0 + 2 * M5 }))
    .concat([{ ticket: 7004, side: "BUY", family: "veto", bars_held: 3, actual_r: -1, cf_r: -1, delta_r: 0, added_dd_r: 0, owner_modified: 0, reason: "actual", at_ms: T0 }]);
  const skips = [{ ticket: 7002, side: "BUY", family: "*", reason: "no_r", owner_modified: 1, at_ms: T0 + M5 }, { ticket: 7004, side: "BUY", family: "tp1_hybrid", reason: "no_tp", owner_modified: 0, at_ms: T0 }];
  const open = [{ ticket: 7003, side: "BUY", owner_modified: 0, bars: 4, last_bar_ms: T0 + 3 * M5 }];
  const decisions = [{ ticket: 7003, family: "be_1r", action: "stop_to_be", would_stop_r: 0, bar_ms: T0 + 2 * M5 }];
  const seqs = { 7001: 5, 7002: 9, 7003: 14, 7004: 2 };
  const ps = shadowPositions({ closed, skips, open, decisions, seqs });
  assert.deepEqual(ps.map((p) => p.key), ["p14", "p5", "p9", "p2"]);
  assert.deepEqual(ps.map((p) => [p.status, p.side]), [["open", "BUY"], ["closed", "SELL"], ["skipped", "BUY"], ["closed", "BUY"]]);
  assert.deepEqual(ps[0].families.be_1r, { status: "pending", last_action: "stop_to_be", would_stop_r: 0, bars_held: 4, cf_r: null, delta_r: null, added_dd_r: null });
  assert.deepEqual(ps[1].families.be_1r, { status: "acted", bars_held: 7, cf_r: 0, delta_r: -0.591, added_dd_r: 0 });
  assert.equal(ps[1].families.veto.status, "actual");
  assert.equal(ps[1].actual_r, 0.591);
  assert.deepEqual([ps[2].reason, ps[2].owner_modified], ["no_r", true]);
  assert.deepEqual(ps[3].families.tp1_hybrid, { status: "skipped", reason: "no_tp", bars_held: null, cf_r: null, delta_r: null, added_dd_r: null });
  const text = JSON.stringify(ps);
  assert.doesNotMatch(text, /"ticket"|700[1-4]|price|entry/, "no ticket, no price");
  assert.equal(shadowPositions({ closed, skips, open, decisions, seqs }, { max: 2 }).length, 2);
  assert.equal(shadowPositions({ closed, skips, open, decisions }).every((p) => p.key === null), true, "no sequence, no key (never the ticket)");
});

test("ALI1b-2 gate: n acted against 30 (owner-modified out); the ALI-D3 figures once acted rows exist; passes only from 30", () => {
  assert.deepEqual(AL_PM_GATE, { min_acted: 30, mean_delta_r_gt: 0, sign_p_lt: 0.05, max_added_dd_r: 1, decided: false });
  const empty = shadowGate([]);
  assert.deepEqual(empty.families.veto, { n_acted: 0, n_required: 30, enough: false, mean_delta_r: null, sign_p: null, worst_added_dd_r: null, passes: null });
  const row = (delta, extra = {}) => ({ family: "veto", reason: "acted", owner_modified: 0, delta_r: delta, added_dd_r: 0.2, ...extra });
  const few = shadowGate([row(0.5), row(-0.2), row(0.3, { owner_modified: 1 }), { ...row(0.9), reason: "actual" }]);
  assert.deepEqual(few.families.veto, { n_acted: 2, n_required: 30, enough: false, mean_delta_r: 0.15, sign_p: 0.75, worst_added_dd_r: 0.2, passes: null });
  const good = shadowGate(Array.from({ length: 30 }, (_, i) => row(i < 25 ? 0.4 : -0.1)));
  assert.equal(good.families.veto.enough, true);
  assert.ok(good.families.veto.sign_p < 0.05);
  assert.equal(good.families.veto.passes, true);
  assert.equal(shadowGate(Array.from({ length: 30 }, () => row(0.4, { added_dd_r: 1.5 }))).families.veto.passes, false, "drawdown over 1R fails");
  assert.equal(shadowGate(Array.from({ length: 30 }, (_, i) => row(i % 2 ? 0.4 : -0.4))).families.veto.passes, false);
  assert.ok(!("combined" in good.families), "combined is information, not a gate family");
});

test("ALI1b-3 last_run: no_broker_bars is a run status; the view carries last_run, window_days, positions and gate (record path only)", async () => {
  assert.deepEqual(lastRunOf({ status: "skipped", reason: "no_broker_bars" }).status, "no_broker_bars");
  assert.deepEqual(lastRunOf({ status: "recorded" }), { status: "recorded", reason: null });
  assert.deepEqual(lastRunOf({ status: "failed", error: "x" }), { status: "failed", reason: "error" });
  const { raw, DB, sqls } = harness();
  raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(EXEC([POSITION]));
  raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES (?, 'open', ?, 'done')").run("open:dec1:1", JSON.stringify({ entry: 100, sl: 98, tp: 104, r_dist: 2 }));
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const stale = async () => ({ server: "Demo-Server", symbol: "XAUUSD", bars: [{ t: T0 - 60 * M1, o: 1, h: 1, l: 1, c: 1 }] });
  const r = await runAlPmShadow(env, { now: T0 + M5 + 8000, context: {}, read: stale });
  assert.deepEqual([r.status, r.reason], ["skipped", "no_broker_bars"], "the runner's own result is unchanged");
  const v = await readAlPmShadowSummary(env, { now: T0 + M5 + 9000 });
  assert.deepEqual([v.last_run.status, v.window_days], ["no_broker_bars", 90]);
  assert.equal(v.last_run.at, new Date(T0 + M5 + 8000).toISOString());
  assert.deepEqual(v.positions.map((p) => [p.status, p.side]), [["open", "BUY"]]);
  assert.equal(v.gate.families.veto.n_required, 30);
  assert.ok(Array.isArray(v.skipped) === false && typeof v.families === "object", "the earlier fields stay");
  assert.doesNotMatch(JSON.stringify(v), /"ticket"|7001/);
  for (const s of sqls.filter((x) => !/^\s*SELECT/i.test(x))) assert.match(s, /\b(al_pm_shadow(_ctx|_at)?|al_pm_bar_ctx)\b/, s);
  // off: the additive fields are present and empty
  const off = await readAlPmShadowSummary({ DB, AL_INTEGRATION: "" });
  assert.deepEqual([off.mode, off.window_days, off.positions, off.last_run], ["off", 90, [], null]);
});

test("ALI1b-4 the key is never the ticket and not a function of it: the same ticket gets another key in another table", async () => {
  const keyIn = async (priorRows) => {
    const { raw, DB } = harness();
    raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(EXEC([POSITION]));
    raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES (?, 'open', ?, 'done')").run("open:dec1:1", JSON.stringify({ entry: 100, sl: 98, tp: 104, r_dist: 2 }));
    const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
    // other positions seen before this one (a manual one skipped no_r per prior run)
    for (let i = 0; i < priorRows; i += 1) {
      raw.prepare("UPDATE omega_bridge SET state = ? WHERE id = 1").run(EXEC([{ ...POSITION, ticket: 9000 + i, intent_id: "manual" }]));
      await runAlPmShadow(env, { now: T0 + M5 + 8000, context: {}, read: async () => ({ bars: [] }) });
    }
    raw.prepare("UPDATE omega_bridge SET state = ? WHERE id = 1").run(EXEC([POSITION]));
    await runAlPmShadow(env, { now: T0 + 2 * M5 + 8000, context: {}, read: async () => ({ bars: [] }) });
    const first = (await readAlPmShadowSummary(env, { now: T0 + 2 * M5 + 9000 })).positions.find((p) => p.status === "open").key;
    await runAlPmShadow(env, { now: T0 + 3 * M5 + 8000, context: {}, read: async () => ({ bars: [] }) });
    const again = (await readAlPmShadowSummary(env, { now: T0 + 3 * M5 + 9000 })).positions.find((p) => p.status === "open").key;
    assert.equal(again, first, "stable across runs");
    return first;
  };
  const a = await keyIn(0), b = await keyIn(3);
  assert.match(a, /^p\d+$/);
  assert.notEqual(a, b, "the same ticket, another key");
  for (const k of [a, b]) {
    assert.notEqual(k, String(POSITION.ticket));
    assert.doesNotMatch(k, new RegExp(String(POSITION.ticket)));
  }
});

// ---------------------------------------------------------------- the widening, PR 1: the per-bar context log

import { barCtxRow, pruneAlPmShadow, AL_PM_BAR_CTX_RETENTION_DAYS } from "../src/al-pm-shadow.mjs";

test("WID1-1 barCtxRow: labels and signs only (the veto side, the trend's sign, the overlay count, the climax label)", () => {
  assert.deepEqual(barCtxRow({ veto_side: "SELL", trend5m: { ...BULL, signal_dir: 3, overlay_alignment: 4, climax_exit: "long_exit" } }),
    { veto_side: "SELL", trend_dir: 1, overlays: 4, climax: "long_exit", trend_available: 1 });
  assert.deepEqual(barCtxRow({ veto_side: "none", trend5m: { available: false } }), { veto_side: null, trend_dir: null, overlays: null, climax: null, trend_available: 0 });
  assert.deepEqual(barCtxRow(null), { veto_side: null, trend_dir: null, overlays: null, climax: null, trend_available: 0 });
  // a price-like number never passes as a count or a label
  const odd = barCtxRow({ trend5m: { ...BULL, signal_dir: -2650.5, overlay_alignment: 2650, climax_exit: "2650.5" } });
  assert.deepEqual([odd.trend_dir, odd.overlays, odd.climax], [-1, null, null]);
});

test("WID1-2 the log is written at every bar close, with or without a live position; once per bar; never changes the run", async () => {
  const { raw, DB } = harness();
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const ctx = { veto_side: "BUY", trend5m: { ...BULL } };
  // no position: idle, but the bar is logged
  const r = await runAlPmShadow(env, { now: T0 + M5 + 8000, context: ctx, read: async () => ({ bars: [] }) });
  assert.equal(r.status, "idle");
  await runAlPmShadow(env, { now: T0 + M5 + 20000, context: { veto_side: null }, read: async () => ({ bars: [] }) });
  await runAlPmShadow(env, { now: T0 + 2 * M5 + 8000, context: {}, read: async () => ({ bars: [] }) });
  const rows = raw.prepare("SELECT * FROM al_pm_bar_ctx ORDER BY bar_ms").all().map((x) => ({ ...x }));
  assert.deepEqual(rows.map((x) => [x.bar_ms - T0, x.veto_side, x.trend_dir, x.overlays, x.trend_available]), [[M5, "BUY", 1, 4, 1], [2 * M5, null, null, null, 0]], "the first write of a bar stands");
  assert.deepEqual(Object.keys(rows[0]).sort(), ["at_ms", "bar_ms", "climax", "overlays", "trend_available", "trend_dir", "veto_side"], "no price column");
  // a failing log write leaves the run's own result as it was
  const broken = { prepare: (sql) => (/al_pm_bar_ctx/.test(sql) && /INSERT/.test(sql) ? { bind: () => ({ run: async () => { throw new Error("full"); } }) } : DB.prepare(sql)), batch: DB.batch };
  assert.equal((await runAlPmShadow({ ...env, DB: broken }, { now: T0 + 3 * M5 + 8000, context: ctx, read: async () => ({ bars: [] }) })).status, "idle");
  // off: nothing is logged
  const { raw: raw2, DB: db2 } = harness();
  assert.deepEqual(await runAlPmShadow({ DB: db2, AL_INTEGRATION: "pm_shadow=off" }, { now: T0 + M5, context: ctx }), { status: "off" });
  assert.equal(raw2.prepare("SELECT name FROM sqlite_master WHERE name = 'al_pm_bar_ctx'").get(), undefined);
});

test("WID1-3 retention: the log keeps AL_PM_BAR_CTX_RETENTION_DAYS (90) days", async () => {
  const { raw, DB } = harness();
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  await runAlPmShadow(env, { now: T0 + M5, context: {}, read: async () => ({ bars: [] }) });
  const day = 86_400_000;
  raw.prepare("INSERT INTO al_pm_bar_ctx (bar_ms, trend_available, at_ms) VALUES (?, 0, ?)").run(T0 - 91 * day, T0 - 91 * day);
  raw.prepare("INSERT INTO al_pm_bar_ctx (bar_ms, trend_available, at_ms) VALUES (?, 0, ?)").run(T0 - 89 * day, T0 - 89 * day);
  assert.equal(AL_PM_BAR_CTX_RETENTION_DAYS, 90);
  const res = await pruneAlPmShadow(env, { now: T0 + M5 });
  assert.equal(res.status, "ok");
  assert.deepEqual(raw.prepare("SELECT bar_ms FROM al_pm_bar_ctx ORDER BY bar_ms").all().map((x) => (x.bar_ms - T0) / day).map((d) => Math.round(d)), [-89, 0]);
});

// ---------------------------------------------------------------- the widening, PR 2: the source column and per-source blocks

import { AL_PM_SOURCES, AL_PM_POOL_RULE, sourceTicket, sourceOfTicket, mannWhitneyP, pooledGate, sourceBlock } from "../src/al-pm-shadow.mjs";

/** The ALI1-5 scenario (one live position through TP1, closed by Omega), run to its outcomes; returns the harness. */
async function liveScenario() {
  const h = harness();
  const { raw, DB } = h;
  raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(EXEC([POSITION]));
  raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES (?, 'open', ?, 'done')").run("open:dec1:1", JSON.stringify({ entry: 100, sl: 98, tp: 104, r_dist: 2 }));
  const path = [...Array(5).fill([100.6, 100.2, 100.4]), ...Array(4).fill([101, 100.4, 100.8]), [104.2, 100.8, 103.9], ...Array(5).fill([105, 103.6, 104.8]), ...Array(5).fill([107.3, 104.6, 107])];
  const m1 = path.map(([hh, l, c], i) => ({ t: T0 + i * M1, o: c, h: hh, l, c }));
  const pre = Array.from({ length: 75 }, (_, i) => ({ t: T0 - (75 - i) * M1, o: 100, h: 100.5, l: 99.5, c: 100 }));
  const read = async () => ({ server: "Demo-Server", symbol: "XAUUSD", bars: [...pre, ...m1] });
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const ctx = { veto_side: null, trend5m: { ...BULL } };
  await runAlPmShadow(env, { now: T0 + M5 + 8000, context: ctx, read });
  await runAlPmShadow(env, { now: T0 + 2 * M5 + 8000, context: ctx, read });
  raw.prepare("UPDATE omega_bridge SET state = ? WHERE id = 1").run(EXEC([]));
  raw.prepare("INSERT INTO ea_deals (position_ticket, side, volume, entry_price, exit_price, closed_ms) VALUES (7001, 'BUY', 0.01, 100, 104, ?)").run(T0 + 2 * M5 + 30_000);
  for (const k of [3, 4, 5]) await runAlPmShadow(env, { now: T0 + k * M5 + 8000, context: ctx, read });
  return { ...h, env };
}
const LIVE_FIELDS = (v) => { const { by_source, pooled, ...rest } = v; return rest; };

test("WID2-1 the live arm byte for byte: its rows default to source live, and its fields and gate do not move when added-arm rows exist", async () => {
  const { raw, env } = await liveScenario();
  const liveRows = raw.prepare("SELECT * FROM al_pm_shadow ORDER BY rowid").all().map((r) => ({ ...r }));
  assert.ok(liveRows.length > 7 && liveRows.every((r) => r.source === "live" && r.overlaps_live === 0), "every live write takes the defaults");
  const before = await readAlPmShadowSummary(env, { now: T0 + 6 * M5 });
  // added-arm rows: same families, their own negative tickets, big deltas that would move a pooled gate
  const ins = raw.prepare("INSERT INTO al_pm_shadow (kind, ticket, family, side, bars_held, actual_r, cf_r, delta_r, added_dd_r, owner_modified, reason, at_ms, source, overlaps_live) VALUES ('outcome', ?, ?, 'SELL', 10, -1, 0, 1, 0, 0, 'acted', ?, ?, ?)");
  for (let i = 1; i <= 12; i += 1) for (const f of AL_PM_FAMILIES) {
    ins.run(sourceTicket("paper", i), f, T0 + 5 * M5, "paper", 0);
    ins.run(sourceTicket("ledger", 7000 + i), f, T0 + 5 * M5, "ledger", i % 4 === 0 ? 1 : 0);
  }
  raw.prepare("INSERT INTO al_pm_shadow (kind, ticket, family, side, reason, owner_modified, at_ms, source) VALUES ('skip', ?, 'tp1_hybrid', 'BUY', 'no_tp', 0, ?, 'paper')").run(sourceTicket("paper", 99), T0 + 5 * M5);
  const after = await readAlPmShadowSummary(env, { now: T0 + 6 * M5 });
  assert.equal(JSON.stringify(LIVE_FIELDS(after)), JSON.stringify(LIVE_FIELDS(before)), "the live fields, positions and gate: byte for byte");
  assert.equal(JSON.stringify(after.by_source.live), JSON.stringify(sourceBlock(raw.prepare("SELECT * FROM al_pm_shadow WHERE source = 'live' AND kind = 'outcome'").all(), [])), "live's own block is its rows alone");
  assert.equal(after.by_source.paper.families.veto.n, 12);
  assert.deepEqual([after.by_source.ledger.families.veto.n, after.by_source.ledger.overlaps_live], [9, 3], "overlapping ledger trades (3) are kept and left out of its gate");
  assert.deepEqual(after.by_source.paper.skipped, { no_tp: 1 });
  // the live rows themselves are untouched by the reads
  assert.deepEqual(raw.prepare("SELECT * FROM al_pm_shadow WHERE source = 'live' ORDER BY rowid").all().map((r) => ({ ...r })), liveRows);
});

test("WID2-2 the migration is additive: an existing table keeps its rows and key, gains source (default live) and overlaps_live, twice safely", async () => {
  resetAlPmShadowSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  // the table as stage A created it before the widening, with one row
  raw.exec(`CREATE TABLE al_pm_shadow (kind TEXT NOT NULL, ticket INTEGER NOT NULL, family TEXT NOT NULL, bar_ms INTEGER NOT NULL DEFAULT 0, action TEXT NOT NULL DEFAULT '',
    side TEXT, would_stop_r REAL, bars_held INTEGER, actual_r REAL, cf_r REAL, delta_r REAL, actual_mae_r REAL, cf_mae_r REAL,
    added_dd_r REAL, owner_modified INTEGER NOT NULL DEFAULT 0, reason TEXT, at_ms INTEGER NOT NULL, PRIMARY KEY (kind, ticket, family, bar_ms, action))`);
  raw.prepare("INSERT INTO al_pm_shadow (kind, ticket, family, actual_r, cf_r, delta_r, reason, at_ms) VALUES ('outcome', 7001, 'veto', 1, 1, 0, 'actual', 1)").run();
  const stmt = (sql, p = []) => ({ bind: (...a) => stmt(sql, a), run: async () => raw.prepare(sql).run(...p), all: async () => ({ results: raw.prepare(sql).all(...p) }), first: async () => raw.prepare(sql).get(...p) ?? null });
  const DB = { prepare: (sql) => stmt(sql) };
  const { ensureAlPmShadowSchema } = await import("../src/al-pm-shadow.mjs");
  await ensureAlPmShadowSchema(DB);
  resetAlPmShadowSchemaForTests();
  await ensureAlPmShadowSchema(DB); // a second isolate: the columns are there, no error
  assert.deepEqual({ ...raw.prepare("SELECT ticket, source, overlaps_live FROM al_pm_shadow").get() }, { ticket: 7001, source: "live", overlaps_live: 0 });
  const pk = raw.prepare("SELECT name FROM pragma_table_info('al_pm_shadow') WHERE pk > 0 ORDER BY pk").all().map((r) => r.name);
  assert.deepEqual(pk, ["kind", "ticket", "family", "bar_ms", "action"], "the primary key is unchanged");
});

test("WID2-3 source tickets never collide with live tickets or each other; the source of a ticket reads back", () => {
  assert.deepEqual([sourceTicket("paper", 5), sourceTicket("ledger", 5)], [-5, -1_000_000_005]);
  for (const bad of [["live", 5], ["paper", 0], ["paper", 1.5], ["ledger", 1_000_000_000], ["other", 3]]) assert.equal(sourceTicket(...bad), null, String(bad));
  assert.deepEqual([sourceOfTicket(7001), sourceOfTicket(0), sourceOfTicket(-5), sourceOfTicket(-1_000_000_005)], ["live", "live", "paper", "ledger"]);
  assert.deepEqual(AL_PM_SOURCES, ["live", "paper", "ledger"]);
});

test("WID2-4 Mann-Whitney (two-sided, normal approximation) and the pooling rule: 10 acted in each arm and p > 0.2; live never pooled", () => {
  assert.equal(mannWhitneyP([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]), 0.012, "separated samples");
  assert.equal(mannWhitneyP([1, 2, 3], [1, 2, 3]), 1, "identical samples");
  assert.equal(mannWhitneyP([1], [2, 3]), null, "too few");
  const rows = (n, d, extra = {}) => Array.from({ length: n }, (_, i) => ({ family: "be_1r", reason: "acted", delta_r: d + (i % 3) * 0.1, owner_modified: 0, added_dd_r: 0, ...extra }));
  let g = pooledGate({ paper: rows(12, 0.3), ledger: rows(11, 0.3) });
  assert.equal(g.families.be_1r.eligible, true);
  assert.equal(g.families.be_1r.gate.n_acted, 23);
  assert.deepEqual(g.rule, AL_PM_POOL_RULE);
  g = pooledGate({ paper: rows(12, 0.3), ledger: rows(9, 0.3) });
  assert.deepEqual([g.families.be_1r.eligible, g.families.be_1r.reason, g.families.be_1r.gate], [false, "fewer_than_10_acted", null]);
  g = pooledGate({ paper: rows(12, 0.3), ledger: rows(12, -0.8) });
  assert.deepEqual([g.families.be_1r.eligible, g.families.be_1r.reason], [false, "arms_differ"]);
  g = pooledGate({ paper: rows(12, 0.3), ledger: [...rows(9, 0.3), ...rows(5, 0.3, { overlaps_live: 1 })] });
  assert.equal(g.families.be_1r.n_acted.ledger, 9, "overlapping ledger rows never count toward pooling");
  assert.ok(!("live" in g.families.be_1r.n_acted), "live is not an input");
});
