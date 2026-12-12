# Tau clock study (tau-clock-study-v1)

Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.

Options: scales 5, 15, 60 minutes; segments end at a gap above 5 minutes; 1000 day-block bootstrap resamples (seed 20261212).

## oanda (the feed, corpus_bars)

14137 1m bars, 2026-11-27T04:55Z to 2026-12-11T21:57Z, 11 trading days, 13 segments, mean tick volume 412 per minute (data fnv e718a6c0).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 2818 | 14.91 | 1.24% | 0.195 | 3.60 | 5 |
| 5 | seasonal | 2818 | 14.00 | 1.10% | 0.162 | 3.57 | 5 |
| 5 | tau | 2820 | 12.95 | 0.85% | 0.110 | 3.45 | 4 |
| 15 | clock | 935 | 9.42 | 1.07% | 0.216 | 2.54 | 15 |
| 15 | seasonal | 934 | 7.49 | 0.75% | 0.209 | 2.36 | 14 |
| 15 | tau | 935 | 7.05 | 1.07% | 0.164 | 2.17 | 13 |
| 60 | clock | 226 | 4.79 | 1.33% | 0.118 | 1.57 | 60 |
| 60 | seasonal | 229 | 1.19 | 0.87% | 0.108 | 1.47 | 58 |
| 60 | tau | 226 | 0.44 | 0.88% | 0.103 | 1.30 | 54 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | -1.97 [-4.40, -0.21] | -0.08 [-0.14, -0.05] | -0.14 [-0.33, -0.02] |
| 5 | seasonal | -1.06 [-3.50, 1.58] | -0.05 [-0.12, 0.01] | -0.12 [-0.33, 0.07] |
| 15 | clock | -2.37 [-4.12, 0.39] | -0.05 [-0.13, 0.03] | -0.37 [-0.52, -0.25] |
| 15 | seasonal | -0.43 [-1.87, 1.47] | -0.04 [-0.11, -0.00] | -0.18 [-0.48, 0.00] |
| 60 | clock | -4.35 [-6.11, -1.02] | -0.02 [-0.23, 0.24] | -0.27 [-0.52, -0.15] |
| 60 | seasonal | -0.75 [-2.36, 0.77] | -0.00 [-0.13, 0.14] | -0.17 [-0.71, 0.16] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 9.4, seasonal 5.9, tau 5.1.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.516, gap -0.023; seasonal H 0.517, gap -0.009; tau H 0.497, gap -0.018.

How unequal an hour is: the volume of a 60-minute bar is 0.55x to 1.90x the median (p5 to p95; max 2.5x). 60 minutes of average activity take 28 to 101 minutes (p5 to p95; median 54, min 24, max 137).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 922 pairs: 0.380; the bar's own realised variance: 0.639; partial for the clock rate given the own variance: 0.093.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 2348 | 1.63 | 0.94 | 0.89 |
| 0.10% | 1091 | 1.35 | 0.95 | 0.84 |
| 0.20% | 398 | 1.23 | 0.99 | 0.86 |
| 0.40% | 142 | 1.01 | 1.04 | 0.90 |

Count exponent 1.36 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## fxpro live (broker_bars_1m)

