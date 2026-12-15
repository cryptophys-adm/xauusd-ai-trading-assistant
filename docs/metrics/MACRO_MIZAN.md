# Metric dictionary: `macro_aether` agent, Mizan library, Mizan witness and the council quantities

Scope: read-only research of the repository at `origin/main`. Nothing in the repository was edited.
Every formula below was read from the cited lines. Where something could not be traced, it is listed in section 9 and marked "not traced" in place.

Path shorthands used in citations:

| Short | Full path |
|---|---|
| `LIB` | `pinescript/ssot/CryptophysMizanLib-uploaded.txt` (header "CRYPTOPHYS MIZAN UNIFIED LIBRARY v1.6", imported as version 4) |
| `GMI` | `pinescript/ssot/Global-Multiverse-Interceptor-v12.70.txt` |
| `R38` | `pinescript/ssot/The-Prophet-v7.02-R38.txt` |
| `PROBE` | `pinescript/candidates/Cryptophys-Mizan-Probe.v1.txt` |
| `ma.mjs` | `local-engines/producer/src/macro-aether.mjs` |
| `hs.mjs` | `local-engines/producer/src/hud-snapshot.mjs` |
| `core.mjs` | `local-engines/prophet-r38/src/core.mjs` |
| `gmi-core.mjs` | `local-engines/gmi/src/gmi-core.mjs` |
| `mizan.mjs` | `local-engines/gmi/src/mizan.mjs` |
| `probe.mjs` | `local-engines/mizan-probe/src/mizan-probe.mjs` |
| `hr.mjs` | `src/hud-reading.mjs` |
| `mw.mjs` | `src/mizan-witness.mjs` |
| `de.mjs` | `src/decision-engine.mjs` |
| `cw.mjs` | `src/composite-witness.mjs` |
| `ww.mjs` | `src/witness-weighting.mjs` |

Shared building blocks referenced many times:

- **KWW weights** (`LIB`:24-25, 42-58; `mizan.mjs`:6-28; `core.mjs`:47-68): `w_i = exp(-(i/14)^(1/sqrt(3)))`, `i = 0..len-1` (i = 0 is the current bar). Weighted mean `m = sum(w_i x_{t-i}) / sum(w_i)`, weighted population standard deviation `s = sqrt(sum(w_i (x_{t-i} - m)^2) / sum(w_i))`. For len = 50: w_0 = 1, w_1 = 0.804, w_14 = 0.368, w_49 = 0.127, sum = 15.85, effective sample size 36.6, centre of mass 16.7 bars (computed from the repo's own function, section 10). Standard name: a stretched-exponential (Kohlrausch-Williams-Watts) weighted moving average and weighted standard deviation.
- **KWW z-score** (`LIB`:60-62): `z = (x_t - m) / max(s, 0.0001)`. The current bar is part of its own mean and deviation (weight 1 of 15.85).
- **R/S Hurst** (`LIB`:64-86; `mizan.mjs`:31-51): 0.5 when fewer than `len` bars; log returns `r_i = ln(x_{t-i} / x_{t-i-1})` over `len` bars; `R` = max minus min of the cumulative sum of `(r_i - mean)` (both extremes start at 0); `S` = sample standard deviation (divisor `len-1`); `H = ln(R/S) / ln(len)`, 0.5 when `R` or `S` is 0, clamped to [0, 1]. This is a single-window rescaled-range estimate, not the regression across window sizes that the textbook R/S Hurst exponent uses.

---

## PART A. The `macro_aether` indicator agent

Roster entry: `src/indicator-manifests.mjs`:48, `id: "macro_aether"`, `kind: "hud"`, `name: "Macro & Aether Sensors"`, `family: "macro"`, source `GMI v12.70`, section "hud_tdm section 2", rooms M15, H1, H4, D1. It has no `reference` and no `identity`, so it has no parity reference.

Carrier: the object `macro_aether` of the HUD snapshot, assembled at `hs.mjs`:227-234. It is built with the `hud({...})` helper and no parity map, and `hr.mjs`:255-273 adds every line with `add(text)` and no `uses` list, so every field of this agent is unverified by construction. `ma.mjs`:23-31 and `hs.mjs`:19-20 say the same: these modules are "not part of any approved implementation hash" and none of the fields is a TradingView alert field.

Pine origin of the display: `GMI`:2324 header "MACRO & AETHER SENSORS", rows at `GMI`:2328-2380. The only use of the word "Aether" in the calculation code is the section comment `GMI`:518 "AETHER FVG & SMR RESERVOIR".

Two different engines feed this one object:

1. `weighted_global_z`, `alignment_code`, `z_by_timeframe` come from the **Prophet R38** local core (`core.mjs`:154-195), not from GMI.
2. `global_hurst` comes from the **GMI** local core (`gmi-core.mjs`:325-337, 429) and is absent on charts where GMI is off (`hs.mjs`:230; the W1 chart has `gmi: false`).
3. Everything else comes from `ma.mjs` `computeMacroAether` (191-258).

### A1. `weighted_global_z`

1. Carrier: `macro_aether.weighted_global_z` (number, rounded).
2. JS: `hs.mjs`:228 reads `htf.weighted_global_z`; computed at `core.mjs`:181 (`globalZ = sum((finite z ? z : 0) * weight)`), weights at `core.mjs`:148 `HTF_WEIGHTS = { M15: 0.10, H1: 0.15, H4: 0.25, D1: 0.30, W1: 0.20 }`, per-timeframe z at `core.mjs`:161 (`kwwAt(closes, i, 50).z`, null for i < 50), bar selection at `core.mjs`:169-176.
3. Pine: `R38`:138-144 `f_htf_z` = `request.security(..., lib.kww_zscore(close, 50)[1], lookahead = barmerge.lookahead_on)` when `gmi_closed_only` is true (default true, `R38`:90); `R38`:151 `gmi_equiv_global_z = z1*0.10 + z2*0.15 + z3*0.25 + z4*0.30 + z5*0.20` with `nz` (missing = 0); timeframes 15, 60, 240, D, W (`R38`:85-89).
   Formula: `G = 0.10 z_15m + 0.15 z_1H + 0.25 z_4H + 0.30 z_D + 0.20 z_W`, where each `z_tf` is the KWW z-score (len 50) of the close of the last higher-timeframe bar that closed before the bar containing the chart bar (`core.mjs`:169-176, mode string `previous_closed_htf_bar` at `core.mjs`:185). A missing timeframe contributes 0 and the weights are not renormalised.
   The GMI HUD row of the same label ("MTF Z-SCORE (KWW)", `GMI`:2334-2337) uses GMI's own `global_z` (`GMI`:426-435), which has the same weights but plain `request.security` without `[1]`, so it can read the developing higher-timeframe bar. The agent field is the R38 variant, not the GMI HUD value.
4. Range and units: dimensionless, unbounded, in units of the weighted standard deviation. The reading (`hr.mjs`:256-258) prints the number and uses no threshold on it; the Pine HUD colours it red at >= 1.618 and green at <= -1.618 (`GMI`:2334-2337).
5. Standard term: multi-timeframe weighted average of z-scores of close against a stretched-exponential weighted moving average. Proposed display name: **MTF weighted z-score (50 bars)**.
6. Misleading:
   - "global" suggests cross-market. It is one instrument (the chart symbol) on five timeframes.
   - A weighted average of five correlated z-scores is not itself a z-score: its variance is not 1, so a fixed cut such as 1.618 has no fixed probability meaning.
   - Daily and weekly carry 50 % of the weight and take the value of the previous closed bar, so half the number changes once per day or once per week.

### A2. `alignment_code`

1. Carrier: `macro_aether.alignment_code` (integer 1, -1, 0, 2).
2. JS: `hs.mjs`:228; computed at `core.mjs`:183.
3. Pine: `R38`:152 `gmi_z_alignment_code`, texts at `R38`:153 ("ALIGNED BULLISH", "ALIGNED BEARISH", "DIRECTION CONFLICT", "NEUTRAL / N/A").
   Formula, with `z` = the chart timeframe's own KWW z-score (len 50, `R38`:135) and `G` = A1: not finite -> 0; `z > 0 and G > 0` -> 1; `z < 0 and G < 0` -> -1; `z == 0 or G == 0` -> 0; otherwise 2.
4. Range: categorical. No dead band: any non-zero value counts, however small.
5. Standard term: sign agreement between the chart z-score and the multi-timeframe weighted z-score. Proposed display name: **Z-score sign agreement (chart vs MTF)**.
6. Misleading:
   - The reading says "the higher timeframes are aligned bullish" (`hr.mjs`:256-258). `G` includes the 15m timeframe (10 %) and, on an H1 or H4 chart, an earlier value of the chart's own timeframe. It is not a higher-timeframe-only quantity.
   - "Bullish" here means only "price is above its weighted mean on both". The GMI HUD colours the same sign the opposite way at the extreme (a high z is red, `GMI`:2334-2337), so the same quantity is read as trend-following in one place and as overextension in another.

### A3. `z_by_timeframe`

1. Carrier: `macro_aether.z_by_timeframe` (object keyed by timeframe, values rounded).
2. JS: `hs.mjs`:229; produced at `core.mjs`:186 (`z_by_timeframe: zByTf`), one KWW z per timeframe of `HTF_WEIGHTS` (`core.mjs`:148, 161).
3. Pine: the five `f_htf_z` values at `R38`:138-150. Formula as A1 per timeframe.
4. Range: dimensionless, unbounded. The reading only lists them (`hr.mjs`:260-261).
5. Standard term and proposed name: **Z-score by timeframe (50 bars)**.
6. Not misleading beyond the "KWW" naming: it is a z-score against a weighted mean, with the stretched-exponential weights stated above.

### A4. `global_hurst`

1. Carrier: `macro_aether.global_hurst` (number; only present where GMI runs).
2. JS: `hs.mjs`:230 (`gd.global_h`); computed at `gmi-core.mjs`:325-337 (`hurstOf = hurstRsLast(closes, 50)`; `globalH = nz(h15)*0.10 + nz(h60)*0.15 + nz(h240)*0.25 + nz(hD)*0.30 + nz(hW)*0.20`), exported in diagnostics at `gmi-core.mjs`:429. Higher-timeframe series: closed native bars plus the current chart close as the developing bar (`gmi-core.mjs`:81-89; listed as an approximation at `gmi-core.mjs`:40-45).
3. Pine: `GMI`:426-427 `f_mtf_data() => [lib.kww_zscore(close,50), lib.entropy_calc(close,50), lib.hurst_rs(close,50)]`, requested per timeframe with plain `request.security`; `GMI`:436 `global_h` with the same weights and `nz` (missing = 0). `lib.hurst_rs` at `LIB`:64-86.
   Formula: `H_global = 0.10 H_15m + 0.15 H_1H + 0.25 H_4H + 0.30 H_D + 0.20 H_W`, each `H` the single-window R/S estimate over 50 bars defined above.
4. Range: each `H` in [0, 1]; the composite in [0, 1]. Thresholds: the reading uses `> 0.5` = "a persistent, trending macro regime", else "an anti-persistent macro regime" (`hr.mjs`:262); the Pine HUD uses > 0.65 green and < 0.5 red (`GMI`:2328-2330); GMI's `htf_state` uses `global_h > 0.5` (`GMI`:888, `gmi-core.mjs`:339).
5. Standard term: weighted average across timeframes of a single-window rescaled-range (R/S) Hurst estimate. Proposed display name: **MTF R/S Hurst estimate (50 bars)**.
6. Misleading:
   - Nothing in it is "global" or "macro": it is the chart instrument on five timeframes. The reading calls it a "macro regime".
   - The estimator is biased upward at this window. On simulated independent Gaussian random walks the repo's own `hurstRsLast` gives mean 0.516, standard deviation 0.058, and exceeds 0.5 in 61 % of cases for len 50 (section 10). The reading's 0.5 cut therefore says "persistent, trending" for a pure random walk more often than not.
   - A missing timeframe counts as 0, not 0.5 (`gmi-core.mjs`:325-337), which pulls the composite down when the weekly or daily history is short.
   - It uses the developing higher-timeframe bar while A1 uses the previous closed bar: the two rows of the same agent are sampled on different conventions.

### A5. `macro_cycle` (with `macro_penalty`, `roc_dxy`, `roc_usdt`)

1. Carrier: `macro_aether.macro_cycle` (string `risk_on` / `risk_off`); also carried: `macro_penalty`, `roc_dxy`, `roc_usdt` (`ma.mjs`:238-257).
2. JS: `ma.mjs`:208-209 (4H closes of `TVC:DXY` and `CRYPTOCAP:USDT` that closed at or before the chart bar's close), `ma.mjs`:213-218 `chartRoc` (the 4H close seen now against the 4H close seen 14 chart bars earlier), `ma.mjs`:220 (needs at least 30 4H bars of both), `ma.mjs`:223-224 (`pen === 1.0 ? "risk_on" : "risk_off"`), `macroPenalty` at `ma.mjs`:81-84.
3. Pine: `GMI`:385-389 `dxy_close = nz(request.security("TVC:DXY","240",close), close)`, `usdt_dom = nz(request.security("CRYPTOCAP:USDT","240",close), close)`, `roc_dxy = ta.roc(dxy_close,14)`, `roc_usdt = ta.roc(usdt_dom,14)`, `macro_pen = lib.macro_penalty(roc_dxy > 0, roc_usdt > 0)`; `GMI`:392 `macro_state = macro_pen == 1.0 ? "RISK ON (SAFE)" : "RISK OFF (DANGER)"`. `lib.macro_penalty` at `LIB`:433-435: `score = (dxy_up ? -1 : 1) + (usdt_up ? -1 : 1)`; 2 -> 1.0, -2 -> 0.5, otherwise 0.8.
   Formula: `ROC = 100 * (x_t - x_{t-14}) / x_{t-14}` where `x` is the 4H close sampled on the chart's bars, so the lookback is **14 chart bars**, not 14 four-hour bars. `risk_on` if and only if neither ROC is above 0.
4. Range: binary state; `macro_penalty` in {1.0, 0.8, 0.5}; ROC in percent. The reading: "risk on, both falling, which is safe for gold" / "risk off: the dollar or the USDT market cap is rising, a headwind for gold" (`hr.mjs`:263).
5. Standard term: sign of the rate of change of the US dollar index and of the USDT market capitalisation. Proposed display name: **Dollar and stablecoin momentum filter**; values "both not rising" / "at least one rising".
6. Misleading:
   - "Macro cycle" is not a cycle measure; it is two momentum signs. "Risk on / risk off" is a fixed label, not a measured risk state.
   - The lookback depends on the chart: 3.5 hours on M15, 14 hours on H1, 14 four-hour bars on H4, 14 days on D1. On M15 the 4H value is a step function of 16 chart bars, so the 14-bar ROC is exactly 0 on 2 of every 16 bars, and 0 counts as "not rising", i.e. risk on.
   - The reading says "both falling"; the code condition is "neither above 0", which includes flat.
   - The three-level penalty (1.0 / 0.8 / 0.5) is collapsed to two states; one rising and both rising read the same.
   - The Pine variable is `usdt_dom` and the probe's input is labelled "USDT Dominance", but the symbol `CRYPTOCAP:USDT` is the market capitalisation, not the dominance share.
   - Pine falls back to the chart's own close when the foreign series is missing (`nz(..., close)`, `GMI`:385-386); the JS returns null instead (`ma.mjs`:220). The two are not the same on missing data.
   - Pine source also has an EPS / free-cash-flow override at `GMI`:396-406 that cannot apply to XAUUSD.

### A6. `macro_shift` and A7. `macro_shift_bars_4h`

1. Carrier: `macro_aether.macro_shift` (string `reversal_due`, `stagnant`, `accelerating_dollar_up`, `accelerating_dollar_down`, `neutral`) and `macro_aether.macro_shift_bars_4h` (integer or null).
2. JS: `macroKinematics` at `ma.mjs`:71-78, `macroShift` at `ma.mjs`:87-94 (`bars_4h: Math.ceil(Math.abs(t / w))`), averaging at `ma.mjs`:226-228.
3. Pine: `lib.macro_kinematics` at `LIB`:1000-1006; `GMI`:259-262 (requested on "240" for `TVC:DXY` and `CRYPTOCAP:USDT`, then `avg_m_theta = (nz(dxy_theta) + nz(usdt_theta)) / 2`, same for omega); state logic at `GMI`:264-284.
   Formula, on 4H closes `x`: `r = ROC_14(x)`; `slope` = `linreg(r,14,0) - linreg(r,14,1)` = the slope per bar of the 14-bar least-squares line through `r`; `angle = atan(10 * slope) * 180/pi` (degrees); `theta = EMA_3(angle)`; `omega = EMA_3(angle_t - angle_{t-1})`. Averaged over the two symbols (missing = 0).
   States: `sign(theta) != sign(omega) and omega != 0` -> `est_macro_bars = |theta / omega|`, shown as `ceil(...) + " BARS (4H)"`; `omega == 0` -> "STAGNANT"; both positive -> "ACCELERATING" (red); both negative -> "ACCELERATING" (green); else "NEUTRAL". The "neutral" branch is logically unreachable (theta = 0 with omega != 0 already satisfies the first test).
4. Range: `theta` in (-90, 90) degrees; `omega` in degrees per 4H bar; bars is a positive integer. No threshold in the reading (`hr.mjs`:264-267: "a macro reversal is projected in about N four-hour bars", "stagnant", "accelerating up, against gold", "accelerating down, in favour of gold"). GMI uses `est_macro_bars <= 5` only for a displayed sizing modifier (`GMI`:1395-1406).
5. Standard term: slope of the linear regression of the 14-bar rate of change (momentum acceleration) and a linear time-to-zero extrapolation of that slope. Proposed display names: **Dollar momentum trend** for the state and **Bars to momentum-slope zero (4H)** for the count.
6. Misleading:
   - "Macro shift" / "macro reversal projected" describes an extrapolation of the *slope of the ROC* to zero. A zero slope is a peak or trough of momentum of the DXY / USDT-cap average, not a reversal of the dollar's price and not a reversal of gold.
   - "Kinematics", "theta", "omega" are physics words for a regression slope passed through an arctangent with an arbitrary gain of 10; the angle has no geometric meaning because the axes have different units.
   - The linear extrapolation `|theta/omega|` uses two EMA(3) values, so it is very sensitive to one bar of noise when `omega` is small.
   - The DXY and USDT angles are averaged although the series have unrelated scales of ROC.

### A8. `asset_gravity` and A9. `oil_rsi` (with `asset_gravity_vec`)

1. Carrier: `macro_aether.asset_gravity` (string `bias_price_down`, `bias_price_up`, `neutral`), `macro_aether.oil_rsi` (number), `macro_aether.asset_gravity_vec` (number).
2. JS: `ma.mjs`:231-233 (`TVC:USOIL` at the chart timeframe, `rsi(oil, 14)`, `grav = (rsiOil - 50) / 50`), RSI with Wilder smoothing at `ma.mjs`:45-68, states at `ma.mjs`:238-257.
3. Pine: `GMI`:408-414 `rsi_oil = request.security("TVC:USOIL", timeframe.period, ta.rsi(close,14))`, `grav_vec = (rsi_oil - 50) / 50`, `> 0.15` -> "BIAS PRICE DOWN (BEAR)", `< -0.15` -> "BIAS PRICE UP (BULL)", else neutral.
   Formula: `g = (RSI_14(WTI) - 50) / 50`.
4. Range: RSI 0..100; `g` in [-1, 1]. Thresholds +/-0.15, i.e. RSI above 57.5 or below 42.5. Reading at `hr.mjs`:268.
5. Standard term: centred RSI(14) of WTI crude oil. Proposed display names: **WTI RSI(14)** and **WTI momentum bias (inverse)**.
6. Misleading:
   - "Asset gravity" is not a gravity or correlation model. It is one oil RSI with a hard-coded inverse mapping to gold (oil strong = gold down). No correlation is estimated anywhere in the code.
   - The Pine comment says "WTI oil H1 RSI"; the code uses `timeframe.period` (the chart timeframe). The same comment states it is a monitoring proxy that does not feed the BUY/SELL logic.
   - The library's own `asset_gravity` (`LIB`:285-288, `0.618 * psi(rsi_a) + 0.382 * psi(rsi_b)`) is a different quantity and is not what GMI uses here. The Mizan probe has yet another `gravity` (oil and DXY blend, `probe.mjs`:402).

### A10. `consolidation_gravity` and `consolidation_gravity_pct`

1. Carrier: `macro_aether.consolidation_gravity_pct` (number, 2 decimals) and `macro_aether.consolidation_gravity` (string `bullish_pull`, `bearish_pull`, `balanced`).
2. JS: `consolidationGravity` at `ma.mjs`:97-132, called at `ma.mjs`:206; states at `ma.mjs`:238-257.
3. Pine: `lib.tdm_profile` at `LIB`:757-847, gravity part at `LIB`:818-830 and 845-846; called at `GMI`:620 with `vp_lookback = 300`, `vp_rows = 40` (`GMI`:88-89); state at `GMI`:622; HUD row "CONSOL. GRAVITY" at `GMI`:2341-2343.
   Formula: over the last 300 bars build a 40-row volume profile between the lowest low and highest high. Each bar's volume goes 25 % to the row of its low, 50 % to the row of its HLC3 and 25 % to the row of its high (all of it to one row when the three coincide) (`LIB`:764-775). Smooth the rows with the kernel [1, 2, 3, 2, 1] / 9 (`LIB`:778-785). For rows 1..38 (the two edge rows are skipped) with centre price `c_i` and smoothed volume `v_i`: `d_i = max(|close - c_i| / ATR_14, 0.1)`, `pull_i = v_i / d_i^2`; `up` = sum of pulls of rows above the close, `down` = sum below; result `100 * (up - down) / (up + down)`.
4. Range: -100..+100 (percent of total weighted volume). Thresholds: > 5 "BULLISH PULL", < -5 "BEARISH PULL" (`GMI`:622; `ma.mjs`:238-257). Reading: "The volume profile pulls upward / downward / evenly (x%)" (`hr.mjs`:269).
5. Standard term: inverse-square distance-weighted volume-profile imbalance above versus below price. Proposed display name: **Volume profile skew (distance-weighted)**.
6. Misleading:
   - Nothing measures consolidation. The quantity is defined in trends and ranges alike.
   - The HUD tooltip says it is the pull toward the profile's point of control (`GMI`:2341-2343). The point of control is not an input; all rows are summed.
   - With a floor of 0.1 ATR and an inverse-square law, the rows within a fraction of an ATR of price dominate; a row 3 ATR away weighs 1/900 of an equal-volume row at the 0.1 ATR floor. It is mostly a statement about where volume sits immediately above or below the current close.
   - "Pull" asserts that volume attracts price. That is an assumption, not something the code tests.

### A11. `kinetic_spread` and `kinetic_spread_pct`

1. Carrier: `macro_aether.kinetic_spread` (price units, 3 decimals) and `macro_aether.kinetic_spread_pct` (percent).
2. JS: `ma.mjs`:201-204 (`kwwCalc(close, 50)`, bands at mean +/- 1.618 sigma, width), percent at `ma.mjs`:238-257 (width / lower band * 100).
3. Pine: `GMI`:446-450 `[ma_kww, sigma_kww] = lib.kww_calc(close, 50)`, `kww_upper = ma + 1.618 * sigma`, `kww_lower = ma - 1.618 * sigma`, `kww_width = kww_upper - kww_lower`, `kww_width_pct = kww_lower > 0 ? kww_width / kww_lower * 100 : 0`. HUD row "Z3 KINETIC SPREAD" at `GMI`:2347-2350.
   Formula: `width = 3.236 * s_kww(50)`; `pct = 100 * width / (m - 1.618 s)`.
4. Range: price units, >= 0; percent >= 0. No threshold. Reading: "The kinetic band is X wide, Y% of price" (`hr.mjs`:270).
5. Standard term: band width (the Bollinger band-width idea on a weighted mean and deviation). Proposed display names: **Volatility band width (+/-1.618 sigma, 50 bars)** and **Band width %**.
6. Misleading:
   - Nothing is kinetic; it is a dispersion (volatility) measure. "Z3" is not defined in the source.
   - The percent is relative to the **lower band**, not to price or to the mean as the standard band-width does; the reading's "% of price" is therefore inexact.

### A12. `q_gravity` and `q_gravity_pct`

1. Carrier: `macro_aether.q_gravity_pct` (number) and `macro_aether.q_gravity` (string `pull_up`, `pull_down`, `balanced`); also `open_fvg_targets_bull` / `open_fvg_targets_bear` (flattened at `hs.mjs`:100-109).
2. JS: `fvgReservoir` at `ma.mjs`:135-185; targets and masses `ma.mjs`:143-153; fill and decay `ma.mjs`:155-162; q-gravity `ma.mjs`:166-171 (`rawG = ((fUp - fDn) / tot) * 0.618`); EMA(5) at `ma.mjs`:178-182; output at `ma.mjs`:238-257 (`q_gravity_pct = g * 100`).
3. Pine: target bookkeeping at `GMI`:518-557, fill and decay at `GMI`:559-604, call `GMI`:612 `[q_up, q_dn, q_net, q_up_pct, q_dn_pct, g_scale] = lib.q_gravity(s_tgt, s_mass, b_tgt, b_mass, atr_val)`; `lib.q_gravity` at `LIB`:220-243; mass functions `LIB`:206-210; HUD row "Q-GRAVITY PULL" at `GMI`:2371-2374.
   Formula:
   - Fair value gap detection on bar t: bullish when `low_t > high_{t-2}` with `close_{t-1} > open_{t-1}`; bearish mirrored (`LIB`:201-204). Kept only when relative volume `a = volume_{t-1} / max(SMA_20(volume), 0.0001) >= 0.8` (`GMI`:525).
   - Target of a bullish gap = `high_{t-2}` (the gap's lower edge); target of a bearish gap = `low_{t-2}`. Mass `M = a * (gap size) / max(ATR_14, 0.0001) * 1.0` (`LIB`:206-210). At most 20 per side (oldest dropped).
   - Each bar: a bullish target is filled when `low <= target`, a bearish one when `high >= target`; an unfilled mass is multiplied by 0.995 and removed below 0.05 (`GMI`:559-604).
   - `F_up = sum over bearish targets above close of M / max((target - close)/ATR, 0.1)^2`; `F_dn = sum over bullish targets below close of M / max((close - target)/ATR, 0.1)^2`; `q_net = (F_up - F_dn) / (F_up + F_dn)`; `g_scale = EMA_5(0.618 * q_net)`.
4. Range: `g_scale` in [-0.618, 0.618]; the field is `g_scale * 100`, so about -61.8..+61.8 and labelled "%". Thresholds on `g_scale`: > 0.1 "PULL UP", < -0.1 "PULL DOWN" (`GMI`:2371-2374; `ma.mjs`:238-257). Reading: "Unfilled fair value gaps pull price up / down / both ways evenly (x%)" (`hr.mjs`:271).
5. Standard term: net distance-weighted imbalance of unfilled fair value gaps above versus below price. Proposed display name: **Unfilled FVG imbalance (distance-weighted)**.
6. Misleading:
   - "Q" and "gravity" have no defined meaning in the source. It is a normalised difference of two weighted sums.
   - The "%" is the normalised imbalance scaled by 0.618, so the maximum is 61.8, not 100.
   - The library separately returns `q_up_pct` / `q_dn_pct` (true shares, 0..100); the agent does not carry those, it carries the 0.618-scaled smoothed net.

### A13. `smri` and `smr_phase`

1. Carrier: `macro_aether.smri` (number, 1 decimal) and `macro_aether.smr_phase` (string `mark_up`, `mark_down`, `equilibrium`).
2. JS: `fvgReservoir` at `ma.mjs`:135-185: reservoir `ma.mjs`:163 (`res = res * 0.995 + cIn - cOut`), 500-bar min-max `ma.mjs`:173-178, EMA(3) `ma.mjs`:178-182; phase at `ma.mjs`:238-257. Path dependent: replayed over the 1000-bar window (`ma.mjs`:23-31).
3. Pine: `GMI`:559-610: when a bullish target is filled (`low <= target`) its mass is added to `c_in`; when a bearish target is filled (`high >= target`) its mass is added to `c_out`; `raw_reservoir := nz(raw_reservoir[1]) * 0.995 + c_in - c_out` (`GMI`:606); `res_max / res_min = highest / lowest(raw_reservoir, 500)` (`GMI`:607-608); `smri = (max - min) == 0 ? 50 : (res - min) / max(max - min, 0.0001) * 100` (`GMI`:609); `smri := nz(ta.ema(smri, 3), smri)` (`GMI`:610). The library's `smri_calc` (`LIB`:187-195) is the same recursion; GMI inlines it. HUD row "MACRO SMR (SMRI)" at `GMI`:2377-2380.
   Formula: `R_t = 0.995 R_{t-1} + (mass of bullish gaps filled on bar t) - (mass of bearish gaps filled on bar t)`; `SMRI = EMA_3(100 * (R_t - min_500 R) / (max_500 R - min_500 R))`.
4. Range: 0..100. Thresholds: >= 85 "MARK-UP", <= 15 "MARK-DOWN", else "EQUILIBRIUM" (`GMI`:2377-2380; `ma.mjs`:238-257). Reading: "The smart-money reservoir index is X%, a mark-up phase / a mark-down phase / equilibrium" (`hr.mjs`:272).
5. Standard term: a 500-bar min-max normalised (stochastic-style) leaky cumulative sum of filled fair-value-gap size weighted by relative volume. Proposed display name: **Filled-FVG flow index (500-bar range position)**.
6. Misleading:
   - No smart-money, institutional or order-flow data is used. The inputs are chart bars and chart volume. The expansion of "SMR" / "SMRI" is not written anywhere in the Pine source; "smart-money reservoir index" is the reading's wording (`hr.mjs`:272).
   - "MACRO" in the HUD label: it runs on the chart timeframe, on the chart symbol.
   - The sign convention is the opposite of what the phase names suggest at first sight: the index rises when price trades *down* through bullish gaps (a bullish target is the gap's lower edge and is filled by `low <= target`), and falls when price trades up through bearish gaps. Calling a high value "mark-up" is a mean-reversion interpretation that the code does not validate.
   - The value is a position inside its own 500-bar range, so it always visits both extremes by construction and says nothing about absolute size.
   - The Mizan probe carries a second, different `smri` (15m only, different volume average and ATR, `probe.mjs`:194-275). Two fields with one name can disagree.

### A14. Summary of the reading's thresholds for this agent

| Field | Threshold in the reading (`hr.mjs`:255-273) | Threshold in Pine HUD |
|---|---|---|
| `alignment_code` | exact codes 1 / -1 / 2 / 0 | same (`R38`:152-153) |
| `global_hurst` | > 0.5 persistent | > 0.65 green, < 0.5 red (`GMI`:2328-2330) |
| `weighted_global_z` | none | +/-1.618 (`GMI`:2334-2337) |
| `macro_cycle` | state only | `macro_pen == 1.0` (`GMI`:392) |
| `asset_gravity` | state only | +/-0.15 on `(RSI-50)/50` (`GMI`:408-414) |
| `consolidation_gravity` | state only | +/-5 (`GMI`:622) |
| `q_gravity` | state only | +/-0.1 on `g_scale` (`GMI`:2371-2374) |
| `smr_phase` | state only | 85 / 15 (`GMI`:2377-2380) |

`hr.mjs`:15-16: the agents receive these sentences, never the raw codes.

---

## PART B. The Mizan library, the Mizan probe and the witness quantities

Roster entry of the library: `src/indicator-manifests.mjs`:36, `id: "mizan"`, `kind: "library"`, `name: "CryptophysMizanLib"`, `reference: "pine_ssot"`, `identity: "mizan"`.

### B1. Every export of `CryptophysMizanLib` (`LIB`, 1189 lines) and its JS port

"JS port" gives the local implementation that was found. "none found" means a search by name found no port; it does not prove that none exists under another name.

#### B1.1 Constants and weights

| Export | `LIB` line | Value | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `TAU()` | 24 | 14.0 | `mizan.mjs`:6-8; `probe.mjs`:9-13 | time constant of the stretched-exponential weights. "Weight time constant (bars)" | no |
| `BETA()` | 25 | 1/sqrt(3) = 0.57735 | same | stretching exponent of the KWW kernel. "Stretch exponent" | no |
| `H_QURAN()` | 26 | 2 - 2/sqrt(3) = 0.845299 | `probe.mjs`:9-13 | centre of the Gaussian regime score. "Target Hurst (regime score centre)" | Yes. The section is titled "QURANIC MATHEMATICAL CONSTANTS" (`LIB`:~20-27); the value is an arithmetic constant with no derivation in the repo. |
| `PHI()` | 27 | (1 + sqrt(5))/2 = 1.618034 | none found by name (the literal 1.618 / 0.618 is used inline) | golden ratio | no |
| `W_5M()`, `W_15M()`, `W_1H()`, `W_4H()` | 33-36 | 0.4018, 0.3313, 0.2001, 0.0652 | `probe.mjs`:9-13 | fixed timeframe weights. "MTF weights" | Yes. They sum to 0.9984, not 1; the lowest timeframe weighs most (40 %); their origin is not documented in the repo (section 9). |

#### B1.2 Statistics core (sections 2-6 of the library)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `kww_calc(src, len)` | 42-58 | weighted mean and weighted population standard deviation with `w_i = exp(-(i/14)^0.57735)` | `mizan.mjs`:11-28; `core.mjs`:47-68 | stretched-exponential weighted moving average and standard deviation. "Weighted mean / sigma (stretched-exp)" | Name is only an acronym (Kohlrausch-Williams-Watts); not wrong |
| `kww_zscore(src, len)` | 60-62 | `(src - m) / max(s, 0.0001)` | same | z-score against the weighted mean. "Z-score (weighted)" | no |
| `hurst_rs(src, len)` | 64-86 | single-window `ln(R/S)/ln(len)` on log returns, clamped to [0,1] | `mizan.mjs`:31-51; `core.mjs`:76-96 | rescaled-range statistic expressed as a one-window Hurst estimate. "R/S Hurst estimate (single window)" | Partly: not the regression-based Hurst exponent; biased above 0.5 on a random walk (section 10) |
| `entropy_calc(src, len)` | 88-101 | 0 if len < 10; `c_i = abs(src_i - src_{i-1}) / src_{i-1}` for i = 1..len-1; 0 if fewer than 5; `min(1, sqrt(var(c)) / (mean(c) + 0.0001))` with population variance | `mizan.mjs`:54-68 | coefficient of variation of absolute returns, capped at 1. "Dispersion of absolute returns (CV)" | **Yes.** It is not an entropy (no probability distribution, no logarithm). The `+ 0.0001` in the denominator is material when the mean absolute return is of the order 0.001, so the value depends on the timeframe's volatility scale (section 10). |
| `phi_wave_calc(src, len)` | 103-112 | for period = 7, 12, ..., 52 (step 5) with period <= len: `sum_{i<period} (src_i - src_0) * cos(2 pi i / period) / period`, added over periods; divided by `max(stdev(src, len), 0.0001)`; clamped to [-1, 1] | `probe.mjs`:20-40 | sum of cosine-transform components of the price path over several periods. "Multi-period cosine oscillator" | Yes: "phi" suggests the golden ratio or a phase; neither is involved. Internally named `dft_sum` but it is not a discrete Fourier transform (cosine term only, summed across periods without magnitudes). |
| `regime_score_calc(h)` | 114-115 | `exp(-(h - 0.845299)^2 / (2 * 0.30^2))` | `probe.mjs`:42-45 | Gaussian kernel of the Hurst estimate around 0.845. "Trend-regime score" | Yes: 0.5 is reached at h = 0.492, so a random-walk Hurst of about 0.52 already scores about 0.55 ("regime >= 0.5" is nearly always true). |
| `oracle_signals(phi, z, regime)` | 121-132 | `trend_buy = phi >= 0.35 and regime >= 0.5`; `trend_sell = phi <= -0.35 and regime >= 0.5`; `rev_buy = z <= -1.5 and phi > -0.2`; `rev_sell = z >= 1.5 and phi < 0.2`; trend_sell cancelled if `z <= -0.618`, trend_buy cancelled if `z >= 0.618`; returns `[trend_buy or rev_buy, trend_sell or rev_sell]` | `probe.mjs`:47-56 | rule-based entry signal (momentum plus z-score mean reversion). "Rule signal (trend / reversion)" | Yes: "oracle" implies foresight; it is four threshold rules. |
| `mtf_hurst_score(h5, h15, h1h, h4h)` | 138-139 | `h5*0.4018 + nz(h15,0.5)*0.3313 + nz(h1h,0.5)*0.2001 + nz(h4h,0.5)*0.0652` | inline `probe.mjs`:379 | weighted average Hurst. "MTF Hurst (probe weights)" | Different weights and timeframes from GMI's `global_h` (A4): two "MTF Hurst" values exist. |
| `mtf_zscore(...)` | 141-142 | same weights on z (missing = 0) | inline `probe.mjs`:380 | "MTF z-score (probe weights)" | Different from A1 (weights, timeframes). |
| `phi_confluence_tensor(entropy, z, h, regime)` | 144-148 | `dim = exp(-entropy) * (abs(z) > 1 ? 1 : 0.5)`; `true_phi = dim * h * regime`; `normalized = true_phi^(1/3)` | inline `probe.mjs`:381-383 | cube root of a product of three scores. "Composite confidence score" | **Yes.** It is a scalar, not a tensor, and not related to phi. |
| `spacetime_warp(ma, sigma)` | 154-158 | `bw = 2 sigma / max(ma, 0.0001)`; `bw / SMA_100(bw)`; clamped to [0.5, 1.618] | `mizan.mjs`:71-75 | relative band width against its 100-bar average. "Relative band width ratio" | Yes (physics wording for a volatility ratio). |
| `fib_price(fib, swc, hi, lo, direction)` | 160-163 | `warped = 0.5 + (fib - 0.5) * swc`; direction 2: `lo + (hi - lo) * warped`, else `hi - (hi - lo) * warped` | none found | Fibonacci retracement level scaled around 0.5 by the band-width ratio. "Volatility-scaled retracement level" | no |
| `camarilla_levels(h, l, c)` | 169-176 | pivot and H3 / H4 / L3 / L4 with the 1.1/4 and 1.1/2 multipliers of the range | none found | Camarilla pivots (standard) | no |
| `risk_score_calc(entropy, z, regime)` | 182-185 | `0.4 * entropy + 0.4 * min(abs(z)/1.618, 1) + 0.2 * (1 - regime)` | inline `probe.mjs`:386 | fixed-weight composite. "Composite risk score" | Mild: not a risk measure in the variance / VaR sense. |

#### B1.3 FVG, "reservoir", "gravity" (sections 8-10, 12)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `smri_calc(inflow, outflow, decay)` | 187-195 | `R = R[1] * decay + inflow - outflow`; 500-bar min-max to 0..100 (50 when flat); EMA(3) | `probe.mjs`:194-275; `ma.mjs`:163-182 | min-max normalised leaky integrator. "Flow index (500-bar range position)" | Yes, see A13. GMI does not call it (it inlines the same recursion). |
| `fvg_detect(...)` | 201-204 | bull: `low > high[2] and close[1] > open[1]`; bear: `high < low[2] and close[1] < open[1]` | `probe.mjs`:194-275; `ma.mjs`:144-145; `local-engines/producer/src/chart-plane.mjs`:81 | fair value gap (three-bar imbalance), standard ICT term | no |
| `fvg_mass_bull` / `fvg_mass_bear` | 206-210 | `vol_anom * (gap_top - gap_bot) / max(atr, 0.0001) * temporal_mult` | same | gap size in ATR times relative volume. "FVG weight" | "mass" is a metaphor |
| `vol_anomaly(vol, len)` | 212-214 | `vol[1] / max(SMA(vol, len)[1], 0.0001)` | `src/prophet-r37-oscillator.mjs`:78; `probe.mjs`:194-275 | relative volume (RVOL) of the previous bar. "Relative volume" | Mild: "anomaly" is just a ratio. GMI's inline variant divides by the current bar's SMA (`GMI`:157, 525), the probe by the previous bar's: not identical. |
| `q_gravity(s_tgt, s_mass, b_tgt, b_mass, atr)` | 220-243 | see A12; returns `[F_up, F_dn, q_net, q_up_pct, q_dn_pct, EMA_5(0.618 q_net)]` | `probe.mjs`:194-275; `ma.mjs`:166-171 | distance-weighted unfilled-gap imbalance | Yes, see A12 |
| `asset_gravity(rsi_a, rsi_b)` | 285-288 | `0.618 * (rsi_a - 50)/50 + 0.382 * (rsi_b - 50)/50` (parameters are named for BTC and ETH) | inline `probe.mjs`:402 (called with WTI and DXY) | weighted centred RSI of two other assets. "Cross-asset RSI blend" | Yes: no correlation or "gravity"; GMI's HUD field of the same name is a different formula (A8). |

#### B1.4 "Psi engine", liquidity, confidence (sections 11, 13-14)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `psi_field(rsi)` | 249-250 | `(nz(rsi, 50) - 50) / 50` | `probe.mjs`:78 | centred RSI in [-1, 1]. "Centred RSI" | Yes (a "field" that is a rescaled RSI) |
| `gamma_dilation(psi, psi_prev)` | 252-254 | `v = min(abs(psi - psi_prev), 0.99)`; `1 / max(sqrt(1 - v^2), 0.001)` | `probe.mjs`:80-83 | a convex gain on the one-bar RSI change. "RSI-change gain" | **Yes.** It borrows the Lorentz factor form; there is no relativistic quantity. Range 1..7.09. |
| `efficiency_ratio(src, len)` | 256-259 | Kaufman efficiency ratio: `abs(src - src[len]) / sum(abs(change))` | `probe.mjs`:58-76; `src/prophet-r37-oscillator.mjs`:108 | Kaufman efficiency ratio (standard) | no |
| `psi_adaptive(psi_f, psi_m, psi_s, psi_d, gammas, er)` | 261-275 | weights proportional to `abs(psi_f) * eff`, `abs(psi_m) * 1`, `abs(psi_s) * (1 - er)`, `abs(psi_d) * 0.5 * (1 - er)` (efficiency floors 0.1), normalised; `sum(psi * gamma * w)` clamped to [-1, 1] | `probe.mjs`:85-96 | adaptive blend of centred RSIs of four lengths / timeframes. "Adaptive RSI composite" | Yes (naming only) |
| `rho_phase(psi_f, psi_m, psi_s)` | 277-279 | `clamp(1 - mean pairwise abs difference)` | `probe.mjs`:98-101 | agreement of three RSIs. "RSI agreement" | Yes: not a phase, not a correlation (rho) |
| `entropy_tensor_calc(spread, liq)` | 294-296 | `0.75 * spread + 0.25 * abs(liq - 0.5)`, where the probe passes spread = mean pairwise abs RSI difference | inline `probe.mjs`:405 | RSI disagreement plus liquidity deviation. "RSI dispersion score" | **Yes**: neither entropy nor a tensor. It equals `0.75 * (1 - rho_phase) + ...`, so it is the complement of the "agreement" above. |
| `vol_anomaly_tensor(vol, len)` | 298-301 | `max(1, ln(vol / SMA + 1))` | `probe.mjs`:112-120 | log relative volume, floored at 1. "Log relative volume" | Yes: scalar, and floored at 1 so it only departs from 1 when volume exceeds 1.72 times its average. |
| `mml_liquidity(vol, price, len)` | 303-306 | `min(turnover / SMA(turnover), 2) / 2`, turnover = volume * price | `probe.mjs`:103-110 | relative turnover, scaled to [0, 1]. "Relative turnover" | Yes: on XAUUSD the "volume" is tick volume, so this is tick activity, not liquidity. The expansion of "MML" is not in the source. |
| `noise_level(er, ent_dyn)` | 308-310 | `clamp(0.6 * (1 - ER) + 0.4 * ent_dyn)` | inline `probe.mjs`:407 | "Noise score (1 - efficiency ratio blend)" | no |
| `confidence_matrix(rho, ent, psi_ad, mml)` | 316-318 | `clamp(0.3 rho + 0.3 (1 - ent) + 0.2 abs(psi_ad) + 0.2 mml)` | inline `probe.mjs`:408 | fixed-weight composite score. "Composite signal quality score" | **Yes**: a scalar, not a matrix; not a statistical confidence. `rho` and `1 - ent` are nearly the same quantity, so 0.6 of the weight is RSI agreement. |
| `zone_metric(...)` | 320-321 | alias of `confidence_matrix` | same | same | same |
| `zone_index(conf)` | 323-324 | bins at 0.15 / 0.30 / 0.50 / 0.70 / 0.85 -> 0..5 | inline `probe.mjs`:409 | quantisation of the score. "Signal quality tier (0-5)" | no |

#### B1.5 Structure, extremes, guards, projection (sections 15-19)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `bos_detect(len)` | 330-333 | `close > highest(high, len)[1]` -> 2; `close < lowest(low, len)[1]` -> -2; else 0 | `probe.mjs`:122-127 | Donchian channel breakout on close. "Range breakout (close)" | Mild: "break of structure" normally refers to swing points, not an N-bar channel. |
| `sweep_detect(...)` | 335-344 | -1 when `high > highest(high, len)[1]`, `close < highest(high, len)[1]` and the upper wick exceeds 0.30 ATR; +1 mirrored on the low side; else 0 | `probe.mjs`:129-138 | liquidity sweep / failed breakout | no |
| `extremes_52w()` | 350-353 | bars back to the lowest low and highest high of the last **365 bars** | `probe.mjs`:140-160 | N-bar high / low | **Yes.** 365 chart bars is 52 weeks only on a daily chart with 7-day sessions; on 15m it is under 4 days. |
| `macro_trendline_y(...)` | 355-356 | `y1 + slope * (time - t1)`, na when the slope is na | inline `probe.mjs`:412-427 | trendline extrapolation | "macro" only by name |
| `safe_mode(ent_dyn, delta_phi, rho, conf, noise)` | 362-367 | `ent_dyn > 0.92 or (delta_phi > 0.08 and rho < 0.50) or conf < 0.50 or noise > 0.85` | `probe.mjs`:282-284 | quality gate | **Yes.** In `sniper_override` the flag only switches the z-score override off; it does not reduce or zero the score. |
| `gravity_veto(q_dn_pct, q_up_pct)` | 369-372 | `veto_buy = q_dn_pct >= 90`; `veto_sell = q_up_pct >= 90` | inline `probe.mjs`:488-489 | one-sided gap-imbalance flag | **Yes.** It vetoes nothing: it only prevents the override from raising (or lowering) the score. |
| `sniper_override(net, z, veto_buy, veto_sell, safe)` | 374-391 | when not in safe mode: `z <= -1.618` and no buy veto -> `max(net, 0.60)`; `z <= -1.0` -> `max(net, 0.30)`; `z <= -0.618` -> `max(net, 0.15)` if `net > -0.50`; mirrored: `z >= 1.618` -> `min(net, -0.60)`; `z >= 1.0` -> `min(net, -0.30)`; `z >= 0.618` -> `min(net, -0.15)` if `net < 0.50` | `probe.mjs`:286-297 | z-score mean-reversion floor / cap on the score. "Mean-reversion override" | Yes (naming). It is the dominant rule of the final score: any 50-bar z beyond +/-0.618 forces the sign against the deviation unless the score is strongly the other way. |
| `div_bonus(bars_since_bull, bars_since_bear)` | 397-403 | `<= 10` bars since a bullish divergence -> +0.40; else `<= 10` since a bearish one -> -0.40; else 0 | inline `probe.mjs`:436-450 | divergence bonus | no |
| `project_tp(...)` | 409-416 | `state_range = max(res - sup, ATR) * max(markov, 0.5)`; `base = res + state_range`; `close + max(base - close, mintick) * (1 + 0.05 (1 - ent_dyn))` | inline `probe.mjs`:459-471 | projected target (long side only) | no |
| `project_sl(...)` | 418-422 | `close - max(close - sup, mintick) * (1 - 0.03 ent_dyn)` | same | projected stop | no |
| `state_energy(psi_ad, rho, mml, ent_dyn, gamma_res)` | 424-427 | `energy = abs(psi_ad) * rho * mml / max(ent_dyn, 0.05)`; `dyn_range = ATR_14 * energy * (1 + gamma_res)` | inline `probe.mjs`:459-460 | product of momentum, agreement and relative turnover over dispersion. "Signal strength score" | Yes: unbounded above (denominator floor 0.05), no energy unit. |

#### B1.6 Decision arithmetic (sections 20-23)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `macro_penalty(dxy_up, usdt_up)` | 433-435 | 1.0 when neither rises, 0.5 when both rise, else 0.8 | `ma.mjs`:81-84; `probe.mjs`:454 | discrete multiplier from two momentum signs. "Dollar-momentum multiplier" | Yes: it scales long and short scores alike (it multiplies `prior_edge` whatever its sign), so it is a size damper, not a directional macro input. |
| `bayesian_net_tick(prior_edge, markov, macro_pen, reward, break_bias, grav, poc, fvg, sing, smr, div)` | 437-441 | `prior_edge * (max(markov, 0.1) / 0.50) * macro_pen * reward + break_bias + grav + poc + fvg + sing + smr + div` | `probe.mjs`:277-280 | linear score: a scaled core plus additive adjustments. "Composite signal score" | **Yes.** There is no Bayesian network, no prior / likelihood / posterior and no probabilities; the output is not bounded to [-1, 1]. |
| `action_label(net)` | 443-449 | > 0.50 "BUY (Premium Disc.)", > 0.25 "BUY (Entry)", > 0.10 "BUY (Open)", < -0.50 "SELL (Max)", < -0.25 "SELL (Exit)", < -0.10 "SELL (Open)", else "HOLD / OBSERVE" | code only: `probe.mjs`:299-302 `actionCodeFromNet` | score tiers | Labels mix position verbs ("Exit", "Open") with a direction score |
| `trap_detect(fvg_state, status, smri)` | 455-458 | bull trap: state 1, "ACTIVE", `smri <= 20`; bear trap: state -1, "ACTIVE", `smri >= 80` | inline `probe.mjs`:430-432 | rule flag | no |
| `markov_win_rate(is_bull, is_bear, ema_len)` | 464-475 | `bull_win = is_bull[10] and close > close[10] ? 1 : 0`, `ema_bull = EMA(bull_win, ema_len)` over **all** bars; the stored value is refreshed only on bars where `is_bull[10]`; initial 0.50; bear mirrored | `probe.mjs`:162-173 | exponentially smoothed frequency of "signal 10 bars ago and price higher now". "10-bar signal hit frequency (EMA)" | **Yes.** No Markov chain (no states, no transition matrix). It is not a win rate either: bars without a signal enter the EMA as 0, so the value is roughly (signal frequency x hit rate) and sits far below 0.5 for a rare signal. Used as `max(m, 0.1) / 0.5`, it then scales the score down. |
| `f_cycle(close, high, low, p)` | 481-485 | `(close - LL_p) / (HH_p - LL_p) - 0.5`, 0 when flat | `core.mjs`:109-114 | centred stochastic %K (or Williams %R), range [-0.5, 0.5]. "Centred stochastic" | Yes: not a cycle estimate |
| `f_vol_cycle(..., vol_anom)` | 487-492 | the same oscillator times relative volume | `src/prophet-r37-oscillator.mjs`:92 | volume-weighted centred stochastic | same |
| `calculate_prophet_tensor(raw, er, L)` | 495-505 | `fast = HMA(raw, L) * er + HMA(raw, 2L) * (1 - er)`; `slow` = the same with `round(2.2 L)` and twice that; `core = HMA(raw, round(1.5 L))` | `src/prophet-r37-oscillator.mjs`:127 | efficiency-ratio-blended Hull moving averages. "Adaptive Hull smoothing (fast / slow / core)" | Yes: three scalars, not a tensor |

#### B1.7 Helpers (sections 24-29)

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `get_jurik(length, phase, power, src)` | 511-523 | `beta = 0.45 (len-1) / (0.45 (len-1) + 2)`, `alpha = beta^power`, three-stage recursion with `phaseRatio = phase/100 + 1.5` (bounded 0.5..2.5) | `mizan.mjs`:92-106 | the public approximation of the Jurik moving average | Mild: it is the community approximation, not Jurik Research's algorithm |
| `get_cpr_levels(h, l, c)` | 525-529 | `P = (H+L+C)/3`, `BC = (H+L)/2`, `TC = 2P - BC`; returns `[P, max(BC,TC), min(BC,TC), H, L, C]` | `hs.mjs`:84-90 | central pivot range (standard) | no |
| `get_ltf_volume(open, close, vol)` | 531-534 | all volume to "buy" on an up bar, to "sell" on a down bar, split half on a doji | none found | candle-direction volume split | The intent (buy / sell volume) is an estimate, not aggressor volume |
| `get_tf_string(tf)` | 536-537 | label for a timeframe code | none found | n/a | no |
| `recent_pivots(high, low, left, right, time)` | 543-556 | last confirmed pivot low and pivot high and their times | `probe.mjs`:175-192 | swing pivots (fractal highs and lows) | no |
| `extremes_52w_advanced(high, low, time)` | 558-565 | price and time of the lowest low and highest high of the last 365 bars | `probe.mjs`:140-160 | N-bar extremes | Yes, as `extremes_52w` |
| `calculate_cone(mu, sigma, n, z, close)` | 571-575 | `mu_t = mu - sigma^2 / 2`; `p90 = close * exp(mu_t n + z sigma sqrt(n))`, `p10` with the minus sign | `local-engines/producer/src/chart-plane.mjs`:398-400 | lognormal (geometric Brownian motion) projection cone | Yes: outputs are named p90 / p10 but GMI calls it with z = 1.618 (`GMI`:2081), which is about the 94.7th / 5.3rd percentile under that model. |
| `camarilla_hl(h, l, c)` | 581-587 | `H4 = C + 1.1 R / 2`, `H3 = C + 1.1 R / 4`, `L3`, `L4` mirrored, `R = H - L`; returns `[H3, H4, L3, L4]` | none found | Camarilla pivots | no |
| `fabio_decision(...)` | 592-611 | setup flags with a tolerance of 2.5 ATR and a 3-bar fakeout memory: "M1" = New York pullback to a low-volume node, "M2" = London fakeout | `mizan.mjs`:178-187 | session pullback and false-breakout rules | A personal name as a function name; no standard term |
| `camarilla_full(...)` | 620-629 | Camarilla set with `H5 = H4 + 1.168 (H4 - H3)` and mirrored L5 | none found | Camarilla pivots, extended | no |

#### B1.8 Section 30, order blocks, footprint, "CSHI", volume profile, Prophet structure

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `ob_volume_pivot(vol, n)` | 638 | `ta.pivothigh(volume, n, n)` | `core.mjs` about 218-243 | local volume peak | no |
| `ob_direction_state(high, low, n, prior)` | 641-644 | 0 when `high[n] > highest(high, n)`, 1 when `low[n] < lowest(low, n)`, else the prior state | same | swing direction state | no |
| `ob_zone_bounds(...)` | 648-658 | zone from the pivot bar: supply = from the high down to `max(mid, high - cap)`; demand = from the low up to `min(mid, low + cap)`; `cap = ATR * max_span_atr` | same | order-block zone (ATR-capped) | no |
| `ob_high_volume(...)` | 660-665 | `volume[n] > SMA[n] * mult`, with `mult = max(1, base * (1 - 0.3 * noise))` when dynamic | same | relative-volume filter | no |
| `ob_progressive_update(...)` | 669-684 | a wick into the zone moves the consumed edge; remaining % of the initial span; invalid when consumed or broken (close only, or wick or close, with an ATR buffer) | `mizan.mjs`:190-203; `gmi-core.mjs`:260 | progressive zone mitigation | no |
| `ob_retest_count(...)` | 686-694 | number of touches in the lookback, at least 3 bars apart | `core.mjs` about 284-299 | retest count | no |
| `ob_rank_score(...)` | 696-704 | `25 * (1 - dist / (ATR * max_dist)) + 20 * (1 - age / max_age) + 15 * min(touches, 3)/3 + 15 * (1 - width_atr/3) + (fresh ? 10 : 4) + 5 + 5 + 5` for the three alignment flags; each term floored at 0; maximum 100 | same | additive zone ranking score (0-100) | no |
| `ob_entry_eligible(...)` | 706-708 | bias matches the zone, close beyond the reference (zone edge, or midpoint when inside is allowed), within `ATR * max_dist` of the zone | not located | entry filter | no |
| `ob_target_score(...)` | 710-714 | `20 * age term + 15 * retest term + 15 * width term + 25 * (1 - dist_atr / 6)` | `core.mjs`:313 | additive target ranking score (0-75) | no |
| `footprint_from_arrays(...)` | 717-737 | intrabar candle-direction volume estimate | `mizan.mjs`:164-175 | estimated volume delta | The library itself says "This is not true bid/ask aggressor delta" |
| `cshi_engine(...)` | 740-752 | `spread_toxicity = EMA_5(body / range)`; `velocity = EMA_5(abs(change in close) / ATR)`; `viability = 0.4 s + 0.4 v + 0.2 (1 - eff)`; `grid = percentrank(viability, 100)`; "muddy" = `entropy >= 0.80 and 45 <= grid <= 85`; "viable" = muddy or `50 <= grid <= 85` | `local-engines/producer/src/grid-bot.mjs`:28-40 | percentile rank of a bar-shape and speed composite. "Range-trading suitability rank" | Yes: "spread toxicity" is body / range of the candle, not a bid-ask spread or order-flow toxicity (VPIN). The expansion of "CSHI" is not in the source. |
| `tdm_profile(...)` | 757-847 | volume profile (A10): rows, [1,2,3,2,1]/9 smoothing, point of control, value area grown from the point of control until `total * (0.65 + 0.15 * entropy)` is reached (`LIB`:796), low-volume nodes (local minimum below 0.4 of the maximum), high-volume nodes (local maximum above 0.6 of the maximum), and the gravity sums | `mizan.mjs`:112-161 (levels only); `ma.mjs`:97-132 (gravity); `local-engines/producer/src/chart-plane.mjs`:159 | volume profile with POC / VAH / VAL / HVN / LVN | Partly: the value area is 65-80 % depending on "entropy", not the conventional 70 %; the volume is allocated to three rows per bar, not across the bar's range. The expansion of "TDM" is not in the source. |
| `prophet_volume_ratio(vol, n)` | 850-852 | `min(2, volume / SMA(volume, n)[1])`, 1 when undefined | `src/prophet-r37-oscillator.mjs`:69 | relative volume, capped at 2 | no |
| `prophet_structure_core(...)` | 856-971 | state machine on an oscillator: regular bearish divergence (higher price pivot high, lower positive oscillator pivot high) and bullish mirror; then a close beyond the pivot price is classed by wick rejection and relative volume as subtype 1 bull trap, 2 true breakout, 3 bear trap, 4 true breakdown; state expiry after `state_max_age` | `src/prophet-r37-oscillator.mjs`:184-212 | divergence and breakout / false-breakout classifier | no (the function name is product branding) |

#### B1.9 Section 31, shared macro / CPR / Camarilla / "GABFX"

| Export | `LIB` line | What it computes | JS port | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `camarilla_extended(h, l, c)` | 977-990 | from the previous bar: `H4 = C + 1.1 R / 2`, `H3 = C + 1.1 R / 4`, mirrored L3 / L4, `H5 = H4 + 1.168 (H4 - H3)`, `H6 = H5 + 1.168 (H5 - H4)`, mirrored | `hs.mjs`:65-73 | Camarilla pivots H3-H6 / L3-L6 | H5 / H6 use this library's own 1.168 extension, not the common Camarilla H5 = (H/L) x C |
| `daily_cpr_stats(h, l, c)` | 992-998 | previous bar's H, L, C and the 20-bar average of the previous CPR width `abs(TC - BC)` | `hs.mjs`:84-90 | central pivot range width average | no |
| `macro_kinematics(close)` | 1000-1006 | see A6 | `ma.mjs`:71-78 | regression slope of ROC(14) and its change | Yes, see A6 |
| `return_distribution(close, ma, sigma, entropy)` | 1008-1013 | simple return `r`; `base_mean = SMA_50(r)`; `adjusted_mean = base_mean + z * stdev_50(r) * 0.1` with `z = (close - ma) / sigma`; `adjusted_sigma = stdev_50(r) * (1 + entropy)` | `mizan.mjs`:78-89 | drift and volatility estimates with heuristic adjustments | Yes: the mean is pushed **in the direction of** the z-score (momentum), while the override elsewhere treats the same z as mean-reverting; sigma is inflated by up to 2x by the dispersion score. |
| `gabfx_update(...)` | 1015-1046 | levels from pivots: "QM sell" = previous pivot high after higher-high + higher-low and a close below the recent pivot low; "QM buy" mirrored; "RBS" = recent pivot high after a close above it; "SBR" = recent pivot low after a close below it; each cleared when price closes back through it; `in_*` flags within 1 ATR | `gmi-core.mjs` about 269-292; `local-engines/producer/src/chart-plane.mjs`:133 | Quasimodo levels and role-reversal levels (resistance-become-support, support-become-resistance) | no (trading-community names) |

#### B1.10 Section 32, session volume profile

| Export | `LIB` line | What it computes | JS port | Standard term |
|---|---|---|---|---|
| `ext_volume_overlap(...)` | 1052 | overlap length of two price intervals times volume / height | `local-engines/producer/src/chart-plane.mjs`:303-345 (`sessionProfile`) | proportional volume allocation |
| `ext_profile_add(...)` | 1055-1073 | allocates one intrabar's volume to rows: body weight 1, each wick weight 2 of the total "range" `2 top + 2 bottom + body`; wick volume split half up, half down; body volume to up or down by candle colour | same | up / down volume profile from intrabars |
| `ext_profile_calc(...)` | 1075-1086 | rebuilds the profile over stored intrabars | same | same |
| `ext_profile_poc(...)` | 1088-1101 | mid-price of the row with the largest up + down volume | same | point of control |
| `ext_profile_value_levels(...)` | 1103-1132 | value area low / high by alternately adding rows below and above the point of control until `va_width` % of the volume | same | value area (VAL / VAH) |
| `ext_session_key(...)` | 1134-1156 | integer key of the profile period (daily, weekly, monthly, quarterly, yearly, or a Tokyo / London / New York session window) | not located | session bucketing |
| `ext_update_intra(...)` | 1158-1189 | stores the intrabars of the active period and resets on a new key | not located | n/a |

### B2. The Mizan probe: the quantities that feed the witness

Engine: `probe.mjs` `computeMizanProbe` (319-529), 15m window of 1000 bars, pinned identity `probe_mizan`. Pine counterpart: `PROBE` (candidate, not in `pinescript/ssot/`). The witness reads two fields, `prior_edge` and `net_witness`.

| Field | JS (`probe.mjs`) | Pine (`PROBE`) | Formula | Range | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|---|
| `z` | 304-313 | 82-123 | KWW z-score of the 15m close, 50 bars | unbounded | 15m z-score | no |
| `hurst` | 304-313 | same | single-window R/S, **100** bars | [0,1] | 15m R/S Hurst estimate | GMI's field uses 50 bars (A4) |
| `mtf_h`, `mtf_z` | 379-380 | 90-91 | weights 0.4018 (5m), 0.3313 (15m), 0.2001 (1H), 0.0652 (higher timeframe, input default "240", `PROBE`:25) | | MTF Hurst / z (probe weights) | different from A1 / A4 |
| `phi_t` (`phi_tensor`) | 381-383 | 82-123 | `(exp(-entropy) * (abs(mtf_z) > 1 ? 1 : 0.5) * mtf_h * regime)^(1/3)` | [0, 1] | composite confidence score | Yes (B1.2) |
| `psi_ad` | 389-399 | same | adaptive blend of centred RSI 7 / 14 / 21 (15m) and RSI 14 (4H) | [-1, 1] | adaptive RSI composite | Yes (B1.4) |
| `oracle` (`oracle_side`) | 366-376, 455 | 88, 205-208 | `(buy ? 1 : 0) - (sell ? 1 : 0)` from `oracle_signals(phi_wave, z, regime)` | -1, 0, 1 | rule signal side | Yes (B1.2) |
| **`prior_edge`** | 456 | 207 | `clamp(0.5 * psi_ad + 0.5 * oracle_side * phi_tensor, -1, 1)` | [-1, 1] | momentum composite: half adaptive RSI, half rule signal scaled by the composite score. "Momentum composite" | **Yes.** It is not a prior probability and not an edge (expected return). |
| `markov` | 453, 457 | 202, 208 | `markov_win_rate` of the rule signal, EMA length 20; picks the bull value when `prior_edge > 0`, the bear value when < 0, else 0.5 | [0, 1] | signal hit frequency | Yes (B1.6) |
| `macro` (`macro_pen`) | 454 | 205 | `macro_penalty(roc_dxy > 0, roc_usdt > 0)`; in the Pine probe the ROC is taken inside the 4H request (`ta.roc(close, roc_len)[1]`, `PROBE`:44-76), i.e. a true 14 x 4H lookback, unlike GMI's HUD value (A5) | 1.0 / 0.8 / 0.5 | dollar-momentum multiplier | two different "macro" values exist |
| `energy`, `reward` | 460, 475 | 211-215, 220 | `energy = abs(psi_ad) * rho * mml / max(ent_dyn, 0.05)`; `reward_mult = 0.5 + min(energy, 1)` | reward in [0.5, 1.5] | signal strength multiplier | "reward" is not a reward-to-risk figure |
| `break_bias` | 476 | 221 | `0.05 * bos + 0.10 * sweep` (bos in {-2, 0, 2}, sweep in {-1, 0, 1}) | [-0.20, 0.20] | breakout / sweep adjustment | no |
| `grav_bonus` | 477 | 222 | `0.15 * q_net` | [-0.15, 0.15] | FVG imbalance adjustment | no |
| `poc_bonus` | 474 | 223 | +0.05 when close < value-area low, -0.05 when close > value-area high | +/-0.05 | value-area mean-reversion adjustment | named for the point of control but uses VAL / VAH |
| `fvg_bonus` | 478 | 224 | `0.10 * fvg_state` | | FVG state adjustment | no |
| `sing_bonus` | 479 | 225 | `phi_tensor >= 0.618 ? 0.10 * sign(phi_wave) : 0` | +/-0.10 | high-score momentum adjustment | "singularity" has no meaning here |
| `smr_bias` | 480 | 226 | +0.10 when `smri >= 85`, -0.10 when `<= 15` | +/-0.10 | flow-index adjustment | see A13 |
| `div_bonus` | 436-450 | 192-199 | +/-0.40 within 10 bars of a divergence event | +/-0.40 | divergence adjustment | no |
| `net_raw` | 482 | 227 | `bayesian_net_tick(prior_edge, markov, macro_pen, reward, ...all bonuses)` | unbounded in principle | composite score | Yes (B1.6) |
| `net_core` | 483 | 229 | the same with `grav`, `fvg`, `smr` set to 0 | | composite score without FVG inputs | no |
| `net_final` | 491 | 235 | `sniper_override(net_raw, z, veto_buy, veto_sell, safe)` | | composite score after the z-score override | "final" but not clamped |
| **`net_witness`** | 496-497 | **none** | `net_neutral = prior_edge * (0.5/0.5) * 1.0 * reward_mult + break_bias + grav_bonus + poc_bonus + fvg_bonus + sing_bonus + smr_bias + div_bonus` (the Markov multiplier and the dollar multiplier fixed at 1); `net_witness = sniper_override(net_neutral, z, veto_buy, veto_sell, safe)` | sum of term bounds is +/-2.6 before the override (1.5 + 0.2 + 0.15 + 0.05 + 0.1 + 0.1 + 0.1 + 0.4) | composite score without the hit-frequency and dollar multipliers. "Composite signal score (neutralised)" | **Yes**, three ways: (a) the string `net_witness` does not occur in any file under `pinescript/`, so the field has no Pine definition, although `src/parity-registry.mjs`:87-94 defines a parity group `probe_mizan_witness` that compares `net_witness` and `prior_edge` with `requireFinite: true` (its own comment: "Nothing produces either yet"); (b) "neutral" means only that two multipliers are set to 1; (c) the JS comment says the guardrails are "counted in the vote", but safe mode and the veto only disable the override (B1.5). |

Other implementation notes that affect comparability:

- `probe.mjs`:384-385 approximates the previous bar's `phi_tensor` by changing only the entropy term (the multi-timeframe z, Hurst and regime are held at the current value), while `PROBE`:232 uses the true `phi_tensor[1]`. `delta_phi`, and therefore `safe`, can differ from Pine.
- The probe's `gravity` is `0.618 * psi(RSI_14 WTI) + 0.382 * psi(RSI_14 DXY)` (`probe.mjs`:402). It is not the `asset_gravity` of the `macro_aether` agent and it is reported in `probeFields` but does not enter `prior_edge`, `net_raw` or `net_witness`.
- All probe fields emitted: `probe.mjs`:499-521.

### B3. The Mizan witness (`mw.mjs`)

| Quantity | Field name and carrier | Where (file:line) | Formula / value | Range and thresholds | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|---|
| Lean | `lean` on the MIZAN card; also `mizan.lean` in the decision record (`de.mjs`:1990) | `mizanLean`, `mw.mjs`:367-372 | `nw = clamp(net_witness, -1, 1)`; `pe = clamp(prior_edge, -1, 1)`; `lean = round3(clamp(0.5 * nw + 0.5 * pe, -1, 1))` | [-1, 1]; side BUY / SELL at `abs(lean) >= 0.15`, else NEUTRAL (`mw.mjs`:384-401) | fixed 50/50 blend of two composite scores. "Composite score (15m)" | **Yes.** `net_witness` already contains `prior_edge * reward_mult`, so when no clamp or override is active `lean = prior_edge * (0.5 + 0.5 * reward_mult) + 0.5 * (sum of bonuses)`, with a coefficient of 0.75 to 1.25 on `prior_edge`. The two halves are not independent evidence. |
| Card identity | `key: "MIZAN"`, `label: "Mizan Oracle"`, `role: "Mizan Probe neutral witness"` | `mw.mjs`:384-401 | `decision: null`, `confidence: null` | n/a | "Rule-based composite (15m)" | "Oracle" implies predictive authority; it is a deterministic rule score. |
| Weight | `weight` on the card; `mizan.weight` and `mizan.source` in the decision record | `mizanKnobs`, `mw.mjs`:191-243; defaults `mw.mjs`:43-52; bounds `mw.mjs`:33-41 | default `de_weight_*` = 0.02 for each mode, bounds 0..0.04. Applied by `withMizanWitness` (`de.mjs`:2151-2157): every other card's weight is multiplied by `(1 - w)` and the MIZAN card gets `w`, only when the knobs are active and `0 < w < 1` | 0..0.04 | ensemble vote weight | The configured default is not the effective one: with `parity.mizan_before_parity: false` and no approved parity, the code path returns weight 0 with `weight_source: "awaiting_parity"` (`mw.mjs`:191-243). Comments at `mw.mjs`:186-189 say the parity group cannot run since the webhooks were retired. The runtime state (KV / database) was not observable, so this is a statement about the code path only. |
| Weight source | `weight_source` / `mizan.source` | `mw.mjs`:191-243 | one of `floor_rollback`, `awaiting_parity`, `identity_unpinned`, `parity_not_running`, `parity_mismatch_freeze`, `before_parity`, `aether`, `anchor` | categorical | provenance of the weight | "aether" here is the name of the knowledge/config service, unrelated to the "Aether" in the HUD title |
| Staleness | `stale` | `mw.mjs`:26, 352-362 | reading older than `MIZAN_STALE_MS = 45 min` | boolean | data age limit | no |
| Identity pin | `mizan.identity_pinned` | `mw.mjs`:165, 174-178 | the probe's implementation hash equals the pinned identity | boolean | implementation hash check | no |
| Parity state | (internal) | `mw.mjs`:274-297 | engine `probe_mizan_witness_m15`; "running" window 2 h | categorical | reference-implementation agreement check | no |
| Scoring horizon | `MIZAN_SCORE_HORIZON` | `mw.mjs`:27, 427-461 | 6 bars of 15m (90 minutes); a reading is recorded only when `abs(lean) >= 0.15` (`mw.mjs`:406-418; `de.mjs`:2909-2910); scored with `scoreStance` (first touch of 0.5 x ATR14 in favour before 0.5 x ATR14 against; both in one bar = miss; `src/outcome-scoring.mjs`:28, 169-189) | hit / miss | first-touch hit rate (a symmetric triple-barrier label) | no |
| Floor | `score_floor`, `score_window`, `min_readings` | `mw.mjs`:43-52, 473-515 | when the hit share over the newest `score_window` (default 100, bounds 50..200) decisive readings is below `score_floor` (default 0.45, bounds 0.4..0.6) with at least `min_readings` (default 40, bounds 20..100), the weight is set to 0 in all modes | | minimum hit-rate cut-off | no |
| Prompt | `MIZAN_PROMPT` | `mw.mjs`:54; appended to the council prompt at `de.mjs`:1142 when a MIZAN card is present | text | n/a | n/a | n/a |

### B4. The quantities every witness puts in front of the decision council

#### B4.1 Card fields (`de.mjs`:293-386 `witnessCards`; passed to the council at `de.mjs`:1098)

| Field on a card | Council name (`de.mjs`:1098) | Meaning | Standard term / proposed name |
|---|---|---|---|
| `key` | `key` | identifier (D1, H4, H1, M15, NEWS, MACRO, STRATEGY, STRATEGY_AGENTS, TECHNICAL, MIZAN, ...) | signal source id |
| `label` | `name` | display name | n/a |
| `role` | `role` | one-line description | n/a |
| `weight` | `weight` | the card's share of the vote before decay | ensemble vote weight |
| `available`, `stale`, `quorum` | `counts`, `state` | a card counts when `available && !stale && finite(lean) && quorum !== false` (`de.mjs`:396-443) | included-in-vote flag |
| `lean` | `lean` | signed directional score in [-1, 1]; positive = long gold | **directional score** (signed signal strength) |
| `side` | (in `state` / summary) | BUY when `lean >= 0.15`, SELL when `<= -0.15`, else NEUTRAL (`cw.mjs`:30-31) | signal direction |
| `decision` | `own_decision` | the source's own BUY / SELL / WAIT, when it has one | source's own call |
| `confidence` | `confidence` | the source's own confidence, when it has one | n/a |
| `summary`, `at` | `summary` | text and timestamp; `at` drives the decay | n/a |
| `parts` (composites) | `parts` | per part: `status` (context / stale / absent / fresh), `counts`, `weight`, `share`, `lean` (`cw.mjs`:37-49) | sub-signal contributions |

"Witness" is the repo's word for one signal source in a weighted-vote ensemble. Proposed standard name: **signal source** (or "voter"); "witness card" -> "signal card".

#### B4.2 Quorum quantities (`de.mjs`:396-443 `quorumOf`; council view at `de.mjs`:1101)

Let each counting card (or each counting part of a composite card) have effective weight `w_k = w0_k * d_k * discount_k`, with the decay `d_k = 0.9^(age in hours)` from the card's `at` (`de.mjs`:388-395, `QUORUM_DECAY_PER_HOUR = 0.9` at `de.mjs`:172-174; half-life 6.58 hours), and lean `l_k`.

| Internal field | Council field (`de.mjs`:1101) | Formula | Range | Standard term / proposed name | Misleading? |
|---|---|---|---|---|---|
| `quorum.score` | `weighted_lean` | `round2(sum(w_k l_k) / sum(w_k))` over all counting cards (`de.mjs`:428) | [-1, 1] | weighted mean directional score. "Weighted average score" | "quorum score" is not a quorum measure; the council name is accurate. |
| `quorum.bias` | `lean_bias` | direction of `score` | BUY / SELL / NEUTRAL | net direction | no |
| `quorum.long_share` | `bullish_share` | `sum(w_k over l_k >= 0.15) / sum(w_k over abs(l_k) >= 0.15)` (`de.mjs`:423-427, 438) | [0, 1] | weighted share of long votes **among directional votes** | **Yes.** Neutral weight is excluded from the denominator, so `bullish_share + bearish_share = 1` even when most of the weight is neutral. |
| `quorum.short_share` | `bearish_share` | same for `l_k <= -0.15` | [0, 1] | weighted share of short votes among directional votes | same |
| `quorum.neutral_share` | `neutral_share` | `(all weight - directional weight) / all weight` (`de.mjs`:439) | [0, 1] | weighted abstention share | no; this is the only field with the full weight as denominator |
| `quorum.witnesses` | (count) | number of counting cards; a composite counts as 1 (`de.mjs`:440) | integer | number of voting sources | no |
| `quorum.weight` | (weight) | `round2(sum(w_k))` | | total effective weight | no |
| `quorum.share_needed_above` | not this one: the council's `share_needed_above` is `qt.quorum_min` | `clamp(0.5 + friction + vol, 0.45, 0.75)` (`de.mjs`:431-434) | [0.45, 0.75] | dynamic majority threshold | **Yes.** This value is displayed only (`src/gating-view.mjs`:291) and is not what the gate uses; the council is shown the per-mode constant under the same field name. Two different numbers share one name. |
| `qt.lean` | `or_lean_at_least` | per-mode constant | | minimum weighted average score | no |

Gate (`de.mjs`:792-795): `quorumPass = share > QUORUM_MIN || (scoreDir >= LEAN && share > opposing)`, where `share` is the side's share above, `scoreDir` the weighted average score signed toward that side. Constants: `QUORUM_MIN = 0.5`, `LEAN = 0.15` (`de.mjs`:172-174). Per trading mode (`de.mjs`:229-241): scalp `quorum_min 0.45`, `lean 0.10`; intraday `0.5`, `0.15`, `min_rrr 1.5`; swing `0.6`, `0.20`, `min_rrr 2.0`; range `0.5`, `0.15`.

Terminology: in voting theory a quorum is the minimum participation for a vote to be valid. Here "quorum" names a **weighted directional majority share**, and there is no participation test in the formula (the neutral share is reported but not gated by `quorumOf`). Proposed names: `quorum` -> "weighted vote"; `long_share` -> "long vote share (of directional weight)"; `QUORUM_MIN` -> "majority threshold"; `LEAN` -> "minimum average score".

#### B4.3 Weights

| Item | Where | Value |
|---|---|---|
| Base weights | `de.mjs`:148 `WITNESS_WEIGHTS` | D1 0.1667, H4 0.1667, H1 0.1667, M15 0.125, NEWS 0.0833, MACRO 0.0416, STRATEGY 0.0833, STRATEGY_AGENTS 0.1667 |
| Extended set | `de.mjs`:156 `B11_SW1B_WEIGHTS` | D1 0.1263, H4 0.1263, H1 0.1263, M15 0.0947, NEWS 0.0632, MACRO 0.0315, STRATEGY 0.0632, KEY_LEVELS 0.0395, REGIME 0.0395, TREND_TF 0.0395, MACRO_DRIVERS 0.0237, SESSION 0.02, CALENDAR 0.08, STRATEGY_AGENTS 0.1263 |
| Folded set | `de.mjs`:157 = `sw2Weights(B11)` (`cw.mjs`:112-159); active set chosen at `de.mjs`:162-168 | composites TECHNICAL and MACRO |
| Composite card | `cw.mjs`:64-84 | `W = sum of counting part weights`, capped at `CARD_MAX_WEIGHT = 0.28` (`cw.mjs`:9) with proportional scale-down; `share_p = weight_p / W`; `lean = round2(sum(share_p * lean_p))`. For the vote each part enters as `[key, card weight * share, lean]` (`cw.mjs`:90-98). `PART_MIN_WEIGHT = 0.005` (`cw.mjs`:11); new technical parts 0.01 (`cw.mjs`:23); `MACRO_CALENDAR_WEIGHT = 0.02` (`cw.mjs`:101) |
| Dynamic weights | `ww.mjs`:111-212 `deriveWitnessWeights`; priors `ww.mjs`:34-51; bounds 0.01..0.28 (`ww.mjs`:53-54) | multipliers by regime: efficiency >= 0.40 or "trend": D1 x1.25, H4 x1.20, TREND_TF x1.20, REGIME x1.15, KEY_LEVELS x0.85; efficiency <= 0.28 or chop / range: KEY_LEVELS x1.30, M15 x1.20, D1 x0.80, H4 x0.85, TREND_TF x0.75; high volatility: NEWS x1.35, MACRO_DRIVERS x1.25, MACRO_CALENDAR x1.30, STRATEGY x0.80; friction > 15 or slippage > 3: STRATEGY x0.75, M15 x0.85, KEY_LEVELS x1.25; discounts clamped to [0.1, 1]; accuracy adjustment `clamp((accuracy - 0.5) * 2, -0.3, 0.3)`; clamp and renormalise, 5 passes |

Misleading name: the header comment of `ww.mjs` calls the baseline a "Dirichlet Prior". There is no Dirichlet distribution or posterior update in the code; the weights are fixed baselines multiplied by rule-based factors and renormalised. Standard name: "baseline weights with regime multipliers".

#### B4.4 How each source computes its lean

| Source key | Lean formula | Where |
|---|---|---|
| D1, H4, H1, M15 (timeframe rooms) | `roomLean = sum(dir(bias) * confidence) / sum(confidence)` over the room's agents with status ok | `src/strategy-engine.mjs`:85-89; room stale after more than 2 periods (`src/global-conclusion.mjs`:81) |
| NEWS | `0.7 * dir(TLDR) * confidence + 0.3 * (bullish - bearish) / total headlines` | `src/global-conclusion.mjs`:61-69 |
| MACRO (room) | `dir(bias) * confidence`; in the composite it is context only (`cw.mjs`:14) | `src/global-conclusion.mjs`:98 |
| STRATEGY | `dir * max(alignment, confidence)`; under rule "sw2" the card is `counts: false, quorum: false` and its weight is spread over the timeframe cards (`x (1 + w_S / sum of timeframe weights)`) | `de.mjs`:308-309; `src/strategy-witness.mjs` |
| STRATEGY_AGENTS | `(L - S) / (L + S + 1)`, where `L`, `S` are the sums of the "voice" of the agents whose setup is live on each side; voice = 1 until 15 scored setups, then `clamp(1 + mean_r, 0.5, 1.5)`; null when nobody speaks | `de.mjs`:318-324; `src/strategy-agents.mjs`:857-863, 876-894 |
| KEY_LEVELS (part "zones") | `0.6 * (dRes - dSup) / max(dRes + dSup, ATR_H1)`; one-sided +/-0.3 within 1 ATR | `de.mjs`:650-677 |
| REGIME | `sign(net move) * efficiency ratio over 20 1H bars * k`, `k = 1` if Hurst >= 0.55, 0.3 if < 0.45, else 0.6; 0 in chaos | `de.mjs`:684-695 |
| TREND_TF | `clamp((close - SMA_20) / (2 ATR), -1, 1)` on D1 / 4H / 1H with weights 0.4 / 0.35 / 0.25 | `de.mjs`:701-713 |
| MACRO_DRIVERS | `-0.6 * clamp(DXY 24h % / 0.5) - 0.4 * clamp(US10Y 1-day change in bp / 10)`, renormalised over fresh inputs (maximum age 8 h) | `de.mjs`:738-757 |
| MACRO_CALENDAR | weighted mean of event leans: releases of the last 24 h (`surprise pull x strength`, weight = impact (High 1, Medium 0.5, Low 0.25) x `0.5^(age / 6 h)`) and consensus leans of the next 24 h (weight = impact x 0.5); clamped to [-1, 1]; 0 when nothing leans | `src/calendar-agent.mjs`:200-240 |
| SESSION | `v * blend`, clamped; London `0.5 orb + 0.3 drift + 0.2 asia`, New York `0.6 orb + 0.4 drift`, before the range forms `0.5 * drift`; `orb = (close - range mid) / (range width / 2)`, `drift = (close - session open) / ATR14(15m, simple mean of true range)`, `asia` = +1 / -1 / 0 against the range of the 8 hours before London; `v = ATR now / median ATR at the same minute of the last 20 sessions`, within [0.5, 1.2] (1 with fewer than 5 sessions); 0 on a high-impact release inside the range; null outside London / New York | `src/session-lean.mjs`:1-75 |
| TECH_* parts (structure, liquidity, amd, patterns, harmonics) | not traced (section 9) | part list `cw.mjs`:21 |
| POSITIONING (label "Risk Management") | `0.5 * flow + 0.5 * contrarian crowding`, capped at +/-0.6 (`POSITIONING_LEAN_CAP`); crowd percentile 0.9, flow z 1 | `src/positioning-lens.mjs`:29, 259-268, 292-301; added at `de.mjs`:2140-2146 |
| LIQUIDITY | council-only card, `counts: false`; `LIQUIDITY_WITNESS = { share: 0.1, cap: 0.06, lean: 0.6 }` | `de.mjs`:2006, 2024-2051 |
| MIZAN | section B3 | `mw.mjs`:367-372 |
| MSS | `clamp(sum(tf_weight * direction * tier_weight))` over fresh charts; `tf_weights {60: 0.3, D: 0.7}`, others 0; tier swing 1, internal 0.2; maximum age in bars {5: 4, 15: 24, 60: 32, 240: 2, D: 8}; card weight 0 by rule | `src/mss-witness.mjs`:74-81, 127-157 |
| ALGO_LABS | magnitude `clamp(0.25 + 0.05 * boosts + 0.15 * [aligned] + 0.10 * trend5 + 0.05 * [relative volume >= 1.5] + 0.05 * [sd], 0.15, 0.75)`; lean 0 on a hard block or side veto; `confidence = min(0.95, (passes / 7) * noise_factor * (caution ? 0.8 : 1))`; weight cap 0.10; maximum age 10 min | `src/al-witness.mjs`:68-72, 144-151, 220-227 |
| Global conclusion (separate summary) | fixed weights D1 0.3, H4 0.25, H1 0.2, M15 0.15, NEWS 0.1 | `src/global-conclusion.mjs`:1-139 |

Related scoring: `src/lens-policy.mjs`:252-262 `lensScore` = `hits / (hits + misses)` over a window; `src/outcome-scoring.mjs`:28 `SCORING = { horizon: 4, atrPeriod: 14, thresholdAtr: 0.5, waitTargetAtr: 1, ... }`.

---

#### B4.5 Review notes on B4 (the council's code owner, 2026-12-15)

Checked against `src/decision-engine.mjs` on main. The constants and formulas of B4.1 to B4.4 stand. Two precision points and four quantities the tables leave out:

- **Shares when nothing is directional.** If no card has |lean| >= 0.15, the denominator falls back to all weight (`total = dirWeight > 0 ? dirWeight : allWeight`): both shares are 0, not undefined, and `neutral_share` is 1.
- **`discount_k` is 1 in production.** `quorumOf` reads `analytics.quorum_weighting_input.agent_weight_discounts` by card key, but those are keyed by agent names no card carries, so they never apply. The only working discount path is `QUORUM_DISCOUNT_MODE` (`src/quorum-discount.mjs`), in record mode (stamps only); under "on", `withQuorumDiscount` scales card weights before `quorumOf`.
- **Confidence floor.** `MIN_CONFIDENCE` 0.40, or the live knob `decision.min_confidence` (`minConfidenceOf`). `decide()` clamps the model's confidence to [0, 0.95] and holds a council BUY or SELL below the floor. Standard term: model confidence threshold.
- **Substitute gate** (`src/substitute-gate.mjs`, `COUNCIL_SUBSTITUTE_GATE_MODE`, record). `would_block` when the side share is below 0.70 and the signed score toward the side is below +0.10; it stamps `evidence_confidence = min(0.95, side_share)`. It reads the same `long_share` / `short_share`, so their caveat (neutral weight excluded) applies here too. Its stamps keep the internal names `side_share` and `lean`.
- **Confidence calibration** (`CONFIDENCE_CALIBRATION_MODE`, record). A per-model Platt fit; only under "on" with a fit that applies does the floor read the calibrated value. No model has an applying fit today.
- **The LIQUIDITY card.** `withLiquidity` adds it to the council's evidence only, never to `assessment.cards`, so it cannot reach `quorumOf`.

## 7. Proposed replacements for the display names

| Current name | Where | Proposed | One-line reasoning |
|---|---|---|---|
| "Macro & Aether Sensors" | `src/indicator-manifests.mjs`:48; `GMI`:2324 | **Multi-Timeframe Statistics & Cross-Asset Monitor** | The rows are a multi-timeframe z-score and Hurst estimate of gold itself, DXY / USDT-cap momentum, a WTI RSI, a volume-profile skew and two fair-value-gap measures; no macroeconomic series and nothing called "aether" is computed, and they are calculations, not sensors. |
| "CryptophysMizanLib" | `src/indicator-manifests.mjs`:36 | **Shared Indicator Library** (id can stay `mizan`) | It is a function library of weighted statistics, pivots, volume profile, order-block and FVG helpers shared by the indicators; the current name is a brand plus a non-English word and says nothing about content. |
| "Mizan Oracle" / "Mizan Probe neutral witness" / "Mizan witness" | `mw.mjs`:384-401, 54 | **Rule-Based Composite Score (15m)**; role text "15m rule-based momentum and mean-reversion composite" | The card's lean is a fixed 50/50 blend of two deterministic composite scores from one 15m chart with a z-score mean-reversion override; "Oracle" implies predictive authority and "neutral" only means two multipliers are set to 1. |
| "witness", "witness card" | `de.mjs`, `cw.mjs`, `ww.mjs` | **signal source**, **signal card** | Standard ensemble wording: each is one input to a weighted vote. |
| "lean" | card field | **directional score** (signed, -1..+1) | It is a signed signal strength, not a probability. |
| "quorum", "quorum score" | `de.mjs`:396-443 | **weighted vote**, **weighted average score** | A quorum is a participation minimum; this is a weighted majority among directional votes. |

Field-level proposals for `macro_aether` are in each entry of Part A; library-level ones are in the B1 tables.

## 8. What a rename can and cannot touch (facts from the code, for planning only)

- Display strings live in: `src/indicator-manifests.mjs`:36 and 48 (names), `mw.mjs`:54 (prompt), `mw.mjs`:375-381 (line text), `mw.mjs`:384-401 (label and role), `hr.mjs`:255-273 (the sentences of the `macro_aether` reading), `ma.mjs`:238-257 (state strings such as `bullish_pull`, `mark_up`, `risk_on`, which `hr.mjs` maps to text).
- Identifiers that other code keys on: `macro_aether` (agent id and snapshot key), `MIZAN` (card key), `probe_mizan` and `probe_mizan_witness` (identity and parity group, `src/parity-registry.mjs`:87-94, 113-116), `mizan.de_weight_*` knob names, the KV key `mizan:probe:latest:v1` (`mw.mjs`:306-349), and the snapshot field names read by `hr.mjs`.
- Hash-pinned implementation files: `probe.mjs`, `mizan.mjs`, `gmi-core.mjs` (a text change moves the pinned hash; `mw.mjs`:165-178, comment at `hs.mjs`:42-43). `ma.mjs` and `hs.mjs` are not part of an approved hash (`ma.mjs`:23-31, `hs.mjs`:19-20).
- `pinescript/ssot/*` is frozen by the repository rules (AGENTS.md rule 6), so the Pine names (`lib.q_gravity`, `lib.bayesian_net_tick`, ...) cannot change there; a rename has to be a display-layer mapping.

## 9. Not traceable to source (stated as unknown, not guessed)

1. The origin of the timeframe weights `W_5M..W_4H` (0.4018, 0.3313, 0.2001, 0.0652) and of the GMI / R38 weights (0.10, 0.15, 0.25, 0.30, 0.20): no derivation in the Pine sources or docs.
2. The origin of the constants `H_QURAN = 2 - 2/sqrt(3)`, `BETA = 1/sqrt(3)`, `TAU = 14` beyond their section title.
3. The expansions of the acronyms CSHI, MML, TDM, TVA, SMR / SMRI, SWC and "Z3": only HUD labels were found ("LIQUIDITY (MML)", "ACTIVE SMR (D:S)", "MACRO SMR (SMRI)", "Z3 KINETIC SPREAD"). "Smart-money reservoir index" appears only as the reading's wording (`hr.mjs`:272).
4. The lean formulas of the technical parts `TECH_*` (structure, liquidity, amd, patterns, harmonics) were not read.
5. JS ports were not located by name for: `PHI`, `fib_price`, `camarilla_levels`, `camarilla_hl`, `camarilla_full`, `get_ltf_volume`, `get_tf_string`, `ob_entry_eligible`, `ext_session_key`, `ext_update_intra`; `action_label` exists only as a numeric code (`probe.mjs`:299-302).
6. Runtime state is not visible from the repository: the tuned Mizan weight, whether parity is approved, whether the floor has tripped, and the live dynamic weights. Statements about the Mizan weight being 0 describe the default code path only.
7. Whether `core.mjs`:169-176 reproduces TradingView's behaviour exactly when the requested timeframe is lower than the chart's (the 15m z-score on an H1, H4 or D1 chart) was not verified.
8. Exact line numbers inside `ma.mjs`:238-257 for each individual output field were not recorded one by one; the block as a whole was read.
9. The exact formulas of `camarilla_levels` (`LIB`:169-176), `camarilla_full` (620-629), `fabio_decision` (592-611), `footprint_from_arrays` (717-737), `psi_adaptive` (261-275) and `calculate_cone`'s callers are summarised from a full read of the file but are not restated term by term here.

## 10. Checks that were run (scratch scripts outside the repo, importing the repo's `mizan.mjs` read-only)

Scripts: a seeded scratch script (seeded generator, 4000 paths) and a second scratch script (`Math.random`, 6000 paths). Input: independent Gaussian log-return random walks, sigma 0.1 % per bar.

| Function | Result on a pure random walk | Consequence |
|---|---|---|
| `hurstRsLast`, len 50 | mean 0.516, sd 0.058; P(H > 0.5) = 0.61; P(H > 0.6) = 0.07; P(H > 0.65) = 0.009 | the reading's "> 0.5 = persistent, trending" (`hr.mjs`:262) is true for noise 61 % of the time per timeframe; the Pine HUD's 0.65 cut is rarely crossed by noise |
| `hurstRsLast`, len 100 | mean 0.523, sd 0.050; P(H > 0.5) = 0.67; P(H > 0.6) = 0.06; P(H > 0.65) = 0.002 | same for the probe's 100-bar value |
| `entropyCalc`, len 50 | mean about 0.66; P(value >= 0.8) about 0.02; the plain coefficient of variation of the same absolute returns is 0.746 (theory for a half-normal: sqrt(pi/2 - 1) = 0.756) | the gap is the `+ 0.0001` in the denominator (`LIB`:101; `mizan.mjs`:66): the value depends on the return scale, so lower-volatility timeframes read lower "entropy" for the same shape of distribution |
| KWW weights, len 50 | w_0 = 1, w_1 = 0.804, w_13 = 0.384, w_14 = 0.368, w_49 = 0.127; sum 15.85; effective sample size 36.6; centre of mass 16.7 bars | the 50-bar window behaves like about 37 equally weighted bars |
| Constants | `H_QURAN` = 0.845299, `BETA` = 0.577350, `PHI` = 1.618034, `W_5M + W_15M + W_1H + W_4H` = 0.9984 | |

These simulations describe the estimators on synthetic noise. They are not a backtest and say nothing about whether any field predicts gold.
