# HMTF-TREND: harmonic events with vs against the higher-timeframe SMC trend (labelled follow-up; frozen before computing)

Owner decision (via the orchestrator, 2026-12-03): the CTA harmonic alert will post only trend-supported patterns, on 5m and higher charts. This study measures that fixed rule; it does not tune it.

Limits (same as HMTF):
- Only bars and decisions before 2026-12-03T05:00Z, using the same three data files: bars1m f1fc92a8…, series 53883564…, keylevels 26fc00cc….
- D1 SELECT only. No writes, no deploy, src/ untouched. The output is price-free.
- HMTF's Q1/Q2/Q3 outcomes are already known. None of them used trend, and no HMTF-TREND statistic has been computed.

## Events, outcomes, split (unchanged from HMTF)
The script trend.mjs is scripts/studies/harmonic-mtf/study.mjs (e290d77f…) with these edits only, and no change to the event or outcome code:
1. Each event gets its trend reading (below).
2. The detection walk also records the first bar at which each identity reads INVALIDATED, for the volume count.
3. The Q1/Q2 output is replaced by the HMTF-TREND output.
4. The bootstrap seed is 20261205.

Imports are from origin/main b9178b5. The detector is unchanged (dab5258b…). ict-setup.mjs (c3745b42…) and smc-structure.mjs (45883daa…) supply the trend.

The split is HMTF's own 70/30 cut over the scored events (2026-11-27T18:00Z).

## Trend rule (fixed by the owner)
- Trend of a chart: the SMC_V1 swing trend of its closed bars.
  - The code is src/ict-setup.mjs trendOf, which is not exported, so it is reproduced verbatim in the script: `analyzeBars(smcBars(candles, { now, maxBars: 160 }), { opts: SMC_V1 }).trend.swing ?? null`, inside a try/catch that returns null.
  - Candles are the chart's bars with close_time at or before the event bar's close, and `now` is the event bar's close.
- Bias: htfBiasOf(first, second) from ict-setup.mjs. Both trends agree → that trend; only one available → that one; they disagree → "mixed"; none → null.
- Charts read for each pattern chart:

| pattern chart | trend charts |
|---|---|
| 5m | 15m + 1H |
| 15m | 1H + 4H |
| 1H | 4H + 1D |
| 4H | 1D only (htfBiasOf(1D, null)) |
| 1D | 1D itself |

- Class:
  - with: bias equals the pattern direction (up = +1, down = −1);
  - against: the opposite direction, or "mixed";
  - unknown: null.

## Metrics, test, verdicts
Metrics:
- T1 reversal: target (a) hit before invalidation.
- Net R to T1: target (a).
- Net R to T2: target (b).

Comparison: the difference in means, with − against.

Holm family of 9: {overall, 5m, 15m} × the 3 metrics.

Each comparison gets:
- a day-block bootstrap 95% CI on train and on test (2000 resamples, seed 20261205);
- a two-sided p from the test bootstrap, floored at 1/2000.

Verdicts:
- insufficient: with or against has n < 30 on test.
- proven: the test CI excludes 0, the train difference has the same sign, and the Holm-adjusted p < 0.05.
- not_proven: anything else.

The 1H, 4H and 1D cells are descriptive only. With / against / unknown n and the means are shown for every chart and overall.

## Volume (with-trend subset, per chart)
- Days: the 13 UTC days 2026-11-18 → 2026-12-02 that have 1m bars, the same as volume.mjs.
- D_IN_PRZ/REVERSAL_CONFIRMED events per day: all events, scored or not, whose trend class is "with". The day is the event bar's close.
- Invalidations per day: the identities of those with-trend events whose first INVALIDATED reading falls on that day.
- Reported as mean and max per day; for comparison, the same counts for all events.
