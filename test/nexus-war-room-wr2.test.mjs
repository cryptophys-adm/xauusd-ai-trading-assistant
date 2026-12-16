// WR2 (owner "Ok semua", 2026-12-06, after the mockup https://claude.ai/artifact/9gSzYoDxukRNzhpBbh9LWL): the War Room
// cleaned up and the Macro witness's evidence under Fundamental › Macro Room. The UI reads `counts` and `parts` from the
// decision record, so it is right before and after the engine's SW1/SW1b (STRATEGY as context; MACRO and MACRO_DRIVERS
// merged), whichever merges first.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fx = (n) => JSON.parse(read(`test/fixtures/nexus-wr2/${n}.json`));

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/witnesses"; export * from "./src/lib/macroWitness"; export { WitnessBoard, QuorumMeter } from "./src/components/WitnessBoard"; export { MacroWitnessView } from "./src/components/MacroWitness"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = (u, View, props) => u.renderToStaticMarkup(u.createElement(View, props));
const W = (key, extra = {}) => ({ key, label: key, weight: 0.1, available: true, stale: false, lean: 0.3, ...extra });

test("WR2-1 who votes: the record's counts first (false never counts), else the engine's older rule", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.witnessStatus(W("STRATEGY", { counts: false })), "not_counted");
  assert.equal(u.witnessStatus(W("STRATEGY")), "counts", "a record before SW1 (no field) counts it as before");
  assert.equal(u.witnessStatus(W("D1", { counts: true, lean: 0.05 })), "neutral");
  assert.equal(u.witnessStatus(W("D1", { stale: true })), "stale");
  assert.equal(u.witnessStatus(W("SESSION", { available: false, lean: null, counts: false })), "context", "the session stays context, whatever counts says");
  assert.equal(u.witnessStatus(W("CALENDAR", { available: false, lean: null })), "context");
  assert.equal(u.witnessStatus(W("NEWS", { lean: null })), "no_data");
  assert.equal(u.isCounting(W("STRATEGY", { counts: false })), false);
  assert.equal(u.isCounting(W("H1", { weight: 0 })), false, "no weight, no vote");
});

test("WR2-2 the board and the split, before and after SW1: STRATEGY votes, then is context; its weight leaves the technical share", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const before = fx("conclusion-before-sw1").engine, after = fx("conclusion-after-sw1").engine;
  const b0 = u.witnessBoard(before.witnesses), b1 = u.witnessBoard(after.witnesses);
  assert.ok(b0.counting.some((r) => r.key === "STRATEGY"), "before: a voter");
  assert.ok(!b1.counting.some((r) => r.key === "STRATEGY") && b1.context.some((r) => r.key === "STRATEGY" && r.status === "not_counted"), "after: context");
  for (const b of [b0, b1]) {
    const shares = b.counting.reduce((t, r) => t + r.share, 0);
    assert.ok(Math.abs(shares - 1) < 1e-9, "the voters' shares make the whole vote");
    assert.deepEqual(b.counting.map((r) => r.weight), [...b.counting.map((r) => r.weight)].sort((x, y) => y - x), "heaviest first");
  }
  assert.deepEqual(b0.context.map((r) => r.key), ["CALENDAR", "SESSION"]);
  // After the Macro merge: one Macro voter, no Macro 24h row.
  assert.ok(b1.counting.some((r) => r.key === "MACRO") && !b1.counting.some((r) => r.key === "MACRO_DRIVERS"));
  assert.ok(b0.counting.some((r) => r.key === "MACRO_DRIVERS"), "a record before the merge still shows its two cards");
  // The split: a counts: false witness is in neither side (before WR2, STRATEGY's weight stayed in the technical share).
  const withStrategy = [W("D1", { lean: 0.4 }), W("STRATEGY", { lean: 1, weight: 0.5 })];
  assert.equal(u.biasSplit(withStrategy).tech.lean.toFixed(3), ((0.1 * 0.4 + 0.5 * 1) / 0.6).toFixed(3));
  assert.ok(Math.abs(u.biasSplit([withStrategy[0], { ...withStrategy[1], counts: false }]).tech.lean - 0.4) < 1e-12);
  assert.deepEqual(u.witnessBoard(null), { counting: [], context: [], total: 0 });
  assert.deepEqual(u.biasSplit(null), { tech: null, fund: null });
});

test("WR2-3 the Macro evidence: merged (parts), a stale part left out, and a record from before the merge (two cards)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const merged = u.macroEvidence(fx("conclusion-after-sw1").engine.witnesses);
  assert.equal(merged.merged, true);
  assert.equal(merged.counts, true);
  assert.deepEqual([merged.room.confidence, merged.drivers.summary], [0.58, "DXY −0.3% over 24h, US 10Y −4 bp"]);
  const stale = u.macroEvidence(fx("conclusion-after-sw1-stale-drivers").engine.witnesses);
  assert.equal(stale.drivers.stale, true);
  const two = u.macroEvidence(fx("conclusion-before-sw1").engine.witnesses);
  assert.equal(two.merged, false);
  // Combined the way the merged card is: the weight-blended mean of the counting parts.
  const ws = fx("conclusion-before-sw1").engine.witnesses;
  const m = ws.find((w) => w.key === "MACRO"), d = ws.find((w) => w.key === "MACRO_DRIVERS");
  assert.ok(Math.abs(two.lean - (m.weight * m.lean + d.weight * d.lean) / (m.weight + d.weight)) < 1e-9);
  assert.equal(two.weight.toFixed(4), (m.weight + d.weight).toFixed(4));
  assert.equal(u.macroEvidence([W("D1")]), null, "no Macro witness, no panel");
  assert.equal(u.macroEvidence(undefined), null);
});

