// The Nexus Harmonics page (issue 710, PR 776, and the orchestrator's validation of it): its route (Intelligence ›
// Harmonics, directly after Chart patterns), its read (GET /api/harmonics from HARMONICS_READS), its fixtures
// (test/fixtures/nexus-harmonics/*.json, the seed's real GET /api/harmonics answers: test/support/nexus-harmonics-seed.mjs),
// and the pure view over each state (record with patterns, empty, off, INTEL_VIEWS off, a failed first read): the ratios
// Cypher and Shark are judged on (XC/XA, CD/XC), the active count without INVALIDATED and EXPIRED patterns, the detector's
// own invalidation level (D beyond X too), and the confirmation marker on the bar that confirmed the reversal.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { HARMONIC_PROFILES, HARMONIC_VIEW_BARS, detectHarmonicPatterns, harmonicInvalidation } from "../src/harmonic-patterns.mjs";
import { HARMONICS_CHARTS, enrichPatternPivots } from "../src/harmonics-view.mjs";
import { ERROR_BODY, FILES, INTEL_OFF_BODY, NOW, seedHarmonics, seedSeries } from "./support/nexus-harmonics-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-harmonics/${f}`));
const RECORD = fixture("harmonics.json"), EMPTY = fixture("harmonics-empty.json"), OFF = fixture("harmonics-off.json");
const INTEL_OFF = fixture("harmonics-intel-off.json"), ERROR = fixture("harmonics-error.json");
const TFS = ["15", "60", "240", "D"];
const DEAD = ["INVALIDATED", "EXPIRED"];
/** Every chart the page draws: 1m and 5m (their own windows, owner 2026-12-02) before the four of TFS. */
const CHART_TFS = ["1", "5", ...TFS];
const all = (d) => CHART_TFS.flatMap((tf) => (d.charts?.[tf]?.patterns ?? []).map((p) => ({ tf, p })));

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
        'export * from "./src/pages/Harmonics";',
        'export { HARMONICS_READS, allowedPaths, price } from "./src/lib/intel";',
        'export { render, VIEWS, HARMONICS_1H, HARMONICS_4H } from "./scripts/render-entry";'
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
  return u.render(({ d: body }) => u.HarmonicsView({ d: body, ...props }), d);
}
const clean = (html) => assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);
/** The page's text, one text node per line (the tags removed, entities decoded). */
const textOf = (html) => html.replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").split("\n").map((t) => t.trim()).filter(Boolean);
/** The ratio table's rows, as [leg, actual, range, ideal]. */
const tableOf = (html) => [...html.matchAll(/<tr><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><\/tr>/g)].map((m) => m.slice(1, 5));
const poll = (over) => ({ data: null, error: null, loading: false, refresh: () => {}, lastOk: null, lastFail: 1, failures: 1, stale: false, intervalMs: 120_000, ...over });

