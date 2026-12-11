import { useEffect, useState, type MouseEvent } from "react";
import clsx from "clsx";
import { Newspaper } from "lucide-react";
import { Badge, Empty, Panel, PollError, Skeleton, phaseOf } from "../components/ui";
import { Stance } from "../components/Stance";
import { ConclusionHero } from "../components/ThreadsPanel";
import { get } from "../lib/api";
import SwitchCard from "../components/SwitchCard";
import { usePoll } from "../lib/usePoll";
import { ago } from "../lib/format";
import { useSystemHealth } from "../lib/health";
import { BIAS_FILTERS, NEWS_READS, isGeopolitical, NEWS_TABS, SHADOW_STATUS, bySource, filterHeadlines, hasModelOutput, newsHref, newsTabOf, pct, type BiasFilter, type NewsTab } from "../lib/news";
import { NewsSourcesView } from "./Status";

// N2, Fundamental › News (#/news, the doc's section "New page: Fundamental › News"): five tabs over the AI Worker's
// existing news reads (lib/news.ts). The War Room's News tab and System Health's News sources panel moved here.
// Each tab is linkable (#/news/headlines …). The news blackout stays on Economic Calendar. Advisory only.

const unwrap = (b: any) => (b && typeof b === "object" && b.daily ? b.daily : null);

function Move({ x, name }: { x?: { change_24h_percent?: number | null } | null; name: string }) {
  const v = x?.change_24h_percent;
  if (typeof v !== "number") return <span className="mono text-slate-500">{name} —</span>;
  return <span className={clsx("mono", v > 0 ? "text-bull" : v < 0 ? "text-bear" : "text-neutral")}>{name} {v > 0 ? "▲ +" : v < 0 ? "▼ " : "· "}{v}%</span>;
}

/** Pure: Today, over one News Daily (`daily` of /api/news/daily): the day's bias, the summary and reasons, the 24h moves. */
export function NewsTodayView({ d }: { d: any }) {
  if (!d) return <Empty>No news analysis yet.</Empty>;
  const c = d.counts ?? {};
  const ctx = d.context ?? {};
  const geo = Array.isArray(d.items) ? d.items.filter(isGeopolitical).length : 0;
  return (
    <div className="space-y-3" data-news-tab="today">
      <ConclusionHero c={d.tldr} title="Today's news" waiting="No TLDR yet."
        badges={<><Badge tone="slate">updated {ago(d.run_at)}</Badge><Badge tone="ok">{Array.isArray(d.items) ? d.items.length : 0} headlines</Badge>{geo ? <Badge tone="late">{geo} geopolitical</Badge> : null}</>}
        constraint={<><span className="eyebrow">Headlines</span><Stance value="BULLISH" />{c.bullish ?? 0}<Stance value="BEARISH" />{c.bearish ?? 0}<Stance value="NEUTRAL" />{c.neutral ?? 0}</>}
        confirmation={<div className="flex flex-wrap items-center gap-3"><span className="eyebrow">24h</span><Move x={ctx.gold} name="Gold" /><Move x={ctx.dollar} name="DXY" /><Move x={ctx.oil} name="WTI" /><Move x={ctx.usdt} name="USDT mcap" /></div>} />
      <p className="text-[11px] text-muted">A fundamental reading, never an order. Release times and the news blackout are on <a href="/#/calendar" className="text-cyan-300 hover:underline">Economic Calendar</a>.</p>
    </div>
  );
}

