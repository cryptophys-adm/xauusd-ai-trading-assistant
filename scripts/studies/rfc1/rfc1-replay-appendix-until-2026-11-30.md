# PR-RFC1 replay: data appendix (cryptophys.rfc1-replay.v1)

Generated 2026-11-30T00:02:00.000Z from KV 5m/15m/1h/4h series + D1 engine_decisions and plan_setups (read-only), until 2026-11-30T00:00:00.000Z. Read-only; no live change. Cost model xauusd_realistic_v1.

- 15m 1765 bars 2026-11-02T14:00:00.000Z to 2026-11-30T00:00:00.000Z; 5m 4293 bars from 2026-11-06T04:25:00.000Z; 1H 942; 4H 485.
- Decisions 1376 (539 non-WAIT, 539 valid plans). Window 2026-11-09T13:30:00.000Z to 2026-11-30T00:00:00.000Z; IS/OOS cut 2026-11-21T19:48:00.000Z.
- plan_setups 1294 (live 824, shadow 418, range_both 52).

## Baseline (the engine's decisions, one open per side)

| Set | n | win | exp R | net R |
|---|---|---|---|---|
| all | 111 | 62% | 0.2129 | 23.6292 |
| IS | 83 | 66% | 0.2183 | 18.1176 |
| OOS | 28 | 50% | 0.1968 | 5.5116 |

Stress ladder: 1x net 23.6292, 1.5x net 21.7302, 2x net 19.8317.

## A. Strategy agents

| Agent | class | plan bars (status) | own setups | own n | own win | own mean R | own net R | own IS net | own OOS n | own OOS net | own net @1.5x | ledger setups | ledger n | ledger mean R | ledger net R | learner gross mean R | chosen |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| zone_pullback | continuation | live 1408 | 1171 | 1141 | 59% | 0.0125 | 14.215 | 0.6256 | 321 | 15.6268 | -2.5557 | 430 | 418 | 0.3774 | 157.7541 | 0.2447 (427) | 457 |
| sweep_reversal | reversal | shadow 1, live 304 | 270 | 267 | 51% | -0.0064 | -1.7034 | -1.4561 | 89 | -0.5137 | -8.3512 | 49 | 49 | 0.3946 | 19.3355 | 0.2315 (47) | 29 |
| breakout_retest | continuation | shadow 3, live 540 | 426 | 269 | 42% | 0.0401 | 10.7916 | -10.1616 | 122 | 20.9532 | 1.0265 | 129 | 67 | 0.4708 | 31.5437 | 0.1297 (117) | 27 |
| range_fade | reversal | shadow 1, live 317 | 124 | 101 | 35% | -0.0125 | -1.2588 | -3.0742 | 48 | 0.3383 | -3.912 | 28 | 19 | 0.2567 | 4.8781 | 0.3471 (28) | 4 |
| pattern_peaks | reversal | live 327 | 139 | 37 | 43% | 0.1414 | 5.2321 | 0.2939 | 6 | 4.9382 | 4.72 | 55 | 9 | 0.5677 | 5.1095 | 0.067 (54) | 10 |
| pattern_lines | continuation | live 203 | 98 | 31 | 19% | -0.4721 | -14.6366 | -5.4309 | 9 | -9.2057 | -15.1527 | 41 | 6 | -0.1389 | -0.8332 | 0.0349 (38) | 7 |
| pattern_curve | reversal | live 123, shadow 10 | 56 | 11 | 18% | -0.6589 | -7.2475 | -1.349 | 4 | -1.8415 | -7.3828 | 39 | 4 | -1.0164 | -4.0658 | -0.0526 (38) | 0 |
| pattern_bars | reversal | live 19 | 6 | 5 | 20% | -0.6213 | -3.1065 | -3.1065 | 0 | 0 | -3.1645 | 3 | 2 | -1.0245 | -2.049 | -0.3333 (3) | 1 |
| pattern_pole | continuation | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |
| pattern_gaps | reversal | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |
| pattern_legs | continuation | live 45 | 18 | 12 | 67% | 0.4004 | 4.8054 | 5.0195 | 3 | -0.2141 | 4.6693 | 10 | 4 | 0.5007 | 2.0027 | -0.1111 (9) | 0 |
| pattern_event | continuation | live 30 | 3 | 2 | 100% | 1.4332 | 2.8664 | 2.8664 | 0 | 0 | 2.8475 | 5 | 3 | 1.466 | 4.3981 | 0.8908 (5) | 0 |
| pattern_inside | continuation | live 187, shadow 51 | 175 | 104 | 25% | -0.0296 | -3.0833 | -4.933 | 38 | -1.1322 | -6.9001 | 33 | 19 | -0.0636 | -1.209 | -0.0843 (32) | 4 |
| orb_breakout | continuation | live 21 | 12 | 9 | 0% | -1.0474 | -9.4263 | 0 | 9 | -9.4263 | -9.643 | 2 | 2 | -1.0465 | -2.0931 | -0.5 (2) | 0 |
| amd_distribution | reversal | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |
| amd_distribution_15r | reversal | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |

