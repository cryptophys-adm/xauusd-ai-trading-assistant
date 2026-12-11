// AL_INTEGRATION filter: the bar-close snapshot, built from the Algo Labs 5m run's own frames and validator context
// (src/al-filter.mjs reads it at the decision). Only the Algo Labs run imports this module, so the decision engine never
// reaches the Algo Labs engine or its detectors (test HPM-4). Pure; price-free: every level is an offset from the anchor
// (the close of the 15m bar at or before the snapshot's 5m close) in 1H ATR (src/al-filter.mjs alFilterAnchor).
import { evaluateSevenValidators, evaluateMtfHierarchy, ALGO_LABS_RULES } from "./algo-labs-engine.mjs";
import { alGuardSnapshotFrom } from "./al-guard-snapshot.mjs";
import { AL_FILTER_SCHEMA, alFilterAnchor, alFilterAnchorMs } from "./al-filter.mjs";
import { openingRanges, rangeBreakout } from "./opening-range.mjs";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const toMs = (v) => (typeof v === "number" ? v : Date.parse(v));
const r4 = (v) => (finite(v) ? Math.round(v * 1e4) / 1e4 : null);
const M15 = 900_000;
const LIVE_HARMONIC = new Set(["PRZ_PROJECTED", "D_IN_PRZ", "REVERSAL_CONFIRMED"]);
const isHighUsd = (e) => String(e?.impact ?? "").toLowerCase().startsWith("high") && (e?.currency == null || String(e.currency).toUpperCase() === "USD");

/**
 * Pure: the session volume profile of closed 1m bars over [fromMs, toMs]: each bar's volume spread evenly over the bins
 * its range covers (bin = binAtr x `unit`); POC the fullest bin's middle; the value area grows from the POC toward the
 * fuller neighbour until it holds `valueArea` of the volume. Returns { poc, vah, val, bars, volume } in price, or
 * { why } when it cannot be read.
 */
export function sessionVolumeProfile(bars1m, { fromMs, toMs: endMs, unit, binAtr = 0.05, valueArea = 0.7 } = {}) {
  if (!finite(unit) || !(unit > 0) || !finite(fromMs) || !finite(endMs)) return { why: "vp_no_unit" };
  const bars = (Array.isArray(bars1m) ? bars1m : []).filter((b) => b && finite(b.high) && finite(b.low) && b.high >= b.low && finite(b.open_ms) && finite(b.close_ms) && b.open_ms >= fromMs && b.close_ms <= endMs);
  if (bars.length < 10) return { why: "vp_few_1m_bars" };
  const withVol = bars.filter((b) => finite(b.volume) && b.volume > 0);
  if (withVol.length < bars.length / 2) return { why: "vp_no_1m_volume" };
  let bin = binAtr * unit;
  const lo = Math.min(...withVol.map((b) => b.low)), hi = Math.max(...withVol.map((b) => b.high));
  if ((hi - lo) / bin > 2000) bin = (hi - lo) / 2000;
  const n = Math.max(1, Math.floor((hi - lo) / bin) + 1);
  const vol = new Array(n).fill(0);
  for (const b of withVol) {
    const i0 = Math.min(n - 1, Math.floor((b.low - lo) / bin)), i1 = Math.min(n - 1, Math.floor((b.high - lo) / bin));
    const share = b.volume / (i1 - i0 + 1);
    for (let i = i0; i <= i1; i++) vol[i] += share;
  }
  const total = vol.reduce((s, v) => s + v, 0);
  let poc = 0;
  for (let i = 1; i < n; i++) if (vol[i] > vol[poc]) poc = i;
  let up = poc, dn = poc, acc = vol[poc];
  while (acc < valueArea * total && (up < n - 1 || dn > 0)) {
    const vu = up < n - 1 ? vol[up + 1] : -1, vd = dn > 0 ? vol[dn - 1] : -1;
    if (vu >= vd) { up += 1; acc += vu; } else { dn -= 1; acc += vd; }
  }
  return { poc: lo + (poc + 0.5) * bin, vah: lo + (up + 1) * bin, val: lo + dn * bin, bars: withVol.length, volume: Math.round(total) };
}

/**
 * Pure: the active session's opening-range reading at the last closed 15m bar (London or New York, New York's when both
 * are open): { session, dir (+1 up, -1 down, 0 none), state (held | invalidated | none), minutes_since_breakout,
 * width_atr, width_class (compression under 1.2 | normal | rotation over 2.0), release_in_range, open_ms, end_ms }.
 * A breakout is the first closed 15m bar at least 0.1 x the 1H ATR beyond an edge; invalidated: a close back through
 * the middle since (rangeBreakout). `events`: the calendar's; ORB itself is read without them (as the Algo Labs view),
 * and release_in_range says whether a high-impact USD release fell inside the range window.
 */
