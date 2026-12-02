// Corpus Oracle (owner 2026-11-11: "persiapkan engine baru bernama corpus oracle yang akan melakukan
// feeding data ke local lane dari live mt5 terminal sesuai dengan broker, pair dan user active dari
// omega"). Phase 1: the corpus.
//
// The Omega executor on the owner's MT5 terminal writes the broker's closed M1 bars of the symbol it
// trades (omega/corpus.json); the Omega bridge sends the new ones with each sync (outbound only, the
// same Access service token); the AI Worker keeps them only when they come from Omega's active user:
//   broker  the terminal's server equals the server of Omega's stored connection;
//   pair    the bars' symbol equals the symbol the executor reports (the pair Omega trades);
//   user    Omega's connection is stored and applied (its version is recorded with every bar).
// A bar from any other server, symbol or connection is refused and counted, never stored.
//
// Phase 1 stores the broker corpus (D1 corpus_bars, 14 days of M1), aggregates it to M5/M15/H1 and
// measures it against the TradingView feed the local lane computes from (the basis: offset, spread of
// the offset, return correlation, missing minutes). Nothing reads it for a decision yet. Phase 2 (a
// reviewed PR, docs/RFC_CORPUS_ORACLE.md): the pull adapter computes the local engines on the broker
// bars as shadow identities; they enter the decision lane only by earning parity (doctrine
// parity_trust_only). No price leaves this Worker for the kernel or Aether.
//
// Switch: CORPUS_ORACLE_MODE = "off" (default; the bars are ignored) | "shadow" (collect and measure).

import { archiveBrokerBars } from "./liquidity-lens.mjs";
import { sameBroker } from "./gold-symbol.mjs";
import { goldPausedAt } from "./market-hours.mjs";

export const CORPUS_TIMEFRAME = "M1";
export const CORPUS_MAX_BARS_PER_SYNC = 240;
export const CORPUS_KEEP_MS = 14 * 86_400_000;
/** TV-exit #1: a feed bridge's sources (gold and macro) are kept 30 days, for the offline replay (plan #11). */
export const FEED_KEEP_MS = 30 * 86_400_000;
const MINUTE = 60_000;
const SERIES_KEY = "market-data:v2:series:OANDA:XAUUSD|15m";

