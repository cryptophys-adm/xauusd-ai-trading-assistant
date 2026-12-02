# AMD structure, AMD × SMC premium/discount and 5m confirmation replay: report (2026-12-02)

**Owner, 2026-12-02:**
- "tanpa menunggu shadow, lakukan compute replay backtest AMD structure dari data history"
- "prioritas juga pengerjaan SMC karena terbukti zona discount premium dikombinasikan dengan AMD structur menjadi reason decision/strategy/position yang paling valid dan kuat"
- If the AMD × SMC result is convincing enough, it can go live without waiting for ~100 events. The promotion bar below was fixed before C and A2 were run.
- "market structure akan menjadi key level untuk decision/strategy/posisi maka perlu ditambahkan tf 5m sebagai konfirmasi di semua keputusan" (rule D), and "AMD dan SMC menjadi penentu key level dan guardrail, tidak saja terlibat war room, concensus, maupun council".
- Rule E (AMD agrees with the decision's side, location ignored) was pre-registered by the orchestrator from the bucket table before it was run.

This study is offline and read-only. **No live change.** Any live wiring needs a separate PR and the owner's word.

## Verdict

**One rule reaches the pre-registered bar: D1, the 5m structure confirmation guard.** It is fragile (see below), so it is a candidate for `record` mode, not for `on`. Every other cell is `hold` or `insufficient_n`.

| Rule | Verdict | Conditions failed |
|---|---|---|
| A | insufficient_n | 1, 2, 3, 5 |
| B | insufficient_n | 1, 2, 3, 5 |
| A+B | hold | 1, 2, 3 |
| A2, 15m range | hold | 1, 2, 3 |
| A2, 1H range | hold | 1, 2, 3 |
| L, 15m range | hold | 1, 2, 3, 4 (L has no grid, so no PBO) |
| L, 1H range | hold | 1, 2, 3, 4 (L has no grid, so no PBO) |
| C, all four cells | insufficient_n | 1, 2, 3, 5 (3 to 6 OOS trades each) |
| E (AMD agrees with the side) | hold | 3 (1 of 5 folds positive) |
| **D1 (5m confirmation, n3/internal)** | **promote_candidate** | none |
| D2, 15m range | hold | 1, 2, 3 |
| D2, 1H range | hold | 1, 3 |
| D3 (5m CHoCH entry, additive) | insufficient_n | 1, 3, 5 (11 OOS trades) |

Apart from E and D1, every rule's out-of-sample net R is below the engine baseline's (+1.96 R).

**Bar correction.** The orchestrator corrected the bar at 06:4xZ, before any re-labelling: additive rules (B and C) are now judged on the baseline joined with the rule (one open per side), plus the rule's own OOS expectancy. No verdict changes under the corrected bar. B and C stay `insufficient_n` (under 20 OOS trades), and their joined portfolios are also below the baseline out-of-sample (B +1.22 R, C −1.13 to +0.58 R, against +1.96 R).

## Rule D1: what passed and how fragile it is

D1 takes a decision only if the 5m chart prints a BOS or CHoCH (internal tier, k=2) in its direction within 3 5m bars of its bar close. The decision is then re-opened at that confirmation, with its own entry, stop and target. Everything else becomes WAIT.

- **The bar on the full window:**
  - OOS net +11.46 R vs the baseline's +1.96 R; OOS expectancy +1.04 R per trade.
  - At 1.5× cost: +11.21 R vs +1.10 R.
  - Fold deltas: 0.04, −8.06, 2.52, 0.25, 7.18 (4 of 5 positive).
  - PBO 0.5, exactly at the limit.
  - 159 OOS blocked decisions.
  - The no-lookahead check passes on AMD, SMC and the 5m events.
- **Against chance:** D1's OOS net beats 200 seeded random subsets of 89 decisions with p = 0.015 (null median +1.06 R, 95th percentile +8.70 R).
- **Fragility:**
  - Every D1 config lowers net R in-sample. The chosen one (−7.6 R) was the least negative.
  - The OOS gain rests on 11 kept trades.
  - PBO sits at the 0.5 limit.
  - **On the TV-sourced window alone (to 2026-11-30 00:44Z), D1 is `hold`.** It fails condition 3 (2 of 5 folds positive), though its OOS delta stays positive (+3.2 R, permutation p = 0.02).
- **Selection vs timing.** A filter-only view keeps the same confirmed decisions at their original time. It is not tradable, since it uses the confirmation that comes after entry; it only separates the two effects. It beats the baseline in-sample (+22.4 R vs +18.4 R) and out-of-sample (+9.9 R, p = 0.03). So the 5m confirmation selects better decisions, and the later start is what costs D1 in-sample.
- **Reading:** 5m confirmation is the first rule here with evidence beyond chance. But one month of data, 11 OOS trades and a window-dependent pass are not enough for `on`. A wiring PR behind `SMC_CONFIRM_MODE` in `record` mode would gather live evidence without changing a trade. Going `on` is the owner's call after that.

## Data and checks

- **Bars.** The KV 15m series: 2000 closed bars, 2026-11-02 to 12-02. This is the longest clean 15m history; `corpus_bars` M1 starts on 11-18 or 11-27. 1H bars give the 1H ATR and the SMC 1H range; 4H bars give the HTF bias proxy.
- **Decisions.** D1 `engine_decisions`: 1591 rows from 11-09, 604 of them non-WAIT.
- **Fidelity.** The point-in-time AMD replay matches the engine's recorded AMD reading on 70 of 70 bars (state and direction). The engine has recorded that reading only since 2026-12-01, so this check covers 12-01 onward only.
- **No lookahead.** The check passes on both the AMD reading and the SMC premium/discount reading. For the 5m events (rules D), the events from a prefix of the 5m bars equal the full run's at 8 checked cut points (0 mismatches): an event at a bar uses bars up to it only.
- **5m coverage (rules D).** The KV 5m series: 4983 closed bars, 2026-11-05 21:40Z to 12-02 05:45Z, with 3 holes. Every engine decision (from 11-09) falls inside it. The 5m series has the same feed switch as the 15m (TV-sourced to 2026-11-30, the MT5 feed after). The live `smcConfirm5m` (#794) agrees with D1's confirmation on all 591 non-WAIT decisions it can read (89 confirmed in both); live adds two fail-closed cases the study does not model (a bar marked `partial`, or fewer than 3 bars in the window, reads unread).
- **SMC profile.** Every SMC reading here uses the profile it was measured on, pinned by value (`STUDY_SMC`: internal k 2, swing k 5, band 0.05, 160 bars): a change of the live SMC defaults does not move these numbers. A re-test under another profile is its own pre-registered study.
- **Inputs not rebuilt.** Lens B and GMI corroboration are null. The HTF bias is a 1H/4H proxy that agrees with the recorded strategy direction on 75% of decision bars.
- **Feed switch.** The 15m series is TV-sourced up to 2026-11-30 and from the MT5 feed after that. With every bar and decision after 2026-11-30 00:44Z dropped (`--until`), each finding below keeps its sign and each verdict stays the same:
  - Rule A's in-sample delta is −2.2 to −5.9 R on all 9 configs.
  - The 38 decisions A would block (s0.7/f16) return +0.79 R each.
  - A2 is −5.2 R (15m range) and −7.0 R (1H range) out-of-sample.
  - The decisions L would block return +0.50 R per trade (15m range).
  - The bucket signs are unchanged.

## Findings

- **Rule A (conflict guard) fails because of the decisions it would block.** The default (score ≥ 0.7, MSS ≤ 16 bars) blocks 50 decisions. On their own, those 50 closed 46 trades, won 65%, and returned +0.47 R each, **+21.6 R** in total. The engine's plans against a fresh structure were mostly winners. That +21.6 R scores each blocked decision on its own, without the one-per-side rule: it is a per-decision sum, not comparable with the baseline portfolio's +20.4 R over 128 trades. All 9 grid configurations lower in-sample net R. The config chosen in-sample (s0.8/f8) blocks only 4 out-of-sample decisions.
- **The structure leads the setup agent.** On 12-01 the replay reads bearish MANIPULATION from 10:00Z and DISTRIBUTION with MSS from 13:30Z. The `amd_distribution` setups came 5 to 21 bars later (15:45Z is 9 bars, 17:15Z is 15). In the 12-02T01:30Z row, structure and setup coincide, and this is real, not a lookup that returns the current bar:
  - The readings were bullish MANIPULATION through 01:15Z.
  - The bearish box's DISTRIBUTION (MSS at 00:00Z, 6 bars earlier) only qualified on the 01:30Z bar.
- **B (early entry):** 17 trades (n4/draw, chosen in-sample). In-sample +0.18 R per trade on 10 trades; out-of-sample −0.11 R on 7. Two Codex review fixes apply here:
  - Each limit expires after its stated N bars; a touch after the window does not fill.
  - Only the 57 structure signals inside the decision window are used (69 in the whole replay), so selection, splits and folds stay within the declared 60/40 window.
- **C (B only where premium/discount agrees) is worse than B.** Out-of-sample it trails B by 0.92 R per trade (15m range) and 0.12 R per trade (1H range), on 3 and 6 trades.
  - Note: by the bar's wording, condition 1 compares this entry-only rule with the whole engine baseline.
- **A2 (A plus a block on a location-and-AMD conflict) is worse than A.** Out-of-sample it trails A by 5.2 R (15m range) and 5.9 R (1H range). The decisions it blocks returned +0.20 and +0.30 R per trade (146 and 174 trades), each scored on its own: a per-decision figure, not a portfolio.
- **L (block on location alone) would remove most of the winners.** 412 of the 604 decisions buy in premium or sell in discount (15m range). On their own they returned +0.42 R per trade over 395 trades. That is a per-decision sum (+164 R) without the one-per-side rule, not comparable with the baseline portfolio's +20.4 R; as a portfolio, L is 4.0 R below the baseline out-of-sample.
  - **L's regime:** the per-decision figure is a downtrend effect, shown in the numbers below (15m range).
    - By HTF bias: 265 of the 395 blocked decisions are sells under a bearish HTF bias (+0.35 R each). The 13 under a bullish bias lost −0.38 R each.
    - By week, per trade: 11-09 +0.68 R (171 trades), 11-16 +0.34 R (127), 11-23 +0.34 R (56), 11-30 −0.31 R (41).
    - Selling in discount paid while the market trended down, and stopped paying in the last week. The 1H range shows the same pattern. In a range or uptrend regime, the location block could look different.
- **P/EQ/D × AMD buckets for the engine's own decisions.** These are the cells the owner's screenshots read. Each decision is scored on its own, and consecutive decisions often repeat one plan, so n overstates independent events. The cells relative to the decision's side:
  - **AMD with the side, location against** (mostly sells in discount under a bearish AMD): +0.79 R per trade over 98 trades (15m range), OOS +0.99 R on 24. On the 1H range: +0.52 R over 120 trades, OOS +0.59 R on 32. This is the strongest cell on both ranges.
  - **AMD with the side, location with** (the owner's "premium + bearish AMD" sell):
    - On the 15m range: −0.16 R over 41 trades.
    - On the 1H range: +0.63 R over 22 trades, 82% wins, OOS +0.63 R on 7.
    - So the owner's combination holds on the 1H range only, on small n.
  - **AMD against the side:** positive in every location cell (+0.20 to +0.60 R per trade), which is why A and A2 fail.
  - These bucket figures are per-decision sums, not a portfolio, so compare them with each other, not with the baseline.
  - In this one-month, mostly bearish window, AMD agreeing with the trade matters more than location. As a rule this is a post-hoc hypothesis, not a result. It would need its own pre-registered test.
- **HTF split.**
  - B entries against the HTF bias proxy: −0.25 R per trade (7 trades). Neutral: −0.20 R (4). Agreeing: +0.60 R (6).
  - C entries against it lose in every cell: 3 to 7 trades each, −0.41 to −1.04 R per trade.
  - The panel's case today (AMD bullish, HTF bearish) points to skip. But n is 3 to 7 per cell, under the bar, so this is a candidate to re-test, not a result.
- **Equilibrium (5% band):** 14 decisions and 1 to 2 B entries; too few to read.

- **E:** keeping only the decisions AMD agrees with (DISTRIBUTION, any score) gives +2.57 R out-of-sample over the baseline. But it is −15.5 R in-sample, and only 1 of 5 folds is positive. Verdict: hold.
- **D2** (5m confirmation plus location) blocks almost every decision (2 to 46 kept) and is below the baseline. Verdict: hold.
- **D3** (the 5m CHoCH entry) has 11 OOS trades at −0.15 R per trade. Verdict: insufficient_n.

## Recommendation

- No live gate from this PR, and no gate on premium/discount location.
- D1 is a `promote_candidate`. The next step is a separate wiring PR behind `SMC_CONFIRM_MODE` (`off` / `record` / `on`), starting in `record`, with the ENGINE hash impact stated. It merges only with no open Omega position and the owner's word.
- Two candidates to re-test with a pre-registered test on new data (both are under the bar today):
  - skip an AMD entry against the HTF bias;
  - the "AMD agrees with the side" cell.

---

The tables below are generated by:

```bash
node scripts/studies/amd/amd-structure-replay.mjs --series <saved KV dump> --decisions <saved D1 dump> --m5 <saved KV 5m dump> --md <file> [--until <ISO>]
```

They hold counts, R statistics, times and verdicts only.

Generated 2026-12-02T05:47:00.000Z from KV 15m/1h/4h series + D1 engine_decisions (read-only). Read-only; no live change.

## Data

- 15m: 2000 closed bars, 2026-11-02T07:00:00.000Z to 2026-12-02T05:45:00.000Z (2 holes outside the market's pauses).
- 1H: 1000 bars from 2026-10-01T12:00:00.000Z (1H ATR); 4H: 500 bars from 2026-08-06T17:00:00.000Z (HTF bias).
- 1961 point-in-time readings. No lookahead: passed (10 checkpoints, 0 mismatches).
- Engine decisions: 1591 (604 non-WAIT, 604 valid plans). Decision window 2026-11-09T13:30:00.000Z to 2026-12-02T05:45:00.000Z; IS/OOS cut 2026-11-23T04:03:00.000Z (60/40 by time).
- Not rebuilt: lens B sweep and GMI absorption (null; the corroboration pillar holds the bias part only). HTF bias rebuilt from 1H/4H bars; it agrees with the recorded strategy direction on 0.748 of 1516 decision bars.
- No lookahead on the SMC premium/discount reading: passed (10 checkpoints, 0 mismatches).
- Replay vs the AMD reading the engine recorded: state 1, direction 1 on 70 bars. The engine has recorded it only since 2026-12-01, so this fidelity check covers 12-01 onward only.
- Engine plans against a DISTRIBUTION reading (any score): 76 (71 SELL, 5 BUY; 76 with score >= 0.6). By day: 2026-11-10 3, 2026-11-12 21, 2026-11-16 4, 2026-11-17 10, 2026-11-18 6, 2026-11-19 4, 2026-11-22 1, 2026-11-23 5, 2026-11-24 5, 2026-11-25 2, 2026-11-26 3, 2026-12-01 10, 2026-12-02 2.

## Results (net R after the realistic cost model)

| Set | n | win | exp R | PF | max DD R | net R |
|---|---|---|---|---|---|---|
| Baseline, all | 128 | 57% | 0.1593 | 1.3569 | 9.7079 | 20.3858 |
| Baseline, OOS | 42 | 38% | 0.0466 | 1.0722 | 9.7079 | 1.9589 |
| A (s0.8/f8), all | 121 | 56% | 0.1436 | 1.3162 | 9.7079 | 17.3758 |
| A, OOS | 42 | 38% | 0.0466 | 1.0722 | 9.7079 | 1.9589 |
| B (n4/draw), all | 17 | 65% | 0.0617 | 1.1693 | 3.0325 | 1.0487 |
| B, OOS | 7 | 57% | -0.1062 | 0.7595 | 2.5513 | -0.7432 |
| A+B, all | 132 | 56% | 0.1145 | 1.2513 | 10.1952 | 15.1101 |
| A+B, OOS | 49 | 41% | 0.0248 | 1.0402 | 10.1952 | 1.2157 |

Cost stress (net R at 1x / 1.5x / 2x): baseline 20.3858 / 18.0821 / 15.7787; A 17.3758 / 15.2633 / 13.1513; B 1.0487 / 0.8348 / 0.6211; A+B 15.1101 / 12.8581 / 10.6066.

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
| n4/draw | 69 | 57 | 10 | 0.1792 | 7 | -0.1062 |
| n4/floor15 | 75 | 61 | 11 | -0.0673 | 8 | -0.0824 |
| n8/draw | 69 | 57 | 12 | 0.1478 | 7 | -0.1062 |
| n8/floor15 | 75 | 61 | 12 | 0.0611 | 9 | -0.1906 |
| n16/draw | 69 | 57 | 13 | 0.0572 | 7 | -0.1062 |
| n16/floor15 | 75 | 61 | 13 | -0.0228 | 9 | -0.1906 |

At B's signal bars (n 57): median score 0.8, bars since MSS 0, bars since displacement 6.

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
| 15m range | B entries | 37 | 7 | 13 | 0 |
| 15m range | engine decisions | 168 | 24 | 412 | 0 |
| 1H range | B entries | 37 | 1 | 19 | 0 |
| 1H range | engine decisions | 74 | 20 | 510 | 0 |

### C: B's entry only where the location agrees (each cell's config chosen in-sample from B's grid, then frozen)

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| B (n4/draw), reference | 17 | 65% | 0.0617 | 1.1693 | 3.0325 | 1.0487 | 7 | -0.1062 | -0.7432 |
| C m15 zone (n4/floor15, 37 signals) | 8 | 38% | -0.0261 | 0.9595 | 3.0917 | -0.209 | 3 | -1.0306 | -3.0917 |
| C m15 mid (n4/floor15, 41 signals) | 9 | 44% | 0.14 | 1.244 | 3.0917 | 1.2597 | 3 | -1.0306 | -3.0917 |
| C h1 zone (n8/draw, 37 signals) | 12 | 50% | -0.1692 | 0.6741 | 2.6454 | -2.0309 | 6 | -0.2306 | -1.3837 |
| C h1 mid (n8/draw, 38 signals) | 13 | 54% | -0.1409 | 0.7061 | 2.6454 | -1.8314 | 6 | -0.2306 | -1.3837 |

OOS increment over B (expectancy R): m15_zone -0.9244, m15_mid -0.9244, h1_zone -0.1244, h1_mid -0.1244.

### A2: A plus a block on a buy in premium with AMD bearish (sell in discount with AMD bullish); L: location only

| rule | blocked | blocked OOS | IS delta net R | OOS delta net R | OOS increment vs A | blocked, on their own: n / exp R / net R |
|---|---|---|---|---|---|---|
| A2 15m range (s0.8/f8) | 179 | 53 | -3.2591 | -5.175 | -5.175 | 146 / 0.2006 / 29.2818 (location + AMD only) |
| L 15m range | 412 | 104 | -9.0872 | -3.9978 | - | 395 / 0.4164 / 164.4967 |
| A2 1H range (s0.8/f8) | 201 | 70 | -7.2561 | -5.9083 | -5.9083 | 174 / 0.3035 / 52.8133 (location + AMD only) |
| L 1H range | 510 | 147 | -10.3987 | -4.0235 | - | 478 / 0.3251 / 155.4033 |

The "blocked, on their own" figures score each blocked decision by itself, without the one-per-side rule, so they are per-decision sums, not a portfolio: compare them with each other, never with the baseline portfolio's net R (128 trades).

L's regime: the decisions L would block (each on its own), by the rebuilt HTF bias and by week.

15m range:

| split | key | BUY | SELL | n | win | exp R | PF | max DD R | net R |
|---|---|---|---|---|---|---|---|---|---|
| HTF bias | BEARISH | 0 | 265 | 265 | 64% | 0.3451 | 1.9344 | 18.7245 | 91.4422 |
| HTF bias | BULLISH | 11 | 2 | 13 | 15% | -0.3811 | 0.5665 | 11.4294 | -4.9542 |
| HTF bias | NEUTRAL | 29 | 82 | 111 | 52% | 0.6939 | 2.4003 | 20.5977 | 77.027 |
| HTF bias | NONE | 1 | 5 | 6 | 50% | 0.1636 | 1.3129 | 2.0906 | 0.9817 |
| HTF vs side | agree | 11 | 265 | 276 | 62% | 0.2899 | 1.7321 | 18.7245 | 80.0128 |
| HTF vs side | neutral | 30 | 87 | 117 | 52% | 0.6667 | 2.3416 | 20.5977 | 78.0087 |
| HTF vs side | oppose | 0 | 2 | 2 | 100% | 3.2376 | 999 | 0 | 6.4752 |
| week | 2026-11-09 | 12 | 159 | 171 | 58% | 0.6769 | 2.5776 | 22.6792 | 115.7541 |
| week | 2026-11-16 | 0 | 127 | 127 | 75% | 0.335 | 2.2964 | 9.2207 | 42.5509 |
| week | 2026-11-23 | 24 | 32 | 56 | 50% | 0.3405 | 1.6552 | 7.2976 | 19.0673 |
| week | 2026-11-30 | 5 | 36 | 41 | 24% | -0.314 | 0.5995 | 15.093 | -12.8756 |

1H range:

| split | key | BUY | SELL | n | win | exp R | PF | max DD R | net R |
|---|---|---|---|---|---|---|---|---|---|
| HTF bias | BEARISH | 1 | 310 | 311 | 60% | 0.3128 | 1.7673 | 36.8069 | 97.2771 |
| HTF bias | BULLISH | 11 | 3 | 14 | 21% | -0.2144 | 0.7372 | 11.4224 | -3.0015 |
| HTF bias | NEUTRAL | 39 | 105 | 144 | 47% | 0.4111 | 1.7409 | 29.8859 | 59.1953 |
| HTF bias | NONE | 1 | 8 | 9 | 56% | 0.2147 | 1.4632 | 2.0906 | 1.9324 |
| HTF vs side | agree | 11 | 310 | 321 | 58% | 0.2626 | 1.6099 | 36.8069 | 84.2846 |
| HTF vs side | neutral | 40 | 113 | 153 | 47% | 0.3995 | 1.7271 | 30.9204 | 61.1277 |
| HTF vs side | oppose | 1 | 3 | 4 | 100% | 2.4978 | 999 | 0 | 9.991 |
| week | 2026-11-09 | 12 | 192 | 204 | 53% | 0.5078 | 2.0448 | 30.9204 | 103.5829 |
| week | 2026-11-16 | 0 | 146 | 146 | 74% | 0.3248 | 2.2147 | 8.2528 | 47.427 |
| week | 2026-11-23 | 35 | 37 | 72 | 44% | 0.2845 | 1.4932 | 14.3181 | 20.484 |
| week | 2026-11-30 | 5 | 51 | 56 | 27% | -0.2873 | 0.6219 | 19.6359 | -16.0906 |

### Equilibrium (the 5% band) on its own

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| B entries, 15m range | 2 | 100% | 0.2782 | 999 | 0 | 0.5563 | 0 | 0 | 0 |
| decisions, 15m range | 14 | 64% | 0.4059 | 2.0906 | 2.1217 | 5.6827 | 5 | 0.1267 | 0.6335 |
| B entries, 1H range | 1 | 100% | 0.1995 | 999 | 0 | 0.1995 | 0 | 0 | 0 |
| decisions, 1H range | 14 | 57% | 0.176 | 1.3959 | 3.0981 | 2.4639 | 4 | 0.0234 | 0.0937 |

### The engine's decisions by P / EQ / D x AMD direction

Each decision on its own (no one-per-side rule), closed trades only; location of the plan's entry; AMD direction of an active cycle (MANIPULATION or DISTRIBUTION). Per-decision sums, not a portfolio: consecutive decisions often repeat one plan, so n overstates independent events and net R is not comparable with the baseline portfolio.

15m range:

| location / AMD | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|---|---|
| discount / bearish | 0 | 85 | 85 | 73% | 1.0183 | 4.6564 | 10.3751 | 86.5564 | 19 | 1.3507 |
| discount / bullish | 7 | 131 | 138 | 52% | 0.1866 | 1.3774 | 20.9857 | 25.7489 | 37 | -0.3172 |
| discount / none | 6 | 138 | 144 | 65% | 0.4762 | 2.3032 | 16.2759 | 68.5748 | 21 | 0.0145 |
| equilibrium / bearish | 1 | 5 | 6 | 100% | 1.1744 | 999 | 0 | 7.0462 | 1 | 2.6733 |
| equilibrium / bullish | 2 | 10 | 12 | 58% | 0.1578 | 1.363 | 4.528 | 1.893 | 4 | -0.5107 |
| equilibrium / none | 0 | 4 | 4 | 25% | -0.3355 | 0.5644 | 3.0803 | -1.3418 | 2 | 0.3562 |
| premium / bearish | 15 | 34 | 49 | 49% | -0.0578 | 0.8909 | 13.6844 | -2.8337 | 19 | 0.3808 |
| premium / bullish | 13 | 57 | 70 | 53% | 0.2716 | 1.5499 | 11.5826 | 19.0101 | 30 | -0.0437 |
| premium / none | 13 | 42 | 55 | 33% | -0.506 | 0.2715 | 29.5175 | -27.8287 | 18 | -0.6521 |

| relative to the side | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|---|---|
| equilibrium / amd_against | 1 | 10 | 11 | 73% | 0.6024 | 3.1005 | 2.0647 | 6.6269 | 3 | 0.897 |
| equilibrium / amd_none | 0 | 4 | 4 | 25% | -0.3355 | 0.5644 | 3.0803 | -1.3418 | 2 | 0.3562 |
| equilibrium / amd_with | 2 | 5 | 7 | 71% | 0.3303 | 2.1221 | 2.0606 | 2.3123 | 2 | -1.0303 |
| location_against / amd_against | 15 | 131 | 146 | 53% | 0.2006 | 1.4101 | 17.8109 | 29.2818 | 43 | -0.1428 |
| location_against / amd_none | 13 | 138 | 151 | 61% | 0.3797 | 1.9412 | 16.2759 | 57.3384 | 26 | -0.3402 |
| location_against / amd_with | 13 | 85 | 98 | 65% | 0.7947 | 3.2176 | 15.03 | 77.8765 | 24 | 0.9898 |
| location_with / amd_against | 0 | 57 | 57 | 61% | 0.4858 | 2.1973 | 11.752 | 27.69 | 25 | 0.0239 |
| location_with / amd_none | 6 | 42 | 48 | 40% | -0.3457 | 0.4451 | 23.3196 | -16.5923 | 13 | -0.1991 |
| location_with / amd_with | 7 | 34 | 41 | 46% | -0.1553 | 0.7207 | 11.6203 | -6.3666 | 13 | 0.1259 |

1H range:

| location / AMD | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|---|---|
| discount / bearish | 1 | 100 | 101 | 66% | 0.7661 | 3.2047 | 10.7943 | 77.3786 | 22 | 1.1817 |
| discount / bullish | 1 | 159 | 160 | 55% | 0.3235 | 1.6951 | 20.0086 | 51.7664 | 47 | -0.2205 |
| discount / none | 1 | 167 | 168 | 57% | 0.2768 | 1.6261 | 27.8171 | 46.4971 | 19 | -0.0192 |
| equilibrium / bearish | 0 | 3 | 3 | 33% | -0.518 | 0.2429 | 2.0526 | -1.5541 | 0 | 0 |
| equilibrium / bullish | 1 | 11 | 12 | 58% | 0.2446 | 1.5625 | 2.3442 | 2.9346 | 2 | -0.021 |
| equilibrium / none | 1 | 3 | 4 | 50% | -0.1568 | 0.6934 | 2.0451 | -0.627 | 2 | 0.0678 |
| premium / bearish | 15 | 21 | 36 | 67% | 0.4151 | 2.1956 | 5.2962 | 14.9444 | 17 | 0.5632 |
| premium / bullish | 20 | 28 | 48 | 44% | -0.1677 | 0.7158 | 8.049 | -8.049 | 22 | -0.2131 |
| premium / none | 17 | 14 | 31 | 45% | -0.2086 | 0.6323 | 13.4537 | -6.4658 | 20 | -0.5246 |

| relative to the side | BUY | SELL | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|---|---|
| equilibrium / amd_against | 0 | 11 | 11 | 64% | 0.3604 | 1.9466 | 2.3442 | 3.9642 | 2 | -0.021 |
| equilibrium / amd_none | 1 | 3 | 4 | 50% | -0.1568 | 0.6934 | 2.0451 | -0.627 | 2 | 0.0678 |
| equilibrium / amd_with | 1 | 3 | 4 | 25% | -0.6459 | 0.1617 | 3.0822 | -2.5837 | 0 | 0 |
| location_against / amd_against | 15 | 159 | 174 | 54% | 0.3035 | 1.6378 | 20.0738 | 52.8133 | 57 | -0.091 |
| location_against / amd_none | 17 | 167 | 184 | 54% | 0.2178 | 1.4621 | 26.777 | 40.0816 | 35 | -0.1935 |
| location_against / amd_with | 20 | 100 | 120 | 57% | 0.5209 | 2.1854 | 17.5098 | 62.5084 | 32 | 0.5916 |
| location_with / amd_against | 1 | 28 | 29 | 66% | 0.2352 | 1.6384 | 4.9992 | 6.8212 | 12 | 0.1981 |
| location_with / amd_none | 1 | 14 | 15 | 67% | -0.0034 | 0.9902 | 4.0834 | -0.0503 | 4 | -1.0208 |
| location_with / amd_with | 1 | 21 | 22 | 82% | 0.6317 | 4.3388 | 1.0862 | 13.8975 | 7 | 0.6286 |

### HTF bias split (rebuilt bias vs the signal's side)

| set | HTF | signals | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | agree | 389 | 83 | 61% | 0.1486 | 1.3726 | 4.1596 | 12.333 | 17 | 0.0494 | 0.8396 |
| baseline | neutral | 210 | 52 | 52% | 0.2394 | 1.4759 | 10.7011 | 12.4478 | 26 | -0.05 | -1.3002 |
| baseline | oppose | 5 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| a | agree | 376 | 76 | 61% | 0.1506 | 1.3689 | 4.4148 | 11.4456 | 16 | 0.1172 | 1.8759 |
| a | neutral | 199 | 48 | 52% | 0.2416 | 1.484 | 10.6603 | 11.5959 | 26 | -0.0484 | -1.2594 |
| a | oppose | 5 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| b | agree | 23 | 6 | 83% | 0.5984 | 4.4707 | 1.0345 | 3.5904 | 0 | 0 | 0 |
| b | neutral | 17 | 4 | 50% | -0.1971 | 0.6141 | 1.403 | -0.7885 | 3 | 0.0798 | 0.2393 |
| b | oppose | 17 | 7 | 57% | -0.2505 | 0.4375 | 2.0251 | -1.7532 | 4 | -0.2456 | -0.9825 |
| a_plus_b | agree | 399 | 78 | 60% | 0.138 | 1.3358 | 4.4148 | 10.7662 | 16 | 0.1172 | 1.8759 |
| a_plus_b | neutral | 216 | 51 | 53% | 0.2321 | 1.4739 | 11.0615 | 11.8352 | 29 | -0.0352 | -1.0201 |
| a_plus_b | oppose | 22 | 8 | 63% | 0.1599 | 1.4105 | 2.0251 | 1.2794 | 5 | 0.0354 | 0.1768 |
| a2_m15 | agree | 251 | 59 | 58% | 0.1409 | 1.3213 | 4.4803 | 8.316 | 13 | -0.0218 | -0.2828 |
| a2_m15 | neutral | 169 | 43 | 51% | 0.2089 | 1.4109 | 8.5667 | 8.9848 | 22 | -0.1536 | -3.3791 |
| a2_m15 | oppose | 5 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| l_m15 | agree | 99 | 35 | 63% | 0.2382 | 1.615 | 2.1236 | 8.3383 | 10 | 0.0274 | 0.2735 |
| l_m15 | neutral | 90 | 35 | 51% | 0.1395 | 1.2746 | 5.1551 | 4.8841 | 18 | -0.0699 | -1.2579 |
| l_m15 | oppose | 3 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| a2_h1 | agree | 235 | 54 | 57% | 0.0302 | 1.0685 | 6.2951 | 1.6293 | 10 | -0.2181 | -2.181 |
| a2_h1 | neutral | 163 | 42 | 48% | 0.113 | 1.207 | 9.6284 | 4.7462 | 23 | -0.1654 | -3.8032 |
| a2_h1 | oppose | 5 | 2 | 100% | 1.5525 | 999 | 0 | 3.105 | 1 | 1.1593 | 1.1593 |
| l_h1 | agree | 42 | 15 | 67% | 0.009 | 1.0259 | 2.2034 | 0.1347 | 1 | -1.0723 | -1.0723 |
| l_h1 | neutral | 51 | 24 | 54% | 0.1216 | 1.2531 | 6.2904 | 2.9184 | 12 | -0.2687 | -3.2239 |
| l_h1 | oppose | 1 | 1 | 100% | 1.1593 | 999 | 0 | 1.1593 | 1 | 1.1593 | 1.1593 |
| c_m15_zone | agree | 15 | 3 | 100% | 1.651 | 999 | 0 | 4.9531 | 0 | 0 | 0 |
| c_m15_zone | neutral | 12 | 2 | 0% | -1.0227 | 0 | 2.0455 | -2.0455 | 1 | -1.0177 | -1.0177 |
| c_m15_zone | oppose | 10 | 3 | 0% | -1.0389 | 0 | 3.1166 | -3.1166 | 2 | -1.037 | -2.074 |
| c_m15_mid | agree | 15 | 3 | 100% | 1.651 | 999 | 0 | 4.9531 | 0 | 0 | 0 |
| c_m15_mid | neutral | 12 | 2 | 0% | -1.0227 | 0 | 2.0455 | -2.0455 | 1 | -1.0177 | -1.0177 |
| c_m15_mid | oppose | 14 | 4 | 25% | -0.412 | 0.4713 | 3.1166 | -1.6479 | 2 | -1.037 | -2.074 |
| c_h1_zone | agree | 9 | 3 | 100% | 0.8318 | 999 | 0 | 2.4955 | 0 | 0 | 0 |
| c_h1_zone | neutral | 13 | 3 | 33% | -0.4926 | 0.2937 | 2.0922 | -1.4777 | 2 | -0.2006 | -0.4012 |
| c_h1_zone | oppose | 15 | 6 | 33% | -0.5081 | 0.2636 | 3.0487 | -3.0487 | 4 | -0.2456 | -0.9825 |
| c_h1_mid | agree | 9 | 3 | 100% | 0.8318 | 999 | 0 | 2.4955 | 0 | 0 | 0 |
| c_h1_mid | neutral | 13 | 3 | 33% | -0.4926 | 0.2937 | 2.0922 | -1.4777 | 2 | -0.2006 | -0.4012 |
| c_h1_mid | oppose | 16 | 7 | 43% | -0.407 | 0.3118 | 3.0487 | -2.8492 | 4 | -0.2456 | -0.9825 |

## Rule E: keep a decision only when AMD agrees with its side (location ignored; a guard)

Pre-registered grid: the AMD states that count (an active cycle, or DISTRIBUTION only) x a minimum score (0 or 0.55), chosen in-sample on net R, frozen.

| config | kept | IS delta net R | OOS delta net R |
|---|---|---|---|
| active/s0 | 161 | -17.4913 | -3.7002 |
| active/s0.55 | 127 | -16.0202 | 4.3101 |
| distribution/s0 | 120 | -15.5283 | 2.5746 |
| distribution/s0.55 | 120 | -15.5283 | 2.5746 |

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| E (distribution/s0) | 29 | 52% | 0.2563 | 1.5122 | 3.119 | 7.4321 | 6 | 0.7556 | 4.5335 |
| E, HTF agree | 20 | 60% | 0.3406 | 1.8255 | 2.3708 | 6.8123 | 4 | 1.0285 | 4.1141 |
| E, HTF neutral | 10 | 40% | 0.1312 | 1.2096 | 4.4046 | 1.3117 | 3 | 0.5538 | 1.6615 |
| E, HTF oppose | 1 | 100% | 3.5129 | 999 | 0 | 3.5129 | 0 | 0 | 0 |

E blocks 484 decisions (148 OOS); on their own (per decision, not a portfolio) they returned n 458, exp 0.2095 R, net 95.9577 R.

## Rule D: 5m structure confirmation

5m: 4983 closed bars, 2026-11-05T21:40:00.000Z to 2026-12-02T05:45:00.000Z (3 holes); structure events internal 468, swing 221. No lookahead on 5m: passed (8 prefix checks, 0 mismatches). Structure events (BOS, CHoCH, CHoCH+) of src/smc-structure.mjs structureEvents over all closed 5m bars (a forward pass: an event at a bar uses bars up to it only). Fills are simulated on the 15m bars from the confirmation, as the baseline.

Grid (pre-registered): N in {3, 6, 12} 5m bars x the structure tier (internal k=2, swing k=5); chosen in-sample, frozen.

### D1: a decision is taken only if the 5m prints a BOS/CHoCH in its direction within N bars; re-opened at the confirmation

| config | kept | blocked | IS delta net R | OOS delta net R |
|---|---|---|---|---|
| n3/internal | 89 | 515 | -7.5763 | 9.4984 |
| n3/swing | 46 | 558 | -8.017 | 3.4503 |
| n6/internal | 177 | 427 | -18.8601 | 10.0569 |
| n6/swing | 101 | 503 | -11.8104 | 2.136 |
| n12/internal | 328 | 276 | -14.1262 | 1.5515 |
| n12/swing | 211 | 393 | -11.3129 | 1.7522 |

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| chosen (n3/internal) | 34 | 62% | 0.6561 | 2.6467 | 3.2586 | 22.3079 | 11 | 1.0416 | 11.4573 |
| chosen, HTF agree | 21 | 62% | 0.5966 | 2.5118 | 4.162 | 12.529 | 5 | 1.2533 | 6.2666 |
| chosen, HTF neutral | 14 | 57% | 0.4964 | 2.1045 | 2.1178 | 6.949 | 7 | 0.5473 | 3.8308 |
| chosen, HTF oppose | 2 | 100% | 1.7579 | 999 | 0 | 3.5158 | 1 | 1.5701 | 1.5701 |

Blocked: 515 (159 OOS); on their own (per decision, not a portfolio): n 491, exp 0.2323 R, net 114.0468 R.

### D2 (15m range): D1 plus the confirmation bar in discount for a buy / premium for a sell

| config | kept | blocked | IS delta net R | OOS delta net R |
|---|---|---|---|---|
| n3/internal | 12 | 592 | -20.034 | -1.4207 |
| n3/swing | 3 | 601 | -19.4518 | -1.4207 |
| n6/internal | 22 | 582 | -21.9646 | -1.4207 |
| n6/swing | 5 | 599 | -20.4715 | -1.4207 |
| n12/internal | 46 | 558 | -20.9724 | -4.0383 |
| n12/swing | 16 | 588 | -21.5132 | -5.101 |

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| chosen (n3/swing) | 3 | 33% | -0.1622 | 0.7634 | 1.0319 | -0.4867 | 2 | 0.2691 | 0.5382 |
| chosen, HTF agree | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| chosen, HTF neutral | 2 | 0% | -1.0284 | 0 | 2.0568 | -2.0568 | 1 | -1.0319 | -1.0319 |
| chosen, HTF oppose | 1 | 100% | 1.5701 | 999 | 0 | 1.5701 | 1 | 1.5701 | 1.5701 |

Blocked: 601 (180 OOS); on their own (per decision, not a portfolio): n 560, exp 0.3166 R, net 177.3112 R.

### D2 (1H range)

| config | kept | blocked | IS delta net R | OOS delta net R |
|---|---|---|---|---|
| n3/internal | 5 | 599 | -20.5448 | -0.9234 |
| n3/swing | 2 | 602 | -18.4269 | -0.2234 |
| n6/internal | 13 | 591 | -20.5448 | -1.9451 |
| n6/swing | 6 | 598 | -18.4269 | -1.9589 |
| n12/internal | 27 | 577 | -19.771 | -1.362 |
| n12/swing | 15 | 589 | -18.4269 | -1.3758 |

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| chosen (n3/swing) | 1 | 100% | 1.7355 | 999 | 0 | 1.7355 | 1 | 1.7355 | 1.7355 |
| chosen, HTF agree | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| chosen, HTF neutral | 1 | 100% | 1.7355 | 999 | 0 | 1.7355 | 1 | 1.7355 | 1.7355 |
| chosen, HTF oppose | 0 | - | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Blocked: 602 (181 OOS); on their own (per decision, not a portfolio): n 561, exp 0.3114 R, net 174.7193 R.

**D1 robustness (information beside the bar, not a gate):**

- In-sample: every D1 config lowers net R (the chosen one by -7.5763 R); the config was chosen as the least negative. Out-of-sample the gain rests on 11 kept trades.
- Filter only (the same confirmed decisions at their original time; NOT tradable, it uses the confirmation that comes after the entry, shown only to separate selection from timing): all 43 | 72% | 0.7526 | 3.5975 | 3.1219 | 32.3597; IS n 34 net 22.446 R; OOS n 9 net 9.9137 R (OOS delta 7.9548 R). The selection helps in both halves; the later start of the re-timed D1 is what turns its in-sample delta negative.
- Permutation null (200 seeded random subsets of 89 decisions, one per side): OOS net R median 1.0606, 95th percentile 8.6985; D1 11.4573 (p 0.0149); filter only p 0.0299.

### D3: the 5m CHoCH entry (additive; the corrected bar)

| config | signals | IS n | IS exp R | OOS n | OOS exp R |
|---|---|---|---|---|---|
| n3/internal | 28 | 15 | 0.0668 | 6 | 0.2906 |
| n3/swing | 15 | 6 | 0.3851 | 4 | 0.3573 |
| n6/internal | 54 | 18 | 0.0971 | 8 | 0.8328 |
| n6/swing | 26 | 7 | 0.3153 | 4 | 0.3794 |
| n12/internal | 111 | 19 | 0.4393 | 11 | -0.1469 |
| n12/swing | 52 | 11 | 0.3549 | 6 | 0.5549 |

| Set | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R | OOS net R |
|---|---|---|---|---|---|---|---|---|---|
| D3 (n12/internal), own trades | 30 | 57% | 0.2244 | 1.5395 | 3.8548 | 6.7306 | 11 | -0.1469 | -1.6154 |
| D3, HTF agree | 17 | 59% | 0.4013 | 1.935 | 2.1456 | 6.8228 | 4 | 0.3991 | 1.5962 |
| D3, HTF neutral | 15 | 60% | 0.2796 | 1.8098 | 4.0109 | 4.1939 | 7 | -0.4119 | -2.8836 |
| D3, HTF oppose | 2 | 100% | 0.721 | 999 | 0 | 1.442 | 1 | 0.0033 | 0.0033 |

### D1's kept decisions by P / EQ / D x AMD, relative to the side (each on its own; per-decision sums, not a portfolio)

15m range:

| location / AMD | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|
| equilibrium / amd_against | 1 | 100% | 1.1079 | 999 | 0 | 1.1079 | 1 | 1.1079 |
| location_against / amd_against | 14 | 50% | 0.3287 | 1.6352 | 3.1094 | 4.6015 | 3 | -0.3373 |
| location_against / amd_none | 15 | 73% | 1.3546 | 5.9156 | 3.1065 | 20.3192 | 1 | -1.0271 |
| location_against / amd_with | 11 | 73% | 1.4038 | 5.8848 | 1.0859 | 15.4417 | 6 | 1.6647 |
| location_with / amd_against | 3 | 0% | -1.0488 | 0 | 3.1465 | -3.1465 | 1 | -1.0319 |
| location_with / amd_none | 5 | 80% | 0.3291 | 2.5846 | 1.0383 | 1.6453 | 1 | 1.5701 |
| location_with / amd_with | 3 | 67% | 0.6478 | 2.8729 | 1.0377 | 1.9435 | 1 | 1.0355 |

1H range:

| location / AMD | n | win | exp R | PF | max DD R | net R | OOS n | OOS exp R |
|---|---|---|---|---|---|---|---|---|
| equilibrium / amd_against | 2 | 50% | -0.2735 | 0.4732 | 1.0384 | -0.547 | 0 | 0 |
| location_against / amd_against | 15 | 47% | 0.2792 | 1.5061 | 3.1078 | 4.1877 | 5 | -0.1872 |
| location_against / amd_none | 18 | 78% | 1.2416 | 6.4089 | 3.1047 | 22.3484 | 2 | 0.2715 |
| location_against / amd_with | 13 | 69% | 1.2577 | 4.8938 | 2.0915 | 16.3497 | 6 | 1.6647 |
| location_with / amd_against | 1 | 0% | -1.0778 | 0 | 1.0778 | -1.0778 | 0 | 0 |
| location_with / amd_none | 2 | 50% | -0.1919 | 0.6309 | 1.0401 | -0.3839 | 0 | 0 |
| location_with / amd_with | 1 | 100% | 1.0355 | 999 | 0 | 1.0355 | 1 | 1.0355 |

## Validation and verdicts

The promotion bar, pre-registered by the orchestrator on 2026-12-02 before C and A2 were run (verbatim):

> 1. OOS net R > baseline OOS net R on the same window, and OOS expectancy > 0.
> 2. It still holds at 1.5x cost: OOS net R > 0 and above the baseline at 1.5x.
> 3. The walk-forward delta vs the baseline is positive in at least 3 of 5 folds.
> 4. PBO <= 0.5 over the grid tried.
> 5. At least 20 OOS events: trades for C (and B, A+B), blocked decisions for A2 (and A, L).
> 6. The no-lookahead check passes on both the AMD and the SMC readings.
> Otherwise hold (the failed conditions named), or insufficient_n under 20 OOS events. DSR and the bootstrap CI are information, not gates.
> Correction (the orchestrator, 2026-12-02 06:4xZ, before any re-labelling): for additive rules (B, C), condition 1 becomes (baseline U rule, one-per-side) OOS net R > baseline OOS net R, and the rule's own OOS expectancy > 0. Conditions 2-6 apply to the combined portfolio, with the >= 20 OOS events counted on the rule's own trades. Guards (A, A2, L) keep the original wording.

- **A: insufficient_n** (s0.8/f8). Bar: failed 1, 2, 3, 5. (1) FAIL: OOS net 1.9589 vs baseline 1.9589, OOS exp 0.0466; (2) FAIL: OOS net at 1.5x 1.0971 vs baseline 1.0971; (3) FAIL: fold deltas 0, -0.7126, -2.2974, 0, 0; (4) pass: PBO 0.25 (4 of 4 splits); (5) FAIL: 4 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO 0.25, ADR-0021 validator FAIL.
- **B: insufficient_n** (n4/draw). Bar: failed 1, 2, 3, 5. (1) FAIL: baseline U rule OOS net 1.2157 vs baseline 1.9589, the rule's own OOS exp -0.1062; (2) FAIL: OOS net at 1.5x 0.2733 vs baseline 1.0971; (3) FAIL: fold deltas -0.8431, -0.6794, 0, -1.3577, 0.6145; (4) pass: PBO 0.5 (4 of 4 splits); (5) FAIL: 7 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0.000001, validator PBO 0.5, ADR-0021 validator FAIL.
- **A+B: hold**. Bar: failed 1, 2, 3. (1) FAIL: OOS net 1.2157 vs baseline 1.9589, OOS exp 0.0248; (2) FAIL: OOS net at 1.5x 0.2733 vs baseline 1.0971; (3) FAIL: fold deltas -0.8431, -1.392, -2.2974, -1.3577, 0.6145; (4) pass: PBO 0.25 (4 of 4 splits); (5) pass: 49 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO 0.25, ADR-0021 validator FAIL.
- **A2 m15: hold** (s0.8/f8). Bar: failed 1, 2, 3. (1) FAIL: OOS net -3.2161 vs baseline 1.9589, OOS exp -0.1005; (2) FAIL: OOS net at 1.5x -3.9104 vs baseline 1.0971; (3) FAIL: fold deltas 1.0272, -0.6901, -3.5962, -5.4104, 0.2354; (4) pass: PBO 0.25 (4 of 4 splits); (5) pass: 53 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO 0.25, ADR-0021 validator FAIL.
- **A2 h1: hold** (s0.8/f8). Bar: failed 1, 2, 3. (1) FAIL: OOS net -3.9494 vs baseline 1.9589, OOS exp -0.1274; (2) FAIL: OOS net at 1.5x -4.5897 vs baseline 1.0971; (3) FAIL: fold deltas -1.9411, -2.7489, -2.5661, -6.1568, 0.2485; (4) pass: PBO 0 (4 of 4 splits); (5) pass: 70 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO 0, ADR-0021 validator FAIL.
- **L m15: hold**. Bar: failed 1, 2, 3, 4. (1) FAIL: OOS net -2.0389 vs baseline 1.9589, OOS exp -0.0784; (2) FAIL: OOS net at 1.5x -2.5732 vs baseline 1.0971; (3) FAIL: fold deltas -2.775, -4.5796, -1.7326, -6.8162, 2.8184; (4) FAIL: PBO n/a (no grid); (5) pass: 104 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO -, ADR-0021 validator FAIL.
- **L h1: hold**. Bar: failed 1, 2, 3, 4. (1) FAIL: OOS net -2.0646 vs baseline 1.9589, OOS exp -0.1588; (2) FAIL: OOS net at 1.5x -2.3051 vs baseline 1.0971; (3) FAIL: fold deltas -2.0918, -6.2603, -2.0466, -5.8657, 1.8422; (4) FAIL: PBO n/a (no grid); (5) pass: 147 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0, validator PBO -, ADR-0021 validator FAIL.
- **C m15 zone: insufficient_n** (n4/floor15). Bar: failed 1, 2, 3, 5. (1) FAIL: baseline U rule OOS net -1.1328 vs baseline 1.9589, the rule's own OOS exp -1.0306; (2) FAIL: OOS net at 1.5x -2.0403 vs baseline 1.0971; (3) FAIL: fold deltas -1.0426, 0, 0, -3.0917, 0; (4) pass: PBO 0 (4 of 4 splits); (5) FAIL: 3 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0.022565, validator PBO 0.3333, ADR-0021 validator FAIL.
- **C m15 mid: insufficient_n** (n4/floor15). Bar: failed 1, 2, 3, 5. (1) FAIL: baseline U rule OOS net -1.1328 vs baseline 1.9589, the rule's own OOS exp -1.0306; (2) FAIL: OOS net at 1.5x -2.0403 vs baseline 1.0971; (3) FAIL: fold deltas -1.0426, 0, 0, -3.0917, 0; (4) pass: PBO 0 (4 of 4 splits); (5) FAIL: 3 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0.022565, validator PBO 0.3333, ADR-0021 validator FAIL.
- **C h1 zone: insufficient_n** (n8/draw). Bar: failed 1, 2, 3, 4, 5. (1) FAIL: baseline U rule OOS net 0.5752 vs baseline 1.9589, the rule's own OOS exp -0.2306; (2) FAIL: OOS net at 1.5x -0.3583 vs baseline 1.0971; (3) FAIL: fold deltas -1.0426, 1.3606, -1.0236, -1.9982, 0.6145; (4) FAIL: PBO 0.75 (4 of 4 splits); (5) FAIL: 6 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0.000005, validator PBO 0.25, ADR-0021 validator FAIL.
- **C h1 mid: insufficient_n** (n8/draw). Bar: failed 1, 2, 3, 5. (1) FAIL: baseline U rule OOS net 0.5752 vs baseline 1.9589, the rule's own OOS exp -0.2306; (2) FAIL: OOS net at 1.5x -0.3583 vs baseline 1.0971; (3) FAIL: fold deltas -0.8431, 1.3606, -1.0236, -1.9982, 0.6145; (4) pass: PBO 0.5 (4 of 4 splits); (5) FAIL: 6 OOS events; (6) pass: AMD true, SMC true. Information: DSR 0.000005, validator PBO 0.25, ADR-0021 validator FAIL.
- **E: hold** (distribution/s0). Bar: failed 3. (1) pass: OOS net 4.5335 vs baseline 1.9589, OOS exp 0.7556; (2) pass: OOS net at 1.5x 4.3987 vs baseline 1.0971; (3) FAIL: fold deltas -5.3775, -6.1464, -2.9857, -2.9414, 4.4973; (4) pass: PBO 0.25 (4 of 4 splits); (5) pass: 148 OOS events; (6) pass: AMD true, SMC true.
- **D1: promote_candidate** (n3/internal). Bar: all six hold. (1) pass: OOS net 11.4573 vs baseline 1.9589, OOS exp 1.0416; (2) pass: OOS net at 1.5x 11.2086 vs baseline 1.0971; (3) pass: fold deltas 0.0362, -8.0599, 2.5247, 0.2461, 7.175; (4) pass: PBO 0.5 (4 of 4 splits); (5) pass: 159 OOS events; (6) pass: AMD true, SMC true, 5m true.
- **D2 m15: hold** (n3/swing). Bar: failed 1, 2, 3. (1) FAIL: OOS net 0.5382 vs baseline 1.9589, OOS exp 0.2691; (2) FAIL: OOS net at 1.5x 0.507 vs baseline 1.0971; (3) FAIL: fold deltas -6.9661, -8.4095, -3.0575, -6.841, 4.4016; (4) pass: PBO 0 (1 of 4 splits); (5) pass: 180 OOS events; (6) pass: AMD true, SMC true, 5m true.
- **D2 h1: hold** (n3/swing). Bar: failed 1, 3, 4. (1) FAIL: OOS net 1.7355 vs baseline 1.9589, OOS exp 1.7355; (2) pass: OOS net at 1.5x 1.7107 vs baseline 1.0971; (3) FAIL: fold deltas -5.9412, -8.4095, -3.0575, -5.1055, 3.8634; (4) FAIL: PBO n/a (no complete walk-forward split: 4 of 4 dropped for folds without trades); (5) pass: 181 OOS events; (6) pass: AMD true, SMC true, 5m true.
- **D3: insufficient_n** (n12/internal). Bar: failed 1, 3, 5. (1) FAIL: baseline U rule OOS net 2.9946 vs baseline 1.9589, the rule's own OOS exp -0.1469; (2) pass: OOS net at 1.5x 2.1506 vs baseline 1.0971; (3) FAIL: fold deltas 0, 0, 0, 0, 1.0357; (4) pass: PBO 0 (4 of 4 splits); (5) FAIL: 11 OOS events; (6) pass: AMD true, SMC true, 5m true.

A `promote_candidate` changes nothing by itself: any live wiring is a separate PR behind a mode flag (off / record / on), with the ENGINE hash impact stated, merged only with no open Omega position and the owner's word.
