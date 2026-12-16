// Technical › Algo Labs (xauusd#903; the redesign, mockup 2, 2026-12-10), two tabs (owner 2026-12-10: a cockpit, the
// records on their own tab). Cockpit (#/algo-labs): the 5m chart first, exactly as it was before the redesign (owner
// 2026-12-10: "kembalikan chart seperti semula apa adanya tempatkan paling atas"; its overlays keep their price labels),
// then the instruments and the switch rack (components/AlgoCockpit.tsx). Records (#/algo-labs/records): the signal now,
// the paper ledger, the Omega PM shadow (#/algo-labs/pm-shadow lands there), and the supporting analysis (order-block
// volume by pattern, targets above and below, market noise now), collapsed. Nothing here places an order or reaches the
// decision engine or Omega; this file writes nothing (the rack's switch change is its own, in the component).
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import clsx from "clsx";
import type { Time } from "lightweight-charts";
import { CandlestickChart, ChevronRight, FlaskConical, Radio } from "lucide-react";
import { Badge, Hint, Panel, PollBody } from "../components/ui";
import { PM_SHADOW_ANCHOR, PmShadowSection } from "../components/PmShadowSection";
import { AlgoCockpit } from "../components/AlgoCockpit";
import { AlgoPaperLedger, NoiseGlyph } from "../components/AlgoPaperLedger";
import IntelChart, { closeText, type IntelBar, type IntelMarker } from "../components/IntelChart";
import { usePoll, type Poll } from "../lib/usePoll";
import { useFeedTickData } from "../lib/liveTick";
import { CHIP, T, type Tone } from "../lib/tokens";
import { ALGO_LABS_READS, arr, intelGet, num, obj, str } from "../lib/intel";
import { utcClockOf } from "../lib/entryZone";
import {
  CHECK_WORD, PATTERNS, PATTERN_KEYS, ageText, atrText, checkStatus, checksVerdict, distText, levelR, noiseOf,
  pctText, rText, regimeWord, sourceWord, obSideWord, HTF_TAG, HTF_ZONE_HINT,
} from "../lib/algoLabs";
import type { ChartZone } from "../lib/zones-primitive";
import type { ChartLine } from "../lib/lines-primitive";
import type { ChartBox } from "../lib/boxes-primitive";

export type AlgoTick = {
  symbol?: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  at_ms: number;
  source?: string;
};

type AlgoLayer = "ob" | "amd" | "orb" | "harmonics" | "patterns" | "pools" | "targets" | "plan";
const LAYER_ITEMS: { id: AlgoLayer; label: string }[] = [
  { id: "ob", label: "OB Volume" },
  { id: "amd", label: "AMD Cycle" },
  { id: "orb", label: "ORB" },
  { id: "harmonics", label: "Harmonics" },
  { id: "patterns", label: "Chart Patterns" },
  { id: "pools", label: "Liquidity" },
  { id: "targets", label: "Targets" },
  { id: "plan", label: "Sim Plan" },
];

/** The supporting sections, collapsed by default. */
export type SupportKey = "ob" | "targets" | "noise";

const fmtPrice = (x: unknown): string => (num(x) ? x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
const dirText = (d: unknown): { text: string; tone: Tone } =>
  d === 1 ? { text: "▲ up", tone: "bull" } : d === -1 ? { text: "▼ down", tone: "bear" } : { text: "· flat", tone: "neutral" };
const TONE_TEXT: Record<string, string> = { bull: "text-bull", bear: "text-bear", neutral: "text-neutral" };

function VolumeShareBar({ label, buyPct }: { label: string; buyPct: unknown }) {
  const b = num(buyPct) ? Math.max(0, Math.min(1, buyPct)) : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-fg-2">{label}</span>
        <span className="mono text-fg">{b != null ? `B ${Math.round(b * 100)}% · S ${Math.round((1 - b) * 100)}%` : "no volume"}</span>
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded-sm bg-white/10">
        {b != null ? (
          <>
            <span className="h-full bg-bull-fill" style={{ width: `${(b * 100).toFixed(1)}%` }} />
            <span className="h-full bg-bear-fill" style={{ width: `${((1 - b) * 100).toFixed(1)}%` }} />
          </>
        ) : null}
      </div>
    </div>
  );
}

