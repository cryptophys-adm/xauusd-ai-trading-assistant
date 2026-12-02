import test from "node:test";
import assert from "node:assert/strict";
import { parseCalendar, eventRisk, eventCaution, refreshCalendar, readCalendar, gatedEvents, CALENDAR_KEY, EVENT_GATE, CALENDAR_BACKOFF_KEY, calendarBackoffMs, calendarCoversWeek } from "../src/econ-calendar.mjs";
import { buildStrategy } from "../src/strategy-engine.mjs";
import { slimInputs } from "../src/strategy-inputs.mjs";

// Rows shaped like the ForexFactory export (checked 2026-11-08).
const ROWS = [
  { title: "CPI y/y", country: "CNY", date: "2026-11-08T20:30:00-05:00", impact: "Low", forecast: "0.8%", previous: "0.9%" },
  { title: "Non-Farm Employment Change", country: "USD", date: "2026-11-13T08:30:00-05:00", impact: "High", forecast: "110K", previous: "95K" },
  { title: "German ZEW", country: "EUR", date: "2026-11-11T05:00:00-05:00", impact: "High", forecast: "", previous: "" },
  { title: "Fed Chair Speaks", country: "USD", date: "2026-11-12T14:00:00-05:00", impact: "High", forecast: "", previous: "" },
  { title: "bad", country: "USD", date: "not a date", impact: "High" }
];
const NFP = Date.parse("2026-11-13T13:30:00Z");

test("the export parses to UTC events, sorted; rows without a time are dropped", () => {
  const ev = parseCalendar(ROWS);
  assert.equal(ev.length, 4);
  assert.deepEqual(ev.at(-1), { title: "Non-Farm Employment Change", currency: "USD", time: "2026-11-13T13:30:00.000Z", impact: "High", forecast: "110K", previous: "95K" });
  assert.deepEqual(parseCalendar(null), []);
});

test("the gate: USD High only, from 2 hours before to 30 minutes after; the next events within 24 hours", () => {
  const ev = parseCalendar(ROWS);
  assert.deepEqual(EVENT_GATE.currencies, ["USD"]);
  assert.equal(eventRisk(ev, NFP - 2 * 3_600_000 - 1).active.length, 0, "just before the window");
  assert.equal(eventRisk(ev, NFP - 2 * 3_600_000).active[0].title, "Non-Farm Employment Change");
  assert.equal(eventRisk(ev, NFP + 30 * 60_000).active.length, 1);
  assert.equal(eventRisk(ev, NFP + 31 * 60_000).active.length, 0, "30 minutes after, the window closes");
  assert.equal(eventRisk(ev, Date.parse("2026-11-11T09:30:00Z")).active.length, 0, "a EUR High event is not gated");
  // 20 hours before NFP (2026-11-12 17:30 UTC): the Fed Chair (19:00 UTC) and NFP are both within 24 hours.
  assert.deepEqual(eventRisk(ev, NFP - 20 * 3_600_000).next.map((e) => e.title), ["Fed Chair Speaks", "Non-Farm Employment Change"]);
  assert.deepEqual(eventRisk(ev, NFP - 3 * 3_600_000).next.map((e) => e.title), ["Non-Farm Employment Change"], "past events are not next");
  assert.match(eventCaution(eventRisk(ev, NFP - 3_600_000)), /high-impact USD event \(Non-Farm Employment Change\)/);
  assert.equal(eventCaution(eventRisk(ev, NFP - 5 * 3_600_000)), null);
});

