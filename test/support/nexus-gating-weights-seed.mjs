// The Gating page's witness-weights fixtures (test/fixtures/nexus-gating/weighting-engine*.json): GET /api/weighting/engine's
// body (src/index.ts: { status: "ok", ...readWitnessTuning(env) }) built from the tuner's own pure functions, so the sets,
// their ids, the arms around the active set and the change words are the tuner's (src/witness-tuning.mjs):
//   weighting-engine.json         auto: the tuner moved the daily room up (D1 × 1.5) on 2026-11-29; the replay over 21
//                                 days, its arms with their verdicts, the reverse shadow and the history.
//   weighting-engine-frozen.json  WITNESS_TUNING_MODE default: the B-11 set, source default, no arms.
//   weighting-engine-pinned.json  item 7 (#837): the owner pinned a set (the 1-hour room raised, the rest rescaled by the
//                                 tuner's own shiftWeights) on 2026-12-02; the tuner keeps running from it (2026-12-04):
//                                 its arms drawn around the owner's set, the reverse shadow against the set before the
//                                 pin; owner_pin from the tuner's ownerPinView.
//   weighting-engine-seeded.json  2026-12-04: the tuner replaced the owner's set at its next sweep with a better arm
//                                 (source auto_tuned, owner_pin.pinned false, owner_seed kept as information).
//   weights-pin-preview.json      POST /omega/api/witness-weights { weights }: setOwnerWitnessWeights' preview (no write).
//   weights-impact.json           POST /omega/api/witness-weights/replay { weights }: witnessWeightsImpact's body, its
//                                 counts from the tuner's own witnessImpact and replayFidelity over synthetic stored
//                                 decisions (a seeded generator below; the real replay reads D1).
// The replay's counts are stated here (a seed, not a capture); the shape is readWitnessTuning's (test GT21 checks both).
// Regenerate: node test/support/nexus-gating-weights-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXTENDED_WITNESS_WEIGHTS } from "../../src/decision-engine.mjs";
import { OWNER_SEED_WORD, OWNER_WITNESS_BOUNDS, WITNESS_KEYS, autoCooldownUntil, WITNESS_TUNING_VERSION, WITNESS_TIMEFRAME, neighbourWeights, ownerPinView, ownerWeightsOf, replayFidelity, replayDecision, shiftWeights, weightsChange, witnessImpact, witnessWeightsId } from "../../src/witness-tuning.mjs";

