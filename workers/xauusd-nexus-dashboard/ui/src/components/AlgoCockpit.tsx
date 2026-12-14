// Technical › Algo Labs › Cockpit (owner 2026-12-10: Nexus is the cockpit of a quantum space craft: visuals, dynamic
// metrics and the essential switches; the records sit on their own tab). Under the 5m chart: a lamp rail, then the
// instruments (signal, attitude, checks, noise, the open trade's R tape, equity, performance, graduation, the PM
// shadow's ΔR, the switch rack). No price here: only the chart panel carries prices. The pure helpers are
// lib/algoCockpit.ts. The rack's one write is a confirmed switch change through lib/featureSwitches.ts postSwitch, the
// same flow as System › Master Switch (pages/Switches.tsx).
import { memo, useState, type ReactNode } from "react";
import clsx from "clsx";
import { ChevronRight, Lock } from "lucide-react";
import { useConfirm } from "./ConfirmDialog";
import { ConfirmBody } from "../pages/Switches";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { num, obj } from "../lib/intel";
import { rClass, rText } from "../lib/algoLabs";
import { pmShadowOf } from "../lib/pmShadow";
import { utcClockOf } from "../lib/entryZone";
import {
  FS_PATH, FS_POLL_MS, canChange, errorWords, flipped, postBody, postSwitch, switchesOf, type Change, type SwitchRow,
} from "../lib/featureSwitches";
import {
  TONE_VAR, arcGauge, attitudeOf, checkLampsOf, equityOf, gaugeY, gradBarsOf, noiseGaugesOf, openTradeOf, perfRingsOf, railOf,
  rackConfirmText, ringDash, ringTick, signalOf, stopWord, switchRackOf, switchTone, tapeX,
  type Lamp as LampT, type LampTone, type RackRow,
} from "../lib/algoCockpit";

const glow = (fill: string, px = 4) => ({ filter: `drop-shadow(0 0 ${px}px ${fill})` });

/** A status lamp: a glowing dot, the label, the value in the lamp's colour. */
export function Lamp({ label, value, tone, title, attr }: { label: string; value?: string; tone: LampTone; title?: string; attr?: string }) {
  const c = TONE_VAR[tone];
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/3 px-2 py-0.5 text-[11px] tracking-[0.04em] text-fg-2 uppercase"
      title={title} data-lamp={attr} data-tone={tone}>
      <i aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: c.fill, boxShadow: `0 0 8px ${c.fill}` }} />
      {label}
      {value != null ? <b className="mono font-semibold tracking-normal normal-case" style={{ color: c.text }}>{value}</b> : null}
    </span>
  );
}

export function Inst({ title, right, wide, children, id, className }: { title: string; right?: ReactNode; wide?: boolean; children: ReactNode; id: string; className?: string }) {
  return (
    <section className={clsx("relative flex min-h-[178px] min-w-0 flex-col gap-2 rounded-[14px] border border-white/9 bg-linear-to-b from-white/4 to-white/1 px-3.5 pt-3 pb-3.5", wide && "md:col-span-2", className)}
      data-inst={id} aria-label={title}>
      <h3 className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-semibold tracking-[0.14em] text-muted uppercase">
        <span>{title}</span>
        {right != null ? <span className="flex flex-wrap items-center gap-1.5 font-medium tracking-normal normal-case">{right}</span> : null}
      </h3>
      {children}
    </section>
  );
}

export function Ring({ pct, tone, size = 64, label, aria, tick = null }: { pct: number; tone: keyof typeof TONE_VAR; size?: number; label: string; aria: string; tick?: number | null }) {
  const g = ringDash(pct, size);
  const c = TONE_VAR[tone].fill;
  const t = tick != null ? ringTick(tick, size, g.r) : null;
  const m = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={aria} className="shrink-0">
      <circle cx={m} cy={m} r={g.r} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={5} />
      {g.lit > 0 ? <circle cx={m} cy={m} r={g.r} fill="none" stroke={c} strokeWidth={5} strokeLinecap="round" strokeDasharray={g.dash} transform={`rotate(-90 ${m} ${m})`} style={glow(c)} /> : null}
      {t ? <line {...t} stroke="var(--color-fg)" strokeWidth={1.5} data-ring-tick /> : null}
      <text x="50%" y={m + 4} textAnchor="middle" fontSize={size > 70 ? 14 : 12} fill="var(--color-fg)" className="mono">{label}</text>
    </svg>
  );
}

