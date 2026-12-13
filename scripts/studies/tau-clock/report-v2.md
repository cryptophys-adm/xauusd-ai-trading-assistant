# Tau clock study (tau-clock-study-v2)

Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.

Options: scales and gap per set (below); 1000 day-block bootstrap resamples (seed 20261212).

## feed 1h series, before 2026-11-30, source unlabelled

Scales 120, 240, 480 minutes; a segment ends at a gap above 120 minutes.

772 1h bars, 2026-10-13T05:00Z to 2026-11-29T23:00Z, 34 trading days, 9 segments, mean tick volume 540 per minute (data fnv f4172c80).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 120 | clock | 394 | 2.98 | 1.78% | 0.143 | 1.75 | 120 |
| 120 | seasonal | 390 | 3.22 | 2.05% | 0.096 | 1.73 | 120 |
| 120 | tau | 387 | 1.48 | 1.55% | 0.026 | 1.62 | 120 |
| 240 | clock | 194 | 3.25 | 1.03% | 0.142 | 1.33 | 240 |
| 240 | seasonal | 193 | 6.14 | 1.55% | 0.015 | 1.37 | 240 |
| 240 | tau | 194 | 0.09 | 0.00% | 0.043 | 1.07 | 240 |
| 480 | clock | 93 | 2.57 | 1.08% | 0.156 | 1.00 | 480 |
| 480 | seasonal | 93 | 2.04 | 1.08% | 0.142 | 1.01 | 480 |
| 480 | tau | 94 | 0.07 | 0.00% | -0.147 | 0.75 | 480 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 120 | clock | -1.50 [-2.62, -0.28] | -0.12 [-0.22, 0.01] | -0.13 [-0.26, -0.01] |
| 120 | seasonal | -1.75 [-3.01, -0.30] | -0.07 [-0.17, 0.05] | -0.11 [-0.21, 0.01] |
| 240 | clock | -3.16 [-5.34, -1.05] | -0.10 [-0.31, 0.10] | -0.25 [-0.38, -0.12] |
| 240 | seasonal | -6.04 [-9.56, -0.90] | 0.03 [-0.12, 0.18] | -0.29 [-0.47, -0.06] |
| 480 | clock | -2.50 [-4.35, -0.06] | -0.30 [-0.69, 0.08] | -0.25 [-0.45, -0.05] |
| 480 | seasonal | -1.96 [-3.45, -0.17] | -0.29 [-0.63, 0.11] | -0.26 [-0.45, -0.08] |

Mean squared return by UTC hour, highest / lowest (scale 120): clock n/a, seasonal n/a, tau n/a.

Scaling (scale 120 bars, sums of 1 to 32): clock H 0.607, gap -0.060; seasonal H 0.609, gap -0.055; tau H 0.570, gap -0.028.

How unequal an hour is: the volume of a 240-minute bar is 0.41x to 2.32x the median (p5 to p95; max 4.2x). 240 minutes of average activity take 60 to 420 minutes (p5 to p95; median 240, min 60, max 660).

Clock rate of a 240-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 186 pairs: 0.391; the bar's own realised variance: 0.099; partial for the clock rate given the own variance: 0.402.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.20% | 172 | 2.17 | 0.87 | 1.01 |
| 0.40% | 92 | 1.68 | 0.87 | 0.93 |
| 0.80% | 38 | 1.36 | 1.10 | 0.93 |
| 1.60% | 8 | 0.78 | 0.59 | 0.62 |

Count exponent 1.09 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## feed 1h series, from 2026-11-30, MT5 tick volume

Not analysed: too few increments (227 rows).

## feed 15m series, before 2026-11-30, source unlabelled

Scales 30, 60, 240 minutes; a segment ends at a gap above 30 minutes.

1085 15m bars, 2026-11-12T00:00Z to 2026-11-29T23:45Z, 13 trading days, 13 segments, mean tick volume 728 per minute (data fnv 92d3e44f).

