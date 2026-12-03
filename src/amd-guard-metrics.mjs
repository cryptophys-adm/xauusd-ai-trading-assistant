// PR-RFC2a: the live metrics of AMD_MANIPULATION_GUARD_MODE and AMD_CORROBORATION_MODE (src/amd-guard.mjs), from stored
// data only: the decisions' own stamps (engine_decisions.decision_json `amd_guard`, `amd_corroboration`) and the outcome
// the 5-minute ledger step wrote on each counterfactual block (`amd_outcome`, src/amd-guard-step.mjs: the decision on
// its own, the Signal Ledger's simulation, net of the default realistic costs: RFC1 Cell C's own scoring, so the live
// numbers compare with the study's 87 closed blocked decisions at -0.26 R each). Strictly read only (one SELECT),
// price-free (counts and R only), never throws. Shown on the two FS1 rows (src/feature-switch-store.mjs `amd_metrics`),
// which Nexus Feature switches, the Decision audit and the Gating page read.
//
// saved_r / missed_r: of the decisions a rule would have blocked, the closed outcomes: a loss is R the rule would have
// saved (its size, added to saved_r), a win R it would have missed (added to missed_r); net_r = saved_r - missed_r, and
// per_trade_r the blocked decisions' own mean R (RFC1's "R each": negative means the block helps). A decision "on" held
// back is a WAIT with no trade: it counts in `applied`, never in the R. An undecided outcome counts as `unscored`.

//
// on_clean (2026-12-03, the "on" counterfactual; present only once a decision carries one): under "on", per rule version
// ("C" = scope all, "C+scope:trend"; never pooled), the otherwise-clean sides with their own outcome
// (decision.amd_outcome_sides, cellCOutcome as above). `blocked`: the sides the guard held back with every other check
// passing, saved / missed R as the record-period blocks. `exempt`: the sides the trend scope let through, their R (the
// trade itself when the decision took it). no_trade: the engine's own selection gave no trade on that side. Each group
// also splits by the counterfactual's basis (`by_basis`: "decision" the live decision's own trade, "council" the
// council's own answer, "engine_plan" the engine's plan at the confidence floor; only the bases present): under scope
// trend one side can be held while the council answered the other, so the R are never all "no council choice".

import { AMD_GUARD_VERSION, AMD_GUARD_OUTCOME, AMD_GUARD_RULE_VERSION_ALL } from "./amd-guard.mjs";

export const AMD_METRICS_DAYS = 30;
export const AMD_METRICS_MAX_ROWS = 3000;
/** The outcome the R come from (src/amd-guard-step.mjs AMD_OUTCOME_RULE.id). */
export const AMD_METRICS_OUTCOME = AMD_GUARD_OUTCOME;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;
const parse = (t) => { if (t == null) return null; if (typeof t === "object") return t; try { return JSON.parse(t); } catch { return null; } };

/** Pure: the closed outcome's net R of a row, or null (none yet, still open, cancelled or unreadable). */
const outcomeR = (x) => { const o = parse(x.outcome); return o && o.status === "closed" && finite(o.net_r) ? o.net_r : null; };

/** Pure: saved / missed R of a list of closed outcomes (R values; null for unscored). */
function scoreOf(outcomes) {
  const scored = outcomes.filter(finite);
  const saved = scored.filter((r) => r < 0).reduce((a, r) => a - r, 0);
  const missed = scored.filter((r) => r > 0).reduce((a, r) => a + r, 0);
  return {
    scored: scored.length, unscored: outcomes.length - scored.length,
    saved_r: r2(saved), missed_r: r2(missed), net_r: r2(saved - missed),
    per_trade_r: scored.length ? r2(scored.reduce((a, r) => a + r, 0) / scored.length) : null
  };
}

