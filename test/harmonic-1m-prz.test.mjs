// PR-H5 (owner 2026-12-04: "jadikan harmonic 1m PRZ sebagai inputan council untuk menentukan entry key level dan TP,
// termasuk reversal"): the 1m harmonic PRZ (src/harmonic-1m-prz.mjs), its decision wiring (src/decision-engine.mjs assess,
// harmonic1mShadow, the stamp; src/strategy-engine.mjs buildStrategy and loadStrategyInputs; the Key Level Agent's raw
// levels), its ledger step (src/harmonic-1m-step.mjs), the FS1 switch HARMONIC_1M_PRZ_MODE and the Gating row.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  HARMONIC_1M_FRESH_BARS, HARMONIC_1M_GATE, HARMONIC_1M_LEVEL_WEIGHT, HARMONIC_1M_PER_CHART, HARMONIC_1M_STALE_MS, HARMONIC_1M_TF_WEIGHT,
  HARMONIC_1M_VIEW_BARS, harmonic1mClassify, harmonic1mInputs, harmonic1mLevels, harmonic1mPlan, harmonic1mPrzMode, harmonic1mScan,
  harmonic1mStamp, h1mCaution, h1mSide, h1mSupport
} from "../src/harmonic-1m-prz.mjs";
import { HARMONIC_PRZ_GATE, HARMONIC_PRZ_WEIGHT } from "../src/harmonic-prz-levels.mjs";
import { HARMONIC_FAST_BARS } from "../src/harmonics-view.mjs";
import { FEATURE_SWITCHES, switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { GATING_FS1_READ_ONLY } from "../src/gating-view.mjs";
import { TF_WEIGHT } from "../src/key-level-agent.mjs";
import { wranglerVars } from "./support/nexus-fs1-seed.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import { slimInputs } from "../src/strategy-inputs.mjs";
import { zoneInputs, zoneGlobal, NOW, ZONE_ENV } from "./support/zone-types-fixture.mjs";
import { harmonic1mOutcome, harmonic1mOutcomeStep, HARMONIC_1M_OUTCOME_RULE } from "../src/harmonic-1m-step.mjs";
import { harmonicNavOutcome, HARMONIC_NAV_OUTCOME_RULE } from "../src/harmonic-nav-step.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** A number shaped like a price on this instrument (three to five digits before any decimals). */
const PRICE_SHAPED = /\b\d{3,5}(\.\d+)?\b/;

const pat = (pattern, name, direction, state, prz, over = {}) => ({
  pattern, name, direction, state, scale_k: 2, geometry_score: 0.82, distance_to_prz_atr: 0.4, d_age_bars: state === "PRZ_PROJECTED" ? null : 3,
  prz_low: prz[0], prz_mid: (prz[0] + prz[1]) / 2, prz_high: prz[1], prz_width_atr: 0.6,
  invalidation_level: direction > 0 ? prz[0] - 2 : prz[1] + 2, t1: null, t2: null, progress: "none", ...over
});
const MICRO_BULL = Object.freeze({ gmi_absorption: 1, lens_b_sweep: 0, smc_choch_plus: 0 });
/**
 * Around price 4000 (1H ATR about 10): a 1m bullish Gartley confirmed just under price (with for a long; T1/T2 above), a 1m
 * bearish Crab projected just above (against a long), a 1m bearish Bat D_IN_PRZ without bearish microstructure (held: no
 * level), and a 1m bullish Shark already at T2 (contributes nothing).
 */
const H = Object.freeze({
  mode: "record", at: new Date(NOW).toISOString(), micro: MICRO_BULL,
  chart: { status: "ok", atr: 1, newest_age_s: 20, counts: { scanned: 6, rejected: 2, removed: 0, stale: 0, kept: 4 }, patterns: [
    pat("gartley", "Gartley", 1, "REVERSAL_CONFIRMED", [3996, 3998], { t1: 4006, t2: 4012 }),
    pat("crab", "Crab", -1, "PRZ_PROJECTED", [4004, 4006]),
    pat("bat", "Bat", -1, "D_IN_PRZ", [4020, 4022]),
    pat("shark", "Shark", 1, "REVERSAL_CONFIRMED", [3980, 3982], { t1: 3990, t2: 3995, progress: "t2_reached" })
  ] }
});
const LONG = { entry: 4000, stop: 3990 }, SHORT = { entry: 4000, stop: 4010 };

test("H5-1 the switch and its constants: off | record | on, code default off, wrangler record, one reader; the 1m window, gate, freshness and weight", () => {
  assert.equal(harmonic1mPrzMode({}), "off");
  for (const v of ["record", "on", " ON "]) assert.equal(harmonic1mPrzMode({ HARMONIC_1M_PRZ_MODE: v }), v.trim().toLowerCase());
  for (const v of ["live", "shadow", "", null]) assert.equal(harmonic1mPrzMode({ HARMONIC_1M_PRZ_MODE: v }), "off");
  const row = switchByKey("HARMONIC_1M_PRZ_MODE");
  assert.deepEqual([row.default_value, row.config_value, row.values, row.group], ["off", "record", ["on", "record", "off"], "plans"]);
  assert.equal(wranglerVars().HARMONIC_1M_PRZ_MODE, "record", "deployed record; only the owner flips it on");
  // H5-FS: the registry's reader is the mode reader's rule
  for (const v of ["on", "record", "off", "x", undefined, " Record "]) assert.equal(readSwitch(row, v), harmonic1mPrzMode({ HARMONIC_1M_PRZ_MODE: v }));
  assert.deepEqual([row.era_switch, row.restarts_mode_evidence], [false, false]);
  assert.equal(ERA_SWITCHES.includes("HARMONIC_1M_PRZ_MODE"), false);
  assert.ok(GATING_FS1_READ_ONLY.includes("HARMONIC_1M_PRZ_MODE"), "the Gating page shows it read only, like the others");
  const keys = FEATURE_SWITCHES.map((e) => e.key);
  assert.equal(keys.indexOf("HARMONIC_1M_PRZ_MODE"), keys.indexOf("HARMONIC_NAV_MODE") + 1, "right after HARMONIC_NAV_MODE");
  // the existing switches keep their values
  for (const k of ["HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE"]) assert.equal(wranglerVars()[k], "record", k);
  // the one env reader in src/
  const readers = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f) && /env\??\.HARMONIC_1M_PRZ_MODE/.test(read(`src/${f}`)));
  assert.deepEqual(readers, ["harmonic-1m-prz.mjs"]);
  assert.equal(harmonic1mInputs({}), null, "off: nothing computed");
  // the constants: the Harmonics page's 1m window, the HARMONIC_PRZ gate numbers, one 15m decision period, 0.6 x 0.5
  assert.equal(HARMONIC_1M_VIEW_BARS, HARMONIC_FAST_BARS["1"]);
  assert.deepEqual({ ...HARMONIC_1M_GATE }, { ...HARMONIC_PRZ_GATE });
  assert.equal(HARMONIC_1M_FRESH_BARS, 15, "D at most one 15m decision period old");
  assert.equal(HARMONIC_1M_STALE_MS, 5 * 60_000);
  assert.equal(HARMONIC_1M_TF_WEIGHT, TF_WEIGHT["15"] - 0.5, "one step under the 15m weight");
  assert.equal(HARMONIC_1M_LEVEL_WEIGHT, Math.round(HARMONIC_PRZ_WEIGHT * HARMONIC_1M_TF_WEIGHT * 100) / 100);
  assert.equal(HARMONIC_1M_LEVEL_WEIGHT, 0.3);
  assert.equal(TF_WEIGHT["1"], undefined, "the 1m chart is not a Key Level Agent chart: the weight rides on the level");
});

