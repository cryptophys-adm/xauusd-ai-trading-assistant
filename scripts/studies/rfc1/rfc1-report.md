# PR-RFC1: agent audit, confidence calibration, AMD/SMC guards and HTF weighting (report, 2026-12-02)

This is xauusd#798 PR-RFC1. The study is offline and read-only, and it changes nothing live:

- No diff under `src/` or `local-engines/`, so the ENGINE hashes stay main's.
- The inputs are read-only D1 SELECTs (`engine_decisions`, `plan_setups`, `witness_weighting_state`, `weighting_states`) and KV GETs (the 5m, 15m, 1H and 4H series). They were kept in a scratch directory, never in the repository.
- This report holds counts, R, times and verdicts only.
- The full tables are in [`rfc1-replay-appendix.md`](rfc1-replay-appendix.md). The sensitivity run that stops before the 11-30 switch is in [`rfc1-replay-appendix-until-2026-11-30.md`](rfc1-replay-appendix-until-2026-11-30.md).

**The bar** was pre-registered in [`PREREGISTRATION.md`](PREREGISTRATION.md) (commit 725ed82) and in the PR body, before any analysis ran. A `promote_candidate` needs all six conditions:

1. **OOS net R above the baseline.** For an additive rule, (baseline ∪ rule) must beat the baseline and the rule's own expectancy must be > 0.
2. **It holds at 1.5× cost.**
3. **≥ 3 of 5 positive walk-forward folds** (purged, 1-day embargo).
4. **PBO ≤ 0.5.** A rule with no grid fails this condition.
5. **≥ 20 OOS events.**
6. **No lookahead.**

The split is a 60/40 chronological cut. The costs are `DEFAULT_REALISTIC_COST_MODEL`, where a round trip is spread + commission + 2 × slippage (SL-D3), stressed on the 1× / 1.5× / 2× ladder. A `promote_candidate` changes nothing by itself: live wiring is PR-RFC2/RFC3, behind a switch and with the owner's word.

## Verdicts

| Cell | Verdict | Failed | Read |
|---|---|---|---|
| B min_confidence 0.50 | insufficient_n | 1, 2, 3, 5 | 3 OOS blocks |
| B min_confidence 0.55 | hold | 3 | |
| B min_confidence 0.60 | hold | 3 | |
| **B min_confidence 0.65** | **promote_candidate** | none | **Confounded by the 11-30 council-model switch; `hold` (and worse than baseline) before it. Do not act on it.** |
| C MANIPULATION_ACTIVE block | hold | 4 (no grid → no PBO) | Positive OOS, and the blocked decisions lose on their own; it fails condition 3 too before 11-30. |
| **D-all (5m BOS on every decision)** | **promote_candidate** | none | **Not credible: the 516 blocked decisions are profitable on their own (+0.21 R each); the gain is a one-per-side portfolio effect on 11 OOS trades; `hold` before 11-30.** |
| D-cont (continuation only) | hold | 1, 2, 3, 4 | |
| D-rev (reversals by sweep / CHoCH) | hold | 4 | `hold` (1, 2, 3, 4) before 11-30. |
| E mode-matched weights | insufficient_n | 1, 2, 3, 5 | 1 OOS block |
| E all-scalp / all-intraday / all-swing | insufficient_n | 1, 2, 3, 5 | 0 to 2 OOS blocks |
| F1 OB entry and stop (mode-matched) | hold | 1, 2, 3, 4 | OOS −5.50 vs −0.17 |
| F2 OB target (mode-matched) | hold | 2, 4 | OOS +0.14 vs −0.17; fails 1.5× and PBO (0.75) |
| F3 F1 + F2 (mode-matched) | hold | 1, 2, 3, 4 | OOS −8.77 |
| G net RRR > 2.0 at the chosen target | hold | 1, 2, 3, 4 (no grid) | Portfolio worse; see the scalp note |
| H scalp (15m cadence, M15 TF witness) | insufficient_n | 1, 2, 3, 5 | 5 OOS blocks |
| H intraday (1H cadence, H1 + H4) | hold | 1, 2, 3 | |
| H swing (4H cadence, H4 + D1) | hold | 1, 2, 3 | |

