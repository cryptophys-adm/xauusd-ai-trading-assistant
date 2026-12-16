import { useMemo, type ReactNode } from "react";
import { CandlestickChart } from "lucide-react";
import { Panel, PollError, Skeleton, phaseOf } from "../components/ui";
import IntelChart, { type IntelBar, type IntelMarker } from "../components/IntelChart";
import { pollReadOk } from "../lib/liveTick";
import { DivergingBar, leanColor } from "../components/charts";
import { ShareBar } from "../components/PartShares";
import type { ChartLine } from "../lib/lines-primitive";
import type { ChartZone } from "../lib/zones-primitive";
import type { ChartBox } from "../lib/boxes-primitive";
import { get } from "../lib/api";
import { usePoll, type Poll } from "../lib/usePoll";
import { T } from "../lib/tokens";
import { arr, num, obj, snapToCandle } from "../lib/intel";
import { ago, pct } from "../lib/format";
import { leanLabel } from "../lib/market";
import {
  CHART_TFS, DECISION_PARTS_READ, PART_PAGE, STATUS_WORD, TECHNICAL_ORDER, TF_KEY, decisionPartsOf, harmonicStyle, harmonicsForRef, partRows,
  partsOnTf, patternStyle, patternsForRef, refsOnTf, signed100, stageWord, trendBand, zoneForRef, type PartRow, type WitnessRef, type WitnessTf
} from "../lib/witnessParts";
import { patternDrawing } from "./Patterns";
import { buildHarmonicOverlays } from "./Harmonics";
import { orbBoxes } from "./Orb";
import SwitchCard from "../components/SwitchCard";

// N3b, Technical › Analysis (#/technical-analysis; owner 2026-12-06: "khusus technical analysis berisi chart masing
// masing TF yang memvisualisasikan decision yang dipilih dari masing masing technical panel"; and "pattern semua TF,
// harmonic juga semua TF baik yang masih forming maupun sudah fit"). The Technical witness (SW2) and its parts, then one
// chart per timeframe (15m, 1H, 4H, 1D) drawing what each part read there, joined to the views the Technical pages
// already read: GET /api/decision/parts, /api/chart-patterns, /api/harmonics and /api/orb (no new read, no new chart
// library). Every chart draws its live chart patterns and harmonics, fit solid and forming dashed and labelled; the
// invalidated and expired are not drawn. A part that does not count is drawn dimmed and labelled; a ref the view does
// not carry draws nothing and its legend says so.

export const TECHNICAL_ANALYSIS_READS = {
  parts: DECISION_PARTS_READ.path, patterns: "/api/chart-patterns", harmonics: "/api/harmonics", orb: "/api/orb", decision: "/api/conclusion/global"
} as const;
/** The Key Level Agent's zones as the strategy memo serves them (zones refs are their ids, lib/witnessParts.ts zoneId). */
export const keyZonesOf = (global: unknown): unknown[] => arr(obj(obj(obj(obj(global)?.global)?.strategy)?.key_levels)?.zones);
export type AnalysisViews = { patterns: unknown; harmonics: unknown; orb: unknown; zones?: unknown[] };

const DIM = 0.35;
const sideFill = (lean: number | null | undefined) => (lean == null || Math.abs(lean) < 0.15 ? T.neutralFill : lean > 0 ? T.bullFill : T.bearFill);
const sideText = (lean: number | null | undefined) => (lean == null || Math.abs(lean) < 0.15 ? "neutral" : lean > 0 ? "bullish" : "bearish");

/** Pure: a chart's whole candles, oldest first: the harmonics view's (160 per chart), else the chart patterns view's (60). */
export function analysisBars(harmonics: unknown, patterns: unknown, tf: WitnessTf): IntelBar[] {
  const key = TF_KEY[tf];
  const pick = (v: unknown) => arr(obj(obj(obj(v)?.charts)?.[key])?.ohlcv).filter((b) => num(b?.time) && num(b?.open) && num(b?.high) && num(b?.low) && num(b?.close))
    .map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })).sort((a, b) => a.time - b.time);
  const h = pick(harmonics);
  return h.length ? h : pick(patterns);
}
const INTERVAL_S: Record<WitnessTf, number> = { "1m": 60, "5m": 300, "15m": 900, "1H": 3_600, "4H": 14_400, "1D": 86_400 };

