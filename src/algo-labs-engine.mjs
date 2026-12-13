// PR-AL0: Deterministic 5m Algo Labs Evaluator (cryptophys.algo-labs.v1, #903).
//
// Pure, unwired, zero-LLM 5m technical engine implementing Owner-locked AL-D1..AL-D7:
//   - Primary trigger: 5m Dual-Span OB Volume (support_confluence, resistance_confluence,
//     bullish_divergence, bearish_divergence) guarded by relative volume & Lens B health.
//   - MTF Hierarchy (AL-D5a): HTF-aligned (15m/1H) default (1.0x risk, >=1.5R); counter-trend 5m
//     allowed ONLY on Divergence/Trapped Flow at 15m/1H extremes (P/E/D >80% / <20%, Harmonic PRZ,
//     or EQH/EQL sweep) with 0.5x risk and >=1.2R target to equilibrium / nearest OB.
//   - 7 Orthogonal Technical Validators (AL-D5b):
//       1. Liquidity Lens B + LEI H4 Reclaim
//       2. AMD Phase + GMI Absorption (hard-block MANIPULATION_ACTIVE)
//       3. Trend Signals R^2(72) + Flip Dots + Wilder RSI(12)
//       4. Harmonic Patterns (Forming PRZ_PROJECTED & Fit T1/T2 Target Confluence + 3-of-3 Exhaustion)
//       5. ORB Width ATR + Classic Key Levels
//       6. Chart Patterns (Forming boundaries & Fit measured Target Confluence)
//       7. Price Projection (advisory/off until calibrated OOS)
//   - Execution Plan (AL-D6): Limit-First at OB/Breaker edge (TTL 3-6 bars 5m), Market only on
//     confirmed reclaim close <= 0.25 ATR(5m) from edge; SL behind OB + SL Liquidity Buffer.
//   - Strictly price-free `algoLabsReading()` safe for Nexus telemetry & Aether.
//
// ALGO_LABS_MODE defaults to "off"; completely unwired from live Decision Engine & Omega in PR-AL0. Paper only (F7):
// "demo" and "live" are refused at read time and run as "paper" (algoLabsModeState).

import { unifiedZoneAhead } from "./algo-structure-frame.mjs";

export const ALGO_LABS_VERSION = "cryptophys.algo-labs.v1";
export const ALGO_LABS_MODES = Object.freeze(["off", "paper", "demo", "live"]);

export const ALGO_LABS_RULES = Object.freeze({
  min_rel_vol_ratio: 0.75,
  max_retest_age_bars: 3,
  market_reclaim_max_atr: 0.25,
  limit_ttl_bars_5m: 4, // 20 min (within 3-6 bars)
  sl_pad_atr: 0.15,
  sl_pool_buffer_atr: 0.50,
  // AL-TP-MFE (owner, 2026-12-10): TP sized to the measured MFE. Paper (21 closed) and backtest show the median
  // favourable excursion before the stop near +1.1R and +1.5R reached by few trades, so TP1 sits at +1.0R net
  // and TP2 at +2.0R; the entry floor follows TP1 (a 1.5R floor would reject every 1.0R plan).
  min_rrr_with_trend: 1.0,
  min_rrr_counter_trend: 1.0,
  max_tp1_r: 1.0, // TP1 at +1.0R net of costs (was 3.0)
  max_tp2_r: 2.0, // TP2 runner within tp1 + 0.8R .. 2.0R (was 6.0)
  counter_trend_risk_mult: 0.50,
  with_trend_risk_mult: 1.00,
  extreme_pd_high: 80,
  extreme_pd_low: 20,
  min_trend_r2: 0.45,
  chop_r2_max: 0.40,
  min_risk_atr: 0.25,
  max_risk_atr: 2.50,
  estimated_cost_atr: 0.08, // conservative 5m XAUUSD spread+slippage allowance
  require_mt5_for_divergence: true, // AL0b: real MT5 tick volume required for divergence triggers
  counter_trend_bullish_div_veto_only: true, // AL0b: counter-trend bullish divergence acts as SELL veto only
  // PR-AL2 EA execution & risk governance defaults
  base_risk_pct: 0.5,
  partial_tp1_pct: 50,
  be_trigger_r: 1.0,
  max_hold_bars_5m: 36,
  max_spread_to_sl_ratio: 0.12,
  daily_loss_limit_r: -2.0,
  max_consecutive_losses: 2,
  loss_cooldown_bars_5m: 12,
});

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);

