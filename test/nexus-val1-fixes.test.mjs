// VAL1 (the orchestrator 2026-12-01, from validating the PRs merged since 11-28): four Nexus UI fixes. UI only.
//   1. #706 the War Room's data source card: its state from the latest decision's feed label ("mt5" primary, quiet ok;
//      "mt5_executor" degraded, late; anything else #706's card), never "fallback" words or the old back_at under mt5;
//   2. #706 the Status page's 10-year yield rows by US10Y_SOURCE, read from /api/correlations (the lane names no mode);
//   3. #705 the platform's assignee and expiry of a handed-off task, through chainOf into the Archive (masked);
//   4. #732 the AMD panel's HTF & corroboration pillar: "not computed yet" while /api/amd passes no inputs; a reading
//      since #745 passes them (AMD_HTF_INPUTS_PASSED true).
// Fixtures: test/support/nexus-val1-seed.mjs (the data source card, /api/correlations) and nexus-cf2-seed.mjs (the archive)
// over the real code; the AMD fixture is #732's own (test/fixtures/nexus-intel/amd.json).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FILES, seedAll } from "./support/nexus-val1-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const F = Object.fromEntries(Object.entries(FILES).map(([f, k]) => [k, JSON.parse(read(`test/fixtures/nexus-val1/${f}`))]));
const ARCHIVE = JSON.parse(read("test/fixtures/nexus-cf2/archive-active.json"));
const LANE = JSON.parse(read("test/fixtures/nexus-tv6a/local-lane.json"));
const AMD = JSON.parse(read("test/fixtures/nexus-intel/amd.json"));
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
        'export * from "./src/lib/feedMode"; export { FeedFallbackView } from "./src/components/FeedFallbackCard";',
        'export { PullAdapterView, us10yModeOf, us10yCell, US10Y_SOURCE_HINT, US10Y_TV_HINT, US10Y_HISTORY_HINT, US10Y_PAUSED_HINT } from "./src/pages/Status";',
        'export { archiveOf, chainOf, detailOf, platformRefsText, PLATFORM_REFS_HINT } from "./src/lib/councilArchive"; export { ArchiveView, SessionDetailView } from "./src/pages/Councils";',
        'export { AmdView } from "./src/pages/Amd"; export { AMD_HTF_INPUTS_PASSED, AMD_HTF_PILLAR, AMD_HTF_NOT_COMPUTED_HINT, amdPillarComputed } from "./src/lib/intel";',
        'export { render, VIEWS, VAL1_VIEWS, CF2_NOW } from "./scripts/render-entry";'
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
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;

test("VAL1-1 the fixtures are the seed's answers over the real code on this branch, byte for byte", async () => {
  const log = console.log; console.log = () => {};
  let seed;
  try { seed = await seedAll(); } finally { console.log = log; }
  for (const [file, key] of Object.entries(FILES)) assert.deepEqual(F[key], JSON.parse(JSON.stringify(seed[key])), `${file}: regenerate with \`node test/support/nexus-val1-seed.mjs --write\``);
  // What the findings rest on, as the code gives them: under FEED_PRIMARY mt5 the fallback read still says active (since_sec
  // is written in every case); since #739 its cause is the feed bridge's (mt5_primary / mt5_executor, no back_at), and the
  // TradingView path keeps the quota cause and its back_at.
  for (const k of ["feedMt5", "feedMt5Executor", "feedTradingview"]) assert.equal(F[k].fallback.active, true, `${k}: since_sec is written in every case`);
  assert.deepEqual([F.feedMt5.fallback.cause.code, F.feedMt5Executor.fallback.cause.code, F.feedTradingview.fallback.cause.code], ["mt5_primary", "mt5_executor", "quota"]);
  assert.deepEqual([F.feedMt5.fallback.cause.back_at, F.feedMt5Executor.fallback.cause.back_at], [null, null]);
  assert.ok(F.feedTradingview.fallback.cause.back_at, "a back_at from the TradingView quota");
  assert.deepEqual([F.feedMt5.engine.feed, F.feedMt5Executor.engine.feed, F.feedTradingview.engine.feed], ["mt5", "mt5_executor", "mt5_fallback"]);
  // The 10-year yield: the real lane has no mode and no US10Y|1D row; /api/correlations says the mode.
  assert.deepEqual(LANE.series.filter((s) => /US10Y/.test(s.series)).map((s) => s.series), ["TVC:US10Y|4h"]);
  const row = (c) => c.assets.find((a) => a.id === "us10y");
  assert.deepEqual([row(F.corrFred).symbol, row(F.corrFred).timeframe], ["US10Y", "1D"]);
  assert.deepEqual([row(F.corrTradingview).symbol, row(F.corrTradingview).timeframe], ["TVC:US10Y", undefined]);
});

