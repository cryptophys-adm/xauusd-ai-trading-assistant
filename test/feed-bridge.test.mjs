// F1: the data-only feed bridge (src/feed-bridge.mjs) and its corpus (src/corpus-oracle.mjs ingestFeedCorpus,
// readCorpusBars preferFeed). No network: an in-memory SQLite D1.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, createHash } from "node:crypto";
import { feedSync, setFeedConnection, clearFeedConnection, feedOverview, feedStateFrom, resetFeedSchemaForTests, sameServerFolded, FEED_REFUSAL_CODES } from "../src/feed-bridge.mjs";
import { readCorpusBars, resetCorpusSchemaCacheForTests, FEED_FRESH_MS } from "../src/corpus-oracle.mjs";
import { bridgeSync, resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";
import { buildEnvelope } from "../workers/xauusd-omega/public/omega-crypto.js";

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
const kv = () => { const m = new Map(); return { map: m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
function env() { resetFeedSchemaForTests(); resetCorpusSchemaCacheForTests(); resetOmegaBrokerSchemaForTests(); return { DB: d1(), SIGNAL_CACHE: kv(), CORPUS_ORACLE_MODE: "shadow", OMEGA_ENGINE_ENABLED: "true" }; }

const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);
const NOW = Date.parse("2026-11-27T04:00:00Z");
const MIN = 60_000;
const FEED_STATE = {
  connected: true, server: "FeedBroker-Demo", symbol: { name: "XAUUSD", bid: 3600.1, ask: 3600.3, digits: 2, contract_size: 0.1, currency_profit: "USD" },
  // A feed terminal may report an account and positions: none of it is kept or acted on.
  account: { balance: 1000, equity: 1000, login: 5550123 }, positions: [{ ticket: 1, side: "BUY", volume: 1 }], deals: [{ deal_ticket: 9 }]
};
const bars = (fromMs, n, base = 3600) => Array.from({ length: n }, (_, i) => [fromMs + i * MIN, base + i, base + i + 1, base + i - 1, base + i + 0.5, 10, 20]);
const corpusOf = (server, symbol, fromMs, n) => ({ timeframe: "M1", server, symbol, bars: bars(fromMs, n) });

test("FB-1. a feed sync stores the key and a stripped state, and its answer never carries intents", async () => {
  const e = env();
  const r = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, bridgeVersion: "1.8.0" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.role, "feed");
  assert.equal("intents" in r, false, "a feed cannot be told to trade");
  assert.equal(r.connection, null, "no login stored yet");
  const row = e.DB.raw.prepare("SELECT state FROM omega_feed_bridges WHERE bridge_id = 'oanda'").get();
  const st = JSON.parse(row.state);
  assert.deepEqual(Object.keys(st).sort(), ["connected", "received_ms", "server", "symbol", "terminal_error"]);
  assert.equal(JSON.stringify(st).includes("5550123"), false, "no login number");
  assert.equal(JSON.stringify(st).includes("balance"), false, "no account amounts");
  assert.deepEqual([st.symbol.contract_size, st.symbol.currency_profit], [0.1, "USD"], "the contract is recorded, never checked (a feed's lot size does not matter)");
  // The executor's own tables are not touched by a feed (they need not even exist).
  const tables = e.DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('omega_bridge', 'omega_connection', 'omega_intents')").all();
  assert.deepEqual(tables, []);
  assert.equal((await feedSync(e, { bridgeId: "Bad Id!", state: FEED_STATE, publicKey: SPKI, kid: KID })).ok, false);
  assert.equal((await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: "nothex" })).ok, false);
  assert.deepEqual(feedStateFrom(null), null);
});

