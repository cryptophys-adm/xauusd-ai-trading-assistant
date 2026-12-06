// NEWS_GEOPOLITICS_MODE (owner 2026-12-05: "pastikan geo politic juga menjadi issue related"; the orchestrator's review:
// code default off, wrangler "record", the owner flips it). off and record leave everything the engine reads as it was
// (the hour's articles, News Daily's tags and TLDR input, readNewsDaily); record shows the geopolitical headlines on Nexus
// only; on makes them news, with the News Analyst's geopolitics rule.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resetThreadSchemaCacheForTests } from "../src/agent-threads.mjs";
import { runNewsDaily, readNewsDaily, newsDeskEvidence } from "../src/news-daily.mjs";
import {
  NEWS_GEOPOLITICS_MODES, GEOPOLITICS, GEOPOLITICS_RULE, newsGeopoliticsModeOf, splitGeopolitics, isGeopoliticsOnly, withGeopoliticsForDisplay, hourArticles
} from "../src/news-geopolitics.mjs";
import { runNewsShadow, RSS_LAST_KEY } from "../fundamental-news-ingestion/src/news-sources.mjs";
import { filterRecentUniqueArticles } from "../src/news-filter.mjs";

const NOW = Date.parse("2026-11-06T01:06:00.000Z");
const H = 3600_000;
const sec = (hoursAgo) => Math.floor((NOW - hoursAgo * H) / 1000);
const art = (n, hoursAgo, symbols, title = `Headline number ${n} about gold and the dollar`) => ({ id: `n${n}`, title, summary: "", url: `https://news.example/n${n}`, source: "a", published_at: sec(hoursAgo), symbols });
const GOLD = art(1, 0.5, ["OANDA:XAUUSD"]);
const MIXED = art(3, 1.5, ["OANDA:XAUUSD", GEOPOLITICS], "Headline number 3: gold jumps after missile strikes");
const GEO_ONLY = art(5, 2.5, [GEOPOLITICS], "Headline number 5: missile strikes hit the capital overnight");
const DOLLAR = art(2, 3, ["TVC:DXY"]);

test("the mode: off by default and for anything unknown", () => {
  assert.deepEqual(NEWS_GEOPOLITICS_MODES, ["off", "record", "on"]);
  assert.deepEqual([undefined, "", "x", "RECORD", " on "].map((v) => newsGeopoliticsModeOf({ NEWS_GEOPOLITICS_MODE: v })), ["off", "off", "off", "record", "on"]);
  assert.equal(newsGeopoliticsModeOf(null), "off");
});

test("the hour's split: off and record store the same articles (no geopolitics-only, the tag dropped); record keeps the tagged beside; on keeps all", () => {
  const hour = [GOLD, MIXED, GEO_ONLY, DOLLAR];
  const off = splitGeopolitics(hour, "off"), rec = splitGeopolitics(hour, "record"), on = splitGeopolitics(hour, "on");
  assert.deepEqual(off.engine, rec.engine, "record's articles are off's");
  assert.deepEqual(off.engine.map((a) => [a.id, a.symbols]), [["n1", ["OANDA:XAUUSD"]], ["n3", ["OANDA:XAUUSD"]], ["n2", ["TVC:DXY"]]]);
  assert.equal(off.engine[0], GOLD, "an untagged article is the same object");
  assert.deepEqual([off.geopolitics, rec.geopolitics.map((a) => a.id)], [[], ["n3", "n5"]]);
  assert.equal(on.engine.length, 4);
  assert.deepEqual(on.geopolitics, []);
  // With nothing tagged (the news Worker off), every mode is the input itself.
  const plain = [GOLD, DOLLAR];
  for (const m of ["off", "record", "on"]) assert.deepEqual(splitGeopolitics(plain, m), { engine: plain, geopolitics: [] }, m);
  assert.deepEqual(splitGeopolitics(null, "record"), { engine: [], geopolitics: [] });
  assert.equal(isGeopoliticsOnly({ symbols: [] }), false);
  assert.equal(isGeopoliticsOnly({ symbols: [GEOPOLITICS] }), true);
});

