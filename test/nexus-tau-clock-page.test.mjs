// Intelligence › Activity Clock (owner 2026-12-12; the Orchestrator-approved layout): the page's route (after Strategy
// Agents, icon Timer, /#/tau-clock and its Setup and Record tabs), its one read (GET /api/tau-clock from
// TAU_CLOCK_READS), its fixtures (test/fixtures/nexus-tau-clock/*.json, the seed's bodies of the tau session's contract
// tau-clock-view.v1: test/support/nexus-tau-clock-seed.mjs), the pure helpers (lib/tauClock.ts: the day's curve from the
// 22:00 UTC roll, the tau bars, the witness ages, the tabs) and the view over each state. Record only, price-free and
// broker-free: the page never shows the symbol, the venue's code or a price.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ERROR_BODY, FILES, INTEL_OFF_BODY, NOW, SCHEMA, profileOf, seedTauClock } from "./support/nexus-tau-clock-seed.mjs";
import { TAU_CLOCK_EVIDENCE, readTauClockView, tauClockStamp, tauSlot } from "../src/tau-clock.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-tau-clock/${f}`));
const RECORD = fixture("tau-clock.json"), OFF = fixture("tau-clock-off.json"), BASELINE = fixture("tau-clock-baseline.json"), MIXED = fixture("tau-clock-mixed.json");
const INTEL_OFF = fixture("tau-clock-intel-off.json"), ERROR = fixture("tau-clock-error.json");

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
      contents: [
        'export * from "./src/lib/tauClock";',
        'export { chamberProfile, particlesOf, stepX, dialOf, tauStatusOf, signedMin, CALM_SPEED, CHAMBER_DESKTOP, RING_MIN } from "./src/lib/tauChamber";',
        'export { TauClockView } from "./src/pages/TauClock";',
        'export { TAU_CLOCK_READS, allowedPaths } from "./src/lib/intel";',
        'export { NAV_GROUPS } from "./src/components/AppShell";',
        'export { renderToStaticMarkup } from "react-dom/server";',
        'export { createElement } from "react";'
      ].join("\n"),
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
async function page(d, props = {}) {
  const u = await ui();
  return u.renderToStaticMarkup(u.createElement(u.TauClockView, { d, ...props }));
}
const clean = (html) => assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]|\bnull\b/);
/** No symbol, broker, venue code or price-shaped number ("2,684.20") on the page. */
const priceFree = (html) => {
  assert.doesNotMatch(html, /OANDA|XAUUSD/i);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /\bmt5\b/, "the venue code is shown as the EA feed (the study's note may name the MT5 platform)");
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /\b\d{1,2},\d{3}\.\d{2}\b|\b\d{4}\.\d{2}\b(?! tau)/);
};