export function corpusMode(env) {
  const m = String(env?.CORPUS_ORACLE_MODE ?? "off").trim().toLowerCase();
  return m === "shadow" ? "shadow" : "off";
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const clean = (s, n = 64) => String(s ?? "").replace(/[^\x20-\x7E]/g, "").trim().slice(0, n);
/** The corpus source id: one per broker server and symbol. */
export const corpusSource = (server, symbol) => `mt5:${clean(server).toLowerCase()}:${clean(symbol).toUpperCase()}`;

/**
 * Pure: the corpus a bridge sent, checked against Omega's active broker, pair and user. Returns
 * { ok, source, bars, refused } or { ok: false, error }. A bar is [t_ms, o, h, l, c, tick_volume, spread].
 */
export function validateCorpus(corpus, { executor = null, connection = null, now = Date.now() } = {}) {
  if (!corpus || typeof corpus !== "object") return { ok: false, error: "no_corpus" };
  if (corpus.timeframe !== CORPUS_TIMEFRAME) return { ok: false, error: "timeframe_must_be_M1" };
  if (!connection || connection.status !== "stored" || !finite(Number(connection.version))) return { ok: false, error: "no_active_user" };
  const server = clean(corpus.server), symbol = clean(corpus.symbol, 32);
  if (!server || !symbol) return { ok: false, error: "server_and_symbol_required" };
  if (server !== clean(connection.server)) return { ok: false, error: "broker_mismatch" };
  if (!executor || clean(executor.server) !== server) return { ok: false, error: "executor_broker_mismatch" };
  if (clean(executor.symbol?.name, 32) !== symbol) return { ok: false, error: "pair_mismatch" };
  const { bars, refused } = validBars(corpus.bars, now);
  return { ok: true, source: corpusSource(server, symbol), server, symbol, connection_version: Number(connection.version), bars, refused };
}

/**
 * Pure: closed, aligned, ordered, consistent M1 bars of the last 14 days; the others are counted. CG2 (2026-11-28): a bar
 * on a minute gold does not trade (the weekend and the daily break, goldPausedAt) is refused as well.
 */
function validBars(rowsIn, now, { keep = "newest" } = {}) {
  // keep "oldest" (the feed's macro bars, TV-exit #1): every bar is checked in time order and the oldest
  // CORPUS_MAX_BARS_PER_SYNC valid ones are kept, so a cursor walks forward through a longer file. "newest" as before.
  if (keep === "oldest") {
    const sorted = (Array.isArray(rowsIn) ? rowsIn : []).slice(0, 10_000).filter(Array.isArray).sort((a, b) => Number(a[0]) - Number(b[0]));
    const all = validBars(sorted, now, { keep: "all" });
    return { bars: all.bars.slice(0, CORPUS_MAX_BARS_PER_SYNC), refused: all.refused };
  }
  const rows = Array.isArray(rowsIn) ? (keep === "all" ? rowsIn : rowsIn.slice(-CORPUS_MAX_BARS_PER_SYNC)) : [];
  const bars = [];
  let refused = 0, last = -Infinity;
  for (const b of rows) {
    const [t, o, h, l, c, v, s] = Array.isArray(b) ? b : [];
    const ok = finite(t) && t % MINUTE === 0 && t + MINUTE <= now && t > now - CORPUS_KEEP_MS && t > last
      && [o, h, l, c].every((x) => finite(x) && x > 0) && l <= Math.min(o, c) && h >= Math.max(o, c) && !goldPausedAt(t);
    if (!ok) { refused += 1; continue; }
    last = t;
    bars.push({ t, o, h, l, c, v: finite(v) && v >= 0 ? Math.round(v) : null, s: finite(s) && s >= 0 ? Math.round(s) : null });
  }
  return { bars, refused };
}

/** Pure: M1 bars aggregated to `minutes` (5, 15, 60), keyed by the bar's close; only complete bars. */
export function aggregateBars(bars, minutes) {
  const span = minutes * MINUTE;
  const groups = new Map();
  for (const b of bars) {
    const open = Math.floor(b.t / span) * span;
    (groups.get(open) || groups.set(open, []).get(open)).push(b);
  }
  const out = [];
  for (const [open, list] of [...groups].sort((a, b) => a[0] - b[0])) {
    if (list.length !== minutes) continue; // a missing minute leaves the bar incomplete
    list.sort((a, b) => a.t - b.t);
    out.push({ open_ms: open, close_ms: open + span, open: list[0].o, high: Math.max(...list.map((x) => x.h)), low: Math.min(...list.map((x) => x.l)), close: list.at(-1).c, tick_volume: list.reduce((n, x) => n + (x.v ?? 0), 0) });
  }
  return out;
}

/**
 * Pure: the broker corpus against the TradingView feed on matching closed bars. The offset is broker
 * minus TradingView close (brokers quote their own price); the correlation is of bar-to-bar returns.
 */
export function corpusBasis(broker, reference) {
  const ref = new Map(reference.map((r) => [r.close_ms, r]));
  const pairs = broker.filter((b) => ref.has(b.close_ms)).map((b) => [b, ref.get(b.close_ms)]);
  if (pairs.length < 2) return { matched: pairs.length, offset_mean: null, offset_sd: null, offset_max_abs: null, return_correlation: null };
  const offs = pairs.map(([b, r]) => b.close - r.close);
  const mean = offs.reduce((s, x) => s + x, 0) / offs.length;
  const sd = Math.sqrt(offs.reduce((s, x) => s + (x - mean) ** 2, 0) / offs.length);
  const rb = [], rr = [];
  for (let i = 1; i < pairs.length; i++) { rb.push(pairs[i][0].close - pairs[i - 1][0].close); rr.push(pairs[i][1].close - pairs[i - 1][1].close); }
  const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const mb = m(rb), mr = m(rr);
  const cov = rb.reduce((s, x, i) => s + (x - mb) * (rr[i] - mr), 0);
  const vb = rb.reduce((s, x) => s + (x - mb) ** 2, 0), vr = rr.reduce((s, x) => s + (x - mr) ** 2, 0);
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { matched: pairs.length, offset_mean: r3(mean), offset_sd: r3(sd), offset_max_abs: r3(Math.max(...offs.map(Math.abs))), return_correlation: vb > 0 && vr > 0 ? r3(cov / Math.sqrt(vb * vr)) : null };
}

// ---------------------------------------------------------------- storage

export const CORPUS_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS corpus_bars (
    source TEXT NOT NULL,
    minute_ms INTEGER NOT NULL,
    o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL,
    tick_volume INTEGER,
    spread_points INTEGER,
    connection_version INTEGER NOT NULL,
    received_ms INTEGER NOT NULL,
    PRIMARY KEY (source, minute_ms)
  )`,
  `CREATE TABLE IF NOT EXISTS corpus_sources (
    source TEXT PRIMARY KEY,
    server TEXT NOT NULL,
    symbol TEXT NOT NULL,
    connection_version INTEGER NOT NULL,
    last_minute_ms INTEGER,
    stored INTEGER NOT NULL DEFAULT 0,
    refused INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_ms INTEGER NOT NULL
  )`,
  // F1: the sources a feed bridge (data-only, src/feed-bridge.mjs) sent, by bridge id. The executor's reads leave them out.
  `CREATE TABLE IF NOT EXISTS corpus_feeds (
    source TEXT PRIMARY KEY,
    bridge_id TEXT NOT NULL,
    updated_ms INTEGER NOT NULL
  )`
]);
let ready = false;
export function resetCorpusSchemaCacheForTests() { ready = false; }
async function ensureSchema(db) {
  if (ready) return;
  for (const sql of CORPUS_SCHEMA_SQL) await db.prepare(sql).run();
  // BF1 (a): the earliest open hole of the source, cached so a sync without a hole reads nothing more.
  try { await db.prepare("ALTER TABLE corpus_sources ADD COLUMN backfill_from_ms INTEGER").run(); } catch { /* already there */ }
  ready = true;
}

// ---------------------------------------------------------------- BF1 (a): the backfill cursor
// After a reconnect or a broker switch the terminal's corpus file holds only its last N bars, so the minutes in between
// were never sent (27 Nov 02:13-04:55Z). Each sync answers `corpus_backfill_from_ms`: the source's first missing trading
// minute inside the last BACKFILL_WINDOW_MS (gold's weekends and daily breaks are not holes), or null. The bridge
// (1.8.3, with the owner's go) asks its terminal for the bars from there; until then the field is read by nothing.
// For a source with no bar yet (a new feed or broker), the floor is the newest minute any other gold source stored, so
// the minutes since the series last had data are asked for. The value is cached on the source's row
// (backfill_from_ms): a sync that opens no hole while none is open reads nothing more.
export const BACKFILL_WINDOW_MS = 10 * 3_600_000;
/**
 * FB4-hotfix (2026-12-01, the feed's 00:32-17:08Z outage): a hole older than the window was answered with the window's
 * start, now - 10 h, a new minute every minute. The bridge restarts its walk whenever the answer changes, and OmegaFeed's
 * answer to a request (the newest 600 closed bars, exactly 10 hours) began a minute after it, so no chunk was ever sent.
 * The floor is now 9 h 30 min back, rounded up to a quarter-hour, so it holds for up to 15 minutes and lies inside the
 * EA's 600 bars.
 */
export const BACKFILL_ASK_MS = BACKFILL_WINDOW_MS - 30 * MINUTE;
export const BACKFILL_FLOOR_STEP_MS = 15 * MINUTE;
/** Pure: the oldest minute a backfill may ask for at `now` (FB4-hotfix): steady within a quarter-hour. */
export function backfillFloor(now) {
  return Math.ceil((now - BACKFILL_ASK_MS) / BACKFILL_FLOOR_STEP_MS) * BACKFILL_FLOOR_STEP_MS;
}

/** Pure: the first minute in [fromMs, toMs) at which gold trades, or null (BACKFILL_WINDOW_MS bounds the walk). */
export function firstTradingMinute(fromMs, toMs) {
  if (![fromMs, toMs].every(finite) || !(toMs > fromMs)) return null;
  const stop = Math.min(toMs, fromMs + BACKFILL_WINDOW_MS + MINUTE);
  for (let t = Math.ceil(fromMs / MINUTE) * MINUTE; t < stop; t += MINUTE) if (!goldPausedAt(t)) return t;
  return null;
}

/** The first missing trading minute of `source` inside the window ending at `now` (`floorMs`: the stored minute before its first bar), or null. */
export async function earliestHole(db, source, { floorMs = null, now = Date.now() } = {}) {
  const from = backfillFloor(now);
  let before = finite(floorMs) ? floorMs : null;
  if (before == null) {
    const t = (await db.prepare("SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = ? AND minute_ms < ?").bind(source, from).first())?.t;
    before = t == null ? null : Number(t);
  }
  const rows = ((await db.prepare(`SELECT t, prev FROM (SELECT minute_ms AS t, LAG(minute_ms) OVER (ORDER BY minute_ms) AS prev FROM corpus_bars WHERE source = ? AND minute_ms >= ?)
    WHERE prev IS NULL OR t - prev > ? ORDER BY t`).bind(source, from, MINUTE).all()).results) || [];
  for (const r of rows) {
    const prev = r.prev == null ? (finite(before) ? before : null) : Number(r.prev);
    if (prev == null) continue;
    const hole = firstTradingMinute(Math.max(prev + MINUTE, from), Number(r.t));
    if (hole != null) return hole;
  }
  return null;
}

/**
 * The backfill cursor after a sync stored `batch` (its validated bars) into `source`, `prev` its row before the sync
 * ({ last_minute_ms, backfill_from_ms } or null). Cached on the row. Never throws (null).
 */
async function backfillCursor(db, source, { prev, batch, now, peers = "mt5:%" }) {
  try {
    const prevLast = finite(Number(prev?.last_minute_ms)) && prev?.last_minute_ms != null ? Number(prev.last_minute_ms) : null;
    const cached = prev?.backfill_from_ms != null && finite(Number(prev.backfill_from_ms)) ? Number(prev.backfill_from_ms) : null;
    const first = batch.length ? Math.min(...batch.map((b) => b.t)) : null;
    const isNew = prevLast == null;
    const opened = prevLast != null && first != null && first - prevLast > MINUTE && firstTradingMinute(Math.max(prevLast + MINUTE, backfillFloor(now)), first) != null;
    if (cached == null && !isNew && !opened) return null;
    let floorMs = null;
    if (isNew) {
      const other = await db.prepare("SELECT MAX(last_minute_ms) AS t FROM corpus_sources WHERE source LIKE ? AND source <> ? AND last_minute_ms IS NOT NULL").bind(peers, source).first();
      floorMs = finite(Number(other?.t)) && other?.t != null ? Number(other.t) : null;
      if (floorMs == null) return null;
    }
    const hole = await earliestHole(db, source, { floorMs, now });
    if (hole !== cached) await db.prepare("UPDATE corpus_sources SET backfill_from_ms = ? WHERE source = ?").bind(hole, source).run();
    return hole;
  } catch { return null; }
}

/**
 * FB4-hotfix: a feed's backfill cursor for a sync that stored no gold bar (no new closed minute yet, or a refused corpus).
 * The answer used to be null then, and the bridge dropped its walk and its request to the EA every other minute. The
 * cached value stands while it is inside the floor; an older one is recomputed (and re-cached). Never throws (null).
 */
export async function feedBackfillCursor(env, bridgeId, { now = Date.now() } = {}) {
  try {
    const db = env?.DB;
    if (!db || corpusMode(env) === "off") return null;
    const row = await db.prepare("SELECT s.source, s.backfill_from_ms AS b FROM corpus_sources s JOIN corpus_feeds f ON f.source = s.source WHERE f.bridge_id = ? AND s.source LIKE 'mt5:%' ORDER BY s.updated_ms DESC LIMIT 1").bind(bridgeId).first();
    if (!row || row.b == null || !finite(Number(row.b))) return null;
    const cached = Number(row.b);
    if (cached >= backfillFloor(now)) return cached;
    const hole = await earliestHole(db, row.source, { now });
    if (hole !== cached) await db.prepare("UPDATE corpus_sources SET backfill_from_ms = ? WHERE source = ?").bind(hole, row.source).run();
    return hole;
  } catch { return null; }
}

// ---------------------------------------------------------------- CG2: shifted copies (feed incident 2026-11-28)
// A terminal that writes its bars right after a weekend login, before it has the trade server's clock, takes its server
// time for UTC: at 10:25:58Z one sync carried 120 bars (27 Nov 19:43-21:42Z) that were exactly the stored bars of two
// hours earlier. A batch whose new bars equal the source's stored bars at a whole-hour shift is refused whole and logged.
export const SHIFT_HOURS = Object.freeze(Array.from({ length: 28 }, (_, i) => (i < 14 ? i - 14 : i - 13)));
const HOUR_MS = 3_600_000;
const sameOhlc = (a, b) => a && b && Number(a.o) === Number(b.o) && Number(a.h) === Number(b.h) && Number(a.l) === Number(b.l) && Number(a.c) === Number(b.c);

/**
 * The shift at which the batch's new bars (after `prevLast`) copy the source's stored bars, or null. Two of the newest
 * three new non-flat bars must match at the same whole-hour shift, then at least 80 % of the new non-flat bars at it.
 * One indexed lookup of at most 84 minutes per sync with a new bar; a range read only when two samples match.
 */
export async function detectShiftedCopy(db, source, bars, { prevLast = null } = {}) {
  const fresh = bars.filter((b) => (prevLast == null || b.t > prevLast) && b.h > b.l);
  const samples = fresh.slice(-3);
  if (samples.length < 2) return null;
  const minutes = samples.flatMap((b) => SHIFT_HOURS.map((h) => b.t - h * HOUR_MS));
  const rows = ((await db.prepare(`SELECT minute_ms, o, h, l, c FROM corpus_bars WHERE source = ? AND minute_ms IN (${minutes.map(() => "?").join(",")})`).bind(source, ...minutes).all()).results) || [];
  const at = new Map(rows.map((r) => [Number(r.minute_ms), r]));
  for (const h of SHIFT_HOURS) {
    const hits = samples.filter((b) => sameOhlc(b, at.get(b.t - h * HOUR_MS))).length;
    if (hits < 2) continue;
    const lo = Math.min(...fresh.map((b) => b.t)) - h * HOUR_MS, hi = Math.max(...fresh.map((b) => b.t)) - h * HOUR_MS;
    const stored = ((await db.prepare("SELECT minute_ms, o, h, l, c FROM corpus_bars WHERE source = ? AND minute_ms BETWEEN ? AND ?").bind(source, lo, hi).all()).results) || [];
    const byMin = new Map(stored.map((r) => [Number(r.minute_ms), r]));
    const matched = fresh.filter((b) => sameOhlc(b, byMin.get(b.t - h * HOUR_MS))).length;
    if (matched >= 0.8 * fresh.length) return { shift_hours: h, matched, of: fresh.length };
  }
  return null;
}

/** The refusal of a shifted batch: counted on the source, logged once per source and isolate while it repeats. */
const SHIFT_LOGGED = new Set();
async function refuseShifted(db, v, hit, { now }) {
  if (!SHIFT_LOGGED.has(v.source)) { SHIFT_LOGGED.add(v.source); console.warn("corpus_shifted_copy_refused", JSON.stringify({ source: v.source, shift_hours: hit.shift_hours, matched: hit.matched, of: hit.of, bars: v.bars.length })); }
  await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, 'shifted_copy', ?)
    ON CONFLICT(source) DO UPDATE SET refused = refused + excluded.refused, last_error = excluded.last_error, updated_ms = excluded.updated_ms`)
    .bind(v.source, v.server, v.symbol, v.connection_version, v.bars.length, now).run();
}

