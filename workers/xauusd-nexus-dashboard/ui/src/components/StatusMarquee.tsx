import clsx from "clsx";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { phaseOf } from "./ui";
import { useSystemHealth } from "../lib/health";
import { tickerItems, type TickerItem } from "../lib/statusTicker";

const DOT: Record<TickerItem["tone"], string> = { ok: "bg-cyan-400", late: "bg-amber-400", fault: "bg-red-500", off: "bg-slate-500" };
const TEXT: Record<TickerItem["tone"], string> = { ok: "text-slate-300", late: "text-amber-300", fault: "text-red-400", off: "text-slate-400" };

async function omegaRead(path: string) {
  const res = await fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const NONE = async () => null;

/**
 * The header's second layer (owner 2026-12-05): the system status as one running line, right to left (lib/statusTicker.ts).
 * Everyone: the market, the Decision Engine, Priority Queue and the lanes. The owner also: Omega control, the EA and the
 * bridge, the MT5 fallback and Shadow mode (their reads only for the owner). Each poll is 60 s while the tab is visible.
 */
export default function StatusMarquee({ owner }: { owner: boolean }) {
  const organism = usePoll(() => get("/api/organism/status"), 60_000).data;
  const alerts = usePoll(() => get("/api/health/alerts"), 60_000).data;
  const { items, poll, lanePoll } = useSystemHealth();
  const readFailed = ([["System Health", poll], ["Pull adapter", lanePoll]] as const).filter(([, p]) => { const ph = phaseOf(p); return ph === "error" || ph === "stale"; }).map(([l]) => l);
  const feedFallback = usePoll(owner ? () => omegaRead("/omega/api/feed-fallback") : NONE, owner ? 60_000 : 0, [owner]).data;
  const shadow = usePoll(owner ? () => omegaRead("/omega/api/shadow-mode") : NONE, owner ? 60_000 : 0, [owner]).data;
  const list = tickerItems({ now: Date.now(), owner, organism, alerts, health: { items, readFailed }, feedFallback: owner ? feedFallback : null, shadow: owner ? shadow : null });
  return <StatusMarqueeView items={list} />;
}

/** One pass of the items. */
function Pass({ items, hidden = false }: { items: TickerItem[]; hidden?: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-6 pr-6" aria-hidden={hidden || undefined}>
      {items.map((i) => {
        const body = <><span className={clsx("inline-block h-[6px] w-[6px] shrink-0 rounded-full", DOT[i.tone])} aria-hidden="true" /><span className={TEXT[i.tone]}>{i.text}</span></>;
        return i.href && !hidden
          ? <a key={i.key} href={i.href} className="flex items-center gap-1.5 whitespace-nowrap hover:underline">{body}</a>
          : <span key={i.key} className="flex items-center gap-1.5 whitespace-nowrap">{body}</span>;
      })}
    </div>
  );
}

/**
 * Pure: the running line over its items. The track holds the items twice and moves by half its width, so the line
 * runs right to left without a seam; it pauses under the pointer and stands still (scrollable) for reduced motion.
 * Without items: one quiet word, never an empty bar.
 */
export function StatusMarqueeView({ items }: { items: TickerItem[] }) {
  const seconds = Math.max(30, items.length * 7);
  return (
    <div className="nexus-marquee mono relative overflow-hidden border-t border-white/10 text-[11.5px]" role="status" aria-label="System status" data-items={items.length}>
      {items.length ? (
        <div className="nexus-marquee-track flex w-max py-1.5" style={{ animationDuration: `${seconds}s` }}>
          <Pass items={items} />
          <Pass items={items} hidden />
        </div>
      ) : (
        <div className="px-6 py-1.5 text-slate-500">System status loading</div>
      )}
    </div>
  );
}
