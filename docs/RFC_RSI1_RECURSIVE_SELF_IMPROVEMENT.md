# RFC: Recursive self-improvement protocol (RSI-1), accepted 2026-12-06

Owner request 2026-12-06: "persiapkan protocol self-improvement recursive". Status: **accepted 2026-12-06** (owner: "keputusannya sesuai rekomendasimu"; decisions in §9). Nothing in this RFC is built or switched on yet.

## 1. Why

The platform already improves itself in many separate loops:
- witness weights (`src/witness-tuning.mjs`);
- council knobs (`src/council-knob-tuning.mjs`: live, with automatic rollback);
- the room guardrail per mode (`src/room-tuning.mjs`);
- lens A/B weights (`src/lens-policy.mjs`);
- strategy-agent status (`src/agent-policy.mjs`, AG1);
- per-model confidence calibration (`src/confidence-calibration.mjs`);
- pattern weights (`src/pattern-calibration.mjs`);
- the plan learner (`src/plan-learning.mjs`);
- Omega's risk policy from Aether (`src/omega-policy.mjs`);
- learned knowledge (`src/shadow-knowledge.mjs`, `src/knowledge-verdicts.mjs`, `src/learned-live.mjs`);
- breakers (`src/pm-line-breaker.mjs`, the agent breaker).

Each loop has its own bounds, cadence, evidence rule and rollback. Nothing measures whether the loops themselves are getting better. Nothing stops two loops from moving at once and blurring each other's evidence. There is also no single place where the owner sees what changed, why, and what it earned.

RSI-1 makes the improvement process **recursive** and **bounded**:
- the system improves its decisions (L1);
- it measures and improves its own improvers (L2);
- it proposes structural changes for human review (L3);
- the owner reviews the whole protocol (L4).

The recursion is automated to depth 2. It stops at a human.

## 2. Principles

1. **Fixed objective.** The owner sets the objective and the system never redefines it. Decided: net R expectancy per trade, after costs, per mode, subject to a drawdown ceiling and a minimum trade count. Scoring stays point-in-time with no lookahead (`src/outcome-scoring.mjs`).
2. **Learning is unlimited; applying is bounded.** This keeps Aether's mandate ("learning tidak boleh dibatasi"): observing, scoring, recording and proposing are never capped. Changing live behaviour always happens inside hard bounds, rate limits and rollback.
3. **Immutable core.** No loop at any level may change the following. Only an owner-approved PR can:
   - risk limits, position sizing caps, SL/TP floors, the EA/broker gates and Omega's hard limits;
   - the owner's switches (FS1), the kill switches and the event blackout;
   - the objective and the scoring code, plus the holdout definition (§5);
   - every loop's hard bounds, and this protocol's own parameters;
   - guard paths, `.github`, AGENTS.md, and the ENGINE hashes and behaviour fixtures.
4. **No loop tunes itself or the level above it.** L1 never edits its own bounds. L2 never edits L2's meta-bounds or the immutable core.
5. **Everything is reversible and recorded.** Every applied change has a ledger row, a version, a last-known-good, and a one-step rollback.
6. **One change per subsystem at a time.** Changes are staggered so each one has a clean attribution window.

## 3. Levels

| Level | What it changes | Who changes it | Gate |
|---|---|---|---|
| L0 Act | decisions, plans, orders | Decision Engine, Omega | immutable core |
| L1 Tune | parameters inside hard bounds (the loops in §1) | each loop, automatically | validation (§4) + rate limit + breaker |
| L2 Meta-tune | each L1 loop's step size, cadence, evidence window, freeze/unfreeze | the meta-evaluator, automatically | meta-bounds + the owner's switch `RSI_META_MODE` |
| L3 Propose | structure: new or retired witness, agent, rule, feature, code | Aether council and worker sessions, as RFC + PR | orchestrator review; owner go for live behaviour |
| L4 Review | objective, bounds, meta-bounds, this protocol | the owner | monthly review |

## 4. The cycle (each L1 loop, and L2 over the L1 loops)

1. **Observe.** Point-in-time features and outcomes. Records only; no lookahead.
2. **Score.** The objective on a rolling window, per mode.
3. **Propose.** A bounded delta. Step ≤ the loop's step cap; rate ≤ the loop's weekly cap.
4. **Validate.** Before applying, replay on data the loop did not tune on (`src/tuning-replay.mjs` pattern). The pre-registered rule must pass:
   - n ≥ the loop's minimum;
   - the improvement is above noise (walk-forward, with a multiple-testing correction across candidates);
   - no worse drawdown.
