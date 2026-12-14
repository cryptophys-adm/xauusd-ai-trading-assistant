// War Room chart, the Structure layer (owner 2026-12-13 via the Orchestrator: "Tambahkan market structure di war room
// chart", then "Setuju, OB dan FVG juga ikut"). UI only: a chip on PriceChart that draws the Market structure page's
// structure, OB & Breakers and FVG layers (the BOS / CHoCH breaks pivot to break, the boxes) of the chart's own timeframe, from the page's own read GET /api/smc-structure; off by default, kept in
// nexus.chartLayers, cleared by Clean; disabled with a title when the view is unread, off, missing or failed; dimmed when
// stale. The view reads the same stored feed series as /api/ohlcv (same open times, same scale), so nothing is offset.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fx = (f) => JSON.parse(read(`test/fixtures/nexus-smc/${f}`));
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { WAR_ROOM_SMC_TF, WAR_ROOM_SMC_LAYERS, warRoomStructure, buildSmcOverlays, STRUCTURE_DRAWN } from "./src/lib/smc"; export { default as PriceChart } from "./src/components/PriceChart"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

const record = fx("smc-record.json");
/** The chart's bars for a view timeframe: the view's own bars (the same stored series /api/ohlcv serves). */
const barsOf = (tf) => record.charts[tf].ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));

