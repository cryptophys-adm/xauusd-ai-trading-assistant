// Deterministic SMC structure and volumetric zones (xauusd#780, PR-SMC1; the owner 2026-12-02 "Silakan review, validasi,
// dan implementasikan spec baru di Issue xauusd#780 ... Kerjakan bertahap dalam 3 PR"; the orchestrator's validation on
// #780 is binding). Pure, closed bars only (close_time <= now), no lookahead: every event at bar t reads only bars 0..t,
// and a pivot at i is known from bar i + k on. Nothing here reads KV or D1. Its only reader is the read-only view
// GET /api/smc-structure (src/smc-structure-view.mjs, PR-SMC2; the page is PR-SMC3), behind SMC_STRUCTURE_MODE (default
// off). It never feeds the Decision Engine or Omega. No local-engines/** code is touched (ENGINE hashes unchanged).
//
// Reuse (the orchestrator's correction 6): the turning points are chart-patterns' right-confirmed zigzag (`zigzag`, k = 2
// for the internal tier, k = 5 for the swing tier) over the bars known at each bar. The wick sweep is written once here
// (`wickSweep`) and does not reuse src/amd-analyzer.mjs: AMD's manipulation is an excursion beyond an accumulation box by
// a depth in ATR, reclaimed within a number of bars; a sweep here is one closed bar whose wick crosses a liquidity level
// and closes back, with a wick share (0.35 of the bar's range). The two answer different questions, so neither imports
// the other.
import { zigzag, normBars } from "./chart-patterns.mjs";

export const SMC_STRUCTURE_VERSION = "cryptophys.smc-structure.v1";
export const SMC_READING_VERSION = "cryptophys.smc-reading.v1";
/** The bars per timeframe the view analyses (15m, 1H, 4H, 1D). */
export const SMC_VIEW_BARS = 160;
export const SMC_DEFAULTS = Object.freeze({
  internalK: 2, swingK: 5, atrPeriod: 14,
  eqTolAtr: 0.12, eqMinGap: 3,
  pedBand: 0.05,
  obWickAtr: 1.5, obMaxActive: 4, obMaxBreakers: 3,
  fvgMinAtr: 0.15, fvgMaxPerSide: 8,
  sweepWickRatio: 0.35, maxSweeps: 12
});

/** SMC_STRUCTURE_MODE: "off" (default), "record" or "on". */
export function smcStructureMode(env) {
  const v = String(env?.SMC_STRUCTURE_MODE ?? "off").trim().toLowerCase();
  return v === "on" || v === "record" ? v : "off";
}

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (finite(x) ? Math.round(x * 1e4) / 1e4 : null);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * Pure: the closed bars as { o, h, l, c, t, v, src, ot } (t the close time in ms, ot the stored open time in ms or null), oldest first; at most `maxBars`, the newest.
 * One pass: each candle is normalised on its own by chart-patterns' `normBars` (the same validity rule), so its volume and
 * source can never attach to another bar. With a finite `now` a bar must carry a close time at or before it: an undated
 * bar is refused (it could be the forming one). With `now` = Infinity (offline study input) undated bars are kept.
 */
export function smcBars(candles, { now = Infinity, maxBars = SMC_VIEW_BARS } = {}) {
  const out = [];
  for (const raw of Array.isArray(candles) ? candles : []) {
    const bar = normBars([raw])[0];
    if (!bar) continue;
    if (Number.isFinite(now) && !(finite(bar.t) && bar.t <= now)) continue;
    const v = raw?.volume ?? raw?.v;
    const ot = Date.parse(String(raw?.open_time ?? ""));
    out.push({ ...bar, v: finite(v) ? v : null, src: typeof raw?.src === "string" ? raw.src : null, ot: Number.isFinite(ot) ? ot : null });
  }
  out.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  return Number.isFinite(maxBars) && out.length > maxBars ? out.slice(-maxBars) : out;
}

/** Pure: the simple mean true range of the `period` bars ending at `i` (from bars 0..i only), or null. */
export function atrAt(b, i, period = SMC_DEFAULTS.atrPeriod) {
  if (i < 1) return null;
  const from = Math.max(1, i - period + 1);
  let s = 0, n = 0;
  for (let j = from; j <= i; j += 1) { s += Math.max(b[j].h - b[j].l, Math.abs(b[j].h - b[j - 1].c), Math.abs(b[j].l - b[j - 1].c)); n += 1; }
  return n ? s / n : null;
}

