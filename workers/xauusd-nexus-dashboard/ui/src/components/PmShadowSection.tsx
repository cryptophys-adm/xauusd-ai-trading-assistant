// Technical › Algo Labs › PM shadow (RFC #943 stage A; the owner-approved mockup "Omega PM shadow", 2026-12-10): the
// ΔR-by-family chart, the gate as draft thresholds (ALI-D3 not decided), and Omega's positions with a 36-bar strip.
// Read only, R only, record only. A position is labelled by its side, status and time: its key is a row id, never a
// ticket. Its own file, so the Algo Labs page can move it as a unit. The pure view is lib/pmShadow.ts.
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { ShieldAlert } from "lucide-react";
import { Badge, Empty, Hint, Panel } from "./ui";
import { CHIP } from "../lib/tokens";
import {
  PM_HORIZON_BARS, PM_MODE_WORD, PM_OFF_NOTE, PM_QUESTION, PM_UNDECIDED, atText, barPct, gateWord, pText, pmShadowOf, positionLabel, rText, stripMarks,
  type PmFamilyRow, type PmPosition, type PmView
} from "../lib/pmShadow";

/** The section's anchor on the Algo Labs page (#/algo-labs, then this id). */
export const PM_SHADOW_ANCHOR = "pm-shadow";
const CELL = "mono text-right text-[11.5px] text-fg-2";
const ROW = "grid grid-cols-1 gap-x-3 gap-y-1.5 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_2.6rem_4.6rem_3.6rem_4.6rem_minmax(0,11rem)] lg:items-center";
const HATCH = { backgroundImage: "repeating-linear-gradient(135deg, var(--color-ghost-fill) 0 3px, transparent 3px 7px)" };

const Chip = ({ tone, children, title }: { tone: keyof typeof CHIP; children: ReactNode; title?: string }) =>
  <span className={clsx("chip px-1.5 py-0 text-[10.5px]", CHIP[tone])} title={title}>{children}</span>;

/** The mean's label sits past the bar's end; a long bar (over 30% of the track) has it across the centre line, so it never leaves the track. */
const labelAt = (right: boolean, pct: number) => {
  const across = pct > 30;
  const off = across ? "calc(50% + 6px)" : `calc(50% + ${pct}% + 6px)`;
  return right !== across ? { left: off } : { right: off };
};

function DeltaBar({ r }: { r: PmFamilyRow }) {
  const tone = r.info ? "info" : r.sample === "collecting" || r.sample === "none" ? "grey" : r.bar.side;
  const fill = tone === "better" ? "bg-ok-fill/80" : tone === "worse" ? "bg-fault-fill/80" : tone === "grey" ? "bg-off-fill/45" : "";
  const text = r.meanDelta == null ? "—" : rText(r.meanDelta, 3);
  const right = r.bar.side !== "worse";
  return (
    <div className="relative h-6 rounded-sm bg-white/3" role="img" aria-label={`${r.key}: mean change ${text} per position against Omega`}>
      <span className="absolute inset-y-0 left-1/2 w-px bg-white/25" aria-hidden="true" />
      {r.bar.side !== "none" ? (
        <span className={clsx("absolute top-1 h-4 rounded-[2px]", fill)}
          style={{ ...(right ? { left: "50%" } : { right: "50%" }), width: `${r.bar.pct}%`, ...(tone === "info" ? HATCH : {}) }} aria-hidden="true" />
      ) : null}
      <span className={clsx("mono absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[11px]", tone === "better" ? "text-ok" : tone === "worse" ? "text-fault" : tone === "info" ? "text-ghost" : "text-fg-2")}
        style={labelAt(right, r.bar.pct)}>{text}</span>
    </div>
  );
}

function FamilyRow({ r, decided }: { r: PmFamilyRow; decided: boolean }) {
  const g = gateWord(r, decided);
  return (
    <div className={clsx(ROW, "border-b border-white/5 py-2.5", r.info && "border-t border-dashed border-t-white/10")}>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5"><span className={clsx("mono text-[12.5px]", r.info ? "text-ghost" : "text-fg")}>{r.key}</span><Hint text={r.word} /></div>
        <div className="text-[11.5px] leading-snug text-fg-2">{r.word}</div>
      </div>
      <DeltaBar r={r} />
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-fg-2 lg:contents">
        <span className={clsx(CELL, "lg:text-right")}><span className="text-muted lg:hidden">n </span>{r.n}</span>
        <span className={CELL}><span className="text-muted lg:hidden">better / worse </span>{r.better} / {r.worse}</span>
        <span className={CELL}><span className="text-muted lg:hidden">sign p </span>{pText(r.signP)}</span>
        <span className={clsx(CELL, r.gate?.enough && r.worstDd != null && r.worstDd > 1 && "text-late")}><span className="text-muted lg:hidden">worst added DD </span>{r.worstDd == null ? "—" : `${r.worstDd.toFixed(2)}R`}</span>
      </div>
      <div className="lg:text-right"><Chip tone={g.tone} title={r.gate ? `${r.gate.nActed} of ${r.gate.nRequired} positions where the family acted (owner-modified left out)` : "combined runs every rule at once; it is information, not a gate family"}>{g.text}</Chip></div>
    </div>
  );
}