test("H5-2 the 1m gate's edges and the freshness edge; INVALIDATED and EXPIRED never count", () => {
  const base = (over = {}, prz = {}) => ({ direction: 1, state: "D_IN_PRZ", geometry_score: 0.7, points: { d_idx: 100 }, prz: { disjoint_projections: false, prz_width_atr: 1.2, ...prz }, ...over });
  assert.equal(harmonic1mClassify(base(), 100), "keep", "0.70 and 1.2 pass, inclusive");
  assert.equal(harmonic1mClassify(base({ geometry_score: 0.6999 }), 100), "rejected");
  assert.equal(harmonic1mClassify(base({}, { prz_width_atr: 1.2001 }), 100), "rejected");
  assert.equal(harmonic1mClassify(base({}, { prz_width_atr: null }), 100), "rejected", "a missing width fails");
  assert.equal(harmonic1mClassify(base({}, { disjoint_projections: true }), 100), "rejected");
  assert.equal(harmonic1mClassify(base({}, { disjoint_projections: null }), 100), "rejected");
  assert.equal(harmonic1mClassify(base({ direction: 0 }), 100), "rejected");
  for (const st of ["INVALIDATED", "EXPIRED"]) assert.equal(harmonic1mClassify(base({ state: st }), 100), "removed", st);
  // freshness: D at most 15 closed 1m bars older than the newest bar
  assert.equal(harmonic1mClassify(base(), 100 + HARMONIC_1M_FRESH_BARS), "keep", "15 bars: fresh");
  assert.equal(harmonic1mClassify(base(), 100 + HARMONIC_1M_FRESH_BARS + 1), "stale", "16 bars: stale");
  assert.equal(harmonic1mClassify(base({ state: "REVERSAL_CONFIRMED" }), 116), "stale");
  assert.equal(harmonic1mClassify(base({ points: { d_idx: null } }), 100), "stale", "a D state without D");
  assert.equal(harmonic1mClassify(base({ state: "PRZ_PROJECTED", points: { d_idx: null } }), 100), "keep", "projected: no D, kept while live");
});