test("TC1 the fixtures are the seed's bodies, byte for byte, and keep to the contract tau-clock-view.v1", () => {
  const seed = seedTauClock();
  for (const [name, key] of Object.entries(FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-tau-clock-seed.mjs --write\``);
  assert.deepEqual([INTEL_OFF, ERROR], [INTEL_OFF_BODY, ERROR_BODY]);
  for (const d of [RECORD, OFF, BASELINE, MIXED]) {
    assert.deepEqual([d.status, d.schema, d.record_only, d.generated_at], ["ok", SCHEMA, true, new Date(NOW).toISOString()]);
    assert.equal(d.setup.switch, "TAU_CLOCK_MODE");
    assert.equal(d.setup.mode, d.mode);
    assert.ok(Array.isArray(d.ledger.rows), "arrays are never null");
  }
  assert.equal(RECORD.day.profile.length, 96);
  assert.ok(Math.abs(RECORD.day.profile.reduce((a, b) => a + b, 0) - 1) < 1e-4, "the profile's shares sum to 1");
  assert.deepEqual(RECORD.day.profile, profileOf());
  assert.equal(RECORD.day.bars[0].slot, 88, "the day opens at the 22:00 UTC roll");
  assert.deepEqual([OFF.mode, OFF.day, OFF.tau_bars, OFF.unequal, OFF.ledger.rows], ["off", null, null, null, []], "off keeps setup and evidence only");
  assert.ok(OFF.evidence && OFF.setup);
  assert.deepEqual([OFF.setup.venue_ok, OFF.setup.baseline, OFF.setup.baseline_days], [null, null, null], "PR #1004: off reads nothing");
  assert.ok(BASELINE.day.bars.every((b) => b.rate === null && b.reason === "no_baseline"));
  assert.equal(MIXED.setup.venue_ok, false);
  assert.equal(MIXED.day.bars.at(-1).reason, "mixed_source");
  assert.deepEqual([MIXED.ledger.rows[0].reason, MIXED.ledger.rows[0].witnesses], ["no_bar", []], "PR #1004: a stamp without its bar or a witness");
});

test("TC2 NAV and PAGES: Activity Clock after Strategy Agents at /#/tau-clock, key tau-clock, icon Timer; one GET read; no write but the switch card's", { skip: NO_UI_DEPS }, async () => {
  const shell = src("components/AppShell.tsx");
  const intel = shell.slice(shell.indexOf('{ title: "Intelligence"'), shell.indexOf('{ title: "System"'));
  assert.deepEqual([...intel.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Aether", "Strategy Agents", "Activity Clock", "Model Lab", "Neuron Budget"]);
  assert.match(intel, /\{ label: "Activity Clock", href: "\/#\/tau-clock", key: "tau-clock", icon: Timer \}/);
  assert.match(shell, /import \{[^}]*\bTimer\b[^}]*\} from "lucide-react";/);
  assert.match(src("App.tsx"), /"tau-clock": TauClock/);
  const u = await ui();
  assert.deepEqual(u.allowedPaths(u.TAU_CLOCK_READS), ["/api/tau-clock"]);
  assert.equal(u.TAU_CLOCK_READS.tauClock.everyMs, 120_000);
  for (const f of ["pages/TauClock.tsx", "lib/tauClock.ts"]) assert.doesNotMatch(src(f), /method:\s*"(POST|PUT|DELETE)"|fetch\(|postSwitch/, `${f}: read-only; the switch is written by SwitchCard alone`);
  assert.match(src("pages/TauClock.tsx"), /<SwitchCard page="tau-clock"/);
});

test("TC3 the tabs: #/tau-clock opens Visualisation, /setup and /record their tabs; each tab writes its own hash", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.TAU_TABS.map(([, l]) => l), ["Visualisation", "Setup", "Record"]);
  const cases = { "#/tau-clock": "visual", "#/tau-clock/": "visual", "#/tau-clock/setup": "setup", "#/tau-clock/record": "record", "#/tau-clock/record/": "record", "#/tau-clock/setupx": "visual", "#/model/setup": "visual", "": "visual" };
  for (const [h, t] of Object.entries(cases)) assert.equal(u.tauTabOfHash(h), t, h);
  assert.deepEqual(u.TAU_HREF, { visual: "#/tau-clock", setup: "#/tau-clock/setup", record: "#/tau-clock/record" });
  assert.equal(u.TAU_SETUP_HREF, "/#/tau-clock/setup");
});

test("TC4 the day's curve: from the 22:00 roll, seasonal = share × 96, today = rate × seasonal, a gap where a bar has no rate", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const pts = u.dayCurve(RECORD.day);
  assert.equal(pts.length, 96);
  assert.deepEqual(pts.slice(0, 3).map((p) => p.slot), [88, 89, 90]);
  assert.equal(pts[8].slot, 0, "midnight UTC is the ninth slot of the trading day");
  for (const p of pts) assert.ok(Math.abs(p.seasonal - RECORD.day.profile[p.slot] * 96) < 1e-9);
  const bar = RECORD.day.bars[5];
  const p5 = pts.find((p) => p.slot === bar.slot);
  assert.ok(Math.abs(p5.actual - bar.rate * p5.seasonal) < 1e-9);
  const gap = RECORD.day.bars.find((b) => b.reason === "no_volume");
  const pg = pts.find((p) => p.slot === gap.slot);
  assert.deepEqual([pg.actual, pg.reason], [null, "no_volume"]);
  assert.equal(pts.filter((p) => p.t != null).length, RECORD.day.bars.length, "a point per closed bar; later slots stay open");
  assert.deepEqual(u.dayCurve(null), []);
  assert.deepEqual(u.dayCurve({ profile: [1, 2], bars: [] }), [], "a profile that is not 96 slots draws nothing");
  const s = u.daySummary(RECORD.day);
  assert.deepEqual([s.bars, s.tau, s.clock, s.unrated], [64, 1041.2, 960, 1]);
  assert.equal(u.slotClock(88), "22:00");
  assert.equal(u.slotClockGmt7(88), "05:00");
  assert.equal(u.bothClocks("2026-12-11T14:00:00.000Z"), "14:00 UTC · 21:00 GMT+7");
});

