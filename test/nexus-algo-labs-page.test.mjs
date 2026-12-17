// Technical › Algo Labs, the redesign (mockup 2, owner-approved 2026-12-10): the fixtures are the seed's answers through
// the real paper summary; no price shows on the page outside the 5m chart's axis (the markup of every view is scanned for
// the fixtures' own prices, and the chart's labels for any price); profit factor 99 reads "no losses" and null "—, no
// trades"; the two curves are drawn from shadow_1r's own `curve`; an R value never takes the bull colour; graduation
// reads the real gates; the page reads only GET /api/algo-labs and posts nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ALGO_LABS_FILES, seedAlgoLabs } from "./support/nexus-algo-labs-seed.mjs";
import { ALGO_GRADUATION_GATES } from "../src/algo-labs-paper.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-algo-labs/${f}`));
const OVERVIEW = fixture("algo-labs.json"), FEW = fixture("algo-labs-few.json"), EMPTY = fixture("algo-labs-empty.json");
const PAGE = "workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx";
const LEDGER = "workers/xauusd-nexus-dashboard/ui/src/components/AlgoPaperLedger.tsx";
const LIB = "workers/xauusd-nexus-dashboard/ui/src/lib/algoLabs.ts";

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/algoLabs"; export { AlgoLabsView, buildAlgoOverlays, supportSummaries, liveROf } from "./src/pages/AlgoLabs"; export { ALGO_LABS_VIEWS, VIEWS, render, AL_NOW } from "./scripts/render-entry"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const page = async (data, props = {}) => { const u = await ui(); return u.renderToStaticMarkup(u.createElement(u.AlgoLabsView, { data, now: u.AL_NOW, ...props })); };
/** The Records tab (owner 2026-12-10: the records on their own tab, after the cockpit). */
const records = (data, props = {}) => page(data, { initialTab: "records", ...props });
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/\s+/g, " ");

/** Every price the read carries (the fixture's own), each as the page could print it. */
function pricesIn(d) {
  const out = new Set();
  const add = (v) => { if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 100) out.add(v); };
  const at = d.paper?.active_trade;
  for (const k of ["entry_price", "stop_price", "current_stop", "tp1_price", "tp2_price"]) add(at?.[k]);
  for (const t of d.paper?.recent_trades ?? []) for (const k of ["entry_price", "stop_price", "current_stop", "tp1_price", "tp2_price"]) add(t[k]);
  for (const k of ["entry", "stop", "tp1", "tp2"]) add(d.evaluation?.plan?.[k]);
  add(d.price);
  for (const z of d.ob_zones ?? []) { add(z.low); add(z.high); add(z.mid); }
  for (const p of d.intact_pools ?? []) add(p.price);
  for (const side of ["above", "below"]) for (const t of d.target_confluence?.[side] ?? []) add(t.price);
  add(d.liquidity_streamline?.pdh); add(d.liquidity_streamline?.pdl);
  for (const w of d.sd_streamline?.watch_only_sd ?? []) { add(w.low); add(w.high); }
  for (const b of (d.bars ?? []).slice(-24)) { add(b.open); add(b.high); add(b.low); add(b.close); }
  const s = JSON.stringify([d.amd_draw, d.orb_draw, d.harmonics_draw, d.chart_patterns_draw]);
  for (const m of s.matchAll(/"(?:high|low|mid|price|p0|p1|t1|t2|target)":(\d{3,}(?:\.\d+)?)/g)) add(Number(m[1]));
  return [...out];
}
const forms = (v) => [v.toFixed(2), v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), String(v), v.toFixed(1)];
/** A price-like number: grouped thousands, or three or more integer digits with a fraction (gold quotes 2,000 to 5,000). */
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{3,}\.\d+\b/;

