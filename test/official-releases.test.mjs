// TV-exit #9 (2026-11-28): the official first prints (BLS v2, FRED) as the calendar's second source and cross-check.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OFFICIAL_SERIES, officialFor, expectedPeriod, officialValue, blsObservations, fredObservations, ffNumber, fetchOfficial, knownGap } from "../src/official-releases.mjs";
import { applyOfficialReleases, upsertReleases, resetEconSchemaCacheForTests, refreshEconReleases } from "../src/econ-releases.mjs";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args.map((v) => (v === undefined ? null : v))),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
const kv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, String(v)); } }; };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
// Synthetic numbers only (not real releases).
const monthly = (start, values) => values.map((v, i) => { const d = new Date(Date.UTC(start[0], start[1] - 1 + i, 1)); return { date: d.toISOString().slice(0, 10), value: v }; });

test("OR-1 the map: each ForexFactory title to its stored series; the known gaps", () => {
  assert.equal(officialFor("Non-Farm Employment Change").title, "Non Farm Payrolls");
  assert.equal(officialFor("CPI m/m").title, "Inflation Rate MoM");
  assert.equal(officialFor("Core CPI m/m").title, "Core Inflation Rate MoM");
  assert.equal(officialFor("JOLTS Job Openings").title, "JOLTs Job Openings");
  assert.equal(officialFor("Personal Income m/m").title, "Personal Income MoM");
  assert.equal(officialFor("Advance GDP q/q").key, "gdp");
  assert.equal(officialFor("ISM Manufacturing PMI"), null);
  assert.equal(knownGap("ISM Manufacturing PMI") && knownGap("ISM Services PMI") && knownGap("CB Consumer Confidence") && knownGap("Existing Home Sales"), true);
  assert.equal(knownGap("JOLTS Job Openings"), false, "JOLTs is covered now");
  assert.equal(new Set(OFFICIAL_SERIES.map((s) => s.key)).size, OFFICIAL_SERIES.length);
  assert.ok(OFFICIAL_SERIES.every((s) => ["bls", "fred"].includes(s.src) && ["level", "diff", "mom", "yoy"].includes(s.tf)));
});

test("OR-2 the reference period a release expects, and the transforms on the first print only", () => {
  const nfp = officialFor("Non-Farm Employment Change"), jolts = officialFor("JOLTS Job Openings"), gdp = officialFor("GDP q/q");
  const dec4 = Date.parse("2026-12-04T13:30:00Z");
  assert.equal(expectedPeriod(nfp, dec4), "2026-11");
  assert.equal(expectedPeriod(jolts, dec4), "2026-10", "JOLTs is two months back");
  assert.equal(expectedPeriod(gdp, Date.parse("2026-11-25T13:30:00Z")), "2026-Q3");
  assert.equal(expectedPeriod(gdp, Date.parse("2027-01-28T13:30:00Z")), "2026-Q4");
  // NFP: the change of the level, in persons.
  assert.deepEqual(officialValue(nfp, monthly([2026, 9], [100000, 100050, 100114]), dec4), { value: 64000, period: "2026-11" });
  assert.equal(officialValue(nfp, monthly([2026, 8], [100000, 100050, 100114]), dec4), null, "the newest is October: not released yet");
  // CPI m/m and y/y, one decimal.
  const cpi = officialFor("CPI m/m"), cpiY = officialFor("CPI y/y");
  assert.deepEqual(officialValue(cpi, monthly([2026, 10], [300, 300.9]), Date.parse("2026-12-10T13:30:00Z")), { value: 0.3, period: "2026-11" });
  const year = monthly([2025, 11], [290, 291, 292, 293, 294, 295, 296, 297, 298, 299, 300, 301, 300.15]);
  assert.deepEqual(officialValue(cpiY, year, Date.parse("2026-12-10T13:30:00Z")), { value: 3.5, period: "2026-11" });
  assert.equal(officialValue(gdp, [{ date: "2026-04-01", value: 1.5 }, { date: "2026-07-01", value: 4.3 }], Date.parse("2026-11-25T13:30:00Z")).value, 4.3);
});

