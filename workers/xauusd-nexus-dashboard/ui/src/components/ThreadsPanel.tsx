import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Layers, Swords } from "lucide-react";
import { Post, calibrationText } from "./Post";
import { MetricChips, RebuttalChips } from "./MetricChips";
import CrowdLine from "./CrowdLine";
import { Stance, stanceColor } from "./Stance";
import { Badge, Hint, PollError, PollStrip, Skeleton } from "./ui";
import { useWarRoom } from "../lib/warroom";
import { NEWS_PATH, threadPath, useMarket } from "../lib/market";
import { TABS, useTab, tabLabel, type Tab } from "../lib/tab";
import { ago, candleWhen, pct, utc } from "../lib/format";
import { CorrectionControl, ROW } from "./Correction";
import { roomConclusionTarget, roomMessageTarget } from "../lib/corrections";

// The decision word sits in a fixed column beside the summary: long words (BEARISH, BULLISH,
// NEUTRAL in the News TLDR) get a smaller size so they never run into the paragraph.
const heroSize = (w?: string | null) => (String(w ?? "").length > 5 ? "text-[26px]" : "text-[36px]");

const side = (x: any) => (x?.buy_confirmed ? "buy confirmed" : x?.sell_confirmed ? "sell confirmed" : "no confirmation");

/**
 * The conclusion of the active tab, first under the tab bar, in the design of the original War
 * Room conclusion card (owner request 2026-11-06): the decision in large type (no glow since 2026-11-22) with its
 * confidence, the room's bias beside it (owner decision 2026-11-06: decision and bias are
 * different things), the summary in its own box, reasons and dissent, then two boxes with what
 * binds it (the higher-timeframe constraint and the entry confirmation).
 */
