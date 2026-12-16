// PR-AL0: Canonical single-pass MarketStructureFrame v1 for Algo Labs (#903, AL-D3/AL-D4/AL-D5b).
//
// Pure, deterministic, closed-bar streamlining layer:
//   - Single pass of src/smc-structure.mjs (analyzeBars + SMC_TOOLKIT) per timeframe.
//   - Dual-Span Order Block Volume enrichment (formation_buy_pct + causal retest_buy_pct)
//     classifying the 2x2 OB Volume matrix (AL-D3):
//       support_confluence, resistance_confluence, bearish_divergence, bullish_divergence.
//   - Unified S&D overlap deduplication (>=50% overlap tags Primary Zone as sd_confirmed;
//     unmatched standalone S&D boxes downgraded to watch_only).
//   - 2-Layer Liquidity: L1 Structural Pools (intact/swept EQH/EQL/PDH/PDL, reclaim-only sweeps)
//     and L2 Microstructure Health (Lens B spread_spike / thin_market / rollover).
//   - Target Confluence aggregator combining intact structural pools, opposing primary zones,
//     Harmonic Patterns (BOTH forming PRZ_PROJECTED & fit D_IN_PRZ/REVERSAL_CONFIRMED T1/T2),
//     and Chart Patterns (BOTH forming boundary edges & fit/confirmed measured targets).
//
// Unwired from live Decision Engine / Omega in PR-AL0 (zero ENGINE_CODE or V14 impact).

import { SMC_TOOLKIT, smcBars, analyzeBars } from "./smc-structure.mjs";
import { detectPatterns } from "./chart-patterns.mjs";
import { detectHarmonicPatterns, isDeadHarmonicState } from "./harmonic-patterns.mjs";
import { harmonicTargets } from "./harmonic-targets.mjs";

export const ALGO_STRUCTURE_FRAME_VERSION = "cryptophys.algo-structure-frame.v1";

/** Most closed bars one frame analyses (the Structure view's own analysis window); longer inputs are cut to it. */
export const ALGO_FRAME_MAX_BARS = SMC_TOOLKIT.analyzeBars;
/**
 * Algo Labs' 5m frame only (the owner 2026-12-16 via the orchestrator: "tambah Struktur pasar (swing, BOS/CHoCH, order
 * block) 5m hingga 1500"): the 5m market structure (swings, BOS / CHoCH, order blocks) reads up to 1500 closed bars. The
 * 15m and 1H frames and the shared SMC_TOOLKIT.analyzeBars (key-level-set, smc-zone-ahead, the Structure view) stay at 500.
 * The KV 5m series keeps 5000 bars (market-data-ingestion SERIES retain), so the window is available.
 */
export const ALGO_FRAME_5M_MAX_BARS = 1500;

/**
 * Algo Labs' 5m frame only (the owner 2026-12-16 via the orchestrator: "8 aktif, 5 breaker"): orderBlocks() keeps the
 * newest obMaxActive active OBs and obMaxBreakers breakers per side, so on 1500 bars older unmitigated boxes were still
 * cut at 4 and 3. The 5m frame keeps 8 active and 5 breakers per side. SMC_DEFAULTS / SMC_V1 / SMC_TOOLKIT, the 15m and
 * 1H frames, the Structure view and the studies keep 4 and 3.
 */
export const ALGO_FRAME_5M_SMC = Object.freeze({ ...SMC_TOOLKIT, obMaxActive: 8, obMaxBreakers: 5 });

export const ALGO_FRAME_DEFAULTS = Object.freeze({
  dominanceThreshold: 0.60,
  sdOverlapMin: 0.50,
  targetClusterAtr: 0.25,
  retestLookbackBars: 24,
  minRelativeVolRatio: 0.75,
  zoneAheadAtrFloor: 0.75,
});

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);
const normTrendDir = (v) => {
  if (v === 1 || v === -1) return v;
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "up" || s === "bull" || s === "bullish" || s === "buy" || s === "long") return 1;
  if (s === "down" || s === "bear" || s === "bearish" || s === "sell" || s === "short") return -1;
  return 0;
};

