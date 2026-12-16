import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { BookOpen, FlaskConical, ListOrdered, Settings2, Timer } from "lucide-react";
import { Badge, Empty, Hint, Kpi, Panel, PollBody, PollStrip } from "../components/ui";
import SwitchCard from "../components/SwitchCard";
import { Heartbeat } from "../components/Heartbeat";
import { keyOf, type BeatInput } from "../lib/heartbeat";
import { Chamber, EvidenceChip, Readout, SessionTrace, StatusCode, TauDial, TauPulse, WitnessBars } from "../components/TauInstruments";
import { homeKeys } from "../lib/switchHomes";
import { TAU_CLOCK_READS, intelGet, num, obj, str } from "../lib/intel";
import { T } from "../lib/tokens";
import { usePoll, type Poll } from "../lib/usePoll";
import {
  RECORD_PAGE, TAU_HINT, TAU_HREF, TAU_RECORD_ONLY, TAU_SWITCH, TAU_TABS, TAU_VENUE_TEXT, barsNewestFirst, bothClocks, dayCurve, daySummary,
  fmtMin, fmtRate, fmtTau, ledgerRows, reasonText, slotClockGmt7, stampOf, tauIntelOff, tauModeOf, tauReady, tauTabOfHash, verdictOf,
  witnessAges, type TauSize, type TauTab
} from "../lib/tauClock";
import { dialOf, tauStatusOf, type Dial } from "../lib/tauChamber";

// Intelligence › Activity Clock (owner 2026-12-12; the Orchestrator-approved layout of the same day): activity time
// (tau) against the wall clock, over GET /api/tau-clock (lib/intel.ts TAU_CLOCK_READS; contract tau-clock-view.v1). Three
// tabs: Visualisation (the day's clock rate over its seasonal profile, tau bars against clock bars, the witnesses' ages
// in tau and in minutes, the study's evidence), Setup (TAU_CLOCK_MODE on the shared SwitchCard and the clock's read-only
// facts) and Record (the day's bars and the ledger's stamps). Record only: nothing reads the clock. No price anywhere.

const ICON = "h-3.5 w-3.5 text-cyan-300";

// ---------------------------------------------------------------- frame, heading and tabs