/** Pure: classifies the UTC trading session for XAUUSD EA execution governance. */
export function classifyEaSession(nowMs) {
  if (!finite(nowMs)) {
    return { id: "unbounded", label: "Unbounded", size_cap: 1.0, blocked: false, reason: "no_clock" };
  }
  const h = new Date(nowMs).getUTCHours();
  if (h === 21 || h === 22) {
    return { id: "rollover", label: "Rollover Dead-Zone", size_cap: 0, blocked: true, reason: "session_rollover_blocked" };
  }
  if (h >= 7 && h < 12) {
    return { id: "london", label: "London", size_cap: 1.0, blocked: false, reason: "prime_session" };
  }
  if (h >= 12 && h < 17) {
    return { id: "ny_overlap", label: "London/NY Overlap", size_cap: 1.0, blocked: false, reason: "prime_session" };
  }
  if (h >= 17 && h < 21) {
    return { id: "ny_pm", label: "New York PM", size_cap: 0.75, blocked: false, reason: "late_ny_session" };
  }
  return { id: "asia", label: "Asia", size_cap: 0.5, blocked: false, reason: "asia_half_size" };
}

/**
 * Pure: institutional EA pre-trade execution & risk guard (session rollover, spread-to-SL ratio,
 * daily drawdown circuit breaker, consecutive-loss cooldown, and 1-position-at-a-time discipline).
 */
export function evaluateEaExecutionGuard({ nowMs = null, spread = null, stopDist = null, riskState = null, rules = ALGO_LABS_RULES } = {}) {
  const session = classifyEaSession(nowMs);
  const rs = riskState && typeof riskState === "object" ? riskState : {};
  const spreadToSl = finite(spread) && spread >= 0 && finite(stopDist) && stopDist > 0 ? r4(spread / stopDist) : null;
  const spreadBlocked = spreadToSl != null && spreadToSl > rules.max_spread_to_sl_ratio;
  const dailyR = finite(rs.daily_r) ? r4(rs.daily_r) : 0;
  const dailyLossBlocked = dailyR <= rules.daily_loss_limit_r;
  const streak = Number.isInteger(rs.consecutive_losses) ? rs.consecutive_losses : 0;
  const barsSinceLoss = Number.isInteger(rs.bars_since_last_loss) ? rs.bars_since_last_loss : null;
  const cooldownBlocked = streak >= rules.max_consecutive_losses && (barsSinceLoss == null || barsSinceLoss < rules.loss_cooldown_bars_5m);
  const positionBlocked = rs.has_open_position === true;

  const blocks = [];
  if (session.blocked) blocks.push(session.reason);
  if (spreadBlocked) blocks.push("spread_to_sl_excessive");
  if (dailyLossBlocked) blocks.push("daily_loss_limit_reached");
  if (cooldownBlocked) blocks.push("loss_streak_cooldown");
  if (positionBlocked) blocks.push("position_already_open");

  return {
    allowed: blocks.length === 0,
    blocks,
    reason: blocks[0] ?? "clear",
    session,
    spread_to_sl_ratio: spreadToSl,
    spread_ok: !spreadBlocked,
    daily_r: dailyR,
    daily_loss_ok: !dailyLossBlocked,
    consecutive_losses: streak,
    cooldown_ok: !cooldownBlocked,
    position_slot_free: !positionBlocked,
  };
}

/**
 * F7 (#932): Algo Labs is paper only (RFC #903: "isolated in paper/Demo before Live", PR-AL3 owner-clicked Live).
 * There is no order path and no RFC phase gate for one, so any other mode is refused at read time: "demo" or "live"
 * runs as "paper" with a warning line, so a simulated trade is never labelled DEMO or LIVE. Unknown values are "off".
 */
export const ALGO_LABS_RUNNABLE_MODES = Object.freeze(["off", "paper"]);

/** ALGO_LABS_MODE as read: { mode ("off" | "paper"), requested, refused, warning }. */
export function algoLabsModeState(env) {
  const requested = String(env?.ALGO_LABS_MODE ?? "off").trim().toLowerCase();
  if (ALGO_LABS_RUNNABLE_MODES.includes(requested)) return { mode: requested, requested, refused: false, warning: null };
  if (ALGO_LABS_MODES.includes(requested)) {
    return {
      mode: "paper",
      requested,
      refused: true,
      warning: `ALGO_LABS_MODE "${requested}" refused: Algo Labs is paper only until an RFC phase gate exists; running as paper.`,
    };
  }
  return { mode: "off", requested, refused: requested !== "", warning: requested ? `ALGO_LABS_MODE "${requested}" is not a mode; Algo Labs is off.` : null };
}

/** ALGO_LABS_MODE: "off" (default) | "paper". "demo" and "live" are refused and read as "paper" (F7). */
export function algoLabsMode(env) {
  return algoLabsModeState(env).mode;
}

