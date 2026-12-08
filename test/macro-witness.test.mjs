// SW1b (owner 2026-12-06: "kompromikan sebagai witness dan evidencenya di fundamental"): the SW1b card's pure merge, kept
// for the records written under it (SW2 replaced the live card: test/sw2-macro.test.mjs). The macro room and the dollar and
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

test("MAC-6 an older record with the two cards still reads: the replay merges them at their recorded weights", () => {
  const ok = [{ id: "quorum", pass: true }, { id: "fresh", pass: true }];
  const base = { checks: { long: ok, short: ok }, mode: "intraday", decided_ms: NOW };
  const old = { ...base, witnesses: [...rest(), room(-0.5), drivers(0.84)] };
  const fresh = { ...base, witnesses: merged(room(-0.5), drivers(0.84)) };
  assert.deepEqual(replayDecision(old, W), replayDecision(fresh, W));
  assert.deepEqual(mw.withMergedMacro(old.witnesses).filter((c) => c.key.startsWith("MACRO")).map((c) => c.key), ["MACRO"]);
  assert.equal(mw.withMergedMacro(fresh.witnesses), fresh.witnesses, "a record without the old card is read as it is");
});

