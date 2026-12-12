// Activity clock (src/tau-clock.mjs): the record-only tau stamp and GET /api/tau-clock.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  TAU_CLOCK_EVIDENCE, TAU_CLOCK_VIEW_SCHEMA, TAU_FEED_SRC, TAU_LEDGER_LIMIT, readTauClockView, tauBars, tauBarsOf, tauBaseline, tauClockDecisionStamp,
  tauClockMode, tauClockStamp, tauDayIndex, tauSlot
} from "../src/tau-clock.mjs";
import { MT5_FEED_SRC } from "../src/smc-structure.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const MIN = 60_000, SLOT = 15 * MIN, DAY = 86_400_000;
const PRICE = 4321.5;
// Monday 2026-11-02 00:00 UTC; the fixture runs 15 whole UTC days of 15m bars, weekends left out.
const T0 = Date.UTC(2026, 10, 2);
const base = (slot) => 300 + 200 * Math.sin((slot / 96) * 2 * Math.PI);
const weekday = (ms) => { const d = new Date(ms).getUTCDay(); return d !== 0 && d !== 6; };
function series15({ days = 15, src = "mt5", scale = () => 1 } = {}) {
  const out = [];
  for (let t = T0; t < T0 + days * DAY; t += SLOT) {
    if (!weekday(t)) continue;
    out.push({ time: t / 1000, open: PRICE, high: PRICE + 2, low: PRICE - 2, close: PRICE, volume: Math.round(base(tauSlot(t)) * scale(t)), src });
  }
  return out;
}
const kvOf = (map, calls = []) => ({
  get: async (key) => { calls.push(key); return map[key] ?? null; },
  put: async () => { throw new Error("the view never writes"); },
  delete: async () => { throw new Error("the view never deletes"); }
});
const K15 = "market-data:v2:series:OANDA:XAUUSD|15m", K1 = "market-data:v2:series:OANDA:XAUUSD|1m";

test("TAUC-1 the switch: record or off, nothing else; off reads no KV and no D1", async () => {
  assert.equal(tauClockMode({}), "off");
  assert.equal(tauClockMode({ TAU_CLOCK_MODE: " Record " }), "record");
  for (const v of ["on", "live", "1", "true", ""]) assert.equal(tauClockMode({ TAU_CLOCK_MODE: v }), "off", v);
  const calls = [];
  const env = { TAU_CLOCK_MODE: "off", SIGNAL_CACHE: kvOf({}, calls), DB: { prepare: () => { throw new Error("off reads no D1"); } } };
  const view = await readTauClockView(env, { now: T0 });
  assert.deepEqual(calls, []);
  assert.equal(view.schema, TAU_CLOCK_VIEW_SCHEMA);
  assert.deepEqual([view.mode, view.record_only, view.day, view.tau_bars, view.unequal, view.ledger.rows.length], ["off", true, null, null, null, 0]);
  assert.equal(view.setup.switch, "TAU_CLOCK_MODE");
  assert.equal(view.evidence, TAU_CLOCK_EVIDENCE);
  assert.match(read("wrangler.jsonc"), /"TAU_CLOCK_MODE": "record"/);
});

test("TAUC-2 the venue: the feed's sources are MT5_FEED_SRC; another source has no rate", () => {
  assert.deepEqual([...TAU_FEED_SRC].sort(), [...MT5_FEED_SRC].sort());
  const now = T0 + 15 * DAY;
  const bars = tauBars(series15({ src: "mt5-exec" }), SLOT, now);
  assert.ok(bars.length > 0 && bars.every((b) => !b.ok));
  const stamp = tauClockStamp(series15({ src: "mt5-exec" }), { barCloseMs: T0 + 11 * DAY, cards: [] });
  assert.deepEqual([stamp.rate, stamp.tau_min, stamp.reason, stamp.baseline], [null, null, "mixed_source", "insufficient"]);
  // A forming or partial bar is not counted.
  const forming = tauBars([{ time: T0 / 1000, volume: 5, src: "mt5" }, { time: (T0 + SLOT) / 1000, volume: 5, src: "mt5", partial: true }], SLOT, T0 + SLOT - 1);
  assert.equal(forming.length, 0);
});

