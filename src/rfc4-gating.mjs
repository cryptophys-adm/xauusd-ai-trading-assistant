// PR-RFC4 pure record-only gating & telemetry library (#894, split from #798).
//
// Status: pure / unwired module behind RFC4_GATING_MODE ("off" | "record", code default "off").
// Per AGENTS.md (Record-only stores) and docs/NO_SHADOW_PLAN.md:
//   - No live decision, guardrail, council, Omega, EA or mode-selector path reads this module.
//   - No wrangler.jsonc var, ENGINE_CODE module, or V14 behaviour hash is changed.
//   - All outputs are strictly price-free (counts, ratios, R multiples, ATR multiples, enum labels).
//
// Covers the remaining candidate PR-RFC4 rules from #894:
//   1. Caution dynamic risk haircut (-20%..-25% per active caution, floor 0.50x, >= 3 cautions -> WAIT)
//      plus supplemental RFC4 cautions (opposing 1H/4H PRZ, SMC location stretch, low R^2 / thin market).
//   2. 3-of-3 Institutional Auction Exhaustion veto (Guardrail B candidate).
//   3. 4-pillar orthogonal grading (Grade A++ / A / B / WAIT), tiered sizing (0.50x..1.25x),
//      and defensive 0.50x Dual-Chaotic sizing.
//   4. D6 Fast-Track microstructure trigger (Lens B reclaimed sweep <= 15m + aligned GMI absorption/squeeze
//      at OB/LVN/PRZ), guarded by Lens B spread_spike / rollover (D8).
//   5. Post-entry telemetry tightening advisory (Exit Cross +, opposing PRZ, opposite CHoCH+) —
//      profit-locked positions only, advisory only (never widens/removes SL; obeys #734 & ADR-0020 am.4).
//   6. Cost-adjusted meta-labeling expectancy gate E[R] = p_win * R_net - (1 - p_win),
//      gated strictly on calibrated model metrics (ECE <= 0.05, PBO <= 0.25).

export const RFC4_GATING_VERSION = "cryptophys.rfc4-gating.v1";
export const RFC4_GATING_MODES = Object.freeze(["off", "record"]);

export const RFC4_DEFAULTS = Object.freeze({
  caution_step: 0.20,
  caution_step_min: 0.20,
  caution_step_max: 0.25,
  caution_floor: 0.50,
  caution_wait_threshold: 3,
  smc_premium_extreme_pct: 95,
  smc_discount_extreme_pct: 5,
  smc_premium_stretch_min: 70,
  smc_discount_stretch_max: 30,
  min_trend_r2: 0.40,
  dual_chaotic_cap: 0.50,
  fast_track_max_age_min: 15,
  meta_max_ece: 0.05,
  meta_max_pbo: 0.25,
  min_confidence_floor: 0.50,
  grade_a_plus_confidence: 0.75,
});

const TREND_PLAYBOOKS = new Set([
  "zone_pullback",
  "breakout_retest",
  "orb_breakout",
  "trend_confirmation",
]);

