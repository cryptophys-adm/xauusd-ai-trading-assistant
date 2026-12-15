// Phase C3: deterministic plain-language readings of the Pine HUD snapshots
// (local-engines/producer/src/hud-snapshot.mjs). Follows src/webhook-interpretation.mjs:
// codes are decoded exactly as the Pine sources and local engines define them, every
// sentence is plain English, and nothing here is a trade signal.
//
// Each line carries one of three calibration tiers:
// - `verified`: every field it describes is a parity verified field of the snapshot (the
//   AI Worker sets `verified` per field after comparing it with the approved local record
//   of the same candle);
// - `derived` ("computed from verified bars"): the line is a pure formula of closed bars
//   (Camarilla levels and bands, central pivot ranges, trading sessions), and the AI Worker
//   confirmed this candle's own bar equals TradingView's in the parity input check
//   (`bars_verified`). Owner decision 2026-11-06: such lines count as calibrated evidence;
// - neither: an engine internal no TradingView comparator has checked ("not yet calibrated").
// Agents receive the lines, never the raw codes, so they interpret meaning instead of
// echoing identifiers.
//
// The fields a reading uses, their labels and what each computes are listed in src/metric-glossary.mjs (the Wiki's
// source); test/metric-glossary.test.mjs keeps the two equal.
import { TRADE_MANAGEMENT } from "./webhook-interpretation.mjs";

import { HUD_MANIFESTS } from "./indicator-manifests.mjs";

// v3 (MN1, owner 2026-12-15, docs/METRIC_NAMING.md): the sentences use standard quant terms (section 2) and say what the
// code computes (section 3, items 1 to 9). Field names, ids and the calibration tiers are unchanged. A sentence added by
// v3 carries no word the public page's filter refuses (decision 7: ORDER_WORDING of src/public-projection.mjs, and no
// 3-digit number that reads as a price), so "setup", never "entry"; test/metric-glossary.test.mjs MG-5 checks it.
export const HUD_READING_VERSION = "cryptophys.hud-reading.v3";

/**
 * Display names, one per Pine HUD section. Generated from the indicator manifests (P2, src/indicator-manifests.mjs),
 * in manifest order.
 */
export const HUD_NAMES = Object.freeze(Object.fromEntries(HUD_MANIFESTS.map((x) => [x.id, x.name])));
export const HUD_IDS = Object.freeze(Object.keys(HUD_NAMES));
/**
 * The HUD agents that speak in a room ("M15", "H1", "H4", "D1"), from their manifests' rooms. A dismantled
 * agent (owner 2026-11-11) speaks in none; its HUD section stays in the snapshot.
 */
export function hudAgentsIn(room) {
  return HUD_MANIFESTS.filter((x) => x.rooms.includes(room)).map((x) => x.id);
}

