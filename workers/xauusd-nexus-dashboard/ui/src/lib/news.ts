// N2, Fundamental › News (#/news; the doc "Nexus navigation: canonical menu, groups and tabs", section "New page:
// Fundamental › News"): the news reading the AI Worker already produces, on one page with five tabs. No new feed, cron or
// model call: GET /api/news/daily (News Daily), /api/news and /api/news/{key} (the hourly ingests),
// /api/news/shadow-compare (the free sources against
// the older TradingView headlines), and /api/status (the sources' health).
// News is advisory: a bias is a fundamental reading, never an order. Pure: no React, no request.

export const NEWS_TABS = [["today", "Today"], ["headlines", "Headlines"], ["hourly", "Hourly"], ["shadow", "Shadow"], ["sources", "Sources"]] as const;
export type NewsTab = (typeof NEWS_TABS)[number][0];
export const NEWS_READS = {
  daily: "/api/news/daily",
  hourly: "/api/news?limit=24",
  analysis: (key: string) => `/api/news/${encodeURIComponent(key)}`,
  shadow: "/api/news/shadow-compare?days=14"
} as const;

/** Pure: the tab of a hash ("#/news/headlines" → "headlines"); anything else is Today. */
export function newsTabOf(hash: string): NewsTab {
  const seg = String(hash ?? "").replace(/^#\/?/, "").split("/").filter(Boolean);
  const t = seg[0] === "news" ? seg[1] : undefined;
  return (NEWS_TABS.find(([k]) => k === t)?.[0] ?? "today") as NewsTab;
}
export const newsHref = (t: NewsTab) => (t === "today" ? "/#/news" : `/#/news/${t}`);

/** The news Worker's topic tag for a geopolitical headline (owner 2026-12-05: "pastikan geo politic juga menjadi issue related"). */
export const GEOPOLITICS = "GEOPOLITICS";
/** Pure: whether a headline is tagged geopolitical (war, sanctions, escalation, a ceasefire). */
export const isGeopolitical = (i: any): boolean => Array.isArray(i?.symbols) && i.symbols.includes(GEOPOLITICS);

export type BiasFilter = "all" | "BULLISH" | "BEARISH" | "NEUTRAL" | "untagged" | "geopolitics";
export const BIAS_FILTERS: readonly [BiasFilter, string][] = [["all", "All"], ["BULLISH", "Bullish"], ["BEARISH", "Bearish"], ["NEUTRAL", "Neutral"], ["untagged", "Untagged"], ["geopolitics", "Geopolitics"]];

/** Pure: the daily headlines that pass a filter (a bias; untagged: no bias; geopolitics: the topic tag). Null-safe. */
export function filterHeadlines(items: unknown, f: BiasFilter): any[] {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && typeof i === "object" && typeof i.title === "string");
  if (f === "all") return list;
  if (f === "geopolitics") return list.filter(isGeopolitical);
  if (f === "untagged") return list.filter((i) => i.bias !== "BULLISH" && i.bias !== "BEARISH" && i.bias !== "NEUTRAL");
  return list.filter((i) => i.bias === f);
}

/** Pure: an hourly ingest's articles grouped by source (feed id), the largest group first. */
export function bySource(articles: unknown): [string, any[]][] {
  const groups = new Map<string, any[]>();
  for (const a of Array.isArray(articles) ? articles : []) {
    if (!a || typeof a !== "object" || typeof a.title !== "string") continue;
    const s = typeof a.source === "string" && a.source ? a.source : "unknown";
    groups.set(s, [...(groups.get(s) ?? []), a]);
  }
  return [...groups.entries()].sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0]));
}

/** Pure: whether an hourly analysis carries any model output (since AU1 the ingest stores none). */
export const hasModelOutput = (d: any): boolean => ["analyst_output", "counselor_output", "reasoner_output"].some((k) => typeof d?.[k] === "string" && d[k].trim().length > 0);

/** Pure: a 0..1 rate as a percent ("67%"), "—" when not a number. */
export const pct = (r: unknown): string => (typeof r === "number" && Number.isFinite(r) ? `${Math.round(r * 100)}%` : "—");

/** The shadow comparison's row status in words. */
export const SHADOW_STATUS: Record<string, string> = {
  compared: "compared",
  no_tv_headlines: "no live TradingView headlines (the news no longer reads them: RSS and GDELT)",
  no_shadow_headlines: "no free-source headlines",
  reading_failed: "reading failed"
};
