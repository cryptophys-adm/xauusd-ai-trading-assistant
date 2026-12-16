// RFC #943 stage A widening, PR 3: the paper arm (src/al-pm-paper-arm.mjs). Algo Labs' closed paper trades against a plain
// baseline, R-only rows with source 'paper'. Prices below are synthetic fixtures (entry 100, stop 98: 1R = 2 points).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { plainBaseline, paperTradeRows, ctxMapOf, runAlPmPaperArm, AL_PM_CTX_FAMILIES, AL_PM_PAPER_PER_RUN } from "../src/al-pm-paper-arm.mjs";
import { aggregate5m, sourceTicket, readAlPmShadowSummary, resetAlPmShadowSchemaForTests, AL_PM_FAMILIES } from "../src/al-pm-shadow.mjs";

const M1 = 60_000, M5 = 300_000;
const T0 = Date.parse("2026-12-16T10:00:00Z");
const TRADE = { id: 7, side: "BUY", entry_price: 100, stop_price: 98, tp1_price: 102.4, atr_5m: 1.5, filled_at: new Date(T0).toISOString(), status: "CLOSED" };
/** 1m bars from T0: each 5m [high, low, close] spread over five identical minutes. */
const m1Of = (five, from = T0) => five.flatMap(([h, l, c], i) => Array.from({ length: 5 }, (_, k) => ({ t: from + (i * 5 + k) * M1, o: c, h, l, c })));
const bars5 = (five) => aggregate5m(m1Of(five), { fromMs: T0, now: T0 + 10 * 86_400_000 });
// +1R reached (102.1, under TP1 102.4), back to entry (99.9), then the original stop (97.9)
const BE_PATH = [[101, 99.5, 100.5], [101, 99.5, 100.5], [102.1, 100.8, 101.8], [101.5, 99.9, 100.2], [100, 97.9, 98]];
const fullCtx = (bars, c = {}) => Object.fromEntries(bars.map((b) => [b.close_ms, { veto_side: null, trend: null, ...c }]));

test("PA-1 the plain baseline: the stop (first when a bar touches both), else a full close at TP1, else pending", () => {
  const pos = { side: "BUY", entry: 100, r: 2, tp: 102.4 };
  let b = plainBaseline(pos, bars5(BE_PATH));
  assert.deepEqual([b.status, b.exit, b.r, b.bars_held, b.mae_r], ["closed", "stopped", -1, 5, 1.05]);
  assert.equal(b.close_ms, T0 + 5 * M5 - 1, "inside its exit bar, as simulateFamily reads an actual close");
  b = plainBaseline(pos, bars5([[101, 99.5, 100.5], [102.5, 100.5, 102.4]]));
  assert.deepEqual([b.exit, b.r], ["target_hit", 1.2]);
  assert.equal(plainBaseline(pos, bars5([[103, 97, 100]])).exit, "stopped", "both in one bar: stopped first");
  assert.equal(plainBaseline(pos, bars5([[101, 99, 100]])).status, "pending");
  const sell = plainBaseline({ side: "SELL", entry: 100, r: 2, tp: 97.6 }, bars5([[100.5, 97.5, 97.8]]));
  assert.deepEqual([sell.exit, sell.r], ["target_hit", 1.2]);
});

