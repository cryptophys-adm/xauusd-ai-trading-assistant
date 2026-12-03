// ICT setup layer (the owner approved adopting ICT, Inner Circle Trader, concepts into Cryptophys; xauusd#798's 5-layer
// gating blueprint; the orchestrator's architecture decision of 2026-12-02 from scripts/studies/rfc1/rfc1-report.md: §D
// the SMC confirmation removed winners, §F the order block as a primary entry lost -5.50 R out of sample). ICT takes
// three roles with separate responsibilities here:
//   1. confirmation and context: an ICT setup reading feeds the decision's evidence and Gating; it never generates a live
//      entry by itself (ICT_SETUP_MODE "record" stores it, "on" adds an explicit caution when the plan conflicts with a
//      live setup and a confluence note when they agree; never a block in this layer);
//   2. position-management hints: the setup's invalidation (beyond the sweep extreme, the MSS origin) and its target (the
//      next opposing liquidity pool) are recorded beside the decision's own stop and targets; Omega never reads them;
//   3. an entry model as a SHADOW strategy agent only (`ict_sweep_mss`, src/strategy-agents.mjs): recorded and measured by
//      the plan learner, never in STRATEGY_AGENTS_LIVE; only the owner can promote it, from evidence.
//
// Reuse, no duplicate primitives: the swings, structure events (MSS = an internal-tier BOS or CHoCH), equal pools, fair
// value gaps, the wick sweep rule and the 15m P/E/D are src/smc-structure.mjs's, pinned to SMC_V1 (as the studies pin
// it; the Toolkit profile stays the view's); the PDH / PDL are the previous closed daily bar's; lens B's reclaimed sweep
// is read through src/amd-inputs.mjs amdInputsOf (one freshness rule); the AMD phase is src/amd-analyzer.mjs's, passed
// in. The OTE band is the Fib readers' (src/level-readers.mjs: 0.618 and 0.786) at two decimals, 0.62-0.79, applied to
// the displacement leg. The kill zones hang off the session clock the Opening Range page uses (src/market-hours.mjs
// SESSIONS, sessionOpenMs: New York time, DST-aware).
//
// Built here (pre-registered, ICT_RULES): displacement, the kill zones and the state machine
//   none -> liquidity_swept -> displacement -> mss_confirmed -> in_fvg_or_ote -> invalidated / expired
// on the 15m chart, with the 5m chart for the trigger. Closed bars only (close_time <= now), no lookahead: every stage at
// the last bar reads bars 0..last only (test/ict-setup.test.mjs proves it with a prefix test). Pure: no KV, no D1.

import { SMC_V1, smcBars, analyzeBars, atrAt, wickSweep, knownPivots } from "./smc-structure.mjs";
import { sessionOpenMs, goldClosedAt } from "./market-hours.mjs";
import { amdInputsOf } from "./amd-inputs.mjs";

export const ICT_SETUP_VERSION = "cryptophys.ict-setup.v1";
export const ICT_SETUP_MODES = Object.freeze(["off", "record", "on"]);
/** ICT_SETUP_MODE: "off" unless "record" or "on" (code default off; wrangler.jsonc deploys "record"). */
export function ictSetupMode(env) {
  const v = String(env?.ICT_SETUP_MODE ?? "").trim().toLowerCase();
  return ICT_SETUP_MODES.includes(v) ? v : "off";
}

/** The states, in order; the last two are terminal. */
export const ICT_STATES = Object.freeze(["none", "liquidity_swept", "displacement", "mss_confirmed", "in_fvg_or_ote", "invalidated", "expired"]);
/** The states of a live setup the plan can agree or conflict with (a sweep and a displacement alone are not yet a setup). */
export const ICT_LIVE_STATES = Object.freeze(["mss_confirmed", "in_fvg_or_ote"]);
const RANK = Object.freeze({ liquidity_swept: 1, displacement: 2, mss_confirmed: 3, in_fvg_or_ote: 4 });
/** The shadow strategy agent's id (src/strategy-agents.mjs). */
export const ICT_AGENT = "ict_sweep_mss";

