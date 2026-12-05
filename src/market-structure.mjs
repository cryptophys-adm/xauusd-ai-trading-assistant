// Swing structure per timeframe (owner 2026-11-12: "ya kerjakan semua nomor jika memang lebih baik"; the
// strip "H4 LH/LL · H1 LH/LL · 15m HH/HL" beside the Decision Engine's decision). Display only: it is
// neither a witness nor a guardrail, the council does not read it. The labels of the last two confirmed swing highs and
// lows; MS2 adds each chart's latest SMC structure event and its protected swing level (public: src/public-analysis.mjs) (src/chart-patterns.mjs zigzag, the same turns
// the Projection Agent reads).
import { normBars, zigzag } from "./chart-patterns.mjs";
import { SMC_TOOLKIT, analyzeBars, smcBars } from "./smc-structure.mjs";

export const STRUCTURE_LABELS = Object.freeze({ "HH/HL": "up", "LH/LL": "down", "HH/LL": "expanding", "LH/HL": "contracting" });

/**
 * Pure: the swing structure of closed bars (oldest first): the last two confirmed swing highs compared
 * (HH or LH) and the last two confirmed swing lows (HL or LL), from 2-bar fractals. { label, trend } or
 * null when fewer than two confirmed highs and two confirmed lows exist.
 */
export function swingStructure(bars) {
  const turns = zigzag(normBars(bars)).filter((t) => !t.prov);
  const highs = turns.filter((t) => t.t === "H").slice(-2), lows = turns.filter((t) => t.t === "L").slice(-2);
  if (highs.length < 2 || lows.length < 2) return null;
  const label = `${highs[1].p > highs[0].p ? "HH" : "LH"}/${lows[1].p > lows[0].p ? "HL" : "LL"}`;
  return { label, trend: STRUCTURE_LABELS[label] };
}

/**
 * MS2 (owner 2026-12-04 via the orchestrator: "kenapa tidak ada market structure di key level ?"): the latest SMC
 * structure event of closed bars (src/smc-structure.mjs, the Structure view's own SMC_TOOLKIT profile), or null:
 * { kind: "BOS" | "CHoCH" (a CHoCH+ is a CHoCH), dir: "up" | "down", tier: "swing" | "internal", bars_ago (closed bars
 * since the breaking bar's close, 0 for the last), protected_level (the leg's protected swing: an up break's lowest low,
 * a down break's highest high, from the broken pivot to the break; 2 decimals, only when positive), level (SM1: the
 * broken pivot's price, 2 decimals, only when positive), pivot_time (SM2: the broken pivot's bar close, ISO) }.
 */
export function latestStructureEvent(bars, { now = Infinity } = {}) {
  return structureRead(bars, { now }).event;
}

/**
 * Pure: one SMC pass over closed bars (the Structure view's SMC_TOOLKIT profile): { event (latestStructureEvent's),
 * range }. SM1 (owner 2026-12-04: "Area to watch premium/discount"): `range` is the chart's dealing range, the swing
 * tier's trailing leg (src/smc-structure.mjs premiumDiscount under the Toolkit, as the Structure view draws it):
 * { high, low, mid (the equilibrium), location ("premium" | "equilibrium" | "discount": the last close, the view's own
 * equilibrium band) }, or null. Its prices stay server-side: the public analysis publishes only the locations.
 */