function overlapShare(a, b) {
  if (!a || !b) return 0;
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  if (inter <= 0) return 0;
  const smaller = Math.min(a.high - a.low, b.high - b.low);
  return smaller > 0 ? inter / smaller : 1;
}

function causalAtr14(bars) {
  const n = bars.length;
  if (n < 2) return null;
  const period = Math.min(14, n - 1);
  let sum = 0;
  for (let i = n - period; i < n; i += 1) {
    const prevC = bars[i - 1].c;
    sum += Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - prevC),
      Math.abs(bars[i].l - prevC),
    );
  }
  return sum > 0 ? sum / period : null;
}

/** Splits bar tick volume by candle direction over bars[from..to] (causal, closed-bar only). */
function barDirectionVolumeSplit(bars, fromIdx, toIdx) {
  let total = 0;
  let buy = 0;
  let sell = 0;
  let mt5All = true;
  const lo = Math.max(0, fromIdx);
  const hi = Math.min(bars.length - 1, toIdx);
  for (let i = lo; i <= hi; i += 1) {
    const b = bars[i];
    const v = b?.v;
    if (!finite(v) || !(v > 0)) continue;
    if (b.src !== "mt5" && b.src !== "mt5-feed") mt5All = false;
    total += v;
    if (b.c > b.o) buy += v;
    else if (b.c < b.o) sell += v;
    else {
      buy += v / 2;
      sell += v / 2;
    }
  }
  if (!(total > 0)) {
    return { total: null, buy: null, sell: null, buy_pct: null, source: "no_volume" };
  }
  return {
    total: r4(total),
    buy: r4(buy),
    sell: r4(sell),
    buy_pct: r4(buy / total),
    source: mt5All ? "mt5" : "bar_proxy",
  };
}

/**
 * Dual-Span OB Volume Enrichment & 2x2 Matrix Classification (AL-D3).
 * Computes both formation_buy_pct (origin..break) and causal retest_buy_pct (bars interacting
 * with the OB band after formation), plus relative volume ratio against median bar volume.
 */
