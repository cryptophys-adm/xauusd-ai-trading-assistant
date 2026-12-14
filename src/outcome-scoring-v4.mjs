// Outcome scoring v4 (owner 2026-12-13 via the orchestrator: "setuju, jalankan skor v4 dan studi kontribusi agen").
// Record-only, beside v3 (src/outcome-scoring.mjs), never replacing it. Allocation, reputation, the quorum and every
// decision keep reading v3; nothing outside this module and the AI Worker's cron and route reads v4 (test SV4-9 pins it).
//
// Why: v3 scores a BUY/SELL as a hit when price reaches 0.5 x ATR in the call's direction before 0.5 x ATR against
// within 4 candles, a symmetric 1:1 race, so a call with no skill scores about 50% by construction. v4 measures:
//   - R: each directional call against trade geometry. A fixed ladder (stop 1 x ATR(14), targets 1R and 2R) for
//     every call, and the plan's own geometry (its stop distance in ATR and its target in R) where the call carries a
//     plan (the Decision Engine's trade). First touch decides; a bar touching both the stop and the target is the stop
//     (conservative); a call whose horizon ends with neither is marked to the horizon's close (timeout), clamped to
//     [-1, target]. WAIT is flat: counted, never given an R.
//   - Calibration: the Brier score of the stated confidence against y = 1 when the 1R ladder's R is positive, and
//     five reliability buckets (stated p against the realised rate). A call without a confidence is counted, never imputed.
//   - Intervals: Wilson 95% on hit rates; a seeded bootstrap 95% CI on the mean R.
//   - Splits: by the bar's Aether regime (src/market-regime.mjs regimeMap) and by session (sessionOf).
//
// Statements: the rows v3 already scored (outcome_scores at v3), so both versions judge the same calls. Prices: the
// same series v3 reads, the feed's own (market-data:v2:series:OANDA:XAUUSD|<tf>: TradingView first, the broker's MT5
// bars when the MT5 fallback fills it), so v3 and v4 are compared on one source. A horizon holding a bar the feed marks
// `partial` (a thin-bar rebuild) is not scored. Storage and API output are price-free: R, rates, intervals, counts.
//
// Switch: OUTCOME_SCORING_V4_MODE off | record (code default off, wrangler "record"). There is no "on": v4 never feeds
// anything.
import { SCORED_TIMEFRAMES, SCORING_VERSION, atrAt, crossesGap, normalizeStance, sessionOf } from "./outcome-scoring.mjs";
import { regimeMap } from "./market-regime.mjs";

export const SCORING_V4_VERSION = "cryptophys.outcome-scoring.v4";
export const SCORING_V4 = Object.freeze({ horizon: 8, atrPeriod: 14, stopAtr: 1, ladderR: Object.freeze([1, 2]), buckets: 5, bootstrap: 1000, seed: 20261213, z: 1.96 });
export const OUTCOME_SCORING_V4_MODES = Object.freeze(["off", "record"]);
export const PRICE_SOURCE = "feed";

/** OUTCOME_SCORING_V4_MODE: "record" only when set so; anything else is off. */
export function outcomeScoringV4Mode(env) {
  return String(env?.OUTCOME_SCORING_V4_MODE ?? "").trim().toLowerCase() === "record" ? "record" : "off";
}

