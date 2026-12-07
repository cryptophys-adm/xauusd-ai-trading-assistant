// HARMONIC_PATTERNS_MODE as an FS1 switch (owner 2026-12-02, relayed by the orchestrator: "nyalakan harmonic pattern
// mode"). The mode is display only: GET /api/harmonics (src/harmonics-view.mjs) and the harmonic_patterns section of
// GET /api/chart-patterns (src/chart-patterns-view.mjs). These tests pin its one rule (harmonicPatternsMode), the FS1
// entry's reader against it, the owner's override reaching both views through the fetch handler's resolved env, and that
// no decision or Omega path imports the mode or the views. PR-RFC2b (xauusd#798 Addendum): the detector itself
// (src/harmonic-patterns.mjs) is reached from the decision path only through src/harmonic-prz-levels.mjs, behind its own
// switch HARMONIC_PRZ_LEVEL_MODE (test/harmonic-prz-levels.test.mjs); the Omega Worker never reaches it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { harmonicPatternsMode } from "../src/harmonic-patterns.mjs";
import { HARMONICS_CHARTS, readHarmonicsView } from "../src/harmonics-view.mjs";
import { FEATURE_SWITCHES, FEATURE_SWITCH_OVERRIDE_KEY, switchByKey, readSwitch, resolveEnvSwitch } from "../src/feature-switches.mjs";
import { withFeatureSwitches, resetFeatureSwitchMemoForTests } from "../src/feature-switch-store.mjs";
import { kv } from "./fixtures/mode-shadow.mjs";
import { wranglerVars } from "./support/nexus-fs1-seed.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const RAWS = [undefined, null, "", " ", "on", "ON", " On ", "record", "Record", " RECORD ", "off", "OFF", "true", "false", "1", "signal", "live", "bogus", "on,record"];

test("HPM-1 harmonicPatternsMode: on and record pass, off and anything else is off", () => {
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "on" }), "on");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: " ON " }), "on");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "record" }), "record");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "Record" }), "record");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: "off" }), "off");
  for (const junk of ["", " ", "true", "1", "signal", "bogus", "on,record"]) assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: junk }), "off", JSON.stringify(junk));
  assert.equal(harmonicPatternsMode({}), "off", "unset: the code default");
  assert.equal(harmonicPatternsMode(undefined), "off");
  assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: null }), "off");
});

test("HPM-2 the FS1 entry: plans, right after CHART_PATTERNS_MODE, and its reader is harmonicPatternsMode on every input", () => {
  const e = switchByKey("HARMONIC_PATTERNS_MODE");
  assert.ok(e, "registered");
  const keys = FEATURE_SWITCHES.map((x) => x.key);
  assert.equal(keys.indexOf("HARMONIC_PATTERNS_MODE"), keys.indexOf("CHART_PATTERNS_MODE") + 1, "right after CHART_PATTERNS_MODE");
  assert.deepEqual(
    [e.label, e.group, e.worker, e.write, [...e.values], e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.emergency_stop, e.read_only],
    ["Harmonic patterns", "plans", "ai", "feature-switch", ["on", "record", "off"], "off", "on", false, false, false, false]
  );
  assert.match(e.description, /display only/);
  assert.match(e.description, /\/api\/harmonics/);
  assert.match(e.description, /Never read by the Decision Engine or Omega/);
  assert.match(e.description, /off computes nothing/);
  for (const raw of RAWS) {
    const env = raw === undefined ? {} : { HARMONIC_PATTERNS_MODE: raw };
    assert.equal(readSwitch(e, raw), harmonicPatternsMode(env), `reads ${JSON.stringify(raw)} as harmonicPatternsMode`);
    if (raw !== undefined && raw !== null) assert.equal(e.read(raw), harmonicPatternsMode(env), `read(${JSON.stringify(raw)})`);
  }
  for (const v of e.values) assert.equal(harmonicPatternsMode({ HARMONIC_PATTERNS_MODE: v }), v, `the panel value ${v} reaches the code`);
  assert.equal(wranglerVars().HARMONIC_PATTERNS_MODE, "on", "wrangler.jsonc: on (owner 2026-12-02)");
  assert.deepEqual(resolveEnvSwitch(e, { env: wranglerVars() }), { value: "on", source: "config", set_by: null, set_at: null });
});

