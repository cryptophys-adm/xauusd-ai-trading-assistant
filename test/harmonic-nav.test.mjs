// PR-H2 (owner 2026-12-03: "ya", then "jadikan live dan shadow"): the harmonic navigator (src/harmonic-nav.mjs), its
// decision wiring (src/decision-engine.mjs assess, harmonicNavShadow; src/strategy-engine.mjs buildStrategy; the Key Level
// Agent's raw levels), its ledger step (src/harmonic-nav-step.mjs), its metrics (src/harmonic-nav-metrics.mjs), the FS1
// switch HARMONIC_NAV_MODE and the Gating part.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HARMONIC_NAV_LABELS, HARMONIC_NAV_TARGET_WEIGHT, harmonicNavInputs, harmonicNavMode, harmonicNavScan, harmonicNavStamp,
  navAgainstEligible, navCaution, navLabelOf, navSide, navSupport, navTargetLevels, navWithEligible
} from "../src/harmonic-nav.mjs";
import { HARMONIC_PRZ_WEIGHT, harmonicPrzGateFailures } from "../src/harmonic-prz-levels.mjs";
import { FEATURE_SWITCHES, switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { wranglerVars } from "./support/nexus-fs1-seed.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import { slimInputs } from "../src/strategy-inputs.mjs";
import { zoneInputs, zoneGlobal, NOW, ZONE_ENV } from "./support/zone-types-fixture.mjs";
import { harmonicNavOutcome, harmonicNavOutcomeFinal, HARMONIC_NAV_OUTCOME_RULE } from "../src/harmonic-nav-step.mjs";
import { AMD_OUTCOME_RULE } from "../src/amd-guard-step.mjs";
import { harmonicNavMetricsOf, HARMONIC_NAV_METRICS_CAVEAT } from "../src/harmonic-nav-metrics.mjs";
import { harmonicNavPart } from "../src/gating-view.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** A number shaped like a price on this instrument (three to five digits before any decimals). */
const PRICE_SHAPED = /\b\d{3,5}(\.\d+)?\b/;

const pat = (pattern, name, direction, state, prz, over = {}) => ({
  pattern, name, direction, state, scale_k: 3, geometry_score: 0.82,
  prz_low: prz[0], prz_high: prz[1], invalidation_level: direction > 0 ? prz[0] - 2 : prz[1] + 2,
  t1: null, t2: null, progress: "none", ...over
});
/**
 * Around price 4000 (1H ATR about 10): a 1H bullish Gartley confirmed (with for a long; its PRZ below, against a short),
 * a 1H bearish Crab projected just above (against a long), a 4H bullish Bat already at T2 and a daily bearish Shark
 * INVALIDATED (neither contributes), a 4H bearish Cypher confirmed with T1 reached (with for a short; only T2 a level).
 */
const NAV = Object.freeze({
  mode: "record", at: new Date(NOW).toISOString(),
  charts: {
    "60": { status: "ok", atr: 10, patterns: [
      pat("gartley", "Gartley", 1, "REVERSAL_CONFIRMED", [3994.5, 3997.5], { t1: 4006, t2: 4012 }),
      pat("crab", "Crab", -1, "PRZ_PROJECTED", [4004, 4006])
    ] },
    "240": { status: "ok", atr: 20, patterns: [
      pat("bat", "Bat", 1, "REVERSAL_CONFIRMED", [3970, 3980], { t1: 3990, t2: 3998, progress: "t2_reached", geometry_score: 0.95 }),
      pat("cypher", "Cypher", -1, "REVERSAL_CONFIRMED", [4030, 4040], { t1: 4010, t2: 3985, progress: "t1_reached", geometry_score: 0.74 })
    ] },
    D: { status: "ok", atr: 40, patterns: [pat("shark", "Shark", -1, "INVALIDATED", [4001, 4003])] }
  }
});
const LONG = { entry: 4000, stop: 3990 }, SHORT = { entry: 4000, stop: 4010 };

test("HN1 the switch: off | record | on, code default off, wrangler record; one reader; not an era switch, no mode-evidence restart", () => {
  assert.equal(harmonicNavMode({}), "off");
  for (const v of ["record", "on", " ON "]) assert.equal(harmonicNavMode({ HARMONIC_NAV_MODE: v }), v.trim().toLowerCase());
  for (const v of ["live", "shadow", "", null]) assert.equal(harmonicNavMode({ HARMONIC_NAV_MODE: v }), "off");
  const row = switchByKey("HARMONIC_NAV_MODE");
  assert.deepEqual([row.default_value, row.config_value, row.values, row.group], ["off", "record", ["on", "record", "off"], "plans"]);
  assert.equal(wranglerVars().HARMONIC_NAV_MODE, "record", "deployed record; only the owner flips it on");
  for (const v of ["on", "record", "off", "x", undefined]) assert.equal(readSwitch(row, v), harmonicNavMode({ HARMONIC_NAV_MODE: v }));
  assert.deepEqual([row.era_switch, row.restarts_mode_evidence], [false, false]);
  assert.equal(ERA_SWITCHES.includes("HARMONIC_NAV_MODE"), false);
  // right after HARMONIC_PRZ_LEVEL_MODE in the registry
  const keys = FEATURE_SWITCHES.map((e) => e.key);
  assert.equal(keys.indexOf("HARMONIC_NAV_MODE"), keys.indexOf("HARMONIC_PRZ_LEVEL_MODE") + 1);
  // the one env reader in src/
  const readers = ["src/harmonic-nav.mjs"].filter((f) => /env\?\.HARMONIC_NAV_MODE/.test(read(f)));
  assert.deepEqual(readers, ["src/harmonic-nav.mjs"]);
  assert.equal(harmonicNavInputs({}), null, "off: nothing computed");
});

test("HN2 the per-side reading: with, against, mixed, none; T2-reached and invalidated patterns contribute nothing", () => {
  const long = navSide(1, NAV, LONG, { atrH1: 10 });
  // need = max(1R, 0.75 ATR) = 10 -> 1R; the Crab's near edge 4004 is 0.4R ahead
  assert.equal(long.label, "mixed");
  assert.deepEqual(long.with, { pattern: "gartley", name: "Gartley", tf: "1H", state: "REVERSAL_CONFIRMED", progress: "none", geometry_score: 0.82, t1_r: 0.6, t2_r: 1.2, stop_beyond_invalidation: true });
  assert.deepEqual(long.against, { pattern: "crab", name: "Crab", tf: "1H", state: "PRZ_PROJECTED", geometry_score: 0.82, dist_r: 0.4, dist_atr: 0.4, need_r: 1, inside: false });
  // the 4H Bat (higher geometry) is at T2: never a `with`
  assert.notEqual(long.with.pattern, "bat");
  const short = navSide(-1, NAV, SHORT, { atrH1: 10 });
  // with: the 4H Cypher (T1 reached, not T2): T1 4010 is behind a short at 4000 (-1R), T2 3985 1.5R ahead
  assert.deepEqual([short.label, short.with.pattern, short.with.t1_r, short.with.t2_r, short.with.progress], ["mixed", "cypher", -1, 1.5, "t1_reached"]);
  // against: the 1H Gartley's PRZ below (3997.5 is 0.25R ahead of a short); the invalidated daily Shark never counts
  assert.deepEqual([short.against.pattern, short.against.dist_r], ["gartley", 0.25]);
  // stop beyond the pattern's invalidation level (recorded only): a long's stop under the level, a short's above
  // the Gartley's level is 3992.5: a long stop under it is beyond it, one above it is not
  assert.equal(navSide(1, NAV, { entry: 4000, stop: 3992 }, { atrH1: 1 }).with.stop_beyond_invalidation, true);
  assert.equal(navSide(1, NAV, { entry: 4000, stop: 3992.6 }, { atrH1: 1 }).with.stop_beyond_invalidation, false);
  // a short's stop above a bearish pattern's level is beyond it (the 4H Cypher's level is 4042)
  assert.equal(navSide(-1, NAV, { entry: 4000, stop: 4043 }, { atrH1: 10 }).with.stop_beyond_invalidation, true);
  assert.equal(navSide(-1, NAV, { entry: 4000, stop: 4041 }, { atrH1: 10 }).with.stop_beyond_invalidation, false);
  // no level, no answer
  const noLevel = navSide(1, { charts: { "60": { patterns: [pat("gartley", "Gartley", 1, "REVERSAL_CONFIRMED", [3994.5, 3997.5], { t1: 4006, t2: 4012, invalidation_level: null })] } } }, LONG, { atrH1: 10 });
  assert.equal(noLevel.with.stop_beyond_invalidation, null);
  // the plan's own zone-ahead need wins when the plan carries it: 0.3R needed, the Crab 0.4R ahead is no longer against
  assert.equal(navSide(1, NAV, { ...LONG, opposing_ahead: { need_r: 0.3 } }, { atrH1: 10 }).against, null);
  // a PRZ around the entry: distance 0, inside
  const inside = navSide(1, { charts: { "60": { patterns: [pat("crab", "Crab", -1, "D_IN_PRZ", [3998, 4006])] } } }, LONG, { atrH1: 10 });
  assert.deepEqual([inside.label, inside.against.dist_r, inside.against.inside], ["against", 0, true]);
  // a PRZ wholly behind the entry is not against
  assert.equal(navSide(1, { charts: { "60": { patterns: [pat("crab", "Crab", -1, "PRZ_PROJECTED", [3980, 3985])] } } }, LONG, { atrH1: 10 }).label, "none");
  // none: no plan, an inverted plan, no navigator, no patterns
  for (const plan of [null, {}, { entry: 4000, stop: 4010 }]) assert.equal(navSide(1, NAV, plan, { atrH1: 10 }).label, "none");
  assert.equal(navSide(1, null, LONG).label, "none");
  assert.equal(navSide(1, { charts: {} }, LONG).label, "none");
  // eligibility
  assert.equal(navWithEligible(NAV.charts["240"].patterns[0]), false, "T2 reached");
  assert.equal(navAgainstEligible(NAV.charts.D.patterns[0]), false, "INVALIDATED");
  assert.equal(navAgainstEligible({ ...NAV.charts["60"].patterns[1], state: "EXPIRED" }), false);
  assert.deepEqual(HARMONIC_NAV_LABELS, ["with", "against", "mixed", "none"]);
});

test("HN3 T1/T2 key levels: each with-eligible pattern's targets not yet reached, at the PRZ weight; nothing from T2-reached or dead", () => {
  assert.equal(HARMONIC_NAV_TARGET_WEIGHT, HARMONIC_PRZ_WEIGHT);
  assert.deepEqual(navTargetLevels(NAV), [
    { price: 4006, tf: "60", label: "harmonic Gartley T1", weight: HARMONIC_PRZ_WEIGHT },
    { price: 4012, tf: "60", label: "harmonic Gartley T2", weight: HARMONIC_PRZ_WEIGHT },
    { price: 3985, tf: "240", label: "harmonic Cypher T2", weight: HARMONIC_PRZ_WEIGHT }
  ]);
  assert.deepEqual(navTargetLevels(null), []);
});

test("HN4 the caution, the support and the stamp are price-free; the shadow trade keeps its prices beside the decision's own", () => {
  const long = navSide(1, NAV, LONG, { atrH1: 10 }), short = navSide(-1, NAV, SHORT, { atrH1: 10 });
  const c = navCaution(long), s = navSupport(long);
  assert.equal(c, "Harmonic navigator: the 1H Crab reversal zone against this side (projected) lies 0.4R ahead, inside the 1R this side needs.");
  assert.equal(s, "Harmonic navigator: a confirmed 1H Gartley reversal with this side; T1 0.6R and T2 1.2R from the entry.");
  assert.match(navSupport(short), /\(T1 already reached\)/);
  assert.match(navCaution(navSide(1, { charts: { "60": { patterns: [pat("crab", "Crab", -1, "D_IN_PRZ", [3998, 4006])] } } }, LONG, { atrH1: 10 })), /around the entry/);
  assert.equal(navCaution({ against: null }), null);
  assert.equal(navSupport({ with: null }), null);
  const stamp = harmonicNavStamp({ mode: "record", nav: NAV, sides: { long, short }, targets: navTargetLevels(NAV).length, shadow: { arm: "on", stance: "BUY", trade: { side: "BUY", entry: 4000, stop: 3990, tp: 4012, action: "ENTER_LIMIT" }, differs: true } });
  assert.deepEqual([stamp.mode, stamp.applied, stamp.target_levels, stamp.long.label, stamp.short.label], ["record", false, 3, "mixed", "mixed"]);
  assert.deepEqual(stamp.charts, { "1H": { live: 2, confirmed: 1 }, "4H": { live: 2, confirmed: 1 }, "1D": { live: 1, confirmed: 0 } });
  const { shadow, ...rest } = stamp;
  assert.doesNotMatch(JSON.stringify(rest), PRICE_SHAPED, "price-free outside the shadow trade");
  assert.equal(shadow.trade.entry, 4000, "the shadow trade keeps its prices (decision_json already holds the live trade's)");
  assert.equal(harmonicNavStamp({ mode: "on", nav: NAV, sides: { long, short } }).applied, true);
  assert.deepEqual([navLabelOf(stamp, "BUY"), navLabelOf(stamp, "SELL"), navLabelOf(stamp, "WAIT")], ["mixed", "mixed", null]);
});

// ------------------------------------------------------------------------------------------ the decision path

/** The Z0 decision around 4000 with the navigator's patterns in `mode` (or none), under env `nav`. */
function run(mode = null, navEnv = "off") {
  const inputs = { ...zoneInputs(), modes: { orbLevels: "off" }, ...(mode ? { harmonicNav: { ...NAV, mode } } : {}) };
  const strategy = se.buildStrategy(inputs);
  const env = { ...ZONE_ENV, HARMONIC_NAV_MODE: navEnv };
  const loaded = { inputs, strategy, global: zoneGlobal(), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: NOW, env });
  return { inputs, strategy, loaded, assessment, env };
}
const levelLabels = (strategy) => (strategy.key_levels?.zones ?? []).flatMap((z) => String(z.label ?? "").split(/;\s*|,\s*/));

