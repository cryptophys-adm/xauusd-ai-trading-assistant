import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Clock3, Gauge, Radar } from "lucide-react";
import { Badge, Panel, Skeleton } from "./ui";
import { Stance } from "./Stance";
import { C, DivergingBar, RegimeRadar, StackedBar } from "./charts";
import { useMarket, leanLabel } from "../lib/market";
import { useTab, tabLabel, TAB_HUD_TF } from "../lib/tab";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import GlobalDecision from "./GlobalDecision";
import KeyLevels from "./KeyLevels";


/**
 * Market sentiment. War Room (owner 2026-12-05: "pindah sebelah atas chart ... session clock, dan sentiment dengan ukuran
 * proporsional"): `compact` is the strip above the chart, the gauge and one line of the 24h headline counts.
 */
export function SentimentCard(_props: { compact?: boolean }) {
  const { global: g, engine: e, news, loading } = useMarket();
  const c = news?.counts ?? {};
  // WR2: one lean on the page. With the Decision Engine on, the gauge is its quorum score (the witnesses that vote, the
  // number the decision card shows); without it, the global conclusion's score as before.
  const score = typeof e?.quorum?.score === "number" ? e.quorum.score : g?.score ?? null;
  const hint = typeof e?.quorum?.score === "number" ? "The Decision Engine's weighted vote: the weighted average score of the signal sources that vote." : "The rooms' weighted average score (global conclusion).";
  return (
    <Panel title="Market sentiment" icon={<Gauge className="h-3.5 w-3.5 text-cyan-300" />} hint={hint} className="h-full">
      {loading && !g ? <Skeleton rows={2} /> : (
        <div data-compact="sentiment" className="space-y-3">
          {/* WR2 (Hallmark data-viz: a lean is a diverging bar, parts of a whole a stacked bar; never a gauge). */}
          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2"><span className="text-[22px] font-semibold leading-none mono text-fg">{score == null ? "—" : `${score > 0 ? "+" : ""}${Math.round(score * 100)}`}</span><span className="text-[12px] text-fg-2">{leanLabel(score)}</span></div>
            <DivergingBar value={score} height={8} />
            <div className="mt-1 flex justify-between text-[10.5px] text-muted"><span>bearish</span><span>bullish</span></div>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-fg-2"><span>News 24h</span>{news?.tldr?.status === "ok" && <Stance value={news.tldr.stance} />}</div>
            <StackedBar mix={{ BUY: c.bullish ?? 0, WAIT: c.neutral ?? 0, SELL: c.bearish ?? 0 }} height={8} />
            <div className="mt-1 flex justify-between text-[10.5px] mono text-muted"><span>{c.bullish ?? 0} bullish</span><span>{c.neutral ?? 0} neutral</span><span>{c.bearish ?? 0} bearish</span></div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/** Camarilla/CPR levels and regime radar of the active tab's chart (News reads the 1-hour chart); the War Room cockpit's radar reads it too. */
export function useLevels() {
  const { tab } = useTab();
  const tf = TAB_HUD_TF[tab];
  const { data, loading } = usePoll(() => get(`/api/hud/levels?tf=${tf}`).catch(() => null), 60_000, [tf]);
  return { tab, tf, levels: (data as any)?.levels ?? null, loading: loading && !data };
}

const chartName = (tab: string) => (tab === "NEWS" ? "1H" : tabLabel(tab as any));

export function regimeText(axes: any[]) {
  const v = Object.fromEntries(axes.map((a) => [a.key, a.value]));
  if (v.trend == null) return null;
  const trend = v.trend > 0.6 ? "Trending" : v.trend < 0.45 ? "Mean-reverting" : "Weakly trending";
  const flow = v.efficiency == null ? "" : v.efficiency > 0.5 ? " · efficient" : " · noisy";
  return `${trend}${flow}`;
}

function RegimeCard({ levels, loading, tab }: { levels: any; loading: boolean; tab: string }) {
  const axes = levels?.regime?.axes ?? [];
  const text = regimeText(axes);
  return (
    <Panel title={`Regime · ${chartName(tab)}`} icon={<Radar className="h-3.5 w-3.5 text-cyan-300" />} hint="Hurst, efficiency, z-score, volume, cycles and entropy, each scaled 0 to 100."
      right={levels?.regime?.chaos ? <Badge tone="fault">chaos</Badge> : levels ? <Badge tone="slate">uncalibrated</Badge> : null}>
      {loading ? <Skeleton rows={4} /> : !axes.length || axes.every((a: any) => a.value == null) ? <p className="text-[12px] text-slate-500">No regime data yet.</p> : (
        <>
          <div className="flex justify-center"><RegimeRadar axes={axes} color={levels.regime.chaos ? C.bear : C.cyan} /></div>
          {text && <p className="text-[11px] text-slate-400">{text}{levels.regime.z != null ? ` · z ${levels.regime.z >= 0 ? "+" : "−"}${Math.abs(levels.regime.z).toFixed(2)}` : ""}</p>}
        </>
      )}
    </Panel>
  );
}

/** New York clock hours of the sessions, as the sessions agent (id chronos_matrix) defines them. */
const SESSIONS = [
  { name: "Tokyo", from: 19, to: 28, color: C.violet, r: 28 },
  { name: "London", from: 3, to: 12, color: C.cyan, r: 36 },
  { name: "New York", from: 8, to: 17, color: C.wait, r: 44 },
];
function nyHour(d: Date) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(d);
  return Number(p.find((x) => x.type === "hour")?.value ?? 0) + Number(p.find((x) => x.type === "minute")?.value ?? 0) / 60;
}
const pt = (r: number, h: number) => { const a = ((h * 15 - 90) * Math.PI) / 180; return [60 + r * Math.cos(a), 60 + r * Math.sin(a)] as const; };
const arcH = (r: number, a: number, b: number) => { const [x0, y0] = pt(r, a), [x1, y1] = pt(r, b); return `M ${x0} ${y0} A ${r} ${r} 0 ${(b - a) * 15 > 180 ? 1 : 0} 1 ${x1} ${y1}`; };

/** XAUUSD trades from Sunday 22:00 to Friday 22:00 UTC (the Decision Engine's market_open guardrail). */
function marketOpen(d: Date): boolean {
  const day = d.getUTCDay(), h = d.getUTCHours();
  return !(day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 22));
}
/** The next weekly close (Friday 22:00 UTC) while open, or the reopen (Sunday 22:00 UTC) while closed. */
function nextChange(d: Date, open: boolean): Date {
  const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 22));
  while (n.getUTCDay() !== (open ? 5 : 0) || n.getTime() <= d.getTime()) n.setUTCDate(n.getUTCDate() + 1);
  return n;
}
const inHours = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : `${Math.floor(m / 60)}h ${m % 60}m`; };

