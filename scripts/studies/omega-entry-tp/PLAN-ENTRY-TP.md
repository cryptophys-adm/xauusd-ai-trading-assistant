# OMEGA-ENTRY-TP: is the Omega entry late and the TP too close? (frozen before computing)

Owner (2026-12-04, via the orchestrator): "setup decision terlambat dan TP terlalu dekat, sehingga sering terkena SL" (the setup decision comes late and the TP is too close, so the SL is hit often).

The study works under the owner's grant for Omega studies:
- read-only, with D1 SELECT only through the Cloudflare execute tool;
- no writes, no deploy, no change to src/, no switch;
- price-free output: counts, rates, R, ATR multiples and minutes only.

## Held-out hygiene (binding, my own constraint)
harmonic-prz-study-v2 and HMTF-CP-FWD hold out every 1m bar from 2026-12-03T05:00Z (minute_ms 1796274000000) onward. Both run on 2026-12-24.
- This study reads 1m bars before that instant only. It reuses the pre-cutoff HMTF 1m export (bars1m.json f1fc92a8…, 11-17T23:04Z → 12-03T04:59Z).
- A trade is replayed only if its whole replay window ends before the cutoff.
- Of the 176 closed trades, 8 closed after it. They and any trade whose window crosses the cutoff are counted as excluded, not scored.
- The 1m bars start at 11-17T23:04Z, so trades filled before then cannot be replayed. They are counted.

## Data (sha256)
- data/trades.json ca0979ca44f59ff1850f0939d243a83c308c282537ff3901ca39c4bd9224d8fc: the 176 signal_ledger rows with omega_status = 'closed'.
  - Fields: id, source, candle_key, opened_at, side, entry, stop, tp1, tp2, trading_mode, omega_filled_at, omega_closed_at, omega_exit, r_omega.
  - Also omega_json's mfe_r, mae_r, tp_moves and sl_moves.
- data/decisions.json cfefd7b8ac91270713f774a59e50012ac6822c570afb28492004eac70cfa80cd: engine_decisions from 2026-11-08 to 2026-12-04T02:00.
  - Fields: decision_key, bar_close, stance, guardrails.long.allowed, guardrails.short.allowed, strategy.atr_h1, trading_mode.
- data/bars1m.json f1fc92a8…: as above.
- Code: src/quant-cost-model.mjs at origin/main, sha256 2b34f253… (applyExecutionCosts with DEFAULT_REALISTIC_COST_MODEL, 0.01 lots). The script's sha256 is frozen at its first run.

## Trade definitions
- Direction: BUY or long is +1, SELL or short is −1.
- Entry is signal_ledger.entry, filled at omega_filled_at. Omega places a limit order at the entry; fill slippage is not modelled.
- SL is signal_ledger.stop. risk = |entry − stop|, and R is measured in that unit.
- The trade's decision is the engine_decisions row whose decision_key equals candle_key. atr_h1 is that decision's strategy.atr_h1.
- Actual outcome:
  - r_omega is Omega's realized R.
  - Net actual R applies the same cost model to exit = entry + dir × r_omega × risk, opened at omega_filled_at and closed at omega_closed_at.
- Groups:
  - stop: omega_exit = 'stop'.
  - winners: omega_exit in {target, trailed_target}, or sl_plus with r_omega > 0.
  - confidence_drop and other exits are in neither group. They are included in tercile tables and in Q2/Q3 replays.
- Split: time-ordered by omega_filled_at among scored trades. 70/30 at the 70th percentile fill time.

## Q1 lateness
Each figure is computed on bars closed at or before the fill minute: 15m and 1H bars aggregated from complete 1m buckets.

Metrics:
- m15: the move in the trade's direction over the last 4 closed 15m bars, (last close − open of the first) × dir. Given in ATR(1H) and in R.
- h1: the same over the last 4 closed 1H bars.
- swing: distance from the entry to the adverse extreme of the last 16 closed 15m bars (the lowest low for a long, the highest high for a short), dir × (entry − extreme). Given in ATR and in R.
- time-to-decision, in minutes:
  - The trade's decision bar_close minus the bar_close where the uninterrupted run of decisions with guardrails[side].allowed === true, ending at the trade's decision, began.
  - "Uninterrupted" means consecutive 15m bar_closes 15 minutes apart, each with allowed true. A missing decision or a false breaks the run.
  - If the trade's own decision is not allowed, the value is null and the trade is counted.
  - "Allowed" is the guardrails flag. The council stance is not used, because stance is the decision itself.

Tests:
- Family F1 (Holm, 4 tests): winners − stop, difference in means, for m15 in R, h1 in R, swing in R, and time-to-decision.
- The ATR versions are descriptive.
- Stop-out rate by tercile of m15 in R. Terciles use all scored trades and all exits; descriptive.

## Q2: TP distance
- Planned TP1 and TP2 distance in R (|tp − entry| / risk), from signal_ledger.tp1 and tp2. These are the signal's plan. tp_moves are counted, because Omega may move its TP.
  - Report the distribution (median, quartiles) per trading_mode.
- Counterfactual replay on the 1m path from the fill minute:
  - Same entry and SL. The first touch wins, and an SL and TP touch in the same 1m bar counts as SL.
  - The fill-minute bar can hit the SL but not the TP.
  - Horizon: 480 minutes. An open position is marked to market at the last 1m close inside the horizon.
  - Arms: TP at 0.5R, 0.75R, 1R, 1.5R and 2R; the plan TP1; the plan TP2. A plan TP not ahead of the entry leaves that arm unscored, counted.
- Per arm, report:
  - hit rate;
  - mean net R per trade, which is the expectancy;
  - total net R;
  - realized break-even win rate = mean loss / (mean win + mean loss), using net outcomes;
  - the cost-free fixed-ratio break-even 1 / (1 + x).
- Family F2 (Holm, 9 tests: the 7 arms plus the 2 SL arms below): paired arm net R − actual net R, on the same trades.

## Q3: SL distance (secondary)
- SL at 1.25× and at 1.5× the original distance. R is renormalized to the new risk, and TP is the plan TP1. These two arms are in F2.
- Descriptive: the same SL variants with TP at 1R of the original risk.
- Report the stop-out rate of each against the original SL with TP1.

## Q4 (descriptive)
For trades whose actual exit is 'stop', and separately for the counterfactual SL hits of the plan-TP1 arm: did price first reach +0.3R in favour (on highs and lows) before touching the SL, or go straight against? Report the share.

## Statistics
- CIs: day-block bootstrap, 2000 resamples, seed 20261204, 95% percentile, on train and on test.
- p: two-sided from the test bootstrap, floored at 1/2000.
- Verdicts:
  - INSUFFICIENT: any compared group has fewer than 30 test trades.
  - proven: the test CI excludes 0, the train estimate has the same sign, and the Holm-adjusted p < 0.05.
  - not_proven: anything else.
- Expectation, stated in advance: with about 120–150 replayable trades and about 30% on test, the Q1 group tests (stops ≈ 32 in total) will be INSUFFICIENT, and Q2/Q3 paired arms will have about 40 test trades.
