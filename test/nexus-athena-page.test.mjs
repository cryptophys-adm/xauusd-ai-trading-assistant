// Athena (owner 2026-12-17: "menu Athena setelah Execution, owner only, 3 halaman"; RFC #1064 NL-1 and NL-2): a top-level
// menu group directly after Execution, owner only and open by default, with three pages (Live Reading, Paper Ledger,
// vs Omega) over the three Athena reads only. Record only, R only: no price, level or account figure, no switch, no POST.
// This file pins the menu, the owner gate, the reads, the empty states (off, no history, nothing yet) and the words. The
// fixtures follow m2s8's draft contracts cryptophys.athena.reading.v1, .ledger.v1 and .compare.v1.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const FIX = "test/fixtures/nexus-athena";
const fx = (n) => JSON.parse(read(`${FIX}/${n}.json`));

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: {
      contents: 'export * as lib from "./src/lib/athena"; export { TERMS } from "./src/lib/wikiContent"; export * from "./src/pages/Athena"; export { OwnerOnly } from "./src/components/OwnerOnly";'
        + ' export { NAV_GROUPS, NAV, SideNav } from "./src/components/AppShell"; export { OWNER_PAGES, ownerGroupOf } from "./src/App"; export { groupOpen } from "./src/lib/navCollapse";'
        + ' export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";',
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty", ".json": "json" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(mod, mod.exports, req);
  bundled = mod.exports;
  return bundled;
}
const html = (u, View, props) => u.renderToStaticMarkup(u.createElement(View, props));

const PAGES = [["Live Reading", "/#/athena", "athena"], ["Paper Ledger", "/#/athena-ledger", "athena-ledger"], ["vs Omega", "/#/athena-compare", "athena-compare"]];

test("ATH1 the menu: Athena directly after Execution, owner only, open by default, three pages with new keys and hrefs", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.NAV_GROUPS.map((g) => g.title).slice(0, 4), ["Command", "Execution", "Athena", "Technical"]);
  const g = u.NAV_GROUPS.find((x) => x.title === "Athena");
  assert.equal(g.ownerOnly, true);
  assert.equal(g.defaultOpen, true);
  assert.deepEqual(g.items.map((i) => [i.label, i.href, i.key]), PAGES);
  assert.deepEqual(u.NAV_GROUPS.filter((x) => x.ownerOnly).map((x) => x.title), ["Execution", "Athena"]);
  assert.ok(u.groupOpen(g, "", {}), "open by default");
  // Every other key and href is as before: the three keys are new and not used by any other item.
  const others = u.NAV_GROUPS.filter((x) => x.title !== "Athena").flatMap((x) => x.items);
  for (const [, href, key] of PAGES) assert.ok(!others.some((i) => i.key === key || i.href === href), key);
  assert.match(src("components/AppShell.tsx"), /\/\/ owner 2026-12-17: menu Athena setelah Execution, owner only, 3 halaman\./);
});

