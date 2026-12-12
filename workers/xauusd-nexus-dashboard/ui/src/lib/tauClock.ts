// Intelligence › Activity Clock (owner 2026-12-12; the Orchestrator-approved layout): the pure helpers of the page over
// GET /api/tau-clock (contract cryptophys.tau-clock-view.v1, from the tau session). Activity time ("tau") counts
// minutes by how much the market trades: one tau minute is one minute of average activity at that time of day, so a
// quiet hour holds fewer tau minutes and a busy one more. The clock is record only: no decision reads it.
// No price anywhere: rates, shares, minutes and counts. No React, no request.
import { arr, num, obj, str } from "./intel";

export const TAU_SCHEMA = "cryptophys.tau-clock-view.v1";
export const TAU_SWITCH = "TAU_CLOCK_MODE";
/** The venue as the page names it (owner rule: no broker name). */
export const TAU_VENUE_TEXT = "EA feed · M1 tick volume";
export const TAU_RECORD_ONLY = "Record only. Nothing reads this clock; it drives no decision.";
export const TAU_HINT =
  "Activity time (tau) counts minutes by how much the market trades rather than by the wall clock. One tau minute is one minute of average activity at that time of day: a busy 15 minutes holds more than 15 tau minutes, a quiet one fewer.";
/** Slots in a day (15 minutes each) and the day roll's slot (22:00 UTC). */
export const SLOTS = 96;
const ROLL_SLOT = 88;

// ---------------------------------------------------------------- the tabs

export type TauTab = "visual" | "setup" | "record";
export const TAU_TABS: readonly (readonly [TauTab, string])[] = [["visual", "Visualisation"], ["setup", "Setup"], ["record", "Record"]];
export const TAU_HREF: Record<TauTab, string> = { visual: "#/tau-clock", setup: "#/tau-clock/setup", record: "#/tau-clock/record" };
export const TAU_SETUP_HREF = "/#/tau-clock/setup";
/** `#/tau-clock/setup` opens Setup, `#/tau-clock/record` Record; any other hash of the page Visualisation. */
export function tauTabOfHash(hash: string): TauTab {
  const m = /^#\/tau-clock\/(setup|record)(?:$|[/?])/.exec(hash);
  return m ? (m[1] as TauTab) : "visual";
}

// ---------------------------------------------------------------- the body's states

export const tauIntelOff = (d: any): boolean => d?.status === "not_found" && d?.reason === "intel_views_off";
/** A good read of the view (not the 404 or the 500 body). */
export const tauReady = (d: any): boolean => d != null && typeof d === "object" && d.status !== "not_found" && d.status !== "error" && (d.schema === TAU_SCHEMA || d.status === "ok");
export const tauModeOf = (d: any): "off" | "record" => (str(obj(d)?.mode) === "record" ? "record" : "off");

/** A null rate's reason, in words. */
export const REASON_TEXT: Record<string, string> = {
  mixed_source: "mixed source: the bar is not from the feed venue",
  no_volume: "no volume in the bar",
  no_baseline: "no seasonal baseline yet",
  no_bar: "no 15m bar of its own"
};
export const reasonText = (r: unknown): string => (str(r) ? REASON_TEXT[r as string] ?? String(r) : "");

/** A study verdict, in words, and its tone (only "tau better" is ok; not shown is grey, not a fault). */
export function verdictOf(v: unknown): { text: string; tone: "ok" | "off" } {
  if (v === "tau_better+live_info") return { text: "tau better + live info", tone: "ok" };
  if (v === "tau_better") return { text: "tau better", tone: "ok" };
  return { text: v === "not_shown" ? "not shown" : str(v) ?? "—", tone: "off" };
}

// ---------------------------------------------------------------- formats

