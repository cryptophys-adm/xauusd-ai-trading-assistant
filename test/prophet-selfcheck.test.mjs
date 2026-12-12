// The Prophet r38 self-consistency check (src/prophet-selfcheck.mjs): the recomputation equals the producers', the
// comparison by the old comparator and tolerance, the price-free rows, record only (no registry), the health alerts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SELFCHECK_CHARTS, SELFCHECK_ENGINES, SELFCHECK_SINCE, SELFCHECK_STALE_TRADING_HOURS, prophetSelfcheckMode, selfcheckDue, cutAt,
  rebuildFromM1, recomputeProphetR38, checkBar, runProphetSelfcheck, prophetSelfcheckIssues, tradingMsBetween, priceFreeDetail
} from "../src/prophet-selfcheck.mjs";
import { buildM5LocalCalculations } from "../local-engines/producer/src/m5-local-producer.mjs";
import { buildM15LocalCalculations } from "../local-engines/producer/src/m15-local-producer.mjs";
import { aggregateCandles } from "../market-data-ingestion/src/derived-series.mjs";
import { resetSchemaCacheForTests, DEFAULT_POLICY } from "../src/parity-registry.mjs";
import { alertSeverity } from "../src/health-alerts.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { BROKER_TRIGGER_KEY } from "../src/broker-trigger.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const MIN = 60_000, HOUR = 60 * MIN;
// Wednesday 2026-12-02 15:00Z: gold trades; the 5m bar 14:50-14:55 and the 15m bar 14:30-14:45 are closed and settled.
const END = Date.parse("2026-12-02T14:55:00.000Z");
const NOW = Date.parse("2026-12-02T15:10:00.000Z");

/** Deterministic 1m bars (seeded), then every chart aggregated from them by the pull adapter's own rule. */
function market(endMs = END, days = 11) {
  let seed = 7, p = 2650;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const m1 = [];
  for (let t = endMs - days * 24 * HOUR; t < endMs; t += MIN) {
    const o = p;
    p += Math.sin(t / (37 * MIN)) * 0.35 + (rnd() - 0.5) * 0.9;
    m1.push({ time: t / 1000, open_time: new Date(t).toISOString(), close_time: new Date(t + MIN).toISOString(), open: o, high: Math.max(o, p) + rnd() * 0.3, low: Math.min(o, p) - rnd() * 0.3, close: p, volume: 50 + Math.floor(rnd() * 100) });
  }
  const agg = (sec) => aggregateCandles(m1, { seconds: sec, sourceSeconds: 60, nowSec: endMs / 1000 });
  return { "1m": m1.slice(-3000), "5m": agg(300), "15m": agg(900), "1h": agg(3600), "4h": agg(14400), "1D": agg(86400), "1W": agg(604800) };
}
const SERIES = market();
const bundleAt = (series, atClose) => ({
  timeframes: Object.fromEntries([["M5", "5m"], ["M15", "15m"], ["H1", "1h"], ["H4", "4h"], ["D1", "1D"], ["W1", "1W"], ["M1", "1m"]].map(([k, s]) => [k, { candles: cutAt(series[s], atClose) }])),
  external_series: {}
});
const lastClosed = (series, key, at) => cutAt(series[key], at).at(-1);
const m5Chart = SELFCHECK_CHARTS.find((c) => c.id === "m5"), m15Chart = SELFCHECK_CHARTS.find((c) => c.id === "m15");
const BAR5 = lastClosed(SERIES, "5m", NOW - 3 * MIN), BAR15 = lastClosed(SERIES, "15m", NOW - 3 * MIN);
const prophetOf = (built) => built.records.find((r) => r.engine === "prophet");
const REC5 = prophetOf(buildM5LocalCalculations(bundleAt(SERIES, Date.parse(BAR5.close_time)), { now: Date.parse(BAR5.close_time) + 35_000, mintick: 0.001 }));
const REC15 = prophetOf(buildM15LocalCalculations(bundleAt(SERIES, Date.parse(BAR15.close_time)), { now: Date.parse(BAR15.close_time) + 35_000, mintick: 0.001 }));
const PRICE_DIGITS = /\b2[0-9]{3}\.[0-9]/; // the synthetic price scale

