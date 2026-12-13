import { noVenue } from "../lib/format";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CandlestickChart, Layers, ShieldAlert, Triangle } from "lucide-react";
import type { Time } from "lightweight-charts";
import { Badge, Empty, Hint, Panel, PollBody } from "../components/ui";
import IntelChart, { barsOf, type IntelBar, type IntelMarker } from "../components/IntelChart";
import { pollReadOk } from "../lib/liveTick";
import type { ChartLine } from "../lib/lines-primitive";
import type { ChartZone } from "../lib/zones-primitive";
import SwitchCard from "../components/SwitchCard";
import { usePoll, type Poll } from "../lib/usePoll";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { T, type Tone } from "../lib/tokens";
import {
  HARMONICS_READS, TF_KEYS, TF_LABEL, arr, intelGet, num, obj, price, priceRange, str, words,
  type TfKey
} from "../lib/intel";

export const SCHEMA = "cryptophys.harmonics-view.v1";

/**
 * The page's charts, in tab order: 1m and 5m (the broker's closed bars, owner 2026-12-02) before the four of TF_KEYS.
 * The default tab still looks only at TF_KEYS (15m, 1H, 4H, daily), so 1m and 5m are never opened by default.
 */
export type HarmonicTf = "1" | "5" | TfKey;
export const HARMONIC_TF_KEYS: readonly HarmonicTf[] = ["1", "5", ...TF_KEYS];
export const HARMONIC_TF_LABEL: Record<HarmonicTf, string> = { "1": "1m", "5": "5m", ...TF_LABEL };

/** Pure: a 1m or 5m chart the view could not read as current (missing, no closed bar, or stale): `reason_text` says why. */
export const isUnreadChart = (c: any): boolean => c != null && typeof c === "object" && c.status === "unread";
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

function Kv({ k, hint, children }: { k: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1 text-[11px] text-muted">{k}{hint ? <Hint text={hint} /> : null}</span>
      <span className="mono text-[12px] leading-normal text-slate-300">{children}</span>
    </div>
  );
}

/**
 * PR-H1: what the % means. geometry_score is the detector's ratio fit (0.45 AB/XA, 0.25 BC/AB or XC/XA, 0.30 AD/XA or
 * CD/XC, less 0.15 for disjoint projections); it is not a confidence and not a win rate.
 */
export const GEOMETRY_FIT_HINT =
  "Geometry fit: how closely the legs match the pattern's ideal Fibonacci ratios (AB, BC, AD). It is not a confidence and not a win rate. Provisional while D has not formed: AD is then scored at its ideal.";
/** PR-H1: the targets' caveat, shown with T1/T2. */
export const TARGETS_HINT =
  "T1 and T2: the conventional harmonic targets, 0.382 and 0.618 of the A–D leg (C–D for Cypher and Shark) measured from D, shown once D has formed. Untested on XAUUSD here: a reading aid, not a plan.";

/** Pure: the list chip's fit text, "78% fit" or "78% fit · prov." while D has not formed. */
export function geometryFitText(p: any): string {
  const s = fmtScore(p?.geometry_score);
  return isProvisional(p) ? `${s} fit · prov.` : `${s} fit`;
}
/** Pure: D has not formed (the view's geometry_provisional, else no D price). */
export const isProvisional = (p: any): boolean =>
  p?.geometry_provisional === true || (p?.geometry_provisional == null && !num(p?.pivots?.D?.price) && !num(p?.points?.D));

/** Pure: the target progress badge of a pattern, or null (D not formed yet, or no target touched yet). */
export function progressBadge(p: any): { label: string; tone: Tone } | null {
  if (p?.progress === "t2_reached") return { label: "Target reached", tone: "ok" };
  if (p?.progress === "t1_reached") return { label: "Target 1 reached", tone: "shadow" };
  return null;
}

/** Pure: a target's row label, e.g. "T1 · 0.382 A–D". */
export const targetLabel = (which: "t1" | "t2", leg: unknown): string =>
  `T${which === "t1" ? 1 : 2} · ${which === "t1" ? "0.382" : "0.618"} ${leg === "CD" ? "C–D" : "A–D"}`;

