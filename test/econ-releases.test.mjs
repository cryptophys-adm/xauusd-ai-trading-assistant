import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  surpriseOf, reactionOf, horizonStats, upsertReleases, refreshEconReleases, calendarIntel, releaseKey, seriesOf,
  resetEconSchemaCacheForTests, MIN_HORIZON_SAMPLES, applyMt5Actuals
} from "../src/econ-releases.mjs";
import { calendarOutlook, matchRelease, projectEvent } from "../src/calendar-agent.mjs";
import { calendarBiasRule, dueSessions } from "../src/macro-room.mjs";
import { calendarContextOf, contextCautions } from "../src/decision-engine.mjs";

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
const CPI = "2026-11-10T13:30:00.000Z";

test("the surprise: actual against forecast, in the series' own spread; its effect on gold by the event's rule", () => {
  const hot = surpriseOf({ title: "CPI m/m", actual: 0.4, forecast: 0.3, previous: 0.3 });
  assert.equal(hot.surprise, 0.1);
  assert.equal(hot.gold_direction, -1, "hotter inflation weighs on gold");
  assert.equal(hot.surprise_z, 3, "a tenth of the forecast is the fallback scale (0.03), within +-3");
  assert.match(hot.basis, /fewer than 6/);
  const past = [0.1, -0.1, 0, 0.2, -0.1, 0.1, 0];
  const z = surpriseOf({ title: "CPI m/m", actual: 0.4, forecast: 0.3 }, past);
  assert.ok(z.surprise_z > 0.5 && z.surprise_z < 2, JSON.stringify(z));
  assert.match(z.basis, /7 past surprises/);
  assert.equal(surpriseOf({ title: "Unemployment Rate", actual: 4.3, forecast: 4.1 }).gold_direction, 1, "more unemployment lifts gold");
  assert.equal(surpriseOf({ title: "Fed Chair Powell Speaks", actual: null, forecast: null }), null, "a speech has no number");
  assert.equal(surpriseOf({ title: "CPI m/m", actual: 0.3, forecast: 0.3 }).gold_direction, 0, "in line: no effect");
  assert.equal(seriesOf("CPI m/m (Oct)"), seriesOf("CPI m/m (Nov)"), "the same indicator across months");
  assert.match(releaseKey({ title: "CPI m/m", time: CPI }), /^USD:2026-11-10T13:30:cpi-m-m$/);
});

/** 1H columns from `start` with closes from fn(i), each bar opening at the previous close. */
function bars(start, n, fn) {
  const t = [], o = [], h = [], l = [], c = [];
  for (let i = 0; i < n; i++) { const x = fn(i), open = i ? fn(i - 1) : x; t.push(start / 1000 + i * 3600); o.push(open); h.push(Math.max(open, x) + 1); l.push(Math.min(open, x) - 1); c.push(x); }
  return { t, o, h, l, c };
}

test("gold's reaction after a release, in ATR and signed by the rule; the learned horizon per event kind", () => {
  const start = Date.parse("2026-11-09T00:00:00Z");
  // Flat for 37 hours, then a fall of 2 per hour after the 13:30 release (13:00 bar is index 37).
  const b = bars(start, 80, (i) => (i < 37 ? 4000 : 4000 - 2 * (i - 36)));
  const rx = reactionOf({ time: CPI, gold_direction: -1 }, b);
  assert.ok(rx.atr > 0);
  assert.ok(rx.signed["1h"] > 0 && rx.signed["4h"] > rx.signed["1h"], "gold fell, the way the rule said, more over time");
  assert.equal(reactionOf({ time: "2026-12-01T00:00:00Z", gold_direction: -1 }, b), null, "outside the history");
  assert.equal(reactionOf({ time: "2026-11-09T05:00:00Z", gold_direction: -1 }, b), null, "no ATR before the first 15 hours");
  // Six inflation releases: the rule holds at 1 to 4 hours, fades by 8 and reverses by 24.
  const row = (s) => ({ kind: "inflation", gold_direction: -1, reaction_json: JSON.stringify({ signed: s }) });
  const rows = Array.from({ length: 6 }, (_, i) => row({ "1h": 0.5, "2h": 0.8, "4h": i < 5 ? 0.6 : -0.2, "8h": i < 2 ? 0.3 : -0.4, "24h": -0.5 }));
  const st = horizonStats(rows).inflation;
  assert.equal(st.samples, 6);
  // Owner 2026-11-12 ("pakai peak"): the qualifying hour with the largest mean move (2h: +0.8, 100 %), not the
  // longest one (4h: +0.47, 83 %).
  assert.deepEqual([st.horizon_hours, st.hit_rate, st.mean_atr], [2, 1, 0.8], "the peak among the hours where gold followed the rule 55% of the time");
  assert.deepEqual([st.peak.at, st.peak.mean_atr], ["2h", 0.8]);
  assert.equal(horizonStats(rows.slice(0, MIN_HORIZON_SAMPLES - 1)).inflation.horizon_hours, null, "too few releases: the fixed horizon stands");
});