test("HN5 off is today byte for byte; record is off plus nothing on the decision path (the stamp is added after)", () => {
  const off = run(null, "off"), rec = run("record", "record");
  assert.equal(JSON.stringify(rec.strategy), JSON.stringify(off.strategy), "the strategy (key levels, plan) unchanged");
  assert.equal(JSON.stringify(rec.assessment.guards), JSON.stringify(off.assessment.guards), "the guardrails, cautions and supports unchanged");
  const key = "OANDA:XAUUSD:15:1";
  const a = de.buildDecisionRecord({ key, barClose: "2026-11-20T13:00:00.000Z", loaded: off.loaded, assessment: off.assessment, council: null, now: NOW, env: off.env });
  const b = de.buildDecisionRecord({ key, barClose: "2026-11-20T13:00:00.000Z", loaded: rec.loaded, assessment: rec.assessment, council: null, now: NOW, env: rec.env });
  assert.equal(JSON.stringify(b), JSON.stringify(a), "the decision record itself unchanged (harmonic_nav is stamped by runDecisionEngine)");
  // the stored inputs keep the navigator's patterns so a replay can rebuild an "on" hour; absent while off
  assert.deepEqual(Object.keys(slimInputs(rec.inputs).harmonicNav), ["mode", "at", "charts"]);
  assert.equal("harmonicNav" in slimInputs(off.inputs), false);
  // the engine files are untouched
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "7e8adfa1");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});

