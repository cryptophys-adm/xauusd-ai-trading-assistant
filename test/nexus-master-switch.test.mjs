// System › Master Switch (owner 2026-12-11, relayed: "pindahkan semua feature switch ke masing-masing kartu, kecuali master
// switch tetap di setting ganti nama dari feature switch menjadi master switch"; Orchestrator 2026-12-11: the mapping as
// approved, engine masters as status tiles linking to their controls, rows stay on Master Switch until their page's PR
// lands). Every registry row has exactly one home (a master row or one page card); the page shows the master rows first,
// then the rows not moved yet; the moved rows are gone from it; the engine tiles only link; the label is renamed while
// the route and key stay "switches".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const FS1 = JSON.parse(read("test/fixtures/nexus-fs1/feature-switches.json"));
const FS1_VIEWER = JSON.parse(read("test/fixtures/nexus-fs1/feature-switches-viewer.json"));
const LIB = "workers/xauusd-nexus-dashboard/ui/src/lib/switchHomes.ts";
const PAGE = "workers/xauusd-nexus-dashboard/ui/src/pages/Switches.tsx";
const SHELL = "workers/xauusd-nexus-dashboard/ui/src/components/AppShell.tsx";

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/switchHomes"; export { switchesOf, columnsOf } from "./src/lib/featureSwitches"; export { MasterSwitchView } from "./src/pages/Switches"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const REGISTRY = FEATURE_SWITCHES.map((e) => e.key);
// Rows the UI has not given a page yet: they stay on Master Switch (onMaster's fallback for a key the mapping does not
// know). TP_PARTIAL_1R_MODE and QUORUM_DISCOUNT_MODE (2026-12-12) came in PRs that kept the Nexus UI untouched; a UI PR
// gives them their home.
// COUNCIL_SUBSTITUTE_GATE_MODE (2026-12-14) came the same way.
// DEBIAS_QUORUM_MODE (#1036, registered 2026-12-15) too; MODEL_BASELINE_REGULARIZED went straight to Model Lab's Setup tab.
const UNHOMED = ["TP_PARTIAL_1R_MODE", "QUORUM_DISCOUNT_MODE", "COUNCIL_SUBSTITUTE_GATE_MODE", "DEBIAS_QUORUM_MODE"];
const MOVED = ["ENTRY_ZONE_MODE", "LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "LIMIT_TP_MAX_R", "TREND_CONTINUATION_MODE", "CFC_MODE", "OWNER_CORRECTIONS", "limit_first", "limit_first_conf", "limit_supersede", "LIMIT_FIRST_DISCIPLINE_MODE", "profit_lock_gate", "change_thresholds", "pm_fast_1m", "reentry_1m", "cd_gate", "zone_mgmt", "zone_sd", "PM_LINES_OFF", "PM_REFUSAL_THROTTLE_MODE", "PRE_COUNCIL_GATES_MODE", "COUNCIL_CONF_RETRY", "COUNCIL_SKIP_BLOCKED", "SCALP_HORIZON_WEIGHTS_MODE", "DECIDE_PRICE_GATE_MODE", "SMC_CONFIRM_MODE", "FRESH_PATTERN_MODE", "ROOM_BREAKOUT_WAIVE", "SQUEEZE_GUARD", "RANGE_CELL_GATE", "CELL_GATE_MIN_SETUPS", "CELL_GATE_MIN_MEAN_R", "CELL_GATE_EVIDENCE_MODE", "STRATEGY_VETOES_OFF", "TP1_KEY_ZONE_MODE", "TP1_MIN_R", "GRID_ADAPT_MODE", "TECH_CONFLUENCE_MODE", "TC_CONF_DROP_MODE", "TC_KEY_LEVEL_MODE", "TC_STRATEGY_MODE", "TC_PM_MODE", "AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE", "MSS_WITNESS_MODE", "SMC_STRUCTURE_MODE", "ICT_SETUP_MODE", "ZONE_PRIORITY", "ZONE_AHEAD_MODE", "SMC_ZONE_AHEAD_MODE", "KEY_LEVEL_ZONE_TYPES", "ZONE_AIM_OFF", "ZONE_AIM_TP", "ZONE_SOURCES_OFF", "ZONE_READINGS", "KEY_LEVEL_SET", "SD_LEVELS", "WORN_ZONE_OBSTACLE_MODE", "LIQUIDITY_WITNESS", "LENS_ROOM_LINE", "LENS_LEVEL_READINGS", "SL_LIQUIDITY_BUFFER_MODE", "AMD_MODE", "AMD_MANIPULATION_GUARD_MODE", "AMD_GUARD_SCOPE", "AMD_CORROBORATION_MODE", "CHART_PATTERNS_MODE", "HARMONIC_PATTERNS_MODE", "HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE", "HARMONIC_1M_PRZ_MODE", "ORB_REGIME_ROUTER_MODE", "CALENDAR_CONTRARIAN", "CALENDAR_PRIMARY_MODE", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES", "EVENT_TRIGGER_MODE", "NEWS_GEOPOLITICS_MODE", "MODE_SHADOW_EVIDENCE", "MODE_PROBATION", "SHADOW_KNOWLEDGE_ENABLED", "KNOWLEDGE_VERDICT_POSTS", "STRATEGY_AGENTS_LIVE", "AGENT_POLICY_MODE", "AGENT_VETO_RULE", "ROUTER_DECISION", "ROUTER_TEXT", "CONFIDENCE_CALIBRATION_MODE", "MODEL_GBM_CONNECT", "MODEL_BASELINE_REGULARIZED", "RSI_MODE", "RSI_META_MODE", "OUTCOME_SCORING_V4_MODE", "TAU_CLOCK_MODE"];

