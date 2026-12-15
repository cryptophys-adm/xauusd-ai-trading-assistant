// MN1 (owner 2026-12-15, docs/METRIC_NAMING.md): the metric glossary of the Pine-derived agents, in standard quant terms.
// Pure data, the single source of the Nexus Wiki's "Agents & Metrics" page (GET /api/wiki/metrics).
//
// For each agent id, every snapshot field its reading uses (src/hud-reading.mjs readHud):
//   { field, fields, label, computes, formerly, source }
//   field     the display key ("buy_confirmed / sell_confirmed" for a pair);
//   fields    the snapshot field names the entry covers (unchanged: the wire format and the parity map keep them);
//   label     the standard term shown in the UI and used in the reading sentences; it carries no word the public page's
//             filter refuses (owner 2026-12-15, decision 7: ORDER_WORDING and PRICE_LIKE of src/public-projection.mjs);
//   computes  one sentence: what the code computes (the full formula and file:line are in `source`);
//   formerly  the term the readings used before 2026-12-15, or null when it did not change;
//   source    the indicator and the dictionary that traces it (docs/metrics/*.md).
//
// test/metric-glossary.test.mjs reads the fields readHud uses from its source and fails when one has no entry here, or
// when an entry names a field no reading uses, so the two cannot drift. No price, account or decision data is here.
// Display only: ids, field names, the snapshot wire format and the council's evidence keys are unchanged.

import { MANIFESTS } from "./indicator-manifests.mjs";

export const METRIC_GLOSSARY_VERSION = "cryptophys.metric-glossary.v1";
export const WIKI_METRICS_VERSION = "cryptophys.wiki-metrics.v1";

const PROPHET = "Prophet R38 (docs/metrics/PROPHET.md)";
const GMI = "GMI v12.70 (docs/metrics/GMI.md)";
const MACRO = "GMI v12.70 and Prophet R38 (docs/metrics/MACRO_MIZAN.md)";
const BUILTIN = "TradingView built-in ta.supertrend(3, 10) (docs/metrics/PROPHET.md)";

const e = (fields, label, computes, formerly, source) => Object.freeze({ field: fields.join(" / "), fields: Object.freeze(fields), label, computes, formerly, source });

// Entries shared by more than one agent.
const CONFIRMED = e(["buy_confirmed", "sell_confirmed"], "Confirmed signal", "The first bar inside a 3-bar window that has a breakout candle, a fresh divergence state and relative volume at its threshold.", "Prophet's signal / the funnel confirmed", PROPHET);
const HIGH_QUALITY = e(["buy_high_quality", "sell_high_quality"], "Confirmed + volume and depth filter", "A confirmed signal with relative volume at 1.0 or more and the window's z-score beyond 0.618.", "the high-quality filter", PROPHET);
const SIGNAL_WINDOW = e(["gate_status"], "Signal window state", "The state of the confirmation window: no setup, waiting for the price, divergence-state or volume test, or confirmed.", "the setup gate", PROPHET);
const ALIGNMENT = e(["cycle_intensity"], "Range-position alignment (13/34/55)", "+3 or -3 when the close is on the same side of the midpoint of its 13-, 34- and 55-bar high-low ranges, otherwise mixed; the common state in a directional move, not a strength measure.", "the three Prophet cycles", PROPHET);
const Z_SCORE = e(["kww_zscore"], "Price z-score (KWW-weighted, 50)", "The z-score of the close against a stretched-exponential (KWW) weighted mean and deviation of the last 50 bars.", "the price z-score", PROPHET);
const MOMENTUM_DIR = e(["prophet_dir"], "Momentum direction (divergence-checked)", "The sign of the composite stochastic, set to zero when a divergence contradicts it.", "Prophet's direction", PROPHET);
const DIVERGENCE = e(["d_enc"], "Divergence state", "A regular oscillator divergence (+1 bullish, -1 bearish), then its resolution by a close beyond the stored price extreme (-3 resolved bullish, +3 resolved bearish).", "Prophet's structure / the price-action structure", PROPHET);
const VOLUME_DELTA = e(["footprint_status"], "Volume-delta state", "One of 12 states from a volume-delta proxy (each intrabar's volume counted as buying when it closed up and selling when it closed down) and its 14-bar rolling sum; no bid/ask footprint data exists.", "the footprint", GMI);
const COMPOSITE = e(["verdict"], "Composite signal", "The output of a fixed-priority rule cascade (first match wins): bullish, bearish, extension, exhaustion alert, preparing for a long, or wait.", "the GMI verdict / the action verdict", GMI);
const GATE = e(["gate"], "Confluence gate", "The agreement of the momentum direction, the composite signal and price versus the volume profile's value area.", "the shared gate / the execution gate", GMI);
const CONFLICT = e(["conflict"], "Conflict flag", "Set when the confluence gate neutralises the composite signal; it has four causes, only one of which is the momentum direction against the composite signal.", "Prophet and GMI in conflict", GMI);
const HIGH_DISPERSION = e(["is_chaos"], "High-dispersion regime flag", "True when return dispersion is at or above 0.80; informational, it does not change the composite signal by itself.", "chaos / the system guard", GMI);
const CLOSE = e(["close"], "Close of the last closed bar", "The close of the chart's last closed bar, the price the levels and zones are compared with.", null, "the chart's closed bars");
const ZONE_TOUCH = e(["in_bull_order_block", "in_bear_order_block"], "Touching bullish / bearish volume-pivot zone", "True when the bar overlaps a live volume-pivot zone on that side.", "inside a bullish / bearish order block", GMI);
const LEVEL_RETEST = e(["in_bull_mitigation", "in_bear_mitigation"], "Retest of broken high-volume level", "True when the bar overlaps the band around a high-volume bar's close after price broke through it.", "a bullish / bearish mitigation zone", GMI);

