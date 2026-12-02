// PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE, src/smc-zone-ahead.mjs): the SMC order blocks as a zone_ahead of their own and as
// key-level confluence. SZA-1..4 the rules (switch, quality, geometry, the 2026-12-02 16:45Z incident's geometry);
// SZA-5..7 "record" is byte-equal to "off" on the frozen production capture of 2026-11-20 22:00 (strategy, key levels,
// guardrails, the council's evidence and messages, the decision, the EA signal, the management fields, the stored row
// and the plan learner's rows) and on the Z0 fixture's SELL; SZA-8..9 "on" (the check, the trade gate, the key levels);
// SZA-10..11 the Gating part (read only, no price); SZA-12 the hashes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as pl from "../src/plan-learning.mjs";
import { TF_WEIGHT } from "../src/key-level-agent.mjs";
import { zoneAhead, ZONE_NEED } from "../src/zone-types.mjs";
import { ZONE_HOLDABLE } from "../src/zone-readings.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { guardrailIds } from "../src/doctrine-facts.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { GATING_FS1_CONTROLS, smcZoneAheadPart, smcZoneAheadTally, readGatingView, SMC_ZA_TALLY_SQL } from "../src/gating-view.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import {
  smcZoneAheadMode, obQuality, smcObZones, smcObInputs, smcObLevels, smcZoneAhead, smcZoneAheadCheck, smcZoneAheadRecord,
  SMC_OB_RULES, SMC_OB_TF_WEIGHT, SMC_OB_CHARTS, SMC_ZONE_AHEAD_CHECK, SMC_ZONE_AHEAD_VERSION
} from "../src/smc-zone-ahead.mjs";
import { zoneInputs, ZONE_ENV, CLOSE, NOW } from "./support/zone-types-fixture.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";

const Z2 = Object.freeze({ ZONE_PRIORITY: "on", ZONE_AIM_OFF: "tp,stop,factor", ZONE_AHEAD_MODE: "trend" });
const M15 = 15 * 60_000, H1 = 3_600_000;
const KEY = `OANDA:XAUUSD:15:${Date.parse(CLOSE) - M15}`;
const SELL = Object.freeze({ answer: { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "market", target: "tp1", summary: "Decision SELL, bias bearish: the witnesses lean bearish.", reasons: ["The witnesses lean bearish."], risks: [], weighed: ["D1"] } });
const row = (key, lean, action = "WAIT", at = CLOSE) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const bearGlobal = (at = CLOSE) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const without = (o, k) => { const { [k]: _drop, ...rest } = o; return rest; };
const s = (v) => JSON.stringify(v);

// A demand or supply OB as analyzeBars gives it (prices on a unit scale: entry 4000, ATR 10).
const ob = (over = {}) => ({ state: "active", side: "demand", tier: "swing", top: 3995, bottom: 3990, mitigation_pct: 0, buy_pct: null, vol_total: null, origin_time: Date.parse("2026-12-02T12:00:00Z"), ...over });
const zonesOf = (list, tf = "15") => smcObZones({ [tf]: { order_blocks: list } });
const SHORT = Object.freeze({ entry: 4000, stop: 4010 });

// ---------------------------------------------------------------- the rules