// The signal window of the confirmed signal (gate_status).
const R38_GATE = {
  NO_ACTIVE_SETUP: "no buy or sell setup is active",
  BUY_CONFIRMED: "the buy setup is confirmed",
  BUY_WAIT_PRICE: "a buy setup is waiting for price confirmation",
  BUY_WAIT_STRUCTURE: "a buy setup is waiting for its divergence-state confirmation",
  BUY_WAIT_VOLUME: "a buy setup is waiting for volume confirmation",
  BUY_WAIT: "a buy setup is waiting for its last confirmation",
  SELL_CONFIRMED: "the sell setup is confirmed",
  SELL_WAIT_PRICE: "a sell setup is waiting for price confirmation",
  SELL_WAIT_STRUCTURE: "a sell setup is waiting for its divergence-state confirmation",
  SELL_WAIT_VOLUME: "a sell setup is waiting for volume confirmation",
  SELL_WAIT: "a sell setup is waiting for its last confirmation"
};
// The zone filter: the zones are halves of a volume-pivot candle (not ICT order blocks; owner 2026-12-15: "Volume-Pivot
// Zones", never "supply / demand", which names the key-level zones of another page).
const OB_FILTER = {
  "BULL OB PASS": "a qualified bullish volume-pivot zone supports a long",
  "BEAR OB PASS": "a qualified bearish volume-pivot zone supports a short",
  BLOCK_NO_ACTIVE_BULL_OB: "the range-position alignment is up but no active bullish volume-pivot zone exists",
  BLOCK_NO_ACTIVE_BEAR_OB: "the range-position alignment is down but no active bearish volume-pivot zone exists",
  BLOCK_NO_QUALIFIED_BULL_OB: "the range-position alignment is up but no bullish volume-pivot zone is qualified",
  BLOCK_NO_QUALIFIED_BEAR_OB: "the range-position alignment is down but no bearish volume-pivot zone is qualified",
  BLOCK_TREND_UNRESOLVED: "the range-position alignment is mixed, so the zone filter is blocked"
};
// The volume-delta state: a proxy from intrabar candle direction (each intrabar's volume counted as buying when it closed
// up and selling when it closed down) and its 14-bar rolling sum. No footprint (bid/ask) data exists.
const VOLUME_DELTA = {
  "NO LTF DATA": "no intrabar data was available",
  "BULL SQUEEZE": "bullish absorption follow-through: an absorption bar, then a close above its high on positive delta",
  "BEAR SQUEEZE": "bearish absorption follow-through: an absorption bar, then a close below its low on negative delta",
  "BUY WALL LIMIT": "bullish absorption on high relative volume: net selling on a small-bodied bar that closed up or flat",
  "SELL WALL LIMIT": "bearish absorption on high relative volume: net buying on a small-bodied bar that closed down or flat",
  "BULL ABSORPTION": "a bullish delta-price disagreement: net selling, yet the bar closed up or flat",
  "BEAR ABSORPTION": "a bearish delta-price disagreement: net buying, yet the bar closed down or flat",
  "BULLISH CVD DIV": "a bullish delta divergence: a new 10-bar closing low while the 14-bar delta sum rose",
  "BEARISH CVD DIV": "a bearish delta divergence: a new 10-bar closing high while the 14-bar delta sum fell",
  "BUY CONTROL": "net buying (the 14-bar delta sum is positive)",
  "SELL CONTROL": "net selling (the 14-bar delta sum is negative)",
  NEUTRAL: "neutral volume delta"
};
// The composite signal: a fixed-priority rule cascade (first match wins); `branch` is the rule that fired.
const COMPOSITE_SIGNAL = {
  3: "bullish",
  "-3": "bearish",
  4: "an extension state where open risk should be reviewed",
  "-1": "an exhaustion or risk alert",
  2: "preparing for a long",
  0: "wait and observe"
};
const SIGNAL_RULE = {
  initial: "the base rule matrix (no override rule fired)",
  entropy_trap: "the low-volatility, rising-dispersion rule, which sets a neutral signal",
  volume_veto: "the low relative volume rule, which sets a neutral signal inside a zone",
  gabfx_buy: "the support-zone touch with bullish volume-delta confirmation rule", gabfx_sell: "the resistance-zone touch with bearish volume-delta confirmation rule",
  fabio_m1_buy: "the New York continuation above the value area, near a low-volume node, rule", fabio_m1_sell: "the New York continuation below the value area, near a low-volume node, rule",
  fabio_m2_buy: "the failed break below the value area low rule", fabio_m2_sell: "the failed break above the value area high rule",
  jma_long: "the oversold momentum-percentile, inside the value area, rule", jma_short: "the overbought momentum-percentile, inside the value area, rule",
  kin_rev_long: "the projected slope reversal up, below the value area, rule", kin_rev_short: "the projected slope reversal down, above the value area, rule"
};
// The confluence gate: the agreement of the momentum direction, the composite signal and price versus the value area.
const CONFLUENCE_GATE = {
  2: "the momentum direction, the composite signal and price versus the value area all agree on direction",
  1: "it passed, but without full agreement on direction",
  "-1": "it found a conflict between the momentum direction, the composite signal and price versus the value area",
  "-2": "the volume profile is not valid, so it could not be checked",
  0: "it was not active on this candle"
};
const BAND = {
  above_h6: "above the H6 extension", h5_h6: "between H5 and H6", h4_h5: "between H4 and H5 (breakout territory)",
  h3_h4: "between H3 and H4", l3_h3: "inside the H3 to L3 range", l4_l3: "between L4 and L3",
  l5_l4: "between L5 and L4 (breakdown territory)", l6_l5: "between L6 and L5", below_l6: "below the L6 extension"
};
const TF_NAMES = { "15": "15-minute", "60": "1-hour", "240": "4-hour", D: "daily", W: "weekly" };
const CPR_POSITION = { above_tc: "above the top of the central pivot range", below_bc: "below the bottom of the central pivot range", inside: "inside the central pivot range" };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const dir = (v) => (v > 0 ? "bullish" : v < 0 ? "bearish" : "neutral");
const price = (v) => (isNum(v) ? v.toFixed(2) : null);
const fixed = (v, d = 2) => (isNum(v) ? v.toFixed(d) : null);

