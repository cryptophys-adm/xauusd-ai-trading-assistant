# PR-RFC1 replay (xauusd#798)

This is a read-only study of the Decision Engine's recorded decisions. It covers five questions:

- **A.** Each strategy agent's own plans and ledger record, the correlation between agents, and each agent's leave-one-out effect on `agentsConsensus`.
- **B.** Confidence calibration and the `min_confidence` floors.
- **C.** A MANIPULATION_ACTIVE hard block.
- **D.** The SMC 5m confirmation (`smcConfirm5m`), on every decision and strategy-aware.
- **E.** The RFC's horizon-matched quorum weights.
- **F.** Order blocks (`SMC_TOOLKIT`) as entry, stop and target levels.
- **G.** A minimum net RRR of 2.0 at the chosen target.
- **H.** Modes by timeframe playground.

F, G and H were added in a pre-registered addendum.

The pre-registered bar is in [`PREREGISTRATION.md`](PREREGISTRATION.md), the findings in [`rfc1-report.md`](rfc1-report.md), and the full tables in the appendices.

To run it:

1. Save the read-only inputs to a scratch directory, never the repository. The header of `rfc1-replay.mjs` lists the KV GETs and the D1 SELECTs.
2. Run the study:

   ```bash
   node scripts/studies/rfc1/rfc1-replay.mjs --series <series.json> --d1 <d1.json> --overruled <overruled.json> \
     --out <report.json> --md <appendix.md> --experiments <dir> [--until <ISO>]
   ```

`--smoke` runs it on deterministic synthetic input to check the plumbing; its verdicts are always `synthetic_input`. The report and the experiments are price-free (`assertPriceFree`).
