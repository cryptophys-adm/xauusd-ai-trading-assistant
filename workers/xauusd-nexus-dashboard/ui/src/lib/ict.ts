// The Market structure page's ICT panel (src/ict-setup.mjs via GET /api/smc-structure, `charts[tf].ict`, present while
// ICT_SETUP_MODE is not off): the ICT state machine per chart and the kill zones over the chart's time span. Pure, price
// free (the reading carries states, bars ago and ATR distances only). Read-only: the setup is confirmation and context;
// its entry model is the shadow agent ict_sweep_mss, never live.
import { arr, num, obj, str } from "./intel";

/** The stages in order, as the stepper draws them (the terminal states are shown on the stage they ended at). */
export const ICT_STEPS = [
  { id: "liquidity_swept", label: "Sweep" },
  { id: "displacement", label: "Displacement" },
  { id: "mss_confirmed", label: "MSS" },
  { id: "in_fvg_or_ote", label: "FVG / OTE" }
] as const;
const STEP_INDEX: Record<string, number> = { none: -1, liquidity_swept: 0, displacement: 1, mss_confirmed: 2, in_fvg_or_ote: 3 };

export const ICT_STATE_TEXT: Record<string, string> = {
  none: "No setup", liquidity_swept: "Liquidity swept", displacement: "Displacement", mss_confirmed: "MSS confirmed",
  in_fvg_or_ote: "In FVG / OTE", invalidated: "Invalidated", expired: "Expired"
};
const SOURCE_TEXT: Record<string, string> = { EQL: "equal lows", EQH: "equal highs", PDL: "the previous day's low", PDH: "the previous day's high", swing_low: "a swing low", swing_high: "a swing high" };

/** Pure: the panel's switch value ("off" when the answer has none). */
export function ictMode(d: any): string {
  const m = str(obj(d?.ict)?.mode);
  return m === "on" || m === "record" ? m : "off";
}

/** Pure: how far the setup got, 0-4 (the steps reached; a terminal state counts the stages it had reached). */
export function stepsReached(r: any): number {
  const st = str(r?.state) ?? "none";
  if (st in STEP_INDEX) return STEP_INDEX[st] + 1;
  if (st === "invalidated" || st === "expired") return [r?.sweep, r?.displacement, r?.mss, r?.zone?.entered].filter(Boolean).length;
  return 0;
}

export type IctRow = { state: string; text: string; tone: "bull" | "bear" | "neutral" | "plain"; steps: number; terminal: boolean; facts: { k: string; v: string }[] };
/** Pure: one chart's ICT row: the state, its tone, the steps reached and the facts in words. */
export function ictRow(ict: any): IctRow | null {
  const r = obj(ict?.reading);
  if (!r) return null;
  const state = str(r.state) ?? "none";
  const side = str(r.side);
  const tone = state === "none" ? "plain" : side === "BUY" ? "bull" : side === "SELL" ? "bear" : "neutral";
  const terminal = state === "invalidated" || state === "expired";
  const sw = obj(r.sweep), dp = obj(r.displacement), ms = obj(r.mss), kz = obj(r.kill_zone), tr = obj(r.trigger), tg = obj(r.target), z = obj(r.zone);
  const ago = (n: unknown) => (num(n) ? `${n} bars ago` : "");
  const facts = [
    { k: "Side", v: side === "BUY" ? "▲ bullish" : side === "SELL" ? "▼ bearish" : "—" },
    { k: "H1 / H4", v: `${str(obj(r.htf)?.h1) ?? "—"} / ${str(obj(r.htf)?.h4) ?? "—"}${r.with_trend === true ? " · with trend" : r.with_trend === false ? " · counter-trend" : ""}` },
    { k: "Sweep", v: sw ? `${SOURCE_TEXT[str(sw.source) ?? ""] ?? "liquidity"} ${ago(sw.bars_ago)}${sw.lens_b ? " · lens B agrees" : ""}` : "—" },
    { k: "Displacement", v: dp ? `${str(dp.kind) ?? ""}${num(dp.body_atr) ? ` · ${dp.body_atr.toFixed(2)} ATR` : ""}${dp.fvg ? " · FVG" : ""}` : "—" },
    { k: "MSS", v: ms ? `${str(ms.kind) ?? ""} ${ago(ms.bars_ago)}` : "—" },
    { k: "Zone", v: z ? (z.entered ? `in the ${String(z.entered).toUpperCase()} ${ago(z.entered_bars_ago)}` : [z.fvg ? "FVG" : null, z.ote ? "OTE" : null].filter(Boolean).join(" + ") || "—") : "—" },
    { k: "Invalidation", v: num(r.invalidation_atr) ? `${r.invalidation_atr.toFixed(2)} ATR away` : "—" },
    { k: "Target", v: tg ? `${String(str(tg.kind) ?? "liquidity").replace("_", " ")}${num(tg.atr) ? ` · ${tg.atr.toFixed(2)} ATR away` : ""}` : "—" },
    { k: "Kill zone", v: kz?.at_sweep ? `swept in ${kz.at_sweep === "london" ? "London" : "New York"}` : kz?.now ? `now: ${kz.now === "london" ? "London" : "New York"}` : "outside" },
    { k: "5m trigger", v: tr ? (tr.fired ? `fired · ${str(tr.kind) ?? ""}` : String(str(tr.status) ?? "—").replace(/_/g, " ")) : "—" }
  ];
  const reason = str(r.reason);
  return { state, text: `${ICT_STATE_TEXT[state] ?? state}${reason ? ` (${reason.replace(/_/g, " ")})` : ""}`, tone, steps: stepsReached(r), terminal, facts };
}

export type KzSpan = { id: string; label: string; left: number; width: number };
/** Pure: the kill-zone windows as shares (0-1) of the chart's drawn time span, clipped, for the shading strip. */
export function killZoneSpans(ict: any): KzSpan[] {
  const s = obj(ict?.span);
  if (!s || !num(s.from) || !num(s.to) || !(s.to > s.from)) return [];
  const w = s.to - s.from;
  return arr(ict?.kill_zones).flatMap((z: any) => {
    if (!num(z?.from) || !num(z?.to)) return [];
    const a = Math.max(s.from, z.from), b = Math.min(s.to, z.to);
    if (!(b > a)) return [];
    return [{ id: str(z.id) ?? "kz", label: str(z.label) ?? "Kill zone", left: (a - s.from) / w, width: (b - a) / w }];
  });
}