test("MS1 coverage: the master keys plus every card's keys equal the registry, each key exactly once", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const all = [...u.MASTER_KEYS, ...u.SWITCH_HOMES.flatMap((h) => h.keys)];
  const dup = all.filter((k, i) => all.indexOf(k) !== i);
  assert.deepEqual(dup, [], `keys with two homes: ${dup.join(", ")}`);
  assert.deepEqual([...all, ...UNHOMED].sort(), [...REGISTRY].sort(), "every registry row has one home (or is named in UNHOMED) and no home names a key the registry lacks");
  for (const k of UNHOMED) assert.ok(!all.includes(k), `${k} has no home yet`);
  assert.deepEqual([...u.MASTER_KEYS], ["ALGO_LABS_MODE", "RSI_BREAKER_MODE"]);
});

test("MS2 the rows on Master Switch plus the moved rows are the registry; the moved rows are exactly the cards built so far", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const shown = REGISTRY.filter((k) => u.onMaster(k));
  const moved = REGISTRY.filter((k) => !u.onMaster(k));
  assert.deepEqual([...moved].sort(), [...MOVED].sort());
  assert.equal(shown.length + moved.length, REGISTRY.length);
  for (const k of u.MASTER_KEYS) assert.ok(u.onMaster(k), `${k} stays on Master Switch`);
  assert.deepEqual(u.SWITCH_HOMES.filter((h) => h.moved).map((h) => h.label), ["War Room", "Councils", "Decision Journal", "Omega", "Omega", "Risk Gates", "Analysis", "Algo Labs", "Market Structure", "Supply & Demand", "Liquidity", "AMD Cycle", "Chart Patterns", "Harmonics", "Opening Range (ORB)", "Economic Calendar", "News", "Shadow Testing", "Aether", "Strategy Agents", "Model Lab", "Activity Clock"]);
  // A key the mapping does not know stays on Master Switch rather than vanishing.
  assert.ok(u.onMaster("SOME_NEW_SWITCH"));
});

