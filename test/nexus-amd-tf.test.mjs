// AMD per timeframe, the Nexus part (owner 2026-12-02: "intelligence panel AMD dan SMC juga harus mengakomodir timeframe
// lainnya 1H, 4H, dan 1D"; then "perlu ditambahkan tf 5m sebagai konfirmasi di semua keputusan", display only, and
// "belum muncul premium & discount"): the AMD page's tabs 5m, 15m, 1H, 4H and 1D (the Market structure page's tabs, one
// component, components/TfTabs.tsx, now with 5m too), each tab's read (GET /api/amd, /api/amd?tf=5m|1h|4h|1d), a grey
// "Not calibrated" chip with its ⓘ off 15m, the shadow agents 15m only, a tab with too few bars as its empty state, and the
// Market structure page's P/E/D bands from the server's edges. No room page shows an AMD or SMC card. Fixtures: test/support/nexus-amd-tf-seed.mjs over the real
// view; the 15m tab's are test/fixtures/nexus-amd-inputs/*.json (today's body).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fx = (dir, f) => JSON.parse(read(`test/fixtures/${dir}/${f}`));
const M5 = fx("nexus-amd-tf", "amd-5m.json"), H1 = fx("nexus-amd-tf", "amd-1h.json"), H4 = fx("nexus-amd-tf", "amd-4h.json"), D1 = fx("nexus-amd-tf", "amd-1d.json"), FEW = fx("nexus-amd-tf", "amd-1h-few.json");
const M15 = fx("nexus-amd-inputs", "amd-booleans.json"), OLD = fx("nexus-intel", "amd.json");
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
        'export { AmdView, AmdUnread, UncalibratedChip } from "./src/pages/Amd";',
        'export { StructureView } from "./src/pages/Structure";',
        'export { buildSmcOverlays, defaultSmcTf, ALL_LAYERS, PED_ALPHA, DEFAULT_TF_ORDER } from "./src/lib/smc";',
        'export { T } from "./src/lib/tokens";',
        'export { default as TfTabs } from "./src/components/TfTabs";',
        'export { AMD_READS, AMD_TF_READ, AMD_TF_PARAM, AMD_NEXT_LABEL, AMD_UNCALIBRATED_HINT, AMD_TF_INPUTS_HINT, AMD_AGENTS_15M_ONLY, TF_KEYS, CHART_TF_KEYS, CHART_TF_LABEL, allowedPaths, amdBodyTf, amdCalibrated } from "./src/lib/intel";',
        'export { render, VIEWS, AMD_TF_VIEWS } from "./scripts/render-entry";'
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
const attr = (t) => t.replace(/&/g, "&amp;").replace(/'/g, "&#x27;");
const TAB_ON = (k) => `data-tf="${k}" class="mono rounded-md border px-2.5 py-1 text-[11px] transition border-cyan-400/50 bg-cyan-400/15 text-cyan-200"`;
const page = (u, d, tf0) => u.render(({ d }) => u.AmdView({ d, tf0 }), d);

test("AMDTFUI-1 the reads: one allow-listed GET per tab (15m today's /api/amd; 5m, 1H, 4H, 1D with ?tf=); the page reads the open tab, again from empty on a change", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.TF_KEYS, ["15", "60", "240", "D"], "the Chart patterns and Harmonics pages' keys are unchanged");
  assert.deepEqual(u.CHART_TF_KEYS, ["5", "15", "60", "240", "D"], "5m first in tab order");
  assert.deepEqual(u.CHART_TF_KEYS.map((k) => u.CHART_TF_LABEL[k]), ["5m", "15m", "1H", "4H", "1D"]);
  assert.deepEqual(u.AMD_TF_READ, { "5": "amd5", "15": "amd", "60": "amd60", "240": "amd240", D: "amdD" });
  assert.deepEqual(u.CHART_TF_KEYS.map((k) => u.AMD_READS[u.AMD_TF_READ[k]].path), ["/api/amd?tf=5m", "/api/amd", "/api/amd?tf=1h", "/api/amd?tf=4h", "/api/amd?tf=1d"]);
  assert.deepEqual(u.CHART_TF_KEYS.map((k) => u.AMD_TF_PARAM[k]), ["5m", "15m", "1h", "4h", "1d"]);
  for (const k of ["amd", "amd5", "amd60", "amd240", "amdD"]) assert.deepEqual([u.AMD_READS[k].everyMs, u.AMD_READS[k].chart], [60_000, false]);
  // Today's reads are untouched.
  assert.equal(u.AMD_READS.candles.path, "/api/ohlcv?timeframe=M15&limit=160");
  assert.equal(u.allowedPaths(u.AMD_READS).length, 8);
  const amd = src("pages/Amd.tsx");
  assert.match(amd, /const \[tf, setTf\] = useState<ChartTf>\("15"\);\n\s+const amd = usePoll\(\(\) => intelGet\(R, AMD_TF_READ\[tf\]\), R\.amd\.everyMs, \[tf\]\);/);
  assert.doesNotMatch(amd, /\bfetch\(|method: "POST"|\bget\(["`]/, "GET of allow-listed reads only, through intelGet");
  // The body's tab: its `tf` (15m has none).
  assert.deepEqual([M15, OLD, M5, H1, H4, D1, null, { tf: "1m" }].map(u.amdBodyTf), ["15", "15", "5", "60", "240", "D", "15", "15"]);
  assert.deepEqual([M15, OLD, M5, H1, H4, D1, FEW].map(u.amdCalibrated), [true, true, false, false, false, false, false], "a missing field reads as calibrated");
});

test("AMDTFUI-2 one tab component for both pages: Market structure and AMD use components/TfTabs.tsx, the same look", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const st = src("pages/Structure.tsx"), amd = src("pages/Amd.tsx");
  for (const s of [st, amd]) assert.match(s, /import TfTabs from "\.\.\/components\/TfTabs";/);
  assert.match(st, /<TfTabs active=\{activeTf\} onPick=\{setTf\} count=\{\(k\) => arr\(d\?\.charts\?\.\[k\]\?\.structure\)\.length\} \/>/);
  for (const s of [st, amd]) assert.doesNotMatch(s, /bg-cyan-400\/15 text-cyan-200/, "no tab markup of its own");
  // The Market structure tabs keep their counts; the AMD tabs have none.
  const smc = fx("nexus-smc", "smc-record.json");
  const sh = u.render(({ d }) => u.StructureView({ d, tf0: "240" }), smc);
  assert.ok(sh.includes(TAB_ON("240")));
  assert.match(text(sh), new RegExp(`^.*5m \\(${smc.charts["5"].structure.length}\\) 15m \\(${smc.charts["15"].structure.length}\\) 1H \\(${smc.charts["60"].structure.length}\\)`));
  const ah = page(u, H4, "240");
  assert.ok(ah.includes(TAB_ON("240")));
  assert.match(text(ah), /5m 15m 1H 4H 1D/);
  assert.equal((ah.match(/data-tf="/g) ?? []).length, 5);
});

test("AMDTFUI-3 each tab renders its reading: 1H, 4H, 1D with their charts, the next chart's ATR, the bias one step up; the shadow agents 15m only", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const cases = [
    [M5, "5", "5m", "15m", "HTF bias ▼ BEARISH"],
    [H1, "60", "1H", "4H", "HTF bias ▲ BULLISH"],
    [H4, "240", "4H", "1D", "HTF bias ▼ BEARISH"],
    [D1, "D", "1D", "1W", "HTF bias · none above 1D"]
  ];
  for (const [d, k, label, next, bias] of cases) {
    const h = page(u, d, k);
    clean(h);
    const t = text(h);
    assert.ok(h.includes(TAB_ON(k)), label);
    for (const s of [`ICT/SMC Power of 3 · ${label} · Read-only`, `AMD structure on ${label} chart`, `Width (${next} ATR)`, `Price / ATR ${label}`, bias, "Corroboration · 15m only", "amd_distribution · 15m only", "Shadow strategy: 15m only", "DISTRIBUTION"]) assert.ok(t.includes(s), `${label}: ${s}`);
    assert.ok(h.includes(`title="${attr(u.AMD_TF_INPUTS_HINT)}"`));
    assert.ok(h.includes(`title="${attr(u.AMD_AGENTS_15M_ONLY)}"`) || t.includes(u.AMD_AGENTS_15M_ONLY));
    for (const s of ["Recent shadow setups", "Long shadow plan", "Lens B sweep", 'data-variant="amd_distribution_15r"', "AMD structure on 15m chart"]) assert.ok(!h.includes(s), `${label}: no ${s}`);
  }
  // The heading says which chart; a tab whose body has not arrived yet loads, never shows another tab's reading.
  const loading = page(u, M15, "240");
  assert.ok(text(loading).includes("Loading the 4H AMD view"));
  assert.doesNotMatch(loading, /Shadow strategy|DISTRIBUTION/);
});

test("AMDTFUI-4 not calibrated: a grey chip with an ⓘ (AMD defaults were tuned on 15m bars) on 1H, 4H and 1D; none on 15m", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.match(u.AMD_UNCALIBRATED_HINT, /^AMD defaults were tuned on 15m bars\./);
  const chip = '<span data-amd-calibrated="false" class="inline-flex items-center gap-1.5"><span class="chip border-off-fill/30 bg-off-fill/8 text-off">Not calibrated</span>';
  for (const [d, k] of [[M5, "5"], [H1, "60"], [H4, "240"], [D1, "D"], [FEW, "60"]]) {
    const h = page(u, d, k);
    assert.ok(h.includes(chip), k);
    assert.ok(h.includes(`title="${attr(u.AMD_UNCALIBRATED_HINT)}"`), k);
  }
  for (const d of [M15, OLD]) {
    const h = page(u, d);
    assert.ok(!h.includes("Not calibrated") && !h.includes("data-amd-calibrated"), "15m: calibrated, no chip");
  }
  assert.equal(u.render(() => u.UncalibratedChip({ d: M15 }), null), "");
});

test("AMDTFUI-5 a tab with too few bars shows its empty state, not an error; a tab with no bars shows the chart's empty state", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h = page(u, FEW, "60");
  clean(h);
  const t = text(h);
  assert.ok(t.includes("Too few closed 1H bars"));
  assert.ok(t.includes("AMD reads at least 40 closed 1H feed bars; this chart has 20."));
  assert.doesNotMatch(h, /Accumulation box|text-fault|Retry now/);
  const none = { ...FEW, ohlcv: [], bar_close: null, price: null, atr_tf: null, atr_next: null };
  const hn = page(u, none, "60");
  clean(hn);
  assert.ok(text(hn).includes("No 1H candles yet"));
  assert.ok(text(hn).includes("this chart has 0"));
});

test("AMDTFUI-6 the 15m tab is today's page with the tabs above it; the unread page keeps its tabs", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h = page(u, M15);
  clean(h);
  const t = text(h);
  assert.ok(h.includes(TAB_ON("15")));
  for (const s of ["ICT/SMC Power of 3 · 15m · Read-only", "AMD cycle & 5 pillars", "Width (1H ATR)", "Price / ATR 15m", "AMD structure on 15m chart", "Shadow strategy (amd_distribution)", "Recent shadow setups", "amd_distribution · suspended", "HTF bias ▲ BULLISH Lens B sweep · ▲ BULLISH GMI absorption · none"]) assert.ok(t.includes(s), s);
  // Nothing else was added to the 15m page: the tabs sit between the title row and the chips.
  assert.ok(h.indexOf('data-tf="15"') > h.indexOf("Read-only") && h.indexOf('data-tf="D"') < h.indexOf("DISTRIBUTION"));
  const un = u.render(() => u.AmdUnread({ poll: { data: null, error: "/api/amd?tf=1d 500 amd_unavailable", loading: false, busy: false, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 60_000, refresh() {}, nudge() {} }, tf: "D", onTf() {} }), null);
  assert.ok(un.includes(TAB_ON("D")));
  assert.ok(text(un).includes("ICT/SMC Power of 3 · 1D · Read-only"));
  assert.ok(!u.render(() => u.AmdUnread({ poll: { data: null, error: null, loading: true } }), null).includes("data-tf="), "no tabs without a page to switch");
});

test("AMDTFUI-7 the render check registers the tab views, each rendered from its tf0, with shows and hides; the 15m views are kept", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.AMD_TF_VIEWS.map((v) => v.name), ["AmdTf5m", "AmdTf1H", "AmdTf4H", "AmdTf1D", "AmdTfFewBars", "AmdTfLoading", "AmdTf15Tabs", "AmdUnreadTabs"]);
  for (const e of u.AMD_TF_VIEWS) {
    assert.ok(u.VIEWS.includes(e), `${e.name} in the registry`);
    const h = u.render(e.View, e.fixture);
    clean(h);
    for (const s of e.shows ?? []) assert.ok(h.includes(s), `${e.name} shows ${s}`);
    for (const s of e.hides ?? []) assert.ok(!h.includes(s), `${e.name} hides ${s}`);
  }
  const names = u.VIEWS.map((v) => v.name);
  for (const n of ["StructureRecord5m", "StructurePed5", "StructurePed15", "StructurePed60", "StructurePed240", "StructurePedD", "AmdView", "AmdViewModeOff", "AmdViewIntelOff", "AmdUnread500", "AmdInputsBooleans", "AmdInputsSigned", "AmdInputsVariantHealthy", "AmdInputsVariantZeroSetups", "AmdInputsNoVariant"]) assert.ok(names.includes(n), n);
  const entry = read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx");
  assert.match(entry, /const amdTfView = \(tf0: "5" \| "15" \| "60" \| "240" \| "D"\) => \(\{ d \}: \{ d: any \}\) => <AmdView d=\{d\} agents=\{orbAgents\} tf0=\{tf0\} \/>;/);
});