const FAST_TRACK_LEVEL_KINDS = new Set(["ob", "lvn", "prz", "order_block", "harmonic_prz"]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const normDir = (d) => {
  if (d === 1 || d === "BUY" || d === "long" || d === "bullish") return 1;
  if (d === -1 || d === "SELL" || d === "short" || d === "bearish") return -1;
  return 0;
};

/** RFC4_GATING_MODE: "off" (default) | "record". Never returns "on" in this record-only phase. */
export function rfc4GatingMode(env) {
  const v = String(env?.RFC4_GATING_MODE ?? "off").trim().toLowerCase();
  return v === "record" ? "record" : "off";
}

/**
 * Computes supplemental RFC4 cautions (price-free identifiers) for a candidate side.
 * @param {number|string} direction - 1/"BUY" or -1/"SELL"
 * @param {object} ctx
 * @returns {string[]}
 */
export function supplementalRfc4Cautions(direction, ctx = {}) {
  const dir = normDir(direction);
  if (!dir) return [];
  const out = [];

  if (ctx.opposing_harmonic_prz_htf === true) {
    out.push("opposing_harmonic_prz_htf");
  }

  const pct = ctx.smc_position_pct;
  if (finite(pct)) {
    if (
      dir === 1 &&
      pct >= RFC4_DEFAULTS.smc_premium_stretch_min &&
      pct <= RFC4_DEFAULTS.smc_premium_extreme_pct
    ) {
      out.push("smc_location_stretch_premium");
    } else if (
      dir === -1 &&
      pct >= RFC4_DEFAULTS.smc_discount_extreme_pct &&
      pct <= RFC4_DEFAULTS.smc_discount_stretch_max
    ) {
      out.push("smc_location_stretch_discount");
    }
  }

  const playbook = String(ctx.playbook ?? "").trim().toLowerCase();
  const lowR2Trend =
    finite(ctx.trend_strength_r2) &&
    ctx.trend_strength_r2 < RFC4_DEFAULTS.min_trend_r2 &&
    TREND_PLAYBOOKS.has(playbook);
  if (lowR2Trend || ctx.lens_b_thin_market === true) {
    out.push(lowR2Trend ? "low_trend_quality_r2" : "lens_b_thin_market");
  }

  return out;
}

/**
 * 1. Caution Dynamic Risk Haircut.
 * Each active caution reduces risk by `step` (20%..25%, default 20%), floored at 0.50x.
 * When active caution count >= 3, forces `should_wait: true` and `multiplier: 0`.
 */
export function cautionHaircut(existingCautions = [], direction = 0, ctx = {}, opts = {}) {
  const base = Array.isArray(existingCautions)
    ? existingCautions.filter((c) => typeof c === "string" && c.trim().length > 0)
    : [];
  const extra = supplementalRfc4Cautions(direction, ctx);
  const all = [...new Set([...base, ...extra])];
  const step = clamp(
    finite(opts.step) ? opts.step : RFC4_DEFAULTS.caution_step,
    RFC4_DEFAULTS.caution_step_min,
    RFC4_DEFAULTS.caution_step_max,
  );
  const floor = finite(opts.floor) ? opts.floor : RFC4_DEFAULTS.caution_floor;
  const waitThreshold = Number.isInteger(opts.waitThreshold)
    ? opts.waitThreshold
    : RFC4_DEFAULTS.caution_wait_threshold;

  const count = all.length;
  if (count >= waitThreshold) {
    return {
      active_count: count,
      cautions: all,
      supplemental: extra,
      step,
      multiplier: 0,
      should_wait: true,
      reason: "caution_threshold_exceeded",
    };
  }
  const raw = 1 - count * step;
  const multiplier = count === 0 ? 1 : r4(Math.max(floor, raw));
  return {
    active_count: count,
    cautions: all,
    supplemental: extra,
    step,
    multiplier,
    should_wait: false,
    reason: count === 0 ? "no_cautions" : "caution_haircut_applied",
  };
}

/**
 * 2. 3-of-3 Institutional Auction Exhaustion Veto (Guardrail B candidate).
 * Fires ONLY when all three conditions hold simultaneously against `direction`:
 *   (1) SMC 50-bar trailing swing extreme (>95% for BUY, <5% for SELL)
 *   (2) Opposing GMI absorption / wall limit on 15m or 1H
 *   (3) Opposing active Harmonic PRZ (D_IN_PRZ / REVERSAL_CONFIRMED) OR strong opposing supply/demand zone
 */
export function auctionExhaustionVeto(direction, ctx = {}) {
  const dir = normDir(direction);
  if (!dir) {
    return {
      vetoed: false,
      count: 0,
      conditions: {
        smc_extreme: false,
        gmi_opposing_absorption: false,
        opposing_prz_or_supply: false,
      },
      reason: "invalid_direction",
    };
  }

  const pct = ctx.smc_position_pct;
  const smcExtreme =
    finite(pct) &&
    (dir === 1
      ? pct > RFC4_DEFAULTS.smc_premium_extreme_pct
      : pct < RFC4_DEFAULTS.smc_discount_extreme_pct);

  const gmiSide = normDir(ctx.gmi_absorption_dir);
  const gmiOpposingAbsorption =
    ctx.gmi_opposing_absorption === true ||
    (gmiSide === -dir && ctx.gmi_absorption_active !== false);

  const przDir = normDir(ctx.harmonic_prz_dir);
  const przState = String(ctx.harmonic_prz_state ?? "").trim().toUpperCase();
  const activePrzAgainst =
    przDir === -dir && (przState === "D_IN_PRZ" || przState === "REVERSAL_CONFIRMED");
  const opposingPrzOrSupply =
    activePrzAgainst || ctx.strong_opposing_zone === true;

  const count =
    (smcExtreme ? 1 : 0) +
    (gmiOpposingAbsorption ? 1 : 0) +
    (opposingPrzOrSupply ? 1 : 0);
  const vetoed = count === 3;

  return {
    vetoed,
    count,
    conditions: {
      smc_extreme: smcExtreme,
      gmi_opposing_absorption: gmiOpposingAbsorption,
      opposing_prz_or_supply: opposingPrzOrSupply,
    },
    reason: vetoed ? "auction_exhaustion_3_of_3" : "clear",
  };
}

/**
 * 3. Meta-Labeling Cost-Adjusted Expectancy Gate.
 * E[R] = p_win * R_net - (1 - p_win) * 1.0
 * Refuses to gate unless the probability source passes calibration (ECE <= 0.05, PBO <= 0.25).
 */
export function evaluateMetaExpectancy(input = {}) {
  const calibrated = input.calibrated === true;
  const ece = input.ece;
  const pbo = input.pbo;
  const pWin = input.p_win;
  const rNet = input.r_net;

  if (!calibrated || !finite(ece) || !finite(pbo)) {
    return {
      eligible: false,
      pass: null,
      expected_r: null,
      reason: "uncalibrated_model",
    };
  }
  if (ece > RFC4_DEFAULTS.meta_max_ece || pbo > RFC4_DEFAULTS.meta_max_pbo) {
    return {
      eligible: false,
      pass: null,
      expected_r: null,
      reason: "calibration_gate_failed",
    };
  }
  if (!finite(pWin) || pWin < 0 || pWin > 1 || !finite(rNet) || rNet <= 0) {
    return {
      eligible: false,
      pass: null,
      expected_r: null,
      reason: "invalid_expectancy_inputs",
    };
  }

  const expectedR = r4(pWin * rNet - (1 - pWin));
  return {
    eligible: true,
    pass: expectedR > 0,
    expected_r: expectedR,
    reason: expectedR > 0 ? "positive_net_expectancy" : "non_positive_net_expectancy",
  };
}

/**
 * 4. 4-Pillar Orthogonal Grading, Tiered Sizing (0.50x..1.25x) & Defensive 0.50x Dual-Chaotic Sizing.
 */
export function evaluateTieredSizing(input = {}) {
  const pillars = input.pillars ?? {};
  const pillarFlags = {
    order_flow_auction: Boolean(pillars.order_flow_auction),
    structure_location: Boolean(pillars.structure_location),
    target_geometry: Boolean(pillars.target_geometry),
    htf_macro: Boolean(pillars.htf_macro),
  };
  const alignedCount = Object.values(pillarFlags).filter(Boolean).length;
  const confidence = finite(input.confidence) ? input.confidence : null;
  const counterAbsorption = input.counter_absorption === true;
  const dualChaotic = input.h1_chaotic === true && input.m15_chaotic === true;
  const anyChaotic = input.h1_chaotic === true || input.m15_chaotic === true;
  const mode = String(input.mode ?? "intraday").trim().toLowerCase();
  const caution = input.caution ?? { active_count: 0, multiplier: 1, should_wait: false };
  const meta = input.meta ?? { eligible: false, pass: null };
  const vetoed = input.vetoed === true;

  if (vetoed) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "exhaustion_veto",
    };
  }
  if (caution.should_wait === true) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "caution_threshold_exceeded",
    };
  }
  if (alignedCount < 2) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "insufficient_orthogonal_pillars",
    };
  }
  if (counterAbsorption) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "counter_absorption",
    };
  }
  if (confidence != null && confidence < RFC4_DEFAULTS.min_confidence_floor) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "below_confidence_floor",
    };
  }
  if (meta.eligible === true && meta.pass === false) {
    return {
      grade: "WAIT",
      aligned_pillars: alignedCount,
      pillars: pillarFlags,
      base_multiplier: 0,
      final_multiplier: 0,
      prefer_limit_first: false,
      dual_chaotic: dualChaotic,
      reason: "non_positive_meta_expectancy",
    };
  }

  let grade = "B";
  let baseMult = 0.50;
  let preferLimitFirst = false;

  if (dualChaotic) {
    // Defensive Dual-Chaotic: do not hard-block; cap at 0.50x + prefer limit_first.
    grade = "B";
    baseMult = RFC4_DEFAULTS.dual_chaotic_cap;
    preferLimitFirst = true;
  } else if (
    alignedCount === 4 &&
    !anyChaotic &&
    caution.active_count === 0 &&
    confidence != null &&
    confidence >= RFC4_DEFAULTS.grade_a_plus_confidence &&
    (mode === "intraday" || mode === "range")
  ) {
    grade = "A++";
    baseMult = 1.25;
  } else if (alignedCount >= 3 && !anyChaotic) {
    grade = "A";
    baseMult = 1.00;
  } else {
    grade = "B";
    baseMult = alignedCount >= 3 ? 0.75 : 0.50;
    if (anyChaotic) preferLimitFirst = true;
  }

  const cautionMult = finite(caution.multiplier) ? caution.multiplier : 1;
  let finalMult = r4(baseMult * cautionMult);
  if (finalMult > 0) {
    finalMult = r4(Math.max(RFC4_DEFAULTS.caution_floor, finalMult));
  }
  if (dualChaotic) {
    finalMult = r4(Math.min(RFC4_DEFAULTS.dual_chaotic_cap, finalMult));
  }

  return {
    grade,
    aligned_pillars: alignedCount,
    pillars: pillarFlags,
    base_multiplier: baseMult,
    final_multiplier: finalMult,
    prefer_limit_first: preferLimitFirst,
    dual_chaotic: dualChaotic,
    reason: dualChaotic ? "defensive_dual_chaotic" : `grade_${grade.toLowerCase()}`,
  };
}