export const WEIGHTS_FILES = { "weighting-engine.json": "auto", "weighting-engine-frozen.json": "frozen", "weighting-engine-pinned.json": "pinned", "weights-pin-preview.json": "pinPreview", "weights-impact.json": "impact", "weighting-engine-seeded.json": "seeded" };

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

  // Item 7: the owner's set, the 1-hour room × 1.4 with the rest rescaled (shiftWeights), stored as the route stores it.
  const owner = ownerWeightsOf(shiftWeights(active, "H1", 1.4));
  const ownerId = witnessWeightsId(owner);
  const pinnedAt = "2026-12-02T08:15:00.000Z";
  const pinnedArms = neighbourWeights(owner).map((arm) => ({
    ...arm, same_decisions: 0, differing_decisions: 0, entries_taken: 0,
    paired: { candidate_better: 0, control_better: 0, p_value: null, significance: 0.05 }, accuracy: null, control_accuracy: null,
    discovery: { bars: 0, candidate_better: 0, control_better: 0, p_value: null, accuracy: null, control_accuracy: null, p_holm: null },
    holdout: { bars: 0, candidate_better: 0, control_better: 0, p_value: null, accuracy: null, control_accuracy: null, required_bars: 100, complete: false },
    criteria: { minimum_sample: false, higher_outcome_score: null, holdout_no_worse: null }, verdict: "collecting"
  }));
  const pinnedHistory = [...auto.history, { kind: "owner_pinned", from: activeId, reason: weightsChange(owner, active), at: pinnedAt, id: ownerId }];
  const pinnedActive = { id: ownerId, weights: owner, source: "owner", activated_at: pinnedAt, change: weightsChange(owner), pinned_at: pinnedAt };
  const pinned = {
    status: "ok", window_days: 21, scoring: "cryptophys.outcome-scoring.v3", mode: "owner_pinned",
    active: pinnedActive, default_weights: B11, ...head, rooms: 1618,
    control: { id: ownerId, weights: owner, change: "none: the active weights", scored_rooms: 1546, accuracy: 0.537, entries_taken: 411 },
    replay_fidelity: { checks: 3112, matched: 3069, share: 0.986 }, holm: holm([]), candidates: pinnedArms,
    // 2026-12-04: the reverse shadow compares the owner's set with the set before the pin, as for any active set.
    reverse: { previous_id: activeId, since: pinnedAt, rooms: 104, previous_better: 3, active_better: 4, p_value: 1, previous_accuracy: 0.538, active_accuracy: 0.545 },
    history: pinnedHistory
  };
  pinned.owner_pin = ownerPinView({}, pinnedActive, { previous: active, history: pinnedHistory }, SEED_NOW);

  // The owner's next draft against the auto set in force: the same set (so the preview, the impact and the pin agree).
  const pinPreview = {
    ok: true, confirm_required: true,
    preview: {
      from: activeId, from_weights: active, from_source: "auto_tuned", to: ownerId, weights: owner,
      sum: Math.round(WITNESS_KEYS.reduce((t, k) => t + owner[k], 0) * 1e4) / 1e4,
      change: weightsChange(owner, active), change_from_default: weightsChange(owner),
      tuner: OWNER_SEED_WORD, cooldown_until: autoCooldownUntil({ history: auto.history }, SEED_NOW), bounds: OWNER_WITNESS_BOUNDS
    }
  };
  const { decisions, outcome } = syntheticReplay(active);
  const impact = {
    ok: true, window_days: 21, scoring: "cryptophys.outcome-scoring.v3", decisions: decisions.length,
    active: { id: activeId, source: "auto_tuned" }, proposed: { id: ownerId, weights: owner, change: weightsChange(owner, active) },
    ...witnessImpact({ decisions, outcome, active, proposed: owner }),
    replay_fidelity: replayFidelity(decisions),
    caveats: [
      "Only the quorum check is recomputed; every other guardrail keeps its recorded result.",
      "The council's own choice and confidence cannot be replayed: this measures what the weights let through.",
      "POSITIONING and MSS stay at their recorded weights (outside the tuner).",
      "Stances are scored on the closed 15m bars (cryptophys.outcome-scoring.v3); not trade results in R."
    ]
  };
  // 2026-12-04: the tuner keeps running from the owner's set. Here an arm around it (the 4-hour room down) was better on
  // discovery and holdout; the cooldown ran from the tuner's own last change (29 Nov 14:00 + 7 days), so it replaced the
  // owner's set at its first sweep after 6 Dec 14:00. The decisions record auto_tuned from then on.
  const tuned = neighbourWeights(owner).find((a) => a.changed === "H4" && a.direction === "down");
  const tunedId = tuned.id, replacedAt = "2026-12-06T14:06:00.000Z", seededNow = Date.parse("2026-12-07T09:00:00.000Z");
  const seededHistory = [...pinnedHistory, { kind: "activated", from: ownerId, reason: `${tuned.change}: better on discovery (Holm) and no worse on the holdout`, at: replacedAt, id: tunedId }];
  const seededActive = { id: tunedId, weights: tuned.weights, source: "auto_tuned", activated_at: replacedAt, change: weightsChange(tuned.weights) };
  const seeded = {
    status: "ok", window_days: 21, scoring: "cryptophys.outcome-scoring.v3", mode: "auto",
    active: seededActive, default_weights: B11, ...head, rooms: 1630,
    control: { id: tunedId, weights: tuned.weights, change: "none: the active weights", scored_rooms: 1558, accuracy: 0.549, entries_taken: 415 },
    replay_fidelity: { checks: 3136, matched: 3093, share: 0.986 }, holm: holm([]),
    candidates: neighbourWeights(tuned.weights).map((arm) => ({ ...pinnedArms[0], ...arm })),
    reverse: { previous_id: ownerId, since: replacedAt, rooms: 76, previous_better: 2, active_better: 3, p_value: 1, previous_accuracy: 0.541, active_accuracy: 0.549 },
    history: seededHistory
  };
  seeded.owner_pin = ownerPinView({}, seededActive, { previous: owner, history: seededHistory, activated_at: replacedAt, source: { auto: true, owner_seed: { id: ownerId, pinned_at: pinnedAt } } }, seededNow);
  return { auto, frozen, pinned, pinPreview, impact, seeded };
}

