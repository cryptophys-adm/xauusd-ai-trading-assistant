# Tau clock study (tau-clock-study-v2)

Is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? Method and verdict rules: `tau-core.mjs` (written before the results were read). Price-free: counts, ratios and exponents only.

Options: scales 5, 15, 60 minutes; segments end at a gap above 5 minutes; 1000 day-block bootstrap resamples (seed 20261212).

## OANDA MT5 terminal export, M1

71150 1m bars, 2026-09-30T22:05Z to 2026-12-11T21:58Z, 52 trading days, 53 segments, mean tick volume 347 per minute (data fnv 8644f35d).

**Verdict: not_shown** (tau better than clock: false; more than the time of day: false).

| scale | clock | bars | excess kurtosis | beyond 3 sigma | abs r lag-1 | RV CV | minutes p50 |
|---|---|---|---|---|---|---|---|
| 5 | clock | 14188 | 11.06 | 1.48% | 0.257 | 2.94 | 5 |
| 5 | seasonal | 14193 | 12.30 | 1.32% | 0.196 | 2.91 | 5 |
| 5 | tau | 14192 | 11.21 | 0.98% | 0.103 | 2.77 | 4 |
| 15 | clock | 4712 | 7.99 | 1.44% | 0.253 | 2.15 | 15 |
| 15 | seasonal | 4716 | 8.38 | 1.17% | 0.196 | 2.08 | 15 |
| 15 | tau | 4716 | 5.92 | 1.00% | 0.135 | 1.77 | 13 |
| 60 | clock | 1140 | 4.86 | 1.40% | 0.156 | 1.46 | 60 |
| 60 | seasonal | 1150 | 4.07 | 1.83% | 0.157 | 1.39 | 59 |
| 60 | tau | 1159 | 2.46 | 1.12% | 0.058 | 1.12 | 53 |

Differences with the 95% day-block interval (below 0 = tau is better):

| scale | against | excess kurtosis | abs r lag-1 | RV CV |
|---|---|---|---|---|
| 5 | clock | 0.15 [-3.83, 4.85] | -0.15 [-0.19, -0.11] | -0.18 [-0.39, -0.03] |
| 5 | seasonal | -1.09 [-5.69, 4.45] | -0.09 [-0.13, -0.05] | -0.14 [-0.36, 0.01] |
| 15 | clock | -2.07 [-5.80, 1.90] | -0.12 [-0.17, -0.07] | -0.38 [-0.51, -0.28] |
| 15 | seasonal | -2.46 [-7.94, 2.38] | -0.06 [-0.12, -0.01] | -0.30 [-0.44, -0.20] |
| 60 | clock | -2.40 [-3.69, -1.12] | -0.10 [-0.18, -0.00] | -0.34 [-0.46, -0.25] |
| 60 | seasonal | -1.61 [-3.17, -0.26] | -0.10 [-0.18, -0.01] | -0.27 [-0.39, -0.15] |

Mean squared return by UTC hour, highest / lowest (scale 5): clock 14.0, seasonal 2.7, tau 2.7.

Scaling (scale 5 bars, sums of 1 to 32): clock H 0.510, gap -0.009; seasonal H 0.505, gap -0.012; tau H 0.497, gap -0.010.

How unequal an hour is: the volume of a 60-minute bar is 0.46x to 2.14x the median (p5 to p95; max 3.0x). 60 minutes of average activity take 25 to 111 minutes (p5 to p95; median 53, min 19, max 176).

Clock rate of a 15-minute bar (volume / seasonal expectation) against the next bar's realised variance, Spearman over 4659 pairs: 0.560; the bar's own realised variance: 0.712; partial for the clock rate given the own variance: 0.167.

| DC threshold | events | overshoot / threshold | length CV, minutes | length CV, tau |
|---|---|---|---|---|
| 0.05% | 9412 | 1.58 | 1.04 | 0.88 |
| 0.10% | 4264 | 1.31 | 1.08 | 0.87 |
| 0.20% | 1614 | 1.12 | 1.13 | 0.89 |
| 0.40% | 462 | 1.08 | 1.10 | 0.88 |

