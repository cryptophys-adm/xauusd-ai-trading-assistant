import test from "node:test";
import assert from "node:assert/strict";
import { filterRecentUniqueArticles, NEWS_LOOKBACK_MS } from "../src/news-filter.mjs";

const NOW = Date.parse("2026-11-02T06:00:00.000Z");

test("keeps only timestamped articles from the preceding hour", () => {
  const result = filterRecentUniqueArticles([
    { id: "fresh", title: "Fresh", published_at: "2026-11-02T05:30:00.000Z" },
    { id: "boundary", title: "Boundary", published_at: new Date(NOW - NEWS_LOOKBACK_MS).toISOString() },
    { id: "old", title: "Old", published_at: "2026-11-02T04:59:59.999Z" },
    { id: "future", title: "Future", published_at: "2026-11-02T06:00:01.000Z" },
    { id: "missing", title: "Missing timestamp" },
    { id: "invalid", title: "Invalid timestamp", published_at: "not-a-date" }
  ], NOW);
  assert.deepEqual(result.map(article => article.id), ["fresh", "boundary"]);
});

test("deduplicates URLs after removing tracking query parameters and fragments", () => {
  const result = filterRecentUniqueArticles([
    { title: "A", url: "https://example.com/story?utm_source=feed&id=7#top", published_at: "2026-11-02T05:40:00.000Z" },
    { title: "A copy", url: "https://EXAMPLE.com/story?id=7&utm_medium=social", published_at: "2026-11-02T05:41:00.000Z" }
  ], NOW);
  assert.equal(result.length, 1);
});

test("deduplicates by stable ID when URL is absent", () => {
  const result = filterRecentUniqueArticles([
    { id: "wire-123", title: "Headline A", published_at: "2026-11-02T05:30:00.000Z" },
    { id: "wire-123", title: "Headline B", published_at: "2026-11-02T05:31:00.000Z" }
  ], NOW);
  assert.equal(result.length, 1);
});

test("supports epoch-second publication timestamps", () => {
  const result = filterRecentUniqueArticles([
    { id: "epoch", title: "Epoch timestamp", published_at: (NOW - 10 * 60 * 1000) / 1000 }
  ], NOW);
  assert.equal(result.length, 1);
});

test("returns no articles for non-array input and ignores non-object entries", () => {
  assert.deepEqual(filterRecentUniqueArticles(null, NOW), []);
  assert.deepEqual(filterRecentUniqueArticles(["headline", null, 4], NOW), []);
});

test("TV-exit #4: an article from the feeds counts its hour from first_seen_at, not from its late publication time", () => {
  const result = filterRecentUniqueArticles([
    { id: "rss-late", title: "Gold slips as yields rise", published_at: new Date(NOW - 90 * 60 * 1000).toISOString(), first_seen_at: new Date(NOW - 2 * 60 * 1000).toISOString() },
    { id: "rss-old-seen", title: "Fed minutes", published_at: new Date(NOW - 150 * 60 * 1000).toISOString(), first_seen_at: new Date(NOW - 70 * 60 * 1000).toISOString() },
    { id: "tv-late", title: "Oil steadies", published_at: new Date(NOW - 90 * 60 * 1000).toISOString() }
  ], NOW);
  assert.deepEqual(result.map((a) => a.id), ["rss-late"]);
});

test("TX-fix1: News Daily's 24-hour window counts by publication time, so an item first seen late does not linger", () => {
  const DAY = 24 * 3_600_000;
  const late = { id: "fx-late", title: "USD/CHF Price Forecast", published_at: new Date(NOW - DAY - 30 * 60_000).toISOString(), first_seen_at: new Date(NOW - 60 * 60_000).toISOString() };
  const fresh = { id: "fresh", title: "Gold firms", published_at: new Date(NOW - 3_600_000).toISOString(), first_seen_at: new Date(NOW - 50 * 60_000).toISOString() };
  assert.deepEqual(filterRecentUniqueArticles([late, fresh], NOW, DAY).map((a) => a.id), ["fx-late", "fresh"], "by first-seen (the hourly gate) a day-old item seen an hour ago passes");
  assert.deepEqual(filterRecentUniqueArticles([late, fresh], NOW, DAY, { by: "published" }).map((a) => a.id), ["fresh"], "by publication time it is past the day");
});