/**
 * The range-position alignment (cycle_intensity): +3 / -3 when the close is on the same side of the midpoint of its
 * 13-, 34- and 55-bar high-low ranges. It is the common state in a directional move, not a strength measure (item 4).
 */
function alignment(v) {
  return v === 3 ? "price is above the midpoint of its 13-, 34- and 55-bar ranges"
    : v === -3 ? "price is below the midpoint of its 13-, 34- and 55-bar ranges"
      : "price is not on one side of the midpoint of its 13-, 34- and 55-bar ranges";
}

/**
 * The Hurst labels (item 3). The single-window R/S estimate reads about 0.52 on a random walk, so the band between the
 * cuts is "near a random walk", never a trend. `high` is the persistence cut: 0.60 on the chart (R38's own cut), 0.65 on
 * the multi-timeframe estimate (the Pine HUD's).
 */
function hurstLabel(v, high) {
  return v > high ? "persistent, a trending regime" : v < 0.45 ? "anti-persistent, a mean-reverting regime" : "near what a random walk reads, so no persistence either way";
}

// Breakout quality (structure_subtype): the class of the bar that resolved the divergence, from its wick and volume. A
// "suspect" class is a rejection wick or volume at or under its average on that bar, not an observed failed breakout.
const BREAKOUT_QUALITY = {
  1: "a suspect breakout up (a rejection wick or no volume expansion on the break bar), so it resolved bearish",
  2: "a confirmed breakout up, so it resolved bullish",
  3: "a suspect breakdown (a rejection wick or no volume expansion on the break bar), so it resolved bullish",
  4: "a confirmed breakdown, so it resolved bearish"
};

/**
 * The divergence state (d_enc) with its breakout quality: +1 / -1 a regular bullish / bearish divergence, then its
 * resolution (-3 bullish, +3 bearish). Without a breakout class (an agent that carries none, item 6) the resolution is
 * read by its sign instead of "not resolved yet".
 */
function divergenceState(dEnc, subtype = null) {
  if (dEnc === 3 || dEnc === -3) {
    const q = BREAKOUT_QUALITY[subtype];
    return q ? `a divergence resolved by ${q}` : `a divergence that resolved ${dEnc === -3 ? "bullish" : "bearish"}`;
  }
  return dEnc === 1 ? "a bullish divergence" : dEnc === -1 ? "a bearish divergence" : "no active divergence";
}

/**
 * readHud(agentId, { fields, verified, bars_verified }) ->
 *   { agent_id, name, available, lines: [{ text, verified, derived }] }.
 * `verified` is the list of field names the AI Worker confirmed against the approved record;
 * `bars_verified` is true when the AI Worker confirmed this candle's bar against TradingView.
 */