/**
 * The one-time repair of the 10:25:58Z batch (the owner's "Guard + bersihkan (Recommended)", 2026-11-28): its rows of
 * that source, at 27 Nov 19:43-21:42Z, that equal the stored bar two hours earlier, are deleted; the source's newest
 * minute is set back to its newest remaining bar. Deterministic and idempotent (a second run deletes nothing); logged.
 */
export const SHIFTED_BATCH_2026_11_28 = Object.freeze({
  source: "mt5:oanda_global-live-1:XAUUSD.SML", received_ms: 1795861558378,
  from_ms: Date.UTC(2026, 10, 27, 19, 43), to_ms: Date.UTC(2026, 10, 27, 21, 42), shift_ms: 2 * HOUR_MS
});
export async function repairShiftedBatch(db, spec = SHIFTED_BATCH_2026_11_28) {
  const r = await db.prepare(`DELETE FROM corpus_bars WHERE source = ? AND received_ms = ? AND minute_ms BETWEEN ? AND ? AND EXISTS (
      SELECT 1 FROM corpus_bars b WHERE b.source = corpus_bars.source AND b.minute_ms = corpus_bars.minute_ms - ?
        AND b.o = corpus_bars.o AND b.h = corpus_bars.h AND b.l = corpus_bars.l AND b.c = corpus_bars.c)`)
    .bind(spec.source, spec.received_ms, spec.from_ms, spec.to_ms, spec.shift_ms).run();
  const deleted = Number(r?.meta?.changes) || 0;
  const reset = await db.prepare(`UPDATE corpus_sources SET last_minute_ms = (SELECT MAX(minute_ms) FROM corpus_bars WHERE source = ?)
    WHERE source = ? AND last_minute_ms > COALESCE((SELECT MAX(minute_ms) FROM corpus_bars WHERE source = ?), 0)`).bind(spec.source, spec.source, spec.source).run();
  const last = (await db.prepare("SELECT last_minute_ms FROM corpus_sources WHERE source = ?").bind(spec.source).first())?.last_minute_ms ?? null;
  const out = { source: spec.source, deleted, cursor_reset: Number(reset?.meta?.changes) > 0, last_minute_ms: last == null ? null : Number(last) };
  if (deleted || out.cursor_reset) console.log("corpus_shifted_batch_repaired", JSON.stringify({ ...out, last_minute: out.last_minute_ms == null ? null : new Date(out.last_minute_ms).toISOString() }));
  return out;
}
let repaired = false;
export function resetShiftRepairForTests() { repaired = false; SHIFT_LOGGED.clear(); }
/** Once per isolate, from the feed sync: the repair above. Never throws. */
export async function repairShiftedBatchOnce(env) {
  if (repaired || !env?.DB) return null;
  repaired = true;
  try { await ensureSchema(env.DB); return await repairShiftedBatch(env.DB); } catch (e) { console.warn("corpus_shifted_batch_repair_failed", String(e?.message ?? e).slice(0, 120)); return null; }
}

/**
 * Bridge sync step: stores the new bars of Omega's active broker, pair and user. Returns the cursor
 * (the newest stored minute) so the bridge sends only newer bars. Never throws; off by default.
 */