test("the sweep: the released value right after the event, a history window an hour, reactions from the 1H history; never throws", async () => {
  resetEconSchemaCacheForTests();
  const now = Date.parse(CPI) + 10 * 60_000; // 13:40, the first sweep after the release (minute 40 >= 25: no back-fill)
  const calls = [];
  const env = {
    DB: fakeD1(), SIGNAL_CACHE: kv(),
    NEWS_INGESTION: {
      economicCalendar: async (req) => { calls.push(req); return { status: 200, body: { events: [{ title: "CPI m/m", time: CPI, currency: "USD", importance: 1, actual: 0.4, forecast: 0.3, previous: 0.3, unit: "%" }, { title: "Core CPI m/m", time: CPI, currency: "USD", importance: 1, actual: 0.3, forecast: 0.3, previous: 0.2 }] } }; },
      // TradingView cleanup, step 1: gold's history is never pulled from TradingView any more.
      goldHistory: async () => { throw new Error("goldHistory must not be called"); }
    }
  };
  // The stored 1H history (pulled from TradingView until 2026-11-26).
  await env.SIGNAL_CACHE.put("econ:gold-1h-history:v1", JSON.stringify(bars(Date.parse("2026-11-09T00:00:00Z"), 80, (i) => 4000 - i)));
  const gated = [{ title: "CPI m/m", currency: "USD", impact: "High", time: CPI }];
  const r = await refreshEconReleases(env, { now, gatedEvents: gated });
  assert.equal(r.status, "ok", JSON.stringify(r));
  assert.deepEqual(r.live, { day: "2026-11-10", events: 2 });
  assert.deepEqual(calls[0], { date_from: "2026-11-10T00:00:00Z", date_to: "2026-11-10T23:59:59Z", currencies: "USD", min_importance: 1 });
  assert.equal(r.backfill, null, "back-fill only at the first sweep of the hour");
  assert.equal((await refreshEconReleases(env, { now: now + 60_000, gatedEvents: gated })).live, null, "the actual is stored: no second pull");
  const intel = await calendarIntel(env, { now });
  const cpi = intel.releases.find((x) => x.title === "CPI m/m");
  assert.deepEqual([cpi.actual, cpi.forecast, cpi.gold_direction], [0.4, 0.3, -1]);
  // The back-fill at the next hour's first sweep: one 14-day window back.
  const hourly = await refreshEconReleases(env, { now: Date.parse("2026-11-10T14:10:00Z"), gatedEvents: [] });
  assert.match(hourly.backfill.from, /^2026-10-27/);
  // Reactions once 25 hours have passed.
  const later = await refreshEconReleases(env, { now: Date.parse("2026-11-11T15:10:00Z"), gatedEvents: [] });
  assert.ok(later.reactions >= 1, JSON.stringify(later));
  assert.ok(env.DB.raw.prepare("SELECT reaction_json FROM econ_releases WHERE title = 'CPI m/m'").get().reaction_json.includes("signed"));
  assert.equal((await refreshEconReleases({}, { now })).status, "unavailable");
  resetEconSchemaCacheForTests();
  const broken = await refreshEconReleases({ DB: fakeD1(), SIGNAL_CACHE: kv(), NEWS_INGESTION: { economicCalendar: async () => { throw new Error("down"); } } }, { now, gatedEvents: gated });
  assert.equal(broken.live.error, "down", "a gateway failure is reported, not thrown");
});