export const OUTCOME_V4_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS outcome_scores_v4 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  source TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  candle_key TEXT NOT NULL,
  statement_close TEXT NOT NULL,
  stance TEXT NOT NULL,
  confidence REAL,
  regime TEXT,
  session TEXT,
  result TEXT NOT NULL,
  outcome_1 TEXT,
  r_1 REAL,
  outcome_2 TEXT,
  r_2 REAL,
  plan_stop_atr REAL,
  plan_r REAL,
  outcome_plan TEXT,
  r_plan REAL,
  y INTEGER,
  brier REAL,
  price_source TEXT NOT NULL,
  scoring_version TEXT NOT NULL,
  scored_at TEXT NOT NULL,
  UNIQUE(subject, timeframe, candle_key)
)`,
  "CREATE INDEX IF NOT EXISTS idx_outcome_scores_v4_close ON outcome_scores_v4(statement_close)",
  "CREATE INDEX IF NOT EXISTS idx_outcome_scores_v4_subject ON outcome_scores_v4(subject, statement_close)",
  `CREATE TABLE IF NOT EXISTS scorecard_snapshots_v4 (
  days INTEGER NOT NULL,
  scoring_version TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (days, scoring_version)
)`
];

let schemaReady = false;
export async function ensureOutcomeV4Schema(db) {
  if (schemaReady) return;
  for (const sql of OUTCOME_V4_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady = true;
}
export function resetOutcomeV4SchemaCacheForTests() { schemaReady = false; }

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const round = (x, d = 3) => (finite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const parse = (raw, fallback = null) => { try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } };

/**
 * Pure: one trade from `entry` with the stop `stop` (price distance > 0) and the target `targetR` x stop, over
 * bars[i+1 .. i+horizon]. dir +1 BUY, -1 SELL. Returns { outcome: "tp" | "sl" | "timeout", r }.
 */
export function walkTrade(bars, i, { dir, entry, stop, targetR, horizon }) {
  const target = targetR * stop;
  for (let j = i + 1; j <= i + horizon; j++) {
    const fav = dir === 1 ? bars[j].high - entry : entry - bars[j].low;
    const adv = dir === 1 ? entry - bars[j].low : bars[j].high - entry;
    if (adv >= stop) return { outcome: "sl", r: -1 };
    if (fav >= target) return { outcome: "tp", r: targetR };
  }
  const r = (dir * (bars[i + horizon].close - entry)) / stop;
  return { outcome: "timeout", r: Math.max(-1, Math.min(targetR, r)) || 0 };
}

/**
 * Pure: the plan geometry of a trade ({ entry, stop, tp } on the feed scale) in ATR and R, or null. The geometry is
 * applied from the scored bar's close, so the plan's limit entry and the scoring entry need not match.
 */
export function planGeometry(trade, atr) {
  if (!trade || !finite(atr) || atr <= 0) return null;
  const { entry, stop, tp } = trade;
  if (![entry, stop, tp].every(finite)) return null;
  const risk = Math.abs(entry - stop), reward = Math.abs(tp - entry);
  if (!(risk > 0) || !(reward > 0)) return null;
  return { stop_atr: risk / atr, r: reward / risk };
}

/**
 * Pure: v4's score of one stance for the bar closing at closeMs on `bars` (closed bars, oldest first). `plan` is
 * planGeometry's result or null. Returns { result } with result "pending" | "no_data" | "not_scored" | "flat" |
 * "scored", and for "scored" the ladder's outcomes and R, the plan's, y and the Brier score.
 */
export function scoreStanceV4({ stance, confidence = null, bars, closeMs, plan = null, horizon = SCORING_V4.horizon, period = SCORING_V4.atrPeriod, stopAtr = SCORING_V4.stopAtr }) {
  const s = normalizeStance(stance);
  if (!s) return { result: "not_scored" };
  const i = bars.findIndex((b) => Date.parse(b.close_time) === closeMs);
  if (i < 0) return { result: "no_data" };
  const atr = atrAt(bars, i, period);
  if (!finite(atr) || atr <= 0) return { result: "no_data" };
  if (bars.length - 1 - i < horizon) return { result: "pending" };
  if (crossesGap(bars, i, horizon)) return { result: "no_data", reason: "market_gap" };
  for (let j = i + 1; j <= i + horizon; j++) if (bars[j].partial === true) return { result: "no_data", reason: "partial_bar" };
  const session = sessionOf(closeMs);
  if (s === "WAIT") return { result: "flat", stance: s, session };
  const dir = s === "BUY" ? 1 : -1, entry = bars[i].close;
  const [l1, l2] = SCORING_V4.ladderR.map((targetR) => walkTrade(bars, i, { dir, entry, stop: stopAtr * atr, targetR, horizon }));
  const p = plan && finite(plan.stop_atr) && plan.stop_atr > 0 && finite(plan.r) && plan.r > 0 ? walkTrade(bars, i, { dir, entry, stop: plan.stop_atr * atr, targetR: plan.r, horizon }) : null;
  const y = l1.r > 0 ? 1 : 0;
  const c = finite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : null;
  return {
    result: "scored", stance: s, session,
    outcome_1: l1.outcome, r_1: l1.r, outcome_2: l2.outcome, r_2: l2.r,
    plan_stop_atr: p ? plan.stop_atr : null, plan_r: p ? plan.r : null, outcome_plan: p?.outcome ?? null, r_plan: p?.r ?? null,
    y, brier: c === null ? null : (c - y) ** 2
  };
}

// ------------------------------------------------------------------ statistics (pure)

/** Wilson score interval for k successes in n at z (95% by default): { rate, lo, hi } or nulls when n = 0. */
export function wilson(k, n, z = SCORING_V4.z) {
  if (!(n > 0)) return { rate: null, lo: null, hi: null };
  const p = k / n, z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { rate: round(p), lo: round(Math.max(0, centre - half)), hi: round(Math.min(1, centre + half)) };
}

/** A small seeded PRNG (mulberry32) so the bootstrap is reproducible. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Percentile bootstrap 95% CI of the mean of `xs`: { mean, lo, hi, n }; nulls under 2 values. */
export function bootstrapMeanCi(xs, { resamples = SCORING_V4.bootstrap, seed = SCORING_V4.seed } = {}) {
  const v = xs.filter(finite), n = v.length;
  const mean = n ? v.reduce((a, b) => a + b, 0) / n : null;
  if (n < 2) return { mean: round(mean), lo: null, hi: null, n };
  const rnd = seededRandom(seed), means = new Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += v[Math.floor(rnd() * n)];
    means[b] = sum / n;
  }
  means.sort((x, y) => x - y);
  return { mean: round(mean), lo: round(means[Math.floor(0.025 * (resamples - 1))]), hi: round(means[Math.ceil(0.975 * (resamples - 1))]), n };
}

/** Reliability buckets of (confidence, y) pairs: `buckets` equal-width bins on [0, 1], each { lo, hi, n, mean_p, rate }. */
export function reliability(pairs, buckets = SCORING_V4.buckets) {
  const out = Array.from({ length: buckets }, (_, b) => ({ lo: round(b / buckets, 2), hi: round((b + 1) / buckets, 2), n: 0, p_sum: 0, y_sum: 0 }));
  for (const { p, y } of pairs) {
    if (!finite(p) || p < 0 || p > 1) continue;
    const b = out[Math.min(buckets - 1, Math.floor(p * buckets))];
    b.n += 1; b.p_sum += p; b.y_sum += y ? 1 : 0;
  }
  return out.map(({ p_sum, y_sum, ...b }) => ({ ...b, mean_p: b.n ? round(p_sum / b.n) : null, rate: b.n ? round(y_sum / b.n) : null }));
}

/** Pure: the summary of a set of v4 rows (price-free). */
export function summarizeV4(rows) {
  const scored = rows.filter((r) => r.result === "scored");
  const flat = rows.filter((r) => r.result === "flat").length;
  const hits1 = scored.filter((r) => r.outcome_1 === "tp").length, hits2 = scored.filter((r) => r.outcome_2 === "tp").length;
  const planned = scored.filter((r) => finite(r.r_plan));
  const conf = scored.filter((r) => finite(r.brier));
  return {
    n: rows.length, directional: scored.length, wait: flat,
    hit_1r: wilson(hits1, scored.length), hit_2r: wilson(hits2, scored.length),
    expectancy_1r: bootstrapMeanCi(scored.map((r) => r.r_1)),
    expectancy_2r: bootstrapMeanCi(scored.map((r) => r.r_2)),
    plan: { n: planned.length, hit: wilson(planned.filter((r) => r.outcome_plan === "tp").length, planned.length), expectancy: bootstrapMeanCi(planned.map((r) => r.r_plan)) },
    calibration: { n: conf.length, brier: conf.length ? round(conf.reduce((a, r) => a + r.brier, 0) / conf.length) : null, buckets: reliability(conf.map((r) => ({ p: r.confidence, y: r.y }))) }
  };
}

/** Pure: per (subject, timeframe) cards, each with its summary and its splits by regime and by session. */
export function scorecardsV4FromRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const id = `${r.subject}|${r.timeframe}`;
    const g = groups.get(id) || { subject: r.subject, source: r.source, timeframe: r.timeframe, rows: [] };
    g.rows.push(r);
    groups.set(id, g);
  }
  const split = (list, key) => {
    const by = new Map();
    for (const r of list) { const k = r[key] ?? "none"; (by.get(k) || by.set(k, []).get(k)).push(r); }
    return Object.fromEntries([...by].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([k, l]) => [k, summarizeV4(l)]));
  };
  return [...groups.values()].map(({ rows: list, ...g }) => ({ ...g, ...summarizeV4(list), by_regime: split(list, "regime"), by_session: split(list, "session") }))
    .sort((a, b) => a.timeframe.localeCompare(b.timeframe) || a.subject.localeCompare(b.subject));
}

// ------------------------------------------------------------------ the cron pass (record only)

const SERIES_KEY_PREFIX = "market-data:v2:series:";
/** How far back v3's rows are taken per pass (v3 scores the newest bars; v4 follows it). */
export const V4_LOOKBACK_MS = 3 * 86_400_000;
export const V4_MAX_ROWS_PER_PASS = 2000;

async function loadSeries(env, timeframe) {
  const record = parse(await env.SIGNAL_CACHE?.get?.(SERIES_KEY_PREFIX + SCORED_TIMEFRAMES[timeframe].series));
  const candles = Array.isArray(record?.candles) ? record.candles : [];
  return candles.filter((c) => [c.open, c.high, c.low, c.close].every(finite) && c.close_time).sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
}

/** The Decision Engine's trades by bar close (ms) since `sinceIso`, for the plan geometry of engine:15. */
async function engineTrades(db, sinceIso) {
  const out = new Map();
  try {
    const rows = (await db.prepare("SELECT bar_close, json_extract(decision_json, '$.trade') AS trade FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.trade') IS NOT NULL").bind(sinceIso).all()).results || [];
    for (const r of rows) { const t = parse(r.trade); const ms = Date.parse(r.bar_close); if (t && Number.isFinite(ms)) out.set(ms, t); }
  } catch { /* no engine table yet */ }
  return out;
}

/**
 * Scores with v4 every statement v3 has scored in the last V4_LOOKBACK_MS that has no v4 row yet. Off: does nothing.
 * Idempotent (unique per subject, timeframe, candle). Never throws to its caller's decision path: the cron logs it.
 */
export async function scoreRecentStatementsV4(env, { now = Date.now() } = {}) {
  if (outcomeScoringV4Mode(env) !== "record") return { status: "off" };
  if (!env?.DB || !env?.SIGNAL_CACHE) return { status: "unavailable" };
  const db = env.DB;
  await ensureOutcomeV4Schema(db);
  const since = new Date(now - V4_LOOKBACK_MS).toISOString();
  const todo = (await db.prepare(
    "SELECT s.subject, s.source, s.timeframe, s.candle_key, s.statement_close, s.stance, s.confidence FROM outcome_scores s " +
    "LEFT JOIN outcome_scores_v4 v ON v.subject = s.subject AND v.timeframe = s.timeframe AND v.candle_key = s.candle_key " +
    "WHERE s.statement_close >= ? AND s.scoring_version = ? AND v.id IS NULL ORDER BY s.statement_close LIMIT ?"
  ).bind(since, SCORING_VERSION, V4_MAX_ROWS_PER_PASS).all()).results || [];
  const summary = { status: "ok", candidates: todo.length, scored: 0, flat: 0, pending: 0, no_data: 0 };
  if (!todo.length) return summary;
  const scoredAt = new Date(now).toISOString();
  const series = new Map(), regimes = new Map();
  const trades = todo.some((r) => r.source === "engine") ? await engineTrades(db, new Date(now - V4_LOOKBACK_MS - 86_400_000).toISOString()) : new Map();
  for (const row of todo) {
    if (!SCORED_TIMEFRAMES[row.timeframe]) continue;
    if (!series.has(row.timeframe)) { const bars = await loadSeries(env, row.timeframe); series.set(row.timeframe, bars); regimes.set(row.timeframe, regimeMap(bars)); }
    const bars = series.get(row.timeframe);
    const closeMs = Date.parse(row.statement_close);
    const i = bars.findIndex((b) => Date.parse(b.close_time) === closeMs);
    const plan = row.source === "engine" && i >= 0 ? planGeometry(trades.get(closeMs), atrAt(bars, i, SCORING_V4.atrPeriod)) : null;
    const score = scoreStanceV4({ stance: row.stance, confidence: row.confidence, bars, closeMs, plan });
    if (score.result === "pending") { summary.pending += 1; continue; }
    if (score.result === "no_data" || score.result === "not_scored") { summary.no_data += 1; continue; }
    await db.prepare(
      "INSERT INTO outcome_scores_v4 (subject, source, timeframe, candle_key, statement_close, stance, confidence, regime, session, result, outcome_1, r_1, outcome_2, r_2, plan_stop_atr, plan_r, outcome_plan, r_plan, y, brier, price_source, scoring_version, scored_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(subject, timeframe, candle_key) DO NOTHING"
    ).bind(row.subject, row.source, row.timeframe, row.candle_key, row.statement_close, score.stance, finite(row.confidence) ? row.confidence : null,
      regimes.get(row.timeframe).get(closeMs) ?? null, score.session, score.result,
      score.outcome_1 ?? null, round(score.r_1, 4), score.outcome_2 ?? null, round(score.r_2, 4),
      round(score.plan_stop_atr, 4), round(score.plan_r, 4), score.outcome_plan ?? null, round(score.r_plan, 4),
      score.y ?? null, round(score.brier, 6), PRICE_SOURCE, SCORING_V4_VERSION, scoredAt).run();
    if (score.result === "flat") summary.flat += 1; else summary.scored += 1;
  }
  if (summary.scored || summary.flat) {
    try { summary.snapshots = await refreshScorecardV4Snapshots(db, { now }); } catch { /* the reader computes again */ }
  }
  return summary;
}

/** The v4 scorecards of the last `days` (computed from outcome_scores_v4; price-free). */
export async function scorecardsV4(db, { days = 30, now = Date.now(), snapshot = false } = {}) {
  await ensureOutcomeV4Schema(db);
  if (snapshot) {
    const row = await db.prepare("SELECT computed_at, body FROM scorecard_snapshots_v4 WHERE days = ? AND scoring_version = ?").bind(days, SCORING_V4_VERSION).first();
    const body = parse(row?.body);
    if (Array.isArray(body) && now - Date.parse(row.computed_at) < 2 * 3_600_000) return body;
  }
  const rows = (await db.prepare("SELECT subject, source, timeframe, stance, confidence, regime, session, result, outcome_1, r_1, outcome_2, r_2, outcome_plan, r_plan, y, brier FROM outcome_scores_v4 WHERE statement_close >= ? AND scoring_version = ?")
    .bind(new Date(now - days * 86_400_000).toISOString(), SCORING_V4_VERSION).all()).results || [];
  return scorecardsV4FromRows(rows);
}

export const V4_SNAPSHOT_DAYS = Object.freeze([7, 30]);
export async function refreshScorecardV4Snapshots(db, { now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  for (const days of V4_SNAPSHOT_DAYS) {
    const body = await scorecardsV4(db, { days, now });
    await db.prepare("INSERT INTO scorecard_snapshots_v4 (days, scoring_version, computed_at, body) VALUES (?, ?, ?, ?) ON CONFLICT(days, scoring_version) DO UPDATE SET computed_at = excluded.computed_at, body = excluded.body")
      .bind(days, SCORING_V4_VERSION, at, JSON.stringify(body)).run();
  }
  return V4_SNAPSHOT_DAYS.length;
}

/** GET /api/scorecards/v4: the cards beside v3's version string, price-free. Off: { status: "off" }. */
export async function scorecardsV4Payload(env, { days = 30, now = Date.now() } = {}) {
  const mode = outcomeScoringV4Mode(env);
  if (mode === "off") return { status: "off", version: SCORING_V4_VERSION, mode };
  const d = V4_SNAPSHOT_DAYS.includes(days) ? days : Math.min(90, Math.max(1, Math.round(days) || 30));
  return {
    status: "ok", version: SCORING_V4_VERSION, mode, compared_with: SCORING_VERSION, price_source: PRICE_SOURCE, window_days: d,
    scoring: { ...SCORING_V4, ladderR: [...SCORING_V4.ladderR] },
    subjects: await scorecardsV4(env.DB, { days: d, now, snapshot: V4_SNAPSHOT_DAYS.includes(d) })
  };
}