test("SZA-1 the switch: off by default, record deployed (wrangler.jsonc), an FS1 row on Gating; its own check, never held by the breaker, no rule_version token", () => {
  assert.equal(smcZoneAheadMode({}), "off");
  assert.equal(smcZoneAheadMode({ SMC_ZONE_AHEAD_MODE: " ON " }), "on");
  assert.equal(smcZoneAheadMode({ SMC_ZONE_AHEAD_MODE: "record" }), "record");
  assert.equal(smcZoneAheadMode({ SMC_ZONE_AHEAD_MODE: "trend" }), "off", "an unknown value reads off");
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"SMC_ZONE_AHEAD_MODE": "record",/);
  const e = FEATURE_SWITCHES.find((x) => x.key === "SMC_ZONE_AHEAD_MODE");
  assert.deepEqual([e.group, [...e.values], e.default_value, e.config_value, e.write, e.zone_hold, e.era_switch], ["zones", ["on", "record", "off"], "off", "record", "feature-switch", null, false]);
  assert.ok(GATING_FS1_CONTROLS.includes("SMC_ZONE_AHEAD_MODE"));
  assert.ok(!ZONE_HOLDABLE.includes(SMC_ZONE_AHEAD_CHECK), "the zone-priority breaker cannot hold it");
  for (const m of ["off", "record", "on"]) assert.equal(ruleVersionOf({ ...Z2, SMC_ZONE_AHEAD_MODE: m }), "tp1_kz:on+zone_ahead@1", `${m}: the breaker's rule version is untouched`);
  // The Key Level Agent's timeframe weights, and the Structure view's charts without 5m.
  for (const [tf, w] of Object.entries(SMC_OB_TF_WEIGHT)) assert.equal(TF_WEIGHT[tf], w, tf);
  assert.deepEqual(SMC_OB_CHARTS.map((c) => c.interval), ["15m", "1h", "4h", "1D"]);
  assert.deepEqual([SMC_OB_RULES.min_score, ZONE_NEED.risk, ZONE_NEED.atr], [1, 1, 0.75]);
});

test("SZA-2 quality: q_mit x q_vol x q_tier, bounded in [0.30, 1.25]; weights and scores bounded", () => {
  assert.deepEqual(obQuality(ob()), { quality: 1, q_mit: 1, q_vol: 1, q_tier: 1, dominance: null }, "unmitigated swing, no MT5 volume");
  assert.deepEqual(obQuality(ob({ tier: "internal" })).quality, 0.8);
  assert.deepEqual(obQuality(ob({ mitigation_pct: 0.5 })).quality, 0.75, "half traded: 1 - 0.5 x 0.5");
  // #803's split: a Demand OB's dominance is buy_pct, a Supply OB's 1 - buy_pct.
  assert.deepEqual(obQuality(ob({ buy_pct: 0.72, vol_total: 1000 })), { quality: 1.22, q_mit: 1, q_vol: 1.22, q_tier: 1, dominance: 0.72 });
  assert.deepEqual(obQuality(ob({ side: "supply", buy_pct: 0.72, vol_total: 1000 })), { quality: 0.78, q_mit: 1, q_vol: 0.78, q_tier: 1, dominance: 0.28 });
  assert.equal(obQuality(ob({ buy_pct: 0.1, vol_total: 1000 })).q_vol, 0.75, "the floor");
  assert.equal(obQuality(ob({ buy_pct: 1, vol_total: 1000 })).q_vol, 1.25, "the cap");
  assert.equal(obQuality(ob({ buy_pct: 0.9, vol_total: 0 })).dominance, null, "no volume, no dominance");
  let lo = Infinity, hi = -Infinity;
  for (const tier of ["swing", "internal"]) for (const m of [0, 0.3, 0.7, 0.999]) for (const b of [null, 0, 0.25, 0.5, 0.75, 1]) for (const side of ["demand", "supply"]) {
    const q = obQuality(ob({ tier, mitigation_pct: m, buy_pct: b, vol_total: b == null ? null : 10, side })).quality;
    lo = Math.min(lo, q); hi = Math.max(hi, q);
  }
  assert.ok(lo >= 0.3 && hi <= 1.25, `${lo}..${hi}`);
  // Scores: x the timeframe weight; strong at >= 1.0. The key-level weight 0.7 x quality is in [0.21, 0.875].
  const z = smcObZones({ "15": { order_blocks: [ob({ tier: "internal" })] }, "60": { order_blocks: [ob({ tier: "internal" })] }, D: { order_blocks: [ob({ mitigation_pct: 0.9, tier: "internal" })] } });
  assert.deepEqual(z.map((x) => [x.tf, x.score, x.strong]), [["15", 0.8, false], ["60", 1.2, true], ["D", 1.1, true]]);
  for (const l of smcObLevels(z)) assert.ok(l.weight >= 0.21 && l.weight <= 0.875);
  assert.deepEqual(smcObLevels(zonesOf([ob()])).map((l) => [l.price, l.tf, l.label, l.weight]), [[3995, "15", "SMC demand order block top", 0.7], [3990, "15", "SMC demand order block bottom", 0.7]]);
  // Breakers, mitigated and malformed boxes are left out.
  assert.equal(zonesOf([ob({ state: "mitigated" }), ob({ side: "demand_breaker" }), ob({ top: 3990, bottom: 3995 })]).length, 0);
});

