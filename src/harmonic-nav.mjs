// PR-H2 (owner 2026-12-03: "ya", then "jadikan live dan shadow"): the harmonic navigator. Per 15m decision and per side,
// the live harmonic patterns of the 1H, 4H and daily charts that pass HARMONIC_PRZ_GATE are read as:
//   with     a REVERSAL_CONFIRMED pattern in the side's direction, not yet at T2 and not invalidated: the side trades with
//            an active reversal (its T1/T2 in R of the side's plan, and whether the plan's stop lies beyond the
//            pattern's invalidation level, recorded only: no stop is ever moved);
//   against  a live pattern of the other direction whose PRZ lies ahead of the side's entry (or around it), nearer than
//            the R the side needs (the zone-ahead need, zoneNeed: max(1R, 0.75 ATR(1H)), the same number zone_ahead
//            uses): the side would trade into a projected or active reversal zone;
//   none     otherwise ("mixed" when a side has both).
// A pattern that reached T2 (PR-H1 harmonicTargets) or is INVALIDATED / EXPIRED contributes nothing.
//
// HARMONIC_NAV_MODE (FS1): "off" (the code default) computes and reads nothing; "record" (wrangler) stamps
// decision.harmonic_nav and the would-be "on" arm, and changes nothing else; "on" (the owner's click only) informs and
// never blocks: an `against` side carries one guardrail caution (never a failing check), a `with` side one support line
// in the council's evidence, and the `with` patterns' T1/T2 join the key levels as harmonic levels (the HARMONIC_PRZ
// path: kind "harmonic", projection family, HARMONIC_PRZ_WEIGHT x the chart's timeframe weight), so they may become a
// plan's target candidates. Nothing else about plan building changes. Omega, the EA signal and the engine files are not
// touched. The stamp is price-free (R and ATR multiples, ids, words and booleans); the shadow arm's trade keeps its
// prices beside the decision's own trade in decision_json, as the mode shadow does in its D1 tables.

import { detectHarmonicPatterns, HARMONIC_VIEW_BARS, isDeadHarmonicState } from "./harmonic-patterns.mjs";
import { harmonicTargets } from "./harmonic-targets.mjs";
import { HARMONIC_PRZ_CHARTS, HARMONIC_PRZ_GATE, HARMONIC_PRZ_WEIGHT, harmonicPrzGateFailures } from "./harmonic-prz-levels.mjs";
import { zoneNeed } from "./zone-types.mjs";

export const HARMONIC_NAV_VERSION = "cryptophys.harmonic-nav.v1";
export const HARMONIC_NAV_MODES = Object.freeze(["off", "record", "on"]);
/** The per-side words of the stamp. */
export const HARMONIC_NAV_LABELS = Object.freeze(["with", "against", "mixed", "none"]);
/** At most this many gated live patterns per chart are kept in the inputs (the detector's order: live first, geometry). */
export const HARMONIC_NAV_PER_CHART = 6;
/** The navigator's T1/T2 key levels: the HARMONIC_PRZ base weight (the chart's timeframe weight multiplies it). */
export const HARMONIC_NAV_TARGET_WEIGHT = HARMONIC_PRZ_WEIGHT;