export async function ingestCorpus(env, corpus, { executor = null, now = Date.now() } = {}) {
  if (corpusMode(env) === "off" || !corpus) return { mode: corpusMode(env), cursor_ms: null };
  const db = env.DB;
  await ensureSchema(db);
  const connection = await db.prepare("SELECT version, status, server FROM omega_connection WHERE id = 1").first().catch(() => null);
  const v = validateCorpus(corpus, { executor, connection, now });
  if (!v.ok) {
    const source = corpusSource(corpus?.server, corpus?.symbol);
    await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET refused = refused + excluded.refused, last_error = excluded.last_error, updated_ms = excluded.updated_ms`)
      .bind(source, clean(corpus?.server), clean(corpus?.symbol, 32), Number(connection?.version) || 0, Array.isArray(corpus?.bars) ? corpus.bars.length : 0, v.error, now).run();
    return { mode: "shadow", error: v.error, cursor_ms: null };
  }
  const prevRow = await db.prepare("SELECT last_minute_ms, backfill_from_ms FROM corpus_sources WHERE source = ?").bind(v.source).first().catch(() => null);
  const shifted = await detectShiftedCopy(db, v.source, v.bars, { prevLast: prevRow?.last_minute_ms == null ? null : Number(prevRow.last_minute_ms) });
  if (shifted) { await refuseShifted(db, v, shifted, { now }); return { mode: "shadow", error: "shifted_copy", shift_hours: shifted.shift_hours, cursor_ms: prevRow?.last_minute_ms ?? null }; }
  let stored = 0;
  for (const b of v.bars) {
    const r = await db.prepare("INSERT OR IGNORE INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(v.source, b.t, b.o, b.h, b.l, b.c, b.v, b.s, v.connection_version, now).run();
    if (Number(r?.meta?.changes)) stored += 1;
  }
  // The liquidity lens's archive (docs/RFC_POSITIONING_LIQUIDITY.md §4.1): the same validated bars under the account's
  // opaque reference (never the account number), kept 120 days. Never blocks the corpus.
  try {
    if (typeof executor?.account_ref === "string") {
      const legacy = !(typeof executor?.account?.login_hash === "string" && /^[0-9a-f]{64}$/.test(executor.account.login_hash));
      await archiveBrokerBars(db, { accountRef: executor.account_ref, legacy, source: v.source, digits: Number.isInteger(executor?.symbol?.digits) ? executor.symbol.digits : null, connectionVersion: v.connection_version, bars: v.bars, now });
    }
  } catch { /* the corpus stands */ }
  const last = await db.prepare("SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = ?").bind(v.source).first();
  await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(source) DO UPDATE SET connection_version = excluded.connection_version, last_minute_ms = excluded.last_minute_ms, stored = stored + excluded.stored, refused = refused + excluded.refused, last_error = NULL, updated_ms = excluded.updated_ms`)
    .bind(v.source, v.server, v.symbol, v.connection_version, last?.t ?? null, stored, v.refused, now).run();
  // A feed's sources (gold and macro) are kept FEED_KEEP_MS and pruned by the feed's own ingest (TV-exit #1).
  if (stored && new Date(now).getUTCMinutes() === 0) await db.prepare("DELETE FROM corpus_bars WHERE minute_ms < ? AND source NOT IN (SELECT source FROM corpus_feeds)").bind(now - CORPUS_KEEP_MS).run();
  const backfill = await backfillCursor(db, v.source, { prev: prevRow, batch: v.bars, now });
  return { mode: "shadow", source: v.source, stored, refused: v.refused, cursor_ms: last?.t ?? null, backfill_from_ms: backfill };
}

/**
 * Pure (F1): a feed bridge's corpus, checked against the feed's own stored connection and terminal state (never Omega's
 * active broker: a feed is another broker by design). The symbol must be the feed terminal's own chart symbol.
 */
export function validateFeedCorpus(corpus, { connection = null, state = null, now = Date.now() } = {}) {
  if (!corpus || typeof corpus !== "object") return { ok: false, error: "no_corpus" };
  if (corpus.timeframe !== CORPUS_TIMEFRAME) return { ok: false, error: "timeframe_must_be_M1" };
  if (!connection || connection.status !== "stored" || !finite(Number(connection.version))) return { ok: false, error: "no_feed_connection" };
  const server = clean(corpus.server), symbol = clean(corpus.symbol, 32);
  if (!server || !symbol) return { ok: false, error: "server_and_symbol_required" };
  if (server !== clean(connection.server)) return { ok: false, error: "broker_mismatch" };
  if (!state || clean(state.server) !== server) return { ok: false, error: "feed_broker_mismatch" };
  if (clean(state.symbol?.name, 32) !== symbol) return { ok: false, error: "pair_mismatch" };
  const { bars, refused } = validBars(corpus.bars, now);
  return { ok: true, source: corpusSource(server, symbol), server, symbol, connection_version: Number(connection.version), bars, refused };
}

/**
 * F1: a feed bridge's gold M1 bars into the corpus, as their own source, marked a feed (corpus_feeds). A source that is
 * already an executor's (the same server and symbol stored without the mark) is refused: a feed never writes into the
 * executor's own series. No account archive (a feed has no account). Never throws; off with the corpus.
 */
