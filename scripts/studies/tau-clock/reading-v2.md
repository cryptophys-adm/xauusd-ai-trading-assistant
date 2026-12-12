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

**Limits.** The earlier volume's source is unlabelled in the series. Coarse rows bound tau's resolution (a 2h tau bar is cut from 1h rows). 1h rows span the daily break (a gap of two rows is allowed). Day-block intervals over 10 to 13 days are coarse.

**Consequence (a recommendation, nothing is changed here).** Still no behaviour change. The case for the record-only stamp (clock rate, each witness's age in tau) is stronger, and it matters most for the 1H and 4H witnesses. Two open items would settle the rest: (1) which volume the feed carried before 30 Nov, and both volumes measured on the same days; (2) 40 days of M1 with tick volume, which the MT5 terminal's history holds and D1 does not.
