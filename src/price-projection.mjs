// Deterministic Multi-Horizon Probabilistic Price Projection & Conditional Waypoint Router
// (`cryptophys.price-projection.v1`). Pure closed-bar module: zero LLM calls, zero side effects,
// zero changes to hashed ENGINE modules, and explicit price-free projection summaries for rooms.

import { kwwCalc, entropyCalc, returnDistribution } from "../local-engines/gmi/src/mizan.mjs";

export const PRICE_PROJECTION_SCHEMA = "cryptophys.price-projection.v1";
export const PRICE_PROJECTION_MODES = Object.freeze(["off", "record", "on"]);
export const MIN_PROJECTION_BARS = 60;

export const HORIZON_GRIDS = Object.freeze({
  "15m": Object.freeze([1, 2, 4, 8, 12, 16, 24]),
  "1H": Object.freeze([1, 2, 4, 8, 12, 18, 24]),
  "4H": Object.freeze([1, 2, 4, 6, 10, 14, 18]),
  "1D": Object.freeze([1, 2, 3, 5, 7, 10])
});

export const FAN_Z = Object.freeze({
  p10: -1.2815515655446004,
  p25: -0.6744897501960817,
  p50: 0,
  p75: 0.6744897501960817,
  p90: 1.2815515655446004
});

export const PRIORITY_WEIGHTS = Object.freeze({
  key_zone: 100,
  amd_draw: 90,
  chart_pattern_far: 85,
  harmonic_prz: 80,
  session: 75,
  liquidity: 70,
  // SMC order blocks and breakers (src/smc-structure.mjs smcToProjectionCandidates, xauusd#780): a retest level, ranked
  // just under the liquidity pools and above an open FVG.
  order_block: 68,
  fvg: 65,
  fibonacci: 60,
  band: 55
});

const PULLBACK_KINDS = new Set(["fvg", "order_block", "fibonacci", "band", "liquidity"]);
/** F4: analyzeAmd states with a live box (a draw and an invalidation); the others give no level and no bias. */
export const AMD_LIVE_STATES = Object.freeze(["MANIPULATION", "DISTRIBUTION"]);
/**
 * F4: detectHarmonicPatterns states that give no PRZ. A copy of src/harmonic-patterns.mjs HARMONIC_DEAD_STATES (this module
 * may not import the detector: test/harmonic-patterns-mode.test.mjs HPM-4); test/price-projection.test.mjs F4-3 pins them equal.
 */