test("Nexus' display merge: the mixed headline marked, the geopolitical-only one added untagged; nothing else changes", () => {
  const items = [{ title: "Gold up", url: "https://x/1", published_at: "2026-11-06T00:30:00.000Z", symbols: ["OANDA:XAUUSD"], bias: "BULLISH", why: "w" }];
  assert.equal(withGeopoliticsForDisplay(items, []), items);
  assert.equal(withGeopoliticsForDisplay(items, undefined), items);
  const out = withGeopoliticsForDisplay(items, [
    { title: "Gold up", url: "https://x/1", published_at: "2026-11-06T00:30:00.000Z", symbols: ["OANDA:XAUUSD", GEOPOLITICS] },
    { title: "Missiles", url: "https://x/2", published_at: "2026-11-06T00:50:00.000Z", symbols: [GEOPOLITICS] }
  ]);
  assert.deepEqual(out, [
    { title: "Missiles", url: "https://x/2", published_at: "2026-11-06T00:50:00.000Z", symbols: [GEOPOLITICS], bias: null, why: null },
    { title: "Gold up", url: "https://x/1", published_at: "2026-11-06T00:30:00.000Z", symbols: ["OANDA:XAUUSD", GEOPOLITICS], bias: "BULLISH", why: "w" }
  ]);
});

