import { useEffect, useRef, useSyncExternalStore } from "react";
import clsx from "clsx";
import { Sparkles } from "lucide-react";
import {
  ALPHA, AMBIENT_KEY, WELL, ambientOf, breathOf, frameDue, gridLines, profileOf, shouldAnimate, starAt, starsOf, type AmbientPref
} from "../lib/ambient";

// The spacetime ambient behind every page (lib/ambient.ts): decoration only, one 2D canvas, no data and no fetch.
// It replaced the three.js particle mesh. The loop runs only while the tab is visible, motion is not reduced and the
// owner has not turned it off on this device; under reduced motion it draws one still frame.

const EVENT = "nexus-ambient";

function readPref(): AmbientPref {
  try { return ambientOf(window.localStorage.getItem(AMBIENT_KEY)); } catch { return "on"; }
}

/** Store the device preference and tell every listener on this page (the storage event covers other tabs). */
export function setAmbientPref(p: AmbientPref): void {
  try { window.localStorage.setItem(AMBIENT_KEY, p); } catch { /* storage refused: the toggle still flips this page */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: p }));
}

let memo: AmbientPref | null = null;
function subscribe(cb: () => void): () => void {
  const on = (e: Event) => { memo = e instanceof CustomEvent ? ambientOf(e.detail) : readPref(); cb(); };
  window.addEventListener(EVENT, on);
  window.addEventListener("storage", on);
  return () => { window.removeEventListener(EVENT, on); window.removeEventListener("storage", on); };
}
const snapshot = (): AmbientPref => memo ?? (memo = readPref());

/** The device preference, "on" on the server render. */
export function useAmbientPref(): AmbientPref {
  return useSyncExternalStore(subscribe, snapshot, () => "on");
}

/** The still layer: the nebula and the warped grid, drawn once per size on its own canvas (it breathes by a CSS scale). */
function drawStill(c: HTMLCanvasElement, w: number, h: number, dpr: number, step: number): void {
  c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
  const g = c.getContext("2d");
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const blob = (x: number, y: number, r: number, rgb: string, a: number) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgb},${a})`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  blob(w * 0.22, h * 0.7, Math.max(w, h) * 0.45, "112,0,255", ALPHA.nebula);
  blob(w * 0.78, h * 0.3, Math.max(w, h) * 0.4, "0,210,255", ALPHA.nebula * 0.8);
  blob(w * WELL.x, h * WELL.y, Math.min(w, h) * 0.3, "0,210,255", ALPHA.nebula * 0.6);
  g.strokeStyle = `rgba(0,210,255,${ALPHA.grid})`;
  g.lineWidth = 1;
  g.beginPath();
  for (const l of gridLines(w, h, step)) {
    l.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  }
  g.stroke();
  // Fade the grid out toward the bottom, where most of the cards sit.
  g.globalCompositeOperation = "destination-in";
  const fade = g.createLinearGradient(0, 0, 0, h);
  fade.addColorStop(0, "rgba(0,0,0,1)");
  fade.addColorStop(0.55, "rgba(0,0,0,0.75)");
  fade.addColorStop(1, "rgba(0,0,0,0.35)");
  g.fillStyle = fade;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = "source-over";
}

function AmbientCanvas() {
  const stillRef = useRef<HTMLCanvasElement>(null);
  const starRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const still = stillRef.current, canvas = starRef.current;
    const g = canvas?.getContext("2d");
    if (!still || !canvas || !g) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const coarse = window.matchMedia?.("(pointer: coarse)");
    const t0 = performance.now();
    let w = 0, h = 0, dpr = 1, fps = 15, stars = starsOf(0), frame = 0, last = -Infinity;

    const size = () => {
      w = window.innerWidth; h = window.innerHeight;
      const p = profileOf(w, !!coarse?.matches);
      dpr = Math.min(window.devicePixelRatio || 1, p.dprCap); fps = p.fps;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      drawStill(still, w, h, dpr, p.gridStep);
      still.style.transformOrigin = `${WELL.x * 100}% ${WELL.y * 100}%`;
      stars = starsOf(p.stars);
    };
    const draw = (t: number) => {
      still.style.transform = `scale(${breathOf(t).toFixed(4)})`;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = "rgb(190,240,255)";
      for (const st of stars) {
        const p = starAt(st, t, w, h);
        g.globalAlpha = p.a;
        g.fillRect(p.x - st.r / 2, p.y - st.r / 2, st.r, st.r);
      }
      g.globalAlpha = 1;
    };
    const loop = (now: number) => {
      frame = window.requestAnimationFrame(loop);
      if (!frameDue(last, now, fps)) return;
      last = now;
      draw((now - t0) / 1000);
    };
    const run = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      if (shouldAnimate({ hidden: document.hidden, reduced: !!motion?.matches, pref: "on" })) frame = window.requestAnimationFrame(loop);
      else draw((performance.now() - t0) / 1000);
    };
    let resizeFrame = 0;
    const onResize = () => {
      window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => { size(); run(); });
    };
    size();
    run();
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", run);
    motion?.addEventListener?.("change", run);
    coarse?.addEventListener?.("change", onResize);
    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(resizeFrame);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", run);
      motion?.removeEventListener?.("change", run);
      coarse?.removeEventListener?.("change", onResize);
    };
  }, []);

  return (
    <>
      <canvas ref={stillRef} className="absolute inset-0 h-full w-full" data-ambient-still />
      <canvas ref={starRef} className="absolute inset-0 h-full w-full" data-ambient-canvas />
    </>
  );
}

/** The backdrop: the two radial glows always, the canvas while the ambient is on. */
export default function SpacetimeAmbient() {
  const pref = useAmbientPref();
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true" data-ambient={pref}>
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(0,210,255,0.12),transparent_42%),radial-gradient(circle_at_bottom,rgba(112,0,255,0.10),transparent_36%)]" />
      {pref === "on" ? <AmbientCanvas /> : null}
    </div>
  );
}

export const AMBIENT_HINT = "Background motion, decoration only. Stored on this device.";

/** The footer's toggle: a local UI preference, not a feature switch. */
export function AmbientToggleView({ pref, onToggle }: { pref: AmbientPref; onToggle?: () => void }) {
  const on = pref === "on";
  return (
    <button type="button" aria-pressed={on} title={AMBIENT_HINT} onClick={onToggle} data-ambient-toggle={pref}
      className={clsx("inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 hover:text-cyan-200", on ? "text-cyan-300/80" : "text-muted")}>
      <Sparkles className="h-3 w-3" aria-hidden="true" />Ambient<span className="sr-only">{on ? ": on" : ": off"}</span>
    </button>
  );
}

export function AmbientToggle() {
  const pref = useAmbientPref();
  return <AmbientToggleView pref={pref} onToggle={() => setAmbientPref(pref === "on" ? "off" : "on")} />;
}
