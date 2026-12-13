// Algo Labs entry snapshot (orchestrator 2026-12-11, after the evidence report: "Persist the AL entry snapshot ... Without
// this, none of the owner's cues can ever be measured"). Record only: no behaviour changes.
//
// The paper ledger kept only the OB cell, sd_confirmed, the MTF regime tag and boost_count at entry; veto_side and the 5m
// trend in meta_json.mgmt are overwritten on every bar step. This is the evaluation's reading at entry, stored once as
// meta_json.entry_snapshot and never rewritten (the bar steps spread the stored meta and change only mgmt):
//   validators   each of the seven: pass, boost, hard_block, caution, reason
//   veto_side    as the evaluation gave it at entry
//   mtf          regime tag, aligned, allowed, risk multiplier; the 15m and 1H swing direction and dealing-range
//                position (P/E/D as pd_pct, 0 to 100)
//   ob           the OB volume cell, divergence, sd_confirmed, rel_vol_ratio, formation and retest buy %, formation source
//   plan         net_rrr and risk_atr
//   amd          the AMD validator's reason, direction and caution
//   ahead        harmonic and chart-pattern targets ahead, a harmonic fit in the side's direction, an opposing PRZ
//   orb          (AL_INTEGRATION filter, 2026-12-11) the session's opening-range bias: dir, state (held | invalidated |
//                none), minutes since the breakout, width class, release_in_range, and side_vs_orb for the trade's side
//   exhaustion   the entry's 15m P/E/D (0 to 100), exhausted (>= 90 for a SELL, <= 10 for a BUY), beyond_pdh_pdl,
//                al_zone_beyond (an Algo Labs zone left beyond the entry on the trade's side)
//   session_vp   the entry against the session volume profile's POC, VAH and VAL (1m tick volume, from the last
//                high-impact release in the session or the session open) in 1H ATR, and in_low_volume_tail
// Price-free: no level, only ratios, percentages, counts and labels.

import { sideVsOrb } from "./al-filter.mjs";

export const ALGO_ENTRY_SNAPSHOT_SCHEMA = "cryptophys.algo-entry-snapshot.v1";

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const bool = (x) => (typeof x === "boolean" ? x : null);
const str = (x, n = 80) => (typeof x === "string" && x ? x.slice(0, n) : null);
const side = (x) => (x === "BUY" || x === "SELL" ? x : null);

/**
 * Pure: the entry's position against `ctx` (src/al-filter-snapshot.mjs algoEntryContextFrom), price-free:
 * { orb, exhaustion, session_vp }. Each part null when it cannot be read.
 */
export function entryPositionOf(dir, entry, ctx) {
  const f = (x) => typeof x === "number" && Number.isFinite(x);
  const u = ctx?.unit;
  const atr = (x) => (f(x) && f(entry) && f(u) && u > 0 ? num((entry - x) / u) : null);
  const o = ctx?.orb ?? null;
  const orb = o ? {
    dir: o.dir ?? 0, state: o.state ?? "none", minutes_since_breakout: num(o.minutes_since_breakout), width_class: str(o.width_class, 16),
    width_atr: num(o.width_atr), release_in_range: bool(o.release_in_range), session: str(o.session, 16), side_vs_orb: sideVsOrb(dir, o),
  } : null;
  let exhaustion = null;
  if (f(entry) && (dir === 1 || dir === -1)) {
    const dr = ctx?.dr15;
    const pd = dr && f(dr.low) && f(dr.high) && dr.high > dr.low ? Math.round(((entry - dr.low) / (dr.high - dr.low)) * 10000) / 100 : null;
    exhaustion = {
      pd_15m: pd,
      exhausted: pd === null ? null : dir > 0 ? pd <= 10 : pd >= 90,
      beyond_pdh_pdl: dir < 0 ? (f(ctx?.pdh) ? entry > ctx.pdh : null) : (f(ctx?.pdl) ? entry < ctx.pdl : null),
      al_zone_beyond: Array.isArray(ctx?.zones) ? ctx.zones.some((z) => (dir < 0 ? z.low > entry : z.high < entry)) : null,
    };
  }
  const vp = ctx?.vp ?? null;
  const session_vp = vp && f(vp.poc) && f(vp.vah) && f(vp.val) && f(entry)
    ? { poc_atr: atr(vp.poc), vah_atr: atr(vp.vah), val_atr: atr(vp.val), in_low_volume_tail: entry > vp.vah || entry < vp.val, anchor: str(vp.anchor, 16) }
    : vp?.why ? { why: str(vp.why, 32) } : null;
  return { orb, exhaustion, session_vp };
}

/**
 * Pure: the price-free entry snapshot of one evaluation (evaluateAlgoLabs5m's result); null without one. `ctx`
 * (algoEntryContextFrom, optional): the ORB, exhaustion and session volume profile readings, placed against the entry.
 */
export function algoEntrySnapshot(ev, ctx = null) {
  if (!ev || typeof ev !== "object") return null;
  const v = ev.validators && typeof ev.validators === "object" ? ev.validators : {};
  const validators = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, {
    pass: bool(x?.pass), boost: bool(x?.boost), hard_block: bool(x?.hard_block), caution: bool(x?.caution) ?? false, reason: str(x?.reason),
  }]));
  const h = v.harmonic ?? {};
  const cp = v.chart_pattern ?? {};
  return {
    schema: ALGO_ENTRY_SNAPSHOT_SCHEMA,
    validators,
    validators_all_pass: Object.keys(validators).length ? Object.values(validators).every((x) => x.pass === true) : null,
    boost_count: num(ev.boost_count),
    veto_side: side(ev.veto_side),
    mtf: {
      regime_tag: str(ev.mtf?.regime_tag),
      aligned: bool(ev.mtf?.aligned),
      allowed: bool(ev.mtf?.allowed),
      risk_multiplier: num(ev.mtf?.risk_multiplier),
      dir_15m: num(ev.htf?.dir_15m),
      dir_1h: num(ev.htf?.dir_1h),
      pd_15m: num(ev.htf?.pd_15m),
      pd_1h: num(ev.htf?.pd_1h),
    },
    ob: {
      pattern: str(ev.candidate_pattern),
      is_divergence: bool(ev.is_divergence),
      sd_confirmed: bool(ev.sd_confirmed),
      rel_vol_ratio: num(ev.rel_vol_ratio),
      formation_buy_pct: num(ev.formation_buy_pct),
      retest_buy_pct: num(ev.retest_buy_pct),
      formation_source: str(ev.formation_source, 24),
    },
    plan: { net_rrr: num(ev.plan?.net_rrr), risk_atr: num(ev.plan?.risk_atr) },
    amd: { reason: str(v.amd?.reason), direction: num(v.amd?.direction), caution: bool(v.amd?.caution) ?? false },
    ahead: {
      harmonic_targets: num(h.targets_ahead),
      harmonic_fit_in_dir: bool(h.fit_in_dir),
      opposing_prz: bool(h.opposing_exhaustion_or_prz),
      pattern_targets: num(cp.targets_ahead),
      pattern_confirmed_aligned: bool(cp.confirmed_aligned),
    },
    ...(ctx ? entryPositionOf(ev.action === "BUY" ? 1 : ev.action === "SELL" ? -1 : ev.direction ?? 0, ev.plan?.entry, ctx) : {}),
  };
}
