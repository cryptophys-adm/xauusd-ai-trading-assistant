// Technical › Algo Labs › Cockpit (owner 2026-12-10: Nexus is a cockpit; the records on their own tab; "switch dibuat
// bisa diubah langsung"): the cockpit is the default tab, under the 5m chart, over the overview, few and empty fixtures;
// no price outside the chart panel; Records holds the ledger, the PM shadow and the supporting analysis; the switch rack
// is locked when its row is missing, read only, or the viewer cannot control, and live otherwise; it shows the effective
// mode beside a differing requested one; AL_INTEGRATION's "on" asks for the key typed; the only write is postSwitch;
// the colour rules (no bull or bear colour off a direction).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-algo-labs/${f}`));
const OVERVIEW = fixture("algo-labs.json"), FEW = fixture("algo-labs-few.json"), EMPTY = fixture("algo-labs-empty.json");
const FS = JSON.parse(read("test/fixtures/nexus-algo-cockpit/feature-switches.json"));
const COMPONENT = "workers/xauusd-nexus-dashboard/ui/src/components/AlgoCockpit.tsx";
const LIB = "workers/xauusd-nexus-dashboard/ui/src/lib/algoCockpit.ts";
const PAGE = "workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx";

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/algoCockpit"; export { switchesOf } from "./src/lib/featureSwitches"; export { AlgoLabsView, tabOfHash } from "./src/pages/AlgoLabs"; export { ALGO_LABS_VIEWS, render, AL_NOW } from "./scripts/render-entry"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const page = async (data, props = {}) => { const u = await ui(); return u.renderToStaticMarkup(u.createElement(u.AlgoLabsView, { data, now: u.AL_NOW, fs: FS.today, ...props })); };
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/\s+/g, " ");
/** The cockpit's own markup: from its root to the end (the chart panel sits before it). */
const cockpitOf = (h) => { const i = h.indexOf("data-al-cockpit"); assert.ok(i > 0, "the cockpit is on the page"); return h.slice(i); };
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{3,}\.\d+\b/;
const TICK = (u) => ({ bid: 4212.31, ask: 4212.59, mid: 4212.45, spread: 0.28, at_ms: u.AL_NOW - 4000 });