/**
 * Selects the highest-priority actionable 5m OB Volume signal from a MarketStructureFrame. Exported (unchanged) so the
 * record-only zone ladder (src/al-zone-ladder.mjs) reads the same zone the plan was built on from the same frame.
 */
export function selectPrimary5mSignal(frame5m, rules = ALGO_LABS_RULES) {
  const obs = frame5m?.ob_volume_zones ?? [];
  const price = frame5m?.price;
  const atr = frame5m?.atr;
  if (!obs.length || !finite(price) || !finite(atr) || !(atr > 0)) return null;

  // Prefer fresh retest interaction, then divergence over plain confluence, then closest to price
  const candidates = obs
    .filter((z) => z.volume_pattern !== "neutral" && z.pattern_dir !== 0)
    .filter((z) => z.retest_bars_ago == null || z.retest_bars_ago <= rules.max_retest_age_bars)
    .filter((z) => z.rel_vol_ratio == null || z.rel_vol_ratio >= rules.min_rel_vol_ratio)
    .map((z) => {
      const distAtr =
        price >= z.low && price <= z.high
          ? 0
          : Math.min(Math.abs(price - z.low), Math.abs(price - z.high)) / atr;
      const isDivergence = z.volume_pattern.includes("divergence");
      const freshRetest = z.retest_touches > 0 && (z.retest_bars_ago ?? 99) <= rules.max_retest_age_bars;
      const rank =
        (freshRetest ? 4 : 0) +
        (isDivergence ? 2 : 1) +
        (z.sd_confirmed ? 1 : 0) -
        distAtr;
      return { z, distAtr: r4(distAtr), isDivergence, freshRetest, rank };
    })
    .filter((c) => c.distAtr <= 1.25)
    .sort((a, b) => b.rank - a.rank);

  return candidates[0] ?? null;
}

/** Evaluates MTF alignment & whether counter-trend 5m Divergence is at a valid 15m/1H extreme (AL-D5a). */
/** Pure, price-free: the 15m and 1H swing direction and dealing-range position (pd_pct, 0 to 100) the MTF hierarchy reads. */
export function htfReadingOf(frame15m, frame1h) {
  const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  return {
    dir_15m: num(frame15m?.trend?.swing_dir),
    dir_1h: num(frame1h?.trend?.swing_dir),
    pd_15m: num(frame15m?.dealing_range?.pd_pct),
    pd_1h: num(frame1h?.dealing_range?.pd_pct),
  };
}

/** Exported for the AL_INTEGRATION filter's snapshot (src/al-filter-snapshot.mjs), which reads `allowed` per side. */
export function evaluateMtfHierarchy(dir, isDivergence, frame15m, frame1h, validators, rules) {
  const d15 = frame15m?.trend?.swing_dir ?? 0;
  const d1h = frame1h?.trend?.swing_dir ?? 0;
  const htfDir = d1h !== 0 ? d1h : d15;
  const aligned = htfDir === 0 || htfDir === dir;

  if (aligned) {
    return {
      aligned: true,
      allowed: true,
      regime_tag: "with_trend",
      risk_multiplier: rules.with_trend_risk_mult,
      min_rrr: rules.min_rrr_with_trend,
      reason: "htf_aligned",
    };
  }

  // Counter-trend 5m: ONLY allowed on Divergence at 15m/1H extreme (P/E/D >80/<20, Harmonic PRZ, or EQH/EQL sweep)
  if (!isDivergence) {
    return {
      aligned: false,
      allowed: false,
      regime_tag: "counter_trend_blocked",
      risk_multiplier: 0,
      min_rrr: rules.min_rrr_with_trend,
      reason: "counter_trend_requires_divergence",
    };
  }

  const pd15 = frame15m?.dealing_range?.pd_pct;
  const pd1h = frame1h?.dealing_range?.pd_pct;
  const atPdExtreme =
    dir === -1
      ? (finite(pd15) && pd15 >= rules.extreme_pd_high) || (finite(pd1h) && pd1h >= rules.extreme_pd_high)
      : (finite(pd15) && pd15 <= rules.extreme_pd_low) || (finite(pd1h) && pd1h <= rules.extreme_pd_low);

  const atHarmonicPrz = validators.harmonic?.opposing_exhaustion_or_prz === true || validators.harmonic?.fit_in_dir === true;
  const atSweep = (frame15m?.liquidity_l1?.reclaim_sweeps ?? []).some((s) => s.direction === dir);

  if (atPdExtreme || atHarmonicPrz || atSweep) {
    return {
      aligned: false,
      allowed: true,
      regime_tag: "counter_trend_extreme_divergence",
      risk_multiplier: rules.counter_trend_risk_mult,
      min_rrr: rules.min_rrr_counter_trend,
      reason: atPdExtreme ? "htf_pd_extreme" : atHarmonicPrz ? "harmonic_prz_extreme" : "htf_sweep_extreme",
    };
  }

  return {
    aligned: false,
    allowed: false,
    regime_tag: "counter_trend_blocked",
    risk_multiplier: 0,
    min_rrr: rules.min_rrr_counter_trend,
    reason: "counter_trend_not_at_htf_extreme",
  };
}