test("ATH2 owner only: the guard covers the three pages before any renders; a viewer's sidebar and copilot list have no Athena", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.OWNER_PAGES, { omega: "Omega", gating: "Risk Gates", athena: "Live Reading", "athena-ledger": "Paper Ledger", "athena-compare": "vs Omega" });
  assert.deepEqual(PAGES.map(([, , k]) => u.ownerGroupOf(k)), ["Athena", "Athena", "Athena"]);
  assert.equal(u.ownerGroupOf("gating"), "Execution");
  const app = src("App.tsx");
  const guard = app.indexOf("if (current in OWNER_PAGES && !ownerView(role)) return");
  assert.ok(guard > 0 && guard < app.indexOf("const Page = PAGES[current] ?? WarRoom;"));
  assert.match(app, /athena: AthenaReading, "athena-ledger": AthenaLedger, "athena-compare": AthenaCompare/);
  const noop = () => {};
  for (const role of ["viewer", "checking"]) {
    const v = html(u, u.SideNav, { current: "", mobile: false, choices: {}, onToggle: noop, navigate: noop, role });
    assert.ok(!v.includes("Athena") && !v.includes("#/athena") && !v.includes("Live Reading"), role);
  }
  const o = html(u, u.SideNav, { current: "", mobile: false, choices: {}, onToggle: noop, navigate: noop, role: "owner" });
  for (const [label, href] of PAGES) assert.ok(o.includes(`href="${href}"`) && o.includes(label), label);
  assert.ok(o.indexOf("nav-d-execution") < o.indexOf("nav-d-athena") && o.indexOf("nav-d-athena") < o.indexOf("nav-d-technical"));
  const denied = html(u, u.OwnerOnly, { role: "viewer", page: "Paper Ledger", group: "Athena" });
  assert.ok(denied.includes("Athena › Paper Ledger") && denied.includes("Paper Ledger is for the owner"));
  assert.ok(html(u, u.OwnerOnly, { role: "viewer", page: "Omega" }).includes("Execution › Omega"), "the default trail is unchanged");
  assert.match(src("components/AppShell.tsx"), /const flatNav = NAV_GROUPS\.filter\(\(g\) => !g\.ownerOnly \|\| owner\)\.flatMap\(/);
});

test("ATH3 reads: the three Athena endpoints only, GET through intelGet; no other fetch, no POST, no switch", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(Object.values(u.lib.ATHENA_READS).map((r) => r.path), ["/api/athena/reading?limit=50", "/api/athena/ledger?variant=1&limit=100", "/api/athena/ledger?variant=5&limit=100",
    "/api/athena/ledger?arm=momentum&limit=100", "/api/athena/ledger?arm=atr_stop&limit=100", "/api/athena/ledger?arm=momentum_atr&limit=100", "/api/athena/compare?weeks=8"]);
  // the same three endpoints: every path is one of them (the experimental arms are the ledger's ?arm=, #1076)
  for (const r of Object.values(u.lib.ATHENA_READS)) assert.match(r.path, /^\/api\/athena\/(reading|ledger|compare)\?/);
  const page = src("pages/Athena.tsx"), lib = src("lib/athena.ts");
  for (const s of [page, lib]) {
    assert.doesNotMatch(s, /\bfetch\(|postSwitch|method:\s*"POST"|SwitchCard|\bget\(|getDated\(/);
  }
  assert.deepEqual([...page.matchAll(/intelGet\(ATHENA_READS, ([^)]+)\)/g)].map((m) => m[1]), ['"reading"', "key", '"compare"']);
  assert.equal(u.lib.variantRead(1), "ledger1");
  assert.equal(u.lib.variantRead(5), "ledger5");
  assert.deepEqual(["momentum", "atr_stop", "momentum_atr"].map(u.lib.variantRead), ["armMomentum", "armAtrStop", "armMomentumAtr"]);
});

test("ATH4 empty states: off, no history and nothing yet are clear, on every page", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.lib.ATHENA_OFF_TEXT, "Recording starts when ATHENA_MODE is record.");
  assert.deepEqual([null, "x", {}, { mode: "off" }, { mode: "record", history_ok: false }, { mode: "record", history_ok: true }].map(u.lib.athenaState), ["unread", "unread", "ready", "off", "no_history", "ready"]);
  for (const [View, f] of [[u.ReadingView, "reading-off"], [u.LedgerView, "ledger-off"], [u.CompareView, "compare-off"]]) {
    const h = html(u, View, { d: fx(f) });
    assert.ok(h.includes("Recording starts when ATHENA_MODE is record.") && h.includes('data-athena-state="off"'), f);
    assert.ok(!h.includes("data-athena-tf") && !h.includes("data-athena-totals") && !h.includes("data-athena-gate"), f);
  }
  const short = html(u, u.ReadingView, { d: fx("reading-no-history") });
  assert.ok(short.includes("Not enough history yet") && short.includes('data-athena-history="short"') && short.includes('data-athena-entry="unknown"'));
  assert.ok(html(u, u.LedgerView, { d: fx("ledger-empty") }).includes("No paper position yet"));
  const ce = html(u, u.CompareView, { d: fx("compare-empty") });
  assert.ok(ce.includes("No week recorded yet") && ce.includes('data-met="unknown"'));
});

