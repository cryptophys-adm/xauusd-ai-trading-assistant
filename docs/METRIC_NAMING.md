# Metric naming: Pine-derived agents and metrics in standard quant terms

Source: the frozen Pine sources (`pinescript/ssot/`), their JS ports (`local-engines/`), the roster
(`src/indicator-manifests.mjs`) and the readings (`src/hud-reading.mjs`), read at `origin/main` 23fb5ace.
Full dictionaries with file:line for every formula:

- `docs/metrics/PROPHET.md`
- `docs/metrics/GMI.md`
- `docs/metrics/MACRO_MIZAN.md`

Ids and stored field names are listed only to show what each new label maps to.

## 0. Owner decisions (2026-12-15)

1. **Scope: the display layer.** Agent names, metric labels, the reading sentences the agents receive and the Nexus UI
   change. Agent ids, stored field names, the snapshot wire format and `pinescript/ssot/*` stay, so score history in D1
   is unbroken and the engine hashes do not move. A table maps each old name to its new one.
2. **Names: every proposal in sections 1 and 2 is accepted as written.** The Wiki lists the old name as "formerly".
3. **Corrections: the wording fixes of section 3 ship in the same PR as the rename.** Port gaps (item 10) are engine
   code, not wording, and are not part of it.
4. **Wiki: its own menu group in Nexus**, with Architecture, Agents & Metrics, Decision Pipeline, Execution, Switches
   and Glossary. The agent and metric content is generated from code so it cannot drift.
5. **"Volume-Pivot Zones", not "Supply/Demand Zones".** Nexus already has a "Supply & Demand" page (the key-level
   zones, a different source), so `order_blocks` is "Volume-Pivot Zones" and `aegis_footprint` is "Volume Delta &
   Volume-Pivot Zones". This replaces the first proposal for those two rows.
6. **The room name check keeps the former names.** For a seat with a former name, the check that stops an agent naming
   another seat uses the former name and the id; a new generic name is flagged only in the explicit form
   "<name> agent / desk / seat", so ordinary analysis ("with the volume profile above its POC") stays valid. The
   compliance check `data_scope` keeps the former names in the same way.
7. **No label with a word the public page refuses ("Ganti label tanpa kata itu").** The public War Room page drops a
   sentence that carries an order word or a price-like number (`ORDER_WORDING` and `PRICE_LIKE` in
   `src/public-projection.mjs`); the filter is not changed. So no agent name, metric label or reading sentence this
   rename adds carries one: `trade_management` is "Confluence & Setup Readiness", `buy_/sell_confirmed` is "Confirmed
   signal", `buy_/sell_trade_ready` is "Zone setup ready", the zone targets are "Opposing zone edge (long / short)", and
   `hurst` is "Hurst exponent (R/S estimate)" (the window, 100 bars, is in its description: a 3-digit number reads as a
   price). A sentence that already used such a word for the thing itself is left as it was.
8. **The platform follows ("Keduanya ikut sekarang").** `organism.json`'s `display_name` of the ten platform HUD agents
   (`hud-*`) is the new name, and the HUD digest's subject and `hud_agent` field carry it; the platform ids do not
   change. The Mizan witness's agent and label are not part of it (they are the council's evidence).

## 1. Agent display names

| Id (unchanged) | Current name | Proposed name | Why |
|---|---|---|---|
| `prophet` | Prophet | Momentum & Divergence (Composite Stochastic) | A volume-weighted 13/34/55 stochastic, its divergences and four regime statistics; nothing is forecast |
| `trade_management` | Trade Management | Confluence & Setup Readiness | Direction agreement, the confluence gate and zone setup readiness; no open position is managed |
| `r37_funnel` (dismantled) | R37 Funnel | Signal Confirmation Gate | The stages of the R38 confirmation window |
| `order_blocks` | Order Blocks | Volume-Pivot Zones | Zones from a volume-pivot candle, not ICT order blocks |
| `supertrend` | Supertrend | Supertrend (ATR 10, x3) | Already standard |
| `interstellar_eyes` | The Interstellar Eyes | Camarilla Levels (Multi-Timeframe) | It reads only Camarilla pivots |
| `kinetic_engine` | Kinetic Engine (TVA) | Trend Slope & Dispersion | Regression-slope dynamics plus a return-dispersion measure |
| `fabio_amt` | Fabio AMT Sensors | Volume Profile (POC / Value Area) | The fields are a rolling volume profile |
| `chronos_matrix` | Chronos Matrix | Sessions & Central Pivot Range | Standard terms for both things it reads |
| `aegis_footprint` | Aegis Footprint Matrix | Volume Delta & Volume-Pivot Zones | No footprint data exists: a delta proxy plus zone touches |
| `tactical_muscles` | Tactical Muscles | Momentum Percentile (PPO Rank) | It reads one number |
| `macro_aether` | Macro & Aether Sensors | Multi-Timeframe Statistics & Cross-Asset Monitor | Gold's own MTF z-score and Hurst, DXY/USDT momentum, a WTI RSI, a volume-profile skew, two FVG measures |
| `gabfx_price_action` (dismantled) | GABFX Price Action | Quasimodo & S/R Flip Levels | Standard names of the patterns tracked |
| `playbook_execution` (dismantled) | Playbook Execution | Signal Layers (Regime / Structure / Delta / Exhaustion) | It executes nothing |
| `decision_matrix` | Decision Matrix | Composite Signal & Confluence Filter | A fixed-priority rule cascade with an agreement filter |
| `grid_bot_protocol` (dismantled) | Grid Bot Protocol | Grid Suitability Index | It classifies suitability for a range strategy |
| engine `mizan` | CryptophysMizanLib | Shared Indicator Library | A shared function library |
| Mizan witness | Mizan Oracle / witness | Rule-Based Composite Score (15m) | A fixed blend of two deterministic 15m scores |

