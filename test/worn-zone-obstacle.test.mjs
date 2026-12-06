// WORN_ZONE_OBSTACLE_MODE (src/worn-zone-obstacle.mjs; owner 2026-12-04, "Worn zone bukan penghalang"): a worn zone stays
// displayed but is no obstacle for zone_ahead, smc_zone_ahead, room (the squeeze) or D2's TP1. off is byte-equal, record
// adds decision.worn_zone_obstacle only, on decides with worn zones out of the way and a fresh zone blocking as before.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import {
  withQuorum, trendExempt, isInternal15, zoneSkip, TREND_EXEMPT_SHARE,
  WORN_ZONE_OBSTACLE_MODES, WORN_ZONE_OBSTACLE_RULE_TOKEN, wornZoneObstacleMode, wornZoneObstacleRuleToken, wornSkipped, isWornZone,
  wornObFlags, wornZoneObstacleReading, obstacleObs, wornZoneObstacleRecord
} from "../src/worn-zone-obstacle.mjs";
import { zoneAhead, zoneAheadCheck } from "../src/zone-types.mjs";
import { smcObZones, smcVerdictOf } from "../src/smc-zone-ahead.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";

const M15 = 15 * 60_000;
const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
// Z2 alone (zone_ahead in its 'trend' rule, every Z2b aim rule off), as test/zone-ahead.test.mjs pins it.
const ZONE_ON = Object.freeze({ ZONE_PRIORITY: "on", ZONE_AIM_OFF: "tp,stop,factor", ZONE_AHEAD_MODE: "trend" });
const QUORUM = Object.freeze({ long_share: 0.8, short_share: 0.1, neutral_share: 0.1, score: 0.6, bias: "BULLISH" });
const build = (mode) => se.buildStrategy({ ...SLIM, ...(mode ? { env: { WORN_ZONE_OBSTACLE_MODE: mode } } : {}) });
const without = (o, k) => { const { [k]: _x, ...rest } = o; return rest; };
const zoneCheck = (g) => g.checks.find((c) => c.id === "zone_ahead") ?? null;
const PRICE_LIKE = /"(low|high|entry|stop|price|tp1|tp2)":\s*\d/;

test("WZ-1 the switch: off (code default) | record (wrangler) | on (the owner's flip); FS1 plans row; the rule token only under on", () => {
  assert.deepEqual([...WORN_ZONE_OBSTACLE_MODES], ["off", "record", "on"]);
  for (const [raw, want] of [[undefined, "off"], ["", "off"], ["x", "off"], ["RECORD", "record"], [" on ", "on"], ["off", "off"]]) assert.equal(wornZoneObstacleMode({ WORN_ZONE_OBSTACLE_MODE: raw }), want);
  assert.equal(wornZoneObstacleRuleToken({ WORN_ZONE_OBSTACLE_MODE: "record" }), null);
  assert.equal(wornZoneObstacleRuleToken({ WORN_ZONE_OBSTACLE_MODE: "on" }), WORN_ZONE_OBSTACLE_RULE_TOKEN);
  assert.ok(ruleVersionOf({ WORN_ZONE_OBSTACLE_MODE: "on" }).endsWith("+worn_zone_obstacle:on+witness_rule@sw1b"), "SW1 / SW1b: the witness rule's token last");
  assert.equal(ruleVersionOf({ WORN_ZONE_OBSTACLE_MODE: "record" }), ruleVersionOf({}));
  const sw = switchByKey("WORN_ZONE_OBSTACLE_MODE");
  assert.equal(sw.group, "plans");
  assert.equal(sw.default_value, "off");
  assert.equal(sw.config_value, "record");
  assert.equal(sw.restarts_mode_evidence, true);
  assert.match(sw.description, /Worn zone bukan penghalang/);
  assert.match(sw.description, /restarts the mode evidence/);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"WORN_ZONE_OBSTACLE_MODE": "record"/);
});

