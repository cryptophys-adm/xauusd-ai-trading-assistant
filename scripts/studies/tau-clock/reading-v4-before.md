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