test("ALP1 the fixtures are the seed's answers through the real paper summary, with the #952 fields", () => {
  const seed = seedAlgoLabs();
  for (const [name, key] of Object.entries(ALGO_LABS_FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-algo-labs-seed.mjs --write\``);
  assert.equal(OVERVIEW.paper.shadow_1r.trades, 42);
  assert.equal(OVERVIEW.paper.shadow_1r.plan.curve.length, 42);
  assert.equal(OVERVIEW.paper.shadow_1r.fixed_1r.curve.length, 42);
  assert.equal(OVERVIEW.paper.by_noise.applied, false);
  assert.deepEqual(Object.keys(OVERVIEW.paper.active_trade.r_form).sort(), ["current_stop_r", "entry_dist_atr", "ref_age_s", "side", "stop_atr", "stop_r", "tp1_atr", "tp1_r", "tp2_atr", "tp2_r"]);
  assert.equal(OVERVIEW.r_ref.source, "last_closed_5m");
  assert.ok(OVERVIEW.ob_zones.every((z) => typeof z.dist_atr === "number"));
  assert.equal(FEW.paper.stats.profit_factor, 99, "the few-trades fixture has no loss: profit factor 99");
  assert.equal(EMPTY.paper.stats.profit_factor, null, "no trade: profit factor null");
  assert.deepEqual(OVERVIEW.paper.graduation.min_trades, ALGO_GRADUATION_GATES.min_trades);
  // The fixtures carry prices, as the real read does: the scan below has something to find.
  assert.ok(pricesIn(OVERVIEW).length > 60);
});

/** The page's text without the 5m chart panel (back as it was before the redesign, owner 2026-12-10): on the cockpit it
 * ends where the instruments begin, on Records it is not on the page. */
const outsideChart = (t) => t.replace(/Algo Labs Chart · 5m[\s\S]*?(?=Signal now · 5m|Cockpit instruments)/, "");
test("ALP2 no price on the page outside the 5m chart panel: every view's markup is free of the fixture's prices", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const v of u.ALGO_LABS_VIEWS) {
    if (!v.fixture || !v.fixture.paper) continue;
    const html = u.render(v.View, v.fixture);
    const t = outsideChart(text(html));
    for (const p of pricesIn(v.fixture)) for (const f of forms(p)) assert.ok(!t.includes(f), `${v.name}: shows the price ${f}`);
    const m = PRICE_LIKE.exec(t);
    assert.equal(m, null, `${v.name}: a price-like number "${m?.[0]}" in …${m ? t.slice(Math.max(0, m.index - 60), m.index + 20) : ""}…`);
    for (const word of ["Bid ", "Ask ", "Spr ", "Live Mid", "PDH 4", "PDL 4"]) assert.ok(!t.includes(word), `${v.name}: shows "${word}"`);
  }
  // The live tick's own price never shows either: only its age.
  const tick = { bid: 4212.31, ask: 4212.59, mid: 4212.45, spread: 0.28, at_ms: u.AL_NOW - 4000 };
  for (const tab of ["cockpit", "records"]) {
    const withTick = outsideChart(text(await page(OVERVIEW, { tick, openSupport: ["ob", "targets", "noise"], initialTab: tab })));
    for (const f of ["4212.31", "4,212.31", "4212.59", "4,212.59", "4212.45", "4,212.45", "Spr ", "spread"]) assert.ok(!withTick.includes(f), `${tab}: ${f}`);
    assert.equal(PRICE_LIKE.exec(withTick), null, tab);
    assert.match(withTick, /Algo Labs paper entries open 4 s Cockpit Records /, "the heading is a status row: mode, entries, the tick age, then the tabs");
  }
});

