# Council incident since 2026-11-30: root-cause diagnosis (2026-12-02)

Read-only: D1 SELECTs on `engine_decisions`, `signal_ledger`, `router_calls` and `ledger_bars_1m` (only the sign of the
next-4-hour move is used), plus the code. Counts, rates, R and verdicts only; no prices. Context: `scripts/studies/rfc1/rfc1-report.md` §B.

## Short answer

The incident is three changes that landed together, and they can be partly separated because both models ran on both
feeds:

1. **The model (main cause of the flat confidence and the poor selection).** Claude Haiku's council confidence sits at
   0.50 on every feed: 0.51 mean on MT5 (173 decisions, 6 distinct values, 0.45–0.60), 0.50 on TradingView (8). gpt-oss-120b
   on the same MT5 feed answered 0.67 (non-WAIT, 13 distinct values), 0.76 on TradingView. **The feed does not flatten
   confidence; the model does.**
   Haiku also does not discriminate between bars: with the short side allowed on 92% of its bars, it returned SELL on 43%
   of them, and its SELLs were right on the next-4-hour move only 42% of the time (32 of 76), against a 55% base rate of
   down moves in its own window (97 of 177). gpt-oss's SELLs before 11-30 were right 63% of the time (48 of 76) against a
   51% base rate. **Haiku sold at random, below the base rate; gpt-oss selected.**
2. **The inputs (the cause of the SELL skew).** The one-sidedness is in the guardrails and the quorum, not the model.
   In Haiku's window the quorum's short share averaged 0.80, the short side passed every guardrail on 92% of bars and the
   long side on 10%. No model could have bought there: Haiku asked for BUY once in 181 bars, and the long side was closed on 90% of them.
   Before 11-30, gpt-oss saw the same bearish lean (short share 0.81 on TradingView) but the short side passed on only
   48% of bars (the quorum check passed 72%, the room check 67%).