export function readHud(agentId, hud = {}) {
  const f = hud?.fields && typeof hud.fields === "object" ? hud.fields : {};
  const ok = new Set(Array.isArray(hud?.verified) ? hud.verified : []);
  const barsOk = hud?.bars_verified === true;
  const lines = [];
  const add = (text, uses = []) => { if (text) lines.push({ text, verified: uses.length > 0 && uses.every((u) => ok.has(u)), derived: false }); };
  // A statement that is a pure formula of closed bars (no engine internal behind it).
  const addFromBars = (text) => { if (text) lines.push({ text, verified: false, derived: barsOk }); };

  switch (agentId) {
    case "r37_funnel": {
      const buy = f.buy_confirmed === true, sell = f.sell_confirmed === true;
      add(buy ? `The confirmation gate confirmed a buy on this closed candle${f.buy_high_quality ? ", and it passed the volume and depth filter" : ""}.`
        : sell ? `The confirmation gate confirmed a sell on this closed candle${f.sell_high_quality ? ", and it passed the volume and depth filter" : ""}.`
          : "The confirmation gate confirmed neither a buy nor a sell on this closed candle.",
      buy ? ["buy_confirmed", "buy_high_quality"] : sell ? ["sell_confirmed", "sell_high_quality"] : ["buy_confirmed", "sell_confirmed"]);
      if (R38_GATE[f.gate_status]) add(`Its signal window says ${R38_GATE[f.gate_status]}.`);
      // Item 9: the stage flags are raw per-bar tests, true on a bar whether or not a setup is active.
      const tests = [];
      if (f.buy_candidate || f.sell_candidate) tests.push(`a ${f.buy_candidate ? "buy" : "sell"} signal-line cross printed`);
      for (const [key, name] of [["price_confirm", "price"], ["structure_confirm", "divergence-state"], ["volume_pass", "volume"]]) {
        const b = f["buy_" + key] === true, s = f["sell_" + key] === true;
        if (b || s) tests.push(`the ${name} test is true for ${b && s ? "both sides" : b ? "buys" : "sells"}`);
      }
      add(tests.length ? `Per-bar tests on this candle (each is true on its own, with or without an active setup): ${tests.join("; ")}.` : "None of the per-bar confirmation tests is true on this candle.");
      break;
    }
    case "prophet": {
      // The confirmed signal and the momentum direction come from the same snapshot (hud-store passes them in) and
      // are alert fields, so each is verified by parity on its own.
      if (typeof f.buy_confirmed === "boolean" || typeof f.sell_confirmed === "boolean") {
        const buy = f.buy_confirmed === true, sell = f.sell_confirmed === true;
        add(buy ? `Confirmed signal: a confirmed BUY on this closed candle${f.buy_high_quality ? " that also passed the volume and depth filter" : ""}.`
          : sell ? `Confirmed signal: a confirmed SELL on this closed candle${f.sell_high_quality ? " that also passed the volume and depth filter" : ""}.`
            : "Confirmed signal: no buy or sell confirmation on this closed candle.",
        buy ? ["buy_confirmed"] : sell ? ["sell_confirmed"] : ["buy_confirmed", "sell_confirmed"]);
      }
      if (isNum(f.prophet_dir)) {
        add(f.prophet_dir ? `The momentum direction is ${dir(f.prophet_dir)}: the composite stochastic's sign, with no divergence against it.` : "The momentum direction is neutral: the composite stochastic is flat, or a divergence contradicts its sign.", ["prophet_dir"]);
      }
      add(`The divergence state shows ${divergenceState(f.d_enc, f.structure_subtype)}.`, ["d_enc", "structure_subtype"]);
      // A code the indicator does not assign (2 and -2 were decoded until MN1; item 2) reads as "not reported", as the
      // alert reading does (webhook-interpretation.mjs), so the field's line stays and stays verifiable.
      if (TRADE_MANAGEMENT[f.t_enc]) add(`The management state is ${TRADE_MANAGEMENT[f.t_enc]}.`, ["t_enc"]);
      else if (isNum(f.t_enc)) add("The management state is not reported: its code is not one the indicator assigns.", ["t_enc"]);
      // The signal window of the same snapshot, with the range-position alignment, in one line.
      if (R38_GATE[f.gate_status]) {
        const risk = f.t_enc === 4 ? "; the management state calls for cutting longs, as the divergence resolved bearish" : f.t_enc === 3 ? "; a reversal is being watched" : "";
        add(`Signal window: ${R38_GATE[f.gate_status]}, and ${alignment(f.cycle_intensity)}${risk}.`);
      } else add(`On the range-position alignment, ${alignment(f.cycle_intensity)}.`);
      const parts = [];
      if (isNum(f.kww_zscore)) parts.push(`the price z-score (KWW-weighted, 50 bars) is ${fixed(f.kww_zscore)}`);
      if (isNum(f.hurst)) parts.push(`the Hurst exponent (rescaled-range estimate) is ${fixed(f.hurst)} (${hurstLabel(f.hurst, 0.6)})`);
      if (isNum(f.efficiency_ratio)) parts.push(`the efficiency ratio (Kaufman, 14) is ${fixed(f.efficiency_ratio)} (${f.efficiency_ratio > 0.5 ? "efficient, directional movement" : "noisy movement"})`);
      if (isNum(f.volume_ratio)) parts.push(`relative volume is ${fixed(f.volume_ratio)} times its 20-bar average (capped at 2)`);
      if (parts.length) add(`Regime statistics: ${parts.join("; ")}.`);
      if (isNum(f.oscillator_fast) && isNum(f.oscillator_slow)) add(`The composite stochastic's fast line is ${fixed(f.oscillator_fast)} against its signal line at ${fixed(f.oscillator_slow)}, so momentum is ${f.oscillator_fast > f.oscillator_slow ? "rising" : "falling"}.`);
      break;
    }
    case "trade_management": {
      if (isNum(f.prophet_dir) || isNum(f.gmi_dir)) {
        add(`The momentum direction is ${dir(f.prophet_dir)} and the composite signal's direction is ${dir(f.gmi_dir)}${f.conflict ? ", and the conflict flag is set" : ""}.`, ["prophet_dir", "gmi_dir", "conflict"]);
      }
      if (CONFLUENCE_GATE[f.gate] !== undefined) add(`The confluence gate reports that ${CONFLUENCE_GATE[f.gate]}.`, ["gate"]);
      add(`For setup readiness, ${alignment(f.cycle_intensity)}${isNum(f.kww_zscore) ? ` and the price z-score is ${fixed(f.kww_zscore)}` : ""}.`);
      if (OB_FILTER[f.ob_filter_status]) add(`The zone filter says ${OB_FILTER[f.ob_filter_status]}.`);
      if (isNum(f.active_bull_ob) && isNum(f.active_bear_ob)) add(`There are ${f.active_bull_ob} active bullish and ${f.active_bear_ob} active bearish volume-pivot zones.`);
      add(f.buy_trade_ready ? "A long zone setup is ready on the zone rules." : f.sell_trade_ready ? "A short zone setup is ready on the zone rules." : "No zone setup is ready on the zone rules.");
      break;
    }
    case "interstellar_eyes": {
      const bands = f.band && typeof f.band === "object" ? f.band : {};
      for (const [tf, band] of Object.entries(bands)) {
        const levels = f.camarilla?.[tf];
        if (!BAND[band] || !levels) continue;
        addFromBars(`On the ${TF_NAMES[tf] ?? tf} Camarilla levels, price ${price(f.close)} is ${BAND[band]} (H4 ${price(levels.h4)}, H3 ${price(levels.h3)}, L3 ${price(levels.l3)}, L4 ${price(levels.l4)}).`);
      }
      break;
    }
    case "kinetic_engine": {
      if (isNum(f.theta)) add(`The regression slope angle is ${fixed(f.theta)} degrees, with a slope change of ${fixed(f.omega)} per bar and a slope acceleration of ${fixed(f.alpha)}.`);
      if (isNum(f.omega) && isNum(f.theta)) add(Math.sign(f.omega) === Math.sign(f.theta) || f.omega === 0 ? "The slope is still steepening in its own direction." : "The slope is flattening against its own direction, an early sign of a turn.");
      // Item 5: a dispersion measure (the coefficient of variation of absolute one-bar returns), not entropy.
      if (isNum(f.entropy)) add(`Return dispersion (the coefficient of variation of absolute returns, 50 bars) is ${fixed(f.entropy)}, ${f.is_chaos ? "at or above 0.80, the high-dispersion regime" : "below 0.80, so not the high-dispersion regime"}.`);
      break;
    }
    case "fabio_amt": {
      if (isNum(f.vah) && isNum(f.val)) {
        const where = isNum(f.close) ? (f.close > f.vah ? "above the value area (bullish imbalance)" : f.close < f.val ? "below the value area (bearish imbalance)" : "inside the value area (balance)") : null;
        add(`The volume profile's value area runs from ${price(f.val)} to ${price(f.vah)} with the point of control at ${price(f.poc)}${where ? `; price is ${where}` : ""}.`);
      }
      if (VOLUME_DELTA[f.footprint_status]) add(`The volume-delta state shows ${VOLUME_DELTA[f.footprint_status]}.`);
      break;
    }
    case "chronos_matrix": {
      const sessions = [f.session_tokyo && "Tokyo", f.session_london && "London", f.session_new_york && "New York"].filter(Boolean);
      addFromBars(sessions.length ? `Active sessions on this candle: ${sessions.join(" and ")}.` : "No major session is active on this candle.");
      for (const [key, name] of [["daily_cpr", "daily"], ["weekly_cpr", "weekly"]]) {
        const c = f[key];
        if (c && CPR_POSITION[c.position]) addFromBars(`Price is ${CPR_POSITION[c.position]} of the ${name} pivot (pivot ${price(c.pivot)}, range ${price(c.bc)} to ${price(c.tc)}).`);
      }
      if (COMPOSITE_SIGNAL[f.verdict] !== undefined) add(`The composite signal for this candle is ${COMPOSITE_SIGNAL[f.verdict]}.`, ["verdict"]);
      break;
    }
    case "aegis_footprint": {
      add(`The divergence state shows ${divergenceState(f.d_enc)}.`, ["d_enc"]);
      if (VOLUME_DELTA[f.footprint_status]) add(`The volume-delta state shows ${VOLUME_DELTA[f.footprint_status]}.`);
      const zones = [f.in_bull_order_block && "a bullish volume-pivot zone", f.in_bear_order_block && "a bearish volume-pivot zone", f.in_bull_mitigation && "a retest from above of a broken high-volume level", f.in_bear_mitigation && "a retest from below of a broken high-volume level"].filter(Boolean);
      if ("in_bull_order_block" in f) add(zones.length ? `Price is touching ${zones.join(" and ")}.` : "Price is not touching any volume-pivot zone or broken high-volume level.");
      if (f.volume_veto) add("The low relative volume flag is set: the last three bars average under 35% of the 20-bar mean volume.");
      break;
    }
    case "grid_bot_protocol": {
      // Ported 2026-11-07 (Mizan cshi_engine and GMI's deploy status). Grid levels are Reasoner output.
      // Never verified: its comparator identity (gmi_hud) was retired in S4 (2026-11-28).
      const STATUS = {
        muddy_waters_on: "high-dispersion chop, where a range strategy may run",
        toxic_chop_off: "too erratic for a range strategy",
        optimal_on: "optimal for a range strategy",
        trending_off: "trending or inactive, so a range strategy should stay off"
      };
      if (isNum(f.cshi_viability)) add(`The range-activity percentile is ${fixed(f.cshi_viability)} percent, so the grid suitability class is ${STATUS[f.deploy_status] ?? "not classified"}.`, ["cshi_viability", "deploy_status_code"]);
      break;
    }
    case "supertrend": {
      // P6: a pure formula of the chart's closed bars (ta.supertrend(3, 10)).
      if (f.direction === 1 || f.direction === -1) {
        const up = f.direction === 1;
        addFromBars(`Supertrend (factor ${f.factor ?? 3}, ATR ${f.atr_period ?? 10}) is ${up ? "bullish" : "bearish"}, with its line at ${price(f.line)} ${up ? "below" : "above"} price${isNum(f.distance_atr) ? `, ${fixed(Math.abs(f.distance_atr))} ATR away` : ""}.`);
        addFromBars(f.flipped ? `It flipped ${up ? "bullish" : "bearish"} on this closed candle.` : `It has held this side for ${f.bars_since_flip} closed candles since its last flip.`);
      }
      break;
    }
    case "order_blocks": {
      // P6: the zones the R38 zone filter tracks (halves of a volume-pivot candle) and GMI's zone touches.
      if (isNum(f.active_bull) || isNum(f.active_bear)) add(`Active volume-pivot zones: ${f.active_bull ?? 0} bullish and ${f.active_bear ?? 0} bearish.`);
      if (isNum(f.bull_top) && isNum(f.bull_bottom)) add(`The best bullish volume-pivot zone runs from ${price(f.bull_bottom)} to ${price(f.bull_top)}${isNum(f.close) ? `, ${f.close >= f.bull_bottom && f.close <= f.bull_top ? "with price inside it" : f.close > f.bull_top ? "below price" : "above price"}` : ""}.`);
      if (isNum(f.bear_top) && isNum(f.bear_bottom)) add(`The best bearish volume-pivot zone runs from ${price(f.bear_bottom)} to ${price(f.bear_top)}${isNum(f.close) ? `, ${f.close >= f.bear_bottom && f.close <= f.bear_top ? "with price inside it" : f.close < f.bear_bottom ? "above price" : "below price"}` : ""}.`);
      if (isNum(f.bull_target) || isNum(f.bear_target)) add(`The next opposite zone to aim at is ${isNum(f.bull_target) ? `${price(f.bull_target)} for longs` : ""}${isNum(f.bull_target) && isNum(f.bear_target) ? " and " : ""}${isNum(f.bear_target) ? `${price(f.bear_target)} for shorts` : ""}.`);
      if (OB_FILTER[f.filter_status]) add(`The zone filter says ${OB_FILTER[f.filter_status]}.`);
      const inside = [f.in_bull_order_block && "a bullish volume-pivot zone", f.in_bear_order_block && "a bearish volume-pivot zone", f.in_bull_mitigation && "a retest from above of a broken high-volume level", f.in_bear_mitigation && "a retest from below of a broken high-volume level"].filter(Boolean);
      if (typeof f.in_bull_order_block === "boolean") add(inside.length ? `On the zone-touch tests, price is touching ${inside.join(" and ")}.` : "On the zone-touch tests, price is touching no volume-pivot zone or broken high-volume level.");
      break;
    }
    case "tactical_muscles": {
      if (isNum(f.pct_rank)) add(`The momentum percentile rank (a PPO's rolling percentile rank) is ${f.pct_rank}, ${f.pct_rank >= 90 ? "an overbought extreme" : f.pct_rank <= 10 ? "an oversold extreme" : "away from the extremes"}.`);
      break;
    }
    case "macro_aether": {
      if (isNum(f.weighted_global_z)) {
        // The weighted z includes the 15m timeframe, so it is a multi-timeframe value, not a higher-timeframe one.
        const align = { 1: "both are positive (price above its weighted mean on both)", "-1": "both are negative (price below its weighted mean on both)", 2: "their signs disagree", 0: "one of them is zero" }[f.alignment_code] ?? "the sign agreement is not resolved";
        add(`The multi-timeframe weighted z-score is ${fixed(f.weighted_global_z)}; against the chart's own z-score, ${align}.`);
      }
      const z = f.z_by_timeframe && typeof f.z_by_timeframe === "object" ? Object.entries(f.z_by_timeframe).filter(([, v]) => isNum(v)) : [];
      if (z.length) add(`Per timeframe the z-scores are ${z.map(([k, v]) => `${{ M15: "15-minute", H1: "1-hour", H4: "4-hour", D1: "daily", W1: "weekly" }[k] ?? k} ${fixed(v)}`).join(", ")}.`);
      if (isNum(f.global_hurst)) add(`The multi-timeframe Hurst estimate (rescaled-range, 50 bars) is ${fixed(f.global_hurst)}, ${hurstLabel(f.global_hurst, 0.65)}.`);
      // Item 7: "risk_on" is "neither rate of change above zero" (flat counts), over 14 bars of this chart.
      if (f.macro_cycle) add(`The dollar and stablecoin momentum filter (the 14-bar rate of change, on this chart's bars, of the 4-hour dollar index and USDT market cap) reads ${f.macro_cycle === "risk_on" ? "neither rising (falling or flat), which favours gold" : "at least one rising, a headwind for gold"}.`);
      if (f.macro_shift) {
        const shift = { reversal_due: isNum(f.macro_shift_bars_4h) ? `its slope is projected to reach zero in about ${f.macro_shift_bars_4h} four-hour bars (a momentum peak or trough, not a price reversal)` : "its slope is projected to reach zero (a momentum peak or trough, not a price reversal)", stagnant: "its slope is not changing", accelerating_dollar_up: "it is accelerating up, against gold", accelerating_dollar_down: "it is accelerating down, in favour of gold", neutral: "it is neutral" }[f.macro_shift];
        if (shift) add(`On the dollar momentum trend (the slope of the dollar index and USDT rate of change), ${shift}.`);
      }
      if (f.asset_gravity && isNum(f.oil_rsi)) add(`WTI oil has an RSI(14) of ${fixed(f.oil_rsi, 1)} on this timeframe, so the WTI momentum bias reads ${{ bias_price_down: "a bias for gold to fall", bias_price_up: "a bias for gold to rise", neutral: "neutral" }[f.asset_gravity]}.`);
      if (f.consolidation_gravity && isNum(f.consolidation_gravity_pct)) add(`The volume-profile skew is ${{ bullish_pull: "upward (more volume above price)", bearish_pull: "downward (more volume below price)", balanced: "balanced" }[f.consolidation_gravity]} (${f.consolidation_gravity_pct > 0 ? "+" : ""}${fixed(f.consolidation_gravity_pct, 1)}%).`);
      // Item 8: the percent's base is the lower band, not price.
      if (isNum(f.kinetic_spread)) add(`The volatility band (around the weighted mean, 50 bars) is ${fixed(f.kinetic_spread, 2)} wide${isNum(f.kinetic_spread_pct) ? `, ${fixed(f.kinetic_spread_pct, 2)}% of its lower band` : ""}.`);
      // Item 8: the imbalance is scaled by 0.618, so it runs from -61.8 to +61.8.
      if (f.q_gravity) add(`The unfilled fair-value-gap imbalance leans ${{ pull_up: "up (more unfilled gap mass above price)", pull_down: "down (more unfilled gap mass below price)", balanced: "neither way" }[f.q_gravity]}${isNum(f.q_gravity_pct) ? ` (${fixed(f.q_gravity_pct, 1)} on a scale that tops out at 61.8)` : ""}.`);
      if (f.smr_phase && isNum(f.smri)) add(`The filled fair-value-gap flow index is ${fixed(f.smri, 1)}% of its long-window range, ${{ mark_up: "its upper phase", mark_down: "its lower phase", equilibrium: "mid-range" }[f.smr_phase]}.`);
      break;
    }
    case "gabfx_price_action": {
      const zones = [f.in_qm_buy && "a Quasimodo buy level", f.in_qm_sell && "a Quasimodo sell level", f.in_rbs && "a resistance-turned-support level", f.in_sbr && "a support-turned-resistance level"].filter(Boolean);
      add(zones.length ? `Price is within one ATR of ${zones.join(" and ")}.` : "Price is not near any active Quasimodo or S/R flip level.");
      break;
    }
    case "playbook_execution": {
      const htf = { 1: "bullish", "-1": "bearish", 0: "neutral because return dispersion is high" }[f.htf_state];
      const mtf = { 1: "a bullish structure signal", "-1": "a bearish structure signal", 0: "no structure signal" }[f.mtf_state];
      const ltf = { 2: "a strong bullish volume-delta signal", "-2": "a strong bearish volume-delta signal", 1: "bullish volume delta with rising momentum", "-1": "bearish volume delta with falling momentum", 0: "no volume-delta signal" }[f.ltf_state];
      const ext = { 1: "momentum is decelerating", 2: "the composite stochastic's fast line is overextended", 0: "no exhaustion flag" }[f.ext_state];
      if (htf || mtf || ltf) add(`Signal layers: the regime filter is ${htf ?? "not reported"}, the structure layer shows ${mtf ?? "nothing"}, and the volume-delta layer shows ${ltf ?? "nothing"}.`);
      if (ext) add(`Exhaustion check: ${ext}.`);
      break;
    }
    case "decision_matrix": {
      if (COMPOSITE_SIGNAL[f.verdict] !== undefined) add(`The composite signal is ${COMPOSITE_SIGNAL[f.verdict]}${f.conflict ? ", neutralised by the conflict flag" : ""}.`, ["verdict", "conflict"]);
      if (CONFLUENCE_GATE[f.gate] !== undefined) add(`The confluence gate reports that ${CONFLUENCE_GATE[f.gate]}.`, ["gate"]);
      if (SIGNAL_RULE[f.branch]) add(`The signal came from ${SIGNAL_RULE[f.branch]}.`);
      // Item 5: the flag is informational; it never changes the composite signal by itself.
      add(f.is_chaos ? "The high-dispersion regime flag is set (return dispersion at or above 0.80); it is informational and does not change the composite signal by itself." : "The high-dispersion regime flag is not set.");
      break;
    }
    default:
      break;
  }
  return { agent_id: agentId, name: HUD_NAMES[agentId] ?? agentId, version: HUD_READING_VERSION, available: lines.length > 0, lines };
}

