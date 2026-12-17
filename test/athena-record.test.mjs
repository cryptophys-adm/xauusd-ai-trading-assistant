// Athena (Nexus Local, RFC #1064): the record step (NL-1) and the owner's report (NL-2). Record only, price-free, read by
// nothing but its own report; ATHENA_MODE "off" by default.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runAthenaRecord, pruneAthena, athenaMode, athenaBarsOf, athenaFillBars, ensureAthenaTables, ATHENA_STATE_KEY, ATHENA_TABLES, ATHENA_SOURCE_TAG } from "../src/athena-record.mjs";
import { readAthenaReading, readAthenaLedger, readAthenaCompare, athenaTotals, athenaBootstrapLower, athenaWeekOf } from "../src/athena-report.mjs";
import { athenaFixtureSeries } from "./support/athena-bars.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const S = athenaFixtureSeries();
const iso = (ms) => new Date(ms).toISOString();
const candles = (bars) => JSON.stringify({ symbol: "OANDA:XAUUSD", candles: bars.map((b) => ({ open_time: iso(b.open_ms), close_time: iso(b.close_ms), open: b.open, high: b.high, low: b.low, close: b.close, volume: 1 })) });
/** An env whose KV holds the synthetic market's series (all of it: the step reads only what has closed by `now`). */
function env({ mode = "record" } = {}) {
  const store = kv();
  store.m.set("market-data:v2:series:OANDA:XAUUSD|15m", candles(S.m15));
  store.m.set("market-data:v2:series:OANDA:XAUUSD|1h", candles(S.h1));
  store.m.set("market-data:v2:series:OANDA:XAUUSD|4h", candles(S.h4));
  // the 1m and 5m series as the Worker keeps them: the last few days only (the window the runs cover)
  store.m.set("market-data:v2:series:OANDA:XAUUSD|1m", candles(S.m1.filter((b) => b.close_ms >= WINDOW_FROM - 3_600_000)));
  store.m.set("market-data:v2:series:OANDA:XAUUSD|5m", candles(S.m5.filter((b) => b.close_ms >= WINDOW_FROM - 3_600_000)));
  const db = d1();
  db.raw.exec("CREATE TABLE ledger_bars_1m (minute_ms INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL)");
  db.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT PRIMARY KEY, bar_close TEXT NOT NULL, decided_at TEXT NOT NULL, stance TEXT NOT NULL, confidence REAL, source TEXT NOT NULL, decision_json TEXT NOT NULL)");
  db.raw.exec("CREATE TABLE ledger_omega4 (decision_key TEXT PRIMARY KEY, side TEXT NOT NULL, issued_ms INTEGER NOT NULL, omega4_status TEXT NOT NULL, omega4_closed_at TEXT, r_omega4 REAL, updated_at TEXT NOT NULL)");
  return { ATHENA_MODE: mode, DB: db, SIGNAL_CACHE: store };
}
/** Run times every 5 minutes (the ledger cron) over the last three days of the market. */
const WINDOW_FROM = S.m1.at(-1).close_ms - 3 * 86_400_000;
const runTimes = () => {
  const out = [];
  for (let t = WINDOW_FROM; t <= S.m1.at(-1).close_ms; t += 5 * 60_000) out.push(t + 2 * 60_000);
  return out;
};
/** One recorded env shared by the tests that read a recorded window (the runs are the slow part). */
let recorded = null;
async function recordedEnv() {
  if (recorded) return recorded;
  const e = env();
  const lastDay = S.m15.filter((b) => b.close_ms > S.m15.at(-1).close_ms - 86_400_000 && new Date(b.close_ms).getUTCHours() >= 8 && new Date(b.close_ms).getUTCHours() < 10);
  for (const b of lastDay) {
    const witnesses = [["D1", -0.4], ["H4", 0.2], ["H1", 0.31], ["M15", -0.05], ["NEWS", 0.1]].map(([key, lean]) => ({ key, lean }));
    e.DB.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, 'WAIT', NULL, 'fallback', ?)").run(`OANDA:XAUUSD:15:${b.close_ms}`, iso(b.close_ms), iso(b.close_ms), JSON.stringify({ witnesses }));
  }
  const summaries = [];
  for (const t of runTimes()) summaries.push(await runAthenaRecord(e, { now: t }));
  recorded = { e, summaries, lastDay };
  return recorded;
}
const PRICE_KEYS = /^(price|entry|stop|tp|tp1|level|levels|atr|atr_h1|zones|high|low|close|open_price|bid|ask)$/;
// the field names of a body; `exits` is a count per exit reason ("stop", "target"), not a level
const keysOf = (o, out = []) => { if (Array.isArray(o)) o.forEach((x) => keysOf(x, out)); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { out.push(k); if (k !== "exits") keysOf(v, out); } return out; };

