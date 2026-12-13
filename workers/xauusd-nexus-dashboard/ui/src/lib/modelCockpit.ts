// Intelligence › Model Lab, the cockpit (owner 2026-12-12): the pure helpers of its learning loop and gate dial over the
// page's six reads (dataset summary, baseline, gbm, tuning, council shadow, confidence calibration). The loop's four
// stations (REC, LEARN, VALID, APPLY) carry the same states the pipeline cards carried; the gate dial is the baseline's
// four label sets, each ring its live decisions against the gate's minimum. No React, no request, no price.

import type { Status, Tone } from "../components/Cockpit";

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const IDS = ["tight_long", "tight_short", "wide_long", "wide_short"] as const;
export const ID_CODE: Record<string, string> = { tight_long: "T·L", tight_short: "T·S", wide_long: "W·L", wide_short: "W·S" };
export const ID_TEXT: Record<string, string> = { tight_long: "Tight · long", tight_short: "Tight · short", wide_long: "Wide · long", wide_short: "Wide · short" };
export const sgn = (x: unknown, d = 3) => (num(x) ? `${x > 0 ? "+" : ""}${x.toFixed(d)}` : "—");

export type Failed = { dataset: string | null; baseline: string | null; gbm: string | null; tuning: string | null };
export type Station = { key: string; code: string; title: string; value: string; sub: string; tone: Tone; why: string };

/** The loop's four stations, each with the state the pipeline step carried (a failed read is "ERR" in the fault tone). */
export function stationsOf(d: any, b: any, g: any, l: any, failed: Failed): Station[] {
  const labeled = (d?.by_status ?? []).find((s: any) => s.label_status === "labeled")?.n ?? 0;
  const pending = (d?.by_status ?? []).find((s: any) => s.label_status === "pending")?.n ?? 0;
  const promoted = b?.promotion?.status === "promoted";
  const liveNotes = (l?.items ?? []).filter((i: any) => i.status === "live").length;
  const models = [b?.model_id ? "BASE" : null, g?.model_id ? "GBM" : null].filter(Boolean).join("+");
  const learnErr = [failed.baseline, failed.gbm].filter(Boolean).join(" · ");
  return [
    failed.dataset
      ? { key: "rec", code: "ERR", title: "Record", value: "—", sub: "labeled", tone: "fault", why: `Dataset read failed: ${failed.dataset}` }
      : { key: "rec", code: labeled ? "REC" : "EMPTY", title: "Record", value: String(labeled), sub: `labeled · ${pending} pending`, tone: labeled ? "ok" : "off", why: "Each 15m decision is saved with its features and labeled in R once its horizon closes." },
    learnErr
      ? { key: "learn", code: "ERR", title: "Learn", value: "—", sub: "models", tone: "fault", why: `Model read failed: ${learnErr}` }
      : { key: "learn", code: models ? "TRAINED" : "NO MODEL", title: "Learn", value: models || "—", sub: `${b?.rows ?? 0} rows`, tone: models ? "ok" : "off", why: "Hourly baseline (logistic) and daily LightGBM learn which setups hit target." },
    failed.baseline
      ? { key: "valid", code: "ERR", title: "Validate", value: "—", sub: "gate", tone: "fault", why: `Baseline read failed: ${failed.baseline}` }
      : { key: "valid", code: promoted ? "PASS" : "GATE", title: "Validate", value: promoted ? String(b.promotion.set ?? "pass") : `${gateBest(b)}`, sub: promoted ? "passed" : "live decisions", tone: promoted ? "ok" : "late", why: promoted ? "Passed the gate on unseen live decisions." : "Scored on unseen live decisions; must beat the base rate before it advises." },
    failed.baseline || failed.tuning
      ? { key: "apply", code: "ERR", title: "Apply", value: "—", sub: "notes", tone: "fault", why: `Read failed: ${[failed.baseline, failed.tuning].filter(Boolean).join(" · ")}` }
      : { key: "apply", code: promoted ? "ADVISE" : "SHADOW", title: "Apply", value: String(liveNotes), sub: `live note${liveNotes === 1 ? "" : "s"}`, tone: promoted || liveNotes ? "ok" : "shadow", why: promoted ? "The baseline advises the council; proven notes go live." : "Shadow only: nothing advises the council yet; proven notes still go live." }
  ];
}

/** The best label set's live decisions against the gate's minimum, as "n/min". */
function gateBest(b: any): string {
  const min = b?.gate?.min_n ?? 300;
  const best = Math.max(0, ...IDS.map((id) => b?.prospective?.[id]?.n ?? 0));
  return `${best}/${min}`;
}

