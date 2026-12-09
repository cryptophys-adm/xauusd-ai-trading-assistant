# Liquidity Event Intelligence (LEI) — Phase 0 Real-Archive Study (`#895` / `#724`)

- **Run date:** 2026-12-07 UTC (read-only offline replay; zero live runtime changes, price-free artifact).
- **Source:** Real `OANDA:XAUUSD` closed candles from KV `market-data:v2:series` (`M15`: 2,000 bars `2026-11-05`–`2026-12-07`; `H1`: 1,000 bars `2026-10-06`–`2026-12-07`; `H4`: 500 bars `2026-08-12`–`2026-12-07`).
- **Harness:** `scripts/lei-study.mjs` (`runLeiStudy`, chronological 60/40 IS/OOS split, realistic execution cost model + `1x`/`1.5x`/`2x` cost-stress ladder).
- **Machine-readable summary:** [`lei-phase0-summary.json`](./lei-phase0-summary.json) (verified price-free).
- **Reproducibility (F5, #932, checked read-only 2026-12-08): every figure below is UNREPRODUCED.** The KV series are rolling (15m 2,000, 1h 1,000, 4h 500, 1D 500 candles), and on 2026-12-08 none still holds this study's window: 15m starts 2026-11-08 (the window starts 2026-11-05), 1h 2026-10-08 (2026-10-06), 4h 2026-08-13 (2026-08-12), 1D 2024-12-30 (2024-12-29). No D1 table archives these candles far enough back either (`ledger_bars_1m` from 2026-11-17; `corpus_bars` and `broker_bars_1m` from 2026-11-18). The figures agree with the committed JSON, but neither can be re-run. A future run is regenerated, read-only, with `node scripts/studies/phase0-regenerate.mjs --kv-dir <dir> --end <iso> --out-dir <dir> --check` (or `--fetch`), which states per timeframe whether the input still covers the window; only a complete window reproduces.

---

## Results Summary

### 1. Reclaim-Only Sweeps (`onlyReclaim: true`) (unreproduced)

| Timeframe | Bars | Events (Reclaim / Cont) | All Trades | All Net R | All E[R] | Win Rate | PF | IS E[R] (`n`) | OOS E[R] (`n`) | 2x Cost Stress E[R] |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **M15** | 2,000 | 384 (134 / 250) | 129 | -15.85 | -0.1229 | 38.0% | 0.81 | -0.1523 (75) | -0.0820 (54) | -0.1858 |
| **H1** | 1,000 | 189 (76 / 113) | 73 | -13.48 | -0.1847 | 34.3% | 0.72 | -0.2071 (42) | -0.1544 (31) | -0.2175 |
| **H4** | 500 | 94 (31 / 63) | 29 | **+4.17** | **+0.1438** | 48.3% | **1.27** | +0.0755 (16) | **+0.2278** (13) | **+0.1274** |

### 2. Reclaim + Continuation Sweeps (`onlyReclaim: false`) (unreproduced)

| Timeframe | All Trades | All Net R | All E[R] | Win Rate | PF | IS E[R] (`n`) | OOS E[R] (`n`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **M15** | 334 | -88.07 | -0.2637 | 33.5% | 0.64 | -0.2586 (197) | -0.2710 (137) |
| **H1** | 160 | -20.80 | -0.1300 | 36.9% | 0.80 | -0.1388 (90) | -0.1187 (70) |
| **H4** | 84 | -4.96 | -0.0591 | 39.3% | 0.90 | -0.3334 (47) | +0.2894 (37) |

### 3. Session Breakdown (Reclaim-Only) (unreproduced)
- **M15:** London (`+0.0435R`, `n=29`) and Rollover (`+0.0326R`, `n=9`) slightly positive; Asian (`-0.1265R`, `n=43`) and NY (`-0.2493R`, `n=48`) strongly negative.
- **H1:** NY (`+0.0640R`, `n=31`) slightly positive; Asian (`-0.3048R`, `n=28`) and London (`-0.4547R`, `n=13`) negative.
- **H4:** Asian (`+0.5462R`, `n=8`) and NY (`+0.3737R`, `n=9`) positive; London (`-0.3041R`, `n=7`) and Rollover (`-0.2871R`, `n=5`) negative.

---

## Empirical Verdict & Recommendations for Owner Decisions (`LEI-D1..D4`)

1. **Verdict: HOLD standalone entries.** Mechanical sweep-reclaim entries are negative expectancy on both M15 (`-0.123R`) and H1 (`-0.185R`), and adding `ACCEPTANCE_CONTINUATION` entries lowers expectancy on M15 (reclaim-only `-0.123R` to `-0.264R`) and H4 (`+0.144R` to `-0.059R`). **H1 conclusion withdrawn (F5, #932).** The original sentence said continuation degraded expectancy on every timeframe, including H1. The committed H1 figures contradict that: `-0.185R` (reclaim-only, `n = 73`) against `-0.130R` (with continuation, `n = 160`), both negative. The study cannot be re-run (see Reproducibility), so no corrected H1 conclusion is drawn; the H1 claim is withdrawn, not replaced.
2. **H4 Reclaim Exception:** H4 reclaim-only is positive in both IS (`+0.076R`) and OOS (`+0.228R`, PF `1.49`) and survives 2x execution cost stress (`+0.127R`), but `n = 29` is too small for promotion without a multi-year H4 sample.
3. **Recommended `LEI-D1..D4` Answers:**
   - **LEI-D1:** Extend `src/liquidity-lens.mjs` (Option 1 — contextual/filter metadata only, no standalone strategy agent).
   - **LEI-D2:** Keep `reclaim` focus; do **not** wire `ACCEPTANCE_CONTINUATION` as an entry signal (negative on every timeframe in the committed, unreproduced figures: `-0.264R` M15, `-0.130R` H1, `-0.059R` H4; the claim that it is worse than reclaim-only on H1 is withdrawn, see 1).
   - **LEI-D3:** Any future Phase 1 extension must start `record` only and require positive OOS conditional lift over active decisions before promotion.
   - **LEI-D4:** Zero coupling to execution or council guardrails until Phase 1 `record` telemetry proves lift.