export function enrichOrderBlocksDualSpan(boxes, bars, opts = {}) {
  const dom = finite(opts.dominanceThreshold) ? opts.dominanceThreshold : ALGO_FRAME_DEFAULTS.dominanceThreshold;
  const retestWindow = Number.isInteger(opts.retestLookbackBars) ? opts.retestLookbackBars : ALGO_FRAME_DEFAULTS.retestLookbackBars;
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];

  // Median bar volume over trailing bars for relative volume filtering (guards thin-bar noise)
  const vols = bars.map((b) => b.v).filter((v) => finite(v) && v > 0).sort((a, b) => a - b);
  const medianBarVol = vols.length ? vols[Math.floor(vols.length / 2)] : null;

  return (Array.isArray(boxes) ? boxes : []).map((box) => {
    const originIdx = Number.isInteger(box.origin_idx) ? box.origin_idx : Math.max(0, lastIdx - 10);
    const breakIdx = Number.isInteger(box.break_idx) ? box.break_idx : originIdx;
    const breakerIdx = Number.isInteger(box.breaker_idx) ? box.breaker_idx : null;

    // 1. Formation span volume split (prefer native MT5 buy_pct from smc-structure.mjs)
    let formationBuyPct = finite(box.buy_pct) ? box.buy_pct : null;
    let formationVol = finite(box.vol_total) ? box.vol_total : null;
    let formationSource = formationBuyPct != null ? "mt5" : "no_volume";
    if (formationBuyPct == null) {
      const proxy = barDirectionVolumeSplit(bars, originIdx, breakIdx);
      formationBuyPct = proxy.buy_pct;
      formationVol = proxy.total;
      formationSource = proxy.source;
    }

    // 2. Retest span volume split (bars after breakIdx that touched [bottom, top])
    const scanStart = Math.max(breakIdx + 1, lastIdx - retestWindow + 1);
    let retestTotal = 0;
    let retestBuy = 0;
    let retestSell = 0;
    let retestTouches = 0;
    let lastRetestIdx = null;
    let retestHolds = false;

    for (let j = scanStart; j <= lastIdx; j += 1) {
      const b = bars[j];
      if (!b) continue;
      const touched = b.l <= box.top && b.h >= box.bottom;
      if (!touched) continue;
      retestTouches += 1;
      lastRetestIdx = j;
      if (finite(b.v) && b.v > 0) {
        retestTotal += b.v;
        if (b.c > b.o) retestBuy += b.v;
        else if (b.c < b.o) retestSell += b.v;
        else {
          retestBuy += b.v / 2;
          retestSell += b.v / 2;
        }
      }
    }

    const retestBuyPct = retestTotal > 0 ? r4(retestBuy / retestTotal) : null;
    const retestBarsAgo = lastRetestIdx != null ? lastIdx - lastRetestIdx : null;
    const retestAvgVol = retestTouches > 0 && retestTotal > 0 ? retestTotal / retestTouches : null;
    const relVolRatio =
      medianBarVol && retestAvgVol
        ? r4(retestAvgVol / medianBarVol)
        : medianBarVol && formationVol
          ? r4(formationVol / (Math.max(1, breakIdx - originIdx + 1) * medianBarVol))
          : null;

    // Price reaction check on latest closed bar
    const mid = (box.top + box.bottom) / 2;
    const formBuyDom = formationBuyPct != null && formationBuyPct >= dom;
    const formSellDom = formationBuyPct != null && formationBuyPct <= 1 - dom;
    const retestBuyDom = retestBuyPct != null && retestBuyPct >= dom;
    const retestSellDom = retestBuyPct != null && retestBuyPct <= 1 - dom;

    let volumePattern = "neutral";
    let patternDir = 0;
    let vetoDir = 0;

    if (box.state === "active" && box.side === "demand") {
      retestHolds = lastBar != null && lastBar.c >= box.bottom;
      if (retestTouches > 0 && retestHolds && lastBar.c >= mid) {
        if (retestSellDom && lastBar.c > lastBar.o) {
          // Retest absorption: sellers dominated retest volume, yet failed to close down & reclaimed up
          volumePattern = "bullish_divergence";
          patternDir = 1;
          vetoDir = -1;
        } else if (formBuyDom || retestBuyDom) {
          volumePattern = "support_confluence";
          patternDir = 1;
        }
      } else if (retestTouches > 0 && retestBuyDom && lastBar != null && lastBar.c < mid && lastBar.c < lastBar.o) {
        // Buyers dominant during retest yet price closing down into lower half -> warning divergence
        volumePattern = "bearish_divergence";
        patternDir = -1;
        vetoDir = 1;
      } else if (formBuyDom && retestHolds) {
        volumePattern = "support_confluence";
        patternDir = 1;
      }
    } else if (box.state === "active" && box.side === "supply") {
      retestHolds = lastBar != null && lastBar.c <= box.top;
      if (retestTouches > 0 && retestHolds && lastBar.c <= mid) {
        if (retestBuyDom && lastBar.c < lastBar.o) {
          // Retest absorption: buyers dominated retest volume, yet failed to break up & rejected down
          volumePattern = "bearish_divergence";
          patternDir = -1;
          vetoDir = 1;
        } else if (formSellDom || retestSellDom) {
          volumePattern = "resistance_confluence";
          patternDir = -1;
        }
      } else if (retestTouches > 0 && retestSellDom && lastBar != null && lastBar.c > mid && lastBar.c > lastBar.o) {
        volumePattern = "bullish_divergence";
        patternDir = 1;
        vetoDir = -1;
      } else if (formSellDom && retestHolds) {
        volumePattern = "resistance_confluence";
        patternDir = -1;
      }
    } else if (box.state === "breaker" && box.side === "supply_breaker") {
      // Former Demand OB broken downward -> if formation was Buy-dominant, trapped buyers = Bearish Divergence
      retestHolds = lastBar != null && lastBar.c <= box.top;
      if (formBuyDom) {
        volumePattern = "bearish_divergence";
        patternDir = -1;
        vetoDir = 1;
      } else if (formSellDom || retestSellDom) {
        volumePattern = "resistance_confluence";
        patternDir = -1;
      }
    } else if (box.state === "breaker" && box.side === "demand_breaker") {
      // Former Supply OB broken upward -> if formation was Sell-dominant, trapped sellers = Bullish Divergence
      retestHolds = lastBar != null && lastBar.c >= box.bottom;
      if (formSellDom) {
        volumePattern = "bullish_divergence";
        patternDir = 1;
        vetoDir = -1;
      } else if (formBuyDom || retestBuyDom) {
        volumePattern = "support_confluence";
        patternDir = 1;
      }
    }

    const obBar = bars[originIdx];
    const originCloseMs = finite(obBar?.t) ? obBar.t : null;
    const originOpenMs = finite(obBar?.ot) ? obBar.ot : originCloseMs != null ? originCloseMs - 300_000 : null;

    return {
      kind: box.kind,
      state: box.state,
      side: box.side,
      tier: box.tier ?? "internal",
      low: box.bottom,
      high: box.top,
      mid: r4(mid),
      mitigation_pct: finite(box.mitigation_pct) ? box.mitigation_pct : 0,
      origin_idx: originIdx,
      origin_open_ms: originOpenMs,
      origin_close_ms: originCloseMs,
      break_idx: breakIdx,
      breaker_idx: breakerIdx,
      formation_buy_pct: formationBuyPct,
      formation_vol: formationVol,
      formation_source: formationSource,
      retest_buy_pct: retestBuyPct,
      retest_touches: retestTouches,
      retest_bars_ago: retestBarsAgo,
      retest_holds: retestHolds,
      rel_vol_ratio: relVolRatio,
      volume_pattern: volumePattern,
      pattern_dir: patternDir,
      veto_dir: vetoDir,
      sd_confirmed: false,
      sd_sources: [],
    };
  });
}