test("VAL1-2 the data source card: mt5 primary is quiet ok with no fallback words and no back_at; mt5_executor is degraded (late); the TradingView path is #706's", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const card = (k) => u.render(({ d }) => u.FeedFallbackView({ state: d.fallback, feed: d.engine.feed }), F[k]);
  // mt5: the mark's since_sec and the quota cause are in the read, and none of it shows.
  const primary = u.feedCardOf(F.feedMt5.fallback, "mt5");
  assert.deepEqual([primary.mode, primary.tone, primary.pulse, primary.line, primary.why], ["primary", "ok", false, "Broker MT5 (primary)", null]);
  const h1 = card("feedMt5");
  clean(h1);
  // TV6b (#758): the title is "Data source" (MT5 is the primary feed, not only the fallback); the states are VAL1's.
  assert.match(text(h1), /^Data source Broker MT5 \(primary\) i Fallback switch: ON · default Broker corpus: last bar 60s ago Switch fallback OFF…$/);
  for (const t of ["since", "Why", "expected back", "recovering", "quota", "animate-"]) assert.ok(!h1.includes(t), `mt5 primary: no "${t}"`);
  assert.ok(h1.includes("bg-ok-fill"), "ok cyan");
  // mt5_executor: degraded, late amber, says why; never the old back_at.
  const exec = u.feedCardOf(F.feedMt5Executor.fallback, "mt5_executor");
  assert.deepEqual([exec.mode, exec.tone, exec.pulse], ["degraded", "late", true]);
  const h2 = card("feedMt5Executor");
  clean(h2);
  assert.match(text(h2), /Broker MT5 \(executor's broker\) i Degraded: the feed bridge is stale; the executor's broker serves the bars\./);
  assert.ok(h2.includes("bg-late-fill") && h2.includes('aria-label="Why the feed is degraded"'));
  assert.ok(!/expected back|since \d|quota/.test(h2), "no back_at, no fallback start");
  // TradingView primary (the fallback, "mt5_fallback"), no label and an unknown one: #706's card, word for word.
  const legacy = "Broker MT5 bars since 17:01 UTC Why: the TradingView quota is used up · primary expected back 00:00 UTC";
  assert.ok(text(card("feedTradingview")).includes(legacy));
  for (const feed of ["tradingview", "mt5_fallback", null, undefined, "oanda", 42]) {
    const c = u.feedCardOf(F.feedTradingview.fallback, feed);
    assert.deepEqual([c.mode, c.tone, c.pulse, c.line, c.why], ["legacy", "late", true, "Broker MT5 bars since 17:01 UTC", "Why: the TradingView quota is used up · primary expected back 00:00 UTC"], String(feed));
  }
  assert.deepEqual(u.feedCardOf({ ...F.feedTradingview.fallback, active: false, cause: null }, null), { mode: "legacy", tone: "ok", pulse: false, line: "Broker MT5 (primary)", hint: null, why: null });
  // Null-safe: no state, a broken one.
  assert.equal(u.feedCardOf(null, null).line, "Broker MT5 (primary)");
  assert.equal(u.feedCardOf({ active: true, active_since: "not a time", cause: { code: "x", text: "t", back_at: "nope" } }, null).line, "Broker MT5 bars since —");
  assert.equal(u.feedLabelOf({ feed: "mt5" }), "mt5");
  assert.equal(u.feedLabelOf({ feed: "mt5_fallback" }), null);
  assert.equal(u.feedLabelOf(null), null);
  // The card reads the label the War Room already polls (the Global Conclusion's engine), no new read.
  const comp = src("components/FeedFallbackCard.tsx");
  assert.match(comp, /const \{ engine \} = useMarket\(\);/);
  assert.match(comp, /feed=\{engine\?\.feed \?\? null\}/);
});

