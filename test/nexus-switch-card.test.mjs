// A page's own switch card (owner 2026-12-11, relayed: "pindahkan semua feature switch ke masing-masing kartu, kecuali
// master switch tetap di setting"; Orchestrator: one page per PR, in importance order, each PR removing its rows from
// Master Switch). components/SwitchCard.tsx draws the rows lib/switchHomes.ts gives a page with Master Switch's own row
// (SwitchRowView), confirm (confirmText) and one write (postSwitch). First page: Councils, CFC_MODE.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const FS1 = JSON.parse(read("test/fixtures/nexus-fs1/feature-switches.json"));
const FS1_VIEWER = JSON.parse(read("test/fixtures/nexus-fs1/feature-switches-viewer.json"));
const CARD = "workers/xauusd-nexus-dashboard/ui/src/components/SwitchCard.tsx";
const COUNCILS = "workers/xauusd-nexus-dashboard/ui/src/pages/Councils.tsx";

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/switchHomes"; export { SwitchCardView } from "./src/components/SwitchCard"; export { modelTabOfHash } from "./src/pages/Model"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = async (props) => { const u = await ui(); return u.renderToStaticMarkup(u.createElement(u.SwitchCardView, props)); };

test("SC1 the card's one write is postSwitch behind the shared confirm, then a fresh read; no route of its own", () => {
  const c = read(CARD);
  assert.doesNotMatch(c, /\bfetch\(|method:|\/omega\/api\/|"POST"/, "the card fetches nothing by itself");
  assert.match(c, /const t = confirmText\(r, c\);\n\s+const ok = await confirm\(\{ title: t\.title, tone: t\.tone, confirmLabel: t\.confirmLabel, typed: t\.typed \?\? undefined, body: <ConfirmBody t=\{t\} \/> \}\);\n\s+if \(!ok\) return;/);
  assert.match(c, /if \(!canChange\(r, switchesOf\(d\)\.canControl\)\) return;/, "a viewer or a read-only row never reaches the write");
  assert.match(c, /const res = await postSwitch\(postBody\(r, c\)\);/);
  assert.match(c, /await poll\.refresh\(\);/);
  assert.match(c, /usePoll\(\(\) => \(held \? Promise\.resolve\(fs\) : get\(FS_PATH\)\), held \? 0 : FS_POLL_MS\)/);
  assert.match(c, /keys=\{homeKeys\(page, card\)\}/, "the rows come from the mapping, by page (and card, where a page has two)");
});

test("SC2 the rows in the mapping's order; a viewer sees values only; unread and missing say so", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.homeKeys("councils"), ["CFC_MODE"]);
  assert.deepEqual(u.homeKeys("omega"), ["limit_first", "limit_first_conf", "limit_supersede", "LIMIT_FIRST_DISCIPLINE_MODE",
    "profit_lock_gate", "change_thresholds", "pm_fast_1m", "reentry_1m", "cd_gate", "zone_mgmt", "zone_sd", "PM_LINES_OFF", "PM_REFUSAL_THROTTLE_MODE"]);
  const two = await html({ d: FS1, keys: ["RSI_BREAKER_MODE", "CFC_MODE"] });
  assert.ok(two.indexOf(">RSI_BREAKER_MODE<") < two.indexOf(">CFC_MODE<"), "keys order");
  assert.match(two, /aria-pressed="true"/);
  const viewer = await html({ d: FS1_VIEWER, keys: ["CFC_MODE"] });
  assert.doesNotMatch(viewer, /aria-pressed|role="switch"|Reset to/);
  assert.match(viewer, /read only/);
  assert.match(await html({ d: null, keys: ["CFC_MODE"] }), /switches not read/);
  assert.match(await html({ d: FS1, keys: ["NOT_A_SWITCH"] }), /not a switch yet/);
});