test("AMDTFUI-8 house rules: no hex colour, no palette green/red, no issue-hash in lib/intel.ts comments (LQ11); Zones.tsx untouched; no AMD or SMC card on a room page (the War Room chart's Structure layer the one SMC read)", () => {
  for (const f of ["pages/Amd.tsx", "components/TfTabs.tsx", "lib/intel.ts"]) {
    const s = src(f);
    // Amd.tsx's older comments cite issues as "#755"; a colour is a quoted hex.
    assert.doesNotMatch(s, f === "pages/Amd.tsx" ? /["'`(]#[0-9a-f]{3,6}\b/i : /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/i, `${f}: no hex`);
    assert.doesNotMatch(s, /\b(?:emerald|rose|green|red)-\d/, `${f}: no Tailwind palette colour`);
  }
  assert.doesNotMatch(src("lib/intel.ts"), /#[0-9a-fA-F]{3,6}\b/, "LQ11");
  for (const f of ["pages/Amd.tsx", "components/TfTabs.tsx"]) assert.doesNotMatch(src(f), /pages\/Zones|from "\.\/Zones"/);
  // The rooms (War Room and its panels) read no AMD view, and no SMC view but one: the tabs live on the two Intelligence pages.
  // The owner's War Room Structure layer (13 Dec) is the one exception: the chart reads the SMC view through SMC_READS
  // for its BOS / CHoCH lines only, pinned in nexus-war-room-structure.test.mjs (WS4).
  const pages = readdirSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/pages/", import.meta.url)).filter((f) => f.endsWith(".tsx"));
  const comps = readdirSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/components/", import.meta.url)).filter((f) => f.endsWith(".tsx"));
  const files = [...pages.map((f) => `pages/${f}`), ...comps.map((f) => `components/${f}`)];
  const readers = files.filter((f) => /AMD_READS|SMC_READS|\/api\/amd|\/api\/smc-structure/.test(src(f)));
  assert.deepEqual(readers.sort(), ["components/PriceChart.tsx", "pages/Amd.tsx", "pages/Structure.tsx"]);
  const amdReaders = files.filter((f) => /AMD_READS|\/api\/amd/.test(src(f)));
  assert.deepEqual(amdReaders.sort(), ["pages/Amd.tsx"], "no room reads the AMD view");
  const chart = src("components/PriceChart.tsx");
  const chartCode = chart.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.doesNotMatch(chartCode, /\/api\/smc-structure|AMD_READS/, "the chart reads the SMC view only through SMC_READS");
  assert.match(chartCode, /const smcPoll = usePoll\(\(\) => intelGet\(SMC_READS, "smc"\), SMC_READS\.smc\.everyMs\);/);
  assert.equal((chartCode.match(/SMC_READS/g) ?? []).length, 3, "the import and one usePoll(intelGet(SMC_READS, \"smc\"), SMC_READS.smc.everyMs)");
});

test("AMDTFUI-9 P/E/D on every chart, 5m included: three labelled display bands from the server (high, mid, low, each ±5% of the range), from the swing range's first bar; the chip on by default; 15m stays the default tab", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const smc = fx("nexus-smc", "smc-record.json");
  assert.ok(u.ALL_LAYERS.includes("ped"), "the P/E/D chip is on by default");
  for (const tf of ["5", "15", "60", "240", "D"]) {
    const ch = smc.charts[tf];
    const bars = ch.ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
    const r = ch.range;
    const ped = u.buildSmcOverlays(ch, ["ped"], bars).zones;
    assert.deepEqual(ped.map((z) => [z.label, z.low, z.high, z.from, z.alpha]), [
      ["Premium", r.premium_band[0], r.premium_band[1], r.start_time, u.PED_ALPHA],
      ["Equilibrium", r.eq_band[0], r.eq_band[1], r.start_time, u.PED_ALPHA],
      ["Discount", r.discount_band[0], r.discount_band[1], r.start_time, u.PED_ALPHA]
    ], `${tf}: the server's numbers, not recomputed`);
    assert.deepEqual(ped.map((z) => z.color), [u.T.bearFill, u.T.neutralFill, u.T.bullFill]);
    for (const z of ped) assert.ok(Math.abs((z.high - z.low) - 0.1 * (r.swing_high - r.swing_low)) < 0.02, `${tf} ${z.label}: 10% of the range wide`);
    assert.ok(ped[0].low < r.swing_high && ped[0].high > r.swing_high && ped[2].low < r.swing_low && ped[2].high > r.swing_low, "around the high and the low");
    assert.ok(ped.every((z) => !z.outline), "filled, semi-transparent bands");
    assert.ok(u.PED_ALPHA > 0.09 && u.PED_ALPHA <= 0.25, "quiet, but visible");
    // On by default: the default layers draw them too, and the facts keep "premium · 66%".
    assert.equal(u.buildSmcOverlays(ch, u.ALL_LAYERS, bars).zones.filter((z) => ["Premium", "Equilibrium", "Discount"].includes(z.label)).length, 3);
    const h = u.render(({ d }) => u.StructureView({ d, tf0: tf }), smc);
    assert.ok(text(h).includes(`${ch.reading.range_location} · ${Math.round(ch.reading.pct_in_range * 100)}%`), tf);
    assert.match(h, /aria-pressed="true"[^>]*><span>P\/E\/D<\/span>/);
  }
  // An older answer (no bands): the halves as before, faint, over the whole chart.
  const ch = smc.charts["15"];
  const { premium_band, eq_band, discount_band, start_time, ...old } = ch.range;
  const bars = ch.ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  assert.deepEqual(u.buildSmcOverlays({ ...ch, range: old }, ["ped"], bars).zones.map((z) => [z.low, z.high, z.from]), [[old.premium[0], old.premium[1], undefined], [old.equilibrium[0], old.equilibrium[1], undefined], [old.discount[0], old.discount[1], undefined]]);
  // The default tab stays 15m though 5m comes first; 5m opens when it is the only chart with structure.
  assert.deepEqual(u.DEFAULT_TF_ORDER, ["15", "60", "240", "D", "5"]);
  assert.equal(u.defaultSmcTf(smc), "15");
  assert.ok(u.render(({ d }) => u.StructureView({ d }), smc).includes("Structure chart · 15m"));
  assert.equal(u.defaultSmcTf({ charts: { "5": { structure: [{}] }, "15": { structure: [] } } }), "5");
  assert.equal(u.defaultSmcTf({ charts: {} }), "15");
});