test("VAL1-3 the 10-year yield's rows follow US10Y_SOURCE: no new bars in the rollback mode (TV6b: its TradingView pull is retired), FRED / Treasury under fred, generic without a mode", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.us10yModeOf(F.corrFred), "fred");
  assert.equal(u.us10yModeOf(F.corrTradingview), "tradingview");
  for (const x of [null, {}, { assets: null }, { assets: [{ id: "dxy" }] }, { assets: [{ id: "us10y", symbol: "X" }] }]) assert.equal(u.us10yModeOf(x), null, JSON.stringify(x));
  const lane = { ...LANE, series: [...LANE.series, { series: "US10Y|1D", role: "context", latest_close_time: "2026-11-30T21:00:00.000Z", candle_count: 22 }] };
  const rows = (mode) => {
    const h = u.render(({ d }) => u.PullAdapterView({ lane: d, us10y: mode }), lane);
    clean(h);
    return Object.fromEntries([...h.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => text(m[1])).filter((r) => /US10Y/.test(r)).map((r) => [r.split(" ")[0], r]));
  };
  const tv = rows(u.us10yModeOf(F.corrTradingview));
  // TV6b (#758): TV-exit #7 retired the TradingView pull, so the rollback mode writes no 10-year yield: no row says "from TradingView".
  assert.match(tv["TVC:US10Y|4h"], /^TVC:US10Y\|4h context no new bars i /);
  assert.ok(!Object.values(tv).some((r) => /from TradingView/.test(r)), "no live TradingView claim");
  assert.match(tv["US10Y|1D"], /^US10Y\|1D context not updated i /);
  assert.ok(!Object.values(tv).some((r) => /FRED|Treasury/.test(r)), "no FRED / Treasury under tradingview");
  const fred = rows(u.us10yModeOf(F.corrFred));
  assert.match(fred["US10Y|1D"], /^US10Y\|1D context from FRED \/ Treasury i /);
  assert.match(fred["TVC:US10Y|4h"], /^TVC:US10Y\|4h context history, no new bars i /);
  const none = rows(null);
  assert.match(none["US10Y|1D"], /from FRED \/ Treasury/, "the daily series is built only from FRED and the Treasury");
  assert.match(none["TVC:US10Y|4h"], /^TVC:US10Y\|4h context each new bar /, "no mode: no source claimed");
  // The hints: the rollback mode names TradingView's 4h series as history (no new bars), never FRED.
  assert.match(u.US10Y_TV_HINT, /TVC:US10Y, kept as history/);
  assert.match(u.US10Y_TV_HINT, /no new bars arrive/);
  assert.doesNotMatch(u.US10Y_TV_HINT + u.US10Y_PAUSED_HINT, /FRED|Treasury/);
  // Not hard-coded: the Status page reads the mode from /api/correlations.
  assert.match(src("pages/Status.tsx"), /const corr = usePoll\(\(\) => get\("\/api\/correlations"\), 300_000\);/);
});

test("VAL1-4 #705's assignee and expiry go through chainOf to the Archive and the session detail, quiet mono, UTC · GMT+7, an email masked", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const item = ARCHIVE.items.find((x) => x?.proposal?.platform?.assignee);
  assert.ok(item, "the seed's handed-off task carries the platform's refs");
  assert.deepEqual([item.proposal.platform.assignee, item.proposal.platform.expires_at], ["xauusd-worker", "2026-12-04T07:42:00Z"]);
  const c = u.chainOf(item);
  assert.deepEqual([c.proposal.assignee, c.proposal.expiresAt], ["xauusd-worker", "2026-12-04T07:42:00Z"]);
  assert.equal(u.platformRefsText(c, u.CF2_NOW), "assignee xauusd-worker · expires 4 Dec 07:42 UTC · 14:42 GMT+7");
  // Absent keys (#705 omits them), one of the two, an email, junk: null-safe.
  const without = u.chainOf({ ...item, proposal: { ...item.proposal, platform: { ...item.proposal.platform, assignee: undefined, expires_at: undefined } } });
  assert.deepEqual([without.proposal.assignee, without.proposal.expiresAt, u.platformRefsText(without, u.CF2_NOW)], [null, null, null]);
  const only = u.chainOf({ ...item, proposal: { ...item.proposal, platform: { ...item.proposal.platform, assignee: "dev.lead@example.com", expires_at: "soon" } } });
  assert.equal(u.platformRefsText(only, u.CF2_NOW), "assignee owner");
  assert.equal(u.chainOf({ proposal: { id: "p", state: "handed_off", platform: null } }).proposal.assignee, null);
  // The Archive: the active scope lists the chain with its refs and the ⓘ.
  const h = u.render(({ d }) => u.ArchiveView({ active: u.archiveOf(d), ended: null, now: u.CF2_NOW }), ARCHIVE);
  clean(h);
  assert.ok(h.includes("assignee xauusd-worker · expires 4 Dec 07:42 UTC · 14:42 GMT+7"));
  assert.ok(h.includes(`title="${u.PLATFORM_REFS_HINT.replace(/'/g, "&#x27;")}"`));
  assert.equal((h.match(/data-refs="platform"/g) ?? []).length, 2, "one in the row (wide), one in the card (narrow)");
  assert.match(h, /data-refs="platform" class="mono [^"]*text-fg-2/, "quiet mono");
  // Masked: an email assignee reads "owner".
  const masked = JSON.parse(JSON.stringify(ARCHIVE));
  for (const it of masked.items) if (it?.proposal?.platform?.assignee) it.proposal.platform.assignee = "dev.lead@example.com";
  const hm = u.render(({ d }) => u.ArchiveView({ active: u.archiveOf(d), ended: null, now: u.CF2_NOW }), masked);
  assert.doesNotMatch(hm, EMAIL);
  assert.ok(hm.includes("assignee owner · expires 4 Dec 07:42 UTC · 14:42 GMT+7"));
  // The session detail's proposal block shows them under the step chip.
  const session = JSON.parse(read("test/fixtures/nexus-cf2/session-veto.json")).session;
  const hd = u.render(() => u.SessionDetailView({ d: u.detailOf(session, null), chain: c, now: u.CF2_NOW, canControl: false, enabled: true }), null);
  assert.ok(hd.includes("assignee xauusd-worker · expires 4 Dec 07:42 UTC · 14:42 GMT+7"));
});

