// TV6b (#758; the owner: "lanjutkan migrasi semua, lepas dari tradingview"): the Nexus part of retiring TradingView, now
// that it is retired (FEED_PRIMARY mt5 #703, US10Y_SOURCE fred #698, TvGateway, OAuth and call budgets gone in TV-exit #7
// #714). UI only. The fixtures are real-code answers: test/support/nexus-tv6a-seed.mjs (GET /api/status with the news
// Worker's real /health, GET /api/local-lane), nexus-val1-seed.mjs (the data source card, GET /api/correlations) and
// nexus-tv6b-seed.mjs (GET /api/ohlcv, a stale daily 10-year row; regenerate: node test/support/nexus-tv6b-seed.mjs --write).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES as TV6B_FILES, seedAll as seedTv6b } from "./support/nexus-tv6b-seed.mjs";
import { seedLane, seedStatus } from "./support/nexus-tv6a-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const json = (p) => JSON.parse(read(p));
const F = Object.fromEntries(Object.entries(TV6B_FILES).map(([f, k]) => [k, json(`test/fixtures/nexus-tv6b/${f}`)]));
const STATUS = json("test/fixtures/nexus-tv6a/status.json"), LANE = json("test/fixtures/nexus-tv6a/local-lane.json");
const CORR_FRED = json("test/fixtures/nexus-val1/correlations-fred.json"), CORR_TV = json("test/fixtures/nexus-val1/correlations-tradingview.json");
const FEED_MT5 = json("test/fixtures/nexus-val1/feed-mt5.json");
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: {
      contents: [
        'export { healthItems } from "./src/lib/health";',
        'export { PullAdapterView, us10yCell, us10yModeOf } from "./src/pages/Status";',
        'export { CorrelationsView } from "./src/pages/Correlations";',
        'export { FeedFallbackView } from "./src/components/FeedFallbackCard";',
        'export { CHART_FEED_LABEL, chartFeedCaption } from "./src/lib/chartFeed";',
        'export { cadenceOf, dailyHint } from "./src/lib/correlations";',
        'export { render, TV6A_VIEWS, TV6B_VIEWS, VAL1_VIEWS, TV6A_NOW } from "./scripts/render-entry";'
      ].join("\n"),
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const clean = (h) => assert.doesNotMatch(h, /\bNaN\b|\bundefined\b|\[object Object\]/);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(n) ? [p] : []; });
}

/** The fields the retired quota panel and the OAuth and budget rows read. */
const RETIRED_FIELDS = ["oauth_authorized", "provider_calls", "provider_daily_limit", "chart_reserve", "provider_cooldown_until", "provider_cooldown_reason", "account_budget"];

test("TV6B-1 the fixtures are the seed's answers from the real code, byte for byte", async () => {
  const all = JSON.parse(JSON.stringify(await seedTv6b()));
  for (const [file, k] of Object.entries(TV6B_FILES)) assert.equal(read(`test/fixtures/nexus-tv6b/${file}`), JSON.stringify(all[k], null, 2) + "\n", file);
});

