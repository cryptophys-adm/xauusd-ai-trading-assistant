// RFC #943 stage A widening, PR 4: the ledger arm (src/al-pm-ledger-arm.mjs). The Decision Engine's closed signals against
// the plain baseline, R-only rows with source 'ledger'; trades a live position also took are flagged overlaps_live and
// left out of the ledger gate. Prices below are synthetic fixtures (entry 100, stop 98: 1R = 2 points).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { overlapsLive, runAlPmLedgerArm, AL_PM_LEDGER_PER_RUN } from "../src/al-pm-ledger-arm.mjs";
import { sourceTicket, readAlPmShadowSummary, resetAlPmShadowSchemaForTests } from "../src/al-pm-shadow.mjs";
import { AL_PM_CTX_FAMILIES } from "../src/al-pm-paper-arm.mjs";

const M1 = 60_000, M5 = 300_000, M15 = 900_000;
const T0 = Date.parse("2026-12-16T10:00:00Z");
const m1Of = (five, from = T0) => five.flatMap(([h, l, c], i) => Array.from({ length: 5 }, (_, k) => ({ t: from + (i * 5 + k) * M1, o: c, h, l, c })));
const BE_PATH = [[101, 99.5, 100.5], [101, 99.5, 100.5], [102.1, 100.8, 101.8], [101.5, 99.9, 100.2], [100, 97.9, 98]];
const KEY = (i) => `OANDA:XAUUSD:15:${T0 - M15 + i}`;
const signal = (i, o = {}) => ({ id: `decision:${KEY(i)}`, source: "decision", side: "BUY", entry: 100, stop: 98, tp1: 102.4, status: "closed", filled_at: new Date(T0).toISOString(), opened_at: new Date(T0 - 2 * M1).toISOString(), ...o });

test("LA-1 overlapsLive: exact by the decision key; otherwise by side and the signal's 15m bar, only for intents without a key", () => {
  const s = signal(1);
  assert.equal(overlapsLive(s, [{ decision_key: KEY(1), side: "SELL" }]), true, "the key decides, whatever the side");
  assert.equal(overlapsLive(s, [{ decision_key: KEY(2), side: "BUY", signal_issued_ms: T0 }]), false, "a keyed intent for another decision never matches by time");
  assert.equal(overlapsLive(s, [{ side: "BUY", signal_issued_ms: T0 - M1 }]), true, "an older intent without a key: same side, same bar");
  assert.equal(overlapsLive(s, [{ side: "SELL", signal_issued_ms: T0 - M1 }]), false);
  assert.equal(overlapsLive(s, [{ side: "BUY", signal_issued_ms: T0 + 3 * 3_600_000 }]), false);
  assert.equal(overlapsLive({ ...s, opened_at: null }, [{ side: "BUY", signal_issued_ms: T0 }]), false);
});