/** Session clock; `compact` (the War Room strip above the chart) draws the dial smaller. */
export function SessionClock({ compact = false }: { compact?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 60_000); return () => window.clearInterval(t); }, []);
  const h = nyHour(now);
  const open = marketOpen(now);
  const active = open ? SESSIONS.filter((s) => (h >= s.from && h < s.to) || (h + 24 >= s.from && h + 24 < s.to)) : [];
  const [nx, ny] = pt(46, h);
  const change = nextChange(now, open);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short", year: "numeric" }).format(now);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return (
    <Panel title="Session clock" icon={<Clock3 className="h-3.5 w-3.5 text-cyan-300" />} hint="Session hours in New York time." right={<Badge tone={open ? "ok" : "off"}>{open ? "market open" : "market closed"}</Badge>} className={compact ? "h-full" : undefined}>
      <div className="mb-2 flex items-baseline justify-between text-[11px]">
        <span className="text-slate-200">{day}</span>
        <span className="mono text-slate-400">{time} UTC</span>
      </div>
      <div className="flex items-center gap-3">
        <svg viewBox="0 0 120 120" width={compact ? 84 : 112} height={compact ? 84 : 112} role="img" aria-label={`Active sessions: ${active.map((s) => s.name).join(", ") || "none"}`}>
          {SESSIONS.map((s) => <path key={s.name} d={arcH(s.r, s.from, s.to)} stroke={s.color} strokeWidth="6" fill="none" strokeLinecap="round" opacity={active.includes(s) ? 1 : 0.3} />)}
          {[0, 6, 12, 18].map((t) => { const [x, y] = pt(53, t); return <text key={t} x={x} y={y + 3} textAnchor="middle" fontSize="7" fill={C.muted}>{t}</text>; })}
          <line x1="60" y1="60" x2={nx} y2={ny} stroke="#e2e8f0" strokeWidth="2" strokeLinecap="round" />
          <circle cx="60" cy="60" r="3.5" fill="#e2e8f0" />
        </svg>
        <div className="min-w-0 flex-1 space-y-1.5 text-[11px]">
          {SESSIONS.map((s) => (
            <div key={s.name} className="flex items-center justify-between">
              <span className={active.includes(s) ? "text-slate-200" : "text-slate-500"}><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}</span>
              <span className="mono text-[10px] text-slate-500">{String(s.from % 24).padStart(2, "0")} to {String(s.to % 24).padStart(2, "0")}</span>
            </div>
          ))}
          <p className="pt-1 text-[10px] text-slate-500">{!open ? "Weekend" : active.length > 1 ? `${active.map((s) => s.name).join(" + ")} overlap` : active.length ? `${active[0].name} session` : "Between sessions"}</p>
          <p className="text-[10px] text-slate-500">{open ? "Closes" : "Opens"} {new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(change)} UTC · in {inHours(change.getTime() - now.getTime())}</p>
        </div>
      </div>
    </Panel>
  );
}

