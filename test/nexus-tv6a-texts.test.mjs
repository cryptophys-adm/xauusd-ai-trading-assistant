// TV6a (the owner 2026-11-28: "lanjutkan migrasi semua, lepas dari tradingview"; the orchestrator's TV6a/TV6b split): the
// Nexus texts and panels after TV-exit #3 (USDT from CoinMarketCap), #4 (news from the publishers' feeds and GDELT), #5
// (calendar values from the MQL5 calendar) and #6 (#696, the alerts after the TV exit). UI only. The fixtures are the seed's
// answers over the real code (test/support/nexus-tv6a-seed.mjs; regenerate: node test/support/nexus-tv6a-seed.mjs --write).
// The chart and the 10-year yield still come from TradingView until TV-exit #2 flips (TV6b): their words stay.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FILES, NOW, WEEK, seedAll } from "./support/nexus-tv6a-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const F = Object.fromEntries(Object.entries(FILES).map(([f, k]) => [k, JSON.parse(read(`test/fixtures/nexus-tv6a/${f}`))]));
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
      contents: 'export { healthItems, newsProvider } from "./src/lib/health"; export * from "./src/lib/healthAlerts"; export * from "./src/pages/Status"; export { CalendarView, MT5_ACTUAL_HINT, NO_VALUE_HINT } from "./src/pages/Calendar"; export { PriorityQueueView } from "./src/components/PriorityQueue"; export { render, mr1Poll, TV6A_VIEWS, TV6A_NOW } from "./scripts/render-entry";',
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const clean = (h) => assert.doesNotMatch(h, /\bNaN\b|\bundefined\b|\[object Object\]/);

test("TV6A-1 the fixtures are the seed's answers over the real code on this branch, byte for byte", async () => {
  const log = console.log; console.log = () => {};
  let seed;
  try { seed = await seedAll(); } finally { console.log = log; }
  for (const [file, key] of Object.entries(FILES)) assert.deepEqual(F[key], JSON.parse(JSON.stringify(seed[key])), `${file}: regenerate with \`node test/support/nexus-tv6a-seed.mjs --write\``);
  // What the brief's facts rest on, as the code gives them.
  assert.equal(F.status.ingestion_worker.provider, "RSS/GDELT");
  assert.equal(F.status.ingestion_worker.news_source, "rss");
  assert.equal(F.status.ingestion_worker.news_store, "news_shadow");
  assert.equal(F.status.ingestion_worker.news_shadow.last.tv_recent, 0, "the feeds' run has no TradingView side");
  assert.equal(F.calendar.actual_source, "mt5");
  assert.equal(F.calendar.source, "ForexFactory weekly export; released values from the broker terminal's MQL5 calendar");
  // TX-fix1: Personal Income alerts too (Core PCE's value at the same 13:30 minute no longer counts as its own).
  assert.deepEqual(F.alerts.open.map((a) => a.kind).sort(), ["calendar_value_missing", "calendar_value_missing", "usdt_series_stale", "war_room_stale"]);
});

test("TV6A-2 the News Worker row names the provider from /health as it is, and \"—\" when /health has none", { skip: NO_UI_DEPS }, async () => {
  const { healthItems, newsProvider } = await ui();
  const row = (status) => healthItems(status, null, NOW).find((i) => i.key === "news");
  assert.match(row(F.status).detail, /^provider RSS\/GDELT · last hourly pull ok /);
  const without = { ...F.status, ingestion_worker: { ...F.status.ingestion_worker } };
  delete without.ingestion_worker.provider;
  assert.match(row(without).detail, /^provider — · last hourly pull ok /);
  for (const p of [null, "", "  ", 42, { name: "x" }]) assert.equal(newsProvider({ provider: p }), "—", JSON.stringify(p));
  assert.equal(newsProvider({ provider: "TradingView MCP" }), "TradingView MCP", "an older news Worker: shown as it names itself");
  assert.equal(newsProvider(null), "—");
  // TV6b: the retired OAuth row is removed; status rows are ai, news, lane.
  assert.deepEqual(healthItems(F.status, null, NOW).map((i) => i.key), ["ai", "news", "lane"]);
  assert.ok(!/TradingView MCP/.test(src("lib/health.ts").match(/key: "news"[^\n]*/)[0]), "no hard-coded provider on the news row");
});