test("TV6B-2 what the retired panel's and rows' reads return on main: no quota, OAuth or budget field", async () => {
  // GET /api/status relays the news Worker's /health as ingestion_worker (src/index.ts); since TV-exit #7 it has none of them.
  const status = JSON.parse(JSON.stringify(await seedStatus()));
  for (const f of RETIRED_FIELDS) assert.ok(!(f in status.ingestion_worker), `/api/status ingestion_worker.${f}`);
  assert.equal(status.ingestion_worker.news_source, "rss");
  // GET /api/local-lane (market-data-ingestion/src/diagnostics.mjs) has no `budget` and no `gateway_configured`.
  const lane = await seedLane();
  assert.ok(!("budget" in lane) && !("gateway_configured" in lane), "no TradingView budget in /api/local-lane");
  assert.doesNotMatch(read("market-data-ingestion/src/diagnostics.mjs"), /budget/);
  // The OAuth routes answer 410 retired.
  assert.match(read("fundamental-news-ingestion/src/index.mjs"), /TradingView MCP OAuth is retired \(TV-exit #7\)\." \}, 410\)/);
});

test("TV6B-3 the quota panel and the OAuth and budget rows are gone, and their fields are no longer read", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const items = u.healthItems(STATUS, LANE, u.TV6A_NOW);
  assert.deepEqual(items.map((i) => i.key), ["ai", "news", "lane", "pull", "bars"], "the other rows, untouched");
  assert.ok(!items.some((i) => /TradingView|OAuth|budget|calls today/i.test(`${i.label} ${i.detail}`)));
  // An older body that still carried the fields changes nothing: they are not read.
  const legacyStatus = { ...STATUS, ingestion_worker: { ...STATUS.ingestion_worker, oauth_authorized: false, provider_calls: { today: { total: 499 } }, provider_daily_limit: 500 } };
  const legacyLane = { ...LANE, budget: { used: 479, daily: 480 } };
  assert.deepEqual(u.healthItems(legacyStatus, legacyLane, u.TV6A_NOW), items);
  const h = u.render(({ d }) => u.PullAdapterView({ lane: d }), legacyLane);
  clean(h);
  assert.doesNotMatch(h, /calls today|479|480|TradingView/);
  assert.match(text(h), /^Pull adapter · xauusd-tradingview-pull-adapter Last refresh: ok/);
  // No UI source reads a retired field, the lane's budget or renders the panel.
  for (const f of walk(join(UI, "src"))) {
    const s = readFileSync(f, "utf8");
    for (const k of RETIRED_FIELDS) assert.ok(!s.includes(k), `${f}: ${k}`);
    assert.doesNotMatch(s, /\.budget\b|budget\?\./, f);
    assert.doesNotMatch(s, /TvQuota|TV_QUOTA_HINT|"TradingView quota"|calls today/, f);
  }
  // The System status page's reads: the shared health (/api/status, /api/local-lane) and /api/correlations for the
  // 10-year mode; no quota read of its own.
  const status = src("pages/Status.tsx");
  assert.deepEqual([...status.matchAll(/get\("([^"]+)"\)/g)].map((m) => m[1]), ["/api/correlations"]);
  assert.deepEqual([...src("lib/health.ts").matchAll(/get\("([^"]+)"\)/g)].map((m) => m[1]), ["/api/status", "/api/local-lane"]);
  // N2: the News sources panel moved to Fundamental › News › Sources; System status keeps a link to it.
  assert.match(status, /<Overview \/>\n\s+<ModelRouterCard \/>\n\s+<PriorityQueue \/>\n\s+<PullAdapter \/>\n\s+\{\/\* N2: [^\n]+\*\/\}\n\s+<p className="text-\[12px\] text-muted">News sources: <a href="\/#\/news\/sources"/);
  assert.match(src("pages/News.tsx"), /const shadow = status\?\.ingestion_worker\?\.news_shadow \?\? null;\n\s+return shadow\?\.last \? <NewsSourcesView shadow=\{shadow\} poll=\{poll\} \/>/);
});

test("TV6B-4 the War Room chart caption names the broker feed (MT5) from /api/ohlcv's sources; the attribution stays", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.CHART_FEED_LABEL, "Broker feed (MT5) closed bars");
  assert.equal(u.chartFeedCaption(F.ohlcvMt5), "Broker feed (MT5) closed bars · H1");
  assert.equal(u.chartFeedCaption(F.ohlcvMixed), "Broker feed (MT5) closed bars · H1 · 8 older TradingView bars kept as history");
  assert.equal(u.chartFeedCaption(F.ohlcvRetained), "12 older TradingView bars kept as history · H1 · no broker feed (MT5) bar yet");
  // The counts are the server's (chart-reader.mjs `sources`), not a guess.
  assert.deepEqual([F.ohlcvMixed.sources, F.ohlcvMixed.candles.filter((c) => c.src === "mt5").length], [{ mt5: 4, tradingview: 8 }, 4]);
  for (const x of [null, undefined, {}, { timeframe: 7 }, { sources: null }, { sources: { mt5: "x", tradingview: NaN } }]) {
    const c = u.chartFeedCaption(x);
    assert.match(c, /^Broker feed \(MT5\) closed bars · /, JSON.stringify(x));
    assert.doesNotMatch(c, /NaN|undefined|object/);
  }
  const pc = src("components/PriceChart.tsx");
  assert.match(pc, /basis: chartFeedCaption\(d\), closed/);
  assert.match(pc, /`\$\{head\.basis \?\? `\$\{CHART_FEED_LABEL\} · …`\} · feed scale`/);
  assert.match(pc, /<ChartCredit \/>/, "Charts by TradingView: the lightweight-charts licence");
  assert.doesNotMatch(pc, /`MT5 closed bars ·|TradingView closed bars|TradingView OANDA/);
  for (const n of ["Tv6bChartCaptionMt5", "Tv6bChartCaptionMixed"]) {
    const v = u.TV6B_VIEWS.find((x) => x.name === n);
    const h = u.render(v.View, v.fixture);
    assert.match(h, /<a href="https:\/\/www\.tradingview\.com\/" target="_blank" rel="noopener noreferrer"[^>]*>Charts by TradingView<\/a>/, n);
  }
});

test("TV6B-5 the data source card is titled \"Data source\", VAL1's states kept", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h = u.render(({ d }) => u.FeedFallbackView({ state: d.fallback, feed: d.engine.feed }), FEED_MT5);
  clean(h);
  assert.match(text(h), /^Data source Broker MT5 \(primary\) i Fallback switch: ON/);
  assert.ok(h.includes('data-feed-mode="primary"'));
  assert.doesNotMatch(h, /MT5 fallback<|TradingView/);
  assert.doesNotMatch(src("components/FeedFallbackCard.tsx"), /Data source · MT5 fallback|While TradingView is down/);
});

test("TV6B-6 the 10-year yield is labelled daily · FRED in the Correlations table, stale only on the server's fresh false", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const us10y = (c) => c.assets.find((a) => a.id === "us10y");
  // The server's daily row: 1D, FRED, fresh at 19:00 UTC though its close was 22 hours before (the daily rule, not 4h).
  assert.deepEqual([us10y(CORR_FRED).timeframe, us10y(CORR_FRED).source, us10y(CORR_FRED).fresh, us10y(CORR_FRED).last_close_time], ["1D", "fred", true, "2026-11-30T21:00:00.000Z"]);
  const fresh = u.cadenceOf(us10y(CORR_FRED));
  assert.deepEqual([fresh.words, fresh.stale, fresh.unit], ["daily · FRED", false, "business days"]);
  assert.match(fresh.hint, /^Daily, from FRED \(DGS10\) and the US Treasury par curve\./);
  assert.match(fresh.hint, /over 20 and 60 business days, not of 4h returns/);
  const stale = u.cadenceOf(us10y(F.corrStale));
  assert.deepEqual([stale.words, stale.stale], ["daily · Treasury", true]);
  assert.equal(u.cadenceOf({ timeframe: "1D" }).words, "daily · FRED / Treasury");
  assert.equal(u.cadenceOf({ timeframe: "1D", fresh: undefined }).stale, false, "no fresh field: never called stale");
  for (const x of [null, {}, us10y(CORR_TV), CORR_FRED.assets.find((a) => a.id === "dxy")]) assert.equal(u.cadenceOf(x), null);
  const row = (h, name) => [...h.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) => m[1]).find((r) => r.includes(name));
  const hf = u.render(({ d }) => u.CorrelationsView({ v: d }), CORR_FRED);
  clean(hf);
  assert.match(text(row(hf, "US 10-year yield")), /^US 10-year yield US10Y daily · FRED i 4\.060% 11-30 — \+1 bp 0 bp /);
  assert.doesNotMatch(row(hf, "US 10-year yield"), />stale</);
  assert.ok(hf.includes(`title="${u.dailyHint(us10y(CORR_FRED)).replace(/'/g, "&#x27;")}"`));
  const hs = u.render(({ d }) => u.CorrelationsView({ v: d }), F.corrStale);
  clean(hs);
  assert.match(text(row(hs, "US 10-year yield")), /daily · Treasury i stale/);
  // The rollback mode's 4h row and every other row keep the 4h table's words.
  const ht = u.render(({ d }) => u.CorrelationsView({ v: d }), CORR_TV);
  clean(ht);
  assert.doesNotMatch(ht, /daily ·|business days|>stale</);
});

test("TV6B-7 the 10-year rows of System status make no live TradingView claim in the rollback mode", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const lane = { ...LANE, series: [...LANE.series, { series: "US10Y|1D", role: "context", latest_close_time: "2026-11-30T21:00:00.000Z", candle_count: 22 }] };
  const h = u.render(({ d }) => u.PullAdapterView({ lane: d, us10y: "tradingview" }), lane);
  clean(h);
  assert.doesNotMatch(text(h), /from TradingView/);
  assert.match(text(h), /TVC:US10Y\|4h \S+ no new bars i /);
});

/**
 * The sweep: every "TradingView" in the UI source must be one of these, and none may say a live input comes from it.
 *   - the lightweight-charts licence's attribution ("Charts by TradingView", its URL);
 *   - history: older bars kept, retained, retired, from before the exit, no new bars, never or no live source;
 *   - indicators.ts: the EMA's comparison with TradingView's own calculation (not a data input).
 * Series ids and Worker names (OANDA:XAUUSD, TVC:DXY, xauusd-tradingview-pull-adapter) are not matched (no "TradingView").
 */
// N1-C (owner 2026-12-05: "header tickernya live aja dari TVC trading view widget, seperti di cta"): TradingView's own
// quote widget in the header, a display-only frame with its attribution (lib/tvWidget.ts, components/TvQuote.tsx).
const ALLOWED = [/Charts by TradingView/, /TRADINGVIEW_URL/, /quote(s)? by TradingView|TradingView's (own )?(quote )?widget|TradingView's embed script|TradingView's attribution|TradingView's widget host|TradingView's own index series|TradingView's mark|TradingView's script|no TradingView script|TradingView's quote|display-only, TradingView's/, /kept as history|older|retained|retired|from before|no new bars|old TradingView pull|never TradingView|no live TradingView/, /may differ from TradingView's$/];
const LIVE_CLAIMS = [/(?<!differ )from TradingView(?!'s older)/, /via TradingView/, /\(TradingView\b/, /TradingView (closed )?bars(?! kept)/, /TradingView quota|TradingView MCP|TradingView \(OANDA\)|TradingView expected back/, /While TradingView is down/];

test("TV6B-8 the wording sweep: no UI source line or rendered view claims a live input from TradingView", { skip: NO_UI_DEPS }, async () => {
  const lines = walk(join(UI, "src")).flatMap((f) => readFileSync(f, "utf8").split("\n").map((l, i) => ({ at: `${f.slice(UI.length)}:${i + 1}`, l }))).filter((x) => /TradingView/.test(x.l));
  assert.deepEqual(lines.filter((x) => !ALLOWED.some((r) => r.test(x.l))).map((x) => x.at), [], "unexplained TradingView");
  assert.deepEqual(lines.filter((x) => LIVE_CLAIMS.some((r) => r.test(x.l))).map((x) => x.at), [], "a live TradingView claim");
  // The attribution and the canonical ids stay.
  assert.ok(src("components/ui.tsx").includes(">Charts by TradingView</a>"));
  assert.ok(src("lib/health.ts").includes('s.series === "OANDA:XAUUSD|1m"'));
  assert.ok(src("lib/names.ts").includes('"xauusd-tradingview-pull-adapter"'));
  // Rendered: the TV-exit views' visible text. The legacy card shows the server's own cause words (src/feed.mjs, under
  // FEED_PRIMARY tradingview only), so that one view is exempt.
  const u = await ui();
  for (const v of [...u.TV6A_VIEWS, ...u.TV6B_VIEWS, ...u.VAL1_VIEWS]) {
    if (v.name === "Val1FeedTradingview") continue;
    const t = text(u.render(v.View, v.fixture));
    for (const m of t.matchAll(/[^.·]*TradingView[^.·]*/g)) {
      assert.ok(ALLOWED.some((r) => r.test(m[0])) && !LIVE_CLAIMS.some((r) => r.test(m[0])), `${v.name}: "${m[0].trim()}"`);
    }
  }
});

test("TV6B-9 the render check registers the TV6b views", () => {
  const entry = read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx");
  for (const n of ["Tv6bStatusTiles", "Tv6bPullAdapterNoBudget", "Tv6bChartCaptionMt5", "Tv6bChartCaptionMixed", "Tv6bChartCaptionRetained", "Tv6bDataSource", "Tv6bCorrelationsDaily", "Tv6bCorrelationsStale", "Tv6bCorrelations4h"]) assert.ok(entry.includes(`name: "${n}"`), n);
  assert.match(entry, /\.\.\.PM_VIEWS,\n  \.\.\.TV6B_VIEWS,\n/);
});