Consensus replay fidelity: the recomputed lean is within 0.01 of the recorded STRATEGY_AGENTS card on 893 of 915 rows.

Leave-one-out (the consensus re-run without the agent):

| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked | WAIT sides newly passing (not replayed) | IS Δ net R | OOS Δ net R | all Δ net R |
|---|---|---|---|---|---|---|---|---|---|---|---|
| zone_pullback | 816 | 242 | 4 | 14 | 27 | 188 | 9 | 8 | -12.4365 | 2.325 | -11.1257 |
| sweep_reversal | 296 | 45 | 2 | 14 | 1 | 17 | 11 | 5 | 0.1439 | -4.164 | -4.0201 |
| breakout_retest | 530 | 64 | 1 | 35 | 6 | 6 | 16 | 8 | 2.3943 | -4.5689 | -2.1746 |
| range_fade | 318 | 33 | 3 | 9 | 0 | 2 | 19 | 5 | -0.4607 | -1.1103 | -1.571 |
| pattern_peaks | 325 | 26 | 3 | 11 | 1 | 6 | 5 | 2 | 1.1019 | 0.1192 | 1.2211 |
| pattern_lines | 201 | 19 | 1 | 11 | 0 | 5 | 2 | 1 | -0.7897 | -2.4102 | -3.1999 |
| pattern_curve | 133 | 13 | 0 | 12 | 0 | 0 | 1 | 0 | 1.8673 | 0 | 1.8673 |
| pattern_bars | 19 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_pole | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_gaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_legs | 45 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_event | 30 | 3 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_inside | 228 | 13 | 0 | 7 | 0 | 3 | 3 | 5 | 0.2471 | 0 | 0.2471 |
| orb_breakout | 21 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | -0.0004 | -0.0004 |
| amd_distribution | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| amd_distribution_15r | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Side-vote correlation, the 12 largest |r| (agents with >= 10 plan bars: zone_pullback, sweep_reversal, breakout_retest, range_fade, pattern_peaks, pattern_lines, pattern_curve, pattern_bars, pattern_legs, pattern_event, pattern_inside, orb_breakout): breakout_retest / sweep_reversal -0.3813; breakout_retest / range_fade -0.329; pattern_lines / range_fade -0.3033; breakout_retest / pattern_lines 0.2737; pattern_curve / sweep_reversal -0.265; breakout_retest / pattern_curve 0.258; range_fade / sweep_reversal 0.253; pattern_event / pattern_peaks 0.2456; breakout_retest / pattern_legs 0.2411; pattern_legs / pattern_peaks 0.2393; breakout_retest / pattern_peaks 0.2369; pattern_lines / sweep_reversal -0.2334.

