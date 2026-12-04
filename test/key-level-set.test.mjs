// KEY_LEVEL_SET (src/key-level-set.mjs): the Key Level set limited to SMC/ICT supply and demand (owner 2026-12-04), TP1 by
// D2, record byte-equal to all but decision.key_level_set, the shadow arm, the public analysis, the hashes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import {
  KEY_LEVEL_SET_MODES, KEY_LEVEL_SET_RULE_TOKEN, KEY_LEVEL_SET_RULES, keyLevelSetMode, keyLevelSetRuleToken, smcIctSet, chartBoxes,
  d2Target, touchesOf, filteredReading, keyLevelSetRecord
} from "../src/key-level-set.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { publicAnalysis, analysisLeaks } from "../src/public-analysis.mjs";
import { engineStatements, ENGINE_SUBJECT, ENGINE_KLS_SUBJECT } from "../src/outcome-scoring.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1 } from "./fixtures/mode-shadow.mjs";

const M15 = 15 * 60_000, H1 = 4 * M15;
const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
const build = (mode) => se.buildStrategy({ ...SLIM, ...(mode ? { env: { KEY_LEVEL_SET: mode } } : {}) });
const ALL = build(null), REC = build("record"), SMC = build("smc_ict");
// The capture's slim charts hold 60 bars, its nearest SMC boxes worn: a variant with a fresh 15m bullish BOS at its price.
const BOS15 = (() => { const n = 120, end = Math.floor(SLIM.now / M15) * M15; return bullishBos({ start: end - n * M15, base: ALL.price - ALL.atr_h1 * 2, n, unit: ALL.atr_h1 / 10 }); })();
const SMC_BOS = se.buildStrategy({ ...SLIM, m15Bars: BOS15, env: { KEY_LEVEL_SET: "smc_ict" } });
const without = (o, k) => { const { [k]: _x, ...rest } = o; return rest; };

// ---------------------------------------------------------------- synthetic structure

/** 15m bars: a range, a bearish leg, a base, then a displacement up breaking the last high (a BOS with a demand OB). */
function bullishBos({ start = Date.parse("2026-11-30T00:00:00Z"), base = 2650, n = 120, step = M15, unit = 1 } = {}) {
  const out = [];
  let p = base;
  const u = (x) => x * unit;
  const push = (o, h, l, c) => { const t = start + out.length * step; out.push({ open_time: new Date(t).toISOString(), close_time: new Date(t + step).toISOString(), open: o, high: h, low: l, close: c, volume: 100 }); };
  for (let i = 0; i < n - 30; i++) { const o = p; p = base + u(Math.sin(i / 3) * 4); push(o, Math.max(o, p) + u(0.6), Math.min(o, p) - u(0.6), p); }
  for (let i = 0; i < 12; i++) { const o = p; p -= u(1.5); push(o, o + u(0.4), p - u(0.4), p); }
  push(p, p + u(0.3), p - u(1.2), p - u(1)); p -= u(1); // the last down candle: the order block
  for (let i = 0; i < 6; i++) { const o = p; p += u(4.5); push(o, p + u(0.2), o - u(0.1), p); } // displacement, gaps left behind
  for (let i = 0; i < 11; i++) { const o = p; p += u(Math.sin(i) * 0.8); push(o, Math.max(o, p) + u(0.5), Math.min(o, p) - u(0.5), p); }
  return out;
}

test("KLS-1 the switch: all (code default) | record (wrangler) | smc_ict (the owner's flip); FS1 plans row; smc_ict alone restarts the mode evidence; not an era switch", () => {
  assert.deepEqual([...KEY_LEVEL_SET_MODES], ["all", "record", "smc_ict"]);
  assert.equal(keyLevelSetMode({}), "all");
  assert.equal(keyLevelSetMode({ KEY_LEVEL_SET: " SMC_ICT " }), "smc_ict");
  assert.equal(keyLevelSetMode({ KEY_LEVEL_SET: "bogus" }), "all");
  const e = switchByKey("KEY_LEVEL_SET");
  assert.deepEqual([e.group, e.default_value, e.config_value, e.restarts_mode_evidence, e.era_switch], ["plans", "all", "record", true, false]);
  assert.match(e.description, /restarts the mode evidence/);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"KEY_LEVEL_SET": "record"/);
  assert.equal(keyLevelSetRuleToken({ KEY_LEVEL_SET: "record" }), null);
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "record" }), ruleVersionOf({}));
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "smc_ict" }), `${ruleVersionOf({})}+${KEY_LEVEL_SET_RULE_TOKEN}`);
  assert.ok(!ERA_SWITCHES.includes("KEY_LEVEL_SET"));
  // The owner's words where the readers meet them.
  assert.match(switchByKey("SMC_STRUCTURE_MODE").description, /Key Level terlalu noise/);
});

