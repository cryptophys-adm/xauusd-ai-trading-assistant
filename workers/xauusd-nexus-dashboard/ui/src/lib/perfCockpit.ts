// Analytics › Performance, the cockpit (owner 2026-12-12): the pure helpers of its equity trace and R particle
// histogram over the page's one GET /api/ledger?days=N. The trace is the policy's cumulative R by close time with its
// drawdown below; each closed trade is one particle stacked in its R column (the histogram the page already showed, as
// dots). No React, no request.

import type { Status } from "../components/Cockpit";
import { policyR } from "./sizedR";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export type TracePoint = { t: number; r: number; dd: number };

/** Cumulative R by close time (the ledger's equity points), with the drawdown from the running peak. */
export function traceOf(points: { t: string; r: number }[] | undefined): TracePoint[] {
  let peak = 0;
  return (points ?? []).map((p) => ({ t: Date.parse(p.t), r: num(p.r) ? p.r : 0 })).filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t)
    .map((p) => { peak = Math.max(peak, p.r); return { ...p, dd: p.r - peak }; });
}

/** The R columns, from the page's histogram buckets: losses left, wins right. */
export const COLUMNS = [
  { key: "lt-1", label: "<−1", min: -Infinity, max: -1 },
  { key: "-1", label: "−1", min: -1, max: -0.5 },
  { key: "-0.5", label: "−½", min: -0.5, max: 0 },
  { key: "be", label: "BE", min: 0, max: 0.2 },
  { key: "0.2", label: "+½", min: 0.2, max: 1 },
  { key: "1", label: "+1", min: 1, max: 2 },
  { key: "2", label: ">+2", min: 2, max: Infinity }
] as const;

export type Dot = { col: number; k: number; r: number; side: string; id: string };

/** One dot per closed trade under the policy, stacked in its R column in close order. */
export function dotsOf(items: any[], policy: string): { dots: Dot[]; counts: number[] } {
  const closed = (items ?? []).filter((x) => (policy === "omega" ? x.omega_status : policy === "omega4" ? x.omega4_status : x.status) === "closed");
  const counts = COLUMNS.map(() => 0);
  const dots: Dot[] = [];
  for (const x of closed) {
    const r = policyR(x, policy as any);
    if (r == null) continue;
    const col = COLUMNS.findIndex((c) => r >= c.min && r < c.max);
    if (col < 0) continue;
    dots.push({ col, k: counts[col]++, r, side: String(x.side ?? ""), id: String(x.id ?? dots.length) });
  }
  return { dots, counts };
}

export function perfStatusOf(perf: any): Status {
  if (!perf || !num(perf.trades) || !perf.trades) return { code: "NO TRADES", tone: "off", why: "No closed trade in the window under this policy." };
  const total = num(perf.total_r) ? perf.total_r : 0, dd = num(perf.max_drawdown_r) ? perf.max_drawdown_r : 0;
  if (total < 0) return { code: "UNDER", tone: "fault", why: `Net ${total.toFixed(2)}R over ${perf.trades} closed trades.` };
  if (dd > Math.max(3, total)) return { code: "DRAWDOWN", tone: "late", why: `Max drawdown ${dd}R is larger than the net result ${total.toFixed(2)}R.` };
  return { code: "POSITIVE", tone: "ok", why: `Net +${total.toFixed(2)}R over ${perf.trades} closed trades.` };
}