test("VAL1-5 the AMD panel's HTF & corroboration pillar: a reading since #745 passes the inputs; \"not computed yet\" only if the gate is off", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // #745: readAmdView passes htfBias and corroboration through amdInputsOf (one helper for the engine and /api/amd).
  const view = read("src/amd-view.mjs");
  assert.match(view, /analyzeAmd\(bars, \{ atr15: atrM15, atr1h: atrH1, htfBias: inputs\.htfBias, corroboration: inputs\.corroboration \}\)/);
  assert.equal(u.AMD_HTF_INPUTS_PASSED, true);
  assert.equal(u.AMD_HTF_PILLAR, "htf_corroboration");
  assert.match(src("lib/intel.ts"), /PR 745[\s\S]*export const AMD_HTF_INPUTS_PASSED = true;/, "the gate names the backend fix");
  assert.equal(u.amdPillarComputed("htf_corroboration"), true);
  assert.equal(u.amdPillarComputed("htf_corroboration", false), false, "the gate still works if it ever regresses");
  assert.equal(u.amdPillarComputed("mss"), true);
  assert.match(u.AMD_HTF_NOT_COMPUTED_HINT, /higher-timeframe bias and the corroboration .* not passed to the AMD analyzer yet/);
  const h = u.render(({ d }) => u.AmdView({ d }), AMD);
  clean(h);
  assert.ok(!h.includes("not computed yet"), "a reading, not the gate's words");
  assert.ok(!h.includes('data-pillar="htf_corroboration"'));
  // #755: the heading's static "bars · corrob" chip gave way to the real inputs (test/nexus-amd-inputs.test.mjs).
  assert.ok(h.includes('data-amd-inputs=""') && !h.includes("Lens B non-pricing"));
  assert.equal((h.match(/class="mono text-slate-300">0\.\d\d</g) ?? []).length, 5, "five pillar readings");
});

test("VAL1-6 the render check registers a view for each new state; no email and no price in them", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const names = u.VAL1_VIEWS.map((v) => v.name);
  assert.deepEqual(names, ["Val1FeedMt5Primary", "Val1FeedMt5Executor", "Val1FeedTradingview", "Val1PullAdapterFred", "Val1PullAdapterTradingview", "Val1PullAdapterNoMode", "Val1ArchiveRefs", "Val1ArchiveRefsMasked", "Val1AmdHtfComputed"]);
  for (const e of u.VAL1_VIEWS) {
    assert.ok(u.VIEWS.includes(e), `${e.name} in the registry`);
    const h = u.render(e.View, e.fixture);
    clean(h);
    for (const t of e.shows ?? []) assert.ok(h.includes(t), `${e.name} shows ${t}`);
    for (const t of e.hides ?? []) assert.ok(!h.includes(t), `${e.name} hides ${t}`);
    assert.doesNotMatch(h, EMAIL, `${e.name}: no email`);
  }
});
