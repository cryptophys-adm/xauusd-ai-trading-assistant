# Tau clock study (tau-clock-study-v2)

Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.

Options: scales 5, 15, 60 minutes; segments end at a gap above 5 minutes; 1000 day-block bootstrap resamples (seed 20261212).

## OANDA MT5 export, M1, from 2026-11-30

13727 1m bars, 2026-11-29T23:05Z to 2026-12-11T21:58Z, 10 trading days, 11 segments, mean tick volume 414 per minute (data fnv bc444af2).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 2737 | 14.82 | 1.24% | 0.198 | 3.61 | 5 |
| 5 | seasonal | 2736 | 13.26 | 1.13% | 0.174 | 3.73 | 5 |
| 5 | tau | 2737 | 11.30 | 0.73% | 0.133 | 3.48 | 4 |
| 15 | clock | 909 | 9.29 | 1.10% | 0.220 | 2.55 | 15 |
| 15 | seasonal | 907 | 8.40 | 1.10% | 0.262 | 2.52 | 15 |
| 15 | tau | 908 | 3.77 | 0.66% | 0.154 | 2.19 | 13 |
| 60 | clock | 220 | 4.31 | 1.36% | 0.107 | 1.57 | 60 |
| 60 | seasonal | 223 | 1.51 | 0.90% | -0.004 | 1.53 | 57 |
| 60 | tau | 222 | 0.91 | 0.90% | 0.046 | 1.33 | 54 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | -3.51 [-7.78, -0.63] | -0.06 [-0.13, 0.01] | -0.13 [-0.33, -0.00] |
| 5 | seasonal | -1.95 [-4.79, 1.19] | -0.04 [-0.12, 0.05] | -0.25 [-0.44, -0.05] |
| 15 | clock | -5.52 [-8.77, -0.30] | -0.07 [-0.19, 0.07] | -0.36 [-0.50, -0.23] |
| 15 | seasonal | -4.63 [-8.16, -0.19] | -0.11 [-0.27, 0.05] | -0.33 [-0.53, -0.05] |
| 60 | clock | -3.40 [-5.04, -1.04] | -0.06 [-0.25, 0.12] | -0.24 [-0.40, -0.15] |
| 60 | seasonal | -0.60 [-2.75, 1.18] | 0.05 [-0.06, 0.18] | -0.20 [-0.59, 0.02] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 9.7, seasonal 6.1, tau 5.4.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.513, gap -0.025; seasonal H 0.516, gap -0.006; tau H 0.494, gap -0.023.

How unequal an hour is: the volume of a 60-minute bar is 0.56x to 1.86x the median (p5 to p95; max 2.4x). 60 minutes of average activity take 29 to 102 minutes (p5 to p95; median 54, min 24, max 139).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 898 pairs: 0.384; the bar's own realised variance: 0.642; partial for the clock rate given the own variance: 0.077.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 2266 | 1.66 | 0.94 | 0.89 |
| 0.10% | 1061 | 1.37 | 0.94 | 0.85 |
| 0.20% | 395 | 1.23 | 1.00 | 0.86 |
| 0.40% | 142 | 1.00 | 1.08 | 0.92 |

Count exponent 1.34 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

tau-core.mjs sha256 a94eca18ff69320bb9a076a8e69c7bdb4d3beea808caea71e05048c65701504c.

Run: MT5 export (sha256 405bf29f533ea472), server time read from the daily break per week.

## Reading

See `report-v4-before.md`: the two era runs are read together there.