test("H5-3 fail closed: no bars, a stale chart, a detector status other than ok, or a broken chart give no level and no reading", () => {
  assert.deepEqual([harmonic1mScan([], { now: NOW }).status, harmonic1mScan([], { now: NOW }).patterns], ["no_data", []]);
  const bars = Array.from({ length: 60 }, (_, i) => ({ open_time: new Date(NOW - (60 - i) * 60_000 - 10 * 60_000).toISOString(), close_time: new Date(NOW - (59 - i) * 60_000 - 10 * 60_000).toISOString(), open: 4000, high: 4001, low: 3999, close: 4000 }));
  const stale = harmonic1mScan(bars, { now: NOW });
  assert.equal(stale.status, "stale", "the newest bar closed 10 minutes ago");
  assert.deepEqual(stale.patterns, []);
  // bars closed after `now` are never read
  const future = bars.map((b) => ({ ...b, close_time: new Date(Date.parse(b.close_time) + 7_200_000).toISOString() }));
  assert.equal(harmonic1mScan(future, { now: NOW }).status, "no_data");
  for (const status of ["insufficient_bars", "stale", "failed", null]) {
    const h = { ...H, mode: "on", chart: { ...H.chart, status } };
    assert.deepEqual(harmonic1mLevels(h), [], String(status));
    assert.equal(h1mSide(1, h, LONG, { atrH1: 10 }).label, "none");
    assert.equal(h1mSide(-1, h, SHORT, { atrH1: 10 }).label, "none");
  }
  assert.deepEqual(harmonic1mLevels({ mode: "on" }), []);
  assert.deepEqual(harmonic1mLevels(null), []);
  // the real 1m bars of the Harmonics seed: the scan runs and every kept pattern passes the gate and is live
  return import("./support/nexus-harmonics-seed.mjs").then(({ seedSeries, NOW: SEED_NOW }) => {
    const out = harmonic1mScan(seedSeries()["1m"].candles, { now: SEED_NOW });
    assert.equal(out.status, "ok");
    assert.equal(out.counts.scanned, out.counts.rejected + out.counts.removed + out.counts.stale + out.counts.kept);
    for (const p of out.patterns) assert.ok(!["INVALIDATED", "EXPIRED"].includes(p.state));
  });
});

