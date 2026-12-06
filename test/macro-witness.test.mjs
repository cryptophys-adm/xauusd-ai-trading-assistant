// SW1b (owner 2026-12-06: "kompromikan sebagai witness dan evidencenya di fundamental"): the macro room and the dollar and
// yields are one witness, key MACRO, at both weights; its parts stay on the card. No network: pure cards and the frozen
// 2026-11-20 capture.
import test from "node:test";
import assert from "node:assert/strict";
import * as de from "../src/decision-engine.mjs";
import * as mw from "../src/macro-witness.mjs";
import * as se from "../src/strategy-engine.mjs";
import { replayDecision, withCurrentWitnesses, ownerWeightsOf, witnessWeightsProblems } from "../src/witness-tuning.mjs";
import { WITNESS_PRIORS, WITNESS_KEYS as WEIGHTING_KEYS, validateWitnessWeights } from "../src/witness-weighting.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const NOW = Date.parse("2026-12-04T10:00:00Z");
const W = de.EXTENDED_WITNESS_WEIGHTS;
const card = (key, weight, lean, extra = {}) => ({ key, label: key, weight, available: lean != null, stale: false, lean, side: null, at: null, ...extra });
const sum = (o) => Object.values(o).reduce((s, v) => s + v, 0);
// Today's (SW1) two cards and the rest of a council.
const rest = () => [card("D1", 0.1263, -0.5), card("H4", 0.1263, -0.4), card("H1", 0.1263, 0.3), card("M15", 0.0947, -0.2), card("NEWS", 0.0632, 0.1), card("STRATEGY_AGENTS", 0.1263, 0.2)];
const room = (lean, extra = {}) => card("MACRO", 0.0315, lean, { confidence: 0.6, summary: "The macro room leans.", at: new Date(NOW - 2 * 3_600_000).toISOString(), ...extra });
const drivers = (lean, extra = {}) => card("MACRO_DRIVERS", 0.0237, lean, { summary: "DXY -0.42% in 24h", ...extra });
const merged = (r, d) => [...rest(), mw.mergeMacroCards(r, d, { driversAsOf: "2026-12-04T08:00:00.000Z" })];

test("MAC-1 both parts counting: the quorum score is the two old cards', at their ages and their discounts", () => {
  const discounts = { quorum_weighting_input: { agent_weight_discounts: { MACRO: 0.8, MACRO_DRIVERS: 0.5 } } };
  for (const [lr, ld] of [[-0.5, 0.84], [0.3, 0.2], [-0.1, -0.12], [0.9, -0.9], [0.05, 0.6]]) {
    const old = [...rest(), room(lr), drivers(ld)];
    const now = merged(room(lr), drivers(ld));
    for (const opts of [{ now: NOW }, { now: NOW, analytics: discounts }, { now: NOW + 5 * 3_600_000 }]) {
      const a = de.quorumOf(old, opts), b = de.quorumOf(now, opts);
      assert.equal(b.score, a.score, `${lr},${ld} ${JSON.stringify(opts)}: the score`);
      assert.equal(b.weight, a.weight, "the counted weight");
      assert.equal(b.witnesses, a.witnesses - 1, "one witness where there were two");
    }
    const m = now.at(-1);
    assert.equal(m.weight, 0.0552);
    assert.equal(m.lean, Math.round(((0.0315 * lr + 0.0237 * ld) / 0.0552) * 100) / 100, "the weight-blended lean");
  }
  // Only the per-card |lean| >= LEAN share test differs: a neutral room and a bullish dollar were one directional card of
  // 0.0237; together they are one card of 0.0552 that leans with the blend (0.05 x 0.57 + 0.6 x 0.43 = 0.29).
  const a = de.quorumOf([...rest(), room(0.05), drivers(0.6)], { now: NOW }), b = de.quorumOf(merged(room(0.05), drivers(0.6)), { now: NOW });
  assert.equal(b.score, a.score);
  assert.ok(b.long_share > a.long_share, `${b.long_share} > ${a.long_share}`);
});

