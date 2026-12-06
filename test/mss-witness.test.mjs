// MSS witness (src/mss-witness.mjs): the newest market structure shift per timeframe as one quorum witness at a dominant
// weight, behind MSS_WITNESS_MODE (off | record | on). The byte-equality proofs run on the frozen production capture of
// 2026-11-20 22:00 (test/fixtures/z2-capture-*.mjs, as test/amd-guard.test.mjs and test/ict-setup.test.mjs), at its
// own clock and at 20:45 with the room check off (the council's SELL trades), with the capture's own charts and with a
// bullish and a bearish 15m structure break scaled to it (test/support/ict-setup-bars.mjs), for every council answer.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import {
  MSS_WITNESS_MODES, MSS_RULES, MSS_CHARTS, MSS_WITNESS_WEIGHT, MSS_RULE_TOKEN, MSS_KEY, mssWitnessMode, mssTfWeights, mssChartReading, mssReading,
  mssCard, withMssWitness, replayStance, mssWitnessRecord
} from "../src/mss-witness.mjs";
import { SMC_V1 } from "../src/smc-structure.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { replayDecision, OUTSIDE_TUNER, decisionFromRow } from "../src/witness-tuning.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { datasetFeatures } from "../src/model-dataset.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";
import { mssWitnessPart, mssWitnessTally, MSS_TALLY_SQL, GATING_FS1_READ_ONLY } from "../src/gating-view.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { ictSetupBars } from "./support/ict-setup-bars.mjs";

const M15 = 15 * 60_000;
const OFF = Object.freeze({ MSS_WITNESS_MODE: "off" });
const RECORD = Object.freeze({ MSS_WITNESS_MODE: "record" });
const ON = Object.freeze({ MSS_WITNESS_MODE: "on" });
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", GLOBAL_DECISION_WEIGHTED: "true", MODEL_RATE_LIMIT_RETRY_MS: "0" });

