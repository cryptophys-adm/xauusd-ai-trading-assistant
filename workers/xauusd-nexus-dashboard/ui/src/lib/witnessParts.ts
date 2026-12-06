// N3 (owner 2026-12-06: "karena technical dan fundamental digabung jadi breakdownnya harus ditampilkan di panel baru
// fundamental > analysis dan technical > analysis"): the two composite witness cards of SW2 and their parts, read for
// Fundamental › Analysis and Technical › Analysis.
//
// The shape mirrors src/witness-parts.d.mts of #882 (mHVSq, SW2) until that PR merges; then this file imports it. The
// UI never invents a field: it reads `lean`, `side`, `weight`, `share`, `status`, `counts`, `at`, `reason`, `tf`,
// `tf_leans` and `refs`, and renders whatever parts the record has. Price-free: refs name an id or a bar time.
// Pure: no React, no request.
import { arr, num, obj, str } from "./intel";

export type WitnessPartStatus = "fresh" | "stale" | "absent" | "context" | "voted_elsewhere";
export type WitnessTf = "1m" | "5m" | "15m" | "1H" | "4H" | "1D";
export type WitnessRefView = "zones" | "structure" | "liquidity" | "amd" | "orb" | "patterns" | "harmonics";
export interface WitnessRef {
  view: WitnessRefView; tf?: WitnessTf; id?: string; event?: string; bar_time?: string; sweep_time?: string; phase?: string;
  session?: string; date?: string; status?: string; stage?: string; role?: string; lean?: number; excluded_by?: string;
}
export interface WitnessPart {
  lean: number | null; side: "BULLISH" | "BEARISH" | "NEUTRAL"; weight: number; share: number; status: WitnessPartStatus;
  counts: boolean; at: string | null; reason: string; tf: WitnessTf[]; tf_leans?: Partial<Record<WitnessTf, number>>;
  refs: WitnessRef[]; key: string; voted_elsewhere?: string;
}
export interface CompositeCard {
  key: "MACRO" | "TECHNICAL"; label: string; role: string; weight: number; available: boolean; stale: boolean;
  lean: number | null; side: "BULLISH" | "BEARISH" | "NEUTRAL"; counts: boolean; summary: string | null; at: string | null;
  parts: Record<string, WitnessPart>;
}
export interface DecisionParts { decision_key: string; bar_close: string; witness_rule: string; macro: CompositeCard | null; technical: CompositeCard | null }

/** The viewer-safe read of the latest decision's two cards (#882, SW2). Until it merges the route answers 404. */
export const DECISION_PARTS_READ = { path: "/api/decision/parts", everyMs: 60_000 } as const;

export const TECHNICAL_ORDER = ["trend_tf", "zones", "regime", "session", "structure", "liquidity", "amd", "patterns", "harmonics"] as const;
export const MACRO_ORDER = ["drivers", "calendar", "news", "room"] as const;
export const PART_NAME: Record<string, string> = {
  trend_tf: "Trend by timeframe", zones: "Zones and key levels", regime: "Regime", session: "Session (ORB)", structure: "Market structure",
  liquidity: "Liquidity", amd: "AMD cycle", patterns: "Chart patterns", harmonics: "Harmonics",
  drivers: "Drivers: DXY and US 10Y", calendar: "Economic calendar", news: "News", room: "Macro War Room"
};
/** Where each part's own page is (its breakdown link). */
export const PART_PAGE: Record<string, { href: string; label: string }> = {
  zones: { href: "/#/zones", label: "Supply & Demand" }, structure: { href: "/#/structure", label: "Market Structure" },
  liquidity: { href: "/#/liquidity", label: "Liquidity" }, amd: { href: "/#/amd", label: "AMD Cycle" }, session: { href: "/#/orb", label: "Opening Range (ORB)" },
  patterns: { href: "/#/patterns", label: "Chart Patterns" }, harmonics: { href: "/#/harmonics", label: "Harmonics" },
  news: { href: "/#/news", label: "Fundamental › News" }, room: { href: "/#/correlations", label: "Macro Room" }, calendar: { href: "/#/calendar", label: "Economic Calendar" }
};
/** A part that does not count, in words (the row and the chart legend say why it is dimmed). */
export const STATUS_WORD: Record<WitnessPartStatus, string> = {
  fresh: "counts", stale: "stale, left out", absent: "no reading", context: "context, not counted", voted_elsewhere: "voted via Strategy agents"
};
const STATUSES: WitnessPartStatus[] = ["fresh", "stale", "absent", "context", "voted_elsewhere"];
const SIDES = ["BULLISH", "BEARISH", "NEUTRAL"] as const;
const TFS: WitnessTf[] = ["1m", "5m", "15m", "1H", "4H", "1D"];