export function Kv({ items }: { items: [string, ReactNode][] }) {
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1.5">
      {items.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-px">
          <small className="text-[10px] tracking-[0.08em] text-muted uppercase">{k}</small>
          <b className="mono text-[13px] font-medium text-fg">{v}</b>
        </div>
      ))}
    </div>
  );
}

function Empty({ label }: { label: string }) {
  return <div className="flex flex-1 items-center justify-center"><Lamp label={label} tone="off" /></div>;
}

// ── Instruments ────────────────────────────────────────────────────────────────────────────────────────────────────

const SignalInst = memo(function SignalInst({ data }: { data: any }) {
  const s = signalOf(data);
  const lastClose = num(data?.last_close_s) ? data.last_close_s * 1000 : null;
  const word = s.dir === 1 ? "▲ BUY" : s.dir === -1 ? "▼ SELL" : "◆ WAIT";
  const cls = s.dir === 1 ? "text-bull" : s.dir === -1 ? "text-bear" : "text-neutral";
  const shadow = s.dir === 1 ? TONE_VAR.bull.fill : s.dir === -1 ? TONE_VAR.bear.fill : TONE_VAR.neutral.fill;
  return (
    <Inst id="signal" title="Signal" right={<span className="mono text-muted">5m · {lastClose != null ? utcClockOf(lastClose - 300_000) : "—"}</span>}>
      <div className="flex items-center gap-3.5">
        <div className={clsx("text-[30px] leading-none font-semibold tracking-[0.02em]", cls)} style={{ textShadow: `0 0 18px ${shadow}` }} data-signal={s.action}>{word}</div>
        <Ring pct={s.rrr != null ? s.rrr / 4 : 0} tone={s.rrr != null ? "ok" : "off"} size={66} label={s.rrr != null ? s.rrr.toFixed(2) : "—"} aria={`Net reward to risk ${s.rrr != null ? s.rrr.toFixed(2) : "none"}`} tick={0.5} />
      </div>
      <div className="mt-auto">
        <Kv items={[
          ["Order", s.order ? `${s.order}${s.ttl != null ? ` · ${s.ttl}b` : ""}` : "—"],
          ["Risk", s.riskPct != null ? `${s.riskPct}%` : "—"],
          ["Stop", s.stopAtr != null ? `${s.stopAtr.toFixed(2)} ATR` : "—"],
          ["TP1 · TP2", s.tp1 != null || s.tp2 != null ? `${s.tp1 != null ? s.tp1.toFixed(2) : "—"} · ${s.tp2 != null ? s.tp2.toFixed(2) : "—"}R` : "—"],
        ]} />
      </div>
    </Inst>
  );
});

const AttitudeInst = memo(function AttitudeInst({ mtf }: { mtf: unknown }) {
  const tfs = attitudeOf(mtf);
  return (
    <Inst id="attitude" title="Attitude" right={<span className="text-muted">premium · discount</span>}>
      <div className="flex flex-1 items-center justify-around">
        {tfs.map((t) => {
          const y = t.pd != null ? gaugeY(t.pd) : null;
          return (
            <div key={t.tf} className="flex flex-col items-center gap-1" title={`${t.tf}: ${t.loc ?? "not read"}${t.pd != null ? ` ${Math.round(t.pd)}%` : ""}`} data-attitude={t.tf}>
              <svg width="46" height="120" viewBox="0 0 46 120" role="img" aria-label={`${t.tf} ${t.loc ?? "not read"}`}>
                <rect x="17" y="8" width="12" height="104" rx="6" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.10)" />
                <line x1="12" y1="60" x2="34" y2="60" stroke="rgba(255,255,255,0.25)" strokeDasharray="2 2" />
                {y != null ? (
                  <>
                    <path d={`M 8 ${y} L 15 ${y - 5} L 15 ${y + 5} Z`} fill="var(--color-fg)" />
                    <rect x="17" y={y - 2} width="12" height="4" fill={TONE_VAR.ok.fill} style={glow(TONE_VAR.ok.fill)} />
                  </>
                ) : null}
                <text x="38" y="14" fontSize="8" fill="var(--color-muted)">P</text>
                <text x="38" y="112" fontSize="8" fill="var(--color-muted)">D</text>
              </svg>
              {t.dir === 1 ? <b className="text-[15px] text-bull" aria-label="swing up">▲</b> : t.dir === -1 ? <b className="text-[15px] text-bear" aria-label="swing down">▼</b> : <b className="text-[15px] text-off">·</b>}
              <span className="mono text-[11px] text-fg-2">{t.tf}</span>
            </div>
          );
        })}
      </div>
    </Inst>
  );
});