5. **Apply.** Versioned. The decision record carries the rule version, as `witness_rule` and the mode-evidence restarts already do.
6. **Monitor.** An attribution window per change. If the objective degrades beyond the loop's tolerance, roll back automatically to last-known-good. The breaker applies.
7. **Learn.** The ledger row is closed with the realised effect, and L2 reads it.

## 5. L2, the meta-evaluator (the recursive step)

For each L1 loop, over its last k closed ledger rows:
- **Realised value:** the objective after each change, against the counterfactual of not changing (replayed).
- **Hit rate:** the share of changes that helped, and the regret of the ones that hurt.
- **Stability:** oscillation (back-and-forth changes) and overlap with other loops' windows.

L2 actions, all inside meta-bounds:
- **Step size:** shrink it when changes hurt or oscillate. Grow it, slowly, when they help consistently.
- **Cadence and window:** lengthen them when evidence is thin.
- **Freeze:** freeze a loop whose realised value is negative over k changes, and report it. Unfreeze when the replay recovers.
- **Order:** set the order and spacing of loops that touch the same subsystem.

L2 never touches a hard bound, the objective or the immutable core. Changes to L2 itself are owner-only (L4).

**Holdout.** A rolling slice of recent data (for example, the latest week) is never used by any L1 or L2 tuner. Only the weekly report scores it, as the honest out-of-sample check.

## 6. Global safety rails

- **Drawdown circuit breaker.** If live performance breaches the owner's threshold (decided: rolling 20-trade net R ≤ −6 R, or account drawdown ≥ 10% from peak; 10% trips well before the profile agent's 20% step-down, and both thresholds are immutable core), every L1 and L2 apply step freezes and every loop reverts to its last-known-good set. Learning and recording continue. Only the owner unfreezes.
- **Anti-Goodhart.**
  - The objective is read together with drawdown, trade count, costs and hit rate. A change that wins on R by cutting trade count below the floor is rejected.
  - Loops never score themselves on the holdout.
- **Attribution hygiene.** At most one apply per subsystem (decision weights, council, execution, knowledge) inside a single attribution window.
- **Audit.** An append-only `improvement_ledger` in D1:
  - loop, level, before and after (as a hash plus a price-free summary);
  - validation stats, applied_at, window, realised effect, and rollback flag.
  - No raw prices and no actor identities.
- **Kill switch.** The owner's FS1 switch `RSI_MODE`: `on` / `freeze` (learn and record only) / `off`.

## 7. Owner touchpoints

- **Weekly RSI report** (automatic, Monday):
  - what each loop changed and what it earned;
  - the holdout score;
  - frozen loops;
  - breaker events;
  - L3 proposals waiting.
- **Monthly L4 review:** the objective, bounds, meta-bounds and the protocol itself.
- **L3:** every structural change that alters live behaviour needs the owner's go, as today.

## 8. Phases

| Phase | Scope | Behaviour change | Target |
|---|---|---|---|
| P1 | `improvement_ledger` (migration), an adapter per existing loop that writes ledger rows, the loop inventory with each loop's bounds/caps/windows mapped to §4 in one table, and the weekly report | none | Sun 13 Dec |
| P2 | the L2 meta-evaluator in **record** (Aether-tuning exception to "no shadow"): it computes the actions in §5 and the holdout score, and stores them; plus the global drawdown breaker in record | none | Sat 19 Dec |
| P3 | the owner flips `RSI_META_MODE` and the breaker to on; the L3 pipeline (Aether council proposal → pre-registered study → RFC/PR template) | yes, on the owner's flip | from 21 Dec |

## 9. Decisions (owner, 2026-12-06: "keputusannya sesuai rekomendasimu")

1. **Objective:** net R expectancy per mode after costs, with a drawdown ceiling and a minimum trade count (per loop, set in the P1 inventory).
2. **Drawdown breaker:** X = 6 R over the rolling last 20 closed trades, or Y = 10% account drawdown from peak. The breaker freezes every L1/L2 apply step and reverts loops to last-known-good. It never touches trading itself: Omega's daily loss limit and the profile agent stay as they are.
3. **L3:** every code or structural change is human-reviewed, as RFC + PR through CI. There is no automatic merge, including for Aether knowledge/canon changes that reach the platform.

## 10. Not in scope

- No new model training.
- No change to Omega's hard limits or to any broker or EA setting.
- No self-modifying code: L3 produces PRs, and PRs go through review and CI.