test("HP1 the fixtures are the seed's answers, byte for byte, and cover every state the page draws", async () => {
  const seed = await seedHarmonics();
  for (const [name, key] of Object.entries(FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-harmonics-seed.mjs --write\``);
  assert.deepEqual([INTEL_OFF, ERROR], [INTEL_OFF_BODY, ERROR_BODY]);
  assert.equal(RECORD.mode, "record");
  assert.equal(RECORD.generated_at, new Date(NOW).toISOString());
  for (const tf of TFS) assert.equal(RECORD.charts[tf].ohlcv.length, HARMONIC_VIEW_BARS, `${tf}: 160 closed bars, the open one left out`);
  const ps = all(RECORD).map((x) => x.p);
  const has = (f, why) => assert.ok(ps.some(f), why);
  has((p) => ["gartley", "bat"].includes(p.pattern), "a Gartley or Bat");
  has((p) => ["cypher", "shark"].includes(p.pattern) && p.state === "REVERSAL_CONFIRMED", "a confirmed Cypher or Shark");
  has((p) => HARMONIC_PROFILES[p.pattern].d_beyond_x && p.state === "REVERSAL_CONFIRMED", "a confirmed D-beyond-X profile");
  has((p) => p.state === "INVALIDATED", "an INVALIDATED pattern");
  has((p) => p.state === "EXPIRED", "an EXPIRED pattern");
  has((p) => p.state === "REVERSAL_CONFIRMED" && p.confirmation.idx > p.pivots.D.idx, "a confirmation bar after D");
  has((p) => p.prz.disjoint_projections === true, "a disjoint PRZ");
  assert.equal(EMPTY.mode, "record");
  for (const tf of TFS) assert.deepEqual([EMPTY.charts[tf].ohlcv, EMPTY.charts[tf].patterns], [[], []]);
  assert.deepEqual(OFF.charts, {});
  assert.equal(OFF.mode, "off");
});

test("HP2 NAV and PAGES: Harmonics at /#/harmonics directly after Chart patterns; one GET read from HARMONICS_READS", { skip: NO_UI_DEPS }, async () => {
  const shell = src("components/AppShell.tsx");
  const intel = shell.slice(shell.indexOf('{ title: "Technical"'), shell.indexOf('{ title: "Intelligence"'));
  const labels = [...intel.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(labels[labels.indexOf("Chart Patterns") + 1], "Harmonics");
  assert.match(intel, /\{ label: "Harmonics", href: "\/#\/harmonics", key: "harmonics", icon: Triangle \}/);
  assert.match(src("App.tsx"), /harmonics: Harmonics/);
  const u = await ui();
  assert.deepEqual(u.allowedPaths(u.HARMONICS_READS), ["/api/harmonics"]);
  assert.equal(u.HARMONICS_READS.harmonics.everyMs, 120_000);
  assert.doesNotMatch(src("pages/Harmonics.tsx"), /method:\s*"(POST|PUT|DELETE)"|fetch\(/, "read-only: the shared GET only");
});

test("HP3 Cypher and Shark show XC/XA and CD/XC with their actual ratio and ideal; CD/BC is the detector's measure", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const cBeyond = all(RECORD).map((x) => x.p).filter((p) => HARMONIC_PROFILES[p.pattern].c_beyond_a);
  assert.ok(cBeyond.length >= 2);
  for (const p of cBeyond) {
    const prof = HARMONIC_PROFILES[p.pattern];
    assert.deepEqual([p.profile_ideals.xc_xa, p.profile_ideals.xc_ideal, p.profile_ideals.cd_xc, p.profile_ideals.cd_xc_ideal], [prof.xc_xa, prof.xc_ideal, prof.cd_xc, prof.cd_xc_ideal]);
    const rows = Object.fromEntries(u.ratioRows(p).map((r) => [r.leg, r]));
    assert.deepEqual(Object.keys(rows), ["AB / XA", "BC / AB", "XC / XA", "CD / XC", "CD / BC"], "no AD/XA row: the detector does not judge it");
    assert.deepEqual([rows["XC / XA"].actual, rows["XC / XA"].ideal], [p.ratios.xc_xa.toFixed(3), prof.xc_ideal.toFixed(3)]);
    assert.equal(rows["CD / XC"].ideal, prof.cd_xc_ideal.toFixed(3));
    if (p.pivots.D.price == null) assert.deepEqual([rows["CD / XC"].actual, rows["CD / BC"].actual], ["—", "—"], "before D: no measured D leg");
    else assert.deepEqual([rows["CD / XC"].actual, rows["CD / BC"].actual], [p.ratios.cd_xc.toFixed(3), p.ratios.cd_bc.toFixed(3)]);
  }
  // the 1H chart alone opens on its confirmed Cypher: the table as rendered
  const html = await page(u.HARMONICS_1H);
  clean(html);
  const cypher = RECORD.charts["60"].patterns[0];
  assert.equal(cypher.pattern, "cypher");
  const table = tableOf(html);
  assert.deepEqual(table.map((r) => r[0]), ["AB / XA", "BC / AB", "XC / XA", "CD / XC", "CD / BC"]);
  assert.deepEqual(table[2], ["XC / XA", cypher.ratios.xc_xa.toFixed(3), "1.130–1.464", "1.272"]);
  assert.deepEqual(table[3], ["CD / XC", cypher.ratios.cd_xc.toFixed(3), "0.736–0.836", "0.786"]);
  assert.deepEqual(table[4], ["CD / BC", cypher.ratios.cd_bc.toFixed(3), "1.130–2.618", "Projection leg"]);
  assert.notEqual(cypher.ratios.cd_xc, cypher.ratios.ad_xa);
  // Gartley keeps AD/XA, and BC/AB's ideal is the one the geometry score uses (0.618)
  const gartley = RECORD.charts["15"].patterns.find((p) => p.pattern === "gartley");
  assert.deepEqual(u.ratioRows(gartley).map((r) => r.leg), ["AB / XA", "BC / AB", "AD / XA", "CD / BC"]);
  assert.equal(u.ratioRows(gartley)[1].ideal, "0.618");
  // null-safe on an older payload (no xc ideals, no cd_bc): dashes, never NaN
  const legacy = { ...cypher, ratios: { ab_xa: 0.5, bc_ab: 1.5, ad_xa: 0.7 }, profile_ideals: { ab_xa: [0.352, 0.648], ab_ideal: 0.5, c_beyond_a: true } };
  for (const r of u.ratioRows(legacy)) assert.doesNotMatch(Object.values(r).join(" "), /NaN|undefined/);
});

test("HP4 the active count and the default tab leave INVALIDATED and EXPIRED patterns out", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const ps = all(RECORD);
  const live = ps.filter((x) => !DEAD.includes(x.p.state)).length;
  assert.ok(ps.length > live && live > 0, "the fixture has dead patterns to leave out");
  assert.equal(u.totalHarmonicCount(RECORD), live);
  const html = await page(RECORD);
  clean(html);
  assert.ok(textOf(html).includes(`${live} active patterns`));
  assert.equal(u.defaultHarmonicTf(RECORD), "15");
  // a chart with only dead patterns is not the default: the first chart with a live one is
  const deadFirst = { ...RECORD, charts: { ...RECORD.charts, "15": { ...RECORD.charts["15"], patterns: RECORD.charts["15"].patterns.filter((p) => DEAD.includes(p.state)) } } };
  assert.ok(deadFirst.charts["15"].patterns.length > 0);
  assert.equal(u.defaultHarmonicTf(deadFirst), "60");
  const onlyDaily = { ...RECORD, charts: { D: RECORD.charts.D } };
  assert.ok(onlyDaily.charts.D.patterns.every((p) => p.state === "EXPIRED"));
  assert.equal(u.totalHarmonicCount(onlyDaily), 0);
  assert.equal(u.defaultHarmonicTf(onlyDaily), "15");
  assert.ok(textOf(await page(onlyDaily)).includes("0 active patterns"));
  assert.equal(u.totalHarmonicCount(EMPTY), 0);
  assert.equal(u.totalHarmonicCount(null), 0);
});

test("HP5 the invalidation level is the detector's own rule (harmonicInvalidation): X ± 0.1 ATR, or the outer PRZ edge ± 0.25 ATR", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const series = seedSeries();
  let beyond = 0;
  for (const c of HARMONICS_CHARTS) {
    const bars = series[c.interval].candles.filter((x) => Date.parse(x.close_time) <= NOW).slice(-(c.bars ?? HARMONIC_VIEW_BARS));
    const det = detectHarmonicPatterns(bars, { timeframe: c.label });
    for (const p of RECORD.charts[c.tf].patterns) {
      const raw = det.patterns.find((q) => q.pattern === p.pattern && q.direction === p.direction && q.points.x_idx === p.points.x_idx && q.points.c_idx === p.points.c_idx);
      const prof = HARMONIC_PROFILES[p.pattern];
      const want = harmonicInvalidation(prof, p.direction, raw.points.X, raw.prz, det.atr);
      assert.equal(p.invalidation.d_beyond_x, prof.d_beyond_x);
      assert.equal(p.invalidation.basis, prof.d_beyond_x ? "outer_prz" : "x");
      assert.equal(p.invalidation.atr_buffer, prof.d_beyond_x ? 0.25 : 0.1);
      assert.ok(typeof p.invalidation.level === "number", `${c.tf} ${p.pattern}: a level, never null`);
      assert.ok(Math.abs(p.invalidation.level - want.level) < 0.011, `${c.tf} ${p.pattern}: ${p.invalidation.level} vs ${want.level}`);
      if (prof.d_beyond_x) {
        beyond += 1;
        const edge = p.direction > 0 ? p.prz.prz_low - 0.25 * det.atr : p.prz.prz_high + 0.25 * det.atr;
        assert.ok(Math.abs(p.invalidation.level - edge) < 0.011, "the outer PRZ edge ± 0.25 ATR");
      }
    }
  }
  assert.ok(beyond >= 3);
  // the INVALIDATED Bat: its breaching close is beyond the level the page shows
  const bat = RECORD.charts["15"].patterns.find((p) => p.state === "INVALIDATED");
  const after = RECORD.charts["15"].ohlcv.slice(bat.pivots.C.idx + 1);
  assert.ok(after.some((b) => (bat.direction > 0 ? b.close < bat.invalidation.level : b.close > bat.invalidation.level)));
  // the page: the Butterfly's level and the rule in words, and its PRZ invalidation line on the chart
  const fly = RECORD.charts["240"].patterns[0];
  assert.equal(fly.pattern, "butterfly");
  // PR-H6: the Butterfly touched T1, so it is listed under "Target reached"
  const html = await page(u.HARMONICS_4H, { initialBucket: "reached" });
  clean(html);
  const text = textOf(html);
  assert.ok(text.includes(u.price(fly.invalidation.level)));
  assert.ok(text.includes("A close below the PRZ low − 0.25 ATR (D beyond X allowed)"));
  assert.equal(u.invalidationRule(fly.invalidation, -1), "A close above the PRZ high + 0.25 ATR (D beyond X allowed)");
  assert.equal(u.invalidationRule({ basis: "x", atr_buffer: 0.1 }, -1), "A close above X + 0.10 ATR");
  assert.equal(u.invalidationRule({ basis: "x", atr_buffer: 0.1 }, 1), "A close below X − 0.10 ATR");
  assert.equal(u.invalidationRule({ d_beyond_x: true, level: null }, 1), null, "an older payload: no rule invented");
  assert.doesNotMatch(html, /D beyond X allowed<\/span><\/div>/, "no longer a note in place of the level");
  const lines = u.buildHarmonicOverlays(fly, RECORD.charts["240"].ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))).lines;
  assert.ok(lines.some((l) => l.label === `PRZ inv ${u.price(fly.invalidation.level)}` && l.p0 === fly.invalidation.level));
  // one rule: the detector breaches on harmonicInvalidation, and neither the detector nor the view repeats its buffers
  const det = read("src/harmonic-patterns.mjs"), view = read("src/harmonics-view.mjs");
  assert.match(det, /const inv = harmonicInvalidation\(profile, dir, X\.p, prz, a\);/);
  assert.match(det, /const breached = dir > 0 \? closeP < inv\.level : closeP > inv\.level;/);
  assert.doesNotMatch(det, /0\.25 \* a|0\.1 \* a\b/);
  assert.doesNotMatch(view, /0\.25|0\.1\b|prz_low -|prz_high \+/);
});

