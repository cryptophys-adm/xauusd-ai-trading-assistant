# AMD structure replay: report (2026-12-02)

Owner, 2026-12-02: "tanpa menunggu shadow, lakukan compute replay backtest AMD structure dari data history". The question is whether the Decision Engine should weigh the AMD structure reading (state and direction, as the Nexus AMD panel shows it) instead of waiting for the `amd_distribution` setup agent. This is an offline, read-only study. Nothing live changes.

## Summary

- **Source and window.** The KV 15m series (2000 closed bars, 2026-11-02 to 2026-12-02), plus 1H for the 1H ATR and 4H for the HTF bias. These are the longest clean 15m bars available: `corpus_bars` M1 starts on 11-18 (executor) or 11-27 (feed). The series has used the MT5 feed fallback since 2026-11-30. The engine decisions come from D1 `engine_decisions` (1591 rows from 11-09, 604 non-WAIT).
- **Replay fidelity.** On the 70 bars where the engine recorded its AMD reading (from 12-01), the point-in-time replay matches that reading's state and direction on 70 of 70. Lens B and GMI corroboration can't be rebuilt from bars, so they're null. The HTF bias is a proxy built from 1H/4H bars; it agrees with the recorded strategy direction on 75% of decision bars. The no-lookahead check passed.
- **The 12-01 bearish episode.** The replay reads bearish MANIPULATION from 10:00Z and DISTRIBUTION with a confirmed MSS from 13:30Z. The `amd_distribution` setups opened 5 to 21 bars after that DISTRIBUTION bar (15:45Z is 9 bars late, 17:15Z is 15 bars late), and 19 to 35 bars after the MANIPULATION bar. The structure does read earlier.
- **Rule A (conflict guard): the data does not support it.** In-sample, all 9 grid configurations lower net R (by 3.0 to 6.8 R). The default (score ≥ 0.7, MSS ≤ 16 bars) would block 50 of the 604 decisions. Taken one by one, those 50 decisions closed 46 trades that won 65% of the time at +0.47 R each (+21.6 R in total): the engine's plans against a fresh structure were mostly winners. The configuration chosen on in-sample data (s0.8/f8) blocks only 4 out-of-sample decisions and changes nothing out-of-sample. Out-of-sample changes across the grid range from −1.9 to +2.0 R. Verdict: **insufficient_n**. There are too few blocked out-of-sample decisions to decide, and the evidence we do have leans against the guard.
- **Rule B (early entry): too few trades to decide.** 69 structure signals produced 21 closed trades after the one-per-side rule. In-sample: +0.37 R on 14 trades. Out-of-sample: −0.11 R on 7. The validator fails it on every sample gate (DSR ≈ 0). Verdict: **insufficient_n**.
- **A+B combined: insufficient_n.** Out-of-sample net R is +1.22 against the baseline's +1.96 on the same window. PBO is 0.25 and DSR is 0.
- **Baseline.** The engine's own plans, simulated with the ledger's rules and realistic costs: 128 trades, +0.16 R per trade, PF 1.36. The out-of-sample part is +0.05 R per trade on 42 trades.
- **AMD × SMC premium/discount (scope addition: "prioritas juga pengerjaan SMC…").** `premiumDiscount` is read point-in-time on two ranges, the 15m swing range (k=5) and the 1H swing range, each over the newest 160 closed bars. On this window the location **did not add an edge on top of AMD**:
  - **C** (B's entry only where the location agrees): out-of-sample expectancy is 0.37 R per trade worse than B on the 15m range and 0.12 R worse on the 1H range. That is 3 and 6 out-of-sample trades, so n is far too small to decide.
  - **A2** (A, plus a block on buying in premium or selling in discount while AMD is against the trade): out-of-sample, 5.2 R worse than A on the 15m range and 5.9 R worse on the 1H range. Taken on their own, the decisions it blocks returned +0.20 and +0.30 R per trade (146 and 174 trades).
  - **L** (block on location alone): 412 of the 604 decisions (15m range) buy in premium or sell in discount, and on their own they returned +0.42 R per trade over 395 trades (+164 R). This is the clearest result: n is large, and blocking on location alone would have removed most of the engine's winners. It holds for one month that was mostly a downtrend, where selling in discount was trend-following, so the result depends on the regime.
  - **Equilibrium band (5%):** 14 decisions and 1 to 2 B entries; too small to read.
- **HTF split** (the panel's case today, AMD bullish while the HTF bias is bearish). B entries against the rebuilt HTF bias: 8 trades at −0.35 R per trade. With the HTF bias neutral: +0.44 R per trade (6 trades). With it agreeing: +0.66 R per trade (7 trades). For C on the 15m range, the 4 trades against the HTF bias all lost. That points toward skipping the conflict case, but n is 4 to 8 per cell, too small to decide.
- **Recommendation.** Make no live change to the Decision Engine on this evidence. The structure leads the setup agent by hours, but on 23 days of decisions neither using it as a veto nor as an early entry beats the engine. Do not gate on premium/discount location either. Re-run this script once the history holds about 100 or more early-entry events and spans a range or uptrend regime. Until then, AMD and P/E/D are context for the rooms, not gates. If something has to change sooner, the HTF-conflict skip for AMD entries is the one cell worth a shadow record.

The tables below are generated by `node scripts/studies/amd/amd-structure-replay.mjs --series <saved KV dump> --decisions <saved D1 dump> --md <file>`. They hold counts, R statistics, times and verdicts only.

---

Generated 2026-12-02T05:47:00.000Z from KV 15m/1h/4h series + D1 engine_decisions (read-only). Read-only; no live change.

## Data

- 15m: 2000 closed bars, 2026-11-02T07:00:00.000Z to 2026-12-02T05:45:00.000Z (2 holes outside the market's pauses).
- 1H: 1000 bars from 2026-10-01T12:00:00.000Z (1H ATR); 4H: 500 bars from 2026-08-06T17:00:00.000Z (HTF bias).
- 1961 point-in-time readings. No lookahead: passed (10 checkpoints, 0 mismatches).
- Engine decisions: 1591 (604 non-WAIT, 604 valid plans). Decision window 2026-11-09T13:30:00.000Z to 2026-12-02T05:45:00.000Z; IS/OOS cut 2026-11-23T04:03:00.000Z (60/40 by time).
- Not rebuilt: lens B sweep and GMI absorption (null; the corroboration pillar holds the bias part only). HTF bias rebuilt from 1H/4H bars; it agrees with the recorded strategy direction on 0.748 of 1516 decision bars.
- Replay vs the AMD reading the engine recorded (from 2026-12-01): state 1, direction 1 on 70 bars.
- Engine plans against a DISTRIBUTION reading (any score): 76 (71 SELL, 5 BUY; 76 with score >= 0.6). By day: 2026-11-10 3, 2026-11-12 21, 2026-11-16 4, 2026-11-17 10, 2026-11-18 6, 2026-11-19 4, 2026-11-22 1, 2026-11-23 5, 2026-11-24 5, 2026-11-25 2, 2026-11-26 3, 2026-12-01 10, 2026-12-02 2.

## Results (net R after the realistic cost model)

| Set | n | win | exp R | PF | max DD R | net R |
|---|---|---|---|---|---|---|
| Baseline, all | 128 | 57% | 0.1593 | 1.3569 | 9.7079 | 20.3858 |
| Baseline, OOS | 42 | 38% | 0.0466 | 1.0722 | 9.7079 | 1.9589 |
| A (s0.8/f8), all | 121 | 56% | 0.1436 | 1.3162 | 9.7079 | 17.3758 |
| A, OOS | 42 | 38% | 0.0466 | 1.0722 | 9.7079 | 1.9589 |
| B (n8/draw), all | 21 | 67% | 0.2118 | 1.6163 | 3.0325 | 4.4487 |
| B, OOS | 7 | 57% | -0.1062 | 0.7595 | 2.5513 | -0.7432 |
| A+B, all | 134 | 56% | 0.1126 | 1.2468 | 10.1952 | 15.092 |
| A+B, OOS | 49 | 41% | 0.0248 | 1.0402 | 10.1952 | 1.2157 |

Cost stress (net R at 1x / 1.5x / 2x): baseline 20.3858 / 18.0821 / 15.7787; A 17.3758 / 15.2633 / 13.1513; B 4.4487 / 4.175 / 3.9015; A+B 15.092 / 12.8177 / 10.5438.

## Rule A: conflict guard

| config | blocked | IS | OOS | IS delta net R | OOS delta net R |
|---|---|---|---|---|---|
| s0.6/f8 | 56 | 37 | 19 | -4.1947 | -0.0994 |
| s0.6/f16 | 72 | 47 | 25 | -6.754 | -1.7662 |
| s0.6/f24 | 76 | 49 | 27 | -6.754 | -1.8534 |
| s0.7/f8 | 43 | 26 | 17 | -4.1947 | -0.0994 |
| s0.7/f16 | 50 | 30 | 20 | -6.754 | 0.9268 |
| s0.7/f24 | 51 | 30 | 21 | -6.754 | 2.0051 |
| s0.8/f8 | 24 | 20 | 4 | -3.01 | 0 |
| s0.8/f16 | 27 | 21 | 6 | -3.5028 | -0.0057 |
| s0.8/f24 | 28 | 21 | 7 | -3.5028 | 1.0726 |

Blocked by the default (s0.7/f16): 50 of 604 decisions; outcomes {"closed_n":46,"target_before_entry_n":2,"unfilled_n":1,"open_n":1}; their closed trades on their own: n 46, win 0.6522, exp 0.4685 R, net 21.5518 R.
Blocked by the chosen (s0.8/f8): 24; closed n 23, exp 0.0414 R, net 0.9521 R.

## Rule B: early entry

| config | signals | in decision window | IS n | IS exp R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|
| n4/draw | 69 | 57 | 14 | 0.3709 | 7 | -0.1062 |
| n4/floor15 | 75 | 61 | 16 | 0.1777 | 8 | -0.0824 |
| n8/draw | 69 | 57 | 14 | 0.3709 | 7 | -0.1062 |
| n8/floor15 | 75 | 61 | 16 | 0.1777 | 9 | -0.1906 |
| n16/draw | 69 | 57 | 15 | 0.2775 | 7 | -0.1062 |
| n16/floor15 | 75 | 61 | 17 | 0.1067 | 9 | -0.1906 |

At B's signal bars (n 69): median score 0.8, bars since MSS 0, bars since displacement 7.

Lead time vs the amd_distribution setups (15m bars by which the most recent same-direction structure read earlier):

| setup side | setup opened | structure DISTRIBUTION | lead | structure MANIPULATION | lead |
|---|---|---|---|---|---|
| SELL | 2026-12-01T14:45:00.000Z | 2026-12-01T13:30:00.000Z | 5 | 2026-12-01T10:00:00.000Z | 19 |
| SELL | 2026-12-01T15:30:00.000Z | 2026-12-01T13:30:00.000Z | 8 | 2026-12-01T10:00:00.000Z | 22 |
| SELL | 2026-12-01T15:45:00.000Z | 2026-12-01T13:30:00.000Z | 9 | 2026-12-01T10:00:00.000Z | 23 |
| SELL | 2026-12-01T17:15:00.000Z | 2026-12-01T13:30:00.000Z | 15 | 2026-12-01T10:00:00.000Z | 29 |
| SELL | 2026-12-01T18:45:00.000Z | 2026-12-01T13:30:00.000Z | 21 | 2026-12-01T10:00:00.000Z | 35 |
| SELL | 2026-12-02T01:30:00.000Z | 2026-12-02T01:30:00.000Z | 0 | 2026-12-02T01:30:00.000Z | 0 |

## AMD x SMC premium / discount

Ranges: 15m swing range (k=5) over the newest 160 closed 15m bars; 1H swing range (k=5) over the newest 160 closed 1H bars; equilibrium band 5% around the middle. Locations are of each plan's entry.

Where the entries sit (agrees = buy in discount / sell in premium):

| range | set | agrees | equilibrium | opposes | no range |
|---|---|---|---|---|---|
| 15m range | B entries | 46 | 8 | 15 | 0 |
| 15m range | engine decisions | 168 | 24 | 412 | 0 |
| 1H range | B entries | 46 | 1 | 22 | 0 |
| 1H range | engine decisions | 74 | 20 | 510 | 0 |

### C: B's entry only where the location agrees (B's frozen config)

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| B (n8/draw), reference | 21 | 67% | 0.2118 | 1.6163 | 3.0325 | 4.4487 | 7 | -0.1062 | -0.7432 |
| C m15 zone (46 signals) | 10 | 50% | 0.1795 | 1.3474 | 2.4364 | 1.7953 | 3 | -0.4778 | -1.4335 |
| C m15 mid (51 signals) | 11 | 55% | 0.1698 | 1.3614 | 2.364 | 1.8677 | 3 | -0.4778 | -1.4335 |
| C h1 zone (46 signals) | 14 | 57% | 0.0991 | 1.2226 | 2.6454 | 1.3872 | 6 | -0.2306 | -1.3837 |
| C h1 mid (47 signals) | 15 | 60% | 0.1058 | 1.2546 | 2.6454 | 1.5867 | 6 | -0.2306 | -1.3837 |

OOS increment over B (expectancy R): m15_zone -0.3716, m15_mid -0.3716, h1_zone -0.1244, h1_mid -0.1244.

### A2: A plus a block on a buy in premium with AMD bearish (sell in discount with AMD bullish); L: location only

| rule | blocked | blocked OOS | IS delta net R | OOS delta net R | OOS increment vs A | blocked, on their own: n / exp R / net R |
|---|---|---|---|---|---|---|
| A2 15m range (s0.8/f8) | 179 | 53 | -3.2591 | -5.175 | -5.175 | 146 / 0.2006 / 29.2818 (location + AMD only) |
| L 15m range | 412 | 104 | -9.0872 | -3.9978 | - | 395 / 0.4164 / 164.4967 |
| A2 1H range (s0.8/f8) | 201 | 70 | -7.2561 | -5.9083 | -5.9083 | 174 / 0.3035 / 52.8133 (location + AMD only) |
| L 1H range | 510 | 147 | -10.3987 | -4.0235 | - | 478 / 0.3251 / 155.4033 |

### Equilibrium (the 5% band) on its own

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| B entries, 15m range | 2 | 100% | 0.2782 | 999 | 0 | 0.5563 | 0 | 0 | 0 |
| decisions, 15m range | 14 | 64% | 0.4059 | 2.0906 | 2.1217 | 5.6827 | 5 | 0.1267 | 0.6335 |
| B entries, 1H range | 1 | 100% | 0.1995 | 999 | 0 | 0.1995 | 0 | 0 | 0 |
| decisions, 1H range | 14 | 57% | 0.176 | 1.3959 | 3.0981 | 2.4639 | 4 | 0.0234 | 0.0937 |

### HTF bias split (rebuilt bias vs the signal's side)

| set | HTF | signals | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | agree | 389 | 83 | 61% | 0.1486 | 1.3726 | 4.1596 | 12.333 | 17 | 0.0494 | 0.8396 |
| baseline | neutral | 210 | 52 | 52% | 0.2394 | 1.4759 | 10.7011 | 12.4478 | 26 | -0.05 | -1.3002 |
| baseline | oppose | 5 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| b | agree | 26 | 7 | 86% | 0.6566 | 5.4426 | 1.0345 | 4.5959 | 0 | 0 | 0 |
| b | neutral | 26 | 6 | 67% | 0.4383 | 2.2868 | 1.403 | 2.6296 | 3 | 0.0798 | 0.2393 |
| b | oppose | 17 | 8 | 50% | -0.3471 | 0.3293 | 3.0487 | -2.7768 | 4 | -0.2456 | -0.9825 |
| c_m15_zone | agree | 17 | 3 | 100% | 1.2209 | 999 | 0 | 3.6627 | 0 | 0 | 0 |
| c_m15_zone | neutral | 19 | 3 | 67% | 0.7576 | 3.2113 | 1.0278 | 2.2728 | 1 | 0.6405 | 0.6405 |
| c_m15_zone | oppose | 10 | 4 | 0% | -1.035 | 0 | 4.1402 | -4.1402 | 2 | -1.037 | -2.074 |

## Validation and verdicts

- **A: insufficient_n.** Validator FAIL; DSR 0, PBO 0.25, OOS trades 42, sample insufficient_n. Failed: min_oos_pf failed: 1.0722377514068457 < 1.2; bootstrap_ci_low failed: -0.3834 <= 0.
- **B: insufficient_n.** Validator FAIL; DSR 0.000001, PBO 0, OOS trades 7, sample insufficient_n. Failed: min_sim_samples failed: 21 < 100; min_sim_samples_per_mode failed: 21 < 50; min_oos_pf failed: 0.7594588471372624 < 1.2; sensitivity_20pct failed; bootstrap_ci_low failed: -0.5687 <= 0.
- **A+B: insufficient_n.** Validator FAIL; DSR 0, PBO 0.25, OOS trades 49, sample insufficient_n. Failed: min_oos_pf failed: 1.0402455051957982 < 1.2; bootstrap_ci_low failed: -0.3417 <= 0.
- **A2 m15: insufficient_n.** Validator FAIL; DSR 0, PBO 0.25, OOS trades 32, sample insufficient_n. Failed: min_sim_samples failed: 95 < 100; min_oos_pf failed: 0.8534045016546179 < 1.2; bootstrap_ci_low failed: -0.4352 <= 0.
- **A2 h1: insufficient_n.** Validator FAIL; DSR 0, PBO 0, OOS trades 31, sample insufficient_n. Failed: min_sim_samples failed: 90 < 100; min_oos_pf failed: 0.8197213701431493 < 1.2; bootstrap_ci_low failed: -0.6389 <= 0.
- **L m15: insufficient_n.** Validator FAIL; DSR 0, PBO -, OOS trades 26, sample insufficient_n. Failed: min_sim_samples failed: 64 < 100; min_oos_pf failed: 0.8778626411477521 < 1.2; sensitivity_20pct failed; bootstrap_ci_low failed: -0.3896 <= 0; max_pbo failed: None > 0.5.
- **L h1: insufficient_n.** Validator FAIL; DSR 0, PBO -, OOS trades 13, sample insufficient_n. Failed: min_sim_samples failed: 37 < 100; min_sim_samples_per_mode failed: 37 < 50; min_oos_pf failed: 0.7525825084485774 < 1.2; min_wf_windows_positive failed: 2 < 3; sensitivity_20pct failed; bootstrap_ci_low failed: -0.5552 <= 0; max_pbo failed: None > 0.5.
- **C m15 zone: insufficient_n.** Validator FAIL; DSR 0.006837, PBO 0.5, OOS trades 3, sample insufficient_n. Failed: min_sim_samples failed: 10 < 100; min_sim_samples_per_mode failed: 10 < 50; min_oos_pf failed: 0.3088235294117647 < 1.2; min_wf_windows_positive failed: 2 < 3; sensitivity_20pct failed; bootstrap_ci_low failed: -1.0399 <= 0.
- **C m15 mid: insufficient_n.** Validator FAIL; DSR 0.006837, PBO 0.5, OOS trades 3, sample insufficient_n. Failed: min_sim_samples failed: 11 < 100; min_sim_samples_per_mode failed: 11 < 50; min_oos_pf failed: 0.3088235294117647 < 1.2; min_wf_windows_positive failed: 2 < 3; sensitivity_20pct failed; bootstrap_ci_low failed: -1.0399 <= 0.
- **C h1 zone: insufficient_n.** Validator FAIL; DSR 0.000005, PBO 0.25, OOS trades 6, sample insufficient_n. Failed: min_sim_samples failed: 14 < 100; min_sim_samples_per_mode failed: 14 < 50; min_oos_pf failed: 0.5521571673625271 < 1.2; sensitivity_20pct failed; bootstrap_ci_low failed: -0.7613 <= 0.
- **C h1 mid: insufficient_n.** Validator FAIL; DSR 0.000005, PBO 0, OOS trades 6, sample insufficient_n. Failed: min_sim_samples failed: 15 < 100; min_sim_samples_per_mode failed: 15 < 50; min_oos_pf failed: 0.5521571673625271 < 1.2; min_wf_windows_positive failed: 2 < 3; sensitivity_20pct failed; bootstrap_ci_low failed: -0.7613 <= 0.

Verdicts: `insufficient_n` means fewer than 30 out-of-sample events (for A: blocked decisions) or a sample under the ADR-0021 minimums (100 trades, 50 held out), so the study cannot decide; `hold` means validated input did not pass; `promote_candidate` would still change nothing until the owner decides.
