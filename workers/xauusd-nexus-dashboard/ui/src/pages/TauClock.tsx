import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Activity, BookOpen, Clock3, FlaskConical, ListOrdered, Settings2, Timer } from "lucide-react";
import { Badge, Empty, Hint, Kpi, Panel, PollBody } from "../components/ui";
import SwitchCard from "../components/SwitchCard";
import { homeKeys } from "../lib/switchHomes";
import { TAU_CLOCK_READS, intelGet, num, obj, str } from "../lib/intel";
import { T, rgba } from "../lib/tokens";
import { usePoll, type Poll } from "../lib/usePoll";
import {
  RECORD_PAGE, SLOTS, TAU_HINT, TAU_HREF, TAU_RECORD_ONLY, TAU_SIZES, TAU_SWITCH, TAU_TABS, TAU_VENUE_TEXT, barsNewestFirst, bothClocks, dayCurve, daySummary,
  fmtMin, fmtRate, fmtTau, ledgerRows, reasonText, slotClock, slotClockGmt7, stampOf, tauBarsOf, tauIntelOff, tauModeOf, tauReady, tauTabOfHash, verdictOf,
  witnessAges, type DayPoint, type TauSize, type TauTab
} from "../lib/tauClock";

// Intelligence › Activity Clock (owner 2026-12-12; the Orchestrator-approved layout of the same day): activity time
// (tau) against the wall clock, over GET /api/tau-clock (lib/intel.ts TAU_CLOCK_READS; contract tau-clock-view.v1). Three
// tabs: Visualisation (the day's clock rate over its seasonal profile, tau bars against clock bars, the witnesses' ages
// in tau and in minutes, the study's evidence), Setup (TAU_CLOCK_MODE on the shared SwitchCard and the clock's read-only
// facts) and Record (the day's bars and the ledger's stamps). Record only: nothing reads the clock. No price anywhere.

const ICON = "h-3.5 w-3.5 text-cyan-300";

/** The width an element is drawn at, so a chart draws at real pixels (its text never stretches); 720 before a layout. */
function useWidth<E extends HTMLElement>() {
  const ref = useRef<E | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || 720] as const;
}

// ---------------------------------------------------------------- frame, heading and tabs

function Frame({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{children}</div>;
}

export function TauHeading({ d }: { d: any }) {
  const ready = tauReady(d);
  const mode = tauModeOf(d);
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Timer className="h-[18px] w-[18px] text-cyan-300" />
          Activity Clock
        </h1>
        <Hint text={TAU_HINT} />
        <span className="text-[11px] text-muted">Intelligence · activity time (tau) · 15m slots · read-only</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5" data-tau-record-only>
        <Badge tone={ready && mode === "record" ? "shadow" : "off"}>{ready ? `${TAU_SWITCH} · ${mode}` : `${TAU_SWITCH} · not read`}</Badge>
        <span className="text-[12px] text-fg-2">{TAU_RECORD_ONLY}</span>
      </div>
    </div>
  );
}

export function TauTabs({ tab, onPick }: { tab: TauTab; onPick: (t: TauTab) => void }) {
  return (
    <div role="tablist" aria-label="Activity Clock" className="inline-flex w-fit gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
      {TAU_TABS.map(([t, label]) => (
        <button key={t} type="button" role="tab" id={`tau-tab-${t}`} aria-selected={t === tab} onClick={() => onPick(t)}
          className={clsx("h-11 rounded-md px-3.5 text-[12.5px] font-semibold sm:h-8", t === tab ? "bg-white/10 text-fg ring-1 ring-white/20" : "text-fg-2 hover:text-fg")}>{label}</button>
      ))}
    </div>
  );
}

/** Off, or nothing recorded for a chart: one line, the same in each panel. */
function OffLine({ d, what }: { d: any; what: string }) {
  return tauModeOf(d) === "off"
    ? <Empty when={`${TAU_SWITCH} is off on the AI Worker; Setup turns it to record.`}>Off: nothing recorded</Empty>
    : <Empty when="The clock fills as closed 15m bars arrive.">{`No ${what} yet`}</Empty>;
}