test("FB-2. the feed's login: sealed to its own key, checked per bridge, returned only to that key", async () => {
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  assert.equal((await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "o" })).error, "feed_bridge_not_seen");
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  assert.equal((await setFeedConnection(e, { bridgeId: "oanda", envelope: { ...envl, kid: "f".repeat(16) }, server: "FeedBroker-Demo", actor: "o" })).error, "kid_mismatch");
  assert.match((await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "<script>", actor: "o" })).error, /server/);
  const ok = await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  assert.deepEqual([ok.ok, ok.version, ok.status], [true, 1, "stored"]);
  const r = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW + 1000 });
  assert.deepEqual(r.connection, { version: 1, server: "FeedBroker-Demo", envelope: envl });
  // A bridge reinstalled with another key gets no login until it is set again.
  const r2 = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: "a".repeat(16) }, { now: NOW + 2000 });
  assert.equal(r2.connection, null);
  assert.equal(r2.connection_status, "stored", "a key mismatch is not a disconnect (bridge 1.8.5 clears nothing)");
  // Another feed id never sees this one's login.
  assert.equal((await feedSync(e, { bridgeId: "other", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW })).connection, null);
  assert.equal((await clearFeedConnection(e, { bridgeId: "oanda", actor: "owner", reason: "" })).ok, false, "a reason is required");
  const cleared = await clearFeedConnection(e, { bridgeId: "oanda", actor: "owner", reason: "rotate" }, { now: NOW + 3000 });
  assert.deepEqual([cleared.ok, cleared.version, cleared.status], [true, 2, "cleared"]);
  // Bridge 1.8.5 reads the disconnect from connection_status with the newer connection_version.
  const r3 = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW + 3500 });
  assert.deepEqual([r3.connection, r3.connection_version, r3.connection_status], [null, 2, "cleared"]);
  const view = await feedOverview(e, { now: NOW + 3000 });
  assert.equal(view.length, 2);
  const oanda = view.find((f) => f.bridge_id === "oanda");
  assert.deepEqual([oanda.role, oanda.fresh, oanda.server, oanda.connection.status], ["feed", true, "FeedBroker-Demo", "cleared"]);
  assert.equal(JSON.stringify(view).includes("envelope"), false, "the overview never carries the sealed login");
});

