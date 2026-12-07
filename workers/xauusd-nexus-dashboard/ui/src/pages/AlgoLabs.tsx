// Technical › Algo Labs (xauusd#903 PR-AL1 + live tick & pattern geometry): read-only visualization
// of the deterministic 5m technical engine (MarketStructureFrame, Dual-Span OB Volume 2x2 matrix,
// 7 orthogonal technical validators, real Harmonic XABCD + Chart Pattern boundary geometry, and
// real-time forming 5m candle via PushHub `algo-tick`). Never places orders or sends anything to
// Decision Engine or Omega.
import { useMemo, useState, type ReactNode } from "react";
import type { Time } from "lightweight-charts";
import { Activity, CandlestickChart, Crosshair, FlaskConical, Layers, Radio, ShieldAlert, Target } from "lucide-react";
import { Badge, Empty, Panel, PollBody } from "../components/ui";
import IntelChart, { closeText, type IntelBar, type IntelMarker } from "../components/IntelChart";
import { usePoll, type Poll } from "../lib/usePoll";
import { usePush } from "../lib/push";
import { CHIP, T, type Tone } from "../lib/tokens";
import { ALGO_LABS_READS, arr, intelGet, num, obj, str } from "../lib/intel";
import type { ChartZone } from "../lib/zones-primitive";
import type { ChartLine } from "../lib/lines-primitive";

export type AlgoTick = {
  symbol?: string;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  at_ms: number;
  source?: string;
};

