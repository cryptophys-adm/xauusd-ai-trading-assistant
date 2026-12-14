// The Nexus Market structure page (xauusd issue 780 PR-SMC3): its route (Intelligence › Market structure, after
// Harmonics), its one read (SMC_READS: GET /api/smc-structure), its fixtures (test/fixtures/nexus-smc/*.json, the real
// view's answers: test/support/nexus-smc-seed.mjs), the null-safe model (lib/smc.ts: layers, overlays on the existing
// primitives, the OB volume badge, the detail rows) and the pure view's states (record per chart, empty, off, Intel off).
// The render check (test/nexus-intel-pages.test.mjs IP3) renders every variant; here the contract.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FILES, seedSmc } from "./support/nexus-smc-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-smc/${f}`));
const RECORD = fixture("smc-record.json"), EMPTY = fixture("smc-empty.json"), OFF = fixture("smc-off.json");

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/smc"; export { SMC_READS, allowedPaths } from "./src/lib/intel"; export * from "./src/pages/Structure"; export { render } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const clean = (html) => assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);

test("SP-1 NAV, PAGES and the read: Market Structure at /#/structure, in Technical after Analysis and Algo Labs (NO1); one GET path", () => {
  const shell = src("components/AppShell.tsx");
  // N1 (owner 2026-12-05): Market Structure opens the Technical group; N3 (owner 2026-12-06) puts Technical › Analysis before it.
  const intel = shell.slice(shell.indexOf('{ title: "Technical"'), shell.indexOf('{ title: "Fundamental"'));
  const labels = [...intel.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels.slice(0, 3), ["Analysis", "Algo Labs", "Market Structure"]); // NO1 (owner 2026-12-10)
  assert.match(shell, /\{ label: "Market Structure", href: "\/#\/structure", key: "structure", icon: Waypoints \}/);
  const app = src("App.tsx");
  assert.match(app, /const Structure = lazy\(\(\) => import\("\.\/pages\/Structure"\)\);/);
  assert.match(app, /structure: Structure/);
  assert.match(src("lib/intel.ts"), /export const SMC_READS = \{\s*smc: \{ path: "\/api\/smc-structure", everyMs: 120_000, chart: false \}\s*\} as const;/);
  const page = src("pages/Structure.tsx");
  assert.match(page, /intelGet\(SMC_READS, "smc"\)/);
  assert.doesNotMatch(page, /\bfetch\(|method: "POST"|\/api\/(?!smc-structure)/, "GET of its own path only");
});

test("SP-2 the fixtures are the seed's answers, byte for byte", async () => {
  const seed = await seedSmc();
  for (const [file, key] of Object.entries(FILES)) assert.deepEqual(fixture(file), seed[key], `${file}: regenerate with \`node test/support/nexus-smc-seed.mjs --write\``);
  assert.equal(RECORD.mode, "record");
  assert.deepEqual(Object.keys(RECORD.charts), ["5", "15", "60", "240", "D"], "5m first (owner 2026-12-02)");
  const reasons = (tf) => RECORD.charts[tf].order_blocks.map((o) => o.volume_reason);
  assert.ok(RECORD.charts["15"].order_blocks.every((o) => typeof o.volume_share === "number"), "15m: shares");
  assert.ok(reasons("240").every((r) => r === "mixed_source"), "4H: TradingView bars in the window");
  assert.ok(reasons("D").every((r) => r === "no_volume"), "1D: volume 0");
  assert.ok(Object.values(EMPTY.charts).every((c) => c.bars === 0));
  assert.deepEqual(OFF.charts, {});
});

test("SP-3 colours from tokens.ts only; no hex in lib/intel.ts comments (LQ11); Zones.tsx not imported", () => {
  for (const f of ["pages/Structure.tsx", "lib/smc.ts", "lib/intel.ts"]) {
    const s = src(f);
    assert.doesNotMatch(s, /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/i, `${f}: no hex`);
    assert.doesNotMatch(s, /\b(?:emerald|rose|green|red)-\d/, `${f}: no Tailwind palette colour`);
  }
  assert.doesNotMatch(src("pages/Structure.tsx"), /pages\/Zones|from "\.\/Zones"/);
});

test("SP-4 the OB volume badge: a share as {n}% vol; null as the reason in words, never 0%", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.obVolumeText({ volume_share: 0.3136 }), "31% vol");
  assert.equal(u.obVolumeText({ volume_share: 0.002 }), "<1% vol");
  assert.equal(u.obVolumeText({ volume_share: null, volume_reason: "mixed_source" }), "mixed source");
  assert.equal(u.obVolumeText({ volume_share: null, volume_reason: "no_volume" }), "no volume");
  assert.equal(u.obVolumeText({}), "volume n/a");
  for (const o of [...RECORD.charts["240"].order_blocks, ...RECORD.charts.D.order_blocks]) assert.doesNotMatch(u.obVolumeText(o), /%/);
});

