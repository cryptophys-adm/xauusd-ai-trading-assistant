// PR-RFC2b (xauusd#798, the owner-ratified Addendum): the 1H, 4H and daily harmonic PRZ as Key Level Agent levels behind
// HARMONIC_PRZ_LEVEL_MODE (off | record | on; src/harmonic-prz-levels.mjs). These tests pin the switch and its FS1 row,
// the gate and the timeframes, the lifecycle roles (PRZ_PROJECTED a waypoint and a Caution, D_IN_PRZ and
// REVERSAL_CONFIRMED a key level only with microstructure, INVALIDATED and EXPIRED never), the microstructure fields read,
// "record" byte-equal to "off" on real fixtures (the frozen production capture and the Z0 decision: key levels, stance,
// trade, guardrails, EA signal, Omega's key levels), "on" applying it, the price-free telemetry, the Nexus fixtures (the
// seed's real answers) and the Decision audit panel, and the ENGINE hashes. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as se from "../src/strategy-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import {
  HARMONIC_PRZ_CHARTS, HARMONIC_PRZ_GATE, HARMONIC_PRZ_WEIGHT, HARMONIC_PRZ_PER_CHART, PRZ_CAUTION_ATR, SMC_CHOCH_MAX_BARS,
  harmonicPrzLevelMode, harmonicPrzGateFailures, harmonicPrzPlan, harmonicPrzScan, harmonicMicroOf, microConfirmation,
  chochPlusOf, harmonicPrzCautions
} from "../src/harmonic-prz-levels.mjs";
import { buildKeyLevels, buildKeyLevelsWithHarmonic, familyOf, TF_WEIGHT } from "../src/key-level-agent.mjs";
import { analyzeSmc } from "../src/smc-structure.mjs";
import { LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "../src/liquidity-lens.mjs";
import { FEATURE_SWITCHES, switchByKey, readSwitch, resolveEnvSwitch } from "../src/feature-switches.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { wranglerVars } from "./support/nexus-fs1-seed.mjs";
import { slimInputs } from "../src/strategy-inputs.mjs";
import { FILES, ON_MICRO, ON_SCAN, captureInputs, captureRun, seedHarmonicPrz, zoneRun } from "./support/nexus-harmonic-prz-seed.mjs";
import { NOW } from "./support/zone-types-fixture.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-harmonic-prz/${f}`));
const json = (v) => JSON.stringify(v);
const withoutPrz = (o) => { const { harmonic_prz: _h, ...rest } = o ?? {}; return rest; };
const ON = (over = {}) => ({ mode: "on", at: new Date(NOW).toISOString(), charts: ON_SCAN, micro: ON_MICRO, ...over });
const REC = (over = {}) => ON({ mode: "record", ...over });
/** No number of 100 or more anywhere in a value: a price never travels in the telemetry (ATR multiples, scores, counts only). */
const priceFree = (v) => assert.doesNotMatch(json(v), /(?<![\w.])\d{3,}(?:\.\d+)?(?![\w])/, "no price-like number");

test("HPZ-1 HARMONIC_PRZ_LEVEL_MODE: off (code default) | record | on; the FS1 row in plans after HARMONIC_PATTERNS_MODE; wrangler.jsonc record", () => {
  for (const [raw, want] of [[undefined, "off"], [null, "off"], ["", "off"], ["on", "on"], [" ON ", "on"], ["record", "record"], ["Record", "record"], ["off", "off"], ["signal", "off"], ["true", "off"], ["bogus", "off"]]) {
    assert.equal(harmonicPrzLevelMode(raw === undefined ? {} : { HARMONIC_PRZ_LEVEL_MODE: raw }), want, json(raw));
  }
  assert.equal(harmonicPrzLevelMode(undefined), "off");
  const e = switchByKey("HARMONIC_PRZ_LEVEL_MODE");
  assert.ok(e, "registered");
  const keys = FEATURE_SWITCHES.map((x) => x.key);
  assert.equal(keys.indexOf("HARMONIC_PRZ_LEVEL_MODE"), keys.indexOf("HARMONIC_PATTERNS_MODE") + 1);
  assert.deepEqual(
    [e.label, e.group, e.worker, e.write, [...e.values], e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.emergency_stop, e.read_only],
    ["Harmonic PRZ as key levels", "plans", "ai", "feature-switch", ["on", "record", "off"], "off", "record", false, false, false, false]
  );
  for (const raw of [undefined, null, "", "on", "ON", "record", " Record ", "off", "true", "signal", "bogus"]) {
    assert.equal(readSwitch(e, raw), harmonicPrzLevelMode(raw === undefined ? {} : { HARMONIC_PRZ_LEVEL_MODE: raw }), json(raw));
  }
  assert.equal(wranglerVars().HARMONIC_PRZ_LEVEL_MODE, "record", "deployed default: record");
  assert.deepEqual(resolveEnvSwitch(e, { env: wranglerVars() }), { value: "record", source: "config", set_by: null, set_at: null });
});

test("HPZ-2 the gate (geometry >= 0.70, disjoint === false, width <= 1.2 ATR) and the charts: 1H, 4H, daily; never 15m, 5m, 1m", () => {
  assert.deepEqual(HARMONIC_PRZ_CHARTS.map((c) => [c.tf, c.label, c.interval]), [["60", "1H", "1h"], ["240", "4H", "4h"], ["D", "1D", "1D"]]);
  assert.deepEqual({ ...HARMONIC_PRZ_GATE }, { geometry_min: 0.7, disjoint_projections: false, prz_width_atr_max: 1.2 });
  assert.equal(HARMONIC_PRZ_WEIGHT, 0.6);
  assert.equal(PRZ_CAUTION_ATR, 0.75);
  const ok = { geometry_score: 0.7, prz: { disjoint_projections: false, prz_width_atr: 1.2 } };
  assert.deepEqual(harmonicPrzGateFailures(ok), [], "the bounds pass");
  assert.deepEqual(harmonicPrzGateFailures({ ...ok, geometry_score: 0.6999 }), ["geometry"]);
  assert.deepEqual(harmonicPrzGateFailures({ ...ok, prz: { ...ok.prz, disjoint_projections: true } }), ["disjoint"]);
  assert.deepEqual(harmonicPrzGateFailures({ ...ok, prz: { ...ok.prz, disjoint_projections: null } }), ["disjoint"], "only false passes");
  assert.deepEqual(harmonicPrzGateFailures({ ...ok, prz: { ...ok.prz, prz_width_atr: 1.2001 } }), ["width"]);
  assert.deepEqual(harmonicPrzGateFailures({ ...ok, prz: { ...ok.prz, prz_width_atr: null } }), ["width"], "an unknown width fails");
  assert.deepEqual(harmonicPrzGateFailures(null), ["geometry", "disjoint", "width"]);
  // The scan reads only the three charts' keys; the plan reads only the three, whatever the inputs carry.
  const scan = harmonicPrzScan({ "15": [], "5": [], "1": [] }, { now: NOW });
  assert.deepEqual(Object.keys(scan), ["60", "240", "D"]);
  const plan = harmonicPrzPlan(ON(), { price: 4000 });
  assert.ok(plan.rows.every((r) => ["1H", "4H", "1D"].includes(r.tf)), "no 15m row");
  assert.equal(plan.counts.scanned, 5, "the 15m pattern is never scanned");
  assert.ok(!plan.levels.some((l) => l.price === 4001 || l.price === 4002 || l.price === 4001.5), "the 15m PRZ adds no level");
});

test("HPZ-3 the lifecycle: PRZ_PROJECTED a waypoint at the near edge and a Caution within 0.75 ATR; D_IN_PRZ / REVERSAL_CONFIRMED a key level only with microstructure; INVALIDATED and EXPIRED never", () => {
  const plan = harmonicPrzPlan(ON(), { price: 4000 });
  assert.deepEqual(plan.counts, { scanned: 5, rejected: 1, removed: 1, waypoint: 1, key_level: 1, held: 1, capped: 0 });
  // The 1H bullish Gartley REVERSAL_CONFIRMED, confirmed by GMI absorption: its PRZ low, mid and high.
  assert.deepEqual(plan.levels.filter((l) => l.role === "key_level").map((l) => [l.tf, l.price, l.label, l.weight]), [
    ["60", 3994.5, "bullish Gartley PRZ low", 0.6], ["60", 3996, "bullish Gartley PRZ mid", 0.6], ["60", 3997.5, "bullish Gartley PRZ high", 0.6]
  ]);
  // The 1H bearish Crab PRZ_PROJECTED above price: the waypoint at its near (low) edge, and a long runs into it.
  assert.deepEqual(plan.levels.filter((l) => l.role === "waypoint").map((l) => [l.tf, l.price, l.label]), [["60", 4004, "bearish Crab projected PRZ (target)"]]);
  assert.deepEqual(plan.cautions.map((c) => [c.side, c.tf, c.pattern, c.distance_to_prz_atr]), [["long", "1H", "crab", 0.5]]);
  assert.equal(plan.cautions[0].text, "a projected bearish Crab PRZ on the 1H chart lies 0.5 ATR away: a long runs into its reversal zone");
  const role = (p) => plan.rows.find((r) => r.pattern === p).role;
  assert.equal(role("bat"), "held", "the 4H bearish Bat D_IN_PRZ: no bearish microstructure, no level");
  assert.equal(role("shark"), "removed", "the daily Shark INVALIDATED: never a level");
  assert.equal(role("cypher"), "rejected");
  assert.deepEqual(plan.rows.find((r) => r.pattern === "cypher").failed, ["width"]);
  // A bullish micro never confirms a bearish PRZ, and vice versa; each reading confirms on its own.
  assert.deepEqual(microConfirmation(1, { gmi_absorption: 1, lens_b_sweep: -1, smc_choch_plus: 1 }), ["gmi_absorption", "smc_choch_plus"]);
  assert.deepEqual(microConfirmation(-1, { gmi_absorption: 1, lens_b_sweep: -1, smc_choch_plus: 1 }), ["lens_b_sweep"]);
  assert.deepEqual(microConfirmation(0, { gmi_absorption: 1 }), []);
  for (const micro of [{ gmi_absorption: 0, lens_b_sweep: 0, smc_choch_plus: 0 }, { gmi_absorption: -1, lens_b_sweep: -1, smc_choch_plus: -1 }]) {
    const p = harmonicPrzPlan(ON({ micro }), { price: 4000 });
    assert.equal(p.rows.find((r) => r.pattern === "gartley").role, "held", json(micro));
    assert.ok(!p.levels.some((l) => l.role === "key_level" && l.label.startsWith("bullish")), "no bullish reaction level without bullish microstructure");
  }
  const bear = harmonicPrzPlan(ON({ micro: { gmi_absorption: 0, lens_b_sweep: -1, smc_choch_plus: 0 } }), { price: 4000 });
  assert.equal(bear.rows.find((r) => r.pattern === "bat").role, "key_level", "a buy-side sweep confirms the bearish Bat");
  // EXPIRED and INVALIDATED: removed whatever the state was before, never a level nor a Caution.
  for (const state of ["EXPIRED", "INVALIDATED"]) {
    const charts = { "60": { patterns: ON_SCAN["60"].patterns.map((p) => ({ ...p, state })) } };
    const p = harmonicPrzPlan(ON({ charts }), { price: 4000 });
    assert.deepEqual([p.levels, p.cautions, p.counts.removed], [[], [], 2], state);
  }
  // The Caution only under 0.75 ATR, only for a gated PRZ_PROJECTED.
  const far = harmonicPrzPlan(ON({ charts: { "60": { patterns: [{ ...ON_SCAN["60"].patterns[1], distance_to_prz_atr: 0.75 }] } } }), { price: 4000 });
  assert.deepEqual(far.cautions, []);
  // The cap per chart and role (the detector's order).
  const many = Array.from({ length: 4 }, (_, i) => ({ ...ON_SCAN["60"].patterns[1], prz: { ...ON_SCAN["60"].patterns[1].prz, prz_low: 4004 + i, prz_high: 4006 + i } }));
  const capped = harmonicPrzPlan(ON({ charts: { "60": { patterns: many } } }), { price: 4000 });
  assert.deepEqual([capped.counts.waypoint, capped.counts.capped, HARMONIC_PRZ_PER_CHART], [2, 2, 2]);
  assert.equal(capped.cautions.length, 1, "one Caution per side and chart");
  // Off and absent: no plan.
  assert.equal(harmonicPrzPlan(null), null);
  assert.equal(harmonicPrzPlan({ ...ON(), mode: "off" }), null);
});

/** Feed 15m candles from closes (each bar opens at the previous close; 0.5 wicks). */
const m15 = (closes, t0 = Date.parse("2026-12-01T00:00:00Z")) => closes.map((c, i) => {
  const o = i ? closes[i - 1] : c;
  return { open_time: new Date(t0 + i * 900_000).toISOString(), close_time: new Date(t0 + (i + 1) * 900_000).toISOString(), open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c };
});
const legs = (spec, start = 4100) => { const out = []; let p = start; for (const [d, n] of spec) for (let i = 0; i < n; i += 1) { p += d / n; out.push(p); } return out; };
/** A down trend whose last low holds above the one before (it failed to continue), then a break above the last high: CHoCH+ up. */
const CHOCH_UP = legs([[-20, 5], [10, 4], [-25, 5], [12, 4], [-30, 5], [14, 4], [-10, 4], [30, 5]]);

test("HPZ-4 the microstructure fields: the 15m HUD's footprint_status (fabio_amt, else aegis_footprint), lens B's fresh reclaimed sweep, the 15m CHoCH+", () => {
  const at = Date.parse("2026-12-01T12:00:00Z");
  const hud = (id, status) => ({ huds: { [id]: { fields: { footprint_status: status } } } });
  for (const [s, want] of [["BULL ABSORPTION", 1], ["BUY WALL LIMIT", 1], ["BULL SQUEEZE", 1], ["BEAR ABSORPTION", -1], ["SELL WALL LIMIT", -1], ["BEAR SQUEEZE", -1], ["BULLISH CVD DIV", 0], ["NEUTRAL", 0]]) {
    assert.equal(harmonicMicroOf({ m15Snapshot: hud("fabio_amt", s), now: at }).gmi_absorption, want, `fabio_amt ${s}`);
    assert.equal(harmonicMicroOf({ m15Snapshot: hud("aegis_footprint", s), now: at }).gmi_absorption, want, `aegis_footprint ${s}`);
  }
  const lens = (over = {}, sweep = {}) => ({ at_ms: at - 60_000, facts: { sweep: { reclaimed: true, side: "sell_side", age_min: 5, ...sweep } }, ...over });
  assert.equal(harmonicMicroOf({ liquidityState: lens(), now: at }).lens_b_sweep, 1, "a reclaimed sell-side sweep: bullish");
  assert.equal(harmonicMicroOf({ liquidityState: lens({}, { side: "buy_side" }), now: at }).lens_b_sweep, -1);
  assert.equal(harmonicMicroOf({ liquidityState: lens({}, { reclaimed: false }), now: at }).lens_b_sweep, 0, "unreclaimed");
  assert.equal(harmonicMicroOf({ liquidityState: lens({ at_ms: at - LIQUIDITY_STATE_FRESH_MS - 1 }), now: at }).lens_b_sweep, 0, "a stale state");
  assert.equal(harmonicMicroOf({ liquidityState: lens({}, { age_min: SWEEP_WITH_MAX_AGE_MIN }), now: at }).lens_b_sweep, 0, "too old once the minute since is added");
  // CHoCH+: the newest CHoCH+ of either tier, at most 12 closed bars old, with no later event the other way.
  const bars = m15(CHOCH_UP);
  const a = analyzeSmc(bars, { timeframe: "15m" });
  assert.ok(a.structure.some((e) => e.kind === "CHoCH+" && e.direction === 1), "the fixture prints a CHoCH+ up");
  assert.equal(chochPlusOf(a), 1);
  assert.equal(harmonicMicroOf({ m15Candles: bars, now: Date.parse(bars.at(-1).close_time) }).smc_choch_plus, 1);
  const flat = [...CHOCH_UP, ...Array(SMC_CHOCH_MAX_BARS + 2).fill(CHOCH_UP.at(-1))];
  const old = m15(flat);
  assert.equal(harmonicMicroOf({ m15Candles: old, now: Date.parse(old.at(-1).close_time) }).smc_choch_plus, 0, "older than 12 bars");
  assert.equal(chochPlusOf({ bars: 10, structure: [{ kind: "CHoCH+", direction: 1, break_idx: 5 }, { kind: "BOS", direction: -1, break_idx: 7 }] }), 0, "a later break the other way");
  assert.equal(chochPlusOf({ bars: 10, structure: [{ kind: "CHoCH", direction: 1, break_idx: 8 }] }), 0, "a plain CHoCH does not count");
  assert.deepEqual(harmonicMicroOf({ now: at }), { gmi_absorption: 0, lens_b_sweep: 0, smc_choch_plus: 0 }, "nothing read: none");
});

test("HPZ-5 record == off on the frozen production capture (2026-11-20 22:00): key levels, stance, trade, guardrails, the whole record but harmonic_prz, the EA signal and Omega's key levels", async () => {
  const off = await captureInputs(null), rec = await captureInputs("record");
  assert.equal(rec.harmonicPrz.mode, "record");
  const a = captureRun(off), b = captureRun(rec);
  assert.equal(a.strategy.harmonic_prz, undefined, "off: nothing computed");
  assert.equal(json(withoutPrz(b.strategy)), json(a.strategy), "the strategy, key_levels included, byte for byte");
  assert.equal(json(b.strategy.key_levels), json(a.strategy.key_levels));
  assert.equal(json(b.assessment.guards), json(a.assessment.guards), "both sides' guardrails, plans and cautions");
  assert.equal(json(withoutPrz(b.record)), json(a.record), "the decision record but its telemetry");
  for (const k of ["stance", "trade", "key_levels", "cautions", "vetoes"]) assert.equal(json(b.record[k]), json(a.record[k]), k);
  const sig = (r) => ea.eaSignalFromDecision({ decision: r, now: rec.now });
  assert.equal(json(sig(b.record)), json(sig(a.record)), "the EA signal");
  assert.equal(json(oe.brokerKeyLevels(sig(b.record), { spread: 0.2 })), json(oe.brokerKeyLevels(sig(a.record), { spread: 0.2 })), "Omega's key levels");
  assert.equal(json(se.keyLevelChartsOf(rec).zones), json(se.keyLevelChartsOf(off).zones), "KM1's per-chart map");
  // The telemetry: the real 4H bearish Gartley PRZ_PROJECTED is the one waypoint; 10 patterns fail the gate; no 15m row.
  const t = b.record.harmonic_prz;
  assert.deepEqual([t.mode, t.applied, t.counts], ["record", false, { scanned: 11, rejected: 10, removed: 0, waypoint: 1, key_level: 0, held: 0, capped: 0 }]);
  assert.deepEqual(t.patterns[0], { tf: "4H", pattern: "gartley", name: "Gartley", direction: "bearish", state: "PRZ_PROJECTED", role: "waypoint", geometry_score: 0.8287, prz_width_atr: 0.2216, disjoint_projections: false, distance_to_prz_atr: 7.6821, failed: [], confirmed_by: [] });
  assert.ok(t.patterns.every((r) => r.tf !== "15m"));
  priceFree(t);
});

test("HPZ-6 the Z0 decision: record == off byte for byte; on puts the PRZ in the zones (projection family, weight x timeframe) and the Caution in the long side's cautions", () => {
  const off = zoneRun(null), rec = zoneRun(REC()), on = zoneRun(ON());
  assert.equal(json(withoutPrz(rec.strategy)), json(off.strategy));
  assert.equal(json(rec.assessment.guards), json(off.assessment.guards));
  assert.equal(json(withoutPrz(rec.record)), json(off.record));
  const sig = (r) => ea.eaSignalFromDecision({ decision: r, now: NOW });
  assert.equal(json(sig(rec.record)), json(sig(off.record)));
  // record still says what it would do (the Caution words, the zones with a PRZ member).
  const rt = rec.record.harmonic_prz;
  assert.deepEqual([rt.applied, rt.cautions.map((c) => c.side), rt.effect.zones_with_prz], [false, ["long"], 3]);
  assert.deepEqual(harmonicPrzCautions(1, rt), [], "record: no Caution reaches a side");
  // on: the members, their family and weight; the effect is the same zones' (with and without), applied.
  const members = on.strategy.key_levels.zones.flatMap((z) => z.members.filter((m) => m.kind === "harmonic"));
  assert.deepEqual(members.map((m) => [m.label, m.weight, m.reader]).sort(), [
    ["1H bearish Crab projected PRZ (target)", 0.9, "projection"],
    ["1H bullish Gartley PRZ high", 0.9, "projection"], ["1H bullish Gartley PRZ low", 0.9, "projection"], ["1H bullish Gartley PRZ mid", 0.9, "projection"]
  ].sort());
  assert.equal(familyOf("harmonic"), "projection");
  assert.equal(Math.round(HARMONIC_PRZ_WEIGHT * TF_WEIGHT["60"] * 100) / 100, 0.9, "0.6 x the 1H weight 1.5");
  assert.ok(!members.some((m) => /Bat|Shark|Cypher|15m/.test(m.label)), "held, removed, rejected and 15m add no member");
  const ot = on.record.harmonic_prz;
  assert.equal(ot.applied, true);
  assert.equal(json(ot.effect), json(rt.effect), "one effect, both modes");
  const caution = "a projected bearish Crab PRZ on the 1H chart lies 0.5 ATR away: a long runs into its reversal zone";
  assert.ok(on.assessment.guards.long.cautions.includes(caution), "the long side's Caution");
  assert.ok(!on.assessment.guards.short.cautions.includes(caution), "never the short side's");
  assert.ok(on.record.cautions.includes(caution));
  assert.ok(!off.record.cautions.includes(caution) && !rec.record.cautions.includes(caution));
  priceFree(ot);
});

test("HPZ-7 buildKeyLevels is buildKeyLevelsWithHarmonic's reading; without harmonicPrz the telemetry is null and the reading is unchanged", async () => {
  const s = await captureInputs(null);
  const args = { snapshots: { "60": s.h1Snapshot, "15": s.m15Snapshot }, bars: { H1: s.h1Bars, M15: s.m15Bars }, price: s.h1Bars.at(-1).close, atrH1: 10 };
  const plain = buildKeyLevels(args);
  const w = buildKeyLevelsWithHarmonic(args);
  assert.equal(w.harmonic, null);
  assert.equal(json(w.reading), json(plain));
  assert.equal(json(buildKeyLevelsWithHarmonic({ ...args, harmonicPrz: { mode: "off", charts: ON_SCAN } }).reading), json(plain), "off inside the inputs: as absent");
  assert.equal(json(buildKeyLevelsWithHarmonic({ ...args, harmonicPrz: (await captureInputs("record")).harmonicPrz }).reading), json(plain), "record: the same reading");
});

test("HPZ-8 the Nexus fixtures are the seed's answers, byte for byte, and carry no price", async () => {
  const seed = await seedHarmonicPrz();
  for (const [name, key] of Object.entries(FILES)) {
    assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-harmonic-prz-seed.mjs --write\``);
    if (seed[key].decision.harmonic_prz) priceFree(seed[key].decision.harmonic_prz);
  }
  assert.equal(seed.off.decision.harmonic_prz, undefined);
  assert.equal(seed.record.decision.harmonic_prz.mode, "record");
  assert.equal(seed.on.decision.harmonic_prz.mode, "on");
});

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
// The repository's rule for a test that bundles the Nexus UI: skipped where its packages are not installed (the evidence
// job installs the root only; the Nexus jobs run it with them).
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/harmonicPrz"; export { HarmonicPrzView } from "./src/components/HarmonicPrz"; export { render } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

