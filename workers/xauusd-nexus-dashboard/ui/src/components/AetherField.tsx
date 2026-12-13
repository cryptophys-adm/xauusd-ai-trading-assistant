import { Bezel, GRID_BG, toneFill, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import type { Field } from "../lib/aetherCockpit";

// Aether's guardian field (lib/aetherCockpit.ts): the canon at the core, the decision cards per chart on the inner orbit,
// the audited agents on the outer orbit. Particles run from each agent to the core at its 24h message rate (red-tinted
// with its rule breaks) and from the core out to the charts at their card counts. Canvas 2D; still under reduced motion.

const FIELD_HINT = "Core: Aether's canon. Inner orbit: decision cards it keeps per chart (size by count). Outer orbit: the agents it audits over 24h (size by messages; amber with rule breaks, red at or above the warn threshold per 100). Particles: messages flowing in, cards flowing out.";

type Node = { x: number; y: number; r: number };

export function AetherField({ f, status }: { f: Field; status: Status }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(900);
  const H = width < 560 ? 330 : 430;
  const layout = (w: number, h: number) => {
    const sm = w < 560, cx = w / 2, cy = h / 2 + 8, Ro = Math.min(w / 2 - (sm ? 84 : 64), h / 2 - 36), Ri = Ro * (sm ? 0.6 : 0.48);
    const maxM = Math.max(1, ...f.agents.map((a) => a.messages)), maxC = Math.max(1, ...f.charts.map((c) => c.cards));
    const agents: Node[] = f.agents.map((a, i) => {
      const ang = -Math.PI / 2 + (i / Math.max(1, f.agents.length)) * Math.PI * 2;
      return { x: cx + Ro * Math.cos(ang) * (w < 560 ? 1 : 1.25), y: cy + Ro * Math.sin(ang), r: 4 + 9 * Math.sqrt(a.messages / maxM) };
    });
    const charts: Node[] = f.charts.map((c, i) => {
      const ang = -Math.PI / 4 + (i / Math.max(1, f.charts.length)) * Math.PI * 2;
      return { x: cx + Ri * Math.cos(ang), y: cy + Ri * Math.sin(ang), r: (sm ? 9 : 12) + (sm ? 6 : 9) * Math.sqrt(c.cards / maxC) };
    });
    return { cx, cy, Ro, Ri, agents, charts, maxM, maxC };
  };
  const { wrapRef, canvasRef } = useCanvas((g, w, h, t) => {
    const L = layout(w, h);
    // Core halo.
    const halo = g.createRadialGradient(L.cx, L.cy, 0, L.cx, L.cy, L.Ri * 0.9);
    halo.addColorStop(0, "rgba(167,139,250,0.30)"); halo.addColorStop(1, "rgba(167,139,250,0)");
    g.fillStyle = halo; g.beginPath(); g.arc(L.cx, L.cy, L.Ri * 0.9, 0, Math.PI * 2); g.fill();
    // Ambient dust drifting on the outer orbit.
    for (let k = 0; k < 90; k++) {
      const a = t * 0.03 * (1 + (k % 3) * 0.4) + k * 2.399, rr = L.Ri + (L.Ro - L.Ri) * (((k * 0.618) % 1) * 1.1);
      const sx = w < 560 ? 1 : 1.25;
      g.fillStyle = `rgba(148,163,184,${(0.08 + 0.14 * ((k * 0.37) % 1)).toFixed(3)})`;
      g.fillRect(L.cx + Math.cos(a) * rr * sx, L.cy + Math.sin(a) * rr, 1.2, 1.2);
    }
    // Inflow: agent → core.
    f.agents.forEach((a, i) => {
      const n = L.agents[i], rate = a.messages / L.maxM, count = Math.round(8 + 22 * rate);
      const col = a.tone === "fault" ? "251,113,133" : a.tone === "late" ? "252,211,77" : "34,211,238";
      for (let k = 0; k < count; k++) {
        const p = (t * (0.12 + 0.25 * rate) + k / count) % 1, bend = Math.sin(p * Math.PI) * 18 * (k % 2 ? 1 : -1);
        const dx = L.cx - n.x, dy = L.cy - n.y, len = Math.hypot(dx, dy) || 1;
        const x = n.x + dx * p + (-dy / len) * bend * 0.4, y = n.y + dy * p + (dx / len) * bend * 0.4;
        g.fillStyle = `rgba(${col},${(0.2 + 0.6 * Math.sin(Math.PI * p)).toFixed(3)})`;
        g.fillRect(x, y, 1.7, 1.7);
      }
    });
    // Outflow: core → chart, as a slow spiral.
    f.charts.forEach((c, i) => {
      const n = L.charts[i], count = Math.round(5 + 16 * (c.cards / L.maxC));
      for (let k = 0; k < count; k++) {
        const p = (t * 0.18 + k / count) % 1;
        const x = L.cx + (n.x - L.cx) * p + Math.sin(p * 6 + k) * 3, y = L.cy + (n.y - L.cy) * p + Math.cos(p * 6 + k) * 3;
        g.fillStyle = `rgba(196,181,253,${(0.25 + 0.55 * p).toFixed(3)})`;
        g.fillRect(x, y, 1.6, 1.6);
      }
    });
  }, { animate: f.agents.length + f.charts.length > 0, deps: [f, H] });
  const L = layout(width, H);
  return (
    <Bezel label="Guardian field" hint={FIELD_HINT} status={status} data-aether-field={f.agents.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <svg width={width} height={H} className="absolute inset-0" aria-hidden="true">
          <ellipse cx={L.cx} cy={L.cy} rx={L.Ro * (width < 560 ? 1 : 1.25)} ry={L.Ro} fill="none" stroke="rgba(255,255,255,0.06)" />
          <circle cx={L.cx} cy={L.cy} r={L.Ri} fill="none" stroke="rgba(167,139,250,0.18)" strokeDasharray="3 5" />
        </svg>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label="Aether guardian field">
          <g data-aether-core>
            <title>{`Aether canon ${f.canon}`}</title>
            <circle cx={L.cx} cy={L.cy} r={26} fill={T.panel} stroke={T.shadow} strokeWidth={1.6} style={{ filter: `drop-shadow(0 0 10px ${T.shadowFill})` }} />
            <text x={L.cx} y={L.cy - 2} textAnchor="middle" fontSize={9} fill={T.muted} letterSpacing={1.4}>CANON</text>
            <text x={L.cx} y={L.cy + 11} textAnchor="middle" fontSize={12} fill={T.fg} className="mono" fontWeight={600}>{f.canon}</text>
          </g>
          {f.charts.map((c, i) => {
            const n = L.charts[i];
            return (
              <g key={c.key} data-aether-chart={c.key}>
                <title>{c.why}</title>
                <circle cx={n.x} cy={n.y} r={n.r} fill="rgba(167,139,250,0.22)" stroke={T.shadow} strokeOpacity={0.7} />
                <text x={n.x} y={n.y + 3.5} textAnchor="middle" fontSize={9.5} fill={T.fg} className="mono">{c.label}</text>
                <text x={n.x} y={n.y + n.r + 12} textAnchor="middle" fontSize={9} fill={T.muted} className="mono">{c.cards}</text>
              </g>
            );
          })}
          {f.agents.map((a, i) => {
            const n = L.agents[i], fill = toneFill(a.tone), right = n.x >= L.cx;
            return (
              <g key={a.agent} data-aether-agent={a.agent}>
                <title>{a.why}</title>
                <circle cx={n.x} cy={n.y} r={n.r} fill={fill} fillOpacity={0.85} style={{ filter: `drop-shadow(0 0 6px ${fill})` }} />
                <text x={n.x + (right ? n.r + 5 : -n.r - 5)} y={n.y + 3.5} textAnchor={right ? "start" : "end"} fontSize={10} fill={T.fg2} className="mono">{a.agent.slice(0, width < 560 ? 10 : 14)}</text>
              </g>
            );
          })}
        </svg>
        {!f.agents.length && !f.charts.length ? <div className="mono absolute inset-x-0 bottom-3 text-center text-[11px] text-slate-500">NO CARDS · NO AUDIT</div> : null}
      </div>
    </Bezel>
  );
}

const BUDGET_HINT = "Aether's own AI calls made today against its daily limit.";

/** A ring of Aether's AI calls made today against its limit. */
export function BudgetRing({ used, limit }: { used: number | null; limit: number | null }) {
  const S = 200, c = S / 2, R = 78;
  const f = used != null && limit ? Math.min(1, used / limit) : 0;
  const tone = f >= 1 ? T.fault : f >= 0.8 ? T.late : T.okFill;
  const metered = used != null && !limit;
  const a1 = -Math.PI / 2 + Math.PI * 2 * Math.min(0.9999, Math.max(0.0001, f));
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="mx-auto block h-auto w-full max-w-[180px]" role="img" aria-label={`AI calls ${used ?? "—"} of ${limit ?? "—"}`} data-aether-budget>
      <title>{metered ? `Aether's own AI calls made today: ${used}. Metered, no daily limit.` : `${BUDGET_HINT} ${used ?? "—"} of ${limit ?? "—"}.`}</title>
      <circle cx={c} cy={c} r={R} fill="none" stroke={T.track} strokeWidth={10} />
      {metered ? <circle cx={c} cy={c} r={R} fill="none" stroke={T.okFill} strokeOpacity={0.35} strokeWidth={10} strokeDasharray="2 6" /> : null}
      {f > 0 ? <path d={`M${c},${c - R}A${R},${R} 0 ${f > 0.5 ? 1 : 0} 1 ${(c + R * Math.cos(a1)).toFixed(1)},${(c + R * Math.sin(a1)).toFixed(1)}`} fill="none" stroke={tone} strokeWidth={10} strokeLinecap="round" /> : null}
      <text x={c} y={c + 6} textAnchor="middle" fontSize={28} fontWeight={600} fill={T.fg} className="mono">{used ?? "—"}{metered ? null : <tspan fontSize={14} fill={T.muted}>/{limit ?? "—"}</tspan>}</text>
      <text x={c} y={c + 24} textAnchor="middle" fontSize={8.5} fill={T.muted} letterSpacing={1.5}>{metered ? "AI CALLS · NO CAP" : "AI CALLS TODAY"}</text>
    </svg>
  );
}