/** HARMONIC_NAV_MODE: "off" (the code default) | "record" | "on"; anything else is "off". The one reader of the switch. */
export function harmonicNavMode(env) {
  const v = String(env?.HARMONIC_NAV_MODE ?? "off").trim().toLowerCase();
  return HARMONIC_NAV_MODES.includes(v) ? v : "off";
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => (finite(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => (finite(x) ? Math.round(x * 10000) / 10000 : null);
const closeMs = (b) => {
  const c = Date.parse(b?.close_time ?? "");
  if (Number.isFinite(c)) return c;
  const o = Date.parse(b?.open_time ?? "");
  return Number.isFinite(o) ? o : NaN;
};
const sideWord = (dir) => (dir > 0 ? "bullish" : "bearish");
const TF_LABEL = Object.fromEntries(HARMONIC_PRZ_CHARTS.map((c) => [c.tf, c.label]));
/** The charts from the highest timeframe down: a tie in geometry goes to the higher chart. */
const TF_RANK = { D: 3, "240": 2, "60": 1 };

/**
 * Pure: the navigator's patterns per chart from the feed's closed 1H, 4H and daily bars (the newest HARMONIC_VIEW_BARS,
 * the Harmonics page's window, through the unchanged detector): only live patterns that pass HARMONIC_PRZ_GATE, each
 * with its PRZ, invalidation level and PR-H1 targets. Prices stay on the feed's scale; this lives in the decision's
 * inputs (as the bars themselves do) and never in the stamp. { [tf]: { status, atr, patterns } }.
 */
export function harmonicNavScan(series = {}, { now = Date.now() } = {}) {
  const out = {};
  for (const c of HARMONIC_PRZ_CHARTS) {
    const bars = (Array.isArray(series?.[c.tf]) ? series[c.tf] : [])
      .filter((x) => finite(x?.close) && x.close > 0 && Number.isFinite(closeMs(x)) && closeMs(x) <= now)
      .sort((a, b) => closeMs(a) - closeMs(b))
      .slice(-HARMONIC_VIEW_BARS);
    const det = detectHarmonicPatterns(bars, { timeframe: c.label });
    const patterns = [];
    for (const p of det.patterns ?? []) {
      if (isDeadHarmonicState(p.state) || harmonicPrzGateFailures(p).length) continue;
      const t = harmonicTargets(p, bars);
      patterns.push({
        pattern: p.pattern, name: p.name, direction: p.direction, state: p.state, scale_k: p.scale_k,
        geometry_score: p.geometry_score,
        prz_low: p.prz?.prz_low ?? null, prz_high: p.prz?.prz_high ?? null,
        invalidation_level: r4(p.invalidation?.level),
        t1: t.t1, t2: t.t2, progress: t.progress
      });
      if (patterns.length >= HARMONIC_NAV_PER_CHART) break;
    }
    out[c.tf] = { status: det.status, atr: det.atr ?? null, patterns };
  }
  return out;
}

/**
 * The decision inputs' `harmonicNav` ({ mode, at, charts }), or null while HARMONIC_NAV_MODE is "off" (nothing computed,
 * the inputs as before). `charts`: harmonicNavScan over the feed's full 1H, 4H and daily series.
 */
export function harmonicNavInputs(env, { now = Date.now(), h1Bars = [], h4Bars = [], d1Bars = [] } = {}) {
  const mode = harmonicNavMode(env);
  if (mode === "off") return null;
  return { mode, at: new Date(now).toISOString(), charts: harmonicNavScan({ "60": h1Bars, "240": h4Bars, D: d1Bars }, { now }) };
}

/** Pure: a pattern that can lead a side (`with`): confirmed, not at T2, with both targets. */
export const navWithEligible = (p) => p?.state === "REVERSAL_CONFIRMED" && p.progress !== "t2_reached" && finite(p.t1) && finite(p.t2);
/** Pure: a pattern whose PRZ can stand against a side: live (not INVALIDATED or EXPIRED) and not at T2. */
export const navAgainstEligible = (p) => p != null && !isDeadHarmonicState(p.state) && p.progress !== "t2_reached" && finite(p.prz_low) && finite(p.prz_high);

/** Pure: every chart's patterns as one list, each with its chart (tf, label). */
function allPatterns(nav) {
  const out = [];
  for (const c of HARMONIC_PRZ_CHARTS) {
    for (const p of nav?.charts?.[c.tf]?.patterns ?? []) out.push({ ...p, tf: c.tf, tf_label: c.label });
  }
  return out;
}

/**
 * Pure: one side's reading. `dir` +1 long, -1 short; `plan` the side's guardrail plan (entry, stop, opposing_ahead);
 * `atrH1` the strategy's 1H ATR. { label, with, against } with every distance in R of the plan (and the ATR distance of
 * `against`), price-free. A side without a valid plan reads "none".
 */
export function navSide(dir, nav, plan, { atrH1 = null } = {}) {
  const none = { label: "none", with: null, against: null };
  if (!(dir === 1 || dir === -1) || !nav) return none;
  const entry = plan?.entry, stop = plan?.stop;
  if (!finite(entry) || !finite(stop) || dir * (entry - stop) <= 0) return none;
  const risk = Math.abs(entry - stop);
  const pats = allPatterns(nav);
  const best = (list) => list.sort((a, b) => (b.geometry_score ?? 0) - (a.geometry_score ?? 0) || (TF_RANK[b.tf] ?? 0) - (TF_RANK[a.tf] ?? 0))[0] ?? null;

  const w = best(pats.filter((p) => p.direction === dir && navWithEligible(p)));
  const withRow = w ? {
    pattern: w.pattern, name: w.name, tf: w.tf_label, state: w.state, progress: w.progress, geometry_score: w.geometry_score,
    t1_r: r2((dir * (w.t1 - entry)) / risk), t2_r: r2((dir * (w.t2 - entry)) / risk),
    stop_beyond_invalidation: finite(w.invalidation_level) ? (dir > 0 ? stop < w.invalidation_level : stop > w.invalidation_level) : null
  } : null;

  const oa = plan?.opposing_ahead;
  const needR = finite(oa?.need_r) ? oa.need_r : finite(atrH1) && atrH1 > 0 ? zoneNeed(risk, atrH1) / risk : 1;
  const against = [];
  for (const p of pats) {
    if (p.direction !== -dir || !navAgainstEligible(p)) continue;
    const near = dir > 0 ? p.prz_low : p.prz_high, far = dir > 0 ? p.prz_high : p.prz_low;
    if (dir * (far - entry) <= 0) continue; // the whole PRZ is behind the entry
    const dist = Math.max(0, dir * (near - entry));
    const distR = dist / risk;
    if (distR >= needR) continue;
    against.push({ ...p, dist, distR });
  }
  against.sort((a, b) => a.distR - b.distR || (b.geometry_score ?? 0) - (a.geometry_score ?? 0));
  const a = against[0] ?? null;
  const againstRow = a ? {
    pattern: a.pattern, name: a.name, tf: a.tf_label, state: a.state, geometry_score: a.geometry_score,
    dist_r: r2(a.distR), dist_atr: finite(atrH1) && atrH1 > 0 ? r2(a.dist / atrH1) : null, need_r: r2(needR), inside: a.dist === 0
  } : null;

  const label = withRow && againstRow ? "mixed" : withRow ? "with" : againstRow ? "against" : "none";
  return { label, with: withRow, against: againstRow };
}

const STATE_WORD = { PRZ_PROJECTED: "projected", D_IN_PRZ: "active, D in the PRZ", REVERSAL_CONFIRMED: "confirmed" };

/** Pure: the `against` caution of one side (price-free), or null. */
export function navCaution(reading) {
  const a = reading?.against;
  if (!a) return null;
  const where = a.inside ? "around the entry" : `${a.dist_r}R ahead`;
  return `Harmonic navigator: the ${a.tf} ${a.name} reversal zone against this side (${STATE_WORD[a.state] ?? a.state}) lies ${where}, inside the ${a.need_r}R this side needs.`;
}

/** Pure: the `with` support line of one side (price-free), or null. */
export function navSupport(reading) {
  const w = reading?.with;
  if (!w) return null;
  const reached = w.progress === "t1_reached" ? " (T1 already reached)" : "";
  return `Harmonic navigator: a confirmed ${w.tf} ${w.name} reversal with this side${reached}; T1 ${w.t1_r}R and T2 ${w.t2_r}R from the entry.`;
}

/**
 * Pure: the T1/T2 key levels of every `with`-eligible pattern ({ price, tf, label, weight }), for the Key Level Agent's
 * raw levels under "on" (the HARMONIC_PRZ levels' path). A target already reached is not a level again.
 */
export function navTargetLevels(nav) {
  const out = [];
  for (const p of allPatterns(nav)) {
    if (!navWithEligible(p)) continue;
    if (p.progress === "none") out.push({ price: p.t1, tf: p.tf, label: `harmonic ${p.name} T1`, weight: HARMONIC_NAV_TARGET_WEIGHT });
    out.push({ price: p.t2, tf: p.tf, label: `harmonic ${p.name} T2`, weight: HARMONIC_NAV_TARGET_WEIGHT });
  }
  return out;
}

/** Pure: the patterns' count per chart and the gate, for the stamp (price-free). */
function chartCounts(nav) {
  return Object.fromEntries(HARMONIC_PRZ_CHARTS.map((c) => {
    const ps = nav?.charts?.[c.tf]?.patterns ?? [];
    return [c.label, { live: ps.length, confirmed: ps.filter(navWithEligible).length }];
  }));
}

/**
 * Pure: decision.harmonic_nav (price-free except the shadow arm's trade, which keeps its prices beside the decision's own
 * trade): the mode, whether it applied ("on"), the gate, the counts per chart, each side's reading, the cautions and
 * supports it added (or would add), the T1/T2 key levels it added (or would add), and the shadow arm.
 */
export function harmonicNavStamp({ mode, nav, sides, targets = 0, shadow = null }) {
  return {
    version: HARMONIC_NAV_VERSION, mode, applied: mode === "on",
    gate: { ...HARMONIC_PRZ_GATE, charts: HARMONIC_PRZ_CHARTS.map((c) => c.label) },
    charts: chartCounts(nav),
    long: sides.long, short: sides.short,
    cautions: { long: navCaution(sides.long), short: navCaution(sides.short) },
    supports: { long: navSupport(sides.long), short: navSupport(sides.short) },
    target_levels: targets,
    ...(shadow ? { shadow } : {})
  };
}

/** Pure: the label of the side a stance trades ("none" for a WAIT). */
export function navLabelOf(stamp, stance) {
  const side = stance === "BUY" ? "long" : stance === "SELL" ? "short" : null;
  return side ? (stamp?.[side]?.label ?? "none") : null;
}

export { TF_LABEL as HARMONIC_NAV_TF_LABEL };