/** Pure: the turning points known at bar t: chart-patterns' zigzag over bars 0..t, confirmed (i + k <= t), not provisional. */
export function knownPivots(b, t, k) {
  if (t < 2 * k) return [];
  return zigzag(b.slice(0, t + 1), k).filter((p) => !p.prov && p.i + k <= t);
}

/**
 * Pure: the structure events of one tier, bar by bar. A close beyond the last unbroken pivot high (low) is a break:
 * `BOS` in the trend's direction (or with no trend yet), `CHoCH` against it, `CHoCH+` against it when the trend had
 * already failed to continue (in an up trend the last pivot high was below the high before it; in a down trend the last
 * pivot low above the low before it). One break per pivot.
 */
export function structureEvents(b, { k, tier }) {
  const events = [];
  let trend = null, top = null, btm = null;
  let prevHighs = [], prevLows = [];
  for (let t = 0; t < b.length; t += 1) {
    const piv = knownPivots(b, t, k);
    const highs = piv.filter((p) => p.t === "H"), lows = piv.filter((p) => p.t === "L");
    const lastH = highs.at(-1), lastL = lows.at(-1);
    if (lastH && (!top || top.i !== lastH.i || top.p !== lastH.p)) top = { i: lastH.i, p: lastH.p, crossed: false };
    if (lastL && (!btm || btm.i !== lastL.i || btm.p !== lastL.p)) btm = { i: lastL.i, p: lastL.p, crossed: false };
    prevHighs = highs; prevLows = lows;
    const c = b[t].c;
    const ev = (pivot, direction, kind) => events.push({ tier, kind, direction, price: pivot.p, pivot_idx: pivot.i, pivot_time: b[pivot.i].t ?? null, break_idx: t, break_time: b[t].t ?? null });
    if (top && !top.crossed && t > top.i && c > top.p) {
      top.crossed = true;
      if (trend === "down") {
        const failed = prevLows.length >= 2 && prevLows.at(-1).p > prevLows.at(-2).p;
        ev(top, 1, failed ? "CHoCH+" : "CHoCH");
      } else ev(top, 1, "BOS");
      trend = "up";
    }
    if (btm && !btm.crossed && t > btm.i && c < btm.p) {
      btm.crossed = true;
      if (trend === "up") {
        const failed = prevHighs.length >= 2 && prevHighs.at(-1).p < prevHighs.at(-2).p;
        ev(btm, -1, failed ? "CHoCH+" : "CHoCH");
      } else ev(btm, -1, "BOS");
      trend = "down";
    }
  }
  return { events, trend };
}

/**
 * Pure (the one sweep rule): does closed bar `bar` sweep `level` on its `side` ("high": a bearish sweep of liquidity
 * above, "low": a bullish sweep below)? The wick crosses the level, the close comes back to its side, and the wick beyond
 * the body is at least `minRatio` of the bar's range. Returns { direction, wick_ratio } or null.
 */
export function wickSweep(bar, level, side, minRatio = SMC_DEFAULTS.sweepWickRatio) {
  if (!bar || !finite(level)) return null;
  const range = bar.h - bar.l;
  if (!(range > 0)) return null;
  if (side === "high" && bar.h > level && bar.c <= level) {
    const ratio = (bar.h - Math.max(bar.o, bar.c)) / range;
    return ratio >= minRatio ? { direction: -1, wick_ratio: r4(ratio) } : null;
  }
  if (side === "low" && bar.l < level && bar.c >= level) {
    const ratio = (Math.min(bar.o, bar.c) - bar.l) / range;
    return ratio >= minRatio ? { direction: 1, wick_ratio: r4(ratio) } : null;
  }
  return null;
}