/** The states of a pattern that is over: never counted as active. */
export const DEAD_STATES: readonly string[] = ["INVALIDATED", "EXPIRED"];
/** Pure: a pattern still in play (any state but INVALIDATED and EXPIRED). */
export const isLivePattern = (p: any): boolean => p != null && typeof p === "object" && !DEAD_STATES.includes(String(p.state));

/** Pure: counts the active patterns (INVALIDATED and EXPIRED left out) across every chart, 1m and 5m included. */
export function totalHarmonicCount(d: any): number {
  let n = 0;
  for (const tf of HARMONIC_TF_KEYS) n += arr(d?.charts?.[tf]?.patterns).filter(isLivePattern).length;
  return n;
}

/** Pure: the INVALIDATED and EXPIRED patterns of a chart. */
export const deadPatternCount = (patterns: unknown): number => arr(patterns).filter((p) => !isLivePattern(p)).length;

/**
 * Pure: the patterns a chart lists, live first (the view's stage order within each group: REVERSAL_CONFIRMED, D_IN_PRZ,
 * PRZ_PROJECTED, FORMING_XABC; PR-H3), so the default selection (#1) is the most advanced live pattern. INVALIDATED and EXPIRED patterns are left out unless `showDead`.
 */
export function visiblePatterns(patterns: unknown, showDead = false): any[] {
  const all = arr(patterns);
  const live = all.filter(isLivePattern);
  return showDead ? [...live, ...all.filter((p) => !isLivePattern(p))] : live;
}

/**
 * The Harmonics page's three lists (owner 2026-12-04: "kumpulkan yang sudah target reached sebagai tab tersendiri sehingga
 * yang live hanya yang sudah fit dan prov."), display only, from the view's own fields (state, progress, targets):
 *   live     an active pattern (not INVALIDATED or EXPIRED) that has reached no target yet: the fit and the provisional ones;
 *   reached  a pattern whose T1 or T2 was touched (progress t1_reached or t2_reached), whatever its state now, newest first
 *            by the bar that reached its furthest target;
 *   ended    an INVALIDATED or EXPIRED pattern that reached no target (the list the "Show invalidated" toggle showed).
 * Every pattern is in exactly one list.
 */
