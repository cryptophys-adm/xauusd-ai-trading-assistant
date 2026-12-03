# MSS witness weight study (mss-witness-study-v1, 2026-12-03)

The owner asked for the MSS witness's weights to be computed from data, not chosen. This study fits them.
The result is in `mss-study.json`, produced by `mss-study.mjs`. The report is price-free: it holds counts, rates, R and weights only.

- data sha256 `a7e81aaa738a494b9448129e33621d4259b8b256cc7f1f13eae30525ad1b0993`
- script sha256 `6bf4af52f2357b6e110bc71b4a4156112f3a07f328be3ec0a10dd534ff4e8cca`
- result sha256 `c32759e66d3c12e321e811c0b70d9303c3c87106bda950a0ccd1608570fa3de9`

## Verdict

**MSS adds nothing significant. The fitted witness weight is 0.**

- No arm from 0.02 to 0.28 beat the control on train. Every Holm-adjusted p-value is 1.
- No arm's test bootstrap CI excludes 0.
- The timeframe weights fitted on train do not carry to test. The calibration slope on test is 0, and the test Brier score and log-loss are no better than the base rate.

## Data

- **Decisions:** 1,565 engine decisions with a scorable 15m outcome, from 2026-11-09 to 2026-12-03.
- **Split:** chronological 70/30 at 2026-11-25 13:00Z. Train 1,095, test 470.
- **Modes:** scalp 1,391, intraday 132, swing 33, range 9.
  - Intraday, swing and range are too thin to fit or test separately. Test has 28 intraday decisions and 0 swing or range.
- **Bars:** the feed's closed 15m/1H/4H/1D bars, each as first seen closed in the hourly captures, so there is no lookahead.
  - 5m bars come from the 1m ledger and exist only from 2026-11-17.
  - The readings come from the live reader `mssChartReading`, which is prefix-tested in MW-4.
- **Labels:**
  - forward direction by `scoreStance` at 4, 8 and 16 15m bars (0.5 × ATR first touch);
  - the decision's own engine:15 outcome;
  - plan R from the canonical variant `e0@s1`.

## Per chart (freshness cap fitted on train; hit rate of the MSS side vs forward direction, scalp horizon)

| chart | cap (bars) | train n | train hit | test n | test hit | test 95% CI (day blocks) |
|---|---|---|---|---|---|---|
| 5m | 4 | 207 | 0.478 | 211 | 0.550 | 0.526–0.589 |
| 15m | 24 | 1002 | 0.509 | 421 | 0.482 | 0.400–0.543 |
| 1H | 32 | 1003 | 0.534 | 421 | 0.477 | 0.439–0.531 |
| 4H | 2 | 297 | 0.539 | 178 | 0.399 | 0.321–0.510 |
| 1D | 8 | 1003 | 0.532 | 167 | 0.413 | 0.359–0.431 |

What the table shows:

- **Edges flip between train and test.**
  - 1H and 1D were mildly positive on train (z ≈ 2), but on test they sit at or below a coin flip. 4H and 1D are anti-predictive on test.
  - 5m was negative on train and positive on test. Its CI on test excludes 0.5, but that rests on only 8 test days, and the train sign was opposite.
- **Intraday and swing horizons** give the same picture.
- **Base rate.** The up-move base rate moved from 0.43 on train to 0.565 on test, so the regime changed across the split.
- **With and against the 4H/1D trend (test):**
  - Readings with the trend hit worse: 15m 0.302 (n 63), 1H 0.333 (n 42).
  - Readings against the trend: 15m 0.481 (n 54), 1H 0.560 (n 75).
  - No positive split survives on both halves.

## Timeframe weights (train only)

- **Method:** a 0.1 grid over the simplex, minimising the Brier score of p(up) = 0.5 + a × lean.
- **Result:** 5m 0, 15m 0, 1H 0.3, 4H 0.1, 1D 0.6.
- **Fit:**

  | | slope a | Brier | base Brier | log-loss | base log-loss |
  |---|---|---|---|---|---|
  | Train | 0.086 | 0.247 | 0.245 | 0.687 | 0.683 |
  | Test | 0 | 0.250 | 0.246 | 0.693 | 0.685 |

- The fit does not beat the base rate in- or out-of-sample. These weights are the train argmin, not a validated edge.
- One set was fitted at the scalp horizon. Per-mode sets were not fitted because the samples are too small.

## Witness weight (the witness tuner's estimator)

- Each decision was replayed by `replayDecision`:
  - the recorded witnesses keep their recorded weights;
  - MSS is added at w, outside the tuner, and the others are scaled by 1 − w;
  - outcomes are scored by `scoreStance`.
- Arms were compared with the control (no MSS) using `pairedTally` and `holmAdjust`. The discovery minimum was 200 decisions (train), and the newest 30% (test) was the holdout.
- Control accuracy: train 0.483, test 0.392.

| w | changed (train/test) | train acc | Holm p | test acc | test Δ acc 95% CI | passes |
|---|---|---|---|---|---|---|
| 0.02 | 7 / 9 | 0.484 | 1 | 0.388 | −0.008 – 0.000 | no |
| 0.05 | 18 / 14 | 0.482 | 1 | 0.394 | −0.008 – 0.019 | no |
| 0.10 | 30 / 20 | 0.485 | 1 | 0.401 | −0.008 – 0.031 | no |
| 0.15 | 51 / 30 | 0.479 | 1 | 0.405 | −0.004 – 0.035 | no |
| 0.20 | 64 / 46 | 0.479 | 1 | 0.407 | −0.004 – 0.043 | no |
| 0.25 | 78 / 61 | 0.472 | 1 | 0.407 | −0.013 – 0.054 | no |
| 0.28 | 82 / 65 | 0.470 | 1 | 0.409 | −0.017 – 0.066 | no |

- On train, every arm from 0.15 upward is worse than the control.
- On test, every arm except 0.02 is slightly better, but every CI includes 0. The test set spans 8 day blocks.
- The previously proposed 0.25 is not supported.

## The decision's own outcome and plan R (MSS lean |lean| ≥ 0.15)

**The decision's own outcome (BUY and SELL decisions):**

| | aligned with MSS | against MSS |
|---|---|---|
| Train hit rate | 0.616 (n 190) | 0.473 (n 110) |
| Test hit rate | 0.386 (n 101) | 0.469 (n 32) |

The sign flips between train and test.

**Plan mean R (`e0@s1`):**

| | aligned with MSS | against MSS |
|---|---|---|
| Train, all plans | +0.150 (n 632) | +0.267 (n 157) |
| Test, all plans | −0.197 (n 681) | −0.090 (n 278) |
| Test, live plans | −0.199 (n 164) | −0.190 (n 54) |

Aligned plans are no better than plans against MSS on either half.

## Counterfactual on test

- **At the fitted weight 0:** no decision changes.
- **For reference, the best train arm (w 0.10):**
  - 20 of 470 decisions change: 4 to BUY, 14 to SELL, 2 to WAIT.
  - Their 1:1 R sum is +2 with MSS and −5 without, so Δ +7 R over 20 decisions.
  - This arm failed discovery on train (Holm p 1), so the Δ is not evidence.

## Consequence for the code

- `MSS_WITNESS_WEIGHT` is frozen at the fitted value **0**, with this study's id and hashes.
- With weight 0, MSS_WITNESS_MODE `on` cannot move a decision. `record` keeps logging the readings and the counterfactual, so a later re-fit on more data, especially non-scalp modes, can revisit this.
- The timeframe weights and freshness caps are frozen as fitted (train), labelled unvalidated.
