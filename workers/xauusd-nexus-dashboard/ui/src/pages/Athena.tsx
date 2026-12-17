import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { GitCompare, NotebookPen, Radar, ShieldCheck } from "lucide-react";
import { Badge, Empty, Hint, Panel, PollBody } from "../components/ui";
import { intelGet } from "../lib/intel";
import { T, TEXT, type Tone } from "../lib/tokens";
import { usePoll, type Poll } from "../lib/usePoll";
import {
  ATHENA_BANNER, ATHENA_HINT, ATHENA_OFF_TEXT, ATHENA_READS, ATHENA_SWITCH, BASELINE_HINT, CLOUD_HINT, GAP_HINT, GATE_HINT, HISTORY_HINT, LOCK_HINT,
  EXP_ARMS, EXP_HINT, NOT_LIVE_HINT, NOT_LIVE_WORD, RULE_HINT, VARIANTS, VARIANT_HINT, WEEK_SERIES, athenaState, barCloseText, closedRows, costNote, curveOf, decisionRows, entryOk, exitCounts, exitTone, exitWord,
  expArmRows, expLabel, expWeekTotals, gateReady, gateRows, gateTone, gateWord, hasExperimental, hoursOf, incompleteKind, isExpArm, liveHint, liveText, liveVersionOf, leanText, ledgerEmpty, lockWord, markOf, modeWord, openRows, quorumText, rText, rTone, reasonTone, reasonWord, sideOf, sideTone, sideWord,
  totalTiles, trendRows, variantRead, weekRows, weekTotals, type AthenaState, type LiveVersion, type Variant
} from "../lib/athena";

// Athena (owner 2026-12-17: "menu Athena setelah Execution, owner only, 3 halaman"; RFC #1064 NL-1 and NL-2): Live
// Reading, Paper Ledger and vs Omega, over the three Athena reads only (lib/athena.ts ATHENA_READS). Owner only (App.tsx
// OWNER_PAGES: a viewer gets the Owner only page and sends none of these reads). R only: no price, level or account
// figure. Record only: no order is sent and no decision reads Athena. Each view is pure over its body (render-check).

const ICON = "h-[18px] w-[18px] text-cyan-300";

function Frame({ children, page, state }: { children: ReactNode; page: string; state: AthenaState }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5" data-athena-page={page} data-athena-state={state}>{children}</div>;
}

/** The trail, the title with its ⓘ, the switch's mode and the record-only banner. */
export function AthenaHeading({ title, icon, d }: { title: string; icon: ReactNode; d: unknown }) {
  const mode = modeWord(d);
  return (
    <>
      <div className="text-[12px] text-muted">Athena › {title}</div>
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">{icon}{title}</h1>
        <Hint text={ATHENA_HINT} />
        <span tabIndex={0} className="cursor-help" title={`${ATHENA_SWITCH} · ${mode}`} aria-label={`${ATHENA_SWITCH} · ${mode}`}>
          <Badge tone={mode === "record" ? "shadow" : "off"}>{`${ATHENA_SWITCH} · ${mode}`}</Badge>
        </span>
      </div>
      <div className="flex items-center gap-2 rounded-lg border border-ghost-fill/30 bg-ghost-fill/10 px-3 py-2 text-[12.5px] text-ghost" role="note" data-athena-banner>
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{ATHENA_BANNER}
      </div>
    </>
  );
}

/** Off or not enough history: one clear empty state; null when the body is a reading. */
export function AthenaStateNote({ d }: { d: unknown }) {
  const s = athenaState(d);
  if (s === "off") return <Empty when={`${ATHENA_SWITCH} is off on the AI Worker, so nothing is recorded yet.`}>{ATHENA_OFF_TEXT}</Empty>;
  if (s === "no_history") {
    return incompleteKind(d) === "gap"
      ? <div data-athena-history="gap"><Empty when={GAP_HINT}>Incomplete bars</Empty></div>
      : <div data-athena-history="short"><Empty when={HISTORY_HINT}>Not enough history yet</Empty></div>;
  }
  return null;
}

/** Before the first answer: the read's skeleton or its error, under the page's heading. */
export function AthenaUnread({ page, title, icon, poll }: { page: string; title: string; icon: ReactNode; poll: Poll }) {
  return (
    <Frame page={page} state="unread">
      <AthenaHeading title={title} icon={icon} d={null} />
      <Panel poll={poll}><PollBody poll={poll}>{null}</PollBody></Panel>
    </Frame>
  );
}