const AGENT_METRICS = {
  r37_funnel: [
    CONFIRMED, HIGH_QUALITY, SIGNAL_WINDOW,
    e(["buy_candidate", "sell_candidate"], "Oscillator signal-line cross (trigger)", "The composite stochastic's fast line crosses its signal line while beyond -0.15 (buy) or +0.15 (sell).", "a candidate cross", PROPHET),
    e(["buy_price_confirm", "sell_price_confirm"], "Close beyond the prior bar's high / low", "A raw per-bar test: an up bar closing above the previous high (buy) or its mirror (sell); true whether or not a setup is active.", "the price stage", PROPHET),
    e(["buy_structure_confirm", "sell_structure_confirm"], "Fresh divergence state", "A raw per-bar test: a divergence or its resolution on that side with an event in the last 6 bars; true whether or not a setup is active.", "the structure stage", PROPHET),
    e(["buy_volume_pass", "sell_volume_pass"], "Relative volume test", "A raw per-bar test of relative volume against its threshold; the same value on both sides.", "the volume stage", PROPHET)
  ],
  prophet: [
    CONFIRMED, HIGH_QUALITY, MOMENTUM_DIR, DIVERGENCE,
    e(["structure_subtype"], "Breakout quality", "The class of the bar that resolved the divergence, from its wick and volume: a confirmed breakout or breakdown, or a suspect one (a rejection wick or no volume expansion).", "bull trap / bear trap / true breakout", PROPHET),
    e(["t_enc"], "Management state code", "A first-match rule code from the divergence state, the oscillator level, Hurst, the z-score, the efficiency ratio and relative volume; code 5 is a chart-timeframe test (Hurst above 0.60 with the z-score at least 1.0 from the mean), not a higher-timeframe one.", "the momentum and trade-management state", PROPHET),
    SIGNAL_WINDOW, ALIGNMENT, Z_SCORE,
    e(["hurst"], "Hurst exponent (R/S estimate)", "A single-window rescaled-range estimate on 100 log returns; it reads about 0.52 on a random walk, so only values above 0.60 are read as persistent and below 0.45 as anti-persistent.", "the Hurst exponent (strong trend / weak trend)", PROPHET),
    e(["efficiency_ratio"], "Efficiency Ratio (Kaufman, 14)", "Kaufman's efficiency ratio over 14 bars: net move divided by the sum of absolute one-bar moves.", null, PROPHET),
    e(["volume_ratio"], "Relative volume (RVOL 20, capped 2x)", "The bar's volume over the previous bar's 20-bar average volume, capped at 2.", "volume against its 20-bar average", PROPHET),
    e(["oscillator_fast", "oscillator_slow"], "Composite stochastic: fast line / signal line", "Efficiency-ratio-weighted Hull blends (6/12 and 13/26) of a volume-weighted composite %K over 13, 34 and 55 bars.", "the fast and slow oscillator", PROPHET)
  ],
  trade_management: [
    MOMENTUM_DIR,
    e(["gmi_dir"], "Composite-signal direction", "The direction of the composite signal before the confluence gate resets it (+1 for a bullish signal, -1 for a bearish one, else 0).", "GMI's read", GMI),
    CONFLICT, GATE, ALIGNMENT, Z_SCORE,
    e(["ob_filter_status"], "Zone filter", "Whether the best eligible volume-pivot zone on the side of the range-position alignment scores 55 or more.", "the order-block filter", PROPHET),
    e(["active_bull_ob", "active_bear_ob"], "Active bullish / bearish volume-pivot zones", "The count of live volume-pivot zones per side.", "active bullish / bearish order blocks", PROPHET),
    e(["buy_trade_ready", "sell_trade_ready"], "Zone setup ready", "Alignment, a qualified zone, a target and a reward-to-risk of 2 or more on that side.", "trade-ready on the order-block rules", PROPHET)
  ],
  interstellar_eyes: [
    e(["camarilla"], "Camarilla levels", "The Camarilla H3 to H6 and L3 to L6 levels of each timeframe, from its previous bar's high, low and close.", null, GMI),
    e(["band"], "Camarilla zone", "The interval between two Camarilla levels that holds the close, per timeframe.", "the Camarilla band", GMI),
    CLOSE
  ],
  kinetic_engine: [
    e(["theta"], "Regression slope angle", "A 3-bar EMA of the arctangent of 10 times the least-squares slope per bar over ATR(14), in degrees, on an adaptive 93- to 300-bar window.", "the adaptive channel angle (theta)", GMI),
    e(["omega"], "Slope change per bar", "A 3-bar EMA of the first difference of the slope angle.", "angular velocity (omega)", GMI),
    e(["alpha"], "Slope acceleration", "A 3-bar EMA of the first difference of the slope change.", "angular acceleration (alpha)", GMI),
    e(["entropy"], "Return dispersion (CV of absolute returns, 50)", "The standard deviation over the mean of 49 absolute one-bar returns, capped at 1; a dispersion measure with no bins and no logarithm, so not an entropy.", "market entropy", GMI),
    HIGH_DISPERSION
  ],
  fabio_amt: [
    e(["poc", "vah", "val"], "Volume profile: POC / value area high / low", "A 300-bar, 40-bin tick-volume profile: its point of control and the value area that holds 65 to 80 percent of the volume.", null, GMI),
    CLOSE, VOLUME_DELTA
  ],
  chronos_matrix: [
    e(["session_tokyo", "session_london", "session_new_york"], "Session flags", "Whether the bar's open falls inside fixed New York-clock windows: Tokyo 19:00 to 04:00, London 03:00 to 12:00, New York 08:00 to 17:00.", null, GMI),
    e(["daily_cpr", "weekly_cpr"], "Central Pivot Range (daily / weekly)", "The floor-pivot central pivot range (pivot, bottom and top central) of the previous day or week, and where the close sits against it.", "the daily / weekly pivot", GMI),
    COMPOSITE
  ],
  aegis_footprint: [
    DIVERGENCE, VOLUME_DELTA, ZONE_TOUCH, LEVEL_RETEST,
    e(["volume_veto"], "Low relative volume flag", "True when the mean volume of the previous 3 bars is under 35 percent of the 20-bar mean.", "the volume veto / dead volume", GMI)
  ],
  grid_bot_protocol: [
    e(["cshi_viability"], "Range-activity percentile", "The 100-bar percentile rank of a candle-shape and inefficiency score.", "the CSHI grid viability", GMI),
    e(["deploy_status"], "Grid suitability class", "One of four bands of the range-activity percentile: suitable for a range strategy or not.", "the deploy status (muddy waters, toxic chop)", GMI)
  ],
  supertrend: [
    e(["direction"], "Supertrend direction", "+1 while the close is above the Supertrend line, -1 while below.", null, BUILTIN),
    e(["line"], "Supertrend line", "The trailing band of the median price plus or minus 3 times ATR(10).", null, BUILTIN),
    e(["factor", "atr_period"], "Supertrend parameters", "The ATR multiple (3) and the ATR length (10).", null, BUILTIN),
    e(["distance_atr"], "Distance to the line (ATR)", "The close minus the Supertrend line, over ATR(10).", null, BUILTIN),
    e(["flipped", "bars_since_flip"], "Flip on this bar / bars since the flip", "Whether the direction changed on this closed bar, and the number of closed bars it has held since its last change.", null, BUILTIN)
  ],
  order_blocks: [
    e(["active_bull", "active_bear"], "Active bullish / bearish volume-pivot zones", "The count of live volume-pivot zones per side.", "active bullish / bearish order blocks", PROPHET),
    e(["bull_top", "bull_bottom"], "Best bullish volume-pivot zone", "The top and bottom of the best eligible bullish zone: half of a volume-pivot candle, capped at 3 ATR; not an ICT order block.", "the best bullish order block", PROPHET),
    e(["bear_top", "bear_bottom"], "Best bearish volume-pivot zone", "The top and bottom of the best eligible bearish zone: half of a volume-pivot candle, capped at 3 ATR; not an ICT order block.", "the best bearish order block", PROPHET),
    e(["bull_target", "bear_target"], "Opposing zone edge (long / short)", "For longs the bottom edge of the top-scored bearish zone above price; for shorts the top edge of the top-scored bullish zone below it.", "the next opposite block", PROPHET),
    e(["filter_status"], "Zone filter", "Whether the best eligible volume-pivot zone on the side of the range-position alignment scores 55 or more.", "the order-block filter", PROPHET),
    CLOSE, ZONE_TOUCH, LEVEL_RETEST
  ],
  tactical_muscles: [
    e(["pct_rank"], "Momentum percentile rank", "The 200-bar percentile rank of a PPO(35, 75) computed on a JMA approximation.", "the JMA momentum percentile rank", GMI)
  ],
  macro_aether: [
    e(["weighted_global_z"], "MTF weighted z-score", "0.10 of the 15m, 0.15 of the 1H, 0.25 of the 4H, 0.30 of the daily and 0.20 of the weekly KWW z-score of gold; it includes the 15m timeframe, so it is not a higher-timeframe-only value.", "the multi-timeframe z-score (higher timeframes)", MACRO),
    e(["z_by_timeframe"], "Z-score by timeframe", "The KWW z-score (50 bars) of gold on each of the five timeframes.", null, MACRO),
    e(["alignment_code"], "Z-score sign agreement", "Whether the chart's own z-score and the MTF weighted z-score have the same sign (both positive, both negative, disagree, or one is zero).", "the higher timeframes aligned bullish / bearish", MACRO),
    e(["global_hurst"], "MTF Hurst estimate (R/S, 50)", "The same timeframe weights on a 50-bar rescaled-range Hurst estimate of gold; it reads about 0.52 on a random walk, and nothing in it is a macro quantity.", "the weighted global Hurst (macro regime)", MACRO),
    e(["macro_cycle"], "Dollar and stablecoin momentum filter", "Whether neither the 14-bar rate of change of the 4-hour dollar index nor that of the 4-hour USDT market cap is above zero (flat counts); the 14 bars are the chart's bars, so the lookback changes with the room.", "the macro cycle (risk on / risk off)", MACRO),
    e(["macro_shift", "macro_shift_bars_4h"], "Dollar momentum trend / bars to momentum-slope zero", "The slope angle of a 14-bar regression of that rate of change, averaged over the two series, and a linear projection of when the slope reaches zero: a momentum peak or trough, not a price reversal.", "the macro shift / a macro reversal", MACRO),
    e(["oil_rsi"], "WTI RSI(14)", "The 14-bar RSI of WTI crude oil on the chart's timeframe.", null, MACRO),
    e(["asset_gravity"], "WTI momentum bias", "(RSI(14) of WTI minus 50) over 50, mapped inversely to gold.", "the asset gravity", MACRO),
    e(["consolidation_gravity", "consolidation_gravity_pct"], "Volume-profile skew", "The distance-weighted volume above price against the volume below it in the profile.", "the volume profile's pull (consolidation gravity)", MACRO),
    e(["kinetic_spread", "kinetic_spread_pct"], "Volatility band width", "The width of the plus and minus 1.618 sigma band around the KWW mean (50 bars); the percent is of the lower band, not of price.", "the kinetic band (% of price)", MACRO),
    e(["q_gravity", "q_gravity_pct"], "Unfilled FVG imbalance", "The net inverse-square imbalance of unfilled fair-value gaps above and below price, scaled by 0.618, so it runs from -61.8 to +61.8.", "unfilled fair value gaps pull (q-gravity %)", MACRO),
    e(["smri", "smr_phase"], "Filled-FVG flow index / phase", "The 500-bar min-max position of a leaky sum of filled fair-value-gap mass, and its upper, lower or middle band.", "the smart-money reservoir index", MACRO)
  ],
  gabfx_price_action: [
    e(["in_qm_buy", "in_qm_sell"], "Near Quasimodo level", "True when price is within 1 ATR of a Quasimodo buy or sell line.", "a quasimodo level", GMI),
    e(["in_rbs", "in_sbr"], "Near S/R flip level", "True when price is within 1 ATR of a broken swing line: resistance turned support, or support turned resistance.", "a flip level", GMI)
  ],
  playbook_execution: [
    e(["htf_state"], "Regime filter", "The regime input of the base rules: bullish, bearish, or neutral when return dispersion is high.", "the higher timeframe layer", GMI),
    e(["mtf_state"], "Structure signal", "The structure input of the base rules: a bullish or bearish structure signal, or none.", "the middle layer", GMI),
    e(["ltf_state"], "Volume-delta signal", "The volume-delta input of the base rules, with its momentum.", "the lower layer (order flow)", GMI),
    e(["ext_state"], "Exhaustion flag", "The exhaustion input: momentum decelerating, or the composite stochastic's fast line overextended.", "the extension check", GMI)
  ],
  decision_matrix: [
    COMPOSITE, CONFLICT, GATE,
    e(["branch"], "Signal source rule", "Which rule of the cascade fired: the base rule matrix or one of twelve override rules.", "the decision branch", GMI),
    HIGH_DISPERSION
  ]
};