test("SZA-3 the geometry: a strong Demand OB inside max(1R, 0.75 ATR) under a short blocks, with the trend too; a weaker one only against the trend; beyond the room or behind the entry, none; the variants", () => {
  const at = (top, over = {}) => zonesOf([ob({ top, bottom: top - 5, ...over })]);
  const v = (zones, plan = SHORT, trend = null) => smcZoneAhead(plan, zones, { dir: -1, atrH1: 10, trend });
  // need = max(1 x 10, 0.75 x 10) = 10 (1R).
  assert.deepEqual([v(at(3995)).block, v(at(3995)).ob.room_r, v(at(3995)).ob.room_atr], [true, 0.5, 0.5]);
  assert.equal(v(at(3989)).block, false, "1.1R away: room enough");
  assert.equal(v(at(4012, { bottom: 4005 })).block, false, "above a short's entry: not ahead");
  assert.deepEqual([v(at(4003)).block, v(at(4003)).ob.inside, v(at(4003)).ob.room_r], [true, true, 0], "the entry inside the OB");
  // A weaker OB (an internal 15m one without volume: score 0.8) keeps Z2's trend exemption.
  const weakWith = v(at(3995, { tier: "internal" }), SHORT, -0.5);
  assert.deepEqual([weakWith.block, weakWith.by, weakWith.ob, weakWith.nearest.score, weakWith.variants], [false, null, null, 0.8, { exempt_all: false, exempt_none: true }], "with the trend: exempt");
  const weakAgainst = v(at(3995, { tier: "internal" }), SHORT, 0.5);
  assert.deepEqual([weakAgainst.block, weakAgainst.by, weakAgainst.ob.strong, weakAgainst.variants], [true, "counter_trend", false, { exempt_all: true, exempt_none: true }], "against the trend: blocks");
  assert.equal(v(at(3995, { tier: "internal" })).by, "counter_trend", "an unknown trend is not with the trade (Z2's rule)");
  assert.match(smcZoneAheadCheck(weakAgainst, -1).detail, /^a weaker 15m internal Demand order block \(quality 0\.8, score 0\.8\) lies 0\.5 ATR ahead of the short entry \(0\.5R\), short of the 1R it needs, and the trend is not with the trade$/);
  assert.equal(smcZoneAheadCheck(weakWith, -1).detail, "no strong Demand order block ahead of the short entry; a weaker order block inside that room is exempt with the trend");
  // A strong one has no exemption; the variants record what Z2's two rules would have done.
  const withTrend = v(at(3995), SHORT, -0.5);
  assert.deepEqual([withTrend.block, withTrend.by, withTrend.with_trend, withTrend.variants], [true, "strong", true, { exempt_all: false, exempt_none: true }], "no trend exemption for a strong OB");
  assert.deepEqual(v(at(3989), SHORT, 0.5).variants, { exempt_all: false, exempt_none: false }, "room enough: no variant blocks");
  // The long mirror: a Supply OB above the entry.
  const long = smcZoneAhead({ entry: 4000, stop: 3990 }, zonesOf([ob({ side: "supply", top: 4010, bottom: 4004 })]), { dir: 1, atrH1: 10 });
  assert.deepEqual([long.block, long.ob.side, long.ob.room_r], [true, "supply", 0.4]);
  assert.equal(smcZoneAhead({ entry: 4000, stop: 3990 }, at(3995), { dir: 1, atrH1: 10 }).ob, null, "a Demand OB never blocks a long");
  assert.equal(smcZoneAhead({ entry: 4000 }, at(3995), { dir: -1, atrH1: 10 }), null, "no stop, no verdict");
  // The nearest strong OB is the one that counts, not the strongest.
  const two = v([...at(3989), ...zonesOf([ob({ top: 3995, bottom: 3992, tier: "internal" })], "240")]);
  assert.deepEqual([two.block, two.ob.tf, two.ob.room_r], [true, "4H", 0.5]);
  const c = smcZoneAheadCheck(v(at(3995)), -1);
  assert.deepEqual(c, { pass: false, detail: "a strong 15m swing Demand order block (quality 1, score 1) lies 0.5 ATR ahead of the short entry (0.5R), short of the 1R it needs (a strong one: no trend exemption)" });
  assert.doesNotMatch(c.detail, PRICE_LIKE);
});