function Annunciator({ code, tone, lit, title }: { code: string; tone: LampTone; lit: boolean; title: string }) {
  const c = TONE_VAR[tone];
  return (
    <div className={clsx("mono rounded-[7px] border py-[7px] text-center text-[11px] font-semibold", !lit && "opacity-55")} title={title} data-check={code}
      style={{ color: c.text, borderColor: `color-mix(in srgb, ${c.fill} 45%, transparent)`, background: `color-mix(in srgb, ${c.fill} 12%, transparent)`, boxShadow: lit ? `0 0 12px -4px ${c.fill}` : "none" }}>
      {code}
    </div>
  );
}

const ChecksInst = memo(function ChecksInst({ validators }: { validators: unknown }) {
  const v = checkLampsOf(validators);
  return (
    <Inst id="checks" title="Checks">
      {v.lamps.length ? (
        <>
          <div className="grid grid-cols-4 gap-1.5">
            {v.lamps.map((l) => <Annunciator key={l.id} code={l.code} tone={l.tone} lit={l.lit} title={l.title} />)}
            <Annunciator code={v.verdict.word} tone={v.verdict.tone} lit title="Verdict" />
          </div>
          {v.counts ? <div className="mono mt-auto text-[10.5px] text-muted">{v.counts}</div> : null}
        </>
      ) : <Empty label="no checks read" />}
    </Inst>
  );
});

const NoiseInst = memo(function NoiseInst({ noise }: { noise: unknown }) {
  const n = noiseGaugesOf(noise);
  return (
    <Inst id="noise" title="Noise" right={<Lamp label="Chaos" value={n.chaos == null ? "—" : n.chaos ? "on" : "off"} tone={n.chaos ? "fault" : "off"} title="Entropy chaos flag, 15m or 1H" />}>
      <div className="flex flex-1 flex-wrap items-center justify-around gap-1">
        {n.gauges.map((g) => {
          const a = arcGauge(g.pct, 84);
          const c = TONE_VAR[g.tone];
          return (
            <div key={g.tf} className="flex flex-col items-center" title={`${g.tf} ${g.cls ?? "not read"}${g.pct != null ? `, noise rank ${Math.round(g.pct * 100)}%` : ""}`} data-noise={g.tf}>
              <svg width="84" height={a.h} viewBox={`0 0 84 ${a.h}`} role="img" aria-label={`${g.tf} noise ${g.cls ?? "not read"}`}>
                <path d={a.track} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={6} strokeLinecap="round" />
                {g.pct != null && g.pct > 0 ? <path d={a.lit} fill="none" stroke={c.fill} strokeWidth={6} strokeLinecap="round" style={glow(c.fill)} /> : null}
                {g.pct != null ? <line x1={a.cx} y1={a.cy} x2={a.x} y2={a.y} stroke="var(--color-fg)" strokeWidth={1.5} /> : null}
                <circle cx={a.cx} cy={a.cy} r={3} fill="var(--color-fg)" />
              </svg>
              <span className="mono text-[11px] text-fg-2">{g.tf} <span style={{ color: c.text }}>{g.cls ? g.cls.slice(0, 4) : "—"}</span></span>
            </div>
          );
        })}
      </div>
    </Inst>
  );
});

