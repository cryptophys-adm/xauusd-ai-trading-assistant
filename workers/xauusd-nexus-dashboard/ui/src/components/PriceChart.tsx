import { useEffect, useRef, useState } from "react";
import { createChart, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi, type TickMarkType, type Time, type UTCTimestamp } from "lightweight-charts";
import { CandlestickChart, Link2, Unlink2 } from "lucide-react";
import clsx from "clsx";
import { ChartCredit, Panel } from "./ui";
import { CHART_READ, get } from "../lib/api";
import { GLOBAL_PATH, useMarket } from "../lib/market";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { useTab } from "../lib/tab";
import { LAST_BAR_ANCHOR, anchoredRange } from "../lib/chartViewport";
import { ZonesPrimitive, type ChartZone } from "../lib/zones-primitive";
import { LinesPrimitive } from "../lib/lines-primitive";
import { SMC_READS, intelGet } from "../lib/intel";
import { warRoomStructure } from "../lib/smc";
import { usePoll } from "../lib/usePoll";
import { keepAhead, tickBars, useLiveTick, type TickBar } from "../lib/liveTick";
import { bandSeries, type Bar } from "../lib/indicators";
import { CHART_FEED_LABEL, chartFeedCaption } from "../lib/chartFeed";
import { CANDLE, KWW, T, rgba, tagText, volumeColor } from "../lib/tokens";
import { bandSource, chartPlan, chartPlans, clearDecision, gmt7ClockOf, gmt7Crosshair, gmt7Tick, zoneText } from "../lib/entryZone";

const ZONE_COLOR: Record<string, string> = { support: T.bullFill, resistance: T.bearFill, "at price": T.okFill };
const ZONE_ALPHA: Record<string, number> = { strong: 0.16, medium: 0.1, weak: 0.06 };
/** The progressive stop (SL+): no direction and not the KWW yellow, so its own sky blue (its colour before 2026-11-22). */
const SL_PLUS = "#38bdf8";
/** A stale plan line's colour strength (re-review of #520): dimmed, its axis tag kept readable. */
const STALE_LINE_ALPHA = 0.45;
const fmt = (z: any) => (z.low === z.high ? z.low.toFixed(2) : `${z.low.toFixed(2)}–${z.high.toFixed(2)}`);

const TFS = [["M5", "5m"], ["M15", "15m"], ["H1", "1H"], ["H4", "4H"], ["D1", "1D"]] as const;
/** The HUD snapshot whose chart plane serves each chart (no 5m snapshot: the 5m chart reads the 15m plane). */
/** Each timeframe's bar interval (s), for the live forming bar (lib/liveTick.ts). */
const TF_INTERVAL_S: Record<string, number> = { M5: 300, M15: 900, H1: 3_600, H4: 14_400, D1: 86_400 };
/** The candle read is every 60 s while the tab is visible: older than two of them, no forming bar. */
const CANDLE_READ_STALE_MS = 120_000;
const PLANE_TF: Record<string, string> = { M5: "15", M15: "15", H1: "60", H4: "240", D1: "1D" };
const PLANE_LABEL: Record<string, string> = { "15": "15m", "60": "1H", "240": "4H", "1D": "D1" };
/** The strategy states in which the Fibonacci layer shows by itself (owner decision 2026-11-08). */
const SETUP_STATES = new Set(["SETUP_FORMING", "SETUP_READY", "TRIGGERED", "LOW_REWARD", "LOW_CONFIDENCE"]);

type Layers = { bands: boolean; volume: boolean; vwap: boolean; liquidity: boolean; session: boolean; structure: boolean; fib: "auto" | "on" | "off" };
/**
 * Defaults (owner decision 2026-11-08): zones and plan, KWW band, EMA 114 and the session volume profile; Fibonacci on a
 * setup. Structure (owner 2026-12-13) is off by default, like Liquidity and Session.
 */
const DEFAULT_LAYERS: Layers = { bands: true, volume: true, vwap: false, liquidity: false, session: false, structure: false, fib: "auto" };
const readLayers = (): Layers => { try { return { ...DEFAULT_LAYERS, ...JSON.parse(localStorage.getItem("nexus.chartLayers") || "{}") }; } catch { return DEFAULT_LAYERS; } };

type LineKey = "kwwMean" | "kwwUp1" | "kwwDn1" | "kwwUp1618" | "kwwDn1618" | "ema114" | "vwap";
const LINE_STYLE: Record<LineKey, { color: string; width: 1 | 2; style: LineStyle; title: string }> = {
  kwwMean: { color: KWW.mean, width: 2, style: LineStyle.Solid, title: "KWW" },
  kwwUp1: { color: KWW.band, width: 1, style: LineStyle.Solid, title: "" },
  kwwDn1: { color: KWW.band, width: 1, style: LineStyle.Solid, title: "" },
  // The ±1.618σ edges are the KWW band's, not a direction (2026-11-22): its hue, dotted.
  kwwUp1618: { color: KWW.edge, width: 2, style: LineStyle.Dotted, title: "+1.618σ" },
  kwwDn1618: { color: KWW.edge, width: 2, style: LineStyle.Dotted, title: "−1.618σ" },
  ema114: { color: "rgba(255,152,0,0.95)", width: 2, style: LineStyle.Solid, title: "EMA 114" },
  vwap: { color: "rgba(34,211,238,0.9)", width: 1, style: LineStyle.Solid, title: "VWAP" }
};