test("ATR-1 the switch: code default off (anything but \"record\" is off), wrangler record; off reads and writes nothing", async () => {
  assert.equal(athenaMode({}), "off");
  assert.equal(athenaMode({ ATHENA_MODE: "on" }), "off", "no on path is built");
  assert.equal(athenaMode({ ATHENA_MODE: " Record " }), "record");
  assert.match(read("wrangler.jsonc"), /"ATHENA_MODE": "record"/);
  const touched = [];
  const trap = new Proxy({}, { get: (_t, k) => { touched.push(k); return () => { throw new Error("touched"); }; } });
  assert.deepEqual(await runAthenaRecord({ ATHENA_MODE: "off", DB: trap, SIGNAL_CACHE: trap }), { status: "off" });
  assert.deepEqual(await pruneAthena({ ATHENA_MODE: "off", DB: trap }), { status: "skipped" });
  assert.deepEqual(touched, []);
});

test("ATR-2 runs every 5 minutes record the in-hours 15m decisions and the paper positions of every arm, price-free; the cloud TF leans join once their decision exists", async () => {
  const { e, summaries, lastDay } = await recordedEnv();
  const times = runTimes();
  const first = summaries[0];
  assert.equal(first.status, "recorded");
  assert.equal(first.fills, 0, "a first run starts flat at the latest closed 15m bar; nothing before it is replayed");
  const db = e.DB.raw;
  const decisions = db.prepare("SELECT * FROM athena_decisions ORDER BY bar_close_ms").all();
  assert.ok(decisions.length > 100);
  for (const d of decisions) {
    const h = new Date(d.bar_close_ms).getUTCHours();
    assert.ok(h >= 7 && h < 20, "in hours only");
    assert.ok(["ok", "no_quorum", "trend_not_aligned", "not_enough_history", "bar_gap"].includes(d.reason), d.reason);
  }
  // every in-hours 15m close of the window, once
  const want = S.m15.filter((b) => b.close_ms > times[0] && b.close_ms <= times.at(-1) && new Date(b.close_ms).getUTCHours() >= 7 && new Date(b.close_ms).getUTCHours() < 20).length;
  assert.ok(decisions.length >= want - 1 && decisions.length <= want + 1, `${decisions.length} decisions, ${want} closes`);
  // price-free tables: no column holds a price
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const t of ["athena_decisions", "athena_positions"]) for (const c of cols(t)) assert.doesNotMatch(c, PRICE_KEYS, `${t}.${c}`);
  const positions = db.prepare("SELECT * FROM athena_positions").all();
  const arms = new Set(positions.map((p) => p.arm));
  for (const a of ["p1", "p5", "p1_c1", "p5_c1", "base"]) assert.ok(arms.has(a), a);
  const EXPERIMENTAL = new Set(["mom", "atr", "mom_atr"]);
  for (const p of positions) {
    // an extended target can pass 1R on an experimental arm; never on the others
    assert.ok(p.r === null || (p.r > -1.2 && p.r < (EXPERIMENTAL.has(p.arm) ? 12 : 1.2)), `R ${p.r}`);
    const names = ["lock1", "lock2", "lock3", "target", "stop", "time", "opposite"];
    if (p.status === "closed") assert.ok((EXPERIMENTAL.has(p.arm) ? [...names, "target_ext", "ext_lock", "atr_trail"] : names).includes(p.exit_reason), p.exit_reason);
  }
  // the 5-position arm opens at least as many as the 1-position arm; the variants say so
  assert.ok(positions.filter((p) => p.arm === "p5").length >= positions.filter((p) => p.arm === "p1").length);
  assert.ok(positions.filter((p) => p.arm === "p5").every((p) => p.variant === 5 && p.cost_multiple === 1.5));
  assert.ok(positions.filter((p) => p.arm === "p1_c1").every((p) => p.variant === 1 && p.cost_multiple === 1));
  // the cloud leans: on the bars that have a cloud decision, never on the others
  const withCloud = decisions.filter((d) => d.cloud_at_ms != null);
  assert.ok(withCloud.length > 0 && withCloud.length <= lastDay.length);
  for (const d of withCloud) assert.deepEqual([d.cloud_d1, d.cloud_h4, d.cloud_h1, d.cloud_m15], [-0.4, 0.2, 0.31, -0.05]);
  // the KV state holds the open positions' levels (the price-free tables do not)
  const state = JSON.parse(e.SIGNAL_CACHE.m.get(ATHENA_STATE_KEY));
  assert.equal(state.v, 1);
  assert.deepEqual(Object.keys(state.arms).sort(), ["atr", "base", "mom", "mom_atr", "p1", "p1_c1", "p5", "p5_c1"]);
  assert.ok(summaries.every((s) => s.status === "recorded"));
  // a run again at the same time adds nothing
  const before = db.prepare("SELECT COUNT(*) AS n FROM athena_positions").get().n;
  await runAthenaRecord(e, { now: times.at(-1) });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM athena_positions").get().n, before);
});