test("SP-5 overlays on the existing primitives, per layer; no order line; the detail rows", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const ch = RECORD.charts["15"];
  const bars = ch.ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  const all = u.buildSmcOverlays(ch, u.ALL_LAYERS, bars);
  assert.ok(all.zones.length > 0 && all.lines.length > 0 && all.markers.length > 0);
  for (const m of all.markers) assert.equal(m.shape, "circle", "IntelMarker circles");
  for (const l of all.lines) assert.ok(l.from != null && l.to != null);
  // Owner 2026-12-02: the box's own label is "Demand OB" / "Supply OB"; its volume ("12.4K · 26% · B 61% / S 39%") is the
  // zone's `vol`, drawn inside the box by the zones primitive; the side's share ("24% vol") moved to the tables.
  assert.ok(all.zones.some((z) => /^(Demand|Supply) OB$/.test(z.label) && /^[\d.]+K? · \d+% · B \d+% \/ S \d+%$/.test(z.vol?.text)));
  const none = u.buildSmcOverlays(ch, [], bars);
  assert.deepEqual([none.zones.length, none.lines.length, none.markers.length], [0, 0, 0]);
  const only = (k) => u.buildSmcOverlays(ch, [k], bars);
  assert.equal(only("sweeps").markers.length, ch.sweeps.length);
  assert.equal(only("fvg").zones.length, ch.fvgs.length);
  assert.equal(only("ob").zones.length, ch.order_blocks.length + ch.breakers.length);
  assert.equal(only("ped").zones.map((z) => z.label).join(","), "Premium,Equilibrium,Discount");
  assert.ok(only("structure").lines.length <= u.STRUCTURE_DRAWN);
  assert.deepEqual(u.buildSmcOverlays(null, u.ALL_LAYERS, bars), { zones: [], lines: [], markers: [], fit: [] });
  const rows = u.smcRows(ch);
  assert.equal(rows.length, ch.structure.length + ch.eq_pools.length + ch.order_blocks.length + ch.breakers.length + ch.fvgs.length + ch.sweeps.length);
  assert.deepEqual(u.smcRows(null), []);
  assert.deepEqual(u.SMC_LAYERS.map((l) => l.label), ["Structure", "EQH/EQL", "P/E/D", "OB & Breakers", "FVG", "Sweeps"]);
});

test("SP-6 the pure view: record, an empty chart, off, Intel off; null-safe markup", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const page = (d, props = {}) => u.render(({ d: body }) => u.StructureView({ d: body, ...props }), d);
  const rec = page(RECORD);
  clean(rec);
  for (const s of ["Market structure", "SMC_STRUCTURE_MODE · record", "Structure chart · 15m", "Detail · 15m", "% vol", "OB &amp; Breakers", 'aria-pressed="true"']) assert.ok(rec.includes(s), s);
  assert.doesNotMatch(rec, />0% vol/);
  const mixed = page(RECORD, { tf0: "240" });
  assert.ok(mixed.includes("mixed source"));
  assert.doesNotMatch(mixed, /\d% vol/, "4H: no share at all, never 0%");
  assert.ok(page(RECORD, { tf0: "D" }).includes("no volume"));
  const empty = page(EMPTY);
  clean(empty);
  assert.ok(empty.includes("No 15m candles yet") && empty.includes("No structure on this chart"));
  const off = page(OFF);
  assert.ok(off.includes("SMC structure is off"));
  assert.doesNotMatch(off, /Structure chart|Detail ·/);
  assert.ok(page({ status: "not_found", reason: "intel_views_off" }).includes("intel_views_off"));
  for (const bad of [null, {}, { status: "error" }]) clean(page(bad));
});

