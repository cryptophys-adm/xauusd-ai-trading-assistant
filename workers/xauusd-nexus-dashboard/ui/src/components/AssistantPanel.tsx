import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Clock3, Compass, Gauge, Globe2, Radar, Users } from "lucide-react";
import { Badge, Panel, Skeleton } from "./ui";
import { Stance } from "./Stance";
import { C, DivergingBar, Donut, RegimeRadar, STANCE_COLOR, SentimentGauge, StackedBar, leanColor } from "./charts";
import { useMarket, roomLean, stanceMix, m5Lean, leanLabel, interpretation } from "../lib/market";
import { useWarRoom } from "../lib/warroom";
import { useTab, tabLabel, TAB_HUD_TF } from "../lib/tab";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import GlobalDecision from "./GlobalDecision";
import KeyLevels from "./KeyLevels";


/**
 * Market sentiment. War Room (owner 2026-12-05: "pindah sebelah atas chart ... session clock, dan sentiment dengan ukuran
 * proporsional"): `compact` is the strip above the chart, the gauge and one line of the 24h headline counts.
 */
export function SentimentCard({ compact = false }: { compact?: boolean }) {
  const { global: g, news, loading } = useMarket();
  const c = news?.counts ?? {};
  const score = g?.score ?? null;
  if (compact) return (
    <Panel title="Market sentiment" icon={<Gauge className="h-3.5 w-3.5 text-cyan-300" />} hint="Room weights: D1 30 · 4H 25 · 1H 20 · 15m 15 · News 10" className="h-full">
      {loading && !g ? <Skeleton rows={2} /> : (
        <div data-compact="sentiment">
          <div className="mx-auto max-w-[190px]"><SentimentGauge value={score} label={leanLabel(score)} /></div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-400">
            <span className="eyebrow">News 24h</span>
            <span className="mono"><i className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: C.bullFill }} />{c.bullish ?? 0} <i className="ml-2 mr-1 inline-block h-2 w-2 rounded-full" style={{ background: C.bearFill }} />{c.bearish ?? 0} <i className="ml-2 mr-1 inline-block h-2 w-2 rounded-full" style={{ background: C.neutralFill }} />{c.neutral ?? 0}</span>
            {news?.tldr?.status === "ok" && <Stance value={news.tldr.stance} />}
          </div>
        </div>
      )}
    </Panel>
  );
  return (
    <Panel title="Market sentiment" icon={<Gauge className="h-3.5 w-3.5 text-cyan-300" />} hint="Room weights: D1 30 · 4H 25 · 1H 20 · 15m 15 · News 10">
      {loading && !g ? <Skeleton rows={3} /> : (
        <>
          <SentimentGauge value={score} label={leanLabel(score)} />
          <div className="glass-inner mt-3 flex items-center gap-3 px-3 py-2.5">
            <Donut size={78} center={String((c.bullish ?? 0) + (c.bearish ?? 0) + (c.neutral ?? 0))} sub="headlines"
              parts={[{ label: "bullish", value: c.bullish ?? 0, color: C.bullFill }, { label: "bearish", value: c.bearish ?? 0, color: C.bearFill }, { label: "neutral", value: c.neutral ?? 0, color: C.neutralFill }]} />
            <div className="min-w-0 flex-1 space-y-1 text-[11px]">
              <div className="flex items-center justify-between"><span className="eyebrow">News 24h</span>{news?.tldr?.status === "ok" && <Stance value={news.tldr.stance} />}</div>
              {([["Bullish", c.bullish, C.bullFill], ["Bearish", c.bearish, C.bearFill], ["Neutral", c.neutral, C.neutralFill]] as const).map(([name, n, col]) => (
                <div key={name} className="flex justify-between text-slate-400"><span><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: col }} />{name}</span><span className="mono">{n ?? 0}</span></div>
              ))}
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}