export type HarmonicBucket = "live" | "reached" | "ended";
export const HARMONIC_BUCKETS: readonly HarmonicBucket[] = ["live", "reached", "ended"];
export const HARMONIC_BUCKET_LABEL: Record<HarmonicBucket, string> = { live: "Live", reached: "Target reached", ended: "Invalidated / expired" };
/** Pure: T1 or T2 reached (the view's progress). */
export const isTargetReached = (p: any): boolean => p?.progress === "t1_reached" || p?.progress === "t2_reached";
/** Pure: the list a pattern belongs to. */
export const harmonicBucket = (p: any): HarmonicBucket => (isTargetReached(p) ? "reached" : isLivePattern(p) ? "live" : "ended");
/** Pure: the furthest target a pattern reached and the bar time (unix s) it did, or null. */
export function reachedTarget(p: any): { which: "t1" | "t2"; time: number | null } | null {
  if (!isTargetReached(p)) return null;
  const which = p.progress === "t2_reached" ? "t2" : "t1";
  const t = obj(obj(p?.targets)?.[`${which}_reached`])?.time;
  return { which, time: num(t) ? t : null };
}
/** Pure: a chart's patterns in one list: live and ended in the view's order, reached newest first (unknown times last). */
export function bucketPatterns(patterns: unknown, bucket: HarmonicBucket): any[] {
  const inBucket = arr(patterns).filter((p) => p != null && typeof p === "object" && harmonicBucket(p) === bucket);
  if (bucket !== "reached") return inBucket;
  return inBucket.map((p, i) => [p, i] as const)
    .sort(([a, i], [b, j]) => (reachedTarget(b)?.time ?? -Infinity) - (reachedTarget(a)?.time ?? -Infinity) || i - j)
    .map(([p]) => p);
}
/** Pure: how many patterns of a chart each list holds. */
export function bucketCounts(patterns: unknown): Record<HarmonicBucket, number> {
  const out: Record<HarmonicBucket, number> = { live: 0, reached: 0, ended: 0 };
  for (const p of arr(patterns)) if (p != null && typeof p === "object") out[harmonicBucket(p)] += 1;
  return out;
}
/** Pure: a bar time (unix s) as "03 Dec 14:05 UTC" (daily: the date alone), or "". */
export function utcBarTime(sec: unknown, daily = false): string {
  if (!num(sec)) return "";
  const d = new Date((sec as number) * 1000);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  const date = `${String(d.getUTCDate()).padStart(2, "0")} ${mon}`;
  return daily ? date : `${date} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

/**
 * Pure: default timeframe tab — the first of 15m, 1H, 4H, daily with a pattern on the Live list (active, no target reached
 * yet; PR-H6), else "15" (never 1m or 5m), so the page never opens on an empty Live list while another chart has one.
 */
export function defaultHarmonicTf(d: any): TfKey {
  for (const tf of TF_KEYS) {
    if (arr(d?.charts?.[tf]?.patterns).some((p) => p != null && typeof p === "object" && harmonicBucket(p) === "live")) return tf;
  }
  return "15";
}

export type RatioRow = { leg: string; actual: string; range: string; ideal: string };

/**
 * Pure: the leg ratios the detector judges the pattern on, each with its actual value, allowed range and ideal.
 * C beyond A (Cypher, Shark): XC/XA and CD/XC, where the others have AD/XA. A ratio that needs D reads "—" until D has
 * formed (the detector stands its ideal in for scoring before then, so that value is not shown as measured).
 */
export function ratioRows(pattern: any): RatioRow[] {
  const ratios = obj(pattern?.ratios);
  const ideals = obj(pattern?.profile_ideals);
  const cBeyondA = ideals?.c_beyond_a === true || num(ratios?.xc_xa);
  const hasD = num(pattern?.pivots?.D?.price) || num(pattern?.points?.D);
  const dRatio = (x: unknown): string => (hasD ? fmtRatio(x) : "—");
  const rows: RatioRow[] = [
    { leg: "AB / XA", actual: fmtRatio(ratios?.ab_xa), range: fmtRange(ideals?.ab_xa), ideal: fmtRatio(ideals?.ab_ideal) },
    { leg: "BC / AB", actual: fmtRatio(ratios?.bc_ab), range: fmtRange(ideals?.bc_ab), ideal: cBeyondA ? "Range only" : fmtRatio(ideals?.bc_ideal) }
  ];
  if (cBeyondA) {
    rows.push(
      { leg: "XC / XA", actual: fmtRatio(ratios?.xc_xa), range: fmtRange(ideals?.xc_xa), ideal: fmtRatio(ideals?.xc_ideal) },
      { leg: "CD / XC", actual: dRatio(ratios?.cd_xc), range: fmtRange(ideals?.cd_xc), ideal: fmtRatio(ideals?.cd_xc_ideal) }
    );
  } else {
    rows.push({ leg: "AD / XA", actual: dRatio(ratios?.ad_xa), range: fmtRange(ideals?.ad_xa), ideal: fmtRatio(ideals?.ad_ideal) });
  }
  rows.push({ leg: "CD / BC", actual: dRatio(ratios?.cd_bc), range: fmtRange(ideals?.cd_bc), ideal: "Projection leg" });
  return rows;
}

/**
 * Pure: the detector's invalidation rule in words (harmonicInvalidation: a close beyond the level), or null when the
 * payload has none. Bullish: below X − 0.1 ATR, or below the PRZ low − 0.25 ATR; bearish: above X or the PRZ high, plus.
 */
export function invalidationRule(inv: any, direction: unknown): string | null {
  const bull = direction === 1, bear = direction === -1;
  const side = bull ? "below" : bear ? "above" : "beyond";
  const buf = num(inv?.atr_buffer) ? ` ${bull ? "−" : bear ? "+" : "±"} ${inv.atr_buffer.toFixed(2)} ATR` : "";
  if (inv?.basis === "outer_prz") return `A close ${side} the PRZ ${bull ? "low" : bear ? "high" : "outer edge"}${buf} (D beyond X allowed)`;
  if (inv?.basis === "x") return `A close ${side} X${buf}`;
  return null;
}

/** Pure: why a PRZ is flagged disjoint, as the detector rules it (computePrz), or null when it is not. */
export function disjointNote(pattern: any): string | null {
  if (obj(pattern?.prz)?.disjoint_projections !== true) return null;
  const ideals = obj(pattern?.profile_ideals);
  const band = ideals?.c_beyond_a === true || num(pattern?.ratios?.xc_xa) ? "CD/XC" : "AD/XA";
  const dBeyondX = obj(pattern?.invalidation)?.d_beyond_x ?? ideals?.d_beyond_x;
  const pastX = dBeyondX === false ? ", or one of them lies beyond X" : "";
  return `Disjoint projections: fewer than two of the BC and ABCD projections of D fall within tolerance (the larger of 0.5 ATR and 5% of XA) of the ${band} band${pastX}. The PRZ is that band, widened only by the projections within tolerance; the gap to a farther projection is not PRZ. The geometry score carries a 0.15 penalty.`;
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
  // C beyond A (Cypher, Shark) is judged on XC/XA: the X–C diagonal in place of A–C, and no AD/XA diagonal.
  const cBeyondA = obj(pattern.profile_ideals)?.c_beyond_a === true || num(ratios?.xc_xa);
  if (cBeyondA && num(X?.time) && num(X?.price) && num(C?.time) && num(C?.price)) {
    lines.push({
      from: X.time as Time, to: C.time as Time, p0: X.price, p1: C.price,
      color: T.fg2, alpha: ratioAlpha, width: 1, dash: [4, 4],
      ...(num(ratios?.xc_xa) ? { label: `XC ${ratios.xc_xa.toFixed(3)}`, text: T.fg2, place: "start" } : {})
    });
  }
  if (!cBeyondA && num(A?.time) && num(A?.price) && num(C?.time) && num(C?.price)) {
    lines.push({
      from: A.time as Time, to: C.time as Time, p0: A.price, p1: C.price,
      color: T.fg2, alpha: ratioAlpha, width: 1, dash: [4, 4],
      ...(num(ratios?.bc_ab) ? { label: `BC ${ratios.bc_ab.toFixed(3)}`, text: T.fg2, place: "start" } : {})
    });
  }
  if (!cBeyondA && num(X?.time) && num(X?.price) && num(D?.time) && num(D?.price)) {
    lines.push({
      from: X.time as Time, to: D.time as Time, p0: X.price, p1: D.price,
      color: T.ok, alpha: ratioAlpha, width: 1, dash: [3, 3],
      ...(num(ratios?.ad_xa) ? { label: `AD ${ratios.ad_xa.toFixed(3)}`, text: T.ok, place: "start" } : {})
    });
  }

  // The invalidation level, the detector's rule: X ± 0.1 ATR, or the outer PRZ edge ± 0.25 ATR when D may pass X.
  const inv = obj(pattern.invalidation);
  if (inv && num(inv.level) && num(X?.time) && num(lastTime)) {
    lines.push({
      from: X.time as Time,
      to: lastTime as Time,
      p0: inv.level,
      p1: inv.level,
      color: T.fault,
      alpha: dim ? DIM : 0.85,
      width: 1,
      dash: [6, 4],
      label: `${inv.d_beyond_x === true ? "PRZ inv" : "X inv"} ${price(inv.level)}`,
      text: T.fault,
      place: "level"
    });
    fit.push(inv.level);
  }

  // T1/T2 (PR-H1; from D since PR-H3): dashed lines from D's bar to the right edge, once D has formed.
  const tg = obj(pattern.targets);
  if (tg && num(D?.time) && num(lastTime)) {
    for (const w of ["t1", "t2"] as const) {
      const lvl = tg[w];
      if (!num(lvl)) continue;
      const reached = num(obj(tg[`${w}_reached`])?.idx);
      lines.push({
        from: D.time as Time, to: lastTime as Time, p0: lvl, p1: lvl,
        color: T.ok, alpha: dim ? DIM : reached ? 0.9 : 0.6, width: 1, dash: reached ? undefined : [2, 3],
        label: `${w === "t1" ? "T1" : "T2"}${reached ? " ✓" : ""} ${price(lvl)}`, text: T.ok, place: "level"
      });
      fit.push(lvl);
    }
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

  // Pivot markers (X, A, B, C, D) on the detector's own bars, and the confirmation marker on the bar that confirmed the
  // reversal (never on D, and none when the payload has no confirmation bar).
  const markers: IntelMarker[] = [];
  const pushMarker = (p: any, above: boolean, shape?: "circle", color: string = mainColor) => {
    if (num(p?.time)) markers.push({ time: p.time, above, color, ...(shape ? { shape } : {}) });
  };
  pushMarker(X, dir < 0);
  pushMarker(A, dir > 0);
  pushMarker(B, dir < 0);
  pushMarker(C, dir > 0);
  if (num(D?.time)) pushMarker(D, dir < 0);
  const confirm = obj(pattern.confirmation);
  if (pattern.state === "REVERSAL_CONFIRMED" && num(confirm?.time)) pushMarker(confirm, dir < 0, "circle", T.ok);
  markers.sort((a, b) => a.time - b.time);

  return { lines, zones, markers, fit };
}

function Page({ heading, switches, children }: { heading: ReactNode; switches?: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{switches}{children}</div>;
}

function Heading({ chips }: { chips?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Triangle className="h-[18px] w-[18px] text-cyan-300" />
          Harmonics
        </h1>
        <span className="text-[11px] text-muted">Technical · Geometric XABCD · 160 closed bars (1m 240, 5m 192) · Read-only</span>
      </div>
      {chips ? <div className="flex flex-wrap items-center gap-1.5">{chips}</div> : null}
    </div>
  );
}

/**
 * The view's picks (chart tab, bucket, selected pattern) and the chart's memoised bars and overlays. The page holds them
 * itself, so its root stays one Page and the switch card is not remounted when the first answer lands; HarmonicsView
 * (the render check's view) holds its own. The tab is the default chart of the first answer until the owner picks one.
 */
export function useHarmonicsState(d: any, dim: boolean, initialTf?: HarmonicTf, initialBucket?: HarmonicBucket) {
  const [tf, setTf] = useState<HarmonicTf | null>(() => initialTf ?? (d != null ? defaultHarmonicTf(d) : null));
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [bucket, setBucket] = useState<HarmonicBucket>(() => initialBucket ?? "live");
  useEffect(() => { if (tf == null && d != null) setTf(defaultHarmonicTf(d)); }, [tf, d]);

  const activeTf: HarmonicTf = tf != null && d?.charts?.[tf] ? tf : defaultHarmonicTf(d);
  const chartBlock = d?.charts?.[activeTf] ?? null;
  const patterns = bucketPatterns(chartBlock?.patterns, bucket);
  const safeIdx = selectedIdx < patterns.length ? selectedIdx : 0;
  const selected = patterns[safeIdx] ?? null;
  const bars = useMemo(() => barsOf({ candles: arr(chartBlock?.ohlcv) }), [chartBlock]);
  const overlays = useMemo(() => buildHarmonicOverlays(selected, bars, dim), [selected, bars, dim]);
  return { activeTf, chartBlock, patterns, safeIdx, selected, bucket, bars, overlays, setTf, setSelectedIdx, setBucket };
}

export type HarmonicsState = ReturnType<typeof useHarmonicsState>;

export function HarmonicsView({ d, mark = LIVE, poll, initialTf, initialBucket, switches }: { d: any; mark?: Mark; poll?: Poll; initialTf?: HarmonicTf; initialBucket?: HarmonicBucket; switches?: ReactNode }) {
  const s = useHarmonicsState(d, mark.dim, initialTf, initialBucket);
  return HarmonicsBody({ d, poll, s, switches });
}

/** The page body: no hooks, so the page calls it as a function with the picks it holds. */
function HarmonicsBody({ d, poll, s, switches }: { d: any; poll?: Poll; s: HarmonicsState; switches?: ReactNode }) {
  const { activeTf, chartBlock, patterns, safeIdx, selected, bucket, bars, overlays, setTf, setSelectedIdx, setBucket } = s;
  const unread = isUnreadChart(chartBlock);
  const tfLabel = HARMONIC_TF_LABEL[activeTf];
  const windowBars = num(chartBlock?.bars) ? chartBlock.bars : 160;
  const counts = bucketCounts(chartBlock?.patterns);

  if (!harmonicsReady(d)) {
    return (
      <Page heading={<Heading />} switches={switches}>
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
  const sym = noVenue(str(d?.symbol) ?? "XAUUSD");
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
      <Page heading={<Heading chips={chips} />} switches={switches}>
        <Panel title="Harmonics" icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />} right={<Badge tone="off">Harmonics off</Badge>} poll={poll}>
          <Empty when="Switched off by the owner: HARMONIC_PATTERNS_MODE is off on the AI Worker.">Harmonic detection is off</Empty>
        </Panel>
      </Page>
    );
  }

  const tfTabs = (
    <div className="flex flex-wrap items-center gap-1.5">
      {HARMONIC_TF_KEYS.map((k) => {
        const count = bucketPatterns(d?.charts?.[k]?.patterns, bucket).length;
        const kUnread = isUnreadChart(d?.charts?.[k]);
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
            {HARMONIC_TF_LABEL[k]} ({kUnread ? "unread" : count})
          </button>
        );
      })}
      <span className="mx-1 h-4 w-px bg-white/10" aria-hidden="true" />
      {HARMONIC_BUCKETS.map((b) => {
        const on = b === bucket;
        const tone = b === "reached" ? "border-ok-fill/40 bg-ok-fill/10 text-ok" : b === "ended" ? "border-fault-fill/40 bg-fault-fill/10 text-fault" : "border-cyan-400/50 bg-cyan-400/15 text-cyan-200";
        return (
          <button
            key={b}
            type="button"
            aria-pressed={on}
            onClick={() => { setBucket(b); setSelectedIdx(0); }}
            className={`rounded-md border px-2.5 py-1 text-[11px] transition ${on ? tone : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25 hover:text-slate-200"}`}
          >
            {`${HARMONIC_BUCKET_LABEL[b]} (${counts[b]})`}
          </button>
        );
      })}
    </div>
  );

  const dir = selected ? DIR_WORD(selected.direction) : null;
  const st = str(selected?.state) ?? "NONE";
  const prz = obj(selected?.prz);
  const inv = obj(selected?.invalidation);
  const invRule = invalidationRule(inv, selected?.direction);
  const disjoint = disjointNote(selected);
  const progress = progressBadge(selected);
  const targets = obj(selected?.targets);

  return (
    <Page heading={<Heading chips={chips} />} switches={switches}>
      <Panel
        title={`XABCD Chart · ${tfLabel}`}
        icon={<CandlestickChart className="h-3.5 w-3.5 text-cyan-300" />}
        right={tfTabs}
        poll={poll}
        live
      >
        <div className="flex flex-col gap-3">
          {unread ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[12px] text-amber-200">
              {`${tfLabel} unread: ${str(chartBlock?.reason_text) ?? str(chartBlock?.reason) ?? "the series could not be read"}`}
            </div>
          ) : patterns.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {patterns.map((p, idx) => {
                const pDir = DIR_WORD(p?.direction);
                const isSel = idx === safeIdx;
                const dead = !isLivePattern(p);
                const reached = progressBadge(p);
                const hit = reachedTarget(p);
                const hitWhen = hit ? utcBarTime(hit.time, activeTf === "D") : "";
                return (
                  <button
                    key={`${p?.pattern}-${idx}`}
                    type="button"
                    onClick={() => setSelectedIdx(idx)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${
                      isSel && reached ? "border-ok-fill/60 bg-ok-fill/15 text-fg"
                        : isSel ? "border-cyan-400/50 bg-cyan-400/10 text-fg"
                        : reached ? "border-ok-fill/40 bg-ok-fill/10 text-slate-300 hover:border-ok-fill/60"
                          : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25"
                    }`}
                    title={GEOMETRY_FIT_HINT}
                  >
                    <span className={pDir.tone === "bull" ? "text-bull" : "text-bear"}>{p?.direction === 1 ? "▲" : "▼"}</span>
                    <span className="font-medium">{str(p?.name) ?? words(p?.pattern)}</span>
                    <span className="mono text-muted">{geometryFitText(p)}</span>
                    {reached ? <span className="mono text-[10px] text-ok">{hit && hitWhen ? `${hit.which === "t2" ? "T2" : "T1"} reached · ${hitWhen}` : reached.label}</span> : null}
                    {dead ? <span className="mono text-[10px] text-fault">{str(p?.state)}</span> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[12px] text-muted">
              {bucket === "reached"
                ? `No ${tfLabel} pattern has reached T1 or T2 in the last ${windowBars} closed bars.`
                : bucket === "ended"
                  ? `No invalidated or expired ${tfLabel} pattern in the last ${windowBars} closed bars.`
                  : counts.reached + counts.ended > 0
                    ? `No live XABCD pattern in the last ${windowBars} closed ${tfLabel} bars (${counts.reached} target reached, ${counts.ended} invalidated or expired).`
                    : `No qualifying XABCD pattern in the last ${windowBars} closed ${tfLabel} bars.`}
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
            readOk={pollReadOk(poll)}
            label={`Harmonic XABCD chart (${tfLabel})`}
            emptyTitle={unread ? `${tfLabel} unread` : `No ${tfLabel} candles yet`}
            emptyWhen={`Closed ${tfLabel} feed bars populate when series cache updates.`}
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
                {progress ? <Badge tone={progress.tone}>{progress.label}</Badge> : null}
              </div>
            }
          >
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Kv k="Pattern">{str(selected.name) ?? words(selected.pattern)}</Kv>
                <Kv k="Geometry fit" hint={GEOMETRY_FIT_HINT}>
                  {fmtScore(selected.geometry_score)}
                  {isProvisional(selected) ? <span className="block text-[11px] text-muted">provisional: D not formed</span> : null}
                </Kv>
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
                  {ratioRows(selected).map((r) => (
                    <tr key={r.leg}>
                      <td className="py-1.5 pr-2 text-muted">{r.leg}</td>
                      <td className="py-1.5 px-2">{r.actual}</td>
                      <td className="py-1.5 px-2">{r.range}</td>
                      <td className="py-1.5 pl-2">{r.ideal}</td>
                    </tr>
                  ))}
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
                <Kv k="Invalidation">
                  {price(inv?.level)}
                  {invRule ? <span className="block text-[11px] text-muted">{invRule}</span> : null}
                </Kv>
                <Kv k="Point C">{price(selected?.pivots?.C?.price)}</Kv>
                <Kv k="Point D">{num(selected?.pivots?.D?.price) ? price(selected.pivots.D.price) : `Target ${price(prz?.prz_mid)}`}</Kv>
              </div>
              {num(targets?.t1) || num(targets?.t2) ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(["t1", "t2"] as const).map((w) => (
                    <Kv key={w} k={targetLabel(w, targets?.leg)} hint={TARGETS_HINT}>
                      {price(targets?.[w])}
                      <span className="block text-[11px] text-muted">{num(obj(targets?.[`${w}_reached`])?.idx) ? "reached" : "not reached"}</span>
                    </Kv>
                  ))}
                </div>
              ) : null}
              {disjoint ? (
                <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">{disjoint}</div>
              ) : null}
              <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] text-muted">
                Non-execution telemetry: geometric patterns run strictly in `{mode}` mode on closed `{tfLabel}` feed candles without altering ENGINE hashes or Omega execution.
              </div>
            </div>
          </Panel>
        </div>
      ) : null}
    </Page>
  );
}

/** No answer yet (loading), or a failed first read: PollBody shows the error with its Retry now control. */
export function HarmonicsUnread({ poll, switches }: { poll: Poll; switches?: ReactNode }) {
  return (
    <Page heading={<Heading />} switches={switches}>
      <Panel title="Harmonics" icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}>
        <PollBody poll={poll} skeleton={4} empty={<Empty when="XABCD harmonic patterns read 160 closed feed bars.">No harmonic patterns view yet</Empty>}>{null}</PollBody>
      </Panel>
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

  const s = useHarmonicsState(harmonics.data, mark.dim);
  // The page's switch card under the heading in every state. HarmonicsUnread and HarmonicsBody have no hooks and are
  // called as functions with the picks held here, so the page root stays one Page and the card is not remounted when
  // the first answer lands.
  const switches = <SwitchCard page="harmonics" id="harmonics-switches" title="Switches" />;
  // No answer yet, or a failed first read: PollBody shows the loading state, or the error with its Retry now control.
  if (harmonics.data == null) return HarmonicsUnread({ poll: harmonics, switches });
  return HarmonicsBody({ d: harmonics.data, poll: harmonics, s, switches });
}