function SectionToggle({
  title,
  count,
  open,
  onToggle
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex w-full items-center justify-between rounded-lg border border-white/5 bg-white/2 px-3 py-2 text-left transition hover:border-white/10 hover:bg-white/4"
      aria-expanded={open}>
      <span className="flex items-center gap-2">
        {open ? <ChevronDown className="h-3.5 w-3.5 text-cyan-400" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
        <span className="text-[12px] font-semibold text-fg">{title}</span>
      </span>
      <span className="rounded-sm border border-white/10 bg-white/5 px-1.5 py-0.5 text-[9px] font-mono text-slate-400">{count}</span>
    </button>
  );
}

/**
 * Right panel, charts only: the Global Conclusion first, then the key levels (the Camarilla set of
 * the active tab's chart and the Key Level Agent's zones on one price axis, backlog item 18),
 * sentiment, trend by timeframe, the regime radar of the active tab's chart, agent consensus, macro
 * drivers and the session clock.
 * Organized into 3 collapsible sections for focused analysis on desktop and mobile.
 */
export default function AssistantPanel({ className, hideGlobalDecision }: { className?: string; hideGlobalDecision?: boolean }) {
  // WR2 (owner 2026-12-06, relayed: "Clean up juga di war room dan beautify nexus > war room"): the decision first, then
  // its key levels; the regime radar folded under "More context". The per-timeframe trend card (the rooms' leans: the
  // witness board and the room tabs show them), the agents' consensus card (each room's crowd line shows it) and the 24h
  // drivers card (News › Today, the council's market context and the Macro witness show the moves) are gone.
  const { tab, levels, loading } = useLevels();
  const [more, setMore] = useState<boolean>(() => { try { return localStorage.getItem("nexus.warRoomMore") === "1"; } catch { return false; } });
  const toggle = () => setMore((m) => { try { localStorage.setItem("nexus.warRoomMore", m ? "0" : "1"); } catch { /* a convenience only */ } return !m; });
  return (
    <div className={className}>
      <div className="space-y-4">
        {!hideGlobalDecision && <GlobalDecision />}
        <KeyLevels levels={levels} loading={loading} tab={tab} />
        <SectionToggle title="More context" count={1} open={more} onToggle={toggle} />
        {more && <RegimeCard levels={levels} loading={loading} tab={tab} />}
      </div>
    </div>
  );
}
