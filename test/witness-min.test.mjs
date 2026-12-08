// WM1 (owner 2026-12-08: "ok, minimum bobot turunkan jadi 1%", "a, turunkan minimum kartu witness jadi 1%"): the witness
// card floor WITNESS_MIN is 1% (was 2%). A composite card's floor applies to the sum of its parts; a part keeps
// PART_MIN_WEIGHT (0.5%); WITNESS_MAX (28%) and WITNESS_STEP (x / 1.5) are unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import { WITNESS_MIN, WITNESS_MAX, WITNESS_STEP, OWNER_WITNESS_BOUNDS, witnessWeightsProblems, shiftWeights, neighbourWeights, ownerWeightsProblems } from "../src/witness-tuning.mjs";
import { PART_MIN_WEIGHT, COMPOSITE_GROUPS, compositeBoundsProblems, sw2Weights } from "../src/composite-witness.mjs";
import { EXTENDED_WITNESS_WEIGHTS } from "../src/decision-engine.mjs";
import { WITNESS_MIN_WEIGHT } from "../src/witness-weighting.mjs";

const r4 = (x) => Math.round(x * 10_000) / 10_000;
// A valid set with `key` at `value`, the difference taken from STRATEGY_AGENTS (a card well inside its bounds).
const withCard = (key, value) => { const w = { ...EXTENDED_WITNESS_WEIGHTS }; w.STRATEGY_AGENTS = r4(w.STRATEGY_AGENTS + w[key] - value); w[key] = value; return w; };

test("WM1-1 the constants: card floor 1%, part floor 0.5%, ceiling 28%, step 1.5; the owner's bounds and the B-11 derivation carry the same floor", () => {
  assert.deepEqual([WITNESS_MIN, PART_MIN_WEIGHT, WITNESS_MAX, WITNESS_STEP], [0.01, 0.005, 0.28, 1.5]);
  assert.deepEqual([OWNER_WITNESS_BOUNDS.min, OWNER_WITNESS_BOUNDS.part_min, OWNER_WITNESS_BOUNDS.max], [0.01, 0.005, 0.28]);
  assert.equal(WITNESS_MIN_WEIGHT, 0.01);
});

test("WM1-2 the bound accepts a card at 1% and refuses it below; 1.9% (refused before) is now inside", () => {
  assert.deepEqual(witnessWeightsProblems(EXTENDED_WITNESS_WEIGHTS), []);
  for (const v of [0.01, 0.015, 0.019]) {
    assert.deepEqual(witnessWeightsProblems(withCard("H4", v)), [], `H4 at ${v}`);
    assert.deepEqual(ownerWeightsProblems(withCard("H4", v)), [], `the owner's pin, H4 at ${v}`);
  }
  for (const v of [0.0099, 0.005]) {
    assert.ok(witnessWeightsProblems(withCard("H4", v)).includes("out_of_bounds:H4"), `H4 at ${v}`);
    assert.ok(ownerWeightsProblems(withCard("H4", v)).includes("out_of_bounds:H4"));
  }
});

test("WM1-3 the tuner steps a card down to 1% and not past it", () => {
  const at = withCard("H4", 0.015);
  const down = shiftWeights(at, "H4", 1 / WITNESS_STEP);
  assert.ok(down, "0.015 / 1.5 = 0.01 is an arm");
  assert.equal(down.H4, 0.01);
  assert.deepEqual(witnessWeightsProblems(down), []);
  assert.equal(shiftWeights(down, "H4", 1 / WITNESS_STEP), null, "0.01 / 1.5 is below the floor: no arm");
  assert.equal(shiftWeights(withCard("H4", 0.0149), "H4", 1 / WITNESS_STEP), null, "0.0149 / 1.5 < 0.01");
  // A card at the old floor (2%) now has a down arm (2% / 1.5 = 1.33%); before WM1 it had none.
  const two = withCard("H4", 0.02);
  const arm = shiftWeights(two, "H4", 1 / WITNESS_STEP);
  assert.ok(arm && Math.abs(arm.H4 - 0.0133) < 1e-9);
  assert.ok(neighbourWeights(two).some((n) => n.changed === "H4" && n.direction === "down"));
});

test("WM1-4 a composite card's sum keeps the 1% floor; its parts keep 0.5%", () => {
  const macro = COMPOSITE_GROUPS.MACRO;
  // Each Macro part at its own floor: the card sums to 1.5%, inside 1% (it was refused under 2%).
  const w = { ...EXTENDED_WITNESS_WEIGHTS };
  const freed = macro.reduce((s, k) => s + w[k] - PART_MIN_WEIGHT, 0);
  for (const k of macro) w[k] = PART_MIN_WEIGHT;
  w.STRATEGY_AGENTS = r4(w.STRATEGY_AGENTS + freed);
  if (w.STRATEGY_AGENTS > WITNESS_MAX) { const over = r4(w.STRATEGY_AGENTS - WITNESS_MAX); w.STRATEGY_AGENTS = WITNESS_MAX; w.H1 = r4(w.H1 + over); }
  assert.deepEqual(compositeBoundsProblems(w, { min: WITNESS_MIN, max: WITNESS_MAX }), []);
  assert.deepEqual(compositeBoundsProblems(w, { min: 0.02, max: WITNESS_MAX }), ["card_bounds:MACRO"], "the old floor refused it");
  assert.deepEqual(witnessWeightsProblems(w), []);
  // A part below its own floor is still out of bounds.
  const low = { ...w, MACRO_CALENDAR: 0.004, H1: r4(w.H1 + 0.001) };
  assert.ok(witnessWeightsProblems(low).includes("out_of_bounds:MACRO_CALENDAR"));
  // The card's sum is checked against the floor directly (a synthetic card under 1%).
  assert.deepEqual(compositeBoundsProblems({ ...w, MACRO_DRIVERS: 0.003, MACRO_CALENDAR: 0.003, NEWS: 0.003 }, { min: WITNESS_MIN, max: WITNESS_MAX }), ["card_bounds:MACRO"]);
});

test("WM1-5 the live state stored on 2026-12-04 (read-only, folded by SW2) is still a valid set; no card sits at either floor", () => {
  const stored = { D1: 0.073, H4: 0.05, H1: 0.09, M15: 0.081, NEWS: 0.044, MACRO: 0.0383, STRATEGY: 0.088, KEY_LEVELS: 0.051, REGIME: 0.053, TREND_TF: 0.045, MACRO_DRIVERS: 0.112, SESSION: 0.02, CALENDAR: 0.0917, STRATEGY_AGENTS: 0.163 };
  const w = sw2Weights(stored);
  assert.deepEqual(witnessWeightsProblems(w), []);
  const parts = new Set(Object.values(COMPOSITE_GROUPS).flat());
  const cards = { ...Object.fromEntries(Object.keys(w).filter((k) => !parts.has(k)).map((k) => [k, w[k]])), ...Object.fromEntries(Object.entries(COMPOSITE_GROUPS).map(([c, ks]) => [c, r4(ks.reduce((s, k) => s + w[k], 0))])) };
  assert.ok(Object.values(cards).every((v) => v > 0.02), JSON.stringify(cards));
});