function TradeInst({ active, liveR }: { active: unknown; liveR: number | null }) {
  const t = openTradeOf(active, liveR);
  if (!t) return <Inst id="trade" title="Open trade" wide><Empty label="no open trade" /></Inst>;
  const X = (r: number) => tapeX(r, t.lo, t.hi);
  const marks: [number, string, string][] = [[-1, "SL −1R", "var(--color-fault)"]];
  if (t.stopR != null && t.stopR > -0.99) marks.push([t.stopR, stopWord(t.stopR), "var(--color-late)"]);
  if (t.tp1 != null) marks.push([t.tp1, `TP1 ${t.tp1.toFixed(2)}R`, "var(--color-fg-2)"]);
  if (t.tp2 != null) marks.push([t.tp2, `TP2 ${t.tp2.toFixed(2)}R`, "var(--color-fg-2)"]);
  const live = t.live;
  const liveTone = live == null ? TONE_VAR.off : live >= 0 ? TONE_VAR.ok : TONE_VAR.fault;
  const held = t.barsHeld != null && t.maxBars ? t.barsHeld / t.maxBars : 0;
  return (
    <Inst id="trade" title="Open trade" wide right={<>
      {t.side === "BUY" ? <b className="text-bull">▲ long</b> : <b className="text-bear">▼ short</b>}
      <span className="mono text-fg-2">{[t.session, t.status].filter(Boolean).join(" · ")}</span>
    </>}>
      <div className="flex flex-col items-center gap-3 sm:flex-row" data-open-trade-tape>
        <div className="w-full min-w-0 flex-1">
          <svg viewBox="0 0 460 72" width="100%" role="img" aria-label={`Open trade in R: live ${rText(live)}`}>
            <rect x="34" y="28" width="392" height="10" rx="5" fill="rgba(255,255,255,0.05)" />
            <rect x={X(-1)} y="28" width={Math.max(0, X(0) - X(-1))} height="10" rx="5" fill="rgba(239,68,68,0.25)" />
            {live != null && live !== 0 ? <rect x={Math.min(X(0), X(live))} y="28" width={Math.abs(X(live) - X(0))} height="10" fill={live > 0 ? "rgba(34,211,238,0.35)" : "rgba(239,68,68,0.45)"} style={glow(liveTone.fill, 5)} /> : null}
            {marks.map(([r, label, c]) => (
              <g key={label}>
                <line x1={X(r)} y1="22" x2={X(r)} y2="44" stroke={c} strokeWidth={1.5} />
                <text x={X(r)} y="60" fontSize="11" textAnchor="middle" fill={c} className="mono">{label}</text>
              </g>
            ))}
            {live != null ? (
              <>
                <path d={`M ${X(live)} 24 l -6 -10 h 12 Z`} fill={liveTone.text} style={glow(liveTone.fill, 5)} />
                <text x={X(live)} y="11" fontSize="12" textAnchor="middle" fill={liveTone.text} className="mono" data-live-r>{rText(live)}</text>
              </>
            ) : null}
          </svg>
        </div>
        <Ring pct={held} tone={held >= 0.85 ? "late" : "ok"} size={72} label={t.barsHeld != null ? `${t.barsHeld}/${t.maxBars ?? "—"}` : "—"} aria="Bars held against the maximum hold" />
      </div>
      <Kv items={[
        ["MFE", <span className={rClass(t.mfe)}>{rText(t.mfe)}</span>],
        ["MAE", <span className={rClass(t.mae)}>{rText(t.mae)}</span>],
        ["Partial", t.partial ? "taken" : "no"],
        ["Model", t.model ?? "—"],
      ]} />
    </Inst>
  );
}

