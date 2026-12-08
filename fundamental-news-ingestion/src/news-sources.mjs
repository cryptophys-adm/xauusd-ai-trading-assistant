// News without TradingView, in shadow (owner 2026-11-14: "cari opsi pengganti news dari provider API free
// lainnya", then the content roadmap's P0, docs/RFC_CONTENT_AGENT.md). Every hour, beside the TradingView
// news pull, the publishers' RSS feeds and GDELT are read, and what they bring is compared with TradingView's
// headlines: how many of the last hour, how many TradingView also had, which came earlier. No key, no quota.
// The feed addresses are measured here first (a feed that moved or blocks Workers shows as failing).
// TV-exit #4 (2026-11-28, NEWS_SOURCE "rss"): these feeds are the news. Each hour's run keeps the headlines it is the
// first to see (rssArticles), and POST /pull serves them to the AI Worker, whose News Daily reads them; TradingView is
// not asked for news at all.

export const NEWS_SHADOW_VERSION = "cryptophys.news-shadow.v1";
/**
 * Every key this module writes starts with this prefix (TV-exit #4, 2026-11-28). Until the news Worker has its own
 * namespace (binding NEWS_SHADOW), the keys live in OAUTH_STORE beside the gateway's `tv_mcp:*` keys; this module
 * never reads, writes or lists a key outside the prefix.
 */
export const SHADOW_PREFIX = "news:shadow:";
export const NEWS_SHADOW_LAST_KEY = "news:shadow:last";
const DAY_PREFIX = "news:shadow:day:";
const FETCH_TIMEOUT_MS = 6000;
/** A source with `backoff` that failed this many runs in a row is asked only every BACKOFF_EVERY_HOURS-th hour. */
export const BACKOFF_AFTER_FAILURES = 3;
export const BACKOFF_EVERY_HOURS = 6;
const HOUR_MS = 3_600_000;
const MAX_KEPT = 30;
/** NEWS_GEOPOLITICS_MODE record: the geopolitical list's own cap (it never shares the market list's). */
const MAX_KEPT_GEOPOLITICS = 20;
const GDELT_QUERY = '(gold OR bullion OR XAUUSD OR "Federal Reserve" OR "Treasury yields" OR "dollar index" OR "crude oil")';
// NEWS_GEOPOLITICS_MODE record and on: GDELT is also asked for geopolitics, in a few precise terms that do not flood its 75
// records (owner 2026-12-05: "pastikan geo politic juga menjadi issue related").
const GDELT_QUERY_GEOPOLITICS = '(gold OR bullion OR XAUUSD OR "Federal Reserve" OR "Treasury yields" OR "dollar index" OR "crude oil" OR geopolitical OR sanctions OR "safe haven")';
const gdeltUrl = (query) => `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query + " sourcelang:english")}&mode=ArtList&format=json&timespan=1h&maxrecords=75&sort=DateDesc`;

/**
 * NEWS_GEOPOLITICS_MODE (owner 2026-12-05: "pastikan geo politic juga menjadi issue related"; the orchestrator's review:
 * code default off, wrangler "record", the owner flips it): "off" (the code default; an unknown value reads off) | "record"
 * | "on".
 *   off:    the run before, exactly.
 *   record: the market headlines (gold, oil, the dollar) take exactly off's path (the same GDELT query, the same dedup and
 *           the same MAX_KEPT cap; the tag never touches them), so what the AI Worker reads as articles is off's. The
 *           geopolitical headlines (GEOPOLITICS-only and mixed) are a separate list with its own dedup, cap and seen keys,
 *           stored beside the market list and served as `geopolitics` beside `articles` (Nexus shows them; the engine never
 *           reads them). GDELT keeps off's query: a second request would risk the slow, rate-limited source's health.
 *   on:     one list: geopolitical headlines are relevant on their own, and GDELT is also asked for them.
 */
export const NEWS_GEOPOLITICS_MODES = Object.freeze(["off", "record", "on"]);
export function geopoliticsModeOf(env) {
  const v = String(env?.NEWS_GEOPOLITICS_MODE ?? "").trim().toLowerCase();
  return NEWS_GEOPOLITICS_MODES.includes(v) ? v : "off";
}

/** The sources, by id. A change is a reviewed PR. */
export const NEWS_SOURCES = Object.freeze([
  // fxstreet failed 87 of 163 runs in the week to 2026-11-28 (the shadow report): it backs off like GDELT (TV-exit #4).
  Object.freeze({ id: "fxstreet", kind: "rss", backoff: true, url: "https://www.fxstreet.com/rss/news" }),
  Object.freeze({ id: "investinglive", kind: "rss", url: "https://investinglive.com/feed/" }),
  Object.freeze({ id: "investing_commodities", kind: "rss", url: "https://www.investing.com/rss/news_11.rss" }),
  Object.freeze({ id: "investing_forex", kind: "rss", url: "https://www.investing.com/rss/news_1.rss" }),
  Object.freeze({ id: "fed_press", kind: "rss", url: "https://www.federalreserve.gov/feeds/press_all.xml", topic: "fed" }),
  Object.freeze({ id: "fed_speeches", kind: "rss", url: "https://www.federalreserve.gov/feeds/speeches.xml", topic: "fed" }),
  // TV-exit #4 (2026-11-28): the ECB's press releases (a central bank's own feed is about the dollar, as the Fed's: the
  // euro is most of the dollar index) and mining.com's gold feed (the headline filter decides, as for the publishers).
  Object.freeze({ id: "ecb_press", kind: "rss", url: "https://www.ecb.europa.eu/rss/press.html", topic: "ecb" }),
  Object.freeze({ id: "mining_gold", kind: "rss", url: "https://www.mining.com/commodity/gold/feed/" }),
  // GDELT's DOC API answers slowly (production 2026-11-14: 17 of 17 runs past the 6-second limit; from outside,
  // a 429 "rate limited" after about 10 seconds). It gets its own limit and backs off when it keeps failing.
  Object.freeze({ id: "gdelt", kind: "gdelt", timeoutMs: 20_000, backoff: true, url: gdeltUrl(GDELT_QUERY) })
]);