/** The chart key of a record timeframe (the views' keys: "1", "5", "15", "60", "240", "D"). */
export const TF_KEY: Record<WitnessTf, "1" | "5" | "15" | "60" | "240" | "D"> = { "1m": "1", "5m": "5", "15m": "15", "1H": "60", "4H": "240", "1D": "D" };
export const CHART_TFS: WitnessTf[] = ["15m", "1H", "4H", "1D"];

/** Pure: one part, null-safe; a part that says it counts but is not fresh never counts. */
export function partOf(key: string, p: unknown): (WitnessPart & { name: string; partKey: string }) | null {
  const o = obj(p);
  if (!o) return null;
  const status: WitnessPartStatus = STATUSES.includes(o.status) ? o.status : num(o.lean) ? "fresh" : "absent";
  const lean = num(o.lean) ? o.lean : null;
  return {
    partKey: key, name: PART_NAME[key] ?? key.replace(/_/g, " "),
    lean, side: SIDES.includes(o.side) ? o.side : lean == null || Math.abs(lean) < 0.15 ? "NEUTRAL" : lean > 0 ? "BULLISH" : "BEARISH",
    weight: num(o.weight) ? o.weight : 0, share: num(o.share) ? o.share : 0, status, counts: o.counts === true && status === "fresh",
    at: str(o.at), reason: str(o.reason) ?? "", tf: arr(o.tf).filter((t): t is WitnessTf => TFS.includes(t)),
    tf_leans: obj(o.tf_leans) ?? undefined, refs: arr(o.refs).filter((r) => obj(r) && typeof r.view === "string") as WitnessRef[],
    key: str(o.key) ?? key, voted_elsewhere: str(o.voted_elsewhere) ?? undefined
  };
}
export type PartRow = NonNullable<ReturnType<typeof partOf>>;

/** Pure: a card's parts in the page's order (the known ones first, any new part after, under its own key). */
export function partRows(card: unknown, order: readonly string[]): PartRow[] {
  const parts = obj(obj(card)?.parts);
  if (!parts) return [];
  const keys = [...order.filter((k) => k in parts), ...Object.keys(parts).filter((k) => !order.includes(k))];
  return keys.map((k) => partOf(k, parts[k])).filter((p): p is PartRow => p != null);
}

/** Pure: the body of GET /api/decision/parts, or null when it is not that body (a 404, an older Worker). */
export function decisionPartsOf(body: unknown): DecisionParts | null {
  const o = obj(body);
  if (!o || (!obj(o.macro) && !obj(o.technical))) return null;
  return { decision_key: str(o.decision_key) ?? "", bar_close: str(o.bar_close) ?? "", witness_rule: str(o.witness_rule) ?? "", macro: obj(o.macro) as any, technical: obj(o.technical) as any };
}

/** Pure: the parts drawn on a chart: those whose `tf` includes it, or that blend it (`tf_leans`). */
export const partsOnTf = (rows: PartRow[], tf: WitnessTf): PartRow[] => rows.filter((r) => r.tf.includes(tf) || (r.tf_leans && num(r.tf_leans[tf])));
/** Pure: a part's refs on a chart (a ref without tf belongs to every tf the part reads). */
export const refsOnTf = (row: PartRow, tf: WitnessTf): WitnessRef[] => row.refs.filter((r) => (r.tf ? r.tf === tf : row.tf.includes(tf)));

// ---------------------------------------------------------------- joins to the existing views

const tokens = (id: unknown): string[] => String(id ?? "").toLowerCase().split(/[:/]/).filter(Boolean);

/**
 * Pure: the chart-patterns view items a ref names. The view's `id` is the pattern's kind ("double_bottom"); the record's
 * id is that kind, or "pattern:<tf>:<kind>:<n>". Matched on the chart's tf and the kind; [] when the view has none.
 */
export function patternsForRef(view: unknown, ref: WitnessRef): any[] {
  const key = ref.tf ? TF_KEY[ref.tf] : null;
  const t = tokens(ref.id);
  return arr(obj(view)?.patterns).filter((p) => obj(p) && (key == null || String(p.tf) === key) && typeof p.id === "string" && (t.includes(p.id.toLowerCase()) || ref.id === p.id));
}

