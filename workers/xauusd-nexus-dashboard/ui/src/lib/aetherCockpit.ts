// Intelligence › Aether, the cockpit (owner 2026-12-12): the pure helpers of its guardian field over GET
// /api/aether/overview (and the sync checks of /api/aether/status). The core is Aether's canon; the inner orbit the
// decision cards it keeps per chart; the outer orbit the agents it audits (24h messages and rule breaks). No React, no
// request, no price.

import type { Status, Tone } from "../components/Cockpit";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const TF_LABEL: Record<string, string> = { "15": "15m", "60": "1H", "240": "4H", "1D": "D1", engine: "Engine" };

export type FieldAgent = { agent: string; messages: number; breaks: number; per100: number; checks: string[]; tone: Tone; why: string };
export type FieldChart = { key: string; label: string; cards: number; why: string };
export type Field = { agents: FieldAgent[]; charts: FieldChart[]; canon: string; threshold: number };

/** The field's nodes: one per audited agent (summed over its checks), one per chart with cards. */
export function fieldOf(o: any): Field {
  const threshold = num(o?.guardian?.threshold_per_100) ? o.guardian.threshold_per_100 : 20;
  const by = new Map<string, FieldAgent>();
  for (const f of (o?.guardian?.findings ?? []) as any[]) {
    if (!f?.agent) continue;
    const a: FieldAgent = by.get(f.agent) ?? { agent: f.agent, messages: 0, breaks: 0, per100: 0, checks: [], tone: "ok", why: "" };
    a.messages = Math.max(a.messages, num(f.messages) ? f.messages : 0);
    a.breaks += num(f.breaks) ? f.breaks : 0;
    a.per100 = Math.max(a.per100, num(f.per_100) ? f.per_100 : 0);
    if (f.check) a.checks.push(`${f.check} ${f.breaks ?? 0}`);
    by.set(f.agent, a);
  }
  const agents = [...by.values()].map((a) => {
    const tone: Tone = a.per100 >= threshold ? "fault" : a.per100 >= threshold / 2 ? "late" : "ok";
    return { ...a, tone, why: `${a.agent}: ${a.messages} messages in 24h · ${a.breaks} rule breaks (${a.checks.join(", ") || "none"}) · worst ${a.per100}/100, warn at ${threshold}` };
  }).sort((x, y) => y.messages - x.messages);
  const charts = Object.entries(o?.cards ?? {}).map(([key, v]: [string, any]) => ({ key, label: TF_LABEL[key] ?? key, cards: num(v?.cards) ? v.cards : 0, why: `${TF_LABEL[key] ?? key}: ${v?.cards ?? 0} decision cards` }));
  return { agents, charts, canon: canonCode(o?.canon?.version), threshold };
}

/** The canon's version as a short code: "aether.canon.v1" → "v1", 3 → "v3". */
export function canonCode(v: unknown): string {
  if (v == null || v === "") return "—";
  const m = String(v).match(/v?(\d+)$/);
  return m ? `v${m[1]}` : String(v).slice(0, 6);
}

/** Sync lamps: the worker's checks (minus its own aether_ copies) and Aether's, one lamp each. */
export function syncOf(aether: any, worker: any): { key: string; tone: Tone; status: string }[] {
  const rows: [string, any][] = [...Object.entries(worker?.checks || {}).filter(([k]) => !k.startsWith("aether_")), ...Object.entries(aether?.checks || {})];
  return rows.map(([key, c]) => ({ key, status: c?.status ?? "n/a", tone: c?.status === "ok" ? "ok" : c?.status === "warn" ? "late" : c?.status === "error" ? "fault" : "off" }));
}

export function aetherStatusOf(o: any, sync: { tone: Tone }[], field: Field): Status {
  if (!o) return { code: "NO READ", tone: "fault", why: "Aether unavailable." };
  if (sync.some((s) => s.tone === "fault" || s.tone === "late")) return { code: "SYNC WARN", tone: "late", why: "A sync check needs attention (a warning raises a Priority Queue alert)." };
  if (field.agents.some((a) => a.tone === "fault")) return { code: "BREAKS", tone: "late", why: `An agent is at or above ${field.threshold} rule breaks per 100 messages.` };
  return { code: "GUARDING", tone: "ok", why: "In sync; no agent above the rule-break threshold. Aether never changes a decision." };
}