test("the Calendar Agent after the release: actual, surprise, the rule's effect and the learned horizon; the macro room and the engine follow it", () => {
  const event = { title: "CPI m/m", currency: "USD", impact: "High", time: CPI, forecast: "0.3%", previous: "0.3%" };
  const release = { title: "CPI m/m", time: CPI, kind: "inflation", actual: 0.4, forecast: 0.3, previous: 0.3, unit: "%", surprise: 0.1, surprise_z: 1.8, gold_direction: -1 };
  const stat = { samples: 12, horizon_hours: 6, horizons: { "6h": { hit_rate: 0.67 } }, peak: { at: "2h", mean_atr: 0.9, hit_rate: 0.75 } };
  assert.equal(matchRelease(event, [release]), release);
  const now = Date.parse(CPI) + 3 * 3_600_000;
  const p = projectEvent(event, now, { release, stat });
  assert.equal(p.status, "released");
  assert.equal(p.horizon.hours_after, 6, "the learned horizon replaces the fixed 4 hours");
  assert.match(p.text, /actual 0\.4% against a forecast of 0\.3% \(a surprise of \+1\.8 standard deviations\), so by rule gold down/);
  assert.match(p.text, /12 past releases of this kind gold moved the rule's way 67% of the time 6 hours after, its strongest reaction, so the release's effect is weighed until then/);
  assert.equal(projectEvent(event, Date.parse(CPI) + 5 * 3_600_000, {}).status, "past", "without a learned horizon the fixed 4 hours stand");
  const outlook = calendarOutlook([event], now, { intel: { releases: [release], stats: { inflation: stat } } });
  assert.equal(outlook.surprise_lean, -1, "a large surprise inside its horizon: gold down");
  assert.equal(calendarBiasRule(outlook), "BEARISH", "the Calendar Agent's bias follows the surprise by rule after the release");
  assert.equal(calendarBiasRule(calendarOutlook([event], now, {})), null, "without the released value the agent stays free");
  const ctx = calendarContextOf(outlook);
  assert.equal(ctx.released[0].release.surprise_z, 1.8);
  assert.match(contextCautions(1, { calendar: ctx }).join(" | "), /CPI m\/m surprised \+1\.8 standard deviations, which by its rule weighs on gold, against a long, inside its 6-hour horizon/);
  assert.deepEqual(contextCautions(-1, { calendar: ctx }), [], "with the short: no caution");
  // The macro room meets again 2 hours after the release.
  const due = dueSessions({ events: [event], now: Date.parse(CPI) + 2 * 3_600_000 + 60_000, done: new Set([`event:${CPI}`]) });
  assert.deepEqual(due.map((s) => s.kind), ["event_follow_up"]);
});

test("upserts keep the first actual and never invent one", async () => {
  resetEconSchemaCacheForTests();
  const db = fakeD1();
  await upsertReleases(db, [{ title: "NFP", time: CPI, currency: "USD", forecast: 150000 }]);
  await upsertReleases(db, [{ title: "NFP", time: CPI, currency: "USD", actual: 210000, forecast: 150000 }]);
  await upsertReleases(db, [{ title: "NFP", time: CPI, currency: "USD", forecast: 150000 }]);
  const row = db.raw.prepare("SELECT actual, gold_direction FROM econ_releases").get();
  assert.deepEqual({ ...row }, { actual: 210000, gold_direction: -1 }, "stronger hiring weighs on gold; a later answer without the actual keeps it");
  assert.equal(await upsertReleases(db, [{ title: "ECB rate", time: CPI, currency: "EUR", actual: 2 }]), 0, "USD only");
});

test("production 2026-11-10: TradingView's titles: Non Farm Payrolls is a jobs release; the core and the headline print are matched apart", async () => {
  const { ruleOf } = await import("../src/calendar-agent.mjs");
  assert.equal(ruleOf("Non Farm Payrolls").kind, "jobs");
  assert.equal(surpriseOf({ title: "Non Farm Payrolls", actual: 165000, forecast: 65000 }).gold_direction, -1, "stronger hiring weighs on gold");
  const releases = [
    { title: "Inflation Rate MoM", time: CPI, kind: "inflation", actual: 0.4, forecast: 0.3 },
    { title: "Core Inflation Rate MoM", time: CPI, kind: "inflation", actual: 0.3, forecast: 0.2 },
    { title: "Inflation Rate YoY", time: CPI, kind: "inflation", actual: 3.1, forecast: 3.0 }
  ];
  assert.equal(matchRelease({ title: "Core CPI m/m", time: CPI }, releases).title, "Core Inflation Rate MoM");
  assert.equal(matchRelease({ title: "CPI m/m", time: CPI }, releases).title, "Inflation Rate MoM");
  assert.equal(matchRelease({ title: "CPI y/y", time: CPI }, releases).title, "Inflation Rate YoY");
  // Production 2026-11-13: only the headline was listed; the core event gets no release, not the headline's.
  assert.equal(matchRelease({ title: "Core PPI m/m", time: CPI }, [{ title: "PPI MoM", time: CPI, kind: "inflation", actual: 0.3, forecast: 0.4 }]), null);
  assert.equal(matchRelease({ title: "PPI m/m", time: CPI }, [{ title: "PPI MoM", time: CPI, kind: "inflation", actual: 0.3, forecast: 0.4 }]).title, "PPI MoM");
  // A stored "other" row is re-classified at the next sweep.
  resetEconSchemaCacheForTests();
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv() };
  env.DB.raw.exec("CREATE TABLE IF NOT EXISTS econ_releases (release_key TEXT PRIMARY KEY, series TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, currency TEXT NOT NULL, time TEXT NOT NULL, importance INTEGER, actual REAL, forecast REAL, previous REAL, unit TEXT, surprise REAL, surprise_z REAL, gold_direction INTEGER, reaction_json TEXT, fetched_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
  env.DB.raw.prepare("INSERT INTO econ_releases (release_key, series, kind, title, currency, time, actual, forecast, surprise, gold_direction, fetched_at, updated_at) VALUES ('k', 's', 'other', 'Non Farm Payrolls', 'USD', ?, 165000, 65000, 100000, -1, 'x', 'x')").run("2026-11-06T13:30:00.000Z");
  await refreshEconReleases(env, { now: Date.parse("2026-11-10T18:40:00Z"), gatedEvents: [] });
  assert.equal(env.DB.raw.prepare("SELECT kind FROM econ_releases").get().kind, "jobs");
});