/** How long ago an OB formed, for a box whose origin is older than where the chart starts drawing it ("2d 4h", "7h"). */
function obAgeText(seconds: number): string {
  const h = Math.max(0, Math.round(seconds / 3600));
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h`;
}

function overlapRatio(a: { low: number; high: number }, b: { low: number; high: number }): number {
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  if (inter <= 0) return 0;
  const minSpan = Math.min(a.high - a.low, b.high - b.low);
  return minSpan > 0 ? inter / minSpan : 1;
}

/**
 * The chart's drawings. No label carries a price (owner rule, 2026-12-10): a level reads in ATR from the reference price
 * or, for the paper plan, in R. The price axis is the only place a price shows.
 */
export function buildAlgoOverlays(d: any, bars: IntelBar[], layers: Set<AlgoLayer>) {
  const zones: ChartZone[] = [];
  const boxes: ChartBox[] = [];
  const lines: ChartLine[] = [];
  const planLines: ChartLine[] = [];
  const markers: IntelMarker[] = [];
  const fit: number[] = [];

  const lastBar = bars.length ? bars[bars.length - 1] : null;
  const lastBarTime = lastBar ? lastBar.time : null;
  const refPrice = num(d?.price) ? d.price : lastBar?.close ?? null;
  const atr = num(d?.atr_5m) && d.atr_5m > 0 ? d.atr_5m : 5;
  const obMinStart = bars.length ? bars[Math.max(0, bars.length - 75)].time : null;
  const poolStart = bars.length ? bars[Math.max(0, bars.length - 22)].time : null;
  const targetStart = bars.length ? bars[Math.max(0, bars.length - 14)].time : null;
  const drawnTargetPrices: number[] = [];

  // 1. Clean Non-Overlapping OB Zones (max 5 closest/strongest; compact right-side Buy%/Sell% meter + boundaries)
  if (layers.has("ob")) {
    const rawObs = arr(d?.ob_zones).filter((z) => num(z?.low) && num(z?.high) && z.high > z.low);
    const ranked = [...rawObs].sort((a, b) => {
      const aActive = (a.volume_pattern && a.volume_pattern !== "neutral" ? 0 : 1) + (a.state === "active" ? 0 : 0.4) + ((a.mitigation_pct ?? 0) >= 0.9 ? 0.5 : 0);
      const bActive = (b.volume_pattern && b.volume_pattern !== "neutral" ? 0 : 1) + (b.state === "active" ? 0 : 0.4) + ((b.mitigation_pct ?? 0) >= 0.9 ? 0.5 : 0);
      if (aActive !== bActive) return aActive - bActive;
      const distA = refPrice != null ? Math.abs(((a.low + a.high) / 2) - refPrice) : 0;
      const distB = refPrice != null ? Math.abs(((b.low + b.high) / 2) - refPrice) : 0;
      return distA - distB;
    });
    const picked: any[] = [];
    for (const z of ranked) {
      if (picked.length >= 5) break;
      if (refPrice != null && Math.abs(((z.low + z.high) / 2) - refPrice) > 14 * atr) continue;
      if (picked.some((p) => overlapRatio(p, z) > 0.35)) continue;
      picked.push(z);
    }
    for (const z of picked) {
      const vp = str(z?.volume_pattern) ?? "neutral";
      const isDiv = vp.includes("divergence");
      const isBull = z?.pattern_dir === 1 || z?.side === "demand" || z?.side === "demand_breaker";
      const color = isDiv ? (isBull ? T.okFill : T.lateFill) : (isBull ? T.bullFill : T.bearFill);
      const text = isDiv ? (isBull ? T.ok : T.late) : (isBull ? T.bull : T.bear);
      const shortTag =
        vp === "support_confluence"
          ? "SUP"
          : vp === "resistance_confluence"
            ? "RES"
            : vp === "bearish_divergence"
              ? "BEAR DIV"
              : vp === "bullish_divergence"
                ? "BULL DIV"
                : obSideWord(z?.side) ?? "OB";
      const bPct = num(z?.formation_buy_pct) ? z.formation_buy_pct : null;
      const volText = bPct != null ? `B ${Math.round(bPct * 100)}% / S ${Math.round((1 - bPct) * 100)}%` : "no vol";
      const fromTime = num(z?.origin_time_s) && obMinStart != null ? Math.max(z.origin_time_s, obMinStart) : obMinStart;
      // An OB older than the drawn window still runs from the left edge to now; its label keeps the real origin's age.
      const rawOrigin = num(z?.origin_raw_s) ? z.origin_raw_s : null;
      const ageTag = rawOrigin != null && fromTime != null && lastBarTime != null && rawOrigin < Number(fromTime) ? ` · ${obAgeText(Number(lastBarTime) - rawOrigin)} ago` : "";
      zones.push({
        low: z.low,
        high: z.high,
        color,
        alpha: 0.06,
        outline: z?.state === "breaker",
        dash: isDiv ? [4, 3] : undefined,
        ...(fromTime != null ? { from: fromTime as Time } : {}),
        label: `${shortTag}${z?.sd_confirmed ? ` ${HTF_TAG}` : ""}${ageTag}`,
        text,
        vol: {
          text: volText,
          buy: bPct,
          share: null,
          shareText: "",
          partial: false,
          buyColor: T.bullFill,
          sellColor: T.bearFill,
          text2: T.fg2,
          fullZone: true,
          highText: fmtPrice(z.high),
          lowText: fmtPrice(z.low),
        },
      });
      // Only include nearby OBs (<= 6 ATR) in autoscale fit so 5m candles never get squished vertically.
      if (refPrice == null || Math.abs(((z.low + z.high) / 2) - refPrice) <= 6 * atr) {
        fit.push(z.low, z.high);
      }
    }
  }

  // 1b. AMD Cycle Overlay (Accumulation box via BoxesPrimitive + short bounded Sweep/MSS/FVG; never stretched to axis)
  if (layers.has("amd")) {
    const amd = obj(d?.amd_draw);
    const acc = obj(amd?.accumulation);
    const amdDir = amd?.direction === 1 ? 1 : amd?.direction === -1 ? -1 : 0;
    if (acc && num(acc.from_s) && num(acc.to_s) && num(acc.high) && num(acc.low)) {
      boxes.push({
        from: acc.from_s as Time,
        to: acc.to_s as Time,
        until: (num(acc.until_s) ? acc.until_s : acc.to_s) as Time,
        high: acc.high,
        low: acc.low,
        mid: num(acc.mid) ? acc.mid : null,
        label: `AMD Acc (${str(amd?.state) ?? "ACC"})`,
        broken: amdDir === 1 ? "low" : amdDir === -1 ? "high" : null,
        brokenColor: amdDir === 1 ? T.bullFill : amdDir === -1 ? T.bearFill : undefined,
        alpha: 0.9,
      });
    }
    const sweep = obj(amd?.sweep);
    if (sweep && num(sweep.time_s) && num(sweep.to_s) && num(sweep.price) && sweep.to_s > sweep.time_s) {
      lines.push({
        from: sweep.time_s as Time,
        to: sweep.to_s as Time,
        p0: sweep.price,
        p1: sweep.price,
        color: T.lateFill,
        alpha: 0.85,
        width: 1.25,
        dash: [4, 3],
        label: `AMD Sweep ${fmtPrice(sweep.price)}`,
        text: T.late,
        place: "start",
      });
    }
    const mss = obj(amd?.mss);
    if (mss && num(mss.time_s) && num(mss.to_s) && num(mss.price) && mss.to_s > mss.time_s) {
      lines.push({
        from: mss.time_s as Time,
        to: mss.to_s as Time,
        p0: mss.price,
        p1: mss.price,
        color: T.okFill,
        alpha: 0.88,
        width: 1.5,
        label: `AMD MSS ${fmtPrice(mss.price)}`,
        text: T.ok,
        place: "start",
      });
    }
    const fvg = obj(amd?.fvg);
    if (fvg && num(fvg.from_s) && num(fvg.to_s) && num(fvg.low) && num(fvg.high)) {
      zones.push({
        low: fvg.low,
        high: fvg.high,
        color: amdDir === -1 ? T.bearFill : T.bullFill,
        alpha: 0.12,
        from: fvg.from_s as Time,
        to: fvg.to_s as Time,
        label: "AMD FVG",
        text: amdDir === -1 ? T.bear : T.bull,
      });
    }
  }

  // 1c. Opening Range (ORB) Boxes (London & New York 3x15m boxes projected cleanly via BoxesPrimitive)
  if (layers.has("orb")) {
    for (const s of arr(d?.orb_draw?.sessions)) {
      if (!num(s?.from_s) || !num(s?.to_s) || !num(s?.high) || !num(s?.low)) continue;
      const brk = obj(s?.breakout);
      const way = str(brk?.way);
      const broken = way === "up" ? "high" : way === "down" ? "low" : null;
      const brokenColor =
        brk?.invalidated === true
          ? T.offFill
          : way === "up"
            ? T.bullFill
            : way === "down"
              ? T.bearFill
              : undefined;
      const wTxt = num(s?.width_atr) ? ` · ${s.width_atr} ATR` : "";
      boxes.push({
        from: s.from_s as Time,
        to: s.to_s as Time,
        until: (num(s.until_s) ? s.until_s : s.to_s) as Time,
        high: s.high,
        low: s.low,
        mid: num(s.mid) ? s.mid : null,
        label: `ORB ${str(s?.session) ?? ""}${wTxt}${s?.status === "window_over" ? " (ended)" : ""}`,
        broken,
        brokenColor,
        alpha: s?.status === "window_over" ? 0.65 : 0.95,
      });
      if (brk && num(brk.bar_s) && (way === "up" || way === "down")) {
        markers.push({
          time: brk.bar_s,
          above: way === "down",
          color: brokenColor ?? T.okFill,
          shape: "circle",
        });
      }
    }
  }

  // 2. Real Harmonic Pattern Geometry (deduplicated per X-B-C swing so identical pivots never stack labels)
  if (layers.has("harmonics")) {
    const seenSwing = new Set<string>();
    const pickedHarmonics: any[] = [];
    for (const h of arr(d?.harmonics_draw)) {
      const pv = obj(h?.pivots);
      const key = `${h?.direction ?? 0}:${pv?.B?.time ?? "x"}:${pv?.C?.time ?? "x"}`;
      if (seenSwing.has(key)) continue;
      seenSwing.add(key);
      pickedHarmonics.push(h);
      if (pickedHarmonics.length >= 2) break;
    }
    for (const h of pickedHarmonics) {
      const dir = h?.direction === 1 ? 1 : -1;
      const color = dir > 0 ? T.bullFill : T.bearFill;
      const text = dir > 0 ? T.bull : T.bear;
      const forming = h?.forming === true;
      const tag = `${str(h?.name) ?? "Harmonic"} (${dir > 0 ? "Bull" : "Bear"} · ${forming ? "forming" : "fit"})`;
      let labeled = false;
      for (const leg of arr(h?.legs)) {
        if (!num(leg?.from_s) || !num(leg?.to_s) || !num(leg?.p0) || !num(leg?.p1)) continue;
        lines.push({
          from: leg.from_s as Time,
          to: leg.to_s as Time,
          p0: leg.p0,
          p1: leg.p1,
          color,
          alpha: leg.projected ? 0.75 : 0.92,
          width: 2,
          dash: leg.projected ? [5, 4] : undefined,
          ...(!labeled ? { label: tag, text, place: "start" as const } : {}),
        });
        labeled = true;
      }
      for (const dg of arr(h?.diagonals)) {
        if (!num(dg?.from_s) || !num(dg?.to_s) || !num(dg?.p0) || !num(dg?.p1)) continue;
        lines.push({
          from: dg.from_s as Time,
          to: dg.to_s as Time,
          p0: dg.p0,
          p1: dg.p1,
          color: T.fg2,
          alpha: 0.35,
          width: 1,
          dash: [3, 4],
        });
      }
      const prz = obj(h?.prz);
      if (prz && num(prz.low) && num(prz.high) && num(prz.from_s) && num(prz.to_s)) {
        zones.push({
          low: prz.low,
          high: prz.high,
          color,
          alpha: 0.1,
          outline: true,
          dash: [4, 3],
          from: prz.from_s as Time,
          to: prz.to_s as Time,
          label: `PRZ · ${str(h?.name) ?? "XABCD"}`,
          text,
        });
      }
      if (num(h?.t_from_s) && num(h?.t_to_s) && h.t_to_s > h.t_from_s) {
        if (num(h?.t1)) {
          lines.push({
            from: h.t_from_s as Time,
            to: h.t_to_s as Time,
            p0: h.t1,
            p1: h.t1,
            color: T.okFill,
            alpha: 0.85,
            width: 1.25,
            dash: [3, 3],
            label: `Harm T1 ${fmtPrice(h.t1)}`,
            text: T.ok,
            place: "start",
          });
          drawnTargetPrices.push(h.t1);
        }
        if (num(h?.t2)) {
          lines.push({
            from: h.t_from_s as Time,
            to: h.t_to_s as Time,
            p0: h.t2,
            p1: h.t2,
            color: T.okFill,
            alpha: 0.65,
            width: 1,
            dash: [2, 3],
            label: `Harm T2 ${fmtPrice(h.t2)}`,
            text: T.ok,
            place: "start",
          });
          drawnTargetPrices.push(h.t2);
        }
      }
      const pv = obj(h?.pivots);
      if (pv) {
        const pushM = (pt: any, above: boolean, shape?: "circle") => {
          if (num(pt?.time)) markers.push({ time: pt.time, above, color, ...(shape ? { shape } : {}) });
        };
        pushM(pv.X, dir < 0);
        pushM(pv.A, dir > 0);
        pushM(pv.B, dir < 0);
        pushM(pv.C, dir > 0);
        pushM(pv.D, dir < 0, "circle");
      }
    }
  }

  // 3. Real Chart Pattern Geometry (sloped upper & lower boundary lines + short bounded target; never stretched to axis)
  if (layers.has("patterns")) {
    for (const p of arr(d?.chart_patterns_draw).slice(0, 2)) {
      const forming = p?.status === "forming";
      const dir = p?.direction === 1 ? 1 : p?.direction === -1 ? -1 : 0;
      const color = forming ? T.lateFill : dir > 0 ? T.bullFill : dir < 0 ? T.bearFill : T.neutralFill;
      const text = forming ? T.late : dir > 0 ? T.bull : dir < 0 ? T.bear : T.fg2;
      const glyph = dir > 0 ? "▲" : dir < 0 ? "▼" : "◇";
      const lbl = `${glyph} ${str(p?.name) ?? "Pattern"} (${forming ? "forming" : "fit"})`;
      const ul = obj(p?.upper_line);
      const ll = obj(p?.lower_line);
      if (ul && num(ul.from_s) && num(ul.to_s) && num(ul.p0) && num(ul.p1)) {
        lines.push({
          from: ul.from_s as Time,
          to: ul.to_s as Time,
          p0: ul.p0,
          p1: ul.p1,
          color,
          alpha: 0.92,
          width: 1.75,
          dash: forming ? [6, 4] : undefined,
          label: lbl,
          text,
          place: "start",
        });
      }
      if (ll && num(ll.from_s) && num(ll.to_s) && num(ll.p0) && num(ll.p1)) {
        lines.push({
          from: ll.from_s as Time,
          to: ll.to_s as Time,
          p0: ll.p0,
          p1: ll.p1,
          color,
          alpha: 0.92,
          width: 1.75,
          dash: forming ? [6, 4] : undefined,
          ...(!ul ? { label: lbl, text, place: "start" as const } : {}),
        });
      }
      if (num(p?.target_from_s) && num(p?.target_to_s) && p.target_to_s > p.target_from_s) {
        if (!forming && num(p?.target)) {
          lines.push({
            from: p.target_from_s as Time,
            to: p.target_to_s as Time,
            p0: p.target,
            p1: p.target,
            color,
            alpha: 0.85,
            width: 1.25,
            dash: [2, 3],
            label: `Pat TP ${fmtPrice(p.target)}`,
            text,
            place: "start",
          });
          drawnTargetPrices.push(p.target);
        }
      }
    }
  }

  // 4. Compact Bounded Liquidity Pools (nearest 1 EQH above + 1 EQL below within 10 ATR)
  if (layers.has("pools") && poolStart != null && lastBarTime != null && lastBarTime > poolStart) {
    const validPools = arr(d?.intact_pools).filter((p) => num(p?.price) && (refPrice == null || Math.abs(p.price - refPrice) <= 10 * atr));
    const nearestHigh = validPools.find((p) => String(p.kind ?? "").toUpperCase().includes("H"));
    const nearestLow = validPools.find((p) => String(p.kind ?? "").toUpperCase().includes("L"));
    for (const p of [nearestHigh, nearestLow].filter(Boolean)) {
      const isHigh = String(p.kind ?? "").toUpperCase().includes("H");
      lines.push({
        from: poolStart as Time,
        to: lastBarTime as Time,
        p0: p.price,
        p1: p.price,
        color: isHigh ? T.lateFill : T.okFill,
        alpha: 0.72,
        width: 1,
        dash: [2, 3],
        label: `${p.kind} ${fmtPrice(p.price)} (${p.touches ?? 2}t)`,
        text: isHigh ? T.late : T.ok,
        place: "start",
      });
    }
  }

  // 5. Compact Bounded Target Confluence Markers (top 1 above + top 1 below, deduplicated)
  if (layers.has("targets") && targetStart != null && lastBarTime != null && lastBarTime > targetStart) {
    const pickBest = (list: any[]) => list.find((t) => num(t?.price) && (t.confluence_count ?? 1) >= 2) ?? list[0];
    const tAll = [pickBest(arr(d?.target_confluence?.above)), pickBest(arr(d?.target_confluence?.below))].filter(Boolean);
    for (const t of tAll) {
      if (!num(t?.price)) continue;
      if (drawnTargetPrices.some((px) => Math.abs(px - t.price) < 0.8)) continue;
      const tags: string[] = [];
      if (t.has_harmonic) tags.push("Harm");
      if (t.has_chart_pattern) tags.push("Pat");
      const lbl = `TP ${fmtPrice(t.price)} · x${t.confluence_count ?? 1}${tags.length ? ` (${tags.join("+")})` : ""}`;
      lines.push({
        from: targetStart as Time,
        to: lastBarTime as Time,
        p0: t.price,
        p1: t.price,
        color: T.shadowFill,
        alpha: 0.8,
        width: 1.25,
        dash: [4, 3],
        label: lbl,
        text: T.shadow,
        place: "start",
      });
    }
  }

  // 6. Active Paper Position OR Opt-in Simulation Plan (entry / SL / TP1 / TP2 with axis tags)
  if (layers.has("plan")) {
    const active = obj(d?.paper?.active_trade);
    const p = obj(d?.evaluation?.plan);
    if (active && num(active.entry_price) && num(active.current_stop) && num(active.tp1_price)) {
      const isMicro = active.mgmt_model === "micro_lot_v1";
      const isTrailed = Boolean(active.partial_taken) && Math.abs(active.current_stop - active.entry_price) > 0.05;
      const slLabel = isTrailed ? (isMicro ? "Paper SL+ (lock/trail)" : "Paper SL (5m Trail)") : active.be_moved ? "Paper SL (BE)" : "Paper SL";
      const tp1Label = isMicro
        ? `Paper TP1${active.partial_taken ? " ✓ SL+ lock" : " (0.01 hybrid)"}`
        : `Paper TP1${active.partial_taken ? " ✓ 50%" : " (50%)"}`;
      const tpExt = num(active.tp_extensions) && active.tp_extensions > 0 ? active.tp_extensions : 0;
      planLines.push(
        { p0: active.entry_price, p1: active.entry_price, color: T.okFill, width: 1.5, label: `Paper ${active.side} (${active.status})`, text: T.ok, place: "level", tag: true },
        { p0: active.current_stop, p1: active.current_stop, color: active.be_moved ? T.okFill : T.bearFill, width: 1.5, dash: [3, 3], label: slLabel, text: active.be_moved ? T.ok : T.bear, place: "level", tag: true },
        { p0: active.tp1_price, p1: active.tp1_price, color: T.bullFill, width: 1.5, dash: [3, 3], label: tp1Label, text: T.bull, place: "level", tag: true },
      );
      if (num(active.tp2_price)) {
        planLines.push({ p0: active.tp2_price, p1: active.tp2_price, color: T.bullFill, alpha: 0.65, width: 1, dash: [2, 3], label: tpExt > 0 ? `Paper TP${tpExt + 2} (extended)` : isMicro ? "Paper TP2 (hard TP)" : "Paper TP2 (runner)", text: T.bull, place: "level", tag: true });
      }
      fit.push(active.entry_price, active.current_stop, active.tp1_price);
    } else if (p && num(p.entry) && num(p.stop) && num(p.tp1)) {
      planLines.push(
        { p0: p.entry, p1: p.entry, color: T.okFill, width: 1.5, label: `Sim ${p.order_type ?? "LIMIT"} Entry`, text: T.ok, place: "level", tag: true },
        { p0: p.stop, p1: p.stop, color: T.bearFill, width: 1.5, dash: [3, 3], label: `Sim SL${p.sl_liquidity_buffered ? " (pool buf)" : ""}`, text: T.bear, place: "level", tag: true },
        { p0: p.tp1, p1: p.tp1, color: T.bullFill, width: 1.5, dash: [3, 3], label: `Sim TP1 (${p.net_rrr ?? "—"}R)`, text: T.bull, place: "level", tag: true },
      );
      fit.push(p.entry, p.stop, p.tp1);
    }
  }

  return { zones, boxes, lines, planLines, markers, fit };
}

function Page({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{children}</div>;
}

function Cell({ k, children, className }: { k: string; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex min-w-0 flex-col gap-0.5", className)}>
      <span className="text-[11px] text-muted">{k}</span>
      <span className="mono break-words text-[12.5px] text-fg">{children}</span>
    </div>
  );
}

/** The now strip: the 5m signal, the trend on three timeframes and the seven checks, in one card. */
function NowStrip({ data }: { data: any }) {
  const reading = obj(data?.evaluation?.reading);
  const plan = obj(data?.evaluation?.plan);
  const rf = obj(plan?.r_form);
  const guard = obj(data?.evaluation?.ea_guard);
  const throttle = obj(data?.paper?.equity_throttle);
  const vetoSide = str(data?.evaluation?.veto_side);
  const action = str(reading?.action) ?? "WAIT";
  const pattern = PATTERNS[str(reading?.candidate_pattern) ?? ""];
  const dir = rf?.side === "SELL" ? -1 : 1;
  const entryAway = num(rf?.entry_dist_atr) ? -rf.entry_dist_atr * dir : null;
  const verdict = checksVerdict(data?.validators);
  const mtf = obj(data?.mtf);
  const r2 = mtf?.trend_5m?.reading?.trend_strength_r2;
  const lei = obj(mtf?.lei_h4);
  const leiWord = lei?.reading?.active ? str(lei.reading.bias) ?? "active" : str(lei?.mode) === "off" ? "off" : "idle";
  const lastClose = num(data?.last_close_s) ? data.last_close_s * 1000 : null;
  return (
    <section className="glass grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]" data-now-strip>
      <div className="flex min-w-0 flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="panel-title flex items-center gap-2">Signal now · 5m<Hint text="The engine's reading of the last closed 5m bar and the paper plan it would place. Signals evaluate on closed bars only; the forming bar never triggers." /></h2>
          <span className="mono rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-fg-2">{lastClose != null ? `closed bar ${utcClockOf(lastClose - 300_000)} UTC` : "no closed bar"}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={clsx("mono inline-flex items-center rounded-md border px-2.5 py-1 text-[14px] font-semibold", CHIP[action === "BUY" ? "bull" : action === "SELL" ? "bear" : "neutral"])}>
            {action === "BUY" ? "▲ BUY" : action === "SELL" ? "▼ SELL" : "· WAIT"}
          </span>
          {pattern ? <Badge tone="plain">{pattern.label}</Badge> : null}
          {reading?.sd_confirmed ? <Badge tone="ok">HTF zone confirms</Badge> : null}
          {vetoSide ? <Badge tone="fault">Veto {vetoSide}</Badge> : null}
        </div>
        {plan ? (
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Cell k="Order · expires">{str(plan.order_type) ?? "—"} · {num(plan.ttl_bars_5m) ? `${plan.ttl_bars_5m} bars` : "—"}</Cell>
            <Cell k="Risk · net reward">{num(plan.risk_pct) ? `${plan.risk_pct}%` : "—"} · {levelR(plan.net_rrr)}</Cell>
            <Cell k="Stop distance">{atrText(rf?.stop_atr, 2)}{plan.sl_liquidity_buffered ? <span className="text-fg-2"> (pool buffer)</span> : null}</Cell>
            <Cell k="TP1 · TP2">{levelR(rf?.tp1_r)} · {levelR(rf?.tp2_r)}</Cell>
            <Cell k="Entry">{entryAway == null ? "—" : entryAway === 0 ? "at price" : `${distText(entryAway)} price`}</Cell>
            <Cell k="Reason"><span className="text-fg-2">{str(reading?.reason) ?? "—"}</span></Cell>
          </div>
        ) : (
          <p className="text-[12px] text-fg-2">No paper plan on this bar{str(reading?.reason) ? <> · <span className="mono">{reading?.reason}</span></> : null}.</p>
        )}
        {guard ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={guard.session?.blocked ? "fault" : "ok"}>{str(guard.session?.label) ?? "Session"}{guard.session?.blocked ? " · closed" : ""}</Badge>
            <Badge tone={guard.daily_loss_ok === false ? "fault" : "plain"}>Today {num(guard.daily_r) && guard.daily_r !== 0 ? rText(guard.daily_r) : "0R"}</Badge>
            <Badge tone={guard.cooldown_ok === false ? "late" : "plain"}>{guard.cooldown_ok === false ? "Cooldown" : "No cooldown"}</Badge>
            <Badge tone="plain">{guard.position_slot_free === false ? "1 position open" : "Slot free"}</Badge>
            {throttle?.active ? <Badge tone="late">Equity throttle ×{num(throttle.multiplier) ? throttle.multiplier : 0.5}</Badge> : null}
          </div>
        ) : null}
        <span className="text-[11px] text-fg-2">TP1 0.01 hybrid · breakeven at +1R · ATR and 5m trail · TP extend</span>
      </div>

      <div className="flex min-w-0 flex-col gap-2.5 border-t border-white/8 p-4 lg:border-l lg:border-t-0">
        <h2 className="panel-title flex items-center gap-2">Trend across timeframes<Hint text="Swing direction and where price sits in each timeframe's dealing range: discount below the middle, premium above." /></h2>
        <div className="grid grid-cols-3 gap-2">
          {(["5m", "15m", "1H"] as const).map((tf) => {
            const info = obj(mtf?.[tf]);
            const d = dirText(info?.swing_dir);
            const pd = num(info?.pd_pct) ? Math.max(0, Math.min(100, info.pd_pct)) : null;
            return (
              <div key={tf} className="flex min-w-0 flex-col gap-1 rounded-lg border border-white/10 bg-white/3 px-2.5 py-2" data-tf={tf}>
                <span className="text-[11px] text-muted">{tf}</span>
                <span className={clsx("text-[13px] font-semibold", info?.available === false ? "text-muted" : TONE_TEXT[d.tone])}>{info?.available === false ? "no read" : d.text}</span>
                <span className="truncate text-[11px] text-fg-2">{str(info?.location) ?? "—"}{pd != null ? ` ${Math.round(pd)}%` : ""}</span>
                <span className="relative mt-0.5 h-1 rounded-full bg-white/8" aria-hidden>
                  <span className="absolute left-1/2 top-[-2px] h-2 w-px bg-white/25" />
                  {pd != null ? <span className="absolute top-[-3px] h-2.5 w-0.5 rounded bg-fg" style={{ left: `${pd}%` }} /> : null}
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-[11.5px] leading-relaxed text-fg-2">
          Distances on this page are in 5m ATR or R, never price · trend fit R²(72) <span className="mono text-fg">{num(r2) ? `${Math.round(r2 * 100)}%` : "—"}</span>{" "}
          <span className="mono">({str(mtf?.trend_5m?.mode) ?? "off"}{mtf?.trend_5m?.fed ? "" : ", not used"})</span> · LEI H4 <span className="mono text-fg">{leiWord}</span> <span className="mono">({str(lei?.mode) ?? "off"}, not used)</span>
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-2 border-t border-white/8 p-4 lg:border-l lg:border-t-0">
        <h2 className="panel-title flex items-center gap-2">Checks on the signal<Hint text="Seven independent checks on the 5m signal. A block stops the plan; a caution lowers its size; a boost adds confluence. Price projection stays off until it is calibrated." /></h2>
        <p className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
          <strong className={clsx("text-[13px] font-semibold", verdict.tone === "fault" ? "text-fault" : verdict.tone === "ok" ? "text-ok" : "text-fg-2")}>{verdict.head}</strong>
          <span className="text-fg-2">{verdict.counts}</span>
        </p>
        <ul className="flex flex-col gap-1">
          {arr(data?.validators).map((v, i) => {
            const st = checkStatus(v?.status);
            return (
              <li key={str(v?.id) ?? i} className="flex items-center justify-between gap-2 text-[12px]">
                <span className="inline-flex min-w-0 items-center gap-2 text-fg">
                  <span className={clsx("h-1.5 w-1.5 shrink-0 rounded-full", st.tone === "ok" ? "bg-ok-fill" : st.tone === "late" ? "bg-late-fill" : st.tone === "fault" ? "bg-fault-fill" : "bg-off-fill")} />
                  <span className="truncate" title={`${str(v?.label) ?? ""} · ${str(v?.detail) ?? ""}`}>{CHECK_WORD[str(v?.id) ?? ""] ?? str(v?.label) ?? "check"}</span>
                </span>
                <Badge tone={st.tone}>{st.word}</Badge>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** One collapsible supporting section: its summary line reads on its own while closed. */
function Support({ id, title, icon, badge, summary, open, onToggle, children }: { id: SupportKey; title: string; icon?: ReactNode; badge?: ReactNode; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="glass" data-support={id}>
      <button type="button" aria-expanded={open} aria-controls={`al-support-${id}`} onClick={onToggle}
        className="flex min-h-[44px] w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left">
        <ChevronRight className={clsx("h-3.5 w-3.5 shrink-0 text-muted transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        {icon}
        <span className="text-[13.5px] font-semibold text-fg">{title}</span>
        {badge}
        <span className="min-w-0 text-[12px] text-fg-2">{summary}</span>
      </button>
      {open ? <div id={`al-support-${id}`} className="px-4 pb-4">{children}</div> : null}
    </section>
  );
}

/**
 * The 5m chart as it was before the redesign (owner 2026-12-10: "kembalikan chart seperti semula apa adanya
 * tempatkan paling atas"): the same panel, layer chips, overlays with their labels, plan lines and footer, verbatim
 * from the page before #954, at the top of the page.
 */
const AlgoChartPanel = memo(function AlgoChartPanel({ data, poll, hasTick, bars }: { data: any; poll?: Poll; hasTick: boolean; bars: IntelBar[] }) {
  const [layers, setLayers] = useState<Set<AlgoLayer>>(
    () => new Set<AlgoLayer>(["ob", "amd", "orb", "harmonics", "patterns", "pools", "targets", "plan"]),
  );
  const toggleLayer = (id: AlgoLayer) => {
    setLayers((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const overlays = useMemo(() => buildAlgoOverlays(data, bars, layers), [data, bars, layers]);
  const lastBar = bars.length ? bars[bars.length - 1] : null;
  const lastCloseLabel = lastBar ? closeText(lastBar.time, 300) : "—";
  const harmonicsCount = arr(data?.harmonics_draw).length;
  const patternsCount = arr(data?.chart_patterns_draw).length;
  const orbCount = arr(data?.orb_draw?.sessions).length;
  const amdState = str(data?.amd_draw?.state) ?? "NONE";
  const sdInfo = obj(data?.sd_streamline);
  const liqInfo = obj(data?.liquidity_streamline);
  return (
    <>
      {/* Row 2: Interactive 5m Algo Labs Chart */}
      <Panel
        className="backdrop-blur-none bg-obsidian-panel/95 [contain:layout_paint]"
        title={`Algo Labs Chart · 5m (${bars.length} closed bars${hasTick ? " + live forming bar" : ""})`}
        icon={<CandlestickChart className="h-3.5 w-3.5 text-ok" />}
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            {LAYER_ITEMS.map((item) => {
              const on = layers.has(item.id);
              const suffix =
                item.id === "harmonics" && harmonicsCount > 0
                  ? ` (${harmonicsCount})`
                  : item.id === "patterns" && patternsCount > 0
                    ? ` (${patternsCount})`
                    : item.id === "orb" && orbCount > 0
                      ? ` (${orbCount})`
                      : item.id === "amd" && amdState !== "NONE" && amdState !== "INSUFFICIENT_DATA"
                        ? ` · ${amdState.slice(0, 4)}`
                        : "";
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleLayer(item.id)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${on ? CHIP.ok : CHIP.off}`}
                >
                  {item.label}{suffix}
                </button>
              );
            })}
          </div>
        }
      >
        <IntelChart
          poll={poll}
          bars={bars}
          zones={overlays.zones}
          boxes={overlays.boxes}
          lines={overlays.lines}
          plan={overlays.planLines}
          markers={overlays.markers}
          fit={overlays.fit}
          intervalS={300}
          lastClose={num(data?.last_close_s) ? data.last_close_s : null}
          caption="feed scale · XAUUSD · 5m"
          label="Algo Labs 5m chart with OB Volume, AMD Cycle, ORB, Harmonic XABCD, and Chart Pattern geometry"
          emptyTitle="No 5m closed bars yet"
          emptyWhen="Closed 5m candles load from SIGNAL_CACHE."
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>
            Last closed 5m bar: <span className="mono text-fg-2">{lastCloseLabel}</span>
            {hasTick ? <span className="ml-2 text-ok">· forming 5m bar updates live (signals evaluate on closed bars only)</span> : null}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1" data-htf-zones>
              HTF zones: <strong className="mono text-fg">{sdInfo?.external_boxes ?? 0}</strong> →{" "}
              <strong className="mono text-ok">{sdInfo?.confirmed_ob_count ?? 0}</strong> confirm an OB ·{" "}
              <strong className="mono text-fg-2">{sdInfo?.watch_only_count ?? 0}</strong> watch only
              <Hint text={HTF_ZONE_HINT} />
            </span>
            <span>·</span>
            <span>
              Liq L1/L2: <strong className="mono text-fg">{liqInfo?.l1_intact_count ?? 0}</strong> pools
              {num(liqInfo?.pdh) && num(liqInfo?.pdl) ? <span className="mono text-fg-2"> (PDH {fmtPrice(liqInfo.pdh)} / PDL {fmtPrice(liqInfo.pdl)})</span> : null}
              {" · "}Lens B <strong className={`mono ${liqInfo?.lens_b_healthy !== false ? "text-ok" : "text-bear"}`}>{liqInfo?.lens_b_healthy !== false ? "ok" : "block"}</strong>
            </span>
            <span>·</span>
            <span>
              AMD: <strong className="mono text-fg">{amdState}</strong>
            </span>
            <span>·</span>
            <span>
              ORB: <strong className="mono text-fg">{orbCount > 0 ? `${orbCount} sess` : "none"}</strong>
              {num(data?.orb_draw?.active_width_atr) ? <span className="mono text-fg-2"> ({data.orb_draw.active_width_atr} ATR)</span> : null}
            </span>
          </div>
        </div>
      </Panel>
    </>
  );
}, (a, b) => a.data === b.data && a.bars === b.bars && a.hasTick === b.hasTick && a.poll?.error === b.poll?.error && a.poll?.stale === b.poll?.stale && a.poll?.loading === b.poll?.loading);