/** Pure: the equal-high and equal-low pools of the internal tier's pivots, with their status at the last bar. */
export function equalPools(b, opts = SMC_DEFAULTS) {
  const k = opts.internalK, last = b.length - 1;
  const piv = knownPivots(b, last, k);
  const pools = [];
  for (const type of ["H", "L"]) {
    const clusters = [];
    for (const p of piv.filter((x) => x.t === type)) {
      const atr = atrAt(b, p.i + k, opts.atrPeriod);
      if (!finite(atr) || !(atr > 0)) continue;
      const tol = opts.eqTolAtr * atr;
      const c = clusters.find((cl) => Math.abs(cl.mid - p.p) <= tol && p.i - cl.members.at(-1).i >= opts.eqMinGap);
      if (c) { c.members.push(p); c.lo = Math.min(c.lo, p.p); c.hi = Math.max(c.hi, p.p); c.mid = (c.lo + c.hi) / 2; }
      else clusters.push({ members: [p], lo: p.p, hi: p.p, mid: p.p });
    }
    for (const c of clusters.filter((x) => x.members.length >= 2)) {
      const first = c.members[0], lastP = c.members.at(-1);
      const kind = type === "H" ? "EQH" : "EQL";
      let status = "intact", sweep = null;
      for (let j = lastP.i + k + 1; j <= last; j += 1) {
        const bar = b[j];
        if (type === "H" ? bar.c > c.hi : bar.c < c.lo) { status = "broken"; break; }
        const s = wickSweep(bar, type === "H" ? c.hi : c.lo, type === "H" ? "high" : "low", opts.sweepWickRatio);
        if (s && !sweep) { status = "swept"; sweep = { ...s, bar_idx: j }; }
      }
      pools.push({
        kind, tier: "internal", price_low: c.lo, price_high: c.hi, price_mid: c.mid, touches: c.members.length,
        first_idx: first.i, last_idx: lastP.i, first_time: b[first.i].t ?? null, last_time: b[lastP.i].t ?? null,
        status, source_id: `${kind.toLowerCase()}:${b[first.i].t ?? first.i}`, sweep
      });
    }
  }
  return pools.sort((a, z) => a.first_idx - z.first_idx);
}

/** Pure: the trailing swing range (the swing tier's last pivots, extended by the extremes since) and the P/E/D bands. */
export function premiumDiscount(b, opts = SMC_DEFAULTS) {
  const last = b.length - 1;
  if (last < 0) return null;
  const piv = knownPivots(b, last, opts.swingK);
  const H = piv.filter((p) => p.t === "H").at(-1), L = piv.filter((p) => p.t === "L").at(-1);
  if (!H || !L) return null;
  let hi = H.p, lo = L.p;
  for (let j = Math.min(H.i, L.i) + 1; j <= last; j += 1) { hi = Math.max(hi, b[j].h); lo = Math.min(lo, b[j].l); }
  const range = hi - lo;
  if (!(range > 0)) return null;
  const mid = (hi + lo) / 2, half = opts.pedBand / 2;
  const pct = clamp01((b[last].c - lo) / range);
  const location = pct > 0.5 + half ? "premium" : pct < 0.5 - half ? "discount" : "equilibrium";
  return {
    swing_high: hi, swing_low: lo, range, mid,
    // The bar the swing range starts on (its older pivot), for the view's bands (owner 2026-12-02: drawn from there).
    start_idx: Math.min(H.i, L.i),
    premium_extreme: [hi - opts.pedBand * range, hi], premium: [mid + half * range, hi],
    equilibrium: [mid - half * range, mid + half * range],
    discount: [lo, mid - half * range], discount_extreme: [lo, lo + opts.pedBand * range],
    pct_in_range: r4(pct), location
  };
}

/**
 * The sources whose volume is the feed's MT5 tick volume: "mt5" (the pull adapter's broker bars) and "mt5-feed" (a hole
 * filled from the feed bridge's corpus, the same venue). "mt5-exec" (a hole filled from the executor's broker, another
 * venue) and TradingView bars are not, and make a volume "mixed_source".
 */
export const MT5_FEED_SRC = Object.freeze(new Set(["mt5", "mt5-feed"]));

/**
 * Pure: the volume of an order block's bars (its origin bar to its break bar) for the volume share (the orchestrator's
 * correction 1): MT5 tick volume only. A bar not from MT5 (TradingView volume before the TV exit, in a 4H or 1D window)
 * is "mixed_source"; a bar with no volume or volume 0 is "no_volume". { volume, reason }.
 */
export function obVolume(b, from, to) {
  let sum = 0;
  for (let j = from; j <= to; j += 1) {
    if (!MT5_FEED_SRC.has(b[j].src)) return { volume: null, reason: "mixed_source" };
    if (!finite(b[j].v) || !(b[j].v > 0)) return { volume: null, reason: "no_volume" };
    sum += b[j].v;
  }
  return { volume: sum, reason: null };
}

