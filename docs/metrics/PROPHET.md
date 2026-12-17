# Metric dictionary: Prophet-side indicator agents

Scope: the agents `prophet`, `trade_management`, `r37_funnel`, `order_blocks`, `supertrend` and every field `readHud` uses for them.
Repo state read: `origin/main` (`23fb5ace`). Nothing in the repo was edited.

Every formula below was read from the code. Where a statement is my own derivation or a simulation, it is marked **[derived]** or **[simulated]**. Where something could not be traced to a source in the repo, it is listed in section 7.

## 0. File abbreviations

| Abbrev. | File |
|---|---|
| `R38` | `pinescript/ssot/The-Prophet-v7.02-R38.txt` |
| `MZ` | `pinescript/ssot/CryptophysMizanLib-uploaded.txt` |
| `GMI` | `pinescript/ssot/Global-Multiverse-Interceptor-v12.70.txt` |
| `core` | `local-engines/prophet-r38/src/core.mjs` |
| `gmi-core` | `local-engines/gmi/src/gmi-core.mjs` |
| `mizan.mjs` | `local-engines/gmi/src/mizan.mjs` |
| `snap` | `local-engines/producer/src/hud-snapshot.mjs` |
| `h1p` | `local-engines/producer/src/h1-producer.mjs` |
| `st` | `local-engines/producer/src/supertrend.mjs` |
| `r37osc` | `src/prophet-r37-oscillator.mjs` |
| `r37k` | `src/prophet-r37-kernel.mjs` |
| `read` | `src/hud-reading.mjs` |
| `wi` | `src/webhook-interpretation.mjs` |
| `man` | `src/indicator-manifests.mjs` |
| `store` | `src/hud-store.mjs` |

How the data flows:

- `snap:124-128` runs `calculateProphetR38Core` on the last 1000 closed chart bars and takes the last output `o`. `snap:129` splits it into `conf` (confirmation), `st` (structure), `sensors`, `osc`, `htf`, `ob`.
- `snap:130-133` computes `t_enc` with `prophetR38TEnc` (`h1p:36-46`).
- `snap:134-136` replays the GMI-embedded Prophet core (`replayProphetR37ClosedBars`, `r37osc:184-212`) for the fallback `prophet_dir`.
- `snap:138-144` runs GMI (`computeGmiOnChart`, `gmi-core:96-434`); `g` is its `comparable` block, `zones` its zone flags. GMI does not run on the weekly chart (`snap:139`).
- The `prophet` agent's reading also receives `buy_confirmed`, `sell_confirmed`, `buy_high_quality`, `sell_high_quality`, `gate_status` from the `r37_funnel` section and `prophet_dir` from `trade_management` (`store:128-141`).
- Calibration: only fields with a parity path are ever "verified": `buy_confirmed`, `sell_confirmed`, `buy_high_quality`, `sell_high_quality` (`snap:169`), `d_enc`, `structure_subtype`, `t_enc` (`snap:175`), `prophet_dir`, `gmi_dir`, `conflict`, `gate` (`snap:182`). Everything else is an engine internal read as "not yet calibrated". Supertrend lines are "computed from verified bars" (`read:231-238`).

## 1. Agent display names: current and proposed

Current names come from `man:39-41` and `man:57-58`.

| Agent id | Current name | Family | Proposed standard name | One-line reasoning |
|---|---|---|---|---|
| `r37_funnel` | R37 Funnel | structure | **Signal Confirmation Gate** | It reports the staged confirmation of the R38 V2 gate: oscillator cross, breakout candle, divergence state, relative volume. "R37" is a stale revision tag: the Pine table title is `"R37 FUNNEL"` inside the R38 file (`R38:507`). Dismantled since 2026-11-11 (`man:39`), but its fields still feed the `prophet` reading. |
| `prophet` | Prophet | structure | **Momentum & Divergence (Composite Stochastic)** | Its content is a volume-weighted multi-period stochastic oscillator, divergences of that oscillator, and four regime statistics (z-score, Hurst, ER, RVOL). No forecast is computed; the Pine source itself labels its projection "not a price forecast" (`R38:38`). |
| `trade_management` | Trade Management | execution | **Confluence & Setup Readiness** | Fields are the direction agreement of the oscillator and GMI, the confluence gate, and zone-based limit-entry readiness. Nothing manages an open position: Pine's position rows depend on a manual input (`R38:43-44`) that is not ported. |
| `supertrend` | Supertrend | trend | **Supertrend (ATR 10, x3)** (keep) | Already the standard name; adding the parameters makes it unambiguous. |
| `order_blocks` | Order Blocks | order flow | **Volume-Pivot Zones** | The zones are half of the candle at a 5/5 volume pivot, "LuxAlgo-derived" (`R38:64`), not ICT order blocks. The repo has a second, different order-block definition in its SMC view (`docs/SSOT.md:1554-1574`), so a distinct name avoids a collision. The family "order flow" is also misleading: no order-flow data is used for the Prophet zones. |

## 2. Shared building blocks (exact formulas)

Notation: `C, O, H, L, V` are close, open, high, low, volume of the chart timeframe; `t` is the current closed bar; `x[k]` is the value `k` bars back.

### B1. ATR(14)

`atr14 = ta.atr(14)` (`R38:124`): Wilder RMA of the true range, length 14. JS: `atrSeries` (`core:115-125`).

### B2. Relative volume (the "volume ratio")

- Pine: `prophet_volume_ratio(volume, 20)` (`MZ:850-852`), called at `R38:130`:
  `ratio = min(2.0, V[0] / SMA(V, 20)[1])`, and `1.0` when the previous SMA is `na` or `<= 0`.
- The denominator is the 20-bar simple mean ending on the **previous** bar, so the current bar is not in its own baseline.
- On a confirmed bar in V2 mode, `vol_anom = vol_signal_ratio = ratio` (`R38:131-132`).
- A second, legacy variant exists: `vol_anomaly` = `V[1] / SMA(V,20)[1]` (`MZ:212-214`), capped at 2 (`R38:128`). It is used only in LEGACY mode or on unconfirmed bars, so not in the snapshot.
- `has_volume = cum(V) > 0` (`R38:129`).
- JS: `prophetVolumeRatioAt` (`core:104-108`), called at `core:568`.

### B3. Kaufman Efficiency Ratio

- Pine: `efficiency_ratio(close, 14)` (`MZ:256-259`), called at `R38:127`:
  `ER = abs(C[0] - C[14]) / sum_{i=0..13} abs(C[i] - C[i+1])`, and `0` when the path is `0`.
- This is exactly Kaufman's ER with n = 14. Range 0 to 1.
- JS: `efficiencyAt` (`core:69-75`), called at `core:566`.

### B4. KWW kernel mean, sigma and z-score

- Constants: `TAU = 14.0`, `BETA = 1/sqrt(3) = 0.5774` (`MZ:24-25`).
- Weights (`MZ:47-50`): `w_i = exp(-(i / 14)^0.5774)`, for `i = 0..49` (`i = 0` is the current bar).
- Mean (`MZ:51`): `m = sum(w_i * C[i]) / sum(w_i)`.
- Sigma (`MZ:53-57`): `s = sqrt( sum(w_i * (C[i] - m)^2) / sum(w_i) )` (weighted population standard deviation around the weighted mean).
- Z-score (`MZ:60-62`): `z = (C[0] - m) / max(s, 0.0001)`. Called at `R38:135` with `len = 50`.
- "KWW" is the Kohlrausch-Williams-Watts function, i.e. a **stretched-exponential** decay. So this is a stretched-exponential-weighted moving average and standard deviation of the close.
- **[derived]** Weight profile for len 50: `w_0 = 1.000`, `w_1 = 0.804`, `w_5 = 0.576`, `w_14 = 0.368`, `w_25 = 0.247`, `w_49 = 0.127`; sum 15.85; half of the weight sits in lags 0 to 13; centre of mass at lag 16.7; Kish effective sample size about 36.6.
- **[derived]** Because the current bar carries the share `p = 1/15.85 = 0.063` of the weight, `abs(z)` cannot exceed `sqrt((1-p)/p) = 3.85`.
- JS: `kwwAt` (`core:47-68`), called at `core:580-581`. Second port: `kwwCalc` (`mizan.mjs:11-28`).