const EquityInst = memo(function EquityInst({ paper }: { paper: unknown }) {
  const e = equityOf(paper);
  if (e.state === "collecting") {
    return <Inst id="equity" title="Equity · cumulative R" wide><Empty label={`collecting ${e.n}/20`} /></Inst>;
  }
  return (
    <Inst id="equity" title="Equity · cumulative R" wide right={<>
      <span className="mono"><span style={{ color: TONE_VAR.ok.fill }}>━</span> <span className="text-fg-2">plan</span> <span className={rClass(e.planEnd)}>{rText(e.planEnd)}</span></span>
      <span className="mono"><span style={{ color: TONE_VAR.shadow.fill }}>┅</span> <span className="text-fg-2">+1R arm</span> <span className={rClass(e.fixedEnd)}>{rText(e.fixedEnd)}</span></span>
    </>}>
      <svg viewBox="0 0 460 130" width="100%" role="img" aria-label="Cumulative R, the plan against the +1R arm" data-equity-points={e.n}>
        <line x1="8" x2="452" y1={e.zeroY} y2={e.zeroY} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 3" />
        <path d={e.area} fill="rgba(34,211,238,0.07)" />
        {e.fixed ? <path d={e.fixed} fill="none" stroke={TONE_VAR.shadow.fill} strokeWidth={1.5} strokeDasharray="4 3" data-equity="fixed_1r" /> : null}
        <path d={e.plan} fill="none" stroke={TONE_VAR.ok.fill} strokeWidth={2} style={glow(TONE_VAR.ok.fill)} data-equity="plan" />
        <circle cx={e.end.x} cy={e.end.y} r={3.5} fill={TONE_VAR.ok.text} />
        <text x="450" y="126" fontSize="10" textAnchor="end" fill="var(--color-muted)" className="mono">{e.n} closed</text>
      </svg>
    </Inst>
  );
});

const PerfInst = memo(function PerfInst({ stats, grad }: { stats: unknown; grad: unknown }) {
  const rings = perfRingsOf(stats, grad);
  const closed = num(obj(stats)?.closed_trades) ? (stats as any).closed_trades : 0;
  return (
    <Inst id="performance" title="Performance" wide right={<span className="mono text-fg-2">{closed} closed</span>}>
      <div className="flex flex-1 flex-wrap items-center justify-around gap-2">
        {rings.map((r) => (
          <div key={r.key} className="flex flex-col items-center gap-1" title={r.title} data-perf={r.key}>
            <Ring pct={r.pct} tone={r.tone} size={74} label={r.text} aria={`${r.label} ${r.text}`} tick={r.tick} />
            <span className="text-[10px] tracking-[0.1em] text-muted uppercase">{r.label}</span>
          </div>
        ))}
      </div>
    </Inst>
  );
});

const GradInst = memo(function GradInst({ grad, stats }: { grad: unknown; stats: unknown }) {
  const g = gradBarsOf(grad, stats);
  return (
    <Inst id="graduation" title="Graduation to demo" wide right={<Lamp label="Ready" value={g.ready == null ? "—" : g.ready ? "yes" : "no"} tone={g.ready ? "ok" : "off"} />}>
      {g.bars.length ? (
        <div className="flex flex-1 flex-col justify-center gap-2">
          {g.bars.map((b) => {
            const c = b.ok ? TONE_VAR.ok.fill : TONE_VAR.late.fill;
            return (
              <div key={b.key} className="grid grid-cols-[52px_1fr_auto_10px] items-center gap-2 text-[11.5px]" title={b.title} data-grad={b.key} data-grad-ok={b.ok ? "yes" : "no"}>
                <span className="text-muted">{b.label}</span>
                <div className="h-2 overflow-hidden rounded bg-white/6"><div className="h-full" style={{ width: `${b.pct}%`, background: c, boxShadow: `0 0 8px ${c}` }} /></div>
                <span className="mono text-right text-fg-2">{b.text}</span>
                <i aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: b.ok ? TONE_VAR.ok.fill : TONE_VAR.off.fill, boxShadow: b.ok ? `0 0 6px ${TONE_VAR.ok.fill}` : "none" }} />
              </div>
            );
          })}
        </div>
      ) : <Empty label="graduation not read" />}
    </Inst>
  );
});