function harness() {
  resetAlPmShadowSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  raw.exec(`CREATE TABLE signal_ledger (id TEXT PRIMARY KEY, source TEXT NOT NULL, side TEXT NOT NULL, entry REAL NOT NULL, stop REAL NOT NULL, tp1 REAL NOT NULL, status TEXT NOT NULL, filled_at TEXT, opened_at TEXT NOT NULL);
    CREATE TABLE ledger_bars_1m (minute_ms INTEGER PRIMARY KEY, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL);
    CREATE TABLE omega_intents (id TEXT PRIMARY KEY, kind TEXT, payload TEXT, status TEXT, created_ms INTEGER, updated_ms INTEGER);`);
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
const addSignal = (raw, s) => raw.prepare("INSERT INTO signal_ledger (id, source, side, entry, stop, tp1, status, filled_at, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(s.id, s.source, s.side, s.entry, s.stop, s.tp1, s.status, s.filled_at, s.opened_at);
const addBars = (raw, m1) => { const ins = raw.prepare("INSERT OR REPLACE INTO ledger_bars_1m (minute_ms, o, h, l, c) VALUES (?, ?, ?, ?, ?)"); for (const b of m1) ins.run(b.t, b.o, b.h, b.l, b.c); };

test("LA-2 the runner: closed decision signals in, R-only rows with source ledger out; the overlapping one flagged and out of the gate", async () => {
  const { raw, DB, sqls } = harness();
  addBars(raw, m1Of(Array.from({ length: 20 }, () => [100.6, 99.4, 100]), T0 - 100 * M1));
  addBars(raw, m1Of(BE_PATH));
  for (const i of [1, 2, 3, 4]) addSignal(raw, signal(i));
  addSignal(raw, signal(5, { status: "cancelled", filled_at: null }));
  addSignal(raw, signal(6, { source: "manual" }));
  // a live entry took decision 2 (keyed)
  raw.prepare("INSERT INTO omega_intents (id, kind, payload, status) VALUES ('open:2', 'place_limit', ?, 'done')").run(JSON.stringify({ side: "BUY", decision_key: KEY(2), signal_issued_ms: T0 }));
  const env = { DB, AL_INTEGRATION: "pm_shadow=record" };
  const now = T0 + 10 * M5;
  const r1 = await runAlPmLedgerArm(env, { now });
  assert.deepEqual([r1.status, r1.trades, r1.overlaps], ["recorded", AL_PM_LEDGER_PER_RUN, 1]);
  assert.equal((await runAlPmLedgerArm(env, { now })).trades, 1);
  assert.equal((await runAlPmLedgerArm(env, { now })).status, "idle", "the cancelled and the manual signals never count");
  const rows = raw.prepare("SELECT * FROM al_pm_shadow ORDER BY ticket, family").all().map((x) => ({ ...x }));
  assert.ok(rows.every((x) => x.source === "ledger" && x.ticket <= -1_000_000_001), "the ledger range only");
  const seq = (i) => raw.prepare("SELECT rowid AS s FROM signal_ledger WHERE id = ?").get(signal(i).id).s;
  assert.ok(rows.filter((x) => x.ticket === sourceTicket("ledger", seq(2))).every((x) => x.overlaps_live === 1));
  assert.ok(rows.filter((x) => x.ticket !== sourceTicket("ledger", seq(2))).every((x) => x.overlaps_live === 0));
  const be = rows.find((x) => x.ticket === sourceTicket("ledger", seq(1)) && x.family === "be_1r");
  assert.deepEqual([be.actual_r, be.cf_r, be.delta_r, be.reason], [-1, 0, 1, "acted"]);
  // writes: only al_pm_shadow; the ledger, the intents and the bars are only read
  for (const s of sqls.filter((x) => !/^\s*SELECT/i.test(x))) assert.match(s, /\b(al_pm_shadow|al_pm_shadow_ctx|al_pm_shadow_at|al_pm_bar_ctx|al_pm_shadow_source)\b/, s);
  assert.ok(sqls.filter((s) => /signal_ledger|omega_intents|ledger_bars_1m/.test(s)).every((s) => /^\s*SELECT/i.test(s)));
  // the view: the ledger block counts the 3 non-overlapping trades; the overlapping one is kept and counted apart
  const v = await readAlPmShadowSummary(env, { now });
  assert.equal(v.by_source.ledger.families.be_1r.n, 3);
  assert.equal(v.by_source.ledger.gate.families.be_1r.n_acted, 3);
  assert.equal(v.by_source.ledger.overlaps_live, 1, "one overlapping trade, kept and counted apart");
  assert.equal(v.families.be_1r.n, 0, "the live arm is untouched");
  assert.equal(v.pooled.families.be_1r.reason, "fewer_than_10_acted");
  assert.deepEqual(v.by_source.ledger.skipped, { no_ctx: 3 * AL_PM_CTX_FAMILIES.length }, "no per-bar log in this window");
});

test("LA-3 off reads nothing; the module writes no other table and commands nothing", async () => {
  const DB = new Proxy({}, { get: () => { throw new Error("no DB access when off"); } });
  for (const v of [undefined, "", "pm_shadow=off"]) assert.deepEqual(await runAlPmLedgerArm({ DB, AL_INTEGRATION: v }), { status: "off" });
  const src = readFileSync(new URL("../src/al-pm-ledger-arm.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /(INSERT|UPDATE|DELETE)[^"`]*\b(signal_ledger|ledger_bars_1m|omega_|al_pm_bar_ctx)/i);
  for (const word of ["planIntents", "omega-engine.mjs", "omega-broker.mjs", "sendOmegaTelegram", "writeSettings"]) assert.ok(!src.includes(word), word);
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(view, /const ledgerArm = await runAlPmLedgerArm\(env, \{ now \}\);/);
});
