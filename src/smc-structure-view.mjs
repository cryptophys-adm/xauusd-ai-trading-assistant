// GET /api/smc-structure (xauusd#780 PR-SMC2): the read-only Nexus Intelligence view of the SMC structure module
// (`cryptophys.smc-structure-view.v1`, src/smc-structure.mjs). The feed's closed bars only (`scale.prices: "feed"`) per
// chart (5m, 15m, 1H, 4H, daily). Zero writes, zero DDL, no broker or account field, no local-engines/** code.
// SMC_STRUCTURE_MODE "off" (the default) answers before any KV read. The Decision Engine and Omega never read this view.
//
// Profile (owner 2026-12-02): the view, and only the view, analyses with SMC_TOOLKIT: internal pivots k = 5, the swing tier
// and P/E/D's trailing swing leg on 50-bar swings, over up to 500 closed bars per chart (`analyzeBars`); it draws the
// newest SMC_VIEW_BARS (160) of them. Every time it serves for a drawing is a drawn bar's (see smcChart for what is
// dropped and what is clamped to the chart's left edge). The studies keep SMC_V1 (src/smc-structure.mjs).
//
// Cost: structureEvents is one forward pass per tier (O(n * k)); five charts of 500 analysed bars measure about 40 ms of
// CPU per request, against about 20-30 ms for main's O(n^2) pass over five charts of 160 bars (the same input and method:
// test/smc-structure-view.test.mjs SV-4, one call after a warm-up).

import { SMC_TOOLKIT, SMC_V1, SMC_VIEW_BARS, analyzeBars, knownPivots, smcBars, smcReading, smcStructureMode } from "./smc-structure.mjs";
import { smcConfirmMode } from "./smc-confirm.mjs";
import { DECISION_LATEST_KEY } from "./decision-engine.mjs";
import { ictSetupMode, analyzeIctSetup, ictSetupReading, killZoneWindows, ICT_RULES } from "./ict-setup.mjs";

export const SMC_STRUCTURE_VIEW_SCHEMA = "cryptophys.smc-structure-view.v1";
const SYMBOL = "OANDA:XAUUSD";

export const SMC_CHARTS = Object.freeze([
  // 5m (owner 2026-12-02: "perlu ditambahkan tf 5m sebagai konfirmasi di semua keputusan"): display only, as the others.
  Object.freeze({ tf: "5", label: "5m", interval: "5m", interval_s: 300 }),
  Object.freeze({ tf: "15", label: "15m", interval: "15m", interval_s: 900 }),
  Object.freeze({ tf: "60", label: "1H", interval: "1h", interval_s: 3_600 }),
  Object.freeze({ tf: "240", label: "4H", interval: "4h", interval_s: 14_400 }),
  Object.freeze({ tf: "D", label: "daily", interval: "1D", interval_s: 86_400 })
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const parse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? null); } catch { return null; } };

async function kvJson(kv, key) {
  try { return parse(await kv?.get?.(key)); } catch { return null; }
}

/**
 * Pure: the bar the swing range starts on, found as premiumDiscount (src/smc-structure.mjs, unchanged) finds its range:
 * the older of the last known swing high and swing low (knownPivots with the swing k); null when either is missing.
 */
export function rangeStartIdx(b, opts = SMC_V1) {
  const last = b.length - 1;
  if (last < 0) return null;
  const piv = knownPivots(b, last, opts.swingK);
  const H = piv.filter((p) => p.t === "H").at(-1), L = piv.filter((p) => p.t === "L").at(-1);
  return H && L ? Math.min(H.i, L.i) : null;
}

/** The half width of a display band, as a share of the swing range (owner 2026-12-02: each band is 10% of it). */
export const PED_DISPLAY_HALF = 0.05;
/**
 * Pure: the page's P/E/D display bands (owner 2026-12-02, the orchestrator's ruling on the owner's reference), from
 * premiumDiscount's own swing high, swing low and mid, with range = high - low:
 *   premium_band  = [high - 0.05 * range, high + 0.05 * range]
 *   eq_band       = [mid  - 0.05 * range, mid  + 0.05 * range]
 *   discount_band = [low  - 0.05 * range, low  + 0.05 * range]
 * Each is 10% of the range wide. Display only: premiumDiscount's own zones and `location` (the "premium · 66%" fact) are
 * unchanged and are what the studies measure.
 */