/** Agent id -> its metric entries, in the order the reading states them. */
export const METRIC_GLOSSARY = Object.freeze(Object.fromEntries(Object.entries(AGENT_METRICS).map(([id, list]) => [id, Object.freeze(list)])));

/** The metric entries of one agent ([] for an agent with no HUD reading: an engine, a desk, the moderator). */
export const metricsOf = (id) => METRIC_GLOSSARY[id] ?? [];

/**
 * The council vocabulary in standard terms (docs/METRIC_NAMING.md section 2). For the UI and the Wiki only: the council
 * prompt and the evidence keys (witness, lean, quorum, long_share) are unchanged.
 */
export const COUNCIL_VOCABULARY = Object.freeze([
  Object.freeze({ term: "Signal source", formerly: "witness", meaning: "A card with a signed score and a weight." }),
  Object.freeze({ term: "Directional score", formerly: "lean", meaning: "A signed score in [-1, 1]; a source takes a side beyond +0.15 or -0.15." }),
  Object.freeze({ term: "Weighted average score", formerly: "quorum score / weighted lean", meaning: "The sum of weight times score over the sum of weights, the weights decayed by 0.9 per hour." }),
  Object.freeze({ term: "Long / short vote share", formerly: "long_share / short_share", meaning: "The weight beyond +0.15 or -0.15 over the directional weight only." }),
  Object.freeze({ term: "Abstention share", formerly: "neutral_share", meaning: "The non-directional weight over all weight." }),
  Object.freeze({ term: "Weighted majority rule", formerly: "quorum (the gate)", meaning: "A side passes with a vote share above 0.5, or with a score of at least 0.15 and a share above the other side's." }),
  Object.freeze({ term: "Rule-Based Composite Score (15m)", formerly: "Mizan Oracle / Mizan witness", meaning: "A fixed blend of two deterministic 15m scores; one of the council's signal sources." })
]);

