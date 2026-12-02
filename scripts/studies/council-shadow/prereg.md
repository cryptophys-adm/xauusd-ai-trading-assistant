# Pre-registration: the shadow council on Claude Sonnet 5.5 and Claude Opus 5.5 (2026-12-02)

Written and committed before the shadow code exists and before any shadow answer is recorded. The evaluation is
`scripts/council-shadow-eval.mjs`; its results go in a later PR. Nothing here changes live behaviour.

## Why

The RFC1 diagnostic (xauusd#798): the council on Claude Haiku from 2026-11-30 produced 68 trades at a 19% win rate
(−33.9 R), 76 SELL against 1 BUY; on Workers AI gpt-oss-120b up to 11-30, 500 trades at 60% (+196 R). The owner turned
`ROUTER_DECISION` off (the live council is gpt-oss-120b again) and chose to measure Claude Sonnet 5.5 and Claude Opus 5.5
in shadow (the owner: "Opus & sonnet").

## What is measured

- **The shadow decisions.** At every 15m decision, after the live council answered, the identical evidence and prompt go
  to each shadow model (`claude-sonnet-5-5`, `claude-opus-5-5`; adaptive thinking at the model's default effort; the
  council's output schema). Each answer goes through the same guardrails and plan selection as the live answer
  (`decide()`), giving the shadow's would-be stance and trade on that bar. Never executed.
- **The comparison.** Each shadow model's would-be trades against the live gpt-oss decisions **on the same bars**: only
  bars where both the live council and that shadow model answered validly count, for both sides.
- **The fills and costs.** The Signal Ledger's fill rules (`simulateSignal`: the 8-hour fill window, the stop first on an
  ambiguous bar, the 72-hour hold) on the 15m feed bars, net of the realistic cost model (spread by session, slippage 8
  points a side, commission 7 USD per lot round trip: SL-D3's costs), and again at 1.5× those costs.

## The bar (fixed now; a shadow model passes only if every line holds)

1. **Sample:** at least 50 non-WAIT shadow decisions (after the guardrails) on the compared bars.
2. **Out-of-sample expectancy > 0:** the newest 40% of the compared bars by time (the first 60% is in-sample; nothing is
   fitted, the split is for reading stability).
3. **Better than live on the same bars:** the shadow's net R over all compared bars above the live council's net R over
   the same bars.
4. **Holds at 1.5× costs:** conditions 2 and 3 still hold with every cost scaled by 1.5.
5. **Folds:** the compared bars split into 5 chronological folds; the shadow's net R is positive in at least 3 of them.
6. **Not one-sided:** when the market moved both ways over the compared bars (at least 20% of the compared bars' next
   4-hour moves up and at least 20% down, from the 15m closes), the shadow's non-WAIT decisions include both BUY and SELL,
   each at least 10% of them.

Fewer than 50 non-WAIT shadow decisions: `insufficient_n`, whatever else holds. A model that passes is
`promote_candidate`. Either verdict changes nothing live: making a model live is a later, separate PR that needs the
owner's word.

## What is reported beside the verdict

Per model: decisions compared, valid answers, refusals and timeouts, agreement with the live stance, the BUY/SELL/WAIT
split, win rate, net R and expectancy (all, in-sample, out-of-sample), the 1.5× numbers, fold net R, tokens and USD per
decision. The live council's same numbers on the same bars. The data's date range and where it came from.

## Data handling

The evaluation reads a D1 dump (`engine_decisions`, `council_shadow_outputs`, `council_shadow_trades`) and the feed's 15m
bars, read-only. Raw prices stay outside the repository; the report carries R, counts and rates only.

## Amendment 1 (2026-12-02, before any shadow call or data)

Committed before the switch was ever on: no shadow answer exists, so the bar above is unchanged and this is still
pre-registration. It changes how the sample is drawn, not how it is judged.

- **Spread over the day.** Each model spends at most cap/24 for each UTC hour begun (unused budget carries forward
  within the day; the daily cap is unchanged: Opus 10 USD, Sonnet 5 USD). A bar past the budget is skipped
  (`shadow_budget`), never answered later. Without this, Opus at about 0.3–0.45 USD a call would use its cap by about
  08:00 UTC and the sample would be mostly Asian-session bars.
- **Answered after the decision, from the cron.** The decision only stashes the request; the 5-minute cron runs it, at
  most two bars a sweep, oldest first. Each answer records `shadow_lag_s` (the live decision's time to the shadow's
  answer). The comparison is unaffected: the shadow sees exactly the evidence the live council saw at the bar.
- **Rate limits.** A 429 skips that model for 15 minutes (its own backoff); the bars in that window are skipped.
- **Reported beside the verdict:** per model, the compared bars by UTC session (Asia, London, New York) and the median
  `shadow_lag_s`, so a skew in the sample is visible.