/**
 * The pre-registered rules (2026-12-02, before any measurement; a change is a new version):
 *   bars                 the 15m closed bars analysed (the decision's amdBars: 120, about 30 hours);
 *   sweep_lookback_bars  a sweep counts while it is at most this many 15m bars old (6 hours);
 *   displacement         within `within_bars` after the sweep: ONE candle with a body >= body_atr x ATR(15m, 14) in the
 *                        setup's direction and a closing wick (bull: high - close; bear: close - low) <= close_wick_max of
 *                        its range; OR a 2-3 candle impulse (each candle in the direction) whose bodies sum to
 *                        >= impulse_body_atr x ATR and that leaves a fair value gap >= SMC_V1.fvgMinAtr ATR on its last bar;
 *   mss                  an internal-tier (SMC_V1 k = 2) BOS or CHoCH in the direction, from the displacement's first bar
 *                        to `within_bars` after its last;
 *   ote                  the 0.62-0.79 retrace of the displacement leg (sweep extreme to the leg's far end);
 *   entry_within_bars    after the MSS the retrace into the FVG or OTE must come within this many bars, else expired;
 *   zone_hold_bars       once in the zone the setup stays live this many bars, then expired (stale);
 *   terminal_show_bars   an invalidated or expired setup is still shown this many bars, then none;
 *   trigger_5m_bars      the 5m bars the trigger reads (an internal-tier BOS or CHoCH in the direction after the zone
 *                        entry, or after the MSS before it).
 */
export const ICT_RULES = Object.freeze({
  profile: "SMC_V1", bars: 120, sweep_lookback_bars: 24,
  displacement: Object.freeze({ within_bars: 6, body_atr: 1.0, close_wick_max: 0.25, impulse_min_bars: 2, impulse_max_bars: 3, impulse_body_atr: 1.5, fvg_min_atr: SMC_V1.fvgMinAtr }),
  mss: Object.freeze({ tier: "internal", within_bars: 8 }),
  ote: Object.freeze([0.62, 0.79]),
  entry_within_bars: 16, zone_hold_bars: 8, terminal_show_bars: 4,
  trigger_5m_bars: 160
});

/**
 * The kill zones (pre-registered): one hour before to two hours after each session's open on the session clock the
 * Opening Range page uses (src/market-hours.mjs SESSIONS, New York time): London opens 03:00 and New York 08:00 New York
 * time, so the London kill zone is 02:00-05:00 and the New York kill zone 07:00-10:00 New York time. In UTC they move
 * with US daylight time: London 07:00-10:00 UTC and New York 12:00-15:00 UTC in US standard time (winter), 06:00-09:00
 * and 11:00-14:00 UTC in US daylight time (summer). None while gold is closed.
 */
export const ICT_KILL_ZONES = Object.freeze([
  Object.freeze({ id: "london", session: "London", label: "London kill zone", before_h: 1, after_h: 2, ny: "02:00-05:00" }),
  Object.freeze({ id: "new_york", session: "New York", label: "New York kill zone", before_h: 1, after_h: 2, ny: "07:00-10:00" })
]);
const HOUR = 3_600_000;
const M15 = 15 * 60_000;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (finite(v) ? Math.round(v * 1e4) / 1e4 : null);
const sideWord = (dir) => (dir > 0 ? "BUY" : dir < 0 ? "SELL" : null);
const dirOfStance = (s) => (s === "BUY" ? 1 : s === "SELL" ? -1 : 0);

/** Pure: the kill zone an instant falls in ({ id, session, label, open_ms, from_ms, to_ms }), or null. */
export function killZoneAt(ms) {
  if (!finite(ms)) return null;
  try { if (goldClosedAt(ms)) return null; } catch { /* the clock never takes the reading down */ }
  for (const z of ICT_KILL_ZONES) {
    const open = sessionOpenMs(z.session, ms + z.before_h * HOUR);
    if (!finite(open)) continue;
    const from = open - z.before_h * HOUR, to = open + z.after_h * HOUR;
    if (ms >= from && ms < to) return { id: z.id, session: z.session, label: z.label, open_ms: open, from_ms: from, to_ms: to };
  }
  return null;
}