test("KLS-2 the rule: order blocks, breakers and FVGs in the shift's leg from SMC_TOOLKIT, closed bars only; a Z6 box only when confirmed; worn zones kept and marked; the nearest two a side; liquidity targets apart", () => {
  const bars = bullishBos();
  const now = Date.parse(bars.at(-1).close_time);
  const c = chartBoxes(bars, "15m", { now });
  assert.ok(c.boxes.some((b) => b.basis === "ob" && b.side === "demand"), "a demand OB under the BOS");
  assert.ok(c.boxes.every((b) => ["ob", "breaker", "fvg"].includes(b.basis) && b.high > b.low));
  // Closed bars only: a forming bar changes nothing.
  const forming = [...bars, { ...bars.at(-1), open_time: bars.at(-1).close_time, close_time: new Date(now + M15).toISOString(), high: 1e6, low: 1 }];
  assert.deepEqual(chartBoxes(forming, "15m", { now }), c);
  const price = bars.at(-1).close, atrH1 = 6;
  const set = smcIctSet({ bars: { m15: bars, h1: [], h4: [], d1: [], w1: [] }, price, atrH1, now });
  assert.ok(set.zones.length >= 1);
  for (const z of set.zones) {
    assert.deepEqual(z.families, ["smc_ict"]);
    assert.equal(z.candidate, true);
    assert.ok(["ob", "breaker", "fvg", "sd_confirmed"].includes(z.basis));
    assert.ok(Math.max(0, z.low - price, price - z.high) <= KEY_LEVEL_SET_RULES.window_atr * atrH1);
  }
  assert.ok(set.zones.filter((z) => z.low > price).length <= 2 && set.zones.filter((z) => z.high < price).length <= 2);
  // (d): a Z6 box overlapping a qualifying box of its side counts; one that does not is dropped.
  const ob = c.boxes.find((b) => b.basis === "ob");
  const sd = [{ low: ob.low, high: ob.high, zone_type: "demand", ds_sources: ["whale@1H"] }, { low: price + 40, high: price + 41, zone_type: "supply", ds_sources: ["prophet_zone@4H"] }];
  const withSd = smcIctSet({ bars: { m15: bars }, price, atrH1, sdLevels: sd, now });
  assert.equal(withSd.sd_levels.length, 1);
  assert.equal(withSd.counts.sd_confirmed, 1);
  // Freshness is the zone typing's (zone-types zoneTouches/freshnessOf on the 40 closed 15m bars); a worn zone stays, marked.
  assert.equal(KEY_LEVEL_SET_RULES.drop_worn, false);
  for (const z of set.zones) assert.ok(["fresh", "tested", "worn"].includes(z.ds.freshness));
  assert.equal(set.counts.kept, set.zones.length);
  assert.equal(touchesOf({ low: 10, high: 11 }, [{ open_time: "2026-01-01T00:15:00Z", high: 10.5, low: 9 }, { open_time: "2026-01-01T00:30:00Z", high: 12, low: 11.5 }, { open_time: "2026-01-01T00:45:00Z", high: 10.2, low: 9 }], 0), 2);
  // Liquidity targets: their own list, kinds only, never zones.
  for (const l of set.liquidity_targets) assert.ok(["EQH", "EQL", "PDH", "PDL", "PWH", "PWL"].includes(l.kind));
  assert.ok(!set.zones.some((z) => /liquidity/.test(z.label)));
  // No price or ATR: an empty set.
  assert.equal(smcIctSet({ bars: { m15: bars }, price: null, atrH1 }).zones.length, 0);
});

