// Intelligence › Strategy Agents, the cockpit (owner 2026-12-12): the pure helpers of its constellation over
// GET /api/strategy-agents. Each agent is a star on one ring: its distance from the core is its measured mean R per
// setup (the dashed ring is 0 R), its size its setups, its colour its status. Live agents stream to the core at their
// fill rate. No React, no request; no price (the plans' prices stay in the Latest decision drawer).
import { agentStatusText } from "./agentStatus";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** The short name a star carries: the id without its family prefix ("pattern_lines" → "lines"). */
export const shortName = (id: string): string => String(id ?? "").replace(/^pattern_/, "").split("_")[0];

/** The mean R at the ring's core and at its rim. */
export const R_SPAN: readonly [number, number] = [-0.4, 0.4];

export type StarTone = "ok" | "shadow" | "late" | "off";
export type Star = {
  id: string; name: string; label: string; tone: StarTone; status: string;
  /** Angle in degrees, clockwise from the top. */
  deg: number;
  /** Distance from the core, 0..1 (0.5 is 0 R); null record sits on the 0 R ring, hollow. */
  r: number; hollow: boolean;
  /** Radius in pixels at a 1× scale. */
  size: number;
  setups: number; meanR: number | null; fill: number | null; target: number | null;
};

export const toneOfStatus = (s: unknown): StarTone => {
  const t = agentStatusText(String(s ?? ""));
  return t === "live" ? "ok" : t === "suspended" ? "late" : t === "off" ? "off" : "shadow";
};

/** The stars, evenly around the ring in the registry's order. */
export function constellation(agents: any[]): Star[] {
  const list = Array.isArray(agents) ? agents.filter((a) => a && typeof a.id === "string") : [];
  const n = Math.max(1, list.length);
  return list.map((a, i) => {
    const rec = a.record;
    const meanR = num(rec?.mean_r) ? rec.mean_r : null;
    const setups = num(rec?.setups) ? rec.setups : 0;
    const r = meanR == null ? 0.5 : Math.min(1, Math.max(0.06, (meanR - R_SPAN[0]) / (R_SPAN[1] - R_SPAN[0])));
    return {
      id: a.id, name: shortName(a.id), label: String(a.label ?? a.id), tone: toneOfStatus(a.status), status: agentStatusText(String(a.status ?? "")),
      deg: (i / n) * 360, r, hollow: meanR == null, size: 4 + Math.min(11, 2.6 * Math.sqrt(setups / 4)),
      setups, meanR, fill: num(rec?.fill_rate) ? rec.fill_rate : null, target: num(rec?.target_rate) ? rec.target_rate : null
    };
  });
}

/** The registry in counts, and its best agent by mean R among those with 30+ setups. */
export function registryCounts(agents: any[]): { live: number; shadow: number; suspended: number; off: number; total: number; setups: number; best: { id: string; meanR: number; setups: number } | null } {
  const list = Array.isArray(agents) ? agents : [];
  const by = (t: StarTone) => list.filter((a) => toneOfStatus(a?.status) === t).length;
  let best: { id: string; meanR: number; setups: number } | null = null;
  for (const a of list) {
    const m = a?.record?.mean_r, s = a?.record?.setups;
    if (num(m) && num(s) && s >= 30 && (!best || m > best.meanR)) best = { id: a.id, meanR: m, setups: s };
  }
  return { live: by("ok"), shadow: by("shadow"), suspended: by("late"), off: by("off"), total: list.length, setups: list.reduce((n, a) => n + (num(a?.record?.setups) ? a.record.setups : 0), 0), best };
}

/** "+0.21R". */
export const fmtR = (x: unknown): string => (num(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R` : "—");
/** "62%". */
export const fmtPc = (x: unknown): string => (num(x) ? `${Math.round(x * 100)}%` : "—");