test("SC3 Councils: the CFC_MODE card under the header; CFC_MODE left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read(COUNCILS);
  assert.match(p, /<CouncilHeader [^\n]*\/>\n\s+<SwitchCard page="councils" id="cfc-switches" title="Switch" \/>/);
  assert.equal(u.onMaster("CFC_MODE"), false);
  assert.equal(u.homeOf("CFC_MODE").label, "Councils");
  assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === "CFC_MODE"));
});

// METRIC_REBUTTAL left with the metric shadow arm (owner 2026-12-13): the journal's card holds OWNER_CORRECTIONS alone.
test("SC4 Decision Journal: OWNER_CORRECTIONS on the journal's card under its header; it left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Audit.tsx");
  assert.match(p, /<\/Panel>\n(?:\s+\{\/\*[^]*?\*\/\}\n)?\s+<SwitchCard page="audit" id="journal-switches" title="Switches" \/>/);
  assert.deepEqual(u.homeKeys("audit"), ["OWNER_CORRECTIONS"]);
  for (const k of ["OWNER_CORRECTIONS"]) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  // A read-only row on the card shows its value and no control (the store decides read_only, as on Master Switch); no
  // registry row is read-only now, so the store's flag is set on the fixture's row here.
  const roFs = { ...FS1, switches: FS1.switches.map((r) => (r.key === "OWNER_CORRECTIONS" ? { ...r, read_only: true } : r)) };
  assert.match(await html({ d: FS1, keys: ["OWNER_CORRECTIONS"] }), /aria-label="[^"]*\(OWNER_CORRECTIONS\)"/, "writable: its control");
  assert.doesNotMatch(await html({ d: roFs, keys: ["OWNER_CORRECTIONS"] }), /aria-label="[^"]*\(OWNER_CORRECTIONS\)"/, "read only: no control");
});

test("SC5 Omega: its two cards (Entry orders, Position Manager) sit on a Setup tab of their own, off the terminal view; all 13 rows left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Omega.tsx");
  // The Setup tab strip has a Switches tab, and the deep link (#setup/switches or #/omega/setup/switches) opens it.
  assert.match(p, /\["switches", "Switches"\]\] as const\)\.map/);
  assert.ok(p.includes(String.raw`/^#(?:\/omega\/)?setup(?:\/(engine|profile|connection|switches))?$/`), "the deep link");
  // Both cards render only on that tab, one above the other, and nowhere else on the page.
  assert.match(p, /\{setupTab === "switches" \? \(\n\s+<div id="omega-setup-switches" className="flex flex-col gap-4">\n\s+<SwitchCard page="omega" card="Entry orders" id="omega-entry-switches" title="Entry orders" \/>\n\s+<SwitchCard page="omega" card="Position Manager" id="omega-pm-switches" title="Position Manager" \/>/);
  assert.equal(p.match(/<SwitchCard /g).length, 2);
  assert.deepEqual(u.homeKeys("omega", "Entry orders"), ["limit_first", "limit_first_conf", "limit_supersede", "LIMIT_FIRST_DISCIPLINE_MODE"]);
  assert.deepEqual(u.homeKeys("omega", "Position Manager"), ["profit_lock_gate", "change_thresholds", "pm_fast_1m", "reentry_1m", "cd_gate", "zone_mgmt", "zone_sd", "PM_LINES_OFF", "PM_REFUSAL_THROTTLE_MODE"]);
  assert.equal(u.homeKeys("omega").length, 13);
  for (const k of u.homeKeys("omega")) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  // Master Switch's "On their cards" link opens the Setup tab straight away.
  assert.ok(u.SWITCH_HOMES.filter((h) => h.page === "omega").every((h) => h.href === "/#/omega/setup/switches"));
});