test("WZ-2 the worn mark is the zone typing's, wherever a zone carries it; the OBs get it from the same rule on the closed 15m bars", () => {
  assert.equal(isWornZone({ ds: { freshness: "worn" } }), true);
  assert.equal(isWornZone({ zone_freshness: "worn" }), true);
  assert.equal(isWornZone({ worn: true }), true);
  for (const z of [{ ds: { freshness: "tested" } }, { zone_freshness: "fresh" }, {}, null]) assert.equal(isWornZone(z), false);
  // 41 closed 15m bars; a box at 100-101 entered 3 times (bars 5, 15 and 25 back, ≥ 3 apart), another never.
  const t0 = Date.parse("2026-12-04T00:00:00Z");
  const bars = Array.from({ length: 41 }, (_, i) => {
    const back = 40 - i, inside = [5, 15, 25].includes(back);
    return { open_time: new Date(t0 + i * M15).toISOString(), close_time: new Date(t0 + (i + 1) * M15).toISOString(), high: inside ? 100.5 : 110, low: inside ? 99.5 : 105 };
  });
  const now = Date.parse(bars.at(-1).close_time);
  const zones = [{ low: 100, high: 101 }, { low: 90, high: 91 }, { low: null, high: 1 }];
  assert.deepEqual(wornObFlags(zones, bars, 4, { now }), [true, false, false]);
  // A forming bar (closing after now) changes nothing; no ATR: none worn.
  assert.deepEqual(wornObFlags(zones, [...bars, { ...bars[0], close_time: new Date(now + M15).toISOString(), high: 100.5, low: 99.5 }], 4, { now }), [true, false, false]);
  assert.deepEqual(wornObFlags(zones, bars, null, { now }), [false, false, false]);
  assert.equal(wornZoneObstacleReading("off", { smcZones: zones, m15Bars: bars, atrH1: 4, now }), null);
  assert.deepEqual(wornZoneObstacleReading("record", { smcZones: zones, m15Bars: bars, atrH1: 4, now }), { mode: "record", ob_worn: [true, false, false], internal_zones: [] });
  assert.deepEqual(wornZoneObstacleReading("on", { m15Bars: bars, atrH1: 4, now }), { mode: "on", ob_worn: [], internal_zones: [] });
});

test("WZ-3 zone_ahead under on: the worn opposing zone ahead no longer blocks; a fresh one still does", () => {
  const plan = { entry: 100, stop: 102 };
  const around = [{ low: 99.5, high: 99.8, zone_type: "demand", zone_strength: "strong", zone_freshness: "worn", zone_rank: "candidate" }];
  const ctx = { dir: -1, atrH1: 4, trend: -0.08 };
  // Today (and under off/record): the short's entry sits right on a strong worn demand zone and is blocked.
  const today = zoneAhead(plan, around, ctx);
  assert.equal(today.o_freshness, "worn");
  assert.equal(today.would_block, true);
  assert.equal(zoneAheadCheck({ ...plan, opposing_ahead: today }, "trend", -1).pass, false);
  // on: the worn zone is skipped; nothing else ahead, so the check passes.
  const on = zoneAhead(plan, around, { ...ctx, skipWorn: true });
  assert.equal(on.o_type, null);
  assert.equal(zoneAheadCheck({ ...plan, opposing_ahead: on }, "trend", -1).pass, true);
  // A fresh demand zone behind the worn one still blocks under on.
  const fresh = [...around, { low: 98.6, high: 99, zone_type: "demand", zone_strength: "strong", zone_freshness: "fresh", zone_rank: "candidate" }];
  const onFresh = zoneAhead(plan, fresh, { ...ctx, skipWorn: true });
  assert.equal(onFresh.o_freshness, "fresh");
  assert.equal(onFresh.would_block, true);
  assert.equal(zoneAheadCheck({ ...plan, opposing_ahead: onFresh }, "trend", -1).pass, false);
});

