# HMTF-20261203: harmonic multi-timeframe confluence and target placement (frozen before any outcome is computed)

Owner approval "jalankan ujinya" (2026-12-03), under the owner's 2026-12-03 grant for read-only D1 SELECT in harmonic studies.

What this study does not do:
- No writes, no deploy, and no change to src/, switches or knobs. HARMONIC_PRZ_LEVEL_MODE and HARMONIC_NAV_MODE stay untouched.
- It does not touch harmonic-prz-study-v2 or its trigger.
- The output is price-free.

## Held-out hygiene
v2's held-out window starts 2026-12-03T05:00Z (minute_ms 1796274000000). This study reads only bars closed before that point, decisions before that point, and nothing after it.
- 1m bars: the v1 export filtered to minute_ms < 1796274000000. That is 15,063 rows, matching D1's own COUNT for the same filter.
- Feed series: the v1 series filtered to close_time ≤ cutoff.
- Key levels: engine_decisions with bar_close < cutoff.

## Data (sha256)
- data/bars1m.json f1fc92a8f7bd38f434bd64cbca71b592bfb51ea8723f64138d0fd68270d8afaf. Source is ledger_bars_1m, 11-17T23:04Z → 12-03T04:59Z.
- data/series.json 53883564b17d3f31901ef54100552deebbd58c063ff4794f116c53b51b23ba16. The feed's closed 15m/1H/4H/1D bars, each as first seen closed in the hourly strategy_inputs captures.
- data/keylevels.json 26fc00cc747d394e6644177f5ad043979b4d20c1f94ac514d94f21a209e11a09. engine_decisions 11-09 → 12-03T04:45Z: bar_close, strategy.atr_h1, key_levels.
  - Exported with SELECT and json_extract only.
  - Zone rank words are recorded from 2026-11-24.

## Code (origin/main 172fd9a, read from a detached worktree; nothing changed)
- src/harmonic-patterns.mjs dab5258b… (the detector and HARMONIC_PROFILES)
- src/harmonic-targets.mjs 9b6f6854… (HARMONIC_TARGET_RATIOS)
- src/quant-cost-model.mjs 2b34f253… (applyExecutionCosts with DEFAULT_REALISTIC_COST_MODEL)
- src/strategy-engine.mjs 18f8984f… (the tradeLevels and tp1KeyZoneOf rules, re-implemented for recorded zones as written below)
- The script sha256 is frozen at first run and reported.

## Charts and detection
- Charts: 5m, aggregated from complete 1m buckets; 15m, 1H, 4H and 1D from the feed. 1m itself is excluded.
- At every closed bar t of each chart, detectHarmonicPatterns runs on that chart's newest 160 closed bars at or before t, with default options. Closed bars only, no look-ahead.
- Pattern identity: (chart, profile, direction, the open times of X, A, B and C).
- Event: the first bar t at which that identity's state is D_IN_PRZ or REVERSAL_CONFIRMED. The event is never after the first such state. Each identity yields at most one event.
- Frozen at the event: direction, PRZ [low, high], invalidation level, scale_k, points A, C and D, geometry, and the event bar's close time and close (the entry).
- The live set of a chart at time τ is the detection output at that chart's last closed bar with close_time ≤ τ.

## Outcomes (1m bars after the event bar's close)
- Entry: the event bar's close. Stop: the detector's invalidation level.
- Risk = |entry − stop|. If the stop is not on the losing side of the entry, the event is unscored (counted).
- Window: up to k × 20 bars of the pattern's chart, in minutes, from the event close. The window must be fully covered by the 1m export: no event whose window passes the export end is scored, and events before the first 1m bar are counted, not scored.
- The stop is hit when a 1m bar's low (bullish) or high (bearish) touches it.
- A target is hit when a 1m bar's high (bullish) or low (bearish) touches it.
- If target and stop fall in the same 1m bar, it counts as the stop.
- Exit: the target, the stop, or the 1m close at window end (a timeout).
- MFE and MAE in R run from entry to the earlier of stop touch and window end, measured on highs and lows.

Net R per trade: applyExecutionCosts({ side, entry, exit, stop, open_ms: event close, close_ms: exit bar close, lots 0.01 }, DEFAULT_REALISTIC_COST_MODEL).net_r. Latency is not modelled; that is stated as a limitation.