test("TAUC-3 the baseline and the clock rate: twice the slot's usual volume is a rate of 2; an average bar is 15 tau minutes", () => {
  const close = T0 + 10 * DAY + 9 * 3_600_000; // Thursday of the second week, 09:00 UTC
  const lastOpen = close - SLOT;
  const candles = series15({ scale: (t) => (t === lastOpen ? 2 : 1) });
  const bars = tauBars(candles, SLOT, close);
  const baseline = tauBaseline(bars, tauDayIndex(lastOpen));
  assert.equal(baseline.sufficient, true);
  assert.ok(baseline.days >= 5 && baseline.days <= 20, `days ${baseline.days}`);
  assert.ok(Math.abs(baseline.share.reduce((a, x) => a + x, 0) - 1) < 1e-9);
  const stamp = tauClockStamp(candles, { barCloseMs: close, cards: [] });
  assert.equal(stamp.slot, tauSlot(lastOpen));
  assert.ok(Math.abs(stamp.rate - 2) < 0.01, `rate ${stamp.rate}`);
  const mean = baseline.perMinute * 15;
  assert.ok(Math.abs(stamp.tau_min - round1((2 * Math.round(base(stamp.slot)) / mean) * 15)) <= 0.11, `tau ${stamp.tau_min}`);
  assert.deepEqual([stamp.v, stamp.mode, stamp.venue, stamp.baseline, stamp.reason], [1, "record", "mt5", "sufficient", null]);
  assert.ok(stamp.cum_tau_min > stamp.tau_min);
  // Fewer than five baseline days: no rate.
  const early = tauClockStamp(candles, { barCloseMs: T0 + 2 * DAY + 3_600_000, cards: [] });
  assert.deepEqual([early.rate, early.reason, early.baseline], [null, "no_baseline", "insufficient"]);
  // A bar the series does not hold.
  assert.equal(tauClockStamp(candles, { barCloseMs: T0 + 6 * DAY + SLOT, cards: [] }).reason, "no_bar");
});
const round1 = (v) => Math.round(v * 10) / 10;

test("TAUC-4 witness ages: minutes on the clock, tau on the feed's bars; a closed market adds no tau; price-free", () => {
  // Monday of the third week, 02:00 UTC: the weekend lies between Friday's bars and this one.
  const close = T0 + 14 * DAY + 2 * 3_600_000;
  const candles = series15({ days: 15 });
  const cards = [
    { key: "M15", at: new Date(close).toISOString() },
    { key: "H1", at: new Date(close - 60 * MIN).toISOString() },
    { key: "D1", at: new Date(close - 3 * DAY).toISOString() }, // Friday 02:00
    { key: "OLD", at: new Date(T0 - DAY).toISOString() },
    { key: "STRATEGY", at: null },
    { at: new Date(close).toISOString() }
  ];
  const stamp = tauClockStamp(candles, { barCloseMs: close, cards });
  assert.deepEqual(stamp.witnesses.map((w) => w.key), ["M15", "H1", "D1", "OLD"]);
  const [m15, h1, d1, old] = stamp.witnesses;
  assert.deepEqual([m15.age_min, m15.age_tau_min], [0, 0]);
  assert.equal(h1.age_min, 60);
  assert.ok(h1.age_tau_min > 0 && h1.age_tau_min < 120);
  assert.equal(d1.age_min, 3 * 1440);
  // Friday 02:00 to Monday 02:00 holds one trading day of bars (22 h Friday + 2 h Monday), not three.
  assert.ok(d1.age_tau_min > 0.8 * 1440 && d1.age_tau_min < 1.2 * 1440, `tau ${d1.age_tau_min}`);
  assert.deepEqual([old.age_min > 0, old.age_tau_min], [true, null]);
  const json = JSON.stringify(stamp);
  assert.doesNotMatch(json, /4321|4323|4319/);
  assert.doesNotMatch(json, /"(open|high|low|close|price|volume|o|h|l|c)"/);
});