test("MS3 the page payload: the master card first with its two rows, the moved rows gone, the rest unchanged", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = u.masterPayload(FS1);
  const keys = p.switches.map((r) => r.key);
  for (const k of MOVED) assert.ok(!keys.includes(k), `${k} left Master Switch`);
  assert.equal(keys.length, FS1.switches.length - MOVED.length);
  const sw = u.switchesOf(p);
  assert.equal(sw.groups[0].id, "master");
  assert.equal(sw.groups[0].label, "Master");
  assert.deepEqual(sw.groups[0].rows.map((r) => r.key).sort(), ["ALGO_LABS_MODE", "RSI_BREAKER_MODE"]);
  assert.equal(sw.canControl, FS1.viewer.can_control === true);
  assert.deepEqual(u.movedHomes(FS1), [{ label: "War Room", href: "/#/", count: 5 }, { label: "Councils", href: "/#/councils", count: 1 }, { label: "Decision Journal", href: "/#/audit", count: 1 }, { label: "Omega", href: "/#/omega/setup/switches", count: 13 }, { label: "Risk Gates", href: "/#/gating/setup", count: 17 }, { label: "Analysis", href: "/#/technical-analysis", count: 5 }, { label: "Algo Labs", href: "/#/algo-labs", count: 2 }, { label: "Market Structure", href: "/#/structure", count: 3 }, { label: "Supply & Demand", href: "/#/zones/setup", count: 11 }, { label: "Liquidity", href: "/#/liquidity", count: 4 }, { label: "AMD Cycle", href: "/#/amd", count: 4 }, { label: "Chart Patterns", href: "/#/patterns", count: 1 }, { label: "Harmonics", href: "/#/harmonics", count: 4 }, { label: "Opening Range (ORB)", href: "/#/orb", count: 1 }, { label: "Economic Calendar", href: "/#/calendar", count: 5 }, { label: "News", href: "/#/news", count: 1 }, { label: "Shadow Testing", href: "/#/shadow", count: 2 }, { label: "Aether", href: "/#/aether", count: 2 }, { label: "Strategy Agents", href: "/#/strategy", count: 3 }, { label: "Model Lab", href: "/#/model/setup", count: 8 }, { label: "Activity Clock", href: "/#/tau-clock/setup", count: 1 }]);
  assert.equal(u.masterPayload(null), null);
});

test("MS4 engine tiles: Omega control, Shadow mode and the MT5 fallback link to their own pages; the owner-only reads say so for a viewer", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const own = u.engineTiles({ owner: true, organism: { organism: { omega: { control_mode: "active" } } }, shadow: { mode: "off" }, feedFallback: { mode: "auto" } });
  assert.deepEqual(own.map((t) => [t.key, t.value, t.tone, t.href]), [["omega", "active", "ok", "/#/omega"], ["shadow", "off", "late", "/#/neurons"], ["feed", "auto", "ok", "/#/feeds"]]);
  const killed = u.engineTiles({ owner: true, organism: { organism: { omega: { control_mode: "killed" } } } });
  assert.deepEqual(killed.map((t) => [t.value, t.tone]), [["killed", "fault"], ["—", "off"], ["—", "off"]]);
  const viewer = u.engineTiles({ owner: false, organism: { organism: { omega: { control_mode: "paused" } } }, shadow: { mode: "on" }, feedFallback: { mode: "auto" } });
  assert.deepEqual(viewer.map((t) => [t.value, t.tone]), [["paused", "late"], ["owner only", "off"], ["owner only", "off"]]);
  // No write: the lib has no fetch and the page's only write is still postSwitch.
  const lib = read(LIB), page = read(PAGE);
  assert.ok(!/fetch\(|postSwitch|\bPOST\b/.test(lib.replace(/\/\/.*$/gm, "")));
  assert.ok(!/\bfetch\(|method:/.test(page), "Switches.tsx fetches nothing by itself");
  const hook = read("workers/xauusd-nexus-dashboard/ui/src/lib/engineTiles.ts");
  assert.ok(!/method:|\bPOST\b/.test(hook), "the tiles' reads are GETs");
  assert.match(page, /const tiles = useEngineTiles\(\);/);
  assert.ok(!/method:\s*"POST"|"POST"/.test(page), "Switches.tsx sends no POST of its own");
  assert.match(page, /await postSwitch\(postBody\(r, c\)\)/);
});

test("MS5 every home's page is a nav page; the nav says Master Switch with the route and key unchanged", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const shell = read(SHELL);
  // A home's link may open a tab inside its page (#/omega/setup/switches); its page is still the nav item.
  for (const h of u.SWITCH_HOMES) {
    const nav = h.href.split("/").slice(0, 3).join("/");
    assert.ok(h.href === nav || h.href.startsWith(`${nav}/`), h.href);
    assert.ok(shell.includes(`href: "${nav}", key: "${h.page}"`), `${h.label}: ${nav} is a nav item`);
  }
  assert.match(shell, /\{ label: "Master Switch", href: "\/#\/switches", key: "switches", icon: ToggleRight \}/);
  // No visible "Feature Switches" left in the UI's code (comments keep their history).
  const files = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } };
  walk(`${UI}src`);
  const left = files.flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && l.includes("Feature Switches")).map((l) => `${f}: ${l.trim().slice(0, 80)}`));
  assert.deepEqual(left, []);
});

