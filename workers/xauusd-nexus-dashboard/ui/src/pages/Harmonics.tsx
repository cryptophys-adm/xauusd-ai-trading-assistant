import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CandlestickChart, Layers, ShieldAlert, Triangle } from "lucide-react";
import type { Time } from "lightweight-charts";
import { Badge, Empty, Panel, PollBody } from "../components/ui";
import IntelChart, { barsOf, type IntelBar, type IntelMarker } from "../components/IntelChart";
import type { ChartLine } from "../lib/lines-primitive";
import type { ChartZone } from "../lib/zones-primitive";
import { usePoll, type Poll } from "../lib/usePoll";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { T, type Tone } from "../lib/tokens";
import {
  HARMONICS_READS, TF_KEYS, TF_LABEL, arr, intelGet, num, obj, price, priceRange, str, words,
  type TfKey
} from "../lib/intel";

export const SCHEMA = "cryptophys.harmonics-view.v1";
const DIM = 0.45;

export type Mark = ReturnType<typeof planMark>;
const LIVE: Mark = { show: true, dim: false, suffix: "", note: null };

export const harmonicsReady = (d: any): boolean =>
  d != null && typeof d === "object" && (d.status === "ok" || d.schema === SCHEMA) && d.status !== "not_found";

export const intelViewsOff = (d: any): boolean =>
  d?.status === "not_found" && d?.reason === "intel_views_off";

const STATE_TONE: Record<string, Tone> = {
  REVERSAL_CONFIRMED: "ok",
  D_IN_PRZ: "ok",
  PRZ_PROJECTED: "shadow",
  FORMING_XABC: "neutral",
  INVALIDATED: "fault",
  EXPIRED: "off"
};

const DIR_WORD = (dir: unknown): { label: string; tone: Tone } =>
  dir === 1 ? { label: "▲ BULLISH", tone: "bull" }
    : dir === -1 ? { label: "▼ BEARISH", tone: "bear" }
      : { label: "· NEUTRAL", tone: "neutral" };

const fmtRatio = (x: unknown): string => (num(x) ? x.toFixed(3) : "—");
const fmtRange = (r: unknown): string =>
  Array.isArray(r) && num(r[0]) && num(r[1]) ? `${r[0].toFixed(3)}–${r[1].toFixed(3)}` : "—";
const fmtScore = (x: unknown): string => (num(x) ? `${Math.round(x * 100)}%` : "—");
const fmtAtr = (x: unknown): string => (num(x) ? `${x.toFixed(2)} ATR` : "—");

function Kv({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[11px] text-muted">{k}</span>
      <span className="mono text-[12px] leading-normal text-slate-300">{children}</span>
    </div>
  );
}

/** Pure: counts total active patterns across all 4 timeframes. */
export function totalHarmonicCount(d: any): number {
  let n = 0;
  for (const tf of TF_KEYS) n += arr(d?.charts?.[tf]?.patterns).length;
  return n;
}

/** Pure: default timeframe tab — first timeframe with patterns, else "15". */
export function defaultHarmonicTf(d: any): TfKey {
  for (const tf of TF_KEYS) {
    if (arr(d?.charts?.[tf]?.patterns).length > 0) return tf;
  }
  return "15";
}

/**
 * Pure: converts a timestamp-enriched harmonic pattern into `IntelChart` lines, PRZ zone, fit prices, and markers.
 * Draws zero order/execution lines (`plan` stays empty).
 */
