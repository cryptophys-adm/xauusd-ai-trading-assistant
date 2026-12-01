// VAL1b (the owner 2026-12-01: "ya, kerjakan VAL1b setelah #744"): the War Room's Decision card (components/GlobalDecision.tsx)
// rendered with /api/conclusion/global's `global` null while its `engine` is set (found while building VAL1's fixtures).
// Before, an engine answer without a summary fell through to `g.summary` and threw. It now renders the engine's decision.
// The Bias cell (`g.bias`, the engine-off branch) is made null-safe too, with "—".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const GLOBAL = JSON.parse(read("test/fixtures/nexus-ez1/conclusion-global.json"));
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { default as GlobalDecision } from "./src/components/GlobalDecision"; export { MarketContext } from "./src/lib/market"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const poll = (data) => ({ data, error: null, loading: false, refresh: () => {}, lastOk: Date.now(), lastFail: null, failures: 0, stale: false, intervalMs: 60_000 });
async function renderWith({ global, engine }) {
  const { GlobalDecision, MarketContext, createElement, renderToStaticMarkup } = await ui();
  const value = { threads: {}, news: null, m5: null, global, strategy: null, engine, setups: [], loading: false, error: null, failed: {}, okAt: {}, intervalOf: () => 60_000, pollOf: () => poll({ status: "ok", global, engine }), busy: false, retry: async () => {} };
  return renderToStaticMarkup(createElement(MarketContext.Provider, { value }, createElement(GlobalDecision)));
}

test("VAL1B-1 global null with the engine set: the Decision card renders the engine's decision, no throw", { skip: NO_UI_DEPS }, async () => {
  assert.ok(GLOBAL.engine && GLOBAL.global, "the fixture carries both");
  // With a summary the engine's text wins; without one the card fell through to `g.summary` and threw on a null global.
  for (const engine of [GLOBAL.engine, { ...GLOBAL.engine, summary: undefined }]) {
    const html = await renderWith({ global: null, engine });
    assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);
  }
});

test("VAL1B-2 both set and both null: unchanged paths still render", { skip: NO_UI_DEPS }, async () => {
  const both = await renderWith({ global: GLOBAL.global, engine: GLOBAL.engine });
  assert.doesNotMatch(both, /\bNaN\b|\bundefined\b|\[object Object\]/);
  const none = await renderWith({ global: null, engine: null });
  assert.doesNotMatch(none, /\bNaN\b|\bundefined\b|\[object Object\]/);
});

test("VAL1B-3 the source reads `global` null-safe wherever the engine path can reach it", () => {
  const gd = read("workers/xauusd-nexus-dashboard/ui/src/components/GlobalDecision.tsx");
  assert.match(gd, /e\?\.summary \?\? s\?\.headline \?\? g\?\.summary/);
  assert.match(gd, /stanceColor\(g\?\.bias\)\}`\}>\{g\?\.bias \?\? "—"\}/);
  assert.doesNotMatch(gd, /[^?]\bg\.(bias|summary)\b/, "no bare g.bias or g.summary");
});