test("WS1 each chart timeframe reads the view's own chart: M5 5m, M15 15m, H1 1H, H4 4H, D1 1D; never another one", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual({ ...u.WAR_ROOM_SMC_TF }, { M5: "5", M15: "15", H1: "60", H4: "240", D1: "D" });
  // Exactly the chart's timeframe buttons (PriceChart TFS), each a chart the view serves.
  const tfs = [...src("components/PriceChart.tsx").match(/const TFS = \[(.*)\] as const;/)[1].matchAll(/\["(\w+)", "[^"]+"\]/g)].map((m) => m[1]);
  assert.deepEqual(tfs.sort(), Object.keys(u.WAR_ROOM_SMC_TF).sort());
  for (const tf of Object.values(u.WAR_ROOM_SMC_TF)) assert.ok(record.charts[tf], `the view serves ${tf}`);
  for (const [chartTf, tf] of Object.entries(u.WAR_ROOM_SMC_TF)) {
    const s = u.warRoomStructure(record, chartTf, barsOf(tf));
    assert.equal(s.state, "ok", chartTf);
    // Every line's times are bars of that timeframe's own chart, never another's.
    const own = new Set(record.charts[tf].ohlcv.map((b) => b.time));
    for (const l of s.lines) assert.ok(own.has(l.from) && own.has(l.to), `${chartTf}: ${l.from}→${l.to} on the ${tf} chart's bars`);
    for (const z of s.zones) if (z.from != null) assert.ok(own.has(z.from), `${chartTf}: a box from ${z.from} on the ${tf} chart's bars`);
  }
  assert.notDeepEqual(u.warRoomStructure(record, "M15", barsOf("15")).lines, u.warRoomStructure(record, "H1", barsOf("60")).lines, "M15 and H1 draw their own");
});

test("WS2 structure, OB & Breakers and FVG: the page's own overlays (caps and mitigated fading as there); no EQH/EQL, P/E/D or sweep", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.WAR_ROOM_SMC_LAYERS], ["structure", "ob", "fvg"], "the layer filter: structure, OB & Breakers, FVG in; eq, ped, sweeps out");
  let obs = 0, fvgs = 0;
  for (const [chartTf, tf] of Object.entries(u.WAR_ROOM_SMC_TF)) {
    const ch = record.charts[tf], bars = barsOf(tf);
    const s = u.warRoomStructure(record, chartTf, bars);
    const page = u.buildSmcOverlays(ch, ["structure", "ob", "fvg"], bars);
    assert.deepEqual(s.lines, page.lines, `${chartTf}: buildSmcOverlays' structure lines, as the Market structure page`);
    assert.deepEqual(s.lines, u.buildSmcOverlays(ch, ["structure"], bars).lines, `${chartTf}: the lines are the structure layer's only`);
    // The boxes are the page's own (same ranges, colours, alphas, labels, start bars), without the volume column.
    assert.deepEqual(s.zones, page.zones.map(({ vol, ...z }) => z), `${chartTf}: buildSmcOverlays' OB, breaker and FVG boxes`);
    assert.equal(s.zones.length, ch.order_blocks.length + (ch.breakers ?? []).length + ch.fvgs.length, `${chartTf}: every box the view keeps, no more`);
    for (const z of s.zones) assert.equal(z.vol, undefined, "no volume column on the War Room chart");
    assert.ok(s.lines.length > 0 && s.lines.length <= u.STRUCTURE_DRAWN, chartTf);
    for (const l of s.lines) {
      assert.match(l.label, /^(BOS|CHoCH\+?)( · swing)?$/, `${chartTf}: a structure break's label`);
      assert.equal(l.p0, l.p1, "a level at the break's price");
      assert.ok(l.from <= l.to, "pivot before break");
    }
    for (const z of s.zones) {
      assert.match(z.label, /^((Demand|Supply) (OB|breaker)|FVG [▲▼])$/, `${chartTf}: ${z.label}`);
      assert.ok(z.high > z.low);
      if (/OB$/.test(z.label)) obs++;
      if (/^FVG/.test(z.label)) fvgs++;
    }
    for (const o of ch.order_blocks) {
      const z = s.zones.find((x) => x.low === o.bottom && x.high === o.top && /OB$/.test(x.label));
      assert.ok(z, "the order block's box");
      assert.equal(z.alpha, o.state === "mitigated" ? 0.08 : 0.16, "a mitigated order block fainter, as on the page");
    }
    // The chart carries the other layers; none of them is drawn.
    const rest = u.buildSmcOverlays(ch, ["eq", "ped", "sweeps"], bars);
    assert.ok(rest.zones.length + rest.lines.length + rest.markers.length > 0, `${chartTf}: the fixture has other layers to leave out`);
    for (const x of [...s.lines, ...s.zones]) assert.doesNotMatch(x.label, /EQH|EQL|Premium|Discount|Equilibrium|sweep/i);
    assert.equal(s.markers, undefined, "no sweep markers");
  }
  assert.ok(obs > 0 && fvgs > 0, "the fixture draws order blocks and FVGs");
  // A mitigated order block stays drawn, fainter (the fixture's are all active: mitigate one).
  const ch60 = record.charts["60"], ob0 = ch60.order_blocks[0];
  const mit = { ...record, charts: { ...record.charts, "60": { ...ch60, order_blocks: [{ ...ob0, state: "mitigated" }, ...ch60.order_blocks.slice(1)] } } };
  const z0 = u.warRoomStructure(mit, "H1", barsOf("60")).zones.find((z) => z.low === ob0.bottom && z.high === ob0.top && /OB$/.test(z.label));
  assert.equal(z0.alpha, 0.08, "mitigated: fainter, still drawn");
});

test("WS3 null-safe: unread, failed, intel views off, no view, an error answer, SMC off and empty charts draw nothing", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const bars = barsOf("60");
  const cases = [
    [undefined, null, "unread"], [null, null, "unread"], [null, "HTTP 502", "error"],
    [fx("smc-intel-off.json"), null, "off"], [{ status: "not_found" }, null, "missing"],
    [fx("smc-error.json"), null, "error"], [{}, null, "error"], ["oops", null, "error"],
    [fx("smc-off.json"), null, "off"], [fx("smc-empty.json"), null, "empty"],
    [{ ...record, charts: null }, null, "empty"], [{ ...record, charts: { "60": { structure: [{ price: "x" }] } } }, null, "empty"]
  ];
  for (const [d, err, state] of cases) {
    const s = u.warRoomStructure(d, "H1", bars, err);
    assert.equal(s.state, state, JSON.stringify(d)?.slice(0, 60));
    assert.deepEqual(s.lines, [], "nothing drawn");
    assert.deepEqual(s.zones, [], "no box drawn");
    assert.match(s.title, /^Structure: /, "a short title");
    assert.doesNotMatch(s.title, /OANDA|FX_IDC|PEPPERSTONE|ICMARKETS|EXNESS/i, "no feed or venue name");
  }
  assert.match(u.warRoomStructure(null, "H1", bars, "HTTP 502").title, /HTTP 502/);
  assert.equal(u.warRoomStructure(record, "W1", bars).state, "empty", "a timeframe the view does not serve draws nothing");
  assert.equal(u.warRoomStructure(record, "H1", []).state, "empty", "no bars yet, nothing drawn");
});