test("PA-2 the families on a paper trade: be_1r and time_36 read bars only; the context families need the per-bar log or are skipped no_ctx", () => {
  const bars = bars5(BE_PATH);
  // no per-bar context at all (a trade before the log started): be_1r and time_36 only
  let res = paperTradeRows(TRADE, bars, {});
  assert.equal(res.done, true);
  const by = (rows, f) => rows.find((x) => x.family === f);
  assert.deepEqual([by(res.rows, "be_1r").reason, by(res.rows, "be_1r").cf_r, by(res.rows, "be_1r").delta_r, by(res.rows, "be_1r").actual_r], ["acted", 0, 1, -1]);
  assert.deepEqual([by(res.rows, "time_36").reason, by(res.rows, "time_36").delta_r], ["actual", 0]);
  for (const f of AL_PM_CTX_FAMILIES) assert.deepEqual([by(res.rows, f).kind, by(res.rows, f).reason], ["skip", "no_ctx"], f);
  // the log covers every bar: every family is computed; no veto and no trend: the context families take the baseline
  res = paperTradeRows(TRADE, bars, fullCtx(bars));
  assert.deepEqual(res.rows.map((x) => x.kind), AL_PM_FAMILIES.map(() => "outcome"));
  assert.deepEqual([by(res.rows, "veto").reason, by(res.rows, "veto").cf_r], ["actual", -1]);
  // a veto against the side at bar 2's close: the veto family closes there
  const vetoCtx = fullCtx(bars);
  vetoCtx[bars[1].close_ms] = { veto_side: "BUY", trend: null };
  res = paperTradeRows(TRADE, bars, vetoCtx);
  assert.deepEqual([by(res.rows, "veto").reason, by(res.rows, "veto").cf_r, by(res.rows, "veto").delta_r], ["acted", 0.25, 1.25]);
  // one bar missing from the log: the context families are skipped, never computed on missing context
  const gap = fullCtx(bars);
  delete gap[bars[2].close_ms];
  res = paperTradeRows(TRADE, bars, gap);
  assert.deepEqual([by(res.rows, "veto").reason, by(res.rows, "be_1r").reason], ["no_ctx", "acted"]);
  // a still-open baseline: not done, no rows
  assert.deepEqual(paperTradeRows(TRADE, bars.slice(0, 3), {}), { done: false, rows: [], baseline: plainBaseline({ side: "BUY", entry: 100, r: 2, tp: 102.4 }, bars.slice(0, 3)) });
  // a bad geometry: one skip row, no outcome
  assert.deepEqual(paperTradeRows({ ...TRADE, tp1_price: 99 }, bars, {}).rows, [{ kind: "skip", family: "*", side: "BUY", reason: "no_r" }]);
  // R only: nothing in a row is price-sized
  for (const row of paperTradeRows(TRADE, bars, fullCtx(bars)).rows) for (const [k, v] of Object.entries(row)) if (typeof v === "number") assert.ok(Math.abs(v) < 50, `${k} ${v}`);
});

test("PA-3 ctxMapOf: the per-bar log as simulateFamily's context (a trend only where it was available)", () => {
  const m = ctxMapOf([{ bar_ms: T0 + M5, veto_side: "SELL", trend_dir: 1, overlays: 4, climax: null, trend_available: 1 }, { bar_ms: T0 + 2 * M5, veto_side: null, trend_dir: null, overlays: null, climax: null, trend_available: 0 }]);
  assert.deepEqual(m[T0 + M5], { veto_side: "SELL", trend: { available: true, signal_dir: 1, overlay_alignment: 4, climax_exit: null } });
  assert.deepEqual(m[T0 + 2 * M5], { veto_side: null, trend: null });
});

