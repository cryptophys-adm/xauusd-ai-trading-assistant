# Stage A widening: decision-ledger backfill (cryptophys.stage-a-ledger-backfill.v1)

The owner, 2026-12-16 via the orchestrator: "Perluas definisi posisi". The orchestrator's go (09:57Z): run a read-only backfill of `be_1r` and `time_36` on the decision ledger first. It decides whether the ledger arm (PR 4) is worth building.

## How it was run

`ledger-backfill.mjs` is offline and read-only. It is the pure block between the `PURE BLOCK` markers (sha256 `de03811b6aeb46e207da25371c1bee930b2d41b84a5c3ba807263ad971fe0fe3`) plus a CLI over saved extracts.

Production D1 is not reachable from the shell here. So the block was pasted verbatim into the Cloudflare API sandbox, which:
- read `signal_ledger`, `ledger_bars_1m` and `omega_intents` with SELECTs only;
- ran `runStudy` there;
- returned only R, counts, times and labels.

Nothing was written. The run was on 2026-12-16 at about 10:40Z.

**Inputs**
- 225 closed decision-ledger signals (`source = 'decision'`, filled).
- 27,780 feed 1m bars from 2026-11-17 23:04Z.
- 155 done live open / place_limit intents.

**Coverage**
- 57 signals filled before the bars start were dropped.
- 168 were replayed.
- 74 of those overlap a live position (same side, issued within the signal's 15m bar) and are left out of the ledger arm's gate.

**The ledger arm: 94 trades**, about 3.2 a day from 11-18 to 12-16. Only 10 fall after 12-09, about 1.4 a day: the Decision Engine has issued fewer signals since December.

**Baseline** (the original stop, or a full close at TP1; nothing else): mean −0.024 R. 40 hit their target, 54 were stopped. Median TP1 is 1.26 R. 35 of 94 reached +1R.

## Result (R gross; the gate reads acted rows only)

| Family | n | acted | rate | mean ΔR (acted) | mean ΔR (all) | better / worse | sign p | worst added DD | gate |
|---|---|---|---|---|---|---|---|---|---|
| be_1r | 94 | 20 of 30 | 0.21 | **+0.296** | +0.063 | 16 / 4 | **0.006** | 0 | not yet (20 < 30) |
| time_36 | 94 | 36 of 30 | 0.38 | −0.001 | 0.000 | 21 / 15 | 0.203 | 0 | **fails** (mean ≤ 0, p ≥ 0.05) |

With the 74 overlapping rows included (information only, not a gate):

| Family | n | acted | mean ΔR (acted) | better / worse | sign p |
|---|---|---|---|---|---|
| be_1r | 168 | 32 | −0.266 | 21 / 11 | 0.055 |
| time_36 | 168 | 56 | −0.196 | 31 / 25 | 0.252 |

Since 12-09 alone: 10 ledger-arm trades. be_1r acted 2 times (both +1R); time_36 acted 3 times (mean +0.77 R).

## Reading

**be_1r has an edge on the decision ledger's own trades.**
- 16 of its 20 actions saved a stopped trade (−1R to 0).
- 4 cut a winner. Those 4 had TP1 of 2.0 to 3.0 R and came back to entry first.
- p = 0.006, and no added drawdown.
- It is 10 actions short of the gate. At 1.4 trades a day and a 21% act rate, the arm adds about 0.3 actions a day, so about 5 weeks from now.

**time_36 is flat** (mean ΔR −0.001 over 36 actions): closing at the 36th 5m bar neither helps nor hurts. It fails the gate as specified.

**The overlap matters.**
- The overlapping trades are the ones Omega took live.
- On them be_1r is negative (−0.266 on the acted rows): cutting at entry lost more winners there than it saved.
- So the ledger arm must stay separate from the live arm, as proposed, and the two must never be pooled.

**Is the ledger arm worth building?** Yes for be_1r. For time_36 it would only confirm a flat result.

## Limits

- R is gross: no spread or commission, the same for both arms.
- The overlap match is a heuristic (side and time); an exact match needs the intent's `decision_key`, which only newer intents carry.
- 1m bars from the feed, not the broker; a bar touching both levels is stopped first; breakeven arms from the bar after +1R.
- The baseline is the plain one defined in the proposal, not the ledger's own management (progressive stop, TP2).
