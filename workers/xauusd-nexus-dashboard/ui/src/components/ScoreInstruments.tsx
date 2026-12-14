import { Bezel, GRID_BG, toneFill, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import { pc, type Dial } from "../lib/scorecardCockpit";

// Signal Scorecards' instrument cluster (lib/scorecardCockpit.ts): one dial per agent, banked by room. The arc is its
// 30-day accuracy (white tick at 50 %), the needle its crowd weight (straight up = x1), and the particles orbiting it
// its decisive calls (more calls, more particles; a heavier weight, a faster orbit).

const CLUSTER_HINT = "One dial per agent, banked by room, heaviest crowd weight first. Arc: 30-day accuracy (cyan 55 % or more, red under 45 %, grey between; white tick at 50 %). Needle: crowd weight, straight up at x1. Orbit: decisive calls. Scores come from prices only.";

export type Bank = { key: string; title: string; dials: Dial[] };

const SWEEP = (Math.PI * 4) / 3, A0 = Math.PI / 2 + Math.PI / 6; // 240° from lower-left, clockwise
const shortDialLabel = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

export function HitCluster({ banks, status, weightRange }: { banks: Bank[]; status: Status; weightRange: [number, number] }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(900);
  const cell = width < 560 ? 76 : 104, R = width < 560 ? 21 : 28;
  const cols = Math.max(1, Math.floor((width - 16) / cell));
  const HEAD = 26;
  // Layout: each bank a heading then rows of cells.
  const layout = () => {
    let y = 40;
    const out: { bank: Bank; y: number; cells: { d: Dial; x: number; y: number }[] }[] = [];
    for (const bank of banks) {
      if (!bank.dials.length) continue;
      const top = y;
      y += HEAD;
      const cells = bank.dials.map((d, i) => ({ d, x: 8 + (i % cols) * cell + cell / 2, y: y + Math.floor(i / cols) * (cell + 8) + cell / 2 - 6 }));
      y += Math.ceil(bank.dials.length / cols) * (cell + 8) + 6;
      out.push({ bank, y: top, cells });
    }
    return { out, H: Math.max(140, y) };
  };
  const { out, H } = layout();
  const [w0, w1] = weightRange;
  const wFrac = (w: number) => Math.min(1, Math.max(0, (w - w0) / Math.max(1e-6, w1 - w0)));
  const maxCalls = Math.max(1, ...banks.flatMap((b) => b.dials.map((d) => d.calls)));
  const { wrapRef, canvasRef } = useCanvas((g, _w, _h, t) => {
    for (const b of out) for (const c of b.cells) {
      const k = Math.round(2 + 12 * Math.sqrt(c.d.calls / maxCalls)), speed = 0.25 + 0.6 * (c.d.weight == null ? 0.3 : wFrac(c.d.weight));
      const col = c.d.tone === "ok" ? "34,211,238" : c.d.tone === "fault" ? "251,113,133" : "148,163,184";
      for (let i = 0; i < k; i++) {
        const a = t * speed + (i / k) * Math.PI * 2, rr = R + 7 + Math.sin(t * 1.3 + i) * 1.2;
        g.fillStyle = `rgba(${col},${(0.25 + 0.5 * ((i * 0.618) % 1)).toFixed(3)})`;
        g.fillRect(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr * 0.92, 1.5, 1.5);
      }
    }
  }, { animate: out.length > 0, deps: [banks, width] });
  const arc = (cx: number, cy: number, r: number, f: number) => {
    const a1 = A0 + SWEEP * Math.min(0.9999, Math.max(0.0001, f));
    return `M${(cx + r * Math.cos(A0)).toFixed(1)},${(cy + r * Math.sin(A0)).toFixed(1)}A${r},${r} 0 ${SWEEP * f > Math.PI ? 1 : 0} 1 ${(cx + r * Math.cos(a1)).toFixed(1)},${(cy + r * Math.sin(a1)).toFixed(1)}`;
  };
  return (
    <Bezel label="Instrument cluster" hint={CLUSTER_HINT} status={status} data-score-cluster={banks.reduce((n, b) => n + b.dials.length, 0)}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label="Agent accuracy dials">
          {out.map(({ bank, y, cells }) => (
            <g key={bank.key} data-bank={bank.key}>
              <text x={10} y={y + 15} fontSize={10} fill={T.muted} letterSpacing={1.4} className="mono">{bank.title.toUpperCase()}</text>
              <line x1={10 + bank.title.length * 7.4 + 8} x2={width - 10} y1={y + 11} y2={y + 11} stroke="rgba(255,255,255,0.07)" />
              {cells.map(({ d, x, y: cy }) => {
                const fill = toneFill(d.tone);
                const half = A0 + SWEEP * 0.5;
                const na = d.weight == null ? null : A0 + SWEEP * wFrac(d.weight);
                return (
                  <g key={d.id} data-dial={d.id}>
                    <title>{d.why}</title>
                    <path d={arc(x, cy, R, 1)} fill="none" stroke={T.track} strokeWidth={5} strokeLinecap="round" />
                    {d.acc != null ? <path d={arc(x, cy, R, d.acc)} fill="none" stroke={fill} strokeWidth={5} strokeLinecap="round" style={{ filter: d.tone === "ok" ? `drop-shadow(0 0 3px ${fill})` : undefined }} /> : null}
                    <line x1={x + (R - 5) * Math.cos(half)} y1={cy + (R - 5) * Math.sin(half)} x2={x + (R + 4) * Math.cos(half)} y2={cy + (R + 4) * Math.sin(half)} stroke={T.fg} strokeWidth={1.2} />
                    {na != null ? <line x1={x} y1={cy} x2={x + (R - 9) * Math.cos(na)} y2={cy + (R - 9) * Math.sin(na)} stroke={T.fg2} strokeWidth={1.3} strokeLinecap="round" strokeOpacity={0.7} /> : null}
                    <circle cx={x} cy={cy} r={2} fill={T.fg2} />
                    <text x={x} y={cy + R - 2} textAnchor="middle" fontSize={R < 25 ? 10 : 11.5} fontWeight={600} fill={d.acc == null ? T.dim : T.fg} className="mono">{d.acc == null ? "—" : `${Math.round(d.acc * 100)}`}</text>
                    <text x={x} y={cy + R + 14} textAnchor="middle" fontSize={9} fill={T.fg2} className="mono">{shortDialLabel(d.label, R < 25 ? 10 : 13)}</text>
                    <text x={x} y={cy + R + 25} textAnchor="middle" fontSize={8.5} fill={d.weight == null ? T.dim : d.weight > 1.1 ? T.ok : d.weight < 0.9 ? T.fault : T.muted} className="mono">{d.weight == null ? d.calls.toLocaleString("en-US") : `x${d.weight.toFixed(3)}`}</text>
                  </g>
                );
              })}
            </g>
          ))}
        </svg>
        {!out.length ? <div className="mono absolute inset-0 flex items-center justify-center text-[11px] text-slate-500">NO SCORED CALLS</div> : null}
      </div>
    </Bezel>
  );
}

/** The window's accuracy as one big readout with its spread (min · median · max) as a strip. */
export function AccuracyStrip({ dials }: { dials: Dial[] }) {
  const xs = dials.map((d) => d.acc).filter((x): x is number => x != null).sort((a, b) => a - b);
  if (!xs.length) return null;
  const lo = 0.3, hi = 0.7, f = (v: number) => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))}%`;
  return (
    <div className="relative mt-1 h-6" data-score-strip title={`Accuracy spread over ${xs.length} scored agents: ${pc(xs[0])} to ${pc(xs[xs.length - 1])}, median ${pc(xs[Math.floor((xs.length - 1) / 2)])}`}>
      <div className="absolute inset-x-0 top-1/2 h-px bg-white/10" />
      <div className="absolute top-0 bottom-0 w-px bg-white/50" style={{ left: f(0.5) }} />
      {xs.map((v, i) => <span key={i} className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: f(v), background: toneFill(v >= 0.55 ? "ok" : v < 0.45 ? "fault" : "off"), opacity: 0.85 }} />)}
      <span className="mono absolute -bottom-2 left-0 text-[8.5px] text-slate-500">30%</span>
      <span className="mono absolute -bottom-2 text-[8.5px] text-slate-400" style={{ left: f(0.5), transform: "translateX(-50%)" }}>50%</span>
      <span className="mono absolute -bottom-2 right-0 text-[8.5px] text-slate-500">70%</span>
    </div>
  );
}
