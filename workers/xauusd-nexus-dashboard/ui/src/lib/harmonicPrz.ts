// PR-RFC2b (xauusd#798 Addendum): the Decision audit's harmonic PRZ panel model. It reads the latest decision's
// `harmonic_prz` (GET /api/engine/decision, src/decision-engine.mjs buildDecisionRecord; src/harmonic-prz-levels.mjs
// harmonicPrzTelemetry), which is price-free by construction: words, counts, scores and ATR multiples. Every text the
// server sends is still masked as the decision cards mask agent text (src/decision-cards.mjs: a 3-to-5-digit number,
// with an optional thousands comma and decimals, becomes "[level]"), so no price can reach the page. Pure, null-safe.
import { arr, num, obj, str } from "./intel";

/** The panel's one read (GET only): the latest decision, polled every 120 s. */
export const HARMONIC_PRZ_READ = { path: "/api/engine/decision", everyMs: 120_000 } as const;

/** The decision cards' price mask (src/decision-cards.mjs maskPrices' pattern). */
export const maskLevels = (s: unknown): string | null => (str(s) ? String(s).replace(/\$?\b(?:\d{1,2},\d{3}|\d{3,5})(?:\.\d+)?\b/g, "[level]") : null);

export type PrzRole = "key_level" | "held" | "waypoint" | "capped" | "removed" | "rejected";
export const ROLE_WORDS: Record<PrzRole, string> = {
  key_level: "key level",
  held: "held: no microstructure",
  waypoint: "target waypoint",
  capped: "capped",
  removed: "removed (dead)",
  rejected: "rejected by the gate"
};
const ROLES = Object.keys(ROLE_WORDS) as PrzRole[];
const FAILED_WORDS: Record<string, string> = { geometry: "geometry < 0.70", disjoint: "disjoint projections", width: "width > 1.2 ATR", direction: "no direction" };
const MICRO_WORDS: Record<string, string> = { gmi_absorption: "GMI absorption", lens_b_sweep: "lens B sweep", smc_choch_plus: "15m CHoCH+" };

/** A signed microstructure reading (+1, -1, 0) as a side word. */
export const sideOf = (v: unknown): "bullish" | "bearish" | "none" => (v === 1 ? "bullish" : v === -1 ? "bearish" : "none");
const fix = (v: unknown, d = 2): string | null => (num(v) ? v.toFixed(d) : null);

export type PrzRow = { tf: string; pattern: string; direction: string | null; state: string; role: PrzRole; geometry: string | null; width: string | null; distance: string | null; why: string };
export type PrzCandidate = { role: string; distance: string | null; families: string; strength: string | null; harmonic: boolean };
export type PrzModel = {
  mode: "record" | "on";
  applied: boolean;
  barClose: string | null;
  counts: Record<PrzRole, number> & { scanned: number };
  micro: { key: string; label: string; side: "bullish" | "bearish" | "none" }[];
  cautions: { side: string; text: string }[];
  effect: { without: number | null; with: number | null; added: number; removed: number; withPrz: number; candidatesAdded: PrzCandidate[]; candidatesRemoved: PrzCandidate[] };
  rows: PrzRow[];
  timeframes: string;
};

const candidate = (c: any): PrzCandidate => ({
  role: str(c?.role) ?? "zone",
  distance: fix(c?.distance_atr),
  families: arr(c?.families).filter((f) => typeof f === "string").join(", "),
  strength: str(c?.strength),
  harmonic: c?.harmonic === true
});

/** Pure: the panel model of a GET /api/engine/decision body, or null when its decision carries no harmonic_prz (mode off). */
export function harmonicPrzOf(body: unknown): PrzModel | null {
  const decision = obj(obj(body)?.decision);
  const t = obj(decision?.harmonic_prz);
  if (!t) return null;
  const mode = t.mode === "on" ? "on" : t.mode === "record" ? "record" : null;
  if (!mode) return null;
  const c = obj(t.counts) ?? {};
  const counts = { scanned: num(c.scanned) ? c.scanned : 0, ...Object.fromEntries(ROLES.map((r) => [r, num(c[r]) ? c[r] : 0])) } as PrzModel["counts"];
  const micro = Object.entries(MICRO_WORDS).map(([key, label]) => ({ key, label, side: sideOf(obj(t.micro)?.[key]) }));
  const e = obj(t.effect) ?? {};
  const rows: PrzRow[] = arr(t.patterns).map((p: any) => {
    const role = (ROLES as string[]).includes(p?.role) ? (p.role as PrzRole) : "rejected";
    const failed = arr(p?.failed).map((f) => FAILED_WORDS[f] ?? maskLevels(f)).filter(Boolean);
    const confirmed = arr(p?.confirmed_by).map((k) => MICRO_WORDS[k] ?? maskLevels(k)).filter(Boolean);
    const why = failed.length ? failed.join(", ") : confirmed.length ? `confirmed by ${confirmed.join(", ")}` : role === "held" ? "no GMI absorption, lens B sweep or 15m CHoCH+ on its side" : "";
    return {
      tf: maskLevels(p?.tf) ?? "", pattern: maskLevels(p?.name ?? p?.pattern) ?? "harmonic", direction: p?.direction === "bullish" || p?.direction === "bearish" ? p.direction : null,
      state: maskLevels(p?.state) ?? "", role, geometry: fix(p?.geometry_score), width: fix(p?.prz_width_atr), distance: fix(p?.distance_to_prz_atr), why
    };
  });
  return {
    mode, applied: t.applied === true && mode === "on", barClose: str(decision?.bar_close), counts, micro,
    cautions: arr(t.cautions).map((x: any) => ({ side: x?.side === "long" || x?.side === "short" ? x.side : "side", text: maskLevels(x?.text) ?? "" })).filter((x) => x.text),
    effect: {
      without: num(obj(e.zones_near)?.without) ? obj(e.zones_near)!.without : null,
      with: num(obj(e.zones_near)?.with) ? obj(e.zones_near)!.with : null,
      added: num(e.zones_added) ? e.zones_added : 0, removed: num(e.zones_removed) ? e.zones_removed : 0, withPrz: num(e.zones_with_prz) ? e.zones_with_prz : 0,
      candidatesAdded: arr(e.candidates_added).map(candidate), candidatesRemoved: arr(e.candidates_removed).map(candidate)
    },
    rows,
    timeframes: arr(obj(t.gate)?.timeframes).filter((x) => typeof x === "string").join(", ") || "1H, 4H, 1D"
  };
}