## Targets (Question 2), all on the same entry and stop
- (a) T1 = D + 0.382 × (anchor − D). (b) T2 = D + 0.618 × (anchor − D).
  - The anchor is A, or C for c_beyond_a profiles (Cypher, Shark). The ratios are HARMONIC_TARGET_RATIOS.
  - A target not strictly ahead of the entry is unscored for that target (counted as "already beyond entry").
- (c) Key zone.
  - The decision is the engine decision with the latest bar_close ≤ the event's close, no more than 30 minutes before it. Its key_levels and strategy.atr_h1 are used.
  - Zones with zone_rank "candidate" are key zones; "qualified" zones are major.
  - Rule, as tp1KeyZoneOf with tradeLevels: the nearest key zone whose target edge (low for a long, high for a short) lies at least 0.5 × atr_h1 beyond the entry, else the nearest major zone that does. The target is that edge.
  - Unscored for (c), counted by reason: no decision within 30 minutes, key_levels null, no zone rank recorded (records before 11-24), or no zone ahead.
  - Also reported: where the (c) target lies relative to T1 and T2 (before T1, between T1 and T2, or beyond T2), counted on events where both exist.
- (d) Hybrid: the (c) target when it exists, lies at least 0.5R from the entry, and is nearer than T1. Otherwise T1.
- Per target: n scored, hit rate (target before stop within the window), mean net R, total net R, and mean MFE/MAE.

## Confluence (Question 1)
- Tolerance: tol = 0.25 × ATR(1H). ATR(1H) is the mean true range of the last 14 1H bars closed at or before the event.
- Two PRZs "meet" if their intervals overlap or the gap between them is ≤ tol.
- Same-direction confluence (primary): count the other charts whose live set holds a same-direction pattern in D_IN_PRZ or REVERSAL_CONFIRMED whose PRZ meets this PRZ.
  - Group by 1 + that count: "single", "2 charts", or "3+ charts".
- Secondary group set: the same, with PRZ_PROJECTED patterns also counted.
- Conflict: any other chart's live set holds an opposite-direction pattern in D_IN_PRZ or REVERSAL_CONFIRMED whose PRZ meets this PRZ.
- Metrics:
  - reversal = (a) T1 reached before the stop within the window (equal to target (a)'s hit);
  - R = target (a)'s net R;
  - MFE and MAE are reported alongside.
- Independence (cluster version):
  - Events are linked if they have the same direction, their PRZs meet with tol taken at the earlier event, and their event times are within 4 hours. Linked events form connected components.
  - A component counts once, with the outcome of its earliest event (ties go to the larger chart). Its group is the largest group among its members, and it is "conflict" if any member is.

## Test
- Split: one chronological 70/30 split on scored events, by event close time (the 70th percentile). The cluster version splits on the representative's time.
- Comparisons for Question 1 (one Holm family of 6, per-event version):
  - 2 charts vs single, 3+ vs single, and conflict vs no conflict;
  - each on the reversal rate and on mean net R (a);
  - each a difference in means.
- The cluster version is a second Holm family of 6, with the same rules.
- Question 2:
  - Family A (Holm, 4 tests): mean net R of each target (a, b, c, d) vs 0.
  - Family B (Holm, 3 tests): paired difference in net R of b − a, c − a and d − a, on the events scored for both.
- CIs: day-block bootstrap, 2000 resamples, seed 20261203, 95% percentile, on train and on test.
- p-value: two-sided, from the test bootstrap: p = 2 × min(share ≤ 0, share ≥ 0), floored at 1/2000. Holm is applied within each family.
- Verdict per comparison:
  - "insufficient" if any compared group has fewer than 30 events on test;
  - otherwise "proven" if the test CI excludes 0, the train difference has the same sign, and the Holm-adjusted p < 0.05;
  - otherwise "not_proven".
- Descriptive only, with no verdict: splits by chart (5m, 15m, 1H, 4H, 1D) and by confluence group for every target. n is always shown, and cells with n < 30 are marked insufficient.
- Counts reported: events per chart, scored and unscored by reason, and groups per chart.

A null result is a valid result. Expected: 4H and 1D insufficient, since 1m coverage only starts 11-17.
