// PR-H2 (HARMONIC_NAV_MODE record or on): the 5-minute ledger step that scores the harmonic navigator's two arms.
//   live    the decision's own trade (decision_json.trade), when it traded;
//   shadow  the other arm's trade (decision_json.harmonic_nav.shadow.trade), scored only when it differs from the live
//           arm's (otherwise the shadow arm's outcome is the live one).
// Each is scored exactly as the AMD counterfactuals are (src/amd-guard-step.mjs cellCOutcome: the Signal Ledger's
// simulateSignal over the closed 15m bars from the decision's close, the ledger's fill window, TP = the trade's tp, net of
// the default realistic costs; R and status only). The step writes decision.harmonic_nav_outcome { rule, live, shadow }
// back to engine_decisions.decision_json while either arm is undecided, and once both are final never again. Price-free
// (status and R). "off": nothing is read or written.

import { ledgerSeries } from "./signal-ledger.mjs";
import { cellCOutcome, AMD_OUTCOME_FINAL, AMD_OUTCOME_LOOKBACK_MS, AMD_OUTCOME_RULE } from "./amd-guard-step.mjs";
import { harmonicNavMode } from "./harmonic-nav.mjs";

/** The scoring rule (the AMD counterfactuals' own, so the numbers compare). */
export const HARMONIC_NAV_OUTCOME_RULE = AMD_OUTCOME_RULE.id;

const parse = (raw) => { if (raw == null) return null; if (typeof raw === "object") return raw; try { return JSON.parse(raw); } catch { return null; } };
const stanceOfSide = (side) => (side === "BUY" || side === "SELL" ? side : null);

/** Pure: an arm's outcome, or null when the arm did not trade (or its trade is not a valid signal). */
function armOutcome(stance, trade, barClose, bars, now) {
  if (!trade || !stanceOfSide(stance)) return null;
  return cellCOutcome({ stance, bar_close: barClose, trade: { ...trade, side: trade.side ?? stance } }, bars, { now });
}
const final = (o) => o == null || AMD_OUTCOME_FINAL.includes(o.status);

/**
 * Pure: a decision's harmonic_nav_outcome. `row`: { stance, bar_close, trade, shadow }. The shadow arm is scored only
 * when it differs from the live arm; otherwise `shadow` is { same_as_live: true }.
 */
export function harmonicNavOutcome(row, bars, { now = Date.now() } = {}) {
  const shadow = parse(row?.shadow);
  const live = armOutcome(row?.stance, parse(row?.trade), row?.bar_close, bars, now);
  const sh = !shadow ? null : shadow.differs ? armOutcome(shadow.stance, shadow.trade, row?.bar_close, bars, now) : { same_as_live: true };
  return { rule: HARMONIC_NAV_OUTCOME_RULE, live, shadow: sh };
}

/**
 * Pure: the SQL condition "this decision's stored outcome at `path` (e.g. '$.harmonic_nav_outcome') still needs scoring":
 * no outcome yet, or a live arm that is not final, or a shadow arm that is neither the live one nor final. The same rule as
 * harmonicNavOutcomeFinal, applied in the query so that finished rows never fill the step's LIMIT (Codex, #858).
 */
export function outcomeOpenSql(path) {
  if (!/^\$\.[a-z0-9_]+$/.test(path)) throw new Error("bad outcome path");
  const fin = AMD_OUTCOME_FINAL.map((s) => `'${s.replace(/'/g, "")}'`).join(", ");
  const x = (p) => `json_extract(decision_json, '${path}${p}')`;
  // COALESCE keeps every term TRUE or FALSE: a missing key is SQL NULL, and NULL would make the whole NOT (...) NULL (a
  // row with a pending shadow would then be dropped instead of read).
  return `NOT (${x("")} IS NOT NULL AND (${x(".live")} IS NULL OR COALESCE(${x(".live.status")}, '') IN (${fin})) AND (${x(".shadow")} IS NULL OR COALESCE(${x(".shadow.same_as_live")}, 0) = 1 OR COALESCE(${x(".shadow.status")}, '') IN (${fin})))`;
}

/** Pure: whether a stored outcome needs no more scoring (both arms final, or nothing to score). */
export const harmonicNavOutcomeFinal = (o) => Boolean(o) && final(o.live) && (o.shadow == null || o.shadow.same_as_live === true || final(o.shadow));

/**
 * The 5-minute step: each decision of the last AMD_OUTCOME_LOOKBACK_MS with a navigator stamp and a trade on either arm,
 * without a final outcome, gets harmonicNavOutcome over the ledger's closed 15m series, written back only when it moved.
 * Returns { status, decisions }. Never throws.
 */
export async function harmonicNavOutcomeStep(env, { now = Date.now(), bars = null } = {}) {
  if (harmonicNavMode(env) === "off") return { status: "off" };
  if (!env?.DB?.prepare) return { status: "failed", error: "no_db" };
  try {
    const since = new Date(now - AMD_OUTCOME_LOOKBACK_MS).toISOString();
    const rows = (await env.DB.prepare("SELECT decision_key, bar_close, UPPER(stance) AS stance, json_extract(decision_json, '$.trade') AS trade, json_extract(decision_json, '$.harmonic_nav.shadow') AS shadow, json_extract(decision_json, '$.harmonic_nav_outcome') AS outcome FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.harmonic_nav') IS NOT NULL AND (UPPER(stance) IN ('BUY', 'SELL') OR json_extract(decision_json, '$.harmonic_nav.shadow.trade') IS NOT NULL) AND " + outcomeOpenSql("$.harmonic_nav_outcome") + " ORDER BY bar_close LIMIT 200").bind(since).all()).results || [];
    const open = rows.filter((r) => !harmonicNavOutcomeFinal(parse(r.outcome)));
    if (!open.length) return { status: "idle", decisions: [] };
    const m15 = bars ?? (await ledgerSeries(env)).m15;
    const decisions = [];
    for (const r of open) {
      const o = harmonicNavOutcome(r, m15, { now });
      if (JSON.stringify(o) === JSON.stringify(parse(r.outcome))) continue;
      await env.DB.prepare("UPDATE engine_decisions SET decision_json = json_set(decision_json, '$.harmonic_nav_outcome', json(?)) WHERE decision_key = ?").bind(JSON.stringify(o), r.decision_key).run();
      decisions.push({ decision_key: r.decision_key, live: o.live?.status ?? null, shadow: o.shadow?.same_as_live ? "same" : o.shadow?.status ?? null });
    }
    return { status: decisions.length ? "written" : "unchanged", decisions };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
