# omega-entry-tp: OMEGA-ENTRY-TP (is the Omega entry late and the TP too close?)

This is a read-only study, run under the owner's grant for Omega studies (2026-12-04).

What it does not do:
- It changes nothing in src/ and touches no switch or knob, and it does not deploy.
- D1 is read with SELECT only.
- Its output is price-free: counts, rates, R, ATR multiples and minutes.

Held-out hygiene: harmonic-prz-study-v2 and HMTF-CP-FWD hold out the 1m bars from 2026-12-03T05:00Z onward.
- This study reads only the 1m bars before that point. The script throws if a later bar is present.
- A trade is replayed only if its 480-minute window ends before the cutoff.

| file | sha256 |
|---|---|
| PLAN-ENTRY-TP.md (frozen before computing) | b54ae4dd7dc0f97d4587ecd046425497897b4d38b7274a3bc78d1e4aa01a9f89 |
| study.mjs (run once) | 7b2e4c238870ce072ab437abfd93f3b65b61edf98b83a5c0b4bd869ff50e4fad |
| result.json (price-free) | a28dc06631ba952c8cc8f2d321c8b75a826e6dda76e8b4f6acf6f4983bed8254 |

## Data (not committed; `data/` is git-ignored)

| file | source | sha256 |
|---|---|---|
| data/trades.json | `signal_ledger` rows with omega_status = 'closed' (176): id, source, candle_key, opened_at, side, entry, stop, tp1, tp2, trading_mode, omega_filled_at, omega_closed_at, omega_exit, r_omega, plus omega_json mfe_r, mae_r, tp_moves and sl_moves | ca0979ca44f59ff1850f0939d243a83c308c282537ff3901ca39c4bd9224d8fc |
| data/decisions.json | `engine_decisions` from 2026-11-08 to 2026-12-04T02:00: decision_key, bar_close, stance, guardrails.long.allowed, guardrails.short.allowed, strategy.atr_h1, trading_mode (json_extract) | cfefd7b8ac91270713f774a59e50012ac6822c570afb28492004eac70cfa80cd |
| data/bars1m.json | `ledger_bars_1m` with minute_ms < 1796274000000, the same file as harmonic-mtf | f1fc92a8f7bd38f434bd64cbca71b592bfb51ea8723f64138d0fd68270d8afaf |

Re-run: `node scripts/studies/omega-entry-tp/study.mjs scripts/studies/omega-entry-tp .` (the cost model is src/quant-cost-model.mjs 2b34f253…).

## Results in brief

124 of the 176 closed trades were scored. 43 were filled before 1m coverage (11-17) and 9 cross the held-out cutoff.

- Q1, lateness: every verdict is "insufficient" (8 stop-outs on test).
  - Descriptive: stop-outs follow a smaller prior 15m move (median 0.06R against 0.70R for winners) and sit closer to the adverse swing extreme (1.5R against 2.2R).
  - The stop rate does not rise with the prior 15m move.
- Q2/Q3, TP and SL distance: every verdict is "not_proven" (37 test trades).
  - Wider targets have the higher mean on all periods (2R and plan TP2 about +0.29R against Omega's actual +0.18R).
  - On test, every counterfactual is below the actual exits.
  - A wider SL lowers the stop rate but also lowers expectancy.
- Q4: one-third of actual stops first went +0.3R in favour; two-thirds went straight against.