3. **A guardrail hold (a third, unreported confound).** From 2026-11-27 02:03Z the zone-priority breaker
   (`src/zone-readings.mjs`, `runZoneBreaker`, KV `zone-priority:breaker:v1`) holds `zone_ahead` on its typing rule
   (`zone_rules_held: [{ rule: "zone_ahead", by: ["typing"] }]` on 343 decisions since). Before the hold `zone_ahead`
   blocked the long side on 54% of bars; since, it is not in the checks at all. The `room` check's pass rate rose at the same time
   (short side 0.67 before, 1.00 in Haiku's window). So the guardrails let more trades through in exactly the window the
   model changed.

The feed switch (TV → MT5) itself is the smallest effect found: gpt-oss ran on MT5 (`mt5`/`mt5_fallback`) for 149 decisions
from 11-26, with normal confidence (0.67) and both sides traded, and Haiku's 8 TradingView decisions were as flat as its
MT5 ones.

## The numbers

### Confidence by model and feed (council decisions from 2026-11-16)

| Model | Feed | Decisions | Non-WAIT | Mean conf (non-WAIT) | Distinct values |
|---|---|---|---|---|---|
| gpt-oss-120b | TradingView | 797 | 264 | 0.756 | 21 |
| gpt-oss-120b | MT5 (all three labels) | 149 | 40 | 0.670 | 13 |
| Claude Haiku 5.5 | MT5 | 173 | 74 | 0.510 | 6 |
| Claude Haiku 5.5 | TradingView | 8 | 3 | 0.500 | 2 |

Haiku's stance × confidence: SELL 0.50 ×58, 0.55 ×15, 0.45 ×2, 0.60 ×1; BUY 0.50 ×1; WAIT 0.42–0.60.

### The inputs (guardrails and quorum), per regime

| Regime | Bars | Quorum short share | Long allowed | Short allowed | BUY | SELL |
|---|---|---|---|---|---|---|
| gpt-oss before 11-30 (from 11-16) | 927 | 0.763 | 12% | 46% | 42 | 251 |
| Haiku 11-30 → 12-02 14:00Z | 181 | 0.807 | 10% | 92% | 1 | 76 |
| gpt-oss from 12-02 14:00Z | 19 | 0.324 | 90% | 16% | 9 | 2 |

Pass rates of each check from 11-23 (long / short): quorum, gpt-oss before 0.40 / 0.72 vs Haiku 0.12 / 0.92; room
0.64 / 0.67 vs 0.91 / 1.00; `zone_ahead` long 0.46 before the hold, absent after.

### Selection (next 4-hour move from the decision, sign only; from 11-23)

| Regime | Down-move base rate | SELLs right | BUYs right |
|---|---|---|---|
| gpt-oss before 11-30 | 51% (238 of 463) | 63% (48 of 76) | 45% (19 of 42) |
| Haiku | 55% (97 of 177) | 42% (32 of 76) | 0 of 1 |
| gpt-oss from 14:00Z | 88% (7 of 8) | 2 of 2 | 0 of 9 |

### Outcomes in the Signal Ledger (one open per side; the no-stacking hold removes many)

| Model | Feed | Closed | Wins | Net R |
|---|---|---|---|---|
| gpt-oss-120b | TradingView | 126 | 54 | +40.5 |
| gpt-oss-120b | MT5 | 20 | 6 | +0.7 |
| Claude Haiku 5.5 | MT5 | 30 | 7 | −2.4 |

RFC1's 68 closed decisions at 19% (about −33.9 R) score every decision on its own; the ledger's one-per-side rule
keeps fewer of them. Both readings agree on the direction: Haiku's decisions lost.

## Haiku and the prompt/schema: what was checked

- **No truncation and no parse fallback.** `router_calls` holds 188 `ok` Claude council calls and no invalid, timeout or
  cut-off one; output averaged 591 tokens (max 1,541) against a cap of 8,000 (`ROUTER_OUTPUT_CAP.decision_council`).
  `council_errors` on Haiku records is `not_natural_language:field_name` on 7 of 181. That is a wording check, and gpt-oss
  hits it at a similar rate (40 of 573).
- **Little thinking.** The council call runs Haiku at `effort: "low"` with adaptive thinking (`src/provider-router.mjs:299`);
  about 590 output tokens, thinking included, is very little reasoning over a 16k-token evidence pack.
- **The schema drops the confidence range.** `claudeSchema` removes `minimum`/`maximum` (`src/claude-shadow.mjs:121`), as
  structured outputs require. The validator still checks 0–1 (`validateCouncil`). This does not explain 0.50.
- **The confidence wording (v2) is not the cause.** `confidence_prompt` v2 (`src/decision-engine.mjs:957`) has been on
  every decision since 2026-11-17. gpt-oss ran under it for two weeks with a spread-out confidence. The wording does
  name the floor ("Below 0.4 a BUY or SELL becomes WAIT") and asks that cautions lower confidence. A model that anchors
  near the middle of the scale reads that as "answer about 0.5". Haiku does.
- **No confidence default.** `decide()` clamps the answer to [0, 0.95] (`src/decision-engine.mjs`, `decide`). The
  fallback path uses the strategy engine's confidence, but every Haiku record here is `source: "council"`, so no default
  filled in a value.

## gpt-oss since 2026-12-02 14:00Z

19 council decisions, 9 BUY and 2 SELL, mean non-WAIT confidence 0.57. The inputs flipped long (quorum long share 0.68;
long allowed 90%), and the next 4 hours fell on 7 of 8 measurable bars, so its 9 BUYs were all wrong on that horizon. The
ledger shows 2 closed, 0 wins. **n is far too small to say whether gpt-oss on MT5 inputs is back to its pre-11-30 regime.**
Its confidence is back to a spread (0.50–0.70), not flat.

## What this means

- **Keep `ROUTER_DECISION` off.** The model effect is real and separate from the feed. The shadow council (#806) is the
  right way to measure Sonnet 5.5 and Opus 5.5 on the same evidence before anything goes live.
- **Calibrate confidence per model.** A single floor cannot serve a model whose scale is 0.45–0.60 and one whose scale is
  0.5–0.95. That is the calibration PR beside this note. `min_confidence` stays 0.40.
- **Look at the inputs separately.** The quorum and guardrails were one-sided for days (long allowed on 10% of bars), and the
  `zone_ahead` hold has loosened the guardrails since 11-27. That is the zone-priority breaker working as designed on its
  typing rule, but it coincides with the incident, and its 7-day hold ends about 12-04. Whether the quorum read the market
  correctly in that window is a witness question (RFC1 E), not a council-model one.

## Not verified

- **The three changes overlap in time** (the 11-27 hold, the 11-30 feed and model switch). The model effect rests on the
  confidence scale on both feeds and on selection against the base rate, both of which are within-window comparisons. It is not a
  clean experiment.
- **Coarse outcome proxy.** The next-4-hour sign stands in for selection quality, not for the trade's own outcome (stops,
  targets and fills are in the ledger figures).
- **Thin Haiku-on-TradingView sample.** It has 8 decisions, so it supports only the confidence-scale point.
- **Whether `effort: "low"` causes the flat confidence on Haiku is not tested.** The shadow council runs the default effort.
