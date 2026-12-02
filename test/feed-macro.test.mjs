// TV-exit #1 (the owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"; the orchestrator's plan #1):
// the feed bridge's macro M1 bars (corpus_macro.json, OmegaFeed 1.01+, bridge 1.8.1+) as the feed's own macro sources,
// the cursors the bridge waits for, readMacroBars preferring a fresh feed, and the feed's 30-day retention.
// No network: an in-memory SQLite D1.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, createHash } from "node:crypto";
import { feedSync, setFeedConnection, feedOverview, resetFeedSchemaForTests } from "../src/feed-bridge.mjs";
import { readMacroBars, readCorpusBars, ingestCorpus, ingestFeedCorpusMacro, validateFeedCorpusMacro, validateCorpusMacro, capMacroSeries, resetCorpusSchemaCacheForTests, FEED_FRESH_MS, FEED_KEEP_MS, CORPUS_KEEP_MS, FEED_MACRO_BARS_PER_SYNC, CORPUS_MAX_BARS_PER_SYNC } from "../src/corpus-oracle.mjs";
import { resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";
import { buildEnvelope } from "../workers/xauusd-omega/public/omega-crypto.js";

// `queries` counts what D1 counts against its per-invocation limit: each run/first/all, and a batch as one.
function d1() {
  const db = new DatabaseSync(":memory:");
  const api = {
    raw: db,
    queries: 0,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        exec() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async run() { api.queries += 1; return stmt.exec(); },
        async first() { api.queries += 1; return db.prepare(sql).get(...params) ?? null; },
        async all() { api.queries += 1; return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    },
    async batch(stmts) { api.queries += 1; return stmts.map((st) => st.exec()); }
  };
  return api;
}
function env() { resetFeedSchemaForTests(); resetCorpusSchemaCacheForTests(); resetOmegaBrokerSchemaForTests(); return { DB: d1(), CORPUS_ORACLE_MODE: "shadow", OMEGA_ENGINE_ENABLED: "true" }; }

const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);
const NOW = Date.parse("2026-11-27T04:00:00Z");
const MIN = 60_000;
const SERVER = "FeedBroker-Demo";
const STATE = { connected: true, server: SERVER, symbol: { name: "XAUUSD", bid: 3600.1, ask: 3600.3, digits: 2 } };
const series = (base, fromMs, n, px = 1.1) => ({ base, symbol: `${base}.sml`, bars: Array.from({ length: n }, (_, i) => [fromMs + i * MIN, px, px + 0.001, px - 0.001, px + 0.0005, 10, 2]) });
const macroOf = (server, list) => ({ server, series: list });
const gold = (fromMs, n) => ({ timeframe: "M1", server: SERVER, symbol: "XAUUSD", bars: Array.from({ length: n }, (_, i) => [fromMs + i * MIN, 3600, 3601, 3599, 3600.5, 10, 20]) });
const sync = (e, extra = {}, now = NOW) => feedSync(e, { bridgeId: "oanda", state: STATE, publicKey: SPKI, kid: KID, bridgeVersion: "1.8.5", ...extra }, { now });
async function connected(e, bridgeId = "oanda") {
  await feedSync(e, { bridgeId, state: STATE, publicKey: SPKI, kid: KID }, { now: NOW });
  await setFeedConnection(e, { bridgeId, envelope: await buildEnvelope(SPKI, KID, { server: SERVER, login: "1", password: "x" }), server: SERVER, actor: "owner" }, { now: NOW });
}
const rows = (e, sql) => e.DB.raw.prepare(sql).all().map((r) => ({ ...r }));

