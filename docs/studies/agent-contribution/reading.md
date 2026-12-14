# Agent marginal-contribution study: reading (13 Dec 2026)

Owner 2026-12-13 via the orchestrator: "setuju, jalankan skor v4 dan studi kontribusi agen". This is a read-only report: D1 SELECT on `room_runs`, `outcome_scores` and `weighting_states`, plus one KV GET of each timeframe's bar series. It contains no prices and no actor columns.

- **Script:** `scripts/studies/agent-contribution/study.js`, run in the Cloudflare API sandbox so the ~80 MB of run documents are reduced server side.
- **Results:** `docs/studies/agent-contribution/results/h1-h4.json` (H1, H4) and `results/m15-d1.json` (15m, D1): counts, rates and token totals per seat; no prices, no actor columns, no candle, run or account IDs.
- **Window:** 13 Nov to 12 Dec 2026, about 29 days.

## Method
- **Room stance.** Each room's stance comes from the deterministic replay the weighting tuner uses (`src/weighting-replay.mjs` `replayQuorum`, copied verbatim):
  - The direction is the moderator's bias. The stance is BUY or SELL when more than the quorum share (0.5) of the agents' reputation weight holds that bias; otherwise WAIT.
  - The weights are `weightFromSums` under `WEIGHTING_DEFAULT`, since `weighting_states` is empty (no point has been activated).
  - The replay matches the live moderator's stance in 89–91% of rooms.
- **Ablation.** The replay is re-run with one agent's vote removed. A flip is a room whose stance changes.
- **Better or worse.** Each flip is scored by v3: the counterfactual stance's result is compared with the baseline's, using the stored v3 result for that candle and stance, else `scoreStance` on the feed bars.
  - **marginal_hits** = hits lost without the agent minus hits gained without it. Positive means the agent helps.
  - v4 joins once PR #1017 (merged 13 Dec, recording since the reopen) has about two weeks of rows; trade outcomes join once i5fy's signal↔fill join lands.
- **Redundancy.**
  - Pairwise agreement and correlation of the biases (+1 / 0 / −1) over rooms where both agents sat, n ≥ 20.
  - Leave-one-out predictability: the others' majority bias against the agent's own base rate. Lift is the predicted rate minus the base rate.
- **Cost.** Tokens and calls per agent come from the run documents' steps: open and debate as active seats, shadow as benched seats. Almost every call is on one model (`gemma-4-26b-a4b-it`), so a token share is close to a neuron share. Steps answered from the memo carry `usage_tokens = 0`, so tokens are a lower bound.
- **Significance.** A two-sided sign test on (without_worse, without_better) per agent, with Holm across the 20 agents.

## Findings
1. **No agent's marginal effect is significant after Holm.**
   - The strongest, over all rooms:
     - chronos_matrix: +21 hits, 58 vs 37, raw p = 0.04;
     - news: +21, p = 0.057;
     - order_blocks: +17, p = 0.064.
   - With 20 tests, Holm needs p < 0.0025, so none of these clear it. Individual seats move the room stance in about 7–10% of their rooms, and the flips split nearly evenly between better and worse.
2. **Neutral-heavy voters dilute the quorum on H1.**
   - decision_matrix is NEUTRAL in 96% of H1 rooms. Removing it would have been better 17 times against 6 (raw p = 0.035, marginal −11).
   - risk (88% NEUTRAL on H1) is −10 (20 vs 10). tactical_muscles is −8 (18 vs 10).
   - The mechanism: a NEUTRAL vote adds weight to the denominator and pushes rooms to WAIT. On 15m the same seats are neutral-to-positive.
3. **Clear redundancy between the timeframe-indicator seats and prophet.**
   - h1|prophet corr 0.965 (95% agreement, n = 460); h4|prophet 0.976 (n = 112); m15|prophet 0.904 (n = 117).
   - prophet costs 5.24M tokens for +3 marginal hits (p = 0.84). h1 + h4 + m15 together cost 0.63M.
   - aegis_footprint|fabio_amt corr 0.81 on 15m. The mean pairwise correlation is 0.19–0.27.
4. **Cost against value.** All rooms together spent 44.5M tokens in the window.
   - risk: 7.47M tokens (the largest), marginal 0 (60 vs 60).
   - supertrend: 5.79M tokens, +13 (p = 0.24).
   - prophet: 5.24M tokens, +3.
   - The benched seats' shadow calls burn 3.08M tokens (7%) while seating in almost no rooms: projection 0.66M, technical 0.65M, interstellar_eyes 0.59M, macro_aether 0.55M, m15 0.20M, aegis_footprint 0.14M, chronos_matrix 0.08M, fabio_amt 0.08M, order_blocks 0.06M, supertrend 0.05M, kinetic_engine 0.01M.
5. **D1 has too few rooms to say anything** (18 rooms, 14 scored).

## Pruning list (ranked by value per million tokens, lowest first; a signal, not a verdict)
| Seat | Tokens (active + shadow) | marginal_hits | Note |
|---|---|---|---|
| macro_aether | 0.96M + 0.55M | −7 | Mostly benched; H1 −3. |
| tactical_muscles | 2.22M | −7 | H1 −8 (neutral-heavy). |
| projection | 0.87M + 0.66M | −3 | Already being removed (PR-C, Wed 16 Dec). |
| interstellar_eyes | 0.67M + 0.59M | −2 | Mostly benched. |
| technical | 0.68M + 0.65M | −1 | Mostly benched. |
| risk | 7.47M | 0 | Largest spend; H1 −10 (neutral-heavy), 15m +10. |
| prophet | 5.24M | +3 | Redundant with h1/h4/m15 (corr 0.90–0.98). |
| aegis_footprint | 1.18M + 0.14M | +2 | Corr 0.81 with fabio_amt on 15m. |

At the other end, by value per million tokens: order_blocks (+11.3/M), chronos_matrix (+9.4/M), m15 (+4.8/M), news (+5.4/M) and fabio_amt (+4.7/M).

## Limits
- v3 is a symmetric 1:1 race (the reason for v4), so "better or worse" is coarse.
- The replay is a deterministic proxy for an LLM moderator (89–91% agreement).
- Tokens are a lower bound (memo hits are 0).
- The window is one month in one regime mix. No multiple-testing-adjusted effect survives, so read the list as where to look, not what to cut.
- **Next step:**
  - Re-run on v4's R once #1017 has two weeks of rows, and on trade outcomes once i5fy's join lands.
  - Recount the benched seats with i5fy's query before Wed.
