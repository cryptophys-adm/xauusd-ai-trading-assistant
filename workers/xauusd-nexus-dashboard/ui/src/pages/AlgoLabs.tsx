// Technical › Algo Labs (xauusd#903 PR-AL1 + live tick & pattern geometry): read-only visualization
// of the deterministic 5m technical engine (MarketStructureFrame, Dual-Span OB Volume 2x2 matrix,
// 7 orthogonal technical validators, real Harmonic XABCD + Chart Pattern boundary geometry, and
// real-time forming 5m candle via PushHub `algo-tick`). Never places orders or sends anything to
// Decision Engine or Omega.
import { useMemo, useState, type ReactNode } from "react";
import type { Time } from "lightweight-charts";
import { Activity, CandlestickChart, ClipboardList, Crosshair, FlaskConical, Layers, Radio, ShieldAlert, Target } from "lucide-react";
import { Badge, Empty, Panel, PollBody } from "../components/ui";
import IntelChart, { closeText, type IntelBar, type IntelMarker } from "../components/IntelChart";
import { usePoll, type Poll } from "../lib/usePoll";
import { usePush } from "../lib/push";
import { CHIP, T, type Tone } from "../lib/tokens";
import { ALGO_LABS_READS, arr, intelGet, num, obj, str } from "../lib/intel";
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

const PATTERN_META: Record<string, { label: string; subtitle: string; tone: Tone }> = {
  support_confluence: { label: "Support Confluence", subtitle: "Buy dominant · price holds demand", tone: "bull" },
  resistance_confluence: { label: "Resistance Confluence", subtitle: "Sell dominant · price rejects supply", tone: "bear" },
  bearish_divergence: { label: "Bearish Divergence", subtitle: "Buy dominant · broken down (trapped buyers)", tone: "fault" },
  bullish_divergence: { label: "Bullish Divergence", subtitle: "Sell dominant · broken up / reclaimed (trapped sellers)", tone: "ok" },
};

const VALIDATOR_TONE: Record<string, Tone> = {
  boost: "bull",
  pass: "ok",
  caution: "late",
  block: "fault",
  advisory_off: "off",
  neutral: "plain",
};

const pct = (x: unknown): string => (num(x) ? `${Math.round(x * 100)}%` : "—");
const fmtPrice = (x: unknown): string => (num(x) ? x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
const dirText = (d: unknown): { text: string; tone: Tone } =>
  d === 1 ? { text: "▲ up", tone: "bull" } : d === -1 ? { text: "▼ down", tone: "bear" } : { text: "· flat", tone: "neutral" };

function VolumeShareBar({ label, buyPct }: { label: string; buyPct: unknown }) {
  const b = num(buyPct) ? Math.max(0, Math.min(1, buyPct)) : null;
  const s = b != null ? 1 - b : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-muted">{label}</span>
        <span className="mono text-fg">
          {b != null ? `B ${Math.round(b * 100)}% / S ${Math.round((s ?? 0) * 100)}%` : "no volume"}
        </span>
      </div>
      <div className="flex h-2 w-full overflow-hidden rounded-sm bg-white/10">
        {b != null ? (
          <>
            <span className="h-full bg-bull-fill" style={{ width: `${(b * 100).toFixed(1)}%` }} />
            <span className="h-full bg-bear-fill" style={{ width: `${((s ?? 0) * 100).toFixed(1)}%` }} />
          </>
        ) : null}
      </div>
    </div>
  );
}

function overlapRatio(a: { low: number; high: number }, b: { low: number; high: number }): number {
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  if (inter <= 0) return 0;
  const minSpan = Math.min(a.high - a.low, b.high - b.low);
  return minSpan > 0 ? inter / minSpan : 1;
}

