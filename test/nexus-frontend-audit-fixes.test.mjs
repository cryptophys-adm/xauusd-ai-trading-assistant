// Regression tests for the Nexus live frontend visual, accessibility, and web-perf audit (2026-12-14).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UI = `${ROOT}workers/xauusd-nexus-dashboard/ui/`;
const uiSrc = (p) => readFileSync(`${UI}src/${p}`, "utf8").replace(/\r\n/g, "\n");
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed";

let cached = null;
async function uiBundle() {
  if (cached) return cached;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: {
      contents: 'export { guardLampsOf } from "./src/lib/warRoomCockpit"; export { Panel } from "./src/components/ui"; export { render } from "./scripts/render-entry";',
      resolveDir: UI, loader: "tsx",
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' },
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  cached = m.exports;
  return cached;
}

test("FA-1 App.tsx lazy-loads non-WarRoom routes and updates document.title per route", () => {
  const app = uiSrc("App.tsx");
  const staticPages = [...app.matchAll(/^import\s+\w+\s+from\s+"\.\/pages\/([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(staticPages, ["WarRoom"]);
  const lazyCount = (app.match(/lazy\(\(\)\s*=>\s*import\("\.\/pages\//g) ?? []).length;
  assert.equal(lazyCount, 31, "every secondary route is code-split via React.lazy (the Wiki's six pages share one lazy module, pages/Wiki.tsx; Athena's three share pages/Athena.tsx)");
  assert.match(app, /<Suspense fallback=/);
  assert.match(app, /document\.title\s*=\s*item && current \?/);
});

test("FA-2 AppShell mounts one shared TvQuote for mobile and desktop viewports", () => {
  const shell = uiSrc("components/AppShell.tsx");
  assert.equal((shell.match(/<TvQuote\b/g) ?? []).length, 1);
});

test("FA-3 Switches prevents short segmented toggles (e.g. 3-state controls) from wrapping awkwardly on desktop", () => {
  const sw = uiSrc("pages/Switches.tsx");
  assert.match(sw, /opts\.length <= 4/);
  assert.match(sw, /sm:flex-nowrap/);
  assert.match(sw, /sm:grid-cols-\[minmax\(0,1fr\)_auto_auto_auto_64px_24px\]/);
});

test("FA-4 Gating canvas defaults to readable zoom (>= 0.62) with top-right zoom controls while keeping Fit", () => {
  const gating = uiSrc("pages/Gating.tsx");
  assert.match(gating, /const s = Math\.max\(0\.62,/);
  assert.match(gating, /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(sel\)\s*focus\(sel\);\s*else\s*readable\(\);/);
  assert.match(gating, /className="absolute top-3 right-3 z-10/);
  assert.match(gating, /onClick=\{fit\}[^>]*>[\s\S]*?Fit<\/button>/);
});

test("FA-5 Omega Market Watch Bid matches bear (SELL) red and Ask matches bull (BUY) green", () => {
  const omega = uiSrc("pages/Omega.tsx");
  assert.match(omega, /<td className="py-1\.5 text-right text-bear">\{num\(br\.bid, digits\)\}<\/td>\s*<td className="py-1\.5 text-right text-bull">\{num\(br\.ask, digits\)\}<\/td>/);
});

test("FA-6 War Room Guardrails emit clean codes without trailing underscores and Plan in R wraps cleanly", { skip: NO_UI_DEPS }, async () => {
  const u = await uiBundle();
  const g = u.guardLampsOf({
    quorum: { lead: "long" },
    guardrails: {
      long: {
        allowed: false,
        checks: [
          { id: "smc_confirm", pass: true },
          { id: "amd_guard", pass: false },
          { id: "foo_bar_extra", pass: true },
        ],
      },
    },
  });
  assert.deepEqual(g.lamps.map((l) => l.code), ["SMC", "AMD", "FOO"]);
  for (const l of g.lamps) assert.doesNotMatch(l.code, /_$/);
  const wrc = uiSrc("components/WarRoomCockpit.tsx");
  assert.match(wrc, /<span className="line-clamp-4 leading-relaxed"/);
});

test("FA-7 IntelChart keeps feed-scale caption horizontal and Panel emits no empty <h2>", { skip: NO_UI_DEPS }, async () => {
  const ic = uiSrc("components/IntelChart.tsx");
  assert.match(ic, /whitespace-nowrap text-right text-\[9px\][^\n]*>\{\[caption, \.\.\.\(live \? \["\+ live"\] : \[\]\)\]\.join\(" "\)\}/);
  assert.doesNotMatch(ic, /caption\.split\(" "\)/);

  const u = await uiBundle();
  const html = u.render(({ d }) => u.Panel({ right: d.tag, children: d.body }), { tag: "badge", body: "content" });
  assert.doesNotMatch(html, /<h2[^>]*><\/h2>/);
  for (const p of ["pages/WarRoom.tsx", "pages/Omega.tsx", "pages/Model.tsx", "pages/Status.tsx"]) {
    assert.match(uiSrc(p), /<h1[\s>]/, `${p} exposes an accessible h1`);
  }
});

test("FA-8 Signal Scorecards uses ellipsis labels, 3-decimal weights, comma-formatted CALLS, and aligned title", () => {
  const inst = uiSrc("components/ScoreInstruments.tsx");
  const sc = uiSrc("pages/Scorecards.tsx");
  assert.match(inst, /shortDialLabel/);
  assert.match(inst, /d\.weight\.toFixed\(3\)/);
  assert.match(sc, />Signal Scorecards<\/h1>/);
  assert.match(sc, /sum\.calls\.toLocaleString\("en-US"\)/);
  assert.match(sc, /sum\.top\.weight\.toFixed\(3\)/);
});
