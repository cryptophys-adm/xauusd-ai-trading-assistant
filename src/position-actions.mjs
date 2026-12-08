// The Position Manager's stored actions (src/position-manager.mjs): the table, and what the Omega sync reads and marks.
// Kept apart so the Omega Worker reads them without the model call. Owner 2026-11-17.

/** An action older than this is not applied by Omega (the price moved on). */
export const ACTION_TTL_MS = 6 * 60_000;

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS position_actions (id TEXT PRIMARY KEY, ticket INTEGER NOT NULL, bar INTEGER NOT NULL, at_ms INTEGER NOT NULL,
    side TEXT NOT NULL, pips REAL, price REAL, action TEXT NOT NULL, rule TEXT NOT NULL, sl REAL, tp REAL, why TEXT, council TEXT,
    orig_sl REAL, orig_tp REAL, basis REAL, status TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS position_actions_status ON position_actions (status, at_ms)"
];
let ready = null;
/** Creates the table once per isolate (the Omega sync reads every few seconds). */
export async function ensurePositionSchema(db) {
  if (ready === db) return;
  for (const q of SCHEMA_SQL) await db.prepare(q).run();
  // B5 (src/pm-line-breaker.mjs): the lines present and the line that caused the action ({ present, cause }, JSON).
  // Rows stored before the column have none (never counted by the breaker).
  try { await db.prepare("ALTER TABLE position_actions ADD COLUMN lines_json TEXT").run(); } catch { /* already there */ }
  ready = db;
}
export function resetPositionSchemaCacheForTests() { ready = null; }

/**
 * The pending actions Omega applies (fresh, one per ticket), read by the Omega sync.
 * #734 P1: when co-pending rows exist for one ticket (e.g., pm: and pm1:), prefer `close` first,
 * then among `sl` actions pick the tightest valid SL (highest for BUY, lowest positive for SELL),
 * breaking ties by newest `at_ms`.
 */
export async function pendingPositionActions(db, { now = Date.now() } = {}) {
  try {
    await ensurePositionSchema(db);
    const rows = (await db.prepare("SELECT id, ticket, side, action, rule, sl, tp, at_ms FROM position_actions WHERE status = 'pending' AND at_ms > ? ORDER BY at_ms DESC").bind(now - ACTION_TTL_MS).all()).results ?? [];
    const byTicket = new Map();
    for (const r of rows) {
      let list = byTicket.get(r.ticket);
      if (!list) { list = []; byTicket.set(r.ticket, list); }
      list.push(r);
    }
    const out = [];
    for (const list of byTicket.values()) {
      if (list.length === 1) { out.push(list[0]); continue; }
      const closeRow = list.find((r) => r.action === "close");
      if (closeRow) { out.push(closeRow); continue; }
      const slRows = list.filter((r) => r.action === "sl" && Number.isFinite(Number(r.sl)) && Number(r.sl) > 0);
      if (slRows.length >= 2) {
        const side = String(slRows[0].side ?? "").toUpperCase();
        if (side === "BUY" || side === "SELL") {
          let best = slRows[0];
          for (let i = 1; i < slRows.length; i++) {
            const cur = slRows[i];
            const tighter = side === "BUY" ? Number(cur.sl) > Number(best.sl) : Number(cur.sl) < Number(best.sl);
            if (tighter) best = cur;
          }
          out.push(best);
          continue;
        }
      }
      out.push(list[0]);
    }
    return out;
  } catch { return []; }
}
export async function markPositionActions(db, ids, status) {
  for (const id of ids) await db.prepare("UPDATE position_actions SET status = ? WHERE id = ?").bind(status, id).run();
}


/** Pure: the stored action id ("pm:<ticket>:<bar>") of a Position Manager intent id ("pm:<ticket>:<c|s|t>:<bar>", with
 * an attempt suffix ":<n>" or the delegated prefix "d:"), or null for any other intent. A PM-1M fast intent
 * ("pm1:<ticket>:<bar minute>", src/pm-fast.mjs) carries its stored action's id itself. */