test("ATR-3 the fills: 1m bars, and a 5m bar only for a hole in the 1m data or a 1m feed silent for 30 minutes", () => {
  const M = 60_000, t = Date.UTC(2026, 11, 15, 10);
  const one = (i) => ({ open_ms: t + i * M, close_ms: t + (i + 1) * M, open: 1, high: 1, low: 1, close: 1 });
  const five = (i) => ({ open_ms: t + i * 5 * M, close_ms: t + (i + 1) * 5 * M, open: 1, high: 1, low: 1, close: 1 });
  const m1 = [0, 1, 2, 3, 4, 10, 11, 12, 13, 14].map(one); // minutes 5 to 9 are missing
  const m5 = [0, 1, 2, 3, 4].map(five);
  const lag = athenaFillBars(m1, m5, { afterMs: t - 1, nowMs: t + 20 * M });
  assert.deepEqual(lag.map((b) => (b.close_ms - b.open_ms) / M), [1, 1, 1, 1, 1, 5, 1, 1, 1, 1, 1], "the hole is the 5m bar; the 1m feed that only lags is waited for");
  const silent = athenaFillBars(m1, m5, { afterMs: t - 1, nowMs: t + 60 * M });
  assert.equal(silent.filter((b) => b.close_ms - b.open_ms === 5 * M).length, 3, "after 30 silent minutes the later 5m bars stand in");
  // KV candles: only closed bars, oldest first, one per close
  const bars = athenaBarsOf({ candles: [{ open_time: iso(t), close_time: iso(t + M), open: 1, high: 2, low: 0.5, close: 1.5 }, { open_time: iso(t + M), close_time: iso(t + 2 * M), open: 1, high: 2, low: 0.5, close: 1.5 }] }, M, t + M);
  assert.equal(bars.length, 1);
});

