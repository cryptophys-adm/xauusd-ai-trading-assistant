# PR-RFC1 pre-registration (xauusd#798)

Fixed before any data is read for the analysis. Read-only study: zero diff under `src/` and `local-engines/`; ENGINE hashes stay main's.

## Promotion bar

A `promote_candidate` needs all six:

1. Guards: OOS net R > the baseline's OOS net R. Additive rules: (baseline ∪ rule, one open per side) OOS net R > the baseline's, and the rule's own OOS expectancy > 0.
2. It still holds at 1.5× cost (OOS net R > 0 and above the baseline at 1.5×).
3. A positive delta against the baseline in at least 3 of 5 purged walk-forward folds (1-day embargo).
4. PBO ≤ 0.5 over the grid tried. A rule with no grid has no PBO, so this condition fails.
5. At least 20 OOS events: blocked decisions for a guard, the rule's own trades for an additive rule.
6. The no-lookahead check passes.

Otherwise the verdict is `hold` (the failed conditions named), or `insufficient_n` under 20 OOS events. The split is a 60/40 chronological cut of the decision window. Costs are `DEFAULT_REALISTIC_COST_MODEL` (round trip = spread + commission + 2 × slippage, SL-D3) with the 1× / 1.5× / 2× ladder. DSR and the bootstrap CI are information, not gates.

## Cells judged against the bar

- B. `min_confidence` ∈ {0.40, 0.50, 0.55, 0.60, 0.65}, as guards against the recorded decisions. PBO is over this grid.
- C. A `MANIPULATION_ACTIVE` hard block, as a guard: the AMD state MANIPULATION, not yet reclaimed (DISTRIBUTION).
- D. The SMC 5m confirmation (`smcConfirm5m`, pinned SMC_V1), as a guard in three variants:
  - D1, every decision;
  - D1 on continuation agents only;
  - reversal agents confirmed by a wick / EQH-EQL sweep or a CHoCH instead of a BOS.
- E. The horizon-matched HTF weights per mode against the current `WITNESS_WEIGHTS`, by replaying the quorum.
- A (per-agent table, correlations, leave-one-out consensus) is descriptive. The pruning evidence is not a rule to promote.