function Frame({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{children}</div>;
}

export function TauHeading({ d }: { d: any }) {
  const ready = tauReady(d);
  const mode = tauModeOf(d);
  const word = ready ? mode : "not read";
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
        <Timer className="h-[18px] w-[18px] text-cyan-300" />
        Activity Clock
      </h1>
      <Hint text={`${TAU_HINT} Intelligence · 15m slots · read-only.`} />
      <span tabIndex={0} title={`${TAU_SWITCH} · ${word}. ${TAU_RECORD_ONLY}`} aria-label={`${TAU_SWITCH} · ${word}. ${TAU_RECORD_ONLY}`} data-tau-record-only={word}
        className="cursor-help"><Badge tone={ready && mode === "record" ? "shadow" : "off"}>{word}</Badge></span>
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

// ---------------------------------------------------------------- Visualisation: the cockpit

const pair = (p: any, digits = 2) => (num(p?.clock) && num(p?.tau) ? `${p.clock.toFixed(digits)} → ${p.tau.toFixed(digits)}` : "—");
const span2 = (a: unknown, digits = 2) => (Array.isArray(a) && num(a[0]) && num(a[1]) ? `${a[0].toFixed(digits)}–${a[1].toFixed(digits)}` : "—");

const EVIDENCE_HINT = "From the offline study (scripts/studies/tau-clock). v3 is the pre-registered run. The split at 2026-11-30 (v4) was asked for after v3 was read, so its verdicts are a follow-up, not the pre-registered test.";

/** The study's numbers as the view gives them (scripts/studies/tau-clock): the runs' verdicts, then v3 per scale. */
export function EvidenceBody({ d }: { d: any }) {
  const e = obj(d?.evidence);
  if (!e) return <Empty>No evidence in the view</Empty>;
  const runs = Array.isArray(e.runs) ? e.runs : [];
  const scales = Array.isArray(e.scales) ? e.scales : [];
  const sp = obj(e.clock_rate_partial_spearman);
  const dc = obj(e.directional_change_length_cv);
  const hr = obj(e.hour_takes_minutes);
  return (
    <div className="flex flex-col gap-3" data-tau-evidence>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="panel-title flex items-center gap-2"><FlaskConical className="h-3.5 w-3.5 text-violet-300" />Evidence<Hint text={EVIDENCE_HINT} /></h2>
        {str(e.source) ? <span className="mono text-[11px] text-muted">{e.source}</span> : null}
      </div>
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
      {str(e.note) ? <p className="text-[11.5px] text-fg-2">{e.note}</p> : null}
    </div>
  );
}

/** The readouts under the instruments: codes and numbers, each meaning in its tooltip, and the evidence chip. */
function Rail({ d, dial, poll }: { d: any; dial: Dial; poll?: Poll }) {
  const s = daySummary(d?.day);
  const setup = obj(d?.setup);
  const rec = tauModeOf(d) === "record";
  const days = num(setup?.baseline_days) ? setup!.baseline_days : null;
  return (
    <div className="relative flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/6 pt-3" data-tau-rail>
      <Readout k="CLK" v={dial.clock != null ? `${Math.round(dial.clock)}m` : "—"} why="Clock minutes since the 22:00 UTC roll, at the latest closed bar." />
      <Readout k="TAU" v={dial.tau != null ? `${dial.tau.toFixed(1)}τ` : "—"} why="Activity (tau) minutes since the roll: an average day's 15 minutes count as 15." tone={dial.tau != null ? "ok" : undefined} />
      <Readout k="BASE" v={days != null ? `${days}d` : "—"} tone={setup?.baseline === "sufficient" ? undefined : rec ? "late" : undefined}
        why={`Trading days in the seasonal profile: ${str(setup?.baseline) ?? "not read"}; needs ${setup?.baseline_days_min ?? "—"}, keeps ${setup?.baseline_days_max ?? "—"}.`} />
      <Readout k="NULL" v={rec && s.bars ? `${s.unrated}/${s.bars}` : "—"} tone={s.unrated ? "late" : undefined} why="Closed bars today without a rate, of all closed bars today." />
      <Readout k="SRC" v={setup?.venue_ok === true ? "ok" : setup?.venue_ok === false ? "mix" : "—"} tone={setup?.venue_ok === false ? "late" : undefined}
        why={`${TAU_VENUE_TEXT}: whether the latest closed bar came from the feed venue.`} />
      <span className="ml-auto flex items-center gap-3">
        {poll ? <PollStrip poll={poll} live className="mb-0" /> : null}
        <span className="mono hidden text-[10.5px] text-muted sm:inline" title="When the AI Worker built this view">{`VIEW ${bothClocks(d?.generated_at)}`}</span>
        <EvidenceChip><EvidenceBody d={d} /></EvidenceChip>
      </span>
    </div>
  );
}

/** The heartbeat's view of the page's one poll: same data while the latest closed bar has not moved; grey when off. */
const beatOf = (poll: Poll): BeatInput => ({
  ...poll,
  off: tauIntelOff(poll.data) ? "INTEL OFF" : poll.data != null && tauModeOf(poll.data) === "off" ? "CLOCK OFF" : null,
  key: (x) => dialOf(x).at ?? keyOf({ data: x }),
});

function Visual({ d, poll, initialSize }: { d: any; poll?: Poll; initialSize?: TauSize }) {
  const status = tauStatusOf(d);
  const dial = dialOf(d);
  const w = witnessAges(d);
  return (
    <>
      <section className="glass relative z-10 flex flex-col gap-3 p-3 sm:p-4" data-tau-cockpit={status.code}>
        {poll ? <Heartbeat polls={[beatOf(poll)]} label="Activity Clock flow" /> : null}
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Chamber rate={dial.rate} status={status} at={dial.at} />
          <TauDial dial={dial} status={status} />
        </div>
        <SessionTrace points={dayCurve(d?.day)} status={status} />
        <Rail d={d} dial={dial} poll={poll} />
      </section>
      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <WitnessBars rows={w.rows} at={w.at} status={status} />
        <TauPulse d={d} status={status} initialSize={initialSize} />
      </div>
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

/** The instruments' state code above the tables, unless the clock is simply recording. */
function RecordStatus({ d }: { d: any }) {
  const s = tauStatusOf(d);
  return s.code === "REC" || s.code === "OFF" ? null : <div data-tau-warning><StatusCode s={s} /></div>;
}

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
      hint={`The stamp on each 15m decision, newest first${num(limit) ? ` (the last ${limit})` : ""}: the clock rate at its bar and each signal source's age in clock and in tau minutes. Stored for measurement; no decision reads it.`}>
      {rows.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="tbl" data-tau-table="ledger">
              <thead><tr><th>Bar close</th><th>Clock rate</th><th>Tau in bar</th><th>Baseline</th><th>Signal source ages (clock · tau)</th></tr></thead>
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
      {tab === "record" ? <><RecordStatus d={d} /><RecordBars d={d} /><RecordLedger d={d} /></> : <Visual d={d} poll={poll} initialSize={initialSize} />}
      {tab === "record" ? <p className="text-[11px] text-muted">{`View ${stampOf(d?.generated_at)}`}</p> : null}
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
