// Analytics › Shadow Testing, the cockpit (owner 2026-12-12): the pure helpers of its paired lanes over GET
// /api/shadow-versions. Each candidate runs beside the active version (the control) on the same closed H1 bars: its lane
// is the head-to-head on the bars where their stances differ (discovery, then holdout) and the two latest stance
// traces, control above candidate. The body carries no per-day series (missing field); the lanes use the tallies the
// reader serves. No React, no request, no price.

import type { Status, Tone } from "../components/Cockpit";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export type Stance = { t: string; s: string };
export type Lane = {
  family: string; id: string; code: string; change: string; aether: boolean;
  cand: number; ctrl: number; p: number | null; dCand: number; dCtrl: number; hCand: number; hCtrl: number;
  holdout: number; required: number; accCand: number | null; accCtrl: number | null;
  verdict: string; tone: Tone; vcode: string; control: Stance[]; candidate: Stance[]; why: string;
};

export const verdictCode = (v: string | null | undefined): { code: string; tone: Tone } =>
  v?.startsWith("better_than_active") ? { code: "BETTER", tone: "ok" } : v === "collecting" ? { code: "COLLECT", tone: "late" } : v === "control" ? { code: "ACTIVE", tone: "off" } : { code: "NOT BETTER", tone: "fault" };

const stances = (xs: any[] | undefined): Stance[] => (xs ?? []).map((x) => ({ t: String(x?.close_time ?? ""), s: String(x?.stance ?? "—") }));

export function lanesOf(families: any[]): Lane[] {
  const out: Lane[] = [];
  for (const f of families ?? []) for (const k of f?.candidates ?? []) {
    const v = verdictCode(k?.verdict);
    const cand = k?.paired?.candidate_better ?? 0, ctrl = k?.paired?.control_better ?? 0;
    const p = num(k?.discovery?.p_holm) ? k.discovery.p_holm : num(k?.paired?.p_value) ? k.paired.p_value : null;
    out.push({
      family: String(f?.name ?? ""), id: String(k?.id ?? ""), code: String(k?.id ?? "").split("@")[1] ?? String(k?.id ?? ""), change: String(k?.change ?? ""),
      aether: k?.origin?.source === "aether", cand, ctrl, p,
      dCand: k?.discovery?.candidate_better ?? 0, dCtrl: k?.discovery?.control_better ?? 0, hCand: k?.holdout?.candidate_better ?? 0, hCtrl: k?.holdout?.control_better ?? 0,
      holdout: k?.holdout?.bars ?? 0, required: k?.holdout?.required_bars ?? 0,
      accCand: num(k?.scored?.accuracy) ? k.scored.accuracy : null, accCtrl: num(k?.control_on_same_bars?.accuracy) ? k.control_on_same_bars.accuracy : num(f?.control?.scored?.accuracy) ? f.control.scored.accuracy : null,
      verdict: String(k?.verdict ?? ""), tone: v.tone, vcode: v.code, control: stances(f?.control?.latest), candidate: stances(k?.latest),
      why: `${k?.id}: ${k?.change ?? ""}. On ${k?.differing_stances ?? 0} bars where its stance differs from ${f?.control?.id}: candidate better ${cand}, control better ${ctrl}${p == null ? "" : ` (p ${p})`}. Holdout ${k?.holdout?.bars ?? 0}/${k?.holdout?.required_bars ?? "?"} bars. Verdict ${k?.verdict ?? "—"}.`
    });
  }
  return out;
}

export function shadowSummaryOf(families: any[]) {
  let candidates = 0, ready = 0, collecting = 0, bars = 0;
  for (const f of families ?? []) {
    bars = Math.max(bars, f?.control?.outputs || 0);
    for (const c of f?.candidates ?? []) { candidates++; if (c?.verdict?.startsWith("better_than_active")) ready++; else if (c?.verdict === "collecting") collecting++; }
  }
  return { candidates, ready, collecting, bars };
}

export function shadowStatusOf(s: { candidates: number; ready: number; collecting: number }): Status {
  if (!s.candidates) return { code: "NO CANDIDATE", tone: "off", why: "No candidate runs beside the active versions." };
  if (s.ready) return { code: `READY ${s.ready}`, tone: "ok", why: `${s.ready} candidate${s.ready === 1 ? "" : "s"} better than active (p < 0.05 and a holdout no worse): ready for a PR.` };
  if (s.collecting) return { code: "COLLECTING", tone: "late", why: `${s.collecting} candidate${s.collecting === 1 ? "" : "s"} still collecting paired bars.` };
  return { code: "NONE BETTER", tone: "off", why: "No candidate beats its active version." };
}