test("ATR-4 the report: reading, ledger and compare answer in R only (no price, level or account field); off answers empty", async () => {
  const off = env({ mode: "off" });
  const r0 = await readAthenaReading(off);
  assert.equal(r0.mode, "off");
  assert.deepEqual(r0.decisions, []);
  const { e } = await recordedEnv();
  const now = runTimes().at(-1);
  e.DB.raw.prepare("INSERT INTO ledger_omega4 VALUES ('k1', 'BUY', ?, 'closed', ?, 0.8, ?)").run(now - 86_400_000, iso(now - 86_400_000), iso(now));
  e.DB.raw.prepare("INSERT INTO ledger_omega4 VALUES ('k2', 'SELL', ?, 'closed', ?, -1, ?)").run(now - 2 * 86_400_000, iso(now - 2 * 86_400_000), iso(now));
  const reading = await readAthenaReading(e, { limit: 20 });
  assert.equal(reading.schema, "cryptophys.athena.reading.v1");
  assert.equal(reading.mode, "record");
  assert.equal(reading.decisions.length, 20);
  assert.deepEqual(Object.keys(reading.readings), ["D1", "H4", "H1", "M15"]);
  if (reading.history_ok) assert.equal(reading.cards.length, 7);
  const ledger = await readAthenaLedger(e, { variant: 5, now });
  assert.equal(ledger.variant, 5);
  assert.equal(ledger.cost_multiple, 1.5);
  assert.ok(ledger.closed.length + ledger.open.length > 0);
  assert.equal(ledger.totals.trades, ledger.closed.length <= 100 ? ledger.closed.length : ledger.totals.trades);
  assert.ok(ledger.closed.every((p) => p.variant === 5 && typeof p.r === "number"));
  assert.deepEqual(Object.keys(ledger.exits), ["lock1", "lock2", "lock3", "target", "stop", "time", "opposite", "day_limit"]);
  const compare = await readAthenaCompare(e, { weeks: 4, now });
  assert.equal(compare.weeks.length, 4);
  assert.equal(compare.weeks.at(-1).week, athenaWeekOf(now));
  const omegaWeek = compare.weeks.find((w) => w.trades_omega === 2) ?? null;
  assert.ok(omegaWeek == null || omegaWeek.omega === -0.2, "Omega's realised R by close week");
  assert.equal(compare.gate.weeks_needed, 8);
  assert.equal(compare.gate.resolved_needed, 100);
  assert.equal(compare.gate.variant_of_record, 1);
  assert.equal(compare.gate.ready, false);
  // additive: the experimental arms, labelled; the variant ledgers say they are not one
  assert.deepEqual([ledger.arm, ledger.experimental, ledger.label], [null, false, null]);
  const exp = {};
  for (const arm of ["momentum", "atr_stop", "momentum_atr"]) {
    const l = (exp[arm] = await readAthenaLedger(e, { arm, now }));
    assert.deepEqual([l.arm, l.experimental, l.label, l.variant, l.live_version], [arm, true, "experimental, not the live version", 1, null]);
    assert.deepEqual(Object.keys(l.exits), ["lock1", "lock2", "lock3", "target", "stop", "time", "opposite", "day_limit", "target_ext", "ext_lock", "atr_trail"]);
    assert.equal(l.totals_cost_1x.trades, 0, "no 1x arm beside an experimental one");
    assert.ok(l.closed.every((p) => p.variant === 1));
    for (const w of compare.weeks) assert.ok(typeof w[arm] === "number" && typeof w[`trades_${arm}`] === "number", arm);
    const c = compare.experimental.arms.find((x) => x.arm === arm);
    assert.equal(c.trades, l.totals.trades);
  }
  assert.ok(Object.values(exp).some((l) => l.closed.length + l.open.length > 0), "the experimental arms trade");
  assert.equal(compare.experimental.label, "experimental, not the live version");
  assert.deepEqual((await readAthenaLedger(e, { arm: "p1", now })).arm, null, "an unknown arm is the variant ledger");
  for (const body of [reading, ledger, compare, ...Object.values(exp)]) for (const k of keysOf(body)) assert.doesNotMatch(k, PRICE_KEYS, k);
  // the totals and the bootstrap
  assert.deepEqual(athenaTotals([0.02, 0.02, -1, -1, 1, 0.13]), { trades: 6, win_pct: 67, e: -0.138, pf: 0.59, net_r: -0.83, max_dd_r: 2, longest_losing_run: 2 });
  assert.equal(athenaBootstrapLower([{ r: 1, day: 1 }]), null, "one day is not enough");
  const lb = athenaBootstrapLower(Array.from({ length: 60 }, (_, i) => ({ r: i % 10 === 0 ? -1 : 0.2, day: Math.floor(i / 3) })));
  assert.ok(lb > -0.2 && lb < 0.08, `${lb}`);
});

