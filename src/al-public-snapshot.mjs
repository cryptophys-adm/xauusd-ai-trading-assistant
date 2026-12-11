// AL_INTEGRATION surface `public` (owner 2026-12-11), the writer: at each Algo Labs 5m run (runAlgoLabsPaperCron in
// src/algo-labs-view.mjs, about 8 s after the 5m close, only while ALGO_LABS_MODE is paper), when the surface is not off,
// the run's own context (the frames it already built on closed bars; no second frame build) becomes one compact snapshot
// at KV `al:public:snapshot:v1` (latest only). The reader (src/al-public.mjs) serves it beside
// PublicProjection.analysis(). Only src/algo-labs-view.mjs imports this module (test/al-public.test.mjs ALP-9): it reaches
// the Algo Labs frame module, which the public path must not.
//
// The snapshot keeps the zones' bands (to match the public zones by overlap at read time) and the pools' levels; the
// reader publishes the bands of neither, only the pools' levels (R2) and price-free words, shares, counts and times.
import { dedupeSdZones } from "./algo-structure-frame.mjs";
import { openingRanges, rangeBreakout } from "./opening-range.mjs";
import { AL_PUBLIC_SNAPSHOT_KEY, AL_PUBLIC_SNAPSHOT_TTL_S, AL_PUBLIC_SNAPSHOT_VERSION, alPublicMode, orbWidthClass } from "./al-public.mjs";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);
const dirWord = (d) => (d === 1 ? "up" : d === -1 ? "down" : null);
const SOURCE = Object.freeze({ mt5: "mt5", bar_proxy: "proxy", no_volume: "no_volume" });
const MAX_ZONES = 12;
const MAX_POOLS = 12;
const DAY_MS = 86_400_000;
const WEEK_SHIFT_MS = 4 * 3_600_000; // a 4H bar opening Sunday 20:00 UTC or later belongs to the next trading week

/** Pure: R1's stored volume zones of one frame: its order-block and breaker zones, S/D-confirmed by the run's external boxes. */
export function volumeZonesOf(frame, externalSdBoxes = []) {
  if (!frame?.available || !Array.isArray(frame.ob_volume_zones)) return [];
  const { zones } = dedupeSdZones(frame.ob_volume_zones, externalSdBoxes);
  return zones.filter((z) => finite(z.low) && finite(z.high) && z.high >= z.low).slice(0, MAX_ZONES).map((z) => ({
    side: z.side, low: r4(z.low), high: r4(z.high),
    pattern: z.volume_pattern ?? "neutral",
    formation_buy_pct: r4(z.formation_buy_pct), retest_buy_pct: r4(z.retest_buy_pct),
    retest_holds: z.retest_holds === true, retest_touches: Number.isInteger(z.retest_touches) ? z.retest_touches : 0,
    rel_vol_ratio: r4(z.rel_vol_ratio), source: SOURCE[z.formation_source] ?? "no_volume",
    sd_confirmed: z.sd_confirmed === true, sd_sources: Array.isArray(z.sd_sources) ? [...z.sd_sources] : []
  }));
}

/**
 * Pure: a level's state on closed bars `bars` (oldest first, { high, low, close }) from index `from`: "intact" (no bar
 * traded beyond it), "swept" (traded beyond and the last close is still beyond), "reclaimed" (traded beyond, the last close
 * back on its side); `swept_bars_ago` is the bars since the first bar that traded beyond it.
 */
export function levelState(level, high, bars, from = 0) {
  if (!finite(level) || !Array.isArray(bars) || !bars.length) return null;
  const tail = bars.slice(Math.max(0, from));
  if (!tail.length) return { status: "intact" };
  const i = tail.findIndex((b) => (high ? b.high > level : b.low < level));
  if (i < 0) return { status: "intact" };
  const c = tail.at(-1).close;
  return { status: (high ? c > level : c < level) ? "swept" : "reclaimed", swept_bars_ago: tail.length - 1 - i };
}

/** Pure: the closed bars since the latest close beyond `level` that followed a close not beyond it (a break's bars ago), or null. */
function breakBarsAgo(level, high, bars) {
  for (let i = bars.length - 1; i >= 1; i -= 1) {
    const beyond = (b) => (high ? b.close > level : b.close < level);
    if (beyond(bars[i]) && !beyond(bars[i - 1])) return bars.length - 1 - i;
  }
  return null;
}

/**
 * Pure: R2's pools: each frame's equal highs and lows (5m, 15m, 1H; the frame's status: intact, a wick sweep closed back
 * = reclaimed, a close beyond = swept), the previous UTC day's high and low on today's 5m bars and the previous trading
 * week's on this week's 1H bars. Nearest the last close first, at most MAX_POOLS.
 */