test("MT5 fallback stage 2: while TradingView's calendar is down, the broker terminal's released value fills the waiting row of the same minute and kind", async () => {
  resetEconSchemaCacheForTests();
  const NFP = "2026-11-06T13:30:00.000Z";
  const db = fakeD1();
  // TradingView's row, released value not yet in (its own title).
  await upsertReleases(db, [{ title: "Non Farm Payrolls", time: NFP, currency: "USD", importance: 1, forecast: 50, previous: 22 }]);
  const n = await applyMt5Actuals(db, [{ title: "Nonfarm Payrolls", time: NFP, currency: "USD", actual: 119, forecast: 50, previous: 22, source: "mt5" }, { title: "No value yet", time: NFP, currency: "USD", actual: null }]);
  assert.equal(n, 1, "only an event with a released value");
  const rows = db.raw.prepare("SELECT title, actual, forecast FROM econ_releases").all();
  assert.deepEqual(rows.map((r) => [r.title, r.actual, r.forecast]), [["Non Farm Payrolls", 119, 50]], "one row, TradingView's title, the broker's value");
  await applyMt5Actuals(db, [{ title: "Initial Jobless Claims", time: "2026-11-06T13:31:00.000Z", currency: "USD", actual: 210, forecast: 215 }]);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM econ_releases").get().n, 2, "no waiting row of its kind: stored under its own title");

  // The sweep: TradingView's calendar fails, the MT5 events of the day are used.
  resetEconSchemaCacheForTests();
  const now = Date.parse(NFP) + 10 * 60_000;
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv(), NEWS_INGESTION: { economicCalendar: async () => ({ status: 503, body: { error: "mcp_quota_cooldown_active" } }) } };
  const seen = [];
  const readMt5 = async (_env, range) => { seen.push(range); return [{ title: "Nonfarm Payrolls", time: NFP, currency: "USD", actual: 119, forecast: 50, previous: 22, source: "mt5" }]; };
  const r = await refreshEconReleases(env, { now, gatedEvents: [{ title: "Non-Farm Employment Change", currency: "USD", impact: "High", time: NFP }], readMt5 });
  assert.deepEqual(r.live, { day: "2026-11-06", source: "mt5", tradingview_error: "mcp_quota_cooldown_active", events: 1 });
  assert.deepEqual(seen[0], { fromMs: Date.parse("2026-11-06T00:00:00Z"), toMs: Date.parse("2026-11-06T23:59:59Z") });
  resetEconSchemaCacheForTests();
  const none = await refreshEconReleases({ DB: fakeD1(), SIGNAL_CACHE: kv(), NEWS_INGESTION: env.NEWS_INGESTION }, { now, gatedEvents: [{ title: "x", currency: "USD", impact: "High", time: NFP }], readMt5: async () => [] });
  assert.deepEqual(none.live, { day: "2026-11-06", error: "mcp_quota_cooldown_active" }, "nothing from the broker: the error stands");
});