export function ConclusionHero({ c, title, waiting, badges, constraint, confirmation, correction }: { c: any; title: string; waiting: string; badges?: ReactNode; constraint?: ReactNode; confirmation?: ReactNode; correction?: ReactNode }) {
  const ok = c && c.status === "ok";
  return (
    <section className="glass-inner border-cyan-400/20 p-4" aria-label={`${title} conclusion`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="panel-title flex items-center gap-2"><Swords className="h-3.5 w-3.5 text-cyan-300" />{title} conclusion<Hint text="Advisory only. Price levels come from the validated H1 chain." /></h3>
        <div className="flex flex-wrap gap-2">{badges}</div>
      </div>
      {!ok ? <p className="text-[12.5px] text-slate-400">{waiting}</p> : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="flex min-w-0 shrink-0 flex-row flex-wrap items-start gap-x-6 gap-y-3 lg:w-40 lg:flex-col lg:gap-3">
            <div className="flex flex-col items-start gap-1">
              <span className="eyebrow" title="What to do now, under the confirmation rule">Decision</span>
              <div className={`mono ${heroSize(c.stance)} whitespace-nowrap font-bold leading-none ${stanceColor(c.stance)}`}>{c.stance}</div>
              <div className="mono text-[11px] text-slate-400">confidence {pct(c.confidence)}</div>
            </div>
            {(c.bias ?? c.majority_bias) && (
              <div className="flex flex-col items-start gap-1">
                <span className="eyebrow" title="Where the weight of the room's evidence leans">Bias</span>
                <div className={`mono whitespace-nowrap text-[18px] font-bold leading-none ${stanceColor(c.bias ?? c.majority_bias)}`}>{c.bias ?? c.majority_bias}</div>
                {c.majority && <div className="text-[11px] text-muted">majority {c.majority}{c.majority_bias ? ` · ${String(c.majority_bias).toLowerCase()}` : ""}</div>}
              </div>
            )}
            {!(c.bias ?? c.majority_bias) && c.majority && <div className="text-[11px] text-muted">majority {c.majority}</div>}
          </div>
          <div className="min-w-0 flex-1">
            <p className="glass-inner px-3.5 py-2.5 text-[12px] leading-relaxed text-slate-200">{c.summary}</p>
            {!!c.reasons?.length && <ul className="mt-2.5 list-disc space-y-1 pl-5 text-[11.5px] leading-relaxed text-slate-300">{c.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
            {!!c.dissent?.length && <p className="mt-2 text-[11px] text-muted">Dissent: {c.dissent.map((d: any) => d.name ?? d).join(", ")}</p>}
          </div>
        </div>
      )}
      {(constraint || confirmation) && (
        <div className="mt-4 grid gap-2 text-[11px] text-slate-400 md:grid-cols-2">
          {constraint && <div className="glass-inner flex flex-wrap items-center gap-2 px-3 py-2">{constraint}</div>}
          {confirmation && <div className="glass-inner px-3 py-2">{confirmation}</div>}
        </div>
      )}
      {correction}
    </section>
  );
}

/**
 * The communication bus and the Consensus Discussion of one room, under its conclusion (owner
 * decision 2026-11-07: "Consensus Discussion" replaces "debate"; the API field stays `debate`).
 */
function Discussion({ room }: { room: any }) {
  const cal: Record<string, unknown> = {};
  for (const a of room.roster ?? []) cal[a.id] = a.calibration;
  const opens = room.openings ?? [], debate = room.debate ?? [];
  // A3: the 15m room's shadow answers in metric form, as chips under each post (owner 2026-11-14).
  const ms = room.metric_shadow;
  const hasChips = Boolean(ms && (Object.keys(ms.openings ?? {}).length || Object.keys(ms.rebuttals ?? {}).length));
  const [chips, setChips] = useState(() => localStorage.getItem("nexus.metricChips") !== "off");
  const toggle = () => { const next = !chips; setChips(next); localStorage.setItem("nexus.metricChips", next ? "on" : "off"); };
  const names: Record<string, string> = Object.fromEntries((room.roster ?? []).map((a: any) => [a.id, a.name]));
  return (
    <div className="space-y-3">
      {!!opens.length && (
        <div className="flex items-center gap-2 pt-1">
          <span className="eyebrow">Communication bus · {opens.length}</span>
          {hasChips && (
            <button onClick={toggle} className="ml-auto text-[10px] text-violet-300/80 hover:text-violet-200" title="The same agents' shadow answers in metric form: never in the room or a decision">
              {chips ? "hide" : "show"} metric chips (shadow)
            </button>
          )}
        </div>
      )}
      <div className="space-y-1.5">{opens.map((m: any) => <Post key={m.id} m={m} text={m.claim} calibration={calibrationText(m.calibration ?? cal[m.id])} reputation={room.reputation?.[m.id]}
        correction={<CorrectionControl target={roomMessageTarget(m, room)} />}
        extra={chips ? <MetricChips m={ms?.openings?.[m.id]} live={m.stance} /> : null} />)}</div>
      {!!debate.length && <div className="eyebrow pt-1">Consensus Discussion</div>}
      <div className="space-y-1.5">{debate.map((m: any) => <Post key={m.id} m={m} text={m.argument} reputation={room.reputation?.[m.id]}
        correction={<CorrectionControl target={roomMessageTarget(m, room)} />}
        extra={chips ? <RebuttalChips r={ms?.rebuttals?.[m.id]} live={m.stance} names={names} /> : null} />)}</div>
    </div>
  );
}

const phaseText = (room: any) => (room.phase === "closed" ? "closed" : room.phase === "debate" ? "discussion" : "openings");

/**
 * The 1H tab ends with the H1 decision (owner decision 2026-11-07): the Reasoner decides last,
 * from this room's communication bus, Consensus Discussion and conclusion, or 45 minutes after
 * the close with whoever spoke. Analyst and Counselor are retired.
 */
function ReasonerDecision({ r }: { r: any }) {
  if (!r || r.status === "not_started" || r.status === "unavailable") return null;
  const pending = r.status === "awaiting_consensus" || r.status === "deciding";
  return (
    <section className="glass-inner border-violet-400/20 p-3" aria-label="H1 decision">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="eyebrow">H1 decision · Reasoner</span>
        {!pending && r.decision && <Stance value={r.decision} />}
        {!pending && r.confidence != null && <span className="mono text-[11px] text-slate-400">{pct(r.confidence)}</span>}
        {r.consensus?.status === "partial" && <Badge tone="late">no conclusion within {r.fallback_minutes ?? "the fallback"} min</Badge>}
        {r.consensus?.status === "empty" && <Badge tone="late">no agent spoke</Badge>}
      </div>
      <p className="text-[12px] leading-relaxed text-slate-300">
        {pending ? `Pending: after the room concludes, at most ${r.fallback_minutes ?? 45} min after the close.` : r.reasoning}
      </p>
    </section>
  );
}

function RoomTab({ room, tab }: { room: any; tab: Tab }) {
  const label = tabLabel(tab);
  const cf = room.confirmations ?? {};
  const h1 = room.h1;
  const badges = (
    <>
      <Badge tone="slate">{label} close {utc(room.bar_close ?? room.bar_time)}</Badge>
      <Badge tone={room.phase === "closed" ? "off" : "ok"}>{phaseText(room)}</Badge>
      {tab === "M15" && room.m5_label && <Badge tone={room.m5_label === "VERIFIED 5m" ? "ok" : "late"}>{room.m5_label}</Badge>}
    </>
  );
  const constraint = h1 ? (
    <><span className="eyebrow">H1 constraint</span><Stance value={h1.decision} /><span className="mono">{pct(h1.confidence)}</span>{h1.candle_key && <span>· {candleWhen(h1.candle_key)}</span>}</>
  ) : null;
  const confirmation = tab === "M15" ? (
    <><span className="eyebrow mr-2">Entry confirmation</span>H1 Prophet R38: {side(cf.h1_prophet_r38)} · 5m: {side(cf.m5_prophet_r38)}{cf.m5_prophet_r38 && !cf.m5_prophet_r38.verified ? " (unverified)" : ""}</>
  ) : cf.chart_prophet_r38 ? (
    <><span className="eyebrow mr-2">Entry confirmation</span>{label} Prophet R38: {side(cf.chart_prophet_r38)}</>
  ) : null;
  return (
    <div className="space-y-3">
      <ConclusionHero c={room.conclusion} title={`${label} War Room`} badges={badges} constraint={constraint} confirmation={confirmation}
        correction={<CorrectionControl target={roomConclusionTarget(room, tab)} className={`mt-[12px] ${ROW}`} />}
        waiting={room.phase === "closed" ? "No conclusion this round." : `In session · ${phaseText(room)}`} />
      {room.crowd && <CrowdLine crowd={room.crowd} conclusionBias={room.conclusion?.status === "ok" ? room.conclusion.bias : null} />}
      <Discussion room={room} />
    </div>
  );
}

function Move({ x, name }: { x?: { change_24h_percent?: number } | null; name: string }) {
  if (x?.change_24h_percent == null) return null;
  const v = x.change_24h_percent;
  return <span className={clsx("mono", v > 0 ? "text-bull" : v < 0 ? "text-bear" : "text-neutral")}>{name} {v > 0 ? "▲ +" : v < 0 ? "▼ " : "· "}{v}%</span>;
}

export function NewsTab({ d }: { d: any }) {
  const c = d.counts ?? {};
  const ctx = d.context ?? {};
  return (
    <div className="space-y-3">
      <ConclusionHero c={d.tldr} title="News" waiting="No TLDR yet."
        badges={<><Badge tone="slate">updated {ago(d.run_at)}</Badge><Badge tone="ok">{d.items?.length ?? 0} headlines</Badge></>}
        constraint={<><span className="eyebrow">Bias</span><Stance value="BULLISH" />{c.bullish ?? 0}<Stance value="BEARISH" />{c.bearish ?? 0}<Stance value="NEUTRAL" />{c.neutral ?? 0}</>}
        confirmation={<div className="flex flex-wrap items-center gap-2"><span className="eyebrow">24h</span><Move x={ctx.gold} name="Gold" /><Move x={ctx.dollar} name="DXY" /><Move x={ctx.oil} name="Oil" /><Move x={ctx.usdt} name="USDT mcap" /></div>} />
      <div className="eyebrow pt-1">Headlines</div>
      <div className="space-y-1.5">
        {/* N2a: a malformed entry is skipped, never a crash (the render check's null items). */}
        {(Array.isArray(d.items) ? d.items : []).filter((i: any) => i && typeof i === "object").map((i: any, k: number) => (
          <div key={k} className="glass-inner px-3 py-2.5">
            <div className="mb-1 flex items-center gap-2 text-[11px] text-muted">{i.bias ? <Stance value={i.bias} /> : <span>untagged</span>}<span>{ago(i.published_at)}</span></div>
            {i.url ? <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-[12px] leading-snug text-slate-200 hover:text-cyan-200">{i.title}</a> : <span className="text-[12px] leading-snug text-slate-200">{i.title}</span>}
            {i.why && <p className="mt-1 text-[11px] text-fg-2">{i.why}</p>}
          </div>
        ))}
      </div>
      {/* Owner 2026-12-06: Fundamental › News is the breakdown of this reading (later posted to the CTA). */}
      <p className="pt-1 text-[11px] text-muted">Breakdown: <a href="/#/news" className="text-cyan-300 hover:underline">Fundamental › News</a></p>
    </div>
  );
}

function TabBody({ tab }: { tab: Tab }) {
  const { room, poll: roomPoll } = useWarRoom();
  const { threads, news, loading, failed, pollOf } = useMarket();
  // A failed read says so (its route and code), never "No … yet": that is only for a good read with nothing in it.
  // Old data after a failed or missing read carries the stale tag (review of #520).
  if (tab === "M15") {
    if (room) return <><PollStrip poll={roomPoll} /><RoomTab room={room} tab="M15" /></>;
    if (roomPoll.error != null) return <PollError poll={roomPoll} />;
    if (roomPoll.loading) return <Skeleton rows={6} />;
    return <p className="text-[12px] text-muted">No War Room yet.</p>;
  }
  if (loading) return <Skeleton rows={6} />;
  // The path's own error box: its Retry now reads that path again (re-review of #520), not the whole market.
  const failure = (path: string) => failed[path] ? <PollError poll={pollOf(path)} /> : null;
  if (tab === "NEWS") return news ? <><PollStrip poll={pollOf(NEWS_PATH)} /><NewsTab d={news} /></> : failure(NEWS_PATH) ?? <p className="text-[12px] text-muted">No news analysis yet.</p>;
  const t = threads[tab];
  return t ? <><PollStrip poll={pollOf(threadPath(tab))} /><RoomTab room={t} tab={tab} /></> : failure(threadPath(tab)) ?? <p className="text-[12px] text-muted">No {tabLabel(tab)} War Room yet.</p>;
}

/** WR2: each room tab carries its room's call (the conclusion's stance), so the tab bar is the per-timeframe overview. */
function useRoomCalls(): Partial<Record<Tab, string | null>> {
  const { threads } = useMarket();
  const { room } = useWarRoom();
  const call = (t: any) => (t?.conclusion?.status === "ok" ? String(t.conclusion.stance ?? "") || null : null);
  return { M15: call(room), H1: call(threads.H1), H4: call(threads.H4), D1: call(threads.D1) };
}
const CALL_TONE: Record<string, string> = { BUY: "bg-bull-fill", SELL: "bg-bear-fill", WAIT: "bg-neutral-fill", HOLD: "bg-neutral-fill" };

/**
 * Center, under the chart: the living War Rooms of every timeframe in one card whose top is the
 * tab bar News | 15m | 1H | 4H | D1, then the active tab's conclusion, then its discussion. WR2: each room tab
 * carries its room's call. Every
 * page load opens on News (owner decision 2026-11-06). Owner 2026-12-06: it stays; Fundamental › News is the breakdown.
 */
export default function ThreadsPanel({ className }: { className?: string }) {
  const { tab, setTab } = useTab();
  const calls = useRoomCalls();
  return (
    <section className={clsx("glass flex min-h-0 flex-col overflow-hidden", className)} aria-label="War Rooms">
      <div className="flex items-center border-b border-white/10 bg-white/2" role="tablist" aria-label="War Room timeframe">
        <span className="hidden px-3 text-cyan-300 sm:inline-flex" aria-hidden="true"><Layers className="h-3.5 w-3.5" /></span>
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={clsx("flex-1 border-b-2 px-2 py-3 text-[12px] font-semibold transition",
              tab === key ? "border-cyan-400 bg-cyan-400/6 text-white" : "border-transparent text-fg-2 hover:bg-white/3 hover:text-fg")}>
            <span className="inline-flex items-center justify-center gap-1.5">{label}{calls[key] ? <span className="inline-flex items-center gap-1 text-[10px] font-medium text-fg-2" title={`${label} room: ${calls[key]}`}><i className={clsx("h-1.5 w-1.5 rounded-full", CALL_TONE[calls[key] as string] ?? "bg-white/30")} aria-hidden="true" /><span className="hidden md:inline">{calls[key]}</span></span> : null}</span>
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3"><TabBody key={tab} tab={tab} /></div>
    </section>
  );
}