test("WS4 PriceChart: one more GET (the page's /api/smc-structure), no write; off by default, kept, cleared by Clean; disabled and dimmed", () => {
  const s = src("components/PriceChart.tsx"), c = code(s);
  // Reads: the candles, the chart plane and now the structure view (SMC_READS, the Market structure page's own); no write.
  assert.equal((c.match(/\bget</g) ?? []).length, 2, "the candles and the chart plane, as before");
  assert.match(c, /get<[^\n]*>\(`\/api\/ohlcv\?timeframe=\$\{tf\}&limit=400`, CHART_READ\);/);
  assert.match(c, /`\/api\/hud\/levels\?tf=\$\{planeTf\}`, CHART_READ\);/);
  assert.equal((c.match(/usePoll\(/g) ?? []).length, 1);
  assert.match(c, /const smcPoll = usePoll\(\(\) => intelGet\(SMC_READS, "smc"\), SMC_READS\.smc\.everyMs\);/);
  assert.match(src("lib/intel.ts"), /smc: \{ path: "\/api\/smc-structure", everyMs: 120_000, chart: false \}/);
  assert.doesNotMatch(c, /\bfetch\(|method:|"POST"|postSwitch|readDated|getDated/, "no write, no other read path");
  // Off by default, like Liquidity and Session; kept in nexus.chartLayers; Clean and the Standard preset clear it, Full sets it.
  assert.match(c, /const DEFAULT_LAYERS: Layers = \{ bands: true, volume: true, vwap: false, liquidity: false, session: false, structure: false, fib: "auto" \};/);
  assert.match(c, /const next: Layers = \{ bands: false, volume: false, vwap: false, liquidity: false, session: false, structure: false, fib: "off" \};/, "Clean");
  assert.match(c, /const next: Layers = \{ bands: true, volume: true, vwap: false, liquidity: false, session: false, structure: false, fib: "auto" \};/, "the Standard preset");
  assert.match(c, /const next: Layers = \{ bands: true, volume: true, vwap: true, liquidity: true, session: true, structure: true, fib: "on" \};/, "Full");
  assert.match(c, /onClick=\{\(\) => setLayer\("structure", !layers\.structure\)\}>Structure<\/button>/);
  assert.match(c, /localStorage\.setItem\("nexus\.chartLayers", JSON\.stringify\(next\)\)/);
  // Disabled with the view's title when unread, off, missing or failed; dimmed and then dropped as the plan is (planMark).
  assert.match(c, /const structure = warRoomStructure\(smcPoll\.data, tf, bars, smcPoll\.error\);/);
  assert.match(c, /const structureUsable = structure\.state === "ok" \|\| structure\.state === "empty";/);
  assert.match(c, /disabled=\{!structureUsable\}/);
  assert.match(c, /const smcMark = planMark\(smcFacts, localNow\(\)\);/);
  assert.match(c, /const shown = layers\.structure && structure\.state === "ok" && smcMark\.show;/);
  assert.match(c, /smcMark\.dim \? \{ \.\.\.l, alpha: \(l\.alpha \?\? 0\.95\) \* 0\.5 \} : l/);
  assert.match(c, /structureRef\.current = new LinesPrimitive\(/);
  assert.match(c, /structureZonesRef\.current = new ZonesPrimitive\("anchored"\);/);
  assert.match(c, /structureZonesRef\.current\?\.setZones\(shown \? structure\.zones\.map\(\(z\) => \(smcMark\.dim \? \{ \.\.\.z, alpha: z\.alpha \* 0\.5 \} : z\)\) : \[\]\);/, "boxes shown and dimmed as the lines are");
  // No feed or venue name rendered on the chart (owner rule): the title is the symbol only.
  assert.doesNotMatch(c, />XAUUSD · OANDA</);
  assert.match(c, /text-slate-100">XAUUSD<\/span>/);
});

test("WS5 the chart renders the Structure chip: off, and disabled with its reason until the view is read", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const html = u.renderToStaticMarkup(u.createElement(u.PriceChart));
  const chip = html.match(/<button[^>]*data-layer="structure"[^>]*>Structure<\/button>/)?.[0];
  assert.ok(chip, "the chip");
  assert.match(chip, /aria-pressed="false"/, "off by default");
  assert.match(chip, /disabled=""/, "not read yet");
  assert.match(chip, /data-structure="unread"/);
  assert.match(chip, /title="Structure: not read yet"/);
  assert.doesNotMatch(html, /OANDA/, "no feed or venue name rendered");
});

test("WS6 the Zones + Bands + Volume preset is \"Standard\" (no clash with the Structure chip); a saved choice from before still shows as it", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const c = code(src("components/PriceChart.tsx"));
  assert.match(c, /onClick=\{\(\) => applyPreset\("standard"\)\} title="Standard confluence: Zones, Bands, Volume"[^>]*>Standard<\/button>/);
  assert.doesNotMatch(c, /applyPreset\("structure"\)|>Structure<\/button>[\s\S]*>Structure<\/button>/, "one control named Structure: the layer chip");
  // The preset is never stored; it is read back from the stored layers. Render with a viewer's saved choices.
  const render = (store) => {
    const prev = globalThis.localStorage;
    globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem() {}, removeItem() {} };
    try { return u.renderToStaticMarkup(u.createElement(u.PriceChart)); } finally { if (prev === undefined) delete globalThis.localStorage; else globalThis.localStorage = prev; }
  };
  const presetOn = (html, label) => new RegExp(`<button[^>]*class="[^"]*bg-cyan-400/20[^"]*"[^>]*>${label}</button>`).test(html);
  // Saved before the Structure layer existed (no structure key), with the old Structure preset's layers: shows as Standard.
  const legacy = render({ "nexus.chartLayers": JSON.stringify({ bands: true, volume: true, vwap: false, liquidity: false, session: false, fib: "auto" }), "nexus.chartZones": "on" });
  assert.ok(presetOn(legacy, "Standard"), "a legacy saved Standard choice");
  assert.match(legacy.match(/<button[^>]*data-layer="structure"[^>]*>/)[0], /aria-pressed="false"/, "the Structure layer off for it");
  // Defaults (nothing saved): Standard. Clean and Full saved: those.
  assert.ok(presetOn(render({}), "Standard"), "the default is Standard");
  assert.ok(presetOn(render({ "nexus.chartLayers": JSON.stringify({ bands: false, volume: false, vwap: false, liquidity: false, session: false, fib: "off" }), "nexus.chartZones": "off" }), "Clean"), "a legacy Clean");
  const full = render({ "nexus.chartLayers": JSON.stringify({ bands: true, volume: true, vwap: true, liquidity: true, session: true, structure: true, fib: "on" }), "nexus.chartZones": "on" });
  assert.ok(presetOn(full, "Full") && !presetOn(full, "Standard"), "Full");
  assert.ok(!presetOn(render({ "nexus.chartLayers": JSON.stringify({ structure: true }) }), "Standard"), "Standard plus the Structure layer is no preset");
});