test("MAC-2 one part missing or stale: the other carries the full combined weight; MAC-3 both out: the card does not count", () => {
  for (const [r, d, who] of [[room(-0.5), drivers(null, { stale: true }), "room"], [room(-0.5, { stale: true }), drivers(0.84), "drivers"], [room(null), drivers(0.84), "drivers"], [room(-0.5), null, "room"]]) {
    const m = mw.mergeMacroCards(r, d);
    const part = who === "room" ? r : d;
    assert.deepEqual([m.available, m.stale, m.lean, m.weight], [true, false, part.lean, d ? 0.0552 : 0.0315], who);
    assert.deepEqual([m.parts.room.share, m.parts.drivers.share], who === "room" ? [1, 0] : [0, 1]);
    // The quorum: the counting part at the card's whole weight.
    const q = de.quorumOf([...rest(), m], { now: NOW });
    const alone = de.quorumOf([...rest(), { ...part, weight: m.weight, at: who === "room" ? r.at : null }], { now: NOW });
    assert.deepEqual(q, alone, who);
  }
  for (const [r, d] of [[room(-0.5, { stale: true }), drivers(null, { stale: true })], [room(null), drivers(null)], [room(null, { stale: true }), null]]) {
    const m = mw.mergeMacroCards(r, d);
    assert.equal(m.lean, null);
    assert.equal(de.quorumOf([...rest(), m], { now: NOW }).witnesses, de.quorumOf(rest(), { now: NOW }).witnesses, "not counted");
    assert.deepEqual(de.quorumOf([...rest(), m], { now: NOW }), de.quorumOf(rest(), { now: NOW }));
  }
  assert.deepEqual([mw.mergeMacroCards(room(0.2, { stale: true }), drivers(null, { stale: true })).stale, mw.mergeMacroCards(room(null), drivers(null)).available], [true, false], "stale shown, nothing is unavailable");
});

// The live tuned set (witness_weighting_state, active since 2026-12-04 03:01Z, relayed by the orchestrator 2026-12-06):
// MACRO 0.0383 and MACRO_DRIVERS 0.112, CALENDAR 0.0917; the other keys rescaled so the set sums to 1 (their exact live values
// do not matter here).
const LIVE = (() => {
  const fixed = { MACRO: 0.0383, MACRO_DRIVERS: 0.112, CALENDAR: 0.0917, SESSION: 0.02 };
  const others = Object.keys(W).filter((k) => !(k in fixed));
  const room = 1 - Object.values(fixed).reduce((t, v) => t + v, 0), base = others.reduce((t, k) => t + W[k], 0);
  const out = { ...fixed };
  for (const k of others) out[k] = Math.round((W[k] * room) / base * 10000) / 10000;
  out.D1 = Math.round((out.D1 + 1 - sum(out)) * 10000) / 10000;
  return out;
})();

