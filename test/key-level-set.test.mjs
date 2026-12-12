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
  d2Target, touchesOf, filteredReading, keyLevelSetRecord, liquidityTaken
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
  assert.deepEqual([...KEY_LEVEL_SET_MODES], ["all", "record", "smc_ict", "smc_ict_confluence", "algo_labs"]);
  assert.equal(keyLevelSetMode({}), "all");
  assert.equal(keyLevelSetMode({ KEY_LEVEL_SET: " SMC_ICT " }), "smc_ict");
  assert.equal(keyLevelSetMode({ KEY_LEVEL_SET: "bogus" }), "all");
  const e = switchByKey("KEY_LEVEL_SET");
  assert.deepEqual([e.group, e.default_value, e.config_value, e.restarts_mode_evidence, e.era_switch], ["plans", "all", "record", true, false]);
  assert.match(e.description, /restarts the mode evidence/);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"KEY_LEVEL_SET": "record"/);
  assert.equal(keyLevelSetRuleToken({ KEY_LEVEL_SET: "record" }), null);
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "record" }), ruleVersionOf({}));
  // SW1 / SW1b (owner "Restart"): every version ends with the witness rule's token, after the switches' own.
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "smc_ict" }), `${ruleVersionOf({}).replace(/\+witness_rule@sw2$/, "")}+${KEY_LEVEL_SET_RULE_TOKEN}+witness_rule@sw2`);
  assert.equal(ruleVersionOf({ KEY_LEVEL_SET: "smc_ict_confluence" }), `${ruleVersionOf({}).replace(/\+witness_rule@sw2$/, "")}+key_level_set:smc_ict_confluence+witness_rule@sw2`);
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
  assert.equal(ENGINE_CODE_HASH, "e240305dbe396d20e05e8793fd0c69df0edfcda7afb5acf8bcae2e8ab195672c");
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

// ---------------------------------------------------------------- KEY_LEVEL_SET smc_ict_confluence (the engine's zones)
// The owner, 2026-12-04: "key level filter baru ini menjadi zona bagi decision/signal/omega/position".
import { confluenceZones, confluenceReading, confluenceInternal, CONFLUENCE_RULES } from "../src/key-level-confluence.mjs";
import { ENGINE_KLSC_SUBJECT } from "../src/outcome-scoring.mjs";
import { klsInForce, KEY_LEVEL_SET_CONFLUENCE_RULE_TOKEN } from "../src/key-level-set.mjs";

test("KCE-1 geometry: the intersection of the candidate and its highest-timeframe SMC/ICT zone; under 0.1 ATR(1H) the SMC/ICT zone's band; type, freshness and tier from the SMC/ICT zone; same-role zones merge", () => {
  assert.equal(CONFLUENCE_RULES.min_width_atr, 0.1);
  const c = (low, high, role = "support") => ({ low, high, price: (low + high) / 2, role, strength: "medium", candidate: true, sources: 3, label: `zone ${low}`, members: [], ds: { type: "demand", strength: "medium", freshness: "fresh", sources: ["camarilla@1H"] } });
  const s = (low, high, tf, basis, freshness = "fresh", side = "demand") => ({ low, high, tf, basis, side, ds: { type: side, strength: "strong", freshness, sources: [`smc_${basis}@${tf}`] } });
  const set = { zones: [s(90.5, 92.5, "1H", "ob"), s(95.9, 96.5, "15m", "fvg", "worn")], internal_15m: [{ low: 95.9, high: 96.5 }] };
  const out = confluenceZones({ candidates: [c(90, 91.5), c(95, 96)] }, set, 4);
  // 90-91.5 ∩ 90.5-92.5 = 90.5-91.5 (1.0 wide >= 0.4); 95-96 ∩ 95.9-96.5 = 95.9-96 (0.1 < 0.4): the FVG's own band.
  assert.deepEqual(out.map((z) => [z.low, z.high, z.basis, z.tf, z.ds.type, z.ds.freshness, z.ds.strength, z.tier ?? null]), [
    [90.5, 91.5, "ob", "1H", "demand", "fresh", "strong", null],
    [95.9, 96.5, "fvg", "15m", "demand", "worn", "strong", "internal"]
  ]);
  assert.ok(out.every((z) => z.candidate === true && z.members && z.label));
  assert.deepEqual(confluenceInternal(out), [{ low: 95.9, high: 96.5 }]);
  assert.deepEqual(confluenceZones({ candidates: [c(90, 91)] }, { zones: [] }, 4), []);
  assert.deepEqual(confluenceZones({ candidates: [c(90, 91)] }, set, null), []);
  // Same-role zones whose bands meet merge into one.
  const merged = confluenceZones({ candidates: [c(90, 91.5), c(91.4, 92.4)] }, set, 4);
  assert.equal(merged.length, 1);
  assert.deepEqual([merged[0].low, merged[0].high, merged[0].merged], [90.5, 92.4, 2]);
  const r = confluenceReading({ price: 100, candidates: [c(90, 91.5)], zones: [], patterns: ["p"] }, { ...set, liquidity_targets: [{ kind: "PDH" }], sd_levels: [] }, 4);
  assert.deepEqual([r.key_level_set, r.zones.length, r.candidates, r.liquidity_targets.length, r.patterns], ["smc_ict_confluence", 1, r.zones, 1, ["p"]]);
});

