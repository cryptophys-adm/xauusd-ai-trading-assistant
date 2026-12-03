# HMTF-CP5: HMTF-CP with a 5m arm (labelled follow-up; frozen before computing)

Owner's addition, relayed by the orchestrator on 2026-12-03: "what about 5m?".

HMTF-CP (PLAN-CP.md b4297e0f…) was already frozen and run when this request arrived. It is not edited. This plan re-runs the same study with 5m added as its own pre-registered arm, and with the Holm family the orchestrator set. The HMTF-CP results for 15m, 1H, 4H and 1D are already known; the 5m results are not.

Limits are the same as HMTF:
- Only bars before 2026-12-03T05:00Z.
- The same data files: bars1m f1fc92a8…, series 53883564….
- D1 SELECT only. No writes, no deploy, no change to src/, no switch.
- Price-free output.

## 5m chart patterns: stated up front
- The live system does not detect chart patterns on 5m. The Key Level Agent reads 15m, 1H, 4H and 1D only.
- 5m patterns are uncalibrated: src/pattern-calibration.mjs covers 15m, 1H, 4H and 1D only.
- Here, detectPatterns (pure, bars only) runs on the 5m bars, aggregated from complete 1m buckets of the 1m file. It uses the same window (the last 60 closed bars at or before the event bar's close) and the same parameters (defaults, events: []).

## Script
cp5.mjs is cp.mjs (07bd5845…) with these edits only:
1. NEXT gains "5m" → "15m". 5m events read chart patterns on 5m and on the next higher chart, 15m.
2. The Holm family becomes {overall, 5m, 15m} × the 5 metrics: A − none on reversal, R to T1 and R to T2; CP − T1; CP − T2. That is 15 tests. Overall now includes 5m.
3. The trend class from HMTF-TREND (trendOf verbatim, htfBiasOf; 5m → 15m + 1H, read at the event bar's close) is added. It is used for a descriptive 5m with-trend table: Q1 and Q2 cells, no verdict.
4. The output includes the per-scope family and the 5m with-trend table. The bootstrap seed is 20261208.

Everything else is unchanged from PLAN-CP.md:
- the event, entry, stop, window and costs;
- tol, the "in the harmonic's direction" rule, confluence A and the descriptive groups B (N = 8, future-conditioned) and C;
- the CP target (the nearest measured target ahead), the position counts and the Q3 id counts;
- the split instant 2026-11-27T18:00Z, the day-block bootstrap (2000 resamples, 95%) and the two-sided p floored at 1/2000.

Verdicts:
- INSUFFICIENT: a compared group has fewer than 30 events on test.
- proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
- not_proven: anything else.

1H, 4H and 1D stay descriptive only.