test("FM-1. the cursors the bridge waits for: none without a stored login or on the executor's broker; an empty object before the first bar", async () => {
  const e = env();
  const first = await sync(e);
  assert.equal("corpus_macro_cursors" in first, false, "no login stored: the feed sends no macro bars");
  assert.equal("corpus_macro_error" in first, false, "no error without macro bars sent");
  await connected(e);
  assert.deepEqual((await sync(e)).corpus_macro_cursors, {}, "eligible, nothing stored yet: the feed sends all its bars");
  const other = await sync(e, { state: { ...STATE, server: "Elsewhere-Live" } });
  assert.equal("corpus_macro_cursors" in other, false, "the terminal on another server than its login");
  assert.equal("corpus_macro_cursors" in await sync(e, {}, NOW), true);
  assert.equal("corpus_macro_cursors" in await feedSync({ ...e, CORPUS_ORACLE_MODE: "off" }, { bridgeId: "oanda", state: STATE, publicKey: SPKI, kid: KID }, { now: NOW }), false, "the corpus off");
  e.DB.raw.exec("CREATE TABLE IF NOT EXISTS omega_connection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, status TEXT NOT NULL, server TEXT, kid TEXT, envelope TEXT, updated_by TEXT, updated_ms INTEGER)");
  e.DB.raw.exec("INSERT OR REPLACE INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'FeedBroker-Live')");
  const onExec = await sync(e, { corpusMacro: macroOf(SERVER, [series("XAGUSD", NOW - 10 * MIN, 3, 50)]) });
  assert.equal("corpus_macro_cursors" in onExec, false, "a feed on the executor's broker is no independent source");
  assert.equal(onExec.corpus_macro_error, "feed_on_executor_server");
  assert.equal(rows(e, "SELECT COUNT(*) AS n FROM corpus_bars WHERE source LIKE 'mt5macro:%'")[0].n, 0);
});

test("FM-2. the feed's macro bars: its own mt5macro sources, marked its own, the listed bases only; the cursors move per base", async () => {
  const e = env();
  await connected(e);
  const from = NOW - 30 * MIN;
  const r = await sync(e, { corpus: gold(from, 5), corpusMacro: macroOf(SERVER, [series("XAGUSD", from, 5, 50), series("USOIL", from, 3, 70), series("BTCUSD", from, 3), series("xagusd", from, 2)]) });
  assert.equal(r.ok, true);
  assert.equal("intents" in r, false, "a feed is never told to trade");
  assert.deepEqual(r.corpus_macro_cursors, { XAGUSD: from + 4 * MIN, USOIL: from + 2 * MIN });
  assert.deepEqual(rows(e, "SELECT source, bridge_id FROM corpus_feeds ORDER BY source"), [
    { source: "mt5:feedbroker-demo:XAUUSD", bridge_id: "oanda" },
    { source: "mt5macro:feedbroker-demo:USOIL", bridge_id: "oanda" },
    { source: "mt5macro:feedbroker-demo:XAGUSD", bridge_id: "oanda" }
  ]);
  assert.deepEqual(rows(e, "SELECT source, symbol, stored FROM corpus_sources WHERE source LIKE 'mt5macro:%' ORDER BY source"), [
    { source: "mt5macro:feedbroker-demo:USOIL", symbol: "USOIL.sml", stored: 3 },
    { source: "mt5macro:feedbroker-demo:XAGUSD", symbol: "XAGUSD.sml", stored: 5 }
  ]);
  // The next minute: only the newer bars, the cursor moves; a re-sent bar is not stored twice.
  const next = await sync(e, { corpusMacro: macroOf(SERVER, [series("XAGUSD", from + 4 * MIN, 3, 50)]) }, NOW + 1000);
  assert.deepEqual(next.corpus_macro_cursors, { XAGUSD: from + 6 * MIN, USOIL: from + 2 * MIN });
  assert.equal(rows(e, "SELECT stored FROM corpus_sources WHERE source = 'mt5macro:feedbroker-demo:XAGUSD'")[0].stored, 7);
  // Without macro bars the same cursors are answered (the bridge sends only after them).
  assert.deepEqual((await sync(e, {}, NOW + 2000)).corpus_macro_cursors, next.corpus_macro_cursors);
  // A file from another server than the feed's login: refused, nothing stored, the cursors still answered.
  const wrong = await sync(e, { corpusMacro: macroOf("Elsewhere-Live", [series("EURUSD", from, 3)]) }, NOW + 3000);
  assert.equal(wrong.corpus_macro_error, "broker_mismatch");
  assert.deepEqual(wrong.corpus_macro_cursors, next.corpus_macro_cursors);
  assert.equal(validateFeedCorpusMacro(macroOf(SERVER, []), { connection: null, state: STATE, now: NOW }).error, "no_feed_connection");
});

