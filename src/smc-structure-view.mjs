// GET /api/smc-structure (xauusd#780 PR-SMC2): the read-only Nexus Intelligence view of the SMC structure module
// (`cryptophys.smc-structure-view.v1`, src/smc-structure.mjs). The feed's closed bars only (`scale.prices: "feed"`), the
// newest SMC_VIEW_BARS (160) per chart (5m, 15m, 1H, 4H, daily). Zero writes, zero DDL, no broker or account field, no
// local-engines/** code. SMC_STRUCTURE_MODE "off" (the default) answers before any KV read. The Decision Engine and Omega
// never read this view.
//
// Cost: structureEvents re-runs the zigzag over bars 0..t for every t (O(n^2) per tier); at 160 bars x 5 charts this is a
// few tens of ms of CPU per request (measured in test/smc-structure-view.test.mjs).

import { SMC_DEFAULTS, SMC_VIEW_BARS, analyzeBars, knownPivots, smcBars, smcReading, smcStructureMode } from "./smc-structure.mjs";
import { smcConfirmMode } from "./smc-confirm.mjs";
import { DECISION_LATEST_KEY } from "./decision-engine.mjs";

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
export function rangeStartIdx(b, opts = SMC_DEFAULTS) {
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

/** Pure: the payload of one chart from its stored candles (the bars drawn are exactly the bars analysed). */
export function smcChart(candles, chart, { now = Date.now() } = {}) {
  const b = smcBars(candles, { now, maxBars: SMC_VIEW_BARS });
  const a = analyzeBars(b, { timeframe: chart.label });
  // A bar's chart time is its open time in unix seconds, as /api/ohlcv and IntelChart use: the stored open_time (a daily
  // bar after a weekend or a short session does not open one interval before it closes), else close time - interval.
  const sec = (i) => {
    const x = Number.isInteger(i) ? b[i] : null;
    if (!x) return null;
    if (finite(x.ot)) return Math.floor(x.ot / 1000);
    return finite(x.t) ? Math.floor(x.t / 1000) - chart.interval_s : null;
  };
  // close_time: the bar's own close (unix seconds), so a short-session bar's close is never open + interval.
  const ohlcv = b.map((x, i) => ({ time: sec(i), close_time: finite(x.t) ? Math.floor(x.t / 1000) : null, open: r2(x.o), high: r2(x.h), low: r2(x.l), close: r2(x.c), volume: finite(x.v) ? x.v : null }));
  const box = (x) => ({ top: r2(x.top), bottom: r2(x.bottom) });
  const bands = a.range ? pedDisplayBands(a.range) : null;
  return {
    label: chart.label,
    interval_s: chart.interval_s,
    bars: b.length,
    ohlcv,
    trend: a.trend,
    structure: a.structure.map((e) => ({
      tier: e.tier, kind: e.kind, direction: e.direction, price: r2(e.price), pivot_time: sec(e.pivot_idx), break_time: sec(e.break_idx)
    })),
    eq_pools: a.eq_pools.map((p) => ({
      kind: p.kind, status: p.status, touches: p.touches, price_low: r2(p.price_low), price_high: r2(p.price_high),
      first_time: sec(p.first_idx), last_time: sec(p.last_idx), source_id: p.source_id
    })),
    range: a.range ? {
      swing_high: r2(a.range.swing_high), swing_low: r2(a.range.swing_low), mid: r2(a.range.mid), location: a.range.location,
      pct_in_range: a.range.pct_in_range, premium: a.range.premium.map(r2), equilibrium: a.range.equilibrium.map(r2), discount: a.range.discount.map(r2),
      // The page's three display bands (pedDisplayBands: the high, the mid and the low, each +/- 5% of the range) and the
      // swing range's first bar (rangeStartIdx), where they start.
      premium_band: bands ? bands.premium_band.map(r2) : null, eq_band: bands ? bands.eq_band.map(r2) : null,
      discount_band: bands ? bands.discount_band.map(r2) : null, start_time: sec(rangeStartIdx(b))
    } : null,
    order_blocks: a.order_blocks.map((o) => ({
      ...box(o), side: o.side, state: o.state, tier: o.tier, event: o.event, origin_time: sec(o.origin_idx), break_time: sec(o.break_idx),
      mitigation_pct: o.mitigation_pct, activity_volume: o.activity_volume, volume_share: o.volume_share, volume_reason: o.volume_reason, source_id: o.source_id
    })),
    breakers: a.breakers.map((o) => ({
      ...box(o), side: o.side, tier: o.tier, origin_time: sec(o.origin_idx), breaker_time: sec(o.breaker_idx), source_id: `${o.source_id}:breaker`
    })),
    fvgs: a.fvgs.map((f) => ({ ...box(f), direction: f.direction, born_time: sec(f.born_idx), source_id: f.source_id })),
    fvg_filled_count: a.fvg_filled_count,
    sweeps: a.sweeps.map((s) => ({
      direction: s.direction, time: sec(s.bar_idx), level_price: r2(s.level_price), extreme_price: r2(s.extreme_price),
      target_kind: s.target_kind, target_source_id: s.target_source_id, wick_ratio: s.wick_ratio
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

export async function readSmcStructureView(env, { now = Date.now() } = {}) {
  const mode = smcStructureMode(env);
  const head = { schema: SMC_STRUCTURE_VIEW_SCHEMA, mode, symbol: SYMBOL, scale: { prices: "feed" }, generated_at: new Date(now).toISOString(), bars_per_chart: SMC_VIEW_BARS, confirm: await confirmView(env) };
  if (mode === "off") return { ...head, charts: {} };
  const kv = env?.SIGNAL_CACHE;
  const charts = {};
  for (const c of SMC_CHARTS) {
    const rec = await kvJson(kv, `market-data:v2:series:${SYMBOL}|${c.interval}`);
    charts[c.tf] = smcChart(Array.isArray(rec?.candles) ? rec.candles : [], c, { now });
  }
  return { ...head, charts };
}