export function buildHarmonicOverlays(pattern: any, bars: IntelBar[], dim = false): {
  lines: ChartLine[];
  zones: ChartZone[];
  markers: IntelMarker[];
  fit: number[];
} {
  if (!pattern || !bars.length) return { lines: [], zones: [], markers: [], fit: [] };
  const pv = obj(pattern.pivots);
  const X = obj(pv?.X), A = obj(pv?.A), B = obj(pv?.B), C = obj(pv?.C), D = obj(pv?.D);
  const dir = pattern.direction === 1 ? 1 : -1;
  const mainColor = dir > 0 ? T.bull : T.bear;
  const alpha = dim ? DIM : 0.92;
  const lastTime = bars[bars.length - 1]?.time ?? null;

  const lines: ChartLine[] = [];
  const fit: number[] = [];
  const pushLeg = (p0: any, p1: any, label?: string, dash?: number[]) => {
    if (num(p0?.time) && num(p0?.price) && num(p1?.time) && num(p1?.price)) {
      lines.push({
        from: p0.time as Time,
        to: p1.time as Time,
        p0: p0.price,
        p1: p1.price,
        color: mainColor,
        alpha,
        width: dash ? 1 : 2,
        dash,
        ...(label ? { label, text: mainColor, place: "start" } : {})
      });
      fit.push(p0.price, p1.price);
    }
  };

  pushLeg(X, A, `${str(pattern.name) ?? "Harmonic"} (${dir > 0 ? "Bull" : "Bear"})`);
  pushLeg(A, B);
  pushLeg(B, C);

  if (num(D?.time) && num(D?.price)) {
    pushLeg(C, D);
  } else if (num(C?.time) && num(C?.price) && num(D?.target_mid) && num(lastTime)) {
    lines.push({
      from: C.time as Time,
      to: lastTime as Time,
      p0: C.price,
      p1: D.target_mid,
      color: mainColor,
      alpha: dim ? DIM * 0.8 : 0.75,
      width: 2,
      dash: [5, 4]
    });
    fit.push(D.target_mid);
  }

  // Ratio diagonals (dashed subtle guides)
  const ratioAlpha = dim ? DIM * 0.6 : 0.55;
  const ratios = obj(pattern.ratios);
  if (num(X?.time) && num(X?.price) && num(B?.time) && num(B?.price)) {
    lines.push({
      from: X.time as Time, to: B.time as Time, p0: X.price, p1: B.price,
      color: T.fg2, alpha: ratioAlpha, width: 1, dash: [4, 4],
      ...(num(ratios?.ab_xa) ? { label: `AB ${ratios.ab_xa.toFixed(3)}`, text: T.fg2, place: "start" } : {})
    });
  }
  if (num(A?.time) && num(A?.price) && num(C?.time) && num(C?.price)) {
    lines.push({
      from: A.time as Time, to: C.time as Time, p0: A.price, p1: C.price,
      color: T.fg2, alpha: ratioAlpha, width: 1, dash: [4, 4],
      ...(num(ratios?.bc_ab) ? { label: `BC ${ratios.bc_ab.toFixed(3)}`, text: T.fg2, place: "start" } : {})
    });
  }
  if (num(X?.time) && num(X?.price) && num(D?.time) && num(D?.price)) {
    lines.push({
      from: X.time as Time, to: D.time as Time, p0: X.price, p1: D.price,
      color: T.ok, alpha: ratioAlpha, width: 1, dash: [3, 3],
      ...(num(ratios?.ad_xa) ? { label: `AD ${ratios.ad_xa.toFixed(3)}`, text: T.ok, place: "start" } : {})
    });
  }

  // Horizontal invalidation X line only when d_beyond_x === false
  const inv = obj(pattern.invalidation);
  if (inv && inv.d_beyond_x === false && num(inv.level) && num(X?.time) && num(lastTime)) {
    lines.push({
      from: X.time as Time,
      to: lastTime as Time,
      p0: inv.level,
      p1: inv.level,
      color: T.fault,
      alpha: dim ? DIM : 0.85,
      width: 1,
      dash: [6, 4],
      label: `X inv ${price(inv.level)}`,
      text: T.fault,
      place: "level"
    });
    fit.push(inv.level);
  }

  // PRZ zone band from C bar to right edge
  const zones: ChartZone[] = [];
  const prz = obj(pattern.prz);
  if (prz && num(prz.prz_low) && num(prz.prz_high)) {
    const disjoint = prz.disjoint_projections === true;
    const zColor = disjoint ? T.late : mainColor;
    const widthTxt = num(prz.prz_width_atr) ? ` · ${prz.prz_width_atr.toFixed(2)} ATR` : "";
    zones.push({
      low: prz.prz_low,
      high: prz.prz_high,
      color: zColor,
      alpha: dim ? 0.08 : (disjoint ? 0.14 : 0.18),
      outline: disjoint,
      dash: disjoint ? [4, 4] : undefined,
      ...(num(C?.time) ? { from: C.time as Time } : {}),
      label: `PRZ · ${str(pattern.name) ?? "XABCD"}${widthTxt}${disjoint ? " (disjoint)" : ""}`,
      text: zColor
    });
    fit.push(prz.prz_low, prz.prz_high);
  }

  // Pivot markers (X, A, B, C, D)
  const markers: IntelMarker[] = [];
  const pushMarker = (p: any, above: boolean, shape?: "circle", color: string = mainColor) => {
    if (num(p?.time)) markers.push({ time: p.time, above, color, ...(shape ? { shape } : {}) });
  };
  pushMarker(X, dir < 0);
  pushMarker(A, dir > 0);
  pushMarker(B, dir < 0);
  pushMarker(C, dir > 0);
  if (num(D?.time)) {
    pushMarker(D, dir < 0, pattern.state === "REVERSAL_CONFIRMED" ? "circle" : undefined, pattern.state === "REVERSAL_CONFIRMED" ? T.ok : mainColor);
  }

  return { lines, zones, markers, fit };
}

