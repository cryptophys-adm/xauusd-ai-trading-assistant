# Tau clock, gate 2: does the stamp say anything about trade outcomes?

Pre-registration. Written on 2026-12-13, before any `tau_clock` stamp was joined to a trade outcome. The owner agreed to the three-gate frame on 2026-12-13 ("setuju"). Nothing here changes behaviour: the stamp stays record-only whatever this gate finds.

## The three gates

1. **The clock itself** (offline, `tau-core.mjs`): the pre-registered rule on bars not yet seen. Status: `not_shown` on the 52 days of v3; the v4 split was made after the fact and does not count.
2. **The stamp against outcomes** (this file): the record-only stamp on each 15m decision against the Signal Ledger's closed trades.
3. **One concrete rule as a shadow arm**: only after gate 2 passes, proposed to the owner separately, with its own pre-registration.

A behaviour change is proposed only after gate 3, and needs the owner's OK.

## Data

- **Stamp**: `decision.tau_clock` on `engine_decisions.decision_json` (`src/tau-clock.mjs`), mode `record`. Only stamps with `baseline: "sufficient"` and `reason: null`.
- **Outcome**: the Signal Ledger trade opened by that decision (`signal_ledger.id = 'decision:' || decision_key`), `status = 'closed'`, `ambiguous = 0`, outcome `r_tp1` (R at TP1 of the plan's own risk). A decision that opened no trade is not in the sample.
- **Start**: the first stamped decision after the stamp went live (merge of PR #1004, 2026-12-12 15:13 UTC). No earlier decision is back-filled.
- **Excluded before looking**: trades whose decision has no stamp, an insufficient baseline or a `mixed_source` bar; nothing else.

## Hypotheses

- **H1, clock rate at entry.** Mean `r_tp1` differs between decisions made in a fast clock and in a slow clock. Split: the stamp's `rate` above against at or below the sample median. Two-sided; the direction is not assumed.
- **H2, witness age in tau.** Among decisions whose 1H witness (`key: "H1"`) has the same age in minutes, an older age in tau goes with a worse outcome. Measure: within each `age_min` value (0, 15, 30, 45 minutes), the trades above against at or below that group's median `age_tau_min`; the statistic is the trade-weighted mean of the within-group differences in mean `r_tp1` (old minus young). One-sided: below 0.
- **H2b, the same for the 4H witness** (`key: "H4"`, groups by `age_min` in 60-minute bins). Reported; it does not enter the verdict (too few distinct 4H bars in the sample).

## Rule

Evaluated once, when the sample first holds **100 closed trades** that meet the data rules, and not before. No interim look at the differences; the count alone may be checked.

For each of H1 and H2:

- the difference in mean `r_tp1` with a 95% interval from a trade-day block bootstrap (1000 resamples, seed 20261213, days roll at 22:00 UTC);
- the same difference in the first half and in the second half of the sample by time.

A hypothesis **passes** when its interval excludes 0 (H2: lies below 0) AND the difference has the same sign in both halves.

**Verdict.**
- `supports_shadow`: H1 or H2 passes. Gate 3 may be proposed for the hypothesis that passed, and only in the direction found.
- `not_shown`: neither passes. The sample is extended once to 200 closed trades and the rule is applied one more time, with the interval at 97.5% for that second look.
- `not_shown_final`: neither passes at 200. The clock stays a display and a record; no rule is built on it without a new pre-registration and new data.

## Also reported, never part of the verdict

- Mean `r_tp1`, `mfe_r` and `mae_r` by clock-rate tercile.
- The share of decisions per stance by clock-rate tercile (does a fast clock change what is decided, not only how it ends).
- H1 and H2 on `r_tp2` and on the v4 Omega policy's R (`ledger_omega4.r_omega4`).
- The same on the trading mode in force at the decision, when a mode has at least 30 trades.

## What would invalidate the run

- The stamp's definition changes during the sample (a new `v`): the sample restarts at the change.
- The feed's venue or the seasonal baseline's rule changes: the same.
- Fewer than 20 trading days in the 100 trades: the evaluation waits for 20 days as well.

## Limits known in advance

- Trades are not independent of each other within a day; the day-block bootstrap is the answer to that, and it is coarse under about 20 days.
- 100 trades can show only a large effect. A true small effect will read `not_shown`; that is accepted.
- The decision's own inputs already carry session and volatility; H1 may only restate them. Gate 3 is where a rule has to beat the live decision, not a split of means.