test("HP6 D and the confirmation are the detector's bars: the marker sits on the confirmation bar, never on D; none without one", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const confirmed = all(RECORD).map((x) => x).filter((x) => x.p.state === "REVERSAL_CONFIRMED");
  assert.ok(confirmed.length >= 3);
  for (const { tf, p } of confirmed) {
    const ohlcv = RECORD.charts[tf].ohlcv;
    assert.equal(p.pivots.D.idx, p.points.d_idx);
    assert.equal(p.confirmation.idx, p.confirmation_index);
    assert.equal(p.pivots.D.time, ohlcv[p.points.d_idx].time);
    assert.equal(p.confirmation.time, ohlcv[p.confirmation_index].time);
    assert.ok(p.confirmation.idx > p.pivots.D.idx, `${tf} ${p.pattern}: the reversal confirms after D`);
    const bars = ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
    const { markers } = u.buildHarmonicOverlays(p, bars);
    const circles = markers.filter((m) => m.shape === "circle");
    assert.deepEqual(circles.map((m) => m.time), [p.confirmation.time], "one confirmation marker, on the confirmation bar");
    assert.ok(markers.some((m) => m.time === p.pivots.D.time && !m.shape), "D keeps its plain pivot marker");
    assert.deepEqual(markers.map((m) => m.time), [...markers.map((m) => m.time)].sort((a, b) => a - b), "markers in time order");
    // an older payload without the confirmation bar: no marker rather than a guess
    const { confirmation, ...old } = p;
    assert.equal(u.buildHarmonicOverlays(old, bars).markers.filter((m) => m.shape === "circle").length, 0);
  }
  // a live pattern without D or confirmation: null indexes and times
  const projected = all(RECORD).map((x) => x.p).find((p) => p.state === "PRZ_PROJECTED");
  assert.deepEqual([projected.pivots.D.idx, projected.pivots.D.time, projected.confirmation.idx, projected.confirmation.time], [null, null, null, null]);
  // an older detector without d_idx / confirmation_index: no D bar, no confirmation bar (the price guess is gone)
  const ohlcv = RECORD.charts["60"].ohlcv;
  const raw = { ...RECORD.charts["60"].patterns[0] };
  const { d_idx, ...points } = raw.points;
  const legacy = enrichPatternPivots({ ...raw, points, confirmation_index: undefined }, ohlcv);
  assert.deepEqual([legacy.pivots.D.idx, legacy.pivots.D.time, legacy.confirmation.idx, legacy.confirmation.time], [null, null, null, null]);
  assert.equal(typeof legacy.pivots.D.price, "number");
  assert.doesNotMatch(read("src/harmonics-view.mjs"), /findDPivotIndex/);
  assert.doesNotMatch(src("pages/Harmonics.tsx"), /findDPivotIndex/);
  clean(await page({ ...RECORD, charts: { "60": { ...RECORD.charts["60"], patterns: [legacy] } } }));
});

