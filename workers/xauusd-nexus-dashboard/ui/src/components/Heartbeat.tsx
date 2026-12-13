import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { T } from "../lib/tokens";
import { localNow, wallOf } from "../lib/pollState";
import { BEAT0, PULSE, STALE_EVERY_S, beatStep, beatView, type BeatInput, type BeatKind, type BeatState, type BeatTone } from "../lib/heartbeat";

// The data-flow heartbeat (lib/heartbeat.ts): a slim trace along the top of a cockpit. A pulse crosses it each time
// one of the page's own polls returns: a bright spike for new data, a soft one for the same data again; slow and amber
// once stale; flat red on an error, flat grey when the view is off. It listens to the polls the page already runs
// and sends no request. Canvas 2D; a still line and lamp under reduced motion; paused off-screen and in a hidden tab.

const FILL: Record<BeatTone, string> = { ok: T.okFill, late: T.lateFill, fault: T.faultFill, off: T.offFill };
const TEXT: Record<BeatTone, string> = { ok: "text-ok", late: "text-late", fault: "text-fault", off: "text-off" };
const H = 24;

/** One ECG beat at offset u (px from the spike): P, Q, R, S and T waves as gaussians; R peaks at 1. */
function ecg(u: number): number {
  const g = (c: number, w: number, a: number) => a * Math.exp(-((u - c) * (u - c)) / (2 * w * w));
  return g(-17, 3.2, 0.14) + g(-4, 1.3, -0.14) + g(0, 1.5, 1) + g(4.2, 1.6, -0.3) + g(15, 4, 0.24);
}

type Live = { t0: number; kind: "fresh" | "same" | "stale" };

