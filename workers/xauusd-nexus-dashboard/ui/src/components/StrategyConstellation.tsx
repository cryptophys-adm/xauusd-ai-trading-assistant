import { Bezel, GRID_BG, StatusCode, toneFill, useCanvas, useWidth, type Status } from "./Cockpit";
import { T, rgba } from "../lib/tokens";
import { R_SPAN, fmtPc, fmtR, type Star } from "../lib/strategyCockpit";

// Strategy Agents' hero: the constellation (lib/strategyCockpit.ts). An SVG face (rings, stars, names) over a canvas
// of particles: each agent with a record streams to the core, a live one bright and at its fill rate, a shadow one faint.

const HINT = "Each star is one strategy agent. Distance from the core: its mean R per setup (dashed ring 0 R, rim +0.4 R, core −0.4 R). Size: its setups. Cyan live, violet shadow, amber suspended, grey off. A double ring is armed; the line to the core is the agent the latest decision used. Particles stream at the agent's fill rate.";
const RGB: Record<Star["tone"], string> = { ok: "34,211,238", shadow: "167,139,250", late: "251,191,36", off: "148,163,184" };

export function Constellation({ stars, armed, chosen, status }: { stars: Star[]; armed: string[]; chosen: string | null; status: Status }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(900);
  const H = width < 640 ? 340 : 470;
  const cx = width / 2, cy = H / 2 + 6, R = Math.min(width / 2 - 70, H / 2 - 40);
  const at = (s: Star, r = s.r): [number, number] => [cx + R * r * Math.sin((s.deg * Math.PI) / 180), cy - R * r * Math.cos((s.deg * Math.PI) / 180)];
  const flowing = stars.filter((s) => !s.hollow && s.tone !== "off");
  const { wrapRef, canvasRef } = useCanvas((g, w, h, t) => {
    const ccx = w / 2, ccy = h / 2 + 6, RR = Math.min(w / 2 - 70, h / 2 - 40);
    for (const s of flowing) {
      const [sx, sy] = [ccx + RR * s.r * Math.sin((s.deg * Math.PI) / 180), ccy - RR * s.r * Math.cos((s.deg * Math.PI) / 180)];
      const n = Math.min(14, 2 + Math.round(s.setups / 10));
      const speed = 0.08 + 0.22 * (s.fill ?? 0.4);
      const live = s.tone === "ok";
      for (let k = 0; k < n; k++) {
        if (!live && k % 2) continue;
        const f = (t * speed + k / n) % 1;
        const x = sx + (ccx - sx) * f, y = sy + (ccy - sy) * f;
        const a = (live ? 0.85 : 0.4) * Math.sin(Math.PI * f);
        g.fillStyle = `rgba(${RGB[s.tone]},${a.toFixed(3)})`;
        g.beginPath(); g.arc(x, y, live ? 1.4 : 1, 0, Math.PI * 2); g.fill();
      }
    }
  }, { animate: flowing.length > 0, deps: [stars] });
  const ring = (v: number) => (v - R_SPAN[0]) / (R_SPAN[1] - R_SPAN[0]);
  return (
    <Bezel label="Constellation" hint={HINT} status={status} data-strategy-constellation={stars.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label={`${stars.length} strategy agents by mean R per setup`}>
          <defs>
            <radialGradient id="sc-core"><stop offset="0%" stopColor="rgba(34,211,238,0.35)" /><stop offset="100%" stopColor="rgba(34,211,238,0)" /></radialGradient>
          </defs>
          {[0.25, 0.75, 1].map((v) => <circle key={v} cx={cx} cy={cy} r={R * v} fill="none" stroke={T.dim} strokeOpacity={0.35} />)}
          <circle cx={cx} cy={cy} r={R * ring(0)} fill="none" stroke={T.fg2} strokeOpacity={0.5} strokeDasharray="3 4" />
          <text x={cx + 4} y={cy - R * ring(0) - 4} fontSize={9} fill={T.muted} className="mono">0R</text>
          <text x={cx + 4} y={cy - R - 4} fontSize={9} fill={T.muted} className="mono">+0.4R</text>
          <circle cx={cx} cy={cy} r={26} fill="url(#sc-core)" />
          <circle cx={cx} cy={cy} r={4} fill={T.okFill} />
          {chosen ? (() => { const s = stars.find((x) => x.id === chosen); if (!s) return null; const [x, y] = at(s); return <line x1={cx} y1={cy} x2={x} y2={y} stroke={T.okFill} strokeWidth={1.6} strokeOpacity={0.9} />; })() : null}
          {stars.map((s) => {
            const [x, y] = at(s);
            const fill = toneFill(s.tone);
            const isArmed = armed.includes(s.id);
            const [lx, ly] = at(s, Math.min(1.16, s.r + 0.12));
            return (
              <g key={s.id} data-star={s.id}>
                <title>{`${s.label} · ${s.status} · ${s.setups} setups · mean ${fmtR(s.meanR)} · filled ${fmtPc(s.fill)} · target ${fmtPc(s.target)}${isArmed ? " · armed" : ""}`}</title>
                <circle cx={x} cy={y} r={s.size + 7} fill={rgba(fill, 0.08)} />
                {isArmed ? <><circle cx={x} cy={y} r={s.size + 4} fill="none" stroke={fill} strokeWidth={1.2} /><circle cx={x} cy={y} r={s.size + 7.5} fill="none" stroke={fill} strokeOpacity={0.5} /></> : null}
                <circle cx={x} cy={y} r={s.size} fill={s.hollow ? "transparent" : fill} fillOpacity={s.tone === "off" ? 0.35 : 0.9} stroke={fill} strokeWidth={s.hollow ? 1.2 : 0} />
                <text x={lx} y={ly + 3} textAnchor={Math.abs(lx - cx) < 8 ? "middle" : lx > cx ? "start" : "end"} fontSize={10.5} fill={s.tone === "ok" ? T.fg : T.fg2} className="mono">{s.name}</text>
              </g>
            );
          })}
        </svg>
        {!stars.length && status.code !== "LOADING" ? (
          <div className="pointer-events-none absolute inset-x-4 bottom-4 flex items-center justify-center">
            <span className="mono rounded-md border border-white/10 bg-black/75 px-3 py-1.5 text-[11px] text-slate-300">{status.why}</span>
          </div>
        ) : null}
      </div>
    </Bezel>
  );
}

/** The arm: three slots on a ring (lit when armed), AUTO while none is. */
export function ArmGauge({ armed, max, mode, auto, status }: { armed: number; max: number; mode: string; auto: boolean; status?: Status | null }) {
  const S = 150, c = S / 2, r = 56;
  const seg = (i: number) => {
    const gap = 10, span = (360 - max * gap) / max, a0 = -90 + i * (span + gap) + gap / 2, a1 = a0 + span;
    const p = (a: number) => [c + r * Math.cos((a * Math.PI) / 180), c + r * Math.sin((a * Math.PI) / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0.toFixed(1)},${y0.toFixed(1)}A${r},${r} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  return (
    <div className="flex flex-col items-center gap-1" data-arm-gauge={auto ? "auto" : armed}>
      <svg viewBox={`0 0 ${S} ${S}`} className="h-[150px] w-[150px]" role="img" aria-label={auto ? "No strategy armed: auto" : `${armed} of ${max} armed`}>
        {Array.from({ length: max }, (_, i) => <path key={i} d={seg(i)} fill="none" stroke={i < armed ? T.okFill : T.track} strokeWidth={9} strokeLinecap="round" />)}
        <text x={c} y={c + 2} textAnchor="middle" fontSize={auto ? 22 : 30} fontWeight={600} fill={T.fg} className="mono">{auto ? "AUTO" : `${armed}/${max}`}</text>
        <text x={c} y={c + 20} textAnchor="middle" fontSize={9.5} fill={T.muted} letterSpacing={1.5}>{mode === "off" ? "ARM OFF" : "ARMED"}</text>
      </svg>
      {status ? <StatusCode s={status} /> : null}
    </div>
  );
}
