# Pre-registration: per-model confidence calibration (2026-12-02)

Written and committed before any calibration code exists and before any fit is run. Implemented by
`src/confidence-calibration.mjs` behind the FS1 switch `CONFIDENCE_CALIBRATION_MODE` (off | record | on, default record).
`decision.min_confidence` stays 0.40 in every mode. Diagnosis that motivates it: [`diagnosis.md`](diagnosis.md).

## What is calibrated

The council's raw confidence (`engine_decisions.confidence`, the clamped council answer) for each council model
separately (`decision_json.model`; `source = "council"` only, never the fallback).

## The outcome

A council decision's own closed trade in the Signal Ledger (`signal_ledger`, `source = "decision"`), joined by its
decision key: `status = "closed"`; a **win** is `r_tp1 > 0` (in practice `exit_reason = "target"`), a loss everything
else closed (`stop`). Cancelled signals (never filled, target before entry, invalidated, limit on the wrong side) and open
ones are not outcomes. The ledger's one-open-per-side rule decides which decisions have an outcome; that is the system's
own record, not a re-simulation.

## The fit

- **Method:** Platt scaling: P(win) = σ(a · logit(c) + b), with c the raw confidence clipped to [0.01, 0.99], fitted by
  Newton's method on the log loss with a weak ridge (λ = 1e-3) on a and b, at most 50 iterations. Platt, not isotonic:
  the models answer few distinct confidence values (Haiku 6, gpt-oss about 20), where isotonic overfits steps.
- **Minimum N:** **50** closed outcomes for the model. Below 50 the model is **refused** (`insufficient_n`): nothing is
  fitted and its confidence is never changed, in any mode.
- **Data window:** every closed outcome of that model, oldest to newest; refitted hourly.

## How it is judged

- **ECE:** expected calibration error over 10 equal-width bins on [0, 1], weighted by the bin's count, of the predicted
  P(win) against the win rate.
- **Held out:** the model's newest 30% of outcomes by time are held out; the fit uses the older 70%; the held-out ECE is the
  judging number. The fit that is applied is then refitted on all outcomes.
- **Target:** held-out ECE ≤ **0.05**.
- **Reported per model:** n, wins, the raw ECE (raw confidence against outcomes), the in-sample and held-out ECE after
  calibration, a and b, and the reliability bins (count, mean predicted, win rate) for raw and calibrated.

## The modes

- **off:** nothing is read, computed or recorded; the Decision Engine is byte-equal to today.
- **record (default):** the calibrated value is stored beside the raw one in the decision record
  (`confidence_calibration`: model, raw, calibrated, n, held-out ECE, whether it would apply); nothing else changes: the
  confidence guard, the stance, the trade, the ledger and the EA read the raw confidence as today.
- **on:** the confidence guard (`confidence < min_confidence`, 0.40) reads the calibrated value instead of the raw one,
  **only** for a model with n ≥ 50 **and** held-out ECE ≤ 0.05. Any other model keeps its raw confidence. The recorded
  `confidence` field stays the raw value.

## What is not claimed

A calibrated P(win at the first target) is not an edge: at a reward-to-risk of 1.5 the break-even win rate is 0.40, which
is why the floor is not moved here. Moving the floor is a separate, later decision for the owner.

## Implementation note (added after the prereg commit, before any fit on real data)

Plain Newton steps diverged on a synthetic over-confident set in the tests, so the fit takes damped Newton steps (halving
the step until the penalised log loss falls). The estimator is the same: the ridge-penalised maximum-likelihood Platt fit.
Nothing else changed.