Count exponent 1.44 (a synthetic random walk on 1m closes gives about 1.75 in this method, not the continuous 2; coarser rows give less).

tau-core.mjs sha256 a94eca18ff69320bb9a076a8e69c7bdb4d3beea808caea71e05048c65701504c.

Run: MT5 export (sha256 f8a53f7c8879d1ad), server time read from the daily break per week.

## Reading (written after the results; the tables above are the evidence)

**What this run is.** The VPS session exported M1 bars with tick volume from the OANDA MT5 terminal's own history (a copy of the on-disk history file was decoded; the terminal, the EA and the bridge were not touched) and ran this study there. The last 120 bars matched the EA's corpus exactly (OHLC and tick volume). 52 trading days, one venue, one pull: five times v1's history at the same resolution. The CSV stays on the VPS and is not in this repository; the result carries its hash. The `study` field and the title read `tau-clock-study-v2` because that is the id of the method (`tau-core.mjs`), which is unchanged; this file set is the third run.

**Pre-registered verdict: not_shown.** The rule needs kurtosis AND the |r| correlation below 0 on 2 of 3 scales. Both hold at 60 only. At 5 and 15 the |r| correlation passes and kurtosis does not.

What 52 days of M1 show:
- **Volatility clustering is lower in tau at every scale, and it is more than the time of day.** |r| lag-1: 0.257 to 0.103 (5), 0.253 to 0.135 (15), 0.156 to 0.058 (60). All three intervals exclude 0 against the clock and against the seasonal clock. This is the firmest result of the three runs.
- **Fat tails go only at the hour scale.** Excess kurtosis 4.86 to 2.46 at 60 (interval excludes 0, also against the seasonal clock). At 5 minutes there is no gain at all (11.06 against 11.21); at 15 the gain is not significant. Short-scale tails are jumps, and a volume clock does not remove them. The share beyond 3 sigma is lower in tau at all scales (1.4-1.5% to 1.0-1.1%).
- **Realised variance is more even in tau at all three scales** against the clock; against the seasonal clock at 15 and 60.
- **Clock rate.** Partial Spearman 0.167 over 4659 pairs (v1: 0.09 on 11 days). Small, but stable on a long sample: the live clock rate carries information about the next bar's variance beyond the bar's own variance.
- **Directional change.** The length of a move is steadier in tau at every threshold (CV 0.87-0.89 against 1.04-1.13). v1's lead holds on M1 rows; v2's failure to confirm it was on 15m and 1h rows.
- **Time of day.** The hour-of-day variance ratio falls from 14.0 to 2.7 (scale 5), and the seasonal clock reaches the same 2.7: the daily pattern itself is fully explained by the average volume profile.
- **How unequal.** 60 minutes of average activity take 25 to 111 minutes (p5 to p95; min 19, max 176).
- **Scaling.** H 0.50 to 0.51 in every clock, no multifractal gap. No memory in direction; the structure is in the variance.

**The era question from v2 is not settled by this run.** v2 found a large gain before 2026-11-30 (TradingView pull) and a small one after (MT5 pull). This run is one pull over both eras but reports one set. A run on the same CSV split at 2026-11-30 would say whether the difference was the pull or the market. Against v1 (the last 11 days, same pull) the long run is firmer on |r| and weaker on short-scale kurtosis.

**Limits.** One venue, one instrument, 52 days. The scale-60 |r| interval against the clock ends at -0.00. Tick volume is a count of quote changes, not traded volume.

**Consequence (a recommendation, nothing is changed here).** No behaviour change: the pre-registered bar is not met. What is supported on 52 days is narrower and useful: tau evens out volatility and its clustering, the clock rate predicts next-bar variance, and an hour of clock time is 0.5x to 2x an hour of activity. That is a case for a record-only stamp (clock rate, each witness's age in tau), to be measured from the ledger before anything reads it. It is the owner's decision.