/**
 * Pure: the order blocks of the structure breaks (both tiers): the last opposite candle before the impulse (bullish: the
 * last down candle between the pivot and the break of a bullish break), its box [low, high], trimmed to its body side when
 * the bar is longer than obWickAtr ATR. Followed bar by bar after the break: `mitigation_pct` (how deep price came into the
 * box), `mitigated` once the whole box was traded, `breaker` once a close breaks its far side (a bullish OB becomes a
 * supply breaker, a bearish one a demand breaker); a breaker closed back through its other side is dropped. At most
 * obMaxActive active OBs and obMaxBreakers breakers per side, the newest. `volume_share` is the OB's activity volume over
 * the sum of the active OBs of the same timeframe and side, null with `volume_reason` unless all of them are MT5 tick volume.
 */
export function orderBlocks(b, events, opts = SMC_DEFAULTS) {
  const last = b.length - 1;
  const seen = new Set(), obs = [];
  for (const e of [...events].sort((x, y) => x.break_idx - y.break_idx)) {
    if (e.kind !== "BOS" && !e.kind.startsWith("CHoCH")) continue;
    const bull = e.direction === 1;
    let origin = -1;
    for (let j = e.break_idx - 1; j >= Math.max(0, e.pivot_idx); j -= 1) if (bull ? b[j].c < b[j].o : b[j].c > b[j].o) { origin = j; break; }
    if (origin < 0 || seen.has(origin)) continue;
    seen.add(origin);
    const o = b[origin], atr = atrAt(b, e.break_idx, opts.atrPeriod);
    let bottom = o.l, top = o.h;
    if (finite(atr) && o.h - o.l > opts.obWickAtr * atr) { if (bull) top = Math.max(o.o, o.c); else bottom = Math.min(o.o, o.c); }
    if (!(top > bottom)) continue;
    let state = "active", mitigation = 0, breakerIdx = null, dropped = false;
    for (let j = e.break_idx + 1; j <= last; j += 1) {
      const bar = b[j];
      if (state === "breaker") {
        if (bull ? bar.c > top : bar.c < bottom) { dropped = true; break; }
        continue;
      }
      if (bull ? bar.c < bottom : bar.c > top) { state = "breaker"; breakerIdx = j; continue; }
      const depth = bull ? (top - bar.l) / (top - bottom) : (bar.h - bottom) / (top - bottom);
      if (depth > 0) mitigation = Math.max(mitigation, clamp01(depth));
      if (mitigation >= 1) state = "mitigated";
    }
    if (dropped) continue;
    const vol = obVolume(b, origin, e.break_idx);
    obs.push({
      kind: state === "breaker" ? "breaker" : "order_block", state,
      side: state === "breaker" ? (bull ? "supply_breaker" : "demand_breaker") : (bull ? "demand" : "supply"),
      direction: e.direction, top, bottom, origin_idx: origin, origin_time: o.t ?? null, break_idx: e.break_idx, break_time: b[e.break_idx].t ?? null,
      breaker_idx: breakerIdx, breaker_time: breakerIdx == null ? null : b[breakerIdx].t ?? null, tier: e.tier, event: e.kind,
      mitigation_pct: r4(mitigation), activity_volume: vol.volume, volume_reason: vol.reason, volume_share: null,
      source_id: `ob:${o.t ?? origin}`
    });
  }
  const pick = (side, state, n) => obs.filter((x) => x.side === side && x.state === state).sort((x, y) => y.origin_idx - x.origin_idx).slice(0, n);
  const active = [...pick("demand", "active", opts.obMaxActive), ...pick("supply", "active", opts.obMaxActive)];
  const breakers = [...pick("supply_breaker", "breaker", opts.obMaxBreakers), ...pick("demand_breaker", "breaker", opts.obMaxBreakers)];
  // Volume share: the denominator is the active OBs of the same timeframe and side (this chart is one timeframe).
  for (const side of ["demand", "supply"]) {
    const group = active.filter((x) => x.side === side);
    const bad = group.find((x) => x.activity_volume == null);
    const total = group.reduce((s, x) => s + (x.activity_volume ?? 0), 0);
    for (const x of group) {
      if (bad) { x.volume_share = null; x.volume_reason = x.volume_reason ?? bad.volume_reason; }
      else x.volume_share = total > 0 ? r4(x.activity_volume / total) : null;
    }
  }
  return { active, breakers };
}