test("HP7 SSR states are null-safe: record, empty, off, INTEL_VIEWS off, and a failed first read shows the poll error", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const rec = await page(RECORD);
  clean(rec);
  assert.ok(textOf(rec).includes("HARMONIC_PATTERNS_MODE · record"));
  assert.ok(textOf(rec).includes("Gartley"));
  const empty = await page(EMPTY);
  clean(empty);
  assert.ok(textOf(empty).includes("No qualifying XABCD pattern in the last 160 closed 15m bars."));
  assert.ok(textOf(empty).includes("0 active patterns"));
  const off = await page(OFF);
  clean(off);
  assert.ok(textOf(off).includes("Harmonic detection is off"));
  assert.ok(textOf(off).includes("Harmonics off"));
  const intelOff = await page(INTEL_OFF);
  clean(intelOff);
  assert.ok(textOf(intelOff).includes("intel_views_off"));
  for (const d of [null, {}, { status: "ok" }, { ...RECORD, charts: null }, { ...RECORD, charts: { "15": { patterns: [null, {}] } } }]) clean(await page(d));
  // the stale mark dims the overlays, as before
  clean(await page(RECORD, { mark: { show: true, dim: true, suffix: " · stale 7m", note: null } }));
  // a failed first read (Codex on the #785 review, as Structure and AMD): the unread view, PollBody's error and Retry now
  const pg = src("pages/Harmonics.tsx");
  assert.match(pg, /if \(harmonics\.data == null\) return HarmonicsUnread\(\{ poll: harmonics, switches \}\);/);
  assert.doesNotMatch(pg, /harmonics\.data \?\? harmonics\.error/);
  const err = u.render(() => u.HarmonicsUnread({ poll: poll({ error: "/api/harmonics 500 harmonics_unavailable" }) }), null);
  clean(err);
  assert.ok(err.includes("/api/harmonics 500 harmonics_unavailable") && /Retry now/.test(err));
  assert.doesNotMatch(err, /No harmonic patterns view yet/);
  const views = u.VIEWS.map((v) => v.name);
  for (const n of ["HarmonicsView", "HarmonicsViewCypher", "HarmonicsViewDBeyondX", "HarmonicsViewEmpty", "HarmonicsViewModeOff", "HarmonicsViewIntelOff", "HarmonicsUnread500"]) assert.ok(views.includes(n), `render-check has ${n}`);
});