test("TC5 tau bars, their spread and the witness ages come from the view as given", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const size of ["15", "60"]) {
    const got = u.tauBarsOf(RECORD, size);
    assert.equal(got.bars.length, RECORD.tau_bars[size].length);
    assert.deepEqual(got.unequal, RECORD.unequal[size]);
  }
  assert.equal(u.tauBarsOf(OFF, "15"), null);
  const w = u.witnessAges(RECORD);
  assert.equal(w.at, RECORD.ledger.rows[0].bar_close);
  assert.deepEqual(w.rows.map((r) => r.key), ["H1", "H4", "D1"]);
  assert.deepEqual(w.rows[0], { key: "H1", min: RECORD.ledger.rows[0].witnesses[0].age_min, tau: RECORD.ledger.rows[0].witnesses[0].age_tau_min });
  assert.deepEqual(u.witnessAges(OFF), { at: null, rows: [] });
  assert.deepEqual([u.verdictOf("tau_better+live_info"), u.verdictOf("not_shown")], [{ text: "tau better + live info", tone: "ok" }, { text: "not shown", tone: "off" }]);
});

test("TC6 Visualisation (record): the record-only line, the three charts and the study's evidence, as numbers from the view; no price, no broker", { skip: NO_UI_DEPS }, async () => {
  const html = await page(RECORD);
  clean(html);
  priceFree(html);
  for (const s of ["Activity Clock", "Nothing reads this clock; it drives no decision.", "TAU_CLOCK_MODE · record", 'data-tau-chart="day"', 'data-tau-chart="bars-60"', "data-tau-witnesses", "data-tau-evidence"]) assert.ok(html.includes(s), s);
  const e = RECORD.evidence;
  for (const s of [e.clock_rate_partial_spearman.value.toFixed(3), `${e.clock_rate_partial_spearman.pairs} pairs`, `${e.hour_takes_minutes.p5}–${e.hour_takes_minutes.p95} min`, "0.87–0.89", "1.04–1.13", "11.06 → 11.21", "4.86 → 2.46", "0.156 → 0.058"]) assert.ok(html.includes(s), s);
  assert.equal((html.match(/tau better \+ live info/g) ?? []).length, 1, "v4-before alone");
  assert.equal((html.match(/>not shown</g) ?? []).length, 2, "v3 and v4-after");
});

test("TC7 Setup: the switch card and the clock's read-only facts; the venue named without its broker", { skip: NO_UI_DEPS }, async () => {
  const html = await page(RECORD, { tab: "setup" });
  clean(html);
  priceFree(html);
  for (const s of ["Clock facts", "EA feed · M1 tick volume", "22:00 UTC · 05:00 GMT+7", "18 days · sufficient (5–20)"]) assert.ok(html.includes(s), s);
  assert.ok(!html.includes("Clock rate today"), "Setup draws no chart");
  assert.ok(html.includes(">Mode<") && html.includes(">record<"), "the mode, read-only");
  // TAU_CLOCK_MODE is not a switch row yet (PR #1004): the page passes its switch card only once lib/switchHomes.ts gives the
  // page a home, so Setup is read-only until the tau session's follow-up adds the row and its home.
  assert.match(src("pages/TauClock.tsx"), /const switches = homeKeys\("tau-clock"\)\.length \? <SwitchCard page="tau-clock"[^;]*: null;/);
  const off = await page(OFF, { tab: "setup" });
  clean(off);
  assert.ok(off.includes(">off<") && !off.includes("sufficient"), "off: the venue check and the baseline unread, shown as —");
});

test("TC8 Record: the day's bars and the decision stamps, newest first, 24 at a time; ages older than the series say so", { skip: NO_UI_DEPS }, async () => {
  const html = await page(RECORD, { tab: "record" });
  clean(html);
  priceFree(html);
  const bars = html.slice(html.indexOf('data-tau-table="bars"'));
  assert.ok(bars.indexOf("14:00 UTC · 21:00 GMT+7") < bars.indexOf("13:45 UTC · 20:45 GMT+7"), "newest first");
  assert.ok(html.includes("24 of 64"));
  assert.ok(html.includes("older than the series"));
  assert.ok(!html.includes("d15:"), "the decision key is not shown");
});