export const HARMONIC_DEAD_STATES = Object.freeze(["INVALIDATED", "EXPIRED"]);
/** F4: detectPatterns statuses with a measured target (a breakout; "forming" has none). */
export const PATTERN_TARGET_STATUSES = Object.freeze(["confirmed", "busted"]);
/** Pure (F4): an analyzeAmd result's direction as the bias resolveRegimeBias reads ("bullish" / "bearish"), or null. */
export function amdBiasOf(amd) {
  if (!amd || typeof amd !== "object" || !AMD_LIVE_STATES.includes(amd.state)) return null;
  return amd.direction > 0 ? "bullish" : amd.direction < 0 ? "bearish" : null;
}
const INVALIDATION_KINDS = new Set(["amd_invalidation", "band", "key_zone", "liquidity"]);

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const r6 = (x) => (isNum(x) ? Math.round(x * 1000000) / 1000000 : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** Pure switch: PRICE_PROJECTION_MODE = "off" (default) | "record" | "on". */
export function priceProjectionMode(env) {
  const v = String(env?.PRICE_PROJECTION_MODE ?? "").trim().toLowerCase();
  return PRICE_PROJECTION_MODES.includes(v) ? v : "off";
}

/** Normalizes timeframe aliases ("15", "60", "240", "D", etc.) to canonical projection grids. */
export function normalizeTimeframe(tf) {
  const s = String(tf ?? "").trim().toLowerCase();
  if (s === "60" || s === "1h" || s === "h1") return "1H";
  if (s === "240" || s === "4h" || s === "h4") return "4H";
  if (s === "d" || s === "1d" || s === "d1" || s === "daily") return "1D";
  return "15m";
}

/** Standard normal CDF using Abramowitz & Stegun 7.1.26 erf approximation. */
export function normCdf(x) {
  if (!isNum(x)) return NaN;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return clamp(0.5 * (1 + sign * y), 0, 1);
}

/**
 * First-passage barrier touch probability over horizon H under entropy-adjusted GBM
 * (reflection principle), numerically stabilized against Infinity * 0 = NaN.
 */
export function firstPassageTouchProb({ close, target, mu, sigma, horizon } = {}) {
  if (!isNum(close) || close <= 0 || !isNum(target) || target <= 0 || !isNum(sigma) || sigma <= 0 || !isNum(horizon) || horizon <= 0 || !isNum(mu)) {
    return null;
  }
  if (target === close) return 1;
  const muT = mu - (sigma * sigma) / 2;
  const sH = sigma * Math.sqrt(horizon);
  const up = target > close;
  const x = up ? Math.log(target / close) : Math.log(close / target);
  const drift = up ? muT : -muT;

  const z1 = (drift * horizon - x) / sH;
  const term1 = normCdf(z1);

  const u = (-drift * horizon - x) / sH;
  const expo = (2 * drift * x) / (sigma * sigma);
  let term2 = 0;
  if (u < -6) {
    // Exact identity: expo - 0.5 * u^2 === -0.5 * ((drift*H - x) / sH)^2, bounded <= 0
    term2 = Math.exp(-0.5 * z1 * z1) / (-u * Math.sqrt(2 * Math.PI));
  } else {
    const expVal = Math.exp(expo);
    term2 = Number.isFinite(expVal) ? expVal * normCdf(u) : 1;
  }
  return r4(clamp(term1 + term2, 0, 1));
}

/**
 * The closed bars at `nowMs`, refusing by default (the orchestrator's review of #777, item 5): without a finite `nowMs`
 * nothing passes; a bar passes only when its close_time is at or before `nowMs`, or, without one, when its open_time
 * plus `intervalS` is. A bar with neither (or with only an open_time and no interval) is dropped, never assumed closed.
 */
export function filterClosedBars(bars, nowMs = null, intervalS = null) {
  const list = Array.isArray(bars) ? bars : [];
  if (!isNum(nowMs)) return [];
  const intervalMs = isNum(intervalS) && intervalS > 0 ? intervalS * 1000 : null;
  return list.filter((b) => {
    const closeParsed = Date.parse(String(b?.close_time ?? ""));
    if (Number.isFinite(closeParsed)) return closeParsed <= nowMs;
    const openParsed = Date.parse(String(b?.open_time ?? ""));
    if (Number.isFinite(openParsed) && intervalMs != null) return openParsed + intervalMs <= nowMs;
    return false;
  });
}

function computeAtr14(high, low, close) {
  const n = close.length;
  const start = Math.max(0, n - 14);
  let sum = 0, count = 0;
  for (let i = start; i < n; i++) {
    const h = high[i], l = low[i], c = close[i];
    if (!isNum(h) || !isNum(l) || !isNum(c)) continue;
    const prevC = i > 0 && isNum(close[i - 1]) ? close[i - 1] : c;
    const tr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    if (isNum(tr) && tr >= 0) { sum += tr; count++; }
  }
  return count > 0 ? sum / count : null;
}

function computeEma(series, period) {
  if (!Array.isArray(series) || series.length < period) return null;
  let ema = 0;
  for (let i = 0; i < period; i++) ema += series[i];
  ema /= period;
  const k = 2 / (period + 1);
  for (let i = period; i < series.length; i++) ema = series[i] * k + ema * (1 - k);
  return isNum(ema) ? ema : null;
}

/** Layer 1: Estimates entropy-adjusted return distribution and KWW state from closed bars. */
export function estimateDistribution(bars) {
  const valid = (Array.isArray(bars) ? bars : []).filter((b) => {
    const c = b?.close ?? b?.c;
    return isNum(c) && c > 0;
  });
  if (valid.length < MIN_PROJECTION_BARS) return null;

  const close = valid.map((b) => b.close ?? b.c);
  const high = valid.map((b) => (isNum(b?.high ?? b?.h) ? (b.high ?? b.h) : (b.close ?? b.c)));
  const low = valid.map((b) => (isNum(b?.low ?? b?.l) ? (b.low ?? b.l) : (b.close ?? b.c)));

  const { ma, sigma: kwwSigmaArr } = kwwCalc(close, 50);
  const entropyArr = entropyCalc(close, 50);
  const { adjMean, adjSigma } = returnDistribution(close, ma, kwwSigmaArr, entropyArr);

  const t = close.length - 1;
  const c = close[t];
  const mu = adjMean[t];
  const sigma = adjSigma[t];
  const kwwMa = ma[t];
  const kwwSigma = kwwSigmaArr[t];
  const entropy = entropyArr[t];
  if (!isNum(c) || !isNum(mu) || !isNum(sigma) || sigma <= 0) return null;

  const atr = computeAtr14(high, low, close);
  const ema114 = computeEma(close, 114);
  const zscore = isNum(kwwMa) && isNum(kwwSigma) && kwwSigma > 0 ? (c - kwwMa) / kwwSigma : 0;
  const lastBar = valid[t];
  const barCloseTime = lastBar?.close_time ?? lastBar?.open_time ?? null;

  return {
    close: c,
    mu,
    sigma,
    muT: mu - (sigma * sigma) / 2,
    kwwMa: isNum(kwwMa) ? kwwMa : null,
    kwwSigma: isNum(kwwSigma) ? kwwSigma : null,
    ema114,
    zscore,
    entropy: isNum(entropy) ? entropy : 0,
    atr: isNum(atr) && atr > 0 ? atr : c * sigma * 1.4,
    barCloseTime
  };
}

/** Layer 1: Computes monotonic multi-horizon quantile fan [p10, p25, p50, p75, p90]. */
export function buildProbabilisticFan({ close, mu, sigma, horizons = HORIZON_GRIDS["15m"] } = {}) {
  if (!isNum(close) || close <= 0 || !isNum(mu) || !isNum(sigma) || sigma <= 0) return [];
  const muT = mu - (sigma * sigma) / 2;
  const keys = ["p10", "p25", "p50", "p75", "p90"];
  return horizons.map((h) => {
    const row = { h };
    const sqrtH = Math.sqrt(h);
    let prevVal = 0;
    for (const k of keys) {
      const val = r2(close * Math.exp(muT * h + FAN_Z[k] * sigma * sqrtH));
      row[k] = val >= prevVal ? val : prevVal;
      prevVal = row[k];
    }
    return row;
  });
}

/**
 * Converts a HUD `chart_plane` object (plus optional structured sources: `keyZones`, `amd`,
 * `chartPatterns`, `harmonics` — #777 Comment 1 item 3) into deterministic waypoint candidates
 * with explicit `source_id` and spec priority weights.
 */
export function extractPlaneCandidates(plane, { keyZones = null, amd = null, chartPatterns = null, harmonics = null } = {}) {
  const out = [];
  const push = (price, source_id, kind, label) => {
    if (isNum(price) && price > 0 && typeof source_id === "string" && source_id) {
      out.push({ price, source_id, kind, label: label ?? source_id, priority: PRIORITY_WEIGHTS[kind] ?? 50 });
    }
  };
  const slug = (s, fallback) => {
    const cleaned = String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return cleaned || fallback;
  };

  if (plane && typeof plane === "object") {
    const kww = plane.bands?.kww;
    push(kww?.ma, "band:kww_ma", "band", "KWW mean");
    push(kww?.plus_1618, "band:kww_plus_1618", "band", "KWW +1.618σ");
    push(kww?.minus_1618, "band:kww_minus_1618", "band", "KWW -1.618σ");
    push(plane.bands?.vwap, "band:vwap", "band", "VWAP");
    push(plane.bands?.tva?.upper, "band:tva_upper", "band", "TVA upper");
    push(plane.bands?.tva?.lower, "band:tva_lower", "band", "TVA lower");

    for (const [idx, f] of (plane.liquidity?.fvg?.bull ?? []).slice(0, 3).entries()) {
      push(f?.price, `liquidity:open_bull_fvg_${idx + 1}`, "fvg", "Open bullish FVG");
    }
    for (const [idx, f] of (plane.liquidity?.fvg?.bear ?? []).slice(0, 3).entries()) {
      push(f?.price, `liquidity:open_bear_fvg_${idx + 1}`, "fvg", "Open bearish FVG");
    }
    push(plane.liquidity?.gabfx?.rbs, "liquidity:rbs", "liquidity", "RBS flip");
    push(plane.liquidity?.gabfx?.sbr, "liquidity:sbr", "liquidity", "SBR flip");
    push(plane.liquidity?.gabfx?.qm_buy, "liquidity:qm_buy", "liquidity", "QM buy");
    push(plane.liquidity?.gabfx?.qm_sell, "liquidity:qm_sell", "liquidity", "QM sell");

    const fib = plane.projection?.fib?.levels ?? {};
    push(fib["0.5"], "fibonacci:0.5", "fibonacci", "Fib 0.5");
    push(fib["0.618"], "fibonacci:0.618", "fibonacci", "Fib 0.618 OTE");
    push(fib["0.786"], "fibonacci:0.786", "fibonacci", "Fib 0.786 OTE");
    push(fib["1.272"], "fibonacci:1.272", "fibonacci", "Fib 1.272 ext");
    push(fib["1.618"], "fibonacci:1.618", "fibonacci", "Fib 1.618 ext");

    const opens = plane.session?.opens ?? {};
    push(opens.day, "session:true_day_open", "session", "True day open");
    push(opens.week, "session:true_week_open", "session", "True week open");
    const baselines = plane.session?.baselines ?? {};
    push(baselines.day_open, "session:daily_open", "session", "Daily open");
    push(baselines.week_open, "session:weekly_open", "session", "Weekly open");
    // #777 item 3: PDH / PDL from session baselines or prev_day
    const pdh = baselines.pdh ?? baselines.prev_day_high ?? plane.session?.prev_day?.high ?? plane.session?.pdh;
    const pdl = baselines.pdl ?? baselines.prev_day_low ?? plane.session?.prev_day?.low ?? plane.session?.pdl;
    push(pdh, "session:pdh", "session", "Previous day high (PDH)");
    push(pdl, "session:pdl", "session", "Previous day low (PDL)");

    const cur = plane.session?.profile?.current;
    push(cur?.poc, "session:poc", "session", "Session POC");
    push(cur?.vah, "session:vah", "session", "Session VAH");
    push(cur?.val, "session:val", "session", "Session VAL");
  }

  // #777 item 3: primary target sources (key_zone, amd_draw, chart_pattern_far, harmonic_prz)
  const kzList = Array.isArray(keyZones) ? keyZones : (Array.isArray(plane?.key_zones) ? plane.key_zones : []);
  for (const [idx, z] of kzList.slice(0, 6).entries()) {
    if (!z || typeof z !== "object") continue;
    const mid = isNum(z.mid) ? z.mid : (isNum(z.price) ? z.price : (isNum(z.low) && isNum(z.high) ? (z.low + z.high) / 2 : null));
    const side = slug(z.side ?? z.kind ?? "zone", "zone");
    push(mid, z.source_id ?? `key_zone:${side}_${idx + 1}`, "key_zone", z.label ?? `Key ${side} zone`);
  }

  // F4 (2026-12-08, #932): each source is read in the shape its real producer emits; nothing else is read.
  //   AMD       src/amd-analyzer.mjs analyzeAmd: the draw is `distribution.draw_target`, the invalidation the sweep's
  //             `manipulation.extreme_price`, only while `state` is MANIPULATION or DISTRIBUTION (INVALIDATED, EXPIRED,
  //             ACCUMULATION and NONE give no level).
  //   patterns  src/chart-patterns.mjs detectPatterns: `id`, `status` ("forming" | "confirmed" | "busted") and `target`
  //             (the measured target of the side it broke out to; null while forming).
  //   harmonics src/harmonic-patterns.mjs detectHarmonicPatterns (its result or its `patterns`): `pattern` (the id),
  //             `state` (dead: INVALIDATED, EXPIRED) and `prz.prz_mid`.
  // The chart plane (local-engines/producer/src/chart-plane.mjs buildChartPlane) carries none of the three, so there is
  // no `plane.amd`, `plane.chart_patterns` or `plane.harmonics` fallback.
  const amdObj = amd && typeof amd === "object" ? amd : null;
  if (amdObj && AMD_LIVE_STATES.includes(amdObj.state)) {
    push(amdObj.distribution?.draw_target, "amd:draw", "amd_draw", "AMD distribution draw");
    push(amdObj.manipulation?.extreme_price, "amd:invalidation", "amd_invalidation", "AMD invalidation (the sweep's extreme)");
  }

  const cpList = Array.isArray(chartPatterns) ? chartPatterns : [];
  for (const [idx, p] of cpList.slice(0, 4).entries()) {
    if (!p || typeof p !== "object" || !PATTERN_TARGET_STATUSES.includes(p.status)) continue;
    const name = slug(p.id ?? `p${idx + 1}`, `p${idx + 1}`);
    push(p.target, `chart_pattern:${name}_far`, "chart_pattern_far", `${p.name ?? p.id ?? "Pattern"} target`);
  }

  const hList = Array.isArray(harmonics) ? harmonics : (Array.isArray(harmonics?.patterns) ? harmonics.patterns : []);
  for (const [idx, h] of hList.filter((x) => x && typeof x === "object" && !HARMONIC_DEAD_STATES.includes(x.state)).slice(0, 4).entries()) {
    const name = slug(h.pattern ?? `h${idx + 1}`, `h${idx + 1}`);
    push(h.prz?.prz_mid, `harmonic:${name}_prz`, "harmonic_prz", `${h.name ?? h.pattern ?? "Harmonic"} PRZ`);
  }

  return out;
}

/** Enforces provenance invariant: drops candidates without valid price and non-empty source_id. */
export function sanitizeCandidates(candidates) {
  if (!Array.isArray(candidates)) return [];
  const out = [];
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    if (!isNum(c.price) || c.price <= 0) continue;
    const sourceId = typeof c.source_id === "string" ? c.source_id.trim() : "";
    if (!sourceId) continue;
    const kind = typeof c.kind === "string" && c.kind.trim() ? c.kind.trim() : "liquidity";
    const priority = isNum(c.priority) ? c.priority : (PRIORITY_WEIGHTS[kind] ?? 50);
    out.push({
      price: r2(c.price),
      source_id: sourceId,
      kind,
      label: typeof c.label === "string" && c.label.trim() ? c.label.trim() : sourceId,
      priority
    });
  }
  return out;
}

