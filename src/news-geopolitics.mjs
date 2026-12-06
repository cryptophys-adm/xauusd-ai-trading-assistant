// NEWS_GEOPOLITICS_MODE (owner 2026-12-05: "pastikan geo politic juga menjadi issue related"; the orchestrator's review:
// News Daily's TLDR feeds the strategy engine's riskChecks and the swing sentiment veto, so geopolitical news ships
// behind a switch, code default off, wrangler "record", and the owner flips it).
//
// The news Worker (fundamental-news-ingestion, its own NEWS_GEOPOLITICS_MODE) tags a geopolitical headline GEOPOLITICS
// (a topic, not a market symbol) and keeps it. Here the AI Worker decides what reaches the engine:
//   off:    as before. A headline tagged GEOPOLITICS only is left out of the hour's articles; a mixed one (gold and
//           GEOPOLITICS) loses the tag. Nothing is kept for display.
//   record: the hour's articles, the News Daily tags and the TLDR input are byte-identical to off; the GEOPOLITICS
//           headlines are stored beside them (evidence.geopolitics, the brief's geopolitics) and only Nexus shows them.
//   on:     geopolitical headlines are news like any other: they enter the hour's articles, News Daily's tags and TLDR,
//           and the News Analyst reads geopolitical risk as gold news (GEOPOLITICS_RULE).

export const NEWS_GEOPOLITICS_MODES = Object.freeze(["off", "record", "on"]);
export const GEOPOLITICS = "GEOPOLITICS";

/** NEWS_GEOPOLITICS_MODE: "off" (the code default; an unknown value reads off) | "record" | "on". */
export function newsGeopoliticsModeOf(env) {
  const v = String(env?.NEWS_GEOPOLITICS_MODE ?? "").trim().toLowerCase();
  return NEWS_GEOPOLITICS_MODES.includes(v) ? v : "off";
}

const symbolsOf = (a) => (a && typeof a === "object" && Array.isArray(a.symbols) ? a.symbols : []);
/** Pure: whether an article carries the GEOPOLITICS tag. */
export const isGeopolitical = (a) => symbolsOf(a).includes(GEOPOLITICS);
/** Pure: whether the GEOPOLITICS tag is an article's only relevance (no market symbol). */
export const isGeopoliticsOnly = (a) => { const s = symbolsOf(a); return s.length > 0 && s.every((x) => x === GEOPOLITICS); };

/**
 * Pure: the hour's articles split by mode. `engine` is what the hour stores as its articles (what the evidence check and
 * News Daily read); `geopolitics` is what record keeps beside them for display. An article without the tag is returned
 * as the same object, so off with no tagged article changes nothing at all.
 */
export function splitGeopolitics(articles, mode) {
  const list = Array.isArray(articles) ? articles : [];
  if (mode === "on") return { engine: list, geopolitics: [] };
  const engine = [];
  for (const a of list) {
    if (!isGeopolitical(a)) { engine.push(a); continue; }
    if (isGeopoliticsOnly(a)) continue;
    engine.push({ ...a, symbols: symbolsOf(a).filter((x) => x !== GEOPOLITICS) });
  }
  return { engine, geopolitics: mode === "record" ? list.filter(isGeopolitical) : [] };
}

/**
 * Pure: the hour's articles from the news Worker's pull body, as the hourly ingest stores them (src/index.ts fetchNews).
 * `engine` is the stored articles (filterRecentUniqueArticles over `articles`, then splitGeopolitics); under record,
 * `geopolitics` is the pull's separate geopolitical list (the news Worker under record) plus any tagged article the split
 * took out (the news Worker under on), recent and unique. The engine side never reads the pull's `geopolitics`.
 */
export function hourArticles(rawArticles, pulledGeopolitics, mode, now, filterRecentUniqueArticles) {
  const split = splitGeopolitics(filterRecentUniqueArticles(rawArticles, now), mode);
  if (mode !== "record") return split;
  const extra = filterRecentUniqueArticles(Array.isArray(pulledGeopolitics) ? pulledGeopolitics : [], now);
  const seen = new Set(split.geopolitics.map((a) => a?.id ?? a?.url ?? a?.title));
  return { engine: split.engine, geopolitics: [...split.geopolitics, ...extra.filter((a) => !seen.has(a?.id ?? a?.url ?? a?.title))] };
}

/** The News Analyst's rule under "on" (tags and TLDR); never sent under off or record. */
export const GEOPOLITICS_RULE = "Geopolitical risk is gold news: war, military escalation, sanctions or attacks usually support gold as a safe haven (BULLISH); a ceasefire, a peace deal or de-escalation usually weighs on it (BEARISH). Judge each headline on its own.";

/**
 * Pure: News Daily's items for Nexus (GET /api/news/daily only; the engine's readers keep readNewsDaily as it is). Under
 * record the brief's geopolitics list marks its mixed headlines with the tag and adds the geopolitical-only ones, untagged
 * by bias (the News Analyst never read them). The counts and the TLDR are not touched.
 */
export function withGeopoliticsForDisplay(items, geopolitics) {
  const list = Array.isArray(items) ? items : [];
  const geo = (Array.isArray(geopolitics) ? geopolitics : []).filter((g) => g && typeof g === "object" && typeof g.title === "string");
  if (!geo.length) return list;
  const keyOf = (x) => String(x?.url || x?.title || "").trim().toLowerCase();
  const geoKeys = new Set(geo.map(keyOf));
  const marked = list.map((i) => (geoKeys.has(keyOf(i)) && !symbolsOf(i).includes(GEOPOLITICS) ? { ...i, symbols: [...symbolsOf(i), GEOPOLITICS] } : i));
  const have = new Set(list.map(keyOf));
  const extra = geo.filter((g) => !have.has(keyOf(g))).map((g) => ({ title: g.title, url: typeof g.url === "string" ? g.url : null, published_at: g.published_at ?? null, symbols: symbolsOf(g), bias: null, why: null }));
  return [...marked, ...extra].sort((a, b) => (Date.parse(b.published_at ?? "") || 0) - (Date.parse(a.published_at ?? "") || 0));
}