/** The sources of a run: NEWS_SOURCES, with GDELT also asked for geopolitics under "on" only (record asks what off asks). */
export function newsSourcesFor(mode) {
  if (mode !== "on") return NEWS_SOURCES;
  return Object.freeze(NEWS_SOURCES.map((s) => (s.id === "gdelt" ? Object.freeze({ ...s, url: gdeltUrl(GDELT_QUERY_GEOPOLITICS) }) : s)));
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(text) {
  return String(text ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? m))
    .replace(/\s+/g, " ")
    .trim();
}
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : "";
};
function parseDate(text) {
  const t = String(text ?? "").trim();
  const gdelt = t.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  const ms = gdelt ? Date.UTC(+gdelt[1], +gdelt[2] - 1, +gdelt[3], +gdelt[4], +gdelt[5], +gdelt[6]) : Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function fnv(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// The item's description, when the feed has one (TV-exit #4: the article's summary for News Daily), clipped.
const summaryOf = (block) => { const text = (tag(block, "description") || tag(block, "summary")).slice(0, 400); return text ? { summary: text } : {}; };

/** Pure: the items of an RSS or Atom document: [{ title, url, published_at }]. */
export function parseFeed(xml) {
  const text = String(xml ?? "");
  const blocks = text.match(/<item[\s>][\s\S]*?<\/item>/gi) || text.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map((b) => {
    const href = b.match(/<link[^>]*href="([^"]+)"/i)?.[1];
    return {
      title: tag(b, "title"),
      url: decode(href ?? tag(b, "link")) || tag(b, "guid"),
      published_at: parseDate(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date")),
      ...summaryOf(b)
    };
  }).filter((i) => i.title);
}

/** Pure: GDELT's ArtList JSON as items. */
export function parseGdelt(json) {
  const list = Array.isArray(json?.articles) ? json.articles : [];
  return list.map((a) => ({ title: decode(a?.title), url: String(a?.url ?? ""), published_at: parseDate(a?.seendate) })).filter((i) => i.title);
}

const SYMBOL_WORDS = Object.freeze([
  ["OANDA:XAUUSD", /\b(gold|bullion|xau|precious metals?)\b/i],
  ["TVC:USOIL", /\b(oil|crude|wti|brent|opec)\b/i],
  ["TVC:DXY", /\b(dollar|usd|dxy|fed|fomc|federal reserve|powell|treasur(y|ies)|yields?|cpi|inflation|payrolls?|nfp|jobless|pce|gdp)\b/i]
]);
/** The topic tag of a geopolitical headline (a topic, not a market symbol). */
export const GEOPOLITICS = "GEOPOLITICS";
// War, military escalation, sanctions, attacks and ceasefires move the safe-haven bid. Words chosen to stay specific: no
// bare "strike" (labour) or "tension" (a market word). GEO-1 (2026-12-06, the #879 deploy watch): a tag needs a conflict
// or state-actor term; "safe haven" alone is a market word (a crypto coin, a bond bid), so it is not one.
const GEOPOLITICS_WORDS = /\b(geopolitic(s|al)|wars?|warfare|invasion|invades?|missiles?|air ?strikes?|drone strikes?|bombing|shelling|military|troops|sanctions?|embargo|blockade|ceasefire|truce|nuclear|coup|terror(ist|ism)? attacks?|escalation|hostilities|nato|red sea|houthis?|hezbollah|hamas|gaza|ukraine|kremlin|taiwan strait|north korea)\b/i;
// GEO-2 (2026-12-08, the GEO-1 weekday check): an economic "war" (trade, price, currency, tariff war) is not a conflict.
// The phrase is set aside before the rule reads the headline, so it tags only when another conflict term is there too.
const ECONOMIC_WAR = /\b(trade|price|currency|tariff)[- ]wars?\b/gi;
/** Pure: whether a headline is geopolitical (a conflict or state-actor term, an economic "war" set aside). */
export const isGeopoliticalTitle = (title) => GEOPOLITICS_WORDS.test(String(title ?? "").replace(ECONOMIC_WAR, " "));
// A source's topic: the symbol its every item is about (the Fed's and the ECB's own feeds are about the dollar).
const TOPIC_SYMBOL = Object.freeze({ fed: "TVC:DXY", ecb: "TVC:DXY" });
/** Pure: the system's symbols a headline is about (the Fed's own feeds are about the dollar). */
export function symbolsOf(title, topic = null, { geopolitics = false } = {}) {
  const out = SYMBOL_WORDS.filter(([, re]) => re.test(title)).map(([s]) => s);
  const own = TOPIC_SYMBOL[topic];
  if (own && !out.includes(own)) out.push(own);
  // NEWS_GEOPOLITICS_MODE record and on: a geopolitical headline is relevant on its own (last, after the market symbols).
  if (geopolitics && isGeopoliticalTitle(title)) out.push(GEOPOLITICS);
  return out;
}

const words = (title) => new Set(String(title ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length >= 3));
/** Pure: the share of words two headlines have in common (Jaccard), 0 to 1. */
export function similarity(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / (x.size + y.size - common);
}

/**
 * Pure: the shadow against TradingView over the last hour. `items` are the shadow's relevant headlines,
 * `tv` TradingView's. A pair is the same story at a similarity of at least 0.5. `lead_minutes` is the median of
 * (TradingView's time - the shadow's time) over the pairs: positive means the shadow had it first.
 */
export function compareWithTradingView(items, tv, { now = Date.now(), threshold = 0.5 } = {}) {
  // TradingView's published_at is epoch seconds (timeMs, below); Date.parse read it as NaN, so tv_recent was always 0.
  const recent = (list) => list.filter((i) => { const t = timeMs(i.published_at); return Number.isFinite(t) && now - t <= HOUR_MS && t <= now + 5 * 60_000; });
  const mine = recent(items), theirs = recent(tv);
  const leads = [];
  let overlap = 0;
  for (const i of mine) {
    const best = theirs.reduce((b, t) => { const s = similarity(i.title, t.title); return s > b.s ? { s, t } : b; }, { s: 0, t: null });
    if (best.s >= threshold) { overlap++; leads.push((timeMs(best.t.published_at) - timeMs(i.published_at)) / 60_000); }
  }
  const tvMatched = theirs.filter((t) => mine.some((i) => similarity(i.title, t.title) >= threshold)).length;
  leads.sort((a, b) => a - b);
  return {
    shadow_recent: mine.length, tv_recent: theirs.length, overlap, shadow_only: mine.length - overlap, tv_only: theirs.length - tvMatched,
    lead_minutes: leads.length ? Math.round(leads[Math.floor((leads.length - 1) / 2)] * 10) / 10 : null
  };
}

/** Pure: whether a backing-off source sits this run out (it failed `failures` runs in a row). */
export function inBackoff(source, failures, now = Date.now()) {
  return Boolean(source?.backoff) && failures >= BACKOFF_AFTER_FAILURES && new Date(now).getUTCHours() % BACKOFF_EVERY_HOURS !== 0;
}

async function fetchSource(source, fetcher, geopolitics = false) {
  const started = Date.now();
  try {
    const res = await fetcher(source.url, { headers: { "user-agent": "Mozilla/5.0 (compatible; cryptophys-news/1.0)", accept: "application/rss+xml, application/xml, application/json, text/xml, */*" }, signal: AbortSignal.timeout(source.timeoutMs ?? FETCH_TIMEOUT_MS) });
    if (!res.ok) return { id: source.id, ok: false, status: res.status, ...(res.status === 429 ? { error: "rate_limited" } : {}), ms: Date.now() - started, items: [] };
    const body = await res.text();
    let items;
    if (source.kind === "gdelt") { let json = null; try { json = JSON.parse(body); } catch { json = null; } items = parseGdelt(json); }
    else items = parseFeed(body);
    return { id: source.id, ok: true, status: res.status, ms: Date.now() - started, items: items.map((i) => ({ ...i, source: source.id, symbols: symbolsOf(i.title, source.topic ?? null, { geopolitics }) })) };
  } catch (error) {
    return { id: source.id, ok: false, status: null, error: error?.name === "TimeoutError" ? "timeout" : String(error?.message ?? error).slice(0, 80), ms: Date.now() - started, items: [] };
  }
}

/**
 * One hourly shadow run: reads every source, keeps the relevant headlines (those about gold, oil or the dollar; with
 * NEWS_GEOPOLITICS_MODE record or on, also geopolitics),
 * de-duplicates them, compares the last hour with TradingView's headlines, and stores the result (KV
 * news:shadow:last and the day's totals). Never throws; never touches what the rooms read.
 */
export async function runNewsShadow(env, { tvArticles = [], tvStatus = null, now = Date.now(), fetcher = (...a) => fetch(...a), sources = null } = {}) {
  const geoMode = geopoliticsModeOf(env);
  const geopolitics = geoMode !== "off";
  sources = sources ?? newsSourcesFor(geoMode);
  // NEWS_GEOPOLITICS_MODE record: the market list never sees the tag (off's path exactly); the tagged headlines are their own list.
  const market = (i) => (geoMode === "record" && i.symbols.includes(GEOPOLITICS) ? { ...i, symbols: i.symbols.filter((x) => x !== GEOPOLITICS) } : i);
  const primary = newsSource(env) === "rss";
  // The switch turns the shadow off only while TradingView is the source: in rss mode this run is the news.
  if (!primary && String(env?.NEWS_SHADOW_MODE ?? "on").trim().toLowerCase() === "off") return { status: "off" };
  const kv = shadowStore(env);
  // Failures in a row per source, from the last run; a backing-off source that keeps failing is not asked every hour.
  let previous = {};
  try { previous = (kv ? JSON.parse((await kv.get(NEWS_SHADOW_LAST_KEY)) || "null")?.sources : null) || {}; } catch { previous = {}; }
  const failuresOf = (id) => Number(previous[id]?.consecutive_failures) || 0;
  const results = await Promise.all(sources.map((s) => inBackoff(s, failuresOf(s.id), now)
    ? Promise.resolve({ id: s.id, ok: false, status: null, skipped: "backoff", ms: 0, items: [] })
    : fetchSource(s, fetcher, geopolitics)));
  for (const r of results) r.consecutive_failures = r.ok ? 0 : r.skipped ? failuresOf(r.id) : failuresOf(r.id) + 1;
  const seen = new Set();
  const items = [];
  let dupes = 0;
  for (const r of results) {
    for (const raw of r.items) {
      const i = market(raw);
      if (!i.symbols.length) continue;
      const key = fnv(i.url || i.title.toLowerCase());
      if (seen.has(key) || items.some((x) => similarity(x.title, i.title) >= 0.8)) { dupes++; continue; }
      seen.add(key);
      items.push({ id: key, ...i });
    }
  }
  items.sort((a, b) => Date.parse(b.published_at ?? 0) - Date.parse(a.published_at ?? 0));
  // record: the geopolitical headlines (GEOPOLITICS-only and mixed), de-duplicated among themselves, newest first.
  const geo = [];
  if (geoMode === "record") {
    const seenGeo = new Set();
    for (const r of results) {
      for (const i of r.items) {
        if (!i.symbols.includes(GEOPOLITICS)) continue;
        const key = fnv(i.url || i.title.toLowerCase());
        if (seenGeo.has(key) || geo.some((x) => similarity(x.title, i.title) >= 0.8)) continue;
        seenGeo.add(key);
        geo.push({ id: key, ...i });
      }
    }
    geo.sort((a, b) => Date.parse(b.published_at ?? 0) - Date.parse(a.published_at ?? 0));
  }
  const tv = (Array.isArray(tvArticles) ? tvArticles : []).map((a) => ({ title: String(a?.title ?? ""), url: String(a?.url ?? ""), published_at: a?.published_at ?? a?.published ?? null }));
  const comparison = compareWithTradingView(items, tv, { now });
  const lastHour = (list) => list.filter((i) => now - Date.parse(i.published_at ?? "") <= HOUR_MS).length;
  const summary = {
    version: NEWS_SHADOW_VERSION, at: new Date(now).toISOString(),
    sources: Object.fromEntries(results.map((r) => [r.id, { ok: r.ok, status: r.status, ...(r.error ? { error: r.error } : {}), ...(r.skipped ? { skipped: r.skipped } : {}), ...(r.consecutive_failures ? { consecutive_failures: r.consecutive_failures } : {}), ms: r.ms, items: r.items.length, relevant: r.items.filter((i) => market(i).symbols.length).length, last_hour: lastHour(r.items.filter((i) => market(i).symbols.length)) }])),
    ...comparison,
    ...(geoMode === "record" ? { geopolitics: geo.length } : {})
  };
  if (kv) {
    try {
      await kv.put(NEWS_SHADOW_LAST_KEY, JSON.stringify({ ...summary, headlines: items.slice(0, MAX_KEPT).map(({ title, url, published_at, source, symbols }) => ({ title, url, published_at, source, symbols })), ...(geoMode === "record" ? { geopolitics: geo.slice(0, MAX_KEPT_GEOPOLITICS).map(({ title, url, published_at, source, symbols }) => ({ title, url, published_at, source, symbols })) } : {}) }), { expirationTtl: 7 * 86_400 });
      const dayKey = DAY_PREFIX + summary.at.slice(0, 10);
      const day = JSON.parse((await kv.get(dayKey)) || "null") || { date: summary.at.slice(0, 10), runs: 0, shadow_recent: 0, tv_recent: 0, overlap: 0, shadow_only: 0, tv_only: 0, sources: {} };
      day.runs += 1;
      for (const k of ["shadow_recent", "tv_recent", "overlap", "shadow_only", "tv_only"]) day[k] += summary[k];
      for (const [id, s] of Object.entries(summary.sources)) {
        const d = day.sources[id] || { ok_runs: 0, failed_runs: 0, last_hour: 0 };
        if (s.ok) d.ok_runs += 1; else if (s.skipped) d.skipped_runs = (d.skipped_runs || 0) + 1; else d.failed_runs += 1;
        d.last_hour += s.last_hour;
        // Measurement phase A (2026-11-17): what each source brought and how it failed.
        d.items = (d.items || 0) + (s.items || 0);
        d.relevant = (d.relevant || 0) + (s.relevant || 0);
        if (s.error === "rate_limited") d.rate_limited = (d.rate_limited || 0) + 1;
        else if (s.error === "timeout") d.timeouts = (d.timeouts || 0) + 1;
        if (s.ms) d.ms_total = (d.ms_total || 0) + s.ms;
        day.sources[id] = d;
      }
      day.dupes = (day.dupes || 0) + dupes;
      await kv.put(dayKey, JSON.stringify(day), { expirationTtl: 14 * 86_400 });
      await recordItems(kv, { items, tv, tvStatus, now });
    } catch { /* the shadow is diagnostics only */ }
  }
  // TV-exit #4: in rss mode the headlines first seen in this run are the hour's news (POST /pull serves them).
  let rss = null;
  if (primary && kv) {
    try { rss = await recordRssPull(kv, { items, results, now, geopolitics: geoMode === "record" ? geo.slice(0, MAX_KEPT_GEOPOLITICS) : null }); }
    catch (error) { rss = { status: "failed", error: String(error?.message ?? error).slice(0, 80) }; }
  }
  return { status: "ok", ...summary, ...(rss ? { rss } : {}) };
}

// ---------------------------------------------------------------- TV-exit #4 (2026-11-28): RSS as the news source
/** The news source: "rss" (the publishers' feeds and GDELT, this module) or "tradingview" (TradingView MCP news). */
export function newsSource(env) {
  return String(env?.NEWS_SOURCE ?? "tradingview").trim().toLowerCase() === "rss" ? "rss" : "tradingview";
}
/** The namespace the shadow's keys live in: its own (NEWS_SHADOW) once bound, OAUTH_STORE until then. */
export function shadowStore(env) {
  return env?.NEWS_SHADOW ?? env?.OAUTH_STORE ?? null;
}
export const RSS_LAST_KEY = "news:shadow:rss:last";
export const RSS_SEEN_KEY = "news:shadow:rss:seen";
export const RSS_CONSUMED_KEY = "news:shadow:rss:consumed";
// NEWS_GEOPOLITICS_MODE record: the geopolitical list's own seen and consumed keys (the market list's stay off's).
export const RSS_GEO_SEEN_KEY = "news:shadow:rss:geo:seen";
export const RSS_GEO_CONSUMED_KEY = "news:shadow:rss:geo:consumed";
export const RSS_PROVIDER = "RSS/GDELT";
/**
 * An item first seen now but published longer ago than this is not the hour's news: a feed re-surfacing an old story, or
 * one a source's backoff kept back (TX-fix1, 2026-11-28: two fxstreet items published 2026-11-27 20:08Z and 20:35Z were
 * first seen at 20:04Z the next day and stored as that hour's). It is still remembered as seen (SEEN_KEEP_MS), so it never
 * comes back. Was 24 hours (TV-exit #4).
 */
export const FIRST_SEEN_MAX_AGE_MS = 6 * HOUR_MS;
const SEEN_KEEP_MS = 72 * HOUR_MS;

/**
 * Pure: the articles of one run, by first-seen time (orchestrator 2026-11-28): the feeds publish 43 to 99 minutes
 * late (median), so a one-hour window on the publication time would drop most of them. An item is the hour's news
 * when this run is the first to see its address (`seen`, id -> first-seen ms, kept 72 hours) and it was published
 * within FIRST_SEEN_MAX_AGE_MS (6 hours). The very first run (`seen` null) only marks what the feeds hold and passes the items of
 * the last hour, so the start does not flood a day of old stories. Returns { articles, seen }.
 */
export function rssArticles(items, seen, now = Date.now()) {
  const first = seen == null;
  const next = Object.fromEntries(Object.entries(seen ?? {}).filter(([, t]) => Number(t) >= now - SEEN_KEEP_MS));
  const articles = [];
  for (const i of Array.isArray(items) ? items : []) {
    if (!i?.id || next[i.id]) continue;
    next[i.id] = now;
    const published = timeMs(i.published_at);
    if (Number.isFinite(published) && published > now + 5 * 60_000) continue;
    const age = Number.isFinite(published) ? now - published : null;
    if (age !== null && age > (first ? HOUR_MS : FIRST_SEEN_MAX_AGE_MS)) continue;
    if (first && age === null) continue;
    articles.push({
      id: i.id, title: i.title, summary: i.summary ?? "", url: i.url ?? "", source: i.source,
      published_at: i.published_at ?? null, first_seen_at: new Date(now).toISOString(), symbols: i.symbols ?? []
    });
  }
  return { articles, seen: next };
}

async function recordRssPull(kv, { items, results, now, geopolitics = null }) {
  let seen = null;
  try { seen = JSON.parse((await kv.get(RSS_SEEN_KEY)) || "null"); } catch { seen = null; }
  const { articles, seen: next } = rssArticles(items, seen && typeof seen === "object" ? seen : null, now);
  const at = new Date(now).toISOString();
  const okSources = results.filter((r) => r.ok).length;
  await kv.put(RSS_SEEN_KEY, JSON.stringify(next), { expirationTtl: 4 * 86_400 });
  // NEWS_GEOPOLITICS_MODE record: the geopolitical list, first-seen by its own key, beside the articles.
  let geo = null;
  if (Array.isArray(geopolitics)) {
    let gseen = null;
    try { gseen = JSON.parse((await kv.get(RSS_GEO_SEEN_KEY)) || "null"); } catch { gseen = null; }
    const g = rssArticles(geopolitics, gseen && typeof gseen === "object" ? gseen : null, now);
    await kv.put(RSS_GEO_SEEN_KEY, JSON.stringify(g.seen), { expirationTtl: 4 * 86_400 });
    geo = g.articles;
  }
  await kv.put(RSS_LAST_KEY, JSON.stringify({ version: NEWS_SHADOW_VERSION, at, provider: RSS_PROVIDER, sources_ok: okSources, sources: results.length, count: articles.length, articles, ...(geo?.length ? { geopolitics: geo } : {}) }), { expirationTtl: 3 * 3600 });
  return { status: "ok", count: articles.length, sources_ok: okSources, first_run: seen == null };
}

/** The last rss run's articles ({ at, articles, ... }) or null. Never throws. */
export async function readRssPull(env) {
  const kv = shadowStore(env);
  if (!kv) return null;
  try { return JSON.parse((await kv.get(RSS_LAST_KEY)) || "null"); } catch { return null; }
}

export const CARRY_OVER_MARKER = "news:shadow:carried_over";
const CARRY_OVER_MAX_KEYS = 200;
/**
 * Once the news Worker has its own namespace (binding NEWS_SHADOW), copies the shadow's keys out of OAUTH_STORE, once.
 * It lists OAUTH_STORE with the shadow's prefix only (never another prefix: the namespace also holds the gateway's
 * OAuth keys), keeps each key's expiry, and marks the copy done in NEWS_SHADOW. The old keys stay until they expire
 * (14 days at most). Never throws.
 */
export async function carryOverShadow(env, now = Date.now()) {
  const from = env?.OAUTH_STORE, to = env?.NEWS_SHADOW;
  if (!from || !to || typeof from.list !== "function") return { status: "no_binding" };
  try {
    if (await to.get(CARRY_OVER_MARKER)) return { status: "done_before" };
    let cursor, copied = 0;
    do {
      const page = await from.list({ prefix: SHADOW_PREFIX, ...(cursor ? { cursor } : {}) });
      for (const k of page?.keys ?? []) {
        if (typeof k?.name !== "string" || !k.name.startsWith(SHADOW_PREFIX) || copied >= CARRY_OVER_MAX_KEYS) continue;
        if (await to.get(k.name)) continue; // the new namespace already has a newer copy
        const value = await from.get(k.name);
        if (value == null) continue;
        const expiration = Number(k.expiration);
        await to.put(k.name, value, Number.isFinite(expiration) && expiration * 1000 > now + 60_000 ? { expiration } : { expirationTtl: 14 * 86_400 });
        copied++;
      }
      cursor = page?.list_complete === false ? page.cursor : undefined;
    } while (cursor && copied < CARRY_OVER_MAX_KEYS);
    await to.put(CARRY_OVER_MARKER, JSON.stringify({ at: new Date(now).toISOString(), copied }));
    return { status: "copied", copied };
  } catch (error) {
    return { status: "failed", error: String(error?.message ?? error).slice(0, 80) };
  }
}

// ---------------------------------------------------------------- measurement phase A (2026-11-17)
// Owner 2026-11-17 ("setuju c, bandingkan dulu", then "A dan B", relayed): before news may leave TradingView, the
// shadow is compared over at least 7 days. Every hour each relevant shadow headline and each TradingView headline is
// kept once per UTC day with its source, address, publication time and the time this Worker first saw it, 14 days in
// KV (news:shadow:items:<date>). Nothing reads them but GET /shadow/report: no room, decision or News Daily.
export const ITEMS_PREFIX = "news:shadow:items:";
const MAX_DAY_SHADOW = 1500, MAX_DAY_TV = 600;
const clipText = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function recordItems(kv, { items, tv, tvStatus, now }) {
  const date = new Date(now).toISOString().slice(0, 10);
  const key = ITEMS_PREFIX + date;
  const rec = JSON.parse((await kv.get(key)) || "null") || { date, shadow: {}, tv: {}, hours: {} };
  const at = new Date(now).toISOString();
  for (const i of items) {
    if (rec.shadow[i.id] || Object.keys(rec.shadow).length >= MAX_DAY_SHADOW) continue;
    rec.shadow[i.id] = { s: i.source, t: clipText(i.title, 200), u: clipText(i.url, 300), p: i.published_at ?? null, f: at };
  }
  for (const a of tv) {
    if (!a.title) continue;
    const id = fnv(a.url || a.title.toLowerCase());
    if (rec.tv[id] || Object.keys(rec.tv).length >= MAX_DAY_TV) continue;
    rec.tv[id] = { t: clipText(a.title, 200), u: clipText(a.url, 300), p: a.published_at ?? null, f: at };
  }
  const hour = at.slice(11, 13);
  rec.hours[hour] = { tv_status: typeof tvStatus === "string" ? tvStatus.slice(0, 40) : null, tv: tv.length, shadow: items.length };
  await kv.put(key, JSON.stringify(rec), { expirationTtl: 14 * 86_400 });
}

const HIGH_IMPACT = /\b(fomc|fed (rate|decision|chair)|powell|rate (cut|hike|decision)|cpi|inflation|nfp|non-?farm|payrolls?|jobless|pce|gdp|ecb|boj|tariffs?)\b/i;
const pct = (list, q) => { if (!list.length) return null; const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))] * 10) / 10; };
/**
 * Pure: a stored time as epoch milliseconds, or NaN. The shadow's times are ISO strings, but TradingView's
 * `published_at` is stored as it came, epoch seconds (a number, or digits in a string), so a bare number below 1e12
 * is seconds and anything larger milliseconds.
 */