Daily outcome correlation (own setups' net R per UTC day), the 12 largest |r|: pattern_inside / pattern_lines 0.7606; pattern_lines / range_fade -0.6622; pattern_inside / range_fade -0.6247; breakout_retest / zone_pullback 0.5685; breakout_retest / range_fade -0.5146; pattern_legs / zone_pullback 0.3729; pattern_peaks / sweep_reversal -0.345; pattern_lines / sweep_reversal -0.3078; pattern_legs / sweep_reversal -0.2519; pattern_inside / zone_pullback -0.2274; range_fade / sweep_reversal 0.227; pattern_legs / range_fade -0.2207.

## B. Confidence calibration

All: n 504, mean confidence 0.7553, win rate 0.6052, ECE 0.1545, Brier 0.2566. OOS: n 97, ECE 0.2567, Brier 0.3114.

By council model (labelled by first use):

| model | non-WAIT | first | last | mean confidence | below 0.55 | closed n | win rate | ECE | Brier |
|---|---|---|---|---|---|---|---|---|---|
| council_model_1 | 531 | 2026-11-09T13:30:00.000Z | 2026-11-30T00:00:00.000Z | 0.7546 | 2 | 496 | 0.6069 | 0.1521 | 0.2556 |
| council_model_2 | 8 | 2026-11-11T04:45:00.000Z | 2026-11-25T01:30:00.000Z | 0.8 | 0 | 8 | 0.5 | 0.3 | 0.32 |

| bin | n | mean confidence | win rate |
|---|---|---|---|
| 0.4-0.5 | 2 | 0.46 | 1 |
| 0.5-0.55 | 0 | - | - |
| 0.55-0.6 | 9 | 0.5733 | 0.3333 |
| 0.6-0.65 | 19 | 0.62 | 0.3158 |
| 0.65-0.7 | 27 | 0.6752 | 0.4815 |
| 0.7-0.75 | 80 | 0.713 | 0.5625 |
| 0.75-0.8 | 346 | 0.7795 | 0.6358 |
| 0.8-1 | 21 | 0.8495 | 0.7619 |

| min_confidence | kept | kept OOS | blocked OOS | net R | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|---|
| 0.4 | 539 | 122 | 0 | 23.6292 | 5.5116 | 0 | 0 | baseline |
| 0.5 | 537 | 120 | 2 | 21.9665 | 3.8489 | 0 | -1.6627 | insufficient_n |
| 0.55 | 537 | 120 | 2 | 21.9665 | 3.8489 | 0 | -1.6627 | insufficient_n |
| 0.6 | 528 | 114 | 8 | 20.1567 | 2.0404 | -0.0013 | -3.4712 | insufficient_n |
| 0.65 | 508 | 101 | 21 | 22.7894 | 3.6237 | 1.0481 | -1.8879 | hold |

- 0.5: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 3.8489 vs baseline 5.5116 (OOS exp 0.148); (2) FAIL OOS net at 1.5x 3.3691 vs baseline 5.0093; (3) FAIL fold deltas 0, 0, 0, -1.6627, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 2 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 2 | 100% | 0.8314 | 1.6627 (n, win, exp, net).

- 0.55: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 3.8489 vs baseline 5.5116 (OOS exp 0.148); (2) FAIL OOS net at 1.5x 3.3691 vs baseline 5.0093; (3) FAIL fold deltas 0, 0, 0, -1.6627, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 2 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 2 | 100% | 0.8314 | 1.6627 (n, win, exp, net).

- 0.6: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 2.0404 vs baseline 5.5116 (OOS exp 0.0816); (2) FAIL OOS net at 1.5x 1.5673 vs baseline 5.0093; (3) FAIL fold deltas -0.0013, 0, 0, -3.4712, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 8 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 11 | 45% | 0.1547 | 1.702 (n, win, exp, net).

- 0.65: **hold** (failed 1, 2, 3): (1) FAIL OOS net 3.6237 vs baseline 5.5116 (OOS exp 0.1647); (2) FAIL OOS net at 1.5x 3.2018 vs baseline 5.0093; (3) FAIL fold deltas 1.0481, 0, 0, -4.3204, 2.4325; (4) pass PBO 0.25 (4 of 4 splits); (5) pass 21 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 30 | 37% | -0.0123 | -0.3687 (n, win, exp, net).

## C. MANIPULATION_ACTIVE hard block

Blocked 88 (34 OOS). OOS 20 | 60% | 0.4362 | 8.7246; IS Δ -1.3515, OOS Δ 3.213. Blocked on their own 79 | 42% | -0.2014 | -15.908; with the manipulation's direction 13 | 23% | -0.677 | -8.8004; against it 66 | 45% | -0.1077 | -7.1076. Replay vs recorded AMD: state null on 0 bars.

- **hold** (failed 3, 4): (1) pass OOS net 8.7246 vs baseline 5.5116 (OOS exp 0.4362); (2) pass OOS net at 1.5x 8.341 vs baseline 5.0093; (3) FAIL fold deltas 1.0272, -2.3381, -0.0406, -0.7898, 4.0028; (4) FAIL PBO n/a (no grid); (5) pass 34 OOS events; (6) pass AMD replay prefix check passed (10 checkpoints).

## D. SMC 5m confirmation

No lookahead: passed (864 reads).

### D-all: every decision needs a 5m BOS/CHoCH/CHoCH+ in its direction (smcConfirm5m)

Grid: n3/internal blocked 447 (OOS 104) IS Δ -7.0203 OOS Δ 3.1705; n3/swing blocked 485 (OOS 110) IS Δ -8.5076 OOS Δ 0.9247; n6/internal blocked 367 (OOS 89) IS Δ -19.0636 OOS Δ 1.8593; n6/swing blocked 432 (OOS 101) IS Δ -10.1102 OOS Δ -2.9039. Chosen in-sample n3/internal; statuses {"bos_missing":447,"bos_confirmed":80,"bos_unread":7,"bos_waiting":5}. OOS 7 | 86% | 1.2403 | 8.6821. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -7.0203, OOS Δ 3.1705. Blocked on their own 430 | 58% | 0.3121 | 134.1939.

- **hold** (failed 3): (1) pass OOS net 8.6821 vs baseline 5.5116 (OOS exp 1.2403); (2) pass OOS net at 1.5x 8.5439 vs baseline 5.0093; (3) FAIL fold deltas -5.8943, 2.5939, -5.0692, -5.3495, 9.8693; (4) pass PBO 0.25 (4 of 4 splits); (5) pass 104 OOS events; (6) pass 5m prefix check passed (864 reads, 0 mismatches).

### D-cont: continuation agents only; reversal agents exempt

Grid: n3/internal blocked 408 (OOS 80) IS Δ -7.3652 OOS Δ -4.0079; n3/swing blocked 442 (OOS 82) IS Δ -8.8525 OOS Δ -6.6546; n6/internal blocked 336 (OOS 71) IS Δ -18.7255 OOS Δ -6.0649; n6/swing blocked 393 (OOS 76) IS Δ -9.9474 OOS Δ -6.6382. Chosen in-sample n3/internal; statuses {"bos_missing":408,"bos_confirmed":75,"bos_unread":7,"bos_waiting":5,"exempt":44}. OOS 14 | 43% | 0.1074 | 1.5037. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -7.3652, OOS Δ -4.0079. Blocked on their own 396 | 59% | 0.337 | 133.4645.

- **hold** (failed 1, 2, 3): (1) FAIL OOS net 1.5037 vs baseline 5.5116 (OOS exp 0.1074); (2) FAIL OOS net at 1.5x 1.1874 vs baseline 5.0093; (3) FAIL fold deltas -5.8943, 1.1551, -4.0403, -7.606, 5.0124; (4) pass PBO 0.5 (4 of 4 splits); (5) pass 80 OOS events; (6) pass 5m prefix check passed (864 reads, 0 mismatches).

### D-rev: continuation agents need the BOS rule; reversal agents a 5m sweep (wick of a swing pivot or EQH/EQL, from 45 minutes before the close) or a CHoCH/CHoCH+ instead

Grid: n3/internal blocked 432 (OOS 96) IS Δ -5.5736 OOS Δ -1.6365; n3/swing blocked 468 (OOS 100) IS Δ -7.0609 OOS Δ -3.8823; n6/internal blocked 357 (OOS 84) IS Δ -17.6169 OOS Δ -2.9477; n6/swing blocked 416 (OOS 92) IS Δ -9.1755 OOS Δ -6.6523. Chosen in-sample n3/internal; statuses {"bos_missing":408,"bos_confirmed":75,"bos_unread":7,"bos_waiting":5,"rev_missing":24,"rev_confirmed":20}. OOS 13 | 54% | 0.2981 | 3.8751. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -5.5736, OOS Δ -1.6365. Blocked on their own 412 | 59% | 0.3267 | 134.5929.

- **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net 3.8751 vs baseline 5.5116 (OOS exp 0.2981); (2) FAIL OOS net at 1.5x 3.5842 vs baseline 5.0093; (3) FAIL fold deltas -5.8943, 3.2016, -5.2622, -4.5436, 5.2884; (4) FAIL PBO 0.75 (4 of 4 splits); (5) pass 96 OOS events; (6) pass 5m prefix check passed (864 reads, 0 mismatches).

## E. Horizon-matched quorum weights

Replay fidelity: the recomputed quorum check agrees with the recorded one on 2743 of 2752 side checks; shares within 0.01 on 1338 of 1376 rows. Recorded weight sources: {"none":165,"aether_adaptive":21,"default":1190}. WAIT rows: 1401 blocked sides, 184 of them blocked by the quorum alone.

| set | blocked | blocked OOS | WAIT sides newly passing (not replayed) | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|
| mode_matched | 6 | 1 | 21 | 4.3315 | 1.9865 | -1.1801 | insufficient_n |
| all_scalp | 6 | 1 | 22 | 4.3315 | 1.9865 | -1.1801 | insufficient_n |
| all_intraday | 6 | 2 | 19 | 4.3587 | 2.0644 | -1.1529 | insufficient_n |
| all_swing | 2 | 0 | 5 | 5.5116 | -0.0013 | 0 | insufficient_n |

- mode_matched: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 4.3315 vs baseline 5.5116 (OOS exp 0.1604); (2) FAIL OOS net at 1.5x 3.8409 vs baseline 5.0093; (3) FAIL fold deltas 2.0644, -0.0779, 0, -1.1801, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 1 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.4461 | -2.6769.

- all_scalp: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 4.3315 vs baseline 5.5116 (OOS exp 0.1604); (2) FAIL OOS net at 1.5x 3.8409 vs baseline 5.0093; (3) FAIL fold deltas 2.0644, -0.0779, 0, -1.1801, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 1 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.4461 | -2.6769.

- all_intraday: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 4.3587 vs baseline 5.5116 (OOS exp 0.1614); (2) FAIL OOS net at 1.5x 3.8688 vs baseline 5.0093; (3) FAIL fold deltas 2.0644, 0, 0, -1.1801, 0.0272; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 2 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.3192 | -1.9152.

- all_swing: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 5.5116 vs baseline 5.5116 (OOS exp 0.1968); (2) FAIL OOS net at 1.5x 5.0093 vs baseline 5.0093; (3) FAIL fold deltas -0.0013, 0, 0, 0, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 0 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 2 | 50% | 1.7191 | 3.4382.

## F. Order blocks as primary key levels (SMC_TOOLKIT)

No lookahead: passed (110 reads). not verified: no buy_pct field in the OB code on main.

### F1

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 521 (111) | 4.5211 | -11.6725 | -0.9905 | 179 | 18% | -0.0267 | -4.7803 | 493 | 60% | 0.3791 | 186.8996 |
| 15m | 527 (117) | 3.7494 | -21.2243 | -1.7622 | 90 | 11% | -0.5286 | -47.5743 | 497 | 60% | 0.377 | 187.3878 |
| 1h | 527 (114) | 1.9339 | -17.6989 | -3.5777 | 29 | 28% | -0.3618 | -10.4912 | 495 | 61% | 0.3988 | 197.4113 |
| 4h | 493 (95) | 0.9996 | -21.29 | -4.512 | 17 | 88% | 0.5389 | 9.1612 | 464 | 63% | 0.4566 | 211.8691 |
| 1D | 531 (118) | 0 | -17.3546 | -5.5116 | 6 | 100% | 0.2952 | 1.7709 | 499 | 61% | 0.3905 | 194.8349 |
| mode_matched | 527 (115) | 0.0766 | -15.7983 | -5.435 | 168 | 18% | -0.0436 | -7.3165 | 499 | 61% | 0.3905 | 194.8349 |

By volume_share tier (mode-matched, OB plans on their own): null 168 | 18% | -0.0436 | -7.3165.

- mode-matched: **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net 0.0766 vs baseline 5.5116 (OOS exp 0.007); (2) FAIL OOS net at 1.5x -0.2263 vs baseline 5.0093; (3) FAIL fold deltas -10.0521, -3.6159, -2.4189, -8.306, 2.1232; (4) FAIL PBO n/a (4 of 4 splits dropped); (5) pass 115 OOS events; (6) pass OB prefix check passed (110 reads).

### F2

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 279 (70) | 3.5233 | -1.517 | -1.9883 | 268 | 66% | 0.14 | 37.5321 | 269 | 62% | 0.3823 | 102.8423 |
| 15m | 219 (72) | 2.8262 | -2.9027 | -2.6854 | 204 | 65% | 0.3083 | 62.9025 | 204 | 64% | 0.66 | 134.6501 |
| 1h | 176 (54) | 2.3474 | 0.5409 | -3.1642 | 164 | 41% | 1.4593 | 239.3211 | 168 | 50% | 0.7101 | 119.292 |
| 4h | 59 (44) | -1.0489 | 0 | -6.5605 | 50 | 0% | -1.0407 | -52.0368 | 52 | 23% | -0.446 | -23.1928 |
| 1D | 531 (118) | -3.3224 | 12.2273 | -8.834 | 512 | 38% | 3.1177 | 1596.2449 | 499 | 61% | 0.3905 | 194.8349 |
| mode_matched | 330 (89) | 2.4938 | -0.5276 | -3.0178 | 310 | 60% | 0.2247 | 69.6518 | 313 | 58% | 0.347 | 108.6071 |

By volume_share tier (mode-matched, OB plans on their own): null 310 | 60% | 0.2247 | 69.6518.

- mode-matched: **hold** (failed 1, 2, 3): (1) FAIL OOS net 2.4938 vs baseline 5.5116 (OOS exp 0.0693); (2) FAIL OOS net at 1.5x 1.8947 vs baseline 5.0093; (3) FAIL fold deltas -2.1168, 9.007, -7.3303, 0.5619, -3.6672; (4) pass PBO 0.25 (4 of 4 splits); (5) pass 89 OOS events; (6) pass OB prefix check passed (110 reads).

### F3

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 276 (66) | -3.0277 | -9.1363 | -8.5393 | 71 | 21% | -0.3505 | -24.8835 | 267 | 62% | 0.3678 | 98.1901 |
| 15m | 232 (75) | -7.5652 | -11.0386 | -13.0768 | 40 | 23% | -0.2455 | -9.82 | 218 | 64% | 0.6239 | 136.0175 |
| 1h | 175 (51) | -0.3119 | -6.0002 | -5.8235 | 16 | 0% | -1.035 | -16.5596 | 167 | 52% | 0.7694 | 128.4906 |
| 4h | 21 (21) | 6.1316 | 0 | 0.62 | 0 | - | 0 | 0 | 17 | 24% | -0.3623 | -6.1586 |
| 1D | 531 (118) | 0 | -18.1176 | -5.5116 | 9 | 100% | 5.3077 | 47.7695 | 499 | 61% | 0.3905 | 194.8349 |
| mode_matched | 336 (90) | -5.0954 | -15.2237 | -10.607 | 94 | 26% | -0.4238 | -39.8407 | 320 | 58% | 0.3677 | 117.6499 |

By volume_share tier (mode-matched, OB plans on their own): null 94 | 26% | -0.4238 | -39.8407.

- mode-matched: **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net -5.0954 vs baseline 5.5116 (OOS exp -0.2997); (2) FAIL OOS net at 1.5x -5.49 vs baseline 5.0093; (3) FAIL fold deltas -5.6786, -7.1308, -3.0813, -8.8089, -1.1311; (4) FAIL PBO n/a (4 of 4 splits dropped); (5) pass 90 OOS events; (6) pass OB prefix check passed (110 reads).

## G. Minimum net RRR 2.0 at the chosen target

Kept 178, dropped 361 (83 OOS). Portfolio: all 31 | 39% | 0.4843 | 15.0136; IS 21 | 43% | 0.6469 | 13.5847; OOS 10 | 30% | 0.1429 | 1.4289; IS Δ -4.5329, OOS Δ -4.0827. Ladder 1x 15.0136, 1.5x 14.3056, 2x 13.5973. Dropped on their own 336 | 66% | 0.1339 | 44.9954.

| mode | decisions | kept | net > 2 share | gross >= 2 share | kept on own | dropped on own |
|---|---|---|---|---|---|---|
| intraday | 30 | 20 | 0.6667 | 0.7667 | 20 | 20% | -0.0351 | -0.7011 | 10 | 50% | 0.4692 | 4.6923 |
| scalp | 485 | 135 | 0.2784 | 0.2784 | 125 | 54% | 1.0994 | 137.4279 | 325 | 67% | 0.1272 | 41.34 |
| swing | 21 | 20 | 0.9524 | 1 | 20 | 40% | 0.4779 | 9.5575 | 1 | 0% | -1.0369 | -1.0369 |
| range | 3 | 3 | 1 | 1 | 3 | 67% | 1.6244 | 4.8732 | 0 | - | 0 | 0 |

- **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net 1.4289 vs baseline 5.5116 (OOS exp 0.1429); (2) FAIL OOS net at 1.5x 1.1301 vs baseline 5.0093; (3) FAIL fold deltas 1.5681, -2.2767, -6.1951, -4.1433, 2.4314; (4) FAIL PBO n/a (no grid); (5) pass 83 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read.

## H. Modes by timeframe playground

| mode | decisions kept | blocked (cadence / quorum / reward) | blocked OOS | all net R | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|---|
| scalp | 528 | 11 (0 / 11 / 0) | 6 | 23.2609 | 4.45 | 0.6933 | -1.0616 | insufficient_n |
| intraday | 51 | 488 (420 / 4 / 64) | 113 | 14.6677 | 1.4073 | -4.8572 | -4.1043 | hold |
| swing | 11 | 528 (507 / 2 / 19) | 121 | 1.6691 | -1.0237 | -15.4248 | -6.5353 | hold |

- scalp: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net 4.45 vs baseline 5.5116 (OOS exp 0.1854); (2) FAIL OOS net at 1.5x 4.031 vs baseline 5.0093; (3) FAIL fold deltas 1.0267, -0.0779, -0.2555, -0.1614, -0.9002; (4) pass PBO 0.3333 (3 of 4 splits); (5) FAIL 6 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 11 | 45% | -0.2038 | -2.2413.

- intraday: **hold** (failed 1, 2, 3): (1) FAIL OOS net 1.4073 vs baseline 5.5116 (OOS exp 0.2815); (2) FAIL OOS net at 1.5x 1.2859 vs baseline 5.0093; (3) FAIL fold deltas -0.8582, -0.1063, -6.2635, -8.4878, 6.7543; (4) pass PBO 0.3333 (3 of 4 splits); (5) pass 113 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 455 | 62% | 0.3685 | 167.6801.

- swing: **hold** (failed 1, 2, 3): (1) FAIL OOS net -1.0237 vs baseline 5.5116 (OOS exp -1.0237); (2) FAIL OOS net at 1.5x -1.0356 vs baseline 5.0093; (3) FAIL fold deltas -5.1358, 0.4035, -13.0633, -7.4587, 3.2942; (4) pass PBO 0.3333 (3 of 4 splits); (5) pass 121 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 493 | 61% | 0.3885 | 191.5204.
