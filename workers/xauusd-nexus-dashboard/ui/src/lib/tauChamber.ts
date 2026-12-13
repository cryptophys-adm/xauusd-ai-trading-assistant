// Intelligence › Activity Clock, the cockpit (owner 2026-12-12 "too much text; a cockpit instrument observing particles"):
// the pure helpers of its instruments over the tau-clock-view.v1 body. The particle chamber's motion follows the latest
// closed bar's clock rate (1.0 is the calm baseline: a slow market drifts, a fast one streams); the dial puts the wall
// clock and activity time on one ring since the 22:00 UTC roll; the status code names the state an instrument rests in.
// No price, no React, no request. components/TauInstruments.tsx draws them.
import { rng } from "./ambient";
import { arr, num, obj, str } from "./intel";

// ---------------------------------------------------------------- the particle chamber

/** How much the chamber draws: a phone or a coarse pointer draws fewer particles at a lower rate. */
export type ChamberBudget = { max: number; fps: number; dprCap: number };
export const CHAMBER_DESKTOP: ChamberBudget = { max: 420, fps: 30, dprCap: 2 };
export const CHAMBER_MOBILE: ChamberBudget = { max: 200, fps: 24, dprCap: 2 };
export const chamberBudgetOf = (width: number, coarse: boolean): ChamberBudget => (width < 768 || coarse ? CHAMBER_MOBILE : CHAMBER_DESKTOP);

/** Pixels a second a mid-depth particle travels at a rate of 1.0. */
export const CALM_SPEED = 34;
/** The rate the chamber clamps to (a rate past 3 streams no faster). */
export const RATE_CLAMP: readonly [number, number] = [0.2, 3];

export type ChamberProfile = {
  state: "run" | "rest";
  /** Particles drawn. */
  count: number;
  /** Pixels a second at mid depth. */
  speed: number;
  /** Streak length in pixels at mid depth. */
  trail: number;
  /** Sideways drift amplitude in pixels: a slow market wanders, a fast one runs straight. */
  wobble: number;
  /** Peak alpha of a particle's head. */
  alpha: number;
};

/** The chamber at a rate: density, speed and streak grow with it; no rate (off, no bar, no baseline) is a chamber at rest. */
export function chamberProfile(rate: number | null | undefined, max: number): ChamberProfile {
  if (!num(rate) || rate <= 0) return { state: "rest", count: Math.round(max * 0.35), speed: 0, trail: 0, wobble: 0, alpha: 0.6 };
  const r = Math.min(RATE_CLAMP[1], Math.max(RATE_CLAMP[0], rate));
  return {
    state: "run",
    count: Math.round(max * Math.min(1, 0.3 + 0.35 * r)),
    speed: CALM_SPEED * r,
    trail: Math.min(56, 4 + 9 * r * r),
    wobble: Math.max(0.6, 8 * (1.4 - Math.min(1.4, r))),
    alpha: Math.min(0.95, 0.5 + 0.2 * r)
  };
}

/** A particle: place in 0..1 of the chamber, depth 0 (far) to 2 (near), its own speed factor and drift phase. */
export type Particle = { x: number; y: number; z: 0 | 1 | 2; v: number; ph: number };
/** Speed, size and alpha by depth: the near layer is faster, thicker and brighter. */
export const DEPTH = { speed: [0.55, 0.85, 1.25], width: [0.8, 1.2, 1.8], alpha: [0.35, 0.6, 1] } as const;

/** Seeded, so a reload fills the same chamber. */
export function particlesOf(n: number, seed = 11): Particle[] {
  const r = rng(seed);
  return Array.from({ length: Math.max(0, Math.floor(n)) }, () => {
    const d = r();
    return { x: r(), y: 0.06 + r() * 0.88, z: (d < 0.5 ? 0 : d < 0.85 ? 1 : 2) as Particle["z"], v: 0.7 + r() * 0.6, ph: r() * Math.PI * 2 };
  });
}

