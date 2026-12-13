// Outcome scoring v4 (src/outcome-scoring-v4.mjs; owner 2026-12-13): record-only, beside v3, never feeding allocation,
// reputation, the quorum or a decision.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import * as v4 from "../src/outcome-scoring-v4.mjs";
import { SCORING_VERSION, SCORING, resetOutcomeSchemaCacheForTests, ensureOutcomeSchema } from "../src/outcome-scoring.mjs";
import { switchByKey } from "../src/feature-switches.mjs";

const H = 3_600_000;
const T0 = Date.parse("2026-11-04T00:00:00.000Z");
function barsFrom(rows, { start = T0, ms = H } = {}) {
  return rows.map(([o, h, l, c, partial], i) => ({ open_time: new Date(start + i * ms).toISOString(), close_time: new Date(start + (i + 1) * ms).toISOString(), open: o, high: h, low: l, close: c, ...(partial ? { partial: true } : {}) }));
}
/** 15 flat bars of range 10: ATR(14) = 10 at index 14, so the ladder's 1R is 10. */
const base = Array.from({ length: 15 }, () => [100, 105, 95, 100]);
const quiet = (n) => Array.from({ length: n }, () => [100, 101, 99, 100]);
const closeOf = (bars, i) => Date.parse(bars[i].close_time);

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  for (const name of readdirSync(new URL("../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a.map((v) => (v === undefined ? null : v))),
    async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
    async first() { return db.prepare(sql).get(...params) ?? null; },
    async all() { return { results: db.prepare(sql).all(...params) }; }
  });
  return { raw: db, prepare: (sql) => stmt(sql) };
}
const kv = (entries = {}) => { const map = new Map(Object.entries(entries)); return { async get(k) { return map.has(k) ? map.get(k) : null; }, async put(k, v) { map.set(k, String(v)); } }; };

test("SV4-1 the definition: v4 beside v3, an 8-bar horizon, stop 1 x ATR, the 1R/2R ladder, record or off", () => {
  assert.equal(v4.SCORING_V4_VERSION, "cryptophys.outcome-scoring.v4");
  assert.equal(SCORING_VERSION, "cryptophys.outcome-scoring.v3", "v3 unchanged");
  assert.deepEqual({ ...SCORING }, { horizon: 4, atrPeriod: 14, thresholdAtr: 0.5, waitTargetAtr: 1, stuckCandles: 8, stuckRangeAtr: 3 }, "v3's definition unchanged");
  assert.deepEqual({ ...v4.SCORING_V4, ladderR: [...v4.SCORING_V4.ladderR] }, { horizon: 8, atrPeriod: 14, stopAtr: 1, ladderR: [1, 2], buckets: 5, bootstrap: 1000, seed: 20261213, z: 1.96 });
  assert.deepEqual(v4.OUTCOME_SCORING_V4_MODES, ["off", "record"]);
  for (const [raw, want] of [[undefined, "off"], ["", "off"], [" RECORD ", "record"], ["on", "off"], ["yes", "off"]]) assert.equal(v4.outcomeScoringV4Mode({ OUTCOME_SCORING_V4_MODE: raw }), want, String(raw));
});

