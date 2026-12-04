# HMTF-CP5C: chart-pattern projections that land in the PRZ, on 5m (second labelled addendum; frozen before computing)

## Background
- Owner observation, relayed by the orchestrator on 2026-12-03: "I see several projection targets also meeting the PRZ."
- That is HMTF-CP's group C: an opposite-direction chart pattern's measured target projecting into the PRZ. It is also A's target branch.
- The hypothesis was suggested by HMTF-CP's 15m-dominated descriptive figures, where C read 0.49 / −0.10 / −0.14 against 0.39 / −0.27 / −0.32 for none. 5m is therefore its first test.
- PLAN-CP5.md (f53ad0b1…) had already been frozen and run when this arrived, so it is not edited. This is a second addendum with its own seed.

Disclosure: HMTF-CP5's output already printed one 5m cell for C. It covered all periods, with no train/test split: n 197, reversal 0.44, R to T1 +0.15, R to T2 +0.28, against the not-A group's 0.38 / +0.37 / +0.58. The train/test figures and every comparison below have not been computed. So 5m is not entirely unseen here, and the result must be read with that in mind.

## Limits
- The same as HMTF: only bars before 2026-12-03T05:00Z, the same data files, D1 SELECT only, no writes, no deploy, no change to src/, no switch, price-free output.
- 5m chart patterns are uncalibrated and not detected live, as stated in PLAN-CP5.md.

## Script
cp5c.mjs is cp5.mjs (b299f7f7…) unchanged up to its HMTF-CP results section. Only these change:
- the family and the output;
- the seed, which becomes 20261209.

Everything else is unchanged from PLAN-CP.md and PLAN-CP5.md:
- events and outcomes;
- the 5m chart patterns: detectPatterns on the last 60 closed 5m bars, plus 15m as the next higher chart;
- tol, the "in the harmonic's direction" rule, and the definitions of A, B and C.

## Primary family (Holm, 3 tests, 5m only)
- Comparisons: C − not-C, on reversal, net R to T1, and net R to T2.
  - C: at least one pattern NOT in the harmonic's direction whose measured target on its own side lies inside the PRZ ± tol (target_down for a bullish harmonic, target_up for a bearish one).
  - not-C: every other scored 5m event.
- Same split instant (2026-11-27T18:00Z), the same day-block bootstrap (2000 resamples, 95%), and the same two-sided p floored at 1/2000.
- Verdicts:
  - INSUFFICIENT: a group has fewer than 30 events on test.
  - proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
  - not_proven: anything else.

## Descriptive (no verdict)
- A split by branch, among the patterns in the harmonic's direction:
  - A-line: the breakout line lies in the PRZ ± tol;
  - A-target: the measured target lies in the PRZ ± tol.
  - An event can be in both.
  - For each, report n, reversal, R to T1, R to T2, and the difference from "neither A nor C", with a test CI.
- C-only vs neither, and C ∧ A.
- The with-trend subset (HMTF-TREND class, 5m → 15m + 1H) for C and not-C.
- 15m figures for C vs not-C, for reference.