test("HP8 the disjoint note states the detector's rule (computePrz), with no issue number in the text", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const cypher = RECORD.charts["60"].patterns[0], fly = RECORD.charts["240"].patterns[0];
  assert.ok(cypher.prz.disjoint_projections && fly.prz.disjoint_projections);
  assert.equal(u.disjointNote(cypher), "Disjoint projections: fewer than two of the BC and ABCD projections of D fall within tolerance (the larger of 0.5 ATR and 5% of XA) of the CD/XC band, or one of them lies beyond X. The PRZ is that band, widened only by the projections within tolerance; the gap to a farther projection is not PRZ. The geometry score carries a 0.15 penalty.");
  assert.match(u.disjointNote(fly), /of the AD\/XA band\. The PRZ/, "D beyond X: no clause about X");
  assert.equal(u.disjointNote(RECORD.charts["15"].patterns.find((p) => p.pattern === "gartley")), null);
  const det = read("src/harmonic-patterns.mjs");
  assert.match(det, /const tol = Math\.max\(isNum\(atr\) && atr > 0 \? 0\.5 \* atr : 0, 0\.05 \* xa\);/);
  assert.match(det, /const disjoint = confluent\.length < 2 \|\| beyondInvalid \|\| \(przLow > przHigh\);/);
  assert.match(det, /- \(prz\.disjoint_projections \? 0\.15 : 0\)/);
  assert.doesNotMatch(src("pages/Harmonics.tsx"), /#723|widest cluster/);
});

test("HP9 a dead pattern is never the default #1: live first, INVALIDATED and EXPIRED on their own list (PR-H6)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // the view's own order: the detector ranks every live pattern before the dead ones, and marks each `live`
  for (const { p } of all(RECORD)) assert.equal(p.live, !DEAD.includes(p.state));
  for (const tf of TFS) {
    const flags = RECORD.charts[tf].patterns.map((p) => (DEAD.includes(p.state) ? 1 : 0));
    assert.deepEqual(flags, [...flags].sort((x, y) => x - y), `${tf}: live before dead`);
  }
  const ps15 = RECORD.charts["15"].patterns;
  const dead15 = ps15.filter((p) => DEAD.includes(p.state));
  assert.ok(dead15.length > 0 && dead15.length < ps15.length, "the 15m chart has live and dead patterns");
  assert.ok(dead15.some((p) => ps15.some((q) => !DEAD.includes(q.state) && q.geometry_score < p.geometry_score)), "a dead pattern outscores a live one");
  // the helpers: hidden by default, listed after every live one when shown, whatever order the payload has
  const reversed = [...ps15].reverse();
  assert.ok(DEAD.includes(reversed[0].state));
  assert.ok(u.visiblePatterns(reversed).every((p) => !DEAD.includes(p.state)));
  assert.equal(u.visiblePatterns(reversed).length, ps15.length - dead15.length);
  const shown = u.visiblePatterns(reversed, true);
  assert.equal(shown.length, ps15.length);
  assert.ok(!DEAD.includes(shown[0].state));
  assert.deepEqual(shown.slice(-dead15.length).map((p) => p.state), [...dead15].reverse().map((p) => p.state));
  assert.equal(u.deadPatternCount(ps15), dead15.length);
  assert.deepEqual([u.visiblePatterns(null), u.deadPatternCount(undefined)], [[], 0]);
  // the page (PR-H6): the three lists with their counts, Live open by default, no dead chip, the selected (#1) one live
  const html = await page(RECORD);
  clean(html);
  const text = textOf(html);
  const c15 = u.bucketCounts(ps15);
  assert.ok(text.includes(`Invalidated / expired (${dead15.length})`), "the dead list");
  assert.ok(text.includes(`Live (${c15.live})`) && text.includes(`Target reached (${c15.reached})`));
  assert.ok(html.includes('aria-pressed="true"') && html.includes('aria-pressed="false"'));
  assert.ok(text.includes(`15m (${c15.live})`), "the tab counts the listed patterns");
  for (const s of DEAD) assert.ok(!text.includes(s), `${s} is not shown by default`);
  // a payload with the dead pattern first (an older detector's order) still opens on a live one
  const deadFirst = { ...RECORD, charts: { ...RECORD.charts, "15": { ...RECORD.charts["15"], patterns: reversed } } };
  const t2 = textOf(await page(deadFirst));
  for (const s of DEAD) assert.ok(!t2.includes(s));
  assert.ok(t2.includes(reversed.find((p) => !DEAD.includes(p.state) && p.progress === "none").state));
  // a chart with only dead patterns says so on Live, and lists them on its own list
  const onlyDead = { ...RECORD, charts: { "15": { ...RECORD.charts["15"], patterns: dead15 } } };
  const t3 = textOf(await page(onlyDead));
  assert.ok(t3.includes(`No live XABCD pattern in the last 160 closed 15m bars (0 target reached, ${dead15.length} invalidated or expired).`));
  for (const s of DEAD) assert.ok(!t3.includes(s));
  const t4 = textOf(await page(onlyDead, { initialBucket: "ended" }));
  for (const p of dead15) assert.ok(t4.includes(p.state));
});