test("WR2-4 the views: the voters with their shares, context set apart (Strategy with its lean), Macro linking to the Macro Room; the panel's parts", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const after = html(u, u.WitnessBoard, { witnesses: fx("conclusion-after-sw1").engine.witnesses });
  for (const t of ["Signal sources that vote (", "Context, not counted (", "context, not counted", 'href="/#/fundamental-analysis"', "data-witness-context"]) assert.ok(after.includes(t), t);
  assert.ok(!after.includes("Macro 24h"));
  const before = html(u, u.WitnessBoard, { witnesses: fx("conclusion-before-sw1").engine.witnesses });
  assert.ok(before.includes("Macro 24h") && before.includes(">Strategy<"), "the old record's own cards");
  assert.ok(!/·/.test(after.replace(/title="[^"]*"/g, "")), "no middle-dot strings in the board's text");
  const q = html(u, u.QuorumMeter, { q: fx("conclusion-after-sw1").engine.quorum, need: 0.5 });
  for (const t of ["Weighted vote", "+24", "▲ 71%", "▼ 29%", "needs &gt; 50% a side", "bg-bull-fill", "bg-neutral-fill", "bg-bear-fill"]) assert.ok(q.includes(t), t);
  const panel = html(u, u.MacroWitnessView, { witnesses: fx("conclusion-after-sw1-stale-drivers").engine.witnesses });
  for (const t of ["Macro signal source", "Macro War Room", "Drivers: DXY and US 10Y", "left out, stale", "confidence", 'data-macro-witness="merged"']) assert.ok(panel.includes(t), t);
  assert.ok(html(u, u.MacroWitnessView, { witnesses: fx("conclusion-before-sw1").engine.witnesses }).includes("predates the merge"));
  assert.equal(html(u, u.MacroWitnessView, { witnesses: [] }), "");
});

test("WR2-5 the War Room's structure: decision → why → plan → context; no dropped card left; the Macro Room opens with the witness", () => {
  const gd = src("components/GlobalDecision.tsx");
  const view = gd.slice(gd.indexOf("function EngineView("), gd.indexOf("export default function GlobalDecision"));
  const at = (s) => view.indexOf(s);
  assert.ok(at("data-decision-hero") < at('title="Why"') && at('title="Why"') < at('title="Plan"') && at('title="Plan"') < at("What the council read") && at("What the council read") < at("data-decision-footer"));
  assert.ok(view.includes("<QuorumMeter") && view.includes("<WitnessBoard") && view.includes("<GuardrailSummary"));
  assert.ok(!/ · /.test(view.replace(/\{\/\*[\s\S]*?\*\/\}/g, "")), "no middle-dot meta strings in the engine view");
  const ap = src("components/AssistantPanel.tsx");
  for (const gone of ["function TrendLadder", "function ConsensusCard", "function MacroDrivers", "function useLadder", "SentimentGauge", "Donut"]) assert.ok(!ap.includes(gone), gone);
  const tp = src("components/ThreadsPanel.tsx");
  // N2a (owner 2026-12-06): the tab bar stays News | 15m | 1H | 4H | D1, opening on News; WR2 adds each room's call.
  assert.match(tp, /\{TABS\.map\(/);
  assert.doesNotMatch(tp, /ROOM_TABS|>Open News</);
  assert.match(tp, /function useRoomCalls\(\)/, "each room tab carries its call");
  const corr = src("pages/Correlations.tsx");
  // N3a (owner 2026-12-06): the Macro witness moved to Fundamental › Analysis; Macro Room links to it and keeps its narrative.
  assert.doesNotMatch(corr, /<MacroWitness/);
  assert.match(corr, /href="\/#\/fundamental-analysis"/);
  assert.match(src("pages/FundamentalAnalysis.tsx"), /<MacroWitness extras=/);
  assert.match(src("components/MacroWitness.tsx"), /get\("\/api\/conclusion\/global"\)/, "an existing read");
});

test("WR2-6 the floor items fixed with it: bars grow by transform, not width; the colour literals are tokens; .btn has a pressed state", () => {
  const charts = src("components/charts.tsx");
  assert.doesNotMatch(charts, /animate=\{\{ width/, "never animate width (Hallmark floor 2)");
  assert.match(charts, /initial=\{still \? false : \{ scaleX: 0 \}\} animate=\{\{ scaleX: 1 \}\}/);
  assert.match(charts, /useReducedMotion\(\)/, "still for reduced motion");
  const css = src("index.css");
  assert.match(css, /:root \{\n  --color-scrollbar: [^;]+;\n  --color-focus: [^;]+;\n\}/);
  assert.match(css, /:focus-visible \{ outline: 2px solid var\(--color-focus\);/);
  assert.doesNotMatch(css.slice(css.indexOf("@layer utilities")), /rgba\(/, "no colour literal past the token blocks");
  assert.match(css, /\.btn \{[^}]*active:translate-y-px active:bg-cyan-400\/15/);
});

// Owner 2026-12-06 ("jangan ubah font type, kembalikan seperti sebelumnya"): WR2 changes no font. The page face is main's
// literal, no font token or override exists, the figures keep main's `mono` class, and every font-related use in the UI
// source is main's, file by file (a snapshot of main at da9a9ce8 / 7c1c505).
test("WR2-7 fonts unchanged from main: the body face, no font token or family override, the mono class kept", () => {
  const css = src("index.css");
  assert.match(css, /body \{[^}]*font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;/);
  assert.match(css, /\.mono \{ font-family: ui-monospace, "JetBrains Mono", "SF Mono", "Fira Code", monospace; font-variant-numeric: tabular-nums; \}/);
  assert.doesNotMatch(css, /--font-/, "no font token");
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(d, e.name)] : []));
  const SRC = `${UI}src/`;
  const FONT = /font-sans|font-serif|fontFamily|--font-|tabular-nums|font-family/g;
  const uses = Object.fromEntries(walk(SRC).map((f) => [f.slice(SRC.length), (readFileSync(f, "utf8").match(FONT) ?? []).length]).filter(([, n]) => n > 0).sort());
  assert.deepEqual(uses, {
    "components/IntelChart.tsx": 1, "components/OmegaProfile.tsx": 1, "components/PlanLadder.tsx": 1, "components/PriceChart.tsx": 1,
    "index.css": 3, "pages/Gating.tsx": 1, "pages/Liquidity.tsx": 1, "pages/Omega.tsx": 1, "pages/Performance.tsx": 5, "pages/Zones.tsx": 7
  }, "the font-related uses are main's, file by file");
  // The WR2 surfaces show their figures in main's mono, never a new face.
  for (const f of ["components/WitnessBoard.tsx", "components/MacroWitness.tsx", "components/GlobalDecision.tsx", "components/AssistantPanel.tsx", "components/NextEventCard.tsx"]) {
    assert.doesNotMatch(src(f), /font-sans|font-serif|fontFamily|style=\{\{[^}]*font/, f);
  }
  assert.match(src("components/NextEventCard.tsx"), /<div className="mono mt-0\.5 [^"]*text-\[11px\] text-slate-400">/, "the event's meta line in mono, as main");
});

// Owner "B" (2026-12-06, no macro dualism; SW2, the shape of #882's src/witness-parts.d.mts): drivers, calendar and news
// vote, the Macro War Room is the narrative (status "context", counts false). The panel renders whatever parts the record
// has and reads `counts` per part; a record from #880 (room and drivers, both counting) still renders.
test("WR2-8 the Macro panel over any parts: SW2's three voting parts and the room as narrative, not counted; #880's two", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const sw2 = u.macroEvidence(fx("conclusion-after-sw2").engine.witnesses);
  assert.deepEqual(sw2.parts.map((p) => [p.key, p.status, p.counts]), [["drivers", "fresh", true], ["calendar", "fresh", true], ["news", "fresh", true], ["room", "context", false]]);
  assert.equal(sw2.room.counts, false);
  const sw1b = u.macroEvidence(fx("conclusion-after-sw1").engine.witnesses);
  assert.deepEqual(sw1b.parts.map((p) => [p.key, p.counts]), [["drivers", true], ["room", true]], "#880: both parts count");
  // A part's own counts:false is kept, and a stale part never counts whatever it says.
  assert.equal(u.macroPart("calendar", { lean: 0.1, status: "fresh", counts: false }).counts, false);
  assert.equal(u.macroPart("calendar", { lean: 0.1, status: "stale", counts: true }).counts, false);
  assert.equal(u.macroPart("x", null), null);
  assert.equal(u.macroPart("future_part", { lean: 0.2 }).name, "future part", "an unknown part still renders");
  const panel = html(u, u.MacroWitnessView, { witnesses: fx("conclusion-after-sw2").engine.witnesses });
  for (const t of ["Economic calendar", "Two medium-impact US releases beat consensus", 'data-macro-part="News"', "Narrative, not counted", "data-macro-context", "narrative, not counted", "share "]) assert.ok(panel.includes(t), t);
  const ctx = panel.slice(panel.indexOf("data-macro-context"));
  assert.ok(ctx.includes('data-macro-part="Macro War Room"') && !ctx.includes('data-macro-part="Economic calendar"'), "only the room is set apart");
  assert.ok(!html(u, u.MacroWitnessView, { witnesses: fx("conclusion-after-sw1").engine.witnesses }).includes("data-macro-context"), "#880: no context group");
  assert.ok(!/\d{4}\.\d/.test(JSON.stringify(fx("conclusion-after-sw2"))), "no price in the fixture");
});
