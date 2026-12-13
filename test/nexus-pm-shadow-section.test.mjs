// Algo Labs' Omega PM shadow section (components/PmShadowSection.tsx, its pure view lib/pmShadow.ts): the fixtures are
// the seed's answers through the real al-pm-shadow summary, the ΔR bar's scale and sign, the collecting threshold from
// the gate's min_acted, combined kept out of the gate, the draft gate never worded as met, the position key shown only
// as a row id and no price anywhere.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PM_SHADOW_FILES, seedPmShadow } from "./support/nexus-pm-shadow-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-pm-shadow/${f}`));
const MIXED = fixture("pm-shadow.json"), COLLECTING = fixture("pm-shadow-collecting.json"), NO_BARS = fixture("pm-shadow-run-failed.json"), OFF = fixture("pm-shadow-off.json");

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/pmShadow"; export { PmShadowSection, PM_SHADOW_ANCHOR } from "./src/components/PmShadowSection"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const html = async (d, props = {}) => { const u = await ui(); return u.renderToStaticMarkup(u.createElement(u.PmShadowSection, { d, ...props })); };
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1").replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");

/** A price-like number: grouped thousands or three or more integer digits with a fraction (gold quotes 2,000 to 5,000). */
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{3,}\.\d+\b/;
const leaves = (v, at = "") => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => leaves(x, `${at}.${k}`)) : [[at, v]]);

test("PS1 the fixtures are the seed's answers through the real al-pm-shadow summary", async () => {
  const seed = await seedPmShadow();
  for (const [name, key] of Object.entries(PM_SHADOW_FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-pm-shadow-seed.mjs --write\``);
  assert.equal(MIXED.mode, "record");
  assert.equal(MIXED.window_days, 90);
  assert.equal(MIXED.gate.thresholds.decided, false);
  assert.deepEqual(Object.keys(MIXED.last_run), ["status", "reason", "at"]);
  assert.equal(NO_BARS.last_run.status, "no_broker_bars");
  assert.equal(OFF.mode, "off");
  assert.equal("combined" in MIXED.gate.families, false, "combined is not a gate family");
});

test("PS2 no price field and no price-like number in any fixture; the keys are row ids", () => {
  for (const [name, body] of [["mixed", MIXED], ["collecting", COLLECTING], ["no bars", NO_BARS], ["off", OFF]]) {
    const s = JSON.stringify(body);
    assert.doesNotMatch(s, /"(price|entry|stop|sl|tp|tp1|tp2|open_price|close_price|market_price|ticket)"\s*:/, `${name}: no price or ticket field`);
    assert.doesNotMatch(s, /@[a-z0-9-]+\.[a-z]{2,}/i, `${name}: no email`);
    for (const [at, v] of leaves(body)) {
      if (typeof v === "string") assert.equal(PRICE_LIKE.exec(v), null, `${name} ${at}: "${v}"`);
      if (typeof v === "number") assert.ok(Number.isInteger(v) || Math.abs(v) < 100, `${name} ${at}: ${v}`);
    }
    for (const p of body.positions) assert.match(p.key, /^p\d+$/, `${name}: ${p.key} is a row id`);
  }
});

test("PS3 the ΔR bar: scale rounds the largest mean up, the sign picks the side, half the track at most", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.pmScale([0.03, -0.02, null]), 0.1);
  assert.equal(u.pmScale([0.282, -0.022]), 0.5);
  assert.equal(u.pmScale([0.397, 0.11]), 0.5);
  assert.equal(u.pmScale([-1.6]), 2);
  assert.equal(u.pmScale([null, null]), 0.1);
  assert.deepEqual(u.pmBar(0.25, 0.5), { side: "better", pct: 25 });
  assert.deepEqual(u.pmBar(-0.25, 0.5), { side: "worse", pct: 25 });
  assert.deepEqual(u.pmBar(0, 0.5), { side: "none", pct: 0 });
  assert.deepEqual(u.pmBar(null, 0.5), { side: "none", pct: 0 });
  assert.equal(u.pmBar(9, 0.5).pct, 50, "clamped to its half");
  assert.equal(u.rText(0.282), "+0.28R");
  assert.equal(u.rText(-0.022, 3), "−0.022R");
  assert.equal(u.rText(0.001), "0R");
  assert.equal(u.rText(null), "—");
  const v = u.pmShadowOf(MIXED);
  for (const r of v.rows) {
    assert.equal(r.bar.side, r.meanDelta > 0 ? "better" : r.meanDelta < 0 ? "worse" : "none", r.key);
    assert.ok(r.bar.pct >= 0 && r.bar.pct <= 50, r.key);
  }
});

