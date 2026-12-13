import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Hint } from "./ui";
import { T } from "../lib/tokens";
import { Heartbeat } from "./Heartbeat";
import type { BeatInput } from "../lib/heartbeat";

// The cockpit kit (owner 2026-12-12: "too much text; a cockpit instrument observing something"): the parts every
// Intelligence and Analytics page builds its instruments from. Faces carry numbers and short codes; words live in
// tooltips (ⓘ, title). Tables open from chips into drawers. Canvas 2D only, still under reduced motion, paused off-screen.

// Status tones (ok, late, fault, off, shadow) and, for results in R only, direction tones (bull green, bear red).
export type Tone = "ok" | "late" | "fault" | "off" | "shadow" | "bull" | "bear";
const TONE_TEXT: Record<Tone, string> = { ok: "text-ok", late: "text-late", fault: "text-fault", off: "text-off", shadow: "text-ghost", bull: "text-bull", bear: "text-bear" };
const TONE_FILL: Record<Tone, string> = { ok: T.okFill, late: T.lateFill, fault: T.faultFill, off: T.offFill, shadow: T.shadowFill, bull: T.bullFill, bear: T.bearFill };
export const toneFill = (t: Tone): string => TONE_FILL[t];

/** A state as a short code and its reason (the reason is the code's tooltip). */
export type Status = { code: string; tone: Tone; why: string };

/** The width an element is drawn at, so an SVG draws at real pixels; `fallback` before a layout. */
export function useWidth<E extends HTMLElement>(fallback = 720) {
  const ref = useRef<E | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || fallback] as const;
}

/** A status code: a lit dot and a short mono code; the reason is its tooltip. */
export function StatusCode({ s, className }: { s: Status; className?: string }) {
  return (
    <span tabIndex={0} role="status" title={s.why} aria-label={s.why} data-status-code={s.code}
      className={clsx("mono inline-flex cursor-help items-center gap-1.5 whitespace-nowrap rounded border border-white/10 bg-black/40 px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wider", TONE_TEXT[s.tone], className)}>
      <span className={clsx("inline-block h-1.5 w-1.5 rounded-full", s.tone === "ok" && "motion-safe:animate-pulse")} style={{ background: TONE_FILL[s.tone], boxShadow: `0 0 6px ${TONE_FILL[s.tone]}` }} />
      {s.code}
    </span>
  );
}

/** An instrument's small label: a few words and its ⓘ. */
export function Label({ children, hint, className }: { children: ReactNode; hint?: string; className?: string }) {
  return <span className={clsx("flex items-center gap-1.5 text-[11px] font-medium text-fg-2", className)}>{children}{hint ? <Hint text={hint} /> : null}</span>;
}

/** One readout: a tiny code and its mono value; the meaning is its tooltip. */
export function Readout({ k, v, why, tone, big = false }: { k: string; v: ReactNode; why: string; tone?: Tone; big?: boolean }) {
  return (
    <span tabIndex={0} title={why} aria-label={`${why} ${typeof v === "string" ? v : ""}`.trim()} data-readout={k}
      className={clsx("mono inline-flex cursor-help whitespace-nowrap", big ? "flex-col gap-0.5" : "items-baseline gap-1.5 text-[10.5px]")}>
      <span className={clsx("tracking-wider text-muted", big && "text-[10px]")}>{k}</span>
      <span className={clsx("font-semibold", big ? "text-[22px] leading-none" : "text-[12px]", tone ? TONE_TEXT[tone] : "text-fg")}>{v}</span>
    </span>
  );
}

/**
 * The cockpit: the page's instruments on one dark glass, above its drawers. `beat`: the page's own polls, for the
 * data-flow heartbeat along its top edge (components/Heartbeat.tsx; it listens to them and sends nothing).
 */
export function Cockpit({ children, id, className, beat, beatLabel }: { children: ReactNode; id: string; className?: string; beat?: readonly BeatInput[]; beatLabel?: string }) {
  return (
    <section className={clsx("glass relative z-10 flex flex-col gap-3 p-3 sm:p-4", className)} data-cockpit={id}>
      {beat?.length ? <Heartbeat polls={beat} label={beatLabel} /> : null}
      {children}
    </section>
  );
}

