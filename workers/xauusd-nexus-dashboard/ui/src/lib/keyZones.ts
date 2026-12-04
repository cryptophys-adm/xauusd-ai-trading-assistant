/**
 * The candidate key-level zones shown beside price (owner 2026-11-11: listed by price; owner 2026-11-12: the same
 * zones on the Omega chart). One selection for the War Room panel and the Omega chart, so both show the same six.
 * The zones are the Key Level Agent's, on the feed's prices (the broker feed's MT5 bars, series id OANDA:XAUUSD), from GET /api/conclusion/global
 * → strategy.key_levels.
 */
export interface KeyZone { low: number; high: number; price?: number; role?: string; strength?: string; [k: string]: unknown }

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ref = (z: KeyZone) => (isNum(z.price) ? z.price : (z.low + z.high) / 2);

/** The `n` candidates nearest to price, highest first; [] without a price. */
export function nearestCandidates(k: any, n = 6): KeyZone[] {
  if (!k || !isNum(k.price)) return [];
  const price = k.price as number;
  return ((k.candidates ?? []) as KeyZone[])
    .filter((z) => z && isNum(z.low) && isNum(z.high))
    .slice()
    .sort((a, b) => Math.abs(ref(a) - price) - Math.abs(ref(b) - price))
    .slice(0, n)
    .sort((a, b) => b.high - a.high || b.low - a.low);
}

/** "#rrggbb" at an alpha, for a line's strength. */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * SMC/ICT confluence (owner 2026-12-04: "yang diminta itu hanya tampilkan key level di omega yang titiknya bertemu
 * dengan smc/ict karena kalau sekarang sangat noise dan berimpitan"; then "cta post juga pakai filter supply/demmand yang
 * bertemu smc/ict"). The selection is the Worker's (src/key-level-confluence.mjs, GET /api/conclusion/global →
 * global.key_level_confluence), the same one the public analysis posts; the page only draws it. Display only.
 */
export interface ConfluenceZone extends KeyZone { basis?: string | null; tf?: string | null; side?: string | null; tags?: string[]; worn?: boolean; merged?: number }
export interface KeyZoneSelection { zones: KeyZone[]; mode: "smc_ict" | "all"; note: string | null; total: number }

export const NO_CONFLUENCE_NOTE = "no SMC/ICT confluence";

/**
 * Pure: what the War Room list and the Omega chart show, from GET /api/conclusion/global's `global`. Default: the
 * Worker's SMC/ICT confluence (key_level_confluence.zones, the `n` nearest to price, highest first), with the note when
 * none meet or the Worker sends none (KEY_LEVEL_SET all); `all`: the six nearest candidates as before. `total` counts
 * every candidate.
 */
export function keyZoneSelection(global: any, { all = false, n = 6 }: { all?: boolean; n?: number } = {}): KeyZoneSelection {
  const k = global?.strategy?.key_levels ?? null;
  const total = Array.isArray(k?.candidates) ? k.candidates.length : 0;
  if (all) return { zones: nearestCandidates(k, n), mode: "all", note: null, total };
  const list = global?.key_level_confluence?.zones;
  const zones = Array.isArray(list) && k && isNum(k.price) ? nearestCandidates({ price: k.price, candidates: list }, n) : [];
  return { zones, mode: "smc_ict", note: zones.length ? null : (global?.key_level_confluence?.note ?? NO_CONFLUENCE_NOTE), total };
}

/** Pure: a confluence band's words after its role ("1H OB · 4H FVG · worn"), "" for a plain candidate. */
export function confluenceWords(z: any): string {
  return Array.isArray(z?.tags) && z.tags.length ? [...z.tags, ...(z.worn ? ["worn"] : [])].join(" · ") : "";
}