/**
 * Streamlined S&D Overlap Validator (AL-D4):
 * Overlaps >= sdOverlapMin (50%) tag Primary Zone as `sd_confirmed` (zero duplicate boxes);
 * unmatched standalone S&D boxes are returned separately as `watch_only`.
 */
export function dedupeSdZones(primaryZones = [], externalSdBoxes = [], minOverlap = ALGO_FRAME_DEFAULTS.sdOverlapMin) {
  const zones = primaryZones.map((z) => ({ ...z, sd_sources: [...(z.sd_sources ?? [])] }));
  const watchOnly = [];

  for (const sd of Array.isArray(externalSdBoxes) ? externalSdBoxes : []) {
    const low = sd?.low ?? sd?.bottom;
    const high = sd?.high ?? sd?.top;
    if (!finite(low) || !finite(high) || high <= low) continue;
    const sdSide = String(sd.side ?? "").toLowerCase();
    const isDemandSd = sdSide.includes("demand") || sdSide === "buy" || sdSide === "long";
    const isSupplySd = sdSide.includes("supply") || sdSide === "sell" || sdSide === "short";
    const label = String(sd.source ?? "sd");

    let matched = false;
    for (const z of zones) {
      const zIsDemand = z.side === "demand" || z.side === "demand_breaker" || z.side === "bullish_fvg";
      const zIsSupply = z.side === "supply" || z.side === "supply_breaker" || z.side === "bearish_fvg";
      if ((isDemandSd && !zIsDemand) || (isSupplySd && !zIsSupply)) continue;
      if (overlapShare({ low, high }, z) >= minOverlap) {
        z.sd_confirmed = true;
        if (!z.sd_sources.includes(label)) z.sd_sources.push(label);
        matched = true;
      }
    }
    if (!matched) {
      watchOnly.push({
        source: label,
        side: isDemandSd ? "demand" : isSupplySd ? "supply" : "unknown",
        low,
        high,
        watch_only: true,
      });
    }
  }
  return { zones, watch_only_sd: watchOnly };
}