// ---------------------------------------------------------------- Live Reading

/** One reading as a bar from the middle (−1 left, +1 right), the mark drawn on both sides. */
export function LeanBar({ lean, mark }: { lean: number | null; mark: number }) {
  const x = (v: number) => 100 + v * 100;
  const fill = lean == null ? T.offFill : Math.abs(lean) < mark ? T.neutralFill : lean > 0 ? T.bullFill : T.bearFill;
  const lo = lean == null ? 100 : Math.min(100, x(lean)), w = lean == null ? 0 : Math.abs(x(lean) - 100);
  return (
    <svg viewBox="0 0 200 14" preserveAspectRatio="none" className="h-3.5 w-full" aria-hidden="true">
      <rect x="0" y="4" width="200" height="6" rx="3" fill={T.track} />
      <rect x={lo} y="4" width={w} height="6" rx="2" fill={fill} />
      <line x1="100" x2="100" y1="1" y2="13" stroke={T.dim} strokeWidth="1" />
      {[x(mark), x(-mark)].map((m) => <line key={m} x1={m} x2={m} y1="0" y2="14" stroke={T.fg2} strokeWidth="1" strokeDasharray="2 2" />)}
    </svg>
  );
}

const tick = (p: boolean | null) => (p == null ? <span className="text-off">—</span> : p ? <span className="text-ok" aria-label="at the mark">✓</span> : <span className="text-off" aria-label="short of the mark">✗</span>);