test("ATH5 Live Reading: four bars D1 to 15m with the 0.15 mark and the cloud value, the quorum side, the rule, the hours, the decisions", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const rows = u.lib.trendRows(fx("reading"));
  for (const f of ["reading", "reading-not-holding", "reading-off", "reading-no-history"]) assert.equal(fx(f).schema, "cryptophys.athena.reading.v1", f);
  assert.deepEqual(rows.map((r) => [r.tf, r.label, r.lean, r.cloud, r.passes]), [["D1", "D1", 0.42, 0.38, true], ["H4", "4H", 0.31, 0.35, true], ["H1", "1H", 0.22, 0.18, true], ["M15", "15m", 0.17, 0.21, true]]);
  assert.deepEqual(u.lib.trendRows(fx("reading-not-holding")).map((r) => r.passes), [false, false, false, false], "a short side needs −0.15 or less");
  assert.equal(u.lib.markOf({}), 0.15);
  assert.equal(u.lib.trendRows({ readings: { D1: 3 }, side: "BUY" })[0].lean, 1, "clamped to −1..+1");
  assert.deepEqual(["BUY", "SELL", "WAIT", null].map(u.lib.sideOf), ["long", "short", null, null]);
  assert.equal(u.lib.entryOk(fx("reading")), true);
  assert.equal(u.lib.quorumText(fx("reading")), "long 71% · short 29%");
  assert.deepEqual(["ok", "no_quorum", "trend_not_aligned", "outside_burst_hours", "not_enough_history"].map(u.lib.reasonWord), ["Entry", "No quorum side", "Trends not aligned", "Outside the hours", "Not enough history"]);
  assert.deepEqual(u.lib.hoursOf({}), { from: "07:00", to: "20:00", gmt7: "14:00–03:00", open: null });
  const h = html(u, u.ReadingView, { d: fx("reading") });
  for (const s of ["Record only: no order is sent and no decision reads Athena.", "mark ±0.15", "cloud +0.38", 'data-athena-entry="holds"', "▲ Buy", "07:00–20:00 UTC · 14:00–03:00 GMT+7", 'data-athena-decisions="4"']) assert.ok(h.includes(s), s);
  assert.equal((h.match(/stroke-dasharray="2 2"/g) ?? []).length, 8, "the mark on both sides of each of the four bars");
  const d = u.lib.decisionRows(fx("reading"));
  assert.equal(d[0].at, "17 Dec 08:00 UTC · 15:00 GMT+7", "newest first, UTC · GMT+7");
  assert.deepEqual(d.map((x) => [x.held, x.stance, x.reason]), [[true, "BUY", "ok"], [false, "WAIT", "trend_not_aligned"], [false, "WAIT", "no_quorum"], [true, "WAIT", "outside_burst_hours"]]);
});