/**
 * Extracts Target Confluence candidates (AL-D5b):
 *   1. Intact L1 Structural Liquidity pools (EQH/EQL/PDH/PDL/PWH/PWL)
 *   2. Opposing Primary Zones (OB/Breaker/FVG, boosted when sd_confirmed)
 *   3. Harmonic Patterns — BOTH forming (PRZ_PROJECTED C->D magnet) & fit (D_IN_PRZ/REVERSAL_CONFIRMED T1/T2)
 *   4. Chart Patterns — BOTH forming boundary edges & fit/confirmed measured targets
 */
export function buildTargetConfluence({
  price,
  atr,
  pools = [],
  zones = [],
  harmonics = [],
  harmonicBars = [],
  chartPatterns = [],
  classicLevels = [],
  clusterAtr = ALGO_FRAME_DEFAULTS.targetClusterAtr,
} = {}) {
  if (!finite(price) || !finite(atr) || !(atr > 0)) return { above: [], below: [], all: [] };
  const raw = [];
  const add = (level, kind, source, state, weight, dirHint = 0) => {
    if (!finite(level) || level <= 0) return;
    const dist = Math.abs(level - price);
    if (dist < 0.05 * atr) return;
    raw.push({
      price: r4(level),
      side: level > price ? "above" : "below",
      dist_atr: r4(dist / atr),
      kind,
      source,
      state, // "intact" | "active" | "forming" | "fit"
      weight,
      dir_hint: dirHint,
    });
  };

  // 1. Intact L1 Structural Liquidity Pools
  for (const p of pools) {
    if (p?.broken || p?.taken) continue;
    const lvl = p.price ?? p.level ?? (finite(p.low) && finite(p.high) ? (p.low + p.high) / 2 : null);
    add(lvl, "liquidity_pool", String(p.kind ?? p.label ?? "pool"), "intact", 1.0);
  }

  // 2. Active Primary Zones (OB / Breaker / FVG)
  for (const z of zones) {
    const edge = z.mid > price ? z.low : z.high;
    const w = (z.kind === "order_block" ? 0.9 : z.kind === "breaker" ? 0.85 : 0.7) + (z.sd_confirmed ? 0.2 : 0);
    add(edge, z.kind, `${z.side}${z.sd_confirmed ? "+sd" : ""}`, "active", r4(w));
  }

  // 3. Harmonic Patterns (BOTH forming PRZ_PROJECTED & fit D_IN_PRZ/REVERSAL_CONFIRMED)
  for (const h of harmonics) {
    if (!h || isDeadHarmonicState(h.state)) continue;
    const name = String(h.pattern ?? "harmonic");
    const dir = h.direction === 1 || h.direction === -1 ? h.direction : 0;
    if (h.state === "PRZ_PROJECTED") {
      // Forming leg C -> D: PRZ mid / near edge is target magnet
      const przMid = h.prz?.prz_mid ?? (finite(h.prz?.prz_low) && finite(h.prz?.prz_high) ? (h.prz.prz_low + h.prz.prz_high) / 2 : null);
      add(przMid, "harmonic_forming_prz", `${name}:PRZ_PROJECTED`, "forming", 0.85, -dir);
    } else if (h.state === "D_IN_PRZ" || h.state === "REVERSAL_CONFIRMED") {
      // Fit pattern: T1 (0.382) and T2 (0.618) targets join confluence
      const t = h.targets ?? harmonicTargets(h, harmonicBars, { from: "d" });
      if (finite(t?.t1) && t.progress !== "t1_reached" && t.progress !== "t2_reached") {
        add(t.t1, "harmonic_fit_t1", `${name}:T1`, "fit", 1.0, dir);
      }
      if (finite(t?.t2) && t.progress !== "t2_reached") {
        add(t.t2, "harmonic_fit_t2", `${name}:T2`, "fit", 0.9, dir);
      }
    }
  }

  // 4. Chart Patterns (BOTH forming boundaries & fit/confirmed measured targets)
  for (const cp of chartPatterns) {
    if (!cp) continue;
    const name = String(cp.name ?? cp.id ?? "pattern");
    if (cp.status === "forming") {
      if (finite(cp.upper)) add(cp.upper, "chart_pattern_forming", `${name}:upper_edge`, "forming", 0.7, 1);
      if (finite(cp.lower)) add(cp.lower, "chart_pattern_forming", `${name}:lower_edge`, "forming", 0.7, -1);
    } else if (cp.status === "confirmed") {
      if (finite(cp.target)) {
        add(cp.target, "chart_pattern_fit", `${name}:measured_target`, "fit", 0.95, cp.direction ?? 0);
      }
    }
  }

  // 5. Classic Key Levels (PDH/PDL, VAH/VAL, Pivot)
  for (const cl of classicLevels) {
    add(cl?.price, "classic_level", String(cl?.label ?? cl?.kind ?? "classic"), "intact", 0.65);
  }

  // Cluster nearby targets within clusterAtr * ATR to reward true multi-instrument confluence
  const tol = clusterAtr * atr;
  const clusterSide = (items) => {
    const sorted = [...items].sort((a, b) => a.dist_atr - b.dist_atr);
    const clusters = [];
    for (const item of sorted) {
      const existing = clusters.find((c) => Math.abs(c.price - item.price) <= tol);
      if (existing) {
        existing.sources.push(`${item.kind}:${item.source}`);
        existing.states.add(item.state);
        existing.confluence_score = r4(existing.confluence_score + item.weight);
        existing.confluence_count += 1;
        if (item.kind.startsWith("harmonic_")) existing.has_harmonic = true;
        if (item.kind.startsWith("chart_pattern_")) existing.has_chart_pattern = true;
      } else {
        clusters.push({
          price: item.price,
          side: item.side,
          dist_atr: item.dist_atr,
          primary_kind: item.kind,
          sources: [`${item.kind}:${item.source}`],
          states: new Set([item.state]),
          confluence_score: r4(item.weight),
          confluence_count: 1,
          has_harmonic: item.kind.startsWith("harmonic_"),
          has_chart_pattern: item.kind.startsWith("chart_pattern_"),
        });
      }
    }
    return clusters.map((c) => ({ ...c, states: [...c.states] }));
  };

  const above = clusterSide(raw.filter((x) => x.side === "above"));
  const below = clusterSide(raw.filter((x) => x.side === "below"));
  return { above, below, all: [...above, ...below] };
}

