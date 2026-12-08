# AG1 Part A: agent re-test on fresh data (cryptophys.ag1-agent-retest.v1)

Window 2026-12-02T00:00:00.000Z to 2026-12-04T21:45:00.000Z. 281 decisions (91 non-WAIT, 91 valid plans). Live on the window: zone_pullback, sweep_reversal, breakout_retest, range_fade, pattern_peaks, pattern_lines, pattern_bars, pattern_legs, pattern_event, orb_breakout. Read-only; no live change.

Baseline (the engine's decisions, one open per side): 22 | 32% | -0.4481 | -9.8588 (n, win, mean R, net R).

| Agent | class | plan bars (status) | own setups | own n / win / mean R / net R | ledger setups | ledger n / win / mean R / net R | record n, mean R | last 10 / 15 / 20 / 30 |
|---|---|---|---|---|---|---|---|---|
| zone_pullback | continuation | live 394 | 313 | 293 | 54% | -0.0617 | -18.0762 | 65 | 57 | 40% | -0.3729 | -21.2544 | 523, 0.1599 | -0.0974 / -0.0145 / -0.0329 / -0.011 |
| sweep_reversal | reversal | live 65 | 59 | 58 | 50% | 0.0133 | 0.7742 | 10 | 10 | 50% | -0.1263 | -1.2629 | 61, 0.2021 | -0.0028 / 0.2077 / 0.1199 / 0.072 |
| breakout_retest | continuation | live 153 | 120 | 53 | 43% | 0.0965 | 5.1138 | 35 | 15 | 33% | -0.2958 | -4.4365 | 168, 0.0221 | -0.0879 / -0.0586 / -0.1439 / -0.196 |
| range_fade | reversal | live 31, shadow 46 | 52 | 43 | 23% | -0.45 | -19.3486 | 12 | 10 | 0% | -1.0568 | -10.5684 | 47, -0.006 | -0.7 / -0.6667 / -0.55 / -0.0478 |
| pattern_peaks | reversal | live 38 | 14 | 10 | 60% | 0.3888 | 3.8877 | 4 | 1 | 100% | 1.2101 | 1.2101 | 59, 0.0826 | 0.1253 / 0.0835 / 0.0627 / 0.0418 |
| pattern_lines | continuation | live 5, shadow 45 | 28 | 10 | 30% | 0.1574 | 1.5741 | 8 | 2 | 50% | 0.5369 | 1.0738 | 48, -0.014 | -0.2 / -0.1333 / -0.1 / 0.0443 |
| pattern_curve | reversal | shadow 10 | 6 | 3 | 33% | -0.1895 | -0.5684 | 0 | 0 | - | 0 | 0 | 40, -0.1 | -0.4 / -0.2667 / -0.2 / -0.1333 |
| pattern_bars | reversal | live 3, shadow 10 | 5 | 4 | 25% | -0.5394 | -2.1577 | 3 | 3 | 33% | -0.3805 | -1.1415 | 6, -0.5 | - / - / - / - |
| pattern_pole | continuation | none | 0 | 0 | - | 0 | 0 | 0 | 0 | - | 0 | 0 | 0, - | - / - / - / - |
| pattern_gaps | reversal | none | 0 | 0 | - | 0 | 0 | 0 | 0 | - | 0 | 0 | 0, - | - / - / - / - |
| pattern_legs | continuation | live 1 | 1 | 1 | 100% | 1.2174 | 1.2174 | 0 | 0 | - | 0 | 0 | 10, -0.2 | -0.2 / - / - / - |
| pattern_event | continuation | live 29 | 10 | 8 | 100% | 1.0905 | 8.7242 | 7 | 5 | 100% | 1.0717 | 5.3586 | 12, 0.4998 | 0.4829 / - / - / - |
| pattern_inside | continuation | shadow 16 | 12 | 9 | 44% | 0.0211 | 0.19 | 1 | 0 | - | 0 | 0 | 39, -0.0948 | -0.3 / -0.3333 / -0.25 / -0.0566 |
| orb_breakout | continuation | live 17, shadow 35 | 31 | 3 | 67% | 0.9533 | 2.8598 | 6 | 1 | 100% | 0.7926 | 0.7926 | 18, -0.1111 | 0 / -0.0667 / - / - |
| amd_distribution | reversal | shadow 55 | 31 | 7 | 100% | 0.8795 | 6.1566 | 6 | 4 | 100% | 1.1595 | 4.6379 | 8, 0.3878 | - / - / - / - |
| amd_distribution_15r | reversal | shadow 8 | 7 | 0 | - | 0 | 0 | 1 | 0 | - | 0 | 0 | 1, 0 | - / - / - / - |
| ict_sweep_mss | continuation | none | 0 | 0 | - | 0 | 0 | 0 | 0 | - | 0 | 0 | 0, - | - / - / - / - |

## Each non-live agent switched live (what it would have changed)

| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked veto | WAIT sides newly passing (not replayed) | net R Δ |
|---|---|---|---|---|---|---|---|---|---|
| pattern_curve | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_pole | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_gaps | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_inside | 16 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| amd_distribution | 55 | 2 | 0 | 2 | 0 | 0 | 0 | 1 | 0 |
| amd_distribution_15r | 8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| ict_sweep_mss | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Leave-one-out for the current live set

| Agent | rows with a plan | changed | blocked quorum | blocked lean veto | blocked no agent | switched | unblocked veto | WAIT sides newly passing (not replayed) | net R Δ |
|---|---|---|---|---|---|---|---|---|---|
| zone_pullback | 231 | 5 | 1 | 3 | 0 | 0 | 1 | 0 | 0 |
| sweep_reversal | 65 | 10 | 1 | 0 | 1 | 7 | 1 | 1 | 1.3896 |
| breakout_retest | 153 | 15 | 4 | 9 | 0 | 2 | 0 | 3 | 0.7795 |
| range_fade | 77 | 7 | 0 | 4 | 0 | 2 | 1 | 0 | 1.0683 |
| pattern_peaks | 38 | 4 | 0 | 0 | 1 | 2 | 1 | 1 | 0 |
| pattern_lines | 50 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |
| pattern_bars | 13 | 2 | 1 | 0 | 0 | 1 | 0 | 0 | 0 |
| pattern_legs | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pattern_event | 29 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| orb_breakout | 50 | 1 | 0 | 0 | 1 | 0 | 0 | 3 | 0 |

## The AG1 policy in record on this data (return window 20, at most 3 returns a week)

| Agent | status | pinned | reason |
|---|---|---|---|
| zone_pullback | live | yes | the default agent: always live (load-bearing, PR-RFC1 §A) |
| sweep_reversal | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| breakout_retest | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| range_fade | suspended | no | suspended (Aether): 12 of 20 fresh setups since 2026-12-02 |
| pattern_peaks | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| pattern_lines | suspended | yes | breaker: -0.013R per setup over 50 setups (the owner's pin; back when the record is no longer negative) |
| pattern_curve | suspended | no | suspended (Aether): 0 of 20 fresh setups since 2026-12-02 |
| pattern_bars | suspended | no | suspended (Aether): 3 of 20 fresh setups since 2026-12-02 |
| pattern_pole | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| pattern_gaps | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| pattern_legs | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| pattern_event | live | yes | the owner's pin (STRATEGY_AGENTS_LIVE): never moved by the policy, only by the breaker |
| pattern_inside | suspended | no | suspended (Aether): 1 of 20 fresh setups since 2026-12-02 |
| orb_breakout | suspended | no | suspended (Aether): 6 of 20 fresh setups since 2026-12-02 |
| amd_distribution | suspended | no | suspended (Aether): 6 of 20 fresh setups since 2026-12-02 |
| amd_distribution_15r | suspended | no | suspended (Aether): 1 of 20 fresh setups since 2026-12-02 |
| ict_sweep_mss | suspended | no | suspended (Aether): 0 of 20 fresh setups since 2026-12-02 |

- own_plans: every plan the agent recorded on a decision bar of the window, both sides, joined into setups and simulated on its own (no one-per-side rule), net of costs.
- ledger: its live plan_setups opened on the window (the decided side only), re-simulated with costs.
- records: the plan learner's control-arm R (gross) of its resolved live setups, cumulative and over the last N, as the AG1 policy reads them.
- add_as_live / leave_one_out: RFC1's differential replay (agentsConsensus with and without the change; the quorum and the A6 veto re-run; the selection replaced by the next candidate or speaker). A WAIT side that newly passes the quorum is counted, not traded (the council's choice is not replayable).
