// The Omega page's one PM shadow line (components/OmegaPmShadowLine.tsx, its pure view lib/pmShadow.ts pmLineOf; owner
// "setujui", 2026-12-10): R only (no price, no ticket), the gate "not decided yet" while its thresholds are a draft and
// never passed, met or graduated, a failed read said quietly, read only (GET /api/algo-labs on its own poll, no POST),
// and the Omega page mounting it without waiting for it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-pm-shadow/${f}`));
const MIXED = fixture("pm-shadow.json"), COLLECTING = fixture("pm-shadow-collecting.json"), NO_BARS = fixture("pm-shadow-run-failed.json"), OFF = fixture("pm-shadow-off.json");

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/pmShadow"; export { OmegaPmShadowLineView, PM_LINE_EVERY_MS } from "./src/components/OmegaPmShadowLine"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = async (d, error = null) => { const u = await ui(); return u.renderToStaticMarkup(u.createElement(u.OmegaPmShadowLineView, { d, error })); };
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").trim();
const body = (ps) => ({ mode: "paper", pm_shadow: ps });
/** A price-like number: grouped thousands or three or more integer digits with a fraction (gold quotes 2,000 to 5,000). */
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{3,}\.\d+\b/;

test("OPL1 the line's states over the seed's answers", { skip: NO_UI_DEPS }, async () => {
  const { pmLineOf } = await ui();
  const words = (v) => v.parts.map((p) => p.text);
  const mixed = pmLineOf(body(MIXED));
  assert.equal(mixed.state, "record");
  assert.deepEqual(words(mixed), ["36 closed positions in 90 d", "2 open, tracking", "largest mean ΔR trail +0.28R", "2 of 6 families have 30+ acted", "gate not decided yet"]);
  assert.equal(mixed.parts[2].tone, "ok", "a positive mean ΔR is cyan, never green");
  const col = pmLineOf(body(COLLECTING));
  assert.deepEqual(words(col).slice(-2), ["collecting 5/30", "gate not decided yet"]);
  const noBars = pmLineOf(body(NO_BARS));
  assert.deepEqual(noBars.parts.at(-1), { text: "last run found no broker bars, so nothing was replayed", tone: "late" });
  assert.deepEqual(pmLineOf(body(OFF)), { state: "off", parts: [{ text: "off: AL_INTEGRATION pm_shadow is off, so nothing is recorded", tone: "muted" }] });
  assert.equal(pmLineOf({ mode: "paper" }).state, "absent", "a read without pm_shadow");
  assert.deepEqual(pmLineOf(null), { state: "hidden", parts: [] }, "before the first answer");
  assert.equal(pmLineOf(null, "502 proxy_failed").state, "unread");
  // A negative largest mean is red; combined (info only) never stands for the line.
  const worse = structuredClone(MIXED);
  for (const f of Object.keys(worse.families)) worse.families[f].mean_delta_r = f === "combined" ? 9 : f === "veto" ? -0.4 : 0.01;
  const w = pmLineOf(body(worse));
  assert.deepEqual(w.parts[2], { text: "largest mean ΔR veto −0.40R", tone: "fault" });
});