/** Pure: the kill-zone windows overlapping [fromMs, toMs] ({ id, label, from_ms, to_ms }), oldest first (the page's shading). */
export function killZoneWindows(fromMs, toMs) {
  const out = [];
  if (!finite(fromMs) || !finite(toMs) || toMs < fromMs || toMs - fromMs > 400 * 86_400_000) return out;
  const seen = new Set();
  for (let t = Math.floor(fromMs / M15) * M15; t <= toMs; t += M15) {
    const z = killZoneAt(t);
    if (!z) continue;
    const key = `${z.id}:${z.from_ms}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: z.id, label: z.label, from_ms: z.from_ms, to_ms: z.to_ms });
  }
  return out;
}

const body = (x) => Math.abs(x.c - x.o);
/** A bar's open instant: its stored open time, else its close minus the interval. */
const openOf = (x, barMs) => (finite(x?.ot) ? x.ot : finite(x?.t) ? x.t - barMs : null);

/**
 * Pure: the displacement of a direction starting after bar `from` (exclusive) up to `to` (inclusive): the first bar k
 * that is a displacement candle, or ends a 2-3 candle impulse with an FVG. { kind, start_idx, bar_idx, body_atr, fvg }
 * or null. Reads bars 0..k only.
 */
export function findDisplacement(b, dir, from, to, rules = ICT_RULES.displacement) {
  for (let k = from + 1; k <= Math.min(to, b.length - 1); k += 1) {
    const atr = atrAt(b, k, SMC_V1.atrPeriod);
    if (!finite(atr) || !(atr > 0)) continue;
    const x = b[k], range = x.h - x.l;
    const closeWick = dir > 0 ? x.h - x.c : x.c - x.l;
    const fvgAt = (i) => {
      if (i < 2) return false;
      const gap = dir > 0 ? b[i].l - b[i - 2].h : b[i - 2].l - b[i].h;
      return gap >= rules.fvg_min_atr * atr;
    };
    if (dir * (x.c - x.o) >= rules.body_atr * atr && range > 0 && closeWick <= rules.close_wick_max * range) {
      return { kind: "candle", start_idx: k, bar_idx: k, body_atr: r2(body(x) / atr), fvg: fvgAt(k) };
    }
    for (let n = rules.impulse_min_bars; n <= rules.impulse_max_bars; n += 1) {
      const s = k - n + 1;
      if (s <= from) break;
      const legs = b.slice(s, k + 1);
      if (!legs.every((y) => dir * (y.c - y.o) > 0)) continue;
      const sum = legs.reduce((acc, y) => acc + body(y), 0);
      if (sum >= rules.impulse_body_atr * atr && fvgAt(k)) return { kind: "impulse", start_idx: s, bar_idx: k, body_atr: r2(sum / atr), fvg: true };
    }
  }
  return null;
}

/**
 * Pure: the liquidity sweeps of the 15m bars (newest last): the SMC analysis's sweeps of equal pools and swing pivots, and
 * the first wick sweep of each previous day's high and low (PDH / PDL: the last daily bar closed before the 15m bar
 * opened). { dir (+1: sell-side swept, a bullish setup), bar_idx, level, extreme, source }.
 */
export function liquiditySweeps(b, a, d1) {
  const out = (a?.sweeps || []).map((s) => ({ dir: s.direction, bar_idx: s.bar_idx, level: s.level_price, extreme: s.extreme_price, source: s.target_kind === "swing" ? (s.direction > 0 ? "swing_low" : "swing_high") : s.target_kind }));
  if (Array.isArray(d1) && d1.length) {
    const done = new Set();
    for (let j = 0; j < b.length; j += 1) {
      const open = openOf(b[j], M15);
      const pd = [...d1].reverse().find((d) => finite(d.t) && d.t <= open);
      if (!pd) continue;
      for (const [side, level, source] of [["high", pd.h, "PDH"], ["low", pd.l, "PDL"]]) {
        const key = `${source}:${pd.t}`;
        if (done.has(key)) continue;
        // A close beyond the level since that day closed breaks it: no sweep of it after that.
        if (side === "high" ? b[j].c > level : b[j].c < level) { done.add(key); continue; }
        const s = wickSweep(b[j], level, side, SMC_V1.sweepWickRatio);
        if (s) { done.add(key); out.push({ dir: s.direction, bar_idx: j, level, extreme: side === "high" ? b[j].h : b[j].l, source }); }
      }
    }
  }
  return out.sort((x, y) => x.bar_idx - y.bar_idx);
}

/**
 * Pure: the swing trend of a chart's closed bars (SMC_V1), "up" | "down" | null. Exported for PR-H4
 * (src/public-harmonics.mjs: the trend of the charts above a harmonic pattern's chart), unchanged.
 */
export function trendOf(candles, now) {
  try {
    const bars = smcBars(candles, { now, maxBars: 160 });
    return analyzeBars(bars, { opts: SMC_V1 }).trend.swing ?? null;
  } catch { return null; }
}

/** Pure: the H1 / H4 structure bias: both agree, or one alone, else "mixed" (conflict) or null (none). */
export function htfBiasOf(h1, h4) {
  if (h1 && h4) return h1 === h4 ? h1 : "mixed";
  return h1 ?? h4 ?? null;
}

/**
 * Pure: the next opposing liquidity beyond the leg's far end `edge` in the setup's direction: intact equal pools, the
 * last closed day's high / low, and unbroken swing pivots (SMC_V1 swing k) known at the last bar. { kind, price } or null.
 */
function nextLiquidity(b, a, d1, dir, edge) {
  const c = [];
  for (const p of a?.eq_pools || []) if (p.status === "intact" && p.kind === (dir > 0 ? "EQH" : "EQL")) c.push({ kind: p.kind, price: dir > 0 ? p.price_high : p.price_low });
  const pd = (d1 || []).filter((d) => finite(d.t) && d.t <= (b.at(-1)?.t ?? -Infinity)).at(-1);
  if (pd) c.push({ kind: dir > 0 ? "PDH" : "PDL", price: dir > 0 ? pd.h : pd.l });
  const last = b.length - 1, k = SMC_V1.swingK;
  for (const pv of knownPivots(b, last, k)) {
    if (pv.t !== (dir > 0 ? "H" : "L")) continue;
    let broken = false;
    for (let j = pv.i + 1; j <= last && !broken; j += 1) broken = dir > 0 ? b[j].c > pv.p : b[j].c < pv.p;
    if (!broken) c.push({ kind: dir > 0 ? "swing_high" : "swing_low", price: pv.p });
  }
  return c.filter((x) => finite(x.price) && dir * (x.price - edge) > 0).sort((x, y) => dir * (x.price - y.price))[0] ?? null;
}

/** Pure: one sweep's walk through the state machine at the last bar. */
function walkSweep(b, a, sw, rules) {
  const dir = sw.dir, j = sw.bar_idx, last = b.length - 1;
  const base = { dir, side: sideWord(dir), sweep: sw, sweep_idx: j, displacement: null, mss: null, leg: null, fvg: null, ote: null, entered_idx: null, ended_idx: null, reason: null };
  // The sweep's extreme (the invalidation): the deepest wick from the sweep bar until the displacement begins; a close
  // beyond it at any bar after the sweep invalidates the setup.
  let extreme = dir > 0 ? b[j].l : b[j].h;
  const disp = findDisplacement(b, dir, j, Math.min(last, j + rules.displacement.within_bars), rules.displacement);
  const fixAt = disp ? disp.start_idx : last + 1;
  for (let k = j + 1; k <= last; k += 1) {
    // The running extreme as of the bar before: a close beyond it invalidates (a deeper wick that closes back extends it).
    if (dir > 0 ? b[k].c < extreme : b[k].c > extreme) return { ...base, invalidation: extreme, displacement: disp && disp.bar_idx < k ? disp : null, state: "invalidated", reason: "closed_beyond_sweep_extreme", ended_idx: k };
    if (k < fixAt) extreme = dir > 0 ? Math.min(extreme, b[k].l) : Math.max(extreme, b[k].h);
  }
  const out = { ...base, invalidation: extreme };
  if (!disp) {
    if (last - j > rules.displacement.within_bars) return { ...out, state: "expired", reason: "no_displacement", ended_idx: j + rules.displacement.within_bars };
    return { ...out, state: "liquidity_swept" };
  }
  out.displacement = disp;
  const mssTo = disp.bar_idx + rules.mss.within_bars;
  const mss = (a?.structure || []).find((e) => e.tier === rules.mss.tier && e.direction === dir && e.break_idx >= disp.start_idx && e.break_idx <= mssTo && e.break_idx <= last && e.break_idx > j);
  if (!mss) {
    if (last > mssTo) return { ...out, state: "expired", reason: "no_mss", ended_idx: mssTo };
    return { ...out, state: "displacement" };
  }
  out.mss = { kind: mss.kind, tier: mss.tier, break_idx: mss.break_idx, level: mss.price };
  // The displacement leg: from the sweep extreme to its far end since the displacement began (bars up to last).
  let far = dir > 0 ? -Infinity : Infinity;
  for (let k = disp.start_idx; k <= last; k += 1) far = dir > 0 ? Math.max(far, b[k].h) : Math.min(far, b[k].l);
  const span = Math.abs(far - extreme);
  out.leg = { from: extreme, to: far, span };
  const [o1, o2] = ICT_RULES.ote;
  out.ote = dir > 0 ? { low: far - o2 * span, high: far - o1 * span } : { low: far + o1 * span, high: far + o2 * span };
  // The leg's FVG: the newest open (unfilled) gap in the direction born from the displacement's first bar to the bar
  // after the MSS (a gap is known on its third candle: a displacement candle's own gap is born on the bar after it).
  const f = (a?.fvgs || []).filter((x) => x.direction === dir && x.born_idx >= disp.start_idx && x.born_idx <= Math.max(mss.break_idx, disp.bar_idx) + 1 && x.born_idx <= last).sort((x, y) => y.born_idx - x.born_idx)[0] ?? null;
  out.fvg = f ? { low: f.bottom, high: f.top, born_idx: f.born_idx } : null;
  // The retrace into the zone (the FVG or the OTE band) after the MSS bar.
  // The FVG counts from the bar after the one that formed it (that bar's own wick is the gap's edge).
  const inside = (x, k) => {
    const hit = (z) => z && x.l <= z.high && x.h >= z.low;
    return out.fvg && k > out.fvg.born_idx && hit(out.fvg) ? "fvg" : hit(out.ote) ? "ote" : null;
  };
  for (let k = mss.break_idx + 1; k <= last; k += 1) {
    const z = inside(b[k], k);
    if (z) { out.entered_idx = k; out.zone_kind = z; break; }
  }
  if (out.entered_idx === null) {
    if (last - mss.break_idx > rules.entry_within_bars) return { ...out, state: "expired", reason: "no_retrace", ended_idx: mss.break_idx + rules.entry_within_bars };
    return { ...out, state: "mss_confirmed" };
  }
  if (last - out.entered_idx > rules.zone_hold_bars) return { ...out, state: "expired", reason: "stale_entry", ended_idx: out.entered_idx + rules.zone_hold_bars };
  return { ...out, state: "in_fvg_or_ote" };
}

/** Pure: the 5m trigger after `afterMs` in the direction: the first internal-tier BOS or CHoCH whose bar closed after it. */
export function trigger5m(m5Bars, dir, afterMs, { now = Infinity } = {}) {
  if (!Array.isArray(m5Bars) || !m5Bars.length) return { status: "no_5m_bars", fired: false, kind: null, bars_ago: null };
  const b = smcBars(m5Bars, { now, maxBars: ICT_RULES.trigger_5m_bars });
  if (b.length < 3 * SMC_V1.swingK) return { status: "no_5m_bars", fired: false, kind: null, bars_ago: null };
  const a = analyzeBars(b, { timeframe: "5m", opts: SMC_V1 });
  const e = (a.structure || []).find((x) => x.tier === "internal" && x.direction === dir && finite(x.break_time) && x.break_time > afterMs);
  return e ? { status: "fired", fired: true, kind: e.kind, bars_ago: b.length - 1 - e.break_idx } : { status: "waiting", fired: false, kind: null, bars_ago: null };
}

/**
 * Pure: the ICT setup on the 15m chart at the last closed bar. Inputs: the 15m candles (the decision's amdBars), the
 * daily, 1H and 4H candles, the 5m candles (the trigger; optional), lens B's stored state and the AMD phase (optional).
 * Returns the full analysis, prices on the bars' scale (the record and the shadow agent read it; the price-free reading
 * is ictSetupReading). Never throws for bad input: state "none" with a reason.
 */
export function analyzeIctSetup(bars15, { now = Infinity, d1Bars = [], h1Bars = [], h4Bars = [], m5Bars = null, liquidityState = null, amdPhase = null, rules = ICT_RULES } = {}) {
  const b = smcBars(bars15, { now, maxBars: rules.bars });
  const lastT = b.at(-1)?.t ?? null;
  const h1 = trendOf(h1Bars, now), h4 = trendOf(h4Bars, now);
  const htf = { h1, h4, bias: htfBiasOf(h1, h4) };
  const kzNow = finite(lastT) ? killZoneAt(openOf(b.at(-1), M15)) : null;
  const head = { schema: ICT_SETUP_VERSION, tf: "15m", trigger_tf: "5m", bars: b.length, last_time: lastT, htf, kill_zone_now: kzNow ? kzNow.id : null, amd_phase: typeof amdPhase === "string" ? amdPhase : null };
  const none = (reason) => ({ ...head, state: "none", reason, dir: 0, side: null });
  if (b.length < 3 * SMC_V1.swingK) return none("insufficient_bars");
  let a;
  try { a = analyzeBars(b, { timeframe: "15m", opts: SMC_V1 }); } catch { return none("analysis_failed"); }
  const d1 = smcBars(d1Bars, { now: finite(lastT) ? lastT : now, maxBars: 60 });
  const last = b.length - 1;
  const sweeps = liquiditySweeps(b, a, d1).filter((s) => last - s.bar_idx <= rules.sweep_lookback_bars && s.bar_idx < last + 1);
  const walked = sweeps.map((s) => walkSweep(b, a, s, rules));
  const live = walked.filter((w) => RANK[w.state]).sort((x, y) => RANK[y.state] - RANK[x.state] || y.sweep_idx - x.sweep_idx);
  const terminal = walked.filter((w) => !RANK[w.state] && finite(w.ended_idx) && last - w.ended_idx <= rules.terminal_show_bars).sort((x, y) => y.ended_idx - x.ended_idx || y.sweep_idx - x.sweep_idx);
  const pick = live[0] ?? terminal[0] ?? null;
  if (!pick) return none(sweeps.length ? "no_live_setup" : "no_recent_sweep");
  const dir = pick.dir;
  const edge = pick.leg ? pick.leg.to : dir > 0 ? Math.max(...b.slice(pick.sweep_idx).map((x) => x.h)) : Math.min(...b.slice(pick.sweep_idx).map((x) => x.l));
  const target = nextLiquidity(b, a, d1, dir, edge);
  let lensB = 0;
  try { lensB = amdInputsOf({ liquidityState, now: finite(now) ? now : (lastT ?? Date.now()) }).corroboration.lens_b_sweep; } catch { lensB = 0; }
  const kzSweep = killZoneAt(openOf(b[pick.sweep_idx], M15));
  const withTrend = htf.bias === "up" ? dir > 0 : htf.bias === "down" ? dir < 0 : null;
  const ped = a.range?.location ?? null;
  const ago = (i) => (Number.isInteger(i) ? last - i : null);
  let trigger = null;
  if (ICT_LIVE_STATES.includes(pick.state)) {
    const after = Number.isInteger(pick.entered_idx) ? b[pick.entered_idx].t : b[pick.mss.break_idx].t;
    trigger = trigger5m(m5Bars, dir, after, { now });
  }
  const atr = a.atr;
  return {
    ...head, state: pick.state, reason: pick.reason, dir, side: pick.side,
    with_trend: withTrend, kill_zone: { now: head.kill_zone_now, at_sweep: kzSweep ? kzSweep.id : null },
    sweep: { source: pick.sweep.source, level: pick.sweep.level, extreme: pick.sweep.extreme, bars_ago: ago(pick.sweep_idx), lens_b: lensB === dir },
    displacement: pick.displacement ? { kind: pick.displacement.kind, body_atr: pick.displacement.body_atr, fvg: pick.displacement.fvg, bars_ago: ago(pick.displacement.bar_idx) } : null,
    mss: pick.mss ? { kind: pick.mss.kind, tier: pick.mss.tier, level: pick.mss.level, bars_ago: ago(pick.mss.break_idx) } : null,
    leg: pick.leg, fvg: pick.fvg ? { low: pick.fvg.low, high: pick.fvg.high, bars_ago: ago(pick.fvg.born_idx) } : null, ote: pick.ote,
    zone: pick.entered_idx !== null && pick.entered_idx !== undefined ? { kind: pick.zone_kind, entered_bars_ago: ago(pick.entered_idx) } : null,
    invalidation: pick.invalidation, target, ped, ped_aligned: ped ? (dir > 0 ? ped === "discount" : ped === "premium") : null,
    trigger, atr, last_close: b[last].c, ended_bars_ago: ago(pick.ended_idx)
  };
}

const sourceWord = (s) => ({ EQL: "equal lows", EQH: "equal highs", PDL: "the previous day's low", PDH: "the previous day's high", swing_low: "a swing low", swing_high: "a swing high" }[s] ?? "liquidity");
const atrOf = (x, a) => (finite(x) && finite(a?.last_close) && finite(a?.atr) && a.atr > 0 ? r2(Math.abs(x - a.last_close) / a.atr) : null);

/**
 * Pure, price-free: the setup as words, states, bars ago and ATR distances from the last close (the Gating node, the
 * view's panel and the council's notes read this). Never a raw price.
 */
export function ictSetupReading(a) {
  if (!a || typeof a !== "object") return null;
  const live = ICT_LIVE_STATES.includes(a.state);
  return {
    schema: ICT_SETUP_VERSION, tf: a.tf ?? "15m", trigger_tf: a.trigger_tf ?? "5m", state: a.state ?? "none", reason: a.reason ?? null, side: a.side ?? null, live,
    with_trend: a.with_trend ?? null, htf: a.htf ? { h1: a.htf.h1 ?? null, h4: a.htf.h4 ?? null, bias: a.htf.bias ?? null } : null,
    kill_zone: a.kill_zone ?? { now: a.kill_zone_now ?? null, at_sweep: null },
    sweep: a.sweep ? { source: a.sweep.source, bars_ago: a.sweep.bars_ago, lens_b: a.sweep.lens_b === true } : null,
    displacement: a.displacement ? { kind: a.displacement.kind, body_atr: a.displacement.body_atr, fvg: a.displacement.fvg === true, bars_ago: a.displacement.bars_ago } : null,
    mss: a.mss ? { kind: a.mss.kind, tier: a.mss.tier, bars_ago: a.mss.bars_ago } : null,
    zone: a.state === "none" ? null : { fvg: Boolean(a.fvg), ote: Boolean(a.ote), entered: a.zone?.kind ?? null, entered_bars_ago: a.zone?.entered_bars_ago ?? null, fvg_atr: a.fvg ? atrOf(a.dir > 0 ? a.fvg.high : a.fvg.low, a) : null, ote_atr: a.ote ? atrOf(a.dir > 0 ? a.ote.high : a.ote.low, a) : null },
    invalidation_atr: atrOf(a.invalidation, a), target: a.target ? { kind: a.target.kind, atr: atrOf(a.target.price, a) } : null,
    ped: a.ped ?? null, ped_aligned: a.ped_aligned ?? null, amd_phase: a.amd_phase ?? null,
    trigger: a.trigger ? { status: a.trigger.status, fired: a.trigger.fired === true, kind: a.trigger.kind ?? null, bars_ago: a.trigger.bars_ago ?? null } : null
  };
}

/** Pure: the plan's agreement with the setup: "agree", "conflict" or "none" (no BUY or SELL, or no live setup). */
export function ictAgreement(a, stance) {
  const d = dirOfStance(stance);
  if (!d || !a || !ICT_LIVE_STATES.includes(a.state) || !a.dir) return "none";
  return d === a.dir ? "agree" : "conflict";
}

const bullBear = (dir) => (dir > 0 ? "bullish" : "bearish");
/** Pure, price-free: the caution of a side that would trade against a live setup ("on"), or null. */
export function ictConflictCaution(dir, a) {
  if (!a || !ICT_LIVE_STATES.includes(a.state) || !a.dir || a.dir === dir) return null;
  return `ICT conflict: a live ${bullBear(a.dir)} ICT setup on 15m (${sourceWord(a.sweep?.source)} swept, displacement and ${a.mss?.kind ?? "MSS"}; ${a.state === "in_fvg_or_ote" ? "price back in its FVG or OTE" : "awaiting the retrace"}) stands against a ${sideWord(dir)} (ICT setup; evidence only, never a block)`;
}
/** Pure, price-free: the confluence note of a side that trades with a live setup ("on"), or null. */
export function ictConfluenceNote(dir, a) {
  if (!a || !ICT_LIVE_STATES.includes(a.state) || a.dir !== dir) return null;
  const trend = a.with_trend === true ? "with the 1H/4H structure" : a.with_trend === false ? "counter to the 1H/4H structure" : "with no clear 1H/4H structure";
  return `ICT confluence: a live ${bullBear(dir)} ICT setup on 15m (${sourceWord(a.sweep?.source)} swept, displacement and ${a.mss?.kind ?? "MSS"}), ${trend}${a.kill_zone?.at_sweep ? `, swept in the ${a.kill_zone.at_sweep === "london" ? "London" : "New York"} kill zone` : ""}`;
}

/**
 * Pure: decision.ict_setup ("record" or "on"). The setup's levels are on the decision's own scale (the trade's), so the
 * management hints can be measured against the trade: `management` (a live setup on the traded side only) says where the
 * ICT invalidation and target stand against the trade's stop and first target, in ATR(15m). Omega never reads it.
 */
export function ictSetupRecord({ mode, analysis = null, stance = "WAIT", trade = null } = {}) {
  const a = analysis;
  const agreement = ictAgreement(a, stance);
  const lv = (x) => (finite(x) ? r2(x) : null);
  const base = {
    version: ICT_SETUP_VERSION, mode, state: a?.state ?? "none", reason: a?.reason ?? null, side: a?.side ?? null,
    with_trend: a?.with_trend ?? null, htf_bias: a?.htf?.bias ?? null, kill_zone: a?.kill_zone ?? { now: a?.kill_zone_now ?? null, at_sweep: null },
    sweep: a?.sweep ? { source: a.sweep.source, bars_ago: a.sweep.bars_ago, lens_b: a.sweep.lens_b === true } : null,
    displacement: a?.displacement ?? null, mss: a?.mss ? { kind: a.mss.kind, tier: a.mss.tier, bars_ago: a.mss.bars_ago } : null,
    fvg: a?.fvg ? { low: lv(a.fvg.low), high: lv(a.fvg.high) } : null, ote: a?.ote ? { low: lv(a.ote.low), high: lv(a.ote.high) } : null,
    zone_entered: a?.zone?.kind ?? null, invalidation: lv(a?.invalidation), target: a?.target ? { kind: a.target.kind, price: lv(a.target.price) } : null,
    ped: a?.ped ?? null, amd_phase: a?.amd_phase ?? null, trigger: a?.trigger ?? null,
    // The same levels as distances from the 15m close in ATR(15m), price-free (the Gating node shows only these).
    atr_from_close: a && a.state !== "none" ? {
      invalidation: atrOf(a.invalidation, a), target: a.target ? atrOf(a.target.price, a) : null,
      fvg: a.fvg ? atrOf(a.dir > 0 ? a.fvg.high : a.fvg.low, a) : null, ote: a.ote ? atrOf(a.dir > 0 ? a.ote.high : a.ote.low, a) : null
    } : null,
    stance: ["BUY", "SELL"].includes(stance) ? stance : "WAIT", agreement
  };
  const d = dirOfStance(stance), atr = a?.atr;
  if (agreement === "agree" && trade && finite(trade.stop) && finite(atr) && atr > 0) {
    const tp1 = finite(trade.tp1) ? trade.tp1 : trade.tp;
    base.management = {
      // > 0: the trade's stop lies beyond the ICT invalidation (the structure protects it); < 0: inside it.
      stop_beyond_invalidation_atr: finite(a.invalidation) ? r2(d * (a.invalidation - trade.stop) / atr) : null,
      // > 0: the ICT target lies beyond the trade's first target.
      target_beyond_tp1_atr: a.target && finite(tp1) ? r2(d * (a.target.price - tp1) / atr) : null
    };
  }
  return base;
}