/**
 * XAUUSD closed bars of the broker feed (MT5, FEED_PRIMARY mt5) from the pull adapter (MarketDataReader RPC): never a
 * forming bar; older bars retained from before the TV exit are counted in the caption (lib/chartFeed.ts).
 * Over them: the Key Level Agent's candidate zones as bands behind the candles and the strategy
 * plan's entry, stop and targets as price lines ("Zones", owner request 2026-11-06), and the GMI
 * chart layers (owner decision 2026-11-08): Bands (Z-KWW and EMA 114), Volume (the session POC,
 * VAH and VAL), Fib (the OTE band and the extensions; by itself while a setup forms), VWAP,
 * Liquidity (whale zones, FVG targets, QM and RBS/SBR) and Session (the true opens), and Structure (owner 2026-12-13:
 * the Market structure page's BOS / CHoCH breaks, order blocks, breakers and FVGs of the chart's own timeframe, from
 * GET /api/smc-structure). The moving
 * lines are computed from these bars; the levels come from the HUD snapshot's chart plane.
 */
export default function PriceChart() {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volume = useRef<ISeriesApi<"Histogram"> | null>(null);
  const lines = useRef<Partial<Record<LineKey, ISeriesApi<"Line">>>>({});
  const { tab } = useTab();
  const [syncWithRoom, setSyncWithRoom] = useState<boolean>(() => { try { return localStorage.getItem("nexus.chartSync") !== "off"; } catch { return true; } });
  const [tf, setTf] = useState<string>(() => { try { return localStorage.getItem("nexus.chartTf") || "H1"; } catch { return "H1"; } });
  const zonesRef = useRef<ZonesPrimitive | null>(null);
  // EZ1: the decision's entry zone (feed scale) as its own band, its label next to it above the candles.
  const entryRef = useRef<ZonesPrimitive | null>(null);
  const layerZonesRef = useRef<ZonesPrimitive | null>(null);
  // Structure (owner 2026-12-13): the BOS / CHoCH lines, pivot to break, on their own lines primitive, and the order
  // block, breaker and FVG boxes from their own bar on their own zones primitive (labels at the box, as the Market
  // structure page places them).
  const structureZonesRef = useRef<ZonesPrimitive | null>(null);
  const structureRef = useRef<LinesPrimitive | null>(null);
  const planLines = useRef<IPriceLine[]>([]);
  const layerLines = useRef<IPriceLine[]>([]);
  const lastLine = useRef<IPriceLine | null>(null);
  const [bars, setBars] = useState<Bar[]>([]);
  // Live tick (owner 2026-12-13, lib/liveTick.ts): the read's closed bars, the provisional bars after them, the last
  // good candle read (localNow; null after a failed one) and the interval, for the tick listener (outside render).
  const closedRef = useRef<Bar[]>([]);
  const provRef = useRef<TickBar[]>([]);
  const readOkAt = useRef<number | null>(null);
  const ivRef = useRef(TF_INTERVAL_S.H1);
  const [plane, setPlane] = useState<any>(null);
  const [showZones, setShowZones] = useState<boolean>(() => { try { return localStorage.getItem("nexus.chartZones") !== "off"; } catch { return true; } });
  const [showPlan, setShowPlan] = useState<boolean>(() => { try { return localStorage.getItem("nexus.chartPlan") !== "off"; } catch { return true; } });
  const [layers, setLayers] = useState<Layers>(readLayers);
  const { global: g, engine, setups, pollOf } = useMarket();
  // Re-review of #520: the plan lines and zones come from the kept decision, which can be old. While its read is stale
  // they are dimmed and each title says so ("Entry · stale 1h"); past PLAN_HIDE_MS they are dropped, with a note, so
  // the chart never shows an old plan at full strength when the decision card is collapsed or below it.
  const decisionPoll = pollOf(GLOBAL_PATH);
  // Third review: the decision's age is local (lastOk on the steady clock, localNow), so a backward wall-clock step
  // never holds an old plan at full strength. Fourth review: a hub replay's plan is aged by its server-aged time
  // (replayAt), hidden while of unknown age; fifth review: dimmed while checking (the first read in flight).
  const planFacts = { hasData: decisionPoll.data != null, error: decisionPoll.error, lastOk: decisionPoll.lastOk, replayed: decisionPoll.replayed, replayAt: decisionPoll.replayAt, checking: decisionPoll.checking, intervalMs: decisionPoll.intervalMs };
  const mark = planMark(planFacts, localNow());
  // Fifth review: the mark follows the decision card's 1 s clock (PLAN_TICK_MS), so after a wake or a forward step the
  // plan dims within a second of the card's stale tag; the chart renders only when the mark changes (markKey).
  // Structure (owner 2026-12-13): the Market structure page's own read (SMC_READS, 120 s; GET only), aged as the plan is:
  // dimmed while stale, dropped past PLAN_HIDE_MS.
  const smcPoll = usePoll(() => intelGet(SMC_READS, "smc"), SMC_READS.smc.everyMs);
  const smcFacts = { hasData: smcPoll.data != null, error: smcPoll.error, lastOk: smcPoll.lastOk, intervalMs: smcPoll.intervalMs };
  const smcMark = planMark(smcFacts, localNow());
  const markNow = useRef({ facts: planFacts, key: markKey(mark), smcFacts, smcKey: markKey(smcMark) });
  markNow.current = { facts: planFacts, key: markKey(mark), smcFacts, smcKey: markKey(smcMark) };
  const [, setClock] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => { if (markKey(planMark(markNow.current.facts, localNow())) !== markNow.current.key || markKey(planMark(markNow.current.smcFacts, localNow())) !== markNow.current.smcKey) setClock((n) => n + 1); }, PLAN_TICK_MS);
    return () => window.clearInterval(t);
  }, []);
  const [head, setHead] = useState<{ last?: number; change?: number; pct?: number; basis?: string; closed?: string; error?: string }>({});
  const [liveTick, setLiveTick] = useState<{ price: number; atMs: number } | null>(null);
  const liveHeadAtRef = useRef(0);

  // Synchronize chart timeframe with active War Room tab unless unlinked by user.
  useEffect(() => {
    if (!syncWithRoom) return;
    const targetTf = tab === "NEWS" ? "H1" : tab;
    setTf(targetTf);
  }, [tab, syncWithRoom]);

  const handleSelectTf = (key: string) => {
    setTf(key);
    try { localStorage.setItem("nexus.chartTf", key); } catch { /* per-viewer convenience */ }
    const targetTf = tab === "NEWS" ? "H1" : tab;
    if (key !== targetTf && syncWithRoom) {
      setSyncWithRoom(false);
      try { localStorage.setItem("nexus.chartSync", "off"); } catch { /* per-viewer convenience */ }
    }
  };

  const toggleSync = () => {
    setSyncWithRoom((prev) => {
      const next = !prev;
      try { localStorage.setItem("nexus.chartSync", next ? "on" : "off"); } catch { /* per-viewer convenience */ }
      if (next) {
        const targetTf = tab === "NEWS" ? "H1" : tab;
        setTf(targetTf);
      }
      return next;
    });
  };

  const applyPreset = (name: "clean" | "standard" | "full") => {
    if (name === "clean") {
      setShowZones(false);
      setShowPlan(true);
      const next: Layers = { bands: false, volume: false, vwap: false, liquidity: false, session: false, structure: false, fib: "off" };
      setLayers(next);
      try {
        localStorage.setItem("nexus.chartZones", "off");
        localStorage.setItem("nexus.chartPlan", "on");
        localStorage.setItem("nexus.chartLayers", JSON.stringify(next));
      } catch { /* ignore */ }
    } else if (name === "standard") {
      setShowZones(true);
      setShowPlan(true);
      const next: Layers = { bands: true, volume: true, vwap: false, liquidity: false, session: false, structure: false, fib: "auto" };
      setLayers(next);
      try {
        localStorage.setItem("nexus.chartZones", "on");
        localStorage.setItem("nexus.chartPlan", "on");
        localStorage.setItem("nexus.chartLayers", JSON.stringify(next));
      } catch { /* ignore */ }
    } else if (name === "full") {
      setShowZones(true);
      setShowPlan(true);
      const next: Layers = { bands: true, volume: true, vwap: true, liquidity: true, session: true, structure: true, fib: "on" };
      setLayers(next);
      try {
        localStorage.setItem("nexus.chartZones", "on");
        localStorage.setItem("nexus.chartPlan", "on");
        localStorage.setItem("nexus.chartLayers", JSON.stringify(next));
      } catch { /* ignore */ }
    }
  };

  const setLayer = <K extends keyof Layers>(k: K, v: Layers[K]) => setLayers((cur) => {
    const next = { ...cur, [k]: v };
    try { localStorage.setItem("nexus.chartLayers", JSON.stringify(next)); } catch { /* per-viewer convenience only */ }
    return next;
  });

  useEffect(() => {
    if (!el.current) return;
    const c = createChart(el.current, {
      autoSize: true,
      // No library logo (its <style> is blocked by the CSP): the footer's "Charts by TradingView" link is the attribution.
      layout: { background: { color: "transparent" }, textColor: T.fg2, fontFamily: "ui-monospace, JetBrains Mono, monospace", attributionLogo: false },
      grid: { vertLines: { color: "rgba(255,255,255,0.04)" }, horzLines: { color: "rgba(255,255,255,0.04)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.08)" },
      timeScale: {
        borderColor: "rgba(255,255,255,0.08)",
        timeVisible: true,
        secondsVisible: false,
        barSpacing: 8,
        minBarSpacing: 3,
        rightOffset: 5,
        tickMarkFormatter: (t: Time, type: TickMarkType) => gmt7Tick(t, type),
      },
      crosshair: { mode: 0 },
      // The time axis in the owner's GMT+7 (the EZ1 mockup): "Thu 19" at midnight, else "08:00"; the crosshair too.
      localization: { timeFormatter: (t: Time) => gmt7Crosshair(t) },
    });
    // The last price is our own price line (in the load below), so its axis tag carries dark text on the green and red
    // fills: the library's own tag is white there (2.3 to 1 on the bull fill).
    candles.current = c.addCandlestickSeries({
      ...CANDLE,
      lastValueVisible: false, priceLineVisible: false,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });
    zonesRef.current = new ZonesPrimitive("anchored");
    candles.current.attachPrimitive(zonesRef.current);
    entryRef.current = new ZonesPrimitive("anchored");
    candles.current.attachPrimitive(entryRef.current);
    layerZonesRef.current = new ZonesPrimitive("anchored");
    candles.current.attachPrimitive(layerZonesRef.current);
    structureZonesRef.current = new ZonesPrimitive("anchored");
    candles.current.attachPrimitive(structureZonesRef.current);
    structureRef.current = new LinesPrimitive((x: number) => x.toFixed(2));
    candles.current.attachPrimitive(structureRef.current);
    for (const [key, s] of Object.entries(LINE_STYLE) as [LineKey, (typeof LINE_STYLE)[LineKey]][]) {
      lines.current[key] = c.addLineSeries({
        color: s.color,
        lineWidth: s.width,
        lineStyle: s.style,
        title: s.title,
        priceLineVisible: false,
        lastValueVisible: Boolean(s.title),
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null
      });
    }
    volume.current = c.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol" });
    c.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.current = c;
    return () => { c.remove(); chart.current = null; zonesRef.current = null; entryRef.current = null; layerZonesRef.current = null; structureZonesRef.current = null; structureRef.current = null; planLines.current = []; layerLines.current = []; lastLine.current = null; lines.current = {}; };
  }, []);

  // The zones and the plan follow the Global Conclusion (refreshed every 60 s).
  const strategy = g?.strategy ?? null;
  useEffect(() => {
    const series = candles.current;
    if (!series) return;
    const candidates: any[] = showZones && mark.show ? strategy?.key_levels?.candidates ?? [] : [];
    const zones: ChartZone[] = candidates.map((z) => ({
      low: z.low, high: z.high, color: ZONE_COLOR[z.role] ?? T.muted, alpha: (ZONE_ALPHA[z.strength] ?? 0.08) * (mark.dim ? 0.5 : 1),
      label: `${fmt(z)} · ${z.strength} · ${z.sources} families${mark.suffix}`
    }));
    zonesRef.current?.setZones(zones);
    for (const l of planLines.current) series.removePriceLine(l);
    planLines.current = [];
    // No setup on chart unless decision is explicitly clear (Owner directive 2026-11-11)
    // The lines follow the Entry band's source (the engine's trade when the engine is on, else the strategy plan).
    // EP3: a live setup's locked levels (the Decision card's), the latest decision's entry beside them when it differs.
    const plans = showPlan && mark.show ? chartPlans(strategy, engine, setups) : { primary: null, latest: null };
    const p = plans.primary;
    if (p) {
      // Stale: the line dimmed and its title marked; the axis tag keeps its fill so the price stays readable.
      const line = (price: number | null | undefined, title: string, color: string, style: LineStyle) => {
        if (typeof price === "number") planLines.current.push(series.createPriceLine({ price, title: title + mark.suffix, color: mark.dim ? rgba(color, STALE_LINE_ALPHA) : color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, axisLabelColor: color, axisLabelTextColor: tagText(color) }));
      };
      const setupAt = p.source === "setup" ? ` · setup ${String(p.opened_at ?? "").slice(11, 16)}` : "";
      line(p.entry, (p.at_level ? "Entry" : "Entry (pullback)") + setupAt, T.okFill, LineStyle.Solid);
      line(p.stop, "Stop", T.bearFill, LineStyle.Dashed);
      if (p.progressive_stop != null) {
        line(p.progressive_stop, "SL+", SL_PLUS, LineStyle.Dashed);
      }
      line(p.tp1, `TP1 ${p.rrr?.tp1 ?? ""}R`, T.bullFill, LineStyle.Dashed);
      line(p.tp2, `TP2 ${p.rrr?.tp2 ?? ""}R`, T.bullFill, LineStyle.Dotted);
      if (plans.latest) line(plans.latest.entry, `Latest decision entry${engine?.bar_close ? ` ${String(engine.bar_close).slice(11, 16)}` : ""}`, rgba(T.okFill, STALE_LINE_ALPHA), LineStyle.Dotted);
    }
  }, [strategy, engine, setups, showZones, showPlan, mark.show, mark.dim, mark.suffix]);

  // EZ1 (the reviewer's ruling 1): the Entry band from the engine's trade when the engine is on, else the strategy plan,
  // so the chart and the Decision card show the same zone (feed scale); shown with the plan lines, dimmed with them while
  // the decision is stale, dropped with them past the threshold.
  useEffect(() => {
    const clear = clearDecision(strategy, engine);
    // EP3: the live setup's own zone while one is drawn, else the decision's (bandSource).
    const sp = clear ? chartPlans(strategy, engine, setups).primary : null;
    const ez = showPlan && clear && mark.show ? (sp?.source === "setup" ? sp.zone : bandSource({ engine, strategy }).zone) : null;
    const narrow = (el.current?.clientWidth ?? 1000) < 480;
    entryRef.current?.setZones(ez ? [{ low: ez.low, high: ez.high, color: T.okFill, alpha: mark.dim ? 0.08 : 0.16, text: mark.dim ? rgba(T.ok, 0.6) : T.ok, label: narrow ? "Entry zone · feed" : `Entry zone ${zoneText(ez)} · feed scale` }] : []);
  }, [strategy, engine, setups, showPlan, mark.show, mark.dim]);

  /** The last-price line at the newest bar on the chart (closed or provisional): dashed in its colour, dark axis text. */
  const headLine = (series: ISeriesApi<"Candlestick">, b: { open: number; close: number }) => {
    const color = b.close >= b.open ? T.bullFill : T.bearFill;
    if (lastLine.current) lastLine.current.applyOptions({ price: b.close, color, axisLabelTextColor: tagText(color) });
    else lastLine.current = series.createPriceLine({ price: b.close, title: "", color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, axisLabelTextColor: tagText(color) });
  };

  useEffect(() => {
    let fit = true;
    provRef.current = [];
    readOkAt.current = null;
    setLiveTick(null);
    ivRef.current = TF_INTERVAL_S[tf] ?? 0;
    const load = async () => {
      try {
        const d = await get<{ candles: Bar[]; timeframe: string; basis: string; sources?: { mt5?: number; tradingview?: number }; latest_close_time: string }>(`/api/ohlcv?timeframe=${tf}&limit=400`, CHART_READ);
        const cs = d.candles || [];
        candles.current?.setData(cs.map((x) => ({ time: x.time as UTCTimestamp, open: x.open, high: x.high, low: x.low, close: x.close })));
        volume.current?.setData(cs.filter((x) => x.volume != null).map((x) => ({ time: x.time as UTCTimestamp, value: x.volume as number, color: volumeColor(x.close >= x.open) })));
        setBars(cs);
        closedRef.current = cs;
        readOkAt.current = localNow();
        if (fit && cs.length > 0) {
          // The newest bar at 61.8% of the width (lib/chartViewport.ts), the bars as wide as before (75 bars and a
          // 5-bar margin across the plot), so 61.8% of those 80 slots sit left of the anchor.
          const r = anchoredRange(cs.length, 80 * LAST_BAR_ANCHOR, el.current?.clientWidth ?? 1000);
          if (r) chart.current?.timeScale().setVisibleLogicalRange(r);
        }
        fit = false;
        const last = cs.at(-1), prev = cs.at(-2);
        const series = candles.current;
        if (series && lastLine.current) { series.removePriceLine(lastLine.current); lastLine.current = null; }
        // The provisional bars still ahead of the new closed bars stay on top of them; the rest the read replaced.
        provRef.current = keepAhead(provRef.current, last, ivRef.current);
        if (series) for (const f of provRef.current) series.update({ time: f.time as UTCTimestamp, open: f.open, high: f.high, low: f.low, close: f.close });
        const headBar = provRef.current.at(-1) ?? last;
        if (series && headBar) headLine(series, headBar);
        setHead({ last: last?.close, change: last && prev ? last.close - prev.close : undefined, pct: last && prev ? ((last.close - prev.close) / prev.close) * 100 : undefined, basis: chartFeedCaption(d), closed: d.latest_close_time });
      } catch (e) { readOkAt.current = null; setHead({ error: e instanceof Error ? e.message : String(e) }); }
    };
    void load();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => window.clearInterval(t);
  }, [tf]);

  // Live tick (lib/liveTick.ts): each feed tick moves the newest provisional bar on the last closed bar's grid
  // (series.update: no zoom reset, no overlay, no fit, no read) and the last-price line with it; a tick that draws
  // none (stale, too far ahead, the candle read failed or older than CANDLE_READ_STALE_MS) takes the provisional
  // bars off, back to the read's closed bars, the view kept.
  const live = useLiveTick((t) => {
    const s = candles.current, cs = closedRef.current, last = cs.at(-1);
    if (!s || !last) return false;
    const ok = readOkAt.current != null && localNow() - readOkAt.current <= CANDLE_READ_STALE_MS;
    const next = t && ok ? tickBars(provRef.current, last, t, ivRef.current) : [];
    if (next === null) return provRef.current.length > 0;
    if (!next.length) {
      if (provRef.current.length) {
        provRef.current = [];
        const r = chart.current?.timeScale().getVisibleLogicalRange();
        s.setData(cs.map((x) => ({ time: x.time as UTCTimestamp, open: x.open, high: x.high, low: x.low, close: x.close })));
        if (r) chart.current?.timeScale().setVisibleLogicalRange(r);
        headLine(s, last);
      }
      setLiveTick(null);
      return false;
    }
    provRef.current = next;
    const f = next[next.length - 1];
    s.update({ time: f.time as UTCTimestamp, open: f.open, high: f.high, low: f.low, close: f.close });
    headLine(s, f);
    const nowMs = localNow();
    if (nowMs - liveHeadAtRef.current >= 1000) {
      liveHeadAtRef.current = nowMs;
      setLiveTick({ price: f.close, atMs: t?.at_ms ?? nowMs });
    }
    return true;
  });

  // The chart plane of the chart's HUD snapshot (the levels GMI draws), refreshed every minute.
  const planeTf = PLANE_TF[tf] ?? "60";
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const d = await get<{ levels?: { chart_plane?: any } }>(`/api/hud/levels?tf=${planeTf}`, CHART_READ);
        if (alive) setPlane(d.levels?.chart_plane ?? null);
      } catch { if (alive) setPlane(null); }
    };
    void load();
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [planeTf]);

  // The moving lines: Z-KWW, EMA 114 and VWAP from the chart's own bars.
  const vwapAllowed = tf === "M5" || tf === "M15" || tf === "H1";
  useEffect(() => {
    const s = bandSeries(bars);
    const show: Record<LineKey, boolean> = {
      kwwMean: layers.bands, kwwUp1: layers.bands, kwwDn1: layers.bands, kwwUp1618: layers.bands, kwwDn1618: layers.bands,
      ema114: layers.bands, vwap: layers.vwap && vwapAllowed
    };
    for (const key of Object.keys(LINE_STYLE) as LineKey[]) {
      lines.current[key]?.setData(show[key] ? s[key].map((p) => ({ time: p.time as UTCTimestamp, value: p.value })) : []);
    }
  }, [bars, layers.bands, layers.vwap, vwapAllowed]);

  // The plane's levels: Volume, Fib, Liquidity and Session.
  const fibShown = layers.fib === "on" || (layers.fib === "auto" && SETUP_STATES.has(String(strategy?.state ?? "")));
  useEffect(() => {
    const series = candles.current;
    if (!series) return;
    for (const l of layerLines.current) series.removePriceLine(l);
    layerLines.current = [];
    const zones: ChartZone[] = [];
    // Each level is named on the price axis; the FVG targets (up to six) stay unlabelled to keep the axis readable.
    const line = (price: unknown, title: string, color: string, style = LineStyle.Dashed, axis = true) => {
      if (typeof price === "number" && Number.isFinite(price)) layerLines.current.push(series.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: style, axisLabelVisible: axis, axisLabelTextColor: tagText(color) }));
    };
    const p = plane;
    if (p) {
      if (layers.volume) {
        const vp = p.session?.profile?.current;
        line(vp?.poc, "POC", "#e879f9", LineStyle.Solid);
        line(vp?.vah, "VAH", "#c084fc", LineStyle.Dashed);
        line(vp?.val, "VAL", "#c084fc", LineStyle.Dashed);
      }
      if (fibShown && p.projection?.fib?.levels) {
        const f = p.projection.fib.levels;
        if (typeof f["0.618"] === "number" && typeof f["0.786"] === "number") {
          zones.push({ low: Math.min(f["0.618"], f["0.786"]), high: Math.max(f["0.618"], f["0.786"]), color: "#38bdf8", alpha: 0.1, label: `Fib OTE 0.618–0.786 (${PLANE_LABEL[planeTf]} ${p.projection.fib.direction} leg)` });
        }
        line(f["0.5"], "Fib 0.5", "#4ade80", LineStyle.Dotted);
        line(f["1.272"], "Fib 1.272", "#81c784", LineStyle.Dotted);
        line(f["1.618"], "Fib 1.618", "#2962ff", LineStyle.Dotted);
      }
      if (layers.liquidity) {
        const liq = p.liquidity || {};
        for (const z of (liq.whale_zones || []).slice(0, 4)) {
          zones.push({ low: z.bottom, high: z.top, color: z.role === "support" ? T.okFill : T.bearFill, alpha: z.state === "active" ? 0.14 : 0.07, label: z.state === "active" ? `whale ${z.role}` : `mitigation block (${z.role})` });
        }
        for (const f of (liq.fvg?.bull || []).slice(0, 3)) line(f.price, "", T.bullFill, LineStyle.Dotted, false);
        for (const f of (liq.fvg?.bear || []).slice(0, 3)) line(f.price, "", T.bearFill, LineStyle.Dotted, false);
        line(liq.gabfx?.qm_buy, "QM buy", "#22d3ee");
        line(liq.gabfx?.qm_sell, "QM sell", "#e879f9");
        line(liq.gabfx?.rbs, "RBS", "#22d3ee", LineStyle.Solid);
        line(liq.gabfx?.sbr, "SBR", "#e879f9", LineStyle.Solid);
      }
      if (layers.session) {
        const o = p.session?.opens || {};
        line(o.day, "Day open", "#94a3b8", LineStyle.Dotted);
        line(o.week, "Week open", "#cbd5e1", LineStyle.Dotted);
        line(o.month, "Month open", "#f1f5f9", LineStyle.Dotted);
      }
    }
    layerZonesRef.current?.setZones(zones);
  }, [plane, planeTf, layers.volume, layers.liquidity, layers.session, fibShown]);

  // Structure: the view's BOS / CHoCH, order blocks, breakers and FVGs of this chart's timeframe (lib/smc.ts
  // warRoomStructure), on the feed's own bars and prices (the view reads the same stored series as /api/ohlcv: same open
  // times, same scale); dimmed while stale. Liquidity's FVG targets are the chart plane's own (unlabelled dotted lines at
  // one price), a different source from these boxes; both are kept.
  const structure = warRoomStructure(smcPoll.data, tf, bars, smcPoll.error);
  const structureUsable = structure.state === "ok" || structure.state === "empty";
  useEffect(() => {
    const shown = layers.structure && structure.state === "ok" && smcMark.show;
    structureRef.current?.setLines(shown ? structure.lines.map((l) => (smcMark.dim ? { ...l, alpha: (l.alpha ?? 0.95) * 0.5 } : l)) : []);
    structureZonesRef.current?.setZones(shown ? structure.zones.map((z) => (smcMark.dim ? { ...z, alpha: z.alpha * 0.5 } : z)) : []);
  }, [smcPoll.data, smcPoll.error, tf, bars, layers.structure, smcMark.show, smcMark.dim]);

  // The note only when something was dropped: a clear decision's plan, or the zones.
  const planHidden = !mark.show && ((showPlan && !!chartPlan(strategy, engine)) || (showZones && (strategy?.key_levels?.candidates?.length ?? 0) > 0));
  const hiddenWhy = decisionPoll.replayed && decisionPoll.replayAt == null ? "the decision is a hub replay of unknown age (no read has answered yet)" : mark.note === "plan hidden: decision stale" ? "the decision's age is unknown or ahead of this clock" : "the decision's plan and zones are older than 2h";
  const staleTitle = decisionPoll.error ? `${decisionPoll.error} · ${hiddenWhy}` : hiddenWhy;
  const up = (head.change ?? 0) >= 0;
  const chip = (on: boolean) => clsx("rounded-md border px-2 py-1 text-[11px] font-semibold transition shrink-0", on ? "border-violet-400/40 bg-violet-400/10 text-violet-100" : "border-white/10 text-slate-500 hover:text-white");
  const fibNext: Record<Layers["fib"], Layers["fib"]> = { auto: "on", on: "off", off: "auto" };
  // The preset in force is read back from the stored layers (nexus.chartLayers, nexus.chartZones), never stored itself:
  // a choice saved before "Structure" was renamed "Standard" (owner 2026-12-13, beside the Structure layer chip), or
  // before the Structure layer existed (the key merges in as off), still shows as Standard.
  const activePreset = (!showZones && !layers.bands && !layers.volume && !layers.vwap && !layers.liquidity && !layers.session && !layers.structure && layers.fib === "off")
    ? "clean"
    : (showZones && layers.bands && layers.volume && !layers.vwap && !layers.liquidity && !layers.session && !layers.structure && layers.fib === "auto")
    ? "standard"
    : (showZones && layers.bands && layers.volume && layers.vwap && layers.liquidity && layers.session && layers.structure && layers.fib === "on")
    ? "full"
    : null;
  const displayPrice = liveTick?.price ?? head.last;
  const priceGap = liveTick?.price != null && head.last != null ? liveTick.price - head.last : null;
  const tfShort = TFS.find(([k]) => k === tf)?.[1] ?? tf;
  return (
    <Panel
      title={<span className="flex flex-wrap items-baseline gap-2.5 normal-case tracking-normal"><span className="text-[13px] font-semibold text-slate-100">XAUUSD</span>
        {displayPrice != null && <span className="mono text-[20px] font-bold text-white">{displayPrice.toFixed(2)}</span>}
        {displayPrice != null && (
          <span className={clsx("mono rounded px-1.5 py-0.5 text-[10px] font-semibold",
            liveTick ? "border border-cyan-400/40 bg-cyan-400/10 text-cyan-200" : "border border-amber-400/30 bg-amber-400/10 text-amber-300")}
            title={liveTick ? "Synchronized live feed tick" : `Showing last closed ${tfShort} bar`}>
            {liveTick ? "LIVE" : `CLOSED ${tfShort}`}
          </span>
        )}
        {priceGap != null && Math.abs(priceGap) >= 2 && (
          <span className="mono text-[10.5px] text-amber-300" title={`Live tick vs last closed ${tfShort} bar`}>
            Δ {priceGap >= 0 ? "+" : ""}{priceGap.toFixed(2)}
          </span>
        )}
        {head.change != null && <span className={clsx("mono text-[12px]", up ? "text-bull" : "text-bear")}>{up ? "▲ +" : "▼ "}{head.change.toFixed(2)} ({up ? "+" : ""}{head.pct?.toFixed(2)}%)</span>}</span>}
      icon={<CandlestickChart className="h-4 w-4 text-amber-300" />}
      right={
        <div className="flex items-center gap-1.5" role="tablist" aria-label="Chart timeframe">
          <button type="button" onClick={toggleSync}
            title={syncWithRoom ? "Chart timeframe is synced with War Room tab. Click to unlink." : "Chart timeframe is unlinked. Click to sync with War Room tab."}
            className={clsx("flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition",
              syncWithRoom ? "border-cyan-400/40 bg-cyan-400/10 text-cyan-200" : "border-amber-400/40 bg-amber-400/10 text-amber-300 hover:border-amber-400/60 hover:text-amber-200")}>
            {syncWithRoom ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
            <span className="text-[10px] sm:text-[11px]">{syncWithRoom ? "Synced" : "Unlinked"}</span>
          </button>
          <div className="flex gap-1">
            {TFS.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={tf === key}
                onClick={() => handleSelectTf(key)}
                className={clsx("rounded-md border px-2.5 py-1 text-[11px] font-semibold transition", tf === key ? "border-cyan-400/40 bg-cyan-400/10 text-white" : "border-white/10 text-slate-400 hover:text-white")}>{label}</button>
            ))}
          </div>
        </div>
      }>
      <div className="mb-2 flex flex-wrap items-center gap-1 pb-1" aria-label="Chart layers">
        <div className="mr-1 flex shrink-0 items-center gap-1 border-r border-white/10 pr-2">
          <span className="text-[11px] font-medium text-muted">Preset</span>
          <button type="button" onClick={() => applyPreset("clean")} title="Candlesticks only: clear all indicator overlays" className={clsx("rounded-sm px-1.5 py-0.5 text-[10px] font-medium transition", activePreset === "clean" ? "border border-cyan-400/40 bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:bg-white/5 hover:text-white")}>Clean</button>
          <button type="button" onClick={() => applyPreset("standard")} title="Standard confluence: Zones, Bands, Volume" className={clsx("rounded-sm px-1.5 py-0.5 text-[10px] font-medium transition", activePreset === "standard" ? "border border-cyan-400/40 bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:bg-white/5 hover:text-white")}>Standard</button>
          <button type="button" onClick={() => applyPreset("full")} title="Full confluence: Zones, Bands, Volume, Fib, VWAP, Liquidity, Session, Structure" className={clsx("rounded-sm px-1.5 py-0.5 text-[10px] font-medium transition", activePreset === "full" ? "border border-cyan-400/40 bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:bg-white/5 hover:text-white")}>Full</button>
        </div>
        <button type="button" aria-pressed={showZones} title="Key Level Agent zones and the strategy plan" className={chip(showZones)}
          onClick={() => setShowZones((v) => { try { localStorage.setItem("nexus.chartZones", v ? "off" : "on"); } catch { /* per-viewer convenience only */ } return !v; })}>Zones</button>
        <button type="button" aria-pressed={layers.bands} title="Z-KWW mean, ±1σ and ±1.618σ, and EMA 114" className={chip(layers.bands)} onClick={() => setLayer("bands", !layers.bands)}>Bands</button>
        <button type="button" aria-pressed={layers.volume} title="The session volume profile: POC, VAH and VAL" className={chip(layers.volume)} onClick={() => setLayer("volume", !layers.volume)}>Volume</button>
        <button type="button" aria-pressed={layers.fib !== "off"} title="Fibonacci OTE band and extensions. Auto: shown while a setup forms" className={chip(fibShown)} onClick={() => setLayer("fib", fibNext[layers.fib])}>Fib · {layers.fib}</button>
        <button type="button" aria-pressed={layers.vwap} disabled={!vwapAllowed} title={vwapAllowed ? "Session VWAP" : "VWAP is for the 5m to 1H charts"} className={clsx(chip(layers.vwap && vwapAllowed), !vwapAllowed && "opacity-40")} onClick={() => setLayer("vwap", !layers.vwap)}>VWAP</button>
        <button type="button" aria-pressed={layers.liquidity} title="Whale zones, FVG targets, QM and RBS/SBR" className={chip(layers.liquidity)} onClick={() => setLayer("liquidity", !layers.liquidity)}>Liquidity</button>
        <button type="button" aria-pressed={layers.session} title="True day, week and month opens" className={chip(layers.session)} onClick={() => setLayer("session", !layers.session)}>Session</button>
        <button type="button" aria-pressed={layers.structure} disabled={!structureUsable} data-layer="structure" data-structure={structure.state}
          title={smcMark.dim && structureUsable ? `${structure.title}${smcMark.suffix}` : structure.title}
          className={clsx(chip(layers.structure && structureUsable), !structureUsable && "opacity-40")} onClick={() => setLayer("structure", !layers.structure)}>Structure</button>
      </div>
      <div className="relative pt-4">
        {/* Every price on this chart is the feed's (the broker feed's MT5 bars under the series id OANDA:XAUUSD), its times GMT+7 (the EZ1 mockup). */}
        <span className="mono pointer-events-none absolute right-1 top-0 z-10 text-[9.5px] text-fg-2">feed</span>
        <div ref={el} className="h-[300px] w-full sm:h-[400px]" />
        <span className="mono pointer-events-none absolute bottom-1 right-1 z-10 text-[9.5px] text-fg-2">GMT+7</span>
        {planHidden ? <div className="mono pointer-events-none absolute left-2 top-2 z-10 rounded-md border border-late-fill/35 bg-late-fill/10 px-2 py-0.5 text-[11px] text-late" title={staleTitle}>{mark.note}</div> : null}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-2 text-[11px] text-muted">
        <span>{head.error ? <span className="text-fault">Chart data unavailable: {head.error}</span> : `${head.basis ?? `${CHART_FEED_LABEL} · …`} · feed scale`}{!head.error && live ? " + live" : null}</span>
        <span className="normal-case tracking-normal">{plane ? `GMI levels from the ${PLANE_LABEL[planeTf]} snapshot` : "GMI levels: waiting for the chart plane"}</span>
        {head.closed && <span className="mono normal-case tracking-normal">last closed bar {new Date(head.closed).toISOString().replace("T", " ").slice(0, 16)} UTC · {gmt7ClockOf(Date.parse(head.closed))} GMT+7</span>}
        <ChartCredit />
      </div>
    </Panel>
  );
}