export function timeMs(value) {
  let n;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    const text = value.trim();
    if (!/^\d+(?:\.\d+)?$/.test(text)) return Date.parse(text);
    n = Number(text);
  } else return NaN;
  return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : NaN;
}
const isoOrNull = (value) => { const t = timeMs(value); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const minutes = (a, b) => (timeMs(a) - timeMs(b)) / 60_000;

/**
 * Pure: one side's stored headlines over `days`, each once. A headline still in a feed after 00:00 UTC is stored again
 * under the new day with a later first-seen time, so the record with the earliest first-seen wins (ties: the older
 * day). Each comes back with its publication time as ISO and the day it was first seen.
 */
function uniqueAcrossDays(days, side) {
  const byId = new Map();
  for (const d of days) {
    for (const [id, x] of Object.entries(d.items?.[side] ?? {})) {
      if (!x || typeof x !== "object") continue;
      const seen = timeMs(x.f), f = Number.isFinite(seen) ? seen : Infinity;
      const prev = byId.get(id);
      if (prev && f >= prev.f) continue;
      byId.set(id, { f, date: d.date, x: { ...x, p: isoOrNull(x.p) } });
    }
  }
  return [...byId.values()];
}
const script = (title) => { const letters = String(title).replace(/[^\p{L}]/gu, ""); if (!letters) return "unknown"; const latin = letters.replace(/[^\p{Script=Latin}]/gu, "").length; return latin / letters.length >= 0.7 ? "latin" : "other"; };

/**
 * Pure: the comparison report over `days` (each { date, items: news:shadow:items, totals: news:shadow:day }). A
 * shadow and a TradingView headline are the same story when their addresses match or their titles have a
 * similarity of at least 0.8, within six hours. Latency is first seen less published, per source; `lead` is
 * TradingView's first-seen less the shadow's for the same story (positive: the shadow saw it first). Each headline
 * counts once over the window, with its earliest first-seen (`uniqueAcrossDays`), and TradingView's epoch-second
 * publication times are read as such (`timeMs`). A day's `shadow` and `tv` are the headlines first seen that day.
 */
export function shadowReport(days, { threshold = 0.8, now = Date.now() } = {}) {
  const shadowAll = [], tvAll = [], perDay = [], sources = {};
  let dupes = 0, hoursTvPulled = 0, hoursTotal = 0;
  const shadowUnique = uniqueAcrossDays(days, "shadow"), tvUnique = uniqueAcrossDays(days, "tv");
  shadowAll.push(...shadowUnique.map((e) => e.x)); tvAll.push(...tvUnique.map((e) => e.x));
  for (const d of days) {
    const sh = shadowUnique.filter((e) => e.date === d.date), tv = tvUnique.filter((e) => e.date === d.date);
    const hours = Object.values(d.items?.hours ?? {});
    hoursTotal += hours.length; hoursTvPulled += hours.filter((h) => h.tv_status === "ok" || h.tv > 0).length;
    dupes += Number(d.totals?.dupes) || 0;
    for (const [id, s] of Object.entries(d.totals?.sources ?? {})) {
      const a = sources[id] || { ok_runs: 0, failed_runs: 0, skipped_runs: 0, rate_limited: 0, timeouts: 0, items: 0, relevant: 0, ms_total: 0 };
      for (const k of Object.keys(a)) a[k] += Number(s[k]) || 0;
      sources[id] = a;
    }
    perDay.push({ date: d.date, shadow: sh.length, tv: tv.length, tv_hours_pulled: hours.filter((h) => h.tv_status === "ok" || h.tv > 0).length, hours: hours.length });
  }
  const pairs = [];
  const matchedTv = new Set();
  for (const s of shadowAll) {
    let best = null;
    tvAll.forEach((t, k) => {
      if (Math.abs(minutes(t.p ?? t.f, s.p ?? s.f)) > 360) return;
      const score = (s.u && t.u && s.u === t.u) ? 1 : similarity(s.t, t.t);
      if (score >= threshold && (!best || score > best.score)) best = { score, t, k };
    });
    if (best) { pairs.push({ s, t: best.t }); matchedTv.add(best.k); }
  }
  const latency = (list) => list.map((x) => minutes(x.f, x.p)).filter((m) => Number.isFinite(m) && m >= 0 && m < 48 * 60);
  const bySource = {};
  for (const s of shadowAll) (bySource[s.s] ||= []).push(s);
  const leads = pairs.map((p) => minutes(p.t.f, p.s.f)).filter(Number.isFinite);
  const impact = (list) => list.filter((x) => HIGH_IMPACT.test(x.t));
  const shadowOnlyImpact = impact(shadowAll.filter((s) => !pairs.some((p) => p.s === s)));
  const tvOnlyImpact = impact(tvAll.filter((_, k) => !matchedTv.has(k)));
  const mix = (list) => list.reduce((m, x) => { const k = script(x.t); m[k] = (m[k] || 0) + 1; return m; }, {});
  return {
    version: "cryptophys.news-shadow-report.v1", at: new Date(now).toISOString(), days: perDay,
    coverage: { shadow_items: shadowAll.length, tv_items: tvAll.length, overlap: pairs.length, shadow_only: shadowAll.length - pairs.length, tv_only: tvAll.length - matchedTv.size, tv_hours_pulled: hoursTvPulled, hours: hoursTotal },
    latency_minutes: {
      tv: { median: pct(latency(tvAll), 0.5), p90: pct(latency(tvAll), 0.9), n: latency(tvAll).length },
      shadow: Object.fromEntries(Object.entries(bySource).map(([id, list]) => [id, { median: pct(latency(list), 0.5), p90: pct(latency(list), 0.9), n: latency(list).length }])),
      lead_shadow_over_tv: { median: pct(leads, 0.5), p90: pct(leads, 0.9), n: leads.length }
    },
    quality: {
      duplicates_dropped: dupes,
      relevance_by_source: Object.fromEntries(Object.entries(sources).map(([id, a]) => [id, a.items ? Math.round((a.relevant / a.items) * 1000) / 1000 : null])),
      script_mix: { shadow: mix(shadowAll), tv: mix(tvAll) }
    },
    high_impact: { tv_only: tvOnlyImpact.slice(0, 30).map((x) => ({ title: x.t, url: x.u, published_at: x.p })), shadow_only: shadowOnlyImpact.slice(0, 30).map((x) => ({ title: x.t, url: x.u, source: x.s, published_at: x.p })) },
    reliability: Object.fromEntries(Object.entries(sources).map(([id, a]) => [id, { ok_runs: a.ok_runs, failed_runs: a.failed_runs, skipped_runs: a.skipped_runs, rate_limited: a.rate_limited, timeouts: a.timeouts, avg_ms: a.ok_runs + a.failed_runs ? Math.round(a.ms_total / (a.ok_runs + a.failed_runs)) : null, unreliable: a.failed_runs + a.skipped_runs > a.ok_runs }]))
  };
}

/**
 * The headlines first seen in the last `hours` (1 to 48) on each side, for the AI Worker's daily comparison
 * (measurement phase B): { shadow: [{ title, source, published_at }], tv: [{ title, published_at }] }, newest first.
 * Never throws.
 */
export async function shadowItemsSince(env, hours = 24, now = Date.now()) {
  const kv = shadowStore(env);
  if (!kv) return { shadow: [], tv: [] };
  const h = Math.max(1, Math.min(48, Number(hours) || 24));
  const since = now - h * HOUR_MS;
  const dates = [...new Set([0, 1, 2].map((d) => new Date(now - d * 86_400_000).toISOString().slice(0, 10)))];
  const shadow = [], tv = [];
  for (const date of dates) {
    let rec = null;
    try { rec = JSON.parse((await kv.get(ITEMS_PREFIX + date)) || "null"); } catch { rec = null; }
    for (const x of Object.values(rec?.shadow ?? {})) if (Date.parse(x.f) >= since) shadow.push({ title: x.t, source: x.s, published_at: x.p, seen: x.f });
    for (const x of Object.values(rec?.tv ?? {})) if (Date.parse(x.f) >= since) tv.push({ title: x.t, published_at: x.p, seen: x.f });
  }
  const newest = (a, b) => Date.parse(b.published_at ?? b.seen) - Date.parse(a.published_at ?? a.seen);
  return { shadow: shadow.sort(newest).slice(0, 200), tv: tv.sort(newest).slice(0, 200) };
}

/** The last `n` UTC days (1 to 14) of shadow items and totals, oldest first. Never throws. */
export async function readShadowDays(env, n = 7, now = Date.now()) {
  const kv = shadowStore(env);
  if (!kv) return [];
  const count = Math.max(1, Math.min(14, Math.floor(Number(n) || 7)));
  const dates = Array.from({ length: count }, (_, k) => new Date(now - (count - 1 - k) * 86_400_000).toISOString().slice(0, 10));
  return Promise.all(dates.map(async (date) => {
    let items = null, totals = null;
    try { items = JSON.parse((await kv.get(ITEMS_PREFIX + date)) || "null"); } catch { items = null; }
    try { totals = JSON.parse((await kv.get(DAY_PREFIX + date)) || "null"); } catch { totals = null; }
    return { date, items, totals };
  }));
}

/** The last shadow run (without its headlines) and today's totals, for /health. Never throws. */
export async function readNewsShadow(env, now = Date.now()) {
  const kv = shadowStore(env);
  if (!kv) return null;
  try {
    const [last, day] = await Promise.all([kv.get(NEWS_SHADOW_LAST_KEY), kv.get(DAY_PREFIX + new Date(now).toISOString().slice(0, 10))]);
    const l = last ? JSON.parse(last) : null;
    if (l) delete l.headlines;
    return { last: l, today: day ? JSON.parse(day) : null };
  } catch {
    return null;
  }
}
