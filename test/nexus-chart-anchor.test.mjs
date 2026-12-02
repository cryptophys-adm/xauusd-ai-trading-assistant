// Every Nexus chart opens with its newest bar at 61.8% of the plot's width from the left (owner 2026-12-02: "tampilan
// chart di semua nexus, dibuat adaptive dengan default di 61.8% dari sisi kiri"): UI/src/lib/chartViewport.ts, used by
// IntelChart (the Intelligence pages), PriceChart (the War Room) and the Omega chart. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";

const UI = new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url).pathname;
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const NO_UI_DEPS = !existsSync(`${UI}node_modules/esbuild/package.json`) && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

let bundled = null;
async function vp() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/chartViewport";', resolveDir: UI, loader: "ts" }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

test("CA-1 anchoredRange: the newest bar's centre lands on 61.8% of the width, at any bar count, density and width", { skip: NO_UI_DEPS }, async () => {
  const { anchoredRange, lastBarShare, LAST_BAR_ANCHOR } = await vp();
  assert.equal(LAST_BAR_ANCHOR, 0.618);
  for (const [count, want, width] of [[160, 160, 1550], [160, 99, 1200], [400, 75, 1100], [300, 80, 1440], [40, 160, 1550], [500, 112, 390], [1, 75, 800]]) {
    const r = anchoredRange(count, want, width);
    assert.ok(r && r.to > r.from, `${count}/${want}/${width}`);
    assert.ok(Math.abs(lastBarShare(count, r) - 0.618) < 1e-9, `${count}/${want}/${width}: ${lastBarShare(count, r)}`);
    assert.ok(r.to > count - 1, "room to the right of the newest bar");
  }
  assert.equal(anchoredRange(0, 75, 1000), null);
  assert.equal(anchoredRange(NaN, 75, 1000), null);
});

test("CA-2 adaptive: the page's density left of the anchor, cut to the bars there are and to MIN_BAR_PX on a narrow screen", { skip: NO_UI_DEPS }, async () => {
  const { anchoredRange, MIN_BAR_PX } = await vp();
  const shown = (r, count) => count - 1 - r.from;
  assert.equal(shown(anchoredRange(400, 75, 1440), 400), 75, "the War Room's 75 bars on a desktop");
  assert.equal(shown(anchoredRange(40, 160, 1440), 40), 40, "never more bars than there are");
  const narrow = anchoredRange(400, 160, 390);
  assert.equal(shown(narrow, 400), Math.floor((390 * 0.618) / MIN_BAR_PX), "a phone keeps bars at least MIN_BAR_PX wide");
  // A logical range is width-independent: the same range holds the anchor through a resize.
  const r = anchoredRange(300, 80, 1440);
  assert.ok(Math.abs((299 - r.from) / (r.to - r.from) - 0.618) < 1e-9);
});

test("CA-3 every chart in the Nexus UI opens through anchoredRange; none sets its own opening range", () => {
  const files = [];
  const walk = (dir) => {
    for (const f of readdirSync(new URL(`../workers/xauusd-nexus-dashboard/ui/src/${dir}`, import.meta.url), { withFileTypes: true })) {
      if (f.isDirectory()) walk(`${dir}${f.name}/`);
      else if (/\.tsx?$/.test(f.name)) files.push(`${dir}${f.name}`);
    }
  };
  walk("");
  const charts = files.filter((f) => /\bcreateChart\(/.test(src(f)));
  assert.deepEqual(charts.sort(), ["components/IntelChart.tsx", "components/PriceChart.tsx", "pages/Omega.tsx"]);
  for (const f of charts) {
    const s = src(f);
    assert.match(s, /import \{ LAST_BAR_ANCHOR, anchoredRange \} from "\.\.\/lib\/chartViewport";/, f);
    const ranges = [...s.matchAll(/setVisibleLogicalRange\(([^)]*)\)/g)].map((m) => m[1].trim());
    assert.ok(ranges.length >= 1, `${f} opens anchored`);
    for (const a of ranges) assert.equal(a, "r", `${f}: setVisibleLogicalRange only with anchoredRange's range`);
  }
  assert.match(src("components/IntelChart.tsx"), /const r = anchoredRange\(bars\.length, visibleRef\.current\(w\) \* LAST_BAR_ANCHOR, w\);/, "the page density keeps its bar width");
  assert.match(src("components/PriceChart.tsx"), /const r = anchoredRange\(cs\.length, 80 \* LAST_BAR_ANCHOR, el\.current\?\.clientWidth \?\? 1000\);/);
  const omega = src("pages/Omega.tsx");
  assert.match(omega, /const r = anchoredRange\(sorted\.length, \(w \* LAST_BAR_ANCHOR\) \/ 6, w\);/);
  assert.match(omega, /useEffect\(\(\) => \{ anchoredRef\.current = false; \}, \[tf\]\);/, "a new timeframe opens anchored again");
});
