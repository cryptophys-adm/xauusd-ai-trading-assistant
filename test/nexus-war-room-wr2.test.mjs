// WR2 (owner "Ok semua", 2026-12-06, after the mockup https://claude.ai/artifact/9gSzYoDxukRNzhpBbh9LWL): the War Room
// cleaned up and the Macro witness's evidence under Fundamental › Macro Room. The UI reads `counts` and `parts` from the
// decision record, so it is right before and after the engine's SW1/SW1b (STRATEGY as context; MACRO and MACRO_DRIVERS
// merged), whichever merges first.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
  for (const t of ["Witnesses that vote (", "Context, not counted (", "context, not counted", 'href="/#/correlations"', "data-witness-context"]) assert.ok(after.includes(t), t);
  assert.ok(!after.includes("Macro 24h"));
  const before = html(u, u.WitnessBoard, { witnesses: fx("conclusion-before-sw1").engine.witnesses });
  assert.ok(before.includes("Macro 24h") && before.includes(">Strategy<"), "the old record's own cards");
  assert.ok(!/·/.test(after.replace(/title="[^"]*"/g, "")), "no middle-dot strings in the board's text");
  const q = html(u, u.QuorumMeter, { q: fx("conclusion-after-sw1").engine.quorum, need: 0.5 });
  for (const t of ["Quorum", "+24", "▲ 71%", "▼ 29%", "needs &gt; 50% a side", "bg-bull-fill", "bg-neutral-fill", "bg-bear-fill"]) assert.ok(q.includes(t), t);
  const panel = html(u, u.MacroWitnessView, { witnesses: fx("conclusion-after-sw1-stale-drivers").engine.witnesses });
  for (const t of ["Macro witness", "Macro War Room", "Drivers: DXY and US 10Y", "left out, stale", "confidence", 'data-macro-witness="merged"']) assert.ok(panel.includes(t), t);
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
  assert.match(tp, /\{ROOM_TABS\.map\(/);
  assert.match(tp, /function useRoomCalls\(\)/, "each room tab carries its call");
  const corr = src("pages/Correlations.tsx");
  assert.ok(corr.indexOf("<MacroWitness />") > 0 && corr.indexOf("<MacroWitness />") < corr.indexOf("<MacroRoom />"), "the Macro witness first");
  assert.match(src("components/MacroWitness.tsx"), /get\("\/api\/conclusion\/global"\)/, "an existing read");
});

test("WR2-6 the floor items fixed with it: bars grow by transform, not width; the page's literals are tokens; .btn has a pressed state", () => {
  const charts = src("components/charts.tsx");
  assert.doesNotMatch(charts, /animate=\{\{ width/, "never animate width (Hallmark floor 2)");
  assert.match(charts, /initial=\{still \? false : \{ scaleX: 0 \}\} animate=\{\{ scaleX: 1 \}\}/);
  assert.match(charts, /useReducedMotion\(\)/, "still for reduced motion");
  const css = src("index.css");
  assert.match(css, /:root \{\n  --font-body: [^;]+;\n  --color-scrollbar: [^;]+;\n  --color-focus: [^;]+;\n\}/);
  assert.match(css, /font-family: var\(--font-body\);/);
  assert.match(css, /:focus-visible \{ outline: 2px solid var\(--color-focus\);/);
  assert.doesNotMatch(css.slice(css.indexOf("@layer utilities")), /rgba\(/, "no colour literal past the token blocks");
  assert.match(css, /\.btn \{[^}]*active:translate-y-px active:bg-cyan-400\/15/);
});