const two = (n: number) => String(n).padStart(2, "0");
const both = (ms: number): string => {
  const d = new Date(ms), g = new Date(ms + 7 * 3_600_000);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} UTC · ${two(g.getUTCHours())}:${two(g.getUTCMinutes())} GMT+7`;
};

/** The heartbeat strip over the page's polls (one or more); `label` names the flow in the tooltip. */
export function Heartbeat({ polls, label = "Data flow", className }: { polls: readonly BeatInput[]; label?: string; className?: string }) {
  const [beat, setBeat] = useState<BeatState>(BEAT0);
  const [now, setNow] = useState(() => localNow());
  const inputs = useRef(polls);
  inputs.current = polls;
  // Step when any poll's last good or failed read moved; nothing else re-keys the beat.
  const stamp = polls.map((p) => `${p.lastOk ?? ""}/${p.lastFail ?? ""}`).join("|");
  useEffect(() => { setBeat((s) => beatStep(s, inputs.current)); setNow(localNow()); }, [stamp]);
  const view = beatView(beat, polls, now);

  // The age readout ticks once a second while the tab is visible.
  useEffect(() => {
    let id: ReturnType<typeof setInterval> | null = null;
    const sync = () => {
      if (id) { clearInterval(id); id = null; }
      if (!document.hidden) { setNow(localNow()); id = setInterval(() => setNow(localNow()), 1000); }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => { if (id) clearInterval(id); document.removeEventListener("visibilitychange", sync); };
  }, []);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef<Live[]>([]);
  const kindRef = useRef<BeatKind>(view.kind);
  kindRef.current = view.kind;
  const kick = useRef<() => void>(() => {});

  // A new beat sends a pulse (fresh or same); stale sends its own slow ones from the loop.
  useEffect(() => {
    if (!beat.beats || !beat.last) return;
    if (view.kind !== "fresh" && view.kind !== "same") return;
    live.current.push({ t0: performance.now(), kind: view.kind });
    kick.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat.beats]);

  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!wrap || !canvas || !g) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let w = 0, dpr = 1, frame = 0, seen = true, lastStale = -Infinity;
    const size = () => {
      w = wrap.clientWidth; dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr);
    };
    const toneOf = (k: BeatKind): BeatTone => (k === "fresh" || k === "same" ? "ok" : k === "stale" ? "late" : k === "error" ? "fault" : "off");
    const draw = (nowMs: number) => {
      const kind = kindRef.current, base = H * 0.64, amp = H * 0.55, col = FILL[toneOf(kind)];
      const flat = kind === "error" || kind === "off" || kind === "wait" || !!motion?.matches;
      live.current = flat ? [] : live.current.filter((p) => (nowMs - p.t0) / 1000 < PULSE[p.kind].travel);
      const pos = live.current.map((p) => ({ p, x: -40 + ((nowMs - p.t0) / 1000 / PULSE[p.kind].travel) * (w + 80) }));
      const y = (x: number) => base - pos.reduce((s, q) => s + PULSE[q.p.kind].amp * ecg(x - q.x), 0) * amp;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.lineJoin = "round"; g.lineCap = "round";
      // The conduit: the whole trace, dim (a flat line when nothing beats).
      g.globalAlpha = kind === "wait" ? 0.25 : flat ? 0.75 : 0.3;
      g.strokeStyle = col; g.lineWidth = flat ? 1.2 : 1;
      g.beginPath();
      for (let x = 0; x <= w; x += 1) { if (x === 0) g.moveTo(x, y(x)); else g.lineTo(x, y(x)); }
      g.stroke();
      // Each pulse: its own bright segment with a phosphor trail behind it.
      for (const q of pos) {
        const pul = PULSE[q.p.kind], c = q.p.kind === "stale" ? T.lateFill : T.okFill;
        const grad = g.createLinearGradient(q.x - 90, 0, q.x + 26, 0);
        grad.addColorStop(0, "rgba(0,0,0,0)"); grad.addColorStop(0.75, c); grad.addColorStop(1, c);
        g.globalAlpha = pul.alpha; g.strokeStyle = grad; g.lineWidth = q.p.kind === "fresh" ? 1.7 : 1.2;
        g.shadowColor = c; g.shadowBlur = q.p.kind === "fresh" ? 8 : 3;
        g.beginPath();
        for (let x = Math.max(0, Math.floor(q.x - 90)), first = true; x <= Math.min(w, q.x + 26); x += 1, first = false) { if (first) g.moveTo(x, y(x)); else g.lineTo(x, y(x)); }
        g.stroke();
        g.shadowBlur = 0;
        if (q.x >= 0 && q.x <= w) { g.fillStyle = c; g.beginPath(); g.arc(q.x, y(q.x), q.p.kind === "fresh" ? 2 : 1.4, 0, Math.PI * 2); g.fill(); }
      }
      g.globalAlpha = 1;
    };
    const loop = (t: number) => {
      frame = 0;
      if (kindRef.current === "stale" && (t - lastStale) / 1000 >= STALE_EVERY_S) { lastStale = t; live.current.push({ t0: t, kind: "stale" }); }
      draw(t);
      if (live.current.length || kindRef.current === "stale") frame = window.requestAnimationFrame(loop);
    };
    const run = () => {
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
      if (seen && !document.hidden && !motion?.matches) frame = window.requestAnimationFrame(loop);
      else draw(performance.now());
    };
    kick.current = run;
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
      if (frame) window.cancelAnimationFrame(frame);
      kick.current = () => {};
      ro?.disconnect(); io?.disconnect();
      document.removeEventListener("visibilitychange", run);
      motion?.removeEventListener?.("change", run);
    };
  }, []);

  // A state change (to stale, error, off) redraws the line at once.
  useEffect(() => { kick.current(); }, [view.kind]);

  const fresh = beat.lastFresh == null ? null : wallOf(beat.lastFresh);
  const every = polls.map((p) => p.intervalMs).filter((n) => n > 0);
  const why = [
    `${label}: ${view.why}`,
    fresh != null ? `New data at ${both(fresh)}.` : null,
    every.length ? `Polls every ${Math.round(Math.min(...every) / 1000)}s; this line listens to those reads and sends none.` : "Listens to the page's own reads and sends none.",
  ].filter(Boolean).join(" ");
  return (
    <div tabIndex={0} role="status" title={why} aria-label={why} data-heartbeat={view.kind} data-heartbeat-beats={beat.beats}
      className={clsx("flex min-w-0 cursor-help items-center gap-2", className)}>
      <div ref={wrapRef} className="relative min-w-0 flex-1" style={{ height: H }}>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      </div>
      <span className={clsx("mono inline-flex items-center gap-1.5 whitespace-nowrap text-[10px] font-semibold tracking-wider", TEXT[view.tone])}>
        <span className={clsx("inline-block h-1.5 w-1.5 rounded-full", view.kind === "fresh" && "motion-safe:animate-pulse")} style={{ background: FILL[view.tone], boxShadow: `0 0 6px ${FILL[view.tone]}` }} />
        {view.code}
      </span>
      <span className="mono w-8 whitespace-nowrap text-right text-[10.5px] text-muted" data-heartbeat-age>{view.age ?? "—"}</span>
    </div>
  );
}