/** Evaluates all 7 orthogonal technical validators (AL-D5b) cleanly without double-counting. Exported for the AL_INTEGRATION guard (src/al-guard.mjs), which reads the hard blocks per side. */
export function evaluateSevenValidators(dir, frame5m, ctx = {}, rules = ALGO_LABS_RULES) {
  const lens = ctx.lensB ?? {};
  const leiH4 = ctx.leiH4 ?? {};
  const amd = ctx.amd ?? {};
  const ts = ctx.trendSignals ?? {};
  const orb = ctx.orb ?? {};
  const proj = ctx.priceProjection ?? {};

  // 1. Liquidity Lens B + LEI H4 Reclaim
  const lensBlocked = lens.spread_spike === true || lens.thin_market === true || lens.rollover === true;
  const leiAligned =
    leiH4.active === true &&
    (dir === 0 || (dir === 1 && leiH4.bias === "bullish") || (dir === -1 && leiH4.bias === "bearish"));
  const v1Liquidity = {
    pass: !lensBlocked,
    hard_block: lensBlocked,
    boost: !lensBlocked && (leiAligned || (lens.reclaimed_sweep === true && (dir === 0 || lens.sweep_dir === dir))),
    reason: lensBlocked ? "lens_b_health_block" : leiAligned ? `lei_h4_${leiH4.bias}` : lens.measured === false ? "lens_b_unmeasured" : "healthy",
  };

  // 2. AMD Phase + GMI Absorption (directional-aware manipulation guard):
  // - Hard-blocks entries that chase the fakeout sweep (amd.direction === -dir) or when sweep direction is unknown (0).
  // - Permits 5m OB/Divergence setups aligned with the expected distribution side (amd.direction === dir) at 0.5x caution
  //   so a multi-hour 15m MANIPULATION phase never blindsides clean supply/demand drops waiting for formal 15m MSS.
  const amdPhase = String(amd.phase ?? "").toUpperCase();
  const amdDir = amd.direction === 1 ? 1 : amd.direction === -1 ? -1 : 0;
  const isManipActive = amdPhase === "MANIPULATION_ACTIVE" && amd.reclaimed !== true;
  const amdAlignedDuringManip = isManipActive && dir !== 0 && amdDir === dir;
  const amdDisplayDirectional = isManipActive && dir === 0 && amdDir !== 0;
  const amdManipulationBlock = isManipActive && !amdAlignedDuringManip && !amdDisplayDirectional;
  const amdDistAligned = amdPhase === "DISTRIBUTION" && (dir === 0 || !amdDir || amdDir === dir);
  const amdBoost = !isManipActive && (amdDistAligned || (dir !== 0 && amd.gmi_absorption_dir === dir));
  const v2Amd = {
    pass: !amdManipulationBlock,
    hard_block: amdManipulationBlock,
    boost: amdBoost,
    caution: amdAlignedDuringManip || amdDisplayDirectional,
    direction: amdDir,
    reason: amdManipulationBlock
      ? dir !== 0 && amdDir === -dir
        ? "amd_manipulation_chasing_sweep"
        : "amd_manipulation_active"
      : amdAlignedDuringManip
        ? "amd_manipulation_aligned_caution"
        : amdDisplayDirectional
          ? amdDir === -1
            ? "amd_manip_blocks_buy (sell 0.5x)"
            : "amd_manip_blocks_sell (buy 0.5x)"
          : amdPhase === "DISTRIBUTION"
            ? "amd_distribution"
            : amdPhase === "ACCUMULATION"
              ? "amd_accumulation"
              : amdBoost
                ? "gmi_aligned"
                : "neutral",
  };

  // 3. Trend Signals R^2(72) + Flip Dots + RSI(12)
  const r2Val = finite(ts.trend_strength_r2) ? ts.trend_strength_r2 : null;
  const tsAligned = ts.available === true && (dir === 0 ? ts.signal_dir !== 0 : ts.signal_dir === dir) && (r2Val ?? 0) >= rules.min_trend_r2;
  const opposingClimax =
    (dir === 1 && ts.climax_exit === "long_exit") || (dir === -1 && ts.climax_exit === "short_exit");
  const v3Trend = {
    pass: !opposingClimax,
    hard_block: false,
    boost: tsAligned && !opposingClimax,
    r2: r2Val,
    reason: opposingClimax ? "opposing_rsi12_climax" : tsAligned ? `r2_${Math.round((r2Val ?? 0) * 100)}pct` : r2Val != null ? `r2_${Math.round(r2Val * 100)}pct` : "neutral",
  };

  // 4. Harmonic Patterns (Forming PRZ_PROJECTED & Fit T1/T2 Target Confluence + Exhaustion)
  const tcSide = dir === 1
    ? frame5m.target_confluence?.above ?? []
    : dir === -1
      ? frame5m.target_confluence?.below ?? []
      : frame5m.target_confluence?.all ?? [];
  const harmonicTargetsAhead = tcSide.filter((t) => t.has_harmonic);
  const liveHarmonics = (frame5m.harmonics ?? []).filter((h) => h && (h.state === "D_IN_PRZ" || h.state === "REVERSAL_CONFIRMED" || h.state === "PRZ_PROJECTED"));
  const fitInDir = dir !== 0 && liveHarmonics.some((h) => (h.state === "D_IN_PRZ" || h.state === "REVERSAL_CONFIRMED") && h.direction === dir);
  const opposingPrzActive = dir !== 0 && liveHarmonics.some((h) => (h.state === "D_IN_PRZ" || h.state === "REVERSAL_CONFIRMED") && h.direction === -dir);
  const v4Harmonic = {
    pass: !opposingPrzActive,
    hard_block: false,
    boost: harmonicTargetsAhead.length > 0 || fitInDir,
    targets_ahead: harmonicTargetsAhead.length,
    fit_in_dir: fitInDir,
    opposing_exhaustion_or_prz: opposingPrzActive,
    reason: opposingPrzActive
      ? "opposing_fit_harmonic_prz"
      : fitInDir
        ? "harmonic_fit_aligned"
        : harmonicTargetsAhead.length > 0
          ? `${liveHarmonics.length || harmonicTargetsAhead.length}_active_confluence`
          : liveHarmonics.length > 0
            ? `${liveHarmonics.length}_forming`
            : "neutral",
  };

  // 5. ORB Width ATR + Classic Key Levels
  const orbWidth = finite(orb.width_atr) ? orb.width_atr : null;
  const orbStyle = orbWidth == null ? "no_live_session" : orbWidth < 1.2 ? "compression_trend" : orbWidth > 2.0 ? "rotation_limit" : "balanced";
  const hasClassicTarget = tcSide.some((t) => t.primary_kind === "classic_level" || t.sources.some((s) => s.startsWith("classic_level:")));
  const v5OrbClassic = {
    pass: true,
    hard_block: false,
    boost: hasClassicTarget || orbStyle === "compression_trend",
    orb_style: orbStyle,
    reason: orbWidth != null ? `${orbStyle} (${orbWidth} ATR)` : hasClassicTarget ? "classic_level_confluence" : "no_live_session",
  };

  // 6. Chart Patterns (Forming boundaries & Fit/Confirmed measured targets)
  const cpTargetsAhead = tcSide.filter((t) => t.has_chart_pattern);
  const confirmedAligned = dir !== 0 && (frame5m.chart_patterns ?? []).some((p) => p.status === "confirmed" && p.direction === dir);
  const activeCps = (frame5m.chart_patterns ?? []).filter((p) => p.status === "forming" || p.status === "confirmed");
  const v6ChartPattern = {
    pass: true,
    hard_block: false,
    boost: cpTargetsAhead.length > 0 || confirmedAligned,
    targets_ahead: cpTargetsAhead.length,
    confirmed_aligned: confirmedAligned,
    reason: confirmedAligned
      ? "chart_pattern_fit_aligned"
      : cpTargetsAhead.length > 0
        ? `${activeCps.length || cpTargetsAhead.length}_pattern_confluence`
        : activeCps.length > 0
          ? `${activeCps.length}_forming`
          : "neutral",
  };

  // 7. Price Projection (Advisory / OFF until OOS calibrated)
  const projActive = proj.calibrated === true && proj.promote_ready === true;
  const v7Projection = {
    pass: true,
    hard_block: false,
    boost: false,
    active: projActive,
    reason: projActive ? "calibrated_active" : "advisory_off_uncalibrated",
  };

  const validators = {
    liquidity: v1Liquidity,
    amd: v2Amd,
    trend: v3Trend,
    harmonic: v4Harmonic,
    orb_classic: v5OrbClassic,
    chart_pattern: v6ChartPattern,
    price_projection: v7Projection,
  };
  const boostCount = Object.values(validators).filter((v) => v.boost).length;
  const hardBlocks = Object.entries(validators)
    .filter(([, v]) => v.hard_block)
    .map(([k, v]) => `${k}:${v.reason}`);

  return { validators, boost_count: boostCount, hard_blocks: hardBlocks };
}