test("MS6 the page: the heading, the tiles, the master card, the moved links; a viewer sees values only", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const tiles = u.engineTiles({ owner: true, organism: { organism: { omega: { control_mode: "active" } } }, shadow: { mode: "on" }, feedFallback: { mode: "off" } });
  const html = u.renderToStaticMarkup(u.createElement(u.MasterSwitchView, { d: FS1, tiles }));
  assert.match(html, /Master Switch<\/h1>/);
  assert.ok(html.indexOf("data-engine-tiles") < html.indexOf('aria-label="Master"'), "the tiles sit above the cards");
  // Every non-master row is on its page (Model Lab was the last) but the UNHOMED ones, which keep their group's card here.
  assert.deepEqual([...html.matchAll(/<section[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]).filter((l) => l !== "Engine status"), ["Master", "Plans, entries and targets"]);
  for (const k of UNHOMED) assert.ok(html.includes(`>${k}<`), `${k} stays on Master Switch until its page has it`);
  assert.ok(!html.includes('aria-label="Knowledge and shadow arms"'), "every knowledge and shadow-arm row is on Model Lab's Setup tab");
  // The one card stands in the left column (columnsOf: one group goes left), not beside an empty one.
  assert.deepEqual(u.columnsOf(u.switchesOf(u.masterPayload(FS1)).groups).left.map((g) => g.id), ["master"]);
  assert.ok(!html.includes('aria-label="Strategy agents and councils"'), "every agent and council row is on its page");
  assert.ok(!html.includes('aria-label="Trading-mode evidence"'), "both trading-mode evidence rows are on Shadow Testing");
  assert.ok(!html.includes('aria-label="Liquidity lens and calendar"'), "every lens and calendar row is on Liquidity, Economic Calendar or News");
  assert.ok(!html.includes('aria-label="Demand and supply zones"'), "every zone row is on Supply & Demand's Setup tab");
  for (const k of MOVED) assert.ok(!html.includes(`>${k}<`), `${k} is not on the page`);
  for (const k of ["RSI_BREAKER_MODE", "ALGO_LABS_MODE"]) assert.ok(html.includes(`>${k}<`), `${k} is on the page`);
  assert.match(html, /data-moved-home="\/#\/"/);
  assert.match(html, /data-moved-home="\/#\/algo-labs"/);
  assert.match(html, /data-moved-home="\/#\/model\/setup"/);
  const v = u.renderToStaticMarkup(u.createElement(u.MasterSwitchView, { d: FS1_VIEWER, tiles: u.engineTiles({ owner: false }) }));
  assert.ok(!v.includes('role="switch"'), "a viewer gets no control");
  assert.match(v, /owner only/);
});