/**
 * #777 Comment 1 item 4: resolves structural regime bias from explicit override, else majority
 * of available structural signals (TVA slope, KWW / EMA-114 alignment, AMD3 bias), falling
 * back to return drift + KWW z-score when no structural signal is supplied.
 */
export function resolveRegimeBias({ regimeBias, mu, zscore, close = null, kwwMa = null, ema114 = null, tvaSlope = null, amdBias = null } = {}) {
  const b = typeof regimeBias === "string" ? regimeBias.trim().toLowerCase() : "";
  if (b === "bullish" || b === "bearish" || b === "neutral") return b;

  let votes = 0;
  let score = 0;
  if (isNum(tvaSlope) && Math.abs(tvaSlope) > 1e-9) {
    votes += 1;
    score += tvaSlope > 0 ? 1 : -1;
  }
  if (isNum(close) && (isNum(kwwMa) || isNum(ema114))) {
    if (isNum(kwwMa) && isNum(ema114)) {
      votes += 1;
      if (close > kwwMa && close > ema114) score += 1;
      else if (close < kwwMa && close < ema114) score -= 1;
    } else {
      const ref = isNum(ema114) ? ema114 : kwwMa;
      if (close !== ref) {
        votes += 1;
        score += close > ref ? 1 : -1;
      }
    }
  }
  const ab = typeof amdBias === "string" ? amdBias.trim().toLowerCase() : "";
  if (ab === "bullish" || ab === "buy" || ab === "up") {
    votes += 1;
    score += 1;
  } else if (ab === "bearish" || ab === "sell" || ab === "down") {
    votes += 1;
    score -= 1;
  }

  if (votes > 0) {
    if (score >= 1) return "bullish";
    if (score <= -1) return "bearish";
  }
  if (mu > 0 && zscore >= 0.25) return "bullish";
  if (mu < 0 && zscore <= -0.25) return "bearish";
  return "neutral";
}