/**
 * Pure: the Wiki's "Agents & Metrics" page (GET /api/wiki/metrics), generated from the manifests and the glossary so it
 * cannot drift from the code:
 *   { version, glossary_version, agents: [{ id, name, formerly, kind, family, rooms, dismantled, source, metrics }], vocabulary }
 * `dismantled` is { on, why } or null, `why` in English (the manifest's `why_en` where it has one); `source` is the manifest's ({ indicator, pine?, section?, builtin?, candidate? });
 * `metrics` is the agent's glossary list ([] for an engine, the library, a desk and the moderator). Static: no price,
 * account, decision or live state.
 */
export function wikiMetrics() {
  return {
    version: WIKI_METRICS_VERSION,
    glossary_version: METRIC_GLOSSARY_VERSION,
    agents: MANIFESTS.map((x) => ({
      id: x.id, name: x.name, formerly: x.formerly ?? null, kind: x.kind, family: x.family, rooms: [...x.rooms],
      // English only: the manifest's `why_en` where its `why` quotes the owner in Indonesian.
      dismantled: x.dismantled ? { on: x.dismantled.on, why: x.dismantled.why_en ?? x.dismantled.why } : null,
      source: { ...x.source },
      metrics: metricsOf(x.id).map((mm) => ({ field: mm.field, fields: [...mm.fields], label: mm.label, computes: mm.computes, formerly: mm.formerly, source: mm.source }))
    })),
    vocabulary: COUNCIL_VOCABULARY.map((v) => ({ ...v }))
  };
}