const PmInst = memo(function PmInst({ pm }: { pm: unknown }) {
  const v = pmShadowOf(pm);
  const link = <a href="/#/algo-labs/pm-shadow" className="mt-auto inline-flex items-center gap-0.5 self-start text-[11px] text-ok hover:underline" data-pm-records>Records<ChevronRight className="h-3 w-3" /></a>;
  if (!v || v.mode === "off") return <Inst id="pm" title="PM shadow · ΔR vs Omega" wide><Empty label={v ? "pm shadow off" : "pm shadow not read"} />{link}</Inst>;
  return (
    <Inst id="pm" title="PM shadow · ΔR vs Omega" wide right={<Lamp label="Gate" value={v.decided ? "decided" : "not decided"} tone="off" title="The gate's thresholds are a draft; nothing graduates" />}>
      <div className="flex flex-col gap-1.5">
        {v.rows.map((r) => {
          const c = r.info ? TONE_VAR.shadow.fill : r.bar.side === "better" ? TONE_VAR.ok.fill : TONE_VAR.fault.fill;
          const tc = r.info ? "text-ghost" : rClass(r.meanDelta);
          return (
            <div key={r.key} className="grid grid-cols-[84px_1fr_62px] items-center gap-2 text-[11px]" title={`${r.word}: mean ΔR ${rText(r.meanDelta)} over ${r.n}`} data-pm-family={r.key}>
              <span className={clsx("mono truncate", r.info ? "text-ghost" : "text-fg-2")}>{r.key}</span>
              <div className="relative h-2.5 rounded-[3px] bg-white/4">
                <span className="absolute top-[-2px] bottom-[-2px] left-1/2 w-px bg-white/25" />
                {r.bar.side !== "none" ? (
                  <span className="absolute top-px h-2 rounded-[2px] opacity-85" style={{ [r.bar.side === "better" ? "left" : "right"]: "50%", width: `${r.bar.pct}%`, background: c }} />
                ) : null}
              </div>
              <span className={clsx("mono text-right", tc)}>{rText(r.meanDelta)}</span>
            </div>
          );
        })}
      </div>
      {link}
    </Inst>
  );
});

// ── The switch rack ────────────────────────────────────────────────────────────────────────────────────────────────

type RowStatus = { phase: "saving" } | { phase: "saved" } | { phase: "failed"; error: string };

export function Toggle({ on, tone, disabled, title, onClick, label }: { on: boolean; tone: LampTone; disabled: boolean; title?: string; onClick: () => void; label: string }) {
  const c = TONE_VAR[tone];
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} title={title} onClick={onClick}
      className={clsx("relative h-[18px] w-[34px] shrink-0 rounded-full border transition-colors", disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}
      style={on ? { background: `color-mix(in srgb, ${c.fill} 22%, transparent)`, borderColor: `color-mix(in srgb, ${c.fill} 55%, transparent)` } : { background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.12)" }}>
      <span className="absolute top-[2px] h-3 w-3 rounded-full transition-all" style={on ? { left: 18, background: c.fill, boxShadow: `0 0 8px ${c.fill}` } : { left: 2, background: TONE_VAR.off.fill }} />
    </button>
  );
}

/** One step down or up a long ordered value list (a number row): the next value is confirmed as any other change. */
export function Stepper({ options, value, disabled, title, onPick, label }: { options: string[]; value: string; disabled: boolean; title?: string; onPick: (v: string) => void; label: string }) {
  const i = options.indexOf(value);
  const step = (d: -1 | 1) => { const n = options[i + d]; if (!disabled && i >= 0 && n != null) onPick(n); };
  const btn = "mono h-[20px] w-[22px] rounded-[5px] text-[12px] text-fg-2 enabled:cursor-pointer enabled:hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div role="group" aria-label={label} title={title} className="inline-flex shrink-0 gap-px rounded-md border border-white/10 p-px">
      <button type="button" className={btn} aria-label={`${label} down`} disabled={disabled || i <= 0} onClick={() => step(-1)}>−</button>
      <button type="button" className={btn} aria-label={`${label} up`} disabled={disabled || i < 0 || i >= options.length - 1} onClick={() => step(1)}>+</button>
    </div>
  );
}

export function Segmented({ options, value, disabled, title, onPick, label, toneOf = switchTone }: { options: { key: string; value: string; enabled: boolean }[]; value: string; disabled: boolean; title?: string; onPick: (v: string) => void; label: string; toneOf?: (key: string) => LampTone }) {
  return (
    <div role="group" aria-label={label} title={title} className="inline-flex shrink-0 gap-px rounded-md border border-white/10 p-px">
      {options.map((o) => {
        const on = o.key === value;
        const c = TONE_VAR[toneOf(o.key)];
        return (
          <button key={o.key} type="button" aria-pressed={on} disabled={disabled || !o.enabled} onClick={() => onPick(o.value)}
            className={clsx("mono rounded-[5px] px-1.5 py-px text-[10.5px]", on ? "" : "text-fg-2", disabled ? "cursor-not-allowed" : !o.enabled ? "cursor-default" : "cursor-pointer hover:text-fg", !on && (disabled || !o.enabled) && "opacity-50")}
            style={on ? { color: c.text, background: `color-mix(in srgb, ${c.fill} 16%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${c.fill} 45%, transparent)` } : undefined}>
            {o.key}
          </button>
        );
      })}
    </div>
  );
}