test("KCE-2 the switch: a fourth value, smc_ict_confluence, with its own rule token; a filtered set in force (D2); the inputs carry it and the stored inputs keep it", async () => {
  assert.equal(keyLevelSetMode({ KEY_LEVEL_SET: "SMC_ICT_CONFLUENCE" }), "smc_ict_confluence");
  assert.equal(keyLevelSetRuleToken({ KEY_LEVEL_SET: "smc_ict_confluence" }), KEY_LEVEL_SET_CONFLUENCE_RULE_TOKEN);
  assert.deepEqual(["all", "record", "smc_ict", "smc_ict_confluence"].map(klsInForce), [false, false, true, true]);
  assert.deepEqual(switchByKey("KEY_LEVEL_SET").values, ["algo_labs", "smc_ict_confluence", "smc_ict", "record", "all"]);
  assert.match(switchByKey("KEY_LEVEL_SET").description, /menjadi zona bagi decision\/signal\/omega\/position/);
  assert.equal(slimInputs({ ...SLIM, modes: { ...(SLIM.modes || {}), keyLevelSet: "smc_ict_confluence" } }).modes.keyLevelSet, "smc_ict_confluence");
});

const CONF_BOS = se.buildStrategy({ ...SLIM, m15Bars: BOS15, env: { KEY_LEVEL_SET: "smc_ict_confluence" } });
const REC_BOS = se.buildStrategy({ ...SLIM, m15Bars: BOS15, env: { KEY_LEVEL_SET: "record" } });
const ALL_BOS = se.buildStrategy({ ...SLIM, m15Bars: BOS15 });

test("KCE-3 the strategy under smc_ict_confluence: key_levels is the confluence (zones = candidates, from the Key Level Agent's candidates that meet the set), every plan by D2, the set marked", () => {
  assert.equal(CONF_BOS.key_level_set.mode, "smc_ict_confluence");
  assert.equal(CONF_BOS.key_levels.key_level_set, "smc_ict_confluence");
  assert.deepEqual(CONF_BOS.key_levels.candidates, CONF_BOS.key_levels.zones);
  assert.equal(CONF_BOS.key_level_set.confluence_zones, CONF_BOS.key_levels.zones.length);
  assert.ok(CONF_BOS.key_levels.zones.length >= 1, `the fixture keeps a confluence zone (${CONF_BOS.key_levels.zones.length})`);
  // Each zone lies inside (or is) an SMC/ICT zone and meets one of today's candidates.
  const smcZones = SMC_BOS.key_levels.zones;
  for (const z of CONF_BOS.key_levels.zones) {
    assert.ok(smcZones.some((s) => z.low >= s.low - 1e-6 && z.high <= s.high + 1e-6), "inside its SMC/ICT zone");
    assert.ok(ALL_BOS.key_levels.candidates.some((k) => k.low <= z.high && z.low <= k.high), "meets a Key Level Agent candidate");
    assert.ok(["ob", "breaker", "fvg", "sd_confirmed"].includes(z.basis));
  }
  // D2 whatever keyZone says.
  for (const dir of [1, -1]) assert.deepEqual(se.planForDirection(CONF_BOS, dir, { keyZone: true }), se.planForDirection(CONF_BOS, dir, { keyZone: false }));
});

