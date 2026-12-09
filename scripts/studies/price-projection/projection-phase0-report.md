# Probabilistic Scenario Fan (`cryptophys.price-projection.v1`) — Phase 0 Real-Archive Calibration (`#777`)

- **Run date:** 2026-12-07 UTC (read-only offline walk-forward calibration; zero live runtime changes, price-free artifact).
- **Source:** Real `OANDA:XAUUSD` closed candles from KV `market-data:v2:series` (`15m`: 2,000 bars; `1H`: 1,000 bars; `4H`: 500 bars; `1D`: 500 bars).
- **Harness:** `scripts/price-projection-study.mjs` (`evaluateProjectionCalibration`, `synthetic: false`, SMC_V1 waypoints, closed-form log-normal CRPS vs ATR(14) random walk, waypoint ECE, chronological 5-fold purged K-fold).
- **Machine-readable summary:** [`projection-phase0-summary.json`](./projection-phase0-summary.json) (verified price-free).
- **Reproducibility (F5, #932, checked read-only 2026-12-08): every figure below is UNREPRODUCED.** The KV series are rolling (15m 2,000, 1h 1,000, 4h 500, 1D 500 candles), and on 2026-12-08 none still holds this study's window: 15m starts 2026-11-08 (the window starts 2026-11-05), 1h 2026-10-08 (2026-10-06), 4h 2026-08-13 (2026-08-12), 1D 2024-12-30 (2024-12-29). No D1 table archives these candles far enough back either (`ledger_bars_1m` from 2026-11-17; `corpus_bars` and `broker_bars_1m` from 2026-11-18). The figures agree with the committed JSON, but neither can be re-run. A future run is regenerated, read-only, with `node scripts/studies/phase0-regenerate.mjs --kv-dir <dir> --end <iso> --out-dir <dir> --check` (or `--fetch`), which states per timeframe whether the input still covers the window; only a complete window reproduces.

---

## Per-Timeframe Calibration Results (`sigma_scale = 1.0` as built) (unreproduced)

| Timeframe | Bars | Origins | `cov80` (Gate `[0.75, 0.85]`) | `cov50` (Gate `[0.45, 0.55]`) | CRPS Model (ATR) | CRPS RW (ATR) | CRPS Skill (Gate `> 0`) | Waypoint ECE (Gate `<= 0.05`) | Best `sigma_scale` | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **15m** | 2,000 | 474 | 0.9144 (FAIL) | 0.6983 (FAIL) | 1.7105 | 1.3590 | -0.2586 (FAIL) | 0.1425 (`n=1149`, FAIL) | **0.7** | **HOLD** |
| **1H** | 1,000 | 448 | 0.9330 (FAIL) | 0.7006 (FAIL) | 1.5470 | 1.2982 | -0.1917 (FAIL) | 0.1391 (`n=980`, FAIL) | **0.7** | **HOLD** |
| **4H** | 500 | 402 | 0.9385 (FAIL) | 0.7029 (FAIL) | 1.2552 | 1.0596 | -0.1846 (FAIL) | 0.1439 (`n=1010`, FAIL) | **0.7** | **HOLD** |
| **1D** | 500 | 410 | 0.9488 (FAIL) | 0.7650 (FAIL) | 0.9565 | 0.8727 | -0.0960 (FAIL) | 0.1813 (`n=790`, FAIL) | **0.6** | **HOLD** |

---

## Empirical Diagnosis & Next Step Before Wiring

1. **Systematic Volatility Over-Dispersion:** Across all four real timeframes, `mizan.mjs`'s `adjSigma = sd * (1 + entropy)` over-estimates per-bar volatility by roughly **1.4x–1.6x**, causing:
   - `[P10, P90]` to cover `91.4%–94.9%` (instead of `~80%`) and `[P25, P75]` to cover `69.8%–76.5%` (instead of `~50%`);
   - negative CRPS skill vs. a plain ATR(14) random walk (`-0.096` to `-0.259`);
   - systematically over-confident first-passage `touch_prob` estimates (`waypoint_ece` `0.139–0.181`, e.g., `target` mean predicted `0.82` vs. observed hit rate `0.62–0.63`).
2. **Consistent Recalibration Signal:** The grid search consistently points to `sigma_scale ≈ 0.7` on `15m`/`1H`/`4H` and `0.6` on `1D`.
3. **Gate Decision:** Keep `PRICE_PROJECTION_MODE` **`off`** and `calibrated: false` until a follow-up PR validates an out-of-sample sigma recalibration factor (`~0.65–0.70`) passing `[0.75, 0.85]` coverage, positive CRPS skill, and `ECE <= 0.05`.

---

## Phase 0 re-run from D1 (`#900` RFC4 Phase 0, projection part; `#898` / `#777`): method, declared before the run

The figures above cannot be re-run (F5, `#932`). This re-run reads the archived 1m bars in D1 instead, and its method is fixed here before any real data is scored. Results go in a separate **REPRODUCED** section below with their window; the figures above stay as they are.

- **Script:** `scripts/studies/projection-phase0-d1.mjs` (tests `test/projection-phase0-d1.test.mjs`, D1-1..7, synthetic bars only).
- **Input:** a read-only SELECT export of `ledger_bars_1m` (`minute_ms, o, h, l, c`, from 2026-11-17), the feed-scale archive production projects on; `--end` pins the window and the summary records the export's sha256 and row counts. One `broker_bars_1m` source is a cross-check only (15m log-return correlation and its as-built metrics). No bar is committed.
- **Aggregation:** UTC-aligned 15m and 1H buckets, complete buckets only (15 / 60 distinct minutes), closed by `--end`; duplicates and conflicting duplicates are counted. 4H and 1D are reported **insufficient** when their bars cannot cover warmup 80 + the grid's last horizon, and are not run.
- **Study:** the harness's rules (`synthetic: false`, step 1, warmup 80, SMC_V1 waypoints, CRPS vs the ATR(14) random walk, purged 5-fold with embargo = the grid's last horizon). Scale `1.0` must equal the harness's as-built figures exactly (the summary's `consistency` block and `harness_as_built` check this).
- **Sweep:** `sigma_scale` 0.50..1.00 in 0.05 steps. Scaling sigma rescales the fan and every waypoint's touch probability; the waypoints' levels stay at their as-built prices.
- **Selection, never on the test folds:** in each fold the scale is chosen on its purged train origins and scored on its test origins; the pooled test origins give the OOS metrics. **Primary selector: the lowest in-sample CRPS.** Secondary (reported, not the verdict): in-sample coverage 80 nearest 0.80. The per-scale figures over all origins are descriptive only.
- **Gates (`PROJECTION_GATES`):** coverage 80 in `[0.75, 0.85]`, coverage 50 in `[0.45, 0.55]`, CRPS skill `> 0`, waypoint ECE `<= 0.05` on `>= 100` touches, and at least 4 of 5 folds with coverage 80 in band. Verdict per timeframe: `gates_pass_oos` only when the primary selector's OOS figures pass all five; otherwise `hold`.
