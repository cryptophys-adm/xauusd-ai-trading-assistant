import type { ReactNode } from "react";
import { Bezel, GRID_BG, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import { COLUMNS, type Dot, type TracePoint } from "../lib/perfCockpit";

// Performance's instruments (lib/perfCockpit.ts): the equity trace (cumulative R by close time, drawdown below, a
// scanning spark along the line) and the R particle histogram (one dot per closed trade in its R column; green wins,
// red losses, amber break-even). Canvas 2D for the motion; still under reduced motion.

const TRACE_HINT = "Cumulative R of closed trades under the chosen exit policy, by close time over the window; the red band below is the drawdown from the running peak. The interactive chart with each trade is in the Equity drawer.";

export function EquityTrace({ pts, startMs, endMs, status, right }: { pts: TracePoint[]; startMs: number; endMs: number; status: Status; right?: ReactNode }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(900);
  // Narrow: the policy control drops to its own row under the label, so the trace starts lower.
  const narrow = width < 560, H = narrow ? 290 : 310, L = 40, Rm = 12, top = narrow && right ? 84 : 42, ddH = narrow ? 44 : 58, eqB = H - ddH - 30;
  const rs = pts.map((p) => p.r), lo = Math.min(0, ...rs), hi = Math.max(0.5, ...rs);
  const ddLo = Math.min(-0.5, ...pts.map((p) => p.dd));
  const X = (t: number) => L + ((t - startMs) / Math.max(1, endMs - startMs)) * (width - L - Rm);
  const Y = (r: number) => top + (1 - (r - lo) / Math.max(1e-6, hi - lo)) * (eqB - top);
  const D = (d: number) => eqB + 14 + (d / ddLo) * ddH;
  const step = pts.length ? [`M${X(startMs).toFixed(1)},${Y(0).toFixed(1)}`, ...pts.flatMap((p, i) => [`L${X(p.t).toFixed(1)},${Y(i ? pts[i - 1].r : 0).toFixed(1)}`, `L${X(p.t).toFixed(1)},${Y(p.r).toFixed(1)}`]), `L${X(endMs).toFixed(1)},${Y(pts[pts.length - 1].r).toFixed(1)}`].join("") : "";
  const area = step ? `${step}L${X(endMs).toFixed(1)},${Y(lo).toFixed(1)}L${X(startMs).toFixed(1)},${Y(lo).toFixed(1)}Z` : "";
  const dd = pts.length ? [`M${X(startMs).toFixed(1)},${D(0).toFixed(1)}`, ...pts.flatMap((p, i) => [`L${X(p.t).toFixed(1)},${D(i ? pts[i - 1].dd : 0).toFixed(1)}`, `L${X(p.t).toFixed(1)},${D(p.dd).toFixed(1)}`]), `L${X(endMs).toFixed(1)},${D(pts[pts.length - 1].dd).toFixed(1)}`, `L${X(endMs).toFixed(1)},${D(0).toFixed(1)}Z`].join("") : "";
  const last = pts[pts.length - 1];
  const up = (last?.r ?? 0) >= 0, line = up ? T.bullFill : T.bearFill;
  const { wrapRef, canvasRef } = useCanvas((g, w, _h, t) => {
    if (pts.length < 2) return;
    const x0 = L, x1 = w - Rm, Xc = (tt: number) => x0 + ((tt - startMs) / Math.max(1, endMs - startMs)) * (x1 - x0);
    // A scan spark travels the trace left to right; trades it passes flash.
    const f = (t * 0.12) % 1, sx = x0 + f * (x1 - x0);
    let ry = Y(0);
    for (const p of pts) { if (Xc(p.t) <= sx) ry = Y(p.r); else break; }
    const grad = g.createRadialGradient(sx, ry, 0, sx, ry, 22);
    grad.addColorStop(0, up ? "rgba(34,197,94,0.55)" : "rgba(239,68,68,0.55)"); grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad; g.beginPath(); g.arc(sx, ry, 22, 0, Math.PI * 2); g.fill();
    for (const p of pts) {
      const px = Xc(p.t), dist = sx - px;
      if (dist >= 0 && dist < 60) { g.fillStyle = `rgba(230,237,243,${(0.8 * (1 - dist / 60)).toFixed(3)})`; g.beginPath(); g.arc(px, Y(p.r), 2.2, 0, Math.PI * 2); g.fill(); }
    }
  }, { animate: pts.length > 1, deps: [pts, width, startMs, endMs] });
  const days = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
  const steps = Math.min(narrow ? 3 : 6, days);
  const ticks = Array.from({ length: steps + 1 }, (_, i) => startMs + ((endMs - startMs) * i) / steps);
  return (
    <Bezel label="Equity trace" hint={TRACE_HINT} status={status} right={narrow ? undefined : right} data-perf-trace={pts.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label={`Equity ${last ? `${last.r.toFixed(2)}R` : "none"}`}>
          <line x1={L} x2={width - Rm} y1={Y(0)} y2={Y(0)} stroke="rgba(255,255,255,0.24)" strokeDasharray="3 4" />
          {[lo, hi].filter((v) => Math.abs(Y(v) - Y(0)) >= 12).map((v) => <text key={v} x={L - 6} y={Y(v) + 3} textAnchor="end" fontSize={9} fill={T.muted} className="mono">{`${v > 0 ? "+" : ""}${v.toFixed(1)}R`}</text>)}
          <text x={L - 6} y={Y(0) + 3} textAnchor="end" fontSize={9} fill={T.fg2} className="mono">0R</text>
          {area ? <path d={area} fill={line} fillOpacity={0.08} /> : null}
          {step ? <path d={step} fill="none" stroke={line} strokeWidth={1.8} style={{ filter: `drop-shadow(0 0 4px ${line})` }} /> : null}
          {dd ? <path d={dd} fill={T.bearFill} fillOpacity={0.35} stroke={T.bearFill} strokeOpacity={0.6} strokeWidth={1} /> : null}
          <text x={L - 6} y={D(ddLo) + 3} textAnchor="end" fontSize={9} fill={T.muted} className="mono">{`${ddLo.toFixed(1)}R`}</text>
          <text x={L - 6} y={eqB + 17} textAnchor="end" fontSize={8.5} fill={T.muted} letterSpacing={1}>DD</text>
          {ticks.map((tt, i) => <text key={i} x={L + ((tt - startMs) / Math.max(1, endMs - startMs)) * (width - L - Rm)} y={H - 6} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"} fontSize={9} fill={T.muted} className="mono">{new Date(tt).toISOString().slice(5, 10)}</text>)}
          {last ? <circle cx={X(last.t)} cy={Y(last.r)} r={3.5} fill={line} /> : null}
        </svg>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        {narrow && right ? <div className="absolute left-3 right-3 top-10 z-10 flex justify-start">{right}</div> : null}
        {pts.length < 2 ? <div className="mono absolute inset-0 flex items-center justify-center text-[11px] text-slate-500">FEWER THAN 2 CLOSED TRADES</div> : null}
      </div>
    </Bezel>
  );
}

const DIST_HINT = "Each dot is one closed trade under the chosen exit policy, stacked in its R column (losses left, wins right; BE is 0 to +0.2R). Green wins, red losses, amber break-even.";

export function RParticles({ dots, counts, unit }: { dots: Dot[]; counts: number[]; unit: string }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(420);
  const H = width < 560 ? 200 : 310, base = H - 34, top = 48;
  const n = COLUMNS.length, cw = (width - 16) / n;
  const maxC = Math.max(1, ...counts);
  // Dot size so the tallest column fits.
  const per = Math.max(1, Math.floor((cw - 8) / 7)), rows = Math.ceil(maxC / per), sz = Math.max(3, Math.min(7, (base - top) / Math.max(1, rows) - 1.5));
  const colour = (c: number) => (c >= 4 ? T.bullFill : c === 3 ? T.neutralFill : T.bearFill);
  const pos = (d: Dot): [number, number] => {
    const cx = 8 + d.col * cw + cw / 2, i = d.k % per, j = Math.floor(d.k / per);
    return [cx + (i - (Math.min(per, counts[d.col]) - 1) / 2) * (sz + 1.5), base - 4 - j * (sz + 1.5)];
  };
  const { wrapRef, canvasRef } = useCanvas((g, _w, _h, t) => {
    for (const d of dots) {
      const [x, y] = pos(d), wob = Math.sin(t * 1.6 + d.k * 0.9 + d.col) * 0.6;
      g.fillStyle = colour(d.col);
      g.globalAlpha = 0.55 + 0.4 * ((Math.sin(t * 0.8 + d.k * 0.37) + 1) / 2);
      g.beginPath(); g.arc(x + wob, y, sz / 2, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  }, { animate: dots.length > 0, fps: 24, deps: [dots, width] });
  return (
    <Bezel label={`R distribution · ${unit}`} hint={DIST_HINT} data-perf-dots={dots.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label={`${dots.length} closed trades by R`}>
          <line x1={8 + 3 * cw} x2={8 + 3 * cw} y1={top - 8} y2={base} stroke="rgba(255,255,255,0.24)" strokeDasharray="3 4" />
          {COLUMNS.map((c, i) => (
            <g key={c.key}>
              <title>{`${c.label}R: ${counts[i]} trade${counts[i] === 1 ? "" : "s"}`}</title>
              <rect x={8 + i * cw + 2} y={top - 10} width={cw - 4} height={base - top + 12} fill="transparent" />
              <text x={8 + i * cw + cw / 2} y={H - 18} textAnchor="middle" fontSize={9.5} fill={colour(i)} className="mono">{c.label}</text>
              <text x={8 + i * cw + cw / 2} y={H - 5} textAnchor="middle" fontSize={9} fill={T.muted} className="mono">{counts[i]}</text>
            </g>
          ))}
        </svg>
        {!dots.length ? <div className="mono absolute inset-0 flex items-center justify-center text-[11px] text-slate-500">NO CLOSED TRADES</div> : null}
      </div>
    </Bezel>
  );
}