export async function ingestFeedCorpus(env, corpus, { bridgeId, connection = null, state = null, now = Date.now() } = {}) {
  if (corpusMode(env) === "off" || !corpus) return { mode: corpusMode(env), cursor_ms: null };
  const db = env.DB;
  await ensureSchema(db);
  const v = validateFeedCorpus(corpus, { connection, state, now });
  if (!v.ok) return { mode: "shadow", error: v.error, cursor_ms: null };
  // A feed on the executor's own broker is no independent source (and would hide the executor's bars): refused. The
  // broker, not the server string ("FxPro-MT5" and "FxPro-MT5 Demo" are one broker; sameBroker, as MX1 compares them).
  const exec = await db.prepare("SELECT server FROM omega_connection WHERE id = 1").first().catch(() => null);
  if (exec?.server && (clean(exec.server) === v.server || sameBroker(exec.server, v.server))) return { mode: "shadow", error: "feed_on_executor_server", cursor_ms: null };
  const mark = await db.prepare("SELECT bridge_id FROM corpus_feeds WHERE source = ?").bind(v.source).first();
  if (!mark) {
    const owned = await db.prepare("SELECT 1 AS x FROM corpus_sources WHERE source = ?").bind(v.source).first();
    if (owned) return { mode: "shadow", error: "source_is_executor", cursor_ms: null };
  } else if (mark.bridge_id !== bridgeId) return { mode: "shadow", error: "source_of_another_feed", cursor_ms: null };
  await db.prepare("INSERT INTO corpus_feeds (source, bridge_id, updated_ms) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET updated_ms = excluded.updated_ms").bind(v.source, bridgeId, now).run();
  const prevRow = await db.prepare("SELECT last_minute_ms, backfill_from_ms FROM corpus_sources WHERE source = ?").bind(v.source).first().catch(() => null);
  const shifted = await detectShiftedCopy(db, v.source, v.bars, { prevLast: prevRow?.last_minute_ms == null ? null : Number(prevRow.last_minute_ms) });
  if (shifted) { await refuseShifted(db, v, shifted, { now }); return { mode: "shadow", error: "shifted_copy", shift_hours: shifted.shift_hours, cursor_ms: prevRow?.last_minute_ms ?? null }; }
  let stored = 0;
  for (const b of v.bars) {
    const r = await db.prepare("INSERT OR IGNORE INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(v.source, b.t, b.o, b.h, b.l, b.c, b.v, b.s, v.connection_version, now).run();
    if (Number(r?.meta?.changes)) stored += 1;
  }
  const last = await db.prepare("SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = ?").bind(v.source).first();
  await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(source) DO UPDATE SET connection_version = excluded.connection_version, last_minute_ms = excluded.last_minute_ms, stored = stored + excluded.stored, refused = refused + excluded.refused, last_error = NULL, updated_ms = excluded.updated_ms`)
    .bind(v.source, v.server, v.symbol, v.connection_version, last?.t ?? null, stored, v.refused, now).run();
  // TV-exit #1: every feed source (gold and macro) is kept 30 days (the offline replay, plan #11), pruned here hourly.
  if (stored && new Date(now).getUTCMinutes() === 0) await db.prepare("DELETE FROM corpus_bars WHERE source IN (SELECT source FROM corpus_feeds) AND minute_ms < ?").bind(now - FEED_KEEP_MS).run();
  const backfill = await backfillCursor(db, v.source, { prev: prevRow, batch: v.bars, now });
  return { mode: "shadow", source: v.source, stored, refused: v.refused, cursor_ms: last?.t ?? null, backfill_from_ms: backfill };
}

/** F1: a feed source is preferred by the MT5 fallback while its newest bar is at most this old. */
export const FEED_FRESH_MS = 3 * 60_000;

/** The most bars one corpusBars read returns (about a day of M1). */
export const CORPUS_READ_MAX = 1500;

/**
 * The MT5 fallback's read (docs/RFC_MT5_FALLBACK.md; owner 2026-11-11): the closed M1 bars of the
 * active source (the one updated last) opening after `sinceMs`, oldest first, at most `limit`.
 * Only bars from Omega's active broker, pair and user are ever stored, so the source is that user's.
 * Returns { source, bars: [{ t, o, h, l, c, v }] }; an empty list when the corpus is off or empty.
 */
export async function readCorpusBars(env, { sinceMs = 0, limit = CORPUS_READ_MAX, preferFeed = false, now = Date.now() } = {}) {
  const db = env?.DB;
  if (corpusMode(env) === "off" || !db) return { source: null, bars: [] };
  try {
    await ensureSchema(db);
    // F1: the MT5 fallback (preferFeed) reads a fresh feed source first (another broker than the executor's); every other
    // reader (the ladder, the gates, the basis) reads the executor's own source only, never a feed's.
    let src = preferFeed
      ? await db.prepare("SELECT s.source, s.server, s.symbol FROM corpus_sources s JOIN corpus_feeds f ON f.source = s.source WHERE s.last_minute_ms IS NOT NULL AND s.last_minute_ms >= ? AND s.source LIKE 'mt5:%' ORDER BY s.last_minute_ms DESC, s.updated_ms DESC LIMIT 1").bind(now - FEED_FRESH_MS).first()
      : null;
    // The traded pair's source (mt5:...), never a macro symbol's (mt5macro:...), never a feed's.
    if (!src) src = await db.prepare("SELECT source, server, symbol FROM corpus_sources WHERE last_minute_ms IS NOT NULL AND source LIKE 'mt5:%' AND source NOT IN (SELECT source FROM corpus_feeds) ORDER BY updated_ms DESC LIMIT 1").first();
    if (!src) return { source: null, bars: [] };
    const n = Math.max(1, Math.min(CORPUS_READ_MAX, Number(limit) || CORPUS_READ_MAX));
    const since = finite(Number(sinceMs)) ? Number(sinceMs) : 0;
    const rows = ((await db.prepare("SELECT minute_ms AS t, o, h, l, c, tick_volume AS v FROM corpus_bars WHERE source = ? AND minute_ms > ? ORDER BY minute_ms LIMIT ?").bind(src.source, since, n).all()).results) || [];
    const feed = Boolean(await db.prepare("SELECT 1 AS x FROM corpus_feeds WHERE source = ?").bind(src.source).first());
    return { source: src.source, server: src.server, symbol: src.symbol, feed, bars: rows.map((r) => ({ t: Number(r.t), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: r.v == null ? null : Number(r.v) })) };
  } catch {
    return { source: null, bars: [] };
  }
}

/** The status for GET /api/corpus/status: sources, freshness, completeness and the basis. Never throws. */
export async function corpusStatus(env, { now = Date.now() } = {}) {
  const mode = corpusMode(env);
  const db = env?.DB;
  if (!db) return { mode, sources: [] };
  try { await ensureSchema(db); } catch { return { mode, sources: [] }; }
  const rows = ((await db.prepare("SELECT * FROM corpus_sources WHERE source NOT LIKE 'mt5macro:%' ORDER BY updated_ms DESC LIMIT 8").all().catch(() => ({ results: [] }))).results) || [];
  // The macro symbols (MT5 fallback, stage 2): freshness and counts only; their basis is not gold's.
  const macro = (((await db.prepare("SELECT source, symbol, last_minute_ms, stored, refused FROM corpus_sources WHERE source LIKE 'mt5macro:%' ORDER BY source").all().catch(() => ({ results: [] }))).results) || [])
    .map((m) => ({ source: m.source, symbol: m.symbol, last_bar_age_s: finite(m.last_minute_ms) ? Math.max(0, Math.round((now - m.last_minute_ms - MINUTE) / 1000)) : null, stored: m.stored, refused: m.refused }));
  let reference = [];
  try {
    const rec = JSON.parse((await env.SIGNAL_CACHE?.get?.(SERIES_KEY)) || "null");
    reference = (Array.isArray(rec?.candles) ? rec.candles : []).map((c) => ({ close_ms: Date.parse(c.close_time), close: Number(c.close) })).filter((c) => Number.isFinite(c.close_ms) && finite(c.close));
  } catch { reference = []; }
  const sources = [];
  for (const s of rows) {
    const since = now - 86_400_000;
    const bars = ((await db.prepare("SELECT minute_ms AS t, o, h, l, c, tick_volume AS v FROM corpus_bars WHERE source = ? AND minute_ms >= ? ORDER BY minute_ms").bind(s.source, since).all().catch(() => ({ results: [] }))).results) || [];
    const m15 = aggregateBars(bars, 15);
    const span = bars.length ? Math.round((bars.at(-1).t - bars[0].t) / MINUTE) + 1 : 0;
    sources.push({
      source: s.source, server: s.server, symbol: s.symbol, connection_version: s.connection_version,
      last_bar_age_s: finite(s.last_minute_ms) ? Math.max(0, Math.round((now - s.last_minute_ms - MINUTE) / 1000)) : null,
      bars_24h: bars.length, missing_minutes_24h: Math.max(0, span - bars.length), m15_complete_24h: m15.length,
      stored: s.stored, refused: s.refused, last_error: s.last_error ?? null,
      basis_m15: corpusBasis(m15.map((b) => ({ close_ms: b.close_ms, close: b.close })), reference)
    });
  }
  // Phase 2 (2026-11-11): the broker shadow lane's agreement with TradingView's engines; it feeds nothing.
  return { mode, phase: 2, feeds_local_lane: false, sources, macro, shadow: await brokerShadowSummary(env, { now }) };
}

// ---------------------------------------------------------------- the MT5 fallback, stage 2 (2026-11-11)
// Owner 2026-11-11: the AI Worker's input as with TradingView, no regression. Besides the traded pair,
// the executor sends the broker's closed M1 bars of the macro symbols the pull adapter reads from
// TradingView (silver, oil, and the six pairs of the ICE dollar index, from which DXY is computed) and
// the USD economic calendar of MQL5 with its released values. Same rules: only from Omega's active
// broker and user (the terminal's server equals the stored connection's and the executor's); only the
// listed bases; the bars validated as the pair's. Sources `mt5macro:<server>:<BASE>`, so the pair's
// source is never mistaken for one. Read by the pull adapter (corpusBars with a base) and by the
// economic-calendar step when TradingView's calendar fails.

export const MACRO_BASES = Object.freeze(["XAGUSD", "USOIL", "EURUSD", "USDJPY", "GBPUSD", "USDCAD", "USDSEK", "USDCHF"]);
export const macroSource = (server, base) => `mt5macro:${clean(server).toLowerCase()}:${base}`;
const baseOf = (b) => clean(b, 16).toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Pure: the macro corpus checked against Omega's active broker and user. */
export function validateCorpusMacro(payload, { executor = null, connection = null, now = Date.now() } = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.series)) return { ok: false, error: "no_corpus_macro" };
  if (!connection || connection.status !== "stored" || !finite(Number(connection.version))) return { ok: false, error: "no_active_user" };
  const server = clean(payload.server);
  if (!server) return { ok: false, error: "server_required" };
  if (server !== clean(connection.server)) return { ok: false, error: "broker_mismatch" };
  if (!executor || clean(executor.server) !== server) return { ok: false, error: "executor_broker_mismatch" };
  return { ok: true, server, connection_version: Number(connection.version), ...macroSeries(payload, server, now) };
}

/** Pure: the listed bases of a macro payload, each once, its bars validated as the pair's (`keep`: see validBars). */
function macroSeries(payload, server, now, { keep = "newest" } = {}) {
  const series = [];
  let refusedSeries = 0;
  for (const s of payload.series.slice(0, 16)) {
    const base = baseOf(s?.base);
    if (!MACRO_BASES.includes(base) || series.some((x) => x.base === base)) { refusedSeries += 1; continue; }
    const { bars, refused } = validBars(s.bars, now, { keep });
    series.push({ base, symbol: clean(s?.symbol, 32), source: macroSource(server, base), bars, refused });
  }
  return { series, refused_series: refusedSeries };
}

/** Bridge sync step: stores the macro bars; returns each base's cursor. Never throws; off with the corpus. */
export async function ingestCorpusMacro(env, payload, { executor = null, now = Date.now() } = {}) {
  if (corpusMode(env) === "off" || !payload) return { mode: corpusMode(env), cursors: null };
  try {
    const db = env.DB;
    await ensureSchema(db);
    const connection = await db.prepare("SELECT version, status, server FROM omega_connection WHERE id = 1").first().catch(() => null);
    const v = validateCorpusMacro(payload, { executor, connection, now });
    if (!v.ok) return { mode: "shadow", error: v.error, cursors: null };
    const cursors = {};
    let stored = 0;
    for (const s of v.series) {
      let n = 0;
      for (const b of s.bars) {
        const r = await db.prepare("INSERT OR IGNORE INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(s.source, b.t, b.o, b.h, b.l, b.c, b.v, b.s, v.connection_version, now).run();
        if (Number(r?.meta?.changes)) n += 1;
      }
      const last = await db.prepare("SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = ?").bind(s.source).first();
      await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
        ON CONFLICT(source) DO UPDATE SET symbol = excluded.symbol, connection_version = excluded.connection_version, last_minute_ms = excluded.last_minute_ms, stored = stored + excluded.stored, refused = refused + excluded.refused, last_error = NULL, updated_ms = excluded.updated_ms`)
        .bind(s.source, v.server, s.symbol || s.base, v.connection_version, last?.t ?? null, n, s.refused, now).run();
      if (last?.t != null) cursors[s.base] = Number(last.t);
      stored += n;
    }
    return { mode: "shadow", stored, cursors };
  } catch (error) {
    return { mode: "shadow", error: String(error?.message ?? error).slice(0, 120), cursors: null };
  }
}