### B5. Hurst estimate

- Pine: `hurst_rs(close, 100)` (`MZ:64-86`), called at `R38:134`.
- Inputs: the last 100 one-bar log returns `r_i = ln(C[i] / C[i+1])`, `i = 0..99` (`MZ:69-70`).
- `mean = sum(r_i) / 100` (`MZ:71`).
- Cumulative deviation `Y_k = sum_{i<=k} (r_i - mean)`; `R = max(0, max Y_k) - min(0, min Y_k)` (`MZ:72-83`).
- `S = sqrt( sum (r_i - mean)^2 / 99 )` (sample standard deviation, `MZ:84`).
- `H = ln(R / S) / ln(100)`; `0.5` when `R` or `S` is 0, and when `bar_index < 100`; clamped to 0..1 (`MZ:65-66`, `MZ:85-86`).
- So it **is** a rescaled-range (R/S) estimate, but the **single-window** form: one window of n = 100, `H = log(R/S) / log(n)`. It is not the classical Hurst procedure (a regression of `log(R/S)` on `log(n)` over several window sizes), and it has no Anis-Lloyd or Lo correction.
- **[simulated]** On 20,000 Gaussian random walks (i.i.d. returns, true H = 0.5) this estimator gives mean 0.523, median 0.524, 5th to 95th percentile 0.441 to 0.603. It exceeds 0.60 on 5.8 % and falls below 0.45 on 7.1 % of random-walk windows. (Script: `hurstRsLast` from `mizan.mjs:31-51`, same formula.)
- JS: `hurstAt` (`core:76-96`), called at `core:582`.

### B6. "Cycle" = centred range position

- Pine: `f_cycle(close, high, low, p)` (`MZ:481-485`):
  `c_p = (C - LL_p) / (HH_p - LL_p) - 0.5`, with `HH_p = highest(H, p)`, `LL_p = lowest(L, p)`; `0` when the range is 0.
- This is the raw (unsmoothed) Stochastic %K, rescaled from 0..100 to -0.5..+0.5. Equivalently: the close's position inside the p-bar Donchian channel, centred on the channel midline.
- The "three cycles" are the lookbacks **13, 34 and 55 bars** (`R38:27-29`, inputs `fast_len`, `mid_len`, `slow_len`; called at `R38:173-175`). They are Fibonacci numbers used as window lengths. No cycle or spectral estimation is involved.
- JS: `cycleAt` (`core:109-114`).

### B7. Composite oscillator and its fast / slow lines

- Volume-weighted cycle: `f_vol_cycle = c_p * vol_anom` (`MZ:487-492`), with `vol_anom` from B2 (0 to 2).
- Composite (`R38:178`): `raw_comp = vol_anom * (0.50 * c_13 + 0.35 * c_34 + 0.15 * c_55)`. Range -1 to +1.
- Smoothing: `calculate_prophet_tensor(raw_comp, ER, 6)` (`MZ:495-505`, called at `R38:179`, `smooth_len = 6` at `R38:30`):
  - `pro_fast = ER * HMA(raw_comp, 6) + (1 - ER) * HMA(raw_comp, 12)`
  - `pro_slow = ER * HMA(raw_comp, 13) + (1 - ER) * HMA(raw_comp, 26)` (13 = round(6 x 2.2))
  - `pro_core = HMA(raw_comp, 9)` (not in the snapshot)
  - `ER` is B3 (Kaufman ER 14); `HMA` is the Hull moving average.
- So each line is a blend of a short and a double-length Hull MA, weighted by the efficiency ratio: a trending market (ER near 1) uses the short HMA, a noisy one (ER near 0) the long HMA.
- "Tensor" in the Pine names is a label only; the result is two scalar series.
- Range: nominally -1..+1; the HMA can overshoot. **[simulated]** on one 1500-bar synthetic walk the fast line stayed within -0.72..+0.77.
- Levels used by the code: cross depth 0.15 (`R38:115`), "price discovery" 0.45 (`R38:116`), display bands 0.35 and 0.55 (`R38:296-302`).
- JS: `core:571-575` (composite), `core:585-594` (HMA blends); HMA at `core:27-46`.

### B8. Divergence / structure state machine

Pine: `prophet_structure_core` (`MZ:856-971`), called at `R38:184` with oscillator = `pro_fast`, pivot left 5, right 2, `state_max_age` 50, `body_floor_atr` 0.10, `WICK_BODY_RATIO` 1.5. JS: `structureStateMachine` (`core:354-443`); second port `replayProphetR37Structure` (`r37k:82-220`).

Order of evaluation on each bar:

1. **Reset** (`MZ:879-886`): if `pro_fast` crosses zero in either direction, `d = 0`, `b = 1`, subtype 0, event bars cleared.
2. **Bearish divergence** (`MZ:887-899`): a new oscillator pivot high (5 bars left, 2 right) whose value is lower than the previous oscillator pivot high and above 0, while the price high at that pivot bar is higher than the price high at the previous oscillator pivot bar. Then `d = -1`, `b = 2`.
3. **Bullish divergence** (`MZ:900-912`): a new oscillator pivot low that is higher than the previous one and below 0, while the price low at that bar is lower than at the previous oscillator pivot low. Then `d = +1`, `b = 2`.
4. **Candle tests** (`MZ:913-919`): `effective_body = max(abs(C-O), 0.10 * ATR14)`; `top_rejection = upper wick > 1.5 * effective_body`; `bottom_rejection = lower wick > 1.5 * effective_body`; `real_volume = has_volume and volume_ratio > 1.0`.
5. **While `d = -1`** (`MZ:920-941`):
   - if `C >` the price high stored at the last oscillator pivot high:
     - with `top_rejection`, or with volume data and `volume_ratio <= 1.0`: `d = +3`, `b = -4`, subtype 1 (bull trap);
     - otherwise: `d = -3`, `b = +3`, subtype 2 (true breakout);
   - else if `C < L[1]` and `C < O`: `b = -3` (bearish confirmation candle).
6. **While `d = +1`** (`MZ:942-963`):
   - if `C <` the price low stored at the last oscillator pivot low:
     - with `bottom_rejection`, or with volume data and `volume_ratio <= 1.0`: `d = -3`, `b = +3`, subtype 3 (bear trap);
     - otherwise: `d = +3`, `b = -4`, subtype 4 (true breakdown);
   - else if `C > H[1]` and `C > O`: `b = +3` (bullish confirmation candle).
7. **Expiry** (`MZ:964-970`): a `d = +3` or `-3` state older than 50 bars resets to 0.

Each transition also stamps `bull_event_bar` or `bear_event_bar` with the current bar and clears the opposite one.

Note: the "price pivot" compared here is the high or low of the bar where the **oscillator** pivots (`MZ:898`, `MZ:911`), not an independent swing point of price.

### B9. Confirmation gate (V2 mode)

Pine `R38:315-405`; JS `confirmationGate` (`core:444-530`). The snapshot runs V2 (default `gate_mode`, `R38:52`).

- Window length: 3 closed bars on any chart above 5 minutes, 4 on 2 to 5 minutes, 5 on 1 minute or less (`R38:93`; `core:448`).
- A window is active while `bars since the last candidate <= window` and no newer candidate of the opposite side exists (`R38:340-347`).
- See section 3.1 for each stage.

### B10. Higher-timeframe z alignment (used by the zone filter)

- `gmi_equiv_global_z = 0.10 * z_15m + 0.15 * z_1h + 0.25 * z_4h + 0.30 * z_D + 0.20 * z_W`, each `z` being B4 on that timeframe's last **closed** bar (`R38:138-151`).
- `gmi_z_alignment_code` (`R38:152`): 1 when chart z and global z are both positive, -1 when both negative, 0 when either is exactly 0 or `na`, otherwise 2 (direction conflict).
- JS: `buildHtfAlignment` (`core:154-195`). The snapshot puts this code in the `macro_aether` section (`snap:228`), not in the five agents here, but it feeds `buy_trade_ready` and the zone score.