function harness() {
  resetAlPmShadowSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  raw.exec(`CREATE TABLE algo_labs_paper_trades (id INTEGER PRIMARY KEY, side TEXT, entry_price REAL, stop_price REAL, tp1_price REAL, atr_5m REAL, filled_at TEXT, status TEXT);
    CREATE TABLE ledger_bars_1m (minute_ms INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL);
    CREATE TABLE omega_bridge (id INTEGER PRIMARY KEY, state TEXT);`);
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
const addTrade = (raw, t) => raw.prepare("INSERT INTO algo_labs_paper_trades (id, side, entry_price, stop_price, tp1_price, atr_5m, filled_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(t.id, t.side, t.entry_price, t.stop_price, t.tp1_price, t.atr_5m, t.filled_at, t.status);
const addBars = (raw, m1) => { const ins = raw.prepare("INSERT OR REPLACE INTO ledger_bars_1m (minute_ms, o, h, l, c) VALUES (?, ?, ?, ?, ?)"); for (const b of m1) ins.run(b.t, b.o, b.h, b.l, b.c); };

test("PA-4 the runner: closed paper trades in, R-only rows with source paper out, once each, bounded per run; reads only", async () => {
  const { raw, DB, sqls } = harness();
  addBars(raw, m1Of(Array.from({ length: 20 }, () => [100.2, 99.8, 100]), T0 - 100 * M1)); // the archive starts before the fills
  addBars(raw, m1Of(BE_PATH));
  for (const id of [7, 8, 9, 10]) addTrade(raw, { ...TRADE, id });
  addTrade(raw, { ...TRADE, id: 11, status: "EXPIRED", filled_at: null });
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const now = T0 + 10 * M5;
  const r1 = await runAlPmPaperArm(env, { now });
  assert.deepEqual([r1.status, r1.trades], ["recorded", AL_PM_PAPER_PER_RUN]);
  const r2 = await runAlPmPaperArm(env, { now });
  assert.equal(r2.trades, 1, "the fourth trade; the first three are done");
  assert.equal((await runAlPmPaperArm(env, { now })).status, "idle", "nothing left; the expired one never counts");
  const rows = raw.prepare("SELECT * FROM al_pm_shadow ORDER BY ticket, family").all().map((x) => ({ ...x }));
  assert.ok(rows.every((x) => x.source === "paper" && x.ticket < 0), "the paper range only");
  assert.deepEqual([...new Set(rows.map((x) => x.ticket))].sort((a, b) => a - b), [10, 9, 8, 7].map((id) => sourceTicket("paper", id)));
  const be = rows.find((x) => x.ticket === sourceTicket("paper", 7) && x.family === "be_1r");
  assert.deepEqual([be.kind, be.actual_r, be.cf_r, be.delta_r, be.reason], ["outcome", -1, 0, 1, "acted"]);
  // writes: only al_pm_shadow (and the schema); the paper ledger and the bar archive are only read
  for (const s of sqls.filter((x) => !/^\s*SELECT/i.test(x))) assert.match(s, /\b(al_pm_shadow|al_pm_shadow_ctx|al_pm_shadow_at|al_pm_bar_ctx|al_pm_shadow_source)\b/, s);
  assert.ok(sqls.filter((s) => /algo_labs_paper_trades|ledger_bars_1m/.test(s)).every((s) => /^\s*SELECT/i.test(s)));
  // the view: the paper block fills; the live fields stay empty
  const v = await readAlPmShadowSummary(env, { now });
  assert.equal(v.families.be_1r.n, 0, "the live arm has no rows");
  assert.equal(v.by_source.paper.families.be_1r.n, 4);
  assert.equal(v.by_source.paper.gate.families.be_1r.n_acted, 4);
  assert.deepEqual(v.by_source.paper.skipped, { no_ctx: 4 * AL_PM_CTX_FAMILIES.length }, "no per-bar log in this window: the context families are skipped");
});

test("PA-5 off reads nothing; a trade whose baseline is still open waits, and is skipped once 48h have passed", async () => {
  const DB = new Proxy({}, { get: () => { throw new Error("no DB access when off"); } });
  for (const v of [undefined, "", "pm_shadow=off"]) assert.deepEqual(await runAlPmPaperArm({ DB, AL_INTEGRATION: v }), { status: "off" });
  const { raw, DB: db } = harness();
  addBars(raw, m1Of(Array.from({ length: 20 }, () => [100.2, 99.8, 100]), T0 - 100 * M1));
  addBars(raw, m1Of([[101, 99, 100], [101, 99, 100]]));
  addTrade(raw, TRADE);
  const env = { DB: db, AL_INTEGRATION: "pm_shadow=record" };
  const r = await runAlPmPaperArm(env, { now: T0 + 10 * M5 });
  assert.deepEqual([r.pending, r.outcomes], [1, 0]);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM al_pm_shadow").get().n, 0);
  await runAlPmPaperArm(env, { now: T0 + 49 * 3_600_000 });
  assert.deepEqual(raw.prepare("SELECT kind, family, reason, source FROM al_pm_shadow").all().map((x) => ({ ...x })), [{ kind: "skip", family: "*", reason: "baseline_unresolved_48h", source: "paper" }]);
});

test("PA-6 the module never commands anything and writes no other table", () => {
  const src = readFileSync(new URL("../src/al-pm-paper-arm.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /(INSERT|UPDATE|DELETE)[^"`]*\b(algo_labs_paper_trades|ledger_bars_1m|omega_|al_pm_bar_ctx)/i);
  for (const word of ["planIntents", "omega-engine.mjs", "omega-broker.mjs", "sendOmegaTelegram", "writeSettings"]) assert.ok(!src.includes(word), word);
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(view, /const paperArm = await runAlPmPaperArm\(env, \{ now \}\);/);
});