test("ER-TV1 (TradingView cleanup, step 1): gold's 1H history grows from the pull adapter's 1H series and is kept without expiry; no TradingView pull", async () => {
  const { goldHistoryForTests } = await import("../src/econ-releases.mjs");
  const store = kv();
  const puts = [];
  const spy = { get: store.get, put: async (k, v, opts) => { puts.push({ k, opts }); return store.put(k, v); } };
  const start = Date.parse("2026-11-09T00:00:00Z");
  await store.put("econ:gold-1h-history:v1", JSON.stringify(bars(start, 10, (i) => 4000 + i)));
  // The adapter's 1H series overlaps the last two stored hours and adds three new ones.
  const candles = Array.from({ length: 5 }, (_, i) => ({ open_time: new Date(start + (8 + i) * 3_600_000).toISOString(), open: 5000 + i, high: 5001 + i, low: 4999 + i, close: 5000 + i }));
  await store.put("market-data:v2:series:OANDA:XAUUSD|1h", JSON.stringify({ candles }));
  const env = { SIGNAL_CACHE: spy, NEWS_INGESTION: { goldHistory: async () => { throw new Error("goldHistory must not be called"); } } };
  const h = await goldHistoryForTests(env);
  assert.equal(h.t.length, 13, "10 stored + 3 new hours");
  assert.equal(h.c[8], 5000, "the adapter's bar wins on an overlapping hour");
  assert.equal(puts.length, 1);
  assert.equal(puts[0].k, "econ:gold-1h-history:v1");
  assert.equal(puts[0].opts, undefined, "no expiry: the history is kept");
  assert.equal(JSON.parse(store.m.get("econ:gold-1h-history:v1")).t.length, 13);
  // Nothing new: no write.
  await goldHistoryForTests(env);
  assert.equal(puts.length, 1, "written back only when it gained an hour");
  // No stored history and no series: null, no throw.
  assert.equal(await goldHistoryForTests({ SIGNAL_CACHE: kv() }), null);
});

test("CG1 (2026-11-27): an MQL5 value goes to a stored row only when its period and scale agree; otherwise it gets its own MQL5 title and series", async () => {
  const { periodOf, sameScale, mt5RowMatches, MT5_TITLE_SUFFIX, seriesOf } = await import("../src/econ-releases.mjs");
  assert.deepEqual(["Core PCE Price Index m/m", "Core PCE Price Index MoM", "PCE Price Index y/y", "GDP Growth Rate QoQ 2nd Est", "GDP q/q", "Housing Starts"].map(periodOf), ["mm", "mm", "yy", "qq", "qq", null]);
  assert.equal(sameScale(1.3, 1_320_000), false, "Housing Starts: millions against units");
  assert.equal(sameScale(0.3, 0.2), true);
  assert.equal(sameScale(-118.4, -134.9), true);
  assert.equal(sameScale(null, 1), null);
  // Production pairs (D1, 2026-11-18 and 11-25): the same minute, the same indicator, other units or another period.
  assert.equal(mt5RowMatches({ title: "Housing Starts", forecast: 1.3, actual: 1.309 }, { title: "Housing Starts", forecast: 1_320_000 }), false, "scale");
  assert.equal(mt5RowMatches({ title: "PCE Price Index y/y", forecast: 3.7, actual: 3.8 }, { title: "PCE Price Index MoM", forecast: 0.3 }), false, "period");
  assert.equal(mt5RowMatches({ title: "Core PCE Price Index m/m", forecast: 0.3, actual: 0.3 }, { title: "Core PCE Price Index MoM", forecast: 0.3 }), true);
  assert.equal(mt5RowMatches({ title: "Durable Goods Orders m/m", forecast: 0.4, actual: 0.2 }, { title: "Durable Goods Orders MoM", forecast: 0.5 }), true);
  assert.equal(mt5RowMatches({ title: "Housing Starts m/m", actual: 9.9 }, { title: "Housing Starts", forecast: 1_320_000 }), false, "the only row of the minute is guarded too");
  // The replay's wrong pairs (2026-11-05..25): another series of the same kind is never matched.
  const { titlesAgree } = await import("../src/econ-releases.mjs");
  for (const [a, b] of [["CPI m/m", "Core Inflation Rate MoM"], ["U6 Unemployment Rate", "Unemployment Rate"], ["Michigan Consumer Expectations", "Michigan Consumer Sentiment Prel"],
    ["Core Retail Sales m/m", "Retail Sales MoM"], ["Retail Control m/m", "Retail Sales MoM"], ["Import Price Index m/m", "Retail Sales MoM"], ["Core Durable Goods Orders m/m", "Durable Goods Orders MoM"],
    ["GDP Sales q/q", "GDP Growth Rate QoQ 2nd Est"], ["Private Nonfarm Payrolls", "Non Farm Payrolls"], ["PCE Price Index m/m", "Core PCE Price Index MoM"]]) assert.equal(titlesAgree(a, b), false, `${a} / ${b}`);
  for (const [a, b] of [["Core CPI m/m", "Core Inflation Rate MoM"], ["CPI m/m", "Inflation Rate MoM"], ["Unemployment Rate", "Unemployment Rate"], ["Michigan Consumer Sentiment", "Michigan Consumer Sentiment Prel"],
    ["PPI m/m", "PPI MoM"], ["Retail Sales m/m", "Retail Sales MoM"], ["Durable Goods Orders m/m", "Durable Goods Orders MoM"], ["Core PCE Price Index m/m", "Core PCE Price Index MoM"],
    ["GDP q/q", "GDP Growth Rate QoQ 2nd Est"], ["Nonfarm Payrolls", "Non Farm Payrolls"], ["Personal Spending m/m", "Personal Spending MoM"]]) assert.equal(titlesAgree(a, b), true, `${a} / ${b}`);
  assert.equal(mt5RowMatches({ title: "Core PCE Price Index m/m", actual: 0.3 }, { title: "Core PCE Price Index MoM" }), false, "nothing to compare: refused");
  assert.notEqual(seriesOf(`Housing Starts${MT5_TITLE_SUFFIX}`), seriesOf("Housing Starts"), "its own series history");

  resetEconSchemaCacheForTests();
  const T = "2026-11-18T13:30:00.000Z";
  const db = fakeD1();
  await upsertReleases(db, [{ title: "Housing Starts", time: T, currency: "USD", importance: 1, forecast: 1_320_000, previous: 1_300_000 }, { title: "PCE Price Index MoM", time: T, currency: "USD", importance: 1, forecast: 0.3, previous: 0.2 }]);
  await applyMt5Actuals(db, [
    { title: "Housing Starts", time: T, currency: "USD", actual: 1.309, forecast: 1.3, previous: 1.31, source: "mt5" },
    { title: "PCE Price Index y/y", time: T, currency: "USD", actual: 3.8, forecast: 3.7, previous: 3.6, source: "mt5" },
    { title: "PCE Price Index m/m", time: T, currency: "USD", actual: 0.4, forecast: 0.3, previous: 0.2, source: "mt5" }
  ]);
  const rows = db.raw.prepare("SELECT title, actual, forecast FROM econ_releases ORDER BY title").all().map((r) => [r.title, r.actual, r.forecast]);
  assert.deepEqual(rows, [
    ["Housing Starts", null, 1_320_000],
    ["Housing Starts MQL5", 1.309, 1.3],
    ["PCE Price Index MoM", 0.4, 0.3],
    ["PCE Price Index y/y MQL5", 3.8, 3.7]
  ], "the m/m value fills TradingView's MoM row; the other-scale and other-period values keep their own titles");
});