function RackLine({ r, status, onChange }: { r: RackRow; status?: RowStatus; onChange: (row: SwitchRow, c: Change) => void }) {
  // The switch shows the effective value (what runs); a requested value that differs reads as an amber note.
  const tone = switchTone(r.effective);
  const notes = [r.note, ...r.surfaces.map((s) => (s.note ? `${s.surface}: ${s.note}` : null))].filter((x): x is string => x != null);
  const title = [r.label, r.lock, ...notes].filter(Boolean).join(" · ");
  const pick = (v: string) => { if (r.live && r.row) onChange(r.row, { value: v }); };
  return (
    <div className="flex flex-col gap-1 border-t border-white/5 py-1.5 first:border-t-0" data-switch={r.key} data-switch-live={r.live ? "yes" : "no"} title={title}>
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="mono flex min-w-0 items-center gap-1.5 truncate text-fg">
          {r.lock ? <Lock className="h-3 w-3 shrink-0 text-muted" aria-label={r.lock} /> : null}
          <span className="truncate">{r.key}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {r.kind !== "surfaces" ? <span className="mono text-[11px]" style={{ color: TONE_VAR[tone].text }} data-effective={r.effective}>{r.effective}</span> : null}
          {r.kind === "toggle" ? (
            <Toggle on={r.effective === "on"} tone={tone === "off" ? "ok" : tone} disabled={!r.live} title={r.lock ?? undefined} label={r.key}
              onClick={() => { if (r.live && r.row) onChange(r.row, { value: flipped(r.row) }); }} />
          ) : r.kind === "segmented" ? (
            <Segmented label={r.key} value={r.effective} disabled={!r.live} title={r.lock ?? undefined} onPick={pick} options={r.options.map((o) => ({ key: o, value: o, enabled: o !== r.value }))} />
          ) : r.kind === "stepper" ? (
            <Stepper label={r.key} options={r.options} value={r.value} disabled={!r.live} title={r.lock ?? undefined} onPick={pick} />
          ) : null}
        </span>
      </div>
      {r.kind === "surfaces" ? r.surfaces.map((s) => (
        <div key={s.surface} className="flex items-center justify-between gap-2 pl-4.5 text-[11.5px]" data-surface={s.surface}>
          <span className="mono truncate text-fg-2">{s.surface}</span>
          <Segmented label={`${r.key} ${s.surface}`} value={s.mode} disabled={!r.live} title={r.lock ?? undefined} onPick={pick}
            options={(["off", "record", "on"] as const).map((m) => { const o = s.options.find((x) => x.mode === m); return { key: m, value: o?.value ?? "", enabled: o != null && m !== s.requested }; })} />
        </div>
      )) : null}
      {notes.map((n) => <span key={n} className="mono pl-4.5 text-[10.5px] text-late" data-switch-drift>{n}</span>)}
      {status?.phase === "saving" ? <span className="text-[11px] text-fg-2">saving…</span> : null}
      {status?.phase === "saved" ? <span className="text-[11px] text-ok">saved · takes effect within ~30 s</span> : null}
      {status?.phase === "failed" ? <span className="text-[11px]" role="alert"><span className="text-fault">{status.error}</span><span className="text-fg-2"> · {errorWords(status.error, r.row)}</span></span> : null}
    </div>
  );
}

/** Algo Labs' fixed line under its rack: the signal never reaches the decision engine or Omega. */
const SIGNAL_OMEGA = (
  <div className="flex items-center justify-between gap-2 border-t border-white/5 py-1.5 text-[12px]" title="Algo Labs never reaches the decision engine or Omega" data-switch="signal-omega">
    <span className="mono flex items-center gap-1.5 text-fg"><Lock className="h-3 w-3 text-muted" aria-label="fixed" />Signal → Omega</span>
    <Lamp label="never" tone="off" />
  </div>
);

