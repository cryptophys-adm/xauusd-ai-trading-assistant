export const NEWS_LOOKBACK_MS = 60 * 60 * 1000;

const PUBLISHED_FIELDS = ["published_at", "publishedAt", "published", "pubDate", "published_date", "publishedDate", "datetime", "date", "time"];
const URL_FIELDS = ["url", "link", "canonical_url", "canonicalUrl"];
const ID_FIELDS = ["id", "uuid", "article_id", "articleId"];
const TITLE_FIELDS = ["title", "headline"];

function parsePublishedAt(article) {
  for (const field of PUBLISHED_FIELDS) {
    const value = article?.[field];
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      const parsed = value < 1e12 ? value * 1000 : value;
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function normalizeUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    url.hash = "";
    const queryEntries = [];
    url.searchParams.forEach((itemValue, key) => {
      if (!/^(utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) queryEntries.push([key, itemValue]);
    });
    queryEntries.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    url.hostname = url.hostname.toLowerCase();
    url.search = new URLSearchParams(queryEntries).toString();
    return url.toString().replace(/\/$/, "");
  } catch {
    return value.trim().toLowerCase().replace(/#.*$/, "");
  }
}

function articleIdentity(article, publishedAt) {
  for (const field of URL_FIELDS) {
    const normalized = normalizeUrl(article[field]);
    if (normalized) return "url:" + normalized;
  }
  for (const field of ID_FIELDS) {
    const value = article[field];
    if (typeof value === "string" || typeof value === "number") {
      const normalized = String(value).trim();
      if (normalized) return "id:" + normalized;
    }
  }
  for (const field of TITLE_FIELDS) {
    const value = article[field];
    if (typeof value === "string" && value.trim()) {
      return "title:" + value.trim().toLowerCase().replace(/\s+/g, " ") + ":" + publishedAt;
    }
  }
  return "content:" + JSON.stringify(article);
}

/**
 * Fail-closed news gate: only timestamped articles published in the preceding
 * hour are retained, and duplicates are removed before they reach Workers AI.
 * Missing or unparseable publication timestamps are not treated as fresh.
 * TV-exit #4 (2026-11-28): an article from the publishers' feeds carries `first_seen_at`, the time the news Worker
 * first saw it. The feeds publish 43 to 99 minutes late (median), so for those the hour is counted from first-seen;
 * the news Worker already left out what was published more than 6 hours before its first sighting (news-sources.mjs
 * rssArticles). `by: "published"` (TX-fix1, News Daily's 24-hour window) counts every article by its publication time,
 * so an item first seen late does not stay in the day's window for about 48 hours after it was published.
 */
export function filterRecentUniqueArticles(articles, now = Date.now(), maxAgeMs = NEWS_LOOKBACK_MS, { by = "first_seen" } = {}) {
  if (!Array.isArray(articles)) return [];
  const seen = new Set();
  const result = [];
  for (const article of articles) {
    if (!article || typeof article !== "object" || Array.isArray(article)) continue;
    const publishedAt = parsePublishedAt(article);
    const firstSeen = typeof article.first_seen_at === "string" ? Date.parse(article.first_seen_at) : NaN;
    const windowAt = by !== "published" && Number.isFinite(firstSeen) ? firstSeen : publishedAt;
    if (publishedAt === null || windowAt > now || now - windowAt > maxAgeMs) continue;
    const identity = articleIdentity(article, publishedAt);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(article);
  }
  return result;
}