test("AC1 the cockpit is the default tab: the 5m chart first, then the rail and the ten instruments, over overview, few and empty", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h = await page(OVERVIEW, { tick: TICK(u) });
  assert.match(h, /role="tab" id="al-tab-cockpit" aria-selected="true"/);
  assert.match(h, /role="tab" id="al-tab-records" aria-selected="false"/);
  assert.match(h, /role="tablist" aria-label="Algo Labs view"/);
  assert.ok(h.indexOf("Algo Labs Chart · 5m") > 0 && h.indexOf("Algo Labs Chart · 5m") < h.indexOf("data-al-cockpit"), "the chart is first");
  const insts = [...h.matchAll(/data-inst="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(insts, ["signal", "attitude", "checks", "noise", "trade", "equity", "performance", "graduation", "pm", "switches"]);
  const lamps = [...h.matchAll(/data-lamp="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(lamps.slice(0, 7), ["mode", "entries", "omega", "tick", "throttle", "defense", "pm"]);
  const t = text(h);
  assert.match(t, /▲ BUY/);
  assert.match(t, /Throttle 2\.1\/4R/);
  assert.match(t, /Tick 4 s/);
  assert.match(t, /Self-defense demote/);
  assert.match(t, /LIQ AMD\+ TRD HAR ORB PAT PRJ GO/, "seven check lamps, then the verdict");
  assert.match(t, /stop · BE/);
  assert.match(h, /data-live-r="true">\+1\.89R</, "the live R from the tick (liveROf), not the stored 1.79");
  assert.match(h, /data-equity-points="42"/);
  assert.match(t, /Ready no/);
  // Few: no open trade, collecting, PF 99 as ∞ (no losses in its title), never 99.
  const f = cockpitOf(await page(FEW));
  assert.match(text(f), /no open trade/);
  assert.match(text(f), /collecting 3\/20/);
  assert.match(f, /title="Profit factor: no losses/);
  assert.doesNotMatch(text(f), /\b99\b/);
  // Empty: WAIT, no plan (the ring reads —), no trade, no curve.
  const e = cockpitOf(await page(EMPTY));
  assert.match(text(e), /◆ WAIT/);
  assert.match(text(e), /collecting 0\/20/);
  assert.doesNotMatch(e, /data-open-trade-tape|data-equity-points/);
  // Unread: the heading and the poll's state only.
  const unread = u.ALGO_LABS_VIEWS.find((v) => v.name === "AlgoLabsUnread");
  assert.doesNotMatch(u.render(unread.View, unread.fixture), /data-al-cockpit/);
  // The tabs follow the hash.
  assert.equal(u.tabOfHash("#/algo-labs"), "cockpit");
  assert.equal(u.tabOfHash("#/algo-labs/records"), "records");
  assert.equal(u.tabOfHash("#/algo-labs/pm-shadow"), "records");
  assert.equal(u.tabOfHash(""), "cockpit");
});

test("AC2 no price-like number in the cockpit outside the chart panel, the tick's own price included", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const [name, d, props] of [["overview", OVERVIEW, { tick: TICK(u) }], ["few", FEW, {}], ["empty", EMPTY, {}], ["live switches", OVERVIEW, { fs: FS.live }]]) {
    const t = text(cockpitOf(await page(d, props)));
    const m = PRICE_LIKE.exec(t);
    assert.equal(m, null, `${name}: a price-like number "${m?.[0]}" in …${m ? t.slice(Math.max(0, m.index - 60), m.index + 20) : ""}…`);
    for (const f of ["4212.45", "4203.4", "4198.6", "4213.67", "4220.87", "4209.8"]) assert.ok(!t.includes(f), `${name}: ${f}`);
  }
  for (const v of (await ui()).ALGO_LABS_VIEWS.filter((x) => x.name.startsWith("AlgoCockpit"))) {
    const t = text(cockpitOf(u.render(v.View, v.fixture)));
    assert.equal(PRICE_LIKE.exec(t), null, v.name);
  }
});

test("AC3 Records holds the signal now, the ledger, the PM shadow and the supporting analysis; the cockpit holds none of them", { skip: NO_UI_DEPS }, async () => {
  const r = await page(OVERVIEW, { initialTab: "records" });
  const t = text(r);
  const at = (s) => { const i = t.indexOf(s); assert.ok(i >= 0, s); return i; };
  const order = ["Signal now · 5m", "Paper trades", "Recent trades", "Omega PM shadow", "Supporting analysis", "Market noise now"];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} before ${order[i]}`);
  assert.match(r, /id="pm-shadow"/, "the PM shadow anchor is on Records");
  assert.match(r, /role="tabpanel" id="al-panel-records"/);
  assert.doesNotMatch(r, /data-al-cockpit|Algo Labs Chart · 5m/);
  const c = await page(OVERVIEW);
  for (const s of ["Paper trades", "Supporting analysis", "Signal now · 5m", 'id="pm-shadow"']) assert.ok(!c.includes(s), `the cockpit has no "${s}"`);
  assert.match(c, /href="\/#\/algo-labs\/pm-shadow"/, "the PM mini links to the records' section");
  // The page: the tab follows the hash; the scroll to the anchor stays (OPL5).
  const src = read(PAGE);
  assert.match(src, /initialTab = "cockpit"/);
  assert.match(src, /window\.addEventListener\("hashchange", on\)/);
  assert.match(src, /replaceState\(null, "", t === "records" \? "#\/algo-labs\/records" : "#\/algo-labs"\)/);
});

test("AC4 the switch rack: locked when the row is missing, read only, or the viewer cannot control; live when writable and can_control", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.COCKPIT_SWITCH_KEYS], ["ALGO_LABS_MODE", "AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE"]);
  // Today: AL_INTEGRATION read only, the other two not served.
  const today = u.switchRackOf(FS.today, OVERVIEW);
  assert.equal(today.read, true);
  assert.deepEqual(today.rows.map((r) => [r.key, r.live, r.lock]), [
    ["ALGO_LABS_MODE", false, u.LOCK_MISSING], ["AL_INTEGRATION", false, u.LOCK_READ_ONLY], ["ALGO_LABS_SELF_DEFENSE_ENFORCE", false, u.LOCK_MISSING]]);
  assert.equal(today.rows[0].value, "paper", "a missing row reads the engine's own value");
  assert.equal(today.rows[2].value, "off", "self-defense not enforced");
  // Live and a viewer.
  assert.ok(u.switchRackOf(FS.live, OVERVIEW).rows.every((r) => r.live && r.lock == null));
  assert.ok(u.switchRackOf(FS.viewer, OVERVIEW).rows.every((r) => !r.live && r.lock === u.LOCK_OWNER));
  // Unread.
  assert.ok(u.switchRackOf(null, OVERVIEW).rows.every((r) => !r.live && r.lock === u.LOCK_UNREAD));
  // The markup: disabled controls when locked, enabled when live.
  const lockedH = await page(OVERVIEW);
  assert.equal((lockedH.match(/data-switch-live="yes"/g) ?? []).length, 0);
  assert.equal((lockedH.match(/data-switch-live="no"/g) ?? []).length, 3);
  assert.match(lockedH, /title="[^"]*not a switch yet/);
  assert.match(lockedH, /title="[^"]*read only/);
  assert.match(lockedH, /role="switch" aria-checked="false" aria-label="ALGO_LABS_SELF_DEFENSE_ENFORCE" disabled=""/);
  const liveH = await page(OVERVIEW, { fs: FS.live });
  assert.equal((liveH.match(/data-switch-live="yes"/g) ?? []).length, 3);
  assert.match(liveH, /role="switch" aria-checked="false" aria-label="ALGO_LABS_SELF_DEFENSE_ENFORCE"(?! disabled)/);
  const viewerH = await page(OVERVIEW, { fs: FS.viewer });
  assert.equal((viewerH.match(/data-switch-live="yes"/g) ?? []).length, 0);
  // The fixed lamp and the link to System › Master Switch (the rack mirrors the master row ALGO_LABS_MODE).
  assert.match(text(liveH), /Signal → Omega NEVER|Signal → Omega never/i);
  assert.match(liveH, /href="\/#\/switches"/);
});

test("AC5 the rack shows the effective mode; a different requested one is an amber note; AL_INTEGRATION's on asks for the key typed", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // effective, then effective_value, then the value itself.
  assert.equal(u.effectiveOf({ value: "pm_shadow=on", effective: "pm_shadow=record" }), "pm_shadow=record");
  assert.equal(u.effectiveOf({ value: "pm_shadow=on", effective_value: "pm_shadow=record" }), "pm_shadow=record");
  assert.equal(u.effectiveOf({ value: "pm_shadow=record" }), "pm_shadow=record");
  assert.equal(u.effectiveOf(null), null);
  const rack = u.switchRackOf(FS.live, OVERVIEW);
  const al = rack.rows.find((r) => r.key === "AL_INTEGRATION");
  assert.equal(al.value, "pm_shadow=on");
  assert.equal(al.effective, "pm_shadow=record");
  const ps = al.surfaces.find((s) => s.surface === "pm_shadow");
  assert.deepEqual([ps.mode, ps.requested, ps.note], ["record", "on", "requested on · effective record"]);
  // Every surface's options are canonical values the row lists, built from the requested value.
  for (const s of al.surfaces) for (const o of s.options) assert.ok(FS.live.switches[1].values.includes(o.value), o.value);
  assert.equal(ps.options.find((o) => o.mode === "off").value, "off");
  assert.equal(al.surfaces.find((s) => s.surface === "witness").options.find((o) => o.mode === "record").value, "pm_shadow=on,witness=record");
  const h = await page(OVERVIEW, { fs: FS.live });
  assert.match(h, /data-switch-drift="true">pm_shadow: requested on · effective record</);
  assert.match(h, /class="mono pl-4\.5 text-\[10\.5px\] text-late" data-switch-drift/, "the note is amber");
  assert.match(h, /aria-label="AL_INTEGRATION pm_shadow"[\s\S]*?aria-pressed="true"[^>]*>record</, "the switch shows the effective record");
  // The surface helpers mirror src/al-integration.mjs.
  assert.equal(u.alFormat({ pm_shadow: "off", signal_stamp: "off", witness: "off" }), "off");
  assert.equal(u.withAlSurface("off", "signal_stamp", "record"), "signal_stamp=record");
  assert.equal(u.withAlSurface("witness=on,pm_shadow=record", "pm_shadow", "off"), "witness=on");
  // A malformed part is dropped; a well-formed surface this UI does not know is kept (AC10).
  assert.deepEqual(u.alParse("pm_shadow=bogus,x=on,witness=on,a=b=c"), { x: "on", witness: "on" });
  // The confirm: as confirmText, except AL_INTEGRATION turning a surface on asks for the key typed, in the late tone.
  const row = u.switchesOf(FS.live).rows.find((r) => r.key === "AL_INTEGRATION");
  const toRecord = { ...row, value: "off" };
  const t1 = u.rackConfirmText(toRecord, { value: "pm_shadow=record" });
  assert.equal(t1.typed, null);
  const t2 = u.rackConfirmText(toRecord, { value: "pm_shadow=on" });
  assert.equal(t2.typed, "AL_INTEGRATION");
  assert.equal(t2.tone, "late");
  assert.match(t2.change, /AL_INTEGRATION: off → pm_shadow=on/);
  const mode = u.switchesOf(FS.live).rows.find((r) => r.key === "ALGO_LABS_MODE");
  assert.equal(u.rackConfirmText(mode, { value: "off" }).typed, null);
});

test("AC6 the only write is postSwitch after the shared confirm; no fetch or POST method in the new files", () => {
  const src = read(COMPONENT) + read(LIB);
  assert.doesNotMatch(src, /fetch\(|method:\s*"POST"|\bownerPost\b/);
  const c = read(COMPONENT);
  assert.match(c, /import \{ useConfirm \} from "\.\/ConfirmDialog";/);
  assert.match(c, /import \{ ConfirmBody \} from "\.\.\/pages\/Switches";/);
  assert.match(c, /if \(!canChange\(r, switchesOf\(payload\)\.canControl\)\) return;\n {4}const t = rackConfirmText\(r, c\);\n {4}const ok = await confirm\(\{ title: t\.title, tone: t\.tone, confirmLabel: t\.confirmLabel, typed: t\.typed \?\? undefined, body: <ConfirmBody t=\{t\} \/> \}\);\n {4}if \(!ok\) return;/);
  assert.match(c, /const res = await postSwitch\(postBody\(r, c\)\);/);
  assert.match(c, /await poll\.refresh\(\);/);
  assert.match(c, /usePoll\(\(\) => \(held \? Promise\.resolve\(fs\) : get\(FS_PATH\)\), held \? 0 : FS_POLL_MS\)/);
  assert.equal((c.match(/postSwitch\(/g) ?? []).length, 1, "one write");
  assert.doesNotMatch(read(PAGE), /postSwitch|\bPOST\b|fetch\(/, "the page file itself writes nothing");
});

test("AC7 colours: bull and bear only on a ▲ / ▼ direction; R, pass and on are ok cyan; shadow violet; no price formatter", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const v of u.ALGO_LABS_VIEWS.filter((x) => x.name.startsWith("AlgoCockpit"))) {
    const h = cockpitOf(u.render(v.View, v.fixture));
    for (const m of h.matchAll(/class="[^"]*\b(?:text-bull|text-bear|bg-bull[\w/-]*|bg-bear[\w/-]*)\b[^"]*"[^>]*>([^<]*)</g)) {
      assert.match(m[1], /▲|▼/, `${v.name}: a direction colour without ▲ / ▼: "${m[1]}"`);
      assert.doesNotMatch(m[1], /\d\s*R\b/, `${v.name}: an R in a direction colour`);
    }
    assert.doesNotMatch(h, /var\(--color-bull[^)]*\)[^<]*<\/(?:text|span)>[^▲▼]*\dR/);
  }
  const src = read(COMPONENT) + read(LIB);
  for (const m of src.matchAll(/text-bull|text-bear|bg-bull|bg-bear/g)) {
    const line = src.slice(src.lastIndexOf("\n", m.index) + 1, src.indexOf("\n", m.index));
    assert.match(line, /▲|▼|dir === 1|dir === -1|"BUY"|swing/, `a bull or bear class off a direction: ${line.trim().slice(0, 120)}`);
  }
  assert.doesNotMatch(src, /fmtPrice|toLocaleString|priceRange\(|entry_price|stop_price|tp1_price|tp2_price/, "no price in the cockpit");
  // Tones.
  assert.equal(u.switchTone("on"), "ok");
  assert.equal(u.switchTone("paper"), "shadow");
  assert.equal(u.switchTone("record"), "shadow");
  assert.equal(u.switchTone("off"), "off");
  const checks = u.checkLampsOf(OVERVIEW.validators);
  assert.deepEqual(checks.lamps.map((l) => [l.code, l.tone]), [["LIQ", "ok"], ["AMD+", "ok"], ["TRD", "ok"], ["HAR", "ok"], ["ORB", "late"], ["PAT", "ok"], ["PRJ", "off"]]);
  assert.deepEqual(checks.verdict, { word: "GO", tone: "ok" });
  assert.deepEqual(u.checkLampsOf([{ id: "liquidity", status: "block" }]).verdict, { word: "STOP", tone: "fault" });
  const perf = u.perfRingsOf(OVERVIEW.paper.stats, OVERVIEW.paper.graduation);
  assert.deepEqual(perf.map((r) => [r.key, r.tone]), [["win", "ok"], ["pf", "fault"], ["exp", "fault"], ["dd", "late"], ["fill", "ok"]]);
  assert.equal(perf[1].tick, 0.65, "the PF tick sits at the graduation minimum 1.3 of a 2.0 ring");
  for (const l of u.railOf(OVERVIEW, 4)) assert.ok(["ok", "late", "fault", "off", "shadow"].includes(l.tone), l.key);
});

test("AC8 the pure geometry: ring dash, tape scale, gauge marker, equity path", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const g = u.ringDash(0.5, 64);
  assert.equal(g.r, 26);
  assert.ok(Math.abs(g.lit - Math.PI * 26) < 1e-9);
  assert.equal(u.ringDash(2, 64).lit, u.ringDash(1, 64).c, "clamped to a full circle");
  assert.equal(u.ringDash(null, 64).lit, 0);
  assert.equal(u.tapeX(-1, -1, 3.64), 34);
  assert.equal(u.tapeX(3.64, -1, 3.64), 426);
  assert.equal(u.tapeX(9, -1, 3.64), 426, "clamped");
  assert.equal(u.gaugeY(100), 8);
  assert.equal(u.gaugeY(0), 112);
  assert.equal(u.gaugeY(50), 60);
  const t = u.openTradeOf(OVERVIEW.paper.active_trade, 1.79);
  assert.deepEqual([t.lo, t.hi, t.stopR, t.tp1, t.tp2, t.live, t.barsHeld, t.maxBars], [-1, 3.64, 0, 2.14, 3.64, 1.79, 14, 36]);
  assert.equal(u.stopWord(0), "stop · BE");
  assert.equal(u.openTradeOf(null, 1), null);
  assert.equal(u.openTradeOf({ ...OVERVIEW.paper.active_trade, status: "PENDING_LIMIT" }, 1.2).live, null, "a pending limit has no live R");
  const e = u.equityOf(OVERVIEW.paper);
  assert.equal(e.state, "curve");
  assert.equal(e.plan.match(/[ML] /g).length, 42);
  assert.equal(e.planEnd, OVERVIEW.paper.shadow_1r.plan.curve.at(-1));
  assert.deepEqual(u.equityOf(FEW.paper), { state: "collecting", n: 3 });
  assert.deepEqual(u.equityOf(null), { state: "collecting", n: 0 });
  assert.deepEqual(u.attitudeOf(OVERVIEW.mtf).map((a) => [a.tf, a.pd, a.dir]), [["5m", 34, 1], ["15m", 48, 1], ["1H", 71, -1]]);
  assert.deepEqual(u.attitudeOf(null).map((a) => a.pd), [null, null, null]);
  assert.deepEqual(u.noiseGaugesOf(OVERVIEW.noise).gauges.map((x) => [x.tf, x.tone]), [["5m", "fault"], ["15m", "ok"], ["1H", "late"]]);
  assert.equal(u.noiseGaugesOf(null).chaos, null);
  assert.deepEqual(u.railOf(null, null), []);
});

test("AC9 the render check registers the cockpit views inside ALGO_LABS_VIEWS; the record views open on Records", () => {
  const entry = read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx");
  for (const name of ["AlgoCockpitOverview", "AlgoCockpitFew", "AlgoCockpitEmpty", "AlgoCockpitSwitchesLive"]) assert.match(entry, new RegExp(`name: "${name}"`));
  const block = entry.slice(entry.indexOf("export const ALGO_LABS_VIEWS"), entry.indexOf("];", entry.indexOf("export const ALGO_LABS_VIEWS")));
  assert.ok(block.includes('name: "AlgoCockpitSwitchesLive"'), "inside ALGO_LABS_VIEWS");
  for (const name of ["AlgoLabsOverview", "AlgoLabsSupportOpen", "AlgoLabsTradeOpen", "AlgoLabsFew", "AlgoLabsEmpty"]) {
    assert.match(block, new RegExp(`name: "${name}", View: \\(\\{ d \\}\\) => <AlgoLabsView [^\\n]*initialTab="records"`), name);
  }
});

// Orchestrator 2026-12-11 (a live bug): the rack knew three surfaces, so a save from it rewrote AL_INTEGRATION without
// guard=record (production since #964), and guard went off. The rack now keeps every surface and follows the server's list.
test("AC10 AL_INTEGRATION keeps every surface on a save, shows the server's surfaces (unknown ones too), and writes in the server's order", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const { FEATURE_SWITCHES, switchRow, normalizeValue } = await import("../src/feature-switches.mjs");
  const entry = FEATURE_SWITCHES.find((e) => e.key === "AL_INTEGRATION");
  const rackOfRow = (row) => u.switchRackOf({ switches: [row], viewer: { can_control: true } }).rows.find((r) => r.key === "AL_INTEGRATION");
  const opt = (al, s, m) => al.surfaces.find((x) => x.surface === s)?.options.find((o) => o.mode === m)?.value;

  // The production value, through the server's own payload row: saving pm_shadow keeps guard=record.
  const prod = switchRow(entry, { value: "pm_shadow=record,guard=record", source: "config", config_value: "pm_shadow=record,guard=record" });
  const al = rackOfRow(prod);
  assert.deepEqual(al.surfaces.map((s) => s.surface), Object.keys(prod.effective_surfaces), "the server's surfaces, in its order");
  assert.ok(al.surfaces.some((s) => s.surface === "guard" && s.requested === "record" && s.mode === "record"), "guard is drawn");
  assert.equal(opt(al, "pm_shadow", "off"), "guard=record");
  assert.equal(opt(al, "pm_shadow", "on"), "pm_shadow=on,guard=record");
  assert.equal(opt(al, "witness", "record"), "pm_shadow=record,witness=record,guard=record");
  // The server takes every option: its own write check (normalizeValue, AL_INTEGRATION's grammar), not a membership in
  // `values`, which lists the grammar's parts rather than every combination.
  for (const s of al.surfaces) for (const o of s.options) assert.ok(!normalizeValue(entry, o.value).error, `${s.surface} ${o.mode}: ${o.value} is a value the server takes`);
  // The confirm shows the whole resulting value, not just the surface.
  const t = u.rackConfirmText(u.switchesOf({ switches: [prod], viewer: { can_control: true } }).rows[0], { value: opt(al, "pm_shadow", "off") });
  assert.match(t.change, /AL_INTEGRATION: pm_shadow=record,guard=record → guard=record/);

  // A server with more surfaces (levels #968, public #971, filter and zone_ladder to come): every other part survives.
  const ORDER = ["pm_shadow", "signal_stamp", "witness", "guard", "levels", "public", "filter", "zone_ladder"];
  const WIDE = "pm_shadow=record,guard=record,levels=record,public=record,filter=record,zone_ladder=record";
  const esOf = (v) => Object.fromEntries(ORDER.map((k) => { const m = u.alSurfaceOf(v, k); return [k, { requested: m, effective: m, on_path_built: k === "guard", note: null }]; }));
  const wideRow = (value, values) => ({ key: "AL_INTEGRATION", label: "Algo Labs integration", group: "agents", values, value, source: "override", config_value: null, default_value: "off",
    read_only: false, write: "feature-switch", era_switch: false, restarts_mode_evidence: false, emergency_stop: false, effective: value, effective_surfaces: esOf(value) });
  const REST = "guard=record,levels=record,public=record,filter=record,zone_ladder=record";
  const wide = rackOfRow(wideRow(WIDE, [WIDE, REST, `pm_shadow=on,${REST}`, "pm_shadow=record,witness=record," + REST]));
  assert.deepEqual(wide.surfaces.map((s) => s.surface), ORDER);
  assert.equal(opt(wide, "pm_shadow", "off"), REST, "pm_shadow off keeps the other five parts");
  assert.equal(opt(wide, "pm_shadow", "on"), `pm_shadow=on,${REST}`);
  assert.equal(opt(wide, "witness", "record"), "pm_shadow=record,witness=record," + REST, "the written value follows the server's order");
  // The value's own order does not matter: the result is in the server's order.
  assert.equal(u.withAlSurface("zone_ladder=record,pm_shadow=record,guard=record", "witness", "record", ORDER), "pm_shadow=record,witness=record,guard=record,zone_ladder=record");
  // The order comes from effective_surfaces, else the longest listed value, else this UI's list.
  assert.deepEqual(u.alServerOrder({ effective_surfaces: esOf("") }), ORDER);
  assert.deepEqual(u.alServerOrder({ values: ["off", "pm_shadow=record", "pm_shadow=on,witness=on,guard=on,levels=on"] }), ["pm_shadow", "witness", "guard", "levels"]);
  assert.deepEqual(u.alServerOrder(null), ["pm_shadow", "signal_stamp", "witness", "guard"]);

  // A surface the server does not list is still shown, after the server's, and never dropped from a written value.
  const odd = rackOfRow(wideRow("pm_shadow=record,mystery=on", ["pm_shadow=record,mystery=on", "mystery=on"]));
  assert.deepEqual(odd.surfaces.map((s) => s.surface), [...ORDER, "mystery"]);
  assert.equal(odd.surfaces.at(-1).requested, "on");
  assert.equal(opt(odd, "pm_shadow", "off"), "mystery=on");
  for (const s of odd.surfaces) for (const o of s.options) assert.match(o.value, /mystery=on/, `${s.surface} ${o.mode}`);
  // A row that lists no values (the server checks a value with a predicate instead): nothing is filtered, every surface
  // offers off, record and on, each written canonically in the server's order, and the confirm shows the whole value.
  for (const values of [undefined, []]) {
    const free = rackOfRow(wideRow(WIDE, values));
    assert.deepEqual(free.surfaces.map((s) => s.surface), ORDER);
    for (const s of free.surfaces) assert.deepEqual(s.options.map((o) => o.mode), ["off", "record", "on"], `${s.surface} offers every mode`);
    assert.equal(opt(free, "pm_shadow", "off"), REST);
    assert.equal(opt(free, "pm_shadow", "on"), `pm_shadow=on,${REST}`);
    assert.equal(opt(free, "witness", "record"), "pm_shadow=record,witness=record," + REST);
    assert.equal(opt(free, "zone_ladder", "off"), "pm_shadow=record,guard=record,levels=record,public=record,filter=record");
    assert.equal(opt(free, "signal_stamp", "on"), "pm_shadow=record,signal_stamp=on," + REST);
    for (const s of free.surfaces) for (const o of s.options) assert.equal(o.value, u.withAlSurface(WIDE, s.surface, o.mode, ORDER), `${s.surface} ${o.mode} is canonical`);
    const freeRow = u.switchesOf({ switches: [wideRow(WIDE, values)], viewer: { can_control: true } }).rows[0];
    assert.match(u.rackConfirmText(freeRow, { value: opt(free, "witness", "record") }).change, new RegExp(`AL_INTEGRATION: ${WIDE} → pm_shadow=record,witness=record,${REST}`));
  }
  // With values listed (today's payload) the rack filters exactly as before: an unlisted combination is not offered.
  const listed = rackOfRow(wideRow(WIDE, [WIDE, REST]));
  assert.deepEqual(listed.surfaces.find((s) => s.surface === "pm_shadow").options.map((o) => o.mode), ["off", "record"]);
  assert.deepEqual(listed.surfaces.find((s) => s.surface === "witness").options.map((o) => o.mode), ["off"], "only the listed value itself");

  // The page draws a line per surface.
  const h = await page(OVERVIEW, { fs: { switches: [prod], viewer: { can_control: true } } });
  for (const s of Object.keys(prod.effective_surfaces)) assert.match(h, new RegExp(`data-surface="${s}"`), s);
  assert.match(h, /aria-label="AL_INTEGRATION guard"/);
});

