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

test("SP-1 NAV, PAGES and the read: Market structure at /#/structure after Harmonics; one GET path", () => {
  const shell = src("components/AppShell.tsx");
  const intel = shell.slice(shell.indexOf('{ title: "Intelligence"'), shell.indexOf('{ title: "Settings"'));
  const labels = [...intel.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(labels[labels.indexOf("Harmonics") + 1], "Market structure");
  assert.match(shell, /\{ label: "Market structure", href: "\/#\/structure", key: "structure", icon: Waypoints \}/);
  const app = src("App.tsx");
  assert.match(app, /import Structure from "\.\/pages\/Structure";/);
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
  assert.ok(all.zones.some((z) => /OB · \d+% vol/.test(z.label)));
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
  assert.match(page, /if \(poll\.data == null\) return <StructureUnread poll=\{poll\} \/>;/, "no data: the unread view (loading, or the error and Retry now)");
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