test("KCE-4 record: the strategy and the decision equal all but key_level_set, which now carries the confluence arm; the stamp has it in the smc_ict arm's price-free shape; scored as its own subject", async () => {
  assert.equal(JSON.stringify(without(REC_BOS, "key_level_set")), JSON.stringify(ALL_BOS));
  const c = REC_BOS.key_level_set.confluence;
  assert.ok(c && c.reading.key_level_set === "smc_ict_confluence" && Number.isInteger(c.zones));
  const all = run(ALL_BOS, { KEY_LEVEL_SET: "all" }), rec = run(REC_BOS, { KEY_LEVEL_SET: "record" });
  for (let i = 0; i < COUNCILS.length; i++) {
    const { key_level_set: kls, ...rest } = rec[i].record;
    assert.equal(JSON.stringify(rest), JSON.stringify(all[i].record), `council ${i}: only decision.key_level_set is new`);
    for (const k of ["signal", "omega", "management", "evidence"]) assert.equal(JSON.stringify(rec[i][k]), JSON.stringify(all[i][k]), k);
    assert.ok(kls.confluence, "the confluence arm");
    assert.ok(["BUY", "SELL", "WAIT"].includes(kls.confluence.stance));
    assert.equal(kls.confluence.would_change, kls.confluence.stance !== kls.replay_live);
    assert.ok(Array.isArray(kls.confluence.failed.long));
    assert.doesNotMatch(JSON.stringify(kls), /"(low|high|entry|stop|price)":\s*\d/, "price-free");
  }
  const db = d1();
  db.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT, bar_close TEXT, stance TEXT, confidence REAL, decision_json TEXT)");
  db.raw.prepare("INSERT INTO engine_decisions VALUES (?, ?, ?, ?, ?)").run("c", "2026-12-04T10:15:00.000Z", "WAIT", 0.4, JSON.stringify({ stance: "WAIT", key_level_set: { mode: "record", stance: "SELL", confluence: { stance: "WAIT" } } }));
  const by = await engineStatements({ DB: db }, "2026-12-04T00:00:00.000Z");
  assert.deepEqual(by.get(Date.parse("2026-12-04T10:15:00.000Z")).map((s) => [s.subject, s.stance]), [[ENGINE_SUBJECT, "WAIT"], [ENGINE_KLS_SUBJECT, "SELL"], [ENGINE_KLSC_SUBJECT, "WAIT"]]);
});

test("KCE-5 the confluence arm keeps the checks assess adds after guardrailsFor (the AMD hold), like the smc_ict arm", () => {
  const q = { score: -0.6, long_share: 0.1, short_share: 0.85 };
  const live = { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "zone_ahead", pass: false }, { id: "amd_manipulation", pass: false }] };
  const arm = { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }, { id: "zone_ahead", pass: true }] };
  const r = keyLevelSetRecord({ mode: "record", quorum: q, stance: "WAIT", checks: live, shadowChecks: arm, confluence: { zones: 2, shadowChecks: arm, plan: null } });
  assert.deepEqual([r.confluence.stance, r.confluence.allowed.short, r.confluence.would_change, r.confluence.zones], ["WAIT", false, false, 2]);
  assert.deepEqual(r.confluence.failed.short, ["amd_manipulation"]);
});

test("KCE-6 the decision under smc_ict_confluence: the signal's key levels are the confluence zones; the public analysis shows the same set", () => {
  const conf = run(CONF_BOS, { KEY_LEVEL_SET: "smc_ict_confluence" });
  const bands = new Set(CONF_BOS.key_levels.zones.map((z) => `${z.low}:${z.high}`));
  for (const x of conf) {
    assert.equal(x.record.key_level_set.mode, "smc_ict_confluence");
    for (const kl of (x.record.key_levels || [])) assert.ok(bands.has(`${kl.low}:${kl.high}`), "every recorded key level is a confluence zone");
  }
  const p = publicAnalysis(CONF_BOS.key_levels, { now: 0 });
  assert.equal(p.key_level_set, "smc_ict_confluence");
  assert.equal(p.zone_set, "smc_ict_confluence");
  assert.deepEqual(analysisLeaks(p), []);
});

test("KCE-7 hashes: no ENGINE_CODE file changes, so neither hash moves under any KEY_LEVEL_SET value", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "e240305dbe396d20e05e8793fd0c69df0edfcda7afb5acf8bcae2e8ab195672c");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});

// ---------------------------------------------------------------- KLS-11: liquidity targets only while untaken