test("MAC-4 the weights keep a key per part; the card weighs their sum; every stored or tuned set keeps its own split", () => {
  // The weight sets: MACRO the room's part, MACRO_DRIVERS the dollar and yields' part; 14 keys, sum 1, as before SW1b.
  assert.deepEqual([W.MACRO, W.MACRO_DRIVERS], [0.0315, 0.0237]);
  assert.ok(Math.abs(sum(W) - 1) < 1e-9, `${sum(W)}`);
  assert.deepEqual({ ...WITNESS_PRIORS }, { ...W });
  assert.ok(WEIGHTING_KEYS.includes("MACRO") && WEIGHTING_KEYS.includes("MACRO_DRIVERS"), "the tuner and Aether tune each part");
  assert.equal(de.WITNESS_WEIGHTS.MACRO_DRIVERS, undefined, "the base set never had it");
  // The live tuned set: the parts are its own stored values (0.0383 room, 0.112 dollar and yields), the card 0.1503.
  assert.ok(Math.abs(sum(LIVE) - 1) < 1e-9);
  assert.deepEqual(witnessWeightsProblems(LIVE), [], "a valid tuned set");
  for (const set of [de.activeWitnessWeights({ GLOBAL_DECISION_WEIGHTED: "true", DYNAMIC_WITNESS_WEIGHTS: LIVE }), withCurrentWitnesses(LIVE), ownerWeightsOf(LIVE), validateWitnessWeights(LIVE).normalised]) {
    assert.deepEqual(mw.macroPartWeights(set), { room: 0.0383, drivers: 0.112 }, "every reader keeps the stored split");
  }
  const live = de.witnessCards({ global: { timeframes: [{ key: "MACRO", available: true, lean: -0.3, at: new Date(NOW).toISOString() }] }, strategy: null, context: { independent: { macro_drivers: { lean: 0.6, stale: false, summary: "DXY -0.3% in 24h" } } }, env: { GLOBAL_DECISION_WEIGHTED: "true", DYNAMIC_WITNESS_WEIGHTS: LIVE } });
  const m = live.find((c) => c.key === "MACRO");
  assert.deepEqual([m.weight, m.parts.room.weight, m.parts.drivers.weight], [0.1503, 0.0383, 0.112]);
  assert.equal(m.lean, Math.round(((0.0383 * -0.3 + 0.112 * 0.6) / 0.1503) * 100) / 100);
  // Under the live set, with both parts counting, the score is the two old cards' (each at its own stored weight).
  for (const [lr, ld] of [[-0.3, 0.6], [0.5, 0.2], [-0.9, -0.1]]) {
    const r = room(lr, { weight: 0.0383 }), d = drivers(ld, { weight: 0.112 });
    const a = de.quorumOf([...rest(), r, d], { now: NOW }), b = de.quorumOf([...rest(), mw.mergeMacroCards(r, d)], { now: NOW });
    assert.deepEqual([b.score, b.weight], [a.score, a.weight], `${lr},${ld}`);
  }
  // A set with only MACRO (never written by this code) splits it by the B-11 ratio.
  const only = mw.macroPartWeights({ MACRO: 0.0552 });
  assert.ok(Math.abs(only.room - 0.0315) < 1e-12 && Math.abs(only.drivers - 0.0237) < 1e-12);
  // The cards: one MACRO at the sum of its keys; the counted total is the set's total.
  const cards = de.witnessCards({ global: { timeframes: [] }, strategy: null, context: { independent: {} }, env: { GLOBAL_DECISION_WEIGHTED: "true" } });
  assert.deepEqual(cards.filter((c) => c.key.startsWith("MACRO")).map((c) => [c.key, c.weight]), [["MACRO", 0.0552]]);
  assert.ok(Math.abs(cards.reduce((t, c) => t + c.weight, 0) - 1) < 1e-9);
  const base = de.witnessCards({ global: { timeframes: [] }, strategy: null, context: {}, env: {} });
  assert.deepEqual([base.find((c) => c.key === "MACRO").weight, base.find((c) => c.key === "MACRO").parts], [de.WITNESS_WEIGHTS.MACRO, undefined], "the base set: MACRO as it was");
  // The tuner's replay splits the card and weighs each part by its own key: the live set's arms move each part alone.
  const ok = [{ id: "quorum", pass: true }, { id: "fresh", pass: true }];
  const dec = { checks: { long: ok, short: ok }, mode: "intraday", decided_ms: NOW, witnesses: merged(room(-0.5), drivers(0.84)) };
  const old = { ...dec, witnesses: [...rest(), room(-0.5), drivers(0.84)] };
  assert.deepEqual(replayDecision(dec, LIVE), replayDecision(old, LIVE));
  assert.deepEqual(mw.splitMacroCard(dec.witnesses.at(-1)).map((c) => [c.key, c.lean]), [["MACRO", -0.5], ["MACRO_DRIVERS", 0.84]]);
});