/** Pure: the fair value gaps (3 bars, at least fvgMinAtr ATR wide), wick-trimmed by later bars; `filled` once closed. */
export function fairValueGaps(b, opts = SMC_DEFAULTS) {
  const last = b.length - 1, out = [];
  for (let i = 2; i <= last; i += 1) {
    const atr = atrAt(b, i, opts.atrPeriod);
    if (!finite(atr)) continue;
    const bull = b[i].l > b[i - 2].h, bear = b[i].h < b[i - 2].l;
    if (!bull && !bear) continue;
    let bottom = bull ? b[i - 2].h : b[i].h, top = bull ? b[i].l : b[i - 2].l;
    if (top - bottom < opts.fvgMinAtr * atr) continue;
    const orig = [bottom, top];
    let filled = false, filledIdx = null;
    for (let j = i + 1; j <= last; j += 1) {
      if (bull && b[j].l < top) top = Math.max(b[j].l, bottom);
      if (bear && b[j].h > bottom) bottom = Math.min(b[j].h, top);
      if (top <= bottom) { filled = true; filledIdx = j; break; }
    }
    out.push({ kind: "fvg", direction: bull ? 1 : -1, top, bottom, orig_bottom: orig[0], orig_top: orig[1], born_idx: i, born_time: b[i].t ?? null, filled, filled_idx: filledIdx, source_id: `fvg:${b[i].t ?? i}` });
  }
  const open = (d) => out.filter((x) => !x.filled && x.direction === d).sort((x, y) => y.born_idx - x.born_idx).slice(0, opts.fvgMaxPerSide);
  return { open: [...open(1), ...open(-1)], filled_count: out.filter((x) => x.filled).length };
}

/** Pure: the wick sweeps of the equal pools and the swing tier's pivots (the first sweep of each level, before it breaks). */
export function sweepEvents(b, pools, opts = SMC_DEFAULTS) {
  const last = b.length - 1, out = [];
  for (const p of pools) {
    if (!p.sweep) continue;
    const bar = b[p.sweep.bar_idx];
    out.push({ direction: p.sweep.direction, bar_idx: p.sweep.bar_idx, time: bar.t ?? null, level_price: p.kind === "EQH" ? p.price_high : p.price_low, extreme_price: p.kind === "EQH" ? bar.h : bar.l, target_source_id: p.source_id, target_kind: p.kind, wick_ratio: p.sweep.wick_ratio });
  }
  for (const pv of knownPivots(b, last, opts.swingK)) {
    const side = pv.t === "H" ? "high" : "low";
    for (let j = pv.i + opts.swingK + 1; j <= last; j += 1) {
      if (side === "high" ? b[j].c > pv.p : b[j].c < pv.p) break;
      const s = wickSweep(b[j], pv.p, side, opts.sweepWickRatio);
      if (s) { out.push({ direction: s.direction, bar_idx: j, time: b[j].t ?? null, level_price: pv.p, extreme_price: side === "high" ? b[j].h : b[j].l, target_source_id: `swing:${pv.t}:${b[pv.i].t ?? pv.i}`, target_kind: "swing", wick_ratio: s.wick_ratio }); break; }
    }
  }
  return out.sort((a, z) => a.bar_idx - z.bar_idx).slice(-opts.maxSweeps);
}

/**
 * Pure: the whole analysis of one chart: { schema, timeframe, bars, atr, trend, structure, eq_pools, range, order_blocks,
 * breakers, fvgs, sweeps }. Closed bars only, the newest `maxBars` (SMC_VIEW_BARS for the view). Prices on the bars' scale.
 */
export function analyzeSmc(candles, { timeframe = null, now = Infinity, maxBars = SMC_VIEW_BARS, opts = SMC_DEFAULTS } = {}) {
  return analyzeBars(smcBars(candles, { now, maxBars }), { timeframe, opts });
}