test("WZ-4 the production capture (2026-11-20 22:00): the long's strong WORN supply zone blocks today and under record; under on it passes; made fresh, it blocks under on too", () => {
  const guard = (strategy) => de.guardrailsFor(1, { cards: [], quorum: QUORUM, strategy, inputs: SLIM, now: SLIM.now, env: ZONE_ON });
  const off = guard(build(null)), rec = guard(build("record")), on = guard(build("on"));
  assert.equal(zoneCheck(off).pass, false);
  assert.match(zoneCheck(off).detail, /strong worn supply zone/);
  assert.deepEqual(zoneCheck(rec), zoneCheck(off), "record decides as off");
  assert.equal(zoneCheck(on).pass, true, zoneCheck(on).detail);
  assert.notEqual(on.plan?.opposing_ahead?.o_freshness, "worn");
  // The same zones made fresh: under on the long blocks exactly as today.
  const ONS = build("on");
  const freshened = { ...ONS, key_levels: { ...ONS.key_levels, zones: ONS.key_levels.zones.map((z) => (z.ds?.freshness === "worn" ? { ...z, ds: { ...z.ds, freshness: "fresh" } } : z)) } };
  const f = guard(freshened);
  assert.equal(zoneCheck(f).pass, false);
  assert.match(zoneCheck(f).detail, /strong fresh supply zone lies 0\.33 ATR ahead/);
  for (const g of [off, on, f]) assert.doesNotMatch(zoneCheck(g).detail, /\d{4}\.\d/);
});

test("WZ-5 smc_zone_ahead under on: a worn OB never blocks, a fresh one does; the OB a close went through is already gone (breaker or mitigated)", () => {
  const ob = (over) => ({ state: "active", side: "demand", tier: "swing", top: 99.8, bottom: 99.4, mitigation_pct: 0, origin_time: 1, ...over });
  const zones = smcObZones({ "60": { order_blocks: [ob({})] } });
  assert.equal(zones[0].strong, true);
  const plan = { entry: 100, stop: 102 };
  const strategy = (mode, flags) => ({ smc_ob: { mode: "on", zones, atr_h1: 4, trend: -0.08 }, ...(mode ? { worn_zone_obstacle: { mode, ob_worn: flags } } : {}) });
  assert.equal(smcVerdictOf(strategy(null), plan, -1).block, true, "today: the strong 1H demand OB under the short blocks");
  assert.equal(smcVerdictOf(strategy("record", [true]), plan, -1).block, true, "record decides as today");
  assert.equal(smcVerdictOf(strategy("on", [true]), plan, -1).block, false, "on: the worn OB is no obstacle");
  assert.equal(smcVerdictOf(strategy("on", [false]), plan, -1).block, true, "on: a fresh OB still blocks");
  assert.deepEqual(obstacleObs(strategy("on", [true]), zones), []);
  assert.deepEqual(obstacleObs(strategy("record", [true]), zones), zones);
  // An OB a close broke through is a breaker, one fully traded is mitigated: neither is active, so neither is read.
  assert.deepEqual(smcObZones({ "60": { order_blocks: [ob({ state: "breaker", side: "supply_breaker" }), ob({ state: "mitigated" })] } }), []);
});

test("WZ-6 room under on: worn key zones are no walls of the squeeze; fresh walls still squeeze", () => {
  const zone = (low, high, freshness) => ({ low, high, price: (low + high) / 2, candidate: true, ds: { freshness } });
  const s = (freshness, mode) => ({ price: 100, atr_h1: 4, key_levels: { zones: [zone(97, 98, freshness), zone(101.5, 102, freshness)] }, ...(mode ? { worn_zone_obstacle: { mode } } : {}) });
  assert.equal(se.squeezeOf(s("worn", null)).squeezed, true);
  assert.equal(se.squeezeOf(s("worn", "record")).squeezed, true);
  assert.equal(se.squeezeOf(s("worn", "on")).squeezed, false);
  assert.equal(se.squeezeOf(s("tested", "on")).squeezed, true);
  assert.deepEqual(se.squeezeOf(s("worn", "off")), se.squeezeOf(s("worn", null)));
});

