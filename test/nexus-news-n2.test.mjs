// N2, Fundamental › News (#/news; the doc "Nexus navigation: canonical menu, groups and tabs", section "New page:
// Fundamental › News"): five tabs over the AI Worker's existing news reads (no new feed, cron or model call). The War
// Room's News tab and System Health's News sources panel moved here; the blackout stays on Economic Calendar.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fx = (n) => JSON.parse(read(`test/fixtures/nexus-n2/${n}.json`));

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/news"; export { TABS } from "./src/lib/tab"; export { NewsTab } from "./src/components/ThreadsPanel"; export { NewsTodayView, HeadlinesView, HourlyView, ShadowView, NewsTabs } from "./src/pages/News"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = (u, View, props) => u.renderToStaticMarkup(u.createElement(View, props));

test("N2-1 the tabs and their routes: #/news is Today, #/news/<tab> each tab, anything else Today", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.NEWS_TABS.map(([k]) => k), ["today", "headlines", "hourly", "shadow", "sources"]);
  assert.equal(u.newsTabOf("#/news"), "today");
  assert.equal(u.newsTabOf("#/news/headlines"), "headlines");
  assert.equal(u.newsTabOf("#news/sources"), "sources");
  for (const h of ["", "#/", "#/news/nope", "#/calendar/headlines", null, undefined]) assert.equal(u.newsTabOf(h), "today", String(h));
  assert.equal(u.newsHref("today"), "/#/news");
  assert.equal(u.newsHref("shadow"), "/#/news/shadow");
});

test("N2-2 the reads are the AI Worker's existing news routes only (no new feed, cron or model call)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual({ ...u.NEWS_READS, analysis: u.NEWS_READS.analysis("news:2026-12-04T13") }, {
    daily: "/api/news/daily", hourly: "/api/news?limit=24", analysis: "/api/news/news%3A2026-12-04T13", shadow: "/api/news/shadow-compare?days=14"
  });
  const page = src("pages/News.tsx");
  assert.deepEqual([...page.matchAll(/get\(([^)]+)\)/g)].map((m) => m[1]).sort(), ["NEWS_READS.analysis(open", "NEWS_READS.daily", "NEWS_READS.daily", "NEWS_READS.hourly", "NEWS_READS.shadow"].sort());
  assert.doesNotMatch(page, /\bpost\(|method: "POST"|fetch\(/, "read-only");
});

test("N2-3 the pure helpers: bias filter, articles by source, model output, percent", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const items = fx("daily").daily.items;
  assert.equal(u.filterHeadlines(items, "all").length, 6);
  assert.deepEqual(u.filterHeadlines(items, "BULLISH").map((i) => i.bias), ["BULLISH", "BULLISH", "BULLISH"]);
  // Owner 2026-12-05 ("pastikan geo politic juga menjadi issue related"): the news Worker's GEOPOLITICS topic tag.
  assert.deepEqual(u.filterHeadlines(items, "geopolitics").map((i) => i.title), ["Missile strikes in the Middle East lift safe-haven demand"]);
  assert.equal(u.isGeopolitical({ symbols: ["OANDA:XAUUSD", "GEOPOLITICS"] }), true);
  assert.equal(u.isGeopolitical({ symbols: ["TVC:DXY"] }), false);
  assert.equal(u.isGeopolitical(null), false);
  assert.deepEqual(u.filterHeadlines(items, "untagged").map((i) => i.title), ["Markets await US jobs report"]);
  assert.deepEqual(u.filterHeadlines([null, 3, { title: 7 }, { title: "x", bias: "BEARISH" }], "all"), [{ title: "x", bias: "BEARISH" }]);
  assert.deepEqual(u.filterHeadlines(undefined, "all"), []);
  const groups = u.bySource(fx("analysis").evidence.articles);
  assert.deepEqual(groups.map(([s, a]) => [s, a.length]), [["rss:fed-watch", 2], ["gdelt", 1]], "the largest source first");
  assert.deepEqual(u.bySource([{ title: "t" }, null, { nope: 1 }]).map(([s, a]) => [s, a.length]), [["unknown", 1]]);
  assert.equal(u.hasModelOutput(fx("analysis")), false, "since AU1 the hourly ingest stores no model output");
  assert.equal(u.hasModelOutput({ reasoner_output: " x " }), true);
  assert.equal(u.hasModelOutput(null), false);
  assert.deepEqual([u.pct(0.666), u.pct(1), u.pct(null), u.pct(NaN), u.pct("0.5")], ["67%", "100%", "—", "—", "—"]);
});

