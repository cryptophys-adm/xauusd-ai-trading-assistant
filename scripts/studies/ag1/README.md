# AG1 Part A: the non-live strategy agents re-tested (read-only)

The orchestrator asked for this on 2026-12-06, relaying the owner: "tidak ada lagi agent shadow, target sebelum 20 dec semua tidak ada shadow, kecuali aether tuning". It is the evidence behind `src/agent-policy.mjs`. It is offline and read-only: it reads saved D1 SELECTs (`engine_decisions`, `plan_setups`) and a KV GET (the 15m series) from a scratch directory, and changes nothing live.

```bash
node scripts/studies/ag1/ag1-agent-retest.mjs --series <series.json> --d1 <d1.json> --pins "<STRATEGY_AGENTS_LIVE>" --md <appendix.md>
```

The study reuses PR-RFC1's harness (`scripts/studies/rfc1`): each agent's own plans and ledger setups net of costs, and a differential replay of `agentsConsensus` with each non-live agent switched live (and each live one left out). The output is price-free (`assertPriceFree`). The results are in [`ag1-agent-retest-appendix.md`](ag1-agent-retest-appendix.md).
