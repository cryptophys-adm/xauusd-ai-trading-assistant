// Corpus Oracle phase 1 (owner 2026-11-11): the broker's closed M1 bars from Omega's active broker,
// pair and user, kept and measured against the TradingView feed; off by default; no decision reads it.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { aggregateBars, corpusBasis, corpusMode, corpusSource, corpusStatus, ingestCorpus, readCorpusBars, resetCorpusSchemaCacheForTests, validateCorpus, ingestCorpusMacro, readMacroBars, validateCorpusMacro, ingestMt5Calendar, readMt5Calendar, recordBrokerShadow, brokerShadowSummary } from "../src/corpus-oracle.mjs";
import { feedAt, keyCloseOf } from "../src/feed.mjs";
import { bridgeSync, resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const M = 60_000;
const NOW = Date.parse("2026-11-11T10:00:30Z");
const T0 = Date.parse("2026-11-11T09:00:00Z");
const bar = (i, base = 4100) => [T0 + i * M, base + i * 0.1, base + i * 0.1 + 0.5, base + i * 0.1 - 0.5, base + i * 0.1 + 0.2, 120, 18];
const bars = (n) => Array.from({ length: n }, (_, i) => bar(i));
const EXECUTOR = { connected: true, server: "AnyBroker-Live", symbol: { name: "XAUUSD" } };
const CONN = { version: 3, status: "stored", server: "AnyBroker-Live" };
const corpus = (over = {}) => ({ server: "AnyBroker-Live", symbol: "XAUUSD", timeframe: "M1", bars: bars(60), ...over });

test("only Omega's active broker, pair and user: anything else is refused, never stored", () => {
  assert.equal(corpusMode({}), "off");
  assert.equal(corpusMode({ CORPUS_ORACLE_MODE: "shadow" }), "shadow");
  const ok = validateCorpus(corpus(), { executor: EXECUTOR, connection: CONN, now: NOW });
  assert.equal(ok.ok, true);
  assert.equal(ok.source, "mt5:anybroker-live:XAUUSD");
  assert.equal(ok.bars.length, 60);
  assert.equal(ok.connection_version, 3);
  assert.equal(validateCorpus(corpus({ server: "Other-Live" }), { executor: EXECUTOR, connection: CONN, now: NOW }).error, "broker_mismatch");
  assert.equal(validateCorpus(corpus({ symbol: "XAGUSD" }), { executor: EXECUTOR, connection: CONN, now: NOW }).error, "pair_mismatch");
  assert.equal(validateCorpus(corpus(), { executor: EXECUTOR, connection: { ...CONN, status: "cleared" }, now: NOW }).error, "no_active_user");
  assert.equal(validateCorpus(corpus(), { executor: { ...EXECUTOR, server: "AnyBroker-Demo" }, connection: CONN, now: NOW }).error, "executor_broker_mismatch");
  assert.equal(validateCorpus(corpus({ timeframe: "M5" }), { executor: EXECUTOR, connection: CONN, now: NOW }).error, "timeframe_must_be_M1");
  // Open bar, unaligned time, broken OHLC, out of order: each refused bar is counted.
  const bad = validateCorpus(corpus({ bars: [bar(1), [T0 + 30_000, 1, 2, 0.5, 1.5, 1, 1], [T0 + 2 * M, 10, 9, 8, 9.5, 1, 1], bar(0), [NOW - (NOW % M), 1, 2, 0.5, 1, 1, 1]] }), { executor: EXECUTOR, connection: CONN, now: NOW });
  assert.equal(bad.ok, true);
  assert.equal(bad.bars.length, 1);
  assert.equal(bad.refused, 4);
});

test("aggregation keeps complete bars only; the basis is broker minus TradingView, with the return correlation", () => {
  const m1 = bars(60).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
  const m15 = aggregateBars(m1, 15);
  assert.equal(m15.length, 4);
  assert.equal(m15[0].open_ms, T0);
  assert.equal(m15[0].close, m1[14].c);
  assert.equal(m15[0].high, Math.max(...m1.slice(0, 15).map((b) => b.h)));
  assert.equal(aggregateBars(m1.filter((b, i) => i !== 3), 15).length, 3, "a missing minute leaves its 15m bar out");
  const broker = [4100, 4103, 4101.5, 4106].map((close, i) => ({ close_ms: T0 + (i + 1) * 15 * M, close }));
  const ref = broker.map((b, i) => ({ close_ms: b.close_ms, close: b.close - 0.3 + (i % 2 ? 0.02 : -0.02) }));
  const basis = corpusBasis(broker, ref);
  assert.equal(basis.matched, 4);
  assert.ok(Math.abs(basis.offset_mean - 0.3) < 0.001);
  assert.ok(basis.return_correlation > 0.9);
  assert.equal(corpusBasis([], ref).offset_mean, null);
});

test("ingest: off ignores; shadow stores once per minute, returns the cursor, counts refusals; the status measures it", async () => {
  resetCorpusSchemaCacheForTests();
  const db = d1();
  db.raw.exec("CREATE TABLE omega_connection (id INTEGER PRIMARY KEY, version INTEGER, status TEXT, server TEXT)");
  db.raw.prepare("INSERT INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'AnyBroker-Live')").run();
  assert.deepEqual(await ingestCorpus({ DB: db }, corpus(), { executor: EXECUTOR, now: NOW }), { mode: "off", cursor_ms: null });
  const env = { DB: db, CORPUS_ORACLE_MODE: "shadow" };
  const first = await ingestCorpus(env, corpus(), { executor: EXECUTOR, now: NOW });
  assert.equal(first.stored, 60);
  assert.equal(first.cursor_ms, T0 + 59 * M);
  const again = await ingestCorpus(env, corpus(), { executor: EXECUTOR, now: NOW });
  assert.equal(again.stored, 0, "a minute is stored once");
  const wrong = await ingestCorpus(env, corpus({ server: "Other-Live" }), { executor: EXECUTOR, now: NOW });
  assert.equal(wrong.error, "broker_mismatch");
  const tv = { candles: [0, 1, 2, 3].map((i) => ({ close_time: new Date(T0 + (i + 1) * 15 * M).toISOString(), close: 4100 + (i * 15 + 14) * 0.1 + 0.2 - 0.25 })) };
  const status = await corpusStatus({ ...env, SIGNAL_CACHE: { get: async (k) => (k.endsWith("|15m") ? JSON.stringify(tv) : null) } }, { now: NOW });
  assert.equal(status.mode, "shadow");
  assert.equal(status.feeds_local_lane, false, "phase 1 feeds no decision");
  const s = status.sources.find((x) => x.source === "mt5:anybroker-live:XAUUSD");
  assert.equal(s.bars_24h, 60);
  assert.equal(s.missing_minutes_24h, 0);
  assert.equal(s.m15_complete_24h, 4);
  assert.ok(Math.abs(s.basis_m15.offset_mean - 0.25) < 0.001);
  assert.equal(status.sources.find((x) => x.source === "mt5:other-live:XAUUSD").last_error, "broker_mismatch");
  assert.doesNotMatch(JSON.stringify(status), /login|password|account/i);
});

test("the bridge sync takes the corpus and answers the cursor; without it, the sync is unchanged", async () => {
  resetOmegaBrokerSchemaForTests(); resetCorpusSchemaCacheForTests();
  const m = new Map();
  const env = { DB: d1(), SIGNAL_CACHE: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }, OMEGA_ENGINE_ENABLED: "false", CORPUS_ORACLE_MODE: "shadow" };
  const STATE = { connected: true, server: "AnyBroker-Live", received_ms: NOW - 1000, account: { trade_mode: "demo", currency: "USD", balance: 1, equity: 1, day_start_balance: 1, day_realized_pl: 0 }, symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 }, positions: [] };
  const args = { state: STATE, results: [], publicKey: "A".repeat(64), kid: "0123456789abcdef", bridgeVersion: "1.0.0" };
  const plain = await bridgeSync(env, args, { now: NOW, signal: null });
  assert.equal(plain.ok, true);
  assert.equal(plain.corpus_cursor_ms, null);
  await env.DB.prepare("UPDATE omega_connection SET version = 3, status = 'stored', server = 'AnyBroker-Live', kid = '0123456789abcdef' WHERE id = 1").run();
  const withCorpus = await bridgeSync(env, { ...args, corpus: corpus() }, { now: NOW, signal: null });
  assert.equal(withCorpus.ok, true);
  assert.equal(withCorpus.corpus_cursor_ms, T0 + 59 * M);
  assert.equal(corpusSource(" AnyBroker-Live ", "xauusd"), "mt5:anybroker-live:XAUUSD");
});

