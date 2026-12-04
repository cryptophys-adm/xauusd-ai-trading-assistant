# DPG-1: a plan that is stale at decide time (read-only study)

Owner, 2026-12-04 ~03:19Z: "Decision masih telat, harga sudah jauh di bawah entry BUY" (the 03:15Z BUY ENTER_LIMIT,
sweep_reversal, decided 130 s after its close, `decide_price_check.wrong_side` true). Read-only: D1 SELECTs only. No
price series here: R, counts and seconds.

## Pre-registered plan (frozen 2026-12-04T03:22Z, before any arm was simulated)

**Population.** Every `engine_decisions` row with stance BUY or SELL, a trade and a `decide_price_check` (the check
went live with #809 on 2026-12-02 16:24Z). Each decision is simulated on its own (no one-per-side stacking), from its
`decided_at`, on the feed's 1m bars in D1 `ledger_bars_1m`, with the ledger's own `simulateSignal` (fill window 8 h,
hold 72 h, SL+ at half way to TP1, stop first on an ambiguous bar). The outcome is `r_tp1`: a closed trade's R, 0 for a
cancelled plan or a WAIT. Pending or open outcomes are counted, never averaged.

**Arms.** Only `wrong_side` decisions differ between arms; every other decision is A1 in every arm.
- A0: the limit as issued, without EP2 (`limitSide: false`), the ledger before #809.
- A1: as today (EP2: a wrong-side limit is cancelled, `limit_wrong_side`).
- B: WAIT when `wrong_side`.
- C(x): when `wrong_side`, fill at market at the decide price if `away_r >= -x`, else WAIT; stop and targets kept, R
  on the new risk (fill to stop). x = 0.1. A decide price at or past the stop is a WAIT.
- D: C(0.25), the orchestrator's arm (d).
- E(k): when `wrong_side`, re-anchor the limit at the decide price minus k x the plan's risk in the trade's favour
  (a BUY below, a SELL above), k in {0.05, 0.1}; stop and targets kept; SL+ moves to the new entry when it sat at the
  old one; the limit is simulated as the ledger simulates any limit (EP2 included).

**Breakdowns.** Strategy (sweep_reversal vs the others), latency (<150 s, 150-300 s, >=300 s).

**Rule, fixed in advance.** An arm C, D or E is SUPPORTED over B only if, on the wrong-side decisions, it has at least
10 resolved trades, its sum of R beats B's by at least +2R, its mean R per trade is above 0, and it stays above B
without its single best trade. Otherwise NOT_PROVEN, and DPG-2's "on" defaults to B (WAIT, "price already past the
entry at decide time").

**Latency.** From `room_runs` (15m room `opened_at`, `concluded_at`) and `engine_decisions.decided_at`: the wait before
the room opens, the room, and the council plus the rest.

## Results (run 2026-12-04, bars to 03:27Z; 36 decisions, 19 `wrong_side`, every outcome resolved)

The remote run used the functions of `scripts/dpg1-study.mjs` and `simulateSignal` byte for byte (Cloudflare API, D1
SELECTs only); it returned only the aggregates below.

**Wrong-side decisions (19): sum R, trades, wins, mean R per trade, sum R without the best trade**

| arm | sum R | trades | wins | mean R | without best |
|---|---|---|---|---|---|
| A0 (limit rests, before EP2) | -4.53 | 15 | 1 | -0.30 | -5.00 |
| A1 (today, EP2 cancels) | -1.53 | 4 | 1 | -0.38 | -2.00 |
| B (WAIT) | 0 | 0 | 0 | - | 0 |
| C(0.1) (fill at decide price, away_r >= -0.1) | +0.30 | 7 | 1 | +0.04 | -2.00 |
| D (C(0.25)) | -1.70 | 13 | 1 | -0.13 | -4.00 |
| E(0.05) (re-anchored limit) | +0.46 | 11 | 2 | +0.04 | -2.02 |
| E(0.1) | -1.03 | 12 | 2 | -0.09 | -3.71 |

**All 36 decisions:** A0 -3.27R (28 trades), A1 +0.17R (15), B +1.70R (11), C(0.1) +2.00R (18), D 0.00R (24),
E(0.05) +2.15R (22), E(0.1) +0.67R (23).

**Breakdowns (wrong side):** sweep_reversal 2 decisions, no trade in any arm (both cancelled or WAIT); the others 17
carry every number above. Latency <150 s: 14 (B 0, A1 -2.00R, C(0.1) +0.30R, D -0.70R); 150-300 s: 4 (A1 +0.47R from
one trade, E(0.05) +0.98R, E(0.1) +1.29R, both one win and one loss); >=300 s: 1 (0R in every arm).

**Verdicts (the frozen rule):** C(0.1) NOT_PROVEN, D NOT_PROVEN, E(0.05) NOT_PROVEN, E(0.1) NOT_PROVEN. No arm reaches
10 resolved trades with +2R over B; the two positive arms (C(0.1), E(0.05)) are each one +2.3R/+2.5R trade away from
-2R. What is clear: a wrong-side limit left to rest (A0) is adverse selection (1 win in 15 fills, -4.53R); waiting for
price to come back to a stale entry is the worst arm. DPG-2's "on" is therefore B: WAIT, "price already past the entry
at decide time".

**Caveats.** Two days of data (since #809). Arms C and D enter "at market" through `simulateSignal`'s market rule (a
bar must reach the decide price), so a few rows read cancelled where a broker would have filled. R is on each trade's
own risk (C, D and E change the risk). The 03:15Z decision of 2026-12-04 reads cancelled here (EP2 on the first 1m bar)
while its ledger row was still pending at the run (the ledger's next sweep).

## Latency (BUY/SELL decisions since 2026-11-27, n = 140)

| part | mean | max |
|---|---|---|
| bar close -> 15m room opens | 94 s | 647 s |
| room (open -> concluded) | 28 s | 121 s |
| room concluded -> decided (council and the rest) | 48 s | 85 s |
| total | 170 s | 771 s |

The wait before the room opens dominates: 112 of 140 rooms open 43-90 s after the close (the closed bar's arrival);
19 open at 126-300 s; 5 open at ~645 s, the 15-minute sweep (`10-59/15`) picking up a room the queue missed, which is
every decision above 700 s. The room and the council are about 76 s together and run in sequence (the council reads the
room). Possible without touching the decision: an earlier missed-room sweep (about 3 minutes after the close instead of
10) would cut the 645 s tail; the bar wait is the pull adapter's. Pre-close work cannot replace the room (it needs the
closed bar). The decide-time gate (DPG-2) is the cheap guard against the rest.