/** The five timeframes, from macro to confirmation: room lean, moderator action, one line. */
function useLadder() {
  const { threads, m5 } = useMarket();
  const { room } = useWarRoom();
  const tf = (key: "D1" | "H4" | "H1", label: string, role: string) => {
    const t = threads[key];
    return { key, label, role, lean: roomLean(t?.openings), action: t?.conclusion?.status === "ok" ? t.conclusion.stance : null, note: interpretation(t?.conclusion), mix: stanceMix(t?.openings) };
  };
  const m15 = { key: "M15", label: "15m", role: "Structure", lean: roomLean(room?.openings), action: room?.conclusion?.status === "ok" ? room.conclusion.stance : null, note: interpretation(room?.conclusion), mix: stanceMix(room?.openings) };
  const confirm = m5?.buy_confirmed ? "buy confirmed" : m5?.sell_confirmed ? "sell confirmed" : "no confirmation";
  const m5row = { key: "M5", label: "5m", role: "Confirmation", lean: m5Lean(m5), action: m5?.buy_confirmed ? "BUY" : m5?.sell_confirmed ? "SELL" : null, note: m5 ? `Bias ${String(m5.bias ?? "neutral").toLowerCase()} · ${confirm}` : null, mix: {} as Record<string, number> };
  return [tf("D1", "D1", "Macro trend"), tf("H4", "4H", "Intraday trend"), tf("H1", "1H", "Swing trend"), m15, m5row];
}

