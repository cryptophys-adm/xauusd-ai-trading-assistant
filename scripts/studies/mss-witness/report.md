# MSS witness weight study (mss-witness-study-v1, 2026-12-03)

The owner asked for the MSS witness's weights to be computed from data, not chosen. This study fits them.

- Script: `mss-study.mjs`. Result: `mss-study.json`, which also holds every table below.
- The report is price-free: counts, rates, R and weights only.

Hashes (frozen in `src/mss-witness.mjs` `MSS_STUDY` and checked by test MW-2):

- data sha256 `a7e81aaa738a494b9448129e33621d4259b8b256cc7f1f13eae30525ad1b0993`
- script sha256 `681a6229074c9ce2dd7b7a75ea5a9b1082738309940f2b25ee101b0ffaadf3f9`
- result sha256 `b6210d7abaf1f9a9b86a4a179e53e05bbee86030e89b3f25cf982f01c9910684`

## Verdict

**MSS adds nothing significant. The fitted witness weight is 0. That is the fit, not a placeholder.**

- **Witness weight.** No arm from 0.02 to 0.28 beat the control on train. The Holm-adjusted p is 1 for every arm, and no arm's test bootstrap CI excludes 0.
- **Horizon weights and tier factor.** These were fitted on train and do not carry to test. The calibration slope on test is 0, and the test Brier score and log-loss are no better than the base rate.
- **Re-fit trigger.** Re-run the study when at least 200 non-scalp decisions are scorable, or after 60 more trading days.

## Data

| Item | Value |
|---|---|
| Decisions | 1,565 engine decisions with a scorable 15m outcome, 2026-11-09 to 2026-12-03 |
| Split | Chronological 70/30 at 2026-11-25 13:00Z: train 1,095, test 470 (8 day blocks) |
| Modes | scalp 1,391, intraday 132, swing 33, range 9 |

- **Modes.** Non-scalp modes are too thin to fit or test on their own. Test has 28 intraday decisions and none for swing or range.
- **Bars.** The feed's closed 15m/1H/4H/1D bars are used as first seen closed in the hourly captures, so there is no lookahead.
  - 5m bars come from the 1m ledger and start 2026-11-17.
  - The readings come from the live reader, `mssChartReading` (prefix test MW-4).
- **Labels:**
  - forward direction by `scoreStance` at 4, 8 and 16 bars (the 0.5 × ATR first touch);
  - the decision's own engine:15 outcome;
  - plan R from the canonical `e0@s1`.

## Per chart

The freshness cap is fitted on train. The hit rate is the MSS side against the forward direction at the scalp horizon. The CI uses day blocks.

| chart | cap (bars) | train n | train hit | test n | test hit | test 95% CI | test with-trend (n) | test counter-trend (n) |
|---|---|---|---|---|---|---|---|---|
| 5m | 4 | 207 | 0.478 | 211 | 0.550 | 0.526–0.589 | 0.458 (24) | 0.581 (31) |
| 15m | 24 | 1002 | 0.509 | 421 | 0.482 | 0.400–0.543 | 0.302 (63) | 0.481 (54) |
| 1H | 32 | 1003 | 0.534 | 421 | 0.477 | 0.439–0.531 | 0.333 (42) | 0.560 (75) |
| 4H | 2 | 297 | 0.539 | 178 | 0.399 | 0.321–0.510 | 0.372 (43) | — |
| 1D | 8 | 1003 | 0.532 | 167 | 0.413 | 0.359–0.431 | 0.402 (117) | — |

- **Edges flip sign between train and test.** The up-move base rate moved from 0.43 on train to 0.565 on test.
- **5m** was negative on train and positive on test, over only 8 test days.
- **The with/counter-trend split** shows no positive result that holds in both halves.

## Horizon weights and tier factor (fitted together on train)

The search was a 0.1 simplex grid over the five charts × internal tier factors {0.2, 0.4, 0.6, 0.8, 1}. It minimises the Brier score of p(up) = 0.5 + a × lean.

- **Result:** 1H 0.3, 1D 0.7; 5m, 15m and 4H 0. Swing tier 1, internal tier **0.2** (the grid floor).

| | slope a | Brier | base Brier | log-loss | base log-loss |
|---|---|---|---|---|---|
| Train | 0.102 | 0.246 | 0.245 | 0.684 | 0.683 |
| Test | 0 | 0.250 | 0.246 | 0.693 | 0.685 |

- This is the train argmin, not a validated edge.
- One set covers every mode, because the samples are too small to fit modes separately.

## Witness weight (the witness tuner's estimator)

How each arm was scored:

- `replayDecision` replays each decision with its recorded witnesses at their recorded weights.
- MSS is added at weight w, outside the tuner; the other witnesses are scaled by 1 − w.
- `scoreStance` scores the outcomes. `pairedTally` and `holmAdjust` compare each arm to the no-MSS control.
- The discovery minimum is 200 on train. Test is the holdout.

Control accuracy is 0.483 on train and 0.392 on test.

| w | changed (train/test) | train acc | Holm p | test acc | test Δ acc 95% CI | passes |
|---|---|---|---|---|---|---|
| 0.02 | 7 / 6 | 0.484 | 1 | 0.392 | 0.000 – 0.000 | no |
| 0.05 | 18 / 11 | 0.482 | 1 | 0.399 | 0.000 – 0.020 | no |
| 0.10 | 29 / 15 | 0.484 | 1 | 0.405 | 0.000 – 0.032 | no |
| 0.15 | 49 / 22 | 0.481 | 1 | 0.403 | −0.004 – 0.030 | no |
| 0.20 | 62 / 35 | 0.481 | 1 | 0.403 | −0.004 – 0.032 | no |
| 0.25 | 68 / 45 | 0.481 | 1 | 0.409 | −0.004 – 0.047 | no |
| 0.28 | 69 / 47 | 0.480 | 1 | 0.414 | −0.004 – 0.059 | no |

- The earlier hand-picked 0.25 is not supported.
- **Per mode, test, best train arm (w 0.02):**
  - scalp: 442 decisions, 2 vs 2 changed outcomes, accuracy 0.381 in both arms;
  - intraday: 28 decisions, insufficient;
  - swing and range: no test decisions.

## The decision's own outcome and plan R

Groups use the MSS lean: aligned or against when |lean| ≥ 0.15.

**Own outcome, hit rate of BUY/SELL decisions:**

| | aligned | against |
|---|---|---|
| Train | 0.580 (n 207) | 0.422 (n 64) |
| Test | 0.333 (n 84) | 0.526 (n 19) |

The sign flips between train and test.

**Plan mean R (`e0@s1`):**

| | aligned | against |
|---|---|---|
| Train | +0.196 (n 763) | +0.499 (n 87) |
| Test | −0.247 (n 557) | +0.020 (n 168) |
| Test, live plans only | −0.256 (n 136) | −0.110 (n 31) |

Aligned plans are never better.

## Counterfactual on test

- **At the fitted weight 0:** no decision changes.
- **Best train arm (0.02), for reference:** 6 of 470 decisions change (4 to SELL, 2 to WAIT). Their 1:1 R is 0 with the witness and 0 without.

## MSS after a liquidity sweep (the ICT premise; requested as context)

This is an event study over every closed 15m bar, using prefix bars only, SMC_V1 and `liquiditySweeps`.

- **Event:** an MSS that breaks on that bar.
- **Classes:**
  - **after sweep, reversal side:** a sweep in the last 12 bars, and the MSS is on the sweep's reversal side;
  - **after sweep, continuation side:** a sweep in the last 12 bars, and the MSS is against it;
  - **no sweep:** no sweep in the last 12 bars.
- **Follow rate:** the share of labelled events whose forward direction is the MSS's side.

| class | events | follow rate h4 / h8 / h16 (n) |
|---|---|---|
| after sweep, reversal side | 14 | 0.455 (11) / 0.417 (12) / 0.417 (12) |
| after sweep, continuation side | 35 | 0.500 (28) / 0.500 (28) / 0.481 (27) |
| no sweep | 134 | 0.530 (115) / 0.535 (114) / 0.532 (111) |

- An MSS after a sweep did not reverse the sweep's move more often than chance. It followed through less often than an MSS with no sweep, but the sample is thin and no rate is significant.
- This agrees with the liquidity lens's floor (a 22% sweep hit share) in direction, not in strength.

## SMC_CONFIRM_MODE on window (labelled comparison, not a fit)

The window runs from 2026-12-02 20:18Z to 2026-12-03 03:49Z and contains 21 decisions.

| | 5m | 15m | 1H |
|---|---|---|---|
| Hit rate in the window | 0.80 (n 10) | 0.31 (n 16) | 0.38 (n 16) |
| Hit rate, rest of test | 0.54 | 0.49 | 0.48 |

- **4H and 1D** had no fresh reading in the window.
- **The best train arm** changed nothing in the window: accuracy 0.286 in both arms.
- **Sweep→MSS events** in the window: none.
- **Caveat:** 21 decisions is too few to conclude anything. The window is reported as context only.

## Consequence for the code

- `MSS_WITNESS_WEIGHT` is frozen at the fitted value **0**. The caps, the horizon weights and the tier factor are frozen as fitted, all with this study's id and hashes.
- With weight 0, MSS_WITNESS_MODE `on` cannot move a decision. `record` (the default) keeps the readings and the counterfactual for the re-fit.
