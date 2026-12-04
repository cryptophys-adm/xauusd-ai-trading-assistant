// PR-H5 (owner 2026-12-04: "jadikan harmonic 1m PRZ sebagai inputan council untuk menentukan entry key level dan TP,
// termasuk reversal"): the 1m harmonic PRZ as a council input, behind its own switch HARMONIC_1M_PRZ_MODE (off | record
// | on), separate from HARMONIC_PRZ_LEVEL_MODE and HARMONIC_NAV_MODE (which read 1H, 4H and daily only and keep doing so).
//
// Source: the feed's closed 1m bars (KV market-data:v2:series:OANDA:XAUUSD|1m, the series the Harmonics page's 1m chart
// reads), the newest HARMONIC_1M_VIEW_BARS (240, the Harmonics page's 1m window, HARMONIC_FAST_BARS["1"] of its view module),
// through the unchanged detector (detectHarmonicPatterns). Fail closed: a chart whose status is not "ok", or whose newest
// closed bar is older than HARMONIC_1M_STALE_MS, gives nothing.
//
// Gate (HARMONIC_1M_GATE, the HARMONIC_PRZ_GATE numbers on the 1m chart's own ATR): geometry_score >= 0.70,
// prz.disjoint_projections === false, prz.prz_width_atr <= 1.2 (the detector's width is in the ATR of the bars it reads,
// here the 1m ATR). INVALIDATED and EXPIRED never count.
//
// Freshness (HARMONIC_1M_FRESH_BARS = 15): a pattern whose D has formed (D_IN_PRZ, REVERSAL_CONFIRMED) counts only while
// D is at most 15 closed 1m bars older than the newest closed bar. 15 is one 15m decision period: a D older than that was
// already in front of the previous decision, and the detector's own expiry on 1m (scale_k x 20, 40 to 100 bars) is far
// too long for a 1m reaction to still be the one the pattern describes. PRZ_PROJECTED has no D and is kept while live (it
// can only caution a side, never add a level).
//
// What "on" does (record computes it all and applies none of it):
//   entry key level  D_IN_PRZ or REVERSAL_CONFIRMED (not yet at T2), fresh, gated, with microstructure on the pattern's side
//                    (harmonic-prz-levels microConfirmation, the same three readings): its PRZ low, mid and high join the
//                    Key Level Agent's raw levels (kind "harmonic", projection family) at HARMONIC_PRZ_WEIGHT x the 1m
//                    timeframe weight HARMONIC_1M_TF_WEIGHT (0.5). Unconfirmed, it adds no level (a zone is
//                    direction-blind: the same blind-reversal reason as PR-RFC2b). At most HARMONIC_1M_PER_CHART patterns.
//   TP               REVERSAL_CONFIRMED, fresh, gated, not at T2: T1 (until reached) and T2 (src/harmonic-targets.mjs)
//                    join the raw levels on the same path, so they may become a plan's target candidates. No stop moves.
//   council          per side, as the PR-H2 navigator reads it: one support line for a side with a fresh confirmed 1m
//                    reversal in its direction, one caution for a side with a live 1m PRZ against it ahead nearer than the
//                    R it needs. Informs, never blocks: no check is added or changed.
// No sizing or risk rule changes; Omega, the EA signal and the executor are untouched. The stamp decision.harmonic_1m is
// price-free (words, counts, scores, R and ATR multiples) except its shadow arm's trade, which keeps its prices beside the
// decision's own trade for the ledger step, as the PR-H2 navigator's stamp does.
import { detectHarmonicPatterns, isDeadHarmonicState } from "./harmonic-patterns.mjs";
import { harmonicTargets } from "./harmonic-targets.mjs";
import { HARMONIC_PRZ_GATE, HARMONIC_PRZ_WEIGHT, harmonicPrzGateFailures, microConfirmation } from "./harmonic-prz-levels.mjs";
import { zoneNeed } from "./zone-types.mjs";

