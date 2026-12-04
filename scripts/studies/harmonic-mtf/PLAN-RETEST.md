# HMTF-RETEST: harmonic reversals that retest the PRZ (labelled follow-up; frozen before computing)

The owner asked, via the orchestrator on 2026-12-03: "what about patterns that have already retested the PRZ?"

Limits (the same as HMTF and HMTF-TREND):
- Only bars and decisions before 2026-12-03T05:00Z.
- The same three data files: bars1m f1fc92a8…, series 53883564…, keylevels 26fc00cc… (the last is not used here).
- D1 SELECT only. No writes, no deploy, no change to src/, no switch.
- Price-free output.

Note: the detector does not track retests today. After a reversal it only watches invalidation and expiry (src/harmonic-patterns.mjs, the walk loop: "After the reversal only the invalidation rule and the expiry apply"). This study measures the retest outside the detector, on the same closed bars.

## Code
- retest.mjs is a new script. It reuses HMTF's helpers verbatim: bar loading and aggregation, the detection walk settings, the 1m outcome rules, net R through applyExecutionCosts with DEFAULT_REALISTIC_COST_MODEL, the day-block bootstrap, Holm, and the trend class from HMTF-TREND.
- Imports come from origin/main b9178b5: harmonic-patterns dab5258b…, quant-cost-model 2b34f253…, harmonic-targets 9b6f6854… (ratios), ict-setup c3745b42…, smc-structure 45883daa….
- Seed 20261206. The script's sha256 is frozen at its first run.

## Reversals
- Charts: 5m (complete 1m buckets), 15m, 1H, 4H and 1D (the feed). The detector runs on the newest 160 closed bars at each closed bar, exactly as in HMTF.
- A reversal is a pattern identity (chart, profile, direction, X/A/B/C open times) at the first bar t at which it reads REVERSAL_CONFIRMED.
- Frozen at t: the reversal bar r (the window index of confirmation_index), direction, PRZ [low, high], invalidation level, scale_k, and points A, C and D. After the reversal, D no longer moves.
- T1 = D + 0.382 × (anchor − D) and T2 = D + 0.618 × (anchor − D), where the anchor is A, or C for c_beyond_a profiles.
- Expiry, as in the detector: the pattern is live through chart bar r + k × 20. In time, the window ends at the close of r plus k × 20 × the chart's minutes.

## Retest (the owner's definition, on the pattern chart's closed bars after r, up to the expiry)
1. Leave: a later closed bar lies entirely outside the PRZ on the target side (bullish: low > prz_high; bearish: high < prz_low).
2. Retest: the first bar after the leave bar that touches the PRZ again (bullish: low ≤ prz_high; bearish: high ≥ prz_low) and whose close is not beyond the invalidation level.
3. Kill rules: a close beyond the invalidation level on any bar after r, up to and including the would-be retest bar, ends the search (invalidated, no retest). So does passing r + k × 20 (expired).

Classes:
- retested: the first retest exists. If the retest bar is at or before t, the first sighting, it is counted for Q1 but cannot be acted on, so it is excluded from Q2 and Q3 (reason "retest before sighting").
- never retested: the full expiry window was observed on the chart and no retest occurred.
- censored: the window runs past the data. Counted only.

## Outcomes (on 1m bars)
- The stop is the invalidation level, hit by a 1m touch. Targets are hit by a 1m touch.
- If the target and the stop fall in the same bar, the stop wins.
- The window ends at the expiry time. A timeout is marked to the market at the last 1m close in the window.
- The window must be fully covered by 1m bars, or the event is unscored and counted.

Retest entry:
- Entry is the PRZ edge touched: prz_high for bullish, prz_low for bearish.
- The entry 1m bar is the first 1m bar inside the retest chart bar that touches that edge. If there is none, the event is unscored ("no 1m touch").
- The entry bar can hit the stop, but not a target. Targets count from the next 1m bar.
- Measuring only from the retest onward means no event is counted as a survivor before entry.

Reversal entry (for the paired figures and for the never-retested reversals):
- Entry is the reversal bar r's close, with outcomes from that close onward, under the same rules and the same window end.

A target not strictly ahead of the entry, or a stop not behind it, makes that target unscored (counted).

## Trend class (as in HMTF-TREND)
The SMC_V1 swing trend of the two charts above the pattern chart, combined by htfBiasOf, read at the retest bar's close (at the reversal bar's close for never-retested reversals).

| pattern chart | trend charts |
|---|---|
| 5m | 15m + 1H |
| 15m | 1H + 4H |
| 1H | 4H + 1D |
| 4H | 1D |
| 1D | 1D |

The bias gives the class: with, against (opposite or mixed), or unknown.

## Questions and metrics
Q1, frequency (descriptive):
- Per chart and overall: reversals, retests, the share retested among reversals whose window is not censored, and the count retested before sighting.
- Retests per UTC day, mean and max, over the 13 days 2026-11-18 → 2026-12-02 that have 1m bars. Given for all patterns and for the with-trend subset; reversals per day for reference.

Q2, hold rate:
- Retested group, from the retest entry: the shares reaching T1 first, invalidation first, and neither.
- Never-retested group, from the reversal entry: the same shares.
- Metric H: the difference in the "T1 first" rate, retested minus never retested.
- The two groups start at different points (the retest group has survived to the retest); this is stated, not corrected.

Q3, retest as entry:
- Metrics R1 and R2: mean net R to T1 and to T2 at the retest entry, each tested against 0.
- Paired, descriptive only: for the same patterns, net R at the reversal entry, and the paired difference (retest − reversal) with its CI.

## Test
- Split at the fixed instant 2026-11-27T18:00Z, HMTF's 70/30 cut. Event time is the entry time: the retest bar's close for retest entries, the reversal bar's close for reversal entries.
- One Holm family of 9: {overall, 5m, 15m} × {H, R1, R2}. 1H, 4H and 1D are descriptive only.
- CIs: day-block bootstrap, 2000 resamples, seed 20261206, 95% percentile, on train and on test.
- p: two-sided from the test bootstrap, floored at 1/2000.

Verdicts:
- INSUFFICIENT: any compared group has fewer than 30 events on test.
- proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
- not_proven: anything else.

Also reported, descriptive: the with-trend subset of Q2 and Q3 (n, rates, mean R), and how many retested patterns had already touched T1 before the retest.