type AlgoLayer = "ob" | "harmonics" | "patterns" | "pools" | "targets" | "plan";
const LAYER_ITEMS: { id: AlgoLayer; label: string }[] = [
  { id: "ob", label: "OB Volume" },
  { id: "harmonics", label: "Harmonics" },
  { id: "patterns", label: "Chart Patterns" },
  { id: "pools", label: "Liquidity Pools" },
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

function buildAlgoOverlays(d: any, bars: IntelBar[], layers: Set<AlgoLayer>) {
  const zones: ChartZone[] = [];
  const lines: ChartLine[] = [];
  const planLines: ChartLine[] = [];
  const markers: IntelMarker[] = [];
  const fit: number[] = [];

  const lastBarTime = bars.length ? bars[bars.length - 1].time : null;
  const poolStart = bars.length ? bars[Math.max(0, bars.length - 28)].time : null;
  const targetStart = bars.length ? bars[Math.max(0, bars.length - 16)].time : null;
  const drawnTargetPrices: number[] = [];

  // 1. Enlarged Full-Zone OB Volume Bars (exact OB height + explicit upper/lower boundary prices)
  if (layers.has("ob")) {
    for (const z of arr(d?.ob_zones).slice(0, 10)) {
      if (!num(z?.low) || !num(z?.high)) continue;
      const vp = str(z?.volume_pattern) ?? "neutral";
      const isDiv = vp.includes("divergence");
      const isBull = z?.pattern_dir === 1 || z?.side === "demand" || z?.side === "demand_breaker";
      const color = isDiv ? (isBull ? T.okFill : T.lateFill) : (isBull ? T.bullFill : T.bearFill);
      const text = isDiv ? (isBull ? T.ok : T.late) : (isBull ? T.bull : T.bear);
      const shortTag =
        vp === "support_confluence"
          ? "SUP CONF"
          : vp === "resistance_confluence"
            ? "RES CONF"
            : vp === "bearish_divergence"
              ? "BEAR DIV"
              : vp === "bullish_divergence"
                ? "BULL DIV"
                : z?.side ?? "OB";
      const bPct = num(z?.formation_buy_pct) ? z.formation_buy_pct : null;
      const volText =
        bPct != null
          ? `B ${Math.round(bPct * 100)}% / S ${Math.round((1 - bPct) * 100)}%${num(z?.retest_buy_pct) ? ` · R ${Math.round(z.retest_buy_pct * 100)}%` : ""}`
          : "no MT5 vol";
      zones.push({
        low: z.low,
        high: z.high,
        color,
        alpha: isDiv ? 0.16 : 0.14,
        outline: z?.state === "breaker",
        dash: isDiv ? [4, 3] : undefined,
        ...(num(z?.origin_time_s) ? { from: z.origin_time_s as Time } : {}),
        label: `${shortTag}${z?.sd_confirmed ? " · S&D" : ""}`,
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
      fit.push(z.low, z.high);
    }
  }

  // 2. Real Harmonic Pattern Geometry (X->A->B->C->D sloped legs + bounded PRZ box + short bounded T1/T2; never stretched to axis)
  if (layers.has("harmonics")) {
    for (const h of arr(d?.harmonics_draw).slice(0, 3)) {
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
          alpha: leg.projected ? 0.78 : 0.95,
          width: 2,
          dash: leg.projected ? [5, 4] : undefined,
          ...(!labeled ? { label: tag, text, place: "start" as const } : {}),
        });
        labeled = true;
        fit.push(leg.p0, leg.p1);
      }
      for (const dg of arr(h?.diagonals)) {
        if (!num(dg?.from_s) || !num(dg?.to_s) || !num(dg?.p0) || !num(dg?.p1)) continue;
        lines.push({
          from: dg.from_s as Time,
          to: dg.to_s as Time,
          p0: dg.p0,
          p1: dg.p1,
          color: T.fg2,
          alpha: 0.45,
          width: 1,
          dash: [3, 4],
          ...(num(dg?.ratio) ? { label: `${dg.name} ${dg.ratio.toFixed(3)}`, text: T.fg2, place: "start" as const } : {}),
        });
      }
      const prz = obj(h?.prz);
      if (prz && num(prz.low) && num(prz.high) && num(prz.from_s) && num(prz.to_s)) {
        zones.push({
          low: prz.low,
          high: prz.high,
          color,
          alpha: 0.16,
          dash: forming ? [4, 3] : undefined,
          from: prz.from_s as Time,
          to: prz.to_s as Time,
          label: `PRZ · ${str(h?.name) ?? "XABCD"} (${fmtPrice(prz.low)}–${fmtPrice(prz.high)})`,
          text,
        });
        fit.push(prz.low, prz.high);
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
          fit.push(h.t1);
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
          fit.push(h.t2);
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
    for (const p of arr(d?.chart_patterns_draw).slice(0, 3)) {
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
        fit.push(ul.p0, ul.p1);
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
        fit.push(ll.p0, ll.p1);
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
          fit.push(p.target);
        }
      }
    }
  }

  // 4. Compact Bounded Liquidity Pools (readable short right-window segments, never pulled to right axis)
  if (layers.has("pools") && poolStart != null && lastBarTime != null && lastBarTime > poolStart) {
    for (const p of arr(d?.intact_pools).slice(0, 6)) {
      if (!num(p?.price)) continue;
      const isHigh = String(p.kind ?? "").toUpperCase().includes("H");
      lines.push({
        from: poolStart as Time,
        to: lastBarTime as Time,
        p0: p.price,
        p1: p.price,
        color: isHigh ? T.lateFill : T.okFill,
        alpha: 0.75,
        width: 1,
        dash: [2, 3],
        label: `${p.kind} ${fmtPrice(p.price)} (${p.touches ?? 2}t)`,
        text: isHigh ? T.late : T.ok,
        place: "start",
      });
    }
  }

  // 5. Compact Bounded Target Confluence Markers (short right-window segments, deduplicated against pattern TPs)
  if (layers.has("targets") && targetStart != null && lastBarTime != null && lastBarTime > targetStart) {
    const tAll = [...arr(d?.target_confluence?.above).slice(0, 3), ...arr(d?.target_confluence?.below).slice(0, 3)];
    for (const t of tAll) {
      if (!num(t?.price)) continue;
      if (drawnTargetPrices.some((px) => Math.abs(px - t.price) < 0.5)) continue;
      const tags: string[] = [];
      if (t.has_harmonic) tags.push("Harm");
      if (t.has_chart_pattern) tags.push("Pat");
      const states = arr(t.states).filter((s) => s === "forming" || s === "fit");
      const lbl = `TP ${fmtPrice(t.price)} · x${t.confluence_count ?? 1}${tags.length ? ` (${tags.join("+")}${states.length ? ` ${states.join("/")}` : ""})` : ""}`;
      lines.push({
        from: targetStart as Time,
        to: lastBarTime as Time,
        p0: t.price,
        p1: t.price,
        color: T.shadowFill,
        alpha: 0.85,
        width: 1.25,
        dash: [4, 3],
        label: lbl,
        text: T.shadow,
        place: "start",
      });
    }
  }

  // 6. Opt-in Simulation Plan (entry / SL / TP1 with axis tags only when a valid 5m signal exists)
  if (layers.has("plan")) {
    const p = obj(d?.evaluation?.plan);
    if (p && num(p.entry) && num(p.stop) && num(p.tp1)) {
      planLines.push(
        { p0: p.entry, p1: p.entry, color: T.okFill, width: 1.5, label: `Sim ${p.order_type ?? "LIMIT"} Entry`, text: T.ok, place: "level", tag: true },
        { p0: p.stop, p1: p.stop, color: T.bearFill, width: 1.5, dash: [3, 3], label: `Sim SL${p.sl_liquidity_buffered ? " (pool buf)" : ""}`, text: T.bear, place: "level", tag: true },
        { p0: p.tp1, p1: p.tp1, color: T.bullFill, width: 1.5, dash: [3, 3], label: `Sim TP1 (${p.net_rrr ?? "—"}R)`, text: T.bull, place: "level", tag: true },
      );
      fit.push(p.entry, p.stop, p.tp1);
    }
  }

  return { zones, lines, planLines, markers, fit };
}