test("ATR-5 nothing reads Athena: only the cron, the retention line and the owner's routes in src/index.ts; no decision, guardrail, council, Omega, EA, mode-selector or AL_INTEGRATION module", () => {
  const files = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f));
  const users = files.filter((f) => !f.startsWith("athena-") && /athena-(engine|paper|record|report|manage)|athena_(decisions|positions)|ATHENA_STATE_KEY|athena:state/.test(read(`src/${f}`)));
  assert.deepEqual(users, ["access-jwt.mjs", "index.ts"].filter((f) => users.includes(f)));
  assert.doesNotMatch(read("src/access-jwt.mjs"), /from "\.\/athena/);
  const idx = read("src/index.ts");
  assert.deepEqual([...idx.matchAll(/from "\.\/(athena-[a-z]+)\.mjs"/g)].map((m) => m[1]).sort(), ["athena-record", "athena-report"]);
  assert.deepEqual([...idx.matchAll(/\b(runAthenaRecord|pruneAthena|readAthenaReading|readAthenaLedger|readAthenaCompare)\(/g)].map((m) => m[1]).sort(), ["pruneAthena", "readAthenaCompare", "readAthenaLedger", "readAthenaReading", "runAthenaRecord"]);
  // the Athena modules import nothing of a decision path
  for (const f of files.filter((x) => x.startsWith("athena-"))) {
    const imports = [...read(`src/${f}`).matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]);
    // the Athena modules, the pure gold calendar (the gap rule's trading time; src/market-hours.mjs reads nothing) and the
    // pure trend reading of the experimental arms (src/trend-signals.mjs, byte-identical to the local engine's; it imports nothing)
    assert.ok(imports.every((m) => m.startsWith("athena-") || m === "market-hours.mjs" || (f === "athena-manage.mjs" && m === "trend-signals.mjs")), `${f}: ${imports}`);
  }
  assert.doesNotMatch(read("src/trend-signals.mjs"), /^\s*import\b|\bfrom "/m, "the trend reading imports nothing");
  // the owner-only routes
  assert.match(read("src/access-jwt.mjs"), /"\/api\/athena\/reading", "\/api\/athena\/ledger", "\/api\/athena\/compare"/);
});

test("ATR-6 the migration is the run-time schema; AGENTS.md lists the tables as record-only stores; retention prunes old rows", async () => {
  const run = d1();
  await ensureAthenaTables(run);
  await ensureAthenaTables(run);
  const mig = d1();
  mig.raw.exec(read("migrations/0035_athena.sql"));
  mig.raw.exec(read("migrations/0036_athena_source_tag.sql"));
  // a database the migrations built: the run-time schema finds the columns there and adds nothing
  const both = d1();
  both.raw.exec(read("migrations/0035_athena.sql"));
  both.raw.exec(read("migrations/0036_athena_source_tag.sql"));
  await ensureAthenaTables(both);
  for (const t of ["athena_decisions", "athena_positions"]) {
    const cols = (x) => x.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => [c.name, c.type, c.notnull, c.pk, c.dflt_value]);
    assert.deepEqual(cols(mig), cols(run), t);
    assert.deepEqual(cols(both), cols(run), t);
    assert.deepEqual(cols(run).at(-1), ["source_tag", "TEXT", 0, 0, null], `${t}: source_tag is additive and nullable`);
  }
  assert.deepEqual(mig.raw.prepare("PRAGMA index_list(athena_positions)").all().map((i) => i.name).filter((n) => n.startsWith("idx_")), ["idx_athena_positions_arm_closed"]);
  assert.equal(ATHENA_TABLES.length, 3);
  assert.match(read("AGENTS.md"), /`athena_decisions` \/ `athena_positions` \(Athena, Nexus Local RFC #1064, `src\/athena-record\.mjs`; ATHENA_MODE "record"/);
  assert.match(read("src/index.ts"), /await pruneAlZoneLadder\(env\); await pruneAthena\(env\); \}/);
  const e = { ATHENA_MODE: "record", DB: run };
  const now = Date.UTC(2027, 6, 1);
  run.raw.prepare("INSERT INTO athena_decisions (bar_close_ms, history_ok, entry_rule_holds, stance, reason, at_ms) VALUES (?, 1, 0, 'WAIT', 'no_quorum', 0)").run(now - 401 * 86_400_000);
  run.raw.prepare("INSERT INTO athena_decisions (bar_close_ms, history_ok, entry_rule_holds, stance, reason, at_ms) VALUES (?, 1, 0, 'WAIT', 'no_quorum', 0)").run(now - 10 * 86_400_000);
  run.raw.prepare("INSERT INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, closed_ms, status, r, lock_stage, updated_ms) VALUES ('p1', 'a', 1, 1.5, 'athena', 'BUY', 0, ?, 'closed', 0.02, 1, 0)").run(now - 401 * 86_400_000);
  run.raw.prepare("INSERT INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, status, lock_stage, updated_ms) VALUES ('p1', 'b', 1, 1.5, 'athena', 'BUY', 0, 'open', 0, 0)").run();
  assert.equal((await pruneAthena(e, { now })).status, "pruned");
  assert.deepEqual([run.raw.prepare("SELECT COUNT(*) AS n FROM athena_decisions").get().n, run.raw.prepare("SELECT id FROM athena_positions").all().map((r) => r.id)], [1, ["b"]]);
});