test("PS4 the collecting threshold is the gate's min_acted; combined is info only, never a gate row", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = u.pmShadowOf(MIXED);
  assert.deepEqual(v.rows.map((r) => r.key), ["veto", "be_1r", "time_36", "tp1_hybrid", "trail", "tp_extend", "combined"]);
  const by = Object.fromEntries(v.rows.map((r) => [r.key, r]));
  assert.equal(by.combined.gate, null);
  assert.equal(by.combined.sample, "info");
  assert.equal(u.gateWord(by.combined).text, "info only");
  assert.equal(u.gateWord(by.combined).tone, "shadow");
  assert.equal(u.gateWord(by.time_36).text, "collecting 8/30");
  assert.equal(u.gateWord(by.trail).text, "inside the draft thresholds");
  assert.equal(u.gateWord(by.trail).tone, "ok");
  assert.equal(u.gateWord(by.tp_extend).text, "outside: sign p ≥ 0.05, drawdown 1.33R > 1R");
  assert.equal(v.collecting, false);
  assert.equal(v.decided, false);
  assert.equal(v.closedInWindow, 36);

  // A gate with a lower min_acted: the same rows count as enough (the threshold comes from the body, not the code).
  const low = structuredClone(MIXED);
  low.gate.thresholds.min_acted = 5;
  for (const g of Object.values(low.gate.families)) { g.n_required = 5; g.enough = g.n_acted >= 5; }
  const lv = u.pmShadowOf(low);
  assert.equal(lv.thresholds.min_acted, 5);
  assert.ok(lv.rows.filter((r) => r.gate).every((r) => r.gate.enough));
  // No gate in the body: the draft's 30.
  const bare = structuredClone(MIXED);
  delete bare.gate;
  const bv = u.pmShadowOf(bare);
  assert.equal(bv.thresholds.min_acted, 30);
  assert.equal(u.gateWord(bv.rows.find((r) => r.key === "veto")).text, "collecting 10/30");
  assert.equal(bv.rows.find((r) => r.key === "combined").gate, null);

  const cv = u.pmShadowOf(COLLECTING);
  assert.equal(cv.collecting, true);
  assert.ok(cv.rows.filter((r) => r.gate).every((r) => r.sample === "collecting" || r.sample === "none"));
});