export const HARMONIC_1M_VERSION = "cryptophys.harmonic-1m-prz.v1";
export const HARMONIC_1M_MODES = Object.freeze(["off", "record", "on"]);
/** The 1m chart's window: the Harmonics page's 1m window (its view's HARMONIC_FAST_BARS["1"]; test H5-1 pins the two equal). */
export const HARMONIC_1M_VIEW_BARS = 240;
/** The gate, every condition required: HARMONIC_PRZ_GATE's numbers, on the 1m chart's own ATR. */
export const HARMONIC_1M_GATE = Object.freeze({ geometry_min: HARMONIC_PRZ_GATE.geometry_min, disjoint_projections: HARMONIC_PRZ_GATE.disjoint_projections, prz_width_atr_max: HARMONIC_PRZ_GATE.prz_width_atr_max });
/** A pattern with D counts while D is at most this many closed 1m bars older than the newest one (one 15m decision period). */
export const HARMONIC_1M_FRESH_BARS = 15;
/** The chart fails closed when its newest closed 1m bar is older than this. */
export const HARMONIC_1M_STALE_MS = 5 * 60_000;
/** The 1m timeframe weight: one step (0.5) under the Key Level Agent's 15m weight of 1 (15m 1, 1H 1.5, 4H 2, daily 2.5). */
export const HARMONIC_1M_TF_WEIGHT = 0.5;
/** A 1m level's weight: the projection family floor (HARMONIC_PRZ_WEIGHT, 0.6) x the 1m timeframe weight. */
export const HARMONIC_1M_LEVEL_WEIGHT = Math.round(HARMONIC_PRZ_WEIGHT * HARMONIC_1M_TF_WEIGHT * 100) / 100;
/** At most this many patterns add entry levels, and this many add targets (the detector's order: live first, geometry). */
export const HARMONIC_1M_PER_CHART = 2;
/** At most this many gated live patterns are kept in the inputs. */
export const HARMONIC_1M_KEEP = 6;
/** The Key Level Agent's chart key for the 1m levels. */
export const HARMONIC_1M_TF = "1";
const REACTION_STATES = Object.freeze(["D_IN_PRZ", "REVERSAL_CONFIRMED"]);

