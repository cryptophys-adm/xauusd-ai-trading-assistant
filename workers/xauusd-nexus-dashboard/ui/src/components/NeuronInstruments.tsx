import { Bezel, GRID_BG, toneFill, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import { kfmt, type Burn, type Cell } from "../lib/neuronCockpit";

// Neuron Budget's instruments (lib/neuronCockpit.ts): the burn gauge (today's neurons on a semicircle, the window's
// average as a tick, the shadow budget as the inner arc) and the fuel cells (one per agent, sparks rising at its burn).

const GAUGE_HINT = "Needle: neurons used so far on the window's last day. White tick: the window's daily average.";

export function BurnGauge({ b, status }: { b: Burn; status: Status }) {
  const S = 300, cx = S / 2, cy = 172, R = 124;
  const ang = (v: number) => Math.PI * (1 - Math.min(1, Math.max(0, v / b.scale)));
  const pt = (a: number, r: number): [number, number] => [cx + r * Math.cos(a), cy - r * Math.sin(a)];
  const arc = (v0: number, v1: number, r: number) => {
    const [x0, y0] = pt(Math.PI * (1 - v0), r), [x1, y1] = pt(Math.PI * (1 - v1), r);
    return `M${x0.toFixed(1)},${y0.toFixed(1)}A${r},${r} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  const frac = (v: number | null) => (v == null ? 0 : Math.min(1, v / b.scale));
  const hot = b.avg != null && b.today != null && b.today > b.avg;
  const [nx, ny] = pt(ang(b.today ?? 0), R - 22);
  const [tx0, ty0] = pt(ang(b.avg ?? 0), R - 13), [tx1, ty1] = pt(ang(b.avg ?? 0), R + 13);
  return (
    <Bezel label="Burn" hint={GAUGE_HINT} status={status} className="flex items-center justify-center p-2" data-neuron-gauge={b.today == null ? "rest" : "live"}>
      <svg viewBox={`0 0 ${S} 220`} className="mt-6 block h-auto w-full max-w-[320px]" role="img" aria-label={`Neurons today ${kfmt(b.today)}, daily average ${kfmt(b.avg)}`}>
        <title>{`${b.day ?? "—"}: ${kfmt(b.today)} neurons so far · ${kfmt(b.avg)} a day on average · scale ${kfmt(b.scale)}`}</title>
        <path d={arc(0, 1, R)} fill="none" stroke={T.track} strokeWidth={14} strokeLinecap="round" />
        <path d={arc(0, Math.max(0.002, frac(b.today)), R)} fill="none" stroke={hot ? T.lateFill : T.okFill} strokeWidth={14} strokeLinecap="round" strokeOpacity={0.85} />
        {Array.from({ length: 21 }, (_, i) => {
          const a = Math.PI * (1 - i / 20), major = i % 5 === 0;
          const [x0, y0] = pt(a, R + 11), [x1, y1] = pt(a, R + (major ? 19 : 15));
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke={major ? T.fg2 : T.dim} strokeWidth={major ? 1.3 : 1} />;
        })}
        {[0, 0.5, 1].map((f) => { const [x, y] = f === 0.5 ? pt(Math.PI / 2, R + 31) : pt(Math.PI * (1 - f), R + 15); return <text key={f} x={x} y={f === 0.5 ? y + 3 : y + 18} textAnchor="middle" fontSize={9.5} fill={T.muted} className="mono">{kfmt(b.scale * f)}</text>; })}
        {b.avg != null ? <line x1={tx0} y1={ty0} x2={tx1} y2={ty1} stroke={T.fg} strokeWidth={2.2} /> : null}
        <line x1={cx} y1={cy} x2={nx} y2={ny} stroke={b.today == null ? T.dim : T.fg} strokeWidth={2.4} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={6} fill={T.panel} stroke={T.fg2} strokeWidth={1.5} />
        <text x={cx} y={cy + 34} textAnchor="middle" fontSize={34} fontWeight={600} fill={b.today == null ? T.dim : T.fg} className="mono">{kfmt(b.today)}</text>
        <text x={cx} y={cy + 47} textAnchor="middle" fontSize={9} fill={T.muted} letterSpacing={1.5}>NEURONS TODAY</text>
      </svg>
    </Bezel>
  );
}

const CELLS_HINT = "One cell per agent. Height: its share of all neurons in the window. Sparks rise at its neurons per day. Lamp: its 30-day hit rate against the allocation rules (cyan at or above the promote bar, amber between, red below the demote bar with enough scored calls, grey unscored). A violet outline is an agent in shadow.";

export function FuelCells({ cells, status }: { cells: Cell[]; status?: Status | null }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(800);
  const H = 300, TOP = 56, BOT = 46, n = Math.max(1, cells.length);
  const gap = Math.max(6, Math.min(18, width / n / 4)), cw = Math.max(14, (width - 24 - gap * (n - 1)) / n);
  const maxShare = Math.max(0.05, ...cells.map((c) => c.share));
  const xOf = (i: number) => 12 + i * (cw + gap);
  const hOf = (c: Cell) => Math.max(3, (c.share / maxShare) * (H - TOP - BOT));
  const maxPer = Math.max(1, ...cells.map((c) => c.perDay));
  const { wrapRef, canvasRef } = useCanvas((g, w, h, t) => {
    const nn = Math.max(1, cells.length), gp = Math.max(6, Math.min(18, w / nn / 4)), cww = Math.max(14, (w - 24 - gp * (nn - 1)) / nn);
    cells.forEach((c, i) => {
      const top = h - BOT - Math.max(3, (c.share / maxShare) * (h - TOP - BOT));
      const burn = c.perDay / maxPer, sparks = Math.round(3 + 14 * burn), speed = 14 + 46 * burn;
      for (let k = 0; k < sparks; k++) {
        const ph = (k * 0.6180339887) % 1, life = (t * speed / 60 + ph) % 1;
        const x = 12 + i * (cww + gp) + cww * (0.15 + 0.7 * ((k * 0.381966) % 1)) + Math.sin(t * 2 + k) * 1.5;
        const y = top - 4 - life * Math.min(top - TOP + 30, 90);
        const a = (1 - life) * (c.live ? 0.75 : 0.4);
        g.fillStyle = c.live ? `rgba(34,211,238,${a.toFixed(3)})` : `rgba(167,139,250,${a.toFixed(3)})`;
        g.fillRect(x, y, 1.6, 1.6);
      }
    });
  }, { animate: cells.length > 0, deps: [cells] });
  return (
    <Bezel label="Fuel cells" hint={CELLS_HINT} status={status} data-neuron-cells={cells.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label="Neurons per agent">
          {cells.map((c, i) => {
            const x = xOf(i), h = hOf(c), y = H - BOT - h, fill = toneFill(c.tone);
            return (
              <g key={c.agent} data-cell={c.agent}>
                <title>{c.why}</title>
                <rect x={x} y={TOP} width={cw} height={H - TOP - BOT} rx={4} fill="rgba(255,255,255,0.025)" stroke={c.live ? "rgba(255,255,255,0.06)" : T.shadowFill} strokeOpacity={c.live ? 1 : 0.55} strokeDasharray={c.live ? undefined : "3 3"} />
                <rect x={x + 2} y={y} width={cw - 4} height={h} rx={3} fill={c.live ? T.okFill : T.shadowFill} fillOpacity={0.55} />
                <rect x={x + 2} y={y} width={cw - 4} height={2} fill={c.live ? T.ok : T.shadow} />
                <circle cx={x + cw / 2} cy={H - BOT + 12} r={3.5} fill={fill} style={{ filter: `drop-shadow(0 0 4px ${fill})` }} />
                <text x={x + cw / 2} y={H - BOT + 30} textAnchor="middle" fontSize={cw < 34 ? 8.5 : 10} fill={c.live ? T.fg2 : T.shadow} className="mono">{cw < 34 ? c.agent.slice(0, 4) : c.agent.slice(0, 10)}</text>
                <text x={x + cw / 2} y={y - 6} textAnchor="middle" fontSize={cw < 34 ? 8.5 : 10} fill={T.fg} className="mono">{`${Math.round(c.share * 100)}%`}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </Bezel>
  );
}