export function structureRead(bars, { now = Infinity } = {}) {
  const b = smcBars(bars, { now, maxBars: SMC_TOOLKIT.analyzeBars });
  const a = analyzeBars(b, { opts: SMC_TOOLKIT });
  const r = a.range;
  const range = r && [r.swing_high, r.swing_low, r.mid].every(Number.isFinite) && r.swing_high > r.swing_low && ["premium", "equilibrium", "discount"].includes(r.location)
    ? { high: r.swing_high, low: r.swing_low, mid: r.mid, location: r.location } : null;
  // SM2: the last BOS's direction (the swing tier's, else any tier's): an up break makes the range's low the strong
  // extreme (it caused the break) and its high the weak one; a down break the reverse.
  if (range) {
    const bos = [...a.structure].reverse().filter((e) => !String(e.kind).startsWith("CHoCH") && (e.direction === 1 || e.direction === -1));
    const last = bos.find((e) => e.tier === "swing") ?? bos[0];
    range.last_bos = last ? (last.direction > 0 ? "up" : "down") : null;
  }
  const ev = a.structure.at(-1);
  if (!ev || !(ev.direction === 1 || ev.direction === -1) || !Number.isInteger(ev.break_idx) || !Number.isInteger(ev.pivot_idx)) return { event: null, range };
  const leg = b.slice(ev.pivot_idx, ev.break_idx + 1);
  const swing = leg.length ? (ev.direction > 0 ? Math.min(...leg.map((x) => x.l)) : Math.max(...leg.map((x) => x.h))) : NaN;
  const level = Number.isFinite(swing) && swing > 0 ? Math.round(swing * 100) / 100 : null;
  return {
    event: {
      kind: String(ev.kind).startsWith("CHoCH") ? "CHoCH" : "BOS", dir: ev.direction > 0 ? "up" : "down", tier: ev.tier === "swing" ? "swing" : "internal",
      bars_ago: b.length - 1 - ev.break_idx, ...(level != null ? { protected_level: level } : {}),
      // SM1: the broken pivot's price (where the BOS / CHoCH line sits), for CTA's card marker.
      ...(Number.isFinite(ev.price) && ev.price > 0 ? { level: Math.round(ev.price * 100) / 100 } : {}),
      // SM2: the broken pivot's bar (its close time, ISO), so the line is drawn from the pivot to the break.
      ...(Number.isFinite(b[ev.pivot_idx]?.t) ? { pivot_time: new Date(b[ev.pivot_idx].t).toISOString() } : {})
    },
    range
  };
}
/** Pure: a timeframe's swing structure with its latest SMC event (`event`) when it has one; null when neither is known. */
function withEvent(bars, now, events) {
  const base = swingStructure(bars);
  if (!events) return base;
  let event = null;
  try { event = latestStructureEvent(bars, { now }); } catch { event = null; }
  if (!event) return base;
  return { ...(base ?? { label: null, trend: null }), event };
}

/**
 * Pure, SM1: each chart's dealing range (structureRead's `range`, null when unknown) of the given closed bars:
 * { d1, h4, h1, m15 }. The caller passes the set's full series (KEY_LEVEL_SET_RULES.bars), the bars its zones come from:
 * the Toolkit's swing leg needs more bars than the engine's 60.
 */
export function dealingRanges({ d1Bars = [], h4Bars = [], h1Bars = [], m15Bars = [], now = Infinity } = {}) {
  const one = (bars) => { try { return structureRead(bars, { now }).range; } catch { return null; } };
  return { d1: one(d1Bars), h4: one(h4Bars), h1: one(h1Bars), m15: one(m15Bars) };
}

/**
 * Pure: the structure of the engine's 4H, 1H and 15m bars ({ h4, h1, m15 }, each null when unknown), and the daily's
 * (d1) when `d1Bars` is given. MS2: with `events`, each carries its latest SMC event (closed bars by `now`) when it has
 * one. The decision record's strip calls it without either (its record as before); the public analysis with both
 * (src/strategy-engine.mjs readStrategyWithCharts).
 */
export function marketStructure({ d1Bars = undefined, h4Bars = [], h1Bars = [], m15Bars = [], now = Infinity, events = false } = {}) {
  return { h4: withEvent(h4Bars, now, events), h1: withEvent(h1Bars, now, events), m15: withEvent(m15Bars, now, events), ...(d1Bars !== undefined ? { d1: withEvent(d1Bars, now, events) } : {}) };
}