/** 15m bars: a wave peaking at exactly 110 three times (equal highs) and bottoming at 100 (equal lows), then `tail`. */
function eqSeries(tail) {
  const start = Date.parse("2026-12-01T00:00:00Z"), out = [];
  const push = (o, h, l, c) => { const t = start + out.length * M15; out.push({ open_time: new Date(t).toISOString(), close_time: new Date(t + M15).toISOString(), open: o, high: h, low: l, close: c, volume: 1 }); };
  for (let i = 0; i < 72; i++) { const m = 105 - 5 * Math.cos(2 * Math.PI * (i % 24) / 24); push(m, i % 24 === 12 ? 110 : Math.min(109.5, m + 0.5), m - 0.5, m); }
  for (const [o, h, l, c] of tail) push(o, h, l, c);
  return out;
}
const FLAT = Array.from({ length: 8 }, () => [104, 104.5, 103.5, 104]);
const kindsOf = (set) => set.liquidity_targets.map((l) => l.kind).sort();

test("KLS-11 liquidity targets only while untaken: equal highs closed or traded through drop, an unswept high above price stays; PDH/PWH by side and since their close; lows mirrored", () => {
  // Equal highs: intact above price kept; a close above (status "broken", admitted before) drops; a wick above short of
  // the sweep ratio (status still "intact") drops; with price above them they drop.
  const intact = eqSeries(FLAT);
  assert.deepEqual(chartBoxes(intact, "15m").pools.map((p) => p.kind).sort(), ["EQH", "EQL"]);
  assert.deepEqual(kindsOf(smcIctSet({ bars: { m15: intact }, price: 104, atrH1: 2 })), ["EQH", "EQL"]);
  const closed = eqSeries([[104, 111.5, 103.5, 111], ...FLAT]);
  assert.deepEqual(kindsOf(smcIctSet({ bars: { m15: closed }, price: 104, atrH1: 2 })), ["EQL"]);
  const wicked = eqSeries([[104, 110.4, 103.8, 109.9], ...FLAT]);
  assert.deepEqual(kindsOf(smcIctSet({ bars: { m15: wicked }, price: 104, atrH1: 2 })), ["EQL"]);
  assert.deepEqual(kindsOf(smcIctSet({ bars: { m15: intact }, price: 110.5, atrH1: 2 })), ["EQL"]);
  // Mirror: equal lows closed through drop (the highs stay).
  const lowsClosed = eqSeries([[104, 104.5, 99, 99.5], ...FLAT]);
  assert.deepEqual(kindsOf(smcIctSet({ bars: { m15: lowsClosed }, price: 104, atrH1: 2 })), ["EQH"]);

  // PDH/PDL/PWH/PWL: from the last closed D1/W1 bar; kept only on their side of price and untaken by any closed m15 or
  // 1H bar since that bar's close.
  const dClose = Date.parse("2026-12-03T22:00:00Z"), wClose = Date.parse("2026-11-27T22:00:00Z");
  const d1 = [{ open_time: new Date(dClose - 86_400_000).toISOString(), close_time: new Date(dClose).toISOString(), open: 100, high: 110, low: 96, close: 104 }];
  const w1 = [{ open_time: new Date(wClose - 5 * 86_400_000).toISOString(), close_time: new Date(wClose).toISOString(), open: 100, high: 112, low: 94, close: 104 }];
  const m15After = (bars) => bars.map(([h, l], i) => ({ open_time: new Date(dClose + i * M15).toISOString(), close_time: new Date(dClose + (i + 1) * M15).toISOString(), open: 104, high: h, low: l, close: 104 }));
  const quiet = m15After(Array.from({ length: 8 }, () => [104.5, 103.5]));
  const at = (m15, price, extra = {}) => kindsOf(smcIctSet({ bars: { m15, d1, w1, ...extra }, price, atrH1: 3, now: dClose + 8 * M15 }));
  assert.deepEqual(at(quiet, 104), ["PDH", "PDL", "PWH", "PWL"]);
  // A high traded above since the close drops, the low side stays; mirrored.
  assert.deepEqual(at(m15After([[110.6, 103.5], ...Array.from({ length: 7 }, () => [104.5, 103.5])]), 104), ["PDL", "PWH", "PWL"]);
  assert.deepEqual(at(m15After([[104.5, 95.5], ...Array.from({ length: 7 }, () => [104.5, 103.5])]), 104), ["PDH", "PWH", "PWL"]);
  // A 1H bar counts as an m15 one; a bar before the D1 close does not.
  const h1Above = [{ open_time: new Date(dClose).toISOString(), close_time: new Date(dClose + H1).toISOString(), open: 104, high: 113, low: 103, close: 104 }];
  assert.deepEqual(at(quiet, 104, { h1: h1Above }), ["PDL", "PWL"]);
  // (It opened after the W1 close, so it stays inside the week's range.)
  const h1Before = [{ open_time: new Date(dClose - H1).toISOString(), close_time: new Date(dClose).toISOString(), open: 104, high: 111, low: 95, close: 104 }];
  assert.deepEqual(at(quiet, 104, { h1: h1Before }), ["PDH", "PDL", "PWH", "PWL"]);
  // The side rule: a high below price (or a low above it) never qualifies, whatever the bars say.
  assert.deepEqual(at(quiet, 111), ["PDL", "PWH", "PWL"]);
  assert.deepEqual(at(quiet, 95), ["PDH", "PWH", "PWL"]);
  // The check itself: strictly beyond, closed bars only.
  const b = (h, l, i = 0) => ({ open_time: new Date(dClose + i * M15).toISOString(), close_time: new Date(dClose + (i + 1) * M15).toISOString(), high: h, low: l });
  assert.equal(liquidityTaken(110, true, dClose, [[b(110, 100)]]), false);
  assert.equal(liquidityTaken(110, true, dClose, [[b(110.01, 100)]]), true);
  assert.equal(liquidityTaken(110, true, dClose, [[b(111, 100)]], dClose + M15 - 1), false);
  assert.equal(liquidityTaken(96, false, dClose, [[b(104, 95.99)]]), true);

  // D2 then never picks a taken high as a SELL TP1: the live 16:00 case, a PWH under price, is no longer a target.
  const set = smcIctSet({ bars: { m15: quiet, d1, w1 }, price: 113, atrH1: 3, now: dClose + 8 * M15 });
  assert.ok(!set.liquidity_targets.some((l) => l.kind === "PWH" || l.kind === "PDH"));
  assert.equal(d2Target({ dir: -1, entry: 113, risk: 1, targets: set.liquidity_targets, minR: 1 })?.kind ?? null, "PDL");
  // smc_ict_confluence reads the same set: its reading carries exactly these targets.
  assert.deepEqual(confluenceReading({ candidates: [], zones: [] }, set, 3).liquidity_targets, set.liquidity_targets);
});