/**
 * Single Unified Obstacle Check (AL-D4): replaces split zone_ahead + smc_zone_ahead for Algo Labs.
 */
export function unifiedZoneAhead(direction, entry, atr, zones = [], needR = 1.0, riskDist = null) {
  if ((direction !== 1 && direction !== -1) || !finite(entry) || !finite(atr) || !(atr > 0)) {
    return { blocked: false, reason: "invalid_inputs", nearest: null };
  }
  const needDist = Math.max(
    ALGO_FRAME_DEFAULTS.zoneAheadAtrFloor * atr,
    finite(riskDist) && riskDist > 0 ? needR * riskDist : 0,
  );
  let nearest = null;
  for (const z of zones) {
    const isOpposing =
      direction === 1
        ? z.side === "supply" || z.side === "supply_breaker"
        : z.side === "demand" || z.side === "demand_breaker";
    if (!isOpposing) continue;
    const edge = direction === 1 ? z.low : z.high;
    const ahead = direction === 1 ? edge - entry : entry - edge;
    if (ahead <= 0 || ahead >= needDist) continue;
    // Strong zone score: low mitigation, high dominance or sd_confirmed
    const qMit = 1 - 0.5 * Math.min(1, Math.max(0, z.mitigation_pct ?? 0));
    const dom =
      z.formation_buy_pct != null
        ? direction === 1
          ? 1 - z.formation_buy_pct
          : z.formation_buy_pct
        : 0.5;
    const score = qMit * (0.5 + dom) * (z.sd_confirmed ? 1.2 : 1.0) * (z.tier === "swing" ? 1.0 : 0.85);
    if (score >= 0.95 && (!nearest || ahead < nearest.dist)) {
      nearest = {
        dist: ahead,
        dist_atr: r4(ahead / atr),
        kind: z.kind,
        side: z.side,
        sd_confirmed: Boolean(z.sd_confirmed),
        score: r4(score),
      };
    }
  }
  return {
    blocked: Boolean(nearest),
    reason: nearest ? "unified_opposing_zone_ahead" : "clear",
    nearest,
  };
}