test("ALP3 the 5m chart is back as it was before the redesign (owner 2026-12-10): its labels, layer chips and plan lines", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const bars = OVERVIEW.bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  const all = new Set(["ob", "amd", "orb", "harmonics", "patterns", "pools", "targets", "plan"]);
  const o = u.buildAlgoOverlays(OVERVIEW, bars, all);
  assert.ok(o.zones.some((z) => z.vol && typeof z.vol.highText === "string" && PRICE_LIKE.test(z.vol.highText)), "the OB zones keep their edge prices");
  assert.ok(o.planLines.length > 0, "the plan's lines");
  const src = read(PAGE);
  assert.match(src, /plan=\{overlays\.planLines\}/, "the plan's lines go to the chart's plan prop, as before");
  for (const l of ["OB Volume", "AMD Cycle", "ORB", "Chart Patterns", "Sim Plan"]) assert.match(src, new RegExp(`label: "${l}"`), l);
  const t = text(await page(OVERVIEW));
  assert.match(t, /Algo Labs Chart · 5m \(\d+ closed bars\)/);
  assert.match(t, /Last closed 5m bar:/);
  assert.match(t, /HTF zones: \d+ → \d+ confirm an OB · \d+ watch only/);
  // The price formatters stay out of the ledger and the helpers; only the chart panel carries prices.
  assert.doesNotMatch(read(LEDGER) + read(LIB), /fmtPrice|toLocaleString|priceRange\(|\bprice\(/, "no price formatter outside the chart");
});

test("ALP4 profit factor 99 reads 'no losses' and null '—, no trades', on the page as in the helper", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.pfText(99), "no losses");
  assert.equal(u.pfText(null), "—, no trades");
  assert.equal(u.pfText(undefined), "—, no trades");
  assert.equal(u.pfText(1.234), "1.23");
  assert.equal(u.pfText(0), "0.00");
  const few = text(await records(FEW));
  assert.match(few, /Profit factor no losses/);
  assert.doesNotMatch(few.slice(0, few.indexOf("Omega PM shadow")), /\b99\b/, "99 is never printed as a profit factor");
  const empty = text(await records(EMPTY));
  assert.match(empty, /Profit factor —, no trades/);
  const fx = text(await records({ ...OVERVIEW, paper: { ...OVERVIEW.paper, shadow_1r: { ...OVERVIEW.paper.shadow_1r, fixed_1r: { ...OVERVIEW.paper.shadow_1r.fixed_1r, profit_factor: 99 } } } }));
  assert.match(fx, /Profit factor 0\.95 no losses/, "the arm table's +1R column reads 99 as no losses");
});

test("ALP5 the two curves are drawn from shadow_1r's own curve arrays, one point per closed trade, both on one scale", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const s = OVERVIEW.paper.shadow_1r;
  const g = u.curveGeom(s.plan.curve, s.fixed_1r.curve);
  const pts = (d) => d.match(/[ML]-?[\d.]+ -?[\d.]+/g).length;
  assert.equal(pts(g.plan), s.plan.curve.length);
  assert.equal(pts(g.fixed), s.fixed_1r.curve.length);
  assert.equal(g.n, 42);
  // The last point's height is the last cumulative R on the shared scale, and 0R sits on its tick.
  const zero = g.ticks.find((t) => t.label === "0R");
  assert.equal(zero.y, g.zeroY);
  assert.equal(Math.sign(g.zeroY - g.planEnd.y), Math.sign(s.plan.curve.at(-1)), "the plan's end sits on the side of 0R its total is on");
  const html = await records(OVERVIEW);
  assert.match(html, /data-curve-points="42"/);
  const planPath = /<path d="([^"]+)"[^>]*data-arm="plan"/.exec(html)[1];
  assert.equal(planPath, g.plan, "the page draws the helper's path of the plan curve");
  const fixedPath = /<path d="([^"]+)"[^>]*data-arm="fixed_1r"/.exec(html)[1];
  assert.equal(fixedPath, g.fixed);
  // A different curve draws a different line: the page follows `curve`, nothing else.
  const flipped = { ...OVERVIEW, paper: { ...OVERVIEW.paper, shadow_1r: { ...s, plan: { ...s.plan, curve: s.plan.curve.map((v) => -v) } } } };
  const html2 = await records(flipped);
  assert.notEqual(/<path d="([^"]+)"[^>]*data-arm="plan"/.exec(html2)[1], planPath);
  assert.match(html, /\+1R target · record only, not applied/);
  assert.match(html, /stroke="var\(--color-ghost-fill\)"[^>]*data-arm="fixed_1r"/, "the +1R arm is drawn in the ghost violet");
  // Fewer than 20 trades: no curve, the trades listed instead.
  const few = await records(FEW);
  assert.doesNotMatch(few, /data-curve-points/);
  assert.match(text(few), /3 closed trades so far/);
});

