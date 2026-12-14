import { noVenue } from "../lib/format";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, CandlestickChart, Layers, Scale, ShieldAlert } from "lucide-react";
import type { Time } from "lightweight-charts";
import { Badge, Empty, Hint, Panel, PollBody } from "../components/ui";
import SwitchCard from "../components/SwitchCard";
import IntelChart, { barsOf } from "../components/IntelChart";
import { pollReadOk } from "../lib/liveTick";
import TfTabs from "../components/TfTabs";
import type { ChartBox } from "../lib/boxes-primitive";
import { agentStatusText } from "../lib/agentStatus";
import type { ChartLine } from "../lib/lines-primitive";
import type { ChartZone } from "../lib/zones-primitive";
import { usePoll, type Poll } from "../lib/usePoll";
import { PLAN_TICK_MS, localNow, markKey, planMark } from "../lib/pollState";
import { T, type Tone } from "../lib/tokens";
import { gmt7ClockOf } from "../lib/entryZone";
import { AMD_AGENTS_15M_ONLY, AMD_HTF_INPUTS_PASSED, AMD_HTF_NOT_COMPUTED_HINT, AMD_INPUTS_HINT, AMD_NEXT_LABEL, AMD_READS, AMD_TF_INPUTS_HINT, AMD_TF_READ, AMD_UNCALIBRATED_HINT, AMD_VARIANT_15R, AMD_VARIANT_HINT, CHART_TF_LABEL, amdBodyTf, amdCalibrated, amdPillarComputed, amdVariantOf, arr, corroborationOf, htfBiasOf, intelGet, num, obj, price, priceRange, str, utcTime, words, type ChartTf } from "../lib/intel";

export const SCHEMA = "cryptophys.amd-view.v1";

export const amdReady = (d: any): boolean =>
  d != null && typeof d === "object" && (d.status === "ok" || d.schema === SCHEMA) && d.status !== "not_found";

export const intelViewsOff = (d: any): boolean =>
  d?.status === "not_found" && d?.reason === "intel_views_off";

export type Mark = ReturnType<typeof planMark>;
const LIVE: Mark = { show: true, dim: false, suffix: "", note: null };

