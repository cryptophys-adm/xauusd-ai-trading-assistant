// N1, the Nexus navigation (owner 2026-12-05: "setuju", then "tetap di bawah command"; the doc "Nexus navigation: canonical
// menu, groups and tabs", sections Menu and Collapse behaviour): seven collapsible groups in the order of a trading day,
// the canonical menu labels and page titles, every route and key unchanged, and the collapse rules (a header button with
// aria-expanded; Command and Execution open by default; the current page's group always open; a closed group shows its
// count; the choice kept in the browser; the mobile menu the same).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/navCollapse"; export { NAV_GROUPS, NAV, SideNav } from "./src/components/AppShell"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

// The canonical menu (the doc's Menu table): group, label, route, key.
const MENU = [
  ["Command", [["War Room", "/#/", ""], ["Councils", "/#/councils", "councils"], ["Decision Journal", "/#/audit", "audit"]]],
  ["Execution", [["Omega", "/#/omega", "omega"], ["Risk Gates", "/#/gating", "gating"]]],
  ["Fundamental", [["Economic Calendar", "/#/calendar", "calendar"], ["Macro Room", "/#/correlations", "correlations"]]],
  ["Technical", [["Market Structure", "/#/structure", "structure"], ["Supply & Demand", "/#/zones", "zones"], ["Liquidity", "/#/liquidity", "liquidity"], ["AMD Cycle", "/#/amd", "amd"], ["Opening Range (ORB)", "/#/orb", "orb"], ["Chart Patterns", "/#/patterns", "patterns"], ["Harmonics", "/#/harmonics", "harmonics"]]],
  ["Intelligence", [["Aether", "/#/aether", "aether"], ["Strategy Agents", "/#/strategy", "strategy"], ["Model Lab", "/#/model", "model"], ["Neuron Budget", "/#/neurons", "neurons"]]],
  ["Analytics", [["Performance", "/#/performance", "performance"], ["Signal Scorecards", "/#/scorecards", "scorecards"], ["Shadow Testing", "/#/shadow", "shadow"]]],
  ["System", [["System Health", "/#/status", "status"], ["Data Feeds", "/#/feeds", "feeds"], ["Alerts", "/#/alerts", "alerts"], ["Feature Switches", "/#/switches", "switches"]]]
];
// Every route and key before N1 (the 25 items of the seven flat groups): none may change (bookmarks, Telegram links).
const OLD_ROUTES = ["", "status", "feeds", "omega", "gating", "councils", "performance", "scorecards", "shadow", "calendar", "correlations", "aether", "model", "strategy", "orb", "patterns", "harmonics", "structure", "liquidity", "zones", "amd", "neurons", "audit", "alerts", "switches"];

test("N1-1 the menu: seven groups in order, the canonical labels, every route and key unchanged, Command and Execution open by default", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.NAV_GROUPS.map((g) => [g.title, g.items.map((i) => [i.label, i.href, i.key])]), MENU);
  assert.deepEqual(u.NAV_GROUPS.filter((g) => g.defaultOpen === true).map((g) => g.title), ["Command", "Execution"]);
  assert.equal(u.NAV.length, 25);
  assert.deepEqual(u.NAV.map((i) => i.key).sort(), [...OLD_ROUTES].sort(), "the same 25 routes as before N1 (News comes in N2)");
  for (const i of u.NAV) assert.equal(i.href, i.key ? `/#/${i.key}` : "/#/");
  // PAGES still routes each key (App.tsx is untouched by N1).
  const app = src("App.tsx");
  for (const k of OLD_ROUTES.filter(Boolean)) assert.match(app, new RegExp(`\\b${k}: [A-Z]\\w+`), k);
});

test("N1-2 collapse rules: the current page's group always open, the viewer's choice kept, defaults otherwise; the closed header counts", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const g = (t) => u.NAV_GROUPS.find((x) => x.title === t);
  const open = (current, choices = {}) => u.NAV_GROUPS.filter((x) => u.groupOpen(x, current, choices)).map((x) => x.title);
  assert.deepEqual(open(""), ["Command", "Execution"]);
  assert.deepEqual(open("zones"), ["Command", "Execution", "Technical"], "the group holding the page opens");
  assert.deepEqual(open("zones", { Technical: false, Command: false }), ["Execution", "Technical"], "a closed choice never hides the current page");
  assert.deepEqual(open("", { Analytics: true, Execution: false }), ["Command", "Analytics"]);
  // A header click flips what is shown; the current page's group stays as it is.
  assert.deepEqual(u.toggleGroup(g("Technical"), "", {}), { Technical: true });
  assert.deepEqual(u.toggleGroup(g("Command"), "zones", {}), { Command: false });
  assert.deepEqual(u.toggleGroup(g("Command"), "", {}), {}, "the War Room's own group stays open");
  assert.deepEqual(u.toggleGroup(g("Technical"), "", { Technical: true }), { Technical: false });
  const same = { Technical: true };
  assert.equal(u.toggleGroup(g("Technical"), "orb", same), same);
  assert.equal(u.groupHeader(g("Technical"), false), "Technical · 7");
  assert.equal(u.groupHeader(g("Technical"), true), "Technical");
  assert.equal(u.groupHeader(g("System"), false), "System · 4");
  // The stored choices: booleans only; anything else reads as none.
  assert.deepEqual(u.parseChoices('{"Technical":true,"System":"yes","Analytics":false}'), { Technical: true, Analytics: false });
  for (const bad of [null, "", "nope", "[]", "1", "null"]) assert.deepEqual(u.parseChoices(bad), {});
  assert.equal(u.NAV_GROUPS_KEY, "nexus.navGroups");
  // Without a browser store (server render, private window) the defaults hold and nothing throws.
  assert.deepEqual(u.readChoices(), {});
  u.writeChoices({ Technical: true });
});