/**
 * One macro base's M1 bars after a time, oldest first. TV-exit #1: a fresh feed bridge's source first (its newest bar at
 * most FEED_FRESH_MS old); else the source updated last (a feed's or the executor's), as before. Never throws.
 */
export async function readMacroBars(env, { base, sinceMs = 0, limit = CORPUS_READ_MAX, now = Date.now() } = {}) {
  const db = env?.DB;
  const b = baseOf(base);
  if (corpusMode(env) === "off" || !db || !MACRO_BASES.includes(b)) return { source: null, bars: [] };
  try {
    await ensureSchema(db);
    let src = await db.prepare("SELECT s.source, s.server, s.symbol FROM corpus_sources s JOIN corpus_feeds f ON f.source = s.source WHERE s.last_minute_ms IS NOT NULL AND s.last_minute_ms >= ? AND s.source LIKE ? ORDER BY s.last_minute_ms DESC, s.updated_ms DESC LIMIT 1").bind(now - FEED_FRESH_MS, `mt5macro:%:${b}`).first();
    if (!src) src = await db.prepare("SELECT source, server, symbol FROM corpus_sources WHERE last_minute_ms IS NOT NULL AND source LIKE ? ORDER BY updated_ms DESC LIMIT 1").bind(`mt5macro:%:${b}`).first();
    if (!src) return { source: null, bars: [] };
    const n = Math.max(1, Math.min(CORPUS_READ_MAX, Number(limit) || CORPUS_READ_MAX));
    const rows = ((await db.prepare("SELECT minute_ms AS t, o, h, l, c, tick_volume AS v FROM corpus_bars WHERE source = ? AND minute_ms > ? ORDER BY minute_ms LIMIT ?").bind(src.source, finite(Number(sinceMs)) ? Number(sinceMs) : 0, n).all()).results) || [];
    const feed = Boolean(await db.prepare("SELECT 1 AS x FROM corpus_feeds WHERE source = ?").bind(src.source).first());
    return { source: src.source, server: src.server, symbol: src.symbol, base: b, feed, bars: rows.map((r) => ({ t: Number(r.t), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), v: r.v == null ? null : Number(r.v) })) };
  } catch {
    return { source: null, bars: [] };
  }
}

// ---------------------------------------------------------------- TV-exit #1: the feed bridge's macro bars
// The owner 2026-11-28 ("lanjutkan migrasi semua, lepas dari tradingview"), the orchestrator's plan #1: the feed
// bridge's corpus_macro.json (OmegaFeed 1.01+, bridge 1.8.1+) is stored as the feed's own macro sources. Checked
// against the feed's own stored connection and terminal (never the executor's broker, as validateFeedCorpus), marked a
// feed in corpus_feeds; a source the executor already owns, or another feed's, is skipped. The feed sends its macro
// bars only once the server answers `corpus_macro_cursors`, so the cursors are answered on every sync of an eligible
// feed, with or without bars.

/** Pure: a feed bridge's macro corpus, checked against the feed's own connection and terminal state. */
export function validateFeedCorpusMacro(payload, { connection = null, state = null, now = Date.now() } = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.series)) return { ok: false, error: "no_corpus_macro" };
  if (!connection || connection.status !== "stored" || !finite(Number(connection.version))) return { ok: false, error: "no_feed_connection" };
  const server = clean(payload.server);
  if (!server) return { ok: false, error: "server_required" };
  if (server !== clean(connection.server)) return { ok: false, error: "broker_mismatch" };
  if (!state || clean(state.server) !== server) return { ok: false, error: "feed_broker_mismatch" };
  return { ok: true, server, connection_version: Number(connection.version), ...macroSeries(payload, server, now, { keep: "oldest" }) };
}

/**
 * The most macro bars one feed sync stores, across its series (the orchestrator's review of TV-exit #1: D1 counts at
 * most 1,000 queries per Worker invocation, and the first syncs after a reopen carry every base's full file). Taken
 * round-robin, each series' oldest bars first, so every base's cursor advances; the bridge sends the rest after them.
 */
export const FEED_MACRO_BARS_PER_SYNC = 600;

/** Pure: the series with at most `max` bars in total, round-robin, each keeping its oldest bars. */
export function capMacroSeries(series, max = FEED_MACRO_BARS_PER_SYNC) {
  const take = series.map(() => 0);
  let left = Math.max(0, Math.floor(max)), moved = true;
  while (left > 0 && moved) {
    moved = false;
    for (let i = 0; i < series.length && left > 0; i += 1) if (take[i] < series[i].bars.length) { take[i] += 1; left -= 1; moved = true; }
  }
  return series.map((s, i) => ({ ...s, bars: s.bars.slice(0, take[i]), deferred: s.bars.length - take[i] }));
}

/** This feed's macro cursors on its connection's server: { BASE: newest minute_ms } of the sources marked its own. */
async function feedMacroCursors(db, { bridgeId, server }) {
  const rows = ((await db.prepare("SELECT s.source, s.last_minute_ms FROM corpus_sources s JOIN corpus_feeds f ON f.source = s.source WHERE f.bridge_id = ? AND s.source LIKE ? AND s.last_minute_ms IS NOT NULL")
    .bind(bridgeId, `mt5macro:${clean(server).toLowerCase()}:%`).all()).results) || [];
  const out = {};
  for (const r of rows) { const base = String(r.source).split(":").pop(); if (MACRO_BASES.includes(base) && finite(Number(r.last_minute_ms))) out[base] = Number(r.last_minute_ms); }
  return out;
}

/**
 * FB4 (b) (the orchestrator 2026-12-01, approved): a macro hole cursor per base, behind a bridge-capability check. After
 * an outage a feed's macro file holds only its last bars, so the minutes in between never arrive (2026-12-01: the
 * 00:31-13:10Z hole stayed in every macro base). Like gold's BF1 cursor, each base gets its first missing trading minute
 * inside the backfill window (gold's pauses are not holes; the same floor, backfillFloor), cached on its source row
 * (corpus_sources.backfill_from_ms). Answered as `corpus_macro_backfill_from_ms` ({ BASE: ms }, {} when none) only to a
 * feed bridge at MACRO_BACKFILL_BRIDGE_MIN or later, the first that asks its terminal for older macro bars (spec only,
 * docs/SSOT.md); an older bridge gets no field and no extra query. Never throws.
 */
export const MACRO_BACKFILL_BRIDGE_MIN = "1.9.0";
export function macroBackfillCapable(bridgeVersion) {
  const v = typeof bridgeVersion === "string" ? bridgeVersion.trim() : "";
  if (!/^\d+(\.\d+){0,3}$/.test(v)) return false;
  const a = v.split(".").map(Number), b = MACRO_BACKFILL_BRIDGE_MIN.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
  return true;
}
/** This feed's cached macro holes on its server, an older one recomputed: { BASE: first missing minute }. */
async function feedMacroHoles(db, { bridgeId, server, now }) {
  const rows = ((await db.prepare("SELECT s.source, s.backfill_from_ms AS b FROM corpus_sources s JOIN corpus_feeds f ON f.source = s.source WHERE f.bridge_id = ? AND s.source LIKE ? AND s.backfill_from_ms IS NOT NULL")
    .bind(bridgeId, `mt5macro:${clean(server).toLowerCase()}:%`).all()).results) || [];
  const out = {};
  for (const r of rows) {
    const base = String(r.source).split(":").pop();
    if (!MACRO_BASES.includes(base) || !finite(Number(r.b))) continue;
    let hole = Number(r.b);
    if (hole < backfillFloor(now)) {
      hole = await earliestHole(db, r.source, { now });
      await db.prepare("UPDATE corpus_sources SET backfill_from_ms = ? WHERE source = ?").bind(hole, r.source).run();
    }
    if (hole != null) out[base] = hole;
  }
  return out;
}