test("ATH6 Paper Ledger: the 1 / up-to-5 toggle (1 by default), positions in R with lock and exit, the R curve and the seven totals", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h1 = html(u, u.LedgerView, { d: fx("ledger-1") });
  assert.ok(h1.includes('data-athena-variant="1"') && h1.includes("1 position · of record"));
  assert.ok(html(u, u.LedgerView, { d: fx("ledger-1") }).includes('aria-selected="true"'));
  assert.match(src("pages/Athena.tsx"), /useState<Variant>\(1\)/, "1 position is the default");
  for (const f of ["ledger-1", "ledger-5", "ledger-empty", "ledger-off"]) assert.equal(fx(f).schema, "cryptophys.athena.ledger.v1", f);
  assert.deepEqual(u.lib.totalTiles(fx("ledger-1")).map((t) => [t.label, t.value]), [["Trades", "6"], ["Win", "83%"], ["E per trade", "+0.098R"], ["PF", "1.58"], ["Net", "+0.6R"], ["Max DD", "1.0R"], ["Longest losing run", "1"]]);
  assert.deepEqual([83, 1, 100, 0, null, -1, 101].map(u.lib.winShare), [0.83, 0.01, 1, 0, null, null, null], "win_pct is a whole percentage 0..100 (m2s8): 1 is 1%, never 100%");
  assert.deepEqual(u.lib.closedRows(fx("ledger-1")).map((r) => [u.lib.rText(r.r), u.lib.lockWord(r.lock), u.lib.exitWord(r.exit), r.held]).slice(0, 3), [["+0.02R", "Lock 1", "Opposite plan", "12 h"], ["+0.42R", "Lock 3", "Lock 3", "2 h 30 min"], ["+1.00R", "Lock 3", "Target", "5 h 15 min"]]);
  assert.deepEqual(u.lib.openRows(fx("ledger-1")).map((r) => [u.lib.rText(r.rNow), r.lock, r.held]), [["+0.18R", 1, "25 min"]]);
  assert.deepEqual(u.lib.curveOf(fx("ledger-1")).map((x) => Number(x.toFixed(3))), [0.02, 0.15, -0.854, 0.142, 0.562, 0.582], "the closed positions' running sum, oldest first");
  assert.equal(u.lib.curveOf(fx("ledger-5")).length, 9);
  assert.equal(u.lib.costNote(fx("ledger-1")), "At 1.5× spread cost · net at 1×: +0.6R");
  assert.deepEqual(u.lib.exitCounts(fx("ledger-5")).map((x) => `${x.word} · ${x.n}`), ["Target · 2", "Stop · 2", "Lock 1 · 2", "Lock 2 · 1", "Lock 3 · 1", "Opposite plan · 1"]);
  assert.deepEqual(["1500", 45, 195, 3000].map(u.lib.holdText), ["—", "45 min", "3 h 15 min", "2 d 2 h"]);
  assert.deepEqual(["lock1", 2, "3", 0, null, "x"].map(u.lib.lockWord), ["Lock 1", "Lock 2", "Lock 3", "No lock", "No lock", "No lock"]);
  assert.equal(u.lib.rText(-1.004), "−1.00R");
  assert.equal(u.lib.rText(0.001), "0.00R");
});

test("ATH7 vs Omega: weekly R beside Omega's realised R and the 1H-only baseline; the stage-1 gate card", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const f of ["compare", "compare-ready", "compare-empty", "compare-off"]) assert.equal(fx(f).schema, "cryptophys.athena.compare.v1", f);
  const w = u.lib.weekRows(fx("compare"));
  assert.deepEqual(w.map((x) => [x.week, x.label]), [["2026-11-23", "23 Nov"], ["2026-11-30", "30 Nov"], ["2026-12-07", "7 Dec"], ["2026-12-14", "14 Dec"]]);
  const t = u.lib.weekTotals(w);
  assert.deepEqual([t.athena, t.omega, t.baseline, t.athena5].map((x) => Number(x.toFixed(2))), [3.29, 1.6, 0.4, 8.6]);
  assert.deepEqual(u.lib.gateRows(fx("compare")).map((r) => [r.key, r.value, r.need, r.met]), [
    ["weeks", "4", "of 8", false], ["resolved", "46", "of 100", false], ["e", "+0.071R (95% low −0.012R)", "lower bound > 0", false], ["pf", "1.42", "≥ 1.3", true], ["max_dd", "3.1R", "≤ 8R", true]
  ]);
  assert.equal(u.lib.gateReady(fx("compare")), false);
  assert.equal(u.lib.gateReady(fx("compare-ready")), true);
  assert.ok(html(u, u.CompareView, { d: fx("compare-ready") }).includes("Both counts reached: the verdict is the owner"));
  assert.deepEqual(u.lib.gateRows({}).map((r) => r.met), [null, null, null, null, null]);
  const h = html(u, u.CompareView, { d: fx("compare") });
  for (const s of ["Omega realised", "1H-only baseline", "Athena, up to 5", "Stage 1 gate", 'data-athena-weeks="4"', "+3.3R"]) assert.ok(h.includes(s), s);
});

