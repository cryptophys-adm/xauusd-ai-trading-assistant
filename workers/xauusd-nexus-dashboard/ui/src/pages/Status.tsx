import { Activity, Database, Newspaper } from "lucide-react";
import ModelRouterCard from "../components/ModelRouterCard";
import PriorityQueue from "../components/PriorityQueue";
import { Badge, Dot, Hint, Panel, PollError, Skeleton, phaseOf } from "../components/ui";
import { useSystemHealth, marketClosed, type HealthItem } from "../lib/health";
import { overviewBadge } from "../lib/healthBadge";
import { ago } from "../lib/format";
import { WORKERS } from "../lib/names";

const when = (iso?: string | null) => (iso ? `${String(iso).slice(5, 16).replace("T", " ")} UTC` : "—");

/** The rows that come from /api/status (the others from /api/local-lane). */
const STATUS_ROWS = new Set(["ai", "news", "lane"]);

/**
 * Review of #520: two reads, each with its own state. A failed /api/status is its error box above the lane's rows
 * (they no longer vanish), old rows after failed reads are dimmed under the stale tag, and the badge never says
 * nominal while either read failed or is stale (lib/healthBadge.ts).
 */
function Overview() {
  const { items, poll, lanePoll } = useSystemHealth();
  const statusPhase = phaseOf(poll), lanePhase = phaseOf(lanePoll);
  const bad = items.filter((i) => i.tone === "fault").length, warn = items.filter((i) => i.tone === "late").length;
  const badge = overviewBadge({ bad, warn, status: statusPhase, lane: lanePhase });
  const old = (key: string) => (STATUS_ROWS.has(key) ? statusPhase === "stale" : lanePhase === "stale");
  return (
    <Panel title="Workers and lanes" icon={<Activity className="h-3.5 w-3.5 text-cyan-300" />} hint={marketClosed() ? "Market closed (Fri 17:30 – Sun 18:00 New York): grey lanes are idle." : undefined}
      poll={poll} live right={<Badge tone={badge.tone}>{badge.text}</Badge>}>
      {statusPhase === "error" ? <div className="mb-2"><PollError poll={poll} /></div> : null}
      {lanePhase === "error" ? <div className="mb-2"><PollError poll={lanePoll} /></div> : null}
      {!items.length ? (statusPhase === "loading" || lanePhase === "loading" ? <Skeleton rows={3} /> : null) : <HealthTiles items={items} old={old} />}
    </Panel>
  );
}