test("FM-3. a source the executor owns, or another feed's, is never written; the feed's gold staleness ignores its macro sources", async () => {
  const e = env();
  await connected(e);
  await connected(e, "other");
  const from = NOW - 20 * MIN;
  await readCorpusBars(e, {}); // the corpus schema
  // An executor-owned macro source on the same server string (stored without the feed mark).
  e.DB.raw.exec(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES ('mt5macro:feedbroker-demo:EURUSD', '${SERVER}', 'EURUSD', 1, ${from}, 1, 0, NULL, ${NOW})`);
  const r = await sync(e, { corpusMacro: macroOf(SERVER, [series("EURUSD", from, 3), series("USDJPY", from, 3, 150)]) });
  assert.deepEqual(r.corpus_macro_cursors, { USDJPY: from + 2 * MIN }, "the executor's EURUSD is not this feed's");
  assert.equal(rows(e, "SELECT COUNT(*) AS n FROM corpus_bars WHERE source = 'mt5macro:feedbroker-demo:EURUSD'")[0].n, 0);
  const another = await feedSync(e, { bridgeId: "other", state: STATE, publicKey: SPKI, kid: KID, corpusMacro: macroOf(SERVER, [series("USDJPY", from + 3 * MIN, 2, 150)]) }, { now: NOW });
  assert.deepEqual(another.corpus_macro_cursors, {}, "another feed may not write into this feed's USDJPY");
  assert.equal(rows(e, "SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = 'mt5macro:feedbroker-demo:USDJPY'")[0].t, from + 2 * MIN);
  // The feed's gold stopped 20 minutes ago, its macro is fresh: the Omega page still shows the gold's age.
  await sync(e, { corpus: gold(from, 1) });
  await sync(e, { corpusMacro: macroOf(SERVER, [series("USDJPY", NOW - 2 * MIN, 1, 150)]) });
  const view = (await feedOverview(e, { now: NOW })).find((f) => f.bridge_id === "oanda");
  assert.equal(view.last_bar_age_ms, NOW - from, "the gold bar's age, not the macro bar's");
});

test("FM-4. readMacroBars prefers a fresh feed source; a stale feed falls back to the source updated last", async () => {
  const e = env();
  await connected(e);
  await readCorpusBars(e, {});
  // The executor's macro source on its own broker, updated later than the feed's.
  e.DB.raw.exec(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES ('mt5macro:execbroker-mt5:XAGUSD', 'ExecBroker-MT5', 'XAGUSD', 1, ${NOW - 2 * MIN}, 1, 0, NULL, ${NOW + 5000})`);
  e.DB.raw.exec(`INSERT INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES ('mt5macro:execbroker-mt5:XAGUSD', ${NOW - 2 * MIN}, 49, 49.1, 48.9, 49.05, 1, 1, 1, ${NOW})`);
  await sync(e, { corpusMacro: macroOf(SERVER, [series("XAGUSD", NOW - 3 * MIN, 2, 50)]) });
  const fresh = await readMacroBars(e, { base: "XAGUSD", now: NOW + 1000 });
  assert.deepEqual([fresh.source, fresh.feed, fresh.bars.length], ["mt5macro:feedbroker-demo:XAGUSD", true, 2], "the fresh feed first");
  const stale = await readMacroBars(e, { base: "XAGUSD", now: NOW + FEED_FRESH_MS + 5 * MIN });
  assert.deepEqual([stale.source, stale.feed], ["mt5macro:execbroker-mt5:XAGUSD", false], "a stale feed: the source updated last, as before");
  assert.deepEqual(await readMacroBars(e, { base: "US10Y" }), { source: null, bars: [] });
});