// ---------------------------------------------------------------- TV-exit #5 (2026-11-28): CALENDAR_SOURCE "mt5"
test("CAL5-1 (TV-exit #5): under mt5 the live step reads the MQL5 calendar, never TradingView; a value takes its series' stored title", async () => {
  const { calendarSource } = await import("../src/econ-releases.mjs");
  assert.equal(calendarSource({}), "tradingview");
  assert.equal(calendarSource({ CALENDAR_SOURCE: " MT5 " }), "mt5");
  resetEconSchemaCacheForTests();
  const T = "2026-12-04T13:30:00.000Z";
  const db = fakeD1();
  // Last month's release, stored from TradingView under its own title.
  await upsertReleases(db, [{ title: "Non Farm Payrolls", time: "2026-11-06T13:30:00.000Z", currency: "USD", actual: 119, forecast: 50, previous: 22 }]);
  let tvCalls = 0;
  const env = { DB: db, SIGNAL_CACHE: kv(), CALENDAR_SOURCE: "mt5", NEWS_INGESTION: { economicCalendar: async () => { tvCalls++; return { status: 200, body: { events: [] } }; } } };
  const readMt5 = async () => [{ title: "Nonfarm Payrolls", time: T, currency: "USD", actual: 64, forecast: 55, previous: 119, source: "mt5" }];
  const now = Date.parse(T) + 10 * 60_000; // minute 40: no hourly step
  const r = await refreshEconReleases(env, { now, gatedEvents: [{ title: "Non-Farm Employment Change", currency: "USD", impact: "High", time: T }], readMt5 });
  assert.equal(tvCalls, 0, "no TradingView call");
  assert.deepEqual([r.source, r.live], ["mt5", { day: "2026-12-04", source: "mt5", events: 1 }]);
  const rows = db.raw.prepare("SELECT title, time, actual FROM econ_releases ORDER BY time").all();
  assert.deepEqual(rows.map((x) => [x.title, x.actual]), [["Non Farm Payrolls", 119], ["Non Farm Payrolls", 64]], "the series keeps one name, so its surprises count against its past");
  // Nothing in the MQL5 calendar yet: said, and asked again 10 minutes later.
  resetEconSchemaCacheForTests();
  const empty = await refreshEconReleases({ ...env, DB: fakeD1(), SIGNAL_CACHE: kv() }, { now, gatedEvents: [{ title: "x", currency: "USD", impact: "High", time: T }], readMt5: async () => [] });
  assert.deepEqual(empty.live, { day: "2026-12-04", source: "mt5", error: "no_mt5_values" });
  assert.equal(tvCalls, 0);
});