function fanEnvelopeAt(fan, h) {
  if (!fan.length) return null;
  let best = fan[0];
  let bestDist = Math.abs(fan[0].h - h);
  for (const row of fan) {
    const d = Math.abs(row.h - h);
    if (d < bestDist) { best = row; bestDist = d; }
  }
  return best;
}

/**
 * Touch probabilities on the fixed horizon grid (the orchestrator's review of #777, item 1): P(touch by h) at every grid
 * h, and `touch_prob` = P(touch within the grid's last horizon). The waypoint's own `h` places it on the chart only; a
 * probability is never read at an h chosen from the level's distance (that made every level read about 0.22-0.28).
 */
function touchFields({ close, target, mu, sigma, horizons }) {
  const grid = Array.isArray(horizons) && horizons.length ? horizons : [];
  const touch_by_h = grid.map((h) => ({ h, p: firstPassageTouchProb({ close, target, mu, sigma, horizon: h }) }));
  const last = touch_by_h.at(-1);
  return { touch_prob: last ? last.p : null, touch_horizon: last ? last.h : null, touch_by_h };
}

function estimateReachHorizon(price, close, sigma, minH, maxH) {
  if (!isNum(price) || price <= 0 || !isNum(close) || close <= 0 || !isNum(sigma) || sigma <= 0) return minH;
  const dist = Math.abs(Math.log(price / close));
  const rawH = Math.round(Math.pow(dist / Math.max(sigma * 1.1, 1e-6), 2));
  return clamp(Math.max(minH, rawH), minH, maxH);
}