function ObBody({ data }: { data: any }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[12px] text-fg-2">Buy and sell volume when each order block formed and when price came back to it. Distances are from price, in 5m ATR.</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {PATTERN_KEYS.map((key) => {
          const meta = PATTERNS[key];
          const items = arr(data?.ob_matrix?.[key]);
          return (
            <div key={key} className="flex min-w-0 flex-col gap-2 rounded-lg border border-white/10 bg-white/3 p-3" data-ob-cell={key}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <span className="text-[13px] font-semibold text-fg">{meta.label}</span>
                  <span className="text-[11.5px] text-fg-2">{meta.subtitle}</span>
                </div>
                <Badge tone="plain">{items.length}</Badge>
              </div>
              {items.length === 0 ? (
                <p className="text-[12px] text-fg-2">No active order block or breaker in this pattern now.</p>
              ) : (
                items.slice(0, 4).map((z, i) => (
                  <div key={`${key}-${i}`} className="flex flex-col gap-1.5 rounded-md border border-white/10 bg-panel px-2.5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="mono text-[12px] text-fg">{distText(z?.dist_atr)}</span>
                      <span className="flex flex-wrap items-center gap-1">
                        <Badge tone={z?.formation_source === "mt5" ? "ok" : "plain"}>{str(z?.formation_source) ?? "vol"}</Badge>
                        {z?.sd_confirmed ? <Badge tone="ok">HTF zone confirms</Badge> : null}
                        {z?.state === "breaker" ? <Badge tone="plain">breaker</Badge> : null}
                        <Badge tone="plain">mitigated {pctText(z?.mitigation_pct, 1)}</Badge>
                      </span>
                    </div>
                    <VolumeShareBar label="Formation" buyPct={z?.formation_buy_pct} />
                    <VolumeShareBar label={`Retest (${num(z?.retest_touches) ? z.retest_touches : 0} ${z?.retest_touches === 1 ? "touch" : "touches"})`} buyPct={z?.retest_buy_pct} />
                  </div>
                ))
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TargetsBody({ data }: { data: any }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {(["above", "below"] as const).map((side) => {
        const list = arr(data?.target_confluence?.[side]);
        return (
          <div key={side} className="flex min-w-0 flex-col gap-2" data-targets={side}>
            <div className="flex items-center justify-between gap-2">
              <span className={clsx("text-[13px] font-semibold", side === "above" ? "text-bull" : "text-bear")}>{side === "above" ? "▲ Above price" : "▼ Below price"}</span>
              <Badge tone="plain">{list.length} {list.length === 1 ? "cluster" : "clusters"}</Badge>
            </div>
            {list.length === 0 ? (
              <p className="text-[12px] text-fg-2">No target cluster on this side.</p>
            ) : (
              list.map((t, i) => (
                <div key={`${side}-${i}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-white/3 px-3 py-2 text-[12px]">
                  <span className="mono text-fg">{atrText(t?.dist_atr)}</span>
                  <span className="flex flex-wrap items-center gap-1">
                    <Badge tone="shadow">score {num(t?.confluence_score) ? t.confluence_score : "—"} · ×{num(t?.confluence_count) ? t.confluence_count : 1}</Badge>
                    {t?.has_harmonic ? <Badge tone="ok">harmonic</Badge> : null}
                    {t?.has_chart_pattern ? <Badge tone="late">pattern</Badge> : null}
                    {arr(t?.states).map((s) => <Badge key={String(s)} tone="plain">{String(s)}</Badge>)}
                  </span>
                  <span className="w-full truncate text-right text-fg-2 sm:w-auto">{arr(t?.sources).map(sourceWord).join(" · ")}</span>
                </div>
              ))
            )}
          </div>
        );
      })}
    </div>
  );
}

function NoiseBody({ noise }: { noise: unknown }) {
  const n = obj(noise);
  const hud = obj(n?.hud);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {(["5m", "15m", "1H"] as const).map((tf) => {
        const r = noiseOf(n, tf);
        return (
          <div key={tf} className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-white/10 bg-white/3 p-3" data-noise-tf={tf}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-fg">{tf}</span>
              <span className={clsx("inline-flex items-center gap-1.5 text-[12.5px]", r?.cls === "turbulent" ? "text-late" : "text-fg-2")}><NoiseGlyph cls={r?.cls ?? null} />{r ? r.cls : "no reading"}</span>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12px]">
              <dt className="text-fg-2">Efficiency</dt><dd className="mono">{r?.er != null ? r.er.toFixed(2) : "—"}</dd>
              <dt className="text-fg-2">Noise</dt><dd className="mono">{r?.noise != null ? r.noise.toFixed(2) : "—"} · rank {r?.pct != null ? pctText(r.pct, 1) : "—"}</dd>
              <dt className="text-fg-2">Regime</dt><dd>{regimeWord(r?.regime)}</dd>
            </dl>
          </div>
        );
      })}
      <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-white/10 bg-white/3 p-3">
        <span className="text-[13px] font-semibold text-fg">What it is for</span>
        <p className="text-[12px] leading-relaxed text-fg-2">
          Stored on each paper trade so a later study can ask whether noisy entries lose more. GMI entropy 15m {num(hud?.["15m"]?.entropy) ? hud["15m"].entropy.toFixed(2) : "—"}, 1H {num(hud?.["1H"]?.entropy) ? hud["1H"].entropy.toFixed(2) : "—"}.
          {num(n?.would_be_multiplier) ? ` A noise-damped size would be ×${n.would_be_multiplier.toFixed(2)} now; never applied.` : " Never applied to the size."}
        </p>
      </div>
    </div>
  );
}

/** The supporting sections' summary lines (each reads on its own while the section is closed). */
export function supportSummaries(data: any, bars: number, tick: boolean): Record<SupportKey, string> {
  const zones = arr(data?.ob_zones).filter((z) => num(z?.dist_atr));
  const nearest = zones.reduce<any>((best, z) => (best == null || Math.abs(z.dist_atr) < Math.abs(best.dist_atr) ? z : best), null);
  const counts = PATTERN_KEYS.map((k) => `${PATTERNS[k].short} ${arr(data?.ob_matrix?.[k]).length}`).join(" · ");
  const side = (k: "above" | "below") => {
    const list = arr(data?.target_confluence?.[k]);
    const near = list.map((t) => t?.dist_atr).filter(num).sort((a, b) => a - b)[0];
    const word = k === "above" ? (list.length === 1 ? "cluster above" : "clusters above") : "below";
    return `${list.length} ${word}${near != null ? `, nearest ${atrText(near)}` : ""}`;
  };
  const n = obj(data?.noise);
  const n5 = noiseOf(n, "5m");
  const tfWord = (tf: "15m" | "1H") => `${tf} ${noiseOf(n, tf)?.cls ?? "no reading"}`;
  const chaos = n?.hud?.["15m"]?.is_chaos || n?.hud?.["1H"]?.is_chaos;
  return {
    ob: `${counts}${nearest ? ` · nearest ${distText(nearest.dist_atr)}` : ""}`,
    targets: `${side("above")} · ${side("below")}`,
    noise: n ? `5m ${n5 ? `${n5.cls}${n5.pct != null ? ` (${pctText(n5.pct, 1)})` : ""}` : "no reading"} · ${tfWord("15m")} · ${tfWord("1H")} · ${chaos ? "chaos flag on" : "no chaos flag"}` : "no reading on this read",
  };
}

/** The live R of the open trade from the tick (the price stays inside the sum), else the server's unrealized R. */
export function liveROf(active: any, tick: AlgoTick | null): number | null {
  if (active && active.status !== "PENDING_LIMIT" && tick && num(tick.mid) && num(active.entry_price) && num(active.stop_price)) {
    const risk = Math.abs(active.entry_price - active.stop_price);
    if (risk > 0) return Math.round((((active.side === "BUY" ? 1 : -1) * (tick.mid - active.entry_price)) / risk) * 100) / 100;
  }
  return num(active?.unrealized_r) ? active.unrealized_r : null;
}

/** A clock for the tick age (every 5 s); `fixed` holds it still for a render check. */
function useClock(fixed: number | null): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed != null) return undefined;
    const t = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(t);
  }, [fixed]);
  return fixed ?? now;
}

export type AlgoTab = "cockpit" | "records";
export const ALGO_TABS: { id: AlgoTab; label: string }[] = [{ id: "cockpit", label: "Cockpit" }, { id: "records", label: "Records" }];
/** The tab a hash opens: #/algo-labs/records and #/algo-labs/pm-shadow open Records, anything else the cockpit. */
export function tabOfHash(hash: string): AlgoTab {
  const part = hash.replace(/^#\/?/, "").split("/")[1];
  return part === "records" || part === PM_SHADOW_ANCHOR ? "records" : "cockpit";
}

function Tabs({ tab, onTab }: { tab: AlgoTab; onTab: (t: AlgoTab) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKey = (e: ReactKeyboardEvent) => {
    const i = ALGO_TABS.findIndex((t) => t.id === tab);
    const n = e.key === "ArrowRight" ? (i + 1) % ALGO_TABS.length : e.key === "ArrowLeft" ? (i - 1 + ALGO_TABS.length) % ALGO_TABS.length : e.key === "Home" ? 0 : e.key === "End" ? ALGO_TABS.length - 1 : null;
    if (n == null) return;
    e.preventDefault();
    onTab(ALGO_TABS[n].id);
    refs.current[ALGO_TABS[n].id]?.focus();
  };
  return (
    <div role="tablist" aria-label="Algo Labs view" className="ml-auto inline-flex gap-[2px] rounded-[9px] border border-white/10 p-[2px] max-sm:ml-0" onKeyDown={onKey} data-al-tabs>
      {ALGO_TABS.map((t) => (
        <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`al-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`al-panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1} onClick={() => onTab(t.id)}
          className={clsx("rounded-[7px] px-3 py-1 text-[12.5px]", tab === t.id ? "bg-ok-fill/12 text-ok shadow-[inset_0_0_0_1px_rgba(34,211,238,0.3)]" : "text-fg-2 hover:text-fg")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Pure SSR-friendly view of Technical › Algo Labs (`/#/algo-labs`): the Cockpit tab by default, or Records. */
export function AlgoLabsView({ data, poll, tick = null, tickLive = false, now = null, openSupport = [], initialTradeKey = null, initialTab = "cockpit", tab: tabProp, onTab, fs }: {
  data: any; poll?: Poll; tick?: AlgoTick | null; tickLive?: boolean; now?: number | null; openSupport?: SupportKey[]; initialTradeKey?: string | null;
  initialTab?: AlgoTab; tab?: AlgoTab; onTab?: (t: AlgoTab) => void;
  /** A feature-switch payload held still for a render check; the page reads its own. */
  fs?: unknown;
}) {
  const [tabState, setTabState] = useState<AlgoTab>(initialTab);
  const tab = tabProp ?? tabState;
  const pickTab = (t: AlgoTab) => { setTabState(t); onTab?.(t); };
  const [open, setOpen] = useState<Set<SupportKey>>(() => new Set(openSupport));
  const toggle = (k: SupportKey) => setOpen((prev) => { const next = new Set(prev); if (next.has(k)) next.delete(k); else next.add(k); return next; });
  const clock = useClock(now);
  const mode = str(data?.mode) ?? "off";
  const modeWarning = str(data?.mode_warning);
  const entryBlock = obj(obj(data?.entry_gate)?.block);
  const tickAgeS = tick && num(tick.at_ms) ? Math.max(0, (clock - tick.at_ms) / 1000) : null;
  const tickFresh = tickAgeS != null && tickAgeS <= 60;
  const bars: IntelBar[] = useMemo(
    () =>
      arr(data?.bars)
        .filter((b) => num(b?.time) && num(b?.open) && num(b?.high) && num(b?.low) && num(b?.close))
        .map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })),
    [data],
  );
  const summaries = supportSummaries(data, bars.length, tick != null);

  // The heading is a status row only (owner 2026-12-10: no text cosmetics in the header): mode, entries, the live tick's
  // age. Details sit in the chips' tooltips.
  const heading = (
    <div className="flex flex-wrap items-center gap-2" data-al-heading>
      <h1 className="flex items-center gap-2 text-[18px] font-semibold text-fg">
        <FlaskConical className="h-4 w-4 text-ok" />
        Algo Labs
      </h1>
      {data ? <Badge tone={mode === "off" ? "off" : "shadow"}>{mode === "off" ? "off" : "paper"}</Badge> : null}
      {data && mode !== "off" ? (
        <span className={clsx("chip", entryBlock ? CHIP.late : CHIP.ok)} title={entryBlock ? str(entryBlock.detail) ?? undefined : undefined}>
          {entryBlock ? `entries held · ${str(entryBlock.reason) ?? "blocked"}` : "entries open"}
        </span>
      ) : null}
      {modeWarning ? <span className={clsx("chip", CHIP.late)} title={modeWarning}>mode refused</span> : null}
      {data && tick && tickAgeS != null ? (
        <span className={clsx("mono inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px]", tickFresh ? CHIP.ok : CHIP.late)}>
          <Radio className="h-3 w-3" />
          {ageText(tickAgeS)}
        </span>
      ) : null}
      <Tabs tab={tab} onTab={pickTab} />
    </div>
  );


  if (!data) {
    return (
      <Page heading={heading}>
        <Panel title="Algo Labs" icon={<FlaskConical className="h-3.5 w-3.5 text-ok" />}>
          <div className="flex flex-col gap-3">
            {poll ? <PollBody poll={poll}>{null}</PollBody> : null}
          </div>
        </Panel>
      </Page>
    );
  }

  const active = obj(data?.paper?.active_trade);
  const liveR = liveROf(active, tick);
  return (
    <Page heading={heading}>
      {tab === "cockpit" ? (
        <div role="tabpanel" id="al-panel-cockpit" aria-labelledby="al-tab-cockpit" className="flex flex-col gap-4">
          <AlgoChartPanel data={data} poll={poll} hasTick={tick != null} bars={bars} />
          <AlgoCockpit data={data} tickAgeS={tickAgeS} liveR={liveR} fs={fs} />
        </div>
      ) : (
        <div role="tabpanel" id="al-panel-records" aria-labelledby="al-tab-records" className="flex flex-col gap-4">
          <NowStrip data={data} />
          <AlgoPaperLedger paper={data?.paper} liveR={liveR} initialTradeKey={initialTradeKey} poll={poll} />
          {/* RFC #943 stage A: the Omega PM shadow (record only, R only; AL_INTEGRATION pm_shadow), components/PmShadowSection.tsx */}
          <PmShadowSection d={data?.pm_shadow} />
          <div className="flex flex-col gap-2" data-supporting>
            <h2 className="text-[13.5px] font-semibold text-fg-2">Supporting analysis</h2>
            <Support id="ob" title="Order-block volume by pattern" summary={summaries.ob} open={open.has("ob")} onToggle={() => toggle("ob")}>
              <ObBody data={data} />
            </Support>
            <Support id="targets" title="Targets above and below" summary={summaries.targets} open={open.has("targets")} onToggle={() => toggle("targets")}>
              <TargetsBody data={data} />
            </Support>
            <Support id="noise" title="Market noise now" badge={<Badge tone="shadow">record only</Badge>} summary={summaries.noise} open={open.has("noise")} onToggle={() => toggle("noise")}>
              <NoiseBody noise={data?.noise} />
            </Support>
          </div>
        </div>
      )}
    </Page>
  );
}

export default function AlgoLabs() {
  const poll = usePoll(
    () => intelGet(ALGO_LABS_READS, "algo"),
    ALGO_LABS_READS.algo.everyMs,
  );
  // Live tick (owner 2026-12-13): the algo-tick topic rides the page's one socket (lib/warroom.tsx), feed ticks only:
  // a bridge tick is broker scale, the chart and the paper trade feed scale (lib/liveTick.ts useFeedTickData).
  const tick = useFeedTickData<AlgoTick>();
  // When a live tick moves past the next 5m close (+8 s settle buffer), refresh /api/algo-labs once (throttled
  // to 15 s) so the newly closed bar arrives without waiting up to 60 s or hitting the k = 2 forming-bar dead-zone.
  const lastRolloverRefreshRef = useRef(0);
  useEffect(() => {
    const lastCloseS = num(poll.data?.last_close_s) ? poll.data.last_close_s : null;
    if (!tick || lastCloseS == null || poll.loading) return;
    if (Math.floor(tick.at_ms / 1000) < lastCloseS + 308) return;
    const nowMs = Date.now();
    if (nowMs - lastRolloverRefreshRef.current < 15_000) return;
    lastRolloverRefreshRef.current = nowMs;
    poll.refresh();
  }, [tick, poll.data?.last_close_s, poll.loading, poll.refresh]);
  // The tab follows the hash: #/algo-labs the cockpit, #/algo-labs/records and #/algo-labs/pm-shadow the records (a
  // link inside the page moves the hash; a tab click rewrites it without a new history entry).
  const [tab, setTab] = useState<AlgoTab>(() => tabOfHash(window.location.hash));
  const [jump, setJump] = useState(0);
  useEffect(() => {
    const on = () => { setTab(tabOfHash(window.location.hash)); setJump((n) => n + 1); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const pickTab = (t: AlgoTab) => {
    setTab(t);
    window.history.replaceState(null, "", t === "records" ? "#/algo-labs/records" : "#/algo-labs");
  };
  // The Omega page's PM shadow line links to #/algo-labs/pm-shadow: once the first read has put the section on the
  // page (on the Records tab), scroll to it; again when a link inside the page moves the hash there.
  const jumped = useRef(-1);
  const ready = poll.data != null;
  useEffect(() => {
    if (!ready || jumped.current === jump) return;
    jumped.current = jump;
    // A frame later: the app's own hashchange handler scrolls to the top after this page's (App.tsx).
    const id = window.requestAnimationFrame(() => {
      if (window.location.hash.replace(/^#\/?/, "").split("/")[1] === PM_SHADOW_ANCHOR) document.getElementById(PM_SHADOW_ANCHOR)?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(id);
  }, [ready, jump, tab]);
  return <AlgoLabsView data={poll.data} poll={poll} tick={tick} tickLive={tick != null} tab={tab} onTab={pickTab} />;
}