const icon = (I: typeof Activity) => <I className="h-3.5 w-3.5 text-cyan-300" />;
const Muted = ({ children }: { children: ReactNode }) => <span className="text-muted">{children}</span>;
const fmtNum = (x: unknown, digits = 2): string => (num(x) ? x.toFixed(digits) : "—");
const fmtR = (x: unknown): string => (num(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R` : "—");
const fmtPct = (x: unknown): string => (num(x) ? `${Math.round(x * 100)}%` : "—");
const fmtClock = (ms: unknown): string => (num(ms) ? `${utcTime(ms)} UTC · ${gmt7ClockOf(ms)} GMT+7` : "—");

const PHASE_TONE: Record<string, Tone> = {
  DISTRIBUTION: "ok",
  MANIPULATION: "late",
  ACCUMULATION: "neutral",
  INVALIDATED: "fault",
  EXPIRED: "off",
  NONE: "plain",
  INSUFFICIENT_DATA: "off"
};

const DIR_LABEL = (dir: unknown): { label: string; tone: Tone } =>
  dir === 1 ? { label: "▲ BULLISH", tone: "bull" }
    : dir === -1 ? { label: "▼ BEARISH", tone: "bear" }
      : { label: "· NEUTRAL", tone: "neutral" };

function Kv({ k, children, hint }: { k: ReactNode; children: ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1.5 text-[11px] text-muted">{k}{hint ? <Hint text={hint} /> : null}</span>
      <span className="mono text-[12px] leading-normal text-slate-300">{children}</span>
    </div>
  );
}

export const amdAgent = (agents: any): any =>
  arr(agents?.agents).find((a) => a?.id === "amd_distribution") ?? null;

function Heading({ chips, tabs, tf = "15" }: { chips?: ReactNode; tabs?: ReactNode; tf?: ChartTf }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Activity className="h-[18px] w-[18px] text-cyan-300" />
          AMD Cycle
        </h1>
        <span className="text-[11px] text-muted">Technical · ICT/SMC Power of 3 · {CHART_TF_LABEL[tf]} · Read-only</span>
      </div>
      {tabs ?? null}
      {chips ? <div className="flex flex-wrap items-center gap-1.5">{chips}</div> : null}
    </div>
  );
}

/**
 * AMD per timeframe (owner 2026-12-02): a 1H, 4H or 1D reading is not calibrated (AMD_DEFAULTS were tuned on 15m bars):
 * a grey chip with its ⓘ. The 15m body has no `calibrated` field and shows nothing.
 */
export function UncalibratedChip({ d }: { d: any }) {
  if (amdCalibrated(d)) return null;
  return (
    <span data-amd-calibrated="false" className="inline-flex items-center gap-1.5">
      <Badge tone="off">Not calibrated</Badge>
      <Hint text={AMD_UNCALIBRATED_HINT} />
    </span>
  );
}

function headingChips(d: any, agents: any) {
  const tf = amdBodyTf(d);
  const analysis = obj(d?.analysis);
  const state = str(analysis?.state) ?? "NONE";
  const dir = DIR_LABEL(analysis?.direction);
  const mode = str(d?.mode) ?? "off";
  const agent = amdAgent(agents);
  const agentSt = agentStatusText(str(agent?.status));
  const scaleSym = noVenue(str(d?.scale?.symbol) ?? "XAUUSD");
  const scalePrice = str(d?.scale?.prices) ?? "feed";

  return (
    <>
      <Badge tone={PHASE_TONE[state] ?? "plain"}>{state}</Badge>
      <Badge tone={dir.tone}>{dir.label}</Badge>
      {tf === "15" ? (
        <Badge tone={agentSt === "live" ? "ok" : agentSt === "off" ? "off" : "shadow"}>
          amd_distribution · {agentSt}
        </Badge>
      ) : <Badge tone="off">amd_distribution · 15m only</Badge>}
      <Badge tone={mode === "on" ? "ok" : mode === "record" ? "shadow" : "off"}>
        AMD_MODE · {mode}
      </Badge>
      <Badge tone="plain">{scalePrice} scale · {scaleSym}</Badge>
      <UncalibratedChip d={d} />
      <AmdInputs inputs={d?.inputs} tf={tf} />
    </>
  );
}

/**
 * #755: /api/amd's real `inputs` in the heading, in place of the static "bars · corrob" chip: the HTF bias in the page's
 * direction words, and each corroboration key in either shape (a boolean today, a signed number after CTA's AMD3, #762),
 * with one ⓘ. While VAL1's gate is off (lib/intel.ts AMD_HTF_INPUTS_PASSED) the inputs are no reading: one off chip.
 */
export function AmdInputs({ inputs, passed = AMD_HTF_INPUTS_PASSED, tf = "15" }: { inputs: unknown; passed?: boolean; tf?: ChartTf }) {
  if (!passed) {
    return (
      <span data-amd-inputs="not-computed" className="inline-flex items-center gap-1.5">
        <Badge tone="off">HTF &amp; corroboration: not computed yet</Badge>
        <Hint text={AMD_HTF_NOT_COMPUTED_HINT} />
      </span>
    );
  }
  const i = obj(inputs);
  const bias = htfBiasOf(i?.htf_bias);
  const corrob = corroborationOf(i?.corroboration);
  if (tf !== "15") {
    // A 1H, 4H or 1D reading: the bias from the rooms one step up (none on 1D), no corroboration (15m evidence).
    return (
      <span data-amd-inputs="" className="inline-flex flex-wrap items-center gap-1.5">
        <span data-input="htf_bias"><Badge tone={bias.tone}>HTF bias {i?.htf_bias === null ? "· none above 1D" : bias.label}</Badge></span>
        <span data-input="corroboration"><Badge tone="off">Corroboration · 15m only</Badge></span>
        <Hint text={AMD_TF_INPUTS_HINT} />
      </span>
    );
  }
  return (
    <span data-amd-inputs="" className="inline-flex flex-wrap items-center gap-1.5">
      <span data-input="htf_bias"><Badge tone={bias.tone}>HTF bias {bias.label}</Badge></span>
      {corrob.length === 0 ? (
        <span data-input="corroboration"><Badge tone="plain">Corroboration —</Badge></span>
      ) : corrob.map((c) => (
        <span key={c.key} data-input={c.key}>
          <Badge tone={c.tone}>{c.label ?? <span className="mono">{c.key}</span>} · {c.word}</Badge>
        </span>
      ))}
      <Hint text={AMD_INPUTS_HINT} />
    </span>
  );
}

function PhaseSummaryPanel({ d, poll }: { d: any; poll?: Poll }) {
  const tf = amdBodyTf(d);
  const analysis = obj(d?.analysis);
  const acc = obj(analysis?.accumulation);
  const manip = obj(analysis?.manipulation);
  const dist = obj(analysis?.distribution);
  const pillars = obj(analysis?.pillars);
  const score = num(analysis?.score) ? analysis.score : null;

  const PILLAR_LIST: Array<{ key: string; label: string }> = [
    { key: "accumulation", label: "Accumulation" },
    { key: "manipulation", label: "Manipulation" },
    { key: "displacement_fvg", label: "Displacement / FVG" },
    { key: "mss", label: "MSS break" },
    { key: "htf_corroboration", label: "HTF & Corrob" }
  ];

  return (
    <Panel title="AMD cycle & 5 pillars" icon={icon(Layers)} poll={poll} right={<span className="mono text-[12px] text-slate-300">score {score != null ? score.toFixed(2) : "—"}</span>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-2.5 rounded-lg border border-white/8 bg-white/[0.02] p-3">
          <div className="text-[12px] font-semibold text-fg">1. Accumulation box</div>
          <div className="grid grid-cols-2 gap-2.5">
            <Kv k="Box range">{acc ? priceRange(acc.acc_low, acc.acc_high) : "—"}</Kv>
            <Kv k={`Width (${AMD_NEXT_LABEL[tf]} ATR)`}>{acc && num(acc.range_width_atr) ? `${fmtNum(acc.range_width_atr)} ATR` : "—"}</Kv>
            <Kv k="Kaufman ER">{acc ? fmtNum(acc.compression_er) : "—"}</Kv>
            <Kv k="Touches (T / B)">{acc && num(acc.touches_top) && num(acc.touches_bottom) ? `${acc.touches_top} / ${acc.touches_bottom}` : "—"}</Kv>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 rounded-lg border border-white/8 bg-white/[0.02] p-3">
          <div className="text-[12px] font-semibold text-fg">2. Manipulation (Judas sweep)</div>
          <div className="grid grid-cols-2 gap-2.5">
            <Kv k="Sweep extreme">{manip && num(manip.extreme_price) ? price(manip.extreme_price) : "—"}</Kv>
            <Kv k="Sweep depth">{manip && num(manip.sweep_depth_atr) ? `${fmtNum(manip.sweep_depth_atr)} ATR` : "—"}</Kv>
            <Kv k="Reclaimed">{manip ? (manip.reclaimed === true ? "yes" : "no") : "—"}</Kv>
            <Kv k={`Price / ATR ${CHART_TF_LABEL[tf]}`}>{num(d?.price) ? `${price(d.price)} / ${fmtNum(tf === "15" ? d?.atr_m15 : d?.atr_tf)}` : "—"}</Kv>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 rounded-lg border border-white/8 bg-white/[0.02] p-3">
          <div className="text-[12px] font-semibold text-fg">3. Distribution & target</div>
          <div className="grid grid-cols-2 gap-2.5">
            <Kv k="MSS level">{dist && num(dist.mss_level) ? `${price(dist.mss_level)}${dist.mss_confirmed ? " (ok)" : ""}` : "—"}</Kv>
            <Kv k="Displacement">{dist && num(dist.displacement_atr) ? `${fmtNum(dist.displacement_atr)} ATR` : "—"}</Kv>
            <Kv k="Unfilled FVG">{dist?.fvg_box ? priceRange(dist.fvg_box.low, dist.fvg_box.high) : "—"}</Kv>
            <Kv k="Draw target">{dist && num(dist.draw_target) ? price(dist.draw_target) : "—"}</Kv>
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-5">
        {PILLAR_LIST.map(({ key, label }) => {
          // VAL1: the HTF & corroboration pillar is no reading until /api/amd passes its inputs (lib/intel.ts AMD_HTF_INPUTS_PASSED).
          if (!amdPillarComputed(key)) return (
            <div key={key} data-pillar={key} className="flex flex-col gap-1 rounded-md border border-white/5 bg-white/[0.02] px-2.5 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-1.5 text-muted">{label}<Hint text={AMD_HTF_NOT_COMPUTED_HINT} /></span>
                <span className="text-off">not computed yet</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-off-fill/15" />
            </div>
          );
          const val = num(pillars?.[key]) ? pillars[key] : 0;
          const pct = Math.max(0, Math.min(100, Math.round((val / 0.2) * 100)));
          return (
            <div key={key} className="flex flex-col gap-1 rounded-md border border-white/5 bg-white/[0.02] px-2.5 py-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted">{label}</span>
                <span className="mono text-slate-300">{val.toFixed(2)}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/8">
                <div className="h-full rounded-full bg-ok-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function ChartPanel({ d, candles, mark, poll }: { d: any; candles: any; mark: Mark; poll?: Poll }) {
  // 15m: the feed's candles (/api/ohlcv); 1H, 4H, 1D: the closed bars the view analysed (its `ohlcv`).
  const tf = amdBodyTf(d);
  const bars = barsOf(tf === "15" ? candles : { candles: arr(d?.ohlcv) });
  const analysis = obj(d?.analysis);
  const acc = obj(analysis?.accumulation);
  const manip = obj(analysis?.manipulation);
  const dist = obj(analysis?.distribution);
  const win = obj(d?.bars_window);

  const boxes: ChartBox[] = [];
  if (acc && num(acc.acc_high) && num(acc.acc_low) && num(win?.acc_start_ms) && num(win?.acc_end_ms)) {
    const untilMs = num(win?.last_bar_ms) ? win.last_bar_ms : win.acc_end_ms;
    boxes.push({
      from: Math.floor(win.acc_start_ms / 1000) as Time,
      to: Math.floor(win.acc_end_ms / 1000) as Time,
      until: Math.floor(untilMs / 1000) as Time,
      high: acc.acc_high,
      low: acc.acc_low,
      mid: num(acc.acc_mid) ? acc.acc_mid : null,
      label: "Accumulation",
      broken: analysis?.direction === 1 ? "low" : analysis?.direction === -1 ? "high" : null,
      brokenColor: analysis?.direction === 1 ? T.bullFill : T.bearFill
    });
  }

  const zones: ChartZone[] = [];
  if (dist?.fvg_box && num(dist.fvg_box.low) && num(dist.fvg_box.high)) {
    zones.push({
      low: dist.fvg_box.low,
      high: dist.fvg_box.high,
      color: analysis?.direction === -1 ? T.bearFill : T.bullFill,
      alpha: 0.16,
      label: "FVG",
      from: num(win?.fvg_ms) ? (Math.floor(win.fvg_ms / 1000) as Time) : undefined
    });
  }

  const lines: ChartLine[] = [];
  if (manip && num(manip.extreme_price)) {
    lines.push({
      from: num(win?.sweep_ms) ? (Math.floor(win.sweep_ms / 1000) as Time) : null,
      p0: manip.extreme_price,
      p1: manip.extreme_price,
      color: T.lateFill,
      dash: [4, 4],
      label: "Sweep",
      place: "level"
    });
  }
  if (dist && num(dist.mss_level)) {
    lines.push({
      from: num(win?.mss_ms) ? (Math.floor(win.mss_ms / 1000) as Time) : null,
      p0: dist.mss_level,
      p1: dist.mss_level,
      color: T.okFill,
      label: "MSS",
      place: "level"
    });
  }
  if (dist && num(dist.draw_target)) {
    lines.push({
      p0: dist.draw_target,
      p1: dist.draw_target,
      color: analysis?.direction === -1 ? T.bearFill : T.bullFill,
      dash: [2, 3],
      label: "Draw target",
      place: "level"
    });
  }

  const fit: number[] = [];
  if (acc && num(acc.acc_high) && num(acc.acc_low)) fit.push(acc.acc_high, acc.acc_low);
  if (manip && num(manip.extreme_price)) fit.push(manip.extreme_price);
  if (dist && num(dist.draw_target)) fit.push(dist.draw_target);

  if (tf !== "15") {
    const label = CHART_TF_LABEL[tf];
    return (
      <Panel title={`AMD structure on ${label} chart`} icon={icon(CandlestickChart)} poll={poll}>
        <IntelChart
          bars={bars}
          zones={zones}
          boxes={boxes}
          lines={lines}
          fit={fit}
          caption={`${str(d?.scale?.prices) ?? "feed"} scale · ATR (${AMD_NEXT_LABEL[tf]}) ${fmtNum(d?.atr_next)}${mark.suffix}`}
          timeVisible={tf !== "D"}
          intervalS={num(d?.interval_s) ? d.interval_s : 900}
          readOk={pollReadOk(poll) && (str(d?.scale?.prices) ?? "feed") === "feed"}
          label={`AMD ${label} structure chart`}
          emptyTitle={`No ${label} candles yet`}
          emptyWhen={`Closed ${label} feed bars appear once the series cache has them.`}
        />
      </Panel>
    );
  }
  const caption = `${str(d?.scale?.prices) ?? "feed"} scale · ATR (1H) ${fmtNum(d?.atr_h1)}${mark.suffix}`;
  return (
    <Panel title="AMD structure on 15m chart" icon={icon(CandlestickChart)} poll={poll}>
      <IntelChart
        poll={poll}
        bars={bars}
        zones={zones}
        boxes={boxes}
        lines={lines}
        fit={fit}
        caption={caption}
        readOk={pollReadOk(poll) && (str(d?.scale?.prices) ?? "feed") === "feed"}
        label="AMD 15m structure chart"
        emptyTitle="No 15m candles yet"
        emptyWhen="Closed 15m feed candles load every minute."
      />
    </Panel>
  );
}

/** One side's shadow plan (the base agent's and the variant's alike): its levels with the page's one price format. */
function PlanCard({ side, p, none }: { side: string; p: any; none: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-white/8 bg-white/[0.02] p-3">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-semibold text-fg">{side} shadow plan</span>
        {p ? <Badge tone="shadow">{str(p.entry_type) ?? "shadow"}</Badge> : <Badge tone="plain">none</Badge>}
      </div>
      {p ? (
        <div className="grid grid-cols-2 gap-2 text-[12px]">
          <Kv k="Entry">{price(p.entry)}</Kv>
          <Kv k="Stop">{price(p.stop)}</Kv>
          <Kv k="TP1 / TP2">{`${price(p.tp1)} / ${price(p.tp2)}`}</Kv>
          <Kv k="RRR (TP1)">{num(p.rrr) ? `${p.rrr.toFixed(2)}R` : "—"}</Kv>
        </div>
      ) : (
        <Muted>{none}</Muted>
      )}
    </div>
  );
}

/**
 * #755: the shadow variant amd_distribution_15r next to the base agent (/api/amd `variants.amd_distribution_15r`): its
 * plans on the latest decision and its own record. No setup yet reads "No setups yet" (not 0% rates); an answer with no
 * variant (an older server) keeps the block's heading with a quiet "Not in this answer", as the panel's absent plans do.
 */
export function VariantBlock({ d }: { d: any }) {
  const v = amdVariantOf(d);
  const rec = obj(v?.record);
  const setups = num(rec?.setups) ? rec.setups : 0;
  return (
    <div data-variant={AMD_VARIANT_15R} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono text-[12px] font-semibold text-fg">{AMD_VARIANT_15R}</span>
        <Badge tone="shadow">shadow · draw ≥ 1.5R</Badge>
        <Hint text={AMD_VARIANT_HINT} />
      </div>
      {!v ? (
        <Muted>Not in this answer.</Muted>
      ) : (
        <>
          <PlanCard side="Long" p={obj(v.plans?.long)} none="No plan on this side: no distribution plan, or its draw target is under 1.5R." />
          <PlanCard side="Short" p={obj(v.plans?.short)} none="No plan on this side: no distribution plan, or its draw target is under 1.5R." />
          {setups > 0 ? (
            <div className="grid grid-cols-4 gap-2 rounded-lg border border-white/8 bg-white/[0.02] p-3">
              <Kv k="Setups">{String(setups)}</Kv>
              <Kv k="Mean R">{fmtR(rec?.mean_r)}</Kv>
              <Kv k="Fill rate">{fmtPct(rec?.fill_rate)}</Kv>
              <Kv k="Target rate">{fmtPct(rec?.target_rate)}</Kv>
            </div>
          ) : (
            <div className="rounded-lg border border-white/8 bg-white/[0.02] p-3 text-[12px]"><Muted>No setups yet</Muted></div>
          )}
        </>
      )}
    </div>
  );
}

function ShadowPlanPanel({ d, poll }: { d: any; poll?: Poll }) {
  const longP = obj(d?.plans?.long);
  const shortP = obj(d?.plans?.short);
  const rec = obj(d?.record);
  const setups = arr(d?.recent);
  const decClose = Date.parse(String(d?.decision?.bar_close ?? ""));
  const none = "No qualifying distribution plan on this side.";

  return (
    <Panel
      title="Shadow strategy (amd_distribution)"
      icon={icon(Scale)}
      poll={poll}
      right={
        <div className="flex flex-wrap items-center gap-2">
          {/* #755: the plans' levels (the base agent's and the variant's) carry the page's scale label. */}
          <Badge tone="plain">{str(d?.scale?.prices) ?? "feed"} scale</Badge>
          {Number.isFinite(decClose) ? <Badge tone="plain">decision {fmtClock(decClose)}</Badge> : null}
        </div>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <PlanCard side="Long" p={longP} none={none} />
          <PlanCard side="Short" p={shortP} none={none} />
          <div className="grid grid-cols-4 gap-2 rounded-lg border border-white/8 bg-white/[0.02] p-3">
            <Kv k="Setups">{num(rec?.setups) ? String(rec.setups) : "0"}</Kv>
            <Kv k="Mean R">{fmtR(rec?.mean_r)}</Kv>
            <Kv k="Fill rate">{fmtPct(rec?.fill_rate)}</Kv>
            <Kv k="Target rate">{fmtPct(rec?.target_rate)}</Kv>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <div className="overflow-x-auto">
            <div className="mb-2 text-[12px] font-semibold text-fg">Recent shadow setups</div>
            {setups.length === 0 ? (
              <Empty when="Resolved shadow plans from plan_setups appear here.">No shadow AMD setups yet</Empty>
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] text-muted">
                    <th className="px-2 py-1.5">Side</th>
                    <th className="px-2 py-1.5">Entry</th>
                    <th className="px-2 py-1.5">Status</th>
                    <th className="px-2 py-1.5">Exit</th>
                    <th className="px-2 py-1.5 text-right">R</th>
                  </tr>
                </thead>
                <tbody>
                  {setups.map((row: any, i: number) => (
                    <tr key={i} className="border-b border-white/5 text-[12px] text-slate-300">
                      <td className="px-2 py-1.5">{str(row?.side) ?? "—"}</td>
                      <td className="px-2 py-1.5">{words(str(row?.entry_type) ?? "—")}</td>
                      <td className="px-2 py-1.5">{str(row?.status) ?? "—"}</td>
                      <td className="px-2 py-1.5">{words(str(row?.exit) ?? "—")}</td>
                      <td className="mono px-2 py-1.5 text-right">{fmtR(row?.r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <VariantBlock d={d} />
        </div>
      </div>
    </Panel>
  );
}

function Page({ heading, switches, children }: { heading: ReactNode; switches?: ReactNode; children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">{heading}{switches}{children}</div>;
}

/** The 1H, 4H or 1D tab's place of the shadow strategy panel: the agents plan on 15m only. */
function AgentsFifteenOnly() {
  return (
    <Panel title="Shadow strategy (amd_distribution)" icon={icon(Scale)} right={<Badge tone="off">15m only</Badge>}>
      <Empty when={AMD_AGENTS_15M_ONLY}>Shadow strategy: 15m only</Empty>
    </Panel>
  );
}

/** A 1H, 4H or 1D tab with too few closed bars: its empty state (never an error). */
function TooFewBars({ d, poll }: { d: any; poll?: Poll }) {
  const label = CHART_TF_LABEL[amdBodyTf(d)];
  const n = arr(d?.ohlcv).length;
  return (
    <Panel title="AMD cycle & 5 pillars" icon={icon(Layers)} poll={poll}>
      <Empty when={`AMD reads at least 40 closed ${label} feed bars; this chart has ${n}.`}>{`Too few closed ${label} bars`}</Empty>
    </Panel>
  );
}

type AmdPolls = { amd?: Poll; agents?: Poll; decision?: Poll; candles?: Poll };

/**
 * The pure view of one /api/amd body. AMD per timeframe (owner 2026-12-02): the tabs 15m, 1H, 4H and 1D (the Market
 * structure page's TfTabs); `tf0` opens a tab other than the body's own (the render check), and `onTf` asks the page for
 * another tab's body. A tab whose body has not arrived yet shows its loading state.
 */
export function AmdView({ d, agents = null, candles = null, mark = LIVE, polls = {}, tf0, onTf, switches }: {
  d: any;
  agents?: any;
  candles?: any;
  mark?: Mark;
  polls?: AmdPolls;
  tf0?: ChartTf;
  onTf?: (k: ChartTf) => void;
  switches?: ReactNode;
}) {
  const [tf, setTf] = useState<ChartTf>(() => tf0 ?? amdBodyTf(d));
  const pick = (k: ChartTf) => { setTf(k); onTf?.(k); };
  return AmdBody({ d, agents, candles, mark, polls, tf, onPick: pick, switches });
}

/**
 * AmdView's body for a given tab, with no hooks: the page calls it as a function with its own tab, so the page root
 * stays one Page and the switch card under the heading is not remounted when the answer lands or the tab changes.
 */
function AmdBody({ d, agents = null, candles = null, mark = LIVE, polls = {}, tf, onPick, switches }: {
  d: any; agents?: any; candles?: any; mark?: Mark; polls?: AmdPolls; tf: ChartTf; onPick: (k: ChartTf) => void; switches?: ReactNode;
}) {
  const tabs = <TfTabs active={tf} onPick={onPick} />;
  if (!amdReady(d)) {
    return (
      <Page heading={<Heading />} switches={switches}>
        <Panel title="AMD structure" icon={icon(ShieldAlert)}>
          {intelViewsOff(d)
            ? <Empty when="The Intelligence views are off on the AI Worker.">intel_views_off</Empty>
            : <Empty when="AMD phase evaluation reads closed 15m feed bars.">No AMD structure view yet</Empty>}
        </Panel>
      </Page>
    );
  }
  if (amdBodyTf(d) !== tf) {
    return (
      <Page heading={<Heading tabs={tabs} tf={tf} />} switches={switches}>
        <Panel title="AMD structure" icon={icon(Activity)}>
          <Empty when={`AMD phase evaluation reads closed ${CHART_TF_LABEL[tf]} feed bars.`}>{`Loading the ${CHART_TF_LABEL[tf]} AMD view`}</Empty>
        </Panel>
      </Page>
    );
  }
  const off = d?.mode === "off";
  const fifteen = tf === "15";
  const few = !fifteen && str(d?.analysis?.state) === "INSUFFICIENT_DATA";
  return (
    <Page heading={<Heading chips={headingChips(d, agents)} tabs={tabs} tf={tf} />} switches={switches}>
      {off ? (
        <Panel title="AMD structure" icon={icon(Activity)} right={<Badge tone="off">AMD off</Badge>}>
          <Empty when="Switched off by the owner: AMD_MODE is off on the AI Worker.">AMD structure off</Empty>
        </Panel>
      ) : (
        <>
          {few ? <TooFewBars d={d} poll={polls.amd} /> : <PhaseSummaryPanel d={d} poll={polls.amd} />}
          <ChartPanel d={d} candles={candles} mark={mark} poll={fifteen ? polls.candles : polls.amd} />
        </>
      )}
      {fifteen ? <ShadowPlanPanel d={d} poll={polls.amd} /> : <AgentsFifteenOnly />}
    </Page>
  );
}

export function AmdUnread({ poll, tf = "15", onTf, switches }: { poll: Poll; tf?: ChartTf; onTf?: (k: ChartTf) => void; switches?: ReactNode }) {
  return (
    <Page heading={<Heading tabs={onTf ? <TfTabs active={tf} onPick={onTf} /> : undefined} tf={tf} />} switches={switches}>
      <Panel title="AMD structure" icon={icon(Activity)} poll={poll}>
        <PollBody poll={poll} skeleton={4} empty={<Empty when={`AMD phase evaluation reads closed ${CHART_TF_LABEL[tf]} feed bars.`}>No AMD structure view yet</Empty>}>{null}</PollBody>
      </Panel>
    </Page>
  );
}

export default function Amd() {
  const R = AMD_READS;
  // AMD per timeframe (owner 2026-12-02): the open tab's read (15m: /api/amd, today's; else /api/amd?tf=...), read
  // again from empty when the tab changes.
  const [tf, setTf] = useState<ChartTf>("15");
  const amd = usePoll(() => intelGet(R, AMD_TF_READ[tf]), R.amd.everyMs, [tf]);
  const agents = usePoll(() => intelGet(R, "agents"), R.agents.everyMs);
  const candles = usePoll(() => intelGet(R, "candles"), R.candles.everyMs);

  const facts = { hasData: amd.data != null, error: amd.error, lastOk: amd.lastOk, intervalMs: amd.intervalMs };
  const mark = planMark(facts, localNow());
  const markNow = useRef({ facts, key: markKey(mark) });
  markNow.current = { facts, key: markKey(mark) };
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      if (markKey(planMark(markNow.current.facts, localNow())) !== markNow.current.key) setTick((n) => n + 1);
    }, PLAN_TICK_MS);
    return () => window.clearInterval(t);
  }, []);
  const mk = markKey(mark);
  const stableMark = useMemo(() => mark, [mk]);

  // The page's switch card under the heading in every state. AmdUnread and AmdBody have no hooks and are called as
  // functions with the page's own tab, so the page root stays one Page: the card is read once, not again on each answer
  // or tab.
  const switches = <SwitchCard page="amd" id="amd-switches" title="Switches" />;
  if (amd.data == null) return AmdUnread({ poll: amd, tf, onTf: setTf, switches });
  return AmdBody({ d: amd.data, agents: agents.data, candles: candles.data, mark: stableMark, polls: { amd, agents, candles }, tf, onPick: setTf, switches });
}
