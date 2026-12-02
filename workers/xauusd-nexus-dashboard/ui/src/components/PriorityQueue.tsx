import { ArrowUpRight, ShieldAlert } from "lucide-react";
import { Dot, Skeleton } from "./ui";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { ago } from "../lib/format";
import { alertLabel, alertTone } from "../lib/healthAlerts";
import { TEXT } from "../lib/tokens";

/**
 * Priority Queue (same panel as the Cerebrum Console): the open health alerts of the XAUUSD system
 * (input bar mismatch, missing local record, room without conclusion, rate limit, stale News Daily or War Room,
 * and since TV-exit #6 a stopped USDT series or a release without its value), and those resolved in the last 24 hours.
 * Tones from lib/healthAlerts.ts: a stopped War Room is a fault, every other alert late.
 */
export default function PriorityQueue() {
  const { data, loading, error } = usePoll(() => get("/api/health/alerts"), 60_000);
  return <PriorityQueueView data={data} loading={loading} error={error} />;
}

/** Pure and null-safe: the queue over one /api/health/alerts body (scripts/render-entry.tsx renders it). */
export function PriorityQueueView({ data, loading = false, error = null }: { data: any; loading?: boolean; error?: string | null }) {
  const open: any[] = Array.isArray(data?.open) ? data.open : [];
  const resolved: any[] = Array.isArray(data?.resolved_24h) ? data.resolved_24h : [];
  return (
    <div className="glass p-4">
      <div className="panel-title mb-3 flex items-center justify-between">
        <span className="flex items-center gap-2"><ShieldAlert className="h-3 w-3 text-amber-300" />Priority Queue</span>
        <a href="/#/alerts" className="flex items-center gap-1 font-mono text-[9px] font-normal normal-case text-cyan-400 transition hover:text-cyan-300" title="Open Alerts center">
          Alerts <ArrowUpRight className="h-2.5 w-2.5" />
        </a>
      </div>
      {loading && !data ? <Skeleton rows={2} /> : error && !data ? <p className="text-[12px] text-fault">Health checks unavailable.</p> : (
        <div className="space-y-2 text-[12.5px]">
          {open.length === 0 ? (
            <div className="glass-inner flex items-start gap-2.5 px-3 py-2 text-slate-300"><span className="mt-1.5"><Dot tone="ok" /></span><span>No open items. The system is nominal.</span></div>
          ) : open.map((a, i) => {
            const label = alertLabel(a?.kind);
            // TV6b: the label takes the row's own tone (a fault row's label is red, not amber).
            const tone = alertTone(a?.kind, a?.severity);
            return (
              <div key={a?.alert_key ?? i} className="glass-inner flex items-start gap-2.5 px-3 py-2 text-slate-200" data-kind={typeof a?.kind === "string" ? a.kind : ""} data-tone={tone}>
                <span className="mt-1.5"><Dot tone={tone} pulse /></span>
                <span className="min-w-0 flex-1">
                  {label ? <span className={`mb-0.5 block text-[10.5px] ${TEXT[tone]}`}>{label}</span> : null}
                  {a?.subject ?? "—"}
                  <span className="mt-0.5 block text-[10px] text-slate-500">since {ago(a?.opened_at)}{a?.reported ? ` · reported (${a.reported})` : ""}</span>
                </span>
              </div>
            );
          })}
          {!!resolved.length && (
            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer select-none">Resolved in the last 24 hours ({resolved.length})</summary>
              <div className="mt-1.5 space-y-1">{resolved.map((a, i) => <div key={a?.alert_key ?? i} className="flex gap-2"><Dot tone="off" /><span>{a?.subject ?? "—"} · {ago(a?.resolved_at)}</span></div>)}</div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