test("CAL5-2 (TV-exit #5): under mt5 no back-fill call; the hourly catch-up reads the MQL5 week and never replaces a stored value", async () => {
  resetEconSchemaCacheForTests();
  const db = fakeD1();
  const T1 = "2026-12-01T15:00:00.000Z", T2 = "2026-12-03T13:15:00.000Z";
  await upsertReleases(db, [{ title: "ISM Manufacturing PMI", time: T1, currency: "USD", actual: 48.2, forecast: 48.5, previous: 48.7 }]);
  let tvCalls = 0, ranges = [];
  const env = { DB: db, SIGNAL_CACHE: kv(), CALENDAR_SOURCE: "mt5", NEWS_INGESTION: { economicCalendar: async () => { tvCalls++; return { status: 200, body: { events: [] } }; } } };
  const readMt5 = async (_e, range) => { ranges.push(range); return [
    { title: "ISM Manufacturing PMI", time: T1, currency: "USD", actual: 99, forecast: 48.5, previous: 48.7 },
    { title: "ADP Nonfarm Employment Change", time: T2, currency: "USD", actual: 42, forecast: 40, previous: 47 }
  ]; };
  const now = Date.parse("2026-12-04T10:10:00Z"); // minute 10: the hourly step
  const r = await refreshEconReleases(env, { now, gatedEvents: [], readMt5 });
  assert.equal(tvCalls, 0, "no back-fill window from TradingView");
  assert.equal(r.backfill, null);
  assert.deepEqual(r.catchup, { read: 2, events: 1 });
  assert.deepEqual(ranges[0], { fromMs: now - 7 * 86_400_000, toMs: now });
  const ism = db.raw.prepare("SELECT actual FROM econ_releases WHERE title = 'ISM Manufacturing PMI'").all();
  assert.deepEqual(ism.map((x) => x.actual), [48.2], "the stored value stays, no second row");
  // Run again: idempotent.
  const again = await refreshEconReleases(env, { now: now + 3_600_000, gatedEvents: [], readMt5 });
  assert.equal(again.catchup.events, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM econ_releases").get().n, 2);
});

test("CAL5-3 (TV-exit #5): tradingview keeps today's path (the gateway, the back-fill window)", async () => {
  resetEconSchemaCacheForTests();
  let tvCalls = 0;
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv(), NEWS_INGESTION: { economicCalendar: async () => { tvCalls++; return { status: 200, body: { events: [] } }; } } };
  const r = await refreshEconReleases(env, { now: Date.parse("2026-12-04T10:10:00Z"), gatedEvents: [], readMt5: async () => { throw new Error("not read"); } });
  assert.equal(r.source, "tradingview");
  assert.equal(tvCalls, 1, "one back-fill window");
  assert.equal(r.catchup, undefined);
});