### B11. Zone ("order block") engine

Pine `R38:836-1031` with MizanLib helpers `MZ:638-714`; JS `orderBlockEngine` (`core:196-353`). Inputs at `R38:60-82`.

- **Swing state** (`MZ:641-644`, `R38:838`): `0` if `H[5] > highest(H, 5)`; `1` if `L[5] < lowest(L, 5)`; otherwise unchanged.
- **Trigger** (`MZ:638-639`, `R38:839`, `R38:853-854`): a volume pivot high with 5 bars left and 5 right (`ta.pivothigh(volume, 5, 5)`), on a confirmed bar. State 1 creates a bullish zone, state 0 a bearish zone. One zone per pivot.
- **Bounds** (`MZ:648-658`), from the pivot bar (5 bars back):
  - bullish: `bottom = L`, `top = min((H+L)/2, L + 3 * ATR14)`;
  - bearish: `top = H`, `bottom = max((H+L)/2, H - 3 * ATR14)`.
  So a zone is the lower (bullish) or upper (bearish) half of the volume-pivot candle, capped at 3 ATR.
- **Progressive mitigation** (`MZ:669-684`, `R38:881-903`): each later bar that enters a zone trims it to the untouched part (bullish: `top = max(bottom, min(top, L))`).
- **Removal**: span at or below one tick; wick through the far edge (default "Wick" mode, `R38:70`); close beyond the far edge by more than `0.25 * ATR` locked at creation; age above 120 bars (`R38:69`, `R38:893`); or more than 30 zones on one side (oldest dropped, `R38:906-932`).
- **Retests** (`R38:960-966`): touches within the last 40 bars, band `0.15 * ATR14` around the zone, counting a touch only if at least 3 bars after the previously counted one.
- **Entry eligibility** (`MZ:706-708`, `R38:976-977`), default `ob_allow_inside = true`:
  - bullish: `cycle_intensity = +3` and `C > zone midpoint` and `C - top <= 3 * ATR14`;
  - bearish: `cycle_intensity = -3` and `C < zone midpoint` and `bottom - C <= 3 * ATR14`.
- **Rank score, 0 to 100** (`MZ:696-704`):
  `25 * max(0, 1 - max(dist, 0) / (3 * ATR))` + `20 * max(0, 1 - age / 120)` + `15 * min(touches, 3) / 3` + `15 * max(0, 1 - width_ATR / 3)` + `(fresh structure event ? 10 : 4)` + `(cycle aligned ? 5 : 0)` + `(chart z on the same side ? 5 : 0)` + `(alignment code on the same side ? 5 : 0)`.
  The source states it is "NOT a probability" (`R38:817-818`).
- **Target score** (`MZ:710-714`): `20 * max(0, 1 - age/120)` + `15 * min(touches,3)/3` + `15 * max(0, 1 - width_ATR/3)` + `25 * max(0, 1 - dist_ATR / 6)`.

### B12. GMI confluence gate ("R10")

Pine `GMI:1311-1329`; JS `gmi-core:404-421`. Inputs:

- `pro_fast`, `d_enc`, subtype from GMI's own embedded copy of B7 and B8 (`GMI:873-883`; same lengths 13/34/55, smoothing 6, ER 14, pivots 5/2, max age 50).
- `verdict_state` from GMI's rule cascade (`GMI:1157-1271`).
- `vah`, `val`, `poc` from GMI's volume profile.

See section 3.3 for the fields.

## 3. Metric dictionary

Each entry: (1) field and agents, (2) where set and computed, (3) Pine definition and formula, (4) range, units, thresholds of the reading, (5) standard term and proposed display name, (6) flag.

### 3.1 `r37_funnel` (and the signal line of `prophet`)

#### `buy_candidate`, `sell_candidate`
1. Agent `r37_funnel`.
2. Set `snap:162` from `conf.buy_candidate` / `conf.sell_candidate`; computed `core:454-455`.
3. Pine `R38:316-319`. `buy_candidate = crossover(pro_fast, pro_slow) and pro_fast < -0.15`, on a confirmed bar. `sell_candidate = crossunder(pro_fast, pro_slow) and pro_fast > +0.15`. Lines are B7; 0.15 is `RAW_CROSS_DEPTH` (`R38:115`).
4. Boolean, true on the cross bar only. Reading: "a buy/sell candidate cross printed" (`read:124`).
5. Standard: **oscillator signal-line crossover from the oversold / overbought side**. Display: "Oscillator cross-up (trigger)" / "Oscillator cross-down (trigger)".
6. Mild. "Candidate" hides what the event is. It also opens the confirmation window for B9.

#### `buy_price_confirm`, `sell_price_confirm`
1. Agent `r37_funnel`.
2. Set `snap:163` from `conf.bullish_price_confirm` / `bearish_price_confirm`; computed `core:488-489`, returned `core:517`.
3. Pine `R38:321-322`. Buy: `C > O and C > H[1]`. Sell: `C < O and C < L[1]`.
4. Boolean per bar. Reading: "the price stage passes for buys / sells / both sides" (`read:125-128`).
5. Standard: **bullish (bearish) close beyond the prior bar's high (low)**, a one-bar breakout candle. Display: "Close above prior high" / "Close below prior low".
6. **Flag.** The snapshot carries the raw per-bar candle test, not the gated stage. It is true on any such candle even with no active setup, while Pine's funnel counts it only inside an active window (`R38:489-492`).

#### `buy_structure_confirm`, `sell_structure_confirm`
1. Agent `r37_funnel`.
2. Set `snap:164` from `conf.bullish_structure_confirm` / `bearish_structure_confirm`; computed `core:475-486`, returned `core:518`.
3. Pine `R38:327-328`, `R38:335-338` (V2). Buy: `bull_structure_fresh and (d_enc == 1 or (b_enc == 3 and d_enc != 0) or (d_enc == -3 and subtype in {3, 2}))`. `bull_structure_fresh` = a bullish structure event (B8) at most 6 bars ago (`struct_fresh_bars`, `R38:54`). Sell is the mirror: `d_enc == -1`, `b_enc == -3`, `d_enc == 3` with subtype in {1, 4}.
4. Boolean per bar. Reading: "the structure stage passes for ...".
5. Standard: **recent oscillator divergence or divergence-breakout state** (within 6 bars). Display: "Fresh bullish / bearish divergence state".
6. **Flag.** "Structure" suggests market structure (swing highs and lows, BOS). The test is a divergence state of the oscillator from B8. Same raw-versus-gated caveat as the price stage.

#### `buy_volume_pass`, `sell_volume_pass`
1. Agent `r37_funnel`.
2. Set `snap:165`; computed `core:495-496`, returned `core:519`.
3. Pine `R38:353-354` (V2): `not has_volume or vol_signal_ratio >= 0.85` (`MIN_VOLUME_RATIO`, `R38:117`). The ratio is B2.
4. Boolean. Reading: "the volume stage passes for ...".
5. Standard: **minimum relative-volume filter, RVOL(20) >= 0.85**. Display: "RVOL >= 0.85".
6. **Flag.** In V2 the buy and sell expressions are identical, so the reading always says "both sides" or neither. It also passes automatically when the feed has no volume. **[simulated]** buy and sell were equal on 1300 of 1300 bars.

#### `buy_confirmed`, `sell_confirmed`
1. Agents `r37_funnel` and `prophet` (through `store:138`). Parity path `prophet_r38.buy_confirmed` / `sell_confirmed`.
2. Set `snap:166`; computed `core:501-504`, latched `core:509-510`, emitted `core:522`.
3. Pine `R38:351-352`, `R38:371-372`, `R38:378-403`.
   `buy_confirmed_raw = confirmed bar and buy_window_active and bullish_price_confirm and bullish_structure_confirm and buy_volume_pass`.
   `buy_confirmed` is true only on the **first** bar of the current setup where the raw condition holds (`buy_pass_bar`). A new candidate of either side clears the latch.
   Cycle alignment and the z-score are **not** part of it in V2.