/** Layer 2: Builds conditional base_case & invalidation_case trajectories from deterministic waypoints. */
export function buildConditionalScenarios({ close, atr, mu, sigma, zscore = 0, kwwMa = null, ema114 = null, tvaSlope = null, amdBias = null, fan = [], regimeBias = null, candidates = [] } = {}) {
  const bias = resolveRegimeBias({ regimeBias, mu, zscore, close, kwwMa, ema114, tvaSlope, amdBias });
  const maxH = fan.length ? fan[fan.length - 1].h : 24;
  const all = sanitizeCandidates(candidates);

  // When bias is neutral, align base direction toward KWW mean (mean-reversion) or sign of drift.
  const baseDir = bias === "bullish" ? 1
    : bias === "bearish" ? -1
    : (isNum(kwwMa) && kwwMa !== close ? (kwwMa > close ? 1 : -1) : (mu >= 0 ? 1 : -1));

  const onBaseSide = (p) => (baseDir > 0 ? p > close : p < close);
  const onCounterSide = (p) => (baseDir > 0 ? p < close : p > close);
  const inFanAt = (price, h, expand = 1.0) => {
    const row = fanEnvelopeAt(fan, h);
    if (!row) return true;
    const half = ((row.p90 - row.p10) / 2) * expand;
    const mid = (row.p90 + row.p10) / 2;
    return price >= mid - half && price <= mid + half;
  };

  const horizons = fan.map((row) => row.h);
  const touch = (price) => touchFields({ close, target: price, mu, sigma, horizons });
  const dist = (p) => Math.abs(p - close);

  // --- Invalidation barrier first (item 2): the nearest counter-side invalidation level. ---
  const invCandidates = all
    .filter((c) => INVALIDATION_KINDS.has(c.kind) && onCounterSide(c.price) && dist(c.price) >= 0.2 * atr)
    .map((c) => ({ ...c, h: estimateReachHorizon(c.price, close, sigma, 1, Math.min(12, maxH)) }))
    .sort((a, b) => dist(a.price) - dist(b.price));
  const inv = invCandidates[0] ?? null;

  // --- Base case ---
  const baseWaypoints = [{ h: 0, price: r2(close), role: "anchor", source_id: "feed:last_close" }];
  const pbMaxH = Math.min(6, maxH);
  // The pullback can never be the invalidation level (item 2): with a barrier, it lies strictly between the close and the
  // barrier, at least 0.25 ATR from each; a level at the barrier's price is the barrier, not a pullback.
  const pbCandidates = all
    .filter((c) => PULLBACK_KINDS.has(c.kind) && onCounterSide(c.price) && dist(c.price) >= 0.25 * atr)
    .filter((c) => !inv || (dist(c.price) < dist(inv.price) && Math.abs(inv.price - c.price) >= 0.25 * atr && c.source_id !== inv.source_id))
    .map((c) => ({ ...c, h: estimateReachHorizon(c.price, close, sigma, 1, pbMaxH) }))
    .filter((c) => inFanAt(c.price, c.h, 1.0))
    .sort((a, b) => dist(a.price) - dist(b.price));

  let minTargetH = 2;
  if (pbCandidates.length > 0) {
    const pb = pbCandidates[0];
    baseWaypoints.push({ h: pb.h, price: pb.price, role: "pullback", source_id: pb.source_id, ...touch(pb.price) });
    minTargetH = Math.min(maxH, pb.h + 1);
  }

  const targetCandidates = all
    .filter((c) => onBaseSide(c.price) && dist(c.price) >= 0.2 * atr)
    .map((c) => ({ ...c, h: estimateReachHorizon(c.price, close, sigma, minTargetH, maxH) }))
    .filter((c) => inFanAt(c.price, c.h, 1.0))
    .sort((a, b) => (b.priority - a.priority) || (dist(a.price) - dist(b.price)));

  if (targetCandidates.length > 0) {
    const tgt = targetCandidates[0];
    baseWaypoints.push({ h: tgt.h, price: tgt.price, role: "target", source_id: tgt.source_id, ...touch(tgt.price) });
  }

  // --- Invalidation case ---
  const invWaypoints = [{ h: 0, price: r2(close), role: "anchor", source_id: "feed:last_close" }];
  let triggerCondition = baseDir > 0
    ? "Close below invalidation threshold"
    : "Close above invalidation threshold";

  if (inv) {
    triggerCondition = `Close ${baseDir > 0 ? "below" : "above"} ${inv.label} (${inv.price})`;
    invWaypoints.push({ h: inv.h, price: inv.price, role: "invalidation", source_id: inv.source_id, ...touch(inv.price) });

    const altCandidates = all
      .filter((c) => onCounterSide(c.price) && (baseDir > 0 ? c.price < inv.price : c.price > inv.price))
      .map((c) => ({ ...c, h: estimateReachHorizon(c.price, close, sigma, Math.min(maxH, inv.h + 1), maxH) }))
      .filter((c) => inFanAt(c.price, c.h, 1.15))
      .sort((a, b) => (b.priority - a.priority) || (Math.abs(a.price - inv.price) - Math.abs(b.price - inv.price)));

    if (altCandidates.length > 0) {
      const alt = altCandidates[0];
      invWaypoints.push({ h: alt.h, price: alt.price, role: "alt_target", source_id: alt.source_id, ...touch(alt.price) });
    }
  }

  return {
    bias,
    base_case: {
      label: bias === "neutral"
        ? "Mean-reversion scenario inside current range"
        : baseDir > 0 ? "Continuation toward upper liquidity" : "Continuation toward lower liquidity",
      waypoints: baseWaypoints
    },
    invalidation_case: {
      trigger_condition: triggerCondition,
      waypoints: invWaypoints
    }
  };
}