test("N1-3 the rendered sidebar: each header a button with aria-expanded, closed groups show their count, the page's group open, desktop and mobile alike", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const html = (current, mobile = false, choices = {}) => u.renderToStaticMarkup(u.createElement(u.SideNav, { current, mobile, choices, onToggle: () => {}, navigate: () => {} }));
  const war = html("");
  for (const t of MENU.map(([t]) => t)) assert.ok(war.includes(t), t);
  assert.equal((war.match(/aria-expanded="true" aria-controls="nav-d-/g) ?? []).length, 2, "Command and Execution open on the desktop sidebar");
  assert.equal((war.match(/aria-expanded="false" aria-controls="nav-d-/g) ?? []).length, 5);
  for (const t of ["Fundamental · 2", "Technical · 7", "Intelligence · 4", "Analytics · 3", "System · 4"]) assert.ok(war.includes(`<span>${t}</span>`), t);
  for (const l of ["War Room", "Councils", "Decision Journal", "Omega", "Risk Gates"]) assert.ok(war.includes(`>${l}</a>`), l);
  assert.ok(!war.includes(">Market Structure</a>"), "a closed group lists no item");
  const zones = html("zones");
  assert.ok(zones.includes('aria-expanded="true" aria-controls="nav-d-technical"'));
  assert.match(zones, /aria-current="page"[^>]*>(?:<svg(?:(?!<\/svg>).)*<\/svg>)Supply &amp; Demand<\/a>/);
  assert.ok(!zones.includes("Technical · 7"));
  // A choice opens a closed group; the mobile menu is the same SideNav with its own ids and 44 px headers.
  const chosen = html("", false, { Analytics: true, Execution: false });
  assert.ok(chosen.includes('aria-expanded="true" aria-controls="nav-d-analytics"') && chosen.includes(">Signal Scorecards</a>"));
  assert.ok(chosen.includes("<span>Execution · 2</span>"));
  const mobile = html("zones", true);
  assert.equal((mobile.match(/aria-controls="nav-m-/g) ?? []).length, 7);
  assert.ok(mobile.includes('aria-expanded="true" aria-controls="nav-m-technical"') && mobile.includes("min-h-[44px]"));
  const shell = src("components/AppShell.tsx");
  assert.match(shell, /\{sideNav\(true\)\}/);
  assert.match(shell, /\{sideNav\(false\)\}/);
});

test("N1-4 page titles follow the menu; the group words in subtitles and links; no old menu label left in the built UI", () => {
  const h1 = { "pages/Structure.tsx": "Market Structure", "pages/Amd.tsx": "AMD Cycle", "pages/Gating.tsx": "Risk Gates", "pages/Patterns.tsx": "Chart Patterns", "pages/Orb.tsx": "Opening Range (ORB)", "pages/Councils.tsx": "Councils", "pages/Switches.tsx": "Feature Switches", "pages/Zones.tsx": "Supply &amp; Demand", "pages/Liquidity.tsx": "Liquidity", "pages/Harmonics.tsx": "Harmonics" };
  for (const [f, t] of Object.entries(h1)) {
    const s = src(f);
    const at = s.indexOf("<h1");
    assert.ok(at > 0 && s.slice(at, s.indexOf("</h1>", at)).includes(t), `${f}: h1 ${t}`);
  }
  const panelTitle = { "pages/Audit.tsx": "Decision Journal", "pages/Calendar.tsx": "Economic Calendar", "pages/Correlations.tsx": "Macro Room", "pages/Feeds.tsx": "Data Feeds", "pages/Strategy.tsx": "Strategy Agents" };
  for (const [f, t] of Object.entries(panelTitle)) assert.ok(src(f).includes(`<Panel title="${t}"`), `${f}: ${t}`);
  assert.ok(src("pages/Gating.tsx").includes("Execution › Risk Gates"));
  for (const f of ["pages/Structure.tsx", "pages/Amd.tsx", "pages/Harmonics.tsx", "pages/Liquidity.tsx", "pages/Patterns.tsx", "pages/Orb.tsx", "pages/Zones.tsx"]) {
    assert.match(src(f), /text-muted">Technical · /, `${f}: the Technical group`);
    assert.doesNotMatch(src(f), /text-muted">Intelligence · /, f);
  }
  // In-app links name the new place: System › Feature Switches (no "Settings ›" anywhere outside comments).
  const files = ["components/Correction.tsx", "components/PmLines.tsx", "components/ModelRouterCard.tsx", "components/SystemIssues.tsx", "pages/Zones.tsx", "pages/Liquidity.tsx", "pages/Patterns.tsx", "pages/Switches.tsx", "lib/gating.ts"];
  const code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const f of files) {
    const s = code(src(f));
    for (const old of ["Settings ›", "Feature switches", "System status", "Neuron allocation"]) assert.ok(!s.includes(old), `${f}: ${old}`);
  }
  assert.ok(code(src("components/Correction.tsx")).includes("System › Feature Switches"));
});
