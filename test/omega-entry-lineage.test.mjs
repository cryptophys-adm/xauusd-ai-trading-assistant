import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash, generateKeyPairSync } from "node:crypto";
import { decisionKeyFromIssuedMs, entryDecisionKeySql, M15_MS } from "../src/decision-key.mjs";
import { bridgeSync, writeSettings, resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";
import { resetLimitCouncilSchemaForTests } from "../src/limit-council.mjs";
import { softenedTrades, vetoSoftenedTag, resetVetoTagMemoForTests } from "../src/agent-veto.mjs";
import { roomWaivedTrades, roomWaivedTag, resetRoomWaivedTagMemoForTests } from "../src/room-waive.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);

const BAR_OPEN = Date.parse("2026-11-30T08:00:00Z");
const ISSUED = BAR_OPEN + M15_MS;
const NOW = ISSUED + 60_000;
const DEC_KEY = `OANDA:XAUUSD:15:${BAR_OPEN}`;
const NEXT_BAR_KEY = `OANDA:XAUUSD:15:${ISSUED}`;

const STATE = {
  connected: true, server: "TestServer", received_ms: NOW - 1000,
  executor: { name: "OmegaExecutor", version: "1.22", auto_break_even: false, trailing_stop: false },
  account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", leverage: 500, margin_free: 10_000, balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 3653.8, ask: 3654.0, spread_points: 20, trade_mode: "full", margin_per_lot: 800, freeze_level_points: 0 },
  positions: [], orders: []
};

test("EL1 decisionKeyFromIssuedMs & entryDecisionKeySql apply -900_000 ms offset consistently", () => {
  assert.equal(decisionKeyFromIssuedMs(ISSUED), DEC_KEY);
  assert.equal(decisionKeyFromIssuedMs(String(ISSUED)), DEC_KEY);
  assert.equal(decisionKeyFromIssuedMs(M15_MS), null);
  assert.equal(decisionKeyFromIssuedMs(null), null);
  assert.match(entryDecisionKeySql("i.payload"), /- 900000/);

  const db = d1();
  db.raw.exec("CREATE TABLE omega_intents (id TEXT PRIMARY KEY, kind TEXT, payload TEXT, status TEXT, created_ms INT, updated_ms INT);");
  db.raw.exec("CREATE TABLE signal_ledger (candle_key TEXT, omega_status TEXT, r_omega REAL);");
  db.raw.prepare("INSERT INTO omega_intents VALUES (?, 'open', ?, 'done', ?, ?)").run(`open:${ISSUED}:S`, JSON.stringify({ signal_issued_ms: ISSUED }), NOW, NOW);
  db.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'closed', 1.5)").run(DEC_KEY);
  db.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'closed', -9.9)").run(NEXT_BAR_KEY);
  const row = db.raw.prepare(`SELECT l.candle_key, l.r_omega FROM omega_intents i JOIN signal_ledger l ON l.candle_key = ${entryDecisionKeySql("i.payload")}`).get();
  assert.deepEqual([row.candle_key, row.r_omega], [DEC_KEY, 1.5]);
});