export function pedDisplayBands(range) {
  const hi = range?.swing_high, lo = range?.swing_low, mid = range?.mid;
  if (![hi, lo, mid].every(finite) || !(hi > lo)) return null;
  const w = PED_DISPLAY_HALF * (hi - lo);
  return { premium_band: [hi - w, hi + w], eq_band: [mid - w, mid + w], discount_band: [lo - w, lo + w] };
}

/** The profile the view (and so the page) analyses with. */
export const SMC_VIEW_PROFILE = SMC_TOOLKIT;

/** Pure: the profile's facts the page shows ("Toolkit · swing 50 · internal 5"). */
export function smcProfileInfo(profile = SMC_VIEW_PROFILE) {
  const toolkit = Number.isInteger(profile?.swingLookback);
  return {
    name: profile === SMC_TOOLKIT ? "toolkit" : profile === SMC_V1 ? "v1" : "custom",
    internal_k: profile.internalK, swing_lookback: toolkit ? profile.swingLookback : profile.swingK,
    analysis_bars: Number.isInteger(profile.analyzeBars) ? profile.analyzeBars : SMC_VIEW_BARS, drawn_bars: SMC_VIEW_BARS
  };
}

/**
 * Pure: the payload of one chart from its stored candles. The analysis reads up to `profile.analyzeBars` closed bars (b);
 * `ohlcv` is their newest SMC_VIEW_BARS, b[off..] (off = b.length - 160 when longer), so an index i of b is ohlcv's
 * i - off and every time below is ohlcv[i - off].time. What starts before the drawn bars (i < off):
 *   dropped:  a structure event whose break is before them; an EQH/EQL pool whose last touch is; a sweep that is;
 *   clamped:  to the first drawn bar (the chart's left edge): a structure event's pivot (its break is drawn), a pool's
 *             first touch, an order block's origin and break, a breaker's origin and flip, a fair value gap's birth and
 *             the P/E/D range's start; each clamped box and the range carry `from_edge: true` (the table says "before
 *             the chart" instead of a time). The range itself (its high, low, bands, location) is the analysis's, the
 *             same whether ohlcv is trimmed or not.
 * The reading (price-free) is the whole analysis's.
 */