function buildAlgoOverlays(d: any, bars: IntelBar[], layers: Set<AlgoLayer>) {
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
                : z?.side ?? "OB";
      const bPct = num(z?.formation_buy_pct) ? z.formation_buy_pct : null;
      const volText = bPct != null ? `B ${Math.round(bPct * 100)}% / S ${Math.round((1 - bPct) * 100)}%` : "no vol";
      const fromTime = num(z?.origin_time_s) && obMinStart != null ? Math.max(z.origin_time_s, obMinStart) : obMinStart;
      zones.push({
        low: z.low,
        high: z.high,
        color,
        alpha: 0.06,
        outline: z?.state === "breaker",
        dash: isDiv ? [4, 3] : undefined,
        ...(fromTime != null ? { from: fromTime as Time } : {}),
        label: `${shortTag}${z?.sd_confirmed ? "+S&D" : ""}`,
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

/** Pure SSR-friendly view component for Technical › Algo Labs (`/#/algo-labs`). */
export function AlgoLabsView({ data, poll, tick = null, tickLive = false }: { data: any; poll?: Poll; tick?: AlgoTick | null; tickLive?: boolean }) {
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

  const mode = str(data?.mode) ?? "off";
  const reading = obj(data?.evaluation?.reading);
  const plan = obj(data?.evaluation?.plan);
  const eaGuard = obj(data?.evaluation?.ea_guard);
  const paper = obj(data?.paper);
  const activeTrade = obj(paper?.active_trade);
  const paperStats = obj(paper?.stats);
  const grad = obj(paper?.graduation);
  const selfDef = obj(paper?.self_defense);
  // F7 (#932): paper only; a refused demo/live setting, and why no new paper trade may open now (Omega's gates).
  const modeWarning = str(data?.mode_warning);
  const entryBlock = obj(obj(data?.entry_gate)?.block);
  const vetoSide = str(data?.evaluation?.veto_side);
  const action = str(reading?.action) ?? "WAIT";
  const actionTone: Tone = action === "BUY" ? "bull" : action === "SELL" ? "bear" : "neutral";
  const liveMid = tick && num(tick.mid) ? tick.mid : num(data?.price) ? data.price : null;
  const liveUnrealR =
    activeTrade && activeTrade.status !== "PENDING_LIMIT" && liveMid != null && num(activeTrade.entry_price) && num(activeTrade.stop_price) && Math.abs(activeTrade.entry_price - activeTrade.stop_price) > 0
      ? Math.round((((activeTrade.side === "BUY" ? 1 : -1) * (liveMid - activeTrade.entry_price)) / Math.abs(activeTrade.entry_price - activeTrade.stop_price)) * 100) / 100
      : num(activeTrade?.unrealized_r)
        ? activeTrade.unrealized_r
        : null;

  const bars: IntelBar[] = useMemo(
    () =>
      arr(data?.bars)
        .filter((b) => num(b?.time) && num(b?.open) && num(b?.high) && num(b?.low) && num(b?.close))
        .map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })),
    [data],
  );

  const overlays = useMemo(() => buildAlgoOverlays(data, bars, layers), [data, bars, layers]);
  const lastBar = bars.length ? bars[bars.length - 1] : null;
  const lastCloseLabel = lastBar ? closeText(lastBar.time, 300) : "—";
  const harmonicsCount = arr(data?.harmonics_draw).length;
  const patternsCount = arr(data?.chart_patterns_draw).length;
  const orbCount = arr(data?.orb_draw?.sessions).length;
  const amdState = str(data?.amd_draw?.state) ?? "NONE";
  const sdInfo = obj(data?.sd_streamline);
  const liqInfo = obj(data?.liquidity_streamline);
  const liveTickProp = useMemo(
    () => (tick && num(tick.mid) && num(tick.at_ms) ? { mid: tick.mid, at_ms: tick.at_ms } : null),
    [tick],
  );

  const heading = (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <FlaskConical className="h-[18px] w-[18px] text-ok" />
          Algo Labs
        </h1>
        <Badge tone={mode === "off" ? "off" : "shadow"}>ALGO_LABS_MODE · {mode === "off" ? "off" : "PAPER"}</Badge>
        {mode !== "off" ? (
          <Badge tone={entryBlock ? "late" : "ok"}>
            {entryBlock ? `New paper entries held · ${str(entryBlock.reason) ?? "blocked"}` : "New paper entries open"}
          </Badge>
        ) : null}
        <Badge tone="late">Phase 0 · {str(data?.phase0_verdict) ?? "hold"}</Badge>
        {tick && num(tick.bid) && num(tick.ask) ? (
          <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] mono ${CHIP.ok}`}>
            <Radio className="h-3 w-3" />
            LIVE · Bid {fmtPrice(tick.bid)} / Ask {fmtPrice(tick.ask)} · Spr {fmtPrice(tick.spread)}
          </span>
        ) : (
          <Badge tone={tickLive ? "ok" : "plain"}>{tickLive ? "Tick stream ready" : "Closed-bar feed"}</Badge>
        )}
        <Badge tone="plain">Read-only · never sent to Decision Engine or Omega</Badge>
      </div>
      {modeWarning ? <p className="text-[12px] leading-relaxed text-late">{modeWarning}</p> : null}
      {entryBlock && str(entryBlock.detail) ? <p className="text-[12px] leading-relaxed text-muted">Paper entries held: {str(entryBlock.detail)}.</p> : null}
      <p className="text-[12px] leading-relaxed text-muted">
        Deterministic 5m Technical Algo EA lab (RFC #903): single-pass Market Structure, full-zone Dual-Span OB Volume (formation + retest), streamlined S&amp;D + 2-layer Liquidity, 7 orthogonal validators, and forming + fit Harmonic/Chart Pattern geometry.
      </p>
    </div>
  );

  if (!data && poll) {
    return (
      <Page heading={heading}>
        <Panel title="Algo Labs · 5m" icon={<FlaskConical className="h-3.5 w-3.5 text-ok" />}>
          <PollBody poll={poll} empty="Waiting for GET /api/algo-labs response.">{null}</PollBody>
        </Panel>
      </Page>
    );
  }

  return (
    <Page heading={heading}>
      {/* Row 1: Live 5m Signal & MTF Context Strip */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Panel
          title="5m Deterministic Signal"
          icon={<Crosshair className="h-3.5 w-3.5 text-ok" />}
          right={vetoSide ? <Badge tone="fault">VETO {vetoSide}</Badge> : null}
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center rounded-md border px-2.5 py-1 text-[14px] font-semibold mono ${CHIP[actionTone]}`}>
                {action === "BUY" ? "▲ BUY" : action === "SELL" ? "▼ SELL" : "· WAIT"}
              </span>
              {reading?.candidate_pattern && PATTERN_META[reading.candidate_pattern] ? (
                <Badge tone={PATTERN_META[reading.candidate_pattern].tone}>{PATTERN_META[reading.candidate_pattern].label}</Badge>
              ) : null}
              {reading?.sd_confirmed ? <Badge tone="ok">S&amp;D confirmed</Badge> : null}
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-muted">Order / TTL</span>
                <span className="mono text-fg">{plan ? `${plan.order_type} · ${plan.ttl_bars_5m}b` : "—"}</span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-muted">Risk / Net R:R</span>
                <span className="mono text-fg">
                  {plan ? `${plan.risk_pct ?? 0.5}% · ${plan.net_rrr ?? "—"}R` : reading?.risk_multiplier ? `${reading.risk_multiplier}x` : "0x"}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-muted">Reason</span>
                <span className="mono truncate text-fg-2" title={str(reading?.reason) ?? ""}>{str(reading?.reason) ?? "—"}</span>
              </div>
            </div>
            {eaGuard ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <Badge tone={eaGuard.session?.blocked ? "fault" : "ok"}>{str(eaGuard.session?.label) ?? "Session"}</Badge>
                <Badge tone={eaGuard.daily_loss_ok !== false ? "plain" : "fault"}>
                  Day {num(eaGuard.daily_r) ? `${eaGuard.daily_r >= 0 ? "+" : ""}${eaGuard.daily_r}R` : "0R"}
                </Badge>
                <Badge tone={eaGuard.cooldown_ok !== false ? "plain" : "late"}>
                  {eaGuard.cooldown_ok !== false ? "No cooldown" : "Cooldown"}
                </Badge>
                <Badge tone={eaGuard.position_slot_free !== false ? "plain" : "shadow"}>
                  {eaGuard.position_slot_free !== false ? "Slot free" : "1 pos open"}
                </Badge>
                <Badge tone="plain">TP1 0.01 hybrid · BE +1R · ATR + 5m trail · TP extend · TG live</Badge>
                {paper?.equity_throttle?.active ? (
                  <Badge tone="late">Equity throttle ×{paper.equity_throttle.multiplier} · {paper.equity_throttle.dd_from_peak_r}R below peak</Badge>
                ) : null}
              </div>
            ) : null}
            {plan ? (
              <div className="grid grid-cols-4 gap-2 rounded-md border border-white/10 bg-white/4 px-2.5 py-2 text-[11px]">
                <div className="flex flex-col">
                  <span className="text-muted">Entry</span>
                  <span className="mono text-ok">{fmtPrice(plan.entry)}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted">SL{plan.sl_liquidity_buffered ? " (buf)" : ""}</span>
                  <span className="mono text-bear">{fmtPrice(plan.stop)}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted">TP1 (0.01 hybrid)</span>
                  <span className="mono text-bull">{fmtPrice(plan.tp1)}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted">TP2</span>
                  <span className="mono text-bull">{fmtPrice(plan.tp2)}</span>
                </div>
              </div>
            ) : null}
          </div>
        </Panel>

        <Panel title="MTF Alignment & Dealing Range" icon={<Layers className="h-3.5 w-3.5 text-ok" />}>
          <div className="grid grid-cols-3 gap-2">
            {(["5m", "15m", "1H"] as const).map((tf) => {
              const info = obj(data?.mtf?.[tf]);
              const d = dirText(info?.swing_dir);
              return (
                <div key={tf} className="flex flex-col gap-1 rounded-md border border-white/10 bg-white/4 px-2.5 py-2">
                  <span className="text-[11px] font-medium text-muted">{tf}</span>
                  <span className={`mono text-[12px] font-semibold ${d.tone === "bull" ? "text-bull" : d.tone === "bear" ? "text-bear" : "text-neutral"}`}>
                    {d.text}
                  </span>
                  <span className="mono text-[11px] text-fg-2">
                    {info?.location ? `${info.location} · ${num(info.pd_pct) ? `${Math.round(info.pd_pct)}%` : "—"}` : "—"}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
            <span>{tick ? "Live Mid:" : "Price:"} <strong className="mono text-fg">{fmtPrice(tick?.mid ?? data?.price)}</strong></span>
            <span>·</span>
            <span>5m ATR: <strong className="mono text-fg">{fmtPrice(data?.atr_5m)}</strong></span>
            <span>·</span>
            <span>5m R²(72): <strong className="mono text-fg">{num(data?.mtf?.trend_5m?.reading?.trend_strength_r2) ? `${Math.round(data.mtf.trend_5m.reading.trend_strength_r2 * 100)}%` : "—"}</strong> <span className="mono">({str(data?.mtf?.trend_5m?.mode) ?? "off"}{data?.mtf?.trend_5m?.fed ? "" : ", not used"})</span></span>
            <span>·</span>
            <span>LEI H4: <strong className="mono text-fg">{data?.mtf?.lei_h4?.reading?.active ? data.mtf.lei_h4.reading.bias : str(data?.mtf?.lei_h4?.mode) === "off" ? "off" : "idle"}</strong> <span className="mono">({str(data?.mtf?.lei_h4?.mode) ?? "off"}, not used)</span></span>
          </div>
        </Panel>

        <Panel title="7 Orthogonal Validators" icon={<Activity className="h-3.5 w-3.5 text-ok" />}>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {arr(data?.validators).map((v) => {
              const tone = VALIDATOR_TONE[str(v?.status) ?? "neutral"] ?? "plain";
              return (
                <div key={v.id} className="flex items-center justify-between gap-2 rounded-md border border-white/10 px-2 py-1 text-[11px]">
                  <span className="truncate text-fg-2" title={v.detail}>{v.label}</span>
                  <Badge tone={tone}>{v.status}</Badge>
                </div>
              );
            })}
          </div>
        </Panel>
      </div>

      {/* Row 2: Interactive 5m Algo Labs Chart */}
      <Panel
        title={`Algo Labs Chart · 5m (${bars.length} closed bars${tick ? " + live forming bar" : ""})`}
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
          liveTick={liveTickProp}
          caption="feed scale · OANDA:XAUUSD · 5m"
          label="Algo Labs 5m chart with OB Volume, AMD Cycle, ORB, Harmonic XABCD, and Chart Pattern geometry"
          emptyTitle="No 5m closed bars yet"
          emptyWhen="Closed 5m candles load from SIGNAL_CACHE."
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>
            Last closed 5m bar: <span className="mono text-fg-2">{lastCloseLabel}</span>
            {tick ? <span className="ml-2 text-ok">· forming 5m bar updates live (signals evaluate on closed bars only)</span> : null}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <span>
              S&amp;D streamlined: <strong className="mono text-fg">{sdInfo?.external_boxes ?? 0}</strong> ext →{" "}
              <strong className="mono text-ok">{sdInfo?.confirmed_ob_count ?? 0}</strong> OB+S&amp;D ·{" "}
              <strong className="mono text-fg-2">{sdInfo?.watch_only_count ?? 0}</strong> watch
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

      {/* Row 3: EA Paper Performance, Graduation Gates & Trade Journal */}
      <Panel
        title="EA Paper Ledger · Performance & Graduation Gates"
        icon={<ClipboardList className="h-3.5 w-3.5 text-ok" />}
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={selfDef?.status === "demote_triggered" ? "fault" : selfDef?.status === "cell_muted" ? "late" : "ok"}>
              Self-Defense · {str(selfDef?.status) ?? "healthy"}{selfDef?.enforced === false ? " · telemetry only" : ""}
            </Badge>
            <Badge tone={grad?.trades_ok ? "bull" : "plain"}>
              Trades {paperStats?.closed_trades ?? 0}/{grad?.min_trades ?? 100}
            </Badge>
            <Badge tone={grad?.pf_ok ? "bull" : "plain"}>
              PF {num(paperStats?.profit_factor) ? paperStats.profit_factor : "—"} (≥{grad?.min_profit_factor ?? 1.3})
            </Badge>
            <Badge tone={grad?.expectancy_ok ? "bull" : "plain"}>
              Exp {num(paperStats?.expectancy_r) ? `${paperStats.expectancy_r >= 0 ? "+" : ""}${paperStats.expectancy_r}R` : "—"} (≥+{grad?.min_expectancy_r ?? 0.15}R)
            </Badge>
            <Badge tone={grad?.dd_ok !== false ? "ok" : "fault"}>
              MaxDD {num(paperStats?.max_dd_r) ? `${paperStats.max_dd_r}R` : "0R"} (≤{grad?.max_drawdown_r ?? 8}R)
            </Badge>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          {activeTrade ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/15 bg-white/4 px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={activeTrade.side === "BUY" ? "bull" : "bear"}>
                  {activeTrade.side === "BUY" ? "▲ BUY" : "▼ SELL"} · {activeTrade.status}
                </Badge>
                <span className="mono text-fg">{activeTrade.pattern_cell}</span>
                {activeTrade.be_moved ? <Badge tone="ok">BE locked</Badge> : null}
                {activeTrade.partial_taken ? (
                  <Badge tone="bull">{activeTrade.mgmt_model === "micro_lot_v1" ? "TP1 SL+ locked" : "TP1 50% taken"}</Badge>
                ) : null}
                {num(activeTrade.tp_extensions) && activeTrade.tp_extensions > 0 ? <Badge tone="bull">TP{activeTrade.tp_extensions + 2} extended</Badge> : null}
                <span className="text-muted">Bars: <strong className="mono text-fg">{activeTrade.bars_held}/{activeTrade.max_hold_bars_5m}</strong></span>
              </div>
              <div className="flex flex-wrap items-center gap-3 mono">
                <span className="text-muted">Entry <strong className="text-ok">{fmtPrice(activeTrade.entry_price)}</strong></span>
                <span className="text-muted">SL <strong className={activeTrade.be_moved ? "text-ok" : "text-bear"}>{fmtPrice(activeTrade.current_stop)}</strong></span>
                <span className="text-muted">TP1 <strong className="text-bull">{fmtPrice(activeTrade.tp1_price)}</strong></span>
                <span className="text-muted">TP2 <strong className="text-bull">{fmtPrice(activeTrade.tp2_price)}</strong></span>
                {liveUnrealR != null ? (
                  <strong className={liveUnrealR >= 0 ? "text-bull" : "text-bear"}>
                    {liveUnrealR >= 0 ? "+" : ""}{liveUnrealR.toFixed(2)}R
                  </strong>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {[
              { k: "Setups", v: String(paperStats?.total_setups ?? 0) },
              { k: "Fill Rate", v: num(paperStats?.fill_rate_pct) ? `${paperStats.fill_rate_pct}%` : "—" },
              { k: "Win Rate", v: num(paperStats?.win_rate_pct) ? `${paperStats.win_rate_pct}%` : "—" },
              { k: "Profit Factor", v: num(paperStats?.profit_factor) ? String(paperStats.profit_factor) : "—" },
              { k: "Expectancy", v: num(paperStats?.expectancy_r) ? `${paperStats.expectancy_r >= 0 ? "+" : ""}${paperStats.expectancy_r}R` : "—" },
              { k: "Total Net R", v: num(paperStats?.total_r) ? `${paperStats.total_r >= 0 ? "+" : ""}${paperStats.total_r}R` : "0R" },
              { k: "Avg MFE / MAE", v: num(paperStats?.avg_mfe_r) ? `+${paperStats.avg_mfe_r} / -${paperStats.avg_mae_r ?? 0}R` : "—" },
              { k: "Daily R", v: num(paperStats?.daily_r) ? `${paperStats.daily_r >= 0 ? "+" : ""}${paperStats.daily_r}R` : "0R" },
            ].map((m) => (
              <div key={m.k} className="flex flex-col gap-0.5 rounded-md border border-white/10 bg-white/4 px-2.5 py-1.5">
                <span className="text-[10px] text-muted">{m.k}</span>
                <span className="mono text-[12px] font-semibold text-fg">{m.v}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            <div className="flex flex-col gap-1.5 rounded-md border border-white/10 bg-white/4 px-3 py-2">
              <span className="text-[11px] font-medium text-muted">Per-Session Breakdown (AL-EA-5 · Asia 0.5x empirical test)</span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {(["Asia", "London", "London/NY Overlap", "New York PM"] as const).map((sess) => {
                  const s = obj(paper?.by_session?.[sess]);
                  return (
                    <div key={sess} className="flex flex-col gap-0.5 rounded border border-white/10 bg-panel px-2 py-1 text-[10px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-fg-2" title={sess}>{sess === "London/NY Overlap" ? "Overlap" : sess}</span>
                        {s?.auto_muted ? <Badge tone="fault">muted</Badge> : null}
                      </div>
                      <span className="mono text-fg">
                        {s?.trades ?? 0}t · {num(s?.expectancy_r) ? `${s.expectancy_r >= 0 ? "+" : ""}${s.expectancy_r}R` : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-md border border-white/10 bg-white/4 px-3 py-2">
              <span className="text-[11px] font-medium text-muted">Per-OB Cell Breakdown (AL-EA-6 · rolling 20t auto-mute)</span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {([
                  ["support_confluence", "SUP"],
                  ["resistance_confluence", "RES"],
                  ["bearish_divergence", "BEAR DIV"],
                  ["bullish_divergence", "BULL DIV"],
                ] as const).map(([key, short]) => {
                  const c = obj(paper?.by_cell?.[key]);
                  return (
                    <div key={key} className="flex flex-col gap-0.5 rounded border border-white/10 bg-panel px-2 py-1 text-[10px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-fg-2">{short}</span>
                        {c?.auto_muted ? <Badge tone="fault">muted</Badge> : null}
                      </div>
                      <span className="mono text-fg">
                        {c?.trades ?? 0}t · {num(c?.expectancy_r) ? `${c.expectancy_r >= 0 ? "+" : ""}${c.expectancy_r}R` : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {arr(paper?.recent_trades).length === 0 ? (
            <Empty when="Paper EA ledger logs each closed-bar 5m setup automatically while ALGO_LABS_MODE=paper.">
              No paper trades recorded yet
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-white/10 text-muted">
                    <th className="px-2 py-1.5 font-medium">Opened (UTC)</th>
                    <th className="px-2 py-1.5 font-medium">Side / Type</th>
                    <th className="px-2 py-1.5 font-medium">Pattern Cell</th>
                    <th className="px-2 py-1.5 font-medium">Session</th>
                    <th className="px-2 py-1.5 font-medium">Entry / SL / TP1 / TP2</th>
                    <th className="px-2 py-1.5 font-medium">Status / Exit</th>
                    <th className="px-2 py-1.5 font-medium">MFE / MAE</th>
                    <th className="px-2 py-1.5 text-right font-medium">Net R</th>
                  </tr>
                </thead>
                <tbody>
                  {arr(paper?.recent_trades).map((t) => (
                    <tr key={t.trade_key} className="border-b border-white/5 text-fg-2">
                      <td className="mono px-2 py-1.5 whitespace-nowrap">{String(t.opened_at ?? "").slice(5, 16).replace("T", " ")}</td>
                      <td className="mono px-2 py-1.5 whitespace-nowrap">
                        <span className={t.side === "BUY" ? "text-bull" : "text-bear"}>{t.side}</span> · {t.order_type}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap">
                        {PATTERN_META[t.pattern_cell]?.label ?? t.pattern_cell}
                        {t.sd_confirmed ? <span className="ml-1 text-ok">+S&amp;D</span> : null}
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{t.session ?? "—"}</td>
                      <td className="mono px-2 py-1.5 whitespace-nowrap">
                        {fmtPrice(t.entry_price)} /{" "}
                        <span className={t.be_moved ? "text-ok" : ""}>{fmtPrice(t.current_stop ?? t.stop_price)}</span> /{" "}
                        {fmtPrice(t.tp1_price)} / {fmtPrice(t.tp2_price)}
                      </td>
                      <td className="mono px-2 py-1.5 whitespace-nowrap">
                        {t.exit_reason ?? t.status} ({t.bars_held}b)
                      </td>
                      <td className="mono px-2 py-1.5 whitespace-nowrap">
                        +{t.mfe_r ?? 0} / -{t.mae_r ?? 0}R
                      </td>
                      <td className={`mono px-2 py-1.5 text-right font-semibold whitespace-nowrap ${num(t.realised_r) ? (t.realised_r > 0 ? "text-bull" : t.realised_r < 0 ? "text-bear" : "text-muted") : "text-muted"}`}>
                        {num(t.realised_r) ? `${t.realised_r > 0 ? "+" : ""}${t.realised_r}R` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      {/* RFC #943 stage A: the Omega PM shadow (record only, R only; AL_INTEGRATION pm_shadow) */}
      <Panel
        title="Omega PM Shadow · Algo Labs rules on Omega's positions (R only)"
        icon={<ShieldAlert className="h-3.5 w-3.5 text-ok" />}
        right={<Badge tone={str(obj(data?.pm_shadow)?.mode) === "off" || !data?.pm_shadow ? "off" : "shadow"}>pm_shadow · {str(obj(data?.pm_shadow)?.mode) ?? "off"}</Badge>}
      >
        {(() => {
          const ps = obj(data?.pm_shadow);
          const fams = obj(ps?.families) ?? {};
          const skipped = obj(ps?.skipped) ?? {};
          const keys = Object.keys(fams);
          if (!ps || str(ps.mode) === "off") return <Empty when="AL_INTEGRATION pm_shadow is off: nothing is read or computed.">Shadow off</Empty>;
          const skipText = Object.entries(skipped).map(([k, v]) => `${k} ${v}`).join(" · ");
          return (
            <div className="flex flex-col gap-2">
              <p className="text-[11.5px] leading-relaxed text-muted">
                Counterfactual per rule family on Omega's closed positions, in R from each position's own entry and stop: the family's exit or Omega's actual one, whichever came first (the TP1 runner may outlive it). Record only; it never commands Omega. Gate (RFC #943): n ≥ 30, mean ΔR above 0 with sign-test p &lt; 0.05, added drawdown ≤ 1R.
                {` Tracking ${num(ps.tracking) ? ps.tracking : 0} open.`}{skipText ? ` Skipped: ${skipText}.` : ""}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-white/10 text-muted">
                      <th className="px-2 py-1.5 font-medium">Family</th>
                      <th className="px-2 py-1.5 text-right font-medium">n (acted)</th>
                      <th className="px-2 py-1.5 text-right font-medium">Actual R</th>
                      <th className="px-2 py-1.5 text-right font-medium">Shadow R</th>
                      <th className="px-2 py-1.5 text-right font-medium">Mean ΔR</th>
                      <th className="px-2 py-1.5 text-right font-medium">Better / worse</th>
                      <th className="px-2 py-1.5 text-right font-medium">Sign p</th>
                      <th className="px-2 py-1.5 text-right font-medium">Worst added DD</th>
                      <th className="px-2 py-1.5 text-right font-medium">Owner-modified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {keys.map((k) => {
                      const f = obj(fams[k]) ?? {};
                      const d = num(f.mean_delta_r) ? f.mean_delta_r : null;
                      return (
                        <tr key={k} className="border-b border-white/5 text-fg-2">
                          <td className="mono px-2 py-1.5 whitespace-nowrap">{k}{f.gate === false ? <span className="ml-1 text-muted">(info)</span> : null}</td>
                          <td className="mono px-2 py-1.5 text-right">{f.n ?? 0} ({f.n_acted ?? 0})</td>
                          <td className="mono px-2 py-1.5 text-right">{num(f.mean_actual_r) ? f.mean_actual_r : "—"}</td>
                          <td className="mono px-2 py-1.5 text-right">{num(f.mean_cf_r) ? f.mean_cf_r : "—"}</td>
                          <td className={`mono px-2 py-1.5 text-right font-semibold ${d == null ? "text-muted" : d > 0 ? "text-bull" : d < 0 ? "text-bear" : "text-muted"}`}>{d == null ? "—" : `${d > 0 ? "+" : ""}${d}R`}</td>
                          <td className="mono px-2 py-1.5 text-right">{f.better ?? 0} / {f.worse ?? 0}</td>
                          <td className="mono px-2 py-1.5 text-right">{num(f.sign_p) ? f.sign_p : "—"}</td>
                          <td className="mono px-2 py-1.5 text-right">{num(f.worst_added_dd_r) ? `${f.worst_added_dd_r}R` : "—"}</td>
                          <td className="mono px-2 py-1.5 text-right">{f.owner_modified ?? 0}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}
      </Panel>

      {/* Row 4: 2x2 Dual-Span OB Volume Matrix */}
      <Panel title="Dual-Span 5m OB Volume Matrix (Formation + Retest)" icon={<ShieldAlert className="h-3.5 w-3.5 text-ok" />}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(["support_confluence", "resistance_confluence", "bearish_divergence", "bullish_divergence"] as const).map((cellKey) => {
            const meta = PATTERN_META[cellKey];
            const items = arr(data?.ob_matrix?.[cellKey]);
            return (
              <div key={cellKey} className="flex flex-col gap-2 rounded-lg border border-white/10 bg-white/4 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="text-[13px] font-semibold text-fg">{meta.label}</span>
                    <span className="text-[11px] text-muted">{meta.subtitle}</span>
                  </div>
                  <Badge tone={meta.tone}>{items.length}</Badge>
                </div>
                {items.length === 0 ? (
                  <Empty when="No active 5m OB or breaker matches this cell right now.">No active zones</Empty>
                ) : (
                  <div className="flex flex-col gap-2">
                    {items.slice(0, 4).map((z, idx) => (
                      <div key={`${cellKey}-${idx}`} className="flex flex-col gap-1.5 rounded-md border border-white/10 bg-panel px-2.5 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="mono font-medium text-fg">{fmtPrice(z.low)} – {fmtPrice(z.high)}</span>
                          <div className="flex items-center gap-1">
                            <Badge tone={z.formation_source === "mt5" ? "ok" : "plain"}>{z.formation_source ?? "vol"}</Badge>
                            {z.sd_confirmed ? <Badge tone="bull">S&amp;D</Badge> : null}
                            <Badge tone="plain">mit {pct(z.mitigation_pct)}</Badge>
                          </div>
                        </div>
                        <VolumeShareBar label="Formation" buyPct={z.formation_buy_pct} />
                        <VolumeShareBar label={`Retest (${z.retest_touches ?? 0}t)`} buyPct={z.retest_buy_pct} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Panel>

      {/* Row 4: Target Confluence (Above / Below — Harmonic & Chart Patterns Forming + Fit) */}
      <Panel title="Target Confluence (Liquidity Pools · OB/S&D · Harmonic & Chart Patterns Forming + Fit)" icon={<Target className="h-3.5 w-3.5 text-ok" />}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(["above", "below"] as const).map((side) => {
            const list = arr(data?.target_confluence?.[side]);
            return (
              <div key={side} className="flex flex-col gap-2 rounded-lg border border-white/10 bg-white/4 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold uppercase tracking-wide text-fg">
                    {side === "above" ? "▲ Upside Targets (Above Price)" : "▼ Downside Targets (Below Price)"}
                  </span>
                  <Badge tone={side === "above" ? "bull" : "bear"}>{list.length} clusters</Badge>
                </div>
                {list.length === 0 ? (
                  <Empty when="No qualifying target clusters detected on this side.">No targets</Empty>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {list.map((t, idx) => (
                      <div key={`${side}-${idx}`} className="flex flex-col gap-1 rounded-md border border-white/10 bg-panel px-2.5 py-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="mono font-semibold text-fg">{fmtPrice(t.price)} <span className="font-normal text-muted">({t.dist_atr} ATR)</span></span>
                          <div className="flex items-center gap-1">
                            <Badge tone="shadow">score {t.confluence_score} · x{t.confluence_count}</Badge>
                            {t.has_harmonic ? <Badge tone="ok">Harmonic</Badge> : null}
                            {t.has_chart_pattern ? <Badge tone="late">Pattern</Badge> : null}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted">
                          {arr(t.states).map((s) => (
                            <span key={s} className="rounded border border-white/10 px-1.5 py-0.5 mono text-fg-2">{s}</span>
                          ))}
                          <span className="truncate">{arr(t.sources).join(" · ")}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Panel>
    </Page>
  );
}

export default function AlgoLabs() {
  const poll = usePoll(
    () => intelGet(ALGO_LABS_READS, "algo"),
    ALGO_LABS_READS.algo.everyMs,
  );
  const push = usePush<AlgoTick>("algo-tick");
  return <AlgoLabsView data={poll.data} poll={poll} tick={push.snap?.data ?? null} tickLive={push.live} />;
}