test("HN6 on adds the caution, the support and the T1/T2 key levels, and nothing else; never a failing check", () => {
  const off = run(null, "off"), on = run("on", "on");
  // the key levels: the T1/T2 levels join the raw levels as harmonic levels (on only)
  assert.ok(!levelLabels(off.strategy).some((l) => /harmonic \w+ T[12]/.test(l)));
  assert.ok(levelLabels(on.strategy).some((l) => /harmonic Gartley T[12]/.test(l)), JSON.stringify(levelLabels(on.strategy)));
  // with the same strategy (no T1/T2 levels), "on" adds exactly one caution or support line per side and nothing else
  const sameStrategy = de.assess({ ...off.loaded, inputs: { ...off.loaded.inputs, harmonicNav: { ...NAV, mode: "on" } } }, { now: NOW, env: { ...ZONE_ENV, HARMONIC_NAV_MODE: "on" } });
  for (const [k, dir] of [["long", 1], ["short", -1]]) {
    const g0 = off.assessment.guards[k], g1 = sameStrategy.guards[k];
    const reading = navSide(dir, NAV, g1.plan, { atrH1: off.strategy.atr_h1 });
    const c = navCaution(reading), s = navSupport(reading);
    assert.deepEqual(g1.cautions, [...g0.cautions, ...(c ? [c] : [])], `${k} cautions`);
    assert.deepEqual(g1.supports ?? [], [...(g0.supports ?? []), ...(s ? [s] : [])], `${k} supports`);
    assert.deepEqual(g1.checks, g0.checks, `${k}: every check as off`);
    assert.equal(g1.allowed, g0.allowed, `${k}: allowed as off`);
    const { cautions: _c, supports: _s, ...r1 } = g1, { cautions: _c0, supports: _s0, ...r0 } = g0;
    assert.equal(JSON.stringify(r1), JSON.stringify(r0), `${k}: nothing else in the guardrails`);
  }
  assert.ok(sameStrategy.guards.long.cautions.some((x) => x.startsWith("Harmonic navigator:")) || sameStrategy.guards.short.cautions.some((x) => x.startsWith("Harmonic navigator:")) || sameStrategy.guards.long.supports.some((x) => x.startsWith("Harmonic navigator:")), "the fixture exercises a line");
  // a T2-reached or invalidated pattern alone contributes nothing, even "on"
  const dead = { mode: "on", charts: { "240": { patterns: [NAV.charts["240"].patterns[0]] }, D: { patterns: NAV.charts.D.patterns } } };
  const onDead = de.assess({ ...off.loaded, inputs: { ...off.loaded.inputs, harmonicNav: dead } }, { now: NOW, env: { ...ZONE_ENV, HARMONIC_NAV_MODE: "on" } });
  assert.equal(JSON.stringify(onDead.guards), JSON.stringify(off.assessment.guards));
  assert.equal(JSON.stringify(se.buildStrategy({ ...off.loaded.inputs, harmonicNav: dead })), JSON.stringify(off.strategy));
});