**Verdict: tau_better** (tau better than clock: true; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 30 | clock | 530 | 3.60 | 1.89% | 0.179 | 1.92 | 30 |
| 30 | seasonal | 529 | 3.79 | 1.89% | 0.190 | 1.90 | 30 |
| 30 | tau | 522 | 1.50 | 1.15% | 0.099 | 1.69 | 30 |
| 60 | clock | 259 | 2.38 | 1.93% | 0.266 | 1.43 | 60 |
| 60 | seasonal | 262 | 2.28 | 1.53% | 0.267 | 1.43 | 60 |
| 60 | tau | 260 | 0.81 | 1.15% | -0.011 | 1.21 | 45 |
| 240 | clock | 60 | 1.81 | 3.33% | 0.245 | 0.95 | 240 |
| 240 | seasonal | 60 | 5.81 | 1.67% | 0.295 | 0.91 | 210 |
| 240 | tau | 60 | -0.39 | 0.00% | -0.156 | 0.58 | 210 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 30 | clock | -2.09 [-3.46, -0.84] | -0.08 [-0.20, 0.03] | -0.23 [-0.38, -0.07] |
| 30 | seasonal | -2.29 [-3.88, 0.21] | -0.09 [-0.16, -0.02] | -0.21 [-0.38, -0.04] |
| 60 | clock | -1.57 [-3.02, -0.67] | -0.28 [-0.46, -0.08] | -0.22 [-0.36, -0.06] |
| 60 | seasonal | -1.47 [-2.76, 0.16] | -0.28 [-0.42, -0.10] | -0.22 [-0.35, -0.06] |
| 240 | clock | -2.20 [-3.64, -0.37] | -0.40 [-0.64, -0.00] | -0.37 [-0.52, -0.20] |
| 240 | seasonal | -6.19 [-10.46, -0.08] | -0.45 [-0.72, -0.04] | -0.33 [-0.43, -0.18] |

Mean squared return by UTC hour, highest / lowest (scale 30): clock n/a, seasonal 3.3, tau 3.5.

Scaling (scale 30 bars, sums of 1 to 32): clock H 0.552, gap -0.019; seasonal H 0.576, gap 0.006; tau H 0.491, gap -0.030.

How unequal an hour is: the volume of a 240-minute bar is 0.50x to 2.11x the median (p5 to p95; max 2.9x). 240 minutes of average activity take 90 to 405 minutes (p5 to p95; median 210, min 60, max 510).

Clock rate of a 60-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 247 pairs: 0.457; the bar's own realised variance: 0.485; partial for the clock rate given the own variance: 0.240.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.10% | 298 | 2.12 | 0.88 | 1.07 |
| 0.20% | 162 | 1.73 | 1.01 | 0.95 |
| 0.40% | 71 | 1.24 | 0.93 | 0.70 |
| 0.80% | 30 | 0.84 | 0.72 | 0.58 |

Count exponent 1.11 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## feed 15m series, from 2026-11-30, MT5 tick volume

Scales 30, 60, 240 minutes; a segment ends at a gap above 30 minutes.

912 15m bars, 2026-11-30T00:30Z to 2026-12-11T21:30Z, 10 trading days, 10 segments, mean tick volume 396 per minute (data fnv a95d3324).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 30 | clock | 447 | 9.43 | 1.57% | 0.210 | 2.96 | 30 |
| 30 | seasonal | 447 | 6.34 | 1.57% | 0.164 | 3.16 | 30 |
| 30 | tau | 446 | 6.46 | 1.12% | 0.170 | 2.89 | 30 |
| 60 | clock | 219 | 6.07 | 2.74% | 0.214 | 2.21 | 60 |
| 60 | seasonal | 221 | 4.18 | 1.81% | 0.030 | 2.30 | 60 |
| 60 | tau | 220 | 4.32 | 2.27% | 0.105 | 2.09 | 45 |
| 240 | clock | 50 | 0.37 | 0.00% | 0.212 | 1.02 | 240 |
| 240 | seasonal | 51 | 0.05 | 0.00% | 0.276 | 0.99 | 225 |
| 240 | tau | 51 | 0.42 | 0.00% | 0.066 | 1.11 | 225 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 30 | clock | -2.97 [-6.33, -0.54] | -0.04 [-0.14, 0.10] | -0.07 [-0.25, 0.10] |
| 30 | seasonal | 0.12 [-2.13, 1.51] | 0.01 [-0.11, 0.12] | -0.27 [-0.63, 0.14] |
| 60 | clock | -1.75 [-6.95, 1.90] | -0.11 [-0.38, 0.09] | -0.12 [-0.25, 0.00] |
| 60 | seasonal | 0.14 [-2.73, 3.00] | 0.07 [-0.08, 0.26] | -0.21 [-0.50, 0.11] |
| 240 | clock | 0.05 [-1.54, 1.33] | -0.15 [-0.36, 0.17] | 0.08 [-0.05, 0.21] |
| 240 | seasonal | 0.37 [-1.05, 2.31] | -0.21 [-0.47, 0.06] | 0.12 [-0.05, 0.51] |

Mean squared return by UTC hour, highest / lowest (scale 30): clock n/a, seasonal n/a, tau 1.9.

Scaling (scale 30 bars, sums of 1 to 32): clock H 0.530, gap -0.061; seasonal H 0.458, gap -0.073; tau H 0.453, gap -0.031.

How unequal an hour is: the volume of a 240-minute bar is 0.40x to 1.50x the median (p5 to p95; max 1.5x). 240 minutes of average activity take 150 to 330 minutes (p5 to p95; median 225, min 105, max 585).

Clock rate of a 60-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 209 pairs: 0.178; the bar's own realised variance: 0.262; partial for the clock rate given the own variance: 0.097.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.10% | 254 | 2.23 | 0.79 | 0.85 |
| 0.20% | 153 | 1.47 | 0.90 | 0.89 |
| 0.40% | 66 | 1.31 | 0.82 | 0.69 |
| 0.80% | 22 | 0.87 | 0.71 | 0.65 |

Count exponent 1.18 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## feed 5m series, before 2026-11-30, source unlabelled

Scales 15, 60, 240 minutes; a segment ends at a gap above 10 minutes.

2253 5m bars, 2026-11-17T14:30Z to 2026-11-29T23:55Z, 10 trading days, 10 segments, mean tick volume 825 per minute (data fnv 7be8a698).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 15 | clock | 741 | 4.31 | 1.35% | 0.261 | 1.84 | 15 |
| 15 | seasonal | 743 | 4.86 | 1.35% | 0.213 | 1.84 | 15 |
| 15 | tau | 743 | 2.29 | 1.08% | 0.065 | 1.64 | 10 |
| 60 | clock | 179 | 1.88 | 1.68% | 0.101 | 1.10 | 60 |
| 60 | seasonal | 182 | 3.66 | 1.65% | 0.169 | 1.15 | 50 |
| 60 | tau | 181 | 0.47 | 0.55% | 0.014 | 0.85 | 50 |
| 240 | clock | 41 | 0.81 | 0.00% | 0.052 | 0.81 | 240 |
| 240 | seasonal | 42 | 3.16 | 2.38% | 0.175 | 0.79 | 220 |
| 240 | tau | 41 | -0.74 | 0.00% | 0.124 | 0.48 | 230 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 15 | clock | -2.03 [-5.01, 0.96] | -0.20 [-0.29, -0.12] | -0.21 [-0.33, -0.05] |
| 15 | seasonal | -2.57 [-4.52, -1.08] | -0.15 [-0.23, -0.07] | -0.20 [-0.36, -0.03] |
| 60 | clock | -1.41 [-3.02, 0.32] | -0.09 [-0.26, 0.08] | -0.25 [-0.33, -0.14] |
| 60 | seasonal | -3.19 [-5.43, -1.01] | -0.15 [-0.36, 0.03] | -0.29 [-0.39, -0.17] |
| 240 | clock | -1.54 [-2.79, -0.21] | 0.07 [-0.34, 0.50] | -0.34 [-0.51, -0.12] |
| 240 | seasonal | -3.89 [-7.14, -0.41] | -0.05 [-0.41, 0.41] | -0.31 [-0.41, -0.16] |

Mean squared return by UTC hour, highest / lowest (scale 15): clock 9.4, seasonal 3.6, tau 3.1.

Scaling (scale 15 bars, sums of 1 to 32): clock H 0.537, gap -0.025; seasonal H 0.558, gap -0.021; tau H 0.495, gap -0.040.

How unequal an hour is: the volume of a 60-minute bar is 0.41x to 2.52x the median (p5 to p95; max 3.2x). 60 minutes of average activity take 20 to 120 minutes (p5 to p95; median 50, min 15, max 175).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 731 pairs: 0.413; the bar's own realised variance: 0.442; partial for the clock rate given the own variance: 0.245.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.10% | 478 | 1.64 | 0.89 | 0.91 |
| 0.20% | 228 | 1.42 | 1.00 | 0.90 |
| 0.40% | 79 | 1.36 | 1.13 | 0.92 |

Count exponent 1.30 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

## feed 5m series, from 2026-11-30, MT5 tick volume

Scales 15, 60, 240 minutes; a segment ends at a gap above 10 minutes.

2738 5m bars, 2026-11-30T00:30Z to 2026-12-11T21:50Z, 10 trading days, 10 segments, mean tick volume 394 per minute (data fnv 81dd8c4d).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 15 | clock | 904 | 11.05 | 1.44% | 0.230 | 3.13 | 15 |
| 15 | seasonal | 905 | 13.72 | 1.10% | 0.201 | 3.21 | 15 |
| 15 | tau | 905 | 9.60 | 0.88% | 0.156 | 3.10 | 15 |
| 60 | clock | 219 | 3.16 | 1.37% | 0.118 | 1.79 | 60 |
| 60 | seasonal | 222 | 3.50 | 2.25% | 0.114 | 1.75 | 60 |
| 60 | tau | 221 | 2.37 | 2.26% | 0.196 | 1.71 | 50 |
| 240 | clock | 50 | 0.24 | 0.00% | 0.154 | 0.89 | 240 |
| 240 | seasonal | 51 | 0.39 | 0.00% | 0.183 | 0.90 | 225 |
| 240 | tau | 51 | 0.03 | 0.00% | -0.013 | 0.87 | 225 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 15 | clock | -1.45 [-3.41, 0.17] | -0.07 [-0.15, -0.00] | -0.02 [-0.21, 0.13] |
| 15 | seasonal | -4.11 [-8.25, 0.97] | -0.04 [-0.10, 0.03] | -0.11 [-0.40, 0.14] |
| 60 | clock | -0.79 [-2.62, 0.82] | 0.08 [-0.09, 0.18] | -0.07 [-0.18, 0.02] |
| 60 | seasonal | -1.13 [-3.48, 1.12] | 0.08 [-0.11, 0.19] | -0.04 [-0.17, 0.07] |
| 240 | clock | -0.21 [-1.51, 0.98] | -0.17 [-0.36, 0.24] | -0.02 [-0.12, 0.14] |
| 240 | seasonal | -0.36 [-1.64, 0.71] | -0.20 [-0.46, 0.07] | -0.03 [-0.12, 0.20] |

Mean squared return by UTC hour, highest / lowest (scale 15): clock 11.5, seasonal 8.1, tau 8.6.

Scaling (scale 15 bars, sums of 1 to 32): clock H 0.494, gap -0.040; seasonal H 0.445, gap -0.058; tau H 0.488, gap -0.024.

How unequal an hour is: the volume of a 60-minute bar is 0.47x to 1.94x the median (p5 to p95; max 2.6x). 60 minutes of average activity take 25 to 110 minutes (p5 to p95; median 50, min 25, max 175).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 894 pairs: 0.218; the bar's own realised variance: 0.324; partial for the clock rate given the own variance: 0.121.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.10% | 519 | 1.74 | 0.88 | 0.85 |
| 0.20% | 250 | 1.37 | 0.98 | 0.92 |
| 0.40% | 103 | 1.11 | 0.86 | 0.77 |

Count exponent 1.17 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

Run: 2026-12-12, the feed's KV series (market-data:v2:series:OANDA:XAUUSD|1h, |15m, |5m), computed beside the read-only GET; analyzeTau fingerprint (fnv of the function text) 678fd322, 12579 characters, the same as tau-core.mjs at this commit.

## Reading (written after the results; the tables above are the evidence)

**Where the history is.** The owner's 40 days exist with volume only at 1h (44 trading days in the feed's 1h series; 22 at 15m, 19 at 5m). At 1m with tick volume D1 holds 11 days (v1). The feed's volume changed its source on 2026-11-30 (bars before carry no `src`; bars after are MT5 tick volume, at about 0.5 to 0.7 of the earlier level), so each era is its own set.

