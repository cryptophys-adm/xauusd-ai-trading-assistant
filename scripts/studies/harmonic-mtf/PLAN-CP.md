# HMTF-CP: harmonic events combined with chart patterns (labelled follow-up; frozen before computing)

The owner's question, relayed by the orchestrator on 2026-12-03: "what if harmonics are combined with chart patterns? They can calculate a projection."

Limits (the same as HMTF):
- Only bars before 2026-12-03T05:00Z, using the same data files (bars1m f1fc92a8…, series 53883564…; keylevels 26fc00cc… is not used).
- D1 SELECT only, no writes, no deploy, no change to src/, no switch.
- Price-free output.

## Code
- cp.mjs is scripts/studies/harmonic-mtf/study.mjs (e290d77f…). It keeps everything up to and including HMTF's event, outcome, bootstrap and Holm code unchanged. Only these change:
  - the Q1/Q2 output is replaced by the HMTF-CP output;
  - the bootstrap seed is 20261207.
- Imports from origin/main b9178b5: harmonic-patterns dab5258b…, quant-cost-model 2b34f253…, and chart-patterns.mjs for `detectPatterns`.

## Harmonic events and outcomes (unchanged from HMTF)
- An event is the first D_IN_PRZ or REVERSAL_CONFIRMED bar of a pattern identity.
- Entry is the event bar's close. The stop is the invalidation level (1m touch).
- The window is k × 20 chart bars. Net R uses DEFAULT_REALISTIC_COST_MODEL.
- T1 and T2 are the 0.382 and 0.618 retracements of A-D (C-D for c_beyond_a profiles).
- tol = 0.25 × ATR(1H), as in HMTF.
- Split at HMTF's instant, 2026-11-27T18:00Z.

## Charts
- Only charts where both detectors run: 15m, 1H, 4H and 1D. 5m has no chart patterns: the Key Level Agent reads 15m, 1H, 4H and 1D only.
- The chart patterns read are those on the harmonic's own chart and on the next higher chart: 15m→1H, 1H→4H, 4H→1D. 1D has only its own chart.

## Chart patterns, exactly as the Key Level Agent runs them
- `detectPatterns(series)` from src/chart-patterns.mjs with default options.
- `series` is the last 60 closed bars of the chart at or before the harmonic event bar's close, given as { open, high, low, close, close_time }.
- `events: []` is passed, because no calendar events are exported. This is a stated limitation: event patterns cannot appear.
- Each pattern carries id, status (forming / confirmed / busted), direction, upper, lower, target_up and target_down.

A pattern is "in the harmonic's direction" when either:
- (i) it is confirmed (not busted) with direction equal to the harmonic's (+1 bullish, −1 bearish); or
- (ii) it is forming and has a measured target on the harmonic's side (target_up for bullish, target_down for bearish).

Its breakout line is upper for bullish and lower for bearish. Its measured target is target_up for bullish and target_down for bearish.

## Q1: confluence
Groups:
- Primary group A: at least one pattern in the harmonic's direction, on the same or the next higher chart, whose breakout line or measured target lies inside [prz_low − tol, prz_high + tol]. Every other event is "none".
- Secondary group B, descriptive only and flagged as using future information: a pattern in the harmonic's direction on the harmonic's own chart breaks out within N = 8 chart bars after the event bar. "Breaks out" means its status at that later bar is confirmed with direction equal to the harmonic's, re-detected on the last 60 bars there. B conditions on the future, so it is not a tradeable test, and only rates are reported.
- Secondary group C, descriptive only: an opposite-direction pattern whose measured target in its own direction lies inside the PRZ ± tol (target_down for a bullish harmonic, target_up for a bearish one). This is the projection of the move into the PRZ.

Metrics:
- reversal: T1 reached before the stop;
- net R to T1;
- net R to T2.

Comparisons: A minus none, on the three metrics.

Frequency: A events per UTC day, mean and max, over the 13 days 2026-11-18 → 2026-12-02, per chart.

## Q2: the projection as take-profit
- Events: those with at least one pattern in the harmonic's direction, on the same or the next higher chart, at any location.
- CP target: the nearest such pattern's measured target that lies strictly ahead of the entry.
- Trade: same entry, same stop and same window as T1 and T2. Hit means touched before the stop. Net R is net of costs.
- Paired comparisons: CP − T1 and CP − T2 net R, on the events where both targets are scored.
- Position of the CP target: before T1, between T1 and T2, or beyond T2, on events where T1 and T2 are both ahead of the entry.

## Q3 (descriptive)
Counts of chart pattern ids:
- in group A;
- among the patterns in the harmonic's direction at events;
- in group C.

## Test
- One Holm family of 5, all on overall events: Q1 A − none on reversal, R to T1 and R to T2; Q2 CP − T1 and CP − T2.
- Per-chart figures are descriptive only.
- CIs: day-block bootstrap, 2000 resamples, seed 20261207, 95% percentile, on train and on test.
- p: two-sided from the test bootstrap, floored at 1/2000.

Verdicts:
- INSUFFICIENT: any compared group has fewer than 30 events on test.
- proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
- not_proven: anything else.

Expectation, stated in advance: samples will be thin. 15m has about 5 harmonic events a day and 1m coverage starts on 11-17, so 15m events before 11-17 cannot be scored. 1H, 4H and 1D are near zero.
