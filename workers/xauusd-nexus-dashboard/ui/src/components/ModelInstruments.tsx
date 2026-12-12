import { Bezel, GRID_BG, toneFill, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import type { Ring, Station, Tape } from "../lib/modelCockpit";

// Model Lab's instruments (lib/modelCockpit.ts): the learning loop (four stations on one conduit; particles flow from
// Record onwards and stop at the first station that is not through) and the gate dial (the baseline's four label sets
// as rings, each filled to its live decisions against the gate's minimum).

const LOOP_HINT = "Record → Learn → Validate → Apply. Particles flow while a station is through and pool at the first one that is not: today the loop runs up to the gate.";

export function LearningLoop({ stations, status, tape = [] }: { stations: Station[]; status: Status; tape?: Tape[] }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(820);
  const narrow = width < 560;
  const H = narrow ? 400 : 330;
  // The first station that does not let the flow through (fault, off, or the gate not yet passed).
  const stop = stations.findIndex((s) => s.tone !== "ok");
  const reach = stop < 0 ? stations.length - 1 : stop;
  const posOf = (i: number, w: number, h: number): [number, number] => narrow
    ? [i % 2 ? w * 0.72 : w * 0.28, i < 2 ? h * 0.2 : h * 0.55]
    : [w * (0.11 + i * 0.26), h * 0.36];
  const { wrapRef, canvasRef } = useCanvas((g, w, h, t) => {
    const pts = stations.map((_, i) => posOf(i, w, h));
    const seg = (i: number, f: number): [number, number] => { const [x0, y0] = pts[i], [x1, y1] = pts[i + 1]; return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f]; };
    // Flowing particles along the segments the loop reaches.
    for (let i = 0; i < reach; i++) {
      for (let k = 0; k < 22; k++) {
        const f = ((t * 0.32 + k / 22 + i * 0.13) % 1);
        const [x, y] = seg(i, f);
        const j = Math.sin(t * 3 + k * 1.7) * 2.2;
        g.fillStyle = `rgba(34,211,238,${(0.35 + 0.55 * Math.sin(Math.PI * f)).toFixed(3)})`;
        g.beginPath(); g.arc(x + (narrow ? j : 0), y + (narrow ? 0 : j), 1.5, 0, Math.PI * 2); g.fill();
      }
    }
    // Pooling at the stop: a slow swirl around the station that holds the flow.
    if (stop >= 0) {
      const [cx, cy] = pts[stop];
      const col = stations[stop].tone === "fault" ? "251,113,133" : stations[stop].tone === "late" ? "252,211,77" : stations[stop].tone === "shadow" ? "167,139,250" : "148,163,184";
      for (let k = 0; k < 30; k++) {
        const a = t * (0.5 + (k % 5) * 0.12) + k * 2.4, r = 36 + (k % 7) * 3.2 + Math.sin(t + k) * 2;
        g.fillStyle = `rgba(${col},${(0.25 + 0.45 * ((k * 0.618) % 1)).toFixed(3)})`;
        g.fillRect(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.82, 1.6, 1.6);
      }
    }
  }, { animate: true, deps: [stations, narrow] });
  const pts = stations.map((_, i) => posOf(i, width, H));
  return (
    <Bezel label="Learning loop" hint={LOOP_HINT} status={status} data-model-loop={stop < 0 ? "through" : stations[stop].key}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <svg width={width} height={H} className="absolute inset-0" aria-hidden="true">
          {pts.slice(0, -1).map(([x0, y0], i) => {
            const [x1, y1] = pts[i + 1];
            return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke={i < reach ? "rgba(34,211,238,0.28)" : "rgba(255,255,255,0.08)"} strokeWidth={i < reach ? 3 : 2} strokeDasharray={i < reach ? undefined : "4 5"} />;
          })}
        </svg>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <svg width={width} height={H} className="absolute inset-0" role="img" aria-label="Learning loop">
          {stations.map((s, i) => {
            const [x, y] = pts[i], fill = toneFill(s.tone);
            return (
              <g key={s.key} data-station={s.key} data-station-code={s.code}>
                <title>{`${s.title} · ${s.code}: ${s.why}`}</title>
                <circle cx={x} cy={y} r={27} fill={T.panel} stroke={fill} strokeOpacity={0.85} strokeWidth={1.6} style={{ filter: `drop-shadow(0 0 8px ${fill})` }} />
                <circle cx={x} cy={y} r={20} fill="none" stroke={fill} strokeOpacity={0.25} strokeWidth={5} />
                <text x={x} y={y + 4} textAnchor="middle" fontSize={10.5} fill={fill} className="mono" fontWeight={600}>{s.code}</text>
                <text x={x} y={y - 38} textAnchor="middle" fontSize={10} fill={T.muted} letterSpacing={1.2}>{s.title.toUpperCase()}</text>
                <text x={x} y={y + 54} textAnchor="middle" fontSize={20} fill={T.fg} className="mono" fontWeight={600}>{s.value}</text>
                <text x={x} y={y + 69} textAnchor="middle" fontSize={9.5} fill={T.muted}>{s.sub}</text>
              </g>
            );
          })}
        </svg>
        {tape.some((t) => t.n) ? (
          <div className="absolute inset-x-3 bottom-3 flex flex-col gap-1.5" data-model-tape>
            {tape.map((t) => (
              <div key={t.side} className="flex items-center gap-2">
                <span className="mono w-11 text-[10px] uppercase tracking-wider text-slate-500">{t.side}</span>
                <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-white/5">
                  {t.parts.map((p) => p.n ? <div key={p.k} className="h-full border-r border-black/40 last:border-r-0" style={{ width: `${(p.n / Math.max(1, t.n)) * 100}%`, background: toneFill(p.tone), opacity: 0.8 }} title={`${t.side} ${p.k}: ${p.n} of ${t.n}${p.meanR == null ? "" : ` · mean ${p.meanR > 0 ? "+" : ""}${p.meanR.toFixed(2)}R`}`} /> : null)}
                </div>
                <span className="mono w-10 text-right text-[10px] text-slate-400" title={`Share of ${t.side} decisions that reached the target (tight labels).`}>{t.n ? `${Math.round(((t.parts.find((p) => p.k === "target")?.n ?? 0) / t.n) * 100)}%` : "—"}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Bezel>
  );
}

const DIAL_HINT = "The baseline's gate, one ring per label set (tight/wide × long/short), outside in. Arc: its live AUC from 0.5 (none) to 1 (full); the white tick is the gate's minimum AUC; dashed while it has fewer live decisions than the gate needs. Cyan passes (skill above 0, AUC and p within the gate), amber counts, red has skill at or below 0 after the minimum. Both sides of a set must pass to connect.";

export function GateDial({ rings, center, sub, status }: { rings: Ring[]; center: string; sub: string; status?: Status | null }) {
  const S = 300, c = S / 2;
  const arc = (r: number, f: number) => {
    const a0 = -Math.PI / 2, a1 = a0 + Math.PI * 2 * Math.min(0.9999, Math.max(0.0001, f));
    const [x0, y0] = [c + r * Math.cos(a0), c + r * Math.sin(a0)], [x1, y1] = [c + r * Math.cos(a1), c + r * Math.sin(a1)];
    return `M${x0.toFixed(1)},${y0.toFixed(1)}A${r},${r} 0 ${f > 0.5 ? 1 : 0} 1 ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  return (
    <Bezel label="Gate" hint={DIAL_HINT} status={status} className="flex items-center justify-center p-2" data-model-gate={rings.filter((r) => r.pass).length}>
      <svg viewBox={`0 0 ${S} ${S}`} className="mt-5 block h-auto w-full max-w-[300px]" role="img" aria-label={`Gate ${center}`}>
        {Array.from({ length: 60 }, (_, i) => {
          const a = (i / 60) * Math.PI * 2 - Math.PI / 2, major = i % 15 === 0;
          return <line key={i} x1={c + 136 * Math.cos(a)} y1={c + 136 * Math.sin(a)} x2={c + (major ? 128 : 132) * Math.cos(a)} y2={c + (major ? 128 : 132) * Math.sin(a)} stroke={major ? T.fg2 : T.dim} strokeWidth={major ? 1.3 : 0.8} />;
        })}
        {rings.map((r, i) => {
          const R = 116 - i * 17, fill = toneFill(r.tone);
          return (
            <g key={r.id} data-ring={r.id}>
              <title>{r.why}</title>
              <circle cx={c} cy={c} r={R} fill="none" stroke={T.track} strokeWidth={9} />
              {r.aucFrac > 0 ? <path d={arc(R, r.aucFrac)} fill="none" stroke={fill} strokeWidth={9} strokeLinecap="round" strokeOpacity={0.9} strokeDasharray={r.n < r.min ? "3 3" : undefined} /> : null}
              {(() => { const a = -Math.PI / 2 + Math.PI * 2 * r.minAucFrac; return <line x1={c + (R - 6) * Math.cos(a)} y1={c + (R - 6) * Math.sin(a)} x2={c + (R + 6) * Math.cos(a)} y2={c + (R + 6) * Math.sin(a)} stroke={T.fg} strokeWidth={1.6} />; })()}
            </g>
          );
        })}
        <text x={c} y={c - 6} textAnchor="middle" fontSize={24} fontWeight={600} fill={T.fg} className="mono">{center}</text>
        <text x={c} y={c + 8} textAnchor="middle" fontSize={7.5} fill={T.muted} letterSpacing={1.4}>{sub}</text>
        {rings.map((r, i) => <text key={r.id} x={c + (i % 2 ? 4 : -4)} y={c + 24 + Math.floor(i / 2) * 12} textAnchor={i % 2 ? "start" : "end"} fontSize={8.5} fill={toneFill(r.tone)} className="mono">{`${r.code} ${r.skill == null ? "—" : `${r.skill > 0 ? "+" : ""}${r.skill.toFixed(2)}`}`}</text>)}
      </svg>
    </Bezel>
  );
}