function Axis({ scale }: { scale: number }) {
  const ticks = [-scale, -scale / 2, 0, scale / 2, scale];
  return (
    <div className={clsx(ROW, "hidden pt-1 lg:grid")} aria-hidden="true">
      <span />
      <div className="relative h-4">
        {ticks.map((t, i) => <span key={i} className="mono absolute -translate-x-1/2 text-[10px] text-muted" style={{ left: `${(i / 4) * 100}%` }}>{t === 0 ? "0" : rText(t, scale >= 2 ? 1 : 2)}</span>)}
      </div>
    </div>
  );
}

function Strip({ p }: { p: PmPosition }) {
  const marks = stripMarks(p);
  const ticks = [0, 6, 12, 18, 24, 30, 36];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-end gap-x-2 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]">
        <span className="text-[10.5px] text-muted">bar</span>
        <div className="relative h-4" aria-hidden="true">
          {ticks.map((t) => <span key={t} className="mono absolute -translate-x-1/2 text-[10px] text-muted" style={{ left: `${barPct(t)}%` }}>{t}</span>)}
        </div>
      </div>
      {marks.map((m) => {
        const tone = m.kind === "acted" ? (m.delta != null && m.delta > 1e-9 ? "ok" : m.delta != null && m.delta < -1e-9 ? "fault" : "off") : m.kind === "pending" ? "shadow" : "off";
        const word = m.kind === "acted" ? `exits bar ${m.bar} · ${rText(m.cf)} · ΔR ${rText(m.delta)}`
          : m.kind === "actual" ? "kept Omega's exit"
          : m.kind === "pending" ? `running, bar ${m.bar}${m.lastAction ? ` · ${m.lastAction}` : ""}${m.wouldStop != null ? `, stop at ${rText(m.wouldStop)}` : ""}`
          : `skipped${p.families.find((f) => f.key === m.key)?.reason ? ` (${p.families.find((f) => f.key === m.key)?.reason})` : ""}`;
        return (
          <div key={m.key} className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-x-2 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]">
            <span className={clsx("mono truncate text-[11px]", m.key === "combined" ? "text-ghost" : "text-fg-2")}>{m.key}</span>
            <div className="min-w-0">
              <div className="relative h-3 rounded-sm bg-white/4" role="img" aria-label={`${m.key}: ${word}`}>
                {p.omegaBar != null ? <span className="absolute inset-y-0 w-px bg-fg/60" style={{ left: `${barPct(p.omegaBar)}%` }} aria-hidden="true" /> : null}
                {m.kind === "acted" || m.kind === "pending" ? (
                  <span className={clsx("absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border", tone === "ok" ? "border-ok-fill bg-ok-fill/80" : tone === "fault" ? "border-fault-fill bg-fault-fill/80" : tone === "shadow" ? "border-ghost-fill bg-ghost-fill/40" : "border-off-fill bg-off-fill/60")}
                    style={{ left: `${barPct(m.bar)}%` }} aria-hidden="true" />
                ) : null}
              </div>
              <div className={clsx("mono mt-0.5 text-[10.5px]", tone === "ok" ? "text-ok" : tone === "fault" ? "text-fault" : "text-muted")}>{word}</div>
            </div>
          </div>
        );
      })}
      <div className="text-[11px] text-muted">{p.omegaBar != null ? <>The white line is where Omega closed (bar {p.omegaBar}). </> : null}{PM_HORIZON_BARS} bars of 5m from the fill; a family that kept Omega&apos;s exit has its actual R.</div>
    </div>
  );
}