export type LegendRow = { part: PartRow; tfLean: number | null; notes: string[]; missing: number };

/**
 * Pure: what one chart draws and its legend. Chart patterns and harmonics: every live one on the chart (fit solid,
 * forming dashed), the ones the record's refs name drawn first; the rest of the parts from their refs (structure's
 * BOS/CHoCH, AMD's phase, the sweep, the session's opening range) and trend_tf's band. A ref the views do not carry
 * draws nothing and counts as missing in the legend.
 */
export function chartDrawing(rows: PartRow[], tf: WitnessTf, views: AnalysisViews, bars: IntelBar[]): {
  lines: ChartLine[]; zones: ChartZone[]; boxes: ChartBox[]; markers: IntelMarker[]; fit: number[]; legend: LegendRow[];
} {
  const lines: ChartLine[] = [], zones: ChartZone[] = [], boxes: ChartBox[] = [], markers: IntelMarker[] = [], fit: number[] = [];
  const legend: LegendRow[] = [];
  const times = bars.map((b) => b.time), iv = INTERVAL_S[tf];
  const on = partsOnTf(rows, tf);
  const byKey = Object.fromEntries(rows.map((r) => [r.partKey, r]));
  for (const part of on) {
    const refs = refsOnTf(part, tf);
    const notes: string[] = [];
    let missing = 0;
    const dim = !part.counts;
    if (part.partKey === "structure" || part.partKey === "amd" || part.partKey === "liquidity") {
      for (const r of refs) {
        const at = Date.parse(r.bar_time ?? r.sweep_time ?? "") / 1000;
        const t = Number.isFinite(at) ? snapToCandle(at, times, iv) : null;
        if (t == null) { missing++; continue; }
        const lean = num(r.lean) ? r.lean : part.lean;
        markers.push({ time: t, above: (lean ?? 0) < 0, color: dim ? T.offFill : sideFill(lean), shape: part.partKey === "liquidity" ? undefined : "circle" });
        notes.push(part.partKey === "structure" ? `${r.event ?? "event"} at the marked bar` : part.partKey === "amd" ? `${stageWord(r.phase)} phase` : "the sweep at the marked bar");
      }
    }
    if (part.partKey === "trend_tf" && tf !== "15m") {
      const band = trendBand(bars);
      if (band) {
        const color = dim ? T.offFill : sideFill(part.tf_leans?.[tf] ?? part.lean);
        const a = dim ? DIM : 0.8;
        lines.push({ from: band.from as any, p0: band.mean, p1: band.mean, color, alpha: a, width: 1.2, label: `20-bar mean${dim ? ` · ${STATUS_WORD[part.status]}` : ""}`, text: T.fg2, place: "level" });
        lines.push({ from: band.from as any, p0: band.upper, p1: band.upper, color, alpha: a * 0.7, width: 1, dash: [4, 4], label: "+2 ATR", text: T.fg2, place: "level" });
        lines.push({ from: band.from as any, p0: band.lower, p1: band.lower, color, alpha: a * 0.7, width: 1, dash: [4, 4], label: "−2 ATR", text: T.fg2, place: "level" });
        fit.push(band.upper, band.lower);
        notes.push("the 20-bar mean and ±2 ATR band");
      }
    }
    if (part.partKey === "session" && tf === "15m") {
      const b = orbBoxes(views.orb, bars, { show: true, dim, suffix: dim ? ` · ${STATUS_WORD[part.status]}` : "", note: null } as any);
      boxes.push(...b);
      if (refs.length && !b.length) missing += refs.length;
      if (b.length) notes.push("the opening range");
    }
    if (part.partKey === "zones") {
      // The Key Level Agent's zone each ref names (the engine's id of its edges), drawn as a band in its role's colour.
      for (const r of refs) {
        const z = zoneForRef(views.zones, r);
        if (!z) { missing++; continue; }
        const role = r.role ?? z.role ?? "zone";
        const color = dim ? T.offFill : role === "support" ? T.bullFill : role === "resistance" ? T.bearFill : T.neutralFill;
        zones.push({ low: z.low, high: z.high, color, alpha: dim ? 0.08 : 0.16, label: `${role} zone${dim ? ` · ${STATUS_WORD[part.status]}` : ""}${r.excluded_by ? " · voted via Strategy agents" : ""}` } as ChartZone);
        fit.push(z.low, z.high);
        notes.push(`the ${role} zone${r.excluded_by ? ` (voted via ${r.excluded_by})` : ""}`);
      }
    }
    if (part.partKey === "patterns" || part.partKey === "harmonics") {
      for (const r of refs) {
        const found = part.partKey === "patterns" ? patternsForRef(views.patterns, r) : harmonicsForRef(views.harmonics, r);
        if (!found.length) missing++;
      }
    }
    legend.push({ part, tfLean: num(part.tf_leans?.[tf]) ? part.tf_leans![tf]! : null, notes, missing });
  }
  // Every chart: its live chart patterns and harmonics (owner: "pattern semua TF, harmonic juga semua TF").
  const key = TF_KEY[tf];
  const pat = byKey.patterns, harm = byKey.harmonics;
  if (key !== "1" && key !== "5") {
    const live = arr(obj(views.patterns)?.patterns).filter((p) => String(p?.tf) === key && patternStyle(p) !== "none");
    if (live.length) {
      const d = { ...(obj(views.patterns) ?? {}), patterns: live };
      const dr = patternDrawing(d, key as any, bars, null, { show: true, dim: pat ? !pat.counts : false, suffix: "", note: null } as any);
      lines.push(...dr.lines); markers.push(...dr.markers); fit.push(...dr.fit);
    }
  }
  const hs = arr(obj(obj(obj(views.harmonics)?.charts)?.[key])?.patterns).filter((p) => harmonicStyle(p) !== "none");
  for (const p of hs) {
    const forming = harmonicStyle(p) === "forming";
    const o = buildHarmonicOverlays(p, bars, forming || (harm ? !harm.counts : false));
    lines.push(...o.lines); zones.push(...o.zones); markers.push(...o.markers); fit.push(...o.fit);
  }
  return { lines, zones, boxes, markers, fit, legend };
}