test("ATR-7 every row carries the live tag it was recorded under; the report groups by tag only once the record holds more than one", async () => {
  assert.equal(ATHENA_SOURCE_TAG, "nexus-local-live-2026-12-17");
  const { e } = await recordedEnv();
  const db = e.DB.raw, now = runTimes().at(-1);
  const tags = (t) => db.prepare(`SELECT source_tag AS tag, COUNT(*) AS n FROM ${t} GROUP BY source_tag`).all();
  assert.deepEqual(tags("athena_decisions").map((x) => x.tag), [ATHENA_SOURCE_TAG]);
  assert.deepEqual(tags("athena_positions").map((x) => x.tag), [ATHENA_SOURCE_TAG]);
  // one tag: no grouping
  assert.equal((await readAthenaLedger(e, { now })).by_tag, null);
  assert.equal((await readAthenaCompare(e, { weeks: 4, now })).gate_by_tag, null);
  // a row from before the column (null) alone does not group either
  db.prepare("INSERT INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, closed_ms, status, r, lock_stage, exit_reason, updated_ms) VALUES ('p1', 'old', 1, 1.5, 'athena', 'BUY', ?, ?, 'closed', -1, 0, 'stop', 0)").run(now - 3 * 86_400_000, now - 3 * 86_400_000 + 60_000);
  assert.equal((await readAthenaLedger(e, { now })).by_tag, null);
  // a second live tag: the totals and the gate per tag, then the untagged rows
  db.prepare("INSERT INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, closed_ms, status, r, lock_stage, exit_reason, updated_ms, source_tag) VALUES ('p1', 'next', 1, 1.5, 'athena', 'SELL', ?, ?, 'closed', 0.5, 2, 'lock2', 0, 'nexus-local-live-2027-01-05')").run(now - 2 * 86_400_000, now - 2 * 86_400_000 + 60_000);
  const ledger = await readAthenaLedger(e, { now });
  assert.deepEqual(ledger.by_tag.map((g) => g.tag), ["nexus-local-live-2026-12-17", "nexus-local-live-2027-01-05", null]);
  assert.deepEqual(ledger.by_tag.slice(1).map((g) => [g.totals.trades, g.totals.net_r]), [[1, 0.5], [1, -1]]);
  assert.equal(ledger.by_tag.reduce((n, g) => n + g.totals.trades, 0), ledger.totals.trades, "the groups split the whole");
  const compare = await readAthenaCompare(e, { weeks: 4, now });
  assert.deepEqual(compare.gate_by_tag.map((g) => g.tag), ["nexus-local-live-2026-12-17", "nexus-local-live-2027-01-05", null]);
  const next = compare.gate_by_tag[1];
  assert.deepEqual([next.e_1, next.resolved_5, next.weeks_done, next.ready], [0.5, 0, 0, false]);
  assert.ok(compare.gate_by_tag[0].weeks_done >= 0 && compare.gate_by_tag[0].weeks_done <= compare.gate.weeks_done);
  for (const k of keysOf([ledger, compare])) assert.doesNotMatch(k, PRICE_KEYS, k);
  db.prepare("DELETE FROM athena_positions WHERE id IN ('old', 'next')").run();
});