## 2. Metric labels

### Momentum & Divergence (`prophet`) and Confluence (`trade_management`)

| Field (unchanged) | What the code computes | Proposed label |
|---|---|---|
| `kww_zscore` | Stretched-exponential (KWW) weighted z-score of close, 50 bars | Price z-score (KWW-weighted, 50) |
| `hurst` | Single-window rescaled-range estimate on 100 log returns | Hurst exponent (R/S estimate) |
| `efficiency_ratio` | Kaufman ER, n = 14 | Efficiency Ratio (Kaufman, 14) |
| `volume_ratio` | min(2, V / SMA20(V)[1]) | Relative volume (RVOL 20, capped 2x) |
| `oscillator_fast` / `oscillator_slow` | ER-weighted HMA blends (6/12 and 13/26) of the composite %K | Composite stochastic: fast line / signal line |
| `cycle_intensity` | +3 / -3 when the 13, 34 and 55-bar centred %K share a sign | Range-position alignment (13/34/55) |
| `prophet_dir` | Oscillator sign, zeroed when a divergence contradicts it | Momentum direction (divergence-checked) |
| `d_enc` | Divergence (+1 / -1) then its resolution (-3 bullish, +3 bearish) | Divergence state |
| `structure_subtype` | Breakout class from wick and volume on the break bar | Breakout quality |
| `t_enc` | First-match rule code | Management state code |
| `buy_/sell_confirmed` | First bar in a 3-bar window with breakout candle + divergence state + RVOL | Confirmed signal |
| `buy_/sell_high_quality` | Confirmed + RVOL >= 1.0 + window z beyond 0.618 | Confirmed + volume and depth filter |
| `gate_status` | State of the confirmation window | Signal window state |
| `gate`, `conflict` | Agreement of oscillator direction, composite signal and price versus value area | Confluence gate / conflict flag |
| `ob_filter_status`, `active_bull_ob/bear_ob` | Best eligible zone scored >= 55, live zones per side | Zone filter / active bullish and bearish volume-pivot zones |
| `buy_/sell_trade_ready` | Alignment + zone score + target + R:R >= 2 | Zone setup ready |
| `bull_target`, `bear_target` | Edge of the top-scored opposing zone beyond price | Opposing zone edge (long / short) |

### GMI-derived agents

| Field (unchanged) | What the code computes | Proposed label |
|---|---|---|
| `camarilla[tf]`, `band[tf]` | Camarilla H3..H6 / L3..L6 per timeframe and the interval holding the close | Camarilla levels / Camarilla zone |
| `theta` | EMA3 of atan(10 x OLS slope per bar / ATR14), degrees, adaptive 93..300-bar window | Regression slope angle |
| `omega` | EMA3 of the first difference of the angle | Slope change per bar |
| `alpha` | EMA3 of the first difference of omega | Slope acceleration |
| `entropy` | min(1, std / mean) of 49 absolute one-bar returns (no bins, no log) | Return dispersion (CV of absolute returns, 50) |
| `is_chaos` | entropy >= 0.80 | High-dispersion regime flag |
| `poc`, `vah`, `val` | 300-bar, 40-bin tick-volume profile, value area 65-80% | Volume profile: POC / value area high / low |
| `footprint_status` | 12 states from an intrabar candle-direction volume-delta proxy (14-bar rolling sum) | Volume-delta state |
| `session_*` | Bar open inside fixed New York-clock windows | Session flags |
| `daily_cpr`, `weekly_cpr` | Floor-pivot CPR of the previous day / week | Central Pivot Range (daily / weekly) |
| `verdict` | Fixed-priority rule cascade | Composite signal |
| `branch` | Which rule of the cascade fired | Signal source rule |
| `in_bull/bear_order_block` | Bar overlaps a live volume-pivot zone | Touching bullish / bearish volume-pivot zone |
| `in_bull/bear_mitigation` | Bar overlaps a broken band around a high-volume bar's close | Retest of broken high-volume level |
| `volume_veto` | Mean volume of prior 3 bars < 35% of the 20-bar mean | Low relative volume flag |
| `pct_rank` | 200-bar percentile rank of a PPO(35, 75) on a JMA approximation | Momentum percentile rank |
| `in_qm_buy/sell`, `in_rbs`, `in_sbr` | Within 1 ATR of a Quasimodo or broken-swing line | Near Quasimodo level / S-R flip level |
| `htf_state`, `mtf_state`, `ltf_state`, `ext_state` | Regime, structure, delta and exhaustion inputs of the base rules | Regime filter / structure signal / volume-delta signal / exhaustion flag |
| `cshi_viability`, `deploy_status` | 100-bar percentile rank of a candle-shape and inefficiency score, and its four bands | Range-activity percentile / grid suitability class |

