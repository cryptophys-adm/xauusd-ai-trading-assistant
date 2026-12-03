# HMTF-20261203-Q3: geometry_score vs outcome (labelled follow-up; frozen before any Q3 outcome is computed)

This follows HMTF-20261203, whose PLAN.md (sha256 279f5e5f…) was frozen and run before this question arrived. That plan is not edited.

The owner's question: does the geometry fit % relate to where price goes?

Limits are the same as HMTF:
- Held-out hygiene: only bars and decisions before 2026-12-03T05:00Z, and the same three data files (hashes f1fc92a8…, 53883564…, 26fc00cc…).
- D1 SELECT only, no writes, no deploy, src/ untouched. Price-free output.

Note: the Q1/Q2 outcomes of HMTF are already known. They did not use geometry_score, and no Q3 statistic below has been computed.

## Events and outcomes (unchanged from HMTF)
- Same detection, event definition, scoring, entry, stop, window, costs and targets.
- The script q3.mjs is study.mjs (e290d77f…) with three edits, and no change to the event or outcome code:
  1. Each event also stores geometry_score from the detector output at the event bar. D is formed, so the score is not provisional.
  2. The Q1/Q2 output is replaced by the Q3 output.
  3. The bootstrap seed is 20261204.

## Metrics
- reversal: T1 (a) reached before invalidation.
- net R to T1: target (a).
- net R to T2: target (b).

## Bins
- Tertiles of geometry_score. The cut points are the 1/3 and 2/3 quantiles of the TRAIN events' scores, applied unchanged to test.
- Bins: low, mid, high.
- Split: chronological 70/30 by event time, on the events scored for (a), as in HMTF. The cut is the same rule, so the same instant.

## Tests (one Holm family of 6)
- high − low tertile, difference in means: reversal, net R (a), net R (b).
- Spearman rank correlation of geometry_score with each of the three metrics, on all events in the split. Ties take average ranks.
- CIs: day-block bootstrap, 2000 resamples, seed 20261204, 95% percentile, on train and on test.
- p: two-sided, p = 2 × min(share ≤ 0, share ≥ 0), floored at 1/2000. Holm across the 6.

## Verdicts
- insufficient: on test, any compared tertile has n < 30, or the Spearman n < 30.
- proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
- not_proven: anything else.

## Descriptive only (no verdict)
- Per chart (5m, 15m, 1H, 4H, 1D): n, reversal, and mean net R to T1 and to T2 by tertile, with cells under n 30 marked insufficient.
- The same metrics split at the live gate's 0.70 threshold (≥ 0.70 vs < 0.70), descriptive only; the gate is not re-tuned.