test("ATH8 R only: no price, level or account figure in the fixtures, the words or the markup, even when a body carries one", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const f of readdirSync(new URL(`../${FIX}/`, import.meta.url))) {
    // No field named for a price, a level or an account (the card key KEY_LEVELS is a value, not a field).
    assert.doesNotMatch(read(`${FIX}/${f}`), /"\w*(price|level|balance|equity|lots?|account|login|broker)\w*"\s*:/i, f);
  }
  // A body that also carries prices and account fields (a future field, a mistake): none of it reaches the page.
  const leak = { ...fx("ledger-1"), balance: 98765.43, open: [{ ...fx("ledger-1").open[0], entry_price: 4321.55, stop_price: 4311.2, lots: 0.37 }] };
  assert.ok(!html(u, u.ReadingView, { d: fx("reading") }).includes("KEY_LEVELS"), "the quorum cards are not listed");
  const hl = html(u, u.LedgerView, { d: leak });
  for (const s of ["98765", "4321", "4311", "0.37"]) assert.ok(!hl.includes(s), s);
  const rl = html(u, u.ReadingView, { d: { ...fx("reading"), close: 4321.55, level: 4300.1 } });
  for (const s of ["4321", "4300"]) assert.ok(!rl.includes(s), s);
  for (const s of [src("pages/Athena.tsx"), src("lib/athena.ts")]) {
    assert.doesNotMatch(s, /\bprice\(|priceRange\(|entry_price|stop_price|balance|equity/);
  }
  for (const v of [html(u, u.ReadingView, { d: fx("reading") }), html(u, u.LedgerView, { d: fx("ledger-5") }), html(u, u.CompareView, { d: fx("compare") })]) {
    assert.ok(v.includes("Record only: no order is sent and no decision reads Athena."));
    assert.doesNotMatch(v, /NaN|undefined|\[object Object\]/);
  }
});

test("ATH9 the Glossary explains Athena: what it is, the four-trend rule, the lock ladder and the record stage", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const t = (k) => u.TERMS.find((x) => x.term === k)?.text ?? "";
  assert.match(t("Athena"), /Record only: no order is sent and no decision reads it/);
  assert.equal(u.TERMS.find((x) => x.term === "Athena").code, "ATHENA_MODE");
  assert.match(t("Four-trend rule"), /D1, 4H, 1H and 15m/);
  assert.match(t("Four-trend rule"), /at least 0\.15/);
  assert.match(t("Lock ladder"), /\+0\.13R the stop moves to \+0\.02R, at \+0\.33R to \+0\.13R, at \+0\.67R to \+0\.42R/);
  assert.match(t("Record stage"), /8 trading weeks and 100 resolved paper trades/);
  assert.equal(u.lib.LOCK_HINT.includes("+0.67R to +0.42R"), true, "the page's ⓘ and the Glossary say the same ladder");
});