export function smcChart(candles, chart, { now = Date.now(), profile = SMC_VIEW_PROFILE } = {}) {
  const b = smcBars(candles, { now, maxBars: Number.isInteger(profile.analyzeBars) ? profile.analyzeBars : SMC_VIEW_BARS });
  const a = analyzeBars(b, { timeframe: chart.label, opts: profile });
  const off = Math.max(0, b.length - SMC_VIEW_BARS);
  // A bar's chart time is its open time in unix seconds, as /api/ohlcv and IntelChart use: the stored open_time (a daily
  // bar after a weekend or a short session does not open one interval before it closes), else close time - interval.
  const sec = (i) => {
    const x = Number.isInteger(i) ? b[i] : null;
    if (!x) return null;
    if (finite(x.ot)) return Math.floor(x.ot / 1000);
    return finite(x.t) ? Math.floor(x.t / 1000) - chart.interval_s : null;
  };
  const drawn = (i) => Number.isInteger(i) && i >= off;
  // The time of bar i, clamped to the first drawn bar (the chart's left edge).
  const edge = (i) => (Number.isInteger(i) ? sec(Math.max(i, off)) : null);
  const early = (i) => (Number.isInteger(i) && i < off ? { from_edge: true } : {});
  // close_time: the bar's own close (unix seconds), so a short-session bar's close is never open + interval.
  const ohlcv = b.slice(off).map((x, j) => ({ time: sec(off + j), close_time: finite(x.t) ? Math.floor(x.t / 1000) : null, open: r2(x.o), high: r2(x.h), low: r2(x.l), close: r2(x.c), volume: finite(x.v) ? x.v : null }));
  const box = (x) => ({ top: r2(x.top), bottom: r2(x.bottom) });
  // An order block's or breaker's volume (owner 2026-12-02, display only): tick volume split by bar direction over its
  // formation bars (obVolumeSplit), and its share of every box drawn on this chart (drawnVolumeShares). Raw volumes, no price.
  const vols = (o) => ({ vol_total: o.vol_total, vol_buy: o.vol_buy, vol_sell: o.vol_sell, buy_pct: o.buy_pct, vol_share_drawn: o.vol_share_drawn });
  const bands = a.range ? pedDisplayBands(a.range) : null;
  // The range's first bar: the Toolkit's leg start (premiumDiscount's start_idx), V1's rangeStartIdx.
  const start = a.range ? (Number.isInteger(a.range.start_idx) ? a.range.start_idx : rangeStartIdx(b, profile)) : null;
  return {
    label: chart.label,
    interval_s: chart.interval_s,
    bars: ohlcv.length,
    analysed_bars: b.length,
    ohlcv,
    trend: a.trend,
    structure: a.structure.filter((e) => drawn(e.break_idx)).map((e) => ({
      tier: e.tier, kind: e.kind, direction: e.direction, price: r2(e.price), pivot_time: edge(e.pivot_idx), break_time: sec(e.break_idx)
    })),
    eq_pools: a.eq_pools.filter((p) => drawn(p.last_idx)).map((p) => ({
      kind: p.kind, status: p.status, touches: p.touches, price_low: r2(p.price_low), price_high: r2(p.price_high),
      first_time: edge(p.first_idx), last_time: sec(p.last_idx), source_id: p.source_id, ...early(p.first_idx)
    })),
    range: a.range ? {
      swing_high: r2(a.range.swing_high), swing_low: r2(a.range.swing_low), mid: r2(a.range.mid), location: a.range.location,
      pct_in_range: a.range.pct_in_range, premium: a.range.premium.map(r2), equilibrium: a.range.equilibrium.map(r2), discount: a.range.discount.map(r2),
      // The page's three display bands (pedDisplayBands: the high, the mid and the low, each +/- 5% of the range) and the
      // swing range's first bar, where they start (the chart's left edge when it is older than the drawn bars).
      premium_band: bands ? bands.premium_band.map(r2) : null, eq_band: bands ? bands.eq_band.map(r2) : null,
      discount_band: bands ? bands.discount_band.map(r2) : null, start_time: edge(start), ...early(start)
    } : null,
    order_blocks: a.order_blocks.map((o) => ({
      ...box(o), side: o.side, state: o.state, tier: o.tier, event: o.event, origin_time: edge(o.origin_idx), break_time: edge(o.break_idx),
      mitigation_pct: o.mitigation_pct, activity_volume: o.activity_volume, volume_share: o.volume_share, volume_reason: o.volume_reason, ...vols(o), source_id: o.source_id, ...early(o.origin_idx)
    })),
    breakers: a.breakers.map((o) => ({
      ...box(o), side: o.side, tier: o.tier, origin_time: edge(o.origin_idx), breaker_time: edge(o.breaker_idx), volume_reason: o.volume_reason, ...vols(o), source_id: `${o.source_id}:breaker`, ...early(o.breaker_idx)
    })),
    // The distribution column's denominator (display only): every order block and breaker above, both sides; `partial`
    // when some of them have no MT5 volume (their share is null and they are left out).
    ob_volume: a.ob_volume,
    fvgs: a.fvgs.map((f) => ({ ...box(f), direction: f.direction, born_time: edge(f.born_idx), source_id: f.source_id, ...early(f.born_idx) })),
    fvg_filled_count: a.fvg_filled_count,
    sweeps: a.sweeps.filter((x) => drawn(x.bar_idx)).map((x) => ({
      direction: x.direction, time: sec(x.bar_idx), level_price: r2(x.level_price), extreme_price: r2(x.extreme_price),
      target_kind: x.target_kind, target_source_id: x.target_source_id, wick_ratio: x.wick_ratio
    })),
    reading: smcReading(a)
  };
}

/** Read-only SMC structure view payload (`cryptophys.smc-structure-view.v1`). Off: no KV read. */
/**
 * SMC_CONFIRM_MODE's row (owner 2026-12-02): the mode and the latest decision's 5m confirmation, price-free
 * ({ mode, side, status, kind, at_ms }; side and status null when the latest decision is no entry or unread).
 */