### Multi-Timeframe Statistics & Cross-Asset Monitor (`macro_aether`)

| Field (unchanged) | What the code computes | Proposed label |
|---|---|---|
| `weighted_global_z`, `z_by_timeframe` | 0.10 z15m + 0.15 z1H + 0.25 z4H + 0.30 zD + 0.20 zW of the KWW z-score | MTF weighted z-score / z-score by timeframe |
| `alignment_code` | Sign agreement of the chart z and the weighted z | Z-score sign agreement |
| `global_hurst` | Same weights on a 50-bar R/S Hurst of gold | MTF Hurst estimate (R/S, 50) |
| `macro_cycle` | ROC(14) of 4H DXY and of 4H USDT market cap both not above 0 | Dollar and stablecoin momentum filter |
| `macro_shift`, `macro_shift_bars_4h` | Slope angle of a 14-bar regression of ROC14 and its projected zero crossing | Dollar momentum trend / bars to momentum-slope zero |
| `asset_gravity`, `oil_rsi` | (RSI14 of WTI - 50) / 50, mapped inversely to gold | WTI RSI(14) / WTI momentum bias |
| `consolidation_gravity(_pct)` | Distance-weighted volume above versus below price in the profile | Volume-profile skew |
| `kinetic_spread(_pct)` | Width of the +/-1.618 sigma band | Volatility band width |
| `q_gravity(_pct)` | Net inverse-square imbalance of unfilled fair-value gaps | Unfilled FVG imbalance |
| `smri`, `smr_phase` | 500-bar min-max position of a leaky sum of filled-gap mass | Filled-FVG flow index / phase |

### Council vocabulary

| Current term | What it is | Proposed term |
|---|---|---|
| witness | A card with a signed score and a weight | Signal source |
| lean | Signed score in [-1, 1], side at +/-0.15 | Directional score |
| quorum score / weighted lean | Sum(w x lean) / Sum(w), weights decayed 0.9 per hour | Weighted average score |
| long_share / short_share | Weight beyond +/-0.15 over directional weight only | Long / short vote share |
| neutral_share | Non-directional weight over all weight | Abstention share |
| quorum (the gate) | share > 0.5, or score >= 0.15 and share above the other side | Weighted majority rule |

## 3. Readings that say something the code does not do

These are wording or port issues found while tracing. They change what the AI agents are told, so they are a
separate decision from the rename.

1. `t_enc` 5 is read as "waiting for the higher-timeframe filter"; the condition is chart-timeframe Hurst > 0.60 and |z| >= 1.0.
2. `t_enc` 2 / -2 are decoded but never assigned in R38.
3. The Hurst labels: "weak trend" (0.45-0.60) is where a random walk reads; `global_hurst` > 0.5 is read as "persistent, trending".
4. `cycle_intensity` "all three cycles agree" is the common state, not a strong one.
5. `entropy` / "chaos": a dispersion measure, not entropy; the "system guard" line never changes the verdict.
6. `d_enc` +/-3 on the footprint agent always reads "not resolved yet".
7. `macro_cycle` "both falling": flat also qualifies, and the 14-bar lookback is chart bars, so it changes with the room.
8. `kinetic_spread_pct` reads "% of price"; the base is the lower band. `q_gravity_pct` tops out at 61.8.
9. Funnel stage flags are raw per-bar tests, so "the price stage passes" can appear with no setup active.
10. Port gaps (the owner 2026-12-16 via the orchestrator: fix the first and the third, document the second):
    - the target latch: Pine's bias target latch and its exclusion after a hit; status in `docs/metrics/PROPHET.md` §7 item 5;
    - the higher-timeframe Camarilla bar: on a chart bar that closes together with a higher-timeframe bar, the snapshot uses
      the bar that just closed where Pine still shows the one before; kept, documented with its measured frequency in
      `docs/metrics/GMI.md` §1.1 ("Which higher-timeframe bar");
    - the HMA rounding in the slow line: status in `docs/metrics/PROPHET.md` §7 item 1.

The random-walk figures come from code reading and a synthetic simulation, not tested against TradingView. Of item 10, the
HMA rounding was checked against TradingView (the orchestrator's probe, 2026-12-16); the latch and the Camarilla bar were
measured on a replay of the gold corpus bars.

## 4. What a rename can and cannot touch

- `pinescript/ssot/*` is frozen (AGENTS.md rule 6). `mizan-probe.mjs`, `mizan.mjs` and `gmi-core.mjs` are hash-pinned.
- Agent ids are stored keys (D1 thread messages, scores, the agent policy). Field names are the snapshot wire format and the parity map.
- Display names come from one place (`src/indicator-manifests.mjs`) and reach the room prompts, the public War Room page, Nexus and 12 test files.
