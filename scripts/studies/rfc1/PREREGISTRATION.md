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

## Addendum: cells F, G and H

Fixed before any F, G or H run. The scope addition is from the orchestrator, 2026-12-02 12:32Z, relaying the owner. The same six-condition bar, split, costs and verdict rule apply.

### F. Order blocks as primary key levels

- **The OBs.** `analyzeSmc` under `SMC_TOOLKIT` (#797), point-in-time. At each decision's 15m close, the newest 500 closed bars of the timeframe are read. Only active, unmitigated order blocks count.
- **F1: the entry and stop at an OB.**
  - The entry is the proximal edge of the nearest same-side OB at or beyond the decision's reference close: the top of a demand OB below it for a BUY, the bottom of a supply OB above it for a SELL.
  - The stop goes beyond the OB's distal edge, padded by the agents' `pad_atr` (0.1) × the 1H ATR.
  - The target stays the decision's.
- **F2: the target at an OB.** The target is the proximal edge of the next opposing OB beyond the entry. The entry and stop stay the decision's.
- **F3:** F1 and F2 together.
- **When there is no usable OB,** or the new plan is disordered, the decision keeps its own plan.
- **How it is judged.** Each cell is judged as a modification of the baseline. Its OOS events are the OOS decisions whose plan changed.
- **The grid.** OB timeframe ∈ {5m, 15m, 1H, 4H, 1D}, plus "mode-matched":
  - scalp: 5m/15m;
  - intraday and range: 1H/4H;
  - swing: 4H/1D.

  In the mode-matched config the nearer OB of the mode's two timeframes is used. PBO is over these 6 configs. The verdict is on the mode-matched config; every timeframe is reported too.
- **Tiers.** Trades are also reported by the OB's `volume_share` tier: null, < 0.25, 0.25 to 0.5, ≥ 0.5. `buy_pct` does not exist in the OB code on main, so that tier is not verified.

### G. A minimum net RRR of 2.0 at Omega

- **The rule.** Keep a decision only if the net R of its plan at the chosen target, after SL-D3 costs (`applyExecutionCosts`, 1×), is > 2.0.
- **How it is judged.** It is a guard, judged on the bar. Its events are the blocked OOS decisions.
- **What is reported:**
  - kept and dropped;
  - net R and expectancy, IS and OOS, at 1×, 1.5× and 2×;
  - per mode;
  - for scalp, the share of decisions whose nearest-level target reaches 2R net (and gross).
- **Not replayable:** which decisions Omega itself would have executed (its own gates). All engine decisions are used.
- **This is the owner's policy.** The verdict informs how it is applied, not whether.

### H. Modes by timeframe playground

The playgrounds are scalp 5m to 15m, intraday 1H to 4H and swing 4H to 1D; range is unchanged. Each mode is replayed on every recorded decision:

- **Cadence.** Decide only at the playground's decision close:
  - scalp: every 15m close (no 5m decisions are stored);
  - intraday: 1H closes;
  - swing: 4H closes.
- **Quorum.** The timeframe witnesses are restricted to the playground's own:
  - scalp: M15;
  - intraday: H1 and H4;
  - swing: H4 and D1.

  The other witnesses are unchanged, the mode's own `MODE_THRESHOLDS` apply, and the recorded weights are renormalised.

**How it is judged.** Against today (every decision), as a guard: its events are the blocked OOS decisions. Decision counts and net R are reported per mode.

**Not verified:**
- the council's stance, confidence, plans and targets at another timeframe (only the 15m council ran);
- 5m-cadence decisions;
- a playground timeframe's key levels.