function PositionDetail({ p }: { p: PmPosition | null }) {
  if (!p) return <div className="glass-inner flex min-h-[140px] lg:self-start flex-col items-center justify-center gap-1 p-4 text-center"><span className="text-[13px] text-fg">Pick a position</span><span className="text-[12px] text-fg-2">See its 36 bars: where Omega closed, and where each family would have.</span></div>;
  return (
    <div className="glass-inner flex flex-col gap-2.5 p-3.5 lg:self-start">
      <div className="flex flex-wrap items-center gap-2">
        <span className={clsx("text-[13px]", p.side === "BUY" ? "text-bull" : p.side === "SELL" ? "text-bear" : "text-fg-2")}>{positionLabel(p)}</span>
        {p.ownerModified ? <Chip tone="late" title="Delegated or edited by the owner: counted apart, not in the gate">owner-modified</Chip> : null}
        <span className="mono ml-auto text-[10.5px] text-muted" title="The shadow's own row id for this position">row {p.key ?? "—"}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-fg-2">
        <span>Omega&apos;s result <span className="mono text-fg">{rText(p.actualR)}</span></span>
        <span>{p.status === "open" ? "last bar" : "recorded"} <span className="mono text-fg">{atText(p.at)}</span></span>
      </div>
      {p.status === "skipped" ? <div className="text-[12px] text-fg-2">Skipped as a whole{p.reason ? <> (<span className="mono">{p.reason}</span>)</> : null}: the shadow could not size R for it.</div> : <Strip p={p} />}
    </div>
  );
}

function Positions({ v, initialKey }: { v: PmView; initialKey?: string | null }) {
  // The newest closed position is open by default, so its strip shows without a click.
  const [sel, setSel] = useState<string | null>(initialKey ?? v.positions.find((p) => p.status === "closed")?.key ?? null);
  const cur = v.positions.find((p) => p.key === sel) ?? null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold text-fg">Positions</h3>
        <Hint text="Omega's recent and open positions in the window, newest first, at most 20. Each row is labelled by side, status and time; the small row id is the shadow's own. R only, no price." />
        <span className="ml-auto flex flex-wrap gap-1.5"><Badge>latest {v.positions.length}</Badge><Badge>{v.closed} closed · {v.open} open</Badge></span>
      </div>
      {v.positions.length === 0 ? <Empty when={`Fills from Omega's next position. The shadow replays at each 5m bar close and keeps ${v.windowDays ?? 90} days.`}>No position in the window yet</Empty> : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <ul className="flex flex-col gap-1 lg:max-h-[38rem] lg:overflow-y-auto lg:pr-1" aria-label="Positions">
            {v.positions.map((p, i) => (
              <li key={p.key ?? `i${i}`}>
                <button type="button" aria-pressed={cur === p} onClick={() => setSel(p.key)} disabled={!p.key}
                  className={clsx("flex min-h-[44px] w-full flex-col justify-center gap-0.5 rounded-lg border px-3 py-1.5 text-left text-[12px] transition motion-reduce:transition-none", cur === p ? "border-ok-fill/40 bg-ok-fill/8" : "border-white/5 bg-black/20 hover:border-white/15")}>
                  <span className="flex w-full items-center gap-2">
                    <span className={clsx("whitespace-nowrap", p.side === "BUY" ? "text-bull" : p.side === "SELL" ? "text-bear" : "text-fg-2")}>{p.side === "BUY" ? "▲ long" : p.side === "SELL" ? "▼ short" : "—"}</span>
                    <span className="min-w-0 flex-1 truncate text-fg-2">{p.status === "open" ? "open, tracking" : p.status === "skipped" ? "skipped" : "closed"}</span>
                    {p.ownerModified ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-late-fill" title="owner-modified" aria-label="owner-modified" /> : null}
                    <span className="mono w-14 text-right text-fg">{rText(p.actualR)}</span>
                  </span>
                  <span className="mono truncate text-[10.5px] text-muted">{atText(p.at)}</span>
                </button>
                {/* On a phone the opened position's strip sits under its own row; from lg it has the column beside the list. */}
                {cur === p ? <div className="mt-1 lg:hidden"><PositionDetail p={p} /></div> : null}
              </li>
            ))}
          </ul>
          <div className={clsx("lg:block lg:self-start", cur && "hidden")}><PositionDetail p={cur} /></div>
        </div>
      )}
    </div>
  );
}