/** Pure: the lanes' tiles (lib/health.ts healthItems), each dimmed when `old` says it is from the last good read. */
export function HealthTiles({ items, old = () => false }: { items: HealthItem[]; old?: (key: string) => boolean }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((i) => (
        <div key={i.key} className={`glass-inner px-3 py-2 ${old(i.key) ? "opacity-60" : ""}`} title={old(i.key) ? "Stale: from the last good read" : undefined} data-row={i.key}>
          <div className="flex items-center gap-2 text-[12px] text-slate-100"><Dot tone={i.tone} pulse={i.tone === "fault" || i.tone === "late"} />{i.label}</div>
          {i.worker ? <div className="mono text-[10px] text-slate-500">{i.worker}</div> : null}
          <div className="mt-0.5 text-[11px] text-slate-400">{i.detail}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * TV-exit #3: the USDT market cap's 4h series is built from CoinMarketCap's hourly samples (CoinGecko for an hour
 * CoinMarketCap fails; each bar's `src`), appended after TradingView's older 500 bars. /api/local-lane carries no
 * source per series, so its row says CoinMarketCap in words, never TradingView.
 */
export const USDT_SERIES = "CRYPTOCAP:USDT|4h";
export const USDT_SOURCE_HINT = "4h bars built from the hourly CoinMarketCap samples (CoinGecko for an hour CoinMarketCap fails), appended after the older bars kept as history.";
export const US10Y_SERIES = "US10Y|1D";
export const US10Y_SOURCE_HINT = "Daily US 10-year yield from FRED (DGS10) and the US Treasury par curve.";

function PullAdapter() {
  const { lane, lanePoll } = useSystemHealth();
  return <PullAdapterView lane={lane} poll={lanePoll} />;
}

/** Pure and null-safe: the pull adapter panel over one /api/local-lane body. */
export function PullAdapterView({ lane, poll }: { lane: any; poll?: Parameters<typeof Panel>[0]["poll"] }) {
  if (!lane) return null;
  const used = Number(lane.budget?.used) || 0, dailyRaw = Number(lane.budget?.daily);
  const daily = Number.isFinite(dailyRaw) && dailyRaw > 0 ? dailyRaw : null;
  return (
    <Panel title={`Pull adapter · ${WORKERS.pull.name}`} icon={<Database className="h-3.5 w-3.5 text-cyan-300" />} poll={poll} right={<Badge tone={daily != null && used >= 0.9 * daily ? "late" : "ok"}>{daily != null ? `${used}/${daily} calls today` : `${used} calls today`}</Badge>}>
      <div className="mb-2 h-1.5 overflow-hidden rounded-sm bg-white/5"><div className="h-full bg-cyan-400/60" style={{ width: daily != null ? `${Math.min(100, (used / daily) * 100)}%` : "0%" }} /></div>
      <p className="mb-2 text-[11.5px] text-slate-400">
        Last refresh: <b className="text-slate-200">{lane.last_refresh?.status ?? "none"}</b> {ago(lane.last_refresh?.checked_at)}
        {lane.last_publish?.status ? <> · last H1 publish: <b className="text-slate-200">{lane.last_publish.status}</b> {ago(lane.last_publish.published_at)}</> : null}
        {lane.derived_check?.status ? <> · derived check: <b className="text-slate-200">{lane.derived_check.status}</b> ({lane.derived_check.date})</> : null}
      </p>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Series</th><th>Role</th><th>Pull</th><th>Last close</th><th>Bars</th></tr></thead>
          <tbody>
            {(Array.isArray(lane.series) ? lane.series : []).map((s: any, k: number) => (
              <tr key={s?.series ?? k}>
                <td className="mono">{s?.series}</td><td className="text-slate-400">{s?.role}</td>
                <td className="text-slate-400">{s?.series === USDT_SERIES ? <span className="inline-flex items-center gap-1.5">from CoinMarketCap<Hint text={USDT_SOURCE_HINT} /></span> : s?.series === US10Y_SERIES ? <span className="inline-flex items-center gap-1.5">from FRED / Treasury<Hint text={US10Y_SOURCE_HINT} /></span> : s?.derived_from ? `built from ${s?.derived_from}` : s?.cadence_seconds ? `every ${s?.cadence_seconds / 60} min` : "each new bar"}</td>
                <td className="mono">{when(s?.latest_close_time)} <span className="text-slate-500">{ago(s?.latest_close_time)}</span></td>
                <td className="mono">{s?.candle_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/**
 * The news sources (owner 2026-11-14 in shadow; the news since TV-exit #4, 2026-11-28): every hour the publishers'
 * RSS feeds and GDELT are read, and their headlines about gold, oil or the dollar are the hour's news. Measured values
 * only (news worker /health `news_shadow` via /api/status).
 */
export const NEWS_SOURCES_HINT = "Publisher RSS feeds and GDELT, read every hour. Their headlines about gold, oil or the dollar are the hour's news.";

function NewsSources() {
  const { status, poll } = useSystemHealth();
  return <NewsSourcesView shadow={status?.ingestion_worker?.news_shadow ?? null} poll={poll} />;
}

/** Pure and null-safe: the sources panel over news_shadow { last, today }; nothing before the first run. */
export function NewsSourcesView({ shadow, poll }: { shadow: any; poll?: Parameters<typeof Panel>[0]["poll"] }) {
  const last = shadow?.last ?? null, today = shadow?.today ?? null;
  if (!last) return null;
  const sources = Object.entries(last.sources ?? {}) as [string, any][];
  const ok = sources.filter(([, s]) => s?.ok).length;
  return (
    <Panel title="News sources" icon={<Newspaper className="h-3.5 w-3.5 text-cyan-300" />} poll={poll} hint={NEWS_SOURCES_HINT} right={<Badge tone={ok === sources.length ? "ok" : ok ? "late" : "fault"}>{ok} / {sources.length} working</Badge>}>
      <p className="mb-2 text-[11.5px] text-slate-400">
        Last hour ({when(last.at)}): <b className="text-slate-200">{last.shadow_recent ?? "—"}</b> headlines about gold, oil or the dollar
        {today ? <> · today {today.runs ?? "—"} runs, {today.shadow_recent ?? "—"} headlines</> : null}
      </p>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Source</th><th>Status</th><th>Items</th><th>About gold, oil or the dollar</th><th>Last hour</th><th>Today ok / failed / skipped</th></tr></thead>
          <tbody>
            {sources.map(([id, s]) => (
              <tr key={id}>
                <td className="mono">{id}</td>
                <td className={s?.ok ? "text-ok" : s?.skipped ? "text-late" : "text-fault"} title={s?.consecutive_failures ? `${s.consecutive_failures} runs failed in a row` : undefined}>{s?.ok ? "ok" : s?.skipped === "backoff" ? "backing off (asked every 6th hour)" : s?.error === "rate_limited" ? "rate limited (HTTP 429)" : s?.error ?? (s?.status ? `HTTP ${s.status}` : "failed")}</td>
                <td className="mono">{s?.items ?? "—"}</td><td className="mono">{s?.relevant ?? "—"}</td><td className="mono">{s?.last_hour ?? "—"}</td>
                <td className="mono">{today?.sources?.[id] ? `${today.sources[id].ok_runs ?? 0} / ${today.sources[id].failed_runs ?? 0} / ${today.sources[id].skipped_runs ?? 0}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/**
 * System status (owner request 2026-11-08): the Worker status, the Model router (MR1, owner 2026-11-28: GET
 * /api/model-router from CL1 PR2, "no data yet" until the AI Worker serves it), the Priority Queue, the pull adapter,
 * and the sources of the news in detail.
 */
export default function Status() {
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <Overview />
      <ModelRouterCard />
      <PriorityQueue />
      <PullAdapter />
      <NewsSources />
    </div>
  );
}
