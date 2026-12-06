// WR2 (owner 2026-12-06, relayed: "kompromikan sebagai witness dan evidencenya di fundamental"): the Macro witness and its
// evidence, read from the Decision Engine's record, for Fundamental › Macro Room and the War Room's witness board.
//
// The record decides the shape, nothing is hard-coded; the panel shows whatever parts the record has:
// - SW2 (owner "B", no macro dualism): one MACRO card whose `parts` each carry lean, side, weight, share, status, counts,
//   at and reason; drivers, calendar and news vote, room is the narrative (status "context", counts false);
// - SW1b (#880): one MACRO card with `parts: { room: { lean, confidence, stale, at }, drivers: { lean, stale, as_of,
//   summary } }`, both counting unless stale;
// - before: two cards, MACRO (the Macro War Room) and MACRO_DRIVERS (the DXY and US 10Y formula), each counted on its own.
// Pure: no React, no request. No price: the parts' reasons are words, percent and basis points.
import { DEFAULT_LEAN_BAND, isCounting, witnessStatus } from "./witnesses";

export type MacroPartStatus = "fresh" | "stale" | "absent" | "context" | "voted_elsewhere";
export interface MacroPart {
  key: string;
  name: string;
  lean: number | null;
  status: MacroPartStatus;
  /** Whether it votes in the quorum (read from the record; a stale or absent part never does). */
  counts: boolean;
  stale: boolean;
  when: string | null;
  confidence: number | null;
  summary: string | null;
  weight: number | null;
  share: number | null;
}
export interface MacroEvidence {
  merged: boolean;
  lean: number | null;
  weight: number | null;
  counts: boolean;
  status: string;
  /** Every part the record has: the voting parts first (drivers, calendar, news, then any other), then the context ones. */
  parts: MacroPart[];
  room: MacroPart | null;
  drivers: MacroPart | null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x : null);

export const MACRO_PART_NAMES: Record<string, string> = { drivers: "Drivers: DXY and US 10Y", calendar: "Economic calendar", news: "News", room: "Macro War Room" };
const ORDER = ["drivers", "calendar", "news", "room"];
const STATUSES: MacroPartStatus[] = ["fresh", "stale", "absent", "context", "voted_elsewhere"];

/** Pure: one part of a merged card, in either record shape (SW2's status and counts, or SW1b's stale flag). */
export function macroPart(key: string, p: any): MacroPart | null {
  if (!p || typeof p !== "object") return null;
  const lean = num(p.lean);
  const status: MacroPartStatus = STATUSES.includes(p.status) ? p.status : p.stale === true ? "stale" : lean == null ? "absent" : "fresh";
  const counts = typeof p.counts === "boolean" ? p.counts && status === "fresh" : status === "fresh";
  return {
    key, name: MACRO_PART_NAMES[key] ?? key.replace(/_/g, " "), lean, status, counts, stale: status === "stale",
    when: str(p.at) ?? str(p.as_of), confidence: num(p.confidence), summary: str(p.reason) ?? str(p.summary), weight: num(p.weight), share: num(p.share)
  };
}

const ordered = (parts: MacroPart[]) => {
  const rank = (p: MacroPart) => (p.status === "context" ? 100 : 0) + (ORDER.includes(p.key) ? ORDER.indexOf(p.key) : ORDER.length);
  return [...parts].sort((a, b) => rank(a) - rank(b));
};

/** Pure: the Macro evidence of a decision's witnesses, or null when the record has no Macro witness at all. */
export function macroEvidence(witnesses: unknown, band = DEFAULT_LEAN_BAND): MacroEvidence | null {
  const list = (Array.isArray(witnesses) ? witnesses : []).filter((w) => w && typeof w === "object") as any[];
  const macro = list.find((w) => w.key === "MACRO") ?? null;
  const driversCard = list.find((w) => w.key === "MACRO_DRIVERS") ?? null;
  if (!macro && !driversCard) return null;
  if (macro?.parts && typeof macro.parts === "object") {
    const parts = ordered(Object.entries(macro.parts).map(([k, p]) => macroPart(k, p)).filter(Boolean) as MacroPart[]);
    return {
      merged: true, lean: num(macro.lean), weight: num(macro.weight), counts: isCounting(macro, band), status: witnessStatus(macro, band), parts,
      room: parts.find((p) => p.key === "room") ?? null, drivers: parts.find((p) => p.key === "drivers") ?? null
    };
  }
  // Before the merge: the two cards, combined here the way the merged card is (weight-blended over the counting parts).
  const part = (key: string, w: any): MacroPart | null => {
    if (!w) return null;
    const stale = w.stale === true || witnessStatus(w, band) === "stale";
    return { key, name: MACRO_PART_NAMES[key], lean: num(w.lean), status: stale ? "stale" : num(w.lean) == null ? "absent" : "fresh", counts: isCounting(w, band), stale, when: str(w.at), confidence: num(w.confidence), summary: str(w.summary), weight: num(w.weight), share: null };
  };
  const cards = [macro, driversCard].filter(Boolean) as any[];
  const counting = cards.filter((w) => isCounting(w, band));
  const wt = counting.reduce((t, w) => t + w.weight, 0);
  const room = part("room", macro), drivers = part("drivers", driversCard);
  return {
    merged: false,
    lean: wt > 0 ? counting.reduce((t, w) => t + w.weight * w.lean, 0) / wt : null,
    weight: cards.reduce((t, w) => t + (num(w.weight) ?? 0), 0) || null,
    counts: counting.length > 0,
    status: counting.length ? "counts" : witnessStatus(cards[0], band),
    parts: ordered([drivers, room].filter(Boolean) as MacroPart[]), room, drivers
  };
}