export function TrendPanel({ d, poll }: { d: unknown; poll?: Poll }) {
  const mark = markOf(d);
  const rows = trendRows(d);
  return (
    <Panel title="Four trends" hint={RULE_HINT} poll={poll}>
      <div className="mb-2 grid grid-cols-[36px_1fr_56px_96px_16px] gap-2.5 text-[11px] text-muted">
        <span /><span className="flex justify-between"><span>−1 bearish</span><span>{`mark ±${mark.toFixed(2)}`}</span><span>+1 bullish</span></span><span /><span /><span />
      </div>
      <div className="flex flex-col gap-2.5">
        {rows.map((r) => (
          <div key={r.tf} className="grid grid-cols-[36px_1fr_56px_96px_16px] items-center gap-2.5" data-athena-tf={r.tf}>
            <span className="mono text-[12px] font-semibold text-fg">{r.label}</span>
            <LeanBar lean={r.lean} mark={mark} />
            <span className={clsx("mono text-right text-[12.5px]", r.lean == null ? "text-off" : Math.abs(r.lean) < mark ? "text-neutral" : r.lean > 0 ? "text-bull" : "text-bear")}>{leanText(r.lean)}</span>
            <span className="mono text-[11.5px] text-fg-2" title={CLOUD_HINT}>{`cloud ${leanText(r.cloud)}`}</span>
            {tick(r.passes)}
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function EntryPanel({ d }: { d: unknown }) {
  const side = sideOf((d as any)?.side);
  const ok = entryOk(d);
  const h = hoursOf(d);
  return (
    <Panel title="Entry rule" hint="The quorum's side, and whether all four readings are at the mark on that side at this 15m close.">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="glass-inner p-3">
          <div className="text-[11px] text-muted">Quorum side</div>
          <div className={clsx("mono mt-1 text-[18px] font-semibold", TEXT[sideTone(side)])} data-athena-side={side ?? "none"}>{sideWord(side)}</div>
          {quorumText(d) ? <div className="mono mt-1 text-[11.5px] text-fg-2" data-athena-quorum>{quorumText(d)}</div> : null}
        </div>
        <div className="glass-inner p-3">
          <div className="text-[11px] text-muted">Entry rule now</div>
          <div className={clsx("mt-1 text-[18px] font-semibold", ok == null ? "text-off" : ok ? "text-ok" : "text-fg-2")} data-athena-entry={ok == null ? "unknown" : ok ? "holds" : "not"}>
            {ok == null ? "Not read" : ok ? "Holds" : "Does not hold"}
          </div>
          {(d as any)?.reason ? <div className="mt-1"><Badge tone={reasonTone((d as any).reason)}>{reasonWord((d as any).reason)}</Badge></div> : null}
        </div>
        <div className="glass-inner p-3">
          <div className="flex items-center gap-1 text-[11px] text-muted">Trading hours<Hint text="Readings are taken at 15m closes inside these hours only." /></div>
          <div className="mono mt-1 text-[13px] text-fg" data-athena-hours>{`${h.from}–${h.to} UTC · ${h.gmt7} GMT+7`}</div>
          <div className="mt-1">{h.open == null ? null : <Badge tone={h.open ? "ok" : "off"}>{h.open ? "Inside the hours" : "Outside the hours"}</Badge>}</div>
        </div>
      </div>
      <div className="mt-3 text-[11.5px] text-muted">{`Bar close ${barCloseText(d)}`}</div>
    </Panel>
  );
}

export function DecisionsPanel({ d }: { d: unknown }) {
  const rows = decisionRows(d);
  return (
    <Panel title="Recent decisions" hint="The latest 15m closes Athena read, newest first. Entry: the rule held inside the hours, so a paper entry was attempted.">
      {rows.length === 0 ? <Empty>No decision recorded yet</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]" data-athena-decisions={rows.length}>
            <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Bar close</th><th className="pr-3 font-medium">Side</th><th className="pr-3 font-medium">Entry rule</th><th className="pr-3 font-medium">Stance</th><th className="font-medium">Why</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-white/5">
                  <td className="mono py-1.5 pr-3 text-fg-2">{r.at}</td>
                  <td className={clsx("mono pr-3", TEXT[sideTone(r.side)])}>{sideWord(r.side)}</td>
                  <td className={clsx("pr-3", r.held ? "text-ok" : "text-fg-2")}>{r.held == null ? "—" : r.held ? "Holds" : "Does not hold"}</td>
                  <td className={clsx("mono pr-3", TEXT[sideTone(sideOf(r.stance))])}>{r.stance}</td>
                  <td><Badge tone={reasonTone(r.reason)}>{reasonWord(r.reason)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export function ReadingView({ d, poll }: { d: unknown; poll?: Poll }) {
  const s = athenaState(d);
  return (
    <Frame page="reading" state={s}>
      <AthenaHeading title="Live Reading" icon={<Radar className={ICON} />} d={d} />
      {s === "off" ? <AthenaStateNote d={d} /> : (
        <>
          {s === "no_history" ? <AthenaStateNote d={d} /> : null}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <TrendPanel d={d} poll={poll} />
            <EntryPanel d={d} />
          </div>
          <DecisionsPanel d={d} />
        </>
      )}
    </Frame>
  );
}

export function AthenaReading() {
  const poll = usePoll(() => intelGet(ATHENA_READS, "reading"), ATHENA_READS.reading.everyMs);
  if (poll.data == null) return <AthenaUnread page="reading" title="Live Reading" icon={<Radar className={ICON} />} poll={poll} />;
  return <ReadingView d={poll.data} poll={poll} />;
}

// ---------------------------------------------------------------- Paper Ledger

/** An experimental arm's tag (violet): "Experimental, not the live version"; ⓘ on hover or focus. */
export function ExpBadge({ label }: { label: string }) {
  return <span tabIndex={0} className="cursor-help" title={EXP_HINT} aria-label={`${label}. ${EXP_HINT}`} data-athena-live="experimental"><Badge tone="shadow">{label}</Badge></span>;
}

/**
 * The live version's badge on the 1-position arm (cyan), "Not traded live" on up to 5 (grey), or the experimental tag
 * (violet) on an experimental arm; ⓘ on hover or focus.
 */
export function LiveBadge({ live, variant, exp }: { live: LiveVersion | null; variant: Variant; exp?: string }) {
  if (isExpArm(variant)) return <ExpBadge label={exp ?? expLabel()} />;
  if (variant === 5) {
    return <span tabIndex={0} className="cursor-help" title={NOT_LIVE_HINT} aria-label={`${NOT_LIVE_WORD}. ${NOT_LIVE_HINT}`} data-athena-live="no"><Badge tone="off">{NOT_LIVE_WORD}</Badge></span>;
  }
  if (!live) return null;
  return <span tabIndex={0} className="cursor-help" title={liveHint(live)} aria-label={liveHint(live)} data-athena-live={live.tag}><Badge tone="ok">{liveText(live)}</Badge></span>;
}

export function VariantToggle({ variant, onPick, live = null, exp }: { variant: Variant; onPick?: (v: Variant) => void; live?: LiveVersion | null; exp?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-athena-variant={variant}>
      <div role="tablist" aria-label="Positions" className="inline-flex w-fit gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
        {VARIANTS.map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={v === variant} onClick={() => onPick?.(v)}
            className={clsx("h-11 rounded-md px-3.5 text-[12.5px] sm:h-8", v === 1 ? "font-semibold" : "font-medium", v === variant ? "bg-white/10 text-fg ring-1 ring-white/20" : v === 1 ? "text-fg-2 hover:text-fg" : "text-muted hover:text-fg-2")}>
            {v === 1 ? `${label} · of record` : <>{label}<span className="ml-1 text-[11px] font-normal text-muted">· not traded live</span></>}
          </button>
        ))}
      </div>
      <Hint text={VARIANT_HINT} />
      <div role="tablist" aria-label="Experimental arms" className="inline-flex w-fit items-center gap-0.5 rounded-lg border border-dashed border-ghost-fill/30 bg-black/20 p-0.5" data-athena-arms={EXP_ARMS.length}>
        <span className="px-2 text-[11px] text-ghost">Experimental</span>
        {EXP_ARMS.map((a) => (
          <button key={a.arm} type="button" role="tab" aria-selected={a.arm === variant} title={a.hint} onClick={() => onPick?.(a.arm)} data-athena-arm={a.arm}
            className={clsx("h-11 rounded-md px-3 text-[12px] font-medium sm:h-8", a.arm === variant ? "bg-ghost-fill/15 text-fg ring-1 ring-ghost-fill/40" : "text-muted hover:text-fg-2")}>
            {a.label}
          </button>
        ))}
      </div>
      <LiveBadge live={live} variant={variant} exp={exp} />
    </div>
  );
}

/** The R curve: the running net R, a zero line, the last value. */
export function RCurve({ points }: { points: number[] }) {
  if (points.length < 2) return <Empty when="The curve draws from the second closed trade.">{`${points.length} closed trade${points.length === 1 ? "" : "s"}`}</Empty>;
  const lo = Math.min(0, ...points), hi = Math.max(0, ...points);
  const span = hi - lo || 1;
  const W = 600, H = 120, pad = 6;
  const x = (i: number) => pad + (i / (points.length - 1)) * (W - 2 * pad);
  const y = (v: number) => pad + ((hi - v) / span) * (H - 2 * pad);
  const last = points[points.length - 1];
  return (
    <div data-athena-curve={points.length}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-[120px] w-full" role="img" aria-label={`R curve, ${points.length} points, last ${rText(last, 1)}`}>
        <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} stroke={T.dim} strokeDasharray="3 3" />
        <polyline points={points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} fill="none" stroke={last >= 0 ? T.bullFill : T.bearFill} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{`low ${rText(lo, 1)}`}</span><span className={TEXT[rTone(last)]}>{`now ${rText(last, 1)}`}</span><span>{`high ${rText(hi, 1)}`}</span></div>
    </div>
  );
}

const LOCK_TONE = (n: number): Tone => (n > 0 ? "ok" : "off");

export function LedgerView({ d, variant = 1, onVariant, poll }: { d: unknown; variant?: Variant; onVariant?: (v: Variant) => void; poll?: Poll }) {
  const s = athenaState(d);
  const open = openRows(d), closed = closedRows(d);
  return (
    <Frame page="ledger" state={s}>
      <AthenaHeading title="Paper Ledger" icon={<NotebookPen className={ICON} />} d={d} />
      <VariantToggle variant={variant} onPick={onVariant} live={isExpArm(variant) ? null : liveVersionOf(d)} exp={expLabel(d)} />
      {isExpArm(variant) ? <div className="text-[11.5px] text-ghost" data-athena-exp-note>{EXP_ARMS.find((a) => a.arm === variant)!.hint}</div> : null}
      {s === "off" ? <AthenaStateNote d={d} /> : (
        <>
          {s === "no_history" ? <AthenaStateNote d={d} /> : null}
          <div className="text-[11.5px] text-muted" data-athena-cost>{costNote(d)}</div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7" data-athena-totals>
            {totalTiles(d).map((t) => (
              <div key={t.key} className="glass p-3" data-athena-total={t.key}>
                <div className="text-[11px] font-medium text-muted">{t.label}</div>
                <div className={clsx("mono mt-1.5 text-[18px] font-semibold leading-none", TEXT[t.tone])}>{t.value}</div>
              </div>
            ))}
          </div>
          {ledgerEmpty(d) ? <Empty when="A paper position opens when the entry rule holds at a 15m close inside the hours.">No paper position yet</Empty> : (
            <>
              <Panel title="R curve" hint="Net R after each closed paper position in the list (the latest 100), at the modelled cost." poll={poll}>
                <RCurve points={curveOf(d)} />
                {exitCounts(d).length ? (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5" data-athena-exits>
                    <span className="text-[11px] text-muted">Exits</span>
                    {exitCounts(d).map((x) => <Badge key={x.key} tone={x.tone}>{`${x.word} · ${x.n}`}</Badge>)}
                  </div>
                ) : null}
              </Panel>
              <Panel title={`Open · ${open.length}`} hint={LOCK_HINT}>
                {open.length === 0 ? <Empty>No open paper position</Empty> : (
                  <div className="overflow-x-auto"><table className="w-full text-[12px]" data-athena-open={open.length}>
                    <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Opened</th><th className="pr-3 font-medium">Side</th><th className="pr-3 font-medium">Now</th><th className="pr-3 font-medium">Held</th><th className="font-medium">Lock</th></tr></thead>
                    <tbody>{open.map((r) => (
                      <tr key={r.id} className="border-t border-white/5">
                        <td className="mono py-1.5 pr-3 text-fg-2">{r.opened}</td>
                        <td className={clsx("mono pr-3", TEXT[sideTone(r.side)])}>{sideWord(r.side)}</td>
                        <td className={clsx("mono pr-3", TEXT[rTone(r.rNow)])}>{rText(r.rNow)}</td>
                        <td className="mono pr-3 text-fg-2">{r.held}</td>
                        <td><Badge tone={LOCK_TONE(r.lock)}>{lockWord(r.lock)}</Badge></td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                )}
              </Panel>
              <Panel title={`Closed · ${closed.length}`} hint="Each closed paper position, newest first, in R with how it ended.">
                {closed.length === 0 ? <Empty>No closed paper position yet</Empty> : (
                  <div className="overflow-x-auto"><table className="w-full text-[12px]" data-athena-closed={closed.length}>
                    <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Closed</th><th className="pr-3 font-medium">Side</th><th className="pr-3 font-medium">R</th><th className="pr-3 font-medium">Held</th><th className="pr-3 font-medium">Lock</th><th className="font-medium">Exit</th></tr></thead>
                    <tbody>{closed.map((r) => (
                      <tr key={r.id} className="border-t border-white/5">
                        <td className="mono py-1.5 pr-3 text-fg-2">{r.closed}</td>
                        <td className={clsx("mono pr-3", TEXT[sideTone(r.side)])}>{sideWord(r.side)}</td>
                        <td className={clsx("mono pr-3", TEXT[rTone(r.r)])}>{rText(r.r)}</td>
                        <td className="mono pr-3 text-fg-2">{r.held}</td>
                        <td className="pr-3"><Badge tone={LOCK_TONE(r.lock)}>{lockWord(r.lock)}</Badge></td>
                        <td><Badge tone={exitTone(r.exit)}>{exitWord(r.exit)}</Badge></td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                )}
              </Panel>
            </>
          )}
        </>
      )}
    </Frame>
  );
}

export function AthenaLedger() {
  const [variant, setVariant] = useState<Variant>(1);
  const key = variantRead(variant);
  const poll = usePoll(() => intelGet(ATHENA_READS, key), ATHENA_READS[key].everyMs, [key]);
  if (poll.data == null) return <AthenaUnread page="ledger" title="Paper Ledger" icon={<NotebookPen className={ICON} />} poll={poll} />;
  return <LedgerView d={poll.data} variant={variant} onVariant={setVariant} poll={poll} />;
}

// ---------------------------------------------------------------- vs Omega

/** The weeks as grouped bars from a zero line: Athena, Omega realised, the 1H-only baseline. */
export function WeekBars({ weeks }: { weeks: ReturnType<typeof weekRows> }) {
  const vals = weeks.flatMap((w) => [w.athena, w.omega, w.baseline]).filter((v): v is number => v != null);
  const hi = Math.max(0.5, ...vals.map((v) => Math.abs(v)));
  const W = 600, H = 140, mid = H / 2, slot = W / Math.max(1, weeks.length), bw = Math.max(3, Math.min(18, slot / 4.5));
  const h = (v: number) => (Math.abs(v) / hi) * (mid - 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-[140px] w-full" role="img" aria-label={`Weekly R over ${weeks.length} weeks`} data-athena-weeks={weeks.length}>
      <line x1="0" x2={W} y1={mid} y2={mid} stroke={T.dim} />
      {weeks.map((w, i) => WEEK_SERIES.map((s, j) => {
        const v = w[s.key];
        if (v == null) return null;
        const x = i * slot + slot / 2 + (j - 1) * (bw + 2) - bw / 2;
        return <rect key={`${i}-${s.key}`} x={x.toFixed(1)} width={bw.toFixed(1)} y={(v >= 0 ? mid - h(v) : mid).toFixed(1)} height={Math.max(0.5, h(v)).toFixed(1)} fill={s.color} opacity={s.key === "athena" ? 1 : 0.75} />;
      }))}
    </svg>
  );
}

export function GateCard({ d }: { d: unknown }) {
  const rows = gateRows(d);
  return (
    <Panel title="Stage 1 gate" hint={GATE_HINT}>
      {gateReady(d) ? <div className="mb-2.5"><Badge tone="ok">Both counts reached: the verdict is the owner&apos;s</Badge></div> : null}
      <div className="flex flex-col gap-2.5" data-athena-gate>
        {rows.map((r) => (
          <div key={r.key} className="glass-inner p-3" data-athena-gate-row={r.key} data-met={r.met == null ? "unknown" : String(r.met)}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[12px] text-fg-2">{r.label}</span>
              <Badge tone={gateTone(r.met)}>{gateWord(r.met)}</Badge>
            </div>
            <div className="mt-1 flex items-baseline gap-2"><span className="mono text-[15px] font-semibold text-fg">{r.value}</span><span className="text-[11.5px] text-muted">{r.need}</span></div>
            {r.progress == null ? null : (
              <div className="mt-2 h-1.5 w-full rounded-full bg-white/5"><div className={clsx("h-1.5 rounded-full", r.met ? "bg-ok-fill" : "bg-off-fill")} style={{ width: `${Math.round(r.progress * 100)}%` }} /></div>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** The experimental arms beside the live arm: their totals and weekly R. Separate from the stage-1 gate, which they never feed. */
export function ExperimentalPanel({ d, weeks }: { d: unknown; weeks: ReturnType<typeof weekRows> }) {
  const arms = expArmRows(d);
  const tot = expWeekTotals(weeks), live = weekTotals(weeks).athena;
  const label = expLabel(d);
  return (
    <Panel title="Experimental arms" hint={`${EXP_HINT} Same entries as Athena, 1 position, which is shown first for reference.`}>
      <div className="flex flex-col gap-3" data-athena-experimental={arms.length}>
        <div className="flex flex-wrap items-center gap-2"><ExpBadge label={label} /><span className="text-[11.5px] text-muted">Not part of the stage-1 gate.</span></div>
        {arms.length ? (
          <div className="overflow-x-auto"><table className="w-full text-[12px]" data-athena-exp-totals={arms.length}>
            <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Arm</th>{arms[0].tiles.map((t) => <th key={t.key} className="pr-3 text-right font-medium">{t.label}</th>)}</tr></thead>
            <tbody>{arms.map((a) => (
              <tr key={a.arm} className="border-t border-white/5" data-athena-exp-arm={a.arm}>
                <td className="py-1.5 pr-3 text-fg-2" title={EXP_ARMS.find((x) => x.arm === a.arm)?.hint}>{a.label}</td>
                {a.tiles.map((t) => <td key={t.key} className={clsx("mono pr-3 text-right", TEXT[t.tone])}>{t.value}</td>)}
              </tr>
            ))}</tbody>
          </table></div>
        ) : null}
        {weeks.length ? (
          <div className="overflow-x-auto"><table className="w-full text-[12px]" data-athena-exp-weeks={weeks.length}>
            <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Week of</th><th className="pr-3 text-right font-medium">Athena, 1 position</th>{EXP_ARMS.map((a) => <th key={a.arm} className="pr-3 text-right font-medium">{a.label}</th>)}</tr></thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w.week} className="border-t border-white/5">
                  <td className="mono py-1.5 pr-3 text-fg-2">{w.label}</td>
                  <td className="mono pr-3 text-right text-fg-2">{rText(w.athena, 1)}</td>
                  {EXP_ARMS.map((a) => <td key={a.arm} className={clsx("mono pr-3 text-right", TEXT[rTone(w[a.arm])])}>{rText(w[a.arm], 1)}</td>)}
                </tr>
              ))}
              <tr className="border-t border-white/10 font-semibold">
                <td className="py-1.5 pr-3 text-fg">Total</td>
                <td className="mono pr-3 text-right text-fg-2">{rText(live, 1)}</td>
                {EXP_ARMS.map((a) => <td key={a.arm} className={clsx("mono pr-3 text-right", TEXT[rTone(tot[a.arm])])}>{rText(tot[a.arm], 1)}</td>)}
              </tr>
            </tbody>
          </table></div>
        ) : null}
      </div>
    </Panel>
  );
}

export function CompareView({ d, poll }: { d: unknown; poll?: Poll }) {
  const s = athenaState(d);
  const weeks = weekRows(d);
  const tot = weekTotals(weeks);
  const live = liveVersionOf(d);
  return (
    <Frame page="compare" state={s}>
      <AthenaHeading title="vs Omega" icon={<GitCompare className={ICON} />} d={d} />
      {s === "off" ? <AthenaStateNote d={d} /> : (
        <>
          {s === "no_history" ? <AthenaStateNote d={d} /> : null}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[2fr_1fr]">
            <Panel title="Weekly R" hint={`Athena's paper R (1 position) beside Omega's realised R and the 1H-only baseline, per trading week. ${BASELINE_HINT}`} poll={poll}>
              {weeks.length === 0 ? <Empty when="The first week shows once a trading week of records has closed.">No week recorded yet</Empty> : (
                <>
                  <div className="mb-2 flex flex-wrap gap-3 text-[11.5px]">
                    {WEEK_SERIES.map((x) => <span key={x.key} className="inline-flex items-center gap-1.5 text-fg-2"><span className="inline-block h-2 w-2 rounded-sm" style={{ background: x.color }} />{x.label}{x.key === "athena" && live ? <LiveBadge live={live} variant={1} /> : null}</span>)}
                  </div>
                  <WeekBars weeks={weeks} />
                  <div className="mt-3 overflow-x-auto"><table className="w-full text-[12px]" data-athena-week-table={weeks.length}>
                    <thead><tr className="text-left text-[11px] text-muted"><th className="py-1.5 pr-3 font-medium">Week of</th>{WEEK_SERIES.map((x) => <th key={x.key} className="pr-3 text-right font-medium">{x.label}</th>)}<th className="pr-3 text-right font-normal text-muted" data-athena-up5="secondary">Athena, up to 5<span className="block text-[10.5px]">{NOT_LIVE_WORD.toLowerCase()}</span></th></tr></thead>
                    <tbody>
                      {weeks.map((w) => (
                        <tr key={w.week} className="border-t border-white/5">
                          <td className="mono py-1.5 pr-3 text-fg-2">{w.label}</td>
                          {WEEK_SERIES.map((x) => <td key={x.key} className={clsx("mono pr-3 text-right", TEXT[rTone(w[x.key])])}>{rText(w[x.key], 1)}</td>)}
                          <td className="mono pr-3 text-right text-muted">{rText(w.athena5, 1)}</td>
                        </tr>
                      ))}
                      <tr className="border-t border-white/10 font-semibold">
                        <td className="py-1.5 pr-3 text-fg">Total</td>
                        {WEEK_SERIES.map((x) => <td key={x.key} className={clsx("mono pr-3 text-right", TEXT[rTone(tot[x.key])])}>{rText(tot[x.key], 1)}</td>)}
                        <td className="mono pr-3 text-right font-normal text-muted">{rText(tot.athena5, 1)}</td>
                      </tr>
                    </tbody>
                  </table></div>
                </>
              )}
            </Panel>
            <GateCard d={d} />
          </div>
          {hasExperimental(d, weeks) ? <ExperimentalPanel d={d} weeks={weeks} /> : null}
        </>
      )}
    </Frame>
  );
}

export function AthenaCompare() {
  const poll = usePoll(() => intelGet(ATHENA_READS, "compare"), ATHENA_READS.compare.everyMs);
  if (poll.data == null) return <AthenaUnread page="compare" title="vs Omega" icon={<GitCompare className={ICON} />} poll={poll} />;
  return <CompareView d={poll.data} poll={poll} />;
}