test("SZA-4 the 2026-12-02 16:45Z incident's geometry: Z2's 'trend' exempts the with-trend SELL; the SMC check blocks it", () => {
  // Recorded (decision OANDA:XAUUSD:15:1796229000000, price-free): the SELL's opposing demand zone 1.14 ATR ahead = 0.75R
  // against need 1R, trend lean -0.28 (with the trade). Rebuilt on a unit scale: ATR 10, risk 15.2 (0.75R = 11.4 = 1.14 ATR).
  const plan = { entry: 4000, stop: 4015.2 };
  const zone = [{ low: 3980, high: 3988.6, zone_type: "demand", zone_strength: "medium", zone_freshness: "worn", zone_rank: "qualified" }];
  const z2 = zoneAhead(plan, zone, { dir: -1, atrH1: 10, trend: -0.28 });
  assert.deepEqual([z2.room_r, z2.room_atr, z2.need_r, z2.with_trend, z2.would_block], [0.75, 1.14, 1, true, false], "Z2 'trend' passes it");
  // The 15m swing Demand OB with about 72% buy volume, in the same place (MT5 volume).
  const smc = smcZoneAhead(plan, zonesOf([ob({ top: 3988.6, bottom: 3980, buy_pct: 0.72, vol_total: 5000, mitigation_pct: 0.1 })]), { dir: -1, atrH1: 10, trend: -0.28 });
  assert.deepEqual([smc.block, smc.by, smc.ob.room_r, smc.ob.room_atr, smc.ob.dominance, smc.ob.quality, smc.with_trend], [true, "strong", 0.75, 1.14, 0.72, 1.159, true]);
  assert.deepEqual(smc.variants, { exempt_all: false, exempt_none: true }, "a trend exemption for every OB would have let it through, as Z2's 'trend' did");
  assert.match(smcZoneAheadCheck(smc, -1).detail, /^a strong 15m swing Demand order block \(quality 1\.159, score 1\.159\) lies 1\.14 ATR ahead of the short entry \(0\.75R\), short of the 1R it needs \(a strong one: no trend exemption\)$/);
});

// ---------------------------------------------------------------- record is byte-equal to off

/** Synthetic MT5 15m bars: a decline, a demand OB's down candle, a rally (BOS up) and a pullback, with tick volume. */
function mt5Bars(n = 120, end = Date.parse(CLOSE)) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = end - (n - 1 - i) * M15;
    const wave = 4000 + 12 * Math.sin(i / 6) + (i > 80 ? (i - 80) * 0.9 : 0);
    const o = wave + (i % 2 ? 1.2 : -1.2), c = wave - (i % 2 ? 1.2 : -1.2);
    out.push({ open_time: new Date(t - M15).toISOString(), close_time: new Date(t).toISOString(), open: o, high: Math.max(o, c) + 1.5, low: Math.min(o, c) - 1.5, close: c, volume: 100 + (i % 7) * 10, src: "mt5" });
  }
  return out;
}

