import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { FlaskConical } from "lucide-react";
import { Hint } from "./ui";
import { T, rgba } from "../lib/tokens";
import { SLOTS, TAU_SIZES, bothClocks, fmtRate, reasonText, slotClock, slotClockGmt7, tauBarsOf, type DayPoint, type TauSize, type WitnessAge } from "../lib/tauClock";
import {
  CHAMBER_DESKTOP, DEPTH, chamberBudgetOf, chamberProfile, driftY, particlesOf, signedMin, stepX, type Dial, type Particle, type TauStatus
} from "../lib/tauChamber";

// The Activity Clock's cockpit instruments (lib/tauChamber.ts): the particle chamber (one 2D canvas, motion by the latest
// clock rate), the dial (the wall clock and activity time on one ring since the 22:00 UTC roll), the session trace,
// the witness bars and the tau-bar pulse. Words live in tooltips; the faces carry numbers and short codes. No price.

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

const TONE_TEXT = { ok: "text-ok", late: "text-late", off: "text-off" } as const;
const TONE_DOT = { ok: T.okFill, late: T.lateFill, off: T.offFill } as const;

/** A status code: a lit dot and a short mono code; the reason is its tooltip. */
export function StatusCode({ s, className }: { s: TauStatus; className?: string }) {
  return (
    <span tabIndex={0} role="status" title={s.why} aria-label={s.why} data-tau-status={s.code}
      className={clsx("mono inline-flex cursor-help items-center gap-1.5 rounded border border-white/10 bg-black/40 px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wider", TONE_TEXT[s.tone], className)}>
      <span className={clsx("inline-block h-1.5 w-1.5 rounded-full", s.tone === "ok" && "animate-pulse")} style={{ background: TONE_DOT[s.tone], boxShadow: `0 0 6px ${TONE_DOT[s.tone]}` }} />
      {s.code}
    </span>
  );
}

/** An instrument's small label: a few words and its ⓘ. */
export function Label({ children, hint, className }: { children: ReactNode; hint?: string; className?: string }) {
  return <span className={clsx("flex items-center gap-1.5 text-[11px] font-medium text-fg-2", className)}>{children}{hint ? <Hint text={hint} /> : null}</span>;
}

// ---------------------------------------------------------------- the particle chamber

const CHAMBER_HINT = "Particles move at the latest closed 15m bar's clock rate. 1.0 is an average bar for that time of day: below it the field drifts and wanders, above it the field streams. Grey and still: no rate to show.";