function TrendLadder({ ladder }: { ladder: ReturnType<typeof useLadder> }) {
  const { loading } = useMarket();
  const { tab, setTab } = useTab();
  return (
    <Panel title="Trend by timeframe" icon={<Compass className="h-3.5 w-3.5 text-violet-300" />} hint="Bar: agents' weighted lean per room. Chip: the room's decision.">
      {loading ? <Skeleton rows={5} /> : (
        <div className="space-y-2">
          {ladder.map((r) => {
            const isTab = r.key === "D1" || r.key === "H4" || r.key === "H1" || r.key === "M15";
            return (
              <div
                key={r.key}
                role={isTab ? "button" : undefined}
                tabIndex={isTab ? 0 : undefined}
                onClick={isTab ? () => setTab(r.key as any) : undefined}
                onKeyDown={isTab ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setTab(r.key as any); } } : undefined}
                title={isTab ? `Click to view ${r.label} War Room` : undefined}
                className={`glass-inner px-3 py-2 transition ${r.key === tab ? "border-cyan-400/40 bg-cyan-400/5" : isTab ? "hover:border-white/20 hover:bg-white/3 cursor-pointer" : ""}`}>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2"><span className="mono text-[12px] font-bold text-slate-100">{r.label}</span><span className="text-[11px] text-muted">{r.role}</span></div>
                  <div className="flex items-center gap-1.5"><span className="text-[10px]" style={{ color: leanColor(r.lean) }}>{leanLabel(r.lean)}</span>{r.action && <Stance value={r.action} />}</div>
                </div>
                <DivergingBar value={r.lean} />
                {r.note && <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-slate-400" title={r.note}>{r.note}</p>}
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

/** Camarilla/CPR levels and regime radar of the active tab's chart (News reads the 1-hour chart). */
function useLevels() {
  const { tab } = useTab();
  const tf = TAB_HUD_TF[tab];
  const { data, loading } = usePoll(() => get(`/api/hud/levels?tf=${tf}`).catch(() => null), 60_000, [tf]);
  return { tab, tf, levels: (data as any)?.levels ?? null, loading: loading && !data };
}

const chartName = (tab: string) => (tab === "NEWS" ? "1H" : tabLabel(tab as any));

function regimeText(axes: any[]) {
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
    <Panel title={`Regime · ${chartName(tab)}`} icon={<Radar className="h-3.5 w-3.5 text-cyan-300" />} hint="Hurst, efficiency, z-score, volume, cycles and entropy, each scaled 0–100."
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

function ConsensusCard({ ladder }: { ladder: ReturnType<typeof useLadder> }) {
  const rows = ladder.filter((r) => Object.keys(r.mix).length);
  return (
    <Panel title="Agent consensus" icon={<Users className="h-3.5 w-3.5 text-ok" />}>
      {!rows.length ? <p className="text-[12px] text-slate-500">No room open yet.</p> : (
        <div className="space-y-2">
          {rows.map((r) => {
            const total = Object.values(r.mix).reduce((s, n) => s + n, 0);
            const top = Object.entries(r.mix).sort((a, b) => b[1] - a[1])[0];
            return (
              <div key={r.key} className="flex items-center gap-2.5">
                <span className="mono w-8 text-[11px] font-bold text-slate-300">{r.label}</span>
                <div className="flex-1"><StackedBar mix={r.mix} /></div>
                <span className="mono w-16 text-right text-[10px] text-slate-500">{top ? `${Math.round((top[1] / total) * 100)}% ${top[0]}` : ""}</span>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[10px] text-slate-500">
            {["BUY", "WAIT", "HOLD", "CLOSE", "SELL"].map((k) => <span key={k}><i className="mr-1 inline-block h-2 w-2 rounded-xs" style={{ background: STANCE_COLOR[k] }} />{k}</span>)}
          </div>
        </div>
      )}
    </Panel>
  );
}

function MacroDrivers() {
  const { news } = useMarket();
  const ctx = news?.context ?? {};
  const rows = [
    { key: "gold", name: "Gold", polarity: 1, v: ctx.gold?.change_24h_percent as number | undefined },
    { key: "dollar", name: "DXY", polarity: -1, v: ctx.dollar?.change_24h_percent as number | undefined },
    { key: "oil", name: "WTI oil", polarity: 1, v: ctx.oil?.change_24h_percent as number | undefined },
    { key: "usdt", name: "USDT mcap", polarity: -1, v: ctx.usdt?.change_24h_percent as number | undefined },
  ];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.v ?? 0)));
  const g = ctx.gold?.change_24h_percent, d = ctx.dollar?.change_24h_percent;
  const link = g == null || d == null ? null : Math.sign(g) === -Math.sign(d) ? "Gold/DXY inverse link holds" : "Gold/DXY inverse link off";
  return (
    <Panel title="Macro drivers · 24h" icon={<Globe2 className="h-3.5 w-3.5 text-amber-300" />}>
      {rows.every((r) => r.v == null) ? <p className="text-[12px] text-slate-500">No data yet.</p> : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.name} className="flex items-center gap-2.5">
              <span className="w-14 text-[11px] text-slate-300">{r.name}</span>
              <div className="flex-1"><DivergingBar value={r.v == null ? null : r.v * r.polarity} max={max} /></div>
              <span className="mono w-14 text-right text-[11px]" style={{ color: leanColor(r.v == null ? null : (r.v * r.polarity) / max) }}>{r.v == null ? "—" : `${r.v > 0 ? "+" : ""}${r.v.toFixed(2)}%`}</span>
            </div>
          ))}
          {link && <p className="pt-1 text-[10px] text-slate-500">{link}</p>}
        </div>
      )}
    </Panel>
  );
}

/** New York clock hours of the sessions, as the Chronos Matrix defines them. */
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
              <span className="mono text-[10px] text-slate-500">{String(s.from % 24).padStart(2, "0")}–{String(s.to % 24).padStart(2, "0")}</span>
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
  const ladder = useLadder();
  const { tab, levels, loading } = useLevels();
  const [openSections, setOpenSections] = useState<{ decision: boolean; structure: boolean; macro: boolean }>(() => {
    try {
      const stored = localStorage.getItem("nexus.assistantSections");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (typeof parsed?.decision === "boolean" && typeof parsed?.structure === "boolean" && typeof parsed?.macro === "boolean") {
          return parsed;
        }
      }
    } catch { /* ignore */ }
    return { decision: true, structure: false, macro: false };
  });

  const toggle = (key: keyof typeof openSections) => setOpenSections((s) => {
    const next = { ...s, [key]: !s[key] };
    try {
      localStorage.setItem("nexus.assistantSections", JSON.stringify(next));
    } catch { /* ignore */ }
    return next;
  });

  return (
    <div className={className}>
      <div className="space-y-3">
        {/* Section 1: Decision & Plan */}
        <div className="space-y-3">
          <SectionToggle title="Decision & plan" count={hideGlobalDecision ? 1 : 2} open={openSections.decision} onToggle={() => toggle("decision")} />
          {openSections.decision && (
            <div className="space-y-4">
              {!hideGlobalDecision && <GlobalDecision />}
              <KeyLevels levels={levels} loading={loading} tab={tab} />
            </div>
          )}
        </div>

        {/* Section 2: Market Structure & Regime */}
        <div className="space-y-3">
          {/* War Room (owner 2026-12-05): sentiment and the session clock moved to the strip above the chart. */}
          <SectionToggle title="Structure & regime" count={2} open={openSections.structure} onToggle={() => toggle("structure")} />
          {openSections.structure && (
            <div className="space-y-4">
              <TrendLadder ladder={ladder} />
              <RegimeCard levels={levels} loading={loading} tab={tab} />
            </div>
          )}
        </div>

        {/* Section 3: Macro Context & Sessions */}
        <div className="space-y-3">
          <SectionToggle title="Macro & consensus" count={2} open={openSections.macro} onToggle={() => toggle("macro")} />
          {openSections.macro && (
            <div className="space-y-4">
              <ConsensusCard ladder={ladder} />
              <MacroDrivers />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
