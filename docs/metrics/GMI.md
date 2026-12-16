# GMI-side indicator agents: metric dictionary

Scope: the ten GMI HUD agents and every field `readHud` uses for them. Read-only research at commit `23fb5ace` (origin/main, 2026-12-15). Nothing in the repo was changed.

Every formula below was read from the code. Where a statement is my own inference (not written in the code), it is marked **[inference]**.

## File abbreviations

| Abbrev. | File |
|---|---|
| GMI | `pinescript/ssot/Global-Multiverse-Interceptor-v12.70.txt` |
| LIB | `pinescript/ssot/CryptophysMizanLib-uploaded.txt` |
| R38 | `pinescript/ssot/The-Prophet-v7.02-R38.txt` |
| SNAP | `local-engines/producer/src/hud-snapshot.mjs` |
| CORE | `local-engines/gmi/src/gmi-core.mjs` |
| MZ | `local-engines/gmi/src/mizan.mjs` |
| PINEJS | `local-engines/gmi/src/pine.mjs` |
| GRID | `local-engines/producer/src/grid-bot.mjs` |
| READ | `src/hud-reading.mjs` |
| WI | `src/webhook-interpretation.mjs` |
| MAN | `src/indicator-manifests.mjs` |

## Shared building blocks (used by several metrics)

| Symbol | Definition | Source |
|---|---|---|
| `ATR` | `max(ta.atr(14), mintick)` (Wilder ATR, 14 bars) | GMI:154; CORE:110-111 |
| `volSMA20` | `max(SMA(volume, 20), 0.0001)` | GMI:157; CORE:112-113 |
| volume | OANDA **tick volume** (count of price updates, not traded size) | `docs/MARKET_DATA_INGESTION.md`:60 |
| `ER14` | Kaufman efficiency ratio: `abs(close - close[14]) / sum(abs(close - close[1]), 14)`, 0 if the path is 0. Range 0..1 | LIB:256-259; `src/prophet-r37-oscillator.mjs`:108-124 |
| KWW mean and sigma | Weighted mean and weighted standard deviation of the last 50 closes with stretched-exponential weights `w_i = exp(-(i/14)^(1/sqrt(3)))`, `i = 0` (newest) .. 49 | LIB:24-25, 42-58; MZ:6-28 |
| `z_kww` | `(close - MA_kww) / max(sigma_kww, 0.0001)` | LIB:60-62; CORE:338 |
| `swc` ("spacetime warp") | `bw = 2*sigma_kww / MA_kww`; `swc = clamp(bw / SMA(bw, 100), 0.5, 1.618)`. A relative band-width ratio (current weighted volatility against its own 100-bar mean) | LIB:154-158; MZ:71-75 |
| `pro_fast` (Prophet fast oscillator) | `raw = 0.5*S13 + 0.35*S34 + 0.15*S55`, with `S_p = ((close - LL_p)/(HH_p - LL_p) - 0.5) * volRatio` and `volRatio = min(2, volume / SMA(volume,20)[1])`. `pro_fast = HMA(raw, 6)*ER14 + HMA(raw, 12)*(1 - ER14)`. A volume-weighted, Hull-smoothed, centred multi-period stochastic %K | GMI:875-880; LIB:487-505, 850-852 |
| Hurst (R/S) | One-window rescaled range on the last 50 log returns: `H = ln(R/S) / ln(50)`, clipped to 0..1 (R = range of the cumulative mean-adjusted returns, S = sample std). No multi-scale regression | LIB:64-86; MZ:31-51 |
| `global_h` | `0.10*H(15m) + 0.15*H(1H) + 0.25*H(4H) + 0.30*H(D) + 0.20*H(W)` | GMI:426-436; CORE:325-337 |

Acronyms the sources never expand: **TVA**, **CSHI**, **GABFX**, **AMT**, "Fabio". **TDM** appears only as the input group "Thermodynamic Matrix Settings" (GMI:87). I did not guess their meaning.

---

## 1. `interstellar_eyes` (display name "The Interstellar Eyes")

Pine HUD section: `hud_main` column 0 (GMI:2098-2114). Reading: READ:177-185.

### 1.1 `camarilla[tf].{h6,h5,h4,h3,l3,l4,l5,l6}`

- **Set at:** SNAP:183-187, built at SNAP:149-153 by `camarilla()` (SNAP:65-73). No GMI engine call: it is a pure formula of bars.
- **Pine:** `lib.camarilla_extended` (LIB:977-990), requested per timeframe at GMI:419-424.
- **Formula** (H, L, C = high, low, close of the **previous bar of that timeframe**):
  - `R = max(H - L, 0.0001)`
  - `H3 = C + 1.1*R/4`, `H4 = C + 1.1*R/2`, `L3 = C - 1.1*R/4`, `L4 = C - 1.1*R/2`
  - `H5 = H4 + 1.168*(H4 - H3)`, `L5 = L4 - 1.168*(L3 - L4)`
  - `H6 = H5 + 1.168*(H5 - H4)`, `L6 = L5 - 1.168*(L4 - L5)`