test("SZA-5 the inputs: off reads nothing; record and on analyse the full series with the Structure view's profile (bars closed by now only)", () => {
  assert.equal(smcObInputs("off", { "15": mt5Bars() }, { now: NOW }), null);
  const r = smcObInputs("record", { "15": mt5Bars() }, { now: NOW });
  assert.deepEqual([r.mode, r.charts], ["record", { "15m": 120, "1H": 0, "4H": 0, daily: 0 }]);
  assert.ok(r.zones.length >= 1, "OBs found");
  assert.ok(r.zones.every((z) => z.tf === "15" && (z.side === "demand" || z.side === "supply") && z.dominance != null), "MT5 volume gives a dominance");
  // A bar closing after `now` is never read (no lookahead).
  const later = smcObInputs("record", { "15": [...mt5Bars(), ...mt5Bars(4, Date.parse(CLOSE) + 4 * M15).map((b) => ({ ...b, close: b.close + 50, high: b.high + 50 }))] }, { now: NOW });
  assert.equal(s(later.zones), s(r.zones));
  assert.deepEqual(smcObInputs("on", {}, { now: NOW }).zones, [], "no bars, no OB");
});

/** The frozen capture through one decision run per mode (SELECT-only production data: rooms, HUDs, 60 bars per chart). */
async function captureRun(mode, council = null) {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const env = { ...ZONE_ENV, ...Z2, ...(mode ? { SMC_ZONE_AHEAD_MODE: mode } : {}) };
  const smcOb = smcObInputs(smcZoneAheadMode(env), { "15": slim.m15Bars, "60": slim.h1Bars, "240": slim.h4Bars, D: slim.d1Bars }, { now: slim.now });
  const inputs = { ...slim, ...(smcOb ? { smcOb } : {}) };
  const close = new Date(Math.floor(slim.now / M15) * M15).toISOString();
  const strategy = se.buildStrategy(inputs);
  const loaded = { inputs, strategy, global: bearGlobal(close), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: slim.now, env });
  const key = `OANDA:XAUUSD:15:${Date.parse(close) - M15}`;
  const record = de.buildDecisionRecord({ key, barClose: close, loaded, assessment, council, now: slim.now, env });
  const evidence = de.councilEvidence({ barClose: close, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards });
  const signal = ea.eaSignalFromDecision({ decision: record, now: slim.now });
  pl.resetPlanLearningSchemaCacheForTests?.(); de.resetDecisionSchemaCacheForTests?.();
  const run = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { throw new Error("model down"); } }, ...env };
  await run.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
  await de.runDecisionEngine(run, { barClose: close, now: slim.now, clock: () => slim.now + 5_000, loaded });
  const stored = JSON.parse(run.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get()?.decision_json ?? "null");
  return { slim, strategy, assessment, record, evidence, messages: de.councilMessages(evidence), signal, management: ea.managementFields(record), stored };
}

test("SZA-6 record is byte-equal to off on the frozen 2026-11-20 22:00 production capture: strategy, key levels, guardrails, evidence, the decision, the EA signal, management, the stored row", async () => {
  for (const council of [null, SELL]) {
    const off = await captureRun("off", council), rec = await captureRun("record", council), none = await captureRun(null, council);
    assert.equal(s(none.record), s(off.record), "unset reads off");
    assert.equal(s(without(rec.strategy, "smc_ob")), s(off.strategy), "the strategy (key levels, plan) is off's");
    assert.equal(s(rec.strategy.key_levels), s(off.strategy.key_levels));
    for (const side of ["long", "short"]) assert.equal(s(rec.assessment.guards[side]), s(off.assessment.guards[side]), side);
    assert.equal(s(rec.evidence), s(off.evidence), "the council's evidence");
    assert.equal(s(rec.messages), s(off.messages), "the council's messages");
    assert.equal(s(without(rec.record, "smc_zone_ahead")), s(off.record), "the decision record, but for smc_zone_ahead");
    assert.equal(rec.record.stance, off.record.stance);
    assert.equal(s(rec.record.trade), s(off.record.trade));
    assert.equal(s(rec.signal), s(off.signal), "the EA signal (and so Omega's input)");
    assert.equal(s(rec.management), s(off.management));
    assert.equal(s(without(rec.stored, "smc_zone_ahead")), s(without(off.stored, "smc_zone_ahead")), "the stored decision");
    assert.equal(off.record.smc_zone_ahead, undefined);
    // The record: price-free, the capture's OBs (only supply OBs in its 60 bars: a SELL-trend hour).
    const z = rec.record.smc_zone_ahead;
    assert.deepEqual([z.version, z.mode, z.obs.demand, z.obs.supply, z.confluence.applied], [SMC_ZONE_AHEAD_VERSION, "record", 0, 8, false]);
    assert.equal(z.long.block, false);
    assert.equal(z.short.ob, null, "no Demand OB under the short");
    assert.doesNotMatch(s(z).replace(/"origin_ms":\d+/g, ""), PRICE_LIKE, "no price in the record");
    assert.equal(s(rec.stored.smc_zone_ahead), s(z), "stored as built");
  }
});