/** Top-level builder producing a complete `cryptophys.price-projection.v1` payload. */
export function buildPriceProjection({
  bars = [],
  timeframe = "15m",
  plane = null,
  keyZones = null,
  amd = null,
  chartPatterns = null,
  harmonics = null,
  candidates = [],
  regimeBias = null,
  mode = "record",
  calibrated = false,
  nowMs = null,
  intervalS = null
} = {}) {
  const tf = normalizeTimeframe(timeframe);
  const closed = filterClosedBars(bars, nowMs, intervalS);
  const dist = estimateDistribution(closed);

  if (!dist) {
    // Without a finite nowMs the closed-bar filter refuses every bar (item 5): say so, rather than "insufficient_bars".
    return {
      schema: PRICE_PROJECTION_SCHEMA,
      mode,
      calibrated: Boolean(calibrated),
      symbol: "OANDA:XAUUSD",
      timeframe: tf,
      scale: { prices: "feed" },
      available: false,
      reason: isNum(nowMs) ? "insufficient_bars" : "now_required",
      anchor: null,
      fan: [],
      scenarios: null
    };
  }

  const horizons = HORIZON_GRIDS[tf] ?? HORIZON_GRIDS["15m"];
  const fan = buildProbabilisticFan({ close: dist.close, mu: dist.mu, sigma: dist.sigma, horizons });
  const mergedCandidates = [...extractPlaneCandidates(plane, { keyZones, amd, chartPatterns, harmonics }), ...(Array.isArray(candidates) ? candidates : [])];
  // F4: the chart plane's TVA channel carries `slope_per_bar` (buildChartPlane's tvaChannel); analyzeAmd's `direction` is
  // +1 / -1 / 0 and counts only while its state is live.
  const tvaSlope = isNum(plane?.bands?.tva?.slope_per_bar) ? plane.bands.tva.slope_per_bar : null;
  const amdBias = amdBiasOf(amd);
  const scenarios = buildConditionalScenarios({
    close: dist.close,
    atr: dist.atr,
    mu: dist.mu,
    sigma: dist.sigma,
    zscore: dist.zscore,
    kwwMa: dist.kwwMa,
    ema114: dist.ema114,
    tvaSlope,
    amdBias,
    fan,
    regimeBias,
    candidates: mergedCandidates
  });

  return {
    schema: PRICE_PROJECTION_SCHEMA,
    mode,
    calibrated: Boolean(calibrated),
    symbol: "OANDA:XAUUSD",
    timeframe: tf,
    scale: { prices: "feed" },
    available: true,
    anchor: {
      bar_close_time: dist.barCloseTime,
      close: r2(dist.close),
      atr: r2(dist.atr),
      sigma_per_bar: r6(dist.sigma),
      mu_per_bar: r6(dist.mu),
      regime_bias: scenarios.bias
    },
    fan,
    scenarios: {
      base_case: scenarios.base_case,
      invalidation_case: scenarios.invalidation_case
    }
  };
}