8643 1m bars, 2026-11-18T16:36Z to 2026-11-27T02:13Z, 8 trading days, 8 segments, mean tick volume 528 per minute (data fnv 8c26a236).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 1721 | 2.56 | 1.45% | 0.202 | 1.61 | 5 |
| 5 | seasonal | 1722 | 6.14 | 1.34% | 0.212 | 1.68 | 5 |
| 5 | tau | 1723 | 4.09 | 1.22% | 0.181 | 1.62 | 5 |
| 15 | clock | 569 | 3.00 | 1.76% | 0.219 | 1.24 | 15 |
| 15 | seasonal | 571 | 4.37 | 1.93% | 0.188 | 1.24 | 15 |
| 15 | tau | 572 | 3.23 | 2.10% | 0.179 | 1.20 | 14 |
| 60 | clock | 138 | 1.47 | 1.45% | 0.035 | 0.94 | 60 |
| 60 | seasonal | 139 | 2.84 | 1.44% | 0.067 | 0.90 | 59 |
| 60 | tau | 139 | 1.40 | 1.44% | 0.143 | 0.91 | 57 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | 1.53 [-0.32, 2.07] | -0.02 [-0.08, 0.05] | 0.01 [-0.03, 0.05] |
| 5 | seasonal | -2.05 [-11.88, 1.69] | -0.03 [-0.12, 0.06] | -0.05 [-0.26, 0.05] |
| 15 | clock | 0.24 [-1.26, 1.34] | -0.04 [-0.18, 0.11] | -0.04 [-0.07, -0.00] |
| 15 | seasonal | -1.14 [-3.60, 0.63] | -0.01 [-0.10, 0.12] | -0.04 [-0.11, 0.01] |
| 60 | clock | -0.07 [-0.65, 1.55] | 0.11 [-0.07, 0.29] | -0.03 [-0.09, 0.04] |
| 60 | seasonal | -1.44 [-2.33, 1.07] | 0.08 [-0.00, 0.15] | 0.00 [-0.06, 0.09] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 5.7, seasonal 5.9, tau 6.1.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.508, gap -0.007; seasonal H 0.490, gap -0.015; tau H 0.506, gap -0.002.

How unequal an hour is: the volume of a 60-minute bar is 0.80x to 1.08x the median (p5 to p95; max 1.1x). 60 minutes of average activity take 53 to 69 minutes (p5 to p95; median 57, min 53, max 92).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 561 pairs: 0.338; the bar's own realised variance: 0.705; partial for the clock rate given the own variance: 0.084.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 1561 | 1.89 | 0.93 | 0.87 |
| 0.10% | 812 | 1.43 | 0.99 | 0.95 |
| 0.20% | 354 | 1.13 | 1.05 | 1.02 |
| 0.40% | 107 | 1.08 | 1.09 | 1.04 |

Count exponent 1.28 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## fxpro demo (corpus_bars)

4660 1m bars, 2026-12-08T13:19Z to 2026-12-11T21:58Z, 4 trading days, 4 segments, mean tick volume 280 per minute (data fnv 6de0a159).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 929 | 11.10 | 1.61% | 0.273 | 2.67 | 5 |
| 5 | seasonal | 929 | 8.72 | 1.40% | 0.256 | 2.61 | 5 |
| 5 | tau | 929 | 6.66 | 2.26% | 0.219 | 2.69 | 5 |
| 15 | clock | 307 | 7.30 | 1.30% | 0.271 | 1.92 | 15 |
| 15 | seasonal | 309 | 14.29 | 1.29% | 0.194 | 2.01 | 15 |
| 15 | tau | 308 | 3.97 | 2.27% | 0.374 | 1.87 | 15 |
| 60 | clock | 74 | 2.98 | 1.35% | 0.136 | 1.51 | 60 |
| 60 | seasonal | 75 | 3.20 | 1.33% | 0.105 | 1.54 | 59 |
| 60 | tau | 76 | 3.35 | 3.95% | 0.552 | 1.48 | 59 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | -4.44 [-9.73, 1.42] | -0.05 [-0.08, 0.04] | 0.02 [-0.07, 0.05] |
| 5 | seasonal | -2.06 [-4.64, 1.40] | -0.04 [-0.09, 0.07] | 0.08 [-0.10, 0.29] |
| 15 | clock | -3.33 [-4.69, 0.14] | 0.10 [-0.11, 0.17] | -0.05 [-0.18, 0.01] |
| 15 | seasonal | -10.32 [-13.56, 2.01] | 0.18 [-0.08, 0.30] | -0.14 [-0.25, 0.00] |
| 60 | clock | 0.37 [-2.79, 1.07] | 0.42 [0.20, 0.47] | -0.03 [-0.07, 0.00] |
| 60 | seasonal | 0.14 [-3.43, 0.53] | 0.45 [0.09, 0.62] | -0.06 [-0.07, 0.03] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 14.2, seasonal 10.2, tau 11.0.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.515, gap -0.007; seasonal H 0.487, gap -0.030; tau H 0.535, gap -0.025.