/** The Z0 fixture's bear decision with OB inputs: the SELL trades (Z2 off), and a strong Demand OB sits right under it. */
function bearRun(mode, extraEnv = {}) {
  const env = { ...ZONE_ENV, ...extraEnv, ...(mode ? { SMC_ZONE_AHEAD_MODE: mode } : {}) };
  const base = zoneInputs();
  const probe = se.buildStrategy(base);
  const plan = se.planForDirection(probe, -1, {});
  // A 1H swing Demand OB 0.3 ATR under the short's entry (the fixture's own entry and ATR; prices stay in memory).
  const atr = probe.atr_h1, top = plan.entry - 0.3 * atr;
  const smcOb = mode === "record" || mode === "on" ? { mode, at: CLOSE, charts: { "15m": 0, "1H": 1, "4H": 0, daily: 0 }, zones: zonesOf([ob({ top, bottom: top - 0.5 * atr, buy_pct: 0.7, vol_total: 900 })], "60") } : null;
  const inputs = { ...base, ...(smcOb ? { smcOb } : {}) };
  const strategy = se.buildStrategy(inputs);
  const loaded = { inputs, strategy, global: bearGlobal(), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: NOW, env });
  const record = de.buildDecisionRecord({ key: KEY, barClose: CLOSE, loaded, assessment, council: SELL, now: NOW, env });
  const evidence = de.councilEvidence({ barClose: CLOSE, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards });
  return { strategy, assessment, record, evidence, signal: ea.eaSignalFromDecision({ decision: record, now: NOW }), management: ea.managementFields(record) };
}

test("SZA-7 record on a traded SELL: the stance, trade, evidence, EA signal and management are off's; the record says the check would block it, which OB and how far", () => {
  const off = bearRun("off"), rec = bearRun("record");
  assert.equal(off.record.stance, "SELL", "the fixture's SELL trades");
  assert.equal(s(without(rec.strategy, "smc_ob")), s(off.strategy));
  assert.equal(s(rec.evidence), s(off.evidence));
  assert.equal(s(without(rec.record, "smc_zone_ahead")), s(off.record));
  assert.equal(s(rec.signal), s(off.signal));
  assert.equal(s(rec.management), s(off.management));
  const z = rec.record.smc_zone_ahead;
  assert.equal(z.outcome, "would_block");
  assert.deepEqual([z.trade.side, z.trade.block, z.trade.ob.tf, z.trade.ob.side, z.trade.ob.tier, z.trade.ob.room_atr, z.trade.ob.dominance], ["SELL", true, "1H", "demand", "swing", 0.3, 0.7]);
  assert.equal(z.short.block, true, "the short side's plan too");
  assert.equal(z.long.ob, null);
  assert.doesNotMatch(s(z).replace(/"origin_ms":\d+/g, ""), PRICE_LIKE);
  assert.ok(!rec.record.guardrails.short.checks.some((c) => c.id === SMC_ZONE_AHEAD_CHECK), "record adds no check");
});

// ---------------------------------------------------------------- on