/** Pure: the live harmonics on the 1m and 5m charts, for the compact row under the four charts. */
export function fastHarmonics(view: unknown): { tf: "1m" | "5m"; name: string; stage: string; side: string; style: "fit" | "forming" }[] {
  const out: ReturnType<typeof fastHarmonics> = [];
  for (const [key, tf] of [["1", "1m"], ["5", "5m"]] as const) {
    for (const p of arr(obj(obj(obj(view)?.charts)?.[key])?.patterns)) {
      const s = harmonicStyle(p);
      if (s === "none") continue;
      out.push({ tf, name: String(p?.name ?? p?.pattern ?? "harmonic"), stage: stageWord(p?.state), side: p?.direction === 1 ? "bullish" : p?.direction === -1 ? "bearish" : "neutral", style: s });
    }
  }
  return out;
}

// ---------------------------------------------------------------- views

function PartLine({ r }: { r: PartRow }) {
  const page = PART_PAGE[r.partKey];
  return (
    <li className={r.counts ? "" : "opacity-60"} data-part={r.partKey} data-counts={r.counts ? "yes" : "no"}>
      <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3 text-[12px]">
        <span className="truncate font-semibold text-fg">{r.name}</span>
        <DivergingBar value={r.lean} height={6} />
        <span className="mono text-right text-fg" title={leanLabel(r.lean)}>{signed100(r.lean)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[11px] text-fg-2">
        <span className={r.counts ? "" : r.status === "context" ? "text-muted" : "text-late"}>{r.counts ? <>share <span className="mono text-fg">{pct(r.share)}</span></> : STATUS_WORD[r.status]}</span>
        {r.at ? <span>{ago(r.at)}</span> : null}
        <span className="min-w-0">{r.reason}</span>
        {page ? <a href={page.href} className="text-cyan-300 hover:underline">Open {page.label}</a> : null}
      </div>
    </li>
  );
}

/** Pure: the Technical card's total and its parts, null-safe. */
export function TechnicalCardView({ card }: { card: unknown }) {
  const c = obj(card);
  const rows = partRows(c, TECHNICAL_ORDER);
  if (!c || !rows.length) return null;
  const lean = num(c.lean) ? c.lean : null;
  return (
    <Panel title="Technical signal source" icon={<CandlestickChart className="h-3.5 w-3.5 text-cyan-300" />} hint="What the Decision Engine counts from the charts: one signal source, blended from its parts by their weights.">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-technical-card>
        <div>
          <div className="flex items-baseline gap-3">
            <span className="mono text-[30px] font-semibold leading-none text-fg">{signed100(lean)}</span>
            <span className="text-[13px] text-fg-2">{leanLabel(lean)}</span>
          </div>
          <div className="mt-2"><DivergingBar value={lean} height={8} /></div>
          <p className="mt-2.5 text-[12px] text-fg-2">{c.counts ? <>Counts in the weighted vote, weight <span className="mono text-fg">{pct(c.weight)}</span>.</> : <span className="text-late">Not counted in this decision.</span>}</p>
          <div className="mt-4">
            <div className="mb-1.5 text-[11px] font-medium text-muted">Weight split</div>
            <ShareBar items={rows.map((r) => ({ key: r.partKey, name: r.name, share: r.share, lean: r.lean, counts: r.counts }))} />
          </div>
        </div>
        <ul className="space-y-3">{rows.map((r) => <PartLine key={r.partKey} r={r} />)}</ul>
      </div>
    </Panel>
  );
}

function Legend({ rows }: { rows: LegendRow[] }) {
  if (!rows.length) return <p className="mt-2 text-[11px] text-muted">No part reads this timeframe.</p>;
  return (
    <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 text-[11px] text-fg-2 md:grid-cols-2" data-chart-legend>
      {rows.map(({ part, tfLean, notes, missing }) => (
        <li key={part.partKey} className={part.counts ? "" : "opacity-60"} data-legend-part={part.partKey}>
          <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: part.counts ? sideFill(tfLean ?? part.lean) : "transparent", border: part.counts ? undefined : `1px dashed ${T.muted}` }} aria-hidden="true" />
          <span className="font-medium text-fg">{part.name}</span>{" "}
          <span style={{ color: leanColor(tfLean ?? part.lean) }}>{sideText(tfLean ?? part.lean)}</span>
          {tfLean != null ? <> here <span className="mono text-fg">{signed100(tfLean)}</span></> : null}
          {part.counts ? <>, weight <span className="mono text-fg">{pct(part.weight)}</span></> : <span className="text-late">, {STATUS_WORD[part.status]}</span>}
          {notes.length ? <span>: {notes.join("; ")}</span> : null}
          {missing ? <span className="text-late"> ({missing} {missing === 1 ? "object is" : "objects are"} not in the view now: nothing drawn)</span> : null}
          {part.reason ? <div className="pl-3.5 text-muted">{part.reason}</div> : null}
        </li>
      ))}
    </ul>
  );
}