test("FM-5. retention: a feed's sources are kept 30 days (pruned by the feed's own ingest), the executor's 14 as before", async () => {
  assert.equal(FEED_KEEP_MS, 30 * 86_400_000);
  assert.equal(CORPUS_KEEP_MS, 14 * 86_400_000);
  const e = env();
  await connected(e);
  const hour = Date.parse("2026-11-27T05:00:00Z"); // minute 0: the hourly prune runs
  await sync(e, { corpus: gold(hour - 10 * MIN, 2), corpusMacro: macroOf(SERVER, [series("XAGUSD", hour - 10 * MIN, 2, 50)]) }, hour - 5 * MIN);
  const ins = (source, ageDays) => e.DB.raw.exec(`INSERT INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES ('${source}', ${hour - ageDays * 86_400_000 - (hour % MIN)}, 1, 1, 1, 1, 1, 1, 1, ${hour})`);
  for (const s of ["mt5:feedbroker-demo:XAUUSD", "mt5macro:feedbroker-demo:XAGUSD"]) { ins(s, 20); ins(s, 31); }
  // The executor's own source, with bars 20 and 31 days old.
  e.DB.raw.exec("CREATE TABLE IF NOT EXISTS omega_connection (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, status TEXT NOT NULL, server TEXT, kid TEXT, envelope TEXT, updated_by TEXT, updated_ms INTEGER)");
  e.DB.raw.exec("INSERT OR REPLACE INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'ExecBroker-MT5')");
  ins("mt5:execbroker-mt5:XAUUSD", 20); ins("mt5:execbroker-mt5:XAUUSD", 31);
  // The executor's ingest at minute 0 prunes past 14 days, never a feed's source.
  const exec = await ingestCorpus(e, { timeframe: "M1", server: "ExecBroker-MT5", symbol: "XAUUSD", bars: [[hour - 2 * MIN, 3600, 3601, 3599, 3600.5, 1, 1]] }, { executor: { connected: true, server: "ExecBroker-MT5", symbol: { name: "XAUUSD" } }, now: hour });
  assert.equal(exec.stored, 1);
  const count = (source) => rows(e, `SELECT COUNT(*) AS n FROM corpus_bars WHERE source = '${source}' AND minute_ms < ${hour - 86_400_000}`)[0].n;
  assert.equal(count("mt5:execbroker-mt5:XAUUSD"), 0, "the executor's: past 14 days pruned");
  assert.equal(count("mt5:feedbroker-demo:XAUUSD"), 2, "the feed's: untouched by the executor's prune");
  // The feed's own ingest at minute 0 prunes its sources (gold and macro) past 30 days only.
  e.DB.raw.exec("UPDATE omega_connection SET server = 'ExecBroker-MT5' WHERE id = 1");
  await sync(e, { corpus: gold(hour - 3 * MIN, 1) }, hour);
  assert.equal(count("mt5:feedbroker-demo:XAUUSD"), 1, "the feed's gold: the 31-day bar pruned, the 20-day bar kept");
  assert.equal(count("mt5macro:feedbroker-demo:XAGUSD"), 1, "the feed's macro: the same");
  assert.deepEqual(await ingestFeedCorpusMacro({ ...e, CORPUS_ORACLE_MODE: "off" }, null, { bridgeId: "oanda" }), { mode: "off", cursors: null });
});

