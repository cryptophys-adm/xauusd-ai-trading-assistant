// N3 (owner 2026-12-06: "karena technical dan fundamental digabung jadi breakdownnya harus ditampilkan di panel baru
// fundamental > analysis dan technical > analysis. khusus technical analysis berisi chart masing masing TF yang
// memvisualisasikan decision yang dipilih dari masing masing technical panel"; and "pattern semua TF, harmonic juga
// semua TF baik yang masih forming maupun sudah fit"). Built against #882's src/witness-parts.d.mts and its sample
// (test/fixtures/nexus-n3, placeholder ids, no price).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fx = (p) => JSON.parse(read(`test/fixtures/${p}.json`));

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/witnessParts"; export * from "./src/pages/TechnicalAnalysis"; export { calendarReleases, CalendarReleasesView } from "./src/pages/FundamentalAnalysis"; export { MacroWitnessView } from "./src/components/MacroWitness"; export { NAV_GROUPS } from "./src/components/AppShell"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = (u, View, props) => u.renderToStaticMarkup(u.createElement(View, props));
const SAMPLE = () => fx("nexus-n3/decision-parts-sample");
const JOINED = () => fx("nexus-n3/decision-parts-joined");
const VIEWS = () => ({ patterns: fx("nexus-intel/chart-patterns"), harmonics: fx("nexus-harmonics/harmonics"), orb: fx("nexus-intel/orb") });

test("N3-1 the routes and the menu: Fundamental › Analysis third (NO1), Technical › Analysis first", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const g = Object.fromEntries(u.NAV_GROUPS.map((x) => [x.title, x.items.map((i) => i.key)]));
  assert.deepEqual(g.Fundamental, ["calendar", "news", "fundamental-analysis", "correlations"]); // NO1 (owner 2026-12-10)
  assert.equal(g.Technical[0], "technical-analysis");
  const app = src("App.tsx");
  assert.match(app, /"fundamental-analysis": FundamentalAnalysis, "technical-analysis": TechnicalAnalysis,\n/); // the Wiki's six routes follow
  // The board's composite cards link to their breakdowns.
  assert.match(src("components/WitnessBoard.tsx"), /MACRO: \{ href: "\/#\/fundamental-analysis"[\s\S]*TECHNICAL: \{ href: "\/#\/technical-analysis"/);
});

test("N3-2 the parts: every status, counts per part, an unknown part kept, the read null-safe", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const card = SAMPLE().technical;
  const rows = u.partRows(card, u.TECHNICAL_ORDER);
  assert.deepEqual(rows.map((r) => r.partKey), ["trend_tf", "zones", "regime", "session", "structure", "liquidity", "amd", "patterns", "harmonics"]);
  assert.deepEqual(rows.find((r) => r.partKey === "liquidity") && [rows.find((r) => r.partKey === "liquidity").status, rows.find((r) => r.partKey === "liquidity").counts], ["absent", false]);
  for (const status of ["fresh", "stale", "absent", "context", "voted_elsewhere"]) {
    const p = u.partOf("x", { lean: 0.2, status, counts: true });
    assert.equal(p.status, status);
    assert.equal(p.counts, status === "fresh", `${status}: only a fresh part counts`);
    assert.ok(u.STATUS_WORD[status]);
  }
  assert.equal(u.partOf("x", null), null);
  const extra = u.partRows({ parts: { ...card.parts, future_part: { lean: 0.1, status: "fresh", counts: true } } }, u.TECHNICAL_ORDER);
  assert.equal(extra.at(-1).partKey, "future_part");
  assert.equal(extra.at(-1).name, "future part");
  assert.equal(u.decisionPartsOf({ error: "Not found" }), null, "a 404 body");
  assert.equal(u.decisionPartsOf(null), null);
  assert.ok(u.decisionPartsOf(SAMPLE()).technical);
  const macro = u.partRows(SAMPLE().macro, u.MACRO_ORDER);
  assert.deepEqual(macro.map((r) => [r.partKey, r.counts]), [["drivers", true], ["calendar", true], ["news", true], ["room", false]]);
});

test("N3-3 ref → drawing: the joins, a missing ref draws nothing and the legend says so, a non-counting part dimmed", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = VIEWS();
  assert.equal(u.patternsForRef(v.patterns, { view: "patterns", tf: "4H", id: "pattern:4H:measured_move_down:1" }).length, 1);
  assert.equal(u.patternsForRef(v.patterns, { view: "patterns", tf: "1H", id: "pattern:1H:wedge_rising:3" }).length, 0);
  assert.equal(u.harmonicsForRef(v.harmonics, { view: "harmonics", tf: "4H", id: "harmonic:4H:butterfly:1", stage: "REVERSAL_CONFIRMED" }).length, 1);
  assert.equal(u.harmonicsForRef(v.harmonics, { view: "harmonics", tf: "4H", id: "harmonic:4H:gartley:9" }).length, 0);
  const rows = u.partRows(JOINED().technical, u.TECHNICAL_ORDER);
  const h1 = u.chartDrawing(rows, "1H", v, u.analysisBars(v.harmonics, v.patterns, "1H"));
  assert.equal(h1.legend.find((l) => l.part.partKey === "patterns").missing, 1, "the 1H rising wedge is not in the view");
  assert.equal(h1.legend.find((l) => l.part.partKey === "harmonics").missing, 0);
  assert.equal(h1.legend.find((l) => l.part.partKey === "patterns").tfLean, -1, "the TF's own lean contribution");
  const page = html(u, u.TechnicalAnalysisView, { parts: JOINED(), ...v });
  assert.ok(page.includes("1 object is not in the view now: nothing drawn"));
  // zones is stale in this record: its row and its legend are faded and say why.
  assert.match(page, /data-part="zones" data-counts="no"/);
  assert.ok(page.includes("stale, left out"));
  assert.match(page, /class="opacity-60" data-legend-part="zones"/);
});