/**
 * Builds the canonical single-pass MarketStructureFrame v1 for one timeframe on closed bars. `opts.smcProfile` is the
 * smc-structure profile the analysis runs with (default SMC_TOOLKIT); only Algo Labs' 5m frame passes ALGO_FRAME_5M_SMC.
 */
export function buildMarketStructureFrame(candles = [], opts = {}) {
  const timeframe = String(opts.timeframe ?? "5m");
  const nowMs = finite(opts.nowMs) ? opts.nowMs : Infinity;
  const maxBars = Number.isInteger(opts.maxBars) ? opts.maxBars : ALGO_FRAME_MAX_BARS;

  const bars = smcBars(candles, { now: nowMs, maxBars });
  if (bars.length < 30) {
    return {
      schema: ALGO_STRUCTURE_FRAME_VERSION,
      available: false,
      reason: "insufficient_bars",
      timeframe,
      bar_count: bars.length,
    };
  }

  const smc = analyzeBars(bars, { timeframe, opts: opts.smcProfile ?? SMC_TOOLKIT });
  const atr = causalAtr14(bars);
  const lastBar = bars[bars.length - 1];
  const price = lastBar.c;

  // Dual-Span enrichment over active OBs + Breakers
  const obBoxes = [...(smc.order_blocks ?? []), ...(smc.breakers ?? [])];
  const enrichedObs = enrichOrderBlocksDualSpan(obBoxes, bars, opts);

  // Open FVGs folded into Primary Zones list
  const openFvgs = (smc.fvgs ?? [])
    .filter((f) => f && !f.mitigated && finite(f.bottom) && finite(f.top))
    .map((f) => ({
      kind: "fvg",
      state: "active",
      side: f.direction > 0 ? "bullish_fvg" : "bearish_fvg",
      tier: "internal",
      low: f.bottom,
      high: f.top,
      mid: r4((f.bottom + f.top) / 2),
      mitigation_pct: 0,
      volume_pattern: "neutral",
      pattern_dir: 0,
      veto_dir: 0,
      sd_confirmed: false,
      sd_sources: [],
    }));

  const deduped = dedupeSdZones([...enrichedObs, ...openFvgs], opts.externalSdBoxes ?? [], opts.sdOverlapMin);

  // L1 Structural Pools (intact EQH/EQL from smc.eq_pools + optional external PDH/PDL/PWH/PWL)
  const rawPools = Array.isArray(smc.eq_pools) ? smc.eq_pools : Array.isArray(smc.eqh_eql) ? smc.eqh_eql : [];
  const pools = [
    ...rawPools.map((p) => {
      const low = p.price_low ?? p.low ?? p.price;
      const high = p.price_high ?? p.high ?? p.price;
      const mid = p.price_mid ?? p.price ?? (finite(low) && finite(high) ? r4((low + high) / 2) : null);
      return {
        kind: p.kind ?? (p.direction > 0 ? "EQH" : "EQL"),
        price: mid,
        low,
        high,
        touches: p.touches ?? 2,
        status: p.status ?? (p.broken ? "broken" : "intact"),
        broken: p.status === "broken" || Boolean(p.broken),
      };
    }),
    ...(opts.externalPools ?? []),
  ];

  // Reclaim-only sweeps (AL-D4 / LEI-D2)
  const reclaimSweeps = (smc.sweeps ?? []).filter((s) => s && s.direction !== 0);

  const tfSec = timeframe === "15m" ? 900 : timeframe === "1H" || timeframe === "1h" ? 3600 : timeframe === "4H" || timeframe === "4h" ? 14400 : 300;
  const barOpenS = bars.map((b) =>
    finite(b?.ot) ? Math.floor(b.ot / 1000) : finite(b?.t) ? Math.floor(b.t / 1000) - tfSec : null,
  );

  // Optional auto-detection of Harmonic & Chart Patterns on the exact same causal closed `bars` so indices align 1:1
  let harmonics = Array.isArray(opts.harmonics) ? opts.harmonics : [];
  if (!opts.harmonics && opts.detectPatterns !== false && bars.length >= 50) {
    try {
      const det = detectHarmonicPatterns(bars, { timeframe, atr });
      if (det?.status === "ok") harmonics = det.patterns ?? [];
    } catch {
      harmonics = [];
    }
  }
  const harmonicsEnriched = harmonics.map((h) => {
    if (!h || isDeadHarmonicState(h.state)) return h;
    const t = h.targets ?? (h.state === "D_IN_PRZ" || h.state === "REVERSAL_CONFIRMED" ? harmonicTargets(h, bars, { from: "d" }) : null);
    return t ? { ...h, targets: t } : h;
  });
  let chartPatterns = Array.isArray(opts.chartPatterns) ? opts.chartPatterns : [];
  if (!opts.chartPatterns && opts.detectPatterns !== false && bars.length >= 40) {
    try {
      chartPatterns = detectPatterns(bars, { max: 5, recent: 20 }) ?? [];
    } catch {
      chartPatterns = [];
    }
  }

  const targetConfluence = buildTargetConfluence({
    price,
    atr,
    pools,
    zones: deduped.zones,
    harmonics: harmonicsEnriched,
    harmonicBars: bars,
    chartPatterns,
    classicLevels: opts.classicLevels ?? [],
  });

  // Dealing range (P/E/D)
  const rng = smc.range ?? null;
  const pdPct =
    rng && finite(rng.swing_high) && finite(rng.swing_low) && rng.swing_high > rng.swing_low
      ? r4(((price - rng.swing_low) / (rng.swing_high - rng.swing_low)) * 100)
      : null;

  return {
    schema: ALGO_STRUCTURE_FRAME_VERSION,
    available: true,
    timeframe,
    bar_count: bars.length,
    bar_open_s: barOpenS,
    last_close_ms: lastBar.t ?? null,
    price,
    atr,
    trend: {
      swing_dir: normTrendDir(smc.trend?.swing),
      internal_dir: normTrendDir(smc.trend?.internal),
      last_event: smc.structure?.at(-1) ?? null,
    },
    dealing_range: rng
      ? {
          high: rng.swing_high,
          low: rng.swing_low,
          eq: rng.mid,
          location: rng.location ?? "equilibrium",
          pd_pct: pdPct,
        }
      : null,
    primary_zones: deduped.zones,
    ob_volume_zones: deduped.zones.filter((z) => z.kind === "order_block" || z.kind === "breaker"),
    watch_only_sd: deduped.watch_only_sd,
    liquidity_l1: {
      pools,
      intact_pools: pools.filter((p) => !p.broken),
      reclaim_sweeps: reclaimSweeps,
    },
    harmonics: harmonicsEnriched,
    chart_patterns: chartPatterns,
    target_confluence: targetConfluence,
  };
}