test("SV4-2 the R ladder: the 1R target, the 2R target, the stop first, a bar touching both is the stop, timeout marked to the close", () => {
  // Up 12 then up to 21 over the horizon: 1R (10) on the first bar, 2R (20) on the second.
  const up = barsFrom([...base, [100, 112, 99, 111], [111, 121, 110, 120], ...quiet(6)]);
  const buy = v4.scoreStanceV4({ stance: "BUY", confidence: 0.8, bars: up, closeMs: closeOf(up, 14) });
  assert.deepEqual([buy.result, buy.outcome_1, buy.r_1, buy.outcome_2, buy.r_2, buy.y], ["scored", "tp", 1, "tp", 2, 1]);
  assert.ok(Math.abs(buy.brier - 0.04) < 1e-12, "(0.8 - 1)^2");
  const sell = v4.scoreStanceV4({ stance: "SELL", confidence: 0.8, bars: up, closeMs: closeOf(up, 14) });
  assert.deepEqual([sell.outcome_1, sell.r_1, sell.outcome_2, sell.r_2, sell.y], ["sl", -1, "sl", -1, 0]);
  assert.ok(Math.abs(sell.brier - 0.64) < 1e-12);
  const both = barsFrom([...base, [100, 111, 89, 100], ...quiet(7)]);
  assert.equal(v4.scoreStanceV4({ stance: "BUY", bars: both, closeMs: closeOf(both, 14) }).outcome_1, "sl", "ambiguous bar counts against the call");
  // Drift up 5 and stay: neither the stop nor 1R; marked to the horizon's close (+0.5R).
  const drift = barsFrom([...base, [100, 106, 99, 105], ...Array.from({ length: 7 }, () => [105, 106, 104, 105])]);
  const t = v4.scoreStanceV4({ stance: "BUY", confidence: null, bars: drift, closeMs: closeOf(drift, 14) });
  assert.deepEqual([t.outcome_1, t.r_1, t.outcome_2, t.r_2, t.y, t.brier], ["timeout", 0.5, "timeout", 0.5, 1, null], "no confidence: no Brier, never imputed");
  // A deep drift past the target is clamped by walkTrade's own rule (the target is hit first in practice).
  assert.deepEqual(v4.walkTrade(barsFrom([...base, ...Array.from({ length: 8 }, () => [100, 100.5, 99.5, 100])]), 14, { dir: -1, entry: 100, stop: 10, targetR: 2, horizon: 8 }), { outcome: "timeout", r: 0 });
});

test("SV4-3 the plan's own geometry where the call has one; WAIT is flat; pending, gap and partial bars are not scored", () => {
  const up = barsFrom([...base, [100, 108, 99, 107], [107, 116, 106, 115], ...quiet(6)]);
  // Plan: stop 0.5 ATR (5), target 3R (15): +15 reached on the second bar.
  const plan = v4.planGeometry({ entry: 200, stop: 195, tp: 215 }, 10);
  assert.deepEqual(plan, { stop_atr: 0.5, r: 3 });
  const s = v4.scoreStanceV4({ stance: "BUY", bars: up, closeMs: closeOf(up, 14), plan });
  assert.deepEqual([s.outcome_plan, s.r_plan, s.plan_stop_atr, s.plan_r], ["tp", 3, 0.5, 3]);
  assert.equal(v4.planGeometry({ entry: 1, stop: 1, tp: 2 }, 10), null, "no risk, no plan");
  assert.equal(v4.planGeometry(null, 10), null);
  assert.deepEqual(v4.scoreStanceV4({ stance: "WAIT", bars: up, closeMs: closeOf(up, 14) }), { result: "flat", stance: "WAIT", session: "new_york" });
  assert.equal(v4.scoreStanceV4({ stance: "HOLD", bars: up, closeMs: closeOf(up, 14) }).result, "not_scored");
  const short = barsFrom([...base, ...quiet(7)]);
  assert.equal(v4.scoreStanceV4({ stance: "BUY", bars: short, closeMs: closeOf(short, 14) }).result, "pending", "8 bars must close");
  const partial = barsFrom([...base, ...quiet(3), [100, 101, 99, 100, true], ...quiet(4)]);
  assert.deepEqual(v4.scoreStanceV4({ stance: "BUY", bars: partial, closeMs: closeOf(partial, 14) }), { result: "no_data", reason: "partial_bar" });
});

test("SV4-4 intervals: Wilson 95%, and a seeded, reproducible bootstrap CI on the mean R", () => {
  assert.deepEqual(v4.wilson(0, 0), { rate: null, lo: null, hi: null });
  const w = v4.wilson(50, 100);
  assert.equal(w.rate, 0.5);
  assert.ok(Math.abs(w.lo - 0.404) < 0.002 && Math.abs(w.hi - 0.596) < 0.002, JSON.stringify(w));
  assert.deepEqual(v4.wilson(10, 10).hi, 1);
  const xs = [1, -1, 2, -1, 1, -1, 2, 1, -1, -1];
  const a = v4.bootstrapMeanCi(xs), b = v4.bootstrapMeanCi(xs);
  assert.deepEqual(a, b, "same seed, same interval");
  assert.equal(a.mean, 0.2);
  assert.ok(a.lo < 0.2 && a.hi > 0.2 && a.lo >= -1 && a.hi <= 2, JSON.stringify(a));
  assert.deepEqual(v4.bootstrapMeanCi([1]), { mean: 1, lo: null, hi: null, n: 1 });
});