test("N3-4 patterns and harmonics on all four charts: fit solid, forming dashed and faded, dead not drawn", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(["confirmed", "forming", "busted", "invalidated", "expired"].map((s) => u.patternStyle({ status: s })), ["fit", "forming", "none", "none", "none"]);
  assert.deepEqual(["FORMING_XABC", "PRZ_PROJECTED", "D_IN_PRZ", "REVERSAL_CONFIRMED", "INVALIDATED", "EXPIRED"].map((s) => u.harmonicStyle({ state: s })), ["forming", "forming", "fit", "fit", "none", "none"]);
  const v = VIEWS();
  const rows = u.partRows(SAMPLE().technical, u.TECHNICAL_ORDER);
  for (const tf of u.CHART_TFS) {
    const bars = u.analysisBars(v.harmonics, v.patterns, tf);
    assert.ok(bars.length > 0, tf);
    const d = u.chartDrawing(rows, tf, v, bars);
    const livePatterns = v.patterns.patterns.filter((p) => String(p.tf) === u.TF_KEY[tf] && p.status !== "busted");
    if (livePatterns.length) assert.ok(d.lines.length > 0, `${tf}: its patterns are drawn`);
    if (livePatterns.some((p) => p.status === "forming")) assert.ok(d.lines.some((l) => Array.isArray(l.dash)), `${tf}: forming dashed`);
  }
  // The 1D harmonics are expired: none drawn; the 4H butterfly (reversal confirmed) is fit, the 4H shark forming.
  const bars4 = u.analysisBars(v.harmonics, v.patterns, "4H");
  const fit = u.chartDrawing([], "4H", { ...v, patterns: null, harmonics: { charts: { 240: { ...v.harmonics.charts["240"], patterns: v.harmonics.charts["240"].patterns.filter((p) => p.pattern === "butterfly") } } } }, bars4);
  const forming = u.chartDrawing([], "4H", { ...v, patterns: null, harmonics: { charts: { 240: { ...v.harmonics.charts["240"], patterns: v.harmonics.charts["240"].patterns.filter((p) => p.pattern === "shark") } } } }, bars4);
  const maxAlpha = (d) => Math.max(...d.lines.map((l) => l.alpha ?? 1));
  assert.ok(fit.lines.length && forming.lines.length);
  assert.ok(maxAlpha(forming) < maxAlpha(fit), "forming is fainter");
  const d1 = u.chartDrawing([], "1D", { ...v, patterns: null }, u.analysisBars(v.harmonics, v.patterns, "1D"));
  assert.equal(d1.lines.length, 0, "expired harmonics are not drawn");
});

test("N3-5 the 1m and 5m harmonics row: stage, side, a link to Harmonics", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = VIEWS();
  const rows = u.fastHarmonics(v.harmonics);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.tf === "1m" || r.tf === "5m"));
  assert.ok(!rows.some((r) => /invalidated|expired/i.test(r.stage)));
  const row = html(u, u.FastHarmonicsRow, { view: v.harmonics });
  for (const t of ["1m and 5m harmonics", "Reversal confirmed", 'href="/#/harmonics"']) assert.ok(row.includes(t), t);
  assert.ok(html(u, u.FastHarmonicsRow, { view: null }).includes("No live harmonic on the 1m or 5m chart."));
});