test("SZA-8 on: the smc_zone_ahead check closes the short side, the SELL becomes WAIT, and the record says blocked; the OB levels join the key levels", () => {
  const on = bearRun("on");
  const c = on.record.guardrails.short.checks.find((x) => x.id === SMC_ZONE_AHEAD_CHECK);
  assert.equal(c.pass, false);
  assert.match(c.detail, /^a strong 1H swing Demand order block \(quality 1\.2, score 1\.8\) lies 0\.3 ATR ahead of the short entry/);
  assert.equal(on.record.guardrails.long.checks.find((x) => x.id === SMC_ZONE_AHEAD_CHECK).pass, true);
  assert.equal(on.record.stance, "WAIT");
  assert.ok(on.record.overruled.failed.some((f) => f.check === SMC_ZONE_AHEAD_CHECK));
  assert.equal(on.record.trade, null);
  assert.equal(on.record.smc_zone_ahead.outcome, "no_trade", "the side's guardrail held it before a trade was formed");
  assert.equal(on.record.smc_zone_ahead.confluence.applied, true);
  const members = on.strategy.key_levels.zones.flatMap((z) => z.members ?? []).filter((m) => /SMC demand order block/.test(m.label));
  assert.ok(members.length >= 1 && members.every((m) => m.kind === "order block"), "the OB levels join in the order block family");
  // The EA signal carries the WAIT (no entry).
  assert.notEqual(on.signal.action, "ENTER_MARKET");
});

test("SZA-9 on: the trade gate catches a trade whose own plan (an agent's at market) enters in front of a strong OB even when the side's plan passed", () => {
  const plan = { entry: 4000, stop: 4010, tp1: 3980, tp2: 3970, rrr: { tp1: 2, tp2: 3 }, risk: 10, at_level: true, entry_note: "e", stop_note: "s", tp1_note: "t1", tp2_note: "t2" };
  const side = (allowed) => ({ allowed, checks: [], plan, vetoes: [], cautions: [], supports: [], min_rrr: 1.5, target_rule: "rrr" });
  const guards = { long: side(false), short: side(true) };
  const quorum = { long_share: 0.1, short_share: 0.8, neutral_share: 0.1, score: -0.6, bias: "BEARISH" };
  const zones = zonesOf([ob({ top: 3996, bottom: 3990 })]);
  const strategyOf = (mode) => ({ smc_ob: { mode, zones, atr_h1: 10, trend: -0.4, levels: 2 } });
  const rec = de.decide({ answer: SELL.answer, guards, strategy: strategyOf("record"), quorum });
  assert.deepEqual([rec.stance, rec.trade?.side, rec.smc_zone_ahead], ["SELL", "SELL", undefined], "record: the SELL stands");
  assert.equal(smcZoneAheadRecord(strategyOf("record"), guards, rec).outcome, "would_block");
  const on = de.decide({ answer: SELL.answer, guards, strategy: strategyOf("on"), quorum });
  assert.deepEqual([on.stance, on.trade, on.overruled.by, on.overruled.failed[0].check], ["WAIT", null, "guardrail", SMC_ZONE_AHEAD_CHECK]);
  const r = smcZoneAheadRecord(strategyOf("on"), guards, on);
  assert.deepEqual([r.outcome, r.trade.side, r.trade.block, r.trade.ob.room_r], ["blocked", "SELL", true, 0.4]);
  // Off (no smc_ob): decide is as before.
  assert.equal(s(de.decide({ answer: SELL.answer, guards, strategy: {}, quorum })), s(rec));
  // The doctrine's guardrail ids list the check only under on.
  assert.ok(guardrailIds({ SMC_ZONE_AHEAD_MODE: "on" }).includes(SMC_ZONE_AHEAD_CHECK));
  assert.deepEqual(guardrailIds({ SMC_ZONE_AHEAD_MODE: "record" }), guardrailIds({}));
});

// ---------------------------------------------------------------- the Gating part