// The triggered BUY of test/strategy-engine.test.mjs.
const NOW = Date.parse("2026-11-06T14:20:00Z");
const op = (id, bias, confidence = 0.6) => ({ id, status: "ok", stance: "WAIT", bias, confidence });
const room = (biases, bar_close) => ({ bar_close, openings: biases.map((b, i) => op("a" + i, b)), conclusion: { status: "ok", stance: "WAIT", bias: null, confidence: 0.6 } });
const bull = ["BULLISH", "BULLISH", "BULLISH", "NEUTRAL"];
const h1Bars = Array.from({ length: 20 }, (_, i) => ({ open: 4000 + i, high: 4006 + i, low: 3996 + i, close: 4001 + i }));
const m15Bars = Array.from({ length: 10 }, (_, i) => ({ open: 4040, high: 4045, low: i === 5 ? 4031 : 4036, close: 4040 }));
const snapshot = (tf, close) => ({ timeframe: tf, candle_key: `OANDA:XAUUSD:${tf}:1`, huds: {
  interstellar_eyes: { fields: { close, camarilla: { [tf]: { h3: 4048, h4: 4060, h5: 4075, l3: 4038, l4: 4026, l5: 4010 }, D: { h3: 4090, h4: 4110, h5: 4140, l3: 4000, l4: 3980, l5: 3950 } } } },
  chronos_matrix: { fields: { daily_cpr: { pivot: 4020, tc: 4024, bc: 4016 }, weekly_cpr: { pivot: 3960, tc: 3965, bc: 3955 } } },
  fabio_amt: { fields: { poc: 4052, vah: 4068, val: 4030 } }, decision_matrix: { fields: { verdict: 1, gate: 1, conflict: false } },
  trade_management: { fields: { conflict: false, gate: 1 } }, prophet: { fields: { t_enc: 1 } }, kinetic_engine: { fields: { is_chaos: false } }, r37_funnel: { fields: { buy_confirmed: false, sell_confirmed: false } } } });
const input = (calendar) => ({
  rooms: { D1: room(bull, "2026-11-05T22:00:00.000Z"), H4: room(bull, "2026-11-06T14:00:00.000Z"), H1: room(bull, "2026-11-06T14:00:00.000Z"), M15: { ...room(bull, null), bar_time: "2026-11-06T14:15:00.000Z" } },
  news: null, h1Snapshot: snapshot("60", 4040), m15Snapshot: snapshot("15", 4040),
  confirmations: { h1_prophet_r38: { buy_confirmed: false, sell_confirmed: false }, m5_prophet_r38: { buy_confirmed: true, sell_confirmed: false, verified: true } },
  h1Bars, m15Bars, h1Chain: { decision: "WAIT", confidence: 0 }, calendar, now: NOW
});

test("an event in its window is a caution for the strategy (confidence -0.1), never a forced WAIT; the slim record keeps it", () => {
  const event = { events: [{ title: "Core CPI m/m", currency: "USD", time: new Date(NOW + 3_600_000).toISOString(), impact: "High" }] };
  const plain = buildStrategy(input(null)), gated = buildStrategy(input(event));
  assert.equal(plain.cautions.length, 0);
  assert.match(gated.cautions[0], /high-impact USD event \(Core CPI m\/m\)/);
  assert.equal(gated.confidence, Math.round((plain.confidence - 0.1) * 100) / 100);
  assert.equal(gated.direction, plain.direction, "the side never changes");
  assert.deepEqual(buildStrategy(slimInputs(input(event))), gated, "the stored record replays the caution");
  assert.deepEqual(buildStrategy(input({ events: [] })), plain);
});

test("the calendar is fetched at most once an hour, keeps the cache on a failure, and feeds the strategy and /api/calendar", async () => {
  const store = new Map();
  const kv = { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, v); } };
  let calls = 0;
  const ok = async () => { calls += 1; return { ok: true, status: 200, async json() { return ROWS; } }; };
  const now = Date.parse("2026-11-12T10:00:00Z");
  assert.deepEqual(await refreshCalendar({ SIGNAL_CACHE: kv }, { now, fetchImpl: ok }), { status: "ok", events: 4 });
  assert.equal((await refreshCalendar({ SIGNAL_CACHE: kv }, { now: now + 30 * 60_000, fetchImpl: ok })).status, "fresh");
  assert.equal(calls, 1);
  const down = async () => { throw new Error("down"); };
  assert.equal((await refreshCalendar({ SIGNAL_CACHE: kv }, { now: now + 2 * 3_600_000, fetchImpl: down })).status, "fetch_failed");
  assert.equal(JSON.parse(store.get(CALENDAR_KEY)).events.length, 4, "the cache is kept");
  const env = { SIGNAL_CACHE: kv };
  assert.deepEqual((await gatedEvents(env, { now })).map((e) => e.title), ["Fed Chair Speaks", "Non-Farm Employment Change"]);
  const view = await readCalendar(env, { now: Date.parse("2026-11-12T18:00:00Z") });
  assert.equal(view.events.length, 4);
  assert.equal(view.risk.active[0].title, "Fed Chair Speaks");
});