/** Builds Limit-First / Reclaim Market execution plan with SL Liquidity Buffer & Target Confluence (AL-D6). */
function buildExecutionPlan(dir, candidate, frame5m, mtf, rules) {
  const { z, distAtr, freshRetest } = candidate;
  const price = frame5m.price;
  const atr = frame5m.atr;

  // Limit-First at OB/Breaker near edge; Market ONLY on confirmed reclaim close <= 0.25 ATR from edge
  const nearEdge = dir === 1 ? z.high : z.low;
  const farEdge = dir === 1 ? z.low : z.high;
  const canMarketReclaim = freshRetest && distAtr <= rules.market_reclaim_max_atr;
  const orderType = canMarketReclaim ? "MARKET" : "LIMIT";
  const entry = orderType === "MARKET" ? price : nearEdge;

  // Initial SL behind far OB edge + pad
  let stop = dir === 1 ? farEdge - rules.sl_pad_atr * atr : farEdge + rules.sl_pad_atr * atr;

  // SL Liquidity Buffer (AL-D6): if SL sits within < 0.5 ATR of an intact pool on the stop side, push beyond pool
  let slBuffered = false;
  for (const pool of frame5m.liquidity_l1?.intact_pools ?? []) {
    const pPrice = pool.price;
    if (!finite(pPrice)) continue;
    const poolBeyondEntry = dir === 1 ? pPrice < entry : pPrice > entry;
    if (!poolBeyondEntry) continue;
    const stopInsidePool = dir === 1 ? stop >= pPrice - rules.sl_pool_buffer_atr * atr && stop <= pPrice + rules.sl_pool_buffer_atr * atr
      : stop <= pPrice + rules.sl_pool_buffer_atr * atr && stop >= pPrice - rules.sl_pool_buffer_atr * atr;
    if (stopInsidePool) {
      stop = dir === 1 ? Math.min(stop, pPrice - rules.sl_pad_atr * atr) : Math.max(stop, pPrice + rules.sl_pad_atr * atr);
      slBuffered = true;
    }
  }

  const rawRisk = Math.abs(entry - stop);
  const risk = Math.min(rules.max_risk_atr * atr, Math.max(rules.min_risk_atr * atr, rawRisk));
  stop = dir === 1 ? entry - risk : entry + risk;

  // Target Confluence selection (prioritizing multi-source confluence >= min_rrr net of costs)
  const tcSide = dir === 1 ? frame5m.target_confluence?.above ?? [] : frame5m.target_confluence?.below ?? [];
  const costAllowance = rules.estimated_cost_atr * atr;
  const minNetReward = mtf.min_rrr * risk + costAllowance;

  const eligibleTargets = tcSide
    .map((t) => {
      const reward = dir === 1 ? t.price - entry : entry - t.price;
      const netR = risk > 0 ? (reward - costAllowance) / risk : 0;
      return { ...t, reward, net_r: r4(netR) };
    })
    .filter((t) => t.reward >= minNetReward)
    .sort((a, b) => a.reward - b.reward || b.confluence_score - a.confluence_score);

  // TP1: pick the highest-confluence target inside [min_rrr, max_tp1_r (3.0R)] so intraday 5m EA
  // always banks 50% partial at a realistic structural level (never stuck waiting for a +14R PDH).
  const maxTp1Reward = rules.max_tp1_r * risk + costAllowance;
  const maxTp2Reward = rules.max_tp2_r * risk + costAllowance;
  const tp1Band = eligibleTargets
    .filter((t) => t.reward <= maxTp1Reward)
    .sort((a, b) => b.confluence_score - a.confluence_score || a.reward - b.reward);
  const tp1Choice = tp1Band[0] ?? null;

  const fallbackTp1R = Math.min(rules.max_tp1_r, Math.max(mtf.min_rrr, 2.0));
  const tp1 = tp1Choice?.price ?? (dir === 1 ? entry + fallbackTp1R * risk + costAllowance : entry - fallbackTp1R * risk - costAllowance);
  const tp1Sources = tp1Choice?.sources ?? ["measured_intraday_cap"];
  const tp1ConfluenceCount = tp1Choice?.confluence_count ?? 0;

  const netRrr = r4((Math.abs(tp1 - entry) - costAllowance) / risk);

  // TP2 (runner): strictly beyond TP1 by at least 0.8R and capped at max_tp2_r (6.0R) for intraday realism.
  const minTp2Gap = 0.8 * risk;
  const beyondTp1 = eligibleTargets
    .filter((t) => (dir === 1 ? t.price >= tp1 + minTp2Gap : t.price <= tp1 - minTp2Gap) && t.reward <= maxTp2Reward)
    .sort((a, b) => b.confluence_score - a.confluence_score || a.reward - b.reward);
  const tp1R = Math.abs(tp1 - entry) / risk;
  const fallbackTp2R = Math.min(rules.max_tp2_r, Math.max(2.5, tp1R + 1.5));
  const tp2Fallback = dir === 1 ? entry + fallbackTp2R * risk : entry - fallbackTp2R * risk;
  const tp2 = beyondTp1[0]?.price ?? tp2Fallback;

  return {
    order_type: orderType,
    ttl_bars_5m: orderType === "LIMIT" ? rules.limit_ttl_bars_5m : 0,
    entry: r4(entry),
    stop: r4(stop),
    tp1: r4(tp1),
    tp2: r4(tp2),
    risk_atr: r4(risk / atr),
    net_rrr: netRrr,
    meets_min_rrr: netRrr >= mtf.min_rrr,
    sl_liquidity_buffered: slBuffered,
    tp1_sources: tp1Sources,
    tp1_confluence_count: tp1ConfluenceCount,
    has_pattern_target_confluence: Boolean(tp1Choice?.has_harmonic || tp1Choice?.has_chart_pattern),
    partial_tp1_pct: rules.partial_tp1_pct,
    be_trigger_r: rules.be_trigger_r,
    max_hold_bars_5m: rules.max_hold_bars_5m,
  };
}

