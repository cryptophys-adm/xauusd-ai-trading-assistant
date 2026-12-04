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
 * dengan smc/ict karena kalau sekarang sangat noise dan berimpitan"). Display only: the decision, the plans and the
 * switches read nothing here.
 *
 * The SMC/ICT zones are KEY_LEVEL_SET's (src/key-level-set.mjs): under "record" the strategy carries them beside the
 * live set (strategy.key_level_set.reading.zones); under "smc_ict" they are the live set itself (strategy.key_levels,
 * marked key_level_set: "smc_ict"). Under "all" there are none.
 */
export interface ConfluenceZone extends KeyZone { tags: string[]; worn: boolean; merged: number }
export interface KeyZoneSelection { zones: KeyZone[] | ConfluenceZone[]; mode: "smc_ict" | "all"; note: string | null; total: number }

export const NO_CONFLUENCE_NOTE = "no SMC/ICT confluence";
const BASIS_WORD: Record<string, string> = { ob: "OB", breaker: "breaker", fvg: "FVG", sd_confirmed: "OB+SD" };
const TF_RANK: Record<string, number> = { "15m": 1, "1H": 2, "4H": 3, "1D": 4, "1W": 5 };
const STRENGTH_RANK: Record<string, number> = { weak: 1, medium: 2, strong: 3 };
// Inclusive: two bands that touch (one's high is the other's low) meet.
const meets = (a: { low: number; high: number }, b: { low: number; high: number }) => a.low <= b.high && b.low <= a.high;
const isWorn = (z: any) => z?.ds?.freshness === "worn" || z?.freshness === "worn";

/** Pure: the SMC/ICT zones the strategy carries (see above), [] when it carries none. */
export function smcIctZones(strategy: any): KeyZone[] {
  const kls = strategy?.key_level_set;
  const list = kls?.mode === "record" ? kls?.reading?.zones : strategy?.key_levels?.key_level_set === "smc_ict" ? strategy?.key_levels?.zones : null;
  return (Array.isArray(list) ? list : []).filter((z: any) => z && isNum(z.low) && isNum(z.high));
}

/** Pure: an SMC/ICT zone's tag ("1H OB", "4H FVG", "15m breaker"). */
export function smcTag(z: any): string {
  const basis = BASIS_WORD[String(z?.basis ?? "")] ?? "zone";
  return z?.tf ? `${z.tf} ${basis}` : basis;
}

/**
 * Pure: the Key Level Agent's candidates (`k.candidates`) whose band meets an SMC/ICT zone (`smc`), each tagged with the
 * zones it meets (highest timeframe first) and worn when one of them is; then same-role bands that meet merged into one
 * (low to high, the stronger strength, the tags joined), so no band sits on another; the `n` nearest to price, highest first.
 */
export function confluenceZones(k: any, smc: KeyZone[], n = 6): ConfluenceZone[] {
  if (!k || !isNum(k.price) || !Array.isArray(smc) || !smc.length) return [];
  const price = k.price as number;
  const hits: ConfluenceZone[] = [];
  for (const z of ((k.candidates ?? []) as KeyZone[])) {
    if (!z || !isNum(z.low) || !isNum(z.high)) continue;
    const met = smc.filter((s) => meets(z, s)).sort((a: any, b: any) => (TF_RANK[b.tf] ?? 0) - (TF_RANK[a.tf] ?? 0));
    if (!met.length) continue;
    hits.push({ ...z, tags: [...new Set(met.map(smcTag))], worn: met.some(isWorn), merged: 1 });
  }
  // Merge same-role bands that meet (sorted by low, so a chain of overlaps becomes one band).
  const out: ConfluenceZone[] = [];
  for (const z of hits.sort((a, b) => a.low - b.low)) {
    const into = out.find((o) => (o.role ?? "") === (z.role ?? "") && meets(o, z));
    if (!into) { out.push({ ...z }); continue; }
    into.low = Math.min(into.low, z.low); into.high = Math.max(into.high, z.high);
    into.price = (into.low + into.high) / 2;
    if ((STRENGTH_RANK[z.strength ?? ""] ?? 0) > (STRENGTH_RANK[into.strength ?? ""] ?? 0)) into.strength = z.strength;
    into.tags = [...new Set([...into.tags, ...z.tags])];
    into.worn = into.worn || z.worn;
    into.merged += 1;
  }
  return out
    .sort((a, b) => Math.abs(ref(a) - price) - Math.abs(ref(b) - price))
    .slice(0, n)
    .sort((a, b) => b.high - a.high || b.low - a.low);
}

/**
 * Pure: what the War Room list and the Omega chart show. Default ("smc_ict"): the SMC/ICT confluence zones, with
 * NO_CONFLUENCE_NOTE when there are none; `all`: today's six nearest candidates. `total` counts every candidate.
 */
export function keyZoneSelection(strategy: any, { all = false, n = 6 }: { all?: boolean; n?: number } = {}): KeyZoneSelection {
  const k = strategy?.key_levels ?? null;
  const total = Array.isArray(k?.candidates) ? k.candidates.length : 0;
  if (all) return { zones: nearestCandidates(k, n), mode: "all", note: null, total };
  const zones = confluenceZones(k, smcIctZones(strategy), n);
  return { zones, mode: "smc_ict", note: zones.length ? null : NO_CONFLUENCE_NOTE, total };
}

/** Pure: a confluence band's words after its role ("1H OB · 4H FVG · worn"), "" for a plain candidate. */
export function confluenceWords(z: any): string {
  return Array.isArray(z?.tags) && z.tags.length ? [...z.tags, ...(z.worn ? ["worn"] : [])].join(" · ") : "";
}
