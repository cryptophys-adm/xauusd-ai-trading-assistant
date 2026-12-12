import { Bezel, GRID_BG, StatusCode, useCanvas, useWidth, type Status } from "./Cockpit";
import { T } from "../lib/tokens";
import type { Lane, Stance } from "../lib/shadowCockpit";

// Shadow Testing's paired lanes (lib/shadowCockpit.ts): one lane per candidate. Particles stream from the control (grey,
// left) and the candidate (cyan, right) and meet where the head-to-head stands: the more bars the candidate wins, the
// further left the front. Under it, the two latest stance traces, control above candidate, bar for bar.

const LANE_HINT = "One lane per candidate against its active version, on the H1 bars where their stances differ. The front is where the head-to-head stands: right of centre the control leads, left of it the candidate. Ticks: discovery (D) and holdout (H) tallies. Below: the latest closed bars' stances, active above, candidate below.";

const STANCE_FILL: Record<string, string> = { BUY: T.bullFill, SELL: T.bearFill, WAIT: T.neutralFill };

function StanceTrace({ xs, label, dim }: { xs: Stance[]; label: string; dim?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="mono w-8 text-[9px] tracking-wider text-slate-500">{label}</span>
      {xs.map((x, i) => (
        <span key={i} title={`${x.t.slice(5, 16).replace("T", " ")} UTC · ${x.s}`} className="mono inline-flex h-4 w-6 items-center justify-center rounded-sm text-[8.5px] font-semibold"
          style={{ background: `${STANCE_FILL[x.s] ?? T.offFill}${dim ? "26" : "40"}`, color: STANCE_FILL[x.s] ?? T.off }}>{x.s === "WAIT" ? "W" : x.s === "BUY" ? "B" : x.s === "SELL" ? "S" : "—"}</span>
      ))}
    </div>
  );
}

