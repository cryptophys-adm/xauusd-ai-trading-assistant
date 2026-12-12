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