// ---- News Daily over stored hours (the hourly rows as the AI Worker stores them under each mode)
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE news_analyses (id INTEGER PRIMARY KEY AUTOINCREMENT, analysis_key TEXT, fetched_at TEXT, analyzed_at TEXT, article_count INTEGER, evidence_json TEXT)`);
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args.map((v) => (v === undefined ? null : v))),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
const kvStore = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, String(v)); } }; };
function fakeAI() {
  const calls = [];
  return {
    calls,
    run: async (model, request) => {
      calls.push(JSON.stringify(request.messages));
      const user = request.messages[1].content;
      let content;
      if (/Write the TLDR/.test(request.messages[0].content + user)) content = { stance: "BULLISH", confidence: 0.6, summary: "Gold leaned higher over the day.", reasons: ["Softer dollar."] };
      else {
        const items = JSON.parse(user.slice(user.lastIndexOf("HEADLINES:") + "HEADLINES:".length).trim());
        content = { items: items.map((it) => ({ n: it.n, bias: "BULLISH", why: "Supports gold." })) };
      }
      return { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 30 } };
    }
  };
}
/** The day's rows as the hourly ingest stores them under `mode` (src/index.ts fetchNews: splitGeopolitics). */
function envFor(mode) {
  const db = fakeD1();
  for (const [hoursAgo, hour] of [[1, [GOLD, MIXED]], [3, [GEO_ONLY, DOLLAR]]]) {
    const { engine, geopolitics } = splitGeopolitics(hour, mode);
    db.raw.prepare("INSERT INTO news_analyses (analysis_key, analyzed_at, article_count, evidence_json) VALUES (?, ?, ?, ?)")
      .run(`k${hoursAgo}`, new Date(NOW - hoursAgo * H).toISOString(), engine.length, JSON.stringify({ articles: engine, ...(geopolitics.length ? { geopolitics } : {}) }));
  }
  const ai = fakeAI();
  return { ai, env: { DB: db, AI: ai, SIGNAL_CACHE: kvStore(), NEWS_DAILY_ENABLED: "true", NEWS_DAILY_MAX_CALLS_PER_HOUR: "6", ...(mode ? { NEWS_GEOPOLITICS_MODE: mode } : {}) } };
}
const fixedClock = () => NOW;

test.beforeEach(() => resetThreadSchemaCacheForTests());

test("record: News Daily's model input (tags and TLDR) is byte-identical to off; the engine's reads are identical; Nexus sees the headlines", async () => {
  const off = envFor(undefined), rec = envFor("record");
  const r0 = await runNewsDaily(off.env, { now: NOW, clock: fixedClock });
  resetThreadSchemaCacheForTests(); // the schema cache is per process; the second database needs its own tables
  const r1 = await runNewsDaily(rec.env, { now: NOW, clock: fixedClock });
  assert.equal(r0.status, "complete");
  assert.deepEqual(r1, r0);
  assert.ok(off.ai.calls.length >= 2, "tags and TLDR");
  assert.deepEqual(rec.ai.calls, off.ai.calls, "every model request, byte for byte");
  for (const c of off.ai.calls) assert.ok(!c.includes("Geopolitical risk is gold news") && !c.includes(GEOPOLITICS) && !c.includes("missile strikes hit the capital"));
  // What the engine's readers read (strategy-engine, war-room, macro-room, public-warroom: readNewsDaily; the desks:
  // newsDeskEvidence) is the same under both.
  assert.deepEqual(await readNewsDaily(rec.env.DB), await readNewsDaily(off.env.DB));
  assert.deepEqual(await newsDeskEvidence(rec.env.DB), await newsDeskEvidence(off.env.DB));
  // Nexus' read (GET /api/news/daily): under record the headlines are there, tagged, the geopolitical-only one unbiased.
  const shown = (await readNewsDaily(rec.env.DB, { geopoliticsForDisplay: true })).items;
  assert.deepEqual(shown.map((i) => [i.title.slice(0, 18), i.symbols, i.bias]), [
    ["Headline number 1 ", ["OANDA:XAUUSD"], "BULLISH"],
    ["Headline number 3:", ["OANDA:XAUUSD", GEOPOLITICS], "BULLISH"],
    ["Headline number 5:", [GEOPOLITICS], null],
    ["Headline number 2 ", ["TVC:DXY"], "BULLISH"]
  ]);
  const offShown = (await readNewsDaily(off.env.DB, { geopoliticsForDisplay: true })).items;
  assert.deepEqual(offShown, (await readNewsDaily(off.env.DB)).items, "off: nothing to show");
  assert.deepEqual((await readNewsDaily(rec.env.DB, { geopoliticsForDisplay: true })).counts, (await readNewsDaily(off.env.DB)).counts, "the counts are the engine's");
});

test("on: geopolitical headlines are news (tagged, in the TLDR) and the News Analyst reads the geopolitics rule", async () => {
  const on = envFor("on");
  const r = await runNewsDaily(on.env, { now: NOW, clock: fixedClock });
  assert.equal(r.status, "complete");
  assert.equal(r.items, 4, "the geopolitical-only headline is one of the day's");
  assert.ok(on.ai.calls.every((c) => c.includes(JSON.stringify(GEOPOLITICS_RULE).slice(1, -1))), "every request carries the rule");
  assert.ok(on.ai.calls.some((c) => c.includes("missile strikes hit the capital")));
  const d = await readNewsDaily(on.env.DB);
  assert.equal(d.counts.bullish, 4);
  assert.ok(d.items.some((i) => i.symbols.includes(GEOPOLITICS) && i.bias === "BULLISH"));
});

// ---- End to end (the orchestrator's review of #879): the news Worker's record output, through the hourly ingest's
// hourArticles, into News Daily: every model request equals off's, byte for byte, even when geopolitical headlines are
// newer than the market ones and the market list is full.

class MemKV { constructor() { this.map = new Map(); } async get(k) { return this.map.has(k) ? this.map.get(k) : null; } async put(k, v) { this.map.set(k, v); } }
const W = ["amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "harbor", "island", "jasper", "kestrel", "lagoon", "meadow", "nectar", "orchid", "prairie", "quartz", "raven", "summit", "tundra", "umber", "valley", "willow", "xenon", "yarrow", "zephyr", "alder", "basalt", "canyon", "dune", "estuary", "falcon", "glacier", "heron", "iris", "juniper", "kelp", "lichen", "marsh", "nimbus", "onyx", "pebble", "quill", "reef", "sable"];
const u3 = (k) => `${W[k % W.length]} ${W[(k * 7 + 3) % W.length]} ${W[(k * 11 + 5) % W.length]}`;
function feedAt(t) {
  const item = (title, url, minsAgo) => `<item><title>${title}</title><link>${url}</link><pubDate>${new Date(t - minsAgo * 60_000).toUTCString()}</pubDate></item>`;
  return `<rss><channel>${[
    ...Array.from({ length: 20 }, (_, k) => item(`Missile strikes ${u3(k + 20)} region`, `https://a.example/g${k}`, 1 + k)),
    ...Array.from({ length: 5 }, (_, k) => item(`Gold air strikes ${u3(k + 40)} zone`, `https://a.example/x${k}`, 22 + k)),
    ...Array.from({ length: 40 }, (_, k) => item(`Gold ${u3(k)} bullion`, `https://a.example/m${k}`, 30 + k))
  ].join("")}</channel></rss>`;
}

/** One news-Worker run at `t` under `mode`, its pull, the AI Worker's hour (hourArticles), stored as fetchNews stores it. */
async function pipeline(mode) {
  const t = NOW - 30 * 60_000;
  const kv = new MemKV();
  await runNewsShadow({ OAUTH_STORE: kv, NEWS_SOURCE: "rss", ...(mode ? { NEWS_GEOPOLITICS_MODE: mode } : {}) }, { now: t, fetcher: async () => new Response(feedAt(t)), sources: [{ id: "a", kind: "rss", url: "https://a.example/rss" }] });
  const pull = JSON.parse(await kv.get(RSS_LAST_KEY));
  const hour = hourArticles(pull.articles, pull.geopolitics, mode ?? "off", t, filterRecentUniqueArticles);
  const db = fakeD1();
  db.raw.prepare("INSERT INTO news_analyses (analysis_key, analyzed_at, article_count, evidence_json) VALUES (?, ?, ?, ?)")
    .run("k", new Date(t).toISOString(), hour.engine.length, JSON.stringify({ articles: hour.engine, ...(hour.geopolitics.length ? { geopolitics: hour.geopolitics } : {}) }));
  const ai = fakeAI();
  return { hour, ai, env: { DB: db, AI: ai, SIGNAL_CACHE: kvStore(), NEWS_DAILY_ENABLED: "true", NEWS_DAILY_MAX_CALLS_PER_HOUR: "6", ...(mode ? { NEWS_GEOPOLITICS_MODE: mode } : {}) } };
}

test("end to end, record against off: the news Worker's pull, the stored hour and every News Daily model request are off's", async () => {
  const off = await pipeline(undefined);
  resetThreadSchemaCacheForTests();
  const rec = await pipeline("record");
  assert.ok(off.hour.engine.length >= 30, "a full market list");
  assert.deepEqual(rec.hour.engine, off.hour.engine, "the hour's articles");
  assert.ok(rec.hour.geopolitics.length > 0 && off.hour.geopolitics.length === 0, "record keeps the geopolitical list beside");
  resetThreadSchemaCacheForTests();
  const r0 = await runNewsDaily(off.env, { now: NOW, clock: fixedClock });
  resetThreadSchemaCacheForTests();
  const r1 = await runNewsDaily(rec.env, { now: NOW, clock: fixedClock });
  assert.equal(r0.status, "complete");
  assert.deepEqual(r1, r0);
  assert.deepEqual(rec.ai.calls, off.ai.calls, "every model request, byte for byte");
  assert.deepEqual(await newsDeskEvidence(rec.env.DB), await newsDeskEvidence(off.env.DB));
  const shown = (await readNewsDaily(rec.env.DB, { geopoliticsForDisplay: true })).items;
  assert.ok(shown.some((i) => i.symbols.includes(GEOPOLITICS) && i.bias === null), "Nexus shows the geopolitical headlines");
});
