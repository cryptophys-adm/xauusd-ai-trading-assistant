// TV-exit #13: the US 10-year yield from FRED DGS10 and the Treasury's par curve, as a daily series (src/us10y-daily.mjs),
// and its readers (correlations, the macro drivers, the macro room evidence, the health alerts). No network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  us10yFresh, us10yExpectedDate, usBondBusinessDay, fredDailyObservations, treasuryTenYear, mergeUs10y, us10yDue, runUs10yStep,
  US10Y_SAMPLES_KEY, US10Y_DAILY_KEY, US10Y_KEEP
} from "../src/us10y-daily.mjs";
import { readCorrelations, dailyYieldRow } from "../src/correlations.mjs";
import { macroDriversLean } from "../src/decision-engine.mjs";
import { us10yIssues } from "../src/health-alerts.mjs";

class MemoryKV {
  constructor() { this.map = new Map(); this.puts = 0; }
  async get(key) { return this.map.get(key) ?? null; }
  async put(key, value) { this.map.set(key, value); this.puts += 1; }
}
const ms = (s) => Date.parse(s);

test("US1. business days, the due print and the freshness rule (weekend, bond holiday, late posting, future)", () => {
  assert.equal(usBondBusinessDay("2026-11-27"), true);
  assert.equal(usBondBusinessDay("2026-11-26"), false, "Thanksgiving");
  assert.equal(usBondBusinessDay("2026-11-28"), false, "Saturday");
  assert.equal(us10yExpectedDate(ms("2026-11-30T22:59:00Z")), "2026-11-27", "Monday's print is not due before 23:00Z");
  assert.equal(us10yExpectedDate(ms("2026-11-30T23:00:00Z")), "2026-11-30");
  // Friday's print holds over the weekend and Monday until Monday's is due (plus the late-posting grace).
  assert.equal(us10yFresh("2026-11-27", ms("2026-11-29T23:00:00Z")), true);
  assert.equal(us10yFresh("2026-11-27", ms("2026-12-01T02:59:00Z")), true, "within 4 hours of Monday's due time");
  assert.equal(us10yFresh("2026-11-27", ms("2026-12-01T03:01:00Z")), false, "Monday's print overdue");
  // The Thanksgiving close: Wednesday's print stays fresh through the holiday until Friday's is due.
  assert.equal(us10yFresh("2026-11-25", ms("2026-11-27T12:00:00Z")), true);
  assert.equal(us10yFresh("2026-11-25", ms("2026-11-28T03:30:00Z")), false);
  // A print is never stale less than ~30 hours after its close on a business day.
  assert.equal(us10yFresh("2026-11-24", ms("2026-11-25T23:30:00Z")), true);
  assert.equal(us10yFresh("2026-12-02", ms("2026-11-30T12:00:00Z")), false, "a future date");
  assert.equal(us10yFresh(null, ms("2026-11-30T12:00:00Z")), false);
  assert.equal(us10yFresh("2026-11-3", ms("2026-11-30T12:00:00Z")), false);
});

test("US2. the parsers: FRED's holiday dots dropped, the Treasury's 10 Yr column by its header", () => {
  assert.deepEqual(fredDailyObservations([{ date: "2026-11-25", value: "4.85" }, { date: "2026-11-26", value: "." }, { date: "2026-11-24", value: "4.91" }]),
    [{ date: "2026-11-24", value: 4.91 }, { date: "2026-11-25", value: 4.85 }]);
  const csv = 'Date,"1 Mo","2 Yr","10 Yr","30 Yr"\n11/27/2026,4.27,4.69,4.94,5.33\n11/25/2026,4.28,4.66,4.85,5.30\nbad,row\n';
  assert.deepEqual(treasuryTenYear(csv), [{ date: "2026-11-25", value: 4.85 }, { date: "2026-11-27", value: 4.94 }]);
  assert.deepEqual(treasuryTenYear("Date,1 Mo\n11/27/2026,4.27"), [], "no 10 Yr column, nothing");
});

test("US3. the merge: FRED wins its dates, a Treasury-only date waits for FRED, a disagreement over 0.02 pp is recorded", () => {
  const now = ms("2026-11-28T19:00:00Z");
  const a = mergeUs10y(null, { fred: [{ date: "2026-11-24", value: 4.91 }, { date: "2026-11-25", value: 4.85 }], treasury: [{ date: "2026-11-25", value: 4.85 }, { date: "2026-11-27", value: 4.94 }], now });
  assert.deepEqual(a.observations, [{ date: "2026-11-24", value: 4.91, src: "fred" }, { date: "2026-11-25", value: 4.85, src: "fred" }, { date: "2026-11-27", value: 4.94, src: "treasury" }]);
  assert.deepEqual(a.mismatches, []);
  assert.equal(us10yDue(a, now), "fred_pending", "a Treasury-only date of the last 10 days");
  const b = mergeUs10y(a, { fred: [{ date: "2026-11-27", value: 4.97 }], treasury: [{ date: "2026-11-27", value: 4.94 }], now });
  assert.deepEqual(b.observations.at(-1), { date: "2026-11-27", value: 4.97, src: "fred" });
  assert.deepEqual(b.mismatches.map((m) => m.date), ["2026-11-27"]);
  const c = mergeUs10y(a, { fred: [{ date: "2026-11-27", value: 4.96 }], treasury: [{ date: "2026-11-27", value: 4.94 }], now });
  assert.deepEqual(c.mismatches, [], "0.02 pp is within the tolerance");
  assert.equal(us10yDue(b, now), null, "nothing due");
  assert.equal(us10yDue(b, ms("2026-12-01T00:00:00Z")), "print_due", "Monday's print due");
  assert.equal(us10yDue(null, now), "seed");
});

