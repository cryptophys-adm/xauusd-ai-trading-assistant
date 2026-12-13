# Tau clock study (tau-clock-study-v2)

Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.

Options: scales 5, 15, 60 minutes; segments end at a gap above 5 minutes; 1000 day-block bootstrap resamples (seed 20261212).

## OANDA MT5 export, M1, before 2026-11-30

57423 1m bars, 2026-09-30T22:05Z to 2026-11-27T19:43Z, 42 trading days, 42 segments, mean tick volume 331 per minute (data fnv a196f8b2).

**Verdict: tau_better+live_info** (tau better than clock: true; more than the time of day: true).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 11451 | 6.87 | 1.55% | 0.267 | 2.11 | 5 |
| 5 | seasonal | 11456 | 8.87 | 1.36% | 0.202 | 2.05 | 5 |
| 5 | tau | 11456 | 3.82 | 0.93% | 0.112 | 1.77 | 4 |
| 15 | clock | 3803 | 5.66 | 1.87% | 0.251 | 1.63 | 15 |
| 15 | seasonal | 3806 | 5.84 | 1.73% | 0.215 | 1.53 | 15 |
| 15 | tau | 3805 | 2.73 | 1.39% | 0.105 | 1.16 | 13 |
| 60 | clock | 920 | 3.63 | 1.63% | 0.150 | 1.25 | 60 |
| 60 | seasonal | 930 | 3.53 | 1.72% | 0.146 | 1.15 | 57 |
| 60 | tau | 936 | 1.34 | 0.96% | 0.052 | 0.79 | 54 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | -3.04 [-5.27, -1.19] | -0.15 [-0.19, -0.11] | -0.34 [-0.47, -0.22] |
| 5 | seasonal | -5.05 [-7.40, -2.26] | -0.09 [-0.13, -0.04] | -0.28 [-0.41, -0.17] |
| 15 | clock | -2.93 [-4.30, -1.58] | -0.15 [-0.19, -0.09] | -0.47 [-0.54, -0.39] |
| 15 | seasonal | -3.11 [-4.81, -0.85] | -0.11 [-0.15, -0.07] | -0.37 [-0.48, -0.27] |
| 60 | clock | -2.28 [-3.78, -0.75] | -0.10 [-0.21, 0.00] | -0.46 [-0.54, -0.36] |
| 60 | seasonal | -2.18 [-4.02, -0.39] | -0.09 [-0.18, 0.01] | -0.36 [-0.45, -0.24] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 11.2, seasonal 2.8, tau 2.4.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.509, gap -0.004; seasonal H 0.505, gap -0.010; tau H 0.484, gap -0.008.

How unequal an hour is: the volume of a 60-minute bar is 0.45x to 2.22x the median (p5 to p95; max 3.2x). 60 minutes of average activity take 24 to 109 minutes (p5 to p95; median 54, min 18, max 174).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 3761 pairs: 0.541; the bar's own realised variance: 0.700; partial for the clock rate given the own variance: 0.159.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 7146 | 1.56 | 1.04 | 0.87 |
| 0.10% | 3203 | 1.29 | 1.08 | 0.88 |
| 0.20% | 1219 | 1.09 | 1.14 | 0.90 |
| 0.40% | 320 | 1.11 | 1.04 | 0.85 |

Count exponent 1.48 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

tau-core.mjs sha256 a94eca18ff69320bb9a076a8e69c7bdb4d3beea808caea71e05048c65701504c.

Run: MT5 export (sha256 627f626e14b7ccb3), server time read from the daily break per week.

## Reading of the two era runs (written after the results; the tables above are the evidence)

**What these runs are.** The v3 CSV (one venue, one MT5 pull, 52 trading days) split at 2026-11-30 00:00 server time, the week open, and the unchanged method run on each part on the VPS: `v4-before` (42 trading days) and `v4-after` (10). The split date comes from v2, where the feed's volume pull changed on that day. The split was asked for after v3 was read, so these two verdicts are a follow-up and not the pre-registered run; v3's `not_shown` on the whole sample stands.

**Verdicts.** Before 30 Nov: **tau_better+live_info**. From 30 Nov: **not_shown**.

- **Before, 42 days.** Kurtosis is lower in tau at 3 of 3 scales (6.87 to 3.82, 5.66 to 2.73, 3.63 to 1.34), the |r| correlation at 5 and 15 (at 60 the interval ends at 0.00), realised variance is more even at 3 of 3. Against the seasonal clock the same holds at 5 and 15: it is more than the time of day.
- **From 30 Nov, 10 days.** Kurtosis is still lower in tau at 3 of 3 scales against the clock. The |r| correlation is lower at every scale in the point estimate, but no interval excludes 0: ten day-blocks are too few. Clock-time tails are far fatter here (5-minute scale 14.8 against 6.9 before), and mean tick volume is higher (414 against 331 per minute).

**The era question from v2 is answered: it was not the pull.** Both eras here are the same MT5 pull, and the difference between them is still there. So v2's contrast (large gain before, small after) came from the market and the short sample of the later era, not from TradingView counting volume differently. What the later era shows is a more jump-heavy market in which the 5-minute tails stay fat in any clock.

**Why the whole sample failed on kurtosis at 5 and 15 (an interpretation).** Pooling a calm era with a violent one makes the pooled kurtosis and its day-block interval dominated by the ten later days. Each era alone passes on kurtosis; the pool does not.

**Other measures.** Clock rate, partial Spearman given the bar's own variance: 0.159 before (3761 pairs), 0.077 after (898 pairs). Directional-change length is steadier in tau at every threshold in both eras (CV 0.85 to 0.90 before, 0.85 to 0.92 after). Sixty minutes of average activity take 24 to 109 minutes before and 29 to 102 after.

**Limits.** A post-hoc split of one sample, one venue. The later era is 10 days. The gain in tau is weakest exactly when the market is most violent, which is when a clock matters most.

**Consequence (a recommendation, nothing is changed here).** On 42 days tau is the better clock by the study's own rule, with the same pull the EA uses now. That makes the record-only stamp (clock rate, each witness's age in tau) worth building and measuring from the ledger. It does not support a behaviour change yet: the rule was met on a subset chosen after the fact, and the most recent regime does not meet it. Both are the owner's decision.
