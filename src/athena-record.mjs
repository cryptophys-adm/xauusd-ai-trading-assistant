// Athena (Nexus Local, RFC #1064), NL-1: the record step. ATHENA_MODE "off" (code default) or "record" (wrangler); no
// "on" path is built. Record only: no decision, guardrail, council, Omega, EA, mode-selector or AL_INTEGRATION path reads
// what it writes (test/athena-record.test.mjs checks the readers). Run from the ledger cron (every 5 minutes).
//
// Each run, from the bars the Worker already holds:
//   - the decision at each closed 15m bar from 07:00 to 20:00 UTC (src/athena-engine.mjs), on the KV 15m, 1H and 4H
//     series, closed bars only: the four readings, the seven-card quorum's side, whether the entry rule holds, a
//     history flag (too little history is recorded as such, never guessed), and the cloud TF rooms' own leans at the
//     same bar (engine_decisions witnesses D1, H4, H1, M15) once that decision exists;
//   - the paper positions (src/athena-paper.mjs), resolved on 1m bars (the D1 archive ledger_bars_1m with the live KV
//     1m series), a 5m bar only where its five minutes hold no 1m bar; stop first when a bar touches both levels.
//     Arms: 1 and 5 positions at 1.5 times the backtest spread, the same at 1x, and the 1H-trend baseline.
// D1 tables athena_decisions and athena_positions are price-free (R, sides, times, reasons). The open positions' levels
// are the simulator's own state and stay in KV (ATHENA_STATE_KEY).
import { athenaDecision, athenaInputsAt, quorumOf, ATHENA_RULES, ATHENA_SOURCE } from "./athena-engine.mjs";
import { goldPausedMsBetween } from "./market-hours.mjs";
import { ATHENA_ARMS, ATHENA_BASE_SPREAD, athenaPaperState, athenaPaperStep, athenaSignalOf, baselineSignalOf, openR } from "./athena-paper.mjs";
import { trend5mReading, causalAtr14 } from "./athena-manage.mjs";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const M1 = 60_000, M5 = 300_000;

export const ATHENA_STATE_KEY = "athena:state:v1";
export const ATHENA_KEEP_DAYS = 400;
export const ATHENA_PRUNE_MAX = 2000;
/** At most this many fill bars per run (three days of minutes); a longer gap is caught up over the next runs. */
export const ATHENA_MAX_FILL_BARS = 3 * 1440;
const SERIES = (interval) => `market-data:v2:series:OANDA:XAUUSD|${interval}`;

/** ATHENA_MODE: "record" records; anything else (the code default "off") does nothing. */
export function athenaMode(env) {
  return String(env?.ATHENA_MODE ?? "off").trim().toLowerCase() === "record" ? "record" : "off";
}