/**
 * Pure: the harmonics view patterns a ref names: on its chart, of the kind its id names ("<tf>:gartley" or
 * "harmonic:<tf>:gartley:<n>"), preferring the one at the ref's stage.
 */
export function harmonicsForRef(view: unknown, ref: WitnessRef): any[] {
  const key = ref.tf ? TF_KEY[ref.tf] : null;
  if (key == null) return [];
  const t = tokens(ref.id);
  const list = arr(obj(obj(obj(view)?.charts)?.[key])?.patterns).filter((p) => obj(p) && typeof p.pattern === "string" && t.includes(p.pattern.toLowerCase()));
  const atStage = list.filter((p) => ref.stage && p.state === ref.stage);
  return atStage.length ? atStage : list;
}

/**
 * The engine's zone id (src/technical-exclusions.mjs zoneId, #882): FNV-1a over "<low>|<high>" of the Key Level Agent's
 * zone as the strategy memo serves it (GET /api/conclusion/global → global.strategy.key_levels.zones), the edges as the
 * raw JSON numbers, never rounded or rescaled here.
 */
export function zoneId(z: { low: number; high: number }): string {
  const s = `${z.low}|${z.high}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `z${h.toString(16).padStart(8, "0")}`;
}
/** Pure: the Key Level Agent's zone a zones ref names (by the engine's id), or null. */
export function zoneForRef(zones: unknown, ref: WitnessRef): { low: number; high: number; role?: string } | null {
  if (!ref.id) return null;
  return (arr(zones).find((z) => obj(z) && num(z.low) && num(z.high) && zoneId(z) === ref.id) as any) ?? null;
}

// ---------------------------------------------------------------- how a pattern or a harmonic is drawn

/** Harmonic stages: "fit" (D formed in the PRZ, or the reversal confirmed) solid; "forming" dashed; dead not drawn. */
export const HARMONIC_FIT_STAGES = ["D_IN_PRZ", "REVERSAL_CONFIRMED"];
export const HARMONIC_FORMING_STAGES = ["FORMING_XABC", "PRZ_PROJECTED"];
export const HARMONIC_DEAD_STAGES = ["INVALIDATED", "EXPIRED"];
export type DrawStyle = "fit" | "forming" | "none";
export function harmonicStyle(p: unknown): DrawStyle {
  const s = String(obj(p)?.state ?? "");
  return HARMONIC_FIT_STAGES.includes(s) ? "fit" : HARMONIC_DEAD_STAGES.includes(s) || !s ? "none" : "forming";
}
/** Chart patterns: confirmed (broken out) solid; forming dashed; busted, invalidated or expired not drawn. */
export function patternStyle(p: unknown): DrawStyle {
  const s = String(obj(p)?.status ?? "");
  return s === "confirmed" ? "fit" : s === "forming" ? "forming" : "none";
}
/** A stage in words: "D in PRZ". */
export const stageWord = (s: unknown): string => String(s ?? "").toLowerCase().replace(/_/g, " ").replace(/\bprz\b/g, "PRZ").replace(/\bxabc\b/g, "XABC").replace(/^./, (c) => c.toUpperCase());

// ---------------------------------------------------------------- trend_tf's band

export type Bar = { time: number; open: number; high: number; low: number; close: number };
/**
 * Pure: trend_tf's reading drawn on a chart: the 20-bar mean of the closes and the band at ±2 ATR(14) around it, from the
 * chart's own bars (the last value, a flat band over the last 20 bars). Null with fewer than 21 bars.
 */
export function trendBand(bars: Bar[], n = 20, atrN = 14, k = 2): { from: number; mean: number; upper: number; lower: number } | null {
  if (bars.length < Math.max(n, atrN) + 1) return null;
  const last = bars.slice(-n);
  const mean = last.reduce((s, b) => s + b.close, 0) / n;
  let tr = 0;
  for (let i = bars.length - atrN; i < bars.length; i++) {
    const b = bars[i], pc = bars[i - 1].close;
    tr += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  const atr = tr / atrN;
  return { from: last[0].time, mean, upper: mean + k * atr, lower: mean - k * atr };
}

/** "+38" from 0.38; "—" when there is none. */
export const signed100 = (x: number | null | undefined): string => (num(x) ? `${Math.round(x * 100) > 0 ? "+" : ""}${Math.round(x * 100)}` : "—");