// #1064 follow-up (the Orchestrator 2026-12-17, owner comment 7802601288; m2s8 #1075): the 1-position arm is the version
// Nexus Local runs live (tag nexus-local-live-2026-12-17), read from the additive `live_version` on /api/athena/ledger
// and /api/athena/compare; the up-to-5 arm reads as secondary, "not traded live". A new reason, `bar_gap`, marks a
// decision whose bars had a hole: incomplete, shaped as not_enough_history, with its own words.
test("ATH10 the live version: a cyan badge with the tag on the 1-position arm, the up-to-5 arm secondary and not traded live", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const LV = { tag: "nexus-local-live-2026-12-17", commit: "f8c341a" };
  assert.deepEqual(u.lib.liveVersionOf(fx("ledger-1")), LV);
  assert.equal(u.lib.liveVersionOf(fx("ledger-5")), null);
  assert.deepEqual(u.lib.liveVersionOf(fx("compare")), LV);
  // Tolerant: no field, a tag that is not a plain name, a live variant other than 1; a commit that is not hex is left out.
  for (const d of [null, {}, { live_version: null }, { live_version: { tag: "<b>x</b>" } }, { live_version: { variant: 5, tag: "t" } }, { live_version: { tag: "" } }]) assert.equal(u.lib.liveVersionOf(d), null);
  assert.deepEqual(u.lib.liveVersionOf({ live_version: { tag: "t-1", commit: "not hex" } }), { tag: "t-1", commit: null });
  assert.deepEqual(u.lib.liveVersionOf({ live_version: { tag: "t-1", commit: "f8c341a0123456789abcdef0123456789abcdef0" } }), { tag: "t-1", commit: "f8c341a" });

  const l1 = html(u, u.LedgerView, { d: fx("ledger-1"), variant: 1 });
  assert.ok(l1.includes("Live version · nexus-local-live-2026-12-17") && l1.includes('data-athena-live="nexus-local-live-2026-12-17"') && l1.includes("engine commit f8c341a"));
  assert.ok(l1.includes("· not traded live"), "the up-to-5 tab says it is not traded live");
  const l5 = html(u, u.LedgerView, { d: fx("ledger-5"), variant: 5 });
  assert.ok(l5.includes('data-athena-live="no"') && l5.includes(">Not traded live<") && !l5.includes("Live version ·"));
  // A ledger without the field (before #1075 is deployed) shows no live badge on 1 position, and nothing breaks.
  const { live_version: _, ...bare } = fx("ledger-1");
  assert.ok(!html(u, u.LedgerView, { d: bare, variant: 1 }).includes("data-athena-live"));

  const c = html(u, u.CompareView, { d: fx("compare") });
  assert.ok(c.includes("Live version · nexus-local-live-2026-12-17") && c.includes('data-athena-up5="secondary"') && c.includes("not traded live"));
  const { live_version: __, ...cBare } = fx("compare");
  const cb = html(u, u.CompareView, { d: cBare });
  assert.ok(!cb.includes('data-athena-live="nexus-local') && !cb.includes("Live version ·") && cb.includes("Weekly R"));
});

test("ATH11 bar_gap: an incomplete decision has its own words and empty state, amber, never a reading", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.lib.reasonWord("bar_gap"), "Incomplete bars");
  assert.equal(u.lib.reasonTone("bar_gap"), "late");
  assert.equal(u.lib.reasonTone("not_enough_history"), "late");
  assert.equal(u.lib.GAP_HINT, "A 15m, 1H or 4H bar is missing. The decision is recorded as incomplete, never guessed.");
  const d = fx("reading-bar-gap");
  assert.equal(u.lib.athenaState(d), "no_history");
  assert.equal(u.lib.incompleteKind(d), "gap");
  assert.equal(u.lib.incompleteKind(fx("reading-no-history")), "short");
  const h = html(u, u.ReadingView, { d });
  assert.ok(h.includes('data-athena-history="gap"') && h.includes("Incomplete bars") && h.includes("A 15m, 1H or 4H bar is missing") && !h.includes("Incomplete bars: "));
  assert.ok(!h.includes("Not enough history yet") && !h.includes("data-athena-quorum") && h.includes('data-athena-entry="unknown"'));
});