test("SP-7 a bar's close is its own close_time, not open + interval (a short-session bar, Codex on #785)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const D = 86_400;
  const ch = { ohlcv: [{ time: 1000, close_time: 1000 + 22 * 3_600 }, { time: 1000 + D, close_time: null }] };
  assert.equal(u.barCloseSec(ch, 1000, D), 1000 + 22 * 3_600);
  assert.equal(u.barCloseSec(ch, 1000 + D, D), 1000 + 2 * D, "no close_time: open + interval");
  assert.equal(u.barCloseSec(null, 5, 10), 15);
  assert.equal(u.lastCloseSec(ch), null);
  assert.equal(u.lastCloseSec({ ohlcv: ch.ohlcv.slice(0, 1) }), 1000 + 22 * 3_600);
  for (const tf of ["5", "15", "60", "240", "D"]) for (const b of RECORD.charts[tf].ohlcv) assert.equal(typeof b.close_time, "number", "the view carries each bar's close");
  assert.match(src("components/IntelChart.tsx"), /num\(lastClose\) \? closeText\(lastClose - intervalS, intervalS\)/, "the footer uses it when given; other pages unchanged");
});

test("SP-8 zero-valued facts stay visible; a failed first read shows the poll error (Codex on #785)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const facts = Object.fromEntries(u.readingFacts({ swing_trend: "up", last_structure_event: { kind: "BOS", direction: 1, tier: "internal", bars_ago: 0 }, range_location: "discount", pct_in_range: 0, nearest_ob_atr: 0, nearest_fvg_atr: 0 }).map((f) => [f.k, f.v]));
  assert.match(facts["Last event"], /0 bars ago/);
  assert.equal(facts["Range location"], "discount · 0%");
  assert.equal(facts["Nearest OB / FVG"], "0.00 ATR / 0.00 ATR");
  const page = src("pages/Structure.tsx");
  assert.match(page, /if \(d == null && poll\) return StructureUnread\(\{ poll, switches \}\);/, "no data: the unread view (loading, or the error and Retry now)");
  assert.doesNotMatch(page, /poll\.data \?\? poll\.error/);
  const err = u.render(() => u.StructureUnread({ poll: { data: null, error: "/api/smc-structure 500 smc_structure_unavailable", loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 120_000 } }), null);
  assert.ok(err.includes("/api/smc-structure 500 smc_structure_unavailable") && /Retry/.test(err));
});

