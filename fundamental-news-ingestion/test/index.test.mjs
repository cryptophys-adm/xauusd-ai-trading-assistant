import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { runNewsPull, NEWS_LAST_PULL_KEY, internals } from "../src/index.mjs";
import { RSS_LAST_KEY } from "../src/news-sources.mjs";

function createKV() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      return {
        keys: [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true
      };
    }
  };
}

function createEnv(overrides = {}) {
  return {
    INGEST_SECRET: "ingest-secret",
    NEWS_SHADOW: createKV(),
    TV_HEALTH_CACHE_SECONDS: "0",
    ...overrides
  };
}

test("TV-exit #7: OAuth endpoints return 410 Gone immediately and TvGateway is absent from worker entrypoint", async () => {
  const env = createEnv();
  const start = await worker.fetch(new Request("https://news.example.com/oauth/start?foo=bar"), env, { waitUntil() {} });
  assert.equal(start.status, 410);
  assert.equal((await start.json()).error, "retired");

  const cb = await worker.fetch(new Request("https://news.example.com/oauth/callback?code=abc"), env, { waitUntil() {} });
  assert.equal(cb.status, 410);
  assert.equal((await cb.json()).error, "retired");

  const workerSrc = readFileSync(new URL("../src/worker.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(workerSrc, /class TvGateway|economicCalendar|gatewayStatus|goldHistory/);
  assert.match(workerSrc, /class NewsIngestionService/);
});

test("health reports RSS/GDELT news ingestion shape without retired OAuth or TradingView gateway fields", async () => {
  const env = createEnv({ DEPLOY_COMMIT: "abcdef1234567890", DEPLOYED_AT: "2026-11-29T10:00:00Z" });
  const res = await worker.fetch(new Request("https://news.example.com/health"), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.worker, "xauusd-fundamental-news-ingestion");
  assert.equal(body.role, "news-ingestion");
  assert.equal(body.provider, "RSS/GDELT");
  assert.equal(body.news_source, "rss");
  assert.equal(body.news_store, "news_shadow");
  assert.equal(body.ingest_auth_configured, true);
  assert.equal(body.commit, "abcdef123456");
  assert.equal(body.deployed_at, "2026-11-29T10:00:00Z");
  assert.deepEqual(body.services, { news: { transport: "http+cron", endpoints: ["POST /pull"], cron: "4 * * * *" } });
  for (const retired of ["oauth_configured", "oauth_authorized", "oauth_redirect_uri_configured", "oauth_client_id_configured", "oauth_store_configured", "ohlcv_gateway", "provider_cooldown_until", "provider_cooldown_reason", "provider_calls", "provider_daily_limit", "chart_reserve", "account_budget"]) {
    assert.equal(Object.hasOwn(body, retired), false, `retired health field ${retired} must be absent`);
  }
});

test("POST /pull requires bearer auth and serves fresh RSS articles once per consumer", async () => {
  const unconf = await worker.fetch(new Request("https://news.example.com/pull", { method: "POST" }), createEnv({ INGEST_SECRET: "" }), { waitUntil() {} });
  assert.equal(unconf.status, 503);

  const env = createEnv();
  const unauth = await worker.fetch(new Request("https://news.example.com/pull", { method: "POST", headers: { authorization: "Bearer wrong" } }), env, { waitUntil() {} });
  assert.equal(unauth.status, 401);

  const nowIso = new Date().toISOString();
  await env.NEWS_SHADOW.put(RSS_LAST_KEY, JSON.stringify({
    at: nowIso,
    articles: [{ title: "Gold steady ahead of US CPI", url: "https://example.com/gold-cpi", source: "Example", published_at: nowIso, symbols: ["OANDA:XAUUSD"] }]
  }));

  const first = await worker.fetch(new Request("https://news.example.com/pull", { method: "POST", headers: { authorization: "Bearer ingest-secret" } }), env, { waitUntil() {} });
  assert.equal(first.status, 200);
  const body1 = await first.json();
  assert.equal(body1.provider, "RSS/GDELT");
  assert.equal(body1.count, 1);
  assert.equal(body1.articles[0].title, "Gold steady ahead of US CPI");

  const second = await runNewsPull(env, { waitUntil() {} });
  assert.equal(second.rpc_http_status, 200);
  assert.equal(second.count, 0);
  assert.equal(second.duplicate_count, 1);
});

test("POST /pull marks stale RSS runs cleanly", async () => {
  const env = createEnv();
  const staleAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  await env.NEWS_SHADOW.put(RSS_LAST_KEY, JSON.stringify({ at: staleAt, articles: [{ title: "Old", url: "https://example.com/old", published_at: staleAt, symbols: ["OANDA:XAUUSD"] }] }));
  const res = await runNewsPull(env, { waitUntil() {} });
  assert.equal(res.rpc_http_status, 200);
  assert.equal(res.count, 0);
  assert.equal(res.reason, "rss_run_stale");
});

test("scheduled cron runs RSS/GDELT ingestion and writes summary to NEWS_SHADOW", async () => {
  const env = createEnv();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(`<?xml version="1.0"?><rss><channel><item><title>Gold rises as Treasury yields dip</title><link>https://example.com/1</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`, {
    status: 200,
    headers: { "content-type": "application/rss+xml" }
  });
  try {
    const log = console.log;
    console.log = () => {};
    try {
      await worker.scheduled({}, env, { waitUntil() {} });
    } finally {
      console.log = log;
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  const summary = JSON.parse(await env.NEWS_SHADOW.get(NEWS_LAST_PULL_KEY));
  assert.equal(summary.news_source, "rss");
  assert.equal(summary.provider, "RSS/GDELT");
  assert.ok(summary.article_count >= 1);

  const report = await worker.fetch(new Request("https://news.example.com/shadow/report?days=1"), env, { waitUntil() {} });
  assert.equal(report.status, 200);
  const notFound = await worker.fetch(new Request("https://news.example.com/unknown"), env, { waitUntil() {} });
  assert.equal(notFound.status, 404);
  assert.deepEqual((await notFound.json()).endpoints, ["GET /health", "GET /shadow/report", "POST /pull"]);
  assert.equal(typeof internals.dedupeArticles, "function");
});

test("POST /pull, NEWS_GEOPOLITICS_MODE record: the geopolitical list is served beside the articles, consumed by its own key", async () => {
  const env = createEnv();
  const nowIso = new Date().toISOString();
  const gold = { title: "Gold steady ahead of US CPI", url: "https://example.com/gold-cpi", source: "Example", published_at: nowIso, symbols: ["OANDA:XAUUSD"] };
  const geo = { title: "Missile strikes hit the capital overnight", url: "https://example.com/strikes", source: "Example", published_at: nowIso, symbols: ["GEOPOLITICS"] };
  await env.NEWS_SHADOW.put(RSS_LAST_KEY, JSON.stringify({ at: nowIso, articles: [gold], geopolitics: [geo] }));
  const pull = () => worker.fetch(new Request("https://news.example.com/pull", { method: "POST", headers: { authorization: "Bearer ingest-secret" } }), env, { waitUntil() {} });
  const body = await (await pull()).json();
  assert.deepEqual(body.articles.map((a) => a.title), [gold.title], "the articles are the market list only");
  assert.deepEqual(body.geopolitics.map((a) => a.title), [geo.title]);
  assert.equal(body.count, 1, "the count is the articles'");
  const again = await (await pull()).json();
  assert.equal(again.count, 0);
  assert.equal("geopolitics" in again, false, "each list is consumed once, by its own key");
  // Without a geopolitical list (off), the body has no such field.
  const env2 = createEnv();
  await env2.NEWS_SHADOW.put(RSS_LAST_KEY, JSON.stringify({ at: nowIso, articles: [gold] }));
  const plain = await (await worker.fetch(new Request("https://news.example.com/pull", { method: "POST", headers: { authorization: "Bearer ingest-secret" } }), env2, { waitUntil() {} })).json();
  assert.equal("geopolitics" in plain, false);
});
