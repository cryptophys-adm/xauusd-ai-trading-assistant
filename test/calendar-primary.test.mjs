// CALENDAR_PRIMARY_MODE (owner 2026-12-16, brief 2 item B): the MQL5 calendar as the gate's primary source.
// Synthetic events only: titles, times and forecast strings made up for the test, no price.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CALENDAR_KEY, CALENDAR_COMPARE_KEY, COMPARE_LIST_MAX, calendarPrimaryMode, gateCalendar, gatedEvents, compareCalendars,
  recordCalendarComparison, calendarComparison, refreshCalendar, readCalendar
} from "../src/econ-calendar.mjs";
import { calendarOutlook, consensusStrength } from "../src/calendar-agent.mjs";

const H = 3_600_000, DAY = 24 * H;
const NOW = Date.parse("2026-12-07T10:00:00Z"); // a Monday
const THIS_WEEK = { fetched_at: "2026-12-07T06:00:00Z", events: [
  { title: "CPI m/m", currency: "USD", time: "2026-12-07T13:30:00.000Z", impact: "High", forecast: "0.3%", previous: "0.2%" },
  { title: "ISM Services PMI", currency: "USD", time: "2026-12-07T15:00:00.000Z", impact: "High", forecast: "52.0", previous: "51.0" },
  { title: "Retail Sales m/m", currency: "USD", time: "2026-12-11T13:30:00.000Z", impact: "High", forecast: "0.4%", previous: "0.1%" }
] };
const LAST_WEEK = { fetched_at: "2026-12-05T20:00:00Z", events: [
  { title: "CPI m/m", currency: "USD", time: "2026-12-03T13:30:00.000Z", impact: "High", forecast: "0.3%", previous: "0.2%" }
] };
// MQL5 rows: CPI (the twin of ForexFactory's CPI m/m), a series ForexFactory lacks, and a Medium row.
const ROWS = [
  { title: "CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3 },
  { title: "Fed Governor Speech", time: "2026-12-07T17:00:00.000Z", currency: "USD", importance: 3 },
  { title: "Wholesale Inventories m/m", time: "2026-12-07T15:00:00.000Z", currency: "USD", importance: 2 }
];
const fresh = async () => ({ last_ok_ms: NOW - 5 * 60_000 });
const stale = async () => ({ last_ok_ms: NOW - 36 * H });

function kvOf(entries = []) {
  const store = new Map(entries);
  const puts = [];
  return { store, puts, kv: { async get(k) { return store.get(k) ?? null; }, async put(k, v) { puts.push(k); store.set(k, v); }, async delete(k) { store.delete(k); } } };
}
const envOf = (cal, extra = {}) => ({ SIGNAL_CACHE: kvOf(cal ? [[CALENDAR_KEY, JSON.stringify(cal)]] : []).kv, ...extra });

test("CP-1 the mode reads off unless record or on; off is the code default", () => {
  for (const raw of [undefined, null, "", "bogus", "true", "OFF"]) assert.equal(calendarPrimaryMode(raw === undefined ? {} : { CALENDAR_PRIMARY_MODE: raw }), "off", String(raw));
  assert.equal(calendarPrimaryMode({ CALENDAR_PRIMARY_MODE: " Record " }), "record");
  assert.equal(calendarPrimaryMode({ CALENDAR_PRIMARY_MODE: "ON" }), "on");
  assert.equal(calendarPrimaryMode(null), "off");
});

test("CP-2 off and record leave the gate exactly as it was (ForexFactory first, the MQL5 fallback only without this week)", async () => {
  for (const cal of [THIS_WEEK, LAST_WEEK, null]) {
    let reads = 0;
    const readMt5 = async () => { reads += 1; return ROWS; };
    const base = await gateCalendar(envOf(cal), { now: NOW, readMt5, readStatus: fresh });
    for (const mode of ["off", "record"]) {
      const g = await gateCalendar(envOf(cal, { CALENDAR_PRIMARY_MODE: mode }), { now: NOW, readMt5, readStatus: fresh });
      assert.deepEqual(g, base, `${mode}: ${cal?.fetched_at ?? "no copy"}`);
      assert.equal("primary" in g, false);
    }
    if (cal === THIS_WEEK) assert.equal(reads, 0, "the copy covers the week: MQL5 is not read");
  }
});

test("CP-3 on: MQL5 first while fresh; the twin's title, forecast and previous ride along; ForexFactory beyond the MQL5 reach", async () => {
  let asked = null;
  const readMt5 = async (_e, w) => { asked = w; return ROWS; };
  const g = await gateCalendar(envOf(THIS_WEEK, { CALENDAR_PRIMARY_MODE: "on" }), { now: NOW, readMt5, readStatus: fresh });
  assert.equal(g.source, "mt5", "the source label names the calendar that served");
  assert.equal(g.primary, "mt5");
  assert.equal(g.mt5.used, true);
  assert.equal(asked.toMs, NOW - 5 * 60_000 + 2 * DAY);
  const cpi = g.events.find((e) => e.title === "CPI m/m");
  assert.deepEqual([cpi.source, cpi.forecast, cpi.previous, cpi.impact], ["mt5", "0.3%", "0.2%", "High"], "the twin's values (ForexFactory's strings)");
  const speech = g.events.find((e) => e.title === "Fed Governor Speech");
  assert.deepEqual([speech.forecast, speech.previous], [null, null], "no twin: no forecast");
  // ForexFactory's ISM is not in the MQL5 rows: under on, MQL5 serves; ForexFactory adds only what lies past the MQL5 reach.
  assert.equal(g.events.some((e) => e.title === "ISM Services PMI"), false);
  assert.deepEqual(g.events.filter((e) => !e.source).map((e) => e.title), ["Retail Sales m/m"], "past covered_until_ms: ForexFactory's");
  assert.ok(g.events.filter((e) => !e.source).every((e) => Date.parse(e.time) > g.mt5.covered_until_ms));
  // CALENDAR_MT5_FALLBACK governs only the fallback: on still reads MQL5.
  const noFallback = await gateCalendar(envOf(THIS_WEEK, { CALENDAR_PRIMARY_MODE: "on", CALENDAR_MT5_FALLBACK: "off" }), { now: NOW, readMt5, readStatus: fresh });
  assert.equal(noFallback.source, "mt5");
  // The gated events (strategy caution, EA blackout, Position Manager) read the MQL5 list.
  const gated = await gatedEvents(envOf(THIS_WEEK, { CALENDAR_PRIMARY_MODE: "on" }), { now: NOW, readMt5, readStatus: fresh });
  assert.deepEqual(gated.map((e) => e.title), ["CPI m/m", "Fed Governor Speech"]);
  // The fallback (off) carries no value, as before.
  const fb = await gateCalendar(envOf(LAST_WEEK), { now: NOW, readMt5, readStatus: fresh });
  assert.ok(fb.events.every((e) => e.forecast === null && e.previous === null));
});

test("CP-4 on: a stale, empty or unread MQL5 calendar falls back to ForexFactory while it covers the week, else none", async () => {
  const on = { CALENDAR_PRIMARY_MODE: "on" };
  const cases = [
    ["stale", async () => ROWS, stale],
    ["stale", async () => ROWS, async () => null],
    ["empty", async () => [], fresh],
    ["unread", async () => { throw new Error("d1 down"); }, fresh]
  ];
  for (const [reason, readMt5, readStatus] of cases) {
    const g = await gateCalendar(envOf(THIS_WEEK, on), { now: NOW, readMt5, readStatus });
    assert.deepEqual([g.source, g.primary, g.mt5.used, g.mt5.reason, g.events.length], ["forexfactory", "mt5", false, reason, 3], reason);
    const none = await gateCalendar(envOf(LAST_WEEK, on), { now: NOW, readMt5, readStatus });
    assert.deepEqual([none.source, none.mt5.reason, none.events.length], ["none", reason, 1], `${reason}: last week's copy as before`);
  }
});

test("CP-5 the consensus lean under on: with a twin it reads as from ForexFactory (the (A) floor included); without one there is none", async () => {
  const readMt5 = async () => ROWS;
  const ff = await gateCalendar(envOf(THIS_WEEK), { now: NOW, readMt5, readStatus: fresh });
  const on = await gateCalendar(envOf(THIS_WEEK, { CALENDAR_PRIMARY_MODE: "on" }), { now: NOW, readMt5, readStatus: fresh });
  // No pre-release measurement: the rule's whole lean. A measured kind with no edge: consensusStrength's floor (0.2 once
  // PR #1058 (A) is in; 0 before it), the same either way.
  const intels = [null, { pre_stats: { inflation: { samples: 30, horizon_hours: 0, hit_rate: 0.5 } } }];
  for (const intel of intels) {
    const a = calendarOutlook(ff.events, NOW, { intel }).events.find((e) => e.title === "CPI m/m");
    const b = calendarOutlook(on.events, NOW, { intel }).events.find((e) => e.title === "CPI m/m");
    assert.ok(a.consensus_direction !== 0, "ForexFactory's CPI has a consensus");
    assert.deepEqual([b.consensus_direction, b.consensus_lean, b.consensus_strength], [a.consensus_direction, a.consensus_lean, a.consensus_strength]);
  }
  const floored = calendarOutlook(on.events, NOW, { intel: intels[1] }).events.find((e) => e.title === "CPI m/m");
  assert.equal(Math.abs(floored.consensus_lean), Math.abs(consensusStrength(intels[1].pre_stats[floored.kind])), "the measured kind's strength, as from ForexFactory");
  // No twin: forecast missing, so no consensus (direction 0, lean 0, strength null); the outlook says none.
  const speech = calendarOutlook(on.events, NOW).events.find((e) => e.title === "Fed Governor Speech");
  assert.deepEqual([speech.consensus_direction, speech.consensus_lean, speech.consensus_strength], [0, 0, null]);
  const lone = await gateCalendar(envOf(null, { CALENDAR_PRIMARY_MODE: "on" }), { now: NOW, readMt5, readStatus: fresh });
  const view = calendarOutlook(lone.events, NOW);
  assert.ok(view.events.length >= 2);
  assert.deepEqual([view.consensus.state, view.consensus.n_with_consensus, view.consensus_lean], ["none", 0, 0], "no ForexFactory copy: no twin, no consensus");
});

test("CP-6 the comparison: counts by impact, matched, MQL5-only and ForexFactory-only titles, time and impact mismatches; never a value", () => {
  const held = [
    { title: "CPI m/m", currency: "USD", time: "2026-12-07T13:30:00.000Z", impact: "High", forecast: "0.3%", previous: "0.2%" },
    { title: "Core CPI m/m", currency: "USD", time: "2026-12-07T13:30:00.000Z", impact: "High", forecast: "0.2%", previous: "0.2%" },
    { title: "ISM Services PMI", currency: "USD", time: "2026-12-07T15:00:00.000Z", impact: "High", forecast: "52.0", previous: "51.0" },
    { title: "Wholesale Inventories m/m", currency: "USD", time: "2026-12-07T15:00:00.000Z", impact: "Low" },
    { title: "German ZEW", currency: "EUR", time: "2026-12-07T10:00:00.000Z", impact: "High" },
    { title: "Retail Sales m/m", currency: "USD", time: "2026-12-12T13:30:00.000Z", impact: "High" }
  ];
  const rows = [
    { title: "CPI m/m", time: "2026-12-07T13:30:00.000Z", currency: "USD", importance: 3, forecast: 0.3 },
    { title: "Core CPI m/m", time: "2026-12-07T13:35:00.000Z", currency: "USD", importance: 2 },
    { title: "Fed Governor Speech", time: "2026-12-07T17:00:00.000Z", currency: "USD", importance: 3 },
    { title: "Wholesale Inventories m/m", time: "2026-12-07T15:00:00.000Z", currency: "USD", importance: 2 },
    { title: "Low Thing", time: "2026-12-07T16:00:00.000Z", currency: "USD", importance: 1 }
  ];
  const c = compareCalendars(rows, held, { fromMs: NOW - 2 * DAY, toMs: NOW + 2 * DAY });
  assert.deepEqual(c.counts, { mt5: { High: 2, Medium: 2, total: 4 }, forexfactory: { High: 3, Medium: 0, total: 3 } });
  assert.equal(c.matched, 2, "CPI to CPI and Core CPI to Core CPI, never across");
  assert.deepEqual(c.mt5_only, ["Wholesale Inventories m/m", "Fed Governor Speech"], "ForexFactory's Low row is outside the comparison");
  assert.deepEqual(c.ff_only, ["ISM Services PMI"], "outside the window and non-USD rows are left out");
  assert.deepEqual(c.time_mismatches, [{ title: "Core CPI m/m", mt5_time: "2026-12-07T13:35:00.000Z", forexfactory_time: "2026-12-07T13:30:00.000Z", minutes: 5 }]);
  assert.deepEqual(c.impact_mismatches, [{ title: "Core CPI m/m", mt5: "Medium", forexfactory: "High" }]);
  assert.deepEqual([c.mt5_only_count, c.ff_only_count, c.time_mismatch_count, c.impact_mismatch_count], [2, 1, 1, 1]);
  assert.doesNotMatch(JSON.stringify(c), /forecast"|previous"|actual"|0\.3|52\.0/, "titles, times and impacts only");
  // The lists are capped; the counts stay whole.
  const many = Array.from({ length: COMPARE_LIST_MAX + 5 }, (_, i) => ({ title: `Series ${i}`, time: new Date(NOW + i * 60_000).toISOString(), currency: "USD", importance: 3 }));
  const capped = compareCalendars(many, [], { fromMs: NOW - DAY, toMs: NOW + DAY });
  assert.deepEqual([capped.mt5_only.length, capped.mt5_only_count], [COMPARE_LIST_MAX, COMPARE_LIST_MAX + 5]);
});

test("CP-7 record stores the comparison at most once an hour; GET /api/calendar shows it; off stores nothing", async () => {
  const readMt5 = async () => ROWS;
  const recent = { ...THIS_WEEK, fetched_at: new Date(NOW - 10 * 60_000).toISOString() }; // no ForexFactory fetch due
  // off: nothing read or written, and the refresh result keeps its old shape.
  const off = kvOf([[CALENDAR_KEY, JSON.stringify(recent)]]);
  assert.deepEqual(await recordCalendarComparison({ SIGNAL_CACHE: off.kv }, { now: NOW, readMt5, readStatus: fresh }), { status: "off" });
  assert.deepEqual(off.puts, []);
  const r0 = await refreshCalendar({ SIGNAL_CACHE: off.kv }, { now: NOW, fetchImpl: async () => { throw new Error("not called"); }, readMt5, readStatus: fresh });
  assert.deepEqual(r0, { status: "fresh", events: 3 });

  const rec = kvOf([[CALENDAR_KEY, JSON.stringify(recent)]]);
  const env = { SIGNAL_CACHE: rec.kv, CALENDAR_PRIMARY_MODE: "record" };
  const r1 = await refreshCalendar(env, { now: NOW, fetchImpl: async () => { throw new Error("not called"); }, readMt5, readStatus: fresh });
  assert.deepEqual(r1, { status: "fresh", events: 3, comparison: "ok" });
  const stored = await calendarComparison(env);
  assert.deepEqual([stored.mode, stored.reason, stored.ff_covers_week, stored.comparison.matched], ["record", null, true, 1]);
  assert.deepEqual(stored.comparison.mt5_only, ["Wholesale Inventories m/m", "Fed Governor Speech"]);
  assert.deepEqual(stored.comparison.ff_only, ["ISM Services PMI"]);
  assert.equal(stored.comparison.window.to, new Date(NOW - 5 * 60_000 + 2 * DAY).toISOString(), "cut at the MQL5 reach");
  // Within the hour: not compared again.
  assert.deepEqual(await recordCalendarComparison(env, { now: NOW + 30 * 60_000, readMt5, readStatus: fresh }), { status: "fresh" });
  assert.equal(rec.puts.filter((k) => k === CALENDAR_COMPARE_KEY).length, 1);
  // An hour on with MQL5 stale: the reason, no comparison.
  assert.deepEqual(await recordCalendarComparison(env, { now: NOW + H, readMt5, readStatus: stale }), { status: "stale" });
  assert.deepEqual([(await calendarComparison(env)).reason, (await calendarComparison(env)).comparison], ["stale", null]);
  assert.deepEqual(await recordCalendarComparison(env, { now: NOW + 2 * H, readMt5: async () => { throw new Error("d1 down"); }, readStatus: async () => ({ last_ok_ms: NOW + 2 * H - 60_000 }) }), { status: "unread" });
  // The gate stayed ForexFactory's under record.
  assert.equal((await gateCalendar(env, { now: NOW, readMt5, readStatus: fresh })).source, "forexfactory");

  // GET /api/calendar: the mode, what the gate prefers and served, and the stored comparison (null under off).
  const db = { prepare(sql) { return { bind() { return this; }, async run() { return {}; }, async all() { return { results: /FROM mt5_calendar/.test(sql) ? ROWS : [] }; }, async first() { return /mt5_calendar_status/.test(sql) ? { last_ok_ms: NOW - 60_000, last_payload_ms: NOW - 60_000 } : null; } }; } };
  const viewRec = await readCalendar({ ...env, DB: db }, { now: NOW });
  assert.deepEqual([viewRec.primary.mode, viewRec.primary.prefers, viewRec.primary.served, viewRec.primary.comparison?.reason], ["record", "forexfactory", "forexfactory", "unread"]);
  const viewOn = await readCalendar({ ...env, CALENDAR_PRIMARY_MODE: "on", DB: db }, { now: NOW });
  assert.deepEqual([viewOn.primary.mode, viewOn.primary.prefers, viewOn.primary.served, viewOn.gate_source], ["on", "mt5", "mt5", "mt5"]);
  assert.equal(viewOn.events.length, 3, "the page's list stays the ForexFactory copy");
  const viewOff = await readCalendar({ SIGNAL_CACHE: rec.kv, DB: db }, { now: NOW });
  assert.deepEqual(viewOff.primary, { mode: "off", prefers: "forexfactory", served: "forexfactory", comparison: null });
});