test("OR-3 BLS and FRED observations; ForexFactory numbers in the stored units", () => {
  assert.deepEqual(blsObservations([{ year: "2026", period: "M11", value: "5" }, { year: "2026", period: "M13", value: "9" }, { year: "2026", period: "M10", value: "4" }]), [{ date: "2026-10-01", value: 4 }, { date: "2026-11-01", value: 5 }]);
  assert.deepEqual(fredObservations([{ date: "2026-11-01", value: "2" }, { date: "2026-10-01", value: "." }, { date: "2026-09-01", value: "1" }]), [{ date: "2026-09-01", value: 1 }, { date: "2026-11-01", value: 2 }]);
  assert.deepEqual(["55K", "1.31M", "0.3%", "-0.2%", "4.1%", "", "n/a"].map(ffNumber), [55000, 1310000, 0.3, -0.2, 4.1, null, null]);
});

test("OR-4 the fetch: BLS with its key, FRED only once the series was updated after the release; no key, no call", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    if (String(url).includes("api.bls.gov")) return json({ status: "REQUEST_SUCCEEDED", Results: { series: [{ data: [{ year: "2026", period: "M11", value: "5" }] }] } });
    if (String(url).includes("/fred/series?")) return json({ seriess: [{ last_updated: "2026-11-25 07:31:00-06" }] });
    return json({ observations: [{ date: "2026-10-01", value: "1.5" }] });
  };
  const env = { BLS_API_KEY: "k-bls", FRED_API_KEY: "k-fred" };
  const bls = await fetchOfficial(env, officialFor("CPI m/m"), Date.parse("2026-12-10T13:30:00Z"), { fetcher });
  assert.deepEqual(bls.observations, [{ date: "2026-11-01", value: 5 }]);
  assert.equal(calls[0].body.registrationkey, "k-bls");
  const fredLate = await fetchOfficial(env, officialFor("Personal Income m/m"), Date.parse("2026-11-25T13:30:00Z"), { fetcher });
  assert.deepEqual(fredLate.observations, [{ date: "2026-10-01", value: 1.5 }], "updated 13:31 UTC, after the 13:30 release");
  const fredOld = await fetchOfficial(env, officialFor("Personal Income m/m"), Date.parse("2026-11-26T13:30:00Z"), { fetcher });
  assert.deepEqual(fredOld, { error: "not_updated" });
  const before = calls.length;
  assert.deepEqual(await fetchOfficial({}, officialFor("CPI m/m"), Date.now(), { fetcher }), { error: "no_key" });
  assert.equal(calls.length, before);
  assert.deepEqual(await fetchOfficial(env, officialFor("CPI m/m"), Date.now(), { fetcher: async () => { throw new Error("down"); } }), { error: "fetch_failed" });
});