test("SV4-5 calibration: Brier and five reliability buckets; summaries split by regime and session", () => {
  const buckets = v4.reliability([{ p: 0.1, y: 0 }, { p: 0.15, y: 1 }, { p: 0.9, y: 1 }, { p: 1, y: 1 }, { p: 1.2, y: 1 }]);
  assert.equal(buckets.length, 5);
  assert.deepEqual([buckets[0].n, buckets[0].rate, buckets[4].n, buckets[4].rate], [2, 0.5, 2, 1], "p = 1 falls in the top bucket; p out of [0,1] is dropped");
  const rows = [
    { subject: "agent:a", source: "room", timeframe: "15", result: "scored", outcome_1: "tp", r_1: 1, outcome_2: "sl", r_2: -1, confidence: 0.7, y: 1, brier: 0.09, regime: "high-trending", session: "london" },
    { subject: "agent:a", source: "room", timeframe: "15", result: "scored", outcome_1: "sl", r_1: -1, outcome_2: "sl", r_2: -1, confidence: 0.6, y: 0, brier: 0.36, regime: null, session: "london" },
    { subject: "agent:a", source: "room", timeframe: "15", result: "flat", regime: "low-ranging", session: "asia" }
  ];
  const [card] = v4.scorecardsV4FromRows(rows);
  assert.deepEqual([card.n, card.directional, card.wait, card.hit_1r.rate, card.expectancy_1r.mean, card.calibration.brier], [3, 2, 1, 0.5, 0, 0.225]);
  assert.deepEqual(Object.keys(card.by_regime), ["high-trending", "low-ranging", "none"]);
  assert.deepEqual(Object.keys(card.by_session), ["asia", "london"]);
  assert.equal(card.by_session.london.directional, 2);
});

test("SV4-6 the cron pass: off writes nothing; record scores v3's statements once, on the same feed bars, price-free; the API reads them", async () => {
  resetOutcomeSchemaCacheForTests(); v4.resetOutcomeV4SchemaCacheForTests();
  const bars = barsFrom([...base, [100, 112, 99, 111], [111, 121, 110, 120], ...quiet(6)]);
  const now = Date.parse(bars.at(-1).close_time) + 60_000;
  const db = d1();
  await ensureOutcomeSchema(db);
  const key = "OANDA:XAUUSD:60:" + Date.parse(bars[14].open_time), close = bars[14].close_time;
  const ins = (subject, source, stance, confidence) => db.raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, confidence, result, scoring_version, scored_at) VALUES (?, ?, '60', ?, ?, ?, ?, 'hit', ?, ?)").run(subject, source, key, close, stance, confidence, SCORING_VERSION, close);
  ins("agent:a", "room", "BUY", 0.8); ins("agent:b", "room", "WAIT", 0.5); ins("chain:h1", "chain", "SELL", null);
  db.raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, confidence, result, scoring_version, scored_at) VALUES ('agent:old', 'room', '60', ?, ?, 'BUY', 0.5, 'hit', 'cryptophys.outcome-scoring.v2', ?)").run(key, close, close);
  const env = { DB: db, SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": JSON.stringify({ candles: bars }) }) };
  assert.deepEqual(await v4.scoreRecentStatementsV4(env, { now }), { status: "off" });
  assert.deepEqual(await v4.scorecardsV4Payload(env, { now }), { status: "off", version: v4.SCORING_V4_VERSION, mode: "off" });
  env.OUTCOME_SCORING_V4_MODE = "record";
  const first = await v4.scoreRecentStatementsV4(env, { now });
  assert.deepEqual([first.candidates, first.scored, first.flat], [3, 2, 1], "only v3 rows; the v2 row is not taken");
  assert.deepEqual((await v4.scoreRecentStatementsV4(env, { now })).candidates, 0, "idempotent");
  const rows = db.raw.prepare("SELECT * FROM outcome_scores_v4 ORDER BY subject").all();
  assert.deepEqual(rows.map((r) => [r.subject, r.result, r.r_1, r.r_2, r.price_source, r.scoring_version]), [
    ["agent:a", "scored", 1, 2, "feed", v4.SCORING_V4_VERSION], ["agent:b", "flat", null, null, "feed", v4.SCORING_V4_VERSION], ["chain:h1", "scored", -1, -1, "feed", v4.SCORING_V4_VERSION]
  ]);
  const cols = db.raw.prepare("PRAGMA table_info(outcome_scores_v4)").all().map((c) => c.name);
  for (const c of cols) assert.doesNotMatch(c, /^(entry|stop|tp|target|price|high|low|close|open|atr|max_up|max_down|actor|account|user)$/, `no price or actor column: ${c}`);
  const v3after = db.raw.prepare("SELECT COUNT(*) AS n FROM outcome_scores").get().n;
  assert.equal(v3after, 4, "v3's table untouched");
  const payload = await v4.scorecardsV4Payload(env, { now });
  assert.equal(payload.status, "ok");
  assert.equal(payload.compared_with, SCORING_VERSION);
  assert.equal(payload.price_source, "feed");
  assert.deepEqual(payload.subjects.map((c) => [c.subject, c.directional, c.wait]), [["agent:a", 1, 0], ["agent:b", 0, 1], ["chain:h1", 1, 0]]);
  assert.doesNotMatch(JSON.stringify(payload), /"(entry|stop|tp|price|close|high|low|atr)":/, "price-free");
});