/**
 * 5. D6 Fast-Track Microstructure Trigger (guarded by D8 spread_spike / rollover).
 * Allows Lens B reclaimed sweep (<= 15m) + aligned GMI absorption/squeeze at OB/LVN/PRZ
 * to act as a fast confirmation alternative to the 5m candle trigger.
 */
export function evaluateD6FastTrack(direction, ctx = {}) {
  const dir = normDir(direction);
  if (!dir) return { qualified: false, blocked_by_d8: false, reason: "invalid_direction" };

  const blockedByD8 = ctx.lens_b_spread_spike === true || ctx.rollover_window === true;
  if (blockedByD8) {
    return {
      qualified: false,
      blocked_by_d8: true,
      reason: ctx.lens_b_spread_spike === true ? "d8_spread_spike" : "d8_rollover_window",
    };
  }

  const sweepAligned =
    ctx.lens_b_reclaimed_sweep === true &&
    normDir(ctx.lens_b_sweep_dir) === dir &&
    finite(ctx.lens_b_sweep_age_min) &&
    ctx.lens_b_sweep_age_min >= 0 &&
    ctx.lens_b_sweep_age_min <= RFC4_DEFAULTS.fast_track_max_age_min;

  const gmiAligned =
    (ctx.gmi_absorption === true || ctx.gmi_squeeze === true) &&
    normDir(ctx.gmi_dir) === dir;

  const levelKind = String(ctx.key_level_kind ?? "").trim().toLowerCase();
  const atKeyLevel = FAST_TRACK_LEVEL_KINDS.has(levelKind);

  const qualified = sweepAligned && gmiAligned && atKeyLevel;
  const missing = [];
  if (!sweepAligned) missing.push("lens_b_reclaimed_sweep");
  if (!gmiAligned) missing.push("gmi_absorption_or_squeeze");
  if (!atKeyLevel) missing.push("key_level_ob_lvn_prz");

  return {
    qualified,
    blocked_by_d8: false,
    sweep_aligned: sweepAligned,
    gmi_aligned: gmiAligned,
    at_key_level: atKeyLevel,
    reason: qualified ? "fast_track_confirmed" : `missing:${missing.join(",")}`,
  };
}

