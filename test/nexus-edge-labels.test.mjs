// Labels of objects that began before the first bar in view (Orchestrator follow-up 2026-12-02, after PR 800's 61.8%
// opening view): a line's start label is left out while its start is off the plot's left edge, and a band that began
// off the plot does not take the left-edge label spot, so such labels no longer stack at x = 0. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const UI = new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url).pathname;
const src = (p) => readFileSync(new URL(`../workers/xauusd-nexus-dashboard/ui/src/${p}`, import.meta.url), "utf8");
const NO_UI_DEPS = !existsSync(`${UI}node_modules/esbuild/package.json`) && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

let bundled = null;
async function lib() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], write: false, logLevel: "silent",
    stdin: { contents: 'export { startLabelInView } from "./src/lib/lines-primitive"; export { placeLabel } from "./src/lib/zones-primitive";', resolveDir: UI, loader: "ts" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

test("EL-1 a line's start label is drawn only while its start is on the plot; level labels always qualify", { skip: NO_UI_DEPS }, async () => {
  const { startLabelInView } = await lib();
  assert.equal(startLabelInView("start", 0), true);
  assert.equal(startLabelInView("start", 120), true);
  assert.equal(startLabelInView("start", -1), false, "began before the first bar in view");
  assert.equal(startLabelInView("start", -400), false);
  assert.equal(startLabelInView("level", -400), true, "a band-style label picks its own spot");
  assert.equal(startLabelInView(undefined, -400), true);
  assert.match(src("lib/lines-primitive.ts"), /if \(!startLabelInView\(l\.place, x0\)\) continue;/);
});

test("EL-2 a band that began off the plot takes no left-edge spot: a third of the way in, then the right; on-plot bands unchanged", { skip: NO_UI_DEPS }, async () => {
  const { placeLabel } = await lib();
  const W = 1000, H = 400, w = 60, fs = 10;
  const off = placeLabel({ top: 100, bottom: 140, left: -250 }, w, fs, W, H, []);
  assert.equal(off.x, 350, "a third of the way in");
  const offTaken = placeLabel({ top: 100, bottom: 140, left: -250 }, w, fs, W, H, [off.box]);
  assert.equal(offTaken.x, W - 6 - w, "then the right");
  const two = [placeLabel({ top: 200, bottom: 240, left: -10 }, w, fs, W, H, []), placeLabel({ top: 260, bottom: 300, left: -900 }, w, fs, W, H, [])];
  for (const s of two) assert.ok(s.x > 6, "never stacked at the left edge");
  // A band that starts on the plot keeps its spot beside its start, as before.
  assert.equal(placeLabel({ top: 100, bottom: 140, left: 200 }, w, fs, W, H, []).x, 204);
  assert.equal(placeLabel({ top: 100, bottom: 140 }, w, fs, W, H, []).x, 6, "no start: the left edge, as before");
});
