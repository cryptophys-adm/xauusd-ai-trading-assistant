import { Scale } from "lucide-react";
import MacroWitness from "../components/MacroWitness";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { arr, num, obj, str } from "../lib/intel";

// N3a, Fundamental › Analysis (#/fundamental-analysis; owner 2026-12-06: "karena technical dan fundamental digabung jadi
// breakdownnya harus ditampilkan di panel baru fundamental > analysis dan technical > analysis"): the Macro witness, the
// fundamental voice of the Decision Engine, and how each of its parts votes. Drivers, calendar and news vote; the Macro
// War Room's conclusion is the narrative, shown apart and not counted (owner "B", SW2). Existing reads only:
// GET /api/decision/parts (SW2) with GET /api/conclusion/global before it, and GET /api/calendar for the releases.

/** Pure: the calendar's releases behind its lean (the Calendar Agent's outlook), newest first, at most `max`. */
export function calendarReleases(cal: unknown, max = 6): { title: string; time: string | null; impact: string | null; surprise: number | null; gold: number | null; released: boolean }[] {
  const events = arr(obj(obj(cal)?.outlook)?.events).filter((e) => obj(e) && str(e.title));
  return events.map((e) => {
    const r = obj(e.release);
    return { title: String(e.title), time: str(e.time), impact: str(e.impact), surprise: num(r?.surprise_z) ? r!.surprise_z : null, gold: num(r?.gold_direction) ? r!.gold_direction : null, released: r != null };
  }).sort((a, b) => (Date.parse(b.time ?? "") || 0) - (Date.parse(a.time ?? "") || 0)).slice(0, max);
}

export function CalendarReleasesView({ cal }: { cal: unknown }) {
  const rows = calendarReleases(cal);
  if (!rows.length) return <p className="mt-1.5 text-[11px] text-muted">No release in the calendar's window.</p>;
  return (
    <ul className="mt-2 space-y-1 text-[11px] text-fg-2" data-calendar-releases>
      {rows.map((r, i) => (
        <li key={`${r.title}${r.time}${i}`} className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-medium text-fg">{r.title}</span>
          {r.impact ? <span>{r.impact.toLowerCase()} impact</span> : null}
          {r.released
            ? <span className="mono">surprise {r.surprise == null ? "—" : `${r.surprise > 0 ? "+" : ""}${r.surprise}σ`}</span>
            : <span className="text-muted">not released yet</span>}
          {r.gold != null ? <span>gold {r.gold > 0 ? "up" : r.gold < 0 ? "down" : "neutral"}</span> : null}
        </li>
      ))}
    </ul>
  );
}

export default function FundamentalAnalysis() {
  const cal = usePoll(() => get("/api/calendar"), 300_000);
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <div className="flex flex-col gap-1">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><Scale className="h-[18px] w-[18px] text-cyan-300" />Fundamental Analysis</h1>
        <p className="text-[12px] text-fg-2">How the macro side votes in the latest decision: the Macro signal source and each of its parts.</p>
      </div>
      <MacroWitness extras={{ calendar: <CalendarReleasesView cal={cal.data} /> }} />
    </div>
  );
}