test("HPZ-9 the Decision audit panel: one GET (/api/engine/decision), the decision cards' price mask, the model null-safe, the view over each fixture", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual({ ...u.HARMONIC_PRZ_READ }, { path: "/api/engine/decision", everyMs: 120_000 });
  assert.equal(u.maskLevels("the PRZ near 4012.35 and 3,995 or $4000"), "the PRZ near [level] and [level] or [level]");
  assert.equal(u.maskLevels("0.5 ATR, geometry 0.82, 12 bars"), "0.5 ATR, geometry 0.82, 12 bars", "ATR multiples, scores and counts stay");
  for (const bad of [null, undefined, {}, { decision: null }, { decision: { harmonic_prz: { mode: "off" } } }, { status: "error" }]) assert.equal(u.harmonicPrzOf(bad), null, json(bad));
  // A price smuggled into a server text never reaches the page.
  const leak = { decision: { harmonic_prz: { mode: "record", cautions: [{ side: "long", text: "a PRZ at 4012.5" }], patterns: [{ tf: "1H", name: "Gartley 3990", role: "waypoint", failed: [] }] } } };
  const m = u.harmonicPrzOf(leak);
  assert.equal(m.cautions[0].text, "a PRZ at [level]");
  assert.equal(m.rows[0].pattern, "Gartley [level]");
  const html = (d) => u.render(u.HarmonicPrzView, d);
  const clean = (h) => assert.doesNotMatch(h, /\bNaN\b|\bundefined\b|\[object Object\]/);
  const rec = html(fixture("decision-record.json")), on = html(fixture("decision-on.json")), off = html(fixture("decision-off.json"));
  for (const h of [rec, on, off]) { clean(h); assert.doesNotMatch(h.replace(/<[^>]+>/g, " "), /(?<![\w.:-])\d{3,}(?:\.\d+)?(?![\w:])/, "no price-like number on the page"); }
  assert.match(rec, /record only · key levels unchanged/);
  assert.match(on, /applied to the key levels/);
  assert.match(off, /No harmonic PRZ record/);
  // The Audit page mounts the panel.
  const audit = read("workers/xauusd-nexus-dashboard/ui/src/pages/Audit.tsx");
  assert.match(audit, /import HarmonicPrzPanel from "\.\.\/components\/HarmonicPrz";/);
  assert.match(audit, /<HarmonicPrzPanel \/>/);
});

