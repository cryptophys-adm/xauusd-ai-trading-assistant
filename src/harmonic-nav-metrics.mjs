// PR-H2: the harmonic navigator's live metrics (HARMONIC_NAV_MODE record or on), from stored data only: each decision's
// stamp (engine_decisions.decision_json `harmonic_nav`: the live mode, each side's with / against / mixed / none, the
// other arm) and the outcome the 5-minute ledger step wrote (`harmonic_nav_outcome`, src/harmonic-nav-step.mjs: both arms
// scored as the AMD counterfactuals are, net of the default realistic costs). One read-only SELECT, price-free (counts
// and R), never throws.
//
// Per arm ("on" = the navigator applied, "off" = not): trades, closed, R (sum of net R), mean R; and the same split by
// the navigator's label on the traded side (with / against / mixed / none). Which arm is live depends on each decision's
// mode: under "on" the live arm is "on" and the shadow "off"; under "record" the reverse. A shadow arm that did not
// differ shares the live arm's outcome. Caveat (shown with the numbers): the council's answer was formed on the live arm's
// evidence, so the shadow arm is a replay, not an independent decision.

import { HARMONIC_NAV_LABELS } from "./harmonic-nav.mjs";

export const HARMONIC_NAV_METRICS_DAYS = 30;
export const HARMONIC_NAV_METRICS_MAX_ROWS = 3000;
export const HARMONIC_NAV_METRICS_CAVEAT = "The council's answer was formed on the live arm's evidence: the shadow arm is a replay, not an independent decision.";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;
const parse = (t) => { if (t == null) return null; if (typeof t === "object") return t; try { return JSON.parse(t); } catch { return null; } };
const sideOf = (stance) => (stance === "BUY" ? "long" : stance === "SELL" ? "short" : null);

function emptyArm() {
  return { trades: 0, closed: 0, r: 0, mean_r: null, by_label: Object.fromEntries(HARMONIC_NAV_LABELS.map((l) => [l, { trades: 0, closed: 0, r: 0, mean_r: null }])) };
}
function add(cell, outcome) {
  cell.trades += 1;
  if (outcome?.status === "closed" && finite(outcome.net_r)) { cell.closed += 1; cell.r += outcome.net_r; }
}
function finish(cell) {
  cell.mean_r = cell.closed ? r2(cell.r / cell.closed) : null;
  cell.r = r2(cell.r);
  return cell;
}

/**
 * Pure: the metrics of rows { bar_close, stance, nav, outcome } (nav and outcome as stored). Each arm counts a decision
 * when that arm traded; its label is the navigator's reading of the side it traded.
 */
export function harmonicNavMetricsOf(rows = [], { days = HARMONIC_NAV_METRICS_DAYS } = {}) {
  const arms = { on: emptyArm(), off: emptyArm() };
  let decisions = 0, differing = 0;
  const modes = { record: 0, on: 0 };
  for (const row of rows) {
    const nav = parse(row?.nav);
    if (!nav || (nav.mode !== "record" && nav.mode !== "on")) continue;
    decisions += 1;
    modes[nav.mode] += 1;
    const outcome = parse(row?.outcome) ?? {};
    const shadow = nav.shadow ?? null;
    if (shadow?.differs) differing += 1;
    const liveArm = nav.mode === "on" ? "on" : "off", shadowArm = liveArm === "on" ? "off" : "on";
    const liveStance = String(row?.stance ?? "").toUpperCase();
    const legs = [[liveArm, liveStance, outcome.live ?? null]];
    if (shadow) legs.push([shadowArm, shadow.differs ? shadow.stance : liveStance, shadow.differs ? (outcome.shadow ?? null) : (outcome.live ?? null)]);
    for (const [arm, stance, o] of legs) {
      const side = sideOf(stance);
      if (!side) continue;
      const label = HARMONIC_NAV_LABELS.includes(nav?.[side]?.label) ? nav[side].label : "none";
      add(arms[arm], o);
      add(arms[arm].by_label[label], o);
    }
  }
  for (const a of Object.values(arms)) { finish(a); for (const c of Object.values(a.by_label)) finish(c); }
  return { days, decisions, modes, differing, arms, caveat: HARMONIC_NAV_METRICS_CAVEAT };
}

/** The metrics over the last `days` (one read-only SELECT of engine_decisions), or null when the store cannot be read. */
export async function readHarmonicNavMetrics(env, { now = Date.now(), days = HARMONIC_NAV_METRICS_DAYS } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return null;
  const since = new Date(now - days * 86_400_000).toISOString();
  const sql = "SELECT bar_close, UPPER(stance) AS stance, json_extract(decision_json, '$.harmonic_nav') AS nav, json_extract(decision_json, '$.harmonic_nav_outcome') AS outcome FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.harmonic_nav') IS NOT NULL ORDER BY bar_close DESC LIMIT " + HARMONIC_NAV_METRICS_MAX_ROWS;
  try {
    const rows = (await db.prepare(sql).bind(since).all())?.results ?? [];
    return harmonicNavMetricsOf(rows, { days });
  } catch {
    return null;
  }
}