test("SP-9 the analysis profile (owner 2026-12-02): a quiet mono chip with an ⓘ; P/E/D from the 50-bar trailing leg; early items say so; no price in the facts", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(RECORD.profile, { name: "toolkit", internal_k: 5, swing_lookback: 50, analysis_bars: 500, drawn_bars: 160 });
  assert.equal(u.smcProfileText(RECORD), "Toolkit · swing 50 · internal 5");
  assert.equal(u.smcProfileText({}), null, "an older answer: no chip");
  assert.equal(u.smcProfileNote(null), null);
  const note = u.smcProfileNote(RECORD);
  assert.match(note, /trailing swing leg: a high or low unbeaten for 50 bars on each side/);
  assert.match(note, /up to 500 closed bars per chart; the chart draws the newest 160/);
  assert.doesNotMatch(note, /\d{3,}\.\d/, "no price");
  const page = (props) => u.render(({ d }) => u.StructureView({ d, ...props }), RECORD);
  const rec = page({ tf0: "5" });
  assert.ok(rec.includes("Toolkit · swing 50 · internal 5") && rec.includes('aria-label="About the analysis profile"') && rec.includes('aria-expanded="false"'));
  assert.ok(rec.includes('id="smc-profile-note"') && rec.includes("hidden max-w-[760px]"), "the ⓘ text is closed until asked for");
  assert.doesNotMatch(u.render(({ d }) => u.StructureView({ d }), OFF), /Toolkit ·/, "off: no profile chip");
  // The 5m seed's leg (a 60-point rally and a pause): premium, as the facts say it; the facts carry no price.
  const facts = Object.fromEntries(u.readingFacts(RECORD.charts["5"].reading).map((f) => [f.k, f.v]));
  assert.match(facts["Range location"], /^premium · 9\d%$/);
  for (const v of Object.values(facts)) assert.doesNotMatch(v, /\d{4}/, `no price in "${v}"`);
  // Items that began before the drawn bars: the table says "before the chart"; their boxes start at the left edge.
  const early = ["240", "D"].flatMap((tf) => u.smcRows(RECORD.charts[tf]).filter((r) => r.early));
  assert.ok(early.length > 0);
  assert.ok(page({ tf0: "D" }).includes("before the chart"));
  for (const tf of ["5", "15", "60", "240", "D"]) {
    const ch = RECORD.charts[tf];
    const first = ch.ohlcv[0].time;
    for (const x of [...ch.order_blocks, ...ch.fvgs, ...ch.breakers, ...ch.eq_pools]) if (x.from_edge) assert.ok([x.origin_time, x.born_time, x.breaker_time, x.first_time].includes(first), tf);
    if (ch.range.from_edge) assert.equal(ch.range.start_time, first, `${tf}: the band from the chart's left edge`);
  }
});