test("HP12 PR-H6 the three lists: live (active, no target yet), target reached (T1 or T2, newest first), invalidated / expired; each pattern in one", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.HARMONIC_BUCKETS, ["live", "reached", "ended"]);
  const P = (state, progress, t1 = null, t2 = null, tag = state) => ({ state, progress, tag, targets: { t1_reached: { idx: t1 ? 1 : null, time: t1 }, t2_reached: { idx: t2 ? 1 : null, time: t2 } } });
  const ps = [
    P("REVERSAL_CONFIRMED", "none", null, null, "conf-fit"),
    P("PRZ_PROJECTED", "none", null, null, "prov"),
    P("D_IN_PRZ", "none", null, null, "dinprz"),
    P("REVERSAL_CONFIRMED", "t1_reached", 1000, null, "t1-old"),
    P("REVERSAL_CONFIRMED", "t2_reached", 1500, 3000, "t2-new"),
    P("INVALIDATED", "t1_reached", 2000, null, "t1-then-invalid"),
    P("INVALIDATED", "none", null, null, "dead"),
    P("EXPIRED", "none", null, null, "expired")
  ];
  assert.deepEqual(ps.map(u.harmonicBucket), ["live", "live", "live", "reached", "reached", "reached", "ended", "ended"]);
  assert.deepEqual(u.bucketCounts(ps), { live: 3, reached: 3, ended: 2 });
  // every pattern in exactly one list
  const listed = u.HARMONIC_BUCKETS.flatMap((b) => u.bucketPatterns(ps, b).map((p) => p.tag));
  assert.deepEqual([...listed].sort(), ps.map((p) => p.tag).sort());
  // live keeps the view's order (fit and provisional alike); reached is newest first by its furthest target
  assert.deepEqual(u.bucketPatterns(ps, "live").map((p) => p.tag), ["conf-fit", "prov", "dinprz"]);
  assert.deepEqual(u.bucketPatterns(ps, "reached").map((p) => p.tag), ["t2-new", "t1-then-invalid", "t1-old"]);
  assert.deepEqual(u.reachedTarget(ps[4]), { which: "t2", time: 3000 });
  assert.deepEqual(u.reachedTarget(ps[3]), { which: "t1", time: 1000 });
  assert.equal(u.reachedTarget(ps[0]), null);
  assert.equal(u.utcBarTime(Date.UTC(2026, 11, 3, 14, 5) / 1000), "03 Dec 14:05 UTC");
  assert.equal(u.utcBarTime(Date.UTC(2026, 11, 3) / 1000, true), "03 Dec");
  assert.deepEqual([u.bucketPatterns(null, "live"), u.bucketCounts(undefined)], [[], { live: 0, reached: 0, ended: 0 }]);
  // the seed: the 1m Gartley (T2) and the 4H Butterfly (T1) are listed as reached, never live
  for (const [tf, name] of [["1", "gartley"], ["240", "butterfly"]]) {
    const ps2 = RECORD.charts[tf].patterns;
    assert.ok(u.bucketPatterns(ps2, "reached").some((p) => p.pattern === name), `${tf} ${name}`);
    assert.ok(!u.bucketPatterns(ps2, "live").some((p) => p.pattern === name));
  }
  // the reached list on the page: which target and when
  const g1 = RECORD.charts["1"].patterns.find((p) => p.pattern === "gartley");
  const t = textOf(await page(RECORD, { initialTf: "1", initialBucket: "reached" }));
  assert.ok(t.includes(`T2 reached · ${u.utcBarTime(g1.targets.t2_reached.time)}`));
  // the default tab opens on a chart with a Live pattern: a 15m chart whose active patterns all reached a target is
  // skipped for a later chart with a live one (Codex review on #863)
  const reachedOnly = (tf) => ({ ...RECORD.charts[tf], patterns: RECORD.charts[tf].patterns.map((p) => ({ ...p, state: "REVERSAL_CONFIRMED", progress: "t1_reached" })) });
  const d2 = { ...RECORD, charts: { "15": reachedOnly("15"), "60": RECORD.charts["60"] } };
  assert.ok(u.bucketPatterns(d2.charts["60"].patterns, "live").length > 0);
  assert.equal(u.defaultHarmonicTf(d2), "60");
  assert.ok(textOf(await page(d2)).includes("XABCD Chart · 1H"));
  assert.equal(u.defaultHarmonicTf({ charts: { "15": reachedOnly("15") } }), "15", "no chart with a live pattern: 15m");
  // display only: the API, the CTA feed and the detector do not know the lists
  for (const f of ["src/harmonics-view.mjs", "src/public-harmonics.mjs", "src/harmonic-patterns.mjs"]) assert.doesNotMatch(read(f), /bucketPatterns|harmonicBucket|Target reached \(/, f);
});