export const fmtRate = (x: unknown): string => (num(x) ? `${x.toFixed(2)}×` : "—");
export const fmtTau = (x: unknown): string => (num(x) ? `${x.toFixed(1)} tau min` : "—");
export const fmtMin = (x: unknown): string => (num(x) ? `${Math.round(x)} min` : "—");
/** "HH:MM" of a UTC slot (slot 88 is 22:00). */
export const slotClock = (slot: number): string => {
  const m = (((slot % SLOTS) + SLOTS) % SLOTS) * 15;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
/** The same slot's start in GMT+7. */
export const slotClockGmt7 = (slot: number): string => slotClock(slot + 28);
/** "21:15 UTC · 04:15 GMT+7" of an ISO time. */
export function bothClocks(isoTime: unknown): string {
  const t = typeof isoTime === "string" ? Date.parse(isoTime) : NaN;
  if (!Number.isFinite(t)) return "—";
  const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  return `${hm(t)} UTC · ${hm(t + 7 * 3_600_000)} GMT+7`;
}
/** "12-11 14:00 UTC · 21:00 GMT+7". */
export function stampOf(isoTime: unknown): string {
  const t = typeof isoTime === "string" ? Date.parse(isoTime) : NaN;
  if (!Number.isFinite(t)) return "—";
  return `${new Date(t).toISOString().slice(5, 10)} ${bothClocks(isoTime)}`;
}

// ---------------------------------------------------------------- the day's clock rate against the seasonal profile

export type DayPoint = { x: number; slot: number; seasonal: number; actual: number | null; rate: number | null; reason: string | null; t: string | null };

/**
 * The day from the 22:00 UTC roll, one point per slot (x 0 is 22:00): the seasonal intensity (the slot's expected share
 * of a day times 96, so 1 is an average slot) and, for each closed bar, today's intensity (its rate times the seasonal
 * one). Both are unitless and share one axis; a slot with no closed bar yet has actual null.
 */
export function dayCurve(day: any): DayPoint[] {
  const profile = arr(obj(day)?.profile);
  if (profile.length !== SLOTS) return [];
  const bySlot = new Map<number, any>();
  for (const b of arr(day.bars)) if (num(b?.slot)) bySlot.set(b.slot, b);
  return Array.from({ length: SLOTS }, (_, x) => {
    const slot = (ROLL_SLOT + x) % SLOTS;
    const seasonal = num(profile[slot]) ? profile[slot] * SLOTS : 0;
    const b = bySlot.get(slot);
    const rate = num(b?.rate) ? b.rate : null;
    return { x, slot, seasonal, actual: rate == null ? null : rate * seasonal, rate, reason: str(b?.reason), t: str(b?.t) };
  });
}

/** The day so far: closed bars, tau against clock minutes, and the bars without a rate. */
export function daySummary(day: any): { bars: number; tau: number | null; clock: number | null; unrated: number; ratio: number | null } {
  const bars = arr(obj(day)?.bars);
  const last = bars[bars.length - 1];
  const tau = num(last?.cum_tau_min) ? last.cum_tau_min : null;
  const clock = num(last?.cum_clock_min) ? last.cum_clock_min : null;
  return { bars: bars.length, tau, clock, unrated: bars.filter((b) => !num(b?.rate)).length, ratio: tau != null && clock ? tau / clock : null };
}

// ---------------------------------------------------------------- tau bars against clock bars

export type TauSize = "15" | "60";
export const TAU_SIZES: readonly TauSize[] = ["15", "60"];
/** One size's tau bars (clock minutes each, oldest first) and their spread; null when the view has none. */
export function tauBarsOf(d: any, size: TauSize): { bars: { end: string; minutes: number }[]; unequal: Record<string, number> | null } | null {
  const tb = obj(d?.tau_bars);
  if (!tb) return null;
  const bars = arr(tb[size]).filter((b) => num(b?.minutes) && str(b?.end)).map((b) => ({ end: b.end as string, minutes: b.minutes as number }));
  const u = obj(obj(d?.unequal)?.[size]);
  return { bars, unequal: u && num(u.count) ? (u as Record<string, number>) : null };
}

// ---------------------------------------------------------------- witness ages

export type WitnessAge = { key: string; min: number | null; tau: number | null };
/** The newest ledger row's witnesses: each one's age in clock minutes and in tau minutes (null: older than the series). */
export function witnessAges(d: any): { at: string | null; rows: WitnessAge[] } {
  const row = arr(obj(d?.ledger)?.rows)[0];
  return {
    at: str(row?.bar_close),
    rows: arr(row?.witnesses).filter((w) => str(w?.key)).map((w) => ({ key: w.key, min: num(w.age_min) ? w.age_min : null, tau: num(w.age_tau_min) ? w.age_tau_min : null }))
  };
}

// ---------------------------------------------------------------- the record

/** The day's bars newest first (the Record tab's first table). */
export const barsNewestFirst = (d: any): any[] => [...arr(obj(d?.day)?.bars)].reverse();
export const ledgerRows = (d: any): any[] => arr(obj(d?.ledger)?.rows);
/** Rows shown at first, and added by each "Show more". */
export const RECORD_PAGE = 24;