/**
 * Feed sync step: a feed's macro bars (or none) → { mode, cursors, stored?, error? }. `cursors` is null when the feed
 * may not send macro bars (the corpus off, no stored login, its terminal on another server than its login, or on the
 * executor's broker); an object otherwise, empty before the first bar. Never throws.
 */
export async function ingestFeedCorpusMacro(env, payload, { bridgeId, connection = null, state = null, bridgeVersion = null, now = Date.now() } = {}) {
  if (corpusMode(env) === "off") return { mode: "off", cursors: null };
  try {
    const db = env.DB;
    await ensureSchema(db);
    const server = clean(connection?.server);
    if (!connection || connection.status !== "stored" || !server || !state || clean(state.server) !== server) return { mode: "shadow", cursors: null, ...(payload ? { error: "no_feed_connection" } : {}) };
    const exec = await db.prepare("SELECT server FROM omega_connection WHERE id = 1").first().catch(() => null);
    if (exec?.server && (clean(exec.server) === server || sameBroker(exec.server, server))) return { mode: "shadow", cursors: null, ...(payload ? { error: "feed_on_executor_server" } : {}) };
    // FB4 (b): the holes only for a bridge that can ask its terminal for them.
    const capable = macroBackfillCapable(bridgeVersion);
    const holes = async () => (capable ? { backfill: await feedMacroHoles(db, { bridgeId, server, now }) } : {});
    if (!payload) return { mode: "shadow", cursors: await feedMacroCursors(db, { bridgeId, server }), ...(await holes()) };
    const v = validateFeedCorpusMacro(payload, { connection, state, now });
    if (!v.ok) return { mode: "shadow", error: v.error, cursors: await feedMacroCursors(db, { bridgeId, server }), ...(await holes()) };
    let stored = 0, skipped = 0, deferred = 0;
    for (const s of capMacroSeries(v.series)) {
      deferred += s.deferred;
      const mark = await db.prepare("SELECT bridge_id FROM corpus_feeds WHERE source = ?").bind(s.source).first();
      if (mark ? mark.bridge_id !== bridgeId : await db.prepare("SELECT 1 AS x FROM corpus_sources WHERE source = ?").bind(s.source).first()) { skipped += 1; continue; }
      // The mark once per source (corpus_sources.updated_ms carries the freshness): one write less per base and minute.
      if (!mark) await db.prepare("INSERT INTO corpus_feeds (source, bridge_id, updated_ms) VALUES (?, ?, ?) ON CONFLICT(source) DO NOTHING").bind(s.source, bridgeId, now).run();
      const prevRow = capable ? await db.prepare("SELECT last_minute_ms, backfill_from_ms FROM corpus_sources WHERE source = ?").bind(s.source).first().catch(() => null) : null;
      // One D1 batch per series (a batch counts as one query against the per-invocation limit).
      const inserts = s.bars.map((b) => db.prepare("INSERT OR IGNORE INTO corpus_bars (source, minute_ms, o, h, l, c, tick_volume, spread_points, connection_version, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(s.source, b.t, b.o, b.h, b.l, b.c, b.v, b.s, v.connection_version, now));
      const results = inserts.length ? await db.batch(inserts) : [];
      const n = results.reduce((k, r) => k + (Number(r?.meta?.changes) ? 1 : 0), 0);
      const last = await db.prepare("SELECT MAX(minute_ms) AS t FROM corpus_bars WHERE source = ?").bind(s.source).first();
      await db.prepare(`INSERT INTO corpus_sources (source, server, symbol, connection_version, last_minute_ms, stored, refused, last_error, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
        ON CONFLICT(source) DO UPDATE SET symbol = excluded.symbol, connection_version = excluded.connection_version, last_minute_ms = excluded.last_minute_ms, stored = stored + excluded.stored, refused = refused + excluded.refused, last_error = NULL, updated_ms = excluded.updated_ms`)
        .bind(s.source, v.server, s.symbol || s.base, v.connection_version, last?.t ?? null, n, s.refused, now).run();
      // FB4 (b): a batch that opens a hole (or a new source, against the same base's other sources) caches its cursor.
      if (capable) await backfillCursor(db, s.source, { prev: prevRow, batch: s.bars, now, peers: `mt5macro:%:${s.base}` });
      stored += n;
    }
    return { mode: "shadow", stored, deferred, skipped_series: skipped + v.refused_series, cursors: await feedMacroCursors(db, { bridgeId, server }), ...(await holes()) };
  } catch (error) {
    return { mode: "shadow", error: String(error?.message ?? error).slice(0, 120), cursors: null };
  }
}

// The USD economic calendar of MQL5 (the terminal's built-in calendar, with released values).
const CALENDAR_SCHEMA = `CREATE TABLE IF NOT EXISTS mt5_calendar (
  value_id TEXT PRIMARY KEY, title TEXT NOT NULL, time TEXT NOT NULL, currency TEXT NOT NULL, importance INTEGER,
  actual REAL, forecast REAL, previous REAL, unit TEXT, received_ms INTEGER NOT NULL)`;
const CALENDAR_KEEP_MS = 30 * 86_400_000;
const numOrNull = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** Pure: MQL5 calendar events from Omega's active broker, USD only, within 30 days back and 3 ahead. */
export function validateMt5Calendar(payload, { executor = null, connection = null, now = Date.now() } = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.events)) return { ok: false, error: "no_calendar" };
  if (!connection || connection.status !== "stored") return { ok: false, error: "no_active_user" };
  const server = clean(payload.server);
  if (!server || server !== clean(connection.server) || !executor || clean(executor.server) !== server) return { ok: false, error: "broker_mismatch" };
  const events = [];
  for (const e of payload.events.slice(0, 400)) {
    const t = Number(e?.time_ms), title = clean(e?.title, 140), currency = clean(e?.currency, 4).toUpperCase();
    if (!title || currency !== "USD" || !finite(t) || t < now - CALENDAR_KEEP_MS || t > now + 3 * 86_400_000) continue;
    events.push({ value_id: clean(String(e?.value_id ?? ""), 32) || `${t}:${title}`, title, time: new Date(t).toISOString(), currency, importance: finite(Number(e?.importance)) ? Number(e.importance) : null, actual: numOrNull(e?.actual), forecast: numOrNull(e?.forecast), previous: numOrNull(e?.previous), unit: clean(e?.unit, 16) || null });
  }
  return { ok: true, events };
}

/**
 * The MQL5 calendar's ingest status (the calendar fallback, owner 2026-12-02): one row, the last payload, the last
 * payload taken and the last refusal code. mt5_calendar's received_ms moves only when a value changes, so it cannot
 * tell a quiet calendar from one that stopped arriving (2026-12-01 15:03Z, found by the orchestrator's read). Codes only.
 */
const CALENDAR_STATUS_SCHEMA = "CREATE TABLE IF NOT EXISTS mt5_calendar_status (id INTEGER PRIMARY KEY CHECK (id = 1), last_payload_ms INTEGER, last_ok_ms INTEGER, last_error TEXT, last_events INTEGER, written_ms INTEGER)";
async function recordCalendarStatus(db, now, { ok, error = null, events = null, writtenMs = null }) {
  try {
    await db.prepare(CALENDAR_STATUS_SCHEMA).run();
    await db.prepare(`INSERT INTO mt5_calendar_status (id, last_payload_ms, last_ok_ms, last_error, last_events, written_ms) VALUES (1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET last_payload_ms = excluded.last_payload_ms, last_ok_ms = COALESCE(excluded.last_ok_ms, last_ok_ms), last_error = excluded.last_error, last_events = COALESCE(excluded.last_events, last_events), written_ms = COALESCE(excluded.written_ms, written_ms)`)
      .bind(now, ok ? now : null, ok ? null : String(error || "refused").replace(/[^a-z_]/g, "").slice(0, 32), ok ? events : null, ok && finite(Number(writtenMs)) ? Number(writtenMs) : null).run();
  } catch { /* the status is a record; the ingest is not held by it */ }
}
/**
 * The MQL5 calendar's ingest status, or null (no payload since this row exists). Never throws. Freshness reads this row
 * only, never mt5_calendar.received_ms (the orchestrator 2026-12-02: that moves only on a changed value).
 */