const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
const STRATEGY = se.buildStrategy(SLIM);
const UNIT = STRATEGY.atr_h1 / 8;
const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const globalAt = (at) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const CLOCKS = [
  { name: "capture", close: "2026-11-20T22:00:00.000Z", now: SLIM.now, env: {} },
  { name: "open", close: "2026-11-20T20:45:00.000Z", now: Date.parse("2026-11-20T20:45:30Z"), env: { SQUEEZE_GUARD: "off" } }
];
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}: the witnesses lean bearish.`, reasons: ["The witnesses lean bearish."], risks: [], weighed: [] } });
const COUNCILS = [answer("SELL"), answer("BUY"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
/** The charts: the capture's own, and a 15m chart ending in a fresh bullish / bearish BOS (the ICT test series). */
const chartsOf = (clock, dir) => ({
  "15": dir ? ictSetupBars({ price: STRATEGY.price, unit: UNIT, close: clock.close, dir, stage: "mss" }) : SLIM.m15Bars,
  "60": SLIM.h1Bars, "240": SLIM.h4Bars, D: SLIM.d1Bars
});
const VARIANTS = [{ name: "own", dir: 0 }, { name: "bull", dir: 1 }, { name: "bear", dir: -1 }];
const loadedOf = (clock, mssBars) => ({ inputs: { ...SLIM, mssBars }, strategy: STRATEGY, global: globalAt(clock.close), correlations: null, regime: "normal-trending" });
const keyOf = (close) => `OANDA:XAUUSD:15:${Date.parse(close) - M15}`;
const EXECUTOR = (price) => ({
  connected: true, received_ms: 0,
  account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: price, ask: price + 0.2, spread_points: 20, atr_value: 6 },
  positions: []
});
function run(clock, mssBars, env) {
  const loaded = loadedOf(clock, mssBars);
  const fullEnv = { ...BASE_ENV, ...clock.env, ...env };
  const assessment = de.assess(loaded, { now: clock.now, env: fullEnv });
  const evidence = de.councilEvidence({ barClose: clock.close, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards });
  return COUNCILS.map((council) => {
    const record = de.buildDecisionRecord({ key: keyOf(clock.close), barClose: clock.close, loaded, assessment, council, now: clock.now, decidedAt: clock.close, env: fullEnv });
    const signalNow = Date.parse(clock.close) + 60_000;
    const signal = ea.eaSignalFromDecision({ decision: record, now: signalNow });
    const executor = { ...EXECUTOR(signal.entry || STRATEGY.price), received_ms: signalNow - 2_000 };
    const omega = planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true }, executor, now: signalNow, engineEnabled: true });
    return { assessment, evidence, messages: de.councilMessages(evidence), record, signal, omega, management: ea.managementFields(record) };
  });
}
const BEHAVIOUR = (x) => ({
  stance: x.record.stance, bias: x.record.bias, confidence: x.record.confidence, source: x.record.source, trade: x.record.trade, overruled: x.record.overruled,
  witnesses: x.record.witnesses, quorum: x.record.quorum, guardrails: x.record.guardrails, cautions: x.record.cautions, strategy_plans: x.record.strategy_plans,
  signal: x.signal, management: x.management, omega: x.omega, evidence: x.evidence, messages: x.messages
});

// ---------------------------------------------------------------- the switch

test("MW-1 the switch: off | record | on, code default off, wrangler record; FS1 plans row; not an era switch; on restarts the mode evidence (+mss_witness@1)", () => {
  assert.deepEqual(MSS_WITNESS_MODES, ["off", "record", "on"]);
  assert.deepEqual(["off", "on", "record", "off"], [mssWitnessMode({}), mssWitnessMode({ MSS_WITNESS_MODE: " On " }), mssWitnessMode({ MSS_WITNESS_MODE: "RECORD" }), mssWitnessMode({ MSS_WITNESS_MODE: "x" })]);
  const e = switchByKey("MSS_WITNESS_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.emergency_stop, e.read_only, e.write], ["plans", "off", "record", false, true, false, false, "feature-switch"]);
  for (const raw of [undefined, null, "", "on", "record", "off", " ON ", "x"]) assert.equal(readSwitch(e, raw), mssWitnessMode(raw === undefined ? {} : { MSS_WITNESS_MODE: raw }));
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"MSS_WITNESS_MODE": "record"/);
  // The rule version moves only in on.
  assert.equal(ruleVersionOf(OFF), ruleVersionOf({}));
  assert.equal(ruleVersionOf(RECORD), ruleVersionOf({}));
  // SW1 / SW1b (owner "Restart"): every version ends with the witness rule's token, after the switches' own.
  assert.equal(ruleVersionOf(ON), `${ruleVersionOf({}).replace(/\+witness_rule@sw2$/, "")}+${MSS_RULE_TOKEN}+witness_rule@sw2`);
  assert.ok(GATING_FS1_READ_ONLY.includes("MSS_WITNESS_MODE"), "the Gating page shows it read only");
});

// ---------------------------------------------------------------- the pre-registered rules

test("MW-2 the fitted rules (mss-witness-study-v1): SMC_V1, freshness caps per chart, one horizon set fitted on train, witness weight 0 (no arm passed the tuner's estimator); frozen with the study's hashes", () => {
  assert.equal(MSS_RULES.profile, "SMC_V1");
  assert.deepEqual(MSS_CHARTS.map((c) => c.tf), ["5", "15", "60", "240", "D"]);
  assert.deepEqual({ ...MSS_RULES.max_age_bars }, { 5: 4, 15: 24, 60: 32, 240: 2, D: 8 });
  assert.deepEqual({ ...MSS_RULES.tier_weight }, { swing: 1, internal: 0.2 });
  for (const m of ["scalp", "intraday", "range", "swing"]) assert.deepEqual({ ...mssTfWeights(m) }, { 5: 0, 15: 0, 60: 0.3, 240: 0, D: 0.7 }, m);
  assert.deepEqual(mssTfWeights("bogus"), mssTfWeights("intraday"));
  assert.equal(MSS_WITNESS_WEIGHT, 0, "the fitted weight: MSS added nothing significant");
  assert.equal(MSS_RULES.weight, MSS_WITNESS_WEIGHT);
  // The study the numbers come from, and its result file, are in the repository and match the frozen hashes.
  const st = MSS_RULES.study;
  assert.deepEqual([st.id, st.date, st.verdict], ["mss-witness-study-v1", "2026-12-03", "adds_nothing_significant"]);
  const result = readFileSync(new URL("../scripts/studies/mss-witness/mss-study.json", import.meta.url));
  assert.equal(createHash("sha256").update(result).digest("hex"), st.result_sha256);
  const json = JSON.parse(result);
  assert.equal(createHash("sha256").update(readFileSync(new URL("../scripts/studies/mss-witness/mss-study.mjs", import.meta.url))).digest("hex"), st.script_sha256);
  assert.deepEqual([json.data_sha256, json.script_sha256, json.fitted_weight, json.verdict], [st.data_sha256, st.script_sha256, MSS_WITNESS_WEIGHT, st.verdict]);
  assert.deepEqual(json.freshness_caps_bars, { ...MSS_RULES.max_age_bars });
  assert.deepEqual(json.tf_weights, { ...mssTfWeights("intraday") });
  assert.deepEqual(json.tier_weight, { ...MSS_RULES.tier_weight });
  assert.match(st.refit_when, /200 non-scalp/);
  assert.ok(json.arms.every((a) => a.passes === false));
  // Price-free: counts, rates, R and weights only (PRICE_LIKE would flag the sample counts, so the keys are checked).
  const keys = new Set(); (function walk(v) { if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } })(json);
  for (const k of keys) assert.doesNotMatch(k, /price|^(open|high|low|close|entry|sl|tp\d*|levels?|extreme|atr)$/i, `no price field: ${k}`);
  assert.ok(Object.isFrozen(MSS_RULES) && Object.isFrozen(MSS_RULES.tf_weights.scalp) && Object.isFrozen(MSS_RULES.study));
});

test("MW-3 the reading: the newest BOS / CHoCH per chart, its age and freshness, with or counter the 4H/1D structure; the lean; price-free", () => {
  const clock = CLOCKS[1];
  const own = mssReading(chartsOf(clock, 0), { now: clock.now, mode: "intraday" });
  assert.equal(own.htf, "down");
  const m15 = own.charts.find((c) => c.tf === "15m");
  assert.deepEqual([m15.side, m15.kind, m15.tier, m15.bars_ago, m15.fresh, m15.with_trend], ["sell", "BOS", "internal", 0, true, true]);
  assert.equal(own.charts.find((c) => c.tf === "1H").fresh, true, "1H: 27 bars old, within its 32");
  assert.equal(own.charts.find((c) => c.tf === "4H").fresh, false, "4H: 6 bars old, over its 2");
  assert.equal(own.lean, -1, "1H 0.3 x 1 + 1D 0.7 x 1 (both swing), sell (15m and 4H weigh 0)");
  assert.equal(own.available, true);
  assert.equal(own.charts.find((c) => c.tf === "5m").bars, 0, "no 5m bars: no reading, no trigger");
  assert.equal(own.trigger_5m, null);
  const bull = mssReading(chartsOf(clock, 1), { now: clock.now });
  const b15 = bull.charts.find((c) => c.tf === "15m");
  assert.deepEqual([b15.side, b15.fresh, b15.with_trend], ["buy", true, false], "a bullish break against the 4H/1D down structure");
  assert.equal(bull.lean, own.lean, "the 15m break weighs 0 in the fitted horizon set");
  const none = mssReading({}, { now: clock.now });
  assert.deepEqual([none.available, none.lean, none.fresh], [false, null, 0]);
  assert.equal(mssCard(none), null);
  for (const r of [own, bull, none]) assert.doesNotMatch(JSON.stringify(r), PRICE_LIKE);
  assert.equal(mssChartReading(null, MSS_CHARTS[1]).side, null);
  assert.deepEqual(Object.keys(own.tf_weights), ["5m", "15m", "1H", "4H", "1D"]);
});

test("MW-4 closed bars only, no lookahead: each chart's reading at every prefix is the same with the future bars present (any future) and never reads the forming bar", () => {
  const clock = CLOCKS[1];
  const series = ictSetupBars({ price: STRATEGY.price, unit: UNIT, close: clock.close, dir: 1, stage: "expired" });
  const chart = MSS_CHARTS[1];
  for (let t = 3 * SMC_V1.swingK; t < series.length; t += 1) {
    const at = Date.parse(series[t].close_time);
    const prefix = mssChartReading(series.slice(0, t + 1), chart, { now: at });
    assert.deepEqual(mssChartReading(series, chart, { now: at }), prefix, `t=${t}: future present`);
    const scrambled = [...series.slice(0, t + 1), ...series.slice(t + 1).map((b) => ({ ...b, high: b.high + 50, low: b.low - 50, close: b.open - 40 }))];
    assert.deepEqual(mssChartReading(scrambled, chart, { now: at }), prefix, `t=${t}: any future`);
    assert.deepEqual(mssChartReading(series.slice(0, t + 2), chart, { now: at + 60_000 }), prefix, `t=${t}: the forming bar`);
  }
  // The whole reading too.
  for (const t of [30, 45, 55]) {
    const at = Date.parse(series[t].close_time);
    const cut = (c) => c.filter((b) => Date.parse(b.close_time) <= at);
    const all = { "15": series, "60": SLIM.h1Bars, "240": SLIM.h4Bars, D: SLIM.d1Bars };
    assert.deepEqual(mssReading(all, { now: at }), mssReading(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, cut(v)])), { now: at }));
  }
});

// ---------------------------------------------------------------- the witness

test("MW-5 the witness: at the fitted weight 0 no card; at a weight w (the study's arms) w of the total, every other card scaled by 1 - w, out with no fresh reading; the quorum renormalises", () => {
  const clock = CLOCKS[1];
  const reading = mssReading(chartsOf(clock, 0), { now: clock.now });
  const cards = de.witnessCards({ global: globalAt(clock.close), strategy: STRATEGY, context: {}, env: BASE_ENV });
  const total = cards.reduce((s, c) => s + c.weight, 0);
  assert.equal(withMssWitness(cards, reading), cards, "the fitted weight 0: the cards as they are");
  assert.equal(mssCard(reading).weight, 0);
  const withIt = withMssWitness(cards, reading, { weight: 0.25 });
  const mss = withIt.find((c) => c.key === MSS_KEY);
  assert.equal(mss.weight, 0.25);
  assert.ok(Math.abs(withIt.reduce((s, c) => s + c.weight, 0) - (0.75 * total + 0.25)) < 1e-3);
  for (const c of cards) assert.ok(Math.abs(withIt.find((x) => x.key === c.key).weight - c.weight * 0.75) < 1e-4);
  assert.equal(withMssWitness(cards, mssReading({}, { now: clock.now })), cards, "no fresh MSS: the cards as they are");
  assert.equal(withMssWitness(cards, null), cards);
  // The quorum counts it; a sell lean pulls the score down.
  assert.ok(de.quorumOf(withIt, { now: clock.now }).score < de.quorumOf(cards, { now: clock.now }).score);
});

test("MW-6 the witness tuner keeps MSS outside it: replayed at its recorded weight, the tuned set scaled by the rest (as POSITIONING); the row keeps its weight", () => {
  assert.ok(OUTSIDE_TUNER.has("MSS") && OUTSIDE_TUNER.has("POSITIONING"));
  const checks = { long: [{ id: "quorum", pass: false }, { id: "fresh", pass: true }], short: [{ id: "quorum", pass: false }, { id: "fresh", pass: true }] };
  const base = [{ key: "D1", available: true, stale: false, lean: 0.4, at: null }, { key: "H1", available: true, stale: false, lean: 0.3, at: null }];
  const d = { witnesses: [...base, { key: "MSS", available: true, stale: false, lean: -0.9, at: null, weight: 0.25 }], checks, mode: "intraday", decided_ms: 0 };
  const tiny = { D1: 0.01, H1: 0.01 };
  // However small the tuned arm makes the rooms, MSS keeps 0.25 and so dominates the replay.
  assert.equal(replayDecision(d, tiny).stance, "SELL");
  assert.equal(replayDecision({ ...d, witnesses: base }, tiny).stance, "BUY");
  const fromRow = decisionFromRow({ decision_key: "OANDA:XAUUSD:15:1795200000000", w: JSON.stringify([["MSS", 1, 0, -0.5, null, 0.25], ["D1", 1, 0, 0.2, null, 0.12]]), gl: "[]", gs: "[]" });
  assert.equal(fromRow.witnesses.find((c) => c.key === "MSS").weight, 0.25);
  assert.equal("weight" in fromRow.witnesses.find((c) => c.key === "D1"), false);
});

test("MW-7 the counterfactual: the tuner's replay rule with and without the witness; would_change and to; price-free", () => {
  const t = { quorum_min: 0.5, lean: 0.15 };
  const checks = { long: [{ id: "quorum", pass: true }, { id: "reward", pass: true }], short: [{ id: "quorum", pass: false }, { id: "reward", pass: true }] };
  assert.equal(replayStance({ score: 0.3, long_share: 0.7, short_share: 0.3 }, checks, t).stance, "BUY");
  assert.equal(replayStance({ score: -0.1, long_share: 0.45, short_share: 0.55 }, checks, t).stance, "SELL");
  assert.equal(replayStance({ score: 0.3, long_share: 0.7, short_share: 0.3 }, { long: [{ id: "reward", pass: false }], short: [] }, t).stance, "WAIT");
  const reading = { lean: -0.5, available: true, fresh: 2, htf: "down", charts: [], tf_weights: {}, summary: "s", trigger_5m: null };
  const r = mssWitnessRecord({ mode: "record", reading, actual: { score: 0.3, long_share: 0.7, short_share: 0.3 }, withMss: { score: -0.1, long_share: 0.45, short_share: 0.55 }, checks, thresholds: t, stance: "BUY", weight: 0.25 });
  const fitted = mssWitnessRecord({ mode: "record", reading, actual: { score: 0.3, long_share: 0.7, short_share: 0.3 }, withMss: { score: -0.1, long_share: 0.45, short_share: 0.55 }, checks, thresholds: t, stance: "BUY" });
  assert.deepEqual([fitted.weight, fitted.available, fitted.counted, fitted.would_change, fitted.to], [0, true, false, false, null], "the fitted weight 0 counts nothing and changes nothing");
  assert.deepEqual([r.counted, r.applied, r.replay_without, r.replay_with, r.would_change, r.to, r.rule], [true, false, "BUY", "SELL", true, "SELL", MSS_RULE_TOKEN]);
  const same = mssWitnessRecord({ mode: "record", reading, actual: { score: 0.3, long_share: 0.7, short_share: 0.3 }, withMss: { score: 0.2, long_share: 0.62, short_share: 0.38 }, checks, thresholds: t, weight: 0.25 });
  assert.deepEqual([same.would_change, same.to], [false, null]);
  const notCounted = mssWitnessRecord({ mode: "record", reading: { ...reading, available: false, lean: null }, actual: { score: 0.3 }, withMss: { score: -0.3 }, checks, thresholds: t, weight: 0.25 });
  assert.equal(notCounted.would_change, false, "no fresh reading: nothing would change");
  assert.doesNotMatch(JSON.stringify(r), PRICE_LIKE);
});

// ---------------------------------------------------------------- record is byte-equal to off

test("MW-8 record leaves the witnesses, the quorum, the stance, the trade, the EA signal, Omega and the council's evidence byte-equal to off on the real capture", () => {
  let traded = 0, counted = 0, changes = 0;
  for (const clock of CLOCKS) {
    for (const v of VARIANTS) {
      const bars = chartsOf(clock, v.dir);
      const off = run(clock, bars, OFF), unset = run(clock, bars, {}), rec = run(clock, bars, RECORD);
      for (let i = 0; i < COUNCILS.length; i++) {
        const label = `${clock.name} ${v.name} ${COUNCILS[i].answer?.stance ?? "fallback"}`;
        assert.equal(JSON.stringify(BEHAVIOUR(rec[i])), JSON.stringify(BEHAVIOUR(off[i])), label);
        assert.equal(JSON.stringify(off[i].record), JSON.stringify(unset[i].record), `${label}: off is unset`);
        assert.equal("mss_witness" in off[i].record, false);
        assert.equal("mss_witness" in off[i].assessment, false);
        const { mss_witness: m, ...restRec } = rec[i].record;
        assert.equal(JSON.stringify(restRec), JSON.stringify(off[i].record), `${label}: only decision.mss_witness is new`);
        assert.deepEqual(datasetFeatures(rec[i].record), datasetFeatures(off[i].record), `${label}: the model's features`);
        assert.equal(m.mode, "record");
        assert.equal(m.applied, false);
        assert.ok(!rec[i].record.witnesses.some((c) => c.key === MSS_KEY), `${label}: no MSS card in record`);
        assert.deepEqual(m.quorum_without, { score: off[i].record.quorum.score, long_share: off[i].record.quorum.long_share, short_share: off[i].record.quorum.short_share });
        assert.doesNotMatch(JSON.stringify(m), PRICE_LIKE, `${label}: price-free`);
        if (rec[i].record.trade) traded++;
        if (m.available) counted++;
        assert.equal(m.counted, false, `${label}: the fitted weight 0 counts nothing`);
        assert.equal(m.would_change, false, `${label}: so nothing would change`);
        assert.deepEqual(m.quorum_with, m.quorum_without);
        if (m.would_change) changes++;
      }
    }
  }
  assert.ok(traded > 0 && counted > 0, "decisions trade and the readings are recorded");
  assert.equal(changes, 0);
});

