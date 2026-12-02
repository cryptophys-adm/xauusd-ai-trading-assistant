# Report: the AMD × SMC cells re-tested under SMC_TOOLKIT (2026-12-02)

The pre-registration is `smc-toolkit-retest-prereg.md` (commit 732ad5b, before any run). Same data, windows, harness,
selection and corrected bar as #786/#790. Read-only; no live change.

## Verdict

**No Toolkit cell reaches `promote_candidate`.** The V1 results stand as measured, and the only V1 `promote_candidate`
(D1, internal k 2) does not carry over to internal k 5.

- **H-TK1 (P/E/D from the Toolkit's 50-bar trailing leg):** C, A2, L and D2 keep their V1 verdicts (`insufficient_n`
  or `hold`). Some cells move in sign, none clears the bar.
- **H-TK2 (D1 with internal k 5):** `hold`. It fails condition 3 (2 of 5 folds positive). Its OOS net is +5.41 R vs
  the baseline's +1.96 R on 5 kept trades; V1's D1 is +11.46 R on 11.

## How it was run

- `--profile toolkit_ped`: the Toolkit's P/E/D (`premiumDiscount(bars, SMC_TOOLKIT)`, newest 500 bars, band 0.05) with
  V1's 5m tiers. This is H-TK1 exactly: C, A2, L, D2 and the buckets change only their location reading.
- `--profile toolkit`: the same P/E/D, and the 5m internal tier with k 5. D1 from this run is H-TK2.
- Checks: with no flag the study is byte for byte the V1 run (test AMDS-PROFILE, and the real-data report JSON is
  identical but for timestamps). The SMC cells of the two Toolkit runs are identical; D1 under `toolkit_ped` equals V1's.
  The no-lookahead check passes in both runs.
- **One deviation, stated:** the `toolkit_ped` profile was added after the first `toolkit` run. That run gave D2 both
  changes at once (Toolkit P/E/D and k 5); the pre-registration tests D2 under the Toolkit P/E/D alone. D2 below is
  from `toolkit_ped`. The `toolkit` run's D2 (both changes) is also `hold` on both ranges.
- **Not done as written:** the pre-registration says DSR on the V1 and Toolkit trials together. Since no Toolkit cell
  passes the bar, a joint DSR can only lower significance; it was not recomputed. V1's D1 DSR is unchanged.

## Cells, V1 beside the Toolkit

OOS net is R after the realistic costs; "failed" lists the bar's conditions that fail (1 OOS net and expectancy,
2 at 1.5× cost, 3 folds, 4 PBO, 5 sample floor, 6 no lookahead).

| Cell | V1 verdict (config, failed) | V1 OOS n / net R | Toolkit verdict (config, failed) | Toolkit OOS n / net R |
|---|---|---|---|---|
| C m15 zone | insufficient_n (n4/floor15; 1, 2, 3, 5) | 3 / −3.09 | insufficient_n (n4/draw; 1, 2, 3, 5) | 5 / −0.28 |
| C m15 mid | insufficient_n (n4/floor15; 1, 2, 3, 5) | 3 / −3.09 | insufficient_n (n4/draw; 1, 2, 3, 5) | 5 / −0.28 |
| C h1 zone | insufficient_n (n8/draw; 1, 2, 3, 4, 5) | 6 / −1.38 | insufficient_n (n4/draw; 1, 2, 3, 5) | 6 / −1.36 |
| C h1 mid | insufficient_n (n8/draw; 1, 2, 3, 5) | 6 / −1.38 | insufficient_n (n4/draw; 1, 2, 3, 5) | 6 / −1.36 |
| A2 m15 | hold (s0.8/f8; 1, 2, 3) | 32 / −3.22 | hold (s0.8/f8; 1, 2, 3) | 32 / −4.45 |
| A2 h1 | hold (s0.8/f8; 1, 2, 3) | 31 / −3.95 | hold (s0.8/f8; 1, 2, 3) | 26 / −0.26 |
| L m15 | hold (1, 2, 3, 4) | 26 / −2.04 | hold (1, 2, 3, 4) | 12 / −2.71 |
| L h1 | hold (1, 2, 3, 4) | 13 / −2.06 | hold (1, 2, 3, 4) | 10 / +0.85 |
| D2 m15 | hold (n3/swing; 1, 2, 3) | 2 / +0.54 | hold (n3/swing; 3, 4) | 2 / +2.79 |
| D2 h1 | hold (n3/swing; 1, 3, 4) | 1 / +1.74 | hold (n6/internal; 1, 3, 4) | 3 / +1.60 |
| D1 (H-TK2: internal k 5) | promote_candidate (n3/internal; none) | 11 / +11.46 | hold (n3/internal; 3) | 5 / +5.41 |

The baseline's OOS net is +1.96 R in every row (the same decisions and window).

- **D1 at k 5, folds:** −1.69, −6.33, +2.08, −3.03, +4.41 (V1: +0.04, −8.06, +2.52, +0.25, +7.18). PBO 0.5 in both.
- **L h1** turns positive OOS (+0.85 R on 10) but stays below the baseline and fails folds and PBO: a guard that blocks
  decisions in the wrong half still costs more than it saves.
- **D2** has 1 to 3 OOS trades under either profile: no reading either way.

## The decision buckets (all non-WAIT decisions; count, net R per decision; OOS count, OOS R per decision)

| Range | Location vs the side | V1 | Toolkit |
|---|---|---|---|
| 15m | with (buy in discount / sell in premium) | 146, +0.03; OOS 51, −0.01 | 59, +0.21; OOS 36, +0.10 |
| 15m | against | 395, +0.42; OOS 93, +0.09 | 495, +0.34; OOS 112, +0.09 |
| 15m | equilibrium | 22, +0.35; OOS 7, +0.19 | 9, −0.14; OOS 3, −1.07 |
| 1H | with | 66, +0.31; OOS 23, +0.12 | 101, +0.47; OOS 37, −0.19 |
| 1H | against | 478, +0.33; OOS 124, +0.06 | 459, +0.27; OOS 114, +0.15 |
| 1H | equilibrium | 19, +0.04; OOS 4, +0.02 | 3, +2.33; OOS 0 |

- The Toolkit's longer leg puts more decisions "against" on 15m (495 vs 395) and fewer in equilibrium (the band is the
  same 5% of a wider range).
- On 15m the "with" bucket improves in-sample (+0.21 vs +0.03 R) and out-of-sample (+0.10 vs −0.01 R), on fewer
  decisions. On 1H its OOS turns negative (−0.19 R on 37). Neither profile shows "with" beating "against" in both
  samples on both ranges: the location reading does not separate good decisions from bad ones in this month.

## Reading

The owner's Toolkit anchoring does not rescue the P/E/D guards: they stay below the baseline, as under V1. The 5m
confirmation's edge depends on the internal tier's k: at k 2 it passes the bar on this window, at k 5 it fails the fold
condition with half the kept trades. `SMC_CONFIRM_MODE` keeps V1's k 2 pinned (`SMC_CONFIRM_TIER_K`); nothing here argues
for changing it, and its live record mode is where more evidence should come from.