/**
 * Pure deterministic 5m Algo Labs evaluator.
 * Returns full plan (for offline study / paper simulation) and never touches live Omega in PR-AL0.
 */
export function evaluateAlgoLabs5m(input = {}, env = {}) {
  const mode = algoLabsMode(env);
  const rules = { ...ALGO_LABS_RULES, ...(input.rules ?? {}) };
  const frame5m = input.frame5m;
  const ctx = input.validators_ctx ?? {};
  const baseGuard = evaluateEaExecutionGuard({
    nowMs: input.nowMs ?? null,
    spread: input.spread ?? null,
    stopDist: null,
    riskState: input.riskState ?? null,
    rules,
  });

  if (!frame5m || frame5m.available !== true) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      ea_guard: baseGuard,
      reason: "frame5m_unavailable",
    };
  }

  const candidate = selectPrimary5mSignal(frame5m, rules);
  if (!candidate) {
    const ctxVal = evaluateSevenValidators(0, frame5m, ctx, rules);
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      validators: ctxVal.validators,
      ea_guard: baseGuard,
      reason: "no_5m_ob_volume_signal",
    };
  }

  const dir = candidate.z.pattern_dir;
  const val = evaluateSevenValidators(dir, frame5m, ctx, rules);

  // AL0b: require native MT5 tick volume for OB divergence triggers (pre-MT5 proxy bars degraded divergence in Phase 0)
  if (
    candidate.isDivergence &&
    rules.require_mt5_for_divergence === true &&
    candidate.z.formation_source != null &&
    candidate.z.formation_source !== "mt5"
  ) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      veto_side: candidate.z.veto_dir === 1 ? "BUY" : candidate.z.veto_dir === -1 ? "SELL" : null,
      validators: val.validators,
      ea_guard: baseGuard,
      reason: "divergence_requires_mt5_volume",
    };
  }

  if (val.hard_blocks.length > 0) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      reason: val.hard_blocks[0],
      hard_blocks: val.hard_blocks,
      validators: val.validators,
      ea_guard: baseGuard,
    };
  }

  const mtf = evaluateMtfHierarchy(dir, candidate.isDivergence, input.frame15m ?? null, input.frame1h ?? null, val.validators, rules);
  if (!mtf.allowed) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      veto_side: candidate.z.veto_dir === 1 ? "BUY" : candidate.z.veto_dir === -1 ? "SELL" : null,
      reason: mtf.reason,
      mtf,
      validators: val.validators,
      ea_guard: baseGuard,
    };
  }

  // AL0b: counter-trend bullish divergence (falling-knife long) stays VETO-ONLY for SELL rather than entering long
  if (
    dir === 1 &&
    candidate.isDivergence &&
    !mtf.aligned &&
    rules.counter_trend_bullish_div_veto_only === true
  ) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      veto_side: "SELL",
      reason: "counter_trend_bullish_divergence_veto_only",
      mtf,
      validators: val.validators,
      ea_guard: baseGuard,
    };
  }

  const plan = buildExecutionPlan(dir, candidate, frame5m, mtf, rules);
  const stopDist = Math.abs(plan.entry - plan.stop);
  const eaGuard = evaluateEaExecutionGuard({
    nowMs: input.nowMs ?? null,
    spread: input.spread ?? null,
    stopDist,
    riskState: input.riskState ?? null,
    rules,
  });

  if (!eaGuard.allowed) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      veto_side: candidate.z.veto_dir === 1 ? "BUY" : candidate.z.veto_dir === -1 ? "SELL" : null,
      reason: eaGuard.reason,
      mtf,
      validators: val.validators,
      ea_guard: eaGuard,
    };
  }

  const obstacle = unifiedZoneAhead(
    dir,
    plan.entry,
    frame5m.atr,
    frame5m.primary_zones,
    1.0,
    stopDist,
  );

  if (obstacle.blocked) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      reason: "unified_opposing_zone_ahead",
      obstacle,
      mtf,
      validators: val.validators,
      ea_guard: eaGuard,
    };
  }

  if (!plan.meets_min_rrr) {
    return {
      schema: ALGO_LABS_VERSION,
      mode,
      applied: false,
      action: "WAIT",
      direction: 0,
      candidate_pattern: candidate.z.volume_pattern,
      reason: "below_min_net_rrr",
      mtf,
      validators: val.validators,
      ea_guard: eaGuard,
    };
  }

  const amdCap = val.validators.amd?.caution ? 0.5 : 1.0;
  const effRiskMult = r4(Math.min(mtf.risk_multiplier, eaGuard.session.size_cap || mtf.risk_multiplier, amdCap));
  const riskPct = r4(rules.base_risk_pct * effRiskMult);
  const fullPlan = {
    ...plan,
    risk_pct: riskPct,
    session: eaGuard.session.label,
    spread_to_sl_ratio: eaGuard.spread_to_sl_ratio,
  };

  return {
    schema: ALGO_LABS_VERSION,
    mode,
    applied: false,
    action: dir === 1 ? "BUY" : "SELL",
    direction: dir,
    candidate_pattern: candidate.z.volume_pattern,
    is_divergence: candidate.isDivergence,
    sd_confirmed: Boolean(candidate.z.sd_confirmed),
    formation_buy_pct: candidate.z.formation_buy_pct,
    retest_buy_pct: candidate.z.retest_buy_pct,
    rel_vol_ratio: candidate.z.rel_vol_ratio,
    // Record only (the paper trade's entry_snapshot, src/algo-labs-entry-snapshot.mjs): the formation bar's volume source
    // and the HTF swing direction and dealing-range position the MTF hierarchy read. Nothing decides on them here.
    formation_source: candidate.z.formation_source ?? null,
    htf: htfReadingOf(input.frame15m ?? null, input.frame1h ?? null),
    risk_multiplier: effRiskMult,
    risk_pct: riskPct,
    mtf,
    boost_count: val.boost_count,
    validators: val.validators,
    ea_guard: eaGuard,
    obstacle,
    plan: fullPlan,
    reason: `${candidate.z.volume_pattern}:${mtf.regime_tag}`,
  };
}

