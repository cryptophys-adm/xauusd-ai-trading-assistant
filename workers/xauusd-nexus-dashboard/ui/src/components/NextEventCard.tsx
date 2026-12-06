import { CalendarClock } from "lucide-react";
import { Badge, Empty, Panel, PollError, Skeleton, phaseOf } from "./ui";
import { get } from "../lib/api";
import { usePoll, type Poll } from "../lib/usePoll";

/**
 * War Room (owner 2026-12-05: "hanya perlu ada 1 kartu event saja untuk rekomendasi owner, session clock, dan sentiment";
 * the owner chose the next calendar event): the next high-impact USD release from the existing GET /api/calendar
 * (the Economic Calendar page's read), its time and countdown, forecast and previous, the Calendar Agent's gold
 * projection for a print above or below the forecast, and whether the event-risk window is open. One compact card.
 */
const RECENT_MS = 30 * 60_000;
const hm = (t: string) => t.slice(11, 16);
const dayOf = (t: string) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
const lean = (x?: number | null) => (x == null ? "—" : x > 0 ? "gold ▲" : x < 0 ? "gold ▼" : "flat");
const leanTone = (x?: number | null) => (x == null || x === 0 ? "text-slate-400" : x > 0 ? "text-bull" : "text-bear");

/** Pure: "in 2h 05m", "in 4m", "now" (within the half hour after the release). */
export function countdown(ms: number): string {
  if (ms <= 0) return "now";
  const m = Math.round(ms / 60_000);
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `in ${h}h ${String(m % 60).padStart(2, "0")}m` : `in ${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Pure: the next high-impact USD event at `now` (one released less than half an hour ago still counts), or null. */
export function nextEventOf(v: any, now: number): any | null {
  const list: any[] = Array.isArray(v?.events) ? v.events : [];
  return list
    .filter((e) => e && typeof e === "object" && e.currency === "USD" && e.impact === "High" && typeof e.time === "string" && Number.isFinite(Date.parse(e.time)) && Date.parse(e.time) >= now - RECENT_MS)
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))[0] ?? null;
}

export default function NextEventCard() {
  const poll = usePoll(() => get("/api/calendar"), 300_000);
  return <NextEventView v={poll.data as any} poll={poll} />;
}

/** Pure and null-safe: the card over one /api/calendar body at `now` (scripts/render-entry.tsx renders it). */
export function NextEventView({ v, poll, now = Date.now() }: { v: any; poll?: Poll; now?: number }) {
  const phase = poll ? phaseOf(poll) : "ok";
  const e = nextEventOf(v, now);
  const risk = Array.isArray(v?.risk?.active) && v.risk.active.length > 0;
  return (
    <Panel title="Next event" icon={<CalendarClock className="h-3.5 w-3.5 text-cyan-300" />} className="h-full"
      hint="The next high-impact USD release (Economic Calendar). The projection is the Calendar Agent's rule for a print above or below the forecast."
      right={risk ? <Badge tone="late">event risk</Badge> : v?.fetched_at ? <Badge tone="ok">no event risk</Badge> : null}>
      {phase === "error" && !v ? <PollError poll={poll!} /> : phase === "loading" && !v ? <Skeleton rows={3} /> : !e ? (
        <Empty>{v?.fetched_at ? "No high-impact USD event ahead this week." : "Calendar not fetched yet."}</Empty>
      ) : (
        <a href="/#/calendar" className="block" data-next-event={e.title}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] font-semibold text-slate-100" title={e.title}>{e.title}</span>
            <span className="mono shrink-0 text-[12px] text-cyan-300">{countdown(Date.parse(e.time) - now)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-slate-400"><span className="mono">{dayOf(e.time)} {hm(e.time)} UTC</span><span>USD</span><span>high impact</span></div>
          <div className="mono mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <span className="text-slate-500">forecast <span className="text-slate-200">{e.forecast || "—"}</span></span>
            <span className="text-slate-500">previous <span className="text-slate-200">{e.previous || "—"}</span></span>
            <span className="text-slate-500">above <span className={leanTone(e.projection?.gold_if_above_forecast)}>{lean(e.projection?.gold_if_above_forecast)}</span></span>
            <span className="text-slate-500">below <span className={leanTone(e.projection?.gold_if_below_forecast)}>{lean(e.projection?.gold_if_below_forecast)}</span></span>
          </div>
        </a>
      )}
    </Panel>
  );
}