test("HPM-3 the owner's override reaches both views: fetch resolves env once, then routes the same env to them", async () => {
  // The fetch handler: withFeatureSwitches before handleDashboardApi, which gets that env and hands it to both readers.
  const idx = read("src/index.ts");
  const fetchAt = idx.indexOf("async fetch(request: Request, env: Env): Promise<Response> {");
  assert.ok(fetchAt > 0);
  const resolveAt = idx.indexOf("env = await withFeatureSwitches(env);", fetchAt);
  const apiAt = idx.indexOf("await handleDashboardApi(request, env, url)", fetchAt);
  assert.ok(resolveAt > fetchAt && apiAt > resolveAt, "the override is resolved before the read API routes");
  assert.match(idx, /readHarmonicsView\(env\)/);
  assert.match(idx, /readChartPatternsView\(env, \{ strategy/);
  assert.match(read("src/harmonics-view.mjs"), /const mode = harmonicPatternsMode\(env\);/);
  assert.match(read("src/chart-patterns-view.mjs"), /harmonicMode = harmonicPatternsMode\(env\)/);

  // The resolved env: the owner's "off" wins over wrangler's "on", and the view then reads nothing.
  const at = Date.parse("2026-12-02T08:00:00Z");
  resetFeatureSwitchMemoForTests();
  const store = kv();
  await store.put(FEATURE_SWITCH_OVERRIDE_KEY, JSON.stringify({ HARMONIC_PATTERNS_MODE: { value: "off", actor: "owner", at } }));
  const env = { SIGNAL_CACHE: store, HARMONIC_PATTERNS_MODE: "on" };
  const resolved = await withFeatureSwitches(env, { now: at });
  assert.notEqual(resolved, env, "a copy");
  assert.equal(env.HARMONIC_PATTERNS_MODE, "on", "env itself is never written");
  assert.equal(harmonicPatternsMode(resolved), "off");
  const off = await readHarmonicsView(resolved, { now: at });
  assert.deepEqual([off.mode, off.charts], ["off", {}]);

  // And "record" over an unset env (code default off) turns the view on.
  resetFeatureSwitchMemoForTests();
  const store2 = kv();
  await store2.put(FEATURE_SWITCH_OVERRIDE_KEY, JSON.stringify({ HARMONIC_PATTERNS_MODE: { value: "record", actor: "owner", at } }));
  const resolved2 = await withFeatureSwitches({ SIGNAL_CACHE: store2 }, { now: at });
  assert.equal(harmonicPatternsMode(resolved2), "record");
  const rec = await readHarmonicsView(resolved2, { now: at });
  assert.equal(rec.mode, "record");
  assert.deepEqual(Object.keys(rec.charts).sort(), HARMONICS_CHARTS.map((c) => c.tf).sort(), "every chart is read (no bars seeded: empty charts)");
  resetFeatureSwitchMemoForTests();
});

// ------------------------------------------------------------------ no decision or Omega path reaches the harmonics

const HARMONIC_FILES = ["src/harmonic-patterns.mjs", "src/harmonics-view.mjs"].map((p) => normalize(join(ROOT, p)));
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(mjs|js|ts|tsx)$/.test(name) && !/\.d\.m?ts$/.test(name)) out.push(p);
  }
  return out;
}
function relImports(file) {
  const out = [];
  for (const m of readFileSync(file, "utf8").matchAll(IMPORT_RE)) {
    if (!m[1].startsWith(".")) continue;
    const p = normalize(resolve(dirname(file), m[1]));
    const hit = [p, `${p}.mjs`, `${p}.ts`, `${p}.js`].find((c) => existsSync(c) && statSync(c).isFile());
    if (hit) out.push(hit);
  }
  return out;
}

const PRZ_LEVELS = normalize(join(ROOT, "src/harmonic-prz-levels.mjs"));
/** PR-H2: the harmonic navigator, the second decision-path module that reads the detector (its patterns and PR-H1 targets). */
const NAV = normalize(join(ROOT, "src/harmonic-nav.mjs"));
/** PR-H5: the 1m harmonic PRZ, the third decision-path module that reads the detector (the 1m chart and PR-H1 targets). */
const H1M = normalize(join(ROOT, "src/harmonic-1m-prz.mjs"));
/** SW2 (owner 2026-12-06: "pattern semua TF, harmonic juga semua TF baik yang masih forming maupun sudah fit"): the Technical
 * card's harmonics part, the fourth decision-path module that reads the detector (every chart, forming and completed). */
const TECH_PARTS = normalize(join(ROOT, "src/technical-parts.mjs"));