test("SZA-10 Gating: the latest record and a 7-day tally, words, scores, ATR and R only", () => {
  const z = bearRun("record").record.smc_zone_ahead;
  const part = smcZoneAheadPart({ smc_zone_ahead: z });
  assert.deepEqual([part.mode, part.outcome, part.trade.side, part.trade.block, part.trade.ob.tf, part.obs.strong_demand], ["record", "would_block", "SELL", true, "1H", 1]);
  assert.deepEqual([part.trade.by, part.trade.variants], ["strong", { exempt_all: true, exempt_none: true }], "a counter-trend SELL: every variant blocks it");
  assert.equal(smcZoneAheadPart({}), null);
  assert.equal(smcZoneAheadPart({ smc_zone_ahead: { ...z, outcome: "<b>", trade: { ...z.trade, ob: { ...z.trade.ob, side: "1234.5" } } } }).outcome, null);
  assert.equal(smcZoneAheadPart({ smc_zone_ahead: { ...z, trade: { ...z.trade, ob: { ...z.trade.ob, side: "4012.50" } } } }).trade.ob.side, null);
  const t = smcZoneAheadTally([{ outcome: "would_block", side: "SELL", n: 3, long_plan_blocks: 0, short_plan_blocks: 3, trade_exempt_all_blocks: 1, trade_exempt_none_blocks: 3 }, { outcome: "would_pass", side: "BUY", n: 2, long_plan_blocks: 1, short_plan_blocks: 0 }, { outcome: "no_trade", side: null, n: 5, long_plan_blocks: 1, short_plan_blocks: 2 }]);
  assert.deepEqual([t.decisions, t.outcomes.would_block, t.by_side.SELL.would_block, t.by_side.BUY.would_pass, t.outcomes.no_trade, t.long_plan_blocks, t.short_plan_blocks], [10, 3, 3, 2, 5, 2, 5]);
  assert.deepEqual(t.variants, { exempt_all: 1, exempt_none: 3 }, "the trades each exemption variant would have blocked");
  assert.match(SMC_ZA_TALLY_SQL, /^SELECT /);
});

test("SZA-11 Gating: readGatingView carries smc_zone_ahead through the read-only env (one SELECT, no write)", async () => {
  const z = bearRun("record").record.smc_zone_ahead;
  const decision = { decision_key: KEY, bar_close: CLOSE, stance: "SELL", smc_zone_ahead: z };
  const sqls = [];
  const DB = { prepare: (sql) => { sqls.push(sql); const st = { bind: () => st, first: async () => null, all: async () => ({ results: sql.includes("smc_zone_ahead") ? [{ outcome: "would_block", side: "SELL", n: 4, long_plan_blocks: 0, short_plan_blocks: 4 }] : [] }), run: async () => { throw new Error("write"); } }; return st; } };
  const writes = [];
  const SIGNAL_CACHE = { get: async (k) => (k === de.DECISION_LATEST_KEY ? JSON.stringify(decision) : null), put: async (k) => { writes.push(k); }, delete: async (k) => { writes.push(k); }, list: async () => ({ keys: [] }) };
  const v = await readGatingView({ DB, SIGNAL_CACHE, SMC_ZONE_AHEAD_MODE: "record" }, { now: NOW });
  assert.deepEqual([v.smc_zone_ahead.latest.outcome, v.smc_zone_ahead.latest.trade.ob.room_atr, v.smc_zone_ahead.recent.outcomes.would_block, v.smc_zone_ahead.recent.by_side.SELL.would_block], ["would_block", 0.3, 4, 4]);
  assert.ok(sqls.every((q) => /^\s*(SELECT|WITH)\b/i.test(q)), "SELECT only");
  assert.deepEqual(writes, []);
  assert.doesNotMatch(s(v.smc_zone_ahead).replace(/"origin_ms":\d+/g, ""), PRICE_LIKE);
});

test("SZA-12 the hashes: ENGINE_CODE_HASH 3973a408… and ENGINE_BEHAVIOUR_HASH 88a589e8… do not move (no hashed engine function changes; no new era)", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "3973a408e1d0a2a302f3d67f99ba9d07c240f9948b0ace949f41bbf4f6ed17e5");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});
