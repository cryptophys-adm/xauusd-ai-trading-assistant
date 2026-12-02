# PR-RFC1 replay: data appendix (cryptophys.rfc1-replay.v1)

Generated 2026-12-02T12:47:00.000Z from KV 5m/15m/1h/4h series + D1 engine_decisions and plan_setups (read-only). Read-only; no live change. Cost model xauusd_realistic_v1.

- 15m 2000 bars 2026-11-02T14:00:00.000Z to 2026-12-02T12:45:00.000Z; 5m 5000 bars from 2026-11-06T04:25:00.000Z; 1H 1000; 4H 500.
- Decisions 1619 (620 non-WAIT, 620 valid plans). Window 2026-11-09T13:30:00.000Z to 2026-12-02T12:45:00.000Z; IS/OOS cut 2026-11-23T08:15:00.000Z.
- plan_setups 1910 (live 954, shadow 760, range_both 190, pattern_fresh 6).

## Baseline (the engine's decisions, one open per side)

| Set | n | win | exp R | net R |
|---|---|---|---|---|
| all | 131 | 56% | 0.1316 | 17.2393 |
| IS | 86 | 66% | 0.2143 | 18.4269 |
| OOS | 44 | 36% | -0.0038 | -0.1689 |

Stress ladder: 1x net 17.2393, 1.5x net 14.8623, 2x net 12.4857.

## A. Strategy agents

| Agent | class | plan bars (status) | own setups | own n | own win | own mean R | own net R | own IS net | own OOS n | own OOS net | own net @1.5x | ledger setups | ledger n | ledger mean R | ledger net R | learner gross mean R | chosen |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| zone_pullback | continuation | live 1627 | 1356 | 1314 | 55% | -0.0317 | -41.6586 | -6.3535 | 461 | -35.9742 | -61.0365 | 483 | 471 | 0.2797 | 131.736 | 0.1823 (479) | 509 |
| sweep_reversal | reversal | shadow 1, live 367 | 326 | 324 | 46% | -0.0635 | -20.5834 | -0.4728 | 138 | -19.0497 | -28.8826 | 56 | 56 | 0.275 | 15.4023 | 0.1733 (54) | 32 |
| breakout_retest | continuation | shadow 3, live 668 | 537 | 334 | 39% | -0.0397 | -13.2596 | -7.8773 | 178 | -9.2637 | -25.4369 | 158 | 87 | 0.2158 | 18.774 | 0.0606 (142) | 38 |
| range_fade | reversal | shadow 1, live 424 | 209 | 178 | 29% | -0.2112 | -37.5909 | -1.1367 | 115 | -34.4345 | -42.27 | 44 | 32 | -0.2752 | -8.8066 | 0.04 (43) | 16 |
| pattern_peaks | reversal | live 361 | 163 | 54 | 43% | 0.0752 | 4.0613 | 0.2939 | 22 | 1.5878 | 3.3355 | 57 | 10 | 0.6148 | 6.1485 | 0.0646 (56) | 11 |
| pattern_lines | continuation | live 212 | 107 | 38 | 26% | -0.0257 | -0.9758 | -5.4309 | 11 | 9.5202 | -1.6271 | 43 | 8 | 0.0167 | 0.1334 | 0.0082 (40) | 8 |
| pattern_curve | reversal | live 123, shadow 19 | 63 | 19 | 32% | -0.2541 | -4.8281 | -5.406 | 12 | 0.5779 | -5.072 | 40 | 6 | -1.0177 | -6.1061 | -0.1 (40) | 0 |
| pattern_bars | reversal | live 19 | 6 | 5 | 20% | -0.6213 | -3.1065 | -3.1065 | 0 | 0 | -3.1645 | 3 | 2 | -1.0245 | -2.049 | -0.3333 (3) | 1 |
| pattern_pole | continuation | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |
| pattern_gaps | reversal | none | 0 | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | - (0) | 0 |
| pattern_legs | continuation | live 47 | 19 | 13 | 62% | 0.2913 | 3.7868 | 5.0195 | 4 | -1.2327 | 3.6415 | 10 | 5 | 0.1968 | 0.9841 | -0.2 (10) | 0 |
| pattern_event | continuation | live 30 | 3 | 2 | 100% | 1.4332 | 2.8664 | 2.8664 | 0 | 0 | 2.8475 | 5 | 3 | 1.466 | 4.3981 | 0.8908 (5) | 0 |
| pattern_inside | continuation | live 187, shadow 78 | 197 | 119 | 24% | -0.1066 | -12.6886 | -3.0018 | 52 | -9.6868 | -17.0439 | 39 | 20 | -0.1153 | -2.3058 | -0.0973 (38) | 4 |
| orb_breakout | continuation | live 57 | 34 | 14 | 7% | -0.8995 | -12.5927 | 0 | 14 | -12.5927 | -12.9248 | 12 | 5 | -0.6296 | -3.1479 | -0.1667 (12) | 1 |
| amd_distribution | reversal | shadow 41 | 27 | 4 | 0% | -1.063 | -4.2521 | 0 | 4 | -4.2521 | -4.3782 | 3 | 0 | 0 | 0 | 0 (3) | 0 |
| amd_distribution_15r | reversal | shadow 10 | 9 | 2 | 0% | -1.0844 | -2.1689 | 0 | 2 | -2.1689 | -2.2533 | 1 | 0 | 0 | 0 | 0 (1) | 0 |

