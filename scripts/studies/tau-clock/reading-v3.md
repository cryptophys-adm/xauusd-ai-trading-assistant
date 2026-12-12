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