test("MW-9 record through runDecisionEngine (the fallback council, a sqlite D1): the stored decision equals off's but for decision.mss_witness", async () => {
  const stored = async (env, bars) => {
    de.resetDecisionSchemaCacheForTests();
    const clock = CLOCKS[1];
    const r = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { throw new Error("model down"); } }, ...BASE_ENV, ...clock.env, ...env };
    await r.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    await de.runDecisionEngine(r, { barClose: clock.close, now: clock.now, clock: () => clock.now + 5_000, loaded: loadedOf(clock, bars) });
    return JSON.parse(r.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  };
  for (const v of VARIANTS) {
    const bars = chartsOf(CLOCKS[1], v.dir);
    const off = await stored(OFF, bars), rec = await stored(RECORD, bars);
    const { mss_witness, ...rest } = rec;
    assert.equal(JSON.stringify(rest), JSON.stringify(off), v.name);
    assert.equal(mss_witness.mode, "record");
    assert.deepEqual([mss_witness.available, mss_witness.counted, mss_witness.weight], [true, false, 0]);
  }
});

// ---------------------------------------------------------------- on

test("MW-10 on at the fitted weight 0: no card joins the quorum, the decision equals off's but for decision.mss_witness (record's readings kept); a missing reading likewise", () => {
  const clock = CLOCKS[1];
  for (const bars of [...VARIANTS.map((v) => chartsOf(clock, v.dir)), {}]) {
    const off = run(clock, bars, OFF), rec = run(clock, bars, RECORD), on = run(clock, bars, ON);
    for (let i = 0; i < COUNCILS.length; i++) {
      assert.ok(!on[i].record.witnesses.some((c) => c.key === MSS_KEY), "no MSS card at weight 0");
      assert.ok(!on[i].evidence.witnesses.some((w) => w.key === MSS_KEY), "the council sees no MSS witness");
      const { mss_witness: m, ...rest } = on[i].record;
      assert.equal(JSON.stringify(rest), JSON.stringify(off[i].record));
      assert.equal(JSON.stringify(BEHAVIOUR(on[i])), JSON.stringify(BEHAVIOUR(off[i])));
      assert.deepEqual([m.mode, m.applied, m.counted, m.would_change], ["on", false, false, false]);
      assert.deepEqual(m.charts, rec[i].record.mss_witness.charts, "the same readings as record");
    }
  }
});