/** A seeded generator (mulberry32): the same numbers on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * Synthetic stored decisions over 21 days in replayDecision's shape (decisionFromRow's): the witnesses' leans around one
 * bias per decision, the other guardrails as recorded, the quorum recorded with the active set (a few with B-11), and a
 * deterministic score per stance. Only for the impact fixture's counts; no price.
 */
function syntheticReplay(active) {
  const next = rng(20261203);
  const start = Date.parse("2026-11-12T10:00:00.000Z");
  const modes = ["intraday", "intraday", "intraday", "scalp", "scalp", "swing", "range", "intraday"];
  const others = ["market_open", "rooms_current", "levels", "reward", "no_veto", "room"];
  const decisions = [];
  for (let i = 0; i < 1612; i += 1) {
    const close = start + i * 15 * 60_000;
    const bias = (next() - 0.5) * 0.9;
    const witnesses = WITNESS_KEYS.map((key) => ({
      key, available: next() > 0.07, stale: next() < 0.04,
      lean: key === "SESSION" ? null : Math.round(Math.max(-1, Math.min(1, bias + (next() - 0.5) * 1.1)) * 100) / 100,
      at: new Date(close - Math.round(next() * 40) * 60_000).toISOString()
    }));
    const checks = (side) => [{ id: "quorum", pass: false }, ...others.map((id) => ({ id, pass: next() > (side === "long" ? 0.12 : 0.14) }))];
    const d = { key: `xauusd:15m:${new Date(close).toISOString()}`, close_ms: close, mode: modes[i % modes.length], decided_ms: close + 20_000, witnesses, checks: { long: checks("long"), short: checks("short") } };
    const weights = next() < 0.94 ? active : { ...EXTENDED_WITNESS_WEIGHTS };
    const r = replayDecision(d, weights);
    for (const side of ["long", "short"]) d.checks[side][0].pass = next() < 0.985 ? r.quorum[side] : !r.quorum[side];
    d.recorded_weights = weights;
    d.recorded_quorum = { long: d.checks.long[0].pass, short: d.checks.short[0].pass };
    decisions.push(d);
  }
  const score = new Map();
  const outcome = (key, _close, stance) => {
    const k = `${key}|${stance}`;
    if (!score.has(k)) {
      let h = 2166136261;
      for (const c of k) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
      const u = ((h >>> 0) % 1000) / 1000;
      score.set(k, stance === "WAIT" ? (u < 0.52 ? "hit" : "missed_opportunity") : u < 0.55 ? "hit" : u < 0.95 ? "miss" : "neutral");
    }
    return score.get(k);
  };
  return { decisions, outcome };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = seedWeights();
  const dir = new URL("../fixtures/nexus-gating/", import.meta.url);
  for (const [name, key] of Object.entries(WEIGHTS_FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(WEIGHTS_FILES).length} fixtures to test/fixtures/nexus-gating/`);
}
