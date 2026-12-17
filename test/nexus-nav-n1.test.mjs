// N1, the Nexus navigation (owner 2026-12-05: "setuju", then "tetap di bawah command"; the doc "Nexus navigation: canonical
// menu, groups and tabs", sections Menu and Collapse behaviour): seven collapsible groups in the order of a trading day (the Wiki, owner 2026-12-15, is the eighth, last),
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
    stdin: { contents: 'export * from "./src/lib/navCollapse"; export * from "./src/lib/access"; export * from "./src/lib/tvWidget"; export { OWNER_PAGES } from "./src/App"; export { NAV_GROUPS, NAV, SideNav } from "./src/components/AppShell"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

// The canonical menu (the doc's Menu table, reordered by importance in NO1, owner 2026-12-10): group, label, route, key.
const MENU = [
  ["Command", [["War Room", "/#/", ""], ["Councils", "/#/councils", "councils"], ["Decision Journal", "/#/audit", "audit"]]],
  ["Execution", [["Omega", "/#/omega", "omega"], ["Risk Gates", "/#/gating", "gating"]]],
  // Athena (owner 2026-12-17: "menu Athena setelah Execution, owner only, 3 halaman"); test/nexus-athena-page.test.mjs.
  ["Athena", [["Live Reading", "/#/athena", "athena"], ["Paper Ledger", "/#/athena-ledger", "athena-ledger"], ["vs Omega", "/#/athena-compare", "athena-compare"]]],
  ["Technical", [["Analysis", "/#/technical-analysis", "technical-analysis"], ["Algo Labs", "/#/algo-labs", "algo-labs"], ["Market Structure", "/#/structure", "structure"], ["Supply & Demand", "/#/zones", "zones"], ["Liquidity", "/#/liquidity", "liquidity"], ["AMD Cycle", "/#/amd", "amd"], ["Chart Patterns", "/#/patterns", "patterns"], ["Harmonics", "/#/harmonics", "harmonics"], ["Opening Range (ORB)", "/#/orb", "orb"]]],
  ["Fundamental", [["Economic Calendar", "/#/calendar", "calendar"], ["News", "/#/news", "news"], ["Analysis", "/#/fundamental-analysis", "fundamental-analysis"], ["Macro Room", "/#/correlations", "correlations"]]],
  ["Analytics", [["Performance", "/#/performance", "performance"], ["Signal Scorecards", "/#/scorecards", "scorecards"], ["Shadow Testing", "/#/shadow", "shadow"]]],
  ["Intelligence", [["Aether", "/#/aether", "aether"], ["Strategy Agents", "/#/strategy", "strategy"], ["Activity Clock", "/#/tau-clock", "tau-clock"], ["Model Lab", "/#/model", "model"], ["Neuron Budget", "/#/neurons", "neurons"]]],
  ["System", [["System Health", "/#/status", "status"], ["Master Switch", "/#/switches", "switches"], ["Alerts", "/#/alerts", "alerts"], ["Data Feeds", "/#/feeds", "feeds"]]],
  // The Wiki (owner 2026-12-15: "Grup Wiki sendiri, lengkap"): the eighth group, last; its pages in test/nexus-wiki.test.mjs.
  ["Wiki", [["Architecture", "/#/wiki-architecture", "wiki-architecture"], ["Agents & Metrics", "/#/wiki-agents", "wiki-agents"], ["Decision Pipeline", "/#/wiki-pipeline", "wiki-pipeline"], ["Execution", "/#/wiki-execution", "wiki-execution"], ["Switches", "/#/wiki-switches", "wiki-switches"], ["Glossary", "/#/wiki-glossary", "wiki-glossary"]]]
];
const WIKI_ROUTES = ["wiki-architecture", "wiki-agents", "wiki-pipeline", "wiki-execution", "wiki-switches", "wiki-glossary"];
// Every route and key before N1 (the 25 items of the seven flat groups): none may change (bookmarks, Telegram links).
const OLD_ROUTES = ["", "status", "feeds", "omega", "gating", "councils", "performance", "scorecards", "shadow", "calendar", "correlations", "aether", "model", "strategy", "orb", "patterns", "harmonics", "structure", "liquidity", "zones", "amd", "neurons", "audit", "alerts", "switches"];

test("N1-1 the menu: nine groups in order (the seven of N1, Athena after Execution, then the Wiki), the canonical labels, every route and key unchanged, Command, Execution and Athena open by default", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.NAV_GROUPS.map((g) => [g.title, g.items.map((i) => [i.label, i.href, i.key])]), MENU);
  assert.deepEqual(u.NAV_GROUPS.filter((g) => g.defaultOpen === true).map((g) => g.title), ["Command", "Execution", "Athena"]);
  assert.equal(u.NAV.length, 39, "N2 adds Fundamental › News; N3 the two Analysis pages; PR-AL1 adds Technical › Algo Labs; Intelligence › Activity Clock (owner 2026-12-12); the Wiki's six pages (owner 2026-12-15); Athena's three (owner 2026-12-17)");
  assert.deepEqual(u.NAV.map((i) => i.key).sort(), [...OLD_ROUTES, "news", "fundamental-analysis", "technical-analysis", "algo-labs", "tau-clock", ...WIKI_ROUTES, "athena", "athena-ledger", "athena-compare"].sort(), "the same 25 routes as before N1, plus N2's news, N3's two Analysis pages, PR-AL1's algo-labs, the Activity Clock's tau-clock, the Wiki's six and Athena's three");
  for (const i of u.NAV) assert.equal(i.href, i.key ? `/#/${i.key}` : "/#/");
  // PAGES still routes each key (App.tsx is untouched by N1; N2 adds news).
  const app = src("App.tsx");
  for (const k of [...OLD_ROUTES.filter(Boolean), "news"]) assert.match(app, new RegExp(`\\b${k}: [A-Z]\\w+`), k);
});