**Bottom line.** No cell is a promotion I would back. F, G and H (added at the orchestrator's request, pre-registered at 33b9fa2) are all `hold` or `insufficient_n`, both on the full window and before 11-30.

The two cells that clear the bar fail on inspection:

- **The 0.65 floor** is the council-model switch in disguise.
- **D-all** contradicts its own per-decision evidence.

Both fall back to `hold` / `insufficient_n` on the data before 2026-11-30.

**The strongest real signal is C** (the MANIPULATION_ACTIVE block). It loses only on the pre-registered rule that a gridless guard has no PBO. It also fails fold consistency (3) before 11-30. It is a candidate for `record` mode in PR-RFC2, not for `on`.

## Data

- **Bars.**
  - 15m: 2000 closed bars, 2026-11-02 to 12-02.
  - 5m: 5000 bars from 11-06.
  - 1H: 1000 bars; 4H: 500 bars.
- **Decisions.** 1619 decisions from 11-09: 620 non-WAIT, every one with a valid plan.
- **Window.** The decision window runs 11-09T13:30Z to 12-02T12:45Z. The IS/OOS cut is at 11-23T08:15Z.
- **Plan setups.** 1910 rows: 954 live, 760 mode-shadow, 190 range_both, 6 pattern_fresh.
- **Baseline** (the engine's own decisions, one open per side, net of costs):

  | Set | Trades | Net R |
  |---|---|---|
  | All | 131 | +17.24 (+14.86 at 1.5×, +12.49 at 2×) |
  | IS | 86 | +18.43 |
  | OOS | 44 | −0.17 |

- **Replay fidelity.**
  - The recomputed quorum check matches the recorded one on 3229 of 3238 side checks.
  - The recomputed agents' consensus lean matches the recorded STRATEGY_AGENTS card on 1121 of 1143 rows (within 0.01).
  - The point-in-time AMD replay matches the recorded AMD state on 98 of 98 bars, and the reclaimed flag on 27 of 27 MANIPULATION bars. These cover only 12-01 onward, because the engine has recorded AMD only since then.

**The 11-30 switch.** On 2026-11-30 two things changed together, so their effects cannot be separated:

- The 15m feed moved from TV to MT5.
- The council's model changed (the record's `model` field; the report labels models by first use, not by name).
  - `council_model_1` made 534 non-WAIT decisions from 11-09 to 11-30. Mean confidence 0.75; closed decisions won 60%.
  - `council_model_3` made 77 from 11-30. Mean confidence 0.51; closed decisions won **19%** (68 closed).

Every finding below was re-run with `--until 2026-11-30T00:00Z`.

## A. Strategy agents (descriptive; the pruning evidence for PR-RFC3)

**How the code is built.**

- STRATEGY_AGENTS is **one** witness: weight 0.1667 in `WITNESS_WEIGHTS`, and 0.1263 in the extended set that 1517 of the decisions recorded. So any double-counting of correlated agents happens inside `agentsConsensus`, not across the quorum.
- `pattern_event` is Bulkowski's release family (dead-cat bounce, release surprise, release flag). It is not news trading.
- `pattern_gaps` includes island reversals.
- `harmonic_prz` and `trend_confirmation` are not in `AGENT_IDS` on main, so they are not measured.

**Two views per agent**, both net of costs (full table in the appendix):

- **Own plans.** Every plan the agent recorded on a decision bar, both sides, joined into setups and simulated on their own.
- **Ledger.** Its live `plan_setups`: the decided side only, re-simulated with costs.

| Agent | Own plans: n, win, mean R, net R (OOS n / net) | Ledger: n, mean R, net R | Leave-one-out: decisions changed, Δ net R (all / OOS) |
|---|---|---|---|
| zone_pullback | 1314, 55%, −0.03, −41.7 (461 / −36.0) | 471, **+0.28**, +131.7 | 302, **−10.69** / +1.25 |
| sweep_reversal | 324, 46%, −0.06, −20.6 (138 / −19.0) | 56, +0.28, +15.4 | 55, −4.00 / −3.29 |
| breakout_retest | 334, 39%, −0.04, −13.3 (178 / −9.3) | 87, +0.22, +18.8 | 81, −0.87 / −3.84 |
| range_fade | 178, 29%, **−0.21**, −37.6 (115 / −34.4) | 32, **−0.28**, −8.8 | 52, +0.63 / +0.92 |
| pattern_peaks | 54, 43%, +0.08, +4.1 (22 / +1.6) | 10, +0.61, +6.1 | 30, +1.22 / +0.12 |
| pattern_lines | 38, 26%, −0.03, −1.0 (11 / +9.5) | 8, +0.02, +0.1 | 20, −3.65 / −2.86 |
| pattern_curve | 19, 32%, −0.25, −4.8 (12 / +0.6) | 6, −1.02, −6.1 | 13, +1.87 / 0 |
| pattern_bars | 5, 20%, −0.62, −3.1 | 2, −1.02, −2.0 | 1, 0 |
| pattern_legs | 13, 62%, +0.29, +3.8 (4 / −1.2) | 5, +0.20, +1.0 | 1, 0 |
| pattern_event | 2, 100%, +1.43, +2.9 | 3, +1.47, +4.4 | 3, 0 |
| pattern_inside | 119, 24%, **−0.11**, −12.7 (52 / −9.7) | 20, −0.12, −2.3 | 13, +0.25 / 0 |
| orb_breakout | 14, 7%, **−0.90**, −12.6 (14 / −12.6) | 5, −0.63, −3.1 | 5, 0 |
| amd_distribution (shadow) | 4, 0%, −1.06, −4.3 | 0 | 0 (shadow: never speaks) |
| amd_distribution_15r (shadow) | 2, 0%, −1.08, −2.2 | 0 | 0 (shadow) |
| pattern_pole | no plan in the window | — | — |
| pattern_gaps | no plan in the window | — | — |

**Readings.**

- **The council adds value over the agents' raw plans.** zone_pullback's own plans (both sides, every bar) lose −0.03 R per setup. Its ledger setups (the side the engine decided) earn +0.28 R. The same holds for sweep_reversal and breakout_retest.
- **zone_pullback is load-bearing.** Without it the consensus changes 302 decisions and the portfolio loses 10.7 R. sweep_reversal (−4.0 R) and pattern_lines (−3.6 R) also help.
- **Consistently negative on both views:**
  - range_fade (own −0.21 on 178; ledger −0.28 on 32);
  - pattern_inside (own −0.11 on 119; ledger −0.12 on 20);
  - orb_breakout (own −0.90 on 14, all OOS);
  - pattern_curve and pattern_bars (small n).
- **Removing a pattern agent moves little.** Each pattern agent moves the portfolio by at most ±3.7 R. Removing pattern_curve (+1.9), pattern_peaks (+1.2) or pattern_inside (+0.25) is mildly positive. These are point estimates on one month, not bar-tested rules.
- **Too little data to judge:**
  - pattern_pole and pattern_gaps (no plan);
  - pattern_event (2 to 3 trades);
  - pattern_bars and pattern_legs (≤ 13);
  - the two AMD agents (shadow, 2 to 4 trades).

  The RFC's reasons to retire pattern_event and pattern_gaps (a news-blackout conflict; rare gaps) are not supported by data either way. pattern_event is not a news trade.
- **Side-vote correlation is low.**
  - The only pair above |0.4| is amd_distribution with amd_distribution_15r (0.50). They are the same setup family, as the RFC says.
  - breakout_retest votes against sweep_reversal (−0.37) and range_fade (−0.36): they are opposed, not redundant.
  - Every pattern pair is below |0.25|.
- **Daily outcomes are correlated** among zone_pullback, sweep_reversal and range_fade (0.62 to 0.71). This is the shared market day, not shared votes.

## B. Confidence calibration and min_confidence

- **Calibration.** Over 577 closed decisions (each scored on its own): ECE **0.175**, Brier 0.257. OOS: ECE 0.282.
  - The council is over-confident everywhere. The 0.50 to 0.65 bins won 19% to 26%; the 0.75 to 0.80 bin won 64%.
  - The RFC's own precondition for raising `min_confidence` (ECE ≤ 0.05) **is not met**.
- **min_confidence is 0.40 on every recorded decision** (the baseline). The confidence distribution is bimodal by council model (see Data).

| Floor | Decisions kept | Blocked OOS | OOS net R (baseline −0.17) | IS Δ | Verdict |
|---|---|---|---|---|---|
| 0.40 | 620 | 0 | −0.17 | 0 | baseline |
| 0.50 | 616 | 3 | −1.35 | −0.48 | insufficient_n |
| 0.55 | 557 | 62 | +6.63 | −0.48 | hold (3) |
| 0.60 | 533 | 83 | +3.11 | −0.48 | hold (3) |
| 0.65 | 510 | 95 | +8.71 (1.5×: +8.26) | −0.28 | **promote_candidate** |

**Why 0.65 must not be acted on:**

- Its 95 OOS blocks all fall from 11-23 on. About 80 of the non-WAIT decisions below 0.65 date from 11-30 or later, after the council model changed. That model's confidence sits at about 0.51 on every trade.
- In-sample, every floor is slightly worse than the baseline. The OOS gain comes from fold 5 (+11.5 R) alone.
- Before 11-30, the 0.65 floor is `hold`, with OOS Δ **−1.89 R**.
- The ADR-0021 validator fails it (bootstrap CI low −0.24; information only).

So what the floor really measures is "skip the new council model's decisions". That model's closed decisions won 19%, which is a finding for the owner in its own right. It is not a calibrated confidence floor. Recalibrate per model (ECE ≤ 0.05) before any floor moves.

## C. MANIPULATION_ACTIVE hard block (guard)

The guard blocks every decision while the point-in-time AMD replay reads MANIPULATION with the sweep not reclaimed, in either direction.

- **What it blocks.** 99 decisions, 43 of them OOS.
  - The blocked decisions on their own: 87 closed, 39% won, **−0.26 R each** (−22.2 R).
  - Those with the manipulation's direction: −0.71 R on 14. Those against it: −0.17 R on 73.
- **Portfolio.** OOS net +4.08 against −0.17 (+3.29 at 1.5×). Folds +1.03, −2.71, −2.08, +2.54, +5.14 (3 of 5 positive). IS Δ −1.35.
- **Verdict: `hold`.** It fails only condition 4: with no grid, there is no PBO. That was pre-registered.
- **Before 11-30:** OOS Δ +3.21, but it fails conditions 3 and 4.
- **No lookahead:** passed (AMD replay prefix check).
- **Not rebuilt:** lens B and GMI corroboration (null in the replay, as in #786).

## D. SMC 5m confirmation (`smcConfirm5m`, pinned SMC_V1 tiers)

**Setup.**

- Grid: n ∈ {3, 6} closed 5m bars × tier ∈ {internal (k = 2), swing (k = 5)}. The config is chosen on in-sample net R and then frozen.
- In every variant, the in-sample choice is the pinned `SMC_CONFIRM_RULE` (n3 / internal).
- A confirmed decision acts from the confirmation bar; `missing` blocks; `unread` passes.
- The decisions by the class of their chosen agent:
  - continuation 560 (zone_pullback 509);
  - reversal 60 (sweep_reversal 32, range_fade 16, pattern_peaks 11, pattern_bars 1).
- No lookahead: passed (992 reads on series cut at each window's end, 0 mismatches).

**Variants.**

- **D-all** (every decision): **promote_candidate on the bar, but not credible.**
  - It blocks 516 of 620 decisions (165 OOS); 90 are confirmed.
  - The blocked decisions on their own: 493 closed, +0.21 R each, **+101 R in total**. The guard removes winning decisions.
  - Its portfolio's OOS +9.36 R comes from 11 trades. With far fewer signals, the one-open-per-side rule takes different, later trades. That is portfolio composition, not an edge of the confirmation.
  - IS Δ −7.33. Folds +0.04, −7.81, −1.05, +3.82, +9.28: the third "positive" fold is +0.04.
  - Before 11-30: `hold` (folds −5.89, +2.59, −5.07, −5.35, +9.87).
  - The validator fails it (35 trades in all, under its 100-sample floor).
- **D-cont** (continuation only, reversals exempt): **hold** (1, 2, 3, 4). OOS −0.84 vs −0.17; PBO 0.75.
- **D-rev** (continuation by the BOS rule; reversals by a 5m wick / EQH-EQL sweep from 45 minutes before the close, or a CHoCH/CHoCH+):
  - **hold** (4). OOS +2.63 vs −0.17. Folds pass (+0.04, −7.21, +0.64, −0.39, +6.76). PBO 0.75.
  - Before 11-30: hold (1, 2, 3, 4).
  - The 60 reversal decisions: 24 confirmed, 36 missing.

**Reading.** A 5m structure confirmation removes more winners than losers on this window. The strategy-aware split (D-cont, D-rev) does not rescue it. Keep `SMC_CONFIRM_MODE` off, or at most `record`.

## E. Horizon-matched quorum weights

**Weights.** Each decision's recorded witness cards are re-weighted to the RFC section-4 buckets. Within a bucket, each witness keeps its share.

| Mode | Core (M15, strategy, strategy agents, key levels, regime, session, positioning, liquidity) | H1 | HTF (D1, H4, trend-TF, news, macro, macro drivers, calendar) |
|---|---|---|---|
| scalp | 65% | 20% | 15% |
| intraday / range | 60% | 25% | 15% |
| swing | 42.5% (H1 in the core) | — | 57.5% |

The RFC's intraday row labels the 25% column both "H1" (the header) and "(H4)" (the cell). This study used H1; not verified the other way.

**Results.** The quorum is re-run against the recorded weights (a differential replay: only a pass/fail flip counts).

| Set | Traded decisions blocked (OOS) | WAIT sides newly passing (not replayable) | OOS Δ net R | Verdict |
|---|---|---|---|---|
| mode-matched | 6 (1) | 31 | −1.18 | insufficient_n |
| all scalp | 6 (1) | 35 | −1.18 | insufficient_n |
| all intraday | 6 (2) | 29 | −1.15 | insufficient_n |
| all swing | 2 (0) | 8 | 0 | insufficient_n |

**Readings.**

- The quorum rarely binds. Of 1614 blocked sides on WAIT rows, the quorum alone blocked 272.
- The weights change almost no traded decision. Their effect would fall on the WAIT sides they newly let through. The council's choice there cannot be replayed, so those sides are counted, not traded.
- **Tuned weights: not verified.** `witness_weighting_state` and `weighting_states` are empty in D1. The decisions record `weights_source` `default` on 1433 rows, `aether_adaptive` on 21, and none on 165. So only the recorded (static) weights could be replayed.

## F. Order blocks as primary key levels (`analyzeSmc`, `SMC_TOOLKIT`)

**Setup.**

- OBs are read point-in-time: the newest 500 closed bars of each timeframe at the decision's close, active OBs only.
- No lookahead: passed (125 prefix reads).
- Where no usable OB exists, the decision keeps its own plan.

**How to read the "on their own" figures.** They score each changed decision's trade alone, without the one-per-side rule. Consecutive decisions repeat one move, so these are sums over overlapping trades, not a P&L.

| Variant | Mode-matched portfolio OOS (baseline −0.17) | OB plans on their own vs original plans on their own (changed decisions) | Verdict |
|---|---|---|---|
| F1 entry and stop at the OB | −5.50 (IS Δ −17.1) | −0.15 R on 195 fills vs +0.28 R on 568 | hold (1, 2, 3, 4) |
| F2 target at the opposing OB | +0.14 (IS Δ −0.77) | +0.07 R on 375 vs +0.21 R on 376 | hold (2, 4) |
| F3 both | −8.77 (IS Δ −13.1) | −0.48 R on 120 vs +0.22 R on 384 | hold (1, 2, 3, 4) |

**Readings.**

- **The OB entry rarely fills, and loses when it does.** The 15m-close decisions mostly sit above a demand OB (or below a supply OB), so a limit at its proximal edge fills on about a third of them. The fills are adverse: −0.13 to −0.62 R on the 5m, 15m and 1H OBs.
  - The 4H and 1D OB entries are positive (+0.54 on 17, +0.30 on 6), but n is tiny.
- **The OB targets by timeframe:**
  - The 1H OB target is the only positive cell (portfolio OOS Δ +2.83).
  - The 4H target loses on every fill (0% win on 126).
  - The 1D target is far away. Its "+1517 R on their own" is the overlapping-sum artefact above, held to the 72-hour exit in a trending month. As a portfolio it is −6.6 R OOS.
- **By `volume_share` tier** (mode-matched F1, OB plans on their own):
  - null: 170 trades, −0.06 R;
  - 0.25 to 0.5: 20 trades, −0.91 R;
  - ≥ 0.5: 5 trades, −0.14 R.

  Most OBs have no share. The share needs MT5 tick volume on every bar, and the series is TV-sourced before 11-30. No tier is positive.
- **`buy_pct`: not verified.** There is no such field in the OB code on main.
- **Before 11-30:** F1, F2 and F3 are all `hold`, and below that window's baseline (+5.51 OOS).

**Reading.** As implemented here, the OB as the primary entry level would have hurt this month. A 1H opposing OB as the target is the one cell worth a pre-registered re-test.

## G. A minimum net RRR of 2.0 at the chosen target (the owner's Omega policy)

**Kept and dropped.** 211 decisions are kept and 409 dropped (123 of the dropped are OOS).

**Portfolio** (one per side):

| Set | Trades | Net R |
|---|---|---|
| All | 42 | +12.26 (baseline +17.24) |
| IS | 21 | +13.58 |
| OOS | 21 | −1.33 (baseline −0.17) |

At 1.5× it is +11.25; at 2× +10.23. **Verdict: `hold`** (1, 2, 3, 4). There is no grid, so condition 4 fails, as pre-registered. Before 11-30 it is also `hold` (OOS +1.43 vs +5.51).

| Mode | Decisions | Net > 2R reachable | Gross ≥ 2R | Kept, on their own | Dropped, on their own |
|---|---|---|---|---|---|
| scalp | 546 | **27.7%** | 27.8% | **+0.90 R × 140** | +0.06 R × 364 |
| intraday | 50 | 74% | 80% | −0.26 R × 36 | +0.75 R × 13 |
| swing | 21 | 95% | 100% | +0.48 R × 20 | −1.04 R × 1 |
| range | 3 | 100% | 100% | +1.62 R × 3 | — |

**Plainly:**

- **Scalp.** Only about 28% of scalp decisions have a nearest-level target that reaches 2R net, so the rule would remove about 72% of scalp entries. The scalp decisions that do reach 2R earned far more per decision (+0.90 R; +1.10 R before 11-30) than the rest (+0.06 R).
  - The portfolio still loses because a 2R-plus trade holds the side longer and the one-per-side rule skips what follows. The kept set is 42 trades against 131.
- **Intraday.** The rule keeps the losers (−0.26 R) and drops the winners (+0.75 R), on small n.
- **What this means for applying the policy.** Applied as a hard filter on today's 15m engine, it lowers the net R of the month. The per-decision scalp evidence suggests it works better as a priority or size rule (prefer ≥ 2R net plans) than as a blanket filter. That would need its own pre-registered test.
- **Not verified:** which decisions Omega itself would have taken (its own gates are not replayable). All engine decisions are used.

## H. Modes by timeframe playground

Each mode is replayed on every recorded decision, with:

- its cadence: scalp 15m, intraday 1H closes, swing 4H closes;
- only its playground's timeframe witnesses: M15 / H1+H4 / H4+D1 (the others unchanged);
- its own `MODE_THRESHOLDS`, including min_rrr.

| Mode | Decisions kept (of 620) | Blocked: cadence / quorum / reward | All net R (today +17.24) | OOS net R (today −0.17) | Verdict |
|---|---|---|---|---|---|
| scalp | 609 | 0 / 11 / 0 | +16.87 | −2.25 | insufficient_n (5 OOS blocks) |
| intraday | 66 | 480 / 4 / 70 | +13.02 | −0.24 | hold (1, 2, 3) |
| swing | 12 | 583 / 2 / 23 | +0.62 | −2.07 | hold (1, 2, 3) |

**Readings.**

- **The cadence does nearly all the blocking.** Restricting the timeframe witnesses changes almost nothing (2 to 11 decisions).
- **The decisions intraday and swing would drop are profitable on their own:** +0.27 R × 512 and +0.28 R × 565. Before 11-30 all three are again `hold` / `insufficient_n`.
- **Not verified:**
  - The council's stance, confidence, plans and targets at a 1H, 4H or 1D close: only the 15m council ran. A real intraday or swing engine would make other decisions, not a subset of these.
  - 5m-cadence scalp decisions.
  - A playground timeframe's own key levels.

  H therefore measures only "today's decisions, thinned to the playground's cadence and timeframe rooms". It says little about a true multi-timeframe engine.

## Not verified

- **Tuned weights.** The tuned quorum weights per TF and regime could not be read (the D1 tables are empty). E covers the recorded static weights only.
- **WAIT flips.** A WAIT side that newly passes (in A and E) is counted, not traded: the council's stance and agent there are not replayable.
- **Leave-one-out replacements.** A replacement plan's reward guardrail (TP1-KZ, zone-ahead) is not re-checked. The A6 veto uses the classic rule (two-sided SV1b not modelled).
- **Agents not measured.**
  - `harmonic_prz` and `trend_confirmation` are not agents on main.
  - `pattern_pole` and `pattern_gaps` recorded no plan in the window.
  - `pattern_event`, `pattern_bars`, `pattern_legs` and the AMD agents have under 15 closed trades.
- **AMD inputs.** Lens B and GMI corroboration are not rebuilt in the AMD replay. The recorded AMD exists only from 12-01, so its fidelity check covers 98 bars.
- **5m status handling.** `unread` (9) and `waiting` (5, at the end of the data) decisions pass the confirmation.
- **D-rev's 45-minute sweep look-back** is a study choice.
- **Validator sensitivity.** The validator's 20% parameter-sensitivity check has no perturbations supplied, so the validator verdict is FAIL everywhere. Its DSR and bootstrap figures are information only, as pre-registered.
- **F, G and H items.** `buy_pct` (no such field); Omega's own gates in G; the council at other timeframes in H; OB `volume_share` is null wherever a bar is not MT5 tick volume (most of the window).
- **The 11-30 switch.** The feed switch (TV → MT5) and the council-model change on 11-30 coincide and cannot be separated. The `--until 2026-11-30` run is the sensitivity check.
- **Method changes after the first run.**
  - Before the first real-data run, the code fixed the D and E grids, the B floor grid and D-rev's look-back. The pre-registration did not fix them.
  - After the first run:
    - a bucket bug in E was fixed (the core bucket was weighted 0), so E's verdicts are from the corrected run;
    - the daily outcome correlation was limited to agents active on at least 5 days;
    - the per-model calibration split and the `--until` run were added.
  - No B, C or D rule changed.

## Recommendations for PR-RFC2 / RFC3 (no live change here)

1. **Raise the council-model finding with the owner first.** Since 11-30 the council's decisions won 19% (68 closed) at a flat ~0.51 confidence. Treat it as an incident. Do not answer it with a confidence floor.
2. **Leave `decision.min_confidence` at 0.40.** Calibrate per council model first. The RFC's ECE ≤ 0.05 gate fails (0.175).
3. **Put the MANIPULATION_ACTIVE block (C) in `record` mode** in PR-RFC2 and collect saved R and missed R. It needs a grid (or a fresh pre-registered single-config test with a PBO waiver agreed in advance) before it can be promoted.
4. **Keep `SMC_CONFIRM_MODE` off.** Neither the all-decisions nor the strategy-aware variant earns on a per-decision basis.
5. **Pruning (PR-RFC3).** Demote range_fade, pattern_inside, orb_breakout and pattern_curve to shadow on the evidence above, and re-test on fresh data. Keep zone_pullback, sweep_reversal and breakout_retest. Retire amd_distribution (base) in favour of the 15r variant only once either has n ≥ 20. Hold judgement on pattern_event, pattern_gaps and pattern_pole: there is no data.
6. **OBs (F).** Do not make the OB the primary entry level on this evidence. Re-test the 1H opposing OB as a target with a pre-registered design and MT5-volume history.
7. **Minimum net RRR 2.0 (G).** It is the owner's call. As a hard filter it costs net R this month and removes about 72% of scalp entries. Consider it as a priority or size rule and pre-register that test.
8. **Timeframe playgrounds (H).** They need a council that actually decides at 1H and 4H closes (a shadow run) before they can be measured. Thinning today's 15m decisions loses net R.
9. **Do not ship the horizon weights on this evidence.** E changes almost no traded decision and is `insufficient_n`. Its real effect is on WAITs, which needs a shadow (record) run to measure.

## Reproduce

```bash
node scripts/studies/rfc1/rfc1-replay.mjs --series <series.json> --d1 <d1.json> --overruled <overruled.json> \
  --out <report.json> --md <appendix.md> --experiments <dir> [--until 2026-11-30T00:00:00Z]
node scripts/studies/rfc1/rfc1-replay.mjs --smoke --no-validator   # plumbing only
```