Consensus replay fidelity: the recomputed lean is within 0.01 of the recorded STRATEGY_AGENTS card on 1121 of 1143 rows.

Leave-one-out (the consensus re-run without the agent):

| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked | WAIT sides newly passing (not replayed) | IS Δ net R | OOS Δ net R | all Δ net R |
|---|---|---|---|---|---|---|---|---|---|---|---|
| zone_pullback | 985 | 302 | 4 | 21 | 47 | 216 | 14 | 10 | -12.9562 | 1.2469 | -10.6906 |
| sweep_reversal | 359 | 55 | 2 | 16 | 1 | 20 | 16 | 7 | -0.7053 | -3.2923 | -3.9976 |
| breakout_retest | 655 | 81 | 1 | 45 | 10 | 9 | 16 | 8 | 1.9117 | -3.8424 | -0.8721 |
| range_fade | 425 | 52 | 3 | 16 | 0 | 8 | 25 | 7 | -1.3099 | 0.9199 | 0.6287 |
| pattern_peaks | 359 | 30 | 3 | 13 | 1 | 6 | 7 | 3 | 1.1019 | 0.1192 | 1.2211 |
| pattern_lines | 210 | 20 | 1 | 12 | 0 | 5 | 2 | 1 | -0.7897 | -2.8573 | -3.647 |
| pattern_curve | 142 | 13 | 0 | 12 | 0 | 0 | 1 | 0 | 1.8673 | 0 | 1.8673 |
| pattern_bars | 19 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_pole | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_gaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_legs | 47 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_event | 30 | 3 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_inside | 255 | 13 | 0 | 7 | 0 | 3 | 3 | 5 | 0.2471 | 0 | 0.2471 |
| orb_breakout | 57 | 5 | 0 | 5 | 0 | 0 | 0 | 1 | 0 | -0.0004 | -0.0004 |
| amd_distribution | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| amd_distribution_15r | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Side-vote correlation, the 12 largest |r| (agents with >= 10 plan bars: zone_pullback, sweep_reversal, breakout_retest, range_fade, pattern_peaks, pattern_lines, pattern_curve, pattern_bars, pattern_legs, pattern_event, pattern_inside, orb_breakout, amd_distribution, amd_distribution_15r): amd_distribution / amd_distribution_15r 0.495; breakout_retest / sweep_reversal -0.3729; breakout_retest / range_fade -0.3648; range_fade / sweep_reversal 0.2752; pattern_lines / range_fade -0.2657; pattern_curve / sweep_reversal -0.2486; breakout_retest / pattern_lines 0.2477; breakout_retest / pattern_peaks 0.2389; pattern_event / pattern_peaks 0.2383; breakout_retest / pattern_curve 0.2325; pattern_legs / pattern_peaks 0.2312; pattern_peaks / range_fade -0.225.