/**
 * 6. Post-Entry Telemetry Tightening Advisory (src/position-manager.mjs candidate).
 * Strictly advisory and active ONLY when the open position already has profit locked
 * (ADR-0020 amendment 4 & #734 SL lifecycle: never widens or removes SL).
 */
export function evaluatePostEntryTightening(direction, position = {}, telemetry = {}) {
  const dir = normDir(direction);
  if (!dir) {
    return { tighten_advisory: false, action: "none", signals: [], reason: "invalid_direction" };
  }
  const profitLocked = position.profit_locked === true;
  const unrealizedR = finite(position.unrealized_r) ? position.unrealized_r : 0;
  if (!profitLocked || unrealizedR <= 0) {
    return {
      tighten_advisory: false,
      action: "none",
      signals: [],
      reason: "profit_not_locked",
    };
  }

  const signals = [];
  const expectedExit = dir === 1 ? "long_exit" : "short_exit";
  if (String(telemetry.climax_exit ?? "").trim().toLowerCase() === expectedExit) {
    signals.push("wilder_rsi12_exit_cross");
  }
  if (telemetry.opposing_prz_active === true) {
    signals.push("opposing_harmonic_prz");
  }
  if (telemetry.opposite_choch_plus === true) {
    signals.push("opposite_choch_plus");
  }

  return {
    tighten_advisory: signals.length > 0,
    action: signals.length > 0 ? "tighten_trail_or_partial_tp" : "none",
    signals,
    reason: signals.length > 0 ? "profit_protection_signal" : "no_exit_signal",
  };
}