test("TC9 the states: off, insufficient baseline, mixed source, INTEL_VIEWS off, the 500 body", { skip: NO_UI_DEPS }, async () => {
  const off = await page(OFF);
  clean(off);
  assert.ok(off.includes("TAU_CLOCK_MODE · off") && off.includes("Off: nothing recorded") && off.includes("data-tau-evidence"));
  assert.ok(!off.includes('data-tau-chart="day"'));
  const thin = await page(BASELINE);
  clean(thin);
  assert.ok(thin.includes("Baseline 3 of 5 days"));
  const mixed = await page(MIXED);
  clean(mixed);
  assert.ok(mixed.includes("Mixed source: the latest closed bar is not from the feed venue"));
  const io = await page(INTEL_OFF);
  assert.ok(io.includes("intel_views_off") && io.includes("TAU_CLOCK_MODE · not read"));
  const mv = await page(MIXED);
  clean(mv);
  assert.ok(mv.includes("No signal source with a time at this decision"), "a stamp without witnesses says so");
  const mr = await page(MIXED, { tab: "record" });
  assert.ok(mr.includes("no 15m bar of its own"));
  const err = await page(ERROR);
  assert.ok(err.includes("tau_clock_unavailable"));
});

// The AI Worker's real view (src/tau-clock.mjs readTauClockView, merged in #1004), fed as test/tau-clock.test.mjs TAUC-5 feeds
// it and wrapped as src/index.ts answers it: the fixtures keep its shape, carry its evidence, and the page draws it clean.
const MIN = 60_000, SLOT = 15 * MIN, DAY = 86_400_000, T0 = Date.UTC(2026, 10, 2), PRICE = 4321.5;
const base = (slot) => 300 + 200 * Math.sin((slot / 96) * 2 * Math.PI);
const weekday = (ms) => { const d = new Date(ms).getUTCDay(); return d !== 0 && d !== 6; };
const K15 = "market-data:v2:series:OANDA:XAUUSD|15m", K1 = "market-data:v2:series:OANDA:XAUUSD|1m";
async function realViews() {
  const now = T0 + 11 * DAY + 10 * 3_600_000 + 5 * MIN;
  const candles = [];
  for (let t = T0; t < T0 + 12 * DAY; t += SLOT) if (weekday(t)) candles.push({ time: t / 1000, open: PRICE, high: PRICE + 2, low: PRICE - 2, close: PRICE, volume: Math.round(base(tauSlot(t))), src: "mt5" });
  const m1 = [];
  for (let t = now - DAY; t + MIN <= now; t += MIN) if (weekday(t)) m1.push({ time: t / 1000, open: PRICE, high: PRICE, low: PRICE, close: PRICE, volume: Math.round(base(tauSlot(t)) / 15), src: "mt5" });
  const stamp = tauClockStamp(candles, { barCloseMs: now - 5 * MIN, cards: [{ key: "H1", at: new Date(now - 65 * MIN).toISOString() }] });
  const kv = { get: async (k) => ({ [K15]: { candles }, [K1]: { candles: m1 } })[k] ?? null };
  const DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ decision_key: "k2", bar_close: new Date(now - 5 * MIN).toISOString(), tc: JSON.stringify(stamp) }] }) }) }) };
  const record = { status: "ok", ...(await readTauClockView({ TAU_CLOCK_MODE: "record", SIGNAL_CACHE: kv, DB }, { now })) };
  const off = { status: "ok", ...(await readTauClockView({ TAU_CLOCK_MODE: "off" }, { now })) };
  return { record, off };
}
/** The keys at every depth (an array by its first item; every scalar, null included, as one leaf). */
const shapeOf = (x) => (Array.isArray(x) ? (x.length ? [shapeOf(x[0])] : []) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, shapeOf(x[k])])) : "v");

test("TC10 the fixtures keep the real view's shape (#1004) and its evidence; the page draws the real bodies clean, price-free", { skip: NO_UI_DEPS }, async () => {
  const real = await realViews();
  assert.deepEqual(shapeOf(RECORD), shapeOf(real.record), "record: regenerate the seed to the view's shape");
  assert.deepEqual(shapeOf(OFF), shapeOf(real.off), "off");
  assert.deepEqual(RECORD.evidence, TAU_CLOCK_EVIDENCE, "the evidence is the view's own, number for number");
  assert.deepEqual([real.off.setup.venue_ok, real.off.setup.baseline, real.off.setup.baseline_days], [OFF.setup.venue_ok, OFF.setup.baseline, OFF.setup.baseline_days]);
  for (const tab of ["visual", "setup", "record"]) {
    for (const d of [real.record, real.off]) {
      const html = await page(d, { tab });
      clean(html);
      priceFree(html);
      assert.ok(html.includes("Nothing reads this clock; it drives no decision."), tab);
    }
  }
  const rec = await page(real.record, { tab: "record" });
  assert.ok(rec.includes("Decision stamps") && rec.includes('data-tau-table="ledger"'));
});