export async function readMt5CalendarStatus(env) {
  try {
    const row = await env?.DB?.prepare("SELECT last_payload_ms, last_ok_ms, last_error, last_events, written_ms FROM mt5_calendar_status WHERE id = 1").first();
    return row ? { last_payload_ms: row.last_payload_ms ?? null, last_ok_ms: row.last_ok_ms ?? null, last_error: row.last_error ?? null, last_events: row.last_events ?? null, written_ms: row.written_ms ?? null } : null;
  } catch { return null; /* the table may not exist yet */ }
}

/** Bridge sync step: stores the MQL5 calendar. Never throws; off with the corpus. */
// CG1 (2026-11-27): an unchanged event is not rewritten (the EA sends its 9-day window every 5 minutes: ~50 rows a time).
export async function ingestMt5Calendar(env, payload, { executor = null, now = Date.now() } = {}) {
  if (corpusMode(env) === "off" || !payload) return { mode: corpusMode(env) };
  try {
    const db = env.DB;
    const connection = await db.prepare("SELECT version, status, server FROM omega_connection WHERE id = 1").first().catch(() => null);
    const v = validateMt5Calendar(payload, { executor, connection, now });
    if (!v.ok) { await recordCalendarStatus(db, now, { ok: false, error: v.error }); return { mode: "shadow", error: v.error }; }
    await db.prepare(CALENDAR_SCHEMA).run();
    for (const e of v.events) {
      await db.prepare(`INSERT INTO mt5_calendar (value_id, title, time, currency, importance, actual, forecast, previous, unit, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(value_id) DO UPDATE SET actual = COALESCE(excluded.actual, actual), forecast = COALESCE(excluded.forecast, forecast), previous = COALESCE(excluded.previous, previous), received_ms = excluded.received_ms
        WHERE (excluded.actual IS NOT NULL AND excluded.actual IS NOT mt5_calendar.actual) OR (excluded.forecast IS NOT NULL AND excluded.forecast IS NOT mt5_calendar.forecast) OR (excluded.previous IS NOT NULL AND excluded.previous IS NOT mt5_calendar.previous)`)
        .bind(e.value_id, e.title, e.time, e.currency, e.importance, e.actual, e.forecast, e.previous, e.unit, now).run();
    }
    await db.prepare("DELETE FROM mt5_calendar WHERE time < ?").bind(new Date(now - CALENDAR_KEEP_MS).toISOString()).run();
    await recordCalendarStatus(db, now, { ok: true, events: v.events.length, writtenMs: payload.written_ms });
    return { mode: "shadow", events: v.events.length };
  } catch (error) {
    await recordCalendarStatus(env.DB, now, { ok: false, error: "store_failed" });
    return { mode: "shadow", error: String(error?.message ?? error).slice(0, 120) };
  }
}

/** The MQL5 calendar's USD events in a window, in the gateway's normalized shape. Never throws. */
/**
 * TV-exit #5 (2026-11-28): the EA writes the MQL5 unit as its enum number (ENUM_CALENDAR_EVENT_UNIT); a reader shows
 * "%" for CALENDAR_UNIT_PERCENT (1) and no unit for the other numbers. A text unit passes as it is.
 */
export function mt5UnitLabel(unit) {
  const u = String(unit ?? "").trim();
  if (!u) return null;
  if (/^\d+$/.test(u)) return u === "1" ? "%" : null;
  return u;
}
export async function readMt5Calendar(env, { fromMs, toMs } = {}) {
  try {
    await env.DB.prepare(CALENDAR_SCHEMA).run();
    const rows = (await env.DB.prepare("SELECT * FROM mt5_calendar WHERE time >= ? AND time <= ? ORDER BY time").bind(new Date(fromMs).toISOString(), new Date(toMs).toISOString()).all())?.results || [];
    return rows.map((r) => ({ id: r.value_id, title: r.title, time: r.time, country: "US", currency: "USD", importance: r.importance, actual: r.actual, forecast: r.forecast, previous: r.previous, unit: mt5UnitLabel(r.unit), source: "mt5" }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- phase 2: the broker shadow lane (2026-11-11)
// The pull adapter runs the 15m engines once more on the broker's M15 bars and sends the field-by-field
// agreement with TradingView's records (market-data-ingestion/src/broker-shadow.mjs). Kept here, shown on
// the corpus status; it feeds no parity, room, decision or signal.
const SHADOW_SCHEMA = `CREATE TABLE IF NOT EXISTS broker_shadow (
  candle_key TEXT NOT NULL, engine TEXT NOT NULL, source TEXT, fields INTEGER NOT NULL, matched INTEGER NOT NULL,
  mismatched_json TEXT, direction_match INTEGER, recorded_ms INTEGER NOT NULL, PRIMARY KEY (candle_key, engine))`;
const SHADOW_ENGINES = Object.freeze(["prophet", "gmi", "mizan"]);
const SHADOW_KEEP_MS = 30 * 86_400_000;

/** RPC from the pull adapter: one 15m bar's agreement per engine. Never throws. */
export async function recordBrokerShadow(env, payload, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db || !payload || typeof payload !== "object") return { ok: false, error: "unavailable" };
  const key = clean(payload.candle_key, 80);
  if (!/^[A-Z]+:[A-Z0-9]+:15:\d+$/.test(key)) return { ok: false, error: "invalid_candle_key" };
  try {
    await db.prepare(SHADOW_SCHEMA).run();
    let stored = 0;
    for (const [engine, e] of Object.entries(payload.engines || {})) {
      if (!SHADOW_ENGINES.includes(engine) || !finite(e?.fields) || !finite(e?.matched) || e.matched > e.fields) continue;
      const mismatched = Array.isArray(e.mismatched) ? e.mismatched.slice(0, 20).map((m) => clean(m, 80)) : [];
      const dm = e.direction_match === true ? 1 : e.direction_match === false ? 0 : null;
      await db.prepare(`INSERT INTO broker_shadow (candle_key, engine, source, fields, matched, mismatched_json, direction_match, recorded_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(candle_key, engine) DO UPDATE SET fields = excluded.fields, matched = excluded.matched, mismatched_json = excluded.mismatched_json, direction_match = excluded.direction_match, recorded_ms = excluded.recorded_ms`)
        .bind(key, engine, clean(payload.source, 80) || null, e.fields, e.matched, JSON.stringify(mismatched), dm, now).run();
      stored += 1;
    }
    await db.prepare("DELETE FROM broker_shadow WHERE recorded_ms < ?").bind(now - SHADOW_KEEP_MS).run();
    return { ok: true, stored };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, 120) };
  }
}

/** The shadow lane's agreement over the last `days`, per engine. Never throws. */
export async function brokerShadowSummary(env, { now = Date.now(), days = 7 } = {}) {
  try {
    await env.DB.prepare(SHADOW_SCHEMA).run();
    const rows = (await env.DB.prepare("SELECT engine, fields, matched, mismatched_json, direction_match FROM broker_shadow WHERE recorded_ms >= ?").bind(now - days * 86_400_000).all())?.results || [];
    const out = {};
    for (const engine of SHADOW_ENGINES) {
      const list = rows.filter((r) => r.engine === engine);
      if (!list.length) continue;
      const fields = list.reduce((n, r) => n + r.fields, 0), matched = list.reduce((n, r) => n + r.matched, 0);
      const withDir = list.filter((r) => r.direction_match != null);
      const counts = {};
      for (const r of list) for (const f of JSON.parse(r.mismatched_json || "[]")) counts[f] = (counts[f] || 0) + 1;
      out[engine] = {
        bars: list.length,
        field_agreement: fields ? Math.round((matched / fields) * 1000) / 1000 : null,
        direction_agreement: withDir.length ? Math.round((withDir.filter((r) => r.direction_match === 1).length / withDir.length) * 1000) / 1000 : null,
        most_different: Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([field, bars]) => ({ field, bars }))
      };
    }
    return { days, engines: out };
  } catch {
    return { days, engines: {} };
  }
}
