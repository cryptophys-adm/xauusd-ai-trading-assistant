# RSI loop inventory (RSI-1 P1, 2026-12-06)

This is the P1 inventory that `docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md` §8 asks for. It lists every self-improvement loop the platform runs today, with its bounds, caps, windows and rules mapped to the cycle in §4.

Each loop listed under "Ledger loop" has a thin adapter in `src/rsi-adapters.mjs`. The adapter is wired after the loop returns at its call site in `src/index.ts` and writes `improvement_ledger` rows when RSI_MODE is "record". Nothing in this table changes a loop.

Column meanings:
- **Step cap**: the largest single change.
- **Weekly cap**: the most changes a week.
- **Evidence window**: the data the loop tunes on.
- **Min n**: the least evidence before it may act.
- **Validation**: the rule that must pass before applying.
- **Rollback**: what reverts a change.

**Gaps** are marked against §4:
- **NV**: no validation on data the loop did not tune on.
- **NR**: no explicit rollback.
- **NH**: no holdout.
- **ND**: no drawdown check.
- **NS**: no step cap.
- **NW**: no weekly cap.

## L1 loops with a ledger adapter

| Ledger loop | File | Level | Subsystem | What it changes | Hard bounds | Step cap | Weekly cap | Evidence window | Min n | Validation | Rollback | Cadence | Gaps vs §4 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `weighting:{15,60,240,1D}` | `src/weighting.mjs` (`applyWeighting`) | L1 | decision_weights | Room quorum weighting point, per timeframe | `WEIGHTING_GRID` | One grid neighbour | 1 per timeframe (7-day cooldown) | Stored room decisions (replay) | 100 rooms for a rollback | Better than active on discovery **and** holdout, Holm-adjusted p | Automatic: the reverse shadow finds it worse (≥ 100 rooms, p < 0.05) | 15m/1H hourly, 4H every 4 h, 1D daily | ND; the holdout is the loop's own split, not the §5 global one |
| `witness_tuning` | `src/witness-tuning.mjs` (`applyWitnessTuning`) | L1 | decision_weights | Decision Engine witness weights | 0.01–0.28 each card (WM1), sum 1 | ×/÷ 1.5 on one witness | 1 (7-day cooldown) | 21 days | 200 decisions + newest 100 held out | Holm p < 0.05 on discovery, confirmed on holdout | Automatic: ≥ 100 decisions, p < 0.05 worse | Hourly | ND |
| `room_tuning:<mode>` | `src/room-tuning.mjs` (`applyRoomTuning`) | L1 | decision_weights | Room guardrail multiple per trading mode | 0.5–1.5 × the 1H range | 0.25 | 1 per mode (7-day cooldown) | 21 days | Same as witness | Same as witness | Automatic, same rule; an owner pin pauses the mode | Hourly | ND |
| `council_knobs:<knob>` | `src/council-knob-tuning.mjs` (`runKnobProposals`) | L1 | council | A council knob goes live from shadow | Registry `src/council-knobs.mjs` | none | none | 60 days learn, 30 days before a retest | 30 changed decisions | Gain > 0.05 R, newest quarter not losing, bootstrap lower bound > 0 | Automatic: the old value did better over ≥ 20 changed decisions | Daily | NS, NW, NH (the newest quarter is in sample), ND |
| `lens_floor:<lens>` | `src/lens-policy.mjs` (`lensFloorStep`, from `runLensStep`) | L1 | decision_weights | Lens A/B weights dropped to their floor | `LENS_KNOBS`; Aether's values clamped | Straight to the floor | none | Lens readings | 20 readings | Hit share under `score_floor` 0.45 | Implicit: the floor lifts once Aether pulls new weights (no rollback event) | 5 min | NV, NH, NR, NW |
| `agent_policy` | `src/agent-policy.mjs` (`agentPolicyStep`) | L1 | council | Strategy agents' status (live / suspended) | `return_window` 15–40, `max_moves_per_week` 1–6 | One status per agent | 3 returns a week (Aether, never above 6) | The last N fresh setups (N = 20) | 15 setups to return, 30 for the breaker | Last N at 0 R or better; breaker mean R < 0 | The breaker suspends | 5 min (after the plan learner); decisive only with AGENT_POLICY_MODE on | NV, NH |
| `agent_breaker` | `src/strategy-agents.mjs` (`syncAgentBreaker`) | L1 | council | Suspended strategy agents | — | One agent per change | none | 90 days | 30 setups | Mean R < 0 (a breaker, no replay) | The agent returns when its record turns non-negative | 5 min | NV, NH, NW |
| `pm_line_breaker:<line>` | `src/pm-line-breaker.mjs` (`pmLineBreakerTick`) | L1 | execution | A Position Manager line goes off | 30 days, 40 tickets | One line | none | Last 15 closes | 15 closes | Mean R < 0 (a breaker) | A version bump or the owner turns the line back on | 5 min | NV, NH, NW |
| `omega_policy` | `src/omega-broker.mjs` (`applyOmegaPolicy`), `src/omega-policy.mjs` | L1 | execution | Omega risk settings from Aether's policy | `OMEGA_POLICY_BOUNDS` | none | none | Omega trades since the apply | 50 trades for a rollback | Aether's own (external); the platform only bounds it | Automatic: PF < 1 and below baseline after ≥ 50 trades; rejected shas and values stay rejected | Hourly (parity sweep); live only with OMEGA_POLICY_AUTO or `policy_auto` | NV (platform side), NH, NS, NW |
| `learned_promotion` | `src/learned-live.mjs` (`runLearnedPromotion`) | L1 | knowledge | Learned notes go live (tested agents, 1H) or retire | — | — | none | Shadow arm results | 40 calls to retire | Shadow verdict better | Automatic retire: worse over ≥ 40 calls at p < 0.05, left the pack, or the switch is off | Hourly | NH (separate), NW, ND |
| `shadow_closures` | `src/shadow-knowledge.mjs` (`runShadowClosures`) | L1 | knowledge | Learned items closed (`learned_live` retired) by their final shadow verdict | — | — | none | Shadow verdicts | Per item | Final verdict not better, failed holdout, or worse | Not applicable (it is a closure) | Hourly | Shadow arm only |
| `confidence_calibration` | `src/confidence-calibration.mjs` (`refreshCalibration`) | L1 | council | Per-model Platt fit and its `applies` flag (change-detected on `applies`) | clip 0.01 | none | none | All outcomes | 50 | Holdout 30 %, ECE ≤ 0.05 | Implicit: a refit that fails the ECE stops applying; KV 6 h TTL | Hourly | NS, NW, NR; the objective is ECE, not R |
| `pattern_calibration` | `src/pattern-calibration.mjs` (`runPatternCalibration`) | L1 | decision_weights | Chart pattern factors (change-detected on active / total patterns) | Factor 0.5–1.5 | none | none | The cached bar series (detection window 60 bars, horizon 30–120 bars) | 20 breakouts (Beta prior 10) | Shrinkage only | Implicit: recomputed hourly; 3-day TTL | Hourly | NV, NH, NR, NS, NW |
| `plan_learning` | `src/plan-learning.mjs` (`runPlanLearning`) | L1 | execution | Learned entry and stop pick (shadow only); change-detected on pick and verdict | `PLAN_RULES` | — | — | 90 days | Pick 20 | Margin 0.05 R, referee 60, holdout 25 %, walk-forward verdict | Not applicable (shadow) | 5 min | Shadow only: no live apply |