export function orbReadingOf(bars15, { atr = null, events = [] } = {}) {
  const none = { session: null, dir: 0, state: "none", minutes_since_breakout: null, width_atr: null, width_class: null, release_in_range: null, open_ms: null, end_ms: null };
  const bars = (Array.isArray(bars15) ? bars15 : []).filter((b) => b && [b.high, b.low, b.close].every(finite) && finite(toMs(b.open_time)) && finite(toMs(b.close_time)));
  if (!bars.length) return none;
  const at = toMs(bars.at(-1).close_time);
  const open = openingRanges(bars, { now: at }).filter((r) => finite(r.open_ms) && finite(r.end_ms) && at > r.open_ms && at < r.end_ms && r.status !== "session_clock_mismatch" && r.status !== "window_over");
  if (!open.length) return none;
  const r = open.at(-1);
  const out = { ...none, session: r.session === "New York" ? "new_york" : "london", open_ms: r.open_ms, end_ms: r.end_ms };
  out.release_in_range = finite(r.range_end_ms) ? (Array.isArray(events) ? events : []).some((e) => { const t = toMs(e?.time); return finite(t) && t >= r.open_ms && t < r.range_end_ms && isHighUsd(e); }) : null;
  if (r.status !== "ok" || !finite(atr) || !(atr > 0)) return out;
  out.width_atr = r4(r.width / atr);
  out.width_class = out.width_atr < 1.2 ? "compression" : out.width_atr > 2.0 ? "rotation" : "normal";
  const b = rangeBreakout(r, bars, { atr });
  if (!b) return out;
  return { ...out, dir: b.way === "up" ? 1 : -1, state: b.invalidated ? "invalidated" : "held", minutes_since_breakout: Math.max(0, Math.round((at - (b.bar_ms + M15)) / 60_000)) };
}

/**
 * Pure: the filter's snapshot of one Algo Labs 5m run. The guard's fields (veto_side, hard_blocks, validator flags, htf)
 * plus, per side, the MTF reading, the failing validators and whether a pattern points that way, and the levels as
 * anchor offsets: formed zones with their volume cell, target-confluence levels, chart-pattern edges and targets, the
 * 15m dealing range, PDH/PDL, the ORB reading and the session volume profile. Null without a bar close.
 * `closed15m`, `bars1m`: closed bars ({ open_time, close_time, open_ms, close_ms, high, low, close, volume }).
 */