/** The chamber: particles at the latest clock rate; at rest (grey, still) when there is no rate. */
export function Chamber({ rate, status, at }: { rate: number | null; status: TauStatus; at: string | null }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prof = chamberProfile(rate, CHAMBER_DESKTOP.max);

  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!wrap || !canvas || !g) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const coarse = window.matchMedia?.("(pointer: coarse)");
    const t0 = performance.now();
    let w = 0, h = 0, dpr = 1, fps = 30, p = chamberProfile(rate, CHAMBER_DESKTOP.max), ps: Particle[] = [];
    let frame = 0, last = -Infinity, prev = 0, seen = true;

    const size = () => {
      w = wrap.clientWidth; h = wrap.clientHeight;
      const b = chamberBudgetOf(window.innerWidth, !!coarse?.matches);
      dpr = Math.min(window.devicePixelRatio || 1, b.dprCap); fps = b.fps;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      p = chamberProfile(rate, b.max);
      ps = particlesOf(p.count);
    };
    const draw = (t: number) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.lineCap = "round";
      for (const q of ps) {
        const x = q.x * w, y = q.y * h + driftY(q, t, p.wobble), a = DEPTH.alpha[q.z];
        if (p.state === "rest") {
          g.fillStyle = `rgba(148,163,184,${(p.alpha * a).toFixed(3)})`;
          g.beginPath(); g.arc(x, y, DEPTH.width[q.z] * 0.7, 0, Math.PI * 2); g.fill();
          continue;
        }
        const len = p.trail * DEPTH.speed[q.z] * q.v;
        g.lineWidth = DEPTH.width[q.z];
        g.strokeStyle = `rgba(34,211,238,${(p.alpha * a * 0.22).toFixed(3)})`;
        g.beginPath(); g.moveTo(x - len, y); g.lineTo(x, y); g.stroke();
        g.strokeStyle = `rgba(34,211,238,${(p.alpha * a * 0.55).toFixed(3)})`;
        g.beginPath(); g.moveTo(x - len * 0.35, y); g.lineTo(x, y); g.stroke();
        g.fillStyle = q.z === 2 ? `rgba(207,250,254,${(p.alpha * a).toFixed(3)})` : `rgba(103,232,249,${(p.alpha * a).toFixed(3)})`;
        g.beginPath(); g.arc(x, y, DEPTH.width[q.z] * 0.8, 0, Math.PI * 2); g.fill();
      }
    };
    const loop = (now: number) => {
      frame = window.requestAnimationFrame(loop);
      if (now - last < 1000 / fps - 1) return;
      const dt = Math.min(0.1, (now - (prev || now)) / 1000);
      prev = last = now;
      for (const q of ps) q.x = stepX(q, dt, p.speed, w);
      draw((now - t0) / 1000);
    };
    const run = () => {
      window.cancelAnimationFrame(frame);
      frame = 0; prev = 0;
      if (p.state === "run" && seen && !document.hidden && !motion?.matches) frame = window.requestAnimationFrame(loop);
      else draw((performance.now() - t0) / 1000);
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
  }, [rate]);

  return (
    <div ref={wrapRef} data-tau-chamber={prof.state} data-tau-rate={rate ?? "none"}
      className={clsx("relative h-[210px] min-w-0 overflow-hidden rounded-xl border bg-black/50 sm:h-[300px] lg:h-full lg:min-h-[320px]", prof.state === "run" ? "border-cyan-400/15" : "border-white/8")}
      style={{
        backgroundImage: [
          `radial-gradient(ellipse at 50% 50%, rgba(34,211,238,${prof.state === "run" ? (0.03 + 0.04 * Math.min(2, rate ?? 0)).toFixed(3) : "0.015"}), transparent 68%)`,
          "linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px)",
          "linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)"
        ].join(","),
        backgroundSize: "100% 100%, 100% 25%, 10% 100%"
      }}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-cyan-300/10" aria-hidden="true" />
      <div className="absolute left-3 top-2.5"><Label hint={CHAMBER_HINT}>Chamber</Label></div>
      <div className="absolute right-3 top-2.5"><StatusCode s={status} /></div>
      <div className="mono pointer-events-none absolute bottom-2.5 left-3 text-[10.5px] text-muted">{at ? bothClocks(at) : "—"}</div>
      <div className="mono pointer-events-none absolute bottom-2.5 right-3 text-[10.5px] text-muted">15m</div>
      <span className="sr-only">{rate != null ? `Clock rate ${fmtRate(rate)}` : status.why}</span>
    </div>
  );
}

// ---------------------------------------------------------------- the dial

const DIAL_HINT = "One turn is a day from the 22:00 UTC roll. Grey hand: wall-clock minutes. Cyan hand: activity (tau) minutes. Cyan hand ahead: the day has been busier than usual; behind: quieter. The centre is the latest bar's clock rate.";