test("OR-5 the sweep step: stores a value MQL5 did not give, agrees within tolerance, replaces and records a disagreement, once per release", async () => {
  resetEconSchemaCacheForTests();
  const db = fakeD1();
  const T = "2026-12-04T13:30:00.000Z";
  // MQL5 already gave the unemployment rate; NFP came wrong; JOLTs not at all.
  await upsertReleases(db, [
    { title: "Unemployment Rate", time: T, currency: "USD", actual: 4.2, forecast: 4.1 },
    { title: "Non Farm Payrolls", time: T, currency: "USD", actual: 64000, forecast: 50000 }
  ]);
  const series = { LNS14000000: [4.1, 4.2], CES0000000001: [100000, 100119], JTS000000000000000JOL: [7000, 7300] };
  const fetcher = async (_url, init) => {
    const id = JSON.parse(init.body).seriesid[0];
    const vals = series[id];
    const start = id === "JTS000000000000000JOL" ? 9 : 10; // JOLTs ends in October
    return json({ status: "REQUEST_SUCCEEDED", Results: { series: [{ data: vals.map((v, i) => ({ year: "2026", period: `M${String(start + i).padStart(2, "0")}`, value: String(v) })) }] } });
  };
  const events = [
    { title: "Unemployment Rate", currency: "USD", impact: "High", time: T, forecast: "4.1%", previous: "4.1%" },
    { title: "Non-Farm Employment Change", currency: "USD", impact: "High", time: T, forecast: "50K", previous: "50K" },
    { title: "JOLTS Job Openings", currency: "USD", impact: "High", time: T, forecast: "7.10M", previous: "7.00M" },
    { title: "ISM Manufacturing PMI", currency: "USD", impact: "High", time: T, forecast: "48.5", previous: "48.2" }
  ];
  const env = { DB: db, SIGNAL_CACHE: kv(), BLS_API_KEY: "k" };
  const now = Date.parse(T) + 20 * 60_000;
  const r = await applyOfficialReleases(env, { now, gatedEvents: events, fetcher });
  assert.deepEqual([r.checked, r.stored, r.agreed, r.replaced], [3, 1, 1, 1]);
  const row = (title) => db.raw.prepare("SELECT actual, forecast FROM econ_releases WHERE title = ? AND time = ?").get(title, T);
  assert.equal(row("Non Farm Payrolls").actual, 119000, "the official first print replaced the MQL5 value");
  assert.deepEqual({ ...row("JOLTs Job Openings") }, { actual: 7300000, forecast: 7100000 }, "stored with ForexFactory's forecast in the series' units");
  assert.equal(row("Unemployment Rate").actual, 4.2);
  const checks = db.raw.prepare("SELECT series_key, agrees FROM econ_official_checks ORDER BY series_key").all().map((x) => [x.series_key, x.agrees]);
  assert.deepEqual(checks, [["jolts", 1], ["nfp", 0], ["unemployment", 1]]);
  // Once per release; nothing before 15 minutes or after 3 hours.
  const again = await applyOfficialReleases(env, { now: now + 30 * 60_000, gatedEvents: events, fetcher });
  assert.equal(again.checked, 0);
  assert.equal((await applyOfficialReleases({ ...env, SIGNAL_CACHE: kv() }, { now: Date.parse(T) + 10 * 60_000, gatedEvents: [{ ...events[2], time: "2026-12-05T13:30:00.000Z" }], fetcher })).checked, 0);
  assert.deepEqual(await applyOfficialReleases({ ...env, OFFICIAL_RELEASES: "off" }, { now, gatedEvents: events, fetcher }), { status: "off" });
});

test("OR-6 not released yet: asked again 10 minutes later, nothing stored; the econ sweep runs the step", async () => {
  resetEconSchemaCacheForTests();
  const db = fakeD1();
  const T = "2026-12-04T13:30:00.000Z";
  let asked = 0;
  const fetcher = async () => { asked++; return json({ status: "REQUEST_SUCCEEDED", Results: { series: [{ data: [{ year: "2026", period: "M10", value: "4.1" }] }] } }); };
  const events = [{ title: "Unemployment Rate", currency: "USD", impact: "High", time: T }];
  const env = { DB: db, SIGNAL_CACHE: kv(), BLS_API_KEY: "k", CALENDAR_SOURCE: "mt5" };
  const now = Date.parse(T) + 20 * 60_000;
  const r = await refreshEconReleases(env, { now, gatedEvents: events, readMt5: async () => [], fetcher });
  assert.deepEqual([r.official.waiting, r.official.checked], [1, 0]);
  await refreshEconReleases(env, { now: now + 5 * 60_000, gatedEvents: events, readMt5: async () => [], fetcher });
  assert.equal(asked, 1, "within 10 minutes: not asked again");
  await refreshEconReleases(env, { now: now + 11 * 60_000, gatedEvents: events, readMt5: async () => [], fetcher });
  assert.equal(asked, 2);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM econ_releases WHERE actual IS NOT NULL").get().n, 0);
});