// ---------------------------------------------------------------- hashes, inputs, Gating

test("MW-11 hash impact: none; no ENGINE_CODE module reads the witness; not an era switch", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  assert.ok(!/mss_witness|mss-witness|MSS_WITNESS_MODE/.test(engineCodeSource()));
  assert.equal("mss-witness" in ENGINE_CODE, false);
  for (const f of ["ea-signal", "omega-engine", "omega-broker", "position-manager"]) assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /mss[-_]witness|MSS_WITNESS/i, f);
  assert.ok(!ERA_SWITCHES.some((s) => /mss/i.test(s)));
});

test("MW-12 the charts reach the MSS witness only while the switch is not off (off: the 5m series read once, for the Technical card's harmonics; SW2), the 5m series once (shared with the ICT trigger), and never stored with the inputs", async () => {
  const series = { candles: Array.from({ length: 200 }, (_, i) => ({ open_time: new Date(i * 300_000).toISOString(), close_time: new Date((i + 1) * 300_000).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5 })) };
  const reads = [];
  const env = (mss, ict = "off") => ({ MSS_WITNESS_MODE: mss, ICT_SETUP_MODE: ict, SIGNAL_CACHE: { get: async (k) => { reads.push(k); return JSON.stringify(series); }, put: async () => {} }, DB: null });
  const on = await se.loadStrategyInputs(env("record"), { now: 1e12 });
  assert.deepEqual(Object.keys(on.mssBars), ["5", "15", "60", "240", "D"]);
  assert.equal(on.mssBars["5"].length, 160);
  assert.equal(reads.filter((k) => k.endsWith("|5m")).length, 1);
  assert.equal("mssBars" in slimInputs(on), false, "never stored in strategy_inputs");
  reads.length = 0;
  await se.loadStrategyInputs(env("record", "record"), { now: 1e12 });
  assert.equal(reads.filter((k) => k.endsWith("|5m")).length, 1, "one 5m read for both readers");
  reads.length = 0;
  const off = await se.loadStrategyInputs(env("off"), { now: 1e12 });
  assert.equal("mssBars" in off, false);
  assert.equal(reads.filter((k) => k.endsWith("|5m")).length, 1, "off: one 5m read, for the Technical card's harmonics only (SW2)");
});