4. Boolean, a one-bar event. Reading: "The funnel confirmed a buy ..." (`read:117-121`); "Prophet's signal: a confirmed BUY ..." (`read:136-141`).
5. Standard: **confirmed entry signal (oscillator trigger + breakout candle + divergence state + minimum RVOL) within a 3-bar window**. Display: "Confirmed long signal (event)" / "Confirmed short signal (event)".
6. Mild. The name is fair; note it is an event, not a state. The state that outlives the bar ("BUY READY") is in `local-engines/producer/src/prophet-setup.mjs:58-103` and is not read by `readHud`.

#### `buy_high_quality`, `sell_high_quality`
1. Agents `r37_funnel` and `prophet`. Parity path `prophet_r38.buy_high_quality` / `sell_high_quality`.
2. Set `snap:167`; computed `core:497-500` (depth), `core:507-508`, latched `core:511-512`, emitted `core:523`.
3. Pine `R38:355-370`, `R38:375-376`, `R38:398-405` (V2).
   `buy_high_quality_raw = buy_confirmed_raw and has_volume and vol_signal_ratio >= 1.0 and buy_depth_pass`.
   `buy_depth_pass`: the minimum of the KWW z-score (B4) from the candidate bar through the window is `<= -0.618` (`SETUP_DEPTH_Z`, `R38:119`). Sell: maximum z `>= +0.618`.
   `HIGH_QUALITY_VOLUME_RATIO = 1.0` (`R38:118`).
4. Boolean, a one-bar event (first bar where confirmed-raw and HQ-raw hold together).
5. Standard: none. It is a **two-condition filter tier**: RVOL(20) >= 1.0 and pullback depth of at least 0.618 sigma below (above) the kernel mean. Display: "Confirmed + RVOL >= 1 + pullback z <= -0.618".
6. **Flag.** "High quality" suggests a measured edge or probability. The source says it is "a filter tier, not a win probability" (`R38:1112`). Edge case: the HQ latch is separate from the confirmation latch, so HQ can first fire on a later bar of the same window than `buy_confirmed`; the reading mentions HQ only when both are true on the same bar (`read:118`, `read:138`).

#### `gate_status`
1. Agents `r37_funnel` and `prophet`.
2. Set `snap:168`; computed `core:527`.
3. No identical Pine variable. The Pine counterpart is the display string `gate_status_txt` (`R38:441-466`), which has more states ("GATE: NO CROSS", "PASSED · WINDOW EXPIRED", "HIGH QUALITY (n bars ago)", "HQ N/A"). The JS enum:
   - buy window active: `BUY_CONFIRMED` if the gate passed in this setup; else `BUY_WAIT_PRICE` if the price test fails; else `BUY_WAIT_STRUCTURE`; else `BUY_WAIT_VOLUME`; else `BUY_WAIT`;
   - sell window active: the mirror;
   - otherwise `NO_ACTIVE_SETUP`.
