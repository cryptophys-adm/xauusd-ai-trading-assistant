// PR-RFC2a: the live metrics of AMD_MANIPULATION_GUARD_MODE and AMD_CORROBORATION_MODE (src/amd-guard.mjs), from stored
// data only: the decisions' own stamps (engine_decisions.decision_json `amd_guard`, `amd_corroboration`) and the signal
// ledger's outcome of the same decision (signal_ledger id `decision:<decision_key>`, closed, AMD_GUARD_OUTCOME `r_tp1`).
// Strictly read only (one SELECT), price-free (counts and R only), never throws. Shown on the two FS1 rows
// (src/feature-switch-store.mjs `amd_metrics`), which Nexus Feature switches and the Decision audit read.
//
// saved_r / missed_r: of the decisions a rule would have blocked (or blocked), the ledger's closed outcome: a loss is R
// the rule would have saved (its size, added to saved_r), a win R it would have missed (added to missed_r); net_r =
// saved_r - missed_r. A decision "on" held back is a WAIT with no ledger row: it counts in `applied`, not in the R
// (no outcome to read), and an open or held-back ledger row counts as `unscored` until it closes.

import { AMD_GUARD_OUTCOME, AMD_GUARD_VERSION } from "./amd-guard.mjs";

export const AMD_METRICS_DAYS = 30;
export const AMD_METRICS_MAX_ROWS = 3000;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;
const parse = (t) => { if (t == null) return null; if (typeof t === "object") return t; try { return JSON.parse(t); } catch { return null; } };

/** Pure: saved / missed R of a list of closed outcomes (R values; null for unscored). */
function scoreOf(outcomes) {
  const scored = outcomes.filter(finite);
  const saved = scored.filter((r) => r < 0).reduce((a, r) => a - r, 0);
  const missed = scored.filter((r) => r > 0).reduce((a, r) => a + r, 0);
  return { scored: scored.length, unscored: outcomes.length - scored.length, saved_r: r2(saved), missed_r: r2(missed), net_r: r2(saved - missed) };
}

/**
 * Pure: the metrics of both switches from rows { decision_key, stance, guard, corroboration, ledger_status, r } (guard
 * and corroboration the stored stamps, as JSON text or objects; r the ledger's closed outcome). Rows newest first.
 */
export function amdGuardMetricsOf(rows, { days = AMD_METRICS_DAYS } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const outcome = (x) => (x.ledger_status === "closed" && x.r != null && finite(Number(x.r)) ? Number(x.r) : null);
  const guardRows = list.map((x) => ({ x, g: parse(x.guard) })).filter((y) => y.g && typeof y.g === "object");
  const blocked = guardRows.filter((y) => y.g.would_block === true);
  const counterfactual = blocked.filter((y) => y.g.applied !== true);
  const guard = {
    decisions: guardRows.length,
    active: guardRows.filter((y) => y.g.active === true).length,
    would_block: counterfactual.length,
    applied: blocked.filter((y) => y.g.applied === true).length,
    ...scoreOf(counterfactual.map((y) => outcome(y.x))),
    last_at: guardRows[0]?.x?.bar_close ?? null
  };
  const corrRows = list.map((x) => ({ x, c: parse(x.corroboration) })).filter((y) => y.c && typeof y.c === "object");
  const traded = corrRows.filter((y) => y.c.side === "BUY" || y.c.side === "SELL");
  const counter = traded.filter((y) => y.c.would_block === true);
  const dist = (want) => corrRows.reduce((n, y) => n + ["long", "short"].filter((k) => y.c.distribution_15r?.[k] === want).length, 0);
  const corroboration = {
    decisions: corrRows.length,
    traded: traded.length,
    corroborated_count: traded.filter((y) => y.c.corroborated === true).length,
    uncorroborated_count: traded.filter((y) => y.c.corroborated === false).length,
    counter_absorption_caution: corrRows.filter((y) => Array.isArray(y.c.cautions) && y.c.cautions.length > 0).length,
    would_block: counter.length,
    ...scoreOf(counter.map((y) => outcome(y.x))),
    distribution_15r: { corroborated: dist("corroborated"), uncorroborated: dist("uncorroborated") },
    last_at: corrRows[0]?.x?.bar_close ?? null
  };
  return { version: AMD_GUARD_VERSION, days, outcome: AMD_GUARD_OUTCOME, guard, corroboration };
}

/**
 * The metrics over the last `days` (one read-only SELECT of engine_decisions joined with signal_ledger), or null when
 * the store cannot be read. Never throws, never writes (no schema check: a missing table reads null).
 */
export async function readAmdGuardMetrics(env, { now = Date.now(), days = AMD_METRICS_DAYS } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return null;
  const since = new Date(now - days * 86_400_000).toISOString();
  const sql = "SELECT d.decision_key AS decision_key, d.bar_close AS bar_close, d.stance AS stance, json_extract(d.decision_json, '$.amd_guard') AS guard, json_extract(d.decision_json, '$.amd_corroboration') AS corroboration, l.status AS ledger_status, l." + AMD_GUARD_OUTCOME + " AS r FROM engine_decisions d LEFT JOIN signal_ledger l ON l.id = 'decision:' || d.decision_key WHERE d.bar_close >= ? AND (json_extract(d.decision_json, '$.amd_guard') IS NOT NULL OR json_extract(d.decision_json, '$.amd_corroboration') IS NOT NULL) ORDER BY d.bar_close DESC LIMIT " + AMD_METRICS_MAX_ROWS;
  try {
    const rows = (await db.prepare(sql).bind(since).all())?.results ?? [];
    return amdGuardMetricsOf(rows, { days });
  } catch {
    return null;
  }
}