test("US4. the step: pulls only while due and once an hour; the seed reads FRED's last prints; no key goes to a log", async () => {
  const kv = new MemoryKV();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes("stlouisfed")) return new Response(JSON.stringify({ observations: [{ date: "2026-11-25", value: "4.85" }, { date: "2026-11-24", value: "4.91" }] }), { status: 200 });
    return new Response('Date,"10 Yr"\n11/27/2026,4.94\n11/25/2026,4.85\n', { status: 200 });
  };
  const env = { SIGNAL_CACHE: kv, FRED_API_KEY: "test-placeholder" };
  const now = ms("2026-11-28T19:05:00Z");
  const r = await runUs10yStep(env, { now, fetchImpl });
  assert.deepEqual([r.status, r.due, r.fred, r.treasury, r.observations, r.last_date, r.last_src], ["stored", "seed", "ok", "ok", 3, "2026-11-27", "treasury"]);
  assert.ok(urls[0].includes(`limit=${US10Y_KEEP}`), "the seed reads FRED's last prints");
  assert.ok(!JSON.stringify(r).includes("test-placeholder"), "the result carries no key");
  assert.equal((await runUs10yStep(env, { now: now + 10 * 60_000, fetchImpl })).status, "already_pulled");
  const n = urls.length;
  const r2 = await runUs10yStep(env, { now: now + 3_600_000, fetchImpl });
  assert.equal(r2.due, "fred_pending");
  assert.ok(urls.slice(n)[0].includes("limit=15"), "after the seed, the last 15");
  // Without FRED's key the step is dormant (previews, tests): no request at all.
  const before = urls.length;
  assert.equal((await runUs10yStep({ SIGNAL_CACHE: new MemoryKV() }, { now, fetchImpl })).status, "no_key");
  assert.equal(urls.length, before);
  // FRED down: the Treasury alone keeps the series current.
  const fredDown = async (url) => (String(url).includes("stlouisfed") ? new Response("", { status: 500 }) : fetchImpl(url));
  const r3 = await runUs10yStep({ SIGNAL_CACHE: new MemoryKV(), FRED_API_KEY: "test-placeholder" }, { now, fetchImpl: fredDown });
  assert.deepEqual([r3.status, r3.fred, r3.treasury, r3.last_src], ["stored", "http_500", "ok", "treasury"]);
  // Both down: failed, and the state keeps its old prints.
  const down = async () => new Response("", { status: 503 });
  const r4 = await runUs10yStep(env, { now: ms("2026-12-01T00:30:00Z"), fetchImpl: down });
  assert.equal(r4.status, "failed");
  assert.equal(JSON.parse(await kv.get(US10Y_SAMPLES_KEY)).observations.length, 3);
});

// The readers. Gold's daily closes (22:00Z) and the 10-year's prints for six business days.
const DAYS = ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27"];
const YIELDS = [5.07, 5.04, 4.92, 4.92, 4.91, 4.85, 4.94];
const GOLD = [3600, 3610, 3650, 3640, 3655, 3690, 3670];
const goldDaily = () => ({ candles: DAYS.map((d, i) => ({ time: ms(`${d}T22:00:00Z`) / 1000 - 86400, open_time: "", close_time: `${d}T22:00:00.000Z`, close: GOLD[i] })) });
const usDaily = (mode = "fred") => ({ mode, candles: DAYS.map((d, i) => ({ time: ms(`${d}T00:00:00Z`) / 1000, date: d, close_time: `${d}T21:00:00.000Z`, close: YIELDS[i], src: "fred" })) });
const KEY = (k) => "market-data:v2:series:" + k;