test("HPZ-10 no ENGINE_CODE function changes: ENGINE_CODE_HASH 7f9523d8… (TP_PARTIAL_1R moved it from e240305d…; 3b-3 moved it from c64e19de…; 3b-0 moved it from 240d311c…; LF-CONF's limit_first_conf moved it from dfea2283…; CGE2 moved it from main's 21cd5981…) and ENGINE_BEHAVIOUR_HASH 88a589e8… hold (this PR starts no era)", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "7f9523d84a32d03f5104729a36d6a9bdbb9983be693e0130b34dc7dd3e4d7f77");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  assert.doesNotMatch(engineCodeSource(), /harmonic/i, "no hashed function reads the PRZ");
  void ROOT;
});

test("HPZ-11 slimInputs keeps harmonicPrz (record or on) so a replay rebuilds the same strategy; without it the stored inputs are as before", () => {
  const on = zoneRun(ON());
  const slim = JSON.parse(JSON.stringify(slimInputs(on.inputs)));
  assert.deepEqual(Object.keys(slim.harmonicPrz), ["mode", "at", "charts", "micro"]);
  assert.equal(slim.harmonicPrz.mode, "on");
  const replay = se.buildStrategy({ ...slim, modes: { ...(slim.modes ?? {}), orbLevels: "off" } });
  const live = se.buildStrategy({ ...JSON.parse(JSON.stringify(slimInputs(zoneRun(null).inputs))), harmonicPrz: on.inputs.harmonicPrz, modes: { orbLevels: "off" } });
  assert.equal(json(replay.key_levels), json(live.key_levels), "the replayed key levels carry the PRZ as live");
  assert.equal(json(replay.harmonic_prz), json(live.harmonic_prz));
  assert.ok(replay.key_levels.zones.some((z) => z.members.some((m) => m.kind === "harmonic")), "the PRZ members survive the store");
  const off = slimInputs(zoneRun(null).inputs);
  assert.equal("harmonicPrz" in off, false, "off: no key, the stored inputs unchanged");
});