test("H5-4 the plan: a reaction PRZ is a key level only with microstructure on its side (else held); a confirmed reversal gives T1/T2; dead and T2-reached nothing", () => {
  const plan = harmonic1mPlan(H);
  // the Gartley (bullish, micro bullish): its PRZ low/mid/high and T1/T2; the Bat (bearish, no bearish micro): held; the
  // Shark at T2: nothing; the Crab (projected): no level
  assert.deepEqual(plan.roles, { key_level: 1, held: 1, target: 1, capped: 0 });
  assert.deepEqual(plan.levels.map((l) => [l.role, l.label, l.weight, l.tf]), [
    ["key_level", "harmonic bullish Gartley PRZ low", 0.3, "1"], ["key_level", "harmonic bullish Gartley PRZ mid", 0.3, "1"], ["key_level", "harmonic bullish Gartley PRZ high", 0.3, "1"],
    ["target", "harmonic bullish Gartley T1", 0.3, "1"], ["target", "harmonic bullish Gartley T2", 0.3, "1"]
  ]);
  // unconfirmed: no level at all (the same blind-reversal reason as PR-RFC2b)
  const noMicro = harmonic1mPlan({ ...H, micro: { gmi_absorption: 0, lens_b_sweep: 0, smc_choch_plus: 0 } });
  assert.equal(noMicro.levels.filter((l) => l.role === "key_level").length, 0);
  assert.equal(noMicro.roles.held, 2);
  // micro against the pattern's side does not confirm it
  assert.equal(harmonic1mPlan({ ...H, micro: { gmi_absorption: -1, lens_b_sweep: -1, smc_choch_plus: -1 } }).levels.some((l) => /Gartley PRZ/.test(l.label)), false);
  // T1 reached: only T2
  const t1r = harmonic1mPlan({ ...H, chart: { ...H.chart, patterns: [pat("gartley", "Gartley", 1, "REVERSAL_CONFIRMED", [3996, 3998], { t1: 4006, t2: 4012, progress: "t1_reached" })] } });
  assert.deepEqual(t1r.levels.filter((l) => l.role === "target").map((l) => l.label), ["harmonic bullish Gartley T2"]);
  // dead patterns never reach the plan (the scan drops them) and a T2-reached one adds nothing
  const dead = { ...H, chart: { ...H.chart, patterns: [H.chart.patterns[3]] } };
  assert.deepEqual(harmonic1mPlan(dead).levels, []);
  // the cap: at most HARMONIC_1M_PER_CHART patterns add entry levels
  const many = { ...H, chart: { ...H.chart, patterns: Array.from({ length: 4 }, (_, i) => pat("gartley", "Gartley", 1, "D_IN_PRZ", [3990 - i, 3992 - i])) } };
  assert.equal(harmonic1mPlan(many).roles.key_level, HARMONIC_1M_PER_CHART);
  assert.equal(harmonic1mPlan(many).roles.capped, 4 - HARMONIC_1M_PER_CHART);
  // record and off add nothing to the key levels; on adds the plan's levels
  assert.deepEqual(harmonic1mLevels(H), []);
  assert.deepEqual(harmonic1mLevels({ ...H, mode: "on" }), plan.levels);
});

test("H5-5 the reading, the caution, the support and the stamp are price-free; the shadow trade keeps its prices beside the decision's own", () => {
  const long = h1mSide(1, H, LONG, { atrH1: 10 }), short = h1mSide(-1, H, SHORT, { atrH1: 10 });
  assert.equal(long.label, "mixed", "the Gartley with it, the Crab against it");
  assert.equal(h1mCaution(long), "Harmonic 1m: the 1m Crab reversal zone against this side (projected) lies 0.4R ahead, inside the 1R this side needs.");
  assert.equal(h1mSupport(long), "Harmonic 1m: a fresh confirmed 1m Gartley reversal with this side; T1 0.6R and T2 1.2R from the entry.");
  assert.equal(short.with, null, "no bearish confirmed reversal");
  assert.equal(h1mCaution({ against: null }), null);
  assert.equal(h1mSupport({ with: null }), null);
  const stamp = harmonic1mStamp({ mode: "record", h: H, sides: { long, short }, shadow: { arm: "on", stance: "BUY", trade: { side: "BUY", entry: 4000, stop: 3990, tp: 4012, action: "ENTER_LIMIT" }, differs: true } });
  assert.deepEqual([stamp.mode, stamp.applied, stamp.levels, stamp.roles.held, stamp.chart.live], ["record", false, { key_level: 3, target: 2 }, 1, 4]);
  const { shadow, ...rest } = stamp;
  assert.doesNotMatch(JSON.stringify(rest), PRICE_SHAPED, "price-free outside the shadow trade");
  assert.equal(shadow.trade.entry, 4000);
  assert.equal(harmonic1mStamp({ mode: "on", h: H, sides: { long, short } }).applied, true);
});