4. Enum of 11 strings (`read:37-49`).
5. Standard: **confirmation-window state**. Display: "Signal window state".
6. Mild. It is a local-engine summary, not a Pine field, and does not include cycle alignment (Pine's `decision_buy_setup_active` does, `R38:424`).

### 3.2 `prophet`

#### `d_enc`
1. Agent `prophet` (also `aegis_footprint`). Parity path `prophet_r38.d_enc`.
2. Set `snap:171` from `st.d_enc`; computed `core:354-443` (state variable `dState`, output `core:433`).
3. Pine `R38:184` calling `MZ:856-971` (B8).
4. Codes (decoded at `wi:59-67`):

   | `d_enc` | Meaning in the code | Lean |
   |---|---|---|
   | 0 | no active divergence state (after a zero-line cross, or expiry) | none |
   | +1 | regular bullish divergence (price lower low, oscillator higher low, below 0) | bullish |
   | -1 | regular bearish divergence (price higher high, oscillator lower high, above 0) | bearish |
   | -3 | divergence resolved bullish: subtype 2 or 3 | bullish |
   | +3 | divergence resolved bearish: subtype 1 or 4 | bearish |

5. Standard: **regular (classic) oscillator divergence state, with breakout resolution**. Display: "Divergence state".
6. **Flag.** The sign flips between magnitudes: `+1` is bullish but `+3` is bearish. "Structure" in the reading ("a structure break") is not a swing-structure break: it is a close beyond the price extreme recorded at the last oscillator pivot.

#### `structure_subtype`
1. Agent `prophet`. Parity path `prophet_r38.structure_subtype`.
2. Set `snap:171` from `st.subtype_code`; computed in `core:399-428`.
3. Pine enum `R38:109-114`; assigned `MZ:920-963` (B8 steps 5 and 6).
4. Codes (`wi:8-13`):

   | Code | Pine name | Exact condition |
   |---|---|---|
   | 0 | none / unresolved | no resolution yet |
   | 1 | bull trap | from `d=-1`: close above the stored high, and (upper wick > 1.5 x effective body, or RVOL <= 1.0) |
   | 2 | true breakout | from `d=-1`: close above the stored high, no rejection wick, RVOL > 1.0 (or no volume data) |
   | 3 | bear trap | from `d=+1`: close below the stored low, and (lower wick > 1.5 x effective body, or RVOL <= 1.0) |
   | 4 | true breakdown | from `d=+1`: close below the stored low, no rejection wick, RVOL > 1.0 (or no volume data) |

5. Standard: **breakout classification: confirmed breakout / suspected failed breakout**. Display: "Breakout quality (confirmed vs suspect)".
6. **Flag.** "Trap" is decided on the breakout bar itself from its wick and volume. No later failure or reclaim is tested. The reading's "a liquidity sweep down that reversed" (`wi:11`) overstates: at the moment subtype 3 is set, the close is still below the level. Any breakout bar with RVOL at or below 1.0 is labelled a trap.

#### `t_enc`
1. Agent `prophet`. Parity path `prophet_r38.t_enc`.
2. Set `snap:171` from `tEnc` (`snap:130-133`); computed by `prophetR38TEnc` (`h1p:36-46`).
3. Pine `R38:198-234`; the V2 branch is `R38:218-234`. First match wins:

   | Order | Condition | `t_enc` | Pine label (`R38:265`) |
   |---|---|---|---|
   | 1 | `d_enc == 3` and `hurst > 0.60` and `abs(z) >= 1.0` | 5 | AWAIT MACRO (HOLD) |
   | 2 | `d_enc == 3` otherwise | 4 | RUTHLESS CUT LOSS |
   | 3 | `pro_fast >= 0.45` | 6 | DISCOVERING HIGH |
   | 4 | `pro_fast <= -0.45` | -6 | DISCOVERING LOW |
   | 5 | `d_enc == -3` | 1 | PYRAMID BULL |
   | 6 | `inten == 3` and `ER > 0.5` and `vol_anom >= 0.85` | 1 if `hurst > 0.60`, else 0 | PYRAMID BULL / NOMINAL |
   | 7 | `inten == -3` and `ER > 0.5` and `vol_anom >= 0.85` | -1 if `hurst > 0.60`, else 0 | PYRAMID BEAR / NOMINAL |
   | 8 | `b_enc` is 3 or -3, and `hurst <= 0.60` | 3 | REVERSAL |
   | 9 | none | 0 | NOMINAL (HOLD) |

   Constants: `PRICE_DISCOVERY_THRESHOLD = 0.45`, `MACRO_FILTER_Z = 1.0` (`R38:116`, `R38:120`); `is_strong_trend = hurst > 0.60` (`R38:160`).
4. Codes decoded at `wi:15-26`; extra wording for 4 and 3 at `read:154`.
5. Standard: none; it is a **rule-based regime / position-management state code**. Display: "Management state".
6. **Flags.**
   - Codes `2` and `-2` ("overbought / oversold take-profit", `wi:19-20`) are never assigned anywhere in R38 (all assignments: `R38:201-234`). They are dead entries.
   - Code 5 is decoded as "waiting for the higher-timeframe filter" (`wi:23`). The condition uses the **chart-timeframe** Hurst and z-score (`R38:134-135`, `R38:219`), no higher timeframe.
   - Codes 6 and -6, "price discovery", are just the oscillator at or beyond +-0.45: an overbought / oversold extreme.
   - Code 4 is one-sided: only the bearish resolution (`d_enc = +3`) creates a risk state; the bullish one (`d_enc = -3`) gives code 1. The reading's "the structure broke down" (`read:154`) is also said for subtype 1, a breakout **above** a high with a rejection wick.
   - Code 3 has no direction: both a bullish and a bearish confirmation candle give 3.

#### `cycle_intensity`
1. Agents `prophet` and `trade_management`.
2. Set `snap:172` and `snap:178` from `sensors.cycle_intensity`; computed `core:607-608` (also `core:596-599`).
3. Pine `R38:173-176`: `inten = +3` if `c_13 > 0 and c_34 > 0 and c_55 > 0`; `-3` if all three `< 0`; else `0`. `c_p` is B6.
4. Values: only -3, 0, +3. Reading (`read:96-98`): "all three Prophet cycles point up / down / do not agree".
5. Standard: **multi-lookback Stochastic %K alignment** = close above (below) the midline of the 13-, 34- and 55-bar Donchian channels. Display: "Range-position alignment (13/34/55)".
6. **Flag.** Not an intensity: it has three values and no magnitude. Not cycles: no periodicity is estimated; 13/34/55 are lookback lengths. **[simulated]** on one 1300-bar Gaussian random walk it was +-3 on 71 % of bars, so "all three agree" is the common state, not a rare one.

#### `kww_zscore`
1. Agents `prophet` and `trade_management`.
2. Set `snap:172` and `snap:178` from `sensors.kww_zscore_50` (rounded to 4 dp); computed `kwwAt` (`core:47-68`), called `core:580-581`.
3. Pine `R38:135` calling `MZ:42-62` (B4): stretched-exponential weights `exp(-(i/14)^0.5774)` over 50 closes; `z = (C - weighted mean) / weighted sigma`.
4. Unitless, in sigmas; **[derived]** bounded at about +-3.85. Code thresholds: sign (`is_macro_bull = z > 0`, `R38:158-159`), `abs(z) >= 1.0` (`R38:120`), `+-0.618` (`R38:119`). The reading prints the value only (`read:158`, `read:171`).
5. Standard: **kernel-weighted z-score of the close** (stretched-exponential / KWW kernel, tau 14, beta 0.577, 50 bars). Display: "Price z-score (KWW-weighted, 50)".
6. Mild. The field name is accurate if "KWW" is explained. Inside Pine the same number is called "macro" (`is_macro_bull`, `MACRO_FILTER_Z`), which is misleading: it is a 50-bar statistic of the chart timeframe.

#### `hurst`
1. Agent `prophet`.
2. Set `snap:172` from `sensors.hurst_rs_100`; computed `hurstAt` (`core:76-96`), called `core:582`.
3. Pine `R38:134` calling `MZ:64-86` (B5): single-window rescaled range on 100 log returns, `H = ln(R/S) / ln(100)`, clamped 0..1.
4. Range 0 to 1. Reading (`read:159`): `> 0.6` "a strong trend", `< 0.45` "mean reverting", otherwise "a weak trend". Pine uses only `> 0.60` (`R38:160`); the 0.45 cut is in the reading alone.
5. Standard: **Hurst exponent, single-window rescaled-range (R/S) estimate, n = 100**. Display: "Hurst (R/S, 100 bars)".
6. **Flag (labels, not the estimator name).**
   - It is an R/S estimate, so "Hurst" is defensible, but it is the uncorrected one-window form, which is biased upward: **[simulated]** a pure random walk reads 0.52 on average, with 90 % of values between 0.44 and 0.60.
   - So the reading's "a weak trend" band (0.45 to 0.60) is where a random walk sits; "a strong trend" and "mean reverting" are each reached by about 6 to 7 % of pure-noise windows.
   - H measures persistence, not direction. "A strong trend" should read "persistent".

#### `efficiency_ratio`
1. Agent `prophet`.
2. Set `snap:173` from `sensors.efficiency_ratio_14`; computed `efficiencyAt` (`core:69-75`), called `core:566`.
3. Pine `R38:127` calling `MZ:256-259` (B3): `abs(C - C[14]) / sum of 14 absolute one-bar changes`.
4. Range 0 to 1. Reading (`read:160`): `> 0.5` "efficient, directional movement", else "noisy movement". Same cut in Pine (`R38:229`).
5. Standard: **Kaufman Efficiency Ratio, ER(14)**. Display: "Efficiency Ratio (Kaufman, 14)".
6. Not misleading.

#### `volume_ratio`
1. Agent `prophet`.
2. Set `snap:173` from `sensors.volume_ratio_20`; computed `prophetVolumeRatioAt` (`core:104-108`), called `core:568`.
3. Pine `R38:130` calling `MZ:850-852` (B2): `min(2.0, V / SMA(V,20)[1])`.
4. Range 0 to 2.00 (hard cap). Reading (`read:161`): "volume runs at X times its 20-bar average".
5. Standard: **relative volume, RVOL(20), capped at 2**. Display: "RVOL (20, capped 2x)".
6. **Flag.** The cap is invisible in the reading: "2.00 times" means "2 times or more". The baseline is the previous bar's 20-bar mean. The volume is probably tick volume, not traded volume: `docs/SSOT.md:1556` describes the feed's bar volume as MT5 tick volume, and the chart id is `OANDA:XAUUSD` (`h1p:20`). I did not trace which feed fills the snapshot's bundle.

#### `oscillator_fast`, `oscillator_slow`
1. Agent `prophet`.
2. Set `snap:174` from `osc.fast` / `osc.slow`; computed `core:571-575` and `core:585-594`.
3. Pine `R38:178-179` calling `MZ:487-505` (B7):
   `raw = RVOL * (0.50 * c_13 + 0.35 * c_34 + 0.15 * c_55)`;
   `fast = ER * HMA(raw, 6) + (1 - ER) * HMA(raw, 12)`;
   `slow = ER * HMA(raw, 13) + (1 - ER) * HMA(raw, 26)`.
4. Nominal range -1 to +1 (HMA may overshoot). Reading (`read:163`): fast above slow is "momentum rising", otherwise "falling". Code levels: +-0.15, +-0.35, +-0.45, +-0.55 (see B7).
5. Standard: **volume-weighted composite stochastic oscillator (13/34/55), smoothed by an efficiency-ratio-adaptive Hull MA**; fast line and signal (slow) line. Display: "Composite stochastic: fast line" / "signal line".
6. Mild. The field names are neutral. Pine's "tensor" and "harmonic" labels describe nothing in the math. Open point on the slow line: see section 7 (HMA rounding).

### 3.3 `trade_management`

#### `prophet_dir`
1. Agents `trade_management` and `prophet` (through `store:139`). Parity path `gmi_v12_70.prophet_dir`.
2. Set `snap:177`: `g.prophet_dir`, or the fallback `prophetDir37` (`snap:136`, `h1p:49-54`) when GMI did not run. Computed `gmi-core:407-410`.
3. Pine `GMI:1313-1316` (`r10_prophet_consensus_dir`):
   - `osc_dir = sign(pro_fast)`;
   - `div_dir = +1` if subtype is 2 or 3 or `d_enc == 1`; `-1` if subtype is 1 or 4 or `d_enc == -1`; else 0;
   - if both are non-zero and differ: `0`; otherwise `osc_dir` if non-zero, else `div_dir`.
4. Values -1, 0, +1. Reading (`read:143-145`, `read:167-169`).
5. Standard: **oscillator sign with a divergence veto**. Display: "Momentum direction (divergence-checked)".
6. **Flag.** The reading says "with momentum and structure in agreement" whenever the value is non-zero. When `div_dir = 0` the value is the oscillator's sign alone; no agreement was tested.

#### `gmi_dir`
1. Agent `trade_management`. Parity path `gmi_v12_70.gmi_dir`.
2. Set `snap:177`; computed `gmi-core:412`.
3. Pine `GMI:1318`: `+1` if `verdict_state == 3`, `-1` if `-3`, else `0`. `verdict_state` is GMI's rule cascade: the base at `GMI:1157-1169` (JS `gmi-core:350-356`), then the overrides at `GMI:1201-1271` (JS `gmi-core:390-402`): entropy trap, volume veto, zone plus absorption, two "Fabio" volume-profile models, JMA percentile extremes, kinetic reversal.
   It is taken **before** the confluence gate zeroes the verdict (`GMI:1318` precedes `GMI:1328-1329`; `gmi-core:412` precedes `gmi-core:421`).
4. Values -1, 0, +1. Reading (`read:168`).
5. Standard: none; **direction of GMI's composite rule verdict, before the confluence veto**. Display: "GMI signal direction (pre-veto)".
6. Mild. It can be +-1 on a bar whose final GMI verdict is 0 ("wait"). GMI's sub-metrics are not expanded here (see section 7).

#### `conflict`
1. Agent `trade_management`. Parity path `gmi_v12_70.conflict`.
2. Set `snap:177`; computed `gmi-core:409-418`.
3. Pine `GMI:1311-1324` (`r10_integration_conflict`). True when the gate is evaluable (alignment switch on, confirmed bar, valid volume profile) **and any** of:
   - oscillator sign and divergence direction disagree (`GMI:1315`);
   - GMI is directional, `prophet_dir` is non-zero, and they differ (`GMI:1319`);
   - price is above VAH or below VAL and that side differs from a non-zero `prophet_dir` (`GMI:1311`, `GMI:1320`);
   - subtype is 1, the bull-trap "risk hold" (`GMI:1321`).
4. Boolean, or `null` without GMI. Reading (`read:168`): "... and they are in conflict".
5. Standard: **confluence conflict flag**. Display: "Confluence conflict (momentum / GMI / value area)".
6. **Flag.** The reading attaches it to "Prophet reads X and GMI reads Y", but three of the four causes are not a Prophet-versus-GMI disagreement. The bull-trap hold has no bear-trap counterpart (one-sided).

#### `gate`
1. Agent `trade_management` (also `decision_matrix`). Parity path `gmi_v12_70.gate`.
2. Set `snap:177`; computed `gmi-core:416-420`.
3. Pine `GMI:1322-1326` (`r10_gate_status`):

   | Code | Condition |
   |---|---|
   | 0 | integration inactive |
   | -2 | volume profile not valid (`poc`, `vah`, `val` missing or out of order) |
   | -1 | `conflict` is true |
   | 2 | no conflict, GMI directional, `prophet_dir` non-zero and equal to `gmi_dir` and to the value-area side |
   | 1 | everything else |

4. Decoded at `wi:37-43`; reading `read:170`.
5. Standard: **confluence gate status**. Display: "Confluence gate".
6. Not misleading. Note that the "Prophet-GMI aligned" row of the Pine Trade Management HUD is a different quantity (`gmi_z_alignment_code`, `R38:152`, `R38:786`, `R38:1091`).

#### `cycle_intensity`, `kww_zscore`
See section 3.2. Set at `snap:178`; reading `read:171`.

#### `ob_filter_status` (and `order_blocks.filter_status`)
1. Agents `trade_management` (`ob_filter_status`) and `order_blocks` (`filter_status`).
2. Set `snap:179` and `snap:224`; computed `core:323-324`, `core:342`.
3. Pine `R38:1004-1006`:
   - `inten == 3`: "BULL OB PASS" if a best bullish zone exists with score `>= 55` (`key_level_min_score`, `R38:62`); else "NO ACTIVE BULL OB" if the bullish count is 0; else "NO QUALIFIED BULL OB";
   - `inten == -3`: the mirror;
   - otherwise "TREND UNRESOLVED".
   The JS strings use underscores (`BLOCK_NO_ACTIVE_BULL_OB`), Pine uses "BLOCK · NO ACTIVE BULL OB".
4. Enum of 7 strings (`read:50-58`).
5. Standard: **zone filter status**. Display: "Zone filter".
6. Mild. "Trend unresolved" means only that the three range positions (B6) do not share a sign.

#### `active_bull_ob`, `active_bear_ob` (and `order_blocks.active_bull`, `active_bear`)
1. Agents `trade_management` and `order_blocks`.
2. Set `snap:181` and `snap:220`; computed `core:281`, `core:304`, output `core:338`.
3. Pine `R38:946-947`, `R38:978-981`: count of live zones per side after the lifecycle update of B11.
4. Integer, 0 to 30 per side. Reading `read:173`, `read:242`.
5. Standard: **count of active demand / supply zones**. Display: "Active demand zones" / "Active supply zones".
6. Mild. The count includes every live zone up to 120 bars old, whatever its distance from price or its score.

#### `buy_trade_ready`, `sell_trade_ready`
1. Agent `trade_management`.
2. Set `snap:180`; computed `core:325-336`, output `core:345`.
3. Pine `R38:1011-1027`. `buy_trade_ready` is true when **all** hold:
   - `inten == 3`;
   - no context conflict (`R38:822-824`): not (`z < 0`), and the alignment code B10 is not -1 or 2;
   - the zone filter passes (best bullish zone score `>= 55`);
   - a target exists (`bull_target`, below);
   - reward-to-risk `>= 2.0` (`tm_rr_min`, `R38:81`), with: reference = zone top (basis "EDGE", `R38:82`); stop = zone bottom `- 0.5 * ATR14` (`R38:80`); risk = reference - stop; reward = target - reference.
   Sell is the mirror.
4. Boolean. Reading (`read:174`).
5. Standard: **limit-entry criteria met** (zone score, opposing-zone target, R:R >= 2, no context conflict). Display: "Zone setup ready" (owner 2026-12-15: no label with a word the public page refuses, `docs/METRIC_NAMING.md` decision 7).
6. Mild. It does not require `buy_confirmed`: the oscillator gate and the zone gate are independent. Port gap: see section 7 (target latch).

### 3.4 `order_blocks`

#### `close`
Last closed bar's close, 3 dp (`snap:219`). Used for the inside / above / below wording (`read:243-244`).

#### `bull_top`, `bull_bottom`, `bear_top`, `bear_bottom`
1. Agent `order_blocks`.
2. Set `snap:221-222` from `ob.best_buy_ob` / `ob.best_sell_ob`; computed `core:301-312`, output `core:339`.
3. Pine `R38:934-941`, `R38:976-991`: among live zones of that side that are entry-eligible (B11), the one with the highest rank score; its current (trimmed) top and bottom.
4. Prices, or `null`. Because eligibility requires `cycle_intensity = +3` (bullish) or `-3` (bearish), **at most one side is non-null on any bar**, and both are null when the three range positions disagree. **[simulated]** confirmed on 1300 bars.
5. Standard: **best-ranked demand (supply) zone, upper and lower bound**. Display: "Demand zone (best-ranked): low to high" / "Supply zone (best-ranked): low to high".
6. **Flag.** "Order block" here is a volume-pivot half-candle zone (B11), not the ICT / SMC order block (last opposing candle before a displacement). "Best" is a heuristic rank, stated in the source as not a probability (`R38:58`, `R38:817-818`).

#### `bull_target`, `bear_target`
1. Agent `order_blocks`.
2. Set `snap:223` from `ob.best_bullish_ob_target.price` / `ob.best_bearish_ob_target.price`; computed `core:313-321`, output `core:340`.
3. Pine `R38:993-1002`:
   - `bull_target` (only when `inten == 3`): the **bottom edge of a bearish zone above the close**, the one with the highest target score (B11);
   - `bear_target` (only when `inten == -3`): the top edge of a bullish zone below the close.
4. Price, or `null`. Reading (`read:245`): "The next opposite block to aim at is ... for longs / for shorts".
5. Standard: **profit target at the nearest edge of the best-ranked opposing zone**. Display: "Long target (supply-zone low)" / "Short target (demand-zone high)".
6. **Flag.** `bull_target` is taken from a **bearish** zone; the name can be read as "target of the bullish block". "Next" in the reading is not exact: the zone is chosen by score (distance is 25 of 75 points), not by proximity. Port gap: see section 7.

#### `filter_status`, `active_bull`, `active_bear`
See section 3.3.

#### `in_bull_order_block`, `in_bear_order_block`
1. Agent `order_blocks` (also `aegis_footprint`). Present only when GMI ran.
2. Set `snap:225` from `zones.in_ob_bull` / `in_ob_bear`; computed `gmi-core:220-267` (flag at `gmi-core:262`).
3. Pine `GMI:931-936`, `GMI:962-992`, `GMI:1028-1081` (flags at `GMI:1050`, `GMI:1074`). GMI keeps its own zone list with the same MizanLib rules as B11 (pivot 5, span cap 3 ATR, buffer 0.25 ATR, age 120, 30 per side; defaults at `gmi-core:33-38`). The flag is true when this bar's range overlaps an active zone of that side (`H >= bottom and L <= top`, `MZ:673`) and the zone is not invalidated on this bar.
4. Boolean. Reading (`read:247-248`): "GMI places price inside a validated bullish / bearish block".
5. Standard: **bar touched an active demand (supply) zone**. Display: "Touching demand zone (GMI)" / "Touching supply zone (GMI)".
6. Mild. "Inside" is a range overlap of the bar, not the close being inside. "Validated" only means the zone came from a volume pivot and is still alive.

#### `in_bull_mitigation`, `in_bear_mitigation`
1. Agent `order_blocks` (also `aegis_footprint`). Present only when GMI ran.
2. Set `snap:225` from `zones.in_mitig_bull` / `in_mitig_bear`; computed `gmi-core:187-218`.
3. Pine `GMI:739-840`:
   - a "whale" bar: `V > 1.5 * SMA(V,20)` and (`abs(C-O) > 0.25 * ATR` or `H-L > 0.6 * ATR`) (`GMI:746-748`);
   - its zone: `C +- 0.15 * ATR`; support if `C >= O`, else resistance; "HP" = `V / SMA(V,20)` (`GMI:763-775`); at most 5 zones (ring buffer);
   - each later bar that touches the zone subtracts its own relative volume from HP; the zone dies when HP reaches 0 or the close breaks through it (`GMI:786-791`);
   - a dead zone becomes a "mitigation block" with the opposite role. `in_mitig_bear`: the bar touches a **broken support**. `in_mitig_bull`: the bar touches a **broken resistance** (`GMI:822-840`).
4. Boolean. Reading (`read:247`).
5. Standard: **role reversal (support-turned-resistance / resistance-turned-support) of a high-volume candle zone**; in SMC vocabulary this is closer to a breaker than to a mitigation block. Display: "At flipped high-volume zone (now support / now resistance)".
6. **Flag.** "Mitigation" in the SMC sense means price returning to an order block. Here the zone is a broken (or volume-exhausted) high-volume candle band whose polarity has flipped.

### 3.5 `supertrend`

All fields are set at `snap:217` from `supertrendFields(chartBars)` (`st:65-77`). There is no Pine source in `pinescript/ssot`; the reference is TradingView's built-in `ta.supertrend(3, 10)`, as quoted in `st:3-13`.

Formula (`st:39-62`): `src = (H+L)/2`; `ATR = Wilder RMA of true range, 10` (`st:21-36`); `upper = src + 3 * ATR`, `lower = src - 3 * ATR`; the lower band can only rise unless the previous close was below it, the upper band can only fall unless the previous close was above it; the line switches side when the close crosses the active band.

| Field | Definition | Range / units | Standard name | Flag |
|---|---|---|---|---|
| `direction` | `1` when the line is the lower band (uptrend), `-1` when the upper band (`st:57`) | -1 or +1 | Supertrend direction | Sign is inverted relative to TradingView, where -1 is an uptrend (`st:13`). Documented; not misleading for readers. |
| `line` | the active band, 3 dp (`st:56`, `st:73`) | price | Supertrend line (trailing stop level) | none |
| `flipped` | direction differs from the previous bar's (`st:73`) | boolean | Supertrend flip (this bar) | none |
| `bars_since_flip` | number of earlier consecutive bars with the same direction; 0 on the flip bar (`st:69-70`) | bars | Bars since flip | none |
| `distance_atr` | `(close - line) / ATR(10)`, 2 dp (`st:74`); the reading prints the absolute value (`read:235`) | ATR multiples, signed | Distance to Supertrend in ATR(10) | none |
| `factor`, `atr_period` | 3 and 10 (`st:15`, `st:75`) | constants | Multiplier, ATR length | none |

Proposed display name for the group: "Supertrend (ATR 10, x3)".

## 4. Related codes not read by `readHud` for these agents but needed to follow the formulas

`b_enc` (carried in the `prophet` section at `snap:171`, used by `t_enc` and the structure stage), from B8:

| `b_enc` | Set when |
|---|---|
| 0 | start of history |
| 1 | after a zero-line reset or a state expiry |
| 2 | a divergence was just detected |
| 3 | bullish confirmation candle while `d = +1`, or a bullish resolution (`d = -3`) |
| -3 | bearish confirmation candle while `d = -1` |
| -4 | a bearish resolution (`d = +3`) |

`prophet-setup.mjs` (`local-engines/producer/src/prophet-setup.mjs:58-103`) derives `buy_ready` / `sell_ready` = window active, `cycle_intensity` on the same side, and the gate passed in this setup (Pine `R38:424`, `R38:428`, `R38:675`). It is attached to the prophet record, not to the HUD snapshot, and is not read by `readHud`.

## 5. Summary of misleading names (strongest first)

| Name | What it suggests | What the code does | Evidence |
|---|---|---|---|
| `cycle_intensity`, "three cycles" | a cycle-strength magnitude | a three-valued flag: close above / below the midline of the 13-, 34-, 55-bar high-low range | `R38:173-176`, `MZ:481-485` |
| `t_enc` 5 "higher-timeframe filter" | a higher-timeframe check | chart-timeframe `hurst > 0.60` and `abs(z) >= 1.0` | `R38:134-135`, `R38:219`, `wi:23` |
| `t_enc` 2 / -2 | reachable states | never assigned in R38 | `R38:201-234`, `wi:19-20` |
| `t_enc` 6 / -6 "price discovery" | a new price regime | oscillator at or beyond +-0.45 | `R38:116`, `R38:223-226` |
| `d_enc` sign | one sign convention | +1 is bullish, +3 is bearish | `MZ:902`, `MZ:923`, `MZ:952` |
| "trap" subtypes 1 and 3 | an observed failed breakout | a wick or below-average-volume test on the breakout bar | `MZ:917-925`, `MZ:944-947` |
| `buy_high_quality` | a quality or probability grade | RVOL >= 1.0 and window z <= -0.618 | `R38:375`, `R38:1112` |
| `order_blocks`, "order block" | ICT / SMC order block | half of a volume-pivot candle, capped at 3 ATR | `MZ:638-658`, `R38:64` |
| `bull_target` | target of the bullish block | bottom of a bearish zone above price | `R38:994-998` |
| `in_*_mitigation` | SMC mitigation | touch of a broken, polarity-flipped high-volume candle band | `GMI:822-840` |
| `conflict` (reading) | Prophet versus GMI | any of four causes, three of them not Prophet-vs-GMI | `GMI:1324` |
| `prophet_dir` (reading) | momentum and structure agree | oscillator sign unless a divergence contradicts it | `GMI:1316`, `read:144` |
| `hurst` (labels) | "strong trend" / "weak trend" | persistence estimate whose random-walk value is about 0.52 | `MZ:64-86`, `read:159` |
| `volume_ratio` (reading) | an uncapped multiple | capped at 2.0 | `MZ:852`, `read:161` |
| `*_price_confirm`, `*_structure_confirm`, `*_volume_pass` | stages of an active setup | raw per-bar tests, true with no setup; volume identical for both sides | `core:488-496`, `core:517-519` |
| `structure` (several) | swing market structure | oscillator-divergence state | `MZ:856-971` |
| Agent "Trade Management" | managing an open trade | confluence and entry readiness; the GMI fields are not from the Pine section named in the manifest | `man:41`, `snap:176-182`, `R38:1087-1095` |
| Agent "R37 Funnel" | an R37 component | the R38 V2 confirmation gate | `R38:507`, `man:39` |

## 6. Compact table

| Field | Agent | What it really computes | Proposed standard name | Misleading? |
|---|---|---|---|---|
| `buy_candidate` / `sell_candidate` | r37_funnel | fast line crosses slow line while beyond -0.15 / +0.15 | Oscillator signal-line cross (trigger) | mild |
| `buy_price_confirm` / `sell_price_confirm` | r37_funnel | `C > O and C > H[1]` / mirror, any bar | Close beyond prior bar's high / low | yes (not gated) |
| `buy_structure_confirm` / `sell_structure_confirm` | r37_funnel | divergence or breakout state with an event in the last 6 bars | Fresh divergence state | yes ("structure") |
| `buy_volume_pass` / `sell_volume_pass` | r37_funnel | RVOL(20) >= 0.85 or no volume data; same for both sides | Minimum RVOL filter | yes |
| `buy_confirmed` / `sell_confirmed` | r37_funnel, prophet | first bar in a 3-bar window with breakout candle + divergence state + RVOL | Confirmed signal (event) | no |
| `buy_high_quality` / `sell_high_quality` | r37_funnel, prophet | confirmed + RVOL >= 1.0 + window z beyond 0.618 | Confirmed + volume and depth filter | yes |
| `gate_status` | r37_funnel, prophet | JS-side state of the confirmation window | Signal window state | mild |
| `d_enc` | prophet | divergence state machine code (0, +-1, +-3) | Divergence state | yes (sign) |
| `structure_subtype` | prophet | breakout class from wick and volume on the break bar | Breakout quality (confirmed / suspect) | yes ("trap") |
| `t_enc` | prophet | first-match rule code from d_enc, oscillator level, Hurst, z, ER, RVOL | Management state code | yes (codes 2, 5, 6) |
| `cycle_intensity` | prophet, trade_management | +-3 if 13/34/55-bar centred %K share a sign, else 0 | Range-position alignment (13/34/55) | yes |
| `kww_zscore` | prophet, trade_management | stretched-exponential-weighted z-score of close, 50 bars | Price z-score (KWW-weighted, 50) | no |
| `hurst` | prophet | single-window R/S, `ln(R/S)/ln(100)` on 100 log returns | Hurst (R/S, 100 bars) | labels only |
| `efficiency_ratio` | prophet | Kaufman ER, n = 14 | Efficiency Ratio (Kaufman, 14) | no |
| `volume_ratio` | prophet | `min(2, V / SMA20(V)[1])` | RVOL (20, capped 2x) | cap hidden |
| `oscillator_fast` | prophet | ER-weighted blend of HMA 6 and HMA 12 of the volume-weighted composite %K | Composite stochastic, fast line | mild |
| `oscillator_slow` | prophet | same with HMA 13 and HMA 26 | Composite stochastic, signal line | mild |
| `prophet_dir` | trade_management, prophet | oscillator sign, zeroed if a divergence contradicts | Momentum direction (divergence-checked) | yes (reading) |
| `gmi_dir` | trade_management | sign of GMI's verdict before the confluence veto | GMI signal direction (pre-veto) | mild |
| `conflict` | trade_management | any of four disagreement or hold conditions | Confluence conflict | yes (reading) |
| `gate` | trade_management | confluence gate code -2..2 | Confluence gate | no |
| `ob_filter_status` / `filter_status` | trade_management, order_blocks | best eligible zone scored >= 55, or the reason it is not | Zone filter | mild |
| `active_bull_ob` / `active_bear_ob`, `active_bull` / `active_bear` | trade_management, order_blocks | live zones per side (max 30, age <= 120 bars) | Active demand / supply zones | mild |
| `buy_trade_ready` / `sell_trade_ready` | trade_management | alignment + no context conflict + zone score + target + R:R >= 2 | Zone setup ready | mild |
| `bull_top` / `bull_bottom` | order_blocks | bounds of the top-scored eligible bullish zone (only at intensity +3) | Demand zone (best-ranked) | yes ("order block") |
| `bear_top` / `bear_bottom` | order_blocks | same for bearish (only at intensity -3) | Supply zone (best-ranked) | yes |
| `bull_target` / `bear_target` | order_blocks | edge of the top-scored opposing zone beyond price | Opposing zone edge (long / short) | yes |
| `in_bull_order_block` / `in_bear_order_block` | order_blocks | bar range overlaps a live GMI zone | Touching demand / supply zone | mild |
| `in_bull_mitigation` / `in_bear_mitigation` | order_blocks | bar touches a broken high-volume candle band with flipped role | At flipped high-volume zone | yes |
| `direction`, `line`, `flipped`, `bars_since_flip`, `distance_atr`, `factor`, `atr_period` | supertrend | standard Supertrend, hl2, ATR 10, x3 | Supertrend (ATR 10, x3) | no |

## 7. What could not be traced to source, and port gaps

1. **`ta.hma` rounding (affects `oscillator_slow`): fixed in the R38 core (2026-12-16, the owner via the orchestrator, item 10 (E)).** The Hull MA is a TradingView built-in, not in the repo. The orchestrator's TradingView probe matched `ta.hma(close, 13)` to `wma(2*wma(6) - wma(13), 3)` on 11,035 of 11,035 bars and `ta.hma(close, 9)` to half 4, root 3: both lengths are floored. The core's `hmaLengths` now floors the square root too (it used `round`, 4 for length 13); lengths 6, 12, 26 and 9 were never affected. Still open: the v6 reference says `na` values in the source are ignored, while the port gives null for any window holding one (unchanged; it matters only where the source holds `na`, such as the warm-up). The repo's second port, `src/prophet-r37-oscillator.mjs` (`r37osc:38-45`, the Mizan identity), still rounds; changing it would move every identity and needs its own decision. `oscillator_slow` has no parity path of its own.
2. **`ta.supertrend`.** No Pine file in `pinescript/ssot`; the only reference is the comment at `st:3-13`.
3. **`ta.pivothigh` / `ta.pivotlow` ties.** Built-ins; the ports use strict comparison and note it as an approximation (`gmi-core:43`, `r37k:46-49`).
4. **MizanLib version.** R38 imports `cryptophys/CryptophysMizanLib/4` (`R38:21`); the frozen file's header says "v1.6" (`MZ:4`). I could not confirm from the repo that the uploaded file is the published version 4; `r37osc:6-7` says the same.
5. **Target latch: ported (2026-12-16, the owner via the orchestrator, item 10 (D)).** Pine latches the bias target until it is hit or its opposing OB dies, and after a hit excludes a target at or beyond the hit level for the rest of that bias (`bias_tp_latched`, `bias_tp_last_hit`, `R38:826-834`, `R38:994`, `R38:999`, `R38:1040-1061`). The core now does the same (`newBiasTarget`, `resetBiasTarget`, `beyondLastHit`, `stepBiasTarget`) and its order-block output adds `bias_tp`, `bias_tp_last_hit` and `bias_tp_just_hit`. The snapshot's `bull_target` / `bear_target` are still the raw targets (Pine's `best_bull_ob_tp` / `best_bear_ob_tp`, which the exclusion now also governs); the HUD's TARGET KEY when not trade-ready is `bias_tp`, which no reader carries yet.
6. **Zone outputs are not parity-checked.** `core:349-350` marks the order-block output `parity_status: "not_proven"`, and no alert carries these fields. `docs/SSOT.md:1296` calls the filter "parity-approved"; that describes the engine identity, not these fields.
7. **GMI sub-metrics behind `gmi_dir`** (entropy, the TDM volume profile's VAH / VAL / POC, the footprint, the "Fabio" models, the JMA percentile, the kinetic angle) were traced to their lines (`GMI:888-897`, `GMI:1157-1271`; `gmi-core:316-402`) but are not expanded formula by formula here, as they belong to the GMI-side agents.
8. **Simulated figures** (Hurst random-walk baseline, the 71 % alignment share, oscillator range, volume-pass symmetry) come from my own runs of the repo's functions on synthetic Gaussian data, not from XAUUSD history.