test("KLS-3 TP1 by D2: the nearest qualifying opposing zone or liquidity target at TP1_MIN_R or more, nearer ones skipped; with none the 'off' target, never no plan", () => {
  const z = (low, high, key = true) => ({ low, high, price: (low + high) / 2, major: true, key, label: `zone ${low}` });
  // Long from 100, risk 2: zones at 101 (0.5R, skipped), 103 (1.5R) and a liquidity target at 102.5 (1.25R).
  const levels = [z(97, 98), z(101, 101.5), z(103, 104)];
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, levels, targets: [], minR: 1 }).low, 103);
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, levels, targets: [{ low: 102.5, high: 102.5, kind: "PDH", label: "liquidity PDH (1D)" }], minR: 1 }).kind, "PDH");
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, levels: [z(101, 101.5)], targets: [], minR: 1 }), null);
  assert.equal(d2Target({ dir: -1, entry: 100, risk: 2, levels: [z(96, 97), z(99, 99.5)], targets: [], minR: 1 }).high, 97);
  // tradeLevels at ATR(1H) 1: entry at price 98.2 (holding 97-98), stop under 97 (risk 1.4); a zone at 99 pays 0.57R.
  const atrH1 = 1, price = 98.2;
  const lv = [z(97, 98), z(99, 99.5), z(101, 101.5), z(103, 104)];
  assert.equal(se.tradeLevels({ dir: 1, price, levels: lv, atrH1, keyZone: true }), null, "TP1-KZ: the nearest key zone pays under 1R: no plan");
  const d2 = se.tradeLevels({ dir: 1, price, levels: lv, atrH1, keyZone: "d2" });
  assert.deepEqual([d2.entry, d2.stop, d2.tp1, d2.rrr.tp1], [98.2, 96.8, 101, 2], "D2: the 0.57R zone skipped, TP1 at the 2R zone");
  // Nothing at 1R or more: the "off" target (the nearest zone beyond the gap), the reward guard decides; never no plan.
  const near = [z(97, 98), z(99, 99.5)];
  const off = se.tradeLevels({ dir: 1, price, levels: near, atrH1 });
  assert.deepEqual(se.tradeLevels({ dir: 1, price, levels: near, atrH1, keyZone: "d2" }), off);
  assert.equal(off.tp1, 99);
  assert.equal(se.tradeLevels({ dir: 1, price, levels: [z(97, 98)], atrH1, keyZone: "d2" }).tp1_note, "a 2R projection");
  // A liquidity target is a target only: never the entry or the stop.
  const withLiq = se.tradeLevels({ dir: 1, price, levels: near, atrH1, keyZone: "d2", targets: [{ low: 100, high: 100, kind: "EQH", label: "liquidity EQH (1H)" }] });
  assert.deepEqual([withLiq.entry, withLiq.stop, withLiq.tp1, withLiq.tp1_note], [off.entry, off.stop, 100, "liquidity EQH (1H)"]);
});

test("KLS-4 the strategy: record equals all but strategy.key_level_set; smc_ict puts the SMC/ICT set in force and every plan on D2", async () => {
  assert.equal("key_level_set" in ALL, false);
  assert.equal(JSON.stringify(without(REC, "key_level_set")), JSON.stringify(ALL), "record: today's strategy byte for byte");
  assert.equal(REC.key_level_set.mode, "record");
  assert.ok(REC.key_level_set.reading.zones.every((z) => z.families?.[0] === "smc_ict"));
  assert.equal(SMC.key_level_set.mode, "smc_ict");
  assert.ok(SMC.key_levels.zones.every((z) => z.families?.[0] === "smc_ict"));
  assert.deepEqual(SMC.key_levels.candidates, SMC.key_levels.zones.filter((z) => z.candidate));
  assert.ok(Array.isArray(SMC.key_levels.liquidity_targets));
  assert.ok(SMC.key_levels.zones.length < ALL.key_levels.zones.length, "fewer zones than today's");
  assert.ok(SMC_BOS.key_levels.zones.length >= 1 && SMC_BOS.key_levels.zones.every((z) => z.families[0] === "smc_ict" && z.tf === "15m"), "the fresh 15m BOS's zones");
  // The full feed series reach the set (klsBars) but never the stored inputs (slimInputs is a whitelist).
  assert.equal("klsBars" in slimInputs({ ...SLIM, klsBars: { m15: BOS15 } }), false);
  const viaKls = se.buildStrategy({ ...SLIM, klsBars: { m15: BOS15, h1: SLIM.h1Bars, h4: SLIM.h4Bars, d1: SLIM.d1Bars, w1: SLIM.w1Bars }, env: { KEY_LEVEL_SET: "smc_ict" } });
  assert.deepEqual(viaKls.key_levels.zones, SMC_BOS.key_levels.zones, "klsBars read in place of the inputs' bars");
  // The production path: loadStrategyInputs carries the switch in modes, and buildStrategy(inputs) reads it without env.
  const series = { candles: BOS15 };
  const kv = { get: async () => JSON.stringify(series), put: async () => {} };
  for (const mode of ["all", "record", "smc_ict"]) {
    const inputs = await se.loadStrategyInputs({ KEY_LEVEL_SET: mode, SIGNAL_CACHE: kv, DB: null }, { now: SLIM.now });
    assert.equal(inputs.modes.keyLevelSet, mode === "all" ? undefined : mode);
    assert.equal("klsBars" in inputs, mode !== "all");
    const built = se.buildStrategy({ ...inputs, env: undefined });
    assert.equal(built.key_level_set?.mode, mode === "all" ? undefined : mode, `${mode}: built from the inputs alone`);
    assert.equal(slimInputs(inputs)?.modes?.keyLevelSet, mode === "smc_ict" ? "smc_ict" : undefined, "smc_ict kept for the replay");
  }
  // planForDirection under smc_ict: D2 whatever keyZone says (never TP1-KZ's no plan).
  for (const dir of [1, -1]) {
    const a = se.planForDirection(SMC, dir, { keyZone: true }), b = se.planForDirection(SMC, dir, { keyZone: false });
    assert.deepEqual(a, b);
  }
});