## Scoring side, no ledger rows (read-only or reporting)

| Module | Role in §4 |
|---|---|
| `src/tuning-replay.mjs` | Validate: the replay that witness and room tuning use. Read-only. |
| `src/tune-runs.mjs` (`runTuneStep`, D1 `auto_tune_runs`) | Monitor: one row per weighting, witness or room step (the deployed version, the replay, what was applied). The adapters read the same `applied` result after the step. |
| `src/outcome-scoring.mjs` | Score: the objective (point-in-time R, no lookahead). |
| `src/knowledge-verdicts.mjs` | Learn: the shadow arm's verdicts posted to the platform. Report only. |

## Other revert and breaker loops, not adapted in P1

These change or revert live behaviour too, but are outside the §1 list. They are candidates for P2's inventory pass:
- `syncAgentAllocation`, `checkShadowBudget`, `runOwnerKnobRevert`;
- `runAgentVetoRevert`, `runRoomWaiveRevert`, `freshPatternRevert`, `runCdGate`, `limitFirstRevert`;
- `runGridAdapt`, `probationTick`, `runZoneBreaker`, `mizanFloorStep`;
- the model-baseline gate and `evaluateRouterRollback`.

## How the ledger reads these loops

- **Apply and rollback.** An apply writes one row: loop, level L1, subsystem, hashes of the state before and after, a price-free summary, and the loop's own evidence as validation. The row's attribution window is 7 days. A rollback closes the loop's latest open row with `rolled_back` 1.
- **Change-detected loops.** Confidence calibration, pattern calibration and the plan learner report no explicit change. Their adapter hashes the behaviour-relevant part of the result and keeps the last hash per loop in KV `rsi:seen:v1`. The first sight is a baseline; a row is written only when the hash moves.
- **Closing.** A row still open when its window ends is closed by `closeDueImprovements` (`src/rsi-report.mjs`) with an observational before/after reading (mean R at TP1 of closed Signal Ledger trades). The replayed counterfactual comes in P2.
- **Retention.** Closed rows are kept 400 days (`pruneImprovementLedger`). Open rows are never dropped.

## P2: the L2 meta-evaluator and the drawdown breaker (record)

| Part | File | What it computes | Bounds (immutable core) | Cadence | Stored | Gaps vs §4/§5 |
|---|---|---|---|---|---|---|
| L2 meta-evaluator | `src/rsi-meta.mjs` | Per loop over its last 8 closed rows: realised value, hit rate, regret, oscillation, thin windows. Proposed actions: freeze / unfreeze, step factor, window factor, the order of overlapping loops per subsystem. | `RSI_META_BOUNDS`: k 8, min 3 closed; step factor 0.25–1.5 (shrink ×0.5, grow ×1.25); window up to 4× (×1.5); freeze on negative value over ≥ 4 changes; unfreeze after the last 3 helped | At most every 6 h (ledger step) | KV `rsi:meta:v1` | The realised value is the closer's before/after delta, not the replayed counterfactual. The actions are not applied (P3). |
| Holdout score | `src/rsi-meta.mjs` (`holdoutOf`) | The last 7 days of closed Signal Ledger trades per trading mode: n, mean R at TP1, total R, worst drawdown in R, below the 20-trade floor | 7 days, floor 20 | With the meta step | In `rsi:meta:v1` and the Monday report | The L1 tuners still read that week (their own windows); excluding it from them is P3. |
| Drawdown breaker | `src/rsi-breaker.mjs` | The last 20 closed trades' Omega policy R summing to ≤ −6 R, or a live Omega account (not legacy, seen in the last 24 h) ≥ 10 % below its peak since baseline (the owner's baseline reset clears a misread balance operation). Latched; trip / cleared events. | `RSI_BREAKER_RULES`: 20 trades, −6 R, 10 %, live 24 h | Each ledger step (5 min) | KV `rsi:breaker:v1` | Costs are not subtracted (policy R). Account drawdown uses balance, not equity. Freezing and reverting are P3. |
