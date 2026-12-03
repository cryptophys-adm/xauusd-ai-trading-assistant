// Harmonic targets (PR-H1, owner 2026-12-03): T1 and T2 of a confirmed harmonic reversal, and whether price has reached
// them. Display and derived fields only: the detector (src/harmonic-patterns.mjs detectHarmonicPatterns), its states,
// geometry_score, sort order, invalidation and expiry rules are untouched, so src/harmonic-prz-levels.mjs (the
// HARMONIC_PRZ level wiring) and the frozen harmonic v2 study see exactly the same patterns as before.
//
// The targets are the conventional harmonic ones: the 0.382 and 0.618 retracements of the A-D leg (for the C-beyond-A
// profiles, Cypher and Shark, of the C-D leg), measured from D back toward A (or C). They are UNTESTED here: no study in
// this repository has measured their hit rate on XAUUSD, so they are shown as a reading aid, never as a plan or a signal.

import { HARMONIC_PROFILES } from "./harmonic-patterns.mjs";

/** The retracement ratios of the targets: T1 0.382, T2 0.618 of the A-D (or C-D) leg, from D. */
export const HARMONIC_TARGET_RATIOS = Object.freeze({ t1: 0.382, t2: 0.618 });
/** The progress words: no target touched yet (or no confirmed reversal), T1 touched, T2 touched. */
export const HARMONIC_PROGRESS = Object.freeze(["none", "t1_reached", "t2_reached"]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (x) => (finite(x) ? Math.round(x * 10000) / 10000 : null);
const hi = (b) => b?.high ?? b?.h;
const lo = (b) => b?.low ?? b?.l;

const NONE = Object.freeze({ leg: null, t1: null, t2: null, t1_reached_index: null, t2_reached_index: null, progress: "none" });

/**
 * Pure: the targets of one detected pattern on the same closed bars the detector read (the pattern's indices index
 * `bars`). Only a pattern with D and a confirmed reversal (`confirmation_index`) has targets; any other gets nulls and
 * progress "none". A target is reached at the first bar after the reversal bar whose range touched it (bullish: high >=
 * target; bearish: low <= target), scanning only bars before the invalidating bar (`invalidated_index`, when the
 * pattern was invalidated) and within the detector's own window after the reversal (k x 20 bars, where an unbroken
 * pattern expires). A bar that reaches T2 also reaches T1, so t1_reached_index <= t2_reached_index.
 */
export function harmonicTargets(pattern, bars = []) {
  const pts = pattern?.points ?? {};
  const dir = pattern?.direction === 1 ? 1 : pattern?.direction === -1 ? -1 : 0;
  const conf = pattern?.confirmation_index;
  const profile = HARMONIC_PROFILES[pattern?.pattern] ?? null;
  if (!dir || !profile || !finite(pts.D) || !Number.isInteger(conf) || conf < 0) return { ...NONE };
  const leg = profile.c_beyond_a ? "CD" : "AD";
  const anchor = profile.c_beyond_a ? pts.C : pts.A;
  if (!finite(anchor) || anchor === pts.D) return { ...NONE, leg };
  const at = (ratio) => pts.D + ratio * (anchor - pts.D);
  const t1 = at(HARMONIC_TARGET_RATIOS.t1);
  const t2 = at(HARMONIC_TARGET_RATIOS.t2);

  const series = Array.isArray(bars) ? bars : [];
  const k = Number.isInteger(pattern?.scale_k) && pattern.scale_k > 0 ? pattern.scale_k : null;
  let end = series.length - 1;
  if (k !== null) end = Math.min(end, conf + k * 20);
  if (Number.isInteger(pattern?.invalidated_index)) end = Math.min(end, pattern.invalidated_index - 1);
  const touched = (b, t) => (dir > 0 ? hi(b) >= t : lo(b) <= t);
  let t1Idx = null, t2Idx = null;
  for (let i = conf + 1; i <= end; i += 1) {
    const b = series[i];
    if (!b) continue;
    if (t1Idx === null && touched(b, t1)) t1Idx = i;
    if (t2Idx === null && touched(b, t2)) { t2Idx = i; break; }
  }
  return {
    leg,
    t1: r4(t1),
    t2: r4(t2),
    t1_reached_index: t1Idx,
    t2_reached_index: t2Idx,
    progress: t2Idx !== null ? "t2_reached" : t1Idx !== null ? "t1_reached" : "none"
  };
}