// The Orchestrator 2026-12-17 (after #1075 and #1076): the three experimental management arms (momentum, atr_stop,
// momentum_atr) on the Paper Ledger selector and on vs Omega, each tagged "Experimental, not the live version", with
// their extra exits (target_ext, ext_lock, atr_trail), and kept out of the stage-1 gate card.
test("ATH12 Paper Ledger: the three experimental arms in the selector, tagged experimental, with their extra exits", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.lib.EXP_ARMS.map((a) => [a.arm, a.label]), [["momentum", "Momentum"], ["atr_stop", "ATR stop"], ["momentum_atr", "Momentum + ATR"]]);
  assert.equal(u.lib.EXP_WORD, "Experimental, not the live version");
  assert.equal(u.lib.expLabel({ label: "experimental, not the live version" }), "Experimental, not the live version");
  assert.equal(u.lib.expLabel({ label: "<b>x</b>" }), "Experimental, not the live version");
  assert.equal(u.lib.expLabel(null), "Experimental, not the live version");
  assert.deepEqual(["target_ext", "ext_lock", "atr_trail"].map(u.lib.exitWord), ["Target, extended", "Extension lock", "ATR trail"]);
  assert.deepEqual(["target_ext", "ext_lock", "atr_trail"].map(u.lib.exitTone), ["bull", "ok", "ok"]);

  const d = fx("ledger-arm");
  assert.equal(d.experimental, true);
  assert.equal(u.lib.costNote(d), "At 1.5× spread cost", "no 1x arm beside an experimental arm");
  assert.deepEqual(u.lib.exitCounts(d).map((x) => x.key), ["stop", "target_ext", "ext_lock", "atr_trail"]);
  const h = html(u, u.LedgerView, { d, variant: "momentum_atr" });
  assert.ok(h.includes('data-athena-variant="momentum_atr"') && h.includes('data-athena-live="experimental"') && h.includes("Experimental, not the live version"));
  assert.ok(h.includes("Target, extended") && h.includes("+3.00R"), "R can exceed 1 on target_ext");
  assert.ok(!h.includes("Live version ·") && !h.includes("net at 1×"));
  // each arm is a tab in its own "Experimental" group; the live arms keep their own tabs
  for (const a of ["momentum", "atr_stop", "momentum_atr"]) assert.ok(h.includes(`data-athena-arm="${a}"`), a);
  assert.ok(h.includes('aria-label="Experimental arms"') && h.includes("1 position · of record"));
  // the variant ledgers say they are not experimental and keep the live badge on 1 position
  const l1 = html(u, u.LedgerView, { d: fx("ledger-1"), variant: 1 });
  assert.ok(l1.includes("Live version · nexus-local-live-2026-12-17") && !l1.includes('data-athena-live="experimental"'));
});

test("ATH13 vs Omega: the experimental arms in their own panel, tagged, and never in the stage-1 gate card", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const d = fx("compare");
  const rows = u.lib.expArmRows(d);
  assert.deepEqual(rows.map((r) => r.arm), ["momentum", "atr_stop", "momentum_atr"]);
  assert.deepEqual(rows[2].tiles.map((t) => t.value), ["6", "67%", "+0.800R", "3.40", "+4.8R", "1.0R", "1"]);
  const w = u.lib.weekRows(d);
  assert.deepEqual(Object.values(u.lib.expWeekTotals(w)).map((v) => Number(v.toFixed(1))), [5.3, 3.9, 6.9]);
  assert.equal(u.lib.hasExperimental(d, w), true);
  const h = html(u, u.CompareView, { d });
  assert.ok(h.includes("Experimental arms") && h.includes('data-athena-experimental="3"') && h.includes("Experimental, not the live version") && h.includes("Not part of the stage-1 gate."));
  // the gate card is the same five rows, from the gate block only
  const gate = h.slice(h.indexOf("data-athena-gate="), h.indexOf("Experimental arms"));
  assert.ok(h.indexOf("data-athena-gate=") > 0 && h.indexOf("data-athena-gate=") < h.indexOf("Experimental arms"));
  assert.equal((gate.match(/data-athena-gate-row=/g) || []).length, 5);
  assert.doesNotMatch(gate, /Momentum|ATR stop|Experimental/);
  assert.deepEqual(u.lib.gateRows(d).map((r) => r.key), ["weeks", "resolved", "e", "pf", "max_dd"]);
  // the weekly chart keeps three series; the experimental arms are in their own table only
  assert.deepEqual(u.lib.WEEK_SERIES.map((x) => x.key), ["athena", "omega", "baseline"]);
  // a compare body without the arms shows no experimental panel
  const { experimental: _, ...bare } = d;
  const noArms = { ...bare, weeks: bare.weeks.map(({ momentum, atr_stop, momentum_atr, ...x }) => x) };
  assert.ok(!html(u, u.CompareView, { d: noArms }).includes("Experimental arms"));
  assert.ok(!html(u, u.CompareView, { d: fx("compare-off") }).includes("data-athena-experimental"));
});