/** The two hands on one ring and the clock rate at the centre. */
export function TauDial({ dial, status }: { dial: Dial; status: TauStatus }) {
  const S = 300, c = S / 2, R = c - 16;
  const pos = (deg: number, r: number): [number, number] => [c + r * Math.sin((deg * Math.PI) / 180), c - r * Math.cos((deg * Math.PI) / 180)];
  const live = dial.tau != null && dial.clock != null;
  const ahead = (dial.lead ?? 0) >= 0;
  let arc = "";
  if (live && Math.abs(dial.tauDeg - dial.clockDeg) > 0.4) {
    const [a, b] = ahead ? [dial.clockDeg, dial.tauDeg] : [dial.tauDeg, dial.clockDeg];
    const sweep = ((b - a) % 360 + 360) % 360;
    const [x1, y1] = pos(a, R), [x2, y2] = pos(b, R);
    arc = `M${x1.toFixed(2)},${y1.toFixed(2)}A${R},${R} 0 ${sweep > 180 ? 1 : 0} 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
  }
  const needle = (deg: number, color: string, w: number, inner: number, key: string) => {
    const [x1, y1] = pos(deg, inner), [x2, y2] = pos(deg, R + 7);
    return <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={w} strokeLinecap="round" />;
  };
  const title = live
    ? `Since the 22:00 UTC roll: ${Math.round(dial.clock!)} clock min, ${dial.tau!.toFixed(1)} tau min (${signedMin(dial.lead)}). Latest bar ${bothClocks(dial.at)}.`
    : status.why;
  return (
    <div className="relative flex min-w-0 flex-col items-center justify-center rounded-xl border border-white/8 bg-black/40 p-2" data-tau-dial={live ? "live" : "rest"}>
      <div className="absolute left-3 top-2.5"><Label hint={DIAL_HINT}>Dial</Label></div>
      <svg viewBox={`0 0 ${S} ${S}`} className="block h-auto w-full max-w-[300px]" role="img" aria-label={title}>
        <title>{title}</title>
        <defs>
          <filter id="tau-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
          <radialGradient id="tau-face" cx="50%" cy="50%" r="50%"><stop offset="0%" stopColor="rgba(34,211,238,0.06)" /><stop offset="100%" stopColor="rgba(0,0,0,0)" /></radialGradient>
        </defs>
        <circle cx={c} cy={c} r={R - 10} fill="url(#tau-face)" />
        <circle cx={c} cy={c} r={R} fill="none" stroke={T.track} strokeWidth={8} />
        {Array.from({ length: SLOTS }, (_, i) => {
          const deg = (i / SLOTS) * 360, major = i % 24 === 0, hour = i % 4 === 0;
          const [x1, y1] = pos(deg, R - (major ? 15 : hour ? 10 : 7)), [x2, y2] = pos(deg, R - 5);
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={major ? T.fg2 : T.dim} strokeOpacity={major ? 0.9 : hour ? 0.8 : 0.4} strokeWidth={major ? 1.4 : 1} />;
        })}
        {[0, 24, 48, 72].map((i) => {
          const [x, y] = pos((i / SLOTS) * 360, R - 27);
          return <text key={i} x={x} y={y + 3.5} textAnchor="middle" fontSize={10} fill={T.muted} className="mono">{slotClock(88 + i).slice(0, 2)}</text>;
        })}
        {arc ? <path d={arc} fill="none" stroke={ahead ? T.okFill : T.offFill} strokeOpacity={ahead ? 0.55 : 0.4} strokeWidth={8} strokeLinecap="butt" /> : null}
        {needle(dial.clockDeg, T.offFill, 2, R - 40, "clock")}
        <g filter={live ? "url(#tau-glow)" : undefined}>{needle(dial.tauDeg, live ? T.okFill : T.dim, 2.6, R - 52, "tau")}</g>
        <text x={c} y={c + 6} textAnchor="middle" fontSize={44} fontWeight={600} fill={dial.rate != null ? T.fg : T.dim} className="mono" data-tau-dial-rate>{dial.rate != null ? fmtRate(dial.rate) : "—"}</text>
        <text x={c} y={c + 26} textAnchor="middle" fontSize={10} fill={T.muted} letterSpacing={1.5}>RATE</text>
        <text x={c} y={c + 50} textAnchor="middle" fontSize={13} fill={live ? (ahead ? T.ok : T.off) : T.dim} className="mono">{live ? `Δ ${signedMin(dial.lead)} τ` : status.code}</text>
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- the session trace

const TRACE_HINT = "Today from the 22:00 UTC roll, one point per 15 minutes. Grey band: how busy each slot is on an average day (the seasonal profile). Cyan line: today. Amber ticks: bars without a rate. Hover a slot for its numbers.";

/** Today's intensity over the seasonal band; tiny UTC and GMT+7 ticks only. */
export function SessionTrace({ points, status }: { points: DayPoint[]; status: TauStatus }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const H = 92, TOP = 6, PLOT = 54, W = Math.max(260, width), L = 2, R = 2;
  const has = points.length === SLOTS;
  const top = has ? Math.max(1.5, ...points.map((p) => Math.max(p.seasonal, p.actual ?? 0))) * 1.08 : 2;
  const x = (i: number) => L + (i / (SLOTS - 1)) * (W - L - R);
  const y = (v: number) => TOP + (1 - v / top) * PLOT;
  const band = has ? `${points.map((p, i) => `${i ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.seasonal).toFixed(1)}`).join("")}L${x(SLOTS - 1).toFixed(1)},${y(0).toFixed(1)}L${x(0).toFixed(1)},${y(0).toFixed(1)}Z` : "";
  let line = "", pen = false, lastX: number | null = null, lastY = 0;
  for (const p of has ? points : []) {
    if (p.actual == null) { pen = false; continue; }
    line += `${pen ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.actual).toFixed(1)}`;
    pen = true; lastX = x(p.x); lastY = y(p.actual);
  }
  const step = (W - L - R) / (SLOTS - 1);
  return (
    <div className="min-w-0 rounded-xl border border-white/8 bg-black/40 px-3 pb-1.5 pt-2.5" data-tau-trace={has ? "day" : "none"}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label hint={TRACE_HINT}>Session trace</Label>
        {!has ? <StatusCode s={status} /> : null}
      </div>
      <div ref={ref} className="w-full min-w-0 overflow-hidden" data-tau-chart={has ? "day" : undefined}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Today's clock rate against the seasonal profile" className="block">
          <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke={T.dim} strokeOpacity={0.6} />
          {has ? <path d={band} fill={rgba(T.offFill, 0.13)} /> : null}
          {has ? <line x1={L} x2={W - R} y1={y(1)} y2={y(1)} stroke={T.dim} strokeDasharray="2 4" /> : null}
          {line ? <path d={line} fill="none" stroke={T.okFill} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" /> : null}
          {lastX != null ? <><line x1={lastX} x2={lastX} y1={TOP} y2={y(0)} stroke={T.okFill} strokeOpacity={0.35} /><circle cx={lastX} cy={lastY} r={6} fill={T.okFill} fillOpacity={0.2} /><circle cx={lastX} cy={lastY} r={2.6} fill={T.okFill} /></> : null}
          {(has ? points : []).filter((p) => p.reason).map((p) => <rect key={`r${p.x}`} x={x(p.x) - 1.5} y={y(0) + 2} width={3} height={4} fill={T.lateFill}><title>{`${slotClock(p.slot)} UTC: ${reasonText(p.reason)}`}</title></rect>)}
          {[0, 16, 32, 48, 64, 80, 95].map((i) => {
            const slot = (88 + i) % SLOTS, tx = Math.min(W - 16, Math.max(16, x(i)));
            return (
              <g key={i}>
                <line x1={x(i)} x2={x(i)} y1={y(0)} y2={y(0) + 3} stroke={T.dim} />
                <text x={tx} y={y(0) + 15} textAnchor="middle" fontSize={9} fill={T.muted} className="mono">{slotClock(slot)}</text>
                <text x={tx} y={y(0) + 26} textAnchor="middle" fontSize={8.5} fill={T.dim} className="mono">{slotClockGmt7(slot)}</text>
              </g>
            );
          })}
          {(has ? points : []).map((p) => (
            <rect key={p.x} x={x(p.x) - step / 2} y={TOP} width={step} height={PLOT} fill="transparent">
              <title>{`${slotClock(p.slot)} UTC · ${slotClockGmt7(p.slot)} GMT+7 — expected ${p.seasonal.toFixed(2)}${p.actual != null ? `, today ${p.actual.toFixed(2)} (rate ${fmtRate(p.rate)})` : p.reason ? `, ${reasonText(p.reason)}` : ""}`}</title>
            </rect>
          ))}
        </svg>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- witness bars

const WITNESS_HINT = "How old each signal source's reading was at the latest decision. Grey bar: clock minutes. Cyan bar: activity (tau) minutes. A reading taken through a busy stretch is older in tau than its minutes; one through a quiet stretch, younger.";
const WITNESS_NAME: Record<string, string> = { M15: "15-minute", H1: "1-hour", H4: "4-hour", D1: "daily", W1: "weekly" };

/** Paired thin bars per witness: clock minutes against tau minutes, on one scale. */
export function WitnessBars({ rows, at, status }: { rows: WitnessAge[]; at: string | null; status: TauStatus }) {
  const top = Math.max(1, ...rows.flatMap((r) => [r.min ?? 0, r.tau ?? 0]));
  const bar = (v: number | null, color: string, glow: boolean) => (
    <span className="block h-[3px] w-full rounded-full bg-white/6">
      <span className="block h-full rounded-full" style={{ width: `${v == null ? 0 : Math.max(1.5, (v / top) * 100)}%`, background: color, boxShadow: glow ? `0 0 6px ${color}` : undefined }} />
    </span>
  );
  const none: TauStatus = at ? { code: "NO SOURCE", tone: "off", why: "No signal source with a time at this decision: only signal cards that carry a time are stamped." } : status;
  return (
    <div className="glass flex min-w-0 flex-col gap-3 p-4" data-tau-witness-panel>
      <div className="flex items-center justify-between gap-2">
        <Label hint={WITNESS_HINT}>Signal source age</Label>
        {at ? <span className="mono text-[10.5px] text-muted" title={`Decision at ${bothClocks(at)}`}>{bothClocks(at).slice(0, 9)}</span> : null}
      </div>
      {rows.length ? (
        <div className="flex flex-col gap-2.5" data-tau-witnesses>
          {rows.map((r) => (
            <div key={r.key} className="grid grid-cols-[2.5rem_minmax(0,1fr)_5.5rem] items-center gap-x-3" data-tau-witness={r.key}
              title={`${WITNESS_NAME[r.key] ?? r.key} signal source: ${r.min == null ? "—" : `${Math.round(r.min)} clock min`}, ${r.tau == null ? "older than the series" : `${r.tau.toFixed(1)} tau min`} old`}>
              <span className="mono text-[12px] font-semibold text-fg">{r.key}</span>
              <span className="flex flex-col gap-[5px]">{bar(r.min, rgba(T.offFill, 0.7), false)}{bar(r.tau, T.okFill, true)}</span>
              <span className="mono flex flex-col text-right text-[10.5px] leading-[1.25]">
                <span className="text-fg-2">{r.min == null ? "—" : `${Math.round(r.min)}m`}</span>
                <span className={r.tau == null ? "text-muted" : "text-ok"}>{r.tau == null ? "> series" : `${r.tau.toFixed(1)}τ`}</span>
              </span>
            </div>
          ))}
        </div>
      ) : <div className="flex h-16 items-center justify-center"><StatusCode s={none} /></div>}
    </div>
  );
}

// ---------------------------------------------------------------- the tau-bar pulse

const PULSE_HINT = "Each bar holds the same activity (15 or 60 tau minutes); its height is the clock minutes it took over the last 24 hours. Short cyan bars: busy stretches. Tall grey bars: quiet ones. Amber line: an average bar.";

/** Clock minutes per tau bar over 24 h, with the average line; the spread in tiny mono. */
export function TauPulse({ d, status, initialSize = "60" }: { d: any; status: TauStatus; initialSize?: TauSize }) {
  const [size, setSize] = useState<TauSize>(initialSize);
  const [ref, width] = useWidth<HTMLDivElement>(560);
  const got = tauBarsOf(d, size);
  const bars = got?.bars ?? [];
  const n = Number(size), H = 96, TOP = 4, W = Math.max(240, width);
  const top = Math.max(n * 2, ...bars.map((b) => b.minutes)) * 1.05;
  const y = (v: number) => TOP + (1 - v / top) * (H - TOP - 2);
  const bw = W / Math.max(1, bars.length);
  const u = got?.unequal;
  return (
    <div className="glass flex min-w-0 flex-col gap-2 p-4" data-tau-pulse>
      <div className="flex items-center justify-between gap-2">
        <Label hint={PULSE_HINT}>Tau bars</Label>
        <div role="tablist" aria-label="Tau bar size" className="inline-flex gap-0.5 rounded-md border border-white/10 bg-black/30 p-0.5">
          {TAU_SIZES.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={s === size} onClick={() => setSize(s)}
              className={clsx("mono h-8 rounded px-2.5 text-[11px] font-semibold sm:h-6", s === size ? "bg-white/10 text-fg" : "text-fg-2 hover:text-fg")}>{`${s}τ`}</button>
          ))}
        </div>
      </div>
      {bars.length ? (
        <>
          <div ref={ref} className="w-full min-w-0 overflow-hidden" data-tau-chart={`bars-${size}`}>
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Clock minutes per ${size}-minute tau bar`} className="block">
              {bars.map((b, i) => {
                const busy = b.minutes < n;
                return (
                  <rect key={b.end} x={i * bw + 0.5} y={y(b.minutes)} width={Math.max(1, bw - 1.5)} height={y(0) - y(b.minutes)} rx={1} fill={busy ? T.okFill : T.offFill} fillOpacity={busy ? 0.75 : 0.35}>
                    <title>{`closed ${bothClocks(b.end)}: ${b.minutes} clock min for ${size} tau min`}</title>
                  </rect>
                );
              })}
              <line x1={0} x2={W} y1={y(n)} y2={y(n)} stroke={T.lateFill} strokeOpacity={0.8} strokeDasharray="4 3" />
            </svg>
          </div>
          {u ? (
            <div className="mono flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-muted" data-tau-spread title={`Clock minutes per ${size}-tau-minute bar over 24 h: ${u.count} bars`}>
              <span>p5 <span className="text-fg-2">{u.p5}m</span></span>
              <span>p50 <span className="text-fg">{u.p50}m</span></span>
              <span>p95 <span className="text-fg-2">{u.p95}m</span></span>
              <span>n <span className="text-fg-2">{u.count}</span></span>
            </div>
          ) : null}
        </>
      ) : <div className="flex h-16 items-center justify-center"><StatusCode s={status} /></div>}
    </div>
  );
}