test("KLS-12 D2 takes liquidity by side: a long only buy-side (EQH, PDH, PWH), a short only sell-side (EQL, PDL, PWL); zones unaffected", () => {
  const t = (p, kind) => ({ low: p, high: p, kind, label: `liquidity ${kind}` });
  // A short from a pullback at 110 with an untaken PDH at 106 (above price, below the entry) and a PDL at 100: the PDL.
  assert.equal(d2Target({ dir: -1, entry: 110, risk: 2, targets: [t(106, "PDH"), t(100, "PDL")], minR: 1 }).kind, "PDL");
  for (const k of ["EQH", "PDH", "PWH"]) assert.equal(d2Target({ dir: -1, entry: 110, risk: 2, targets: [t(106, k)], minR: 1 }), null);
  for (const k of ["EQL", "PDL", "PWL"]) assert.equal(d2Target({ dir: -1, entry: 110, risk: 2, targets: [t(106, k)], minR: 1 }).kind, k);
  // Mirror: a long from 100 with an EQL at 104 and an EQH at 106: the EQH.
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, targets: [t(104, "EQL"), t(106, "EQH")], minR: 1 }).kind, "EQH");
  for (const k of ["EQL", "PDL", "PWL"]) assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, targets: [t(104, k)], minR: 1 }), null);
  // A target of no known kind never qualifies; a key zone still does, whatever its side.
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, targets: [{ low: 104, high: 104 }], minR: 1 }), null);
  assert.equal(d2Target({ dir: 1, entry: 100, risk: 2, levels: [{ low: 104, high: 105, key: true, ds: { type: "demand" } }], targets: [t(103, "EQL")], minR: 1 }).low, 104);
  // Through tradeLevels: a short with only a buy-side target falls back as with none.
  const se2 = se.tradeLevels({ dir: -1, price: 100, atrH1: 2, levels: [], keyZone: "d2", targets: [t(95, "PDH")] });
  const none = se.tradeLevels({ dir: -1, price: 100, atrH1: 2, levels: [], keyZone: "d2", targets: [] });
  assert.deepEqual(se2, none);
});