test("SV4-7 migration 0034 is the run-time schema, additive only", () => {
  const sql = readFileSync(new URL("../migrations/0034_outcome_scores_v4.sql", import.meta.url), "utf8");
  for (const s of v4.OUTCOME_V4_SCHEMA_SQL) assert.ok(sql.includes(s.trim()), s.slice(0, 60));
  assert.doesNotMatch(sql, /\b(DROP|ALTER|DELETE|UPDATE)\b/i);
});

test("SV4-8 the switch: FS1 reads it as the module does; code default off, wrangler record", () => {
  const e = switchByKey("OUTCOME_SCORING_V4_MODE");
  assert.ok(e, "FS1 row");
  assert.deepEqual([e.default_value, e.config_value, e.group, Boolean(e.restarts_mode_evidence)], ["off", "record", "knowledge", false]);
  for (const raw of [undefined, "", "record", "RECORD", "on", "off", "x"]) assert.equal(e.read(raw), v4.outcomeScoringV4Mode({ OUTCOME_SCORING_V4_MODE: raw }), String(raw));
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /^\s*"OUTCOME_SCORING_V4_MODE": "record",$/m);
});

test("SV4-9 isolation: only the AI Worker's cron and route import v4; nothing else reads its tables, so allocation, reputation, the quorum and decisions stay on v3", () => {
  const dir = new URL("../src/", import.meta.url);
  const files = readdirSync(dir).filter((n) => /\.(mjs|ts|js)$/.test(n) && !n.endsWith(".d.mts"));
  const importers = files.filter((n) => n !== "outcome-scoring-v4.mjs" && /from "\.\/outcome-scoring-v4\.mjs"|import\("\.\/outcome-scoring-v4/.test(readFileSync(new URL(n, dir), "utf8")));
  assert.deepEqual(importers, ["index.ts"]);
  const idx = readFileSync(new URL("index.ts", dir), "utf8");
  assert.match(idx, /import \{ scoreRecentStatementsV4, scorecardsV4Payload \} from "\.\/outcome-scoring-v4\.mjs";/);
  const readers = files.filter((n) => n !== "outcome-scoring-v4.mjs" && /outcome_scores_v4|scorecard_snapshots_v4/.test(readFileSync(new URL(n, dir), "utf8")));
  assert.deepEqual(readers, [], "no other module reads v4's tables");
  // The v3 readers that feed allocation, reputation and the quorum read v3's version only.
  const v3 = readFileSync(new URL("outcome-scoring.mjs", dir), "utf8");
  assert.doesNotMatch(v3, /v4/i);
  for (const n of ["reputation.mjs", "agent-allocation.mjs", "weighting.mjs", "decision-engine.mjs", "war-room.mjs", "neuron-allocation.mjs"]) assert.doesNotMatch(readFileSync(new URL(n, dir), "utf8"), /outcome-scoring-v4|SCORING_V4/, n);
});