/** A particle's x after dt seconds in a chamber w pixels wide (wraps at the right edge). */
export function stepX(p: Particle, dt: number, speed: number, w: number): number {
  if (w <= 0) return p.x;
  const x = p.x + (dt * speed * p.v * DEPTH.speed[p.z]) / w;
  return x - Math.floor(x);
}

/** Its sideways drift at time t, in pixels. */
export const driftY = (p: Particle, t: number, wobble: number): number => wobble * Math.sin(t * (0.6 + 0.5 * p.v) + p.ph) * (0.6 + 0.2 * p.z);

// ---------------------------------------------------------------- the dial

/** Minutes on the dial's ring: one full turn is a day from the 22:00 UTC roll. */
export const RING_MIN = 1440;

export type Dial = {
  /** Clock minutes and tau minutes since the roll, at the latest closed bar. */
  clock: number | null;
  tau: number | null;
  /** Tau ahead of (positive) or behind (negative) the clock, in minutes. */
  lead: number | null;
  /** Hand angles in degrees, clockwise from the roll at the top. */
  clockDeg: number;
  tauDeg: number;
  /** The latest closed bar's clock rate (null: no rate at that bar). */
  rate: number | null;
  /** When that bar closed. */
  at: string | null;
};

const degOf = (min: number | null): number => (min == null ? 0 : ((min % RING_MIN) / RING_MIN) * 360);

/** The day's two hands at its latest closed bar; both rest at the roll when nothing is recorded. */
export function dialOf(d: any): Dial {
  const bars = arr(obj(d?.day)?.bars);
  const last = bars[bars.length - 1];
  const clock = num(last?.cum_clock_min) ? last.cum_clock_min : null;
  // A day without a baseline counts no tau yet: its zero is not a reading.
  const tau = num(last?.cum_tau_min) && !(last.cum_tau_min === 0 && !num(last?.rate) && last?.reason === "no_baseline") ? last.cum_tau_min : null;
  return {
    clock, tau, lead: clock != null && tau != null ? tau - clock : null,
    clockDeg: degOf(clock), tauDeg: degOf(tau),
    rate: num(last?.rate) ? last.rate : null, at: str(last?.t)
  };
}

/** A signed whole number of minutes: "+81", "−12", "0". */
export const signedMin = (x: number | null): string => (x == null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(Math.round(x))}`);

// ---------------------------------------------------------------- the status code

export type TauStatus = { code: string; tone: "ok" | "late" | "off"; why: string };

/** The state the instruments rest in, as a short code and its reason (the reason is the code's tooltip). */
export function tauStatusOf(d: any): TauStatus {
  const setup = obj(d?.setup);
  const bars = arr(obj(d?.day)?.bars);
  const last = bars[bars.length - 1];
  if (str(d?.mode) !== "record") return { code: "OFF", tone: "off", why: "Off: nothing recorded. TAU_CLOCK_MODE is off on the AI Worker." };
  if (setup?.baseline === "insufficient") {
    const n = num(setup.baseline_days) ? setup.baseline_days : 0, need = num(setup.baseline_days_min) ? setup.baseline_days_min : 5;
    return { code: `BASE ${n}/${need}`, tone: "late", why: `Baseline ${n} of ${need} days: the seasonal profile needs more trading days before rates are computed.` };
  }
  if (setup?.venue_ok === false) return { code: "SRC MIX", tone: "late", why: "Mixed source: the latest closed bar is not from the feed venue, so its rate is not computed." };
  if (!last) return { code: "IDLE", tone: "off", why: "No closed 15m bar yet today." };
  if (!num(last.rate)) return { code: last.reason === "no_volume" ? "NO VOL" : "NO RATE", tone: "late", why: `The latest closed bar has no rate${str(last.reason) ? ` (${String(last.reason).replace(/_/g, " ")})` : ""}.` };
  return { code: "REC", tone: "ok", why: "Recording: each closed 15m bar moves the clock. Record only; nothing reads it." };
}