/**
 * Unified pure record-only assessment combining all PR-RFC4 components.
 * Output is strictly price-free.
 */
export function assessRfc4Gating(input = {}, env = {}) {
  const mode = rfc4GatingMode(env);
  const dir = normDir(input.direction);
  const side = dir === 1 ? "BUY" : dir === -1 ? "SELL" : "NONE";

  const caution = cautionHaircut(input.cautions ?? [], dir, input.caution_ctx ?? {}, input.caution_opts ?? {});
  const exhaustion = auctionExhaustionVeto(dir, input.exhaustion_ctx ?? {});
  const meta = evaluateMetaExpectancy(input.meta ?? {});
  const sizing = evaluateTieredSizing({
    pillars: input.pillars ?? {},
    confidence: input.confidence,
    counter_absorption: input.counter_absorption,
    h1_chaotic: input.h1_chaotic,
    m15_chaotic: input.m15_chaotic,
    mode: input.trading_mode ?? "intraday",
    caution,
    meta,
    vetoed: exhaustion.vetoed,
  });
  const fastTrack = evaluateD6FastTrack(dir, input.fast_track_ctx ?? {});
  const postEntry = evaluatePostEntryTightening(dir, input.position ?? {}, input.post_entry_telemetry ?? {});

  return {
    schema: RFC4_GATING_VERSION,
    mode,
    applied: false,
    side,
    caution,
    exhaustion_veto: exhaustion,
    meta_expectancy: meta,
    sizing,
    d6_fast_track: fastTrack,
    post_entry_tightening: postEntry,
  };
}

/** Compact price-free reading safe for decision stamps, rooms, council and Aether. */
export function rfc4GatingReading(assessment) {
  if (!assessment || assessment.schema !== RFC4_GATING_VERSION) {
    return { schema: RFC4_GATING_VERSION, available: false };
  }
  return {
    schema: RFC4_GATING_VERSION,
    available: true,
    mode: assessment.mode,
    applied: false,
    side: assessment.side,
    grade: assessment.sizing?.grade ?? "WAIT",
    multiplier: assessment.sizing?.final_multiplier ?? 0,
    prefer_limit_first: Boolean(assessment.sizing?.prefer_limit_first),
    dual_chaotic: Boolean(assessment.sizing?.dual_chaotic),
    caution_count: assessment.caution?.active_count ?? 0,
    caution_wait: Boolean(assessment.caution?.should_wait),
    exhaustion_vetoed: Boolean(assessment.exhaustion_veto?.vetoed),
    exhaustion_count: assessment.exhaustion_veto?.count ?? 0,
    meta_eligible: Boolean(assessment.meta_expectancy?.eligible),
    meta_expected_r: assessment.meta_expectancy?.expected_r ?? null,
    d6_fast_track: Boolean(assessment.d6_fast_track?.qualified),
    d8_blocked: Boolean(assessment.d6_fast_track?.blocked_by_d8),
    post_entry_tighten: Boolean(assessment.post_entry_tightening?.tighten_advisory),
  };
}