const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const CLOSE = "2026-11-20T22:00:00.000Z";
const globalAt = (at) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", GLOBAL_DECISION_WEIGHTED: "true", MODEL_RATE_LIMIT_RETRY_MS: "0" });
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}.`, reasons: ["The witnesses lean bearish."], risks: [], weighed: [] } });
const COUNCILS = [answer("SELL"), answer("BUY"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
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

test("KLS-5 the decision: record equals all but decision.key_level_set (witnesses, quorum, guardrails, stance, trade, EA signal, Omega, council evidence); the shadow arm replays the stance on the SMC/ICT set", () => {
  const all = run(ALL, { KEY_LEVEL_SET: "all" }), rec = run(REC, { KEY_LEVEL_SET: "record" });
  for (let i = 0; i < COUNCILS.length; i++) {
    const { key_level_set: kls, ...rest } = rec[i].record;
    assert.equal(JSON.stringify(rest), JSON.stringify(all[i].record), `council ${i}: only decision.key_level_set is new`);
    assert.equal("key_level_set" in all[i].record, false);
    for (const k of ["signal", "omega", "management", "evidence"]) assert.equal(JSON.stringify(rec[i][k]), JSON.stringify(all[i][k]), `${k}`);
    assert.equal(kls.mode, "record");
    assert.ok(["BUY", "SELL", "WAIT"].includes(kls.stance));
    assert.ok(["BUY", "SELL", "WAIT"].includes(kls.replay_live));
    assert.equal(kls.would_change, kls.stance !== kls.replay_live);
    assert.ok(kls.counts && Number.isInteger(kls.counts.kept));
    assert.doesNotMatch(JSON.stringify(kls), /"(low|high|entry|stop|price)":\s*\d/, "price-free (the plan only by its R multiples)");
  }
  // smc_ict: the set in force reaches the signal's key_levels (fewer, and each one of the SMC/ICT zones).
  const smc = run(SMC_BOS, { KEY_LEVEL_SET: "smc_ict" });
  const zoneSet = new Set(SMC_BOS.key_levels.zones.map((z) => `${z.low}:${z.high}`));
  assert.ok(smc.some((x) => (x.record.key_levels || []).length > 0), "the signal carries the SMC/ICT zones");
  for (const x of smc) {
    assert.equal(x.record.key_level_set.mode, "smc_ict");
    for (const kl of (x.record.key_levels || [])) assert.ok(zoneSet.has(`${kl.low}:${kl.high}`), "every recorded key level is an SMC/ICT zone");
    assert.ok((x.record.key_levels || []).length <= (all[0].record.key_levels || []).length);
  }
});

test("KLS-6 the record without a quorum or checks; the replay of a disagreeing arm", () => {
  const q = { score: -0.4, long_share: 0.2, short_share: 0.8 };
  const pass = (ids) => ids.map((id) => ({ id, pass: true }));
  const r = keyLevelSetRecord({ mode: "record", quorum: q, stance: "SELL",
    checks: { long: pass(["quorum", "levels"]), short: pass(["quorum", "levels", "reward"]) },
    shadowChecks: { long: pass(["quorum"]), short: [{ id: "quorum", pass: true }, { id: "levels", pass: false }] },
    thresholds: { quorum_min: 0.5, lean: 0.15 } });
  assert.deepEqual([r.replay_live, r.stance, r.would_change, r.to], ["SELL", "WAIT", true, "WAIT"]);
  assert.deepEqual(r.failed.short, ["levels"]);
  assert.deepEqual(keyLevelSetRecord({ mode: "smc_ict", summary: { counts: { kept: 3 }, by_tf_basis: {}, liquidity_kinds: [] } }), { version: r.version, mode: "smc_ict", counts: { kept: 3 }, by_tf_basis: {}, liquidity_kinds: [] });
});

test("KLS-7 the shadow arm is scored as its own engine subject; a decision without it scores as before", async () => {
  const db = d1();
  db.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT, bar_close TEXT, stance TEXT, confidence REAL, decision_json TEXT)");
  db.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?)").run("a", "2026-12-02T10:00:00.000Z", "WAIT", 0.4, JSON.stringify({ stance: "WAIT" }));
  db.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?)").run("b", "2026-12-02T10:15:00.000Z", "SELL", 0.7, JSON.stringify({ stance: "SELL", key_level_set: { mode: "record", stance: "WAIT" } }));
  const by = await engineStatements({ DB: db }, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(by.get(Date.parse("2026-12-02T10:00:00.000Z")).map((s) => s.subject), [ENGINE_SUBJECT]);
  assert.deepEqual(by.get(Date.parse("2026-12-02T10:15:00.000Z")).map((s) => [s.subject, s.stance]), [[ENGINE_SUBJECT, "SELL"], [ENGINE_KLS_SUBJECT, "WAIT"]]);
});

test("KLS-8 the public analysis (CTA): today's shape under all and record; under smc_ict each zone carries basis, tf and side, plus the liquidity targets; nothing private", () => {
  const a = publicAnalysis(ALL.key_levels, { now: 0 }), r = publicAnalysis(REC.key_levels, { now: 0 });
  assert.equal(JSON.stringify(r), JSON.stringify(a));
  assert.ok(a.zones.every((z) => !("basis" in z)) && !("liquidity_targets" in a));
  const s = publicAnalysis(SMC_BOS.key_levels, { now: 0 });
  assert.ok(s.zones.length >= 1);
  assert.equal(s.key_level_set, "smc_ict");
  assert.ok(Array.isArray(s.liquidity_targets));
  for (const z of s.zones) {
    assert.ok(["ob", "breaker", "fvg", "sd_confirmed"].includes(z.basis));
    assert.ok(["15m", "1H", "4H", "1D"].includes(z.tf));
    assert.ok(["demand", "supply"].includes(z.side));
  }
  assert.deepEqual(analysisLeaks(s), []);
  // filteredReading keeps the reading's other keys (patterns, price, management).
  const fr = filteredReading(ALL.key_levels, { zones: [], liquidity_targets: [], sd_levels: [] });
  assert.equal(fr.patterns, ALL.key_levels.patterns);
});

test("KLS-9 hashes and readers: no ENGINE_CODE file changes, so neither engine hash moves; Omega and the EA read the set only through the signal's key_levels", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "21cd5981988270d041781a49d5407d1ccd6baf59f4290886feeb53ac089e1608");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  for (const f of ["ea-signal", "omega-engine", "omega-broker", "position-manager", "limit-council"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /key-level-set|KEY_LEVEL_SET/, f);
  }
});

test("KLS-10 the shadow arm keeps the checks assess adds after guardrailsFor (the AMD manipulation hold): its stance never opens a side the live checks hold", () => {
  const q = { score: -0.6, long_share: 0.1, short_share: 0.85 };
  const live = { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "zone_ahead", pass: false }, { id: "amd_manipulation", pass: false }] };
  const shadow = { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "zone_ahead", pass: true }] };
  const r = keyLevelSetRecord({ mode: "record", quorum: q, stance: "WAIT", checks: live, shadowChecks: shadow });
  assert.equal(r.stance, "WAIT");
  assert.equal(r.allowed.short, false);
  assert.deepEqual(r.failed.short, ["amd_manipulation"]);
  assert.equal(r.would_change, false);
});