// ---------------------------------------------------------------- Visualisation

const AXIS = { fontSize: 10, fill: T.muted } as const;

/** The day's clock rate over its seasonal profile, from the 22:00 UTC roll; one hover title per slot. */
export function DayChart({ points }: { points: DayPoint[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const H = 220, L = 34, R = 10, TOP = 12, B = 36;
  const W = Math.max(280, width);
  const top = Math.max(1.5, ...points.map((p) => Math.max(p.seasonal, p.actual ?? 0))) * 1.1;
  const x = (i: number) => L + (i / (SLOTS - 1)) * (W - L - R);
  const y = (v: number) => TOP + (1 - v / top) * (H - TOP - B);
  const seasonalLine = points.map((p, i) => `${i ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.seasonal).toFixed(1)}`).join("");
  const seasonalArea = `${seasonalLine}L${x(SLOTS - 1).toFixed(1)},${y(0).toFixed(1)}L${x(0).toFixed(1)},${y(0).toFixed(1)}Z`;
  // Today's line breaks at a slot without a rate.
  let actual = "", pen = false;
  for (const p of points) {
    if (p.actual == null) { pen = false; continue; }
    actual += `${pen ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.actual).toFixed(1)}`;
    pen = true;
  }
  const ticks = [0, 16, 32, 48, 64, 80, 95];
  const step = (W - L - R) / (SLOTS - 1);
  return (
    <div ref={ref} className="w-full min-w-0 overflow-hidden" data-tau-chart="day">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Clock rate today against the seasonal profile" className="block overflow-visible">
        <path d={seasonalArea} fill={rgba(T.offFill, 0.12)} />
        <path d={seasonalLine} fill="none" stroke={T.off} strokeOpacity={0.7} strokeDasharray="3 3" strokeWidth={1} />
        <line x1={L} x2={W - R} y1={y(1)} y2={y(1)} stroke={T.dim} strokeDasharray="2 4" />
        <text x={W - R} y={y(1) - 4} textAnchor="end" {...AXIS}>1.0 = an average slot</text>
        <path d={actual} fill="none" stroke={T.okFill} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {points.filter((p) => p.reason).map((p) => <rect key={`r${p.x}`} x={x(p.x) - 1.5} y={H - B + 2} width={3} height={6} fill={T.lateFill}><title>{`${slotClock(p.slot)} UTC: ${reasonText(p.reason)}`}</title></rect>)}
        {[0, top / 2, top].map((v) => <text key={v} x={L - 6} y={y(v) + 3} textAnchor="end" {...AXIS}>{v.toFixed(1)}</text>)}
        {ticks.map((i) => (
          <g key={i}>
            <line x1={x(i)} x2={x(i)} y1={H - B} y2={H - B + 3} stroke={T.dim} />
            <text x={x(i)} y={H - B + 15} textAnchor="middle" {...AXIS}>{slotClock(points[i]?.slot ?? 0)}</text>
            <text x={x(i)} y={H - B + 27} textAnchor="middle" fontSize={9} fill={T.dim}>{slotClockGmt7(points[i]?.slot ?? 0)}</text>
          </g>
        ))}
        {points.map((p) => (
          <rect key={p.x} x={x(p.x) - step / 2} y={TOP} width={step} height={H - TOP - B} fill="transparent">
            <title>{`${slotClock(p.slot)} UTC · ${slotClockGmt7(p.slot)} GMT+7 — expected ${p.seasonal.toFixed(2)}${p.actual != null ? `, today ${p.actual.toFixed(2)} (rate ${fmtRate(p.rate)})` : p.reason ? `, ${reasonText(p.reason)}` : ""}`}</title>
          </rect>
        ))}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-2">
        <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-4" style={{ background: T.okFill }} />today</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-0 w-4 border-t border-dashed" style={{ borderColor: T.off }} />seasonal profile</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-1" style={{ background: T.lateFill }} />no rate</span>
        <span className="text-muted">axis UTC, GMT+7 under it</span>
      </div>
    </div>
  );
}

/** Clock minutes each tau bar took (oldest first), against the line one average bar takes. */
export function TauBarsChart({ bars, size }: { bars: { end: string; minutes: number }[]; size: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const H = 170, L = 34, R = 10, TOP = 10, B = 22;
  const W = Math.max(280, width);
  const top = Math.max(size * 2, ...bars.map((b) => b.minutes)) * 1.05;
  const y = (v: number) => TOP + (1 - v / top) * (H - TOP - B);
  const bw = (W - L - R) / Math.max(1, bars.length);
  return (
    <div ref={ref} className="w-full min-w-0 overflow-hidden" data-tau-chart={`bars-${size}`}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Clock minutes per ${size}-minute tau bar`} className="block overflow-visible">
        {bars.map((b, i) => (
          <rect key={b.end} x={L + i * bw + 0.5} y={y(b.minutes)} width={Math.max(1, bw - 1)} height={y(0) - y(b.minutes)} fill={b.minutes < size ? T.okFill : T.offFill} fillOpacity={b.minutes < size ? 0.8 : 0.45}>
            <title>{`closed ${bothClocks(b.end)}: ${b.minutes} clock min for ${size} tau min`}</title>
          </rect>
        ))}
        <line x1={L} x2={W - R} y1={y(size)} y2={y(size)} stroke={T.lateFill} strokeDasharray="4 3" />
        <text x={W - R} y={y(size) - 4} textAnchor="end" {...AXIS}>{`${size} min = an average bar`}</text>
        {[0, size, Math.round(top)].map((v) => <text key={v} x={L - 6} y={y(v) + 3} textAnchor="end" {...AXIS}>{v}</text>)}
        {bars.length ? <text x={L} y={H - 6} {...AXIS}>{bothClocks(bars[0].end)}</text> : null}
        {bars.length ? <text x={W - R} y={H - 6} textAnchor="end" {...AXIS}>{bothClocks(bars[bars.length - 1].end)}</text> : null}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-2">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2" style={{ background: T.okFill }} />busier than average (shorter)</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2" style={{ background: rgba(T.offFill, 0.6) }} />quieter (longer)</span>
      </div>
    </div>
  );
}

function Spread({ u }: { u: Record<string, number> | null }) {
  if (!u) return null;
  const cells: [string, number | undefined][] = [["min", u.min], ["p5", u.p5], ["median", u.p50], ["p95", u.p95], ["max", u.max]];
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]" data-tau-spread>
      {cells.map(([k, v]) => <span key={k}><span className="text-muted">{k}</span> <span className="mono text-fg">{fmtMin(v)}</span></span>)}
      <span className="text-muted">· {u.count} bars in 24 h</span>
    </div>
  );
}

export function TauBarsPanel({ d, initialSize = "60" }: { d: any; initialSize?: TauSize }) {
  const [size, setSize] = useState<TauSize>(initialSize);
  const got = tauBarsOf(d, size);
  const pick = (
    <div role="tablist" aria-label="Tau bar size" className="inline-flex gap-0.5 rounded-md border border-white/10 bg-black/30 p-0.5">
      {TAU_SIZES.map((s) => (
        <button key={s} type="button" role="tab" aria-selected={s === size} onClick={() => setSize(s)}
          className={clsx("h-8 rounded px-2.5 text-[11.5px] font-semibold sm:h-6", s === size ? "bg-white/10 text-fg" : "text-fg-2 hover:text-fg")}>{`${s} min`}</button>
      ))}
    </div>
  );
  return (
    <Panel title="Tau bars vs clock bars" icon={<Clock3 className={ICON} />} right={pick}
      hint="Each bar holds the same amount of activity (15 or 60 tau minutes). Its height is how many clock minutes that took over the last 24 hours: short bars are busy stretches, tall bars quiet ones.">
      {got && got.bars.length ? <><TauBarsChart bars={got.bars} size={Number(size)} /><Spread u={got.unequal} /></> : <OffLine d={d} what="tau bars" />}
    </Panel>
  );
}

/** The newest stamp's witnesses: each one's age in clock minutes and in tau minutes, side by side. */
export function WitnessAgesPanel({ d }: { d: any }) {
  const { at, rows } = witnessAges(d);
  const top = Math.max(1, ...rows.flatMap((r) => [r.min ?? 0, r.tau ?? 0]));
  const bar = (v: number | null, color: string) => <span className="block h-2 rounded-sm" style={{ width: `${v == null ? 0 : Math.max(2, (v / top) * 100)}%`, background: color }} />;
  return (
    <Panel title="Witness age: tau vs minutes" icon={<Activity className={ICON} />}
      hint="How old each witness's reading was at the latest decision, in clock minutes and in activity minutes. A witness read in a quiet stretch is younger in tau than its minutes say; one read through a busy open is older."
      right={at ? <span className="mono text-[11px] text-muted">{stampOf(at)}</span> : null}>
      {rows.length ? (
        <div className="flex flex-col gap-2.5" data-tau-witnesses>
          {rows.map((r) => (
            <div key={r.key} className="grid grid-cols-[2.5rem_1fr_7.5rem] items-center gap-x-2 gap-y-1 text-[11.5px]">
              <span className="mono row-span-2 font-semibold text-fg">{r.key}</span>
              {bar(r.min, rgba(T.offFill, 0.6))}
              <span className="mono text-fg-2">{fmtMin(r.min)}</span>
              {bar(r.tau, T.okFill)}
              <span className={clsx("mono", r.tau == null ? "text-muted" : "text-fg")}>{r.tau == null ? "older than the series" : fmtTau(r.tau)}</span>
            </div>
          ))}
          <div className="flex flex-wrap gap-x-4 text-[11px] text-fg-2">
            <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2" style={{ background: rgba(T.offFill, 0.6) }} />clock minutes</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2" style={{ background: T.okFill }} />tau minutes</span>
          </div>
        </div>
      ) : at ? <Empty when="Only witness cards that carry a time are stamped.">No witness with a time at this decision</Empty> : <OffLine d={d} what="stamped decision" />}
    </Panel>
  );
}

const pair = (p: any, digits = 2) => (num(p?.clock) && num(p?.tau) ? `${p.clock.toFixed(digits)} → ${p.tau.toFixed(digits)}` : "—");
const span2 = (a: unknown, digits = 2) => (Array.isArray(a) && num(a[0]) && num(a[1]) ? `${a[0].toFixed(digits)}–${a[1].toFixed(digits)}` : "—");

/** The study's numbers as the view gives them (scripts/studies/tau-clock): the runs' verdicts, then v3 per scale. */
export function EvidencePanel({ d }: { d: any }) {
  const e = obj(d?.evidence);
  const runs = Array.isArray(e?.runs) ? e.runs : [];
  const scales = Array.isArray(e?.scales) ? e.scales : [];
  const sp = obj(e?.clock_rate_partial_spearman);
  const dc = obj(e?.directional_change_length_cv);
  const hr = obj(e?.hour_takes_minutes);
  return (
    <Panel title="Evidence" icon={<FlaskConical className="h-3.5 w-3.5 text-violet-300" />}
      hint="From the offline study (scripts/studies/tau-clock). v3 is the pre-registered run. The split at 2026-11-30 (v4) was asked for after v3 was read, so its verdicts are a follow-up, not the pre-registered test."
      right={str(e?.source) ? <span className="mono text-[11px] text-muted">{e!.source}</span> : null}>
      {!e ? <Empty>No evidence in the view</Empty> : (
        <div className="flex flex-col gap-3" data-tau-evidence>
          <div className="grid gap-2 sm:grid-cols-3">
            <Kpi label="Clock rate → next-bar variance" value={num(sp?.value) ? sp!.value.toFixed(3) : "—"} sub={num(sp?.pairs) ? `partial Spearman · ${sp!.pairs} pairs` : undefined} color={T.okFill} />
            <Kpi label="Directional-change length CV" value={span2(dc?.tau)} sub={`tau · clock ${span2(dc?.minutes)}`} color={T.okFill} />
            <Kpi label="60 activity minutes take" value={num(hr?.p5) && num(hr?.p95) ? `${hr!.p5}–${hr!.p95} min` : "—"} sub={num(hr?.p50) ? `p5–p95 · median ${hr!.p50}${num(hr?.min) && num(hr?.max) ? ` · range ${hr!.min}–${hr!.max}` : ""}` : undefined} color={T.shadowFill} />
          </div>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Run</th><th>Sample</th><th>Verdict</th><th>Pre-registered</th></tr></thead>
              <tbody>
                {runs.map((r: any) => {
                  const v = verdictOf(r?.verdict);
                  return (
                    <tr key={str(r?.id) ?? String(r?.label)}>
                      <td className="mono">{str(r?.id) ?? "—"}</td>
                      <td>{`${str(r?.label) ?? "—"}${num(r?.trading_days) && !/days/.test(str(r?.label) ?? "") ? ` · ${r.trading_days} days` : ""}`}</td>
                      <td><Badge tone={v.tone}>{v.text}</Badge></td>
                      <td>{r?.pre_registered === true ? "yes" : "no (post-hoc split)"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Scale (v3)</th><th>Excess kurtosis, clock → tau</th><th>|r| lag-1, clock → tau</th><th>Realised variance CV, clock → tau</th></tr></thead>
              <tbody>
                {scales.map((s: any) => (
                  <tr key={String(s?.scale)}>
                    <td className="mono">{num(s?.scale) ? `${s.scale} min` : "—"}</td>
                    <td className="mono">{pair(s?.kurtosis)}</td>
                    <td className="mono">{pair(s?.abs_r_lag1, 3)}</td>
                    <td className="mono">{pair(s?.rv_cv)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {str(e?.note) ? <p className="text-[11.5px] text-fg-2">{e!.note}</p> : null}
        </div>
      )}
    </Panel>
  );
}

function DayKpis({ d }: { d: any }) {
  const s = daySummary(d?.day);
  const setup = obj(d?.setup);
  const last = [...(Array.isArray(d?.day?.bars) ? d.day.bars : [])].reverse().find((b: any) => num(b?.rate));
  return (
    <div className="grid gap-2 sm:grid-cols-4">
      <Kpi label="Day so far" value={s.tau != null ? fmtTau(s.tau) : "—"} sub={s.clock != null ? `in ${s.clock} clock min · ${s.ratio != null ? `${s.ratio.toFixed(2)}× average` : "—"}` : undefined} color={T.okFill} />
      <Kpi label="Latest clock rate" value={fmtRate(last?.rate)} sub={last ? `bar closed ${bothClocks(last.t)}` : undefined} color={T.okFill} />
      <Kpi label="Seasonal baseline" value={num(setup?.baseline_days) ? `${setup!.baseline_days} days` : "—"} sub={`${str(setup?.baseline) ?? "—"} · needs ${setup?.baseline_days_min ?? "—"}, keeps ${setup?.baseline_days_max ?? "—"}`} color={setup?.baseline === "sufficient" ? T.okFill : T.lateFill} />
      <Kpi label="Bars without a rate" value={String(s.unrated)} sub={`of ${s.bars} closed today`} color={s.unrated ? T.lateFill : T.offFill} />
    </div>
  );
}

function Warnings({ d }: { d: any }) {
  const setup = obj(d?.setup);
  const out: ReactNode[] = [];
  if (setup?.venue_ok === false) out.push(<p key="v" className="text-[12px] text-late">Mixed source: the latest closed bar is not from the feed venue, so its rate is not computed.</p>);
  if (setup?.baseline === "insufficient") out.push(<p key="b" className="text-[12px] text-late">{`Baseline ${setup.baseline_days ?? 0} of ${setup.baseline_days_min ?? 5} days: the seasonal profile needs more trading days before rates are computed.`}</p>);
  return out.length ? <div className="glass flex flex-col gap-1 px-4 py-2.5" data-tau-warning>{out}</div> : null;
}

function Visual({ d, poll, initialSize }: { d: any; poll?: Poll; initialSize?: TauSize }) {
  const points = dayCurve(d?.day);
  const day = obj(d?.day);
  return (
    <>
      <Warnings d={d} />
      {tauModeOf(d) === "record" ? <DayKpis d={d} /> : null}
      <Panel title="Clock rate today" icon={<Activity className={ICON} />} poll={poll} live
        hint="How busy each 15 minutes of today was against the same slot on an average day (the seasonal profile). 1.0 is an average slot of the day; today's line above the profile means faster than usual for that hour."
        right={day ? <span className="mono text-[11px] text-muted">{`trading day ${str(day.trading_day) ?? "—"} · from 22:00 UTC · 05:00 GMT+7`}</span> : null}>
        {points.length ? <DayChart points={points} /> : <OffLine d={d} what="closed bar today" />}
      </Panel>
      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <TauBarsPanel d={d} initialSize={initialSize} />
        <WitnessAgesPanel d={d} />
      </div>
      <EvidencePanel d={d} />
    </>
  );
}

// ---------------------------------------------------------------- Setup

function Fact({ k, hint, children }: { k: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1 text-[11px] text-muted">{k}{hint ? <Hint text={hint} /> : null}</span>
      <span className="mono text-[12.5px] text-fg">{children}</span>
    </div>
  );
}

export function TauFacts({ d }: { d: any }) {
  const s = obj(d?.setup);
  if (!s) return null;
  const sizes = Array.isArray(s.tau_bar_sizes) ? s.tau_bar_sizes.filter(num) : [];
  return (
    <Panel title="Clock facts" icon={<Settings2 className={ICON} />} hint="Read from the view; none of these is a switch.">
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-7" data-tau-facts>
        <Fact k="Mode" hint="TAU_CLOCK_MODE as the AI Worker reads it: off or record (there is no on). Set in the AI Worker's configuration for now; it becomes a switch on this tab in a follow-up.">{str(s.mode) ?? "—"}</Fact>
        <Fact k="Venue" hint="The bars the clock counts: the EA feed's 1-minute tick volume. Read-only.">{TAU_VENUE_TEXT}</Fact>
        <Fact k="Latest bar from the venue">{s.venue_ok === false ? "no (mixed source)" : s.venue_ok === true ? "yes" : "—"}</Fact>
        <Fact k="Slot">{num(s.slot_minutes) ? `${s.slot_minutes} min` : "—"}</Fact>
        <Fact k="Day roll">{str(s.day_roll_utc) ? `${s.day_roll_utc} UTC · ${slotClockGmt7(Number(s.day_roll_utc.slice(0, 2)) * 4)} GMT+7` : "—"}</Fact>
        <Fact k="Tau bar sizes">{sizes.length ? sizes.map((n: number) => `${n} tau min`).join(" · ") : "—"}</Fact>
        <Fact k="Seasonal baseline" hint="Trading days in the seasonal profile, the current day left out.">{num(s.baseline_days) ? `${s.baseline_days} days · ${str(s.baseline) ?? "—"} (${s.baseline_days_min ?? "—"}–${s.baseline_days_max ?? "—"})` : "—"}</Fact>
      </div>
    </Panel>
  );
}

function Setup({ d, switches }: { d: any; switches?: ReactNode }) {
  return (
    <>
      {switches}
      {tauReady(d) ? <TauFacts d={d} /> : null}
    </>
  );
}

// ---------------------------------------------------------------- Record

function More({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return <p className="px-1 pt-2 text-[11px] text-muted">{`${total} row${total === 1 ? "" : "s"}`}</p>;
  return (
    <div className="flex items-center gap-3 px-1 pt-2 text-[11px] text-muted">
      <span>{`${shown} of ${total}`}</span>
      <button type="button" onClick={onMore} className="rounded border border-white/10 px-2.5 py-1 text-fg-2 hover:text-fg">Show more</button>
    </div>
  );
}

export function RecordBars({ d }: { d: any }) {
  const rows = barsNewestFirst(d);
  const [n, setN] = useState(RECORD_PAGE);
  return (
    <Panel title="Bars today" icon={<ListOrdered className={ICON} />} hint="Each closed 15m bar of the trading day, newest first: its clock rate, its length in tau minutes (15 is average), and tau against clock minutes since the 22:00 UTC roll.">
      {rows.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="tbl" data-tau-table="bars">
              <thead><tr><th>Bar close</th><th>Clock rate</th><th>Tau in bar</th><th>Tau since roll</th><th>Clock since roll</th><th>Note</th></tr></thead>
              <tbody>
                {rows.slice(0, n).map((b) => (
                  <tr key={String(b?.t)}>
                    <td className="mono whitespace-nowrap">{bothClocks(b?.t)}</td>
                    <td className="mono">{fmtRate(b?.rate)}</td>
                    <td className="mono">{fmtTau(b?.tau_min)}</td>
                    <td className="mono">{fmtTau(b?.cum_tau_min)}</td>
                    <td className="mono">{fmtMin(b?.cum_clock_min)}</td>
                    <td className="text-fg-2">{reasonText(b?.reason)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More shown={Math.min(n, rows.length)} total={rows.length} onMore={() => setN((x) => x + RECORD_PAGE)} />
        </>
      ) : <OffLine d={d} what="closed bar today" />}
    </Panel>
  );
}

export function RecordLedger({ d }: { d: any }) {
  const rows = ledgerRows(d);
  const [n, setN] = useState(RECORD_PAGE);
  const limit = obj(d?.ledger)?.limit;
  return (
    <Panel title="Decision stamps" icon={<BookOpen className={ICON} />}
      hint={`The stamp on each 15m decision, newest first${num(limit) ? ` (the last ${limit})` : ""}: the clock rate at its bar and each witness's age in clock and in tau minutes. Stored for measurement; no decision reads it.`}>
      {rows.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="tbl" data-tau-table="ledger">
              <thead><tr><th>Bar close</th><th>Clock rate</th><th>Tau in bar</th><th>Baseline</th><th>Witness ages (clock · tau)</th></tr></thead>
              <tbody>
                {rows.slice(0, n).map((r, i) => (
                  <tr key={str(r?.decision_key) ?? String(i)}>
                    <td className="mono whitespace-nowrap">{stampOf(r?.bar_close)}</td>
                    <td className="mono">{fmtRate(r?.rate)}{str(r?.reason) ? <span className="block text-[10.5px] text-late">{reasonText(r.reason)}</span> : null}</td>
                    <td className="mono whitespace-nowrap">{fmtTau(r?.tau_min)}</td>
                    <td className="mono whitespace-nowrap">{`${num(r?.baseline_days) ? `${r.baseline_days} d` : "—"} · ${str(r?.baseline) ?? "—"}`}</td>
                    <td className="mono">
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                        {(Array.isArray(r?.witnesses) ? r.witnesses : []).map((w: any) => (
                          <span key={String(w?.key)} className="whitespace-nowrap"><span className="text-fg">{str(w?.key) ?? "—"}</span> {fmtMin(w?.age_min)} · {num(w?.age_tau_min) ? fmtTau(w.age_tau_min) : "older than the series"}</span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More shown={Math.min(n, rows.length)} total={rows.length} onMore={() => setN((x) => x + RECORD_PAGE)} />
        </>
      ) : <OffLine d={d} what="stamped decision" />}
    </Panel>
  );
}

// ---------------------------------------------------------------- the page

/** Pure (the render check's view): the page over one GET body, on one tab. Setup's switch card comes in `switches`. */
export function TauClockView({ d, tab = "visual", poll, switches, onPick, initialSize }: { d: any; tab?: TauTab; poll?: Poll; switches?: ReactNode; onPick?: (t: TauTab) => void; initialSize?: TauSize }) {
  const tabs = <TauTabs tab={tab} onPick={onPick ?? (() => {})} />;
  if (tab === "setup") return <Frame><TauHeading d={d} />{tabs}<Setup d={d} switches={switches} /></Frame>;
  if (!tauReady(d)) {
    return (
      <Frame>
        <TauHeading d={d} />
        {tabs}
        <Panel title="Activity Clock" icon={<Timer className={ICON} />} poll={poll}>
          {tauIntelOff(d)
            ? <Empty when="The Intelligence views are off on the AI Worker, so GET /api/tau-clock answers 404.">intel_views_off</Empty>
            : d?.status === "error"
              ? <Empty when="GET /api/tau-clock answered 500.">{str(d?.error) ?? "tau_clock_unavailable"}</Empty>
              : <Empty when="The clock reads the feed's closed 15m bars and 1m tick volume.">No activity clock view yet</Empty>}
        </Panel>
      </Frame>
    );
  }
  return (
    <Frame>
      <TauHeading d={d} />
      {tabs}
      {tab === "record" ? <><Warnings d={d} /><RecordBars d={d} /><RecordLedger d={d} /></> : <Visual d={d} poll={poll} initialSize={initialSize} />}
      <p className="text-[11px] text-muted">{`View ${stampOf(d?.generated_at)}`}</p>
    </Frame>
  );
}

/** No answer yet, or a failed first read: PollBody shows the loading state or the error with its Retry now control. */
export function TauClockUnread({ poll, tab, onPick, switches }: { poll: Poll; tab: TauTab; onPick: (t: TauTab) => void; switches?: ReactNode }) {
  return (
    <Frame>
      <TauHeading d={null} />
      <TauTabs tab={tab} onPick={onPick} />
      {tab === "setup" ? switches : null}
      <Panel title="Activity Clock" icon={<Timer className={ICON} />} poll={poll}>
        <PollBody poll={poll} skeleton={4} empty={<Empty when="The clock reads the feed's closed 15m bars and 1m tick volume.">No activity clock view yet</Empty>}>{null}</PollBody>
      </Panel>
    </Frame>
  );
}

export default function TauClock() {
  const [tab, setTab] = useState<TauTab>(() => (typeof window === "undefined" ? "visual" : tauTabOfHash(window.location.hash)));
  useEffect(() => {
    const on = () => setTab(tauTabOfHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // The tab writes its own hash without a hashchange, so the next link to #/tau-clock/setup opens Setup again.
  const pick = (t: TauTab) => { setTab(t); if (typeof window !== "undefined") window.history.replaceState(null, "", TAU_HREF[t]); };
  const poll = usePoll(() => intelGet(TAU_CLOCK_READS, "tauClock"), TAU_CLOCK_READS.tauClock.everyMs);
  // The switch card shows once TAU_CLOCK_MODE is a switch row with this page as its home (the tau session's follow-up
  // to PR #1004); until then Setup is read-only.
  const switches = homeKeys("tau-clock").length ? <SwitchCard page="tau-clock" id="tau-clock-switches" title="Clock switch" /> : null;
  if (poll.data == null) return <TauClockUnread poll={poll} tab={tab} onPick={pick} switches={switches} />;
  return <TauClockView d={poll.data} tab={tab} poll={poll} switches={switches} onPick={pick} />;
}