/** Calibration counts of one reading: { verified_lines, derived_lines, total_lines }. */
export function calibrationCounts(lines) {
  const list = Array.isArray(lines) ? lines : [];
  return {
    verified_lines: list.filter((l) => l?.verified).length,
    derived_lines: list.filter((l) => !l?.verified && l?.derived).length,
    total_lines: list.length
  };
}

/** Calibrated statements: verified by parity or computed from verified bars. */
export const calibratedLines = (c) => (Number(c?.verified_lines) || 0) + (Number(c?.derived_lines) || 0);

/** One plain sentence for a calibration count, or `none` when nothing is calibrated. */
export function calibrationNote(c, none = "not yet calibrated") {
  const v = Number(c?.verified_lines) || 0, d = Number(c?.derived_lines) || 0, t = c?.total_lines;
  if (!v && !d) return none;
  const parts = [];
  if (v) parts.push(`${v} verified by parity`);
  if (d) parts.push(`${d} computed from verified bars`);
  return `${parts.join(", ")} (of ${t} statement${t === 1 ? "" : "s"})`;
}

/** Verified field names of one HUD: parity fields equal to the approved local record. */
export function verifiedFields(hud, approvedComparable) {
  const out = [];
  if (!hud?.parity || !approvedComparable) return out;
  for (const [field, path] of Object.entries(hud.parity)) {
    const [source, key] = String(path).split(".");
    const approved = approvedComparable?.[source];
    if (approved && key in approved && approved[key] === hud.fields?.[field]) out.push(field);
  }
  return out;
}