function Page({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{children}</div>;
}

function Heading({ chips }: { chips?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Triangle className="h-[18px] w-[18px] text-cyan-300" />
          Harmonics
        </h1>
        <span className="text-[11px] text-muted">Intelligence · Geometric XABCD · 160 closed bars · Read-only</span>
      </div>
      {chips ? <div className="flex flex-wrap items-center gap-1.5">{chips}</div> : null}
    </div>
  );
}

export function HarmonicsView({ d, mark = LIVE, poll }: { d: any; mark?: Mark; poll?: Poll }) {
  const [tf, setTf] = useState<TfKey>(() => defaultHarmonicTf(d));
  const [selectedIdx, setSelectedIdx] = useState(0);

  const activeTf: TfKey = d?.charts?.[tf] ? tf : defaultHarmonicTf(d);
  const chartBlock = d?.charts?.[activeTf] ?? null;
  const patterns = arr(chartBlock?.patterns);
  const safeIdx = selectedIdx < patterns.length ? selectedIdx : 0;
  const selected = patterns[safeIdx] ?? null;
  const bars = useMemo(() => barsOf({ candles: arr(chartBlock?.ohlcv) }), [chartBlock]);
  const overlays = useMemo(() => buildHarmonicOverlays(selected, bars, mark.dim), [selected, bars, mark.dim]);

  if (!harmonicsReady(d)) {
    return (
      <Page heading={<Heading />}>
        <Panel title="Harmonics" icon={<ShieldAlert className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}>
          {intelViewsOff(d)
            ? <Empty when="The Intelligence views are off on the AI Worker.">intel_views_off</Empty>
            : <Empty when="XABCD harmonic patterns read 160 closed feed bars per timeframe.">No harmonic patterns view yet</Empty>}
        </Panel>
      </Page>
    );
  }

  const mode = str(d?.mode) ?? "off";
  const scalePrice = str(d?.scale?.prices) ?? "feed";
  const sym = str(d?.symbol) ?? "OANDA:XAUUSD";
  const totalCount = totalHarmonicCount(d);

  const chips = (
    <>
      <Badge tone={mode === "on" ? "ok" : mode === "record" ? "shadow" : "off"}>HARMONIC_PATTERNS_MODE · {mode}</Badge>
      {mode === "record" ? <Badge tone="late">Record Only · Non-execution</Badge> : null}
      <Badge tone={totalCount > 0 ? "ok" : "plain"}>{totalCount} active patterns</Badge>
      <Badge tone="plain">{scalePrice} scale · {sym}</Badge>
    </>
  );

  if (mode === "off") {
    return (
      <Page heading={<Heading chips={chips} />}>
        <Panel title="Harmonics" icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />} right={<Badge tone="off">Harmonics off</Badge>} poll={poll}>
          <Empty when="Switched off by the owner: HARMONIC_PATTERNS_MODE is off on the AI Worker.">Harmonic detection is off</Empty>
        </Panel>
      </Page>
    );
  }

  const tfTabs = (
    <div className="flex flex-wrap items-center gap-1.5">
      {TF_KEYS.map((k) => {
        const count = arr(d?.charts?.[k]?.patterns).length;
        const active = k === activeTf;
        return (
          <button
            key={k}
            type="button"
            onClick={() => { setTf(k); setSelectedIdx(0); }}
            className={`mono rounded-md border px-2.5 py-1 text-[11px] transition ${
              active
                ? "border-cyan-400/50 bg-cyan-400/15 text-cyan-200"
                : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25 hover:text-slate-200"
            }`}
          >
            {TF_LABEL[k]} ({count})
          </button>
        );
      })}
    </div>
  );

  const dir = selected ? DIR_WORD(selected.direction) : null;
  const st = str(selected?.state) ?? "NONE";
  const prz = obj(selected?.prz);
  const inv = obj(selected?.invalidation);
  const ideals = obj(selected?.profile_ideals);
  const ratios = obj(selected?.ratios);

  return (
    <Page heading={<Heading chips={chips} />}>
      <Panel
        title={`XABCD Chart · ${TF_LABEL[activeTf]}`}
        icon={<CandlestickChart className="h-3.5 w-3.5 text-cyan-300" />}
        right={tfTabs}
        poll={poll}
        live
      >
        <div className="flex flex-col gap-3">
          {patterns.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {patterns.map((p, idx) => {
                const pDir = DIR_WORD(p?.direction);
                const isSel = idx === safeIdx;
                return (
                  <button
                    key={`${p?.pattern}-${idx}`}
                    type="button"
                    onClick={() => setSelectedIdx(idx)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${
                      isSel ? "border-cyan-400/50 bg-cyan-400/10 text-fg" : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25"
                    }`}
                  >
                    <span className={pDir.tone === "bull" ? "text-bull" : "text-bear"}>{p?.direction === 1 ? "▲" : "▼"}</span>
                    <span className="font-medium">{str(p?.name) ?? words(p?.pattern)}</span>
                    <span className="mono text-muted">{fmtScore(p?.geometry_score)}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[12px] text-muted">
              No qualifying XABCD pattern in the last 160 closed {TF_LABEL[activeTf]} bars.
            </div>
          )}

          <IntelChart
            bars={bars}
            zones={overlays.zones}
            lines={overlays.lines}
            markers={overlays.markers}
            fit={overlays.fit}
            plan={[]}
            visible={() => Math.min(160, Math.max(80, bars.length))}
            timeVisible={activeTf !== "D"}
            intervalS={num(chartBlock?.interval_s) ? chartBlock.interval_s : 900}
            label={`Harmonic XABCD chart (${TF_LABEL[activeTf]})`}
            emptyTitle={`No ${TF_LABEL[activeTf]} candles yet`}
            emptyWhen={`Closed ${TF_LABEL[activeTf]} feed bars populate when series cache updates.`}
          />
        </div>
      </Panel>

      {selected ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel
            title="Geometry & Ratios"
            icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />}
            right={
              <div className="flex items-center gap-1.5">
                {dir ? <Badge tone={dir.tone}>{dir.label}</Badge> : null}
                <Badge tone={STATE_TONE[st] ?? "plain"}>{st}</Badge>
              </div>
            }
          >
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Kv k="Pattern">{str(selected.name) ?? words(selected.pattern)}</Kv>
                <Kv k="Geometry score">{fmtScore(selected.geometry_score)}</Kv>
                <Kv k="Reversal score">{fmtScore(selected.reversal_confirmation_score)}</Kv>
                <Kv k="Zigzag scale">k = {num(selected.scale_k) ? selected.scale_k : "—"}</Kv>
              </div>
              <table className="w-full text-left text-[12px]">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] text-muted">
                    <th className="py-1.5 pr-2 font-medium">Leg Ratio</th>
                    <th className="py-1.5 px-2 font-medium">Actual</th>
                    <th className="py-1.5 px-2 font-medium">Allowed Range</th>
                    <th className="py-1.5 pl-2 font-medium">Ideal</th>
                  </tr>
                </thead>
                <tbody className="mono divide-y divide-white/5 text-slate-300">
                  <tr>
                    <td className="py-1.5 pr-2 text-muted">AB / XA</td>
                    <td className="py-1.5 px-2">{fmtRatio(ratios?.ab_xa)}</td>
                    <td className="py-1.5 px-2">{fmtRange(ideals?.ab_xa)}</td>
                    <td className="py-1.5 pl-2">{fmtRatio(ideals?.ab_ideal)}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 text-muted">BC / AB</td>
                    <td className="py-1.5 px-2">{fmtRatio(ratios?.bc_ab)}</td>
                    <td className="py-1.5 px-2">{fmtRange(ideals?.bc_ab)}</td>
                    <td className="py-1.5 pl-2">{ideals?.c_beyond_a ? "C beyond A" : "—"}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 text-muted">AD / XA</td>
                    <td className="py-1.5 px-2">{fmtRatio(ratios?.ad_xa)}</td>
                    <td className="py-1.5 px-2">{fmtRange(ideals?.ad_xa)}</td>
                    <td className="py-1.5 pl-2">{fmtRatio(ideals?.ad_ideal)}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 text-muted">CD / BC</td>
                    <td className="py-1.5 px-2">—</td>
                    <td className="py-1.5 px-2">{fmtRange(ideals?.cd_bc)}</td>
                    <td className="py-1.5 pl-2">Projection leg</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel
            title="PRZ & Risk Boundaries"
            icon={<Layers className="h-3.5 w-3.5 text-cyan-300" />}
            right={prz?.disjoint_projections === true ? <Badge tone="late">Disjoint projections</Badge> : <Badge tone="plain">Read-only · {scalePrice}</Badge>}
          >
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Kv k="PRZ zone">{priceRange(prz?.prz_low, prz?.prz_high)}</Kv>
                <Kv k="PRZ midpoint">{price(prz?.prz_mid)}</Kv>
                <Kv k="PRZ width">{fmtAtr(prz?.prz_width_atr)}</Kv>
                <Kv k="Dist to PRZ">{fmtAtr(selected.distance_to_prz_atr)}</Kv>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Kv k="X invalidation">{inv?.d_beyond_x ? "D beyond X allowed" : price(inv?.level)}</Kv>
                <Kv k="Point C">{price(selected?.pivots?.C?.price)}</Kv>
                <Kv k="Point D">{num(selected?.pivots?.D?.price) ? price(selected.pivots.D.price) : `Target ${price(prz?.prz_mid)}`}</Kv>
              </div>
              {prz?.disjoint_projections === true ? (
                <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
                  Separated D projections (#723 guard): constituent Fibonacci projections do not overlap; PRZ envelope spans widest cluster.
                </div>
              ) : null}
              <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] text-muted">
                Non-execution telemetry: geometric patterns run strictly in `{mode}` mode on closed `{TF_LABEL[activeTf]}` feed candles without altering ENGINE hashes or Omega execution.
              </div>
            </div>
          </Panel>
        </div>
      ) : null}
    </Page>
  );
}

export default function Harmonics() {
  const harmonics = usePoll(() => intelGet(HARMONICS_READS, "harmonics"), HARMONICS_READS.harmonics.everyMs);
  const facts = { hasData: harmonics.data != null, error: harmonics.error, lastOk: harmonics.lastOk, intervalMs: harmonics.intervalMs };
  const mark = planMark(facts, localNow());
  const markNow = useRef({ facts, key: markKey(mark) });
  markNow.current = { facts, key: markKey(mark) };
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (markKey(planMark(markNow.current.facts, localNow())) !== markNow.current.key) setTick((n) => n + 1);
    }, PLAN_TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  if (harmonics.data == null && harmonics.error == null) {
    return (
      <Page heading={<Heading />}>
        <Panel title="Harmonics" icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />} poll={harmonics}>
          <PollBody poll={harmonics} skeleton={4} empty={<Empty when="XABCD harmonic patterns read 160 closed feed bars.">No harmonic patterns view yet</Empty>}>{null}</PollBody>
        </Panel>
      </Page>
    );
  }
  return <HarmonicsView d={harmonics.data ?? harmonics.error} mark={mark} poll={harmonics} />;
}