/** Pure: Headlines, every headline of the day's window with its gold bias and reason, filterable by bias. */
export function HeadlinesView({ d, filter = "all", onFilter = () => {} }: { d: any; filter?: BiasFilter; onFilter?: (f: BiasFilter) => void }) {
  const all = filterHeadlines(d?.items, "all");
  const list = filterHeadlines(d?.items, filter);
  return (
    <div className="space-y-3" data-news-tab="headlines">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter headlines">
        {BIAS_FILTERS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={filter === k} onClick={() => onFilter(k)}
            className={clsx("min-h-[32px] rounded-md border px-2.5 text-[12px]", filter === k ? "border-cyan-400/40 bg-cyan-400/10 text-white" : "border-white/10 text-fg-2 hover:text-fg")}>
            {label} <span className="mono text-slate-500">{filterHeadlines(d?.items, k).length}</span>
          </button>
        ))}
      </div>
      {!all.length ? <Empty>No headlines in this window.</Empty> : !list.length ? <Empty>{filter === "geopolitics" ? "No geopolitical headline in this window." : "No headline with this bias."}</Empty> : (
        <div className="space-y-1.5">
          {list.map((i: any, k: number) => (
            <div key={k} className="glass-inner px-3 py-2.5">
              <div className="mb-1 flex items-center gap-2 text-[11px] text-muted">{i.bias ? <Stance value={i.bias} /> : <span>untagged</span>}{isGeopolitical(i) ? <Badge tone="late">Geopolitics</Badge> : null}<span>{ago(i.published_at)}</span></div>
              {typeof i.url === "string" && /^https?:\/\//.test(i.url) ? <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-[12.5px] leading-snug text-slate-200 hover:text-cyan-200">{i.title}</a> : <span className="text-[12.5px] leading-snug text-slate-200">{i.title}</span>}
              {i.why ? <p className="mt-1 text-[11.5px] text-fg-2">{i.why}</p> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Pure: Hourly, the hourly ingests (newest first) and, for the open one, its headlines by source and any model output. */
export function HourlyView({ list, open, detail, detailError = null, onOpen = () => {} }: { list: any; open?: string | null; detail?: any; detailError?: string | null; onOpen?: (key: string) => void }) {
  const items: any[] = (Array.isArray(list?.items) ? list.items : []).filter((i: any) => i && typeof i.analysis_key === "string");
  if (!items.length) return <Empty>No hourly news ingest yet.</Empty>;
  return (
    <div className="space-y-2" data-news-tab="hourly">
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Read</th><th>Articles</th><th>Recommendation</th><th>Confidence</th><th /></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.analysis_key} className={open === i.analysis_key ? "bg-cyan-400/5" : undefined}>
                <td className="mono">{typeof i.fetched_at === "string" ? `${i.fetched_at.slice(5, 16).replace("T", " ")} UTC` : "—"}</td>
                <td className="mono">{i.article_count ?? "—"}</td>
                <td>{i.recommendation ?? <span className="text-slate-500">none (ingest only)</span>}</td>
                <td className="mono">{typeof i.confidence === "number" ? pct(i.confidence) : "—"}</td>
                <td><button type="button" onClick={() => onOpen(i.analysis_key)} aria-expanded={open === i.analysis_key} className="text-[12px] text-cyan-300 hover:underline">{open === i.analysis_key ? "Hide" : "Show"}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open ? (detailError ? <p className="text-[12px] text-fault">{detailError}</p> : !detail ? <Skeleton rows={3} /> : (
        <div className="glass-inner space-y-3 px-3 py-3" data-news-detail={open}>
          {hasModelOutput(detail) ? (["analyst", "counselor", "reasoner"] as const).map((r) => detail[`${r}_output`] ? (
            <div key={r}><div className="eyebrow mb-1">{r[0].toUpperCase() + r.slice(1)}{detail[`${r}_model`] ? ` · ${detail[`${r}_model`]}` : ""}</div><p className="whitespace-pre-wrap text-[12px] text-slate-300">{detail[`${r}_output`]}</p></div>
          ) : null) : <p className="text-[11.5px] text-muted">The hourly read stores its headlines only: the Analyst, Counselor and Reasoner no longer write here (the day's reading is News Daily, on Today).</p>}
          {bySource(detail.evidence?.articles).map(([src, arts]) => (
            <div key={src}>
              <div className="eyebrow mb-1">{src} · {arts.length}</div>
              <ul className="space-y-1 text-[12px]">
                {arts.map((a: any, k: number) => <li key={k} className="text-slate-300">{typeof a.url === "string" && /^https?:\/\//.test(a.url) ? <a href={a.url} target="_blank" rel="noopener noreferrer" className="hover:text-cyan-200">{a.title}</a> : a.title} <span className="mono text-[10.5px] text-slate-500">{ago(a.published_at)}</span></li>)}
              </ul>
            </div>
          ))}
        </div>
      )) : null}
    </div>
  );
}

/** Pure: Shadow, the daily comparison of the older TradingView headlines with the free sources (RSS and GDELT). */
export function ShadowView({ s }: { s: any }) {
  const rows: any[] = Array.isArray(s?.rows) ? s.rows.filter((r: any) => r && typeof r === "object") : [];
  const rate = s?.agreement_rate ?? {};
  const bias = (x: any, k: string) => (x?.[k] ? <Stance value={x[k]} /> : <span className="text-slate-500">—</span>);
  return (
    <div className="space-y-3" data-news-tab="shadow">
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <Badge tone="slate">{typeof s?.compared === "number" ? `${s.compared} ${s.compared === 1 ? "day" : "days"} compared` : "not compared yet"}</Badge>
        <span className="text-slate-400">agreement: gold <b className="mono text-slate-200">{pct(rate.gold)}</b> · dollar <b className="mono text-slate-200">{pct(rate.dollar)}</b> · impact <b className="mono text-slate-200">{pct(rate.impact)}</b></span>
      </div>
      {s?.error ? <p className="text-[12px] text-fault">{String(s.error)}</p> : null}
      {!rows.length ? <Empty>No comparison yet.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Day</th><th>Status</th><th>Gold TV / free</th><th>Dollar TV / free</th><th>Impact TV / free</th><th>Catalysts (free)</th></tr></thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={`${r.day}${k}`}>
                  <td className="mono whitespace-nowrap">{r.day ?? "—"}</td>
                  <td className="text-[11.5px]">{SHADOW_STATUS[r.status] ?? r.status ?? "—"}</td>
                  <td>{bias(r.tv, "gold_bias")} / {bias(r.shadow, "gold_bias")}</td>
                  <td>{bias(r.tv, "dollar_bias")} / {bias(r.shadow, "dollar_bias")}</td>
                  <td className="mono text-[11.5px]">{r.tv?.impact ?? "—"} / {r.shadow?.impact ?? "—"}</td>
                  <td className="text-[11.5px] text-slate-400">{Array.isArray(r.shadow?.catalysts) && r.shadow.catalysts.length ? r.shadow.catalysts.join(" · ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Today() {
  const poll = usePoll(() => get(NEWS_READS.daily), 60_000);
  const ph = phaseOf(poll);
  return ph === "error" && !poll.data ? <PollError poll={poll} /> : ph === "loading" ? <Skeleton rows={5} /> : <NewsTodayView d={unwrap(poll.data)} />;
}
function Headlines() {
  const poll = usePoll(() => get(NEWS_READS.daily), 60_000);
  const [f, setF] = useState<BiasFilter>("all");
  const ph = phaseOf(poll);
  return ph === "error" && !poll.data ? <PollError poll={poll} /> : ph === "loading" ? <Skeleton rows={5} /> : <HeadlinesView d={unwrap(poll.data)} filter={f} onFilter={setF} />;
}
function Hourly() {
  const poll = usePoll(() => get(NEWS_READS.hourly), 300_000);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setDetail(null); setErr(null);
    get(NEWS_READS.analysis(open)).then((d) => { if (live) setDetail(d); }, (e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [open]);
  const ph = phaseOf(poll);
  return ph === "error" && !poll.data ? <PollError poll={poll} /> : ph === "loading" ? <Skeleton rows={5} /> : <HourlyView list={poll.data} open={open} detail={detail} detailError={err} onOpen={(k) => setOpen((o) => (o === k ? null : k))} />;
}
function Shadow() {
  const poll = usePoll(() => get(NEWS_READS.shadow), 600_000);
  const ph = phaseOf(poll);
  return ph === "error" && !poll.data ? <PollError poll={poll} /> : ph === "loading" ? <Skeleton rows={4} /> : <ShadowView s={poll.data} />;
}
function Sources() {
  const { status, poll } = useSystemHealth();
  const shadow = status?.ingestion_worker?.news_shadow ?? null;
  return shadow?.last ? <NewsSourcesView shadow={shadow} poll={poll} /> : phaseOf(poll) === "loading" ? <Skeleton rows={4} /> : <Empty>No source run recorded yet.</Empty>;
}

const BODY: Record<NewsTab, () => JSX.Element> = { today: Today, headlines: Headlines, hourly: Hourly, shadow: Shadow, sources: Sources };

/** Pure: the tab bar (each tab a link, #/news/<tab>). */
export function NewsTabs({ tab, onPick }: { tab: NewsTab; onPick?: (e: MouseEvent<HTMLAnchorElement>, t: NewsTab) => void }) {
  return (
    <nav aria-label="News" className="flex gap-1 overflow-x-auto border-b border-white/10">
      {NEWS_TABS.map(([k, label]) => (
        <a key={k} href={newsHref(k)} onClick={onPick ? (e) => onPick(e, k) : undefined} aria-current={tab === k ? "page" : undefined}
          className={clsx("whitespace-nowrap border-b-2 px-3 py-2.5 text-[12.5px] font-semibold", tab === k ? "border-cyan-400 text-white" : "border-transparent text-fg-2 hover:text-fg")}>{label}</a>
      ))}
    </nav>
  );
}

export default function News() {
  const [tab, setTab] = useState<NewsTab>(() => newsTabOf(typeof window === "undefined" ? "" : window.location.hash));
  useEffect(() => {
    const on = () => setTab(newsTabOf(window.location.hash));
    window.addEventListener("hashchange", on);
    window.addEventListener("popstate", on);
    return () => { window.removeEventListener("hashchange", on); window.removeEventListener("popstate", on); };
  }, []);
  const pick = (e: MouseEvent<HTMLAnchorElement>, t: NewsTab) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    window.history.pushState(null, "", newsHref(t));
    setTab(t);
  };
  const Body = BODY[tab];
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-3 px-3 py-3 sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><Newspaper className="h-[18px] w-[18px] text-cyan-300" aria-hidden="true" />News</h1>
        <span className="text-[11px] text-muted">Fundamental · News Daily, hourly reads and sources · advisory</span>
      </div>
      {/* The page's switch card under the heading, above the tabs: one card for every tab, not remounted by a tab change. */}
      <SwitchCard page="news" id="news-switches" title="Switches" />
      <NewsTabs tab={tab} onPick={pick} />
      <Panel><Body key={tab} /></Panel>
    </div>
  );
}