- **Timeframes in the snapshot:** the chart's own period (previous chart bar) plus `240`, `D`, `W` (the last native bar closed at or before the chart bar's close), minus the chart's own (SNAP:149-153). The Pine HUD shows 5m, 15m, 1H, 4H, 1D, 1W (GMI:2109-2114).
- **Which higher-timeframe bar (a known difference, kept; the owner 2026-12-16 via the orchestrator: document, do not change).** On a chart bar that closes together with a higher-timeframe bar (the 15m bar closing at 04:00 UTC and the 4H bar closing with it, for example), the snapshot builds that timeframe's levels from the higher-timeframe bar that has just closed (SNAP:153, `lastClosedAt(..., closeMs)`). Pine requests `lib.camarilla_extended(high, low, close)` with `lookahead_off`, and the library reads `high[1]`, `low[1]`, `close[1]` inside the higher timeframe (LIB:978-980 through GMI:419-424), so on that chart bar it still shows the levels of the bar before; it moves to the just-closed bar's levels on the next chart bar. On every other chart bar both use the same bar. Measured on a replay of the gold corpus bars, 2026-12-02..16 (counts only; every chart bar that closes with a higher-timeframe bar differs on that timeframe's levels): on the 15m chart (887 bars), 4H on 58 (the band token on 41), D on 10 (8), W on 1 (1); on the 1H chart (200 bars), 4H on 52 (38), D on 9 (7), W on 1 (1); on the 4H chart (55 bars), D on 11 (9), W on 1 (1). The snapshot's choice is the more current one and every reader in the platform sees the same levels, so nothing downstream is inconsistent; only a side-by-side comparison with the TradingView HUD on those bars shows the difference.
- **Units:** price, rounded to 3 decimals. The reading prints only H4, H3, L3, L4.
- **Standard term:** Camarilla pivot levels (H3/H4/L3/L4), with a 1.168 extension for H5/H6/L5/L6. **Proposed name:** "Camarilla levels (per timeframe)".
- **Misleading?** Mild.
  - H3/H4/L3/L4 are the standard Camarilla formulas.
  - H5/H6 are the 1.168-step extension, not the other common definition `H5 = (H/L)*C`. **[inference: the comparison with the common definition is mine]**
  - Classic Camarilla uses the previous **day**; here the same formula is applied to the previous bar of every timeframe, including the previous 15m or 1H bar.

### 1.2 `band[tf]`

- **Set at:** SNAP:186 by `camarillaBand()` (SNAP:76-81).
- **Pine:** `f_get_cell_data` active zone (GMI:1704-1723).
- **Formula:** the first level, from H6 down to L6, that `close` is at or above. Tokens: `above_h6, h5_h6, h4_h5, h3_h4, l3_h3, l4_l3, l5_l4, l6_l5, below_l6`.
- **Reading thresholds:** READ:83-87. `h4_h5` is worded "breakout territory", `l5_l4` "breakdown territory".
- **Standard term:** price position relative to Camarilla levels. **Proposed name:** "Camarilla zone".
- **Misleading?** No. Note: at exact equality with H3..H6 the local port and Pine pick different bands (JS uses `>=` everywhere, SNAP:79; Pine uses `>` on the upper levels, GMI:1706-1714).

### 1.3 `close`

Last closed chart bar's close, 3 decimals (SNAP:184).

---

## 2. `kinetic_engine` (display name "Kinetic Engine (TVA)")

Pine HUD section: `hud_main` column 7 (GMI:2116-2141). Reading: READ:186-191.

### 2.1 `theta`

- **Set at:** SNAP:189 from `gd.s_theta`; computed CORE:124-131 (`linregAt` PINEJS:93-105, `ema` PINEJS:41-54).
- **Pine:** GMI:452-453, 465-471.
- **Formula:**
  1. Window `N = clamp(round(150 / max(swc, 0.1)), 10, 500)` bars. Because `swc` is clipped to 0.5..1.618, N is effectively 93..300 (150 when `swc` is not yet available).
  2. `slope = linreg(close, N, 0) - linreg(close, N, 1)`. Both values lie on the same least-squares line fitted to the last N closes, so this is exactly the OLS slope in price per bar.
  3. `k_theta = atan( slope / ATR * 10 ) * 180/pi`.
  4. `theta = EMA(k_theta, 3)`.
- **Units and range:** degrees, strictly inside -90..+90. 45 degrees means the regression line rises 0.1 ATR per bar; 20 degrees means about 0.036 ATR per bar.
- **Reading thresholds:** only the sign, compared with the sign of omega (READ:188). The Pine HUD adds phase labels at +/-20 degrees with omega beyond -/+1.0 (GMI:478-491); those are not in the snapshot.
- **Standard term:** linear-regression slope, ATR-normalised, expressed as an arctangent angle. **Proposed name:** "Regression slope angle (adaptive window)".
- **Misleading?** Yes, moderately.
  - "Channel angle" suggests a geometric chart angle. It is `atan(10 * slope/ATR)`: the factor 10 is an arbitrary scale, so the degrees are not a visual angle.
  - "TVA" is not explained anywhere in the sources.
  - The window length changes from bar to bar with `swc`, so a change in theta can come from the window, not from price.

### 2.2 `omega`

- **Set at:** SNAP:189 from `gd.s_omega`; CORE:132.
- **Pine:** GMI:472. `s_omega = EMA( k_theta - k_theta[1], 3 )`.
- **Answer to "simple first difference?"** Yes: the one-bar first difference of the **raw** angle `k_theta` (not of the smoothed theta), then a 3-bar EMA.
- **Units:** degrees per bar.
- **Reading thresholds:** sign only (READ:188): same sign as theta or zero reads "still building", opposite sign reads "turning against its own direction, an early reversal sign". Elsewhere: `ext_state` uses `omega < -0.5` (GMI:894).
- **Standard term:** first difference of the regression slope angle (rate of change of slope). **Proposed name:** "Slope change per bar".
- **Misleading?** Mild. The Pine HUD calls it "VELOCITY"; it is the change of an angle, not price velocity.

### 2.3 `alpha`

- **Set at:** SNAP:189 from `gd.s_alpha`; CORE:133.
- **Pine:** GMI:473. `s_alpha = EMA( s_omega - s_omega[1], 3 )`.
- **Answer to "simple second difference?"** Yes: first difference of the already-smoothed omega, smoothed again with a 3-bar EMA, so a doubly-smoothed second difference of the angle.
- **Units:** degrees per bar squared.
- **Reading thresholds:** none (printed only). `ext_state` uses `alpha < 0` (GMI:894).
- **Standard term:** second difference of the regression slope angle (slope curvature). **Proposed name:** "Slope acceleration".
- **Misleading?** Yes in the Pine HUD, which labels it "MOMENTUM FORCE" (GMI:2122). It is neither momentum nor a force. The reading's word "acceleration" is fair.

### 2.4 `entropy`

- **Set at:** SNAP:189 from `gd.entropy`; CORE:116 calls `entropyCalc(close, 50)` (MZ:54-68).
- **Pine:** `lib.entropy_calc(close, e_len)` with `e_len = 50` (GMI:91, 441; LIB:88-101).
- **Formula:**
  1. Take the 49 one-bar relative changes inside the last 50 closes: `ch_i = abs( (close[i] - close[i-1]) / close[i-1] )`, `i = 1..49` (`close[i]` is i bars ago).
  2. `mean = avg(ch)`, `var = population variance(ch)`.
  3. `entropy = min(1, sqrt(var) / (mean + 0.0001))`.
  4. Returns 0 when fewer than 5 changes are usable.
- **Answer to "Shannon entropy of what distribution?"** None. There is no histogram, no bins, no probability, no logarithm. It is the **coefficient of variation of absolute one-bar returns**, capped at 1.
- **Range:** 0..1, dimensionless.
- **Reading thresholds:** `is_chaos` reads "chaotic"; otherwise `entropy >= 0.8` reads "close to chaos", else "orderly" (READ:189). The Pine HUD uses: chaos, else `< 0.4` "SOLID", else "LIQUID" (GMI:2134).
- **Standard term:** coefficient of variation of absolute returns (a volatility-of-volatility or bar-size dispersion measure). **Proposed name:** "Return dispersion (CV of absolute returns, 50 bars)".
- **Misleading?** **Yes, strongly.** "Entropy" and "Market entropy" name a quantity that is not an entropy.
  - Benchmark **[inference, my own derivation]**: for normally distributed returns the absolute returns are half-normal and this ratio is `sqrt(pi/2 - 1)`, about 0.756. So values near 0.75 are what plain Gaussian noise gives, and 0.8 is only slightly above it.
  - The constant 0.0001 is in return units, so it lowers the value more when the mean absolute return is small (lower timeframes). The measure is therefore not scale free. **[inference]**
  - The "close to chaos" branch of the reading can essentially never fire: when `is_chaos` is false, entropy is below 0.8 (see 2.5). It can only appear through 4-decimal rounding (SNAP:189).

### 2.5 `is_chaos`

- **Set at:** SNAP:189 and SNAP:194 from `gd.is_chaos`; CORE:117-119.
- **Pine:** GMI:442-444. `noise = entropy * (1 - ER14)`; `is_chaos = entropy >= 0.8 or noise >= 0.85`.
- **Effective rule:** since `0 <= ER14 <= 1`, `noise <= entropy`, so `noise >= 0.85` already implies `entropy >= 0.8`. The second clause is redundant: **`is_chaos` is exactly `entropy >= 0.80`**. **[inference from the two formulas]**
- **Standard term:** high return-dispersion flag. **Proposed name:** "High dispersion regime (CV >= 0.80)".
- **Misleading?** Yes. Nothing chaotic (in the dynamical-systems sense) is measured; it is one threshold on the CV above.

---

## 3. `fabio_amt` (display name "Fabio AMT Sensors")

Pine HUD section: `hud_main` column 9 (GMI:2143-2195). Reading: READ:192-199.

### 3.1 `poc`, `vah`, `val`

- **Set at:** SNAP:190 from `gd.poc`, `gd.vah`, `gd.val`; CORE:145-149, 319-320 call `tdmProfileAt` (MZ:112-161) with `lookback = 300`, `rows = 40` (CORE:34).
- **Pine:** `lib.tdm_profile(high, low, volume, hlc3, e, close, atr_val, vp_lookback, vp_rows)` (GMI:88-89, 620; LIB:757-847).
- **Formula:**
  1. **Window:** the last 300 chart bars. `min = lowest low`, `max = highest high`, `step = (max - min) / 40` (40 equal price bins).
  2. **Allocation (the 25/50/25 rule):** each bar's volume goes 25% to the bin of its low, 50% to the bin of its HLC3, 25% to the bin of its high. If all three fall in one bin, 100% goes there. Bins between those three points get nothing (LIB:764-775). The Pine changelog itself says "an approximation, not tick-level VP" (GMI:10-11).
  3. **Smoothing:** a 5-tap triangular kernel `[1,2,3,2,1]/9` over the bins, zeros beyond the edges (LIB:778-785).
  4. **POC:** centre of the smoothed bin with the largest volume (first maximum from the bottom): `min + i*step + step/2` (LIB:786-795, 811).
  5. **Value area:** start with the POC bin; repeatedly add the larger of the next bin above or below (a tie goes up) until the accumulated volume reaches `target = total * (0.65 + 0.15 * entropy)` (LIB:796-808). `entropy` is the bar's value from 2.4 (0.5 when missing).
  6. `VAH` = upper edge of the highest included bin, `VAL` = lower edge of the lowest included bin (LIB:809-810).
- **Answer to "70% value area?"** No. The target is **65% to 80%**, moving with the dispersion measure (the Pine HUD row is labelled "VALUE AREA (65-80%)", GMI:2147).
- **Units:** price, 3 decimals. Resolution is one bin, `(300-bar range)/40`.
- **Reading thresholds:** `close > vah` "above the value area (bullish imbalance)"; `close < val` "below the value area (bearish imbalance)"; else "inside the value area (balance)" (READ:194).
- **Standard term:** volume profile: point of control and value area high/low. **Proposed names:** "Volume profile POC (300 bars)", "Value area high", "Value area low".
- **Misleading?** Partly.
  - The names POC/VAH/VAL are standard, but the profile is built from **tick volume** with a three-point allocation, on a rolling 300-bar window (not a session), and the value area is not the conventional 70%.
  - The Pine section title says "KDE GAUSSIAN SMOOTHING" (GMI:618); the code is a 5-tap triangular moving average, not a Gaussian kernel density estimate.
  - "TDM" / "Thermodynamic Matrix" is simply this volume profile. The Pine HUD row "POC (GRAVITY)" adds a physics word with no computation behind it.

### 3.2 `footprint_status`

Same field as in `aegis_footprint`; see section 5.2.

### 3.3 `close`

Last closed chart bar's close (SNAP:190).

---

## 4. `chronos_matrix` (display name "Chronos Matrix")

Pine HUD section: `hud_aegis` top rows (GMI:2208-2232). Reading: READ:200-209.

### 4.1 `session_new_york`, `session_london`, `session_tokyo`

- **Set at:** SNAP:200, with `nyMinutes()` and `inSession()` (SNAP:57-62, 156). The GMI engine has its own copy for the Fabio models (CORE:55-65, 368-370).
- **Pine:** GMI:232-234, 1689-1697.
- **Formula:** the chart bar's **open time**, converted to `America/New_York` local time, lies inside:
  - New York 08:00-17:00,
  - London 03:00-12:00 (New York clock),
  - Tokyo 19:00-04:00 (New York clock, wraps midnight).
- **Type:** boolean.
- **Standard term:** trading-session flags. **Proposed name:** "Session flags (New York time)".
- **Misleading?** Mild. All three windows are defined on the New York clock, so "London" is 03:00-12:00 ET, not London local hours. On 4H and D1 bars the flag only tests the bar's open time.

### 4.2 `daily_cpr.{pivot,tc,bc,width,position}`

- **Set at:** SNAP:201 via `cpr(dailyPrev, close)` (SNAP:84-90); `dailyPrev` is the last D1 bar closed at or before the chart bar's open (SNAP:154).
- **Pine:** `lib.daily_cpr_stats` (LIB:992-998) and GMI:339-370.
- **Formula** (H, L, C of the previous completed daily bar):
  - `pivot = (H + L + C)/3`
  - `BC_raw = (H + L)/2`, `TC_raw = 2*pivot - BC_raw`
  - `tc = max(BC_raw, TC_raw)`, `bc = min(BC_raw, TC_raw)`, `width = tc - bc`
  - `position`: `above_tc` if `close > tc`, `below_bc` if `close < bc`, else `inside`.
- **Not ported:** the Pine wick-rejection statuses, the width class (narrow < 0.80x, wide > 1.20x of the 20-day mean width) and R1-R3/S1-S3 (GMI:342-370) are not snapshot fields.
- **Standard term:** Central Pivot Range (floor-pivot CPR). **Proposed name:** "Daily Central Pivot Range".
- **Misleading?** No.

### 4.3 `weekly_cpr`

Same formula on the previous completed weekly bar (SNAP:155, 201; GMI:321-335). **Proposed name:** "Weekly Central Pivot Range". Not misleading.

### 4.4 `verdict`

Same value as `decision_matrix.verdict` (SNAP:202); see section 7.1. It is not a row of the Pine Chronos HUD; Pine only uses the verdict's direction in the diagnostic "CPR WIDTH x GMI" row (GMI:1336-1337, 2228-2231).

---

## 5. `aegis_footprint` (display name "Aegis Footprint Matrix")

Pine HUD section: `hud_aegis` lower rows (GMI:2234-2267). Reading: READ:210-218.

### 5.1 `d_enc`

- **Set at:** SNAP:205 from `st.d_enc`, where `st` is the structure output of the **Prophet R38** local core (SNAP:124-129), not GMI's own embedded copy. `WI`:70-72 states the two are identical in production (same library function).
- **Pine:** `lib.prophet_structure_core` (LIB:856-971), called by GMI at GMI:883 with `(pro_fast, ..., legacy=false, max_age=50, pivot_left=5, pivot_right=2, body_floor=0.10 ATR, wick_ratio=1.5)` and by R38 at R38:184.
- **Formula (state machine on the oscillator `pro_fast`):**
  - Oscillator pivots: `ta.pivothigh/pivotlow(pro_fast, 5, 2)`.
  - `d_enc = -1` (bearish divergence): at an oscillator pivot high, price high is above the previous pivot's price high, the oscillator pivot is below the previous oscillator pivot, and the oscillator pivot is above 0 (LIB:887-899).
  - `d_enc = +1` (bullish divergence): the mirror at pivot lows, oscillator below 0 (LIB:900-912).
  - From `-1`, when `close` breaks above the divergence's price high (LIB:920-936):
    - upper wick > 1.5 x max(body, 0.10 ATR), or volume ratio not above 1.0: `d_enc = +3`, subtype 1 ("bull trap");
    - otherwise `d_enc = -3`, subtype 2 ("true breakout").
  - From `+1`, when `close` breaks below the divergence's price low (LIB:942-958):
    - lower-wick rejection or no volume: `d_enc = -3`, subtype 3 ("bear trap");
    - otherwise `d_enc = +3`, subtype 4 ("true breakdown").
  - Reset to 0 when the oscillator crosses zero (LIB:879-886); a +/-3 state expires after 50 bars (LIB:964-970).
- **Values:** `0`, `+1`, `-1`, `+3`, `-3`. **Sign warning:** for the +/-3 states the sign is inverted: `-3` is the bullish outcome, `+3` the bearish one (the Pine Aegis HUD prints `-3` as "BULLISH STRUCTURE", GMI:2258).
- **Reading:** `describeStructure(d_enc, null)` (READ:211-212, WI:59-67): +1 "a bullish divergence", -1 "a bearish divergence", +/-3 "a structure break whose type is not resolved yet", 0 "no divergence".
- **Standard term:** regular oscillator divergence, followed by breakout or failed-breakout classification. **Proposed name:** "Divergence / breakout state".
- **Misleading?** Yes.
  - The opaque name `d_enc` hides an inverted sign convention.
  - For this agent the reading passes no subtype, so a +/-3 state always reads "not resolved yet", although Pine shows it as bullish or bearish structure.
  - The Pine HUD row is "PA STRUCTURE" (price action), but the state comes from an oscillator divergence.

### 5.2 `footprint_status` (also `fabio_amt.footprint_status`)

- **Set at:** SNAP:190 and SNAP:207 from `gd.fp_status`; CORE:152-180, with `footprintFromArrays` (MZ:164-175).
- **Pine:** GMI:626-708; `lib.footprint_from_arrays` (LIB:716-737).
- **What the "footprint" really is:** for each chart bar, the lower-timeframe bars inside it are fetched (1m below 4H, 5m on 4H, 15m on daily; GMI:630, CORE:51-53). Each intrabar's whole volume is counted as **buy** if its close > open, **sell** if close < open, and split 50/50 if equal. The Pine comments say so directly: "Values are candle-direction estimates, not bid/ask delta" (GMI:628) and "This is not true bid/ask aggressor delta" (LIB:716). The volume is tick volume.
- **Derived series:**
  - `delta = buy - sell`; `total = buy + sell` (GMI:637-638).
  - `osc_cvd = sum(delta, 14)`: a **14-bar rolling sum** of delta (GMI:650). A lifetime cumulative sum exists in Pine (`true_cvd`, GMI:644-647) but no state uses it.
  - `vol_surge = volume / volSMA20` (GMI:654).
  - `is_limit_wall = vol_surge > 1.5 and abs(close - open) < 0.5 * ATR` (GMI:659).
  - `bull_absorption = delta < 0 and abs(delta) > 0.2 * total and close >= open` (GMI:661).
  - `bear_absorption = delta > 0 and delta > 0.2 * total and close <= open` (GMI:662).
- **States, in priority order (first match wins; GMI:673-708, CORE:167-180):**

| State | Exact condition | Plain description | Proposed standard wording |
|---|---|---|---|
| `NO LTF DATA` | `buy` is missing (no intrabars) | no lower-timeframe data | "No intrabar data" |
| `BULL SQUEEZE` | previous bar was `bull_absorption`, and `close > high[1]`, and `delta > 0` | an absorption bar followed by a close above its high with positive delta | "Bullish absorption follow-through (breakout bar)" |
| `BEAR SQUEEZE` | previous bar was `bear_absorption`, and `close < low[1]`, and `delta < 0` | mirror | "Bearish absorption follow-through" |
| `BUY WALL LIMIT` | `bull_absorption and is_limit_wall` | absorption on a high-volume (>1.5x), small-body (<0.5 ATR) bar | "Bullish absorption on high relative volume" |
| `SELL WALL LIMIT` | `bear_absorption and is_limit_wall` | mirror | "Bearish absorption on high relative volume" |
| `BULL ABSORPTION` | `bull_absorption` | estimated net selling above 20% of volume, yet the bar closed up or flat | "Bullish delta-price disagreement (absorption proxy)" |
| `BEAR ABSORPTION` | `bear_absorption` | mirror | "Bearish delta-price disagreement" |
| `BULLISH CVD DIV` | `close < lowest(close, 10)[1] and osc_cvd > osc_cvd[1]` | a new 10-bar closing low while the 14-bar delta sum rose on this bar | "Bullish delta divergence (10-bar low)" |
| `BEARISH CVD DIV` | `close > highest(close, 10)[1] and osc_cvd < osc_cvd[1]` | mirror | "Bearish delta divergence (10-bar high)" |
| `BUY CONTROL` | `osc_cvd > 0` | 14-bar delta sum positive | "Net buying (14-bar delta sum > 0)" |
| `SELL CONTROL` | `osc_cvd < 0` | 14-bar delta sum negative | "Net selling (14-bar delta sum < 0)" |
| `NEUTRAL` | none of the above | | "Neutral" |

- **Reading:** READ:59-72 turns each state into a sentence (for example "a buy wall: heavy absorbed selling on a small-bodied candle").
- **Standard term:** volume delta estimated from intrabar candle direction (signed-volume delta proxy); rolling 14-bar delta sum. **Proposed name:** "Volume-delta state (intrabar up/down tick-volume proxy)".
- **Misleading?** **Yes, strongly.**
  - "Footprint" normally means bid/ask volume at each price. Nothing here has price-level or bid/ask data.
  - "CVD" normally is cumulative from a session start; the states use a 14-bar rolling sum.
  - "Squeeze" is neither a volatility squeeze nor a short squeeze; it is a breakout after an absorption bar.
  - "Wall limit" implies resting limit orders; no order-book data is used.
  - "Absorption" is inferred only from the disagreement between the bar's direction and the estimated delta.
  - "CVD divergence" is a one-bar test, not a swing-to-swing divergence.

### 5.3 `in_bull_order_block`, `in_bear_order_block`

- **Set at:** SNAP:208 from `zones.in_ob_bull` / `zones.in_ob_bear`; CORE:220-267 with `obProgressiveUpdate` (MZ:190-203).
- **Pine:** GMI:899-1093 ("Adapted from LuxAlgo Order Block Detector", GMI:904); LIB:638-684.
- **Formula:**
  1. **Trigger:** a confirmed **volume pivot high** `ta.pivothigh(volume, 5, 5)` (GMI:929; `ob_pivot_len = 5`, GMI:59). The source bar is 5 bars back.
  2. **Direction:** state 0 (creates a bearish/supply block) when `high[5] > highest(high, 5)`; state 1 (bullish/demand block) when `low[5] < lowest(low, 5)`; otherwise the previous state (LIB:641-644).
  3. **Zone:** supply = from the source bar's high down to `max(midpoint, high - 3*ATR)`; demand = from the source bar's low up to `min(midpoint, low + 3*ATR)` (LIB:648-658; `max_wick_atr = 3.0`, GMI:68).
  4. **Life:** each later bar's wick carves the zone; the zone dies when it is consumed, when a wick passes its far edge, or when the close passes the far edge by more than 0.25 ATR (LIB:669-684; GMI:66-67); it also expires after 120 bars (GMI:64, 1033); at most 30 per direction and 60 in total (GMI:63, 65).
  5. **Flag:** true when the current bar's range overlaps a live zone (`high >= bottom and low <= top`) after the activation bar and the zone is not invalidated on this bar (GMI:1049-1050, 1073-1074).
- **Type:** boolean.
- **Reading:** "Price is inside a bullish order block" etc. (READ:214-215).
- **Standard term:** order block (volume-pivot method), supply/demand zone touch. **Proposed names:** "Touching demand zone (volume-pivot order block)", "Touching supply zone".
- **Misleading?** Mild.
  - "Validated" (Pine: "VALIDATED OB") suggests a quality test. The only qualification is the volume pivot plus the direction state. The high-volume test `ob_high_volume` (LIB:660-665) only changes the label text ("HIGH VOL" or "VOL PIVOT", GMI:992, 1064) and is not computed in the local port.
  - "Inside" means the bar's high-low range overlapped the zone, not that the close is inside it.

### 5.4 `in_bull_mitigation`, `in_bear_mitigation`

- **Set at:** SNAP:209 from `zones.in_mitig_bull` / `zones.in_mitig_bear`; CORE:187-218.
- **Pine:** "Spacetime Whale Map", GMI:736-840.
- **Formula:**
  1. **"Whale" bar:** `volume > 1.5 * volSMA20` and (`abs(close - open) > 0.25*ATR` or `high - low > 0.6*ATR`) (GMI:746-748).
  2. **Zone:** `close +/- 0.15*ATR`; "support" if `close >= open`, else "resistance"; initial "HP" = `volume / volSMA20`. Only the 5 most recent zones are kept (GMI:760-775).
  3. **Decay:** every later bar overlapping the zone subtracts `volume / volSMA20` from HP (GMI:787-788).
  4. **Deactivation:** HP <= 0, or a close through the zone (support: `close < bottom`; resistance: `close > top`). The zone then becomes a "mitigation block" with flipped role (GMI:790-800).
  5. **Flag:** while a mitigated zone is not invalidated (former support: `close > top`; former resistance: `close < bottom`), a bar overlapping it sets `in_mitig_bear` (former support, now resistance) or `in_mitig_bull` (former resistance, now support) (GMI:822-840).
- **Type:** boolean.
- **Standard term:** retest of a broken high-relative-volume level (polarity flip / role reversal). **Proposed names:** "Retest of broken high-volume resistance (now support)", "Retest of broken high-volume support (now resistance)".
- **Misleading?** Yes.
  - "Mitigation block" in common usage is a failed order block; here it is a thin band (0.3 ATR) around the close of one high-volume bar.
  - A zone whose HP is used up by traded volume alone is also marked mitigated and flipped, without any price break (GMI:790-794).
  - "Whale" implies large traders; the test is relative tick volume and bar size only.

### 5.5 `volume_veto`

- **Set at:** SNAP:209 from `zones.veto`; CORE:183-185.
- **Pine:** GMI:73, 732-734. `is_vol_dead = nz(SMA(volume, 3)[1], volume) < 0.35 * volSMA20`; `veto_active = use_vol_veto and is_vol_dead` (`use_vol_veto` default true).
- **Meaning:** the average volume of the previous three bars is below 35% of the 20-bar average.
- **Reading:** "Volume is dead, so the volume veto is active." (READ:216).
- **Standard term:** low relative volume filter. **Proposed name:** "Low relative volume (prior 3 bars < 35% of 20-bar mean)".
- **Misleading?** Mild. The field is true whenever volume is low. The actual veto of the verdict also requires price to be in a zone (branch `volume_veto`, section 7.3). So the reading can say "the volume veto is active" when no verdict was vetoed.

---

## 6. `tactical_muscles` (display name "Tactical Muscles")

Pine HUD section: `hud_tdm` section 1 (GMI:2281-2321; row "JMA PPO RANKING", GMI:2294). Reading: READ:251-254.

### 6.1 `pct_rank`

- **Set at:** SNAP:191 from `gd.pct_rank`; CORE:296-298 with `jurik` (MZ:92-106) and `percentrank` (PINEJS:108-115).
- **Pine:** GMI:286-289; `lib.get_jurik` (LIB:511-523).
- **Formula:**
  1. `JMA(L)` with `phase = 2`, `power = 2`:
     - `phaseRatio = phase/100 + 1.5 = 1.52`; `beta = 0.45*(L-1) / (0.45*(L-1) + 2)`; `a = beta^power`
     - `e0 = (1-a)*src + a*e0[1]`
     - `e1 = (src - e0)*(1-beta) + beta*e1[1]`
     - `e2 = (e0 + phaseRatio*e1 - jma[1])*(1-a)^2 + a^2*e2[1]`
     - `jma = e2 + jma[1]`
  2. `ppo = (JMA(35) - JMA(75)) / JMA(75) * 100`.
  3. `pct_rank = ta.percentrank(ppo, 200)`: the percentage of the previous 200 values that are less than or equal to the current value.
- **Answer to "true Jurik MA or approximation?"** An approximation. This is the widely published three-stage "JMA" recurrence with fixed coefficients. It contains no volatility-adaptive stage. **[inference: that the licensed Jurik algorithm is closed source and differs is general knowledge, not stated in the repo]**
- **What is ranked:** the percentage gap between a fast (35) and a slow (75) smoothed average of the close, i.e. a PPO built on the JMA approximation. Window: 200 bars.
- **Range:** 0..100, in steps of 0.5.
- **Reading thresholds:** `>= 90` "an overbought extreme"; `<= 10` "an oversold extreme"; else "away from the extremes" (READ:252). Same thresholds in Pine (GMI:301-304) and in the JMA branches (section 7.3).
- **Standard term:** percentile rank of a Percentage Price Oscillator (momentum percentile). **Proposed name:** "Momentum percentile rank (PPO 35/75, 200 bars)".
- **Misleading?** Mild. "JMA momentum" is acceptable if the smoothing is called a JMA approximation. "Tactical Muscles" says nothing about the content.

---

## 7. `decision_matrix` (display name "Decision Matrix")

Pine HUD section: `hud_tdm` section 5 (GMI:2438-2464). Reading: READ:289-295. Codes: WI:28-43.

### 7.1 `verdict`

- **Set at:** SNAP:194 (and SNAP:202 for Chronos) from `g.verdict`; CORE:350-356 (base), 390-402 (overrides), 421 (conflict reset).
- **Pine:** `verdict_state`, GMI:1157-1172 (base), 1201-1275 (overrides), 1328-1329 (conflict reset). Emitted in the alert at GMI:2818.
- **Answer to "is anything Bayesian computed?"** **No.**
  - The only occurrence of "Bayes" in the GMI file is the section title "BAYESIAN VERDICT LOGIC & JMA KINETICS" (GMI:870).
  - No prior, likelihood, posterior or probability is computed. The verdict is a fixed-priority chain of boolean rules.
  - The library has `bayesian_net_tick` (LIB:437-441), but GMI never calls it (it is called only by `pinescript/candidates/Cryptophys-Mizan-Probe.v1.txt`:227-229). That function is itself a multiply-and-add score, not Bayes' rule.
- **Base verdict (first match wins, GMI:1157-1172):**

| Order | Condition | Value |
|---|---|---|
| 1 | `kin_rev_long` | 3 |
| 2 | `kin_rev_short` | -3 |
| 3 | `ext_state == 1 and htf_state == 1` | -1 |
| 4 | `ext_state == 2 and htf_state == 1` | 4 |
| 5 | `htf_state == 1 and (mtf_state == 1 or ltf_state >= 1)` | 3 |
| 6 | `htf_state == -1 and (mtf_state == -1 or ltf_state <= -1)` | -3 |
| else | | 0 |

- Then the override chain of section 7.3 may replace it, and finally a gate conflict sets it to 0 (section 7.2).
- **Values and decoded text (WI:28-35):** `3` bullish verdict; `-3` bearish verdict; `4` extension state, review open risk; `-1` exhaustion or risk alert; `0` wait and observe; `2` preparing for a long.
- **Standard term:** rule-based composite signal state. **Proposed name:** "Composite signal (rule cascade)".
- **Misleading?** Yes.
  - "Bayesian" is a label only.
  - Value `2` is decoded but can never occur in v12.70: no statement assigns it ("state2 disabled", GMI:1170-1172).
  - Values `-1` and `4` exist only on the bullish side (both need `htf_state == 1`); there is no bearish mirror.

### 7.2 `gate` and `conflict`

- **Set at:** SNAP:194 from `g.gate`, `g.conflict`; CORE:404-421.
- **Pine:** `r10_gate_status`, `r10_integration_conflict`, GMI:1307-1333.
- **Inputs:**
  - `vp_dir` = +1 if `close > VAH`, -1 if `close < VAL`, else 0.
  - `profile_valid` = POC, VAH, VAL exist and `VAH >= POC >= VAL`.
  - `prophet_dir` = sign of `pro_fast`.
  - `div_dir` = +1 if subtype is 2 or 3 or `d_enc == 1`; -1 if subtype is 1 or 4 or `d_enc == -1`; else 0.
  - `internal_conflict` = both non-zero and different. `consensus` = 0 on internal conflict, else `prophet_dir` if non-zero, else `div_dir`.
  - `gmi_dir` = +1 if verdict is 3, -1 if -3, else 0 (taken before the conflict reset).
- **`conflict`** = gate evaluable and any of: `internal_conflict`; `gmi_dir` against `consensus`; `vp_dir` against `consensus`; subtype 1 ("bull trap" risk hold).
- **`gate`:** `0` not active; `-2` profile not valid; `-1` conflict; `2` verdict is +/-3, consensus non-zero, and `gmi_dir == consensus == vp_dir`; `1` otherwise (no conflict, not fully aligned).
- **Effect:** `conflict` forces `verdict = 0` (GMI:1328-1329).
- **Reading:** WI:37-43; "neutralised by a conflict" (READ:290).
- **Standard term:** confluence (agreement) filter across three signals: momentum oscillator, composite signal, price location relative to the value area. **Proposed names:** "Confluence filter status", "Signal conflict flag".
- **Misleading?** No, apart from the opaque `r10_` prefix. With default settings on closed bars the value `0` cannot occur (CORE:416).

### 7.3 `branch`

- **Set at:** SNAP:194 from `gd.branch`; CORE:390-402. Local diagnostic: Pine has no such variable; it mirrors the order of the Pine `if / else if` chain at GMI:1201-1275.
- **Chain (first match wins):**

| Order | `branch` | Exact test | Verdict | Proposed standard wording |
|---|---|---|---|---|
| 1 | `entropy_trap` | `ATR < SMA(ATR, 50)` and `EMA(entropy - entropy[1], 3) > 0.02` (GMI:1174-1177) | 0 | "Low volatility with rising return dispersion (stand aside)" |
| 2 | `volume_veto` | price in any zone (QM buy/sell, RBS, SBR, bull/bear mitigation, bull/bear order block) and `veto_active` (GMI:1209) | 0 | "Low-volume filter inside a zone" |
| 3 | `gabfx_buy` | (`in_qm_buy` or `in_rbs` or `in_mitig_bull` or `in_ob_bull`) and (bull squeeze or `bull_absorption`) (GMI:1151) | 3 | "Support-zone touch with bullish delta confirmation" |
| 4 | `gabfx_sell` | (`in_qm_sell` or `in_sbr` or `in_mitig_bear` or `in_ob_bear`) and (bear squeeze or `bear_absorption`) (GMI:1152) | -3 | "Resistance-zone touch with bearish delta confirmation" |
| 5 | `fabio_m1_buy` | New York session, and `close > VAH`, and `lvn_bull_1` exists, and `abs(close - lvn_bull_1) <= 2.5*ATR`, and (state is BULL SQUEEZE or BUY WALL LIMIT, or `bull_absorption`) (LIB:604; GMI:1194, 1199) | 3 | "NY trend continuation above value, near a low-volume node" |
| 6 | `fabio_m1_sell` | mirror: `close < VAL`, `lvn_bear_1` (LIB:605) | -3 | mirror |
| 7 | `fabio_m2_buy` | (London session **or** price inside the value area), and a bar with `low < VAL and close > VAL` within the last 3 bars, and (BULL SQUEEZE or `bull_absorption`) (LIB:598, 608; GMI:1188, 1196, 1199) | 3 | "Failed break below value area low (reversal)" |
| 8 | `fabio_m2_sell` | mirror: `high > VAH and close < VAH` (LIB:609) | -3 | "Failed break above value area high" |
| 9 | `jma_long` | (`pct_rank <= 10` or (rank velocity `< -0.1` and estimated bars to 10 `<= 3`)) and price inside the value area (GMI:318, 1252) | 3 | "Momentum percentile oversold, inside value" |
| 10 | `jma_short` | (`pct_rank >= 90` or (velocity `> 0.1` and estimated bars to 90 `<= 3`)) and inside the value area (GMI:319, 1258) | -3 | "Momentum percentile overbought, inside value" |
| 11 | `kin_rev_long` | `est_rev_bars <= 5` and `close < VAL` and `omega > 0` (GMI:896) | 3 | "Projected slope reversal up, below value" |
| 12 | `kin_rev_short` | `est_rev_bars <= 5` and `close > VAH` and `omega < 0` (GMI:897) | -3 | "Projected slope reversal down, above value" |
| else | `initial` | none of the above: the base verdict of 7.1 stands | | "Base rule matrix" |

- **Helper definitions:**
  - `est_rev_bars = abs(theta / omega)` when theta and omega have opposite signs and omega is not 0 (GMI:497-502): a linear extrapolation of when the slope angle reaches zero.
  - `lvn_bull_1` / `lvn_bear_1`: a "low volume node" is a smoothed profile bin lower than both neighbours and below 40% of the POC bin. `lvn_bull_1` is the highest one at or below `close + 0.5*ATR`; `lvn_bear_1` the lowest one at or above `close - 0.5*ATR` that is not `lvn_bull_1` (LIB:831-839).
  - Rank velocity `= EMA(pct_rank - pct_rank[1], 3)` (GMI:291). Estimated bars `= (90 - rank) / max(vel * tg, 0.01)` upward or `(rank - 10) / max(abs(vel) * ig, 0.01)` downward, with `tg = clamp(1 + theta150/100, 0.5, 1.5)`, `ig = max(0.5, 2 - tg)` and `theta150` the fixed-150-bar version of theta (GMI:294-312).
  - Sessions as in 4.1.
- **Reading:** READ:73-82.
- **Standard term:** the rule that produced the composite signal. **Proposed name:** "Signal source rule".
- **Misleading?** Partly.
  - `entropy_trap` inherits the entropy misnomer (Pine text: "AVALANCHE", GMI:1204).
  - `gabfx_*` fires for order-block and mitigation zones too, not only for QM/RBS/SBR levels.
  - `fabio_m2_*` is named "London" but also passes whenever price is inside the value area, in any session (GMI:1199 passes `is_lon or is_balance`).
  - `branch` keeps its label when the gate conflict later resets the verdict to 0 (CORE:421), so a branch such as `gabfx_buy` can appear beside verdict 0.

### 7.4 `is_chaos`

Same value as 2.5 (SNAP:194). Reading: "The system guard reports chaos / an orderly market" (READ:293); Pine row "SYSTEM GUARD: SAFE MODE / SECURE" (GMI:2460-2462).

- **Misleading?** Yes. "Guard" suggests it blocks signals. In the code `is_chaos` never changes `verdict_state`: its only use in the verdict section is the display text "VETO: CHAOS" in the last `else if` (GMI:1301-1305). High dispersion acts only through `htf_state = 0` (section 9.1), and the override branches 3-12 can still set +/-3.
- **Proposed name:** "High dispersion regime flag (display only)".

---

## 8. `gabfx_price_action` (display name "GABFX Price Action")

Pine HUD section: `hud_tdm` section 3 (GMI:2383-2404). Reading: READ:275-279.

### 8.1 `in_qm_buy`, `in_qm_sell`, `in_rbs`, `in_sbr`

- **Set at:** SNAP:192 from `zones.inQmBuy` etc.; CORE:269-293 (`pivot` PINEJS:118-130, `crossover`/`crossunder` PINEJS:142-143).
- **Pine:** pivots at GMI:1117-1130; `lib.gabfx_update` (LIB:1015-1046); call at GMI:1140-1149.
- **Formula:**
  1. Swing points: `ta.pivothigh(high, 14, 14)` and `ta.pivotlow(low, 14, 14)` (confirmed 14 bars later). `PH1`/`PL1` = latest swing high/low, `PH2`/`PL2` = the ones before.
  2. `break_support` = close crosses below `PL1`; `break_resistance` = close crosses above `PH1`.
  3. **QM sell level** := `PH2` when `PH1 > PH2` (higher high) and `PL1 > PL2` (higher low) and `break_support`. That is: an uptrend whose last higher low is broken; the level is the earlier swing high (the "left shoulder").
  4. **QM buy level** := `PL2` when `PL1 < PL2` and `PH1 < PH2` and `break_resistance` (mirror).
  5. **RBS level** := `PH1` on `break_resistance` (the broken swing high).
  6. **SBR level** := `PL1` on `break_support` (the broken swing low).
  7. **Invalidation:** QM buy and RBS are cleared when `close` is below them; QM sell and SBR when `close` is above them.
  8. **Flag:** level exists and `abs(close - level) <= ATR`.
- **Type:** boolean. One level of each kind at a time (a new one replaces the old).
- **Reading:** "Price is within one ATR of a quasimodo buy level / ... resistance-turned-support level / ..." (READ:276-277).
- **Standard terms:**
  - QM: Quasimodo (over-and-under) reversal level, the left-shoulder swing.
  - RBS: resistance-become-support, i.e. a broken swing high retested from above (polarity flip / role reversal, breakout-retest level).
  - SBR: support-become-resistance, the mirror.
- **Proposed names:** "Near Quasimodo buy level (1 ATR)", "Near Quasimodo sell level", "Near broken-resistance retest level (support flip)", "Near broken-support retest level (resistance flip)".
- **Misleading?** Mild.
  - "GABFX" is a proper name the sources do not explain.
  - The prefix `in_` and the Pine labels "ZONE" suggest an area; each is one price line and the flag means "within 1 ATR of it" (on the valid side only, because of the invalidation rule).
  - Local-port caveats (CORE:40-45): levels older than the 1000-bar window are not reconstructed, and pivot ties are strict.

---

## 9. `playbook_execution` (display name "Playbook Execution")

Pine HUD section: `hud_tdm` section 4 (GMI:2410-2436; texts at GMI:1677-1687). Reading: READ:280-288.

### 9.1 `htf_state`

- **Set at:** SNAP:193 from `gd.htf_state`; CORE:323-339.
- **Pine:** GMI:886-890.
- **Formula:**
  - `0` if `entropy >= 0.80`;
  - else `+1` if `z_kww > 0` **and** `global_h > 0.5` **and** `adj_mu > 0`;
  - else `-1`.
  - `adj_mu = SMA(r, 50) + z_kww * stdev(r, 50) * 0.1`, with `r` the one-bar simple return (LIB:1008-1013).
  - The Pine fundamental override (EPS/FCF, GMI:889-890) never applies to gold; the local port treats it as unavailable (CORE:44).
- **Values:** -1, 0, +1.
- **Reading:** +1 "bullish", -1 "bearish", 0 "neutral because entropy is high" (READ:281).
- **Standard term:** trend-regime filter (price above its weighted mean, persistence from a multi-timeframe Hurst exponent, positive mean return). **Proposed name:** "Regime filter".
- **Misleading?** Yes.
  - "HTF" (higher timeframe) and the Pine label "MACRO": two of the three inputs (`z_kww`, `adj_mu`) are computed on the chart timeframe; only `global_h` blends timeframes.
  - `-1` is not a bearish test. It is everything that is not `+1` and not high dispersion. For example price above its mean with `global_h <= 0.5` gives `-1` ("MACRO HEADWIND (BEARISH)").
  - A Hurst value above 0.5 indicates persistence, not direction.

### 9.2 `mtf_state`

- **Set at:** SNAP:193 from `gd.mtf_state`; CORE:341-342.
- **Pine:** GMI:892.
- **Formula:** `+1` if the structure subtype is 2 (true breakout) or 3 (bear trap); `-1` if it is 1 (bull trap) or 4 (true breakdown); else `0`. Subtype as in 5.1, from GMI's own embedded structure core.
- **Reading:** "a bullish structure" / "a bearish structure" / "no structure signal" (READ:282).
- **Standard term:** divergence-breakout structure direction. **Proposed name:** "Structure signal".
- **Misleading?** Yes. "MTF" suggests a middle or multiple timeframe; it is computed on the chart timeframe only.

### 9.3 `ltf_state`

- **Set at:** SNAP:193 from `gd.ltf_state`; CORE:343-345.
- **Pine:** GMI:893.
- **Formula (first match):**
  - `+2` if the footprint state is `BUY WALL LIMIT` or `BULLISH CVD DIV`;
  - `-2` if it is `SELL WALL LIMIT` or `BEARISH CVD DIV`;
  - `+1` if `osc_cvd > 0 and omega > 0`;
  - `-1` if `osc_cvd < 0 and omega < 0`;
  - else `0`.
- **Reading:** READ:283 ("a strong bullish order-flow signal", "bullish order flow with rising momentum", ...).
- **Standard term:** volume-delta signal state. **Proposed name:** "Volume-delta signal".
- **Misleading?** Mild. "LTF" is partly justified (the delta uses lower-timeframe bars), but omega is a chart-timeframe quantity. "Order flow" overstates a candle-direction tick-volume proxy. Squeeze and plain absorption states do not raise it to +/-2.

### 9.4 `ext_state`

- **Set at:** SNAP:193 from `gd.ext_state`; CORE:346.
- **Pine:** GMI:894.
- **Formula:** `1` if `omega < -0.5 and alpha < 0`; else `2` if `pro_fast > 0.45`; else `0`.
- **Reading:** 1 "momentum is decelerating", 2 "Prophet's fast oscillator is overextended", 0 "no extension" (READ:284).
- **Standard term:** exhaustion / overextension flag. **Proposed name:** "Upside exhaustion flag".
- **Misleading?** Mild. Both tests are one-sided (slope angle falling and still decelerating; oscillator high). There is no downside mirror, so it is an upside-only check, and the name does not say so.

---

## 10. `grid_bot_protocol` (display name "Grid Bot Protocol")

Pine HUD section: `hud_tdm` section 6 (GMI:2466-2504). Reading: READ:219-230.

### 10.1 `cshi_viability`

- **Set at:** SNAP:197 via `gridBotFields(chartBars, { entropy: gd.entropy, mintick })` (GRID:48-59), series in `cshiSeries` (GRID:28-41).
- **Pine:** "CSHI v2.0 (MUDDY WATERS PROTOCOL)", GMI:711-713; `lib.cshi_engine` (LIB:739-752).
- **Formula (CSHI v2.0):**
  1. `body = abs(close - open)`, `range = high - low`, `wick = range - body`.
  2. `spread_toxicity = body / max(range, 0.0001)` if `wick > 0`, else `1.0`. This is the candle body-to-range ratio.
  3. `price_velocity = abs(close - close[1]) / ATR`.
  4. `viability_score = 0.4 * EMA(spread_toxicity, 5) + 0.4 * EMA(price_velocity, 5) + 0.2 * (1 - ER14)`.
  5. `cshi_viability = ta.percentrank(viability_score, 100)`, 50 when not yet available.
- **Range:** 0..100 in whole percent. It is a percentile rank over 100 bars, not a probability.
- **Reading:** "The CSHI grid viability is X percent, so the market is ..." (READ:228).
- **Standard term:** percentile rank of a composite of body-to-range ratio, ATR-normalised bar-to-bar move and price inefficiency (1 - efficiency ratio). **Proposed name:** "Range-activity percentile (100 bars)".
- **Misleading?** Yes.
  - "CSHI" is never expanded.
  - The same acronym names a **different** formula in Prophet R38: `cshi_score = 0.40*min(2, vol_anom)/2 + 0.35*hurst + 0.25*ER` (R38:162).
  - "spread_toxicity" has nothing to do with a bid-ask spread or flow toxicity; it is a candle-shape ratio.
  - "Viability %" reads like a probability of success; it is a rank against the last 100 bars.

### 10.2 `deploy_status` (and `deploy_status_code`)

- **Set at:** GRID:52-58; codes GRID:43-45.
- **Pine:** GMI:715-729; `muddy` and `viable` at LIB:750-751.
- **Rules (first match):**

| Code | `deploy_status` | Condition | Pine text |
|---|---|---|---|
| 1 | `muddy_waters_on` | `entropy >= 0.80` and `45 <= cshi <= 85` | "MUDDY WATERS (ON)" |
| 2 | `toxic_chop_off` | `cshi > 85` | "TOXIC CHOP (OFF)" |
| 3 | `optimal_on` | `50 <= cshi <= 85` | "OPTIMAL (ON)" |
| 4 | `trending_off` | otherwise | "TRENDING / DEAD (OFF)" |

- **Reading:** READ:222-227.
- **Standard term:** range-trading (grid) suitability class. **Proposed name:** "Grid suitability class".
- **Misleading?** Mild. The class names are colourful but each maps to one clear band. Note that `muddy_waters_on` requires exactly the condition that sets `is_chaos` (entropy >= 0.80): the Decision Matrix calls that state "chaos / safe mode" while this agent calls it "ON".

---

## Agent display names: current and proposed

| Current name (MAN) | What the agent actually reads | Proposed name | Reason |
|---|---|---|---|
| The Interstellar Eyes | Camarilla levels and the zone price sits in, per timeframe | **Camarilla Levels (Multi-Timeframe)** | The agent reads nothing but Camarilla pivots. |
| Kinetic Engine (TVA) | Regression slope angle, its first and second difference, CV of absolute returns | **Trend Slope & Dispersion** | It is linear-regression slope dynamics plus a return-dispersion measure; "TVA" is undefined. |
| Fabio AMT Sensors | POC, value area, volume-delta state | **Volume Profile (POC / Value Area)** | The fields are a standard volume profile; "Fabio" and "AMT" are not defined in the sources. |
| Chronos Matrix | Session flags, daily and weekly CPR, composite signal | **Sessions & Central Pivot Range** | It reads trading sessions and CPR, both standard terms. |
| Aegis Footprint Matrix | Volume-delta state, order-block and broken-level zone touches, low-volume flag, divergence state | **Volume Delta & Volume-Pivot Zones** | No footprint (bid/ask at price) data exists; it is a delta proxy plus zone touches. |
| Tactical Muscles | Percentile rank of a JMA-based PPO | **Momentum Percentile (PPO Rank)** | The agent reads one number: a 200-bar percentile rank of momentum. |
| Decision Matrix | Composite signal, confluence filter, source rule, dispersion flag | **Composite Signal & Confluence Filter** | It is a rule cascade with an agreement filter; nothing is a matrix or Bayesian. |
| GABFX Price Action | Proximity to Quasimodo and broken-level retest lines | **Quasimodo & S/R Flip Levels** | These are the standard names of the patterns it tracks. |
| Playbook Execution | Four state codes: regime, structure, volume delta, exhaustion | **Signal Layers (Regime / Structure / Delta / Exhaustion)** | It executes nothing; it reports the four inputs of the base rule matrix. |
| Grid Bot Protocol | Percentile rank of a range-activity score and its class | **Grid Suitability Index** | It classifies how suitable conditions are for a range (grid) strategy. |

---

## Could not trace to source

- **Acronym meanings:** TVA, CSHI, GABFX, AMT and "Fabio" are never expanded in `pinescript/ssot`, `local-engines`, `src` or the docs I searched. TDM appears only as "Thermodynamic Matrix".
- **`branch`:** has no Pine variable. It is a local diagnostic that mirrors the order of the Pine `if / else if` chain (CORE:390-402 against GMI:1201-1275).
- **Not tested, only read:**
  - Whether Pine's `time(timeframe.period, session, tz)` on 4H and D1 bars agrees with the snapshot's "bar open time in window" test (SNAP:200).
  - Higher-timeframe Camarilla on the chart bar that closes together with the higher-timeframe bar: now measured on a corpus replay and documented under §1.1 ("Which higher-timeframe bar"); kept as it is by the owner's decision of 2026-12-16. Not compared against TradingView itself.
- **Not in scope but touching these fields:** `docs/` descriptions were not used as evidence for any formula; every formula above cites Pine or the JS port.