export type Ring = { id: string; code: string; n: number; min: number; frac: number; skill: number | null; auc: number | null; aucFrac: number; minAucFrac: number; pass: boolean; tone: Tone; why: string };

/** The gate dial's rings: one per label set, its live decisions against the gate (both sides must pass to connect). */
export function ringsOf(b: any): Ring[] {
  const gate = b?.gate ?? {};
  const min = gate.min_n ?? 300;
  return IDS.map((id) => {
    const p = b?.prospective?.[id];
    const n = num(p?.n) ? p.n : 0;
    const skill = num(p?.skill) ? p.skill : null, auc = num(p?.auc) ? p.auc : null;
    const pass = n >= min && skill != null && skill > 0 && (auc ?? 0) >= (gate.min_auc ?? 0.55) && num(p?.p_value) && p.p_value < (gate.alpha ?? 0.05);
    const tone: Tone = !p ? "off" : pass ? "ok" : skill != null && skill <= 0 && n >= min ? "fault" : "late";
    const why = !p ? `${ID_TEXT[id]}: no live prediction yet.` : `${ID_TEXT[id]}: ${n} of ${min} live decisions · skill ${sgn(skill)} · AUC ${auc == null ? "—" : auc.toFixed(2)}${num(p?.p_value) ? ` · p ${p.p_value}` : ""}${pass ? " · passes" : ""}`;
    const aucFrac = auc == null ? 0 : Math.min(1, Math.max(0, (auc - 0.5) / 0.5));
    return { id, code: ID_CODE[id], n, min, frac: Math.min(1, n / Math.max(1, min)), skill, auc, aucFrac, minAucFrac: ((gate.min_auc ?? 0.55) - 0.5) / 0.5, pass, tone, why };
  });
}

/** The page's status code: CONNECTED when the baseline advises the council, else where the loop stands. */
export function modelStatusOf(stations: Station[], b: any): Status {
  const err = stations.find((s) => s.tone === "fault");
  if (err) return { code: "READ ERR", tone: "fault", why: err.why };
  if (b?.promotion?.status === "promoted") return { code: "CONNECTED", tone: "ok", why: `The baseline advises the council (${b.promotion.set}).` };
  if (!b?.model_id) return { code: "NO MODEL", tone: "off", why: "No baseline yet: it is retrained every hour once the dataset has labeled decisions." };
  return { code: "SHADOW", tone: "shadow", why: b?.promotion?.reason ?? "Shadow only until the baseline passes its gate." };
}

/** Shadow council and calibration as two short readouts. */
export function councilOf(c: any): { v: string; why: string } {
  const models: any[] = Array.isArray(c?.models) ? c.models : [];
  const named = models.filter((m) => m.named !== false);
  const ans = named.reduce((s, m) => s + (m.answers ?? 0), 0);
  const agree = named.map((m) => m.agreement_rate).filter(num);
  const mode = c?.mode ?? "off";
  return { v: mode === "off" ? "OFF" : `${ans}`, why: `COUNCIL_SHADOW_MODELS ${mode}: ${ans} answers recorded, never executed${agree.length ? `; agreement with live ${agree.map((a) => `${Math.round(a * 100)}%`).join(" · ")}` : ""}.` };
}

export function calibrationOf(c: any): { v: string; tone: Tone; why: string } {
  const models: any[] = c?.models && typeof c.models === "object" ? Object.values(c.models) : [];
  const applies = models.filter((m) => m?.applies).length, eligible = models.filter((m) => m?.eligible).length;
  const mode = c?.mode ?? "record";
  return { v: `${applies}/${models.length}`, tone: applies ? "ok" : eligible ? "late" : "off", why: `CONFIDENCE_CALIBRATION_MODE ${mode}: ${applies} of ${models.length} models within the ECE target, ${eligible} with enough closed outcomes.` };
}

export type Tape = { side: string; n: number; parts: { k: string; n: number; tone: Tone; meanR: number | null }[] };

/** What price did after each labeled decision, per side (tight labels): target, stop, expired. */
export function tapeOf(d: any): Tape[] {
  const ORDER = ["target", "expired", "stop"], TONE: Record<string, Tone> = { target: "ok", stop: "fault", expired: "off" };
  return ["long", "short"].map((side) => {
    const rows = (d?.outcomes ?? []).filter((o: any) => o.side === side);
    const parts = ORDER.map((k) => { const r = rows.find((o: any) => o.outcome === k); return { k, n: num(r?.n) ? r.n : 0, tone: TONE[k], meanR: num(r?.mean_r) ? r.mean_r : null }; });
    return { side, n: parts.reduce((s2, p) => s2 + p.n, 0), parts };
  });
}