test("PSC-1 the schedule and the switch: every 3rd UTC hour, the first sweep run of it, while gold trades; on unless PROPHET_SELFCHECK is off", () => {
  assert.equal(prophetSelfcheckMode({}), "on");
  assert.equal(prophetSelfcheckMode({ PROPHET_SELFCHECK: "off" }), "off");
  assert.equal(prophetSelfcheckMode({ PROPHET_SELFCHECK: "bogus" }), "on");
  assert.equal(selfcheckDue(Date.parse("2026-12-02T15:10:00Z")), true);
  assert.equal(selfcheckDue(Date.parse("2026-12-02T15:25:00Z")), false, "only the first run of the hour");
  assert.equal(selfcheckDue(Date.parse("2026-12-02T16:10:00Z")), false, "not a check hour");
  assert.equal(selfcheckDue(Date.parse("2026-12-05T12:10:00Z")), false, "Saturday: gold is closed");
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => selfcheckDue(Date.parse(`2026-12-02T${String(h).padStart(2, "0")}:10:00Z`)));
  assert.deepEqual(hours, [0, 3, 6, 9, 12, 15, 18, 21]);
  assert.deepEqual(SELFCHECK_ENGINES, ["prophet_m5_selfcheck", "prophet_m15_selfcheck"]);
});

test("PSC-2 the recomputation equals the 5m and 15m producers' own prophet_r38 on the same bars (guards a drift between the two copies)", () => {
  for (const [chart, rec, bar] of [[m5Chart, REC5, BAR5], [m15Chart, REC15, BAR15]]) {
    const at = Date.parse(bar.close_time);
    const htf = { M15: cutAt(SERIES["15m"], at), H1: cutAt(SERIES["1h"], at), H4: cutAt(SERIES["4h"], at), D1: cutAt(SERIES["1D"], at), W1: cutAt(SERIES["1W"], at) };
    const got = recomputeProphetR38(cutAt(SERIES[chart.series], at).slice(-chart.window), { minutes: chart.minutes, htf });
    assert.deepEqual(got, rec.values.comparable.prophet_r38, chart.series);
  }
});

test("PSC-3 1m to 5m / 15m: the rebuild is the pull adapter's aggregateCandles rule, bar for bar", () => {
  for (const [key, min] of [["5m", 5], ["15m", 15]]) {
    for (const bar of cutAt(SERIES[key], END).slice(-30)) {
      const r = rebuildFromM1(SERIES["1m"], Date.parse(bar.open_time), min);
      assert.deepEqual([r.open, r.high, r.low, r.close, r.volume, r.minutes_found], [bar.open, bar.high, bar.low, bar.close, bar.volume, min], `${key} ${bar.open_time}`);
    }
  }
  assert.equal(rebuildFromM1(SERIES["1m"], END + 10 * HOUR, 5), null);
});

test("PSC-4 a stored record equal to its recomputation is a match; the old comparator and tolerance; the broker 5m lane noted, never compared", () => {
  const broker = { recent: [{ close_ms: Date.parse(BAR5.close_time), ready: true, buy_confirmed: REC5.values.comparable.prophet_r38.buy_confirmed, sell_confirmed: REC5.values.comparable.prophet_r38.sell_confirmed }] };
  const r5 = checkBar({ chart: m5Chart, bar: BAR5, record: REC5, series: SERIES, broker });
  assert.equal(r5.status, "match", JSON.stringify(r5.detail));
  assert.equal(r5.detail.compared, 13, "8 indicator fields and the 5 input fields");
  assert.deepEqual([r5.detail.aggregation.from_m1, r5.detail.aggregation.minutes_found, r5.detail.aggregation.series_bar_equal], [true, 5, true]);
  assert.equal(r5.detail.broker_5m.agree, true);
  const r15 = checkBar({ chart: m15Chart, bar: BAR15, record: REC15, series: SERIES });
  assert.equal(r15.status, "match");
  assert.equal("broker_5m" in r15.detail, false);
  assert.deepEqual(DEFAULT_POLICY, { promoteAfter: 24, absTolerance: 1e-6, relTolerance: 1e-9 });
  // Within the tolerance: still a match.
  const nudged = structuredClone(REC5); nudged.values.candle.c += 1e-7;
  assert.equal(checkBar({ chart: m5Chart, bar: BAR5, record: nudged, series: SERIES }).status, "match");
});

