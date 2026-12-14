// Regression tests for Algo Labs 5m chart lag and live tick overwrite fixes (2026-12-14).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UI = `${ROOT}workers/xauusd-nexus-dashboard/ui/`;
const read = (p) => readFileSync(`${ROOT}${p}`, "utf8").replace(/\r\n/g, "\n");
const uiSrc = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed";

let cached = null;
async function liveTickBundle() {
  if (cached) return cached;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/liveTick";', resolveDir: UI, loader: "ts" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  cached = m.exports;
  return cached;
}

test("ACL-1 bridge ticks never overwrite feed ticks or publish to algo-tick", { skip: NO_UI_DEPS }, async () => {
  const u = await liveTickBundle();
  u.tickStore.set(null);
  let notifications = 0;
  const off = u.tickStore.listen(() => notifications++);
  const feedSnap = { data: { mid: 2650.5, at_ms: 1_000_000, source: "feed" }, seq: 1, local: 1_000_000, at: null, replay: false };
  u.tickStore.set(feedSnap);
  assert.equal(notifications, 1);
  assert.deepEqual(u.currentTick(1_001_000, null), { mid: 2650.5, at_ms: 1_000_000 });

  u.tickStore.set({ data: { mid: 2666.0, at_ms: 1_002_000, source: "bridge" }, seq: 2, local: 1_002_000, at: null, replay: false });
  u.tickStore.set({ data: { mid: NaN, at_ms: 1_003_000, source: "feed" }, seq: 3, local: 1_003_000, at: null, replay: false });
  assert.equal(notifications, 1, "non-feed and invalid snapshots neither overwrite nor notify listeners");
  assert.deepEqual(u.currentTick(1_004_000, null), { mid: 2650.5, at_ms: 1_000_000 });
  u.tickStore.set(null);
  assert.equal(notifications, 2);
  off();

  const indexTs = read("src/index.ts");
  assert.match(indexTs, /async function publishAlgoTick[\s\S]*?if \(source !== "feed"\) return;/);
  const bridgeSyncBody = indexTs.slice(indexTs.indexOf("async bridgeSync("), indexTs.indexOf("async setTradingMode("));
  assert.doesNotMatch(bridgeSyncBody, /publishAlgoTick\(/, "bridgeSync no longer pushes bridge ticks to algo-tick");
});

test("ACL-2 IntelChart skips redundant setData, preserves user viewport across polls, and isolates layout/paint", () => {
  const ic = uiSrc("components/IntelChart.tsx");
  assert.match(ic, /const barsSigRef = useRef\(""\);/);
  assert.match(ic, /const anchorKeyRef = useRef\(""\);/);
  assert.match(ic, /if \(sig === barsSigRef\.current && anchorKey === anchorKeyRef\.current\) return;/);
  assert.match(ic, /const prevRange = alreadyAnchored \? chart\.current\?\.timeScale\(\)\.getVisibleLogicalRange\(\) : null;/);
  assert.match(ic, /if \(prevRange\) \{\s*const r = prevRange;\s*chart\.current\?\.timeScale\(\)\.setVisibleLogicalRange\(r\);/);
  assert.match(ic, /\[contain:layout_paint\]/);
});

test("ACL-3 AlgoLabs avoids full-panel backdrop-blur and isolates tick/clock re-renders; primitives cache text widths", () => {
  const al = uiSrc("pages/AlgoLabs.tsx");
  assert.match(al, /const AlgoChartPanel = memo\(function AlgoChartPanel\(\{ data, poll, hasTick, bars \}/);
  assert.match(al, /className="backdrop-blur-none bg-obsidian-panel\/95 \[contain:layout_paint\]"/);
  assert.match(al, /<AlgoChartPanel data=\{data\} poll=\{poll\} hasTick=\{tick != null\} bars=\{bars\} \/>/);

  const cockpit = uiSrc("components/AlgoCockpit.tsx");
  for (const name of ["SignalInst", "AttitudeInst", "ChecksInst", "NoiseInst", "EquityInst", "PerfInst", "GradInst", "PmInst", "SwitchRack"]) {
    assert.match(cockpit, new RegExp(`const ${name} = memo\\(function ${name}`), `${name} is memoized`);
  }

  for (const prim of ["lib/zones-primitive.ts", "lib/lines-primitive.ts"]) {
    const src = uiSrc(prim);
    assert.match(src, /private readonly widths = new Map<string, number>\(\);/);
    assert.match(src, /private measure\(ctx: CanvasRenderingContext2D, text: string\): number/);
  }
});

test("ACL-4 feedSync tick_only bypasses D1 and AlgoLabs refreshes on 5m rollover past last_close_s + 308", () => {
  const indexTs = read("src/index.ts");
  const feedSyncBody = indexTs.slice(indexTs.indexOf("async feedSync("), indexTs.indexOf("async setFeedConnection("));
  assert.match(feedSyncBody, /if \(input\?\.tickOnly === true\) \{[\s\S]*?const hasSubs = \(await hubSubscribers\(this\.env, "algo-tick"\)\) > 0;[\s\S]*?return \{ ok: true, role: "feed", tick_only: true, live_stream: hasSubs \}/);
  assert.match(feedSyncBody, /return \{ \.\.\.result, live_stream: liveStream \}/);

  const al = uiSrc("pages/AlgoLabs.tsx");
  assert.match(al, /Math\.floor\(tick\.at_ms \/ 1000\) < lastCloseS \+ 308/);
  assert.match(al, /poll\.refresh\(\);/);
});