/** The whole PM shadow section. `d` is the read's pm_shadow; `error` is the read's failure when nothing came back. */
export function PmShadowSection({ d, error = null, initialKey = null }: { d: unknown; error?: string | null; initialKey?: string | null }) {
  const v = pmShadowOf(d);
  const mode = v?.mode ?? "off";
  return (
    <div id={PM_SHADOW_ANCHOR} className="scroll-mt-24">
      <Panel title="Omega PM shadow" icon={<ShieldAlert className="h-3.5 w-3.5 text-ok" />}
        hint="RFC #943 stage A: Algo Labs' position-management rules replayed on Omega's own positions at each 5m bar close, on the executor broker's own bars. Each family sits on top of what Omega did: its exit is its own trigger or Omega's, whichever came first. Record only: nothing here commands Omega."
        right={<span className="flex flex-wrap gap-1.5"><Badge tone={mode === "off" ? "off" : "shadow"}>pm_shadow · {mode}</Badge><Badge>R only · never commands Omega</Badge></span>}>
        {error && !v ? (
          <div className="glass-inner flex flex-col gap-1.5 p-3.5"><span className="mono text-[13px] text-fg">GET /api/algo-labs · {error}</span><span className="text-[12px] text-fg-2">The PM shadow could not be read. It fills on the page&apos;s next good read (every 60 s).</span></div>
        ) : !v ? (
          <Empty when="This read carries no pm_shadow: the AI Worker answering predates PR-ALI1.">PM shadow unread</Empty>
        ) : v.mode === "off" ? (
          <Empty when={PM_OFF_NOTE}>Shadow off</Empty>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="mono flex flex-wrap gap-x-2 gap-y-0.5 text-[11.5px] text-fg-2">
              <span>window {v.windowDays ?? "—"} days</span><span>·</span><span>{v.closedInWindow} closed with R</span><span>·</span><span>{v.tracking} open, tracking</span><span>·</span>
              <span>last run {v.lastRun ? atText(v.lastRun.at) : "—"}</span>
              <span className="sr-only">{PM_MODE_WORD[v.mode] ?? v.mode}</span>
            </div>
            {v.lastRun && !v.lastRun.ok ? (
              <div className={clsx("rounded-lg border px-3 py-2 text-[12px]", v.lastRun.status === "failed" ? "border-fault-fill/35 bg-fault-fill/8 text-fault" : "border-late-fill/35 bg-late-fill/8 text-late")}>
                Last run {v.lastRun.word}{v.lastRun.reason && v.lastRun.status !== "failed" ? <span className="text-fg-2"> ({v.lastRun.reason})</span> : null}. The figures below are from earlier runs.
              </div>
            ) : null}
            <p className="max-w-[72ch] text-[12.5px] leading-relaxed text-fg">{PM_QUESTION}</p>
            {v.collecting ? <p className="text-[12px] text-fg-2">Collecting: no family has {v.thresholds.min_acted} positions where it acted yet, so every bar is grey until it does.</p> : null}
            <div>
              <div className={clsx(ROW, "hidden border-b border-white/10 pb-1.5 text-[11px] text-muted lg:grid")}>
                <span>Family</span>
                <span className="flex justify-between"><span className="text-fault">◂ worse than Omega</span><span className="text-ok">better than Omega ▸</span></span>
                <span className="text-right">n</span><span className="text-right">better / worse</span><span className="text-right">sign p</span><span className="text-right">worst added DD</span><span className="text-right">draft gate</span>
              </div>
              {v.rows.map((r) => <FamilyRow key={r.key} r={r} decided={v.decided} />)}
              <Axis scale={v.scale} />
            </div>
            <div className="flex flex-col gap-1.5 text-[12px] text-fg-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-fg">Gate (RFC #943)</span>
                <Chip tone="off">{v.decided ? "decided" : "not decided yet"}</Chip>
                <Chip tone="plain">n acted ≥ {v.thresholds.min_acted}</Chip>
                <Chip tone="plain">mean ΔR &gt; {v.thresholds.mean_delta_r_gt} with sign p &lt; {v.thresholds.sign_p_lt}</Chip>
                <Chip tone="plain">worst added drawdown ≤ {v.thresholds.max_added_dd_r}R</Chip>
                <Hint text={PM_UNDECIDED} />
              </div>
              {!v.decided ? <span>{PM_UNDECIDED}</span> : null}
              <div className="flex flex-wrap items-center gap-1.5">
                {v.ownerModified > 0 ? <span>{v.ownerModified} owner-modified {v.ownerModified === 1 ? "position" : "positions"} counted apart, not in the gate</span> : <span>No owner-modified position</span>}
                {v.skipped.length ? <><span className="text-muted">· skipped rows</span>{v.skipped.map((s) => <Chip key={s.reason} tone="plain" title={s.word}>{s.reason} {s.n}</Chip>)}</> : null}
              </div>
            </div>
            <Positions v={v} initialKey={initialKey} />
          </div>
        )}
      </Panel>
    </div>
  );
}