test("SP-12 order block volume (owner 2026-12-02): the split label, the distribution column's data, the table, the ⓘ; null in words, never 0%", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // K/M formatting and percentages.
  assert.deepEqual([640, 4328, 11784, 12_400, 128_400, 1_254_000, 999_999].map(u.volText), ["640", "4.33K", "11.8K", "12.4K", "128K", "1.25M", "1.00M"]);
  assert.deepEqual([null, -1, "12"].map(u.volText), ["—", "—", "—"]);
  assert.deepEqual([0.26, 0.004, 0, null].map(u.pctText), ["26%", "<1%", "0%", "—"]);
  // The in-box label: volume · share of the drawn boxes · buy / sell.
  assert.equal(u.obVolLabel({ vol_total: 12_400, vol_share_drawn: 0.2614, buy_pct: 0.6129, volume_reason: null }), "12.4K · 26% · B 61% / S 39%");
  assert.equal(u.obVolLabel({ vol_total: null, volume_reason: "mixed_source" }), "mixed source");
  assert.equal(u.obVolLabel({ vol_total: null, volume_reason: "no_volume" }), "no volume");
  assert.equal(u.obVolLabel({}), "volume n/a");
  // An OB with its own volume whose side share is null (a sibling without volume) still shows its volume.
  assert.match(u.obVolLabel({ vol_total: 355, vol_share_drawn: 0.25, buy_pct: 0.369, volume_reason: "mixed_source" }), /^355 · 25% · B 37% \/ S 63%$/);
  // The zones' volume: the split bar's buy share, the column's share, both null without volume; green buy, red sell.
  const z = u.obZoneVol({ vol_total: 100, buy_pct: 0.25, vol_share_drawn: 0.5 }, true);
  assert.deepEqual([z.buy, z.share, z.shareText, z.partial], [0.25, 0.5, "50%", true]);
  assert.deepEqual([u.obZoneVol({ vol_total: null, buy_pct: 0.3, vol_share_drawn: 0.2 }).buy, u.obZoneVol({ vol_total: null }).share], [null, null]);
  const tokens = src("lib/tokens.ts");
  assert.ok(tokens.includes(`bull: "${z.buyColor}"`) && tokens.includes(`bear: "${z.sellColor}"`), "direction colours from tokens.ts");
  // Per chart: every drawn box with volume carries a share; the 4H chart is partial; 1D has none, in words.
  for (const tf of ["5", "15", "60"]) {
    const ch = RECORD.charts[tf];
    const { zones } = u.buildSmcOverlays(ch, ["ob"], ch.ohlcv);
    assert.equal(zones.length, ch.order_blocks.length + ch.breakers.length);
    assert.ok(zones.every((x) => x.vol && typeof x.vol.share === "number" && typeof x.vol.buy === "number"), tf);
    assert.ok(Math.abs(zones.reduce((s, x) => s + x.vol.share, 0) - 1) <= 1e-4, `${tf}: the column sums to 100%`);
    assert.equal(u.obVolDistText(ch), `${zones.length} boxes drawn, all with MT5 volume`);
  }
  assert.match(u.obVolDistText(RECORD.charts["240"]), /^partial · \d of \d boxes with MT5 volume$/);
  assert.equal(u.obVolDistText(RECORD.charts.D), "6 boxes drawn, none with MT5 volume");
  assert.equal(u.obVolDistText({}), null);
  // The table: top to bottom as on the chart, no price, null in words.
  const rows = u.obVolRows(RECORD.charts["15"]);
  assert.equal(rows.length, RECORD.charts["15"].order_blocks.length + RECORD.charts["15"].breakers.length);
  for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i - 1].mid >= rows[i].mid);
  for (const r of rows) for (const k of ["total", "buy", "sell", "buyPct", "drawn", "sideShare", "label"]) assert.doesNotMatch(r[k], /\d{4}\.\d|,\d{3}\./, `no price in ${k}`);
  for (const r of u.obVolRows(RECORD.charts.D)) assert.deepEqual([r.total, r.drawn, r.buyPct], ["no volume", "—", "—"]);
  for (const o of [...RECORD.charts.D.order_blocks, ...RECORD.charts.D.breakers]) assert.doesNotMatch(u.obVolLabel(o), /%/);
  assert.equal(u.OB_VOL_NOTE, "Tick-volume split by bar direction (close vs open) over the OB's formation bars: an approximation, not real order flow. Share is of all order blocks drawn on this chart.");
  // The page: the panel, its ⓘ (closed until asked for), the chart's labels for a screen reader.
  const page = (tf0) => u.render(({ d }) => u.StructureView({ d, tf0 }), RECORD);
  const rec = page("5");
  clean(rec);
  for (const s of ["Order block volume · 5m", 'aria-label="About order block volume"', 'id="smc-obvol-note"', "Tick-volume split by bar direction (close vs open)", "Share of drawn", "Share of side", "Buy %", "all with MT5 volume", 'class="sr-only"']) assert.ok(rec.includes(s), s);
  for (const r of u.obVolRows(RECORD.charts["5"])) assert.ok(rec.includes(`<li>${r.label}</li>`), r.label);
  const d = page("D");
  assert.ok(d.includes("none with MT5 volume") && d.includes("no volume"));
  assert.doesNotMatch(d, />0%</, "never 0%");
  assert.ok(page("240").includes("partial · "));
  // The chart: the split bar and the label inside the box, the column at the right edge (inside the plot, never over the
  // price scale), hidden on a narrow chart; IntelChart keeps the newest candles clear of it.
  const prim = src("lib/zones-primitive.ts");
  assert.match(prim, /export const OB_COLUMN_W = 64;/);
  assert.match(prim, /export const OB_COLUMN_MIN_WIDTH = 520;/);
  assert.match(prim, /const column = wide && shared\.length > 0;/);
  assert.match(prim, /ctx\.fillText\("Vol share", x0 \+ 5, 11\);/);
  assert.match(src("lib/lines-primitive.ts"), /this\.owner\.rightInset > 0 && W >= OB_COLUMN_MIN_WIDTH \? W - this\.owner\.rightInset : W/, "the line labels keep clear of the column");
  assert.match(src("components/IntelChart.tsx"), /linesPrim\.current\.rightInset = gutterPx;/);
  // The opening view is PR 800's (the newest bar at 61.8%, test/nexus-chart-anchor.test.mjs), not changed here.
  assert.match(src("components/IntelChart.tsx"), /const r = anchoredRange\(bars\.length, visibleRef\.current\(w\) \* LAST_BAR_ANCHOR, w\);/, "the opening view is PR 800's");
  assert.match(src("pages/Structure.tsx"), /gutterPx=\{layers\.includes\("ob"\) \? gutter : 0\}/);
  assert.match(src("pages/Structure.tsx"), /<PartialMark show=\{layers\.includes\("ob"\) && gutter > 0 && obVolPartial\(ch\)\} \/>/, "the mark goes with the column");
});