test("TAUC-5 the view in record: setup, the day, tau bars from 1m, the ledger by SELECT only", async () => {
  const now = T0 + 11 * DAY + 10 * 3_600_000 + 5 * MIN; // Friday 10:05 UTC
  const candles = series15({ days: 12 });
  const m1 = [];
  for (let t = now - DAY; t + MIN <= now; t += MIN) if (weekday(t)) m1.push({ time: t / 1000, open: PRICE, high: PRICE, low: PRICE, close: PRICE, volume: Math.round(base(tauSlot(t)) / 15), src: "mt5" });
  const stamp = tauClockStamp(candles, { barCloseMs: now - 5 * MIN, cards: [{ key: "H1", at: new Date(now - 65 * MIN).toISOString() }] });
  const sql = [], calls = [];
  const DB = {
    prepare: (q) => { sql.push(q); return { bind: (...a) => ({ all: async () => ({ results: [
      { decision_key: "k2", bar_close: new Date(now - 5 * MIN).toISOString(), tc: JSON.stringify(stamp) },
      { decision_key: "k1", bar_close: new Date(now - 20 * MIN).toISOString(), tc: null },
      { decision_key: "k0", bar_close: new Date(now - 35 * MIN).toISOString(), tc: "{not json" }
    ], bound: a }) }) }; }
  };
  const env = { TAU_CLOCK_MODE: "record", SIGNAL_CACHE: kvOf({ [K15]: { candles }, [K1]: { candles: m1 } }, calls), DB };
  const view = await readTauClockView(env, { now });
  assert.deepEqual(calls.sort(), [K15, K1].sort());
  assert.equal(sql.length, 1);
  assert.match(sql[0], /^\s*SELECT\b/);
  assert.doesNotMatch(sql[0], /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|actor)\b/i);
  assert.deepEqual([view.mode, view.record_only, view.symbol], ["record", true, "OANDA:XAUUSD"]);
  assert.deepEqual([view.setup.venue, view.setup.venue_ok, view.setup.baseline, view.setup.slot_minutes, view.setup.day_roll_utc], ["mt5", true, "sufficient", 15, "22:00"]);
  assert.equal(view.day.trading_day, "2026-11-13");
  assert.equal(view.day.profile.length, 96);
  // The day began at Thursday 22:00 UTC: 12 hours of closed bars by 10:00.
  assert.equal(view.day.bars.length, 48);
  const lastBar = view.day.bars.at(-1);
  assert.deepEqual([lastBar.t, lastBar.cum_clock_min, lastBar.reason], [new Date(now - 5 * MIN).toISOString(), 720, null]);
  assert.ok(Math.abs(lastBar.rate - 1) < 0.02);
  for (const size of ["15", "60"]) {
    assert.ok(view.tau_bars[size].length > 0, size);
    assert.equal(view.unequal[size].count, view.tau_bars[size].length);
    assert.ok(view.unequal[size].min >= 1 && view.unequal[size].max <= 24 * 60);
  }
  assert.ok(view.tau_bars["15"].length > view.tau_bars["60"].length);
  assert.equal(view.ledger.limit, TAU_LEDGER_LIMIT);
  assert.deepEqual(view.ledger.rows.map((r) => r.decision_key), ["k2"]);
  assert.deepEqual(view.ledger.rows[0].witnesses.map((w) => [w.key, w.age_min]), [["H1", 60]]);
  assert.doesNotMatch(JSON.stringify(view), /4321|"(open|high|low|close|price|volume)"/);
  // The decision path's stamp is the same reading from one KV read.
  const calls2 = [];
  const viaKv = await tauClockDecisionStamp({ SIGNAL_CACHE: kvOf({ [K15]: { candles } }, calls2) }, { barCloseMs: now - 5 * MIN, cards: [{ key: "H1", at: new Date(now - 65 * MIN).toISOString() }], now });
  assert.deepEqual(calls2, [K15]);
  assert.deepEqual(viaKv, stamp);
  // An unreadable store: no bars, an empty ledger, never a throw.
  const bare = await readTauClockView({ TAU_CLOCK_MODE: "record" }, { now });
  assert.deepEqual([bare.day, bare.tau_bars, bare.ledger.rows.length, bare.setup.baseline], [null, null, 0, "insufficient"]);
});