export const ATHENA_TABLES = Object.freeze([
  `CREATE TABLE IF NOT EXISTS athena_decisions (
    bar_close_ms INTEGER PRIMARY KEY,
    history_ok INTEGER NOT NULL,
    hist_m15 INTEGER, hist_h1 INTEGER, hist_h4 INTEGER, hist_d1 INTEGER,
    d1 REAL, h4 REAL, h1 REAL, m15 REAL, key_levels REAL, regime REAL, trend_tf REAL,
    score REAL, long_share REAL, short_share REAL,
    side TEXT, entry_rule_holds INTEGER NOT NULL, stance TEXT NOT NULL, reason TEXT NOT NULL,
    cloud_d1 REAL, cloud_h4 REAL, cloud_h1 REAL, cloud_m15 REAL, cloud_at_ms INTEGER,
    at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS athena_positions (
    arm TEXT NOT NULL,
    id TEXT NOT NULL,
    variant INTEGER NOT NULL,
    cost_multiple REAL NOT NULL,
    plan TEXT NOT NULL,
    side TEXT NOT NULL,
    opened_ms INTEGER NOT NULL,
    closed_ms INTEGER,
    status TEXT NOT NULL,
    r REAL,
    lock_stage INTEGER NOT NULL DEFAULT 0,
    exit_reason TEXT,
    updated_ms INTEGER NOT NULL,
    PRIMARY KEY (arm, id)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_athena_positions_arm_closed ON athena_positions(arm, closed_ms)",
]);

/**
 * The live tag a row was recorded under (the orchestrator 2026-12-17: a future live tag splits the record and the gate
 * counts per tag). Additive and nullable: rows from before it carry null. migrations/0036_athena_source_tag.sql records
 * the same columns; production gets them here, once per database.
 */
export const ATHENA_SOURCE_TAG = ATHENA_SOURCE.live_tag;
export const ATHENA_SOURCE_TAG_COLUMNS = Object.freeze([
  ["athena_decisions", "ALTER TABLE athena_decisions ADD COLUMN source_tag TEXT"],
  ["athena_positions", "ALTER TABLE athena_positions ADD COLUMN source_tag TEXT"],
]);
const schemaReady = new WeakMap();
export async function ensureAthenaTables(db) {
  if (!schemaReady.has(db)) {
    const p = (async () => {
      for (const sql of ATHENA_TABLES) await db.prepare(sql).run();
      for (const [t, sql] of ATHENA_SOURCE_TAG_COLUMNS) {
        try { await db.prepare(sql).run(); } catch (e) {
          // already there (the migration, a second isolate or deploy): the column reads; anything else is a real failure
          await db.prepare(`SELECT source_tag FROM ${t} LIMIT 0`).all().catch(() => { throw e; });
        }
      }
    })();
    schemaReady.set(db, p);
    p.catch(() => schemaReady.delete(db));
  }
  return schemaReady.get(db);
}

/** Pure: KV series candles ({ open_time, close_time, open, high, low, close }) as closed bars, oldest first. */
export function athenaBarsOf(record, periodMs, nowMs) {
  const list = Array.isArray(record) ? record : Array.isArray(record?.candles) ? record.candles : Array.isArray(record?.bars) ? record.bars : [];
  const out = [];
  for (const b of list) {
    const close = Date.parse(b?.close_time ?? ""), openT = Date.parse(b?.open_time ?? "");
    const closeMs = isNum(close) ? close : isNum(openT) ? openT + periodMs : NaN;
    if (!isNum(closeMs) || closeMs > nowMs) continue;
    if (![b.open, b.high, b.low, b.close].every(isNum)) continue;
    out.push({ open_ms: isNum(openT) ? openT : closeMs - periodMs, close_ms: closeMs, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  out.sort((a, b) => a.close_ms - b.close_ms);
  return out.filter((b, i) => i === 0 || b.close_ms !== out[i - 1].close_ms);
}

/** How long the 1m feed may be silent before the 5m bars stand in for it at the end of the data. */
export const ATHENA_M1_SILENT_MS = 30 * M1;

/**
 * Pure: the fill bars after `afterMs`: every 1m bar, and a 5m bar only where its five minutes hold no 1m bar: a hole
 * inside the 1m data, or, past the last 1m bar, once the 1m feed has been silent for ATHENA_M1_SILENT_MS (a 1m feed
 * that only lags is waited for). Oldest first, at most `max`.
 */
export function athenaFillBars(m1 = [], m5 = [], { afterMs = 0, nowMs = Infinity, max = ATHENA_MAX_FILL_BARS } = {}) {
  const ones = m1.filter((b) => b.close_ms > afterMs);
  const covered = new Set(ones.map((b) => Math.floor(b.open_ms / M5)));
  const lastOne = ones.length ? ones.at(-1).close_ms : afterMs;
  const fives = m5.filter((b) => b.close_ms > afterMs && !covered.has(Math.floor(b.open_ms / M5)) && (b.close_ms <= lastOne || b.close_ms <= nowMs - ATHENA_M1_SILENT_MS));
  return [...ones, ...fives].sort((a, b) => a.close_ms - b.close_ms || a.open_ms - b.open_ms).slice(0, max);
}

/**
 * Holes in the bars (the owner on #1064, 2026-12-17, item 3; the live version reloads its bars when a batch does not join
 * them, private PR #36). The bars a decision reads: the last 30 15m bars (the 15m reading's window), all 520 1H bars (the
 * daily bars, the zones, the readings) and all 140 4H bars. A gap between two of them that holds trading time (not only the
 * weekend or the daily break, src/market-hours.mjs) is a candidate; it is a hole when the feed's 1m bars have minutes
 * inside it (the 15m and 1H series are built from those minutes, which fall back to the broker's own), and a market-wide
 * stop (a holiday's early close, which the live version's broker bars share) when they have none. A decision whose
 * bars hold a hole is recorded as incomplete (`bar_gap`): no reading, no paper entry, as `not_enough_history`. A missing
 * 1H bar matters most: dailyBars reads any gap of more than 1.5 hours as a daily break, so it makes a false day.
 */
export const ATHENA_GAP_READ = Object.freeze({ m15: 30, h1: Infinity, h4: Infinity });

/** Pure: the gaps that hold trading time in the bars a decision reads ({ tf, from_ms, to_ms, trading_ms }). */
export function athenaBufferGaps(inputs, { read = ATHENA_GAP_READ } = {}) {
  const out = [];
  for (const tf of ["m15", "h1", "h4"]) {
    const bars = inputs?.[tf] ?? [];
    const list = Number.isFinite(read[tf]) ? bars.slice(-read[tf]) : bars;
    for (let i = 1; i < list.length; i++) {
      const from = list[i - 1].close_ms, to = list[i].open_ms;
      if (!(to > from)) continue;
      const trading = to - from - goldPausedMsBetween(from, to);
      if (trading > 0) out.push({ tf, from_ms: from, to_ms: to, trading_ms: trading });
    }
  }
  return out;
}

/** Pure: the incomplete decision of a bar whose buffers hold a hole (the shape of `not_enough_history`). */
export function athenaGapDecision(inputs, gaps, rules = ATHENA_RULES) {
  const last = inputs.m15.at(-1);
  const hour = new Date(last.close_ms).getUTCHours();
  return {
    key: `ATHENA:XAUUSD:15:${last.open_ms}`, at_ms: last.close_ms, price: last.close, stance: "WAIT", trade: null,
    in_hours: hour >= rules.burst_from_hour && hour < rules.burst_to_hour, side: null, entry_rule_holds: false,
    reason: "bar_gap", history: { m15: inputs.m15.length, h1: inputs.h1.length, h4: inputs.h4.length, d1: null }, history_ok: false,
    cards: [], quorum: quorumOf([]), atr_h1: null, zones: null, gaps: gaps.map((g) => ({ tf: g.tf, trading_min: Math.round(g.trading_ms / 60_000) })),
  };
}

/** Pure: a gap's key, to match the holes found against a decision's gaps. */
const gapKey = (g) => `${g.tf}:${g.from_ms}:${g.to_ms}`;

/** Pure: the D1 row of a decision (price-free). */
export function athenaDecisionRow(d, atMs) {
  const lean = (k) => d.cards?.find((c) => c.key === k)?.lean ?? null;
  return {
    bar_close_ms: d.at_ms, history_ok: d.history_ok ? 1 : 0,
    hist_m15: d.history?.m15 ?? null, hist_h1: d.history?.h1 ?? null, hist_h4: d.history?.h4 ?? null, hist_d1: d.history?.d1 ?? null,
    d1: lean("D1"), h4: lean("H4"), h1: lean("H1"), m15: lean("M15"), key_levels: lean("KEY_LEVELS"), regime: lean("REGIME"), trend_tf: lean("TREND_TF"),
    score: d.quorum?.score ?? null, long_share: d.quorum?.long_share ?? null, short_share: d.quorum?.short_share ?? null,
    side: d.side ?? null, entry_rule_holds: d.entry_rule_holds ? 1 : 0, stance: d.stance, reason: d.reason, at_ms: atMs,
    source_tag: ATHENA_SOURCE_TAG,
  };
}
const DECISION_COLS = ["bar_close_ms", "history_ok", "hist_m15", "hist_h1", "hist_h4", "hist_d1", "d1", "h4", "h1", "m15", "key_levels", "regime", "trend_tf", "score", "long_share", "short_share", "side", "entry_rule_holds", "stance", "reason", "at_ms", "source_tag"];

async function kvJson(kv, key) {
  try { const v = await kv?.get?.(key); return v ? JSON.parse(v) : null; } catch { return null; }
}

/** The 1m bars after `afterMs`: the D1 archive (ledger_bars_1m) merged with the live KV 1m series. */
async function minuteBars(env, afterMs, nowMs) {
  const live = athenaBarsOf(await kvJson(env.SIGNAL_CACHE, SERIES("1m")), M1, nowMs).filter((b) => b.close_ms > afterMs);
  let archive = [];
  try {
    const rows = (await env.DB.prepare("SELECT minute_ms, o, h, l, c FROM ledger_bars_1m WHERE minute_ms > ? ORDER BY minute_ms LIMIT ?").bind(afterMs - M1, ATHENA_MAX_FILL_BARS).all()).results ?? [];
    archive = rows.map((r) => ({ open_ms: Number(r.minute_ms), close_ms: Number(r.minute_ms) + M1, open: Number(r.o), high: Number(r.h), low: Number(r.l), close: Number(r.c) })).filter((b) => b.close_ms > afterMs && b.close_ms <= nowMs);
  } catch { /* no archive: the live series alone */ }
  const by = new Map();
  for (const b of live) by.set(b.open_ms, b);
  for (const b of archive) by.set(b.open_ms, b);
  return [...by.values()].sort((a, b) => a.open_ms - b.open_ms);
}

/** The cloud TF rooms' own leans at a 15m bar: the 15m decision's witnesses D1, H4, H1, M15 (engine_decisions). */
async function cloudLeans(db, closes) {
  if (!closes.length) return new Map();
  const keys = closes.map((ms) => `OANDA:XAUUSD:15:${ms}`);
  const sql = `SELECT decision_key, (SELECT json_group_object(json_extract(w.value, '$.key'), json_extract(w.value, '$.lean')) FROM json_each(json_extract(decision_json, '$.witnesses')) w WHERE json_extract(w.value, '$.key') IN ('D1', 'H4', 'H1', 'M15')) AS tf FROM engine_decisions WHERE decision_key IN (${keys.map(() => "?").join(", ")})`;
  const rows = (await db.prepare(sql).bind(...keys).all()).results ?? [];
  const out = new Map();
  for (const r of rows) {
    const ms = Number(String(r.decision_key).split(":").at(-1));
    let tf = null; try { tf = JSON.parse(r.tf ?? "null"); } catch { tf = null; }
    if (isNum(ms) && tf) out.set(ms, { D1: r4(tf.D1), H4: r4(tf.H4), H1: r4(tf.H1), M15: r4(tf.M15) });
  }
  return out;
}

/**
 * The holes in the series held: the gaps that hold trading time (every bar of the 15m, 1H and 4H series) with minutes of the
 * feed's 1m bars inside them (ledger_bars_1m, kept 120 days, and the live KV 1m series). At most ATHENA_MAX_GAPS gaps are
 * looked up, newest first (a hole older than the buffers no longer matters).
 */
export const ATHENA_MAX_GAPS = 40;
async function athenaHoles(env, series) {
  const all = athenaBufferGaps(series, { read: { m15: Infinity, h1: Infinity, h4: Infinity } }).sort((a, b) => b.to_ms - a.to_ms).slice(0, ATHENA_MAX_GAPS);
  if (!all.length) return [];
  const live = athenaBarsOf(await kvJson(env.SIGNAL_CACHE, SERIES("1m")), M1, Infinity);
  let counts = [];
  try {
    const sql = all.map(() => "SELECT COUNT(*) AS n FROM ledger_bars_1m WHERE minute_ms >= ? AND minute_ms < ?").join(" UNION ALL ");
    counts = ((await env.DB.prepare(sql).bind(...all.flatMap((g) => [g.from_ms, g.to_ms])).all()).results ?? []).map((r) => Number(r.n) || 0);
  } catch { counts = all.map(() => 0); }
  return all.filter((g, i) => (counts[i] ?? 0) > 0 || live.some((b) => b.open_ms >= g.from_ms && b.open_ms < g.to_ms));
}

/** The cloud's Algo Labs veto per 5m bar (al_pm_bar_ctx, record-only context), for the momentum arms; none on failure. */
async function algoLabsVetoes(env, fromMs, toMs) {
  try {
    const rows = (await env.DB.prepare("SELECT bar_ms, veto_side FROM al_pm_bar_ctx WHERE bar_ms >= ? AND bar_ms <= ? ORDER BY bar_ms").bind(fromMs, toMs).all()).results ?? [];
    return rows.map((r) => [Number(r.bar_ms), r.veto_side === "BUY" || r.veto_side === "SELL" ? r.veto_side : null]);
  } catch { return []; }
}

/** A flat state for every arm. */
export function athenaRecordState(cursorMs, nowMs) {
  const arms = {};
  for (const a of ATHENA_ARMS) arms[a.arm] = armState(a);
  return { v: 1, started_ms: nowMs, cursor_ms: cursorMs, last_decision_ms: cursorMs, arms };
}
const armState = (a) => athenaPaperState({ maxPositions: a.max_positions, spread: ATHENA_BASE_SPREAD * a.cost_multiple, manage: a.manage ?? null });

/** The index of the last bar closed by `ms` (binary search), or -1. */
function lastClosedIdx(bars, ms) {
  let lo = 0, hi = bars.length - 1, out = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (bars[mid].close_ms <= ms) { out = mid; lo = mid + 1; } else hi = mid - 1; }
  return out;
}

/**
 * Pure: the 5m context of the experimental arms (src/athena-manage.mjs) from closed 5m bars and the Algo Labs veto per
 * 5m bar ([[bar_close_ms, "BUY" | "SELL" | null], ...], oldest first): at `clockMs`, the 5m trend reading of the latest
 * closed 5m bar (memoized per bar), the 5m ATR there (the trade's atr_5m at the entry), the 5m bars since the entry and
 * the veto of the latest bar.
 */
export function athenaManageContext(m5 = [], vetoes = []) {
  const memo = new Map();
  return (clockMs, pos) => {
    const j = lastClosedIdx(m5, clockMs);
    if (j < 0) return { trend5m: null, atr5: null, m5Since: [], vetoSide: null };
    const key = m5[j].close_ms;
    if (!memo.has(key)) memo.set(key, { trend: trend5mReading(m5.slice(Math.max(0, j - 299), j + 1), clockMs), atr: causalAtr14(m5.slice(Math.max(0, j - 15), j + 1)) });
    const { trend, atr } = memo.get(key);
    let from = j + 1;
    if (pos && Number.isFinite(pos.fill_ms)) { let lo = 0, hi = j; from = j + 1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (m5[mid].close_ms >= pos.fill_ms) { from = mid; hi = mid - 1; } else lo = mid + 1; } }
    let v = -1, lo = 0, hi = vetoes.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (vetoes[mid][0] <= clockMs) { v = mid; lo = mid + 1; } else hi = mid - 1; }
    return { trend5m: trend, atr5: Number.isFinite(atr) ? Math.round(atr * 100) / 100 : null, m5Since: m5.slice(from, j + 1), vetoSide: v >= 0 ? vetoes[v][1] ?? null : null };
  };
}

/**
 * Pure core of a run: steps every arm over `fills` with decisions from `series`, and lists the decisions of the in-hours
 * 15m closes after state.last_decision_ms. Returns { state, decisions, events } (events carry their arm).
 */
export function athenaRecordCore(state, { series, fills, nowMs, rules = ATHENA_RULES, holes = [], m5 = [], vetoes = [] }) {
  // an arm the state does not hold yet (an arm added after the state was saved) starts flat
  for (const a of ATHENA_ARMS) state.arms[a.arm] ??= armState(a);
  const manageCtx = athenaManageContext(m5, vetoes);
  const memo = new Map();
  const holeKeys = new Set(holes.map(gapKey));
  const at = (close) => {
    if (!memo.has(close)) {
      const inputs = athenaInputsAt(series, close, rules);
      const gaps = holeKeys.size && inputs.m15.length ? athenaBufferGaps(inputs).filter((g) => holeKeys.has(gapKey(g))) : [];
      memo.set(close, gaps.length ? athenaGapDecision(inputs, gaps, rules) : athenaDecision({ ...inputs, rules }));
    }
    return memo.get(close);
  };
  const lastClose = (clock) => { let j = series.m15.length; while (j > 0 && series.m15[j - 1].close_ms > clock) j--; return j ? series.m15[j - 1].close_ms : null; };
  const decisions = [];
  const upTo = fills.length ? fills.at(-1).close_ms : nowMs;
  for (const b of series.m15) {
    if (b.close_ms <= (state.last_decision_ms ?? 0) || b.close_ms > upTo) continue;
    const hour = new Date(b.close_ms).getUTCHours();
    if (hour < rules.burst_from_hour || hour >= rules.burst_to_hour) continue;
    decisions.push(at(b.close_ms));
  }
  const events = [];
  for (const b of fills) {
    for (const a of ATHENA_ARMS) {
      const s = state.arms[a.arm];
      const signalOf = a.plan === "baseline" ? baselineSignalOf : athenaSignalOf;
      const decide = (clock) => { const c = lastClose(clock); return c == null ? null : { close_ms: c, signal: signalOf(at(c)) }; };
      const { events: ev } = athenaPaperStep(s, b, decide, a.manage ? manageCtx : null);
      for (const e of ev) events.push({ ...e, arm: a.arm });
    }
    state.cursor_ms = b.close_ms;
  }
  if (decisions.length) state.last_decision_ms = Math.max(state.last_decision_ms ?? 0, ...decisions.map((d) => d.at_ms));
  else if (fills.length) state.last_decision_ms = Math.max(state.last_decision_ms ?? 0, lastClose(upTo) ?? 0);
  return { state, decisions, events, last_price: fills.at(-1)?.close ?? null };
}

/** One run of the record step. Returns a summary (no price). */
export async function runAthenaRecord(env, { now = Date.now() } = {}) {
  if (athenaMode(env) !== "record") return { status: "off" };
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db || !kv) return { status: "unavailable" };
  await ensureAthenaTables(db);
  const series = {
    m15: athenaBarsOf(await kvJson(kv, SERIES("15m")), 15 * M1, now),
    h1: athenaBarsOf(await kvJson(kv, SERIES("1h")), 60 * M1, now),
    h4: athenaBarsOf(await kvJson(kv, SERIES("4h")), 240 * M1, now),
  };
  if (!series.m15.length) return { status: "no_bars" };
  let state = await kvJson(kv, ATHENA_STATE_KEY);
  if (!state || state.v !== 1 || !state.arms) {
    // A first run starts flat at the latest closed 15m bar: nothing before it is replayed into the record.
    state = athenaRecordState(series.m15.at(-1).close_ms, now);
  }
  const m1 = await minuteBars(env, state.cursor_ms, now);
  const m5 = athenaBarsOf(await kvJson(kv, SERIES("5m")), M5, now);
  const fills = athenaFillBars(m1, m5, { afterMs: state.cursor_ms, nowMs: now });
  const holes = await athenaHoles(env, series);
  const vetoes = await algoLabsVetoes(env, state.cursor_ms - 2 * 86_400_000, now);
  const { decisions, events, last_price: lastPrice } = athenaRecordCore(state, { series, fills, nowMs: now, holes, m5, vetoes });

  const stmts = [];
  for (const d of decisions) {
    const row = athenaDecisionRow(d, now);
    stmts.push(db.prepare(`INSERT OR IGNORE INTO athena_decisions (${DECISION_COLS.join(", ")}) VALUES (${DECISION_COLS.map(() => "?").join(", ")})`).bind(...DECISION_COLS.map((c) => row[c])));
  }
  const armOf = Object.fromEntries(ATHENA_ARMS.map((a) => [a.arm, a]));
  for (const e of events) {
    const a = armOf[e.arm];
    if (e.kind === "open") {
      stmts.push(db.prepare("INSERT OR IGNORE INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, status, r, lock_stage, updated_ms, source_tag) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, 0, ?, ?)")
        .bind(e.arm, e.pos.id, a.variant, a.cost_multiple, a.plan, e.pos.side, e.pos.fill_ms, now, ATHENA_SOURCE_TAG));
    } else {
      // a position keeps the tag it opened under (null if it opened before the column)
      stmts.push(db.prepare(`INSERT INTO athena_positions (arm, id, variant, cost_multiple, plan, side, opened_ms, closed_ms, status, r, lock_stage, exit_reason, updated_ms, source_tag) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'closed', ?, ?, ?, ?, ?)
        ON CONFLICT(arm, id) DO UPDATE SET closed_ms = excluded.closed_ms, status = 'closed', r = excluded.r, lock_stage = excluded.lock_stage, exit_reason = excluded.exit_reason, updated_ms = excluded.updated_ms`)
        .bind(e.arm, e.pos.id, a.variant, a.cost_multiple, a.plan, e.pos.side, e.pos.fill_ms, e.close_ms, r4(e.r), e.pos.stage ?? 0, e.exit_reason, now, ATHENA_SOURCE_TAG));
    }
  }
  // the open positions' R at the last resolved bar, and the lock reached
  for (const a of ATHENA_ARMS) {
    const s = state.arms[a.arm];
    for (const p of s.open) stmts.push(db.prepare("UPDATE athena_positions SET r = ?, lock_stage = ?, updated_ms = ? WHERE arm = ? AND id = ? AND status = 'open'").bind(r4(openR(p, lastPrice, s.spread)), p.stage ?? 0, now, a.arm, p.id));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));

  // the cloud TF rooms' leans, once the 15m decision of the same bar exists (it may land after this run)
  let cloud = 0;
  try {
    const pending = ((await db.prepare("SELECT bar_close_ms FROM athena_decisions WHERE cloud_at_ms IS NULL AND bar_close_ms >= ? ORDER BY bar_close_ms DESC LIMIT 40").bind(now - 6 * 3_600_000).all()).results ?? []).map((r) => Number(r.bar_close_ms));
    const leans = await cloudLeans(db, pending);
    const ups = [...leans].map(([ms, l]) => db.prepare("UPDATE athena_decisions SET cloud_d1 = ?, cloud_h4 = ?, cloud_h1 = ?, cloud_m15 = ?, cloud_at_ms = ? WHERE bar_close_ms = ?").bind(l.D1, l.H4, l.H1, l.M15, now, ms));
    if (ups.length) await db.batch(ups);
    cloud = ups.length;
  } catch { /* the cloud leans are context: a failed read leaves them for the next run */ }

  await kv.put(ATHENA_STATE_KEY, JSON.stringify(state));
  return {
    status: "recorded", fills: fills.length, fills_5m: fills.filter((b) => b.close_ms - b.open_ms === M5).length, decisions: decisions.length,
    bar_gap: decisions.filter((d) => d.reason === "bar_gap").length, holes: holes.length,
    opened: events.filter((e) => e.kind === "open").length, closed: events.filter((e) => e.kind === "close").length, cloud_leans: cloud,
    open: Object.fromEntries(ATHENA_ARMS.map((a) => [a.arm, state.arms[a.arm].open.length])),
  };
}

/** Retention: decisions and closed positions older than ATHENA_KEEP_DAYS. */
export async function pruneAthena(env, { now = Date.now(), days = ATHENA_KEEP_DAYS, max = ATHENA_PRUNE_MAX } = {}) {
  const db = env?.DB;
  if (!db || athenaMode(env) === "off") return { status: "skipped" };
  try {
    const cut = now - days * 86_400_000;
    await db.prepare("DELETE FROM athena_decisions WHERE bar_close_ms IN (SELECT bar_close_ms FROM athena_decisions WHERE bar_close_ms < ? ORDER BY bar_close_ms LIMIT ?)").bind(cut, max).run();
    await db.prepare("DELETE FROM athena_positions WHERE rowid IN (SELECT rowid FROM athena_positions WHERE status = 'closed' AND closed_ms < ? ORDER BY closed_ms LIMIT ?)").bind(cut, max).run();
    return { status: "pruned" };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}