test("OPL2 the rendered line: R only, no price or ticket, the gate never passed or met, the link to the section", { skip: NO_UI_DEPS }, async () => {
  for (const [name, ps] of [["mixed", MIXED], ["collecting", COLLECTING], ["no bars", NO_BARS], ["off", OFF]]) {
    const h = await html(body(ps));
    const t = text(h);
    assert.match(t, /^PM shadow i record only /, name);
    assert.equal(PRICE_LIKE.exec(t), null, `${name}: no price-like number in "${t}"`);
    assert.doesNotMatch(t, /ticket|#\d|\bp\d{2,}\b|\$|USD/i, `${name}: no ticket, row key or money`);
    assert.doesNotMatch(t, /pass|meets|\bmet\b|graduat|qualif/i, `${name}: the gate is never worded as passed`);
    assert.match(h, /<a href="\/#\/algo-labs\/pm-shadow"[^>]*>Open in Algo Labs<\/a>/, name);
    assert.doesNotMatch(h, /text-bull|text-bear|bg-bull|bg-bear/, `${name}: green and red only for the bull and bear sides`);
    if (ps !== OFF) assert.match(t, /gate not decided yet/, name);
  }
  // Once the owner decides the gate, the undecided words go; nothing claims a pass either way.
  const decided = structuredClone(MIXED);
  decided.gate.thresholds.decided = true;
  const t = text(await html(body(decided)));
  assert.doesNotMatch(t, /not decided|pass|meets|graduat/i);
});

test("OPL3 a failed read is quiet, and nothing shows before the first answer", { skip: NO_UI_DEPS }, async () => {
  const h = await html(null, "502 proxy_failed");
  assert.equal(text(h), "PM shadow i record only not read just now; Omega does not depend on it Open in Algo Labs");
  assert.doesNotMatch(h, /role="alert"|text-fault|text-late|502|Retry/, "no alarm, no code, no retry button");
  assert.equal(await html(null), "", "hidden until the first answer");
  assert.equal(await html(undefined), "");
  // Null-safe over odd bodies.
  for (const d of [{}, { pm_shadow: null }, { pm_shadow: { mode: "record" } }, { pm_shadow: { mode: "record", families: null, gate: 1, positions: "x" } }, 7, "x"]) assert.equal(typeof (await html(d)), "string");
});

test("OPL4 read only and on its own: GET /api/algo-labs on its own poll; the Omega page mounts it and never awaits it", { skip: NO_UI_DEPS }, async () => {
  const comp = read("workers/xauusd-nexus-dashboard/ui/src/components/OmegaPmShadowLine.tsx");
  const lib = read("workers/xauusd-nexus-dashboard/ui/src/lib/pmShadow.ts");
  for (const [f, s] of [["OmegaPmShadowLine.tsx", comp], ["pmShadow.ts", lib]]) {
    assert.doesNotMatch(s, /fetch\(|method:\s*"POST"|"POST"|apiPost|usePost|omegaJson/, `${f}: read only`);
  }
  assert.match(comp, /usePoll\(\(\) => intelGet\(ALGO_LABS_READS, "algo"\), PM_LINE_EVERY_MS\)/, "its own poll of the Algo Labs read");
  assert.equal((await ui()).PM_LINE_EVERY_MS, 120_000);
  const intel = read("workers/xauusd-nexus-dashboard/ui/src/lib/intel.ts");
  assert.match(intel, /algo: \{ path: "\/api\/algo-labs", everyMs: 60_000, chart: false \}/);
  const omega = read("workers/xauusd-nexus-dashboard/ui/src/pages/Omega.tsx");
  assert.match(omega, /^import OmegaPmShadowLine from "\.\.\/components\/OmegaPmShadowLine";$/m);
  assert.equal(omega.match(/<OmegaPmShadowLine \/>/g)?.length, 1, "mounted once, with no props: the page hands it nothing and waits on nothing");
  assert.doesNotMatch(omega, /api\/algo-labs|ALGO_LABS_READS|pmLineOf/, "the page's own reads never touch the Algo Labs read");
  // Under the positions: after the limit events strip, before the account summary row.
  assert.match(omega, /aria-label="Omega limit events"[\s\S]*?\) : null\}\n\n\s*\{\/\* RFC #943 stage A: [^\n]*\*\/\}\n\s*<OmegaPmShadowLine \/>\n\n\s*\{\/\* Classic Windows MT5 Gray\/Obsidian Account Summary Footer Row \*\/\}/);
});

test("OPL5 the link lands on the section: Algo Labs scrolls to #pm-shadow once its first read is on the page", () => {
  const page = read("workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx");
  assert.match(page, /import \{ PM_SHADOW_ANCHOR, PmShadowSection \} from "\.\.\/components\/PmShadowSection";/);
  assert.match(page, /window\.location\.hash\.replace\(\/\^#\\\/\?\/, ""\)\.split\("\/"\)\[1\] === PM_SHADOW_ANCHOR\) document\.getElementById\(PM_SHADOW_ANCHOR\)\?\.scrollIntoView/);
  const sec = read("workers/xauusd-nexus-dashboard/ui/src/components/PmShadowSection.tsx");
  assert.match(sec, /export const PM_SHADOW_ANCHOR = "pm-shadow";/);
  assert.match(sec, /<div id=\{PM_SHADOW_ANCHOR\} className="scroll-mt-24">/);
  // The app's router (lib/route.ts, RT1) reads only the first part of a #/ hash, so #/algo-labs/pm-shadow opens Algo Labs.
  const app = read("workers/xauusd-nexus-dashboard/ui/src/App.tsx");
  assert.match(app, /const parse = \(hash: string\) => routeOf\(hash, window\.location\.pathname\);/);
  const route = read("workers/xauusd-nexus-dashboard/ui/src/lib/route.ts");
  assert.match(route, /const first = \(s: string\) => s\.split\("\/"\)\.filter\(Boolean\)\[0\] \?\? "";/);
  assert.match(route, /return hash\.startsWith\("#\/"\) \? first\(hash\.slice\(2\)\) : first\(pathname\);/);
});
