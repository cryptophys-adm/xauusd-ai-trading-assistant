// WR2 (owner 2026-12-06, relayed: "Clean up juga di war room dan beautify nexus > war room"): the Decision Engine's
// witnesses as the War Room shows them, split into those that count toward the quorum and those that are context.
//
// What counts is the record's own word first: a witness card with `counts: false` (SW1: STRATEGY, which correlated 0.90
// with the timeframe rooms and never disagreed, is context only; lens B's LIQUIDITY card) never counts, whatever its
// weight. A card without the field (records before SW1) counts by the engine's older rule: fresh, available, with a lean.
// So the board is right before and after SW1 merges, with nothing hard-coded. Pure: no React, no request.

export type WitnessStatus = "counts" | "neutral" | "stale" | "context" | "no_data" | "not_counted";

/** The quorum's lean band: the decision's own `rules.quorum_lean_band` (since 2026-11-13), else the engine's 0.15. */
export const DEFAULT_LEAN_BAND = 0.15;

/** Pure: a witness's status. `not_counted` is the record's `counts: false`; the rest as before (owner 2026-11-12). */
export function witnessStatus(w: any, band = DEFAULT_LEAN_BAND): WitnessStatus {
  if (w?.counts === false && w?.key !== "SESSION" && w?.key !== "CALENDAR") return "not_counted";
  if (w?.stale) return "stale";
  // The session never leans; the calendar leans only inside a release's horizon (owner 2026-11-12).
  if (w?.key === "SESSION" || (w?.key === "CALENDAR" && !w?.available)) return "context";
  if (!w?.available || w?.lean == null) return "no_data";
  return Math.abs(w.lean) < band ? "neutral" : "counts";
}

/** Pure: whether a witness's weight is in the quorum (it counts, or leans neither way but counts). */
export const isCounting = (w: any, band = DEFAULT_LEAN_BAND) => { const s = witnessStatus(w, band); return (s === "counts" || s === "neutral") && Number(w?.weight) > 0; };

/** The words beside a witness that is not in the quorum, and the tooltip of each status. */
export const STATUS_WORD: Record<WitnessStatus, string | null> = {
  counts: null,
  neutral: "no direction",
  stale: "stale",
  context: "context",
  no_data: "no data",
  not_counted: "context, not counted"
};
export const STATUS_NOTE: Record<WitnessStatus, string | null> = {
  counts: null,
  neutral: "fresh, neither way (counts in the weighted vote)",
  stale: "stale data: left out of the weighted vote",
  context: "context only: no direction, no weight in the weighted vote (the calendar counts only inside a release's horizon)",
  no_data: "nothing to read: left out of the weighted vote",
  not_counted: "context for the council, not a vote: the decision record marks it counts: false (no weight in the weighted vote)"
};

/** The War Room's short names (the record's labels are long for a row). */
const SHORT: Record<string, string> = { STRATEGY: "Strategy", STRATEGY_AGENTS: "Agents", KEY_LEVELS: "Key levels", MACRO_DRIVERS: "Macro 24h", TREND_TF: "Trend" };
export const witnessName = (w: any): string => SHORT[w?.key] ?? w?.label ?? w?.name ?? String(w?.key ?? "");

export interface WitnessRow { key: string; name: string; role: string | null; weight: number | null; share: number | null; lean: number | null; status: WitnessStatus; note: string; decision: string | null }

/**
 * Pure: the board. `counting` is in the quorum, heaviest first, each with its share of the counting weight (the share
 * the quorum gives it); `context` is the rest (not counted by the record, context, stale, no data), in the record's order.
 */
export function witnessBoard(witnesses: unknown, band = DEFAULT_LEAN_BAND): { counting: WitnessRow[]; context: WitnessRow[]; total: number } {
  const list = (Array.isArray(witnesses) ? witnesses : []).filter((w) => w && typeof w === "object" && typeof (w as any).key === "string");
  const total = list.filter((w) => isCounting(w, band)).reduce((t, w: any) => t + Number(w.weight), 0);
  const row = (w: any): WitnessRow => {
    const status = witnessStatus(w, band);
    const weight = typeof w.weight === "number" && Number.isFinite(w.weight) ? w.weight : null;
    const counting = status === "counts" || status === "neutral";
    return {
      key: w.key, name: witnessName(w), role: w.role ?? null, weight,
      share: counting && weight != null && total > 0 ? weight / total : null,
      lean: typeof w.lean === "number" && Number.isFinite(w.lean) ? w.lean : null, status,
      note: [STATUS_NOTE[status], w.decision ?? w.own_decision ? `decision ${w.decision ?? w.own_decision}` : null, w.summary].filter(Boolean).join(" · "),
      decision: w.decision ?? w.own_decision ?? null
    };
  };
  const counting = list.filter((w) => isCounting(w, band)).map(row).sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0) || a.name.localeCompare(b.name));
  const context = list.filter((w) => !isCounting(w, band)).map(row);
  return { counting, context, total };
}

/** The technical witnesses (the rooms, the strategy engine and agents, key levels, regime, trend) and the fundamental ones. */
const TECH = new Set(["D1", "H4", "H1", "M15", "STRATEGY", "STRATEGY_AGENTS", "KEY_LEVELS", "REGIME", "TREND_TF"]);
const FUND = new Set(["NEWS", "MACRO", "MACRO_DRIVERS", "CALENDAR"]);
/**
 * Pure: the counting witnesses' lean split into the technical and the fundamental side, each the weighted mean lean of
 * its counting witnesses with its share of the counting weight (owner 2026-11-12). A witness the record marks
 * `counts: false` is in neither (WR2: before, STRATEGY's weight stayed in the technical share).
 */
export function biasSplit(witnesses: unknown, band = DEFAULT_LEAN_BAND) {
  const counted = (Array.isArray(witnesses) ? witnesses : []).filter((w) => w && isCounting(w, band)) as any[];
  const total = counted.reduce((t, w) => t + w.weight, 0);
  const side = (set: Set<string>) => {
    const ws = counted.filter((w) => set.has(w.key));
    const wt = ws.reduce((t, w) => t + w.weight, 0);
    return wt > 0 ? { lean: ws.reduce((t, w) => t + w.weight * w.lean, 0) / wt, share: total > 0 ? wt / total : 0 } : null;
  };
  return { tech: side(TECH), fund: side(FUND) };
}