export function poolsOf({ frames = {}, bars = {}, pdh = null, pdl = null, closed4h = [], price = null, now = Date.now() } = {}) {
  if (!finite(price)) return [];
  const out = [];
  const side = (lvl) => (lvl > price ? "above" : lvl < price ? "below" : null);
  for (const [tf, frame] of Object.entries(frames)) {
    if (!frame?.available) continue;
    const sweeps = Array.isArray(frame.liquidity_l1?.reclaim_sweeps) ? frame.liquidity_l1.reclaim_sweeps : [];
    for (const p of Array.isArray(frame.liquidity_l1?.pools) ? frame.liquidity_l1.pools : []) {
      if (p?.kind !== "EQH" && p?.kind !== "EQL") continue;
      const high = p.kind === "EQH", lvl = high ? p.high : p.low;
      if (!finite(lvl) || !side(lvl)) continue;
      const status = p.status === "broken" ? "swept" : p.status === "swept" ? "reclaimed" : "intact";
      let ago = null;
      if (status === "reclaimed") {
        const s = sweeps.filter((x) => x?.target_kind === p.kind && finite(x.level_price) && Math.abs(x.level_price - lvl) < 1e-9 && Number.isInteger(x.bar_idx)).at(-1);
        if (s && Number.isInteger(frame.bar_count)) ago = frame.bar_count - 1 - s.bar_idx;
      } else if (status === "swept") ago = breakBarsAgo(lvl, high, Array.isArray(bars[tf]) ? bars[tf] : []);
      out.push({ kind: p.kind, side: side(lvl), status, touches: Number.isInteger(p.touches) ? p.touches : 2, ...(ago != null && ago >= 0 ? { swept_bars_ago: ago } : {}), tf, price: r2(lvl) });
    }
  }
  // Previous day: today's 5m bars (UTC day, as computePrevDayLevels reads it).
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const m5 = Array.isArray(bars["5m"]) ? bars["5m"] : [];
  const today = m5.filter((b) => finite(b.open_ms) && b.open_ms >= dayStart);
  for (const [kind, lvl, high] of [["PDH", pdh, true], ["PDL", pdl, false]]) {
    if (!finite(lvl) || !side(lvl)) continue;
    const st = today.length ? levelState(lvl, high, today) : { status: "intact" };
    out.push({ kind, side: side(lvl), status: st.status, touches: 1, ...(st.swept_bars_ago != null ? { swept_bars_ago: st.swept_bars_ago } : {}), tf: "5m", price: r2(lvl) });
  }
  // Previous trading week: from closed 4H bars (weeks start Sunday 20:00 UTC), its state on this week's 1H bars.
  const weekStartOf = (ms) => { const t = ms + WEEK_SHIFT_MS; const d = new Date(Math.floor(t / DAY_MS) * DAY_MS); const mon = d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS; return mon - WEEK_SHIFT_MS; };
  const thisWeek = weekStartOf(now);
  const prev = (Array.isArray(closed4h) ? closed4h : []).filter((b) => finite(b.open_ms) && weekStartOf(b.open_ms) === thisWeek - 7 * DAY_MS);
  if (prev.length >= 20) {
    const pwh = Math.max(...prev.map((b) => b.high)), pwl = Math.min(...prev.map((b) => b.low));
    const h1 = (Array.isArray(bars["1H"]) ? bars["1H"] : []).filter((b) => finite(b.open_ms) && b.open_ms >= thisWeek);
    for (const [kind, lvl, high] of [["PWH", pwh, true], ["PWL", pwl, false]]) {
      if (!finite(lvl) || !side(lvl)) continue;
      const st = h1.length ? levelState(lvl, high, h1) : { status: "intact" };
      out.push({ kind, side: side(lvl), status: st.status, touches: 1, ...(st.swept_bars_ago != null ? { swept_bars_ago: st.swept_bars_ago } : {}), tf: "1H", price: r2(lvl) });
    }
  }
  return out.sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price)).slice(0, MAX_POOLS);
}

/** Pure: R4 from closed 15m bars ({ open_time, close_time, high, low, close }) and the 1H ATR. */
export function orbOf(closed15m, { atrH1 = null, now = Date.now() } = {}) {
  const bars = Array.isArray(closed15m) ? closed15m : [];
  if (!bars.length) return null;
  const out = {};
  for (const r of openingRanges(bars, { now })) {
    const key = r.session === "New York" ? "new_york" : r.session === "London" ? "london" : null;
    if (!key) continue;
    let { high, low, mid, width } = r;
    // A window that is over still has its range on the 15m bars (buildOrbDraw does the same).
    if (r.status === "window_over" && finite(r.open_ms) && finite(r.range_end_ms) && (high == null || low == null)) {
      const rb = bars.filter((b) => b.open_ms >= r.open_ms && b.open_ms < r.range_end_ms);
      if (rb.length === 3) { high = Math.max(...rb.map((b) => b.high)); low = Math.min(...rb.map((b) => b.low)); mid = (high + low) / 2; width = high - low; }
    }
    const widthAtr = finite(width) && finite(atrH1) && atrH1 > 0 ? width / atrH1 : null;
    const brk = finite(high) && finite(low) && high > low ? rangeBreakout({ ...r, status: "ok", high, low, mid, width }, bars, { atr: atrH1 }) : null;
    out[key] = { status: r.status, ...(orbWidthClass(widthAtr) ? { width_class: orbWidthClass(widthAtr) } : {}),
      ...(brk ? { breakout: { way: brk.way, held: brk.held, invalidated: brk.invalidated, bars_ago: brk.bars_since } } : {}) };
  }
  return Object.keys(out).length ? out : null;
}