// ---------------------------------------------------------------- the readout rail and the evidence chip

/** One readout: a tiny code and its mono value; the meaning is its tooltip. */
export function Readout({ k, v, why, tone }: { k: string; v: string; why: string; tone?: "ok" | "late" | "off" }) {
  return (
    <span tabIndex={0} title={why} aria-label={`${why} ${v}`} className="mono inline-flex cursor-help items-baseline gap-1.5 whitespace-nowrap text-[10.5px]">
      <span className="tracking-wider text-muted">{k}</span>
      <span className={clsx("text-[12px] font-semibold", tone ? TONE_TEXT[tone] : "text-fg")}>{v}</span>
    </span>
  );
}

/** The evidence behind a chip: a disclosure that opens the study's numbers over the cockpit's width. */
export function EvidenceChip({ children }: { children: ReactNode }) {
  return (
    <details className="group [&_summary::-webkit-details-marker]:hidden" data-tau-evidence-chip>
      <summary className="chip cursor-pointer list-none border-violet-400/30 bg-violet-400/10 text-violet-200 hover:bg-violet-400/15">
        <FlaskConical className="h-3 w-3" aria-hidden="true" />Evidence
      </summary>
      <div className="glass absolute inset-x-0 top-full z-30 mt-2 max-h-[70vh] overflow-auto bg-[#0b0f18]/95 p-4 shadow-2xl shadow-black/60">{children}</div>
    </details>
  );
}
