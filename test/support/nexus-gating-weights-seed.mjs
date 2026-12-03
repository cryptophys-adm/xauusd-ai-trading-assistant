// The Gating page's witness-weights fixtures (test/fixtures/nexus-gating/weighting-engine*.json): GET /api/weighting/engine's
// body (src/index.ts: { status: "ok", ...readWitnessTuning(env) }) built from the tuner's own pure functions, so the sets,
// their ids, the arms around the active set and the change words are the tuner's (src/witness-tuning.mjs):
//   weighting-engine.json         auto: the tuner moved the daily room up (D1 × 1.5) on 2026-11-29; the replay over 21
//                                 days, its arms with their verdicts, the reverse shadow and the history.
//   weighting-engine-frozen.json  WITNESS_TUNING_MODE default: the B-11 set, source default, no arms.
// The replay's counts are stated here (a seed, not a capture); the shape is readWitnessTuning's (test GT21 checks both).
// Regenerate: node test/support/nexus-gating-weights-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXTENDED_WITNESS_WEIGHTS } from "../../src/decision-engine.mjs";
import { WITNESS_TUNING_VERSION, WITNESS_TIMEFRAME, neighbourWeights, ownerPinView, shiftWeights, weightsChange, witnessWeightsId } from "../../src/witness-tuning.mjs";

export const WEIGHTS_FILES = { "weighting-engine.json": "auto", "weighting-engine-frozen.json": "frozen" };

const B11 = { ...EXTENDED_WITNESS_WEIGHTS };
const head = { version: WITNESS_TUNING_VERSION, family: "witness_weighting", timeframe: WITNESS_TIMEFRAME, name: "Decision Engine witness weights" };
const holm = (live) => ({ month: "2026-12", alpha: 0.05, tests: live.length, live });
/** The seed's "now" for the owner's pin view (item 7, #837: `owner_pin`, the tuner's own ownerPinView). */
const SEED_NOW = Date.parse("2026-12-03T10:00:00.000Z");

/** The arms' replay, stated per changed witness and direction (the rest collect). */
const ARM_STATS = {
  "D1:up": { same: 1540, differing: 61, acc: 0.551, ctrl: 0.542, entries: 418, p: 0.21, holm: 0.84, verdict: "not_better" },
  "D1:down": { same: 1540, differing: 74, acc: 0.533, ctrl: 0.542, entries: 391, p: 0.44, holm: 1, verdict: "not_better" },
  "STRATEGY_AGENTS:up": { same: 1540, differing: 52, acc: 0.561, ctrl: 0.542, entries: 410, p: 0.012, holm: 0.048, verdict: "holdout_failed" },
  "CALENDAR:down": { same: 1540, differing: 38, acc: 0.547, ctrl: 0.542, entries: 400, p: 0.33, holm: 1, verdict: "not_better" }
};

export function seedWeights() {
  const active = shiftWeights(B11, "D1", 1.5);
  const activeId = witnessWeightsId(active), b11Id = witnessWeightsId(B11);
  const candidates = neighbourWeights(active).map((arm) => {
    const s = ARM_STATS[`${arm.changed}:${arm.direction}`];
    const tally = s ? { bars: s.same - 100, candidate_better: Math.round(s.differing * s.acc), control_better: Math.round(s.differing * s.ctrl), p_value: s.p, accuracy: s.acc, control_accuracy: s.ctrl } : { bars: 0, candidate_better: 0, control_better: 0, p_value: null, accuracy: null, control_accuracy: null };
    return {
      ...arm, same_decisions: s?.same ?? 0, differing_decisions: s?.differing ?? 0, entries_taken: s?.entries ?? 0,
      paired: { candidate_better: tally.candidate_better, control_better: tally.control_better, p_value: tally.p_value, significance: 0.05 },
      accuracy: tally.accuracy, control_accuracy: tally.control_accuracy,
      discovery: { ...tally, p_holm: s ? s.holm : null }, holdout: { bars: s ? 100 : 0, candidate_better: 0, control_better: 0, p_value: null, accuracy: s?.acc ?? null, control_accuracy: s?.ctrl ?? null, required_bars: 100, complete: Boolean(s) },
      criteria: { minimum_sample: Boolean(s), higher_outcome_score: s ? s.verdict === "holdout_failed" : null, holdout_no_worse: s ? s.verdict !== "holdout_failed" : null },
      verdict: s?.verdict ?? "collecting"
    };
  });
  const auto = {
    status: "ok", window_days: 21, scoring: "cryptophys.outcome-scoring.v3", mode: "auto",
    active: { id: activeId, weights: active, source: "auto_tuned", activated_at: "2026-11-29T14:00:00.000Z", change: weightsChange(active) },
    default_weights: B11, ...head, rooms: 1612,
    control: { id: activeId, weights: active, change: "none: the active weights", scored_rooms: 1540, accuracy: 0.542, entries_taken: 402 },
    replay_fidelity: { checks: 3100, matched: 3056, share: 0.986 },
    holm: holm(candidates.filter((c) => c.criteria.minimum_sample).map((c) => c.id)),
    candidates,
    reverse: { previous_id: b11Id, since: "2026-11-29T14:00:00.000Z", rooms: 380, previous_better: 41, active_better: 52, p_value: 0.31, previous_accuracy: 0.531, active_accuracy: 0.548 },
    history: [
      { kind: "activated", from: b11Id, reason: "daily room up: better on discovery (Holm) and no worse on the holdout", at: "2026-11-29T14:00:00.000Z", id: activeId }
    ]
  };
  auto.owner_pin = ownerPinView({}, auto.active, { previous: B11, history: auto.history }, SEED_NOW);
  const frozen = {
    status: "ok", window_days: 21, scoring: "cryptophys.outcome-scoring.v3", mode: "default",
    active: { id: b11Id, weights: B11, source: "default", activated_at: null, change: weightsChange(B11) },
    default_weights: B11, ...head, rooms: 1612,
    control: { id: b11Id, weights: B11, change: "none: the active weights", scored_rooms: 1540, accuracy: 0.538, entries_taken: 395 },
    replay_fidelity: { checks: 3100, matched: 3056, share: 0.986 }, holm: holm([]), candidates: [], reverse: null, history: []
  };
  frozen.owner_pin = ownerPinView({}, { ...frozen.active, frozen: true }, { previous: null, history: [] }, SEED_NOW);
  return { auto, frozen };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = seedWeights();
  const dir = new URL("../fixtures/nexus-gating/", import.meta.url);
  for (const [name, key] of Object.entries(WEIGHTS_FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(WEIGHTS_FILES).length} fixtures to test/fixtures/nexus-gating/`);
}