// ------------------------------------------------------------------------------------------ the decision path

/** The Z0 decision around 4000 with the 1m inputs in `mode` (or none), under env HARMONIC_1M_PRZ_MODE `envMode`. */
function run(mode = null, envMode = "off", h = H) {
  const inputs = { ...zoneInputs(), modes: { orbLevels: "off" }, ...(mode ? { harmonic1m: { ...h, mode } } : {}) };
  const strategy = se.buildStrategy(inputs);
  const env = { ...ZONE_ENV, HARMONIC_1M_PRZ_MODE: envMode };
  const loaded = { inputs, strategy, global: zoneGlobal(), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: NOW, env });
  return { inputs, strategy, loaded, assessment, env };
}
/** The zones a 1m harmonic level is a member of (the zone labels name only the top members). */
const m1Zones = (strategy) => (strategy.key_levels?.zones ?? []).filter((z) => JSON.stringify(z.members ?? []).includes("1m harmonic"));

test("H5-6 record vs off, byte for byte: the strategy, the guardrails, the council evidence and the decision record; the stamp is added after", () => {
  const off = run(null, "off"), rec = run("record", "record");
  assert.equal(JSON.stringify(rec.strategy), JSON.stringify(off.strategy), "the strategy (key levels, plan) unchanged");
  assert.equal(JSON.stringify(rec.assessment.guards), JSON.stringify(off.assessment.guards), "the guardrails, cautions and supports unchanged");
  const key = "OANDA:XAUUSD:15:1";
  const a = de.buildDecisionRecord({ key, barClose: "2026-11-20T13:00:00.000Z", loaded: off.loaded, assessment: off.assessment, council: null, now: NOW, env: off.env });
  const b = de.buildDecisionRecord({ key, barClose: "2026-11-20T13:00:00.000Z", loaded: rec.loaded, assessment: rec.assessment, council: null, now: NOW, env: rec.env });
  assert.equal(JSON.stringify(b), JSON.stringify(a), "the decision record itself unchanged (harmonic_1m is stamped by runDecisionEngine)");
  // the council's prompt input: the guardrails' cautions and supports carry no 1m line under record
  for (const k of ["long", "short"]) assert.ok(![...rec.assessment.guards[k].cautions, ...(rec.assessment.guards[k].supports ?? [])].some((x) => /Harmonic 1m/.test(x)), k);
  // the env alone does not apply it: "on" in env with "record" inputs (a replay) adds nothing either
  assert.equal(JSON.stringify(run("record", "on").assessment.guards), JSON.stringify(off.assessment.guards));
  // the stored inputs keep the 1m reading so a replay can rebuild an "on" hour; absent while off
  assert.deepEqual(Object.keys(slimInputs(rec.inputs).harmonic1m), ["mode", "at", "chart", "micro"]);
  assert.equal("harmonic1m" in slimInputs(off.inputs), false);
  // the engine files are untouched
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c64e19de");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});

test("H5-7 on adds the 1m levels, the caution and the support, and nothing else; never a failing check; dead or stale adds nothing", () => {
  const off = run(null, "off"), on = run("on", "on");
  assert.equal(m1Zones(off.strategy).length, 0);
  assert.ok(m1Zones(on.strategy).length > 0, "the 1m PRZ and T1/T2 join the key levels' zones");
  assert.ok(JSON.stringify(m1Zones(on.strategy)).includes("1m harmonic bullish Gartley"));
  assert.doesNotMatch(JSON.stringify(m1Zones(on.strategy)), /Bat|Shark/, "held and T2-reached patterns add no level");
  // with the same strategy, "on" adds exactly one caution or support line per side and nothing else
  const same = de.assess({ ...off.loaded, inputs: { ...off.loaded.inputs, harmonic1m: { ...H, mode: "on" } } }, { now: NOW, env: { ...ZONE_ENV, HARMONIC_1M_PRZ_MODE: "on" } });
  for (const [k, dir] of [["long", 1], ["short", -1]]) {
    const g0 = off.assessment.guards[k], g1 = same.guards[k];
    const reading = h1mSide(dir, { ...H, mode: "on" }, g1.plan, { atrH1: off.strategy.atr_h1 });
    const c = h1mCaution(reading), s = h1mSupport(reading);
    assert.deepEqual(g1.cautions, [...g0.cautions, ...(c ? [c] : [])], `${k} cautions`);
    assert.deepEqual(g1.supports ?? [], [...(g0.supports ?? []), ...(s ? [s] : [])], `${k} supports`);
    assert.deepEqual(g1.checks, g0.checks, `${k}: every check as off`);
    assert.equal(g1.allowed, g0.allowed, `${k}: allowed as off`);
    const { cautions: _c, supports: _s, ...r1 } = g1, { cautions: _c0, supports: _s0, ...r0 } = g0;
    assert.equal(JSON.stringify(r1), JSON.stringify(r0), `${k}: nothing else in the guardrails`);
  }
  assert.ok([...same.guards.long.cautions, ...same.guards.short.cautions, ...(same.guards.long.supports ?? []), ...(same.guards.short.supports ?? [])].some((x) => x.startsWith("Harmonic 1m:")), "the fixture exercises a line");
  // a chart that is not ok, or only dead / T2-reached patterns, change nothing even "on"
  for (const h of [{ ...H, chart: { ...H.chart, status: "stale" } }, { ...H, chart: { ...H.chart, patterns: [H.chart.patterns[3]] } }]) {
    const r = run("on", "on", h);
    assert.equal(JSON.stringify(r.strategy), JSON.stringify(off.strategy));
    assert.equal(JSON.stringify(r.assessment.guards), JSON.stringify(off.assessment.guards));
  }
  // no stop is moved and no sizing rule changes: the guardrail plans' stops are the strategy's own
  for (const k of ["long", "short"]) assert.equal(typeof on.assessment.guards[k].plan?.stop, typeof off.assessment.guards[k].plan?.stop);
});

test("H5-8 the shadow arm: record replays the 1m PRZ on, on replays it off, from the same council answer; off computes none", () => {
  const rec = run("record", "record");
  const sh = de.harmonic1mShadow({ loaded: rec.loaded, assessment: rec.assessment, council: null, env: rec.env, now: NOW });
  assert.equal(sh.arm, "on");
  assert.ok(["BUY", "SELL", "WAIT"].includes(sh.stance));
  assert.equal(typeof sh.differs, "boolean");
  const on = run("on", "on");
  const sh2 = de.harmonic1mShadow({ loaded: on.loaded, assessment: on.assessment, council: null, env: on.env, now: NOW });
  assert.equal(sh2.arm, "off");
  const off = run(null, "off");
  assert.equal(sh2.stance, de.decide({ answer: null, guards: off.assessment.guards, strategy: off.strategy, quorum: off.assessment.quorum }).stance);
  assert.equal(de.harmonic1mShadow({ loaded: rec.loaded, assessment: rec.assessment, env: { ...rec.env, HARMONIC_1M_PRZ_MODE: "off" } }), null);
  assert.equal(de.harmonic1mShadow({ loaded: off.loaded, assessment: rec.assessment, env: rec.env }), null, "no 1m reading in the inputs");
  const src = read("src/decision-engine.mjs");
  assert.match(src, /record\.harmonic_1m = harmonic1mStamp\(/);
  assert.ok(src.indexOf("record.harmonic_1m = harmonic1mStamp(") < src.indexOf("INSERT OR IGNORE INTO engine_decisions"));
});

test("H5-9 the ledger step: the navigator's scorer and rule on the 1m stamp's shadow; off reads nothing", async () => {
  assert.equal(HARMONIC_1M_OUTCOME_RULE, HARMONIC_NAV_OUTCOME_RULE);
  assert.equal(harmonic1mOutcome, harmonicNavOutcome);
  assert.deepEqual(await harmonic1mOutcomeStep({ HARMONIC_1M_PRZ_MODE: "off", DB: { prepare() { throw new Error("read"); } } }), { status: "off" });
  assert.deepEqual(await harmonic1mOutcomeStep({ HARMONIC_1M_PRZ_MODE: "record" }), { status: "failed", error: "no_db" });
  const sqls = [];
  const db = { prepare(sql) { sqls.push(sql); return { bind() { return { all: async () => ({ results: [] }), run: async () => ({}) }; } }; } };
  assert.deepEqual(await harmonic1mOutcomeStep({ HARMONIC_1M_PRZ_MODE: "record", DB: db }, { now: NOW, bars: [] }), { status: "idle", decisions: [] });
  assert.equal(sqls.length, 1);
  assert.match(sqls[0], /\$\.harmonic_1m\.shadow/);
  assert.match(sqls[0], /^SELECT /);
  assert.match(read("src/index.ts"), /harmonic1mOutcomeStep\(env\)/);
});

test("H5-10 record only: decision.harmonic_1m and harmonic_1m_outcome are read by no decision, guardrail, council, Omega, EA or mode-selector path", () => {
  const files = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts"));
  const readers = files.filter((f) => /harmonic_1m\b|harmonic_1m_outcome|\$\.harmonic_1m/.test(read(`src/${f}`))).sort();
  // the stamp's writer, the module's own text, the step, the registry's text and the cron's log line only
  assert.deepEqual(readers, ["decision-engine.mjs", "feature-switches.mjs", "harmonic-1m-prz.mjs", "harmonic-1m-step.mjs", "index.ts"]);
  const code = read("src/decision-engine.mjs").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\.harmonic_1m\b(?!\s*=)/, "the decision engine only writes it");
  for (const f of ["src/ea-signal.mjs", "src/omega-engine.mjs", "src/aether-push.mjs", "src/mode-shadow.mjs", "src/mode-shadow-record.mjs", "src/strategy-engine.mjs", "src/key-level-agent.mjs"]) {
    assert.doesNotMatch(read(f), /harmonic_1m/, f);
  }
  assert.match(read("AGENTS.md"), /decision\.harmonic_1m/);
});

test("H5-11 the cost: the 1m series is read once per decision (SW2: the Technical card's harmonics), off or record, shared with the 1m PRZ (one KV get) and no extra microstructure read when harmonicPrz supplies it", async () => {
  const gets = (env) => { const keys = []; return { keys, env: { ...env, SIGNAL_CACHE: { get: async (k) => { keys.push(k); return null; } }, DB: null } }; };
  const off = gets({ HARMONIC_1M_PRZ_MODE: "off", HARMONIC_PRZ_LEVEL_MODE: "record" });
  const a = await se.loadStrategyInputs(off.env, { now: NOW });
  assert.equal(off.keys.filter((k) => k.endsWith("|1m")).length, 1, "off: one 1m read, the Technical card's harmonics only (SW2)");
  assert.equal("harmonic1m" in a, false);
  const rec = gets({ HARMONIC_1M_PRZ_MODE: "record", HARMONIC_PRZ_LEVEL_MODE: "record" });
  const b = await se.loadStrategyInputs(rec.env, { now: NOW });
  assert.equal(rec.keys.filter((k) => k.endsWith("|1m")).length, 1, "record: one 1m series read, shared");
  assert.equal(rec.keys.length, off.keys.length, "and nothing else: the microstructure comes from harmonicPrz");
  assert.equal(b.harmonic1m.mode, "record");
  assert.equal(b.harmonic1m.chart.status, "no_data", "an empty series fails closed");
  assert.deepEqual(b.harmonic1m.micro, b.harmonicPrz.micro);
});

test("H5-12 both ledger steps drop finished outcomes in SQL before their LIMIT, by the same rule as the JS check (Codex on #858)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { outcomeOpenSql, harmonicNavOutcomeFinal, harmonicNavOutcomeStep } = await import("../src/harmonic-nav-step.mjs");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE engine_decisions (decision_key TEXT PRIMARY KEY, bar_close TEXT, decided_at TEXT, stance TEXT, confidence REAL, source TEXT, decision_json TEXT)");
  const d1 = { prepare: (sql) => { const st = (params = []) => ({ bind: (...a) => st(a), async all() { return { results: db.prepare(sql).all(...params) }; }, async run() { return { meta: { changes: Number(db.prepare(sql).run(...params).changes) } }; } }); return st(); } };
  // The SQL condition agrees with harmonicNavOutcomeFinal on every shape an outcome can take.
  const shapes = [undefined, { live: null, shadow: null }, { live: { status: "closed" }, shadow: null }, { live: { status: "open" }, shadow: null },
    { live: { status: "cancelled" }, shadow: { same_as_live: true } }, { live: { status: "closed" }, shadow: { status: "pending" } },
    { live: { status: "closed" }, shadow: { status: "closed" } }, { live: null, shadow: { status: "open" } }, { live: { status: "filled" }, shadow: { same_as_live: true } }];
  for (const [path, field] of [["$.harmonic_nav_outcome", "harmonic_nav_outcome"], ["$.harmonic_1m_outcome", "harmonic_1m_outcome"]]) {
    db.exec("DELETE FROM engine_decisions");
    shapes.forEach((o, i) => db.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?, ?, ?)").run(`k${i}`, "2026-12-01T00:00:00.000Z", null, "BUY", null, "t", JSON.stringify(o === undefined ? {} : { [field]: o })));
    const open = db.prepare(`SELECT decision_key FROM engine_decisions WHERE ${outcomeOpenSql(path)} ORDER BY decision_key`).all().map((r) => r.decision_key);
    const expected = shapes.map((o, i) => [o, `k${i}`]).filter(([o]) => !harmonicNavOutcomeFinal(o ?? null)).map(([, k]) => k).sort();
    assert.deepEqual(open, expected, path);
  }
  assert.throws(() => outcomeOpenSql("$.x'; DROP TABLE t; --"), /bad outcome path/);
  // 210 finished rows older than one open row: the open row is still read (it used to fall past LIMIT 200).
  for (const [env, step, key, field] of [[{ HARMONIC_NAV_MODE: "record" }, harmonicNavOutcomeStep, "harmonic_nav", "harmonic_nav_outcome"], [{ HARMONIC_1M_PRZ_MODE: "record" }, harmonic1mOutcomeStep, "harmonic_1m", "harmonic_1m_outcome"]]) {
    db.exec("DELETE FROM engine_decisions");
    const t0 = NOW - 3 * 86_400_000;
    const trade = { side: "BUY", entry: 4000, stop: 3990, tp: 4012, action: "ENTER_LIMIT" };
    for (let i = 0; i < 210; i++) db.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?, ?, ?)").run(`old${i}`, new Date(t0 + i * 60_000).toISOString(), null, "BUY", null, "t", JSON.stringify({ trade, [key]: { shadow: null }, [field]: { rule: "x", live: { status: "closed", r: 1 }, shadow: null } }));
    db.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?, ?, ?)").run("new", new Date(t0 + 86_400_000).toISOString(), null, "BUY", null, "t", JSON.stringify({ trade, [key]: { shadow: null } }));
    const out = await step({ ...env, DB: d1 }, { now: NOW, bars: [] });
    assert.ok(out.decisions?.some((d) => d.decision_key === "new"), `${key}: the newer open row is scored (${JSON.stringify(out)})`);
    assert.ok(!out.decisions.some((d) => d.decision_key.startsWith("old")), `${key}: finished rows untouched`);
  }
});