test("FM-6. one sync's D1 queries stay bounded: 7 full macro series plus a full gold corpus, capped round-robin, one batch per series", async () => {
  assert.equal(FEED_MACRO_BARS_PER_SYNC, 600);
  const capped = capMacroSeries([{ bars: [1, 2, 3, 4, 5] }, { bars: [1] }, { bars: [1, 2, 3] }], 6);
  assert.deepEqual(capped.map((x) => [x.bars, x.deferred]), [[[1, 2, 3], 2], [[1], 0], [[1, 2], 1]], "round-robin, each series' oldest bars first");
  const e = env();
  await connected(e);
  await sync(e); // the schemas and the first cursors, before the measured sync
  const n = CORPUS_MAX_BARS_PER_SYNC;
  const from = NOW - n * MIN;
  const bases = ["XAGUSD", "USOIL", "EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF"];
  const before = e.DB.queries;
  const r = await sync(e, { corpus: gold(from, n), corpusMacro: macroOf(SERVER, bases.map((b, i) => series(b, from, n, 1 + i))) });
  const used = e.DB.queries - before;
  // Pinned ceiling: the gold corpus's per-bar inserts (240) plus a fixed handful per macro series. D1 allows 1,000.
  assert.ok(used <= 320, `one sync used ${used} D1 queries`);
  assert.equal(r.corpus_cursor_ms, from + (n - 1) * MIN, "the gold corpus is stored whole");
  const per = Math.floor(FEED_MACRO_BARS_PER_SYNC / bases.length); // 85, and 5 bases one more
  assert.equal(rows(e, "SELECT COUNT(*) AS n FROM corpus_bars WHERE source LIKE 'mt5macro:%'")[0].n, FEED_MACRO_BARS_PER_SYNC);
  for (const [i, b] of bases.entries()) assert.equal(r.corpus_macro_cursors[b], from + (per + (i < FEED_MACRO_BARS_PER_SYNC % bases.length ? 1 : 0) - 1) * MIN, `${b} advanced`);
  // The bridge sends the rest after the cursors: the next sync stores the next round.
  const rest = bases.map((b, i) => ({ ...series(b, from, n, 1 + i), bars: series(b, from, n, 1 + i).bars.filter((x) => x[0] > r.corpus_macro_cursors[b]) }));
  const r2 = await sync(e, { corpusMacro: macroOf(SERVER, rest) }, NOW + 1000);
  assert.equal(rows(e, "SELECT COUNT(*) AS n FROM corpus_bars WHERE source LIKE 'mt5macro:%'")[0].n, 2 * FEED_MACRO_BARS_PER_SYNC);
  assert.ok(bases.every((b) => r2.corpus_macro_cursors[b] > r.corpus_macro_cursors[b]));
});

test("FM-7. a macro file longer than one sync: the oldest bars go first, so repeated syncs after the cursor store all of it without a gap", async () => {
  const e = env();
  await connected(e);
  const now = Date.parse("2026-11-27T17:00:00Z");
  const total = 1000;
  const from = now - total * MIN; // 00:20Z to 16:59Z on a Friday: no gold pause inside
  const file = series("XAGUSD", from, total, 50);
  let cursor = null, syncs = 0;
  const firstCursors = [];
  while (syncs < 10) {
    const rest = { ...file, bars: file.bars.filter((b) => cursor == null || b[0] > cursor) };
    if (!rest.bars.length) break;
    const r = await sync(e, { corpusMacro: macroOf(SERVER, [rest]) }, now + syncs * 1000);
    cursor = r.corpus_macro_cursors.XAGUSD;
    firstCursors.push(cursor);
    syncs += 1;
  }
  assert.equal(firstCursors[0], from + (CORPUS_MAX_BARS_PER_SYNC - 1) * MIN, "the first sync stores bars 1-240, not the newest 240");
  assert.equal(syncs, Math.ceil(total / CORPUS_MAX_BARS_PER_SYNC));
  const stored = rows(e, "SELECT minute_ms AS t FROM corpus_bars WHERE source = 'mt5macro:feedbroker-demo:XAGUSD' ORDER BY minute_ms").map((x) => x.t);
  assert.equal(stored.length, total, "every bar of the file stored");
  assert.ok(stored.every((t, i) => t === from + i * MIN), "no gap");
  assert.equal(cursor, from + (total - 1) * MIN);
  // The executor's macro path keeps its newest-240 rule (unchanged).
  const exec = validateCorpusMacro({ server: "Exec-Live", series: [series("XAGUSD", from, 300, 50)] }, { executor: { server: "Exec-Live" }, connection: { version: 1, status: "stored", server: "Exec-Live" }, now });
  assert.equal(exec.series[0].bars[0].t, from + 60 * MIN, "the executor's: the newest 240 of 300");
  assert.equal(validateFeedCorpusMacro(macroOf(SERVER, [series("XAGUSD", from, 300, 50)]), { connection: { version: 1, status: "stored", server: SERVER }, state: STATE, now }).series[0].bars[0].t, from, "the feed's: the oldest 240 of 300");
});

