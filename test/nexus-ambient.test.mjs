// The spacetime ambient (owner 2026-12-12 "Kerjakan", on the Orchestrator-accepted spec): the backdrop behind every page,
// decoration only. lib/ambient.ts holds the pure helpers (the seeded sky, the drift, the breathing grid, the frame cap,
// the pause rules, the device preference); components/SpacetimeAmbient.tsx draws them on 2D canvases and gives the
// footer's toggle. It replaced the three.js particle mesh (components/NeuralMeshBackground.tsx).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const src = (p) => readFileSync(`${UI}src/${p}`, "utf8").replace(/\r\n/g, "\n");
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/ambient"; export { default as SpacetimeAmbient, AmbientToggleView, AMBIENT_HINT } from "./src/components/SpacetimeAmbient"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

test("AMB1 the device preference, the profiles, the frame cap and the pause rules", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.AMBIENT_KEY, "nexus.ambient");
  for (const [v, want] of [["off", "off"], ["on", "on"], [null, "on"], [undefined, "on"], ["", "on"], ["OFF", "on"], ["false", "on"]]) assert.equal(u.ambientOf(v), want, `ambientOf(${v})`);
  // A phone or a coarse pointer draws less, at a lower rate and pixel ratio.
  assert.deepEqual(u.profileOf(1440, false), u.DESKTOP);
  assert.deepEqual(u.profileOf(767, false), u.MOBILE);
  assert.deepEqual(u.profileOf(1440, true), u.MOBILE);
  assert.ok(u.MOBILE.stars < u.DESKTOP.stars && u.MOBILE.fps < u.DESKTOP.fps && u.MOBILE.dprCap <= u.DESKTOP.dprCap && u.MOBILE.gridStep > u.DESKTOP.gridStep);
  assert.ok(u.DESKTOP.fps <= 30 && u.DESKTOP.dprCap <= 1.5, "the desktop caps");
  // The cap: a frame only once its interval has passed.
  assert.equal(u.frameDue(0, 10, 15), false);
  assert.equal(u.frameDue(0, 66, 15), true);
  assert.equal(u.frameDue(-Infinity, 0, 15), true, "the first frame draws");
  // The loop runs only while the tab is visible, motion is not reduced and the ambient is on.
  assert.equal(u.shouldAnimate({ hidden: false, reduced: false, pref: "on" }), true);
  for (const s of [{ hidden: true, reduced: false, pref: "on" }, { hidden: false, reduced: true, pref: "on" }, { hidden: false, reduced: false, pref: "off" }]) assert.equal(u.shouldAnimate(s), false, JSON.stringify(s));
});

test("AMB2 the sky: seeded, within the alpha caps, drifting and wrapping; the grid breathes by at most 1.2 % about a fixed well", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const a = u.starsOf(220), b = u.starsOf(220);
  assert.deepEqual(a, b, "the same seed draws the same sky");
  assert.notDeepEqual(u.starsOf(220, 8), a, "another seed, another sky");
  assert.equal(a.length, 220); assert.equal(u.starsOf(0).length, 0); assert.equal(u.starsOf(-3).length, 0);
  for (const s of a) {
    assert.ok(s.x >= 0 && s.x < 1 && s.y >= 0 && s.y < 1, "inside the viewport");
    assert.ok([0, 1, 2].includes(s.z));
    assert.ok(s.a > 0 && s.a <= u.ALPHA.star, "within the star cap");
  }
  const depth = [0, 1, 2].map((z) => a.filter((s) => s.z === z).length);
  assert.ok(depth[0] > depth[1] && depth[1] > depth[2], `far stars outnumber near ones: ${depth}`);
  assert.deepEqual(u.ALPHA, { star: 0.55, grid: 0.07, nebula: 0.1 });
  // Drift: a near star moves faster than a far one, and every star wraps inside the width.
  const far = { x: 0.5, y: 0.5, z: 0, r: 1, a: 0.3, tw: null }, near = { ...far, z: 2 };
  assert.ok(u.starAt(near, 10, 1000, 800).x - 500 > u.starAt(far, 10, 1000, 800).x - 500);
  for (const t of [0, 59.9, 600, 3600]) { const p = u.starAt(near, t, 1000, 800); assert.ok(p.x >= 0 && p.x < 1000 && p.y === 400); }
  const tw = { ...far, tw: 1 };
  for (let t = 0; t < 12; t += 0.5) { const p = u.starAt(tw, t, 1000, 800); assert.ok(p.a > 0 && p.a <= tw.a, "a twinkle never brightens past the star's own alpha"); }
  for (let t = 0; t < 80; t += 1) { const s = u.breathOf(t); assert.ok(s >= 0.988 && s <= 1.012); }
  assert.equal(u.breathOf(0), 1);
  assert.deepEqual(u.WELL, { x: 0.5, y: 0.24 }, "the well is fixed: nothing moves it");
  // The grid: pulled toward the well, and the pull fades with distance.
  const [nx] = u.warp(600, 240, 500, 240, 200), [fx] = u.warp(1500, 240, 500, 240, 200);
  assert.ok(nx < 600 && 600 - nx > 1500 - fx, "near points are pulled more than far ones");
  const lines = u.gridLines(1440, 1000, u.DESKTOP.gridStep);
  assert.ok(lines.length > 30 && lines.every((l) => l.length > 2 && l.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))));
  assert.ok(u.gridLines(390, 844, u.MOBILE.gridStep).length < u.gridLines(390, 844, u.DESKTOP.gridStep).length, "the phone draws a sparser grid");
});