**Pre-registered verdicts.** 15m rows before 30 Nov (13 days): **tau_better**. Every other set: **not_shown**. The 1h set of 34 days fails on one criterion only: the |r| correlation is lower in tau at all three scales, but no interval excludes 0 (94 to 394 bars).

What the longer history adds:
- **At 2 to 8 hours the fat tails are gone in tau.** 1h rows, 34 days: excess kurtosis 2.98 to 1.48 (2h), 3.25 to 0.09 (4h), 2.57 to 0.07 (8h); all three intervals exclude 0, against the clock AND against the seasonal clock. Volatility is more even in tau at all three scales. v1 saw this at the 60 scale on 11 days; it holds on three times the history.
- **Here it is more than the time of day.** Against the seasonal clock the kurtosis intervals exclude 0 at 3 of 3 scales (1h rows) and 3 of 3 (5m rows before 30 Nov); the |r| correlation at 3 of 3 on the 15m rows. v1's "mostly the time of day" does not hold for the earlier era.
- **The eras differ, and the cause is not separable.** In every paired series the gain is large before 30 Nov and small after. After 30 Nov clock-time tails are also far fatter (15-minute scale: 11.1 against 4.3). The volume source and the market both changed on the same days, so this study cannot say whether the earlier volume is the better clock or the last two weeks were a different market.
- **Clock rate.** Before 30 Nov the clock rate adds to a bar's own variance in predicting the next (partial Spearman 0.24 at 15 and 60 minutes; 0.40 at 4h, where the own variance is four squared returns and a weak benchmark). After 30 Nov: 0.10 to 0.12, as in v1.
- **How unequal.** Four hours of average activity take 60 to 420 minutes (p5 to p95, 1h rows): at the 4H room's scale the two clocks differ by up to about four times, more than at one hour.
- **Not confirmed:** v1's directional-change lead (on 1h and 15m rows the tau length is not steadier at the small thresholds). Scaling: H 0.61 in clock time and 0.57 in tau on 1h rows (4 points only), near 0.5 elsewhere.

**Limits.** The earlier volume's source is unlabelled in the series; the owner (2026-12-12): "sumbernya sama dari oanda hanya beda pull dari TV ke MT5", so it is one venue through two pulls (TradingView before 30 Nov, MT5 after), and the two pulls count volume differently (the level is about 0.5 to 0.7 after). Coarse rows bound tau's resolution (a 2h tau bar is cut from 1h rows). 1h rows span the daily break (a gap of two rows is allowed). Day-block intervals over 10 to 13 days are coarse.

**Consequence (a recommendation, nothing is changed here).** Still no behaviour change. The case for the record-only stamp (clock rate, each witness's age in tau) is stronger, and it matters most for the 1H and 4H witnesses. One open item would settle the rest: 40 days of M1 with MT5 tick volume, which the terminal's history holds and D1 does not: one pull over both eras separates the pull from the market. The runner reads the terminal's own export (`--mt5-csv`, `mt5-csv.mjs`).