test("PSC-5 a disagreement: an indicator field is a mismatch, a bar alone an input_mismatch; the detail is price-free", () => {
  const flipped = structuredClone(REC5);
  const f = flipped.values.comparable.prophet_r38;
  f.buy_confirmed = !f.buy_confirmed; f.d_enc = (f.d_enc ?? 0) + 1;
  const bad = checkBar({ chart: m5Chart, bar: BAR5, record: flipped, series: SERIES });
  assert.equal(bad.status, "mismatch");
  assert.deepEqual(bad.detail.mismatches.map((m) => m.field).sort(), ["buy_confirmed", "d_enc"]);
  const bar = structuredClone(REC5); bar.values.candle.c += 0.5; bar.values.candle.h += 0.5;
  const inp = checkBar({ chart: m5Chart, bar: BAR5, record: bar, series: SERIES });
  assert.equal(inp.status, "input_mismatch");
  assert.deepEqual(inp.detail.mismatches, [{ field: "input:h", differs: true }, { field: "input:c", differs: true }]);
  for (const r of [bad, inp]) assert.doesNotMatch(JSON.stringify(r.detail), PRICE_DIGITS, "no price in the detail");
  assert.deepEqual(priceFreeDetail({ compared: 1, mismatches: [{ field: "input:o", local: 2650.1, webhook: 2650.2 }], missing: [] }).mismatches, [{ field: "input:o", differs: true }]);
  // No record, or too little history: skipped (the run records a missing record as incomplete).
  assert.deepEqual(checkBar({ chart: m5Chart, bar: BAR5, record: null, series: SERIES }), { status: "skipped", reason: "no_local_record" });
  assert.equal(checkBar({ chart: m5Chart, bar: BAR5, record: REC5, series: { ...SERIES, "5m": SERIES["5m"].slice(-100) } }).reason, "insufficient_history");
});

function envOf(series, records = {}, extra = {}) {
  resetSchemaCacheForTests();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), WEBHOOK_BUFFER: kv(), ...extra };
  for (const [k, v] of Object.entries(series)) env.SIGNAL_CACHE.m.set("market-data:v2:series:OANDA:XAUUSD|" + k, JSON.stringify({ candles: v }));
  for (const [k, v] of Object.entries(records)) env.WEBHOOK_BUFFER.m.set(k, JSON.stringify(v));
  return env;
}
const key5 = `localcalc-observed:OANDA:XAUUSD:5:${Date.parse(BAR5.open_time)}:prophet`;
const key15 = `localcalc-observed:OANDA:XAUUSD:15:${Date.parse(BAR15.open_time)}:prophet`;

test("PSC-6 the run writes one engine_parity_comparisons row per chart with the record's hashes, record only: no registry row, nothing else written", async () => {
  const env = envOf(SERIES, { [key5]: REC5, [key15]: REC15 });
  env.SIGNAL_CACHE.m.set(BROKER_TRIGGER_KEY, JSON.stringify({ recent: [{ close_ms: Date.parse(BAR5.close_time), ready: true, buy_confirmed: false, sell_confirmed: false }] }));
  const kvBefore = [...env.SIGNAL_CACHE.m.keys(), ...env.WEBHOOK_BUFFER.m.keys()].sort();
  const out = await runProphetSelfcheck(env, { now: NOW });
  assert.equal(out.status, "ok");
  assert.deepEqual(out.checked.map((c) => [c.chart, c.status]), [["5m", "match"], ["15m", "match"]]);
  const rows = env.DB.raw.prepare("SELECT engine, source_hash, implementation_hash, candle_key, result, detail FROM engine_parity_comparisons ORDER BY engine").all();
  assert.deepEqual(rows.map((r) => [r.engine, r.result]), [["prophet_m15_selfcheck", "match"], ["prophet_m5_selfcheck", "match"]]);
  assert.equal(rows.find((r) => r.engine === "prophet_m5_selfcheck").implementation_hash, REC5.provenance.implementation_hash);
  assert.equal(rows.find((r) => r.engine === "prophet_m5_selfcheck").candle_key, `OANDA:XAUUSD:5:${Date.parse(BAR5.open_time)}`);
  for (const r of rows) assert.doesNotMatch(r.detail, PRICE_DIGITS);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM engine_parity_registry").get().n, 0, "no registry row: no promotion, no revocation");
  assert.deepEqual([...env.SIGNAL_CACHE.m.keys(), ...env.WEBHOOK_BUFFER.m.keys()].sort(), kvBefore, "no KV write");
  assert.doesNotMatch(JSON.stringify(out), PRICE_DIGITS, "the log line is price-free");
  // Not due, off, a missing record (recorded as incomplete).
  assert.deepEqual(await runProphetSelfcheck(env, { now: NOW + HOUR }), { status: "not_due" });
  assert.deepEqual(await runProphetSelfcheck({ ...env, PROPHET_SELFCHECK: "off" }, { now: NOW }), { status: "off" });
  const empty = envOf(SERIES, {});
  const miss = await runProphetSelfcheck(empty, { now: NOW });
  assert.deepEqual(miss.checked.map((c) => c.status), ["incomplete", "incomplete"]);
  assert.equal(JSON.parse(empty.DB.raw.prepare("SELECT detail FROM engine_parity_comparisons LIMIT 1").get().detail).reason, "no_local_record");
});