test("the MT5 fallback reads the active source's bars after a time; the feed of a candle follows the 1m fallback mark", async () => {
  resetCorpusSchemaCacheForTests();
  const db = d1();
  db.raw.exec("CREATE TABLE omega_connection (id INTEGER PRIMARY KEY, version INTEGER, status TEXT, server TEXT)");
  db.raw.prepare("INSERT INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'AnyBroker-Live')").run();
  assert.deepEqual(await readCorpusBars({ DB: db }, { sinceMs: 0 }), { source: null, bars: [] }, "off reads nothing");
  const env = { DB: db, CORPUS_ORACLE_MODE: "shadow" };
  assert.deepEqual(await readCorpusBars(env), { source: null, bars: [] }, "nothing collected yet");
  await ingestCorpus(env, corpus(), { executor: EXECUTOR, now: NOW });
  const r = await readCorpusBars(env, { sinceMs: T0 + 49 * M, limit: 5 });
  assert.equal(r.source, "mt5:anybroker-live:XAUUSD");
  assert.deepEqual(r.bars.map((b) => b.t), [50, 51, 52, 53, 54].map((i) => T0 + i * M), "after the time, oldest first, limited");
  assert.deepEqual(Object.keys(r.bars[0]).sort(), ["c", "h", "l", "o", "t", "v"]);

  assert.equal(keyCloseOf(`OANDA:XAUUSD:5:${T0}`), T0 + 5 * M);
  assert.equal(keyCloseOf(`OANDA:XAUUSD:60:${T0}`), T0 + 60 * M);
  assert.equal(keyCloseOf("nonsense"), null);
  const kv = (rec) => ({ SIGNAL_CACHE: { get: async (k) => (k === "market-data:v2:series:OANDA:XAUUSD|1m" ? JSON.stringify(rec) : null) } });
  assert.equal(await feedAt(kv({ candles: [] }), T0), "tradingview");
  const marked = kv({ fallback: { since_sec: T0 / 1000 }, candles: [] });
  assert.equal(await feedAt(marked, T0), "tradingview", "a candle that closed before the fallback");
  assert.equal(await feedAt(marked, T0 + 5 * M), "mt5_fallback");
  assert.equal(await feedAt({}, T0 + 5 * M), "tradingview");
  // TV-exit #2: MT5 as the primary feed, the feed bridge serving or the executor's broker (the degraded case).
  assert.equal(await feedAt(kv({ fallback: { since_sec: T0 / 1000, primary: "mt5", feed: true }, candles: [] }), T0 + 5 * M), "mt5");
  assert.equal(await feedAt(kv({ fallback: { since_sec: T0 / 1000, primary: "mt5", feed: false }, candles: [] }), T0 + 5 * M), "mt5_executor");
});

