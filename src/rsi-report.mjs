// RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §4 step 7 and §7): closing improvement-ledger rows with their
// realised effect, and the weekly RSI report (Monday) with its viewer-safe reader GET /api/rsi/report.
//
// Realised effect (P1, observational): once a row's attribution window has ended, it is closed with the closed trades of
// the Signal Ledger inside the window (count and mean R at TP1) against the same span just before the change. This is a
// before/after reading, not the counterfactual §5 asks for: the replayed "no change" comparison and the holdout score
// come with the L2 meta-evaluator in P2. Nothing here changes a loop, a decision or its timing; everything is gated by
// RSI_MODE "record" and price-free and actor-free (R multiples, counts, loop names, timestamps).
import { RSI_LEDGER_VERSION, ensureImprovementLedgerSchema, rsiMode } from "./improvement-ledger.mjs";
import { readRsiMeta, rsiMetaMode } from "./rsi-meta.mjs";
import { readRsiBreaker, rsiBreakerMode } from "./rsi-breaker.mjs";

export const RSI_REPORT_VERSION = "cryptophys.rsi-report.v1";
/** The KV key (SIGNAL_CACHE) the Monday step writes and GET /api/rsi/report reads. */
export const RSI_REPORT_KEY = "rsi:report:v1";
export const RSI_REPORT_TTL_S = 35 * 86_400;
/** At most this many rows are closed per run (one SELECT, then one UPDATE per row). */
export const RSI_CLOSE_BATCH = 20;
const DAY = 86_400_000;

const iso = (t) => new Date(t).toISOString();
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 10_000) / 10_000 : null);
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** Pure: Monday 00:00 UTC of the week holding `now` (ms). */
export function weekStartMs(now) {
  const d = new Date(now);
  const day = (d.getUTCDay() + 6) % 7; // Monday 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * DAY;
}

/** Closed Signal Ledger trades with an R at TP1 in [from, to): { n, mean_r }. */
async function tradesIn(db, fromIso, toIso) {
  const row = await db.prepare("SELECT COUNT(*) AS n, AVG(r_tp1) AS mean_r FROM signal_ledger WHERE status = 'closed' AND r_tp1 IS NOT NULL AND closed_at >= ? AND closed_at < ?")
    .bind(fromIso, toIso).first();
  const n = Number(row?.n ?? 0);
  // AVG over no rows is NULL (and Number(null) is 0): no trade, no mean
  return { n, mean_r: n > 0 && row?.mean_r !== null && row?.mean_r !== undefined ? r4(Number(row.mean_r)) : null };
}

/**
 * Closes the open rows whose attribution window has ended (RSI_MODE "record" only; at most RSI_CLOSE_BATCH a run) with
 * their observational realised effect. Only an open row is touched (closed_at IS NULL). Never throws.
 */