test("ALP6 an R value never takes the bull colour: R tones are ok above 0, fault below; a validator boost is ok", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.rTone(0.5), "ok");
  assert.equal(u.rTone(-0.5), "fault");
  assert.equal(u.rTone(0), "plain");
  assert.equal(u.rTone(null), "plain");
  assert.equal(u.rClass(1.2), "text-ok");
  assert.equal(u.rClass(-1.04), "text-fault");
  assert.equal(u.CHECK_STATUS.boost.tone, "ok");
  for (const v of u.ALGO_LABS_VIEWS) {
    const html = u.render(v.View, v.fixture);
    // Any element in the bull or bear colour holds a direction (▲ / ▼, up / down, Above / Below, B / S volume), never an R.
    for (const m of html.matchAll(/class="[^"]*\b(?:text-bull|text-bear)\b[^"]*"[^>]*>([^<]*)</g)) {
      assert.doesNotMatch(m[1], /\d\s*R\b/, `${v.name}: an R value in a direction colour: "${m[1]}"`);
      if (m[1].trim()) assert.match(m[1], /▲|▼|\bup\b|\bdown\b|BUY|SELL|Above|Below/, `${v.name}: a direction colour without a direction: "${m[1]}"`);
    }
  }
  const src = read(PAGE) + read(LEDGER);
  assert.doesNotMatch(src, /boost: "bull"/);
  assert.doesNotMatch(read(LEDGER), /bull-fill/, "no bar or chip of the ledger in the bull colour");
  assert.doesNotMatch(src, /realised_r[^\n]*text-bull|text-bull[^\n]*realised_r/);
  const ov = await records(OVERVIEW);
  assert.match(ov, /class="mono hidden text-right font-semibold lg:inline text-fault">−1\.04R/);
  assert.match(ov, /class="font-semibold text-fault">−1\.04R/, "the phone row too");
});

test("ALP7 graduation to demo reads the real gates from the summary, four rows with progress", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const rows = u.gradRows(OVERVIEW.paper.graduation, OVERVIEW.paper.stats);
  assert.deepEqual(rows.map((r) => r.key), ["trades", "pf", "expectancy", "dd"]);
  assert.equal(rows[0].value, "42 of 100");
  assert.equal(rows[0].pct, 42);
  assert.equal(rows[1].need, `needs ${ALGO_GRADUATION_GATES.min_profit_factor.toFixed(2)}`);
  assert.equal(rows[2].need, "needs +0.150R");
  assert.equal(rows[3].need, `at most ${ALGO_GRADUATION_GATES.max_drawdown_r}R`);
  assert.equal(rows[3].limit, true);
  assert.deepEqual(rows.map((r) => r.ok), [OVERVIEW.paper.graduation.trades_ok, OVERVIEW.paper.graduation.pf_ok, OVERVIEW.paper.graduation.expectancy_ok, OVERVIEW.paper.graduation.dd_ok]);
  // The gate values come from the read, not the page: a different gate reads through.
  const moved = u.gradRows({ ...OVERVIEW.paper.graduation, min_trades: 50 }, OVERVIEW.paper.stats);
  assert.equal(moved[0].value, "42 of 50");
  const html = await records(OVERVIEW);
  assert.match(text(html), /Graduation to demo .* 1 of 4 met/);
  assert.equal((html.match(/data-gate-ok="yes"/g) ?? []).length, 1);
  assert.match(text(await records(FEW)), /not read under 20 closed trades/);
});