/** Pure: analyzeSmc over bars already normalised by `smcBars` (the view draws the same bars it analyses; indices match). */
export function analyzeBars(b, { timeframe = null, opts = SMC_DEFAULTS } = {}) {
  const empty = { schema: SMC_STRUCTURE_VERSION, timeframe, bars: b.length, last_time: b.at(-1)?.t ?? null, atr: null, trend: { swing: null, internal: null }, structure: [], eq_pools: [], range: null, order_blocks: [], breakers: [], fvgs: [], fvg_filled_count: 0, sweeps: [] };
  if (b.length < 3 * opts.swingK) return empty;
  const internal = structureEvents(b, { k: opts.internalK, tier: "internal" });
  const swing = structureEvents(b, { k: opts.swingK, tier: "swing" });
  const structure = [...internal.events, ...swing.events].sort((x, y) => x.break_idx - y.break_idx || (x.tier === "swing" ? 1 : -1));
  const pools = equalPools(b, opts);
  const obs = orderBlocks(b, structure, opts);
  const fvg = fairValueGaps(b, opts);
  return {
    ...empty, atr: atrAt(b, b.length - 1, opts.atrPeriod),
    trend: { swing: swing.trend, internal: internal.trend }, structure, eq_pools: pools, range: premiumDiscount(b, opts),
    order_blocks: obs.active, breakers: obs.breakers, fvgs: fvg.open, fvg_filled_count: fvg.filled_count, sweeps: sweepEvents(b, pools, opts),
    last_close: b.at(-1).c
  };
}

/**
 * Pure, price-free (the spec's §3F): the reading of an analysis in words, counts, ATR multiples and bars ago, never a
 * raw price: { schema, timeframe, swing_trend, internal_trend, last_structure_event, range_location, pct_in_range,
 * active_eqh_count, active_eql_count, nearest_ob_atr, nearest_fvg_atr, recent_sweeps }.
 */
export function smcReading(a) {
  const n = a?.bars ?? 0, atr = a?.atr, close = a?.last_close;
  const ago = (idx) => (Number.isInteger(idx) ? n - 1 - idx : null);
  const nearest = (boxes) => {
    if (!finite(atr) || !(atr > 0) || !finite(close)) return null;
    let best = null;
    for (const x of boxes || []) {
      const d = close > x.top ? close - x.top : close < x.bottom ? x.bottom - close : 0;
      if (best === null || d < best) best = d;
    }
    return best === null ? null : r4(best / atr);
  };
  const last = (a?.structure || []).at(-1) ?? null;
  return {
    schema: SMC_READING_VERSION, timeframe: a?.timeframe ?? null,
    swing_trend: a?.trend?.swing ?? null, internal_trend: a?.trend?.internal ?? null,
    last_structure_event: last ? { tier: last.tier, kind: last.kind, direction: last.direction, bars_ago: ago(last.break_idx) } : null,
    range_location: a?.range?.location ?? null, pct_in_range: a?.range?.pct_in_range ?? null,
    active_eqh_count: (a?.eq_pools || []).filter((p) => p.kind === "EQH" && p.status === "intact").length,
    active_eql_count: (a?.eq_pools || []).filter((p) => p.kind === "EQL" && p.status === "intact").length,
    nearest_ob_atr: nearest(a?.order_blocks), nearest_fvg_atr: nearest(a?.fvgs),
    recent_sweeps: (a?.sweeps || []).slice(-3).map((s) => ({ direction: s.direction, bars_ago: ago(s.bar_idx), target_kind: s.target_kind, wick_ratio: s.wick_ratio }))
  };
}

/**
 * Pure: the analysis's live levels as price-projection candidates (the orchestrator's correction 3): intact EQH/EQL as
 * `liquidity`, open FVGs as `fvg`, active order blocks and breakers as `order_block` (a kind src/price-projection.mjs
 * weighs once the projection-fix PR adds it; never `key_zone`, which is Z5's). [{ price, source_id, kind, label }].
 */
export function smcToProjectionCandidates(a) {
  const out = [];
  const mid = (x) => (x.top + x.bottom) / 2;
  for (const p of a?.eq_pools || []) if (p.status === "intact") out.push({ price: p.price_mid, source_id: p.source_id, kind: "liquidity", label: p.kind });
  for (const f of a?.fvgs || []) out.push({ price: mid(f), source_id: f.source_id, kind: "fvg", label: f.direction === 1 ? "Bullish FVG" : "Bearish FVG" });
  for (const o of a?.order_blocks || []) out.push({ price: mid(o), source_id: o.source_id, kind: "order_block", label: o.side === "demand" ? "Demand OB" : "Supply OB" });
  for (const o of a?.breakers || []) out.push({ price: mid(o), source_id: `${o.source_id}:breaker`, kind: "order_block", label: o.side === "supply_breaker" ? "Supply breaker" : "Demand breaker" });
  return out.filter((c) => finite(c.price));
}