test("CAL5-4 (TV-exit #5, orchestrator 2026-11-28): an FF CPI event and an MQL5 CPI value attach to the stored CPI series, no new series; NFP's scale, GDP's edition, Michigan's final reading, an off-hour time", async () => {
  const { seriesFor, mt5ScaleFactor, snapToSchedule } = await import("../src/econ-releases.mjs");
  resetEconSchemaCacheForTests();
  const db = fakeD1();
  // The stored history, TradingView's names and units (production titles).
  await upsertReleases(db, [
    { title: "Inflation Rate MoM", time: "2026-11-10T13:30:00.000Z", currency: "USD", actual: 0.4, forecast: 0.3, previous: 0.6 },
    { title: "Core Inflation Rate MoM", time: "2026-11-10T13:30:00.000Z", currency: "USD", actual: 0.3, forecast: 0.2, previous: 0.3 },
    { title: "Non Farm Payrolls", time: "2026-11-06T13:30:00.000Z", currency: "USD", actual: 165000, forecast: 65000, previous: 60000 },
    { title: "GDP Growth Rate QoQ Adv", time: "2026-10-29T12:30:00.000Z", currency: "USD", actual: 3.4, forecast: 3.2, previous: 1.5 },
    { title: "GDP Growth Rate QoQ 2nd Est", time: "2026-08-26T12:30:00.000Z", currency: "USD", actual: 1.5, forecast: 1.5, previous: 1.6 },
    { title: "GDP Growth Rate QoQ Final", time: "2026-09-30T12:30:00.000Z", currency: "USD", actual: 2.2, forecast: 1.5, previous: 2.1 },
    { title: "Michigan Consumer Sentiment Prel", time: "2026-11-06T15:00:00.000Z", currency: "USD", actual: 51, forecast: 48, previous: 46.3 }
  ]);
  const series = () => db.raw.prepare("SELECT DISTINCT series FROM econ_releases").all().length;
  const before = series();
  const CPI_T = "2026-12-10T13:30:00.000Z";
  const schedule = [
    { title: "CPI m/m", currency: "USD", impact: "High", time: CPI_T },
    { title: "Non-Farm Employment Change", currency: "USD", impact: "High", time: "2026-12-04T13:30:00.000Z" }
  ];
  const n = await applyMt5Actuals(db, [
    { title: "CPI m/m", time: CPI_T, currency: "USD", actual: 0.2, forecast: 0.3, previous: 0.4 },
    { title: "Core CPI m/m", time: CPI_T, currency: "USD", actual: 0.3, forecast: 0.3, previous: 0.3 },
    // MQL5 dates NFP two hours early and gives it in thousands.
    { title: "Nonfarm Payrolls", time: "2026-12-04T11:30:00.000Z", currency: "USD", actual: 64, forecast: 50, previous: 165 },
    { title: "GDP q/q", time: "2026-11-25T13:30:00.000Z", currency: "USD", actual: 4.3, forecast: 3.4, previous: 3.4 },
    { title: "Michigan Consumer Sentiment", time: "2026-11-20T15:00:00.000Z", currency: "USD", actual: 51.5, forecast: 51, previous: 51 }
  ], { schedule });
  assert.equal(n, 5);
  const row = (title, time) => db.raw.prepare("SELECT title, actual, forecast FROM econ_releases WHERE title = ? AND time = ?").get(title, time);
  assert.deepEqual({ ...row("Inflation Rate MoM", CPI_T) }, { title: "Inflation Rate MoM", actual: 0.2, forecast: 0.3 }, "CPI m/m into TradingView's CPI series");
  assert.equal(row("Core Inflation Rate MoM", CPI_T).actual, 0.3, "Core CPI stays Core CPI");
  assert.deepEqual({ ...row("Non Farm Payrolls", "2026-12-04T13:30:00.000Z") }, { title: "Non Farm Payrolls", actual: 64000, forecast: 50000 }, "on the series' scale and at its scheduled minute");
  assert.equal(row("GDP Growth Rate QoQ 2nd Est", "2026-11-25T13:30:00.000Z").actual, 4.3, "the edition after the latest stored (Adv)");
  assert.equal(row("Michigan Consumer Sentiment MQL5", "2026-11-20T15:00:00.000Z").actual, 51.5, "the final reading is not the preliminary series");
  assert.equal(series(), before + 1, "only Michigan's final reading starts a series of its own");
  // The pieces.
  assert.equal(mt5ScaleFactor({ previous: 1.221 }, { actual: 1309000 }), 1e6, "Housing Starts in millions");
  assert.equal(mt5ScaleFactor({ previous: 0.6 }, { actual: 0.4 }), 1);
  assert.equal(mt5ScaleFactor({ previous: 30 }, { actual: 165000 }), null, "no power of a thousand within 3x: not attached");
  assert.equal(snapToSchedule(Date.parse("2026-12-04T11:30:00Z"), schedule), Date.parse("2026-12-04T13:30:00Z"));
  assert.equal(snapToSchedule(Date.parse("2026-12-04T12:15:00Z"), schedule), Date.parse("2026-12-04T12:15:00Z"), "another minute: stays");
  assert.equal(snapToSchedule(Date.parse("2026-12-04T11:30:00Z"), []), Date.parse("2026-12-04T11:30:00Z"), "no schedule: stays");
  assert.equal(await seriesFor(db, { title: "Philadelphia Fed Manufacturing Index", previous: 20.9 }, Date.parse("2026-12-18T13:30:00Z")), null, "a series never stored: its own MQL5 series");
});