test("N3-6 the pages: Technical before and after SW2, Fundamental's Macro parts with the room set apart and the releases", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = VIEWS();
  const before = html(u, u.TechnicalAnalysisView, { parts: { error: "Not found" }, ...v });
  assert.ok(before.includes("arrives with the engine&#x27;s SW2"));
  for (const tf of ["15m", "1H", "4H", "1D"]) assert.ok(before.includes(`data-tf-chart="${tf}"`), tf);
  const after = html(u, u.TechnicalAnalysisView, { parts: SAMPLE(), ...v });
  for (const t of ["Technical signal source", "Weight split", "Trend by timeframe", "Harmonics", 'href="/#/patterns"', "no reading"]) assert.ok(after.includes(t), t);
  const macro = html(u, u.MacroWitnessView, { witnesses: [SAMPLE().macro], extras: { calendar: html(u, u.CalendarReleasesView, { cal: null }) } });
  for (const t of ["Weight split", "Narrative, not counted", 'href="/#/news"', 'href="/#/correlations"', "Economic calendar"]) assert.ok(macro.includes(t), t);
  const cal = { outlook: { events: [{ title: "Non-Farm Employment Change", time: "2026-12-04T13:30:00Z", impact: "High", release: { surprise_z: 1.2, gold_direction: -1 } }, { title: "ISM Services PMI", time: "2026-12-04T15:00:00Z", impact: "Medium" }] } };
  assert.deepEqual(u.calendarReleases(cal).map((r) => [r.title, r.released]), [["ISM Services PMI", false], ["Non-Farm Employment Change", true]]);
  const rel = html(u, u.CalendarReleasesView, { cal });
  for (const t of ["high impact", "surprise +1.2σ", "gold down", "not released yet"]) assert.ok(rel.includes(t), t);
});

test("N3-7 read-only, existing reads, no new chart library, fonts unchanged, no price in the fixtures", () => {
  const ta = src("pages/TechnicalAnalysis.tsx"), fa = src("pages/FundamentalAnalysis.tsx");
  for (const f of [ta, fa, src("lib/witnessParts.ts"), src("components/PartShares.tsx")]) {
    assert.doesNotMatch(f, /\bpost\(|method: "POST"|fetch\(/);
    assert.doesNotMatch(f, /font-sans|font-serif|fontFamily|--font-|tabular-nums|font-family/);
  }
  assert.match(ta, /parts: DECISION_PARTS_READ\.path, patterns: "\/api\/chart-patterns", harmonics: "\/api\/harmonics", orb: "\/api\/orb", decision: "\/api\/conclusion\/global"/);
  assert.doesNotMatch(ta, /from "(?!lightweight-charts)[^".]*chart[^".]*"/i, "no new chart package");
  // #882 merged: the parts' shape is the engine's own type, imported (types only), no mirror left.
  const wp = src("lib/witnessParts.ts");
  assert.match(wp, /import type \{[^}]*\} from "\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/src\/witness-parts\.d\.mts";/);
  assert.doesNotMatch(wp, /export interface WitnessPart\b|export type WitnessTf =/, "no mirrored type");
  assert.ok(existsSync(new URL("../src/witness-parts.d.mts", import.meta.url)));
  for (const f of ["decision-parts-sample", "decision-parts-joined"]) assert.doesNotMatch(read(`test/fixtures/nexus-n3/${f}.json`), /\d{4}\.\d/, f);
});

// The zones part (orchestrator relay of mHVSq, 2026-12-06): a zones ref's id is the engine's zoneId (src/technical-
// exclusions.mjs, #882) of the Key Level Agent's zone as the strategy memo serves it, so the UI derives it the same way.
test("N3-8 zones: the engine's zoneId (its test vectors), the zone drawn as a band in its role's colour, a missing one said", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.zoneId({ low: 100, high: 101 }), "zd246ff28");
  assert.equal(u.zoneId({ low: 99.5, high: 100.25 }), "z4da3c688");
  const zones = [{ low: 99.5, high: 100.25, role: "support" }, { low: 100, high: 101, role: "resistance" }];
  assert.deepEqual(u.zoneForRef(zones, { view: "zones", id: "z4da3c688" }), zones[0]);
  assert.equal(u.zoneForRef(zones, { view: "zones", id: "z00000000" }), null);
  assert.equal(u.zoneForRef(null, { view: "zones", id: "z4da3c688" }), null);
  assert.deepEqual(u.keyZonesOf({ global: { strategy: { key_levels: { zones } } } }), zones);
  const card = { key: "TECHNICAL", parts: { zones: { lean: 0.2, status: "fresh", counts: true, tf: ["15m", "1H"], refs: [{ view: "zones", id: "z4da3c688", role: "support" }, { view: "zones", id: "z00000000" }] } } };
  const rows = u.partRows(card, u.TECHNICAL_ORDER);
  const v = { ...VIEWS(), zones };
  const d = u.chartDrawing(rows, "1H", v, u.analysisBars(v.harmonics, v.patterns, "1H"));
  assert.deepEqual(d.zones.filter((z) => z.label.startsWith("support zone")).map((z) => [z.low, z.high]), [[99.5, 100.25]]);
  const leg = d.legend.find((l) => l.part.partKey === "zones");
  assert.equal(leg.missing, 1);
  assert.ok(leg.notes.includes("the support zone"));
  // Not counting: faded and labelled on the band too.
  const stale = u.partRows({ parts: { zones: { ...card.parts.zones, status: "stale", counts: false } } }, u.TECHNICAL_ORDER);
  const ds = u.chartDrawing(stale, "15m", v, u.analysisBars(v.harmonics, v.patterns, "15m"));
  assert.ok(ds.zones.some((z) => /stale, left out/.test(z.label) && z.alpha < 0.16));
});