function Page({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{children}</div>;
}

/** Pure SSR-friendly view component for Technical › Algo Labs (`/#/algo-labs`). */
export function AlgoLabsView({ data, poll, tick = null, tickLive = false }: { data: any; poll?: Poll; tick?: AlgoTick | null; tickLive?: boolean }) {
  const [layers, setLayers] = useState<Set<AlgoLayer>>(
    () => new Set<AlgoLayer>(["ob", "harmonics", "patterns", "pools", "targets", "plan"]),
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
  const vetoSide = str(data?.evaluation?.veto_side);
  const action = str(reading?.action) ?? "WAIT";
  const actionTone: Tone = action === "BUY" ? "bull" : action === "SELL" ? "bear" : "neutral";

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
        <Badge tone={mode === "off" ? "off" : mode === "live" ? "bull" : "shadow"}>ALGO_LABS_MODE · {mode}</Badge>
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
                <span className="mono text-fg">{reading?.risk_multiplier ? `${reading.risk_multiplier}x · ${plan?.net_rrr ?? "—"}R` : "0x"}</span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-muted">Reason</span>
                <span className="mono truncate text-fg-2" title={str(reading?.reason) ?? ""}>{str(reading?.reason) ?? "—"}</span>
              </div>
            </div>
            {plan ? (
              <div className="grid grid-cols-3 gap-2 rounded-md border border-white/10 bg-white/4 px-2.5 py-2 text-[11px]">
                <div className="flex flex-col">
                  <span className="text-muted">Sim Entry</span>
                  <span className="mono text-ok">{fmtPrice(plan.entry)}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted">Sim SL{plan.sl_liquidity_buffered ? " (buf)" : ""}</span>
                  <span className="mono text-bear">{fmtPrice(plan.stop)}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted">Sim TP1</span>
                  <span className="mono text-bull">{fmtPrice(plan.tp1)}</span>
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
            <span>5m R²(72): <strong className="mono text-fg">{num(data?.mtf?.trend_5m?.trend_strength_r2) ? `${Math.round(data.mtf.trend_5m.trend_strength_r2 * 100)}%` : "—"}</strong></span>
            <span>·</span>
            <span>LEI H4: <strong className="mono text-fg">{data?.mtf?.lei_h4?.active ? data.mtf.lei_h4.bias : "idle"}</strong></span>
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
              const count = item.id === "harmonics" ? harmonicsCount : item.id === "patterns" ? patternsCount : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleLayer(item.id)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${on ? CHIP.ok : CHIP.off}`}
                >
                  {item.label}{count != null && count > 0 ? ` (${count})` : ""}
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
          lines={overlays.lines}
          plan={overlays.planLines}
          markers={overlays.markers}
          fit={overlays.fit}
          intervalS={300}
          lastClose={num(data?.last_close_s) ? data.last_close_s : null}
          liveTick={liveTickProp}
          caption="feed scale · OANDA:XAUUSD · 5m"
          label="Algo Labs 5m chart with full-zone OB Volume, Harmonic XABCD, and Chart Pattern geometry"
          emptyTitle="No 5m closed bars yet"
          emptyWhen="Closed 5m candles load from SIGNAL_CACHE."
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>
            Last closed 5m bar: <span className="mono text-fg-2">{lastCloseLabel}</span>
            {tick ? <span className="ml-2 text-ok">· forming 5m bar updates live (signals evaluate on closed bars only)</span> : null}
          </span>
          <span>Full-zone split = OB Buy%/Sell% + boundaries · XABCD + sloped boundaries = Harmonics &amp; Chart Patterns</span>
        </div>
      </Panel>

      {/* Row 3: 2x2 Dual-Span OB Volume Matrix */}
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