const GATING = ["PRE_COUNCIL_GATES_MODE", "COUNCIL_CONF_RETRY", "COUNCIL_SKIP_BLOCKED", "SCALP_HORIZON_WEIGHTS_MODE", "DECIDE_PRICE_GATE_MODE", "SMC_CONFIRM_MODE", "FRESH_PATTERN_MODE", "ROOM_BREAKOUT_WAIVE", "SQUEEZE_GUARD", "RANGE_CELL_GATE", "CELL_GATE_MIN_SETUPS", "CELL_GATE_MIN_MEAN_R", "CELL_GATE_EVIDENCE_MODE", "STRATEGY_VETOES_OFF", "TP1_KEY_ZONE_MODE", "TP1_MIN_R", "GRID_ADAPT_MODE"];
test("SC6 Risk Gates: 17 rows (a large page, owner 2026-12-11) on a Setup tab beside Pipeline; the node panels link a moved switch to its home", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Gating.tsx");
  // Two page tabs; #/gating/setup opens Setup; the one card is on Setup only, the pipeline on Pipeline only.
  assert.match(p, /\(\["pipeline", "setup"\] as const\)\.map\(\(t\) => <button key=\{t\} type="button" role="tab" id=\{`gating-tab-\$\{t\}`\}/);
  assert.match(p, /export const gatingTabOfHash = \(hash: string\): GatingTab => \(\/\^#\\\/gating\\\/setup\(\?:\$\|\\\/\)\/\.test\(hash\) \? "setup" : "pipeline"\);/);
  assert.match(p, /\{page === "setup" \? \([^]*?<SwitchCard page="gating" id="gating-switches" title="Gate switches" fs=\{initial\?\.fs\} \/>\n\s+\) : \(<>/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.deepEqual(u.homeKeys("gating"), GATING);
  assert.ok(GATING.length >= 8, "a tab: 8 rows or more");
  for (const k of GATING) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  assert.equal(u.homeOf("GRID_ADAPT_MODE").href, "/#/gating/setup");
  // A node panel names where its switch changes now: this page's Setup, another page's card, or Master Switch until moved.
  assert.match(p, /if \(!h\?\.moved\) return \{ text: WHERE_TEXT\.fs1_page, hint: WHERE_HINT\.fs1_page, href: "\/#\/switches", link: "Master Switch" \};/);
  assert.ok(!/href="\/#\/switches"/.test(p), "no fixed Master Switch link left in the page");
});

test("SC7 Technical Analysis: its 5 Confluence rows (a small page, so a card) under the heading; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/TechnicalAnalysis.tsx");
  assert.match(p, /<\/h1>\n[^]*?<\/div>\n(?:\s+\{\/\*[^]*?\*\/\}\n)?\s+<SwitchCard page="technical-analysis" id="ta-switches" title="Switches" \/>/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  const keys = ["TECH_CONFLUENCE_MODE", "TC_CONF_DROP_MODE", "TC_KEY_LEVEL_MODE", "TC_STRATEGY_MODE", "TC_PM_MODE"];
  assert.deepEqual(u.homeKeys("technical-analysis"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC8 Market Structure: its 3 rows (a small page, so a card) under the heading, in every state of the page; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Structure.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /return <StructureView d=\{poll\.data\} poll=\{poll\} switches=\{<SwitchCard page="structure" id="structure-switches" title="Switches" \/>\} \/>;/);
  // Page draws it right under the heading; the unread, off and live states all pass it on, and the unread state is
  // called as a function from StructureView, so the page root stays one Page and the card is not remounted.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 4);
  assert.match(p, /if \(d == null && poll\) return StructureUnread\(\{ poll, switches \}\);/);
  assert.doesNotMatch(p, /<StructureUnread /);
  const keys = ["MSS_WITNESS_MODE", "SMC_STRUCTURE_MODE", "ICT_SETUP_MODE"];
  assert.deepEqual(u.homeKeys("structure"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC9 Supply & Demand: its 11 rows (a large page, so a tab) on Setup beside Zones; #/zones/setup opens it; the page's links go there; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Zones.tsx");
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /<SwitchCard page="zones" id="zones-switches" title="Zone switches" fs=\{fs\} \/>/);
  // The tabs and the hash reader: Setup only on #/zones/setup (or below it); anything else is Zones.
  assert.match(p, /export const zonesTabOfHash = \(hash: string\): ZonesTab => \(\/\^#\\\/zones\\\/setup\(\?:\$\|\\\/\)\/\.test\(hash\) \? "setup" : "zones"\);/);
  assert.match(p, /window\.history\.replaceState\(null, "", t === "setup" \? "#\/zones\/setup" : "#\/zones"\)/);
  // Setup answers in every state of the zones read; the other states carry the tabs.
  assert.match(p, /if \(tab === "setup"\) return <ZonesSetup d=\{zones\.data\} tabs=\{tabs\} \/>;/);
  for (const re of [/<ZonesUnread poll=\{zones\} tabs=\{tabs\} \/>/, /<ZonesLoading tabs=\{tabs\} \/>/, /<ZonesView d=\{zones\.data\} switches=\{switches\.data \?\? null\} poll=\{zones\} tabs=\{tabs\} \/>/, /return <ZonesOff tabs=\{tabs\} \/>;/]) assert.match(p, re);
  // The page's own links (the breaker's and ZONE_READINGS off) go to Setup, not to Master Switch.
  assert.doesNotMatch(p, /href="\/#\/switches"/);
  assert.equal(p.match(/href=\{SETUP_HREF\}/g).length, 2);
  const keys = ["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "SMC_ZONE_AHEAD_MODE", "KEY_LEVEL_ZONE_TYPES", "ZONE_AIM_OFF", "ZONE_AIM_TP", "ZONE_SOURCES_OFF", "ZONE_READINGS", "KEY_LEVEL_SET", "SD_LEVELS", "WORN_ZONE_OBSTACLE_MODE"];
  assert.deepEqual(u.homeKeys("zones"), keys);
  assert.ok(keys.length >= 8, "a tab: 8 rows or more");
  assert.equal(u.homeOf("ZONE_READINGS").href, "/#/zones/setup");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC10 Liquidity: its 4 rows (a small page, so a card) under the heading, in every state of the page; the off line scrolls to it; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Liquidity.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="liquidity" id=\{SWITCHES_ID\} title="Switches" \/>;/);
  // Page draws it right under the heading; the unread state and LiquidityView's two states all pass it on, and
  // LiquidityView is called as a function, so the page root stays one Page and the card is not remounted.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 3);
  assert.match(p, /return LiquidityView\(\{ d: liquidity\.data,[^]*?switches \}\);/);
  assert.doesNotMatch(p, /<LiquidityView /);
  // The LENS_LEVEL_READINGS off line: Switches, scrolling to the card's title; no link to Master Switch is left.
  assert.match(p, /document\.getElementById\(`\$\{SWITCHES_ID\}-title`\)\?\.scrollIntoView/);
  assert.doesNotMatch(p, /href="\/#\/switches"/);
  const keys = ["LIQUIDITY_WITNESS", "LENS_ROOM_LINE", "LENS_LEVEL_READINGS", "SL_LIQUIDITY_BUFFER_MODE"];
  assert.deepEqual(u.homeKeys("liquidity"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC11 AMD Cycle: its 4 rows (a small page, so a card) under the heading, in every state and on every tab; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Amd.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="amd" id="amd-switches" title="Switches" \/>;/);
  // Page draws it right under the heading; the unread state and the body's three states all pass it on. The page calls
  // AmdUnread and the hook-free AmdBody as functions with its own tab (no keyed <AmdView />), so the page root stays one
  // Page and the card is not remounted when the answer lands or the tab changes.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 4);
  assert.match(p, /if \(amd\.data == null\) return AmdUnread\(\{ poll: amd, tf, onTf: setTf, switches \}\);/);
  assert.match(p, /return AmdBody\(\{ d: amd\.data,[^]*?tf, onPick: setTf, switches \}\);/);
  assert.doesNotMatch(p, /<AmdView |<AmdUnread |<AmdBody /);
  // AmdView (the render check's view) keeps its own tab and hands the same body over.
  assert.match(p, /return AmdBody\(\{ d, agents, candles, mark, polls, tf, onPick: pick, switches \}\);/);
  const body = p.slice(p.indexOf("function AmdBody("), p.indexOf("export function AmdUnread("));
  assert.doesNotMatch(body, /\buse[A-Z]\w*\(/, "AmdBody has no hooks");
  const keys = ["AMD_MODE", "AMD_MANIPULATION_GUARD_MODE", "AMD_GUARD_SCOPE", "AMD_CORROBORATION_MODE"];
  assert.deepEqual(u.homeKeys("amd"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC12 Chart Patterns: its 1 row (a small page, so a card) under the heading, in every state; it left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Patterns.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="patterns" id="patterns-switches" title="Switches" \/>;/);
  // Page draws it right under the heading; the unread state and the view's two states all pass it on. The page calls the
  // hook-free PatternsUnread and PatternsView as functions, so the page root stays one Page and the card is not remounted
  // when the answer lands or the chart tab changes.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 3);
  assert.match(p, /if \(patterns\.data == null\) return PatternsUnread\(\{ poll: patterns, switches \}\);/);
  assert.match(p, /return PatternsView\(\{ d: patterns\.data,[^]*?tf, onTab: setTf, switches \}\);/);
  assert.doesNotMatch(p, /<PatternsView |<PatternsUnread /);
  const view = p.slice(p.indexOf("export function PatternsView("), p.indexOf("export function PatternsUnread("));
  assert.doesNotMatch(view, /\buse[A-Z]\w*\(/, "PatternsView has no hooks");
  const keys = ["CHART_PATTERNS_MODE"];
  assert.deepEqual(u.homeKeys("patterns"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC13 Harmonics: its 4 rows (a small page, so a card) under the heading, in every state and on every tab; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Harmonics.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="harmonics" id="harmonics-switches" title="Switches" \/>;/);
  // Page draws it right under the heading; the unread state and the body's three states all pass it on. The page holds
  // the picks (useHarmonicsState) and calls HarmonicsUnread and the hook-free HarmonicsBody as functions (no
  // <HarmonicsView />), so the page root stays one Page and the card is not remounted when the answer lands.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 4);
  assert.match(p, /const s = useHarmonicsState\(harmonics\.data, mark\.dim\);/);
  assert.match(p, /if \(harmonics\.data == null\) return HarmonicsUnread\(\{ poll: harmonics, switches \}\);/);
  assert.match(p, /return HarmonicsBody\(\{ d: harmonics\.data, poll: harmonics, s, switches \}\);/);
  assert.doesNotMatch(p, /<HarmonicsView |<HarmonicsUnread |<HarmonicsBody /);
  // HarmonicsView (the render check's view) holds its own picks and hands the same body over.
  assert.match(p, /const s = useHarmonicsState\(d, mark\.dim, initialTf, initialBucket\);\n  return HarmonicsBody\(\{ d, poll, s, switches \}\);/);
  const body = p.slice(p.indexOf("function HarmonicsBody("), p.indexOf("export function HarmonicsUnread("));
  assert.doesNotMatch(body, /\buse[A-Z]\w*\(/, "HarmonicsBody has no hooks");
  const keys = ["HARMONIC_PATTERNS_MODE", "HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE", "HARMONIC_1M_PRZ_MODE"];
  assert.deepEqual(u.homeKeys("harmonics"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC14 Opening Range (ORB): its 1 row (a small page, so a card) under the heading, in every state; it left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Orb.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="orb" id="orb-switches" title="Switches" \/>;/);
  // Page draws it right under the heading; the unread state and the view's two states all pass it on. The page calls the
  // hook-free OrbUnread and OrbView as functions, so the page root stays one Page and the card is not remounted when
  // the answer lands.
  assert.match(p, /\{heading\}\{switches\}\{children\}/);
  assert.equal(p.match(/<Page heading=\{[^]*?\} switches=\{switches\}>/g).length, 3);
  assert.match(p, /if \(orb\.data == null\) return OrbUnread\(\{ poll: orb, switches \}\);/);
  assert.match(p, /return OrbView\(\{ d: orb\.data,[^]*?switches \}\);/);
  assert.doesNotMatch(p, /<OrbView |<OrbUnread /);
  const view = p.slice(p.indexOf("export function OrbView("), p.indexOf("export function OrbUnread("));
  assert.doesNotMatch(view, /\buse[A-Z]\w*\(/, "OrbView has no hooks");
  const keys = ["ORB_REGIME_ROUTER_MODE"];
  assert.deepEqual(u.homeKeys("orb"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC15 Economic Calendar: its 4 rows (a small page, so a card) under the header panel, in every state; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Calendar.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  // CalendarView is the page's only root in every state (loading, error, empty, events), so the card it draws under the
  // header panel is not remounted when the answer lands.
  assert.match(p, /<CalendarView v=\{poll\.data as any\} poll=\{poll\} all=\{all\} onAll=\{setAll\} switches=\{<SwitchCard page="calendar" id="calendar-switches" title="Switches" \/>\} \/>;/);
  assert.match(p, /All currencies and impacts<\/label>\n      <\/Panel>\n      \{switches\}/);
  assert.equal(p.match(/\{switches\}/g).length, 1);
  // BLACKOUT_BEFORE_MINUTES' fifteen values wrap inside the row on a phone instead of running off its edge (one row
  // component for every card and Master Switch).
  const sw = read("workers/xauusd-nexus-dashboard/ui/src/pages/Switches.tsx");
  assert.match(sw, /<div role="group" aria-label=\{`\$\{r\.label\} \(\$\{r\.key\}\)`\}\s+className=\{clsx\("inline-flex min-w-0 max-w-full flex-wrap gap-0\.5 /);
  const keys = ["CALENDAR_CONTRARIAN", "CALENDAR_PRIMARY_MODE", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES", "EVENT_TRIGGER_MODE"];
  assert.deepEqual(u.homeKeys("calendar"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC16 News: its 1 row (a small page, so a card) under the heading, above the tabs; it left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/News.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  // One card for every tab: it sits in the page root between the heading and the tab bar, outside the keyed tab body,
  // so a tab change does not remount it.
  assert.match(p, /<\/h1>[^]*?<\/div>\n[^]*?<SwitchCard page="news" id="news-switches" title="Switches" \/>\n      <NewsTabs tab=\{tab\} onPick=\{pick\} \/>\n      <Panel><Body key=\{tab\} \/><\/Panel>/);
  const keys = ["NEWS_GEOPOLITICS_MODE"];
  assert.deepEqual(u.homeKeys("news"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
});

test("SC17 Shadow Testing: its 2 rows (a small page, so a card) under the header panel, in every state; both left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Shadow.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  // In the page root, after the cockpit and outside the loading, error and cockpit branches (cockpit, 2026-12-12):
  // the card shows whatever the shadow read did.
  assert.match(p, /\{phase === "error" \? <Panel><PollError poll=\{poll\} \/><\/Panel> : phase === "loading" \? <Panel><Skeleton rows=\{6\} \/><\/Panel> : \(/);
  assert.match(p, /        <\/Cockpit>\n      \)\}\n      <SwitchCard page="shadow" id="shadow-switches" title="Switches" \/>\n    <\/div>\n  \);/, "outside the state branches");
  const keys = ["MODE_SHADOW_EVIDENCE", "MODE_PROBATION"];
  assert.deepEqual(u.homeKeys("shadow"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  const owner = await html({ d: FS1, keys });
  assert.match(owner, /data-switch-card="MODE_SHADOW_EVIDENCE,MODE_PROBATION"/);
  for (const k of keys) assert.match(owner, new RegExp(`aria-checked="(true|false)" aria-label="[^"]*\\(${k}\\)"`), `${k} has its control`);
  const viewer = await html({ d: FS1_VIEWER, keys });
  assert.ok(!viewer.includes('role="switch"') && !viewer.includes('role="group"'), "a viewer gets no control");
});

test("SC18 Aether: its 2 rows (a small page, so a card) under the header panel, in both states, at one place; both left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Aether.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /const switches = <SwitchCard page="aether" id="aether-switches" title="Switches" \/>;\n  if \(!o\) return \(/);
  // The second child of the page root in the unavailable state and in the loaded one, so the first answer does not remount it.
  assert.match(p, /Aether unavailable[^\n]*\n      <\/Panel>\n      \{switches\}\n    <\/div>/);
  // Loaded (cockpit, 2026-12-12): the header and the cockpit are the first child, the card the second.
  assert.match(p, /<\/Cockpit>\n      <\/div>\n      \{switches\}\n    <\/div>\n  \);/);
  assert.equal(p.match(/\{switches\}/g).length, 2);
  const keys = ["SHADOW_KNOWLEDGE_ENABLED", "KNOWLEDGE_VERDICT_POSTS"];
  assert.deepEqual(u.homeKeys("aether"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  const owner = await html({ d: FS1, keys });
  assert.match(owner, /data-switch-card="SHADOW_KNOWLEDGE_ENABLED,KNOWLEDGE_VERDICT_POSTS"/);
  for (const k of keys) assert.match(owner, new RegExp(`aria-label="[^"]*\\(${k}\\)"`), `${k} has its control`);
  const viewer = await html({ d: FS1_VIEWER, keys });
  assert.ok(!viewer.includes('role="switch"') && !viewer.includes('role="group"'), "a viewer gets no control");
});

test("SC19 Strategy Agents: its 3 rows (a small page, so a card) under the registry panel, at one place; all left Master Switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Strategy.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  // In the page's one return, right under the registry panel (cockpit, 2026-12-12: the latest decision is a drawer chip).
  assert.match(p, /<Panel title="Registry"[^\n]*\n[^\n]*\n      <\/Panel>\n\n      <SwitchCard page="strategy" id="strategy-switches" title="Switches" \/>\n    <\/div>\n  \);/);
  const keys = ["STRATEGY_AGENTS_LIVE", "AGENT_POLICY_MODE", "AGENT_VETO_RULE"];
  assert.deepEqual(u.homeKeys("strategy"), keys);
  assert.ok(keys.length < 8, "a card: under 8 rows and one card");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  const owner = await html({ d: FS1, keys });
  assert.match(owner, /data-switch-card="STRATEGY_AGENTS_LIVE,AGENT_POLICY_MODE,AGENT_VETO_RULE"/);
  for (const k of keys) assert.match(owner, new RegExp(`aria-label="[^"]*\\(${k}\\)`), `${k} has its control`);
  const viewer = await html({ d: FS1_VIEWER, keys });
  assert.ok(!viewer.includes('role="switch"') && !viewer.includes('role="group"'), "a viewer gets no control");
});

test("SC20 Model Lab: its 8 rows (a large page, so a tab) on Setup beside Models; #/model/setup opens it; the router card links there; all left Master Switch, the last", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const p = read("workers/xauusd-nexus-dashboard/ui/src/pages/Model.tsx");
  assert.match(p, /import SwitchCard from "\.\.\/components\/SwitchCard";/);
  assert.equal(p.match(/<SwitchCard /g).length, 1);
  assert.match(p, /<SwitchCard page="model" id="model-switches" title="Model switches" fs=\{fs\} \/>/);
  // The tabs and the hash reader: Setup only on #/model/setup (or below it); anything else is Models.
  assert.match(p, /export const modelTabOfHash = \(hash: string\): ModelTab => \(\/\^#\\\/model\\\/setup\(\?:\$\|\\\/\)\/\.test\(hash\) \? "setup" : "models"\);/);
  for (const [h, t] of [["#/model/setup", "setup"], ["#/model/setup/x", "setup"], ["#/model", "models"], ["#/model/setupx", "models"], ["", "models"]]) assert.equal(u.modelTabOfHash(h), t, h);
  assert.match(p, /window\.history\.replaceState\(null, "", t === "setup" \? "#\/model\/setup" : "#\/model"\)/);
  // Setup stands alone (no model read is made there); Models carries the tabs above its panels.
  assert.match(p, /if \(tab === "setup"\) return <ModelSetup tabs=\{tabs\} \/>;\n  return <ModelPanels tabs=\{tabs\} \/>;/);
  assert.match(p, /\{tabs\}\n      <Cockpit id="model"/, "Models: the tabs above the cockpit (the learning loop replaced the pipeline panel, 2026-12-12)");
  const setup = p.slice(p.indexOf("export function ModelSetup("), p.indexOf("export default function Model("));
  assert.ok(!/usePoll|get\(/.test(setup), "Setup reads only the switches");
  // The router card on Status: read only, its link goes to Setup, not to Master Switch.
  const rc = read("workers/xauusd-nexus-dashboard/ui/src/components/ModelRouterCard.tsx");
  assert.doesNotMatch(rc, /href="\/#\/switches"/);
  assert.match(rc, /<a href="\/#\/model\/setup"[^>]*>Model Lab › Setup /);
  assert.match(rc, /Read-only here\. Change them on Model Lab's Setup tab\./);
  // Seven rows: the two Anthropic shadow switches left (2026-12-14) and SB1's SHADOW_MODEL_ROUTER with the news shadow
  // comparison (owner 2026-12-13); OUTCOME_SCORING_V4_MODE joined (2026-12-13). The tab was made for nine and stays.
  // MODEL_BASELINE_REGULARIZED (#1036's trainer switch, registered 2026-12-15) is the eighth.
  const keys = ["ROUTER_DECISION", "ROUTER_TEXT", "CONFIDENCE_CALIBRATION_MODE", "MODEL_GBM_CONNECT", "MODEL_BASELINE_REGULARIZED", "RSI_MODE", "RSI_META_MODE", "OUTCOME_SCORING_V4_MODE"];
  assert.deepEqual(u.homeKeys("model"), keys);
  assert.equal(keys.length, 8, "the page's eight model rows");
  assert.equal(u.homeOf("ROUTER_DECISION").href, "/#/model/setup");
  for (const k of keys) {
    assert.equal(u.onMaster(k), false, k);
    assert.ok(!u.masterPayload(FS1).switches.some((r) => r.key === k), k);
  }
  // The last page: only the master rows stay on Master Switch, and TP_PARTIAL_1R_MODE and QUORUM_DISCOUNT_MODE (2026-12-12, added without a UI
  // change) until a UI PR gives it a page.
  assert.deepEqual(u.masterPayload(FS1).switches.map((r) => r.key).sort(), ["ALGO_LABS_MODE", "COUNCIL_SUBSTITUTE_GATE_MODE", "DEBIAS_QUORUM_MODE", "QUORUM_DISCOUNT_MODE", "RSI_BREAKER_MODE", "TP_PARTIAL_1R_MODE"]);
  const owner = await html({ d: FS1, keys });
  assert.match(owner, new RegExp(`data-switch-card="${keys.join(",")}"`));
  const viewer = await html({ d: FS1_VIEWER, keys });
  assert.ok(!viewer.includes('role="switch"') && !viewer.includes('role="group"'), "a viewer gets no control");
});
