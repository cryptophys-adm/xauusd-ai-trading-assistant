// WR2 (owner 2026-12-06, relayed: "kompromikan sebagai witness dan evidencenya di fundamental"): the Macro witness and its
// evidence, read from the Decision Engine's record, for Fundamental › Macro Room and the War Room's witness board.
//
// The record decides the shape, nothing is hard-coded:
// - merged (SW1 and after): one MACRO card, its weight the sum of the two parts', its lean the weight-blended mean of the
//   counting parts, and `parts: { room: { lean, confidence, stale, at }, drivers: { lean, stale, as_of, summary } }`;
// - before: two cards, MACRO (the Macro War Room) and MACRO_DRIVERS (the DXY and US 10Y formula), each counted on its own.
// Pure: no React, no request. No price: the drivers' summary is percent and basis points.
import { DEFAULT_LEAN_BAND, isCounting, witnessStatus } from "./witnesses";

export interface MacroPart { lean: number | null; stale: boolean; when: string | null; confidence: number | null; summary: string | null; weight: number | null }
export interface MacroEvidence {
  merged: boolean;
  lean: number | null;
  weight: number | null;
  counts: boolean;
  status: string;
  room: MacroPart | null;
  drivers: MacroPart | null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x : null);

/** Pure: the Macro evidence of a decision's witnesses, or null when the record has no Macro witness at all. */
export function macroEvidence(witnesses: unknown, band = DEFAULT_LEAN_BAND): MacroEvidence | null {
  const list = (Array.isArray(witnesses) ? witnesses : []).filter((w) => w && typeof w === "object") as any[];
  const macro = list.find((w) => w.key === "MACRO") ?? null;
  const driversCard = list.find((w) => w.key === "MACRO_DRIVERS") ?? null;
  if (!macro && !driversCard) return null;
  if (macro?.parts && typeof macro.parts === "object") {
    const r = macro.parts.room ?? null, d = macro.parts.drivers ?? null;
    return {
      merged: true, lean: num(macro.lean), weight: num(macro.weight), counts: isCounting(macro, band), status: witnessStatus(macro, band),
      room: r ? { lean: num(r.lean), stale: r.stale === true, when: str(r.at), confidence: num(r.confidence), summary: str(r.summary), weight: null } : null,
      drivers: d ? { lean: num(d.lean), stale: d.stale === true, when: str(d.as_of), confidence: null, summary: str(d.summary), weight: null } : null
    };
  }
  // Before the merge: the two cards, combined here the way the merged card is (weight-blended over the counting parts).
  const part = (w: any): MacroPart | null => (w ? { lean: num(w.lean), stale: w.stale === true || witnessStatus(w, band) === "stale", when: str(w.at), confidence: num(w.confidence), summary: str(w.summary), weight: num(w.weight) } : null);
  const parts = [macro, driversCard].filter(Boolean) as any[];
  const counting = parts.filter((w) => isCounting(w, band));
  const wt = counting.reduce((t, w) => t + w.weight, 0);
  return {
    merged: false,
    lean: wt > 0 ? counting.reduce((t, w) => t + w.weight * w.lean, 0) / wt : null,
    weight: parts.reduce((t, w) => t + (num(w.weight) ?? 0), 0) || null,
    counts: counting.length > 0,
    status: counting.length ? "counts" : witnessStatus(parts[0], band),
    room: part(macro), drivers: part(driversCard)
  };
}
