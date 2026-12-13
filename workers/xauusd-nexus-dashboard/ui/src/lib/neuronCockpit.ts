// Intelligence › Neuron Budget, the cockpit (owner 2026-12-12): the pure helpers of its burn gauge and fuel cells over
// GET /api/neuron-allocation (cryptophys.neuron-allocation.v1). The gauge's needle is today's neurons so far (the last
// day of rooms_by_day), its tick the window's daily average; the inner arc the shadow budget used today. Each agent is a
// cell: its height its share of the neurons, its lamp its hit rate against the allocation rules. No React, no request.

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** "12k", "1.2k", "840". */
export const kfmt = (x: unknown): string => (!num(x) ? "—" : x >= 10_000 ? `${Math.round(x / 1000)}k` : x >= 1000 ? `${(x / 1000).toFixed(1)}k` : String(Math.round(x)));

/** A round ceiling for the gauge's scale (1, 2 or 5 times a power of ten). */
export function niceCeil(x: number): number {
  if (!(x > 0)) return 1000;
  const p = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= x) ?? 10 * p;
}

export type Burn = {
  /** Neurons so far on the window's last day, and that day. */
  today: number | null; day: string | null;
  /** The window's daily average. */
  avg: number | null;
  /** The gauge's full scale. */
  scale: number;
};

export function burnOf(v: any): Burn {
  const rows: any[] = Array.isArray(v?.rooms_by_day) ? v.rooms_by_day : [];
  const day = rows.reduce<string | null>((d, r) => (typeof r?.day === "string" && (!d || r.day > d) ? r.day : d), null);
  const today = day ? rows.filter((r) => r?.day === day).reduce((n, r) => n + (num(r?.neurons) ? r.neurons : 0), 0) : null;
  const avg = num(v?.neurons_per_day) ? v.neurons_per_day : null;
  return {
    today, day, avg, scale: niceCeil(Math.max(1, (avg ?? 0) * 1.6, (today ?? 0) * 1.15))
  };
}

export type CellTone = "ok" | "late" | "fault" | "off";
export type Cell = { agent: string; live: boolean; share: number; perDay: number; hit: number | null; scored: number; tone: CellTone; why: string };

/** One cell per agent, largest share first; the lamp: at or above promote_at ok, below demote_below (scored enough) fault. */
export function cellsOf(v: any): Cell[] {
  const rules = v?.rules ?? {};
  const promote = num(rules.promote_at) ? rules.promote_at : 0.5, demote = num(rules.demote_below) ? rules.demote_below : 0.45, min = num(rules.min_scored) ? rules.min_scored : 60;
  const agents: any[] = Array.isArray(v?.agents) ? v.agents : [];
  const total = agents.reduce((n, a) => n + (num(a?.neurons_per_day) ? a.neurons_per_day : 0), 0);
  return agents.filter((a) => typeof a?.agent === "string").map((a) => {
    const perDay = num(a.neurons_per_day) ? a.neurons_per_day : 0;
    const share = num(a.share) ? a.share : total > 0 ? perDay / total : 0;
    const hit = num(a.hit_rate) ? a.hit_rate : null, scored = num(a.scored) ? a.scored : 0;
    const tone: CellTone = hit == null ? "off" : hit >= promote ? "ok" : hit < demote && scored >= min ? "fault" : "late";
    const why = `${a.agent} · ${a.status ?? "—"}${a.shadow_rooms?.length ? ` (shadow in ${a.shadow_rooms.join(", ")})` : ""} · ${kfmt(perDay)} neurons/day · ${Math.round(share * 100)}% of all · hit ${hit == null ? "n/a" : `${Math.round(hit * 100)}%`} of ${scored} scored`;
    return { agent: a.agent, live: a.status === "live", share, perDay, hit, scored, tone, why };
  }).sort((x, y) => y.share - x.share);
}
