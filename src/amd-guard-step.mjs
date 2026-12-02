// PR-RFC2a: the outcome of each counterfactual block (decision.amd_guard.would_block or
// decision.amd_corroboration.would_block, "record"), scored exactly as RFC1 scored Cell C's blocked decisions
// (scripts/studies/rfc1/rfc1-replay.mjs signalOf / evaluateSignals with dedupe off / applyExecutionCosts), so the live
// saved R / missed R are comparable with the study's (C: 87 closed blocked decisions at -0.26 R each, -22.2 R):
//   - the signal: the decision's own trade (side, entry, stop, TP = trade.tp), opened at its 15m close, the Signal
//     Ledger's fill window (FILL_WINDOW_MS);
//   - simulated on its own (no one-open-per-side rule) by the Signal Ledger's simulateSignal over the closed 15m bars;
//   - scored net of DEFAULT_REALISTIC_COST_MODEL (SL-D3: spread + commission + 2 x slippage, swap) at AMD_OUTCOME_RULE.lots.
// The 5-minute ledger step (src/index.ts) writes decision.amd_outcome { rule, status, net_r, gross_r } back to
// engine_decisions.decision_json while the trade is undecided, and once it is final (closed or cancelled) never again.
// Price-free: status and R only. Both switches "off": nothing is read or written. A decision "on" held back is a WAIT
// with no trade, so it has nothing to score (src/amd-guard-metrics.mjs counts it as applied).

import { simulateSignal, ledgerSeries, FILL_WINDOW_MS, HOLD_MAX_MS } from "./signal-ledger.mjs";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts } from "./quant-cost-model.mjs";
import { amdManipulationGuardMode, amdCorroborationMode } from "./amd-guard.mjs";

/** RFC1's scoring of a blocked decision (RFC1_RULES.lots, the default realistic cost model, the ledger's fill window). */
export const AMD_OUTCOME_RULE = Object.freeze({ id: "rfc1_cell_c_own_net", lots: 0.1, cost_model: DEFAULT_REALISTIC_COST_MODEL.id, fill_window_ms: FILL_WINDOW_MS, bars: "15m" });
/** The statuses that never change again. */
export const AMD_OUTCOME_FINAL = Object.freeze(["closed", "cancelled"]);
/** How far back the step looks: the fill window plus the ledger's longest hold, and a day's margin. */
export const AMD_OUTCOME_LOOKBACK_MS = FILL_WINDOW_MS + HOLD_MAX_MS + 86_400_000;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * Pure: a decision's counterfactual outcome on its own, RFC1's way. `decision`: { stance, trade: { side, entry, stop,
 * tp }, bar_close }. Returns { rule, status, net_r, gross_r } (R null until closed) or null when the trade is not a
 * valid signal (RFC1's signalOf drops those too).
 */
export function cellCOutcome(decision, bars, { now = Date.now() } = {}) {
  const t = decision?.trade, side = decision?.stance;
  const dir = side === "BUY" ? 1 : side === "SELL" ? -1 : 0;
  const tp = finite(t?.tp) ? t.tp : t?.tp1;
  const opened = Date.parse(decision?.bar_close ?? "");
  if (!dir || !t || t.side !== side || ![t.entry, t.stop, tp, opened].every(finite)) return null;
  if (dir * (t.entry - t.stop) <= 0 || dir * (tp - t.entry) <= 0) return null;
  const res = simulateSignal({ side, entry: t.entry, stop: t.stop, tp1: tp, opened_at: new Date(opened).toISOString() }, bars, { now, fillWindowMs: FILL_WINDOW_MS });
  const status = ["pending", "open", "closed", "cancelled"].includes(res?.status) ? res.status : "pending";
  if (status !== "closed" || !finite(res.exit_price)) return { rule: AMD_OUTCOME_RULE.id, status, net_r: null, gross_r: null };
  const c = applyExecutionCosts({ side, entry: t.entry, exit: res.exit_price, stop: t.stop, lots: AMD_OUTCOME_RULE.lots, open_ms: Date.parse(res.filled_at), close_ms: Date.parse(res.closed_at) }, DEFAULT_REALISTIC_COST_MODEL);
  return { rule: AMD_OUTCOME_RULE.id, status, net_r: r2(c.net_r), gross_r: r2(dir * (res.exit_price - t.entry) / Math.abs(t.entry - t.stop)) };
}

const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

/**
 * The 5-minute step: each counterfactual block of the last AMD_OUTCOME_LOOKBACK_MS without a final outcome gets
 * cellCOutcome over the ledger's closed 15m series, written back only when its status moved. Returns { status,
 * decisions }. Never throws. `bars` (the 15m series) may be passed in; otherwise read once, only when a row needs it.
 */
export async function amdOutcomeStep(env, { now = Date.now(), bars = null } = {}) {
  if (amdManipulationGuardMode(env) === "off" && amdCorroborationMode(env) === "off") return { status: "off" };
  if (!env?.DB?.prepare) return { status: "failed", error: "no_db" };
  try {
    const since = new Date(now - AMD_OUTCOME_LOOKBACK_MS).toISOString();
    const rows = (await env.DB.prepare("SELECT decision_key, bar_close, UPPER(stance) AS stance, json_extract(decision_json, '$.trade') AS trade, json_extract(decision_json, '$.amd_outcome.status') AS st FROM engine_decisions WHERE bar_close >= ? AND UPPER(stance) IN ('BUY', 'SELL') AND (json_extract(decision_json, '$.amd_guard.would_block') = 1 OR json_extract(decision_json, '$.amd_corroboration.would_block') = 1) ORDER BY bar_close LIMIT 200").bind(since).all()).results || [];
    const open = rows.filter((r) => !AMD_OUTCOME_FINAL.includes(r.st));
    if (!open.length) return { status: "idle", decisions: [] };
    const m15 = bars ?? (await ledgerSeries(env)).m15;
    const decisions = [];
    for (const r of open) {
      const o = cellCOutcome({ stance: r.stance, bar_close: r.bar_close, trade: parse(r.trade) }, m15, { now });
      if (!o || o.status === r.st) continue;
      await env.DB.prepare("UPDATE engine_decisions SET decision_json = json_set(decision_json, '$.amd_outcome', json(?)) WHERE decision_key = ?").bind(JSON.stringify(o), r.decision_key).run();
      decisions.push({ decision_key: r.decision_key, status: o.status });
    }
    return { status: decisions.length ? "written" : "unchanged", decisions };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
