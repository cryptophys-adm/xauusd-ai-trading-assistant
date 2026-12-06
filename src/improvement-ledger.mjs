// RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §6 "Audit", owner 2026-12-06: "keputusannya sesuai
// rekomendasimu"): the append-only improvement ledger. One row each time a self-improvement loop applies a change to
// live (or recorded) behaviour; a row is later closed, once, with its realised effect or a rollback flag. Nothing here
// changes any loop's decision or timing: the loops call recordImprovement / recordRollback after they have applied (or
// reverted) a change, and every write is a no-op unless RSI_MODE is "record", and never throws.
//
// What a row holds: the loop, its level (L1 tune; L2/L3 come in later phases) and subsystem (decision_weights, council,
// execution, knowledge), a hash of the state before and after (sha256 of the canonical JSON, 16 hex), a price-free one-line
// summary, the validation the loop ran (its own numbers, price-free), when it was applied and when its attribution window
// ends, and later the realised effect (realised_json) or the rollback flag. Never a raw price and never an actor identity:
// summaryOf drops any number that reads like a gold price and validationOf drops identity-like keys.
//
// Append-only: rows are only INSERTed; the one UPDATE closes a row (realised_json / rolled_back / closed_at) and only while
// it is open (closed_at IS NULL); before_hash, after_hash, summary and validation_json are never rewritten.

export const RSI_LEDGER_VERSION = "cryptophys.improvement-ledger.v1";
/** The owner's switch (FS1). P1: "off" (code default) | "record" (wrangler: writes ledger rows only). */
export const RSI_MODES = Object.freeze(["off", "record"]);
export const RSI_LEVELS = Object.freeze(["L1", "L2", "L3"]);
export const RSI_SUBSYSTEMS = Object.freeze(["decision_weights", "council", "execution", "knowledge"]);

/** Pure: the one reader of RSI_MODE: "record" or "off" (anything else). */
export function rsiMode(env) {
  const m = String(env?.RSI_MODE ?? "off").trim().toLowerCase();
  return m === "record" ? "record" : "off";
}

export const IMPROVEMENT_LEDGER_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS improvement_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    change_key TEXT NOT NULL UNIQUE,
    loop TEXT NOT NULL, level TEXT NOT NULL, subsystem TEXT NOT NULL,
    before_hash TEXT, after_hash TEXT, summary TEXT NOT NULL, validation_json TEXT,
    applied_at TEXT NOT NULL, window_end TEXT,
    realised_json TEXT, rolled_back INTEGER NOT NULL DEFAULT 0, closed_at TEXT,
    ledger_version TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_improvement_ledger_loop ON improvement_ledger(loop, applied_at)",
  "CREATE INDEX IF NOT EXISTS idx_improvement_ledger_applied ON improvement_ledger(applied_at)",
  "CREATE INDEX IF NOT EXISTS idx_improvement_ledger_open ON improvement_ledger(closed_at, window_end)"
]);

const ensured = new WeakSet();
export async function ensureImprovementLedgerSchema(db) {
  if (!db?.prepare || ensured.has(db)) return;
  for (const sql of IMPROVEMENT_LEDGER_SCHEMA_SQL) await db.prepare(sql).run();
  ensured.add(db);
}

/** Pure: the canonical JSON of a value (object keys sorted, at any depth). */
export function canonicalJson(value) {
  const walk = (v) => (Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, walk(v[k])])) : v);
  return JSON.stringify(walk(value === undefined ? null : value));
}

/** The 16-hex sha256 of a state's canonical JSON, or null for no state. */
export async function stateHash(value) {
  if (value === undefined || value === null) return null;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/** A number that reads like a gold price (3 to 5 digits before the point, or a thousands comma). */
const PRICE_LIKE = /\$?\b(?:\d{1,2},\d{3}|\d{3,5})(?:\.\d+)?\b/g;
/** Pure: a price-free one-line summary, at most 240 characters (price-like numbers become "[n]"). */
export function summaryOf(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().replace(PRICE_LIKE, "[n]").slice(0, 240) || "change";
}

/** Keys that could carry an actor identity or a raw price; dropped at any depth. */
const DROP_KEYS = /^(actor|actors|owner|user|user_id|email|by|approved_by|requested_by|account|account_id|login|name_of|price|prices|entry|stop|sl|tp|tp1|tp2|close|open|high|low)$/i;
/** Pure: a validation record with identity- or price-like keys dropped and price-like numbers in strings masked. */
export function validationOf(v) {
  const walk = (x, depth) => {
    if (depth > 6) return null;
    if (Array.isArray(x)) return x.slice(0, 50).map((y) => walk(y, depth + 1));
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).filter(([k]) => !DROP_KEYS.test(k)).map(([k, y]) => [k, walk(y, depth + 1)]));
    if (typeof x === "string") return x.replace(PRICE_LIKE, "[n]").slice(0, 240);
    return typeof x === "number" || typeof x === "boolean" || x === null ? x : null;
  };
  return v === undefined ? null : walk(v, 0);
}