/**
 * The rack: Algo Labs' own switches, read from the switch store's GET (FS_PATH) on its own poll (`fs` holds a payload
 * still for a render check). A change is confirmed as on System › Master Switch, then saved through postSwitch, then
 * read again. `master` links to Master Switch when the rack mirrors a master row (Algo Labs' ALGO_LABS_MODE).
 */
export const SwitchRack = memo(function SwitchRack({ data, fs, rackOf = switchRackOf, id = "switches", title = "Switches", lead, foot = SIGNAL_OMEGA, master = true }: {
  data: any; fs?: unknown;
  /** Another rack (the War Room's plan switches): the same lines, confirm and write; `lead` and `foot` sit above and below. */
  rackOf?: (fs: unknown, d: any) => { read: boolean; rows: RackRow[] }; id?: string; title?: string; lead?: ReactNode; foot?: ReactNode;
  /** Show the link to System › Master Switch (false where no row of the rack is a master row). */
  master?: boolean;
}) {
  const held = fs !== undefined;
  const poll = usePoll(() => (held ? Promise.resolve(fs) : get(FS_PATH)), held ? 0 : FS_POLL_MS);
  const payload = held ? fs : poll.data;
  const rack = rackOf(payload, data);
  const [confirm, dialog] = useConfirm();
  const [status, setStatus] = useState<Record<string, RowStatus>>({});
  const change = async (r: SwitchRow, c: Change) => {
    if (!canChange(r, switchesOf(payload).canControl)) return;
    const t = rackConfirmText(r, c);
    const ok = await confirm({ title: t.title, tone: t.tone, confirmLabel: t.confirmLabel, typed: t.typed ?? undefined, body: <ConfirmBody t={t} /> });
    if (!ok) return;
    setStatus((s) => ({ ...s, [r.key]: { phase: "saving" } }));
    const res = await postSwitch(postBody(r, c));
    if (!res.ok) { setStatus((s) => ({ ...s, [r.key]: { phase: "failed", error: res.error } })); return; }
    setStatus((s) => ({ ...s, [r.key]: { phase: "saved" } }));
    await poll.refresh();
  };
  return (
    <Inst id={id} title={title} wide right={master ? <a href="/#/switches" className="inline-flex items-center gap-0.5 text-[11px] text-ok hover:underline" data-switches-link>System › Master Switch<ChevronRight className="h-3 w-3" /></a> : undefined}>
      <div className="flex flex-col" data-rack-read={rack.read ? "yes" : "no"}>
        {lead}
        {rack.rows.map((r) => <RackLine key={r.key} r={r} status={status[r.key]} onChange={change} />)}
        {foot}
      </div>
      {dialog}
    </Inst>
  );
});

/** The cockpit under the 5m chart: the lamp rail, then the instruments. */
export function AlgoCockpit({ data, tickAgeS, liveR, fs }: { data: any; tickAgeS: number | null; liveR: number | null; fs?: unknown }) {
  const rail: LampT[] = railOf(data, tickAgeS);
  const paper = obj(data?.paper);
  return (
    <div className="flex flex-col gap-3" data-al-cockpit>
      <h2 className="sr-only">Cockpit instruments</h2>
      <div className="flex flex-wrap gap-1.5" data-al-rail>
        {rail.map((l) => <Lamp key={l.key} attr={l.key} label={l.label} value={l.value} tone={l.tone} title={l.title} />)}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SignalInst data={data} />
        <AttitudeInst mtf={data?.mtf} />
        <ChecksInst validators={data?.validators} />
        <NoiseInst noise={data?.noise} />
        <TradeInst active={paper?.active_trade} liveR={liveR} />
        <EquityInst paper={paper} />
        <PerfInst stats={paper?.stats} grad={paper?.graduation} />
        <GradInst grad={paper?.graduation} stats={paper?.stats} />
        <PmInst pm={data?.pm_shadow} />
        <SwitchRack data={data} fs={fs} />
      </div>
    </div>
  );
}
