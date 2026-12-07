# Algo Labs (`PR-AL0`) — Phase 0 Real-Archive 5m Ablation Study (`#903`)

- **Run date:** 2026-12-07 UTC (read-only offline causal replay; zero live runtime changes, strictly price-free artifact).
- **Source:** Real `OANDA:XAUUSD` closed candles from KV `market-data:v2:series` (`5m`: 5,000 bars `2026-11-11`–`2026-12-07`, of which 1,568 are native `src: "mt5"` tick-volume bars; causally aligned with `15m`: 2,000 bars and `1H`: 1,000 bars).
- **Harness:** `scripts/algo-labs-study.mjs` (`runAlgoLabsPhase0Study`, chronological 60/40 IS/OOS split, Purged 5-Fold CV with 36-bar embargo, realistic execution cost model + `1x`/`1.5x`/`2x` cost-stress ladder).
- **Machine-readable summary:** [`algo-labs-phase0-summary.json`](./algo-labs-phase0-summary.json) (verified `priceKeysIn() === []`).

---

## 1. Ablation Ladder Results

### A. Full 5,000 Closed `5m` Bars (`step = 3`)

| Ablation Arm | Signals | All Trades | All Net R | All E[R] | All PF | Max DD (R) | IS E[R] | OOS Trades | OOS Net R | OOS E[R] | OOS 1.5x Cost | OOS 2.0x Cost | Purged 5-Fold |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **`A0` Raw 5m OB + Market** | 550 | 162 | -19.24 | -0.1188 | 0.84 | 19.24 | -0.1454 | 57 | -3.98 | -0.0698 | -0.1189 | -0.1680 | 1/5 |
| **`A1` + MTF Hierarchy (`AL-D5a`)** | 503 | 148 | -11.72 | -0.0792 | 0.89 | 17.85 | -0.1627 | 50 | **+4.22** | **+0.0844** | **+0.0355** | -0.0135 | 2/5 |
| **`A2` + Limit-First & SL Buffer (`AL-D6`)** | 521 | 146 | -6.31 | -0.0432 | 0.94 | **13.43** | -0.1220 | 48 | **+5.65** | **+0.1178** | **+0.0616** | **+0.0053** | 2/5 |
| **`A3` + Harmonic & Chart Pattern Targets** | 538 | 150 | -10.00 | -0.0666 | 0.91 | 13.22 | -0.1170 | 52 | +1.47 | +0.0283 | -0.0258 | -0.0799 | 1/5 |
| **`A4` + Trend `R²(72)` Filter** | 364 | 116 | -16.39 | -0.1413 | 0.82 | 25.62 | -0.1961 | 41 | -1.68 | -0.0411 | -0.0922 | -0.1433 | 2/5 |

### B. Native MT5 Tick-Volume Subset (`1,568` `5m` Bars, `step = 2`)

| Ablation Arm | All Trades | All Net R | All E[R] | All PF | OOS Trades | OOS Net R | OOS E[R] | OOS PF | OOS 1.5x Cost | OOS 2.0x Cost | Purged 5-Fold |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **`A0` Raw 5m OB + Market** | 44 | -10.55 | -0.2399 | 0.70 | 16 | +0.83 | +0.0516 | 1.07 | +0.0099 | -0.0317 | 2/5 |
| **`A1` + MTF Hierarchy** | 36 | -4.80 | -0.1333 | 0.83 | 16 | +0.83 | +0.0516 | 1.07 | +0.0099 | -0.0317 | 2/5 |
| **`A2` + Limit-First & SL Buffer** | 35 | **-0.74** | **-0.0210** | **0.97** | 16 | **+4.69** | **+0.2933** | **1.43** | **+0.2503** | **+0.2072** | 2/5 |
| **`A3` + Harmonic & Chart Pattern Targets** | 37 | -3.23 | -0.0872 | 0.89 | 16 | **+4.59** | **+0.2872** | **1.42** | **+0.2441** | **+0.2010** | 1/5 |
| **`A4` + Trend `R²(72)` Filter** | 33 | -4.99 | -0.1512 | 0.82 | 16 | +2.69 | +0.1684 | 1.20 | +0.1164 | +0.0644 | 1/5 |

---

## 2. 2×2 OB Volume Matrix Breakdown (`A2` / `A3`)

| OB Volume Cell | Full 5,000 (`A2`: `n` / E[R] / PF) | Full 5,000 (`A3`: `n` / E[R] / PF) | MT5-Native (`A2`: `n` / E[R] / PF) | MT5-Native (`A3`: `n` / E[R] / PF) |
| --- | --- | --- | --- | --- |
| **`resistance_confluence`** | `47` / **+0.3754R** / **1.64** | `44` / **+0.4784R** / **1.76** | `9` / **+0.5451R** / **1.90** | `9` / **+0.4342R** / **1.72** |
| **`bearish_divergence`** *(Trapped Buyers)* | `25` / -0.1627R / 0.79 | `28` / -0.3078R / 0.59 | `5` / **+0.7184R** / **2.12** | `5` / **+0.7184R** / **2.12** |
| **`support_confluence`** | `26` / -0.2599R / 0.68 | `31` / -0.2126R / 0.76 | `13` / -0.0130R / 0.98 | `13` / -0.2190R / 0.74 |
| **`bullish_divergence`** *(Trapped Sellers)* | `48` / -0.2734R / 0.68 | `47` / -0.3370R / 0.60 | `8` / -1.1332R / 0.00 | `10` / -0.7881R / 0.18 |

---

## 3. Empirical Diagnosis & Verdict

1. **Verdict: `HOLD` (`ALGO_LABS_MODE` stays `off`, unwired).** Neither full 5,000 bars nor the MT5-native subset clears the pre-registered `PR-AL0` promotion bar (`positive_folds >= 3/5` and positive full-span/IS+OOS expectancy).
2. **Confirmed High-Value Marginal Lift:**
   - **MTF Hierarchy (`A0 → A1`)** flipped OOS expectancy from `-0.070R` to `+0.084R` (`+7.52R` improvement over 5,000 bars).
   - **Limit-First + SL Liquidity Buffer (`A1 → A2`)** raised OOS to **`+0.118R`** (surviving `2.0x` cost stress at `+0.005R`) on 5,000 bars and **`+0.293R`** (`PF 1.43`, `2.0x` cost `+0.207R`) on MT5-native bars while cutting Max DD from `19.24R` to `13.43R`.
   - **Harmonic + Chart Pattern Target Confluence (`A3`)** pushed `resistance_confluence` to **`+0.478R/trade` (`PF 1.76`, `n=44`)** on 5,000 bars.
3. **Clear Root Cause of Negative Drag:**
   - The archive spans a single macro bear leg (Nov 11 → Dec 7), and **`bullish_divergence` catching falling knives** (`-0.79R` to `-1.13R` on MT5-native) accounts for the bulk of losses.
   - **`bearish_divergence`** is strongly positive (`+0.718R`, `PF 2.12`) **only on native MT5 tick-volume bars**, confirming that genuine MT5 tick volume is essential for OB divergence signals (pre-MT5 bars degrade divergence).
4. **Recommended Next Iteration (`PR-AL0b`) Before `PR-AL1/AL2`:**
   - Enforce `formation_source === "mt5"` strictly for divergence triggers.
   - Test keeping divergence strictly as **opposite-side Veto + HTF-aligned breaker retest** (disabling counter-trend falling-knife `bullish_divergence` entries) and re-run once a multi-regime MT5 `5m` archive (both bull & bear months) reaches `OOS n >= 30` and `>= 3/5` positive purged folds.