test("FB2 (f): a refused fetch waits (Retry-After, else 15 minutes doubling to an hour), a success clears the wait, and the week coverage", async () => {
  const M = 60_000;
  const store = new Map();
  const kv = { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, v); }, async delete(k) { store.delete(k); } };
  let calls = 0;
  const refused = (retryAfter = null) => async () => { calls += 1; return { ok: false, status: 429, headers: { get: (h) => (h === "retry-after" ? retryAfter : null) } }; };
  const ok = async () => { calls += 1; return { ok: true, status: 200, async json() { return ROWS; } }; };
  const t0 = Date.parse("2026-11-12T10:00:00Z");
  const env = { SIGNAL_CACHE: kv };
  // First refusal: 15 minutes; the sweeps inside it do not fetch.
  assert.deepEqual(await refreshCalendar(env, { now: t0, fetchImpl: refused() }), { status: "fetch_failed", http: 429, failures: 1, until: new Date(t0 + 15 * M).toISOString() });
  assert.deepEqual(await refreshCalendar(env, { now: t0 + 10 * M, fetchImpl: refused() }), { status: "backoff", until: new Date(t0 + 15 * M).toISOString(), failures: 1 });
  assert.equal(calls, 1);
  // Second: 30 minutes; third: 60; then capped at REFRESH_MS (an hour).
  assert.equal((await refreshCalendar(env, { now: t0 + 15 * M, fetchImpl: refused() })).until, new Date(t0 + 45 * M).toISOString());
  assert.equal((await refreshCalendar(env, { now: t0 + 45 * M, fetchImpl: refused() })).until, new Date(t0 + 105 * M).toISOString());
  assert.equal((await refreshCalendar(env, { now: t0 + 105 * M, fetchImpl: refused() })).until, new Date(t0 + 165 * M).toISOString());
  const marker = JSON.parse(store.get(CALENDAR_BACKOFF_KEY));
  assert.deepEqual([marker.failures, marker.since, marker.last_error], [4, new Date(t0).toISOString(), "http_429"]);
  // A success stores the copy and clears the wait.
  assert.deepEqual(await refreshCalendar(env, { now: t0 + 165 * M, fetchImpl: ok }), { status: "ok", events: 4, after_failures: 4 });
  assert.equal(store.has(CALENDAR_BACKOFF_KEY), false);
  // The export's Retry-After (seconds or a date) when longer, at most 6 hours; a thrown fetch is a failure too.
  assert.equal(calendarBackoffMs(1, "7200"), 2 * 60 * M);
  assert.equal(calendarBackoffMs(1, "86400"), 6 * 60 * M);
  assert.equal(calendarBackoffMs(3, "30"), 60 * M, "a shorter Retry-After never shortens the own wait");
  assert.equal(calendarBackoffMs(1, new Date(t0 + 90 * M).toUTCString(), t0), 90 * M);
  assert.equal(calendarBackoffMs(9), 60 * M);
  store.delete(CALENDAR_KEY);
  const thrown = await refreshCalendar(env, { now: t0 + 400 * M, fetchImpl: async () => { throw new Error("down"); } });
  assert.deepEqual([thrown.status, thrown.failures], ["fetch_failed", 1]);
  assert.equal(JSON.parse(store.get(CALENDAR_BACKOFF_KEY)).last_error, "fetch_failed");
  // The week: an event at or after the Sunday 00:00 UTC that starts it.
  const week = { events: [{ time: "2026-11-30T13:30:00.000Z" }, { time: "2026-12-04T13:30:00.000Z" }] };
  assert.equal(calendarCoversWeek(week, Date.parse("2026-12-01T15:00:00Z")), true);
  assert.equal(calendarCoversWeek(week, Date.parse("2026-12-06T23:30:00Z")), false, "Sunday of the next week: last week's copy");
  assert.equal(calendarCoversWeek(null, Date.parse("2026-12-01T15:00:00Z")), false);
});