export async function closeDueImprovements(env, { now = Date.now() } = {}) {
  if (rsiMode(env) !== "record") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "disabled" };
  try {
    await ensureImprovementLedgerSchema(db);
    const due = (await db.prepare("SELECT id, applied_at, window_end FROM improvement_ledger WHERE closed_at IS NULL AND window_end IS NOT NULL AND window_end <= ? ORDER BY window_end LIMIT ?")
      .bind(iso(now), RSI_CLOSE_BATCH).all())?.results ?? [];
    let closed = 0;
    for (const r of due) {
      const applied = Date.parse(r.applied_at), end = Date.parse(r.window_end);
      if (!Number.isFinite(applied) || !Number.isFinite(end) || end <= applied) continue;
      const [after, before] = await Promise.all([tradesIn(db, r.applied_at, r.window_end), tradesIn(db, iso(applied - (end - applied)), r.applied_at)]);
      const realised = {
        kind: "observational", metric: "mean_r_tp1", window: after, before,
        delta: after.mean_r !== null && before.mean_r !== null ? r4(after.mean_r - before.mean_r) : null,
        note: "before/after only; the replayed counterfactual comes with the P2 meta-evaluator"
      };
      const u = await db.prepare("UPDATE improvement_ledger SET realised_json = ?, closed_at = ? WHERE id = ? AND closed_at IS NULL").bind(JSON.stringify(realised), iso(now), r.id).run();
      closed += u?.meta?.changes ? 1 : 0;
    }
    return { status: "ok", due: due.length, closed };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/**
 * Pure: the weekly report from the ledger rows of the week (applied in it) and the rows closed in it. Per loop: changes
 * applied, rolled back, still open, closed with a realised effect and their mean delta. §7's other parts: frozen loops
 * and the holdout score are P2 (empty / pending), breaker events are the rolled-back rows of breaker loops, L3 proposals
 * waiting are not tracked yet (null). Price-free and actor-free.
 */
export function rsiReportOf({ weekStart, weekEnd, applied = [], closed = [], generatedAt, meta = null, breaker = null }) {
  const loops = {};
  const L = (name) => (loops[name] ??= { level: null, subsystem: null, applied: 0, rolled_back: 0, open: 0, closed_with_effect: 0, mean_delta_r: null, _d: [] });
  for (const r of applied) {
    const l = L(r.loop);
    l.level = r.level; l.subsystem = r.subsystem;
    l.applied += 1;
    if (Number(r.rolled_back) === 1) l.rolled_back += 1;
    if (!r.closed_at) l.open += 1;
  }
  for (const r of closed) {
    const x = parse(r.realised_json);
    if (!x || Number(r.rolled_back) === 1) continue;
    const l = L(r.loop);
    l.level ??= r.level; l.subsystem ??= r.subsystem;
    l.closed_with_effect += 1;
    if (Number.isFinite(x.delta)) l._d.push(x.delta);
  }
  for (const l of Object.values(loops)) {
    l.mean_delta_r = l._d.length ? r4(l._d.reduce((a, b) => a + b, 0) / l._d.length) : null;
    delete l._d;
  }
  const breakerEvents = applied.filter((r) => /breaker/.test(String(r.loop)) && Number(r.rolled_back) !== 1).length;
  // P2: the drawdown breaker's events of the week (record), the meta-evaluator's holdout score and frozen loops.
  const inWeek = (at) => { const x = Date.parse(at); return Number.isFinite(x) && x >= Date.parse(weekStart) && x < Date.parse(weekEnd); };
  const ddEvents = Array.isArray(breaker?.events) ? breaker.events.filter((e) => inWeek(e.at)) : [];
  return {
    version: RSI_REPORT_VERSION, ledger_version: RSI_LEDGER_VERSION, generated_at: generatedAt,
    week: { start: weekStart, end: weekEnd },
    totals: {
      applied: applied.length,
      rolled_back: applied.filter((r) => Number(r.rolled_back) === 1).length,
      closed_with_effect: Object.values(loops).reduce((a, l) => a + l.closed_with_effect, 0)
    },
    loops: Object.fromEntries(Object.entries(loops).sort(([a], [b]) => a.localeCompare(b))),
    holdout: meta?.holdout ? { status: "record", computed_at: meta.computed_at, score: meta.holdout } : { status: "pending_p2", score: null },
    frozen_loops: Array.isArray(meta?.frozen_loops) ? meta.frozen_loops : [],
    meta_actions: meta?.loops ? Object.fromEntries(Object.entries(meta.loops).filter(([, l]) => l.actions?.length).map(([n, l]) => [n, l.actions])) : {},
    breaker_events: breakerEvents,
    drawdown_breaker: breaker ? { mode: breaker.mode, state: breaker.state, since: breaker.since, events: ddEvents } : null,
    l3_proposals_waiting: null,
    notes: ["Realised effect is a before/after reading of closed trades (mean R at TP1), not a counterfactual.", "The meta-evaluator's actions, frozen loops and the drawdown breaker are in record: computed, never applied."]
  };
}

/**
 * The Monday step (from the hourly cron): on a Monday (UTC), once per week, builds the report of the week just ended and
 * stores it in KV. RSI_MODE "record" only. Two D1 reads, one KV read and one KV write a week. Never throws.
 */
export async function runRsiReportStep(env, { now = Date.now() } = {}) {
  if (rsiMode(env) !== "record") return { status: "off" };
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db?.prepare || !kv?.get || !kv?.put) return { status: "disabled" };
  if (new Date(now).getUTCDay() !== 1) return { status: "not_monday" };
  try {
    const end = weekStartMs(now), start = end - 7 * DAY;
    const prev = parse(await kv.get(RSI_REPORT_KEY));
    if (prev?.week?.end === iso(end)) return { status: "done", week: prev.week };
    await ensureImprovementLedgerSchema(db);
    const cols = "loop, level, subsystem, rolled_back, realised_json, closed_at";
    const [applied, closed] = await Promise.all([
      db.prepare(`SELECT ${cols} FROM improvement_ledger WHERE applied_at >= ? AND applied_at < ? ORDER BY applied_at LIMIT 5000`).bind(iso(start), iso(end)).all(),
      db.prepare(`SELECT ${cols} FROM improvement_ledger WHERE closed_at >= ? AND closed_at < ? ORDER BY closed_at LIMIT 5000`).bind(iso(start), iso(end)).all()
    ]);
    const [meta, breaker] = await Promise.all([readRsiMeta(env), readRsiBreaker(env)]);
    const report = rsiReportOf({ weekStart: iso(start), weekEnd: iso(end), applied: applied?.results ?? [], closed: closed?.results ?? [], generatedAt: iso(now), meta, breaker });
    await kv.put(RSI_REPORT_KEY, JSON.stringify(report), { expirationTtl: RSI_REPORT_TTL_S });
    return { status: "written", week: report.week, applied: report.totals.applied };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/** GET /api/rsi/report: the stored report (or null), the latest meta record and breaker state. Three KV reads. */
export async function readRsiReport(env) {
  let raw = null;
  try { raw = await env?.SIGNAL_CACHE?.get?.(RSI_REPORT_KEY); } catch { raw = null; }
  const v = parse(raw);
  // P2: the latest meta record and breaker state beside the weekly report (two more KV reads; price- and actor-free).
  const [meta, breaker] = await Promise.all([readRsiMeta(env), readRsiBreaker(env)]);
  const modes = { mode: rsiMode(env), meta_mode: rsiMetaMode(env), breaker_mode: rsiBreakerMode(env) };
  return { version: RSI_REPORT_VERSION, ...modes, report: !v || v.version !== RSI_REPORT_VERSION ? null : v, meta, breaker };
}