test("SP-11 the distribution's partial mark (the orchestrator's ruling 2026-12-02): a mono chip and an ⓘ whenever a drawn box has no MT5 volume; none otherwise", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.OB_VOL_PARTIAL_NOTE, "Some order blocks on this chart have no MT5 volume; shares are of the others.");
  assert.deepEqual(["5", "15", "60", "240", "D"].map((tf) => u.obVolPartial(RECORD.charts[tf])), [false, false, false, true, false], "4H: some spans reach the TradingView bars");
  assert.deepEqual([u.obVolPartial(null), u.obVolPartial({ ob_volume: { partial: "yes" } })], [false, false]);
  const page = (tf0) => u.render(({ d }) => u.StructureView({ d, tf0 }), RECORD);
  const h4 = page("240");
  clean(h4);
  for (const s of ["Vol share · partial", 'aria-label="About the partial volume shares"', 'aria-controls="smc-obvol-partial-note"', 'id="smc-obvol-partial-note"', "Some order blocks on this chart have no MT5 volume; shares are of the others.", "chip mono font-normal border-late-fill/30"]) assert.ok(h4.includes(s), s);
  assert.match(h4, /class="hidden max-w-\[520px\][^"]*"><span>Some order blocks/, "the ⓘ text is closed until asked for");
  for (const tf of ["5", "15", "60", "D"]) assert.ok(!page(tf).includes("Vol share · partial"), `${tf}: every drawn box has volume, or none has (no column)`);
  // A chart's zones carry the mark to the column's canvas header too.
  const ch = RECORD.charts["240"];
  const { zones } = u.buildSmcOverlays(ch, ["ob"], ch.ohlcv);
  assert.ok(zones.length > 0 && zones.every((z) => z.vol.partial === true));
  assert.match(src("lib/zones-primitive.ts"), /if \(v0\.partial\) ctx\.fillText\("partial", x0 \+ 5, 21\);/);
});

test("SP-10 SMC_CONFIRM_MODE's chip: 5m confirm (mode) · status and side; no entry; none while off or on an older view", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.confirmChip({ confirm: { mode: "off", status: null } }), null);
  assert.equal(u.confirmChip({}), null, "a view before SMC_CONFIRM_MODE");
  assert.equal(u.confirmChip(RECORD), null, "the fixtures run with the mode off");
  assert.deepEqual(u.confirmChip({ confirm: { mode: "record", side: "BUY", status: "confirmed" } }), { text: "5m confirm (record) · confirmed BUY", tone: "ok" });
  assert.deepEqual(u.confirmChip({ confirm: { mode: "on", side: "SELL", status: "waiting" } }), { text: "5m confirm (on) · waiting SELL", tone: "shadow" });
  assert.deepEqual(u.confirmChip({ confirm: { mode: "on", side: null, status: "unread" } }), { text: "5m confirm (on) · unread", tone: "late" });
  assert.deepEqual(u.confirmChip({ confirm: { mode: "on", side: null, status: null } }), { text: "5m confirm (on) · no entry", tone: "plain" });
  for (const base of [RECORD, OFF]) {
    const html = u.render(u.StructureView, { ...base, confirm: { mode: "record", side: "BUY", status: "confirmed", kind: "BOS", at_ms: 1 } });
    assert.match(html, /5m confirm \(record\) · confirmed BUY/, "shown with the structure on and off");
    clean(html);
  }
});
