// Analytics › Signal Scorecards, the cockpit (owner 2026-12-12): the pure helpers of its instrument cluster over GET
// /api/scorecards?days=30 and GET /api/compliance?days=7. One dial per room agent (its 30-day accuracy against the 50 %
// line, its crowd weight as the needle), one per reasoner/indicator subject. Scores come from prices only. No React,
// no request, no price.

import type { Status, Tone } from "../components/Cockpit";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const pc = (x?: number | null) => (x == null ? "—" : `${Math.round(x * 1000) / 10}%`);

export const SUBJECT_CODE: Record<string, string> = { "chain:h1": "H1 DEC", "indicator:prophet_r38": "R38", "indicator:prophet_r37": "R37", "indicator:gmi_v12_70": "GMI" };
export const SUBJECT_TEXT: Record<string, string> = { "chain:h1": "H1 decision (Reasoner)", "indicator:prophet_r38": "Prophet R38 direction", "indicator:prophet_r37": "Prophet R37 direction", "indicator:gmi_v12_70": "GMI v12.70 verdict" };

/** Accuracy is a score, not a direction: 55 % or more ok, under 45 % fault, between off (grey). */
export const accTone = (v: number | null): Tone => (v == null ? "off" : v >= 0.55 ? "ok" : v < 0.45 ? "fault" : "off");

export type Dial = { id: string; label: string; acc: number | null; weight: number | null; calls: number; n: number; brier: number | null; tone: Tone; why: string };

/** One dial per agent of a room, sorted by crowd weight (unscored last). */
export function dialsOf(rows: any[]): Dial[] {
  return (rows ?? []).map((r: any) => {
    const acc = num(r?.accuracy) ? r.accuracy : null, weight = num(r?.weight) ? r.weight : null;
    const brier = r?.brier != null && Number.isFinite(Number(r.brier)) ? Number(r.brier) : null;
    const calls = num(r?.decisive) ? r.decisive : 0;
    return {
      id: String(r?.id ?? r?.name), label: String(r?.name ?? r?.id ?? "—"), acc, weight, calls, n: num(r?.n) ? r.n : 0, brier, tone: accTone(acc),
      why: `${r?.name ?? r?.id}${r?.family ? ` (${r.family})` : ""}: accuracy ${pc(acc)} on ${calls} decisive of ${r?.n ?? 0} calls · hit rate ${pc(r?.hit_rate)} · WAIT accuracy ${pc(r?.wait_accuracy)} · Brier ${brier ?? "—"} · crowd weight ${weight == null ? "—" : `x${weight}`}`
    };
  }).sort((a, b) => (b.weight ?? -1) - (a.weight ?? -1));
}

/** The reasoner and indicator subjects as dials (hit rate on directional bars). */
export function subjectDialsOf(subjects: any[]): Dial[] {
  return (subjects ?? []).filter((s: any) => SUBJECT_CODE[s?.subject]).map((s: any) => {
    const acc = num(s?.directional?.hit_rate) ? s.directional.hit_rate : null;
    const brier = s?.brier != null && Number.isFinite(Number(s.brier)) ? Number(s.brier) : null;
    return { id: `${s.subject}|${s.timeframe ?? ""}`, label: SUBJECT_CODE[s.subject], acc, weight: null, calls: num(s?.n) ? s.n : 0, n: num(s?.n) ? s.n : 0, brier, tone: accTone(acc),
      why: `${SUBJECT_TEXT[s.subject]}: hit rate ${pc(acc)} on ${s?.n ?? 0} bars · WAIT accuracy ${pc(s?.wait?.accuracy)} · Brier ${brier ?? "—"}` };
  });
}

export type Summary = { avg: number | null; scored: number; top: Dial | null; best: Dial | null; calls: number };

export function summaryOf(all: Dial[]): Summary {
  const scored = all.filter((d) => d.acc != null);
  const avg = scored.length ? Math.round((scored.reduce((s, d) => s + (d.acc as number), 0) / scored.length) * 1000) / 1000 : null;
  const top = [...scored].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))[0] ?? null;
  const best = [...scored].filter((d) => d.brier != null).sort((a, b) => (a.brier as number) - (b.brier as number))[0] ?? null;
  return { avg, scored: scored.length, top, best, calls: all.reduce((s, d) => s + d.calls, 0) };
}

export function scoreStatusOf(all: Dial[], stuck: number): Status {
  if (!all.length) return { code: "NO SCORES", tone: "off", why: "No scored calls in the window yet." };
  if (stuck) return { code: `STUCK ${stuck}`, tone: "late", why: `${stuck} stuck indicator field${stuck === 1 ? "" : "s"}: the affected agent's vote is disabled.` };
  const weak = all.filter((d) => d.tone === "fault").length;
  if (weak) return { code: `WEAK ${weak}`, tone: "late", why: `${weak} agent${weak === 1 ? "" : "s"} under 45 % accuracy: their crowd weight is cut.` };
  return { code: "SCORING", tone: "ok", why: "Every scored agent at or above 45 % accuracy." };
}