test("stage 2: the macro symbols' bars and the MQL5 calendar, only from Omega's active broker; the pair's source is never a macro one", async () => {
  resetCorpusSchemaCacheForTests();
  const db = d1();
  db.raw.exec("CREATE TABLE omega_connection (id INTEGER PRIMARY KEY, version INTEGER, status TEXT, server TEXT)");
  db.raw.prepare("INSERT INTO omega_connection (id, version, status, server) VALUES (1, 3, 'stored', 'AnyBroker-Live')").run();
  const env = { DB: db, CORPUS_ORACLE_MODE: "shadow" };
  const series = (base, n = 60, px = 1.1) => ({ base, symbol: `${base}.m`, bars: Array.from({ length: n }, (_, i) => [T0 + i * M, px, px + 0.001, px - 0.001, px + 0.0005, 10, 2]) });
  const payload = { server: "AnyBroker-Live", series: [series("XAGUSD", 60, 50), series("EURUSD"), series("BTCUSD"), series("eurusd")] };
  const v = validateCorpusMacro(payload, { executor: EXECUTOR, connection: CONN, now: NOW });
  assert.deepEqual(v.series.map((s) => s.base), ["XAGUSD", "EURUSD"]);
  assert.equal(v.refused_series, 2, "an unknown base and a repeated one");
  assert.equal(validateCorpusMacro({ ...payload, server: "Other-Live" }, { executor: EXECUTOR, connection: CONN, now: NOW }).error, "broker_mismatch");
  assert.deepEqual(await ingestCorpusMacro({ DB: db }, payload, { executor: EXECUTOR, now: NOW }), { mode: "off", cursors: null });
  await ingestCorpus(env, corpus(), { executor: EXECUTOR, now: NOW });
  const r = await ingestCorpusMacro(env, payload, { executor: EXECUTOR, now: NOW + 1000 });
  assert.deepEqual(r.cursors, { XAGUSD: T0 + 59 * M, EURUSD: T0 + 59 * M });
  assert.equal((await readCorpusBars(env, { sinceMs: 0 })).source, "mt5:anybroker-live:XAUUSD", "the pair's source, though a macro source is newer");
  const xag = await readMacroBars(env, { base: "xagusd", sinceMs: T0 + 57 * M });
  assert.deepEqual([xag.source, xag.symbol, xag.bars.length, xag.bars[0].c], ["mt5macro:anybroker-live:XAGUSD", "XAGUSD.m", 2, 50.0005]);
  assert.deepEqual(await readMacroBars(env, { base: "US10Y" }), { source: null, bars: [] }, "no broker source for the yield");
  const status = await corpusStatus(env, { now: NOW });
  assert.deepEqual(status.sources.map((s) => s.source), ["mt5:anybroker-live:XAUUSD"]);
  assert.deepEqual(status.macro.map((s) => s.source), ["mt5macro:anybroker-live:EURUSD", "mt5macro:anybroker-live:XAGUSD"]);

  const cal = { server: "AnyBroker-Live", written_ms: NOW, events: [
    { value_id: "1", title: "Nonfarm Payrolls", currency: "USD", time_ms: Date.parse("2026-11-06T13:30:00Z"), importance: 3, actual: 119, forecast: 50, previous: 22, unit: "0" },
    { value_id: "2", title: "German CPI", currency: "EUR", time_ms: Date.parse("2026-11-06T07:00:00Z"), importance: 3, actual: 2 },
    { value_id: "3", title: "Old", currency: "USD", time_ms: NOW - 40 * 86_400_000, importance: 3, actual: 1 }
  ] };
  assert.equal((await ingestMt5Calendar(env, { ...cal, server: "Other-Live" }, { executor: EXECUTOR, now: NOW })).error, "broker_mismatch");
  assert.equal((await ingestMt5Calendar(env, cal, { executor: EXECUTOR, now: NOW })).events, 1, "USD within 30 days only");
  const events = await readMt5Calendar(env, { fromMs: Date.parse("2026-11-06T00:00:00Z"), toMs: Date.parse("2026-11-06T23:59:59Z") });
  assert.deepEqual(events.map((e) => [e.title, e.time, e.actual, e.forecast, e.source]), [["Nonfarm Payrolls", "2026-11-06T13:30:00.000Z", 119, 50, "mt5"]]);
  // CG1: an unchanged event is not rewritten (the EA sends its window every 5 minutes); a changed value is.
  const receivedOf = async () => (await db.prepare("SELECT received_ms FROM mt5_calendar WHERE value_id = '1'").first()).received_ms;
  const first = await receivedOf();
  await ingestMt5Calendar(env, { ...cal, written_ms: NOW + 1000 }, { executor: EXECUTOR, now: NOW + 1000 });
  assert.equal(await receivedOf(), first, "same values: no write");
  await ingestMt5Calendar(env, { ...cal, written_ms: NOW + 2000, events: [{ ...cal.events[0], actual: 120 }] }, { executor: EXECUTOR, now: NOW + 2000 });
  assert.equal(await receivedOf(), NOW + 2000, "a revised value is written");
  assert.equal((await readMt5Calendar(env, { fromMs: Date.parse("2026-11-06T00:00:00Z"), toMs: Date.parse("2026-11-06T23:59:59Z") }))[0].actual, 120);
  // MF-6: the ingest status row: every payload taken moves last_ok_ms (an unchanged calendar too), a refusal keeps it and
  // records its code only.
  const { readMt5CalendarStatus } = await import("../src/corpus-oracle.mjs");
  assert.deepEqual(await readMt5CalendarStatus(env), { last_payload_ms: NOW + 2000, last_ok_ms: NOW + 2000, last_error: null, last_events: 1, written_ms: NOW + 2000 });
  await ingestMt5Calendar(env, { ...cal, written_ms: NOW + 3000 }, { executor: EXECUTOR, now: NOW + 3000 });
  assert.equal((await readMt5CalendarStatus(env)).last_ok_ms, NOW + 3000, "unchanged values: no row written, the status still moves");
  await ingestMt5Calendar(env, { ...cal, server: "Other-Live", written_ms: NOW + 4000 }, { executor: EXECUTOR, now: NOW + 4000 });
  assert.deepEqual(await readMt5CalendarStatus(env), { last_payload_ms: NOW + 4000, last_ok_ms: NOW + 3000, last_error: "broker_mismatch", last_events: 1, written_ms: NOW + 3000 });
});