test("PSC-7 health: stale after 24 trading hours without a compared bar (weekends and daily breaks left out), one late alert per disagreeing bar", async () => {
  const env = envOf({}, {});
  // No row yet: counted from SELFCHECK_SINCE.
  const since = Date.parse(SELFCHECK_SINCE);
  assert.deepEqual(await prophetSelfcheckIssues(env, since + 10 * HOUR), []);
  const later = await prophetSelfcheckIssues(env, since + 30 * HOUR);
  assert.deepEqual(later.map((a) => a.kind), ["prophet_selfcheck_stale"]);
  assert.match(later[0].subject, /none since it shipped/);
  // A compared row resets it; a weekend does not count.
  const db = envOf({}, {});
  await prophetSelfcheckIssues(db, NOW); // creates the parity tables (CREATE IF NOT EXISTS), writes no row
  assert.equal(db.DB.raw.prepare("SELECT COUNT(*) AS n FROM engine_parity_comparisons").get().n, 0);
  const ins = db.DB.raw.prepare("INSERT INTO engine_parity_comparisons VALUES (?, 'a', 'b', ?, ?, ?, ?)");
  const friday = Date.parse("2026-12-04T20:00:00Z");
  ins.run("prophet_m5_selfcheck", "k1", "match", "{}", new Date(friday).toISOString());
  assert.equal(tradingMsBetween(friday, Date.parse("2026-12-06T23:00:00Z")) / HOUR, 2, "Friday 20:00 to the Sunday reopen: 2 trading hours");
  assert.deepEqual(await prophetSelfcheckIssues(db, Date.parse("2026-12-07T10:00:00Z")), [], "the weekend does not count");
  assert.deepEqual((await prophetSelfcheckIssues(db, Date.parse("2026-12-08T03:00:00Z"))).map((a) => a.kind), ["prophet_selfcheck_stale"]);
  // A disagreeing bar in the last 24 hours: one alert each, price-free; late.
  ins.run("prophet_m15_selfcheck", "OANDA:XAUUSD:15:1", "mismatch", JSON.stringify({ mismatches: [{ field: "sell_confirmed", stored: false, recomputed: true }] }), "2026-12-08T02:00:00.000Z");
  ins.run("prophet_m5_selfcheck", "OANDA:XAUUSD:5:2", "input_mismatch", JSON.stringify({ mismatches: [{ field: "input:c", differs: true }] }), "2026-12-08T02:30:00.000Z");
  const alerts = await prophetSelfcheckIssues(db, Date.parse("2026-12-08T03:00:00Z"));
  assert.deepEqual(alerts.map((a) => a.kind).sort(), ["prophet_selfcheck_mismatch", "prophet_selfcheck_mismatch"], "a disagreeing bar is a comparison too: not stale");
  const m15 = alerts.find((a) => a.key === "prophet_selfcheck_mismatch:prophet_m15_selfcheck:OANDA:XAUUSD:15:1");
  assert.match(m15.subject, /15m bar \(its outputs: sell_confirmed\)/);
  for (const k of ["prophet_selfcheck_stale", "prophet_selfcheck_mismatch"]) assert.equal(alertSeverity(k), "late");
  assert.deepEqual(await prophetSelfcheckIssues({ ...db, PROPHET_SELFCHECK: "off" }, Date.parse("2026-12-08T03:00:00Z")), []);
  assert.equal(SELFCHECK_STALE_TRADING_HOURS, 24);
});

test("PSC-8 nothing that trades reads it: the entry trigger, the decision, the EA signal, Omega and the hashes are untouched", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "7f9523d84a32d03f5104729a36d6a9bdbb9983be693e0130b34dc7dd3e4d7f77");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  for (const f of ["ea-signal", "decision-engine", "strategy-engine", "omega-engine", "omega-broker", "m5-verification", "parity-sweep", "trusted-identities"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /prophet-selfcheck|selfcheck/i, f);
  }
});
