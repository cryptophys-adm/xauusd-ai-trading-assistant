// PR-H5 (HARMONIC_1M_PRZ_MODE record or on): the 5-minute ledger step that scores the 1m harmonic PRZ's two arms, exactly
// as src/harmonic-nav-step.mjs scores the navigator's:
//   live    the decision's own trade (decision_json.trade), when it traded;
//   shadow  the other arm's trade (decision_json.harmonic_1m.shadow.trade), scored only when it differs from the live
//           arm's (otherwise the shadow arm's outcome is the live one).
// Each is scored as the AMD counterfactuals are (src/amd-guard-step.mjs cellCOutcome: the Signal Ledger's simulateSignal
// over the closed 15m bars from the decision's close, the ledger's fill window, TP = the trade's tp, net of the default
// realistic costs; R and status only). The step writes decision.harmonic_1m_outcome { rule, live, shadow } back to
// engine_decisions.decision_json while either arm is undecided, and once both are final never again. Price-free (status
// and R). "off": nothing is read or written.

import { ledgerSeries } from "./signal-ledger.mjs";
import { AMD_OUTCOME_LOOKBACK_MS } from "./amd-guard-step.mjs";
import { harmonicNavOutcome, harmonicNavOutcomeFinal, HARMONIC_NAV_OUTCOME_RULE, outcomeOpenSql } from "./harmonic-nav-step.mjs";
import { harmonic1mPrzMode } from "./harmonic-1m-prz.mjs";

/** The scoring rule (the AMD counterfactuals' own, as the navigator's, so the numbers compare). */
export const HARMONIC_1M_OUTCOME_RULE = HARMONIC_NAV_OUTCOME_RULE;
/** Pure: a decision's harmonic_1m_outcome (the navigator's scorer on the 1m stamp's shadow). */
export const harmonic1mOutcome = harmonicNavOutcome;
/** Pure: whether a stored outcome needs no more scoring. */
export const harmonic1mOutcomeFinal = harmonicNavOutcomeFinal;

const parse = (raw) => { if (raw == null) return null; if (typeof raw === "object") return raw; try { return JSON.parse(raw); } catch { return null; } };

/**
 * The 5-minute step: each decision of the last AMD_OUTCOME_LOOKBACK_MS with a 1m stamp and a trade on either arm, without a
 * final outcome, gets harmonic1mOutcome over the ledger's closed 15m series, written back only when it moved. Returns
 * { status, decisions }. Never throws.
 */
export async function harmonic1mOutcomeStep(env, { now = Date.now(), bars = null } = {}) {
  if (harmonic1mPrzMode(env) === "off") return { status: "off" };
  if (!env?.DB?.prepare) return { status: "failed", error: "no_db" };
  try {
    const since = new Date(now - AMD_OUTCOME_LOOKBACK_MS).toISOString();
    const rows = (await env.DB.prepare("SELECT decision_key, bar_close, UPPER(stance) AS stance, json_extract(decision_json, '$.trade') AS trade, json_extract(decision_json, '$.harmonic_1m.shadow') AS shadow, json_extract(decision_json, '$.harmonic_1m_outcome') AS outcome FROM engine_decisions WHERE bar_close >= ? AND json_extract(decision_json, '$.harmonic_1m') IS NOT NULL AND (UPPER(stance) IN ('BUY', 'SELL') OR json_extract(decision_json, '$.harmonic_1m.shadow.trade') IS NOT NULL) AND " + outcomeOpenSql("$.harmonic_1m_outcome") + " ORDER BY bar_close LIMIT 200").bind(since).all()).results || [];
    const open = rows.filter((r) => !harmonic1mOutcomeFinal(parse(r.outcome)));
    if (!open.length) return { status: "idle", decisions: [] };
    const m15 = bars ?? (await ledgerSeries(env)).m15;
    const decisions = [];
    for (const r of open) {
      const o = harmonic1mOutcome(r, m15, { now });
      if (JSON.stringify(o) === JSON.stringify(parse(r.outcome))) continue;
      await env.DB.prepare("UPDATE engine_decisions SET decision_json = json_set(decision_json, '$.harmonic_1m_outcome', json(?)) WHERE decision_key = ?").bind(JSON.stringify(o), r.decision_key).run();
      decisions.push({ decision_key: r.decision_key, live: o.live?.status ?? null, shadow: o.shadow?.same_as_live ? "same" : o.shadow?.status ?? null });
    }
    return { status: decisions.length ? "written" : "unchanged", decisions };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