export function actionIdOfIntent(intentId) {
  const parts = String(intentId ?? "").replace(/^d:/, "").split(":");
  if (parts[0] === "pm1") return (parts.length === 3 || parts.length === 4) && parts.slice(1).every((x) => /^\d+$/.test(x)) ? `pm1:${parts[1]}:${parts[2]}` : null;
  if (parts[0] !== "pm" || parts.length < 4 || !/^\d+$/.test(parts[1]) || !["c", "s", "t"].includes(parts[2]) || !/^\d+$/.test(parts[3])) return null;
  return `pm:${parts[1]}:${parts[3]}`;
}

/** The stored actions of these ids (for their Telegram line), {} when none can be read. */
export async function positionActionRows(db, ids) {
  const list = [...new Set(ids.filter((x) => typeof x === "string"))].slice(0, 50);
  if (!list.length) return {};
  try {
    await ensurePositionSchema(db);
    const rows = (await db.prepare(`SELECT id, ticket, side, pips, action, rule, sl, tp, why, council, status FROM position_actions WHERE id IN (${list.map(() => "?").join(", ")})`).bind(...list).all()).results ?? [];
    return Object.fromEntries(rows.map((r) => [r.id, r]));
  } catch { return {}; }
}

/** The pending actions older than ACTION_TTL_MS, marked "expired" and returned (each once): never applied. */
export async function expireStalePositionActions(db, { now = Date.now() } = {}) {
  try {
    await ensurePositionSchema(db);
    const rows = (await db.prepare("SELECT id, ticket, side, pips, action, rule, sl, tp, why, council, status FROM position_actions WHERE status = 'pending' AND at_ms <= ? LIMIT 20").bind(now - ACTION_TTL_MS).all()).results ?? [];
    const out = [];
    for (const r of rows) {
      const res = await db.prepare("UPDATE position_actions SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(r.id).run();
      if (Number(res?.meta?.changes ?? 1) > 0) out.push(r);
    }
    return out;
  } catch { return []; }
}

/**
 * Pure: the Telegram line of one action, as it reached the broker or not (owner 2026-11-19: the line says what the
 * broker did). `outcome` is { applied: true } or { applied: false, reason }. Plain text: the sender escapes it.
 */
export function actionMessage(row, outcome = { applied: true }) {
  // ADR-0020 Amendment 8: the council's loosening and target moves have their own heads ("Stop loosened", "TP moved").
  const rule = String(row.rule ?? "");
  const a8 = rule.startsWith("loosen_") ? `Stop loosened to ${row.sl}` : /^tp_(nearer|further)_/.test(rule) ? `TP moved ${rule.startsWith("tp_nearer_") ? "nearer" : "further"} to ${row.tp}` : null;
  // PM-1M (src/pm-fast.mjs): the 1m layer's own heads.
  const fast = rule === "pm_fast_tp" || rule === "pm_fast_cut"
    ? { close: "1m early close", sl: rule === "pm_fast_tp" ? `1m lock: stop to ${row.sl}` : `1m stop tightened to ${row.sl}`, tp: `1m TP nearer to ${row.tp}` }[row.action] ?? null : null;
  const what = a8 ?? fast ?? { close: "close", sl: `stop to ${row.sl}`, tp: row.sl != null ? `target to ${row.tp} and stop to ${row.sl}` : `target to ${row.tp}` }[row.action] ?? row.action;
  const pips = row.pips == null ? "" : ` · ${row.pips >= 0 ? "+" : ""}${row.pips} pips`;
  const head = outcome?.applied === true ? `${what} · applied at the broker` : `${what} · NOT applied: ${outcome?.reason || "unknown"}`;
  return `XAUUSD POSITION MANAGER · #${row.ticket} ${row.side}${pips} · ${head}\n${row.why}${row.council ? `\nCouncil: ${row.council}` : ""}`;
}