test("N1-2 collapse rules: the current page's group always open, the viewer's choice kept, defaults otherwise; the closed header counts", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const g = (t) => u.NAV_GROUPS.find((x) => x.title === t);
  const open = (current, choices = {}) => u.NAV_GROUPS.filter((x) => u.groupOpen(x, current, choices)).map((x) => x.title);
  assert.deepEqual(open(""), ["Command", "Execution", "Athena"]);
  assert.deepEqual(open("zones"), ["Command", "Execution", "Athena", "Technical"], "the group holding the page opens");
  assert.deepEqual(open("zones", { Technical: false, Command: false }), ["Execution", "Athena", "Technical"], "a closed choice never hides the current page");
  assert.deepEqual(open("", { Analytics: true, Execution: false, Athena: false }), ["Command", "Analytics"]);
  // A header click flips what is shown; the current page's group stays as it is.
  assert.deepEqual(u.toggleGroup(g("Technical"), "", {}), { Technical: true });
  assert.deepEqual(u.toggleGroup(g("Command"), "zones", {}), { Command: false });
  assert.deepEqual(u.toggleGroup(g("Command"), "", {}), {}, "the War Room's own group stays open");
  assert.deepEqual(u.toggleGroup(g("Technical"), "", { Technical: true }), { Technical: false });
  const same = { Technical: true };
  assert.equal(u.toggleGroup(g("Technical"), "orb", same), same);
  assert.equal(u.groupHeader(g("Technical"), false), "Technical · 9");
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
  // The owner's sidebar (N1-B: the Execution group only for the confirmed owner; the viewer's is N1-5 and render-check).
  const html = (current, mobile = false, choices = {}, role = "owner") => u.renderToStaticMarkup(u.createElement(u.SideNav, { current, mobile, choices, onToggle: () => {}, navigate: () => {}, role }));
  const war = html("");
  for (const t of MENU.map(([t]) => t)) assert.ok(war.includes(t), t);
  assert.equal((war.match(/aria-expanded="true" aria-controls="nav-d-/g) ?? []).length, 3, "Command, Execution and Athena open on the desktop sidebar");
  assert.equal((war.match(/aria-expanded="false" aria-controls="nav-d-/g) ?? []).length, 6);
  for (const t of ["Fundamental · 4", "Technical · 9", "Intelligence · 5", "Analytics · 3", "System · 4", "Wiki · 6"]) assert.ok(war.includes(`<span>${t}</span>`), t);
  for (const l of ["War Room", "Councils", "Decision Journal", "Omega", "Risk Gates", "Live Reading", "Paper Ledger", "vs Omega"]) assert.ok(war.includes(`>${l}</a>`), l);
  assert.ok(!war.includes(">Market Structure</a>"), "a closed group lists no item");
  const zones = html("zones");
  assert.ok(zones.includes('aria-expanded="true" aria-controls="nav-d-technical"'));
  assert.match(zones, /aria-current="page"[^>]*>(?:<svg(?:(?!<\/svg>).)*<\/svg>)Supply &amp; Demand<\/a>/);
  assert.ok(!zones.includes("Technical · 9"));
  // A choice opens a closed group; the mobile menu is the same SideNav with its own ids and 44 px headers.
  const chosen = html("", false, { Analytics: true, Execution: false });
  assert.ok(chosen.includes('aria-expanded="true" aria-controls="nav-d-analytics"') && chosen.includes(">Signal Scorecards</a>"));
  assert.ok(chosen.includes("<span>Execution · 2</span>"));
  const mobile = html("zones", true);
  assert.equal((mobile.match(/aria-controls="nav-m-/g) ?? []).length, 9);
  assert.ok(mobile.includes('aria-expanded="true" aria-controls="nav-m-technical"') && mobile.includes("min-h-[44px]"));
  // A viewer (and the in-flight check) gets seven groups (the Wiki closed, so its own Execution page is not listed), no
  // Execution group, no Omega or Risk Gates link.
  for (const role of ["viewer", "checking"]) {
    const v = html("", false, {}, role);
    assert.equal((v.match(/aria-controls="nav-d-/g) ?? []).length, 7, role);
    assert.ok(!v.includes("Execution") && !v.includes("Risk Gates") && !v.includes("#/omega") && !v.includes("#/gating"), role);
    assert.ok(!v.includes("Athena") && !v.includes("#/athena"), `${role}: no Athena (owner only)`);
  }
  const shell = src("components/AppShell.tsx");
  assert.match(shell, /\{sideNav\(true\)\}/);
  assert.match(shell, /\{sideNav\(false\)\}/);
});

test("N1-4 page titles follow the menu; the group words in subtitles and links; no old menu label left in the built UI", () => {
  const h1 = { "pages/Structure.tsx": "Market Structure", "pages/Amd.tsx": "AMD Cycle", "pages/Gating.tsx": "Risk Gates", "pages/Patterns.tsx": "Chart Patterns", "pages/Orb.tsx": "Opening Range (ORB)", "pages/Councils.tsx": "Councils", "pages/Switches.tsx": "Master Switch", "pages/Zones.tsx": "Supply &amp; Demand", "pages/Liquidity.tsx": "Liquidity", "pages/Harmonics.tsx": "Harmonics", "pages/Strategy.tsx": "Strategy Agents" };
  for (const [f, t] of Object.entries(h1)) {
    const s = src(f);
    const at = s.indexOf("<h1");
    assert.ok(at > 0 && s.slice(at, s.indexOf("</h1>", at)).includes(t), `${f}: h1 ${t}`);
  }
  const panelTitle = { "pages/Audit.tsx": "Decision Journal", "pages/Calendar.tsx": "Economic Calendar", "pages/Correlations.tsx": "Macro Room", "pages/Feeds.tsx": "Data Feeds" };
  for (const [f, t] of Object.entries(panelTitle)) assert.ok(src(f).includes(`<Panel title="${t}"`), `${f}: ${t}`);
  assert.ok(src("pages/Gating.tsx").includes("Execution › Risk Gates"));
  for (const f of ["pages/Structure.tsx", "pages/Amd.tsx", "pages/Harmonics.tsx", "pages/Liquidity.tsx", "pages/Patterns.tsx", "pages/Orb.tsx", "pages/Zones.tsx"]) {
    assert.match(src(f), /text-muted">Technical · /, `${f}: the Technical group`);
    assert.doesNotMatch(src(f), /text-muted">Intelligence · /, f);
  }
  // In-app links name the new place: System › Master Switch (no "Settings ›" anywhere outside comments).
  const files = ["components/Correction.tsx", "components/PmLines.tsx", "components/ModelRouterCard.tsx", "components/SystemIssues.tsx", "pages/Zones.tsx", "pages/Liquidity.tsx", "pages/Patterns.tsx", "pages/Switches.tsx", "lib/gating.ts"];
  const code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  for (const f of files) {
    const s = code(src(f));
    for (const old of ["Settings ›", "Feature switches", "System status", "Neuron allocation"]) assert.ok(!s.includes(old), `${f}: ${old}`);
  }
  // The moved rows' links follow lib/switchHomes.ts: OWNER_CORRECTIONS to Decision Journal, PM_LINES_OFF to Omega › Setup.
  for (const [f, key] of [["components/Correction.tsx", "OWNER_CORRECTIONS"], ["components/PmLines.tsx", "PM_LINES_OFF"]]) {
    assert.ok(code(src(f)).includes(`homeOf("${key}")`), `${f}: the link from the mapping`);
    assert.doesNotMatch(code(src(f)), /href="\/#\/switches"/, `${f}: no fixed link to Master Switch`);
  }
});

// ---------------------------------------------------------------- N1-B: the owner gate and the account menu

test("N1-5 the owner gate fails closed: owner only on is_owner === true from /omega/api/whoami; loading, errors and any other answer are a viewer", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.WHOAMI_PATH, "/omega/api/whoami");
  assert.equal(u.roleOf({ is_owner: true }), "owner");
  for (const b of [null, undefined, {}, { is_owner: "true" }, { is_owner: 1 }, { can_control: true }, { is_owner: false, can_control: true }, [], "owner"]) assert.equal(u.roleOf(b), "viewer", JSON.stringify(b));
  const reply = (status, body) => async (path, init) => { assert.equal(path, "/omega/api/whoami"); assert.equal(init.credentials, "same-origin"); return { ok: status >= 200 && status < 300, status, json: async () => body }; };
  assert.equal(await u.readRole(reply(200, { is_owner: true, subject: "x" })), "owner");
  assert.equal(await u.readRole(reply(200, { is_owner: false })), "viewer");
  assert.equal(await u.readRole(reply(403, { error: "access_denied" })), "viewer");
  assert.equal(await u.readRole(reply(503, { is_owner: true })), "viewer", "a non-2xx never makes an owner");
  assert.equal(await u.readRole(async () => { throw new Error("network"); }), "viewer");
  assert.equal(await u.readRole(async () => ({ ok: true, json: async () => { throw new SyntaxError("bad json"); } })), "viewer");
  assert.deepEqual(["owner", "viewer", "checking"].map(u.ownerView), [true, false, false], "checking hides like a viewer");
  assert.deepEqual(["owner", "viewer", "checking"].map(u.roleWord), ["Owner", "Viewer", "Checking"]);
  assert.equal(u.SIGN_OUT_PATH, "/cdn-cgi/access/logout");
  assert.deepEqual(u.OWNER_PAGES, { omega: "Omega", gating: "Risk Gates", athena: "Live Reading", "athena-ledger": "Paper Ledger", "athena-compare": "vs Omega" });
  assert.deepEqual(u.NAV_GROUPS.filter((g) => g.ownerOnly).map((g) => g.title), ["Execution", "Athena"]);
});

test("N1-6 the Execution pages and Omega reads are owner-only in the UI: the guard renders before the page, the header's Omega read is gated, no email anywhere", () => {
  const app = src("App.tsx");
  const guard = app.indexOf("if (current in OWNER_PAGES && !ownerView(role)) return");
  assert.ok(guard > 0 && guard < app.indexOf("const Page = PAGES[current] ?? WarRoom;"), "OwnerOnly replaces Omega and Gating before either renders (no read sent)");
  const shell = src("components/AppShell.tsx");
  assert.match(shell, /const omegaStatus = useOmegaStatus\(owner\);/);
  assert.match(shell, /const omega = owner \? omegaCell\(omegaStatus\) : null;/);
  assert.match(src("lib/omega.ts"), /usePoll\(enabled \? readStatus : NONE, enabled \? 60_000 : 0, \[enabled\]\)/);
  assert.match(src("components/PlanLadder.tsx"), /\{owner \? <> <a href="\/#\/omega"/);
  // The account menu names the role only: no subject or email reaches the UI from whoami.
  for (const f of ["lib/access.ts", "components/AccountMenu.tsx", "components/OwnerOnly.tsx"]) assert.doesNotMatch(src(f), /\.subject|\.email|identity\./, f);
  // AccountMenu in the header and in the phone menu (the header's is hidden below sm). N1c (owner 2026-12-06: "remove
  // panel owner di panel nexus kiri karena sudah ada di header"): none in the sidebar, and no sidebar variant.
  for (const v of ['variant="header"', 'variant="mobile"']) assert.ok(shell.includes(`<AccountMenu role={role} ${v} />`), v);
  assert.doesNotMatch(shell, /variant="sidebar"/);
  const aside = shell.slice(shell.indexOf("<aside"), shell.indexOf("</aside>"));
  assert.doesNotMatch(aside, /AccountMenu/);
  assert.doesNotMatch(aside, /justify-between/, "the nav sits at the top, no gap for a removed footer");
  assert.match(shell, /<div className="hidden min-w-0 items-center gap-2\.5 sm:flex">[\s\S]*?<AccountMenu role=\{role\} variant="header" \/>/, "the header's menu hides below sm, so the phone menu keeps its own");
  assert.doesNotMatch(src("components/AccountMenu.tsx"), /"sidebar"/);
});

// ---------------------------------------------------------------- N1-C: TradingView's quote in the header

test("N1-7 the widget URL as TradingView's embed script builds it: the widget host, locale in the query only, the settings and page-uri as URI-encoded JSON in the fragment", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.TV_WIDGET_ORIGIN, "https://www.tradingview-widget.com");
  const q = u.singleQuoteUrl("nexus.example/");
  assert.ok(q.startsWith("https://www.tradingview-widget.com/embed-widget/single-quote/?locale=en#"), q);
  const settings = JSON.parse(decodeURIComponent(q.slice(q.indexOf("#") + 1)));
  assert.deepEqual(settings, { symbol: "OANDA:XAUUSD", width: "100%", colorTheme: "dark", isTransparent: true, "page-uri": "nexus.example/" });
  assert.equal(u.singleQuoteUrl("nexus.example/"), q, "stable: the iframe never reloads on a re-render");
  // A locale passed in the settings goes to the query only, never the fragment (propertiesToSkipInHash).
  const x = u.tvWidgetUrl("single-quote", { symbol: "OANDA:XAUUSD", locale: "de" }, "h/");
  assert.ok(!decodeURIComponent(x.split("#")[1]).includes("locale"));
  const t = u.tickerTapeUrl("h/");
  assert.ok(t.startsWith("https://www.tradingview-widget.com/embed-widget/ticker-tape/?locale=en#"));
  assert.deepEqual(JSON.parse(decodeURIComponent(t.split("#")[1])).symbols.map((s) => s.proName), ["OANDA:XAUUSD", "TVC:DXY", "TVC:US10Y", "TVC:USOIL"]);
  assert.deepEqual([u.pageUriOf({ host: "nexus.example", pathname: "/omega/" }), u.pageUriOf(null)], ["nexus.example/omega/", "nexus/"]);
  // N1c (owner 2026-12-06: "tidak perlu ada tulisan XAUUSD quote by TradingView karena sudah ada logo TV"): no caption
  // constant; the widget's own logo is the attribution, so no setting may hide TradingView's branding.
  assert.equal(u.TV_ATTRIBUTION, undefined);
  const BRANDING_OFF = /^(hide|disable|no)|logo|branding|attribution|copyright/i;
  for (const url of [q, t]) {
    const s = JSON.parse(decodeURIComponent(url.split("#")[1]));
    for (const k of Object.keys(s)) if (k !== "showSymbolLogo") assert.doesNotMatch(k, BRANDING_OFF, k);
  }
  assert.ok(u.QUOTE_SHOWN_PX < u.QUOTE_FRAME_PX);
});

test("N1-8 the header quote: mounted once in AppShell, an iframe only (no TradingView script), no price of ours, no caption (the widget's own TradingView logo), viewers too", () => {
  const shell = src("components/AppShell.tsx");
  assert.equal((shell.match(/<TvQuote /g) ?? []).length, 1, "one shared TradingView widget slot in the header");
  const header = shell.slice(shell.indexOf("<header"), shell.indexOf("</header>"));
  assert.match(header, /<TvQuote\b[^>]*\/>/);
  assert.doesNotMatch(shell, /ownerView\(role\)[^\n]*TvQuote|owner &&[^\n]*TvQuote/, "not gated: viewers see it");
  // The planned /api/ohlcv ticker is gone.
  for (const f of ["components/AppShell.tsx", "components/TvQuote.tsx", "lib/tvWidget.ts"]) assert.doesNotMatch(src(f), /\/api\/ohlcv|useTickerBody|PriceTicker/, f);
  assert.ok(!existsSync(`${UI}src/lib/ticker.ts`) && !existsSync(`${UI}src/components/PriceTicker.tsx`));
  const q = src("components/TvQuote.tsx");
  assert.match(q, /<iframe src=\{src\}/);
  assert.match(q, /colorScheme: "light"/, "the frame's scheme: no opaque white backdrop under the page's dark scheme");
  // N1c: no visible caption under the widget; the iframe keeps its accessible title.
  assert.doesNotMatch(q, /TV_ATTRIBUTION|<a href=|quote by TradingView<\/a>/);
  assert.match(q, /title=\{kind === "tape" \? "XAUUSD, DXY, US10Y and WTI quotes by TradingView" : "XAUUSD quote by TradingView"\}/);
  assert.match(q, /export const TvQuote = memo\(/);
  // No TradingView script anywhere in the UI, and the widget host is the UI's only third-party frame.
  const files = ["index.html", ...["components/AppShell.tsx", "components/TvQuote.tsx", "lib/tvWidget.ts"].map((f) => `src/${f}`)];
  for (const f of files) assert.doesNotMatch(readFileSync(`${UI}${f}`, "utf8"), /s3\.tradingview\.com|tv\.js|embed-widget-[a-z-]+\.js/, f);
  // The header stays sticky; the desktop sidebar sits under it.
  assert.match(shell, /<header ref=\{head\} className="sticky top-0 z-30/);
  assert.match(shell, /top-\[var\(--hdr,0px\)\]/);
});

test("N1-9 Nexus's CSP (N1b) frames only the widget's origin; Omega's own CSP is untouched", () => {
  // N1 added no CSP (a first CSP was its own decision); N1b (owner "ya", 2026-12-05) adds it, with frame-src the widget's
  // origin alone (test/owner-reads.test.mjs N1B-5 checks the served header).
  const nexus = read("workers/xauusd-nexus-dashboard/src/index.ts");
  assert.match(nexus, /headers\.set\("content-security-policy", nexusCsp\(url\.host\)\)/);
  const origin = nexus.match(/const TRADINGVIEW_WIDGET_ORIGIN = "([^"]+)";/)[1];
  assert.equal(origin, read("workers/xauusd-nexus-dashboard/ui/src/lib/tvWidget.ts").match(/export const TV_WIDGET_ORIGIN = "([^"]+)";/)[1]);
  assert.match(nexus, /`frame-src \$\{TRADINGVIEW_WIDGET_ORIGIN\}`/);
  assert.doesNotMatch(readFileSync(`${UI}index.html`, "utf8"), /http-equiv="Content-Security-Policy"/i);
  assert.match(read("workers/xauusd-omega/src/omega.mjs"), /"content-security-policy": "default-src 'none'; script-src 'self';[^"]*frame-ancestors 'none'"/);
  assert.doesNotMatch(read("workers/xauusd-omega/src/omega.mjs"), /tradingview/i);
});