/**
 * Pure price-free summary for agent rooms (ROOM_RULES: never emit raw prices,
 * only normalized ATR distances and calibrated/uncalibrated touch probabilities).
 */
export function priceProjectionReading(projection) {
  if (!projection || projection.available !== true || !projection.anchor) {
    return {
      schema: PRICE_PROJECTION_SCHEMA,
      mode: projection?.mode ?? "off",
      calibrated: Boolean(projection?.calibrated),
      timeframe: projection?.timeframe ?? "15m",
      available: false,
      reason: projection?.reason ?? "unavailable"
    };
  }
  const close = projection.anchor.close;
  const atr = Math.max(Number(projection.anchor.atr) || 1, 1e-6);
  const toReadingWp = (w) => ({
    h: w.h,
    role: w.role,
    source_id: w.source_id,
    side: w.price > close ? "above" : w.price < close ? "below" : "at",
    distance_atr: r2(Math.abs(w.price - close) / atr),
    ...(isNum(w.touch_prob) ? { touch_prob: w.touch_prob, touch_horizon: w.touch_horizon } : {})
  });

  return {
    schema: PRICE_PROJECTION_SCHEMA,
    mode: projection.mode,
    calibrated: projection.calibrated,
    timeframe: projection.timeframe,
    available: true,
    regime_bias: projection.anchor.regime_bias,
    fan_spread_atr: (projection.fan ?? []).map((f) => ({
      h: f.h,
      iqr_atr: r2((f.p75 - f.p25) / atr),
      outer_atr: r2((f.p90 - f.p10) / atr)
    })),
    scenarios: {
      base_case: {
        label: projection.scenarios?.base_case?.label ?? null,
        waypoints: (projection.scenarios?.base_case?.waypoints ?? []).map(toReadingWp)
      },
      invalidation_case: {
        waypoints: (projection.scenarios?.invalidation_case?.waypoints ?? []).map(toReadingWp)
      }
    }
  };
}