test("HN7 the shadow arm: record replays the navigator on, on replays it off, from the same council answer; off computes none", () => {
  const rec = run("record", "record");
  const sh = de.harmonicNavShadow({ loaded: rec.loaded, assessment: rec.assessment, council: null, env: rec.env, now: NOW });
  assert.equal(sh.arm, "on");
  assert.ok(["BUY", "SELL", "WAIT"].includes(sh.stance));
  assert.equal(typeof sh.differs, "boolean");
  const on = run("on", "on");
  const sh2 = de.harmonicNavShadow({ loaded: on.loaded, assessment: on.assessment, council: null, env: on.env, now: NOW });
  assert.equal(sh2.arm, "off");
  // the off arm's decision is the navigator-off decision itself
  const off = run(null, "off");
  const d = de.decide({ answer: null, guards: off.assessment.guards, strategy: off.strategy, quorum: off.assessment.quorum });
  assert.equal(sh2.stance, d.stance);
  // a council answer is replayed as it was given
  const answer = { stance: "BUY", confidence: 0.7, entry_trigger: "now", agent: null };
  const sh3 = de.harmonicNavShadow({ loaded: rec.loaded, assessment: rec.assessment, council: { answer }, env: rec.env, now: NOW });
  const d3 = de.decide({ answer, guards: de.assess({ ...rec.loaded, inputs: { ...rec.inputs, harmonicNav: { ...NAV, mode: "on" } }, strategy: se.buildStrategy({ ...rec.inputs, harmonicNav: { ...NAV, mode: "on" } }) }, { now: NOW, env: { ...rec.env, HARMONIC_NAV_MODE: "on" }, witnesses: { cards: rec.assessment.cards, quorum: rec.assessment.quorum, market: rec.assessment.market } }).guards, strategy: se.buildStrategy({ ...rec.inputs, harmonicNav: { ...NAV, mode: "on" } }), quorum: rec.assessment.quorum });
  assert.equal(sh3.stance, d3.stance);
  assert.equal(de.harmonicNavShadow({ loaded: rec.loaded, assessment: rec.assessment, env: { ...rec.env, HARMONIC_NAV_MODE: "off" } }), null);
  assert.equal(de.harmonicNavShadow({ loaded: run(null, "off").loaded, assessment: rec.assessment, env: rec.env }), null, "no patterns in the inputs");
  // runDecisionEngine stamps it once, before the insert; the caveat is in the code
  const src = read("src/decision-engine.mjs");
  assert.match(src, /record\.harmonic_nav = harmonicNavStamp\(/);
  assert.match(src, /a replay, not an independent decision/);
  assert.ok(src.indexOf("record.harmonic_nav = harmonicNavStamp(") < src.indexOf("INSERT OR IGNORE INTO engine_decisions"));
});

test("HN8 the scan: live gated patterns only, with their PR-H1 targets; the feed's 1H, 4H and daily only", () => {
  const scan = harmonicNavScan({}, { now: NOW });
  assert.deepEqual(Object.keys(scan), ["60", "240", "D"]);
  for (const c of Object.values(scan)) assert.deepEqual(c.patterns, []);
  // every kept pattern passes the PRZ gate and is live (checked on the Harmonics seed's real bars)
  return import("./support/nexus-harmonics-seed.mjs").then(({ seedSeries, NOW: SEED_NOW }) => {
    const s = seedSeries();
    const out = harmonicNavScan({ "60": s["1h"].candles, "240": s["4h"].candles, D: s["1D"].candles }, { now: SEED_NOW });
    for (const c of Object.values(out)) {
      for (const p of c.patterns) {
        assert.ok(!["INVALIDATED", "EXPIRED"].includes(p.state));
        assert.deepEqual(harmonicPrzGateFailures({ geometry_score: p.geometry_score, prz: { disjoint_projections: false, prz_width_atr: 1 } }).filter((f) => f === "geometry"), []);
        assert.ok(["none", "t1_reached", "t2_reached"].includes(p.progress));
      }
    }
  });
});

// ------------------------------------------------------------------------------------------ the step and the metrics

const H15 = 15 * 60_000;
/** 15m bars from `start` (ms): each [open, high, low, close]. */
const bars15 = (start, rows) => rows.map(([o, h, l, c], i) => ({ open_time: new Date(start + i * H15).toISOString(), close_time: new Date(start + (i + 1) * H15).toISOString(), open: o, high: h, low: l, close: c }));

test("HN9 the ledger step's outcome: the live trade, the shadow trade when it differs (else the live one's), the AMD scoring rule", () => {
  assert.equal(HARMONIC_NAV_OUTCOME_RULE, AMD_OUTCOME_RULE.id);
  const close = Date.parse("2026-11-20T13:00:00.000Z");
  // price fills at 4000, then runs to 4012 (a long's TP) without touching 3990
  const bars = bars15(close, [[4001, 4002, 3999.5, 4000.5], [4000.5, 4006, 4000, 4005], [4005, 4013, 4004, 4012], [4012, 4013, 4010, 4011]]);
  const now = close + 10 * H15;
  const trade = { side: "BUY", entry: 4000, stop: 3990, tp: 4012, action: "ENTER_LIMIT" };
  const same = harmonicNavOutcome({ stance: "BUY", bar_close: new Date(close).toISOString(), trade, shadow: { arm: "on", stance: "BUY", trade, differs: false } }, bars, { now });
  assert.equal(same.live.status, "closed");
  assert.ok(same.live.gross_r > 1.1 && same.live.net_r < same.live.gross_r, JSON.stringify(same.live));
  assert.deepEqual(same.shadow, { same_as_live: true });
  assert.equal(harmonicNavOutcomeFinal(same), true);
  // the shadow arm waited where the live one traded
  const waited = harmonicNavOutcome({ stance: "BUY", bar_close: new Date(close).toISOString(), trade, shadow: { arm: "off", stance: "WAIT", trade: null, differs: true } }, bars, { now });
  assert.equal(waited.shadow, null);
  // the shadow arm traded with a nearer target
  const nearer = harmonicNavOutcome({ stance: "BUY", bar_close: new Date(close).toISOString(), trade, shadow: { arm: "on", stance: "BUY", trade: { ...trade, tp: 4006 }, differs: true } }, bars, { now });
  assert.equal(nearer.shadow.status, "closed");
  assert.ok(nearer.shadow.gross_r < nearer.live.gross_r);
  // undecided: not final, the step comes back
  const early = harmonicNavOutcome({ stance: "BUY", bar_close: new Date(close).toISOString(), trade, shadow: null }, bars.slice(0, 1), { now: close + H15 });
  assert.equal(harmonicNavOutcomeFinal(early), false);
  // a WAIT on both arms scores nothing
  assert.deepEqual(harmonicNavOutcome({ stance: "WAIT", trade: null, shadow: { stance: "WAIT", differs: false } }, bars, { now }), { rule: HARMONIC_NAV_OUTCOME_RULE, live: null, shadow: { same_as_live: true } });
});

test("HN10 the metrics: live arm against shadow arm (trades, R, mean R) and the with / against / mixed / none split; one SELECT", () => {
  const closed = (r) => ({ status: "closed", net_r: r });
  const rows = [
    // record: the live arm is "off"; the shadow ("on") traded the same -> shares the outcome
    { stance: "BUY", nav: { mode: "record", long: { label: "with" }, short: { label: "none" }, shadow: { arm: "on", stance: "BUY", differs: false } }, outcome: { live: closed(1.5), shadow: { same_as_live: true } } },
    // record: the shadow ("on") waited where the live arm lost
    { stance: "SELL", nav: { mode: "record", long: { label: "none" }, short: { label: "against" }, shadow: { arm: "on", stance: "WAIT", differs: true } }, outcome: { live: closed(-1), shadow: null } },
    // on: the live arm is "on"; the shadow ("off") traded a different target
    { stance: "BUY", nav: { mode: "on", long: { label: "mixed" }, short: { label: "none" }, shadow: { arm: "off", stance: "BUY", differs: true } }, outcome: { live: closed(2), shadow: closed(1) } },
    // an undecided trade counts, without R
    { stance: "SELL", nav: { mode: "record", long: { label: "none" }, short: { label: "none" }, shadow: null }, outcome: { live: { status: "open", net_r: null } } },
    // a WAIT and a malformed row count nowhere
    { stance: "WAIT", nav: JSON.stringify({ mode: "record", long: { label: "none" }, short: { label: "none" } }), outcome: null },
    { stance: "BUY", nav: "not json", outcome: null }
  ];
  const m = harmonicNavMetricsOf(rows);
  assert.deepEqual([m.decisions, m.differing, m.modes], [5, 2, { record: 4, on: 1 }]);
  assert.deepEqual([m.arms.off.trades, m.arms.off.closed, m.arms.off.r, m.arms.off.mean_r], [4, 3, 1.5, 0.5]);
  assert.deepEqual([m.arms.on.trades, m.arms.on.closed, m.arms.on.r, m.arms.on.mean_r], [2, 2, 3.5, 1.75]);
  assert.deepEqual(m.arms.off.by_label.against, { trades: 1, closed: 1, r: -1, mean_r: -1 });
  assert.deepEqual(m.arms.on.by_label.with, { trades: 1, closed: 1, r: 1.5, mean_r: 1.5 });
  assert.deepEqual(m.arms.on.by_label.mixed, { trades: 1, closed: 1, r: 2, mean_r: 2 });
  assert.equal(m.caveat, HARMONIC_NAV_METRICS_CAVEAT);
  const src = read("src/harmonic-nav-metrics.mjs");
  assert.equal((src.match(/"SELECT /g) ?? []).length, 1, "one read-only SELECT");
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|CREATE)\b/);
});

test("HN11 the Gating part: price-free, the shadow's stance never its trade, texts masked; the node in the council column", () => {
  const long = navSide(1, NAV, LONG, { atrH1: 10 }), short = navSide(-1, NAV, SHORT, { atrH1: 10 });
  const stamp = harmonicNavStamp({ mode: "record", nav: NAV, sides: { long, short }, targets: 3, shadow: { arm: "on", stance: "BUY", trade: { side: "BUY", entry: 4000, stop: 3990, tp: 4012 }, differs: true } });
  const part = harmonicNavPart({ harmonic_nav: { ...stamp, cautions: { long: "a zone at 4004.5", short: null } } }, { arms: { on: { trades: 1, r: 1 } } });
  assert.deepEqual(part.shadow, { arm: "on", stance: "BUY", differs: true });
  assert.doesNotMatch(JSON.stringify(part), PRICE_SHAPED);
  assert.deepEqual([part.long.label, part.long.with.t1_r, part.long.against.dist_r, part.target_levels], ["mixed", 0.6, 0.4, 3]);
  assert.equal(harmonicNavPart(null), null);
  assert.equal(harmonicNavPart({ harmonic_nav: { mode: "off" } }), null);
  const lib = read("workers/xauusd-nexus-dashboard/ui/src/lib/gating.ts");
  assert.match(lib, /\{ k: "HARMONIC_NAV_MODE", v: swValue\(g, "HARMONIC_NAV_MODE"\), where: "fs1_page" \}/);
  assert.match(read("src/gating-view.mjs"), /harmonic_nav: harmonicNavPart\(decision, /);
});

test("HN12 record only: decision.harmonic_nav and harmonic_nav_outcome are read by no decision, guardrail, council, Omega, EA or mode-selector path", async () => {
  const { readdirSync } = await import("node:fs");
  const files = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts"));
  const readers = files.filter((f) => /harmonic_nav\b|harmonic_nav_outcome|\$\.harmonic_nav/.test(read(`src/${f}`))).sort();
  // the stamp's writer, the step, the metrics, the Gating view, the registry's text and the cron's log line only
  assert.deepEqual(readers, ["decision-engine.mjs", "feature-switches.mjs", "gating-view.mjs", "harmonic-nav-metrics.mjs", "harmonic-nav-step.mjs", "harmonic-nav.mjs", "index.ts"]);
  // the decision engine only writes it (after buildDecisionRecord, before the insert); it never reads it back
  const code = read("src/decision-engine.mjs").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\.harmonic_nav\b(?!\s*=)/);
  for (const f of ["src/ea-signal.mjs", "src/omega-engine.mjs", "src/aether-push.mjs", "src/mode-shadow.mjs", "src/mode-shadow-record.mjs", "src/strategy-engine.mjs", "src/key-level-agent.mjs"]) {
    assert.doesNotMatch(read(f), /harmonic_nav/, f);
  }
  // AGENTS.md lists it among the record-only stores
  assert.match(read("AGENTS.md"), /decision\.harmonic_nav/);
});
