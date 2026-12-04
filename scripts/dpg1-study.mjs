// DPG-1 (docs/studies/DPG-1.md): what a decision whose limit is already past price at decide time would have given under
// each arm, on the ledger's own simulation (src/signal-ledger.mjs simulateSignal). Pure: no I/O. The study's run feeds it
// D1 rows (engine_decisions with decide_price_check, ledger_bars_1m) and prints R, counts and seconds only.
//
// `sim` is simulateSignal (passed in, so the same function runs here and in the study's remote run).

export const DPG1_ARMS = Object.freeze(["A0", "A1", "B", "C0.1", "D", "E0.05", "E0.1"]);

const finite = (x) => typeof x === "number" && Number.isFinite(x);

/** Pure: a decision row (decision_json parsed) as the study's input, or null without a BUY/SELL trade and a check. */
export function studyInput(rec) {
  const t = rec?.trade, c = rec?.decide_price_check;
  if (!t || !(t.side === "BUY" || t.side === "SELL") || !finite(t.entry) || !finite(t.stop) || !finite(t.tp1) || !c) return null;
  return {
    key: rec.decision_key, side: t.side, action: t.action, entry: t.entry, stop: t.stop, tp1: t.tp1, tp2: finite(t.tp2) ? t.tp2 : null,
    progressive_stop: finite(t.progressive_stop) ? t.progressive_stop : null, decided_at: rec.decided_at,
    price: c.price, away_r: c.away_r, wrong_side: c.wrong_side === true, latency: rec.latency_seconds,
    agent: t.agent ?? t.strategy ?? "default"
  };
}

/** Pure: the outcome of one simulated signal as the study counts it: { r, state } (r null while unresolved). */
export function outcomeOf(o) {
  if (!o) return { r: 0, state: "wait" };
  if (o.status === "closed") return { r: finite(o.r_tp1) ? o.r_tp1 : 0, state: "trade" };
  if (o.status === "cancelled") return { r: 0, state: "cancelled" };
  return { r: null, state: o.status };
}

/** Pure: the signal an arm trades for a wrong-side decision `d` (null: WAIT), or the plan as issued for the others. */
export function armSignal(d, arm) {
  const base = { side: d.side, entry: d.entry, stop: d.stop, tp1: d.tp1, tp2: d.tp2, progressive_stop: d.progressive_stop, opened_at: d.decided_at, entry_action: d.action };
  if (!d.wrong_side || arm === "A0" || arm === "A1") return base;
  if (arm === "B") return null;
  const dir = d.side === "BUY" ? 1 : -1;
  const sl = (e) => (finite(d.progressive_stop) && Math.abs(d.progressive_stop - d.entry) < 1e-9 ? e : d.progressive_stop);
  if (arm === "C0.1" || arm === "D") {
    const x = arm === "D" ? 0.25 : 0.1;
    if (!finite(d.price) || !finite(d.away_r) || d.away_r < -x || dir * (d.price - d.stop) <= 0 || dir * (d.tp1 - d.price) <= 0) return null;
    return { ...base, entry: d.price, progressive_stop: sl(d.price), entry_action: "ENTER_MARKET" };
  }
  if (arm === "E0.05" || arm === "E0.1") {
    const k = arm === "E0.1" ? 0.1 : 0.05, risk = Math.abs(d.entry - d.stop);
    if (!finite(d.price)) return null;
    const e = Math.round((d.price - dir * k * risk) * 100) / 100;
    if (dir * (e - d.stop) <= 0 || dir * (d.tp1 - e) <= 0) return null;
    return { ...base, entry: e, progressive_stop: sl(e), entry_action: "ENTER_LIMIT" };
  }
  throw new Error(`unknown arm ${arm}`);
}

/** Pure: every arm's outcome for one decision on `bars` up to `now`. */
export function armOutcomes(d, bars, { now, sim }) {
  const out = {};
  for (const arm of DPG1_ARMS) {
    const s = armSignal(d, arm);
    out[arm] = s ? outcomeOf(sim(s, bars, { now, ...(arm === "A0" ? { limitSide: false } : {}) })) : outcomeOf(null);
  }
  return out;
}

/** Pure: the latency bucket of a decision. */
export const latencyBucket = (s) => (!finite(s) ? "unknown" : s < 150 ? "<150s" : s < 300 ? "150-300s" : ">=300s");

/** Pure: per arm, { decisions, trades, resolved, unresolved, wins, sum_r, mean_r_per_trade, sum_r_wo_best } over `rows` ({ arms }). */
export function summarize(rows) {
  const res = {};
  for (const arm of DPG1_ARMS) {
    const os = rows.map((x) => x.arms[arm]);
    const trades = os.filter((o) => o.state === "trade"), rs = trades.map((o) => o.r);
    const sum = rs.reduce((a, b) => a + b, 0), best = rs.length ? Math.max(...rs) : 0;
    res[arm] = {
      decisions: os.length, trades: trades.length, unresolved: os.filter((o) => o.r == null).length,
      wins: rs.filter((r) => r > 0).length, sum_r: Math.round(sum * 100) / 100,
      mean_r_per_trade: rs.length ? Math.round((sum / rs.length) * 100) / 100 : null,
      sum_r_wo_best: Math.round((sum - (rs.length ? best : 0)) * 100) / 100
    };
  }
  return res;
}

/**
 * Pure: the pre-registered verdict of an arm over B on the wrong-side rows: SUPPORTED only with >= 10 resolved trades,
 * sum R >= B's + 2, mean R per trade > 0, and still above B without its single best trade; else NOT_PROVEN.
 */
export function verdictOf(summary, arm) {
  const a = summary[arm], b = summary.B;
  const ok = a.trades >= 10 && a.sum_r >= b.sum_r + 2 && (a.mean_r_per_trade ?? 0) > 0 && a.sum_r_wo_best > b.sum_r;
  return ok ? "SUPPORTED" : "NOT_PROVEN";
}