export function alFilterSnapshotFrom({ evalRes = null, frame5m = null, frame15m = null, frame1h = null, validatorsCtx = null, barCloseMs = null, closed15m = [], bars1m = [], events = [], pdh = null, pdl = null, now = Date.now() } = {}) {
  const base = alGuardSnapshotFrom({ evalRes, frame5m, frame15m, frame1h, validatorsCtx, barCloseMs, now });
  if (!base) return null;
  const ok = frame5m && frame5m.available === true;
  const sideOf = (dir) => {
    if (!ok) return null;
    let val = null;
    try { val = evaluateSevenValidators(dir, frame5m, validatorsCtx ?? {}); } catch { return null; }
    const isDiv = (frame5m.ob_volume_zones ?? []).some((z) => z?.pattern_dir === dir && String(z?.volume_pattern ?? "").includes("divergence"));
    let mtf = null;
    try { mtf = evaluateMtfHierarchy(dir, isDiv, frame15m, frame1h, val.validators, ALGO_LABS_RULES); } catch { mtf = null; }
    const cp = (frame5m.chart_patterns ?? []).find((p) => (p?.status === "forming" || p?.status === "confirmed") && p.direction === dir);
    const hm = (frame5m.harmonics ?? []).find((h) => h && LIVE_HARMONIC.has(h.state) && h.direction === dir);
    return {
      mtf: typeof mtf?.allowed === "boolean" ? mtf.allowed : null,
      mtf_reason: typeof mtf?.reason === "string" ? mtf.reason.slice(0, 48) : null,
      vfail: Object.entries(val.validators ?? {}).filter(([, v]) => v?.pass === false).map(([k, v]) => `${k}:${String(v?.reason ?? "").slice(0, 40)}`),
      pat: Boolean(cp || hm),
      pat_kind: cp ? `chart_${cp.status}` : hm ? `harmonic_${String(hm.state).toLowerCase()}` : null,
    };
  };
  const anchorMs = alFilterAnchorMs(barCloseMs);
  const bars15 = (Array.isArray(closed15m) ? closed15m : []).filter((b) => finite(toMs(b?.close_time)) && toMs(b.close_time) <= barCloseMs);
  const anchor = alFilterAnchor(bars15, anchorMs);
  const snap = { ...base, schema: AL_FILTER_SCHEMA, anchor_close_ms: anchorMs, sides: { BUY: sideOf(1), SELL: sideOf(-1) } };
  // The ORB reading reads no level (bias only); it is stored whatever the anchor.
  const orb = orbReadingOf(bars15, { atr: anchor?.unit ?? null, events });
  const { open_ms: orbOpen, end_ms: orbEnd, ...orbStored } = orb;
  snap.orb = orbStored;
  if (!anchor || !ok) return { ...snap, levels: null, levels_why: !ok ? "frame_unavailable" : "no_anchor" };
  const o = (x) => (finite(x) ? r4((x - anchor.close) / anchor.unit) : null);
  const near = (list, n) => list.filter((x) => finite(x)).sort((p, q) => Math.abs(p) - Math.abs(q)).slice(0, n);
  const zones = (frame5m.ob_volume_zones ?? [])
    .filter((z) => finite(z?.low) && finite(z?.high) && z.high > z.low)
    .map((z) => ({ lo: o(z.low), hi: o(z.high), d: z.pattern_dir === 1 || z.pattern_dir === -1 ? z.pattern_dir : 0, sd: z.sd_confirmed === true, k: z.kind === "breaker" ? "br" : "ob" }))
    .sort((p, q) => Math.abs(p.lo + p.hi) - Math.abs(q.lo + q.hi))
    .slice(0, 16);
  const patternLevels = [];
  for (const cp of frame5m.chart_patterns ?? []) {
    if (cp?.status === "forming") patternLevels.push(o(cp.upper), o(cp.lower));
    else if (cp?.status === "confirmed") patternLevels.push(o(cp.target), o(cp.upper), o(cp.lower));
  }
  const dr = frame15m?.dealing_range;
  // The session volume profile: from the last high-impact USD release inside the session, else the session open.
  let vp = null, vpWhy = null;
  if (!finite(orbOpen)) vpWhy = "vp_no_session";
  else {
    const rel = (Array.isArray(events) ? events : []).map((e) => (isHighUsd(e) ? toMs(e?.time) : NaN)).filter((t) => finite(t) && t >= orbOpen && t <= barCloseMs).sort((p, q) => p - q).at(-1);
    const from = finite(rel) ? rel : orbOpen;
    const p = sessionVolumeProfile(bars1m, { fromMs: from, toMs: barCloseMs, unit: anchor.unit });
    if (p.why) vpWhy = p.why;
    else vp = { poc: o(p.poc), vah: o(p.vah), val: o(p.val), anchor: finite(rel) ? "release" : "session_open", bars: p.bars };
  }
  return {
    ...snap,
    levels: {
      zones,
      targets: near((frame5m.target_confluence?.all ?? []).map((t) => o(t?.price)), 16),
      pattern_levels: near(patternLevels, 12),
      dr15: dr && finite(dr.low) && finite(dr.high) && dr.high > dr.low ? { lo: o(dr.low), hi: o(dr.high), pd: finite(dr.pd_pct) ? r4(dr.pd_pct) : null } : null,
      pdh: o(pdh),
      pdl: o(pdl),
      vp,
      ...(vpWhy ? { vp_why: vpWhy } : {}),
    },
  };
}

/**
 * Pure: the readings the paper trade's entry snapshot places its entry against (src/algo-labs-entry-snapshot.mjs
 * entryPositionOf): the session's ORB reading, the session volume profile, the 15m dealing range, PDH/PDL and the formed
 * zones, in price, with the 1H ATR unit (alFilterAnchor). Never stored as is; null without a bar close.
 */
export function algoEntryContextFrom({ frame5m = null, frame15m = null, barCloseMs = null, closed15m = [], bars1m = [], events = [], pdh = null, pdl = null } = {}) {
  if (!finite(barCloseMs)) return null;
  const bars15 = (Array.isArray(closed15m) ? closed15m : []).filter((b) => finite(toMs(b?.close_time)) && toMs(b.close_time) <= barCloseMs);
  const anchor = alFilterAnchor(bars15, alFilterAnchorMs(barCloseMs));
  const orb = orbReadingOf(bars15, { atr: anchor?.unit ?? null, events });
  let vp = null;
  if (anchor && finite(orb.open_ms)) {
    const rel = (Array.isArray(events) ? events : []).map((e) => (isHighUsd(e) ? toMs(e?.time) : NaN)).filter((t) => finite(t) && t >= orb.open_ms && t <= barCloseMs).sort((p, q) => p - q).at(-1);
    const p = sessionVolumeProfile(bars1m, { fromMs: finite(rel) ? rel : orb.open_ms, toMs: barCloseMs, unit: anchor.unit });
    vp = p.why ? { why: p.why } : { ...p, anchor: finite(rel) ? "release" : "session_open" };
  }
  const dr = frame15m?.dealing_range;
  return {
    unit: anchor?.unit ?? null,
    orb,
    vp,
    dr15: dr && finite(dr.low) && finite(dr.high) && dr.high > dr.low ? { low: dr.low, high: dr.high } : null,
    pdh: finite(pdh) ? pdh : null,
    pdl: finite(pdl) ? pdl : null,
    zones: (frame5m?.ob_volume_zones ?? []).filter((z) => finite(z?.low) && finite(z?.high) && z.high > z.low).map((z) => ({ low: z.low, high: z.high })),
  };
}