function StyleKey() {
  return (
    <p className="text-[11px] text-fg-2">
      Chart patterns and harmonics on every chart: solid when fit (broken out, or D in the PRZ and after), dashed when forming; invalidated and expired are not drawn. A part that does not count is drawn faded and its legend says why.
    </p>
  );
}

export function TfChartView({ tf, rows, views, poll }: { tf: WitnessTf; rows: PartRow[]; views: AnalysisViews; poll?: Poll }) {
  const bars = useMemo(() => analysisBars(views.harmonics, views.patterns, tf), [views.harmonics, views.patterns, tf]);
  const d = useMemo(() => chartDrawing(rows, tf, views, bars), [rows, tf, views, bars]);
  return (
    <Panel title={`${tf} chart`} className="min-w-0" poll={poll}>
      <div data-tf-chart={tf}>
        <IntelChart bars={bars} zones={d.zones} lines={d.lines} boxes={d.boxes} markers={d.markers} fit={d.fit} label={`${tf} candles with what each technical part read`}
          intervalS={INTERVAL_S[tf]} readOk={pollReadOk(poll)} timeVisible={tf !== "1D"} emptyTitle={`No ${tf} candles yet`} emptyWhen="The Harmonics and Chart Patterns views carry the closed candles." />
        <Legend rows={d.legend} />
      </div>
    </Panel>
  );
}