test("FB-3. the feed's bars: its own source, marked a feed; refused without its login, on another server or on the executor's", async () => {
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  const from = NOW - 10 * MIN;
  const noLogin = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", from, 5) }, { now: NOW });
  assert.equal(noLogin.corpus_error, "no_feed_connection");
  await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  const wrong = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("Elsewhere-Live", "XAUUSD", from, 5) }, { now: NOW });
  assert.equal(wrong.corpus_error, "broker_mismatch");
  const ok = await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", from, 5) }, { now: NOW });
  assert.equal(ok.corpus_cursor_ms, from + 4 * MIN);
  assert.deepEqual(e.DB.raw.prepare("SELECT source, bridge_id FROM corpus_feeds").all().map((r) => ({ ...r })), [{ source: "mt5:feedbroker-demo:XAUUSD", bridge_id: "oanda" }]);
  // Another feed id may not write into this feed's source.
  await feedSync(e, { bridgeId: "other", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  await setFeedConnection(e, { bridgeId: "other", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  assert.equal((await feedSync(e, { bridgeId: "other", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", from, 6) }, { now: NOW })).corpus_error, "source_of_another_feed");
  // A feed on the executor's own server is refused (it would be no independent source).
  e.DB.raw.exec("CREATE TABLE IF NOT EXISTS omega_connection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, status TEXT NOT NULL, server TEXT, kid TEXT, envelope TEXT, updated_by TEXT, updated_ms INTEGER)");
  e.DB.raw.exec("INSERT OR REPLACE INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'FeedBroker-Demo')");
  assert.equal((await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", from, 6) }, { now: NOW })).corpus_error, "feed_on_executor_server");
  // The same broker on another server name ("FeedBroker-Live" beside the executor's "FeedBroker-Demo") is refused too.
  e.DB.raw.exec("UPDATE omega_connection SET server = 'FeedBroker-Live' WHERE id = 1");
  assert.equal((await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", from, 6) }, { now: NOW })).corpus_error, "feed_on_executor_server");
});

test("FB-4. the MT5 fallback prefers a fresh feed; every other reader, and a stale feed, gets the executor's own bars", async () => {
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  // The executor's own corpus source (as the executor's ingest stores it).
  await readCorpusBars(e, {}); // creates the corpus schema
  e.DB.raw.exec(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES ('mt5:execbroker-mt5:GOLD', 'ExecBroker-MT5', 'GOLD', 1, ${NOW - 2 * MIN}, 1, 0, NULL, ${NOW})`);
  e.DB.raw.exec(`INSERT INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES ('mt5:execbroker-mt5:GOLD', ${NOW - 2 * MIN}, 1, 2, 0.5, 1.5, 1, 1, 1, ${NOW})`);
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", NOW - 5 * MIN, 4) }, { now: NOW + 1000 });
  const fallback = await readCorpusBars(e, { preferFeed: true, now: NOW + 1000 });
  assert.equal(fallback.source, "mt5:feedbroker-demo:XAUUSD", "the fallback reads the fresh feed");
  const exec = await readCorpusBars(e, {});
  assert.equal(exec.source, "mt5:execbroker-mt5:GOLD", "the ladder, the gates and the basis read the executor's own source, never a feed");
  const stale = await readCorpusBars(e, { preferFeed: true, now: NOW + FEED_FRESH_MS + 5 * MIN });
  assert.equal(stale.source, "mt5:execbroker-mt5:GOLD", "a stale feed falls back to the executor's bars");
});

test("FB-5. the executor's bridge sync is unchanged by a feed's rows", async () => {
  const e = env();
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  const r = await bridgeSync(e, { state: { connected: true, server: "ExecBroker-MT5", received_ms: NOW - 1000, account: { currency: "USD", balance: 1, equity: 1 }, symbol: { name: "GOLD" }, positions: [] }, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.0" }, { now: NOW, signal: null });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.intents), "the executor still gets its intents list");
  const b = e.DB.raw.prepare("SELECT kid FROM omega_bridge WHERE id = 1").get();
  assert.equal(b.kid, KID);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM omega_feed_bridges").get().n, 1, "the feed row stays its own");
});

test("FB4-hotfix: a sync without new bars still answers the open hole; an ingest failure is logged, never swallowed", async () => {
  const { backfillFloor } = await import("../src/corpus-oracle.mjs");
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  const T0 = NOW + 2 * MIN;
  const base = { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID };
  await feedSync(e, { ...base, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", T0 - 12 * 3_600_000, 5) }, { now: T0 });
  const opened = await feedSync(e, { ...base, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", T0 - 5 * MIN, 5) }, { now: T0 });
  assert.equal(opened.corpus_backfill_from_ms, backfillFloor(T0), "the outage opened a hole at the floor");
  const between = await feedSync(e, base, { now: T0 + 30_000 });
  assert.equal(between.corpus_backfill_from_ms, opened.corpus_backfill_from_ms, "no corpus this sync: the same hole, not null (the bridge keeps its walk)");
  // An ingest that throws is logged with its message (no bar, server or login) and still answers the hole.
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  const broken = { ...e, DB: { ...e.DB, prepare: (sql) => (/INSERT OR IGNORE INTO corpus_bars/.test(sql) ? { bind: () => ({ run: async () => { throw new Error("D1 limit"); } }) } : e.DB.prepare(sql)) } };
  let failed;
  try { failed = await feedSync(broken, { ...base, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", T0, 1) }, { now: T0 + 60_000 }); } finally { console.error = orig; }
  assert.ok(errors.some((x) => x.startsWith("feed_corpus_ingest_failed") && x.includes("D1 limit")), errors.join("|"));
  assert.doesNotMatch(errors.join("|"), /FeedBroker|password|"login"/i);
  assert.equal(failed.corpus_backfill_from_ms, opened.corpus_backfill_from_ms);
});

test("FB3-1. a login whose server differs only in letter case or spaces from the one the terminal authorized on is refused, never rewritten", async () => {
  assert.equal(sameServerFolded("FeedBroker-Demo", "feedbroker-demo"), true);
  assert.equal(sameServerFolded("FeedBroker-Demo", "Feed Broker-Demo"), true);
  assert.equal(sameServerFolded("FeedBroker-Demo", "FeedBroker-Live"), false);
  assert.equal(sameServerFolded("", ""), false);
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  for (const typo of ["feedbroker-demo", "FEEDBROKER-DEMO", "Feed Broker-Demo"]) {
    const r = await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: typo, actor: "owner" }, { now: NOW });
    assert.deepEqual(r, { ok: false, error: "server_case_mismatch" }, typo);
  }
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM omega_feed_connections").get().n, 0, "nothing stored, nothing rewritten");
  const ok = await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  assert.equal(ok.ok, true, "the exact spelling is stored");
  // Another server altogether (a broker change) is not a case variant: stored.
  assert.equal((await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "OtherBroker-Live", actor: "owner" }, { now: NOW })).ok, true);
});

test("FB3-2. the reference is what the terminal authorized on: a corrected login replaces a mistyped stored one", async () => {
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  // The mistyped login (v1) was stored before the guard; its terminal never connected and reports the typo.
  const typoState = { ...FEED_STATE, connected: false, server: "feedbroker-demo" };
  await feedSync(e, { bridgeId: "oanda", state: typoState, publicKey: SPKI, kid: KID }, { now: NOW });
  e.DB.raw.exec("INSERT INTO omega_feed_connections (bridge_id, version, status, server, kid, envelope, updated_by, updated_ms) VALUES ('oanda', 1, 'stored', 'feedbroker-demo', NULL, NULL, 'owner', 0)");
  const fixed = await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  assert.equal(fixed.ok, true, "neither the stored typo nor a disconnected terminal's report is a reference");
  // Once bars were stored under the right name, that name is a reference even while the terminal is disconnected.
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "XAUUSD", NOW - 10 * MIN, 5) }, { now: NOW });
  await feedSync(e, { bridgeId: "oanda", state: { ...FEED_STATE, connected: false }, publicKey: SPKI, kid: KID }, { now: NOW + MIN });
  assert.equal((await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FEEDBROKER-DEMO", actor: "owner" }, { now: NOW + MIN })).error, "server_case_mismatch");
});

test("FB3-3. the last ingest refusal is recorded per lane (code, first and last time, count), never a server; no bars sent is not a refusal", async () => {
  const e = env();
  const envl = await buildEnvelope(SPKI, KID, { server: "FeedBroker-Demo", login: "1", password: "x" });
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  const rows = () => e.DB.raw.prepare("SELECT bridge_id, lane, code, first_ms, last_ms, count FROM omega_feed_refusals ORDER BY lane").all().map((r) => ({ ...r }));
  assert.deepEqual(rows(), [], "a sync without bars records nothing");
  await setFeedConnection(e, { bridgeId: "oanda", envelope: envl, server: "FeedBroker-Demo", actor: "owner" }, { now: NOW });
  // The terminal reports another server than the stored login: refused at ingest (the compare stays exact).
  const other = { ...FEED_STATE, server: "Elsewhere-Live" };
  for (let i = 0; i < 3; i++) {
    const r = await feedSync(e, { bridgeId: "oanda", state: other, publicKey: SPKI, kid: KID, corpus: corpusOf("Elsewhere-Live", "XAUUSD", NOW - 10 * MIN, 5) }, { now: NOW + i * MIN });
    assert.equal(r.corpus_error, "broker_mismatch");
  }
  assert.deepEqual(rows(), [{ bridge_id: "oanda", lane: "gold", code: "broker_mismatch", first_ms: NOW, last_ms: NOW + 2 * MIN, count: 3 }]);
  // A case difference at ingest is still a mismatch: the compare is exact.
  const cased = await feedSync(e, { bridgeId: "oanda", state: { ...FEED_STATE, server: "feedbroker-demo" }, publicKey: SPKI, kid: KID, corpus: corpusOf("feedbroker-demo", "XAUUSD", NOW - 10 * MIN, 5) }, { now: NOW + 3 * MIN });
  assert.equal(cased.corpus_error, "broker_mismatch");
  // Another code starts a new run.
  await feedSync(e, { bridgeId: "oanda", state: FEED_STATE, publicKey: SPKI, kid: KID, corpus: corpusOf("FeedBroker-Demo", "GOLD", NOW - 10 * MIN, 5) }, { now: NOW + 4 * MIN });
  assert.deepEqual(rows()[0], { bridge_id: "oanda", lane: "gold", code: "pair_mismatch", first_ms: NOW + 4 * MIN, last_ms: NOW + 4 * MIN, count: 1 });
  assert.equal(JSON.stringify(rows()).toLowerCase().includes("broker-"), false, "no server text is recorded");
  assert.equal(FEED_REFUSAL_CODES.has("no_corpus"), false);
  assert.equal(FEED_REFUSAL_CODES.has("no_corpus_macro"), false);
});
