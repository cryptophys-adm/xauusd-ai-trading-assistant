// TV6b (#758): the Correlations table's cadence words. Since TV-exit #13 (US10Y_SOURCE fred, #698) GET /api/correlations
// (src/correlations.mjs readCorrelations, dailyYieldRow) gives the 10-year row as DAILY: `timeframe` "1D", `source` the last
// print's ("fred", or "treasury" for a date FRED has not published yet), `date`, `windows` { short: 20, long: 60 } in
// business days, `change["4h"]` null, and `fresh` from the daily rule (src/us10y-daily.mjs us10yFresh: the expected
// business day's print, with its grace). The table labels that row "daily · FRED" and calls it stale only when the
// server's `fresh` is false, so a daily print is never stale intraday. Every other row is the 4h table's. Pure and
// null-safe. No React here.

export type Cadence = {
  /** The words under the market's name, e.g. "daily · FRED". */
  words: string;
  /** The ⓘ beside them. */
  hint: string;
  /** The server's own freshness: true only when `fresh` is false. */
  stale: boolean;
  /** The correlation windows' unit, for the cells' titles. */
  unit: "business days";
};

const SOURCE_WORD: Record<string, string> = { fred: "FRED", treasury: "Treasury" };

/** Pure: the ⓘ of a daily row, with the server's windows (20 and 60 business days when it sends none). */
export function dailyHint(row: unknown): string {
  const w = row && typeof row === "object" ? (row as Record<string, any>).windows : null;
  const short = Number.isFinite(w?.short) ? w.short : 20, long = Number.isFinite(w?.long) ? w.long : 60;
  return `Daily, from FRED (DGS10) and the US Treasury par curve. 1D and 5D are its change over 1 and 5 business days; Corr 1W and Corr 1M are the correlation of its daily changes with gold's daily returns over ${short} and ${long} business days, not of 4h returns. No 4h change.`;
}

/** Pure: a correlations row's cadence, or null for a 4h row (no words added). */
export function cadenceOf(row: unknown): Cadence | null {
  const r = row && typeof row === "object" ? (row as Record<string, unknown>) : null;
  if (!r || r.timeframe !== "1D") return null;
  const src = typeof r.source === "string" ? SOURCE_WORD[r.source] : undefined;
  return { words: `daily · ${src ?? "FRED / Treasury"}`, hint: dailyHint(r), stale: r.fresh === false, unit: "business days" };
}