test("phase 2: the broker shadow lane's agreement per 15m bar and engine, summarised on the corpus status; never a price", async () => {
  resetCorpusSchemaCacheForTests();
  const db = d1();
  const env = { DB: db, CORPUS_ORACLE_MODE: "shadow" };
  const key = (i) => `OANDA:XAUUSD:15:${T0 + i * 15 * M}`;
  assert.equal((await recordBrokerShadow(env, { candle_key: "OANDA:XAUUSD:60:1", engines: {} })).error, "invalid_candle_key", "15m only");
  await recordBrokerShadow(env, { candle_key: key(0), source: "mt5:anybroker-live:XAUUSD", engines: { prophet: { fields: 10, matched: 10, mismatched: [], direction_match: true }, gmi: { fields: 5, matched: 4, mismatched: ["gmi_v12_70.gate"], direction_match: true }, other: { fields: 1, matched: 1 } } }, { now: NOW });
  await recordBrokerShadow(env, { candle_key: key(1), engines: { prophet: { fields: 10, matched: 8, mismatched: ["prophet_r38.t_enc", "prophet_r38.d_enc"], direction_match: false }, gmi: { fields: 5, matched: 9 } } }, { now: NOW });
  const s = await brokerShadowSummary(env, { now: NOW });
  assert.deepEqual(s.engines.prophet, { bars: 2, field_agreement: 0.9, direction_agreement: 0.5, most_different: [{ field: "prophet_r38.d_enc", bars: 1 }, { field: "prophet_r38.t_enc", bars: 1 }] });
  assert.equal(s.engines.gmi.bars, 1, "matched above fields is refused");
  assert.equal(s.engines.other, undefined, "unknown engines are refused");
  const status = await corpusStatus(env, { now: NOW });
  assert.equal(status.phase, 2);
  assert.equal(status.feeds_local_lane, false);
  assert.deepEqual(status.shadow.engines.prophet.bars, 2);
});

test("TV-exit #5: the MQL5 unit enum number reads as % for percent and no unit otherwise", async () => {
  const { mt5UnitLabel } = await import("../src/corpus-oracle.mjs");
  assert.deepEqual(["1", "0", "4", "", null, "K"].map(mt5UnitLabel), ["%", null, null, null, null, "K"]);
});