/** HARMONIC_1M_PRZ_MODE: "off" (the code default) | "record" | "on"; anything else is "off". The one reader of the switch. */
export function harmonic1mPrzMode(env) {
  const v = String(env?.HARMONIC_1M_PRZ_MODE ?? "off").trim().toLowerCase();
  return HARMONIC_1M_MODES.includes(v) ? v : "off";
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => (finite(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => (finite(x) ? Math.round(x * 10000) / 10000 : null);
const closeMs = (b) => {
  if (typeof b?.close_time === "number") return b.close_time;
  const c = Date.parse(String(b?.close_time ?? ""));
  if (Number.isFinite(c)) return c;
  const o = Date.parse(String(b?.open_time ?? ""));
  return Number.isFinite(o) ? o + 60_000 : NaN;
};
const sideWord = (dir) => (dir > 0 ? "bullish" : "bearish");

/**
 * Pure: how the scan treats one detected pattern, given the index of the newest closed bar in the window: "rejected" (no
 * direction, or the gate fails), "removed" (INVALIDATED, EXPIRED), "stale" (D formed more than HARMONIC_1M_FRESH_BARS
 * bars ago, or a D state without D) or "keep".
 */
export function harmonic1mClassify(p, lastIdx) {
  const dir = p?.direction === 1 || p?.direction === -1 ? p.direction : 0;
  if (!dir || harmonicPrzGateFailures(p).length) return "rejected";
  if (isDeadHarmonicState(p.state)) return "removed";
  if (REACTION_STATES.includes(p.state)) {
    const dIdx = p?.points?.d_idx;
    const age = Number.isInteger(dIdx) && Number.isInteger(lastIdx) ? lastIdx - dIdx : null;
    if (!(age != null && age >= 0 && age <= HARMONIC_1M_FRESH_BARS)) return "stale";
  }
  return "keep";
}

/**
 * Pure: the 1m scan of the feed's closed 1m candles ({ open_time, close_time, open, high, low, close }): the newest
 * HARMONIC_1M_VIEW_BARS bars closed at or before `now`, through the detector. Keeps the gated live patterns (fresh when
 * D has formed), at most HARMONIC_1M_KEEP, each with its PRZ, invalidation level and T1/T2 (the feed's scale; this lives
 * in the decision's inputs as the bars do, never in the stamp). Fails closed: status "stale" when the newest bar is older
 * than HARMONIC_1M_STALE_MS, the detector's status otherwise; no patterns unless "ok".
 * { status, atr, newest_age_s, counts, patterns }.
 */
export function harmonic1mScan(candles = [], { now = Date.now() } = {}) {
  const bars = (Array.isArray(candles) ? candles : [])
    .filter((x) => finite(x?.close) && x.close > 0 && Number.isFinite(closeMs(x)) && closeMs(x) <= now)
    .sort((a, b) => closeMs(a) - closeMs(b))
    .slice(-HARMONIC_1M_VIEW_BARS);
  const counts = { scanned: 0, rejected: 0, removed: 0, stale: 0, kept: 0 };
  const newest = bars.length ? closeMs(bars.at(-1)) : NaN;
  const newestAge = Number.isFinite(newest) ? Math.max(0, Math.round((now - newest) / 1000)) : null;
  if (!bars.length || !(now - newest <= HARMONIC_1M_STALE_MS)) return { status: bars.length ? "stale" : "no_data", atr: null, newest_age_s: newestAge, counts, patterns: [] };
  let det;
  try { det = detectHarmonicPatterns(bars, { timeframe: "1m" }); } catch { det = { status: "failed", patterns: [] }; }
  if (det?.status !== "ok") return { status: det?.status ?? "failed", atr: null, newest_age_s: newestAge, counts, patterns: [] };
  const last = bars.length - 1;
  const patterns = [];
  for (const p of det.patterns ?? []) {
    counts.scanned += 1;
    const verdict = harmonic1mClassify(p, last);
    if (verdict !== "keep") { counts[verdict] += 1; continue; }
    if (patterns.length >= HARMONIC_1M_KEEP) continue;
    const dir = p.direction;
    const dIdx = p?.points?.d_idx;
    const dAge = Number.isInteger(dIdx) ? last - dIdx : null;
    const t = harmonicTargets(p, bars);
    counts.kept += 1;
    patterns.push({
      pattern: p.pattern, name: p.name, direction: dir, state: p.state, scale_k: p.scale_k,
      geometry_score: p.geometry_score, distance_to_prz_atr: p.distance_to_prz_atr ?? null, d_age_bars: dAge,
      prz_low: p.prz?.prz_low ?? null, prz_mid: p.prz?.prz_mid ?? null, prz_high: p.prz?.prz_high ?? null,
      prz_width_atr: p.prz?.prz_width_atr ?? null,
      invalidation_level: r4(p.invalidation?.level),
      t1: t.t1, t2: t.t2, progress: t.progress
    });
  }
  return { status: "ok", atr: det.atr ?? null, newest_age_s: newestAge, counts, patterns };
}

/**
 * The decision inputs' `harmonic1m` ({ mode, at, chart, micro }), or null while HARMONIC_1M_PRZ_MODE is "off" (nothing
 * read or computed, the inputs as before). `micro`: the PR-RFC2b microstructure readings (harmonicMicroOf), passed in.
 */
export function harmonic1mInputs(env, { now = Date.now(), m1Bars = [], micro = null } = {}) {
  const mode = harmonic1mPrzMode(env);
  if (mode === "off") return null;
  const m = Object.fromEntries(["gmi_absorption", "lens_b_sweep", "smc_choch_plus"].map((k) => [k, [1, -1].includes(micro?.[k]) ? micro[k] : 0]));
  return { mode, at: new Date(now).toISOString(), chart: harmonic1mScan(m1Bars, { now }), micro: m };
}

/** Pure: a fresh confirmed 1m reversal that can lead a side and give targets: confirmed, not at T2, with both targets. */
export const h1mWithEligible = (p) => p?.state === "REVERSAL_CONFIRMED" && p.progress !== "t2_reached" && finite(p.t1) && finite(p.t2);
/** Pure: a 1m PRZ that can stand against a side: live and not at T2, with both edges. */
export const h1mAgainstEligible = (p) => p != null && !isDeadHarmonicState(p.state) && p.progress !== "t2_reached" && finite(p.prz_low) && finite(p.prz_high);
const okPatterns = (h) => (h?.chart?.status === "ok" && Array.isArray(h.chart.patterns) ? h.chart.patterns : []);

/**
 * Pure: the 1m plan of the inputs' `harmonic1m` (any mode but "off"): the levels "on" adds to the Key Level Agent's raw
 * levels ({ price, tf: "1", label, weight, role }, the feed's scale), role "key_level" (PRZ low, mid, high of a fresh
 * D_IN_PRZ / REVERSAL_CONFIRMED with microstructure on its side) or "target" (T1 until reached and T2 of a fresh confirmed
 * reversal), and the counts by role (held: a reaction pattern without microstructure). Fail closed: none unless the chart is "ok".
 */
export function harmonic1mPlan(h) {
  const levels = [];
  const roles = { key_level: 0, held: 0, target: 0, capped: 0 };
  let kl = 0, tg = 0;
  for (const p of okPatterns(h)) {
    const name = `${sideWord(p.direction)} ${p.name ?? p.pattern ?? "harmonic"}`;
    // A reversal that already reached T2 has played out: its PRZ is no longer an entry level (as the navigator's T2 rule).
    if (REACTION_STATES.includes(p.state) && p.progress !== "t2_reached") {
      const confirmed = microConfirmation(p.direction, h?.micro).length > 0;
      if (!confirmed) roles.held += 1;
      else if (kl < HARMONIC_1M_PER_CHART && [p.prz_low, p.prz_mid, p.prz_high].every(finite)) {
        kl += 1; roles.key_level += 1;
        for (const [k, w] of [["prz_low", "low"], ["prz_mid", "mid"], ["prz_high", "high"]]) levels.push({ price: p[k], tf: HARMONIC_1M_TF, label: `harmonic ${name} PRZ ${w}`, weight: HARMONIC_1M_LEVEL_WEIGHT, role: "key_level" });
      } else roles.capped += 1;
    }
    if (h1mWithEligible(p)) {
      if (tg < HARMONIC_1M_PER_CHART) {
        tg += 1; roles.target += 1;
        if (p.progress === "none") levels.push({ price: p.t1, tf: HARMONIC_1M_TF, label: `harmonic ${name} T1`, weight: HARMONIC_1M_LEVEL_WEIGHT, role: "target" });
        levels.push({ price: p.t2, tf: HARMONIC_1M_TF, label: `harmonic ${name} T2`, weight: HARMONIC_1M_LEVEL_WEIGHT, role: "target" });
      } else roles.capped += 1;
    }
  }
  return { levels: levels.filter((l) => finite(l.price) && l.price > 0), roles };
}

/** Pure: the levels "on" adds (the inputs' mode must be "on"), else [] ("record" and "off" add none). */
export function harmonic1mLevels(h) {
  return h?.mode === "on" ? harmonic1mPlan(h).levels : [];
}

/**
 * Pure: one side's 1m reading on its guardrail plan (entry, stop, opposing_ahead), as the PR-H2 navigator reads it:
 * `with` a fresh confirmed 1m reversal in the side's direction (not at T2), with its T1/T2 in R of the plan; `against` a
 * live 1m PRZ of the other direction ahead of the entry (or around it) nearer than the R the side needs (the plan's
 * opposing_ahead.need_r, else zoneNeed). Price-free. A side without a valid plan, or a chart not "ok", reads "none".
 */
export function h1mSide(dir, h, plan, { atrH1 = null } = {}) {
  const none = { label: "none", with: null, against: null };
  if (!(dir === 1 || dir === -1)) return none;
  const pats = okPatterns(h);
  const entry = plan?.entry, stop = plan?.stop;
  if (!pats.length || !finite(entry) || !finite(stop) || dir * (entry - stop) <= 0) return none;
  const risk = Math.abs(entry - stop);
  const w = pats.filter((p) => p.direction === dir && h1mWithEligible(p)).sort((a, b) => (b.geometry_score ?? 0) - (a.geometry_score ?? 0))[0] ?? null;
  const withRow = w ? {
    pattern: w.pattern, name: w.name, state: w.state, progress: w.progress, geometry_score: w.geometry_score, d_age_bars: w.d_age_bars,
    t1_r: r2((dir * (w.t1 - entry)) / risk), t2_r: r2((dir * (w.t2 - entry)) / risk),
    micro: microConfirmation(dir, h?.micro)
  } : null;
  const oa = plan?.opposing_ahead;
  const needR = finite(oa?.need_r) ? oa.need_r : finite(atrH1) && atrH1 > 0 ? zoneNeed(risk, atrH1) / risk : 1;
  const against = [];
  for (const p of pats) {
    if (p.direction !== -dir || !h1mAgainstEligible(p)) continue;
    const near = dir > 0 ? p.prz_low : p.prz_high, far = dir > 0 ? p.prz_high : p.prz_low;
    if (dir * (far - entry) <= 0) continue;
    const dist = Math.max(0, dir * (near - entry));
    if (dist / risk >= needR) continue;
    against.push({ ...p, dist, distR: dist / risk });
  }
  against.sort((a, b) => a.distR - b.distR || (b.geometry_score ?? 0) - (a.geometry_score ?? 0));
  const a = against[0] ?? null;
  const againstRow = a ? {
    pattern: a.pattern, name: a.name, state: a.state, geometry_score: a.geometry_score,
    dist_r: r2(a.distR), dist_atr: finite(atrH1) && atrH1 > 0 ? r2(a.dist / atrH1) : null, need_r: r2(needR), inside: a.dist === 0
  } : null;
  const label = withRow && againstRow ? "mixed" : withRow ? "with" : againstRow ? "against" : "none";
  return { label, with: withRow, against: againstRow };
}

const STATE_WORD = { PRZ_PROJECTED: "projected", D_IN_PRZ: "active, D in the PRZ", REVERSAL_CONFIRMED: "confirmed" };

/** Pure: the `against` caution of one side (price-free), or null. */
export function h1mCaution(reading) {
  const a = reading?.against;
  if (!a) return null;
  const where = a.inside ? "around the entry" : `${a.dist_r}R ahead`;
  return `Harmonic 1m: the 1m ${a.name} reversal zone against this side (${STATE_WORD[a.state] ?? a.state}) lies ${where}, inside the ${a.need_r}R this side needs.`;
}

/** Pure: the `with` support line of one side (price-free), or null. */
export function h1mSupport(reading) {
  const w = reading?.with;
  if (!w) return null;
  const reached = w.progress === "t1_reached" ? " (T1 already reached)" : "";
  return `Harmonic 1m: a fresh confirmed 1m ${w.name} reversal with this side${reached}; T1 ${w.t1_r}R and T2 ${w.t2_r}R from the entry.`;
}

/**
 * Pure: decision.harmonic_1m (price-free except the shadow arm's trade): the mode, whether it applied, the gate and
 * freshness, the chart's status and counts, the plan's counts by role, each side's reading, the cautions and supports it
 * added ("on") or would add ("record"), and the shadow arm.
 */
export function harmonic1mStamp({ mode, h, sides, shadow = null }) {
  const plan = harmonic1mPlan(h);
  return {
    version: HARMONIC_1M_VERSION, mode, applied: mode === "on",
    gate: { ...HARMONIC_1M_GATE, fresh_bars: HARMONIC_1M_FRESH_BARS, weight: HARMONIC_1M_LEVEL_WEIGHT },
    chart: { status: h?.chart?.status ?? null, newest_age_s: h?.chart?.newest_age_s ?? null, counts: h?.chart?.counts ?? null, live: okPatterns(h).length },
    micro: h?.micro ?? null,
    roles: plan.roles,
    levels: { key_level: plan.levels.filter((l) => l.role === "key_level").length, target: plan.levels.filter((l) => l.role === "target").length },
    long: sides.long, short: sides.short,
    cautions: { long: h1mCaution(sides.long), short: h1mCaution(sides.short) },
    supports: { long: h1mSupport(sides.long), short: h1mSupport(sides.short) },
    ...(shadow ? { shadow } : {})
  };
}