test("HP10 1m and 5m: tabs first (1m, 5m, 15m, 1H, 4H, 1D), never the default tab, and an unread chart says why", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.HARMONIC_TF_KEYS], ["1", "5", "15", "60", "240", "D"]);
  assert.deepEqual(u.HARMONIC_TF_KEYS.map((k) => u.HARMONIC_TF_LABEL[k]), ["1m", "5m", "15m", "1H", "4H", "1D"]);
  const m1 = RECORD.charts["1"], m5 = RECORD.charts["5"];
  assert.deepEqual([m1.status, m1.ohlcv.length, m5.status, m5.reason], ["ok", 240, "unread", "stale"]);
  assert.ok(m1.patterns.some((p) => p.live), "the 1m chart has a live pattern");
  // the default tab still looks only at 15m, 1H, 4H and daily, even with a live 1m pattern
  assert.equal(u.defaultHarmonicTf(RECORD), "15");
  assert.equal(u.defaultHarmonicTf({ charts: { "1": m1 } }), "15");
  const html = await page(RECORD);
  clean(html);
  const text = textOf(html);
  const tabs = text.filter((t) => /^(1m|5m|15m|1H|4H|1D) \(/.test(t));
  assert.deepEqual(tabs.map((t) => t.split(" ")[0]), ["1m", "5m", "15m", "1H", "4H", "1D"]);
  // PR-H6: the tab counts the patterns of the open list (Live: active, no target reached yet)
  assert.ok(text.includes(`1m (${m1.patterns.filter((p) => p.live && p.progress === "none").length})`));
  assert.ok(text.includes("5m (unread)"));
  assert.ok(text.includes("XABCD Chart · 15m"), "opens on 15m");
  // the counted total includes the 1m chart's live patterns
  assert.equal(u.totalHarmonicCount(RECORD), all(RECORD).filter((x) => x.p.live).length);
  // the 1m tab: its own window and patterns
  const t1 = textOf(await page(RECORD, { initialTf: "1" }));
  assert.ok(t1.includes("XABCD Chart · 1m"));
  assert.ok(t1.includes(u.bucketPatterns(m1.patterns, "live")[0].name), "Live opens on the first active pattern with no target reached");
  // the 5m tab, unread: the reason in words, no pattern, no empty-success line
  const h5 = await page(RECORD, { initialTf: "5" });
  clean(h5);
  const t5 = textOf(h5);
  assert.ok(t5.includes(`5m unread: ${m5.reason_text}`), m5.reason_text);
  assert.ok(!t5.some((t) => /No qualifying XABCD pattern/.test(t)));
  assert.ok(u.isUnreadChart(m5) && !u.isUnreadChart(m1) && !u.isUnreadChart(null));
  // the empty view: 1m and 5m unread (no series), 15m to daily empty as before
  const te = textOf(await page(EMPTY, { initialTf: "1" }));
  assert.ok(te.includes("1m unread: No 1m broker series in the cache"));
  assert.deepEqual([EMPTY.charts["1"].reason, EMPTY.charts["5"].reason], ["no_series", "no_series"]);
});