const iso = (t) => new Date(t).toISOString();

/**
 * Records one applied change (RSI_MODE "record" only; otherwise, or without D1, does nothing). `key` makes the write
 * idempotent (a loop that re-runs over the same change writes it once); by default it is the loop, the after-hash and
 * the applied time. Never throws; returns { status }.
 */
export async function recordImprovement(env, {
  loop, level = "L1", subsystem, before = null, after = null, summary, validation = null,
  windowDays = 7, now = Date.now(), key = null, beforeHash = undefined
} = {}) {
  if (rsiMode(env) !== "record") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare || !loop || !RSI_SUBSYSTEMS.includes(subsystem) || !RSI_LEVELS.includes(level)) return { status: "skipped" };
  try {
    await ensureImprovementLedgerSchema(db);
    // beforeHash: a caller that only kept the earlier state's hash (the change-detected loops) passes it as is.
    const [bh, ah] = await Promise.all([beforeHash !== undefined ? beforeHash : stateHash(before), stateHash(after)]);
    const appliedAt = iso(now);
    const windowEnd = Number.isFinite(windowDays) && windowDays > 0 ? iso(now + windowDays * 86_400_000) : null;
    const changeKey = String(key ?? `${loop}:${ah ?? "none"}:${appliedAt}`).slice(0, 200);
    const r = await db.prepare(`INSERT OR IGNORE INTO improvement_ledger
      (change_key, loop, level, subsystem, before_hash, after_hash, summary, validation_json, applied_at, window_end, ledger_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(changeKey, loop, level, subsystem, bh, ah, summaryOf(summary), validation == null ? null : JSON.stringify(validationOf(validation)), appliedAt, windowEnd, RSI_LEDGER_VERSION)
      .run();
    return { status: r?.meta?.changes === 0 ? "duplicate" : "written", change_key: changeKey };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/**
 * Records a rollback (RSI_MODE "record" only): closes the loop's latest open row (or the row with `key`) with rolled_back
 * 1 and the reason, price-free. Only an open row is touched; its before/after are never rewritten. Never throws.
 */
export async function recordRollback(env, { loop, key = null, reason = "rollback", now = Date.now() } = {}) {
  if (rsiMode(env) !== "record") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare || !loop) return { status: "skipped" };
  try {
    await ensureImprovementLedgerSchema(db);
    const realised = JSON.stringify({ rollback: true, reason: summaryOf(reason) });
    const r = key
      ? await db.prepare("UPDATE improvement_ledger SET rolled_back = 1, realised_json = ?, closed_at = ? WHERE change_key = ? AND loop = ? AND closed_at IS NULL").bind(realised, iso(now), String(key), loop).run()
      : await db.prepare("UPDATE improvement_ledger SET rolled_back = 1, realised_json = ?, closed_at = ? WHERE id = (SELECT id FROM improvement_ledger WHERE loop = ? AND closed_at IS NULL ORDER BY applied_at DESC, id DESC LIMIT 1)").bind(realised, iso(now), loop).run();
    return { status: r?.meta?.changes ? "closed" : "no_open_row" };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/** Retention (AGENTS.md: a record-only table keeps a retention rule): closed rows are kept this many days. */
export const IMPROVEMENT_LEDGER_KEEP_DAYS = 400;
export const IMPROVEMENT_LEDGER_PRUNE_MAX = 500;
/**
 * Drops closed rows whose close is older than the retention (at most `max` a run); an open row is never dropped and no
 * row is ever rewritten. From the hourly retention line. Never throws.
 */
export async function pruneImprovementLedger(env, { now = Date.now(), days = IMPROVEMENT_LEDGER_KEEP_DAYS, max = IMPROVEMENT_LEDGER_PRUNE_MAX } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return { status: "disabled" };
  try {
    await ensureImprovementLedgerSchema(db);
    const r = await db.prepare("DELETE FROM improvement_ledger WHERE id IN (SELECT id FROM improvement_ledger WHERE closed_at IS NOT NULL AND closed_at < ? ORDER BY closed_at LIMIT ?)")
      .bind(iso(now - days * 86_400_000), max).run();
    return { status: "ok", pruned: Number(r?.meta?.changes ?? 0) };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}