test("AMB3 decoration only: no data, no fetch, behind the content, paused when hidden or reduced; the mesh and three are gone from the UI", () => {
  const c = src("components/SpacetimeAmbient.tsx"), l = src("lib/ambient.ts");
  for (const [f, s] of [["components/SpacetimeAmbient.tsx", c], ["lib/ambient.ts", l]]) {
    assert.doesNotMatch(s, /\bfetch\(|method:|usePoll|useWarRoom|useMarket|from "\.\.\/lib\/(api|warroom|omega|featureSwitches|access)"/, `${f}: reads no data`);
  }
  assert.match(c, /document\.addEventListener\("visibilitychange", run\)/, "pauses when the tab is hidden");
  assert.match(c, /prefers-reduced-motion: reduce/, "respects reduced motion");
  assert.match(c, /motion\?\.addEventListener\?\.\("change", run\)/, "follows a change of the reduced-motion setting");
  assert.match(c, /window\.cancelAnimationFrame\(frame\)/);
  assert.match(c, /className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true"/, "behind the content, no pointer events, hidden from assistive tech");
  assert.match(c, /window\.localStorage\.(get|set)Item\(AMBIENT_KEY/, "the preference lives on this device");
  assert.doesNotMatch(c, /postSwitch|feature-switches/, "not a feature switch");
  assert.match(src("main.tsx"), /import SpacetimeAmbient from "\.\/components\/SpacetimeAmbient";[\s\S]*<SpacetimeAmbient \/>/);
  assert.match(src("components/AppShell.tsx"), /<footer[\s\S]*<AmbientToggle \/>[\s\S]*<\/footer>/, "the toggle sits in the footer");
  assert.equal(existsSync(`${UI}src/components/NeuralMeshBackground.tsx`), false, "the mesh is replaced, not stacked");
  const files = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : [p]; });
  for (const f of files(`${UI}src`).filter((p) => /\.tsx?$/.test(p))) assert.doesNotMatch(readFileSync(f, "utf8"), /from "three"/, `${f}: three is no longer imported`);
  // Owner 2026-12-12: three and @types/three left the UI's package.json and lock too.
  const pkg = JSON.parse(readFileSync(`${UI}package.json`, "utf8")), lock = JSON.parse(readFileSync(`${UI}package-lock.json`, "utf8"));
  for (const d of ["three", "@types/three"]) {
    assert.ok(!(d in (pkg.dependencies ?? {})) && !(d in (pkg.devDependencies ?? {})), `package.json: no ${d}`);
    assert.ok(!(`node_modules/${d}` in lock.packages), `package-lock.json: no ${d}`);
  }
});

test("AMB4 rendered: the backdrop's markup and the footer toggle on and off", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const r = (el, p = {}) => u.renderToStaticMarkup(u.createElement(el, p));
  const back = r(u.SpacetimeAmbient);
  assert.match(back, /data-ambient="on"/, "on by default (the server render)");
  assert.match(back, /data-ambient-still/); assert.match(back, /data-ambient-canvas/);
  assert.doesNotMatch(back, /<button|<a /, "nothing to press in the backdrop");
  const on = r(u.AmbientToggleView, { pref: "on" }), off = r(u.AmbientToggleView, { pref: "off" });
  assert.match(on, /aria-pressed="true"/); assert.match(off, /aria-pressed="false"/);
  assert.match(on, /type="button"/);
  assert.ok(on.includes(`title="${u.AMBIENT_HINT}"`)); assert.equal(u.AMBIENT_HINT, "Background motion, decoration only. Stored on this device.");
  assert.match(off, /text-muted/); assert.match(on, /text-cyan-300\/80/);
});