test("FM-8 (FB4 b). a macro hole cursor per base, answered only to a bridge that can ask for it (MACRO_BACKFILL_BRIDGE_MIN)", async () => {
  const { MACRO_BACKFILL_BRIDGE_MIN, macroBackfillCapable, backfillFloor } = await import("../src/corpus-oracle.mjs");
  assert.equal(MACRO_BACKFILL_BRIDGE_MIN, "1.9.0");
  assert.deepEqual(["1.8.5", "1.9.0", "1.10.1", "2", "", null, "x"].map(macroBackfillCapable), [false, true, true, true, false, false, false]);
  const e = env();
  await connected(e);
  const H = 60 * MIN;
  const v19 = (extra, now) => sync(e, { bridgeVersion: "1.9.0", ...extra }, now);
  // Before the outage (Thursday 20:00-21:00Z): EURUSD and XAGUSD flow; no hole yet.
  const before = await v19({ corpusMacro: macroOf(SERVER, [series("EURUSD", NOW - 8 * H, 60), series("XAGUSD", NOW - 8 * H, 60, 50)]) }, NOW - 7 * H);
  assert.deepEqual(before.corpus_macro_backfill_from_ms, {}, "a capable bridge always gets the field; nothing missing yet");
  // After the outage the file holds only its last hour: EURUSD's batch opens a hole at its first missing trading minute
  // (21:00Z; gold's 22:00-23:00Z break inside it is not a hole).
  const after = await v19({ corpusMacro: macroOf(SERVER, [series("EURUSD", NOW - H, 60)]) }, NOW);
  assert.deepEqual(after.corpus_macro_backfill_from_ms, { EURUSD: NOW - 7 * H }, "the hole per base; XAGUSD sent nothing new and has none cached");
  assert.ok(after.corpus_macro_backfill_from_ms.EURUSD >= backfillFloor(NOW), "inside the backfill window");
  // A sync without macro bars answers the cached hole (the bridge keeps its walk).
  assert.deepEqual((await v19({}, NOW + 1000)).corpus_macro_backfill_from_ms, { EURUSD: NOW - 7 * H });
  // An older bridge: no field, the cursors as before.
  const old = await sync(e, {}, NOW + 2000);
  assert.equal("corpus_macro_backfill_from_ms" in old, false);
  assert.deepEqual(old.corpus_macro_cursors, { EURUSD: NOW - MIN, XAGUSD: NOW - 7 * H - MIN });
  // The backfill fills the hole (oldest first, the paused hour refused as before): the cursor clears.
  await v19({ corpusMacro: macroOf(SERVER, [series("EURUSD", NOW - 7 * H, 180)]) }, NOW + 3000);
  const filled = await v19({ corpusMacro: macroOf(SERVER, [series("EURUSD", NOW - 4 * H, 180)]) }, NOW + 4000);
  assert.deepEqual(filled.corpus_macro_backfill_from_ms, {});
  assert.equal(rows(e, "SELECT backfill_from_ms FROM corpus_sources WHERE source = 'mt5macro:feedbroker-demo:EURUSD'")[0].backfill_from_ms, null);
});
