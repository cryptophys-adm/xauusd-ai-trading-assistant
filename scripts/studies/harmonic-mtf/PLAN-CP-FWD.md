# HMTF-CP-FWD: forward test of the chart-pattern measured target as take-profit on 5m (frozen 2026-12-03, before any held-out bar is read)

This test was requested by the orchestrator on 2026-12-03. It is a forward test, on the same held-out window as harmonic-prz-study-v2: 2026-12-03T05:00Z to 2026-12-24T00:00Z (minute_ms 1796274000000 to 1798070400000).

The hypothesis comes from HMTF-CP5. Over all events, the 5m CP target averaged about +0.88R against T2's +0.28R. The CP − T2 difference was positive in both halves (train +0.50, test +0.98), but its test CI touched 0. That result is heavy-tailed: the target is hit about 15% of the time and lies beyond T2 about 95% of the time.

This study is read-only:
- D1 SELECT only, through the Cloudflare execute tool, under the owner's 2026-12-03 grant for harmonic studies;
- no writes, no deploy, no change to src/ or any switch;
- price-free output.

Held-out discipline:
- No bar at or after 2026-12-03T05:00Z is read before 2026-12-24T00:00Z.
- The script refuses to run before that time, and refuses data past the export end.
- The plan and script are not edited after freezing. If a defect blocks the run, it is reported as a deviation, with its diff and new hash, before any result is read.

## Data (exported on or after 2026-12-24T00:00Z)
- One SELECT: `SELECT minute_ms, o, h, l, c FROM ledger_bars_1m WHERE minute_ms >= 1795651200000 AND minute_ms < 1798070400000 ORDER BY minute_ms`.
  - The range is 2026-11-26T00:00Z to 2026-12-24T00:00Z.
  - The 7 days before the window are warm-up only: the 160-bar windows on 5m, the 60-bar pattern windows, and the 160 1H bars of the trend.
  - Rows are saved with truncate:false to a scratch file. The script records the export's sha256.
- Charts: 5m, 15m and 1H, all aggregated from complete 1m buckets of this export.
  - This is a stated difference from HMTF, where 15m and 1H came from the feed.
- Events: 5m harmonic events whose event bar closes after 2026-12-03T05:00Z, and whose outcome window ends at or before the last 1m bar's close.
  - Only bars inside the held-out window are used for outcomes. Bars before it are warm-up only.

## Code
cp-fwd.mjs is a self-contained script. It copies HMTF's helpers, the outcome rules and the CP5 definitions without changing their logic.

At run time it extracts src at origin/main b9178b52491fe1ac7bc27a7609980d55d9f1213e with `git archive`, and refuses to run unless these sha256 match:
- harmonic-patterns.mjs dab5258b…
- harmonic-targets.mjs 9b6f6854…
- chart-patterns.mjs e2670d42…
- quant-cost-model.mjs 2b34f253…
- ict-setup.mjs c3745b42…
- smc-structure.mjs 45883daa…

The bootstrap seed is 20261224.

A smoke mode (env CPFWD_SMOKE=1) runs the same code on the pre-cutoff export (the HMTF bars1m file). It does this only to show the script works; it uses no held-out bar. It writes result-cp-fwd-SMOKE.json and is never the result.

## Definitions (identical to HMTF, HMTF-CP and HMTF-CP5)
Events:
- An event is a pattern identity's first D_IN_PRZ or REVERSAL_CONFIRMED bar, from detectHarmonicPatterns on the newest 160 closed 5m bars.
- Entry: the event bar's close.
- Stop: the invalidation level, hit by a 1m touch. If a target and the stop are hit on the same 1m bar, the stop counts.
- Window: k × 20 five-minute bars. A trade still open at the window's end is marked to market.
- Net R: applyExecutionCosts with DEFAULT_REALISTIC_COST_MODEL and 0.01 lots.

Targets:
- T1 and T2: the 0.382 and 0.618 retracements of A-D (C-D for c_beyond_a profiles).
- CP target: the nearest measured target ahead of the entry, among chart patterns in the harmonic's direction.
  - Patterns come from detectPatterns (defaults, events: []) on the last 60 closed bars of 5m and of 15m.
  - "In the harmonic's direction" means confirmed with that direction (not busted), or forming with a target on that side.

Other definitions:
- tol: 0.25 × ATR(1H), the 14-bar mean true range of 1H.
- C: a pattern not in the harmonic's direction whose measured target on its own side lies in the PRZ ± tol.
- Trend class: HMTF-TREND's rule, trendOf verbatim plus htfBiasOf over 15m and 1H, read at the event bar's close.

## Primary hypothesis (one test)
- H1: on 5m, the CP target as take-profit beats T2.
  - The statistic is the paired difference in net R, (CP − T2), averaged over the events where both are scored.
  - Test: one-sided. Day-block bootstrap, 2000 resamples, seed 20261224. α = 0.05; the one-sided lower bound is the 5th percentile.
- Minimum n: 100 paired events. The expected n is about 150–250, from CP5's rate of about 15 a day.
- Rule:
  - INSUFFICIENT if n < 100.
  - PASS if n ≥ 100, the mean difference is > 0, and the 5th percentile of the bootstrap mean is > 0.
  - Otherwise FAIL.
  - There is no extension, no second look and no re-run with other parameters.
- Always reported with H1, because the tail is heavy:
  - the median difference;
  - the CP hit rate;
  - the share of the total CP net R that comes from the 5 largest CP outcomes;
  - the result with those 5 events removed (descriptive).

## Secondary (Holm over 2, two-sided 95% day-block CI; reported as supported / not supported / insufficient at n < 30 in any group)
- S1: CP − T1, paired net R, on 5m.
- S2: C − not-C, on net R to T1, on 5m.
- Supported means the CI excludes 0 and the Holm-adjusted p < 0.05.

## Descriptive
- The with-trend subset, for H1, S1 and S2: n, means, hit rates.
- Position counts: whether the CP target lies before T1, between T1 and T2, or beyond T2.
- Events per day.