How unequal an hour is: the volume of a 60-minute bar is 0.92x to 1.04x the median (p5 to p95; max 1.0x). 60 minutes of average activity take 56 to 64 minutes (p5 to p95; median 59, min 56, max 82).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 303 pairs: 0.412; the bar's own realised variance: 0.641; partial for the clock rate given the own variance: 0.151.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 784 | 1.76 | 1.02 | 0.96 |
| 0.10% | 363 | 1.51 | 1.02 | 0.98 |
| 0.20% | 142 | 1.36 | 1.00 | 0.98 |
| 0.40% | 54 | 1.07 | 1.22 | 1.20 |

Count exponent 1.29 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## Cross venue

- oanda (the feed, corpus_bars) against fxpro demo (corpus_bars): Spearman 0.836 of the 15-minute tick volume over 305 common slots.

Run: 2026-12-12, computed beside the read-only SELECT; analyzeTau fingerprint (fnv of the function text) f972b1b7, 12450 characters, the same as tau-core.mjs at commit cb389d1 (v1).

## Reading (written after the results; the tables above are the evidence)

**The pre-registered verdict is "not_shown" on every venue.** On the feed (OANDA, 11 trading days) tau is better than clock time in the point estimate at all three scales and for all three measures, but the rule asked for the kurtosis AND the |r| correlation to be below 0 with 95% confidence on two of three scales, and the |r| correlation passes on one (scale 5) only.

What the feed's numbers do show:
- **Fat tails shrink with the scale in tau.** Excess kurtosis at the 60 scale: clock 4.79, seasonal 1.19, tau 0.44 (interval of tau - clock [-6.11, -1.02]). At scales 5 and 15 it stays far from normal in every clock (12.9 and 7.1 in tau): 1m tick volume does not explain the short-scale tails.
- **Volatility is more even in tau at every scale** (RV CV, all three intervals below 0), and the hour-of-day spread of the variance falls from 9.4x to 5.1x.
- **Most of that is the time of day.** Against the seasonal clock (which knows the sessions, not today's activity) almost no interval excludes 0. The clock rate adds little to a bar's own realised variance when predicting the next bar's (partial Spearman 0.09). So "tau carries live information beyond the session shape" is not shown.
- **The clocks are less unequal than assumed.** An hour of average activity takes 28 to 101 minutes (p5 to p95; never under 24 in this sample). A witness does not age four times faster in a burst; about twice, at most.
- **Scaling is a plain random walk in every clock** (H 0.50 to 0.52, gap about 0): no multifractal signal at 5 to 160 minutes in this sample.
- **Directional change:** an event's length is steadier in tau than in minutes at all four thresholds (CV 0.85 to 0.90 against 0.94 to 1.04), a small and consistent difference. Not bootstrapped; a lead, not a finding.

**Venue matters more than the method.** FxPro's tick volume is almost flat: a 60-minute bar holds 0.80x to 1.08x the median (OANDA: 0.55x to 1.90x), so its tau is nearly clock time and nothing replicates there. The ranks still agree across venues (Spearman 0.84 on 305 common slots). A tau clock is a property of one venue's feed; it must never be built from mixed sources (the MT5_FEED_SRC rule).

**Limits.** Eleven trading days on the feed, one calendar regime; day-block intervals over 11 days are coarse. 1m bars bound the resolution: a burst inside one minute is invisible. Returns from closes only.

**Consequence for the strategy (a recommendation, nothing is changed here).** No behaviour change is justified. The cheap part worth keeping is a record-only stamp of the clock rate and of each witness's age in tau per 15m decision, so the question that matters (do decisions made on tau-old witnesses, or limits that ran out of tau, score worse?) is answered from the ledger. Re-run this study unchanged when the feed holds 40 trading days or more.