test("MAC-5 the parts are on the card for Fundamental > Macro Room, and in the council's evidence", () => {
  const T = Date.parse("2026-11-11T14:00:00Z");
  const t = { key: "MACRO", label: "Macro War Room", role: "macro", available: true, lean: -0.3, action: "SELL", confidence: 0.7, summary: "Real yields up.", at: "2026-11-11T13:00:00.000Z", stale: false };
  const md = de.macroDriversLean({ newsContext: { dollar: { change_24h_percent: 0.3, as_of: "2026-11-11T12:00:00.000Z" } }, now: T });
  const cards = de.witnessCards({ global: { timeframes: [t] }, strategy: null, context: { independent: { macro_drivers: md } }, env: { GLOBAL_DECISION_WEIGHTED: "true" } });
  const m = cards.find((c) => c.key === "MACRO");
  assert.deepEqual([m.label, m.role, m.weight, cards.some((c) => c.key === "MACRO_DRIVERS")], ["Macro", "macro room + dollar and yields", 0.0552, false]);
  assert.deepEqual({ lean: m.parts.room.lean, confidence: m.parts.room.confidence, stale: m.parts.room.stale, at: m.parts.room.at }, { lean: -0.3, confidence: 0.7, stale: false, at: t.at });
  assert.deepEqual({ lean: m.parts.drivers.lean, stale: m.parts.drivers.stale, as_of: m.parts.drivers.as_of, summary: m.parts.drivers.summary }, { lean: md.lean, stale: false, as_of: "2026-11-11T12:00:00.000Z", summary: md.summary });
  assert.equal(m.lean, Math.round(((0.0315 * -0.3 + 0.0237 * md.lean) / 0.0552) * 100) / 100);
  assert.match(m.summary, /Real yields up\. \| Dollar and yields: DXY \+0\.3% in 24h/);
  const ev = de.councilEvidence({ barClose: t.at, cards, quorum: de.quorumOf(cards, { now: T }), guards: { long: { checks: [] }, short: { checks: [] } } });
  const w = ev.witnesses.find((c) => c.key === "MACRO");
  assert.deepEqual(w.parts, { room: { lean: -0.3, counts: true }, dollar_and_yields: { lean: md.lean, counts: true } });
  assert.doesNotMatch(JSON.stringify(m.parts), /\d{3,}\.\d/, "no price");
});

test("MAC-6 an older record with the two cards still reads: the replay merges them at their recorded weights", () => {
  const ok = [{ id: "quorum", pass: true }, { id: "fresh", pass: true }];
  const base = { checks: { long: ok, short: ok }, mode: "intraday", decided_ms: NOW };
  const old = { ...base, witnesses: [...rest(), room(-0.5), drivers(0.84)] };
  const fresh = { ...base, witnesses: merged(room(-0.5), drivers(0.84)) };
  assert.deepEqual(replayDecision(old, W), replayDecision(fresh, W));
  assert.deepEqual(mw.withMergedMacro(old.witnesses).filter((c) => c.key.startsWith("MACRO")).map((c) => c.key), ["MACRO"]);
  assert.equal(mw.withMergedMacro(fresh.witnesses), fresh.witnesses, "a record without the old card is read as it is");
});

test("MAC-7 the real capture: one MACRO card in the record, no MACRO_DRIVERS card, the stored quorum is the cards'; no switch", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const DAY = 86_400_000, M15 = 900_000;
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean) => ({ key, label: key, role: key, available: true, lean, action: "WAIT", confidence: 0.6, summary: `${key} reads.`, at: close, stale: false });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "market", target: "tp1", summary: "Sell.", reasons: ["r"], risks: [], weighed: ["MACRO"] };
  de.resetDecisionSchemaCacheForTests();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", MODE_SHADOW_EVIDENCE: "off" };
  const warn = console.warn; console.warn = () => {};
  try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: { inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.4), row("H1", -0.3), row("M15", -0.2), row("NEWS", -0.2), row("MACRO", -0.4)] }, correlations: null }, send: async () => {} }); } finally { console.warn = warn; }
  const d = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  assert.deepEqual(d.witnesses.filter((c) => c.key.startsWith("MACRO")).map((c) => [c.key, c.label, c.weight]), [["MACRO", "Macro", 0.0552]]);
  assert.ok(d.witnesses.find((c) => c.key === "MACRO").parts, "the parts are stored");
  // The era token (orchestrator 2026-12-06): every record names the witness rule it was decided under, price-free.
  assert.deepEqual([d.witness_rule, de.WITNESS_RULE], ["sw1b", "sw1b"]);
  // The owner's "Restart" (2026-12-06): the mode evidence's rule version always ends with the witness rule, so the evidence
  // from before SW1 / SW1b is cut at the deploy, under every switch setting.
  for (const e of [{}, { SQUEEZE_GUARD: "off" }, { MSS_WITNESS_MODE: "on", TP1_MIN_R: "1.2" }]) assert.ok(ruleVersionOf(e).endsWith("+witness_rule@sw1b"), ruleVersionOf(e));
  assert.deepEqual(d.quorum, de.quorumOf(d.witnesses, { now: Date.parse(d.decided_at) - 5_000 }));
  for (const k of ["MACRO_WITNESS_MODE", "SW1B_MODE", "MACRO_MERGE_MODE"]) assert.equal(switchByKey(k) ?? null, null, "the owner: live, no switch");
});