test("TAUC-6 tau bars: a gap or another source drops the bar being built", () => {
  const mk = (i, ok = true) => ({ t: i * MIN, v: 10, ok });
  const flat = Array.from({ length: 30 }, (_, i) => mk(i));
  assert.deepEqual(tauBarsOf(flat, 10, 15).map((b) => b.minutes), [15, 15]);
  const gap = [...Array.from({ length: 10 }, (_, i) => mk(i)), ...Array.from({ length: 15 }, (_, i) => mk(30 + i))];
  assert.deepEqual(tauBarsOf(gap, 10, 15), [{ end: 45 * MIN, minutes: 15 }]);
  const mixed = [...Array.from({ length: 10 }, (_, i) => mk(i)), mk(10, false), ...Array.from({ length: 15 }, (_, i) => mk(11 + i))];
  assert.deepEqual(tauBarsOf(mixed, 10, 15).map((b) => b.minutes), [15]);
  // A busy market: twice the volume halves the minutes.
  assert.deepEqual(tauBarsOf(flat.map((b) => ({ ...b, v: 20 })), 10, 15).map((b) => b.minutes), [8, 8, 8]);
});

test("TAUC-7 record-only: the route is an Intelligence view before the memo; nothing reads the stamp", () => {
  const index = read("src/index.ts");
  assert.match(index, /INTEL_VIEW_PATHS[^\n]*"\/api\/tau-clock", "\/api\/gating"\]/);
  const gate = index.indexOf("if (!intelViewsOn(env))"), route = index.indexOf('url.pathname === "/api/tau-clock"'), memo = index.indexOf("const strategy = await readStrategyMemo(env);");
  assert.ok(gate > 0 && gate < route && route < memo, "gate, then the route, then the memo");
  assert.match(index, /error: "tau_clock_unavailable" \}, 500\)/);
  const code = (f) => read(`src/${f}`).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const src = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts"));
  // The module is imported by the decision's stamp line and the view route only.
  assert.deepEqual(src.filter((f) => /from "\.\/tau-clock\.mjs"/.test(read(`src/${f}`))).sort(), ["decision-engine.mjs", "index.ts"]);
  // The stamp is written once and read by no code: `tau_clock` appears only where it is set and in the view's SELECT.
  assert.deepEqual(src.filter((f) => /tau_clock/.test(read(`src/${f}`))).sort(), ["decision-engine.mjs", "index.ts", "tau-clock.mjs"]);
  const engine = code("decision-engine.mjs");
  assert.equal(engine.match(/tau_clock/g).length, 1);
  assert.match(engine, /if \(tauClockMode\(env\) === "record"\) \{\s*try \{ record\.tau_clock = await tauClockDecisionStamp\(/);
  assert.deepEqual(index.match(/tau_clock\w*/g).sort(), ["tau_clock_unavailable", "tau_clock_view_failed"]);
  // No other Worker and no EA or bridge file names the stamp or the switch.
  for (const f of ["workers/xauusd-omega/src/omega.mjs", "workers/xauusd-omega/src/index.mjs"]) assert.doesNotMatch(read(f), /tau_clock|TAU_CLOCK_MODE/, f);
  // The module itself: no write, no DDL, one switch reader.
  const mod = code("tau-clock.mjs");
  assert.doesNotMatch(mod, /\.put\(|\.delete\(|\.run\(|CREATE TABLE|ALTER TABLE|INSERT |UPDATE /);
  assert.equal(mod.match(/env\?\.TAU_CLOCK_MODE/g).length, 1);
});