test("US5. the correlations' 10-year row is daily under mode fred (no 4h read), 4h otherwise", async () => {
  const kv = new MemoryKV();
  const reads = [];
  const env = { SIGNAL_CACHE: { get: async (k) => { reads.push(k); return kv.get(k); } } };
  await kv.put(KEY("OANDA:XAUUSD|1D"), JSON.stringify(goldDaily()));
  await kv.put(KEY("TVC:US10Y|4h"), JSON.stringify({ candles: [{ close_time: "2026-11-25T20:00:00.000Z", close: 4.86 }] }));
  await kv.put(KEY(US10Y_DAILY_KEY), JSON.stringify(usDaily()));
  const now = ms("2026-11-28T19:00:00Z");
  const c = await readCorrelations(env, { now });
  const row = c.assets.find((a) => a.id === "us10y");
  assert.deepEqual([row.timeframe, row.date, row.last, row.fresh, row.change["4h"], row.change["1d"], row.change["5d"]], ["1D", "2026-11-27", 4.94, true, null, 9, -10]);
  assert.equal(c.assets.map((a) => a.id).join(","), "dxy,us10y,silver,oil", "the row keeps its place");
  assert.ok(!reads.includes(KEY("TVC:US10Y|4h")), "the frozen 4h series is not read");
  assert.match(c.note, /daily/);
  // mode "tradingview" (the switch back): the 4h row as before.
  await kv.put(KEY(US10Y_DAILY_KEY), JSON.stringify(usDaily("tradingview")));
  const c2 = await readCorrelations(env, { now });
  const row2 = c2.assets.find((a) => a.id === "us10y");
  assert.equal(row2.timeframe, undefined);
  assert.equal(row2.last, 4.86);
  // The pure row: the correlation needs 10 pairs, so a short history gives none.
  const short = dailyYieldRow({ id: "us10y", name: "US 10-year yield", unit: "bp" }, [], [], now);
  assert.deepEqual([short.available, short.last, short.fresh], [false, null, false]);
});

test("US6. the macro drivers read the daily 1-day change and its own freshness rule", () => {
  const newsContext = { dollar: { change_24h_percent: 0.2, as_of: "2026-12-01T08:00:00.000Z" } };
  const row = (date) => ({ assets: [{ id: "us10y", available: true, timeframe: "1D", date, last_close_time: `${date}T21:00:00.000Z`, change: { "1d": 9 } }] });
  // Tuesday 10:00Z: Monday's print is the latest due; a 13-hour-old print would be fresh under 8h too, but Friday's is not.
  const fresh = macroDriversLean({ newsContext, correlations: row("2026-11-30"), now: ms("2026-12-01T10:00:00Z") });
  assert.equal(fresh.stale, false);
  assert.match(fresh.summary, /US 10-year \+9 bp in a day/);
  // Monday 10:00Z: Friday's print is ~37 hours old: stale under the 8-hour rule, fresh under the daily one.
  const weekend = macroDriversLean({ newsContext: { dollar: { change_24h_percent: 0.2, as_of: "2026-11-30T08:00:00.000Z" } }, correlations: row("2026-11-27"), now: ms("2026-11-30T10:00:00Z") });
  assert.match(weekend.summary, /US 10-year \+9 bp in a day/);
  // Tuesday 04:00Z with Friday's print: Monday's is overdue, the 10-year drops out and says why.
  const late = macroDriversLean({ newsContext: { dollar: { change_24h_percent: 0.2, as_of: "2026-12-01T02:00:00.000Z" } }, correlations: row("2026-11-27"), now: ms("2026-12-01T04:00:00Z") });
  assert.match(late.summary, /left out, stale: US 10-year last print 2026-11-27/);
  // The 4h row keeps the 8-hour rule.
  const h4 = macroDriversLean({ newsContext, correlations: { assets: [{ id: "us10y", available: true, last_close_time: "2026-11-30T20:00:00.000Z", change: { "1d": 3 } }] }, now: ms("2026-12-01T10:00:00Z") });
  assert.match(h4.summary, /US 10-year last bar 2026-11-30T20:00:00.000Z/);
});

test("US7. the alerts: stale only while gold trades and the print fails its rule; a mismatch once per date, no levels", async () => {
  const kv = new MemoryKV();
  const env = { SIGNAL_CACHE: kv };
  assert.deepEqual(await us10yIssues(env, ms("2026-12-01T10:00:00Z")), [], "no record, nothing");
  const rec = { ...usDaily(), mismatches: [{ date: "2026-11-27", fred: 4.97, treasury: 4.94 }, { date: "2026-11-10", fred: 4.9, treasury: 4.98 }] };
  await kv.put(KEY(US10Y_DAILY_KEY), JSON.stringify(rec));
  const tue = await us10yIssues(env, ms("2026-12-01T10:00:00Z"));
  assert.deepEqual(tue.map((a) => a.key), ["us10y_series_stale", "us10y_source_mismatch:2026-11-27"]);
  assert.equal(tue[1].one_shot, true);
  assert.deepEqual(tue[1].detail, { date: "2026-11-27", difference_pp: 0.03 });
  assert.ok(!/4\.9/.test(tue[1].subject), "no yield level in the subject");
  const sat = await us10yIssues(env, ms("2026-11-28T12:00:00Z"));
  assert.deepEqual(sat.map((a) => a.key), ["us10y_source_mismatch:2026-11-27"], "gold closed, and Friday's print is fresh anyway");
  await kv.put(KEY(US10Y_DAILY_KEY), JSON.stringify({ ...rec, mode: "tradingview" }));
  assert.deepEqual(await us10yIssues(env, ms("2026-12-01T10:00:00Z")), [], "mode tradingview: no daily alerts");
});
