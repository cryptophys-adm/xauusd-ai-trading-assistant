// The spacetime ambient (owner 2026-12-12 "Kerjakan", on the Orchestrator-accepted spec): the backdrop behind every
// page, decoration only. A deep field (a faint violet-cyan nebula and slowly drifting stars) over a faint spacetime grid
// that curves into a fixed well and breathes. Nothing here reads data: no price, ATR, stance or state moves it.
// Pure helpers; components/SpacetimeAmbient.tsx draws them on one 2D canvas. The owner turns it off on this device
// (localStorage, not a feature switch).

/** The device preference: "on" unless the owner turned it off here. */
export const AMBIENT_KEY = "nexus.ambient";
export type AmbientPref = "on" | "off";
export const ambientOf = (v: string | null | undefined): AmbientPref => (v === "off" ? "off" : "on");

/** Upper bounds on opacity, so text on the glass cards keeps its contrast. */
export const ALPHA = { star: 0.55, grid: 0.07, nebula: 0.1 } as const;

/** How much to draw: a phone or a coarse pointer draws less, at a lower rate and pixel ratio. */
export type AmbientProfile = { stars: number; gridStep: number; dprCap: number; fps: number };
// The motion is slow (the nearest stars move about 6 px a second), so a low rate is enough, and every frame behind the
// glass cards also re-blurs them: the rate is the main cost.
export const DESKTOP: AmbientProfile = { stars: 220, gridStep: 64, dprCap: 1.5, fps: 15 };
export const MOBILE: AmbientProfile = { stars: 90, gridStep: 128, dprCap: 1, fps: 10 };
export const profileOf = (width: number, coarse: boolean): AmbientProfile => (width < 768 || coarse ? MOBILE : DESKTOP);

/** A frame is drawn only once its interval has passed (the cap), with 1 ms slack for the display's own timing. */
export const frameDue = (lastMs: number, nowMs: number, fps: number): boolean => nowMs - lastMs >= 1000 / fps - 1;

/** Whether the loop runs at all: not while the tab is hidden, under reduced motion or with the ambient off. */
export const shouldAnimate = (s: { hidden: boolean; reduced: boolean; pref: AmbientPref }): boolean => !s.hidden && !s.reduced && s.pref === "on";

/** A star: position in 0..1 of the viewport, depth 0 (far) to 2 (near), radius in CSS px, base alpha, twinkle phase (null: steady). */
export type Star = { x: number; y: number; z: 0 | 1 | 2; r: number; a: number; tw: number | null };

/** Seeded generator (mulberry32), so a reload draws the same sky and the tests can pin it. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function starsOf(n: number, seed = 7): Star[] {
  const r = rng(seed);
  return Array.from({ length: Math.max(0, Math.floor(n)) }, () => {
    const d = r();
    const z = (d < 0.6 ? 0 : d < 0.88 ? 1 : 2) as Star["z"];
    return { x: r(), y: r(), z, r: [0.6, 0.9, 1.3][z] + r() * 0.3, a: ALPHA.star * [0.45, 0.7, 1][z] * (0.6 + r() * 0.4), tw: r() < 0.15 ? r() * Math.PI * 2 : null };
  });
}

/** Drift in viewport widths per second by depth: the nearest layer takes about four minutes to cross. */
export const DRIFT = [0.0012, 0.0024, 0.0042] as const;
export const TWINKLE_S = 6;
export const BREATH_S = 40;

/** A star's place and alpha at time t (seconds), in CSS px. */
export function starAt(s: Star, t: number, w: number, h: number): { x: number; y: number; a: number } {
  const fx = (s.x + t * DRIFT[s.z]) % 1;
  const a = s.tw == null ? s.a : s.a * (0.65 + 0.35 * Math.sin((t / TWINKLE_S) * Math.PI * 2 + s.tw));
  return { x: fx * w, y: s.y * h, a };
}

/** The grid's breathing: a scale about the well, at most ±1.2 %. */
export const breathOf = (t: number): number => 1 + 0.012 * Math.sin((t / BREATH_S) * Math.PI * 2);

/** The fixed well the grid curves into (fractions of the viewport): top centre, decorative, never data. */
export const WELL = { x: 0.5, y: 0.24 } as const;

/** A grid point pulled toward the well; the pull fades with distance. */
export function warp(x: number, y: number, wx: number, wy: number, scale: number): [number, number] {
  const dx = x - wx, dy = y - wy, d = Math.hypot(dx, dy) + 1;
  const k = (scale * 0.9) / (1 + d / (scale * 0.35));
  return [x - (dx / d) * k, y - (dy / d) * k + k * 0.35];
}

/** The grid as polylines in CSS px, warped toward the well: built once per size, then cached on a canvas. */
export function gridLines(w: number, h: number, step: number): [number, number][][] {
  const wx = w * WELL.x, wy = h * WELL.y, scale = Math.min(w, h) * 0.22, seg = Math.max(16, step / 3), lines: [number, number][][] = [];
  const pad = step * 2;
  for (let x = -pad; x <= w + pad; x += step) {
    const l: [number, number][] = [];
    for (let y = -pad; y <= h + pad; y += seg) l.push(warp(x, y, wx, wy, scale));
    lines.push(l);
  }
  for (let y = -pad; y <= h + pad; y += step) {
    const l: [number, number][] = [];
    for (let x = -pad; x <= w + pad; x += seg) l.push(warp(x, y, wx, wy, scale));
    lines.push(l);
  }
  return lines;
}