export function FastHarmonicsRow({ view }: { view: unknown }) {
  const rows = fastHarmonics(view);
  return (
    <Panel title="1m and 5m harmonics">
      {rows.length ? (
        <ul className="flex flex-wrap gap-x-6 gap-y-1.5 text-[12px] text-fg-2" data-fast-harmonics>
          {rows.map((r, i) => (
            <li key={`${r.tf}${r.name}${i}`}><span className="mono text-fg">{r.tf}</span> {r.name} <span className={r.style === "fit" ? "text-fg" : "text-muted"}>{r.stage}</span> <span style={{ color: r.side === "bullish" ? T.bull : r.side === "bearish" ? T.bear : T.neutral }}>{r.side}</span></li>
          ))}
        </ul>
      ) : <p className="text-[12px] text-muted">No live harmonic on the 1m or 5m chart.</p>}
      <a href="/#/harmonics" className="mt-2 inline-block text-[11px] text-cyan-300 hover:underline">Open Harmonics</a>
    </Panel>
  );
}

/** Pure: the whole page over its reads (render check; the page passes its polls). */
export function TechnicalAnalysisView({ parts, patterns, harmonics, orb, decision = null, polls = {} }: { parts: unknown; patterns: unknown; harmonics: unknown; orb: unknown; decision?: unknown; polls?: { parts?: Poll; charts?: Poll } }) {
  const card = decisionPartsOf(parts)?.technical ?? null;
  const rows = partRows(card, TECHNICAL_ORDER);
  const views = useMemo(() => ({ patterns, harmonics, orb, zones: keyZonesOf(decision) }), [patterns, harmonics, orb, decision]);
  let top: ReactNode;
  if (card) top = <TechnicalCardView card={card} />;
  else if (polls.parts && phaseOf(polls.parts) === "loading") top = <Panel title="Technical signal source"><Skeleton rows={3} /></Panel>;
  else top = (
    <Panel title="Technical signal source">
      <p className="text-[12px] text-fg-2">The Technical signal source is not in the decision record yet: it arrives with the engine's SW2. The charts below already show every live chart pattern and harmonic.</p>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-cyan-300">
        <a href="/#/feeds" className="hover:underline">Inspect Data Feeds →</a>
        <a href="/#/status" className="hover:underline">System Health →</a>
      </div>
    </Panel>
  );
  return (
    <div className="flex flex-col gap-4">
      {top}
      <StyleKey />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {CHART_TFS.map((tf) => <TfChartView key={tf} tf={tf} rows={rows} views={views} poll={polls.charts} />)}
      </div>
      <FastHarmonicsRow view={harmonics} />
    </div>
  );
}

export default function TechnicalAnalysis() {
  const parts = usePoll(() => get(TECHNICAL_ANALYSIS_READS.parts), DECISION_PARTS_READ.everyMs);
  const harmonics = usePoll(() => get(TECHNICAL_ANALYSIS_READS.harmonics), 120_000);
  const patterns = usePoll(() => get(TECHNICAL_ANALYSIS_READS.patterns), 120_000);
  const orb = usePoll(() => get(TECHNICAL_ANALYSIS_READS.orb), 120_000);
  const decision = usePoll(() => get(TECHNICAL_ANALYSIS_READS.decision), 60_000);
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <div className="flex flex-col gap-1">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><CandlestickChart className="h-[18px] w-[18px] text-cyan-300" />Technical Analysis</h1>
        <p className="text-[12px] text-fg-2">How the charts vote in the latest decision: the Technical signal source, its parts, and what each part read on each timeframe.</p>
      </div>
      {/* The page's switches (owner 2026-12-11: on its own card; 5 rows, so a card, not a tab): the shared SwitchCard, so the
          same rows, confirm and single write as System › Master Switch. */}
      <SwitchCard page="technical-analysis" id="ta-switches" title="Switches" />
      {phaseOf(harmonics) === "error" && !harmonics.data ? <Panel><PollError poll={harmonics} /></Panel> : null}
      <TechnicalAnalysisView parts={parts.data} patterns={patterns.data} harmonics={harmonics.data} orb={orb.data} decision={decision.data} polls={{ parts, charts: harmonics }} />
    </div>
  );
}