test("TV6A-3 the news sources panel has no TradingView side: title, hint, counts and columns", { skip: NO_UI_DEPS }, async () => {
  const { NewsSourcesView, NEWS_SOURCES_HINT, render } = await ui();
  const h = render(({ d }) => NewsSourcesView({ shadow: d }), F.status.ingestion_worker.news_shadow);
  clean(h);
  const t = text(h);
  assert.match(t, /^News sources /);
  assert.ok(h.includes(NEWS_SOURCES_HINT.replace(/'/g, "&#x27;")));
  assert.match(t, /Last hour \(12-01 18:04 UTC\): 5 headlines about gold, oil or the dollar · today 1 runs, 5 headlines/);
  assert.doesNotMatch(h, /TradingView|\(shadow\)|the same story|headlines here|shared|earlier here|later here/);
  const head = h.match(/<thead>(.*?)<\/thead>/)[1];
  assert.deepEqual([...head.matchAll(/<th>(.*?)<\/th>/g)].map((m) => m[1]), ["Source", "Status", "Items", "About gold, oil or the dollar", "Last hour", "Today ok / failed / skipped"]);
  const status = src("pages/Status.tsx");
  for (const k of ["tv_recent", "overlap", "lead_minutes", "News sources (shadow)", "beside TradingView"]) assert.ok(!status.includes(k), k);
  assert.equal(render(({ d }) => NewsSourcesView({ shadow: d }), null), "", "nothing before the first run");
});

// Owner 2026-12-08 (option A on the gdelt read): GDELT's HTTP 429 is an external rate limit on Cloudflare's shared
// egress, not a fault of ours: muted, labelled, out of the "working" count; a working source is never relabelled.
test("TV6A-3b gdelt failing reads \"external rate limit\", muted and out of the working count; ok, it counts as any source", { skip: NO_UI_DEPS }, async () => {
  const { NewsSourcesView, EXTERNAL_LIMITS, render } = await ui();
  assert.ok(EXTERNAL_LIMITS.gdelt);
  const shadow = F.status.ingestion_worker.news_shadow;
  const h = render(({ d }) => NewsSourcesView({ shadow: d }), shadow);
  assert.ok(h.includes("7 / 8 working, 1 externally limited"));
  assert.match(h, /<td class="text-muted" title="GDELT limits requests[^"]*">external rate limit \(HTTP 429\)<\/td>/);
  assert.match(h, /class="text-fault"[^>]*>HTTP 503</, "fxstreet's own failure stays a fault");
  const backoff = { ...shadow, last: { ...shadow.last, sources: { ...shadow.last.sources, gdelt: { ok: false, status: null, skipped: "backoff", consecutive_failures: 4 } } } };
  assert.ok(render(({ d }) => NewsSourcesView({ shadow: d }), backoff).includes("external rate limit (asked every 6th hour)"));
  const fine = { ...shadow, last: { ...shadow.last, sources: { ...shadow.last.sources, gdelt: { ok: true, status: 200, items: 3 } } } };
  const hf = render(({ d }) => NewsSourcesView({ shadow: d }), fine);
  assert.ok(hf.includes("8 / 9 working") && !hf.includes("externally limited") && !hf.includes("external rate limit"));
});

test("TV6A-4 usdt_series_stale and calendar_value_missing are late amber, never fault, however many; war_room_stale stays fault", { skip: NO_UI_DEPS }, async () => {
  const { alertTone, alertLabel, PriorityQueueView, render } = await ui();
  assert.equal(alertTone("usdt_series_stale"), "late");
  assert.equal(alertTone("calendar_value_missing"), "late");
  assert.equal(alertTone("war_room_stale"), "fault");
  // VAL1b: without a severity field the fallback is the server's FAULT_ALERT_KINDS (pinned by VAL1B-4), so
  // market_data_stale and limit_fail_closed are faults; every other kind stays late.
  for (const k of ["market_data_stale", "limit_fail_closed"]) assert.equal(alertTone(k), "fault", k);
  for (const k of ["market_data_fallback", "dxy_anchor_stale", "input_mismatch", null, undefined, 7]) assert.equal(alertTone(k), "late", String(k));
  assert.equal(alertLabel("usdt_series_stale"), "USDT series stale");
  assert.equal(alertLabel("calendar_value_missing"), "Calendar value missing");
  assert.equal(alertLabel("war_room_stale"), null);
  assert.equal(alertLabel("toString"), null);
  // Many: a calendar_value_missing per event from #696's own calendarValueIssues (JOLTs and Personal Income with no stored
  // value; ISM is a known gap since #9 and is skipped), plus the stale USDT series, over a week of releases.
  const { calendarValueIssues } = await import("../src/health-alerts.mjs");
  const { d1 } = await import("./fixtures/mode-shadow.mjs");
  const { resetEconSchemaCacheForTests, upsertReleases } = await import("../src/econ-releases.mjs");
  resetEconSchemaCacheForTests();
  const db = d1();
  await upsertReleases(db, [{ title: "CPI m/m", time: "2026-11-01T00:00:00.000Z", currency: "USD", actual: 0.2 }]);
  const events = Array.from({ length: 30 }, (_, i) => ({ title: ["ISM Manufacturing PMI", "JOLTS Job Openings", "Personal Income m/m"][i % 3], currency: "USD", impact: "High", time: new Date(NOW - (4 + i * 0.5) * 3_600_000).toISOString() }));
  const issues = await calendarValueIssues({ DB: db }, events, NOW);
  assert.ok(issues.length >= 20, `${issues.length} alerts`);
  const open = [...F.alerts.open.filter((a) => a.kind === "usdt_series_stale"), ...issues.map((x) => ({ alert_key: x.key, kind: x.kind, status: "open", subject: x.subject, opened_at: new Date(NOW).toISOString(), resolved_at: null, reported: null }))];
  const h = render(({ d }) => PriorityQueueView({ data: d }), { open, resolved_24h: [] });
  clean(h);
  assert.equal([...h.matchAll(/data-tone="late"/g)].length, open.length);
  assert.ok(!h.includes('data-tone="fault"'), "no fault among them");
  assert.ok(!h.includes("bg-fault"), "no red dot");
  assert.equal([...h.matchAll(/>Calendar value missing</g)].length, issues.length);
  // The seed's queue: the War Room's fault beside them.
  const q = render(({ d }) => PriorityQueueView({ data: d }), F.alerts);
  assert.match(q, /data-kind="war_room_stale" data-tone="fault"/);
  assert.match(q, /data-kind="usdt_series_stale" data-tone="late"/);
  assert.equal([...q.matchAll(/data-kind="calendar_value_missing" data-tone="late"/g)].length, 2); // JOLTs and Personal Income (TX-fix1: its own value only); ISM is a known gap since #9 (CALENDAR_KNOWN_GAPS)
  assert.match(text(q), /Resolved in the last 24 hours \(1\)/);
  // Null-safe: rows without kind, subject or key.
  clean(render(({ d }) => PriorityQueueView({ data: d }), { open: [null, {}, { kind: 3 }], resolved_24h: [null] }));
});

test("TV6A-5 the calendar names the released values' source in a quiet mono chip with its ⓘ, and a missing value stays empty", { skip: NO_UI_DEPS }, async () => {
  const { CalendarView, MT5_ACTUAL_HINT, NO_VALUE_HINT, mr1Poll, render } = await ui();
  const cal = (v) => render(({ d }) => CalendarView({ v: d, poll: mr1Poll({ data: d }), now: NOW }), v);
  const h = cal(F.calendar);
  clean(h);
  assert.ok(h.includes('<span class="mono rounded-sm border border-white/10 px-1 text-[10px] leading-4 text-slate-400">mt5</span>'));
  assert.ok(h.includes(`title="${MT5_ACTUAL_HINT.replace(/'/g, "&#x27;")}"`));
  assert.equal(MT5_ACTUAL_HINT, "Released value from the broker terminal's MQL5 calendar.");
  assert.doesNotMatch(h, /TradingView|TV-exit|#9/);
  // The table: Core PCE's MQL5 value; ISM, JOLTs and Personal Income released without one (the neutral ⓘ only).
  const rows = [...h.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) => m[1]).filter((r) => r.includes("<td"));
  const cell = (title) => { const r = rows.find((x) => x.includes(`<td>${title}</td>`)); return r.split("<td")[6]; };
  assert.match(cell("Core PCE Price Index m/m"), /^ class="mono">0\.3<\/td>/);
  for (const t of ["ISM Manufacturing PMI", "JOLTS Job Openings", "Personal Income m/m"]) assert.ok(cell(t).includes(`title="${NO_VALUE_HINT}"`), t);
  assert.match(cell("ADP Non-Farm Employment Change"), /^ class="mono"><\/td>/, "upcoming: empty, no ⓘ");
  // Another source shows as the route names it, its ⓘ the route's own text; none: no chip.
  const other = cal({ ...F.calendar, actual_source: "tradingview", source: "ForexFactory weekly export; released values from elsewhere" });
  assert.ok(other.includes(">tradingview</span>") && other.includes('title="ForexFactory weekly export; released values from elsewhere"'));
  const none = cal({ ...F.calendar, actual_source: undefined });
  assert.ok(!none.includes(MT5_ACTUAL_HINT.replace(/'/g, "&#x27;")) && !none.includes(">mt5<"));
  // Titles as the route gives them (an MQL5-only series keeps its " MQL5" suffix).
  const mql5 = cal({ ...F.calendar, events: [{ ...WEEK[1], title: "Core PCE Price Index m/m MQL5" }] });
  assert.ok(mql5.includes("<td>Core PCE Price Index m/m MQL5</td>"));
});

test("TV6A-6 the USDT series is labelled CoinMarketCap and US10Y|1D FRED / Treasury, never TradingView; USDT bars carry volume null", { skip: NO_UI_DEPS }, async () => {
  const { PullAdapterView, USDT_SOURCE_HINT, US10Y_SOURCE_HINT, render } = await ui();
  const lane = { ...F.lane, series: [...F.lane.series, { series: "US10Y|1D", role: "external", latest_close_time: "2026-12-01T00:00:00Z", candle_count: 30 }] };
  const h = render(({ d }) => PullAdapterView({ lane: d }), lane);
  clean(h);
  const row = [...h.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => m[1]).find((r) => r.includes("CRYPTOCAP:USDT|4h"));
  assert.match(text(row), /^CRYPTOCAP:USDT\|4h external from CoinMarketCap i /);
  assert.ok(row.includes(`title="${USDT_SOURCE_HINT}"`));
  assert.doesNotMatch(h, /TradingView/);
  const us10y = [...h.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => m[1]).find((r) => r.includes("US10Y|1D"));
  assert.match(text(us10y), /^US10Y\|1D external from FRED \/ Treasury i /);
  assert.ok(us10y.includes(`title="${US10Y_SOURCE_HINT}"`));
  // No Nexus view renders a USDT bar's volume: the series' volume stays null and is never read as 0.
  for (const f of walk(join(UI, "src"))) assert.doesNotMatch(readFileSync(f, "utf8"), /USDT[^\n]*volume|volume[^\n]*USDT/i, f);
});

function walk(dir) {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(n) ? [p] : []; });
}

test("TV6A-7 the TV6b wording sweep: no Nexus UI text claims TradingView as a live data source; library attribution and canonical ids stay", () => {
  const lines = walk(join(UI, "src")).flatMap((f) => readFileSync(f, "utf8").split("\n").map((l, i) => ({ f: f.slice(UI.length), i: i + 1, l }))).filter((x) => /TradingView/.test(x.l));
  const words = (l) => l.replace(/\w+\.news\b|\bnews_\w+|\/api\/news\S*/g, "");
  const wrong = lines.filter((x) => /\bnews\b|calendar|USDT|CRYPTOCAP/i.test(words(x.l)) && !/no longer|not TradingView|never TradingView|no TradingView side|names TradingView as its source/i.test(x.l));
  assert.deepEqual(wrong.map((x) => `${x.f}:${x.i}`), []);
  for (const gone of ["the news and the bars stop", "News sources (shadow)", "beside TradingView's news", "on TradingView, ", "TradingView MCP OAuth", "TradingView MCP budget", "TradingView quota", "TradingView closed bars", "TradingView (OANDA)", "TradingView expected back"]) {
    assert.ok(!lines.some((x) => x.l.includes(gone)), gone);
  }
  // Library attribution (Lightweight Charts Apache 2.0) and canonical data/Worker ids stay untouched.
  assert.ok(src("components/ui.tsx").includes(">Charts by TradingView</a>"));
  // TV6b (#758): the caption names the broker feed (lib/chartFeed.ts CHART_FEED_LABEL).
  assert.match(src("components/PriceChart.tsx"), /\$\{head\.basis \?\? `\$\{CHART_FEED_LABEL\} · …`\} · feed scale/);
  // VAL1: the card's words moved to lib/feedMode.ts (feedCardOf), by the decision's feed label.
  assert.match(src("lib/feedMode.ts"), /: "Broker MT5 \(primary\)",/);
  assert.ok(src("lib/health.ts").includes('s.series === "OANDA:XAUUSD|1m"'));
  assert.ok(src("lib/names.ts").includes('"xauusd-tradingview-pull-adapter"'));
});

test("TV6B-8 the retired TradingView quota panel is removed and US10Y|1D FRED/Treasury hint is exported", () => {
  const status = src("pages/Status.tsx");
  assert.ok(!status.includes("TvQuota"), "TvQuota removed");
  assert.ok(!status.includes("TV_QUOTA_HINT"), "TV_QUOTA_HINT removed");
  assert.match(status, /export const US10Y_SERIES = "US10Y\|1D";/);
  assert.match(status, /export const US10Y_SOURCE_HINT = "Daily US 10-year yield from FRED \(DGS10\) and the US Treasury par curve\.";/);
});

test("TV6A-9 the render check registers a view for each changed panel", () => {
  const entry = read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx");
  for (const n of ["Tv6aHealthTiles", "Tv6aHealthTilesNoProvider", "Tv6aNewsSources", "Tv6aPullAdapter", "Tv6aCalendar", "Tv6aCalendarAll", "Tv6aCalendarNoSource", "Tv6aPriorityQueue", "Tv6aPriorityQueueEmpty"]) assert.ok(entry.includes(`name: "${n}"`), n);
  assert.ok(!entry.includes('name: "Tv6aTvQuota"'), "Tv6aTvQuota removed in TV6b");
  assert.match(entry, /\.\.\.MR1_VIEWS,\n  \.\.\.TV6A_VIEWS,\n/);
});

test("TV6A-10 the deploy smoke step: every /api/health/alerts row carries the server's severity (TX-fix1, #700)", async () => {
  const wf = read(".github/workflows/deploy-nexus-dashboard.yml");
  const at = wf.indexOf("- name: Smoke test the health alerts' severity");
  assert.ok(at > wf.indexOf("- name: Smoke test the Model router card's route"), "after the other smoke steps");
  const step = wf.slice(at, wf.indexOf("NODE\n", wf.indexOf("node --input-type=module", at)) + 5);
  assert.match(step, /https:\/\/nexus\.cryptophys\.work\/api\/health\/alerts/);
  assert.match(step, /isAccessLogin\(bare\)/, "the Access redirect without the token");
  assert.match(step, /headers: token\.headers/, "under the CI token");
  assert.match(step, /no-store/);
  assert.match(step, /\[\.\.\.body\.open, \.\.\.body\.resolved_24h\]/, "open and resolved rows");
  assert.match(step, /row\?\.severity !== want/);
  assert.doesNotMatch(step, /row\??\.subject/, "never logs a subject");
  // The step's fault list is the server's own.
  const { FAULT_ALERT_KINDS } = await import("../src/health-alerts.mjs");
  const listed = JSON.parse(step.match(/const FAULT_KINDS = (\[[^\]]*\]);/)[1]);
  assert.deepEqual([...listed].sort(), [...FAULT_ALERT_KINDS].sort());
});

test("TV6A-11 (TV6b) a labelled row's label takes the row's tone: red on a fault row, amber on a late one", { skip: NO_UI_DEPS }, async () => {
  const { PriorityQueueView, render } = await ui();
  const row = (kind, severity) => ({ alert_key: `${kind}:x`, kind, severity, status: "open", subject: `${kind} subject`, opened_at: "2026-12-01T18:00:00.000Z", resolved_at: null, reported: null });
  // calendar_value_missing carries a label; the server's severity decides the tone, and the label follows it.
  const h = render(({ d }) => PriorityQueueView({ data: d }), { open: [row("calendar_value_missing", "fault"), row("usdt_series_stale", "late")], resolved_24h: [] });
  assert.match(h, /data-kind="calendar_value_missing" data-tone="fault"[\s\S]*?<span class="mb-0\.5 block text-\[10\.5px\] text-fault">Calendar value missing<\/span>/);
  assert.match(h, /data-kind="usdt_series_stale" data-tone="late"[\s\S]*?<span class="mb-0\.5 block text-\[10\.5px\] text-late">USDT series stale<\/span>/);
});