/** The words on_clean carries (the basis of each side's R is in by_basis). */
export const AMD_ON_CLEAN_LABEL = "on, otherwise clean (counterfactual)";
/** The bases a counterfactual side's trade can come from (src/decision-engine.mjs amdCounterfactuals). */
export const AMD_ON_CLEAN_BASES = ["decision", "council", "engine_plan"];
const sideR = (os, k) => { const o = os?.[k]; return o && o.status === "closed" && finite(o.net_r) ? o.net_r : null; };
/** Pure: guard.on_clean from the guard rows ({ x, g }), keyed by rule version, or null when no row carries one. */
function onCleanOf(guardRows) {
  const by = {};
  for (const { x, g } of guardRows) {
    if (g.mode !== "on" || !Array.isArray(g.counterfactual) || !g.counterfactual.length) continue;
    const v = typeof g.rule_version === "string" ? g.rule_version : AMD_GUARD_RULE_VERSION_ALL;
    const os = parse(x.outcome_sides) || {};
    const group = () => ({ sides: 0, no_trade: 0, r: [], basis: {} });
    const b = (by[v] ??= { blocked: group(), exempt: group() });
    for (const c of g.counterfactual) {
      const k = c?.side === "long" || c?.side === "short" ? c.side : null;
      if (!k) continue;
      const bucket = c.kind === "exempt" ? b.exempt : b.blocked;
      const basis = AMD_ON_CLEAN_BASES.includes(c.basis) ? c.basis : "engine_plan";
      const sub = (bucket.basis[basis] ??= { sides: 0, no_trade: 0, r: [] });
      bucket.sides++; sub.sides++;
      if (c.trade !== true) { bucket.no_trade++; sub.no_trade++; continue; }
      const r = sideR(os, k);
      bucket.r.push(r); sub.r.push(r);
    }
  }
  const versions = Object.keys(by);
  if (!versions.length) return null;
  const exemptOf = (e) => { const scored = e.r.filter(finite); return { sides: e.sides, no_trade: e.no_trade, scored: scored.length, unscored: e.r.length - scored.length, total_r: r2(scored.reduce((a, r) => a + r, 0)), per_trade_r: scored.length ? r2(scored.reduce((a, r) => a + r, 0) / scored.length) : null }; };
  const blockedOf = (e) => ({ sides: e.sides, no_trade: e.no_trade, ...scoreOf(e.r) });
  // Each group with its split by basis (in AMD_ON_CLEAN_BASES order, only the bases present).
  const withBases = (e, f) => ({ ...f(e), by_basis: Object.fromEntries(AMD_ON_CLEAN_BASES.filter((x) => e.basis[x]).map((x) => [x, f(e.basis[x])])) });
  return {
    label: AMD_ON_CLEAN_LABEL,
    versions: Object.fromEntries(versions.sort().map((v) => [v, { blocked: withBases(by[v].blocked, blockedOf), exempt: withBases(by[v].exempt, exemptOf) }]))
  };
}

/**
 * Pure: the metrics of both switches from rows { bar_close, guard, corroboration, outcome, outcome_sides? } (the stored stamps, as JSON
 * text or objects). Rows newest first.
 */
export function amdGuardMetricsOf(rows, { days = AMD_METRICS_DAYS } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const guardRows = list.map((x) => ({ x, g: parse(x.guard) })).filter((y) => y.g && typeof y.g === "object");
  const blocked = guardRows.filter((y) => y.g.would_block === true);
  const counterfactual = blocked.filter((y) => y.g.applied !== true);
  const guard = {
    decisions: guardRows.length,
    active: guardRows.filter((y) => y.g.active === true).length,
    would_block: counterfactual.length,
    applied: blocked.filter((y) => y.g.applied === true).length,
    ...scoreOf(counterfactual.map((y) => outcomeR(y.x))),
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
    ...scoreOf(counter.map((y) => outcomeR(y.x))),
    distribution_15r: { corroborated: dist("corroborated"), uncorroborated: dist("uncorroborated") },
    last_at: corrRows[0]?.x?.bar_close ?? null
  };
  const onClean = onCleanOf(guardRows);
  if (onClean) guard.on_clean = onClean;
  return { version: AMD_GUARD_VERSION, days, outcome: AMD_METRICS_OUTCOME, guard, corroboration };
}

/**
 * The metrics over the last `days` (one read-only SELECT of engine_decisions), or null when the store cannot be read.
 * Never throws, never writes (no schema check: a missing table reads null).
 */
export async function readAmdGuardMetrics(env, { now = Date.now(), days = AMD_METRICS_DAYS } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return null;
  const since = new Date(now - days * 86_400_000).toISOString();
  const sql = "SELECT bar_close, json_extract(decision_json, '$.amd_guard') AS guard, json_extract(decision_json, '$.amd_corroboration') AS corroboration, json_extract(decision_json, '$.amd_outcome') AS outcome, json_extract(decision_json, '$.amd_outcome_sides') AS outcome_sides FROM engine_decisions WHERE bar_close >= ? AND (json_extract(decision_json, '$.amd_guard') IS NOT NULL OR json_extract(decision_json, '$.amd_corroboration') IS NOT NULL) ORDER BY bar_close DESC LIMIT " + AMD_METRICS_MAX_ROWS;
  try {
    const rows = (await db.prepare(sql).bind(since).all())?.results ?? [];
    return amdGuardMetricsOf(rows, { days });
  } catch {
    return null;
  }
}