export function PairedLanes({ lanes, status }: { lanes: Lane[]; status: Status }) {
  const [boxRef, width] = useWidth<HTMLDivElement>(900);
  const narrow = width < 640;
  const trackX0 = narrow ? 12 : 220, trackX1 = width - (narrow ? 12 : 150);
  const laneH = narrow ? 164 : 92, top = 58;
  const H = top + Math.max(1, lanes.length) * laneH + 8;
  const frontOf = (l: Lane) => { const n = l.cand + l.ctrl; return n ? 0.5 + 0.5 * ((l.ctrl - l.cand) / n) : 0.5; };
  const trackY = (i: number) => top + i * laneH + (narrow ? 66 : 26);
  const { wrapRef, canvasRef } = useCanvas((g, w, _h, t) => {
    const x0 = narrow ? 12 : 220, x1 = w - (narrow ? 12 : 150);
    lanes.forEach((l, i) => {
      const y = trackY(i), fx = x0 + (x1 - x0) * frontOf(l), n = l.cand + l.ctrl;
      const rate = Math.min(1, n / 40);
      // Control from the left, candidate from the right.
      for (let k = 0; k < 10 + 18 * rate; k++) {
        const ph = (t * 0.35 + k / (10 + 18 * rate)) % 1;
        g.fillStyle = `rgba(148,163,184,${(0.15 + 0.55 * ph).toFixed(3)})`;
        g.fillRect(x0 + (fx - x0) * ph, y + Math.sin(k * 1.7 + t * 2) * 3, 1.6, 1.6);
      }
      for (let k = 0; k < 10 + 18 * rate; k++) {
        const ph = (t * 0.35 + k / (10 + 18 * rate) + 0.5) % 1;
        g.fillStyle = `rgba(34,211,238,${(0.15 + 0.6 * ph).toFixed(3)})`;
        g.fillRect(x1 - (x1 - fx) * ph, y + Math.cos(k * 1.3 + t * 2) * 3, 1.6, 1.6);
      }
      // The front: a pulse where they meet.
      const a = 0.35 + 0.25 * Math.sin(t * 3 + i);
      const gr = g.createRadialGradient(fx, y, 0, fx, y, 14);
      gr.addColorStop(0, `rgba(230,237,243,${a.toFixed(3)})`); gr.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = gr; g.beginPath(); g.arc(fx, y, 14, 0, Math.PI * 2); g.fill();
    });
  }, { animate: lanes.length > 0, deps: [lanes, width] });
  return (
    <Bezel label="Paired lanes" hint={LANE_HINT} status={status} data-shadow-lanes={lanes.length}>
      <div ref={(el) => { boxRef.current = el; wrapRef.current = el; }} className="relative w-full" style={{ height: H, ...GRID_BG }}>
        <svg width={width} height={H} className="absolute inset-0" aria-hidden="true">
          {lanes.map((l, i) => {
            const y = trackY(i), mid = trackX0 + (trackX1 - trackX0) / 2, n = l.cand + l.ctrl;
            const tick = (c: number, k: number) => trackX0 + (trackX1 - trackX0) * (c + k ? 0.5 + 0.5 * ((k - c) / (c + k)) : 0.5);
            return (
              <g key={l.id}>
                <line x1={trackX0} x2={trackX1} y1={y} y2={y} stroke="rgba(255,255,255,0.08)" strokeWidth={6} strokeLinecap="round" />
                <line x1={mid} x2={mid} y1={y - 12} y2={y + 12} stroke="rgba(255,255,255,0.35)" strokeDasharray="2 3" />
                {[["D", l.dCand, l.dCtrl], ["H", l.hCand, l.hCtrl]].map(([lab, c, k], j) => (
                  <g key={String(lab)}>
                    <line x1={tick(c as number, k as number)} x2={tick(c as number, k as number)} y1={y + 8} y2={y + 15} stroke={T.fg2} strokeWidth={1.2} />
                    <text x={tick(c as number, k as number)} y={y + 25 + j * 0} textAnchor="middle" fontSize={8} fill={T.muted} className="mono">{lab as string}</text>
                  </g>
                ))}
                <text x={trackX0} y={y - 10} fontSize={9.5} fill={T.off} className="mono">{`ACTIVE ${l.ctrl}`}</text>
                <text x={trackX1} y={y - 10} textAnchor="end" fontSize={9.5} fill={T.ok} className="mono">{`${l.cand} CAND`}</text>
                {n === 0 ? <text x={mid} y={y - 10} textAnchor="middle" fontSize={9} fill={T.muted} className="mono">NO PAIRS</text> : null}
              </g>
            );
          })}
        </svg>
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        {lanes.map((l, i) => (
          <div key={l.id} className="absolute inset-x-0" style={{ top: top + i * laneH }} data-lane={l.id} title={l.why}>
            <div className={narrow ? "flex items-center justify-between px-3" : "absolute left-3 top-0 w-[196px]"}>
              <div className="min-w-0">
                <div className="mono truncate text-[12px] font-semibold text-fg">{l.code}</div>
                <div className="mono truncate text-[9.5px] text-slate-500">{l.family}{l.aether ? " · Aether" : ""}</div>
              </div>
              {narrow ? <StatusCode s={{ code: l.vcode, tone: l.tone, why: l.why }} /> : null}
            </div>
            {!narrow ? (
              <div className="absolute right-3 top-0 flex w-[130px] flex-col items-end gap-1">
                <StatusCode s={{ code: l.vcode, tone: l.tone, why: l.why }} />
                <span className="mono text-[10px] text-slate-400" title="Holm-corrected p of the head-to-head (discovery), else the paired p">{l.p == null ? "p —" : `p ${l.p}`}</span>
                <span className="mono text-[10px] text-slate-500" title="Holdout bars of those required">{`HOLD ${l.holdout}/${l.required}`}</span>
              </div>
            ) : null}
            <div className="absolute flex flex-col gap-0.5" style={{ left: narrow ? 12 : 220, top: narrow ? 96 : 44 }}>
              <StanceTrace xs={l.control} label="ACT" dim />
              <StanceTrace xs={l.candidate} label="CAND" />
            </div>
          </div>
        ))}
        {!lanes.length ? <div className="mono absolute inset-0 flex items-center justify-center text-[11px] text-slate-500">NO CANDIDATE IN SHADOW</div> : null}
      </div>
    </Bezel>
  );
}

/** Accuracy of each candidate against its active version on the same bars, as paired bars. */
export function AccuracyPairs({ lanes }: { lanes: Lane[] }) {
  const pc = (x: number | null) => (x == null ? "—" : `${Math.round(x * 1000) / 10}%`);
  return (
    <Bezel label="Same-bar accuracy" hint="Accuracy of the candidate and of its active version, scored on the same closed H1 bars (a correct WAIT counts)." className="p-3 pt-10" data-shadow-accuracy>
      <div className="flex flex-col gap-3">
        {lanes.map((l) => (
          <div key={l.id} title={`${l.id}: candidate ${pc(l.accCand)} · active ${pc(l.accCtrl)}`}>
            <div className="mono mb-1 flex justify-between text-[10px]"><span className="text-slate-300">{l.code}</span><span style={{ color: l.accCand != null && l.accCtrl != null && l.accCand >= l.accCtrl ? T.ok : T.late }}>{l.accCand != null && l.accCtrl != null ? `${l.accCand >= l.accCtrl ? "+" : ""}${Math.round((l.accCand - l.accCtrl) * 1000) / 10}pp` : "—"}</span></div>
            <div className="h-1.5 rounded-full bg-white/5"><div className="h-full rounded-full" style={{ width: `${(l.accCtrl ?? 0) * 100}%`, background: T.offFill, opacity: 0.7 }} /></div>
            <div className="mt-0.5 h-1.5 rounded-full bg-white/5"><div className="h-full rounded-full" style={{ width: `${(l.accCand ?? 0) * 100}%`, background: T.okFill }} /></div>
          </div>
        ))}
        {!lanes.length ? <span className="mono text-[11px] text-slate-500">—</span> : null}
      </div>
    </Bezel>
  );
}
