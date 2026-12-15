import { useState, type ReactNode } from "react";
import { CalendarDays } from "lucide-react";
import { Badge, Empty, Hint, Panel, PollError, Skeleton, phaseOf } from "../components/ui";
import SwitchCard from "../components/SwitchCard";
import { get } from "../lib/api";
import { usePoll, type Poll } from "../lib/usePoll";

// An event's impact is a level, not a direction: high in the fault red, medium in the late amber, low grey.
const IMPACT_TONE: Record<string, string> = { High: "text-fault", Medium: "text-late", Low: "text-off", Holiday: "text-muted" };
const day = (t: unknown) => (typeof t === "string" && Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" }) : "—");
const hm = (t: unknown) => (typeof t === "string" ? t.slice(11, 16) : "—");
const arrow = (x?: number | null) => (x == null ? <span className="text-slate-500">tone</span> : x > 0 ? <span className="text-bull">gold ▲</span> : x < 0 ? <span className="text-bear">gold ▼</span> : <span className="text-slate-500">flat</span>);
const STATUS: Record<string, string> = { upcoming: "upcoming", imminent: "pre-release", released: "released", past: "past" };

/**
 * TV-exit #5 (2026-11-28): GET /api/calendar names where the released values come from (`actual_source`, "mt5": the
 * broker terminal's MQL5 calendar). Shown as it is, in a quiet mono chip beside the released values; its ⓘ says it in
 * words for "mt5" and repeats the route's own `source` text otherwise. A release the MQL5 calendar does not carry keeps
 * the empty value, with a neutral ⓘ.
 */
export const MT5_ACTUAL_HINT = "Released value from the broker terminal's MQL5 calendar.";
export const NO_VALUE_HINT = "No released value stored for this event.";
const sourceHint = (v: any) => (v?.actual_source === "mt5" ? MT5_ACTUAL_HINT : typeof v?.source === "string" && v.source ? v.source : "Where the released values come from.");

/** A quiet chip of the released values' source (`actual_source`), with its ⓘ; nothing when the route names none. */
export function ActualSource({ v }: { v: any }) {
  const src = typeof v?.actual_source === "string" && v.actual_source ? v.actual_source : null;
  if (!src) return null;
  return (
    <span className="inline-flex items-center gap-1 align-middle font-normal normal-case">
      <span className="mono rounded-sm border border-white/10 px-1 text-[10px] leading-4 text-slate-400">{src}</span>
      <Hint text={sourceHint(v)} />
    </span>
  );
}

/**
 * The consensus of the coming events, always shown (owner 2026-12-15: "perbaiki agar lean consensus selalu muncul",
 * "seperti sebelumnya"): GET /api/calendar's `outlook.consensus` (src/calendar-agent.mjs consensusView) gives the
 * direction the forecasts state, whether or not the engine weighs it; the ⓘ says which. A body without it (an older
 * worker) reads the weighed `consensus_lean`, as the badge did before.
 */
export function consensusReading(outlook: any): { dir: number; label: string; hint: string } {
  const c = outlook?.consensus;
  const dir = c && typeof c.direction === "number" ? Math.sign(c.direction) : Math.sign(Number(outlook?.consensus_lean) || 0);
  const label = dir > 0 ? "consensus: gold up" : dir < 0 ? "consensus: gold down" : c?.state === "mixed" ? "consensus: mixed" : "no consensus lean";
  const scope = c?.scope_hours ? `Forecast against the previous reading, high-impact USD events of the next ${c.scope_hours} hours.` : "Forecast against the previous reading, high-impact USD events of the next 24 hours.";
  const weighed = typeof c?.weighed_lean === "number" ? c.weighed_lean : null;
  const state = c?.state === "weighed" ? ` The Decision Engine weighs it at ${weighed! > 0 ? "+" : ""}${weighed} (the measured drift before releases of this kind).`
    : c?.state === "not_weighed" ? " Shown as a rule: before past releases of this kind gold did not drift this way reliably, so the Decision Engine does not weigh it."
    : c?.state === "contrarian" ? ` Before past releases of this kind gold drifted the other way, so the Decision Engine weighs it at ${weighed! > 0 ? "+" : ""}${weighed} (CALENDAR_CONTRARIAN).`
    : c?.state === "offsetting" ? " The Decision Engine weighs these events in opposite ways (one of them contrarian), and the weights cancel out."
    : c?.state === "mixed" ? " The events' forecasts point opposite ways and cancel out."
    : c?.state === "none" ? " No coming event has a forecast that differs from its previous reading."
    : "";
  return { dir, label, hint: `${scope}${state}` };
}

function ConsensusBadge({ outlook }: { outlook: any }) {
  const r = consensusReading(outlook);
  return <span className="inline-flex items-center gap-1" data-consensus-state={outlook?.consensus?.state ?? "legacy"}><Badge tone={r.dir > 0 ? "bull" : r.dir < 0 ? "bear" : "plain"}>{r.label}</Badge><Hint text={r.hint} /></span>;
}

/** Backlog 11.1: the week's economic calendar (ForexFactory export) and the event-risk gate. */
export default function Calendar() {
  const poll = usePoll(() => get("/api/calendar"), 300_000);
  const [all, setAll] = useState(false);
  // The page's switch card under its header panel in every state; CalendarView is the page's only root, so the card is
  // not remounted when the answer lands.
  return <CalendarView v={poll.data as any} poll={poll} all={all} onAll={setAll} switches={<SwitchCard page="calendar" id="calendar-switches" title="Switches" />} />;
}

/** Pure and null-safe: the calendar page over one /api/calendar body (scripts/render-entry.tsx renders it). */
export function CalendarView({ v, poll, all = false, onAll = () => {}, now = Date.now(), switches }: { v: any; poll: Poll; all?: boolean; onAll?: (all: boolean) => void; now?: number; switches?: ReactNode }) {
  const phase = phaseOf(poll);
  const events: any[] = (Array.isArray(v?.events) ? v.events : []).filter((e: any) => e && typeof e === "object" && (all || (e.currency === "USD" && e.impact === "High")));
  const gate = v?.risk?.gate;
  const active = new Set((Array.isArray(v?.risk?.active) ? v.risk.active : []).map((e: any) => `${e?.title}${e?.time}`));
  const hint = gate && Array.isArray(gate.impacts) && Array.isArray(gate.currencies) ? `${gate.impacts.join("/")}-impact ${gate.currencies.join("/")} events: Decision Engine caution from ${Number(gate.before_minutes) / 60}h before to ${gate.after_minutes}m after. Times in UTC.` : "ForexFactory export, refreshed hourly. Times in UTC.";
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <Panel title="Economic Calendar" icon={<CalendarDays className="h-3.5 w-3.5 text-cyan-300" />} hint={hint} poll={poll} live
        right={<span className="flex items-center gap-2"><span className="mono text-[10.5px] text-slate-500">updated {v?.fetched_at ? `${v.fetched_at.slice(5, 16).replace("T", " ")} UTC` : "—"}</span>{v?.risk?.active?.length ? <Badge tone="late">event risk</Badge> : v?.fetched_at ? <Badge tone="ok">no event risk</Badge> : null}</span>}>
        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-slate-300"><input type="checkbox" checked={all} onChange={(e) => onAll(e.target.checked)} /> All currencies and impacts</label>
      </Panel>
      {switches}
      {v?.outlook ? (
        <Panel title="Calendar Agent" hint="Fixed rules per event kind; after release, the surprise vs forecast sets the gold effect. Horizon learned per kind. Context only." right={<span className="flex flex-wrap items-center justify-end gap-1.5">
          {v.outlook.released?.length ? <Badge tone={v.outlook.surprise_lean > 0 ? "bull" : v.outlook.surprise_lean < 0 ? "bear" : "plain"}>{v.outlook.surprise_lean > 0 ? "surprise: gold up" : v.outlook.surprise_lean < 0 ? "surprise: gold down" : "in line"}</Badge> : null}
          <ConsensusBadge outlook={v.outlook} />
        </span>}>
          <p className="text-[12px] leading-relaxed text-slate-300">{v.outlook.summary}</p>
          {v.releases?.history ? <p className="mt-1 text-[11px] text-slate-500">History: {v.releases.history.with_actual} releases{v.releases.history.since ? ` since ${String(v.releases.history.since).slice(0, 10)}` : ""}</p> : null}
          {v.releases?.horizons && Object.keys(v.releases.horizons).length ? (
            <div className="table-wrap mt-2">
              <table className="tbl">
                <thead><tr><th>Event kind</th><th>Releases</th><th title="The longest horizon where gold still followed the rule at least 55% of the time">Learned horizon</th><th>Strongest</th><th>1h</th><th>4h</th><th>24h</th></tr></thead>
                <tbody>
                  {Object.entries(v.releases.horizons).map(([kind, st]: [string, any]) => (
                    <tr key={kind}>
                      <td>{kind.replace("_", " ")}</td><td className="mono">{st.samples}</td>
                      <td className="mono">{st.horizon_hours == null ? "measuring" : st.horizon_hours ? `${st.horizon_hours}h` : "none"}</td>
                      <td className="mono">{st.peak ? `${st.peak.at} · ${Math.round(st.peak.hit_rate * 100)}%` : "—"}</td>
                      {["1h", "4h", "24h"].map((h) => <td key={h} className="mono text-[11px]">{st.horizons?.[h] ? `${st.horizons[h].mean_atr > 0 ? "+" : ""}${st.horizons[h].mean_atr} ATR · ${Math.round(st.horizons[h].hit_rate * 100)}%` : "—"}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {Array.isArray(v.outlook.events) && v.outlook.events.some(Boolean) ? (
            <ul className="mt-2 space-y-1.5">
              {v.outlook.events.filter(Boolean).map((p: any, k: number) => (
                <li key={`${p.title}${p.time}${k}`} className="glass-inner px-3 py-2 text-[11.5px] text-slate-300">
                  <span className="mono text-slate-400">{day(p.time)} {hm(p.time)}</span> · <b className="text-slate-100">{p.title}</b> <span className="text-slate-500">({STATUS[p.status] ?? p.status})</span>
                  {p.release ? <div className="mono mt-0.5 text-[11px] text-slate-200">actual {p.release.actual} <ActualSource v={v} /> · forecast {p.release.forecast ?? "—"} · surprise {p.release.surprise_z != null ? `${p.release.surprise_z > 0 ? "+" : ""}${p.release.surprise_z}σ` : "—"} · gold {p.release.gold_direction > 0 ? "up" : p.release.gold_direction < 0 ? "down" : "neutral"} · horizon {p.horizon?.hours_after}h{p.horizon?.learned ? " (learned)" : ""}</div> : null}
                  <div className="mt-0.5 text-slate-400">{p.text}</div>
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>
      ) : null}
      {phase === "error" ? <Panel><PollError poll={poll} /></Panel> : phase === "loading" ? <Panel><Skeleton rows={6} /></Panel>
        : !events.length ? <Panel><Empty>{v?.fetched_at ? "No matching events this week." : "Not fetched yet."}</Empty></Panel> : (
        <Panel title={all ? "All events" : "High-impact USD events"}>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Day</th><th>Time</th><th>Currency</th><th>Impact</th><th>Event</th><th><span className="inline-flex items-center gap-1.5 whitespace-nowrap">Actual<ActualSource v={v} /></span></th><th>Forecast</th><th>Previous</th><th title="Projected move of gold if the actual is above / below the forecast">Gold if above / below</th></tr></thead>
              <tbody>
                {events.map((e, k) => {
                  const past = Date.parse(e.time) < now - 30 * 60_000;
                  const actual = e.projection?.release?.actual;
                  // Released, a forecast to compare with, and no value stored: the empty value with a neutral ⓘ.
                  const noValue = actual == null && e.forecast != null && e.forecast !== "" && Date.parse(e.time) < now && (e.projection?.status === "released" || e.projection?.status === "past");
                  return (
                    <tr key={`${e.title}${e.time}${k}`} className={active.has(`${e.title}${e.time}`) ? "bg-amber-500/10" : past ? "opacity-50" : ""}>
                      <td>{day(e.time)}</td><td className="mono">{hm(e.time)}</td><td className="mono">{e.currency ?? ""}</td>
                      <td className={IMPACT_TONE[e.impact] ?? "text-slate-400"}>{e.impact ?? ""}</td><td>{e.title ?? ""}</td>
                      <td className="mono">{actual ?? (noValue ? <Hint text={NO_VALUE_HINT} /> : "")}</td><td className="mono">{e.forecast ?? ""}</td><td className="mono">{e.previous ?? ""}</td>
                      <td className="text-[11px]">{e.projection ? <>{arrow(e.projection.gold_if_above_forecast)} / {arrow(e.projection.gold_if_below_forecast)}</> : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}