test("PS5 the rendered section: never met or passed, the key only as a row id, no price", { skip: NO_UI_DEPS }, async () => {
  const mixed = await html(MIXED);
  const drill = await html(MIXED, { initialKey: "p121" });
  for (const h of [mixed, drill]) {
    const t = text(h);
    assert.doesNotMatch(t, /\bmeets?\b|\bpass(es|ed)?\b|\bgraduat(es|ed) to\b/i, "the draft gate is never worded as met");
    assert.doesNotMatch(t, /ticket/i);
    assert.equal(PRICE_LIKE.exec(t), null, `price-like: ${PRICE_LIKE.exec(t)?.[0]}`);
    assert.match(t, /not decided yet/);
    assert.match(h, /id="pm-shadow"/);
    // A key appears only after "row ", in the opened position (under its row on a phone, beside the list from lg); the
    // list labels rows by side, status and time.
    const keys = [...t.matchAll(/(\w+ )?\bp\d+\b/g)];
    assert.ok(keys.length >= 1 && keys.length <= 2);
    for (const k of keys) assert.equal(k[1], "row ", `"${k[0]}"`);
  }
  // The newest closed position opens by default; an open one shows its running stop in R.
  assert.match(text(mixed), /row p118/);
  assert.match(text(mixed), /Omega closed \(bar 24\)/);
  assert.match(text(drill), /row p121/);
  assert.match(text(drill), /running, bar 14 · trail_stop, stop at \+0\.70R/);
  // Green and red stay for bull and bear: the ΔR bars use the ok and fault fills, the sides ▲ and ▼.
  assert.doesNotMatch(mixed, /bg-bull|bg-bear/);
  for (const m of mixed.matchAll(/text-(bull|bear)[^>]*>([^<]*)</g)) assert.match(m[2], m[1] === "bull" ? /^▲/ : /^▼/, `text-${m[1]} only on a side: "${m[2]}"`);
  assert.match(mixed, /bg-ok-fill\/80/, "trail, inside the draft thresholds, has a cyan bar");
  assert.doesNotMatch(mixed, /rounded-\[2px\] bg-fault-fill/, "no family with enough rows is worse than Omega in the mixed seed");
  // A family with enough rows and a negative mean: a red bar and a fault gate word.
  const worse = structuredClone(MIXED);
  worse.families.tp_extend.mean_delta_r = -0.12;
  worse.gate.families.tp_extend.mean_delta_r = -0.12;
  const wh = await html(worse);
  assert.match(wh, /rounded-\[2px\] bg-fault-fill\/80/);
  assert.match(text(wh), /outside: mean ΔR ≤ 0, sign p ≥ 0.05, drawdown 1.33R > 1R/);
  assert.match(text(mixed), /▲ long/);
  assert.match(text(mixed), /▼ short/);
});

test("PS6 the off, no-bars, failed and unread states", { skip: NO_UI_DEPS }, async () => {
  const off = text(await html(OFF));
  assert.match(off, /Shadow off/);
  assert.match(off, /pm_shadow · off/);
  assert.doesNotMatch(off, /draft gate|Positions/);
  const noBars = await html(NO_BARS);
  assert.match(text(noBars), /Last run found no broker bars, so nothing was replayed \(broker corpus stale over 10 min/);
  assert.match(noBars, /text-late/);
  const failed = await html({ ...MIXED, last_run: { status: "failed", reason: "error", at: MIXED.last_run.at } });
  assert.match(text(failed), /Last run failed and recorded nothing\./);
  assert.match(failed, /text-fault/);
  assert.doesNotMatch(text(await html(MIXED)), /Last run /);
  assert.match(text(await html(undefined)), /PM shadow unread/);
  assert.match(text(await html(undefined, { error: "502 proxy_failed" })), /GET \/api\/algo-labs · 502 proxy_failed/);
  // Collecting: every gate bar grey, the note shown.
  const col = text(await html(COLLECTING));
  assert.match(col, /Collecting: no family has 30 positions where it acted yet/);
});

test("PS7 Algo Labs mounts the section in place of the old table; no POST anywhere in it", () => {
  const page = read("workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx");
  assert.match(page, /import \{ (?:PM_SHADOW_ANCHOR, )?PmShadowSection \} from "\.\.\/components\/PmShadowSection";/);
  assert.match(page, /<PmShadowSection d=\{data\?\.pm_shadow\} \/>/);
  assert.doesNotMatch(page, /Omega PM Shadow · Algo Labs rules/);
  for (const f of ["components/PmShadowSection.tsx", "lib/pmShadow.ts"]) {
    const s = read(`workers/xauusd-nexus-dashboard/ui/src/${f}`);
    assert.doesNotMatch(s, /fetch\(|method:\s*"POST"|apiPost|usePost/, `${f}: read only`);
    assert.doesNotMatch(s, /bg-bull|bg-bear|fill-bull|fill-bear/, `${f}: green and red only for the bull and bear sides`);
  }
});