// The cockpit (owner 2026-12-12: "too much text; a cockpit instrument observing particles"): the Visualisation tab is
// instruments with codes and numbers; every explanation sits behind an ⓘ or a tooltip; the evidence opens from a chip.
test("TC11 the cockpit: the chamber follows the clock rate, the dial's two hands, the status codes; no paragraph on the tab", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const max = u.CHAMBER_DESKTOP.max;
  const calm = u.chamberProfile(1, max), slow = u.chamberProfile(0.6, max), fast = u.chamberProfile(1.62, max);
  assert.equal(calm.speed, u.CALM_SPEED, "1.0 is the calm baseline");
  assert.ok(slow.speed < calm.speed && calm.speed < fast.speed && slow.count < calm.count && calm.count < fast.count && slow.trail < fast.trail, "a slow market drifts, a fast one streams");
  assert.ok(slow.wobble > fast.wobble, "a slow field wanders, a fast one runs straight");
  for (const r of [null, undefined, 0, -1, NaN]) assert.equal(u.chamberProfile(r, max).state, "rest", String(r));
  assert.equal(u.chamberProfile(null, max).speed, 0, "no rate: a chamber at rest");
  assert.deepEqual(u.chamberProfile(9, max), u.chamberProfile(3, max), "clamped at 3");
  assert.deepEqual(u.particlesOf(5), u.particlesOf(5), "seeded");
  const p = u.particlesOf(1)[0];
  const x = u.stepX({ ...p, x: 0.99 }, 1, 400, 100);
  assert.ok(x >= 0 && x < 1, "wraps at the edge");

  const dial = u.dialOf(RECORD);
  assert.deepEqual([dial.clock, dial.tau, dial.rate], [960, 1041.2, 0.85]);
  assert.equal(Math.round(dial.lead * 10) / 10, 81.2);
  assert.equal(dial.clockDeg, 240, "960 of 1440 minutes from the roll");
  assert.ok(dial.tauDeg > dial.clockDeg, "a busier day leads");
  assert.deepEqual([u.dialOf(OFF).clockDeg, u.dialOf(OFF).tauDeg, u.dialOf(OFF).rate], [0, 0, null], "off: both hands at the roll");
  assert.equal(u.dialOf(BASELINE).tau, null, "no baseline: tau 0 is not a reading");
  assert.deepEqual([u.signedMin(81.2), u.signedMin(-86.3), u.signedMin(0), u.signedMin(null)], ["+81", "−86", "0", "—"]);

  assert.deepEqual([RECORD, OFF, BASELINE, MIXED].map((d) => u.tauStatusOf(d).code), ["REC", "OFF", "BASE 3/5", "SRC MIX"]);
  const noVol = structuredClone(RECORD);
  noVol.day.bars.at(-1).rate = null; noVol.day.bars.at(-1).reason = "no_volume";
  assert.deepEqual([u.tauStatusOf(noVol).code, u.tauStatusOf(noVol).tone], ["NO VOL", "late"]);

  for (const d of [RECORD, OFF, BASELINE, MIXED]) {
    const html = await page(d);
    clean(html);
    priceFree(html);
    const tab = html.replace(/<details[\s\S]*?<\/details>/g, "");
    assert.ok(!/<p[ >]/.test(tab), "no paragraph on the Visualisation tab outside the evidence drawer");
    assert.ok(html.includes(`data-tau-cockpit="${u.tauStatusOf(d).code}"`));
    assert.ok(/<details[^>]*data-tau-evidence-chip/.test(html) && !/<details[^>]* open/.test(html), "the evidence starts closed behind its chip");
  }
  const inst = src("components/TauInstruments.tsx");
  assert.match(inst, /prefers-reduced-motion: reduce/);
  assert.match(inst, /IntersectionObserver/);
  assert.match(inst, /document\.hidden/);
  assert.doesNotMatch(inst + src("lib/tauChamber.ts"), /\bfetch\(|method:|three|postSwitch/);
});