export function confirmOf(mode, decision) {
  const c = decision?.smc_confirm;
  const ok = c && typeof c === "object" && ["confirmed", "waiting", "missing", "unread"].includes(c.status);
  return { mode, side: ok && (c.side === "BUY" || c.side === "SELL") ? c.side : null, status: ok ? c.status : null, kind: ok && typeof c.kind === "string" ? c.kind : null, at_ms: ok && Number.isFinite(c.at_ms) ? c.at_ms : null };
}
async function confirmView(env) {
  const mode = smcConfirmMode(env);
  return confirmOf(mode, mode === "off" ? null : await kvJson(env?.SIGNAL_CACHE, DECISION_LATEST_KEY));
}

/** The charts whose ICT panel shades the kill zones (intraday only: a 4H or daily bar spans several sessions). */
export const ICT_KILL_ZONE_TFS = Object.freeze(["5", "15", "60"]);
/**
 * ICT setup layer (src/ict-setup.mjs, ICT_SETUP_MODE not off): the ICT state machine on one chart's own closed bars, as
 * the panel shows it: the price-free reading (ictSetupReading), `calibrated` (true on 15m only: the rules were
 * pre-registered on 15m; elsewhere display only) and the kill-zone windows over the chart's drawn time span (unix
 * seconds; intraday charts only). Pure. `ctx`: { candles: { tf: candles }, now }.
 */
export function ictChart(chart, ctx) {
  const c = ctx.candles || {};
  const own = c[chart.tf] || [];
  let reading = null;
  try {
    reading = ictSetupReading(analyzeIctSetup(own, { now: ctx.now, d1Bars: c.D || [], h1Bars: c["60"] || [], h4Bars: c["240"] || [], m5Bars: chart.tf === "15" ? c["5"] || null : null }));
  } catch { reading = null; }
  const drawn = smcBars(own, { now: ctx.now, maxBars: SMC_VIEW_BARS });
  const from = drawn[0] && finite(drawn[0].t) ? (finite(drawn[0].ot) ? drawn[0].ot : drawn[0].t - chart.interval_s * 1000) : null, to = drawn.at(-1)?.t ?? null;
  const kill_zones = ICT_KILL_ZONE_TFS.includes(chart.tf) && finite(from) && finite(to)
    ? killZoneWindows(from, to).map((w) => ({ id: w.id, label: w.label, from: Math.floor(w.from_ms / 1000), to: Math.floor(w.to_ms / 1000) }))
    : [];
  return { calibrated: chart.tf === "15", rules_tf: "15m", bars: Math.min(drawn.length, ICT_RULES.bars), reading, kill_zones, span: finite(from) && finite(to) ? { from: Math.floor(from / 1000), to: Math.floor(to / 1000) } : null };
}

export async function readSmcStructureView(env, { now = Date.now() } = {}) {
  const mode = smcStructureMode(env);
  const ictMode = ictSetupMode(env);
  const head = { schema: SMC_STRUCTURE_VIEW_SCHEMA, mode, symbol: SYMBOL, scale: { prices: "feed" }, generated_at: new Date(now).toISOString(), bars_per_chart: SMC_VIEW_BARS, confirm: await confirmView(env), profile: smcProfileInfo(),
    // ICT setup layer: the switch's value, so the page shows the panel only while it is not off.
    ...(ictMode !== "off" ? { ict: { mode: ictMode } } : {}) };
  if (mode === "off") return { ...head, charts: {} };
  const kv = env?.SIGNAL_CACHE;
  const charts = {}, candles = {};
  for (const c of SMC_CHARTS) {
    const rec = await kvJson(kv, `market-data:v2:series:${SYMBOL}|${c.interval}`);
    candles[c.tf] = Array.isArray(rec?.candles) ? rec.candles : [];
    charts[c.tf] = smcChart(candles[c.tf], c, { now });
  }
  // ICT_SETUP_MODE not off: each chart's ICT panel (no further KV read: the candles above).
  if (ictMode !== "off") for (const c of SMC_CHARTS) charts[c.tf] = { ...charts[c.tf], ict: ictChart(c, { candles, now }) };
  return { ...head, charts };
}