test("WZ-7 D2's TP1 under on skips worn zones: the next qualifying zone, else the next zone that is not worn", () => {
  const z = (low, high, freshness) => ({ low, high, price: (low + high) / 2, major: true, key: true, label: `zone ${low}`, ds: { freshness } });
  // ATR 1, price 98.2 holding 97-98, stop under 97 (risk 1.4): a worn zone at 99.8 (1.14R) and a fresh one at 101 (2R).
  const levels = [z(97, 98, "fresh"), z(99.8, 100.2, "worn"), z(101, 101.5, "fresh")];
  const args = { dir: 1, price: 98.2, levels, atrH1: 1, keyZone: "d2", tp1MinR: 1, targets: [] };
  const today = se.tradeLevels(args), on = se.tradeLevels({ ...args, skipWorn: true });
  assert.equal(today.tp1, 99.8, "today: the worn zone is TP1");
  assert.equal(on.tp1, 101, "on: the worn zone is skipped");
  // Every zone ahead worn: no zone target, the projection (the mode's reward guard decides).
  const allWorn = se.tradeLevels({ ...args, levels: [z(97, 98, "fresh"), z(99.8, 100.2, "worn"), z(101, 101.5, "worn")], skipWorn: true });
  assert.equal(allWorn.tp1_note, se.tradeLevels({ ...args, levels: [z(97, 98, "fresh")] }).tp1_note);
  // Only under D2: today's keyZone true and the plain plan never read skipWorn.
  assert.deepEqual(se.tradeLevels({ ...args, keyZone: false, skipWorn: true }), se.tradeLevels({ ...args, keyZone: false }));
});