/** Strictly price-free telemetry reading safe for Nexus Algo Labs UI, Council, and Aether. */
export function algoLabsReading(result) {
  if (!result || result.schema !== ALGO_LABS_VERSION) {
    return { schema: ALGO_LABS_VERSION, available: false };
  }
  return {
    schema: ALGO_LABS_VERSION,
    available: true,
    mode: result.mode,
    applied: false,
    action: result.action,
    direction: result.direction,
    candidate_pattern: result.candidate_pattern ?? null,
    is_divergence: Boolean(result.is_divergence),
    sd_confirmed: Boolean(result.sd_confirmed),
    formation_buy_pct: result.formation_buy_pct ?? null,
    retest_buy_pct: result.retest_buy_pct ?? null,
    rel_vol_ratio: result.rel_vol_ratio ?? null,
    risk_multiplier: result.risk_multiplier ?? 0,
    regime_tag: result.mtf?.regime_tag ?? null,
    boost_count: result.boost_count ?? 0,
    order_type: result.plan?.order_type ?? null,
    ttl_bars_5m: result.plan?.ttl_bars_5m ?? null,
    risk_atr: result.plan?.risk_atr ?? null,
    net_rrr: result.plan?.net_rrr ?? null,
    sl_liquidity_buffered: Boolean(result.plan?.sl_liquidity_buffered),
    tp1_confluence_count: result.plan?.tp1_confluence_count ?? 0,
    has_pattern_target_confluence: Boolean(result.plan?.has_pattern_target_confluence),
    reason: result.reason ?? null,
  };
}