test("HP11 PR-H1: the % is \"Geometry fit\" (not a confidence), provisional before D, and T1/T2 with the target progress", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.match(u.GEOMETRY_FIT_HINT, /not a confidence and not a win rate/);
  assert.match(u.TARGETS_HINT, /Untested on XAUUSD/);
  const g1 = RECORD.charts["1"].patterns.find((p) => p.pattern === "gartley");
  const fly = RECORD.charts["240"].patterns.find((p) => p.pattern === "butterfly");
  const proj = RECORD.charts["15"].patterns.find((p) => p.state === "PRZ_PROJECTED");
  const g15 = RECORD.charts["15"].patterns.find((p) => p.pattern === "gartley" && p.state === "REVERSAL_CONFIRMED");
  assert.deepEqual([g1.progress, fly.progress, g15.progress, proj.geometry_provisional], ["t2_reached", "t1_reached", "none", true]);
  // the pure helpers
  assert.deepEqual(u.progressBadge(g1), { label: "Target reached", tone: "ok" });
  assert.deepEqual(u.progressBadge(fly), { label: "Target 1 reached", tone: "shadow" });
  assert.equal(u.progressBadge(g15), null);
  assert.equal(u.isProvisional(proj), true);
  assert.equal(u.isProvisional(g15), false);
  assert.equal(u.geometryFitText(proj), `${Math.round(proj.geometry_score * 100)}% fit · prov.`);
  assert.equal(u.geometryFitText(g15), `${Math.round(g15.geometry_score * 100)}% fit`);
  assert.equal(u.targetLabel("t1", "AD"), "T1 · 0.382 A–D");
  assert.equal(u.targetLabel("t2", "CD"), "T2 · 0.618 C–D");
  // the 15m page (#1 the confirmed Gartley): "Geometry fit" with its hint, the chips' fit text, no old "Geometry score" label
  const h15 = await page(RECORD);
  clean(h15);
  const t15 = textOf(h15);
  assert.ok(t15.includes("Geometry fit"));
  assert.ok(!t15.includes("Geometry score"));
  assert.ok(!t15.includes("provisional: D not formed"), "D has formed on the selected Gartley");
  assert.ok(t15.includes(u.geometryFitText(proj)) && t15.includes(u.geometryFitText(g15)));
  assert.ok(h15.includes("not a confidence and not a win rate"), "the hint");
  // a projected pattern selected: provisional
  const projOnly = { ...RECORD, charts: { "15": { ...RECORD.charts["15"], patterns: [proj] } } };
  assert.ok(textOf(await page(projOnly)).includes("provisional: D not formed"));
  // the 1m page: the Gartley reached T2: "Target reached" on its chip and badge, T1/T2 prices and "reached"
  const h1 = await page(RECORD, { initialTf: "1", initialBucket: "reached" });
  clean(h1);
  const t1 = textOf(h1);
  // PR-H6: the chip says which target and when; the detail badge keeps "Target reached"
  assert.ok(t1.some((t) => /^T2 reached · \d{2} [A-Z][a-z]{2} \d{2}:\d{2} UTC$/.test(t)), "chip");
  assert.ok(t1.includes("Target reached"), "detail badge");
  assert.ok(t1.includes("T1 · 0.382 A–D") && t1.includes("T2 · 0.618 A–D"));
  assert.ok(t1.includes(u.price(g1.targets.t1)) && t1.includes(u.price(g1.targets.t2)));
  assert.equal(t1.filter((t) => t === "reached").length, 2);
  // a reached chip looks different from a merely confirmed one: green, selected or not; a confirmed one is not
  assert.match(h1, /border-ok-fill\/60 bg-ok-fill\/15 text-fg/, "the selected reached chip");
  assert.doesNotMatch(h15, /border-ok-fill\/(40|60) bg-ok-fill/, "the 15m Gartley is confirmed, not reached");
  // PR-H6: reached chips live on the "Target reached" list; two of them there, the second unselected
  const twoReached = { ...RECORD, charts: { "240": { ...RECORD.charts["240"], patterns: [fly, { ...fly, name: "Butterfly (copy)" }] } } };
  assert.match(await page(twoReached, { initialTf: "240", initialBucket: "reached" }), /border-ok-fill\/40 bg-ok-fill\/10/, "an unselected reached chip");
  // the 4H page: the Butterfly touched T1 only
  const t4 = textOf(await page(RECORD, { initialTf: "240", initialBucket: "reached" }));
  assert.ok(t4.includes("Target 1 reached"));
  assert.deepEqual([t4.filter((t) => t === "reached").length, t4.filter((t) => t === "not reached").length], [1, 1]);
  // the overlays: T1/T2 lines from D's bar, the reached one solid and ticked
  const bars1 = RECORD.charts["1"].ohlcv.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  const lines = u.buildHarmonicOverlays(g1, bars1).lines.filter((l) => /^T[12]/.test(l.label ?? ""));
  assert.deepEqual(lines.map((l) => [l.label, l.p0, l.from, l.dash]), [
    [`T1 ✓ ${u.price(g1.targets.t1)}`, g1.targets.t1, g1.pivots.D.time, undefined],
    [`T2 ✓ ${u.price(g1.targets.t2)}`, g1.targets.t2, g1.pivots.D.time, undefined]
  ]);
  const flyLines = u.buildHarmonicOverlays(fly, RECORD.charts["240"].ohlcv).lines.filter((l) => /^T[12]/.test(l.label ?? ""));
  assert.deepEqual(flyLines.map((l) => l.dash), [undefined, [2, 3]]);
  assert.equal(u.buildHarmonicOverlays(proj, RECORD.charts["15"].ohlcv).lines.filter((l) => /^T[12]/.test(l.label ?? "")).length, 0);
});