/** Pure: R5 from analyzeAmd's result and the 15m bars it read (since_ms: the close of the bar that began the state). */
export function amdOf(analysis, bars = []) {
  if (!analysis || typeof analysis.state !== "string") return null;
  const closeAt = (idx) => (Number.isInteger(idx) && idx >= 0 && idx < bars.length && finite(bars[idx]?.close_ms) ? bars[idx].close_ms : null);
  const idx = analysis.state === "ACCUMULATION" ? analysis.accumulation?.start_idx
    : analysis.state === "MANIPULATION" ? analysis.manipulation?.sweep_idx
      : analysis.state === "DISTRIBUTION" ? analysis.distribution?.mss_idx ?? analysis.manipulation?.reclaim_idx : null;
  const since = closeAt(idx);
  const dir = dirWord(analysis.direction);
  return { state: analysis.state, ...(dir ? { direction: dir } : {}), ...(since != null ? { since_ms: since } : {}) };
}

const isoMs = (v) => (finite(v) ? v : typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
/** Pure: the closed 4H bars of the run's raw series ({ open_ms, high, low }), oldest first. */
export function closed4hOf(raw, now = Date.now()) {
  return (Array.isArray(raw) ? raw : []).map((b) => {
    const high = b?.high ?? b?.h, low = b?.low ?? b?.l;
    const open = isoMs(b?.open_time) ?? isoMs(b?.time) ?? (isoMs(b?.close_time) != null ? isoMs(b.close_time) - 14_400_000 : null);
    const close = isoMs(b?.close_time) ?? (open != null ? open + 14_400_000 : null);
    return finite(high) && finite(low) && open != null && close != null && close <= now ? { open_ms: open, high, low } : null;
  }).filter(Boolean).sort((a, b) => a.open_ms - b.open_ms);
}

/**
 * Pure: the snapshot of one Algo Labs run's context `ctx` (computeAlgoLabsContext's: frame5m, frame15m, frame1h,
 * externalSdBoxes, closed5m, closed15m, closed1h, raw4h, pdh, pdl, atrH1, amdAnalysis, amdBars), or null without a
 * closed 5m bar. `at_ms` is the last closed 5m bar's close.
 */
export function buildAlPublicSnapshot(ctx, { now = Date.now(), mode = "record" } = {}) {
  const last = Array.isArray(ctx?.closed5m) ? ctx.closed5m.at(-1) : null;
  if (!last || !finite(last.close_ms) || !finite(last.close)) return null;
  const frames = { "15m": ctx.frame15m, H1: ctx.frame1h };
  const zones = {}, range = {}, trend = {};
  for (const [chart, f] of Object.entries(frames)) {
    if (!f?.available) continue;
    const z = volumeZonesOf(f, ctx.externalSdBoxes ?? []);
    if (z.length) zones[chart] = z;
    const dr = f.dealing_range;
    if (dr && (finite(dr.pd_pct) || typeof dr.location === "string")) range[chart] = { pd_pct: r2(dr.pd_pct), location: dr.location ?? null };
    const sw = dirWord(f.trend?.swing_dir), inn = dirWord(f.trend?.internal_dir);
    if (sw || inn) trend[chart] = { ...(sw ? { swing_dir: sw } : {}), ...(inn ? { internal_dir: inn } : {}) };
  }
  const pools = poolsOf({
    frames: { "5m": ctx.frame5m, "15m": ctx.frame15m, "1H": ctx.frame1h },
    bars: { "5m": ctx.closed5m, "15m": ctx.closed15m ?? [], "1H": ctx.closed1h ?? [] },
    pdh: ctx.pdh, pdl: ctx.pdl, closed4h: closed4hOf(ctx.raw4h, now), price: last.close, now
  });
  return {
    version: AL_PUBLIC_SNAPSHOT_VERSION, mode, at_ms: last.close_ms, written_ms: now,
    zones, pools, range, trend,
    orb: orbOf(ctx.closed15m ?? [], { atrH1: ctx.atrH1 ?? null, now }),
    amd: amdOf(ctx.amdAnalysis, ctx.amdBars ?? [])
  };
}

/**
 * The run's step: with the surface off nothing is built or written ({ status: "off" }); otherwise the snapshot of this
 * run's context goes to KV (latest only). Never throws.
 */
export async function runAlPublicSnapshot(env, { now = Date.now(), ctx = null } = {}) {
  const mode = alPublicMode(env);
  if (mode === "off") return { status: "off" };
  try {
    const snap = buildAlPublicSnapshot(ctx, { now, mode });
    if (!snap) return { status: "no_data", mode };
    await env?.SIGNAL_CACHE?.put?.(AL_PUBLIC_SNAPSHOT_KEY, JSON.stringify(snap), { expirationTtl: AL_PUBLIC_SNAPSHOT_TTL_S });
    return { status: "written", mode, at_ms: snap.at_ms };
  } catch (e) {
    return { status: "failed", mode, error: e instanceof Error ? e.message : String(e) };
  }
}