test("EL2 bridgeSync stamps decision_key on open intents and joins tags against bar_open_ms (not +15m bar)", async () => {
  resetOmegaBrokerSchemaForTests(); resetLimitCouncilSchemaForTests();
  resetVetoTagMemoForTests(); resetRoomWaivedTagMemoForTests();
  const db = d1(), store = kv();
  const e = { DB: db, SIGNAL_CACHE: store, OMEGA_ENGINE_ENABLED: "true" };
  await bridgeSync(e, { state: STATE, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW,
    signal: { side: "NONE" }
  });
  db.raw.exec("CREATE TABLE IF NOT EXISTS engine_decisions (decision_key TEXT PRIMARY KEY, decision_json TEXT)");
  const vetoTag = { rule: "A6", old_detail: "opposing agents" };
  const roomTag = { corridor: { k: 2, width_atr: 0.5, words: "tight" }, broke_at: "2026-11-30T08:15:00Z", trend: -0.3 };
  db.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?)").run(DEC_KEY, JSON.stringify({ stance: "SELL", veto_softened: vetoTag, room_waived: roomTag }));
  db.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?)").run(NEXT_BAR_KEY, JSON.stringify({ stance: "BUY" }));
  await writeSettings(e, { body: { enabled: true, entry_order: "market" }, actor: "owner" }, { now: NOW });

  const signal = {
    signal_id: DEC_KEY, side: "SELL", action: "ENTER_MARKET",
    entry: 3654, stop: 3664, tp1: 3634, issued_ms: ISSUED, decided_ms: NOW - 10_000, expires_ms: ISSUED + M15_MS,
    blackout: false, kill: false, paused: false, trade_agent: "zone_pullback",
    feed_basis: 0, feed_basis_known: true
  };
  await bridgeSync(e, { state: { ...STATE, received_ms: NOW + 9_000 }, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW + 10_000, signal
  });

  const saved = db.raw.prepare("SELECT id, kind, payload FROM omega_intents WHERE kind = 'open'").get();
  assert.ok(saved);
  const p = JSON.parse(saved.payload);
  assert.equal(p.decision_key, DEC_KEY);
  assert.deepEqual(p.veto_softened, vetoTag);
  assert.deepEqual(p.room_waived, roomTag);

  // Also verify softenedTrades / roomWaivedTrades resolve DEC_KEY via -900_000 and ignore NEXT_BAR_KEY.
  db.raw.exec("CREATE TABLE IF NOT EXISTS signal_ledger (candle_key TEXT, omega_status TEXT, r_omega REAL)");
  db.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'closed', 2.2)").run(DEC_KEY);
  db.raw.prepare("INSERT INTO signal_ledger VALUES (?, 'closed', -5.0)").run(NEXT_BAR_KEY);
  assert.deepEqual((await softenedTrades(db)).map((x) => [x.key, x.r]), [[DEC_KEY, 2.2]]);
  assert.deepEqual((await roomWaivedTrades(db)).map((x) => [x.key, x.r]), [[DEC_KEY, 2.2]]);
  assert.deepEqual(await vetoSoftenedTag(db, p), vetoTag);
  assert.deepEqual(await roomWaivedTag(db, p), roomTag);
});

test("EL3 bridgeSync records distinct omega_events plan rows when consecutive no_side syncs differ in decision_key or awaiting_reason", async () => {
  resetOmegaBrokerSchemaForTests(); resetLimitCouncilSchemaForTests();
  const db = d1(), store = kv();
  const e = { DB: db, SIGNAL_CACHE: store, OMEGA_ENGINE_ENABLED: "true" };
  await bridgeSync(e, { state: STATE, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW - 10_000,
    signal: { side: "NONE" }
  });
  const ws = await writeSettings(e, { body: { enabled: true, entry_order: "council" }, actor: "owner" }, { now: NOW - 5_000 });
  assert.equal(ws.ok, true);
  // Seed last plan note to "no_side" via sync without awaiting_* first:
  db.raw.prepare("DELETE FROM omega_events WHERE action = 'plan'").run();

  await bridgeSync(e, { state: STATE, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW,
    signal: { side: "NONE" }
  });
  await bridgeSync(e, { state: { ...STATE, received_ms: NOW + 9_000 }, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW + 10_000,
    signal: {
      side: "NONE",
      awaiting_signal_id: DEC_KEY,
      awaiting_side: "SELL",
      awaiting_reason: "waiting for a broker 5m Prophet sell confirmation (3 bars after the decision)"
    }
  });
  await bridgeSync(e, { state: { ...STATE, received_ms: NOW + 19_000 }, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, {
    now: NOW + 20_000,
    signal: {
      side: "NONE",
      awaiting_signal_id: DEC_KEY,
      awaiting_side: "SELL",
      awaiting_reason: "strategy_disarmed"
    }
  });

  const rows = db.raw.prepare("SELECT detail FROM omega_events WHERE action = 'plan' ORDER BY id ASC").all().map((r) => JSON.parse(r.detail));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].notes, "no_side");
  assert.equal(rows[0].decision_key, undefined);
  assert.equal(rows[1].notes, "no_side");
  assert.equal(rows[1].decision_key, DEC_KEY);
  assert.equal(rows[1].awaiting_side, "SELL");
  assert.match(rows[1].awaiting_reason, /broker 5m Prophet/);
  assert.equal(rows[2].notes, "no_side");
  assert.equal(rows[2].decision_key, DEC_KEY);
  assert.equal(rows[2].awaiting_reason, "strategy_disarmed");
});