Daily outcome correlation (own setups' net R per UTC day), the 12 largest |r|: sweep_reversal / zone_pullback 0.7112; range_fade / sweep_reversal 0.644; range_fade / zone_pullback 0.6225; pattern_curve / pattern_legs -0.607; pattern_curve / pattern_peaks -0.4355; breakout_retest / pattern_lines -0.361; pattern_curve / range_fade -0.3535; pattern_peaks / zone_pullback 0.3495; breakout_retest / zone_pullback 0.3424; pattern_inside / pattern_lines 0.3288; pattern_lines / pattern_peaks 0.3087; pattern_lines / range_fade -0.3014.

## B. Confidence calibration

All: n 577, mean confidence 0.7252, win rate 0.5546, ECE 0.1747, Brier 0.257. OOS: n 162, ECE 0.2824, Brier 0.2882.

By council model (labelled by first use):

| model | non-WAIT | first | last | mean confidence | below 0.55 | closed n | win rate | ECE | Brier |
|---|---|---|---|---|---|---|---|---|---|
| council_model_1 | 534 | 2026-11-09T13:30:00.000Z | 2026-11-30T01:00:00.000Z | 0.7539 | 2 | 500 | 0.604 | 0.1539 | 0.2561 |
| council_model_2 | 8 | 2026-11-11T04:45:00.000Z | 2026-11-25T01:30:00.000Z | 0.8 | 0 | 8 | 0.5 | 0.3 | 0.32 |
| council_model_3 | 77 | 2026-11-30T04:45:00.000Z | 2026-12-02T12:30:00.000Z | 0.5097 | 61 | 68 | 0.1912 | 0.3206 | 0.258 |
| council_model_4 | 1 | 2026-11-30T08:00:00.000Z | 2026-11-30T08:00:00.000Z | 0.65 | 0 | 1 | 1 | 0.35 | 0.1225 |

| bin | n | mean confidence | win rate |
|---|---|---|---|
| 0.4-0.5 | 4 | 0.455 | 0.75 |
| 0.5-0.55 | 53 | 0.5 | 0.1887 |
| 0.55-0.6 | 21 | 0.56 | 0.2381 |
| 0.6-0.65 | 23 | 0.6191 | 0.2609 |
| 0.65-0.7 | 29 | 0.6738 | 0.5172 |
| 0.7-0.75 | 80 | 0.713 | 0.5625 |
| 0.75-0.8 | 346 | 0.7795 | 0.6358 |
| 0.8-1 | 21 | 0.8495 | 0.7619 |

| min_confidence | kept | kept OOS | blocked OOS | net R | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|---|
| 0.4 | 620 | 194 | 0 | 17.2393 | -0.1689 | 0 | 0 | baseline |
| 0.5 | 616 | 191 | 3 | 15.5709 | -1.3547 | -0.4826 | -1.1858 | insufficient_n |
| 0.55 | 557 | 132 | 62 | 23.557 | 6.6314 | -0.4826 | 6.8003 | hold |
| 0.6 | 533 | 111 | 83 | 20.0373 | 3.113 | -0.4839 | 3.2819 | hold |
| 0.65 | 510 | 99 | 95 | 25.8388 | 8.7143 | -0.2837 | 8.8832 | promote_candidate |

- 0.5: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -1.3547 vs baseline -0.1689 (OOS exp -0.0315); (2) FAIL OOS net at 1.5x -2.2716 vs baseline -1.0947; (3) FAIL fold deltas 0, 0, -0.4826, -1.1801, -0.0057; (4) pass PBO 0.5 (4 of 4 splits); (5) FAIL 3 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 4 | 75% | 0.4581 | 1.8322 (n, win, exp, net).

- 0.55: **hold** (failed 3): (1) pass OOS net 6.6314 vs baseline -0.1689 (OOS exp 0.2287); (2) pass OOS net at 1.5x 6.0492 vs baseline -1.0947; (3) FAIL fold deltas 0, 0, -0.4826, -1.1801, 7.9804; (4) pass PBO 0.5 (4 of 4 splits); (5) pass 62 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 57 | 23% | -0.4625 | -26.3638 (n, win, exp, net).

- 0.6: **hold** (failed 3): (1) pass OOS net 3.113 vs baseline -0.1689 (OOS exp 0.1245); (2) pass OOS net at 1.5x 2.6112 vs baseline -1.0947; (3) FAIL fold deltas -0.0013, 0, -3.9133, 0.4421, 6.2705; (4) pass PBO 0.5 (4 of 4 splits); (5) pass 83 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 78 | 23% | -0.3992 | -31.1414 (n, win, exp, net).

- 0.65: **promote_candidate**: (1) pass OOS net 8.7143 vs baseline -0.1689 (OOS exp 0.3961); (2) pass OOS net at 1.5x 8.2573 vs baseline -1.0947; (3) pass fold deltas 1.0481, 0, -4.7625, 0.8172, 11.4967; (4) pass PBO 0.5 (4 of 4 splits); (5) pass 95 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked decisions on their own: 101 | 24% | -0.3701 | -37.3831 (n, win, exp, net).

## C. MANIPULATION_ACTIVE hard block

Blocked 99 (43 OOS). OOS 35 | 40% | 0.1166 | 4.08; IS Δ -1.3515, OOS Δ 4.2489. Blocked on their own 87 | 39% | -0.2554 | -22.2164; with the manipulation's direction 14 | 21% | -0.7063 | -9.8885; against it 73 | 42% | -0.1689 | -12.3279. Replay vs recorded AMD: state 1 on 98 bars.

- **hold** (failed 4): (1) pass OOS net 4.08 vs baseline -0.1689 (OOS exp 0.1166); (2) pass OOS net at 1.5x 3.2908 vs baseline -1.0947; (3) pass fold deltas 1.0272, -2.7132, -2.0775, 2.5371, 5.1425; (4) FAIL PBO n/a (no grid); (5) pass 43 OOS events; (6) pass AMD replay prefix check passed (10 checkpoints).

## D. SMC 5m confirmation

No lookahead: passed (992 reads).

### D-all: every decision needs a 5m BOS/CHoCH/CHoCH+ in its direction (smcConfirm5m)

Grid: n3/internal blocked 516 (OOS 165) IS Δ -7.3296 OOS Δ 9.5307; n3/swing blocked 560 (OOS 177) IS Δ -8.8169 OOS Δ 4.5195; n6/internal blocked 422 (OOS 136) IS Δ -19.3729 OOS Δ 9.0459; n6/swing blocked 500 (OOS 162) IS Δ -10.4195 OOS Δ 4.2638. Chosen in-sample n3/internal; statuses {"bos_missing":516,"bos_confirmed":90,"bos_unread":9,"bos_waiting":5}. OOS 11 | 64% | 0.8511 | 9.3618. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -7.3296, OOS Δ 9.5307. Blocked on their own 493 | 53% | 0.2056 | 101.3672.

- **promote_candidate**: (1) pass OOS net 9.3618 vs baseline -0.1689 (OOS exp 0.8511); (2) pass OOS net at 1.5x 9.1049 vs baseline -1.0947; (3) pass fold deltas 0.0362, -7.8132, -1.0499, 3.8207, 9.2846; (4) pass PBO 0.5 (4 of 4 splits); (5) pass 165 OOS events; (6) pass 5m prefix check passed (992 reads, 0 mismatches).

### D-cont: continuation agents only; reversal agents exempt

Grid: n3/internal blocked 462 (OOS 128) IS Δ -6.8253 OOS Δ -0.6709; n3/swing blocked 502 (OOS 136) IS Δ -8.3126 OOS Δ -7.1199; n6/internal blocked 377 (OOS 106) IS Δ -18.1856 OOS Δ -0.9041; n6/swing blocked 446 (OOS 123) IS Δ -9.4075 OOS Δ -4.5936. Chosen in-sample n3/internal; statuses {"bos_missing":462,"bos_confirmed":84,"bos_unread":9,"bos_waiting":5,"exempt":60}. OOS 21 | 33% | -0.04 | -0.8398. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -6.8253, OOS Δ -0.6709. Blocked on their own 445 | 55% | 0.2548 | 113.386.

- **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net -0.8398 vs baseline -0.1689 (OOS exp -0.04); (2) FAIL OOS net at 1.5x -1.3782 vs baseline -1.0947; (3) FAIL fold deltas 0.0362, -8.8066, -0.6108, -1.7018, 4.6055; (4) FAIL PBO 0.75 (4 of 4 splits); (5) pass 128 OOS events; (6) pass 5m prefix check passed (992 reads, 0 mismatches).

### D-rev: continuation agents need the BOS rule; reversal agents a 5m sweep (wick of a swing pivot or EQH/EQL, from 45 minutes before the close) or a CHoCH/CHoCH+ instead

Grid: n3/internal blocked 498 (OOS 155) IS Δ -5.0337 OOS Δ 2.7962; n3/swing blocked 540 (OOS 165) IS Δ -6.521 OOS Δ -2.215; n6/internal blocked 408 (OOS 128) IS Δ -17.077 OOS Δ 2.3171; n6/swing blocked 480 (OOS 149) IS Δ -8.6356 OOS Δ -2.465. Chosen in-sample n3/internal; statuses {"bos_missing":462,"bos_confirmed":84,"bos_unread":9,"bos_waiting":5,"rev_missing":36,"rev_confirmed":24}. OOS 17 | 41% | 0.1545 | 2.6273. Pinned SMC_CONFIRM_RULE (n3/internal): IS Δ -5.0337, OOS Δ 2.7962. Blocked on their own 473 | 54% | 0.2198 | 103.9434.

- **hold** (failed 4): (1) pass OOS net 2.6273 vs baseline -0.1689 (OOS exp 0.1545); (2) pass OOS net at 1.5x 2.2018 vs baseline -1.0947; (3) pass fold deltas 0.0362, -7.2055, 0.6383, -0.389, 6.7598; (4) FAIL PBO 0.75 (4 of 4 splits); (5) pass 155 OOS events; (6) pass 5m prefix check passed (992 reads, 0 mismatches).

## E. Horizon-matched quorum weights

Replay fidelity: the recomputed quorum check agrees with the recorded one on 3229 of 3238 side checks; shares within 0.01 on 1581 of 1619 rows. Recorded weight sources: {"none":165,"aether_adaptive":21,"default":1433}. WAIT rows: 1614 blocked sides, 272 of them blocked by the quorum alone.

| set | blocked | blocked OOS | WAIT sides newly passing (not replayed) | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|
| mode_matched | 6 | 1 | 31 | -1.349 | 1.9865 | -1.1801 | insufficient_n |
| all_scalp | 6 | 1 | 35 | -1.349 | 1.9865 | -1.1801 | insufficient_n |
| all_intraday | 6 | 2 | 29 | -1.3218 | 2.0644 | -1.1529 | insufficient_n |
| all_swing | 2 | 0 | 8 | -0.1689 | -0.0013 | 0 | insufficient_n |

- mode_matched: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -1.349 vs baseline -0.1689 (OOS exp -0.0314); (2) FAIL OOS net at 1.5x -2.2631 vs baseline -1.0947; (3) FAIL fold deltas 2.0644, -0.0779, 0, -1.1801, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 1 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.4461 | -2.6769.

- all_scalp: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -1.349 vs baseline -0.1689 (OOS exp -0.0314); (2) FAIL OOS net at 1.5x -2.2631 vs baseline -1.0947; (3) FAIL fold deltas 2.0644, -0.0779, 0, -1.1801, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 1 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.4461 | -2.6769.

- all_intraday: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -1.3218 vs baseline -0.1689 (OOS exp -0.0307); (2) FAIL OOS net at 1.5x -2.2352 vs baseline -1.0947; (3) FAIL fold deltas 2.0644, 0, 0, -1.1529, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 2 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 6 | 33% | -0.3192 | -1.9152.

- all_swing: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -0.1689 vs baseline -0.1689 (OOS exp -0.0038); (2) FAIL OOS net at 1.5x -1.0947 vs baseline -1.0947; (3) FAIL fold deltas -0.0013, 0, 0, 0, 0; (4) pass PBO 0.25 (4 of 4 splits); (5) FAIL 0 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 2 | 50% | 1.7191 | 3.4382.

## F. Order blocks as primary key levels (SMC_TOOLKIT)

No lookahead: passed (125 reads). not verified: no buy_pct field in the OB code on main.

### F1

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 579 (160) | 0.3522 | -13.0509 | 0.5211 | 207 | 17% | -0.1317 | -27.2712 | 544 | 56% | 0.2782 | 151.3646 |
| 15m | 604 (185) | -3.856 | -22.57 | -3.6871 | 115 | 10% | -0.6168 | -70.9373 | 566 | 55% | 0.27 | 152.8084 |
| 1h | 604 (186) | 4.2925 | -18.5481 | 4.4614 | 56 | 20% | -0.4242 | -23.7579 | 564 | 56% | 0.2887 | 162.8319 |
| 4h | 570 (170) | 0.4942 | -22.1392 | 0.6631 | 17 | 88% | 0.5389 | 9.1612 | 533 | 58% | 0.3326 | 177.2897 |
| 1D | 608 (186) | -1.0453 | -17.6639 | -0.8764 | 6 | 100% | 0.2952 | 1.7709 | 568 | 55% | 0.2821 | 160.2555 |
| mode_matched | 604 (183) | -5.497 | -17.144 | -5.3281 | 195 | 17% | -0.1456 | -28.3847 | 568 | 55% | 0.2821 | 160.2555 |

By volume_share tier (mode-matched, OB plans on their own): 0_25_to_0_5 20 | 5% | -0.9128 | -18.2563; ge_0_5 5 | 20% | -0.1352 | -0.6758; null 170 | 18% | -0.0556 | -9.4526.

- mode-matched: **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net -5.497 vs baseline -0.1689 (OOS exp -0.3926); (2) FAIL OOS net at 1.5x -5.9041 vs baseline -1.0947; (3) FAIL fold deltas -9.0864, -11.5399, 4.2903, -4.4567, 2.7032; (4) FAIL PBO 1 (1 of 4 splits); (5) pass 183 OOS events; (6) pass OB prefix check passed (125 reads).

### F2

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 329 (111) | -0.9356 | -1.7603 | -0.7667 | 313 | 58% | 0.0051 | 1.6027 | 312 | 56% | 0.2533 | 79.0419 |
| 15m | 291 (135) | -1.7686 | -4.0349 | -1.5997 | 268 | 52% | 0.0673 | 18.0249 | 267 | 54% | 0.3903 | 104.2108 |
| 1h | 253 (123) | 2.6595 | 1.0808 | 2.8284 | 238 | 32% | 0.7645 | 181.955 | 237 | 41% | 0.3574 | 84.7126 |
| 4h | 136 (114) | -6.2396 | 0.5399 | -6.0707 | 126 | 0% | -1.0432 | -131.4418 | 121 | 21% | -0.4775 | -57.7722 |
| 1D | 608 (186) | -6.6175 | 9.8513 | -6.4486 | 588 | 33% | 2.5797 | 1516.8399 | 568 | 55% | 0.2821 | 160.2555 |
| mode_matched | 402 (152) | 0.1442 | -0.7709 | 0.3131 | 375 | 53% | 0.0732 | 27.4494 | 376 | 51% | 0.2079 | 78.1678 |

By volume_share tier (mode-matched, OB plans on their own): 0_25_to_0_5 1 | 100% | 0.7609 | 0.7609; ge_0_5 14 | 7% | -0.8705 | -12.1866; lt_0_25 7 | 29% | -0.7285 | -5.0998; null 353 | 55% | 0.1246 | 43.9749.

- mode-matched: **hold** (failed 2, 4): (1) pass OOS net 0.1442 vs baseline -0.1689 (OOS exp 0.003); (2) FAIL OOS net at 1.5x -0.8107 vs baseline -1.0947; (3) pass fold deltas -2.1168, 3.1046, 1.1618, -3.2172, 1.6285; (4) FAIL PBO 0.75 (4 of 4 splits); (5) pass 152 OOS events; (6) pass OB prefix check passed (125 reads).

### F3

| OB timeframe | plans changed (OOS) | OOS net R | IS Δ | OOS Δ | changed: OB plan on own (n, win, exp, net) | changed: original plan on own |
|---|---|---|---|---|---|---|
| 5m | 309 (90) | -7.4036 | -6.2623 | -7.2347 | 83 | 19% | -0.3643 | -30.2405 | 294 | 57% | 0.2521 | 74.1175 |
| 15m | 305 (139) | -10.7532 | -11.3479 | -10.5843 | 61 | 15% | -0.5251 | -32.0287 | 282 | 54% | 0.3707 | 104.5459 |
| 1h | 252 (124) | -2.7497 | -6.0002 | -2.5808 | 45 | 0% | -1.0348 | -46.5669 | 236 | 42% | 0.3979 | 93.9112 |
| 4h | 98 (98) | 6.841 | 0 | 7.0099 | 0 | - | 0 | 0 | 86 | 20% | -0.4737 | -40.738 |
| 1D | 608 (186) | 0 | -18.4269 | 0.1689 | 9 | 100% | 5.3077 | 47.7695 | 568 | 55% | 0.2821 | 160.2555 |
| mode_matched | 409 (154) | -8.7678 | -13.1015 | -8.5989 | 120 | 23% | -0.4801 | -57.607 | 384 | 52% | 0.2244 | 86.1783 |

By volume_share tier (mode-matched, OB plans on their own): 0_25_to_0_5 18 | 11% | -0.7052 | -12.6941; ge_0_5 6 | 17% | -0.5014 | -3.0084; null 96 | 25% | -0.4365 | -41.9045.

- mode-matched: **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net -8.7678 vs baseline -0.1689 (OOS exp -0.3812); (2) FAIL OOS net at 1.5x -9.3562 vs baseline -1.0947; (3) FAIL fold deltas -5.6786, -9.7754, -1.2494, -7.6596, 3.6813; (4) FAIL PBO n/a (4 of 4 splits dropped); (5) pass 154 OOS events; (6) pass OB prefix check passed (125 reads).

## G. Minimum net RRR 2.0 at the chosen target

Kept 211, dropped 409 (123 OOS). Portfolio: all 42 | 33% | 0.2919 | 12.2597; IS 21 | 43% | 0.6469 | 13.5847; OOS 21 | 24% | -0.0631 | -1.325; IS Δ -4.8422, OOS Δ -1.1561. Ladder 1x 12.2597, 1.5x 11.2458, 2x 10.2316. Dropped on their own 378 | 62% | 0.0807 | 30.5091.

| mode | decisions | kept | net > 2 share | gross >= 2 share | kept on own | dropped on own |
|---|---|---|---|---|---|---|
| intraday | 50 | 37 | 0.74 | 0.8 | 36 | 17% | -0.2558 | -9.2083 | 13 | 62% | 0.7462 | 9.7002 |
| scalp | 546 | 151 | 0.2766 | 0.2784 | 140 | 49% | 0.9033 | 126.4564 | 364 | 62% | 0.06 | 21.8458 |
| swing | 21 | 20 | 0.9524 | 1 | 20 | 40% | 0.4779 | 9.5575 | 1 | 0% | -1.0369 | -1.0369 |
| range | 3 | 3 | 1 | 1 | 3 | 67% | 1.6244 | 4.8732 | 0 | - | 0 | 0 |

- **hold** (failed 1, 2, 3, 4): (1) FAIL OOS net -1.325 vs baseline -0.1689 (OOS exp -0.0631); (2) FAIL OOS net at 1.5x -1.9297 vs baseline -1.0947; (3) FAIL fold deltas 2.5338, -5.5765, -1.9463, -5.5552, 5.5646; (4) FAIL PBO n/a (no grid); (5) pass 123 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read.

## H. Modes by timeframe playground

| mode | decisions kept | blocked (cadence / quorum / reward) | blocked OOS | all net R | OOS net R | IS Δ | OOS Δ | verdict |
|---|---|---|---|---|---|---|---|---|
| scalp | 609 | 11 (0 / 11 / 0) | 5 | 16.871 | -2.2492 | 0.6933 | -2.0803 | insufficient_n |
| intraday | 66 | 554 (480 / 4 / 70) | 170 | 13.0193 | -0.2411 | -5.1665 | -0.0722 | hold |
| swing | 12 | 608 (583 / 2 / 23) | 192 | 0.6238 | -2.069 | -15.7341 | -1.9001 | hold |

- scalp: **insufficient_n** (failed 1, 2, 3, 5): (1) FAIL OOS net -2.2492 vs baseline -0.1689 (OOS exp -0.0549); (2) FAIL OOS net at 1.5x -3.101 vs baseline -1.0947; (3) FAIL fold deltas 1.0267, -0.3334, 1.0187, -1.1801, -0.9002; (4) pass PBO 0 (4 of 4 splits); (5) FAIL 5 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 11 | 45% | -0.2038 | -2.2413.

- intraday: **hold** (failed 1, 2, 3): (1) FAIL OOS net -0.2411 vs baseline -0.1689 (OOS exp -0.0201); (2) FAIL OOS net at 1.5x -0.5419 vs baseline -1.0947; (3) FAIL fold deltas 3.0833, -6.3819, -4.4238, -1.8591, 5.3615; (4) pass PBO 0 (4 of 4 splits); (5) pass 170 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 512 | 58% | 0.2722 | 139.3788.

- swing: **hold** (failed 1, 2, 3): (1) FAIL OOS net -2.069 vs baseline -0.1689 (OOS exp -1.0345); (2) FAIL OOS net at 1.5x -2.1035 vs baseline -1.0947; (3) FAIL fold deltas -1.1943, -9.4404, -7.6553, -4.2901, 5.9646; (4) pass PBO 0 (4 of 4 splits); (5) pass 192 OOS events; (6) pass recorded at decision time (the council's confidence / the witness cards), no bar after the close is read. Blocked on their own 565 | 56% | 0.2807 | 158.6007.