test("N2-4 the views: Today's TLDR without a correction control, headlines filtered, the hourly detail, the shadow rows", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const d = fx("daily").daily;
  const today = html(u, u.NewsTodayView, { d });
  for (const t of ["Today&#x27;s news", "Gold leans bullish", "Central bank buying stays firm", "Gold ▲ +0.8%", "DXY ▼ -0.3%", "USDT mcap —", "never an order", 'href="/#/calendar"', "1 geopolitical"]) assert.ok(today.includes(t), t);
  const geo = html(u, u.HeadlinesView, { d, filter: "geopolitics" });
  for (const t of ["Missile strikes in the Middle East", ">Geopolitics</span>", "Escalation supports gold as a safe haven."]) assert.ok(geo.includes(t), t);
  assert.ok(!geo.includes("Dollar steadies"));
  // Before the news Worker tags anything GEOPOLITICS (NEWS_GEOPOLITICS_MODE off), the filter and badge are harmless.
  const plain = { ...d, items: d.items.filter((i) => !i.symbols.includes("GEOPOLITICS")) };
  assert.ok(html(u, u.HeadlinesView, { d: plain, filter: "geopolitics" }).includes("No geopolitical headline in this window."));
  assert.ok(!html(u, u.NewsTodayView, { d: plain }).includes("geopolitical"), "no badge at 0");
  const bear = html(u, u.HeadlinesView, { d, filter: "BEARISH" });
  assert.ok(bear.includes("Dollar steadies ahead of payrolls"));
  assert.ok(!bear.includes("Fed officials"));
  const all = html(u, u.HeadlinesView, { d });
  assert.ok(!all.includes("javascript:"), "a non-http link is plain text");
  const open = html(u, u.HourlyView, { list: fx("hourly"), open: "news:2026-12-04T13", detail: fx("analysis") });
  for (const t of ["none (ingest only)", "stores its headlines only", "rss:fed-watch · 2", "gdelt · 1"]) assert.ok(open.includes(t), t);
  const sh = html(u, u.ShadowView, { s: fx("shadow") });
  for (const t of ["1 day compared", "no live TradingView headlines (the news no longer reads them: RSS and GDELT)", ">100%<", ">50%<"]) assert.ok(sh.includes(t), t);
  assert.ok(html(u, u.ShadowView, { s: null }).includes("No comparison yet."));
});

test("N2-5 the moves: the route, the menu, System Health's sources link; the War Room keeps its News tab first (owner 2026-12-06)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.match(src("App.tsx"), /import News from "\.\/pages\/News";/);
  assert.match(src("App.tsx"), /\bnews: News[,}]/);
  assert.match(src("components/AppShell.tsx"), /\{ title: "Fundamental", items: \[\n\s+\{ label: "Economic Calendar", href: "\/#\/calendar", key: "calendar", icon: CalendarDays \},\n\s+\{ label: "News", href: "\/#\/news", key: "news", icon: Newspaper \},/ /* NO1 (owner 2026-12-10): the calendar first, then News */);
  // Owner 2026-12-06 ("tab news juga harus tetap ada seperti sebelumnya dengan urutan default: news, 15m, 1h, 4h, D1"):
  // the War Room's tab bar is News | 15m | 1H | 4H | D1 and every page load opens on News.
  assert.deepEqual(u.TABS.map(([k]) => k), ["NEWS", "M15", "H1", "H4", "D1"]);
  const tab = src("lib/tab.tsx");
  assert.match(tab, /createContext<\{ tab: Tab; setTab: \(t: Tab\) => void \}>\(\{ tab: "NEWS"/);
  assert.match(tab, /useState<Tab>\("NEWS"\)/);
  assert.doesNotMatch(tab, /ROOM_TABS/);
  const tp = src("components/ThreadsPanel.tsx");
  assert.match(tp, /\{TABS\.map\(/);
  assert.doesNotMatch(tp, /The news reading moved to|>News ›<|>Open News</, "no stub, no link at the end of the tab bar");
  assert.match(tp, /function useRoomCalls\(\)/, "WR2: the room tabs carry their calls; News stays first");
  // The War Room's News tab: the TLDR, the bias counts, the 24h moves and the whole headline history.
  const d = fx("daily").daily;
  const tabHtml = html(u, u.NewsTab, { d });
  for (const t of ["News conclusion", "Gold leans bullish", "Gold ▲ +0.8%", "6 headlines", "Fed officials signal patience", "Dollar steadies ahead of payrolls", "Markets await US jobs report", "A slower path for real yields supports gold.", "untagged", 'href="/#/news"', "Breakdown"]) assert.ok(tabHtml.includes(t), t);
  assert.equal((tabHtml.match(/class="glass-inner px-3 py-2\.5"/g) ?? []).length, d.items.length, "every headline of the day, one row each");
  const st = src("pages/Status.tsx");
  assert.doesNotMatch(st, /<NewsSources \/>/);
  assert.match(st, /<a href="\/#\/news\/sources"[^>]*>Fundamental › News › Sources<\/a>/);
  assert.match(st, /export function NewsSourcesView\(/, "the panel view stays, rendered by News › Sources");
});

test("N2-6 the AI Worker answers /api/news/shadow-compare as its own route, not as a /api/news/{key} id", () => {
  const idx = read("src/index.ts");
  assert.match(idx, /url\.pathname\.startsWith\("\/api\/news\/"\) && url\.pathname !== "\/api\/news\/daily" && url\.pathname !== "\/api\/news\/shadow-compare"/);
});