test("ALP8 the order: the cockpit tab (the 5m chart first, owner 2026-12-10, then the instruments); the Records tab (now strip, paper trades, the PM shadow, the supporting analysis, collapsed)", { skip: NO_UI_DEPS }, async () => {
  const c = text(await page(OVERVIEW));
  assert.ok(c.indexOf("Algo Labs Chart · 5m") >= 0 && c.indexOf("Algo Labs Chart · 5m") < c.indexOf("Cockpit instruments"), "the chart is first on the cockpit");
  assert.ok(!c.includes("Signal now · 5m") && !c.includes("Paper trades"), "the records are not on the cockpit");
  const t = text(await records(OVERVIEW));
  assert.ok(!t.includes("Algo Labs Chart · 5m"), "the chart is on the cockpit only");
  const at = (s) => { const i = t.indexOf(s); assert.ok(i >= 0, s); return i; };
  const order = ["Signal now · 5m", "Trend across timeframes", "Checks on the signal", "Paper trades", "Same trades, two targets", "Graduation to demo", "Recent trades", "Omega PM shadow", "Supporting analysis", "Order-block volume by pattern", "Targets above and below", "Market noise now"];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  const html = await records(OVERVIEW);
  assert.equal((html.match(/data-support="[a-z]+"/g) ?? []).length, 3);
  assert.equal((html.match(/aria-expanded="false" aria-controls="al-support-/g) ?? []).length, 3, "the supporting sections start closed");
  const ch = await page(OVERVIEW);
  assert.ok(ch.indexOf("Algo Labs Chart · 5m") < ch.indexOf("data-al-cockpit"), "the chart is open at the top of the cockpit");
  for (const title of ["EA Paper Ledger", "Dual-Span", "7 Orthogonal Validators", "MTF Alignment", "Target Confluence (", "Performance & Graduation Gates"]) assert.ok(!t.includes(title), `the old title "${title}" is gone`);
  // The unread state: the route and its code, the retry, and what the page waits for.
  const u = await ui();
  const unread = u.ALGO_LABS_VIEWS.find((v) => v.name === "AlgoLabsUnread");
  const ut = text(u.render(unread.View, unread.fixture));
  assert.match(ut, /\/api\/algo-labs 502 proxy_failed · retry/);
  assert.match(ut, /Retry now/);
});

test("ALP9 the page reads GET /api/algo-labs and the algo-tick push only, posts nothing itself (the cockpit's switch rack is the one write, test/nexus-algo-cockpit.test.mjs AC6), and keeps the PM shadow section", () => {
  const src = read(PAGE) + read(LEDGER) + read(LIB);
  assert.match(src, /intelGet\(ALGO_LABS_READS, "algo"\)/);
  // Live tick (owner 2026-12-13): the algo-tick topic rides the page's one socket (lib/warroom.tsx), feed ticks only.
  assert.match(src, /const tick = useFeedTickData<AlgoTick>\(\);/);
  assert.doesNotMatch(src, /usePush(?:Many)?\(/, "no socket of the page's own");
  assert.doesNotMatch(src, /\bPOST\b|method:\s*"|ownerPost|fetch\(/, "no write from the page");
  assert.match(read(PAGE), /<PmShadowSection d=\{data\?\.pm_shadow\} \/>/);
  assert.doesNotMatch(src, /@[a-z0-9-]+\.[a-z]{2,}/i, "no email");
});

test("ALP10 the render check registers the Algo Labs views after the PM shadow views", () => {
  const entry = read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx");
  assert.match(entry, /\.\.\.PM_SHADOW_VIEWS,\n {2}\.\.\.ALGO_LABS_VIEWS,\n {2}\.\.\.WIKI_VIEWS,\n {2}\.\.\.ATHENA_VIEWS\n\];/);
  for (const name of ["AlgoLabsOverview", "AlgoLabsSupportOpen", "AlgoLabsTradeOpen", "AlgoLabsFew", "AlgoLabsEmpty", "AlgoLabsUnread", "AlgoCockpitOverview", "AlgoCockpitFew", "AlgoCockpitEmpty", "AlgoCockpitSwitchesLive"]) assert.match(entry, new RegExp(`name: "${name}"`));
});

test("ALP11 one name per thing (owner 2026-12-16): Algo Labs' own OBs by direction, the 15m/1H/4H indicator boxes as HTF zones; the data fields unchanged", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // The side words: a breaker reads in its new direction (smc-structure: a broken bullish OB is a supply_breaker).
  assert.deepEqual(["demand", "supply", "demand_breaker", "supply_breaker", "demand+sd", "", null, "other"].map((s) => u.obSideWord(s)),
    ["Bullish OB", "Bearish OB", "Bullish breaker", "Bearish breaker", "Bullish OB", null, null, null]);
  assert.equal(u.obSideWord("demand", "breaker"), "Bullish breaker");
  assert.equal(u.PATTERNS.support_confluence.subtitle, "Buy dominant · price holds a bullish OB");
  assert.equal(u.PATTERNS.resistance_confluence.subtitle, "Sell dominant · price rejects a bearish OB");
  // A target's source: the server's strings (algo-structure-frame: `${kind}:${side}${sd ? "+sd" : ""}`) in words.
  assert.equal(u.sourceWord("order_block:demand+sd"), "Bullish OB +HTF");
  assert.equal(u.sourceWord("order_block:supply"), "Bearish OB");
  assert.equal(u.sourceWord("breaker:supply_breaker+sd"), "Bearish breaker +HTF");
  assert.equal(u.sourceWord("breaker:demand_breaker"), "Bullish breaker");
  assert.equal(u.sourceWord("classic_level:PDH"), "PDH", "other sources unchanged");
  // The chart's OB labels: no side word from the server, "+HTF" where an HTF zone confirms.
  const bars = OVERVIEW.bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  const labels = u.buildAlgoOverlays(OVERVIEW, bars, new Set(["ob"])).zones.map((z) => String(z.label ?? ""));
  assert.ok(labels.length > 0, "the OB zones are drawn");
  for (const l of labels) assert.doesNotMatch(l, /supply|demand|S&D/i, l);
  const sd = OVERVIEW.ob_zones.filter((z) => z.sd_confirmed).length;
  assert.ok(sd > 0 && labels.some((l) => l.includes(" +HTF")), "a confirmed OB carries +HTF");
  // The page in every Algo Labs view: no "supply", "demand" or "S&D" in what it shows; the footer names HTF zones with its ⓘ.
  for (const v of u.ALGO_LABS_VIEWS) {
    const h = u.render(v.View, v.fixture);
    assert.doesNotMatch(text(h), /supply|demand|S&D/i, v.name);
  }
  const h = await page(OVERVIEW);
  assert.match(h, /data-htf-zones/);
  assert.ok(h.includes("Zones from the 15m/1H/4H indicators. One that overlaps an Algo Labs order block by 50% or more confirms it; the rest are shown as watch only."), "the footer's tooltip");
  assert.match(text(await records(OVERVIEW)), /HTF zone confirms/, "the badge on a confirmed OB (Records)");
  // Display only: the field names the page reads stay the server's.
  const src = read(PAGE) + read(LEDGER) + read(LIB);
  for (const f of ["sd_confirmed", "sd_streamline", "external_boxes", "confirmed_ob_count", "watch_only_count", 'z?.side === "demand"', 'z?.side === "demand_breaker"']) assert.ok(src.includes(f), f);
  assert.ok(!/S&amp;D|"\+S&D"|Supply and demand confirmed/.test(src), "no old label left in the source");
});