/** An instrument's bezel: a dark recess with its label (and status) in the top corners. */
export function Bezel({ label, hint, status, children, className, right, ...rest }: { label?: ReactNode; hint?: string; status?: Status | null; children: ReactNode; className?: string; right?: ReactNode; [k: `data-${string}`]: unknown }) {
  return (
    <div className={clsx("relative min-w-0 overflow-hidden rounded-xl border border-white/8 bg-black/40", className)} {...rest}>
      {children}
      {label ? <div className="absolute left-3 top-2.5 z-10"><Label hint={hint}>{label}</Label></div> : null}
      {status || right ? <div className="absolute right-3 top-2.5 z-10 flex items-center gap-2">{right}{status ? <StatusCode s={status} /> : null}</div> : null}
    </div>
  );
}

/** The rail under the instruments: readouts left, chips right; a chip's drawer opens over the cockpit's width. */
export function Rail({ children, chips }: { children: ReactNode; chips?: ReactNode }) {
  return (
    <div className="relative flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/6 pt-3" data-rail>
      {children}
      {chips ? <span className="ml-auto flex flex-wrap items-center justify-end gap-2">{chips}</span> : null}
    </div>
  );
}

/** A chip that opens a drawer (one at a time per rail): tables and long lists live here, closed at first. */
export function DrawerChip({ label, icon, children, group = "drawer", tone = "plain" }: { label: string; icon?: ReactNode; children: ReactNode; group?: string; tone?: "plain" | "evidence" }) {
  const exclusive = { name: group } as Record<string, string>;
  return (
    <details {...exclusive} className="[&_summary::-webkit-details-marker]:hidden" data-drawer={label}>
      <summary className={clsx("chip cursor-pointer list-none select-none",
        tone === "evidence" ? "border-violet-400/30 bg-violet-400/10 text-violet-200 hover:bg-violet-400/15" : "border-white/12 bg-white/5 text-fg-2 hover:bg-white/10 hover:text-fg")}>
        {icon}{label}
      </summary>
      <div className="glass absolute inset-x-0 top-full z-30 mt-2 max-h-[70vh] overflow-auto bg-[#0b0f18]/95 p-4 shadow-2xl shadow-black/60">{children}</div>
    </details>
  );
}

/**
 * One 2D canvas driven by `draw(g, w, h, t, dt)` in CSS pixels: sized to its box at the device's pixel ratio (capped),
 * looping at `fps` only while `animate`, visible on screen, the tab shown and motion not reduced; else one still frame.
 */
export function useCanvas(draw: (g: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => void, { animate, fps = 30, deps = [] as unknown[] }: { animate: boolean; fps?: number; deps?: unknown[] }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!wrap || !canvas || !g) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const coarse = window.matchMedia?.("(pointer: coarse)");
    const t0 = performance.now();
    let w = 0, h = 0, dpr = 1, frame = 0, last = -Infinity, prev = 0, seen = true;
    const rate = () => (window.innerWidth < 768 || coarse?.matches ? Math.min(fps, 24) : fps);
    const paint = (now: number, dt: number) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawRef.current(g, w, h, (now - t0) / 1000, dt);
    };
    const size = () => {
      w = wrap.clientWidth; h = wrap.clientHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    };
    const loop = (now: number) => {
      frame = window.requestAnimationFrame(loop);
      if (now - last < 1000 / rate() - 1) return;
      const dt = Math.min(0.1, (now - (prev || now)) / 1000);
      prev = last = now;
      paint(now, dt);
    };
    const run = () => {
      window.cancelAnimationFrame(frame);
      frame = 0; prev = 0;
      if (animate && seen && !document.hidden && !motion?.matches) frame = window.requestAnimationFrame(loop);
      else paint(performance.now(), 0);
    };
    const onResize = () => { size(); run(); };
    size();
    run();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    ro?.observe(wrap);
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([e]) => { seen = e.isIntersecting; run(); });
    io?.observe(wrap);
    document.addEventListener("visibilitychange", run);
    motion?.addEventListener?.("change", run);
    return () => {
      window.cancelAnimationFrame(frame);
      ro?.disconnect(); io?.disconnect();
      document.removeEventListener("visibilitychange", run);
      motion?.removeEventListener?.("change", run);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, fps, ...deps]);
  return { wrapRef, canvasRef };
}

/** The faint instrument grid behind a canvas (CSS only). */
export const GRID_BG = {
  backgroundImage: [
    "linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px)",
    "linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)"
  ].join(","),
  backgroundSize: "100% 25%, 10% 100%"
} as const;