// The decision path: off byte-equal to unset; record = the stamp only; on carries the counts and decides with the rule.
const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const CLOSE = "2026-11-20T22:00:00.000Z";
const globalAt = (at) => ({ timeframes: [row("D1", 0.5, "WAIT", at), row("H4", 0.45, "WAIT", at), row("H1", 0.4, "WAIT", at), row("M15", 0.35, "BUY", at), row("NEWS", 0.2, "WAIT", at), row("MACRO", 0.1, "WAIT", at)] });
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", GLOBAL_DECISION_WEIGHTED: "true", MODEL_RATE_LIMIT_RETRY_MS: "0", ...ZONE_ON });
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}.`, reasons: ["The witnesses lean bullish."], risks: [], weighed: [] } });
const COUNCILS = [answer("BUY"), answer("SELL"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
function run(strategy, env) {
  const loaded = { inputs: { ...SLIM }, strategy, global: globalAt(CLOSE), correlations: null, regime: "normal-trending" };
  const fullEnv = { ...BASE_ENV, ...env };
  const assessment = de.assess(loaded, { now: SLIM.now, env: fullEnv });
  return COUNCILS.map((council) => {
    const record = de.buildDecisionRecord({ key: `OANDA:XAUUSD:15:${Date.parse(CLOSE) - M15}`, barClose: CLOSE, loaded, assessment, council, now: SLIM.now, decidedAt: CLOSE, env: fullEnv });
    const signalNow = Date.parse(CLOSE) + 60_000;
    const signal = ea.eaSignalFromDecision({ decision: record, now: signalNow });
    const executor = { connected: true, received_ms: signalNow - 2000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 }, symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: signal.entry || strategy.price, ask: (signal.entry || strategy.price) + 0.2, spread_points: 20, atr_value: 6 }, positions: [] };
    const omega = planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true }, executor, now: signalNow, engineEnabled: true });
    return { record, signal, omega, management: ea.managementFields(record), evidence: de.councilEvidence({ barClose: CLOSE, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards }) };
  });
}

test("WZ-8 off is byte-equal to unset; record equals off but for strategy.worn_zone_obstacle and decision.worn_zone_obstacle (signal, Omega, management, evidence equal)", () => {
  const unset = build(null), off = build("off"), rec = build("record");
  assert.equal(JSON.stringify(off), JSON.stringify(unset));
  assert.equal("worn_zone_obstacle" in off, false);
  assert.equal(JSON.stringify(without(rec, "worn_zone_obstacle")), JSON.stringify(unset));
  assert.equal(rec.worn_zone_obstacle.mode, "record");
  const a = run(unset, {}), o = run(off, { WORN_ZONE_OBSTACLE_MODE: "off" }), r = run(rec, { WORN_ZONE_OBSTACLE_MODE: "record" });
  for (let i = 0; i < COUNCILS.length; i++) {
    assert.equal(JSON.stringify(o[i].record), JSON.stringify(a[i].record), `council ${i}: off byte-equal`);
    const { worn_zone_obstacle: stamp, ...rest } = r[i].record;
    assert.equal(JSON.stringify(rest), JSON.stringify(a[i].record), `council ${i}: record adds the stamp only`);
    for (const k of ["signal", "omega", "management", "evidence"]) assert.equal(JSON.stringify(r[i][k]), JSON.stringify(a[i][k]), k);
    assert.equal(stamp.mode, "record");
    assert.doesNotMatch(JSON.stringify(stamp), PRICE_LIKE);
    assert.ok(JSON.stringify(stamp).length < 600, `a small stamp (${JSON.stringify(stamp).length} B)`);
  }
});

test("WZ-9 record's stamp: per side, the checks that flip under on (the capture's long: zone_ahead fail → pass), the worn counts, allowed today and under on", () => {
  const r = run(build("record"), { WORN_ZONE_OBSTACLE_MODE: "record" })[0].record.worn_zone_obstacle;
  assert.ok(r.flips.long.some((f) => f.check === "zone_ahead" && f.to === "pass" && f.reason === "worn"), JSON.stringify(r.flips));
  assert.ok(r.worn.zones >= 1 && r.worn.zones <= r.worn.of_zones);
  // A flip is not a change while another check still fails: would_change reads the sides' allowed only.
  assert.equal(r.would_change, r.allowed.long !== r.allowed_on.long || r.allowed.short !== r.allowed_on.short);
  const flip = { long: [{ id: "zone_ahead", pass: false }, { id: "quorum", pass: true }], short: [{ id: "zone_ahead", pass: false }, { id: "quorum", pass: false }] };
  const flipOn = { long: [{ id: "zone_ahead", pass: true }, { id: "quorum", pass: true }], short: [{ id: "zone_ahead", pass: true }, { id: "quorum", pass: false }] };
  const fr = wornZoneObstacleRecord({ mode: "record", checks: flip, shadowChecks: flipOn });
  // Without the worn-only arm a flip reads "worn" (the rule's own reason).
  assert.deepEqual(fr.flips, { long: [{ check: "zone_ahead", to: "pass", reason: "worn" }], short: [{ check: "zone_ahead", to: "pass", reason: "worn" }] });
  // With the worn-only arm: a flip the worn rule alone makes is "worn"; one only the exemption makes, "trend_exempt".
  const wornOnly = { long: flipOn.long, short: flip.short };
  const fr2 = wornZoneObstacleRecord({ mode: "record", checks: flip, shadowChecks: flipOn, wornChecks: wornOnly });
  assert.deepEqual(fr2.flips, { long: [{ check: "zone_ahead", to: "pass", reason: "worn" }], short: [{ check: "zone_ahead", to: "pass", reason: "trend_exempt" }] });
  assert.deepEqual([fr.allowed, fr.allowed_on, fr.would_change], [{ long: false, short: false }, { long: true, short: false }, true]);
  assert.equal(typeof r.allowed.long, "boolean");
  assert.equal(typeof r.allowed_on.long, "boolean");
  // The pure record: no flip, would_change false; under on only the counts; under off null.
  const same = { long: [{ id: "zone_ahead", pass: false }], short: [{ id: "room", pass: true }] };
  assert.deepEqual(wornZoneObstacleRecord({ mode: "record", checks: same, shadowChecks: same, counts: { zones: 0, of_zones: 2, obs: 0, of_obs: 0 } }).flips, { long: [], short: [] });
  assert.deepEqual(wornZoneObstacleRecord({ mode: "on", checks: same, shadowChecks: same, counts: { zones: 1, of_zones: 2, obs: 0, of_obs: 0 } }), { version: "cryptophys.worn-zone-obstacle.v1", mode: "on", worn: { zones: 1, of_zones: 2, obs: 0, of_obs: 0 } });
  assert.equal(wornZoneObstacleRecord({ mode: "off" }), null);
  // on: the decision decides with the rule (the long's zone_ahead passes) and records the counts only.
  const on = run(build("on"), { WORN_ZONE_OBSTACLE_MODE: "on" })[0];
  assert.equal(on.record.worn_zone_obstacle.mode, "on");
  assert.equal("flips" in on.record.worn_zone_obstacle, false);
  const recLong = run(build("record"), { WORN_ZONE_OBSTACLE_MODE: "record" })[0].record.guardrails.long.checks.find((c) => c.id === "zone_ahead");
  assert.equal(recLong.pass, false, "record: the long's zone_ahead fails as today");
  assert.equal(on.record.guardrails.long.checks.find((c) => c.id === "zone_ahead").pass, true, "on: it passes");
});

test("WZ-10 the production path: loadStrategyInputs carries the mode (not under off), buildStrategy reads it without env, the stored inputs keep only on", async () => {
  const series = { candles: Array.from({ length: 120 }, (_, i) => ({ open_time: new Date(SLIM.now - (120 - i) * M15).toISOString(), close_time: new Date(SLIM.now - (119 - i) * M15).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5 })) };
  const kv = { get: async () => JSON.stringify(series), put: async () => {} };
  for (const mode of ["off", "record", "on"]) {
    const inputs = await se.loadStrategyInputs({ WORN_ZONE_OBSTACLE_MODE: mode, SIGNAL_CACHE: kv, DB: null }, { now: SLIM.now });
    assert.equal(inputs.modes.wornZoneObstacle, mode === "off" ? undefined : mode);
    assert.equal(se.buildStrategy({ ...inputs, env: undefined }).worn_zone_obstacle?.mode, mode === "off" ? undefined : mode);
    assert.equal(slimInputs(inputs)?.modes?.wornZoneObstacle, mode === "on" ? "on" : undefined);
  }
  assert.equal(wornSkipped({ worn_zone_obstacle: { mode: "on" } }), true);
  assert.equal(wornSkipped({ worn_zone_obstacle: { mode: "record" } }), false);
});

test("WZ-11 hashes and readers: no ENGINE_CODE file changes; the EA signal's gates, Omega and the pre-council gates never read the switch", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "f655bd9fd86b98172feed94171829e58631ae4288b632be0811c1ee132b015b5");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  for (const f of ["ea-signal", "omega-engine", "omega-broker", "position-manager", "limit-council", "pre-council-gates"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /worn-zone-obstacle|WORN_ZONE_OBSTACLE/, f);
  }
});

// The trend exemption (owner 2026-12-04 ~10:45Z, "Pengecualian trend kuat"): under on, a side whose weighted quorum share
// is at least 0.70 is not blocked by a 15m internal-tier zone or OB ahead; swing-tier and higher-timeframe zones, and any
// zone under a weaker quorum, still block.
const q = (short_share) => ({ long_share: Math.max(0, 0.9 - short_share), short_share, neutral_share: 0.1, score: -short_share });

test("WZ-12 the 09:15-09:45 shape on smc_zone_ahead: a fresh 15m internal demand OB ahead of a short passes at a 0.73-0.79 short quorum, blocks at 0.65; a 1H OB at 0.79 still blocks; swing-tier 15m still blocks", () => {
  assert.equal(TREND_EXEMPT_SHARE, 0.7);
  // The incident's OB: 15m, internal, score 1.0 (strong), never revisited (fresh), 1.2-1.5 ATR ahead of the short (0.57-0.81R).
  const ob = (over) => ({ state: "active", side: "demand", tier: "internal", top: 94.8, bottom: 94.4, mitigation_pct: 0, buy_pct: 0.865, vol_total: 100, origin_time: 1, ...over });
  const plan = { entry: 100, stop: 106.4 }; // risk 6.4, need max(1R, 0.75 ATR) = 6.4; the OB 1.3 ATR (5.2) ahead = 0.81R
  const strategyOf = (tf, over = {}) => {
    const zones = smcObZones({ [tf]: { order_blocks: [ob(over)] } });
    return { smc_ob: { mode: "on", zones, atr_h1: 4, trend: -0.08 }, worn_zone_obstacle: { mode: "on", ob_worn: zones.map(() => false), internal_zones: [] } };
  };
  const block = (s, share) => smcVerdictOf(withQuorum(s, q(share)), plan, -1).block;
  const s15 = strategyOf("15");
  assert.equal(s15.smc_ob.zones[0].strong, true, "the incident OB is strong");
  for (const share of [0.73, 0.76, 0.79]) assert.equal(block(s15, share), false, `short quorum ${share}: exempt`);
  assert.equal(block(s15, 0.65), true, "a weaker quorum: still blocks");
  assert.equal(block(s15, 0.6999), true, "just under 0.70: still blocks");
  assert.equal(block(strategyOf("60"), 0.79), true, "a 1H OB at 0.79: still blocks");
  assert.equal(block(strategyOf("15", { tier: "swing" }), 0.79), true, "a swing-tier 15m OB at 0.79: still blocks");
  // The long side is not exempt by the short's quorum; record and off never exempt.
  assert.equal(trendExempt(withQuorum(s15, q(0.79)), 1), false);
  const rec = { ...s15, worn_zone_obstacle: { ...s15.worn_zone_obstacle, mode: "record" } };
  assert.equal(withQuorum(rec, q(0.79)), rec);
  assert.equal(smcVerdictOf(withQuorum(rec, q(0.79)), plan, -1).block, true);
});

test("WZ-13 the same on zone_ahead and room: a 15m internal-tier key zone (KEY_LEVEL_SET smc_ict's internal_15m) ahead of a short is skipped at 0.76, not at 0.65; a 1H key zone at 0.79 still blocks", () => {
  const zone = (low, high, extra = {}) => ({ low, high, price: (low + high) / 2, candidate: true, ds: { type: "demand", strength: "strong", freshness: "fresh", score: 3 }, ...extra });
  const internal = zone(98.6, 99);
  const strategy = (zones, internalZones) => ({ price: 100, atr_h1: 4, trend: -0.08, key_levels: { zones }, worn_zone_obstacle: { mode: "on", ob_worn: [], internal_zones: internalZones } });
  const plan = { entry: 100, stop: 102 };
  const s = strategy([internal], [{ low: 98.6, high: 99 }]);
  const oa = (share) => { const sq = withQuorum(s, q(share)); return zoneAhead(plan, [{ low: 98.6, high: 99, zone_type: "demand", zone_strength: "strong", zone_freshness: "fresh", zone_rank: "candidate" }], { dir: -1, atrH1: 4, trend: -0.08, skip: zoneSkip(sq, -1) }); };
  assert.equal(oa(0.76).o_type, null, "exempt: the internal 15m zone is skipped");
  assert.equal(oa(0.65).would_block, true, "0.65: it blocks");
  // Not listed as 15m internal (a 1H zone): blocks at 0.79.
  const s1h = strategy([internal], []);
  assert.equal(zoneAhead(plan, [{ low: 98.6, high: 99, zone_type: "demand", zone_strength: "strong", zone_freshness: "fresh", zone_rank: "candidate" }], { dir: -1, atrH1: 4, trend: -0.08, skip: zoneSkip(withQuorum(s1h, q(0.79)), -1) }).would_block, true);
  assert.equal(isInternal15({ low: 98.6, high: 99 }, s), true);
  assert.equal(isInternal15({ low: 98.6, high: 99 }, s1h), false);
  // room: internal 15m walls make no squeeze on the exempt side only (the squeeze is per side once exempt).
  const walls = strategy([zone(97, 98), zone(101.5, 102)], [{ low: 97, high: 98 }, { low: 101.5, high: 102 }]);
  assert.equal(se.squeezeOf(withQuorum(walls, q(0.76)), { dir: -1 }).squeezed, false);
  assert.equal(se.squeezeOf(withQuorum(walls, q(0.65)), { dir: -1 }).squeezed, true);
  assert.equal(se.squeezeOf(withQuorum(walls, q(0.76)), { dir: 1 }).squeezed, true, "the long is not exempt");
  assert.equal(se.squeezeOf(withQuorum(strategy([zone(97, 98), zone(101.5, 102)], []), q(0.79)), { dir: -1 }).squeezed, true, "unlisted (1H) walls still squeeze");
});

test("WZ-14 the guardrails end to end: the short's smc_zone_ahead check passes at 0.76 and fails at 0.65 under on; record never changes it", () => {
  const ON_ENV = { ...ZONE_ON, SMC_ZONE_AHEAD_MODE: "on" };
  const base = build("on");
  const price = base.price, atr = base.atr_h1;
  // A strong 15m internal demand OB 0.4 ATR under price, inside the room the short needs (its risk is under 1 ATR here).
  const zones = smcObZones({ "15": { order_blocks: [{ state: "active", side: "demand", tier: "internal", top: price - 0.4 * atr, bottom: price - 0.6 * atr, mitigation_pct: 0, buy_pct: 0.865, vol_total: 100, origin_time: 1 }] } });
  const withOb = (mode) => ({ ...base, smc_ob: { mode: "on", zones, atr_h1: atr, trend: base.trend }, worn_zone_obstacle: { mode, ob_worn: [false], internal_zones: [] } });
  const smc = (s, share) => de.guardrailsFor(-1, { cards: [], quorum: q(share), strategy: withQuorum(s, q(share)), inputs: SLIM, now: SLIM.now, env: ON_ENV }).checks.find((c) => c.id === "smc_zone_ahead");
  const atHigh = smc(withOb("on"), 0.76), atLow = smc(withOb("on"), 0.65), recHigh = smc(withOb("record"), 0.76);
  assert.ok(atHigh && atLow && recHigh);
  assert.equal(atLow.pass, false, atLow.detail);
  assert.equal(recHigh.pass, atLow.pass, "record decides as today");
  assert.equal(atHigh.pass, true, atHigh.detail);
});

test("WZ-15 a check assess adds after guardrailsFor (the AMD manipulation hold) keeps its live result in both arms: no flip, no change (the 12:15Z 2026-12-04 stamp read allowed_on true with no flip)", () => {
  // Live: the short passes every guardrail but the AMD hold, added in assess; the shadow arms never carry that check.
  const live = { long: [{ id: "quorum", pass: false }], short: [{ id: "zone_ahead", pass: true }, { id: "amd_manipulation", pass: false }] };
  const shadow = { long: [{ id: "quorum", pass: false }], short: [{ id: "zone_ahead", pass: true }] };
  const r = wornZoneObstacleRecord({ mode: "record", checks: live, shadowChecks: shadow, wornChecks: shadow });
  assert.deepEqual(r.flips, { long: [], short: [] });
  assert.deepEqual(r.allowed_on, { long: false, short: false });
  assert.equal(r.would_change, false);
  // A real flip beside the AMD hold still is a flip, and the hold still keeps the side closed.
  const shadow2 = { long: shadow.long, short: [{ id: "zone_ahead", pass: true }, { id: "smc_zone_ahead", pass: true }] };
  const live2 = { long: live.long, short: [{ id: "zone_ahead", pass: true }, { id: "smc_zone_ahead", pass: false }, { id: "amd_manipulation", pass: false }] };
  const r2 = wornZoneObstacleRecord({ mode: "record", checks: live2, shadowChecks: shadow2, wornChecks: live2 });
  assert.deepEqual(r2.flips.short, [{ check: "smc_zone_ahead", to: "pass", reason: "trend_exempt" }]);
  assert.equal(r2.allowed_on.short, false);
  assert.equal(r2.would_change, false);
});
