# Pre-registration: the AMD × SMC cells re-tested under SMC_TOOLKIT (2026-12-02)

Written and committed before any run of this re-test. Results go in `smc-toolkit-retest-report.md`, in a later commit on
the same PR. Nothing here changes live behaviour.

## Why

The P/E/D cells of the AMD structure study (#786, #790) were measured on the SMC_V1 profile: the swing range from the
last 5-bar swing pivots (`swingK` 5) over the newest 160 closed bars. The owner reads premium/discount from the Price
Action Toolkit's anchoring, now the `SMC_TOOLKIT` profile on main: a trailing swing leg (a high or low unbeaten for 50 bars
on each side, `swingLookback` 50), internal k 5, up to 500 analysis bars. That is a different hypothesis, so it is
re-tested as its own study. The V1 results stay as they are: `STUDY_SMC` keeps them pinned.

## Hypotheses (fixed now)

- **H-TK1, P/E/D under the Toolkit.** Rules C (zone and mid), A2 and L on the 15m and 1H ranges, D2 (15m and 1H), and the
  P/EQ/D × AMD bucket tables, with `premiumDiscount(bars, SMC_TOOLKIT)` over the newest 500 closed bars of each chart in
  place of the V1 range. The equilibrium band stays 0.05 (SMC_TOOLKIT inherits V1's `pedBand`).
- **H-TK2, D1 with internal k 5.** Rule D1 (a 5m BOS or CHoCH in the decision's direction within N 5m bars of its close)
  with the internal tier's pivot k 5 in place of 2. The swing tier stays k 5. The same N grid (3, 6, 12) × tier.

## What stays the same

- Data: the same dumps as #786/#790 (KV 15m/1h/4h/5m series and D1 `engine_decisions`, read-only), the same window.
- Harness: `scripts/studies/amd/amd-structure-replay.mjs` unchanged except for the profile switch (`--profile toolkit`).
  With no flag the study is byte for byte the V1 run (a test pins this).
- Windows: 60/40 IS/OOS by time; anchored purged walk-forward, 5 folds, 1-day embargo.
- Selection: each rule's config chosen in-sample only, on the same grids.
- Cost model: `DEFAULT_REALISTIC_COST_MODEL`, stress 1×/1.5×/2×.
- Validator: `quant_validator.py --experiment` (DSR, PBO, bootstrap).

## The bar (the corrected PROMOTE_BAR of #786, unchanged)

A config is `promote_candidate` only if all six hold, and it has at least 20 OOS events:

1. OOS net R above the baseline's, and the rule's own OOS expectancy > 0 (additive rules C, D3: judged on baseline ∪
   rule, with the rule's own expectancy > 0).
2. The same at 1.5× costs.
3. At least 3 of 5 walk-forward folds with a positive delta.
4. PBO < 0.5.
5. The sample floor (`sample_adequacy`: not `insufficient_n`).
6. No lookahead (the prefix check passes).

Fewer than 20 OOS events: `insufficient_n` whatever else holds.

## How results will be read

- Each cell is reported beside its V1 result. A verdict that changes between V1 and the Toolkit is reported as a
  difference of anchoring, not as a finding by itself.
- Trials: H-TK1 and H-TK2 add their grids to the study's trial count; DSR is computed on the total, V1 and Toolkit
  together.
- A `promote_candidate` here changes nothing live. Any wiring would be a separate PR behind a mode flag.
- If the Toolkit run cannot be computed for a cell (too few bars for a 50-bar leg), the cell is reported as `n/a` with
  the reason, not dropped.