test("HPM-4 no decision or Omega path imports harmonicPatternsMode or harmonics-view.mjs; the detector only through harmonic-prz-levels.mjs (PR-RFC2b), harmonic-nav.mjs (PR-H2), harmonic-1m-prz.mjs (PR-H5) and technical-parts.mjs (SW2)", () => {
  const srcFiles = readdirSync(join(ROOT, "src")).filter((f) => /^(decision-engine|omega|strategy-|war-room).*\.mjs$/.test(f)).map((f) => join(ROOT, "src", f));
  const omegaWorker = walk(join(ROOT, "workers/xauusd-omega"));
  const scanned = [...srcFiles, ...omegaWorker];
  for (const want of ["src/decision-engine.mjs", "src/omega-engine.mjs", "src/strategy-engine.mjs", "src/war-room.mjs", "workers/xauusd-omega/src/omega.mjs"]) {
    assert.ok(scanned.includes(normalize(join(ROOT, want))), `${want} is scanned`);
  }
  // Direct: no mention of the reader or either module.
  for (const f of scanned) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /harmonicPatternsMode|harmonic-patterns|harmonics-view|HARMONIC_PATTERNS_MODE/, relative(ROOT, f));
  }
  // Transitive: the static and dynamic relative imports from those files never reach either module, except the detector
  // through harmonic-prz-levels.mjs (PR-RFC2b) and harmonic-nav.mjs (PR-H2): with those two modules cut, neither is reached.
  const reach = (from, cut = []) => {
    const seen = new Set(), queue = [...from];
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f) || cut.includes(f)) continue;
      seen.add(f);
      for (const g of relImports(f)) if (!seen.has(g)) queue.push(g);
    }
    return seen;
  };
  const seen = reach(scanned, [PRZ_LEVELS, NAV, H1M, TECH_PARTS]);
  for (const h of HARMONIC_FILES) assert.ok(!seen.has(h), `${relative(ROOT, h)} is not reached from a decision or Omega path but through harmonic-prz-levels.mjs or harmonic-nav.mjs`);
  assert.ok(!seen.has(normalize(join(ROOT, "src/chart-patterns-view.mjs"))), "nor is the chart patterns view");
  const all = reach(scanned);
  assert.ok(!all.has(normalize(join(ROOT, "src/harmonics-view.mjs"))), "the view never, even through harmonic-prz-levels.mjs");
  // The Omega Worker never reaches the detector at all.
  assert.ok(!reach(omegaWorker).has(HARMONIC_FILES[0]), "the Omega Worker does not reach the detector");
  // harmonic-prz-levels.mjs takes the detector, its window and the dead-state rule only: never the display mode.
  const prz = readFileSync(PRZ_LEVELS, "utf8");
  assert.match(prz, /import \{ detectHarmonicPatterns, HARMONIC_VIEW_BARS, isDeadHarmonicState \} from "\.\/harmonic-patterns\.mjs";/);
  assert.doesNotMatch(prz, /harmonicPatternsMode|HARMONIC_PATTERNS_MODE|harmonics-view/);
  // harmonic-nav.mjs (PR-H2) likewise: the detector, its window, the dead-state rule and the PR-H1 targets, never the
  // display mode or the view.
  const nav = readFileSync(NAV, "utf8");
  assert.match(nav, /import \{ detectHarmonicPatterns, HARMONIC_VIEW_BARS, isDeadHarmonicState \} from "\.\/harmonic-patterns\.mjs";/);
  assert.doesNotMatch(nav, /harmonicPatternsMode|HARMONIC_PATTERNS_MODE|harmonics-view/);
  // harmonic-1m-prz.mjs (PR-H5) likewise: the detector and the dead-state rule (its own 1m window), never the display
  // mode or the view.
  const h1m = readFileSync(H1M, "utf8");
  assert.match(h1m, /import \{ detectHarmonicPatterns, isDeadHarmonicState \} from "\.\/harmonic-patterns\.mjs";/);
  assert.doesNotMatch(h1m, /harmonicPatternsMode|HARMONIC_PATTERNS_MODE|harmonics-view/);
  // technical-parts.mjs (SW2) likewise: the detector and its reading, never the display mode or the view.
  const tp = readFileSync(TECH_PARTS, "utf8");
  assert.match(tp, /import \{ detectHarmonicPatterns, HARMONIC_VIEW_BARS \} from "\.\/harmonic-patterns\.mjs";/);
  assert.doesNotMatch(tp, /harmonicPatternsMode|HARMONIC_PATTERNS_MODE|harmonics-view/);

  // algo-structure-frame.mjs (PR-AL0, #903, unwired Algo Labs frame) likewise: the detector and dead-state rule only,
  // never the display mode or the view.
  const algoFrame = readFileSync(normalize(join(ROOT, "src/algo-structure-frame.mjs")), "utf8");
  assert.match(algoFrame, /import \{ detectHarmonicPatterns, isDeadHarmonicState \} from "\.\/harmonic-patterns\.mjs";/);
  assert.doesNotMatch(algoFrame, /harmonicPatternsMode|HARMONIC_PATTERNS_MODE|harmonics-view/);

  // Repository-wide: only the two views, the targets (PR-H1), the navigator (PR-H2), the 1m PRZ (PR-H5), the Technical card's harmonics part (SW2), the public harmonics feed for CTA
  // (PH1, src/public-harmonics.mjs: the detector, the targets and the view's chart list), algo-structure-frame.mjs (PR-AL0, #903, unwired) and index.ts routing import them.
  const importers = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "workers"))]
    .filter((f) => !HARMONIC_FILES.includes(f) || f.endsWith("harmonics-view.mjs"))
    .filter((f) => relImports(f).some((g) => HARMONIC_FILES.includes(g)))
    .map((f) => relative(ROOT, f).split("\\").join("/"))
    .sort();
  assert.deepEqual(importers, ["src/algo-structure-frame.mjs", "src/chart-patterns-view.mjs", "src/harmonic-1m-prz.mjs", "src/harmonic-nav.mjs", "src/harmonic-prz-levels.mjs", "src/harmonic-targets.mjs", "src/harmonics-view.mjs", "src/index.ts", "src/public-harmonics.mjs", "src/technical-parts.mjs"]);
});