test("MF-1: the gate reads the MQL5 calendar only while the ForexFactory copy holds no event of this week and MQL5 is fresh; importance 3 is High", async () => {
  const { gateCalendar, mt5GateEvents, MT5_IMPACT, MT5_CALENDAR_FRESH_MS } = await import("../src/econ-calendar.mjs");
  assert.deepEqual({ ...MT5_IMPACT }, { 2: "Medium", 3: "High" });
  assert.equal(MT5_CALENDAR_FRESH_MS, 30 * 60_000);
  const now = Date.parse("2026-12-07T10:00:00Z"); // Monday
  const lastWeek = { fetched_at: "2026-12-05T20:00:00Z", events: [
    { title: "Non-Farm Employment Change", currency: "USD", time: "2026-12-04T13:30:00.000Z", impact: "High", forecast: "50K", previous: "40K" },
    { title: "CPI m/m", currency: "USD", time: "2026-12-03T13:30:00.000Z", impact: "High", forecast: "0.3%", previous: "0.2%" }
  ] };
  const thisWeek = { fetched_at: "2026-12-07T06:00:00Z", events: [{ title: "ISM Services PMI", currency: "USD", time: "2026-12-07T15:00:00.000Z", impact: "High", forecast: "52", previous: "51" }] };
  const rows = [
    { title: "CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3, actual: null, forecast: 0.3, previous: 0.2 },
    { title: "Core CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3, forecast: 0.3 },
    { title: "Wholesale Inventories m/m", time: "2026-12-07T15:00:00.000Z", currency: "USD", importance: 2 },
    { title: "Fed Chair Powell Speech", time: "2026-12-08T18:00:00.000Z", currency: "USD", importance: 3 },
    { title: "Low Thing", time: "2026-12-07T16:00:00.000Z", currency: "USD", importance: 1 },
    { title: "Bad Time", time: "not a time", currency: "USD", importance: 3 }
  ];
  let reads = 0;
  const readMt5 = async (_env, { fromMs, toMs }) => { reads += 1; assert.ok(fromMs <= now - 2 * 86_400_000 && toMs >= now + 2 * 86_400_000 - 10 * 60_000); return rows; };
  const fresh = async () => ({ last_ok_ms: now - 5 * 60_000, last_payload_ms: now - 5 * 60_000 });
  const envOf = (cal, extra = {}) => { const store = new Map(cal ? [[CALENDAR_KEY, JSON.stringify(cal)]] : []); return { SIGNAL_CACHE: { async get(k) { return store.get(k) ?? null; } }, ...extra }; };

  // ForexFactory covers the week: it is the gate, the MQL5 calendar is not read.
  const ff = await gateCalendar(envOf(thisWeek), { now, readMt5, readStatus: fresh });
  assert.deepEqual([ff.source, ff.events.length, reads], ["forexfactory", 1, 0]);

  // Last week's copy and a fresh MQL5 calendar: the MQL5 events, High and Medium by importance, the CG1 twin's title for
  // the same series (CPI m/m), never Core CPI onto CPI; no value carried over.
  const fb = await gateCalendar(envOf(lastWeek), { now, readMt5, readStatus: fresh });
  assert.equal(fb.source, "mt5");
  assert.equal(fb.mt5.used, true);
  assert.deepEqual(fb.events.map((e) => [e.title, e.impact]), [["Core CPI m/m", "High"], ["CPI m/m", "High"], ["Wholesale Inventories m/m", "Medium"], ["Fed Chair Powell Speech", "High"]]);
  assert.ok(fb.events.every((e) => e.forecast === null && e.previous === null && e.source === "mt5" && e.currency === "USD"));
  const gated = await gatedEvents(envOf(lastWeek), { now, readMt5, readStatus: fresh });
  assert.deepEqual(gated.map((e) => e.title), ["Core CPI m/m", "CPI m/m", "Fed Chair Powell Speech"]);
  assert.equal(eventRisk(gated, Date.parse("2026-12-07T13:00:00Z")).active.length, 2, "CPI in its window");
  // { fallback: false } reads ForexFactory only (the release checks and the value alerts).
  assert.equal((await gatedEvents(envOf(lastWeek), { now, fallback: false, readMt5, readStatus: fresh })).length, 0);
  // No copy at all: MQL5 still serves while fresh.
  assert.equal((await gateCalendar(envOf(null), { now, readMt5, readStatus: fresh })).source, "mt5");
  // Pure mapping: a non-USD or unrated row is dropped.
  assert.deepEqual(mt5GateEvents([{ title: "X", time: "2026-12-07T10:00:00Z", currency: "EUR", importance: 3 }, { title: "Y", time: "2026-12-07T10:00:00Z", importance: null }]), []);
});

test("MF-2: the freshness guard: MQL5 36 hours old (2026-12-01's stop), never taken, switched off, empty or unreadable is never used; the source is none", async () => {
  const { gateCalendar } = await import("../src/econ-calendar.mjs");
  const now = Date.parse("2026-12-07T10:00:00Z");
  const lastWeek = { fetched_at: "2026-12-05T20:00:00Z", events: [{ title: "CPI m/m", currency: "USD", time: "2026-12-03T13:30:00.000Z", impact: "High" }] };
  const store = new Map([[CALENDAR_KEY, JSON.stringify(lastWeek)]]);
  const env = (extra = {}) => ({ SIGNAL_CACHE: { async get(k) { return store.get(k) ?? null; } }, ...extra });
  const rows = [{ title: "CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3 }];
  let reads = 0;
  const readMt5 = async () => { reads += 1; return rows; };
  const cases = [
    ["stale", async () => ({ last_ok_ms: now - 36 * 3_600_000 })],
    ["stale", async () => ({ last_ok_ms: now - 31 * 60_000 })],
    ["stale", async () => null],
    ["stale", async () => ({ last_ok_ms: null, last_payload_ms: now - 60_000, last_error: "broker_mismatch" })]
  ];
  for (const [reason, readStatus] of cases) {
    const g = await gateCalendar(env(), { now, readMt5, readStatus });
    assert.deepEqual([g.source, g.mt5.used, g.mt5.reason, g.events.length], ["none", false, reason, 1], "the old copy as before, labelled none");
  }
  assert.equal(reads, 0, "an old MQL5 calendar is not even read");
  const fresh = async () => ({ last_ok_ms: now - 60_000 });
  assert.deepEqual((await gateCalendar(env({ CALENDAR_MT5_FALLBACK: "off" }), { now, readMt5, readStatus: fresh })).mt5.reason, "off");
  assert.deepEqual((await gateCalendar(env(), { now, readMt5: async () => [], readStatus: fresh })).mt5.reason, "empty");
  assert.deepEqual((await gateCalendar(env(), { now, readMt5: async () => { throw new Error("d1 down"); }, readStatus: fresh })).mt5.reason, "unread");
  // Events past two days after the last payload are left out of the read.
  let asked = null;
  await gateCalendar(env(), { now, readMt5: async (_e, w) => { asked = w; return rows; }, readStatus: async () => ({ last_ok_ms: now - 20 * 60_000 }) });
  assert.equal(asked.toMs, now - 20 * 60_000 + 2 * 86_400_000);
});

test("MF-3: /api/calendar's risk and gate_source follow the gate; the list stays ForexFactory's", async () => {
  const now = Date.parse("2026-12-07T13:00:00Z");
  const store = new Map([[CALENDAR_KEY, JSON.stringify({ fetched_at: "2026-12-05T20:00:00Z", events: [{ title: "CPI m/m", currency: "USD", time: "2026-12-03T13:30:00.000Z", impact: "High" }] })]]);
  const rows = [{ value_id: "1", title: "CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3 }];
  const db = { prepare(sql) { return { bind() { return this; }, async run() { return {}; }, async all() { return { results: /FROM mt5_calendar/.test(sql) ? rows : [] }; }, async first() { return /mt5_calendar_status/.test(sql) ? { last_ok_ms: now - 60_000, last_payload_ms: now - 60_000 } : null; } }; } };
  const view = await readCalendar({ SIGNAL_CACHE: { async get(k) { return store.get(k) ?? null; } }, DB: db }, { now });
  assert.equal(view.gate_source, "mt5");
  assert.deepEqual(view.risk.active.map((e) => e.title), ["CPI m/m"]);
  assert.equal(view.events.length, 1);
  assert.equal(view.events[0].time, "2026-12-03T13:30:00.000Z", "the list is the ForexFactory copy");
});