test("MW-13 the Gating node: decision.mss_witness passes price-free (sides, kinds, ages, weights); the 7-day tally counts would_change to BUY, SELL and WAIT", () => {
  const clock = CLOCKS[1];
  const rec = run(clock, chartsOf(clock, 1), RECORD)[0].record;
  const part = mssWitnessPart(rec);
  assert.equal(part.charts.length, 5);
  assert.equal(part.mode, "record");
  assert.doesNotMatch(JSON.stringify(part), PRICE_LIKE);
  for (const x of [null, undefined, 3, "x"]) assert.equal(mssWitnessPart({ mss_witness: x }), null);
  assert.match(MSS_TALLY_SQL, /^SELECT /);
  const t = mssWitnessTally([{ would_change: 1, to_stance: "WAIT", n: 3, counted: 3 }, { would_change: 1, to_stance: "SELL", n: 1, counted: 1 }, { would_change: 0, to_stance: null, n: 10, counted: 6 }]);
  assert.deepEqual(t, { days: 7, decisions: 14, counted: 10, would_change: 4, to: { BUY: 0, SELL: 1, WAIT: 3 } });
  assert.deepEqual(mssWitnessTally(null), { days: 7, decisions: 0, counted: 0, would_change: 0, to: { BUY: 0, SELL: 0, WAIT: 0 } });
});
